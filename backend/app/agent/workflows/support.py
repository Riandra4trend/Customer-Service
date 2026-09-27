"""Support workflows: FAQ (RAG), human handoff, complaints, account security, safety, small talk and the
bounded Gemini tool-calling loop for everything else."""

from __future__ import annotations

import logging

from app.agent.context import build_loop_prompt
from app.agent.intents import Intent
from app.agent.prompts import SYSTEM_PROMPT
from app.agent.tools.base import REGISTRY
from app.agent.tools.definitions import LLM_TOOL_NAMES
from app.agent.workflows.base import Escalation, Outcome, TurnContext, handoff_action, reply
from app.config import get_settings
from app.llm.base import ChatMessage, LLMError, ToolResultMessage, ToolSpec
from app.llm.factory import get_providers
from app.rag.retriever import RetrievalResult
from app.rag.text import tokenize

log = logging.getLogger(__name__)

_DOMAIN_TOKENS = {"refund": "refund", "delivery": "delivery", "courier": "delivery", "late": "delivery",
                  "not_received": "delivery", "payment": "payment", "double_charge": "payment", "wallet": "payment",
                  "balance": "payment", "voucher": "voucher", "discount": "voucher", "min_spend": "voucher",
                  "cancel": "cancellation", "account": "account", "security": "account"}


def guess_domains(text: str) -> list[str] | None:
    doms = {_DOMAIN_TOKENS[t] for t in tokenize(text) if t in _DOMAIN_TOKENS}
    return sorted(doms) or None


async def faq(turn: TurnContext) -> Outcome:
    lang = turn.language
    query = turn.understanding.search_query or turn.text
    res = await turn.retrieve(query, guess_domains(f"{query} {turn.text}"))
    base = dict(intent=turn.intent, workflow="faq", retrieval=res)
    if not res.ok:
        return Outcome(kind="info", template="knowledge_unavailable", suggested_actions=[handoff_action(lang)],
                       guidance="Knowledge search failed. Do not answer from memory; say the information system is "
                                "unavailable and offer a human agent.", use_llm=False, **base)
    if not res.chunks:
        return Outcome(kind="info", template="faq_not_found", suggested_actions=[handoff_action(lang)],
                       guidance="No approved knowledge matched. Say you couldn't find official information and offer "
                                "a human agent. Do not guess.", use_llm=False, **base)
    return Outcome(kind="answer", template="faq_answer", knowledge_answer=True,
                   policy_refs=[f"{c.meta.title} v{c.meta.version_label}" for c in res.chunks[:2]],
                   guidance="Answer the question using ONLY the retrieved knowledge, citing each fact with its "
                            "source id like [S1]. If the knowledge does not fully answer it, say what is known and "
                            "offer a human agent.", **base)


def _handoff(turn: TurnContext, *, template: str, reason: str, queue: str, priority: str, next_step: str,
             claim: str | None = None, facts: list[str] | None = None, guidance: str = "",
             use_llm: bool = False) -> Outcome:
    return Outcome(intent=turn.intent, workflow="handoff", kind="escalate", template=template,
                   customer_claim=claim or f"Customer message: {turn.text[:300]}", facts=facts or [],
                   order_id=turn.current_order_id, use_llm=use_llm,
                   escalation=Escalation(reason=reason, queue=queue, priority=priority, next_step=next_step),
                   guidance=guidance or "Acknowledge briefly; the system appends the handoff notice.")


QUEUE_BY_INTENT = {
    "ORDER_NOT_RECEIVED": "delivery", "WRONG_ITEM": "refund", "MISSING_ITEM": "refund", "DAMAGED_ITEM": "refund",
    "REFUND_REQUEST": "refund", "REFUND_STATUS": "refund", "DUPLICATE_PAYMENT": "payment", "VOUCHER_ISSUE": "voucher",
    "CANCEL_ORDER": "general", "ORDER_STATUS": "delivery",
}


async def human_request(turn: TurnContext) -> Outcome:
    queue = QUEUE_BY_INTENT.get(turn.internal.get("previous_intent") or "", "general")
    return _handoff(turn, template="handoff_human", reason="customer_request", queue=queue, priority="medium",
                    next_step="Read the conversation and continue helping the customer.",
                    claim="Customer asked to speak with a human agent")


async def account_security(turn: TurnContext) -> Outcome:
    return _handoff(turn, template="account_security", reason="account_takeover", queue="account_security",
                    priority="urgent", claim="Customer reports possible unauthorised account access",
                    next_step="Verify identity, secure the account (force logout / reset), review recent activity.")


async def safety_legal(turn: TurnContext) -> Outcome:
    return _handoff(turn, template="safety", reason="safety_or_legal", queue="legal_safety", priority="urgent",
                    claim="Customer reports a safety incident or legal complaint",
                    next_step="Follow the safety & legal SOP; respond within the urgent SLA.")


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
                   priority="high", claim="Customer says previous complaints were never resolved", facts=facts,
                   next_step="Review the linked previous cases, own the resolution end-to-end, update the customer.")
    out.vars = {"count": len(cases), "open_line": open_line}
    out.actions_taken = ["Reviewed previous cases"]
    return out


async def greeting(turn: TurnContext) -> Outcome:
    lang = turn.language
    return Outcome(intent=turn.intent, workflow="smalltalk", kind="smalltalk", template="greeting",
                   vars={"name": turn.customer_name.split()[0]}, use_llm=False,
                   suggested_actions=[reply("Pesanan saya di mana?" if lang == "id" else "Where is my order?"),
                                      reply("Berapa lama proses refund?" if lang == "id" else "How long do refunds take?"),
                                      reply("Voucher saya tidak bisa dipakai" if lang == "id"
                                            else "My voucher doesn't work")])


async def thanks(turn: TurnContext) -> Outcome:
    return Outcome(intent=turn.intent, workflow="smalltalk", kind="smalltalk", template="thanks",
                   vars={"name": turn.customer_name.split()[0]}, use_llm=False)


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
    if not llm.available:
        return await _general_without_llm(turn)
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
                                      temperature=0.2, max_output_tokens=1024)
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
                                             next_step="Continue the customer's request."),
                       prewritten=final_text or None, confirmed_success=confirmed,
                       guidance="Acknowledge; the system appends the handoff notice.")
    if not final_text.strip():
        return Outcome(intent=turn.intent, workflow="agent_loop", kind="info", template="general_fallback",
                       suggested_actions=[handoff_action(lang)], use_llm=False)
    return Outcome(intent=turn.intent, workflow="agent_loop", kind="answer", template="prewritten",
                   vars={"text": final_text}, retrieval=merged, prewritten=final_text, confirmed_success=confirmed,
                   knowledge_answer=bool(merged.chunks))


async def _general_without_llm(turn: TurnContext) -> Outcome:
    """No LLM: try the knowledge base; if nothing relevant, ask the customer to rephrase."""
    lang = turn.language
    res = await turn.retrieve(turn.text, guess_domains(turn.text))
    if res.ok and res.chunks and res.chunks[0].score >= 0.35:
        return Outcome(intent=Intent.FAQ, workflow="faq", kind="answer", template="faq_answer", retrieval=res,
                       knowledge_answer=True, use_llm=False)
    return Outcome(intent=turn.intent, workflow="general", kind="info", template="general_fallback", use_llm=False,
                   suggested_actions=[reply("Pesanan saya di mana?" if lang == "id" else "Where is my order?"),
                                      reply("Saya mau refund" if lang == "id" else "I want a refund"),
                                      handoff_action(lang)])
