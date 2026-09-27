"""Shared workflow machinery: the per-turn context, the Outcome contract and order resolution.

Each tool call and retrieval runs in its own short transaction: no database locks are held across
LLM calls, and a financial action is committed (and verified) before any text about it is written.
"""

from __future__ import annotations

import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from app.agent.intents import Entities, Intent
from app.agent.tools.base import ToolContext, ToolResult, executor
from app.core.actor import Actor
from app.db.session import session_scope
from app.domain.risk import RiskAssessment
from app.models import MessageState
from app.rag.retriever import RetrievalResult, retriever


@dataclass
class Understanding:
    intent: Intent
    secondary: list[Intent] = field(default_factory=list)
    confidence: float = 0.5
    language: str = "id"
    sentiment: str = "neutral"
    search_query: str = ""
    entities: Entities = field(default_factory=Entities)
    wants_human: bool = False
    confirmation: str | None = None
    injection_attempt: bool = False
    source: str = "fallback"  # llm | fallback


@dataclass
class Escalation:
    reason: str
    queue: str
    priority: str
    detail: str | None = None
    next_step: str = ""


@dataclass
class Outcome:
    intent: Intent
    workflow: str
    kind: str  # answer | action_done | needs_info | escalate | not_allowed | info | smalltalk
    template: str
    vars: dict[str, Any] = field(default_factory=dict)
    order_id: str | None = None
    facts: list[str] = field(default_factory=list)  # verified system facts
    customer_claim: str | None = None
    retrieval: RetrievalResult | None = None
    policy_refs: list[str] = field(default_factory=list)
    actions_taken: list[str] = field(default_factory=list)
    escalation: Escalation | None = None
    cards: list[dict[str, Any]] = field(default_factory=list)
    suggested_actions: list[dict[str, Any]] = field(default_factory=list)
    pending_action: dict[str, Any] | None = None
    clear_pending: bool = True
    confirmed_success: bool = False
    review_pending: bool = False
    guidance: str = ""
    risk: RiskAssessment | None = None
    use_llm: bool = True
    prewritten: str | None = None  # final text already produced by the tool-calling loop
    knowledge_answer: bool = False


@dataclass
class TurnContext:
    run_id: str
    conversation_id: str
    customer_id: str
    customer_name: str
    customer_tier: str
    language: str
    text: str
    message_ids: list[str]
    understanding: Understanding
    current_order_id: str | None
    pending_action: dict[str, Any] | None
    summary: str | None
    recent: list[tuple[str, str]]
    action: dict[str, Any] | None = None
    has_photo: bool = False
    emit: Callable[[str, dict[str, Any], bool], Awaitable[None]] | None = None
    set_state: Callable[[str], Awaitable[None]] | None = None
    tool_results: list[ToolResult] = field(default_factory=list)
    retrievals: list[RetrievalResult] = field(default_factory=list)
    tool_ms: int = 0
    retrieval_ms: int = 0
    internal: dict[str, Any] = field(default_factory=dict)
    stages: list[dict[str, Any]] = field(default_factory=list)

    @property
    def actor(self) -> Actor:
        return Actor.ai_for(self.customer_id)

    @property
    def intent(self) -> Intent:
        return self.understanding.intent

    def stage(self, name: str, **info: Any) -> None:
        self.stages.append({"stage": name, "t": round(time.perf_counter(), 4), **info})

    async def call(self, name: str, args: dict[str, Any] | None = None, *,
                   confirmed_action: dict[str, Any] | None = None) -> ToolResult:
        if self.set_state:
            await self.set_state(MessageState.TOOL_CALLING)
        started = time.perf_counter()
        deferred: list[tuple[str, dict[str, Any]]] = []

        async def on_event(kind: str, payload: dict[str, Any]) -> None:
            if kind == "tool.completed":
                # Persisted events are written after the tool's transaction commits: writing them from a
                # second session while this one holds its write lock would self-deadlock.
                deferred.append((kind, payload))
            elif self.emit:
                await self.emit(kind, payload, False)

        async with session_scope() as db:
            ctx = ToolContext(db=db, actor=self.actor, conversation_id=self.conversation_id, run_id=self.run_id,
                              confirmed_action=confirmed_action, has_photo_evidence=self.has_photo,
                              language=self.language, on_event=on_event)
            result = await executor.execute(name, args or {}, ctx)
            if "risk" in ctx.internal:
                self.internal["risk"] = ctx.internal["risk"]
            if ctx.internal.get("security_events"):
                self.internal.setdefault("security_events", []).extend(ctx.internal["security_events"])
            if ctx.handoff_request:
                self.internal["handoff_request"] = ctx.handoff_request
            if ctx.internal.get("retrievals"):
                self.internal.setdefault("loop_retrievals", []).extend(ctx.internal["retrievals"])
        if self.emit:
            for kind, payload in deferred:
                await self.emit(kind, payload, True)
        self.tool_ms += int((time.perf_counter() - started) * 1000)
        self.tool_results.append(result)
        self.stage("tool", tool=name, status=result.status, ms=result.latency_ms)
        return result

    async def assess_risk(self, order_id: str, reason: str, amount: int) -> RiskAssessment | None:
        """Deterministic risk routing for escalations. Not a tool: the LLM can neither call nor see it."""
        from app.domain import commerce
        from app.domain.risk import assess_refund_risk

        async with session_scope() as db:
            order = await commerce.get_order(db, order_id)
            customer = await commerce.get_customer(db, self.customer_id)
            if order is None or customer is None or order.customer_id != self.customer_id:
                return None
            assessment = await assess_refund_risk(db, customer=customer, order=order, reason_code=reason,
                                                  amount=amount)
        self.internal["risk"] = assessment
        return assessment

    async def retrieve(self, query: str, domains: list[str] | None = None) -> RetrievalResult:
        if self.set_state:
            await self.set_state(MessageState.RETRIEVING)
        async with session_scope() as db:
            res = await retriever.search(db, query, domains=domains, run_id=self.run_id,
                                         conversation_id=self.conversation_id, original_query=self.text)
        self.retrieval_ms += res.latency_ms
        self.retrievals.append(res)
        self.stage("retrieval", results=len(res.chunks), ms=res.latency_ms, ok=res.ok)
        if self.emit and res.chunks:
            await self.emit("retrieval", {"sources": [
                {"ref": c.ref, "document_id": c.meta.document_id, "version_id": c.meta.version_id,
                 "title": c.meta.title, "version": c.meta.version_label, "section": c.meta.section_path,
                 "page": c.meta.page_start} for c in res.chunks]}, True)
        return res


