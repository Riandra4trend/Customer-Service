"""Reliability: WebSocket reconnect/replay, duplicates, idempotent refunds, Gemini/tool/vector failures."""

from __future__ import annotations

import asyncio
import json
import os
import socket
import uuid

import pytest
import websockets

from app.domain.commerce import payment_provider
from app.llm.base import LLMTimeout, LLMUnavailable
from app.llm.gemini import CircuitBreaker
from app.models import AgentRun, Case, ConversationEvent, Message, Refund

from .conftest import db_rows, decisions, reply_of

BUDI, SITI, AGENT = "budi@example.com", "siti@example.com", "agent@cs.local"


@pytest.fixture
async def live(db_file):
    import uvicorn

    from app.main import app

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="off"))
    task = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.02)
    yield f"ws://127.0.0.1:{port}"
    server.should_exit = True
    await task


async def _recv_until(ws, predicate, timeout=20.0) -> list[dict]:
    events = []
    async with asyncio.timeout(timeout):
        while True:
            ev = json.loads(await ws.recv())
            events.append(ev)
            if predicate(ev):
                return events


async def _customer_socket(live, token):
    ws = await websockets.connect(f"{live}/ws/customer-service")
    await ws.send(json.dumps({"type": "auth", "token": token}))
    assert json.loads(await ws.recv())["type"] == "auth.ok"
    return ws


async def test_websocket_streaming_reconnect_replay_and_duplicate(api, live):
    token = await api.login(BUDI)
    ws = await _customer_socket(live, token)
    await ws.send(json.dumps({"type": "conversation.join"}))
    joined = (await _recv_until(ws, lambda e: e["type"] == "conversation.joined"))[-1]
    cid = joined["conversation"]["id"]

    await ws.send(json.dumps({"type": "message.send", "conversation_id": cid, "client_message_id": "m-1",
                              "content": "Berapa lama proses refund?"}))
    events = await _recv_until(ws, lambda e: e["type"] == "message.completed")
    types = [e["type"] for e in events]
    assert "message.ack" in types and "message.delta" in types and "retrieval" in types
    ack = next(e for e in events if e["type"] == "message.ack")
    assert ack["duplicate"] is False
    seqs = [e["seq"] for e in events if "seq" in e and e["type"] != "message.ack"]
    assert seqs == sorted(seqs) and len(seqs) == len(set(seqs))  # ordered, no duplicates
    completed = events[-1]["message"]
    assert "1-3 hari kerja" in completed["content"] and completed["citations"]
    streamed = "".join(e["delta"] for e in events if e["type"] == "message.delta")
    assert streamed.strip() and streamed.strip()[:20] == completed["content"][:20]

    # connection loss, then resume from the customer message's seq: the reply is replayed from the DB
    await ws.close()
    ws = await _customer_socket(live, token)
    await ws.send(json.dumps({"type": "conversation.join", "conversation_id": cid, "last_seq": ack["seq"]}))
    replay = await _recv_until(ws, lambda e: e["type"] == "message.completed")
    assert replay[0]["type"] == "conversation.joined" and replay[0]["resumed"] is True
    assert all(e.get("seq", ack["seq"] + 1) > ack["seq"] for e in replay[1:])

    # resending the same message after reconnect is acknowledged, not re-processed
    await ws.send(json.dumps({"type": "message.send", "conversation_id": cid, "client_message_id": "m-1",
                              "content": "Berapa lama proses refund?"}))
    dup = (await _recv_until(ws, lambda e: e["type"] == "message.ack"))[-1]
    assert dup["duplicate"] is True and dup["message_id"] == ack["message_id"]
    await ws.close()
    await asyncio.sleep(0.2)
    ai = await db_rows(Message, Message.conversation_id == cid, Message.role == "ai")
    assert len(ai) == 1


async def test_websocket_rejects_bad_auth_and_other_customers_conversation(api, live):
    ws = await websockets.connect(f"{live}/ws/customer-service")
    await ws.send(json.dumps({"type": "auth", "token": "garbage"}))
    assert json.loads(await ws.recv())["type"] == "auth.error"
    with pytest.raises(websockets.ConnectionClosed) as exc:
        await ws.recv()
    assert exc.value.rcvd.code == 4401

    andi = await api.session("andi@example.com")
    ws = await _customer_socket(live, await api.login(BUDI))
    await ws.send(json.dumps({"type": "conversation.join", "conversation_id": andi["conversation"]["id"]}))
    err = json.loads(await ws.recv())
    assert err["type"] == "error" and err["code"] == "not_found"
    await ws.close()

    staff = await websockets.connect(f"{live}/ws/staff")
    await staff.send(json.dumps({"type": "auth", "token": await api.login(BUDI)}))
    assert json.loads(await staff.recv())["type"] == "auth.error"


