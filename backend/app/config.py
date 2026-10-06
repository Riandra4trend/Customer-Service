"""Application configuration. Every tunable lives here and is read from the environment."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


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
    gemini_model: str = "gemini-2.5-flash"
    gemini_fast_model: str | None = None  # optional cheaper model for classification/summaries
    gemini_embedding_model: str = "gemini-embedding-001"
    gemini_thinking_budget: int | None = None  # e.g. 0 disables thinking on Flash models (lower latency)
    gemini_timeout_seconds: float = 30.0
    gemini_max_retries: int = 2
    # USD per 1M tokens; set to your contract price. Used only for cost estimation dashboards.
    gemini_price_input_per_mtok: float = 0.30
    gemini_price_output_per_mtok: float = 2.50

    embedding_provider: Literal["gemini", "local"] | None = None  # defaults to llm provider
    embedding_dim: int = 768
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
    ai_auto_refund_limit: int = 150_000  # IDR; the refund policy may lower this, never raise it
    agent_refund_limit: int = 500_000  # IDR an agent may refund without a supervisor's approval
    supervisor_refund_limit: int = 10_000_000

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
        chosen = self.embedding_provider or self.effective_llm_provider
        if chosen == "gemini" and not self.gemini_api_key:
            return "local"
        return chosen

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
