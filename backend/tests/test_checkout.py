"""Checkout domain (app.domain.checkout) on the seeded catalogue: pricing per vertical, shipping options, vouchers
(split, store/payment-method/vertical conditions, rejected attempts), order creation, idempotency, stock, payment
rows per method, virtual-account payment/expiry, cancellation of unpaid orders and voucher return."""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta

import pytest

from app.db.session import session_scope
from app.domain import checkout, commerce
from app.domain.checkout import CheckoutError
from app.models import Merchant, Product, Voucher

pytestmark = pytest.mark.usefixtures("db_file")


def market_cart(**extra):
    body = {"vertical": "MARKET", "payment_method": "EWALLET", "groups": [
        {"merchant_id": "MER-01", "items": [{"product_id": "PRD-10102", "quantity": 1, "options": {"Warna": "Hitam"}},
                                            {"product_id": "PRD-10103", "quantity": 2}],
         "shipping_option": "CRR-ENX"},
        {"merchant_id": "MER-03", "items": [{"product_id": "PRD-10305", "quantity": 1,
                                             "options": {"Warna": "Putih", "Ukuran": "42"}}]}]}
    return body | extra


def food_cart(**extra):
    body = {"vertical": "FOOD", "payment_method": "COD", "groups": [
        {"merchant_id": "MER-24", "items": [
            {"product_id": "PRD-22401", "quantity": 2, "options": {"Isi": "Komplit", "Tambahan": ["Tetelan",
                                                                                                 "Mie kuning"]},
             "notes": "Sambal dipisah"},
            {"product_id": "PRD-22408", "quantity": 2, "options": {"Es": "Sedikit es"}}]}]}
    return body | extra


async def customer(db, cid="CUS-1001"):
    return await commerce.get_customer(db, cid)


# ------------------------------------------------------------------------------------------------
# Pure helpers
# ------------------------------------------------------------------------------------------------
def test_food_fees_eta_and_service_fees():
    assert [checkout.food_delivery_fee(x) for x in (0.9, 3.0, 3.2, 4.2, 5, 5.3, 9.0, 12)] == \
        [8_000, 8_000, 10_500, 13_000, 13_000, 15_500, 23_000, 25_000]
    assert checkout.food_eta_minutes(15, 2.8) == 24 and checkout.food_eta_minutes(8, 0.9) == 11
    assert checkout.service_fee("FOOD") == 2_000 and checkout.service_fee("MARKET") == 1_000


def test_split_proportionally_largest_remainder():
    assert checkout.split_proportionally(50_000, [197_000, 459_000]) == [15_015, 34_985]
    assert sum(checkout.split_proportionally(10_001, [3, 3, 3, 7])) == 16  # capped at the weights
    assert checkout.split_proportionally(0, [1, 2]) == [0, 0]
    assert checkout.split_proportionally(2, [1, 1, 1]) == [1, 1, 0]  # ties go to the earlier weight


def test_option_validation():
    groups = [{"name": "Level", "values": ["L1", "L3"], "required": True},
              {"name": "Tambahan", "values": [{"label": "Telur", "price": 4000}, {"label": "Keju", "price": 6000}],
               "multi": True, "max": 1}]
    ok = checkout.validate_options(groups, {"level": "l3", "TAMBAHAN": ["telur"]})
    assert ok.variant == "L3, + Telur" and ok.addon_price == 4000
    for chosen, code in [({}, "option_required"), ({"Level": "L9"}, "invalid_option"),
                         ({"Level": ["L1", "L3"]}, "invalid_option"),
                         ({"Level": "L1", "Tambahan": ["Telur", "Keju"]}, "invalid_option"),
                         ({"Level": "L1", "Warna": "x"}, "invalid_option"), ({"Level": 3}, "invalid_option")]:
        with pytest.raises(CheckoutError) as exc:
            checkout.validate_options(groups, chosen)
        assert exc.value.code == code and exc.value.status == 422


def test_open_hours_in_wib():
    noon_wib = datetime(2026, 10, 8, 5, 0, tzinfo=UTC)  # 12.00 WIB
    assert checkout.is_open("08.00–22.00", noon_wib) is True
    assert checkout.is_open("15.00–23.30", noon_wib) is False
    assert checkout.is_open("16.00–02.00", datetime(2026, 10, 8, 18, 0, tzinfo=UTC)) is True  # 01.00 WIB
    assert checkout.is_open("kapan saja", noon_wib) is None
    night_wib = datetime(2026, 10, 8, 20, 30, tzinfo=UTC)  # 03.30 WIB: a 24-hour restaurant is still open
    assert checkout.is_open("00.00–24.00", night_wib) is True and checkout.is_open("08.00–20.00", night_wib) is False
    assert len(checkout.va_number("ORD-6000001")) == 16 and checkout.va_number("ORD-6000001").startswith("880808")


