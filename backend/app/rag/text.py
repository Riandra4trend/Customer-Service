"""Tokenisation and light bilingual (Indonesian/English) normalisation for BM25 + local embeddings.

Multi-word phrases become one canonical concept token ("tagihan ganda" → ``double_charge``) and single words
map to shared concepts ("paket"/"package"/"parcel" → ``package``), so Indonesian and English questions about the
same thing meet the same knowledge chunks. Phrase tokens keep their underscore: ``guess_domains`` and the FAQ
relevance gate rely on them staying whole.
"""

from __future__ import annotations

import re
import unicodedata

_WORD = re.compile(r"[a-z0-9]+(?:[-'_][a-z0-9]+)*")

# Canonical concept tokens so "pengembalian dana" ≈ "refund", "salah kirim" ≈ "wrong item", etc.
_PHRASES = {
    "pengembalian dana": "refund",
    "uang kembali": "refund",
    "dana kembali": "refund",
    "money back": "refund",
    "salah pesanan": "wrong_item",
    "salah item": "wrong_item",
    "salah menu": "wrong_item",
    "salah kirim": "wrong_item",
    "salah barang": "wrong_item",
    "barang salah": "wrong_item",
    "salah varian": "wrong_item",
    "salah warna": "wrong_item",
    "salah ukuran": "wrong_item",
    "wrong item": "wrong_item",
    "wrong size": "wrong_item",
    "wrong color": "wrong_item",
    "wrong colour": "wrong_item",
    "tidak sesuai pesanan": "wrong_item",
    "tidak sesuai deskripsi": "not_as_described",
    "tidak sesuai foto": "not_as_described",
    "tidak sesuai": "not_as_described",
    "not as described": "not_as_described",
    "tidak original": "not_as_described",
    "tidak asli": "not_as_described",
    "item hilang": "missing_item",
    "kurang item": "missing_item",
    "missing item": "missing_item",
    "barang kurang": "missing_item",
    "tidak diterima": "not_received",
    "belum diterima": "not_received",
    "belum datang": "not_received",
    "tidak datang": "not_received",
    "belum sampai": "not_received",
    "tidak sampai": "not_received",
    "not received": "not_received",
    "never arrived": "not_received",
    "hasn't arrived": "not_received",
    "haven't received": "not_received",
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
    "minimum belanja": "min_spend",
    "minimum spend": "min_spend",
    "minimum purchase": "min_spend",
    "kode promo": "voucher",
    "nomor resi": "tracking",
    "no resi": "tracking",
    "tracking number": "tracking",
    "ongkos kirim": "delivery_fee",
    "shipping fee": "delivery_fee",
    "delivery fee": "delivery_fee",
}
_PHRASE_RX = re.compile(r"\b(" + "|".join(re.escape(p) for p in sorted(_PHRASES, key=len, reverse=True)) + r")\b")

