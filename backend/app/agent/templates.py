"""Deterministic customer-facing templates (Indonesian + English).

Used when Gemini is unavailable, when its output fails a post-guard, and for messages whose wording
must be exact (handoff notice, security guidance). Every template renders only verified values.
"""

from __future__ import annotations

from typing import Any

HANDOFF_NOTICE = {
    "id": "Saya perlu meneruskan kasus ini ke tim customer service agar dapat diperiksa lebih lanjut. Saya sudah "
          "menyertakan detail percakapan dan pesanan Anda, jadi Anda tidak perlu menjelaskan semuanya dari awal.",
    "en": "I need to pass this case to our customer service team so it can be reviewed further. I've included your "
          "conversation and order details, so you won't need to explain everything again.",
}

CONDITION_LABELS = {
    "id": {
        "ACTIVE": "voucher tersebut sudah tidak aktif",
        "NOT_STARTED": "periode voucher belum dimulai",
        "EXPIRED": "masa berlaku voucher sudah berakhir",
        "MIN_SPEND": "total belanja belum mencapai minimum pembelian",
        "MERCHANT": "voucher hanya berlaku di merchant tertentu",
        "PAYMENT_METHOD": "voucher hanya berlaku untuk metode pembayaran tertentu",
        "NEW_USER_ONLY": "voucher khusus untuk pesanan pertama pengguna baru",
        "USAGE_LIMIT": "batas penggunaan voucher untuk akun Anda sudah tercapai",
        "QUOTA": "kuota promo sudah habis",
    },
    "en": {
        "ACTIVE": "the voucher is no longer active",
        "NOT_STARTED": "the voucher period hasn't started yet",
        "EXPIRED": "the voucher has expired",
        "MIN_SPEND": "the order didn't reach the minimum spend",
        "MERCHANT": "the voucher is only valid at participating merchants",
        "PAYMENT_METHOD": "the voucher is only valid for specific payment methods",
        "NEW_USER_ONLY": "the voucher is only for a new user's first order",
        "USAGE_LIMIT": "you've reached the usage limit for this voucher",
        "QUOTA": "the promotion quota has run out",
    },
}

CANCEL_REASON_LABELS = {
    "id": {"MERCHANT_PREPARING": "restoran sudah mulai menyiapkan pesanan",
           "NOT_CANCELLABLE_PICKED_UP": "pesanan sudah diambil oleh kurir",
           "NOT_CANCELLABLE_DELIVERING": "pesanan sedang dalam perjalanan",
           "NOT_CANCELLABLE_DELIVERED": "pesanan sudah diantar"},
    "en": {"MERCHANT_PREPARING": "the restaurant has already started preparing it",
           "NOT_CANCELLABLE_PICKED_UP": "the courier has already picked it up",
           "NOT_CANCELLABLE_DELIVERING": "it is already on the way",
           "NOT_CANCELLABLE_DELIVERED": "it has already been delivered"},
}

METHOD_LABELS = {
    "id": {"ORIGINAL_PAYMENT": "metode pembayaran asal", "WALLET_CREDIT": "saldo akun Anda"},
    "en": {"ORIGINAL_PAYMENT": "your original payment method", "WALLET_CREDIT": "your account balance"},
}