# ------------------------------------------------------------------------------------------------
# Presentation helpers shared by workflows
# ------------------------------------------------------------------------------------------------
STATUS_LABELS = {
    "id": {"CREATED": "dibuat", "PAYMENT_CONFIRMED": "pembayaran dikonfirmasi",
           "MERCHANT_ACCEPTED": "diterima restoran", "PREPARING": "sedang disiapkan restoran",
           "COURIER_ASSIGNED": "kurir menuju restoran", "PICKED_UP": "sudah diambil kurir",
           "DELIVERING": "sedang diantar", "DELIVERED": "sudah diantar", "CANCELLED": "dibatalkan"},
    "en": {"CREATED": "created", "PAYMENT_CONFIRMED": "payment confirmed", "MERCHANT_ACCEPTED": "accepted by the restaurant",
           "PREPARING": "being prepared", "COURIER_ASSIGNED": "courier heading to the restaurant",
           "PICKED_UP": "picked up by the courier", "DELIVERING": "on the way", "DELIVERED": "delivered",
           "CANCELLED": "cancelled"},
}

WIB = timedelta(hours=7)


def rupiah(amount: int | None) -> str:
    return f"Rp{(amount or 0):,}".replace(",", ".")


def local_time(iso: str | None, with_date: bool = False) -> str:
    if not iso:
        return "-"
    dt = datetime.fromisoformat(iso).astimezone(UTC) + WIB
    return dt.strftime("%d %b %H:%M WIB" if with_date else "%H:%M WIB")


def status_label(status: str, lang: str) -> str:
    return STATUS_LABELS.get(lang, STATUS_LABELS["id"]).get(status, status.lower())


def order_card(view: dict[str, Any], lang: str) -> dict[str, Any]:
    return {
        "kind": "order", "order_id": view["order_id"], "merchant": view.get("merchant"),
        "status": view["status"], "status_label": status_label(view["status"], lang), "total": view.get("total"),
        "items": view.get("items", []), "eta_at": view.get("eta_at"), "delivered_at": view.get("delivered_at"),
        "courier": view.get("courier"), "timeline": view.get("timeline", [])[-8:],
    }


def order_facts(view: dict[str, Any]) -> list[str]:
    facts = [f"Order {view['order_id']} from {view.get('merchant')}: status {view['status']}, total "
             f"{rupiah(view.get('total'))}, paid via {view.get('payment_method')}"]
    items = ", ".join(f"{i['quantity']}x {i['name']} ({rupiah(i['price'])})" for i in view.get("items", []))
    if items:
        facts.append(f"Items ordered: {items}")
    if view.get("eta_at") and view["status"] not in ("DELIVERED", "CANCELLED"):
        facts.append(f"ETA {local_time(view['eta_at'])}")
    if view.get("delivered_at"):
        facts.append(f"Marked delivered at {local_time(view['delivered_at'], True)}")
    return facts


def reply(label: str, text: str | None = None) -> dict[str, Any]:
    return {"label": label, "action": {"type": "reply", "text": text or label}}


def handoff_action(lang: str) -> dict[str, Any]:
    return {"label": "Hubungi Customer Service" if lang == "id" else "Talk to an agent", "action": {"type": "handoff"}}


def new_pending(kind: str, *, intent: Intent, order_id: str | None = None, minutes: int = 15,
                **data: Any) -> dict[str, Any]:
    import secrets

    return {"id": f"pa_{secrets.token_hex(6)}", "type": kind, "intent": intent.value, "order_id": order_id,
            "expires_at": (datetime.now(UTC) + timedelta(minutes=minutes)).isoformat(), "data": data}


