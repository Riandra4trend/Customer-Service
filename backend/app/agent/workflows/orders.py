"""Order workflows: status, not received, wrong/missing/damaged items, refunds, cancellation."""

from __future__ import annotations

from typing import Any

from app.agent.intents import Intent, detect_confirmation
from app.agent.templates import CANCEL_REASON_LABELS, METHOD_LABELS, REFUND_TIMING
from app.agent.workflows.base import (
    Escalation,
    Outcome,
    TurnContext,
    handoff_action,
    local_time,
    new_pending,
    order_card,
    order_facts,
    pending_valid,
    reply,
    resolve_order,
    rupiah,
    status_label,
    tool_failure_outcome,
)
from app.rag.retriever import RetrievalResult

ITEM_REASON = {Intent.WRONG_ITEM: "WRONG_ITEM", Intent.MISSING_ITEM: "MISSING_ITEM",
               Intent.DAMAGED_ITEM: "DAMAGED_ITEM"}


def _eta_line(view: dict[str, Any], lang: str) -> str:
    if view.get("eta_at") and view["status"] not in ("DELIVERED", "CANCELLED"):
        return (f" Estimasi tiba sekitar {local_time(view['eta_at'])}." if lang == "id"
                else f" Estimated arrival around {local_time(view['eta_at'])}.")
    return ""


def _eta_inline(view: dict[str, Any], lang: str) -> str:
    if not view.get("eta_at") or view["status"] in ("DELIVERED", "CANCELLED"):
        return ""
    t = local_time(view["eta_at"])
    return f", estimasi tiba sekitar {t}" if lang == "id" else f", estimated arrival around {t}"


def _courier_line(view: dict[str, Any], lang: str) -> str:
    c = view.get("courier")
    if not c or view["status"] not in ("PICKED_UP", "DELIVERING", "COURIER_ASSIGNED"):
        return ""
    return (f" Kurir: {c['name']} ({c['vehicle']})." if lang == "id" else f" Courier: {c['name']} ({c['vehicle']}).")


def refund_card(data: dict[str, Any]) -> dict[str, Any]:
    return {"kind": "refund", "refund_id": data.get("refund_id"), "order_id": data.get("order_id"),
            "amount": data.get("amount"), "status": data.get("refund_status") or data.get("status"),
            "method": data.get("method")}


# ------------------------------------------------------------------------------------------------
# ORDER STATUS
# ------------------------------------------------------------------------------------------------
async def order_status(turn: TurnContext) -> Outcome:
    lang = turn.language
    view = await resolve_order(turn, "active_or_recent")
    if isinstance(view, Outcome):
        return view
    status = await turn.call("get_order_status", {"order_id": view["order_id"]})
    tracking = await turn.call("get_delivery_tracking", {"order_id": view["order_id"]})
    if not status.ok:
        return tool_failure_outcome(turn, "get_order_status")
    facts = order_facts(view)
    st = status.data
    if tracking.ok and tracking.data.get("courier"):
        facts.append(f"Courier {tracking.data['courier']['name']} ({tracking.data['courier']['vehicle']})")
    common = dict(intent=turn.intent, workflow="order_status", order_id=view["order_id"],
                  cards=[order_card(view, lang)], facts=facts)
    vars_ = {"order_id": view["order_id"], "merchant": view.get("merchant"),
             "status_label": status_label(view["status"], lang), "eta_line": _eta_line(view, lang),
             "courier_line": _courier_line(view, lang)}
    if view["status"] == "DELIVERED":
        return Outcome(kind="info", template="order_delivered",
                       vars=vars_ | {"delivered": local_time(view.get("delivered_at"), True)},
                       suggested_actions=[reply("Saya belum menerima pesanan" if lang == "id"
                                                else "I haven't received it"), handoff_action(lang)],
                       guidance="Tell the customer the order is marked delivered (with the time). Offer help if "
                                "they did not receive it.", **common)
    if view["status"] == "CANCELLED":
        return Outcome(kind="info", template="order_cancelled", vars=vars_,
                       guidance="Tell the customer the order was cancelled.", **common)
    if st.get("is_late"):
        facts.append(f"Order is {st['minutes_past_eta']} minutes past its ETA")
        return Outcome(kind="info", template="order_status_late",
                       vars=vars_ | {"minutes": st["minutes_past_eta"], "eta": local_time(view.get("eta_at"))},
                       suggested_actions=[handoff_action(lang)],
                       guidance="Give the live status, acknowledge the delay with the exact minutes late, apologise "
                                "briefly. Do not promise compensation.", **common)
    return Outcome(kind="info", template="order_status", vars=vars_,
                   guidance="Give the live order status, ETA and courier (first name) if on the way.", **common)


