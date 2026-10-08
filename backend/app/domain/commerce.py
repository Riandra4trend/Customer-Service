"""Commerce gateway: the only code that reads or mutates orders, payments, refunds and credits.

In production this wraps the super app's order, payment and logistics services (HTTP/gRPC). Here it is
backed by local tables so the platform is runnable and testable end to end. Mutations are idempotent by
key and are only reachable through authorized callers (``app.agent.tools``, which authorizes and audits,
the customer shop API for the buyer's own receipt confirmation, and ``app.domain.checkout`` /
``app.domain.simulator`` for ordering). Both verticals (MARKET parcels, FOOD meals) go through here; list
helpers take an optional ``vertical`` filter.
"""

from __future__ import annotations

import base64
import binascii
import secrets
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, case, func, or_, select, true, update
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.models import (
    Case,
    Compensation,
    Courier,
    Customer,
    DeliveryEvidence,
    Merchant,
    Order,
    OrderEvent,
    OrderEventType,
    OrderItem,
    OrderStatus,
    Payment,
    Product,
    Refund,
    Vertical,
    Voucher,
    VoucherAttempt,
)

ACTIVE_REFUND_STATUSES = ("PENDING_APPROVAL", "APPROVED", "COMPLETED")
ITEM_CLAIM_REASONS = ("WRONG_ITEM", "MISSING_ITEM", "DAMAGED_ITEM", "NOT_AS_DESCRIBED")
DISPUTE_REASONS = ("NOT_RECEIVED", *ITEM_CLAIM_REASONS)  # customer claims (count toward risk + claim limits)
WHOLE_ORDER_CLAIM_REASONS = ("NOT_RECEIVED",)  # these cover every line of the order
DISPUTE_CASE_QUEUES = ("delivery", "refund", "fraud_review")
CAPTURED_STATUSES = ("CAPTURED", "PARTIALLY_REFUNDED")

# Marketplace wording (parcels). ``refund_reason_label`` picks the food wording for FOOD orders.
REFUND_REASON_LABELS: dict[str, dict[str, str]] = {
    "id": {"WRONG_ITEM": "Barang salah kirim", "MISSING_ITEM": "Barang kurang", "DAMAGED_ITEM": "Barang rusak",
           "NOT_AS_DESCRIBED": "Tidak sesuai deskripsi", "NOT_RECEIVED": "Paket tidak diterima",
           "CANCELLATION": "Pembatalan pesanan", "DUPLICATE_CHARGE": "Tagihan ganda"},
    "en": {"WRONG_ITEM": "Wrong item", "MISSING_ITEM": "Missing item", "DAMAGED_ITEM": "Damaged item",
           "NOT_AS_DESCRIBED": "Not as described", "NOT_RECEIVED": "Package not received",
           "CANCELLATION": "Order cancellation", "DUPLICATE_CHARGE": "Duplicate charge"},
}
REFUND_REASON_LABELS_FOOD: dict[str, dict[str, str]] = {
    "id": {"WRONG_ITEM": "Salah menu", "MISSING_ITEM": "Menu kurang", "DAMAGED_ITEM": "Makanan tumpah atau rusak",
           "NOT_AS_DESCRIBED": "Kualitas makanan", "NOT_RECEIVED": "Pesanan tidak diterima",
           "CANCELLATION": "Pembatalan pesanan", "DUPLICATE_CHARGE": "Tagihan ganda"},
    "en": {"WRONG_ITEM": "Wrong menu item", "MISSING_ITEM": "Missing menu item",
           "DAMAGED_ITEM": "Spilled or damaged food", "NOT_AS_DESCRIBED": "Food quality",
           "NOT_RECEIVED": "Order not received", "CANCELLATION": "Order cancellation",
           "DUPLICATE_CHARGE": "Duplicate charge"},
}

# Customer "Pesanan Saya" tabs. "complaints" (Komplain) = orders with any refund other than the automatic
# cancellation refund, or with a support case.
ORDER_TABS: dict[str, tuple[str, ...]] = {
    "unpaid": (OrderStatus.AWAITING_PAYMENT,),
    "processing": (OrderStatus.PAID, OrderStatus.PROCESSING),
    "shipped": (OrderStatus.SHIPPED,),
    "delivered": (OrderStatus.DELIVERED,),
    "completed": (OrderStatus.COMPLETED,),
    "cancelled": (OrderStatus.CANCELLED,),
}
TAB_KEYS = ("all", *ORDER_TABS, "complaints")
COMPLAINT_EXCLUDED_REFUND_REASONS = ("CANCELLATION",)

