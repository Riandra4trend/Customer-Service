"""Talking to a human: handoff with case reference and queue position, the waiting acknowledgement (at most one per
10 minutes), messages while waiting go to the human, "return to AI" (and when it is forbidden), CSAT after
resolution, and which conversation a customer lands in (seeded CRM threads never hijack a login, empty
conversations are reused and hidden)."""

from __future__ import annotations

from app.models import AuditLog, Case, Conversation, Message

from .conftest import (
    AGENT,
    BUDI,
    DEWI,
    HENDRA,
    KEVIN,
    MAYA,
    PUTRI,
    SITI,
    SUP,
    case_of,
    db_rows,
    err,
    reply_of,
)


async def waiting(api, who=MAYA, text="I want to talk to a human agent please") -> str:
    cid = await api.cid(who)
    res = await api.say(who, cid, text)
    assert res["conversation"]["status"] == "WAITING_FOR_AGENT", res
    return cid


async def test_handoff_creates_a_case_with_queue_position_and_cs_hours(api):
    cid = await api.cid(BUDI)
    res = await api.say(BUDI, cid, "Saya mau bicara dengan CS manusia.")
    r = reply_of(res)
    case = await case_of(cid)
    conv = res["conversation"]
    assert conv["status"] == "WAITING_FOR_AGENT" and conv["case_reference"] == case.reference
    assert case.reference in r["content"] and "06.00" in r["content"]  # case number + CS hours in one message
    assert isinstance(conv["queue_position"], int) and conv["queue_position"] >= 1
    assert isinstance(conv["eta_minutes"], int) and conv["cs_hours"]
    assert case.queue == "general" and case.status == "OPEN" and case.sla_due_at is not None
    summary = case.ai_summary
    assert {"issue", "customer_claim", "verified_facts", "relevant_policy", "actions_taken", "escalation_reason",
            "recommended_next_step"} <= summary.keys()
    hist = (await api.get(BUDI, "/api/chat/history", params={"conversation_id": cid})).json()["events"]
    handoff = [e for e in hist if e["type"] == "handoff"]
    assert handoff and "queue" not in handoff[-1]  # the internal queue name never reaches the customer
    staff = (await api.get(AGENT, f"/api/crm/conversations/{cid}/events")).json()["events"]
    assert any(e["type"] == "handoff" and e.get("queue") == "general" for e in staff)
    q = (await api.get(AGENT, "/api/crm/queue", params={"filter": "waiting"})).json()
    assert any(i["conversation_id"] == cid for i in q["items"])


async def test_messages_while_waiting_reach_the_human_with_one_acknowledgement(api):
    cid = await waiting(api)
    first = await api.say(MAYA, cid, "hello? anyone there?")
    second = await api.say(MAYA, cid, "still waiting")
    assert first["processing"] is False and first["message"]["state"] == "DELIVERED" and "replies" not in first
    assert second["processing"] is False
    msgs = (await api.get(MAYA, f"/api/chat/session/{cid}")).json()["messages"]
    acks = [m for m in msgs if m["role"] == "system" and m["cards"] and m["cards"][0].get("kind") == "queue"]
    assert len(acks) == 1  # at most one per 10 minutes
    ack = acks[0]
    assert "queue" in ack["content"] and "06.00-24.00 WIB" in ack["content"]  # English conversation
    assert ack["cards"][0]["queue_position"] >= 1 and ack["cards"][0]["case_reference"]
    events = (await api.get(MAYA, "/api/chat/history", params={"conversation_id": cid})).json()["events"]
    assert sum(e["type"] == "queue.updated" for e in events) == 1
    assert not [m for m in msgs if m["role"] == "ai" and m["seq"] > first["message"]["seq"]]  # the AI stays quiet


