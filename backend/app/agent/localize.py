"""Staff-facing wording of the agent's verified facts and actions in the conversation's language.

Workflows record facts in English: they are the model's source of truth and stay unchanged in prompts. Case
summaries and the AI-assist panel are read by customer-service staff, so ``localize_fact`` rewrites the known fact
shapes into Indonesian (and turns raw codes into words in English); anything it does not recognise is kept as is.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable

from app.agent.intents import Intent
from app.agent.templates import (
    PAYMENT_METHOD_LABELS,
    REFUND_DESTINATIONS,
    order_status_label,
    reason_label,
    refund_status_label,
)

# What a conversation is about (case summary "issue"), by intent.
ISSUE_LABELS = {
    "id": {
        Intent.ORDER_NOT_RECEIVED: "Pesanan dilaporkan belum/tidak diterima",
        Intent.WRONG_ITEM: "Pelanggan menerima barang/menu yang salah",
        Intent.MISSING_ITEM: "Ada barang/item yang kurang",
        Intent.DAMAGED_ITEM: "Barang rusak / makanan tumpah",
        Intent.NOT_AS_DESCRIBED: "Barang tidak sesuai deskripsi / kualitas makanan",
        Intent.DUPLICATE_PAYMENT: "Pelanggan melaporkan tagihan ganda",
        Intent.VOUCHER_ISSUE: "Voucher tidak bisa dipakai",
        Intent.CANCEL_ORDER: "Pelanggan ingin membatalkan pesanan",
        Intent.COMPLAINT_ESCALATION: "Komplain berulang yang belum terselesaikan",
        Intent.HUMAN_REQUEST: "Pelanggan meminta bicara dengan agen",
        Intent.ACCOUNT_SECURITY: "Dugaan akun diretas / penipuan OTP",
        Intent.SAFETY_LEGAL: "Insiden keselamatan atau keluhan hukum",
        Intent.REFUND_REQUEST: "Pelanggan mengajukan komplain/refund",
        Intent.REFUND_STATUS: "Pelanggan menanyakan status refund",
        Intent.ORDER_STATUS: "Pelanggan menanyakan status pesanan",
        Intent.FAQ: "Pertanyaan seputar kebijakan/layanan",
        Intent.OTHER: "Pertanyaan umum",
    },
    "en": {
        Intent.ORDER_NOT_RECEIVED: "Customer reports the order was not received",
        Intent.WRONG_ITEM: "Customer received the wrong item",
        Intent.MISSING_ITEM: "Customer reports missing item(s)",
        Intent.DAMAGED_ITEM: "Customer reports a damaged item / spilled food",
        Intent.NOT_AS_DESCRIBED: "Item not as described / food quality",
        Intent.DUPLICATE_PAYMENT: "Customer reports being charged twice",
        Intent.VOUCHER_ISSUE: "Voucher could not be applied",
        Intent.CANCEL_ORDER: "Customer wants to cancel an order",
        Intent.COMPLAINT_ESCALATION: "Repeated unresolved complaints",
        Intent.HUMAN_REQUEST: "Customer asked for a human agent",
        Intent.ACCOUNT_SECURITY: "Possible account takeover / OTP scam",
        Intent.SAFETY_LEGAL: "Safety incident or legal complaint",
        Intent.REFUND_REQUEST: "Customer requests a refund / files a complaint",
        Intent.REFUND_STATUS: "Customer asks about a refund",
        Intent.ORDER_STATUS: "Customer asks about order status",
        Intent.FAQ: "Question about a policy or service",
        Intent.OTHER: "General enquiry",
    },
}
# Escalation reasons as staff read them in case summaries.
REASON_LABELS = {
    "id": {"customer_request": "permintaan pelanggan", "late_shipment": "paket terlambat > 2 hari",
           "severe_delay": "pesanan makanan sangat terlambat", "potential_fraud": "perlu tinjauan tim risiko",
           "delivery_dispute": "sengketa pengiriman", "refund_review": "klaim perlu ditinjau",
           "high_value_refund": "klaim bernilai tinggi / di atas batas AI", "payment_dispute": "tagihan ganda di atas "
           "batas otomatis", "tool_failure": "gangguan sistem", "repeated_complaints": "komplain berulang",
           "account_takeover": "keamanan akun", "safety_or_legal": "keselamatan / hukum"},
    "en": {"customer_request": "customer request", "late_shipment": "package more than 2 days late",
           "severe_delay": "food order severely late", "potential_fraud": "needs a risk team review",
           "delivery_dispute": "delivery dispute", "refund_review": "claim needs a review",
           "high_value_refund": "high-value claim / above the AI limit",
           "payment_dispute": "duplicate charge above the automatic limit", "tool_failure": "system problem",
           "repeated_complaints": "repeated complaints", "account_takeover": "account security",
           "safety_or_legal": "safety / legal"},
}
DECISION_LABELS = {
    "id": {"ELIGIBLE": "memenuhi syarat", "EVIDENCE_REQUIRED": "perlu bukti foto",
           "NEEDS_ITEM_SELECTION": "barang perlu dipilih", "LATE_SHIPMENT": "paket terlambat",
           "SEVERELY_LATE": "pesanan sangat terlambat", "IN_TRANSIT": "masih dalam pengiriman",
           "ORDER_NOT_SHIPPED": "belum dikirim", "ORDER_IN_PROGRESS": "pesanan masih berjalan",
           "ORDER_NOT_DELIVERED": "belum tiba", "ORDER_COMPLETED": "pesanan sudah selesai",
           "ORDER_CANCELLED": "pesanan dibatalkan", "OUTSIDE_CLAIM_WINDOW": "di luar batas waktu klaim",
           "ALREADY_REFUNDED": "sudah direfund", "CLAIM_LIMIT_REACHED": "batas jumlah klaim tercapai",
           "ITEM_ALREADY_CLAIMED": "barang sudah diklaim", "INVALID_QUANTITY": "jumlah tidak valid",
           "ITEM_NOT_FOUND": "barang tidak ada di pesanan", "FREE_CANCELLATION": "bisa dibatalkan gratis",
           "WITHIN_GRACE_PERIOD": "masih dalam masa tenggang", "SELLER_PROCESSING": "penjual sedang mengemas",
           "RESTAURANT_PREPARING": "restoran sedang menyiapkan", "ALREADY_CANCELLED": "sudah dibatalkan",
           "NOT_CANCELLABLE_SHIPPED": "sudah dikirim", "NOT_CANCELLABLE_DELIVERED": "sudah tiba",
           "NOT_CANCELLABLE_COMPLETED": "sudah selesai"},
    "en": {"ELIGIBLE": "eligible", "EVIDENCE_REQUIRED": "photo required", "NEEDS_ITEM_SELECTION": "item to be chosen",
           "LATE_SHIPMENT": "late shipment", "SEVERELY_LATE": "severely late", "IN_TRANSIT": "still in transit",
           "ORDER_NOT_SHIPPED": "not shipped yet", "ORDER_IN_PROGRESS": "order still in progress",
           "ORDER_NOT_DELIVERED": "not delivered yet", "ORDER_COMPLETED": "order completed",
           "ORDER_CANCELLED": "order cancelled", "OUTSIDE_CLAIM_WINDOW": "outside the claim window",
           "ALREADY_REFUNDED": "already refunded", "CLAIM_LIMIT_REACHED": "claim limit reached",
           "ITEM_ALREADY_CLAIMED": "item already claimed", "INVALID_QUANTITY": "invalid quantity",
           "ITEM_NOT_FOUND": "item not on the order", "FREE_CANCELLATION": "free cancellation",
           "WITHIN_GRACE_PERIOD": "within the grace period", "SELLER_PROCESSING": "seller is packing",
           "RESTAURANT_PREPARING": "restaurant is preparing", "ALREADY_CANCELLED": "already cancelled",
           "NOT_CANCELLABLE_SHIPPED": "already shipped", "NOT_CANCELLABLE_DELIVERED": "already delivered",
           "NOT_CANCELLABLE_COMPLETED": "already completed"},
}
TOOL_STATUS = {"id": {"success": "berhasil", "error": "gagal", "denied": "tidak diizinkan",
                      "rejected": "ditolak kebijakan", "duplicate": "sudah pernah diproses"},
               "en": {}}
_MONTHS_EN_ID = {"May": "Mei", "Aug": "Agu", "Oct": "Okt", "Dec": "Des"}
_VERTICAL_ID = {"Marketplace": "Belanja", "Food": "Makanan"}


def _date(text: str, lang: str) -> str:
    if lang != "id":
        return text
    return re.sub(r"\b(May|Aug|Oct|Dec)\b", lambda m: _MONTHS_EN_ID[m.group(1)], text)


def _decision(code: str, lang: str) -> str:
    label = DECISION_LABELS[lang].get(code)
    return f"{label} ({code})" if label else code


def _payment(code: str, lang: str) -> str:
    return PAYMENT_METHOD_LABELS[lang].get(code, code)


def _method(code: str, lang: str) -> str:
    return REFUND_DESTINATIONS[lang].get(code, code).removesuffix(" Anda").removeprefix("your ")


def _order_status(code: str, lang: str, vertical: str = "MARKET") -> str:
    return order_status_label(code, lang, vertical)


def _items(text: str, lang: str) -> str:
    return re.sub(r"\((Rp[\d.]+) each\)", r"(\1/pcs)", text) if lang == "id" else text


_Rule = tuple[re.Pattern[str], Callable[[re.Match[str], str], str]]


def _r(pattern: str, fn: Callable[[re.Match[str], str], str]) -> _Rule:
    return re.compile(pattern), fn


_RULES: list[_Rule] = [
    _r(r"^(Marketplace|Food) order (\S+) from (.+?): status (\w+), total (Rp[\d.]+) \(subtotal (Rp[\d.]+), shipping "
       r"(Rp[\d.]+), service fee (Rp[\d.]+), discounts (Rp[\d.]+)\), paid via (\w+)$",
       lambda m, lang: (
           f"Pesanan {_VERTICAL_ID[m[1]]} {m[2]} dari {m[3]}: status {_order_status(m[4], lang, _vert(m[1]))}, total "
           f"{m[5]} (subtotal {m[6]}, ongkir {m[7]}, biaya layanan {m[8]}, diskon {m[9]}), dibayar dengan "
           f"{_payment(m[10], lang)}" if lang == "id" else
           f"{m[1]} order {m[2]} from {m[3]}: status {_order_status(m[4], lang, _vert(m[1]))}, total {m[5]} "
           f"(subtotal {m[6]}, shipping {m[7]}, service fee {m[8]}, discounts {m[9]}), paid via "
           f"{_payment(m[10], lang)}")),
    _r(r"^Items ordered: (.+)$",
       lambda m, lang: f"Barang dipesan: {_items(m[1], lang)}" if lang == "id" else m[0]),
    _r(r"^Shipped with (.+?) \((.+?)\), tracking number (.+)$",
       lambda m, lang: f"Dikirim dengan {m[1]} ({m[2]}), nomor resi {m[3]}" if lang == "id" else m[0]),
    _r(r"^Estimated arrival (.+?)(?: \(in about (\d+) min\))?$",
       lambda m, lang: (f"Estimasi tiba {_date(m[1], lang)}" + (f" (sekitar {m[2]} menit lagi)" if m[2] else ""))
       if lang == "id" else m[0]),
    _r(r"^Marked delivered at (.+)$",
       lambda m, lang: f"Ditandai tiba pada {_date(m[1], lang)}" if lang == "id" else m[0]),
    _r(r"^Latest event \((.+?)\): (.+)$",
       lambda m, lang: f"Update terakhir ({_date(m[1], lang)}): {m[2]}" if lang == "id" else m[0]),
    _r(r"^Refund policy (\S+(?: v[\d.]+)?): (\w+)(?:, max (Rp[\d.]+)(?: for (.+))?)?$",
       lambda m, lang: (f"Kebijakan refund {m[1]}: {_decision(m[2], lang)}" if lang == "id" else
                        f"Refund policy {m[1]}: {_decision(m[2], lang)}")
       + ((f", maksimum {m[3]}" if lang == "id" else f", max {m[3]}") if m[3] else "")
       + ((f" untuk {m[4]}" if lang == "id" else f" for {m[4]}") if m[4] else "")),
    _r(r"^Package is (\d+) hours past its ETA \(policy (.+?): (\w+)\)$",
       lambda m, lang: f"Paket terlambat {m[1]} jam dari estimasi (kebijakan {m[2]}: {_decision(m[3], lang)})"
       if lang == "id" else f"Package is {m[1]} hours past its ETA (policy {m[2]}: {_decision(m[3], lang)})"),
    _r(r"^Food order is (\d+) minutes past its ETA \(policy (.+?): (\w+)\)$",
       lambda m, lang: f"Pesanan makanan terlambat {m[1]} menit dari estimasi (kebijakan {m[2]}: "
       f"{_decision(m[3], lang)})" if lang == "id" else
       f"Food order is {m[1]} minutes past its ETA (policy {m[2]}: {_decision(m[3], lang)})"),
    _r(r"^Order is past its ETA by (\S+) h / (\S+) min$",
       lambda m, lang: f"Pesanan melewati estimasi tiba ({m[1]} jam / {m[2]} menit)" if lang == "id" else m[0]),
    _r(r"^(?:VERIFIED: )?refund (\S+) of (Rp[\d.]+) status (\w+) to (\w+)$",
       lambda m, lang: f"Refund {m[1]} sebesar {m[2]}: {refund_status_label(m[3], lang)}, ke {_method(m[4], lang)}"
       if lang == "id" else f"Refund {m[1]} of {m[2]}: {refund_status_label(m[3], lang)}, to {_method(m[4], lang)}"),
    _r(r"^Proof of delivery on record: (.+?)(?:, recipient name '(.+)')?$",
       lambda m, lang: (f"Bukti pengantaran: {({'none': 'tidak ada', 'photo': 'foto'}).get(m[1], m[1])}"
                        + (f", nama penerima '{m[2]}'" if m[2] else "")) if lang == "id" else m[0]),
    _r(r"^Customer has (\d+) possible orders: (.+)$",
       lambda m, lang: f"Ada {m[1]} kemungkinan pesanan: {m[2]}" if lang == "id" else m[0]),
    _r(r"^Order (\S+) does not exist on this customer's account$",
       lambda m, lang: f"Pesanan {m[1]} tidak ada di akun pelanggan ini" if lang == "id" else m[0]),
    _r(r"^Customer has no orders on record$",
       lambda m, lang: "Pelanggan belum punya pesanan" if lang == "id" else m[0]),
    _r(r"^Customer has no orders that are (.+)$",
       lambda m, lang: ("Tidak ada pesanan yang bisa dibatalkan" if "cancellable" in m[1] else
                        "Tidak ada pesanan yang sedang berjalan") if lang == "id" else m[0]),
    _r(r"^System tool (\S+) failed; no changes were made$",
       lambda m, lang: f"Tool sistem {m[1]} gagal; tidak ada perubahan yang dilakukan" if lang == "id" else m[0]),
    _r(r"^Customer said order (\S+) is not the one they meant$",
       lambda m, lang: f"Pelanggan menyatakan bukan pesanan {m[1]} yang dimaksud" if lang == "id" else m[0]),
    _r(r"^Not on this order: (.+)$",
       lambda m, lang: f"Tidak ada di pesanan ini: {m[1]}" if lang == "id" else m[0]),
    _r(r"^No refunds found for (.+)$",
       lambda m, lang: f"Tidak ada refund untuk {m[1]}" if lang == "id" else m[0]),
    _r(r"^Refund (\S+) for (\S+): (Rp[\d.]+) (\w+) via (\w+) \((\w+), created (.+)\)$",
       lambda m, lang: f"Refund {m[1]} untuk {m[2]}: {m[3]}, {refund_status_label(m[4], lang)}, ke "
       f"{_method(m[5], lang)} ({reason_label(m[6], lang)}, dibuat {m[7][:10]})" if lang == "id" else
       f"Refund {m[1]} for {m[2]}: {m[3]}, {refund_status_label(m[4], lang)}, to {_method(m[5], lang)} "
       f"({reason_label(m[6], lang)}, created {m[7][:10]})"),
    _r(r"^Refund (\S+): (Rp[\d.]+) (\w+) \((\w+)\)$",
       lambda m, lang: f"Refund {m[1]}: {m[2]}, {refund_status_label(m[3], lang)} ({reason_label(m[4], lang)})"),
    _r(r"^Customer declined the cancellation$",
       lambda m, lang: "Pelanggan tidak jadi membatalkan pesanan" if lang == "id" else m[0]),
    _r(r"^(?:VERIFIED: )?order (\S+) status CANCELLED$",
       lambda m, lang: f"Pesanan {m[1]} berstatus Dibatalkan" if lang == "id" else f"Order {m[1]} is cancelled"),
    _r(r"^(?:VERIFIED: )?refund (\S+) (Rp[\d.]+) (\w+)$",
       lambda m, lang: f"Refund {m[1]} {m[2]}: {refund_status_label(m[3], lang)}"),
    _r(r"^Cancellation policy decision: (\w+)$",
       lambda m, lang: f"Keputusan kebijakan pembatalan: {_decision(m[1], lang)}" if lang == "id" else
       f"Cancellation policy decision: {_decision(m[1], lang)}"),
    _r(r"^Cancellation policy (\S+(?: v[\d.]+)?): (\w+), refund (Rp[\d.]+)$",
       lambda m, lang: f"Kebijakan pembatalan {m[1]}: {_decision(m[2], lang)}, refund {m[3]}" if lang == "id" else
       f"Cancellation policy {m[1]}: {_decision(m[2], lang)}, refund {m[3]}"),
    _r(r"^Checked (\d+) payment\(s\)$",
       lambda m, lang: f"Memeriksa {m[1]} pembayaran" if lang == "id" else m[0]),
    _r(r"^No duplicate capture found.*$",
       lambda m, lang: "Tidak ditemukan tagihan ganda (pesanan dan nominal yang sama dalam rentang waktu tagihan "
       "ganda)" if lang == "id" else m[0]),
    _r(r"^(?:VERIFIED )?duplicate capture (\S+) of (Rp[\d.]+) for (\S+)$",
       lambda m, lang: f"Tagihan ganda terverifikasi: {m[1]} sebesar {m[2]} untuk {m[3]}" if lang == "id" else
       f"Verified duplicate charge {m[1]} of {m[2]} for {m[3]}"),
    _r(r"^(?:VERIFIED: )?reversal (\S+) (Rp[\d.]+) (\w+)$",
       lambda m, lang: f"Pengembalian {m[1]} sebesar {m[2]}: {refund_status_label(m[3], lang)}" if lang == "id"
       else f"Reversal {m[1]} of {m[2]}: {refund_status_label(m[3], lang)}"),
    _r(r"^No recent failed voucher attempt on record$",
       lambda m, lang: "Tidak ada percobaan voucher gagal yang tercatat" if lang == "id" else m[0]),
    _r(r"^Voucher (\S+) does not exist$",
       lambda m, lang: f"Voucher {m[1]} tidak ditemukan" if lang == "id" else m[0]),
    _r(r"^Voucher (\S+) \((.+?)\): (.+)$",
       lambda m, lang: f"Voucher {m[1]} ({m[2]}): " + re.sub(
           r"=(pass|fail|unknown)\b",
           lambda v: "=" + ({"pass": "lolos", "fail": "gagal", "unknown": "tidak diketahui"}[v[1]]
                            if lang == "id" else v[1]), m[3])),
    _r(r"^Last attempt (.+?): (\w+) \(cart (Rp[\d.]+)\)$",
       lambda m, lang: f"Percobaan terakhir {m[1][:16].replace('T', ' ')}: "
       f"{'ditolak' if m[2] == 'REJECTED' else m[2].lower()} (keranjang {m[3]})" if lang == "id" else m[0]),
    _r(r"^Open claim before the handoff: (.+)$",
       lambda m, lang: f"Klaim yang sedang berjalan sebelum dialihkan: {m[1]}" if lang == "id" else m[0]),
    _r(r"^Earlier in this chat: (.+)$",
       lambda m, lang: f"Sebelumnya di chat ini: {m[1]}" if lang == "id" else m[0]),
    _r(r"^(\d+) previous case\(s\); (\d+) unresolved$",
       lambda m, lang: f"{m[1]} kasus sebelumnya; {m[2]} belum selesai" if lang == "id" else m[0]),
    _r(r"^Case (\S+) \((\w+), (\w+), (\S+)\): (.+)$",
       lambda m, lang: f"Kasus {m[1]} ({m[2]}, {m[3]}, {m[4]}): {m[5]}" if lang == "id" else m[0]),
    # actions taken
    _r(r"^Checked live order status, ETA and tracking$",
       lambda m, lang: "Memeriksa status pesanan, estimasi tiba, dan pelacakan" if lang == "id" else m[0]),
    _r(r"^Refund (Rp[\d.]+) completed \((\S+)\)$",
       lambda m, lang: f"Refund {m[1]} berhasil ({m[2]})" if lang == "id" else m[0]),
    _r(r"^Checked order, delivery and payment$",
       lambda m, lang: "Memeriksa pesanan, pengiriman, dan pembayaran" if lang == "id" else m[0]),
    _r(r"^Ran refund policy \((\w+)\)$",
       lambda m, lang: f"Menjalankan kebijakan refund: {_decision(m[1], lang)}" if lang == "id" else
       f"Ran refund policy: {_decision(m[1], lang)}"),
    _r(r"^Refund not issued automatically; sent for human review$",
       lambda m, lang: "Refund tidak diproses otomatis; diteruskan untuk ditinjau tim CS" if lang == "id" else m[0]),
    _r(r"^Cancelled order (\S+)$",
       lambda m, lang: f"Membatalkan pesanan {m[1]}" if lang == "id" else m[0]),
    _r(r"^Refund (Rp[\d.]+) \((\S+)\)$",
       lambda m, lang: f"Refund {m[1]} ({m[2]})"),
    _r(r"^Reversed duplicate charge (\S+) \((Rp[\d.]+)\)$",
       lambda m, lang: f"Mengembalikan tagihan ganda {m[1]} ({m[2]})" if lang == "id" else m[0]),
    _r(r"^Verified duplicate capture$",
       lambda m, lang: "Memverifikasi tagihan ganda" if lang == "id" else m[0]),
    _r(r"^Reversal requires human approval \(amount above limit\)$",
       lambda m, lang: ("Pengembalian perlu persetujuan agen (nominal di atas batas otomatis)" if lang == "id"
                        else m[0])),
    _r(r"^Reviewed previous cases$",
       lambda m, lang: "Meninjau kasus sebelumnya" if lang == "id" else m[0]),
    _r(r"^AI: (.+) \((success|error|denied|rejected|duplicate)\)$",
       lambda m, lang: f"AI: {m[1]} ({TOOL_STATUS[lang].get(m[2], m[2])})"),
    # escalation details
    _r(r"^(\w+) claim on (\S+?)(?:: (.+))?$",
       lambda m, lang: (f"Klaim {reason_label(m[1], lang)} pada {m[2]}" if lang == "id" else
                        f"{reason_label(m[1], lang).capitalize()} claim on {m[2]}") + (f": {m[3]}" if m[3] else "")),
    _r(r"^(\d+) h past ETA, tracking (.+)$",
       lambda m, lang: f"terlambat {m[1]} jam dari estimasi, resi {m[2]}" if lang == "id" else m[0]),
    _r(r"^(\d+) min past ETA$",
       lambda m, lang: f"terlambat {m[1]} menit dari estimasi" if lang == "id" else m[0]),
    _r(r"^Duplicate capture (\S+)$",
       lambda m, lang: f"Tagihan ganda {m[1]}" if lang == "id" else m[0]),
    _r(r"^(\S+) failed during (\w+)$",
       lambda m, lang: f"{m[1]} gagal saat menangani {m[2]}" if lang == "id" else m[0]),
]


def _vert(word: str) -> str:
    return "FOOD" if word == "Food" else "MARKET"


def localize_fact(text: str, lang: str) -> str:
    """One verified fact / action / escalation detail in the staff's reading language (unknown shapes unchanged)."""
    lang = "en" if lang == "en" else "id"
    for rx, fn in _RULES:
        m = rx.match(text or "")
        if m:
            try:
                return fn(m, lang)
            except (KeyError, IndexError):  # an unexpected value in a known shape: keep the original
                return text
    return text


def localize_facts(items: Iterable[str], lang: str) -> list[str]:
    return [localize_fact(t, lang) for t in items]