# Customer-facing claim status (shop API) for refunds and for cases without a refund.
CLAIM_STATUS_BY_REFUND = {"PENDING_APPROVAL": "IN_REVIEW", "APPROVED": "APPROVED", "COMPLETED": "REFUNDED",
                          "REJECTED": "REJECTED", "FAILED": "IN_REVIEW"}
CLAIM_STATUS_BY_CASE = {"OPEN": "IN_REVIEW", "ASSIGNED": "IN_REVIEW", "PENDING_CUSTOMER": "IN_REVIEW",
                        "RESOLVED": "CLOSED", "CLOSED": "CLOSED"}

_GENERIC_CANCEL_REASONS = {"customer request", "customer request via chat", "permintaan pembeli",
                           "permintaan pelanggan"}


class PaymentProviderError(Exception):
    pass


class OrderStateError(Exception):
    """The order is not in a status that allows this mutation (the API answers 409)."""

    def __init__(self, order_id: str, status: str, action: str) -> None:
        super().__init__(f"Order {order_id} is {status}; cannot {action}")
        self.order_id, self.status, self.action = order_id, status, action


class FakePaymentProvider:
    """Stands in for the PSP. ``fail_next`` lets tests simulate provider outages."""

    def __init__(self) -> None:
        self.fail_next = 0
        self.calls: list[dict[str, Any]] = []

    async def refund(self, *, payment_ref: str | None, amount: int, idempotency_key: str) -> str:
        self.calls.append({"payment_ref": payment_ref, "amount": amount, "key": idempotency_key})
        if self.fail_next > 0:
            self.fail_next -= 1
            raise PaymentProviderError("Payment provider unavailable")
        return f"PSP-RF-{secrets.token_hex(5).upper()}"


payment_provider = FakePaymentProvider()


def now_utc() -> datetime:
    return datetime.now(UTC)


def rupiah(amount: int | None) -> str:
    return f"Rp{int(amount or 0):,}".replace(",", ".")


def order_tab(status: str) -> str | None:
    """The status tab an order belongs to (``unpaid`` … ``cancelled``)."""
    return next((tab for tab, statuses in ORDER_TABS.items() if status in statuses), None)


def order_vertical(order: Order) -> str:
    """MARKET or FOOD (rows written before verticals existed count as MARKET)."""
    value = (getattr(order, "vertical", None) or Vertical.MARKET).upper()
    return value if value in Vertical.ALL else Vertical.MARKET


def normalize_vertical(vertical: str | None) -> str | None:
    """A vertical filter: None or "all" = every vertical, else MARKET | FOOD (any case). ValueError otherwise."""
    if vertical is None or not vertical.strip() or vertical.strip().lower() == "all":
        return None
    value = vertical.strip().upper()
    if value not in Vertical.ALL:
        raise ValueError(f"unknown vertical: {vertical}")
    return value


def refund_reason_label(reason: str, vertical: str | None = None, lang: str = "id") -> str:
    """Localised refund reason ("Barang kurang" for a parcel, "Menu kurang" for a meal)."""
    table = REFUND_REASON_LABELS_FOOD if (vertical or "").upper() == Vertical.FOOD else REFUND_REASON_LABELS
    return table["id" if lang == "id" else "en"].get(reason, reason)


# ------------------------------------------------------------------------------------------------
# Reads
# ------------------------------------------------------------------------------------------------
async def get_customer(db: AsyncSession, customer_id: str) -> Customer | None:
    return await db.get(Customer, customer_id)


async def get_order(db: AsyncSession, order_id: str) -> Order | None:
    return await db.get(Order, order_id.strip().upper())


async def list_orders(db: AsyncSession, customer_id: str, limit: int = 10, *,
                      statuses: Iterable[str] | None = None, vertical: str | None = None) -> list[Order]:
    """The customer's orders, newest first, optionally restricted to some statuses and a vertical."""
    stmt = select(Order).where(Order.customer_id == customer_id)
    if statuses is not None:
        stmt = stmt.where(Order.status.in_(list(statuses)))
    v = normalize_vertical(vertical)
    if v is not None:
        stmt = stmt.where(Order.vertical == v)
    return list((await db.execute(
        stmt.order_by(Order.placed_at.desc(), Order.id.desc()).limit(limit))).scalars().all())


@dataclass
class OrderPage:
    orders: list[Order]
    next_cursor: str | None


