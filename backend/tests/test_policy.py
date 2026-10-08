"""Policy engine (pure functions, fixed clocks): both rule books (marketplace ``refund``/``cancellation`` and food
``refund_food``/``cancellation_food``), every refund and cancellation decision code, window boundaries,
multi-claim quantities, claim state for the shop UI, rule-set plumbing and voucher conditions (incl. VERTICAL)."""

from __future__ import annotations

import itertools
from datetime import UTC, datetime, timedelta

import pytest

from app.config import get_settings
from app.domain import policy
from app.domain.policy import (
    DEFAULT_RULES,
    RuleBook,
    RuleSet,
    claim_state,
    decide_refund,
    evaluate_cancellation,
)
from app.models import Order, OrderEvent, OrderItem, Refund, Voucher

NOW = datetime(2026, 10, 8, 12, 0, tzinfo=UTC)
MARKET_REFUND = RuleSet("refund", "3.1", DEFAULT_RULES["refund"], "refund-policy")
FOOD_REFUND = RuleSet("refund_food", "2.0", DEFAULT_RULES["refund_food"], "food-refund-policy")
MARKET_CANCEL = RuleSet("cancellation", "2.0", DEFAULT_RULES["cancellation"], "cancellation-policy")
FOOD_CANCEL = RuleSet("cancellation_food", "1.0", DEFAULT_RULES["cancellation_food"], "food-cancellation-policy")
BOOK = RuleBook({"refund": MARKET_REFUND, "refund_food": FOOD_REFUND, "cancellation": MARKET_CANCEL,
                 "cancellation_food": FOOD_CANCEL})
_ids = itertools.count(1)

H, MIN = timedelta(hours=1), timedelta(minutes=1)


def make_order(*, vertical="MARKET", status="DELIVERED", lines=(("Kaus Kaki Sport isi 3", 1, 35_000),),
               fees=13_000, method="EWALLET", delivered_ago=timedelta(hours=1), eta=None, events=()) -> Order:
    n = next(_ids)
    subtotal = sum(q * p for _, q, p in lines)
    o = Order(id=f"ORD-9{n:04d}", customer_id="CUS-T", merchant_id="MER-T", vertical=vertical, status=status,
              subtotal=subtotal, delivery_fee=fees, service_fee=0, discount=0, shipping_discount=0,
              total=subtotal + fees, payment_method=method, placed_at=NOW - timedelta(days=3),
              delivered_at=NOW - delivered_ago if status in ("DELIVERED", "COMPLETED") else None,
              completed_at=NOW - 10 * MIN if status == "COMPLETED" else None, eta_at=eta)
    o.items = [OrderItem(id=f"itm_{n}_{i}", name=name, quantity=q, unit_price=p, position=i)
               for i, (name, q, p) in enumerate(lines)]
    o.events = [OrderEvent(event_type=t, description=t, occurred_at=at) for t, at in events]
    return o


def claim(order: Order, reason: str, amount: int, items=(), status="COMPLETED", minutes_ago=30) -> Refund:
    return Refund(id=f"rfd_{next(_ids)}", order_id=order.id, customer_id="CUS-T", amount=amount, reason_code=reason,
                  status=status, method="ORIGINAL_PAYMENT", requested_by_type="ai", idempotency_key=f"k{next(_ids)}",
                  items=[{"item_id": order.items[i].id, "name": order.items[i].name, "quantity": q,
                          "amount": order.items[i].unit_price * q} for i, q in items],
                  created_at=NOW - minutes_ago * MIN)


def decide(order, reason, refunds=(), rules=None, **kw):
    return decide_refund(order, reason, list(refunds), rules or BOOK, now=kw.pop("now", NOW), **kw)


def line(order: Order, index: int, qty: int | None = None) -> dict:
    return {"item_id": order.items[index].id} | ({} if qty is None else {"quantity": qty})


MICE = (("Mouse Wireless Lumo M2", 2, 119_000), ("Mousepad Lumo", 1, 49_000))


