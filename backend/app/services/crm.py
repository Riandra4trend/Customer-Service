"""Human-agent operations on the shared conversation. Every action is permission-checked and audited."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.tools.base import ToolContext, ToolResult, executor
from app.core.actor import Actor
from app.core.errors import bad_request, conflict, forbidden, not_found
from app.core.rbac import Perm
from app.models import Case, CaseNote, CaseStatus, Conversation, ConversationStatus
from app.realtime.outbox import emit
from app.services import conversations as convs
from app.services.audit import audit
from app.services.cases import (
    HUMAN_ONLY_QUEUES,
    PRIORITY_ORDER,
    QUEUES,
    CaseSummary,
    assign,
    escalate,
    open_case_for_conversation,
)

AGENT_TOOLS = {"cancel_order", "create_refund_request", "approve_refund", "create_compensation",
               "reverse_duplicate_payment", "check_refund_eligibility", "check_cancellation", "get_delivery_tracking",
               "get_payment", "verify_duplicate_payment", "check_voucher"}
RESOLUTION_CODES = {"RESOLVED_REFUNDED", "RESOLVED_REPLACED", "RESOLVED_INFO_PROVIDED", "RESOLVED_COMPENSATED",
                    "CLAIM_REJECTED", "NO_RESPONSE", "DUPLICATE", "RETURNED_TO_AI", "OTHER"}


def _need(actor: Actor, perm: Perm) -> None:
    if not actor.can(perm):
        raise forbidden(f"Missing permission: {perm.value}")


async def _load(db: AsyncSession, conversation_id: str) -> Conversation:
    conv = await db.get(Conversation, conversation_id)
    if conv is None:
        raise not_found("Conversation")
    return conv


def _first(name: str | None) -> str:
    return (name or "Agent").split()[0]


async def _system_message(db: AsyncSession, conv: Conversation, id_text: str, en_text: str) -> None:
    await convs.add_message(db, conv, role="system", content=id_text if conv.language == "id" else en_text,
                            author_name="System")


def _takeover_summary(conv: Conversation) -> CaseSummary:
    """Case summary for a proactive takeover, in the conversation's language like the AI's own summaries."""
    if conv.language == "id":
        return CaseSummary(issue="Agen mengambil alih percakapan", order=conv.current_order_id,
                           customer_claim="(lihat percakapan)", escalation_reason="agent_takeover",
                           recommended_next_step="Baca percakapan dan lanjutkan membantu pelanggan.",
                           language=conv.language)
    return CaseSummary(issue="Agent took over the conversation", order=conv.current_order_id,
                       customer_claim="(see conversation)", escalation_reason="agent_takeover",
                       recommended_next_step="Read the conversation and continue helping the customer.",
                       language=conv.language)


def _assert_owner(conv: Conversation, actor: Actor) -> None:
    if conv.assigned_agent_id and conv.assigned_agent_id != actor.id and not actor.can(Perm.CRM_ASSIGN):
        raise conflict("This conversation is handled by another agent", "assigned_elsewhere")


async def takeover(db: AsyncSession, actor: Actor, conversation_id: str) -> tuple[Conversation, Case]:
    _need(actor, Perm.CRM_TAKEOVER)
    conv = await _load(db, conversation_id)
    if conv.status not in ConversationStatus.OPEN:
        raise conflict("Conversation is closed", "closed")
    if conv.status == ConversationStatus.HUMAN_ACTIVE and conv.assigned_agent_id == actor.id:
        case = await open_case_for_conversation(db, conv.id)
        if case is not None:
            return conv, case
    _assert_owner(conv, actor)
    case = await open_case_for_conversation(db, conv.id)
    if case is None:  # proactive takeover of an AI conversation
        case = await escalate(db, conv, actor=actor, reason="agent_takeover", queue="general", priority="medium",
                              summary=_takeover_summary(conv), intent=conv.primary_intent)
    await assign(db, case, actor.id or "", by=actor)
    conv.assigned_agent_id = actor.id
    await convs.set_status(db, conv, ConversationStatus.HUMAN_ACTIVE, agent_name=_first(actor.name))
    await convs.append_event(db, conv.id, "handoff", {"status": "agent_joined", "agent_name": _first(actor.name),
                                                      "case_reference": case.reference})
    await _system_message(db, conv, f"{_first(actor.name)} dari tim customer service telah bergabung dalam percakapan.",
                          f"{_first(actor.name)} from customer service has joined the conversation.")
    await audit(db, actor, "crm.takeover", entity_type="conversation", entity_id=conv.id, conversation_id=conv.id,
                case_id=case.id)
    return conv, case


async def return_to_ai(db: AsyncSession, actor: Actor, conversation_id: str) -> Conversation:
    _need(actor, Perm.CRM_TAKEOVER)
    conv = await _load(db, conversation_id)
    _assert_owner(conv, actor)
    if conv.status not in (ConversationStatus.HUMAN_ACTIVE, ConversationStatus.WAITING_FOR_AGENT):
        raise conflict("Conversation is not with a human", "not_human")
    case = await open_case_for_conversation(db, conv.id)
    if case is not None and not case.allow_return_to_ai:
        raise conflict(f"Cases in the '{case.queue}' queue must be resolved by a human", "workflow_forbids")
    if case is not None:
        case.status = CaseStatus.RESOLVED
        case.resolution_code = "RETURNED_TO_AI"
        case.resolved_at = datetime.now(UTC)
    conv.assigned_agent_id = None
    conv.pending_action = None
    await convs.set_status(db, conv, ConversationStatus.AI_ACTIVE)
    await convs.append_event(db, conv.id, "handoff", {"status": "returned_to_ai"})
    await _system_message(db, conv, "Percakapan dilanjutkan oleh asisten AI. Anda tetap bisa meminta bantuan agen.",
                          "The AI assistant will continue the conversation. You can still ask for an agent.")
    await audit(db, actor, "crm.return_to_ai", entity_type="conversation", entity_id=conv.id,
                conversation_id=conv.id, case_id=case.id if case else None)
    return conv


async def agent_message(db: AsyncSession, actor: Actor, conversation_id: str, content: str,
                        client_message_id: str | None = None) -> Any:
    _need(actor, Perm.CRM_REPLY)
    content = (content or "").strip()
    if not content:
        raise bad_request("Message is empty")
    if len(content) > convs.MAX_MESSAGE_CHARS:
        raise bad_request("Message too long")
    conv = await _load(db, conversation_id)
    if conv.status != ConversationStatus.HUMAN_ACTIVE:
        raise conflict("Take over the conversation before replying", "not_taken_over")
    _assert_owner(conv, actor)
    if client_message_id:
        from app.models import Message

        existing = (await db.execute(select(Message).where(
            Message.conversation_id == conv.id, Message.client_message_id == client_message_id))).scalar_one_or_none()
        if existing is not None:
            return existing
    msg = await convs.add_message(db, conv, role="agent", content=content, author_id=actor.id,
                                  author_name=_first(actor.name), client_message_id=client_message_id)
    case = await open_case_for_conversation(db, conv.id)
    if case is not None and case.first_response_at is None:
        case.first_response_at = datetime.now(UTC)
        # the workspace refetches the case on case.updated (first response / SLA fields changed)
        emit(db, "crm", {"type": "case.updated", "case_id": case.id, "conversation_id": conv.id,
                         "status": case.status, "first_response_at": convs.iso(case.first_response_at)})
    emit(db, "crm", {"type": "conversation.message", "conversation_id": conv.id, "status": conv.status,
                     "role": "agent", "preview": content[:140], "handler": conv.handler})
    await audit(db, actor, "crm.message_sent", entity_type="message", entity_id=msg.id, conversation_id=conv.id,
                case_id=case.id if case else None)
    return msg


async def request_info(db: AsyncSession, actor: Actor, conversation_id: str, content: str) -> Any:
    msg = await agent_message(db, actor, conversation_id, content)
    case = await open_case_for_conversation(db, conversation_id)
    if case is not None:
        case.status = CaseStatus.PENDING_CUSTOMER
        emit(db, "crm", {"type": "case.updated", "case_id": case.id, "conversation_id": conversation_id,
                         "status": case.status})
    return msg


async def resolve_case(db: AsyncSession, actor: Actor, case_id: str, *, code: str, note: str | None,
                       customer_message: str | None = None) -> Case:
    _need(actor, Perm.CASE_RESOLVE)
    if code not in RESOLUTION_CODES:
        raise bad_request(f"resolution_code must be one of {sorted(RESOLUTION_CODES)}")
    case = await db.get(Case, case_id)
    if case is None:
        raise not_found("Case")
    if case.status not in CaseStatus.ACTIVE:
        raise conflict("Case is already closed")
    conv = await db.get(Conversation, case.conversation_id) if case.conversation_id else None
    if conv is not None:
        _assert_owner(conv, actor)
        if customer_message and customer_message.strip():
            if conv.status != ConversationStatus.HUMAN_ACTIVE:
                conv.assigned_agent_id = actor.id
                await convs.set_status(db, conv, ConversationStatus.HUMAN_ACTIVE)
            await agent_message(db, actor, conv.id, customer_message)
    case.status = CaseStatus.RESOLVED
    case.resolution_code = code
    case.resolution_note = note
    case.resolved_at = datetime.now(UTC)
    if case.first_response_at is None:
        case.first_response_at = case.resolved_at
    if conv is not None:
        conv.pending_action = None
        await convs.set_status(db, conv, ConversationStatus.RESOLVED)
        await _system_message(db, conv, "Kasus Anda telah diselesaikan. Jika masih ada kendala, cukup balas pesan ini.",
                              "Your case has been resolved. If anything else comes up, just reply here.")
    await audit(db, actor, "case.resolved", entity_type="case", entity_id=case.id, case_id=case.id,
                conversation_id=case.conversation_id, order_id=case.order_id, reason=note,
                details={"resolution_code": code})
    emit(db, "crm", {"type": "case.updated", "case_id": case.id, "conversation_id": case.conversation_id,
                     "status": case.status})
    return case


async def escalate_case(db: AsyncSession, actor: Actor, case_id: str, *, priority: str | None, queue: str | None,
                        note: str) -> Case:
    _need(actor, Perm.CRM_REPLY)
    case = await db.get(Case, case_id)
    if case is None:
        raise not_found("Case")
    if priority and priority not in PRIORITY_ORDER:
        raise bad_request("invalid priority")
    if queue and queue not in QUEUES:  # the CRM queue filter only knows these
        raise bad_request(f"queue must be one of {list(QUEUES)}")
    before = {"priority": case.priority, "queue": case.queue}
    if priority:
        case.priority = priority
    if queue:
        case.queue = queue
        if queue in HUMAN_ONLY_QUEUES:
            case.allow_return_to_ai = False
    db.add(CaseNote(case_id=case.id, author_id=actor.id or "", author_name=actor.name or "", body=f"[Eskalasi] {note}"))
    if case.assigned_agent_id == actor.id and not actor.can(Perm.CRM_ASSIGN):
        case.assigned_agent_id = None  # hand back to the queue for a supervisor
        case.status = CaseStatus.OPEN
    await audit(db, actor, "case.escalated_by_agent", entity_type="case", entity_id=case.id, case_id=case.id,
                conversation_id=case.conversation_id, reason=note,
                details={"before": before, "after": {"priority": case.priority, "queue": case.queue}})
    emit(db, "crm", {"type": "conversation.escalated", "case_id": case.id, "conversation_id": case.conversation_id,
                     "priority": case.priority, "queue": case.queue, "reason": "agent_escalation", "created": False})
    return case


async def add_note(db: AsyncSession, actor: Actor, case_id: str, body: str) -> CaseNote:
    _need(actor, Perm.CRM_REPLY)
    case = await db.get(Case, case_id)
    if case is None:
        raise not_found("Case")
    note = CaseNote(case_id=case.id, author_id=actor.id or "", author_name=actor.name or "", body=body.strip()[:4000])
    db.add(note)
    await db.flush()
    if case.conversation_id:
        await convs.append_event(db, case.conversation_id, "case.note",
                                 {"note_id": note.id, "author_name": note.author_name, "body": note.body},
                                 audience="staff")
    await audit(db, actor, "case.note_added", entity_type="case", entity_id=case.id, case_id=case.id)
    return note


async def assign_case(db: AsyncSession, actor: Actor, case_id: str, agent_id: str) -> Case:
    _need(actor, Perm.CRM_ASSIGN)
    case = await db.get(Case, case_id)
    if case is None:
        raise not_found("Case")
    await assign(db, case, agent_id, by=actor)
    if case.conversation_id:
        conv = await db.get(Conversation, case.conversation_id)
        if conv is not None:
            conv.assigned_agent_id = agent_id
    await audit(db, actor, "case.assigned", entity_type="case", entity_id=case.id, case_id=case.id,
                details={"agent_id": agent_id})
    return case


async def run_agent_tool(db: AsyncSession, actor: Actor, conversation_id: str, tool: str,
                         args: dict[str, Any]) -> ToolResult:
    if tool not in AGENT_TOOLS:
        raise bad_request(f"Unknown or disallowed action '{tool}'")
    conv = await _load(db, conversation_id)
    case = await open_case_for_conversation(db, conv.id)
    ctx = ToolContext(db=db, actor=actor, conversation_id=conv.id, case_id=case.id if case else None,
                      internal={"case": case} if case else {})
    result = await executor.execute(tool, args, ctx)
    await convs.append_event(db, conv.id, "agent.action", {
        "tool": tool, "status": result.status, "agent_name": _first(actor.name),
        "summary": {k: v for k, v in (result.data or {}).items() if k in ("status", "amount", "refund_id", "order_id",
                                                                           "compensation_id")},
        "error": result.error}, audience="staff")
    return result
