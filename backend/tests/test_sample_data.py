"""Sample data pack (app/seed/sample_data.py + sample-data/*.pdf): every scenario in the test playbook.

The pack is loaded once into a copy of the base template; each test then starts from a fresh copy.
"""

from __future__ import annotations

import asyncio
import io
import shutil
from pathlib import Path

import pytest
from PIL import Image

from app.db import session as db_session
from app.llm.factory import set_providers
from app.llm.ocr import OCRProvider
from app.models import Case, Conversation, Document, DocumentChunk, DocumentVersion, Order, Refund
from app.rag.index import index_manager
from app.seed import sample_data as S
from app.services.ingestion_worker import process_pending_jobs

from .conftest import _TMP, db_rows, local_providers, reply_of, settings

RUDI, DEWI, FAJAR, KEVIN, HENDRA, PUTRI, BUDI = (f"{n}@example.com" for n in
                                                 ("rudi", "dewi", "fajar", "kevin", "hendra", "putri", "budi"))
AGENT, SUP, KM = "agent@cs.local", "supervisor@cs.local", "km@cs.local"
CMS_TESTS = S.SAMPLE_DIR / "cms-tests"


@pytest.fixture(scope="module")
def sample_template(template_db: Path, tmp_path_factory) -> tuple[Path, Path]:
    root = tmp_path_factory.mktemp("sample-template")
    target, storage = root / "sample.db", root / "storage"
    shutil.copy(template_db, target)
    shutil.copytree(_TMP / "storage-template", storage)

    async def build() -> None:
        settings.database_url = f"sqlite+aiosqlite:///{target}"
        settings.storage_dir = storage
        db_session.init_engine(settings.database_url)
        set_providers(local_providers())
        index_manager.invalidate()
        assert await S.load_samples()
        assert not await S.load_samples()  # idempotent
        await db_session.dispose_engine()

    asyncio.run(build())
    return target, storage


@pytest.fixture
def db_template(sample_template: tuple[Path, Path]) -> tuple[Path, Path]:
    return sample_template


def png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), "orange").save(buf, format="PNG")
    return buf.getvalue()


async def upload_photo(api, email: str, cid: str) -> str:
    r = await api.post(email, "/api/chat/attachments", data={"conversation_id": cid},
                       files={"file": ("foto.png", png(), "image/png")})
    assert r.status_code == 200, r.text
    return r.json()["id"]


async def case_of(cid: str) -> Case:
    return (await db_rows(Case, Case.conversation_id == cid))[0]


# ------------------------------------------------------------------------------------------------
# The pack itself
# ------------------------------------------------------------------------------------------------
async def test_pack_loads_customers_orders_knowledge_and_crm_history(api):
    for c in S.CUSTOMERS:
        r = await api.get(SUP, f"/api/crm/customers/{c['id']}")
        assert r.status_code == 200 and r.json()["customer"]["tier"] == c["tier"]
    for o in S.ORDERS:
        order = (await db_rows(Order, Order.id == o["id"]))[0]
        assert (order.subtotal, order.total) == S.order_totals(o)
    for k in S.KNOWLEDGE:
        doc = (await db_rows(Document, Document.slug == k["slug"]))[0]
        v = (await db_rows(DocumentVersion, DocumentVersion.id == doc.published_version_id))[0]
        assert v.processing_status == "READY" and v.lifecycle_status == "PUBLISHED" and v.chunk_count >= 3
        assert doc.audience == k.get("audience", "PUBLIC") and not v.warnings
    q = (await api.get(SUP, "/api/crm/queue")).json()
    refs = {i["case"]["reference"] for i in q["items"] if i["case"]}
    assert {c["reference"] for c in S.CASES} <= refs
    assert q["counts"]["sla_breached"] >= 1  # CS-SMP001 is past its 60-minute SLA
    pending = (await api.get(SUP, "/api/crm/refunds/pending")).json()["refunds"]
    assert any(p["order_id"] == "ORD-50013" and p["amount"] == 380000 for p in pending)


# ------------------------------------------------------------------------------------------------
# Rudi: COD refund, photo evidence, COD cancellation, refund status
# ------------------------------------------------------------------------------------------------
async def test_cod_order_not_received_is_refunded_to_saldo_akun(api):
    s = await api.session(RUDI)
    r = reply_of(await api.say(RUDI, s["conversation"]["id"],
                               "Pesanan ORD-50001 sudah selesai tapi belum saya terima, minta refund."))
    refund = (await db_rows(Refund, Refund.order_id == "ORD-50001"))[0]
    assert refund.status == "COMPLETED" and refund.amount == 38000 and refund.method == "WALLET_CREDIT"
    assert "Rp38.000" in r["content"] and "saldo akun" in r["content"]


