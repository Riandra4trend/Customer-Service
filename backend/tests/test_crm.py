"""Human-agent flows: takeover, shared conversation, agent tools with limits, approvals, resolution, assist."""

from __future__ import annotations

import uuid

from app.models import AuditLog, Case, Conversation, Refund

from .conftest import db_rows, reply_of

BUDI, ANDI, SITI = "budi@example.com", "andi@example.com", "siti@example.com"
AGENT, AGENT2, SUP, VIEWER, KM = ("agent@cs.local", "agent2@cs.local", "supervisor@cs.local", "viewer@cs.local",
                                  "km@cs.local")


async def _escalated(api, email=BUDI, text="Saya mau bicara dengan orang.") -> str:
    s = await api.session(email)
    await api.say(email, s["conversation"]["id"], text)
    return s["conversation"]["id"]


async def test_escalation_appears_in_queue_with_summary(api):
    cid = await _escalated(api)
    q = (await api.get(AGENT, "/api/crm/queue", params={"filter": "escalated"})).json()
    item = next(i for i in q["items"] if i["conversation_id"] == cid)
    assert item["status"] == "WAITING_FOR_AGENT" and item["case"]["queue"] == "general"
    assert item["case"]["sla_due_at"] and item["customer"]["name"] == "Budi Santoso"
    detail = (await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()
    summary = detail["case"]["ai_summary"]
    assert {"issue", "customer_claim", "verified_facts", "relevant_policy", "actions_taken", "escalation_reason",
            "recommended_next_step"} <= summary.keys()


async def test_takeover_reply_reaches_same_conversation_and_resolve(api):
    cid = await _escalated(api)
    r = await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    assert r.status_code == 200 and r.json()["conversation"]["status"] == "HUMAN_ACTIVE"
    r = await api.post(AGENT, f"/api/crm/conversations/{cid}/messages", json={"content": "Halo Budi, saya Dimas."})
    assert r.status_code == 200
    snap = (await api.get(BUDI, f"/api/chat/session/{cid}")).json()
    roles = [m["role"] for m in snap["messages"]]
    assert "agent" in roles and snap["conversation"]["status"] == "HUMAN_ACTIVE"
    assert any("bergabung" in m["content"] for m in snap["messages"] if m["role"] == "system")
    # customer replies go to the human, the AI stays paused
    res = await api.say(BUDI, cid, "Terima kasih mas")
    assert res["processing"] is False
    case_id = (await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()["case"]["id"]
    r = await api.post(AGENT, f"/api/crm/cases/{case_id}/resolve",
                       json={"resolution_code": "RESOLVED_INFO_PROVIDED", "note": "Answered"})
    assert r.status_code == 200 and r.json()["case"]["status"] == "RESOLVED"
    conv = (await db_rows(Conversation, Conversation.id == cid))[0]
    assert conv.status == "RESOLVED"
    actions = {a.action for a in await db_rows(AuditLog, AuditLog.conversation_id == cid)}
    assert {"crm.takeover", "crm.message_sent", "case.resolved"} <= actions


async def test_agent_must_take_over_before_replying(api):
    cid = await _escalated(api)
    r = await api.post(AGENT, f"/api/crm/conversations/{cid}/messages", json={"content": "hi"})
    assert r.status_code == 409


async def test_other_agent_cannot_hijack_but_supervisor_can(api):
    cid = await _escalated(api)
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    assert (await api.post(AGENT2, f"/api/crm/conversations/{cid}/takeover")).status_code == 409
    assert (await api.post(SUP, f"/api/crm/conversations/{cid}/takeover")).status_code == 200


async def test_return_to_ai_then_ai_answers_again(api):
    cid = await _escalated(api)
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    r = await api.post(AGENT, f"/api/crm/conversations/{cid}/return-to-ai")
    assert r.status_code == 200 and r.json()["conversation"]["status"] == "AI_ACTIVE"
    res = await api.say(BUDI, cid, "Berapa lama proses refund?")
    assert "1-3 hari kerja" in reply_of(res)["content"]


async def test_return_to_ai_forbidden_for_fraud_review(api):
    cid = await _escalated(api, ANDI, "Makanan saya ORD-30001 tidak pernah datang.")
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    r = await api.post(AGENT, f"/api/crm/conversations/{cid}/return-to-ai")
    assert r.status_code == 409 and r.json()["error"]["code"] == "workflow_forbids"


async def test_risk_context_visible_to_supervisor_only(api):
    cid = await _escalated(api, ANDI, "Makanan saya ORD-30001 tidak pernah datang.")
    agent_view = (await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()
    sup_view = (await api.get(SUP, f"/api/crm/conversations/{cid}")).json()
    assert "risk_context" not in agent_view["case"]
    assert sup_view["case"]["risk_context"]["level"] == "high"


async def test_agent_refund_within_limit_and_fraud_queue_block(api):
    cid = await _escalated(api, text="Pesanan ORD-10003 belum datang, mau bicara dengan orang")
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    body = {"tool": "create_refund_request", "args": {"order_id": "ORD-10003", "reason_code": "NOT_RECEIVED",
                                                       "idempotency_key": uuid.uuid4().hex}}
    r = (await api.post(AGENT, f"/api/crm/conversations/{cid}/actions", json=body)).json()
    assert r["ok"] and r["data"]["status"] == "completed"
    # double click with the same key → no second refund
    r2 = (await api.post(AGENT, f"/api/crm/conversations/{cid}/actions", json=body)).json()
    assert r2["ok"]
    assert len(await db_rows(Refund, Refund.order_id == "ORD-10003")) == 1
    fraud_cid = await _escalated(api, ANDI, "Makanan saya ORD-30001 tidak pernah datang.")
    await api.post(AGENT, f"/api/crm/conversations/{fraud_cid}/takeover")
    r3 = (await api.post(AGENT, f"/api/crm/conversations/{fraud_cid}/actions", json={
        "tool": "create_refund_request", "args": {"order_id": "ORD-30001", "reason_code": "NOT_RECEIVED",
                                                  "idempotency_key": uuid.uuid4().hex}})).json()
    assert r3["status"] == "denied"


async def test_large_refund_needs_supervisor_approval_four_eyes(api):
    cid = await _escalated(api, SITI, "Pesanan ORD-20002 air mineral nya kurang")
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    r = (await api.post(AGENT, f"/api/crm/conversations/{cid}/actions", json={
        "tool": "create_refund_request", "args": {"order_id": "ORD-20002", "reason_code": "MISSING_ITEM",
                                                  "item_names": ["Paket Nasi Box Premium"],
                                                  "amount": 380000, "idempotency_key": "k1"}})).json()
    assert r["ok"] and r["data"]["status"] == "pending_approval"
    refund_id = r["data"]["refund_id"]
    pending = (await api.get(SUP, "/api/crm/refunds/pending")).json()["refunds"]
    assert any(p["refund_id"] == refund_id for p in pending)
    # the requesting agent cannot approve (no permission); supervisor can
    denied = (await api.post(AGENT, f"/api/crm/conversations/{cid}/actions",
                             json={"tool": "approve_refund", "args": {"refund_id": refund_id}})).json()
    assert denied["status"] == "denied"
    ok = (await api.post(SUP, f"/api/crm/conversations/{cid}/actions",
                         json={"tool": "approve_refund", "args": {"refund_id": refund_id}})).json()
    assert ok["ok"] and ok["data"]["status"] == "completed"
    refund = (await db_rows(Refund, Refund.id == refund_id))[0]
    assert refund.status == "COMPLETED" and refund.approved_by is not None


async def test_agent_cannot_exceed_policy_without_override(api):
    cid = await _escalated(api)
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    r = (await api.post(AGENT, f"/api/crm/conversations/{cid}/actions", json={
        "tool": "create_refund_request", "args": {"order_id": "ORD-10002", "reason_code": "WRONG_ITEM",
                                                  "item_names": ["Nasi Putih"], "amount": 40000,
                                                  "idempotency_key": "k2"}})).json()
    assert r["status"] == "rejected" and "policy maximum" in r["error"]


async def test_request_info_sets_pending_customer_and_reply_reopens(api):
    cid = await _escalated(api)
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    await api.post(AGENT, f"/api/crm/conversations/{cid}/request-info", json={"content": "Boleh kirim foto?"})
    case = (await db_rows(Case, Case.conversation_id == cid))[0]
    assert case.status == "PENDING_CUSTOMER"
    await api.say(BUDI, cid, "Ini fotonya")
    case = (await db_rows(Case, Case.conversation_id == cid))[0]
    assert case.status == "ASSIGNED"


async def test_ai_assist_suggests_without_sending(api):
    cid = await _escalated(api, ANDI, "Makanan saya ORD-30001 tidak pernah datang.")
    before = len((await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()["messages"])
    a = (await api.post(AGENT, f"/api/crm/conversations/{cid}/assist")).json()
    assert a["suggested_reply"] and a["next_action"] and a["summary"]["issue"]
    assert any(k["title"].startswith("SOP") for k in a["knowledge"])  # internal SOP visible to staff
    after = len((await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()["messages"])
    assert before == after  # nothing was sent to the customer


async def test_customer_profile_pii_masked_for_agents(api):
    agent = (await api.get(AGENT, "/api/crm/customers/CUS-1001")).json()
    sup = (await api.get(SUP, "/api/crm/customers/CUS-1001")).json()
    assert "***" in agent["customer"]["email"] and agent["customer"]["pii_masked"]
    assert sup["customer"]["email"] == "budi@example.com"
    assert "risk" not in agent and "risk" in sup
    assert agent["recent_orders"] and agent["stats"]["order_count"] == 6


async def test_order_context_with_timeline(api):
    o = (await api.get(AGENT, "/api/crm/orders/ORD-10001")).json()
    assert [e["event"] for e in o["timeline"]][:3] == ["CREATED", "PAYMENT_CONFIRMED", "MERCHANT_ACCEPTED"]
    assert o["courier"]["name"] == "Joko Susilo" and "****" in o["courier"]["phone"]


async def test_rbac_viewer_and_knowledge_manager_cannot_act(api):
    cid = await _escalated(api)
    assert (await api.post(VIEWER, f"/api/crm/conversations/{cid}/takeover")).status_code == 403
    assert (await api.get(KM, "/api/crm/queue")).status_code == 403
    assert (await api.get(BUDI, "/api/crm/queue")).status_code == 403
    assert (await api.get(VIEWER, "/api/crm/queue")).status_code == 200


async def test_queue_filters(api):
    await _escalated(api, ANDI, "Makanan saya ORD-30001 tidak pernah datang.")
    for flt, predicate in [("fraud_review", lambda i: i["case"]["queue"] == "fraud_review"),
                           ("high_priority", lambda i: i["priority"] in ("high", "urgent"))]:
        items = (await api.get(AGENT, "/api/crm/queue", params={"filter": flt})).json()["items"]
        assert items and all(predicate(i) for i in items)