def encode_cursor(order: Order) -> str:
    """Opaque keyset cursor (placed_at, id) for ``page_orders``."""
    raw = f"{order.placed_at.astimezone(UTC).isoformat()}|{order.id}"
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[datetime, str]:
    """Raises ValueError for anything ``encode_cursor`` did not produce."""
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        at, order_id = raw.split("|", 1)
        placed = datetime.fromisoformat(at)
    except (ValueError, UnicodeDecodeError, binascii.Error) as exc:
        raise ValueError("invalid cursor") from exc
    if not order_id:
        raise ValueError("invalid cursor")
    return (placed if placed.tzinfo else placed.replace(tzinfo=UTC)), order_id


def _like(text: str) -> str:
    escaped = text.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _complaint_filter(customer_id: str) -> ColumnElement[bool]:
    with_refund = select(Refund.order_id).where(
        Refund.customer_id == customer_id, Refund.reason_code.not_in(COMPLAINT_EXCLUDED_REFUND_REASONS))
    with_case = select(Case.order_id).where(Case.customer_id == customer_id, Case.order_id.is_not(None))
    return or_(Order.id.in_(with_refund), Order.id.in_(with_case))


def _query_filter(query: str) -> ColumnElement[bool]:
    """Order id, store name or item name contains the text (case-insensitive)."""
    pattern = _like(query)
    stores = select(Merchant.id).where(Merchant.name.ilike(pattern, escape="\\"))
    lines = select(OrderItem.order_id).where(OrderItem.name.ilike(pattern, escape="\\"))
    return or_(Order.id.ilike(pattern, escape="\\"), Order.merchant_id.in_(stores), Order.id.in_(lines))


def _tab_filter(customer_id: str, tab: str) -> ColumnElement[bool] | None:
    if tab == "all":
        return None
    if tab == "complaints":
        return _complaint_filter(customer_id)
    if tab in ORDER_TABS:
        return Order.status.in_(ORDER_TABS[tab])
    raise ValueError(f"unknown order tab: {tab}")


def _scope(customer_id: str, query: str | None, vertical: str | None) -> list[ColumnElement[bool]]:
    conds: list[ColumnElement[bool]] = [Order.customer_id == customer_id]
    v = normalize_vertical(vertical)
    if v is not None:
        conds.append(Order.vertical == v)
    if query and query.strip():
        conds.append(_query_filter(query))
    return conds


async def page_orders(db: AsyncSession, customer_id: str, *, tab: str = "all", query: str | None = None,
                      cursor: str | None = None, limit: int = 20, vertical: str | None = None) -> OrderPage:
    """One page of the customer's orders (newest first) for a tab (``TAB_KEYS``), an optional search and an
    optional vertical (None / "all" / MARKET / FOOD).

    Raises ValueError for an unknown tab or vertical or a malformed cursor.
    """
    conds = _scope(customer_id, query, vertical)
    tab_cond = _tab_filter(customer_id, tab)
    if tab_cond is not None:
        conds.append(tab_cond)
    if cursor:
        placed, order_id = decode_cursor(cursor)
        conds.append(or_(Order.placed_at < placed, and_(Order.placed_at == placed, Order.id < order_id)))
    rows = list((await db.execute(select(Order).where(*conds).order_by(Order.placed_at.desc(), Order.id.desc())
                                  .limit(limit + 1))).scalars().all())
    more = len(rows) > limit
    rows = rows[:limit]
    return OrderPage(rows, encode_cursor(rows[-1]) if more and rows else None)


async def count_orders_by_tab(db: AsyncSession, customer_id: str, *, query: str | None = None,
                              vertical: str | None = None) -> dict[str, int]:
    """Counts for every key of ``TAB_KEYS`` (badges on the order tabs), optionally for one vertical."""
    conds = _scope(customer_id, query, vertical)
    by_status = dict((await db.execute(
        select(Order.status, func.count()).where(*conds).group_by(Order.status))).tuples().all())
    counts = {"all": sum(by_status.values())}
    for tab, statuses in ORDER_TABS.items():
        counts[tab] = sum(by_status.get(s, 0) for s in statuses)
    counts["complaints"] = (await db.execute(
        select(func.count()).select_from(Order).where(*conds, _complaint_filter(customer_id)))).scalar_one()
    return counts


async def get_merchant(db: AsyncSession, merchant_id: str) -> Merchant | None:
    return await db.get(Merchant, merchant_id)


async def get_merchants(db: AsyncSession, merchant_ids: Iterable[str]) -> dict[str, Merchant]:
    ids = sorted(set(merchant_ids))
    if not ids:
        return {}
    return {m.id: m for m in (await db.execute(select(Merchant).where(Merchant.id.in_(ids)))).scalars()}


async def get_product(db: AsyncSession, product_id: str) -> Product | None:
    return await db.get(Product, product_id.strip().upper())


