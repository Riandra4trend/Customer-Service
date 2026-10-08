"""Customer shop views: "Pesanan Saya" (order list + detail), complaints ("Komplain") and the buyer profile.

Everything is read through ``app.domain.commerce`` and ``app.domain.policy`` and serialized here, never from the
agent tools. The shapes are customer-safe: no queue, priority, risk signals, escalation reasons or AI summaries,
no GPS distance or recipient-confirmation flags, and no courier/driver phone numbers. List views load what a
page needs in a fixed number of queries (batch getters), never one query per order.

Vertical-ready (SPEC v2): every order carries ``vertical`` (MARKET until the order model has the column), food
orders show a ``driver`` instead of a logistics ``courier``, and complaint/cancellation fields use the rule set
of the order's vertical when the policy engine has one (``refund_food`` / ``cancellation_food``). Also here: the
checkout views (quote with StoreCards, checkout result) and the lightweight ``order.updated`` realtime event
(topics ``customer:<customer_id>`` for the buyer's sockets and ``orders`` for staff).
"""

from __future__ import annotations

import inspect
import math
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.pii import mask_phone
from app.db.session import session_scope
from app.domain import checkout, commerce, policy, simulator
from app.domain.policy import RuleSet
from app.models import Case, Compensation, Courier, Customer, Merchant, Order, OrderStatus, Refund
from app.realtime.bus import bus
from app.realtime.outbox import emit
from app.services import catalog
from app.services.conversations import iso

VERTICALS = ("MARKET", "FOOD")
DEFAULT_VERTICAL = "MARKET"
VERTICAL_FILTERS = ("all", *VERTICALS)

# Refund reasons that are not a complaint (an automatic cancellation refund is not a claim; mirrors the
# domain's "Komplain" tab definition).
NON_CLAIM_REFUND_REASONS: tuple[str, ...] = tuple(getattr(commerce, "COMPLAINT_EXCLUDED_REFUND_REASONS",
                                                          ("CANCELLATION",)))
CLAIM_STATUSES = ("SUBMITTED", "IN_REVIEW", "APPROVED", "REFUNDED", "REJECTED", "CLOSED")
OPEN_CLAIM_STATUSES = frozenset({"SUBMITTED", "IN_REVIEW", "APPROVED"})

# Case intent → the claim reason shown to the buyer (other intents are passed through as they are).
_CASE_REASONS = {
    "ORDER_NOT_RECEIVED": "NOT_RECEIVED", "WRONG_ITEM": "WRONG_ITEM", "MISSING_ITEM": "MISSING_ITEM",
    "DAMAGED_ITEM": "DAMAGED_ITEM", "NOT_AS_DESCRIBED": "NOT_AS_DESCRIBED", "QUALITY_ISSUE": "NOT_AS_DESCRIBED",
    "DUPLICATE_PAYMENT": "DUPLICATE_CHARGE",
}
# Customer-safe keys of ``policy.refund_policy_summary`` (the high-value routing threshold stays internal).
_POLICY_KEYS = ("version", "label", "document_slug", "complaint_window_days", "not_received_window_days",
                "photo_required_above", "auto_approve_limit", "max_claims_per_order")
# Food orders show minutes to arrival while they are being prepared or delivered.
_LIVE_ETA_STATUSES = (OrderStatus.PAID, OrderStatus.PROCESSING, OrderStatus.SHIPPED)


# ------------------------------------------------------------------------------------------------
# Small helpers
# ------------------------------------------------------------------------------------------------
def order_vertical(order: Order) -> str:
    """MARKET or FOOD; orders written before verticals existed are MARKET."""
    return getattr(order, "vertical", None) or DEFAULT_VERTICAL


def merchant_vertical(merchant: Merchant | None) -> str:
    return (getattr(merchant, "vertical", None) if merchant is not None else None) or DEFAULT_VERTICAL


def first_name(name: str | None) -> str | None:
    return name.split()[0] if name and name.strip() else None


@lru_cache(maxsize=32)
def _accepts(fn: Callable[..., Any], param: str) -> bool:
    try:
        return param in inspect.signature(fn).parameters
    except (TypeError, ValueError):  # pragma: no cover - builtins without a signature
        return False


