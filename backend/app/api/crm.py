"""CRM API for customer-service agents and supervisors."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import actor_of, require
from app.config import get_settings
from app.core.errors import not_found
from app.core.pii import mask_email, mask_phone
from app.core.ratelimit import rate_limiter
from app.core.rbac import Perm, Role
from app.core.security import Principal
from app.db.session import get_db
from app.domain import commerce, policy
from app.models import (
    AssistEvent,
    AuditLog,
    Case,
    CaseNote,
    CaseStatus,
    Conversation,
    ConversationStatus,
    Courier,
    CourierKind,
    Customer,
    Order,
    Refund,
    User,
    Vertical,
)
from app.services import assist as assist_svc
from app.services import conversations as convs
from app.services import crm as crm_svc
from app.services import crm_queue, shop
from app.services.cases import PRIORITY_ORDER, serialize_case, sla_state

router = APIRouter(prefix="/api/crm", tags=["crm"])

# Legacy single-select views (unknown values fall back to "all"); the refinements are strict instead.
QUEUE_FILTERS = {"all", "ai_active", "human_active", "waiting", "escalated", "resolved", "high_priority", "payment",
                 "refund", "delivery", "fraud_review", "mine"}
QUEUE_SCAN_LIMIT = 2000  # conversations considered per request (most recent activity first)
QUEUE_PAGE_LIMIT = 200  # rows returned


# ------------------------------------------------------------------------------------------------
# Queue
# ------------------------------------------------------------------------------------------------
@router.get("/queue")
async def queue(filter: str = Query("all"), q: str | None = Query(None, max_length=80),
                queues: str | None = Query(None, alias="queue", max_length=300),
                priority: str | None = Query(None, max_length=100), sla: str | None = Query(None, max_length=100),
                assignee: str | None = Query(None, max_length=300),
                case_status: str | None = Query(None, max_length=200),
                intent: str | None = Query(None, max_length=600), vertical: str | None = Query(None, max_length=60),
                days: str | None = Query(None, max_length=6),
                principal: Principal = Depends(require(Perm.CRM_READ)), db: AsyncSession = Depends(get_db)):
    """Conversations of the last ``days`` days for the CRM queue.

    ``filter`` (legacy view) and ``q`` select the base set; the optional refinements (queue, priority, sla,
    assignee, case_status, intent, vertical — CSV, AND-ed) narrow it. ``total`` counts matches before the
    200-row cap; ``facets`` and ``counts`` are computed over the base set, so option counts don't collapse.
    """
    flt = filter if filter in QUEUE_FILTERS else "all"
    ref = crm_queue.parse_refinements(queue=queues, priority=priority, sla=sla, assignee=assignee,
                                      case_status=case_status, intent=intent, vertical=vertical, days=days)
    now = datetime.now(UTC)
    stmt = (select(Conversation, Customer.name).join(Customer, Customer.id == Conversation.customer_id)
            .where(Conversation.last_activity_at >= now - timedelta(days=ref.days)))
    status_map = {"ai_active": [ConversationStatus.AI_ACTIVE], "human_active": [ConversationStatus.HUMAN_ACTIVE],
                  "waiting": [ConversationStatus.WAITING_FOR_AGENT],
                  "resolved": [ConversationStatus.RESOLVED, ConversationStatus.CLOSED]}
    if flt in status_map:
        stmt = stmt.where(Conversation.status.in_(status_map[flt]))
    if flt == "mine":
        stmt = stmt.where(Conversation.assigned_agent_id == principal.user_id)
    if q and q.strip():
        pattern, ref_pattern = crm_queue.like(q), crm_queue.like(crm_queue.case_reference_text(q))
        by_case = select(Case.conversation_id).where(Case.conversation_id.is_not(None), or_(
            Case.reference.ilike(ref_pattern, escape="\\"), Case.order_id.ilike(pattern, escape="\\")))
        stmt = stmt.where(or_(Customer.name.ilike(pattern, escape="\\"), Conversation.id.ilike(pattern, escape="\\"),
                              Conversation.current_order_id.ilike(pattern, escape="\\"),
                              Conversation.customer_id.ilike(pattern, escape="\\"), Conversation.id.in_(by_case)))
    rows = (await db.execute(stmt.order_by(Conversation.last_activity_at.desc()).limit(QUEUE_SCAN_LIMIT + 1))).all()
    truncated = len(rows) > QUEUE_SCAN_LIMIT
    rows = rows[:QUEUE_SCAN_LIMIT]
    conv_ids = [c.id for c, _ in rows]
    cases: dict[str, Case] = {}
    if conv_ids:
        for case in (await db.execute(select(Case).where(Case.conversation_id.in_(conv_ids))
                                      .order_by(Case.created_at))).scalars():
            cases[case.conversation_id or ""] = case  # latest wins
    order_of = {conv.id: (cases[conv.id].order_id if conv.id in cases and cases[conv.id].order_id
                          else conv.current_order_id) for conv, _ in rows}
    verticals = await _order_verticals(db, {o for o in order_of.values() if o})

    base: list[tuple[crm_queue.QueueRow, str]] = []
    for conv, customer_name in rows:
        case = cases.get(conv.id)
        active_case = case if case and case.status in CaseStatus.ACTIVE else None
        if flt == "escalated" and not active_case:
            continue
        if flt == "high_priority" and not (active_case and active_case.priority in ("urgent", "high")):
            continue
        if flt in ("payment", "refund", "delivery", "fraud_review") and not (case and case.queue == flt):
            continue
        order_id = order_of[conv.id]
        base.append((crm_queue.QueueRow(
            conversation=conv, case=case, active_case=active_case,
            priority=active_case.priority if active_case else conv.priority, sla=sla_state(case, now),
            vertical=(verticals.get(order_id) or shop.DEFAULT_VERTICAL) if order_id else None), customer_name))

    def urgency(entry: tuple[crm_queue.QueueRow, str]) -> tuple[int, int, float, float]:
        row = entry[0]
        active = row.active_case
        return (0 if active else 1, PRIORITY_ORDER.get(row.priority, 3) if active else 9,
                active.sla_due_at.timestamp() if active else 0.0, -row.conversation.last_activity_at.timestamp())

    matched = sorted((e for e in base if crm_queue.matches(e[0], ref, principal.user_id)), key=urgency)
    page = matched[:QUEUE_PAGE_LIMIT]
    last_msgs = await convs.last_messages(db, [row.conversation.id for row, _ in page])
    items = []
    for row, customer_name in page:
        conv = row.conversation
        items.append({
            "conversation_id": conv.id, "customer": {"id": conv.customer_id, "name": customer_name},
            "intent": conv.primary_intent, "priority": row.priority,
            "status": conv.status, "handler": conv.handler, "order_id": conv.current_order_id,
            "vertical": row.vertical, "assigned_agent_id": conv.assigned_agent_id,
            "created_at": convs.iso(conv.created_at), "last_activity_at": convs.iso(conv.last_activity_at),
            "last_message": (last_msgs.get(conv.id) or {}).get("content", ""), "sentiment": conv.sentiment,
            "csat_score": conv.csat_score,
            "case": serialize_case(row.case) if row.case else None,
        })
    rows_only = [row for row, _ in base]
    counts = {
        "escalated": sum(1 for r in rows_only if r.active_case is not None),
        "waiting": sum(1 for r in rows_only if r.conversation.status == ConversationStatus.WAITING_FOR_AGENT),
        "human_active": sum(1 for r in rows_only if r.conversation.status == ConversationStatus.HUMAN_ACTIVE),
        "ai_active": sum(1 for r in rows_only if r.conversation.status == ConversationStatus.AI_ACTIVE),
        "sla_breached": sum(1 for r in rows_only if r.sla == "breached"),
    }
    return {"items": items, "counts": counts, "filter": flt, "total": len(matched),
            "facets": crm_queue.facets(rows_only, principal.user_id), "applied": ref.applied(),
            "truncated": truncated}


async def _order_verticals(db: AsyncSession, order_ids: set[str]) -> dict[str, str | None]:
    """Vertical per order id (orders without a vertical column are all MARKET)."""
    if not order_ids or not hasattr(Order, "vertical"):
        return {}
    column = Order.vertical
    return dict((await db.execute(select(Order.id, column).where(Order.id.in_(sorted(order_ids))))).tuples().all())


# ------------------------------------------------------------------------------------------------
# Conversation detail
# ------------------------------------------------------------------------------------------------
@router.get("/conversations/{conversation_id}")
async def conversation_detail(conversation_id: str, principal: Principal = Depends(require(Perm.CRM_READ)),
                              db: AsyncSession = Depends(get_db)):
    conv = await db.get(Conversation, conversation_id)
    if conv is None:
        raise not_found("Conversation")
    messages = await convs.list_messages(db, conv.id, limit=300)
    case = (await db.execute(select(Case).where(Case.conversation_id == conv.id)
                             .order_by(Case.created_at.desc()).limit(1))).scalar_one_or_none()
    notes = []
    if case is not None:
        notes = [{"id": n.id, "author_name": n.author_name, "body": n.body, "created_at": convs.iso(n.created_at)}
                 for n in (await db.execute(select(CaseNote).where(CaseNote.case_id == case.id)
                                            .order_by(CaseNote.created_at))).scalars()]
    events = await convs.events_after(db, conv.id, 0, staff=True, limit=1000)
    timeline = [e for e in events if e["type"] in ("tool.completed", "retrieval", "handoff", "conversation.status",
                                                    "agent.action", "case.note")]
    agent = await db.get(User, conv.assigned_agent_id) if conv.assigned_agent_id else None
    return {
        "conversation": convs.serialize_conversation(conv, staff=True) | {
            "assigned_agent_name": agent.name if agent else None},
        "messages": [convs.serialize_message(m) for m in messages],
        "case": serialize_case(case, include_risk=principal.can(Perm.RISK_VIEW)) if case else None,
        "notes": notes, "timeline": timeline[-200:],
        "can": {"reply": principal.can(Perm.CRM_REPLY), "takeover": principal.can(Perm.CRM_TAKEOVER),
                "resolve": principal.can(Perm.CASE_RESOLVE), "refund": principal.can(Perm.REFUND_CREATE),
                "approve_refund": principal.can(Perm.REFUND_APPROVE), "cancel": principal.can(Perm.ORDER_CANCEL),
                "compensate": principal.can(Perm.COMPENSATION_APPROVE), "assign": principal.can(Perm.CRM_ASSIGN),
                "override": principal.can(Perm.CLAIM_DECIDE)},
    }


@router.get("/conversations/{conversation_id}/events")
async def conversation_events(conversation_id: str, after_seq: int = 0,
                              principal: Principal = Depends(require(Perm.CRM_READ)),
                              db: AsyncSession = Depends(get_db)):
    return {"events": await convs.events_after(db, conversation_id, after_seq, staff=True)}


class TextIn(BaseModel):
    content: str = Field(min_length=1, max_length=4000)
    client_message_id: str | None = Field(default=None, max_length=80)
    assist: str | None = Field(default=None, pattern="^(accepted|edited)$")


@router.post("/conversations/{conversation_id}/takeover")
async def takeover(conversation_id: str, principal: Principal = Depends(require(Perm.CRM_TAKEOVER)),
                   db: AsyncSession = Depends(get_db)):
    conv, case = await crm_svc.takeover(db, actor_of(principal), conversation_id)
    return {"conversation": convs.serialize_conversation(conv, staff=True), "case": serialize_case(case)}


@router.post("/conversations/{conversation_id}/return-to-ai")
async def return_to_ai(conversation_id: str, principal: Principal = Depends(require(Perm.CRM_TAKEOVER)),
                       db: AsyncSession = Depends(get_db)):
    conv = await crm_svc.return_to_ai(db, actor_of(principal), conversation_id)
    return {"conversation": convs.serialize_conversation(conv, staff=True)}


@router.post("/conversations/{conversation_id}/messages")
async def send_message(conversation_id: str, body: TextIn, principal: Principal = Depends(require(Perm.CRM_REPLY)),
                       db: AsyncSession = Depends(get_db)):
    msg = await crm_svc.agent_message(db, actor_of(principal), conversation_id, body.content, body.client_message_id)
    if body.assist:
        db.add(AssistEvent(conversation_id=conversation_id, agent_id=principal.user_id, kind="suggested_reply",
                           action=body.assist, content=body.content))
    return {"message": convs.serialize_message(msg)}


@router.post("/conversations/{conversation_id}/request-info")
async def request_info(conversation_id: str, body: TextIn, principal: Principal = Depends(require(Perm.CRM_REPLY)),
                       db: AsyncSession = Depends(get_db)):
    msg = await crm_svc.request_info(db, actor_of(principal), conversation_id, body.content)
    return {"message": convs.serialize_message(msg)}


class ActionIn(BaseModel):
    tool: str = Field(max_length=60)
    args: dict[str, Any] = Field(default_factory=dict)


@router.post("/conversations/{conversation_id}/actions")
async def run_action(conversation_id: str, body: ActionIn, principal: Principal = Depends(require(Perm.CRM_READ)),
                     db: AsyncSession = Depends(get_db)):
    result = await crm_svc.run_agent_tool(db, actor_of(principal), conversation_id, body.tool, body.args)
    return {"status": result.status, "ok": result.ok, "data": result.data, "error": result.error,
            "call_id": result.call_id}


@router.post("/conversations/{conversation_id}/assist")
async def assist(conversation_id: str, principal: Principal = Depends(require(Perm.CRM_READ)),
                 db: AsyncSession = Depends(get_db)):
    await rate_limiter.enforce(f"assist:{principal.user_id}", get_settings().rate_limit_assist_per_minute)
    return await assist_svc.generate_assist(db, actor_of(principal), conversation_id)


class AssistFeedbackIn(BaseModel):
    kind: str = Field(default="suggested_reply", max_length=30)
    action: str = Field(pattern="^(accepted|edited|regenerated|ignored)$")


@router.post("/conversations/{conversation_id}/assist/feedback")
async def assist_feedback(conversation_id: str, body: AssistFeedbackIn,
                          principal: Principal = Depends(require(Perm.CRM_READ)), db: AsyncSession = Depends(get_db)):
    db.add(AssistEvent(conversation_id=conversation_id, agent_id=principal.user_id, kind=body.kind, action=body.action))
    return {"ok": True}


# ------------------------------------------------------------------------------------------------
# Cases
# ------------------------------------------------------------------------------------------------
class ResolveIn(BaseModel):
    resolution_code: str
    note: str | None = Field(default=None, max_length=2000)
    customer_message: str | None = Field(default=None, max_length=4000)


@router.post("/cases/{case_id}/resolve")
async def resolve(case_id: str, body: ResolveIn, principal: Principal = Depends(require(Perm.CASE_RESOLVE)),
                  db: AsyncSession = Depends(get_db)):
    case = await crm_svc.resolve_case(db, actor_of(principal), case_id, code=body.resolution_code, note=body.note,
                                      customer_message=body.customer_message)
    return {"case": serialize_case(case)}


class RejectIn(BaseModel):
    reason: str = Field(min_length=3, max_length=1000)
    customer_message: str = Field(min_length=3, max_length=4000)


@router.post("/cases/{case_id}/reject-claim")
async def reject_claim(case_id: str, body: RejectIn, principal: Principal = Depends(require(Perm.CASE_RESOLVE)),
                       db: AsyncSession = Depends(get_db)):
    case = await crm_svc.resolve_case(db, actor_of(principal), case_id, code="CLAIM_REJECTED", note=body.reason,
                                      customer_message=body.customer_message)
    return {"case": serialize_case(case)}


class EscalateIn(BaseModel):
    note: str = Field(min_length=3, max_length=2000)
    priority: str | None = None
    queue: str | None = Field(default=None, max_length=30)


@router.post("/cases/{case_id}/escalate")
async def escalate_case(case_id: str, body: EscalateIn, principal: Principal = Depends(require(Perm.CRM_REPLY)),
                        db: AsyncSession = Depends(get_db)):
    case = await crm_svc.escalate_case(db, actor_of(principal), case_id, priority=body.priority, queue=body.queue,
                                       note=body.note)
    return {"case": serialize_case(case)}


class NoteIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


@router.post("/cases/{case_id}/notes")
async def add_note(case_id: str, body: NoteIn, principal: Principal = Depends(require(Perm.CRM_REPLY)),
                   db: AsyncSession = Depends(get_db)):
    note = await crm_svc.add_note(db, actor_of(principal), case_id, body.body)
    return {"note": {"id": note.id, "author_name": note.author_name, "body": note.body,
                     "created_at": convs.iso(note.created_at)}}


class AssignIn(BaseModel):
    agent_id: str


@router.post("/cases/{case_id}/assign")
async def assign_case(case_id: str, body: AssignIn, principal: Principal = Depends(require(Perm.CRM_ASSIGN)),
                      db: AsyncSession = Depends(get_db)):
    case = await crm_svc.assign_case(db, actor_of(principal), case_id, body.agent_id)
    return {"case": serialize_case(case)}


@router.get("/cases/{case_id}/audit")
async def case_audit(case_id: str, principal: Principal = Depends(require(Perm.CRM_READ)),
                     db: AsyncSession = Depends(get_db)):
    case = await db.get(Case, case_id)
    if case is None:
        raise not_found("Case")
    rows = (await db.execute(select(AuditLog).where(or_(
        AuditLog.case_id == case.id, AuditLog.conversation_id == case.conversation_id))
        .order_by(AuditLog.occurred_at.desc()).limit(200))).scalars().all()
    return {"entries": [_audit_row(a) for a in rows]}


def _audit_row(a: AuditLog) -> dict[str, Any]:
    return {"id": a.id, "at": convs.iso(a.occurred_at), "actor_type": a.actor_type, "actor_id": a.actor_id,
            "actor_role": a.actor_role, "action": a.action, "entity_type": a.entity_type, "entity_id": a.entity_id,
            "order_id": a.order_id, "amount": a.amount, "reason": a.reason, "policy_version": a.policy_version,
            "result": a.result, "idempotency_key": a.idempotency_key, "authorization": a.authorization}


@router.get("/agents")
async def agents(principal: Principal = Depends(require(Perm.CRM_READ)), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(User).where(User.role.in_([Role.CUSTOMER_SERVICE_AGENT, Role.SUPERVISOR]),
                                                User.is_active.is_(True)))).scalars().all()
    return {"agents": [{"id": u.id, "name": u.name, "role": u.role} for u in rows]}


@router.get("/refunds/pending")
async def pending_refunds(principal: Principal = Depends(require(Perm.REFUND_APPROVE)),
                          db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(Refund).where(Refund.status == "PENDING_APPROVAL")
                             .order_by(Refund.created_at))).scalars().all()
    names = dict((await db.execute(select(Customer.id, Customer.name).where(
        Customer.id.in_({r.customer_id for r in rows})))).tuples().all()) if rows else {}
    refs = dict((await db.execute(select(Case.id, Case.reference).where(
        Case.id.in_({r.case_id for r in rows if r.case_id})))).tuples().all()) if rows else {}
    return {"refunds": [{"refund_id": r.id, "order_id": r.order_id, "customer_id": r.customer_id,
                         "customer_name": names.get(r.customer_id), "amount": r.amount, "reason_code": r.reason_code,
                         "method": r.method, "items": r.items or [], "requested_by": r.requested_by_id,
                         "requested_by_type": r.requested_by_type, "policy_version": r.policy_version,
                         "conversation_id": r.conversation_id, "case_reference": refs.get(r.case_id or ""),
                         "created_at": convs.iso(r.created_at)} for r in rows]}


# ------------------------------------------------------------------------------------------------
# Customer profile & order context
# ------------------------------------------------------------------------------------------------
def _driver(courier: Courier, pii: bool) -> dict[str, Any]:
    """A food delivery driver for staff (full name; the phone is masked without customer:pii)."""
    return {"id": courier.id, "name": courier.name, "vehicle": courier.vehicle, "plate": courier.plate,
            "city": courier.city, "phone": courier.phone if pii else mask_phone(courier.phone),
            "rating": courier.rating}


@router.get("/customers/{customer_id}")
async def customer_profile(customer_id: str, principal: Principal = Depends(require(Perm.CUSTOMER_READ)),
                           db: AsyncSession = Depends(get_db)):
    customer = await db.get(Customer, customer_id)
    if customer is None:
        raise not_found("Customer")
    pii = principal.can(Perm.CUSTOMER_PII)
    stats = await commerce.customer_stats(db, customer)
    by_vertical = {v: await commerce.customer_stats(db, customer, vertical=v) for v in Vertical.ALL}
    orders = await commerce.list_orders(db, customer.id, limit=10)
    merchants = await commerce.get_merchants(db, (o.merchant_id for o in orders))
    couriers = await commerce.get_couriers(db, (o.courier_id for o in orders))
    order_rows = []
    for o in orders:
        m = merchants.get(o.merchant_id)
        c = couriers.get(o.courier_id or "")
        food = shop.order_vertical(o) == Vertical.FOOD
        order_rows.append({"order_id": o.id, "merchant": m.name if m else "", "status": o.status, "total": o.total,
                           "placed_at": convs.iso(o.placed_at), "vertical": shop.order_vertical(o),
                           "merchant_badge": m.badge if m else None, "tracking_number": o.tracking_number,
                           "cuisine": m.cuisine if m and food else None, "eta_at": convs.iso(o.eta_at),
                           "simulated": bool(o.simulated), "item_count": sum(i.quantity for i in o.items),
                           # market: logistics company + service; food: the driver (staff see the full name)
                           "courier": {"name": c.name, "service": c.service}
                           if c is not None and c.kind != CourierKind.DRIVER else None,
                           "driver": _driver(c, pii) if c is not None and c.kind == CourierKind.DRIVER else None})
    refunds = await commerce.get_refunds_for_customer(db, customer.id, limit=10)
    cases = await commerce.get_previous_cases(db, customer.id, limit=10)
    conversations = (await db.execute(select(Conversation).where(Conversation.customer_id == customer.id)
                                      .order_by(Conversation.last_activity_at.desc()).limit(10))).scalars().all()
    data: dict[str, Any] = {
        "customer": {"id": customer.id, "name": customer.name,
                     "email": customer.email if pii else mask_email(customer.email),
                     "phone": customer.phone if pii else mask_phone(customer.phone), "pii_masked": not pii,
                     "account_status": customer.account_status, "tier": customer.tier, "city": customer.city,
                     "member_since": convs.iso(customer.joined_at), "language": customer.language},
        "stats": {"order_count": stats.order_count, "refunds_30d": stats.refunds_30d_count,
                  "refund_amount_30d": stats.refunds_30d_amount, "open_cases": stats.open_cases,
                  "by_vertical": {v: {"order_count": st.order_count, "delivered_count": st.delivered_count,
                                      "refunds_30d": st.refunds_30d_count, "refund_amount_30d": st.refunds_30d_amount,
                                      "claims_90d": st.disputes_90d}
                                  for v, st in by_vertical.items()}},
        "recent_orders": order_rows,
        "refunds": [{"refund_id": r.id, "order_id": r.order_id, "amount": r.amount, "status": r.status,
                     "reason_code": r.reason_code, "created_at": convs.iso(r.created_at)} for r in refunds],
        "cases": [{"id": c.id, "reference": c.reference, "status": c.status, "queue": c.queue, "priority": c.priority,
                   "created_at": convs.iso(c.created_at), "issue": (c.ai_summary or {}).get("issue")} for c in cases],
        "conversations": [{"id": c.id, "status": c.status, "intent": c.primary_intent,
                           "last_activity_at": convs.iso(c.last_activity_at)} for c in conversations],
    }
    if principal.can(Perm.RISK_VIEW):
        data["risk"] = {"disputes_90d": stats.disputes_90d, "open_fraud_reviews": stats.open_fraud_reviews,
                        "failed_payments_7d": stats.failed_payments_7d, "account_age_days": stats.account_age_days}
    return data


@router.get("/orders/{order_id}")
async def order_detail(order_id: str, principal: Principal = Depends(require(Perm.ORDER_READ)),
                       db: AsyncSession = Depends(get_db)):
    order = await commerce.get_order(db, order_id)
    if order is None:
        raise not_found("Order")
    merchant = await commerce.get_merchant(db, order.merchant_id)
    courier = await commerce.get_courier(db, order.courier_id)
    evidence = await commerce.get_delivery_evidence(db, order.id)
    payments = await commerce.get_payments_for_order(db, order.id)
    refunds = await commerce.get_refunds_for_order(db, order.id)
    claimed = commerce.claimed_quantities_from(order, refunds)
    pii = principal.can(Perm.CUSTOMER_PII)
    vertical = shop.order_vertical(order)
    refund_rules = await policy.load_rules_for(db, "refund", vertical)
    cancel_rules = await policy.load_rules_for(db, "cancellation", vertical)
    now = commerce.now_utc()
    return {
        "order_id": order.id, "customer_id": order.customer_id, "status": order.status,
        "vertical": vertical, "simulated": bool(order.simulated), "client_request_id": order.client_request_id,
        # restaurants add cuisine, preparation time, the (static demo) distance and opening hours
        "merchant": {"id": merchant.id, "name": merchant.name, "city": merchant.city, "badge": merchant.badge,
                     "phone": merchant.phone, "vertical": shop.merchant_vertical(merchant),
                     "cuisine": merchant.cuisine, "prep_minutes": merchant.prep_minutes,
                     "distance_km": merchant.distance_km, "open_hours": merchant.open_hours} if merchant else None,
        # food: the assigned driver (null until assigned); the phone is masked without customer:pii
        "driver": _driver(courier, pii) if courier is not None and courier.kind == CourierKind.DRIVER else None,
        "eta_minutes_remaining": shop.eta_minutes(order, now) if vertical == Vertical.FOOD else None,
        # rule sets that apply to this order (food orders: refund_food / cancellation_food)
        "policy": {"refund": refund_rules.label, "cancellation": cancel_rules.label,
                   "claim_window_hours": dict(refund_rules.rules.get("claim_window_hours") or {}),
                   "cancellation_decision": policy.evaluate_cancellation(order, cancel_rules, now).decision_code},
        # A logistics company (code + service level; the tracking number is on the order) or, for food orders,
        # a driver (vehicle + plate). The phone is the courier's hotline / the driver's number, masked without PII.
        "courier": {"id": courier.id, "name": courier.name, "code": courier.code, "service": courier.service,
                    "kind": getattr(courier, "kind", None) or "LOGISTICS",
                    "vehicle": getattr(courier, "vehicle", None), "plate": getattr(courier, "plate", None),
                    "phone": courier.phone if pii else mask_phone(courier.phone), "rating": courier.rating}
        if courier else None,
        "tracking_number": order.tracking_number,
        "items": [{"item_id": i.id, "position": i.position, "name": i.name, "variant": i.variant, "sku": i.sku,
                   "category": i.category, "product_id": getattr(i, "product_id", None), "quantity": i.quantity,
                   "unit_price": i.unit_price, "amount": i.unit_price * i.quantity, "notes": i.notes,
                   "claimed_quantity": claimed.get(i.id, 0)} for i in order.items],
        "subtotal": order.subtotal, "delivery_fee": order.delivery_fee, "service_fee": order.service_fee,
        "discount": order.discount, "shipping_discount": order.shipping_discount, "total": order.total,
        "voucher_code": order.voucher_code, "payment_method": order.payment_method,
        "placed_at": convs.iso(order.placed_at), "payment_due_at": convs.iso(order.payment_due_at),
        "shipped_at": convs.iso(order.shipped_at), "eta_at": convs.iso(order.eta_at),
        "delivered_at": convs.iso(order.delivered_at), "completed_at": convs.iso(order.completed_at),
        "cancelled_at": convs.iso(order.cancelled_at), "cancellation_reason": order.cancellation_reason,
        "delivery_address": order.delivery_address, "notes": order.notes,
        "timeline": [{"at": convs.iso(e.occurred_at), "event": e.event_type, "description": e.description,
                      "actor": e.actor} for e in order.events],
        "payments": [{"payment_id": p.id, "amount": p.amount, "method": p.method, "status": p.status,
                      "va_number": p.va_number, "captured_at": convs.iso(p.captured_at),
                      "refunded_amount": p.refunded_amount} for p in payments],
        "refunds": [{"refund_id": r.id, "amount": r.amount, "status": r.status, "reason_code": r.reason_code,
                     "method": r.method, "items": r.items or [], "requested_by_type": r.requested_by_type,
                     "policy_version": r.policy_version, "conversation_id": r.conversation_id,
                     "created_at": convs.iso(r.created_at), "processed_at": convs.iso(r.processed_at)}
                    for r in refunds],
        "delivery_evidence": {"photo_available": evidence.photo_available, "photo_ref": evidence.photo_ref,
                              "distance_from_address_m": evidence.distance_from_address_m,
                              "recipient_confirmed": evidence.recipient_confirmed,
                              "recipient_name": evidence.recipient_name, "courier_note": evidence.courier_note,
                              "recorded_at": convs.iso(evidence.recorded_at)} if evidence else None,
    }