async def get_products(db: AsyncSession, product_ids: Iterable[str | None]) -> dict[str, Product]:
    ids = sorted({p.strip().upper() for p in product_ids if p})
    if not ids:
        return {}
    return {p.id: p for p in (await db.execute(select(Product).where(Product.id.in_(ids)))).scalars()}


async def get_courier(db: AsyncSession, courier_id: str | None) -> Courier | None:
    return await db.get(Courier, courier_id) if courier_id else None


async def get_couriers(db: AsyncSession, courier_ids: Iterable[str | None]) -> dict[str, Courier]:
    ids = sorted({c for c in courier_ids if c})
    if not ids:
        return {}
    return {c.id: c for c in (await db.execute(select(Courier).where(Courier.id.in_(ids)))).scalars()}


async def get_delivery_evidence(db: AsyncSession, order_id: str) -> DeliveryEvidence | None:
    return (await db.execute(
        select(DeliveryEvidence).where(DeliveryEvidence.order_id == order_id)
        .order_by(DeliveryEvidence.recorded_at.desc()).limit(1)
    )).scalar_one_or_none()


async def get_payments_for_order(db: AsyncSession, order_id: str) -> list[Payment]:
    return list((await db.execute(
        select(Payment).where(Payment.order_id == order_id).order_by(Payment.created_at, Payment.id)
    )).scalars().all())


async def get_recent_payments(db: AsyncSession, customer_id: str, days: int = 7) -> list[Payment]:
    """Payment attempts of the last ``days`` days (by capture time, else creation time)."""
    since = now_utc() - timedelta(days=days)
    return list((await db.execute(
        select(Payment).where(Payment.customer_id == customer_id,
                              func.coalesce(Payment.captured_at, Payment.created_at) >= since)
        .order_by(Payment.created_at, Payment.id)
    )).scalars().all())


async def get_refunds_for_order(db: AsyncSession, order_id: str) -> list[Refund]:
    return list((await db.execute(
        select(Refund).where(Refund.order_id == order_id).order_by(Refund.created_at)
    )).scalars().all())


async def get_refunds_for_orders(db: AsyncSession, order_ids: Iterable[str]) -> dict[str, list[Refund]]:
    """Refunds per order (oldest first) for a batch of orders, e.g. one page of the order list."""
    ids = sorted(set(order_ids))
    out: dict[str, list[Refund]] = {i: [] for i in ids}
    if ids:
        for r in (await db.execute(select(Refund).where(Refund.order_id.in_(ids))
                                   .order_by(Refund.created_at))).scalars():
            out[r.order_id].append(r)
    return out


async def get_refunds_for_customer(db: AsyncSession, customer_id: str, limit: int = 20) -> list[Refund]:
    return list((await db.execute(
        select(Refund).where(Refund.customer_id == customer_id).order_by(Refund.created_at.desc()).limit(limit)
    )).scalars().all())


async def get_voucher(db: AsyncSession, code: str) -> Voucher | None:
    return await db.get(Voucher, code.strip().upper())


async def get_voucher_attempts(db: AsyncSession, customer_id: str, code: str | None = None,
                               limit: int = 5) -> list[VoucherAttempt]:
    stmt = select(VoucherAttempt).where(VoucherAttempt.customer_id == customer_id)
    if code:
        stmt = stmt.where(VoucherAttempt.voucher_code == code.strip().upper())
    return list((await db.execute(stmt.order_by(VoucherAttempt.attempted_at.desc()).limit(limit))).scalars().all())


async def get_previous_cases(db: AsyncSession, customer_id: str, limit: int = 10) -> list[Case]:
    return list((await db.execute(
        select(Case).where(Case.customer_id == customer_id).order_by(Case.created_at.desc()).limit(limit)
    )).scalars().all())


async def get_cases_for_orders(db: AsyncSession, customer_id: str,
                               order_ids: Iterable[str]) -> dict[str, list[Case]]:
    """The customer's cases per order (newest first) for a batch of orders."""
    ids = sorted(set(order_ids))
    out: dict[str, list[Case]] = {i: [] for i in ids}
    if ids:
        for c in (await db.execute(select(Case).where(Case.customer_id == customer_id, Case.order_id.in_(ids))
                                   .order_by(Case.created_at.desc()))).scalars():
            out[c.order_id or ""].append(c)
    return out