# ------------------------------------------------------------------------------------------------
# Rule sets
# ------------------------------------------------------------------------------------------------
def test_rule_keys_labels_and_rulebook_pick_by_vertical():
    assert policy.rules_key("refund", "FOOD") == "refund_food" and policy.rules_key("refund", None) == "refund"
    assert policy.rules_key("cancellation", "food") == "cancellation_food"
    assert policy.rules_key("payment", "FOOD") == "payment"
    assert policy.key_vertical("refund_food") == "FOOD" and policy.key_vertical("payment") == "MARKET"
    assert policy.policy_label("refund", "3.1") == "refund-policy v3.1"
    assert policy.policy_label("refund_food", "2.0") == "food-refund-policy v2.0"
    assert policy.policy_label("cancellation_food", "1.0") == "food-cancellation-policy v1.0"
    food, market = make_order(vertical="FOOD"), make_order()
    assert BOOK.refund(food).label == "food-refund-policy v2.0" and BOOK.refund(market).label == "refund-policy v3.1"
    assert BOOK.cancellation(food).key == "cancellation_food" and BOOK.cancellation(market).key == "cancellation"
    assert RuleBook().refund(food).rules["photo_required_above"] == 30_000  # defaults for missing keys


def test_engine_defaults_match_the_published_policies():
    r, f = DEFAULT_RULES["refund"], DEFAULT_RULES["refund_food"]
    assert r["claim_window_hours"] == {"WRONG_ITEM": 168, "MISSING_ITEM": 168, "DAMAGED_ITEM": 168,
                                       "NOT_AS_DESCRIBED": 168, "NOT_RECEIVED": 72}
    assert (r["auto_approve_max_amount"], r["photo_required_above"], r["high_value_order_threshold"],
            r["max_claims_per_order"], r["late_shipment_hours"]) == (150_000, 50_000, 2_000_000, 3, 48)
    assert f["claim_window_hours"] == {"WRONG_ITEM": 24, "MISSING_ITEM": 24, "DAMAGED_ITEM": 24,
                                       "NOT_AS_DESCRIBED": 12, "NOT_RECEIVED": 24}
    assert (f["auto_approve_max_amount"], f["photo_required_above"], f["high_value_order_threshold"],
            f["max_claims_per_order"], f["severe_late_minutes"]) == (75_000, 30_000, 500_000, 2, 45)
    assert DEFAULT_RULES["cancellation"]["processing_grace_minutes"] == 60
    assert DEFAULT_RULES["cancellation_food"]["processing_grace_minutes"] == 5
    assert DEFAULT_RULES["payment"]["duplicate_window_minutes"] == 15


def test_refund_policy_summaries_per_vertical():
    m, f = policy.refund_policy_summary(MARKET_REFUND), policy.refund_policy_summary(FOOD_REFUND)
    assert (m["complaint_window_days"], m["not_received_window_days"], m["photo_required_above"],
            m["auto_approve_limit"], m["max_claims_per_order"], m["vertical"], m["late_shipment_hours"]) == \
        (7, 3, 50_000, 150_000, 3, "MARKET", 48)
    assert (f["complaint_window_days"], f["not_received_window_days"], f["complaint_window_hours"],
            f["claim_window_hours"]["NOT_AS_DESCRIBED"], f["photo_required_above"], f["auto_approve_limit"],
            f["max_claims_per_order"], f["vertical"], f["severe_late_minutes"]) == \
        (1, 1, 24, 12, 30_000, 75_000, 2, "FOOD", 45)
    assert f["label"] == "food-refund-policy v2.0" and f["document_slug"] == "food-refund-policy"


def test_ai_limit_is_the_lower_of_policy_and_deployment_setting(monkeypatch):
    monkeypatch.setattr(get_settings(), "ai_auto_refund_limit", 100_000)
    assert policy.ai_auto_refund_limit(DEFAULT_RULES["refund"]) == 100_000
    assert policy.ai_auto_refund_limit(DEFAULT_RULES["refund_food"]) == 75_000
    d = decide(make_order(lines=(("Topi", 1, 120_000),)), "WRONG_ITEM", has_photo=True)
    assert d.decision_code == "ELIGIBLE" and d.requires_human and d.review_reason == "above_ai_limit"


# ------------------------------------------------------------------------------------------------
# Marketplace refund decisions
# ------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("status,reason,code", [
    ("CANCELLED", "WRONG_ITEM", "ORDER_CANCELLED"),
    ("COMPLETED", "DAMAGED_ITEM", "ORDER_COMPLETED"),
    ("AWAITING_PAYMENT", "NOT_RECEIVED", "ORDER_NOT_SHIPPED"),
    ("PAID", "MISSING_ITEM", "ORDER_NOT_SHIPPED"),
    ("PROCESSING", "DAMAGED_ITEM", "ORDER_NOT_SHIPPED"),
    ("DELIVERED", "BROKEN_HEART", "UNSUPPORTED_REASON"),
])
def test_market_status_gates(status, reason, code):
    d = decide(make_order(status=status), reason)
    assert d.decision_code == code and not d.eligible and d.policy_version == "refund-policy v3.1"
    assert d.vertical == "MARKET"


