"""Ordering for both verticals: pricing, option validation, vouchers and order creation (catalog → cart → checkout).

Pure parts (no database) are shared by the API, the seed data and the simulator: ``service_fee``,
``food_delivery_fee``, ``food_eta_minutes``, ``shipping_options``, ``validate_options``, ``split_proportionally``,
``voucher_amounts``, ``store_estimates`` and ``is_open``. The coroutines work in the caller's transaction:

* ``quote`` prices a cart (never blocked by an invalid voucher: it is reported with the failed condition and a
  REJECTED ``VoucherAttempt`` is recorded so the AI can explain it later);
* ``create_orders`` writes one order per store group (lines, events, payments, stock, voucher use), idempotent
  per customer by ``client_request_id``; every order it creates is ``simulated`` (the demo simulator moves it);
* ``pay_order`` / ``cancel_unpaid`` are the buyer's own actions on a virtual-account order.

Pricing — MARKET (per store): goods subtotal + the chosen logistics option (Reguler Rp12.000, YES Rp24.000,
Ekonomi Rp9.000, Same Day Rp30.000 for the same city only) + service fee Rp1.000. FOOD (one restaurant):
subtotal + delivery fee (Rp8.000 for the first 3 km, + Rp2.500 per started km above, max Rp25.000) + service fee
Rp2.000. Goods vouchers (FIXED / PERCENT) apply to the combined goods subtotal of the stores they are valid for
and are split proportionally over those orders; FREE_DELIVERY vouchers cover shipping fees up to their maximum.

Errors are ``CheckoutError(code, message, status, details)`` where ``status`` is the HTTP status to answer: 400
for a malformed request, 409 for a conflict with the current state (stock, availability, payment deadline),
422 for a business rule (unknown store/product, options, shipping option, payment method, voucher). Order
state problems on pay / cancel raise ``commerce.OrderStateError`` (409), like ``confirm_receipt``.
"""

from __future__ import annotations

import math
import re
import secrets
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain import commerce, policy
from app.models import (
    Courier,
    CourierKind,
    Customer,
    Merchant,
    Order,
    OrderEvent,
    OrderEventType,
    OrderItem,
    OrderStatus,
    Payment,
    Product,
    Vertical,
    Voucher,
    VoucherAttempt,
)

MARKET_SERVICE_FEE = 1_000  # biaya layanan per order
FOOD_SERVICE_FEE = 2_000
FOOD_DELIVERY_BASE_FEE = 8_000  # covers the first FOOD_DELIVERY_BASE_KM
FOOD_DELIVERY_BASE_KM = 3
FOOD_DELIVERY_FEE_PER_KM = 2_500  # every started kilometre above the base distance
FOOD_DELIVERY_MAX_FEE = 25_000
FOOD_MINUTES_PER_KM = 3  # driver travel time used for the ETA
SAME_DAY_HOURS = 6  # Same Day parcels arrive within this many hours

MAX_GROUPS = 10
MAX_LINES_PER_GROUP = 30
MAX_QUANTITY = 99
MAX_ITEM_NOTE = 255
MAX_ORDER_NOTE = 500
MAX_ADDRESS = 255
MAX_REQUEST_ID = 80
REJECTION_DEDUP_MINUTES = 10  # an identical rejected voucher attempt is recorded once per this window

PAYMENT_METHODS: dict[str, tuple[str, ...]] = {
    Vertical.MARKET: ("EWALLET", "CARD", "BANK_TRANSFER", "COD"),
    Vertical.FOOD: ("EWALLET", "CARD", "COD"),  # COD = "Tunai" (cash to the driver); no virtual account for food
}
CAPTURED_METHODS = ("EWALLET", "CARD")  # charged at checkout; BANK_TRANSFER waits for the VA, COD is never captured
PAYMENT_LABELS = {"EWALLET": "dompet digital", "CARD": "kartu kredit/debit", "BANK_TRANSFER": "Virtual Account"}


@dataclass(frozen=True)
class ShippingService:
    fee: int
    min_days: int
    max_days: int
    label_id: str
    label_en: str
    same_city_only: bool = False


# Logistics services by ``Courier.service`` (the courier rows carry the company: Kilat Kirim = Reguler, …).
SHIPPING_SERVICES: dict[str, ShippingService] = {
    "Reguler": ShippingService(12_000, 2, 4, "2-4 hari", "2-4 days"),
    "YES": ShippingService(24_000, 1, 1, "1 hari", "1 day"),
    "Ekonomi": ShippingService(9_000, 4, 7, "4-7 hari", "4-7 days"),
    "Same Day": ShippingService(30_000, 0, 0, "Hari ini", "Today", same_city_only=True),
}
DEFAULT_SHIPPING_SERVICE = "Reguler"


class CheckoutError(Exception):
    """A cart or checkout request that cannot be fulfilled; ``status`` is the HTTP status the API answers."""

    def __init__(self, code: str, message: str, *, status: int | None = None,
                 details: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status if status is not None else ERROR_STATUS.get(code, 422)
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "details": self.details}


ERROR_STATUS: dict[str, int] = {
    # 400: the request itself is malformed
    "invalid_request": 400, "invalid_vertical": 400, "empty_cart": 400, "duplicate_store": 400,
    "missing_request_id": 400,
    # 409: conflicts with the current state
    "product_unavailable": 409, "out_of_stock": 409, "payment_expired": 409,
    # 422: business rules
    "store_not_found": 422, "product_not_found": 422, "vertical_mismatch": 422, "multiple_restaurants": 422,
    "invalid_option": 422, "option_required": 422, "invalid_shipping_option": 422,
    "payment_method_not_allowed": 422, "voucher_invalid": 422,
}


def _fail(code: str, message: str, **details: Any) -> CheckoutError:
    return CheckoutError(code, message, details=details)


# ------------------------------------------------------------------------------------------------
# Pure pricing helpers
# ------------------------------------------------------------------------------------------------
def service_fee(vertical: str) -> int:
    return FOOD_SERVICE_FEE if vertical == Vertical.FOOD else MARKET_SERVICE_FEE


