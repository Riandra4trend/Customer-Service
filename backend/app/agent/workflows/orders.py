"""Order workflows for Belanja (marketplace parcels) and Makanan (food delivery): status, not received (with a
confirmation step), item claims with quantities and the photo rule, complaint intake, refund status and
cancellation. Every decision comes from the policy engine through tools; the texts only render verified values.
"""

from __future__ import annotations

import re
from typing import Any

from app.agent.intents import REASON_BY_INTENT, Intent, detect_confirmation, extract_entities
from app.agent.templates import (
    cancel_reason_label,
    event_text,
    reason_label,
    refund_destination,
    refund_status_label,
    refund_timing,
    wib_date,
    wib_datetime,
)
from app.agent.workflows.base import (
    GENERIC_ITEM_TOKENS,
    IN_PROGRESS,
    Escalation,
    Outcome,
    TurnContext,
    action_order_id,
    complaint_text,
    eta_phrase,
    handoff_action,
    item_label,
    item_overlap,
    item_words,
    new_pending,
    order_card,
    order_choices,
    order_facts,
    pending_valid,
    reply,
    resolve_order,
    rupiah,
    status_label,
    tool_failure_outcome,
    tr,
    vertical_of,
)
from app.rag.retriever import RetrievalResult
from app.rag.text import tokenize

ITEM_REASON = {k: v for k, v in REASON_BY_INTENT.items() if k != Intent.ORDER_NOT_RECEIVED}
LATE_CODES = ("LATE_SHIPMENT", "SEVERELY_LATE")
NOT_YET_CODES = ("ORDER_NOT_SHIPPED", "IN_TRANSIT", "ORDER_IN_PROGRESS", "ORDER_NOT_DELIVERED")
_GENERIC_ITEM_TOKENS = GENERIC_ITEM_TOKENS  # backward-compatible name


def _claim_text(lines: list[dict[str, Any]], lang: str) -> str:
    return ", ".join(item_label(i, with_qty=True) for i in lines) or ("pesanan ini" if lang == "id" else "this order")


def refund_card(data: dict[str, Any], lang: str = "id", vertical: str | None = None) -> dict[str, Any]:
    """``vertical`` (or ``data["vertical"]``) lets the UI word the reason per service ("Menu kurang" for food)."""
    status = data.get("refund_status") or data.get("status")
    return {"kind": "refund", "refund_id": data.get("refund_id"), "order_id": data.get("order_id"),
            "amount": data.get("amount"), "status": status, "status_label": refund_status_label(status, lang),
            "method": data.get("method"), "reason_code": data.get("reason_code"),
            "vertical": vertical or data.get("vertical"),
            "items": [{"name": i.get("name"), "quantity": i.get("quantity"), "amount": i.get("amount")}
                      for i in data.get("items") or [] if isinstance(i, dict)]}


def _search_query(turn: TurnContext) -> str:
    """What to look up in the knowledge base: the customer's own words (for a click on an order button, the message
    that raised the question — never the button label)."""
    said = complaint_text(turn)
    if said != turn.text:
        return said
    return turn.understanding.search_query or ""


def _status_detail(view: dict[str, Any], st: dict[str, Any], lang: str) -> str:
    """One or two sentences after the status: courier + tracking number + ETA date + latest update (parcels),
    or the driver + ETA time (food)."""
    status, food = view["status"], vertical_of(view) == "FOOD"
    courier, driver = view.get("courier"), view.get("driver")
    eta = eta_phrase(view, lang)
    last = event_text(st.get("last_event_type"), st.get("last_event"), lang)
    last_line = ((f" Update terakhir: {last}." if lang == "id" else f" Latest update: {last}.") if last else "")
    if status == "AWAITING_PAYMENT":
        due = view.get("payment_due_at")
        return ((f" Selesaikan pembayaran Virtual Account sebelum {wib_datetime(due, 'id')} agar pesanan tidak "
                 "dibatalkan otomatis." if lang == "id" else
                 f" Please complete the virtual account payment before {wib_datetime(due, 'en')} or the order is "
                 "cancelled automatically.") if due else "")
    if status == "PAID":
        if food:
            return " Restoran akan segera mengonfirmasi pesanan Anda." if lang == "id" else \
                " The restaurant will confirm your order shortly."
        return (" Penjual akan segera memproses dan mengemas pesanan Anda." if lang == "id" else
                " The seller will process and pack your order soon.")
    if status == "PROCESSING":
        if food:
            who = (f" Driver {driver['name']} ({driver.get('vehicle') or '-'}) sudah ditugaskan." if lang == "id" else
                   f" Driver {driver['name']} ({driver.get('vehicle') or '-'}) has been assigned.") if driver else ""
            return ((" Restoran sedang menyiapkan pesanan Anda" if lang == "id" else
                     " The restaurant is preparing your order") + (f", {eta}" if eta else "") + "." + who)
        return (" Penjual sedang mengemas pesanan Anda; nomor resi muncul setelah paket diserahkan ke ekspedisi."
                if lang == "id" else
                " The seller is packing your order; the tracking number appears once it's handed to the courier.")
    if status == "SHIPPED":
        if food and driver:
            plate = f" · {driver['plate']}" if driver.get("plate") else ""
            return ((f" Driver {driver['name']} ({driver.get('vehicle') or '-'}{plate}) sedang mengantar pesanan Anda"
                     if lang == "id" else
                     f" Driver {driver['name']} ({driver.get('vehicle') or '-'}{plate}) is delivering your order")
                    + (f", {eta}" if eta else "") + ".")
        if courier:
            resi = courier.get("tracking_number")
            text = (f" Paket dikirim via {courier['name']} ({courier.get('service') or '-'})"
                    + (f" dengan nomor resi **{resi}**" if resi else "") if lang == "id" else
                    f" It's shipped with {courier['name']} ({courier.get('service') or '-'})"
                    + (f", tracking number **{resi}**" if resi else ""))
            return text + (f", {eta}" if eta else "") + "." + last_line
        return (f" {eta[0].upper() + eta[1:]}." if eta else "") + last_line
    return ""


def _hours_text(hours: int, lang: str) -> str:
    if hours >= 24:
        days = hours // 24
        return f"{days} hari" if lang == "id" else f"{days} day{'s' if days > 1 else ''}"
    if hours >= 1:
        return f"{hours} jam" if lang == "id" else f"{hours} hour{'s' if hours > 1 else ''}"
    return "beberapa saat" if lang == "id" else "a little"


def _late_text(st: dict[str, Any], view: dict[str, Any], lang: str) -> str:
    if vertical_of(view) == "FOOD":
        mins = st.get("minutes_past_eta") or 0
        return f"sekitar {mins} menit" if lang == "id" else f"by about {mins} minutes"
    text = _hours_text(st.get("hours_past_eta") or 0, lang)
    return text if lang == "id" else f"by {text}"


