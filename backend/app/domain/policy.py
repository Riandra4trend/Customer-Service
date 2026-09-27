"""Deterministic policy engine. The LLM cannot override any decision made here.

Parameters come from the ACTIVE ``PolicyRuleSet`` per policy key (versioned, approved by staff);
built-in defaults apply only when no rule set exists. Every decision carries the policy version
so it can be audited and cited.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.domain.commerce import ACTIVE_REFUND_STATUSES, now_utc
from app.models import Order, PolicyRuleSet, Refund, Voucher

DEFAULT_RULES: dict[str, dict[str, Any]] = {
    "refund": {
        "claim_window_hours": {"WRONG_ITEM": 24, "MISSING_ITEM": 24, "DAMAGED_ITEM": 24, "QUALITY_ISSUE": 12,
                               "NOT_RECEIVED": 48},
        "auto_approve_max_amount": 50_000,
        "photo_required_above": 30_000,
        "high_value_order_threshold": 500_000,
        "max_refunds_per_order": 1,
        "not_received_include_fees": True,
        "severe_late_minutes": 60,
    },
    "cancellation": {
        "free_cancel_statuses": ["CREATED", "PAYMENT_CONFIRMED"],
        "merchant_accepted_grace_minutes": 5,
        "non_cancellable_statuses": ["PICKED_UP", "DELIVERING", "DELIVERED"],
    },
    "payment": {
        "duplicate_window_minutes": 15,
        "duplicate_auto_reverse_max": 500_000,
    },
}
DEFAULT_VERSIONS = {"refund": "default", "cancellation": "default", "payment": "default"}

ITEM_REASONS = ("WRONG_ITEM", "MISSING_ITEM", "DAMAGED_ITEM", "QUALITY_ISSUE")
REFUND_REASONS = (*ITEM_REASONS, "NOT_RECEIVED")


@dataclass
class RuleSet:
    key: str
    version: str
    rules: dict[str, Any]
    document_slug: str | None = None

    @property
    def label(self) -> str:
        return f"{self.key}-policy v{self.version}"


async def load_rules(db: AsyncSession, key: str) -> RuleSet:
    row = (await db.execute(
        select(PolicyRuleSet).where(PolicyRuleSet.policy_key == key, PolicyRuleSet.status == "ACTIVE",
                                    PolicyRuleSet.effective_from <= now_utc())
        .order_by(PolicyRuleSet.effective_from.desc()).limit(1)
    )).scalar_one_or_none()
    if row is None:
        return RuleSet(key, DEFAULT_VERSIONS[key], DEFAULT_RULES[key])
    merged = {**DEFAULT_RULES[key], **(row.rules or {})}
    return RuleSet(key, row.version_label, merged, row.linked_document_slug)


# ------------------------------------------------------------------------------------------------
# Refund eligibility
# ------------------------------------------------------------------------------------------------
@dataclass
class RefundDecision:
    eligible: bool
    reason_code: str
    decision_code: str
    max_amount: int = 0
    requires_human: bool = False
    requires_evidence: bool = False
    auto_approve_limit: int = 0
    refund_items: list[dict[str, Any]] = field(default_factory=list)
    policy_version: str = ""
    policy_document: str | None = None
    existing_refund: dict[str, Any] | None = None
    facts: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def match_items(order: Order, item_names: list[str] | None) -> list[dict[str, Any]]:
    """Resolve item mentions ("ayam", "es teh") to order lines by token overlap."""
    from app.rag.text import tokenize

    if not item_names:
        return []
    matched: list[dict[str, Any]] = []
    for mention in item_names:
        mtoks = set(tokenize(mention)) or {mention.lower()}
        best, best_score = None, 0.0
        for it in order.items:
            itoks = set(tokenize(it.name))
            score = len(mtoks & itoks) / max(len(mtoks), 1)
            if mention.lower() in it.name.lower():
                score = max(score, 0.9)
            if score > best_score:
                best, best_score = it, score
        if best is not None and best_score >= 0.5 and all(m["item_id"] != best.id for m in matched):
            matched.append({"item_id": best.id, "name": best.name, "quantity": best.quantity,
                            "amount": best.unit_price * best.quantity})
    return matched


async def check_refund_eligibility(
    db: AsyncSession, order: Order, reason_code: str, *, item_names: list[str] | None = None,
    has_photo: bool = False, now: datetime | None = None,
) -> RefundDecision:
    rs = await load_rules(db, "refund")
    r = rs.rules
    now = now or now_utc()
    ai_limit = min(int(r["auto_approve_max_amount"]), get_settings().ai_auto_refund_limit)
    base = dict(reason_code=reason_code, policy_version=rs.label, policy_document=rs.document_slug,
                auto_approve_limit=ai_limit)
    facts: dict[str, Any] = {"order_status": order.status, "order_total": order.total}

    if reason_code not in REFUND_REASONS:
        return RefundDecision(eligible=False, decision_code="UNSUPPORTED_REASON", facts=facts, **base)
    if order.status == "CANCELLED":
        return RefundDecision(eligible=False, decision_code="ORDER_CANCELLED", facts=facts, **base)

    refunds = list((await db.execute(select(Refund).where(
        Refund.order_id == order.id, Refund.status.in_(ACTIVE_REFUND_STATUSES)))).scalars().all())
    already = sum(x.amount for x in refunds)
    if len(refunds) >= int(r["max_refunds_per_order"]):
        ex = refunds[-1]
        return RefundDecision(eligible=False, decision_code="ALREADY_REFUNDED", facts=facts, existing_refund={
            "refund_id": ex.id, "status": ex.status, "amount": ex.amount, "reason_code": ex.reason_code}, **base)

    if order.total >= int(r["high_value_order_threshold"]):
        facts["high_value"] = True

    if reason_code == "NOT_RECEIVED":
        if order.status != "DELIVERED":
            late_by = int((now - order.eta_at).total_seconds() // 60) if order.eta_at else 0
            facts["minutes_past_eta"] = max(0, late_by)
            if order.eta_at and late_by >= int(r["severe_late_minutes"]):
                return RefundDecision(eligible=True, decision_code="SEVERELY_LATE", requires_human=True,
                                      max_amount=order.total - already, facts=facts, **base)
            return RefundDecision(eligible=False, decision_code="ORDER_IN_PROGRESS", facts=facts, **base)
        window = timedelta(hours=int(r["claim_window_hours"]["NOT_RECEIVED"]))
        if order.delivered_at and now - order.delivered_at > window:
            return RefundDecision(eligible=False, decision_code="OUTSIDE_CLAIM_WINDOW", facts=facts, **base)
        amount = (order.total if r.get("not_received_include_fees", True) else order.subtotal - order.discount)
        amount -= already
        return RefundDecision(
            eligible=True, decision_code="ELIGIBLE", max_amount=max(0, amount),
            requires_human=amount > ai_limit or bool(facts.get("high_value")), facts=facts, **base,
        )

    # item-level problems
    if order.status != "DELIVERED":
        return RefundDecision(eligible=False, decision_code="ORDER_NOT_DELIVERED", facts=facts, **base)
    window = timedelta(hours=int(r["claim_window_hours"].get(reason_code, 24)))
    if order.delivered_at and now - order.delivered_at > window:
        return RefundDecision(eligible=False, decision_code="OUTSIDE_CLAIM_WINDOW", facts=facts, **base)
    items = match_items(order, item_names)
    if not items:
        if len(order.items) == 1:
            it = order.items[0]
            items = [{"item_id": it.id, "name": it.name, "quantity": it.quantity,
                      "amount": it.unit_price * it.quantity}]
        else:
            return RefundDecision(eligible=True, decision_code="NEEDS_ITEM_SELECTION", facts=facts, **base)
    amount = min(sum(i["amount"] for i in items), order.total - already)
    requires_evidence = amount > int(r["photo_required_above"]) and not has_photo
    return RefundDecision(
        eligible=True, decision_code="EVIDENCE_REQUIRED" if requires_evidence else "ELIGIBLE",
        max_amount=amount, refund_items=items, requires_evidence=requires_evidence,
        requires_human=amount > ai_limit or bool(facts.get("high_value")), facts=facts, **base,
    )


# ------------------------------------------------------------------------------------------------
# Cancellation
# ------------------------------------------------------------------------------------------------
@dataclass
class CancellationDecision:
    allowed: bool
    decision_code: str
    refund_amount: int
    policy_version: str
    requires_human_if_insisted: bool = False

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


async def check_cancellation(db: AsyncSession, order: Order, now: datetime | None = None) -> CancellationDecision:
    rs = await load_rules(db, "cancellation")
    r = rs.rules
    now = now or now_utc()
    if order.status == "CANCELLED":
        return CancellationDecision(False, "ALREADY_CANCELLED", 0, rs.label)
    if order.status in r["non_cancellable_statuses"]:
        return CancellationDecision(False, f"NOT_CANCELLABLE_{order.status}", 0, rs.label)
    refund = order.total if order.payment_method != "COD" else 0
    if order.status in r["free_cancel_statuses"]:
        return CancellationDecision(True, "FREE_CANCELLATION", refund, rs.label)
    if order.status == "MERCHANT_ACCEPTED":
        accepted = next((e.occurred_at for e in reversed(order.events) if e.event_type == "MERCHANT_ACCEPTED"), None)
        grace = timedelta(minutes=int(r["merchant_accepted_grace_minutes"]))
        if accepted is None or now - accepted <= grace:
            return CancellationDecision(True, "WITHIN_GRACE_PERIOD", refund, rs.label)
    # merchant is preparing / courier assigned: self-service cancellation closed, humans may review
    return CancellationDecision(False, "MERCHANT_PREPARING", 0, rs.label, requires_human_if_insisted=True)


# ------------------------------------------------------------------------------------------------
# Vouchers
# ------------------------------------------------------------------------------------------------
@dataclass
class VoucherCheck:
    code: str
    valid: bool
    failed_condition: str | None
    conditions: list[dict[str, Any]]
    voucher: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def evaluate_voucher(voucher: Voucher, *, subtotal: int | None, merchant_id: str | None,
                     payment_method: str | None, customer_prior_orders: int, customer_uses: int,
                     now: datetime | None = None) -> VoucherCheck:
    now = now or now_utc()
    conds: list[dict[str, Any]] = []

    def add(name: str, ok: bool | None, detail: str) -> None:
        conds.append({"condition": name, "passed": ok, "detail": detail})

    add("ACTIVE", voucher.active, "Voucher is active" if voucher.active else "Voucher has been deactivated")
    add("NOT_STARTED", now >= voucher.valid_from, f"Valid from {voucher.valid_from:%d %b %Y %H:%M} UTC")
    add("EXPIRED", now <= voucher.valid_until, f"Valid until {voucher.valid_until:%d %b %Y %H:%M} UTC")
    if subtotal is None:
        add("MIN_SPEND", None, f"Minimum spend Rp{voucher.min_spend:,}".replace(",", "."))
    else:
        add("MIN_SPEND", subtotal >= voucher.min_spend,
            f"Minimum spend Rp{voucher.min_spend:,}, cart Rp{subtotal:,}".replace(",", "."))
    if voucher.merchant_ids:
        add("MERCHANT", None if merchant_id is None else merchant_id in voucher.merchant_ids,
            "Only valid at participating merchants")
    if voucher.payment_methods:
        add("PAYMENT_METHOD", None if payment_method is None else payment_method in voucher.payment_methods,
            f"Only for payment via {', '.join(voucher.payment_methods)}")
    if voucher.new_user_only:
        add("NEW_USER_ONLY", customer_prior_orders == 0, "Only for a customer's first order")
    add("USAGE_LIMIT", customer_uses < voucher.usage_limit_per_user,
        f"Limit {voucher.usage_limit_per_user} use(s) per customer")
    if voucher.total_quota is not None:
        add("QUOTA", voucher.used_count < voucher.total_quota, "Promotion quota")
    failed = next((c["condition"] for c in conds if c["passed"] is False), None)
    return VoucherCheck(
        code=voucher.code, valid=failed is None, failed_condition=failed, conditions=conds,
        voucher={"code": voucher.code, "title": voucher.title, "min_spend": voucher.min_spend,
                 "valid_until": voucher.valid_until.isoformat(), "discount_type": voucher.discount_type,
                 "discount_value": voucher.discount_value, "max_discount": voucher.max_discount},
    )