def test_market_shipped_is_in_transit_until_48_hours_past_eta():
    o = make_order(status="SHIPPED", eta=NOW - 47 * H - 59 * MIN)
    d = decide(o, "NOT_RECEIVED")
    assert d.decision_code == "IN_TRANSIT" and not d.eligible and d.facts["hours_past_eta"] == 47
    late = decide(make_order(status="SHIPPED", eta=NOW - 48 * H), "NOT_RECEIVED")
    assert late.decision_code == "LATE_SHIPMENT" and late.eligible and late.requires_human
    assert late.review_reason == "late_shipment" and late.max_amount == 48_000
    early = decide(make_order(status="SHIPPED", eta=NOW + 20 * H), "WRONG_ITEM")
    assert early.decision_code == "IN_TRANSIT" and "hours_past_eta" not in early.facts


def test_market_windows_7_days_for_items_3_days_for_not_received():
    in_window = make_order(delivered_ago=168 * H)
    assert decide(in_window, "MISSING_ITEM").decision_code == "ELIGIBLE"  # the deadline itself still counts
    late = make_order(delivered_ago=168 * H + MIN)
    d = decide(late, "MISSING_ITEM")
    assert d.decision_code == "OUTSIDE_CLAIM_WINDOW" and not d.eligible
    assert d.claim_deadline == (late.delivered_at + 168 * H).isoformat()
    assert decide(make_order(delivered_ago=72 * H), "NOT_RECEIVED").decision_code == "ELIGIBLE"
    assert decide(make_order(delivered_ago=72 * H + MIN), "NOT_RECEIVED").decision_code == "OUTSIDE_CLAIM_WINDOW"
    assert decide(make_order(delivered_ago=100 * H), "DAMAGED_ITEM").decision_code == "ELIGIBLE"


def test_not_received_refunds_the_whole_order_minus_earlier_claims():
    o = make_order(lines=(("Serum Wajah Glow 30ml", 1, 99_000),), fees=13_000)
    d = decide(o, "NOT_RECEIVED")
    assert d.decision_code == "ELIGIBLE" and d.max_amount == 112_000 and not d.requires_human
    assert d.refund_items == [] and d.review_reason is None
    o2 = make_order(lines=MICE)
    earlier = claim(o2, "DAMAGED_ITEM", 119_000, items=[(0, 1)])
    d2 = decide(o2, "NOT_RECEIVED", [earlier])
    assert d2.max_amount == o2.total - 119_000 and d2.already_refunded == 119_000
    assert d2.requires_human and d2.review_reason == "above_ai_limit"  # 162.000 > 150.000


def test_high_value_order_always_goes_to_a_human():
    laptop = make_order(lines=(("Laptop Sora Book 14", 1, 8_999_000),), fees=130_000)
    d = decide(laptop, "DAMAGED_ITEM", has_photo=True)
    assert d.decision_code == "ELIGIBLE" and d.requires_human and d.review_reason == "high_value_order"
    assert d.facts["high_value"] is True
    d2 = decide(laptop, "DAMAGED_ITEM")
    assert d2.decision_code == "EVIDENCE_REQUIRED" and d2.requires_evidence and d2.requires_human
    exactly = make_order(lines=(("TV", 1, 1_990_000),), fees=10_000)  # total = threshold
    assert decide(exactly, "NOT_RECEIVED").review_reason == "high_value_order"


def test_item_selection_and_free_text_matching():
    o = make_order(lines=(("Kaos Polos Premium", 2, 79_000), ("Topi Baseball", 1, 59_000),
                          ("Kaus Kaki Sport isi 3", 1, 35_000)))
    pick = decide(o, "MISSING_ITEM")
    assert pick.decision_code == "NEEDS_ITEM_SELECTION" and pick.eligible
    assert [i["name"] for i in pick.facts["claimable_items"]] == ["Kaos Polos Premium", "Topi Baseball",
                                                                   "Kaus Kaki Sport isi 3"]
    socks = decide(o, "MISSING_ITEM", item_names=["kaus kaki sport"])
    assert socks.decision_code == "ELIGIBLE" and socks.max_amount == 35_000 and not socks.requires_evidence
    assert socks.refund_items == [{"item_id": o.items[2].id, "name": "Kaus Kaki Sport isi 3", "variant": None,
                                   "quantity": 1, "unit_price": 35_000, "amount": 35_000}]
    single = make_order(lines=(("Botol Minum Termos 750ml", 1, 89_000),))
    assert decide(single, "DAMAGED_ITEM", has_photo=True).refund_items[0]["name"] == "Botol Minum Termos 750ml"
    unmatched = decide(o, "MISSING_ITEM", item_names=["helm motor"])
    assert unmatched.decision_code == "NEEDS_ITEM_SELECTION" and unmatched.facts["unmatched_mentions"] == ["helm motor"]