def supports_vertical_filter() -> bool:
    """True once the domain's order paging can filter by vertical (SPEC v2)."""
    return _accepts(commerce.page_orders, "vertical") and _accepts(commerce.count_orders_by_tab, "vertical")


def rule_key(base: str, vertical: str) -> str:
    """Rule-set key for a vertical: ``refund_food`` for FOOD once the policy engine defines it, else ``refund``."""
    key = f"{base}_{vertical.lower()}"
    return key if vertical != DEFAULT_VERTICAL and key in policy.DEFAULT_RULES else base


class ShopRules:
    """Refund and cancellation rule sets per vertical, loaded once per request."""

    def __init__(self) -> None:
        self._sets: dict[str, RuleSet] = {}

    async def load(self, db: AsyncSession, verticals: Iterable[str]) -> ShopRules:
        for v in set(verticals) | {DEFAULT_VERTICAL}:
            for base in ("refund", "cancellation"):
                key = rule_key(base, v)
                if key not in self._sets:
                    self._sets[key] = await policy.load_rules(db, key)
        return self

    def refund(self, vertical: str) -> RuleSet:
        return self._sets[rule_key("refund", vertical)]

    def cancellation(self, vertical: str) -> RuleSet:
        return self._sets[rule_key("cancellation", vertical)]


# ------------------------------------------------------------------------------------------------
# Claims (refund claims + support cases without a refund)
# ------------------------------------------------------------------------------------------------
def is_claim_refund(refund: Refund) -> bool:
    return refund.reason_code not in NON_CLAIM_REFUND_REASONS


def refund_claim_status(refund: Refund) -> str:
    return commerce.CLAIM_STATUS_BY_REFUND.get(refund.status, "IN_REVIEW")


def case_claim_status(case: Case) -> str:
    if case.status in ("RESOLVED", "CLOSED") and case.resolution_code == "CLAIM_REJECTED":
        return "REJECTED"
    return commerce.CLAIM_STATUS_BY_CASE.get(case.status, "IN_REVIEW")


def case_reason(case: Case) -> str | None:
    return _CASE_REASONS.get(case.intent or "", case.intent)


def _linked_case(refund: Refund, cases: Sequence[Case]) -> Case | None:
    """The case a refund belongs to: the one it was created in, else a case of the same conversation."""
    if refund.case_id:
        match = next((c for c in cases if c.id == refund.case_id), None)
        if match is not None:
            return match
    if refund.conversation_id:
        return next((c for c in cases if c.conversation_id == refund.conversation_id), None)
    return None


def order_claims(order_id: str, store_name: str | None, refunds: Sequence[Refund], cases: Sequence[Case], *,
                 vertical: str = DEFAULT_VERTICAL) -> list[dict[str, Any]]:
    """Customer-facing claims of one order, newest first.

    Every refund except the automatic cancellation refund is a claim (``kind: "refund"``). A case is listed on
    its own (``kind: "case"``) unless a refund claim of the order belongs to it, in which case the refund carries
    the case reference instead. Queue, priority, risk and AI summary never leave the server.
    """
    out: list[dict[str, Any]] = []
    linked: set[str] = set()
    for r in refunds:
        if not is_claim_refund(r):
            continue
        case = _linked_case(r, cases)
        if case is not None:
            linked.add(case.id)
        out.append({
            "claim_id": r.id, "kind": "refund", "order_id": order_id, "store_name": store_name,
            "vertical": vertical, "reason_code": r.reason_code, "status": refund_claim_status(r),
            "amount": r.amount, "method": r.method,
            "items": [{"name": i.get("name"), "quantity": i.get("quantity"), "amount": i.get("amount")}
                      for i in (r.items or []) if isinstance(i, dict)],
            "case_reference": case.reference if case else None,
            "conversation_id": r.conversation_id or (case.conversation_id if case else None),
            "created_at": iso(r.created_at), "updated_at": iso(r.processed_at or r.updated_at),
            "refunded_at": iso(r.processed_at) if r.status == "COMPLETED" else None,
        })
    for c in cases:
        if c.id in linked:
            continue
        out.append({
            "claim_id": c.id, "kind": "case", "order_id": order_id, "store_name": store_name,
            "vertical": vertical, "reason_code": case_reason(c), "status": case_claim_status(c),
            "amount": None, "method": None, "items": [], "case_reference": c.reference,
            "conversation_id": c.conversation_id, "created_at": iso(c.created_at),
            "updated_at": iso(c.resolved_at or c.updated_at), "refunded_at": None,
        })
    out.sort(key=lambda claim: claim["created_at"] or "", reverse=True)
    return out


