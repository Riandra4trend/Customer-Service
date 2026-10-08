"""Checkout API (/api/shop/checkout/quote, /api/shop/checkout): quote shape, error envelope + codes, payment methods,
idempotency (sequential and concurrent), stock, voucher attempts, rollback, audit and rate limit."""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime

import pytest

from app.models import AuditLog, Order, VoucherAttempt

from .conftest import AGENT, BUDI, SITI, db_rows, err


def market_cart(voucher=None, method="EWALLET", **extra):
    body = {"vertical": "MARKET", "payment_method": method, "groups": [
        {"merchant_id": "MER-01", "items": [{"product_id": "PRD-10102", "quantity": 1, "options": {"Warna": "Hitam"}},
                                            {"product_id": "PRD-10103", "quantity": 2}]},
        {"merchant_id": "MER-03", "items": [{"product_id": "PRD-10305", "quantity": 1,
                                             "options": {"Warna": "Hitam", "Ukuran": "42"}}]}]}
    if voucher:
        body["voucher_code"] = voucher
    return body | extra


def food_cart(merchant="MER-21", items=None, method="EWALLET", voucher=None):
    items = items or [{"product_id": "PRD-22101", "quantity": 2,
                       "options": {"Level pedas": "Level 3", "Tambahan": ["Telur ceplok"]}, "notes": "tanpa sambal"},
                      {"product_id": "PRD-22108", "quantity": 2, "options": {"Es": "Sedikit es"}}]
    body = {"vertical": "FOOD", "groups": [{"merchant_id": merchant, "items": items}], "payment_method": method}
    return body | ({"voucher_code": voucher} if voucher else {})


def rid() -> str:
    return "test-" + uuid.uuid4().hex[:16]


def consistent(q) -> bool:
    t = q["totals"]
    return all(g["total"] == g["subtotal"] + g["shipping_fee"] + g["service_fee"] - g["discount"]
               - g["shipping_discount"] for g in q["groups"]) and t["total"] == sum(g["total"] for g in q["groups"])


async def quote(api, body, who=BUDI):
    r = await api.post(who, "/api/shop/checkout/quote", json=body)
    assert r.status_code == 200, r.text
    return r.json()


async def place(api, body, who=BUDI, key=None):
    r = await api.post(who, "/api/shop/checkout", json=body | {"client_request_id": key or rid()})
    assert r.status_code == 200, r.text
    return r.json()


async def test_quote_market_multi_store(api):
    q = await quote(api, market_cart("HEMAT50"))
    g1, g2 = q["groups"]
    assert q["voucher"]["valid"] and q["voucher"]["discount"] == 50_000
    assert (g1["discount"], g2["discount"], g1["subtotal"], g2["subtotal"]) == (15_015, 34_985, 197_000, 459_000)
    assert consistent(q) and q["payment_methods"] == ["EWALLET", "CARD", "BANK_TRANSFER", "COD"]
    services1 = {o["service"] for o in g1["shipping_options"]}
    services2 = {o["service"] for o in g2["shipping_options"]}
    assert "Same Day" in services1 and "Same Day" not in services2  # Jakarta buyer, Surabaya store
    assert g1["shipping_option"] == "CRR-KLT" and g1["shipping_fee"] == 12_000 and g1["service_fee"] == 1_000
    assert g1["merchant"]["id"] == "MER-01" and "product_count" in g1["merchant"]
    assert g1["items"][0]["variant"] == "Hitam" and g1["items"][1]["amount"] == 78_000
    assert g2["items"][0]["variant"] == "Hitam, 42"
    body = market_cart()
    body["groups"][0]["shipping_option"] = "CRR-ENX"
    yes = await quote(api, body)
    assert yes["groups"][0]["shipping_fee"] == 24_000 and yes["groups"][0]["shipping_option"] == "CRR-ENX"


