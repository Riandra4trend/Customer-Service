"""Customer shop API: "Pesanan Saya" (order list + detail), receipt confirmation, complaints and profile.

Buyers only ever see their own data: an order that belongs to someone else answers 404, exactly like an
unknown order. Serializers live in ``app.services.shop``.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Path, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import actor_of, require_customer
from app.core.errors import AppError, not_found
from app.core.security import Principal
from app.db.session import get_db, session_scope
from app.domain import commerce
from app.models import Customer, Order
from app.services import shop
from app.services.audit import audit

router = APIRouter(prefix="/api/shop", tags=["shop"])

ORDER_ID = Path(max_length=40)


async def _own_order(db: AsyncSession, principal: Principal, order_id: str) -> Order:
    order = await commerce.get_order(db, order_id)
    if order is None or order.customer_id != principal.customer_id:  # never confirm other buyers' orders exist
        raise not_found("Order")
    return order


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
        detail = await shop.order_detail(db, principal.customer_id or "", order)
    return detail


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