async def test_store_estimates_for_cards():
    async with session_scope() as db:
        assert checkout.store_estimates(await db.get(Merchant, "MER-21")) == {"delivery_fee_estimate": 8_000,
                                                                               "eta_minutes_estimate": 24}
        assert checkout.store_estimates(await db.get(Merchant, "MER-01")) == {"delivery_fee_estimate": 12_000,
                                                                               "eta_minutes_estimate": None}


# ------------------------------------------------------------------------------------------------
# Marketplace: quote → orders
# ------------------------------------------------------------------------------------------------
async def test_market_quote_shipping_options_and_voucher_split():
    now = datetime.now(UTC)
    async with session_scope() as db:
        q = await checkout.quote(db, await customer(db), market_cart(voucher_code="hemat50"), now=now)
    a, b = q.groups
    assert [o.courier_id for o in a.shipping_options] == ["CRR-CPS", "CRR-KLT", "CRR-ENX", "CRR-ANI"]
    assert [o.fee for o in a.shipping_options] == [9_000, 12_000, 24_000, 30_000]
    assert [o.service for o in b.shipping_options] == ["Ekonomi", "Reguler", "YES"]  # Surabaya: no Same Day
    assert b.shipping.service == "Reguler"  # default
    assert (a.subtotal, b.subtotal, a.shipping_fee, b.shipping_fee) == (197_000, 459_000, 24_000, 12_000)
    assert a.lines[0].variant == "Hitam" and b.lines[0].variant == "Putih, 42" and a.lines[0].sku
    assert q.voucher.valid and q.voucher.discount == 50_000 and (a.discount, b.discount) == (15_015, 34_985)
    assert q.totals == {"subtotal": 656_000, "shipping_fee": 36_000, "service_fee": 2_000, "discount": 50_000,
                        "shipping_discount": 0, "total": 644_000}
    d = q.to_dict()
    assert d["payment_methods"] == ["EWALLET", "CARD", "BANK_TRANSFER", "COD"]
    assert d["groups"][0]["shipping_option"] == "CRR-ENX" and d["voucher"]["code"] == "HEMAT50"
    for g in d["groups"]:
        assert g["total"] == g["subtotal"] + g["shipping_fee"] + g["service_fee"] - g["discount"] - \
            g["shipping_discount"]


async def test_market_checkout_creates_one_paid_order_per_store_idempotently():
    now = datetime.now(UTC)
    async with session_scope() as db:
        budi = await customer(db)
        stock = (await db.get(Product, "PRD-10102")).stock
        sold = (await db.get(Product, "PRD-10102")).sold_count
        used = (await db.get(Voucher, "HEMAT50")).used_count
        q = await checkout.quote(db, budi, market_cart(voucher_code="HEMAT50"), now=now, record_attempts=False)
        res = await checkout.create_orders(db, budi, market_cart(voucher_code="HEMAT50"), client_request_id="rq-1",
                                           now=now)
        assert res.created and len(res.orders) == 2
        a, b = res.orders
        assert (a.total, b.total) == (q.groups[0].total, q.groups[1].total)
        assert (a.discount, b.discount) == (15_015, 34_985) and a.voucher_code == b.voucher_code == "HEMAT50"
        assert all(o.simulated and o.status == "PAID" and o.vertical == "MARKET" and o.client_request_id == "rq-1"
                   and re.fullmatch(r"ORD-6\d{6}", o.id) for o in res.orders)
        assert int(b.id[4:]) == int(a.id[4:]) + 1  # consecutive within a checkout
        assert a.courier_id == "CRR-ENX" and a.tracking_number is None and a.eta_at == now + timedelta(days=1)
        assert b.courier_id == "CRR-KLT" and b.eta_at == now + timedelta(days=4)
        assert [e.event_type for e in a.events] == ["ORDER_CREATED", "PAYMENT_CONFIRMED"]
        assert [i.product_id for i in a.items] == ["PRD-10102", "PRD-10103"] and a.items[1].quantity == 2
        pays = await commerce.get_payments_for_order(db, a.id)
        assert len(pays) == 1 and pays[0].status == "CAPTURED" and pays[0].amount == a.total and pays[0].captured_at
        product = await db.get(Product, "PRD-10102")
        assert product.stock == stock - 1 and product.sold_count == sold + 1
        attempts = await commerce.get_voucher_attempts(db, "CUS-1001", "HEMAT50")
        applied = [x for x in attempts if x.status == "APPLIED"]
        assert len(applied) == 1 and applied[0].order_id == a.id and applied[0].cart_subtotal == 656_000
        assert applied[0].vertical == "MARKET" and (await db.get(Voucher, "HEMAT50")).used_count == used + 1

        again = await checkout.create_orders(db, budi, market_cart(voucher_code="HEMAT50"), client_request_id="rq-1",
                                             now=now)
        assert not again.created and [o.id for o in again.orders] == [a.id, b.id]
        assert (await db.get(Product, "PRD-10102")).stock == stock - 1
        assert again.to_dict()["orders"][0]["payment"]["status"] == "CAPTURED"
        with pytest.raises(CheckoutError) as exc:  # one use per account
            await checkout.create_orders(db, budi, market_cart(voucher_code="HEMAT50"), client_request_id="rq-2",
                                         now=now)
        assert exc.value.code == "voucher_invalid" and exc.value.details["failed_condition"] == "USAGE_LIMIT"


