"""Support workflows: FAQ (RAG with a relevance gate), human handoff, complaints, account security, safety, small
talk (which never drops an open claim) and the bounded Gemini tool-calling loop for everything else."""

from __future__ import annotations

import logging
import re
from typing import Any

from app.agent.context import build_loop_prompt
from app.agent.intents import CLAIM_INTENTS, Intent
from app.agent.prompts import SYSTEM_PROMPT
from app.agent.tools.base import REGISTRY
from app.agent.tools.definitions import LLM_TOOL_NAMES
from app.agent.workflows.base import (
    Escalation,
    Outcome,
    TurnContext,
    action_order_id,
    handoff_action,
    item_label,
    order_choices,
    order_facts,
    pending_valid,
    reply,
    rupiah,
    tr,
)
from app.config import get_settings
from app.llm.base import ChatMessage, LLMError, ToolResultMessage, ToolSpec
from app.llm.factory import get_providers
from app.rag.retriever import RetrievalResult, answers_question
from app.rag.text import tokenize, vertical_hint

log = logging.getLogger(__name__)

_DOMAIN_TOKENS = {"refund": "refund", "complaint": "refund", "wrong_item": "refund", "missing_item": "refund",
                  "not_as_described": "refund", "damaged": "refund", "fake": "refund", "warranty": "refund",
                  "photo_evidence": "refund", "compensation": "refund", "stale": "refund", "cold": "refund",
                  "delivery": "delivery", "courier": "delivery", "late": "delivery", "not_received": "delivery",
                  "package": "delivery", "tracking": "delivery", "address": "delivery", "contact": "delivery",
                  "tip": "delivery",
                  "payment": "payment", "double_charge": "payment", "wallet": "payment", "balance": "payment",
                  "cash": "payment",
                  "voucher": "voucher", "discount": "voucher", "min_spend": "voucher",
                  "cancel": "cancellation", "account": "account", "security": "account"}
CLAIM_PENDINGS = ("awaiting_photo", "awaiting_item", "confirm_refund")


def guess_domains(text: str) -> list[str] | None:
    doms = {_DOMAIN_TOKENS[t] for t in tokenize(text) if t in _DOMAIN_TOKENS}
    return sorted(doms) or None


def faq_gate(query: str, res: RetrievalResult) -> bool:
    """Whether the retrieved top chunk really answers the question (see ``answers_question``)."""
    return answers_question(query, res)


# A general question about deliveries ("Driver tidak bisa dihubungi", "Kompensasi kalau makanan terlambat?") is
# answered from the policy, and the customer's orders on their way are offered as buttons in case it is about one.
# ("dihubungi" alone may be about reaching CS, "driver" alone about tips, "kompensasi" alone about the terms.)
_ORDER_TOPICS = frozenset({"late", "not_received", "tracking"})
_ACTIVE = ("PAID", "PROCESSING", "SHIPPED")


async def _active_order_buttons(turn: TurnContext, query: str) -> list[dict[str, Any]]:
    toks = set(tokenize(f"{query} {turn.text}"))
    if not (toks & _ORDER_TOPICS or {"courier", "contact"} <= toks):
        return []
    hint = vertical_hint(turn.text)
    res = await turn.call("list_recent_orders", {"limit": 10, **({"vertical": hint} if hint else {})})
    if not res.ok:
        return []
    rank = {s: i for i, s in enumerate(("SHIPPED", "PROCESSING", "PAID"))}
    active = sorted((o for o in res.data.get("orders", []) if o["status"] in _ACTIVE),
                    key=lambda o: rank[o["status"]])  # stable: newest first within a status
    # a reply with an explicit intent: a click shows that order's status whatever question is still open
    return [reply(b["label"], tr(turn.language, f"Status pesanan {b['action']['order_id']}",
                                 f"Status of order {b['action']['order_id']}"),
                  intent="ORDER_STATUS", order_id=b["action"]["order_id"])
            for b in order_choices(active[:2], turn.language)]


