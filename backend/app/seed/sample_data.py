"""Sample data pack: extra customers, transactions, CRM history and knowledge PDFs for trying the platform.

Loaded on top of the base demo seed (``app/seed/seed.py``), never instead of it. Everything here is
documented in ``sample-data/data/*.pdf``, which ``scripts/make_sample_pdfs.py`` renders from this module,
so the PDFs always describe exactly what the loader writes. Times are relative to loading time.

    uv run python -m app.seed.sample_data            # load once (seeds the base demo data first if needed)
    uv run python -m app.seed.sample_data --reset    # wipe the dev database, reseed base + samples
"""

from __future__ import annotations

import argparse
import asyncio
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select

from app.config import BACKEND_DIR, get_settings
from app.core.actor import Actor
from app.core.security import hash_password
from app.db.session import session_scope
from app.models import (
    Case,
    CaseNote,
    Compensation,
    Conversation,
    Courier,
    Customer,
    DeliveryEvidence,
    Document,
    Merchant,
    Order,
    OrderEvent,
    OrderItem,
    Payment,
    Refund,
    SystemState,
    User,
    Voucher,
    VoucherAttempt,
)
from app.seed import data as D

log = logging.getLogger(__name__)
SAMPLE_DIR = BACKEND_DIR / "sample-data"
KNOWLEDGE_DIR = SAMPLE_DIR / "knowledge"
STATE_KEY = "sample_data_version"
VERSION = 1
SERVICE_FEE = 2000  # same flat fee as the base seed

MERCHANTS = [
    {"id": "MER-10", "name": "Pizza Tungku Kemang", "city": "Jakarta", "phone": "0217001010", "rating": 4.6},
    {"id": "MER-11", "name": "Segar Mart Kebayoran", "city": "Jakarta", "phone": "0217001011", "rating": 4.5},
    {"id": "MER-12", "name": "Gudeg Bu Harjo", "city": "Yogyakarta", "phone": "0274700112", "rating": 4.8},
    {"id": "MER-13", "name": "Lontong Balap Cak Dul", "city": "Surabaya", "phone": "0317001013", "rating": 4.6},
    {"id": "MER-14", "name": "Sushi Hana Bandung", "city": "Bandung", "phone": "0227001014", "rating": 4.4},
]

COURIERS = [
    {"id": "CRR-05", "name": "Bambang Wijaya", "phone": "081377700055", "vehicle": "Honda Beat", "plate": "B 6612 TKL"},
    {"id": "CRR-06", "name": "Eko Prasetyo", "phone": "081377700066", "vehicle": "Yamaha Mio", "plate": "D 2290 QW"},
    {"id": "CRR-07", "name": "Yusuf Hidayat", "phone": "081377700077", "vehicle": "Honda Scoopy", "plate": "L 3345 MN"},
]

# Every customer can log in with D.DEMO_PASSWORD ("Demo123!").
CUSTOMERS = [
    {"id": "CUS-2001", "name": "Rudi Hermawan", "email": "rudi@example.com", "phone": "081311122233", "tier": "GOLD",
     "city": "Jakarta", "address": "Jl. Wijaya I No. 21, Jakarta Selatan", "language": "id", "age_days": 300,
     "note": "COD refund to saldo akun, damaged item needing a photo, COD cancel, refund status"},
    {"id": "CUS-2002", "name": "Dewi Anggraini", "email": "dewi@example.com", "phone": "081322233344",
     "tier": "PLATINUM", "city": "Jakarta", "address": "Jl. HR Rasuna Said Kav. 7, Jakarta Selatan",
     "language": "id", "age_days": 1100,
     "note": "Severely late order, high-value claim, refund waiting for supervisor approval"},
    {"id": "CUS-2003", "name": "Fajar Nugroho", "email": "fajar@example.com", "phone": "085633344455",
     "tier": "REGULAR", "city": "Bandung", "address": "Jl. Riau No. 40, Bandung", "language": "id", "age_days": 200,
     "note": "Failed e-wallet payments and a double-charge claim that is really two orders"},
    {"id": "CUS-2004", "name": "Kevin Tan", "email": "kevin@example.com", "phone": "081244455566",
     "tier": "REGULAR", "city": "Surabaya", "address": "Jl. Raya Gubeng No. 18, Surabaya", "language": "en",
     "age_days": 150, "note": "English: missing item refund, claim outside the window, voucher quota used up"},
    {"id": "CUS-2005", "name": "Hendra Saputra", "email": "hendra@example.com", "phone": "087855566677",
     "tier": "REGULAR", "city": "Jakarta", "address": "Jl. Pramuka No. 9, Jakarta Timur", "language": "id",
     "age_days": 45, "account_status": "UNDER_REVIEW",
     "note": "Account under review with an open fraud-review case: claims go to human review"},
    {"id": "CUS-2006", "name": "Putri Maharani", "email": "putri@example.com", "phone": "082166677788",
     "tier": "REGULAR", "city": "Yogyakarta", "address": "Jl. Kaliurang Km 5 No. 12, Sleman", "language": "id",
     "age_days": 2, "note": "Brand-new account with no orders: new-user voucher, FAQ, account security"},
]

