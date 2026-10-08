"""Customer chat operations, shared by the REST API and the WebSocket gateway: sending messages (and structured
UI actions), resuming conversations, the waiting-for-an-agent acknowledgement, cancelling a pending handoff and
rating a resolved conversation."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.actor import Actor
from app.core.errors import AppError, bad_request, conflict, not_found
from app.core.pii import redact_payment_cards
from app.core.ratelimit import rate_limiter
from app.core.security import Principal
from app.db.session import session_scope
from app.domain import commerce
from app.models import Attachment, Case, CaseStatus, Conversation, ConversationStatus, Customer, Message
from app.realtime.outbox import emit
from app.services import cases as case_svc
from app.services import conversations as convs
from app.services.audit import audit
from app.services.shop import case_claim_status

ACTION_TYPES = {"reply", "select_order", "select_items", "confirm", "decline", "handoff", "claim"}

# Structured complaint from the claim wizard: {type: "claim", order_id, reason, items: [{item_id, quantity}], note?}
CLAIM_REASONS = ("WRONG_ITEM", "MISSING_ITEM", "DAMAGED_ITEM", "NOT_AS_DESCRIBED", "NOT_RECEIVED")
CLAIM_REASON_ALIASES = {"QUALITY_ISSUE": "NOT_AS_DESCRIBED"}
WHOLE_ORDER_CLAIMS = ("NOT_RECEIVED",)  # cover the whole order: no item list
CLAIM_INTENTS = {"NOT_RECEIVED": "ORDER_NOT_RECEIVED"}  # other reasons are intents of the same name
MAX_CLAIM_ITEMS = 10
MAX_CLAIM_QUANTITY = 99
MAX_CLAIM_NOTE = 500
MAX_ID_CHARS = 40

# A customer writing into a conversation that waits for an agent gets at most one acknowledgement per window.
WAITING_ACK_INTERVAL = timedelta(minutes=10)
MAX_CSAT_COMMENT = 1000
CSAT_PER_MINUTE = 10  # ratings (each one is an event + an audit entry) per customer per minute


@dataclass
class SubmitResult:
    message: dict[str, Any]
    duplicate: bool
    conversation_id: str
    processing: bool


# ------------------------------------------------------------------------------------------------
# Actions from UI buttons
# ------------------------------------------------------------------------------------------------
def _invalid(message: str, **details: Any) -> AppError:
    return AppError(400, "invalid_action", message, details or None)


def _short_id(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > MAX_ID_CHARS:
        raise _invalid(f"{field} must be a non-empty string of at most {MAX_ID_CHARS} characters", field=field)
    return value.strip()


def _sanitize_claim(action: dict[str, Any]) -> dict[str, Any]:
    order_id = _short_id(action.get("order_id"), "order_id").upper()
    reason = action.get("reason")
    reason = reason.strip().upper() if isinstance(reason, str) else ""
    reason = CLAIM_REASON_ALIASES.get(reason, reason)
    if reason not in CLAIM_REASONS:
        raise _invalid(f"reason must be one of {list(CLAIM_REASONS)}", field="reason")
    clean: dict[str, Any] = {"type": "claim", "order_id": order_id, "reason": reason,
                             "intent": CLAIM_INTENTS.get(reason, reason)}
    if reason not in WHOLE_ORDER_CLAIMS:  # NOT_RECEIVED covers every line: any item list is ignored
        items = action.get("items")
        if not isinstance(items, list) or not 1 <= len(items) <= MAX_CLAIM_ITEMS:
            raise _invalid(f"items must list 1 to {MAX_CLAIM_ITEMS} order lines", field="items")
        lines: list[dict[str, Any]] = []
        for entry in items:
            if not isinstance(entry, dict):
                raise _invalid("every item must be an object {item_id, quantity}", field="items")
            item_id = _short_id(entry.get("item_id"), "items.item_id")
            qty = entry.get("quantity")
            if isinstance(qty, bool) or not isinstance(qty, int) or not 1 <= qty <= MAX_CLAIM_QUANTITY:
                raise _invalid(f"items.quantity must be a whole number from 1 to {MAX_CLAIM_QUANTITY}",
                               field="items.quantity")
            if any(line["item_id"] == item_id for line in lines):
                raise _invalid("each order line may appear only once", field="items")
            lines.append({"item_id": item_id, "quantity": qty})
        clean["items"] = lines
    note = action.get("note")
    if note is not None:
        if not isinstance(note, str) or len(note) > MAX_CLAIM_NOTE:
            raise _invalid(f"note must be text of at most {MAX_CLAIM_NOTE} characters", field="note")
        note = redact_payment_cards(note.strip())
        if note:
            clean["note"] = note
    if isinstance(action.get("action_id"), str):
        clean["action_id"] = action["action_id"][:120]
    return clean


def sanitize_action(action: Any) -> dict[str, Any] | None:
    """Only whitelisted, typed fields from UI buttons are accepted — never free-form objects."""
    if not action:
        return None
    if not isinstance(action, dict) or action.get("type") not in ACTION_TYPES:
        raise bad_request("Invalid action", "invalid_action")
    if action["type"] == "claim":
        return _sanitize_claim(action)
    clean: dict[str, Any] = {"type": action["type"]}
    for key in ("order_id", "action_id", "intent", "text"):
        if isinstance(action.get(key), str):
            clean[key] = action[key][:120]
    if isinstance(action.get("items"), list):
        clean["items"] = [str(i)[:60] for i in action["items"][:6]]
    return clean


async def _check_claim(db: AsyncSession, action: dict[str, Any], customer_id: str) -> None:
    """The claimed order must be the customer's own and every line must belong to it (404 / 400 otherwise)."""
    order = await commerce.get_order(db, action["order_id"])
    if order is None or order.customer_id != customer_id:
        raise not_found("Order")
    action["order_id"] = order.id
    known = {i.id for i in order.items}
    unknown = [line["item_id"] for line in action.get("items", []) if line["item_id"] not in known]
    if unknown:
        raise _invalid("items contains order lines that are not on this order", field="items", unknown=unknown)


