"""Per-turn LLM usage accounting via a context variable (providers record, AgentRun aggregates)."""

from __future__ import annotations

import contextvars
from dataclasses import dataclass, field

from app.config import get_settings


@dataclass
class UsageTracker:
    calls: int = 0
    errors: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    latency_ms: int = 0
    by_purpose: dict[str, int] = field(default_factory=dict)

    def record(self, *, purpose: str, input_tokens: int, output_tokens: int, latency_ms: int) -> None:
        self.calls += 1
        self.input_tokens += input_tokens
        self.output_tokens += output_tokens
        self.latency_ms += latency_ms
        self.by_purpose[purpose] = self.by_purpose.get(purpose, 0) + 1

    def record_error(self) -> None:
        self.errors += 1

    @property
    def est_cost_usd(self) -> float:
        s = get_settings()
        return round(
            self.input_tokens / 1e6 * s.gemini_price_input_per_mtok
            + self.output_tokens / 1e6 * s.gemini_price_output_per_mtok,
            6,
        )


_current: contextvars.ContextVar[UsageTracker | None] = contextvars.ContextVar("llm_usage", default=None)


def current_tracker() -> UsageTracker | None:
    return _current.get()


def start_tracking() -> tuple[UsageTracker, contextvars.Token]:
    tracker = UsageTracker()
    return tracker, _current.set(tracker)


def stop_tracking(token: contextvars.Token) -> None:
    _current.reset(token)
