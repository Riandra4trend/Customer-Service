"""Shared workflow machinery: the per-turn context, the Outcome contract and order resolution.

Each tool call and retrieval runs in its own short transaction: no database locks are held across
LLM calls, and a financial action is committed (and verified) before any text about it is written.
"""

from __future__ import annotations

import re
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from app.agent.intents import Entities, Intent, says_marked_delivered
from app.agent.templates import VERTICAL_LABELS, order_status_label, wib_date, wib_datetime, wib_time
from app.agent.tools.base import ToolContext, ToolResult, executor
from app.core.actor import Actor
from app.db.session import session_scope
from app.domain.risk import RiskAssessment
from app.models import MessageState
from app.rag.retriever import RetrievalResult, retriever
from app.rag.text import CONCEPT_TOKENS, is_stopword, tokenize, vertical_hint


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

    @property
    def claim(self) -> dict[str, Any] | None:
        """The structured complaint sent by the order page's complaint form (action type "claim")."""
        action = self.action or {}
        return action if action.get("type") == "claim" else None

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

    async def retrieve(self, query: str, domains: list[str] | None = None, *,
                       vertical: str | None = None) -> RetrievalResult:
        """Knowledge search; ``vertical`` (the order's service, MARKET / FOOD) favours that service's documents."""
        if self.set_state:
            await self.set_state(MessageState.RETRIEVING)
        async with session_scope() as db:
            res = await retriever.search(db, query, domains=domains, run_id=self.run_id,
                                         conversation_id=self.conversation_id, original_query=self.text,
                                         vertical=vertical)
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
WIB = timedelta(hours=7)
IN_PROGRESS = {"AWAITING_PAYMENT", "PAID", "PROCESSING", "SHIPPED"}
NOT_SHIPPED = {"AWAITING_PAYMENT", "PAID", "PROCESSING"}


def rupiah(amount: int | None) -> str:
    return f"Rp{(amount or 0):,}".replace(",", ".")


def tr(lang: str, id_text: str, en_text: str) -> str:
    """Pick the conversation language's text (case summaries follow the chat language)."""
    return en_text if lang == "en" else id_text


def local_time(iso: str | None, with_date: bool = False) -> str:
    """Kept for callers that only need a clock time (use templates.wib_* for dates)."""
    if not iso:
        return "-"
    return wib_datetime(iso, "id") if with_date else wib_time(iso)


def status_label(status: str, lang: str, vertical: str = "MARKET") -> str:
    return order_status_label(status, lang, vertical)


def vertical_of(view: dict[str, Any]) -> str:
    return (view.get("vertical") or "MARKET").upper()


def item_label(item: dict[str, Any], *, with_qty: bool = False) -> str:
    name = item.get("name") or ""
    if item.get("variant"):
        name = f"{name} ({item['variant']})"
    qty = item.get("quantity")
    return f"{qty} × {name}" if with_qty and qty else name


def order_card(view: dict[str, Any], lang: str) -> dict[str, Any]:
    vertical = vertical_of(view)
    return {
        "kind": "order", "order_id": view["order_id"], "vertical": vertical, "merchant": view.get("merchant"),
        "merchant_badge": view.get("merchant_badge"), "status": view["status"],
        "status_label": status_label(view["status"], lang, vertical), "total": view.get("total"),
        "items": [{"item_id": i.get("item_id"), "name": i.get("name"), "variant": i.get("variant"),
                   "quantity": i.get("quantity"), "price": i.get("price")} for i in view.get("items", [])],
        "subtotal": view.get("subtotal"), "delivery_fee": view.get("delivery_fee"),
        "service_fee": view.get("service_fee"), "discount": view.get("discount"),
        "shipping_discount": view.get("shipping_discount"), "eta_at": view.get("eta_at"),
        "eta_minutes": view.get("eta_minutes"), "delivered_at": view.get("delivered_at"),
        "courier": view.get("courier"), "driver": view.get("driver"), "timeline": view.get("timeline", [])[-8:],
    }