T: dict[str, dict[str, str]] = {
    "greeting": {
        "id": "Halo {name}! 👋 Saya asisten AI customer service. Saya bisa bantu cek status pesanan, refund, "
              "pembatalan, pembayaran, dan voucher. Ada yang bisa saya bantu?",
        "en": "Hi {name}! 👋 I'm the AI customer service assistant. I can help with order status, refunds, "
              "cancellations, payments and vouchers. How can I help?",
    },
    "thanks": {
        "id": "Sama-sama, {name}! Kalau ada kendala lain, saya siap membantu.",
        "en": "You're welcome, {name}! Let me know if there's anything else.",
    },
    "faq_answer": {
        "id": "Berikut informasi dari **{title}** (versi {version}):\n\n{excerpt} [{ref}]",
        "en": "Here's what **{title}** (version {version}) says:\n\n{excerpt} [{ref}]",
    },
    "faq_not_found": {
        "id": "Maaf, saya belum menemukan informasi resmi tentang hal tersebut di basis pengetahuan kami. Agar tidak "
              "memberikan informasi yang keliru, saya bisa menghubungkan Anda dengan tim customer service.",
        "en": "Sorry, I couldn't find official information about that in our knowledge base. Rather than guess, I can "
              "connect you with our customer service team.",
    },
    "knowledge_unavailable": {
        "id": "Maaf, sistem informasi kebijakan kami sedang mengalami gangguan sehingga saya belum bisa memastikan "
              "jawabannya. Silakan coba lagi sebentar lagi, atau saya hubungkan dengan tim customer service.",
        "en": "Sorry, our policy information system is having trouble right now, so I can't confirm the answer. "
              "Please try again shortly, or I can connect you with our customer service team.",
    },
    "ask_order": {
        "id": "Pesanan yang mana yang Anda maksud? Silakan pilih salah satu di bawah ini.",
        "en": "Which order do you mean? Please pick one below.",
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
        "id": "Saat ini tidak ada pesanan Anda yang sedang berjalan.",
        "en": "You don't have any orders in progress right now.",
    },
    "order_status": {
        "id": "Pesanan **{order_id}** dari {merchant} saat ini **{status_label}**.{eta_line}{courier_line}",
        "en": "Order **{order_id}** from {merchant} is currently **{status_label}**.{eta_line}{courier_line}",
    },
    "order_status_late": {
        "id": "Pesanan **{order_id}** dari {merchant} saat ini **{status_label}** dan terlambat sekitar {minutes} "
              "menit dari estimasi ({eta}). Mohon maaf atas keterlambatannya.{courier_line}",
        "en": "Order **{order_id}** from {merchant} is **{status_label}** and running about {minutes} minutes behind "
              "the estimate ({eta}). Sorry for the delay.{courier_line}",
    },
    "order_delivered": {
        "id": "Pesanan **{order_id}** dari {merchant} tercatat **sudah diantar** pada {delivered}. Jika Anda belum "
              "menerimanya, beri tahu saya dan saya bantu periksa.",
        "en": "Order **{order_id}** from {merchant} was marked **delivered** at {delivered}. If you haven't received "
              "it, let me know and I'll look into it.",
    },
    "order_cancelled": {
        "id": "Pesanan **{order_id}** sudah dibatalkan.{refund_line}",
        "en": "Order **{order_id}** has been cancelled.{refund_line}",
    },
    "order_in_progress": {
        "id": "Pesanan **{order_id}** belum selesai diantar. Saat ini statusnya **{status_label}**{eta_line}. Refund untuk "
              "pesanan yang belum diterima baru bisa diajukan jika pesanan sudah ditandai selesai atau terlambat "
              "jauh dari estimasi.",
        "en": "Order **{order_id}** hasn't been delivered yet. It's currently **{status_label}**{eta_line}. A refund "
              "for a missing order can be requested once it's marked delivered or is significantly late.",
    },
    "refund_completed": {
        "id": "Refund sebesar **{amount}** untuk pesanan {order_id} sudah berhasil diproses ke {method_label}. "
              "{timing}",
        "en": "A refund of **{amount}** for order {order_id} has been processed to {method_label}. {timing}",
    },
    "refund_already": {
        "id": "Pesanan {order_id} sudah memiliki refund sebesar {amount} dengan status **{refund_status}**, "
              "jadi tidak ada refund baru yang dibuat.",
        "en": "Order {order_id} already has a refund of {amount} with status **{refund_status}**, so no new refund "
              "was created.",
    },
    "refund_outside_window": {
        "id": "Mohon maaf, pengajuan untuk pesanan {order_id} sudah melewati batas waktu klaim sesuai kebijakan "
              "refund, sehingga tidak dapat saya proses otomatis. Jika Anda ingin mengajukan banding, saya bisa "
              "meneruskannya ke tim customer service.",
        "en": "Sorry, the claim window for order {order_id} under our refund policy has passed, so I can't process "
              "it automatically. If you'd like to appeal, I can pass it to our customer service team.",
    },
    "refund_not_delivered": {
        "id": "Pesanan {order_id} masih **{status_label}**. Klaim item salah, kurang, atau rusak bisa diajukan "
              "setelah pesanan diterima.",
        "en": "Order {order_id} is still **{status_label}**. Wrong, missing or damaged item claims can be made "
              "once the order has been delivered.",
    },
    "refund_order_cancelled": {
        "id": "Pesanan {order_id} sudah dibatalkan; pengembalian dana untuk pembatalan diproses otomatis.",
        "en": "Order {order_id} was cancelled; cancellation refunds are processed automatically.",
    },
    "ask_item": {
        "id": "Item mana dari pesanan {order_id} yang bermasalah?",
        "en": "Which item from order {order_id} had the problem?",
    },
    "ask_photo": {
        "id": "Untuk klaim ini kami memerlukan foto item yang Anda terima. Silakan kirim foto melalui tombol "
              "lampiran 📎, lalu saya lanjutkan prosesnya.",
        "en": "For this claim we need a photo of the item you received. Please send it with the attachment "
              "button 📎 and I'll continue.",
    },
    "ask_refund_reason": {
        "id": "Boleh ceritakan kendala pada pesanan {order_id}?",
        "en": "Could you tell me what went wrong with order {order_id}?",
    },
    "refund_in_progress_options": {
        "id": "Pesanan {order_id} masih **{status_label}**. Jika Anda ingin membatalkannya, saya bisa cek apakah "
              "pembatalan masih memungkinkan.",
        "en": "Order {order_id} is still **{status_label}**. If you'd like to cancel it, I can check whether that's "
              "still possible.",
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
        "id": "Terima kasih sudah memberi tahu kami. Menurut data kami, pesanan {order_id} tercatat sudah diantar "
              "pada {delivered}. Karena Anda menyampaikan belum menerimanya, kasus ini perlu pemeriksaan tambahan.",
        "en": "Thanks for letting us know. Our records show order {order_id} was marked delivered at {delivered}. "
              "Since you haven't received it, this case needs an additional review.",
    },
    "review_refund": {
        "id": "Terima kasih atas informasinya. Permintaan refund untuk pesanan {order_id} memerlukan pemeriksaan "
              "tambahan oleh tim kami.",
        "en": "Thanks for the details. The refund request for order {order_id} needs an additional review by our "
              "team.",
    },
    "late_escalation": {
        "id": "Mohon maaf, pesanan {order_id} sudah terlambat sekitar {minutes} menit dari estimasi.",
        "en": "Sorry, order {order_id} is about {minutes} minutes past its estimated arrival.",
    },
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
        "id": "Mohon maaf, pesanan **{order_id}** sudah tidak bisa dibatalkan karena {reason_label}.",
        "en": "Sorry, order **{order_id}** can no longer be cancelled because {reason_label}.",
    },
    "cancel_already": {
        "id": "Pesanan {order_id} sudah dibatalkan sebelumnya.",
        "en": "Order {order_id} was already cancelled.",
    },
    "duplicate_reversed": {
        "id": "Saya menemukan tagihan ganda sebesar **{amount}** untuk pesanan {order_id}. Tagihan ganda tersebut "
              "sudah berhasil dikembalikan ke {method_label}. {timing}",
        "en": "I found a duplicate charge of **{amount}** for order {order_id}. It has been refunded to "
              "{method_label}. {timing}",
    },
    "duplicate_not_found": {
        "id": "Saya sudah memeriksa transaksi Anda dan belum menemukan tagihan ganda yang terkonfirmasi. Terkadang "
              "saldo tertahan sementara oleh penyedia pembayaran dan kembali otomatis. Jika Anda melihat dua "
              "potongan di mutasi, saya bisa meneruskannya ke tim pembayaran.",
        "en": "I checked your transactions and didn't find a confirmed duplicate charge. Sometimes a temporary hold "
              "is released automatically by the payment provider. If you see two deductions on your statement, I "
              "can pass this to our payments team.",
    },
    "voucher_invalid": {
        "id": "Voucher **{code}** tidak dapat digunakan karena {condition_label}. {detail}",
        "en": "Voucher **{code}** couldn't be used because {condition_label}. {detail}",
    },
    "voucher_valid": {
        "id": "Voucher **{code}** memenuhi semua syarat untuk pesanan tersebut. Silakan coba pasang ulang; jika "
              "masih gagal, saya bisa meneruskannya ke tim customer service.",
        "en": "Voucher **{code}** meets all conditions for that order. Please try applying it again; if it still "
              "fails, I can pass it to our customer service team.",
    },
    "voucher_not_found": {
        "id": "Kode voucher **{code}** tidak ditemukan. Mohon periksa kembali penulisannya.",
        "en": "Voucher code **{code}** doesn't exist. Please double-check the spelling.",
    },
    "voucher_ask_code": {
        "id": "Boleh sebutkan kode voucher yang ingin Anda gunakan?",
        "en": "Which voucher code are you trying to use?",
    },
    "complaint_escalation": {
        "id": "Mohon maaf atas pengalaman Anda sebelumnya. Saya melihat ada {count} laporan sebelumnya di akun Anda"
              "{open_line}. Kasus Anda saya prioritaskan.",
        "en": "I'm sorry about your previous experience. I can see {count} earlier reports on your account"
              "{open_line}. I'm prioritising your case.",
    },
    "handoff_human": {
        "id": "Baik, saya hubungkan Anda dengan tim customer service.",
        "en": "Sure, I'll connect you with our customer service team.",
    },
    "account_security": {
        "id": "Demi keamanan akun Anda, **jangan bagikan kode OTP atau kata sandi** kepada siapa pun, termasuk "
              "pihak yang mengaku dari kami. Tim keamanan akun kami akan segera menangani laporan Anda.",
        "en": "For your account's safety, **never share your OTP or password** with anyone, including people "
              "claiming to be from us. Our account security team will handle your report right away.",
    },
    "safety": {
        "id": "Kami sangat menyesal mendengar hal ini. Keselamatan Anda adalah prioritas kami. Jika ini keadaan "
              "darurat, segera hubungi 112.",
        "en": "We're very sorry to hear this. Your safety is our priority. If this is an emergency, please call 112 "
              "right away.",
    },
    "tool_failure": {
        "id": "Maaf, saya belum berhasil menyelesaikan permintaan Anda karena kendala sistem. Tidak ada perubahan "
              "yang dilakukan pada pesanan atau saldo Anda.",
        "en": "Sorry, I couldn't complete your request because of a system issue. Nothing was changed on your "
              "order or balance.",
    },
    "ai_unavailable": {
        "id": "Maaf, asisten AI sedang mengalami gangguan.",
        "en": "Sorry, the AI assistant is having trouble right now.",
    },
    "general_fallback": {
        "id": "Maaf, saya belum sepenuhnya memahami permintaan Anda. Saya bisa membantu soal status pesanan, refund, "
              "pembatalan, pembayaran, dan voucher. Boleh dijelaskan sedikit lebih detail?",
        "en": "Sorry, I didn't fully understand. I can help with order status, refunds, cancellations, payments and "
              "vouchers. Could you tell me a bit more?",
    },
    "prewritten": {"id": "{text}", "en": "{text}"},
}

REFUND_TIMING = {
    "id": {"ORIGINAL_PAYMENT": "Dana biasanya masuk dalam 1–3 hari kerja, tergantung penyedia pembayaran.",
           "WALLET_CREDIT": "Saldo sudah bisa langsung digunakan."},
    "en": {"ORIGINAL_PAYMENT": "Funds usually arrive within 1–3 business days depending on the payment provider.",
           "WALLET_CREDIT": "The balance is available immediately."},
}


class _SafeDict(dict):
    def __missing__(self, key: str) -> str:
        return ""


def render(key: str, lang: str, vars: dict[str, Any] | None = None) -> str:
    lang = lang if lang in ("id", "en") else "id"
    tpl = T.get(key, T["general_fallback"])[lang]
    return tpl.format_map(_SafeDict(vars or {})).strip()
