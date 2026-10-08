"""Catalog API (/api/catalog): home per vertical, categories, stores and products with filters, sorts and paging,
store / product detail (options, stock, availability), errors and access."""

from __future__ import annotations

import pytest

from .conftest import AGENT, BUDI, err


async def get(api, url, who=BUDI, **params):
    r = await api.get(who, url, params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def test_market_home(api):
    home = await get(api, "/api/catalog/home", vertical="MARKET")
    assert home["vertical"] == "MARKET" and len(home["categories"]) >= 8
    assert all(c["count"] > 0 and c["label"] for c in home["categories"])
    featured = home["featured"]
    per_store: dict[str, int] = {}
    for p in featured:
        per_store[p["merchant_id"]] = per_store.get(p["merchant_id"], 0) + 1
    assert 0 < len(featured) <= 12 and max(per_store.values()) <= 2
    assert all(p["available"] and p["vertical"] == "MARKET" for p in featured)
    assert len(home["stores"]) == 10 and home["store_total"] == 14
    counts = [s["rating_count"] for s in home["stores"]]
    assert counts == sorted(counts, reverse=True)  # most reviewed first
    promos = {v["code"] for v in home["promos"]}
    assert {"HEMAT50", "WELCOME25"} <= promos and not promos & {"MAKANHEMAT", "ONGKIRFOOD", "PAYDAY20"}
    card = home["stores"][0]
    assert {"id", "vertical", "name", "badge", "city", "rating", "rating_count", "cuisine", "prep_minutes",
            "distance_km", "delivery_fee_estimate", "eta_minutes_estimate", "open_hours", "product_count"} <= set(card)
    assert card["delivery_fee_estimate"] == 12_000 and card["is_open"] is None and card["eta_minutes_estimate"] is None
    assert {"id", "merchant_id", "vertical", "name", "category", "section", "price", "original_price", "rating",
            "rating_count", "sold_count", "available", "tags", "store_name"} <= set(featured[0])


async def test_food_home(api):
    home = await get(api, "/api/catalog/home", vertical="food")
    assert home["vertical"] == "FOOD" and any(c["slug"] == "ayam" for c in home["categories"])
    assert any(c["slug"] == "rekomendasi" for c in home["dish_categories"])
    featured = home["featured"]
    assert featured and all(p["vertical"] == "FOOD" and p["available"] for p in featured)
    assert len({p["merchant_id"] for p in featured}) == len(featured)  # one per restaurant
    promos = {v["code"] for v in home["promos"]}
    assert {"MAKANHEMAT", "ONGKIRFOOD"} <= promos and "HEMAT50" not in promos
    kopi = next(s for s in home["stores"] if s["id"] == "MER-25")
    assert (kopi["delivery_fee_estimate"], kopi["eta_minutes_estimate"], kopi["cuisine"]) == (8_000, 11, "Kopi, Roti")
    assert kopi["is_open"] is True and kopi["open_hours"] == "00.00–24.00" and kopi["badge"] == "FAVORITE"
    # most restaurants deliver around the clock (demos at any hour); a few keep real opening hours
    food = (await get(api, "/api/catalog/stores", vertical="FOOD", limit=50))["stores"]
    hours = [s["open_hours"] for s in food]
    assert hours.count("00.00–24.00") >= 6 and 2 <= len([h for h in hours if h != "00.00–24.00"]) <= 3
    cats = await get(api, "/api/catalog/categories", vertical="FOOD")
    assert cats["kind"] == "cuisine"
    cats = await get(api, "/api/catalog/categories", vertical="MARKET")
    assert cats["kind"] == "product" and any(c["slug"] == "elektronik" for c in cats["categories"])


async def test_store_lists_filters_sorts_and_paging(api):
    food = await get(api, "/api/catalog/stores", vertical="FOOD", sort="distance", limit=50)
    distances = [s["distance_km"] for s in food["stores"]]
    assert food["total"] == 10 and distances == sorted(distances)
    ratings = [s["rating"] for s in (await get(api, "/api/catalog/stores", vertical="MARKET", sort="rating",
                                               limit=50))["stores"]]
    assert ratings == sorted(ratings, reverse=True)
    p1 = await get(api, "/api/catalog/stores", limit=5, offset=0)
    p2 = await get(api, "/api/catalog/stores", limit=5, offset=5)
    everything = await get(api, "/api/catalog/stores", limit=50)
    assert p1["total"] == p2["total"] == everything["total"] == 24
    assert [s["id"] for s in everything["stores"][:10]] == [s["id"] for s in p1["stores"] + p2["stores"]]
    assert [s["id"] for s in (await get(api, "/api/catalog/stores", q="geprek"))["stores"]] == ["MER-21"]
    assert [s["id"] for s in (await get(api, "/api/catalog/stores", vertical="FOOD", category="kopi"))["stores"]] == \
        ["MER-25"]
    electronics = {s["id"] for s in (await get(api, "/api/catalog/stores", vertical="MARKET",
                                               category="elektronik"))["stores"]}
    assert "MER-01" in electronics and "MER-04" not in electronics
    bandung = (await get(api, "/api/catalog/stores", vertical="FOOD", city="bandung"))["stores"]
    assert {s["id"] for s in bandung} == {"MER-27", "MER-30"}


async def test_store_detail(api):
    d = await get(api, "/api/catalog/stores/mer-21")
    names = [s["name"] for s in d["sections"]]
    assert names[0] == "Rekomendasi" and "Minuman" in names and d["product_count"] == 10
    assert sum(len(s["products"]) for s in d["sections"]) == 10
    kulit = next(p for s in d["sections"] for p in s["products"] if p["id"] == "PRD-22107")
    assert kulit["available"] is False  # "Habis" stays listed, flagged
    lumo = await get(api, "/api/catalog/stores/MER-01")
    assert [v["code"] for v in lumo["vouchers"]] == ["LUMO10"] and lumo["followers"] > 0 and len(lumo["sections"]) >= 3
    assert err(await api.get(BUDI, "/api/catalog/stores/MER-99")) == (404, "not_found")


async def test_product_lists(api):
    asc = await get(api, "/api/catalog/products", vertical="MARKET", sort="price_asc", limit=50)
    prices = [p["price"] for p in asc["products"] if p["available"]]
    assert prices == sorted(prices) and asc["total"] >= 100
    desc = [p["price"] for p in (await get(api, "/api/catalog/products", vertical="MARKET", sort="price_desc",
                                           limit=5))["products"]]
    assert desc == sorted(desc, reverse=True) and desc[0] >= 8_000_000
    a = await get(api, "/api/catalog/products", limit=7, offset=0, sort="newest")
    b = await get(api, "/api/catalog/products", limit=7, offset=7, sort="newest")
    assert a["total"] == b["total"] == 210 and not {p["id"] for p in a["products"]} & {p["id"] for p in b["products"]}
    assert any(p["id"] == "PRD-10102" for p in (await get(api, "/api/catalog/products", q="mouse"))["products"])
    shelf = (await get(api, "/api/catalog/products", merchant_id="MER-02", limit=50))["products"]
    assert shelf[-1]["id"] == "PRD-10208" and shelf[-1]["available"] is False  # sold out, listed last
    assert all(p["available"] for p in shelf[:-1])
    orderable = await get(api, "/api/catalog/products", merchant_id="MER-02", available="true", limit=50)
    assert orderable["total"] == len(shelf) - 1
    boba = await get(api, "/api/catalog/products", vertical="FOOD", category="boba")
    assert boba["total"] >= 3 and all(p["category"] == "boba" for p in boba["products"])
    ranged = (await get(api, "/api/catalog/products", min_price=20_000, max_price=30_000, limit=50))["products"]
    assert ranged and all(20_000 <= p["price"] <= 30_000 for p in ranged)


async def test_product_detail(api):
    d = await get(api, "/api/catalog/products/prd-22101")
    level = next(g for g in d["options"] if g["name"] == "Level pedas")
    extra = next(g for g in d["options"] if g["name"] == "Tambahan")
    assert level["required"] and not level["multi"] and {"label": "Level 3", "price": 0} in level["values"]
    assert extra["multi"] and extra["max"] == 3 and {"label": "Telur ceplok", "price": 4_000} in extra["values"]
    assert d["store"]["id"] == "MER-21" and d["stock"] is None and d["max_quantity"] == 99
    assert 0 < len(d["more_from_store"]) <= 6
    sold_out = await get(api, "/api/catalog/products/PRD-10208")
    assert (sold_out["available"], sold_out["stock"], sold_out["max_quantity"]) == (False, 0, 0)
    assert err(await api.get(BUDI, "/api/catalog/products/PRD-0"))[0] == 404


@pytest.mark.parametrize("url,params,expected", [
    ("/api/catalog/stores", {"sort": "cheapest"}, (400, "invalid_sort")),
    ("/api/catalog/stores", {"vertical": "TRAVEL"}, (400, "invalid_vertical")),
    ("/api/catalog/products", {"sort": "random"}, (400, "invalid_sort")),
    ("/api/catalog/products", {"min_price": 5, "max_price": 1}, (400, "invalid_price_range")),
    ("/api/catalog/products", {"limit": 0}, (422, "validation_error")),
    ("/api/catalog/home", {"vertical": "x"}, (400, "invalid_vertical")),
])
async def test_catalog_errors(api, url, params, expected):
    assert err(await api.get(BUDI, url, params=params)) == expected


async def test_catalog_is_for_every_signed_in_principal(api, client):
    assert (await api.get(AGENT, "/api/catalog/home")).status_code == 200
    assert (await client.get("/api/catalog/home")).status_code == 401