def order_facts(view: dict[str, Any]) -> list[str]:
    vertical = vertical_of(view)
    kind = "Food order" if vertical == "FOOD" else "Marketplace order"
    facts = [(f"{kind} {view['order_id']} from {view.get('merchant')}: status {view['status']}, total "
             f"{rupiah(view.get('total'))} (subtotal {rupiah(view.get('subtotal'))}, shipping "
             f"{rupiah(view.get('delivery_fee'))}, service fee {rupiah(view.get('service_fee'))}, discounts "
             f"{rupiah((view.get('discount') or 0) + (view.get('shipping_discount') or 0))}), paid via "
             f"{view.get('payment_method')}")]
    items = ", ".join(f"{i['quantity']}x {item_label(i)} ({rupiah(i['price'])} each)" for i in view.get("items", []))
    if items:
        facts.append(f"Items ordered: {items}")
    courier, driver = view.get("courier"), view.get("driver")
    if courier:
        facts.append(f"Shipped with {courier['name']} ({courier.get('service') or '-'}), tracking number "
                     f"{courier.get('tracking_number') or '-'}")
    if driver:
        facts.append(f"Driver {driver['name']} ({driver.get('vehicle') or '-'}, {driver.get('plate') or '-'})")
    if view.get("eta_at") and view["status"] in IN_PROGRESS:
        facts.append(f"Estimated arrival {wib_datetime(view['eta_at'], 'en')}"
                     + (f" (in about {view['eta_minutes']} min)" if view.get("eta_minutes") is not None else ""))
    if view.get("delivered_at"):
        facts.append(f"Marked delivered at {wib_datetime(view['delivered_at'], 'en')}")
    timeline = view.get("timeline") or []
    if timeline:
        last = timeline[-1]
        facts.append(f"Latest event ({wib_datetime(last['at'], 'en')}): {last['description']}")
    return facts


def reply(label: str, text: str | None = None, **action: Any) -> dict[str, Any]:
    return {"label": label, "action": {"type": "reply", "text": text or label, **action}}


def handoff_action(lang: str) -> dict[str, Any]:
    return {"label": "Hubungi Customer Service" if lang == "id" else "Talk to an agent", "action": {"type": "handoff"}}


def new_pending(kind: str, *, intent: Intent, order_id: str | None = None, minutes: int = 15,
                **data: Any) -> dict[str, Any]:
    return {"id": f"pa_{secrets.token_hex(6)}", "type": kind, "intent": intent.value, "order_id": order_id,
            "expires_at": (datetime.now(UTC) + timedelta(minutes=minutes)).isoformat(), "data": data}


def pending_valid(p: dict[str, Any] | None) -> bool:
    return bool(p) and datetime.fromisoformat(p["expires_at"]) > datetime.now(UTC)  # type: ignore[index]


# ------------------------------------------------------------------------------------------------
# Order resolution
# ------------------------------------------------------------------------------------------------
_ACTION_ORDER_TYPES = ("select_order", "reply", "select_items", "claim", "confirm", "decline")


def action_order_id(turn: TurnContext) -> str | None:
    action = turn.action or {}
    if action.get("type") in _ACTION_ORDER_TYPES and isinstance(action.get("order_id"), str):
        return action["order_id"].strip().upper() or None
    return None


def _fits(o: dict[str, Any], purpose: str) -> bool:
    status = o["status"]
    if purpose == "in_progress":
        return status in IN_PROGRESS
    if purpose == "cancellable":
        return status in NOT_SHIPPED
    if purpose == "recent_delivered":
        return status == "DELIVERED"
    if purpose == "active_or_recent":
        return status in IN_PROGRESS or status == "DELIVERED"
    if purpose == "complaint":
        return status in ("DELIVERED", "SHIPPED", "PROCESSING", "PAID")
    placed = datetime.fromisoformat(o["placed_at"])
    return datetime.now(UTC) - placed < timedelta(days=14)


# Words of an item or store name that do not identify a product.
GENERIC_ITEM_TOKENS = frozenset({
    "item", "order", "package", "isi", "pcs", "set", "pack", "ml", "gr", "kg", "cm", "1m", "warna", "ukuran", "size",
    "variant", "variasi", "ori", "original", "premium", "new", "baru", "food", "makanan", "minuman", "minum", "drink",
    "meal", "merchant", "official", "shop", "mall", "porsi", "regular", "reguler"})
# Dish heads shared by many menu items: "es" alone does not tell "Es Teh Manis" from "es cendol".
_WEAK_HEADS = frozenset({"es", "nasi", "air", "jus", "teh", "kopi", "roti", "mie", "mi", "ayam", "sate", "martabak",
                         "susu", "kue"})