def test_photo_rule_boundary_rp50000():
    o = make_order(lines=(("A", 1, 50_000), ("B", 1, 50_001)))
    assert decide(o, "WRONG_ITEM", items=[line(o, 0)]).decision_code == "ELIGIBLE"  # not above
    no_photo = decide(o, "WRONG_ITEM", items=[line(o, 1)])
    assert no_photo.decision_code == "EVIDENCE_REQUIRED" and no_photo.eligible and no_photo.requires_evidence
    assert decide(o, "WRONG_ITEM", items=[line(o, 1)], has_photo=True).decision_code == "ELIGIBLE"


def test_ai_auto_approve_boundary_rp150000():
    o = make_order(lines=(("A", 1, 150_000), ("B", 1, 150_001)))
    ok = decide(o, "DAMAGED_ITEM", items=[line(o, 0)], has_photo=True)
    assert ok.decision_code == "ELIGIBLE" and not ok.requires_human and ok.auto_approve_limit == 150_000
    above = decide(o, "DAMAGED_ITEM", items=[line(o, 1)], has_photo=True)
    assert above.requires_human and above.review_reason == "above_ai_limit"


def test_quantities_per_line_and_several_claims_per_order():
    o = make_order(lines=MICE)
    one = decide(o, "DAMAGED_ITEM", items=[line(o, 0, 1)], has_photo=True)
    assert one.max_amount == 119_000 and one.refund_items[0]["quantity"] == 1 and not one.requires_human
    both = decide(o, "DAMAGED_ITEM", items=[line(o, 0)], has_photo=True)  # no quantity: what is left (2)
    assert both.max_amount == 238_000 and both.facts["quantity_assumed"] and both.requires_human
    assert decide(o, "DAMAGED_ITEM", items=[line(o, 0, 3)]).decision_code == "INVALID_QUANTITY"
    assert decide(o, "DAMAGED_ITEM", items=[line(o, 0, 0)]).decision_code == "INVALID_QUANTITY"
    assert decide(o, "DAMAGED_ITEM", items=[{"item_id": "itm_nope"}]).decision_code == "ITEM_NOT_FOUND"
    first = claim(o, "DAMAGED_ITEM", 119_000, items=[(0, 1)])
    second = decide(o, "DAMAGED_ITEM", [first], items=[line(o, 0, 1)], has_photo=True)
    assert second.decision_code == "ELIGIBLE" and second.max_amount == 119_000 and second.already_refunded == 119_000
    over = decide(o, "DAMAGED_ITEM", [first], items=[line(o, 0, 2)])
    assert over.decision_code == "INVALID_QUANTITY" and over.facts["invalid_items"][0]["claimable"] == 1
    done = [first, claim(o, "DAMAGED_ITEM", 119_000, items=[(0, 1)])]
    again = decide(o, "DAMAGED_ITEM", done, items=[line(o, 0, 1)])
    assert again.decision_code == "ITEM_ALREADY_CLAIMED" and again.existing_refund["amount"] == 119_000
    pad = decide(o, "WRONG_ITEM", done, items=[line(o, 1)])
    assert pad.decision_code == "ELIGIBLE" and pad.max_amount == 49_000  # another line is still claimable
    three = [*done, claim(o, "WRONG_ITEM", 49_000, items=[(1, 1)])]
    assert decide(o, "NOT_RECEIVED", three).decision_code == "CLAIM_LIMIT_REACHED"  # Rp287.000 of Rp300.000


