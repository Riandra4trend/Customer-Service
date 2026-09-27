from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, id_column, utcnow


class CaseStatus:
    OPEN = "OPEN"
    ASSIGNED = "ASSIGNED"
    PENDING_CUSTOMER = "PENDING_CUSTOMER"
    RESOLVED = "RESOLVED"
    CLOSED = "CLOSED"

    ACTIVE = (OPEN, ASSIGNED, PENDING_CUSTOMER)


class Case(Base, TimestampMixin):
    __tablename__ = "cases"

    id: Mapped[str] = id_column("case")
    reference: Mapped[str] = mapped_column(String(20), unique=True)
    conversation_id: Mapped[str | None] = mapped_column(ForeignKey("conversations.id"), nullable=True, index=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    order_id: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    # general|refund|delivery|payment|voucher|fraud_review|account_security|complaints|legal_safety
    queue: Mapped[str] = mapped_column(String(30), index=True)
    priority: Mapped[str] = mapped_column(String(10), index=True)  # urgent|high|medium|low
    status: Mapped[str] = mapped_column(String(20), default=CaseStatus.OPEN, index=True)
    intent: Mapped[str | None] = mapped_column(String(40), nullable=True)
    escalation_reason: Mapped[str] = mapped_column(String(60))
    escalation_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_summary: Mapped[dict[str, Any]] = mapped_column(default=dict)
    # Internal-only risk context for staff; never sent to the customer or the customer-facing LLM.
    risk_context: Mapped[dict[str, Any] | None] = mapped_column(nullable=True)
    sla_due_at: Mapped[datetime] = mapped_column()
    assigned_agent_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    allow_return_to_ai: Mapped[bool] = mapped_column(Boolean, default=True)
    resolution_code: Mapped[str | None] = mapped_column(String(40), nullable=True)
    resolution_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    first_response_at: Mapped[datetime | None] = mapped_column(nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(nullable=True)


class CaseAssignment(Base):
    __tablename__ = "case_assignments"

    id: Mapped[str] = id_column("cas")
    case_id: Mapped[str] = mapped_column(ForeignKey("cases.id"), index=True)
    agent_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    assigned_by: Mapped[str | None] = mapped_column(String(40), nullable=True)
    assigned_at: Mapped[datetime] = mapped_column(default=utcnow)
    unassigned_at: Mapped[datetime | None] = mapped_column(nullable=True)


class CaseNote(Base):
    __tablename__ = "case_notes"

    id: Mapped[str] = id_column("cnt")
    case_id: Mapped[str] = mapped_column(ForeignKey("cases.id"), index=True)
    author_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    author_name: Mapped[str] = mapped_column(String(120))
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