async def test_quote_food(api):
    q = await quote(api, food_cart())
    g = q["groups"][0]
    assert g["items"][0]["unit_price"] == 26_000 and g["items"][0]["variant"] == "Level 3, + Telur ceplok"
    assert g["items"][0]["notes"] == "tanpa sambal" and g["shipping_fee"] == 8_000 and g["service_fee"] == 2_000
    assert "shipping_options" not in g and q["payment_methods"] == ["EWALLET", "CARD", "COD"]
    minutes = (datetime.fromisoformat(g["eta_at"]) - datetime.now(UTC)).total_seconds() / 60
    assert 22.5 <= minutes <= 24.5  # 15 min prep + 9 min for 2.8 km
    fees = {}
    for merchant, pid in (("MER-27", "PRD-22706"), ("MER-25", "PRD-22505"), ("MER-23", "PRD-22305")):
        fees[merchant] = (await quote(api, food_cart(merchant, [{"product_id": pid, "quantity": 1}])))["groups"][0][
            "shipping_fee"]
    assert fees == {"MER-27": 15_500, "MER-25": 8_000, "MER-23": 13_000}
    free = await quote(api, food_cart("MER-23", [{"product_id": "PRD-22305", "quantity": 3}], voucher="ONGKIRFOOD"))
    assert free["voucher"]["shipping_discount"] == 10_000 and free["groups"][0]["shipping_discount"] == 10_000
    assert consistent(free)
    assert (await quote(api, food_cart(voucher="ONGKIRFOOD")))["voucher"]["shipping_discount"] == 8_000
    hemat = await quote(api, food_cart(voucher="MAKANHEMAT"))
    assert hemat["voucher"]["discount"] == 15_000 and consistent(hemat)


async def test_invalid_vouchers_never_block_the_quote_and_are_recorded(api):
    small = {"vertical": "MARKET", "payment_method": "EWALLET", "voucher_code": "hemat50",
             "groups": [{"merchant_id": "MER-01", "items": [{"product_id": "PRD-10103", "quantity": 1}]}]}

    async def rejected(code: str) -> int:
        return len(await db_rows(VoucherAttempt, VoucherAttempt.customer_id == "CUS-1001",
                                 VoucherAttempt.voucher_code == code, VoucherAttempt.status == "REJECTED"))

    before = await rejected("HEMAT50")
    v = (await quote(api, small))["voucher"]
    assert v["valid"] is False and v["failed_condition"] == "MIN_SPEND" and v["discount"] == 0
    assert "Rp300.000" in v["message"]
    assert await rejected("HEMAT50") == before + 1
    await quote(api, small)
    assert await rejected("HEMAT50") == before + 1  # identical rejection deduplicated for 10 minutes
    assert (await quote(api, market_cart("MAKANHEMAT")))["voucher"]["failed_condition"] == "VERTICAL"
    latest = (await db_rows(VoucherAttempt, VoucherAttempt.customer_id == "CUS-1001",
                            VoucherAttempt.voucher_code == "MAKANHEMAT", order_by=VoucherAttempt.attempted_at))[-1]
    assert (latest.vertical, latest.failure_reason) == ("MARKET", "VERTICAL")
    assert (await quote(api, market_cart("NOPE123")))["voucher"]["failed_condition"] == "NOT_FOUND"
    assert (await quote(api, market_cart("PAYDAY20")))["voucher"]["failed_condition"] == "EXPIRED"


