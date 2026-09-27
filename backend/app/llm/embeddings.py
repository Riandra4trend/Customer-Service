"""Embedding providers. Vectors are L2-normalised float32; ``model_id`` pins index compatibility."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import time
from abc import ABC, abstractmethod

import numpy as np

from app.llm.base import LLMError
from app.rag.text import tokenize

log = logging.getLogger(__name__)


class EmbeddingProvider(ABC):
    name: str
    dim: int

    @property
    @abstractmethod
    def model_id(self) -> str:
        """Identifier stored with every vector; retrieval only compares vectors with the same id."""

    @abstractmethod
    async def embed_documents(self, texts: list[str], titles: list[str] | None = None) -> np.ndarray: ...

    @abstractmethod
    async def embed_query(self, text: str) -> np.ndarray: ...


def _normalize(mat: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(mat, axis=-1, keepdims=True)
    norms[norms == 0] = 1.0
    return (mat / norms).astype(np.float32)


class HashingEmbedder(EmbeddingProvider):
    """Deterministic offline embedder (feature hashing over normalised terms, bigrams, char n-grams).

    Not a semantic model — it exists so the whole platform runs and is testable without network
    access. Production uses Gemini embeddings; switching models requires a re-index (enforced).
    """

    name = "local"

    def __init__(self, dim: int = 768):
        self.dim = dim

    @property
    def model_id(self) -> str:
        return f"local:hash-v1:{self.dim}"

    def _bucket(self, feature: str) -> tuple[int, float]:
        h = hashlib.blake2b(feature.encode(), digest_size=8).digest()
        idx = int.from_bytes(h[:4], "little") % self.dim
        sign = 1.0 if h[4] & 1 else -1.0
        return idx, sign

    def _vector(self, text: str) -> np.ndarray:
        vec = np.zeros(self.dim, dtype=np.float32)
        toks = tokenize(text)
        feats: dict[str, float] = {}
        for t in toks:
            feats[t] = feats.get(t, 0.0) + 1.0
        for a, b in zip(toks, toks[1:], strict=False):
            feats[f"{a}_{b}"] = feats.get(f"{a}_{b}", 0.0) + 0.6
        for t in toks:
            if len(t) > 5:
                for i in range(len(t) - 3):
                    g = f"#{t[i:i + 4]}"
                    feats[g] = feats.get(g, 0.0) + 0.15
        for f, w in feats.items():
            idx, sign = self._bucket(f)
            vec[idx] += sign * (1.0 + np.log(w)) if w >= 1 else sign * w
        return vec

    async def embed_documents(self, texts: list[str], titles: list[str] | None = None) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dim), dtype=np.float32)
        return _normalize(np.stack([self._vector(t) for t in texts]))

    async def embed_query(self, text: str) -> np.ndarray:
        return _normalize(self._vector(text)[None, :])[0]


class GeminiEmbedder(EmbeddingProvider):
    name = "gemini"
    BATCH = 100

    def __init__(self, *, client, model: str, dim: int):
        self.client = client
        self.model = model
        self.dim = dim

    @property
    def model_id(self) -> str:
        return f"gemini:{self.model}:{self.dim}"

    async def _embed(self, texts: list[str], task_type: str, titles: list[str] | None = None) -> np.ndarray:
        from google.genai import types

        from app.core import metrics
        from app.llm.usage import current_tracker

        out: list[list[float]] = []
        for start in range(0, len(texts), self.BATCH):
            batch = texts[start:start + self.BATCH]
            started = time.perf_counter()
            for attempt in range(3):
                try:
                    resp = await self.client.aio.models.embed_content(
                        model=self.model,
                        contents=batch,
                        config=types.EmbedContentConfig(task_type=task_type, output_dimensionality=self.dim),
                    )
                    break
                except Exception as exc:  # retry transient failures with backoff
                    metrics.LLM_ERRORS.labels("gemini", "embedding").inc()
                    if attempt == 2:
                        raise LLMError(f"Gemini embedding failed: {type(exc).__name__}", retryable=True) from exc
                    await asyncio.sleep(0.5 * 2**attempt)
            out.extend(e.values for e in resp.embeddings or [])
            metrics.LLM_LATENCY.labels("gemini", f"embed_{task_type.lower()}", "ok").observe(
                time.perf_counter() - started)
            tracker = current_tracker()
            if tracker:
                tracker.record(purpose="embed", input_tokens=sum(len(t) // 4 for t in batch), output_tokens=0,
                               latency_ms=int((time.perf_counter() - started) * 1000))
        mat = np.asarray(out, dtype=np.float32)
        if mat.shape != (len(texts), self.dim):
            raise LLMError(f"unexpected embedding shape {mat.shape}")
        return _normalize(mat)

    async def embed_documents(self, texts: list[str], titles: list[str] | None = None) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dim), dtype=np.float32)
        return await self._embed(texts, "RETRIEVAL_DOCUMENT", titles)

    async def embed_query(self, text: str) -> np.ndarray:
        return (await self._embed([text], "RETRIEVAL_QUERY"))[0]