_WORDS = {
    "refund": "refund", "refunds": "refund", "pengembalian": "refund", "refunded": "refund",
    "retur": "complaint", "return": "complaint", "returns": "complaint",
    "batal": "cancel", "membatalkan": "cancel", "dibatalkan": "cancel", "pembatalan": "cancel",
    "batalkan": "cancel", "batalin": "cancel", "dibatalin": "cancel", "cancelkan": "cancel", "cancelin": "cancel",
    "dicancel": "cancel", "dicancelkan": "cancel",
    "cancel": "cancel", "cancellation": "cancel", "cancelled": "cancel", "canceled": "cancel", "cancelling": "cancel",
    "voucher": "voucher", "vouchers": "voucher", "promo": "voucher", "kupon": "voucher", "coupon": "voucher",
    "promotion": "voucher", "diskon": "discount", "discount": "discount", "potongan": "discount",
    "pesanan": "order", "order": "order", "orders": "order", "pesan": "order",
    "pengiriman": "delivery", "kirim": "delivery", "antar": "delivery", "delivery": "delivery",
    "diantar": "delivery", "delivered": "delivery", "terkirim": "delivery", "dikirim": "delivery",
    "deliver": "delivery", "shipping": "delivery", "shipment": "delivery", "shipped": "delivery",
    "kurir": "courier", "driver": "courier", "courier": "courier", "rider": "courier", "ekspedisi": "courier",
    "ojol": "courier", "logistik": "courier",
    "paket": "package", "package": "package", "parcel": "package", "kiriman": "package",
    "resi": "tracking", "awb": "tracking", "tracking": "tracking", "lacak": "tracking", "melacak": "tracking",
    "track": "tracking",
    "alamat": "address", "address": "address",
    "ubah": "change", "diubah": "change", "mengubah": "change", "ganti": "change", "mengganti": "change",
    "diganti": "change", "change": "change",
    "garansi": "warranty", "warranty": "warranty", "guarantee": "warranty",
    "palsu": "fake", "kw": "fake", "fake": "fake", "counterfeit": "fake", "imitasi": "fake", "tiruan": "fake",
    "tukar": "exchange", "menukar": "exchange", "ditukar": "exchange", "exchange": "exchange",
    "barang": "item", "item": "item", "items": "item", "produk": "item", "product": "item", "products": "item",
    "komplain": "complaint", "complain": "complaint", "complaint": "complaint", "keluhan": "complaint",
    "klaim": "complaint", "claim": "complaint",
    "pembayaran": "payment", "bayar": "payment", "payment": "payment", "saldo": "balance", "balance": "balance",
    "dompet": "wallet", "wallet": "wallet", "ewallet": "wallet",
    "makanan": "food", "food": "food", "restoran": "merchant", "restaurant": "merchant", "merchant": "merchant",
    "toko": "merchant", "resto": "merchant", "penjual": "merchant", "seller": "merchant", "store": "merchant",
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
    "rusak": "damaged", "damaged": "damaged", "tumpah": "damaged", "spilled": "damaged", "pecah": "damaged",
    "retak": "damaged", "penyok": "damaged", "cacat": "damaged", "broken": "damaged", "cracked": "damaged",
    "defective": "damaged",
    "hilang": "missing", "missing": "missing", "kurang": "missing", "lost": "missing",
    "telat": "late", "terlambat": "late", "late": "late", "lambat": "late", "delay": "late", "delayed": "late",
    "tiba": "arrive", "arrive": "arrive", "arrived": "arrive", "arrives": "arrive", "arrival": "arrive",
    "bukti": "evidence", "evidence": "evidence", "foto": "photo", "photo": "photo", "photos": "photo",
    # food delivery: English questions meet the Indonesian food documents ("The driver cannot be reached")
    "hubungi": "contact", "dihubungi": "contact", "menghubungi": "contact", "kontak": "contact",
    "contact": "contact", "contacted": "contact", "reach": "contact", "reached": "contact", "reachable": "contact",
    "unreachable": "contact",
    "tunai": "cash", "cash": "cash",
    "dingin": "cold", "cold": "cold", "basi": "stale", "stale": "stale", "spoiled": "stale", "rotten": "stale",
    "alergi": "allergy", "alergen": "allergy", "allergy": "allergy", "allergies": "allergy", "allergic": "allergy",
    "tip": "tip", "tips": "tip", "tipping": "tip",
    "meal": "food", "meals": "food",
}
_STOP = {
    "yang", "dan", "di", "ke", "dari", "untuk", "dengan", "ini", "itu", "atau", "saya", "anda", "kami", "kita",
    "apa", "apakah", "bagaimana", "kenapa", "mengapa", "bisa", "tidak", "sudah", "belum", "akan", "ada", "juga",
    "the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are", "be", "my", "i", "you", "we",
    "it", "this", "that", "what", "how", "why", "can", "do", "does", "with", "at", "by", "as", "if", "not",
    "nya", "pada", "oleh", "dalam", "adalah", "jika", "maka", "agar", "tersebut", "was", "were", "will",
    # colloquial chat filler: never evidence of what a question is about
    "kak", "kakak", "min", "dong", "ya", "yah", "sih", "deh", "nih", "kok", "udah", "aja", "banget", "gan", "sis",
    "mas", "mbak", "please", "pls", "tolong", "mohon",
    "nggak", "ngga", "gak", "ga", "gk", "enggak", "tdk", "kalau", "kalo", "klo", "perlu", "harus", "bila",
    "apabila", "saat", "ketika", "masih", "lagi", "jadi",
}
# Words that make a sentence a question but say nothing about its topic (the FAQ relevance gate ignores them).
QUESTION_WORDS = {
    "berapa", "kapan", "bagaimana", "gimana", "cara", "bisa", "bisakah", "boleh", "apakah", "apa", "mana", "kenapa",
    "mengapa", "siapa", "hi", "hai", "halo", "mau", "ingin", "saja", "ada", "dong", "sih", "how", "what", "when",
    "where", "why", "who", "which", "can", "could", "would", "should", "tell", "me", "about", "any", "there", "get",
    "happens", "happen", "does", "do", "is", "are", "much", "many", "info", "tanya", "nanya",
}