def _claim_text(action: dict[str, Any], lang: str) -> str:
    labels = commerce.REFUND_REASON_LABELS["id" if lang == "id" else "en"]
    word = "Komplain" if lang == "id" else "Complaint"
    return f"{word} {action['order_id']}: {labels.get(action['reason'], action['reason'])}"


# ------------------------------------------------------------------------------------------------
# Sending
# ------------------------------------------------------------------------------------------------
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
        if clean_action and clean_action["type"] == "claim":
            await _check_claim(db, clean_action, principal.customer_id)

        if conv.status in (ConversationStatus.RESOLVED, ConversationStatus.CLOSED):
            conv.resolved_at = None
            await convs.set_status(db, conv, ConversationStatus.AI_ACTIVE, reopened=True)
        customer = await db.get(Customer, principal.customer_id)
        text = content or (clean_action or {}).get("text") or ""
        if not text and clean_action and clean_action["type"] == "claim":
            text = _claim_text(clean_action, conv.language)
        text = text or ("[photo]" if attachments else "")
        msg, dup = await convs.ingest_customer_message(
            db, conv, content=text, client_message_id=client_message_id,
            customer_name=customer.name if customer else principal.name, attachments=attachments,
            action=clean_action)
        if not dup and conv.ai_paused:
            case = (await db.execute(select(Case).where(
                Case.conversation_id == conv.id, Case.status == CaseStatus.PENDING_CUSTOMER))).scalar_one_or_none()
            if case is not None:
                case.status = CaseStatus.ASSIGNED if case.assigned_agent_id else CaseStatus.OPEN
                emit(db, "crm", {"type": "case.updated", "case_id": case.id, "conversation_id": conv.id,
                                 "status": case.status})
        if not dup and conv.status == ConversationStatus.WAITING_FOR_AGENT:
            await acknowledge_waiting(db, conv)
        processing = not dup and not conv.ai_paused and conv.status == ConversationStatus.AI_ACTIVE
        result = SubmitResult(convs.serialize_message(msg), dup, conv.id, processing)

    if result.processing:
        from app.agent.runtime import processor

        processor.kick(result.conversation_id)
    return result


# ------------------------------------------------------------------------------------------------
# Waiting for an agent
# ------------------------------------------------------------------------------------------------
def _wait_text(minutes: int, lang: str) -> str:
    if minutes < 60:
        return f"±{minutes} menit" if lang == "id" else f"about {minutes} min"
    hours, rest = divmod(minutes, 60)
    if lang == "id":
        return f"±{hours} jam" + (f" {rest} menit" if rest else "")
    return f"about {hours} h" + (f" {rest} min" if rest else "")


