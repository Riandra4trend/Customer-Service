"""Customer shop API: "Pesanan Saya" (order list + detail), receipt confirmation, complaints and profile, plus
ordering (SPEC v2 §6): vouchers, checkout quote, checkout, virtual-account payment, direct cancellation of an
unpaid order and the demo "advance" control.

Buyers only ever see their own data: an order that belongs to someone else answers 404, exactly like an
unknown order. Serializers live in ``app.services.shop``; pricing and order creation in
``app.domain.checkout``. Mutations commit before answering, are audited and publish ``order.updated``.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Path, Query
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import actor_of, require_customer
from app.core.errors import AppError, not_found
from app.core.ratelimit import rate_limiter
from app.core.security import Principal
from app.db.session import get_db, session_scope
from app.domain import checkout, commerce, policy, simulator
from app.domain.checkout import CheckoutError
from app.models import Customer, Order, OrderStatus
from app.services import catalog, shop
from app.services.audit import audit

router = APIRouter(prefix="/api/shop", tags=["shop"])

ORDER_ID = Path(max_length=40)
LANG = Query(None, pattern="^(id|en)$", description="Message language (default: the customer's)")
CHECKOUTS_PER_MINUTE = 20


async def _own_order(db: AsyncSession, principal: Principal, order_id: str) -> Order:
    order = await commerce.get_order(db, order_id)
    if order is None or order.customer_id != principal.customer_id:  # never confirm other buyers' orders exist
        raise not_found("Order")
    return order


async def _customer(db: AsyncSession, principal: Principal) -> Customer:
    customer = await db.get(Customer, principal.customer_id)
    if customer is None:
        raise not_found("Customer")
    return customer


def _lang(customer: Customer, lang: str | None) -> str:
    return lang or (customer.language if customer.language in ("id", "en") else "id")


def _checkout_error(exc: CheckoutError) -> AppError:
    """CheckoutError → the standard envelope with the domain's HTTP status (400 / 409 / 422)."""
    return AppError(exc.status, exc.code, exc.message, exc.details)


def _state_error(exc: commerce.OrderStateError, message: str) -> AppError:
    return AppError(409, "invalid_order_state", message, {"order_id": exc.order_id, "status": exc.status})


def _vertical_param(value: str | None) -> str:
    v = (value or "all").strip()
    v = "all" if v.lower() == "all" else v.upper()
    if v not in shop.VERTICAL_FILTERS:
        raise AppError(400, "invalid_vertical", f"vertical must be one of {list(shop.VERTICAL_FILTERS)}",
                       {"param": "vertical", "allowed": list(shop.VERTICAL_FILTERS)})
    return v


@router.get("/orders")
async def list_orders(tab: str = Query("all", max_length=20), q: str | None = Query(None, max_length=80),
                      cursor: str | None = Query(None, max_length=200), limit: int = Query(20, ge=1, le=50),
                      vertical: str | None = Query(None, max_length=10),
                      principal: Principal = Depends(require_customer), db: AsyncSession = Depends(get_db)):
    """One page of the buyer's orders (newest first) with the badge counts of every tab."""
    customer_id = principal.customer_id or ""
    tab = tab.strip().lower()
    if tab not in commerce.TAB_KEYS:
        raise AppError(400, "invalid_tab", f"tab must be one of {list(commerce.TAB_KEYS)}",
                       {"param": "tab", "allowed": list(commerce.TAB_KEYS)})
    v = _vertical_param(vertical)
    query = (q or "").strip() or None
    scope: dict[str, Any] = {}
    nothing = False
    if v != "all":
        if shop.supports_vertical_filter():
            scope["vertical"] = v
        elif not hasattr(Order, "vertical"):
            nothing = v != shop.DEFAULT_VERTICAL  # every order is MARKET until orders carry a vertical
    if nothing:
        page = commerce.OrderPage([], None)
        counts = dict.fromkeys(commerce.TAB_KEYS, 0)
    else:
        try:
            page = await commerce.page_orders(db, customer_id, tab=tab, query=query, cursor=cursor, limit=limit,
                                              **scope)
        except ValueError as exc:
            raise AppError(400, "invalid_cursor", "The cursor is invalid or expired; reload the first page",
                           {"param": "cursor"}) from exc
        counts = await commerce.count_orders_by_tab(db, customer_id, query=query, **scope)
    return {"orders": await shop.order_list_items(db, customer_id, page.orders), "counts": counts,
            "next_cursor": page.next_cursor, "tab": tab, "vertical": v}