def food_delivery_fee(distance_km: float | None) -> int:
    """Rp8.000 for the first 3 km, + Rp2.500 per started km above, at most Rp25.000 (e.g. 5 km = Rp13.000)."""
    extra_km = max(0, math.ceil(round(float(distance_km or 0) - FOOD_DELIVERY_BASE_KM, 3)))
    return min(FOOD_DELIVERY_MAX_FEE, FOOD_DELIVERY_BASE_FEE + FOOD_DELIVERY_FEE_PER_KM * extra_km)


def food_eta_minutes(prep_minutes: int | None, distance_km: float | None) -> int:
    """Minutes from checkout to arrival: preparation time + about 3 minutes per km of driving."""
    return int(prep_minutes or 0) + math.ceil(round(float(distance_km or 0) * FOOD_MINUTES_PER_KM, 3))


def market_eta(placed_at: datetime, service: str) -> datetime:
    """Estimated arrival of a parcel: the end of the service's delivery range (Same Day: within 6 hours)."""
    s = SHIPPING_SERVICES.get(service, SHIPPING_SERVICES[DEFAULT_SHIPPING_SERVICE])
    if s.max_days == 0:
        return placed_at + timedelta(hours=SAME_DAY_HOURS)
    return placed_at + timedelta(days=s.max_days)


@dataclass
class ShippingOption:
    """One logistics option of a store group (market checkout)."""

    courier_id: str
    name: str
    service: str
    code: str
    fee: int
    eta_label: str
    min_days: int
    max_days: int

    def to_dict(self) -> dict[str, Any]:
        return {"courier_id": self.courier_id, "name": self.name, "service": self.service, "code": self.code,
                "fee": self.fee, "eta_label": self.eta_label, "eta_days": [self.min_days, self.max_days]}


def shipping_options(couriers: Iterable[Courier], *, merchant_city: str | None, customer_city: str | None,
                     lang: str = "id") -> list[ShippingOption]:
    """Logistics options for a store, cheapest first (Same Day only when store and buyer share a city)."""
    same_city = bool(merchant_city and customer_city and merchant_city.strip().casefold()
                     == customer_city.strip().casefold())
    out: list[ShippingOption] = []
    for c in couriers:
        service = SHIPPING_SERVICES.get(c.service)
        if (getattr(c, "kind", None) or CourierKind.LOGISTICS) != CourierKind.LOGISTICS or service is None:
            continue
        if service.same_city_only and not same_city:
            continue
        out.append(ShippingOption(courier_id=c.id, name=c.name, service=c.service, code=c.code, fee=service.fee,
                                  eta_label=service.label_id if lang == "id" else service.label_en,
                                  min_days=service.min_days, max_days=service.max_days))
    return sorted(out, key=lambda o: (o.fee, o.courier_id))


def default_shipping_option(options: Sequence[ShippingOption]) -> ShippingOption | None:
    return next((o for o in options if o.service == DEFAULT_SHIPPING_SERVICE), options[0] if options else None)


def store_estimates(merchant: Merchant) -> dict[str, int | None]:
    """Card estimates: {delivery_fee_estimate, eta_minutes_estimate} (food: from distance and prep time; market:
    the default Reguler fee and no minute estimate)."""
    if (getattr(merchant, "vertical", None) or Vertical.MARKET) == Vertical.FOOD:
        return {"delivery_fee_estimate": food_delivery_fee(merchant.distance_km),
                "eta_minutes_estimate": food_eta_minutes(merchant.prep_minutes, merchant.distance_km)}
    return {"delivery_fee_estimate": SHIPPING_SERVICES[DEFAULT_SHIPPING_SERVICE].fee, "eta_minutes_estimate": None}


_HOURS = re.compile(r"^\s*(\d{1,2})[.:](\d{2})\s*[-–—]\s*(\d{1,2})[.:](\d{2})\s*$")


def is_open(open_hours: str | None, now: datetime | None = None) -> bool | None:
    """Whether a store with ``open_hours`` like "08.00–22.00" (WIB) is open at ``now``; None when unknown.
    Ranges past midnight ("16.00–02.00") and "24.00" are understood."""
    m = _HOURS.match(open_hours or "")
    if not m:
        return None
    start = int(m[1]) * 60 + int(m[2])
    end = int(m[3]) * 60 + int(m[4])
    wib = (now or commerce.now_utc()) + timedelta(hours=7)
    minute = wib.hour * 60 + wib.minute
    if start == end:
        return True
    if start < end:
        return start <= minute < end
    return minute >= start or minute < end


