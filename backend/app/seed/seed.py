"""Idempotent demo seeding. Knowledge goes through the real ingestion + approval pipeline.

    uv run python -m app.seed.seed            # seed if empty
    uv run python -m app.seed.seed --reset    # wipe the dev database and reseed (refreshes relative times)
"""

from __future__ import annotations

import argparse
import asyncio
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select

from app.config import get_settings
from app.core.actor import Actor
from app.core.security import hash_password
from app.db.base import new_id
from app.db.session import session_scope
from app.models import (
    Case,
    Courier,
    Customer,
    DeliveryEvidence,
    Document,
    KnowledgeCategory,
    Merchant,
    Order,
    OrderEvent,
    OrderItem,
    Payment,
    PolicyRuleSet,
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
SEED_VERSION = 1


async def seed_all() -> bool:
    async with session_scope() as db:
        state = await db.get(SystemState, SEED_KEY)
        if state is not None:
            return False
    log.info("seeding demo data…")
    await _seed_core()
    await _seed_knowledge()
    async with session_scope() as db:
        db.add(SystemState(key=SEED_KEY, value={"version": SEED_VERSION, "at": datetime.now(UTC).isoformat()}))
    log.info("demo data ready")
    return True


async def _seed_core() -> None:
    now = datetime.now(UTC)
    pw = hash_password(D.DEMO_PASSWORD)
    async with session_scope() as db:
        for c in D.CUSTOMERS:
            db.add(Customer(id=c["id"], name=c["name"], email=c["email"], phone=c["phone"], tier=c["tier"],
                            city=c["city"], default_address=c["address"], language=c["language"],
                            joined_at=now - timedelta(days=c["age_days"])))
        await db.flush()
        for u in D.DEMO_USERS:
            db.add(User(email=u["email"], name=u["name"], role=u["role"], password_hash=pw,
                        customer_id=u.get("customer_id")))
        for m in D.MERCHANTS:
            db.add(Merchant(**m))
        for c in D.COURIERS:
            db.add(Courier(**c))
        for slug, name, domain in D.CATEGORIES:
            db.add(KnowledgeCategory(slug=slug, name=name, domain=domain))
        await db.flush()

        for o in D.ORDERS:
            at = lambda minutes: now + timedelta(minutes=minutes)  # noqa: E731
            subtotal = sum(q * p for _, q, p in o["items"])
            service_fee = 2000
            total = subtotal + o["fee"] + service_fee
            customer = next(c for c in D.CUSTOMERS if c["id"] == o["customer"])
            order = Order(
                id=o["id"], customer_id=o["customer"], merchant_id=o["merchant"], courier_id=o.get("courier"),
                status=o["status"], subtotal=subtotal, delivery_fee=o["fee"], service_fee=service_fee, discount=0,
                total=total, payment_method=o["method"], placed_at=at(o["placed"]),
                eta_at=at(o["eta"]) if "eta" in o else (at(o["delivered"] - 5) if "delivered" in o else None),
                delivered_at=at(o["delivered"]) if "delivered" in o else None, delivery_address=customer["address"],
            )
            db.add(order)
            await db.flush()
            for name, qty, price in o["items"]:
                db.add(OrderItem(order_id=order.id, name=name, quantity=qty, unit_price=price))
            for minutes, etype, desc in o.get("events", [(o["placed"], "CREATED", "Pesanan dibuat")]):
                db.add(OrderEvent(order_id=order.id, event_type=etype, description=desc, occurred_at=at(minutes),
                                  actor="system"))
            if o["status"] != "CREATED" and o["method"] != "COD":
                captured = at(o["placed"])
                db.add(Payment(id=f"PAY-{o['id'][4:]}-1", order_id=order.id, customer_id=order.customer_id,
                               amount=total, method=o["method"], status="CAPTURED",
                               provider_ref=f"PSP-{o['id'][4:]}-A", captured_at=captured))
                if o.get("duplicate_payment"):
                    db.add(Payment(id=f"PAY-{o['id'][4:]}-2", order_id=order.id, customer_id=order.customer_id,
                                   amount=total, method=o["method"], status="CAPTURED",
                                   provider_ref=f"PSP-{o['id'][4:]}-B", captured_at=captured + timedelta(seconds=48)))
            if "evidence" in o:
                ev = o["evidence"]
                db.add(DeliveryEvidence(order_id=order.id, photo_available=ev["photo"],
                                        photo_ref=f"pod/{order.id}.jpg" if ev["photo"] else None,
                                        distance_from_address_m=ev["distance"], recipient_confirmed=ev["confirmed"],
                                        courier_note=ev["note"], recorded_at=order.delivered_at or now))
            if "prior_refund" in o:
                reason, amount, days = o["prior_refund"]
                db.add(Refund(order_id=order.id, customer_id=order.customer_id, amount=amount, reason_code=reason,
                              status="COMPLETED", requested_by_type="agent", policy_version="refund-policy v3.0",
                              idempotency_key=f"seed:{order.id}", created_at=now - timedelta(days=days),
                              processed_at=now - timedelta(days=days)))

        for v in D.VOUCHERS:
            days = v["days_valid"]
            db.add(Voucher(
                code=v["code"], title=v["title"], discount_type=v["discount_type"], discount_value=v["discount_value"],
                max_discount=v.get("max_discount"), min_spend=v["min_spend"],
                valid_from=now - timedelta(days=60 if days < 0 else 1),
                valid_until=now + timedelta(days=days), merchant_ids=v.get("merchant_ids", []),
                payment_methods=v.get("payment_methods", []), new_user_only=v.get("new_user_only", False),
                usage_limit_per_user=1, total_quota=10_000, used_count=120,
            ))
        await db.flush()
        for cust, code, subtotal, merchant, method, status, reason, minutes in D.VOUCHER_ATTEMPTS:
            db.add(VoucherAttempt(voucher_code=code, customer_id=cust, cart_subtotal=subtotal, merchant_id=merchant,
                                  payment_method=method, status=status, failure_reason=reason,
                                  attempted_at=now - timedelta(minutes=minutes)))
        for pc in D.PRIOR_CASES:
            created = now - timedelta(days=pc["days_ago"])
            db.add(Case(
                reference=f"CS-{new_id('x')[-6:].upper()}", customer_id=pc["customer"], order_id=pc["order"],
                queue=pc["queue"], priority=pc["priority"], status=pc["status"], intent="COMPLAINT",
                escalation_reason="customer_complaint", ai_summary={"issue": pc["issue"]}, created_at=created,
                sla_due_at=created + timedelta(hours=4),
                resolved_at=created + timedelta(hours=3) if pc["status"] == "RESOLVED" else None,
                resolution_code="RESOLVED_INFO_PROVIDED" if pc["status"] == "RESOLVED" else None,
            ))
        for r in D.POLICY_RULES:
            db.add(PolicyRuleSet(policy_key=r["policy_key"], version_label=r["version_label"], status=r["status"],
                                 rules=r["rules"], linked_document_slug=r["linked"], created_by="seed",
                                 approved_by="seed", effective_from=now - timedelta(days=30)))


async def _seed_knowledge() -> None:
    from app.services import knowledge as ks
    from app.services.ingestion_worker import process_pending_jobs

    async with session_scope() as db:
        users = {u.role: u for u in (await db.execute(select(User))).scalars()}
    km = Actor(type="agent", id=users["KNOWLEDGE_MANAGER"].id, role="KNOWLEDGE_MANAGER", name="Kevin Knowledge")
    sup = Actor(type="agent", id=users["SUPERVISOR"].id, role="SUPERVISOR", name="Sari Supervisor")

    for doc in D.KNOWLEDGE:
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
            async with session_scope() as db:
                if requires_approval:
                    await ks.submit_for_review(db, km, version_id)
                    await ks.approve(db, sup, version_id, "Sesuai dengan keputusan tim kebijakan")
                await ks.publish(db, km, version_id, eff)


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
