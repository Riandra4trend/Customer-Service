"""Customer-facing response generation.

Gemini streams the reply from the structured context. The post-guard then checks it against the
verified outcome; any violation (unverified success claim, risk leakage, prompt leakage) discards
the model text in favour of the deterministic template. Invented citations are stripped.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from app.agent.context import build_response_prompt
from app.agent.guards import post_guard
from app.agent.prompts import SYSTEM_PROMPT
from app.agent.templates import HANDOFF_NOTICE, render
from app.agent.workflows.base import Outcome, TurnContext
from app.llm.base import ChatMessage, LLMError
from app.llm.factory import get_providers
from app.rag.retriever import RetrievedChunk
from app.rag.text import tokenize

log = logging.getLogger(__name__)

DeltaFn = Callable[[str], Awaitable[None]]
ResetFn = Callable[[], Awaitable[None]]


@dataclass
class Response:
    text: str
    citations: list[dict[str, Any]] = field(default_factory=list)
    used_fallback: bool = False
    violations: list[str] = field(default_factory=list)
    first_token_ms: int | None = None


def extractive_answer(query: str, chunk: RetrievedChunk) -> str:
    text = chunk.meta.text.strip()
    if text.startswith("Q:") and "\nA:" in text:
        return text.split("\nA:", 1)[1].strip()
    units = [u.strip(" -•") for u in re.split(r"(?<=[.!?])\s+|\n+", text) if len(u.strip()) > 3]
    qt = set(tokenize(query))
    scored = [(i, len(qt & set(tokenize(u)))) for i, u in enumerate(units)]
    best = sorted((s for s in scored if s[1] > 0), key=lambda s: -s[1])[:3]
    keep = sorted(i for i, _ in best) or list(range(min(2, len(units))))
    return " ".join(units[i] for i in keep)


def fallback_text(turn: TurnContext, outcome: Outcome, chunks: list[RetrievedChunk]) -> str:
    vars_ = dict(outcome.vars)
    if outcome.template == "faq_answer" and chunks:
        top = chunks[0]
        vars_ |= {"title": top.meta.title, "version": top.meta.version_label, "ref": top.ref,
                  "excerpt": extractive_answer(turn.understanding.search_query or turn.text, top)}
    if outcome.template == "prewritten" and not vars_.get("text"):
        return render("general_fallback", turn.language)
    return render(outcome.template, turn.language, vars_)


async def _pseudo_stream(text: str, on_delta: DeltaFn) -> None:
    """Deliver template text in small pieces so every reply renders the same way client-side."""
    words = re.findall(r"\S+\s*", text)
    for i in range(0, len(words), 4):
        await on_delta("".join(words[i:i + 4]))
        await asyncio.sleep(0)


async def respond(turn: TurnContext, outcome: Outcome, *, on_delta: DeltaFn, on_reset: ResetFn) -> Response:
    lang = turn.language
    chunks = outcome.retrieval.chunks if outcome.retrieval and outcome.retrieval.ok else []
    valid_refs = {c.ref for c in chunks}
    llm = get_providers().llm
    started = time.perf_counter()
    first_token_ms: int | None = None
    text: str | None = None
    used_fallback = False
    violations: list[str] = []
    streamed = False

    if outcome.prewritten:
        text = outcome.prewritten
    elif outcome.use_llm and llm.available:
        prompt = build_response_prompt(turn, outcome, chunks)
        parts: list[str] = []
        try:
            async for chunk in llm.stream(system=SYSTEM_PROMPT, messages=[ChatMessage(role="user", text=prompt)],
                                          purpose="respond", temperature=0.3, max_output_tokens=700):
                if chunk.delta:
                    if first_token_ms is None:
                        first_token_ms = int((time.perf_counter() - started) * 1000)
                    parts.append(chunk.delta)
                    streamed = True
                    await on_delta(chunk.delta)
            text = "".join(parts)
        except LLMError as exc:
            log.warning("response generation failed, using template: %s", exc)
            used_fallback = True
            text = None
    else:
        used_fallback = outcome.use_llm  # wanted the LLM but none is available

    cited: list[str] = []
    if text is not None and text.strip():
        g = post_guard(text, success_confirmed=outcome.confirmed_success, valid_refs=valid_refs,
                       review_pending=outcome.review_pending)
        violations = g.violations
        blocking = [v for v in g.violations if v != "invalid_citation"]
        if blocking:
            log.warning("post-guard rejected model output: %s", blocking)
            text, used_fallback = None, True
        else:
            text, cited = g.text, g.cited_refs
    if not text or not text.strip():
        if streamed:
            await on_reset()
        text = fallback_text(turn, outcome, chunks)
        cited = [r for r in re.findall(r"\[(S\d+)\]", text) if r in valid_refs]
        first_token_ms = first_token_ms or int((time.perf_counter() - started) * 1000)
        await _pseudo_stream(text, on_delta)
    elif not streamed:
        first_token_ms = int((time.perf_counter() - started) * 1000)
        await _pseudo_stream(text, on_delta)

    if outcome.escalation:
        notice = HANDOFF_NOTICE[lang]
        await on_delta("\n\n" + notice)
        text = f"{text.rstrip()}\n\n{notice}"

    citations = [c.citation() for c in chunks if c.ref in cited]
    if not citations and outcome.knowledge_answer and chunks:
        citations = [chunks[0].citation()]  # the source the answer was grounded on
    return Response(text=text, citations=citations, used_fallback=used_fallback, violations=violations,
                    first_token_ms=first_token_ms)
