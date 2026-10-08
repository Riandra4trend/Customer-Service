"""Deterministic policy engine. The LLM cannot override any decision made here.

Parameters come from the ACTIVE ``PolicyRuleSet`` per policy key (versioned, approved by staff); built-in
defaults apply when no rule set exists and fill any key a rule set does not set. Every decision carries
the policy version so it can be audited and cited.

Two verticals, two rule books: marketplace orders (MARKET) use the ``refund`` / ``cancellation`` rule sets, food
orders (FOOD) use ``refund_food`` / ``cancellation_food``; ``payment`` is shared. The engine picks the key from
``order.vertical`` (``rules_key``) and applies the vertical's semantics: a late parcel is ``LATE_SHIPMENT`` after
48 hours, a late meal ``SEVERELY_LATE`` after 45 minutes; a seller packing a parcel (``SELLER_PROCESSING``) and a
restaurant cooking a meal (``RESTAURANT_PREPARING``) close self-service cancellation after their grace period.

The ``decide_*`` / ``evaluate_*`` / ``claim_state`` functions are pure: they take already-loaded rules and
rows, so list endpoints can evaluate many orders with one rules lookup (pass the order's own ``RuleSet``, or a
``RuleBook`` that holds every rule set and picks per order). The ``check_*`` coroutines load what they need and
are what tools call.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.domain.commerce import (
    ACTIVE_REFUND_STATUSES,
    DISPUTE_REASONS,
    WHOLE_ORDER_CLAIM_REASONS,
    claimed_quantities_from,
    get_refunds_for_order,
    now_utc,
    order_vertical,
    rupiah,
)
from app.models import Order, OrderEventType, OrderStatus, PolicyRuleSet, Refund, Vertical, Voucher

ITEM_REASONS = ("WRONG_ITEM", "MISSING_ITEM", "DAMAGED_ITEM", "NOT_AS_DESCRIBED")
REFUND_REASONS = (*ITEM_REASONS, "NOT_RECEIVED")
REASON_ALIASES = {"QUALITY_ISSUE": "NOT_AS_DESCRIBED"}  # renamed reason; old callers keep working

DEFAULT_RULES: dict[str, dict[str, Any]] = {
    "refund": {
        "claim_window_hours": {"WRONG_ITEM": 168, "MISSING_ITEM": 168, "DAMAGED_ITEM": 168, "NOT_AS_DESCRIBED": 168,
                               "NOT_RECEIVED": 72},
        "auto_approve_max_amount": 150_000,  # the AI limit is min(this, settings.ai_auto_refund_limit)
        "photo_required_above": 50_000,
        "high_value_order_threshold": 2_000_000,
        "max_claims_per_order": 3,
        "not_received_include_fees": True,
        "late_shipment_hours": 48,  # SHIPPED and this long past the ETA = lost-package investigation
    },
    "cancellation": {
        "free_cancel_statuses": [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAID],
        "processing_grace_minutes": 60,  # after SELLER_PROCESSING
        "non_cancellable_statuses": [OrderStatus.SHIPPED, OrderStatus.DELIVERED, OrderStatus.COMPLETED],
    },
    "payment": {
        "duplicate_window_minutes": 15,
        "duplicate_auto_reverse_max": 2_000_000,
        "duplicate_lookback_days": 30,  # how far back to look for a duplicate when no order is named
        "va_expiry_hours": 24,
    },
    "refund_food": {
        # wrong / missing / spilled within 24 h, quality (stale, cold, undercooked) within 12 h
        "claim_window_hours": {"WRONG_ITEM": 24, "MISSING_ITEM": 24, "DAMAGED_ITEM": 24, "NOT_AS_DESCRIBED": 12,
                               "NOT_RECEIVED": 24},
        "auto_approve_max_amount": 75_000,
        "photo_required_above": 30_000,
        "high_value_order_threshold": 500_000,  # e.g. catering orders: always a human
        "max_claims_per_order": 2,
        "not_received_include_fees": True,
        "severe_late_minutes": 45,  # PROCESSING/SHIPPED this long past the ETA = severely late: human
    },
    "cancellation_food": {
        "free_cancel_statuses": [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAID],
        "processing_grace_minutes": 5,  # after RESTAURANT_ACCEPTED; later the kitchen is cooking
        "non_cancellable_statuses": [OrderStatus.SHIPPED, OrderStatus.DELIVERED, OrderStatus.COMPLETED],
    },
}
DEFAULT_VERSIONS = {"refund": "default", "cancellation": "default", "payment": "default", "refund_food": "default",
                    "cancellation_food": "default"}

# Rule-set key per policy and vertical (payment rules are shared).
RULE_KEYS: dict[str, dict[str, str]] = {
    "refund": {Vertical.MARKET: "refund", Vertical.FOOD: "refund_food"},
    "cancellation": {Vertical.MARKET: "cancellation", Vertical.FOOD: "cancellation_food"},
    "payment": {Vertical.MARKET: "payment", Vertical.FOOD: "payment"},
}
# ``RuleSet.label`` prefix per key ("refund-policy v3.1", "food-refund-policy v2.0").
_LABEL_PREFIXES = {"refund_food": "food-refund-policy", "cancellation_food": "food-cancellation-policy"}


def rules_key(policy: str, vertical: str | None) -> str:
    """The rule-set key of a policy (refund | cancellation | payment) for a vertical (None = MARKET)."""
    keys = RULE_KEYS.get(policy)
    if keys is None:
        return policy
    return keys.get((vertical or Vertical.MARKET).upper(), policy)


def key_vertical(key: str) -> str:
    """The vertical a rule-set key belongs to (``payment`` and unknown keys count as MARKET)."""
    return Vertical.FOOD if key.endswith("_food") else Vertical.MARKET


def policy_label(key: str, version: str) -> str:
    """Audit label of a rule-set version, e.g. "refund-policy v3.1" or "food-refund-policy v2.0"."""
    return f"{_LABEL_PREFIXES.get(key, f'{key}-policy')} v{version}"


class RefundCode:
    """``RefundDecision.decision_code`` values."""

    ELIGIBLE = "ELIGIBLE"  # claim can go ahead (check requires_human)
    EVIDENCE_REQUIRED = "EVIDENCE_REQUIRED"  # eligible, but a photo/video of the item is needed first
    NEEDS_ITEM_SELECTION = "NEEDS_ITEM_SELECTION"  # multi-line order and no line identified
    LATE_SHIPMENT = "LATE_SHIPMENT"  # market: SHIPPED, late_shipment_hours past the ETA: human + courier investigation
    IN_TRANSIT = "IN_TRANSIT"  # market: SHIPPED, not late enough: not claimable yet, show tracking
    SEVERELY_LATE = "SEVERELY_LATE"  # food: PROCESSING/SHIPPED severe_late_minutes past the ETA: human (delivery)
    ORDER_IN_PROGRESS = "ORDER_IN_PROGRESS"  # food: being prepared / on the way, not late enough: show live status
    ORDER_NOT_SHIPPED = "ORDER_NOT_SHIPPED"  # market: AWAITING_PAYMENT / PAID / PROCESSING; food: not yet accepted
    ORDER_COMPLETED = "ORDER_COMPLETED"  # buyer confirmed or auto-completed: no new complaints
    ORDER_CANCELLED = "ORDER_CANCELLED"
    OUTSIDE_CLAIM_WINDOW = "OUTSIDE_CLAIM_WINDOW"  # DELIVERED but the reason's window has passed
    ALREADY_REFUNDED = "ALREADY_REFUNDED"  # the whole order is already claimed/refunded
    CLAIM_LIMIT_REACHED = "CLAIM_LIMIT_REACHED"  # max_claims_per_order active claims exist
    ITEM_ALREADY_CLAIMED = "ITEM_ALREADY_CLAIMED"  # a requested line has nothing left to claim
    INVALID_QUANTITY = "INVALID_QUANTITY"  # a requested quantity is < 1 or above what is left to claim
    ITEM_NOT_FOUND = "ITEM_NOT_FOUND"  # an item id that is not on this order
    UNSUPPORTED_REASON = "UNSUPPORTED_REASON"


class CancelCode:
    """``CancellationDecision.decision_code`` values (plus ``NOT_CANCELLABLE_<STATUS>``)."""

    FREE_CANCELLATION = "FREE_CANCELLATION"  # AWAITING_PAYMENT / PAID: free, full refund of what was paid online
    WITHIN_GRACE_PERIOD = "WITHIN_GRACE_PERIOD"  # PROCESSING inside the grace period: free, full refund
    SELLER_PROCESSING = "SELLER_PROCESSING"  # market: packing for longer than the grace period (human may ask)
    RESTAURANT_PREPARING = "RESTAURANT_PREPARING"  # food: cooking for longer than the grace period (human may ask)
    ALREADY_CANCELLED = "ALREADY_CANCELLED"
    NOT_CANCELLABLE_PREFIX = "NOT_CANCELLABLE_"  # + SHIPPED | DELIVERED | COMPLETED


@dataclass
class RuleSet:
    key: str
    version: str
    rules: dict[str, Any]
    document_slug: str | None = None

    @property
    def label(self) -> str:
        return policy_label(self.key, self.version)

    @property
    def vertical(self) -> str:
        return key_vertical(self.key)


def _rule_set(key: str, row: PolicyRuleSet | None) -> RuleSet:
    if row is None:
        return RuleSet(key, DEFAULT_VERSIONS[key], DEFAULT_RULES[key])
    merged = {**DEFAULT_RULES[key], **(row.rules or {})}
    return RuleSet(key, row.version_label, merged, row.linked_document_slug)


async def load_rules(db: AsyncSession, key: str) -> RuleSet:
    """The active rule set of one key (refund | cancellation | payment | refund_food | cancellation_food)."""
    row = (await db.execute(
        select(PolicyRuleSet).where(PolicyRuleSet.policy_key == key, PolicyRuleSet.status == "ACTIVE",
                                    PolicyRuleSet.effective_from <= now_utc())
        .order_by(PolicyRuleSet.effective_from.desc()).limit(1)
    )).scalar_one_or_none()
    return _rule_set(key, row)


async def load_rules_for(db: AsyncSession, policy: str, vertical: str | None) -> RuleSet:
    """The active rule set of a policy (refund | cancellation | payment) for a vertical."""
    return await load_rules(db, rules_key(policy, vertical))


@dataclass
class RuleBook:
    """Every active rule set, loaded with one query; picks the right one per order (mixed-vertical lists)."""

    sets: dict[str, RuleSet] = field(default_factory=dict)

    def get(self, key: str) -> RuleSet:
        return self.sets.get(key) or _rule_set(key, None)

    def for_vertical(self, policy: str, vertical: str | None) -> RuleSet:
        return self.get(rules_key(policy, vertical))

    def for_order(self, policy: str, order: Order) -> RuleSet:
        return self.for_vertical(policy, order_vertical(order))

    def refund(self, order: Order) -> RuleSet:
        return self.for_order("refund", order)

    def cancellation(self, order: Order) -> RuleSet:
        return self.for_order("cancellation", order)

    @property
    def payment(self) -> RuleSet:
        return self.get("payment")


async def load_rulebook(db: AsyncSession) -> RuleBook:
    """All active rule sets (latest effective version per key; defaults for keys without one)."""
    rows = (await db.execute(
        select(PolicyRuleSet).where(PolicyRuleSet.status == "ACTIVE", PolicyRuleSet.effective_from <= now_utc())
        .order_by(PolicyRuleSet.effective_from.desc())
    )).scalars().all()
    chosen: dict[str, PolicyRuleSet] = {}
    for row in rows:
        chosen.setdefault(row.policy_key, row)
    return RuleBook({key: _rule_set(key, chosen.get(key)) for key in DEFAULT_RULES})


RulesLike = dict[str, Any] | RuleSet | RuleBook


def _resolve(rules: RulesLike, policy: str, order: Order) -> RuleSet:
    """A ``RuleSet`` for this order: a RuleBook picks by vertical; a plain dict fills missing keys from the
    defaults of the order's vertical (so a partial override never breaks the engine)."""
    if isinstance(rules, RuleBook):
        return rules.for_order(policy, order)
    if isinstance(rules, RuleSet):
        return rules
    key = rules_key(policy, order_vertical(order))
    return RuleSet(key, DEFAULT_VERSIONS[key], {**DEFAULT_RULES[key], **rules})