async def faq(turn: TurnContext) -> Outcome:
    lang = turn.language
    query = turn.understanding.search_query or turn.text
    res = await turn.retrieve(query, guess_domains(f"{query} {turn.text}"))
    base = {"intent": turn.intent, "workflow": "faq", "retrieval": res, "clear_pending": False}
    if not res.ok:
        return Outcome(kind="info", template="knowledge_unavailable", suggested_actions=[handoff_action(lang)],
                       guidance="Knowledge search failed. Do not answer from memory; say the information system is "
                                "unavailable and offer a human agent.", use_llm=False, **base)
    orders = await _active_order_buttons(turn, query)
    hint = tr(lang, "\n\nKalau ini tentang pesanan Anda yang sedang berjalan, pilih pesanannya di bawah dan saya cek "
                    "statusnya.",
              "\n\nIf this is about one of your orders on its way, pick it below and I'll check it.") if orders else ""
    if not res.chunks or not (faq_gate(turn.text, res) or faq_gate(query, res)):
        turn.stage("faq_gate", passed=False, top=res.top_score)
        return Outcome(kind="info", template="faq_not_found", vars={"order_hint": hint},
                       suggested_actions=orders + [handoff_action(lang)],
                       guidance="No approved knowledge matched. Say you couldn't find official information and offer "
                                "a human agent. Do not guess.", use_llm=False, **base)
    return Outcome(kind="answer", template="faq_answer", knowledge_answer=True, vars={"order_hint": hint},
                   policy_refs=[f"{c.meta.title} v{c.meta.version_label}" for c in res.chunks[:2]],
                   suggested_actions=orders,
                   facts=[f"Customer has {len(orders)} order(s) on the way (shown as buttons)"] if orders else [],
                   guidance="Answer the question using ONLY the retrieved knowledge, citing each fact with its source "
                            "id like [S1]. If the knowledge does not fully answer it, say what is known and "
                            "offer a human agent."
                            + (" End with one short sentence offering to check their order on its way (buttons are "
                               "shown below the reply)." if orders else ""), **base)


def _handoff(turn: TurnContext, *, template: str, reason: str, queue: str, priority: str, next_step: str,
             claim: str | None = None, facts: list[str] | None = None, guidance: str = "",
             use_llm: bool = False, order_id: str | None = None) -> Outcome:
    return Outcome(intent=turn.intent, workflow="handoff", kind="escalate", template=template,
                   customer_claim=claim or f"Customer message: {turn.text[:300]}", facts=facts or [],
                   order_id=order_id or turn.current_order_id, use_llm=use_llm,
                   escalation=Escalation(reason=reason, queue=queue, priority=priority, next_step=next_step),
                   guidance=guidance or "Acknowledge briefly; the system appends the handoff notice.")


QUEUE_BY_INTENT = {
    "ORDER_NOT_RECEIVED": "delivery", "WRONG_ITEM": "refund", "MISSING_ITEM": "refund", "DAMAGED_ITEM": "refund",
    "NOT_AS_DESCRIBED": "refund", "REFUND_REQUEST": "refund", "REFUND_STATUS": "refund",
    "DUPLICATE_PAYMENT": "payment", "VOUCHER_ISSUE": "voucher", "CANCEL_ORDER": "general", "ORDER_STATUS": "delivery",
}


async def human_request(turn: TurnContext) -> Outcome:
    """Hand over with everything the agent needs: the order, its refunds, the open claim and what was said."""
    previous = turn.internal.get("previous_intent") or ""
    pend = turn.pending_action if pending_valid(turn.pending_action) else None
    # "saya mau lapor ke CS karena pesanan saya salah": the problem in the same message decides the queue
    mentioned = next((i.value for i in turn.understanding.secondary if i in CLAIM_INTENTS), None)
    queue = QUEUE_BY_INTENT.get((pend or {}).get("intent") or mentioned or previous, "general")
    order_id = action_order_id(turn) or turn.understanding.entities.order_id or (pend or {}).get("order_id") \
        or turn.current_order_id
    facts: list[str] = []
    if order_id:
        order = await turn.call("get_order", {"order_id": order_id})
        if order.ok:
            facts += order_facts(order.data)
            refunds = await turn.call("get_refund_status", {"order_id": order_id})
            for r in (refunds.data.get("refunds", []) if refunds.ok else [])[:3]:
                facts.append(f"Refund {r['refund_id']}: {rupiah(r['amount'])} {r['status']} ({r.get('reason_code')})")
        else:
            order_id = None
    if pend and pend.get("type") in CLAIM_PENDINGS:
        data = pend.get("data", {})
        lines = ", ".join(item_label(line, with_qty=True) for line in data.get("lines") or [])
        facts.append(f"Open claim before the handoff: {data.get('reason') or pend.get('intent')}"
                     + (f" for {lines}" if lines else "")
                     + (f", {rupiah(data.get('amount'))}" if data.get("amount") else "")
                     + f" (waiting for: {pend['type'].replace('_', ' ')})")
    digest = [ln.strip("- ").strip() for ln in (turn.summary or "").splitlines() if ln.strip()][-3:]
    if digest:
        facts.append("Earlier in this chat: " + " | ".join(digest))
    said = [c for role, c in turn.recent if role == "customer" and c][-2:]
    quoted = " / ".join(f'"{c[:160]}"' for c in said)
    claim = (tr(turn.language, "Pelanggan meminta bicara dengan agen", "Customer asked to speak with a human agent")
             + (tr(turn.language, f" setelah menulis: {quoted}", f" after saying: {quoted}") if said else ""))
    about = tr(turn.language, f" terkait {order_id}", f" about {order_id}") if order_id else ""
    return _handoff(turn, template="handoff_human", reason="customer_request", queue=queue, priority="medium",
                    next_step=tr(turn.language, f"Baca ringkasan dan percakapan, lalu lanjutkan permintaan pelanggan"
                                                f"{about}.",
                                 f"Read the summary and the conversation, then continue the customer's "
                                 f"request{about}."),
                    claim=claim, facts=facts, order_id=order_id)


