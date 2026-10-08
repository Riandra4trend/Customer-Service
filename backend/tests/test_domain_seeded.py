"""The demo data through the domain engines (no HTTP, no agent): every demo order gets the policy decision its
scenario is built on, cancellations per vertical, refunds per vertical (labels, saldo akun for cash orders), risk
judged per vertical, and the seeded rows are coherent (catalogue products, totals, payments, events)."""

from __future__ import annotations

from datetime import timedelta

import pytest

from app.db.session import session_scope
from app.domain import commerce, policy, risk
from app.models import Order, Product
from app.seed import data as D
from app.seed import sample_data as S

from .conftest import db_rows

pytestmark = pytest.mark.usefixtures("db_file")


async def decide(oid: str, reason: str, **kw):
    async with session_scope() as db:
        return await policy.check_refund_eligibility(db, await commerce.get_order(db, oid), reason, **kw)


async def refund_now(db, order, reason, decision, key):
    refund, _ = await commerce.create_refund(
        db, order=order, amount=decision.max_amount, reason_code=reason, reason_detail="test", requested_by_type="ai",
        requested_by_id=None, idempotency_key=key, policy_version=decision.policy_version, auto_process=True,
        approved_by="policy-engine", items=decision.refund_items)
    return refund


@pytest.mark.parametrize("oid,reason,kw,code", [
    # marketplace (refund-policy v3.1)
    ("ORD-10001", "NOT_RECEIVED", {}, "IN_TRANSIT"),
    ("ORD-10003", "NOT_RECEIVED", {}, "ELIGIBLE"),
    ("ORD-10005", "DAMAGED_ITEM", {}, "ORDER_NOT_SHIPPED"),
    ("ORD-10009", "DAMAGED_ITEM", {}, "ORDER_COMPLETED"),
    ("ORD-10010", "NOT_RECEIVED", {}, "LATE_SHIPMENT"),
    ("ORD-10012", "NOT_RECEIVED", {}, "ORDER_CANCELLED"),
    ("ORD-30002", "NOT_RECEIVED", {}, "ALREADY_REFUNDED"),
    ("ORD-50011", "NOT_RECEIVED", {}, "LATE_SHIPMENT"),
    ("ORD-50014", "NOT_RECEIVED", {}, "IN_TRANSIT"),
    ("ORD-50032", "WRONG_ITEM", {}, "ORDER_COMPLETED"),
    ("ORD-20002", "DAMAGED_ITEM", {"item_names": ["laptop"]}, "EVIDENCE_REQUIRED"),
    ("ORD-10011", "NOT_AS_DESCRIBED", {}, "EVIDENCE_REQUIRED"),
    # food (food-refund-policy v2.0)
    ("ORD-11001", "NOT_RECEIVED", {}, "ORDER_IN_PROGRESS"),
    ("ORD-11002", "WRONG_ITEM", {}, "NEEDS_ITEM_SELECTION"),
    ("ORD-11005", "DAMAGED_ITEM", {}, "ORDER_NOT_SHIPPED"),
    ("ORD-11006", "NOT_RECEIVED", {}, "ORDER_IN_PROGRESS"),
    ("ORD-11007", "NOT_AS_DESCRIBED", {}, "ORDER_COMPLETED"),
    ("ORD-11008", "NOT_RECEIVED", {}, "ORDER_CANCELLED"),
    ("ORD-31002", "NOT_RECEIVED", {}, "ALREADY_REFUNDED"),
    ("ORD-51011", "NOT_RECEIVED", {}, "SEVERELY_LATE"),
    ("ORD-51012", "NOT_AS_DESCRIBED", {"item_names": ["gulai kambing"]}, "OUTSIDE_CLAIM_WINDOW"),
    ("ORD-51012", "WRONG_ITEM", {"item_names": ["gulai kambing"]}, "EVIDENCE_REQUIRED"),
    ("ORD-21001", "MISSING_ITEM", {"item_names": ["nasi box"]}, "EVIDENCE_REQUIRED"),
])
async def test_demo_orders_get_the_decision_their_scenario_needs(oid, reason, kw, code):
    d = await decide(oid, reason, **kw)
    assert d.decision_code == code, (oid, reason, d.decision_code, d.facts)
    expected = "food-refund-policy v2.0" if oid.startswith(("ORD-1100", "ORD-2100", "ORD-3100", "ORD-4100",
                                                            "ORD-510")) else "refund-policy v3.1"
    assert d.policy_version == expected