async def test_websocket_heartbeat(api, live):
    ws = await _customer_socket(live, await api.login(BUDI))
    pings = await _recv_until(ws, lambda e: e["type"] == "ping", timeout=5)
    assert pings[-1]["type"] == "ping"
    await ws.close()


async def test_order_updates_reach_the_buyer_and_the_staff_orders_topic(api, live):
    cust = await _customer_socket(live, await api.login(BUDI))
    staff = await websockets.connect(f"{live}/ws/staff")
    await staff.send(json.dumps({"type": "auth", "token": await api.login(AGENT)}))
    assert json.loads(await staff.recv())["type"] == "auth.ok"
    await staff.send(json.dumps({"type": "subscribe", "topic": "orders"}))
    assert json.loads(await staff.recv())["type"] == "subscribed"
    r = await api.post(BUDI, "/api/shop/checkout", json={
        "vertical": "FOOD", "payment_method": "EWALLET", "client_request_id": uuid.uuid4().hex,
        "groups": [{"merchant_id": "MER-25", "items": [{"product_id": "PRD-22507", "quantity": 1}]}]})
    oid = r.json()["orders"][0]["order_id"]
    placed = (await _recv_until(cust, lambda e: e["type"] == "order.updated"))[-1]
    assert placed["order_id"] == oid and placed["source"] == "checkout" and placed["vertical"] == "FOOD"
    assert "seq" not in placed  # lightweight, not persisted in any conversation
    await api.post(BUDI, f"/api/shop/orders/{oid}/advance")
    moved = (await _recv_until(cust, lambda e: e["type"] == "order.updated" and e["source"] == "demo"))[-1]
    assert moved["status"] == "PROCESSING"
    seen = await _recv_until(staff, lambda e: e["type"] == "order.updated" and e.get("source") == "demo")
    assert seen[-1]["customer_id"] == "CUS-1001" and seen[-1]["order_id"] == oid
    await cust.close()
    await staff.close()


async def test_crm_receives_escalation_in_realtime(api, live):
    staff = await websockets.connect(f"{live}/ws/staff")
    await staff.send(json.dumps({"type": "auth", "token": await api.login(AGENT)}))
    assert json.loads(await staff.recv())["type"] == "auth.ok"
    await staff.send(json.dumps({"type": "subscribe", "topic": "crm"}))
    assert json.loads(await staff.recv())["type"] == "subscribed"
    await staff.send(json.dumps({"type": "subscribe", "topic": "cms"}))
    await staff.recv()
    s = await api.session(BUDI)
    await api.say(BUDI, s["conversation"]["id"], "Saya mau bicara dengan orang")
    events = await _recv_until(staff, lambda e: e["type"] == "conversation.escalated")
    assert events[-1]["conversation_id"] == s["conversation"]["id"] and events[-1]["topic"] == "crm"

    # the agent's reply reaches the customer's socket in the same conversation
    cust = await _customer_socket(live, await api.login(BUDI))
    await cust.send(json.dumps({"type": "conversation.join", "conversation_id": s["conversation"]["id"]}))
    await _recv_until(cust, lambda e: e["type"] == "conversation.joined")
    await api.post(AGENT, f"/api/crm/conversations/{s['conversation']['id']}/takeover")
    await api.post(AGENT, f"/api/crm/conversations/{s['conversation']['id']}/messages", json={"content": "Halo!"})
    got = await _recv_until(cust, lambda e: e["type"] == "message" and e["message"]["role"] == "agent")
    assert any(e["type"] == "handoff" and e["status"] == "agent_joined" for e in got)
    await staff.close()
    await cust.close()


