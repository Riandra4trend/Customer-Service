"""Idempotent demo seeding. Knowledge goes through the real ingestion + approval pipeline.

    uv run python -m app.seed.seed            # seed if empty
    uv run python -m app.seed.seed --reset    # wipe the dev database and reseed (refreshes relative times)

The ``add_*`` helpers turn the store / product / order / voucher / case specs of ``app.seed.data`` (and the
sample pack, which reuses them) into rows, so both packs are written the same way. A knowledge version whose
ingestion fails (e.g. an embedding provider outage) is logged and left unpublished; the seed carries on and
prints a summary instead of crashing.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
from collections.abc import Iterable, Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.actor import Actor
from app.core.security import hash_password
from app.db.session import session_scope
from app.models import (
    Case,
    CaseAssignment,
    CaseNote,
    Conversation,
    ConversationEvent,
    ConversationStatus,
    Courier,
    Customer,
    DeliveryEvidence,
    Document,
    DocumentVersion,
    KnowledgeCategory,
    Merchant,
    Order,
    OrderEvent,
    OrderItem,
    Payment,
    PolicyRuleSet,
    ProcessingStatus,
    Product,
    Refund,
    SystemState,
    User,
    Voucher,
    VoucherAttempt,
)
from app.seed import data as D

log = logging.getLogger(__name__)
KNOWLEDGE_DIR = Path(__file__).resolve().parent / "knowledge"
SEED_KEY = "seed_version"
SEED_VERSION = 3  # 2 = marketplace dataset, 3 = super app (marketplace + food delivery, catalogue)

_EVENT_ACTORS = {"ORDER_CREATED": "customer", "SELLER_PROCESSING": "seller", "SHIPPED": "courier",
                 "IN_TRANSIT": "courier", "OUT_FOR_DELIVERY": "courier", "DELIVERED": "courier",
                 "DELIVERY_FAILED": "courier", "RESTAURANT_ACCEPTED": "seller", "DRIVER_ASSIGNED": "system",
                 "PICKED_UP": "courier"}
_REQUESTERS = {"agent": "agent@cs.local", "supervisor": "supervisor@cs.local"}
# Vertical of every store of both packs (voucher attempts carry the vertical of their cart).
_STORE_VERTICALS = {m["id"]: m.get("vertical", "MARKET") for m in D.MERCHANTS}


async def seed_all() -> bool:
    """Seed the base demo data once (returns False when already seeded).

    Resumable: if a previous run stopped during the knowledge step, the core data is kept and only the
    missing documents are loaded. Knowledge files are checked before anything is written.
    """
    async with session_scope() as db:
        if await db.get(SystemState, SEED_KEY) is not None:
            return False
        core_done = await db.get(Customer, D.CUSTOMERS[0]["id"]) is not None
    missing = [f for doc in D.KNOWLEDGE for f, _, _ in doc["versions"] if not (KNOWLEDGE_DIR / f).is_file()]
    if missing:
        raise FileNotFoundError(f"Knowledge files missing in {KNOWLEDGE_DIR}: {', '.join(missing)}")
    log.info("seeding demo data…")
    if not core_done:
        await _seed_core()
    await _seed_knowledge()
    async with session_scope() as db:
        db.add(SystemState(key=SEED_KEY, value={"version": SEED_VERSION, "at": datetime.now(UTC).isoformat()}))
    log.info("demo data ready")
    return True


# ------------------------------------------------------------------------------------------------
# Shared builders (base pack + sample pack)
# ------------------------------------------------------------------------------------------------
def at(now: datetime, minutes: float | None) -> datetime | None:
    return None if minutes is None else now + timedelta(minutes=minutes)


def policy_label_at(policy_key: str, when: datetime) -> str:
    """The policy version that was in force at ``when`` (by the effective dates of D.POLICY_RULES), labelled
    like ``RuleSet.label`` ("refund-policy v3.1", "food-refund-policy v2.0")."""
    from app.domain.policy import policy_label

    rows = sorted((r for r in D.POLICY_RULES if r["policy_key"] == policy_key), key=lambda r: r["effective"])
    label = rows[0]["version_label"] if rows else "default"
    for r in rows:
        if datetime.fromisoformat(r["effective"]).replace(tzinfo=UTC) <= when:
            label = r["version_label"]
    return policy_label(policy_key, label)


def add_customers(db: AsyncSession, customers: Iterable[Mapping[str, Any]], now: datetime) -> None:
    for c in customers:
        db.add(Customer(id=c["id"], name=c["name"], email=c["email"], phone=c["phone"], tier=c["tier"],
                        city=c["city"], default_address=c["address"], language=c["language"],
                        account_status=c.get("account_status", "ACTIVE"),
                        joined_at=now - timedelta(days=c["age_days"])))


def add_catalogue(db: AsyncSession, merchants: Iterable[Mapping[str, Any]],
                  couriers: Iterable[Mapping[str, Any]]) -> None:
    """Stores / restaurants and couriers / drivers (flush before ``add_products``)."""
    for m in merchants:
        db.add(Merchant(id=m["id"], name=m["name"], vertical=m.get("vertical", "MARKET"), badge=m.get("badge"),
                        city=m["city"], phone=m["phone"], rating=m["rating"], rating_count=m.get("rating_count", 0),
                        description=m.get("description", ""), followers=m.get("followers", 0),
                        cuisine=m.get("cuisine"), prep_minutes=m.get("prep_minutes"),
                        distance_km=m.get("distance_km"), open_hours=m.get("open_hours"),
                        position=m.get("position", 0)))
    for c in couriers:
        db.add(Courier(id=c["id"], kind=c.get("kind", "LOGISTICS"), name=c["name"], code=c["code"],
                       service=c["service"], phone=c["phone"], rating=c["rating"], vehicle=c.get("vehicle"),
                       plate=c.get("plate"), city=c.get("city")))


def catalogue_for(merchant_ids: Iterable[str]) -> list[dict[str, Any]]:
    """The catalogue products (D.CATALOG) of these stores, in catalogue order."""
    ids = set(merchant_ids)
    return [p for p in D.CATALOG if p["merchant"] in ids]


def add_products(db: AsyncSession, products: Iterable[Mapping[str, Any]], now: datetime) -> None:
    """Catalogue products (their stores must exist). Positions follow the catalogue order per store; "baru"
    (new) products are listed a few days ago, the rest weeks to months ago, so "newest" sorting is meaningful."""
    positions: dict[str, int] = {}
    for p in products:
        position = positions[p["merchant"]] = positions.get(p["merchant"], 0) + 1
        digits = int(p["id"].rsplit("-", 1)[1])
        listed_days = 3 + digits % 5 if "baru" in p["tags"] else 30 + (digits * 7) % 240
        db.add(Product(id=p["id"], merchant_id=p["merchant"], vertical=p["vertical"], name=p["name"],
                       category=p["category"], section=p.get("section"), sku=p.get("sku"), price=p["price"],
                       original_price=p.get("original_price"), description=p.get("description", ""),
                       options=list(p.get("options", [])), stock=p.get("stock"), available=p.get("available", True),
                       rating=p.get("rating", 0.0), rating_count=p.get("rating_count", 0),
                       sold_count=p.get("sold_count", 0), tags=list(p.get("tags", [])), position=position,
                       created_at=now - timedelta(days=listed_days), updated_at=now - timedelta(days=1)))


async def add_order(db: AsyncSession, o: Mapping[str, Any], *, address: str, staff: Mapping[str, User],
                    now: datetime) -> Order:
    """Write one order spec: the order, its lines, timeline, payments, proof of delivery and refunds."""
    from app.domain.policy import rules_key

    amounts = D.order_amounts(o)
    vertical = D.vertical_of(o)
    order = Order(
        id=o["id"], customer_id=o["customer"], merchant_id=o["merchant"], vertical=vertical,
        courier_id=o.get("courier"), status=o["status"], tracking_number=o.get("tracking"),
        voucher_code=o.get("voucher"), subtotal=amounts["subtotal"], delivery_fee=amounts["delivery_fee"],
        service_fee=amounts["service_fee"], discount=amounts["discount"],
        shipping_discount=amounts["shipping_discount"], total=amounts["total"], payment_method=o["method"],
        placed_at=at(now, o["placed"]), payment_due_at=at(now, D.payment_due(o)), shipped_at=at(now, D.shipped_at(o)),
        eta_at=at(now, o.get("eta")), delivered_at=at(now, o.get("delivered")),
        completed_at=at(now, o.get("completed")), cancelled_at=at(now, o.get("cancelled")),
        cancellation_reason=o.get("cancel_reason"), delivery_address=o.get("address", address),
        notes=o.get("notes"),
    )
    db.add(order)
    await db.flush()
    lines = {}
    for line in D.order_lines(o):
        row = OrderItem(order_id=order.id, product_id=line["product_id"], position=line["position"],
                        name=line["name"], variant=line["variant"], sku=line["sku"], category=line["category"],
                        quantity=line["quantity"], unit_price=line["unit_price"], notes=line["notes"])
        db.add(row)
        lines[line["key"]] = row
    for minutes, etype, text in D.order_events(o):
        actor = _EVENT_ACTORS.get(etype, "system")
        if etype == "COMPLETED" and o.get("completed_by") != "auto":
            actor = "customer"
        elif etype == "CANCELLED":
            actor = o.get("cancelled_by", "system")
        db.add(OrderEvent(order_id=order.id, event_type=etype, description=text, actor=actor,
                          occurred_at=at(now, minutes)))
    digits = o["id"][4:]
    main: Payment | None = None
    for p in D.order_payments(o):
        suffix = p["id"].rsplit("-", 1)[1]
        row = Payment(id=p["id"], order_id=order.id, customer_id=order.customer_id, amount=p["amount"],
                      method=p["method"], status=p["status"], provider_ref=f"PSP-{digits}-{suffix}",
                      va_number=p["va_number"], captured_at=at(now, p["captured"]),
                      refunded_amount=p["refunded_amount"], created_at=at(now, p["created"]))
        db.add(row)
        if p["id"].endswith("-1") and p["captured"] is not None:
            main = row
    if "evidence" in o:
        ev = o["evidence"]
        db.add(DeliveryEvidence(order_id=order.id, photo_available=ev["photo"],
                                photo_ref=f"pod/{order.id}.jpg" if ev["photo"] else None,
                                distance_from_address_m=ev["distance"], recipient_confirmed=ev["confirmed"],
                                recipient_name=ev.get("recipient"), courier_note=ev.get("note"),
                                recorded_at=order.delivered_at or now))
    await db.flush()
    for n, r in enumerate(D.order_refunds(o), start=1):
        created = at(now, r["at"])
        assert created is not None
        done = r["status"] == "COMPLETED"
        requester = staff[_REQUESTERS[r["by"]]].id if r["by"] in _REQUESTERS else None
        approver = None
        if done:
            approver = {"ai": "policy-engine", "system": None}.get(r["by"], requester)
        key = rules_key("cancellation" if r["reason"] == "CANCELLATION" else "refund", vertical)
        db.add(Refund(
            order_id=order.id, payment_id=main.id if main else None, customer_id=order.customer_id,
            amount=r["amount"], reason_code=r["reason"], reason_detail=r.get("detail"), status=r["status"],
            method="ORIGINAL_PAYMENT" if main else "WALLET_CREDIT", requested_by_type=r["by"],
            requested_by_id=requester, approved_by=approver, policy_version=policy_label_at(key, created),
            idempotency_key=r["key"], provider_ref=f"PSP-RF-{digits}-{n}" if done else None,
            items=[{"item_id": lines[i["key"]].id, "name": i["name"], "quantity": i["quantity"],
                    "amount": i["amount"]} for i in r["items"]],
            created_at=created, processed_at=at(now, r["processed"]),
        ))
    return order


def add_vouchers(db: AsyncSession, vouchers: Iterable[Mapping[str, Any]], now: datetime) -> None:
    for v in vouchers:
        db.add(Voucher(
            code=v["code"], title=v["title"], vertical=v.get("vertical"), discount_type=v["discount_type"],
            discount_value=v["discount_value"], max_discount=v.get("max_discount"), min_spend=v["min_spend"],
            valid_from=now - timedelta(days=v.get("days_active", 14)),
            valid_until=now + timedelta(days=v["days_valid"]),
            merchant_ids=v.get("merchant_ids", []), payment_methods=v.get("payment_methods", []),
            new_user_only=v.get("new_user_only", False), usage_limit_per_user=v.get("usage_limit_per_user", 1),
            total_quota=v.get("total_quota", 10_000), used_count=v.get("used_count", 0),
        ))


def add_voucher_attempts(db: AsyncSession, attempts: Iterable[tuple], orders: Iterable[Mapping[str, Any]],
                         now: datetime) -> None:
    orders = list(orders)
    for cust, code, subtotal, merchant, method, status, reason, minutes in attempts:
        order_id = next((o["id"] for o in orders if o["customer"] == cust and o.get("voucher") == code), None)
        db.add(VoucherAttempt(voucher_code=code, customer_id=cust, order_id=order_id if status == "APPLIED" else None,
                              cart_subtotal=subtotal, merchant_id=merchant,
                              vertical=_STORE_VERTICALS.get(merchant, "MARKET"), payment_method=method, status=status,
                              failure_reason=reason, attempted_at=now - timedelta(minutes=minutes)))


async def add_case(db: AsyncSession, spec: Mapping[str, Any], *, customer: Mapping[str, Any],
                   staff: Mapping[str, User], now: datetime) -> Case:
    """A support case with its conversation and chat history (CRM history of the demo data).

    The conversation's last activity is the last seeded message, so customers who log in later get a fresh
    AI conversation instead of landing in a paused, human-handled thread.
    """
    from app.services import conversations as convs
    from app.services.cases import HUMAN_ONLY_QUEUES

    sla = get_settings().sla_minutes
    created = now - timedelta(minutes=spec["minutes_ago"])
    agent = staff.get(spec.get("assigned", ""))
    status = spec["conversation_status"]
    messages = spec["messages"]
    agent_spoke = any(role == "agent" for _, role, _ in messages)
    done = status in (ConversationStatus.RESOLVED, ConversationStatus.CLOSED)
    last_at = at(now, messages[-1][0])
    conv = Conversation(
        customer_id=spec["customer"], status=status,
        handler="HUMAN" if status == ConversationStatus.HUMAN_ACTIVE or (done and agent_spoke) else "AI",
        ai_paused=status != ConversationStatus.AI_ACTIVE, assigned_agent_id=agent.id if agent else None,
        current_order_id=spec["order"], primary_intent=spec["intent"], priority=spec["priority"],
        language=customer["language"], sentiment=spec.get("sentiment"), created_at=created,
        last_activity_at=created, resolved_at=last_at if done else None,
    )
    db.add(conv)
    await db.flush()
    first_customer_at = messages[0][0]
    for minutes, role, text in messages:
        when = at(now, minutes)
        assert when is not None
        author = agent if role == "agent" else None
        msg = await convs.add_message(
            db, conv, role=role, content=text, author_id=author.id if author else None,
            author_name=(author.name if author else customer["name"] if role == "customer" else
                         "Asisten AI" if role == "ai" else "System"),
            state="DELIVERED" if role == "customer" and minutes != first_customer_at else "COMPLETED")
        msg.created_at = when
        msg.completed_at = when if msg.state == "COMPLETED" else None
        event = (await db.execute(select(ConversationEvent).where(
            ConversationEvent.conversation_id == conv.id, ConversationEvent.seq == msg.seq))).scalar_one()
        payload = dict(event.payload)
        payload["message"] = {**payload["message"], "created_at": when.isoformat()}
        if "completed_at" in payload["message"]:
            payload["message"]["completed_at"] = msg.completed_at.isoformat() if msg.completed_at else None
        event.payload, event.created_at = payload, when
        conv.last_activity_at = when
    if done and spec.get("csat"):  # the customer rated the conversation right after it was resolved
        score, comment = spec["csat"]
        conv.csat_score, conv.csat_comment, conv.csat_at = score, comment, at(now, messages[-1][0] + 2)
    first_reply = next((m for m, role, _ in messages if role == "agent"), None)
    case = Case(
        reference=spec["reference"], conversation_id=conv.id, customer_id=spec["customer"], order_id=spec["order"],
        queue=spec["queue"], priority=spec["priority"], status=spec["status"], intent=spec["intent"],
        escalation_reason=spec["reason"], escalation_detail=spec.get("detail"),
        ai_summary={"issue": spec["issue"], "order": spec["order"], "customer_claim": spec.get("claim", ""),
                    "verified_facts": list(spec.get("facts", [])), "relevant_policy": list(spec.get("policy", [])),
                    "actions_taken": list(spec.get("actions", [])), "escalation_reason": spec["reason"],
                    "recommended_next_step": spec.get("next_step", ""), "sentiment": spec.get("sentiment"),
                    "language": customer["language"]},
        risk_context=spec.get("risk"), created_at=created,
        sla_due_at=created + timedelta(minutes=sla.get(spec["priority"], 240)),
        assigned_agent_id=agent.id if agent else None, first_response_at=at(now, first_reply),
        resolution_code=spec.get("resolution"), resolution_note=spec.get("resolution_note"),
        resolved_at=last_at if spec["status"] in ("RESOLVED", "CLOSED") else None,
        allow_return_to_ai=spec["queue"] not in HUMAN_ONLY_QUEUES,
    )
    db.add(case)
    await db.flush()
    if agent is not None:
        joined = next((m for m, role, text in messages if role == "system" and "bergabung" in text), first_reply)
        db.add(CaseAssignment(case_id=case.id, agent_id=agent.id,
                              assigned_at=at(now, joined) if joined is not None else created))
        if spec.get("note"):
            db.add(CaseNote(case_id=case.id, author_id=agent.id, author_name=agent.name, body=spec["note"],
                            created_at=last_at))
    if spec.get("refund_for"):
        refund = (await db.execute(select(Refund).where(Refund.order_id == spec["refund_for"])
                                   .order_by(Refund.created_at.desc()).limit(1))).scalar_one()
        refund.conversation_id, refund.case_id = conv.id, case.id
    return case


def add_policy_rules(db: AsyncSession, now: datetime) -> None:
    from app.domain.policy import DEFAULT_RULES

    for r in D.POLICY_RULES:
        effective = datetime.fromisoformat(r["effective"]).replace(tzinfo=UTC)
        db.add(PolicyRuleSet(policy_key=r["policy_key"], version_label=r["version_label"], status=r["status"],
                             rules={**DEFAULT_RULES[r["policy_key"]], **r["rules"]}, linked_document_slug=r["linked"],
                             created_by="seed", approved_by="seed",
                             effective_from=min(effective, now - timedelta(days=1))))


# ------------------------------------------------------------------------------------------------
# Base pack
# ------------------------------------------------------------------------------------------------
async def _seed_core() -> None:
    now = datetime.now(UTC)
    pw = hash_password(D.DEMO_PASSWORD)
    async with session_scope() as db:
        add_customers(db, D.CUSTOMERS, now)
        await db.flush()
        for u in D.DEMO_USERS:
            db.add(User(email=u["email"], name=u["name"], role=u["role"], password_hash=pw,
                        customer_id=u.get("customer_id")))
        add_catalogue(db, D.MERCHANTS, D.COURIERS)
        for slug, name, domain in D.CATEGORIES:
            db.add(KnowledgeCategory(slug=slug, name=name, domain=domain))
        await db.flush()
        add_products(db, catalogue_for(m["id"] for m in D.MERCHANTS), now)
        await db.flush()
        staff = {u.email: u for u in (await db.execute(select(User))).scalars()}
        addresses = {c["id"]: c["address"] for c in D.CUSTOMERS}
        for o in D.ORDERS:
            await add_order(db, o, address=addresses[o["customer"]], staff=staff, now=now)
        add_vouchers(db, D.VOUCHERS, now)
        await db.flush()
        add_voucher_attempts(db, D.VOUCHER_ATTEMPTS, D.ORDERS, now)
        add_policy_rules(db, now)
        customers = {c["id"]: c for c in D.CUSTOMERS}
        for spec in D.PRIOR_CASES:
            await add_case(db, spec, customer=customers[spec["customer"]], staff=staff, now=now)


async def processed_version(version_id: str) -> tuple[bool, str | None]:
    """(READY?, error) of a knowledge version after its ingestion job ran."""
    async with session_scope() as db:
        version = await db.get(DocumentVersion, version_id)
        if version is None:
            return False, "version not found"
        ready = version.processing_status == ProcessingStatus.READY
        return ready, None if ready else (version.error or f"processing status {version.processing_status}")


def log_knowledge_summary(pack: str, loaded: int, failed: list[str]) -> None:
    if failed:
        log.warning("%s knowledge: %d version(s) published, %d not published (ingestion failed): %s. Fix the "
                    "cause (e.g. EMBEDDING_PROVIDER, quota) and reload with --reset, or reprocess them in the CMS.",
                    pack, loaded, len(failed), "; ".join(failed))
    else:
        log.info("%s knowledge: %d version(s) published", pack, loaded)


async def _seed_knowledge() -> None:
    from app.services import knowledge as ks
    from app.services.ingestion_worker import process_pending_jobs

    async with session_scope() as db:
        users = {u.role: u for u in (await db.execute(select(User))).scalars()}
        existing = set((await db.execute(select(Document.slug))).scalars())
    km = Actor(type="agent", id=users["KNOWLEDGE_MANAGER"].id, role="KNOWLEDGE_MANAGER", name="Kevin Knowledge")
    sup = Actor(type="agent", id=users["SUPERVISOR"].id, role="SUPERVISOR", name="Sari Supervisor")

    loaded, failed = 0, []
    for doc in D.KNOWLEDGE:
        if doc["slug"] in existing:  # resumed run: already loaded
            continue
        document_id = None
        for filename, label, effective in doc["versions"]:
            data = (KNOWLEDGE_DIR / filename).read_bytes()
            eff = datetime.fromisoformat(effective).replace(tzinfo=UTC)
            async with session_scope() as db:
                if document_id is None:
                    d, v, _ = await ks.create_document(
                        db, km, filename=filename, data=data, title=doc["title"], doc_type=doc["doc_type"],
                        category_slug=doc["category"], audience=doc.get("audience", "PUBLIC"),
                        source_url=doc.get("source_url"), version_label=label, effective_from=eff, slug=doc["slug"])
                    document_id = d.id
                else:
                    v, _ = await ks.add_version(db, km, document_id, filename=filename, data=data, version_label=label,
                                                effective_from=eff, change_notes="Pembaruan kebijakan")
                version_id = v.id
                document = await db.get(Document, document_id)
                assert document is not None
                requires_approval = document.requires_approval
            await process_pending_jobs()
            ready, error = await processed_version(version_id)
            if not ready:  # e.g. the embedding provider failed: keep the draft, carry on with the rest
                log.warning("knowledge %s v%s (%s) was not published: %s", doc["slug"], label, filename, error)
                failed.append(f"{doc['slug']} v{label}")
                continue
            async with session_scope() as db:
                if requires_approval:
                    await ks.submit_for_review(db, km, version_id)
                    await ks.approve(db, sup, version_id, "Sesuai dengan keputusan tim kebijakan")
                await ks.publish(db, km, version_id, eff)
            loaded += 1
    log_knowledge_summary("base", loaded, failed)


async def reset_and_seed() -> None:
    from app.db.base import Base
    from app.db.session import get_engine, init_engine

    s = get_settings()
    if s.app_env == "production":
        raise SystemExit("refusing to reset a production database")
    init_engine()
    import app.models  # noqa: F401

    async with get_engine().begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    await seed_all()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reset", action="store_true", help="drop all tables and reseed")
    args = parser.parse_args()
    logging.basicConfig(level="INFO")
    import app.agent.tools.definitions  # noqa: F401

    if args.reset:
        asyncio.run(reset_and_seed())
    else:
        from app.db.base import Base
        from app.db.session import get_engine, init_engine

        async def run() -> None:
            init_engine()
            import app.models  # noqa: F401

            async with get_engine().begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            await seed_all()

        asyncio.run(run())


if __name__ == "__main__":
    main()
