"""Human-agent side (CRM): queue views, refinement filters with facets and totals, takeover rules, agent tools with
limits, supervisor approvals (four eyes), AI assist, PII masking, order and customer panels for both verticals, RBAC."""

from __future__ import annotations

import uuid

import pytest

from app.models import AuditLog, Case, Conversation, Refund
from app.seed import data as D
from app.seed import sample_data as S

from .conftest import (
    AGENT,
    AGENT2,
    ANDI,
    BUDI,
    KM,
    SITI,
    SUP,
    VIEWER,
    buttons,
    case_of,
    db_rows,
    err,
    reply_of,
)


async def escalated(api, who=BUDI, text="Saya mau bicara dengan orang.") -> str:
    cid = await api.cid(who)
    await api.say(who, cid, text)
    return cid


async def disputed(api, order_id="ORD-30001", text="Paket {} tidak pernah sampai padahal statusnya sudah tiba.") -> str:
    """Andi's not-received claim despite a delivery photo: confirmed, then routed to fraud review."""
    cid = await api.cid(ANDI)
    r = reply_of(await api.say(ANDI, cid, text.format(order_id)))
    res = await api.press(ANDI, cid, buttons(r, "confirm")[0])
    assert res["conversation"]["status"] == "WAITING_FOR_AGENT"
    return cid