def test_claim_limit_three_per_market_order():
    o = make_order(lines=(("A", 1, 10_000), ("B", 1, 10_000), ("C", 1, 10_000), ("D", 1, 10_000)))
    claims = [claim(o, "MISSING_ITEM", 10_000, items=[(i, 1)]) for i in range(3)]
    d = decide(o, "MISSING_ITEM", claims, items=[line(o, 3)])
    assert d.decision_code == "CLAIM_LIMIT_REACHED" and not d.eligible
    rejected = [*claims[:2], claim(o, "MISSING_ITEM", 10_000, items=[(2, 1)], status="REJECTED")]
    assert decide(o, "MISSING_ITEM", rejected, items=[line(o, 3)]).decision_code == "ELIGIBLE"  # rejected ≠ active
    pending = [*claims[:2], claim(o, "MISSING_ITEM", 10_000, items=[(2, 1)], status="PENDING_APPROVAL")]
    assert decide(o, "MISSING_ITEM", pending, items=[line(o, 3)]).decision_code == "CLAIM_LIMIT_REACHED"


def test_already_refunded_whole_order():
    o = make_order()
    nr = claim(o, "NOT_RECEIVED", o.total)
    for reason in ("NOT_RECEIVED", "WRONG_ITEM"):
        d = decide(o, reason, [nr])
        assert d.decision_code == "ALREADY_REFUNDED" and d.existing_refund["reason_code"] == "NOT_RECEIVED"
    cancel_refund = Refund(id="rfd_c", order_id=o.id, customer_id="CUS-T", amount=o.total, reason_code="CANCELLATION",
                           status="COMPLETED", requested_by_type="system", idempotency_key="c", items=[],
                           created_at=NOW)
    assert decide(o, "NOT_RECEIVED", [cancel_refund]).decision_code == "ELIGIBLE"  # not a claim


def test_quality_issue_alias():
    d = decide(make_order(), "QUALITY_ISSUE")
    assert d.reason_code == "NOT_AS_DESCRIBED" and d.decision_code == "ELIGIBLE"


# ------------------------------------------------------------------------------------------------
# Food refund decisions
# ------------------------------------------------------------------------------------------------
MEAL = (("Bakso Urat Jumbo", 1, 35_000), ("Mie Ayam Bakso", 1, 28_000), ("Es Teh Manis", 2, 6_000))


def food(status="DELIVERED", **kw) -> Order:
    return make_order(vertical="FOOD", status=status, lines=kw.pop("lines", MEAL), fees=kw.pop("fees", 10_000), **kw)


@pytest.mark.parametrize("status", ["PROCESSING", "SHIPPED"])
def test_food_severely_late_after_45_minutes(status):
    o = food(status, eta=NOW - 44 * MIN)
    d = decide(o, "NOT_RECEIVED")
    assert d.decision_code == "ORDER_IN_PROGRESS" and not d.eligible and d.facts["minutes_past_eta"] == 44
    late = food(status, eta=NOW - 45 * MIN)
    sev = decide(late, "NOT_RECEIVED")
    assert sev.decision_code == "SEVERELY_LATE" and sev.eligible and sev.requires_human
    assert sev.review_reason == "severe_late" and sev.max_amount == late.total and sev.vertical == "FOOD"
    assert decide(late, "MISSING_ITEM").decision_code == "SEVERELY_LATE"  # any reason while late
    assert decide(food(status, eta=NOW + 10 * MIN), "WRONG_ITEM").decision_code == "ORDER_IN_PROGRESS"


def test_food_gates_and_market_only_codes_never_apply():
    assert decide(food("PAID"), "NOT_RECEIVED").decision_code == "ORDER_NOT_SHIPPED"
    assert decide(food("COMPLETED"), "WRONG_ITEM").decision_code == "ORDER_COMPLETED"
    assert decide(food("CANCELLED"), "WRONG_ITEM").decision_code == "ORDER_CANCELLED"
    shipped = decide(food("SHIPPED", eta=NOW - 3 * 24 * H), "NOT_RECEIVED")
    assert shipped.decision_code == "SEVERELY_LATE"  # never LATE_SHIPMENT / IN_TRANSIT for food
    assert decide(food(), "WRONG_ITEM").policy_version == "food-refund-policy v2.0"


def test_food_windows_24_hours_quality_12_hours():
    at_deadline = food(delivered_ago=24 * H)
    assert decide(at_deadline, "WRONG_ITEM", items=[line(at_deadline, 1)]).decision_code == "ELIGIBLE"
    o = food(delivered_ago=24 * H + MIN)
    assert decide(o, "WRONG_ITEM", items=[line(o, 1)]).decision_code == "OUTSIDE_CLAIM_WINDOW"
    assert decide(o, "NOT_RECEIVED").decision_code == "OUTSIDE_CLAIM_WINDOW"
    q = food(delivered_ago=12 * H + MIN)
    assert decide(q, "NOT_AS_DESCRIBED", items=[line(q, 1)]).decision_code == "OUTSIDE_CLAIM_WINDOW"
    assert decide(q, "WRONG_ITEM", items=[line(q, 1)]).decision_code == "ELIGIBLE"  # other reasons still open
    by_name = decide(food(delivered_ago=12 * H), "NOT_AS_DESCRIBED", items=[{"name": "Mie Ayam Bakso"}])
    assert by_name.decision_code == "ELIGIBLE" and by_name.max_amount == 28_000  # a line named, not an id