@router.get("/orders/{order_id}")
async def get_order(order_id: str = ORDER_ID, principal: Principal = Depends(require_customer),
                    db: AsyncSession = Depends(get_db)):
    order = await _own_order(db, principal, order_id)
    return await shop.order_detail(db, principal.customer_id or "", order)


@router.post("/orders/{order_id}/confirm")
async def confirm_receipt(order_id: str = ORDER_ID, principal: Principal = Depends(require_customer)):
    """"Pesanan Diterima": DELIVERED → COMPLETED (closes the complaint window). Idempotent for COMPLETED."""
    async with session_scope() as db:
        order = await _own_order(db, principal, order_id)
        try:
            order, changed = await commerce.confirm_receipt(db, order, "customer", principal.user_id)
        except commerce.OrderStateError as exc:
            raise AppError(409, "invalid_order_state", "Only a delivered order can be confirmed as received",
                           {"order_id": exc.order_id, "status": exc.status}) from exc
        if changed:
            await audit(db, actor_of(principal), "order.receipt_confirmed", entity_type="order", entity_id=order.id,
                        order_id=order.id, details={"from": "DELIVERED", "to": order.status})
            shop.emit_order_update(db, order)
        detail = await shop.order_detail(db, principal.customer_id or "", order)
    return detail


@router.post("/orders/{order_id}/pay")
async def pay_order(order_id: str = ORDER_ID, principal: Principal = Depends(require_customer)):
    """Simulated virtual-account payment ("Bayar sekarang"): AWAITING_PAYMENT → PAID, VA payment captured.

    Idempotent: an order whose VA payment is already captured answers 200 with the detail. Other statuses →
    409 ``invalid_order_state``; a VA past its deadline → 409 ``payment_expired``.
    """
    async with session_scope() as db:
        order = await _own_order(db, principal, order_id)
        if order.status != OrderStatus.AWAITING_PAYMENT and order.status != OrderStatus.CANCELLED and any(
                p.status in commerce.CAPTURED_STATUSES and p.method == "BANK_TRANSFER"
                for p in await commerce.get_payments_for_order(db, order.id)):
            return await shop.order_detail(db, principal.customer_id or "", order)
        try:
            await checkout.pay_order(db, order, actor_type="customer")
        except commerce.OrderStateError as exc:
            raise _state_error(exc, "Only an order awaiting payment can be paid") from exc
        except CheckoutError as exc:
            raise _checkout_error(exc) from exc
        await audit(db, actor_of(principal), "order.paid", entity_type="order", entity_id=order.id,
                    order_id=order.id, amount=order.total,
                    details={"method": order.payment_method, "simulated_payment": True})
        shop.emit_order_update(db, order)
        detail = await shop.order_detail(db, principal.customer_id or "", order)
    return detail


class CancelIn(BaseModel):
    reason: str | None = Field(default=None, max_length=200)


