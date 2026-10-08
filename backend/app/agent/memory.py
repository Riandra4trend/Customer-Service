"""Conversation memory: a deterministic per-turn digest (facts only), compressed by Gemini when long.

The model never receives the full transcript: recent messages + this summary + the current
intent's context is enough, and keeps token usage flat as conversations grow.
"""

from __future__ import annotations

import logging

from app.agent.prompts import SUMMARY_SYSTEM
from app.agent.workflows.base import Outcome, TurnContext
from app.db.session import session_scope
from app.llm.base import ChatMessage, LLMError
from app.llm.factory import get_providers
from app.models import Conversation

log = logging.getLogger(__name__)

MAX_DIGEST_LINES = 12


def digest_line(summary: str | None, turn: TurnContext, outcome: Outcome) -> str:
    parts = [f"[{outcome.intent.value}]"]
    if outcome.order_id:
        parts.append(outcome.order_id)
    parts.append(f"outcome={outcome.kind}")
    if outcome.actions_taken:
        parts.append("actions: " + "; ".join(outcome.actions_taken[:3]))
    if outcome.escalation:
        parts.append(f"escalated ({outcome.escalation.reason})")
    line = "- " + " ".join(parts)
    lines = [ln for ln in (summary or "").splitlines() if ln.strip()]
    lines.append(line[:300])
    return "\n".join(lines[-40:])


async def maybe_compress_summary(conversation_id: str) -> None:
    llm = get_providers().llm
    async with session_scope() as db:
        conv = await db.get(Conversation, conversation_id)
        if conv is None or not conv.summary:
            return
        lines = [ln for ln in conv.summary.splitlines() if ln.strip()]
        if len(lines) <= MAX_DIGEST_LINES:
            return
        if not llm.available:  # deterministic: keep the most recent digest lines
            conv.summary = "\n".join(lines[-MAX_DIGEST_LINES:])
            return
        text = conv.summary
    try:
        resp = await llm.generate(system=SUMMARY_SYSTEM, messages=[ChatMessage(role="user", text=text)],
                                  purpose="summarize", fast=True, max_output_tokens=1024, temperature=0.0)
        compressed = resp.text.strip()
    except LLMError as exc:
        log.info("summary compression skipped: %s", exc)
        compressed = "\n".join(lines[-MAX_DIGEST_LINES:])
    async with session_scope() as db:
        conv = await db.get(Conversation, conversation_id)
        if conv is not None:
            conv.summary = f"Earlier: {compressed[:900]}" if compressed else conv.summary