def claim_summary(claims: Sequence[dict[str, Any]], refunds: Sequence[Refund]) -> dict[str, Any]:
    return {
        "has_claims": bool(claims),
        "open": any(c["status"] in OPEN_CLAIM_STATUSES for c in claims),
        "latest_status": claims[0]["status"] if claims else None,
        "refunded_amount": sum(r.amount for r in refunds if r.status == "COMPLETED" and is_claim_refund(r)),
    }


# ------------------------------------------------------------------------------------------------
# Order serializers
# ------------------------------------------------------------------------------------------------
@dataclass
class _Derived:
    """Per-order policy results shared by the list item and the detail view (computed once)."""

    claims: list[dict[str, Any]]
    state: policy.ClaimState
    cancel: policy.CancellationDecision


def store_view(merchant: Merchant | None, merchant_id: str) -> dict[str, Any]:
    if merchant is None:
        return {"id": merchant_id, "name": merchant_id, "badge": None, "city": None, "vertical": DEFAULT_VERTICAL,
                "cuisine": None}
    return {"id": merchant.id, "name": merchant.name, "badge": merchant.badge, "city": merchant.city,
            "vertical": merchant_vertical(merchant), "cuisine": getattr(merchant, "cuisine", None)}


def shipping_view(order: Order, courier: Courier | None) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """(courier, driver): a logistics company with its tracking number, or a food driver (never a phone)."""
    if courier is None:
        return None, None
    if (getattr(courier, "kind", None) or "LOGISTICS") == "DRIVER":
        return None, {"name": first_name(courier.name), "vehicle": getattr(courier, "vehicle", None),
                      "plate": getattr(courier, "plate", None)}
    return {"name": courier.name, "code": courier.code, "service": courier.service,
            "tracking_number": order.tracking_number}, None


def _item(i: Any) -> dict[str, Any]:
    return {"item_id": i.id, "name": i.name, "variant": i.variant, "quantity": i.quantity, "unit_price": i.unit_price,
            "category": i.category, "product_id": getattr(i, "product_id", None), "notes": i.notes}


def _order_view(order: Order, *, merchant: Merchant | None, courier: Courier | None, refunds: Sequence[Refund],
                cases: Sequence[Case], rules: ShopRules, now: datetime) -> tuple[dict[str, Any], _Derived]:
    vertical = order_vertical(order)
    store = store_view(merchant, order.merchant_id)
    derived = _Derived(
        claims=order_claims(order.id, store["name"], refunds, cases, vertical=vertical),
        state=policy.claim_state(order, refunds, rules.refund(vertical), now),
        cancel=policy.evaluate_cancellation(order, rules.cancellation(vertical), now),
    )
    courier_out, driver_out = shipping_view(order, courier)
    state = derived.state
    data = {
        "order_id": order.id, "status": order.status, "vertical": vertical, "simulated": bool(order.simulated),
        "placed_at": iso(order.placed_at),
        "store": store,
        "items": [_item(i) for i in order.items],
        "line_count": len(order.items), "item_count": sum(i.quantity for i in order.items),
        "total": order.total, "payment_method": order.payment_method,
        "courier": courier_out, "driver": driver_out,
        "eta_at": iso(order.eta_at), "shipped_at": iso(order.shipped_at), "delivered_at": iso(order.delivered_at),
        "completed_at": iso(order.completed_at), "cancelled_at": iso(order.cancelled_at),
        "payment_due_at": iso(order.payment_due_at),
        "claim": claim_summary(derived.claims, refunds),
        "refunded_amount": sum(r.amount for r in refunds if r.status == "COMPLETED"),
        "can_complain": state.can_complain, "complaint_deadline": iso(state.complaint_deadline),
        "can_report_not_received": state.can_report_not_received,
        "not_received_deadline": iso(state.not_received_deadline),
        "can_cancel": derived.cancel.allowed,
        "can_confirm": order.status == OrderStatus.DELIVERED,
        # SPEC v2: pay a virtual account in the app (simulated) / cancel an unpaid order directly
        "can_pay": can_pay(order, now),
        "can_cancel_direct": order.status == OrderStatus.AWAITING_PAYMENT,
        # demo control "Lanjutkan status" (POST /orders/{id}/advance) — only while DEMO_SIMULATION is on
        "can_advance": simulator.simulation_enabled() and simulator.can_advance(order),
        "eta_minutes_remaining": eta_minutes(order, now) if vertical == "FOOD" else None,
    }
    return data, derived


