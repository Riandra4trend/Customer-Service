"""Operations: metrics dashboard data, audit log, tool catalog, system info."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from statistics import median
from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.tools.base import REGISTRY
from app.api.deps import require, require_staff
from app.config import get_settings
from app.core import metrics
from app.core.rbac import Perm
from app.core.security import Principal
from app.db.session import get_db
from app.llm.factory import get_providers
from app.models import (
    AgentRun,
    AssistEvent,
    AuditLog,
    Case,
    CaseStatus,
    Conversation,
    Order,
    Refund,
    RetrievalLog,
    ToolCall,
    Vertical,
)
from app.rag.index import get_revision
from app.services.conversations import iso

router = APIRouter(prefix="/api/ops", tags=["ops"])


def _pct(values: list[int], p: float) -> int | None:
    if not values:
        return None
    s = sorted(values)
    return s[min(len(s) - 1, int(round(p * (len(s) - 1))))]


def _gauge(g, *labels) -> int:
    try:
        return int(g.labels(*labels)._value.get())
    except Exception:  # pragma: no cover
        return 0


@router.get("/metrics")
async def dashboard(hours: int = Query(24, ge=1, le=24 * 30), principal: Principal = Depends(require(Perm.METRICS_READ)),
                    db: AsyncSession = Depends(get_db)):
    since = datetime.now(UTC) - timedelta(hours=hours)
    total_convs = (await db.execute(select(func.count()).select_from(Conversation)
                                    .where(Conversation.created_at >= since))).scalar_one()
    escalated_convs = (await db.execute(select(func.count(func.distinct(Case.conversation_id)))
                                        .where(Case.created_at >= since))).scalar_one()
    runs = (await db.execute(select(AgentRun).where(AgentRun.created_at >= since))).scalars().all()
    ai_convs = {r.conversation_id for r in runs}
    esc_conv_ids = set((await db.execute(select(Case.conversation_id).where(Case.created_at >= since))).scalars())
    ai_resolved = len(ai_convs - esc_conv_ids)
    open_cases = (await db.execute(select(func.count()).select_from(Case)
                                   .where(Case.status.in_(CaseStatus.ACTIVE)))).scalar_one()
    breached = (await db.execute(select(func.count()).select_from(Case).where(
        Case.status.in_(CaseStatus.ACTIVE), Case.sla_due_at < datetime.now(UTC)))).scalar_one()
    resolved_cases = (await db.execute(select(Case).where(Case.resolved_at >= since))).scalars().all()
    resolution_minutes = [int((c.resolved_at - c.created_at).total_seconds() // 60) for c in resolved_cases
                          if c.resolved_at]
    first_response = [int((c.first_response_at - c.created_at).total_seconds() // 60) for c in resolved_cases
                      if c.first_response_at]
    refunds = (await db.execute(select(Refund).where(Refund.created_at >= since))).scalars().all()
    tool_rows = (await db.execute(select(ToolCall.tool_name, ToolCall.status, func.count(), func.avg(ToolCall.latency_ms))
                                  .where(ToolCall.created_at >= since)
                                  .group_by(ToolCall.tool_name, ToolCall.status))).all()
    retr = (await db.execute(select(func.count(), func.avg(RetrievalLog.latency_ms), func.avg(RetrievalLog.top_score))
                             .where(RetrievalLog.created_at >= since))).one()
    retr_failures = (await db.execute(select(func.count()).select_from(RetrievalLog).where(
        RetrievalLog.created_at >= since, RetrievalLog.success.is_(False)))).scalar_one()
    retr_empty = (await db.execute(select(func.count()).select_from(RetrievalLog).where(
        RetrievalLog.created_at >= since, RetrievalLog.success.is_(True), RetrievalLog.result_count == 0))).scalar_one()
    assist = dict((await db.execute(select(AssistEvent.action, func.count()).where(AssistEvent.created_at >= since)
                                    .group_by(AssistEvent.action))).all())
    csat_rows = dict((await db.execute(select(Conversation.csat_score, func.count()).where(
        Conversation.csat_at >= since, Conversation.csat_score.is_not(None))
        .group_by(Conversation.csat_score))).tuples().all())
    csat_count = sum(csat_rows.values())
    csat_avg = round(sum(score * n for score, n in csat_rows.items()) / csat_count, 2) if csat_count else None

    by_vertical = await _by_vertical(db, since)

    lat = [r.latency_ms for r in runs]
    ftok = [r.first_token_ms for r in runs if r.first_token_ms is not None]
    intents: dict[str, int] = {}
    outcomes: dict[str, int] = {}
    for r in runs:
        intents[r.intent or "UNKNOWN"] = intents.get(r.intent or "UNKNOWN", 0) + 1
        outcomes[r.outcome or "unknown"] = outcomes.get(r.outcome or "unknown", 0) + 1

    bucket = timedelta(hours=1 if hours <= 48 else 24)
    series: dict[str, dict[str, Any]] = {}
    for r in runs:
        key = (r.created_at - (r.created_at - since) % bucket).isoformat()
        b = series.setdefault(key, {"t": key, "turns": 0, "escalated": 0, "avg_latency_ms": 0, "_lat": []})
        b["turns"] += 1
        b["escalated"] += int(r.escalated)
        b["_lat"].append(r.latency_ms)
    for b in series.values():
        b["avg_latency_ms"] = int(sum(b["_lat"]) / len(b["_lat"]))
        del b["_lat"]

    tools: dict[str, dict[str, Any]] = {}
    for name, status, count, avg_ms in tool_rows:
        t = tools.setdefault(name, {"tool": name, "calls": 0, "errors": 0, "denied": 0, "avg_ms": 0})
        t["calls"] += count
        if status == "error":
            t["errors"] += count
        if status == "denied":
            t["denied"] += count
        t["avg_ms"] = int(avg_ms or 0)

    in_tok = sum(r.input_tokens for r in runs)
    out_tok = sum(r.output_tokens for r in runs)
    return {
        "window_hours": hours,
        "conversations": {"total": total_convs, "ai_resolved": ai_resolved, "human_escalated": escalated_convs,
                          "automation_rate": round(ai_resolved / len(ai_convs), 3) if ai_convs else None,
                          "escalation_rate": round(len(esc_conv_ids & ai_convs) / len(ai_convs), 3) if ai_convs else None,
                          # customer satisfaction (1..5) given in the window
                          "csat_avg": csat_avg, "csat_count": csat_count,
                          "csat_distribution": {str(s): int(csat_rows.get(s, 0)) for s in range(1, 6)}},
        "cases": {"open": open_cases, "sla_breached": breached, "resolved": len(resolved_cases),
                  "avg_resolution_min": int(sum(resolution_minutes) / len(resolution_minutes)) if resolution_minutes else None,
                  "median_first_response_min": int(median(first_response)) if first_response else None},
        "ai": {"turns": len(runs), "avg_latency_ms": int(sum(lat) / len(lat)) if lat else None,
               "p50_latency_ms": _pct(lat, 0.5), "p95_latency_ms": _pct(lat, 0.95),
               "p50_first_token_ms": _pct(ftok, 0.5),
               "avg_llm_ms": int(sum(r.llm_latency_ms for r in runs) / len(runs)) if runs else None,
               "avg_retrieval_ms": int(sum(r.retrieval_latency_ms for r in runs) / len(runs)) if runs else None,
               "avg_tool_ms": int(sum(r.tool_latency_ms for r in runs) / len(runs)) if runs else None,
               "llm_calls": sum(r.llm_calls for r in runs), "gemini_errors": sum(r.llm_errors for r in runs),
               "fallback_turns": sum(1 for r in runs if r.used_fallback), "failed_turns": outcomes.get("failed", 0),
               "input_tokens": in_tok, "output_tokens": out_tok,
               "est_cost_usd": round(sum(r.est_cost_usd for r in runs), 4),
               "provider": get_providers().llm.name, "model": get_providers().llm.model},
        "refunds": {"count": len(refunds), "completed": sum(1 for r in refunds if r.status == "COMPLETED"),
                    "pending_approval": sum(1 for r in refunds if r.status == "PENDING_APPROVAL"),
                    "amount_completed": sum(r.amount for r in refunds if r.status == "COMPLETED"),
                    "by_ai": sum(1 for r in refunds if r.requested_by_type == "ai")},
        "tools": {"failed_calls": sum(t["errors"] for t in tools.values()),
                  "denied_calls": sum(t["denied"] for t in tools.values()),
                  "by_tool": sorted(tools.values(), key=lambda t: -t["calls"])},
        "rag": {"queries": retr[0] or 0, "failures": retr_failures, "empty_results": retr_empty,
                "avg_latency_ms": int(retr[1] or 0), "avg_top_score": round(float(retr[2] or 0), 3)},
        "realtime": {"ws_customer": _gauge(metrics.WS_CONNECTIONS, "customer"),
                     "ws_staff": _gauge(metrics.WS_CONNECTIONS, "staff")},
        "assist": assist,
        # SPEC v2: orders placed (incl. checkout orders), refunds and cases per business line in the window
        "by_vertical": by_vertical,
        "intents": dict(sorted(intents.items(), key=lambda kv: -kv[1])),
        "outcomes": outcomes,
        "series": sorted(series.values(), key=lambda b: b["t"]),
    }


async def _by_vertical(db: AsyncSession, since: datetime) -> dict[str, Any]:
    """{MARKET|FOOD: {orders, checkout_orders, refunds, refund_amount_completed, cases}, cases_without_order}."""
    out: dict[str, Any] = {v: {"orders": 0, "checkout_orders": 0, "refunds": 0, "refund_amount_completed": 0,
                               "cases": 0} for v in Vertical.ALL}
    vertical = func.coalesce(Order.vertical, Vertical.MARKET)
    for v, count, simulated in (await db.execute(
            select(vertical, func.count(), func.coalesce(func.sum(case((Order.simulated.is_(True), 1), else_=0)), 0))
            .where(Order.placed_at >= since).group_by(vertical))).all():
        if v in out:
            out[v].update(orders=int(count), checkout_orders=int(simulated))
    for v, count, amount in (await db.execute(
            select(vertical, func.count(Refund.id),
                   func.coalesce(func.sum(case((Refund.status == "COMPLETED", Refund.amount), else_=0)), 0))
            .join(Order, Order.id == Refund.order_id).where(Refund.created_at >= since).group_by(vertical))).all():
        if v in out:
            out[v].update(refunds=int(count), refund_amount_completed=int(amount))
    without_order = 0
    for v, count in (await db.execute(
            select(Order.vertical, func.count(Case.id)).select_from(Case).outerjoin(Order, Order.id == Case.order_id)
            .where(Case.created_at >= since).group_by(Order.vertical))).all():
        if v in out:
            out[v]["cases"] = int(count)
        else:
            without_order += int(count)
    out["cases_without_order"] = without_order
    return out


@router.get("/audit")
async def audit_log(action: str | None = Query(None, max_length=60), actor_type: str | None = None,
                    order_id: str | None = None, limit: int = Query(100, le=500),
                    principal: Principal = Depends(require(Perm.AUDIT_READ)), db: AsyncSession = Depends(get_db)):
    stmt = select(AuditLog)
    if action:
        stmt = stmt.where(AuditLog.action.ilike(f"{action}%"))
    if actor_type:
        stmt = stmt.where(AuditLog.actor_type == actor_type)
    if order_id:
        stmt = stmt.where(AuditLog.order_id == order_id)
    rows = (await db.execute(stmt.order_by(AuditLog.occurred_at.desc()).limit(limit))).scalars().all()
    return {"entries": [{"id": a.id, "at": iso(a.occurred_at), "actor_type": a.actor_type, "actor_id": a.actor_id,
                         "actor_role": a.actor_role, "action": a.action, "entity_type": a.entity_type,
                         "entity_id": a.entity_id, "conversation_id": a.conversation_id, "case_id": a.case_id,
                         "order_id": a.order_id, "amount": a.amount, "reason": a.reason,
                         "policy_version": a.policy_version, "authorization": a.authorization, "result": a.result,
                         "idempotency_key": a.idempotency_key, "request_id": a.request_id, "details": a.details}
                        for a in rows]}


@router.get("/tools")
async def tool_catalog(principal: Principal = Depends(require_staff)):
    return {"tools": [t.describe() for t in REGISTRY.values()]}


@router.get("/system")
async def system_info(principal: Principal = Depends(require_staff), db: AsyncSession = Depends(get_db)):
    s = get_settings()
    p = get_providers()
    return {"env": s.app_env, "llm": {"provider": p.llm.name, "model": p.llm.model, "available": p.llm.available},
            "embeddings": p.embedder.model_id, "ocr": p.ocr.name, "vector_backend": s.vector_backend,
            "database": "sqlite" if s.is_sqlite else "postgresql", "event_bus": "redis" if s.redis_url else "memory",
            "knowledge_revision": await get_revision(db)}
