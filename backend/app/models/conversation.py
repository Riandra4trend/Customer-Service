from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, id_column, utcnow


class ConversationStatus:
    AI_ACTIVE = "AI_ACTIVE"
    WAITING_FOR_AGENT = "WAITING_FOR_AGENT"
    HUMAN_ACTIVE = "HUMAN_ACTIVE"
    RESOLVED = "RESOLVED"
    CLOSED = "CLOSED"

    OPEN = (AI_ACTIVE, WAITING_FOR_AGENT, HUMAN_ACTIVE)


class MessageState:
    RECEIVED = "RECEIVED"
    PROCESSING = "PROCESSING"
    RETRIEVING = "RETRIEVING"
    TOOL_CALLING = "TOOL_CALLING"
    WAITING_FOR_TOOL = "WAITING_FOR_TOOL"
    GENERATING = "GENERATING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    ESCALATED = "ESCALATED"
    DELIVERED = "DELIVERED"  # customer message routed to a human (AI paused)


class Conversation(Base, TimestampMixin):
    """One shared thread between customer, AI and human agents."""

    __tablename__ = "conversations"

    id: Mapped[str] = id_column("cnv")
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    channel: Mapped[str] = mapped_column(String(20), default="web")
    status: Mapped[str] = mapped_column(String(30), default=ConversationStatus.AI_ACTIVE, index=True)
    handler: Mapped[str] = mapped_column(String(10), default="AI")  # AI|HUMAN
    ai_paused: Mapped[bool] = mapped_column(Boolean, default=False)
    assigned_agent_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    current_order_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    primary_intent: Mapped[str | None] = mapped_column(String(40), nullable=True)
    priority: Mapped[str] = mapped_column(String(10), default="low")
    language: Mapped[str] = mapped_column(String(8), default="id")
    sentiment: Mapped[str | None] = mapped_column(String(20), nullable=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)  # rolling memory for the LLM
    summary_upto_seq: Mapped[int] = mapped_column(Integer, default=0)
    last_seq: Mapped[int] = mapped_column(Integer, default=0)
    last_activity_at: Mapped[datetime] = mapped_column(default=utcnow, index=True)
    lease_owner: Mapped[str | None] = mapped_column(String(80), nullable=True)
    lease_until: Mapped[datetime | None] = mapped_column(nullable=True)
    pending_action: Mapped[dict[str, Any] | None] = mapped_column(nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(nullable=True)
    # Customer satisfaction, given after the conversation is resolved/closed (1..5; a later rating overwrites).
    csat_score: Mapped[int | None] = mapped_column(Integer, nullable=True)
    csat_comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    csat_at: Mapped[datetime | None] = mapped_column(nullable=True)


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (UniqueConstraint("conversation_id", "client_message_id"),)

    id: Mapped[str] = id_column("msg")
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id"), index=True)
    seq: Mapped[int] = mapped_column(Integer, index=True)
    role: Mapped[str] = mapped_column(String(12))  # customer|ai|agent|system
    author_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    author_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    content: Mapped[str] = mapped_column(Text, default="")
    state: Mapped[str] = mapped_column(String(20), default=MessageState.RECEIVED, index=True)
    client_message_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    reply_to_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    intent: Mapped[str | None] = mapped_column(String(40), nullable=True)
    action: Mapped[dict[str, Any] | None] = mapped_column(nullable=True)
    citations: Mapped[list[Any]] = mapped_column(default=list)
    cards: Mapped[list[Any]] = mapped_column(default=list)
    suggested_actions: Mapped[list[Any]] = mapped_column(default=list)
    attachments: Mapped[list[Any]] = mapped_column(default=list)
    feedback: Mapped[str | None] = mapped_column(String(10), nullable=True)  # up|down
    error: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    completed_at: Mapped[datetime | None] = mapped_column(nullable=True)


class ConversationEvent(Base):
    """Append-only, seq-ordered event log per conversation; drives reconnect replay."""

    __tablename__ = "conversation_events"
    __table_args__ = (UniqueConstraint("conversation_id", "seq"),)

    id: Mapped[str] = id_column("cev")
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id"), index=True)
    seq: Mapped[int] = mapped_column(Integer)
    type: Mapped[str] = mapped_column(String(40))
    payload: Mapped[dict[str, Any]] = mapped_column(default=dict)
    audience: Mapped[str] = mapped_column(String(10), default="all")  # all|staff
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class Attachment(Base):
    __tablename__ = "attachments"

    id: Mapped[str] = id_column("att")
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id"), index=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"))
    filename: Mapped[str] = mapped_column(String(255))
    mime_type: Mapped[str] = mapped_column(String(80))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    path: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