async def test_store_payment_quota_vertical_and_unknown_vouchers_never_block_a_quote():
    now = datetime.now(UTC)
    async with session_scope() as db:
        kevin = await customer(db, "CUS-2004")
        lumo = await checkout.quote(db, kevin, market_cart(voucher_code="LUMO10"), now=now)
        assert lumo.voucher.valid and lumo.groups[0].discount == 19_700 and lumo.groups[1].discount == 0  # store only
        card = await checkout.quote(db, kevin, market_cart(voucher_code="LUMO10", payment_method="CARD"), now=now)
        assert not card.voucher.valid and card.voucher.failed_condition == "PAYMENT_METHOD"
        quota = await checkout.quote(db, kevin, market_cart(voucher_code="GRATISONGKIR"), now=now)
        assert not quota.voucher.valid and quota.voucher.failed_condition == "QUOTA" and quota.totals["discount"] == 0
        n = len(await commerce.get_voucher_attempts(db, "CUS-2004", "GRATISONGKIR", limit=50))
        await checkout.quote(db, kevin, market_cart(voucher_code="GRATISONGKIR"), now=now)
        assert len(await commerce.get_voucher_attempts(db, "CUS-2004", "GRATISONGKIR", limit=50)) == n  # deduped
        food_voucher = await checkout.quote(db, kevin, market_cart(voucher_code="MAKANHEMAT"), now=now)
        assert food_voucher.voucher.failed_condition == "VERTICAL"
        latest = (await commerce.get_voucher_attempts(db, "CUS-2004", "MAKANHEMAT"))[0]
        assert (latest.status, latest.failure_reason, latest.vertical) == ("REJECTED", "VERTICAL", "MARKET")
        unknown = await checkout.quote(db, kevin, market_cart(voucher_code="NOPE99"), now=now)
        assert unknown.voucher.failed_condition == "NOT_FOUND"
        assert not await commerce.get_voucher_attempts(db, "CUS-2004", "NOPE99")  # unknown codes are not recorded
        with pytest.raises(CheckoutError) as exc:
            await checkout.create_orders(db, kevin, market_cart(voucher_code="GRATISONGKIR"),
                                         client_request_id="rq-k", now=now)
        assert exc.value.code == "voucher_invalid" and exc.value.status == 422


# ------------------------------------------------------------------------------------------------
# Food: one restaurant, delivery fee by distance, Tunai (COD)
# ------------------------------------------------------------------------------------------------
async def test_food_quote_and_cash_order():
    now = datetime.now(UTC)
    async with session_scope() as db:
        budi = await customer(db)
        q = await checkout.quote(db, budi, food_cart(voucher_code="ONGKIRFOOD"), now=now)
        g = q.groups[0]
        assert g.lines[0].variant == "Komplit, + Mie kuning, + Tetelan" and g.lines[0].unit_price == 46_000
        assert g.lines[0].notes == "Sambal dipisah" and g.lines[1].variant == "Sedikit es"
        assert (g.subtotal, g.shipping_fee, g.service_fee, g.shipping_discount, g.total) == \
            (104_000, 8_000, 2_000, 8_000, 106_000)
        assert g.eta_at == now + timedelta(minutes=15)  # 10 min prep + ceil(3 × 1.4 km)
        assert "shipping_options" not in q.to_dict()["groups"][0]
        assert q.payment_methods == ("EWALLET", "CARD", "COD")
        sold = (await db.get(Product, "PRD-22401")).sold_count
        res = await checkout.create_orders(db, budi, food_cart(voucher_code="ONGKIRFOOD"),
                                           client_request_id="rq-f1", now=now)
        fo = res.orders[0]
        assert (fo.status, fo.vertical, fo.courier_id, fo.total, fo.shipping_discount) == \
            ("PAID", "FOOD", None, 106_000, 8_000)
        assert await commerce.get_payments_for_order(db, fo.id) == []  # cash: nothing captured
        assert [e.event_type for e in fo.events] == ["ORDER_CREATED"] and "tunai" in fo.events[0].description.lower()
        product = await db.get(Product, "PRD-22401")
        assert product.sold_count == sold + 2 and product.stock is None