async def account_security(turn: TurnContext) -> Outcome:
    lang = turn.language
    return _handoff(turn, template="account_security", reason="account_takeover", queue="account_security",
                    priority="urgent",
                    claim=tr(lang, f"Pelanggan melaporkan dugaan akses akun tanpa izin / penipuan OTP: "
                                   f"{turn.text[:200]}",
                             f"Customer reports possible unauthorised account access or an OTP scam: "
                             f"{turn.text[:200]}"),
                    next_step=tr(lang, "Verifikasi identitas, amankan akun (paksa logout / reset), tinjau aktivitas "
                                       "terakhir.",
                                 "Verify identity, secure the account (force logout / reset), review recent activity."))


_HARM_RX = re.compile(r"keracunan|poison|luka|injur|meledak|explod|terbakar|kebakaran|fire|korslet|kesetrum|shock|"
                      r"alergi|sesak|rumah sakit|hospital|dirawat|pelecehan|harass|kekerasan|assault|diancam|threat",
                      re.IGNORECASE)
_PRODUCT_HARM_RX = re.compile(r"keracunan|poison|meledak|explod|terbakar|kebakaran|fire|korslet|kesetrum|shock|alergi|"
                              r"setelah (?:makan|minum|memakai|pakai)", re.IGNORECASE)


async def safety_legal(turn: TurnContext) -> Outcome:
    """Injury, poisoning or a dangerous product → safety guidance; police / lawyer / lawsuit → legal wording."""
    lang = turn.language
    harmed = bool(_HARM_RX.search(turn.text))
    out = _handoff(turn, template="safety" if harmed else "legal", reason="safety_or_legal", queue="legal_safety",
                   priority="urgent",
                   claim=tr(lang, f"Pelanggan melaporkan insiden keselamatan / keluhan hukum: {turn.text[:200]}",
                            f"Customer reports a safety incident or legal complaint: {turn.text[:200]}"),
                   next_step=tr(lang, "Ikuti SOP keselamatan & hukum; tanggapi dalam SLA mendesak.",
                                "Follow the safety & legal SOP; respond within the urgent SLA."))
    if harmed and _PRODUCT_HARM_RX.search(turn.text):
        out.vars = {"advice": tr(lang, " Hentikan pemakaian produk tersebut dan simpan kemasannya.",
                                 " Please stop using the product and keep its packaging.")}
    return out


async def complaint(turn: TurnContext) -> Outcome:
    lang = turn.language
    res = await turn.call("get_previous_cases", {"limit": 10})
    cases = res.data.get("cases", []) if res.ok else []
    open_cases = [c for c in cases if not c["resolved"]]
    facts = [f"{len(cases)} previous case(s); {len(open_cases)} unresolved"] + [
        f"Case {c['reference']} ({c['queue']}, {c['status']}, {c['created_at'][:10]}): {c.get('issue') or '-'}"
        for c in cases[:5]]
    open_line = ((f", {len(open_cases)} di antaranya belum selesai" if lang == "id"
                  else f", {len(open_cases)} of them still open") if open_cases else "")
    out = _handoff(turn, template="complaint_escalation", reason="repeated_complaints", queue="complaints",
                   priority="high", facts=facts,
                   claim=tr(lang, "Pelanggan menyatakan komplain sebelumnya tidak pernah selesai",
                            "Customer says previous complaints were never resolved"),
                   next_step=tr(lang, "Tinjau kasus-kasus sebelumnya, tangani sampai tuntas, dan kabari pelanggan.",
                                "Review the linked previous cases, own the resolution end-to-end, update the "
                                "customer."))
    out.vars = {"count": len(cases), "open_line": open_line}
    out.actions_taken = ["Reviewed previous cases"]
    return out


