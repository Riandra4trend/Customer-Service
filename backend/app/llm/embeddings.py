"""Embedding providers. Vectors are L2-normalised float32; ``model_id`` pins index compatibility.

* ``FastEmbedEmbedder`` — free local ONNX models (default ``intfloat/multilingual-e5-base``, 768-d), loaded once
  per process and run in a worker thread so the event loop never blocks.
* ``GeminiEmbedder`` — Gemini API; batched, honours 429 ``retryDelay`` while ingesting, fails fast for queries.
* ``HashingEmbedder`` — deterministic feature hashing for tests and fully offline runs.
"""

from __future__ import annotations

import asyncio
import hashlib
import itertools
import logging
import os
import re
import threading
import time
from abc import ABC, abstractmethod
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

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

    Not a semantic model — it exists so the whole platform runs and is testable without any model download.
    Demos use fastembed; switching models requires a re-index (enforced by ``model_id``). The version in the id
    follows the tokenizer: v2 = marketplace synonyms + whole phrase tokens; v3 = + cancel verb forms (batalkan,
    batalin, cancelkan) and the food-delivery vocabulary (contact/cash/cold/stale/allergy/tip).
    """

    name = "local"

    def __init__(self, dim: int = 768):
        self.dim = dim

    @property
    def model_id(self) -> str:
        return f"local:hash-v3:{self.dim}"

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
        for a, b in itertools.pairwise(toks):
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


# ------------------------------------------------------------------------------------------------
# fastembed (local ONNX models)
# ------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class FastEmbedModel:
    """A model fastembed does not ship but can run from a public ONNX export (registered on first use)."""

    hf_repo: str
    model_file: str
    dim: int
    pooling: str = "MEAN"
    normalization: bool = True
    size_gb: float = 0.0


CUSTOM_FASTEMBED_MODELS: dict[str, FastEmbedModel] = {
    "intfloat/multilingual-e5-base": FastEmbedModel("intfloat/multilingual-e5-base", "onnx/model.onnx", 768,
                                                    size_gb=1.11),
    "intfloat/multilingual-e5-small": FastEmbedModel("intfloat/multilingual-e5-small", "onnx/model.onnx", 384,
                                                     size_gb=0.47),
}
_registered: set[str] = set()
_register_lock = threading.Lock()


def _uses_e5_prefixes(model: str) -> bool:
    return bool(re.search(r"(^|/)(multilingual-)?e5-", model.lower()))


class FastEmbedEmbedder(EmbeddingProvider):
    """Local multilingual embeddings via fastembed (ONNX Runtime, CPU). Download happens once into the cache.

    e5 models are trained with "query: " / "passage: " prefixes; they are added here so callers stay generic.
    """

    name = "fastembed"
    QUERY_CACHE = 512

    def __init__(self, model: Any, *, model_name: str, dim: int):
        self._model = model
        self.model_name = model_name
        self.dim = dim
        self._e5 = _uses_e5_prefixes(model_name)
        self._locks: dict[int, asyncio.Lock] = {}  # per event loop (CLI tools may run several loops)
        self._query_cache: OrderedDict[str, np.ndarray] = OrderedDict()

    @property
    def model_id(self) -> str:
        return f"fastembed:{self.model_name}:{self.dim}"

    @classmethod
    def load(cls, model_name: str, *, cache_dir: Path, threads: int | None = None) -> FastEmbedEmbedder:
        """Import fastembed, register the model if fastembed does not ship it, load (and download) it.

        Synchronous and possibly slow on the very first run (model download); raises on any failure so the
        caller can fall back to another embedder.
        """
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")  # Windows without developer mode
        from fastembed import TextEmbedding

        custom = CUSTOM_FASTEMBED_MODELS.get(model_name)
        supported = {m["model"].lower(): m for m in TextEmbedding.list_supported_models()}
        if model_name.lower() in supported:
            dim = int(supported[model_name.lower()]["dim"])
        elif custom is not None:
            dim = custom.dim
            with _register_lock:
                if model_name not in _registered:
                    from fastembed.common.model_description import ModelSource, PoolingType

                    TextEmbedding.add_custom_model(
                        model=model_name, pooling=PoolingType[custom.pooling], normalization=custom.normalization,
                        sources=ModelSource(hf=custom.hf_repo), dim=custom.dim, model_file=custom.model_file,
                        description="registered by cs-platform", license="mit", size_in_gb=custom.size_gb)
                    _registered.add(model_name)
        else:
            raise ValueError(f"fastembed has no model '{model_name}' (see TextEmbedding.list_supported_models())")
        cache_dir.mkdir(parents=True, exist_ok=True)
        started = time.perf_counter()
        model = TextEmbedding(model_name, cache_dir=str(cache_dir), threads=threads)
        log.info("fastembed model %s (%d-d) ready in %.1f s (cache %s)", model_name, dim,
                 time.perf_counter() - started, cache_dir)
        return cls(model, model_name=model_name, dim=dim)

    def _run(self, texts: list[str]) -> np.ndarray:
        vecs = list(self._model.embed(texts, batch_size=16))
        mat = np.asarray(vecs, dtype=np.float32)
        if mat.shape != (len(texts), self.dim):
            raise LLMError(f"unexpected fastembed output shape {mat.shape}")
        return _normalize(mat)

    async def _embed(self, texts: list[str]) -> np.ndarray:
        loop_key = id(asyncio.get_running_loop())
        lock = self._locks.get(loop_key)
        if lock is None:
            lock = self._locks[loop_key] = asyncio.Lock()
        async with lock:  # one ONNX run at a time: concurrent runs only fight over the same cores
            try:
                return await asyncio.to_thread(self._run, texts)
            except LLMError:
                raise
            except Exception as exc:
                raise LLMError(f"fastembed embedding failed: {type(exc).__name__}: {exc}") from exc

    async def embed_documents(self, texts: list[str], titles: list[str] | None = None) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dim), dtype=np.float32)
        return await self._embed([f"passage: {t}" if self._e5 else t for t in texts])

    async def embed_query(self, text: str) -> np.ndarray:
        key = text.strip()
        cached = self._query_cache.get(key)
        if cached is not None:
            self._query_cache.move_to_end(key)
            return cached
        vec = (await self._embed([f"query: {key}" if self._e5 else key]))[0]
        self._query_cache[key] = vec
        if len(self._query_cache) > self.QUERY_CACHE:
            self._query_cache.popitem(last=False)
        return vec


# ------------------------------------------------------------------------------------------------
# Gemini
# ------------------------------------------------------------------------------------------------
def retry_delay_seconds(exc: BaseException) -> float | None:
    """The server's RetryInfo ``retryDelay`` of a 429 (google-genai APIError), if it sent one."""
    details = getattr(exc, "details", None)
    blobs: list[Any] = []
    if isinstance(details, dict):
        err = details.get("error", details)
        blobs = err.get("details", []) if isinstance(err, dict) else []
    for item in blobs if isinstance(blobs, list) else []:
        if isinstance(item, dict) and str(item.get("@type", "")).endswith("RetryInfo"):
            m = re.match(r"^\s*([\d.]+)s\s*$", str(item.get("retryDelay", "")))
            if m:
                return float(m.group(1))
    m = re.search(r"retry in ([\d.]+)\s*s", str(getattr(exc, "message", "") or exc), re.IGNORECASE)
    return float(m.group(1)) if m else None


