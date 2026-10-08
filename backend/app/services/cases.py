"""Cases and human escalation.

The escalation summary is built deterministically from the workflow's verified facts, so the CRM
always distinguishes *customer claims* from *verified system facts*. Gemini may only polish the
one-line issue statement.
"""

from __future__ import annotations

import math
import secrets
from collections.abc import Iterable
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core import metrics
from app.core.actor import Actor
from app.models import Case, CaseAssignment, CaseStatus, Conversation, ConversationStatus
from app.realtime.outbox import emit
from app.services import conversations as convs
from app.services.audit import audit

PRIORITY_ORDER = {"urgent": 0, "high": 1, "medium": 2, "low": 3}
QUEUES = ("general", "refund", "delivery", "payment", "voucher", "fraud_review", "account_security", "complaints",
          "legal_safety")

# Queues whose cases must stay with humans until resolved (no "Return to AI").
HUMAN_ONLY_QUEUES = {"fraud_review", "account_security", "legal_safety", "payment"}

# SLA states (mirrors the CRM client: amber once 15 minutes or a quarter of the SLA window remain).
SLA_STATES = ("breached", "due_soon", "on_track", "none")
SLA_SOON = timedelta(minutes=15)

# Human agents work every day 06.00-24.00 WIB (UTC+7, no daylight saving); the AI answers around the clock.
WIB = timedelta(hours=7)
CS_OPEN_HOUR_WIB = 6
CS_HOURS_LABEL = "06.00-24.00 WIB"
# Rough handling time per conversation ahead in the queue, used for the customer's wait estimate.
WAIT_MINUTES_PER_POSITION = 4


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


def sla_state(c: Case | None, now: datetime | None = None) -> str:
    """breached | due_soon | on_track for an active case, ``none`` otherwise."""
    if c is None or c.status not in CaseStatus.ACTIVE or c.sla_due_at is None:
        return "none"
    now = now or datetime.now(UTC)
    left = c.sla_due_at - now
    if left <= timedelta(0):
        return "breached"
    window = max(timedelta(0), c.sla_due_at - c.created_at) if c.created_at else timedelta(0)
    return "due_soon" if left <= SLA_SOON or (window > timedelta(0) and left <= window / 4) else "on_track"