async def pending_reminder(turn: TurnContext) -> Outcome | None:
    """Small talk while a claim waits for a photo / an item / a confirmation: keep it open and say what's next."""
    pend = turn.pending_action if pending_valid(turn.pending_action) else None
    if not pend or pend.get("type") not in CLAIM_PENDINGS:
        return None
    lang, data, oid = turn.language, pend.get("data", {}), pend.get("order_id")
    base = {"intent": turn.intent, "workflow": "smalltalk", "kind": "smalltalk", "order_id": oid, "use_llm": False,
            "clear_pending": False}
    if pend["type"] == "awaiting_photo":
        items = ", ".join(item_label(line, with_qty=True) for line in data.get("lines") or []) or (
            "barang yang Anda terima" if lang == "id" else "what you received")
        return Outcome(template="pending_photo", vars={"items": items},
                       suggested_actions=[reply("Saya tidak punya foto" if lang == "id" else "I don't have a photo")],
                       **base)
    if pend["type"] == "confirm_refund":
        amount = rupiah(data.get("amount"))
        label = (("Ya, pesanan ini" if lang == "id" else "Yes, this order") if data.get("review") else
                 (f"Ajukan refund {amount}" if lang == "id" else f"Request a {amount} refund"))
        return Outcome(template="pending_confirm", vars={"order_id": oid}, suggested_actions=[
            {"label": label,
             "action": {"type": "confirm", "action_id": pend["id"], "intent": pend["intent"], "order_id": oid}},
            {"label": "Bukan pesanan ini" if lang == "id" else "Not this order",
             "action": {"type": "decline", "action_id": pend["id"], "intent": pend["intent"], "order_id": oid}}],
            **base)
    chips: list[dict[str, Any]] = []
    if oid:
        res = await turn.call("get_order", {"order_id": oid})
        if res.ok:
            chips = [{"label": i["name"], "action": {"type": "select_items", "items": [i["name"]],
                                                     "intent": pend["intent"], "order_id": oid}}
                     for i in res.data.get("items", [])[:6]]
    return Outcome(template="pending_item", vars={"order_id": oid}, suggested_actions=chips, **base)


async def greeting(turn: TurnContext) -> Outcome:
    lang = turn.language
    reminder = await pending_reminder(turn)
    if reminder is not None:
        return reminder
    return Outcome(intent=turn.intent, workflow="smalltalk", kind="smalltalk", template="greeting",
                   vars={"name": turn.customer_name.split()[0]}, use_llm=False, clear_pending=False,
                   suggested_actions=[reply("Lacak pesanan saya" if lang == "id" else "Track my order",
                                            intent="ORDER_STATUS"),
                                      reply("Ajukan komplain" if lang == "id" else "File a complaint",
                                            intent="REFUND_REQUEST"),
                                      reply("Berapa lama proses refund?" if lang == "id" else "How long do refunds "
                                                                                              "take?",
                                            intent="FAQ")])


async def thanks(turn: TurnContext) -> Outcome:
    reminder = await pending_reminder(turn)
    if reminder is not None:
        return reminder
    return Outcome(intent=turn.intent, workflow="smalltalk", kind="smalltalk", template="thanks",
                   vars={"name": turn.customer_name.split()[0]}, use_llm=False, clear_pending=False)


# ------------------------------------------------------------------------------------------------
# Bounded agentic loop (Gemini function calling) for requests outside the explicit workflows
# ------------------------------------------------------------------------------------------------
def _renumber(res: RetrievalResult, counter: list[int]) -> dict[str, str]:
    mapping = {}
    for c in res.chunks:
        counter[0] += 1
        new = f"S{counter[0]}"
        mapping[c.ref] = new
        c.ref = new
    return mapping