# ------------------------------------------------------------------------------------------------
# Refund execution shared by not-received and item-issue workflows
# ------------------------------------------------------------------------------------------------
async def _attempt_refund(turn: TurnContext, view: dict[str, Any], reason: str, *, item_names: list[str] | None,
                          claim: str, decision: dict[str, Any], retrieval: RetrievalResult | None,
                          facts: list[str]) -> Outcome:
    lang = turn.language
    res = await turn.call("create_refund_request", {
        "order_id": view["order_id"], "reason_code": reason, "item_names": item_names or None,
        "description": claim[:500]})
    base = dict(intent=turn.intent, workflow="refund", order_id=view["order_id"], customer_claim=claim,
                retrieval=retrieval, policy_refs=[decision.get("policy_version", "")], facts=facts)
    if res.ok:
        data = res.data
        if data.get("status") == "already_exists":
            return Outcome(kind="info", template="refund_already", cards=[refund_card(data)],
                           vars={"order_id": view["order_id"], "amount": rupiah(data.get("amount")),
                                 "refund_status": data.get("refund_status")},
                           guidance="Explain a refund already exists for this order; no new refund was made.", **base)
        method = data.get("method", "ORIGINAL_PAYMENT")
        facts.append(f"VERIFIED: refund {data.get('refund_id')} of {rupiah(data.get('amount'))} "
                     f"status {data.get('refund_status')} to {method}")
        return Outcome(
            kind="action_done", template="refund_completed", confirmed_success=True,
            vars={"amount": rupiah(data.get("amount")), "order_id": view["order_id"],
                  "method_label": METHOD_LABELS[lang][method], "timing": REFUND_TIMING[lang][method]},
            cards=[refund_card(data), order_card(view, lang)],
            actions_taken=[f"Refund {rupiah(data.get('amount'))} completed ({data.get('refund_id')})"],
            guidance="Confirm the refund exactly as in the VERIFIED tool result (amount, destination) and how long "
                     "funds take according to the retrieved policy if available. Keep it short and warm.",
            **base)
    if res.status == "rejected":
        if res.data.get("status") == "requires_review":
            return _review_outcome(turn, view, reason, claim, decision, retrieval, facts)
        code = res.data.get("decision_code")
        if code == "ALREADY_REFUNDED" and res.data.get("existing_refund"):
            ex = res.data["existing_refund"]
            return Outcome(kind="info", template="refund_already",
                           vars={"order_id": view["order_id"], "amount": rupiah(ex.get("amount")),
                                 "refund_status": ex.get("status")},
                           guidance="Explain a refund already exists for this order.", **base)
        return Outcome(kind="not_allowed", template="refund_outside_window", vars={"order_id": view["order_id"]},
                       suggested_actions=[handoff_action(lang)],
                       guidance="Explain the request is not eligible under the refund policy and offer a human "
                                "review.", **base)
    out = tool_failure_outcome(turn, "create_refund_request")
    out.order_id, out.customer_claim, out.facts = view["order_id"], claim, facts + out.facts
    if out.escalation:
        out.escalation.queue = "refund"
    return out