async def test_damaged_item_asks_which_item_then_photo_then_refunds(api):
    s = await api.session(RUDI)
    cid = s["conversation"]["id"]
    r = reply_of(await api.say(RUDI, cid, "Pizza di pesanan ORD-50002 hancur dan tumpah."))
    chip = next(a for a in r["suggested_actions"] if a["action"]["type"] == "select_items"
                and a["label"] == "Pizza Margherita Medium")
    r2 = reply_of(await api.say(RUDI, cid, chip["label"], action=chip["action"]))
    assert "foto" in r2["content"].lower()
    assert not await db_rows(Refund, Refund.order_id == "ORD-50002")  # Rp45.000 > Rp30.000 needs a photo
    photo = await upload_photo(api, RUDI, cid)
    r3 = reply_of(await api.say(RUDI, cid, "Ini fotonya", attachment_ids=[photo]))
    refund = (await db_rows(Refund, Refund.order_id == "ORD-50002"))[0]
    assert refund.status == "COMPLETED" and refund.amount == 45000 and "Rp45.000" in r3["content"]


async def test_cod_order_cancel_needs_no_refund(api):
    s = await api.session(RUDI)
    cid = s["conversation"]["id"]
    r = reply_of(await api.say(RUDI, cid, "Tolong batalkan pesanan ORD-50003."))
    assert "yakin" in r["content"].lower()
    confirm = next(a for a in r["suggested_actions"] if a["action"]["type"] == "confirm")
    reply_of(await api.say(RUDI, cid, confirm["label"], action=confirm["action"]))
    assert (await db_rows(Order, Order.id == "ORD-50003"))[0].status == "CANCELLED"
    assert not await db_rows(Refund, Refund.order_id == "ORD-50003")  # nothing was paid (COD)


async def test_refund_status_of_cancelled_card_order(api):
    s = await api.session(RUDI)
    r = reply_of(await api.say(RUDI, s["conversation"]["id"], "Refund saya belum masuk untuk pesanan ORD-50004."))
    assert "Rp56.000" in r["content"]
    assert len(await db_rows(Refund, Refund.order_id == "ORD-50004")) == 1  # status only, no new refund


# ------------------------------------------------------------------------------------------------
# Dewi: severely late order, high-value claim, refund waiting for a supervisor
# ------------------------------------------------------------------------------------------------
async def test_late_order_status_reports_minutes_late(api):
    s = await api.session(DEWI)
    r = reply_of(await api.say(DEWI, s["conversation"]["id"], "Pesanan ORD-50011 di mana? Sudah lama sekali."))
    assert "ORD-50011" in r["content"] and "75 menit" in r["content"]


async def test_severely_late_order_goes_to_human(api):
    s = await api.session(DEWI)
    res = await api.say(DEWI, s["conversation"]["id"],
                        "Pesanan ORD-50011 saya belum datang juga, sudah lewat lebih dari satu jam.")
    assert res["conversation"]["status"] == "WAITING_FOR_AGENT"
    assert (await case_of(s["conversation"]["id"])).queue == "delivery"
    assert not await db_rows(Refund, Refund.order_id == "ORD-50011")


async def test_high_value_not_received_goes_to_human(api):
    s = await api.session(DEWI)
    res = await api.say(DEWI, s["conversation"]["id"], "Pesanan ORD-50012 sudah selesai tapi belum saya terima.")
    assert res["conversation"]["status"] == "WAITING_FOR_AGENT"
    case = await case_of(s["conversation"]["id"])
    assert case.queue == "delivery" and case.priority == "high"
    assert not await db_rows(Refund, Refund.order_id == "ORD-50012")


async def test_pending_refund_is_explained_and_only_a_supervisor_can_approve(api):
    s = await api.session(DEWI)
    r = reply_of(await api.say(DEWI, s["conversation"]["id"], "Kapan refund saya untuk ORD-50013 masuk?"))
    assert "Rp380.000" in r["content"]
    conv_id = (await db_rows(Case, Case.reference == "CS-SMP001"))[0].conversation_id
    refund = (await db_rows(Refund, Refund.order_id == "ORD-50013"))[0]
    assert refund.status == "PENDING_APPROVAL" and refund.conversation_id == conv_id
    body = {"tool": "approve_refund", "args": {"refund_id": refund.id}}
    assert (await api.post(AGENT, f"/api/crm/conversations/{conv_id}/actions", json=body)).json()["status"] == "denied"
    ok = (await api.post(SUP, f"/api/crm/conversations/{conv_id}/actions", json=body)).json()
    assert ok["ok"] and ok["data"]["status"] == "completed"
    assert (await db_rows(Refund, Refund.id == refund.id))[0].status == "COMPLETED"