def ai_auto_refund_limit(rules: dict[str, Any]) -> int:
    """What the AI may refund on its own: the policy amount, never above the deployment setting."""
    return min(int(rules["auto_approve_max_amount"]), get_settings().ai_auto_refund_limit)


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def _days(hours: int) -> int | float:
    return hours // 24 if hours % 24 == 0 else round(hours / 24, 1)


def _active_claims(refunds: Sequence[Refund]) -> list[Refund]:
    return sorted((r for r in refunds if r.status in ACTIVE_REFUND_STATUSES and r.reason_code in DISPUTE_REASONS),
                  key=lambda r: r.created_at)


def _window_hours(rules: dict[str, Any], reason: str) -> int:
    defaults = DEFAULT_RULES["refund"]["claim_window_hours"]
    return int(rules["claim_window_hours"].get(reason, defaults.get(reason, 168)))


# ------------------------------------------------------------------------------------------------
# Claim windows and per-line claimable quantities (also used by the customer shop API)
# ------------------------------------------------------------------------------------------------
def complaint_deadline(order: Order, rules: dict[str, Any]) -> datetime | None:
    """End of the item-complaint window (the longest item reason); None unless the order is DELIVERED."""
    if order.status != OrderStatus.DELIVERED or order.delivered_at is None:
        return None
    return order.delivered_at + timedelta(hours=max(_window_hours(rules, r) for r in ITEM_REASONS))


