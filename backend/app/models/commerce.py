"""Marketplace system-of-record entities.

In a real deployment these live in the order/payment services; the platform reaches them through
``app.domain.commerce.CommerceGateway``. They are modelled locally so the platform is runnable
end-to-end and so tools have a concrete, testable backend.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, TimestampMixin, id_column, utcnow


class Customer(Base, TimestampMixin):
    __tablename__ = "customers"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(255))
    phone: Mapped[str] = mapped_column(String(40))
    account_status: Mapped[str] = mapped_column(String(30), default="ACTIVE")  # ACTIVE|SUSPENDED|UNDER_REVIEW
    tier: Mapped[str] = mapped_column(String(20), default="REGULAR")
    city: Mapped[str] = mapped_column(String(80), default="Jakarta")
    default_address: Mapped[str] = mapped_column(String(255), default="")
    language: Mapped[str] = mapped_column(String(8), default="id")
    joined_at: Mapped[datetime] = mapped_column(default=utcnow)


class Merchant(Base, TimestampMixin):
    __tablename__ = "merchants"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    city: Mapped[str] = mapped_column(String(80))
    phone: Mapped[str] = mapped_column(String(40), default="")
    rating: Mapped[float] = mapped_column(Float, default=4.5)


class Courier(Base, TimestampMixin):
    __tablename__ = "couriers"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    phone: Mapped[str] = mapped_column(String(40), default="")
    vehicle: Mapped[str] = mapped_column(String(60), default="Motor")
    plate: Mapped[str] = mapped_column(String(20), default="")
    rating: Mapped[float] = mapped_column(Float, default=4.8)


class Order(Base, TimestampMixin):
    __tablename__ = "orders"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    merchant_id: Mapped[str] = mapped_column(ForeignKey("merchants.id"), index=True)
    courier_id: Mapped[str | None] = mapped_column(ForeignKey("couriers.id"), nullable=True)
    # CREATED, PAYMENT_CONFIRMED, MERCHANT_ACCEPTED, PREPARING, COURIER_ASSIGNED, PICKED_UP,
    # DELIVERING, DELIVERED, CANCELLED
    status: Mapped[str] = mapped_column(String(30), index=True)
    subtotal: Mapped[int] = mapped_column(Integer)
    delivery_fee: Mapped[int] = mapped_column(Integer, default=0)
    service_fee: Mapped[int] = mapped_column(Integer, default=0)
    discount: Mapped[int] = mapped_column(Integer, default=0)
    total: Mapped[int] = mapped_column(Integer)
    voucher_code: Mapped[str | None] = mapped_column(String(40), nullable=True)
    payment_method: Mapped[str] = mapped_column(String(30))  # EWALLET|CARD|COD|BANK_TRANSFER
    placed_at: Mapped[datetime] = mapped_column(default=utcnow, index=True)
    eta_at: Mapped[datetime | None] = mapped_column(nullable=True)
    delivered_at: Mapped[datetime | None] = mapped_column(nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(nullable=True)
    cancellation_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    delivery_address: Mapped[str] = mapped_column(String(255), default="")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    items: Mapped[list[OrderItem]] = relationship(back_populates="order", lazy="selectin", order_by="OrderItem.id")
    events: Mapped[list[OrderEvent]] = relationship(
        back_populates="order", lazy="selectin", order_by="OrderEvent.occurred_at"
    )


class OrderItem(Base):
    __tablename__ = "order_items"

    id: Mapped[str] = id_column("itm")
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    name: Mapped[str] = mapped_column(String(160))
    quantity: Mapped[int] = mapped_column(Integer, default=1)
    unit_price: Mapped[int] = mapped_column(Integer)
    notes: Mapped[str | None] = mapped_column(String(255), nullable=True)

    order: Mapped[Order] = relationship(back_populates="items")


class OrderEvent(Base):
    __tablename__ = "order_events"

    id: Mapped[str] = id_column("oev")
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    event_type: Mapped[str] = mapped_column(String(40))
    description: Mapped[str] = mapped_column(String(255))
    actor: Mapped[str] = mapped_column(String(30), default="system")
    occurred_at: Mapped[datetime] = mapped_column(default=utcnow)

    order: Mapped[Order] = relationship(back_populates="events")


class DeliveryEvidence(Base):
    __tablename__ = "delivery_evidence"

    id: Mapped[str] = id_column("dev")
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    photo_available: Mapped[bool] = mapped_column(Boolean, default=False)
    photo_ref: Mapped[str | None] = mapped_column(String(255), nullable=True)
    distance_from_address_m: Mapped[int | None] = mapped_column(Integer, nullable=True)
    recipient_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    courier_note: Mapped[str | None] = mapped_column(String(255), nullable=True)
    recorded_at: Mapped[datetime] = mapped_column(default=utcnow)


class Payment(Base, TimestampMixin):
    __tablename__ = "payments"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    order_id: Mapped[str | None] = mapped_column(ForeignKey("orders.id"), nullable=True, index=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    amount: Mapped[int] = mapped_column(Integer)
    method: Mapped[str] = mapped_column(String(30))
    # PENDING|CAPTURED|FAILED|REFUNDED|PARTIALLY_REFUNDED|REVERSED
    status: Mapped[str] = mapped_column(String(30))
    provider_ref: Mapped[str] = mapped_column(String(80))
    captured_at: Mapped[datetime | None] = mapped_column(nullable=True)
    refunded_amount: Mapped[int] = mapped_column(Integer, default=0)


class Refund(Base, TimestampMixin):
    __tablename__ = "refunds"

    id: Mapped[str] = id_column("rfd")
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    payment_id: Mapped[str | None] = mapped_column(ForeignKey("payments.id"), nullable=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    amount: Mapped[int] = mapped_column(Integer)
    reason_code: Mapped[str] = mapped_column(String(40))
    reason_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    # PENDING_APPROVAL|APPROVED|COMPLETED|REJECTED|FAILED
    status: Mapped[str] = mapped_column(String(30), index=True)
    method: Mapped[str] = mapped_column(String(30), default="ORIGINAL_PAYMENT")
    requested_by_type: Mapped[str] = mapped_column(String(20))  # ai|agent|supervisor|system
    requested_by_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    approved_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    policy_version: Mapped[str | None] = mapped_column(String(80), nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String(160), unique=True)
    conversation_id: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    case_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    items: Mapped[list[Any]] = mapped_column(default=list)
    provider_ref: Mapped[str | None] = mapped_column(String(80), nullable=True)
    processed_at: Mapped[datetime | None] = mapped_column(nullable=True)


class Compensation(Base, TimestampMixin):
    __tablename__ = "compensations"

    id: Mapped[str] = id_column("cmp")
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    order_id: Mapped[str | None] = mapped_column(ForeignKey("orders.id"), nullable=True)
    amount: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(30), default="WALLET_CREDIT")
    status: Mapped[str] = mapped_column(String(30), default="APPROVED")
    reason: Mapped[str] = mapped_column(String(255))
    approved_by: Mapped[str] = mapped_column(String(40))
    case_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String(160), unique=True)


class Voucher(Base, TimestampMixin):
    __tablename__ = "vouchers"

    code: Mapped[str] = mapped_column(String(40), primary_key=True)
    title: Mapped[str] = mapped_column(String(160))
    discount_type: Mapped[str] = mapped_column(String(20))  # PERCENT|FIXED|FREE_DELIVERY
    discount_value: Mapped[int] = mapped_column(Integer, default=0)
    max_discount: Mapped[int | None] = mapped_column(Integer, nullable=True)
    min_spend: Mapped[int] = mapped_column(Integer, default=0)
    valid_from: Mapped[datetime] = mapped_column(default=utcnow)
    valid_until: Mapped[datetime] = mapped_column()
    merchant_ids: Mapped[list[Any]] = mapped_column(default=list)  # empty = all merchants
    payment_methods: Mapped[list[Any]] = mapped_column(default=list)  # empty = all methods
    new_user_only: Mapped[bool] = mapped_column(Boolean, default=False)
    usage_limit_per_user: Mapped[int] = mapped_column(Integer, default=1)
    total_quota: Mapped[int | None] = mapped_column(Integer, nullable=True)
    used_count: Mapped[int] = mapped_column(Integer, default=0)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class VoucherAttempt(Base):
    __tablename__ = "voucher_attempts"

    id: Mapped[str] = id_column("vat")
    voucher_code: Mapped[str] = mapped_column(ForeignKey("vouchers.code"), index=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    order_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    merchant_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    cart_subtotal: Mapped[int] = mapped_column(Integer, default=0)
    payment_method: Mapped[str | None] = mapped_column(String(30), nullable=True)
    status: Mapped[str] = mapped_column(String(20))  # APPLIED|REJECTED
    failure_reason: Mapped[str | None] = mapped_column(String(60), nullable=True)
    attempted_at: Mapped[datetime] = mapped_column(default=utcnow)


class PolicyRuleSet(Base, TimestampMixin):
    """Versioned deterministic parameters for the policy engine (never interpreted by the LLM)."""

    __tablename__ = "policy_rule_sets"
    __table_args__ = (UniqueConstraint("policy_key", "version_label"),)

    id: Mapped[str] = id_column("prs")
    policy_key: Mapped[str] = mapped_column(String(40), index=True)  # refund|cancellation|delivery
    version_label: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(20), default="INACTIVE")  # ACTIVE|INACTIVE|DRAFT
    rules: Mapped[dict[str, Any]] = mapped_column(default=dict)
    linked_document_slug: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    approved_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    effective_from: Mapped[datetime] = mapped_column(default=utcnow)
