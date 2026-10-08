"""Knowledge retrieval with the offline hash embedder (the calibration the suite runs with): the demo questions of
both verticals land on the intended document and pass the FAQ relevance gate, off-topic questions do not, internal
documents are staff-only, and the chat answers key questions with the right citation."""

from __future__ import annotations

import pytest

from app.agent.workflows.support import guess_domains
from app.db.session import session_scope
from app.rag.retriever import answers_question, retriever

from .conftest import BUDI, MAYA, PUTRI, reply_of

# (question, expected slug of the top document ("a|b": both documents answer it), key phrase in the top chunks),
# from the kb-content / kb-food handoff tables
MARKET = [
    ("Berapa lama proses refund ke e-wallet?", "refund-policy", "1x24 jam"),
    ("Berapa hari batas waktu komplain barang rusak?", "refund-policy", "7 hari"),
    ("Apa yang berubah di kebijakan pengembalian versi 3.1?", "refund-policy", "7 hari"),
    ("Apakah wajib video unboxing?", "complaint-warranty-guide", "Rp50.000"),
    ("Paket saya ditandai sudah tiba tapi tidak ada", "delivery-policy", "3 hari"),
    ("Resi belum update sejak kemarin", "delivery-policy", "2x24 jam"),
    ("Bagaimana kalau paket hilang?", "delivery-policy", None),
    ("Bisa ubah alamat pengiriman setelah bayar?", "delivery-policy", None),
    ("Bagaimana cara membatalkan pesanan yang sudah dibayar?", "cancellation-policy", None),
    ("Kenapa pesanan tidak bisa dibatalkan setelah dikemas?", "cancellation-policy", "60 menit"),
    ("Batas waktu pembayaran virtual account berapa lama?", "payment-faq", "24 jam"),
    ("Saldo saya terpotong dua kali", "payment-faq", None),
    ("Kenapa voucher gratis ongkir tidak bisa dipakai?", "voucher-terms", None),
    ("Apakah voucher kembali kalau pesanan dibatalkan?", "voucher-terms", None),
    ("Apa bedanya garansi resmi dan garansi toko?", "complaint-warranty-guide", None),
    ("Barang yang saya terima diduga palsu", "complaint-warranty-guide", None),
    ("Apa itu Official Store dan Star Seller?", "general-faq", None),
    ("Jam berapa CS manusia bisa dihubungi?", "general-faq", "06.00-24.00 WIB"),
    ("Bagaimana cara naik ke tier Gold?", "sk-program-loyalitas", "15"),
    ("Bagaimana cara mengamankan akun dari OTP palsu?", "panduan-akun-keamanan", "OTP"),
    ("Dana COD dikembalikan ke mana?", "payment-faq", "saldo akun"),
    ("Ada kompensasi kalau paket terlambat?", "sk-kompensasi", "Rp20.000"),
    ("How long does a refund take?", "refund-policy", None),
    ("How do I return a damaged item?", "complaint-warranty-guide", None),
    ("Can I cancel my order?", "cancellation-policy", "60 menit"),
    ("Refund saya ditolak, bagaimana cara banding?", "complaint-warranty-guide", None),
    ("Berapa biaya layanan?", "general-faq", "Rp1.000"),
    ("Apakah bisa bayar COD?", "payment-faq", None),
    ("Kurir minta ongkos tambahan", "delivery-policy", None),
    ("Bagaimana cara menghapus akun?", "panduan-akun-keamanan", None),
]
FOOD = [
    ("Makanan saya tumpah, bisa refund?", "food-refund-policy|food-faq", "24 jam"),
    ("Berapa lama batas komplain makanan?", "food-refund-policy", "12 jam"),
    ("Pesanan makanan ditandai tiba tapi tidak ada", "food-delivery-policy", "24 jam"),
    ("Driver tidak bisa dihubungi", "food-delivery-policy|food-faq", None),
    ("Bisa batalkan pesanan makanan setelah resto menerima?", "food-cancellation-policy", "5 menit"),
    ("Apakah makanan halal?", "food-faq", "halal"),
    ("Kenapa ongkir makanan mahal?", "food-faq", "Rp2.500"),
    ("Bisa bayar tunai untuk pesan makanan?", "payment-faq|food-faq", "tunai"),
    ("Kompensasi kalau makanan terlambat?", "sk-kompensasi|food-delivery-policy", "Rp15.000"),
    ("Bisa pesan dari dua restoran sekaligus?", "food-faq", "satu restoran"),
    ("Menu yang saya pesan habis", "food-faq", None),
    ("Makanan sudah dingin dan basi", "food-refund-policy", "12 jam"),
    ("Apakah wajib kasih tip ke driver?", "food-delivery-policy", "tidak wajib"),
    ("Voucher MAKANHEMAT tidak bisa dipakai", "voucher-terms", "MAKANHEMAT"),
    ("Pesanan makanan terlambat 1 jam", "food-delivery-policy|food-refund-policy", "45 menit"),
]
OFF_TOPIC = ["resep rendang", "siapa presiden indonesia", "cuaca besok di Jakarta", "rekomendasi film bagus",
             "Bagaimana resep rendang daging yang enak?", "berapa harga emas hari ini",
             "rekomendasi restoran enak di Bali"]
