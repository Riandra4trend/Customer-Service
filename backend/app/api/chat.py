"""Customer-facing chat REST API (the WebSocket at /ws/customer-service is the primary channel)."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.api.deps import require_customer
from app.config import get_settings
from app.core.errors import AppError, not_found
from app.core.ratelimit import rate_limiter
from app.core.security import Principal
from app.core.storage import resolve, safe_filename, save_bytes
from app.db.session import session_scope
from app.domain import commerce
from app.models import Attachment, Message
from app.rag.extract import UnsupportedFile, sniff_type
from app.services import chat as chat_svc
from app.services import conversations as convs
from app.services.chat import conversation_snapshot, ensure_conversation, submit_customer_message
from app.services.shop import order_vertical

router = APIRouter(prefix="/api/chat", tags=["customer-chat"])


class SessionIn(BaseModel):
    new: bool = False
    channel: str = Field(default="web", pattern="^(web|mobile|app)$")


@router.post("/session")
async def create_session(body: SessionIn, principal: Principal = Depends(require_customer)):
    conv = await ensure_conversation(principal, force_new=body.new, channel=body.channel)
    snap = await conversation_snapshot(conv.id, principal.customer_id or "")
    return snap | {"ws_url": "/ws/customer-service"}


@router.get("/session/{conversation_id}")
async def get_session(conversation_id: str, principal: Principal = Depends(require_customer)):
    return await conversation_snapshot(conversation_id, principal.customer_id or "")


class MessageIn(BaseModel):
    conversation_id: str = Field(max_length=40)
    client_message_id: str = Field(max_length=80)
    content: str = Field(default="", max_length=4000)
    action: dict[str, Any] | None = None
    attachment_ids: list[str] = Field(default_factory=list, max_length=4)
    wait: bool = False  # block until the AI reply is ready (non-WebSocket clients)


@router.post("/message")
async def post_message(body: MessageIn, principal: Principal = Depends(require_customer)):
    res = await submit_customer_message(principal, conversation_id=body.conversation_id,
                                        client_message_id=body.client_message_id, content=body.content,
                                        action=body.action, attachment_ids=body.attachment_ids)
    out: dict[str, Any] = {"message": res.message, "duplicate": res.duplicate, "processing": res.processing}
    if body.wait and res.processing:
        from app.agent.runtime import processor

        await asyncio.wait_for(processor.wait(res.conversation_id),
                               timeout=get_settings().agent_turn_timeout_seconds + 5)
        snap = await conversation_snapshot(res.conversation_id, principal.customer_id or "", limit=20)
        replies = [m for m in snap["messages"] if m["seq"] > res.message["seq"] and m["role"] in ("ai", "system")]
        out["replies"] = replies
        out["conversation"] = snap["conversation"]
    return out


@router.get("/history")
async def history(conversation_id: str, after_seq: int = Query(0, ge=0),
                  principal: Principal = Depends(require_customer)):
    async with session_scope() as db:
        conv = await convs.get_conversation_for_customer(db, conversation_id, principal.customer_id or "")
        events = await convs.events_after(db, conv.id, after_seq, staff=False)
    return {"conversation_id": conversation_id, "events": events,
            "last_seq": events[-1]["seq"] if events else after_seq}


@router.get("/conversations")
async def my_conversations(limit: int = Query(20, ge=1, le=50), principal: Principal = Depends(require_customer)):
    """History, newest activity first. Conversations without a customer message are not listed."""
    return {"conversations": await chat_svc.list_conversations(principal.customer_id or "", limit=limit)}


class HandoffIn(BaseModel):
    conversation_id: str
    client_message_id: str = Field(max_length=80)


@router.post("/handoff")
async def request_handoff(body: HandoffIn, principal: Principal = Depends(require_customer)):
    res = await submit_customer_message(principal, conversation_id=body.conversation_id,
                                        client_message_id=body.client_message_id,
                                        content="Saya ingin berbicara dengan customer service",
                                        action={"type": "handoff"})
    return {"message": res.message, "duplicate": res.duplicate}


class ConversationRef(BaseModel):
    conversation_id: str = Field(max_length=40)


@router.post("/return-to-ai")
async def return_to_ai(body: ConversationRef, principal: Principal = Depends(require_customer)):
    """Cancel a pending handoff (WAITING_FOR_AGENT only; 409 not_waiting / workflow_forbids otherwise)."""
    return await chat_svc.return_to_ai(principal, body.conversation_id)


class CsatIn(BaseModel):
    conversation_id: str = Field(max_length=40)
    score: int = Field(ge=1, le=5)
    comment: str | None = Field(default=None, max_length=chat_svc.MAX_CSAT_COMMENT)


@router.post("/csat")
async def csat(body: CsatIn, principal: Principal = Depends(require_customer)):
    """Rate a RESOLVED/CLOSED conversation 1..5 (409 not_resolved otherwise); rating again overwrites."""
    return await chat_svc.rate_conversation(principal, body.conversation_id, body.score, body.comment)


class FeedbackIn(BaseModel):
    message_id: str
    rating: str = Field(pattern="^(up|down)$")


@router.post("/feedback")
async def feedback(body: FeedbackIn, principal: Principal = Depends(require_customer)):
    async with session_scope() as db:
        msg = await db.get(Message, body.message_id)
        if msg is None or msg.role != "ai":
            raise not_found("Message")
        await convs.get_conversation_for_customer(db, msg.conversation_id, principal.customer_id or "")
        msg.feedback = body.rating
    return {"ok": True}


@router.get("/orders")
async def my_orders(principal: Principal = Depends(require_customer)):
    """The 8 most recent orders for the chat's order picker (the full list lives in /api/shop/orders)."""
    async with session_scope() as db:
        orders = await commerce.list_orders(db, principal.customer_id or "", limit=8)
        merchants = await commerce.get_merchants(db, (o.merchant_id for o in orders))
        out = []
        for o in orders:
            m = merchants.get(o.merchant_id)
            out.append({"order_id": o.id, "merchant": m.name if m else "", "status": o.status, "total": o.total,
                        "placed_at": convs.iso(o.placed_at), "items": [i.name for i in o.items],
                        "vertical": order_vertical(o), "merchant_badge": m.badge if m else None,
                        "item_count": sum(i.quantity for i in o.items)})
        return {"orders": out}