# Complaint words that can follow a product name without being part of it ("es tehnya tumpah", "mouse datang rusak").
_NON_ITEM_WORDS = frozenset({
    "datang", "dateng", "sampai", "nyampe", "terima", "diterima", "menerima", "nerima", "salah", "beda", "berbeda",
    "dingin", "basi", "malah", "cuma", "hanya", "saja", "semua", "sama", "lagi", "sekali", "kayak", "seperti", "tapi",
    "tetapi", "harusnya", "seharusnya", "mestinya", "gak", "nggak", "ga", "gk", "tdk", "engga", "enggak", "nih",
    "wrong", "cold", "stale", "only", "just", "all", "again", "but", "never", "didn't", "isn't", "wasn't", "no", "none",
    "beli", "dibeli", "dapat", "dapet", "got", "received", "came", "pertama", "kedua", "ketiga", "satu", "dua", "tiga",
    "empat", "lima", "first", "second", "third", "one", "two", "three", "ternyata", "masih", "still", "sekarang", "now",
    "kemarin", "tadi", "today", "yesterday", "pakai", "pake", "pas", "buka", "dibuka", "opened", "mau", "ingin",
    "want", "minta", "bantu", "help", "cek", "check", "status", "mana", "where", "kapan", "when", "kenapa", "why"})
_ORDER_REF_RX = re.compile(r"\bord-?\d+\b", re.IGNORECASE)
# Which statuses come first in an order picker, by what the customer is asking about.
_RANKS = {
    "status": ("SHIPPED", "PROCESSING", "PAID", "AWAITING_PAYMENT", "DELIVERED", "COMPLETED", "CANCELLED"),
    "late": ("SHIPPED", "DELIVERED", "PROCESSING", "PAID", "AWAITING_PAYMENT", "COMPLETED", "CANCELLED"),
    "delivered": ("DELIVERED", "SHIPPED", "PROCESSING", "PAID", "AWAITING_PAYMENT", "COMPLETED", "CANCELLED"),
    "cancel": ("AWAITING_PAYMENT", "PAID", "PROCESSING", "SHIPPED", "DELIVERED", "COMPLETED", "CANCELLED"),
}


def _candidate_word(tok: str) -> bool:
    return not (tok in GENERIC_ITEM_TOKENS or tok in CONCEPT_TOKENS or tok in _NON_ITEM_WORDS or is_stopword(tok)
                or tok.isdigit() or len(tok) < 2 or (tok.startswith("ord-") and tok[4:].isdigit()))


def item_words(text: str) -> list[str]:
    """Message words that could name a product or a store (no problem words, order numbers or filler)."""
    return [t for t in tokenize(_ORDER_REF_RX.sub(" ", text or "")) if _candidate_word(t)]


def item_overlap(text: str, names: str) -> set[str]:
    """Words of the message that name one of these products: shared words that identify something.

    A dish head shared by many menu items ("es", "nasi") only counts when the word after it fits too: "es teh"
    matches "Es Teh Manis", "es cendol" does not. Prefixes of four letters or more count ("mous" ~ "mouse").
    """
    name_toks = {t for t in tokenize(names or "") if t not in GENERIC_ITEM_TOKENS and not t.isdigit()}
    if not name_toks:
        return set()
    seq = tokenize(_ORDER_REF_RX.sub(" ", text or ""), keep_stopwords=True)
    common: set[str] = set()
    for tok in seq:
        if not _candidate_word(tok):
            continue
        if tok in name_toks or (len(tok) >= 4 and any(n.startswith(tok) or tok.startswith(n)
                                                      for n in name_toks if len(n) >= 4)):
            common.add(tok)
    if common and not common - _WEAK_HEADS:
        for idx, tok in enumerate(seq[:-1]):
            nxt = seq[idx + 1]
            if tok in common and _candidate_word(nxt) and len(nxt) >= 3 and nxt not in name_toks:
                return set()
    return common


def _store_match(text: str, merchant: str | None) -> set[str]:
    """Every distinctive word of the store name appears in the message ("pesanan dari Arka Sport")."""
    toks = {t for t in tokenize(merchant or "") if _candidate_word(t)}
    msg = set(tokenize(_ORDER_REF_RX.sub(" ", text or "")))
    return toks if toks and toks <= msg else set()


def _order_overlap(text: str, o: dict[str, Any]) -> int:
    items = o.get("items")
    if isinstance(items, list):  # an order view
        items = " ".join(f"{i.get('name', '')} {i.get('variant') or ''}" for i in items)
    return len(item_overlap(text, str(items or ""))) + len(_store_match(text, o.get("merchant")))