async def test_showcase_amounts():
    assert (await decide("ORD-10003", "NOT_RECEIVED")).max_amount == 112_000
    socks = await decide("ORD-10002", "MISSING_ITEM", item_names=["kaus kaki sport"])
    assert socks.max_amount == 35_000 and not socks.requires_evidence and not socks.requires_human
    both_mice = await decide("ORD-10008", "DAMAGED_ITEM", item_names=["mouse"], has_photo=True)
    assert both_mice.max_amount == 238_000 and both_mice.requires_human  # both units: above the AI limit
    laptop = await decide("ORD-20002", "DAMAGED_ITEM", item_names=["laptop"], has_photo=True)
    assert laptop.review_reason == "high_value_order" and laptop.max_amount == 8_999_000
    assert (await decide("ORD-11004", "NOT_RECEIVED")).max_amount == 59_000
    catering = await decide("ORD-21001", "MISSING_ITEM", item_names=["nasi box"])
    assert catering.review_reason == "high_value_order"
    late = await decide("ORD-51011", "NOT_RECEIVED")
    assert late.facts["minutes_past_eta"] >= 60 and late.review_reason == "severe_late"


async def test_time_sensitive_seeds_are_inside_their_windows_right_after_loading():
    async with session_scope() as db:
        meal = await commerce.get_order(db, "ORD-11001")
        rs = await policy.load_rules_for(db, "refund", "FOOD")
        assert policy.decide_refund(meal, "NOT_RECEIVED", [], rs).decision_code == "ORDER_IN_PROGRESS"
        later = commerce.now_utc() + timedelta(minutes=60)  # ~55 minutes after loading it becomes severely late
        assert policy.decide_refund(meal, "NOT_RECEIVED", [], rs, now=later).decision_code == "SEVERELY_LATE"
        packing = await commerce.get_order(db, "ORD-40002")
        cancel = await policy.check_cancellation(db, packing)
        assert cancel.decision_code == "WITHIN_GRACE_PERIOD" and cancel.refund_amount == 252_000
        crs = await policy.load_rules_for(db, "cancellation", "MARKET")
        assert policy.evaluate_cancellation(packing, crs, commerce.now_utc() + timedelta(minutes=59)).decision_code \
            == "SELLER_PROCESSING"


@pytest.mark.parametrize("oid,code,amount", [
    ("ORD-10005", "FREE_CANCELLATION", 276_000), ("ORD-10006", "SELLER_PROCESSING", 0),
    ("ORD-10007", "FREE_CANCELLATION", 0), ("ORD-50003", "FREE_CANCELLATION", 0),
    ("ORD-10001", "NOT_CANCELLABLE_SHIPPED", 0), ("ORD-11005", "FREE_CANCELLATION", 82_500),
    ("ORD-11006", "RESTAURANT_PREPARING", 0), ("ORD-11001", "NOT_CANCELLABLE_SHIPPED", 0),
    ("ORD-11007", "NOT_CANCELLABLE_COMPLETED", 0), ("ORD-11008", "ALREADY_CANCELLED", 0),
])
async def test_demo_cancellation_decisions(oid, code, amount):
    async with session_scope() as db:
        c = await policy.check_cancellation(db, await commerce.get_order(db, oid))
    assert (c.decision_code, c.refund_amount) == (code, amount)


async def test_refund_labels_and_cash_refunds_per_vertical():
    async with session_scope() as db:
        cash_meal = await commerce.get_order(db, "ORD-51001")
        d = await policy.check_refund_eligibility(db, cash_meal, "MISSING_ITEM", item_names=["es jeruk"])
        refund = await refund_now(db, cash_meal, "MISSING_ITEM", d, "test:51001")
        assert refund.method == "WALLET_CREDIT" and refund.status == "COMPLETED" and refund.amount == 9_000
        assert cash_meal.events[-1].description == "Refund Rp9.000 diproses (Menu kurang)"
        parcel = await commerce.get_order(db, "ORD-50001")  # COD parcel
        d = await policy.check_refund_eligibility(db, parcel, "MISSING_ITEM", item_names=["stop kontak"])
        refund = await refund_now(db, parcel, "MISSING_ITEM", d, "test:50001")
        assert refund.method == "WALLET_CREDIT" and refund.amount == 49_000
        assert parcel.events[-1].description == "Refund Rp49.000 diproses (Barang kurang)"


