"""Customer message submission, shared by the REST API and the WebSocket gateway."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import select

from app.config import get_settings
from app.core.errors import bad_request
from app.core.ratelimit import rate_limiter
from app.core.security import Principal
from app.db.session import session_scope
from app.models import Attachment, Case, CaseStatus, Conversation, ConversationStatus, Customer, Message
from app.realtime.outbox import emit
from app.services import conversations as convs

ACTION_TYPES = {"reply", "select_order", "select_items", "confirm", "decline", "handoff"}


@dataclass
class SubmitResult:
    message: dict[str, Any]
    duplicate: bool
    conversation_id: str
    processing: bool


def sanitize_action(action: Any) -> dict[str, Any] | None:
    """Only whitelisted, typed fields from UI buttons are accepted — never free-form objects."""
    if not action:
        return None
    if not isinstance(action, dict) or action.get("type") not in ACTION_TYPES:
        raise bad_request("Invalid action", "invalid_action")
    clean: dict[str, Any] = {"type": action["type"]}
    for key in ("order_id", "action_id", "intent", "text"):
        if isinstance(action.get(key), str):
            clean[key] = action[key][:120]
    if isinstance(action.get("items"), list):
        clean["items"] = [str(i)[:60] for i in action["items"][:6]]
    return clean


async def submit_customer_message(
    principal: Principal, *, conversation_id: str, client_message_id: str, content: str,
    action: Any = None, attachment_ids: list[str] | None = None,
) -> SubmitResult:
    s = get_settings()
    content = (content or "").strip()
    clean_action = sanitize_action(action)
    if not content and not clean_action and not attachment_ids:
        raise bad_request("Message is empty", "empty_message")
    if len(content) > convs.MAX_MESSAGE_CHARS:
        raise bad_request(f"Message is too long (max {convs.MAX_MESSAGE_CHARS} characters)", "message_too_long")
    if not client_message_id or len(client_message_id) > 80:
        raise bad_request("client_message_id is required (max 80 chars)", "invalid_client_message_id")
    assert principal.customer_id

    async with session_scope() as db:
        conv = await convs.get_conversation_for_customer(db, conversation_id, principal.customer_id)
        existing = (await db.execute(select(Message).where(
            Message.conversation_id == conv.id, Message.client_message_id == client_message_id))).scalar_one_or_none()
        if existing is not None:  # replayed send after reconnect / double click: acknowledge, don't re-run
            return SubmitResult(convs.serialize_message(existing), True, conv.id, False)
        await rate_limiter.enforce(f"chat:{principal.customer_id}", s.rate_limit_chat_per_minute)

        attachments = []
        for att_id in (attachment_ids or [])[:4]:
            att = await db.get(Attachment, att_id)
            if att is None or att.conversation_id != conv.id:
                raise bad_request("Unknown attachment", "invalid_attachment")
            attachments.append({"id": att.id, "filename": att.filename, "mime_type": att.mime_type, "size": att.size})

        if conv.status in (ConversationStatus.RESOLVED, ConversationStatus.CLOSED):
            conv.resolved_at = None
            await convs.set_status(db, conv, ConversationStatus.AI_ACTIVE, reopened=True)
        customer = await db.get(Customer, principal.customer_id)
        text = content or (clean_action or {}).get("text") or ("[photo]" if attachments else "")
        msg, dup = await convs.ingest_customer_message(
            db, conv, content=text, client_message_id=client_message_id,
            customer_name=customer.name if customer else principal.name, attachments=attachments,
            action=clean_action)
        if not dup and conv.ai_paused:
            case = (await db.execute(select(Case).where(Case.conversation_id == conv.id,
                                                        Case.status == CaseStatus.PENDING_CUSTOMER))).scalar_one_or_none()
            if case is not None:
                case.status = CaseStatus.ASSIGNED if case.assigned_agent_id else CaseStatus.OPEN
                emit(db, "crm", {"type": "case.updated", "case_id": case.id, "conversation_id": conv.id,
                                 "status": case.status})
        processing = not dup and not conv.ai_paused and conv.status == ConversationStatus.AI_ACTIVE
        result = SubmitResult(convs.serialize_message(msg), dup, conv.id, processing)

    if result.processing:
        from app.agent.runtime import processor

        processor.kick(result.conversation_id)
    return result


async def conversation_snapshot(conversation_id: str, customer_id: str, *, limit: int = 100) -> dict[str, Any]:
    async with session_scope() as db:
        conv = await convs.get_conversation_for_customer(db, conversation_id, customer_id)
        messages = await convs.list_messages(db, conv.id, limit=limit)
        case = (await db.execute(select(Case).where(Case.conversation_id == conv.id, Case.status.in_(
            CaseStatus.ACTIVE)).order_by(Case.created_at.desc()).limit(1))).scalar_one_or_none()
        return {"conversation": convs.serialize_conversation(conv) | {
                    "case_reference": case.reference if case else None},
                "messages": [convs.serialize_message(m) for m in messages if m.role != "internal"]}


async def ensure_conversation(principal: Principal, *, force_new: bool = False, channel: str = "web") -> Conversation:
    assert principal.customer_id
    async with session_scope() as db:
        customer = await db.get(Customer, principal.customer_id)
        if customer is None:
            raise bad_request("Customer profile missing")
        conv, _ = await convs.get_or_create_conversation(db, customer, channel=channel, force_new=force_new)
        return conv
