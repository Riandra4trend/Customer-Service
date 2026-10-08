"""Deterministic customer-facing templates (Indonesian + English) for Belanja (marketplace) and Makanan (food).

Used when Gemini is unavailable, when its output fails a post-guard, and for messages whose wording
must be exact (handoff notice, security guidance). Every template renders only verified values; status,
refund and payment codes are always shown as words, never as raw enums.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Any

WIB = timedelta(hours=7)

CONDITION_LABELS = {
    "id": {
        "ACTIVE": "voucher tersebut sudah tidak aktif",
        "NOT_STARTED": "periode voucher belum dimulai",
        "EXPIRED": "masa berlaku voucher sudah berakhir",
        "MIN_SPEND": "total belanja belum mencapai minimum pembelian",
        "MERCHANT": "voucher hanya berlaku di toko tertentu",
        "PAYMENT_METHOD": "voucher hanya berlaku untuk metode pembayaran tertentu",
        "NEW_USER_ONLY": "voucher khusus untuk pesanan pertama pengguna baru",
        "USAGE_LIMIT": "batas pemakaian voucher untuk akun Anda sudah tercapai",
        "QUOTA": "kuota promo sudah habis",
        "VERTICAL": "voucher hanya berlaku untuk layanan lain (Belanja atau Makanan)",
    },
    "en": {
        "ACTIVE": "the voucher is no longer active",
        "NOT_STARTED": "the voucher period hasn't started yet",
        "EXPIRED": "the voucher has expired",
        "MIN_SPEND": "the order didn't reach the minimum spend",
        "MERCHANT": "the voucher is only valid at participating stores",
        "PAYMENT_METHOD": "the voucher is only valid for specific payment methods",
        "NEW_USER_ONLY": "the voucher is only for a new user's first order",
        "USAGE_LIMIT": "you've reached the usage limit for this voucher",
        "QUOTA": "the promotion quota has run out",
        "VERTICAL": "the voucher is only valid for the other service (Shopping or Food)",
    },
}

# Cancellation decision codes (marketplace + food) and the older food-era codes kept for stored data.
CANCEL_REASON_LABELS = {
    "id": {"SELLER_PROCESSING": "penjual sudah mulai mengemas pesanan lebih dari 60 menit yang lalu",
           "RESTAURANT_PREPARING": "restoran sudah mulai menyiapkan pesanan Anda",
           "NOT_CANCELLABLE_SHIPPED": "paket sudah diserahkan ke ekspedisi dan sedang dikirim",
           "NOT_CANCELLABLE_DELIVERED": "pesanan sudah tiba di tujuan",
           "NOT_CANCELLABLE_COMPLETED": "pesanan sudah selesai",
           "ALREADY_CANCELLED": "pesanan sudah dibatalkan",
           "MERCHANT_PREPARING": "penjual sudah mulai memproses pesanan",
           "NOT_CANCELLABLE_PICKED_UP": "pesanan sudah diambil kurir",
           "NOT_CANCELLABLE_DELIVERING": "pesanan sedang dalam perjalanan"},
    "en": {"SELLER_PROCESSING": "the seller started packing it more than 60 minutes ago",
           "RESTAURANT_PREPARING": "the restaurant has already started preparing it",
           "NOT_CANCELLABLE_SHIPPED": "it has already been handed to the courier",
           "NOT_CANCELLABLE_DELIVERED": "it has already been delivered",
           "NOT_CANCELLABLE_COMPLETED": "the order is already completed",
           "ALREADY_CANCELLED": "it was already cancelled",
           "MERCHANT_PREPARING": "the seller has already started processing it",
           "NOT_CANCELLABLE_PICKED_UP": "the courier has already picked it up",
           "NOT_CANCELLABLE_DELIVERING": "it is already on the way"},
}
# Food orders on the way are with a driver, not a logistics company.
CANCEL_REASON_LABELS_FOOD = {
    "id": {"NOT_CANCELLABLE_SHIPPED": "driver sudah mengambil pesanan dan sedang mengantarkannya"},
    "en": {"NOT_CANCELLABLE_SHIPPED": "the driver has already picked it up and is on the way"},
}

METHOD_LABELS = {
    "id": {"ORIGINAL_PAYMENT": "metode pembayaran asal", "WALLET_CREDIT": "saldo akun Anda"},
    "en": {"ORIGINAL_PAYMENT": "your original payment method", "WALLET_CREDIT": "your account balance"},
}
PAYMENT_METHOD_LABELS = {
    "id": {"EWALLET": "dompet digital", "CARD": "kartu kredit/debit", "BANK_TRANSFER": "transfer bank/Virtual Account",
           "COD": "bayar di tempat (COD)"},
    "en": {"EWALLET": "e-wallet", "CARD": "credit/debit card", "BANK_TRANSFER": "bank transfer/virtual account",
           "COD": "cash on delivery (COD)"},
}
REFUND_STATUS_LABELS = {
    "id": {"PENDING_APPROVAL": "sedang ditinjau tim kami", "APPROVED": "disetujui, sedang diproses",
           "COMPLETED": "dana sudah dikembalikan", "REJECTED": "ditolak", "FAILED": "sedang ditinjau tim kami"},
    "en": {"PENDING_APPROVAL": "under review by our team", "APPROVED": "approved, being processed",
           "COMPLETED": "refunded", "REJECTED": "rejected", "FAILED": "under review by our team"},
}
REASON_LABELS = {
    "id": {"WRONG_ITEM": "barang salah kirim", "MISSING_ITEM": "barang kurang", "DAMAGED_ITEM": "barang rusak",
           "NOT_AS_DESCRIBED": "tidak sesuai deskripsi", "NOT_RECEIVED": "paket tidak diterima",
           "CANCELLATION": "pembatalan pesanan", "DUPLICATE_CHARGE": "tagihan ganda",
           "QUALITY_ISSUE": "tidak sesuai deskripsi"},
    "en": {"WRONG_ITEM": "wrong item", "MISSING_ITEM": "missing item", "DAMAGED_ITEM": "damaged item",
           "NOT_AS_DESCRIBED": "not as described", "NOT_RECEIVED": "package not received",
           "CANCELLATION": "order cancellation", "DUPLICATE_CHARGE": "duplicate charge",
           "QUALITY_ISSUE": "not as described"},
}
REASON_LABELS_FOOD = {
    "id": {"WRONG_ITEM": "menu salah", "MISSING_ITEM": "item kurang", "DAMAGED_ITEM": "makanan tumpah/rusak",
           "NOT_AS_DESCRIBED": "kualitas makanan", "NOT_RECEIVED": "pesanan tidak diterima"},
    "en": {"WRONG_ITEM": "wrong menu item", "MISSING_ITEM": "missing item", "DAMAGED_ITEM": "spilled or damaged food",
           "NOT_AS_DESCRIBED": "food quality", "NOT_RECEIVED": "order not received"},
}

ORDER_STATUS_LABELS = {
    "MARKET": {
        "id": {"AWAITING_PAYMENT": "Menunggu pembayaran", "PAID": "Menunggu diproses penjual",
               "PROCESSING": "Sedang dikemas", "SHIPPED": "Sedang dikirim", "DELIVERED": "Tiba di tujuan",
               "COMPLETED": "Selesai", "CANCELLED": "Dibatalkan"},
        "en": {"AWAITING_PAYMENT": "Awaiting payment", "PAID": "Waiting for the seller", "PROCESSING": "Being packed",
               "SHIPPED": "Shipped", "DELIVERED": "Delivered", "COMPLETED": "Completed", "CANCELLED": "Cancelled"},
    },
    "FOOD": {
        "id": {"AWAITING_PAYMENT": "Menunggu pembayaran", "PAID": "Menunggu konfirmasi restoran",
               "PROCESSING": "Pesanan sedang disiapkan", "SHIPPED": "Pesanan sedang diantar",
               "DELIVERED": "Pesanan tiba", "COMPLETED": "Selesai", "CANCELLED": "Dibatalkan"},
        "en": {"AWAITING_PAYMENT": "Awaiting payment", "PAID": "Waiting for the restaurant",
               "PROCESSING": "Being prepared", "SHIPPED": "On the way", "DELIVERED": "Delivered",
               "COMPLETED": "Completed", "CANCELLED": "Cancelled"},
    },
}
VERTICAL_LABELS = {"id": {"MARKET": "Belanja", "FOOD": "Makanan"}, "en": {"MARKET": "Shopping", "FOOD": "Food"}}
# Where a refund lands, by how the order was paid (COD and WALLET_CREDIT refunds go to the account balance).
REFUND_DESTINATIONS = {
    "id": {"EWALLET": "dompet digital Anda", "CARD": "kartu kredit/debit Anda", "BANK_TRANSFER": "rekening bank Anda",
           "COD": "saldo akun Anda", "WALLET_CREDIT": "saldo akun Anda", "ORIGINAL_PAYMENT": "metode pembayaran asal"},
    "en": {"EWALLET": "your e-wallet", "CARD": "your credit/debit card", "BANK_TRANSFER": "your bank account",
           "COD": "your account balance", "WALLET_CREDIT": "your account balance",
           "ORIGINAL_PAYMENT": "your original payment method"},
}
# Order timeline events (descriptions are stored in Indonesian; English replies name the event instead).
EVENT_LABELS = {
    "en": {"ORDER_CREATED": "order placed", "PAYMENT_CONFIRMED": "payment confirmed",
           "SELLER_PROCESSING": "the seller started packing", "SHIPPED": "handed to the courier",
           "IN_TRANSIT": "in transit", "OUT_FOR_DELIVERY": "out for delivery", "DELIVERED": "delivered",
           "COMPLETED": "completed", "CANCELLED": "cancelled", "REFUND_ISSUED": "refund issued",
           "DELIVERY_FAILED": "delivery attempt failed", "RESTAURANT_ACCEPTED": "the restaurant accepted the order",
           "DRIVER_ASSIGNED": "a driver was assigned", "PICKED_UP": "the driver picked up the order"},
}


def refund_destination(method: str | None, payment_method: str | None, lang: str) -> str:
    table = REFUND_DESTINATIONS[_lang(lang)]
    if method == "WALLET_CREDIT" or payment_method == "COD":
        return table["WALLET_CREDIT"]
    return table.get(payment_method or "", table["ORIGINAL_PAYMENT"])


_HUB_RX = re.compile(r"\b(?:hub|gudang|pusat sortir|sorting center)\s+([A-Z][\w .'-]{2,60}?)\s*\.?$")


def event_text(event_type: str | None, description: str | None, lang: str) -> str:
    """The latest tracking update in the reply language. Indonesian replies use the courier's own description; English
    replies use the event label, plus the hub when the description names one ("in transit (Jakarta Selatan hub)")."""
    if _lang(lang) == "en":
        label = EVENT_LABELS["en"].get(event_type or "")
        if not label:
            return description or ""
        hub = _HUB_RX.search(description or "")
        return f"{label} ({hub.group(1).strip()} hub)" if hub else label
    return description or ""


_MONTHS = {"id": ("Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"),
           "en": ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")}


def _lang(lang: str) -> str:
    return lang if lang in ("id", "en") else "id"


def _wib(iso: str | datetime | None) -> datetime | None:
    if not iso:
        return None
    dt = iso if isinstance(iso, datetime) else datetime.fromisoformat(iso)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC) + WIB


def wib_time(iso: str | datetime | None) -> str:
    dt = _wib(iso)
    return dt.strftime("%H:%M WIB") if dt else "-"


def wib_date(iso: str | datetime | None, lang: str, *, relative: bool = True) -> str:
    """"besok (8 Okt)" / "8 Okt" — the day of an estimated arrival or delivery in Jakarta time."""
    dt = _wib(iso)
    if dt is None:
        return "-"
    lang = _lang(lang)
    label = f"{dt.day} {_MONTHS[lang][dt.month - 1]}"
    if not relative:
        return label
    days = (dt.date() - (datetime.now(UTC) + WIB).date()).days
    words = {"id": {0: "hari ini", 1: "besok", -1: "kemarin"}, "en": {0: "today", 1: "tomorrow", -1: "yesterday"}}
    return f"{words[lang][days]} ({label})" if days in words[lang] else label


def wib_datetime(iso: str | datetime | None, lang: str) -> str:
    dt = _wib(iso)
    if dt is None:
        return "-"
    return f"{wib_date(iso, lang, relative=False)} {dt.strftime('%H:%M')} WIB"


def order_status_label(status: str, lang: str, vertical: str = "MARKET") -> str:
    table = ORDER_STATUS_LABELS.get(vertical, ORDER_STATUS_LABELS["MARKET"])[_lang(lang)]
    return table.get(status, status.replace("_", " ").lower())


def refund_status_label(status: str | None, lang: str) -> str:
    return REFUND_STATUS_LABELS[_lang(lang)].get(status or "", (status or "-").replace("_", " ").lower())


def reason_label(reason: str | None, lang: str, vertical: str = "MARKET") -> str:
    lang = _lang(lang)
    if vertical == "FOOD" and reason in REASON_LABELS_FOOD[lang]:
        return REASON_LABELS_FOOD[lang][reason]
    return REASON_LABELS[lang].get(reason or "", (reason or "").replace("_", " ").lower())


def cancel_reason_label(code: str, lang: str, vertical: str = "MARKET") -> str:
    lang = _lang(lang)
    if vertical == "FOOD" and code in CANCEL_REASON_LABELS_FOOD[lang]:
        return CANCEL_REASON_LABELS_FOOD[lang][code]
    return CANCEL_REASON_LABELS[lang].get(code, code.replace("_", " ").lower())


def refund_timing(method: str | None, payment_method: str | None, lang: str) -> str:
    """When the money arrives (refund policy §8.2): e-wallet & saldo instant–1×24 h, VA 1–3, card 3–7 working days."""
    lang = _lang(lang)
    if method == "WALLET_CREDIT" or payment_method == "COD":
        return ("Saldo akun bisa langsung digunakan." if lang == "id" else "The account balance is available right "
                                                                           "away.")
    texts = {
        "EWALLET": ("Dana masuk ke dompet digital Anda secara instan, paling lambat 1x24 jam.",
                    "The money reaches your e-wallet instantly, at the latest within 24 hours."),
        "BANK_TRANSFER": ("Dana masuk ke rekening bank Anda dalam 1–3 hari kerja.",
                          "The money reaches your bank account within 1–3 business days."),
        "CARD": ("Dana kembali ke kartu Anda dalam 3–7 hari kerja, tergantung bank penerbit.",
                 "The money returns to your card within 3–7 business days, depending on your bank."),
    }
    default = ("Dana biasanya masuk dalam 1–3 hari kerja, tergantung metode pembayaran.",
               "Funds usually arrive within 1–3 business days depending on the payment method.")
    pair = texts.get(payment_method or "", default)
    return pair[0] if lang == "id" else pair[1]


def response_time_label(minutes: int, lang: str) -> str:
    if minutes >= 1440:
        return "1x24 jam" if _lang(lang) == "id" else "24 hours"
    if minutes >= 60:
        hours = minutes // 60
        return f"±{hours} jam" if _lang(lang) == "id" else f"about {hours} hour{'s' if hours > 1 else ''}"
    return f"±{minutes} menit" if _lang(lang) == "id" else f"about {minutes} minutes"


def handoff_notice(lang: str, *, case_reference: str | None, priority: str, response_minutes: int,
                   hours: tuple[int, int] = (6, 24), now: datetime | None = None) -> str:
    """The single message that closes every escalation: case number, expected response time, CS hours."""
    lang = _lang(lang)
    start, end = hours
    span = f"{start:02d}.00–{end:02d}.00 WIB"
    local = (now or datetime.now(UTC)).astimezone(UTC) + WIB
    in_hours = start <= local.hour < end
    ref = f" **{case_reference}**" if case_reference else ""
    eta = response_time_label(response_minutes, lang)
    if lang == "id":
        text = (f"Kasus Anda{ref} sudah saya teruskan ke tim customer service bersama ringkasan percakapan dan "
                f"pesanan Anda, jadi Anda tidak perlu menjelaskan dari awal. ")
        if priority == "urgent":
            text += f"Kasus mendesak seperti ini ditangani 24 jam; perkiraan respons {eta}."
        elif in_hours:
            text += f"Perkiraan respons {eta} (agen bertugas setiap hari pukul {span})."
        else:
            text += f"Saat ini di luar jam kerja agen ({span}); agen akan membalas mulai pukul {start:02d}.00 WIB."
        return text + " Balasan akan muncul di percakapan ini."
    text = ("I've passed your case" + (f" ({ref.strip()})" if ref else "") + " to our customer service team with a "
            "summary of this chat and your order, so you won't need to explain it again. ")
    if priority == "urgent":
        text += f"Urgent cases like this are handled around the clock; expected response {eta}."
    elif in_hours:
        text += f"Expected response: {eta} (agents work every day {span})."
    else:
        text += f"Our agents are offline right now ({span}); they will reply from {start:02d}.00 WIB."
    return text + " Their reply will appear in this chat."


T: dict[str, dict[str, str]] = {
    "greeting": {
        "id": "Halo {name}! 👋 Saya asisten AI customer service. Saya bisa bantu lacak pesanan Belanja maupun Makanan, "
              "komplain dan refund, pembatalan, pembayaran, serta voucher. Ada yang bisa saya bantu?",
        "en": "Hi {name}! 👋 I'm the AI customer service assistant. I can track your Shopping and Food orders and help "
              "with complaints and refunds, cancellations, payments and vouchers. How can I help?",
    },
    "thanks": {
        "id": "Sama-sama, {name}! Kalau ada kendala lain, saya siap membantu.",
        "en": "You're welcome, {name}! Let me know if there's anything else.",
    },
    "pending_photo": {
        "id": "Baik, saya tunggu fotonya ya. Kirim foto {items} melalui tombol lampiran 📎, lalu klaim Anda saya "
              "lanjutkan.",
        "en": "Sure, I'll wait for the photo. Send a photo of {items} with the attachment button 📎 and I'll continue "
              "your claim.",
    },
    "pending_item": {
        "id": "Baik. Kalau sudah siap, pilih item yang bermasalah dari pesanan {order_id} di bawah ini.",
        "en": "Sure. When you're ready, pick the item from order {order_id} that had the problem below.",
    },
    "pending_confirm": {
        "id": "Baik. Kalau ingin melanjutkan, pilih salah satu tombol di bawah ini untuk pesanan {order_id}.",
        "en": "Sure. To continue, pick one of the buttons below for order {order_id}.",
    },
    "faq_answer": {
        "id": "Berikut informasi dari **{title}** (versi {version}):\n\n{excerpt} [{ref}]{order_hint}",
        "en": "Here's what **{title}** (version {version}) says:\n\n{excerpt} [{ref}]{order_hint}",
    },
    "faq_not_found": {
        "id": "Maaf, saya belum menemukan informasi resmi tentang hal tersebut di basis pengetahuan kami. Agar tidak "
              "memberikan informasi yang keliru, saya bisa menghubungkan Anda dengan tim customer service.{order_hint}",
        "en": "Sorry, I couldn't find official information about that in our knowledge base. Rather than guess, I can "
              "connect you with our customer service team.{order_hint}",
    },
    "knowledge_unavailable": {
        "id": "Maaf, sistem informasi kebijakan kami sedang mengalami gangguan sehingga saya belum bisa memastikan "
              "jawabannya. Silakan coba lagi sebentar lagi, atau saya hubungkan dengan tim customer service.",
        "en": "Sorry, our policy information system is having trouble right now, so I can't confirm the answer. Please "
              "try again shortly, or I can connect you with our customer service team.",
    },
    "ask_order": {
        "id": "Pesanan yang mana yang Anda maksud? Silakan pilih salah satu di bawah ini.{more}",
        "en": "Which order do you mean? Please pick one below.{more}",
    },
    "ask_order_complaint": {
        "id": "{empathy}Pesanan mana yang bermasalah? Pilih salah satu di bawah ini, nanti saya bantu cek dan proses "
              "komplainnya.{more} Kalau lebih nyaman, Anda juga bisa langsung bicara dengan tim customer service.",
        "en": "{empathy}Which order had the problem? Pick one below and I'll check it and handle the complaint.{more} If "
              "you prefer, you can also talk to our customer service team right away.",
    },
    "no_orders_vertical": {
        "id": "Saya tidak menemukan pesanan **{service}** di akun Anda. Pesanan mana yang Anda maksud? Pilih di bawah "
              "ini atau ketik nomor pesanannya.",
        "en": "I couldn't find any **{service}** orders on your account. Which order do you mean? Pick one below or "
              "type the order number.",
    },
    "order_not_found": {
        "id": "Saya tidak menemukan pesanan **{order_id}** di akun Anda. Mohon periksa kembali nomornya, atau pilih "
              "salah satu pesanan terakhir Anda di bawah ini.",
        "en": "I couldn't find order **{order_id}** on your account. Please check the number, or pick one of your "
              "recent orders below.",
    },
    "no_orders": {
        "id": "Saya tidak menemukan pesanan di akun Anda.",
        "en": "I couldn't find any orders on your account.",
    },
    "no_active_orders": {
        "id": "Saat ini tidak ada pesanan Anda yang sedang berjalan. Berikut pesanan terakhir Anda.",
        "en": "You don't have any orders in progress right now. Here are your latest orders.",
    },
    "no_cancellable_orders": {
        "id": "Saat ini tidak ada pesanan yang masih bisa dibatalkan. Pesanan yang sudah dikirim tidak bisa "
              "dibatalkan, tetapi saya bisa membantu melacaknya atau mengajukan komplain setelah tiba.",
        "en": "None of your orders can be cancelled right now. Orders that have shipped can't be cancelled, but I can "
              "track them or help with a complaint once they arrive.",
    },
    # --- order status -------------------------------------------------------------------------------------
    "order_status": {
        "id": "Pesanan **{order_id}** dari {merchant} saat ini berstatus **{status_label}**.{detail}",
        "en": "Order **{order_id}** from {merchant} is currently **{status_label}**.{detail}",
    },
    "order_status_late": {
        "id": "Pesanan **{order_id}** dari {merchant} masih **{status_label}** dan sudah melewati estimasi tiba "
              "{late}.{detail} Mohon maaf atas keterlambatannya. {advice}",
        "en": "Order **{order_id}** from {merchant} is still **{status_label}** and is past its estimated arrival "
              "{late}.{detail} Sorry for the delay. {advice}",
    },
    "order_delivered": {
        "id": "Pesanan **{order_id}** dari {merchant} tercatat **{status_label}** pada {delivered}{recipient}. Jika "
              "Anda belum menerimanya atau ada masalah dengan isinya, beri tahu saya dan saya bantu periksa.",
        "en": "Order **{order_id}** from {merchant} was marked **{status_label}** on {delivered}{recipient}. If you "
              "haven't received it or something is wrong with it, let me know and I'll look into it.",
    },
    "order_completed": {
        "id": "Pesanan **{order_id}** dari {merchant} sudah **Selesai** (tiba {delivered}).",
        "en": "Order **{order_id}** from {merchant} is **Completed** (delivered {delivered}).",
    },
    "order_cancelled": {
        "id": "Pesanan **{order_id}** sudah dibatalkan.{refund_line}",
        "en": "Order **{order_id}** has been cancelled.{refund_line}",
    },
    "order_in_progress": {
        "id": "Pesanan **{order_id}** belum tiba: saat ini statusnya **{status_label}**{eta_line}. Klaim pesanan "
              "tidak diterima baru bisa diajukan setelah pesanan ditandai tiba, atau jika sudah sangat terlambat dari "
              "estimasi.",
        "en": "Order **{order_id}** hasn't arrived yet: it's currently **{status_label}**{eta_line}. A not-received "
              "claim is possible once it's marked delivered, or if it is very late.",
    },
    "late_escalation": {
        "id": "Mohon maaf, paket **{order_id}** sudah lewat {late} dari estimasi tiba dan pelacakannya belum bergerak. "
              "Tim kami akan menginvestigasi paket ini bersama {courier}; jika paket dinyatakan hilang, dana "
              "dikembalikan penuh.",
        "en": "Sorry, package **{order_id}** is {late} past its estimated arrival and tracking hasn't moved. Our team "
              "will investigate it with {courier}; if the package is confirmed lost, you get a full refund.",
    },
    "late_escalation_food": {
        "id": "Mohon maaf, pesanan **{order_id}** dari {merchant} sudah terlambat sekitar {minutes} menit dari "
              "estimasi. Tim kami akan segera menghubungi driver dan restoran untuk menyelesaikannya.",
        "en": "Sorry, order **{order_id}** from {merchant} is about {minutes} minutes late. Our team will contact the "
              "driver and the restaurant right away to sort it out.",
    },
    # --- not received: confirmation step ---------------------------------------------------------------------
    "confirm_not_received": {
        "id": "Pesanan **{order_id}** dari {merchant} tercatat tiba pada {delivered}{recipient}. Kalau pesanan ini "
              "memang tidak Anda terima, saya bisa ajukan refund **{amount}** ({scope}) ke {method_label}. Apakah ini "
              "pesanan yang Anda maksud?",
        "en": "Order **{order_id}** from {merchant} was marked delivered on {delivered}{recipient}. If you really "
              "didn't receive it, I can file a refund of **{amount}** ({scope}) to {method_label}. Is this the order "
              "you mean?",
    },
    "confirm_not_received_review": {
        "id": "Pesanan **{order_id}** dari {merchant} tercatat tiba pada {delivered}{recipient}. Kalau pesanan ini "
              "memang tidak Anda terima, saya teruskan ke tim customer service untuk diperiksa dan diputuskan. Apakah "
              "ini pesanan yang Anda maksud?",
        "en": "Order **{order_id}** from {merchant} was marked delivered on {delivered}{recipient}. If you really "
              "didn't receive it, I'll pass it to our customer service team to check and decide. Is this the order "
              "you mean?",
    },
    "not_received_declined": {
        "id": "Baik, pesanan {order_id} tidak saya proses. Pesanan mana yang belum Anda terima?",
        "en": "Okay, I won't file anything for order {order_id}. Which order haven't you received?",
    },
    # --- refunds -----------------------------------------------------------------------------------------------
    "refund_completed": {
        "id": "Refund sebesar **{amount}** untuk {claim} di pesanan {order_id} sudah berhasil diproses ke "
              "{method_label}. {timing}",
        "en": "A refund of **{amount}** for {claim} on order {order_id} has been processed to {method_label}. {timing}",
    },
    "refund_replayed": {
        "id": "Klaim ini sudah diproses sebelumnya: refund **{amount}** untuk pesanan {order_id}, status "
              "**{refund_status}**. Tidak ada refund baru yang dibuat.",
        "en": "This claim was already processed: a refund of **{amount}** for order {order_id}, status "
              "**{refund_status}**. No new refund was created.",
    },
    "refund_already": {
        "id": "Pesanan {order_id} sudah memiliki refund sebesar {amount} dengan status **{refund_status}**, jadi tidak "
              "ada refund baru yang dibuat.",
        "en": "Order {order_id} already has a refund of {amount} with status **{refund_status}**, so no new refund was "
              "created.",
    },
    "refund_item_already": {
        "id": "{items} di pesanan {order_id} sudah pernah diklaim (refund {amount}, status **{refund_status}**), jadi "
              "tidak bisa diklaim lagi.{more}",
        "en": "{items} on order {order_id} has already been claimed (refund {amount}, status **{refund_status}**), so "
              "it can't be claimed again.{more}",
    },
    "refund_claim_limit": {
        "id": "Pesanan {order_id} sudah mencapai batas {limit} klaim per pesanan sesuai kebijakan, jadi klaim baru "
              "tidak bisa saya proses otomatis. Saya bisa meneruskannya ke tim customer service untuk ditinjau.",
        "en": "Order {order_id} has reached the policy limit of {limit} claims per order, so I can't file a new one "
              "automatically. I can pass it to our customer service team for review.",
    },
    "refund_invalid_quantity": {
        "id": "Jumlah yang diklaim melebihi jumlah yang masih bisa diklaim: {details}. Mohon periksa kembali "
              "jumlahnya.",
        "en": "The claimed quantity is more than what can still be claimed: {details}. Please check the quantity.",
    },
    "refund_item_not_found": {
        "id": "Item yang dipilih tidak ada di pesanan {order_id}. Silakan pilih item dari pesanan ini di bawah.",
        "en": "The selected item isn't part of order {order_id}. Please pick an item from this order below.",
    },
    "refund_outside_window": {
        "id": "Mohon maaf, batas waktu komplain untuk pesanan {order_id} sesuai kebijakan sudah lewat ({window}), "
              "sehingga tidak bisa saya proses otomatis. Jika Anda ingin mengajukan banding, saya bisa meneruskannya "
              "ke tim customer service.",
        "en": "Sorry, the complaint window for order {order_id} under our policy has passed ({window}), so I can't "
              "process it automatically. If you'd like to appeal, I can pass it to our customer service team.",
    },
    "refund_not_eligible": {
        "id": "Mohon maaf, pengajuan untuk pesanan {order_id} belum memenuhi kebijakan refund, sehingga tidak bisa "
              "saya proses otomatis. Saya bisa meneruskannya ke tim customer service untuk ditinjau.",
        "en": "Sorry, the request for order {order_id} doesn't meet the refund policy, so I can't process it "
              "automatically. I can pass it to our customer service team for review.",
    },
    "refund_order_completed": {
        "id": "Pesanan {order_id} sudah **Selesai**, jadi komplain baru tidak bisa diajukan lagi. Untuk kerusakan "
              "produk, Anda masih bisa memakai garansi resmi atau garansi toko jika ada. Kalau Anda ingin mengajukan "
              "banding, saya bisa meneruskannya ke tim customer service.",
        "en": "Order {order_id} is already **Completed**, so a new complaint can't be filed. For a faulty product you "
              "can still use the official or store warranty if there is one. If you'd like to appeal, I can pass it to "
              "our customer service team.",
    },
    "refund_order_completed_food": {
        "id": "Pesanan {order_id} sudah **Selesai**, jadi komplain baru tidak bisa diajukan lagi. Kalau Anda ingin "
              "mengajukan banding, saya bisa meneruskannya ke tim customer service.",
        "en": "Order {order_id} is already **Completed**, so a new complaint can't be filed. If you'd like to appeal, "
              "I can pass it to our customer service team.",
    },
    "refund_not_delivered": {
        "id": "Pesanan {order_id} masih **{status_label}**. Komplain barang salah, kurang, rusak, atau tidak sesuai "
              "bisa diajukan setelah pesanan tiba.",
        "en": "Order {order_id} is still **{status_label}**. Wrong, missing, damaged or not-as-described items can be "
              "claimed once the order has arrived.",
    },
    "refund_not_delivered_food": {
        "id": "Pesanan {order_id} masih **{status_label}**. Komplain menu salah, item kurang, makanan tumpah, atau "
              "kualitas makanan bisa diajukan setelah pesanan tiba.",
        "en": "Order {order_id} is still **{status_label}**. Wrong or missing items, spills or food quality issues can "
              "be reported once the order has arrived.",
    },
    "refund_order_cancelled": {
        "id": "Pesanan {order_id} sudah dibatalkan; pengembalian dana untuk pembatalan diproses otomatis ke metode "
              "pembayaran asal.",
        "en": "Order {order_id} was cancelled; cancellation refunds go back to the original payment method "
              "automatically.",
    },
    "ask_item": {
        "id": "Item mana dari pesanan {order_id} yang bermasalah? Pilih di bawah ini.",
        "en": "Which item from order {order_id} had the problem? Pick it below.",
    },
    "item_not_on_order": {
        "id": "Saya tidak menemukan **{items}** di pesanan {order_id} ({merchant}). Item mana yang bermasalah? "
              "Pilih di bawah ini, atau sebutkan nomor pesanannya jika yang Anda maksud pesanan lain.",
        "en": "I couldn't find **{items}** in order {order_id} ({merchant}). Which item had the problem? Pick it "
              "below, or tell me the order number if you meant a different order.",
    },
    "ask_photo": {
        "id": "Klaim {claim} senilai **{amount}** perlu bukti foto (wajib untuk klaim di atas {photo_limit}). Silakan "
              "kirim foto {thing} yang Anda terima melalui tombol lampiran 📎, lalu saya lanjutkan prosesnya.",
        "en": "The claim for {claim} worth **{amount}** needs a photo (required for claims above {photo_limit}). "
              "Please send a photo of {thing} you received with the attachment button 📎 and I'll continue.",
    },
    "no_photo_offer": {
        "id": "Tidak apa-apa. Tanpa foto, klaim {claim} perlu ditinjau oleh tim customer service. Mau saya teruskan "
              "sekarang? Jika fotonya ternyata ada, Anda tetap bisa mengirimnya di sini.",
        "en": "No problem. Without a photo, the claim for {claim} needs a review by our customer service team. Shall I "
              "pass it on now? If you find a photo, you can still send it here.",
    },
    "ask_refund_reason": {
        "id": "{empathy}Boleh ceritakan kendala pada pesanan {order_id}? Pilih salah satu di bawah ini.",
        "en": "{empathy}Could you tell me what went wrong with order {order_id}? Pick one below.",
    },
    "refund_in_progress_options": {
        "id": "Pesanan {order_id} masih **{status_label}**, jadi belum ada yang perlu di-refund. Jika Anda ingin "
              "membatalkannya, saya bisa cek apakah pembatalan masih memungkinkan.",
        "en": "Order {order_id} is still **{status_label}**, so there's nothing to refund yet. If you'd like to cancel "
              "it, I can check whether that's still possible.",
    },
    "refund_status": {
        "id": "Berikut status refund Anda:\n\n{lines}",
        "en": "Here's the status of your refunds:\n\n{lines}",
    },
    "refund_status_none": {
        "id": "Saya tidak menemukan refund untuk {scope}.",
        "en": "I couldn't find any refunds for {scope}.",
    },
    "review_not_received": {
        "id": "Terima kasih sudah memberi tahu kami. Menurut data kami, pesanan {order_id} tercatat tiba pada "
              "{delivered}. Karena Anda menyampaikan belum menerimanya, kasus ini perlu pemeriksaan tambahan oleh tim "
              "kami.",
        "en": "Thanks for letting us know. Our records show order {order_id} was marked delivered on {delivered}. "
              "Since you haven't received it, this case needs an additional review by our team.",
    },
    "review_refund": {
        "id": "Terima kasih atas informasinya. Klaim {claim} untuk pesanan {order_id} memerlukan pemeriksaan tambahan "
              "oleh tim kami sebelum diputuskan.",
        "en": "Thanks for the details. The claim for {claim} on order {order_id} needs an additional review by our "
              "team before a decision.",
    },
    # --- cancellation ------------------------------------------------------------------------------------------
    "cancel_confirm": {
        "id": "Pesanan **{order_id}** ({merchant}, {total}) masih bisa dibatalkan.{refund_line} Apakah Anda yakin "
              "ingin membatalkan pesanan ini?",
        "en": "Order **{order_id}** ({merchant}, {total}) can still be cancelled.{refund_line} Are you sure you want "
              "to cancel it?",
    },
    "cancel_done": {
        "id": "Pesanan **{order_id}** berhasil dibatalkan.{refund_line}",
        "en": "Order **{order_id}** has been cancelled.{refund_line}",
    },
    "cancel_declined": {
        "id": "Baik, pesanan {order_id} tidak jadi dibatalkan.",
        "en": "Okay, order {order_id} will not be cancelled.",
    },
    "cancel_not_allowed": {
        "id": "Mohon maaf, pesanan **{order_id}** sudah tidak bisa dibatalkan karena {reason_label}.{advice}",
        "en": "Sorry, order **{order_id}** can no longer be cancelled because {reason_label}.{advice}",
    },
    "cancel_already": {
        "id": "Pesanan {order_id} sudah dibatalkan sebelumnya.",
        "en": "Order {order_id} was already cancelled.",
    },
    # --- payments & vouchers ---------------------------------------------------------------------------------
    "duplicate_reversed": {
        "id": "Saya menemukan tagihan ganda sebesar **{amount}** untuk pesanan {order_id}. Tagihan ganda tersebut "
              "sudah berhasil dikembalikan ke {method_label}. {timing}",
        "en": "I found a duplicate charge of **{amount}** for order {order_id}. It has been refunded to "
              "{method_label}. {timing}",
    },
    "duplicate_not_found": {
        "id": "Saya sudah memeriksa transaksi Anda dan belum menemukan tagihan ganda yang terkonfirmasi. Terkadang "
              "saldo tertahan sementara oleh penyedia pembayaran dan kembali otomatis dalam 1x24 jam. Dua pesanan "
              "dengan nominal sama juga bukan tagihan ganda. Jika Anda melihat dua potongan untuk satu pesanan di "
              "mutasi, saya bisa meneruskannya ke tim pembayaran.",
        "en": "I checked your transactions and didn't find a confirmed duplicate charge. Sometimes a temporary hold is "
              "released automatically within 24 hours, and two orders with the same amount aren't a duplicate. If you "
              "see two deductions for one order on your statement, I can pass this to our payments team.",
    },
    "voucher_invalid": {
        "id": "Voucher **{code}** tidak dapat digunakan karena {condition_label}. {detail}",
        "en": "Voucher **{code}** couldn't be used because {condition_label}. {detail}",
    },
    "voucher_valid": {
        "id": "Voucher **{code}** memenuhi semua syarat yang bisa saya periksa. Silakan coba pasang ulang saat "
              "checkout; jika masih gagal, saya bisa meneruskannya ke tim customer service.",
        "en": "Voucher **{code}** meets every condition I can check. Please try applying it again at checkout; if it "
              "still fails, I can pass it to our customer service team.",
    },
    "voucher_not_found": {
        "id": "Kode voucher **{code}** tidak ditemukan. Mohon periksa kembali penulisannya.",
        "en": "Voucher code **{code}** doesn't exist. Please double-check the spelling.",
    },
    "voucher_ask_code": {
        "id": "Boleh sebutkan kode voucher yang ingin Anda gunakan?",
        "en": "Which voucher code are you trying to use?",
    },
    # --- escalations & small talk ------------------------------------------------------------------------------
    "complaint_escalation": {
        "id": "Mohon maaf atas pengalaman Anda sebelumnya. Saya melihat ada {count} laporan sebelumnya di akun "
              "Anda{open_line}. Kasus Anda saya prioritaskan.",
        "en": "I'm sorry about your previous experience. I can see {count} earlier reports on your account{open_line}. "
              "I'm prioritising your case.",
    },
    "handoff_human": {"id": "", "en": ""},  # the handoff notice says everything
    "account_security": {
        "id": "Demi keamanan akun Anda, **jangan bagikan kode OTP, kata sandi, atau PIN** kepada siapa pun, termasuk "
              "pihak yang mengaku dari kami. Tim keamanan akun kami akan segera menangani laporan Anda.",
        "en": "For your account's safety, **never share your OTP, password or PIN** with anyone, including people "
              "claiming to be from us. Our account security team will handle your report right away.",
    },
    "safety": {
        "id": "Kami sangat menyesal mendengar hal ini. Keselamatan Anda adalah prioritas kami. Jika ini keadaan "
              "darurat, segera hubungi 112.{advice}",
        "en": "We're very sorry to hear this. Your safety is our priority. If this is an emergency, please call 112 "
              "right away.{advice}",
    },
    "legal": {
        "id": "Kami memahami kekecewaan Anda dan menanggapi laporan ini dengan serius. Kasus Anda saya prioritaskan "
              "dan teruskan ke tim khusus kami agar bisa diselesaikan secepatnya.",
        "en": "We understand your frustration and take this report seriously. I'm prioritising your case and passing "
              "it to our specialist team so it can be resolved as quickly as possible.",
    },
    "tool_failure": {
        "id": "Maaf, saya belum berhasil menyelesaikan permintaan Anda karena kendala sistem. Tidak ada perubahan yang "
              "dilakukan pada pesanan atau saldo Anda.",
        "en": "Sorry, I couldn't complete your request because of a system issue. Nothing was changed on your order or "
              "balance.",
    },
    "ai_unavailable": {
        "id": "Maaf, asisten AI sedang mengalami gangguan.",
        "en": "Sorry, the AI assistant is having trouble right now.",
    },
    "general_fallback": {
        "id": "Maaf, saya belum sepenuhnya memahami permintaan Anda. Saya bisa membantu lacak pesanan Belanja dan "
              "Makanan, komplain dan refund, pembatalan, pembayaran, serta voucher. Boleh dijelaskan sedikit lebih "
              "detail?",
        "en": "Sorry, I didn't fully understand. I can track Shopping and Food orders and help with complaints and "
              "refunds, cancellations, payments and vouchers. Could you tell me a bit more?",
    },
    "prewritten": {"id": "{text}", "en": "{text}"},
}


class _SafeDict(dict):
    def __missing__(self, key: str) -> str:
        return ""


def render(key: str, lang: str, vars: dict[str, Any] | None = None) -> str:
    tpl = T.get(key, T["general_fallback"])[_lang(lang)]
    return tpl.format_map(_SafeDict(vars or {})).strip()


# Backward-compatible names (older imports): the agent now uses ``handoff_notice`` and ``refund_timing``.
HANDOFF_NOTICE = {
    "id": "Kasus Anda sudah saya teruskan ke tim customer service bersama ringkasan percakapan dan pesanan Anda, jadi "
          "Anda tidak perlu menjelaskan dari awal. Balasan akan muncul di percakapan ini.",
    "en": "I've passed your case to our customer service team with a summary of this chat and your order, so you won't "
          "need to explain it again. Their reply will appear in this chat.",
}
REFUND_TIMING = {
    "id": {"ORIGINAL_PAYMENT": "Dana biasanya masuk dalam 1–3 hari kerja, tergantung metode pembayaran.",
           "WALLET_CREDIT": "Saldo akun bisa langsung digunakan."},
    "en": {"ORIGINAL_PAYMENT": "Funds usually arrive within 1–3 business days depending on the payment method.",
           "WALLET_CREDIT": "The account balance is available right away."},
}
