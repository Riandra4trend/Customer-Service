"""Catalog views for the super app: stores and restaurants, products and dishes, categories, promo vouchers.

Shapes (SPEC v2 §6, a few additive fields documented in the API handoff):

* ``StoreCard`` — a marketplace store or a restaurant on a list (food cards carry cuisine, distance, prep time,
  delivery-fee and ETA estimates; market cards the default Reguler shipping fee).
* ``StoreDetail`` — StoreCard + description, open hours, followers and ``sections`` (food: the menu sections;
  market: the store's shelves), every product in ``position`` order, unavailable ones flagged.
* ``ProductCard`` / ``ProductDetail`` — a product or dish; ``available`` is false for a dish that is "Habis"
  or a product without stock. Detail options are normalised to ``{name, required, multi, max,
  values: [{label, price}]}`` — the labels are what checkout accepts.
* ``VoucherCard`` — a promo voucher with a human-readable conditions hint and, for a customer, whether it can
  be used right now (``usable`` + the first failing condition, e.g. USAGE_LIMIT or QUOTA).

Lists are paged with ``limit``/``offset`` and load what a page needs in a fixed number of queries.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import Select, and_, case, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.domain import checkout, commerce, policy
from app.models import (
    FOOD_CATEGORIES,
    ITEM_CATEGORIES,
    Customer,
    Merchant,
    Product,
    Vertical,
    Voucher,
    VoucherAttempt,
)
from app.services.conversations import iso

STORE_SORTS = ("popular", "rating", "distance")
PRODUCT_SORTS = ("popular", "price_asc", "price_desc", "rating", "newest")
MAX_PAGE = 50

# Marketplace item categories (``Product.category`` of MARKET products): Indonesian label, English label.
MARKET_CATEGORY_LABELS: dict[str, tuple[str, str]] = {
    "fashion": ("Fashion", "Fashion"), "sepatu": ("Sepatu", "Shoes"), "elektronik": ("Elektronik", "Electronics"),
    "aksesoris_hp": ("Aksesoris HP", "Phone accessories"), "komputer": ("Komputer & Aksesoris", "Computers"),
    "rumah": ("Rumah Tangga", "Home & living"), "dapur": ("Dapur", "Kitchen"),
    "kecantikan": ("Kecantikan", "Beauty"), "kesehatan": ("Kesehatan", "Health"),
    "olahraga": ("Olahraga", "Sports"), "hobi": ("Hobi & Mainan", "Hobbies & toys"), "buku": ("Buku", "Books"),
    "ibu_bayi": ("Ibu & Bayi", "Mother & baby"), "makanan": ("Makanan & Minuman", "Food & drinks"),
    "lainnya": ("Lainnya", "Others"),
}
# Dish categories (``Product.category`` of FOOD products = canonical menu-section slug).
FOOD_CATEGORY_LABELS: dict[str, tuple[str, str]] = {
    "rekomendasi": ("Rekomendasi", "Recommended"), "paket": ("Paket Hemat", "Meal deals"), "ayam": ("Ayam", "Chicken"),
    "lauk": ("Lauk Pauk", "Side dishes"), "nasi": ("Nasi", "Rice"), "sate": ("Sate", "Satay"),
    "gulai": ("Gulai & Tongseng", "Curries"), "bakso": ("Bakso", "Meatballs"), "mie": ("Mie", "Noodles"),
    "seafood": ("Seafood", "Seafood"), "salad": ("Salad", "Salads"), "bowl": ("Rice Bowl", "Rice bowls"),
    "ramen": ("Ramen", "Ramen"), "donburi": ("Donburi", "Donburi"), "martabak": ("Martabak", "Martabak"),
    "roti": ("Roti & Pastry", "Bread & pastry"), "kopi": ("Kopi", "Coffee"), "boba": ("Boba", "Bubble tea"),
    "minuman": ("Minuman", "Drinks"), "camilan": ("Camilan", "Snacks"),
}
# Cuisine words of restaurants (``Merchant.cuisine`` is a comma list) that read differently in English.
CUISINE_EN = {"Ayam": "Chicken", "Nasi": "Rice", "Sate": "Satay", "Bakso": "Meatballs", "Mie": "Noodles",
              "Kopi": "Coffee", "Roti": "Bread", "Jajanan": "Street snacks", "Sehat": "Healthy",
              "Jepang": "Japanese", "Minuman": "Drinks", "Boba": "Bubble tea"}


# ------------------------------------------------------------------------------------------------
# Parameters
# ------------------------------------------------------------------------------------------------
def vertical_param(value: str | None, *, default: str | None = None) -> str | None:
    """MARKET | FOOD (any case); "all"/empty → ``default``. Unknown → 400 invalid_vertical."""
    try:
        v = commerce.normalize_vertical(value)
    except ValueError as exc:
        raise AppError(400, "invalid_vertical", "vertical must be MARKET, FOOD or all",
                       {"param": "vertical", "allowed": ["all", *Vertical.ALL]}) from exc
    return v or default


def sort_param(value: str | None, allowed: Sequence[str]) -> str:
    sort = (value or allowed[0]).strip().lower()
    if sort not in allowed:
        raise AppError(400, "invalid_sort", f"sort must be one of {list(allowed)}",
                       {"param": "sort", "allowed": list(allowed)})
    return sort


def slug(text: str) -> str:
    return re.sub(r"[^0-9a-z]+", "-", text.strip().casefold()).strip("-")


def cuisines(merchant: Merchant) -> list[str]:
    return [c.strip() for c in (merchant.cuisine or "").split(",") if c.strip()]


def _like(text: str) -> str:
    escaped = text.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def is_orderable(p: Product) -> bool:
    """A dish that is not "Habis" / a product that is switched on and has stock left."""
    return bool(p.available) and (p.stock is None or p.stock > 0)


_ORDERABLE = and_(Product.available.is_(True), or_(Product.stock.is_(None), Product.stock > 0))


# ------------------------------------------------------------------------------------------------
# Serializers
# ------------------------------------------------------------------------------------------------
def store_card(m: Merchant, *, product_count: int = 0, now: datetime | None = None) -> dict[str, Any]:
    """StoreCard (SPEC v2 §6) + ``is_open`` (restaurants: open now by the WIB opening hours; null for stores or
    unknown hours) and ``followers`` (stores)."""
    est = checkout.store_estimates(m)
    vertical = m.vertical or Vertical.MARKET
    return {
        "id": m.id, "vertical": vertical, "name": m.name, "badge": m.badge, "city": m.city,
        "rating": m.rating, "rating_count": m.rating_count,
        "cuisine": m.cuisine, "prep_minutes": m.prep_minutes, "distance_km": m.distance_km,
        "delivery_fee_estimate": est["delivery_fee_estimate"], "eta_minutes_estimate": est["eta_minutes_estimate"],
        # restaurants only: online stores take orders around the clock (their hours are for seller chat)
        "open_hours": m.open_hours,
        "is_open": checkout.is_open(m.open_hours, now) if vertical == Vertical.FOOD else None,
        "followers": m.followers if vertical == Vertical.MARKET else None,
        "product_count": product_count,
    }


def product_card(p: Product, *, store: Merchant | None) -> dict[str, Any]:
    """ProductCard (SPEC v2 §6) + ``discount_percent``, ``has_options``, ``store_city`` / ``store_badge``."""
    discount = (round((p.original_price - p.price) * 100 / p.original_price)
                if p.original_price and p.original_price > p.price else None)
    return {
        "id": p.id, "merchant_id": p.merchant_id, "vertical": p.vertical, "name": p.name, "category": p.category,
        "section": p.section, "price": p.price, "original_price": p.original_price, "discount_percent": discount,
        "rating": p.rating, "rating_count": p.rating_count, "sold_count": p.sold_count,
        "available": is_orderable(p), "tags": list(p.tags or []), "has_options": bool(p.options),
        "store_name": store.name if store else None, "store_city": store.city if store else None,
        "store_badge": store.badge if store else None,
    }


def option_groups(raw: Sequence[Any] | None) -> list[dict[str, Any]]:
    """``Product.options`` with every value as ``{label, price}`` (price 0 when free)."""
    out = []
    for g in raw or []:
        if not isinstance(g, dict):
            continue
        values = [{"label": str(v.get("label", "")), "price": int(v.get("price") or 0)} if isinstance(v, dict)
                  else {"label": str(v), "price": 0} for v in g.get("values") or []]
        out.append({"name": g.get("name"), "required": bool(g.get("required")), "multi": bool(g.get("multi")),
                    "max": g.get("max") if isinstance(g.get("max"), int) else None, "values": values})
    return out


def product_detail(p: Product, *, store: Merchant, store_product_count: int,
                   more_from_store: Sequence[Product] = ()) -> dict[str, Any]:
    """ProductDetail = ProductCard + description, options, stock, store (StoreCard) + ``max_quantity`` and
    ``more_from_store`` (up to 6 other orderable products of the same store)."""
    return product_card(p, store=store) | {
        "description": p.description, "options": option_groups(p.options), "stock": p.stock,
        "max_quantity": max(0, min(checkout.MAX_QUANTITY, p.stock)) if p.stock is not None else checkout.MAX_QUANTITY,
        "store": store_card(store, product_count=store_product_count),
        "more_from_store": [product_card(x, store=store) for x in more_from_store],
    }


# ------------------------------------------------------------------------------------------------
# Loaders
# ------------------------------------------------------------------------------------------------
async def product_counts(db: AsyncSession, merchant_ids: Iterable[str]) -> dict[str, int]:
    ids = sorted(set(merchant_ids))
    if not ids:
        return {}
    return dict((await db.execute(select(Product.merchant_id, func.count()).where(Product.merchant_id.in_(ids))
                                  .group_by(Product.merchant_id))).tuples().all())


async def store_cards(db: AsyncSession, merchants: Sequence[Merchant]) -> list[dict[str, Any]]:
    counts = await product_counts(db, (m.id for m in merchants))
    now = commerce.now_utc()
    return [store_card(m, product_count=counts.get(m.id, 0), now=now) for m in merchants]


async def _cuisine_matches(db: AsyncSession, category: str) -> list[str]:
    """Restaurants whose cuisine list contains the cuisine slug (exact word, e.g. "ayam" ≠ "mie-ayam")."""
    rows = (await db.execute(select(Merchant.id, Merchant.cuisine).where(Merchant.vertical == Vertical.FOOD))).all()
    return [mid for mid, cuisine in rows if category in {slug(c) for c in (cuisine or "").split(",") if c.strip()}]


@dataclass
class Page:
    items: list[dict[str, Any]]
    total: int


async def list_stores(db: AsyncSession, *, vertical: str | None, q: str | None, category: str | None,
                      city: str | None, sort: str, limit: int, offset: int) -> Page:
    """Stores / restaurants. ``q`` matches the name, the cuisine or any product/dish name; ``category`` is a
    cuisine slug for restaurants (``ayam``, ``kopi``, …) and an item category for stores (stores selling it)."""
    conds = []
    if vertical:
        conds.append(Merchant.vertical == vertical)
    if q and q.strip():
        pattern = _like(q)
        sells = exists().where(Product.merchant_id == Merchant.id, Product.name.ilike(pattern, escape="\\"))
        conds.append(or_(Merchant.name.ilike(pattern, escape="\\"), Merchant.cuisine.ilike(pattern, escape="\\"),
                         sells))
    if category and category.strip():
        cat = category.strip().lower()
        food_ids = await _cuisine_matches(db, cat) if vertical != Vertical.MARKET else []
        market = exists().where(Product.merchant_id == Merchant.id, Product.category == cat,
                                Product.vertical == Vertical.MARKET)
        conds.append(or_(Merchant.id.in_(food_ids), market) if food_ids else market)
    if city and city.strip():
        conds.append(func.lower(Merchant.city) == city.strip().lower())
    order = {
        "popular": (Merchant.rating_count.desc(), Merchant.position, Merchant.id),
        "rating": (Merchant.rating.desc(), Merchant.rating_count.desc(), Merchant.id),
        "distance": (Merchant.distance_km.is_(None), Merchant.distance_km, Merchant.position, Merchant.id),
    }[sort]
    total = (await db.execute(select(func.count()).select_from(Merchant).where(*conds))).scalar_one()
    rows = list((await db.execute(select(Merchant).where(*conds).order_by(*order).limit(limit).offset(offset)))
                .scalars())
    return Page(await store_cards(db, rows), int(total))


def _product_query(*, vertical: str | None, q: str | None, category: str | None, merchant_id: str | None,
                   min_price: int | None, max_price: int | None, available_only: bool) -> list[Any]:
    conds: list[Any] = []
    if vertical:
        conds.append(Product.vertical == vertical)
    if merchant_id:
        conds.append(Product.merchant_id == merchant_id.strip().upper())
    if category and category.strip():
        conds.append(Product.category == category.strip().lower())
    if q and q.strip():
        pattern = _like(q)
        stores = select(Merchant.id).where(Merchant.name.ilike(pattern, escape="\\"))
        conds.append(or_(Product.name.ilike(pattern, escape="\\"), Product.section.ilike(pattern, escape="\\"),
                         Product.merchant_id.in_(stores)))
    if min_price is not None:
        conds.append(Product.price >= min_price)
    if max_price is not None:
        conds.append(Product.price <= max_price)
    if available_only:
        conds.append(_ORDERABLE)
    return conds


async def list_products(db: AsyncSession, *, vertical: str | None, q: str | None, category: str | None,
                        merchant_id: str | None, sort: str, limit: int, offset: int, min_price: int | None = None,
                        max_price: int | None = None, available_only: bool = False) -> Page:
    """Products / dishes, orderable ones first, then by ``sort``. ``q`` matches the name, the menu section /
    shelf or the store name."""
    conds = _product_query(vertical=vertical, q=q, category=category, merchant_id=merchant_id, min_price=min_price,
                           max_price=max_price, available_only=available_only)
    order = {
        "popular": (Product.sold_count.desc(), Product.rating_count.desc()),
        "price_asc": (Product.price,), "price_desc": (Product.price.desc(),),
        "rating": (Product.rating.desc(), Product.rating_count.desc()),
        "newest": (Product.created_at.desc(),),
    }[sort]
    orderable_first = case((_ORDERABLE, 0), else_=1)
    total = (await db.execute(select(func.count()).select_from(Product).where(*conds))).scalar_one()
    stmt: Select[Any] = (select(Product, Merchant).join(Merchant, Merchant.id == Product.merchant_id).where(*conds)
                         .order_by(orderable_first, *order, Product.id).limit(limit).offset(offset))
    rows = (await db.execute(stmt)).tuples().all()
    return Page([product_card(p, store=m) for p, m in rows], int(total))


async def store_detail(db: AsyncSession, merchant_id: str, *, customer: Customer | None = None,
                       lang: str = "id") -> dict[str, Any] | None:
    """StoreDetail: StoreCard + description, open hours, followers, sections (menu / shelves in position order)
    and ``vouchers`` (this store's own vouchers, e.g. LUMO10 for Lumo Gadget Official)."""
    m = await db.get(Merchant, merchant_id.strip().upper())
    if m is None:
        return None
    products = list((await db.execute(select(Product).where(Product.merchant_id == m.id)
                                      .order_by(Product.position, Product.id))).scalars())
    sections: dict[str, list[dict[str, Any]]] = {}
    for p in products:
        sections.setdefault(p.section or ("Menu" if m.vertical == Vertical.FOOD else "Produk"), []).append(
            product_card(p, store=m))
    vouchers = [v for v in await voucher_cards(db, vertical=m.vertical, customer=customer, lang=lang)
                if m.id in (v["merchant_ids"] or [])]
    return store_card(m, product_count=len(products)) | {
        "description": m.description,
        "sections": [{"name": name, "products": items} for name, items in sections.items()],
        "vouchers": vouchers,
    }


async def product_detail_view(db: AsyncSession, product_id: str) -> dict[str, Any] | None:
    p = await commerce.get_product(db, product_id)
    if p is None:
        return None
    store = await db.get(Merchant, p.merchant_id)
    if store is None:  # pragma: no cover - FK
        return None
    others = list((await db.execute(
        select(Product).where(Product.merchant_id == store.id, Product.id != p.id, _ORDERABLE)
        .order_by(Product.sold_count.desc(), Product.id).limit(6))).scalars())
    count = (await product_counts(db, [store.id])).get(store.id, 0)
    return product_detail(p, store=store, store_product_count=count, more_from_store=others)


# ------------------------------------------------------------------------------------------------
# Categories
# ------------------------------------------------------------------------------------------------
async def market_categories(db: AsyncSession) -> list[dict[str, Any]]:
    """Item categories that have products, in the canonical order, with their product counts."""
    counts = dict((await db.execute(select(Product.category, func.count()).where(Product.vertical == Vertical.MARKET)
                                    .group_by(Product.category))).tuples().all())
    return [{"slug": c, "label": MARKET_CATEGORY_LABELS.get(c, (c, c))[0],
             "label_en": MARKET_CATEGORY_LABELS.get(c, (c, c))[1], "count": int(counts[c])}
            for c in ITEM_CATEGORIES if counts.get(c)]


async def cuisine_categories(db: AsyncSession) -> list[dict[str, Any]]:
    """Cuisine chips of the food home (``Merchant.cuisine`` words), most restaurants first; ``count`` =
    restaurants."""
    rows = (await db.execute(select(Merchant).where(Merchant.vertical == Vertical.FOOD))).scalars().all()
    counts: dict[str, int] = {}
    labels: dict[str, str] = {}
    first_seen: dict[str, int] = {}
    for m in sorted(rows, key=lambda r: (r.position, r.id)):
        for c in cuisines(m):
            key = slug(c)
            counts[key] = counts.get(key, 0) + 1
            labels.setdefault(key, c)
            first_seen.setdefault(key, len(first_seen))
    return [{"slug": key, "label": labels[key], "label_en": CUISINE_EN.get(labels[key], labels[key]),
             "count": counts[key]} for key in sorted(counts, key=lambda k: (-counts[k], first_seen[k]))]


async def dish_categories(db: AsyncSession) -> list[dict[str, Any]]:
    counts = dict((await db.execute(select(Product.category, func.count()).where(Product.vertical == Vertical.FOOD)
                                    .group_by(Product.category))).tuples().all())
    return [{"slug": c, "label": FOOD_CATEGORY_LABELS.get(c, (c, c))[0],
             "label_en": FOOD_CATEGORY_LABELS.get(c, (c, c))[1], "count": int(counts[c])}
            for c in FOOD_CATEGORIES if counts.get(c)]


async def categories(db: AsyncSession, vertical: str) -> dict[str, Any]:
    if vertical == Vertical.FOOD:
        return {"vertical": vertical, "kind": "cuisine", "categories": await cuisine_categories(db),
                "dish_categories": await dish_categories(db)}
    return {"vertical": vertical, "kind": "product", "categories": await market_categories(db)}


# ------------------------------------------------------------------------------------------------
# Vouchers (promo cards)
# ------------------------------------------------------------------------------------------------
_HINT = {
    "id": {"min": "Min. belanja {amount}", "no_min": "Tanpa minimum belanja", "until": "s.d. {date}",
           "store": "Toko tertentu", "new_user": "Pengguna baru", "max": "maks. {amount}",
           "pay": "Khusus {methods}"},
    "en": {"min": "Min. spend {amount}", "no_min": "No minimum spend", "until": "until {date}",
           "store": "Selected stores", "new_user": "New users", "max": "max {amount}", "pay": "Only {methods}"},
}
_PAY_SHORT = {"id": {"EWALLET": "dompet digital", "CARD": "kartu", "BANK_TRANSFER": "transfer bank", "COD": "COD"},
              "en": {"EWALLET": "e-wallet", "CARD": "card", "BANK_TRANSFER": "bank transfer", "COD": "COD"}}
_MONTHS = {"id": ("Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"),
           "en": ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")}
# Conditions that depend on the cart (not known on a voucher list) are never reported as failures here.
_CART_CONDITIONS = {"MIN_SPEND", "MERCHANT", "PAYMENT_METHOD"}


def _date(dt: datetime, lang: str) -> str:
    wib = dt + timedelta(hours=7)
    return f"{wib.day} {_MONTHS[lang][wib.month - 1]} {wib.year}"


def conditions_hint(v: Voucher, lang: str = "id") -> str:
    """One line for a voucher card, e.g. "Min. belanja Rp300.000 · s.d. 7 Nov 2026"."""
    t = _HINT[lang]
    parts = [t["min"].format(amount=commerce.rupiah(v.min_spend)) if v.min_spend else t["no_min"]]
    if v.discount_type == "PERCENT" and v.max_discount:
        parts.append(t["max"].format(amount=commerce.rupiah(v.max_discount)))
    if v.merchant_ids:
        parts.append(t["store"])
    if v.payment_methods:
        parts.append(t["pay"].format(methods=", ".join(_PAY_SHORT[lang].get(m, m) for m in v.payment_methods)))
    if v.new_user_only:
        parts.append(t["new_user"])
    parts.append(t["until"].format(date=_date(v.valid_until, lang)))
    return " · ".join(parts)


async def voucher_cards(db: AsyncSession, *, vertical: str | None, customer: Customer | None, lang: str = "id",
                        include_unusable: bool = True) -> list[dict[str, Any]]:
    """Active, current vouchers for a vertical (vouchers without a vertical count for both). With a customer
    each card says whether it can be used now: ``usable`` false + ``failed_condition`` for e.g. USAGE_LIMIT,
    QUOTA or NEW_USER_ONLY (cart conditions such as the minimum spend are checked at checkout)."""
    now = commerce.now_utc()
    lang = "id" if lang == "id" else "en"
    stmt = select(Voucher).where(Voucher.active.is_(True), Voucher.valid_until >= now, Voucher.valid_from <= now)
    if vertical:
        stmt = stmt.where(or_(Voucher.vertical.is_(None), Voucher.vertical == vertical))
    vouchers = list((await db.execute(stmt.order_by(Voucher.vertical.is_(None), Voucher.min_spend, Voucher.code)))
                    .scalars())
    uses: dict[str, int] = {}
    delivered = 0
    if customer is not None and vouchers:
        uses = dict((await db.execute(
            select(VoucherAttempt.voucher_code, func.count()).where(
                VoucherAttempt.customer_id == customer.id, VoucherAttempt.status == "APPLIED",
                VoucherAttempt.voucher_code.in_([v.code for v in vouchers]))
            .group_by(VoucherAttempt.voucher_code))).tuples().all())
        delivered = (await commerce.customer_stats(db, customer)).delivered_count
    out = []
    for v in vouchers:
        usable, failed = None, None
        if customer is not None:
            check = policy.evaluate_voucher(v, subtotal=None, merchant_id=None, payment_method=None,
                                            customer_prior_orders=delivered, customer_uses=uses.get(v.code, 0),
                                            now=now, lang=lang, vertical=vertical)
            failed = next((c["condition"] for c in check.conditions
                           if c["passed"] is False and c["condition"] not in _CART_CONDITIONS), None)
            usable = failed is None
            if not usable and not include_unusable:
                continue
        out.append({
            "code": v.code, "title": v.title, "vertical": v.vertical, "discount_type": v.discount_type,
            "discount_value": v.discount_value, "max_discount": v.max_discount, "min_spend": v.min_spend,
            "valid_until": iso(v.valid_until), "conditions_hint": conditions_hint(v, lang),
            "merchant_ids": list(v.merchant_ids or []), "payment_methods": list(v.payment_methods or []),
            "new_user_only": v.new_user_only, "usage_limit_per_user": v.usage_limit_per_user,
            "uses_left": max(0, v.usage_limit_per_user - uses.get(v.code, 0)) if customer is not None else None,
            "quota_left": max(0, v.total_quota - v.used_count) if v.total_quota is not None else None,
            "usable": usable, "failed_condition": failed,
        })
    out.sort(key=lambda card: card["usable"] is False)  # usable first (stable: vertical-specific, min spend)
    return out


# ------------------------------------------------------------------------------------------------
# Home
# ------------------------------------------------------------------------------------------------
async def featured_products(db: AsyncSession, vertical: str, limit: int = 12) -> list[dict[str, Any]]:
    """Best sellers that can be ordered now: market at most 2 per store; food the restaurants' recommended
    dishes (one per restaurant first)."""
    conds = [Product.vertical == vertical, _ORDERABLE]
    rows = (await db.execute(select(Product, Merchant).join(Merchant, Merchant.id == Product.merchant_id)
                             .where(*conds).order_by(Product.sold_count.desc(), Product.id).limit(limit * 6))
            ).tuples().all()
    if vertical == Vertical.FOOD:  # recommended dishes first (stable: best sellers first within each group)
        rows = sorted(rows, key=lambda row: row[0].category != "rekomendasi")
    per_store = 1 if vertical == Vertical.FOOD else 2
    picked: list[tuple[Product, Merchant]] = []
    seen: dict[str, int] = {}
    for p, m in rows:
        if len(picked) >= limit:
            break
        if seen.get(m.id, 0) >= per_store:
            continue
        seen[m.id] = seen.get(m.id, 0) + 1
        picked.append((p, m))
    return [product_card(p, store=m) for p, m in picked]


async def home(db: AsyncSession, vertical: str, *, customer: Customer | None, lang: str = "id") -> dict[str, Any]:
    stores = await list_stores(db, vertical=vertical, q=None, category=None, city=None, sort="popular", limit=10,
                               offset=0)
    cats = await categories(db, vertical)
    return {"vertical": vertical, "categories": cats["categories"],
            **({"dish_categories": cats["dish_categories"]} if "dish_categories" in cats else {}),
            "featured": await featured_products(db, vertical), "stores": stores.items, "store_total": stores.total,
            "promos": await voucher_cards(db, vertical=vertical, customer=customer, lang=lang)}