def _late_escalation(turn: TurnContext, view: dict[str, Any], decision: dict[str, Any], facts: list[str], *,
                     claim: str, retrieval: RetrievalResult | None = None) -> Outcome:
    lang, food = turn.language, vertical_of(view) == "FOOD"
    oid = view["order_id"]
    dfacts = decision.get("facts", {})
    if food:
        minutes = dfacts.get("minutes_past_eta") or 0
        facts.append(f"Food order is {minutes} minutes past its ETA (policy {decision.get('policy_version')}: "
                     f"{decision.get('decision_code')})")
        template = "late_escalation_food"
        vars_ = {"order_id": oid, "merchant": view.get("merchant"), "minutes": minutes}
        escalation = Escalation(reason="severe_delay", queue="delivery", priority="high",
                                detail=f"{minutes} min past ETA",
                                next_step=tr(lang, "Hubungi driver dan restoran; tawarkan pembatalan dengan refund "
                                                   "penuh atau kompensasi sesuai kebijakan pengantaran makanan.",
                                             "Contact the driver and the restaurant; offer cancellation with a full "
                                             "refund or a compensation voucher per the food delivery policy."))
    else:
        hours = dfacts.get("hours_past_eta") or 0
        late = _hours_text(hours, lang)
        courier = (view.get("courier") or {}).get("name") or ("ekspedisi" if lang == "id" else "the courier")
        facts.append(f"Package is {hours} hours past its ETA (policy {decision.get('policy_version')}: LATE_SHIPMENT)")
        template, vars_ = "late_escalation", {"order_id": oid, "late": late, "courier": courier}
        escalation = Escalation(reason="late_shipment", queue="delivery", priority="high",
                                detail=f"{hours} h past ETA, tracking "
                                       f"{(view.get('courier') or {}).get('tracking_number')}",
                                next_step=tr(lang, "Buka investigasi paket hilang dengan ekspedisi (hotline); jika "
                                                   "paket hilang, refund penuh termasuk ongkir.",
                                             "Open a lost-package investigation with the courier (hotline); if it is "
                                             "lost, refund the order in full incl. shipping."))
    return Outcome(
        intent=turn.intent, workflow="late_delivery", kind="escalate", template=template, order_id=oid, vars=vars_,
        facts=facts, customer_claim=claim, retrieval=retrieval, cards=[order_card(view, lang)],
        policy_refs=[decision.get("policy_version", "")], escalation=escalation,
        actions_taken=["Checked live order status, ETA and tracking"],
        guidance="Apologise for the delay with the verified lateness, say a team member will investigate with the "
                 "courier (or contact the driver/restaurant for food). Do not promise a specific refund. Do not "
                 "describe the handoff — the system appends it.")


# ------------------------------------------------------------------------------------------------
# ORDER STATUS
# ------------------------------------------------------------------------------------------------
async def order_status(turn: TurnContext) -> Outcome:
    lang = turn.language
    view = await resolve_order(turn, "active_or_recent")
    if isinstance(view, Outcome):
        return view
    oid, vertical = view["order_id"], vertical_of(view)
    status = await turn.call("get_order_status", {"order_id": oid})
    if not status.ok:
        return tool_failure_outcome(turn, "get_order_status")
    st = status.data
    facts = order_facts(view)
    common = {"intent": turn.intent, "workflow": "order_status", "order_id": oid, "cards": [order_card(view, lang)],
              "facts": facts}
    vars_ = {"order_id": oid, "merchant": view.get("merchant"),
             "status_label": status_label(view["status"], lang, vertical)}
    food = vertical == "FOOD"
    if view["status"] == "DELIVERED":
        tracking = await turn.call("get_delivery_tracking", {"order_id": oid})
        recipient = tracking.data.get("recipient_name") if tracking.ok else None
        not_received = ("Pesanan tidak saya terima" if food else "Paket belum saya terima") if lang == "id" else (
            "I didn't receive it")
        problem = ("Ada masalah dengan makanan" if food else "Ada masalah dengan barang") if lang == "id" else (
            "Something is wrong with it")
        return Outcome(kind="info", template="order_delivered",
                       vars=vars_ | {"delivered": wib_datetime(view.get("delivered_at"), lang),
                                     "recipient": (f", diterima oleh {recipient}" if lang == "id" else
                                                   f", received by {recipient}") if recipient else ""},
                       suggested_actions=[
                           reply(not_received, f"{not_received} ({oid})", intent="ORDER_NOT_RECEIVED", order_id=oid),
                           reply(problem, f"{problem} ({oid})", intent="REFUND_REQUEST", order_id=oid),
                           handoff_action(lang)],
                       guidance="Tell the customer the order is marked delivered (date, recipient). Offer help if they "
                                "did not receive it or something is wrong.", **common)
    if view["status"] == "COMPLETED":
        return Outcome(kind="info", template="order_completed",
                       vars=vars_ | {"delivered": wib_date(view.get("delivered_at"), lang)},
                       suggested_actions=[handoff_action(lang)],
                       guidance="Tell the customer the order is completed.", **common)
    if view["status"] == "CANCELLED":
        return Outcome(kind="info", template="order_cancelled", vars=vars_ | {"refund_line": ""},
                       guidance="Tell the customer the order was cancelled.", **common)
    detail = _status_detail(view, st, lang)
    if st.get("is_late"):
        elig = await turn.call("check_refund_eligibility", {"order_id": oid, "reason_code": "NOT_RECEIVED"})
        if elig.ok and elig.data.get("decision_code") in LATE_CODES:
            return _late_escalation(turn, view, elig.data, facts,
                                    claim=tr(lang, f"Pelanggan menanyakan posisi pesanan {oid}",
                                             f"Customer asked where order {oid} is"))
        facts.append(f"Order is past its ETA by {st.get('hours_past_eta')} h / {st.get('minutes_past_eta')} min")
        advice = ("Jika pesanan belum tiba 45 menit setelah estimasi, saya teruskan ke tim kami." if food else
                  "Jika paket belum tiba 2x24 jam setelah estimasi, tim kami akan menginvestigasinya bersama "
                  "ekspedisi.")
        if lang != "id":
            advice = ("If it hasn't arrived 45 minutes after the estimate, I'll pass it to our team." if food else
                      "If it still hasn't arrived 2 days after the estimate, our team will investigate it with the "
                      "courier.")
        return Outcome(kind="info", template="order_status_late",
                       vars=vars_ | {"late": _late_text(st, view, lang), "detail": detail, "advice": advice},
                       suggested_actions=[handoff_action(lang)],
                       guidance="Give the live status with courier and tracking number (or driver), acknowledge the "
                                "delay, apologise briefly. Do not promise compensation.", **common)
    return Outcome(kind="info", template="order_status", vars=vars_ | {"detail": detail},
                   guidance="Give the live order status: courier, tracking number, estimated arrival date and the "
                            "latest tracking update (food: driver and ETA time).", **common)


# ------------------------------------------------------------------------------------------------
# Refund execution shared by not-received and item claims
# ------------------------------------------------------------------------------------------------
async def _attempt_refund(turn: TurnContext, view: dict[str, Any], reason: str, *, lines: list[dict[str, Any]],
                          claim: str, decision: dict[str, Any], retrieval: RetrievalResult | None,
                          facts: list[str]) -> Outcome:
    lang = turn.language
    args: dict[str, Any] = {"order_id": view["order_id"], "reason_code": reason, "description": claim[:500]}
    if lines:
        args["items"] = [{"item_id": i["item_id"], "quantity": i["quantity"]} for i in lines if i.get("item_id")]
    res = await turn.call("create_refund_request", args)
    base = {"intent": turn.intent, "workflow": "refund", "order_id": view["order_id"], "customer_claim": claim,
            "retrieval": retrieval, "policy_refs": [decision.get("policy_version", "")], "facts": facts}
    claim_label = (reason_label(reason, lang, vertical_of(view)) if reason == "NOT_RECEIVED"
                   else _claim_text(decision.get("refund_items") or lines, lang))
    if res.ok:
        data = res.data
        if res.status == "duplicate" or data.get("status") == "already_exists":
            return Outcome(kind="info", template="refund_replayed", cards=[refund_card(data, lang, vertical_of(view))],
                           vars={"order_id": view["order_id"], "amount": rupiah(data.get("amount")),
                                 "refund_status": refund_status_label(data.get("refund_status"), lang)},
                           guidance="Explain this exact claim was already processed; no new refund was made.", **base)
        method = data.get("method", "ORIGINAL_PAYMENT")
        facts.append(f"VERIFIED: refund {data.get('refund_id')} of {rupiah(data.get('amount'))} "
                     f"status {data.get('refund_status')} to {method}")
        return Outcome(
            kind="action_done", template="refund_completed", confirmed_success=True,
            vars={"amount": rupiah(data.get("amount")), "order_id": view["order_id"], "claim": claim_label,
                  "method_label": refund_destination(method, view.get("payment_method"), lang),
                  "timing": refund_timing(method, view.get("payment_method"), lang)},
            cards=[refund_card(data, lang, vertical_of(view)), order_card(view, lang)],
            actions_taken=[f"Refund {rupiah(data.get('amount'))} completed ({data.get('refund_id')})"],
            guidance="Confirm the refund exactly as in the VERIFIED tool result (amount, items, destination) and how "
                     "long the money takes according to the retrieved policy if available. Keep it short and warm.",
            **base)
    if res.status == "rejected":
        if res.data.get("status") == "requires_review":
            return _review_outcome(turn, view, reason, claim, decision, retrieval, facts, lines=lines)
        refused = dict(decision, decision_code=res.data.get("decision_code") or decision.get("decision_code"),
                       existing_refund=res.data.get("existing_refund") or decision.get("existing_refund"))
        return _refusal(turn, view, refused, base)
    out = tool_failure_outcome(turn, "create_refund_request")
    out.order_id, out.customer_claim, out.facts = view["order_id"], claim, facts + out.facts
    if out.escalation:
        out.escalation.queue = "refund"
    return out