def waiting_ack_text(status: case_svc.QueueStatus, lang: str) -> str:
    hours = case_svc.CS_HOURS_LABEL
    if lang == "id":
        ref = f" (kasus {status.case_reference})" if status.case_reference else ""
        if status.cs_hours_open:
            return (f"Pesan Anda sudah kami terima{ref}. Anda berada di antrean ke-{status.position}, perkiraan "
                    f"waktu tunggu {_wait_text(status.eta_minutes, 'id')}. Agen CS kami tersedia setiap hari "
                    f"pukul {hours}.")
        return (f"Pesan Anda sudah kami terima{ref}. Agen CS kami sedang di luar jam layanan (setiap hari {hours}) "
                f"dan akan membalas mulai pukul 06.00 WIB. Anda berada di antrean ke-{status.position}.")
    ref = f" (case {status.case_reference})" if status.case_reference else ""
    if status.cs_hours_open:
        return (f"We've received your message{ref}. You're number {status.position} in the queue, estimated wait "
                f"{_wait_text(status.eta_minutes, 'en')}. Our agents are available every day {hours}.")
    return (f"We've received your message{ref}. Our agents are offline right now (available every day {hours}) "
            f"and will reply from 06.00 WIB. You're number {status.position} in the queue.")


async def acknowledge_waiting(db: AsyncSession, conv: Conversation, now: datetime | None = None) -> Message | None:
    """System note with queue position, estimated wait and CS hours, at most once per WAITING_ACK_INTERVAL."""
    now = now or datetime.now(UTC)
    recent = (await db.execute(select(Message.action).where(
        Message.conversation_id == conv.id, Message.role == "system",
        Message.created_at >= now - WAITING_ACK_INTERVAL))).scalars().all()
    if any(isinstance(a, dict) and a.get("type") == "waiting_ack" for a in recent):
        return None
    status = await case_svc.queue_status(db, conv, now)
    if status is None:
        return None
    queue = {**status.public(), "case_reference": status.case_reference}
    msg = await convs.add_message(db, conv, role="system", content=waiting_ack_text(status, conv.language),
                                  author_name="System", action={"type": "waiting_ack"},
                                  cards=[{"kind": "queue", **queue}])
    await convs.append_event(db, conv.id, "queue.updated", queue)
    return msg


async def return_to_ai(principal: Principal, conversation_id: str) -> dict[str, Any]:
    """The customer cancels a pending handoff: back to the AI, the case is closed (CUSTOMER_RETURNED_TO_AI).

    Only while still waiting for an agent and only for queues the AI may handle (409 otherwise).
    """
    assert principal.customer_id
    async with session_scope() as db:
        conv = await convs.get_conversation_for_customer(db, conversation_id, principal.customer_id)
        if conv.status != ConversationStatus.WAITING_FOR_AGENT:
            raise conflict("Only a conversation that is waiting for an agent can go back to the AI assistant",
                           "not_waiting")
        case = await case_svc.open_case_for_conversation(db, conv.id)
        if case is not None and (not case.allow_return_to_ai or case.queue in case_svc.HUMAN_ONLY_QUEUES):
            raise conflict("This request must be handled by our customer service team", "workflow_forbids")
        if case is not None:
            case.status = CaseStatus.CLOSED
            case.resolution_code = "CUSTOMER_RETURNED_TO_AI"
            case.resolution_note = "Pelanggan membatalkan permintaan agen dan kembali ke asisten AI"
            case.resolved_at = datetime.now(UTC)
        conv.assigned_agent_id = None
        conv.pending_action = None
        await convs.set_status(db, conv, ConversationStatus.AI_ACTIVE)
        await convs.append_event(db, conv.id, "handoff", {"status": "returned_to_ai", "by": "customer",
                                                          "case_reference": case.reference if case else None})
        await convs.add_message(
            db, conv, role="system", author_name="System",
            content="Permintaan untuk berbicara dengan agen dibatalkan. Asisten AI siap membantu lagi; Anda tetap "
                    "bisa meminta agen kapan saja." if conv.language == "id" else
                    "You cancelled the request for an agent. The AI assistant is back, and you can ask for an "
                    "agent again at any time.")
        await audit(db, Actor.from_principal(principal), "chat.return_to_ai", entity_type="conversation",
                    entity_id=conv.id, conversation_id=conv.id, case_id=case.id if case else None,
                    order_id=case.order_id if case else None, details={"by": "customer"})
        if case is not None:
            emit(db, "crm", {"type": "case.updated", "case_id": case.id, "conversation_id": conv.id,
                             "status": case.status, "resolution_code": case.resolution_code})
        return {"conversation": await _customer_conversation(db, conv)}


