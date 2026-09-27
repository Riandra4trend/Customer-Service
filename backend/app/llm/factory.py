"""Builds the configured providers once per process. Tests override via ``set_providers``."""

from __future__ import annotations

import logging
from dataclasses import dataclass

from app.config import get_settings
from app.llm.base import LLMProvider
from app.llm.embeddings import EmbeddingProvider, GeminiEmbedder, HashingEmbedder
from app.llm.gemini import GeminiProvider, NullProvider
from app.llm.ocr import GeminiOCR, NoOCR, OCRProvider, OCRUnavailable, TesseractOCR

log = logging.getLogger(__name__)


@dataclass
class Providers:
    llm: LLMProvider
    embedder: EmbeddingProvider
    ocr: OCRProvider


_providers: Providers | None = None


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
            max_retries=s.gemini_max_retries,
            thinking_budget=s.gemini_thinking_budget,
        )
        gemini_client = gp.client
        llm = gp
    else:
        if s.llm_provider == "gemini":
            log.warning("GEMINI_API_KEY not set — running with deterministic local fallbacks (no LLM)")
        llm = NullProvider()

    embedder: EmbeddingProvider
    if s.effective_embedding_provider == "gemini" and gemini_client is not None:
        embedder = GeminiEmbedder(client=gemini_client, model=s.gemini_embedding_model, dim=s.embedding_dim)
    else:
        embedder = HashingEmbedder(dim=s.embedding_dim)

    ocr: OCRProvider = NoOCR()
    if s.effective_ocr_provider == "gemini" and gemini_client is not None:
        ocr = GeminiOCR(client=gemini_client, model=s.gemini_fast_model or s.gemini_model)
    elif s.effective_ocr_provider == "tesseract":
        try:
            ocr = TesseractOCR()
        except OCRUnavailable:
            log.warning("OCR_PROVIDER=tesseract but tesseract is not installed; OCR disabled")
    log.info("providers: llm=%s embedder=%s ocr=%s", llm.name, embedder.model_id, ocr.name)
    return Providers(llm=llm, embedder=embedder, ocr=ocr)


def get_providers() -> Providers:
    global _providers
    if _providers is None:
        _providers = build_providers()
    return _providers


def set_providers(p: Providers | None) -> None:
    global _providers
    _providers = p
