"""Customer shop API (/api/shop): order list (tabs, counts, cursor paging, search, vertical switch), order detail
for both verticals, ownership (404) and roles, confirm / pay / cancel / advance, claims, profile and vouchers."""

from __future__ import annotations

from typing import Any

import pytest

from app.models import AuditLog

from .conftest import (
    AGENT,
    ANDI,
    BUDI,
    DEWI,
    FAJAR,
    HENDRA,
    KEVIN,
    MAYA,
    PUTRI,
    RUDI,
    SITI,
    SUP,
    db_rows,
    err,
)

TABS = ("all", "unpaid", "processing", "shipped", "delivered", "completed", "cancelled", "complaints")
# Never shown to buyers (staff-only data): queues, priorities, risk, fraud signals, internal ids, phones.
FORBIDDEN_KEYS = {"queue", "priority", "risk", "risk_context", "escalation_reason", "escalation_detail", "ai_summary",
                  "distance_from_address_m", "recipient_confirmed", "photo_ref", "requested_by_id", "approved_by",
                  "idempotency_key", "provider_ref", "phone"}
INTERNAL_VALUES = {"fraud_review", "account_security", "legal_safety"}


def keys_deep(obj: Any) -> set[str]:
    if isinstance(obj, dict):
        return set(obj) | set().union(*(keys_deep(v) for v in obj.values()))
    if isinstance(obj, list):
        return set().union(*(keys_deep(v) for v in obj)) if obj else set()
    return set()


def values_deep(obj: Any) -> set[str]:
    if isinstance(obj, dict):
        return set().union(*(values_deep(v) for v in obj.values())) if obj else set()
    if isinstance(obj, list):
        return set().union(*(values_deep(v) for v in obj)) if obj else set()
    return {obj} if isinstance(obj, str) else set()


async def orders(api, who, **params) -> dict[str, Any]:
    r = await api.get(who, "/api/shop/orders", params={"limit": 50} | params)
    assert r.status_code == 200, r.text
    return r.json()


# ------------------------------------------------------------------------------------------------
# List
# ------------------------------------------------------------------------------------------------
async def test_order_list_counts_tabs_and_vertical_switch(api):
    d = await orders(api, BUDI)
    assert d["counts"] == {"all": 21, "unpaid": 1, "processing": 4, "shipped": 3, "delivered": 7, "completed": 4,
                           "cancelled": 2, "complaints": 1}
    assert len(d["orders"]) == 21 and d["next_cursor"] is None and d["tab"] == "all" and d["vertical"] == "all"
    placed = [o["placed_at"] for o in d["orders"]]
    assert placed == sorted(placed, reverse=True)  # newest first
    for tab in TABS:
        rows = await orders(api, BUDI, tab=tab)
        assert len(rows["orders"]) == d["counts"][tab] and rows["counts"] == d["counts"], tab
    market, food = await orders(api, BUDI, vertical="MARKET"), await orders(api, BUDI, vertical="food")
    assert market["counts"]["all"] == 13 and food["counts"] == {
        "all": 8, "unpaid": 0, "processing": 2, "shipped": 1, "delivered": 3, "completed": 1, "cancelled": 1,
        "complaints": 0}
    assert all(o["vertical"] == "FOOD" for o in food["orders"]) and food["vertical"] == "FOOD"
    assert {o["order_id"] for o in food["orders"]} == {f"ORD-1100{i}" for i in range(1, 9)}
    siti = await orders(api, SITI)
    assert siti["counts"]["all"] == 6 and {o["order_id"][:5] for o in siti["orders"]} == {"ORD-2"}