def _refusal(turn: TurnContext, view: dict[str, Any], decision: dict[str, Any], base: dict[str, Any]) -> Outcome:
    """The policy said no (or not yet): explain it with the verified decision and offer the next step."""
    lang, oid, vertical = turn.language, view["order_id"], vertical_of(view)
    code = decision.get("decision_code")
    ex = decision.get("existing_refund") or {}
    base = dict(base)
    base.setdefault("intent", turn.intent)
    base.setdefault("order_id", oid)
    if code in ("ALREADY_REFUNDED", "ITEM_ALREADY_CLAIMED"):
        names = ", ".join(f.get("name", "") if isinstance(f, dict) else str(f)
                          for f in decision.get("facts", {}).get("already_claimed_items", [])) or None
        template = "refund_item_already" if code == "ITEM_ALREADY_CLAIMED" and names else "refund_already"
        cards = [refund_card(ex | {"order_id": oid}, lang, vertical)] if ex else []
        # other lines of the order can still be claimed: offer them (never the line that was just refused)
        claimed = {f.get("item_id") for f in decision.get("facts", {}).get("already_claimed_items", [])
                   if isinstance(f, dict)}
        names_claimed = {str(f) for f in decision.get("facts", {}).get("already_claimed_items", [])}
        chips = [c for c in (_item_chips(turn, view, decision) if code == "ITEM_ALREADY_CLAIMED" else [])
                 if c["label"] not in names_claimed and c["action"]["items"][0] not in claimed]
        more = ((" Jika ada masalah dengan item lain di pesanan ini, pilih di bawah." if lang == "id" else
                 " If another item in this order has a problem, pick it below.") if chips else "")
        return Outcome(kind="info", template=template, cards=cards + [order_card(view, lang)],
                       vars={"order_id": oid, "amount": rupiah(ex.get("amount")), "items": names, "more": more,
                             "refund_status": refund_status_label(ex.get("status"), lang)},
                       suggested_actions=chips + [handoff_action(lang)],
                       pending_action=(new_pending("awaiting_item", intent=turn.intent, order_id=oid,
                                                   reason=decision.get("reason_code")) if chips else None),
                       clear_pending=not chips,
                       guidance="Explain a refund already covers this; no new refund was made.", **base)
    if code == "CLAIM_LIMIT_REACHED":
        # the order already holds as many claims as its rule set allows (Belanja 3, Makanan 2)
        limit = decision.get("facts", {}).get("claims_count") or (2 if vertical == "FOOD" else 3)
        return Outcome(kind="not_allowed", template="refund_claim_limit", vars={"order_id": oid, "limit": limit},
                       suggested_actions=[handoff_action(lang)],
                       guidance="Explain the per-order claim limit was reached; offer a human review.", **base)
    if code == "ORDER_COMPLETED":
        return Outcome(kind="not_allowed",
                       template="refund_order_completed_food" if vertical == "FOOD" else "refund_order_completed",
                       vars={"order_id": oid}, suggested_actions=[handoff_action(lang)],
                       guidance="Explain the order is completed so a new complaint is not possible; mention warranty "
                                "options from the retrieved guide if relevant and offer a human appeal.", **base)
    if code == "OUTSIDE_CLAIM_WINDOW":
        deadline = decision.get("claim_deadline") or decision.get("facts", {}).get("claim_deadline")
        if deadline:
            window = (f"berakhir {wib_datetime(deadline, 'id')}" if lang == "id"
                      else f"ended {wib_datetime(deadline, 'en')}")
        else:
            window = "sesuai kebijakan" if lang == "id" else "per our policy"
        return Outcome(kind="not_allowed", template="refund_outside_window", vars={"order_id": oid, "window": window},
                       suggested_actions=[handoff_action(lang)],
                       guidance="Explain the claim window has passed per the refund policy; offer a human review.",
                       **base)
    if code == "ORDER_CANCELLED":
        return Outcome(kind="info", template="refund_order_cancelled", vars={"order_id": oid},
                       guidance="Explain the order was cancelled and refunded automatically.", **base)
    if code == "INVALID_QUANTITY":
        inv = decision.get("facts", {}).get("invalid_items", [])
        details = "; ".join(f"{i.get('name')}: {i.get('claimable')} dari {i.get('purchased')}" if lang == "id" else
                            f"{i.get('name')}: {i.get('claimable')} of {i.get('purchased')}" for i in inv) or "-"
        return Outcome(kind="needs_info", template="refund_invalid_quantity", vars={"details": details},
                       suggested_actions=_item_chips(turn, view, decision), cards=[order_card(view, lang)],
                       guidance="Explain how many units can still be claimed and ask again.", **base)
    if code == "ITEM_NOT_FOUND":
        return Outcome(kind="needs_info", template="refund_item_not_found", vars={"order_id": oid},
                       suggested_actions=_item_chips(turn, view, decision), cards=[order_card(view, lang)],
                       guidance="Say the item is not part of this order and ask which one.", **base)
    if code in NOT_YET_CODES:
        return Outcome(kind="info",
                       template="refund_not_delivered_food" if vertical == "FOOD" else "refund_not_delivered",
                       vars={"order_id": oid, "status_label": status_label(view["status"], lang, vertical)},
                       cards=[order_card(view, lang)],
                       guidance="Explain item claims are possible once the order has arrived.", **base)
    return Outcome(kind="not_allowed", template="refund_not_eligible", vars={"order_id": oid},
                   suggested_actions=[handoff_action(lang)],
                   guidance="Explain the request is not eligible under the refund policy and offer a human review.",
                   **base)