async def test_food_card_voucher_and_cancelling_a_paid_order_returns_the_voucher():
    now = datetime.now(UTC)
    async with session_scope() as db:
        budi = await customer(db)
        res = await checkout.create_orders(db, budi, food_cart(payment_method="CARD", voucher_code="MAKANHEMAT"),
                                           client_request_id="rq-f2", now=now)
        co = res.orders[0]
        assert co.discount == 15_000 and co.total == 104_000 + 8_000 + 2_000 - 15_000
        assert (await commerce.get_payments_for_order(db, co.id))[0].status == "CAPTURED"
        _, refund, _ = await commerce.cancel_order(db, order=co, reason="Customer request", actor_type="ai",
                                                   actor_id=None, policy_version="food-cancellation-policy v1.0")
        attempt = (await commerce.get_voucher_attempts(db, "CUS-1001", "MAKANHEMAT"))[0]
        assert refund.amount == co.total and refund.reason_code == "CANCELLATION" and attempt.status == "RETURNED"


@pytest.mark.parametrize("body,code,status", [
    (food_cart(groups=[*food_cart()["groups"], {"merchant_id": "MER-21", "items": [{"product_id": "PRD-22110"}]}]),
     "multiple_restaurants", 422),
    (food_cart(groups=[{"merchant_id": "MER-21", "items": [{"product_id": "PRD-22107"}]}]), "product_unavailable",
     409),
    (food_cart(groups=[{"merchant_id": "MER-21", "items": [{"product_id": "PRD-22101"}]}]), "option_required", 422),
    (food_cart(payment_method="BANK_TRANSFER"), "payment_method_not_allowed", 422),
    (food_cart(groups=[{"merchant_id": "MER-01", "items": [{"product_id": "PRD-10103"}]}]), "vertical_mismatch", 422),
    (market_cart(groups=[{"merchant_id": "MER-09", "items": [{"product_id": "PRD-10902", "quantity": 16,
                                                              "options": {"Warna": "Hitam"}}]}]), "out_of_stock", 409),
    (market_cart(groups=[{"merchant_id": "MER-02", "items": [{"product_id": "PRD-10208"}]}]), "product_unavailable",
     409),
    (market_cart(groups=[{"merchant_id": "MER-03", "shipping_option": "CRR-ANI", "items": [
        {"product_id": "PRD-10303", "options": {"Warna": "Hitam", "Ukuran": "39-42"}}]}]),
     "invalid_shipping_option", 422),
    (market_cart(groups=[{"merchant_id": "MER-03", "items": [{"product_id": "PRD-10102"}]}]), "product_not_found",
     422),
    (market_cart(groups=[{"merchant_id": "MER-99", "items": [{"product_id": "PRD-10102"}]}]), "store_not_found", 422),
    (market_cart(groups=[*market_cart()["groups"], market_cart()["groups"][0]]), "duplicate_store", 400),
    (market_cart(groups=[]), "empty_cart", 400),
    (market_cart(groups=[{"merchant_id": "MER-01", "items": [{"product_id": "PRD-10103", "quantity": 0}]}]),
     "invalid_request", 400),
    (market_cart(groups=[{"merchant_id": "MER-01", "items": [{"product_id": "PRD-10103", "quantity": 100}]}]),
     "invalid_request", 400),
    (market_cart(vertical="TRAVEL"), "invalid_vertical", 400),
])
async def test_checkout_errors(body, code, status):
    async with session_scope() as db:
        with pytest.raises(CheckoutError) as exc:
            await checkout.quote(db, await customer(db), body)
    assert exc.value.code == code and exc.value.status == status
    assert set(exc.value.to_dict()) == {"code", "message", "details"}