def _review_outcome(turn: TurnContext, view: dict[str, Any], reason: str, claim: str, decision: dict[str, Any],
                    retrieval: RetrievalResult | None, facts: list[str], *, why: str | None = None) -> Outcome:
    lang = turn.language
    assessment = turn.internal.get("risk")
    high_risk = assessment is not None and assessment.level == "high"
    high_value = bool(decision.get("facts", {}).get("high_value")) or (
        decision.get("max_amount", 0) > decision.get("auto_approve_limit", 0))
    if why is None:
        dispute = "delivery_dispute" if reason == "NOT_RECEIVED" else "refund_review"
        if high_risk:
            why = "potential_fraud"
        elif assessment is not None and assessment.requires_review:
            why = dispute
        elif high_value:
            why = "high_value_refund"
        else:
            why = dispute
    queue = assessment.queue if assessment and assessment.requires_review else (
        "delivery" if reason == "NOT_RECEIVED" else "refund")
    next_step = ("Verify delivery evidence (photo, GPS) and contact the courier before deciding."
                 if reason == "NOT_RECEIVED" else "Review the item evidence and merchant report, then decide on the "
                                                  f"refund (policy maximum {rupiah(decision.get('max_amount'))}).")
    template = "review_not_received" if reason == "NOT_RECEIVED" and view.get("delivered_at") else "review_refund"
    return Outcome(
        intent=turn.intent, workflow="refund", kind="escalate", template=template, order_id=view["order_id"],
        vars={"order_id": view["order_id"], "delivered": local_time(view.get("delivered_at"), True)},
        customer_claim=claim, retrieval=retrieval, policy_refs=[decision.get("policy_version", "")], facts=facts,
        actions_taken=["Checked order, delivery and payment", f"Ran refund policy ({decision.get('decision_code')})",
                       "Refund not issued automatically; sent for human review"],
        escalation=Escalation(reason=why, queue=queue, priority="high" if (high_risk or high_value) else "medium",
                              detail=f"{reason} claim on {view['order_id']}", next_step=next_step),
        review_pending=True, risk=assessment, cards=[order_card(view, lang)],
        guidance="Thank the customer, restate the verified order facts neutrally (distinguish them from the "
                 "customer's claim), and say the case needs an additional review. Never suggest the customer is "
                 "lying or mention fraud or risk. Do not describe the handoff itself — the system appends it.",
    )