def _review_outcome(turn: TurnContext, view: dict[str, Any], reason: str, claim: str, decision: dict[str, Any],
                    retrieval: RetrievalResult | None, facts: list[str], *, lines: list[dict[str, Any]] | None = None,
                    why: str | None = None) -> Outcome:
    lang = turn.language
    assessment = turn.internal.get("risk")
    high_risk = assessment is not None and assessment.level == "high"
    high_value = (bool(decision.get("facts", {}).get("high_value"))
                  or decision.get("review_reason") == "high_value_order"
                  or decision.get("max_amount", 0) > decision.get("auto_approve_limit", 0))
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
    claimed = decision.get("refund_items") or lines or []
    if reason == "NOT_RECEIVED":
        next_step = tr(lang, "Periksa bukti pengantaran (foto, GPS, penerima) dan hubungi ekspedisi/driver sebelum "
                             "memutuskan.",
                       "Verify delivery evidence (photo, GPS, recipient) and contact the courier before deciding.")
    else:
        what_id = f" untuk {_claim_text(claimed, 'id')}" if claimed else ""
        what_en = f" for {_claim_text(claimed, 'en')}" if claimed else ""
        next_step = tr(lang, f"Tinjau bukti (foto/video unboxing) dan tanggapan penjual, lalu putuskan refund "
                             f"(maksimum kebijakan {rupiah(decision.get('max_amount'))}{what_id}).",
                       f"Review the evidence (photo/unboxing video) and the seller's response, then decide on the "
                       f"refund (policy maximum {rupiah(decision.get('max_amount'))}{what_en}).")
    template = "review_not_received" if reason == "NOT_RECEIVED" and view.get("delivered_at") else "review_refund"
    return Outcome(
        intent=turn.intent, workflow="refund", kind="escalate", template=template, order_id=view["order_id"],
        vars={"order_id": view["order_id"], "delivered": wib_datetime(view.get("delivered_at"), lang),
              "claim": _claim_text(claimed, lang) if claimed else reason_label(reason, lang, vertical_of(view))},
        customer_claim=claim, retrieval=retrieval, policy_refs=[decision.get("policy_version", "")], facts=facts,
        actions_taken=["Checked order, delivery and payment", f"Ran refund policy ({decision.get('decision_code')})",
                       "Refund not issued automatically; sent for human review"],
        escalation=Escalation(reason=why, queue=queue, priority="high" if (high_risk or high_value) else "medium",
                              detail=f"{reason} claim on {view['order_id']}"
                                     + (f": {_claim_text(claimed, 'en')}" if claimed else ""), next_step=next_step),
        review_pending=True, risk=assessment, cards=[order_card(view, lang)],
        guidance="Thank the customer, restate the verified order facts neutrally (distinguish them from the customer's "
                 "claim), and say the case needs an additional review. Never suggest the customer is lying or mention "
                 "fraud or risk. Do not describe the handoff itself — the system appends it.",
    )


# ------------------------------------------------------------------------------------------------
# ORDER NOT RECEIVED (marked delivered but not received; late or lost packages)
# ------------------------------------------------------------------------------------------------
async def order_not_received(turn: TurnContext) -> Outcome:
    lang = turn.language
    view = await resolve_order(turn, "active_or_recent")
    if isinstance(view, Outcome):
        return view
    oid, vertical = view["order_id"], vertical_of(view)
    status = await turn.call("get_order_status", {"order_id": oid})
    tracking = await turn.call("get_delivery_tracking", {"order_id": oid})
    if not status.ok:
        return tool_failure_outcome(turn, "get_order_status")
    facts = order_facts(view)
    recipient = tracking.data.get("recipient_name") if tracking.ok else None
    if tracking.ok and view["status"] in ("DELIVERED", "COMPLETED"):
        facts.append(f"Proof of delivery on record: {tracking.data.get('proof_of_delivery')}"
                     + (f", recipient name '{recipient}'" if recipient else ""))
    claim_action = turn.claim
    note = (claim_action or {}).get("note")
    wants_refund = Intent.REFUND_REQUEST in turn.understanding.secondary or "refund" in turn.text.lower()
    claim = (tr(lang, "Pelanggan menyatakan pesanan tidak diterima", "Customer says the order was not received")
             + (tr(lang, " dan meminta refund", " and asks for a refund") if wants_refund else "")
             + (tr(lang, f". Catatan: {note}", f". Note: {note}") if note else ""))
    if view["status"] == "CANCELLED":
        return Outcome(intent=turn.intent, workflow="not_received", kind="info", template="order_cancelled",
                       order_id=oid, vars={"order_id": oid, "refund_line": ""}, facts=facts,
                       cards=[order_card(view, lang)], guidance="Explain the order was cancelled.")

    default_q = ("pesanan makanan ditandai tiba tetapi tidak diterima driver terlambat" if vertical == "FOOD" else
                 "paket ditandai tiba tetapi tidak diterima paket terlambat hilang")
    retrieval = await turn.retrieve(_search_query(turn) or default_q, ["delivery", "refund"], vertical=vertical)
    elig = await turn.call("check_refund_eligibility", {"order_id": oid, "reason_code": "NOT_RECEIVED"})
    if not elig.ok:
        return tool_failure_outcome(turn, "check_refund_eligibility")
    decision = elig.data
    code = decision["decision_code"]
    facts.append(f"Refund policy {decision['policy_version']}: {code}")
    base = {"intent": turn.intent, "workflow": "not_received", "order_id": oid, "customer_claim": claim,
            "retrieval": retrieval, "policy_refs": [decision["policy_version"]], "facts": facts}

    if code in LATE_CODES:
        return _late_escalation(turn, view, decision, facts, claim=claim, retrieval=retrieval)
    if code in NOT_YET_CODES:
        late = bool(status.data.get("is_late"))
        eta = eta_phrase(view, lang)
        return Outcome(kind="info", template="order_in_progress", cards=[order_card(view, lang)],
                       vars={"order_id": oid, "status_label": status_label(view["status"], lang, vertical),
                             "eta_line": f", {eta}" if eta else ""},
                       suggested_actions=[handoff_action(lang)] if late else [],
                       guidance="The order is still on its way: give the live status and ETA. Explain (citing the "
                                "retrieved policy if relevant) that a not-received claim is only possible once it is "
                                "marked delivered or very late. Do not promise a refund.", **base)
    if code != "ELIGIBLE":
        return _refusal(turn, view, decision, base)
    # A typed "belum sampai" must not refund (or send for review) an order the customer did not mean: confirm it
    # first, unless the complaint form or the message itself named the order.
    pend = turn.pending_action if pending_valid(turn.pending_action) else None
    pend = pend if pend and pend.get("type") == "confirm_refund" and pend.get("order_id") == oid else None
    action = turn.action or {}
    answer = None
    if pend:
        if action.get("type") in ("confirm", "decline") and action.get("action_id") == pend["id"]:
            answer = "yes" if action["type"] == "confirm" else "no"
        elif not action:
            answer = detect_confirmation(turn.text) or turn.understanding.confirmation
    if answer == "no":
        recent = await turn.call("list_recent_orders", {"limit": 8})
        others = [o for o in (recent.data.get("orders", []) if recent.ok else [])
                  if o["order_id"] != oid and o["status"] in ("DELIVERED", *IN_PROGRESS)]
        return Outcome(intent=turn.intent, workflow="not_received", kind="needs_info",
                       template="not_received_declined", order_id=None, vars={"order_id": oid},
                       facts=[f"Customer said order {oid} is not the one they meant"],
                       suggested_actions=order_choices(others, lang) + [handoff_action(lang)],
                       pending_action=(new_pending("awaiting_order", intent=Intent.ORDER_NOT_RECEIVED)
                                       if others else None),
                       guidance="Acknowledge and ask which order they have not received.")
    review = bool(decision.get("requires_human"))
    named = bool(action_order_id(turn) and action.get("type") != "confirm") or bool(
        turn.understanding.entities.order_id)
    if review and (claim_action or named or answer == "yes"):
        await turn.assess_risk(oid, "NOT_RECEIVED", decision.get("max_amount", 0))
        return _review_outcome(turn, view, "NOT_RECEIVED", claim, decision, retrieval, facts)
    if not claim_action and answer != "yes":
        amount = decision.get("max_amount", 0)
        pending = new_pending("confirm_refund", intent=Intent.ORDER_NOT_RECEIVED, order_id=oid, minutes=15,
                              reason="NOT_RECEIVED", amount=amount, review=review)
        method = "WALLET_CREDIT" if view.get("payment_method") == "COD" else "ORIGINAL_PAYMENT"
        if review:  # above the AI limit: a person decides, so no amount is promised
            confirm_label = "Ya, pesanan ini" if lang == "id" else "Yes, this order"
        else:
            confirm_label = f"Ajukan refund {rupiah(amount)}" if lang == "id" else f"Request a {rupiah(amount)} refund"
        return Outcome(
            kind="needs_info", template="confirm_not_received_review" if review else "confirm_not_received",
            cards=[order_card(view, lang)],
            vars={"order_id": oid, "merchant": view.get("merchant"),
                  "delivered": wib_datetime(view.get("delivered_at"), lang),
                  "recipient": ((f", diterima oleh {recipient}" if lang == "id" else f", received by {recipient}")
                                if recipient else ""),
                  "amount": rupiah(amount),
                  "scope": "seluruh pesanan termasuk ongkir" if lang == "id" else "the whole order incl. shipping",
                  "method_label": refund_destination(method, view.get("payment_method"), lang)},
            suggested_actions=[
                {"label": confirm_label, "action": {"type": "confirm", "action_id": pending["id"],
                                                    "intent": "ORDER_NOT_RECEIVED", "order_id": oid}},
                {"label": "Bukan pesanan ini" if lang == "id" else "Not this order",
                 "action": {"type": "decline", "action_id": pending["id"], "intent": "ORDER_NOT_RECEIVED",
                            "order_id": oid}}],
            pending_action=pending, clear_pending=False,
            guidance="Show the order that is marked delivered and ask the customer to confirm it is the one they did "
                     "not receive before " + ("passing it to the team for review" if review else "filing the refund")
                     + " (buttons). Suggest checking with family, neighbours or the building's security first, as the "
                       "delivery policy recommends. Do NOT say a refund was made.", **base)
    return await _attempt_refund(turn, view, "NOT_RECEIVED", lines=[], claim=claim, decision=decision,
                                 retrieval=retrieval, facts=facts)