def split_proportionally(amount: int, weights: Sequence[int]) -> list[int]:
    """Split an integer amount over weights (largest remainder; ties go to the earlier weight). The amount is
    capped at the sum of the weights and no share exceeds its weight."""
    total = sum(max(0, w) for w in weights)
    if amount <= 0 or total <= 0:
        return [0] * len(weights)
    amount = min(amount, total)
    shares = [amount * max(0, w) // total for w in weights]
    rest = amount - sum(shares)
    order = sorted(range(len(weights)), key=lambda i: (-(amount * max(0, weights[i]) % total), i))
    for i in order[:rest]:
        shares[i] += 1
    return shares


def voucher_amounts(voucher: Voucher, *, goods_subtotal: int, shipping_fee: int) -> tuple[int, int]:
    """(discount on goods, shipping discount) a valid voucher gives for these amounts."""
    kind = voucher.discount_type
    if kind == "FREE_DELIVERY":
        cap = voucher.max_discount if voucher.max_discount is not None else voucher.discount_value
        return 0, (min(shipping_fee, cap) if cap and cap > 0 else shipping_fee)
    if kind == "PERCENT":
        discount = goods_subtotal * int(voucher.discount_value) // 100
        if voucher.max_discount is not None:
            discount = min(discount, voucher.max_discount)
        return min(discount, goods_subtotal), 0
    return min(int(voucher.discount_value), goods_subtotal), 0  # FIXED


# ------------------------------------------------------------------------------------------------
# Options (variants, levels, add-ons)
# ------------------------------------------------------------------------------------------------
@dataclass
class ChosenOptions:
    """Validated options of one cart line."""

    variant: str | None  # human summary, e.g. "Hitam, 42" or "Level 3, + Telur ceplok"
    addon_price: int  # added to the product price per unit
    selections: dict[str, list[str]] = field(default_factory=dict)  # group name -> chosen labels


def _values(group: Mapping[str, Any]) -> list[tuple[str, int]]:
    out: list[tuple[str, int]] = []
    for v in group.get("values") or []:
        if isinstance(v, Mapping):
            out.append((str(v.get("label", "")), int(v.get("price") or 0)))
        else:
            out.append((str(v), 0))
    return out


def _as_labels(raw: Any, group: str) -> list[str]:
    if raw is None:
        return []
    items = [raw] if isinstance(raw, str) else raw
    if not isinstance(items, list | tuple) or not all(isinstance(x, str) for x in items):
        raise _fail("invalid_option", f"Option '{group}' must be a text value or a list of text values", group=group)
    labels: list[str] = []
    for x in items:
        x = x.strip()
        if x and x.casefold() not in {y.casefold() for y in labels}:
            labels.append(x)
    return labels


def validate_options(groups: Sequence[Mapping[str, Any]] | None, chosen: Mapping[str, Any] | None, *,
                     product_id: str | None = None) -> ChosenOptions:
    """Check the chosen options of a product (required groups, allowed values, single vs multi choice, max) and
    price the add-ons. ``chosen`` = {group name: label | [labels]} (group names and labels match case-insensitively).
    Raises CheckoutError ``invalid_option`` / ``option_required``."""
    groups = list(groups or [])
    chosen = dict(chosen or {})
    if not all(isinstance(k, str) for k in chosen):
        raise _fail("invalid_option", "Option names must be text", product_id=product_id)
    by_name = {str(g.get("name", "")).casefold(): g for g in groups}
    unknown = [k for k in chosen if k.strip().casefold() not in by_name]
    if unknown:
        raise _fail("invalid_option", f"Unknown option '{unknown[0]}'", product_id=product_id, group=unknown[0],
                    allowed=[g.get("name") for g in groups])
    picked = {k.strip().casefold(): v for k, v in chosen.items()}
    parts: list[str] = []
    addon = 0
    selections: dict[str, list[str]] = {}
    for g in groups:
        name = str(g.get("name", ""))
        allowed = {label.casefold(): (label, price) for label, price in _values(g)}
        labels = _as_labels(picked.get(name.casefold()), name)
        multi = bool(g.get("multi"))
        if not multi and len(labels) > 1:
            raise _fail("invalid_option", f"Choose one value for '{name}'", product_id=product_id, group=name)
        limit = g.get("max")
        if multi and isinstance(limit, int) and len(labels) > limit:
            raise _fail("invalid_option", f"Choose at most {limit} values for '{name}'", product_id=product_id,
                        group=name, max=limit)
        for label in labels:
            if label.casefold() not in allowed:
                raise _fail("invalid_option", f"'{label}' is not a choice of '{name}'", product_id=product_id,
                            group=name, value=label, allowed=[v for v, _ in _values(g)])
        picked_labels = {label.casefold() for label in labels}
        resolved = [label for label, _ in _values(g) if label.casefold() in picked_labels]  # menu order
        addon += sum(price for label, price in _values(g) if label.casefold() in picked_labels)
        if g.get("required") and not resolved:
            raise _fail("option_required", f"Choose '{name}'", product_id=product_id, group=name,
                        allowed=[v for v, _ in _values(g)])
        if resolved:
            selections[name] = resolved
            parts.extend(f"+ {label}" if multi else label for label in resolved)
    variant = ", ".join(parts)[:80] or None
    return ChosenOptions(variant=variant, addon_price=addon, selections=selections)


def line_sku(base_sku: str | None, variant: str | None) -> str | None:
    """Market line SKU: the product SKU + a short suffix per chosen value ("ARK-SWIFT-HITA-42")."""
    if not base_sku:
        return None
    if not variant:
        return base_sku
    suffix = "-".join(re.sub(r"[^0-9A-Za-z]", "", part)[:4].upper() for part in variant.split(","))
    return f"{base_sku}-{suffix}"[:60]


# ------------------------------------------------------------------------------------------------
# Request
# ------------------------------------------------------------------------------------------------
@dataclass
class CartItem:
    product_id: str
    quantity: int = 1
    options: dict[str, Any] = field(default_factory=dict)  # {group: label | [labels]}
    notes: str | None = None  # food: note for the restaurant ("tanpa sambal")


@dataclass
class CartGroup:
    merchant_id: str
    items: list[CartItem]
    shipping_option: str | None = None  # market: courier id of the chosen logistics option


@dataclass
class CheckoutRequest:
    """CheckoutIn (SPEC v2 §6) without the client_request_id (passed to ``create_orders`` separately)."""

    vertical: str
    groups: list[CartGroup]
    payment_method: str | None = None
    voucher_code: str | None = None
    address: str | None = None
    notes: str | None = None

    @classmethod
    def parse(cls, data: CheckoutRequest | Mapping[str, Any]) -> CheckoutRequest:
        """Validate the shape of a request (an API body as a dict, or an existing request)."""
        if isinstance(data, CheckoutRequest):
            return data
        if not isinstance(data, Mapping):
            raise _fail("invalid_request", "The checkout body must be an object")
        vertical = str(data.get("vertical") or "").strip().upper()
        if vertical not in Vertical.ALL:
            raise _fail("invalid_vertical", "vertical must be MARKET or FOOD", allowed=list(Vertical.ALL))
        raw_groups = data.get("groups")
        if not isinstance(raw_groups, list) or not raw_groups:
            raise _fail("empty_cart", "The cart is empty")
        if len(raw_groups) > MAX_GROUPS:
            raise _fail("invalid_request", f"At most {MAX_GROUPS} stores per checkout", max=MAX_GROUPS)
        groups: list[CartGroup] = []
        for g in raw_groups:
            if not isinstance(g, Mapping) or not isinstance(g.get("merchant_id"), str):
                raise _fail("invalid_request", "Every group needs a merchant_id")
            raw_items = g.get("items")
            if not isinstance(raw_items, list) or not raw_items:
                raise _fail("empty_cart", "Every store group needs at least one item", merchant_id=g["merchant_id"])
            if len(raw_items) > MAX_LINES_PER_GROUP:
                raise _fail("invalid_request", f"At most {MAX_LINES_PER_GROUP} lines per store",
                            merchant_id=g["merchant_id"])
            items = [_parse_item(i) for i in raw_items]
            option = g.get("shipping_option")
            if option is not None and not isinstance(option, str):
                raise _fail("invalid_request", "shipping_option must be a courier id")
            groups.append(CartGroup(merchant_id=g["merchant_id"].strip().upper(), items=items,
                                    shipping_option=option.strip().upper() if option else None))
        method = data.get("payment_method")
        if method is not None and not isinstance(method, str):
            raise _fail("invalid_request", "payment_method must be text")
        code = data.get("voucher_code")
        if code is not None and not isinstance(code, str):
            raise _fail("invalid_request", "voucher_code must be text")
        address, notes = data.get("address"), data.get("notes")
        for name, value, limit in (("address", address, MAX_ADDRESS), ("notes", notes, MAX_ORDER_NOTE)):
            if value is not None and (not isinstance(value, str) or len(value) > limit):
                raise _fail("invalid_request", f"{name} must be text of at most {limit} characters", field=name)
        return cls(vertical=vertical, groups=groups, payment_method=(method.strip().upper() or None) if method else None,
                   voucher_code=(code.strip().upper() or None) if code else None,
                   address=(address.strip() or None) if address else None,
                   notes=(notes.strip() or None) if notes else None)


def _parse_item(raw: Any) -> CartItem:
    if not isinstance(raw, Mapping) or not isinstance(raw.get("product_id"), str) or not raw["product_id"].strip():
        raise _fail("invalid_request", "Every item needs a product_id")
    qty = raw.get("quantity", 1)
    if isinstance(qty, bool) or not isinstance(qty, int) or not 1 <= qty <= MAX_QUANTITY:
        raise _fail("invalid_request", f"quantity must be a whole number from 1 to {MAX_QUANTITY}",
                    product_id=raw["product_id"])
    options = raw.get("options") or {}
    if not isinstance(options, Mapping):
        raise _fail("invalid_option", "options must be an object {group: value}", product_id=raw["product_id"])
    notes = raw.get("notes")
    if notes is not None and (not isinstance(notes, str) or len(notes) > MAX_ITEM_NOTE):
        raise _fail("invalid_request", f"notes must be text of at most {MAX_ITEM_NOTE} characters",
                    product_id=raw["product_id"])
    return CartItem(product_id=raw["product_id"].strip().upper(), quantity=qty, options=dict(options),
                    notes=(notes.strip() or None) if notes else None)


# ------------------------------------------------------------------------------------------------
# Quote
# ------------------------------------------------------------------------------------------------
@dataclass
class QuoteLine:
    product: Product
    quantity: int
    unit_price: int  # product price + chosen add-ons
    variant: str | None
    selections: dict[str, list[str]]
    notes: str | None
    sku: str | None

    @property
    def amount(self) -> int:
        return self.unit_price * self.quantity

    def to_dict(self) -> dict[str, Any]:
        return {"product_id": self.product.id, "name": self.product.name, "variant": self.variant,
                "quantity": self.quantity, "unit_price": self.unit_price, "amount": self.amount, "notes": self.notes,
                "category": self.product.category, "options": self.selections}


@dataclass
class QuoteGroup:
    merchant: Merchant
    lines: list[QuoteLine]
    shipping_fee: int
    service_fee: int
    eta_at: datetime | None
    shipping_options: list[ShippingOption] = field(default_factory=list)  # market
    shipping: ShippingOption | None = None  # the chosen market option
    discount: int = 0  # this order's share of a goods voucher
    shipping_discount: int = 0  # this order's share of a free-delivery voucher

    @property
    def subtotal(self) -> int:
        return sum(line.amount for line in self.lines)

    @property
    def total(self) -> int:
        return self.subtotal + self.shipping_fee + self.service_fee - self.discount - self.shipping_discount

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "merchant": store_summary(self.merchant), "items": [line.to_dict() for line in self.lines],
            "subtotal": self.subtotal, "shipping_fee": self.shipping_fee, "service_fee": self.service_fee,
            "discount": self.discount, "shipping_discount": self.shipping_discount, "total": self.total,
            "eta_at": self.eta_at.isoformat() if self.eta_at else None,
        }
        if self.merchant.vertical != Vertical.FOOD:
            out["shipping_options"] = [o.to_dict() for o in self.shipping_options]
            out["shipping_option"] = self.shipping.courier_id if self.shipping else None
        return out


