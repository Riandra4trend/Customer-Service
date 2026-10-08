"""Builds the configured providers once per process. Tests override via ``set_providers``."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Any

from app.config import get_settings
from app.llm.base import LLMProvider
from app.llm.embeddings import EmbeddingProvider, FastEmbedEmbedder, GeminiEmbedder, HashingEmbedder
from app.llm.gemini import GeminiProvider, NullProvider
from app.llm.ocr import GeminiOCR, NoOCR, OCRProvider, OCRUnavailable, TesseractOCR

log = logging.getLogger(__name__)


@dataclass
class Providers:
    llm: LLMProvider
    embedder: EmbeddingProvider
    ocr: OCRProvider


_providers: Providers | None = None
_background: set[asyncio.Task] = set()


def _build_embedder(gemini_client: Any) -> EmbeddingProvider:
    s = get_settings()
    choice = s.effective_embedding_provider
    explicit = s.embedding_provider is not None
    if choice == "gemini":
        if gemini_client is not None:
            return GeminiEmbedder(client=gemini_client, model=s.gemini_embedding_model, dim=s.embedding_dim)
        log.warning("EMBEDDING_PROVIDER=gemini needs a Gemini key and LLM_PROVIDER=gemini — using local hash "
                    "embeddings (keyword-grade retrieval)")
        return HashingEmbedder(dim=s.embedding_dim)
    if choice == "fastembed":
        try:
            return FastEmbedEmbedder.load(s.fastembed_model, cache_dir=s.effective_fastembed_cache_dir,
                                          threads=s.fastembed_threads)
        except ImportError:
            log.warning("fastembed is not installed — using local hash embeddings (keyword-grade retrieval). Install "
                        "it with `uv sync` (it is a project dependency).")
        except Exception as exc:  # noqa: BLE001 — download failed (offline), unknown model, broken cache, ...
            log.warning("fastembed model %s could not be loaded (%s: %s) — using local hash embeddings "
                        "(keyword-grade retrieval)%s", s.fastembed_model, type(exc).__name__, str(exc)[:200],
                        "" if explicit else ". Set EMBEDDING_PROVIDER=local to silence this.")
    return HashingEmbedder(dim=s.embedding_dim)


def build_providers() -> Providers:
    s = get_settings()
    llm: LLMProvider
    gemini_client = None
    if s.effective_llm_provider == "gemini":
        assert s.gemini_api_key is not None
        gp = GeminiProvider(
            api_key=s.gemini_api_key.get_secret_value(),
            model=s.gemini_model,
            fast_model=s.gemini_fast_model,
            timeout_s=s.gemini_timeout_seconds,
            fast_timeout_s=s.gemini_fast_timeout_seconds,
            max_retries=s.gemini_max_retries,
            thinking_budget=s.gemini_thinking_budget,
            thinking_level=s.gemini_thinking_level,
        )
        gemini_client = gp.client
        llm = gp
    else:
        if s.llm_provider == "gemini":
            log.warning("GEMINI_API_KEY not set — running with deterministic local fallbacks (no LLM)")
        llm = NullProvider()

    embedder = _build_embedder(gemini_client)

    ocr: OCRProvider = NoOCR()
    if s.effective_ocr_provider == "gemini" and gemini_client is not None:
        ocr = GeminiOCR(client=gemini_client, model=s.gemini_fast_model or s.gemini_model)
    elif s.effective_ocr_provider == "tesseract":
        try:
            ocr = TesseractOCR()
        except OCRUnavailable:
            log.warning("OCR_PROVIDER=tesseract but tesseract is not installed; OCR disabled")
    log.info("providers: llm=%s model=%s embedder=%s ocr=%s", llm.name, llm.model, embedder.model_id, ocr.name)
    return Providers(llm=llm, embedder=embedder, ocr=ocr)


def _schedule_validation(llm: LLMProvider) -> None:
    """Check the Gemini model in the background (startup or the first health request); never blocks or raises."""
    if not isinstance(llm, GeminiProvider) or llm.validated is not None:
        return
    if not get_settings().gemini_validate_on_startup:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:  # no event loop (CLI tools): validated lazily by get_llm_health()
        return
    for task in list(_background):  # a check left behind by a loop that has ended never completes
        if task.done() or task.get_loop() is not loop:
            _background.discard(task)
    if _background:
        return
    task = loop.create_task(llm.validate(), name="gemini-validate")
    _background.add(task)
    task.add_done_callback(_background.discard)


def get_providers() -> Providers:
    global _providers
    if _providers is None:
        _providers = build_providers()
        _schedule_validation(_providers.llm)
    return _providers


def set_providers(p: Providers | None) -> None:
    global _providers
    _providers = p


def get_llm_health() -> dict[str, str | None]:
    """``{"llm_model": str | None, "llm_status": "ok" | "unverified" | "error: <reason>" | "local"}`` for /ready.

    Cheap and non-blocking: the status comes from the startup check (``models.get``) and the outcome of the latest
    calls (quota exhaustion, outages); "unverified" until the first check or call finishes.
    """
    llm = get_providers().llm
    if not llm.available:
        return {"llm_model": None, "llm_status": "local"}
    _schedule_validation(llm)
    return {"llm_model": getattr(llm, "model", None) or None, "llm_status": llm.health_status()}