# ------------------------------------------------------------------------------------------------
# Derived views
# ------------------------------------------------------------------------------------------------
def claimed_quantities_from(order: Order, refunds: Sequence[Refund]) -> dict[str, int]:
    """Claimed quantity per order line (item id) from the order's ACTIVE claim refunds.

    A whole-order claim (NOT_RECEIVED) claims every line in full. Item claims count the quantities stored
    in ``Refund.items`` (matched by item id, else by name; an entry without a quantity claims the whole
    line). Quantities never exceed what was purchased.
    """
    lines = {it.id: it for it in order.items}
    by_name = {it.name.casefold(): it.id for it in order.items}
    claimed = dict.fromkeys(lines, 0)
    for r in refunds:
        if r.status not in ACTIVE_REFUND_STATUSES or r.reason_code not in DISPUTE_REASONS:
            continue
        if r.reason_code in WHOLE_ORDER_CLAIM_REASONS:
            for item_id, line in lines.items():
                claimed[item_id] += line.quantity
            continue
        for entry in r.items or []:
            if not isinstance(entry, dict):
                continue
            item_id = entry.get("item_id")
            if item_id not in lines:
                item_id = by_name.get(str(entry.get("name") or "").casefold())
            if item_id is None:
                continue
            qty = entry.get("quantity")
            claimed[item_id] += int(qty) if isinstance(qty, int) and not isinstance(qty, bool) and qty > 0 \
                else lines[item_id].quantity
    return {item_id: min(q, lines[item_id].quantity) for item_id, q in claimed.items()}


async def claimed_quantities(db: AsyncSession, order: Order) -> dict[str, int]:
    return claimed_quantities_from(order, await get_refunds_for_order(db, order.id))


def payment_overview(order: Order, payments: Sequence[Payment]) -> dict[str, Any]:
    """The order's main payment: {method, status, amount, paid_at, va_number, due_at, refunded_amount}.

    COD orders have no payment row: they are PENDING until delivery, CAPTURED (paid to the courier) once
    delivered and VOIDED when cancelled. Failed attempts are ignored; status values are ``Payment.status``.
    """
    refunded = sum(p.refunded_amount or 0 for p in payments)
    if order.payment_method == "COD":
        if order.status == OrderStatus.CANCELLED:
            status, paid_at = "VOIDED", None
        elif order.status in (OrderStatus.DELIVERED, OrderStatus.COMPLETED):
            status, paid_at = "CAPTURED", order.delivered_at
        else:
            status, paid_at = "PENDING", None
        return {"method": "COD", "status": status, "amount": order.total, "paid_at": paid_at, "va_number": None,
                "due_at": None, "refunded_amount": refunded}
    main = next((p for p in payments if p.status not in ("FAILED", "REVERSED")), None)
    if main is None:
        main = next(iter(payments), None)
    if main is None:
        return {"method": order.payment_method, "status": "PENDING", "amount": order.total, "paid_at": None,
                "va_number": None, "due_at": order.payment_due_at, "refunded_amount": 0}
    return {"method": main.method, "status": main.status, "amount": main.amount, "paid_at": main.captured_at,
            "va_number": main.va_number, "due_at": order.payment_due_at if main.status == "PENDING" else None,
            "refunded_amount": refunded}


@dataclass
class CustomerStats:
    """Order and claim history of a customer. With a ``vertical`` (see ``customer_stats``) the order and claim
    counters only cover that vertical; account signals (age, open cases, failed payments) are account-wide."""

    order_count: int
    delivered_count: int  # orders that reached the buyer (DELIVERED or COMPLETED)
    disputes_90d: int  # max(claim refunds, dispute cases) in 90 days
    refunds_30d_count: int  # active refunds of any reason
    refunds_30d_amount: int
    account_age_days: int
    open_cases: int
    open_fraud_reviews: int
    failed_payments_7d: int
    not_received_90d: int = 0  # NOT_RECEIVED claim refunds in 90 days
    orders_90d: int = 0
    claims_30d_amount: int = 0  # active claim refunds (DISPUTE_REASONS) in 30 days
    vertical: str | None = None  # None = account-wide


def _count(cond: ColumnElement[bool]) -> Any:
    return func.coalesce(func.sum(case((cond, 1), else_=0)), 0)


def _sum(cond: ColumnElement[bool], value: Any) -> Any:
    return func.coalesce(func.sum(case((cond, value), else_=0)), 0)