async def rate_conversation(principal: Principal, conversation_id: str, score: int,
                            comment: str | None) -> dict[str, Any]:
    """CSAT (1..5 + optional comment) for a RESOLVED/CLOSED conversation; rating again overwrites."""
    assert principal.customer_id
    await rate_limiter.enforce(f"csat:{principal.customer_id}", CSAT_PER_MINUTE)
    async with session_scope() as db:
        conv = await convs.get_conversation_for_customer(db, conversation_id, principal.customer_id)
        if conv.status not in (ConversationStatus.RESOLVED, ConversationStatus.CLOSED):
            raise conflict("Only a resolved conversation can be rated", "not_resolved")
        updated = conv.csat_score is not None
        text = redact_payment_cards((comment or "").strip())[:MAX_CSAT_COMMENT] or None
        conv.csat_score, conv.csat_comment, conv.csat_at = score, text, datetime.now(UTC)
        csat = convs.serialize_csat(conv)
        await convs.append_event(db, conv.id, "conversation.csat", {"csat": csat})
        emit(db, "crm", {"type": "conversation.csat", "conversation_id": conv.id, "score": score,
                         "updated": updated})
        await audit(db, Actor.from_principal(principal), "chat.csat_submitted", entity_type="conversation",
                    entity_id=conv.id, conversation_id=conv.id, details={"score": score, "updated": updated})
        return {"csat": csat, "conversation": await _customer_conversation(db, conv)}


# ------------------------------------------------------------------------------------------------
# Reading
# ------------------------------------------------------------------------------------------------
async def _customer_conversation(db: AsyncSession, conv: Conversation) -> dict[str, Any]:
    """Customer view of a conversation: + newest active case reference and, while waiting, the queue fields."""
    case = await case_svc.open_case_for_conversation(db, conv.id)
    waiting = await case_svc.queue_status(db, conv)
    return convs.serialize_conversation(conv) | {"case_reference": case.reference if case else None} | (
        waiting.public() if waiting else case_svc.no_queue())


async def conversation_snapshot(conversation_id: str, customer_id: str, *, limit: int = 100) -> dict[str, Any]:
    async with session_scope() as db:
        conv = await convs.get_conversation_for_customer(db, conversation_id, customer_id)
        messages = await convs.list_messages(db, conv.id, limit=limit)
        return {"conversation": await _customer_conversation(db, conv),
                "messages": [convs.serialize_message(m) for m in messages if m.role != "internal"]}


async def list_conversations(customer_id: str, *, limit: int = 20) -> list[dict[str, Any]]:
    """History: the customer's conversations with at least one customer message, newest activity first."""
    async with session_scope() as db:
        rows = (await db.execute(
            select(Conversation).where(Conversation.customer_id == customer_id, convs.has_customer_message())
            .order_by(Conversation.last_activity_at.desc()).limit(limit))).scalars().all()
        ids = [c.id for c in rows]
        latest: dict[str, Case] = {}
        if ids:
            for case in (await db.execute(select(Case).where(Case.conversation_id.in_(ids))
                                          .order_by(Case.created_at))).scalars():
                latest[case.conversation_id or ""] = case  # newest wins
        previews = await convs.last_messages(db, ids)
        waiting = await case_svc.queue_statuses(
            db, [c.id for c in rows if c.status == ConversationStatus.WAITING_FOR_AGENT])
        out = []
        for c in rows:
            case = latest.get(c.id)
            q = waiting.get(c.id)
            active = case if case is not None and case.status in CaseStatus.ACTIVE else None
            out.append(convs.serialize_conversation(c) | {
                "case_reference": active.reference if active else None,
                "case": {"reference": case.reference, "status": case.status, "claim_status": case_claim_status(case)}
                if case is not None else None,
                "preview": previews.get(c.id),
            } | (q.public() if q else case_svc.no_queue()))
        return out


async def ensure_conversation(principal: Principal, *, force_new: bool = False, channel: str = "web") -> Conversation:
    assert principal.customer_id
    async with session_scope() as db:
        customer = await db.get(Customer, principal.customer_id)
        if customer is None:
            raise bad_request("Customer profile missing")
        conv, _ = await convs.get_or_create_conversation(db, customer, channel=channel, force_new=force_new)
        return conv
