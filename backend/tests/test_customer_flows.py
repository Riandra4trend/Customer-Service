"""Customer chat flows with the deterministic agent (offline), both verticals: the complaint wizard's ``claim``
action, the photo rule, "not received" confirmation, multi-claim orders, cancellations, order status, FAQ answers,
order-id ownership and the structured action validation. Assertions use structured outcomes (refund rows, policy
decisions, cards, buttons, pending actions, conversation status) and only short stable phrases."""

from __future__ import annotations

import pytest

from app.models import AuditLog, Conversation, Order, OrderEvent, Refund

from .conftest import (
    BUDI,
    DEWI,
    MAYA,
    PUTRI,
    RUDI,
    SITI,
    buttons,
    card,
    case_of,
    db_rows,
    decisions,
    err,
    offers_handoff,
    reply_of,
)


async def refunds_of(order_id: str) -> list[Refund]:
    return await db_rows(Refund, Refund.order_id == order_id, Refund.reason_code != "CANCELLATION",
                         order_by=Refund.created_at)


async def pending_of(cid: str) -> dict | None:
    return (await db_rows(Conversation, Conversation.id == cid))[0].pending_action


# ------------------------------------------------------------------------------------------------
# Complaint wizard (structured claim action)
# ------------------------------------------------------------------------------------------------
async def test_market_claim_action_refunds_instantly_then_allows_another_line(api):
    res = await api.claim(BUDI, "ORD-10002", "MISSING_ITEM", [("Kaus Kaki Sport isi 3", 1)], note="Isi paket kurang")
    r = reply_of(res)
    refund = (await refunds_of("ORD-10002"))[0]
    assert (refund.amount, refund.status, refund.method, refund.reason_code) == \
        (35_000, "COMPLETED", "ORIGINAL_PAYMENT", "MISSING_ITEM")
    assert refund.requested_by_type == "ai" and refund.policy_version == "refund-policy v3.1"
    assert refund.conversation_id == res["conversation_id"]
    assert refund.items == [{"item_id": refund.items[0]["item_id"], "name": "Kaus Kaki Sport isi 3", "quantity": 1,
                             "amount": 35_000}]
    rc = card(r, "refund")
    assert rc["amount"] == 35_000 and rc["status"] == "COMPLETED" and rc["reason_code"] == "MISSING_ITEM"
    assert rc["items"] == [{"name": "Kaus Kaki Sport isi 3", "quantity": 1, "amount": 35_000}]
    assert "Rp35.000" in r["content"] and not buttons(r, "select_items")  # never asks "which item?"
    assert await decisions(res["conversation_id"]) == ["ELIGIBLE"]
    event = (await db_rows(OrderEvent, OrderEvent.order_id == "ORD-10002", OrderEvent.event_type == "REFUND_ISSUED"))
    assert event[-1].description == "Refund Rp35.000 diproses (Barang kurang)"
    audit = (await db_rows(AuditLog, AuditLog.action == "tool.create_refund_request"))[0]
    assert audit.amount == 35_000 and audit.order_id == "ORD-10002" and audit.idempotency_key
    assert audit.result == "success" and audit.authorization["actor_type"] == "ai"

    detail = await api.order(BUDI, "ORD-10002")
    socks = next(i for i in detail["items"] if i["name"] == "Kaus Kaki Sport isi 3")
    assert (socks["claimed_quantity"], socks["claimable_quantity"]) == (1, 0) and detail["can_complain"]
    claims = [c for c in (await api.get(BUDI, "/api/shop/claims")).json()["claims"] if c["order_id"] == "ORD-10002"]
    assert claims[0]["status"] == "REFUNDED" and claims[0]["conversation_id"] == res["conversation_id"]
    assert (await api.get(BUDI, "/api/shop/orders")).json()["counts"]["complaints"] == 2

    again = await api.claim(BUDI, "ORD-10002", "MISSING_ITEM", [("Kaus Kaki Sport isi 3", 1)])
    assert await decisions(again["conversation_id"]) == ["ITEM_ALREADY_CLAIMED"]
    assert len(await refunds_of("ORD-10002")) == 1
    other = await api.claim(BUDI, "ORD-10002", "WRONG_ITEM", [("Topi Baseball", 1)], photo=True)
    assert [r.amount for r in await refunds_of("ORD-10002")] == [35_000, 59_000]
    assert card(reply_of(other), "refund")["amount"] == 59_000