@dataclass
class VoucherResult:
    code: str
    valid: bool
    failed_condition: str | None  # a VoucherCheck condition, or NOT_FOUND
    discount: int  # goods discount over the whole checkout
    shipping_discount: int
    message: str  # localised explanation (the failed condition's detail when invalid)
    title: str | None = None
    discount_type: str | None = None
    vertical: str | None = None
    basis_subtotal: int = 0  # goods subtotal the voucher was evaluated on (its eligible stores)
    merchant_id: str | None = None  # first eligible store (VoucherAttempt.merchant_id)
    conditions: list[dict[str, Any]] = field(default_factory=list)
    voucher: Voucher | None = field(default=None, repr=False)

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "valid": self.valid, "failed_condition": self.failed_condition,
                "discount": self.discount, "shipping_discount": self.shipping_discount, "message": self.message,
                "title": self.title, "discount_type": self.discount_type, "vertical": self.vertical,
                "conditions": self.conditions}


@dataclass
class Quote:
    vertical: str
    customer_id: str
    payment_method: str | None
    groups: list[QuoteGroup]
    voucher: VoucherResult | None
    address: str
    notes: str | None
    lang: str = "id"

    @property
    def payment_methods(self) -> tuple[str, ...]:
        return PAYMENT_METHODS[self.vertical]

    @property
    def totals(self) -> dict[str, int]:
        return {"subtotal": sum(g.subtotal for g in self.groups),
                "shipping_fee": sum(g.shipping_fee for g in self.groups),
                "service_fee": sum(g.service_fee for g in self.groups),
                "discount": sum(g.discount for g in self.groups),
                "shipping_discount": sum(g.shipping_discount for g in self.groups),
                "total": sum(g.total for g in self.groups)}

    def to_dict(self) -> dict[str, Any]:
        """The SPEC v2 Quote shape (``merchant`` is a short store summary; the API may swap in its StoreCard)."""
        return {"vertical": self.vertical, "groups": [g.to_dict() for g in self.groups],
                "voucher": self.voucher.to_dict() if self.voucher else None, "totals": self.totals,
                "payment_methods": list(self.payment_methods), "payment_method": self.payment_method}