def can_pay(order: Order, now: datetime) -> bool:
    """An unpaid virtual-account order whose deadline has not passed."""
    return (order.status == OrderStatus.AWAITING_PAYMENT
            and (order.payment_due_at is None or now <= order.payment_due_at))


def order_list_item(order: Order, *, merchant: Merchant | None, courier: Courier | None,
                    refunds: Sequence[Refund], cases: Sequence[Case], rules: ShopRules,
                    now: datetime) -> dict[str, Any]:
    """OrderListItem (SPEC v1 §5 + SPEC v2 §6). ``refunds`` and ``cases`` are this order's rows."""
    return _order_view(order, merchant=merchant, courier=courier, refunds=refunds, cases=cases, rules=rules,
                       now=now)[0]


def order_detail_view(order: Order, *, merchant: Merchant | None, courier: Courier | None,
                      refunds: Sequence[Refund], cases: Sequence[Case], payments: Sequence[Any],
                      evidence: Any, rules: ShopRules, now: datetime) -> dict[str, Any]:
    """OrderDetail = OrderListItem + amounts, payment, claimable lines, timeline, proof, claims, case, policy."""
    vertical = order_vertical(order)
    data, derived = _order_view(order, merchant=merchant, courier=courier, refunds=refunds, cases=cases,
                                rules=rules, now=now)
    state, cancel = derived.state, derived.cancel
    pay = commerce.payment_overview(order, payments)
    summary = policy.refund_policy_summary(rules.refund(vertical))
    latest_case = cases[0] if cases else None  # newest first
    data["items"] = [
        _item(i) | {"sku": i.sku, "amount": i.unit_price * i.quantity,
                    "claimed_quantity": state.claimed_quantity(i.id),
                    "claimable_quantity": state.claimable_quantity(i.id)}
        for i in order.items
    ]
    data.update({
        "delivery_address": order.delivery_address,
        "notes": order.notes,
        "amounts": {"subtotal": order.subtotal, "shipping_fee": order.delivery_fee,
                    "shipping_discount": order.shipping_discount, "service_fee": order.service_fee,
                    "discount": order.discount, "total": order.total, "voucher_code": order.voucher_code},
        "payment": {"method": pay["method"], "status": pay["status"], "amount": pay["amount"],
                    "paid_at": iso(pay["paid_at"]), "va_number": pay["va_number"], "due_at": iso(pay["due_at"]),
                    "refunded_amount": pay["refunded_amount"]},
        "timeline": [{"at": iso(e.occurred_at), "event": e.event_type, "description": e.description}
                     for e in order.events],
        "delivery_proof": {"photo_available": bool(evidence.photo_available),
                           "recipient_name": evidence.recipient_name, "note": evidence.courier_note}
        if evidence is not None else None,
        "claims": derived.claims,
        "case": {"reference": latest_case.reference, "status": latest_case.status,
                 "claim_status": case_claim_status(latest_case), "conversation_id": latest_case.conversation_id}
        if latest_case is not None else None,
        "policy": {k: summary[k] for k in _POLICY_KEYS if k in summary} | {
            # per reason, e.g. food NOT_AS_DESCRIBED 12 h vs 24 h for the other reasons
            "claim_window_hours": dict(rules.refund(vertical).rules.get("claim_window_hours") or {})},
        "cancellation": {"allowed": cancel.allowed, "decision_code": cancel.decision_code,
                         "refund_amount": cancel.refund_amount, "grace_ends_at": cancel.grace_ends_at},
    })
    return data