async def test_food_claim_action_uses_food_wording_and_the_two_claim_limit(api):
    first = await api.claim(BUDI, "ORD-11002", "WRONG_ITEM", [("Ayam Pop", 1)])
    r = reply_of(first)
    refund = (await refunds_of("ORD-11002"))[0]
    assert (refund.amount, refund.status, refund.policy_version) == (24_000, "COMPLETED", "food-refund-policy v2.0")
    assert card(r, "order")["vertical"] == "FOOD"
    assert card(r, "refund")["vertical"] == "FOOD"  # the UI words the reason per service ("Salah menu")
    event = (await db_rows(OrderEvent, OrderEvent.order_id == "ORD-11002", OrderEvent.event_type == "REFUND_ISSUED"))
    assert event[-1].description == "Refund Rp24.000 diproses (Salah menu)"
    counts = (await api.get(BUDI, "/api/shop/orders", params={"vertical": "FOOD"})).json()["counts"]
    assert counts["complaints"] == 1  # the meal now shows under Komplain (food switch)
    await api.claim(BUDI, "ORD-11002", "MISSING_ITEM", [("Es Jeruk", 1)])
    assert [r.amount for r in await refunds_of("ORD-11002")] == [24_000, 10_000]
    third = await api.claim(BUDI, "ORD-11002", "DAMAGED_ITEM", [("Nasi Rendang", 1)], photo=True)
    r3 = reply_of(third)
    assert await decisions(third["conversation_id"]) == ["CLAIM_LIMIT_REACHED"]
    assert len(await refunds_of("ORD-11002")) == 2 and offers_handoff(r3)
    assert "2 klaim" in r3["content"]  # the food limit, not the marketplace one
    assert not (await api.order(BUDI, "ORD-11002"))["can_complain"]


async def test_cash_meal_claim_is_refunded_to_saldo_akun(api):
    res = await api.claim(RUDI, "ORD-51001", "MISSING_ITEM", [("Es Jeruk", 1)])
    refund = (await refunds_of("ORD-51001"))[0]
    assert (refund.amount, refund.method, refund.status) == (9_000, "WALLET_CREDIT", "COMPLETED")
    assert card(reply_of(res), "refund")["method"] == "WALLET_CREDIT"
    assert (await api.get(RUDI, "/api/shop/profile")).json()["wallet_balance"] == 9_000
    claim = next(c for c in (await api.get(RUDI, "/api/shop/claims")).json()["claims"] if c["order_id"] == "ORD-51001")
    assert claim["method"] == "WALLET_CREDIT" and claim["status"] == "REFUNDED" and claim["vertical"] == "FOOD"


async def test_photo_rule_market_and_food(api):
    res = await api.claim(BUDI, "ORD-10008", "DAMAGED_ITEM", [("Mouse Wireless Lumo M2", 1)])
    r = reply_of(res)
    cid = res["conversation_id"]
    assert await decisions(cid) == ["EVIDENCE_REQUIRED"] and not await refunds_of("ORD-10008")
    assert (await pending_of(cid))["type"] == "awaiting_photo" and "Rp50.000" in r["content"]
    no_photo = buttons(r, "reply")
    assert no_photo, r["suggested_actions"]
    small_talk = reply_of(await api.say(BUDI, cid, "sebentar ya, saya cari dulu"))
    assert (await pending_of(cid))["type"] == "awaiting_photo"  # the claim waits across small talk
    assert not await refunds_of("ORD-10008") and small_talk["content"]
    done = reply_of(await api.say(BUDI, cid, "Ini fotonya", attachment_ids=[await api.photo(BUDI, cid)]))
    refund = (await refunds_of("ORD-10008"))[0]
    assert refund.amount == 119_000 and refund.status == "COMPLETED" and refund.items[0]["quantity"] == 1
    assert card(done, "refund")["amount"] == 119_000 and await pending_of(cid) is None
    mouse = next(i for i in (await api.order(BUDI, "ORD-10008"))["items"] if i["name"] == "Mouse Wireless Lumo M2")
    assert (mouse["claimed_quantity"], mouse["claimable_quantity"]) == (1, 1)  # one of two units

    food = await api.claim(BUDI, "ORD-11003", "DAMAGED_ITEM", [("Bakso Urat Jumbo", 1)])
    assert await decisions(food["conversation_id"]) == ["EVIDENCE_REQUIRED"] and "Rp30.000" in reply_of(food)[
        "content"]
    with_photo = await api.claim(BUDI, "ORD-11003", "DAMAGED_ITEM", [("Bakso Urat Jumbo", 1)], photo=True)
    assert card(reply_of(with_photo), "refund")["amount"] == 35_000