@pytest.mark.parametrize("body,expected", [
    (food_cart(items=[{"product_id": "PRD-22101", "quantity": 1}]), (422, "option_required")),
    (food_cart(items=[{"product_id": "PRD-22101", "quantity": 1,
                       "options": {"Level pedas": "Level 1", "Tambahan": ["Rendang"]}}]), (422, "invalid_option")),
    (food_cart(items=[{"product_id": "PRD-22101", "quantity": 1, "options": {"Level pedas": ["Level 1", "Level 3"]}}]),
     (422, "invalid_option")),
    (food_cart("MER-30", [{"product_id": "PRD-23001", "quantity": 1, "options": {
        "Ukuran": "Regular", "Gula": "50%", "Topping": ["Pudding", "Cheese foam", "Extra boba"]}}]),
     (422, "invalid_option")),
    (food_cart(items=[{"product_id": "PRD-22107", "quantity": 1}]), (409, "product_unavailable")),
    ({"vertical": "FOOD", "payment_method": "EWALLET", "groups": [
        {"merchant_id": "MER-21", "items": [{"product_id": "PRD-22105", "quantity": 1}]},
        {"merchant_id": "MER-22", "items": [{"product_id": "PRD-22207", "quantity": 1}]}]},
     (422, "multiple_restaurants")),
    (food_cart(method="BANK_TRANSFER"), (422, "payment_method_not_allowed")),
    (food_cart(items=[{"product_id": "PRD-22207", "quantity": 1}]), (422, "product_not_found")),
    ({"vertical": "MARKET", "payment_method": "EWALLET", "groups": [
        {"merchant_id": "MER-21", "items": [{"product_id": "PRD-22105", "quantity": 1}]}]}, (422, "vertical_mismatch")),
    ({"vertical": "MARKET", "payment_method": "EWALLET", "groups": [
        {"merchant_id": "MER-03", "items": [{"product_id": "PRD-10305", "quantity": 61,
                                             "options": {"Warna": "Hitam", "Ukuran": "42"}}]}]}, (409, "out_of_stock")),
    (food_cart(items=[{"product_id": "PRD-22105", "quantity": 0}]), (400, "invalid_request")),
    ({"vertical": "FOOD", "groups": []}, (400, "empty_cart")),
    ({"vertical": "TRAVEL", "groups": []}, (400, "invalid_vertical")),
    ({"vertical": "MARKET", "groups": [{"merchant_id": "MER-99",
                                        "items": [{"product_id": "PRD-10103", "quantity": 1}]}]},
     (422, "store_not_found")),
    ({"vertical": "MARKET", "groups": [
        {"merchant_id": "MER-01", "items": [{"product_id": "PRD-10103", "quantity": 1}]},
        {"merchant_id": "MER-01", "items": [{"product_id": "PRD-10103", "quantity": 1}]}]}, (400, "duplicate_store")),
])
async def test_quote_errors_use_the_envelope(api, body, expected):
    r = await api.post(BUDI, "/api/shop/checkout/quote", json=body)
    assert err(r) == expected, r.text
    error = r.json()["error"]
    assert error["message"] and isinstance(error["details"], dict)


async def test_quote_access_and_body(api):
    assert (await api.post(BUDI, "/api/shop/checkout/quote", json=[1])).status_code == 422
    assert (await api.post(AGENT, "/api/shop/checkout/quote", json=food_cart())).status_code == 403
    body = market_cart()
    body["groups"][1]["shipping_option"] = "CRR-ANI"
    assert err(await api.post(BUDI, "/api/shop/checkout/quote", json=body)) == (422, "invalid_shipping_option")


async def test_checkout_market_split_stock_idempotency_and_audit(api):
    stock = (await api.get(BUDI, "/api/catalog/products/PRD-10102")).json()
    cable = (await api.get(BUDI, "/api/catalog/products/PRD-10103")).json()
    key = rid()
    res = await place(api, market_cart("HEMAT50"), key=key)
    assert res["created"] is True and len(res["orders"]) == 2 and res["client_request_id"] == key
    assert all(o["status"] == "PAID" and o["payment"]["status"] == "CAPTURED" for o in res["orders"])
    ids = [o["order_id"] for o in res["orders"]]
    assert all(i.startswith("ORD-6") and len(i) == 11 for i in ids)
    assert [o["merchant_id"] for o in res["orders"]] == ["MER-01", "MER-03"]
    d1, d2 = await api.order(BUDI, ids[0]), await api.order(BUDI, ids[1])
    assert (d1["amounts"]["discount"], d2["amounts"]["discount"]) == (15_015, 34_985)
    assert d1["amounts"]["voucher_code"] == "HEMAT50" and d1["simulated"] is True and d1["vertical"] == "MARKET"
    assert d1["courier"]["name"] == "Kilat Kirim" and d1["courier"]["tracking_number"] is None
    assert d1["items"][0]["product_id"] == "PRD-10102" and d1["items"][0]["variant"] == "Hitam"
    after = (await api.get(BUDI, "/api/catalog/products/PRD-10102")).json()
    assert after["stock"] == stock["stock"] - 1 and after["sold_count"] == stock["sold_count"] + 1
    assert (await api.get(BUDI, "/api/catalog/products/PRD-10103")).json()["stock"] == cable["stock"] - 2
    vs = {v["code"]: v for v in (await api.get(BUDI, "/api/shop/vouchers")).json()["vouchers"]}
    assert vs["HEMAT50"]["failed_condition"] == "USAGE_LIMIT"

    again = await place(api, market_cart("HEMAT50"), key=key)  # retry: same orders, nothing re-validated
    assert again["created"] is False and [o["order_id"] for o in again["orders"]] == ids
    assert (await api.get(BUDI, "/api/catalog/products/PRD-10102")).json()["stock"] == after["stock"]
    audits = await db_rows(AuditLog, AuditLog.action == "order.placed", AuditLog.order_id == ids[0])
    assert len(audits) == 1 and audits[0].amount == d1["total"] and audits[0].idempotency_key == f"checkout:{key}"
    r = await api.post(BUDI, "/api/shop/checkout", json=market_cart("HEMAT50") | {"client_request_id": rid()})
    assert err(r) == (422, "voucher_invalid") and r.json()["error"]["details"]["failed_condition"] == "USAGE_LIMIT"