def test_food_photo_rp30000_ai_limit_rp75000_high_value_rp500000():
    o = food()
    tea = decide(o, "MISSING_ITEM", items=[line(o, 2, 1)])
    assert tea.decision_code == "ELIGIBLE" and tea.max_amount == 6_000 and tea.photo_required_above == 30_000
    mie = decide(o, "WRONG_ITEM", items=[line(o, 1)])
    assert mie.decision_code == "ELIGIBLE" and mie.max_amount == 28_000  # Rp28.000 ≤ Rp30.000: no photo
    bakso = decide(o, "DAMAGED_ITEM", items=[line(o, 0)])
    assert bakso.decision_code == "EVIDENCE_REQUIRED" and bakso.max_amount == 35_000
    with_photo = decide(o, "DAMAGED_ITEM", items=[line(o, 0)], has_photo=True)
    assert with_photo.decision_code == "ELIGIBLE" and not with_photo.requires_human
    assert with_photo.auto_approve_limit == 75_000
    big = food(lines=(("Paket A", 1, 75_000), ("Paket B", 1, 75_001)))
    assert not decide(big, "WRONG_ITEM", items=[line(big, 0)], has_photo=True).requires_human
    assert decide(big, "WRONG_ITEM", items=[line(big, 1)], has_photo=True).review_reason == "above_ai_limit"
    catering = food(lines=(("Paket Nasi Box Rendang", 20, 45_000), ("Air Mineral 600ml", 20, 5_000)), fees=12_500)
    d = decide(catering, "MISSING_ITEM", items=[line(catering, 0, 3)])
    assert d.decision_code == "EVIDENCE_REQUIRED" and d.max_amount == 135_000 and d.review_reason == "high_value_order"


def test_food_not_received_includes_fees_and_two_claims_per_order():
    o = food()
    d = decide(o, "NOT_RECEIVED")
    assert d.decision_code == "ELIGIBLE" and d.max_amount == o.total == 85_000 and d.review_reason == "above_ai_limit"
    small = food(lines=(("Es Kopi Susu Gula Aren", 1, 24_000), ("Roti Bakar Cokelat Keju", 1, 25_000)))
    assert decide(small, "NOT_RECEIVED").max_amount == 59_000 and not decide(small, "NOT_RECEIVED").requires_human
    two = [claim(o, "MISSING_ITEM", 6_000, items=[(2, 1)]), claim(o, "WRONG_ITEM", 28_000, items=[(1, 1)])]
    assert decide(o, "DAMAGED_ITEM", two, items=[line(o, 0)], has_photo=True).decision_code == "CLAIM_LIMIT_REACHED"
    one = two[:1]
    assert decide(o, "MISSING_ITEM", one, items=[line(o, 2, 1)]).decision_code == "ELIGIBLE"  # 1 of 2 teas left
    assert decide(o, "MISSING_ITEM", one, items=[line(o, 2, 2)]).decision_code == "INVALID_QUANTITY"


