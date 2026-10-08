"""Product catalogue: what marketplace stores sell and what restaurants serve.

A MARKET product has variants (``options`` such as Warna / Ukuran) and a stock that checkout decrements. A FOOD
product is a dish on a restaurant menu: ``section`` is the menu section it is listed under, ``options`` are
required choices (Level pedas) and optional paid add-ons (Tambahan), and ``available`` switches it off when the
kitchen runs out ("Habis"). ``options`` is a list of groups::

    [{"name": "Warna", "values": ["Hitam", "Putih"], "required": true},
     {"name": "Tambahan", "values": [{"label": "Telur ceplok", "price": 4000}], "multi": true, "max": 3}]

A value is a label or ``{"label", "price"}`` (the price is added to the unit price when chosen); ``required``
(default false) asks for at least one choice, ``multi`` (default false) allows several, ``max`` caps them.
``app.domain.checkout.validate_options`` is the single interpreter of this shape.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import Boolean, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin
from app.models.commerce import Vertical


class Product(Base, TimestampMixin):
    """A product of a marketplace store or a dish on a restaurant menu (``id`` = "PRD-<digits>")."""

    __tablename__ = "products"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    merchant_id: Mapped[str] = mapped_column(ForeignKey("merchants.id"), index=True)
    vertical: Mapped[str] = mapped_column(String(10), default=Vertical.MARKET, index=True)
    name: Mapped[str] = mapped_column(String(60))
    # MARKET: ITEM_CATEGORIES; FOOD: FOOD_CATEGORIES (canonical slug of the menu section)
    category: Mapped[str] = mapped_column(String(30), default="lainnya", index=True)
    section: Mapped[str | None] = mapped_column(String(60), nullable=True)  # menu section / store shelf name
    sku: Mapped[str | None] = mapped_column(String(60), nullable=True)  # market base SKU (variant suffix per line)
    price: Mapped[int] = mapped_column(Integer)
    original_price: Mapped[int | None] = mapped_column(Integer, nullable=True)  # strike-through price of a promo
    description: Mapped[str] = mapped_column(Text, default="")
    options: Mapped[list[Any]] = mapped_column(default=list)
    stock: Mapped[int | None] = mapped_column(Integer, nullable=True)  # market; None = not tracked
    available: Mapped[bool] = mapped_column(Boolean, default=True)
    rating: Mapped[float] = mapped_column(Float, default=0.0)
    rating_count: Mapped[int] = mapped_column(Integer, default=0)
    sold_count: Mapped[int] = mapped_column(Integer, default=0)
    tags: Mapped[list[Any]] = mapped_column(default=list)  # e.g. ["terlaris", "promo"]
    position: Mapped[int] = mapped_column(Integer, default=0)  # order within the store / menu section