async def test_concurrent_duplicates_create_one_checkout(api):
    key = rid()
    body = {"vertical": "MARKET", "payment_method": "CARD", "client_request_id": key, "groups": [
        {"merchant_id": "MER-10", "items": [{"product_id": "PRD-11001", "quantity": 1}]}]}
    rs = await asyncio.gather(*(api.post(BUDI, "/api/shop/checkout", json=body) for _ in range(4)))
    ok = [r.json() for r in rs if r.status_code == 200]
    conflicts = [r for r in rs if r.status_code != 200]
    assert all(err(r) == (409, "checkout_in_progress") for r in conflicts), [r.text for r in conflicts]
    assert sum(o["created"] for o in ok) == 1 and len(ok) + len(conflicts) == 4
    retry = await api.post(BUDI, "/api/shop/checkout", json=body)
    rows = await db_rows(Order, Order.client_request_id == key)
    assert retry.status_code == 200 and retry.json()["created"] is False and len(rows) == 1
    assert retry.json()["orders"][0]["order_id"] == rows[0].id


async def test_payment_methods(api):
    va = (await place(api, {"vertical": "MARKET", "payment_method": "BANK_TRANSFER", "groups": [
        {"merchant_id": "MER-07", "items": [{"product_id": "PRD-10701", "quantity": 1}]}]}))["orders"][0]
    assert va["status"] == "AWAITING_PAYMENT" and va["payment"]["status"] == "PENDING"
    assert va["payment"]["va_number"].startswith("880808") and len(va["payment"]["va_number"]) == 16
    hours = (datetime.fromisoformat(va["payment"]["due_at"]) - datetime.now(UTC)).total_seconds() / 3600
    assert 23.9 <= hours <= 24.1
    detail = await api.order(BUDI, va["order_id"])
    assert detail["can_pay"] and detail["can_cancel_direct"] and detail["can_advance"]
    paid = (await api.post(BUDI, f"/api/shop/orders/{va['order_id']}/pay")).json()
    assert paid["status"] == "PAID" and paid["payment"]["status"] == "CAPTURED"
    cod = (await place(api, {"vertical": "MARKET", "payment_method": "COD", "groups": [
        {"merchant_id": "MER-01", "items": [{"product_id": "PRD-10103", "quantity": 1}],
         "shipping_option": "CRR-ANI"}]}))["orders"][0]
    assert cod["status"] == "PAID" and cod["payment"] == {"method": "COD", "status": "PENDING", "va_number": None,
                                                          "due_at": None}
    cod_detail = await api.order(BUDI, cod["order_id"])
    assert cod_detail["amounts"]["shipping_fee"] == 30_000 and cod_detail["courier"]["name"] == "Antar Instan"
    meal = (await place(api, food_cart() | {"notes": "Rumah pagar hijau"}))["orders"][0]
    d = await api.order(BUDI, meal["order_id"])
    assert meal["status"] == "PAID" and d["vertical"] == "FOOD" and d["notes"] == "Rumah pagar hijau"
    assert d["items"][0]["notes"] == "tanpa sambal" and d["items"][0]["unit_price"] == 26_000
    assert d["store"]["cuisine"] == "Ayam, Indonesia" and d["driver"] is None and d["courier"] is None
    assert 20 <= d["eta_minutes_remaining"] <= 25 and d["policy"]["photo_required_above"] == 30_000
    tunai = (await place(api, food_cart("MER-24", [{"product_id": "PRD-22405", "quantity": 1}], method="COD")))[
        "orders"][0]
    assert tunai["payment"]["method"] == "COD" and tunai["payment"]["status"] == "PENDING"
    assert "tunai" in (await api.order(BUDI, tunai["order_id"]))["timeline"][0]["description"].lower()
    r = await api.post(BUDI, f"/api/shop/orders/{meal['order_id']}/cancel")
    assert err(r) == (409, "use_help_chat")  # a paid order is cancelled through the help chat