def pending_valid(p: dict[str, Any] | None) -> bool:
    return bool(p) and datetime.fromisoformat(p["expires_at"]) > datetime.now(UTC)  # type: ignore[index]


# ------------------------------------------------------------------------------------------------
# Order resolution
# ------------------------------------------------------------------------------------------------
IN_PROGRESS = {"CREATED", "PAYMENT_CONFIRMED", "MERCHANT_ACCEPTED", "PREPARING", "COURIER_ASSIGNED", "PICKED_UP",
               "DELIVERING"}


def _fits(o: dict[str, Any], purpose: str) -> bool:
    placed = datetime.fromisoformat(o["placed_at"])
    age = datetime.now(UTC) - placed
    if purpose == "in_progress":
        return o["status"] in IN_PROGRESS
    if purpose == "recent_delivered":
        return o["status"] == "DELIVERED" and age < timedelta(hours=48)
    if purpose == "active_or_recent":
        return o["status"] in IN_PROGRESS or (o["status"] == "DELIVERED" and age < timedelta(hours=48))
    return age < timedelta(days=14)


async def resolve_order(turn: TurnContext, purpose: str) -> dict[str, Any] | Outcome:
    """Returns the order view, or an Outcome asking the customer to pick / correct the order."""
    lang = turn.language
    action_order = (turn.action or {}).get("order_id") if (turn.action or {}).get("type") == "select_order" else None
    candidate = action_order or turn.understanding.entities.order_id or turn.current_order_id
    if candidate:
        res = await turn.call("get_order", {"order_id": candidate})
        if res.ok:
            return res.data
        if res.status == "error":
            return tool_failure_outcome(turn, "get_order")
        # "denied" = not on this customer's account (never reveal whether it exists elsewhere)
        explicit = bool(action_order or turn.understanding.entities.order_id)
        if explicit:
            recent = await turn.call("list_recent_orders", {"limit": 5})
            return Outcome(
                intent=turn.intent, workflow="order_resolution", kind="needs_info", template="order_not_found",
                vars={"order_id": candidate}, facts=[f"Order {candidate} does not exist on this customer's account"],
                suggested_actions=_order_choices(recent.data.get("orders", []) if recent.ok else [], lang),
                pending_action=new_pending("awaiting_order", intent=turn.intent), clear_pending=False,
                guidance="Tell the customer this order number was not found on their account and ask them to pick "
                         "one of their recent orders. Do not reveal whether the order exists elsewhere.",
            )
    recent = await turn.call("list_recent_orders", {"limit": 8})
    if not recent.ok:
        return tool_failure_outcome(turn, "list_recent_orders")
    orders = recent.data.get("orders", [])
    fitting = [o for o in orders if _fits(o, purpose)]
    if len(fitting) == 1:
        res = await turn.call("get_order", {"order_id": fitting[0]["order_id"]})
        if res.ok:
            return res.data
        return tool_failure_outcome(turn, "get_order")
    if not orders:
        return Outcome(intent=turn.intent, workflow="order_resolution", kind="info", template="no_orders",
                       facts=["Customer has no orders on record"], suggested_actions=[handoff_action(lang)],
                       guidance="Tell the customer no orders were found on their account.")
    choices = fitting or orders[:4]
    if purpose == "in_progress" and not fitting:
        return Outcome(intent=turn.intent, workflow="order_resolution", kind="info", template="no_active_orders",
                       facts=["Customer has no orders in progress"], suggested_actions=_order_choices(orders[:3], lang),
                       guidance="Tell the customer they have no orders in progress right now.")
    return Outcome(
        intent=turn.intent, workflow="order_resolution", kind="needs_info", template="ask_order",
        facts=[f"Customer has {len(choices)} possible orders: " + ", ".join(o["order_id"] for o in choices[:4])],
        suggested_actions=_order_choices(choices[:4], lang),
        pending_action=new_pending("awaiting_order", intent=turn.intent), clear_pending=False,
        guidance="Ask which order the customer means; the order options are shown as buttons.",
    )


def _order_choices(orders: list[dict[str, Any]], lang: str) -> list[dict[str, Any]]:
    out = []
    for o in orders[:4]:
        label = f"{o['order_id']} · {o['merchant']} · {status_label(o['status'], lang)}"
        out.append({"label": label, "action": {"type": "select_order", "order_id": o["order_id"]}})
    return out


def tool_failure_outcome(turn: TurnContext, tool: str) -> Outcome:
    return Outcome(
        intent=turn.intent, workflow="tool_failure", kind="escalate", template="tool_failure",
        facts=[f"System tool {tool} failed; no changes were made"],
        escalation=Escalation(reason="tool_failure", queue="general", priority="medium",
                              detail=f"{tool} failed during {turn.intent.value}",
                              next_step="Retry the lookup and continue the customer's request manually."),
        guidance="Apologise: a system problem prevented completing the request, nothing was changed, and a human "
                 "agent will continue. Do not claim any action succeeded.",
        use_llm=False,
    )
