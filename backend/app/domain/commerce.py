"""Commerce gateway: the only code that reads or mutates orders, payments, refunds and credits.

In production this wraps the marketplace's order/payment services (HTTP/gRPC). Here it is backed
by local tables so the platform is runnable and testable end to end. Mutations are idempotent by
key and are only reachable through ``app.agent.tools`` (which authorizes and audits).
"""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Case,
    Compensation,
    Courier,
    Customer,
    DeliveryEvidence,
    Merchant,
    Order,
    OrderEvent,
    Payment,
    Refund,
    Voucher,
    VoucherAttempt,
)

ACTIVE_REFUND_STATUSES = ("PENDING_APPROVAL", "APPROVED", "COMPLETED")
DISPUTE_REASONS = ("NOT_RECEIVED", "WRONG_ITEM", "MISSING_ITEM", "DAMAGED_ITEM", "QUALITY_ISSUE")


class PaymentProviderError(Exception):
    pass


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


# ------------------------------------------------------------------------------------------------
# Reads
# ------------------------------------------------------------------------------------------------
async def get_customer(db: AsyncSession, customer_id: str) -> Customer | None:
    return await db.get(Customer, customer_id)


async def get_order(db: AsyncSession, order_id: str) -> Order | None:
    return await db.get(Order, order_id.strip().upper())


async def list_orders(db: AsyncSession, customer_id: str, limit: int = 10) -> list[Order]:
    return list((await db.execute(
        select(Order).where(Order.customer_id == customer_id).order_by(Order.placed_at.desc()).limit(limit)
    )).scalars().all())


async def get_merchant(db: AsyncSession, merchant_id: str) -> Merchant | None:
    return await db.get(Merchant, merchant_id)


async def get_courier(db: AsyncSession, courier_id: str | None) -> Courier | None:
    return await db.get(Courier, courier_id) if courier_id else None


async def get_delivery_evidence(db: AsyncSession, order_id: str) -> DeliveryEvidence | None:
    return (await db.execute(
        select(DeliveryEvidence).where(DeliveryEvidence.order_id == order_id)
        .order_by(DeliveryEvidence.recorded_at.desc()).limit(1)
    )).scalar_one_or_none()


async def get_payments_for_order(db: AsyncSession, order_id: str) -> list[Payment]:
    return list((await db.execute(
        select(Payment).where(Payment.order_id == order_id).order_by(Payment.captured_at)
    )).scalars().all())


async def get_recent_payments(db: AsyncSession, customer_id: str, days: int = 7) -> list[Payment]:
    since = now_utc() - timedelta(days=days)
    return list((await db.execute(
        select(Payment).where(Payment.customer_id == customer_id, Payment.created_at >= since)
        .order_by(Payment.captured_at)
    )).scalars().all())


async def get_refunds_for_order(db: AsyncSession, order_id: str) -> list[Refund]:
    return list((await db.execute(
        select(Refund).where(Refund.order_id == order_id).order_by(Refund.created_at)
    )).scalars().all())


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


@dataclass
class CustomerStats:
    order_count: int
    delivered_count: int
    disputes_90d: int
    refunds_30d_count: int
    refunds_30d_amount: int
    account_age_days: int
    open_cases: int
    open_fraud_reviews: int
    failed_payments_7d: int