async def customer_stats(db: AsyncSession, customer: Customer, vertical: str | None = None) -> CustomerStats:
    """Account-wide stats, or (``vertical`` MARKET | FOOD) the claim history of one vertical: food orders are
    frequent and cheap, parcels are not, so claim-frequency signals are judged within the order's vertical."""
    now = now_utc()
    d90, d30, d7 = now - timedelta(days=90), now - timedelta(days=30), now - timedelta(days=7)
    v = normalize_vertical(vertical)
    in_vertical = Order.vertical == v if v else true()
    vertical_orders = select(Order.id).where(Order.customer_id == customer.id, in_vertical)
    orders = (await db.execute(select(
        func.count(), _count(Order.status.in_([OrderStatus.DELIVERED, OrderStatus.COMPLETED])),
        _count(Order.placed_at >= d90),
    ).where(Order.customer_id == customer.id, in_vertical))).one()
    active, claim = Refund.status.in_(ACTIVE_REFUND_STATUSES), Refund.reason_code.in_(DISPUTE_REASONS)
    refund_scope = Refund.order_id.in_(vertical_orders) if v else true()
    refunds = (await db.execute(select(
        _count(and_(claim, Refund.created_at >= d90)),
        _count(and_(Refund.reason_code == "NOT_RECEIVED", Refund.created_at >= d90)),
        _count(and_(active, Refund.created_at >= d30)),
        _sum(and_(active, Refund.created_at >= d30), Refund.amount),
        _sum(and_(active, claim, Refund.created_at >= d30), Refund.amount),
    ).where(Refund.customer_id == customer.id, refund_scope))).one()
    open_case = Case.status.in_(["OPEN", "ASSIGNED", "PENDING_CUSTOMER"])
    case_scope = Case.order_id.in_(vertical_orders) if v else true()
    cases = (await db.execute(select(
        _count(and_(Case.queue.in_(DISPUTE_CASE_QUEUES), Case.created_at >= d90, case_scope)),
        _count(open_case), _count(and_(open_case, Case.queue == "fraud_review")),
    ).where(Case.customer_id == customer.id))).one()
    failed = (await db.execute(select(func.count()).select_from(Payment).where(
        Payment.customer_id == customer.id, Payment.status == "FAILED", Payment.created_at >= d7))).scalar_one()
    return CustomerStats(
        order_count=int(orders[0]), delivered_count=int(orders[1]), orders_90d=int(orders[2]),
        disputes_90d=max(int(refunds[0]), int(cases[0])), not_received_90d=int(refunds[1]),
        refunds_30d_count=int(refunds[2]), refunds_30d_amount=int(refunds[3]), claims_30d_amount=int(refunds[4]),
        account_age_days=max(0, (now - customer.joined_at).days), open_cases=int(cases[1]),
        open_fraud_reviews=int(cases[2]), failed_payments_7d=int(failed), vertical=v,
    )


def find_duplicate_payments(payments: list[Payment], window_minutes: int = 15) -> list[Payment]:
    """Captured payments that duplicate an earlier capture (same order & amount, within the window)."""
    captured = [p for p in payments if p.status in ("CAPTURED",) and p.captured_at]
    captured.sort(key=lambda p: p.captured_at)  # type: ignore[arg-type, return-value]
    dups: list[Payment] = []
    for i, p in enumerate(captured):
        for earlier in captured[:i]:
            same_target = (p.order_id or "") == (earlier.order_id or "")
            close = abs((p.captured_at - earlier.captured_at).total_seconds()) <= window_minutes * 60  # type: ignore
            if same_target and close and p.amount == earlier.amount and earlier not in dups:
                dups.append(p)
                break
    return dups


# ------------------------------------------------------------------------------------------------
# Mutations (idempotent by key). Call only from authorized tools / the buyer's own shop API.
# ------------------------------------------------------------------------------------------------
async def find_refund_by_key(db: AsyncSession, key: str) -> Refund | None:
    return (await db.execute(select(Refund).where(Refund.idempotency_key == key))).scalar_one_or_none()


def add_order_event(db: AsyncSession, order: Order, event_type: str, description: str, actor: str) -> OrderEvent:
    """Append a timeline event; it also shows in the already-loaded ``order.events`` of this session."""
    event = OrderEvent(event_type=event_type, description=description[:255], actor=actor)
    if "events" in sa_inspect(order).unloaded:
        event.order_id = order.id
        db.add(event)
    else:
        order.events.append(event)
    return event