def store_summary(m: Merchant) -> dict[str, Any]:
    return {"id": m.id, "vertical": m.vertical, "name": m.name, "badge": m.badge, "city": m.city,
            "rating": m.rating, "cuisine": m.cuisine, "prep_minutes": m.prep_minutes, "distance_km": m.distance_km,
            "open_hours": m.open_hours}


async def quote(db: AsyncSession, customer: Customer, request: CheckoutRequest | Mapping[str, Any], *,
                now: datetime | None = None, lang: str = "id", record_attempts: bool = True) -> Quote:
    """Price a cart. Raises CheckoutError for anything that would make the checkout fail, except an invalid
    voucher: that is reported in ``Quote.voucher`` (valid=false + failed condition) and, unless
    ``record_attempts`` is False, recorded as a REJECTED VoucherAttempt (once per 10 minutes per outcome)."""
    req = CheckoutRequest.parse(request)
    now = now or commerce.now_utc()
    lang = "id" if lang == "id" else "en"
    if req.payment_method is not None and req.payment_method not in PAYMENT_METHODS[req.vertical]:
        raise _fail("payment_method_not_allowed", f"{req.payment_method} is not available for {req.vertical} orders",
                    allowed=list(PAYMENT_METHODS[req.vertical]))
    if req.vertical == Vertical.FOOD and len(req.groups) > 1:
        raise _fail("multiple_restaurants", "A food order holds items from one restaurant only")
    seen: set[str] = set()
    for g in req.groups:
        if g.merchant_id in seen:
            raise _fail("duplicate_store", "Each store may appear only once in a checkout", merchant_id=g.merchant_id)
        seen.add(g.merchant_id)
    merchants = await commerce.get_merchants(db, seen)
    products = await commerce.get_products(db, (i.product_id for g in req.groups for i in g.items))
    couriers: list[Courier] = []
    if req.vertical == Vertical.MARKET:
        couriers = list((await db.execute(select(Courier).where(Courier.kind == CourierKind.LOGISTICS)
                                          .order_by(Courier.id))).scalars())
    groups = [_price_group(g, req.vertical, merchants, products, couriers, customer, now, lang) for g in req.groups]
    result = Quote(vertical=req.vertical, customer_id=customer.id, payment_method=req.payment_method, groups=groups,
                   voucher=None, address=(req.address or customer.default_address or "")[:MAX_ADDRESS],
                   notes=req.notes, lang=lang)
    if req.voucher_code:
        result.voucher = await _apply_voucher(db, customer, req, groups, now, lang)
        if record_attempts and not result.voucher.valid and result.voucher.voucher is not None:
            await _record_attempt(db, customer.id, result.voucher, req, status="REJECTED", order_id=None, now=now)
    return result


def _price_group(g: CartGroup, vertical: str, merchants: Mapping[str, Merchant], products: Mapping[str, Product],
                 couriers: Sequence[Courier], customer: Customer, now: datetime, lang: str) -> QuoteGroup:
    merchant = merchants.get(g.merchant_id)
    if merchant is None:
        raise _fail("store_not_found", f"Store {g.merchant_id} was not found", merchant_id=g.merchant_id)
    if (merchant.vertical or Vertical.MARKET) != vertical:
        raise _fail("vertical_mismatch", f"{merchant.name} is not a {vertical} store", merchant_id=merchant.id)
    lines: list[QuoteLine] = []
    wanted: dict[str, int] = {}
    for item in g.items:
        product = products.get(item.product_id)
        if product is None or product.merchant_id != merchant.id:
            raise _fail("product_not_found", f"Product {item.product_id} is not sold by {merchant.name}",
                        product_id=item.product_id, merchant_id=merchant.id)
        if product.vertical != vertical:
            raise _fail("vertical_mismatch", f"{product.name} is not a {vertical} product", product_id=product.id)
        if not product.available:
            raise _fail("product_unavailable", f"{product.name} is not available right now", product_id=product.id)
        chosen = validate_options(product.options, item.options, product_id=product.id)
        wanted[product.id] = wanted.get(product.id, 0) + item.quantity
        if product.stock is not None and wanted[product.id] > product.stock:
            raise _fail("out_of_stock", f"Only {product.stock} left of {product.name}", product_id=product.id,
                        stock=product.stock, requested=wanted[product.id])
        lines.append(QuoteLine(product=product, quantity=item.quantity, unit_price=product.price + chosen.addon_price,
                               variant=chosen.variant, selections=chosen.selections, notes=item.notes,
                               sku=line_sku(product.sku, chosen.variant) if vertical == Vertical.MARKET else None))
    if vertical == Vertical.FOOD:
        return QuoteGroup(merchant=merchant, lines=lines, shipping_fee=food_delivery_fee(merchant.distance_km),
                          service_fee=FOOD_SERVICE_FEE,
                          eta_at=now + timedelta(minutes=food_eta_minutes(merchant.prep_minutes, merchant.distance_km)))
    options = shipping_options(couriers, merchant_city=merchant.city, customer_city=customer.city, lang=lang)
    if g.shipping_option:
        chosen_option = next((o for o in options if o.courier_id == g.shipping_option), None)
        if chosen_option is None:
            raise _fail("invalid_shipping_option", f"Shipping option {g.shipping_option} is not available for "
                        f"{merchant.name}", merchant_id=merchant.id,
                        allowed=[o.courier_id for o in options])
    else:
        chosen_option = default_shipping_option(options)
    if chosen_option is None:
        raise _fail("invalid_shipping_option", f"No shipping option for {merchant.name}", merchant_id=merchant.id)
    return QuoteGroup(merchant=merchant, lines=lines, shipping_fee=chosen_option.fee, service_fee=MARKET_SERVICE_FEE,
                      eta_at=market_eta(now, chosen_option.service), shipping_options=options,
                      shipping=chosen_option)