INTERNAL_SLUGS = {"sop-delivery-dispute", "panduan-kerja-agen-cs"}


async def search(question: str, **kw):
    async with session_scope() as db:
        return await retriever.search(db, question, domains=guess_domains(question), **kw)


@pytest.mark.usefixtures("db_file")
@pytest.mark.parametrize("table", ["market", "food"])
async def test_demo_questions_land_on_the_intended_document(table):
    misses = []
    for question, slug, phrase in (MARKET if table == "market" else FOOD):
        res = await search(question)
        top = res.chunks[0].meta if res.chunks else None
        if top is None or top.slug not in slug.split("|"):
            misses.append(f"{question!r}: top {top.slug if top else None}, expected {slug}")
        elif not answers_question(question, res):
            misses.append(f"{question!r}: rejected by the FAQ relevance gate")
        elif phrase and phrase.lower() not in " ".join(c.meta.text for c in res.chunks[:2]).lower():
            misses.append(f"{question!r}: {phrase!r} not in the top chunks")
    assert not misses, "\n".join(misses)


@pytest.mark.usefixtures("db_file")
async def test_off_topic_questions_are_not_answered():
    answered = [q for q in OFF_TOPIC if answers_question(q, await search(q))]
    assert not answered


@pytest.mark.usefixtures("db_file")
async def test_internal_documents_are_staff_only():
    for question in ("Berapa batas refund yang bisa diproses agen?", "kasus makanan terlambat parah masuk antrean apa",
                     "verifikasi paket ditandai tiba tetapi tidak diterima", "target SLA prioritas tinggi"):
        public = await search(question)
        assert not {c.meta.slug for c in public.chunks} & INTERNAL_SLUGS, question
        assert all("500.000" not in c.meta.text and "10.000.000" not in c.meta.text for c in public.chunks)
        staff = await search(question, audiences=frozenset({"PUBLIC", "INTERNAL"}))
        assert {c.meta.slug for c in staff.chunks} & INTERNAL_SLUGS, question


@pytest.mark.usefixtures("db_file")
async def test_superseded_policy_only_with_history():
    current = await search("Berapa hari batas waktu komplain barang?")
    assert {c.meta.version_label for c in current.chunks if c.meta.slug == "refund-policy"} == {"3.1"}
    hist = await search("Berapa hari batas waktu komplain barang?", include_historical=True, top_k=12)
    assert {"3.0", "3.1"} <= {c.meta.version_label for c in hist.chunks if c.meta.slug == "refund-policy"}


@pytest.mark.parametrize("who,question,title,phrase", [
    (PUTRI, "Apakah makanan halal?", "FAQ Pesan Makanan", "halal"),
    (PUTRI, "Bisa pesan dari dua restoran sekaligus?", "FAQ Pesan Makanan", "satu restoran"),
    (BUDI, "Bisa batalkan pesanan makanan setelah resto menerima?", "Kebijakan Pembatalan Pesanan Makanan", "5 menit"),
    (PUTRI, "Apa bedanya layanan Belanja dan Makanan?", "FAQ Umum", "Makanan"),
    (MAYA, "How long does a refund take?", "Kebijakan Pengembalian Barang dan Dana", "1-3 hari kerja"),
    (PUTRI, "Apakah wajib foto untuk komplain makanan?", "Kebijakan Refund Pesanan Makanan", "Rp30.000"),
])
async def test_chat_answers_with_the_right_citation(api, who, question, title, phrase):
    r = reply_of(await api.say(who, await api.cid(who), question))
    assert r["citations"] and r["citations"][0]["title"] == title, [c["title"] for c in r["citations"]]
    assert phrase.lower() in r["content"].lower()
    assert not any(c["title"] in ("Panduan Kerja Agen Customer Service", "SOP Sengketa Pengiriman dan Pengembalian")
                   for c in r["citations"])