# ------------------------------------------------------------------------------------------------
# ORDER NOT RECEIVED (Use cases 4, 10 and the end-to-end scenario)
# ------------------------------------------------------------------------------------------------
async def order_not_received(turn: TurnContext) -> Outcome:
    lang = turn.language
    view = await resolve_order(turn, "active_or_recent")
    if isinstance(view, Outcome):
        return view
    status = await turn.call("get_order_status", {"order_id": view["order_id"]})
    tracking = await turn.call("get_delivery_tracking", {"order_id": view["order_id"]})
    payment = await turn.call("get_payment", {"order_id": view["order_id"]})
    if not status.ok:
        return tool_failure_outcome(turn, "get_order_status")
    facts = order_facts(view)
    if tracking.ok and view["status"] == "DELIVERED":
        facts.append(f"Proof of delivery on record: {tracking.data.get('proof_of_delivery')}")
    if payment.ok:
        for p in payment.data.get("payments", []):
            facts.append(f"Payment {p['payment_id']}: {rupiah(p['amount'])} {p['status']} via {p['method']}")
    claim = ("Customer says the order was not received" +
             (" and asks for a refund" if Intent.REFUND_REQUEST in turn.understanding.secondary or
              "refund" in turn.text.lower() else ""))
    vars_ = {"order_id": view["order_id"], "status_label": status_label(view["status"], lang),
             "eta_line": _eta_inline(view, lang)}

    if view["status"] == "CANCELLED":
        return Outcome(intent=turn.intent, workflow="not_received", kind="info", template="order_cancelled",
                       order_id=view["order_id"], vars=vars_, facts=facts, cards=[order_card(view, lang)],
                       guidance="Explain the order was cancelled.")

    retrieval = await turn.retrieve(
        turn.understanding.search_query or "pesanan tidak diterima refund keterlambatan pengiriman",
        ["delivery", "refund"])
    elig = await turn.call("check_refund_eligibility", {"order_id": view["order_id"], "reason_code": "NOT_RECEIVED"})
    if not elig.ok:
        return tool_failure_outcome(turn, "check_refund_eligibility")
    decision = elig.data
    code = decision["decision_code"]
    facts.append(f"Refund policy {decision['policy_version']}: {code}")

    if code == "ORDER_IN_PROGRESS":
        return Outcome(intent=turn.intent, workflow="not_received", kind="info", template="order_in_progress",
                       order_id=view["order_id"], vars=vars_, facts=facts, retrieval=retrieval, customer_claim=claim,
                       cards=[order_card(view, lang)], policy_refs=[decision["policy_version"]],
                       suggested_actions=[handoff_action(lang)],
                       guidance="The order is still on its way: give the live status and ETA. Explain (citing the "
                                "retrieved policy if relevant) that a refund for a missing order is only possible "
                                "once it is marked delivered or severely late. Do not promise a refund.")
    if code == "SEVERELY_LATE":
        minutes = decision.get("facts", {}).get("minutes_past_eta", 0)
        facts.append(f"Order is {minutes} minutes past ETA")
        return Outcome(
            intent=turn.intent, workflow="not_received", kind="escalate", template="late_escalation",
            order_id=view["order_id"], vars={"order_id": view["order_id"], "minutes": minutes}, facts=facts,
            customer_claim=claim, retrieval=retrieval, policy_refs=[decision["policy_version"]],
            cards=[order_card(view, lang)], actions_taken=["Checked live order status and ETA"],
            escalation=Escalation(reason="severe_delay", queue="delivery", priority="high",
                                  detail=f"{minutes} min past ETA", next_step="Contact the courier/merchant; "
                                  "offer cancellation with full refund or compensation per delivery policy."),
            guidance="Apologise for the delay with the exact minutes late; say a team member will take over to "
                     "resolve it. Do not promise a specific refund. Do not describe the handoff.")
    if code == "ALREADY_REFUNDED":
        ex = decision.get("existing_refund") or {}
        return Outcome(intent=turn.intent, workflow="not_received", kind="info", template="refund_already",
                       order_id=view["order_id"], vars={"order_id": view["order_id"],
                                                        "amount": rupiah(ex.get("amount")),
                                                        "refund_status": ex.get("status")},
                       facts=facts, retrieval=retrieval, cards=[order_card(view, lang)],
                       guidance="Explain a refund already exists for this order.")
    if code == "OUTSIDE_CLAIM_WINDOW":
        return Outcome(intent=turn.intent, workflow="not_received", kind="not_allowed",
                       template="refund_outside_window", order_id=view["order_id"], vars={"order_id": view["order_id"]},
                       facts=facts, retrieval=retrieval, customer_claim=claim, policy_refs=[decision["policy_version"]],
                       suggested_actions=[handoff_action(lang)],
                       guidance="Explain the claim window under the refund policy has passed; offer a human review.")
    if decision.get("requires_human"):
        await turn.assess_risk(view["order_id"], "NOT_RECEIVED", decision.get("max_amount", 0))
        return _review_outcome(turn, view, "NOT_RECEIVED", claim, decision, retrieval, facts)
    return await _attempt_refund(turn, view, "NOT_RECEIVED", item_names=None, claim=claim, decision=decision,
                                 retrieval=retrieval, facts=facts)