async def test_create_requires_a_request_id_and_payment_method():
    async with session_scope() as db:
        budi = await customer(db)
        with pytest.raises(CheckoutError) as exc:
            await checkout.create_orders(db, budi, market_cart(), client_request_id="")
        assert exc.value.code == "missing_request_id"
        body = market_cart()
        body.pop("payment_method")
        with pytest.raises(CheckoutError) as exc:
            await checkout.create_orders(db, budi, body, client_request_id="rq-x")
        assert exc.value.code == "invalid_request"
        assert (await checkout.quote(db, budi, body)).totals["total"] > 0  # a quote does not need one


# ------------------------------------------------------------------------------------------------
# Virtual account (market only): pending → pay / cancel / expire
# ------------------------------------------------------------------------------------------------
async def test_virtual_account_cancel_returns_voucher_then_pay_and_expiry():
    now = datetime.now(UTC)
    body = {"vertical": "MARKET", "payment_method": "BANK_TRANSFER", "voucher_code": "WELCOME25", "groups": [
        {"merchant_id": "MER-06", "items": [{"product_id": "PRD-10604"}]}]}
    async with session_scope() as db:
        putri = await customer(db, "CUS-2006")
        vo = (await checkout.create_orders(db, putri, body, client_request_id="rq-va", now=now)).orders[0]
        payment = (await commerce.get_payments_for_order(db, vo.id))[0]
        assert vo.status == "AWAITING_PAYMENT" and vo.payment_due_at == now + timedelta(hours=24)
        assert payment.status == "PENDING" and payment.va_number == checkout.va_number(vo.id) and vo.discount == 50_000
        assert [e.event_type for e in vo.events] == ["ORDER_CREATED"]
        used = (await db.get(Voucher, "WELCOME25")).used_count
        await checkout.cancel_unpaid(db, vo)
        attempt = (await commerce.get_voucher_attempts(db, "CUS-2006", "WELCOME25"))[0]
        assert vo.status == "CANCELLED" and (await commerce.get_payments_for_order(db, vo.id))[0].status == "VOIDED"
        assert attempt.status == "RETURNED" and (await db.get(Voucher, "WELCOME25")).used_count == used - 1
        assert await commerce.get_refunds_for_order(db, vo.id) == []  # nothing was paid

        vo2 = (await checkout.create_orders(db, putri, body, client_request_id="rq-va2", now=now)).orders[0]
        assert (await checkout.quote(db, putri, body, now=now)).voucher.failed_condition == "USAGE_LIMIT"
        with pytest.raises(CheckoutError) as exc:
            await checkout.pay_order(db, vo2, now=now + timedelta(hours=25))
        assert exc.value.code == "payment_expired" and exc.value.status == 409
        await checkout.pay_order(db, vo2, now=now + timedelta(minutes=5))
        captured = (await commerce.get_payments_for_order(db, vo2.id))[0]
        assert vo2.status == "PAID" and captured.status == "CAPTURED"
        assert vo2.events[-1].event_type == "PAYMENT_CONFIRMED" and "Virtual Account" in vo2.events[-1].description
        assert commerce.payment_overview(vo2, [captured])["due_at"] is None
        with pytest.raises(commerce.OrderStateError):
            await checkout.pay_order(db, vo2)
        with pytest.raises(commerce.OrderStateError):
            await checkout.cancel_unpaid(db, vo2)
        seeded = await commerce.get_order(db, "ORD-10007")  # seeded VA order can be paid too
        await checkout.pay_order(db, seeded)
        assert seeded.status == "PAID"


# ------------------------------------------------------------------------------------------------
# Order lists per vertical
# ------------------------------------------------------------------------------------------------
async def test_order_counts_and_pages_per_vertical():
    async with session_scope() as db:
        food = await commerce.count_orders_by_tab(db, "CUS-1001", vertical="FOOD")
        assert food == {"all": 8, "unpaid": 0, "processing": 2, "shipped": 1, "delivered": 3, "completed": 1,
                        "cancelled": 1, "complaints": 0}
        market = await commerce.count_orders_by_tab(db, "CUS-1001", vertical="MARKET")
        everything = await commerce.count_orders_by_tab(db, "CUS-1001")
        assert market["all"] == 13 and everything["all"] == 21
        assert all(everything[k] == food[k] + market[k] for k in everything if k != "complaints")
        page = await commerce.page_orders(db, "CUS-1001", vertical="food", tab="shipped")
        assert [o.id for o in page.orders] == ["ORD-11001"]
        with pytest.raises(ValueError):
            commerce.normalize_vertical("travel")
        assert commerce.normalize_vertical("all") is None and commerce.normalize_vertical("food") == "FOOD"
        assert commerce.refund_reason_label("MISSING_ITEM", "FOOD") == "Menu kurang"
        assert commerce.refund_reason_label("MISSING_ITEM") == "Barang kurang"