IMAGE_TYPES = {".png", ".jpg", ".jpeg", ".webp"}


@router.post("/attachments")
async def upload_attachment(conversation_id: str = Form(...), file: UploadFile = File(...),
                            principal: Principal = Depends(require_customer)):
    s = get_settings()
    await rate_limiter.enforce(f"attach:{principal.customer_id}", 10)
    data = await file.read(s.max_attachment_mb * 1024 * 1024 + 1)
    if len(data) > s.max_attachment_mb * 1024 * 1024:
        raise AppError(413, "file_too_large", f"Attachments are limited to {s.max_attachment_mb} MB")
    name = safe_filename(file.filename or "photo.jpg")
    ext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in IMAGE_TYPES:
        raise AppError(415, "unsupported_file", "Only PNG, JPG or WEBP photos are accepted")
    try:
        mime = sniff_type(name, data)
    except UnsupportedFile as exc:
        raise AppError(415, "unsupported_file", str(exc)) from exc
    async with session_scope() as db:
        conv = await convs.get_conversation_for_customer(db, conversation_id, principal.customer_id or "")
        rel, sha = await save_bytes("attachments", name, data)
        att = Attachment(conversation_id=conv.id, customer_id=conv.customer_id, filename=name, mime_type=mime,
                         size=len(data), sha256=sha, path=rel)
        db.add(att)
        await db.flush()
        return {"id": att.id, "filename": att.filename, "mime_type": mime, "size": att.size}


@router.get("/attachments/{attachment_id}")
async def get_attachment(attachment_id: str, principal: Principal = Depends(require_customer)):
    async with session_scope() as db:
        att = await db.get(Attachment, attachment_id)
        if att is None or att.customer_id != principal.customer_id:
            raise not_found("Attachment")
        return FileResponse(resolve(att.path), media_type=att.mime_type, filename=att.filename)

