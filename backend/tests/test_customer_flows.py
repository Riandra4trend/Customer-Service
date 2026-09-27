"""Customer use cases 1-10 and the end-to-end refund scenario (spec §37, §55), deterministic mode."""

from __future__ import annotations

from app.models import AuditLog, Case, Conversation, Order, Refund, ToolCall

from .conftest import db_rows, reply_of

BUDI, SITI, ANDI, MAYA = "budi@example.com", "siti@example.com", "andi@example.com", "maya@example.com"


async def test_faq_refund_duration_cites_current_policy(api):
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Berapa lama proses refund?"))
    assert "1-3 hari kerja" in r["content"]
    assert "5-7" not in r["content"]  # superseded v3.0 must not be used
    assert r["citations"], "policy answers must be cited"
    c = r["citations"][0]
    assert c["title"] == "Kebijakan Refund" and c["version"] == "3.1"
    assert "Waktu" in (c["section"] or "") or "Metode" in (c["section"] or "")


async def test_faq_unknown_topic_does_not_invent(api):
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Bagaimana resep rendang daging yang enak?"))
    assert r["citations"] == []
    assert any(a["action"]["type"] == "handoff" for a in r["suggested_actions"]) or "tidak" in r["content"].lower()


async def test_order_status_asks_which_order_then_answers(api):
    s = await api.session(BUDI)
    cid = s["conversation"]["id"]
    r = reply_of(await api.say(BUDI, cid, "Pesanan saya di mana?"))
    options = [a for a in r["suggested_actions"] if a["action"]["type"] == "select_order"]
    assert len(options) >= 2, r
    choice = next(a for a in options if a["action"]["order_id"] == "ORD-10001")
    r2 = reply_of(await api.say(BUDI, cid, choice["label"], action=choice["action"]))
    assert "ORD-10001" in r2["content"] and "diantar" in r2["content"]
    assert r2["cards"][0]["kind"] == "order" and r2["cards"][0]["status"] == "DELIVERING"


async def test_wrong_item_auto_refund(api):
    s = await api.session(BUDI)
    res = await api.say(BUDI, s["conversation"]["id"], "Pesanan ORD-10002: saya pesan ayam tapi yang datang nasi.")
    r = reply_of(res)
    assert "Rp25.000" in r["content"] and "berhasil" in r["content"]
    refunds = await db_rows(Refund, Refund.order_id == "ORD-10002")
    assert len(refunds) == 1 and refunds[0].amount == 25000 and refunds[0].status == "COMPLETED"
    assert refunds[0].reason_code == "WRONG_ITEM" and refunds[0].requested_by_type == "ai"
    assert refunds[0].policy_version == "refund-policy v3.1"
    audits = await db_rows(AuditLog, AuditLog.action == "tool.create_refund_request")
    a = audits[0]
    assert a.amount == 25000 and a.order_id == "ORD-10002" and a.policy_version and a.idempotency_key
    assert a.result == "success" and a.authorization["actor_type"] == "ai"


async def test_e2e_not_received_refund_safe_path(api):
    """Spec §55 path A: 'Pesanan saya belum datang dan saya mau refund.' → verified refund."""
    s = await api.session(BUDI)
    res = await api.say(BUDI, s["conversation"]["id"], "Pesanan ORD-10003 saya belum datang dan saya mau refund.")
    r = reply_of(res)
    refund = (await db_rows(Refund, Refund.order_id == "ORD-10003"))[0]
    assert refund.status == "COMPLETED" and refund.amount == 45000  # full refund incl. fees
    assert "Rp45.000" in r["content"]
    tools = [t.tool_name for t in await db_rows(ToolCall, ToolCall.conversation_id == s["conversation"]["id"])]
    for expected in ("get_order", "get_order_status", "get_delivery_tracking", "get_payment",
                     "check_refund_eligibility", "create_refund_request"):
        assert expected in tools
    conv = (await db_rows(Conversation, Conversation.id == s["conversation"]["id"]))[0]
    assert conv.status == "AI_ACTIVE" and conv.current_order_id == "ORD-10003"


async def test_not_received_while_on_the_way_gives_status_no_refund(api):
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Pesanan ORD-10001 belum datang, saya mau refund"))
    assert "ORD-10001" in r["content"] and "sedang diantar" in r["content"]
    assert not await db_rows(Refund, Refund.order_id == "ORD-10001")


async def test_suspicious_not_received_goes_to_human_without_accusation(api):
    """Use case 10: delivered with photo + repeated disputes → human review, no fraud language."""
    s = await api.session(ANDI)
    res = await api.say(ANDI, s["conversation"]["id"], "Makanan saya ORD-30001 tidak pernah datang.")
    r = reply_of(res)
    low = r["content"].lower()
    for forbidden in ("fraud", "penipuan", "curang", "risk", "risiko", "skor"):
        assert forbidden not in low
    assert "pemeriksaan tambahan" in low and "meneruskan kasus ini" in low
    assert not await db_rows(Refund, Refund.order_id == "ORD-30001")
    case = (await db_rows(Case, Case.conversation_id == s["conversation"]["id"]))[0]
    assert case.queue == "fraud_review" and case.priority == "high" and case.allow_return_to_ai is False
    assert case.risk_context and case.risk_context["level"] == "high"  # staff-only
    summary = case.ai_summary
    assert "not received" in summary["customer_claim"].lower()
    assert any("delivered" in f.lower() for f in summary["verified_facts"])
    assert res["conversation"]["status"] == "WAITING_FOR_AGENT"