# ------------------------------------------------------------------------------------------------
# WRONG / MISSING / DAMAGED ITEM (Use case 3)
# ------------------------------------------------------------------------------------------------
async def item_issue(turn: TurnContext) -> Outcome:
    lang = turn.language
    reason = ITEM_REASON.get(turn.intent) or (turn.pending_action or {}).get("data", {}).get("reason") or "WRONG_ITEM"
    view = await resolve_order(turn, "recent_delivered")
    if isinstance(view, Outcome):
        return view
    ent = turn.understanding.entities
    action = turn.action or {}
    items: list[str] = []
    if action.get("type") == "select_items":
        items = list(action.get("items") or [])
    elif reason == "WRONG_ITEM":
        items = ent.items_expected or ent.items_mentioned
    else:
        items = ent.items_mentioned or ent.items_expected
    pend = turn.pending_action if pending_valid(turn.pending_action) else None
    if not items and pend and pend.get("type") in ("awaiting_item", "awaiting_photo"):
        items = pend.get("data", {}).get("items") or []
    if ent.items_expected and ent.items_received:
        claim = (f"Customer says they ordered '{ent.items_expected[0]}' but received '{ent.items_received[0]}'")
    else:
        claim = f"Customer reports {reason.replace('_', ' ').lower()}" + (f": {', '.join(items)}" if items else "")
    facts = order_facts(view)
    retrieval = await turn.retrieve(turn.understanding.search_query or f"refund {reason.lower()} item salah kurang",
                                    ["refund"])
    elig = await turn.call("check_refund_eligibility", {"order_id": view["order_id"], "reason_code": reason,
                                                        "item_names": items or None})
    if not elig.ok:
        return tool_failure_outcome(turn, "check_refund_eligibility")
    decision = elig.data
    code = decision["decision_code"]
    facts.append(f"Refund policy {decision['policy_version']}: {code}, max {rupiah(decision.get('max_amount'))}")
    base = dict(intent=turn.intent, workflow="item_issue", order_id=view["order_id"], customer_claim=claim,
                retrieval=retrieval, policy_refs=[decision["policy_version"]])

    if code == "NEEDS_ITEM_SELECTION":
        chips = [{"label": i["name"], "action": {"type": "select_items", "items": [i["name"]],
                                                 "intent": turn.intent.value, "order_id": view["order_id"]}}
                 for i in view.get("items", [])[:6]]
        return Outcome(kind="needs_info", template="ask_item", vars={"order_id": view["order_id"]}, facts=facts,
                       suggested_actions=chips, cards=[order_card(view, lang)],
                       pending_action=new_pending("awaiting_item", intent=turn.intent, order_id=view["order_id"],
                                                  reason=reason), clear_pending=False,
                       guidance="Ask which item had the problem (options shown as buttons).", **base)
    if decision.get("requires_human") and code in ("ELIGIBLE", "EVIDENCE_REQUIRED"):
        # Humans collect evidence themselves for high-value / above-limit claims.
        await turn.assess_risk(view["order_id"], reason, decision.get("max_amount", 0))
        return _review_outcome(turn, view, reason, claim, decision, retrieval, facts)
    if code == "EVIDENCE_REQUIRED":
        return Outcome(kind="needs_info", template="ask_photo", facts=facts,
                       pending_action=new_pending("awaiting_photo", intent=turn.intent, order_id=view["order_id"],
                                                  minutes=60, reason=reason, items=items), clear_pending=False,
                       guidance="Ask for a photo of the received item via the attachment button, citing the policy "
                                "requirement if retrieved.", **base)
    if code == "ORDER_NOT_DELIVERED":
        return Outcome(kind="info", template="refund_not_delivered",
                       vars={"order_id": view["order_id"], "status_label": status_label(view["status"], lang)},
                       facts=facts, cards=[order_card(view, lang)],
                       guidance="Explain item claims are possible once the order is delivered.", **base)
    if code == "ORDER_CANCELLED":
        return Outcome(kind="info", template="refund_order_cancelled", vars={"order_id": view["order_id"]},
                       facts=facts, guidance="Explain the order was cancelled and refunded automatically.", **base)
    if code == "ALREADY_REFUNDED":
        ex = decision.get("existing_refund") or {}
        return Outcome(kind="info", template="refund_already",
                       vars={"order_id": view["order_id"], "amount": rupiah(ex.get("amount")),
                             "refund_status": ex.get("status")}, facts=facts,
                       guidance="Explain a refund already exists for this order.", **base)
    if code == "OUTSIDE_CLAIM_WINDOW":
        return Outcome(kind="not_allowed", template="refund_outside_window", vars={"order_id": view["order_id"]},
                       facts=facts, suggested_actions=[handoff_action(lang)],
                       guidance="Explain the claim window has passed per the refund policy; offer a human review.",
                       **base)
    refund_items = [i["name"] for i in decision.get("refund_items", [])] or items
    return await _attempt_refund(turn, view, reason, item_names=refund_items, claim=claim, decision=decision,
                                 retrieval=retrieval, facts=facts)


