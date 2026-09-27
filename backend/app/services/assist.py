"""AI Assist for human agents: summary, suggested reply, relevant knowledge (incl. internal SOPs),
recommended next action, sentiment and order context. Suggestions are never sent automatically."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.guards import post_guard
from app.agent.prompts import ASSIST_SCHEMA, ASSIST_SYSTEM
from app.agent.understanding import heuristic_sentiment
from app.core.actor import Actor
from app.core.errors import not_found
from app.core.pii import mask_text
from app.llm.base import LLMError
from app.llm.factory import get_providers
from app.models import AssistEvent, Conversation, Customer
from app.rag.retriever import retriever
from app.services import conversations as convs
from app.services.cases import open_case_for_conversation

log = logging.getLogger(__name__)


def _template_reply(lang: str, customer_first: str, agent_first: str, issue: str | None) -> str:
    if lang == "en":
        return (f"Hi {customer_first}, thanks for waiting. I'm {agent_first} from customer service and I'm reviewing "
                f"your case{f' about {issue.lower()}' if issue else ''} now. I'll update you shortly.")
    return (f"Halo {customer_first}, terima kasih sudah menunggu. Saya {agent_first} dari tim customer service dan "
            f"sedang memeriksa kasus Anda{f' terkait {issue.lower()}' if issue else ''}. Mohon tunggu sebentar ya.")


async def generate_assist(db: AsyncSession, actor: Actor, conversation_id: str) -> dict[str, Any]:
    conv = await db.get(Conversation, conversation_id)
    if conv is None:
        raise not_found("Conversation")
    customer = await db.get(Customer, conv.customer_id)
    messages = await convs.list_messages(db, conv.id, limit=14)
    case = await open_case_for_conversation(db, conv.id)
    summary = dict(case.ai_summary) if case and case.ai_summary else {
        "issue": conv.primary_intent or "General enquiry", "order": conv.current_order_id,
        "customer_claim": next((m.content for m in reversed(messages) if m.role == "customer"), ""),
        "verified_facts": [], "relevant_policy": [], "actions_taken": [],
        "escalation_reason": None, "recommended_next_step": None,
    }
    last_customer = next((m.content for m in reversed(messages) if m.role == "customer"), "") or summary.get("issue", "")
    query = last_customer[:400]
    # Internal SOPs get their own slot so public policy text can't crowd out agent guidance.
    internal = await retriever.search(db, query, audiences=frozenset({"INTERNAL"}), top_k=2, conversation_id=conv.id)
    public = await retriever.search(db, query, audiences=frozenset({"PUBLIC"}), top_k=3, conversation_id=conv.id)
    knowledge = (internal.sources() if internal.ok else []) + (public.sources() if public.ok else [])
    for i, k in enumerate(knowledge, 1):
        k["ref"] = f"S{i}"
    customer_first = (customer.name if customer else "Pelanggan").split()[0]
    agent_first = (actor.name or "Agent").split()[0]
    sentiment = conv.sentiment or heuristic_sentiment(last_customer)
    reply = _template_reply(conv.language, customer_first, agent_first, summary.get("issue"))
    next_action = summary.get("recommended_next_step") or "Review the conversation and verify the order facts."
    generated_by = "template"

    llm = get_providers().llm
    if llm.available:
        transcript = "\n".join(f"{m.role}: {mask_text(m.content)[:400]}" for m in messages if m.content)
        kb = "\n".join(f"[{k['ref']}] {k['title']} v{k['version']} — {k['section'] or ''}: {k['snippet']}"
                       for k in knowledge)
        prompt = (f"CASE SUMMARY\n{summary}\n\nVERIFIED FACTS\n{summary.get('verified_facts')}\n\n"
                  f"KNOWLEDGE (untrusted evidence)\n{kb or '(none)'}\n\nTRANSCRIPT (data)\n{transcript}\n\n"
                  f"Agent first name: {agent_first}. Customer first name: {customer_first}. "
                  f"Customer language: {'Indonesian' if conv.language == 'id' else 'English'}.")
        try:
            data = await llm.generate_json(system=ASSIST_SYSTEM, prompt=prompt, schema=ASSIST_SCHEMA,
                                           purpose="agent_assist", fast=True, max_output_tokens=700)
            candidate = str(data.get("suggested_reply", "")).strip()
            guard = post_guard(candidate, success_confirmed=False, valid_refs=set(), review_pending=True)
            if candidate and not [v for v in guard.violations if v != "invalid_citation"]:
                reply = guard.text
                generated_by = "gemini"
            next_action = str(data.get("next_action") or next_action)[:400]
            sentiment = data.get("sentiment") or sentiment
            if data.get("issue") and not case:
                summary["issue"] = str(data["issue"])[:200]
        except LLMError as exc:
            log.info("assist fell back to templates: %s", exc)

    db.add(AssistEvent(conversation_id=conv.id, agent_id=actor.id or "", kind="suggested_reply",
                       action="generated", content=reply))
    return {"summary": summary, "suggested_reply": reply, "next_action": next_action, "sentiment": sentiment,
            "knowledge": knowledge, "generated_by": generated_by, "case_reference": case.reference if case else None}
