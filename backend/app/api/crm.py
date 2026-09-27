"""CRM API for customer-service agents and supervisors."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import actor_of, require
from app.config import get_settings
from app.core.errors import not_found
from app.core.pii import mask_email, mask_phone
from app.core.ratelimit import rate_limiter
from app.core.rbac import Perm, Role
from app.core.security import Principal
from app.db.session import get_db
from app.domain import commerce
from app.models import (
    AssistEvent,
    AuditLog,
    Case,
    CaseNote,
    CaseStatus,
    Conversation,
    ConversationStatus,
    Customer,
    Refund,
    User,
)
from app.services import assist as assist_svc
from app.services import conversations as convs
from app.services import crm as crm_svc
from app.services.cases import PRIORITY_ORDER, serialize_case

router = APIRouter(prefix="/api/crm", tags=["crm"])

QUEUE_FILTERS = {"all", "ai_active", "human_active", "waiting", "escalated", "resolved", "high_priority", "payment",
                 "refund", "delivery", "fraud_review", "mine"}


# ------------------------------------------------------------------------------------------------
# Queue
# ------------------------------------------------------------------------------------------------
@router.get("/queue")
async def queue(filter: str = Query("all"), q: str | None = Query(None, max_length=80),
                principal: Principal = Depends(require(Perm.CRM_READ)), db: AsyncSession = Depends(get_db)):
    flt = filter if filter in QUEUE_FILTERS else "all"
    since = datetime.now(UTC) - timedelta(days=14)
    stmt = (select(Conversation, Customer.name).join(Customer, Customer.id == Conversation.customer_id)
            .where(Conversation.last_activity_at >= since))
    status_map = {"ai_active": [ConversationStatus.AI_ACTIVE], "human_active": [ConversationStatus.HUMAN_ACTIVE],
                  "waiting": [ConversationStatus.WAITING_FOR_AGENT],
                  "resolved": [ConversationStatus.RESOLVED, ConversationStatus.CLOSED]}
    if flt in status_map:
        stmt = stmt.where(Conversation.status.in_(status_map[flt]))
    if flt == "mine":
        stmt = stmt.where(Conversation.assigned_agent_id == principal.user_id)
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(or_(Customer.name.ilike(like), Conversation.id.ilike(like),
                              Conversation.current_order_id.ilike(like), Conversation.customer_id.ilike(like)))
    rows = (await db.execute(stmt.order_by(Conversation.last_activity_at.desc()).limit(300))).all()
    conv_ids = [c.id for c, _ in rows]
    cases: dict[str, Case] = {}
    if conv_ids:
        for case in (await db.execute(select(Case).where(Case.conversation_id.in_(conv_ids))
                                      .order_by(Case.created_at))).scalars():
            cases[case.conversation_id] = case  # latest wins
    last_msgs: dict[str, str] = {}
    if conv_ids:
        from app.models import Message

        sub = (select(Message.conversation_id, func.max(Message.seq).label("mx"))
               .where(Message.conversation_id.in_(conv_ids), Message.role.in_(["customer", "ai", "agent"]))
               .group_by(Message.conversation_id).subquery())
        for cid, content in (await db.execute(select(Message.conversation_id, Message.content).join(
                sub, (Message.conversation_id == sub.c.conversation_id) & (Message.seq == sub.c.mx)))).all():
            last_msgs[cid] = content[:140]

    items = []
    for conv, customer_name in rows:
        case = cases.get(conv.id)
        active_case = case if case and case.status in CaseStatus.ACTIVE else None
        if flt == "escalated" and not active_case:
            continue
        if flt == "high_priority" and not (active_case and active_case.priority in ("urgent", "high")):
            continue
        if flt in ("payment", "refund", "delivery", "fraud_review") and not (case and case.queue == flt):
            continue
        items.append({
            "conversation_id": conv.id, "customer": {"id": conv.customer_id, "name": customer_name},
            "intent": conv.primary_intent, "priority": active_case.priority if active_case else conv.priority,
            "status": conv.status, "handler": conv.handler, "order_id": conv.current_order_id,
            "assigned_agent_id": conv.assigned_agent_id, "created_at": convs.iso(conv.created_at),
            "last_activity_at": convs.iso(conv.last_activity_at), "last_message": last_msgs.get(conv.id, ""),
            "sentiment": conv.sentiment,
            "case": serialize_case(case) if case else None,
        })

    def sort_key(it: dict[str, Any]):
        c = it["case"]
        active = c and c["status"] in CaseStatus.ACTIVE
        return (0 if active else 1, PRIORITY_ORDER.get(it["priority"], 3) if active else 9,
                c["sla_due_at"] if active else "", -datetime.fromisoformat(it["last_activity_at"]).timestamp())

    items.sort(key=sort_key)
    counts = {
        "escalated": sum(1 for i in items if i["case"] and i["case"]["status"] in CaseStatus.ACTIVE),
        "waiting": sum(1 for i in items if i["status"] == ConversationStatus.WAITING_FOR_AGENT),
        "human_active": sum(1 for i in items if i["status"] == ConversationStatus.HUMAN_ACTIVE),
        "ai_active": sum(1 for i in items if i["status"] == ConversationStatus.AI_ACTIVE),
        "sla_breached": sum(1 for i in items if i["case"] and i["case"]["sla_breached"]),
    }
    return {"items": items[:200], "counts": counts, "filter": flt}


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
                              principal: Principal = Depends(require(Perm.CRM_READ)), db: AsyncSession = Depends(get_db)):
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
    return {"refunds": [{"refund_id": r.id, "order_id": r.order_id, "customer_id": r.customer_id, "amount": r.amount,
                         "reason_code": r.reason_code, "requested_by": r.requested_by_id,
                         "conversation_id": r.conversation_id, "created_at": convs.iso(r.created_at)} for r in rows]}


# ------------------------------------------------------------------------------------------------
# Customer profile & order context
# ------------------------------------------------------------------------------------------------
@router.get("/customers/{customer_id}")
async def customer_profile(customer_id: str, principal: Principal = Depends(require(Perm.CUSTOMER_READ)),
                           db: AsyncSession = Depends(get_db)):
    customer = await db.get(Customer, customer_id)
    if customer is None:
        raise not_found("Customer")
    pii = principal.can(Perm.CUSTOMER_PII)
    stats = await commerce.customer_stats(db, customer)
    orders = await commerce.list_orders(db, customer.id, limit=10)
    order_rows = []
    for o in orders:
        m = await commerce.get_merchant(db, o.merchant_id)
        order_rows.append({"order_id": o.id, "merchant": m.name if m else "", "status": o.status, "total": o.total,
                           "placed_at": convs.iso(o.placed_at)})
    refunds = await commerce.get_refunds_for_customer(db, customer.id, limit=10)
    cases = await commerce.get_previous_cases(db, customer.id, limit=10)
    conversations = (await db.execute(select(Conversation).where(Conversation.customer_id == customer.id)
                                      .order_by(Conversation.last_activity_at.desc()).limit(10))).scalars().all()
    data: dict[str, Any] = {
        "customer": {"id": customer.id, "name": customer.name, "email": customer.email if pii else mask_email(customer.email),
                     "phone": customer.phone if pii else mask_phone(customer.phone), "pii_masked": not pii,
                     "account_status": customer.account_status, "tier": customer.tier, "city": customer.city,
                     "member_since": convs.iso(customer.joined_at), "language": customer.language},
        "stats": {"order_count": stats.order_count, "refunds_30d": stats.refunds_30d_count,
                  "refund_amount_30d": stats.refunds_30d_amount, "open_cases": stats.open_cases},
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
    pii = principal.can(Perm.CUSTOMER_PII)
    return {
        "order_id": order.id, "customer_id": order.customer_id, "status": order.status,
        "merchant": {"id": merchant.id, "name": merchant.name, "city": merchant.city} if merchant else None,
        "courier": {"id": courier.id, "name": courier.name, "vehicle": courier.vehicle, "plate": courier.plate,
                    "phone": courier.phone if pii else mask_phone(courier.phone), "rating": courier.rating}
        if courier else None,
        "items": [{"name": i.name, "quantity": i.quantity, "unit_price": i.unit_price, "notes": i.notes}
                  for i in order.items],
        "subtotal": order.subtotal, "delivery_fee": order.delivery_fee, "service_fee": order.service_fee,
        "discount": order.discount, "total": order.total, "voucher_code": order.voucher_code,
        "payment_method": order.payment_method, "placed_at": convs.iso(order.placed_at),
        "eta_at": convs.iso(order.eta_at), "delivered_at": convs.iso(order.delivered_at),
        "cancelled_at": convs.iso(order.cancelled_at), "cancellation_reason": order.cancellation_reason,
        "delivery_address": order.delivery_address,
        "timeline": [{"at": convs.iso(e.occurred_at), "event": e.event_type, "description": e.description,
                      "actor": e.actor} for e in order.events],
        "payments": [{"payment_id": p.id, "amount": p.amount, "method": p.method, "status": p.status,
                      "captured_at": convs.iso(p.captured_at), "refunded_amount": p.refunded_amount} for p in payments],
        "refunds": [{"refund_id": r.id, "amount": r.amount, "status": r.status, "reason_code": r.reason_code,
                     "requested_by_type": r.requested_by_type, "policy_version": r.policy_version,
                     "created_at": convs.iso(r.created_at)} for r in refunds],
        "delivery_evidence": {"photo_available": evidence.photo_available, "photo_ref": evidence.photo_ref,
                              "distance_from_address_m": evidence.distance_from_address_m,
                              "recipient_confirmed": evidence.recipient_confirmed,
                              "courier_note": evidence.courier_note,
                              "recorded_at": convs.iso(evidence.recorded_at)} if evidence else None,
    }
