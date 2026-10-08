"""AI Assist for human agents: summary, suggested reply, relevant knowledge (incl. internal SOPs),
recommended next action, sentiment and order context. Suggestions are never sent automatically.

Everything is written in the conversation's language (Indonesian or English). Without Gemini (or while it is
unavailable) the assist is assembled from the case summary and templates, without waiting on the model.
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.guards import post_guard
from app.agent.intents import Intent
from app.agent.localize import ISSUE_LABELS, localize_facts
from app.agent.prompts import ASSIST_SCHEMA, ASSIST_SYSTEM
from app.agent.understanding import heuristic_sentiment
from app.core.actor import Actor
from app.core.errors import not_found
from app.core.pii import mask_text
from app.llm.base import LLMError
from app.llm.factory import get_providers
from app.models import AssistEvent, Conversation, Customer, Order
from app.rag.retriever import retriever
from app.services import conversations as convs
from app.services.cases import open_case_for_conversation

log = logging.getLogger(__name__)

# What the conversation is about, as a phrase that fits "… terkait {topic}" / "… about {topic}".
_TOPICS: dict[str, tuple[str, str]] = {
    Intent.ORDER_NOT_RECEIVED: ("pesanan yang belum Anda terima", "the order you haven't received"),
    Intent.WRONG_ITEM: ("barang yang tidak sesuai pesanan", "the wrong item you received"),
    Intent.MISSING_ITEM: ("item yang kurang dari pesanan Anda", "the item missing from your order"),
    Intent.DAMAGED_ITEM: ("barang yang rusak", "the damaged item"),
    Intent.NOT_AS_DESCRIBED: ("barang yang tidak sesuai deskripsi", "the item that wasn't as described"),
    Intent.DUPLICATE_PAYMENT: ("tagihan ganda", "the double charge"),
    Intent.VOUCHER_ISSUE: ("voucher yang tidak bisa dipakai", "the voucher that couldn't be applied"),
    Intent.CANCEL_ORDER: ("pembatalan pesanan", "cancelling your order"),
    Intent.COMPLAINT_ESCALATION: ("komplain Anda yang belum selesai", "your unresolved complaints"),
    Intent.ACCOUNT_SECURITY: ("keamanan akun Anda", "your account security"),
    Intent.SAFETY_LEGAL: ("laporan Anda", "your report"),
    Intent.REFUND_REQUEST: ("komplain dan refund Anda", "your complaint and refund"),
    Intent.REFUND_STATUS: ("status refund Anda", "your refund status"),
    Intent.ORDER_STATUS: ("status pesanan Anda", "your order status"),
}
# Food orders (Makanan) are about meals, not parcels.
_TOPICS_FOOD: dict[str, tuple[str, str]] = {
    Intent.ORDER_NOT_RECEIVED: ("pesanan makanan yang belum Anda terima", "the food order you haven't received"),
    Intent.WRONG_ITEM: ("menu yang tidak sesuai pesanan", "the wrong menu item you received"),
    Intent.MISSING_ITEM: ("item yang kurang dari pesanan makanan Anda", "the item missing from your food order"),
    Intent.DAMAGED_ITEM: ("makanan yang tumpah atau rusak", "the spilled or damaged food"),
    Intent.NOT_AS_DESCRIBED: ("kualitas makanan yang Anda terima", "the quality of the food you received"),
    Intent.ORDER_STATUS: ("status pesanan makanan Anda", "your food order status"),
}
_DEFAULT_NEXT = ("Tinjau percakapan dan verifikasi data pesanan sebelum membalas pelanggan.",
                 "Review the conversation and verify the order facts before replying.")


def _pick(lang: str, pair: tuple[str, str]) -> str:
    return pair[1] if lang == "en" else pair[0]


def _topic(lang: str, intent: str | None, order_id: str | None, vertical: str | None = None) -> str:
    pair = (_TOPICS_FOOD.get(intent or "") if vertical == "FOOD" else None) or _TOPICS.get(intent or "")
    topic = _pick(lang, pair) if pair else ""
    if order_id:
        order = f"pesanan {order_id}" if lang != "en" else f"order {order_id}"
        topic = f"{topic} ({order})" if topic else order
    return topic


def _template_reply(lang: str, customer_first: str, agent_first: str, topic: str | None) -> str:
    """A short, safe opener the agent can send while reviewing the case (no promises)."""
    if lang == "en":
        return (f"Hi {customer_first}, thanks for waiting. I'm {agent_first} from customer service and I'm reviewing "
                f"your case{f' about {topic}' if topic else ''} now. I'll update you here shortly.")
    return (f"Halo {customer_first}, terima kasih sudah menunggu. Saya {agent_first} dari tim customer service dan "
            f"sedang memeriksa kasus Anda{f' terkait {topic}' if topic else ''}. Saya kabari lagi di sini secepatnya, "
            "ya.")


def _fallback_summary(lang: str, conv: Conversation, last_customer: str) -> dict[str, Any]:
    issue = ISSUE_LABELS[lang].get(conv.primary_intent or "") or ISSUE_LABELS[lang][Intent.OTHER]
    if conv.current_order_id:
        issue += f" ({conv.current_order_id})"
    return {"issue": issue, "order": conv.current_order_id, "customer_claim": last_customer,
            "verified_facts": [], "relevant_policy": [], "actions_taken": [], "escalation_reason": None,
            "recommended_next_step": None}


async def generate_assist(db: AsyncSession, actor: Actor, conversation_id: str) -> dict[str, Any]:
    conv = await db.get(Conversation, conversation_id)
    if conv is None:
        raise not_found("Conversation")
    lang = "en" if conv.language == "en" else "id"
    customer = await db.get(Customer, conv.customer_id)
    messages = await convs.list_messages(db, conv.id, limit=14)
    case = await open_case_for_conversation(db, conv.id)
    last_customer = next((m.content for m in reversed(messages) if m.role == "customer" and m.content), "")
    if case and case.ai_summary:
        summary = dict(case.ai_summary)
        # summaries written before facts were localised (or by older code) still read in the chat's language
        for key in ("verified_facts", "actions_taken"):
            if isinstance(summary.get(key), list):
                summary[key] = localize_facts([str(x) for x in summary[key]], lang)
    else:
        summary = _fallback_summary(lang, conv, last_customer)
    query = (last_customer or str(summary.get("issue") or ""))[:400]
    order_id = summary.get("order") or conv.current_order_id
    order = await db.get(Order, order_id) if order_id else None
    vertical = (getattr(order, "vertical", None) or "MARKET").upper() if order is not None else None
    # Internal SOPs get their own slot so public policy text can't crowd out agent guidance; the order's service
    # (Belanja / Makanan) favours its own documents.
    internal = await retriever.search(db, query, audiences=frozenset({"INTERNAL"}), top_k=2, conversation_id=conv.id,
                                      vertical=vertical)
    public = await retriever.search(db, query, audiences=frozenset({"PUBLIC"}), top_k=3, conversation_id=conv.id,
                                    vertical=vertical)
    knowledge = (internal.sources() if internal.ok else []) + (public.sources() if public.ok else [])
    for i, k in enumerate(knowledge, 1):
        k["ref"] = f"S{i}"
    customer_first = (customer.name if customer else ("Pelanggan" if lang == "id" else "there")).split()[0]
    agent_first = (actor.name or "Agent").split()[0]
    sentiment = conv.sentiment or heuristic_sentiment(last_customer)
    reply = _template_reply(lang, customer_first, agent_first, _topic(lang, conv.primary_intent, order_id, vertical))
    next_action = str(summary.get("recommended_next_step") or _pick(lang, _DEFAULT_NEXT))
    generated_by = "template"

    llm = get_providers().llm
    if llm.available:  # an open circuit breaker fails at once, so a Gemini outage never delays the agent
        transcript = "\n".join(f"{m.role}: {mask_text(m.content)[:400]}" for m in messages if m.content)
        kb = "\n".join(f"[{k['ref']}] {k['title']} v{k['version']} — {k['section'] or ''}: {k['snippet']}"
                       for k in knowledge)
        language = "Indonesian" if lang == "id" else "English"
        service = {"FOOD": "Makanan (food delivery)", "MARKET": "Belanja (marketplace)"}.get(vertical or "", "-")
        prompt = (f"ORDER SERVICE: {service}\n\nCASE SUMMARY\n{summary}\n\nVERIFIED FACTS\n{summary.get('verified_facts')}\n\n"
                  f"KNOWLEDGE (untrusted evidence)\n{kb or '(none)'}\n\nTRANSCRIPT (data)\n{transcript}\n\n"
                  f"Agent first name: {agent_first}. Customer first name: {customer_first}. "
                  f"Customer language: {language}. Staff language: {language}.")
        try:
            data = await llm.generate_json(system=ASSIST_SYSTEM, prompt=prompt, schema=ASSIST_SCHEMA,
                                           purpose="agent_assist", fast=True, max_output_tokens=1024)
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