_VOUCHER_MESSAGES = {
    "id": {"not_found": "Voucher {code} tidak ditemukan", "goods": "Voucher {code} dipakai: hemat {amount}",
           "shipping": "Voucher {code} dipakai: potongan ongkir {amount}"},
    "en": {"not_found": "Voucher {code} was not found", "goods": "Voucher {code} applied: you save {amount}",
           "shipping": "Voucher {code} applied: {amount} off the delivery fee"},
}


async def voucher_uses(db: AsyncSession, customer_id: str, code: str) -> int:
    """How many times the customer has used a voucher (APPLIED attempts; RETURNED ones do not count)."""
    return int((await db.execute(select(func.count()).select_from(VoucherAttempt).where(
        VoucherAttempt.customer_id == customer_id, VoucherAttempt.voucher_code == code,
        VoucherAttempt.status == "APPLIED"))).scalar_one())


async def _apply_voucher(db: AsyncSession, customer: Customer, req: CheckoutRequest, groups: list[QuoteGroup],
                         now: datetime, lang: str) -> VoucherResult:
    code = req.voucher_code or ""
    texts = _VOUCHER_MESSAGES[lang]
    voucher = await commerce.get_voucher(db, code)
    if voucher is None:
        return VoucherResult(code=code, valid=False, failed_condition="NOT_FOUND", discount=0, shipping_discount=0,
                             message=texts["not_found"].format(code=code))
    eligible = [g for g in groups if not voucher.merchant_ids or g.merchant.id in voucher.merchant_ids]
    basis = eligible or groups
    subtotal = sum(g.subtotal for g in basis)
    stats = await commerce.customer_stats(db, customer)  # account-wide: "new user" = nothing delivered yet
    check = policy.evaluate_voucher(
        voucher, subtotal=subtotal, merchant_id=basis[0].merchant.id, payment_method=req.payment_method,
        customer_prior_orders=stats.delivered_count, customer_uses=await voucher_uses(db, customer.id, voucher.code),
        now=now, lang=lang, vertical=req.vertical)
    result = VoucherResult(code=voucher.code, valid=check.valid, failed_condition=check.failed_condition, discount=0,
                           shipping_discount=0, message="", title=voucher.title, discount_type=voucher.discount_type,
                           vertical=voucher.vertical, basis_subtotal=subtotal, merchant_id=basis[0].merchant.id,
                           conditions=check.conditions, voucher=voucher)
    if not check.valid:
        result.message = next(c["detail"] for c in check.conditions if c["condition"] == check.failed_condition)
        return result
    discount, shipping = voucher_amounts(voucher, goods_subtotal=subtotal,
                                         shipping_fee=sum(g.shipping_fee for g in eligible))
    for g, share in zip(eligible, split_proportionally(discount, [g.subtotal for g in eligible]), strict=True):
        g.discount = share
    for g, share in zip(eligible, split_proportionally(shipping, [g.shipping_fee for g in eligible]), strict=True):
        g.shipping_discount = share
    result.discount, result.shipping_discount = discount, shipping
    kind = "shipping" if voucher.discount_type == "FREE_DELIVERY" else "goods"
    result.message = texts[kind].format(code=voucher.code, amount=commerce.rupiah(shipping or discount))
    return result


async def _record_attempt(db: AsyncSession, customer_id: str, v: VoucherResult, req: CheckoutRequest, *,
                          status: str, order_id: str | None, now: datetime) -> VoucherAttempt | None:
    """Write a VoucherAttempt (REJECTED ones are not repeated for the same outcome within 10 minutes)."""
    if status == "REJECTED":
        last = (await db.execute(
            select(VoucherAttempt).where(VoucherAttempt.customer_id == customer_id,
                                         VoucherAttempt.voucher_code == v.code)
            .order_by(VoucherAttempt.attempted_at.desc()).limit(1))).scalar_one_or_none()
        if (last is not None and last.status == "REJECTED" and last.failure_reason == v.failed_condition
                and last.cart_subtotal == v.basis_subtotal and last.merchant_id == v.merchant_id
                and last.attempted_at >= now - timedelta(minutes=REJECTION_DEDUP_MINUTES)):
            return None
    attempt = VoucherAttempt(voucher_code=v.code, customer_id=customer_id, order_id=order_id,
                             merchant_id=v.merchant_id, vertical=req.vertical, cart_subtotal=v.basis_subtotal,
                             payment_method=req.payment_method, status=status,
                             failure_reason=v.failed_condition if status == "REJECTED" else None, attempted_at=now)
    db.add(attempt)
    await db.flush()
    return attempt