def not_received_deadline(order: Order, rules: dict[str, Any]) -> datetime | None:
    """End of the "marked delivered but not received" window; None unless DELIVERED."""
    if order.status != OrderStatus.DELIVERED or order.delivered_at is None:
        return None
    return order.delivered_at + timedelta(hours=_window_hours(rules, "NOT_RECEIVED"))


def reason_deadlines(order: Order, rules: dict[str, Any]) -> dict[str, datetime]:
    """End of the window of every claim reason (DELIVERED orders only; food quality closes after 12 hours)."""
    if order.status != OrderStatus.DELIVERED or order.delivered_at is None:
        return {}
    return {r: order.delivered_at + timedelta(hours=_window_hours(rules, r)) for r in REFUND_REASONS}


@dataclass
class ClaimLine:
    item_id: str
    name: str
    variant: str | None
    unit_price: int
    purchased: int
    claimed: int

    @property
    def claimable(self) -> int:
        return max(0, self.purchased - self.claimed)

    def as_fact(self) -> dict[str, Any]:
        return {"item_id": self.item_id, "name": self.name, "variant": self.variant, "unit_price": self.unit_price,
                "purchased": self.purchased, "claimed": self.claimed, "claimable": self.claimable}


@dataclass
class ClaimState:
    """What the buyer can still claim on an order right now (drives the shop UI buttons)."""

    can_complain: bool
    complaint_deadline: datetime | None
    can_report_not_received: bool
    not_received_deadline: datetime | None
    claimed_amount: int  # active claim refunds (pending, approved or completed)
    claims_count: int
    fully_refunded: bool
    lines: dict[str, ClaimLine] = field(default_factory=dict)  # by item id, in order position
    reason_deadlines: dict[str, datetime] = field(default_factory=dict)  # per claim reason (DELIVERED only)
    open_reasons: list[str] = field(default_factory=list)  # reasons the buyer can choose right now

    def claimed_quantity(self, item_id: str) -> int:
        line = self.lines.get(item_id)
        return line.claimed if line else 0

    def claimable_quantity(self, item_id: str) -> int:
        line = self.lines.get(item_id)
        return line.claimable if line else 0