async def test_cursor_paging_and_search(api):
    everything = [o["order_id"] for o in (await orders(api, BUDI))["orders"]]
    seen, cursor, pages = [], None, 0
    while True:
        page = await orders(api, BUDI, limit=5, **({"cursor": cursor} if cursor else {}))
        pages += 1
        seen += [o["order_id"] for o in page["orders"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert pages == 5 and seen == everything
    assert [o["order_id"] for o in (await orders(api, BUDI, q="mouse wireless"))["orders"]] == ["ORD-10008"]
    by_store = await orders(api, BUDI, q="Arka Sport")
    assert sorted(o["order_id"] for o in by_store["orders"]) == ["ORD-10002", "ORD-10011"]
    assert by_store["counts"]["all"] == 2  # counts follow the search
    assert [o["order_id"] for o in (await orders(api, BUDI, q="ord-1001", tab="shipped"))["orders"]] == ["ORD-10010"]
    assert [o["order_id"] for o in (await orders(api, BUDI, q="geprek"))["orders"]] == ["ORD-11001"]
    assert (await orders(api, BUDI, q="100%_"))["counts"]["all"] == 0  # LIKE wildcards are literal


@pytest.mark.parametrize("params,expected", [
    ({"tab": "returns"}, (400, "invalid_tab")),
    ({"cursor": "not-a-cursor"}, (400, "invalid_cursor")),
    ({"vertical": "SPACE"}, (400, "invalid_vertical")),
    ({"limit": 0}, (422, "validation_error")),
    ({"limit": 51}, (422, "validation_error")),
])
async def test_order_list_errors(api, params, expected):
    assert err(await api.get(BUDI, "/api/shop/orders", params=params)) == expected


async def test_list_items_carry_actions_and_never_staff_data(api):
    d = await orders(api, BUDI)
    by_id = {o["order_id"]: o for o in d["orders"]}
    o1 = by_id["ORD-10001"]
    assert o1["status"] == "SHIPPED" and o1["vertical"] == "MARKET" and o1["driver"] is None
    assert o1["courier"] == {"name": "Kilat Kirim", "code": "KLT", "service": "Reguler",
                             "tracking_number": "KLT2610064471"}
    assert not (o1["can_cancel"] or o1["can_confirm"] or o1["can_complain"])
    o2 = by_id["ORD-10002"]
    assert o2["can_complain"] and o2["can_report_not_received"] and o2["can_confirm"]
    assert o2["complaint_deadline"] and o2["not_received_deadline"] and o2["line_count"] == 4 and o2["item_count"] == 5
    assert o2["store"]["badge"] == "OFFICIAL" and [i["name"] for i in o2["items"]][:1] == ["Kaos Polos Premium"]
    assert by_id["ORD-10005"]["can_cancel"] and not by_id["ORD-10006"]["can_cancel"]
    o7 = by_id["ORD-10007"]
    assert o7["status"] == "AWAITING_PAYMENT" and o7["payment_due_at"] and o7["can_cancel"] and o7["can_pay"]
    assert o7["can_cancel_direct"] and not by_id["ORD-10005"]["can_cancel_direct"]
    assert by_id["ORD-10009"]["claim"] == {"has_claims": True, "open": False, "latest_status": "REFUNDED",
                                           "refunded_amount": 55_000} and not by_id["ORD-10009"]["can_complain"]
    o12 = by_id["ORD-10012"]  # the automatic cancellation refund is not a complaint
    assert o12["status"] == "CANCELLED" and not o12["claim"]["has_claims"] and o12["refunded_amount"] == 248_000
    meal = by_id["ORD-11001"]
    assert meal["vertical"] == "FOOD" and meal["courier"] is None
    assert meal["driver"] == {"name": "Joko", "vehicle": "Honda Beat", "plate": "B 4821 KJT"}
    assert meal["store"]["cuisine"] == "Ayam, Indonesia" and isinstance(meal["eta_minutes_remaining"], int)
    assert by_id["ORD-11002"]["can_complain"] and by_id["ORD-11005"]["can_cancel"]
    assert all(o["can_advance"] == (o["status"] in ("AWAITING_PAYMENT", "PAID", "PROCESSING", "SHIPPED"))
               for o in d["orders"])
    assert not keys_deep(d) & FORBIDDEN_KEYS


# ------------------------------------------------------------------------------------------------
# Detail
# ------------------------------------------------------------------------------------------------
async def test_market_order_detail(api):
    det = await api.order(BUDI, "ord-10008")  # ids are case-insensitive
    assert det["order_id"] == "ORD-10008"
    assert det["amounts"] == {"subtotal": 342_000, "shipping_fee": 11_000, "shipping_discount": 0,
                              "service_fee": 1_000, "discount": 30_000, "total": 324_000, "voucher_code": "LUMO10"}
    mouse = next(i for i in det["items"] if i["name"] == "Mouse Wireless Lumo M2")
    assert (mouse["quantity"], mouse["claimed_quantity"], mouse["claimable_quantity"], mouse["amount"]) == \
        (2, 0, 2, 238_000)
    assert mouse["sku"] and mouse["variant"] and mouse["category"] and mouse["product_id"]
    p = det["policy"]
    assert (p["version"], p["complaint_window_days"], p["not_received_window_days"], p["photo_required_above"],
            p["auto_approve_limit"], p["max_claims_per_order"]) == ("3.1", 7, 3, 50_000, 150_000, 3)
    assert p["claim_window_hours"] == {"WRONG_ITEM": 168, "MISSING_ITEM": 168, "DAMAGED_ITEM": 168,
                                       "NOT_AS_DESCRIBED": 168, "NOT_RECEIVED": 72}
    assert det["payment"]["method"] == "EWALLET" and det["payment"]["status"] == "CAPTURED"
    assert det["delivery_proof"] == {"photo_available": True, "recipient_name": "Budi",
                                     "note": "Diterima langsung oleh pembeli"}
    events = [e["event"] for e in det["timeline"]]
    assert events[0] == "ORDER_CREATED" and events[-1] == "DELIVERED" and "SHIPPED" in events
    assert det["cancellation"]["decision_code"] == "NOT_CANCELLABLE_DELIVERED" and not det["cancellation"]["allowed"]
    assert det["case"] is None and det["claims"] == [] and det["eta_minutes_remaining"] is None
    va = await api.order(BUDI, "ORD-10007")
    assert va["payment"]["status"] == "PENDING" and va["payment"]["va_number"] and va["payment"]["due_at"]
    proof = (await api.order(BUDI, "ORD-10003"))["delivery_proof"]  # the not-received showcase: weak evidence
    assert proof["photo_available"] is False and proof["recipient_name"] is None
    late = await api.order(BUDI, "ORD-10010")
    assert late["status"] == "SHIPPED" and not late["can_complain"] and late["courier"]["tracking_number"]
    assert (await api.order(BUDI, "ORD-10006"))["cancellation"]["decision_code"] == "SELLER_PROCESSING"
    assert not keys_deep(det) & FORBIDDEN_KEYS


async def test_food_order_detail_uses_the_food_rule_book(api):
    meal = await api.order(BUDI, "ORD-11001")
    assert meal["vertical"] == "FOOD" and meal["driver"]["name"] == "Joko" and meal["courier"] is None
    assert 0 <= meal["eta_minutes_remaining"] <= 15
    p = meal["policy"]
    assert (p["label"], p["complaint_window_days"], p["not_received_window_days"], p["photo_required_above"],
            p["auto_approve_limit"], p["max_claims_per_order"], p["claim_window_hours"]["NOT_AS_DESCRIBED"]) == \
        ("food-refund-policy v2.0", 1, 1, 30_000, 75_000, 2, 12)
    assert meal["cancellation"]["decision_code"] == "NOT_CANCELLABLE_SHIPPED"
    waiting = await api.order(BUDI, "ORD-11005")
    assert waiting["status"] == "PAID" and waiting["can_cancel"]
    assert waiting["cancellation"] == {"allowed": True, "decision_code": "FREE_CANCELLATION", "refund_amount": 82_500,
                                       "grace_ends_at": None}
    cooking = await api.order(BUDI, "ORD-11006")
    assert cooking["cancellation"]["decision_code"] == "RESTAURANT_PREPARING" and not cooking["can_cancel"]
    spilled = await api.order(BUDI, "ORD-11003")
    line = next(i for i in spilled["items"] if i["name"] == "Bakso Urat Jumbo")
    assert line["variant"] == "Komplit" and spilled["can_complain"] and spilled["can_report_not_received"]
    assert spilled["delivery_proof"]["photo_available"] is True
    assert "phone" not in keys_deep(meal)


async def test_ownership_and_roles(api, client):
    for path in ("/api/shop/orders/ORD-20002", "/api/shop/orders/ORD-99999"):
        assert err(await api.get(BUDI, path)) == (404, "not_found")
    for action in ("confirm", "pay", "cancel", "advance"):
        assert err(await api.post(BUDI, f"/api/shop/orders/ORD-20002/{action}")) == (404, "not_found"), action
        assert err(await api.post(SITI, f"/api/shop/orders/ORD-11001/{action}")) == (404, "not_found"), action
    for path in ("/api/shop/orders", "/api/shop/claims", "/api/shop/profile", "/api/shop/vouchers"):
        assert (await api.get(AGENT, path)).status_code == 403
        assert (await client.get(path)).status_code == 401
    assert (await api.post(AGENT, "/api/shop/orders/ORD-10007/pay")).status_code == 403


# ------------------------------------------------------------------------------------------------
# Mutations
# ------------------------------------------------------------------------------------------------
async def test_confirm_receipt(api):
    r = await api.post(FAJAR, "/api/shop/orders/ORD-50022/confirm")
    d = r.json()
    assert r.status_code == 200 and d["status"] == "COMPLETED" and d["completed_at"]
    assert d["timeline"][-1]["event"] == "COMPLETED" and not d["can_confirm"] and not d["can_complain"]
    again = await api.post(FAJAR, "/api/shop/orders/ORD-50022/confirm")
    assert again.status_code == 200 and again.json()["status"] == "COMPLETED"
    audits = await db_rows(AuditLog, AuditLog.action == "order.receipt_confirmed", AuditLog.order_id == "ORD-50022")
    assert len(audits) == 1 and audits[0].actor_type == "customer"
    r = await api.post(BUDI, "/api/shop/orders/ORD-10001/confirm")
    assert err(r) == (409, "invalid_order_state") and r.json()["error"]["details"]["status"] == "SHIPPED"
    counts = (await orders(api, FAJAR))["counts"]
    assert counts["delivered"] == 1 and counts["completed"] == 3
    food = await api.post(BUDI, "/api/shop/orders/ORD-11004/confirm")
    assert food.status_code == 200 and food.json()["status"] == "COMPLETED" and not food.json()["can_complain"]


async def test_pay_and_cancel_unpaid_orders(api):
    r = await api.post(BUDI, "/api/shop/orders/ORD-10007/pay")
    d = r.json()
    assert r.status_code == 200 and d["status"] == "PAID" and d["payment"]["status"] == "CAPTURED"
    assert d["timeline"][-1]["event"] == "PAYMENT_CONFIRMED" and not d["can_pay"]
    assert (await api.post(BUDI, "/api/shop/orders/ORD-10007/pay")).status_code == 200  # idempotent
    audits = await db_rows(AuditLog, AuditLog.action == "order.paid", AuditLog.order_id == "ORD-10007")
    assert len(audits) == 1 and audits[0].amount == d["total"]
    assert err(await api.post(BUDI, "/api/shop/orders/ORD-11005/pay")) == (409, "invalid_order_state")

    r = await api.post(KEVIN, "/api/shop/orders/ORD-50033/cancel", json={"reason": "Salah pilih buku"})
    d = r.json()
    assert r.status_code == 200 and d["status"] == "CANCELLED" and d["payment"]["status"] == "VOIDED"
    assert "Salah pilih buku" in d["timeline"][-1]["description"] and d["claims"] == []
    assert (await api.post(KEVIN, "/api/shop/orders/ORD-50033/cancel")).status_code == 200  # idempotent
    audit = (await db_rows(AuditLog, AuditLog.action == "order.cancelled", AuditLog.order_id == "ORD-50033"))[0]
    assert audit.policy_version == "cancellation-policy v2.0"
    for oid, code in (("ORD-11005", "FREE_CANCELLATION"), ("ORD-10006", "SELLER_PROCESSING"),
                      ("ORD-11006", "RESTAURANT_PREPARING"), ("ORD-10001", "NOT_CANCELLABLE_SHIPPED")):
        r = await api.post(BUDI, f"/api/shop/orders/{oid}/cancel")
        assert err(r) == (409, "use_help_chat"), oid
        assert r.json()["error"]["details"]["cancellation"]["decision_code"] == code


async def test_advance_demo_control_moves_one_status(api, monkeypatch):
    seen = []
    for _ in range(2):
        r = await api.post(MAYA, "/api/shop/orders/ORD-40002/advance")
        assert r.status_code == 200, r.text
        seen.append((r.json()["advanced"]["from_status"], r.json()["advanced"]["to_status"]))
    assert seen == [("PROCESSING", "SHIPPED"), ("SHIPPED", "DELIVERED")]
    d = r.json()
    assert d["courier"]["tracking_number"] and d["delivery_proof"]["photo_available"] and d["can_complain"]
    assert not d["can_advance"] and d["simulated"] is False
    assert err(await api.post(MAYA, "/api/shop/orders/ORD-40002/advance")) == (409, "invalid_order_state")
    meal = await api.post(BUDI, "/api/shop/orders/ORD-11005/advance")
    assert meal.json()["advanced"] == {"from_status": "PAID", "to_status": "PROCESSING",
                                       "events": ["RESTAURANT_ACCEPTED"]}
    audits = await db_rows(AuditLog, AuditLog.action == "order.advanced", AuditLog.order_id == "ORD-40002")
    assert len(audits) == 2
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "demo_simulation", False)
    assert err(await api.post(BUDI, "/api/shop/orders/ORD-10001/advance")) == (403, "simulation_disabled")


# ------------------------------------------------------------------------------------------------
# Claims, profile, vouchers, chat order picker
# ------------------------------------------------------------------------------------------------
async def test_claims_are_normalised_and_customer_safe(api):
    dewi = (await api.get(DEWI, "/api/shop/claims")).json()["claims"]
    pending = [c for c in dewi if c["order_id"] == "ORD-50013"]
    assert len(pending) == 1 and pending[0]["kind"] == "refund" and pending[0]["status"] == "IN_REVIEW"
    assert pending[0]["amount"] == 867_000 and pending[0]["case_reference"] == "CS-SMP001"  # case not listed twice
    siti = {c["case_reference"]: c for c in (await api.get(SITI, "/api/shop/claims")).json()["claims"]}
    assert siti["CS-SIT001"]["kind"] == "case" and siti["CS-SIT001"]["status"] == "CLOSED"
    assert siti["CS-SIT002"]["status"] == "IN_REVIEW" and "CS-SIT003" not in siti  # order-less case: not a claim
    hendra = (await api.get(HENDRA, "/api/shop/claims")).json()
    assert any(c["case_reference"] == "CS-SMP002" and c["status"] == "IN_REVIEW" for c in hendra["claims"])
    assert not values_deep(hendra) & INTERNAL_VALUES
    andi = (await api.get(ANDI, "/api/shop/claims")).json()["claims"]
    assert sum(c["reason_code"] == "NOT_RECEIVED" for c in andi) == 5  # 3 parcels + 2 meals
    for who in (BUDI, SITI, ANDI, DEWI, FAJAR, KEVIN, HENDRA, RUDI):
        claims = (await api.get(who, "/api/shop/claims")).json()
        statuses = {c["status"] for c in claims["claims"]}
        assert statuses <= {"SUBMITTED", "IN_REVIEW", "APPROVED", "REFUNDED", "REJECTED", "CLOSED"}
        created = [c["created_at"] for c in claims["claims"]]
        assert created == sorted(created, reverse=True)
        assert all(c["reason_code"] != "CANCELLATION" for c in claims["claims"])
        assert not keys_deep(claims) & FORBIDDEN_KEYS


async def test_profile(api):
    dewi = (await api.get(DEWI, "/api/shop/profile")).json()
    assert dewi["wallet_balance"] == 25_000 and "****" in dewi["phone"] and dewi["email"] == DEWI
    assert dewi["tier"] == "PLATINUM" and dewi["customer_id"] == "CUS-2002"
    budi = (await api.get(BUDI, "/api/shop/profile")).json()
    assert budi["order_counts"] == {"all": 21, "active": 8, "delivered": 7, "complaints": 1}
    assert budi["wallet_balance"] == 0 and budi["tier"] == "GOLD" and budi["default_address"]
    assert (await api.get(PUTRI, "/api/shop/profile")).json()["order_counts"]["all"] == 1


async def test_vouchers_per_vertical_and_account(api):
    vs = {v["code"]: v for v in (await api.get(BUDI, "/api/shop/vouchers", params={"vertical": "MARKET"})).json()[
        "vouchers"]}
    assert "HEMAT50" in vs and "PAYDAY20" not in vs and "MAKANHEMAT" not in vs  # expired / other vertical hidden
    assert vs["HEMAT50"]["usable"] is True and vs["HEMAT50"]["uses_left"] == 1
    assert "Rp300.000" in vs["HEMAT50"]["conditions_hint"]
    assert vs["GRATISONGKIR"]["failed_condition"] == "QUOTA" and vs["GRATISONGKIR"]["quota_left"] == 0
    assert vs["WELCOME25"]["failed_condition"] == "NEW_USER_ONLY" and vs["LUMO10"]["failed_condition"] == "USAGE_LIMIT"
    food = {v["code"]: v for v in (await api.get(BUDI, "/api/shop/vouchers", params={"vertical": "FOOD"})).json()[
        "vouchers"]}
    assert food["MAKANHEMAT"]["usable"] and food["ONGKIRFOOD"]["usable"] and "HEMAT50" not in food
    fajar = {v["code"]: v for v in (await api.get(FAJAR, "/api/shop/vouchers", params={"vertical": "FOOD"})).json()[
        "vouchers"]}
    assert fajar["ONGKIRFOOD"]["failed_condition"] == "USAGE_LIMIT" and fajar["MAKANHEMAT"]["usable"]
    putri = {v["code"]: v for v in (await api.get(PUTRI, "/api/shop/vouchers")).json()["vouchers"]}
    assert putri["WELCOME25"]["usable"]  # new account
    en = (await api.get(MAYA, "/api/shop/vouchers", params={"lang": "en"})).json()
    assert en["vertical"] == "all" and any("Min. spend" in v["conditions_hint"] for v in en["vouchers"])
    assert err(await api.get(BUDI, "/api/shop/vouchers", params={"vertical": "TRAVEL"}))[0] == 400


async def test_chat_order_picker_keeps_its_shape(api):
    rows = (await api.get(BUDI, "/api/chat/orders")).json()["orders"]
    assert len(rows) == 8
    for o in rows:
        assert {"order_id", "merchant", "status", "total", "placed_at", "items", "vertical", "merchant_badge",
                "item_count"} <= o.keys() and all(isinstance(x, str) for x in o["items"])
    assert {o["vertical"] for o in rows} == {"MARKET", "FOOD"}
    assert (await api.get(SUP, "/api/chat/orders")).status_code == 403