def eta_minutes(order: Order, now: datetime) -> int | None:
    if order.eta_at is None or order.status not in _LIVE_ETA_STATUSES:
        return None
    return max(0, math.ceil((order.eta_at - now).total_seconds() / 60))


# ------------------------------------------------------------------------------------------------
# Loaders (fixed number of queries per call)
# ------------------------------------------------------------------------------------------------
async def order_list_items(db: AsyncSession, customer_id: str, orders: Sequence[Order],
                           now: datetime | None = None) -> list[dict[str, Any]]:
    """Serialize one page of orders with 4 batch queries + the rule sets."""
    if not orders:
        return []
    now = now or commerce.now_utc()
    ids = [o.id for o in orders]
    merchants = await commerce.get_merchants(db, (o.merchant_id for o in orders))
    couriers = await commerce.get_couriers(db, (o.courier_id for o in orders))
    refunds = await commerce.get_refunds_for_orders(db, ids)
    cases = await commerce.get_cases_for_orders(db, customer_id, ids)
    rules = await ShopRules().load(db, (order_vertical(o) for o in orders))
    return [order_list_item(o, merchant=merchants.get(o.merchant_id), courier=couriers.get(o.courier_id or ""),
                            refunds=refunds.get(o.id, []), cases=cases.get(o.id, []), rules=rules, now=now)
            for o in orders]


async def order_detail(db: AsyncSession, customer_id: str, order: Order,
                       now: datetime | None = None) -> dict[str, Any]:
    now = now or commerce.now_utc()
    merchant = await commerce.get_merchant(db, order.merchant_id)
    courier = await commerce.get_courier(db, order.courier_id)
    refunds = await commerce.get_refunds_for_order(db, order.id)
    cases = (await commerce.get_cases_for_orders(db, customer_id, [order.id])).get(order.id, [])
    payments = await commerce.get_payments_for_order(db, order.id)
    evidence = await commerce.get_delivery_evidence(db, order.id)
    rules = await ShopRules().load(db, [order_vertical(order)])
    return order_detail_view(order, merchant=merchant, courier=courier, refunds=refunds, cases=cases,
                             payments=payments, evidence=evidence, rules=rules, now=now)


async def list_claims(db: AsyncSession, customer_id: str, *, limit: int = 50) -> list[dict[str, Any]]:
    """All of the buyer's claims, newest first (4 queries)."""
    refunds = list((await db.execute(
        select(Refund).where(Refund.customer_id == customer_id, Refund.reason_code.not_in(NON_CLAIM_REFUND_REASONS))
        .order_by(Refund.created_at.desc()))).scalars())
    cases = list((await db.execute(
        select(Case).where(Case.customer_id == customer_id, Case.order_id.is_not(None))
        .order_by(Case.created_at.desc()))).scalars())
    order_ids = {r.order_id for r in refunds} | {c.order_id for c in cases if c.order_id}
    if not order_ids:
        return []
    orders = {o.id: o for o in (await db.execute(
        select(Order).where(Order.id.in_(sorted(order_ids)), Order.customer_id == customer_id))).scalars()}
    merchants = await commerce.get_merchants(db, (o.merchant_id for o in orders.values()))
    claims: list[dict[str, Any]] = []
    for oid, order in orders.items():
        merchant = merchants.get(order.merchant_id)
        claims.extend(order_claims(
            oid, merchant.name if merchant else order.merchant_id, [r for r in reversed(refunds) if r.order_id == oid],
            [c for c in cases if c.order_id == oid], vertical=order_vertical(order)))
    claims.sort(key=lambda c: c["created_at"] or "", reverse=True)
    return claims[:limit]


async def wallet_balance(db: AsyncSession, customer_id: str) -> int:
    """Saldo akun: completed WALLET_CREDIT refunds (COD orders) plus approved wallet compensations."""
    refunds = (await db.execute(select(func.coalesce(func.sum(Refund.amount), 0)).where(
        Refund.customer_id == customer_id, Refund.method == "WALLET_CREDIT",
        Refund.status == "COMPLETED"))).scalar_one()
    credits = (await db.execute(select(func.coalesce(func.sum(Compensation.amount), 0)).where(
        Compensation.customer_id == customer_id, Compensation.kind == "WALLET_CREDIT",
        Compensation.status.in_(("APPROVED", "COMPLETED"))))).scalar_one()
    return int(refunds) + int(credits)