def _refund_items(items: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """Stored shape of claimed lines: {item_id, name, quantity, amount}."""
    out = []
    for i in items or []:
        if isinstance(i, dict):
            out.append({"item_id": i.get("item_id"), "name": i.get("name"), "quantity": i.get("quantity"),
                        "amount": i.get("amount")})
    return out


async def create_refund(
    db: AsyncSession, *, order: Order, amount: int, reason_code: str, reason_detail: str | None,
    requested_by_type: str, requested_by_id: str | None, idempotency_key: str, policy_version: str | None,
    auto_process: bool, approved_by: str | None = None, items: list[dict[str, Any]] | None = None,
    payment: Payment | None = None, conversation_id: str | None = None, case_id: str | None = None,
) -> tuple[Refund, bool]:
    """Returns (refund, created). An existing refund with the same key is returned untouched.

    Money goes back to the captured payment; COD orders (nothing captured online) get saldo akun
    (``WALLET_CREDIT``).
    """
    existing = await find_refund_by_key(db, idempotency_key)
    if existing is not None:
        return existing, False
    if payment is None:
        pays = [p for p in await get_payments_for_order(db, order.id) if p.status in CAPTURED_STATUSES]
        payment = next((p for p in pays if p.amount - (p.refunded_amount or 0) >= amount), pays[0] if pays else None)
    refund = Refund(
        order_id=order.id, payment_id=payment.id if payment else None, customer_id=order.customer_id,
        amount=amount, reason_code=reason_code, reason_detail=reason_detail,
        status="APPROVED" if auto_process else "PENDING_APPROVAL",
        method="ORIGINAL_PAYMENT" if payment and order.payment_method != "COD" else "WALLET_CREDIT",
        requested_by_type=requested_by_type, requested_by_id=requested_by_id, approved_by=approved_by,
        policy_version=policy_version, idempotency_key=idempotency_key, items=_refund_items(items),
        conversation_id=conversation_id, case_id=case_id,
    )
    db.add(refund)
    await db.flush()
    if auto_process:
        await process_refund(db, refund, payment)
    return refund, True


async def process_refund(db: AsyncSession, refund: Refund, payment: Payment | None = None) -> Refund:
    """Send an APPROVED refund to the payment provider. Raises PaymentProviderError on failure."""
    if refund.status == "COMPLETED":
        return refund
    if payment is None and refund.payment_id:
        payment = await db.get(Payment, refund.payment_id)
    provider_ref = await payment_provider.refund(
        payment_ref=payment.provider_ref if payment else None, amount=refund.amount,
        idempotency_key=refund.idempotency_key,
    )
    refund.status = "COMPLETED"
    refund.provider_ref = provider_ref
    refund.processed_at = now_utc()
    if payment is not None:
        payment.refunded_amount = (payment.refunded_amount or 0) + refund.amount
        payment.status = "REFUNDED" if payment.refunded_amount >= payment.amount else "PARTIALLY_REFUNDED"
    order = await db.get(Order, refund.order_id)
    label = refund_reason_label(refund.reason_code, order_vertical(order) if order is not None else None)
    text = f"Refund {rupiah(refund.amount)} diproses ({label})"
    if order is not None:
        add_order_event(db, order, OrderEventType.REFUND_ISSUED, text, "system")
    else:
        db.add(OrderEvent(order_id=refund.order_id, event_type=OrderEventType.REFUND_ISSUED, description=text,
                          actor="system"))
    await db.flush()
    return refund


def cancellation_description(reason: str | None) -> str:
    """Timeline text for a cancellation (Indonesian, like every order event)."""
    text = (reason or "").strip()
    if not text or text.casefold() in _GENERIC_CANCEL_REASONS:
        return "Pesanan dibatalkan atas permintaan pembeli"
    return f"Pesanan dibatalkan: {text}"[:255]


async def release_voucher(db: AsyncSession, order: Order) -> bool:
    """Give the voucher of a cancelled order back (its APPLIED attempt becomes RETURNED, the quota use is undone).

    One checkout spends one voucher use even when it created several orders, so the voucher only comes back
    once every order of that checkout that carries it is cancelled. Returns True when it was released.
    """
    code = order.voucher_code
    if not code:
        return False
    group_ids = [order.id]
    if order.client_request_id:
        siblings = list((await db.execute(select(Order).where(
            Order.customer_id == order.customer_id, Order.client_request_id == order.client_request_id,
            Order.voucher_code == code, Order.id != order.id))).scalars())
        if any(o.status != OrderStatus.CANCELLED for o in siblings):
            return False
        group_ids += [o.id for o in siblings]
    attempt = (await db.execute(
        select(VoucherAttempt).where(VoucherAttempt.customer_id == order.customer_id,
                                     VoucherAttempt.voucher_code == code, VoucherAttempt.status == "APPLIED",
                                     VoucherAttempt.order_id.in_(group_ids))
        .order_by(VoucherAttempt.attempted_at.desc()).limit(1))).scalar_one_or_none()
    if attempt is None:
        return False
    attempt.status = "RETURNED"
    await db.execute(update(Voucher).where(Voucher.code == code, Voucher.used_count > 0)
                     .values(used_count=Voucher.used_count - 1))
    await db.flush()
    return True


VOUCHER_RETURN_STATUSES = (OrderStatus.AWAITING_PAYMENT, OrderStatus.PAID)  # not processed by the seller yet
VOUCHER_RETURN_ACTORS = ("seller", "system")  # cancelled by the seller / restaurant or by the system


async def cancel_order(db: AsyncSession, *, order: Order, reason: str, actor_type: str, actor_id: str | None,
                       policy_version: str | None = None) -> tuple[Order, Refund | None, bool]:
    """Cancel the order. Returns (order, refund, changed).

    A pending virtual account is voided (nothing to refund), captured online payments are refunded in full
    to the original method, and COD orders have nothing captured. A voucher comes back when the order is
    cancelled before the seller or restaurant processed it, or by the seller / system (S&K Voucher). Policy is
    checked by the caller.
    """
    if order.status == OrderStatus.CANCELLED:
        refund = await find_refund_by_key(db, f"cancel:{order.id}")
        return order, refund, False
    before = order.status
    order.status = OrderStatus.CANCELLED
    order.cancelled_at = now_utc()
    order.cancellation_reason = reason[:255]
    add_order_event(db, order, OrderEventType.CANCELLED, cancellation_description(reason), actor_type)
    payments = await get_payments_for_order(db, order.id)
    for p in payments:
        if p.status == "PENDING":
            p.status = "VOIDED"
    await db.flush()
    if before in VOUCHER_RETURN_STATUSES or actor_type in VOUCHER_RETURN_ACTORS:
        await release_voucher(db, order)
    refund = None
    captured = [p for p in payments if p.status in CAPTURED_STATUSES]
    if captured and order.payment_method != "COD":
        paid = captured[0]
        amount = min(order.total, paid.amount - (paid.refunded_amount or 0))
        if amount > 0:
            refund, _ = await create_refund(
                db, order=order, amount=amount, reason_code="CANCELLATION", reason_detail=reason,
                requested_by_type=actor_type, requested_by_id=actor_id, idempotency_key=f"cancel:{order.id}",
                policy_version=policy_version, auto_process=True, payment=paid,
            )
    return order, refund, True


async def confirm_receipt(db: AsyncSession, order: Order, actor_type: str,
                          actor_id: str | None) -> tuple[Order, bool]:
    """The buyer confirms the package arrived: DELIVERED → COMPLETED (closes the complaint window).

    Returns (order, changed); a COMPLETED order is returned unchanged. Raises OrderStateError for any other
    status. ``actor_id`` is recorded by the caller's audit entry (order events only keep the actor type).
    """
    if order.status == OrderStatus.COMPLETED:
        return order, False
    if order.status != OrderStatus.DELIVERED:
        raise OrderStateError(order.id, order.status, "confirm receipt")
    order.status = OrderStatus.COMPLETED
    order.completed_at = now_utc()
    add_order_event(db, order, OrderEventType.COMPLETED, "Pembeli mengonfirmasi pesanan diterima", actor_type)
    await db.flush()
    return order, True


async def reverse_payment(db: AsyncSession, *, payment: Payment, order: Order | None, actor_type: str,
                          actor_id: str | None, policy_version: str | None,
                          conversation_id: str | None) -> tuple[Refund, bool]:
    key = f"reverse:{payment.id}"
    existing = await find_refund_by_key(db, key)
    if existing is not None:
        return existing, False
    if order is None:
        raise ValueError("duplicate payment reversal requires an order reference")
    refund, created = await create_refund(
        db, order=order, amount=payment.amount, reason_code="DUPLICATE_CHARGE",
        reason_detail=f"Tagihan ganda {payment.id}", requested_by_type=actor_type, requested_by_id=actor_id,
        idempotency_key=key, policy_version=policy_version, auto_process=True, payment=payment,
        conversation_id=conversation_id,
    )
    payment.status = "REVERSED"
    return refund, created


async def create_compensation(db: AsyncSession, *, customer_id: str, order_id: str | None, amount: int,
                              reason: str, approved_by: str, idempotency_key: str,
                              case_id: str | None) -> tuple[Compensation, bool]:
    existing = (await db.execute(select(Compensation).where(Compensation.idempotency_key == idempotency_key))
                ).scalar_one_or_none()
    if existing is not None:
        return existing, False
    comp = Compensation(customer_id=customer_id, order_id=order_id, amount=amount, reason=reason[:255],
                        approved_by=approved_by, idempotency_key=idempotency_key, case_id=case_id)
    db.add(comp)
    await db.flush()
    return comp, True