def _claim_lines(order: Order, claimed: dict[str, int]) -> dict[str, ClaimLine]:
    return {it.id: ClaimLine(item_id=it.id, name=it.name, variant=it.variant, unit_price=it.unit_price,
                             purchased=it.quantity, claimed=claimed.get(it.id, 0)) for it in order.items}


def _fully_refunded(order: Order, claims: Sequence[Refund]) -> bool:
    return bool(claims) and (sum(c.amount for c in claims) >= order.total
                             or any(c.reason_code in WHOLE_ORDER_CLAIM_REASONS for c in claims))


def claim_state(order: Order, refunds: Sequence[Refund], rules: RulesLike, now: datetime | None = None) -> ClaimState:
    """Pure: ``refunds`` are the order's refunds (any reason/status), ``rules`` the refund rules of the order's
    vertical (a ``RuleSet``, its ``rules`` dict, or a ``RuleBook``)."""
    r = _resolve(rules, "refund", order).rules
    now = now or now_utc()
    claims = _active_claims(refunds)
    lines = _claim_lines(order, claimed_quantities_from(order, claims))
    fully = _fully_refunded(order, claims)
    open_slot = len(claims) < int(r["max_claims_per_order"])
    c_deadline, nr_deadline = complaint_deadline(order, r), not_received_deadline(order, r)
    deadlines = reason_deadlines(order, r)
    any_line = any(line.claimable > 0 for line in lines.values())
    can_report_nr = bool(nr_deadline and now <= nr_deadline and not fully and open_slot)
    open_reasons: list[str] = []
    if deadlines and not fully and open_slot:
        open_reasons = [x for x in ITEM_REASONS if any_line and now <= deadlines[x]]
        if can_report_nr:
            open_reasons.append("NOT_RECEIVED")
    return ClaimState(
        can_complain=bool(c_deadline and now <= c_deadline and not fully and open_slot and any_line),
        complaint_deadline=c_deadline, can_report_not_received=can_report_nr, not_received_deadline=nr_deadline,
        claimed_amount=sum(c.amount for c in claims), claims_count=len(claims), fully_refunded=fully, lines=lines,
        reason_deadlines=deadlines, open_reasons=open_reasons,
    )


async def order_claim_state(db: AsyncSession, order: Order, now: datetime | None = None) -> ClaimState:
    rs = await load_rules_for(db, "refund", order_vertical(order))
    return claim_state(order, await get_refunds_for_order(db, order.id), rs, now)


def refund_policy_summary(rs: RuleSet) -> dict[str, Any]:
    """Customer-safe summary of a refund rule set (shop order detail); windows in days and hours."""
    r = rs.rules
    windows = {k: int(v) for k, v in r["claim_window_hours"].items()}
    complaint_hours = max(windows.get(x, 168) for x in ITEM_REASONS)
    nr_hours = windows.get("NOT_RECEIVED", 72)
    out: dict[str, Any] = {
        "version": rs.version, "label": rs.label, "document_slug": rs.document_slug, "vertical": rs.vertical,
        "complaint_window_days": _days(complaint_hours), "not_received_window_days": _days(nr_hours),
        "complaint_window_hours": complaint_hours, "not_received_window_hours": nr_hours,
        "claim_window_hours": windows,
        "photo_required_above": int(r["photo_required_above"]), "auto_approve_limit": ai_auto_refund_limit(r),
        "max_claims_per_order": int(r["max_claims_per_order"]),
        "high_value_order_threshold": int(r["high_value_order_threshold"]),
    }
    if "late_shipment_hours" in r:
        out["late_shipment_hours"] = int(r["late_shipment_hours"])
    if "severe_late_minutes" in r:
        out["severe_late_minutes"] = int(r["severe_late_minutes"])
    return out


# ------------------------------------------------------------------------------------------------
# Refund eligibility
# ------------------------------------------------------------------------------------------------
@dataclass
class RefundDecision:
    eligible: bool
    reason_code: str
    decision_code: str  # see RefundCode
    max_amount: int = 0  # what may be refunded for this claim (never more than total - already refunded)
    requires_human: bool = False
    requires_evidence: bool = False
    auto_approve_limit: int = 0
    # Claimed lines: [{item_id, name, variant, quantity, unit_price, amount}]; empty for whole-order claims
    refund_items: list[dict[str, Any]] = field(default_factory=list)
    policy_version: str = ""
    policy_document: str | None = None
    existing_refund: dict[str, Any] | None = None  # latest active claim (ALREADY_REFUNDED, ITEM_ALREADY_CLAIMED…)
    facts: dict[str, Any] = field(default_factory=dict)
    already_refunded: int = 0  # active claim refunds on this order before this claim
    claim_deadline: str | None = None  # ISO end of this reason's window (DELIVERED orders)
    photo_required_above: int = 0
    # why a human decides: high_value_order | above_ai_limit | late_shipment (market) | severe_late (food)
    review_reason: str | None = None
    vertical: str = Vertical.MARKET

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _item_tokens(text: str) -> set[str]:
    from app.rag.text import tokenize

    return {t for t in tokenize(text) if not (t.startswith("ord-") and t[4:].isdigit())}


