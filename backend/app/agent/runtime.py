"""AI agent runtime.

``ConversationProcessor`` guarantees ordered, single-flight processing per conversation (DB lease,
so it also holds across API instances) and batches rapid-fire customer messages into one turn.

``TurnRunner`` executes one turn:
  load context → pre-guards → understand → workflow (tools / RAG / policy / risk) → escalate?
  → stream response → post-guards → persist message, state, memory, metrics.
Processing is decoupled from the socket: if the customer disconnects mid-turn, the turn completes
and the reconnecting client replays the persisted events.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import socket
import time
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select

from app.agent.guards import pre_guard
from app.agent.intents import Intent
from app.agent.memory import digest_line, maybe_compress_summary
from app.agent.responder import respond
from app.agent.tools.base import REGISTRY
from app.agent.understanding import understand
from app.agent.workflows import workflow_for
from app.agent.workflows.base import Outcome, TurnContext, pending_valid, tool_failure_outcome
from app.config import get_settings
from app.core import metrics
from app.core.actor import Actor
from app.db.base import new_id
from app.db.session import session_scope
from app.llm.factory import get_providers
from app.llm.usage import start_tracking, stop_tracking
from app.models import AgentRun, Conversation, ConversationStatus, Customer, Message, MessageState
from app.realtime.outbox import emit
from app.services import conversations as convs
from app.services.audit import audit
from app.services.cases import CaseSummary, escalate

log = logging.getLogger(__name__)

PROCESSOR_ID = f"{socket.gethostname()}:{os.getpid()}"

ISSUE_LABELS = {
    Intent.ORDER_NOT_RECEIVED: "Customer reports the order was not received",
    Intent.WRONG_ITEM: "Customer received the wrong item",
    Intent.MISSING_ITEM: "Customer reports missing item(s)",
    Intent.DAMAGED_ITEM: "Customer reports damaged / spilled food",
    Intent.DUPLICATE_PAYMENT: "Customer reports being charged twice",
    Intent.VOUCHER_ISSUE: "Voucher could not be applied",
    Intent.CANCEL_ORDER: "Customer wants to cancel an order",
    Intent.COMPLAINT_ESCALATION: "Repeated unresolved complaints",
    Intent.HUMAN_REQUEST: "Customer asked for a human agent",
    Intent.ACCOUNT_SECURITY: "Possible account takeover",
    Intent.SAFETY_LEGAL: "Safety incident or legal complaint",
    Intent.REFUND_REQUEST: "Customer requests a refund",
    Intent.REFUND_STATUS: "Customer asks about a refund",
    Intent.ORDER_STATUS: "Customer asks about order status",
}


def build_case_summary(turn: TurnContext, outcome: Outcome) -> CaseSummary:
    """Deterministic: claims come from the customer, facts only from tool results."""
    issue = ISSUE_LABELS.get(outcome.intent, f"Customer request: {turn.text[:120]}")
    if outcome.order_id:
        issue += f" ({outcome.order_id})"
    checked = []
    for r in turn.tool_results:
        tool = REGISTRY.get(r.tool)
        label = tool.display.get("en") if tool else r.tool
        entry = f"AI: {label} ({r.status})"
        if entry not in checked:
            checked.append(entry)
    policies = [p for p in outcome.policy_refs if p]
    if outcome.retrieval and outcome.retrieval.chunks:
        for c in outcome.retrieval.chunks[:3]:
            ref = f"{c.meta.title} v{c.meta.version_label}" + (f", {c.meta.section_path}" if c.meta.section_path else "")
            if ref not in policies:
                policies.append(ref)
    esc = outcome.escalation
    return CaseSummary(
        issue=issue,
        order=outcome.order_id,
        customer_claim=outcome.customer_claim or f"Customer message: {turn.text[:300]}",
        verified_facts=[f.removeprefix("VERIFIED: ") for f in outcome.facts],
        relevant_policy=policies,
        actions_taken=checked + outcome.actions_taken,
        escalation_reason=f"{esc.reason}" + (f": {esc.detail}" if esc and esc.detail else "") if esc else "",
        recommended_next_step=esc.next_step if esc else "",
        sentiment=turn.understanding.sentiment,
        language=turn.language,
    )


class TurnRunner:
    def __init__(self, conversation_id: str, message_ids: list[str]):
        self.cid = conversation_id
        self.message_ids = message_ids
        self._last_state: str | None = None

    async def _emit(self, kind: str, payload: dict[str, Any], persist: bool) -> None:
        if persist:
            async with session_scope() as db:
                await convs.append_event(db, self.cid, kind, payload)
        else:
            await convs.publish_ephemeral(self.cid, kind, payload)

    async def _set_state(self, state: str) -> None:
        if state == self._last_state:
            return
        self._last_state = state
        async with session_scope() as db:
            for mid in self.message_ids:
                msg = await db.get(Message, mid)
                if msg is not None:
                    msg.state = state
            await convs.append_event(db, self.cid, "message.state",
                                     {"message_id": self.message_ids[-1], "state": state})

    async def run(self) -> None:
        s = get_settings()
        started = time.perf_counter()
        tracker, token = start_tracking()
        run_id = new_id("run")
        stages: list[dict[str, Any]] = []
        error: str | None = None
        outcome: Outcome | None = None
        turn: TurnContext | None = None
        response = None
        try:
            # 1. load --------------------------------------------------------------------------------
            async with session_scope() as db:
                conv = await db.get(Conversation, self.cid)
                assert conv is not None
                customer = await db.get(Customer, conv.customer_id)
                assert customer is not None
                msgs = [m for m in [await db.get(Message, mid) for mid in self.message_ids] if m is not None]
                first_seq = min(m.seq for m in msgs)
                prior = (await db.execute(
                    select(Message).where(Message.conversation_id == self.cid, Message.seq < first_seq,
                                          Message.role.in_(["customer", "ai", "agent"]))
                    .order_by(Message.seq.desc()).limit(s.agent_recent_messages))).scalars().all()
                recent = [(m.role, m.content) for m in reversed(prior) if m.content]
                attachments = [a for m in msgs for a in (m.attachments or [])]
                pending = conv.pending_action if pending_valid(conv.pending_action) else None
                snapshot = dict(current_order_id=conv.current_order_id, summary=conv.summary,
                                previous_intent=conv.primary_intent, language=conv.language)
            text = "\n".join(m.content for m in msgs if m.content).strip()
            action = msgs[-1].action
            has_photo = any(str(a.get("mime_type", "")).startswith("image/") for a in attachments)
            await self._set_state(MessageState.PROCESSING)

            # 2. guards + understanding -----------------------------------------------------------------
            pre = pre_guard(text)
            und = await understand(text or (action or {}).get("text", ""), recent=recent, pending=pending,
                                   default_lang=snapshot["language"] or customer.language)
            stages.append({"stage": "understand", "intent": und.intent.value, "source": und.source,
                           "ms": int((time.perf_counter() - started) * 1000)})
            self._apply_overrides(und, action, pending, has_photo, pre.forced_intent)

            turn = TurnContext(
                run_id=run_id, conversation_id=self.cid, customer_id=customer.id, customer_name=customer.name,
                customer_tier=customer.tier, language=und.language, text=text, message_ids=self.message_ids,
                understanding=und, current_order_id=snapshot["current_order_id"], pending_action=pending,
                summary=snapshot["summary"], recent=recent, action=action, has_photo=has_photo,
                emit=self._emit, set_state=self._set_state,
            )
            turn.internal["previous_intent"] = snapshot["previous_intent"]
            if pre.injection or und.injection_attempt:
                async with session_scope() as db:
                    await audit(db, Actor(type="customer", id=customer.id, customer_id=customer.id),
                                "security.prompt_injection_suspected", conversation_id=self.cid, result="denied",
                                details={"signals": pre.injection, "llm_flag": und.injection_attempt})

            # 3. workflow ----------------------------------------------------------------------------------
            try:
                outcome = await asyncio.wait_for(workflow_for(und.intent)(turn), timeout=s.agent_turn_timeout_seconds)
            except (TimeoutError, asyncio.TimeoutError):
                log.error("workflow %s timed out", und.intent)
                outcome = tool_failure_outcome(turn, f"{und.intent.value} workflow (timeout)")
            except Exception as exc:
                log.exception("workflow %s crashed", und.intent)
                error = f"{type(exc).__name__}: {exc}"[:500]
                outcome = tool_failure_outcome(turn, f"{und.intent.value} workflow")
            stages.extend(turn.stages)

            # 4. escalation -------------------------------------------------------------------------------
            if outcome.escalation:
                async with session_scope() as db:
                    conv = await db.get(Conversation, self.cid)
                    assert conv is not None
                    await escalate(
                        db, conv, actor=turn.actor, reason=outcome.escalation.reason, queue=outcome.escalation.queue,
                        priority=outcome.escalation.priority, summary=build_case_summary(turn, outcome),
                        intent=outcome.intent.value, order_id=outcome.order_id,
                        risk_context=outcome.risk.for_staff() if outcome.risk else None,
                        detail=outcome.escalation.detail)

            # 5. respond ----------------------------------------------------------------------------------
            async with session_scope() as db:
                conv = await db.get(Conversation, self.cid)
                assert conv is not None
                ai_msg = await convs.add_message(db, conv, role="ai", content="", author_name="AI Assistant",
                                                 state=MessageState.GENERATING, reply_to_id=self.message_ids[-1])
                ai_msg_id = ai_msg.id
            await self._set_state(MessageState.GENERATING)

            async def on_delta(delta: str) -> None:
                await convs.publish_ephemeral(self.cid, "message.delta", {"message_id": ai_msg_id, "delta": delta})

            async def on_reset() -> None:
                await convs.publish_ephemeral(self.cid, "message.reset", {"message_id": ai_msg_id})

            gen_started = time.perf_counter()
            response = await respond(turn, outcome, on_delta=on_delta, on_reset=on_reset)
            stages.append({"stage": "respond", "ms": int((time.perf_counter() - gen_started) * 1000),
                           "fallback": response.used_fallback, "violations": response.violations})

            # 6. persist ----------------------------------------------------------------------------------
            final_state = MessageState.ESCALATED if outcome.escalation else MessageState.COMPLETED
            async with session_scope() as db:
                conv = await db.get(Conversation, self.cid)
                assert conv is not None
                ai_msg = await db.get(Message, ai_msg_id)
                assert ai_msg is not None
                ai_msg.content = response.text
                ai_msg.citations = response.citations
                ai_msg.cards = outcome.cards
                ai_msg.suggested_actions = [] if outcome.escalation else outcome.suggested_actions
                ai_msg.intent = outcome.intent.value
                ai_msg.state = MessageState.COMPLETED
                ai_msg.completed_at = datetime.now(UTC)
                await db.flush()
                await convs.append_event(db, self.cid, "message.completed",
                                         {"message_id": ai_msg.id, "message": convs.serialize_message(ai_msg)})
                for mid in self.message_ids:
                    m = await db.get(Message, mid)
                    if m is not None:
                        m.state = final_state
                        m.intent = und.intent.value
                        m.completed_at = datetime.now(UTC)
                await convs.append_event(db, self.cid, "message.state",
                                         {"message_id": self.message_ids[-1], "state": final_state})
                if outcome.order_id:
                    conv.current_order_id = outcome.order_id
                if outcome.intent not in (Intent.GREETING, Intent.THANKS):
                    conv.primary_intent = outcome.intent.value
                conv.language = turn.language
                conv.sentiment = und.sentiment
                if outcome.pending_action is not None:
                    conv.pending_action = outcome.pending_action
                elif outcome.clear_pending:
                    conv.pending_action = None
                conv.summary = digest_line(conv.summary, turn, outcome)
                for ev in turn.internal.get("security_events", []):
                    await audit(db, turn.actor, f"security.{ev['event']}", conversation_id=self.cid,
                                order_id=ev.get("order_id"), result="denied", details=ev)
                emit(db, "crm", {"type": "conversation.message", "conversation_id": self.cid,
                                       "status": conv.status, "role": "ai", "preview": response.text[:140],
                                       "intent": outcome.intent.value, "handler": conv.handler})
        except Exception as exc:  # last-resort safety net: never leave the customer without a reply
            log.exception("turn crashed for conversation %s", self.cid)
            error = f"{type(exc).__name__}: {exc}"[:500]
            await self._fail_turn()
        finally:
            stop_tracking(token)
            total_ms = int((time.perf_counter() - started) * 1000)
            await self._record_run(run_id, turn, outcome, tracker, total_ms, stages, error, response)

    @staticmethod
    def _apply_overrides(und, action: dict | None, pending: dict | None, has_photo: bool,
                         forced: Intent | None) -> None:
        action = action or {}
        if action.get("intent"):
            with contextlib.suppress(ValueError):
                und.intent = Intent(action["intent"])
        if action.get("type") == "handoff":
            und.intent = Intent.HUMAN_REQUEST
        elif action.get("type") == "select_order" and pending and pending.get("intent"):
            und.intent = Intent(pending["intent"])
        elif pending and not action:
            if pending["type"] == "cancel_order" and (und.confirmation or und.intent == Intent.CANCEL_ORDER):
                und.intent = Intent.CANCEL_ORDER
            elif pending["type"] == "awaiting_photo" and has_photo:
                und.intent = Intent(pending["intent"])
            elif pending["type"] in ("awaiting_item", "awaiting_order") and und.intent in (
                    Intent.OTHER, Intent.FAQ, Intent.REFUND_REQUEST):
                und.intent = Intent(pending["intent"])
        if forced is not None:
            und.intent = forced
        elif und.wants_human and und.confidence >= 0.6:
            und.intent = Intent.HUMAN_REQUEST

    async def _fail_turn(self) -> None:
        try:
            async with session_scope() as db:
                conv = await db.get(Conversation, self.cid)
                if conv is None:
                    return
                lang = conv.language or "id"
                text = ("Maaf, terjadi kendala saat memproses pesan Anda. Tidak ada perubahan yang dilakukan pada "
                        "pesanan atau saldo Anda. Silakan coba lagi, atau pilih hubungi customer service."
                        if lang == "id" else "Sorry, something went wrong while processing your message. Nothing "
                        "was changed on your order or balance. Please try again, or talk to an agent.")
                await convs.add_message(db, conv, role="ai", content=text, author_name="AI Assistant",
                                        suggested_actions=[{"label": "Hubungi Customer Service" if lang == "id"
                                                            else "Talk to an agent", "action": {"type": "handoff"}}])
                for mid in self.message_ids:
                    m = await db.get(Message, mid)
                    if m is not None and m.state not in (MessageState.COMPLETED, MessageState.ESCALATED):
                        m.state = MessageState.FAILED
                        await convs.append_event(db, self.cid, "message.state", {"message_id": mid, "state": "FAILED"})
        except Exception:  # pragma: no cover
            log.exception("could not record failed turn")

    async def _record_run(self, run_id, turn, outcome, tracker, total_ms, stages, error, response) -> None:
        provider = get_providers().llm
        result = "failed" if error and outcome is None else (
            "escalated" if outcome and outcome.escalation else
            "action" if outcome and outcome.confirmed_success else
            "needs_info" if outcome and outcome.kind == "needs_info" else "answered")
        metrics.AGENT_TURNS.labels(result).inc()
        metrics.AGENT_TURN_LATENCY.observe(total_ms / 1000)
        try:
            async with session_scope() as db:
                db.add(AgentRun(
                    id=run_id, conversation_id=self.cid, message_ids=self.message_ids,
                    intent=outcome.intent.value if outcome else None, workflow=outcome.workflow if outcome else None,
                    outcome=result, escalated=bool(outcome and outcome.escalation), llm_provider=provider.name,
                    model=provider.model, llm_calls=tracker.calls, llm_errors=tracker.errors,
                    input_tokens=tracker.input_tokens, output_tokens=tracker.output_tokens,
                    est_cost_usd=tracker.est_cost_usd, latency_ms=total_ms,
                    first_token_ms=response.first_token_ms if response else None,
                    llm_latency_ms=tracker.latency_ms, retrieval_latency_ms=turn.retrieval_ms if turn else 0,
                    tool_latency_ms=turn.tool_ms if turn else 0, stages=_relative(stages),
                    used_fallback=bool(response and response.used_fallback), error=error,
                ))
        except Exception:  # pragma: no cover
            log.exception("failed to record agent run")
        if outcome is not None and turn is not None:
            # after the reply is persisted, so it never adds customer-facing latency
            with contextlib.suppress(Exception):
                await maybe_compress_summary(self.cid)


def _relative(stages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{k: v for k, v in st.items() if k != "t"} for st in stages][:60]


class ConversationProcessor:
    """One in-process task per conversation + a DB lease so only one process works on it."""

    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task] = {}

    def kick(self, conversation_id: str) -> None:
        task = self._tasks.get(conversation_id)
        if task is not None and not task.done():
            return
        task = asyncio.create_task(self._drain(conversation_id), name=f"conv-{conversation_id}")
        self._tasks[conversation_id] = task
        task.add_done_callback(lambda t, cid=conversation_id: self._tasks.pop(cid, None) if self._tasks.get(cid) is t
                               else None)

    async def wait(self, conversation_id: str) -> None:
        """Wait for the current drain of a conversation (tests / HTTP ``wait=true``)."""
        while (task := self._tasks.get(conversation_id)) is not None:
            await asyncio.shield(task)

    async def wait_all(self) -> None:
        while self._tasks:
            await asyncio.gather(*list(self._tasks.values()), return_exceptions=True)

    async def _claim_batch(self, conversation_id: str) -> list[str]:
        async with session_scope() as db:
            conv = await db.get(Conversation, conversation_id)
            if conv is None or conv.ai_paused or conv.status != ConversationStatus.AI_ACTIVE:
                return []
            rows = (await db.execute(
                select(Message).where(Message.conversation_id == conversation_id, Message.role == "customer",
                                      Message.state == MessageState.RECEIVED).order_by(Message.seq).limit(5)
            )).scalars().all()
            for m in rows:
                m.state = MessageState.PROCESSING
            return [m.id for m in rows]

    async def _drain(self, conversation_id: str) -> None:
        try:
            for _ in range(20):  # bounded: a pathological sender cannot pin this task forever
                async with session_scope() as db:
                    if not await convs.acquire_lease(db, conversation_id, PROCESSOR_ID,
                                                     ttl_s=int(get_settings().agent_turn_timeout_seconds) + 60):
                        return  # another process owns it and will drain the queue
                try:
                    batch = await self._claim_batch(conversation_id)
                    if not batch:
                        return
                    await TurnRunner(conversation_id, batch).run()
                finally:
                    async with session_scope() as db:
                        await convs.release_lease(db, conversation_id, PROCESSOR_ID)
        except Exception:
            log.exception("conversation processor crashed for %s", conversation_id)

    async def recover(self) -> None:
        """On startup: fail turns interrupted by a crash, and resume queued messages."""
        async with session_scope() as db:
            stuck = (await db.execute(select(Message).where(
                Message.role == "customer", Message.state.in_([
                    MessageState.PROCESSING, MessageState.RETRIEVING, MessageState.TOOL_CALLING,
                    MessageState.WAITING_FOR_TOOL, MessageState.GENERATING])))).scalars().all()
            for m in stuck:
                # Tools are idempotent, so the customer can safely resend; don't silently re-run the turn.
                m.state = MessageState.FAILED
                m.error = "Interrupted by a restart"
                await convs.append_event(db, m.conversation_id, "message.state", {"message_id": m.id, "state": "FAILED"})
            stale_ai = (await db.execute(select(Message).where(Message.role == "ai",
                                                               Message.state == MessageState.GENERATING))).scalars().all()
            for m in stale_ai:
                m.state = MessageState.FAILED
                m.content = m.content or "…"
            pending = (await db.execute(select(Message.conversation_id).where(
                Message.role == "customer", Message.state == MessageState.RECEIVED).distinct())).scalars().all()
        for cid in pending:
            self.kick(cid)


processor = ConversationProcessor()
