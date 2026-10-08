"""Intent taxonomy, entity extraction and the deterministic (fallback) classifier.

The classifier is what runs without Gemini, and its safety rules (security, legal, human request) also guard
Gemini's routing, so it is deliberately conservative: narrow patterns for the forced escalations, broad
marketplace + food vocabulary for the order problems, and a policy-question rule so "how long does a refund
take?" is answered from the knowledge base instead of starting a refund.
"""

from __future__ import annotations

import re
import unicodedata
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
    NOT_AS_DESCRIBED = "NOT_AS_DESCRIBED"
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


ITEM_ISSUE_INTENTS = (Intent.WRONG_ITEM, Intent.MISSING_ITEM, Intent.DAMAGED_ITEM, Intent.NOT_AS_DESCRIBED)
CLAIM_INTENTS = (*ITEM_ISSUE_INTENTS, Intent.ORDER_NOT_RECEIVED)
# Refund reason codes of the policy engine for each claim intent (and back).
REASON_BY_INTENT = {Intent.WRONG_ITEM: "WRONG_ITEM", Intent.MISSING_ITEM: "MISSING_ITEM",
                    Intent.DAMAGED_ITEM: "DAMAGED_ITEM", Intent.NOT_AS_DESCRIBED: "NOT_AS_DESCRIBED",
                    Intent.ORDER_NOT_RECEIVED: "NOT_RECEIVED"}
INTENT_BY_REASON = {v: k for k, v in REASON_BY_INTENT.items()} | {"QUALITY_ISSUE": Intent.NOT_AS_DESCRIBED}

INTENT_DESCRIPTIONS = {
    Intent.FAQ: "General question about policies, fees, warranty, how things work (no specific order problem)",
    Intent.ORDER_STATUS: "Where is my order / package or food: status, tracking number (resi), courier or driver, ETA",
    Intent.ORDER_NOT_RECEIVED: "Package/food not arrived, late, or marked delivered but not received",
    Intent.WRONG_ITEM: "Received a different item, variant, size, colour or menu than ordered",
    Intent.MISSING_ITEM: "Some items or quantities missing from the package / food order",
    Intent.DAMAGED_ITEM: "Item arrived broken, cracked, dented, leaking, defective, or food spilled",
    Intent.NOT_AS_DESCRIBED: "Not as described / fake / not original / poor quality; food stale, cold or undercooked",
    Intent.REFUND_REQUEST: "Wants a refund, return or to file a complaint without saying what went wrong",
    Intent.REFUND_STATUS: "Asking about the status of an existing refund",
    Intent.DUPLICATE_PAYMENT: "Charged twice / balance deducted twice",
    Intent.VOUCHER_ISSUE: "Voucher / promo code cannot be used",
    Intent.CANCEL_ORDER: "Wants to cancel an order",
    Intent.COMPLAINT_ESCALATION: "Repeated unresolved complaints, frustrated with previous handling",
    Intent.HUMAN_REQUEST: "Explicitly asks for a human agent / admin / CS / operator / live chat",
    Intent.ACCOUNT_SECURITY: "Account hacked, unknown login, someone asked for or stole the OTP/password",
    Intent.SAFETY_LEGAL: "Safety incident (poisoning, injury, product exploded/burned), police, lawyer, legal threats",
    Intent.GREETING: "Greeting only",
    Intent.THANKS: "Thanks / closing / acknowledgement",
    Intent.OTHER: "Anything else",
}

ORDER_ID_RX = re.compile(r"\b(?:ORD|ord|Ord)[-\s]?(\d{4,8})\b")
# Keyword is case-insensitive, the code itself must be written in capitals/digits ("voucher HEMAT50").
VOUCHER_RX = re.compile(r"\b(?i:kode|code|voucher|promo|kupon|coupon)\s*[:\-]?\s*([A-Z0-9]{4,20})\b")
UPPER_CODE_RX = re.compile(r"\b([A-Z][A-Z0-9]{3,19})\b")
PAYMENT_ID_RX = re.compile(r"\bPAY-[A-Z0-9-]{3,20}\b")

_NOT_CODES = {"ORDER", "REFUND", "VOUCHER", "PROMO", "SALDO", "HALO", "TOLONG", "GOPAY", "OVO", "DANA", "COD", "OTP",
              "HELP", "PLEASE", "THANKS", "RESI", "ADMIN", "CEPAT", "TOLONGIN", "MOHON"}

