"""Application configuration. Every tunable lives here and is read from the environment."""

from __future__ import annotations

import os
import sys
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


def user_cache_dir() -> Path:
    """Stable per-user cache root (outside the checkout, so every copy of the backend shares downloads)."""
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = str(Path.home() / "Library" / "Caches")
    else:
        base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
    return Path(base) / "cs-platform"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    app_env: Literal["development", "test", "production"] = "development"
    app_name: str = "Customer Service Platform"
    log_level: str = "INFO"
    log_json: bool = False

    # --- Database -----------------------------------------------------------------------
    database_url: str = f"sqlite+aiosqlite:///{BACKEND_DIR / 'data' / 'cs.db'}"
    auto_create_schema: bool = True  # production: false, use `alembic upgrade head`
    seed_demo_data: bool = True

    # --- Security -----------------------------------------------------------------------
    jwt_secret: SecretStr = SecretStr("dev-only-change-me-dev-only-change-me")
    jwt_access_ttl_minutes: int = 60 * 8
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]
    rate_limit_chat_per_minute: int = 20
    rate_limit_login_per_minute: int = 10
    rate_limit_upload_per_minute: int = 20
    rate_limit_assist_per_minute: int = 30

    # --- LLM ------------------------------------------------------------------------------
    llm_provider: Literal["gemini", "local"] = "gemini"
    gemini_api_key: SecretStr | None = None
    gemini_model: str = "gemini-3.6-flash"
    gemini_fast_model: str | None = None  # model for classification/summaries/assist; defaults to gemini_model
    gemini_embedding_model: str = "gemini-embedding-001"
    # Thinking eats the output budget and adds seconds per call. Gemini 3.x takes a level (minimal|low|medium|
    # high; a level the model rejects falls back to "low", then to the model default); Gemini 2.5 takes a token
    # budget — when unset it is derived from the level (low = 512; 0 disables thinking on Flash models).
    gemini_thinking_level: str | None = "low"
    gemini_thinking_budget: int | None = None
    gemini_timeout_seconds: float = 20.0  # per call: replies and the tool-calling loop
    gemini_fast_timeout_seconds: float = 12.0  # per call: understanding, JSON, summaries, assist
    gemini_max_retries: int = 1  # one quick retry on 429/5xx, then the deterministic fallback
    gemini_validate_on_startup: bool = True  # models.get once at startup; the result shows in /ready
    # USD per 1M tokens; set to your contract price. Used only for cost estimation dashboards.
    gemini_price_input_per_mtok: float = 0.30
    gemini_price_output_per_mtok: float = 2.50

    # fastembed (free, local, multilingual) | gemini (needs a key, free tier is rate limited) | local (hash, tests).
    # Unset: fastembed when the package imports and the model loads, else local (APP_ENV=test: always local).
    embedding_provider: Literal["fastembed", "gemini", "local"] | None = None
    embedding_dim: int = 768  # hash and Gemini vectors; fastembed vectors use the model's own size
    fastembed_model: str = "intfloat/multilingual-e5-base"
    fastembed_cache_dir: Path | None = None  # default: <user cache>/cs-platform/models (shared by every checkout)
    fastembed_threads: int | None = None  # ONNX intra-op threads (None = all cores)
    ocr_provider: Literal["gemini", "tesseract", "none"] | None = None  # defaults sensibly

    # --- RAG --------------------------------------------------------------------------------
    vector_backend: Literal["memory", "pgvector"] = "memory"
    rag_top_k: int = 5
    rag_candidate_k: int = 24
    rag_min_score: float = 0.12
    rag_reranker: Literal["heuristic", "llm"] = "heuristic"
    chunk_target_tokens: int = 380
    chunk_max_tokens: int = 600

    # --- Agent ------------------------------------------------------------------------------
    agent_recent_messages: int = 10
    agent_summary_trigger_messages: int = 16
    agent_max_tool_iterations: int = 4
    agent_turn_timeout_seconds: float = 90.0
    # Safety net for the message processor: customer messages still RECEIVED after this long are re-kicked.
    agent_sweep_interval_seconds: float = 5.0
    agent_stale_message_seconds: float = 10.0
    ai_auto_refund_limit: int = 150_000  # IDR; the refund policy may lower this, never raise it
    agent_refund_limit: int = 500_000  # IDR an agent may refund without a supervisor's approval
    supervisor_refund_limit: int = 10_000_000
    # Human agents' working hours (WIB, UTC+7); the AI assistant answers 24/7.
    cs_hours_start: int = 6
    cs_hours_end: int = 24

    # --- Demo -------------------------------------------------------------------------------
    demo_simulation: bool = True  # advance orders created through checkout (PAID → … → DELIVERED)
    demo_simulation_speed: float = 1.0  # 2.0 = twice as fast

    # --- Storage / uploads ------------------------------------------------------------------
    storage_dir: Path = BACKEND_DIR / "storage"
    max_upload_mb: int = 25
    max_attachment_mb: int = 8
    clamav_host: str | None = None
    clamav_port: int = 3310

    # --- Realtime -----------------------------------------------------------------------------
    redis_url: str | None = None
    ws_heartbeat_seconds: float = 20.0
    ws_idle_timeout_seconds: float = 75.0
    ws_auth_timeout_seconds: float = 10.0

    # --- SLA (minutes) by case priority ---------------------------------------------------------
    sla_minutes: dict[str, int] = Field(
        default_factory=lambda: {"urgent": 15, "high": 60, "medium": 240, "low": 1440}
    )

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split_origins(cls, v):
        if isinstance(v, str):
            return [o.strip() for o in v.split(",") if o.strip()]
        return v

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")

    @property
    def effective_llm_provider(self) -> str:
        if self.llm_provider == "gemini" and not self.gemini_api_key:
            return "local"
        return self.llm_provider

    @property
    def effective_embedding_provider(self) -> str:
        """The configured embedder; unset means fastembed (the factory falls back to local if it can't load)."""
        chosen = self.embedding_provider or ("local" if self.app_env == "test" else "fastembed")
        if chosen == "gemini" and not self.gemini_api_key:
            return "local"
        return chosen

    @property
    def effective_fastembed_cache_dir(self) -> Path:
        if self.fastembed_cache_dir is not None:
            return self.fastembed_cache_dir
        if os.environ.get("FASTEMBED_CACHE_PATH"):
            return Path(os.environ["FASTEMBED_CACHE_PATH"])
        return user_cache_dir() / "models"

    @property
    def gemini_fast_model_name(self) -> str:
        return self.gemini_fast_model or self.gemini_model

    @property
    def effective_ocr_provider(self) -> str:
        if self.ocr_provider:
            if self.ocr_provider == "gemini" and not self.gemini_api_key:
                return "none"
            return self.ocr_provider
        return "gemini" if self.gemini_api_key else "none"

    def validate_for_production(self) -> list[str]:
        problems = []
        if self.app_env == "production":
            if "dev-only" in self.jwt_secret.get_secret_value() or len(self.jwt_secret.get_secret_value()) < 32:
                problems.append("JWT_SECRET must be a strong secret (>=32 chars) in production")
            if self.effective_llm_provider != "gemini":
                problems.append("GEMINI_API_KEY is required in production")
            if self.seed_demo_data:
                problems.append("SEED_DEMO_DATA must be false in production")
        return problems


@lru_cache
def get_settings() -> Settings:
    return Settings()