async def test_checkout_errors_and_rollback(api):
    body = food_cart()
    assert err(await api.post(BUDI, "/api/shop/checkout", json=body)) == (400, "missing_request_id")
    no_method = food_cart() | {"client_request_id": rid()}
    no_method.pop("payment_method")
    assert err(await api.post(BUDI, "/api/shop/checkout", json=no_method)) == (400, "invalid_request")
    before = await db_rows(VoucherAttempt, VoucherAttempt.customer_id == "CUS-1001",
                           VoucherAttempt.voucher_code == "PAYDAY20")
    r = await api.post(BUDI, "/api/shop/checkout", json=market_cart("PAYDAY20") | {"client_request_id": rid()})
    assert err(r) == (422, "voucher_invalid") and r.json()["error"]["details"]["failed_condition"] == "EXPIRED"
    after = await db_rows(VoucherAttempt, VoucherAttempt.customer_id == "CUS-1001",
                          VoucherAttempt.voucher_code == "PAYDAY20")
    assert len(after) == len(before) + 1  # the REJECTED attempt survives the failed checkout
    n = len(await db_rows(Order))
    r = await api.post(BUDI, "/api/shop/checkout", json={
        "vertical": "MARKET", "payment_method": "EWALLET", "client_request_id": rid(), "groups": [
            {"merchant_id": "MER-01", "items": [{"product_id": "PRD-10103", "quantity": 1}]},
            {"merchant_id": "MER-02", "items": [{"product_id": "PRD-10208", "quantity": 1}]}]})
    assert err(r) == (409, "product_unavailable") and len(await db_rows(Order)) == n  # no partial orders
    assert (await api.post(AGENT, "/api/shop/checkout", json=food_cart() | {"client_request_id": rid()})
            ).status_code == 403


async def test_voucher_comes_back_when_an_unpaid_order_is_cancelled(api):
    res = await place(api, {"vertical": "MARKET", "payment_method": "BANK_TRANSFER", "voucher_code": "HEMAT50",
                            "groups": [{"merchant_id": "MER-03", "items": [
                                {"product_id": "PRD-10305", "quantity": 1,
                                 "options": {"Warna": "Putih", "Ukuran": "40"}}]}]}, who=SITI)
    oid = res["orders"][0]["order_id"]
    used = {v["code"]: v for v in (await api.get(SITI, "/api/shop/vouchers")).json()["vouchers"]}["HEMAT50"]
    assert (await api.post(SITI, f"/api/shop/orders/{oid}/cancel")).status_code == 200
    back = {v["code"]: v for v in (await api.get(SITI, "/api/shop/vouchers")).json()["vouchers"]}["HEMAT50"]
    assert used["uses_left"] == 0 and back["uses_left"] == 1 and back["usable"] is True


async def test_checkout_rate_limit(api):
    from app.api import shop

    codes = []
    for _ in range(shop.CHECKOUTS_PER_MINUTE + 1):
        r = await api.post(BUDI, "/api/shop/checkout", json={"vertical": "FOOD", "client_request_id": rid(),
                                                             "groups": []})
        codes.append(err(r))
    assert codes[:-1] == [(400, "empty_cart")] * shop.CHECKOUTS_PER_MINUTE and codes[-1] == (429, "rate_limited")