# ------------------------------------------------------------------------------------------------
# ITEM CLAIMS: wrong / missing / damaged / not as described (with quantities, several claims per order)
# ------------------------------------------------------------------------------------------------
def _matches_any(tok: str, toks: set[str]) -> bool:
    return tok in toks or (len(tok) >= 4 and any(n.startswith(tok) or tok.startswith(n) for n in toks if len(n) >= 4))


def mentioned_lines(view: dict[str, Any], text: str, quantity: int | None = None) -> list[dict[str, Any]]:
    """Order lines named in free text ("satu dari dua mouse …" → the mouse line, quantity 1).

    A line counts as mentioned when the message names a word only that line has. A word several lines share picks
    the line that matches best, or the one whose name starts with it ("layar laptop retak" → "Laptop Sora Book 14",
    not "Sleeve Laptop 14 inci": Indonesian names lead with the head noun). Dish heads ("es", "nasi") only count
    together with the word after them ("es cendol" is not "Es Teh Manis").
    """
    items = view.get("items", [])
    names = {i.get("item_id"): f"{i.get('name', '')} {i.get('variant') or ''}" for i in items}
    line_tokens = {k: {t for t in tokenize(v) if t not in GENERIC_ITEM_TOKENS and not t.isdigit()}
                   for k, v in names.items()}
    commons = {i.get("item_id"): item_overlap(text, names[i.get("item_id")]) for i in items}
    hits = []
    for i in items:
        key = i.get("item_id")
        others = set().union(*(v for k, v in line_tokens.items() if k != key)) if len(items) > 1 else set()
        if any(not _matches_any(t, others) for t in commons[key]):
            hits.append(i)
    if not hits:
        shared = [i for i in items if commons[i.get("item_id")]]
        if shared:
            best = max(len(commons[i.get("item_id")]) for i in shared)
            top = [i for i in shared if len(commons[i.get("item_id")]) == best]
            heads = [i for i in shared if (tokenize(i.get("name", "")) or [""])[0] in commons[i.get("item_id")]]
            hits = top if len(top) == 1 and best >= 2 else (heads if len(heads) == 1 else [])
    if len(hits) == 1:
        line = {"item_id": hits[0]["item_id"], "name": hits[0]["name"]}
        if _plausible_quantity(quantity, hits[0]):
            line["quantity"] = quantity
        return [line]
    return [{"item_id": i["item_id"], "name": i["name"]} for i in hits]


def _plausible_quantity(quantity: int | None, item: dict[str, Any]) -> bool:
    """A number that is part of the product name ("Piring Keramik Set 6 pcs") is not a claimed quantity."""
    if not quantity:
        return False
    named = re.findall(r"\d+", f"{item.get('name', '')} {item.get('variant') or ''}")
    return not (str(quantity) in named and quantity > int(item.get("quantity") or 1))


def _item_chips(turn: TurnContext, view: dict[str, Any], decision: dict[str, Any]) -> list[dict[str, Any]]:
    """One button per line that can still be claimed; the label is the plain item name."""
    claimable = {c.get("item_id") for c in decision.get("facts", {}).get("claimable_items", [])}
    items = [i for i in view.get("items", []) if not claimable or i.get("item_id") in claimable]
    return [{"label": i["name"], "action": {"type": "select_items", "items": [i["name"]], "intent": turn.intent.value,
                                            "order_id": view["order_id"]}} for i in items[:6]]


def _requested_lines(turn: TurnContext, view: dict[str, Any], pend: dict[str, Any] | None, text: str | None = None,
                     ent: Any = None) -> tuple[list[dict[str, Any]], list[str]]:
    """(the claimed lines, product names from the message that are on no line of this order)."""
    action = turn.action or {}
    text = turn.text if text is None else text
    ent = ent or turn.understanding.entities
    by_id = {i.get("item_id"): i for i in view.get("items", [])}
    by_name = {(i.get("name") or "").casefold(): i for i in view.get("items", [])}
    if action.get("type") == "claim":
        out = []
        for entry in action.get("items") or []:
            if isinstance(entry, dict) and (entry.get("item_id") or entry.get("name")):
                line = {k: entry[k] for k in ("item_id", "name", "quantity") if entry.get(k) not in (None, "")}
                if line.get("item_id") in by_id:
                    line.setdefault("name", by_id[line["item_id"]]["name"])
                out.append(line)
        return out, []
    if action.get("type") == "select_items":
        out = []
        # the quantity comes from the complaint itself (kept on the question), never from the button's item name
        qty = (pend or {}).get("data", {}).get("quantity")
        for entry in action.get("items") or []:
            if isinstance(entry, dict):
                out.append({k: entry[k] for k in ("item_id", "name", "quantity") if entry.get(k) not in (None, "")})
                continue
            item = by_id.get(str(entry)) or by_name.get(str(entry).casefold())
            out.append({"item_id": item["item_id"], "name": item["name"]} if item else {"name": str(entry)})
        if qty and len(out) == 1 and "quantity" not in out[0] and _plausible_quantity(qty, by_id.get(
                out[0].get("item_id")) or {"name": out[0].get("name"), "quantity": 1}):
            out[0]["quantity"] = qty
        return out, []
    if pend and pend.get("order_id") == view["order_id"] and pend.get("data", {}).get("lines"):
        return [dict(line) for line in pend["data"]["lines"]], []
    lines = mentioned_lines(view, text, ent.quantity)
    if lines:
        return lines, []
    names = [n for n in (ent.items_mentioned or ent.items_expected) if item_words(n)]
    if names:
        item_names = [f"{i.get('name', '')} {i.get('variant') or ''}" for i in view.get("items", [])]
        unknown = [n for n in names if not any(item_overlap(n, name) for name in item_names)]
        # a product that is not on this order is never claimed by guesswork; a name several lines share is asked
        return [], unknown
    if ent.quantity and len(view.get("items", [])) == 1:
        only = view["items"][0]
        return [{"item_id": only["item_id"], "name": only["name"], "quantity": ent.quantity}], []
    return [], []


