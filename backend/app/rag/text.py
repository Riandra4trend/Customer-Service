"""Tokenisation and light bilingual (Indonesian/English) normalisation for BM25 + local embeddings."""

from __future__ import annotations

import re
import unicodedata

_WORD = re.compile(r"[a-z0-9]+(?:[-'][a-z0-9]+)*")

# Canonical concept tokens so "pengembalian dana" ≈ "refund", "batal" ≈ "cancel", etc.
_PHRASES = {
    "pengembalian dana": "refund",
    "uang kembali": "refund",
    "dana kembali": "refund",
    "money back": "refund",
    "salah pesanan": "wrong_item",
    "salah item": "wrong_item",
    "salah menu": "wrong_item",
    "wrong item": "wrong_item",
    "tidak sesuai": "wrong_item",
    "item hilang": "missing_item",
    "kurang item": "missing_item",
    "missing item": "missing_item",
    "tidak diterima": "not_received",
    "belum diterima": "not_received",
    "belum datang": "not_received",
    "tidak datang": "not_received",
    "not received": "not_received",
    "never arrived": "not_received",
    "terpotong dua kali": "double_charge",
    "potong dua kali": "double_charge",
    "tagihan ganda": "double_charge",
    "double charge": "double_charge",
    "charged twice": "double_charge",
    "duplicate payment": "double_charge",
    "pembayaran ganda": "double_charge",
    "customer service": "agent",
    "layanan pelanggan": "agent",
    "jam operasional": "hours",
    "berapa lama": "duration",
    "how long": "duration",
    "hari kerja": "business_day",
    "business day": "business_day",
    "business days": "business_day",
    "bukti foto": "photo_evidence",
    "photo proof": "photo_evidence",
    "minimal belanja": "min_spend",
    "minimum spend": "min_spend",
    "minimum purchase": "min_spend",
    "kode promo": "voucher",
}
_WORDS = {
    "refund": "refund", "refunds": "refund", "pengembalian": "refund", "refunded": "refund",
    "batal": "cancel", "membatalkan": "cancel", "dibatalkan": "cancel", "pembatalan": "cancel",
    "cancel": "cancel", "cancellation": "cancel", "cancelled": "cancel", "canceled": "cancel", "cancelling": "cancel",
    "voucher": "voucher", "vouchers": "voucher", "promo": "voucher", "kupon": "voucher", "coupon": "voucher",
    "promotion": "voucher", "diskon": "discount", "discount": "discount", "potongan": "discount",
    "pesanan": "order", "order": "order", "orders": "order", "pesan": "order",
    "pengiriman": "delivery", "kirim": "delivery", "antar": "delivery", "delivery": "delivery",
    "diantar": "delivery", "delivered": "delivery", "terkirim": "delivery",
    "kurir": "courier", "driver": "courier", "courier": "courier", "rider": "courier",
    "pembayaran": "payment", "bayar": "payment", "payment": "payment", "saldo": "balance", "balance": "balance",
    "dompet": "wallet", "wallet": "wallet", "ewallet": "wallet",
    "makanan": "food", "food": "food", "restoran": "merchant", "restaurant": "merchant", "merchant": "merchant",
    "toko": "merchant", "resto": "merchant",
    "hari": "day", "days": "day", "day": "day", "jam": "hour", "hours": "hour", "hour": "hour",
    "menit": "minute", "minutes": "minute", "minute": "minute",
    "biaya": "fee", "fee": "fee", "fees": "fee", "ongkir": "delivery_fee",
    "akun": "account", "account": "account", "keamanan": "security", "security": "security",
    "kadaluarsa": "expired", "kedaluwarsa": "expired", "expired": "expired", "berakhir": "expired",
    "syarat": "terms", "ketentuan": "terms", "terms": "terms", "conditions": "terms",
    "kompensasi": "compensation", "compensation": "compensation",
    "lama": "duration", "waktu": "duration", "time": "duration", "take": "duration", "takes": "duration",
    "proses": "process", "process": "process", "processing": "process", "diproses": "process",
    "pemrosesan": "process", "processed": "process",
    "rusak": "damaged", "damaged": "damaged", "tumpah": "damaged", "spilled": "damaged",
    "hilang": "missing", "missing": "missing", "kurang": "missing",
    "telat": "late", "terlambat": "late", "late": "late", "lambat": "late", "delay": "late", "delayed": "late",
    "bukti": "evidence", "evidence": "evidence", "foto": "photo", "photo": "photo",
}
_STOP = {
    "yang", "dan", "di", "ke", "dari", "untuk", "dengan", "ini", "itu", "atau", "saya", "anda", "kami", "kita",
    "apa", "apakah", "bagaimana", "kenapa", "mengapa", "bisa", "tidak", "sudah", "belum", "akan", "ada", "juga",
    "the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are", "be", "my", "i", "you", "we",
    "it", "this", "that", "what", "how", "why", "can", "do", "does", "with", "at", "by", "as", "if", "not",
    "nya", "pada", "oleh", "dalam", "adalah", "jika", "maka", "agar", "tersebut", "was", "were", "will",
}


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").lower()
    for phrase, canon in _PHRASES.items():
        if phrase in text:
            text = text.replace(phrase, f" {canon} ")
    return text


def _strip_suffix(tok: str) -> str:
    # Very light Indonesian suffix handling ("pesanannya" -> "pesanan").
    for suf in ("nya", "lah", "kah"):
        if len(tok) > len(suf) + 3 and tok.endswith(suf):
            return tok[: -len(suf)]
    return tok


def tokenize(text: str, *, keep_stopwords: bool = False) -> list[str]:
    out = []
    for raw in _WORD.findall(normalize(text)):
        tok = _WORDS.get(raw) or _WORDS.get(_strip_suffix(raw)) or _strip_suffix(raw)
        if not keep_stopwords and (tok in _STOP or len(tok) < 2):
            continue
        out.append(tok)
    return out


def estimate_tokens(text: str) -> int:
    """Cheap token estimate (≈4 chars/token) for budgeting; exact counts come from the provider."""
    return max(1, len(text) // 4)
