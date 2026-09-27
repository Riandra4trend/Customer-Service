"""Cases and human escalation.

The escalation summary is built deterministically from the workflow's verified facts, so the CRM
always distinguishes *customer claims* from *verified system facts*. Gemini may only polish the
one-line issue statement.
"""

from __future__ import annotations

import secrets
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core import metrics
from app.core.actor import Actor
from app.models import Case, CaseAssignment, CaseStatus, Conversation, ConversationStatus
from app.realtime.outbox import emit
from app.services import conversations as convs
from app.services.audit import audit

PRIORITY_ORDER = {"urgent": 0, "high": 1, "medium": 2, "low": 3}

# Queues whose cases must stay with humans until resolved (no "Return to AI").
HUMAN_ONLY_QUEUES = {"fraud_review", "account_security", "legal_safety", "payment"}


@dataclass
class CaseSummary:
    issue: str
    order: str | None
    customer_claim: str
    verified_facts: list[str] = field(default_factory=list)
    relevant_policy: list[str] = field(default_factory=list)
    actions_taken: list[str] = field(default_factory=list)
    escalation_reason: str = ""
    recommended_next_step: str = ""
    sentiment: str | None = None
    language: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def new_case_reference() -> str:
    return f"CS-{secrets.token_hex(3).upper()}"


def serialize_case(c: Case, *, include_risk: bool = False) -> dict[str, Any]:
    now = datetime.now(UTC)
    data = {
        "id": c.id, "reference": c.reference, "conversation_id": c.conversation_id, "customer_id": c.customer_id,
        "order_id": c.order_id, "queue": c.queue, "priority": c.priority, "status": c.status, "intent": c.intent,
        "escalation_reason": c.escalation_reason, "escalation_detail": c.escalation_detail,
        "ai_summary": c.ai_summary, "sla_due_at": convs.iso(c.sla_due_at),
        "sla_breached": c.status in CaseStatus.ACTIVE and c.sla_due_at < now,
        "sla_minutes_left": int((c.sla_due_at - now).total_seconds() // 60),
        "assigned_agent_id": c.assigned_agent_id, "allow_return_to_ai": c.allow_return_to_ai,
        "resolution_code": c.resolution_code, "resolution_note": c.resolution_note,
        "created_at": convs.iso(c.created_at), "first_response_at": convs.iso(c.first_response_at),
        "resolved_at": convs.iso(c.resolved_at),
    }
    if include_risk:
        data["risk_context"] = c.risk_context
    return data


async def open_case_for_conversation(db: AsyncSession, conversation_id: str) -> Case | None:
    return (await db.execute(select(Case).where(
        Case.conversation_id == conversation_id, Case.status.in_(CaseStatus.ACTIVE))
        .order_by(Case.created_at.desc()).limit(1))).scalar_one_or_none()


async def escalate(
    db: AsyncSession, conv: Conversation, *, actor: Actor, reason: str, queue: str, priority: str,
    summary: CaseSummary, intent: str | None = None, order_id: str | None = None,
    risk_context: dict[str, Any] | None = None, detail: str | None = None,
) -> Case:
    """Create (or upgrade) the conversation's case, pause the AI, notify the CRM queue."""
    s = get_settings()
    now = datetime.now(UTC)
    case = await open_case_for_conversation(db, conv.id)
    if case is None:
        case = Case(
            reference=new_case_reference(), conversation_id=conv.id, customer_id=conv.customer_id,
            order_id=order_id or conv.current_order_id, queue=queue, priority=priority, intent=intent,
            escalation_reason=reason, escalation_detail=detail, ai_summary=summary.to_dict(),
            risk_context=risk_context, sla_due_at=now + timedelta(minutes=s.sla_minutes.get(priority, 240)),
            allow_return_to_ai=queue not in HUMAN_ONLY_QUEUES,
        )
        db.add(case)
        created = True
    else:
        created = False
        if PRIORITY_ORDER.get(priority, 3) < PRIORITY_ORDER.get(case.priority, 3):
            case.priority = priority
            case.sla_due_at = min(case.sla_due_at, now + timedelta(minutes=s.sla_minutes.get(priority, 240)))
        if queue in HUMAN_ONLY_QUEUES:
            case.queue = queue
            case.allow_return_to_ai = False
        case.ai_summary = summary.to_dict()
        case.escalation_reason = reason
        if risk_context:
            case.risk_context = risk_context
    await db.flush()

    conv.priority = case.priority
    if conv.status == ConversationStatus.AI_ACTIVE:
        await convs.set_status(db, conv, ConversationStatus.WAITING_FOR_AGENT, queue=case.queue)
    await convs.append_event(db, conv.id, "handoff", {
        "status": "waiting_for_agent", "queue": case.queue, "case_reference": case.reference})
    await audit(db, actor, "case.escalated", entity_type="case", entity_id=case.id, conversation_id=conv.id,
                case_id=case.id, order_id=case.order_id, reason=reason,
                details={"queue": case.queue, "priority": case.priority, "created": created})
    metrics.ESCALATIONS.labels(case.queue, reason).inc()
    emit(db, "crm", {"type": "conversation.escalated", "conversation_id": conv.id, "case_id": case.id,
                     "case_reference": case.reference, "priority": case.priority, "queue": case.queue,
                     "reason": reason, "created": created})
    return case


async def assign(db: AsyncSession, case: Case, agent_id: str, *, by: Actor) -> None:
    if case.assigned_agent_id == agent_id:
        return
    prev = (await db.execute(select(CaseAssignment).where(CaseAssignment.case_id == case.id,
                                                          CaseAssignment.unassigned_at.is_(None)))).scalars().all()
    for a in prev:
        a.unassigned_at = datetime.now(UTC)
    db.add(CaseAssignment(case_id=case.id, agent_id=agent_id, assigned_by=by.id))
    case.assigned_agent_id = agent_id
    if case.status == CaseStatus.OPEN:
        case.status = CaseStatus.ASSIGNED
    await db.flush()
    emit(db, "crm", {"type": "case.updated", "case_id": case.id, "conversation_id": case.conversation_id,
                     "assigned_agent_id": agent_id, "status": case.status})