async def item_issue(turn: TurnContext) -> Outcome:
    lang = turn.language
    pend = turn.pending_action if pending_valid(turn.pending_action) else None
    reason = ITEM_REASON.get(turn.intent) or (pend or {}).get("data", {}).get("reason") or "WRONG_ITEM"
    view = await resolve_order(turn, "recent_delivered")
    if isinstance(view, Outcome):
        return view
    oid, vertical = view["order_id"], vertical_of(view)
    pend = pend if pend and pend.get("order_id") in (None, oid) else None
    text = complaint_text(turn)
    ent = turn.understanding.entities if text == turn.text else extract_entities(text)
    lines, unknown = _requested_lines(turn, view, pend, text, ent)
    note = (turn.claim or {}).get("note")
    if ent.items_expected and ent.items_received:
        claim = tr(lang, f"Pelanggan memesan '{ent.items_expected[0]}' tetapi menerima '{ent.items_received[0]}'",
                   f"Customer says they ordered '{ent.items_expected[0]}' but received '{ent.items_received[0]}'")
    else:
        what = _claim_text(lines, lang) if lines else ", ".join(unknown)
        claim = (tr(lang, f"Pelanggan melaporkan {reason_label(reason, 'id', vertical)}",
                    f"Customer reports {reason_label(reason, 'en', vertical)}")
                 + (f": {what}" if what else ""))
    if note:
        claim += tr(lang, f". Catatan: {note}", f". Note: {note}")
    facts = order_facts(view)
    retrieval = await turn.retrieve(
        _search_query(turn) or f"komplain {reason_label(reason, 'id', vertical)} bukti foto batas waktu", ["refund"],
        vertical=vertical)
    args: dict[str, Any] = {"order_id": oid, "reason_code": reason}
    if lines:
        args["items"] = [{k: v for k, v in line.items() if k in ("item_id", "name", "quantity")} for line in lines]
    elig = await turn.call("check_refund_eligibility", args)
    if not elig.ok:
        return tool_failure_outcome(turn, "check_refund_eligibility")
    decision = elig.data
    code = decision["decision_code"]
    claimed = decision.get("refund_items") or []
    facts.append(f"Refund policy {decision['policy_version']}: {code}, max {rupiah(decision.get('max_amount'))}"
                 + (f" for {_claim_text(claimed, 'en')}" if claimed else ""))
    base = {"intent": turn.intent, "workflow": "item_issue", "order_id": oid, "customer_claim": claim,
            "retrieval": retrieval, "policy_refs": [decision["policy_version"]], "facts": facts}

    if code in LATE_CODES:
        return _late_escalation(turn, view, decision, facts, claim=claim, retrieval=retrieval)
    if unknown and not lines and code in ("ELIGIBLE", "EVIDENCE_REQUIRED", "NEEDS_ITEM_SELECTION"):
        facts.append(f"Not on this order: {', '.join(unknown)}")
        return Outcome(kind="needs_info", template="item_not_on_order",
                       vars={"items": ", ".join(unknown), "order_id": oid, "merchant": view.get("merchant")},
                       suggested_actions=_item_chips(turn, view, decision), cards=[order_card(view, lang)],
                       pending_action=new_pending("awaiting_item", intent=turn.intent, order_id=oid, reason=reason,
                                                  quantity=ent.quantity), clear_pending=False,
                       guidance="Say the product the customer named is not part of this order and ask which item had "
                                "the problem (buttons), or which order they meant.", **base)
    if code == "NEEDS_ITEM_SELECTION" and decision.get("facts", {}).get("high_value"):
        # high-value orders always go to a human, who collects the item details and evidence directly
        await turn.assess_risk(oid, reason, decision.get("max_amount", 0))
        return _review_outcome(turn, view, reason, claim, decision, retrieval, facts, lines=lines)
    if code == "NEEDS_ITEM_SELECTION":
        return Outcome(kind="needs_info", template="ask_item", vars={"order_id": oid},
                       suggested_actions=_item_chips(turn, view, decision), cards=[order_card(view, lang)],
                       pending_action=new_pending("awaiting_item", intent=turn.intent, order_id=oid, reason=reason,
                                                  quantity=ent.quantity), clear_pending=False,
                       guidance="Ask which item had the problem (options shown as buttons).", **base)
    if not decision.get("eligible"):
        return _refusal(turn, view, decision, base)
    claim_lines = [{"item_id": i["item_id"], "name": i["name"], "variant": i.get("variant"),
                    "quantity": i["quantity"]} for i in claimed]
    if decision.get("requires_human"):
        # Humans collect evidence themselves for high-value / above-limit claims.
        await turn.assess_risk(oid, reason, decision.get("max_amount", 0))
        return _review_outcome(turn, view, reason, claim, decision, retrieval, facts, lines=claim_lines)
    if code == "EVIDENCE_REQUIRED":
        pending = new_pending("awaiting_photo", intent=turn.intent, order_id=oid, minutes=60, reason=reason,
                              lines=[{"item_id": i["item_id"], "name": i["name"], "quantity": i["quantity"]}
                                     for i in claim_lines], amount=decision.get("max_amount"))
        if turn.internal.get("no_photo"):
            return Outcome(kind="needs_info", template="no_photo_offer",
                           vars={"claim": _claim_text(claim_lines, lang)},
                           suggested_actions=[
                               {"label": "Teruskan untuk ditinjau tim CS" if lang == "id" else "Pass it on for review",
                                "action": {"type": "handoff"}},
                               reply("Saya kirim foto nanti" if lang == "id" else "I'll send a photo later")],
                           pending_action=pending, clear_pending=False,
                           guidance="Say that without a photo the claim needs a human review and offer to pass it on; "
                                    "a photo can still be sent later.", **base)
        return Outcome(kind="needs_info", template="ask_photo",
                       vars={"claim": _claim_text(claim_lines, lang), "amount": rupiah(decision.get("max_amount")),
                             "photo_limit": rupiah(decision.get("photo_required_above") or 50_000),
                             "thing": ("makanan" if vertical == "FOOD" else "barang") if lang == "id" else
                             ("the food" if vertical == "FOOD" else "the item")},
                       suggested_actions=[reply("Saya tidak punya foto" if lang == "id" else "I don't have a photo")],
                       pending_action=pending, clear_pending=False, cards=[order_card(view, lang)],
                       guidance="Ask for a photo of the received item(s) via the attachment button, citing the policy "
                                "requirement (photo/unboxing video above the threshold) if retrieved.", **base)
    return await _attempt_refund(turn, view, reason, lines=claim_lines, claim=claim, decision=decision,
                                 retrieval=retrieval, facts=facts)