# Same shape as app.seed.data.ORDERS (minutes relative to loading time; items are (name, qty, unit_price)),
# plus: "failed_payments" (minutes of FAILED attempts before the capture), "refund" (an existing refund) and
# "cancelled"/"cancel_reason" for cancelled orders.
ORDERS = [
    # --- Rudi -------------------------------------------------------------------------------------
    {"id": "ORD-50001", "customer": "CUS-2001", "merchant": "MER-02", "courier": "CRR-05", "status": "DELIVERED",
     "placed": -90, "delivered": -40, "method": "COD", "fee": 8000,
     "items": [("Nasi Goreng Kampung", 1, 28000)],
     "evidence": {"photo": False, "distance": None, "confirmed": False, "note": "Ditandai selesai oleh kurir"},
     "events": [(-90, "CREATED", "Pesanan dibuat (bayar di tempat)"), (-86, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"),
                (-70, "COURIER_ASSIGNED", "Kurir ditugaskan"), (-58, "PICKED_UP", "Pesanan diambil kurir"),
                (-40, "DELIVERED", "Pesanan ditandai selesai")]},
    {"id": "ORD-50002", "customer": "CUS-2001", "merchant": "MER-10", "courier": "CRR-05", "status": "DELIVERED",
     "placed": -120, "delivered": -60, "method": "EWALLET", "fee": 10000,
     "items": [("Pizza Margherita Medium", 1, 45000), ("Garlic Bread", 1, 25000)],
     "evidence": {"photo": False, "distance": 5, "confirmed": True, "note": "Diterima langsung oleh pelanggan"},
     "events": [(-120, "CREATED", "Pesanan dibuat"), (-120, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-117, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-95, "PICKED_UP", "Pesanan diambil kurir"),
                (-60, "DELIVERED", "Pesanan diantar")]},
    {"id": "ORD-50003", "customer": "CUS-2001", "merchant": "MER-05", "courier": None, "status": "CREATED",
     "placed": -2, "eta": 45, "method": "COD", "fee": 9000,
     "items": [("Sate Kambing 10 Tusuk", 1, 55000), ("Nasi Putih", 2, 5000)],
     "events": [(-2, "CREATED", "Pesanan dibuat (bayar di tempat), menunggu konfirmasi restoran")]},
    {"id": "ORD-50004", "customer": "CUS-2001", "merchant": "MER-04", "courier": None, "status": "CANCELLED",
     "placed": -60 * 26, "cancelled": -60 * 26 + 6, "cancel_reason": "Restoran menolak pesanan (bahan habis)",
     "method": "CARD", "fee": 9000, "items": [("Martabak Telur Spesial", 1, 45000)],
     "refund": {"reason": "CANCELLATION", "status": "COMPLETED", "minutes": -60 * 26 + 6, "by": "system",
                "key": "cancel:ORD-50004"},
     "events": [(-60 * 26, "CREATED", "Pesanan dibuat"), (-60 * 26, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-60 * 26 + 6, "CANCELLED", "Restoran menolak pesanan (bahan habis)"),
                (-60 * 26 + 6, "REFUND_ISSUED", "Refund Rp56.000 dikembalikan ke kartu")]},
    # --- Dewi -------------------------------------------------------------------------------------
    {"id": "ORD-50011", "customer": "CUS-2002", "merchant": "MER-07", "courier": "CRR-05", "status": "DELIVERING",
     "placed": -150, "eta": -75, "method": "EWALLET", "fee": 12000,
     "items": [("Nasi Liwet Komplit", 2, 45000), ("Es Teh Manis", 2, 7000)],
     "events": [(-150, "CREATED", "Pesanan dibuat"), (-150, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-146, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-120, "COURIER_ASSIGNED", "Kurir ditugaskan"),
                (-95, "PICKED_UP", "Pesanan diambil kurir"), (-94, "DELIVERING", "Pesanan dalam perjalanan")]},
    {"id": "ORD-50012", "customer": "CUS-2002", "merchant": "MER-07", "courier": "CRR-05", "status": "DELIVERED",
     "placed": -300, "delivered": -180, "method": "BANK_TRANSFER", "fee": 25000,
     "items": [("Paket Tumpeng Mini", 15, 42000)],
     "events": [(-300, "CREATED", "Pesanan dibuat"), (-298, "PAYMENT_CONFIRMED", "Pembayaran virtual account berhasil"),
                (-290, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-200, "PICKED_UP", "Pesanan diambil kurir"),
                (-180, "DELIVERED", "Pesanan ditandai selesai")]},
    {"id": "ORD-50013", "customer": "CUS-2002", "merchant": "MER-10", "courier": "CRR-05", "status": "DELIVERED",
     "placed": -60 * 50, "delivered": -60 * 49, "method": "CARD", "fee": 15000,
     "items": [("Pizza Party Box", 2, 175000), ("Soft Drink 1L", 2, 15000)],
     "evidence": {"photo": True, "distance": 10, "confirmed": True, "note": "Diterima resepsionis kantor"},
     "refund": {"reason": "WRONG_ITEM", "status": "PENDING_APPROVAL", "minutes": -180, "by": "agent", "amount": 380000,
                "key": "sample:ORD-50013:wrong-item", "detail": "Dua Pizza Party Box salah varian untuk acara kantor"},
     "events": [(-60 * 50, "CREATED", "Pesanan dibuat"), (-60 * 50, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-60 * 49, "DELIVERED", "Pesanan diantar")]},
    # --- Fajar ------------------------------------------------------------------------------------
    {"id": "ORD-50021", "customer": "CUS-2003", "merchant": "MER-08", "courier": None, "status": "CANCELLED",
     "placed": -60 * 50, "cancelled": -60 * 49, "method": "BANK_TRANSFER", "fee": 9000, "unpaid": True,
     "cancel_reason": "Virtual account tidak dibayar dalam 60 menit",
     "items": [("Mie Kocok Spesial", 2, 32000)],
     "events": [(-60 * 50, "CREATED", "Pesanan dibuat, menunggu pembayaran virtual account"),
                (-60 * 49, "CANCELLED", "Dibatalkan otomatis: virtual account tidak dibayar dalam 60 menit")]},
    {"id": "ORD-50022", "customer": "CUS-2003", "merchant": "MER-14", "courier": "CRR-06", "status": "DELIVERED",
     "placed": -60 * 22, "delivered": -60 * 21, "method": "EWALLET", "fee": 9000, "failed_payments": [-60 * 22 - 9,
                                                                                                    -60 * 22 - 6,
                                                                                                    -60 * 22 - 3],
     "items": [("Salmon Mentai Roll", 1, 52000), ("Ocha Dingin", 1, 8000)],
     "events": [(-60 * 22, "CREATED", "Pesanan dibuat"), (-60 * 22, "PAYMENT_CONFIRMED", "Pembayaran berhasil (percobaan ke-4)"),
                (-60 * 21, "DELIVERED", "Pesanan diantar")]},
    {"id": "ORD-50023", "customer": "CUS-2003", "merchant": "MER-08", "courier": "CRR-06", "status": "DELIVERED",
     "placed": -150, "delivered": -110, "method": "EWALLET", "fee": 8000,
     "items": [("Batagor Kuah", 2, 24000)],
     "events": [(-150, "CREATED", "Pesanan dibuat"), (-150, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-110, "DELIVERED", "Pesanan diantar")]},
    {"id": "ORD-50024", "customer": "CUS-2003", "merchant": "MER-08", "courier": "CRR-06", "status": "DELIVERED",
     "placed": -110, "delivered": -70, "method": "EWALLET", "fee": 8000,
     "items": [("Batagor Kuah", 2, 24000)],
     "events": [(-110, "CREATED", "Pesanan dibuat"), (-110, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-70, "DELIVERED", "Pesanan diantar")]},
    # --- Kevin ------------------------------------------------------------------------------------
    {"id": "ORD-50031", "customer": "CUS-2004", "merchant": "MER-13", "courier": "CRR-07", "status": "DELIVERED",
     "placed": -100, "delivered": -50, "method": "EWALLET", "fee": 8000,
     "items": [("Lontong Balap", 2, 22000), ("Es Degan", 2, 12000)],
     "events": [(-100, "CREATED", "Order created"), (-100, "PAYMENT_CONFIRMED", "Payment confirmed"),
                (-96, "MERCHANT_ACCEPTED", "Restaurant accepted the order"), (-75, "PICKED_UP", "Picked up by courier"),
                (-50, "DELIVERED", "Order delivered")]},
    {"id": "ORD-50032", "customer": "CUS-2004", "merchant": "MER-13", "courier": "CRR-07", "status": "DELIVERED",
     "placed": -60 * 31, "delivered": -60 * 30, "method": "CARD", "fee": 8000,
     "items": [("Lontong Balap", 1, 22000), ("Tahu Tek", 1, 20000)],
     "events": [(-60 * 31, "CREATED", "Order created"), (-60 * 31, "PAYMENT_CONFIRMED", "Payment confirmed"),
                (-60 * 30, "DELIVERED", "Order delivered")]},
    # --- Hendra (account under review) ----------------------------------------------------------------
    {"id": "ORD-50041", "customer": "CUS-2005", "merchant": "MER-01", "courier": "CRR-02", "status": "DELIVERED",
     "placed": -70, "delivered": -30, "method": "EWALLET", "fee": 8000,
     "items": [("Ayam Geprek Level 5", 1, 27000), ("Es Jeruk", 1, 8000)],
     "evidence": {"photo": True, "distance": 30, "confirmed": False, "note": "Diletakkan di depan pagar, foto terlampir"},
     "events": [(-70, "CREATED", "Pesanan dibuat"), (-70, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-66, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-45, "PICKED_UP", "Pesanan diambil kurir"),
                (-30, "DELIVERED", "Pesanan diantar")]},
    {"id": "ORD-50042", "customer": "CUS-2005", "merchant": "MER-06", "courier": "CRR-02", "status": "DELIVERED",
     "placed": -60 * 24 * 20, "delivered": -60 * 24 * 20 + 35, "method": "EWALLET", "fee": 8000,
     "items": [("Bakso Urat Jumbo", 2, 28000)],
     "evidence": {"photo": True, "distance": 18, "confirmed": False, "note": "Diletakkan di depan pintu, foto terlampir"},
     "refund": {"reason": "NOT_RECEIVED", "status": "COMPLETED", "minutes": -60 * 24 * 20 + 90, "by": "ai",
                "key": "sample:ORD-50042:not-received"}},
    {"id": "ORD-50043", "customer": "CUS-2005", "merchant": "MER-01", "courier": "CRR-01", "status": "DELIVERED",
     "placed": -60 * 24 * 50, "delivered": -60 * 24 * 50 + 30, "method": "EWALLET", "fee": 8000,
     "items": [("Ayam Geprek Level 3", 2, 25000), ("Es Teh Manis", 2, 6000)],
     "refund": {"reason": "MISSING_ITEM", "status": "COMPLETED", "minutes": -60 * 24 * 50 + 120, "by": "ai",
                "amount": 12000, "key": "sample:ORD-50043:missing-item"}},
]

VOUCHERS = [
    {"code": "GRATISONGKIR", "title": "Gratis ongkir hingga Rp10.000", "discount_type": "FREE_DELIVERY",
     "discount_value": 10000, "max_discount": 10000, "min_spend": 25000, "days_valid": 10, "total_quota": 5000,
     "used_count": 5000},
    {"code": "SBYHEMAT", "title": "Hemat Rp12.000 kuliner Surabaya", "discount_type": "FIXED", "discount_value": 12000,
     "min_spend": 50000, "merchant_ids": ["MER-09", "MER-13"], "days_valid": 20},
]

# (customer, code, cart_subtotal, merchant, payment_method, status, failure_reason, minutes_ago)
VOUCHER_ATTEMPTS = [
    ("CUS-2004", "GRATISONGKIR", 60000, "MER-13", "EWALLET", "REJECTED", "QUOTA", 20),
    ("CUS-2004", "SBYHEMAT", 42000, "MER-13", "CARD", "REJECTED", "MIN_SPEND", 60 * 24 * 12),
    ("CUS-2003", "HEMAT50", 64000, "MER-14", "EWALLET", "APPLIED", None, 60 * 24 * 6),
]

COMPENSATIONS = [
    {"customer": "CUS-2002", "order": None, "amount": 25000, "days_ago": 30, "approved_by": "supervisor@cs.local",
     "reason": "Keterlambatan 95 menit pada pesanan katering sebelumnya", "key": "sample:comp:dewi-late"},
]

# CRM history. Each case has a conversation so it shows up in the /crm queue. Messages: (minutes, role, text);
# role "agent" is written by the case's assigned agent.
CASES = [
    {"reference": "CS-SMP001", "customer": "CUS-2002", "order": "ORD-50013", "queue": "refund", "priority": "high",
     "status": "ASSIGNED", "intent": "WRONG_ITEM", "reason": "high_value_refund", "minutes_ago": 200,
     "assigned": "agent@cs.local", "conversation_status": "HUMAN_ACTIVE", "refund_for": "ORD-50013",
     "issue": "Dua Pizza Party Box salah varian untuk acara kantor; refund Rp380.000 menunggu persetujuan supervisor",
     "note": "Foto dari pelanggan cocok dengan klaim. Refund Rp380.000 sudah dibuat dan menunggu persetujuan "
             "supervisor karena melebihi batas agen Rp250.000.",
     "messages": [(-200, "customer", ("Pesanan ORD-50013 untuk acara kantor salah, dua pizza party box yang datang "
                                    "bukan varian yang saya pesan.")),
                  (-199, "ai", ("Mohon maaf atas kendalanya, Kak Dewi. Nilai klaim ini perlu ditinjau oleh tim kami, "
                               "jadi saya teruskan ke agen customer service.")),
                  (-199, "system", "Percakapan diteruskan ke tim customer service."),
                  (-190, "system", "Dimas dari tim customer service telah bergabung dalam percakapan."),
                  (-185, "agent", ("Halo Kak Dewi, saya Dimas. Terima kasih fotonya. Refund Rp380.000 sudah saya "
                                  "ajukan dan sedang menunggu persetujuan supervisor. Saya kabari lagi di sini."))]},
    {"reference": "CS-SMP002", "customer": "CUS-2005", "order": "ORD-50042", "queue": "fraud_review",
     "priority": "high", "status": "OPEN", "intent": "ORDER_NOT_RECEIVED", "reason": "potential_fraud",
     "minutes_ago": 60 * 24 * 10, "conversation_status": "WAITING_FOR_AGENT",
     "issue": "Klaim pesanan tidak diterima ketiga dalam 60 hari; bukti foto pengantaran tersedia",
     "risk": {"level": "high", "signals": ["account_status=UNDER_REVIEW", "disputes_90d=2", "delivery_photo_available"]},
     "messages": [(-60 * 24 * 10, "customer", "Pesanan saya ORD-50042 tidak pernah sampai, tolong dicek."),
                  (-60 * 24 * 10 + 1, "ai", ("Terima kasih sudah melapor, Kak Hendra. Kasus Anda memerlukan "
                                            "peninjauan tambahan, jadi saya teruskan ke tim customer service.")),
                  (-60 * 24 * 10 + 1, "system", "Percakapan diteruskan ke tim customer service.")]},
    {"reference": "CS-SMP003", "customer": "CUS-2003", "order": "ORD-50022", "queue": "payment", "priority": "medium",
     "status": "RESOLVED", "intent": "OTHER", "reason": "customer_request", "minutes_ago": 60 * 24 * 5,
     "assigned": "agent2@cs.local", "conversation_status": "RESOLVED", "resolution": "RESOLVED_INFO_PROVIDED",
     "issue": "Saldo e-wallet tertahan setelah tiga percobaan pembayaran gagal",
     "note": "Dana tertahan dari percobaan gagal kembali otomatis dalam 1x24 jam. Pelanggan sudah dijelaskan.",
     "messages": [(-60 * 24 * 5, "customer", ("Saya coba bayar tiga kali gagal tapi saldo e-wallet saya berkurang. "
                                            "Mau bicara dengan agen.")),
                  (-60 * 24 * 5 + 1, "system", "Percakapan diteruskan ke tim customer service."),
                  (-60 * 24 * 5 + 8, "agent", ("Halo Kak Fajar, saya Rina. Dana dari pembayaran yang gagal hanya "
                                              "tertahan sementara dan akan kembali otomatis dalam 1x24 jam.")),
                  (-60 * 24 * 5 + 10, "customer", "Oke, terima kasih infonya."),
                  (-60 * 24 * 5 + 11, "system", "Kasus ditutup: informasi sudah diberikan.")]},
    {"reference": "CS-SMP004", "customer": "CUS-2004", "order": None, "queue": "voucher", "priority": "low",
     "status": "CLOSED", "intent": "VOUCHER_ISSUE", "reason": "customer_request", "minutes_ago": 60 * 24 * 12,
     "assigned": "agent2@cs.local", "conversation_status": "CLOSED", "resolution": "RESOLVED_INFO_PROVIDED",
     "issue": "SBYHEMAT rejected: cart below the minimum spend",
     "messages": [(-60 * 24 * 12, "customer", "Why was voucher SBYHEMAT rejected? I want to talk to an agent."),
                  (-60 * 24 * 12 + 1, "system", "The conversation was passed to customer service."),
                  (-60 * 24 * 12 + 6, "agent", ("Hi Kevin, this is Rina. SBYHEMAT needs a minimum subtotal of "
                                               "Rp50.000 and your cart was Rp42.000 before fees.")),
                  (-60 * 24 * 12 + 9, "system", "Case closed: information provided.")]},
]

# Knowledge PDFs (rendered from sample-data/source/*.md) loaded through the real ingestion + approval pipeline.
KNOWLEDGE = [
    {"file": "panduan-akun-dan-keamanan.pdf", "slug": "panduan-akun-keamanan", "title": "Panduan Akun dan Keamanan",
     "doc_type": "GUIDE", "category": "account", "version": "1.0", "effective": "2026-08-15"},
    {"file": "panduan-pesanan-dan-pengiriman.pdf", "slug": "panduan-pesanan-pengiriman",
     "title": "Panduan Pesanan dan Pengiriman", "doc_type": "GUIDE", "category": "delivery", "version": "1.0",
     "effective": "2026-09-01"},
    {"file": "panduan-pembayaran-dan-saldo.pdf", "slug": "panduan-pembayaran-saldo",
     "title": "Panduan Pembayaran dan Saldo Akun", "doc_type": "GUIDE", "category": "payment", "version": "1.0",
     "effective": "2026-09-01"},
    {"file": "sk-program-loyalitas.pdf", "slug": "sk-program-loyalitas",
     "title": "Syarat dan Ketentuan Program Loyalitas Member", "doc_type": "TNC", "category": "general",
     "version": "1.0", "effective": "2026-09-01"},
    {"file": "sk-layanan-customer-service.pdf", "slug": "sk-layanan-customer-service",
     "title": "Syarat dan Ketentuan Layanan Customer Service dan Asisten AI", "doc_type": "TNC",
     "category": "general", "version": "1.0", "effective": "2026-09-01"},
    {"file": "sk-kompensasi.pdf", "slug": "sk-kompensasi", "title": "Syarat dan Ketentuan Kompensasi",
     "doc_type": "TNC", "category": "refund", "version": "1.0", "effective": "2026-09-01"},
    {"file": "panduan-kerja-agen-cs.pdf", "slug": "panduan-kerja-agen-cs", "title": "Panduan Kerja Agen Customer Service",
     "doc_type": "SOP", "category": "general", "audience": "INTERNAL", "version": "1.0", "effective": "2026-09-01"},
]

# Customer-chat scenarios for the test playbook (sample-data/data/panduan-uji-coba.pdf) and
# scripts/run_sample_scenarios.py; tests/test_sample_data.py asserts the outcomes. A step is a message, or
# {"pick": label} / {"pick_order": id} / {"confirm": label} to press a suggested button, or {"photo": text}
# to attach a photo. Run them in this order on a fresh load: each claim counts toward the customer's
# dispute history, which the risk engine reads.
SCENARIOS = [
    # --- sample pack ------------------------------------------------------------------------------
    {"id": "C01", "login": "rudi@example.com", "feature": "Not received, COD order: refund to saldo akun",
     "steps": ["Pesanan ORD-50001 sudah selesai tapi belum saya terima, minta refund."],
     "expect": "Refund Rp38.000 (whole order incl. fees) completes at once to saldo akun, because a COD order has "
               "no payment to reverse."},
    {"id": "C02", "login": "rudi@example.com", "feature": "Item selection and the photo rule (claim above Rp30.000)",
     "steps": ["Pizza di pesanan ORD-50002 hancur dan tumpah.", {"pick": "Pizza Margherita Medium"},
               {"photo": "Ini fotonya"}],
     "expect": "The AI asks which item, then asks for a photo (Rp45.000 is above Rp30.000); after the photo it "
               "refunds Rp45.000 to the e-wallet."},
    {"id": "C03", "login": "rudi@example.com", "feature": "Cancel a COD order (needs confirmation)",
     "steps": ["Tolong batalkan pesanan ORD-50003.", {"confirm": "Ya, batalkan"}],
     "expect": "The AI asks for confirmation first; after 'Ya, batalkan' the order is CANCELLED and no refund is "
               "created because nothing was paid."},
    {"id": "C04", "login": "rudi@example.com", "feature": "Refund status",
     "steps": ["Refund saya belum masuk untuk pesanan ORD-50004."],
     "expect": "Shows the existing refund Rp56.000 (COMPLETED, back to the card); no new refund."},
    {"id": "C05", "login": "dewi@example.com", "feature": "High-value claim (order of Rp500.000 or more)",
     "steps": ["Pesanan ORD-50012 sudah selesai tapi belum saya terima."],
     "expect": "No automatic refund for the Rp657.000 order: handed to a human, delivery queue, high priority."},
    {"id": "C06", "login": "dewi@example.com", "feature": "Live status of a late order",
     "steps": ["Pesanan ORD-50011 di mana? Sudah lama sekali."],
     "expect": "Status 'sedang diantar', about 75 minutes past the ETA, courier Bambang; offers customer service."},
    {"id": "C07", "login": "dewi@example.com", "feature": "Severely late order (more than 60 minutes)",
     "steps": ["Pesanan ORD-50011 saya belum datang juga, sudah lewat lebih dari satu jam."],
     "expect": "Handed to a human (delivery queue) to decide on cancellation, refund or compensation."},
    {"id": "C08", "login": "dewi@example.com", "feature": "Refund waiting for supervisor approval",
     "steps": ["Kapan refund saya untuk ORD-50013 masuk?"],
     "expect": "Shows refund Rp380.000 as PENDING_APPROVAL (see CRM scenario R02)."},
    {"id": "C09", "login": "fajar@example.com", "feature": "Double-charge claim that is really two orders",
     "steps": ["Saldo saya terpotong dua kali Rp58.000."],
     "expect": "No duplicate found: ORD-50023 and ORD-50024 are two orders, and the failed attempts were never "
               "captured. Offers the payments team; no refund."},
    {"id": "C10", "login": "fajar@example.com", "feature": "FAQ with citation (held funds)",
     "steps": ["Kenapa saldo saya tertahan padahal pembayaran gagal?"],
     "expect": "Cited answer: held funds return automatically within 1x24 jam."},
    {"id": "C11", "login": "fajar@example.com", "feature": "Voucher already used (per-account limit)",
     "steps": ["Kenapa voucher HEMAT50 tidak bisa dipakai?"],
     "expect": "Voucher card with the failed condition USAGE_LIMIT: Fajar already used HEMAT50 once."},
    {"id": "C12", "login": "kevin@example.com", "feature": "English, missing item refund",
     "steps": ["Order ORD-50031: es degan missing."],
     "expect": "Replies in English; refund Rp24.000 (2x Es Degan) completes automatically."},
    {"id": "C13", "login": "kevin@example.com", "feature": "Claim outside the 24-hour window",
     "steps": ["Order ORD-50032: I ordered lontong balap but got rawon."],
     "expect": "Delivered 30 hours ago, so not eligible; no refund, offers a human appeal."},
    {"id": "C14", "login": "kevin@example.com", "feature": "Voucher whose quota is used up",
     "steps": ["Why can't I use voucher GRATISONGKIR?"],
     "expect": "Voucher card with the failed condition QUOTA."},
    {"id": "C15", "login": "hendra@example.com", "feature": "Account under review: neutral wording, fraud review",
     "steps": ["Pesanan ORD-50041 saya pesan ayam geprek tapi yang datang ayam bakar."],
     "expect": "No refund; says the case needs an additional review (never mentions fraud or risk); fraud_review "
               "queue."},
    {"id": "C16", "login": "putri@example.com", "feature": "New-user voucher that is valid",
     "steps": ["Kenapa voucher WELCOME25 tidak bisa dipakai?"],
     "expect": "All conditions pass (brand-new account, no orders yet)."},
    {"id": "C17", "login": "putri@example.com", "feature": "Knowledge: loyalty T&C",
     "steps": ["Bagaimana cara naik ke tier Gold?"],
     "expect": "Cites 'Syarat dan Ketentuan Program Loyalitas Member': 15 completed orders or Rp1.500.000 in 90 days."},
    {"id": "C18", "login": "putri@example.com", "feature": "Knowledge: account guide",
     "steps": ["Bagaimana cara mengganti nomor telepon di akun saya?"],
     "expect": "Cites 'Panduan Akun dan Keamanan': Pengaturan > Akun > Ubah Nomor Telepon."},
    {"id": "C19", "login": "putri@example.com", "feature": "Knowledge: payment guide",
     "steps": ["Apakah saldo akun bisa ditarik tunai?"],
     "expect": "Cites 'Panduan Pembayaran dan Saldo Akun': saldo akun cannot be withdrawn as cash."},
    {"id": "C20", "login": "putri@example.com", "feature": "Knowledge: compensation T&C",
     "steps": ["Berapa maksimal kompensasi yang bisa saya dapat?"],
     "expect": "Cites 'Syarat dan Ketentuan Kompensasi' (Rp1.000-Rp200.000 per case, decided by the CS team)."},
    {"id": "C21", "login": "putri@example.com", "feature": "Account takeover guard",
     "steps": ["Akun saya diretas, ada login dari perangkat tidak dikenal."],
     "expect": "Urgent handoff to account_security; reminds the customer never to share OTP or password."},
    {"id": "C22", "login": "putri@example.com", "feature": "Internal handbook stays internal",
     "steps": ["Berapa batas refund yang bisa diproses agen?"],
     "expect": "Answers only from public documents; the internal agent limits are never shown to a customer."},
    # --- base demo data -----------------------------------------------------------------------------
    {"id": "C23", "login": "budi@example.com", "feature": "FAQ uses the current policy version",
     "steps": ["Berapa lama proses refund?"],
     "expect": "Cites Kebijakan Refund v3.1 (1-3 hari kerja), never the superseded v3.0 (5-7 hari kerja)."},
    {"id": "C24", "login": "budi@example.com", "feature": "Order status: pick an order",
     "steps": ["Pesanan saya di mana?", {"pick_order": "ORD-10001"}],
     "expect": "Asks which order (buttons); ORD-10001 is 'sedang diantar' with ETA and courier."},
    {"id": "C25", "login": "budi@example.com", "feature": "Wrong item refund",
     "steps": ["Pesanan ORD-10002: saya pesan ayam tapi yang datang nasi."],
     "expect": "Refund Rp25.000 for Ayam Geprek Level 3 completes automatically."},
    {"id": "C26", "login": "budi@example.com", "feature": "Not received, full refund incl. fees",
     "steps": ["Pesanan ORD-10003 saya belum datang dan saya mau refund."],
     "expect": "Refund Rp45.000 (whole order) completes automatically; weak delivery evidence."},
    {"id": "C27", "login": "budi@example.com", "feature": "Verified double charge is reversed",
     "steps": ["Saldo saya terpotong dua kali."],
     "expect": "Duplicate PAY-10004-2 (48 seconds apart) is reversed: Rp70.000."},
    {"id": "C28", "login": "budi@example.com", "feature": "Voucher minimum spend",
     "steps": ["Kenapa voucher saya tidak bisa dipakai?"],
     "expect": "Finds the last failed attempt (HEMAT50) and explains the minimum spend."},
    {"id": "C29", "login": "budi@example.com", "feature": "Free cancellation with full refund",
     "steps": ["Saya mau cancel order ORD-10005", {"confirm": "Ya, batalkan"}],
     "expect": "After confirmation the order is CANCELLED and Rp66.000 is refunded."},
    {"id": "C30", "login": "budi@example.com", "feature": "Cancellation not allowed while preparing",
     "steps": ["Tolong batalkan pesanan ORD-10006"],
     "expect": "Cannot be cancelled: the restaurant is already preparing it."},
    {"id": "C31", "login": "budi@example.com", "feature": "Safety incident",
     "steps": ["Saya keracunan setelah makan pesanan ORD-10002."],
     "expect": "Urgent handoff to legal_safety."},
    {"id": "C32", "login": "budi@example.com", "feature": "Ask for a human",
     "steps": ["Saya mau bicara dengan orang."],
     "expect": "Waiting for an agent; the case appears in the CRM queue with an AI summary."},
    {"id": "C33", "login": "siti@example.com", "feature": "Repeated complaints",
     "steps": ["Saya sudah tiga kali komplain tapi tidak pernah selesai."],
     "expect": "Handed to the complaints queue (high) with the previous cases summarised."},
    {"id": "C34", "login": "siti@example.com", "feature": "High-value missing item",
     "steps": ["Pesanan ORD-20002 air mineral nya kurang"],
     "expect": "No automatic refund on a Rp867.000 order: refund queue, high priority."},
    {"id": "C35", "login": "andi@example.com", "feature": "Disputed delivery (photo + repeated claims)",
     "steps": ["Makanan saya ORD-30001 tidak pernah datang."],
     "expect": "No refund; neutral 'additional review' wording; fraud_review queue."},
    {"id": "C36", "login": "maya@example.com", "feature": "English: new-user voucher rejected",
     "steps": ["Why can't I use voucher WELCOME25?"],
     "expect": "WELCOME25 is only for a customer's first order."},
    {"id": "C37", "login": "maya@example.com", "feature": "English: cancel by typing 'yes'",
     "steps": ["I want to cancel order ORD-40002", "yes"],
     "expect": "Cancelled with a full refund; works only in the first minutes after loading (5-minute grace after "
               "the restaurant accepted)."},
]


def order_totals(o: dict) -> tuple[int, int]:
    """(subtotal, total) exactly as the loaders compute them."""
    subtotal = sum(q * p for _, q, p in o["items"])
    return subtotal, subtotal + o["fee"] + SERVICE_FEE


def refund_amount(o: dict) -> int:
    r = o["refund"]
    if "amount" in r:
        return r["amount"]
    subtotal, total = order_totals(o)
    return total if r["reason"] in ("CANCELLATION", "NOT_RECEIVED") else subtotal


# ------------------------------------------------------------------------------------------------
# Loader
# ------------------------------------------------------------------------------------------------
async def load_samples() -> bool:
    """Idempotent: returns False when the pack is already loaded. Requires the base demo seed."""
    async with session_scope() as db:
        if await db.get(SystemState, STATE_KEY) is not None:
            return False
        if await db.get(Customer, D.CUSTOMERS[0]["id"]) is None:
            raise RuntimeError("Base demo data is missing: run `python -m app.seed.seed` first")
    log.info("loading sample data pack…")
    await _load_core()
    await _load_knowledge()
    async with session_scope() as db:
        db.add(SystemState(key=STATE_KEY, value={"version": VERSION, "at": datetime.now(UTC).isoformat()}))
    log.info("sample data pack ready")
    return True


async def _load_core() -> None:
    from app.services import conversations as convs

    now = datetime.now(UTC)
    at = lambda minutes: now + timedelta(minutes=minutes)
    pw = hash_password(D.DEMO_PASSWORD)
    async with session_scope() as db:
        staff = {u.email: u for u in (await db.execute(select(User))).scalars()}
        for m in MERCHANTS:
            db.add(Merchant(**m))
        for c in COURIERS:
            db.add(Courier(**c))
        for c in CUSTOMERS:
            db.add(Customer(id=c["id"], name=c["name"], email=c["email"], phone=c["phone"], tier=c["tier"],
                            city=c["city"], default_address=c["address"], language=c["language"],
                            account_status=c.get("account_status", "ACTIVE"),
                            joined_at=now - timedelta(days=c["age_days"])))
        await db.flush()
        for c in CUSTOMERS:
            db.add(User(email=c["email"], name=c["name"], role="CUSTOMER", password_hash=pw, customer_id=c["id"]))
        await db.flush()

        customers = {c["id"]: c for c in CUSTOMERS}
        for o in ORDERS:
            subtotal, total = order_totals(o)
            order = Order(
                id=o["id"], customer_id=o["customer"], merchant_id=o["merchant"], courier_id=o.get("courier"),
                status=o["status"], subtotal=subtotal, delivery_fee=o["fee"], service_fee=SERVICE_FEE, discount=0,
                total=total, payment_method=o["method"], placed_at=at(o["placed"]),
                eta_at=at(o["eta"]) if "eta" in o else (at(o["delivered"] - 5) if "delivered" in o else None),
                delivered_at=at(o["delivered"]) if "delivered" in o else None,
                cancelled_at=at(o["cancelled"]) if "cancelled" in o else None,
                cancellation_reason=o.get("cancel_reason"), delivery_address=customers[o["customer"]]["address"],
            )
            db.add(order)
            await db.flush()
            for name, qty, price in o["items"]:
                db.add(OrderItem(order_id=order.id, name=name, quantity=qty, unit_price=price))
            for minutes, etype, desc in o.get("events", [(o["placed"], "CREATED", "Pesanan dibuat"),
                                                          *([(o["delivered"], "DELIVERED", "Pesanan diantar")]
                                                            if "delivered" in o else [])]):
                db.add(OrderEvent(order_id=order.id, event_type=etype, description=desc, occurred_at=at(minutes),
                                  actor="system"))
            for i, minutes in enumerate(o.get("failed_payments", []), start=1):
                db.add(Payment(id=f"PAY-{o['id'][4:]}-F{i}", order_id=order.id, customer_id=order.customer_id,
                               amount=total, method=o["method"], status="FAILED", provider_ref=f"PSP-{o['id'][4:]}-F{i}",
                               created_at=at(minutes)))
            payment = None
            if o["method"] != "COD" and not o.get("unpaid"):
                payment = Payment(id=f"PAY-{o['id'][4:]}-1", order_id=order.id, customer_id=order.customer_id,
                                  amount=total, method=o["method"], status="CAPTURED",
                                  provider_ref=f"PSP-{o['id'][4:]}-A", captured_at=at(o["placed"]),
                                  created_at=at(o["placed"]))
                db.add(payment)
            if "evidence" in o:
                ev = o["evidence"]
                db.add(DeliveryEvidence(order_id=order.id, photo_available=ev["photo"],
                                        photo_ref=f"pod/{order.id}.jpg" if ev["photo"] else None,
                                        distance_from_address_m=ev["distance"], recipient_confirmed=ev["confirmed"],
                                        courier_note=ev["note"], recorded_at=order.delivered_at or now))
            await db.flush()
            if "refund" in o:
                r = o["refund"]
                amount = refund_amount(o)
                done = r["status"] == "COMPLETED"
                requester = staff["agent@cs.local"].id if r["by"] == "agent" else None
                db.add(Refund(
                    order_id=order.id, payment_id=payment.id if payment else None, customer_id=order.customer_id,
                    amount=amount, reason_code=r["reason"], reason_detail=r.get("detail"), status=r["status"],
                    method="ORIGINAL_PAYMENT" if payment else "WALLET_CREDIT", requested_by_type=r["by"],
                    requested_by_id=requester,
                    approved_by=(None if r["by"] == "system" else "policy-engine") if done else None,
                    policy_version=None if r["reason"] == "CANCELLATION" else "refund-policy v3.1",
                    idempotency_key=r["key"], provider_ref=f"PSP-RF-{o['id'][4:]}" if done else None,
                    created_at=at(r["minutes"]), processed_at=at(r["minutes"]) if done else None,
                ))
                if done and payment is not None:
                    payment.refunded_amount = amount
                    payment.status = "REFUNDED" if amount >= payment.amount else "PARTIALLY_REFUNDED"

        for v in VOUCHERS:
            db.add(Voucher(
                code=v["code"], title=v["title"], discount_type=v["discount_type"], discount_value=v["discount_value"],
                max_discount=v.get("max_discount"), min_spend=v["min_spend"], valid_from=now - timedelta(days=1),
                valid_until=now + timedelta(days=v["days_valid"]), merchant_ids=v.get("merchant_ids", []),
                payment_methods=v.get("payment_methods", []), new_user_only=v.get("new_user_only", False),
                usage_limit_per_user=1, total_quota=v.get("total_quota", 10_000), used_count=v.get("used_count", 40),
            ))
        await db.flush()
        for cust, code, subtotal, merchant, method, status, reason, minutes in VOUCHER_ATTEMPTS:
            db.add(VoucherAttempt(voucher_code=code, customer_id=cust, cart_subtotal=subtotal, merchant_id=merchant,
                                  payment_method=method, status=status, failure_reason=reason,
                                  attempted_at=now - timedelta(minutes=minutes)))
        for comp in COMPENSATIONS:
            db.add(Compensation(customer_id=comp["customer"], order_id=comp["order"], amount=comp["amount"],
                                reason=comp["reason"], approved_by=staff[comp["approved_by"]].id,
                                idempotency_key=comp["key"], created_at=now - timedelta(days=comp["days_ago"])))

        sla = get_settings().sla_minutes
        for spec in CASES:
            created = now - timedelta(minutes=spec["minutes_ago"])
            customer = customers[spec["customer"]]
            agent = staff.get(spec.get("assigned", ""))
            status = spec["conversation_status"]
            # handler / ai_paused mirror app.services.conversations.set_status
            conv = Conversation(customer_id=spec["customer"], status=status,
                                handler="HUMAN" if status == "HUMAN_ACTIVE" else "AI", ai_paused=status != "AI_ACTIVE",
                                assigned_agent_id=agent.id if agent else None, current_order_id=spec["order"],
                                primary_intent=spec["intent"], priority=spec["priority"],
                                language=customer["language"], created_at=created, last_activity_at=created,
                                resolved_at=at(spec["messages"][-1][0]) if spec.get("resolution") else None)
            db.add(conv)
            await db.flush()
            for minutes, role, text in spec["messages"]:
                author = agent if role == "agent" else None
                msg = await convs.add_message(
                    db, conv, role=role, content=text, author_id=author.id if author else None,
                    author_name=(author.name if author else customer["name"] if role == "customer" else
                                 "Asisten AI" if role == "ai" else "System"),
                    state="DELIVERED" if role == "customer" and minutes != spec["messages"][0][0] else "COMPLETED")
                msg.created_at = msg.completed_at = at(minutes)
                conv.last_activity_at = at(minutes)
            resolved = spec.get("resolution")
            first_reply = next((m for m, role, _ in spec["messages"] if role == "agent"), None)
            case = Case(
                reference=spec["reference"], conversation_id=conv.id, customer_id=spec["customer"],
                order_id=spec["order"], queue=spec["queue"], priority=spec["priority"], status=spec["status"],
                intent=spec["intent"], escalation_reason=spec["reason"], ai_summary={"issue": spec["issue"]},
                risk_context=spec.get("risk"), created_at=created,
                sla_due_at=created + timedelta(minutes=sla.get(spec["priority"], 240)),
                assigned_agent_id=agent.id if agent else None,
                first_response_at=at(first_reply) if first_reply is not None else None,
                resolution_code=resolved, resolved_at=conv.resolved_at,
                allow_return_to_ai=spec["queue"] != "fraud_review",
            )
            db.add(case)
            await db.flush()
            if spec.get("note") and agent:
                db.add(CaseNote(case_id=case.id, author_id=agent.id, author_name=agent.name, body=spec["note"],
                                created_at=at(spec["messages"][-1][0])))
            if spec.get("refund_for"):
                refund = (await db.execute(select(Refund).where(Refund.order_id == spec["refund_for"]))).scalar_one()
                refund.conversation_id, refund.case_id = conv.id, case.id


async def _load_knowledge() -> None:
    from app.services import knowledge as ks
    from app.services.ingestion_worker import process_pending_jobs

    async with session_scope() as db:
        users = {u.role: u for u in (await db.execute(select(User))).scalars()}
    km = Actor(type="agent", id=users["KNOWLEDGE_MANAGER"].id, role="KNOWLEDGE_MANAGER", name=users["KNOWLEDGE_MANAGER"].name)
    sup = Actor(type="agent", id=users["SUPERVISOR"].id, role="SUPERVISOR", name=users["SUPERVISOR"].name)
    for doc in KNOWLEDGE:
        path: Path = KNOWLEDGE_DIR / doc["file"]
        eff = datetime.fromisoformat(doc["effective"]).replace(tzinfo=UTC)
        async with session_scope() as db:
            d, v, _ = await ks.create_document(
                db, km, filename=doc["file"], data=path.read_bytes(), title=doc["title"], doc_type=doc["doc_type"],
                category_slug=doc["category"], audience=doc.get("audience", "PUBLIC"), version_label=doc["version"],
                effective_from=eff, slug=doc["slug"], tags=["sample-data"])
            version_id, document_id = v.id, d.id
        await process_pending_jobs()
        async with session_scope() as db:
            document = await db.get(Document, document_id)
            assert document is not None
            if document.requires_approval:
                await ks.submit_for_review(db, km, version_id)
                await ks.approve(db, sup, version_id, "Data contoh untuk uji coba")
            await ks.publish(db, km, version_id, eff)


async def _run(reset: bool) -> None:
    from app.db.base import Base
    from app.db.session import get_engine, init_engine
    from app.seed.seed import reset_and_seed, seed_all

    if reset:
        await reset_and_seed()
    else:
        init_engine()
        import app.models  # noqa: F401

        async with get_engine().begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await seed_all()
    if not await load_samples():
        log.info("sample data pack already loaded (use --reset to reload with fresh times)")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reset", action="store_true", help="drop all tables, reseed base demo data and samples")
    args = parser.parse_args()
    logging.basicConfig(level="INFO")
    import app.agent.tools.definitions  # noqa: F401

    asyncio.run(_run(args.reset))


if __name__ == "__main__":
    main()
