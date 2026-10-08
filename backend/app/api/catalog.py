"""Catalog API: browse marketplace stores and restaurants, products and dishes (SPEC v2 §6).

Read-only and open to any signed-in principal (customers browse; staff may look things up). Serializers and
queries live in ``app.services.catalog``. Lists page with ``limit``/``offset`` and answer ``total``.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_principal
from app.core.errors import AppError, not_found
from app.core.security import Principal
from app.db.session import get_db
from app.models import Customer, Vertical
from app.services import catalog

router = APIRouter(prefix="/api/catalog", tags=["catalog"])

LANG = Query(None, pattern="^(id|en)$", description="Label language of voucher hints (default: the customer's)")


async def _viewer(db: AsyncSession, principal: Principal, lang: str | None) -> tuple[Customer | None, str]:
    customer = await db.get(Customer, principal.customer_id) if principal.is_customer and principal.customer_id \
        else None
    return customer, lang or (customer.language if customer and customer.language in ("id", "en") else "id")


@router.get("/home")
async def home(vertical: str | None = Query(None, max_length=10), lang: str | None = LANG,
               principal: Principal = Depends(get_principal), db: AsyncSession = Depends(get_db)):
    """Belanja / Makanan home: categories (food: cuisine chips + dish categories), featured products, popular
    stores and promo vouchers. ``vertical`` defaults to MARKET."""
    v = catalog.vertical_param(vertical, default=Vertical.MARKET) or Vertical.MARKET
    customer, lang = await _viewer(db, principal, lang)
    return await catalog.home(db, v, customer=customer, lang=lang)


@router.get("/categories")
async def categories(vertical: str | None = Query(None, max_length=10), principal: Principal = Depends(get_principal),
                     db: AsyncSession = Depends(get_db)):
    """MARKET: item categories with product counts. FOOD: cuisine chips (restaurant counts) + dish categories."""
    v = catalog.vertical_param(vertical, default=Vertical.MARKET) or Vertical.MARKET
    return await catalog.categories(db, v)


@router.get("/stores")
async def stores(vertical: str | None = Query(None, max_length=10), q: str | None = Query(None, max_length=80),
                 category: str | None = Query(None, max_length=40), city: str | None = Query(None, max_length=80),
                 sort: str | None = Query(None, max_length=20), limit: int = Query(20, ge=1, le=catalog.MAX_PAGE),
                 offset: int = Query(0, ge=0, le=10_000), principal: Principal = Depends(get_principal),
                 db: AsyncSession = Depends(get_db)):
    """Stores / restaurants: ``sort`` = popular (default, most reviews) | rating | distance (food)."""
    page = await catalog.list_stores(db, vertical=catalog.vertical_param(vertical), q=q, category=category,
                                     city=city, sort=catalog.sort_param(sort, catalog.STORE_SORTS), limit=limit,
                                     offset=offset)
    return {"stores": page.items, "total": page.total, "limit": limit, "offset": offset}


@router.get("/stores/{merchant_id}")
async def store(merchant_id: str = Path(max_length=40), lang: str | None = LANG,
                principal: Principal = Depends(get_principal), db: AsyncSession = Depends(get_db)):
    customer, lang = await _viewer(db, principal, lang)
    detail = await catalog.store_detail(db, merchant_id, customer=customer, lang=lang)
    if detail is None:
        raise not_found("Store")
    return detail


@router.get("/products")
async def products(vertical: str | None = Query(None, max_length=10), q: str | None = Query(None, max_length=80),
                   category: str | None = Query(None, max_length=40),
                   merchant_id: str | None = Query(None, max_length=40), sort: str | None = Query(None, max_length=20),
                   min_price: int | None = Query(None, ge=0), max_price: int | None = Query(None, ge=0),
                   available: bool = Query(False, description="true = only products that can be ordered now"),
                   limit: int = Query(20, ge=1, le=catalog.MAX_PAGE), offset: int = Query(0, ge=0, le=10_000),
                   principal: Principal = Depends(get_principal), db: AsyncSession = Depends(get_db)):
    """Products / dishes, orderable first; ``sort`` = popular (default, most sold) | price_asc | price_desc |
    rating | newest."""
    if min_price is not None and max_price is not None and min_price > max_price:
        raise AppError(400, "invalid_price_range", "min_price must not be above max_price",
                       {"param": "min_price"})
    page = await catalog.list_products(db, vertical=catalog.vertical_param(vertical), q=q, category=category,
                                       merchant_id=merchant_id, sort=catalog.sort_param(sort, catalog.PRODUCT_SORTS),
                                       limit=limit, offset=offset, min_price=min_price, max_price=max_price,
                                       available_only=available)
    return {"products": page.items, "total": page.total, "limit": limit, "offset": offset}


@router.get("/products/{product_id}")
async def product(product_id: str = Path(max_length=40), principal: Principal = Depends(get_principal),
                  db: AsyncSession = Depends(get_db)):
    detail = await catalog.product_detail_view(db, product_id)
    if detail is None:
        raise not_found("Product")
    return detail
