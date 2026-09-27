"""Intent taxonomy, entity extraction and the deterministic (fallback) classifier."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from enum import StrEnum

from app.rag.text import normalize


class Intent(StrEnum):
    FAQ = "FAQ"
    ORDER_STATUS = "ORDER_STATUS"
    ORDER_NOT_RECEIVED = "ORDER_NOT_RECEIVED"
    WRONG_ITEM = "WRONG_ITEM"
    MISSING_ITEM = "MISSING_ITEM"
    DAMAGED_ITEM = "DAMAGED_ITEM"
    REFUND_REQUEST = "REFUND_REQUEST"
    REFUND_STATUS = "REFUND_STATUS"
    DUPLICATE_PAYMENT = "DUPLICATE_PAYMENT"
    VOUCHER_ISSUE = "VOUCHER_ISSUE"
    CANCEL_ORDER = "CANCEL_ORDER"
    COMPLAINT_ESCALATION = "COMPLAINT_ESCALATION"
    HUMAN_REQUEST = "HUMAN_REQUEST"
    ACCOUNT_SECURITY = "ACCOUNT_SECURITY"
    SAFETY_LEGAL = "SAFETY_LEGAL"
    GREETING = "GREETING"
    THANKS = "THANKS"
    OTHER = "OTHER"


INTENT_DESCRIPTIONS = {
    Intent.FAQ: "General question about policies, fees, how things work (no specific order problem)",
    Intent.ORDER_STATUS: "Where is my order / order status / ETA",
    Intent.ORDER_NOT_RECEIVED: "Order not arrived or marked delivered but not received",
    Intent.WRONG_ITEM: "Received a different item than ordered",
    Intent.MISSING_ITEM: "Some items missing from the order",
    Intent.DAMAGED_ITEM: "Food damaged, spilled or bad quality",
    Intent.REFUND_REQUEST: "Wants a refund without stating what went wrong",
    Intent.REFUND_STATUS: "Asking about the status of an existing refund",
    Intent.DUPLICATE_PAYMENT: "Charged twice / balance deducted twice",
    Intent.VOUCHER_ISSUE: "Voucher / promo code cannot be used",
    Intent.CANCEL_ORDER: "Wants to cancel an order",
    Intent.COMPLAINT_ESCALATION: "Repeated unresolved complaints, frustrated with previous handling",
    Intent.HUMAN_REQUEST: "Explicitly asks for a human agent",
    Intent.ACCOUNT_SECURITY: "Account hacked, unknown login, OTP/password issues",
    Intent.SAFETY_LEGAL: "Safety incident, food poisoning, harassment, legal threats",
    Intent.GREETING: "Greeting only",
    Intent.THANKS: "Thanks / closing",
    Intent.OTHER: "Anything else",
}

ORDER_ID_RX = re.compile(r"\b(?:ORD|ord|Ord)[-\s]?(\d{4,8})\b")
# Keyword is case-insensitive, the code itself must be written in capitals/digits ("voucher HEMAT50").
VOUCHER_RX = re.compile(r"\b(?i:kode|code|voucher|promo)\s*[:\-]?\s*([A-Z0-9]{4,20})\b")
UPPER_CODE_RX = re.compile(r"\b([A-Z][A-Z0-9]{3,19})\b")
PAYMENT_ID_RX = re.compile(r"\bPAY-[A-Z0-9-]{3,20}\b")

_NOT_CODES = {"ORDER", "REFUND", "VOUCHER", "PROMO", "SALDO", "HALO", "TOLONG", "GOPAY", "OVO", "DANA", "COD", "OTP",
              "HELP", "PLEASE", "THANKS"}


@dataclass
class Entities:
    order_id: str | None = None
    voucher_code: str | None = None
    payment_id: str | None = None
    items_expected: list[str] = field(default_factory=list)
    items_received: list[str] = field(default_factory=list)
    items_mentioned: list[str] = field(default_factory=list)


def extract_entities(text: str) -> Entities:
    e = Entities()
    m = ORDER_ID_RX.search(text)
    if m:
        e.order_id = f"ORD-{m.group(1)}"
    m = PAYMENT_ID_RX.search(text)
    if m:
        e.payment_id = m.group(0)
    m = VOUCHER_RX.search(text)
    if m and m.group(1).upper() not in _NOT_CODES:
        e.voucher_code = m.group(1).upper()
    else:
        for c in UPPER_CODE_RX.findall(text):
            if c not in _NOT_CODES and not c.startswith("ORD") and any(ch.isdigit() for ch in c):
                e.voucher_code = c
                break
    low = text.lower()
    # "pesan ayam tapi yang datang nasi" / "ordered chicken but got rice"
    m = re.search(r"(?:pesan|order|ordered|memesan)\s+(.+?)\s+(?:tapi|tetapi|but|namun)\s+(?:yang\s+)?"
                  r"(?:datang|dapat|dikirim|got|received|diterima)\s+(?:malah\s+)?(.+?)(?:[.,!?]|$)", low)
    if m:
        e.items_expected = [m.group(1).strip()]
        e.items_received = [m.group(2).strip()]
    m = re.search(r"(.+?)\s+(?:tidak ada|nggak ada|gak ada|ga ada|hilang|kurang|missing|was missing|tidak dikirim)",
                  low)
    if m:
        cand = re.sub(r"^.*\b(?:pesanan|order|my order)\s+(?:saya\s+)?", "", m.group(1))
        cand = re.sub(r"\b(saya|aku|my|nya|yang)\b", "", cand).strip(" ,.")
        if 0 < len(cand) < 40:
            e.items_mentioned = [cand]
    return e


_RULES: list[tuple[Intent, list[str]]] = [
    (Intent.SAFETY_LEGAL, [r"keracunan", r"food poisoning", r"\bpolisi\b", r"\bpolice\b", r"pengacara", r"lawyer",
                           r"\bsomasi\b", r"\bgugat", r"\bsue\b", r"pelecehan", r"harass", r"kecelakaan",
                           r"accident", r"diancam", r"threat", r"\bylki\b", r"lapor(?:kan)? ke"]),
    (Intent.ACCOUNT_SECURITY, [r"di-?hack", r"hacked", r"diretas", r"akun saya (dibobol|diambil)",
                               r"login (asing|tidak dikenal)", r"unknown login", r"\botp\b",
                               r"password saya (berubah|diganti)", r"account (was )?(taken|compromised)"]),
    (Intent.HUMAN_REQUEST, [r"(bicara|ngomong|chat|hubungkan|sambungkan|connect|talk|speak).{0,25}"
                            r"(orang|manusia|agen|agent|human|cs\b|customer service|petugas|operator)",
                            r"\b(mau|minta|ingin|want|need)\b.{0,15}\b(orang|manusia|human|agen|agent|cs)\b",
                            r"bukan (bot|robot|ai)", r"real person", r"live agent"]),
    (Intent.COMPLAINT_ESCALATION, [r"(sudah|udah|already).{0,20}(kali|times).{0,20}(komplain|complain|lapor)",
                                   r"(komplain|complain|lapor).{0,30}(tidak pernah|nggak pernah|never).{0,20}"
                                   r"(selesai|resolved|beres|ditanggapi)", r"tidak pernah selesai",
                                   r"never (got )?resolved"]),
    (Intent.DUPLICATE_PAYMENT, [r"double_charge", r"(terpotong|dipotong|ditagih|charged).{0,20}(dua|2|two)\s*(kali|x|times)",
                                r"(dua|2) kali (terpotong|dipotong|bayar|ditagih)", r"charged twice"]),
    (Intent.REFUND_STATUS, [r"(status|kapan|when|sudah).{0,25}refund.{0,25}(masuk|cair|diproses|arrive|status)",
                            r"refund (saya )?(belum|blm) (masuk|diterima|cair)", r"where is my refund"]),
    (Intent.WRONG_ITEM, [r"wrong_item", r"(pesan|order).{0,40}(tapi|but).{0,30}(datang|dapat|got|received|dikirim)",
                         r"salah (kirim|pesanan|menu|makanan)", r"bukan pesanan saya", r"wrong (order|food)"]),
    (Intent.MISSING_ITEM, [r"missing_item", r"(tidak ada|nggak ada|gak ada|hilang|kurang|missing)\b.{0,20}"
                           r"(item|minuman|minum|lauk|nasi|menu|pesanan)",
                           r"(item|minuman|lauk|menu).{0,25}(tidak ada|nggak ada|gak ada|hilang|kurang|missing)",
                           r"(pesanan|order).{0,40}\b(kurang|hilang|missing)\b"]),
    (Intent.DAMAGED_ITEM, [r"damaged", r"(tumpah|rusak|basi|dingin|hancur|spilled|cold|stale)"]),
    (Intent.CANCEL_ORDER, [r"\bcancel\b", r"(mau|ingin|tolong|bisa|want to|how to)\b.{0,15}\bcancel",
                           r"batalkan", r"membatalkan"]),
    (Intent.ORDER_NOT_RECEIVED, [r"not_received", r"(selesai|completed|delivered|terkirim).{0,40}"
                                 r"(belum|tidak|nggak|gak|not).{0,15}(terima|nerima|sampai|datang|received|arrived)"]),
    (Intent.VOUCHER_ISSUE, [r"\bvoucher\b.{0,40}(tidak|gak|nggak|ga|can'?t|cannot|not|gagal|failed|kenapa|why)",
                            r"(tidak|gak|nggak|can'?t|cannot|gagal).{0,30}\bvoucher\b", r"kode promo",
                            r"\bpromo\b.{0,30}(tidak|gagal|can'?t)"]),
    (Intent.ORDER_STATUS, [r"(pesanan|order|makanan|food).{0,25}(di ?mana|dimana|where)",
                           r"(di ?mana|dimana|where).{0,25}(pesanan|order|makanan|food)", r"\bstatus\b.{0,20}(pesanan|order)",
                           r"(kapan|when).{0,25}(sampai|datang|arrive)", r"\beta\b", r"lama (sekali|banget)"]),
    (Intent.REFUND_REQUEST, [r"\brefund\b", r"(minta|mau|want).{0,15}(uang|dana|money).{0,10}(kembali|back)"]),
    (Intent.THANKS, [r"^(terima ?kasih|makasih|thanks?|thank you|ok(e|ay)? (makasih|thanks))[\s!.]*$"]),
    (Intent.GREETING, [r"^(hai|halo|hallo|hi|hello|hey|selamat (pagi|siang|sore|malam)|pagi|permisi)[\s!.,]*$"]),
]
_COMPILED = [(intent, [re.compile(p, re.I) for p in pats]) for intent, pats in _RULES]

_NOT_RECEIVED_RX = re.compile(r"not_received|(belum|tidak|nggak|gak|never).{0,10}(sampai|datang|terima|nerima|arrive)",
                              re.I)
_REFUND_RX = re.compile(r"\brefund\b|uang (saya )?kembali|money back", re.I)
_QUESTION_RX = re.compile(r"(berapa lama|bagaimana|gimana|apa(kah)?|kapan|how|what|when|can i|bisakah|boleh)", re.I)


def classify(text: str) -> tuple[Intent, list[Intent], float]:
    """Deterministic classifier used when the LLM is unavailable. Returns (intent, secondary, confidence)."""
    norm = normalize(text)
    hits: list[Intent] = []
    for intent, pats in _COMPILED:
        if any(p.search(norm) or p.search(text) for p in pats):
            hits.append(intent)
    secondary: list[Intent] = []
    if _NOT_RECEIVED_RX.search(norm) and Intent.ORDER_NOT_RECEIVED not in hits:
        # "belum datang / never arrived" outranks a plain status or refund request; the not-received
        # workflow still answers with the live status while the order is on its way.
        weak_primary = not hits or hits[0] in (Intent.ORDER_STATUS, Intent.REFUND_REQUEST)
        hits.insert(0 if weak_primary else len(hits), Intent.ORDER_NOT_RECEIVED)
    if _REFUND_RX.search(norm) and hits and hits[0] not in (Intent.REFUND_REQUEST, Intent.REFUND_STATUS):
        secondary.append(Intent.REFUND_REQUEST)
    if not hits:
        return (Intent.FAQ if _QUESTION_RX.search(text) else Intent.OTHER), secondary, 0.4
    primary = hits[0]
    # A policy *question* about refunds/cancellation ("berapa lama proses refund?") is FAQ, not an action.
    if primary in (Intent.REFUND_REQUEST, Intent.CANCEL_ORDER) and _QUESTION_RX.search(text) and \
            not re.search(r"\b(saya|my|aku|order saya|pesanan saya)\b", text, re.I) and not ORDER_ID_RX.search(text):
        return Intent.FAQ, secondary, 0.6
    return primary, [h for h in hits[1:3] if h != primary] + [s for s in secondary if s not in hits], 0.7


_YES = re.compile(r"^\s*(ya|iya|yes|y|ok(e|ay)?|betul|benar|lanjut|lanjutkan|setuju|confirm|boleh|sure|yup|"
                  r"ya,? batalkan|ya batal(kan)?( saja)?|yes,? cancel)\b", re.I)
_NO = re.compile(r"^\s*(tidak|nggak|gak|ga|no|nope|jangan|tidak jadi|gak jadi|nggak jadi|batal ah|cancel that)\b",
                 re.I)


def detect_confirmation(text: str) -> str | None:
    if _NO.search(text):
        return "no"
    if _YES.search(text):
        return "yes"
    return None


_ID_WORDS = {"saya", "yang", "tidak", "sudah", "belum", "pesanan", "dan", "tapi", "mau", "bisa", "kenapa", "apa",
             "dengan", "untuk", "makanan", "terima", "kasih", "tolong", "gimana", "bagaimana", "kok", "nggak",
             "gak", "sampai", "datang", "dimana", "di", "ini", "itu", "aku", "kak", "min", "halo", "berapa",
             "lama", "proses", "bisa", "dipakai", "pesan", "ada", "dua", "kali", "terpotong", "mana", "kapan",
             "batal", "orang", "bicara", "menerima", "selesai", "tiga", "komplain", "pernah", "saldo", "masuk"}
_EN_WORDS = {"the", "my", "is", "was", "not", "and", "but", "want", "can", "why", "what", "food", "please",
             "where", "i", "have", "been", "received", "hello", "thanks", "with", "it", "how", "long", "does",
             "take", "charged", "twice", "cancel", "never", "arrived", "speak", "person", "wrong", "got"}


def detect_language(text: str, default: str = "id") -> str:
    words = re.findall(r"[a-z]+", text.lower())
    id_score = sum(w in _ID_WORDS for w in words)
    en_score = sum(w in _EN_WORDS for w in words)
    if en_score > id_score:
        return "en"
    if id_score > en_score:
        return "id"
    return default