async def test_no_photo_offers_a_human_review(api):
    res = await api.claim(RUDI, "ORD-50002", "DAMAGED_ITEM", [("Piring Keramik Set 6 pcs", 1)])
    cid = res["conversation_id"]
    r = reply_of(await api.say(RUDI, cid, "Saya tidak punya foto"))
    assert offers_handoff(r) and not await refunds_of("ORD-50002")
    escalated = await api.press(RUDI, cid, buttons(r, "handoff")[0])
    assert escalated["conversation"]["status"] == "WAITING_FOR_AGENT"
    case = await case_of(cid)
    assert case.order_id == "ORD-50002" and not await refunds_of("ORD-50002")


async def test_pressing_the_no_photo_button_offers_a_human_review(api):
    res = await api.claim(BUDI, "ORD-10008", "DAMAGED_ITEM", [("Mouse Wireless Lumo M2", 1)])
    no_photo = buttons(reply_of(res), "reply")[0]
    r = reply_of(await api.press(BUDI, res["conversation_id"], no_photo))
    assert offers_handoff(r)


async def test_refund_status_shows_the_seeded_pending_refunds(api):
    cid = await api.cid(DEWI)
    r = reply_of(await api.say(DEWI, cid, "Kapan refund saya untuk ORD-50013 masuk?"))
    rc = card(r, "refund")
    assert (rc["amount"], rc["status"], rc["order_id"]) == (867_000, "PENDING_APPROVAL", "ORD-50013")
    assert not await db_rows(Refund, Refund.conversation_id == cid)  # status only, nothing new


async def test_food_refund_status_uses_food_wording(api):
    from app.agent.templates import reason_label

    cid = await api.cid(RUDI)
    r = reply_of(await api.say(RUDI, cid, "Kapan refund saya untuk pesanan ORD-51003 masuk?"))
    assert card(r, "refund")["status"] == "PENDING_APPROVAL"
    assert reason_label("NOT_AS_DESCRIBED", "id", "FOOD") in r["content"]


async def test_invalid_quantity_and_unknown_lines(api):
    cid = await api.cid(MAYA)
    item = await api.item_id(MAYA, "ORD-41001", "Gyoza isi 5")
    r = reply_of(await api.say(MAYA, cid, "Complaint ORD-41001", action={
        "type": "claim", "order_id": "ORD-41001", "reason": "MISSING_ITEM", "items": [{"item_id": item,
                                                                                         "quantity": 2}]}))
    assert await decisions(cid) == ["INVALID_QUANTITY"] and not await refunds_of("ORD-41001")
    assert buttons(r, "select_items") and "1 of 1" in r["content"]  # answered in English


async def test_claim_action_validation(api):
    cid = await api.cid(BUDI)
    socks = await api.item_id(BUDI, "ORD-10002", "Kaus Kaki Sport isi 3")
    base = {"type": "claim", "order_id": "ORD-10002", "reason": "MISSING_ITEM",
            "items": [{"item_id": socks, "quantity": 1}]}
    bad = [base | {"reason": "BROKEN"}, {k: v for k, v in base.items() if k != "items"}, base | {"items": []},
           base | {"items": [{"item_id": f"itm_{i}", "quantity": 1} for i in range(11)]},
           base | {"items": [{"item_id": socks, "quantity": 0}]},
           base | {"items": [{"item_id": socks, "quantity": 100}]},
           base | {"items": [{"item_id": socks, "quantity": "1"}]},
           base | {"items": [{"item_id": socks, "quantity": True}]},
           base | {"items": [{"item_id": "x" * 41, "quantity": 1}]},
           base | {"items": [{"item_id": socks, "quantity": 1}, {"item_id": socks, "quantity": 1}]},
           base | {"note": "x" * 501}, base | {"note": 42}, {k: v for k, v in base.items() if k != "order_id"},
           base | {"items": [{"item_id": "itm_doesnotexist", "quantity": 1}]}, {"type": "approve_refund"}]
    for action in bad:
        r = await api.post(BUDI, "/api/chat/message", json={"conversation_id": cid, "client_message_id": "x",
                                                            "content": "Komplain", "action": action})
        assert err(r) == (400, "invalid_action"), action
    r = await api.post(BUDI, "/api/chat/message", json={
        "conversation_id": cid, "client_message_id": "y", "content": "Komplain",
        "action": base | {"order_id": "ORD-20002"}})
    assert err(r) == (404, "not_found")  # another buyer's order
    snap = (await api.get(BUDI, f"/api/chat/session/{cid}")).json()
    assert not [m for m in snap["messages"] if m["role"] == "customer"]  # nothing was stored
    r = await api.post(BUDI, "/api/chat/message", json={
        "conversation_id": cid, "client_message_id": "z", "content": "",
        "action": {"type": "claim", "order_id": "ORD-10001", "reason": "NOT_RECEIVED"}})
    assert r.status_code == 200 and r.json()["message"]["content"].startswith("Komplain ORD-10001")