# ------------------------------------------------------------------------------------------------
# Generic REFUND REQUEST: find out what happened first
# ------------------------------------------------------------------------------------------------
async def refund_request(turn: TurnContext) -> Outcome:
    lang = turn.language
    view = await resolve_order(turn, "active_or_recent")
    if isinstance(view, Outcome):
        return view
    facts = order_facts(view)
    if view["status"] not in ("DELIVERED", "CANCELLED"):
        return Outcome(intent=turn.intent, workflow="refund_request", kind="needs_info",
                       template="refund_in_progress_options", order_id=view["order_id"],
                       vars={"order_id": view["order_id"], "status_label": status_label(view["status"], lang)},
                       facts=facts, cards=[order_card(view, lang)],
                       suggested_actions=[
                           {"label": "Batalkan pesanan" if lang == "id" else "Cancel the order",
                            "action": {"type": "reply", "text": "Saya mau cancel pesanan" if lang == "id"
                                       else "I want to cancel the order", "intent": "CANCEL_ORDER"}},
                           {"label": "Pesanan terlambat" if lang == "id" else "Order is late",
                            "action": {"type": "reply", "text": "Pesanan saya belum datang" if lang == "id"
                                       else "My order hasn't arrived", "intent": "ORDER_NOT_RECEIVED"}}],
                       guidance="The order is still in progress, so there is nothing to refund yet. Offer to check "
                                "cancellation or delay options.")
    if view["status"] == "CANCELLED":
        return Outcome(intent=turn.intent, workflow="refund_request", kind="info", template="refund_order_cancelled",
                       order_id=view["order_id"], vars={"order_id": view["order_id"]}, facts=facts,
                       guidance="Explain cancellation refunds are automatic.")
    options = [("Pesanan tidak sampai", "Order never arrived", "ORDER_NOT_RECEIVED"),
               ("Item salah", "Wrong item", "WRONG_ITEM"),
               ("Item kurang", "Missing item", "MISSING_ITEM"),
               ("Makanan rusak/tumpah", "Damaged food", "DAMAGED_ITEM")]
    return Outcome(
        intent=turn.intent, workflow="refund_request", kind="needs_info", template="ask_refund_reason",
        order_id=view["order_id"], vars={"order_id": view["order_id"]}, facts=facts, cards=[order_card(view, lang)],
        suggested_actions=[{"label": id_ if lang == "id" else en,
                            "action": {"type": "reply", "text": id_ if lang == "id" else en, "intent": intent}}
                           for id_, en, intent in options],
        guidance="Ask briefly what went wrong with the order (options shown as buttons).")