# ------------------------------------------------------------------------------------------------
# Complaint intake / generic refund request: find out what happened first
# ------------------------------------------------------------------------------------------------
_REASON_BUTTONS = {
    "MARKET": [("Barang salah kirim", "Wrong item", "WRONG_ITEM"), ("Barang kurang", "Missing item", "MISSING_ITEM"),
               ("Barang rusak", "Damaged item", "DAMAGED_ITEM"),
               ("Tidak sesuai deskripsi", "Not as described", "NOT_AS_DESCRIBED"),
               ("Paket tidak diterima", "Package not received", "ORDER_NOT_RECEIVED")],
    "FOOD": [("Menu salah", "Wrong menu item", "WRONG_ITEM"), ("Item kurang", "Missing item", "MISSING_ITEM"),
             ("Makanan tumpah/rusak", "Spilled or damaged", "DAMAGED_ITEM"),
             ("Kualitas makanan", "Food quality", "NOT_AS_DESCRIBED"),
             ("Pesanan tidak diterima", "Order not received", "ORDER_NOT_RECEIVED")],
}


def _empathy(turn: TurnContext) -> str:
    upset = turn.understanding.sentiment in ("frustrated", "angry") or re.search(
        r"kecewa|parah|kesal|marah|worst|terrible|ridiculous|disappointed|unacceptable", turn.text, re.IGNORECASE)
    if not upset:
        return ""
    return ("Mohon maaf atas pengalaman yang kurang menyenangkan ini. " if turn.language == "id" else
            "I'm sorry about this experience. ")


async def refund_request(turn: TurnContext) -> Outcome:
    lang = turn.language
    empathy = _empathy(turn)
    view = await resolve_order(turn, "complaint")
    if isinstance(view, Outcome):
        if view.template == "ask_order":
            view.template = "ask_order_complaint"
            view.suggested_actions = view.suggested_actions[:4] + [handoff_action(lang)]
            view.guidance = ("Acknowledge the problem with empathy, ask which order it is about (buttons) and mention "
                             "the customer can also talk to a human agent.")
        view.vars = {**view.vars, "empathy": empathy}
        return view
    oid, vertical = view["order_id"], vertical_of(view)
    facts = order_facts(view)
    said = (complaint_text(turn) or turn.text)[:200]
    base = {"intent": turn.intent, "order_id": oid, "facts": facts, "cards": [order_card(view, lang)],
            "customer_claim": tr(lang, f"Pelanggan ingin komplain / refund: {said}",
                              f"Customer wants to complain / get a refund: {said}")}
    label = status_label(view["status"], lang, vertical)
    if view["status"] in ("AWAITING_PAYMENT", "PAID", "PROCESSING"):
        return Outcome(workflow="refund_request", kind="needs_info", template="refund_in_progress_options",
                       vars={"order_id": oid, "status_label": label},
                       suggested_actions=[
                           reply("Batalkan pesanan" if lang == "id" else "Cancel the order",
                                 "Saya mau batalkan pesanan ini" if lang == "id" else "I want to cancel this order",
                                 intent="CANCEL_ORDER", order_id=oid),
                           reply("Cek status pesanan" if lang == "id" else "Check the order status",
                                 f"Status pesanan {oid}" if lang == "id" else f"Status of order {oid}",
                                 intent="ORDER_STATUS", order_id=oid),
                           handoff_action(lang)],
                       guidance="The order hasn't shipped, so there is nothing to refund yet. Offer to check "
                                "cancellation or the status.", **base)
    if view["status"] == "SHIPPED":
        return Outcome(workflow="refund_request", kind="needs_info",
                       template="refund_not_delivered_food" if vertical == "FOOD" else "refund_not_delivered",
                       vars={"order_id": oid, "status_label": label},
                       suggested_actions=[
                           reply("Lacak pesanan" if lang == "id" else "Track the order",
                                 f"Lacak pesanan {oid}" if lang == "id" else f"Track order {oid}",
                                 intent="ORDER_STATUS", order_id=oid),
                           reply("Pesanan terlambat" if lang == "id" else "It's late",
                                 f"Pesanan {oid} belum sampai" if lang == "id" else f"Order {oid} hasn't arrived",
                                 intent="ORDER_NOT_RECEIVED", order_id=oid),
                           handoff_action(lang)],
                       guidance="The order is on its way: complaints are possible once it arrives. Offer tracking.",
                       **base)
    if view["status"] == "CANCELLED":
        return Outcome(workflow="refund_request", kind="info", template="refund_order_cancelled",
                       vars={"order_id": oid}, guidance="Explain cancellation refunds are automatic.", **base)
    if view["status"] == "COMPLETED":
        return Outcome(workflow="refund_request", kind="not_allowed",
                       template="refund_order_completed_food" if vertical == "FOOD" else "refund_order_completed",
                       vars={"order_id": oid}, suggested_actions=[handoff_action(lang)],
                       guidance="Explain the order is completed so a new complaint isn't possible; offer an appeal.",
                       **base)
    buttons = [reply(id_ if lang == "id" else en,
                     f"{id_} (pesanan {oid})" if lang == "id" else f"{en} (order {oid})", intent=intent, order_id=oid)
               for id_, en, intent in _REASON_BUTTONS[vertical]]
    return Outcome(workflow="refund_request", kind="needs_info", template="ask_refund_reason",
                   vars={"order_id": oid, "empathy": empathy}, suggested_actions=buttons + [handoff_action(lang)],
                   guidance="Acknowledge with empathy and ask briefly what went wrong with the order (options shown "
                            "as buttons).", **base)


# ------------------------------------------------------------------------------------------------
# REFUND STATUS
# ------------------------------------------------------------------------------------------------
async def refund_status(turn: TurnContext) -> Outcome:
    lang = turn.language
    order_id = action_order_id(turn) or turn.understanding.entities.order_id or turn.current_order_id
    res = await turn.call("get_refund_status", {"order_id": order_id} if order_id else {})
    if not res.ok:
        if res.status == "denied" and order_id:
            order_id = None
            res = await turn.call("get_refund_status", {})
        if not res.ok:
            return tool_failure_outcome(turn, "get_refund_status")
    refunds = res.data.get("refunds", [])
    retrieval = await turn.retrieve("berapa lama refund masuk ke rekening dompet digital kartu", ["refund"])
    if not refunds:
        scope = (f"pesanan {order_id}" if lang == "id" else f"order {order_id}") if order_id else (
            "akun Anda" if lang == "id" else "your account")
        return Outcome(intent=turn.intent, workflow="refund_status", kind="info", template="refund_status_none",
                       vars={"scope": scope}, retrieval=retrieval, order_id=order_id,
                       facts=[f"No refunds found for {scope}"], suggested_actions=[handoff_action(lang)],
                       guidance="Say no refund was found and offer help.")
    lines = []
    for r in refunds[:5]:
        pm = r.get("payment_method")
        dest = refund_destination(r.get("method"), pm, lang)
        what = reason_label(r.get("reason_code"), lang, r.get("vertical") or "MARKET")
        line = (f"- **{r['order_id']}** · {rupiah(r['amount'])} ({what}) · {refund_status_label(r['status'], lang)} · "
                + (f"ke {dest}" if lang == "id" else f"to {dest}"))
        if r["status"] in ("APPROVED", "COMPLETED"):
            line += f". {refund_timing(r.get('method'), pm, lang)}"
        lines.append(line)
    return Outcome(intent=turn.intent, workflow="refund_status", kind="info", template="refund_status",
                   vars={"lines": "\n".join(lines)}, retrieval=retrieval, order_id=order_id,
                   facts=[f"Refund {r['refund_id']} for {r['order_id']}: {rupiah(r['amount'])} {r['status']} via "
                          f"{r['method']} ({r.get('reason_code')}, created {r['created_at']})" for r in refunds[:5]],
                   cards=[refund_card(r, lang) for r in refunds[:3]],
                   guidance="Report each refund's verified status in words (never status codes); explain typical "
                            "arrival times from the retrieved policy with a citation.")