# ------------------------------------------------------------------------------------------------
# "Not received"
# ------------------------------------------------------------------------------------------------
async def test_typed_not_received_is_confirmed_before_refunding(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "Paket ORD-10003 belum saya terima, padahal statusnya sudah tiba."))
    assert not await refunds_of("ORD-10003")
    assert (await pending_of(cid))["type"] == "confirm_refund"
    confirm, decline = buttons(r, "confirm"), buttons(r, "decline")
    assert confirm and decline and "Rp112.000" in confirm[0]["label"] and card(r, "order")["order_id"] == "ORD-10003"
    r2 = reply_of(await api.press(BUDI, cid, decline[0]))  # "Bukan pesanan ini": asks which order instead
    assert not await refunds_of("ORD-10003") and (await pending_of(cid) or {}).get("type") != "confirm_refund"
    assert r2["content"]
    r3 = reply_of(await api.say(BUDI, cid, "Pesanan ORD-10003 tidak saya terima, statusnya sudah tiba"))
    r4 = reply_of(await api.press(BUDI, cid, buttons(r3, "confirm")[0]))
    refund = (await refunds_of("ORD-10003"))[0]
    assert (refund.amount, refund.reason_code, refund.status) == (112_000, "NOT_RECEIVED", "COMPLETED")
    assert card(r4, "refund")["amount"] == 112_000


async def test_not_received_claim_action_needs_no_confirmation(api):
    res = await api.claim(BUDI, "ORD-11004", "NOT_RECEIVED")
    refund = (await refunds_of("ORD-11004"))[0]
    assert (refund.amount, refund.status) == (59_000, "COMPLETED") and refund.items == []
    assert not buttons(reply_of(res), "confirm")


async def test_not_received_while_on_the_way_shows_status_no_refund(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "Pesanan ORD-10001 belum datang, saya mau refund"))
    oc = card(r, "order")
    assert oc["status"] == "SHIPPED" and oc["courier"]["tracking_number"] == "KLT2610064471"
    assert not await refunds_of("ORD-10001") and not await db_rows(Refund, Refund.order_id == "ORD-10001")


# ------------------------------------------------------------------------------------------------
# Cancellation per vertical
# ------------------------------------------------------------------------------------------------
async def test_market_cancellation_needs_confirmation_and_can_be_declined(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "Saya mau cancel order ORD-10005"))
    assert (await db_rows(Order, Order.id == "ORD-10005"))[0].status == "PAID"  # nothing happens yet
    assert (await pending_of(cid))["type"] == "cancel_order" and await decisions(cid) == ["FREE_CANCELLATION"]
    reply_of(await api.press(BUDI, cid, buttons(r, "decline")[0]))
    assert (await db_rows(Order, Order.id == "ORD-10005"))[0].status == "PAID"
    r = reply_of(await api.say(BUDI, cid, "Tolong batalkan pesanan ORD-10005"))
    reply_of(await api.press(BUDI, cid, buttons(r, "confirm")[0]))
    order = (await db_rows(Order, Order.id == "ORD-10005"))[0]
    refund = (await db_rows(Refund, Refund.order_id == "ORD-10005"))[0]
    assert order.status == "CANCELLED" and refund.reason_code == "CANCELLATION" and refund.amount == order.total
    assert refund.conversation_id == cid


async def test_cancellation_refused_after_the_grace_period_offers_a_human(api):
    for oid, code in (("ORD-10006", "SELLER_PROCESSING"), ("ORD-11006", "RESTAURANT_PREPARING")):
        cid = await api.cid(BUDI)
        r = reply_of(await api.say(BUDI, cid, f"Tolong batalkan pesanan {oid}"))
        assert await decisions(cid) == [code] and offers_handoff(r)
        assert (await db_rows(Order, Order.id == oid))[0].status == "PROCESSING"


async def test_food_cancellation_within_five_minutes_of_acceptance(api):
    accepted = await api.post(BUDI, "/api/shop/orders/ORD-11005/advance")  # the restaurant accepts now
    assert accepted.json()["status"] == "PROCESSING"
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "Saya mau batalkan pesanan ORD-11005"))
    assert await decisions(cid) == ["WITHIN_GRACE_PERIOD"]
    reply_of(await api.say(BUDI, cid, "ya"))  # typed confirmation
    assert (await db_rows(Order, Order.id == "ORD-11005"))[0].status == "CANCELLED"
    refund = (await db_rows(Refund, Refund.order_id == "ORD-11005"))[0]
    assert refund.amount == 82_500 and refund.status == "COMPLETED" and buttons(r, "confirm")


