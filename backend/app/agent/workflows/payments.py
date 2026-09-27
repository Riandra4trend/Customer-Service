"""Payment workflows: duplicate charges (use case 5) and vouchers (use case 6)."""

from __future__ import annotations

from app.agent.templates import CONDITION_LABELS, METHOD_LABELS, REFUND_TIMING
from app.agent.workflows.base import Escalation, Outcome, TurnContext, handoff_action, rupiah, tool_failure_outcome
from app.agent.workflows.orders import refund_card


async def duplicate_payment(turn: TurnContext) -> Outcome:
    lang = turn.language
    order_id = turn.understanding.entities.order_id or turn.current_order_id
    res = await turn.call("verify_duplicate_payment", {"order_id": order_id} if order_id else {})
    if res.status == "denied" and order_id:  # stale/foreign order reference: check the whole account instead
        order_id = None
        res = await turn.call("verify_duplicate_payment", {})
    if not res.ok:
        return tool_failure_outcome(turn, "verify_duplicate_payment")
    claim = "Customer says they were charged twice"
    facts = [f"Checked {res.data['payments_checked']} payment(s)"]
    if not res.data["duplicate_found"]:
        retrieval = await turn.retrieve(turn.understanding.search_query or "saldo terpotong dua kali tagihan ganda",
                                        ["payment"])
        facts.append("No duplicate capture found (same order and amount within the duplicate window)")
        return Outcome(intent=turn.intent, workflow="duplicate_payment", kind="info", template="duplicate_not_found",
                       order_id=order_id, facts=facts, customer_claim=claim, retrieval=retrieval,
                       suggested_actions=[handoff_action(lang)],
                       guidance="Say no confirmed duplicate charge was found in their recent transactions; explain "
                                "temporary holds per the retrieved payment policy if relevant (with citation), and "
                                "offer escalation to the payments team if they see two deductions.")
    dup = res.data["duplicates"][0]
    facts.append(f"VERIFIED duplicate capture {dup['payment_id']} of {rupiah(dup['amount'])} for {dup['order_id']}")
    rev = await turn.call("reverse_duplicate_payment", {"payment_id": dup["payment_id"]})
    retrieval = await turn.retrieve("pengembalian tagihan ganda berapa lama", ["payment", "refund"])
    if rev.ok:
        data = rev.data
        method = data.get("method", "ORIGINAL_PAYMENT")
        facts.append(f"VERIFIED: reversal {data['refund_id']} {rupiah(data['amount'])} {data['refund_status']}")
        return Outcome(
            intent=turn.intent, workflow="duplicate_payment", kind="action_done", template="duplicate_reversed",
            order_id=dup["order_id"], confirmed_success=True, facts=facts, customer_claim=claim, retrieval=retrieval,
            vars={"amount": rupiah(data["amount"]), "order_id": dup["order_id"],
                  "method_label": METHOD_LABELS[lang][method], "timing": REFUND_TIMING[lang][method]},
            cards=[refund_card(data)], policy_refs=[data.get("policy_version", "")],
            actions_taken=[f"Reversed duplicate charge {dup['payment_id']} ({rupiah(data['amount'])})"],
            guidance="Confirm the duplicate charge was found and refunded, exactly as verified.")
    if rev.status == "rejected":
        return Outcome(
            intent=turn.intent, workflow="duplicate_payment", kind="escalate", template="review_refund",
            order_id=dup["order_id"], vars={"order_id": dup["order_id"]}, facts=facts, customer_claim=claim,
            retrieval=retrieval, review_pending=True,
            actions_taken=["Verified duplicate capture", "Reversal requires human approval (amount above limit)"],
            escalation=Escalation(reason="payment_dispute", queue="payment", priority="high",
                                  detail=f"Duplicate capture {dup['payment_id']}",
                                  next_step=f"Approve reversal of {dup['payment_id']} ({rupiah(dup['amount'])})."),
            guidance="Say the duplicate charge was found and the payments team will complete the refund. Do not "
                     "describe the handoff.")
    out = tool_failure_outcome(turn, "reverse_duplicate_payment")
    out.facts = facts + out.facts
    out.customer_claim = claim
    if out.escalation:
        out.escalation.queue, out.escalation.priority = "payment", "high"
    return out


async def voucher_issue(turn: TurnContext) -> Outcome:
    lang = turn.language
    code = turn.understanding.entities.voucher_code
    args = {"code": code} if code else {}
    if turn.understanding.entities.order_id:
        args["order_id"] = turn.understanding.entities.order_id
    res = await turn.call("check_voucher", args)
    if res.status == "rejected":
        if res.data.get("needs") == "voucher_code":
            return Outcome(intent=turn.intent, workflow="voucher", kind="needs_info", template="voucher_ask_code",
                           facts=["No recent failed voucher attempt on record"],
                           guidance="Ask which voucher code they tried to use.")
        return Outcome(intent=turn.intent, workflow="voucher", kind="info", template="voucher_not_found",
                       vars={"code": res.data.get("code", code)}, facts=[f"Voucher {code} does not exist"],
                       guidance="Say the voucher code does not exist and ask them to check the spelling.")
    if res.status == "denied":
        args.pop("order_id", None)
        res = await turn.call("check_voucher", args)
    if not res.ok:
        return tool_failure_outcome(turn, "check_voucher")
    data = res.data
    retrieval = await turn.retrieve(
        f"syarat ketentuan voucher {data['code']} " + (data.get("failed_condition") or "").lower().replace("_", " "),
        ["voucher"])
    facts = [f"Voucher {data['code']} ({data['voucher']['title']}): "
             + "; ".join(f"{c['condition']}={'pass' if c['passed'] else ('fail' if c['passed'] is False else 'unknown')}"
                         f" ({c['detail']})" for c in data["conditions"])]
    if data.get("last_attempt"):
        la = data["last_attempt"]
        facts.append(f"Last attempt {la['at']}: {la['status']} (cart {rupiah(la['cart_subtotal'])})")
    card = {"kind": "voucher", "code": data["code"], "title": data["voucher"]["title"], "valid": data["valid"],
            "failed_condition": data.get("failed_condition"), "conditions": data["conditions"]}
    if data["valid"]:
        return Outcome(intent=turn.intent, workflow="voucher", kind="info", template="voucher_valid",
                       vars={"code": data["code"]}, facts=facts, retrieval=retrieval, cards=[card],
                       suggested_actions=[handoff_action(lang)],
                       guidance="All checked conditions pass; suggest re-applying and offer a human if it still fails.")
    failed = data["failed_condition"]
    detail = next((c["detail"] for c in data["conditions"] if c["condition"] == failed), "")
    return Outcome(intent=turn.intent, workflow="voucher", kind="info", template="voucher_invalid",
                   vars={"code": data["code"], "condition_label": CONDITION_LABELS[lang].get(failed, failed),
                         "detail": detail}, facts=facts, retrieval=retrieval, cards=[card],
                   guidance=f"Explain precisely which voucher condition failed ({failed}) using the verified values, "
                            "cite the voucher terms if retrieved, and suggest what would make it work.")