# ------------------------------------------------------------------------------------------------
# Order creation
# ------------------------------------------------------------------------------------------------
@dataclass
class CheckoutResult:
    orders: list[Order]
    created: bool  # False = the client_request_id was seen before: these are the orders of that checkout
    payments: dict[str, list[Payment]] = field(default_factory=dict)  # by order id
    quote: Quote | None = None  # only for a new checkout

    def to_dict(self) -> dict[str, Any]:
        """``{orders: [{order_id, status, vertical, total, payment: {method, status, va_number, due_at}}]}``."""
        out = []
        for o in self.orders:
            pay = commerce.payment_overview(o, self.payments.get(o.id, []))
            out.append({"order_id": o.id, "status": o.status, "vertical": o.vertical, "merchant_id": o.merchant_id,
                        "total": o.total,
                        "payment": {"method": pay["method"], "status": pay["status"], "va_number": pay["va_number"],
                                    "due_at": pay["due_at"].isoformat() if pay["due_at"] else None}})
        return {"orders": out, "created": self.created}


async def existing_checkout(db: AsyncSession, customer_id: str, client_request_id: str) -> list[Order]:
    """Orders already created by this customer's checkout request (in store-group order), or []."""
    return list((await db.execute(
        select(Order).where(Order.customer_id == customer_id, Order.client_request_id == client_request_id)
        .order_by(Order.placed_at, Order.id))).scalars())


async def _new_order_ids(db: AsyncSession, count: int) -> list[str]:
    """``count`` consecutive fresh ids ORD-6nnnnnn (7 digits, never colliding with the seeded ranges); consecutive,
    so the orders of one checkout sort in store-group order."""
    while True:
        base = secrets.randbelow(1_000_000 - count)
        ids = [f"ORD-6{base + i:06d}" for i in range(count)]
        if not (await db.execute(select(Order.id).where(Order.id.in_(ids)))).first():
            return ids


def va_number(order_id: str) -> str:
    """Virtual-account number of an order: bank prefix 880808 + the order digits (16 digits)."""
    return f"880808{int(re.sub(r'\D', '', order_id) or 0):010d}"


def created_description(vertical: str, method: str) -> str:
    if method == "COD":
        return "Pesanan dibuat — bayar tunai ke driver" if vertical == Vertical.FOOD else \
            "Pesanan dibuat — bayar di tempat (COD)"
    if method == "BANK_TRANSFER":
        return "Pesanan dibuat, menunggu pembayaran Virtual Account"
    return "Pesanan dibuat"


async def create_orders(db: AsyncSession, customer: Customer, request: CheckoutRequest | Mapping[str, Any], *,
                        client_request_id: str, now: datetime | None = None, lang: str = "id") -> CheckoutResult:
    """Place a checkout: one order per store group, in the caller's transaction (flushed, not committed).

    Idempotent per customer: a ``client_request_id`` seen before returns that checkout's orders
    (``created=False``) without re-validating the cart. EWALLET / CARD are captured (PAID); BANK_TRANSFER waits
    for its virtual account (AWAITING_PAYMENT, due after the payment rules' ``va_expiry_hours``); COD is PAID
    without a capture. Market stock is decremented atomically; the voucher's use is recorded once per checkout.
    Raises CheckoutError (an invalid voucher → ``voucher_invalid`` 422; a REJECTED attempt is flushed first, so
    callers that commit on errors keep it).
    """
    rid = (client_request_id or "").strip()
    if not rid or len(rid) > MAX_REQUEST_ID:
        raise _fail("missing_request_id", f"client_request_id is required (at most {MAX_REQUEST_ID} characters)")
    existing = await existing_checkout(db, customer.id, rid)
    if existing:
        payments = {o.id: await commerce.get_payments_for_order(db, o.id) for o in existing}
        return CheckoutResult(orders=existing, created=False, payments=payments)
    req = CheckoutRequest.parse(request)
    if req.payment_method is None:
        raise _fail("invalid_request", "payment_method is required", allowed=list(PAYMENT_METHODS[req.vertical]))
    now = now or commerce.now_utc()
    q = await quote(db, customer, req, now=now, lang=lang, record_attempts=False)
    v = q.voucher
    if v is not None and not v.valid:
        if v.voucher is not None:
            await _record_attempt(db, customer.id, v, req, status="REJECTED", order_id=None, now=now)
        raise CheckoutError("voucher_invalid", v.message, details={"code": v.code, "failed_condition":
                                                                   v.failed_condition})
    if v is not None:  # consume one use of the quota, guarded against a concurrent last use
        res = await db.execute(update(Voucher).where(
            Voucher.code == v.code, or_(Voucher.total_quota.is_(None), Voucher.used_count < Voucher.total_quota))
            .values(used_count=Voucher.used_count + 1))
        if res.rowcount != 1:
            raise CheckoutError("voucher_invalid", "Kuota voucher sudah habis" if lang == "id"
                                else "The voucher quota is used up", details={"code": v.code,
                                                                              "failed_condition": "QUOTA"})
    va_hours = int((await policy.load_rules(db, "payment")).rules["va_expiry_hours"])
    ids = await _new_order_ids(db, len(q.groups))
    orders = [await _create_order(db, customer, q, group, rid, order_id, now, va_hours)
              for group, order_id in zip(q.groups, ids, strict=True)]
    await db.flush()  # orders (with their lines and events) exist before their payment rows
    payments: dict[str, list[Payment]] = {}
    for order in orders:
        payment = _payment_for(order, now)
        payments[order.id] = [payment] if payment is not None else []
        db.add_all(payments[order.id])
    await db.flush()
    await _consume_stock(db, q)
    if v is not None:
        first = next((o for o in orders if o.voucher_code), orders[0])
        await _record_attempt(db, customer.id, v, req, status="APPLIED", order_id=first.id, now=now)
    return CheckoutResult(orders=orders, created=True, payments=payments, quote=q)


