"""WebSocket gateways.

/ws/customer-service  customer ↔ AI ↔ human conversation (spec §23-§25)
/ws/staff             CRM / CMS / ops realtime (topic subscriptions, permission-checked)

Reliability:
* Auth is the first frame ({"type":"auth","token":...}) within a deadline — tokens never go in URLs.
* Every persisted event carries a per-conversation ``seq``. Clients join with ``last_seq`` and get a gap-free
  replay from the database; the writer drops duplicates and refills gaps (lost bus messages, slow consumer).
* ``message.send`` is idempotent on ``client_message_id``: resending after a reconnect is acknowledged as a
  duplicate and never re-processed (so a refund request can't run twice).
* Server heartbeats; idle connections are closed. AI processing is independent of the socket.
* Customers also receive ``order.updated`` (``{order_id, status, vertical, simulated, source, ts}``, no seq)
  when one of their orders changes (checkout, payment, cancellation, demo simulator); staff may subscribe to the
  ``orders`` topic (order:read) for the same events with ``customer_id``.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from app.config import get_settings
from app.core import metrics
from app.core.errors import AppError
from app.core.rbac import Perm
from app.core.security import AuthError, Principal, decode_access_token
from app.db.session import session_scope
from app.realtime.bus import Subscription, bus
from app.services import conversations as convs
from app.services.chat import conversation_snapshot, ensure_conversation, submit_customer_message
from app.services.shop import ORDERS_TOPIC, customer_topic

log = logging.getLogger(__name__)
router = APIRouter()

MAX_FRAME_BYTES = 16_000


class Conn:
    def __init__(self, ws: WebSocket, channel: str):
        self.ws = ws
        self.channel = channel
        self.last_seen = time.monotonic()
        self._send_lock = asyncio.Lock()
        self.frames: list[float] = []

    def touch(self) -> None:
        self.last_seen = time.monotonic()

    def over_limit(self, per_10s: int = 40) -> bool:
        now = time.monotonic()
        self.frames = [t for t in self.frames if now - t < 10] + [now]
        return len(self.frames) > per_10s

    async def send(self, obj: dict[str, Any]) -> None:
        if self.ws.client_state != WebSocketState.CONNECTED:
            return
        async with self._send_lock:
            await self.ws.send_text(json.dumps(obj, default=str, ensure_ascii=False))

    async def error(self, code: str, message: str, ref: str | None = None) -> None:
        await self.send({"type": "error", "code": code, "message": message, "ref": ref})


async def _authenticate(ws: WebSocket) -> Principal | None:
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=get_settings().ws_auth_timeout_seconds)
        frame = json.loads(raw)
        if frame.get("type") != "auth" or not isinstance(frame.get("token"), str):
            raise AuthError("first frame must be auth")
        return decode_access_token(frame["token"])
    except (TimeoutError, json.JSONDecodeError, AuthError, WebSocketDisconnect, KeyError):
        with contextlib.suppress(Exception):
            await ws.send_text(json.dumps({"type": "auth.error", "message": "Authentication failed"}))
            await ws.close(code=4401)
        return None


async def _heartbeat(conn: Conn) -> None:
    s = get_settings()
    while True:
        await asyncio.sleep(s.ws_heartbeat_seconds)
        if time.monotonic() - conn.last_seen > s.ws_idle_timeout_seconds:
            with contextlib.suppress(Exception):
                await conn.ws.close(code=4408)
            return
        with contextlib.suppress(Exception):
            await conn.send({"type": "ping", "ts": time.time()})


async def _read_frame(ws: WebSocket) -> dict[str, Any] | None:
    raw = await ws.receive_text()
    if len(raw) > MAX_FRAME_BYTES:
        return {"type": "__too_large__"}
    try:
        frame = json.loads(raw)
    except json.JSONDecodeError:
        return None
    return frame if isinstance(frame, dict) else None


# ================================================================================================
# Customer gateway
# ================================================================================================
class CustomerState:
    def __init__(self, customer_id: str = "") -> None:
        self.customer_topic = customer_topic(customer_id) if customer_id else None
        self.conversation_id: str | None = None
        self.last_seq = 0
        self.lock = asyncio.Lock()


async def _replay(conn: Conn, state: CustomerState, *, staff: bool = False) -> None:
    """Send every persisted event after ``state.last_seq`` (caller holds ``state.lock``)."""
    if not state.conversation_id:
        return
    async with session_scope() as db:
        events = await convs.events_after(db, state.conversation_id, state.last_seq, staff=staff)
    for ev in events:
        await conn.send(ev)
        state.last_seq = ev["seq"]


async def _customer_writer(conn: Conn, sub: Subscription, state: CustomerState) -> None:
    async for topic, event in sub:
        if topic == state.customer_topic:  # order.updated for this buyer's orders (ephemeral, no seq)
            await conn.send(event)
            continue
        if event.get("audience") == "staff" or topic != f"conversation:{state.conversation_id}":
            continue
        seq = event.get("seq")
        async with state.lock:
            if sub.lagged:
                sub.lagged = False
                await _replay(conn, state)
                continue
            if seq is None:  # ephemeral: deltas, typing, tool.started
                await conn.send(convs.public_event(event))
                continue
            if seq <= state.last_seq:
                continue
            if seq > state.last_seq + 1:  # missed something: fill the gap from the database
                await _replay(conn, state)
                continue
            state.last_seq = seq
            await conn.send(convs.public_event(event))


async def _customer_join(conn: Conn, sub: Subscription, state: CustomerState, principal: Principal,
                         frame: dict[str, Any]) -> None:
    cid = frame.get("conversation_id")
    last_seq = frame.get("last_seq")
    if cid:
        snap = await conversation_snapshot(str(cid), principal.customer_id or "")  # ownership check
    else:
        conv = await ensure_conversation(principal)
        cid = conv.id
        snap = None
    async with state.lock:
        if state.conversation_id and state.conversation_id != cid:
            sub.remove(f"conversation:{state.conversation_id}")
        sub.add(f"conversation:{cid}")
        state.conversation_id = cid
        if isinstance(last_seq, int) and last_seq >= 0:
            snap = snap or await conversation_snapshot(cid, principal.customer_id or "", limit=1)
            await conn.send({"type": "conversation.joined", "conversation": snap["conversation"], "resumed": True})
            state.last_seq = last_seq
            await _replay(conn, state)
        else:
            snap = await conversation_snapshot(cid, principal.customer_id or "")
            state.last_seq = snap["conversation"]["last_seq"]
            await conn.send({"type": "conversation.joined", "conversation": snap["conversation"],
                             "messages": snap["messages"], "resumed": False})


@router.websocket("/ws/customer-service")
async def customer_ws(ws: WebSocket) -> None:
    await ws.accept()
    principal = await _authenticate(ws)
    if principal is None:
        return
    if not principal.is_customer or not principal.can(Perm.CHAT_USE):
        await ws.send_text(json.dumps({"type": "auth.error", "message": "Customer account required"}))
        await ws.close(code=4403)
        return
    conn = Conn(ws, "customer")
    state = CustomerState(principal.customer_id or "")
    sub = bus.subscribe(*([state.customer_topic] if state.customer_topic else []))
    metrics.WS_CONNECTIONS.labels("customer").inc()
    await conn.send({"type": "auth.ok", "user": {"id": principal.user_id, "name": principal.name,
                                                 "customer_id": principal.customer_id}})
    tasks = [asyncio.create_task(_customer_writer(conn, sub, state)), asyncio.create_task(_heartbeat(conn))]
    try:
        while True:
            frame = await _read_frame(ws)
            conn.touch()
            if frame is None:
                await conn.error("bad_frame", "Frames must be JSON objects")
                continue
            kind = str(frame.get("type"))
            metrics.WS_MESSAGES.labels("customer", kind[:30]).inc()
            if kind == "__too_large__":
                await conn.error("frame_too_large", "Message frame too large")
                continue
            if conn.over_limit():
                await conn.error("rate_limited", "Too many frames; slow down")
                continue
            ref = frame.get("client_message_id")
            try:
                if kind == "ping":
                    await conn.send({"type": "pong", "ts": time.time()})
                elif kind == "pong":
                    pass
                elif kind == "conversation.join":
                    await _customer_join(conn, sub, state, principal, frame)
                elif kind == "resync":
                    async with state.lock:
                        if isinstance(frame.get("last_seq"), int):
                            state.last_seq = frame["last_seq"]
                        await _replay(conn, state)
                elif kind in ("message.send", "handoff.request"):
                    cid = frame.get("conversation_id") or state.conversation_id
                    if not cid:
                        await conn.error("not_joined", "Join a conversation first", ref)
                        continue
                    if kind == "handoff.request":
                        frame.setdefault("content", "Saya ingin berbicara dengan customer service")
                        frame["action"] = {"type": "handoff"}
                    res = await submit_customer_message(
                        principal, conversation_id=str(cid), client_message_id=str(ref or ""),
                        content=str(frame.get("content") or ""), action=frame.get("action"),
                        attachment_ids=[str(a) for a in (frame.get("attachment_ids") or [])][:4])
                    await conn.send({"type": "message.ack", "client_message_id": ref,
                                     "message_id": res.message["id"], "seq": res.message["seq"],
                                     "duplicate": res.duplicate, "state": res.message["state"]})
                elif kind == "typing" and state.conversation_id:
                    await convs.publish_ephemeral(state.conversation_id, "customer.typing", {}, audience="staff")
                else:
                    await conn.error("unknown_type", f"Unknown frame type '{kind}'", ref)
            except AppError as exc:
                await conn.error(exc.code, exc.message, ref)
    except WebSocketDisconnect:
        pass
    except Exception:
        log.exception("customer websocket crashed")
    finally:
        for t in tasks:
            t.cancel()
        sub.close()
        metrics.WS_CONNECTIONS.labels("customer").dec()


# ================================================================================================
# Staff gateway (CRM, CMS, Ops)
# ================================================================================================
def _topic_permission(topic: str) -> Perm | None:
    if topic == "crm" or topic.startswith("conversation:"):
        return Perm.CRM_READ
    if topic == "cms":
        return Perm.KNOWLEDGE_READ
    if topic == "ops":
        return Perm.METRICS_READ
    if topic == ORDERS_TOPIC:
        return Perm.ORDER_READ
    return None


async def _staff_writer(conn: Conn, sub: Subscription) -> None:
    async for topic, event in sub:
        await conn.send({**event, "topic": topic})


@router.websocket("/ws/staff")
async def staff_ws(ws: WebSocket) -> None:
    await ws.accept()
    principal = await _authenticate(ws)
    if principal is None:
        return
    if not principal.is_staff:
        await ws.send_text(json.dumps({"type": "auth.error", "message": "Staff account required"}))
        await ws.close(code=4403)
        return
    conn = Conn(ws, "staff")
    sub = bus.subscribe()
    metrics.WS_CONNECTIONS.labels("staff").inc()
    await conn.send({"type": "auth.ok", "user": {"id": principal.user_id, "name": principal.name,
                                                 "role": principal.role}})
    tasks = [asyncio.create_task(_staff_writer(conn, sub)), asyncio.create_task(_heartbeat(conn))]
    try:
        while True:
            frame = await _read_frame(ws)
            conn.touch()
            if frame is None or frame.get("type") == "__too_large__":
                await conn.error("bad_frame", "Invalid frame")
                continue
            kind = str(frame.get("type"))
            metrics.WS_MESSAGES.labels("staff", kind[:30]).inc()
            if conn.over_limit(80):
                await conn.error("rate_limited", "Too many frames")
                continue
            if kind == "ping":
                await conn.send({"type": "pong", "ts": time.time()})
            elif kind == "pong":
                pass
            elif kind in ("subscribe", "unsubscribe"):
                topic = str(frame.get("topic", ""))[:80]
                perm = _topic_permission(topic)
                if perm is None or not principal.can(perm):
                    await conn.error("forbidden", f"Cannot subscribe to '{topic}'")
                    continue
                if kind == "subscribe":
                    sub.add(topic)
                    await conn.send({"type": "subscribed", "topic": topic})
                else:
                    sub.remove(topic)
                    await conn.send({"type": "unsubscribed", "topic": topic})
            elif kind == "resync" and principal.can(Perm.CRM_READ):
                cid = str(frame.get("conversation_id", ""))
                async with session_scope() as db:
                    events = await convs.events_after(db, cid, int(frame.get("last_seq") or 0), staff=True)
                for ev in events:
                    await conn.send({**ev, "topic": f"conversation:{cid}"})
            elif kind == "typing" and principal.can(Perm.CRM_REPLY) and frame.get("conversation_id"):
                await convs.publish_ephemeral(str(frame["conversation_id"]), "agent.typing",
                                              {"agent_name": principal.name.split()[0]})
            else:
                await conn.error("unknown_type", f"Unknown frame type '{kind}'")
    except WebSocketDisconnect:
        pass
    except Exception:
        log.exception("staff websocket crashed")
    finally:
        for t in tasks:
            t.cancel()
        sub.close()
        metrics.WS_CONNECTIONS.labels("staff").dec()