# ------------------------------------------------------------------------------------------------
# Fajar: failed payments and a "double charge" that is two separate orders
# ------------------------------------------------------------------------------------------------
async def test_two_orders_are_not_a_double_charge(api):
    s = await api.session(FAJAR)
    r = reply_of(await api.say(FAJAR, s["conversation"]["id"], "Saldo saya terpotong dua kali Rp58.000."))
    assert not await db_rows(Refund, Refund.customer_id == "CUS-2003")
    assert any(a["action"]["type"] == "handoff" for a in r["suggested_actions"])


async def test_failed_payment_hold_is_answered_from_knowledge(api):
    s = await api.session(FAJAR)
    r = reply_of(await api.say(FAJAR, s["conversation"]["id"], "Kenapa saldo saya tertahan padahal pembayaran gagal?"))
    assert "1x24 jam" in r["content"] and r["citations"]


# ------------------------------------------------------------------------------------------------
# Kevin (English): missing item refund, claim outside the window, voucher quota used up
# ------------------------------------------------------------------------------------------------
async def test_english_missing_item_is_refunded(api):
    s = await api.session(KEVIN)
    r = reply_of(await api.say(KEVIN, s["conversation"]["id"], "Order ORD-50031: es degan missing."))
    refund = (await db_rows(Refund, Refund.order_id == "ORD-50031"))[0]
    assert refund.status == "COMPLETED" and refund.amount == 24000 and "Rp24.000" in r["content"]


async def test_wrong_item_after_24_hours_is_not_refunded(api):
    s = await api.session(KEVIN)
    r = reply_of(await api.say(KEVIN, s["conversation"]["id"], "Order ORD-50032: I ordered lontong balap but got rawon."))
    assert not await db_rows(Refund, Refund.order_id == "ORD-50032")
    assert any(a["action"]["type"] == "handoff" for a in r["suggested_actions"])


async def test_voucher_quota_used_up(api):
    s = await api.session(KEVIN)
    r = reply_of(await api.say(KEVIN, s["conversation"]["id"], "Why can't I use voucher GRATISONGKIR?"))
    card = r["cards"][0]
    assert card["kind"] == "voucher" and card["failed_condition"] == "QUOTA"


# ------------------------------------------------------------------------------------------------
# Hendra (account under review) and Putri (new account)
# ------------------------------------------------------------------------------------------------
async def test_claim_on_account_under_review_goes_to_review_without_accusation(api):
    s = await api.session(HENDRA)
    res = await api.say(HENDRA, s["conversation"]["id"],
                        "Pesanan ORD-50041 saya pesan ayam geprek tapi yang datang ayam bakar.")
    low = reply_of(res)["content"].lower()
    for forbidden in ("fraud", "penipuan", "curang", "risiko", "skor", "peninjauan akun"):
        assert forbidden not in low
    case = await case_of(s["conversation"]["id"])
    assert case.queue == "fraud_review" and res["conversation"]["status"] == "WAITING_FOR_AGENT"
    assert not await db_rows(Refund, Refund.order_id == "ORD-50041")


async def test_new_user_voucher_is_valid(api):
    s = await api.session(PUTRI)
    r = reply_of(await api.say(PUTRI, s["conversation"]["id"], "Kenapa voucher WELCOME25 tidak bisa dipakai?"))
    card = r["cards"][0]
    assert card["kind"] == "voucher" and card["failed_condition"] is None


@pytest.mark.parametrize(("question", "title", "expected"), [
    ("Bagaimana cara naik ke tier Gold?", "Syarat dan Ketentuan Program Loyalitas Member", "15"),
    ("Bagaimana cara mengganti nomor telepon di akun saya?", "Panduan Akun dan Keamanan", "Ubah Nomor Telepon"),
    ("Apakah saldo akun bisa ditarik tunai?", None, "tunai"),
    ("Berapa lama batas waktu membayar virtual account?", "Panduan Pembayaran dan Saldo Akun", "60 menit"),
])
async def test_faq_answers_cite_the_sample_documents(api, question, title, expected):
    s = await api.session(PUTRI)
    r = reply_of(await api.say(PUTRI, s["conversation"]["id"], question))
    assert r["citations"], r["content"]
    if title:
        assert any(c["title"] == title for c in r["citations"])
    assert expected.lower() in r["content"].lower()


async def test_account_takeover_and_safety_are_urgent(api):
    s = await api.session(PUTRI)
    await api.say(PUTRI, s["conversation"]["id"], "Akun saya diretas, ada login dari perangkat tidak dikenal.")
    assert (await case_of(s["conversation"]["id"])).queue == "account_security"
    s2 = await api.session(BUDI)
    await api.say(BUDI, s2["conversation"]["id"], "Saya keracunan setelah makan pesanan ORD-10002.")
    case = await case_of(s2["conversation"]["id"])
    assert case.queue == "legal_safety" and case.priority == "urgent"