def match_items(order: Order, item_names: list[str] | None) -> list[dict[str, Any]]:
    """Resolve free-text item mentions ("kaus kaki", "mouse hitam", "es teh") to order lines by token overlap.

    Returns one entry per matched line: {item_id, name, quantity (purchased), amount (whole line)}.
    """
    if not item_names:
        return []
    matched: list[dict[str, Any]] = []
    for mention in item_names:
        mtoks = _item_tokens(mention) or {mention.lower()}
        best, best_score = None, 0.0
        for it in order.items:
            itoks = _item_tokens(f"{it.name} {it.variant or ''}")
            score = len(mtoks & itoks) / max(len(mtoks), 1)
            if mention.strip() and mention.strip().lower() in it.name.lower():
                score = max(score, 0.9)
            if score > best_score:
                best, best_score = it, score
        if best is not None and best_score >= 0.5 and all(m["item_id"] != best.id for m in matched):
            matched.append({"item_id": best.id, "name": best.name, "quantity": best.quantity,
                            "amount": best.unit_price * best.quantity})
    return matched


def _as_quantity(value: Any) -> int | None:
    """None = not given (claim what is left on the line); anything unusable becomes 0 (invalid)."""
    if value is None:
        return None
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return 0


def _requested_lines(order: Order, items: list[dict[str, Any]] | None, item_names: list[str] | None,
                     ) -> tuple[dict[str, int | None], list[str], list[str]]:
    """(item_id -> requested quantity or None, unknown item ids, unmatched name mentions)."""
    by_id = {it.id: it for it in order.items}
    requested: dict[str, int | None] = {}
    unknown: list[str] = []
    unmatched: list[str] = []

    def add(item_id: str, qty: int | None) -> None:
        if qty is None:
            requested.setdefault(item_id, None)
        else:
            requested[item_id] = (requested.get(item_id) or 0) + qty

    for entry in items or []:
        if not isinstance(entry, dict):
            continue
        qty = _as_quantity(entry.get("quantity"))
        item_id = entry.get("item_id")
        if item_id:
            if item_id in by_id:
                add(item_id, qty)
            else:
                unknown.append(str(item_id)[:40])
            continue
        name = str(entry.get("name") or "").strip()
        if name:
            hit = match_items(order, [name])
            if hit:
                add(hit[0]["item_id"], qty)
            else:
                unmatched.append(name[:60])
    for mention in item_names or []:
        hit = match_items(order, [mention])
        if hit:
            add(hit[0]["item_id"], None)
        else:
            unmatched.append(str(mention)[:60])
    return requested, unknown, unmatched


def _refund_summary(r: Refund) -> dict[str, Any]:
    return {"refund_id": r.id, "status": r.status, "amount": r.amount, "reason_code": r.reason_code,
            "items": list(r.items or []), "created_at": _iso(r.created_at)}


def _claim_covering(claims: Sequence[Refund], item_ids: set[str]) -> Refund | None:
    """The newest active claim that covers one of these lines (whole-order claims cover every line)."""
    for c in reversed(claims):
        if c.reason_code in WHOLE_ORDER_CLAIM_REASONS or any(
                isinstance(i, dict) and i.get("item_id") in item_ids for i in c.items or []):
            return c
    return claims[-1] if claims else None