# ------------------------------------------------------------------------------------------------
# Claim state (shop UI)
# ------------------------------------------------------------------------------------------------
def test_market_claim_state_deadlines_and_lines():
    o = make_order(lines=MICE, delivered_ago=2 * 24 * H)
    st = claim_state(o, [], BOOK, NOW)
    assert st.can_complain and st.can_report_not_received and st.claims_count == 0
    assert st.complaint_deadline == o.delivered_at + 168 * H and st.not_received_deadline == o.delivered_at + 72 * H
    assert st.open_reasons == ["WRONG_ITEM", "MISSING_ITEM", "DAMAGED_ITEM", "NOT_AS_DESCRIBED", "NOT_RECEIVED"]
    first = claim(o, "DAMAGED_ITEM", 119_000, items=[(0, 1)])
    st = claim_state(o, [first], BOOK, NOW)
    assert st.claimed_quantity(o.items[0].id) == 1 and st.claimable_quantity(o.items[0].id) == 1
    assert st.claimed_amount == 119_000 and st.claims_count == 1 and not st.fully_refunded
    old = make_order(delivered_ago=4 * 24 * H)
    st = claim_state(old, [], BOOK, NOW)
    assert st.can_complain and not st.can_report_not_received and "NOT_RECEIVED" not in st.open_reasons
    gone = claim_state(make_order(delivered_ago=8 * 24 * H), [], BOOK, NOW)
    assert not gone.can_complain and gone.open_reasons == [] and gone.complaint_deadline is not None
    nr = make_order()
    st = claim_state(nr, [claim(nr, "NOT_RECEIVED", nr.total)], BOOK, NOW)
    assert st.fully_refunded and not st.can_complain and not st.can_report_not_received
    shipped = claim_state(make_order(status="SHIPPED", eta=NOW), [], BOOK, NOW)
    assert not shipped.can_complain and shipped.complaint_deadline is None and shipped.reason_deadlines == {}


def test_food_claim_state_quality_closes_after_12_hours():
    o = food(delivered_ago=2 * H)
    st = claim_state(o, [], BOOK, NOW)
    assert st.complaint_deadline == o.delivered_at + 24 * H and st.not_received_deadline == o.delivered_at + 24 * H
    assert st.reason_deadlines["NOT_AS_DESCRIBED"] == o.delivered_at + 12 * H
    late = food(delivered_ago=14 * H)
    st = claim_state(late, [], BOOK, NOW)
    assert "NOT_AS_DESCRIBED" not in st.open_reasons and "WRONG_ITEM" in st.open_reasons and st.can_complain
    two = [claim(o, "MISSING_ITEM", 6_000, items=[(2, 1)]), claim(o, "WRONG_ITEM", 28_000, items=[(1, 1)])]
    st = claim_state(o, two, BOOK, NOW)
    assert not st.can_complain and st.open_reasons == [] and st.claims_count == 2


# ------------------------------------------------------------------------------------------------
# Cancellation
# ------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("vertical,rules,label", [("MARKET", MARKET_CANCEL, "cancellation-policy v2.0"),
                                                  ("FOOD", FOOD_CANCEL, "food-cancellation-policy v1.0")])
def test_cancellation_free_and_not_cancellable_statuses(vertical, rules, label):
    unpaid = evaluate_cancellation(make_order(vertical=vertical, status="AWAITING_PAYMENT"), BOOK, NOW)
    assert (unpaid.allowed, unpaid.decision_code, unpaid.refund_amount, unpaid.refund_method) == \
        (True, "FREE_CANCELLATION", 0, None)
    paid_order = make_order(vertical=vertical, status="PAID")
    paid = evaluate_cancellation(paid_order, BOOK, NOW)
    assert (paid.allowed, paid.decision_code, paid.refund_amount, paid.refund_method) == \
        (True, "FREE_CANCELLATION", paid_order.total, "ORIGINAL_PAYMENT")
    assert paid.policy_version == label and paid.vertical == vertical
    cod = evaluate_cancellation(make_order(vertical=vertical, status="PAID", method="COD"), BOOK, NOW)
    assert cod.allowed and cod.refund_amount == 0 and cod.refund_method is None
    for status in ("SHIPPED", "DELIVERED", "COMPLETED"):
        d = evaluate_cancellation(make_order(vertical=vertical, status=status), rules, NOW)
        assert not d.allowed and d.decision_code == f"NOT_CANCELLABLE_{status}"
    assert evaluate_cancellation(make_order(vertical=vertical, status="CANCELLED"), BOOK, NOW).decision_code == \
        "ALREADY_CANCELLED"


def test_market_packing_grace_60_minutes_after_seller_processing():
    def packing(minutes: int) -> Order:
        return make_order(status="PROCESSING", events=[("SELLER_PROCESSING", NOW - minutes * MIN)])

    within = evaluate_cancellation(packing(60), BOOK, NOW)
    assert within.allowed and within.decision_code == "WITHIN_GRACE_PERIOD" and within.refund_amount > 0
    assert within.grace_ends_at == NOW.isoformat()
    late = evaluate_cancellation(packing(61), BOOK, NOW)
    assert not late.allowed and late.decision_code == "SELLER_PROCESSING" and late.requires_human_if_insisted
    assert policy.can_self_cancel(packing(5), BOOK, NOW) and not policy.can_self_cancel(packing(180), BOOK, NOW)
    no_event = evaluate_cancellation(make_order(status="PROCESSING"), BOOK, NOW)
    assert no_event.decision_code == "WITHIN_GRACE_PERIOD" and no_event.grace_ends_at is None