async def customer_stats(db: AsyncSession, customer: Customer) -> CustomerStats:
    now = now_utc()
    order_count = (await db.execute(select(func.count()).select_from(Order)
                                    .where(Order.customer_id == customer.id))).scalar_one()
    delivered = (await db.execute(select(func.count()).select_from(Order).where(
        Order.customer_id == customer.id, Order.status == "DELIVERED"))).scalar_one()
    disputes = (await db.execute(select(func.count()).select_from(Refund).where(
        Refund.customer_id == customer.id, Refund.reason_code.in_(DISPUTE_REASONS),
        Refund.created_at >= now - timedelta(days=90)))).scalar_one()
    dispute_cases = (await db.execute(select(func.count()).select_from(Case).where(
        Case.customer_id == customer.id, Case.queue.in_(["delivery", "refund", "fraud_review"]),
        Case.created_at >= now - timedelta(days=90)))).scalar_one()
    r30 = (await db.execute(select(func.count(), func.coalesce(func.sum(Refund.amount), 0)).where(
        Refund.customer_id == customer.id, Refund.status.in_(ACTIVE_REFUND_STATUSES),
        Refund.created_at >= now - timedelta(days=30)))).one()
    open_cases = (await db.execute(select(func.count()).select_from(Case).where(
        Case.customer_id == customer.id, Case.status.in_(["OPEN", "ASSIGNED", "PENDING_CUSTOMER"])))).scalar_one()
    open_fraud = (await db.execute(select(func.count()).select_from(Case).where(
        Case.customer_id == customer.id, Case.queue == "fraud_review",
        Case.status.in_(["OPEN", "ASSIGNED", "PENDING_CUSTOMER"])))).scalar_one()
    failed = (await db.execute(select(func.count()).select_from(Payment).where(
        Payment.customer_id == customer.id, Payment.status == "FAILED",
        Payment.created_at >= now - timedelta(days=7)))).scalar_one()
    return CustomerStats(
        order_count=order_count, delivered_count=delivered, disputes_90d=max(disputes, dispute_cases),
        refunds_30d_count=r30[0], refunds_30d_amount=int(r30[1] or 0),
        account_age_days=max(0, (now - customer.joined_at).days), open_cases=open_cases,
        open_fraud_reviews=open_fraud, failed_payments_7d=failed,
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
# Mutations (idempotent by key). Call only from authorized tools.
# ------------------------------------------------------------------------------------------------
async def find_refund_by_key(db: AsyncSession, key: str) -> Refund | None:
    return (await db.execute(select(Refund).where(Refund.idempotency_key == key))).scalar_one_or_none()


async def create_refund(
    db: AsyncSession, *, order: Order, amount: int, reason_code: str, reason_detail: str | None,
    requested_by_type: str, requested_by_id: str | None, idempotency_key: str, policy_version: str | None,
    auto_process: bool, approved_by: str | None = None, items: list[dict[str, Any]] | None = None,
    payment: Payment | None = None, conversation_id: str | None = None, case_id: str | None = None,
) -> tuple[Refund, bool]:
    """Returns (refund, created). An existing refund with the same key is returned untouched."""
    existing = await find_refund_by_key(db, idempotency_key)
    if existing is not None:
        return existing, False
    if payment is None:
        pays = [p for p in await get_payments_for_order(db, order.id) if p.status in ("CAPTURED", "PARTIALLY_REFUNDED")]
        payment = pays[0] if pays else None
    refund = Refund(
        order_id=order.id, payment_id=payment.id if payment else None, customer_id=order.customer_id,
        amount=amount, reason_code=reason_code, reason_detail=reason_detail,
        status="APPROVED" if auto_process else "PENDING_APPROVAL",
        method="ORIGINAL_PAYMENT" if payment and order.payment_method != "COD" else "WALLET_CREDIT",
        requested_by_type=requested_by_type, requested_by_id=requested_by_id, approved_by=approved_by,
        policy_version=policy_version, idempotency_key=idempotency_key, items=items or [],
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
    db.add(OrderEvent(order_id=refund.order_id, event_type="REFUND_ISSUED",
                      description=f"Refund Rp{refund.amount:,} issued ({refund.reason_code})".replace(",", "."),
                      actor="system"))
    await db.flush()
    return refund


async def cancel_order(db: AsyncSession, *, order: Order, reason: str, actor_type: str,
                       actor_id: str | None) -> tuple[Order, Refund | None, bool]:
    """Cancel + full refund of captured payment. Returns (order, refund, changed)."""
    if order.status == "CANCELLED":
        refund = await find_refund_by_key(db, f"cancel:{order.id}")
        return order, refund, False
    order.status = "CANCELLED"
    order.cancelled_at = now_utc()
    order.cancellation_reason = reason[:255]
    db.add(OrderEvent(order_id=order.id, event_type="CANCELLED", description=f"Order cancelled: {reason[:120]}",
                      actor=actor_type))
    await db.flush()
    refund = None
    captured = [p for p in await get_payments_for_order(db, order.id) if p.status == "CAPTURED"]
    if captured and order.payment_method != "COD":
        refund, _ = await create_refund(
            db, order=order, amount=order.total, reason_code="CANCELLATION", reason_detail=reason,
            requested_by_type=actor_type, requested_by_id=actor_id, idempotency_key=f"cancel:{order.id}",
            policy_version=None, auto_process=True, payment=captured[0],
        )
    return order, refund, True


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
        reason_detail=f"Duplicate capture {payment.id}", requested_by_type=actor_type, requested_by_id=actor_id,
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