# ------------------------------------------------------------------------------------------------
# CANCELLATION — two-step with a server-side confirmation token
# ------------------------------------------------------------------------------------------------
def _cancel_refund_line(amount: int, method: str | None, payment_method: str | None, lang: str, *,
                        done: bool) -> str:
    if payment_method == "BANK_TRANSFER" and not amount:
        return (" Virtual Account dinonaktifkan dan tidak ada dana yang perlu dikembalikan." if lang == "id" else
                " The virtual account is voided and there is nothing to refund.")
    if not amount:
        return (" Pesanan belum dibayar, jadi tidak ada dana yang perlu dikembalikan." if lang == "id" else
                " Nothing was paid yet, so there is nothing to refund.")
    dest = refund_destination(method, payment_method, lang)
    if done:
        return (f" Dana sebesar {rupiah(amount)} dikembalikan ke {dest}. {refund_timing(method, payment_method, lang)}"
                if lang == "id" else
                f" {rupiah(amount)} is being returned to {dest}. {refund_timing(method, payment_method, lang)}")
    return (f" Dana {rupiah(amount)} akan dikembalikan penuh ke {dest}." if lang == "id" else
            f" {rupiah(amount)} will be refunded in full to {dest}.")


def _cancel_advice(code: str, vertical: str, lang: str) -> str:
    food = vertical == "FOOD"
    if code in ("SELLER_PROCESSING", "RESTAURANT_PREPARING", "MERCHANT_PREPARING"):
        who = ("restoran" if food else "penjual") if lang == "id" else ("restaurant" if food else "seller")
        return (f" Jika Anda tetap ingin membatalkan, tim customer service bisa menghubungi {who} (tidak dijamin "
                "berhasil)." if lang == "id" else
                f" If you still want to cancel, our customer service team can contact the {who} (not guaranteed).")
    if code == "NOT_CANCELLABLE_SHIPPED":
        if food:
            return (" Anda bisa memantau driver di halaman pesanan." if lang == "id" else
                    " You can follow the driver on the order page.")
        return (" Anda bisa melacak paketnya, lalu mengajukan komplain jika ada masalah setelah paket tiba."
                if lang == "id" else " You can track the package and file a complaint if something is wrong once it "
                                     "arrives.")
    if code in ("NOT_CANCELLABLE_DELIVERED", "NOT_CANCELLABLE_COMPLETED"):
        return (" Jika ada masalah dengan pesanan, saya bisa bantu ajukan komplain." if lang == "id" else
                " If something is wrong with the order, I can help you file a complaint.")
    return ""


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
        data = pend.get("data", {})
        res = await turn.call("cancel_order", {"order_id": oid, "reason": "Customer request via chat"},
                              confirmed_action={"type": "cancel_order", "order_id": oid})
        if res.ok:
            refund = res.data.get("refund")
            amount = refund["amount"] if refund else 0
            refund_line = _cancel_refund_line(amount, (refund or {}).get("method"), data.get("payment_method"), lang,
                                              done=True)
            already = res.data.get("status") == "already_cancelled"
            facts = [f"VERIFIED: order {oid} status CANCELLED"] + (
                [f"VERIFIED: refund {refund['refund_id']} {rupiah(refund['amount'])} {refund['status']}"]
                if refund else [])
            return Outcome(intent=turn.intent, workflow="cancel", kind="info" if already else "action_done",
                           template="cancel_already" if already else "cancel_done", order_id=oid,
                           vars={"order_id": oid, "refund_line": refund_line}, confirmed_success=True, facts=facts,
                           cards=[refund_card(refund, lang)] if refund else [],
                           actions_taken=[f"Cancelled order {oid}"] + (
                               [f"Refund {rupiah(refund['amount'])} ({refund['refund_id']})"] if refund else []),
                           guidance="Confirm the cancellation and the refund exactly as verified.")
        if res.status == "rejected":
            dec = res.data.get("decision_code") or "SELLER_PROCESSING"
            vertical = data.get("vertical") or "MARKET"
            return Outcome(intent=turn.intent, workflow="cancel", kind="not_allowed", template="cancel_not_allowed",
                           order_id=oid, vars={"order_id": oid,
                                               "reason_label": cancel_reason_label(dec, lang, vertical),
                                               "advice": _cancel_advice(dec, vertical, lang)},
                           facts=[f"Cancellation policy decision: {dec}"], suggested_actions=[handoff_action(lang)],
                           guidance="The order status changed and it can no longer be cancelled; explain why.")
        return tool_failure_outcome(turn, "cancel_order")

    view = await resolve_order(turn, "cancellable")
    if isinstance(view, Outcome):
        return view
    oid, vertical = view["order_id"], vertical_of(view)
    chk = await turn.call("check_cancellation", {"order_id": oid})
    if not chk.ok:
        return tool_failure_outcome(turn, "check_cancellation")
    retrieval = await turn.retrieve(
        _search_query(turn) or ("kebijakan pembatalan pesanan makanan" if vertical == "FOOD" else
                                "kebijakan pembatalan pesanan"), ["cancellation"], vertical=vertical)
    d = chk.data
    facts = order_facts(view) + [(f"Cancellation policy {d['policy_version']}: {d['decision_code']}, refund "
                                 f"{rupiah(d.get('refund_amount'))}")]
    base = {"intent": turn.intent, "workflow": "cancel", "order_id": oid, "retrieval": retrieval,
            "policy_refs": [d["policy_version"]], "facts": facts, "cards": [order_card(view, lang)]}
    if d["allowed"]:
        pending = new_pending("cancel_order", intent=Intent.CANCEL_ORDER, order_id=oid, minutes=10,
                              payment_method=view.get("payment_method"), vertical=vertical)
        refund_line = _cancel_refund_line(d.get("refund_amount") or 0, d.get("refund_method"),
                                          view.get("payment_method"), lang, done=False)
        return Outcome(
            kind="needs_info", template="cancel_confirm",
            vars={"order_id": oid, "merchant": view.get("merchant"), "total": rupiah(view.get("total")),
                  "refund_line": refund_line},
            pending_action=pending, clear_pending=False,
            suggested_actions=[
                {"label": "Ya, batalkan" if lang == "id" else "Yes, cancel it",
                 "action": {"type": "confirm", "action_id": pending["id"], "intent": "CANCEL_ORDER", "order_id": oid}},
                {"label": "Tidak jadi" if lang == "id" else "No, keep it",
                 "action": {"type": "decline", "action_id": pending["id"], "intent": "CANCEL_ORDER",
                            "order_id": oid}}],
            guidance="Tell the customer the order can still be cancelled (and the refund amount) and ask them to "
                     "confirm with the buttons. Do NOT say it has been cancelled.", **base)
    if d["decision_code"] == "ALREADY_CANCELLED":
        return Outcome(kind="info", template="cancel_already", vars={"order_id": oid},
                       guidance="Say the order was already cancelled.", **base)
    code = d["decision_code"]
    actions = [handoff_action(lang)] if d.get("requires_human_if_insisted") else []
    if code == "NOT_CANCELLABLE_SHIPPED":
        actions = [reply("Lacak pesanan" if lang == "id" else "Track the order",
                         f"Lacak pesanan {oid}" if lang == "id" else f"Track order {oid}", intent="ORDER_STATUS",
                         order_id=oid)]
    return Outcome(kind="not_allowed", template="cancel_not_allowed",
                   vars={"order_id": oid, "reason_label": cancel_reason_label(code, lang, vertical),
                         "advice": _cancel_advice(code, vertical, lang)},
                   suggested_actions=actions,
                   guidance="Explain why the order can't be cancelled now (cite the cancellation policy). If the "
                            "seller "
                            "or restaurant is already preparing it, offer to connect a human agent.", **base)