async def test_return_to_ai_closes_the_case_and_the_ai_answers_again(api):
    cid = await waiting(api)
    r = await api.post(MAYA, "/api/chat/return-to-ai", json={"conversation_id": cid})
    conv = r.json()["conversation"]
    assert r.status_code == 200 and conv["status"] == "AI_ACTIVE"
    assert conv["queue_position"] is None and conv["case_reference"] is None
    case = await case_of(cid)
    assert case.status == "CLOSED" and case.resolution_code == "CUSTOMER_RETURNED_TO_AI"
    msgs = (await api.get(MAYA, f"/api/chat/session/{cid}")).json()["messages"]
    assert msgs[-1]["role"] == "system"
    assert err(await api.post(MAYA, "/api/chat/return-to-ai", json={"conversation_id": cid})) == (409, "not_waiting")
    assert await db_rows(AuditLog, AuditLog.action == "chat.return_to_ai", AuditLog.conversation_id == cid)
    answer = reply_of(await api.say(MAYA, cid, "How long does a refund take?"))
    assert answer["citations"]
    staff = (await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()
    assert staff["case"]["resolution_code"] == "CUSTOMER_RETURNED_TO_AI"


async def test_return_to_ai_is_refused_for_human_only_queues_and_other_customers(api):
    hist = (await api.get(HENDRA, "/api/chat/conversations")).json()["conversations"]
    fraud = next(c for c in hist if c.get("case") and c["case"]["reference"] == "CS-SMP002")
    assert fraud["queue_position"] is not None and fraud["case"]["claim_status"] == "IN_REVIEW"
    r = await api.post(HENDRA, "/api/chat/return-to-ai", json={"conversation_id": fraud["id"]})
    assert err(r) == (409, "workflow_forbids")
    assert err(await api.post(BUDI, "/api/chat/return-to-ai", json={"conversation_id": fraud["id"]}))[0] == 404
    cid = await waiting(api, BUDI, "Akun saya di-hack, ada login asing")  # account_security: human only
    assert err(await api.post(BUDI, "/api/chat/return-to-ai", json={"conversation_id": cid})) == (409,
                                                                                                    "workflow_forbids")


async def test_agent_takeover_reply_resolve_and_csat(api):
    cid = await waiting(api, BUDI, "Saya mau bicara dengan orang.")
    assert (await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")).status_code == 200
    assert (await api.post(AGENT, f"/api/crm/conversations/{cid}/messages",
                           json={"content": "Halo Budi, saya Dimas."})).status_code == 200
    snap = (await api.get(BUDI, f"/api/chat/session/{cid}")).json()
    assert snap["conversation"]["status"] == "HUMAN_ACTIVE" and snap["messages"][-1]["role"] == "agent"
    early = await api.post(BUDI, "/api/chat/csat", json={"conversation_id": cid, "score": 5})
    assert err(early) == (409, "not_resolved")
    case_id = (await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()["case"]["id"]
    r = await api.post(AGENT, f"/api/crm/cases/{case_id}/resolve",
                       json={"resolution_code": "RESOLVED_INFO_PROVIDED", "note": "Answered"})
    assert r.status_code == 200 and r.json()["case"]["status"] == "RESOLVED"
    r = await api.post(BUDI, "/api/chat/csat", json={"conversation_id": cid, "score": 4, "comment": "Cepat"})
    assert r.status_code == 200 and r.json()["csat"]["score"] == 4 and r.json()["conversation"]["csat"]["score"] == 4
    r = await api.post(BUDI, "/api/chat/csat", json={"conversation_id": cid, "score": 5})  # rating again overwrites
    assert r.json()["csat"] == {"score": 5, "comment": None, "at": r.json()["csat"]["at"]}
    staff = (await api.get(AGENT, f"/api/crm/conversations/{cid}")).json()
    assert staff["conversation"]["csat"]["score"] == 5
    assert (await db_rows(Conversation, Conversation.id == cid))[0].csat_score == 5
    for score in (0, 6):
        assert (await api.post(BUDI, "/api/chat/csat", json={"conversation_id": cid, "score": score})).status_code \
            == 422
    assert err(await api.post(SITI, "/api/chat/csat", json={"conversation_id": cid, "score": 1}))[0] == 404
    assert len(await db_rows(AuditLog, AuditLog.action == "chat.csat_submitted")) == 2
    reopened = await api.say(BUDI, cid, "Satu lagi, berapa lama proses refund?")  # replying reopens to the AI
    assert reopened["conversation"]["status"] == "AI_ACTIVE" and reopened["conversation"]["csat"]["score"] == 5


async def test_csat_is_rate_limited(api):
    hist = (await api.get(SITI, "/api/chat/conversations")).json()["conversations"]
    resolved = next(c for c in hist if c.get("case") and c["case"]["reference"] == "CS-SIT001")
    assert resolved["csat"]["score"] == 3  # seeded rating
    codes = [(await api.post(SITI, "/api/chat/csat", json={"conversation_id": resolved["id"], "score": 5})).status_code
             for _ in range(12)]
    assert 200 in codes and codes[-1] == 429


async def test_seeded_crm_threads_never_hijack_a_login(api):
    for who, ref in ((SITI, "CS-SIT002"), (DEWI, "CS-SMP001"), (HENDRA, "CS-SMP002"), (KEVIN, "CS-SMP004")):
        hist = (await api.get(who, "/api/chat/conversations")).json()["conversations"]
        seeded = [c for c in hist if c.get("case") and c["case"]["reference"] == ref]
        s = await api.session(who, new=False)
        assert seeded and s["conversation"]["status"] == "AI_ACTIVE" and s["conversation"]["id"] != seeded[0]["id"]
        again = await api.session(who, new=False)
        assert again["conversation"]["id"] == s["conversation"]["id"]  # the fresh AI conversation is reused


async def test_fresh_waiting_conversation_is_resumed_on_login(api):
    cid = await waiting(api)
    assert (await api.session(MAYA, new=False))["conversation"]["id"] == cid


async def test_empty_conversations_are_reused_and_hidden_from_history(api):
    a = await api.session(PUTRI, new=True)
    b = await api.session(PUTRI, new=True)
    assert a["conversation"]["id"] == b["conversation"]["id"]
    hist = (await api.get(PUTRI, "/api/chat/conversations")).json()["conversations"]
    assert all(c["id"] != a["conversation"]["id"] for c in hist)
    await api.say(PUTRI, a["conversation"]["id"], "Halo, jam berapa CS buka?")
    c = await api.session(PUTRI, new=True)
    assert c["conversation"]["id"] != a["conversation"]["id"]
    hist = (await api.get(PUTRI, "/api/chat/conversations")).json()["conversations"]
    ids = [h["id"] for h in hist]
    assert a["conversation"]["id"] in ids and c["conversation"]["id"] not in ids
    assert hist[0]["preview"]["content"]


async def test_request_info_and_customer_reply_reopen_the_case(api):
    cid = await waiting(api, BUDI, "Saya mau bicara dengan orang.")
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    await api.post(AGENT, f"/api/crm/conversations/{cid}/request-info", json={"content": "Boleh kirim foto?"})
    assert (await case_of(cid)).status == "PENDING_CUSTOMER"
    await api.say(BUDI, cid, "Ini fotonya", attachment_ids=[await api.photo(BUDI, cid)])
    assert (await case_of(cid)).status == "ASSIGNED"
    assert len(await db_rows(Case, Case.conversation_id == cid)) == 1
    staff = (await api.get(SUP, f"/api/crm/conversations/{cid}")).json()
    assert staff["conversation"]["status"] == "HUMAN_ACTIVE"
    assert staff["messages"][-1]["role"] == "customer" and staff["messages"][-1]["attachments"]
    ai_after = [m for m in await db_rows(Message, Message.conversation_id == cid, Message.role == "ai")
                if m.seq > staff["messages"][-1]["seq"]]
    assert not ai_after  # the AI stays paused while a human handles the case
