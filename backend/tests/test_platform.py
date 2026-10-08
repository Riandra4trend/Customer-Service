"""Platform and operations: /health identity, /ready, demo accounts for the login page, login, Ops metrics (CSAT,
split by vertical), audit log filters, tool catalogue, system info and their access rules."""

from __future__ import annotations

import uuid

from app.config import get_settings
from app.seed import data as D
from app.seed import sample_data as S

from .conftest import ADMIN, AGENT, BUDI, KM, SUP, VIEWER, err


async def test_health_and_ready(client):
    assert (await client.get("/health")).json() == {"status": "ok", "service": "cs-platform"}
    ready = (await client.get("/ready")).json()
    assert ready["status"] == "ready" and ready["llm"] == "local" and ready["embeddings"] == "local:hash-v3:768"
    assert {"llm_model", "llm_status"} <= ready.keys() and ready["llm_status"] == "local"
    assert ready["demo_simulation"]["enabled"] is True and ready["demo_simulation"]["running"] is False


async def test_demo_accounts_list_staff_then_every_customer(client, monkeypatch):
    assert err(await client.get("/api/auth/demo-accounts"))[0] == 404  # SEED_DEMO_DATA off: hidden
    monkeypatch.setattr(get_settings(), "seed_demo_data", True)
    d = (await client.get("/api/auth/demo-accounts")).json()
    accounts = d["accounts"]
    customers = [a for a in accounts if a["group"] == "customer"]
    assert d["password"] == "Demo123!" and len(customers) == 10
    assert all(a["group"] == "staff" for a in accounts[: len(accounts) - 10])
    assert [a["customer_id"] for a in customers] == sorted(a["customer_id"] for a in customers)
    assert all(a.get("note") and a.get("note_id") for a in accounts)
    assert {"budi@example.com", "rudi@example.com", "putri@example.com"} <= {a["email"] for a in accounts}
    monkeypatch.setattr(get_settings(), "app_env", "production")
    assert err(await client.get("/api/auth/demo-accounts"))[0] == 404


async def test_login_and_me(client, api):
    r = await client.post("/api/auth/login", json={"email": "BUDI@example.com", "password": "Demo123!"})
    assert r.status_code == 200 and r.json()["user"]["customer_id"] == "CUS-1001"
    assert err(await client.post("/api/auth/login", json={"email": "budi@example.com", "password": "nope"}))[0] == 401
    me = (await api.get(AGENT, "/api/auth/me")).json()
    assert me["role"] == "CUSTOMER_SERVICE_AGENT" and me["email"] == AGENT


async def test_ops_metrics_csat_and_vertical_split(api):
    m = (await api.get(SUP, "/api/ops/metrics", params={"hours": 720})).json()
    conv = m["conversations"]
    ratings = [c["csat"][0] for c in [*D.PRIOR_CASES, *S.CASES] if c.get("csat")]  # seeded: 3, 5, 4
    assert conv["csat_count"] == len(ratings) >= 3 and conv["csat_avg"] == round(sum(ratings) / len(ratings), 2)
    assert conv["csat_distribution"] == {str(s): ratings.count(s) for s in range(1, 6)}
    bv = m["by_vertical"]
    assert set(bv) == {"MARKET", "FOOD", "cases_without_order"}
    assert bv["FOOD"]["orders"] >= 20 and bv["MARKET"]["orders"] >= 40 and bv["FOOD"]["checkout_orders"] == 0
    before = bv["FOOD"]["checkout_orders"]
    r = await api.post(BUDI, "/api/shop/checkout", json={
        "vertical": "FOOD", "payment_method": "EWALLET", "client_request_id": uuid.uuid4().hex,
        "groups": [{"merchant_id": "MER-25", "items": [{"product_id": "PRD-22507", "quantity": 1}]}]})
    assert r.status_code == 200
    after = (await api.get(SUP, "/api/ops/metrics", params={"hours": 1})).json()["by_vertical"]
    assert after["FOOD"]["checkout_orders"] == before + 1
    assert (await api.get(SUP, "/api/ops/metrics", params={"hours": 0})).status_code == 422


async def test_audit_log_filters_and_access(api):
    await api.post(BUDI, "/api/shop/orders/ORD-10007/pay")
    entries = (await api.get(ADMIN, "/api/ops/audit", params={"action": "order.", "order_id": "ORD-10007"})).json()[
        "entries"]
    assert [e["action"] for e in entries] == ["order.paid"] and entries[0]["actor_type"] == "customer"
    customers = (await api.get(ADMIN, "/api/ops/audit", params={"actor_type": "customer", "limit": 5})).json()
    assert all(e["actor_type"] == "customer" for e in customers["entries"])
    assert (await api.get(BUDI, "/api/ops/audit")).status_code == 403
    assert (await api.get(KM, "/api/ops/metrics")).status_code == 403


async def test_tool_catalogue_and_system_info(api):
    tools = {t["name"]: t for t in (await api.get(AGENT, "/api/ops/tools")).json()["tools"]}
    refund = tools["create_refund_request"]
    assert refund["permission"] == "refund:create" and refund["risk_level"] == "financial" and refund["audited"]
    assert "NOT_AS_DESCRIBED" in str(refund["input_schema"])
    assert {"check_refund_eligibility", "cancel_order", "check_voucher", "approve_refund"} <= tools.keys()
    system = (await api.get(VIEWER, "/api/ops/system")).json()
    assert system["env"] == "test" and system["llm"]["provider"] == "local" and system["ocr"] == "none"
    assert (await api.get(BUDI, "/api/ops/system")).status_code == 403