_NUMBERS = {"satu": 1, "sebuah": 1, "sebiji": 1, "dua": 2, "tiga": 3, "empat": 4, "lima": 5, "enam": 6, "tujuh": 7,
            "delapan": 8, "sembilan": 9, "sepuluh": 10, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
            "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10}
_N = r"(\d{1,2}|" + "|".join(_NUMBERS) + r")"
_UNITS = r"(?:buah|pcs|pc|biji|unit|porsi|pasang|botol|bungkus|lembar|item|barang|pieces?|units?|bottles?|pairs?)"
_QTY_PATTERNS = [
    # "satu dari dua mouse", "1 of the 2", "one of my two"
    (re.compile(rf"\b{_N}\s+(?:dari|of(?:\s+the|\s+my)?)\s+{_N}\b"), lambda a, b: a if a < b else None),
    # "cuma datang 1 dari 2" (one arrived, one missing)
    (re.compile(rf"\b(?:cuma|hanya|only|just)\s+(?:datang|dapat|sampai|diterima|terima|received|got|came|arrived)"
                rf"\s+{_N}\s+(?:dari|of|out of)\s+{_N}\b"), lambda a, b: b - a if b > a else None),
    # "kurang satu", "kurang 2 pcs"
    (re.compile(rf"\bkurang\s+{_N}\b"), lambda a, b=None: a),
    # "missing 2", "2 are missing"
    (re.compile(rf"\bmissing\s+{_N}\b"), lambda a, b=None: a),
    (re.compile(rf"\b{_N}\s+(?:{_UNITS}\s+)?(?:are|is|were|was)\s+missing\b"), lambda a, b=None: a),
    # "2 pcs hilang", "1 botol pecah", "dua pasang tidak ada"
    (re.compile(rf"\b{_N}\s+{_UNITS}\b"), lambda a, b=None: a),
]


@dataclass
class Entities:
    order_id: str | None = None
    voucher_code: str | None = None
    payment_id: str | None = None
    items_expected: list[str] = field(default_factory=list)
    items_received: list[str] = field(default_factory=list)
    items_mentioned: list[str] = field(default_factory=list)
    quantity: int | None = None  # claimed quantity named in the message ("satu dari dua mouse" → 1)


def _num(tok: str) -> int:
    return int(tok) if tok.isdigit() else _NUMBERS.get(tok, 0)


def extract_quantity(text: str) -> int | None:
    low = _fold(text)
    for rx, fn in _QTY_PATTERNS:
        m = rx.search(low)
        if not m:
            continue
        nums = [_num(g) for g in m.groups() if g]
        qty = fn(*nums) if nums else None
        if qty is not None and 1 <= qty <= 99:
            return qty
    return None


def _fold(text: str) -> str:
    return unicodedata.normalize("NFKC", text or "").lower().replace("’", "'")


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
            if c not in _NOT_CODES and not c.startswith(("ORD", "PAY")) and any(ch.isdigit() for ch in c):
                e.voucher_code = c
                break
    low = _fold(text)
    # "pesan ayam tapi yang datang nasi" / "ordered chicken but got rice"
    m = re.search(r"(?:pesan|order|ordered|memesan|beli)\s+(.+?)\s+(?:tapi|tetapi|but|namun)\s+(?:yang\s+)?"
                  r"(?:datang|dapat|dikirim|got|received|diterima|sampai)\s+(?:malah\s+|justru\s+)?(.+?)(?:[.,!?]|$)",
                  low)
    if not m:  # "ayam popnya salah, yang datang ayam goreng"
        m = re.search(r"(?:^|[.,!?]\s*|\b(?:pesanan|order)\s+(?:saya\s+)?(?:ord-?\d+\s+)?)([a-z][a-z ]{1,40}?)(?:nya)?"
                      r"\s+salah\b[,.]?\s*(?:yang\s+)?(?:datang|dikirim|diantar|sampai|dapat)\s+(?:malah\s+|justru\s+)?"
                      r"(.+?)(?:[.,!?]|$)", low)
    if m:
        e.items_expected = [m.group(1).strip()[:60]]
        e.items_received = [m.group(2).strip()[:60]]
    else:  # "I got a red cap instead of a navy one" / "dapat topi merah bukan topi navy"
        m = re.search(r"(?:got|received|dapat|datang|dikirim)\s+(?:a\s+|an\s+|the\s+)?(.+?)\s+(?:instead of|bukan)\s+"
                      r"(?:a\s+|an\s+|the\s+)?(.+?)(?:[.,!?]|$)", low)
        if m:
            e.items_received = [m.group(1).strip()[:60]]
            e.items_expected = [m.group(2).strip()[:60]]
    m = re.search(r"(.+?)\s+(?:tidak ada|nggak ada|gak ada|ga ada|tdk ada|hilang|kurang|missing|was missing|is missing|"
                  r"tidak dikirim|rusak|pecah|retak|penyok|bocor|mati|cacat|broken|damaged|is damaged|basi|tumpah)\b",
                  low)
    if m:
        # "es jeruk di pesanan ORD-51001 tidak ada": the thing before "di pesanan" is the missing item
        where = re.match(r"^\W*(.+?)\s+di\s+(?:dalam\s+)?(?:pesanan|paket|order|kotak|box|kiriman)\b", m.group(1))
        cand = where.group(1) if where else re.sub(
            r"^.*\b(?:pesanan|order|my order|paket)\s+(?:saya\s+)?(?:ord-?\d+\s*)?[:,]?\s*", "", m.group(1))
        cand = re.sub(r"\b(saya|aku|my|nya|yang|the|di|dalam|ada|satu|dua|tiga|dari|of|one|two|\d+)\b", " ", cand)
        cand = re.sub(r"\s+", " ", cand).strip(" ,.:")
        if 0 < len(cand) < 40:
            e.items_mentioned = [cand]
    e.quantity = extract_quantity(text)
    return e


# ------------------------------------------------------------------------------------------------
# Rules (first hit wins, in this order). Patterns run on the lower-cased text and on the phrase-normalised text.
# ------------------------------------------------------------------------------------------------
_THINGS = (r"item|barang|produk|isi|minuman|minum|lauk|nasi|menu|sepatu|baju|kaos|kaus|celana|topi|tas|botol|piring|"
           r"gelas|mouse|kabel|charger|casing|case|buku|mainan|sambal|saus|kerupuk|porsi|pcs|biji|buah|unit")
_ITEM_WORDS = rf"(?:{_THINGS}|pesanan|paket|makanan)"  # "… tidak ada di paket" = an item missing from the package
_ITEM_SUBJECT = rf"(?:{_THINGS})"  # "<item> tidak ada" (a missing *package* is the not-received flow instead)
_NOT_SHORT = r"(?!\s+(?:matang|enak|sopan|jelas|puas|ramah|cepat|bagus|segar|panas|dingin|ajar))"
# The driver / courier cannot be reached ("driver tidak bisa dihubungi", "the driver can't be reached", "susah
# menghubungi kurir"): the order's status when it is about the customer's own order, otherwise a policy question.
_UNREACHABLE = (
    r"(?:kurir|driver|ojol|courier|rider)\w*\b.{0,40}\b(?:can'?t|cannot|can not|couldn'?t)\s+be\s+(?:reached|contacted|"
    r"called)|(?:kurir|driver|ojol|courier|rider)\w*\b.{0,30}\b(?:isn'?t|is not|not|won'?t|doesn'?t|does not)\s+"
    r"(?:answering|responding|picking up|reachable)|\bunreachable\b|(?:can'?t|cannot|couldn'?t|unable to)\s+"
    r"(?:reach|contact|call)\s+(?:the\s+|my\s+)?(?:driver|courier|rider)|(?:tidak|gak|nggak|ga|belum|susah|sulit)\s+"
    r"(?:bisa\s+)?(?:menghubungi|hubungi|nelpon|menelepon|kontak)\s+(?:ke\s+)?(?:driver|kurir|ojol)")
_UNREACHABLE_RX = re.compile(_UNREACHABLE + r"|(?:kurir|driver|ojol|courier)\w*\b.{0,40}\b(?:gak|tidak|nggak|ga|"
                             r"belum|not)\s+(?:bisa\s+)?(?:balas|bales|respon|merespon|angkat|ngangkat|jawab|dihubungi|"
                             r"reply|respond|answer)", re.IGNORECASE)
_RULES: list[tuple[Intent, list[str]]] = [
    (Intent.SAFETY_LEGAL, [
        r"keracunan", r"food poisoning", r"\bpoisoned\b", r"\bpolisi\b", r"\bpolice\b", r"pengacara", r"\blawyer",
        r"\bsomasi\b", r"\bgugat", r"\bsue\b", r"\bsuing\b", r"pelecehan", r"\bharass", r"diancam", r"\bthreaten",
        r"\bylki\b", r"\bbpkn\b", r"lapor(?:kan)?\s+ke\s+(?:polisi|ylki|bpkn|pengacara|media|pihak berwajib)",
        r"\bmeledak", r"\bexplod", r"terbakar", r"kebakaran", r"caught fire", r"korslet", r"kesetrum",
        r"electric shock", r"\b(?:tangan|kaki|anak|badan|kulit|mulut|tubuh|saya)\s+(?:saya\s+)?(?:luka|terluka)",
        r"\bterluka\b", r"\binjur", r"masuk rumah sakit", r"\bdirawat\b", r"\bhospitali[sz]ed\b",
        r"alergi (?:parah|kambuh|berat)", r"sesak napas", r"\bkekerasan\b", r"\bassault"]),
    (Intent.ACCOUNT_SECURITY, [
        r"di-?hack", r"\bhacked\b", r"\bkena hack", r"diretas", r"dibobol", r"diambil alih",
        r"akun\b.{0,25}\b(?:dicuri|dibajak)", r"login (?:asing|tidak dikenal|mencurigakan|aneh)",
        r"perangkat (?:asing|tidak dikenal|lain yang tidak)", r"unknown (?:login|device)",
        r"account (?:was |has been |got )?(?:taken over|compromised|stolen|hacked)",
        r"(?:password|kata sandi|sandi)\b.{0,20}\b(?:berubah|diganti|diubah) sendiri",
        r"ada yang (?:masuk|login) (?:ke )?akun",
        (r"(?:minta|meminta|diminta|bagikan|membagikan|berikan|kasih|kirim(?:kan)?|share|give|gave|asked (?:me )?for)"
        r"\b.{0,30}\b(?:kode )?otp"), r"\botp\b.{0,30}\b(?:diminta|dicuri|dibagikan|ke orang lain|penipu|scam)",
        r"(?:penipu|tertipu|scam|phishing)\w*\b.{0,40}\b(?:akun|otp|password|kata sandi|pin|login|account)",
        r"(?:akun|otp|password|kata sandi|pin|account)\b.{0,40}\b(?:penipu|tertipu|scam|phishing)",
        r"mengaku (?:dari |sebagai )?(?:cs|admin|petugas)\b.{0,40}\b(?:otp|password|kata sandi|pin|kode)"]),
    (Intent.HUMAN_REQUEST, [
        (r"\b(?:bicara|berbicara|ngomong|ngobrol|hubungkan|hubungin|sambungkan|sambungin|alihkan|alihin|"
         r"oper(?:kan|in)?|connect|talk|speak|transfer(?:kan|in)?)\b.{0,25}"
         r"\b(?:orang|manusia|agen|agent|human|cs|customer service|petugas|operator|admin|live)\b"),
        r"\bchat\b.{0,25}\b(?:agen|agent|cs|customer service|operator|admin|manusia|human|petugas)\b",
        (r"\b(?:mau|minta|ingin|pengen|want|need|panggil|panggilkan|hubungi|kontak|contact|reach)\b.{0,15}"
        r"\b(?:orang|manusia|human|agen|agent|cs|admin|operator|petugas|customer service)\b"),
        r"bukan (?:bot|robot|ai|mesin)", r"real (?:person|human)", r"live (?:agent|chat|person)", r"agent please",
        r"^\W*(?:cs|admin|agen|agent|operator|manusia|human|customer service)\W*(?:dong|please|pls|aja|saja)?\W*$"]),
    (Intent.COMPLAINT_ESCALATION, [
        r"(?:sudah|udah|already)\b.{0,20}\b(?:kali|times)\b.{0,20}\b(?:komplain|complain|lapor)",
        (r"(?:komplain|complain|lapor)\w*\b.{0,30}\b(?:tidak pernah|nggak pernah|gak pernah|ga pernah|never)\b.{0,20}"
        r"(?:selesai|resolved|beres|ditanggapi|direspon)"),
        r"tidak pernah selesai", r"never (?:got )?resolved", r"berkali-kali (?:komplain|lapor)",
        r"(?:komplain|lapor) (?:terus|berulang)"]),
    (Intent.DUPLICATE_PAYMENT, [
        r"double_charge",
        r"(?:terpotong|dipotong|ditagih|kepotong|charged|debited|deducted)\b.{0,20}\b(?:dua|2|two)\s*(?:kali|x|times)",
        r"(?:dua|2) ?(?:kali|x) (?:terpotong|dipotong|bayar|ditagih|kepotong)",
        r"(?:bayar|tagih|tagihan|pembayaran|potongan|charge|payment)\w*\b.{0,15}\b(?:double|dobel|ganda|dua kali|2x)",
        r"(?:charged|billed) (?:me )?(?:twice|double)", r"double (?:charged|charge|payment|billed)",
        # money taken although the payment failed (a temporary hold or a capture: the same check)
        (r"(?:gagal|failed|error)\b.{0,40}\b(?:saldo|dana|uang|balance|money)\w*\b.{0,20}\b(?:ke|ter|di)potong|"
         r"(?:saldo|dana|uang)\w*\b.{0,15}\b(?:ke|ter|di)potong\w*\b.{0,40}\b(?:gagal|failed|error)"),
        r"(?:deducted|charged|debited)\b.{0,40}\b(?:failed|unsuccessful|didn't go through|did not go through)"]),
    (Intent.REFUND_STATUS, [
        (r"(?:status|kapan|when|sudah|udah|belum|blm|has|have|did|is)\b.{0,30}\brefund\w*\b.{0,50}"
        r"\b(?:masuk|cair|diproses|sampai|arrive|status|gone through|processed|kembali|balik|done|completed)"),
        r"\brefund\w*\b.{0,40}\b(?:sudah|udah|belum|blm)\b.{0,15}\b(?:diproses|masuk|cair|sampai|kembali|diterima)",
        r"\brefund\w*\b.{0,25}\bkapan\b", r"status (?:refund|pengembalian dana)", r"where(?:'s| is) my refund",
        r"(?:uang|dana)\b.{0,10}\b(?:saya )?(?:kapan|belum|blm)\b.{0,10}\b(?:kembali|masuk|balik|cair)"]),
    (Intent.CANCEL_ORDER, [
        r"\bcancel", r"\bbatal(?:kan|in)?\b", r"membatalkan", r"pembatalan pesanan saya", r"gak jadi (?:beli|pesan)",
        r"tidak jadi (?:beli|pesan)"]),
    (Intent.VOUCHER_ISSUE, [
        (r"\b(?:voucher|vocer|voucer|kupon|coupon|promo|diskon|discount)\w*\b.{0,40}\b(?:tidak|tdk|gak|nggak|ga|gk|"
        r"can'?t|cannot|not|gagal|failed|kenapa|why|error|doesn'?t|isn'?t|won'?t|invalid|ditolak|rejected)"),
        r"\b(?:tidak|gak|nggak|ga|can'?t|cannot|gagal|why|kenapa)\b.{0,30}\b(?:voucher|vocer|kupon|coupon|promo)",
        r"kode promo", r"(?:pakai|pake|pasang|gunakan|use|apply|redeem)\w*\b.{0,20}\b(?:voucher|promo|kupon|coupon)",
        # "voucher ongkir saya hilang", "my coupon disappeared"
        (r"\b(?:voucher|vocer|voucer|kupon|coupon|promo)\w*\b.{0,30}\b(?:hilang|lenyap|hangus|kedaluwarsa|kadaluarsa|"
         r"expired|disappeared|gone|missing|(?:tidak|tdk|gak|nggak|ga|gk) (?:muncul|keluar|kepake|kepakai))\b")]),
    (Intent.WRONG_ITEM, [
        r"wrong_item", (r"\bsalah (?:kirim|warna|ukuran|size|varian|variasi|model|tipe|barang|produk|menu|pesanan|item|"
        r"rasa|merk)"), (r"\b(?:warna|ukuran|size|varian|variasi|model|tipe|menu)(?:nya)?\b.{0,30}"
        r"\b(?:salah|keliru|beda|berbeda|bukan yang|tidak sama|gak sama)"),
        (r"(?:pesan|order|ordered|beli)\b.{0,40}\b(?:tapi|but|malah|tetapi)\b.{0,30}"
        r"\b(?:datang|dapat|dikirim|got|received|yang datang|sent|sampai)"),
        r"beda (?:dengan|sama|dari) (?:yang )?(?:(?:saya|aku|gue|gw|sy) )?(?:di)?(?:pesan|order|beli|pilih)",
        # "ayam popnya salah, yang datang ayam goreng", "datang malah …", "got X instead of Y"
        r"\bsalah\b[,.]?\s*(?:yang\s+)?(?:datang|dikirim|diantar|dapat|sampai)\b",
        r"\b(?:datang|dikirim|diantar|dapat)(?:nya)?\s+(?:malah|justru)\b", r"\binstead of\b",
        r"\b(?:dapat|datang|dikirim|diterima)\w*\b.{1,40}\bbukan\s+(?!saya\b|aku\b)\w+",
        r"bukan (?:pesanan|barang|menu) saya",
        r"\bbeda\s+(?:warna|ukuran|size|model|tipe|varian|variasi|merk|merek|rasa|menu)\b",
        r"\bwrong (?:item|order|size|colou?r|product|variant|one|food|menu|model)",
        r"\b(?:got|received|sent)\b.{0,25}\b(?:wrong|different)\b", r"not what i ordered",
        r"\b(?:pesanan|barang|produk|item|paket)(?:nya)?(?: saya)? (?:salah|keliru)\b",
        r"\b(?:item|barang|produk|menu)\s+yang\s+(?:salah|keliru|beda)\b",
        r"\b(?:wrong|salah)\s+(?:or|atau)\s+(?:missing|kurang)\b"]),
    (Intent.MISSING_ITEM, [
        r"missing_item", r"(?:tidak ada|nggak ada|gak ada|ga ada|tdk ada|hilang|missing|kurang" + _NOT_SHORT
        + r")\b.{0,25}" + _ITEM_WORDS,
        _ITEM_SUBJECT + r"\w*\b.{0,30}(?:tidak ada|nggak ada|gak ada|ga ada|tdk ada|hilang|missing|tidak dikirim|"
        r"gak dikirim|belum dikirim)",
        (r"^(?!\W*(?:paket|pesanan|akun|saldo|uang|dana|refund|voucher|promo|kode|order)\b)(?:[a-z]+\s+){1,4}"
        r"(?:saya|ku|aku)\s+(?:tidak ada|nggak ada|gak ada|ga ada|hilang)\b"),
        # "es jeruknya tidak ada", "sambalnya ketinggalan": a specific thing (…-nya) is missing
        (r"^\W*(?!(?:paket|pesanan|akun|saldo|uang|dana|refund|voucher|promo|kode|order|resi|kurir|driver|"
         r"makanan)\w*\b)(?:[a-z]+\s+){0,3}[a-z]+nya\s+(?:tidak ada|nggak ada|gak ada|ga ada|tdk ada|hilang|"
         r"ketinggalan|lupa dikirim|tidak dikirim|gak dikirim|ga dikirim)\b"),
        r"\bketinggalan\b",
        # "es jeruk di pesanan ORD-51001 tidak ada", "sendoknya di dalam paket hilang"
        (r"^\W*(?!(?:paket|pesanan|akun|saldo|uang|dana|refund|voucher|promo|kode|order|resi|kurir|driver|"
         r"makanan)\w*\b)(?:[a-z]+\s+){1,4}di\s+(?:dalam\s+)?(?:pesanan|paket|kotak|box|kiriman|order)\b.{0,30}?"
         r"\b(?:tidak ada|nggak ada|gak ada|ga ada|tdk ada|hilang|ketinggalan|tidak dikirim|gak dikirim)\b"),
        r"\bkurang\s+(?:\d+|satu|dua|tiga|lengkap|item|barang|porsi|pcs|biji)",
        _ITEM_SUBJECT + r"(?:nya)?\s+kurang\b" + _NOT_SHORT,
        r"(?:isi|paket|pesanan)\w*\b.{0,15}\b(?:tidak|kurang|gak|nggak|ga) lengkap", r"tidak lengkap",
        r"(?:cuma|hanya|only|just) (?:datang|dapat|sampai|received|got|came) \d", r"\bis missing\b",
        r"\bare missing\b", r"was missing", r"\bkurang (?:satu|dua|1|2)\b",
        r"\b(?:isi(?:nya)?|kotak(?:nya)?|dus(?:nya)?|box)\s+(?:cuma\s+)?kosong\b",
        r"\bempty (?:box|package|parcel)\b"]),
    (Intent.NOT_AS_DESCRIBED, [
        r"not_as_described", r"tidak sesuai (?:deskripsi|foto|gambar|iklan|spesifikasi|keterangan|spek)",
        # used / opened goods sold as new
        r"\b(?:barang|produk|item)\w*\s+(?:\w+\s+)?bekas\b", r"\bbekas pakai\b",
        r"\b(?:used|second-?hand|refurbished)\s+(?:item|product|one|phone|unit)\b",
        r"\bit(?:'s| is| was) (?:used|second-?hand|refurbished)\b",
        r"\bsegel(?:nya)?\s+(?:sudah\s+|udah\s+)?(?:terbuka|rusak|sobek|kebuka|dibuka|hilang)\b",
        r"\bseal(?:ed)?\s+(?:was\s+|is\s+)?(?:broken|open|opened)\b",
        r"beda (?:dengan|sama|dari) (?:di )?(?:foto|gambar|deskripsi|iklan)",
        r"\b(?:palsu|kw|imitasi|tiruan|replika)\b",
        r"\b(?:tidak|bukan|gak|nggak|ga|kurang)\s+(?:original|ori|asli|orisinil)\b",
        r"\bnot (?:original|authentic|genuine)",
        r"\b(?:fake|counterfeit|knock-?off)\b", r"not as (?:described|pictured|advertised|shown)",
        r"kualitas(?:nya)?\b.{0,15}\b(?:jelek|buruk|rendah|beda|kurang|parah)", r"(?:poor|bad|low|terrible) quality",
        r"\b(?:basi|kurang matang|mentah|hambar|gosong|keasinan|kemanisan|asam|berjamur|berulat)\b",
        r"rasa(?:nya)?\s+(?:aneh|beda|tidak enak|gak enak|asam|basi)",
        r"\b(?:stale|undercooked|raw|spoiled|rotten|moldy)\b",
        r"(?:makanan|ayam|nasi|sup|soup|food|minuman|kopi|bakso|mie)(?:nya)?\b.{0,20}\b(?:dingin|cold|soggy|lembek)\b",
        r"\barrived cold\b", r"tastes? (?:bad|weird|off|strange)"]),
    (Intent.DAMAGED_ITEM, [
        r"\bdamaged\b",
        (r"\b(?:rusak|pecah|retak|penyok|peyok|sobek|robek|bocor|cacat|patah|tumpah|hancur|lecet|"
         r"gores|tergores|remuk|penyet)\b"),
        (r"\b(?:mati|tidak berfungsi|tidak bisa nyala|gak nyala|ga nyala|nggak nyala|"
         r"tidak menyala|tidak bisa dipakai|ga bisa dipake|gak bisa dipake)\b"),
        r"\b(?:broken|broke|cracked|dented|leaking|leaked|defective|spilled|spilt|smashed|torn|shattered)\b",
        r"\b(?:basah|kehujanan|wet|soaked)\b",
        r"(?:doesn't|does not|won't|didn't) (?:work|turn on|charge)", r"not working", r"stopped working",
        # a product that does not work: "mousenya ga bisa diklik", "charger tidak bisa ngecas"
        (r"\b(?:tidak|nggak|gak|ga|gk|tdk|enggak)\s+(?:bisa|mau)\s+(?:di)?(?:klik|nyala|menyala|dinyalakan|dicas|"
         r"dicharge|ngecas|ngecharge|charge|connect|konek|terkoneksi|terhubung|berfungsi|bunyi|berbunyi|dipakai|"
         r"dipake)\b"),
        r"\b(?:won't|doesn't|does not|can't|cannot)\s+(?:click|turn on|charge|connect|pair|power on)\b"]),
    (Intent.ORDER_NOT_RECEIVED, [
        r"\bnothing (?:came|arrived|was delivered|showed up)\b",
        (r"^\W*(?:pesanan|paket|makanan|kiriman|order)\w*\s+(?:saya\s+|ku\s+)?"
         r"(?:tidak ada|nggak ada|gak ada|ga ada|tdk ada)\b"),
        # the whole package lost or delivered somewhere else
        (r"\b(?:paket|pesanan|kiriman|parcel|package|order)\w*\s+(?:(?:saya|aku|ku|my)\s+)?(?:hilang|raib|lost|"
         r"went missing|got lost)\b"),
        r"\b(?:dikirim|diantar|terkirim|delivered|sent)\s+ke\s+(?:alamat|rumah|orang)\s+(?:lain|orang)\b",
        r"\bdelivered to (?:the )?wrong (?:address|house|person)\b",
        (r"\b(?:marked|shows?|showing|says?|status(?: is)?)\s+(?:as\s+|it\s+(?:was|is)\s+)?delivered\b.{0,60}"
         r"\b(?:but|yet|however|though)\b"),
        r"not_received", (r"(?:selesai|completed|delivered|terkirim|tiba|sampai|arrived)\b.{0,40}"
        r"\b(?:belum|tidak|nggak|gak|ga|not|never)\b.{0,15}\b(?:terima|menerima|diterima|nerima|sampai|datang|dateng|"
        r"received|arrived|ada)"),
        (r"(?:belum|tidak|nggak|gak|ga|blm|never)\s+(?:juga\s+|pernah\s+|kunjung\s+)?(?:sampai|datang|dateng|tiba|"
        r"diterima|nyampe|sampe)"),
        r"(?:belum|tidak|nggak|gak|ga|blm)\s+(?:juga\s+)?(?:saya|aku|kami|sy)\s+(?:terima|dapat|dapatkan|ambil)",
        (r"(?:hasn't|has not|haven't|have not|didn't|did not|never)\s+(?:yet\s+)?(?:arrived|come|came|received|got|"
        r"arrive|receive|get|showed up|been delivered)"), r"still (?:not|hasn't) (?:here|arrived|delivered)",
        r"\bnever came\b", r"\b(?:telat|terlambat|kelamaan|kelewat)\b", r"lewat (?:dari )?(?:estimasi|eta|perkiraan)",
        r"melebihi (?:estimasi|eta)", r"\b(?:is|are|was|running) (?:\w+ )?late\b",
        r"\blate\b.{0,20}\b(?:order|package|food)",
        r"\b(?:order|package|food|parcel)\b.{0,20}\b(?:late|delayed|overdue)\b", r"\bdelayed\b",
        r"(?:driver|kurir|ojol)(?:nya)?\b.{0,15}\b(?:tidak|belum|gak|nggak|ga)\b.{0,10}\b(?:datang|dateng|sampai|muncul)"]),
    (Intent.ORDER_STATUS, [
        (r"(?:pesanan|order|paket|barang|makanan|food|package|parcel|kiriman|kurir|driver|ojol|courier)\w*\b.{0,25}"
        r"(?:di ?mana|dimana|where|sampai mana|sampe mana|nyampe mana|posisi|status)"),
        r"(?:di ?mana|dimana|where)\b.{0,25}\b(?:pesanan|order|paket|makanan|food|package|parcel|kiriman|kurir|driver)",
        r"\bstatus\b.{0,25}\b(?:pesanan|order|paket|kiriman|package)",
        # "pesananku udah dikirim belum?", "kok pesanan saya belum diproses", "has my order shipped?"
        r"\b(?:sudah|udah|dah|sdh|udh)\s+(?:di)?(?:kirim|proses|kemas|antar|pickup)\w*\s+(?:belum|blm|apa belum)\b",
        (r"\b(?:pesanan|paket|order|kiriman)\w*\s+(?:(?:saya|aku|sy)\s+)?(?:kok\s+)?(?:belum|blm)\s+(?:juga\s+)?"
         r"(?:di)?(?:kirim|proses|kemas)\w*"),
        r"\b(?:has|have|did)\s+(?:my\s+)?(?:order|package|parcel)\s+(?:been\s+)?(?:shipped|dispatched|sent|ship)\b",
        # stuck / not moving, a payment not reflected yet, cancelled without the customer asking
        (r"(?:paket|pesanan|order|kiriman|barang|resi|package|parcel|kurir|driver|ojol|courier)\w*\b.{0,30}"
         r"\b(?:nyangkut|tertahan|ketahan|mandek|stuck|nyasar|tersesat)\b"),
        r"\b(?:nyangkut|tertahan|ketahan|stuck)\s+(?:di|at|in)\s+(?:gudang|hub|transit|sortir|warehouse|customs)\b",
        r"\b(?:ga|gak|nggak|tidak|belum)\s+(?:ada\s+)?(?:gerak|bergerak|update|berubah)\b",
        r"\btaking (?:forever|so long|too long|ages)\b",
        r"\bresi(?:nya)?\s+(?:belum|tidak|gak|nggak|ga)\s+(?:ada|muncul|keluar|update)\b",
        r"\b(?:sudah|udah)\s+(?:bayar|transfer)\w*\b.{0,40}\b(?:status|menunggu|belum)\b",
        (r"\b(?:transfer|pembayaran|bayar)\w*\s+(?:saya\s+)?(?:belum|blm|tidak|gak|ga)\s+(?:masuk|terkonfirmasi|"
         r"terverifikasi|diproses)\b"),
        r"\bdibatalkan\s+(?:sepihak|otomatis|sendiri|tiba-tiba|tanpa)\b",
        (r"(?:kapan|when)\b.{0,30}\b(?:sampai|sampe|datang|"
        r"dateng|tiba|arrive|dikirim|diantar|deliver|nyampe)"), r"\beta\b", r"sampai mana", r"sampe mana",
        r"posisi (?:kurir|driver|paket|pesanan)", r"\b(?:lacak|melacak|track|tracking|resi|awb)\b",
        r"cek (?:status )?(?:pesanan|order|paket)", r"lama (?:sekali|banget|bgt)",
        r"(?:pakai|pake|lewat|via|dengan|naik) (?:ekspedisi|kurir|jasa kirim)\s+(?:apa|mana)",
        r"\bekspedisi(?:nya)?\s+(?:apa|mana)\b", r"\b(?:statusnya|status order|order status)\b",
        (r"(?:kurir|driver|ojol|courier)\w*\b.{0,40}\b(?:gak|tidak|nggak|ga|belum|not)\s+(?:bisa\s+)?(?:balas|bales|"
        r"respon|merespon|angkat|ngangkat|jawab|dihubungi|reply|respond|answer)"), _UNREACHABLE]),
    (Intent.REFUND_REQUEST, [
        r"\brefund", r"(?:minta|mau|want|ingin)\b.{0,15}\b(?:uang|dana|money)\b.{0,10}\b(?:kembali|back|balik)",
        r"\bretur\b", r"\breturn\b", r"\bkomplain\b", r"\bcomplain", r"ajukan (?:klaim|komplain)", r"\bklaim\b",
        r"pengembalian (?:barang|dana)", r"\bkecewa\b", r"\bworst\b", r"\bridiculous\b", r"\bterrible\b",
        r"\bunacceptable\b", r"\bparah\b", r"\bmengecewakan\b", (r"\b(?:ada )?masalah (?:dengan|sama|di) "
        r"(?:pesanan|order|barang|paket)"), r"something (?:was |is )?wrong with my order"]),
]
_COMPILED = [(intent, [re.compile(p, re.IGNORECASE) for p in pats]) for intent, pats in _RULES]

_HONORIFIC = r"(?:kak|kakak|ka|min|mimin|admin|gan|sis|mas|mbak|mba|bang|bro|pak|bu|om|tante|all|there|team|tim)"
_FILLER = r"(?:ya|yah|ya\s+kak|dong|deh|nih|sih|lho|loh|ok|oke|okay|sekali|banyak|so much|a lot|very much)"
_THANKS_RX = re.compile(
    r"^\W*(?:(?:ok(?:e+|ay)?|baik|siap|sip|noted|mantap|good|great|alright|nice)\W+)*"
    r"(?:terima ?kasih|terimakasih|trimakasih|makasih|maksih|mksh|thanks?|thank you|thx|tq|ty|tengkyu)"
    rf"(?:\W+(?:{_HONORIFIC}|{_FILLER}|infonya|informasinya|bantuannya|atas bantuannya|for (?:the |your )?help|"
    r"again|ya|banyak))*\W*$", re.IGNORECASE)
_ACK_RX = re.compile(rf"^\W*(?:ok(?:e+|ay)?|baik|siap|sip|noted|oke deh|ok deh|baiklah|mantap|alright|got it|okay then)"
                     rf"(?:\W+(?:{_HONORIFIC}|{_FILLER}|deh|kalau begitu|then))*\W*$", re.IGNORECASE)
_GREETING_RX = re.compile(
    r"^\W*(?:hai+|hay|halo+|hallo|helo|hello|hi+|hey|hei|pagi|siang|sore|malam|permisi|assalamu\W?alaikum|"
    r"selamat (?:pagi|siang|sore|malam)|good (?:morning|afternoon|evening)|apa kabar|how are you|gimana kabar\w*)"
    rf"(?:\W+(?:{_HONORIFIC}|{_FILLER}|selamat (?:pagi|siang|sore|malam)|pagi|siang|sore|malam|there|semua|"
    r"apa kabar|how are you|gimana kabar|gimana ya|bisa bantu|can you help))*\W*\??$", re.IGNORECASE)

_QUESTION_RX = re.compile(
    r"(?:\b(?:berapa|bagaimana|gimana|gmn|apa|apakah|kapan|kenapa|mengapa|bisakah|bolehkah|boleh|di ?mana|dimana|"
    r"ke ?mana|siapa|how|what|when|why|where|which|who|can i|could i|is it|is there|are there|do you|does|do i)\b|"
    r"\?\s*$)",
    re.IGNORECASE)
# A general how-to / policy question ("berapa lama proses refund?") as opposed to a problem with an order.
_POLICY_Q_RX = re.compile(
    r"\b(?:bagaimana|gimana|gmn)\s+(?:cara|caranya|prosedur|prosesnya|kalau|jika|kalo|bila|aturan|ketentuan)\b|"
    r"\bcara(?:nya)?\s+(?:\w+\s+)?(?:retur|refund|komplain|klaim|banding|membatalkan|batal|cancel|bayar|"
    r"mengajukan|ajukan|ganti|mengganti|ubah|mengubah|hapus|menghapus|lacak|melacak|pakai|menggunakan|daftar|"
    r"naik|menghubungi|hubungi|tukar|return)|"
    r"\bhow\s+(?:do|can|to|does|long|much|many)\b|\bwhat (?:happens|is|are|if)\b|\bbisakah\b|\bapakah\b|"
    r"\bberapa\s+(?:lama|hari|jam|biaya|ongkir|maksimal|minimal|batas|lama waktu)\b|\bbatas waktu\b|"
    r"\bkapan\b.{0,40}\b(?:otomatis|bisa|boleh|harus|muncul|berlaku)\b|"
    r"\bapa (?:itu|bedanya|saja|syarat|yang terjadi)\b|"
    r"\b(?:kebijakan|aturan|syarat|ketentuan|policy|terms|garansi|warranty)\b|"
    r"\b(?:bisa|boleh|can|may)\s+(?:\w+\s+)?(?:pesanan|order|barang|paket)\s+yang\b|^\W*(?:bisa|boleh)\b|"
    # "Kompensasi kalau makanan terlambat?", "Kalau driver tidak bisa dihubungi gimana?", "What if my food is late?"
    r"\b(?:kompensasi|ganti rugi|compensation|compensated)\b|"
    r"^\W*(?:kalau|kalo|klo|jika|jikalau|bila|apabila|seandainya|misalnya|what if|if)\b|\bwhat happens if\b",
    re.IGNORECASE)
_REQUEST_RX = re.compile(r"\b(?:mau|ingin|pengen|minta|tolong|mohon|want|need|please|pls|i'd like|would like)\b",
                         re.IGNORECASE)
_FIRST_PERSON_RX = re.compile(r"\b(?:saya|aku|gue|gw|sy|my|i|i'm|i've|kami|punya saya|pesananku|paketku)\b",
                              re.IGNORECASE)
# "barang saya", "my order": the customer is describing their own problem, not asking how things work.
_POSSESSIVE_RX = re.compile(
    r"\b(?:barang|pesanan|paket|item|produk|order|makanan|minuman|sepatu|baju|kaos|mouse)\w*\s+(?:saya|aku|ku|gue|gw)\b|"
    r"\bmy\s+(?:\w+\s+)?(?:item|order|package|parcel|food|product|shoes|phone)\b|\b(?:pesananku|paketku|barangku)\b",
    re.IGNORECASE)
_HOW_TO_RX = re.compile(r"\b(?:cara|caranya|how (?:do|can|to|does))\b", re.IGNORECASE)
# A hypothetical question ("What if …?", "What happens if …", "Seandainya …?"). A leading "kalau" stays a problem
# statement ("kalau pesanan saya belum datang gimana?" usually means "my order hasn't come, what now?").
_HYPOTHETICAL_RX = re.compile(r"^\W*(?:what if|if|seandainya|andaikan|misalnya|jikalau)\b|\bwhat happens if\b|"
                              r"\bapa yang terjadi (?:jika|kalau|bila|apabila)\b", re.IGNORECASE)
# "drivernya", "kurirnya", "my driver": a specific courier of the customer's own order.
_OWN_COURIER_RX = re.compile(r"\b(?:driver|kurir|ojol|courier|rider)(?:nya|ku)\b|\bmy (?:driver|courier|rider)\b",
                             re.IGNORECASE)
# "Paket ditandai tiba tapi tidak ada": the package itself is missing (not one item from inside it).
_MARKED_DELIVERED_RX = re.compile(
    r"(?:ditandai|tercatat|statusnya|status)?\s*(?:sudah\s+)?(?:tiba|selesai|delivered|terkirim|sampai|diterima)\b.{0,40}"
    r"\b(?:tapi|tetapi|padahal|but|namun)\b.{0,30}\b(?:tidak|belum|nggak|gak|ga|not|never)\b.{0,15}"
    r"\b(?:ada|terima|menerima|diterima|nerima|sampai|datang|received|arrived)\b", re.IGNORECASE)
# "katanya sudah sampai", "statusnya diterima", "marked as delivered": the order shows as delivered.
_DELIVERED_CUE_RX = re.compile(
    r"katanya\s+(?:sudah\s+|udah\s+)?(?:sampai|tiba|diterima|terkirim)|status(?:nya)?\s+(?:sudah\s+|udah\s+)?"
    r"(?:tiba|sampai|diterima|terkirim|selesai|delivered)|ditandai\s+(?:sudah\s+)?(?:tiba|sampai|diterima|terkirim)|"
    r"marked\s+(?:as\s+)?delivered|says\s+(?:it\s+(?:was|is|has\s+been)\s+)?delivered|shows\s+(?:as\s+)?delivered",
    re.IGNORECASE)


def says_marked_delivered(text: str) -> bool:
    """The customer says the app shows the order as delivered (while they have not received it)."""
    return bool(_MARKED_DELIVERED_RX.search(text or "") or _DELIVERED_CUE_RX.search(text or ""))


_NOT_RECEIVED_RX = re.compile(
    r"not_received|(?:belum|tidak|nggak|gak|ga|never)\s+(?:juga\s+|pernah\s+|kunjung\s+)?(?:sampai|datang|dateng|"
    r"terima|menerima|nerima|arrive|tiba|"
    r"nyampe)|haven't received|hasn't arrived|didn't arrive|never (?:came|arrived)", re.IGNORECASE)
_REFUND_RX = re.compile(r"\brefund\b|uang (?:saya )?kembali|money back|pengembalian dana", re.IGNORECASE)
_CS_HOURS_RX = re.compile(r"\b(?:jam|kapan|when|what time|hours)\b.{0,30}\b(?:cs|agen|agent|customer service|"
                          r"admin|operator|manusia|human)\b|\b(?:cs|agen|agent|customer service)\b.{0,30}"
                          r"\b(?:jam (?:berapa|kerja|operasional)|buka|online|available|bisa dihubungi)", re.IGNORECASE)
_ORDER_TOPIC_RX = re.compile(r"\b(?:pesanan|order|paket|barang|makanan|package|parcel|kiriman|resi)\b", re.IGNORECASE)


def is_policy_question(text: str) -> bool:
    return bool(_POLICY_Q_RX.search(_fold(text)))


def is_small_talk(text: str) -> bool:
    """Greeting, thanks or a bare acknowledgement ("oke", "siap kak") — never a new request."""
    t = text.strip()
    return bool(_THANKS_RX.match(t) or _GREETING_RX.match(t) or _ACK_RX.match(t))


def classify(text: str) -> tuple[Intent, list[Intent], float]:
    """Deterministic classifier used when the LLM is unavailable. Returns (intent, secondary, confidence)."""
    low = _fold(text)
    norm = normalize(text)
    hits: list[Intent] = []
    for intent, pats in _COMPILED:
        if any(p.search(norm) or p.search(low) for p in pats):
            hits.append(intent)
    secondary: list[Intent] = []
    if _NOT_RECEIVED_RX.search(norm) or _NOT_RECEIVED_RX.search(low) or _MARKED_DELIVERED_RX.search(low):
        if Intent.ORDER_NOT_RECEIVED not in hits:
            hits.append(Intent.ORDER_NOT_RECEIVED)
        # "belum datang / never arrived" outranks a plain status or refund request, and "ditandai tiba tapi tidak
        # ada" (the whole package) outranks a missing item; the not-received workflow still answers with the live
        # status while the order is on its way.
        if hits[0] in (Intent.ORDER_STATUS, Intent.REFUND_REQUEST, Intent.CANCEL_ORDER) or (
                hits[0] == Intent.MISSING_ITEM and _MARKED_DELIVERED_RX.search(low)):
            hits.remove(Intent.ORDER_NOT_RECEIVED)
            hits.insert(0, Intent.ORDER_NOT_RECEIVED)
    if _REFUND_RX.search(norm) and hits and hits[0] not in (Intent.REFUND_REQUEST, Intent.REFUND_STATUS):
        secondary.append(Intent.REFUND_REQUEST)
    has_order = bool(ORDER_ID_RX.search(text))
    question = bool(_QUESTION_RX.search(low))
    policy_q = is_policy_question(text)

    # Small talk first: a greeting or thanks with honorifics / fillers ("makasih ya kak", "selamat malam kak").
    if not has_order and (not hits or hits[0] in (Intent.THANKS, Intent.GREETING)):
        t = text.strip()
        if _THANKS_RX.match(t):
            return Intent.THANKS, [], 0.9
        if _GREETING_RX.match(t):
            return Intent.GREETING, [], 0.9
        if _ACK_RX.match(t):
            return Intent.THANKS, [], 0.6
    if not hits:
        if has_order:
            return Intent.ORDER_STATUS, secondary, 0.6  # "ORD-10001": show that order
        return (Intent.FAQ if question or policy_q else Intent.OTHER), secondary, 0.4
    primary = hits[0]
    # Asking about the CS's working hours is a question, not a handoff request.
    if primary == Intent.HUMAN_REQUEST and _CS_HOURS_RX.search(low) and question and not _REQUEST_RX.search(low):
        return Intent.FAQ, [], 0.6
    # "Driver tidak bisa dihubungi" / "The driver cannot be reached" said in general (no order, no "my driver",
    # no "drivernya") is answered from the delivery policy; the FAQ answer offers the customer's active orders.
    if primary == Intent.ORDER_STATUS and _UNREACHABLE_RX.search(low) and not has_order and not (
            _POSSESSIVE_RX.search(low) or _FIRST_PERSON_RX.search(low) or _OWN_COURIER_RX.search(low)):
        return Intent.FAQ, secondary, 0.6
    # A general policy / how-to question ("berapa lama proses refund?", "bagaimana cara retur barang?",
    # "How do I return a damaged item?") is answered from the knowledge base, unless it names an order, makes a
    # request ("saya mau…") or states the customer's own problem ("barang saya rusak, …").
    if primary in (Intent.REFUND_REQUEST, Intent.CANCEL_ORDER, Intent.ORDER_STATUS, Intent.REFUND_STATUS,
                   *CLAIM_INTENTS) and policy_q and not has_order and not _REQUEST_RX.search(low):
        # "What happens if my food arrives late?" is hypothetical: never a claim, even about "my" order
        own_problem = primary in CLAIM_INTENTS and not (_HYPOTHETICAL_RX.search(low) and question) and bool(
            _POSSESSIVE_RX.search(low) or (_FIRST_PERSON_RX.search(low) and not _HOW_TO_RX.search(low)))
        if not own_problem:
            return Intent.FAQ, secondary, 0.6
    return primary, [h for h in hits[1:3] if h != primary] + [s for s in secondary if s not in hits], 0.7


_YES = re.compile(r"^\s*(ya|iya|iyaa+|yes|y|yup|yap|ok(e|ay)?|betul|benar|bener|lanjut|lanjutkan|setuju|confirm|"
                  r"boleh|sure|silakan|silahkan|gas|ajukan|proses|ya,? batalkan|ya batal(kan)?( saja)?|yes,? cancel|"
                  r"yes,? please|go ahead)\b", re.IGNORECASE)
_NO = re.compile(r"^\s*(tidak|nggak|gak|ga|enggak|no|nope|jangan|tidak jadi|gak jadi|nggak jadi|ga jadi|batal ah|"
                 r"cancel that|bukan|not this|never ?mind)\b", re.IGNORECASE)


def detect_confirmation(text: str) -> str | None:
    if _NO.search(text):
        return "no"
    if _YES.search(text):
        return "yes"
    return None


_ID_WORDS = {
    "saya", "aku", "yang", "tidak", "tdk", "sudah", "udah", "belum", "blm", "pesanan", "dan", "tapi", "mau", "bisa",
    "kenapa", "apa", "dengan", "untuk", "makanan", "terima", "kasih", "makasih", "tolong", "gimana", "bagaimana",
    "kok", "nggak", "gak", "ga", "sampai", "datang", "dimana", "di", "ini", "itu", "kak", "min", "halo", "berapa",
    "lama", "proses", "dipakai", "pesan", "ada", "dua", "kali", "terpotong", "mana", "kapan", "batal", "orang",
    "bicara", "menerima", "selesai", "tiga", "komplain", "pernah", "saldo", "masuk", "paket", "barang", "kurir",
    "resi", "rusak", "pecah", "salah", "kurang", "hilang", "dong", "ya", "sih", "deh", "nih", "juga", "lagi",
    "sama", "dari", "ke", "pada", "kami", "kamu", "anda", "punya", "masih", "kalau", "kalo", "karena",
    "tanpa", "setelah", "sebelum", "atau", "jadi", "harus", "boleh", "mohon", "minta", "dikirim",
    "diterima", "pakai", "pake", "gagal", "terus", "kode", "uang", "dana", "banget", "aja", "saja", "apakah",
    "buat", "biar", "hari", "kemarin", "besok", "sekarang", "baru", "lebih", "satu", "sekali", "dapat",
    "tiba", "telat", "terlambat", "batalkan", "cek", "lacak", "nya", "pagi", "siang", "sore", "malam", "selamat",
    "permisi", "baik", "siap", "ingin", "beli", "warna", "ukuran", "sepatu", "baju", "isi", "tumpah", "basi",
    "dingin", "matang", "driver", "resto", "minuman", "pengiriman", "alamat", "ubah", "ganti", "garansi", "akun",
}
_EN_WORDS = {
    "the", "my", "is", "was", "not", "and", "but", "want", "can", "why", "what", "food", "please", "where", "i",
    "have", "been", "received", "thanks", "thank", "with", "it", "how", "long", "does", "take", "charged",
    "twice", "never", "arrived", "speak", "person", "wrong", "got", "you", "your", "me", "a", "an", "of",
    "to", "in", "on", "for", "this", "that", "are", "do", "did", "didn't", "doesn't", "don't", "can't",
    "haven't", "hasn't", "isn't", "won't", "i'm", "i've", "still", "yet", "when", "will", "would", "could",
    "should", "there", "here", "much", "so", "very", "package", "parcel", "missing", "broken",
    "damaged", "late", "arrive", "talk", "real", "human", "help", "good", "morning", "it's",
    "use", "work", "works", "working", "be", "any", "some", "which", "who", "came", "come", "get", "back",
    "money", "account", "hacked", "something", "anything", "nothing", "order's", "where's", "what's",
    "delivery", "deliver", "address", "change", "lost", "return", "refund's",
}
# Loanwords Indonesians type every day ("status ORD-11001", "cancel", "hi kak", "tracking") are evidence of neither
# language: a message made only of them keeps the conversation's language.


def detect_language(text: str, default: str = "id") -> str:
    """Indonesian or English by function-word evidence; ties (codes, ids, one-word messages) keep ``default``."""
    words = re.findall(r"[a-z]+(?:'[a-z]+)?", _fold(text))
    id_score = sum(w in _ID_WORDS for w in words) + sum(
        1 for w in words if len(w) > 5 and w.endswith(("nya", "kan", "lah", "kah")) and w not in _EN_WORDS)
    en_score = sum(w in _EN_WORDS for w in words)
    if en_score > id_score:
        return "en"
    if id_score > en_score:
        return "id"
    return default