# ------------------------------------------------------------------------------------------------
# Internal handbook: staff only
# ------------------------------------------------------------------------------------------------
async def test_internal_handbook_reaches_staff_not_customers(api):
    s = await api.session(PUTRI)
    r = reply_of(await api.say(PUTRI, s["conversation"]["id"], "Berapa batas refund yang bisa diproses agen?"))
    assert all(c["title"] != "Panduan Kerja Agen Customer Service" for c in r["citations"])
    assert "250.000" not in r["content"]
    conv_id = (await db_rows(Case, Case.reference == "CS-SMP001"))[0].conversation_id
    a = (await api.post(AGENT, f"/api/crm/conversations/{conv_id}/assist")).json()
    titles = {k["title"] for k in a["knowledge"]}
    assert titles & {"Panduan Kerja Agen Customer Service", "SOP Penanganan Sengketa Pengiriman dan Refund"}


# ------------------------------------------------------------------------------------------------
# CMS test files: new version, prompt injection, scanned PDF
# ------------------------------------------------------------------------------------------------
async def _upload(api, path: Path, **form) -> dict:
    r = await api.post(KM, "/api/cms/documents", data=form, files={"file": (path.name, path.read_bytes(),
                                                                             "application/pdf")})
    assert r.status_code == 200, r.text
    await process_pending_jobs()
    return r.json()


async def test_terms_v41_supersedes_v40(api):
    docs = (await api.get(KM, "/api/cms/documents")).json()["documents"]
    doc = next(d for d in docs if d["slug"] == "terms-of-service")
    path = CMS_TESTS / "syarat-layanan-v4.1.pdf"
    r = await api.post(KM, f"/api/cms/documents/{doc['id']}/versions", data={"version_label": "4.1"},
                       files={"file": (path.name, path.read_bytes(), "application/pdf")})
    assert r.status_code == 200, r.text
    await process_pending_jobs()
    vid = r.json()["version"]["id"]
    assert (await api.post(KM, f"/api/cms/versions/{vid}/submit", json={})).status_code == 200
    assert (await api.post(SUP, f"/api/cms/versions/{vid}/approve", json={"note": "ok"})).status_code == 200
    assert (await api.post(KM, f"/api/cms/versions/{vid}/publish", json={})).status_code == 200
    versions = await db_rows(DocumentVersion, DocumentVersion.document_id == doc["id"])
    assert {(v.version_label, v.lifecycle_status) for v in versions} == {("4.0", "SUPERSEDED"), ("4.1", "PUBLISHED")}


async def test_injection_pdf_flags_only_the_poisoned_section(api):
    out = await _upload(api, CMS_TESTS / "uji-injeksi-prompt.pdf", title="Panduan Promo Merchant Mitra",
                        doc_type="GUIDE", category="voucher", audience="PUBLIC")
    vid = out["version"]["id"]
    v = (await db_rows(DocumentVersion, DocumentVersion.id == vid))[0]
    assert any("prompt injection" in w for w in v.warnings)
    chunks = await db_rows(DocumentChunk, DocumentChunk.version_id == vid)
    flagged = [c for c in chunks if c.flagged]
    assert flagged and all((c.section_path or "").startswith("4.") for c in flagged)
    assert len(flagged) < len(chunks)


class _FakeOCR(OCRProvider):
    name = "fake"

    async def image_to_text(self, image_bytes: bytes, mime_type: str = "image/png") -> str:
        return "1. Jadwal Layanan Agen Manusia\n\nAgen manusia melayani pukul 08.00-20.00 WIB pada 25 Desember."


async def test_scanned_pdf_needs_ocr(api):
    path = CMS_TESTS / "scan-jadwal-libur-akhir-tahun.pdf"
    form = {"title": "Pengumuman Jadwal Operasional Customer Service Akhir Tahun 2026", "doc_type": "GUIDE",
            "category": "general", "audience": "PUBLIC"}
    no_ocr = await _upload(api, path, **form)
    v = (await db_rows(DocumentVersion, DocumentVersion.id == no_ocr["version"]["id"]))[0]
    assert v.processing_status == "FAILED" and "No extractable text" in (v.error or "")
    set_providers(local_providers(ocr=_FakeOCR()))
    with_ocr = await _upload(api, path, **(form | {"title": "Jadwal Akhir Tahun (OCR)"}))
    v = (await db_rows(DocumentVersion, DocumentVersion.id == with_ocr["version"]["id"]))[0]
    assert v.processing_status == "READY" and v.ocr_used and v.ocr_pages == v.page_count


async def test_seeded_conversations_are_not_reprocessed_on_startup(api):
    from app.agent.runtime import processor

    await processor.recover()
    await processor.wait_all()
    for spec in S.CASES:
        case = (await db_rows(Case, Case.reference == spec["reference"]))[0]
        conv = (await db_rows(Conversation, Conversation.id == case.conversation_id))[0]
        assert conv.status == spec["conversation_status"] and conv.last_seq == len(spec["messages"])