async def _create_order(db: AsyncSession, customer: Customer, q: Quote, group: QuoteGroup, rid: str, order_id: str,
                        now: datetime, va_hours: int) -> Order:
    method = q.payment_method or ""
    unpaid = method == "BANK_TRANSFER"
    voucher_code = q.voucher.code if q.voucher and (group.discount or group.shipping_discount) else None
    order = Order(
        id=order_id, customer_id=customer.id, merchant_id=group.merchant.id, vertical=q.vertical,
        courier_id=group.shipping.courier_id if group.shipping else None,
        status=OrderStatus.AWAITING_PAYMENT if unpaid else OrderStatus.PAID, simulated=True, client_request_id=rid,
        subtotal=group.subtotal, delivery_fee=group.shipping_fee, service_fee=group.service_fee,
        discount=group.discount, shipping_discount=group.shipping_discount, total=group.total,
        voucher_code=voucher_code, payment_method=method, placed_at=now,
        payment_due_at=now + timedelta(hours=va_hours) if unpaid else None, eta_at=group.eta_at,
        delivery_address=q.address, notes=q.notes,
    )
    order.items = [
        OrderItem(product_id=line.product.id, position=pos, name=line.product.name, variant=line.variant,
                  sku=line.sku, category=line.product.category, quantity=line.quantity, unit_price=line.unit_price,
                  notes=line.notes)
        for pos, line in enumerate(group.lines)
    ]
    events = [OrderEvent(event_type=OrderEventType.ORDER_CREATED, description=created_description(q.vertical, method),
                         actor="customer", occurred_at=now)]
    if method in CAPTURED_METHODS:
        events.append(OrderEvent(event_type=OrderEventType.PAYMENT_CONFIRMED,
                                 description=f"Pembayaran via {PAYMENT_LABELS[method]} berhasil", actor="system",
                                 occurred_at=now + timedelta(seconds=1)))
    order.events = events
    db.add(order)
    return order


def _payment_for(order: Order, now: datetime) -> Payment | None:
    """The order's payment row: captured e-wallet/card, pending virtual account, none for COD."""
    if order.payment_method == "COD":
        return None
    digits = order.id[4:]
    captured = order.payment_method in CAPTURED_METHODS
    return Payment(id=f"PAY-{digits}-1", order_id=order.id, customer_id=order.customer_id, amount=order.total,
                   method=order.payment_method, status="CAPTURED" if captured else "PENDING",
                   provider_ref=f"PSP-{digits}-1", captured_at=now if captured else None,
                   va_number=None if captured else va_number(order.id), created_at=now)


async def _consume_stock(db: AsyncSession, q: Quote) -> None:
    """Decrement market stock (guarded: never below zero) and count sales for both verticals."""
    wanted: dict[str, tuple[Product, int]] = {}
    for g in q.groups:
        for line in g.lines:
            product, qty = wanted.get(line.product.id, (line.product, 0))
            wanted[line.product.id] = (product, qty + line.quantity)
    for product_id, (product, qty) in wanted.items():
        stmt = update(Product).where(Product.id == product_id)
        if product.stock is not None:
            stmt = stmt.where(Product.stock >= qty).values(stock=Product.stock - qty,
                                                           sold_count=Product.sold_count + qty)
        else:
            stmt = stmt.values(sold_count=Product.sold_count + qty)
        if (await db.execute(stmt)).rowcount != 1:
            raise _fail("out_of_stock", f"{product.name} just sold out", product_id=product_id, requested=qty)


# ------------------------------------------------------------------------------------------------
# The buyer's own payment actions (virtual account)
# ------------------------------------------------------------------------------------------------
async def pay_order(db: AsyncSession, order: Order, *, actor_type: str = "customer", now: datetime | None = None,
                    ) -> Order:
    """Simulated virtual-account payment: AWAITING_PAYMENT → PAID with the VA payment captured.

    Raises commerce.OrderStateError for any other status and CheckoutError ``payment_expired`` (409) once the
    VA deadline has passed.
    """
    if order.status != OrderStatus.AWAITING_PAYMENT:
        raise commerce.OrderStateError(order.id, order.status, "pay")
    now = now or commerce.now_utc()
    if order.payment_due_at is not None and now > order.payment_due_at:
        raise _fail("payment_expired", "The virtual account has expired; the order will be cancelled",
                    order_id=order.id, due_at=order.payment_due_at.isoformat())
    payments = await commerce.get_payments_for_order(db, order.id)
    pending = next((p for p in payments if p.status == "PENDING"), None)
    if pending is None:
        digits, n = order.id[4:], len(payments) + 1
        pending = Payment(id=f"PAY-{digits}-{n}", order_id=order.id, customer_id=order.customer_id,
                          amount=order.total, method=order.payment_method, status="PENDING",
                          provider_ref=f"PSP-{digits}-{n}", created_at=now)
        db.add(pending)
    pending.status = "CAPTURED"
    pending.captured_at = now
    order.status = OrderStatus.PAID
    label = PAYMENT_LABELS.get(order.payment_method, order.payment_method)
    commerce.add_order_event(db, order, OrderEventType.PAYMENT_CONFIRMED, f"Pembayaran via {label} berhasil",
                             actor_type).occurred_at = now
    await db.flush()
    return order


async def cancel_unpaid(db: AsyncSession, order: Order, *, actor_type: str = "customer", actor_id: str | None = None,
                        reason: str = "Customer request") -> Order:
    """The buyer cancels an unpaid order directly: AWAITING_PAYMENT → CANCELLED, VA voided, nothing to refund,
    voucher returned. Any other status raises commerce.OrderStateError (paid orders go through the help chat)."""
    if order.status != OrderStatus.AWAITING_PAYMENT:
        raise commerce.OrderStateError(order.id, order.status, "cancel")
    rules = await policy.load_rules_for(db, "cancellation", commerce.order_vertical(order))
    order, _, _ = await commerce.cancel_order(db, order=order, reason=reason, actor_type=actor_type,
                                              actor_id=actor_id, policy_version=rules.label)
    return order