async def test_risk_is_judged_per_vertical():
    async with session_scope() as db:
        andi = await commerce.get_customer(db, "CUS-1003")
        for oid, amount in (("ORD-31001", 68_500), ("ORD-30001", 148_000)):
            r = await risk.assess_refund_risk(db, customer=andi, order=await commerce.get_order(db, oid),
                                              reason_code="NOT_RECEIVED", amount=amount)
            assert r.level == "high" and r.queue == "fraud_review" and r.requires_review, (oid, r.signals)
            assert r.for_llm()["customer_message"] and "signals" not in r.for_llm()
        food = await commerce.customer_stats(db, andi, vertical="FOOD")
        market = await commerce.customer_stats(db, andi, vertical="market")
        everything = await commerce.customer_stats(db, andi)
        assert (food.not_received_90d, market.not_received_90d, everything.not_received_90d) == (2, 3, 5)
        assert (food.order_count, market.order_count) == (3, 5)
        budi = await commerce.get_customer(db, "CUS-1001")
        claims = [("ORD-10002", "MISSING_ITEM", {"item_names": ["kaus kaki sport"]}),
                  ("ORD-10003", "NOT_RECEIVED", {}), ("ORD-11003", "DAMAGED_ITEM", {"item_names": ["bakso urat"]}),
                  ("ORD-11004", "NOT_RECEIVED", {})]
        for oid, reason, kw in claims:  # Budi's demo claims never push him into review
            order = await commerce.get_order(db, oid)
            d = await policy.check_refund_eligibility(db, order, reason, has_photo=True, **kw)
            r = await risk.assess_refund_risk(db, customer=budi, order=order, reason_code=reason, amount=d.max_amount)
            assert d.eligible and not d.requires_human and r.level == "low", (oid, r.signals)
            await refund_now(db, order, reason, d, f"test:{oid}")
        hendra = await commerce.get_customer(db, "CUS-2005")
        r = await risk.assess_refund_risk(db, customer=hendra, order=await commerce.get_order(db, "ORD-50041"),
                                          reason_code="WRONG_ITEM", amount=35_000)
        assert r.queue == "fraud_review" and "account_status=UNDER_REVIEW" in r.signals


async def test_seeded_rows_are_coherent():
    orders = {o.id: o for o in await db_rows(Order)}
    products = {p.id: p for p in await db_rows(Product)}
    assert len(products) == len(D.CATALOG)
    specs = {o["id"]: o for o in [*D.ORDERS, *S.ORDERS]}
    async with session_scope() as db:
        for oid, spec in specs.items():
            o = await commerce.get_order(db, oid)
            assert o.total == o.subtotal + o.delivery_fee + o.service_fee - o.discount - o.shipping_discount, oid
            assert o.service_fee == (2_000 if o.vertical == "FOOD" else 1_000), oid
            for line in o.items:
                p = products[line.product_id]
                assert (p.name, p.merchant_id, p.vertical) == (line.name, o.merchant_id, o.vertical), oid
            events = [e.event_type for e in o.events]
            assert events[0] == "ORDER_CREATED" and events == [e[1] for e in D.order_events(spec)], oid
            assert [e.occurred_at for e in o.events] == sorted(e.occurred_at for e in o.events), oid
            payments = await commerce.get_payments_for_order(db, oid)
            assert [p.status for p in payments] == [p["status"] for p in D.order_payments(spec)], oid
            if o.status in ("SHIPPED", "DELIVERED", "COMPLETED"):
                courier = await commerce.get_courier(db, o.courier_id)
                assert courier.kind == ("DRIVER" if o.vertical == "FOOD" else "LOGISTICS"), oid
                assert o.vertical == "FOOD" or o.tracking_number, oid
    assert len(orders) == len(specs)