@router.post("/orders/{order_id}/cancel")
async def cancel_order(order_id: str = ORDER_ID, body: CancelIn | None = None,
                       principal: Principal = Depends(require_customer)):
    """Cancel an unpaid order directly (AWAITING_PAYMENT → CANCELLED, VA voided, voucher returned).

    Any other status → 409 ``use_help_chat`` (paid orders are cancelled through the AI help chat, which applies
    the cancellation policy and refunds); ``details.cancellation`` says what the policy would decide. An
    already cancelled order answers 200 (idempotent).
    """
    async with session_scope() as db:
        order = await _own_order(db, principal, order_id)
        if order.status == OrderStatus.CANCELLED:
            return await shop.order_detail(db, principal.customer_id or "", order)
        rules = await policy.load_rules_for(db, "cancellation", commerce.order_vertical(order))
        if order.status != OrderStatus.AWAITING_PAYMENT:
            decision = policy.evaluate_cancellation(order, rules)
            raise AppError(409, "use_help_chat",
                           "Only unpaid orders can be cancelled here; ask the help chat (Bantuan) to cancel this order",
                           {"order_id": order.id, "status": order.status, "vertical": shop.order_vertical(order),
                            "cancellation": {"allowed": decision.allowed, "decision_code": decision.decision_code}})
        reason = (body.reason.strip() if body and body.reason else "") or "Customer request"
        try:
            await checkout.cancel_unpaid(db, order, actor_type="customer", actor_id=principal.user_id, reason=reason)
        except commerce.OrderStateError as exc:  # pragma: no cover - checked above; a concurrent change
            raise _state_error(exc, "The order can no longer be cancelled here") from exc
        await audit(db, actor_of(principal), "order.cancelled", entity_type="order", entity_id=order.id,
                    order_id=order.id, amount=0, reason=reason, policy_version=rules.label,
                    details={"from": OrderStatus.AWAITING_PAYMENT, "to": order.status, "channel": "shop",
                             "voucher_code": order.voucher_code})
        shop.emit_order_update(db, order)
        detail = await shop.order_detail(db, principal.customer_id or "", order)
    return detail


@router.post("/orders/{order_id}/advance")
async def advance_order(order_id: str = ORDER_ID, principal: Principal = Depends(require_customer)):
    """Demo control "Lanjutkan status": move the buyer's order (seeded or simulated) one status forward now
    (AWAITING_PAYMENT is paid, never past DELIVERED). Only while DEMO_SIMULATION is on (else 403
    ``simulation_disabled``); DELIVERED / COMPLETED / CANCELLED → 409 ``invalid_order_state``."""
    if not simulator.simulation_enabled():
        raise AppError(403, "simulation_disabled", "The demo order simulation is switched off")
    async with session_scope() as db:
        order = await _own_order(db, principal, order_id)
        try:
            result = await simulator.advance_now(db, order, actor_type="customer")
        except commerce.OrderStateError as exc:
            raise _state_error(exc, "This order cannot move any further") from exc
        except CheckoutError as exc:  # paying an expired virtual account
            raise _checkout_error(exc) from exc
        await audit(db, actor_of(principal), "order.advanced", entity_type="order", entity_id=order.id,
                    order_id=order.id, details={"from": result.from_status, "to": result.to_status,
                                                "events": result.events, "demo": True})
        shop.emit_order_update(db, order, source="demo")
        detail = await shop.order_detail(db, principal.customer_id or "", order)
    return detail | {"advanced": {"from_status": result.from_status, "to_status": result.to_status,
                                  "events": result.events}}


# ------------------------------------------------------------------------------------------------
# Vouchers and checkout (SPEC v2 §6)
# ------------------------------------------------------------------------------------------------
@router.get("/vouchers")
async def vouchers(vertical: str | None = Query(None, max_length=10), lang: str | None = LANG,
                   principal: Principal = Depends(require_customer), db: AsyncSession = Depends(get_db)):
    """Vouchers the buyer can pick at checkout (active, not expired; a voucher without a vertical counts for
    both), each with ``usable`` / ``failed_condition`` for this account (e.g. USAGE_LIMIT, QUOTA)."""
    v = catalog.vertical_param(vertical)
    customer = await _customer(db, principal)
    return {"vertical": v or "all",
            "vouchers": await catalog.voucher_cards(db, vertical=v, customer=customer, lang=_lang(customer, lang))}