# Every canonical concept token ("damaged", "order", "not_received", ...): words about the problem, never a product.
CONCEPT_TOKENS = frozenset(_WORDS.values()) | frozenset(_PHRASES.values())


def is_stopword(token: str) -> bool:
    return token in _STOP


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").lower().replace("’", "'")
    return _PHRASE_RX.sub(lambda m: f" {_PHRASES[m.group(1)]} ", text)


# Words that only look like they carry a suffix ("masalah" is not "masa" + "-lah").
_NO_SUFFIX = {"masalah", "bermasalah", "permasalahan", "sekolah", "sebelah", "jumlah", "sejumlah", "olahraga",
              "kalah", "telah", "lelah", "salah", "sudahlah", "berkah", "nikah", "langkah"}
_SHORT_STEMS = {"esnya": "es", "mienya": "mie", "minya": "mi"}


def _strip_suffix(tok: str) -> str:
    # Very light Indonesian suffix handling ("pesanannya" -> "pesanan", "tehnya" -> "teh").
    if tok in _NO_SUFFIX:
        return tok
    if tok in _SHORT_STEMS:
        return _SHORT_STEMS[tok]
    for suf, min_stem in (("nya", 3), ("lah", 4), ("kah", 4)):
        if len(tok) >= len(suf) + min_stem and tok.endswith(suf):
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


def content_tokens(text: str) -> dict[str, int]:
    """Topic-bearing tokens of a question (no stop/question words, no order ids) with their weight: a token that
    stands for a multi-word phrase ("tagihan ganda" → double_charge, "nomor resi" → tracking) counts per word."""
    lowered = unicodedata.normalize("NFKC", text or "").lower().replace("’", "'")
    phrase_words: dict[str, int] = {}
    for m in _PHRASE_RX.finditer(lowered):
        canon = _PHRASES[m.group(1)]
        phrase_words[canon] = max(phrase_words.get(canon, 1), len(m.group(1).split()))
    return {t: phrase_words.get(t, 1) for t in tokenize(text)
            if t not in QUESTION_WORDS and not re.fullmatch(r"ord-?\d+|\d+", t)}


def estimate_tokens(text: str) -> int:
    """Cheap token estimate (≈4 chars/token) for budgeting; exact counts come from the provider."""
    return max(1, len(text) // 4)


_FOOD_CUE_RX = re.compile(
    r"\b(?:makanan\w*|minuman\w*|restoran\w*|resto|warung|driver\w*|ojol|menu\w*|porsi|kuah\w*|sambal\w*|basi|es|"
    r"nasi|ayam|mie|bakso\w*|sate|kopi\w*|teh|jus|martabak\w*|geprek|rendang|food|meal|restaurant|drink|dish)\b",
    re.IGNORECASE)
_MARKET_CUE_RX = re.compile(
    r"\b(?:paket\w*|kurir\w*|ekspedisi|resi|barang\w*|produk\w*|seller|penjual\w*|toko|belanja|package|parcel|"
    r"courier|tracking|shipment|shipping)\b", re.IGNORECASE)


def vertical_hint(text: str) -> str | None:
    """FOOD when the text talks about a meal / restaurant / driver, MARKET for a parcel / seller / courier, None when
    it mentions neither (or both)."""
    food, market = bool(_FOOD_CUE_RX.search(text or "")), bool(_MARKET_CUE_RX.search(text or ""))
    if food == market:
        return None
    return "FOOD" if food else "MARKET"
