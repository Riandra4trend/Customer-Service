"""Append-only audit trail. Financial actions record amount, policy version, authorization and
idempotency key; free-text details are PII-masked before storage."""

from __future__ import annotations

import contextvars
import logging
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.actor import Actor
from app.core.logging import request_id_var
from app.core.pii import mask_structure
from app.models import AuditLog

log = logging.getLogger(__name__)

client_ip_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("client_ip", default=None)


async def audit(
    db: AsyncSession,
    actor: Actor,
    action: str,
    *,
    entity_type: str | None = None,
    entity_id: str | None = None,
    conversation_id: str | None = None,
    case_id: str | None = None,
    order_id: str | None = None,
    amount: int | None = None,
    reason: str | None = None,
    policy_version: str | None = None,
    authorization: dict[str, Any] | None = None,
    result: str = "success",
    idempotency_key: str | None = None,
    details: dict[str, Any] | None = None,
) -> AuditLog:
    row = AuditLog(
        actor_type=actor.type,
        actor_id=actor.id,
        actor_role=actor.role,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        conversation_id=conversation_id,
        case_id=case_id,
        order_id=order_id,
        amount=amount,
        reason=(reason or None) and reason[:255],
        policy_version=policy_version,
        authorization=authorization,
        result=result,
        idempotency_key=idempotency_key,
        request_id=request_id_var.get(),
        ip=client_ip_var.get(),
        details=mask_structure(details or {}),
    )
    db.add(row)
    await db.flush()
    return row