def _item_matches(text: str, orders: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The orders whose products / store the message names best (empty when it names none)."""
    if not item_words(text):
        return []
    scored = [(score, o) for o in orders if (score := _order_overlap(text, o)) > 0]
    if not scored:
        return []
    best = max(score for score, _ in scored)
    return [o for score, o in scored if score == best]


def _rank(turn: TurnContext, purpose: str, text: str) -> tuple[str, ...]:
    if purpose == "cancellable":
        return _RANKS["cancel"]
    if purpose in ("recent_delivered", "complaint"):
        return _RANKS["delivered"]
    if turn.intent == Intent.ORDER_NOT_RECEIVED:
        delivered = says_marked_delivered(text) or _SAID_DELIVERED_RX.search(text)
        return _RANKS["delivered"] if delivered else _RANKS["late"]
    return _RANKS["status"]


def _ranked(orders: list[dict[str, Any]], ranks: tuple[str, ...]) -> list[dict[str, Any]]:
    pos = {status: i for i, status in enumerate(ranks)}
    return sorted(orders, key=lambda o: pos.get(o["status"], len(pos)))  # stable: newest first within a status


_LATE_CUE_RX = re.compile(r"\b(?:telat|terlambat|kelamaan|kelewat|late|delayed|overdue|lama (?:banget|sekali|bgt))\b|"
                          r"lewat (?:dari )?(?:estimasi|eta|perkiraan)", re.IGNORECASE)
_COURIER_CUE_RX = re.compile(r"\b(?:driver|kurir|ojol|courier|rider)\w*", re.IGNORECASE)
# "kurir bilang sudah diantar tapi …", "says it was delivered but …": about an order shown as delivered
_SAID_DELIVERED_RX = re.compile(r"\b(?:sudah|udah|dah|sdh|already|was|been)\s+(?:di)?(?:antar|kirim|taruh|titip|"
                                r"delivered|dropped)\w*\b.{0,50}\b(?:tapi|tetapi|padahal|namun|but|yet)\b",
                                re.IGNORECASE)


def _most_relevant(turn: TurnContext, purpose: str, text: str, fitting: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Narrow the candidates of a status / "it's late" question to the orders still on their way (a delivered order
    is not late and has no driver any more), and a question about the driver / courier to the one order that is with
    a driver or courier right now. Unchanged when nothing is on its way."""
    # "terlambat", "drivernya belum datang": on its way; "katanya sudah tiba tapi …": the delivered ones count
    late = turn.intent == Intent.ORDER_NOT_RECEIVED and bool(
        _LATE_CUE_RX.search(text) or _COURIER_CUE_RX.search(text)) and not (
        says_marked_delivered(text) or _SAID_DELIVERED_RX.search(text))
    if purpose != "active_or_recent" or not (turn.intent == Intent.ORDER_STATUS or late):
        return fitting
    moving = [o for o in fitting if o["status"] in IN_PROGRESS]
    if not moving:
        return fitting
    shipped = [o for o in moving if o["status"] == "SHIPPED"]
    return shipped if shipped and _COURIER_CUE_RX.search(text) else moving


def complaint_text(turn: TurnContext) -> str:
    """The customer's own words about the problem. A click on an order button carries only its label, so the
    message that raised the "which order?" question (kept on that question) speaks for it; a short typed answer
    ("ORD-11003", "yang kedua") is read together with it."""
    pend = turn.pending_action if pending_valid(turn.pending_action) else None
    stored = ""
    if pend and pend.get("type") == "awaiting_order":
        stored = str((pend.get("data") or {}).get("text") or "")
    if (turn.action or {}).get("type") == "select_order":
        return stored
    if stored and pend and turn.intent.value == pend.get("intent") and len(item_words(turn.text)) <= 2:
        return f"{stored} {turn.text}"
    return turn.text


async def _load_order(turn: TurnContext, order_id: str) -> dict[str, Any] | Outcome:
    res = await turn.call("get_order", {"order_id": order_id})
    return res.data if res.ok else tool_failure_outcome(turn, "get_order")


def _ask_order(turn: TurnContext, choices: list[dict[str, Any]], text: str) -> Outcome:
    more = ""
    if len(choices) > 4:  # only the four most relevant fit as buttons
        more = (" Jika tidak ada di daftar, ketik nomor pesanannya (contoh: ORD-12345)." if turn.language == "id"
                else " If it isn't listed, type the order number (e.g. ORD-12345).")
    return Outcome(
        intent=turn.intent, workflow="order_resolution", kind="needs_info", template="ask_order", vars={"more": more},
        facts=[f"Customer has {len(choices)} possible orders: " + ", ".join(o["order_id"] for o in choices[:4])
               + (f" (+{len(choices) - 4} more)" if len(choices) > 4 else "")],
        suggested_actions=order_choices(choices[:4], turn.language),
        pending_action=new_pending("awaiting_order", intent=turn.intent, text=text[:300]), clear_pending=False,
        guidance="Ask which order the customer means; the order options are shown as buttons"
                 + (" (only the most relevant four: the customer may also type another order number)."
                    if more else "."),
    )


def _no_orders_in_vertical(turn: TurnContext, vertical: str, orders: list[dict[str, Any]], ranks: tuple[str, ...],
                           text: str) -> Outcome:
    """The message is about food (or a parcel) but the customer has no order of that service: say so and list the
    orders they do have, instead of silently answering about an order of the other service."""
    lang = "id" if turn.language == "id" else "en"
    listed = _ranked([o for o in orders if o["status"] != "CANCELLED"] or orders, ranks)[:4]
    return Outcome(
        intent=turn.intent, workflow="order_resolution", kind="needs_info", template="no_orders_vertical",
        vars={"service": VERTICAL_LABELS[lang].get(vertical, vertical)},
        facts=[f"Customer has no {vertical} orders; other orders: " + ", ".join(o["order_id"] for o in listed)],
        suggested_actions=order_choices(listed, lang) + [handoff_action(lang)],
        pending_action=new_pending("awaiting_order", intent=turn.intent, text=text[:300]) if listed else None,
        clear_pending=False,
        guidance="Say no order of that service was found on the account and ask which of their orders they mean "
                 "(buttons), or offer a human agent.",
    )


async def resolve_order(turn: TurnContext, purpose: str, *, use_current: bool = True) -> dict[str, Any] | Outcome:
    """Returns the order view, or an Outcome asking the customer to pick / correct the order.

    An order number (typed or from a button) always wins. Otherwise the order in context stays, unless the message
    names a product or store only other orders have, or speaks about food while that order is a parcel (or vice
    versa). Without an order in context: a named product / store picks the order, then the orders that fit the
    request (and the vertical the message speaks about); several candidates become a picker ranked by what is asked
    (in-progress first for status, shipped first for late, delivered first for complaints).
    """
    lang = turn.language
    action_order = action_order_id(turn)
    explicit_id = action_order or turn.understanding.entities.order_id
    candidate = explicit_id or (turn.current_order_id if use_current else None)
    text = complaint_text(turn)
    hint = None if explicit_id else vertical_hint(text)
    orders: list[dict[str, Any]] | None = None
    if candidate:
        res = await turn.call("get_order", {"order_id": candidate})
        if res.ok:
            view = res.data
            switch_vertical = bool(hint and hint != vertical_of(view))
            if explicit_id or _order_overlap(text, view) or not (item_words(text) or switch_vertical):
                return view
            recent = await turn.call("list_recent_orders", {"limit": 20})
            if not recent.ok:
                return view
            orders = recent.data.get("orders", [])
            others = [o for o in orders if o["order_id"] != view["order_id"]]
            # (asking about food while the order in context is a parcel, with no food order at all: say so below)
            if not (_item_matches(text, others) or switch_vertical):
                return view
        elif res.status == "error":
            return tool_failure_outcome(turn, "get_order")
        elif explicit_id:
            # "denied" = not on this customer's account (never reveal whether it exists elsewhere)
            recent = await turn.call("list_recent_orders", {"limit": 20})
            listed = _ranked(recent.data.get("orders", []) if recent.ok else [], _rank(turn, purpose, text))
            return Outcome(
                intent=turn.intent, workflow="order_resolution", kind="needs_info", template="order_not_found",
                vars={"order_id": candidate}, facts=[f"Order {candidate} does not exist on this customer's account"],
                suggested_actions=order_choices([o for o in listed if o["status"] != "CANCELLED"][:4], lang),
                pending_action=new_pending("awaiting_order", intent=turn.intent, text=text[:300]),
                clear_pending=False,
                guidance="Tell the customer this order number was not found on their account and ask them to pick one "
                         "of their recent orders. Do not reveal whether the order exists elsewhere.",
            )
    if orders is None:
        recent = await turn.call("list_recent_orders", {"limit": 20})
        if not recent.ok:
            return tool_failure_outcome(turn, "list_recent_orders")
        orders = recent.data.get("orders", [])
    if not orders:
        return Outcome(intent=turn.intent, workflow="order_resolution", kind="info", template="no_orders",
                       facts=["Customer has no orders on record"], suggested_actions=[handoff_action(lang)],
                       guidance="Tell the customer no orders were found on their account.")
    ranks = _rank(turn, purpose, text)
    named = _item_matches(text, orders)
    if named:
        named_fitting = [o for o in named if _fits(o, purpose)]
        if len(named) == 1 or len(named_fitting) == 1:
            return await _load_order(turn, (named if len(named) == 1 else named_fitting)[0]["order_id"])
        return _ask_order(turn, _ranked(named_fitting or named, ranks), text)
    if hint and any(vertical_of(o) == hint for o in orders):
        orders = [o for o in orders if vertical_of(o) == hint]
    elif hint:
        return _no_orders_in_vertical(turn, hint, orders, ranks, text)
    fitting = _most_relevant(turn, purpose, text, [o for o in orders if _fits(o, purpose)])
    if len(fitting) == 1:
        return await _load_order(turn, fitting[0]["order_id"])
    if not fitting and purpose in ("in_progress", "cancellable"):
        template = "no_cancellable_orders" if purpose == "cancellable" else "no_active_orders"
        return Outcome(intent=turn.intent, workflow="order_resolution", kind="info", template=template,
                       facts=[f"Customer has no orders that are {purpose.replace('_', ' ')}"],
                       suggested_actions=order_choices(orders[:3], lang),
                       pending_action=new_pending("awaiting_order", intent=turn.intent, text=text[:300]),
                       clear_pending=False,
                       guidance="Tell the customer none of their orders fits right now; their latest orders are shown "
                                "as buttons.")
    choices = fitting or [o for o in orders if o["status"] != "CANCELLED"] or orders
    return _ask_order(turn, _ranked(choices, ranks), text)


def order_choices(orders: list[dict[str, Any]], lang: str) -> list[dict[str, Any]]:
    """One button per order: "ORD-10001 · Rumah Rapi Store · Sedang dikirim" (with Belanja/Makanan when mixed)."""
    shown = orders[:4]
    mixed = len({(o.get("vertical") or "MARKET") for o in shown}) > 1
    out = []
    for o in shown:
        vertical = (o.get("vertical") or "MARKET").upper()
        label = f"{o['order_id']} · {o['merchant']} · {status_label(o['status'], lang, vertical)}"
        if mixed:
            label = f"{VERTICAL_LABELS['id' if lang == 'id' else 'en'][vertical]} · {label}"
        out.append({"label": label, "action": {"type": "select_order", "order_id": o["order_id"]}})
    return out


def eta_phrase(view: dict[str, Any], lang: str) -> str:
    """"estimasi tiba besok (8 Okt)" (parcels) or "estimasi tiba 12:45 WIB (±12 menit lagi)" (food)."""
    if not view.get("eta_at"):
        return ""
    if vertical_of(view) == "FOOD":
        mins = view.get("eta_minutes")
        extra = ((f" (±{mins} menit lagi)" if lang == "id" else f" (about {mins} min)") if mins else "")
        return (f"estimasi tiba {wib_time(view['eta_at'])}{extra}" if lang == "id"
                else f"estimated arrival {wib_time(view['eta_at'])}{extra}")
    return (f"estimasi tiba {wib_date(view['eta_at'], lang)}" if lang == "id"
            else f"estimated arrival {wib_date(view['eta_at'], lang)}")


def tool_failure_outcome(turn: TurnContext, tool: str) -> Outcome:
    return Outcome(
        intent=turn.intent, workflow="tool_failure", kind="escalate", template="tool_failure",
        facts=[f"System tool {tool} failed; no changes were made"],
        escalation=Escalation(reason="tool_failure", queue="general", priority="medium",
                              detail=f"{tool} failed during {turn.intent.value}",
                              next_step=tr(turn.language, "Ulangi pengecekan lalu lanjutkan permintaan pelanggan "
                                                          "secara manual.",
                                           "Retry the lookup and continue the customer's request manually.")),
        guidance="Apologise: a system problem prevented completing the request, nothing was changed, and a human agent "
                 "will continue. Do not claim any action succeeded.",
        use_llm=False,
    )