async def test_high_value_missing_item_escalates(api):
    s = await api.session(SITI)
    r = reply_of(await api.say(SITI, s["conversation"]["id"], "Pesanan ORD-20002 air mineral nya kurang"))
    assert "meneruskan kasus" in r["content"]
    case = (await db_rows(Case, Case.conversation_id == s["conversation"]["id"]))[0]
    assert case.queue == "refund" and case.priority == "high"
    assert not await db_rows(Refund, Refund.order_id == "ORD-20002")


async def test_duplicate_payment_reversed(api):
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Saldo saya terpotong dua kali."))
    assert "tagihan ganda" in r["content"].lower() and "Rp70.000" in r["content"]
    refunds = await db_rows(Refund, Refund.reason_code == "DUPLICATE_CHARGE")
    assert len(refunds) == 1 and refunds[0].order_id == "ORD-10004" and refunds[0].status == "COMPLETED"


async def test_voucher_explains_failed_condition(api):
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Kenapa voucher saya tidak bisa dipakai?"))
    assert "HEMAT50" in r["content"] and "minimum" in r["content"].lower()
    card = r["cards"][0]
    assert card["kind"] == "voucher" and card["failed_condition"] == "MIN_SPEND"


async def test_voucher_new_user_english(api):
    s = await api.session(MAYA)
    r = reply_of(await api.say(MAYA, s["conversation"]["id"], "Why can't I use voucher WELCOME25?"))
    assert "WELCOME25" in r["content"] and "first order" in r["content"]


async def test_cancellation_requires_confirmation_then_cancels(api):
    s = await api.session(BUDI)
    cid = s["conversation"]["id"]
    r = reply_of(await api.say(BUDI, cid, "Saya mau cancel order ORD-10005"))
    assert "yakin" in r["content"].lower()
    order = (await db_rows(Order, Order.id == "ORD-10005"))[0]
    assert order.status == "PAYMENT_CONFIRMED"  # nothing happens before confirmation
    confirm = next(a for a in r["suggested_actions"] if a["action"]["type"] == "confirm")
    r2 = reply_of(await api.say(BUDI, cid, confirm["label"], action=confirm["action"]))
    assert "berhasil dibatalkan" in r2["content"]
    order = (await db_rows(Order, Order.id == "ORD-10005"))[0]
    assert order.status == "CANCELLED"
    refund = (await db_rows(Refund, Refund.order_id == "ORD-10005"))[0]
    assert refund.reason_code == "CANCELLATION" and refund.amount == order.total


async def test_cancellation_by_text_confirmation(api):
    s = await api.session(MAYA)
    cid = s["conversation"]["id"]
    reply_of(await api.say(MAYA, cid, "I want to cancel order ORD-40002"))
    r = reply_of(await api.say(MAYA, cid, "yes"))
    assert "cancelled" in r["content"].lower()
    assert (await db_rows(Order, Order.id == "ORD-40002"))[0].status == "CANCELLED"


async def test_cancellation_not_allowed_while_preparing(api):
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Tolong batalkan pesanan ORD-10006"))
    assert "tidak bisa dibatalkan" in r["content"] and "menyiapkan" in r["content"]
    assert (await db_rows(Order, Order.id == "ORD-10006"))[0].status == "PREPARING"


async def test_complex_dispute_escalates_with_history(api):
    s = await api.session(SITI)
    r = reply_of(await api.say(SITI, s["conversation"]["id"], "Saya sudah tiga kali komplain tapi tidak pernah selesai."))
    assert "3 laporan" in r["content"]
    case = (await db_rows(Case, Case.conversation_id == s["conversation"]["id"]))[0]
    assert case.queue == "complaints" and case.priority == "high"
    assert any("unresolved" in f for f in case.ai_summary["verified_facts"])


async def test_human_request_creates_case_in_queue(api):
    s = await api.session(BUDI)
    res = await api.say(BUDI, s["conversation"]["id"], "Saya mau bicara dengan orang.")
    r = reply_of(res)
    assert "tidak perlu menjelaskan semuanya dari awal" in r["content"]
    assert res["conversation"]["status"] == "WAITING_FOR_AGENT"
    q = (await api.get("agent@cs.local", "/api/crm/queue", params={"filter": "waiting"})).json()
    assert any(i["conversation_id"] == s["conversation"]["id"] for i in q["items"])


async def test_account_security_is_urgent(api):
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Akun saya di-hack, ada login asing"))
    assert "OTP" in r["content"]
    case = (await db_rows(Case, Case.conversation_id == s["conversation"]["id"]))[0]
    assert case.queue == "account_security" and case.priority == "urgent"


async def test_messages_while_waiting_go_to_human_not_ai(api):
    s = await api.session(BUDI)
    cid = s["conversation"]["id"]
    await api.say(BUDI, cid, "Saya mau bicara dengan orang.")
    res = await api.say(BUDI, cid, "Halo? Masih ada orang?")
    assert res["processing"] is False and res["message"]["state"] == "DELIVERED"
    assert "replies" not in res


async def test_refund_request_without_reason_asks_what_happened(api):
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Saya mau refund pesanan ORD-10002"))
    intents = {a["action"].get("intent") for a in r["suggested_actions"]}
    assert {"ORDER_NOT_RECEIVED", "WRONG_ITEM", "MISSING_ITEM"} <= intents
    assert not await db_rows(Refund, Refund.order_id == "ORD-10002")
