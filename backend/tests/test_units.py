"""Unit tests: extraction, chunking, BM25, policy engine, intent classifier, tool argument validation."""

from __future__ import annotations

import pytest

from app.agent.intents import Intent, classify, detect_confirmation, extract_entities
from app.agent.tools.base import ArgumentError, validate_args
from app.domain.policy import evaluate_voucher
from app.models import Voucher
from app.rag.bm25 import BM25
from app.rag.chunking import chunk_blocks
from app.rag.extract import UnsupportedFile, parse_faq_csv, parse_plain_text, sniff_type
from app.rag.text import tokenize


@pytest.mark.parametrize("text,intent", [
    ("Berapa lama proses refund?", Intent.FAQ),
    ("Pesanan saya di mana?", Intent.ORDER_STATUS),
    ("Saya pesan ayam tapi yang datang nasi.", Intent.WRONG_ITEM),
    ("Order sudah selesai tapi saya belum menerima makanan.", Intent.ORDER_NOT_RECEIVED),
    ("Saldo saya terpotong dua kali.", Intent.DUPLICATE_PAYMENT),
    ("Kenapa voucher saya tidak bisa dipakai?", Intent.VOUCHER_ISSUE),
    ("Saya mau cancel order.", Intent.CANCEL_ORDER),
    ("Saya sudah tiga kali komplain tapi tidak pernah selesai.", Intent.COMPLAINT_ESCALATION),
    ("Saya mau bicara dengan orang.", Intent.HUMAN_REQUEST),
    ("Makanan tidak pernah datang.", Intent.ORDER_NOT_RECEIVED),
    ("my account was hacked", Intent.ACCOUNT_SECURITY),
    ("anak saya keracunan setelah makan", Intent.SAFETY_LEGAL),
])
def test_fallback_classifier_covers_spec_use_cases(text, intent):
    assert classify(text)[0] == intent


def test_entities_and_confirmation():
    e = extract_entities("Voucher HEMAT50 untuk ORD-10002 gagal")
    assert e.order_id == "ORD-10002" and e.voucher_code == "HEMAT50"
    assert extract_entities("voucher saya error").voucher_code is None
    assert detect_confirmation("Ya, batalkan") == "yes" and detect_confirmation("tidak jadi") == "no"


def test_structural_chunking_keeps_heading_path_and_pages():
    text = ("KEBIJAKAN CONTOH\n\n1. Pendahuluan\nIni pendahuluan.\n\n2. Refund\n2.1 Syarat\n"
            + "Kalimat syarat yang cukup panjang. " * 80 + "\n\n2.2 Waktu\nDiproses 1-3 hari kerja.")
    blocks = parse_plain_text(text, page=3)
    chunks = chunk_blocks(blocks, target_tokens=200, max_tokens=300)
    paths = [c.section_path for c in chunks]
    assert "KEBIJAKAN CONTOH > 2. Refund > 2.1 Syarat" in paths
    assert paths[-1] == "KEBIJAKAN CONTOH > 2. Refund > 2.2 Waktu"
    long = [c for c in chunks if c.section_path and c.section_path.endswith("2.1 Syarat")]
    assert len(long) >= 2 and all(c.token_count <= 300 for c in long)  # split on sentence boundaries
    assert all(c.page_start == 3 for c in chunks)
    assert all(c.text.rstrip().endswith((".", "…")) for c in long)


def test_faq_csv_becomes_qa_chunks():
    blocks = parse_faq_csv("kategori,pertanyaan,jawaban\nAkun,Cara ganti email?,Buka pengaturan.\n")
    chunks = chunk_blocks(blocks)
    assert chunks[0].kind == "qa" and chunks[0].heading == "Cara ganti email?" and chunks[0].section_path == "Akun"
    with pytest.raises(UnsupportedFile):
        parse_faq_csv("a,b\n1,2\n")


def test_sniff_type_checks_magic_bytes():
    assert sniff_type("a.pdf", b"%PDF-1.7 ...") == "application/pdf"
    for name, data in [("a.pdf", b"MZ..."), ("a.docx", b"%PDF"), ("a.exe", b"MZ"), ("a.png", b"GIF89a"),
                       ("a.txt", b"\x00\x01binary")]:
        with pytest.raises(UnsupportedFile):
            sniff_type(name, data)


def test_bilingual_tokens_and_bm25():
    assert "refund" in tokenize("pengembalian dana") and "cancel" in tokenize("membatalkan pesanannya")
    docs = [tokenize("Refund diproses 1-3 hari kerja"), tokenize("Voucher minimum belanja")]
    bm = BM25(docs)
    scores = bm.scores(tokenize("berapa lama refund diproses"))
    assert max(scores, key=scores.get) == 0 and bm.coverage(tokenize("refund voucher"), 1) == 0.5


def test_tool_argument_validation():
    schema = {"type": "object", "properties": {"order_id": {"type": "string", "maxLength": 10},
                                               "n": {"type": "integer", "minimum": 1, "maximum": 5},
                                               "reason": {"type": "string", "enum": ["A", "B"]}},
              "required": ["order_id"]}
    assert validate_args(schema, {"order_id": " ORD-1 ", "n": 3.0}) == {"order_id": "ORD-1", "n": 3}
    for bad in ({}, {"order_id": "x", "evil": 1}, {"order_id": "x", "n": 9}, {"order_id": "x", "reason": "C"},
                {"order_id": 5}, {"order_id": "x", "n": True}):
        with pytest.raises(ArgumentError):
            validate_args(schema, bad)


def test_voucher_evaluation_reports_first_failed_condition():
    from datetime import UTC, datetime, timedelta

    now = datetime.now(UTC)
    v = Voucher(code="X", title="t", discount_type="FIXED", discount_value=1, min_spend=50000,
                valid_from=now - timedelta(days=1), valid_until=now + timedelta(days=1), merchant_ids=["M1"],
                payment_methods=["EWALLET"], new_user_only=False, usage_limit_per_user=1, total_quota=None,
                used_count=0, active=True)
    res = evaluate_voucher(v, subtotal=60000, merchant_id="M2", payment_method="EWALLET", customer_prior_orders=3,
                           customer_uses=0)
    assert not res.valid and res.failed_condition == "MERCHANT"
    ok = evaluate_voucher(v, subtotal=60000, merchant_id="M1", payment_method="EWALLET", customer_prior_orders=3,
                          customer_uses=0)
    assert ok.valid