def serialize_case(c: Case, *, include_risk: bool = False) -> dict[str, Any]:
    now = datetime.now(UTC)
    data = {
        "id": c.id, "reference": c.reference, "conversation_id": c.conversation_id, "customer_id": c.customer_id,
        "order_id": c.order_id, "queue": c.queue, "priority": c.priority, "status": c.status, "intent": c.intent,
        "escalation_reason": c.escalation_reason, "escalation_detail": c.escalation_detail,
        "ai_summary": c.ai_summary, "sla_due_at": convs.iso(c.sla_due_at),
        "sla_breached": c.status in CaseStatus.ACTIVE and c.sla_due_at < now,
        "sla_state": sla_state(c, now),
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


# ------------------------------------------------------------------------------------------------
# Waiting queue (customer view): position, estimated wait, CS hours
# ------------------------------------------------------------------------------------------------
def cs_hours(now: datetime | None = None) -> tuple[bool, datetime | None]:
    """(agents on shift now, next opening time in UTC when they are not)."""
    now = now or datetime.now(UTC)
    local = now + WIB
    if local.hour >= CS_OPEN_HOUR_WIB:
        return True, None
    return False, local.replace(hour=CS_OPEN_HOUR_WIB, minute=0, second=0, microsecond=0) - WIB


@dataclass
class QueueStatus:
    """Where a WAITING_FOR_AGENT conversation stands. Never carries the queue name or priority."""

    position: int
    eta_minutes: int
    cs_hours_open: bool
    cs_opens_at: datetime | None
    case_reference: str | None = None

    def public(self) -> dict[str, Any]:
        return {"queue_position": self.position, "eta_minutes": self.eta_minutes,
                "cs_hours_open": self.cs_hours_open, "cs_opens_at": convs.iso(self.cs_opens_at),
                "cs_hours": CS_HOURS_LABEL}


_NO_QUEUE = {"queue_position": None, "eta_minutes": None, "cs_hours_open": None, "cs_opens_at": None,
             "cs_hours": CS_HOURS_LABEL}


def no_queue() -> dict[str, Any]:
    """The queue fields of a conversation that is not waiting for an agent."""
    return dict(_NO_QUEUE)


def _pickup_key(case: Case | None, priority: str, last_activity: datetime) -> tuple[int, datetime, datetime]:
    """Agents pick waiting conversations in the CRM's urgency order: priority, SLA due time, age."""
    if case is not None:
        return PRIORITY_ORDER.get(case.priority, 3), case.sla_due_at, case.created_at
    return PRIORITY_ORDER.get(priority, 3), datetime.max.replace(tzinfo=UTC), last_activity


async def waiting_queue(db: AsyncSession) -> list[tuple[str, Case | None]]:
    """Every WAITING_FOR_AGENT conversation in pickup order, with its most urgent active case (one query)."""
    rows = (await db.execute(
        select(Conversation.id, Conversation.priority, Conversation.last_activity_at, Case)
        .outerjoin(Case, and_(Case.conversation_id == Conversation.id, Case.status.in_(CaseStatus.ACTIVE)))
        .where(Conversation.status == ConversationStatus.WAITING_FOR_AGENT))).all()
    best: dict[str, tuple[tuple[int, datetime, datetime], Case | None]] = {}
    for conv_id, priority, last_activity, case in rows:
        key = _pickup_key(case, priority, last_activity)
        if conv_id not in best or key < best[conv_id][0]:
            best[conv_id] = (key, case)
    return [(cid, case) for cid, (_, case) in sorted(best.items(), key=lambda kv: kv[1][0])]


def estimate_wait_minutes(position: int, case: Case | None, now: datetime) -> int:
    """About WAIT_MINUTES_PER_POSITION per conversation ahead, never beyond the case's SLA due time while agents
    are on shift; outside CS hours the wait starts when the shift opens."""
    eta = position * WAIT_MINUTES_PER_POSITION
    is_open, opens_at = cs_hours(now)
    if not is_open and opens_at is not None:
        return eta + math.ceil((opens_at - now).total_seconds() / 60)
    if case is not None:
        left = math.ceil((case.sla_due_at - now).total_seconds() / 60)
        if left > 0:
            eta = min(eta, left)
    return max(1, eta)


async def queue_statuses(db: AsyncSession, conversation_ids: Iterable[str],
                         now: datetime | None = None) -> dict[str, QueueStatus]:
    """QueueStatus for those of ``conversation_ids`` that are waiting for an agent."""
    wanted = set(conversation_ids)
    if not wanted:
        return {}
    now = now or datetime.now(UTC)
    is_open, opens_at = cs_hours(now)
    out: dict[str, QueueStatus] = {}
    for index, (cid, case) in enumerate(await waiting_queue(db), start=1):
        if cid in wanted:
            out[cid] = QueueStatus(position=index, eta_minutes=estimate_wait_minutes(index, case, now),
                                   cs_hours_open=is_open, cs_opens_at=opens_at,
                                   case_reference=case.reference if case else None)
    return out


async def queue_status(db: AsyncSession, conv: Conversation, now: datetime | None = None) -> QueueStatus | None:
    if conv.status != ConversationStatus.WAITING_FOR_AGENT:
        return None
    return (await queue_statuses(db, [conv.id], now)).get(conv.id)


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
    waiting = await queue_status(db, conv)
    await convs.append_event(db, conv.id, "handoff", {
        "status": "waiting_for_agent", "queue": case.queue, "case_reference": case.reference,
        **(waiting.public() if waiting else no_queue())})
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
