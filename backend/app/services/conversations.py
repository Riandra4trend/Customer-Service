"""Conversation service: one shared thread for customer ↔ AI ↔ human agent.

Every persisted event gets a per-conversation monotonically increasing ``seq`` (atomic UPDATE …
RETURNING), which gives clients total ordering and gap-free replay after reconnects.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import not_found
from app.core.pii import redact_payment_cards
from app.models import (
    Conversation,
    ConversationEvent,
    ConversationStatus,
    Customer,
    Message,
    MessageState,
)
from app.realtime.outbox import emit

MAX_MESSAGE_CHARS = 4000


def iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def serialize_message(m: Message) -> dict[str, Any]:
    return {
        "id": m.id,
        "conversation_id": m.conversation_id,
        "seq": m.seq,
        "role": m.role,
        "author_name": m.author_name,
        "content": m.content,
        "state": m.state,
        "client_message_id": m.client_message_id,
        "reply_to_id": m.reply_to_id,
        "citations": m.citations or [],
        "cards": m.cards or [],
        "suggested_actions": m.suggested_actions or [],
        "attachments": m.attachments or [],
        "feedback": m.feedback,
        "created_at": iso(m.created_at),
        "completed_at": iso(m.completed_at),
    }


def serialize_conversation(c: Conversation, *, staff: bool = False) -> dict[str, Any]:
    data = {
        "id": c.id,
        "customer_id": c.customer_id,
        "status": c.status,
        "handler": c.handler,
        "ai_paused": c.ai_paused,
        "current_order_id": c.current_order_id,
        "language": c.language,
        "last_seq": c.last_seq,
        "created_at": iso(c.created_at),
        "last_activity_at": iso(c.last_activity_at),
        "pending_action": _public_pending(c.pending_action),
    }
    if staff:
        data.update(
            primary_intent=c.primary_intent, priority=c.priority, sentiment=c.sentiment,
            assigned_agent_id=c.assigned_agent_id, summary=c.summary, resolved_at=iso(c.resolved_at),
        )
    return data


def _public_pending(p: dict[str, Any] | None) -> dict[str, Any] | None:
    if not p:
        return None
    return {k: p[k] for k in ("id", "type", "order_id", "expires_at") if k in p}


async def next_seq(db: AsyncSession, conversation_id: str) -> int:
    res = await db.execute(
        update(Conversation)
        .where(Conversation.id == conversation_id)
        .values(last_seq=Conversation.last_seq + 1, last_activity_at=datetime.now(UTC))
        .returning(Conversation.last_seq)
    )
    seq = res.scalar_one_or_none()
    if seq is None:
        raise not_found("Conversation")
    return int(seq)


async def append_event(db: AsyncSession, conversation_id: str, type_: str, payload: dict[str, Any],
                       *, audience: str = "all") -> dict[str, Any]:
    seq = await next_seq(db, conversation_id)
    ev = ConversationEvent(conversation_id=conversation_id, seq=seq, type=type_, payload=payload, audience=audience)
    db.add(ev)
    await db.flush()
    wire = {"type": type_, "conversation_id": conversation_id, "seq": seq, "audience": audience,
            "ts": iso(ev.created_at), **payload}
    emit(db, f"conversation:{conversation_id}", wire)
    return wire


async def publish_ephemeral(conversation_id: str, type_: str, payload: dict[str, Any],
                            audience: str = "all") -> None:
    """Non-persisted events (token deltas, typing, tool.started)."""
    from app.realtime.bus import bus

    await bus.publish(f"conversation:{conversation_id}", {
        "type": type_, "conversation_id": conversation_id, "audience": audience,
        "ts": datetime.now(UTC).isoformat(), **payload})


async def get_or_create_conversation(db: AsyncSession, customer: Customer, channel: str = "web",
                                     force_new: bool = False) -> tuple[Conversation, bool]:
    if not force_new:
        existing = (await db.execute(
            select(Conversation).where(Conversation.customer_id == customer.id,
                                       Conversation.status.in_(ConversationStatus.OPEN))
            .order_by(Conversation.last_activity_at.desc()).limit(1)
        )).scalar_one_or_none()
        if existing is not None:
            return existing, False
    conv = Conversation(customer_id=customer.id, channel=channel, language=customer.language or "id")
    db.add(conv)
    await db.flush()
    return conv, True


async def get_conversation_for_customer(db: AsyncSession, conversation_id: str, customer_id: str) -> Conversation:
    conv = await db.get(Conversation, conversation_id)
    if conv is None or conv.customer_id != customer_id:  # never reveal other customers' conversations
        raise not_found("Conversation")
    return conv


async def add_message(
    db: AsyncSession, conv: Conversation, *, role: str, content: str, author_id: str | None = None,
    author_name: str | None = None, state: str = MessageState.COMPLETED, client_message_id: str | None = None,
    citations: list | None = None, cards: list | None = None, suggested_actions: list | None = None,
    attachments: list | None = None, action: dict | None = None, reply_to_id: str | None = None,
    audience: str = "all",
) -> Message:
    seq = await next_seq(db, conv.id)
    msg = Message(
        conversation_id=conv.id, seq=seq, role=role, content=content, author_id=author_id, author_name=author_name,
        state=state, client_message_id=client_message_id, citations=citations or [], cards=cards or [],
        suggested_actions=suggested_actions or [], attachments=attachments or [], action=action,
        reply_to_id=reply_to_id, completed_at=datetime.now(UTC) if state == MessageState.COMPLETED else None,
    )
    db.add(msg)
    await db.flush()
    ev = ConversationEvent(conversation_id=conv.id, seq=seq, type="message",
                           payload={"message": serialize_message(msg)}, audience=audience)
    db.add(ev)
    await db.flush()
    emit(db, f"conversation:{conv.id}", {"type": "message", "conversation_id": conv.id, "seq": seq,
                                         "audience": audience, "ts": iso(msg.created_at),
                                         "message": serialize_message(msg)})
    return msg


async def ingest_customer_message(
    db: AsyncSession, conv: Conversation, *, content: str, client_message_id: str, customer_name: str,
    attachments: list | None = None, action: dict | None = None,
) -> tuple[Message, bool]:
    """Idempotent on (conversation, client_message_id). Returns (message, is_duplicate)."""
    existing = (await db.execute(select(Message).where(
        Message.conversation_id == conv.id, Message.client_message_id == client_message_id))).scalar_one_or_none()
    if existing is not None:
        return existing, True
    content = redact_payment_cards(content.strip())[:MAX_MESSAGE_CHARS]
    state = MessageState.RECEIVED if not conv.ai_paused else MessageState.DELIVERED
    try:
        async with db.begin_nested():
            msg = await add_message(db, conv, role="customer", content=content, author_id=conv.customer_id,
                                    author_name=customer_name, state=state, client_message_id=client_message_id,
                                    attachments=attachments, action=action)
    except IntegrityError:
        # concurrent duplicate (e.g. reconnect race): return the winner
        existing = (await db.execute(select(Message).where(
            Message.conversation_id == conv.id, Message.client_message_id == client_message_id))).scalar_one()
        return existing, True
    emit(db, "crm", {"type": "conversation.message", "conversation_id": conv.id, "status": conv.status,
                     "preview": content[:140], "role": "customer", "handler": conv.handler})
    return msg, False


async def set_message_state(db: AsyncSession, message: Message, state: str, *, error: str | None = None) -> None:
    message.state = state
    if error:
        message.error = error[:255]
    if state in (MessageState.COMPLETED, MessageState.FAILED, MessageState.ESCALATED):
        message.completed_at = datetime.now(UTC)
    await db.flush()
    await append_event(db, message.conversation_id, "message.state", {"message_id": message.id, "state": state})


async def set_status(db: AsyncSession, conv: Conversation, status: str, **extra: Any) -> None:
    conv.status = status
    conv.handler = "HUMAN" if status == ConversationStatus.HUMAN_ACTIVE else (
        "AI" if status == ConversationStatus.AI_ACTIVE else conv.handler)
    conv.ai_paused = status in (ConversationStatus.WAITING_FOR_AGENT, ConversationStatus.HUMAN_ACTIVE)
    if status in (ConversationStatus.RESOLVED, ConversationStatus.CLOSED):
        conv.resolved_at = datetime.now(UTC)
        conv.ai_paused = True
    await db.flush()
    await append_event(db, conv.id, "conversation.status",
                       {"status": status, "handler": conv.handler, "ai_paused": conv.ai_paused, **extra})
    emit(db, "crm", {"type": "conversation.updated", "conversation_id": conv.id, "status": status,
                     "handler": conv.handler, "assigned_agent_id": conv.assigned_agent_id})


async def events_after(db: AsyncSession, conversation_id: str, after_seq: int, *, staff: bool,
                       limit: int = 500) -> list[dict[str, Any]]:
    stmt = select(ConversationEvent).where(ConversationEvent.conversation_id == conversation_id,
                                           ConversationEvent.seq > after_seq)
    if not staff:
        stmt = stmt.where(ConversationEvent.audience == "all")
    rows = (await db.execute(stmt.order_by(ConversationEvent.seq).limit(limit))).scalars().all()
    return [{"type": e.type, "conversation_id": e.conversation_id, "seq": e.seq, "audience": e.audience,
             "ts": iso(e.created_at), **e.payload} for e in rows]


async def list_messages(db: AsyncSession, conversation_id: str, *, limit: int = 200,
                        include_internal: bool = False) -> list[Message]:
    stmt = select(Message).where(Message.conversation_id == conversation_id)
    if not include_internal:
        stmt = stmt.where(Message.role != "internal")
    rows = (await db.execute(stmt.order_by(Message.seq.desc()).limit(limit))).scalars().all()
    return list(reversed(rows))


# ------------------------------------------------------------------------------------------------
# Processing lease: at most one worker processes a conversation at a time, across processes.
# ------------------------------------------------------------------------------------------------
async def acquire_lease(db: AsyncSession, conversation_id: str, owner: str, ttl_s: int = 120) -> bool:
    now = datetime.now(UTC)
    res = await db.execute(
        update(Conversation)
        .where(Conversation.id == conversation_id,
               or_(Conversation.lease_owner.is_(None), Conversation.lease_until < now,
                   Conversation.lease_owner == owner))
        .values(lease_owner=owner, lease_until=now + timedelta(seconds=ttl_s))
    )
    return res.rowcount == 1


async def release_lease(db: AsyncSession, conversation_id: str, owner: str) -> None:
    await db.execute(update(Conversation).where(and_(Conversation.id == conversation_id,
                                                     Conversation.lease_owner == owner))
                     .values(lease_owner=None, lease_until=None))