def test_food_cooking_grace_5_minutes_after_restaurant_accepted():
    def cooking(minutes: int, event="RESTAURANT_ACCEPTED") -> Order:
        return make_order(vertical="FOOD", status="PROCESSING", events=[(event, NOW - minutes * MIN)])

    assert evaluate_cancellation(cooking(5), BOOK, NOW).decision_code == "WITHIN_GRACE_PERIOD"
    late = evaluate_cancellation(cooking(6), BOOK, NOW)
    assert late.decision_code == "RESTAURANT_PREPARING" and not late.allowed and late.requires_human_if_insisted
    assert late.policy_version == "food-cancellation-policy v1.0"
    # the market packing event does not start the food grace period
    assert evaluate_cancellation(cooking(30, "SELLER_PROCESSING"), BOOK, NOW).decision_code == "WITHIN_GRACE_PERIOD"


# ------------------------------------------------------------------------------------------------
# Vouchers
# ------------------------------------------------------------------------------------------------
def voucher(**kw) -> Voucher:
    base = {"code": "X", "title": "t", "vertical": None, "discount_type": "FIXED", "discount_value": 10_000,
            "max_discount": None, "min_spend": 50_000, "valid_from": NOW - 24 * H, "valid_until": NOW + 24 * H,
            "merchant_ids": [], "payment_methods": [], "new_user_only": False, "usage_limit_per_user": 1,
            "total_quota": None, "used_count": 0, "active": True}
    return Voucher(**(base | kw))


def check(v: Voucher, **kw):
    args = {"subtotal": 60_000, "merchant_id": "MER-01", "payment_method": "EWALLET", "customer_prior_orders": 3,
            "customer_uses": 0, "now": NOW}
    return policy.evaluate_voucher(v, **(args | kw))


@pytest.mark.parametrize("kw,args,failed", [
    ({"active": False}, {}, "ACTIVE"),
    ({"valid_from": NOW + H}, {}, "NOT_STARTED"),
    ({"valid_until": NOW - H}, {}, "EXPIRED"),
    ({"vertical": "FOOD"}, {"vertical": "MARKET"}, "VERTICAL"),
    ({}, {"subtotal": 49_999}, "MIN_SPEND"),
    ({"merchant_ids": ["MER-02"]}, {}, "MERCHANT"),
    ({"payment_methods": ["EWALLET"]}, {"payment_method": "CARD"}, "PAYMENT_METHOD"),
    ({"new_user_only": True}, {}, "NEW_USER_ONLY"),
    ({}, {"customer_uses": 1}, "USAGE_LIMIT"),
    ({"total_quota": 10, "used_count": 10}, {}, "QUOTA"),
    ({"vertical": "FOOD"}, {"vertical": "FOOD"}, None),
    ({"new_user_only": True}, {"customer_prior_orders": 0}, None),
])
def test_voucher_conditions(kw, args, failed):
    res = check(voucher(**kw), **args)
    assert res.failed_condition == failed and res.valid is (failed is None)


def test_voucher_reports_the_first_failed_condition_and_unknown_vertical():
    expired_and_small = check(voucher(valid_until=NOW - H), subtotal=1_000)
    assert expired_and_small.failed_condition == "EXPIRED"
    wrong_vertical_and_small = check(voucher(vertical="FOOD"), vertical="MARKET", subtotal=1_000)
    assert wrong_vertical_and_small.failed_condition == "VERTICAL"  # checked right after EXPIRED, before MIN_SPEND
    unknown = check(voucher(vertical="FOOD"))  # no cart vertical: unknown, never a failure
    cond = next(c for c in unknown.conditions if c["condition"] == "VERTICAL")
    assert unknown.valid and cond["passed"] is None
    no_cart = check(voucher(), subtotal=None)
    assert next(c for c in no_cart.conditions if c["condition"] == "MIN_SPEND")["passed"] is None
    ind = check(voucher(vertical="FOOD"), vertical="MARKET", lang="id")
    assert any(c["detail"] == "Khusus pesanan Makanan" for c in ind.conditions)
    assert ind.voucher["vertical"] == "FOOD"
    en = check(voucher(), subtotal=1_000)
    assert any("Minimum spend Rp50.000, cart Rp1.000" == c["detail"] for c in en.conditions)