async def test_duplicate_message_processed_once(api):
    s = await api.session(BUDI)
    cid = s["conversation"]["id"]
    first = await api.say(BUDI, cid, "Berapa lama proses refund?", client_message_id="same")
    again = await api.say(BUDI, cid, "Berapa lama proses refund?", client_message_id="same")
    assert first["duplicate"] is False and again["duplicate"] is True and again["processing"] is False
    assert len(await db_rows(Message, Message.conversation_id == cid, Message.role == "ai")) == 1


SOCKS = "Pesanan ORD-10002: kaus kaki sport tidak ada di dalam paket."


async def test_duplicate_refund_request_creates_one_refund(api):
    s = await api.session(BUDI)
    cid = s["conversation"]["id"]
    reply_of(await api.say(BUDI, cid, SOCKS))
    r2 = reply_of(await api.say(BUDI, cid, SOCKS + " Tolong refund lagi."))
    refunds = await db_rows(Refund, Refund.order_id == "ORD-10002")
    assert len(refunds) == 1 and refunds[0].amount == 35_000
    assert await decisions(cid) == ["ELIGIBLE", "ITEM_ALREADY_CLAIMED"]
    assert [c["kind"] for c in r2["cards"]][:1] == ["refund"]  # shows the existing refund


async def test_gemini_timeouts_fall_back_safely(api, llm):
    def boom(**_):
        raise LLMTimeout()

    llm.on("understand", boom).on("respond", boom).on("agent_loop", boom)
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], SOCKS))
    assert "Rp35.000" in r["content"]  # correct outcome from deterministic fallbacks
    run = (await db_rows(AgentRun, AgentRun.conversation_id == s["conversation"]["id"]))[0]
    assert run.used_fallback and run.outcome == "action"


async def test_payment_provider_failure_never_claims_success(api):
    payment_provider.fail_next = 5
    res = await api.claim(BUDI, "ORD-10003", "NOT_RECEIVED")
    r = reply_of(res)
    cid = res["conversation_id"]
    assert "berhasil diproses" not in r["content"] and not [c for c in r["cards"] if c["kind"] == "refund"]
    assert not await db_rows(Refund, Refund.order_id == "ORD-10003")  # savepoint rolled back
    case = (await db_rows(Case, Case.conversation_id == cid))[0]
    assert case.escalation_reason == "tool_failure" and case.queue == "refund"
    assert res["conversation"]["status"] == "WAITING_FOR_AGENT"
    # safe retry by a human later: provider back up → exactly one refund
    payment_provider.fail_next = 0
    await api.post(AGENT, f"/api/crm/conversations/{cid}/takeover")
    out = (await api.post(AGENT, f"/api/crm/conversations/{cid}/actions", json={
        "tool": "create_refund_request", "args": {"order_id": "ORD-10003", "reason_code": "NOT_RECEIVED",
                                                  "idempotency_key": uuid.uuid4().hex}})).json()
    assert out["ok"] and len(await db_rows(Refund, Refund.order_id == "ORD-10003")) == 1


async def test_embedding_outage_degrades_to_keyword_search(api, monkeypatch):
    from app.llm.factory import get_providers

    async def down(_text):
        raise RuntimeError("embedding service down")

    monkeypatch.setattr(get_providers().embedder, "embed_query", down)
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Berapa lama proses refund?"))
    assert "1-3 hari kerja" in r["content"] and r["citations"]


async def test_vector_store_failure_does_not_invent_policy(api, monkeypatch):
    from app.rag.index import index_manager

    async def broken(*_a, **_k):
        raise ConnectionError("vector database unavailable")

    monkeypatch.setattr(index_manager, "get", broken)
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Berapa lama proses refund?"))
    assert r["citations"] == [] and "gangguan" in r["content"] and "hari kerja" not in r["content"]


@pytest.mark.parametrize("attempt", range(int(os.environ.get("RAPID_REPEAT", "1"))))
async def test_rapid_messages_are_ordered_and_all_answered(api, attempt):
    """Three messages without waiting: every one is answered exactly once, events stay gap-free (the lost-wakeup
    race used to leave one RECEIVED). Run with RAPID_REPEAT=10 (or more) to hunt for flakiness."""
    s = await api.session(BUDI)
    cid = s["conversation"]["id"]
    for text in ("halo", "Berapa lama proses refund?", "terima kasih"):
        r = await api.post(BUDI, "/api/chat/message", json={"conversation_id": cid, "client_message_id":
                                                              uuid.uuid4().hex, "content": text})
        assert r.status_code == 200
    from app.agent.runtime import processor

    await processor.wait_all()
    msgs = await db_rows(Message, Message.conversation_id == cid, Message.role == "customer")
    assert len(msgs) == 3 and all(m.state == "COMPLETED" for m in msgs)
    runs = await db_rows(AgentRun, AgentRun.conversation_id == cid)
    handled = [mid for run in runs for mid in run.message_ids]
    assert sorted(handled) == sorted(m.id for m in msgs)  # each message processed exactly once
    seqs = [e.seq for e in await db_rows(ConversationEvent, ConversationEvent.conversation_id == cid)]
    assert sorted(seqs) == list(range(1, len(seqs) + 1))  # gap-free total order