@router.post("/checkout/quote")
async def checkout_quote(body: dict[str, Any] = Body(...), lang: str | None = LANG,
                         principal: Principal = Depends(require_customer)):
    """Price a cart (CheckoutIn). An invalid voucher never blocks the quote: ``voucher.valid`` is false with the
    failed condition (and a REJECTED voucher attempt is recorded so the AI can explain it later)."""
    async with session_scope() as db:
        customer = await _customer(db, principal)
        try:
            q = await checkout.quote(db, customer, body, lang=_lang(customer, lang))
        except CheckoutError as exc:
            raise _checkout_error(exc) from exc
        return await shop.quote_view(db, q)


@router.post("/checkout")
async def place_order(body: dict[str, Any] = Body(...), lang: str | None = LANG,
                      principal: Principal = Depends(require_customer)):
    """Buat Pesanan: CheckoutIn + ``client_request_id`` → one order per store.

    Idempotent per buyer: repeating a ``client_request_id`` returns that checkout's orders (``created`` false).
    A concurrent duplicate that loses the race answers 409 ``checkout_in_progress`` (retrying then returns the
    orders). Errors: 400 / 409 / 422 with the domain's code (see the handoff), 429 ``rate_limited``.
    """
    rid = body.get("client_request_id")
    if not isinstance(rid, str) or not rid.strip() or len(rid.strip()) > checkout.MAX_REQUEST_ID:
        raise AppError(400, "missing_request_id",
                       f"client_request_id is required (text, at most {checkout.MAX_REQUEST_ID} characters)",
                       {"field": "client_request_id"})
    rid = rid.strip()
    customer_id = principal.customer_id or ""
    await rate_limiter.enforce(f"checkout:{customer_id}", CHECKOUTS_PER_MINUTE)
    try:
        async with session_scope() as db:
            customer = await _customer(db, principal)
            try:
                result = await checkout.create_orders(db, customer, body, client_request_id=rid,
                                                      lang=_lang(customer, lang))
            except CheckoutError as exc:
                if exc.code == "voucher_invalid":
                    await db.commit()  # keep the REJECTED voucher attempt (nothing else was written)
                raise _checkout_error(exc) from exc
            if result.created:
                for order in result.orders:
                    await audit(db, actor_of(principal), "order.placed", entity_type="order", entity_id=order.id,
                                order_id=order.id, amount=order.total, idempotency_key=f"checkout:{rid}"[:160],
                                details={"client_request_id": rid, "vertical": order.vertical,
                                         "merchant_id": order.merchant_id, "payment_method": order.payment_method,
                                         "status": order.status, "voucher_code": order.voucher_code,
                                         "items": sum(i.quantity for i in order.items),
                                         "orders_in_checkout": len(result.orders)})
                    shop.emit_order_update(db, order, source="checkout")
            merchants = await commerce.get_merchants(db, (o.merchant_id for o in result.orders))
            payload = shop.checkout_view(result, rid, merchants)
    except IntegrityError as exc:  # a concurrent request with the same client_request_id won the race
        async with session_scope() as db:
            existing = await checkout.existing_checkout(db, customer_id, rid)
        if not existing:
            raise
        raise AppError(409, "checkout_in_progress",
                       "This checkout is already being placed; retry with the same client_request_id to get its "
                       "orders", {"client_request_id": rid, "order_ids": [o.id for o in existing]}) from exc
    return payload


@router.get("/claims")
async def list_claims(limit: int = Query(50, ge=1, le=200), principal: Principal = Depends(require_customer),
                      db: AsyncSession = Depends(get_db)):
    """Refund claims and support cases of the buyer's orders, newest first."""
    return {"claims": await shop.list_claims(db, principal.customer_id or "", limit=limit)}


@router.get("/profile")
async def get_profile(principal: Principal = Depends(require_customer), db: AsyncSession = Depends(get_db)):
    customer = await db.get(Customer, principal.customer_id)
    if customer is None:
        raise not_found("Customer")
    return await shop.profile(db, customer)