def decide_refund(
    order: Order, reason_code: str, refunds: Sequence[Refund], rs: RuleSet | RuleBook, *,
    items: list[dict[str, Any]] | None = None, item_names: list[str] | None = None, has_photo: bool = False,
    now: datetime | None = None,
) -> RefundDecision:
    """Pure refund decision. ``refunds`` are the order's refunds (any reason and status); ``rs`` is the refund
    rule set of the order's vertical (or a ``RuleBook``).

    ``items`` are structured claim lines [{item_id?, name?, quantity?}] (the complaint wizard sends ids and
    quantities); ``item_names`` are free-text mentions from chat. A line without a quantity claims what is
    left of it. Several item claims per order are allowed until a line, the order or
    ``max_claims_per_order`` is exhausted.
    """
    rs = _resolve(rs, "refund", order)
    r = rs.rules
    now = now or now_utc()
    vertical = order_vertical(order)
    reason = REASON_ALIASES.get(reason_code, reason_code)
    claims = _active_claims(refunds)
    already = sum(c.amount for c in claims)
    high_value = order.total >= int(r["high_value_order_threshold"])
    ai_limit = ai_auto_refund_limit(r)
    facts: dict[str, Any] = {"order_status": order.status, "order_total": order.total,
                             "already_refunded": already, "claims_count": len(claims), "vertical": vertical}
    if high_value:
        facts["high_value"] = True
    deadline = None
    if order.status == OrderStatus.DELIVERED and order.delivered_at and reason in REFUND_REASONS:
        deadline = order.delivered_at + timedelta(hours=_window_hours(r, reason))
        facts["delivered_at"] = _iso(order.delivered_at)
        facts["claim_deadline"] = _iso(deadline)
    base: dict[str, Any] = {"reason_code": reason, "policy_version": rs.label, "policy_document": rs.document_slug,
                            "auto_approve_limit": ai_limit, "already_refunded": already,
                            "claim_deadline": _iso(deadline), "photo_required_above": int(r["photo_required_above"]),
                            "facts": facts, "vertical": vertical}
    existing = _refund_summary(claims[-1]) if claims else None

    def refuse(code: str, **extra: Any) -> RefundDecision:
        return RefundDecision(eligible=False, decision_code=code, **base, **extra)

    if reason not in REFUND_REASONS:
        return refuse(RefundCode.UNSUPPORTED_REASON)
    if order.status == OrderStatus.CANCELLED:
        return refuse(RefundCode.ORDER_CANCELLED)
    if _fully_refunded(order, claims):
        return refuse(RefundCode.ALREADY_REFUNDED, existing_refund=existing)
    if order.status == OrderStatus.COMPLETED:
        facts["completed_at"] = _iso(order.completed_at)
        return refuse(RefundCode.ORDER_COMPLETED, existing_refund=existing)
    if vertical == Vertical.FOOD and order.status in (OrderStatus.PROCESSING, OrderStatus.SHIPPED):
        # the meal is being prepared or is on its way: nothing to claim yet unless it is severely late
        if order.eta_at:
            facts["eta_at"] = _iso(order.eta_at)
            if now > order.eta_at:
                facts["minutes_past_eta"] = int((now - order.eta_at).total_seconds() // 60)
        severe = int(r.get("severe_late_minutes", DEFAULT_RULES["refund_food"]["severe_late_minutes"]))
        if order.eta_at and now >= order.eta_at + timedelta(minutes=severe):
            return RefundDecision(eligible=True, decision_code=RefundCode.SEVERELY_LATE,
                                  max_amount=max(0, order.total - already), requires_human=True,
                                  review_reason="severe_late", **base)
        return refuse(RefundCode.ORDER_IN_PROGRESS)
    if vertical != Vertical.FOOD and order.status == OrderStatus.SHIPPED:
        if order.eta_at:
            facts["eta_at"] = _iso(order.eta_at)
            if now > order.eta_at:
                facts["hours_past_eta"] = int((now - order.eta_at).total_seconds() // 3600)
        late_hours = int(r.get("late_shipment_hours", DEFAULT_RULES["refund"]["late_shipment_hours"]))
        if order.eta_at and now >= order.eta_at + timedelta(hours=late_hours):
            return RefundDecision(eligible=True, decision_code=RefundCode.LATE_SHIPMENT,
                                  max_amount=max(0, order.total - already), requires_human=True,
                                  review_reason="late_shipment", **base)
        return refuse(RefundCode.IN_TRANSIT)
    if order.status != OrderStatus.DELIVERED:
        return refuse(RefundCode.ORDER_NOT_SHIPPED)
    if deadline and now > deadline:
        return refuse(RefundCode.OUTSIDE_CLAIM_WINDOW)
    if len(claims) >= int(r["max_claims_per_order"]):
        return refuse(RefundCode.CLAIM_LIMIT_REACHED, existing_refund=existing)

    if reason == "NOT_RECEIVED":
        goods = order.total if r.get("not_received_include_fees", True) else max(0, order.subtotal - order.discount)
        amount = max(0, goods - already)
        if amount <= 0:
            return refuse(RefundCode.ALREADY_REFUNDED, existing_refund=existing)
        review = "high_value_order" if high_value else ("above_ai_limit" if amount > ai_limit else None)
        return RefundDecision(eligible=True, decision_code=RefundCode.ELIGIBLE, max_amount=amount,
                              requires_human=review is not None, review_reason=review, **base)

    # item complaints
    lines = _claim_lines(order, claimed_quantities_from(order, claims))
    facts["claimable_items"] = [line.as_fact() for line in lines.values() if line.claimable > 0]
    requested, unknown, unmatched = _requested_lines(order, items, item_names)
    if unmatched:
        facts["unmatched_mentions"] = unmatched
    if unknown:
        facts["unknown_items"] = unknown
        return refuse(RefundCode.ITEM_NOT_FOUND)
    if not requested:
        if len(order.items) != 1:
            return RefundDecision(eligible=True, decision_code=RefundCode.NEEDS_ITEM_SELECTION, **base)
        requested = {order.items[0].id: None}

    chosen: list[tuple[ClaimLine, int]] = []
    already_claimed: list[ClaimLine] = []
    invalid: list[dict[str, Any]] = []
    for item_id, qty in requested.items():
        line = lines[item_id]
        if line.claimable <= 0:
            already_claimed.append(line)
            continue
        if qty is None:
            qty = line.claimable
            facts["quantity_assumed"] = True
        if qty < 1 or qty > line.claimable:
            invalid.append({"item_id": line.item_id, "name": line.name, "requested": qty,
                            "purchased": line.purchased, "claimable": line.claimable})
            continue
        chosen.append((line, qty))
    if already_claimed:
        facts["already_claimed_items"] = [line.name for line in already_claimed]
        covering = _claim_covering(claims, {line.item_id for line in already_claimed})
        return refuse(RefundCode.ITEM_ALREADY_CLAIMED,
                      existing_refund=_refund_summary(covering) if covering else None)
    if invalid:
        facts["invalid_items"] = invalid
        return refuse(RefundCode.INVALID_QUANTITY)

    refund_items = [{"item_id": line.item_id, "name": line.name, "variant": line.variant, "quantity": qty,
                     "unit_price": line.unit_price, "amount": line.unit_price * qty} for line, qty in chosen]
    amount = min(sum(i["amount"] for i in refund_items), order.total - already)
    requires_evidence = amount > int(r["photo_required_above"]) and not has_photo
    review = "high_value_order" if high_value else ("above_ai_limit" if amount > ai_limit else None)
    return RefundDecision(
        eligible=True, decision_code=RefundCode.EVIDENCE_REQUIRED if requires_evidence else RefundCode.ELIGIBLE,
        max_amount=amount, refund_items=refund_items, requires_evidence=requires_evidence,
        requires_human=review is not None, review_reason=review, **base,
    )


async def check_refund_eligibility(
    db: AsyncSession, order: Order, reason_code: str, *, items: list[dict[str, Any]] | None = None,
    item_names: list[str] | None = None, has_photo: bool = False, now: datetime | None = None,
) -> RefundDecision:
    """Refund decision with the active refund rules of the order's vertical."""
    rs = await load_rules_for(db, "refund", order_vertical(order))
    return decide_refund(order, reason_code, await get_refunds_for_order(db, order.id), rs, items=items,
                         item_names=item_names, has_photo=has_photo, now=now)


# ------------------------------------------------------------------------------------------------
# Cancellation
# ------------------------------------------------------------------------------------------------
@dataclass
class CancellationDecision:
    allowed: bool
    # FREE_CANCELLATION | WITHIN_GRACE_PERIOD | SELLER_PROCESSING (market) | RESTAURANT_PREPARING (food)
    # | NOT_CANCELLABLE_<STATUS> | ALREADY_CANCELLED  (see CancelCode)
    decision_code: str
    refund_amount: int
    policy_version: str
    requires_human_if_insisted: bool = False
    refund_method: str | None = None  # ORIGINAL_PAYMENT when money goes back; None when nothing was paid online
    grace_ends_at: str | None = None  # PROCESSING orders: end of the self-service cancellation window
    vertical: str = Vertical.MARKET

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _processing_started_at(order: Order) -> datetime | None:
    """When the seller started packing (market) / the restaurant accepted the order (food)."""
    started = (OrderEventType.RESTAURANT_ACCEPTED if order_vertical(order) == Vertical.FOOD
               else OrderEventType.SELLER_PROCESSING)
    return next((e.occurred_at for e in reversed(order.events) if e.event_type == started), None)


def evaluate_cancellation(order: Order, rs: RuleSet | RuleBook, now: datetime | None = None) -> CancellationDecision:
    """Pure cancellation decision for the order's current status (``rs``: the vertical's cancellation rules)."""
    rs = _resolve(rs, "cancellation", order)
    r = rs.rules
    now = now or now_utc()
    status = order.status
    vertical = order_vertical(order)

    def decide(allowed: bool, code: str, refund: int = 0, **extra: Any) -> CancellationDecision:
        return CancellationDecision(allowed, code, refund, rs.label, vertical=vertical, **extra)

    if status == OrderStatus.CANCELLED:
        return decide(False, CancelCode.ALREADY_CANCELLED)
    if status in r["non_cancellable_statuses"]:
        return decide(False, f"{CancelCode.NOT_CANCELLABLE_PREFIX}{status}")
    paid_online = order.payment_method != "COD" and status != OrderStatus.AWAITING_PAYMENT
    refund = order.total if paid_online else 0
    method = "ORIGINAL_PAYMENT" if paid_online else None
    if status in r["free_cancel_statuses"]:
        return decide(True, CancelCode.FREE_CANCELLATION, refund, refund_method=method)
    if status == OrderStatus.PROCESSING:
        started = _processing_started_at(order)
        grace_end = started + timedelta(minutes=int(r["processing_grace_minutes"])) if started else None
        if grace_end is None or now <= grace_end:
            return decide(True, CancelCode.WITHIN_GRACE_PERIOD, refund, refund_method=method,
                          grace_ends_at=_iso(grace_end))
        # the seller is packing / the kitchen is cooking: self-service cancellation is closed, a human may ask
        code = CancelCode.RESTAURANT_PREPARING if vertical == Vertical.FOOD else CancelCode.SELLER_PROCESSING
        return decide(False, code, requires_human_if_insisted=True, grace_ends_at=_iso(grace_end))
    return decide(False, f"{CancelCode.NOT_CANCELLABLE_PREFIX}{status}")


async def check_cancellation(db: AsyncSession, order: Order, now: datetime | None = None) -> CancellationDecision:
    """Cancellation decision with the active cancellation rules of the order's vertical."""
    return evaluate_cancellation(order, await load_rules_for(db, "cancellation", order_vertical(order)), now)


def can_self_cancel(order: Order, rs: RuleSet | RuleBook, now: datetime | None = None) -> bool:
    """Whether the buyer may cancel right now without a human (shop UI ``can_cancel``)."""
    return evaluate_cancellation(order, rs, now).allowed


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


_MONTHS_ID = ("Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des")
_METHOD_NAMES = {
    "id": {"EWALLET": "dompet digital", "CARD": "kartu kredit/debit", "BANK_TRANSFER": "transfer bank/Virtual Account",
           "COD": "bayar di tempat (COD)"},
    "en": {"EWALLET": "e-wallet", "CARD": "card", "BANK_TRANSFER": "bank transfer/virtual account",
           "COD": "cash on delivery"},
}
_VERTICAL_NAMES = {"id": {Vertical.MARKET: "Belanja", Vertical.FOOD: "Makanan"},
                   "en": {Vertical.MARKET: "Shopping", Vertical.FOOD: "Food"}}
_VOUCHER_TEXT = {
    "id": {"active": "Voucher aktif", "inactive": "Voucher sudah dinonaktifkan", "from": "Berlaku mulai {at}",
           "until": "Berlaku hingga {at}", "vertical": "Khusus pesanan {name}", "min": "Minimal belanja {min}",
           "min_cart": "Minimal belanja {min}, keranjang {cart}",
           "merchant": "Hanya berlaku di toko tertentu", "method": "Hanya untuk pembayaran via {methods}",
           "new_user": "Khusus pesanan pertama pengguna baru", "limit": "Maksimal {n} kali pemakaian per akun",
           "quota": "Kuota promo"},
    "en": {"active": "Voucher is active", "inactive": "Voucher has been deactivated", "from": "Valid from {at}",
           "until": "Valid until {at}", "vertical": "Only for {name} orders", "min": "Minimum spend {min}",
           "min_cart": "Minimum spend {min}, cart {cart}",
           "merchant": "Only valid at participating stores", "method": "Only for payment via {methods}",
           "new_user": "Only for a customer's first order", "limit": "Limit {n} use(s) per customer",
           "quota": "Promotion quota"},
}


def _when(dt: datetime, lang: str) -> str:
    if lang == "id":
        wib = dt + timedelta(hours=7)
        return f"{wib.day:02d} {_MONTHS_ID[wib.month - 1]} {wib.year} {wib:%H.%M} WIB"
    return f"{dt:%d %b %Y %H:%M} UTC"


def evaluate_voucher(voucher: Voucher, *, subtotal: int | None, merchant_id: str | None,
                     payment_method: str | None, customer_prior_orders: int, customer_uses: int,
                     now: datetime | None = None, lang: str = "en", vertical: str | None = None) -> VoucherCheck:
    """Check every voucher condition; ``lang`` (id|en) only changes the human-readable details.

    ``vertical`` is the vertical of the cart or order (MARKET | FOOD): a voucher bound to the other vertical
    fails the VERTICAL condition; None leaves that condition unknown (``passed`` None, never a failure).
    """
    now = now or now_utc()
    lang = "id" if lang == "id" else "en"
    t = _VOUCHER_TEXT[lang]
    methods = _METHOD_NAMES[lang]
    conds: list[dict[str, Any]] = []

    def add(name: str, ok: bool | None, detail: str) -> None:
        conds.append({"condition": name, "passed": ok, "detail": detail})

    add("ACTIVE", voucher.active, t["active"] if voucher.active else t["inactive"])
    add("NOT_STARTED", now >= voucher.valid_from, t["from"].format(at=_when(voucher.valid_from, lang)))
    add("EXPIRED", now <= voucher.valid_until, t["until"].format(at=_when(voucher.valid_until, lang)))
    voucher_vertical = getattr(voucher, "vertical", None)
    if voucher_vertical:
        add("VERTICAL", None if vertical is None else vertical.upper() == voucher_vertical,
            t["vertical"].format(name=_VERTICAL_NAMES[lang].get(voucher_vertical, voucher_vertical)))
    if subtotal is None:
        add("MIN_SPEND", None, t["min"].format(min=rupiah(voucher.min_spend)))
    else:
        add("MIN_SPEND", subtotal >= voucher.min_spend,
            t["min_cart"].format(min=rupiah(voucher.min_spend), cart=rupiah(subtotal)))
    if voucher.merchant_ids:
        add("MERCHANT", None if merchant_id is None else merchant_id in voucher.merchant_ids, t["merchant"])
    if voucher.payment_methods:
        add("PAYMENT_METHOD", None if payment_method is None else payment_method in voucher.payment_methods,
            t["method"].format(methods=", ".join(methods.get(m, m) for m in voucher.payment_methods)))
    if voucher.new_user_only:
        add("NEW_USER_ONLY", customer_prior_orders == 0, t["new_user"])
    add("USAGE_LIMIT", customer_uses < voucher.usage_limit_per_user, t["limit"].format(n=voucher.usage_limit_per_user))
    if voucher.total_quota is not None:
        add("QUOTA", voucher.used_count < voucher.total_quota, t["quota"])
    failed = next((c["condition"] for c in conds if c["passed"] is False), None)
    return VoucherCheck(
        code=voucher.code, valid=failed is None, failed_condition=failed, conditions=conds,
        voucher={"code": voucher.code, "title": voucher.title, "min_spend": voucher.min_spend,
                 "valid_until": voucher.valid_until.isoformat(), "discount_type": voucher.discount_type,
                 "discount_value": voucher.discount_value, "max_discount": voucher.max_discount,
                 "vertical": voucher_vertical},
    )