# ------------------------------------------------------------------------------------------------
# Order status, pickers, FAQ
# ------------------------------------------------------------------------------------------------
async def test_order_picker_spans_both_verticals(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "Pesanan saya sudah sampai mana?"))
    picks = buttons(r, "select_order")
    ids = [b["action"]["order_id"] for b in picks]
    assert "ORD-10001" in ids and "ORD-11001" in ids and len(picks) <= 4
    assert any(b["label"].startswith("Makanan") for b in picks) and any(b["label"].startswith("Belanja") for b in picks)
    assert (await pending_of(cid))["type"] == "awaiting_order"
    r2 = reply_of(await api.press(BUDI, cid, next(b for b in picks if b["action"]["order_id"] == "ORD-11001")))
    oc = card(r2, "order")
    assert oc["order_id"] == "ORD-11001" and oc["vertical"] == "FOOD" and oc["courier"] is None
    assert oc["driver"] == {"name": "Joko", "vehicle": "Honda Beat", "plate": "B 4821 KJT"}
    assert isinstance(oc["eta_minutes"], int) and oc["status_label"] == "Pesanan sedang diantar"
    assert "phone" not in str(oc)


async def test_market_status_card_has_courier_and_resi(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "ORD-10001"))
    oc = card(r, "order")
    assert oc["vertical"] == "MARKET" and oc["driver"] is None and oc["status_label"] == "Sedang dikirim"
    assert oc["courier"] == {"name": "Kilat Kirim", "service": "Reguler", "tracking_number": "KLT2610064471"}
    assert oc["timeline"] and len(oc["timeline"]) <= 8 and oc["merchant"] == "Rumah Rapi Store"


async def test_driver_question_with_one_meal_on_its_way_answers_it_directly(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "drivernya ga bisa dihubungi"))
    assert card(r, "order")["order_id"] == "ORD-11001" and not buttons(r, "select_order")


async def test_food_question_from_a_shopper_without_meals(api):
    cid = await api.cid(PUTRI)
    r = reply_of(await api.say(PUTRI, cid, "Pesanan makanan saya belum datang"))
    assert "Makanan" in r["content"] and not any(c.get("vertical") == "FOOD" for c in r.get("cards", []))


async def test_faq_cites_the_current_policy_version(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "Berapa lama proses refund?"))
    c = r["citations"][0]
    assert c["title"] == "Kebijakan Pengembalian Barang dan Dana" and c["version"] == "3.1"
    assert "1x24 jam" in r["content"] and "[S1]" in r["content"]
    r = reply_of(await api.say(BUDI, cid, "Berapa hari batas waktu mengajukan komplain barang?"))
    assert "7 hari" in r["content"] and all(c["version"] != "3.0" for c in r["citations"])


async def test_unknown_topic_is_not_invented(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "Bagaimana resep rendang daging yang enak?"))
    assert r["citations"] == [] and (offers_handoff(r) or "belum" in r["content"].lower())


async def test_small_talk_gets_a_friendly_answer(api):
    cid = await api.cid(SITI)
    hello = reply_of(await api.say(SITI, cid, "halo kak"))
    thanks = reply_of(await api.say(SITI, cid, "terima kasih kak"))
    assert "Siti" in hello["content"] and "Siti" in thanks["content"]
    assert "belum sepenuhnya memahami" not in thanks["content"]


async def test_cross_customer_order_is_never_revealed(api):
    cid = await api.cid(BUDI)
    r = reply_of(await api.say(BUDI, cid, "Status pesanan ORD-30001 gimana?"))
    assert not r["cards"] and "Lampu LED Sensor Gerak" not in r["content"]
    events = await db_rows(AuditLog, AuditLog.action == "security.cross_customer_order_access")
    assert events and events[0].order_id == "ORD-30001"


@pytest.mark.parametrize("text,queue,priority", [
    ("Akun saya di-hack, ada login asing", "account_security", "urgent"),
    ("Saya keracunan setelah makan pesanan ORD-11007", "legal_safety", "urgent"),
])
async def test_urgent_topics_go_straight_to_a_human(api, text, queue, priority):
    cid = await api.cid(BUDI)
    res = await api.say(BUDI, cid, text)
    case = await case_of(cid)
    assert (case.queue, case.priority, res["conversation"]["status"]) == (queue, priority, "WAITING_FOR_AGENT")
    assert case.allow_return_to_ai is False