# ------------------------------------------------------------------------------------------------
# REFUND STATUS
# ------------------------------------------------------------------------------------------------
async def refund_status(turn: TurnContext) -> Outcome:
    lang = turn.language
    order_id = turn.understanding.entities.order_id or turn.current_order_id
    res = await turn.call("get_refund_status", {"order_id": order_id} if order_id else {})
    if not res.ok:
        if res.status == "denied" and order_id:
            turn.understanding.entities.order_id = None
            res = await turn.call("get_refund_status", {})
        if not res.ok:
            return tool_failure_outcome(turn, "get_refund_status")
    refunds = res.data.get("refunds", [])
    retrieval = await turn.retrieve("berapa lama proses refund masuk ke rekening metode pembayaran", ["refund"])
    if not refunds:
        scope = (f"pesanan {order_id}" if lang == "id" else f"order {order_id}") if order_id else (
            "akun Anda" if lang == "id" else "your account")
        return Outcome(intent=turn.intent, workflow="refund_status", kind="info", template="refund_status_none",
                       vars={"scope": scope}, retrieval=retrieval, facts=[f"No refunds found for {scope}"],
                       suggested_actions=[handoff_action(lang)],
                       guidance="Say no refund was found and offer help.")
    lines = "\n".join(f"- **{r['order_id']}** · {rupiah(r['amount'])} · {r['status']} · "
                      f"{METHOD_LABELS[lang].get(r['method'], r['method'])}" for r in refunds[:5])
    return Outcome(intent=turn.intent, workflow="refund_status", kind="info", template="refund_status",
                   vars={"lines": lines}, retrieval=retrieval, order_id=order_id,
                   facts=[f"Refund {r['refund_id']} for {r['order_id']}: {rupiah(r['amount'])} {r['status']} via "
                          f"{r['method']} (created {r['created_at']})" for r in refunds[:5]],
                   cards=[refund_card(r) for r in refunds[:3]],
                   guidance="Report each refund's verified status; explain typical arrival times from the retrieved "
                            "policy with a citation.")