async def general(turn: TurnContext) -> Outcome:
    lang = turn.language
    llm = get_providers().llm
    if not llm.available or turn.internal.get("llm_failed"):  # (failed earlier this turn: answer right away)
        return await _general_without_llm(turn)
    reminder = await pending_reminder(turn) if turn.understanding.intent == Intent.OTHER and len(
        turn.text.split()) <= 4 and not turn.has_photo else None
    if reminder is not None:
        return reminder
    s = get_settings()
    tools = [ToolSpec(name=n, description=REGISTRY[n].description, parameters=REGISTRY[n].parameters)
             for n in LLM_TOOL_NAMES]
    messages = [ChatMessage(role="user", text=build_loop_prompt(turn))]
    counter = [0]
    retrievals: list[RetrievalResult] = []
    final_text = ""
    confirmed = False
    try:
        for _ in range(s.agent_max_tool_iterations):
            resp = await llm.generate(system=SYSTEM_PROMPT, messages=messages, tools=tools, purpose="agent_loop",
                                      temperature=0.2, max_output_tokens=2048)
            if not resp.tool_calls:
                final_text = resp.text
                break
            messages.append(resp.as_message())
            results = []
            for call in resp.tool_calls[:4]:
                if call.name not in LLM_TOOL_NAMES:  # the model may only use the declared tool subset
                    results.append(ToolResultMessage(call.name, {"status": "denied", "error": "tool not allowed"},
                                                     call.id))
                    continue
                before = len(turn.internal.get("loop_retrievals", []))
                r = await turn.call(call.name, call.args)
                payload = r.for_llm()
                new_retrievals = turn.internal.get("loop_retrievals", [])[before:]
                for rr in new_retrievals:
                    mapping = _renumber(rr, counter)
                    retrievals.append(rr)
                    for item in payload.get("result", {}).get("results", []):
                        item["ref"] = mapping.get(item["ref"], item["ref"])
                if r.ok and REGISTRY[call.name].risk == "financial" and \
                        payload.get("result", {}).get("status") == "completed":
                    confirmed = True
                results.append(ToolResultMessage(call.name, payload, call.id))
            messages.append(ChatMessage(role="tool", tool_results=results))
        else:
            final_text = ""
    except LLMError as exc:
        log.warning("agent loop failed: %s", exc)
        turn.internal["llm_failed"] = True
        return await _general_without_llm(turn)

    merged = RetrievalResult(query=turn.text, chunks=[c for r in retrievals for c in r.chunks])
    handoff = turn.internal.get("handoff_request")
    if handoff:
        return Outcome(intent=turn.intent, workflow="agent_loop", kind="escalate", template="handoff_human",
                       retrieval=merged, customer_claim=f"Customer message: {turn.text[:300]}",
                       escalation=Escalation(reason=handoff["reason"], queue=handoff["queue"],
                                             priority=handoff["priority"], detail=handoff.get("detail"),
                                             next_step=tr(lang, "Lanjutkan permintaan pelanggan.",
                                                          "Continue the customer's request.")),
                       prewritten=final_text or None, confirmed_success=confirmed,
                       guidance="Acknowledge; the system appends the handoff notice.")
    if not final_text.strip():
        return Outcome(intent=turn.intent, workflow="agent_loop", kind="info", template="general_fallback",
                       suggested_actions=[handoff_action(lang)], use_llm=False, clear_pending=False)
    return Outcome(intent=turn.intent, workflow="agent_loop", kind="answer", template="prewritten",
                   vars={"text": final_text}, retrieval=merged, prewritten=final_text, confirmed_success=confirmed,
                   knowledge_answer=bool(merged.chunks), clear_pending=False)


async def _general_without_llm(turn: TurnContext) -> Outcome:
    """No LLM: an open claim waits for the customer; otherwise the knowledge base if it really answers, else ask."""
    lang = turn.language
    reminder = await pending_reminder(turn) if not turn.has_photo else None
    if reminder is not None and len(turn.text.split()) <= 6:
        return reminder
    if turn.has_photo and not reminder:
        from app.agent.workflows.orders import refund_request  # a photo out of the blue starts a complaint

        return await refund_request(turn)
    res = await turn.retrieve(turn.text, guess_domains(turn.text))
    if res.ok and res.chunks and faq_gate(turn.text, res):
        return Outcome(intent=Intent.FAQ, workflow="faq", kind="answer", template="faq_answer", retrieval=res,
                       knowledge_answer=True, use_llm=False, clear_pending=False)
    turn.stage("faq_gate", passed=False, top=res.top_score if res.ok else None)
    return Outcome(intent=turn.intent, workflow="general", kind="info", template="general_fallback", use_llm=False,
                   clear_pending=False,
                   suggested_actions=[reply("Lacak pesanan saya" if lang == "id" else "Track my order",
                                            intent="ORDER_STATUS"),
                                      reply("Ajukan komplain" if lang == "id" else "File a complaint",
                                            intent="REFUND_REQUEST"),
                                      handoff_action(lang)])