class GeminiEmbedder(EmbeddingProvider):
    """Gemini embeddings. Batched (100 texts per request). On 429 the ingestion path waits the server's
    ``retryDelay`` (bounded); query embeddings never wait long — retrieval falls back to keywords instead."""

    name = "gemini"
    BATCH = 100
    DOC_ATTEMPTS = 4
    DOC_MAX_WAIT_S = 65.0  # per retry while ingesting (free tier asks for ~30 s)
    QUERY_MAX_WAIT_S = 1.5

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

        is_query = task_type == "RETRIEVAL_QUERY"
        attempts = 2 if is_query else self.DOC_ATTEMPTS
        max_wait = self.QUERY_MAX_WAIT_S if is_query else self.DOC_MAX_WAIT_S
        out: list[list[float]] = []
        for start in range(0, len(texts), self.BATCH):
            batch = texts[start:start + self.BATCH]
            started = time.perf_counter()
            for attempt in range(attempts):
                try:
                    resp = await self.client.aio.models.embed_content(
                        model=self.model,
                        contents=batch,
                        config=types.EmbedContentConfig(task_type=task_type, output_dimensionality=self.dim),
                    )
                    break
                except Exception as exc:
                    metrics.LLM_ERRORS.labels("gemini", "embedding").inc()
                    code = getattr(exc, "code", None)
                    delay = retry_delay_seconds(exc) if code == 429 else None
                    wait = (delay + 0.5) if delay is not None else 0.5 * 2**attempt
                    if attempt == attempts - 1 or wait > max_wait:
                        reason = "quota exhausted (429)" if code == 429 else f"{type(exc).__name__} {code or ''}"
                        raise LLMError(f"Gemini embedding failed: {reason.strip()}"
                                       + (f", server asked to retry in {delay:.0f} s" if delay else ""),
                                       retryable=True) from exc
                    log.warning("Gemini embedding %s (batch %d-%d): retrying in %.1f s", code or type(exc).__name__,
                                start, start + len(batch), wait)
                    await asyncio.sleep(wait)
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