# ------------------------------------------------------------------------------------------------
# CANCELLATION (Use case 7) — two-step with a server-side confirmation token
# ------------------------------------------------------------------------------------------------
async def cancel_order(turn: TurnContext) -> Outcome:
    lang = turn.language
    pend = turn.pending_action if pending_valid(turn.pending_action) else None
    action = turn.action or {}
    confirmation = None
    if pend and pend.get("type") == "cancel_order":
        if action.get("type") in ("confirm", "decline") and action.get("action_id") == pend["id"]:
            confirmation = "yes" if action["type"] == "confirm" else "no"
        elif not action:
            confirmation = detect_confirmation(turn.text) or (
                turn.understanding.confirmation if turn.understanding.confirmation in ("yes", "no") else None)
    if pend and pend.get("type") == "cancel_order" and confirmation == "no":
        return Outcome(intent=turn.intent, workflow="cancel", kind="info", template="cancel_declined",
                       order_id=pend["order_id"], vars={"order_id": pend["order_id"]},
                       facts=["Customer declined the cancellation"], guidance="Confirm the order stays active.")
    if pend and pend.get("type") == "cancel_order" and confirmation == "yes":
        oid = pend["order_id"]
        res = await turn.call("cancel_order", {"order_id": oid, "reason": "Customer request via chat"},
                              confirmed_action={"type": "cancel_order", "order_id": oid})
        if res.ok:
            refund = res.data.get("refund")
            refund_line = ""
            if refund:
                refund_line = (f" Dana sebesar {rupiah(refund['amount'])} dikembalikan ke "
                               f"{METHOD_LABELS['id'][refund['method']]}. {REFUND_TIMING['id'][refund['method']]}"
                               if lang == "id" else
                               f" {rupiah(refund['amount'])} is being returned to "
                               f"{METHOD_LABELS['en'][refund['method']]}. {REFUND_TIMING['en'][refund['method']]}")
            already = res.data.get("status") == "already_cancelled"
            facts = [f"VERIFIED: order {oid} status CANCELLED"] + (
                [f"VERIFIED: refund {refund['refund_id']} {rupiah(refund['amount'])} {refund['status']}"] if refund else [])
            return Outcome(intent=turn.intent, workflow="cancel", kind="info" if already else "action_done",
                           template="cancel_already" if already else "cancel_done", order_id=oid,
                           vars={"order_id": oid, "refund_line": refund_line}, confirmed_success=True, facts=facts,
                           cards=[refund_card(refund)] if refund else [],
                           actions_taken=[f"Cancelled order {oid}"] + (
                               [f"Refund {rupiah(refund['amount'])} ({refund['refund_id']})"] if refund else []),
                           guidance="Confirm the cancellation and the refund exactly as verified.")
        if res.status == "rejected":
            dec = res.data.get("decision_code", "MERCHANT_PREPARING")
            return Outcome(intent=turn.intent, workflow="cancel", kind="not_allowed", template="cancel_not_allowed",
                           order_id=oid, vars={"order_id": oid, "reason_label": CANCEL_REASON_LABELS[lang].get(
                               dec, dec)}, facts=[f"Cancellation policy decision: {dec}"],
                           suggested_actions=[handoff_action(lang)],
                           guidance="The order status changed and it can no longer be cancelled; explain why.")
        return tool_failure_outcome(turn, "cancel_order")

    view = await resolve_order(turn, "in_progress")
    if isinstance(view, Outcome):
        return view
    chk = await turn.call("check_cancellation", {"order_id": view["order_id"]})
    if not chk.ok:
        return tool_failure_outcome(turn, "check_cancellation")
    retrieval = await turn.retrieve(turn.understanding.search_query or "kebijakan pembatalan pesanan",
                                    ["cancellation"])
    d = chk.data
    facts = order_facts(view) + [f"Cancellation policy {d['policy_version']}: {d['decision_code']}"]
    base = dict(intent=turn.intent, workflow="cancel", order_id=view["order_id"], retrieval=retrieval,
                policy_refs=[d["policy_version"]], facts=facts, cards=[order_card(view, lang)])
    if d["allowed"]:
        pending = new_pending("cancel_order", intent=Intent.CANCEL_ORDER, order_id=view["order_id"], minutes=10)
        refund_line = ((f" Dana {rupiah(d['refund_amount'])} akan dikembalikan penuh." if lang == "id"
                        else f" {rupiah(d['refund_amount'])} will be fully refunded.") if d["refund_amount"] else "")
        return Outcome(
            kind="needs_info", template="cancel_confirm",
            vars={"order_id": view["order_id"], "merchant": view.get("merchant"), "total": rupiah(view.get("total")),
                  "refund_line": refund_line},
            pending_action=pending, clear_pending=False,
            suggested_actions=[
                {"label": "Ya, batalkan" if lang == "id" else "Yes, cancel it",
                 "action": {"type": "confirm", "action_id": pending["id"], "intent": "CANCEL_ORDER"}},
                {"label": "Tidak jadi" if lang == "id" else "No, keep it",
                 "action": {"type": "decline", "action_id": pending["id"], "intent": "CANCEL_ORDER"}}],
            guidance="Tell the customer the order can still be cancelled (and the refund amount) and ask them to "
                     "confirm with the buttons. Do NOT say it has been cancelled.", **base)
    if d["decision_code"] == "ALREADY_CANCELLED":
        return Outcome(kind="info", template="cancel_already", vars={"order_id": view["order_id"]},
                       guidance="Say the order was already cancelled.", **base)
    return Outcome(kind="not_allowed", template="cancel_not_allowed",
                   vars={"order_id": view["order_id"],
                         "reason_label": CANCEL_REASON_LABELS[lang].get(d["decision_code"], d["decision_code"])},
                   suggested_actions=[handoff_action(lang)] if d.get("requires_human_if_insisted") else [],
                   guidance="Explain why the order can't be cancelled now (cite the cancellation policy). If the "
                            "restaurant is preparing it, offer to connect a human agent.", **base)