async def queue(api, who=AGENT, **params) -> dict:
    r = await api.get(who, "/api/crm/queue", params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def act(api, who, cid, tool, **args) -> dict:
    return (await api.post(who, f"/api/crm/conversations/{cid}/actions", json={"tool": tool, "args": args})).json()


# ------------------------------------------------------------------------------------------------
# Queue
# ------------------------------------------------------------------------------------------------
async def test_seeded_queue_totals_and_facets(api):
    q = await queue(api)
    assert {"items", "counts", "filter", "total", "facets", "applied", "truncated"} <= q.keys()
    assert q["applied"]["days"] == 14 and q["total"] == len(q["items"])
    assert set(q["facets"]) == {"queue", "priority", "sla", "assignee", "case_status", "intent", "vertical"}
    # every seeded case active in the last 14 days is listed, with its queue, priority and status
    recent = [c for c in [*D.PRIOR_CASES, *S.CASES] if c["minutes_ago"] < 14 * 24 * 60]
    by_ref = {i["case"]["reference"]: i for i in q["items"] if i["case"]}
    assert q["total"] == len(recent) and {c["reference"] for c in recent} == set(by_ref)
    for c in recent:
        item = by_ref[c["reference"]]
        assert (item["case"]["queue"], item["case"]["status"]) == (c["queue"], c["status"]), c["reference"]
    assert sum(q["facets"]["queue"].values()) == q["total"]
    assert q["counts"]["sla_breached"] >= 1 and by_ref["CS-SMP001"]["case"]["sla_state"] == "breached"
    active = [i for i in q["items"] if i["case"] and i["case"]["status"] in ("OPEN", "ASSIGNED", "PENDING_CUSTOMER")]
    assert q["items"][:len(active)] == active  # active cases first
    assert all("vertical" in i and "csat_score" in i for i in q["items"])
    wide = await queue(api, days=30)
    assert "CS-SIT001" in {i["case"]["reference"] for i in wide["items"] if i["case"]}


async def test_queue_refinements_are_anded_and_facets_ignore_them(api):
    await disputed(api, "ORD-31001", "Pesanan makanan {} tidak pernah sampai padahal statusnya sudah tiba.")
    await escalated(api, BUDI, "Pesanan makanan ORD-11001 belum datang juga, drivernya ke mana?")
    base = await queue(api)
    facets = base["facets"]
    for name, n in facets["queue"].items():
        d = await queue(api, queue=name)
        assert d["total"] == n and all(i["case"]["queue"] == name for i in d["items"]) and d["facets"] == facets
    both = await queue(api, queue="fraud_review,refund")
    assert both["total"] == facets["queue"].get("fraud_review", 0) + facets["queue"].get("refund", 0)
    hi = await queue(api, priority="urgent,high")
    assert all(i["priority"] in ("urgent", "high") for i in hi["items"])
    assert hi["total"] == facets["priority"].get("urgent", 0) + facets["priority"].get("high", 0)
    for state in ("breached", "due_soon", "on_track", "none"):
        d = await queue(api, sla=state)
        assert d["total"] == facets["sla"].get(state, 0)
        assert all((i["case"] or {}).get("sla_state", "none") == state for i in d["items"])
    none = await queue(api, case_status="NONE")
    assert all(i["case"] is None for i in none["items"]) and none["total"] == facets["case_status"].get("NONE", 0)
    closed = await queue(api, case_status="resolved,closed", days=30)
    assert all(i["case"]["status"] in ("RESOLVED", "CLOSED") for i in closed["items"]) and closed["total"] >= 2
    food = await queue(api, vertical="FOOD")
    assert food["total"] == facets["vertical"].get("FOOD", 0) >= 1 and all(i["vertical"] == "FOOD"
                                                                             for i in food["items"])
    mixed = await queue(api, vertical="FOOD,MARKET")
    assert mixed["total"] == facets["vertical"].get("FOOD", 0) + facets["vertical"].get("MARKET", 0)
    combo = await queue(api, filter="escalated", queue="fraud_review", vertical="FOOD")
    assert combo["total"] == 1 and combo["items"][0]["customer"]["name"].startswith("Andi")
    esc = await queue(api, filter="escalated")
    assert (await queue(api, filter="escalated", priority="low"))["facets"] == esc["facets"]
    unassigned = await queue(api, assignee="unassigned")
    assert all(i["case"] and i["case"]["assigned_agent_id"] is None for i in unassigned["items"])
    mine = await queue(api, assignee="me")
    assert any(i["case"] and i["case"]["reference"] == "CS-SMP001" for i in mine["items"])
    intent = next(iter(facets["intent"]))
    assert (await queue(api, intent=intent))["total"] == facets["intent"][intent]
    assert (await queue(api, days=1))["total"] <= base["total"] <= (await queue(api, days=90))["total"]


async def test_queue_search(api):
    for text in ("SMP001", "CS-SMP001", "cs smp001", "ORD-50013", "dewi"):
        d = await queue(api, q=text)
        assert any(i["case"] and i["case"]["reference"] == "CS-SMP001" for i in d["items"]), text
    assert (await queue(api, q="100%_"))["total"] == 0  # LIKE wildcards are literal
    legacy = await queue(api, filter="bogus")
    assert legacy["filter"] == "all"


@pytest.mark.parametrize("params,param", [
    ({"queue": "vip"}, "queue"), ({"priority": "critical"}, "priority"), ({"sla": "late"}, "sla"),
    ({"assignee": "bob"}, "assignee"), ({"case_status": "DONE"}, "case_status"), ({"intent": "FOO"}, "intent"),
    ({"vertical": "SPACE"}, "vertical"), ({"days": "0"}, "days"), ({"days": "91"}, "days"), ({"days": "abc"}, "days"),
])
async def test_queue_rejects_unknown_filter_values(api, params, param):
    r = await api.get(AGENT, "/api/crm/queue", params=params)
    assert err(r) == (400, "invalid_filter") and r.json()["error"]["details"]["param"] == param


async def test_legacy_views(api):
    await disputed(api)
    for flt, predicate in [("fraud_review", lambda i: i["case"]["queue"] == "fraud_review"),
                           ("high_priority", lambda i: i["priority"] in ("high", "urgent")),
                           ("waiting", lambda i: i["status"] == "WAITING_FOR_AGENT")]:
        items = (await queue(api, filter=flt))["items"]
        assert items and all(predicate(i) for i in items), flt


# ------------------------------------------------------------------------------------------------
# Working a case
# ------------------------------------------------------------------------------------------------
async def test_takeover_rules(api):
    cid = await escalated(api)
    assert err(await api.post(AGENT, f"/api/crm/conversations/{cid}/messages", json={"content": "hi"}))[0] == 409
    r = await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    assert r.status_code == 200 and r.json()["conversation"]["status"] == "HUMAN_ACTIVE"
    assert (await api.post(AGENT2, f"/api/crm/conversations/{cid}/takeover")).status_code == 409
    assert (await api.post(SUP, f"/api/crm/conversations/{cid}/takeover")).status_code == 200
    await api.post(SUP, f"/api/crm/conversations/{cid}/messages", json={"content": "Halo, saya supervisor."})
    actions = {a.action for a in await db_rows(AuditLog, AuditLog.conversation_id == cid)}
    assert {"crm.takeover", "crm.message_sent"} <= actions
    r = await api.post(SUP, f"/api/crm/conversations/{cid}/return-to-ai")
    assert r.status_code == 200 and r.json()["conversation"]["status"] == "AI_ACTIVE"
    assert (await case_of(cid)).status in ("RESOLVED", "CLOSED")


async def test_fraud_review_is_human_only_and_risk_is_supervisor_only(api):
    cid = await disputed(api)
    case = await case_of(cid)
    assert case.queue == "fraud_review" and case.allow_return_to_ai is False and case.risk_context["level"] == "high"
    agent_view = (await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()
    sup_view = (await api.get(SUP, f"/api/crm/conversations/{cid}")).json()
    assert "risk_context" not in agent_view["case"] and sup_view["case"]["risk_context"]["level"] == "high"
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    assert err(await api.post(AGENT, f"/api/crm/conversations/{cid}/return-to-ai")) == (409, "workflow_forbids")
    denied = await act(api, AGENT, cid, "create_refund_request", order_id="ORD-30001", reason_code="NOT_RECEIVED",
                       idempotency_key=uuid.uuid4().hex)
    assert denied["status"] == "denied" and not await db_rows(Refund, Refund.order_id == "ORD-30001")
    ok = await act(api, SUP, cid, "create_refund_request", order_id="ORD-30001", reason_code="NOT_RECEIVED",
                   idempotency_key=uuid.uuid4().hex)
    assert ok["ok"] and (await db_rows(Refund, Refund.order_id == "ORD-30001"))[0].amount == 148_000


async def test_agent_refund_within_limit_is_idempotent(api):
    cid = await escalated(api, BUDI, "Pesanan ORD-10003 belum datang, mau bicara dengan orang")
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    args = {"order_id": "ORD-10003", "reason_code": "NOT_RECEIVED", "idempotency_key": uuid.uuid4().hex}
    first = await act(api, AGENT, cid, "create_refund_request", **args)
    assert first["ok"] and first["data"]["status"] == "completed"
    again = await act(api, AGENT, cid, "create_refund_request", **args)  # double click
    assert again["ok"] and len(await db_rows(Refund, Refund.order_id == "ORD-10003")) == 1
    refund = (await db_rows(Refund, Refund.order_id == "ORD-10003"))[0]
    assert refund.requested_by_type == "agent" and refund.amount == 112_000


async def test_agent_cannot_exceed_the_policy_amount(api):
    cid = await escalated(api)
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    r = await act(api, AGENT, cid, "create_refund_request", order_id="ORD-10002", reason_code="MISSING_ITEM",
                  items=[{"name": "Kaus Kaki Sport isi 3", "quantity": 1}], amount=90_000, idempotency_key="k2")
    assert r["status"] == "rejected" and "policy maximum" in r["error"]
    ok = await act(api, AGENT, cid, "create_refund_request", order_id="ORD-10002", reason_code="MISSING_ITEM",
                   items=[{"name": "Kaus Kaki Sport isi 3", "quantity": 1}], idempotency_key="k3")
    assert ok["ok"] and (await db_rows(Refund, Refund.order_id == "ORD-10002"))[0].amount == 35_000


async def test_refunds_above_the_agent_limit_need_a_supervisor_four_eyes(api):
    cid = await escalated(api, SITI, "Layar laptop di pesanan ORD-20002 retak waktu paket dibuka.")
    case = await case_of(cid)
    assert (case.queue, case.priority) == ("refund", "high")
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    r = await act(api, AGENT, cid, "create_refund_request", order_id="ORD-20002", reason_code="DAMAGED_ITEM",
                  items=[{"name": "Laptop Sora Book 14", "quantity": 1}], idempotency_key="k1")
    assert r["ok"] and r["data"]["status"] == "pending_approval"
    refund_id = r["data"]["refund_id"]
    pending = (await api.get(SUP, "/api/crm/refunds/pending")).json()["refunds"]
    row = next(p for p in pending if p["refund_id"] == refund_id)
    assert row["amount"] == 8_999_000 and row["customer_name"] and row["items"] and row["case_reference"]
    assert (await act(api, AGENT, cid, "approve_refund", refund_id=refund_id))["status"] == "denied"
    ok = await act(api, SUP, cid, "approve_refund", refund_id=refund_id)
    assert ok["ok"] and ok["data"]["status"] == "completed"
    refund = (await db_rows(Refund, Refund.id == refund_id))[0]
    assert refund.status == "COMPLETED" and refund.approved_by is not None


async def test_seeded_pending_refund_is_approved_by_a_supervisor(api):
    refund = (await db_rows(Refund, Refund.order_id == "ORD-50013"))[0]
    cid = (await db_rows(Case, Case.reference == "CS-SMP001"))[0].conversation_id
    assert refund.status == "PENDING_APPROVAL" and refund.amount == 867_000 and refund.conversation_id == cid
    assert (await act(api, AGENT, cid, "approve_refund", refund_id=refund.id))["status"] == "denied"
    assert (await act(api, SUP, cid, "approve_refund", refund_id=refund.id))["ok"]
    assert (await db_rows(Refund, Refund.id == refund.id))[0].status == "COMPLETED"


async def test_ai_assist_suggests_without_sending_and_uses_internal_sources(api):
    cid = (await db_rows(Case, Case.reference == "CS-SMP001"))[0].conversation_id
    before = len((await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()["messages"])
    a = (await api.post(AGENT, f"/api/crm/conversations/{cid}/assist")).json()
    assert a["suggested_reply"] and a["next_action"] and a["summary"]["issue"]
    titles = {k["title"] for k in a["knowledge"]}
    assert titles & {"Panduan Kerja Agen Customer Service", "SOP Sengketa Pengiriman dan Pengembalian"}
    assert len((await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()["messages"]) == before


async def test_request_info_and_resolution_codes(api):
    cid = await escalated(api)
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    case_id = (await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()["case"]["id"]
    r = await api.post(AGENT, f"/api/crm/cases/{case_id}/escalate", json={"note": "Butuh supervisor", "queue": "vip"})
    assert r.status_code == 400
    r = await api.post(AGENT, f"/api/crm/cases/{case_id}/escalate", json={"note": "Butuh tim refund",
                                                                         "queue": "refund"})
    assert r.status_code == 200
    r = await api.post(AGENT, f"/api/crm/cases/{case_id}/resolve", json={"resolution_code": "RESOLVED_INFO_PROVIDED",
                                                                        "note": "Selesai"})
    assert r.status_code == 200 and (await db_rows(Conversation, Conversation.id == cid))[0].status == "RESOLVED"
    assert {"case.resolved"} <= {a.action for a in await db_rows(AuditLog, AuditLog.conversation_id == cid)}


# ------------------------------------------------------------------------------------------------
# Panels
# ------------------------------------------------------------------------------------------------
async def test_customer_panel_masks_pii_for_agents_and_splits_by_vertical(api):
    agent = (await api.get(AGENT, "/api/crm/customers/CUS-1001")).json()
    sup = (await api.get(SUP, "/api/crm/customers/CUS-1001")).json()
    assert "***" in agent["customer"]["email"] and agent["customer"]["pii_masked"]
    assert sup["customer"]["email"] == "budi@example.com" and sup["customer"]["name"] == "Budi Santoso"
    assert "risk" not in agent and "risk" in sup
    assert agent["stats"]["order_count"] == 21
    by_vertical = agent["stats"]["by_vertical"]
    assert by_vertical["MARKET"]["order_count"] == 13 and by_vertical["FOOD"]["order_count"] == 8
    rows = agent["recent_orders"]
    assert all("vertical" in o and "merchant_badge" in o for o in rows)
    meal = next(o for o in rows if o["order_id"] == "ORD-11001")
    assert meal["driver"]["name"] == "Joko Susilo" and "*" in (meal["driver"]["phone"] or "*")
    assert meal["courier"] is None and meal["cuisine"]


async def test_order_detail_for_both_verticals(api):
    o = (await api.get(AGENT, "/api/crm/orders/ORD-10001")).json()
    assert o["vertical"] == "MARKET" and o["tracking_number"] == "KLT2610064471"
    assert o["courier"]["code"] == "KLT" and o["courier"]["kind"] == "LOGISTICS" and "****" in o["courier"]["phone"]
    assert o["merchant"]["badge"] == "STAR" and o["policy"]["refund"] == "refund-policy v3.1" and o["driver"] is None
    assert [e["event"] for e in o["timeline"]][:2] == ["ORDER_CREATED", "PAYMENT_CONFIRMED"]
    assert "****" not in ((await api.get(SUP, "/api/crm/orders/ORD-10001")).json()["courier"]["phone"] or "")
    socks = next(i for i in (await api.get(AGENT, "/api/crm/orders/ORD-10009")).json()["items"])
    assert {"variant", "sku", "category", "claimed_quantity", "product_id"} <= socks.keys()
    food = (await api.get(AGENT, "/api/crm/orders/ORD-11001")).json()
    assert food["vertical"] == "FOOD" and food["driver"]["name"] == "Joko Susilo"
    assert food["driver"]["vehicle"] == "Honda Beat" and "*" in food["driver"]["phone"]
    assert food["merchant"]["prep_minutes"] == 15 and food["merchant"]["distance_km"] == 2.8
    assert food["policy"]["refund"] == "food-refund-policy v2.0"
    assert food["policy"]["cancellation"] == "food-cancellation-policy v1.0"
    assert isinstance(food["eta_minutes_remaining"], int)


async def test_rbac(api):
    cid = await escalated(api)
    assert (await api.post(VIEWER, f"/api/crm/conversations/{cid}/takeover")).status_code == 403
    assert (await api.get(KM, "/api/crm/queue")).status_code == 403
    assert (await api.get(BUDI, "/api/crm/queue")).status_code == 403
    assert (await api.get(VIEWER, "/api/crm/queue")).status_code == 200
    assert (await api.get(BUDI, "/api/crm/orders/ORD-10001")).status_code == 403
