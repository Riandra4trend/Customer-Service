"""Marketplace system-of-record entities: shoppers, stores, logistics companies, orders and money movements.

In a real deployment these live in the marketplace's order, payment and logistics services; the platform
reaches them through ``app.domain.commerce``. They are modelled locally so the platform is runnable
end-to-end and so tools have a concrete, testable backend. Statuses are plain strings (the constant classes
below list the valid values), so adding a state never needs a schema change.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, TimestampMixin, id_column, utcnow


class OrderStatus:
    """Order lifecycle. Customer-facing labels live in the UIs (localised by code)."""

    AWAITING_PAYMENT = "AWAITING_PAYMENT"  # Menunggu pembayaran (virtual account not paid yet)
    PAID = "PAID"  # Menunggu diproses penjual (also confirmed COD orders)
    PROCESSING = "PROCESSING"  # Sedang dikemas
    SHIPPED = "SHIPPED"  # Sedang dikirim (courier + tracking number assigned)
    DELIVERED = "DELIVERED"  # Tiba di tujuan (complaint window open)
    COMPLETED = "COMPLETED"  # Selesai (buyer confirmed, or automatically 7 days after delivery)
    CANCELLED = "CANCELLED"  # Dibatalkan

    ALL = (AWAITING_PAYMENT, PAID, PROCESSING, SHIPPED, DELIVERED, COMPLETED, CANCELLED)
    IN_PROGRESS = (AWAITING_PAYMENT, PAID, PROCESSING, SHIPPED)
    NOT_SHIPPED = (AWAITING_PAYMENT, PAID, PROCESSING)


class OrderEventType:
    """``OrderEvent.event_type`` values. Descriptions are Indonesian; UIs localise by code."""

    ORDER_CREATED = "ORDER_CREATED"
    PAYMENT_CONFIRMED = "PAYMENT_CONFIRMED"
    SELLER_PROCESSING = "SELLER_PROCESSING"
    SHIPPED = "SHIPPED"
    IN_TRANSIT = "IN_TRANSIT"
    OUT_FOR_DELIVERY = "OUT_FOR_DELIVERY"
    DELIVERED = "DELIVERED"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"
    REFUND_ISSUED = "REFUND_ISSUED"
    DELIVERY_FAILED = "DELIVERY_FAILED"

    ALL = (ORDER_CREATED, PAYMENT_CONFIRMED, SELLER_PROCESSING, SHIPPED, IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED,
           COMPLETED, CANCELLED, REFUND_ISSUED, DELIVERY_FAILED)


# ``OrderItem.category`` values; the UIs pick a thumbnail tile per category.
ITEM_CATEGORIES = ("fashion", "sepatu", "elektronik", "aksesoris_hp", "komputer", "rumah", "dapur", "kecantikan",
                   "kesehatan", "olahraga", "hobi", "buku", "ibu_bayi", "makanan", "lainnya")


class Customer(Base, TimestampMixin):
    __tablename__ = "customers"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(255))
    phone: Mapped[str] = mapped_column(String(40))
    account_status: Mapped[str] = mapped_column(String(30), default="ACTIVE")  # ACTIVE|SUSPENDED|UNDER_REVIEW
    tier: Mapped[str] = mapped_column(String(20), default="REGULAR")  # REGULAR|SILVER|GOLD|PLATINUM
    city: Mapped[str] = mapped_column(String(80), default="Jakarta")
    default_address: Mapped[str] = mapped_column(String(255), default="")
    language: Mapped[str] = mapped_column(String(8), default="id")
    joined_at: Mapped[datetime] = mapped_column(default=utcnow)


class Merchant(Base, TimestampMixin):
    """A store (toko / seller) on the marketplace."""

    __tablename__ = "merchants"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    badge: Mapped[str | None] = mapped_column(String(20), nullable=True)  # OFFICIAL (Official Store)|STAR|None
    city: Mapped[str] = mapped_column(String(80))
    phone: Mapped[str] = mapped_column(String(40), default="")
    rating: Mapped[float] = mapped_column(Float, default=4.5)


class Courier(Base, TimestampMixin):
    """A logistics company (ekspedisi) and the service level used for the shipment."""

    __tablename__ = "couriers"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    code: Mapped[str] = mapped_column(String(10))  # prefix of its tracking numbers, e.g. KLT
    service: Mapped[str] = mapped_column(String(40), default="Reguler")  # Reguler|YES|Ekonomi|Same Day
    phone: Mapped[str] = mapped_column(String(40), default="")  # hotline
    rating: Mapped[float] = mapped_column(Float, default=4.8)


class Order(Base, TimestampMixin):
    __tablename__ = "orders"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    merchant_id: Mapped[str] = mapped_column(ForeignKey("merchants.id"), index=True)
    courier_id: Mapped[str | None] = mapped_column(ForeignKey("couriers.id"), nullable=True)
    # AWAITING_PAYMENT|PAID|PROCESSING|SHIPPED|DELIVERED|COMPLETED|CANCELLED (see OrderStatus)
    status: Mapped[str] = mapped_column(String(30), index=True)
    tracking_number: Mapped[str | None] = mapped_column(String(40), nullable=True)  # nomor resi, once shipped
    # total = subtotal + delivery_fee (ongkos kirim) + service_fee (biaya layanan)
    #         - discount (voucher on goods) - shipping_discount (gratis ongkir)
    subtotal: Mapped[int] = mapped_column(Integer)
    delivery_fee: Mapped[int] = mapped_column(Integer, default=0)
    service_fee: Mapped[int] = mapped_column(Integer, default=0)
    discount: Mapped[int] = mapped_column(Integer, default=0)
    shipping_discount: Mapped[int] = mapped_column(Integer, default=0)
    total: Mapped[int] = mapped_column(Integer)
    voucher_code: Mapped[str | None] = mapped_column(String(40), nullable=True)
    payment_method: Mapped[str] = mapped_column(String(30))  # BANK_TRANSFER|EWALLET|CARD|COD
    placed_at: Mapped[datetime] = mapped_column(default=utcnow, index=True)
    payment_due_at: Mapped[datetime | None] = mapped_column(nullable=True)  # virtual account deadline
    shipped_at: Mapped[datetime | None] = mapped_column(nullable=True)  # handed to the courier
    eta_at: Mapped[datetime | None] = mapped_column(nullable=True)  # estimated arrival
    delivered_at: Mapped[datetime | None] = mapped_column(nullable=True)  # courier marked delivered
    completed_at: Mapped[datetime | None] = mapped_column(nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(nullable=True)
    cancellation_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    delivery_address: Mapped[str] = mapped_column(String(255), default="")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    items: Mapped[list[OrderItem]] = relationship(
        back_populates="order", lazy="selectin", order_by="OrderItem.position, OrderItem.id")
    events: Mapped[list[OrderEvent]] = relationship(
        back_populates="order", lazy="selectin", order_by="OrderEvent.occurred_at"
    )


class OrderItem(Base):
    """One order line (produk). ``variant`` is shown next to the name, e.g. "Hitam, 42"."""

    __tablename__ = "order_items"

    id: Mapped[str] = id_column("itm")
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    position: Mapped[int] = mapped_column(Integer, default=0)  # display order within the order
    name: Mapped[str] = mapped_column(String(160))
    variant: Mapped[str | None] = mapped_column(String(80), nullable=True)
    sku: Mapped[str | None] = mapped_column(String(60), nullable=True)
    category: Mapped[str] = mapped_column(String(30), default="lainnya")  # see ITEM_CATEGORIES (UI thumbnails)
    quantity: Mapped[int] = mapped_column(Integer, default=1)
    unit_price: Mapped[int] = mapped_column(Integer)
    notes: Mapped[str | None] = mapped_column(String(255), nullable=True)

    order: Mapped[Order] = relationship(back_populates="items")


class OrderEvent(Base):
    __tablename__ = "order_events"

    id: Mapped[str] = id_column("oev")
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    event_type: Mapped[str] = mapped_column(String(40))  # see OrderEventType
    description: Mapped[str] = mapped_column(String(255))  # Indonesian, shown when a UI has no label for the code
    actor: Mapped[str] = mapped_column(String(30), default="system")
    occurred_at: Mapped[datetime] = mapped_column(default=utcnow)

    order: Mapped[Order] = relationship(back_populates="events")


class DeliveryEvidence(Base):
    """Proof of delivery recorded by the courier. GPS distance and confirmation are risk signals (staff only)."""

    __tablename__ = "delivery_evidence"

    id: Mapped[str] = id_column("dev")
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    photo_available: Mapped[bool] = mapped_column(Boolean, default=False)
    photo_ref: Mapped[str | None] = mapped_column(String(255), nullable=True)
    distance_from_address_m: Mapped[int | None] = mapped_column(Integer, nullable=True)
    recipient_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    recipient_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    courier_note: Mapped[str | None] = mapped_column(String(255), nullable=True)
    recorded_at: Mapped[datetime] = mapped_column(default=utcnow)


class Payment(Base, TimestampMixin):
    __tablename__ = "payments"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    order_id: Mapped[str | None] = mapped_column(ForeignKey("orders.id"), nullable=True, index=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    amount: Mapped[int] = mapped_column(Integer)
    method: Mapped[str] = mapped_column(String(30))  # BANK_TRANSFER|EWALLET|CARD (COD orders have no payment row)
    # PENDING (VA waiting) | CAPTURED | FAILED | REFUNDED | PARTIALLY_REFUNDED | REVERSED (duplicate charge)
    # | VOIDED (order cancelled before payment) | EXPIRED (VA not paid in time)
    status: Mapped[str] = mapped_column(String(30))
    provider_ref: Mapped[str] = mapped_column(String(80))
    va_number: Mapped[str | None] = mapped_column(String(40), nullable=True)  # BANK_TRANSFER virtual account
    captured_at: Mapped[datetime | None] = mapped_column(nullable=True)
    refunded_amount: Mapped[int] = mapped_column(Integer, default=0)


class Refund(Base, TimestampMixin):
    __tablename__ = "refunds"

    id: Mapped[str] = id_column("rfd")
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    payment_id: Mapped[str | None] = mapped_column(ForeignKey("payments.id"), nullable=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    amount: Mapped[int] = mapped_column(Integer)
    # WRONG_ITEM|MISSING_ITEM|DAMAGED_ITEM|NOT_AS_DESCRIBED|NOT_RECEIVED (claims), CANCELLATION, DUPLICATE_CHARGE
    reason_code: Mapped[str] = mapped_column(String(40))
    reason_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    # PENDING_APPROVAL|APPROVED|COMPLETED|REJECTED|FAILED
    status: Mapped[str] = mapped_column(String(30), index=True)
    method: Mapped[str] = mapped_column(String(30), default="ORIGINAL_PAYMENT")  # ORIGINAL_PAYMENT|WALLET_CREDIT
    requested_by_type: Mapped[str] = mapped_column(String(20))  # ai|agent|supervisor|system
    requested_by_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    approved_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    policy_version: Mapped[str | None] = mapped_column(String(80), nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String(160), unique=True)
    conversation_id: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    case_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # Claimed lines: [{item_id, name, quantity (claimed quantity), amount}]; empty for whole-order refunds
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
    merchant_ids: Mapped[list[Any]] = mapped_column(default=list)  # empty = all stores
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
    policy_key: Mapped[str] = mapped_column(String(40), index=True)  # refund|cancellation|payment
    version_label: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(20), default="INACTIVE")  # ACTIVE|INACTIVE|DRAFT
    rules: Mapped[dict[str, Any]] = mapped_column(default=dict)
    linked_document_slug: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    approved_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    effective_from: Mapped[datetime] = mapped_column(default=utcnow)