async def profile(db: AsyncSession, customer: Customer) -> dict[str, Any]:
    counts = await commerce.count_orders_by_tab(db, customer.id)
    return {
        "customer_id": customer.id, "name": customer.name, "tier": customer.tier, "email": customer.email,
        "phone": mask_phone(customer.phone), "default_address": customer.default_address, "city": customer.city,
        "language": customer.language, "member_since": iso(customer.joined_at),
        "wallet_balance": await wallet_balance(db, customer.id),
        "order_counts": {"all": counts.get("all", 0),
                         "active": sum(counts.get(t, 0) for t in ("unpaid", "processing", "shipped")),
                         "delivered": counts.get("delivered", 0), "complaints": counts.get("complaints", 0)},
    }


# ------------------------------------------------------------------------------------------------
# Checkout views (SPEC v2 §6)
# ------------------------------------------------------------------------------------------------
async def quote_view(db: AsyncSession, q: checkout.Quote) -> dict[str, Any]:
    """The domain Quote with every group's ``merchant`` as a StoreCard, plus the delivery address used."""
    data = q.to_dict()
    cards = {c["id"]: c for c in await catalog.store_cards(db, [g.merchant for g in q.groups])}
    for group, out in zip(q.groups, data["groups"], strict=True):
        out["merchant"] = cards[group.merchant.id]
    data["address"] = q.address
    data["notes"] = q.notes
    return data


def checkout_view(result: checkout.CheckoutResult, client_request_id: str,
                  merchants: dict[str, Merchant]) -> dict[str, Any]:
    """``{orders: [{order_id, status, vertical, merchant_id, store_name, total, eta_at, payment: {method, status,
    va_number, due_at}}], created, client_request_id, total}``."""
    data = result.to_dict()
    by_id = {o.id: o for o in result.orders}
    for row in data["orders"]:
        order = by_id[row["order_id"]]
        merchant = merchants.get(order.merchant_id)
        row["store_name"] = merchant.name if merchant else order.merchant_id
        row["eta_at"] = iso(order.eta_at)
        row["payment_due_at"] = iso(order.payment_due_at)
    data["client_request_id"] = client_request_id
    data["total"] = sum(o.total for o in result.orders)
    return data


# ------------------------------------------------------------------------------------------------
# Realtime: "order.updated" (lightweight; the customer app polls order pages anyway)
# ------------------------------------------------------------------------------------------------
ORDERS_TOPIC = "orders"  # staff topic (permission order:read)


def customer_topic(customer_id: str) -> str:
    return f"customer:{customer_id}"


def order_event(order: Any, source: str) -> dict[str, Any]:
    """``order.updated`` for an Order (or a row with id, status, vertical and simulated)."""
    return {"type": "order.updated", "order_id": order.id, "status": order.status,
            "vertical": order_vertical(order), "simulated": bool(order.simulated), "source": source,
            "ts": iso(commerce.now_utc())}


def emit_order_update(db: AsyncSession, order: Order, source: str = "customer") -> None:
    """Queue ``order.updated`` for the buyer's sockets and the staff ``orders`` topic (sent after the commit)."""
    event = order_event(order, source)
    emit(db, customer_topic(order.customer_id), event)
    emit(db, ORDERS_TOPIC, event | {"customer_id": order.customer_id})


async def notify_orders(order_ids: Sequence[str], source: str = "simulator") -> None:
    """Publish ``order.updated`` for orders that changed outside a request (the demo simulator's on_change)."""
    if not order_ids:
        return
    async with session_scope() as db:
        rows = (await db.execute(select(Order.id, Order.customer_id, Order.status, Order.vertical, Order.simulated)
                                 .where(Order.id.in_(list(order_ids))))).all()
    for row in rows:
        event = order_event(row, source)
        await bus.publish(customer_topic(row.customer_id), event)
        await bus.publish(ORDERS_TOPIC, event | {"customer_id": row.customer_id})