async def _send(cid: str, text: str) -> str:
    from app.db.session import session_scope
    from app.models import Conversation
    from app.services import conversations as convs

    async with session_scope() as db:
        conv = await db.get(Conversation, cid)
        msg, _ = await convs.ingest_customer_message(db, conv, content=text, client_message_id=uuid.uuid4().hex,
                                                     customer_name="Budi")
        return msg.id


async def _state(mid: str) -> str:
    return (await db_rows(Message, Message.id == mid))[0].state


async def test_a_message_arriving_while_the_drain_finishes_is_still_answered(api, monkeypatch):
    """Deterministic lost-wakeup check: message 2 is committed and kicked while the drain releases its lease after
    finding no more work. The drain must look again (re-kick flag) instead of exiting."""
    from app.agent.runtime import processor
    from app.services import conversations as convs

    cid = (await api.session(BUDI))["conversation"]["id"]
    original = convs.release_lease
    injected: dict[str, str] = {}
    calls = {"n": 0}

    async def release(db, conversation_id, owner):
        calls["n"] += 1
        if conversation_id == cid and calls["n"] == 2 and "m2" not in injected:
            injected["m2"] = await _send(cid, "Pesanan ORD-10001 sudah sampai mana?")
            processor.kick(cid)  # the drain task is still running: this wake-up used to be lost
            await asyncio.sleep(0.2)
        await original(db, conversation_id, owner)

    monkeypatch.setattr(convs, "release_lease", release)
    m1 = await _send(cid, "halo kak")
    processor.kick(cid)
    await processor.wait(cid)
    await processor.wait_all()
    assert "m2" in injected
    assert await _state(m1) == "COMPLETED" and await _state(injected["m2"]) == "COMPLETED"
    assert len(await db_rows(Message, Message.conversation_id == cid, Message.role == "ai")) == 2


async def test_sweeper_answers_a_message_that_was_never_kicked(api, monkeypatch):
    from app.agent.runtime import processor
    from app.config import get_settings

    settings = get_settings()
    monkeypatch.setattr(settings, "agent_sweep_interval_seconds", 0.2)
    monkeypatch.setattr(settings, "agent_stale_message_seconds", 0.3)
    cid = (await api.session(BUDI))["conversation"]["id"]
    mid = await _send(cid, "Berapa lama proses refund?")  # e.g. the process that should have kicked it died
    processor.kick((await api.session(SITI))["conversation"]["id"])  # any kick starts the sweeper
    for _ in range(100):
        if await _state(mid) == "COMPLETED":
            break
        await asyncio.sleep(0.1)
    await processor.wait_all()
    assert await _state(mid) == "COMPLETED"


async def test_crash_recovery_marks_interrupted_turns(api):
    s = await api.session(BUDI)
    cid = s["conversation"]["id"]
    from app.db.session import session_scope
    from app.models import Conversation
    from app.services import conversations as convs

    async with session_scope() as db:
        conv = await db.get(Conversation, cid)
        await convs.add_message(db, conv, role="customer", content="hi", state="TOOL_CALLING", client_message_id="c")
    from app.agent.runtime import processor

    await processor.recover()
    msg = (await db_rows(Message, Message.conversation_id == cid, Message.client_message_id == "c"))[0]
    assert msg.state == "FAILED"


def test_circuit_breaker_opens_and_half_opens():
    cb = CircuitBreaker(threshold=2, cooldown_s=0.05)
    cb.failure()
    cb.check()
    cb.failure()
    with pytest.raises(LLMUnavailable):
        cb.check()
    import time

    time.sleep(0.06)
    cb.check()  # half-open lets one through
    cb.success()
    assert cb.failures == 0
