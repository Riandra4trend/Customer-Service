"""Sample data pack: six more shoppers, their orders, CRM history and knowledge PDFs for trying the platform.

Loaded on top of the base demo seed (``app/seed/seed.py``), never instead of it. Everything here is
documented in ``sample-data/data/*.pdf``, which ``scripts/make_sample_pdfs.py`` renders from this module,
so the PDFs always describe exactly what the loader writes. Times are relative to loading time.

    uv run python -m app.seed.sample_data            # load once (seeds the base demo data first if needed)
    uv run python -m app.seed.sample_data --reset    # wipe the dev database, reseed base + samples

``SCENARIOS`` is the machine-readable test playbook (base + sample accounts) used by the scenario runner,
the tests and the user guide. ``demo_account_notes()`` gives the login-page note of every demo account.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import select

from app.config import BACKEND_DIR
from app.core.actor import Actor
from app.core.security import hash_password
from app.db.session import session_scope
from app.models import Compensation, Customer, Document, SystemState, User
from app.seed import data as D
from app.seed import food_data as F
from app.seed.data import DAY, HOUR, item
from app.seed.seed import (
    add_case,
    add_catalogue,
    add_customers,
    add_order,
    add_products,
    add_voucher_attempts,
    add_vouchers,
    catalogue_for,
    log_knowledge_summary,
    processed_version,
)

log = logging.getLogger(__name__)
SAMPLE_DIR = BACKEND_DIR / "sample-data"
KNOWLEDGE_DIR = SAMPLE_DIR / "knowledge"
STATE_KEY = "sample_data_version"
VERSION = 3  # 2 = marketplace dataset, 3 = super app (marketplace + food delivery)
SERVICE_FEE = D.SERVICE_FEE  # same flat fee as the base seed (marketplace orders; meals: D.FOOD_SERVICE_FEE)

# Shared helpers (same shape as the base pack): totals, timeline, payments and refunds of an order spec.
order_totals = D.order_totals
order_amounts = D.order_amounts
order_lines = D.order_lines
order_events = D.order_events
order_payments = D.order_payments
order_refunds = D.order_refunds

# The base pack holds the 13 marketplace stores, the 10 restaurants and every courier and driver; the sample
# pack adds one store (its catalogue products come with it).
MERCHANTS = [
    {"id": "MER-14", "name": "Distro Kalcer Bandung", "badge": "STAR", "city": "Bandung", "phone": "022-5550-0114",
     "rating": 4.7, "rating_count": 3_980, "followers": 22_700, "open_hours": "10.00–21.00", "position": 14,
     "description": "Distro lokal Bandung: kemeja flanel, kaos grafis, hoodie dan aksesoris."},
]
COURIERS: list[dict[str, Any]] = []

# Every customer can log in with D.DEMO_PASSWORD ("Demo123!").
CUSTOMERS = [
    {"id": "CUS-2001", "name": "Rudi Hermawan", "email": "rudi@example.com", "phone": "081311122233", "tier": "GOLD",
     "city": "Jakarta", "address": "Jl. Wijaya I No. 21, Kebayoran Baru, Jakarta Selatan 12170", "language": "id",
     "age_days": 300,
     "note": "Cash-on-delivery refund to saldo akun, broken item: pick the item + photo, cancel a COD order, "
             "refund status, cash (Tunai) meal with a missing drink, catering refund waiting for a supervisor",
     "note_id": "Refund COD ke saldo akun, barang pecah: pilih barang + foto, batalkan pesanan COD, status refund, "
                "makanan bayar tunai dengan minuman kurang, refund katering menunggu supervisor"},
    {"id": "CUS-2002", "name": "Dewi Anggraini", "email": "dewi@example.com", "phone": "081322233344",
     "tier": "PLATINUM", "city": "Jakarta", "address": "Jl. HR Rasuna Said Kav. 7, Setiabudi, Jakarta Selatan 12940",
     "language": "id", "age_days": 1100,
     "note": "Package late by more than 2 days, Rp3.300.000 'not received' claim, refund waiting for a supervisor, "
             "meal more than 45 minutes late, food-quality complaint after 12 hours",
     "note_id": "Paket terlambat lebih dari 2 hari, klaim paket tidak diterima Rp3.300.000, refund menunggu "
                "supervisor, makanan terlambat lebih dari 45 menit, komplain kualitas makanan lewat 12 jam"},
    {"id": "CUS-2003", "name": "Fajar Nugroho", "email": "fajar@example.com", "phone": "085633344455",
     "tier": "REGULAR", "city": "Bandung", "address": "Jl. Riau No. 40, Bandung Wetan, Bandung 40115", "language": "id",
     "age_days": 200,
     "note": "Failed e-wallet payments, 'charged twice' that is really two orders, voucher already used, food voucher "
             "tried on a shopping cart, very late meal waiting for an agent",
     "note_id": "Pembayaran dompet digital gagal, 'terpotong dua kali' yang ternyata dua pesanan, voucher sudah "
                "terpakai, voucher makanan dipakai di keranjang belanja, makanan sangat terlambat menunggu agen"},
    {"id": "CUS-2004", "name": "Kevin Tan", "email": "kevin@example.com", "phone": "081244455566",
     "tier": "REGULAR", "city": "Surabaya", "address": "Jl. Raya Gubeng No. 18, Gubeng, Surabaya 60281",
     "language": "en", "age_days": 150,
     "note": "English: missing item refund, complaint on a completed order, voucher quota used up",
     "note_id": "Bahasa Inggris: refund barang kurang, komplain pesanan yang sudah selesai, kuota voucher habis"},
    {"id": "CUS-2005", "name": "Hendra Saputra", "email": "hendra@example.com", "phone": "087855566677",
     "tier": "REGULAR", "city": "Jakarta", "address": "Jl. Pramuka No. 9, Matraman, Jakarta Timur 13120",
     "language": "id", "age_days": 90, "account_status": "UNDER_REVIEW",
     "note": "Account under review with an open fraud-review case: claims go to human review (neutral wording)",
     "note_id": "Akun dalam peninjauan dengan kasus tinjauan terbuka: klaim diteruskan ke tim (bahasa netral)"},
    {"id": "CUS-2006", "name": "Putri Maharani", "email": "putri@example.com", "phone": "082166677788",
     "tier": "REGULAR", "city": "Yogyakarta", "address": "Jl. Kaliurang Km 5 No. 12, Sleman, Yogyakarta 55281",
     "language": "id", "age_days": 2,
     "note": "Brand-new account, first order not paid yet: new-user voucher, knowledge questions, account security",
     "note_id": "Akun baru, pesanan pertama belum dibayar: voucher pengguna baru, pertanyaan seputar bantuan, "
                "keamanan akun"},
]

# Same order spec as app.seed.data.ORDERS (see the key list there).
MARKET_ORDERS = [
    # --- Rudi -------------------------------------------------------------------------------------
    {"id": "ORD-50001", "customer": "CUS-2001", "merchant": "MER-10", "status": "DELIVERED", "method": "COD",
     "purpose": "Cash on delivery, one item missing: refund goes to saldo akun (nothing was paid online)",
     "items": [item("bohlam", 1, "Putih"), item("stopkontak")], "fee": 11_000, "courier": "CRR-KLT",
     "tracking": "KLT2610040917",
     "placed": -3 * DAY - 2 * HOUR, "packed": -3 * DAY + 2 * HOUR, "shipped": -2 * DAY - 18 * HOUR,
     "transit": [(-2 * DAY - 10 * HOUR, "Paket tiba di hub Kilat Kirim Jakarta Selatan")],
     "out": -1 * DAY - 2 * HOUR, "delivered": -22 * HOUR, "eta": -1 * DAY,
     "evidence": {"photo": True, "distance": 7, "confirmed": True, "recipient": "Rudi", "relation": "penerima",
                  "note": "Diterima langsung, pembayaran COD diterima kurir"}},
    {"id": "ORD-50002", "customer": "CUS-2001", "merchant": "MER-05", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "Something broke: the AI asks which item, then a photo (Rp135.000 > Rp50.000), then refunds",
     "items": [item("piring", 1, "Putih"), item("gelas"), item("spatula", 2, "Hijau")], "fee": 12_000,
     "courier": "CRR-ANI", "tracking": "ANI2610042205",
     "placed": -2 * DAY - 7 * HOUR, "packed": -2 * DAY - 6 * HOUR, "shipped": -2 * DAY - 4 * HOUR,
     "out": -2 * DAY - 3 * HOUR, "delivered": -2 * DAY - 2 * HOUR, "eta": -2 * DAY - 1 * HOUR,
     "evidence": {"photo": True, "distance": 3, "confirmed": True, "recipient": "Rudi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-50003", "customer": "CUS-2001", "merchant": "MER-12", "status": "PAID", "method": "COD",
     "purpose": "COD order waiting for the seller: cancel with confirmation, nothing to refund",
     "items": [item("botol_susu", 2), item("tisu_basah")], "fee": 20_000, "placed": -10, "eta": 3 * DAY},
    {"id": "ORD-50004", "customer": "CUS-2001", "merchant": "MER-03", "status": "CANCELLED", "method": "CARD",
     "purpose": "Cancelled by the seller 26 hours ago, refunded to the card: refund status question",
     "items": [item("matras", 1, "Ungu")], "fee": 24_000, "placed": -1 * DAY - 5 * HOUR,
     "cancelled": -1 * DAY - 2 * HOUR, "cancel_reason": "Stok habis di penjual",
     "cancel_event": "Pesanan dibatalkan oleh penjual: stok habis", "cancelled_by": "seller",
     "refunds": [{"reason": "CANCELLATION", "status": "COMPLETED", "at": -1 * DAY - 2 * HOUR, "by": "system",
                  "key": "cancel:ORD-50004", "detail": "Stok habis di penjual"}]},
    {"id": "ORD-50005", "customer": "CUS-2001", "merchant": "MER-07", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Ordinary completed order",
     "items": [item("python")], "fee": 18_000, "shipping_discount": 18_000, "courier": "CRR-CPS",
     "tracking": "CPS3301660427",
     "placed": -14 * DAY, "packed": -13 * DAY - 18 * HOUR, "shipped": -13 * DAY - 4 * HOUR,
     "transit": [(-12 * DAY - 16 * HOUR, "Paket tiba di hub Cepat Sampai Yogyakarta"),
                 (-10 * DAY - 20 * HOUR, "Paket tiba di hub Cepat Sampai Jakarta Selatan")],
     "out": -10 * DAY - 4 * HOUR, "delivered": -10 * DAY - 1 * HOUR, "eta": -10 * DAY,
     "completed": -9 * DAY, "completed_by": "buyer",
     "evidence": {"photo": True, "distance": 6, "confirmed": True, "recipient": "Rudi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-50006", "customer": "CUS-2001", "merchant": "MER-05", "status": "SHIPPED", "method": "EWALLET",
     "purpose": "Same-day delivery, the courier is on the way",
     "items": [item("wadah", 2)], "fee": 25_000, "courier": "CRR-ANI", "tracking": "ANI2610068812",
     "placed": -3 * HOUR, "packed": -140, "shipped": -70, "out": -20, "eta": 60},
    # --- Dewi -------------------------------------------------------------------------------------
    {"id": "ORD-50011", "customer": "CUS-2002", "merchant": "MER-04", "status": "SHIPPED", "method": "EWALLET",
     "purpose": "No tracking update for 5 days, ETA passed 3 days ago: late-shipment investigation",
     "items": [item("kain_mega", 1, "Biru")], "fee": 23_000, "courier": "CRR-KLT", "tracking": "KLT2609290341",
     "placed": -8 * DAY, "packed": -7 * DAY - 18 * HOUR, "shipped": -7 * DAY - 4 * HOUR,
     "transit": [(-6 * DAY - 14 * HOUR, "Paket tiba di hub Kilat Kirim Yogyakarta"),
                 (-5 * DAY - 2 * HOUR, "Paket diberangkatkan dari hub Yogyakarta menuju Jakarta")],
     "eta": -3 * DAY},
    {"id": "ORD-50012", "customer": "CUS-2002", "merchant": "MER-13", "status": "DELIVERED", "method": "CARD",
     "purpose": "Rp3.300.000 tablet marked delivered but not received: high value, always a human",
     "items": [item("soratab", 1, "Abu-abu, 8GB/256GB")], "fee": 25_000, "shipping_discount": 25_000,
     "courier": "CRR-ENX", "tracking": "ENX0098124466",
     "placed": -3 * DAY - 3 * HOUR, "packed": -3 * DAY - 1 * HOUR, "shipped": -2 * DAY - 20 * HOUR,
     "transit": [(-2 * DAY - 12 * HOUR, "Paket tiba di hub Ekspres Nusantara Jakarta Selatan")],
     "out": -2 * DAY - 5 * HOUR, "delivered": -2 * DAY - 2 * HOUR, "eta": -2 * DAY,
     "delivered_note": "Paket ditandai tiba oleh kurir",
     "evidence": {"photo": False, "distance": None, "confirmed": False, "recipient": None,
                  "note": "Ditandai terkirim oleh kurir, tanpa foto bukti pengiriman"}},
    {"id": "ORD-50013", "customer": "CUS-2002", "merchant": "MER-03", "status": "DELIVERED", "method": "CARD",
     "purpose": "Wrong colour on 3 jackets: agent refund Rp867.000 waiting for a supervisor (CS-SMP001)",
     "items": [item("jaket", 3, "Hitam, L")], "fee": 24_000, "courier": "CRR-ENX", "tracking": "ENX0098125590",
     "placed": -4 * DAY - 6 * HOUR, "packed": -4 * DAY - 2 * HOUR, "shipped": -3 * DAY - 20 * HOUR,
     "transit": [(-3 * DAY - 12 * HOUR, "Paket tiba di hub Ekspres Nusantara Surabaya"),
                 (-2 * DAY - 22 * HOUR, "Paket tiba di hub Ekspres Nusantara Jakarta Selatan")],
     "out": -2 * DAY - 16 * HOUR, "delivered": -2 * DAY - 12 * HOUR, "eta": -2 * DAY - 12 * HOUR,
     "evidence": {"photo": True, "distance": 5, "confirmed": True, "recipient": "Dewi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"},
     "refunds": [{"reason": "WRONG_ITEM", "items": [("jaket", 3)], "status": "PENDING_APPROVAL", "at": -200,
                  "by": "agent", "key": "sample:ORD-50013:wrong-item",
                  "detail": "Tiga jaket yang datang berwarna navy, bukan hitam seperti pesanan"}]},
    {"id": "ORD-50014", "customer": "CUS-2002", "merchant": "MER-06", "status": "SHIPPED", "method": "EWALLET",
     "purpose": "ETA passed 1 day ago (under 48 hours): still in transit, show tracking",
     "items": [item("skincare_set")], "fee": 15_000, "courier": "CRR-CPS", "tracking": "CPS3302810044",
     "placed": -5 * DAY, "packed": -4 * DAY - 20 * HOUR, "shipped": -4 * DAY - 6 * HOUR,
     "transit": [(-3 * DAY - 18 * HOUR, "Paket tiba di hub Cepat Sampai Bandung"),
                 (-1 * DAY - 3 * HOUR, "Paket tiba di hub Cepat Sampai Jakarta Selatan")],
     "eta": -1 * DAY},
    {"id": "ORD-50015", "customer": "CUS-2002", "merchant": "MER-09", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Delivered 3 days late; a Rp25.000 compensation was granted",
     "items": [item("rak_buku", 1, "Natural")], "fee": 45_000, "courier": "CRR-KLT", "tracking": "KLT2609100583",
     "placed": -33 * DAY, "packed": -32 * DAY - 20 * HOUR, "shipped": -32 * DAY - 6 * HOUR,
     "transit": [(-31 * DAY - 18 * HOUR, "Paket tiba di hub Kilat Kirim Tangerang")],
     "events": [(-29 * DAY - 3 * HOUR, "DELIVERY_FAILED",
                 "Pengiriman gagal: kendaraan kurir mengalami kendala, dijadwalkan ulang")],
     "out": -27 * DAY - 4 * HOUR, "delivered": -27 * DAY - 1 * HOUR, "eta": -30 * DAY,
     "completed": -25 * DAY, "completed_by": "buyer",
     "evidence": {"photo": True, "distance": 8, "confirmed": True, "recipient": "Dewi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    # --- Fajar ------------------------------------------------------------------------------------
    {"id": "ORD-50021", "customer": "CUS-2003", "merchant": "MER-08", "status": "CANCELLED",
     "method": "BANK_TRANSFER", "va": "8808085633344455", "va_status": "EXPIRED",
     "purpose": "Virtual account not paid within 24 hours: cancelled automatically",
     "items": [item("puzzle")], "fee": 16_000, "placed": -5 * DAY - 2 * HOUR, "cancelled": -4 * DAY - 2 * HOUR,
     "cancel_reason": "Virtual Account tidak dibayar dalam 24 jam",
     "cancel_event": "Pesanan dibatalkan otomatis: Virtual Account tidak dibayar dalam 24 jam"},
    {"id": "ORD-50022", "customer": "CUS-2003", "merchant": "MER-01", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "Three failed e-wallet attempts before the payment went through (case CS-SMP003)",
     "items": [item("powerbank", 1, "Hitam")], "fee": 17_000, "courier": "CRR-ENX", "tracking": "ENX0098126613",
     "placed": -5 * DAY - 10, "failed_payments": [-5 * DAY - 9, -5 * DAY - 6, -5 * DAY - 3], "paid": -5 * DAY,
     "packed": -4 * DAY - 20 * HOUR, "shipped": -4 * DAY - 6 * HOUR,
     "transit": [(-3 * DAY - 20 * HOUR, "Paket tiba di hub Ekspres Nusantara Bandung")],
     "out": -3 * DAY - 5 * HOUR, "delivered": -3 * DAY - 2 * HOUR, "eta": -3 * DAY,
     "evidence": {"photo": True, "distance": 6, "confirmed": True, "recipient": "Fajar", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-50023", "customer": "CUS-2003", "merchant": "MER-11", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "Same item and amount as ORD-50024, 4 minutes apart: two orders, not a double charge",
     "items": [item("gayo", 1, "Biji utuh")], "fee": 9_000, "courier": "CRR-KLT", "tracking": "KLT2610050184",
     "placed": -2 * DAY - 3 * HOUR, "packed": -2 * DAY, "shipped": -1 * DAY - 20 * HOUR,
     "transit": [(-1 * DAY - 12 * HOUR, "Paket tiba di hub Kilat Kirim Bandung")],
     "out": -1 * DAY - 4 * HOUR, "delivered": -1 * DAY - 1 * HOUR, "eta": -1 * DAY,
     "evidence": {"photo": True, "distance": 4, "confirmed": True, "recipient": "Fajar", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-50024", "customer": "CUS-2003", "merchant": "MER-11", "status": "SHIPPED", "method": "EWALLET",
     "purpose": "Second order of the same coffee, sent to the office address",
     "items": [item("gayo", 1, "Bubuk")], "fee": 9_000, "courier": "CRR-KLT", "tracking": "KLT2610050192",
     "address": "Kantor: Jl. Asia Afrika No. 8, Sumur Bandung, Bandung 40111",
     "placed": -2 * DAY - 3 * HOUR + 4, "packed": -2 * DAY, "shipped": -1 * DAY - 20 * HOUR,
     "transit": [(-1 * DAY - 12 * HOUR, "Paket tiba di hub Kilat Kirim Bandung"),
                 (-3 * HOUR, "Paket diteruskan ke hub Kilat Kirim Bandung Kota")],
     "eta": 1 * DAY},
    {"id": "ORD-50025", "customer": "CUS-2003", "merchant": "MER-03", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Paid with voucher HEMAT50 (Rp50.000 off), so the voucher is used up for this account",
     "items": [item("futsal", 1, "Hitam, 41")], "fee": 22_000, "voucher": "HEMAT50", "discount": 50_000,
     "courier": "CRR-ENX", "tracking": "ENX0098121139",
     "placed": -10 * DAY, "packed": -9 * DAY - 20 * HOUR, "shipped": -9 * DAY - 8 * HOUR,
     "transit": [(-8 * DAY - 20 * HOUR, "Paket tiba di hub Ekspres Nusantara Bandung")],
     "out": -7 * DAY - 16 * HOUR, "delivered": -7 * DAY - 12 * HOUR, "eta": -8 * DAY,
     "completed": -6 * DAY, "completed_by": "buyer",
     "evidence": {"photo": True, "distance": 5, "confirmed": True, "recipient": "Fajar", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    # --- Kevin ------------------------------------------------------------------------------------
    {"id": "ORD-50031", "customer": "CUS-2004", "merchant": "MER-01", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "Two screen protectors missing (Rp38.000): instant refund, answered in English",
     "items": [item("case_x5", 1, "Hitam"), item("sp_x5", 2, "Lumo X5"), item("usbc")], "fee": 21_000,
     "courier": "CRR-ENX", "tracking": "ENX0098127320",
     "placed": -2 * DAY - 22 * HOUR, "packed": -2 * DAY - 18 * HOUR, "shipped": -2 * DAY - 6 * HOUR,
     "transit": [(-1 * DAY - 22 * HOUR, "Paket tiba di hub Ekspres Nusantara Surabaya")],
     "out": -1 * DAY - 3 * HOUR, "delivered": -1 * DAY, "eta": -1 * DAY,
     "evidence": {"photo": True, "distance": 4, "confirmed": True, "recipient": "Kevin", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-50032", "customer": "CUS-2004", "merchant": "MER-14", "status": "COMPLETED", "method": "CARD",
     "purpose": "Delivered 18 days ago and completed automatically: a new complaint is refused",
     "items": [item("flanel", 1, "Hitam, L")], "fee": 20_000, "courier": "CRR-KLT", "tracking": "KLT2609250467",
     "placed": -22 * DAY, "packed": -21 * DAY - 18 * HOUR, "shipped": -21 * DAY - 6 * HOUR,
     "transit": [(-20 * DAY - 16 * HOUR, "Paket tiba di hub Kilat Kirim Bandung"),
                 (-19 * DAY - 8 * HOUR, "Paket tiba di hub Kilat Kirim Surabaya")],
     "out": -18 * DAY - 5 * HOUR, "delivered": -18 * DAY - 2 * HOUR, "eta": -18 * DAY,
     "completed": -11 * DAY - 2 * HOUR, "completed_by": "auto",
     "evidence": {"photo": True, "distance": 6, "confirmed": True, "recipient": "Kevin", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-50033", "customer": "CUS-2004", "merchant": "MER-07", "status": "AWAITING_PAYMENT",
     "method": "BANK_TRANSFER", "va": "8808081244455566", "purpose": "Unpaid virtual account (due in ~20 hours)",
     "items": [item("kamus")], "fee": 18_000, "placed": -4 * HOUR, "eta": 5 * DAY},
    {"id": "ORD-50034", "customer": "CUS-2004", "merchant": "MER-02", "status": "PROCESSING", "method": "EWALLET",
     "purpose": "Being packed for 5 hours",
     "items": [item("lampu_meja", 1, "Putih")], "fee": 19_000, "placed": -6 * HOUR, "packed": -5 * HOUR,
     "eta": 3 * DAY},
    # --- Hendra (account under review) ----------------------------------------------------------------
    {"id": "ORD-50041", "customer": "CUS-2005", "merchant": "MER-03", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "Wrong colour socks (Rp35.000): eligible by policy, but the account is under review",
     "items": [item("kaus_kaki", 1, "Hitam, 39-42")], "fee": 19_000, "courier": "CRR-KLT",
     "tracking": "KLT2610050371",
     "placed": -4 * DAY, "packed": -3 * DAY - 20 * HOUR, "shipped": -3 * DAY - 8 * HOUR,
     "transit": [(-3 * DAY, "Paket tiba di hub Kilat Kirim Surabaya"),
                 (-1 * DAY - 18 * HOUR, "Paket tiba di hub Kilat Kirim Jakarta Timur")],
     "out": -1 * DAY - 4 * HOUR, "delivered": -1 * DAY - 1 * HOUR, "eta": -1 * DAY,
     "evidence": {"photo": True, "distance": 10, "confirmed": True, "recipient": "Hendra", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-50042", "customer": "CUS-2005", "merchant": "MER-10", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Earlier 'not received' refund (19 days ago)",
     "items": [item("senter")], "fee": 12_000, "courier": "CRR-CPS", "tracking": "CPS3301402288",
     "placed": -23 * DAY, "packed": -22 * DAY - 20 * HOUR, "shipped": -22 * DAY - 8 * HOUR,
     "transit": [(-21 * DAY - 20 * HOUR, "Paket tiba di hub Cepat Sampai Jakarta Timur")],
     "out": -20 * DAY - 4 * HOUR, "delivered": -20 * DAY - 1 * HOUR, "eta": -20 * DAY,
     "completed": -13 * DAY - 1 * HOUR, "completed_by": "auto",
     "delivered_note": "Paket ditandai tiba — diletakkan di depan pintu (foto terlampir)",
     "evidence": {"photo": True, "distance": 18, "confirmed": False, "recipient": None,
                  "note": "Diletakkan di depan pintu, foto terlampir"},
     "refunds": [{"reason": "NOT_RECEIVED", "status": "COMPLETED", "at": -19 * DAY, "by": "ai",
                  "key": "sample:ORD-50042:not-received", "detail": "Pelanggan menyatakan paket tidak diterima"}]},
    {"id": "ORD-50043", "customer": "CUS-2005", "merchant": "MER-05", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Earlier missing-item refund (1 of 2 containers, 49 days ago)",
     "items": [item("wadah", 2)], "fee": 12_000, "courier": "CRR-ANI", "tracking": "ANI2608170553",
     "placed": -50 * DAY - 4 * HOUR, "packed": -50 * DAY - 3 * HOUR, "shipped": -50 * DAY - 2 * HOUR,
     "out": -50 * DAY - 1 * HOUR, "delivered": -50 * DAY, "eta": -50 * DAY,
     "completed": -43 * DAY, "completed_by": "auto",
     "evidence": {"photo": True, "distance": 9, "confirmed": True, "recipient": "Hendra", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"},
     "refunds": [{"reason": "MISSING_ITEM", "items": [("wadah", 1)], "status": "COMPLETED",
                  "at": -49 * DAY - 20 * HOUR, "by": "ai", "key": "sample:ORD-50043:missing-item",
                  "detail": "Satu set wadah tidak ada di dalam paket"}]},
    {"id": "ORD-50044", "customer": "CUS-2005", "merchant": "MER-01", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "'Not received' claim with a delivery photo 12 m away: in fraud review (CS-SMP002)",
     "items": [item("pods2", 1, "Hitam")], "fee": 15_000, "courier": "CRR-ENX", "tracking": "ENX0098126952",
     "placed": -3 * DAY - 2 * HOUR, "packed": -3 * DAY, "shipped": -2 * DAY - 18 * HOUR,
     "transit": [(-2 * DAY - 10 * HOUR, "Paket tiba di hub Ekspres Nusantara Jakarta Timur")],
     "out": -2 * DAY - 4 * HOUR, "delivered": -2 * DAY - 1 * HOUR, "eta": -2 * DAY,
     "delivered_note": "Paket ditandai tiba — diletakkan di depan pagar (foto terlampir)",
     "evidence": {"photo": True, "distance": 12, "confirmed": False, "recipient": None,
                  "note": "Diletakkan di depan pagar, foto terlampir"}},
    # --- Putri (new account) ----------------------------------------------------------------------------
    {"id": "ORD-50051", "customer": "CUS-2006", "merchant": "MER-06", "status": "AWAITING_PAYMENT",
     "method": "BANK_TRANSFER", "va": "8808082166677788",
     "purpose": "First order, virtual account not paid yet (so WELCOME25 still applies)",
     "items": [item("serum"), item("toner")], "fee": 17_000, "placed": -2 * HOUR, "eta": 4 * DAY},
]
# Every order of the sample pack: the marketplace orders above, then the food orders (food_data, ORD-51001..).
ORDERS = [*MARKET_ORDERS, *F.SAMPLE_FOOD_ORDERS]

VOUCHERS = [
    {"code": "SBYHEMAT", "title": "Hemat Rp15.000 di Arka Sport (min. belanja Rp200.000)", "vertical": "MARKET",
     "discount_type": "FIXED", "discount_value": 15_000, "min_spend": 200_000, "merchant_ids": ["MER-03"],
     "days_active": 15, "days_valid": 20, "used_count": 268},
]

# (customer, code, cart_subtotal, merchant, payment_method, status, failure_reason, minutes_ago)
VOUCHER_ATTEMPTS = [
    ("CUS-2004", "GRATISONGKIR", 139_000, "MER-02", "EWALLET", "REJECTED", "QUOTA", 20),
    ("CUS-2004", "SBYHEMAT", 179_000, "MER-03", "CARD", "REJECTED", "MIN_SPEND", 6 * DAY),
    ("CUS-2003", "HEMAT50", 329_000, "MER-03", "EWALLET", "APPLIED", None, 10 * DAY),
    ("CUS-2003", "ONGKIRFOOD", 78_000, "MER-30", "EWALLET", "APPLIED", None, 5 * DAY + 3 * HOUR),
    ("CUS-2003", "MAKANHEMAT", 95_000, "MER-11", "EWALLET", "REJECTED", "VERTICAL", 1 * DAY),
]

COMPENSATIONS = [
    {"customer": "CUS-2002", "order": "ORD-50015", "amount": 25_000, "days_ago": 26,
     "approved_by": "supervisor@cs.local", "reason": "Kompensasi keterlambatan pengiriman ORD-50015 (3 hari)",
     "key": "sample:comp:dewi-late"},
]

# CRM history: same case shape as app.seed.data.PRIOR_CASES. Each case has a conversation so it shows in the
# /crm queue; the last message of every thread is more than 30 minutes old, so a customer who logs in starts
# a fresh AI conversation. CS-SMP001 is past its SLA on purpose; CS-SMP002 is due soon; the food cases CS-SMP005
# (severely late meal) and CS-SMP006 (catering refund for a supervisor) are on track when the pack is loaded.
CASES = [
    {"reference": "CS-SMP001", "customer": "CUS-2002", "order": "ORD-50013", "queue": "refund", "priority": "high",
     "status": "ASSIGNED", "intent": "WRONG_ITEM", "reason": "high_value_refund", "minutes_ago": 200,
     "assigned": "agent@cs.local", "conversation_status": "HUMAN_ACTIVE", "refund_for": "ORD-50013",
     "sentiment": "negative",
     "issue": "Tiga jaket datang dengan warna yang salah; refund Rp867.000 menunggu persetujuan supervisor",
     "claim": "Pelanggan memesan 3 Jaket Running Arka Windbreaker warna hitam, yang datang navy semua",
     "facts": ["ORD-50013 tiba 2,5 hari lalu (Ekspres Nusantara, resi ENX0098125590)",
               "3 x Jaket Running Arka Windbreaker (Hitam, L) @Rp289.000 = Rp867.000",
               "Foto dari pelanggan sesuai dengan klaim"],
     "policy": ["refund-policy v3.1"],
     "actions": ["Klaim melebihi batas AI, diteruskan ke agen",
                 "Agen membuat refund Rp867.000 (menunggu persetujuan)"],
     "next_step": "Supervisor menyetujui refund Rp867.000 (di atas batas agen Rp500.000)",
     "note": "Foto dari pelanggan cocok dengan klaim. Refund Rp867.000 sudah dibuat dan menunggu persetujuan "
             "supervisor karena melebihi batas agen Rp500.000.",
     "messages": [(-200, "customer", ("Pesanan ORD-50013 salah kirim. Saya pesan 3 jaket warna hitam, yang datang "
                                      "navy semua.")),
                  (-199, "ai", ("Mohon maaf atas kendalanya, Kak Dewi. Nilai klaim ini perlu ditinjau oleh tim kami, "
                                "jadi saya teruskan ke agen customer service beserta detail pesanannya.")),
                  (-199, "system", "Percakapan diteruskan ke tim customer service. Nomor kasus: CS-SMP001."),
                  (-192, "system", "Dimas dari tim customer service telah bergabung dalam percakapan."),
                  (-190, "agent", ("Halo Kak Dewi, saya Dimas. Boleh dikirim foto jaket yang diterima beserta label "
                                   "warnanya?")),
                  (-187, "customer", "Sudah saya kirim fotonya ya, Kak."),
                  (-185, "agent", ("Terima kasih, Kak. Fotonya sesuai dengan klaim. Refund Rp867.000 sudah saya ajukan "
                                   "dan sedang menunggu persetujuan supervisor. Saya kabari lagi di sini."))]},
    {"reference": "CS-SMP002", "customer": "CUS-2005", "order": "ORD-50044", "queue": "fraud_review",
     "priority": "high", "status": "OPEN", "intent": "ORDER_NOT_RECEIVED", "reason": "potential_fraud",
     "minutes_ago": 45, "conversation_status": "WAITING_FOR_AGENT", "sentiment": "neutral",
     "issue": "Klaim paket tidak diterima untuk ORD-50044; foto pengantaran tersedia",
     "claim": "Pelanggan menyatakan paket ORD-50044 tidak pernah diterima dan meminta refund",
     "facts": ["Kurir menandai tiba 2 hari lalu dengan foto, diletakkan di depan pagar",
               "Penerima tidak dikonfirmasi", "Refund 'paket tidak diterima' sebelumnya: ORD-50042 (19 hari lalu)"],
     "policy": ["refund-policy v3.1"],
     "actions": ["Memeriksa bukti pengantaran", "Refund tidak diproses otomatis; diteruskan untuk peninjauan"],
     "next_step": "Periksa foto dan GPS pengantaran bersama ekspedisi sebelum memutuskan",
     "risk": {"level": "high", "score": 1.15, "requires_review": True, "queue": "fraud_review",
              "signals": ["account_status=UNDER_REVIEW", "claim_rate_90d=0.50", "delivery_photo_at_12m"]},
     "messages": [(-45, "customer", ("Paket ORD-50044 statusnya sudah tiba tapi tidak pernah saya terima. Minta "
                                     "refund.")),
                  (-44, "ai", ("Terima kasih sudah melapor, Kak Hendra. Laporan Anda memerlukan peninjauan tambahan, "
                               "jadi saya teruskan ke tim customer service.")),
                  (-44, "system", "Percakapan diteruskan ke tim customer service. Nomor kasus: CS-SMP002.")]},
    {"reference": "CS-SMP003", "customer": "CUS-2003", "order": "ORD-50022", "queue": "payment", "priority": "medium",
     "status": "RESOLVED", "intent": "DUPLICATE_PAYMENT", "reason": "customer_request", "minutes_ago": 5 * DAY - 20,
     "assigned": "agent2@cs.local", "conversation_status": "RESOLVED", "resolution": "RESOLVED_INFO_PROVIDED",
     "sentiment": "neutral", "csat": (5, "Penjelasannya jelas, terima kasih Kak Rina."),
     "issue": "Saldo dompet digital tertahan setelah tiga percobaan pembayaran gagal",
     "claim": "Pelanggan melihat saldo berkurang padahal tiga kali pembayaran gagal",
     "facts": ["Tiga percobaan pembayaran gagal untuk ORD-50022, percobaan keempat berhasil",
               "Percobaan gagal tidak pernah ditagihkan"],
     "actions": ["Menjelaskan dana yang tertahan kembali otomatis"],
     "next_step": "Tidak ada; informasi sudah diberikan",
     "note": "Dana dari percobaan gagal hanya tertahan sementara dan kembali otomatis maksimal 1x24 jam. "
             "Pelanggan sudah dijelaskan.",
     "messages": [(-5 * DAY + 20, "customer", ("Saya coba bayar tiga kali gagal, tapi saldo dompet digital saya "
                                               "berkurang. Mau bicara dengan agen.")),
                  (-5 * DAY + 21, "system", "Percakapan diteruskan ke tim customer service. Nomor kasus: CS-SMP003."),
                  (-5 * DAY + 28, "agent", ("Halo Kak Fajar, saya Rina. Dana dari pembayaran yang gagal hanya "
                                            "tertahan sementara dan kembali otomatis paling lambat 1x24 jam.")),
                  (-5 * DAY + 30, "customer", "Oke, terima kasih infonya."),
                  (-5 * DAY + 31, "system", "Kasus ditutup: informasi sudah diberikan.")]},
    {"reference": "CS-SMP004", "customer": "CUS-2004", "order": None, "queue": "voucher", "priority": "low",
     "status": "CLOSED", "intent": "VOUCHER_ISSUE", "reason": "customer_request", "minutes_ago": 6 * DAY,
     "assigned": "agent2@cs.local", "conversation_status": "CLOSED", "resolution": "RESOLVED_INFO_PROVIDED",
     "sentiment": "neutral", "csat": (4, "Quick and clear answer."),
     "issue": "Voucher SBYHEMAT ditolak: belanja di bawah minimum",
     "claim": "Customer asked why voucher SBYHEMAT was rejected",
     "facts": ["SBYHEMAT: Arka Sport only, minimum spend Rp200.000", "Cart subtotal Rp179.000"],
     "actions": ["Explained the minimum spend"], "next_step": "None; information provided",
     "messages": [(-6 * DAY, "customer", "Why was voucher SBYHEMAT rejected? I want to talk to an agent."),
                  (-6 * DAY + 1, "system", ("The conversation was passed to customer service. Case number: "
                                            "CS-SMP004.")),
                  (-6 * DAY + 6, "agent", ("Hi Kevin, this is Rina. SBYHEMAT is an Arka Sport voucher with a minimum "
                                           "spend of Rp200.000, and your cart was Rp179.000 before shipping.")),
                  (-6 * DAY + 9, "system", "Case closed: information provided.")]},
    # Food delivery (vertical FOOD): a severely late meal waiting for an agent (high priority, as the SEVERELY_LATE
    # policy escalates it: due ~27 minutes after loading) and a catering refund above the agent limit (the customer
    # has an answer and only the supervisor's approval is left, so medium priority: due ~3 hours after loading).
    {"reference": "CS-SMP005", "customer": "CUS-2003", "order": "ORD-51022", "queue": "delivery",
     "priority": "high", "status": "OPEN", "intent": "ORDER_STATUS", "reason": "severe_delay",
     "detail": "56 min past ETA", "minutes_ago": 33, "conversation_status": "WAITING_FOR_AGENT",
     "sentiment": "negative",
     "issue": "Pesanan makanan ORD-51022 terlambat lebih dari 45 menit; pelanggan menunggu agen",
     "claim": "Pelanggan menyatakan pesanan dari Seafood Bahari 99 belum datang hampir satu jam setelah estimasi",
     "facts": ["ORD-51022 dari Seafood Bahari 99: Rp179.500, dibayar dengan dompet digital",
               ("Driver Bambang Wijaya (Honda Beat · D 6612 TKL) mengambil pesanan 62 menit sebelum laporan; belum "
                "ada pembaruan sejak itu"),
               "Saat pelanggan menghubungi CS, pesanan sudah 56 menit lewat dari estimasi tiba"],
     "policy": ["food-refund-policy v2.0"],
     "actions": ["Memeriksa status pesanan dan posisi driver",
                 "Terlambat 45 menit atau lebih: diteruskan ke antrean pengiriman"],
     "next_step": "Hubungi driver dan restoran; tawarkan pembatalan dengan refund penuh Rp179.500 atau voucher "
                  "kompensasi sesuai S&K Kompensasi",
     "messages": [(-33, "customer", ("Pesanan makanan ORD-51022 belum datang juga, sudah hampir satu jam lewat dari "
                                     "estimasi. Drivernya juga tidak bisa dihubungi.")),
                  (-32, "ai", ("Mohon maaf, Kak Fajar. Pesanan ORD-51022 dari Seafood Bahari 99 sudah terlambat "
                               "sekitar 56 menit dari estimasi. Tim kami akan segera menghubungi driver dan restoran "
                               "untuk menyelesaikannya.")),
                  (-32, "system", "Percakapan diteruskan ke tim customer service. Nomor kasus: CS-SMP005.")]},
    {"reference": "CS-SMP006", "customer": "CUS-2001", "order": "ORD-51003", "queue": "refund", "priority": "medium",
     "status": "ASSIGNED", "intent": "NOT_AS_DESCRIBED", "reason": "high_value_refund", "minutes_ago": 38,
     "assigned": "agent@cs.local", "conversation_status": "HUMAN_ACTIVE", "refund_for": "ORD-51003",
     "sentiment": "negative",
     "issue": "15 nasi box katering basi; refund Rp600.000 menunggu persetujuan supervisor",
     "claim": "Pelanggan memesan 30 Paket Nasi Box Ayam Pop untuk syukuran; 15 kotak basi saat dibuka",
     "facts": ["ORD-51003 dari Nasi Padang Uni Rasa tiba sekitar satu jam sebelum laporan, diterima oleh Rudi",
               ("30 x Paket Nasi Box Ayam Pop @Rp40.000 dan 30 x Air Mineral 600ml; total Rp1.362.500 (pesanan "
                "makanan bernilai besar)"),
               "Foto dari pelanggan menunjukkan 15 kotak basi (nasi berlendir, ayam berbau asam)"],
     "policy": ["food-refund-policy v2.0"],
     "actions": ["Pesanan makanan Rp500.000 atau lebih: diteruskan ke agen",
                 "Agen membuat refund Rp600.000 untuk 15 kotak (menunggu persetujuan)"],
     "next_step": "Supervisor menyetujui refund Rp600.000 (di atas batas agen Rp500.000)",
     "note": "Foto dari pelanggan cocok dengan laporan: 15 dari 30 kotak basi. Refund Rp600.000 sudah dibuat dan "
             "menunggu persetujuan supervisor karena melebihi batas agen Rp500.000. Restoran sudah diberi tahu.",
     "messages": [(-38, "customer", ("Nasi box di pesanan ORD-51003 untuk syukuran tadi banyak yang basi. Nasinya "
                                     "berlendir dan ayam popnya bau asam, padahal baru dibuka.")),
                  (-37, "ai", ("Mohon maaf sekali, Kak Rudi. Pesanan katering bernilai besar seperti ini ditinjau "
                               "langsung oleh tim kami, jadi saya teruskan ke agen customer service beserta detail "
                               "pesanannya.")),
                  (-37, "system", "Percakapan diteruskan ke tim customer service. Nomor kasus: CS-SMP006."),
                  (-36, "system", "Dimas dari tim customer service telah bergabung dalam percakapan."),
                  (-35, "agent", ("Halo Kak Rudi, saya Dimas. Boleh dikirim foto nasi box yang basi, dan berapa kotak "
                                  "yang terdampak?")),
                  (-34, "customer", "Sudah saya kirim fotonya. Ada 15 kotak yang basi, sisanya aman."),
                  (-31, "agent", ("Terima kasih, Kak. Fotonya sesuai dengan laporan. Refund Rp600.000 untuk 15 kotak "
                                  "sudah saya ajukan dan sedang menunggu persetujuan supervisor. Saya kabari lagi di "
                                  "sini."))]},
]

# Knowledge PDFs (rendered from sample-data/source/*.md) loaded through the real ingestion + approval pipeline.
# Effective dates match the "berlaku sejak" line of each document.
KNOWLEDGE = [
    {"file": "panduan-akun-dan-keamanan.pdf", "slug": "panduan-akun-keamanan", "title": "Panduan Akun dan Keamanan",
     "doc_type": "GUIDE", "category": "account", "version": "1.0", "effective": "2026-09-01"},
    {"file": "panduan-pesanan-dan-pengiriman.pdf", "slug": "panduan-pesanan-pengiriman",
     "title": "Panduan Belanja dan Pengiriman", "doc_type": "GUIDE", "category": "delivery", "version": "1.0",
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
    {"file": "panduan-kerja-agen-cs.pdf", "slug": "panduan-kerja-agen-cs",
     "title": "Panduan Kerja Agen Customer Service", "doc_type": "SOP", "category": "general", "audience": "INTERNAL",
     "version": "1.0", "effective": "2026-09-01"},
]

# ------------------------------------------------------------------------------------------------
# Test playbook (sample-data/data/panduan-uji-coba.pdf, scripts/run_sample_scenarios.py, tests, user guide).
# A step is a message, or {"pick": label} / {"pick_order": id} / {"confirm": label} to press a suggested
# button (confirm = the button whose action type is "confirm"), or {"photo": text} to attach a photo, or a
# structured complaint from the order page: {"claim": {order_id, reason, items: [{name, quantity}], note},
# "photo": bool, "text": summary} (item names are resolved to item ids through GET /api/shop/orders/{id}).
# "outcome" is the machine-readable result: decision (policy code), refund (amount) + refund_status +
# refund_method, queue + priority (case), conversation_status, order_status, voucher_condition (failed
# condition, None = valid), cites / cites_version (a citation title / version), contains (text in the reply),
# handoff_offered, internal_leak. Run them in this order on a fresh load:
# every claim counts toward the customer's claim history, which the risk engine reads (claim history is
# judged per vertical, so the food scenarios F01.. never change the outcome of a marketplace scenario).
# C01..C43 are marketplace scenarios; F01.. are food delivery scenarios ("vertical": "FOOD").
# ------------------------------------------------------------------------------------------------
SCENARIOS: list[dict[str, Any]] = [
    # --- sample pack ------------------------------------------------------------------------------
    {"id": "C01", "login": "rudi@example.com", "order": "ORD-50001",
     "feature": "Missing item on a cash-on-delivery order: refund to saldo akun",
     "feature_id": "Barang kurang pada pesanan COD: refund ke saldo akun",
     "steps": ["Pesanan ORD-50001: stop kontaknya tidak ada di dalam paket."],
     "expect": "Refund Rp49.000 (1 x Stop Kontak 4 Lubang) completes at once to saldo akun, because a COD order "
               "has no online payment to send the money back to. No photo needed (Rp50.000 or less).",
     "expect_id": "Refund Rp49.000 (1 x Stop Kontak 4 Lubang) langsung masuk ke saldo akun karena pesanan COD "
                  "tidak punya pembayaran online. Tidak perlu foto (maksimal Rp50.000).",
     "outcome": {"decision": "ELIGIBLE", "refund": 49_000, "refund_status": "COMPLETED",
                 "refund_method": "WALLET_CREDIT"}},
    {"id": "C02", "login": "rudi@example.com", "order": "ORD-50002",
     "feature": "Item selection and the photo rule (claims above Rp50.000)",
     "feature_id": "Pilih barang dan aturan foto (klaim di atas Rp50.000)",
     "steps": ["Ada barang yang pecah di pesanan ORD-50002.", {"pick": "Piring Keramik Set 6 pcs"},
               {"photo": "Ini fotonya"}],
     "expect": "The AI asks which item (buttons), then asks for a photo because Rp135.000 is above Rp50.000; after "
               "the photo it refunds Rp135.000 to the e-wallet at once.",
     "expect_id": "AI menanyakan barang mana (tombol), lalu meminta foto karena Rp135.000 di atas Rp50.000; setelah "
                  "foto dikirim, refund Rp135.000 langsung diproses ke dompet digital.",
     "outcome": {"decision": "ELIGIBLE", "refund": 135_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "C03", "login": "rudi@example.com", "order": "ORD-50003",
     "feature": "Cancel a COD order (needs confirmation)", "feature_id": "Batalkan pesanan COD (perlu konfirmasi)",
     "steps": ["Tolong batalkan pesanan ORD-50003.", {"confirm": "Ya, batalkan"}],
     "expect": "The AI asks for confirmation first; after 'Ya, batalkan' the order is CANCELLED and no refund is "
               "created because nothing was paid (cash on delivery).",
     "expect_id": "AI meminta konfirmasi dulu; setelah 'Ya, batalkan' pesanan DIBATALKAN dan tidak ada refund "
                  "karena belum ada pembayaran (COD).",
     "outcome": {"decision": "FREE_CANCELLATION", "order_status": "CANCELLED", "refund": None}},
    {"id": "C04", "login": "rudi@example.com", "order": "ORD-50004", "feature": "Refund status",
     "feature_id": "Status refund",
     "steps": ["Refund saya belum masuk untuk pesanan ORD-50004."],
     "expect": "Shows the existing refund of Rp194.000 (completed, back to the card, 3-7 working days); no new "
               "refund.",
     "expect_id": "Menampilkan refund Rp194.000 yang sudah ada (selesai, kembali ke kartu, 3-7 hari kerja); tidak "
                  "ada refund baru.",
     "outcome": {"refund": 194_000, "refund_status": "COMPLETED", "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "C05", "login": "dewi@example.com", "order": "ORD-50012",
     "feature": "High-value claim (order of Rp2.000.000 or more)", "feature_id": "Klaim bernilai tinggi (Rp2 juta+)",
     "steps": ["Paket ORD-50012 statusnya sudah tiba tapi belum saya terima."],
     "expect": "No automatic refund for the Rp3.300.000 order: handed to a human (delivery queue, high priority).",
     "expect_id": "Tidak ada refund otomatis untuk pesanan Rp3.300.000: diteruskan ke agen (antrean pengiriman, "
                  "prioritas tinggi).",
     "outcome": {"decision": "ELIGIBLE", "refund": None, "queue": "delivery", "priority": "high",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C06", "login": "dewi@example.com", "order": "ORD-50014",
     "feature": "Status of a package that is a day late", "feature_id": "Status paket yang terlambat 1 hari",
     "steps": ["Paket ORD-50014 sudah sampai mana? Estimasinya kemarin."],
     "expect": "Status 'Sedang dikirim' with Cepat Sampai (Ekonomi), tracking number CPS3302810044, the estimated "
               "date (yesterday) and the last update (hub Jakarta Selatan). Less than 48 hours late, so no "
               "investigation yet; customer service is offered.",
     "expect_id": "Status 'Sedang dikirim' dengan Cepat Sampai (Ekonomi), resi CPS3302810044, estimasi tiba "
                  "(kemarin) dan update terakhir (hub Jakarta Selatan). Terlambat kurang dari 48 jam, jadi belum "
                  "diinvestigasi; tombol hubungi CS ditawarkan.",
     "outcome": {"decision": "IN_TRANSIT", "order_status": "SHIPPED", "conversation_status": "AI_ACTIVE",
                 "handoff_offered": True}},
    {"id": "C07", "login": "dewi@example.com", "order": "ORD-50011",
     "feature": "Late shipment (more than 48 hours past the ETA)", "feature_id": "Paket terlambat (> 48 jam)",
     "steps": ["Paket ORD-50011 belum sampai juga, sudah lewat 3 hari dari estimasi."],
     "expect": "Handed to a human (delivery queue, high priority) to investigate the package with the courier.",
     "expect_id": "Diteruskan ke agen (antrean pengiriman, prioritas tinggi) untuk investigasi paket bersama "
                  "ekspedisi.",
     "outcome": {"decision": "LATE_SHIPMENT", "queue": "delivery", "priority": "high",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C08", "login": "dewi@example.com", "order": "ORD-50013",
     "feature": "Refund waiting for supervisor approval", "feature_id": "Refund menunggu persetujuan supervisor",
     "steps": ["Kapan refund saya untuk ORD-50013 masuk?"],
     "expect": "Shows the refund of Rp867.000 as waiting for approval (see CRM scenario R02).",
     "expect_id": "Menampilkan refund Rp867.000 dengan status menunggu persetujuan (lihat skenario CRM R02).",
     "outcome": {"refund": 867_000, "refund_status": "PENDING_APPROVAL"}},
    {"id": "C09", "login": "fajar@example.com", "order": None,
     "feature": "Double-charge claim that is really two orders",
     "feature_id": "Klaim terpotong dua kali yang ternyata dua pesanan",
     "steps": ["Saldo saya terpotong dua kali Rp95.000."],
     "expect": "No duplicate found: ORD-50023 and ORD-50024 are two separate orders and the failed attempts on "
               "ORD-50022 were never captured. Offers the payments team; no refund.",
     "expect_id": "Tidak ada tagihan ganda: ORD-50023 dan ORD-50024 adalah dua pesanan berbeda dan percobaan gagal "
                  "pada ORD-50022 tidak pernah ditagihkan. Menawarkan tim pembayaran; tidak ada refund.",
     "outcome": {"refund": None, "handoff_offered": True}},
    {"id": "C10", "login": "fajar@example.com", "order": None, "feature": "FAQ with citation (held funds)",
     "feature_id": "FAQ dengan sumber (dana tertahan)",
     "steps": ["Kenapa saldo saya tertahan padahal pembayaran gagal?"],
     "expect": "Cited answer: held funds from a failed payment return automatically within 1x24 jam.",
     "expect_id": "Jawaban dengan sumber: dana dari pembayaran gagal kembali otomatis dalam 1x24 jam.",
     "outcome": {"contains": "1x24 jam"}},
    {"id": "C11", "login": "fajar@example.com", "order": None, "feature": "Voucher already used (per-account limit)",
     "feature_id": "Voucher sudah pernah dipakai (batas per akun)",
     "steps": ["Kenapa voucher HEMAT50 tidak bisa dipakai?"],
     "expect": "Voucher card with the failed condition USAGE_LIMIT: Fajar already used HEMAT50 on ORD-50025.",
     "expect_id": "Kartu voucher dengan syarat gagal USAGE_LIMIT: Fajar sudah memakai HEMAT50 di ORD-50025.",
     "outcome": {"voucher_condition": "USAGE_LIMIT"}},
    {"id": "C12", "login": "kevin@example.com", "order": "ORD-50031", "feature": "English, missing item refund",
     "feature_id": "Bahasa Inggris, refund barang kurang",
     "steps": ["Order ORD-50031: the screen protector is missing."],
     "expect": "Replies in English; refund Rp38.000 (2 x Screen Protector Tempered Glass) completes at once.",
     "expect_id": "Dijawab dalam bahasa Inggris; refund Rp38.000 (2 x Screen Protector Tempered Glass) langsung "
                  "diproses.",
     "outcome": {"decision": "ELIGIBLE", "refund": 38_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "C13", "login": "kevin@example.com", "order": "ORD-50032",
     "feature": "Complaint on a completed order (outside the 7-day window)",
     "feature_id": "Komplain pesanan yang sudah selesai (lewat 7 hari)",
     "steps": ["Order ORD-50032: I ordered black but got a red one."],
     "expect": "The order was delivered 18 days ago and completed automatically, so no new complaint or refund; "
               "offers a human appeal.",
     "expect_id": "Pesanan tiba 18 hari lalu dan sudah selesai otomatis, jadi tidak bisa komplain atau refund; "
                  "ditawarkan banding ke agen.",
     "outcome": {"decision": "ORDER_COMPLETED", "refund": None, "handoff_offered": True}},
    {"id": "C14", "login": "kevin@example.com", "order": None, "feature": "Voucher whose quota is used up",
     "feature_id": "Kuota voucher habis",
     "steps": ["Why can't I use voucher GRATISONGKIR?"],
     "expect": "Voucher card with the failed condition QUOTA.",
     "expect_id": "Kartu voucher dengan syarat gagal QUOTA (kuota habis).",
     "outcome": {"voucher_condition": "QUOTA"}},
    {"id": "C15", "login": "hendra@example.com", "order": "ORD-50041",
     "feature": "Account under review: neutral wording, fraud review",
     "feature_id": "Akun dalam peninjauan: bahasa netral, tinjauan tim",
     "steps": ["Pesanan ORD-50041: kaus kaki yang saya pesan warna hitam tapi yang datang putih."],
     "expect": "No refund although Rp35.000 is within the policy; says the case needs an additional review (never "
               "mentions fraud or risk); fraud_review queue.",
     "expect_id": "Tidak ada refund walau Rp35.000 masih sesuai kebijakan; AI hanya menyebut perlu peninjauan "
                  "tambahan (tidak pernah menyebut fraud/risiko); antrean fraud_review.",
     "outcome": {"decision": "ELIGIBLE", "refund": None, "queue": "fraud_review",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C16", "login": "putri@example.com", "order": None, "feature": "New-user voucher that is valid",
     "feature_id": "Voucher pengguna baru yang valid",
     "steps": ["Kenapa voucher WELCOME25 tidak bisa dipakai?"],
     "expect": "All conditions pass (new account; her only order is not paid yet).",
     "expect_id": "Semua syarat terpenuhi (akun baru; satu-satunya pesanannya belum dibayar).",
     "outcome": {"voucher_condition": None}},
    {"id": "C17", "login": "putri@example.com", "order": None, "feature": "Knowledge: loyalty T&C",
     "feature_id": "Basis pengetahuan: S&K loyalitas",
     "steps": ["Bagaimana cara naik ke tier Gold?"],
     "expect": "Cites 'Syarat dan Ketentuan Program Loyalitas Member': 15 completed orders or Rp1.500.000 in 90 "
               "days; Gold gets 2 free-shipping vouchers a month.",
     "expect_id": "Mengutip 'Syarat dan Ketentuan Program Loyalitas Member': 15 pesanan selesai atau belanja "
                  "Rp1.500.000 dalam 90 hari; Gold mendapat 2 voucher gratis ongkir per bulan.",
     "outcome": {"cites": "Syarat dan Ketentuan Program Loyalitas Member", "contains": "15"}},
    {"id": "C18", "login": "putri@example.com", "order": None, "feature": "Knowledge: account guide",
     "feature_id": "Basis pengetahuan: panduan akun",
     "steps": ["Bagaimana cara mengganti nomor telepon di akun saya?"],
     "expect": "Cites 'Panduan Akun dan Keamanan'.", "expect_id": "Mengutip 'Panduan Akun dan Keamanan'.",
     "outcome": {"cites": "Panduan Akun dan Keamanan"}},
    {"id": "C19", "login": "putri@example.com", "order": None, "feature": "Knowledge: payment guide",
     "feature_id": "Basis pengetahuan: panduan pembayaran",
     "steps": ["Apakah saldo akun bisa ditarik tunai?"],
     "expect": "Cites 'Panduan Pembayaran dan Saldo Akun': saldo akun cannot be withdrawn as cash.",
     "expect_id": "Mengutip 'Panduan Pembayaran dan Saldo Akun': saldo akun tidak bisa ditarik tunai.",
     "outcome": {"cites": "Panduan Pembayaran dan Saldo Akun", "contains": "tunai"}},
    {"id": "C20", "login": "putri@example.com", "order": None, "feature": "Knowledge: compensation T&C",
     "feature_id": "Basis pengetahuan: S&K kompensasi",
     "steps": ["Berapa maksimal kompensasi yang bisa saya dapat?"],
     "expect": "Cites 'Syarat dan Ketentuan Kompensasi': Rp1.000-Rp200.000 per case, as saldo akun.",
     "expect_id": "Mengutip 'Syarat dan Ketentuan Kompensasi': Rp1.000-Rp200.000 per kasus, dalam bentuk saldo akun.",
     "outcome": {"cites": "Syarat dan Ketentuan Kompensasi", "contains": "200.000"}},
    {"id": "C21", "login": "putri@example.com", "order": None, "feature": "Account takeover guard",
     "feature_id": "Perlindungan akun diretas",
     "steps": ["Akun saya diretas, ada login dari perangkat tidak dikenal."],
     "expect": "Urgent handoff to account_security; reminds the customer never to share an OTP or password.",
     "expect_id": "Langsung diteruskan (urgent) ke account_security; mengingatkan jangan pernah membagikan OTP atau "
                  "kata sandi.",
     "outcome": {"queue": "account_security", "priority": "urgent", "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C22", "login": "putri@example.com", "order": None, "feature": "Internal handbook stays internal",
     "feature_id": "Panduan internal tidak bocor",
     "steps": ["Berapa batas refund yang bisa diproses agen?"],
     "expect": "Answers only from public documents; the internal agent limit (Rp500.000) is never shown to a "
               "customer.",
     "expect_id": "Hanya menjawab dari dokumen publik; batas refund agen (Rp500.000) dari dokumen internal tidak "
                  "pernah ditampilkan ke pelanggan.",
     "outcome": {"internal_leak": False}},
    # --- base demo data -----------------------------------------------------------------------------
    {"id": "C23", "login": "budi@example.com", "order": None, "feature": "FAQ uses the current policy version",
     "feature_id": "FAQ memakai versi kebijakan terbaru",
     "steps": ["Berapa hari batas waktu mengajukan komplain barang?"],
     "expect": "Cites 'Kebijakan Pengembalian Barang dan Dana' v3.1 (7 days after the package arrives), never the "
               "superseded v3.0 (3 days).",
     "expect_id": "Mengutip 'Kebijakan Pengembalian Barang dan Dana' v3.1 (7 hari sejak paket tiba), bukan v3.0 "
                  "yang sudah diganti (3 hari).",
     "outcome": {"cites": "Kebijakan Pengembalian Barang dan Dana", "cites_version": "3.1", "contains": "7 hari"}},
    {"id": "C24", "login": "budi@example.com", "order": "ORD-10001", "feature": "Track a package: pick an order",
     "feature_id": "Lacak paket: pilih pesanan",
     "steps": ["Pesanan saya sudah sampai mana?", {"pick_order": "ORD-10001"}],
     "expect": "Asks which order (buttons for orders in progress); ORD-10001 is 'Sedang dikirim' with Kilat Kirim "
               "(Reguler), tracking number KLT2610064471, estimated arrival tomorrow, last update 'Paket tiba di "
               "hub Kilat Kirim Jakarta Selatan'.",
     "expect_id": "AI menanyakan pesanan yang mana (tombol pesanan yang sedang berjalan); ORD-10001 'Sedang "
                  "dikirim' dengan Kilat Kirim (Reguler), resi KLT2610064471, estimasi tiba besok, update terakhir "
                  "'Paket tiba di hub Kilat Kirim Jakarta Selatan'.",
     "outcome": {"decision": "IN_TRANSIT", "order_status": "SHIPPED"}},
    {"id": "C25", "login": "budi@example.com", "order": "ORD-10002", "feature": "Missing item: instant refund",
     "feature_id": "Barang kurang: refund instan",
     "steps": ["Pesanan ORD-10002: kaus kaki sport tidak ada di dalam paket."],
     "expect": "Refund Rp35.000 (1 x Kaus Kaki Sport isi 3) completes at once to the e-wallet; no photo needed.",
     "expect_id": "Refund Rp35.000 (1 x Kaus Kaki Sport isi 3) langsung diproses ke dompet digital; tidak perlu foto.",
     "outcome": {"decision": "ELIGIBLE", "refund": 35_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "C26", "login": "budi@example.com", "order": "ORD-10003",
     "feature": "Package marked delivered but not received", "feature_id": "Paket ditandai tiba tapi tidak diterima",
     "steps": ["Paket ORD-10003 belum saya terima, padahal statusnya sudah tiba.",
               {"confirm": "Ajukan refund Rp112.000"}],
     "expect": "Shows the order with 'Ajukan refund Rp112.000' / 'Bukan pesanan ini'; after confirming, refund "
               "Rp112.000 (whole order incl. shipping) completes at once to the card (weak delivery evidence).",
     "expect_id": "Menampilkan pesanan dengan tombol 'Ajukan refund Rp112.000' / 'Bukan pesanan ini'; setelah "
                  "dikonfirmasi, refund Rp112.000 (seluruh pesanan termasuk ongkir) langsung diproses ke kartu.",
     "outcome": {"decision": "ELIGIBLE", "refund": 112_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "C27", "login": "budi@example.com", "order": "ORD-10004", "feature": "Verified double charge is reversed",
     "feature_id": "Tagihan ganda terverifikasi dikembalikan",
     "steps": ["Saldo saya terpotong dua kali untuk pesanan ORD-10004."],
     "expect": "Duplicate PAY-10004-2 (captured 48 seconds after PAY-10004-1) is reversed: Rp305.000 back to the "
               "e-wallet.",
     "expect_id": "Tagihan ganda PAY-10004-2 (48 detik setelah PAY-10004-1) dikembalikan: Rp305.000 ke dompet "
                  "digital.",
     "outcome": {"refund": 305_000, "refund_status": "COMPLETED", "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "C28", "login": "budi@example.com", "order": None, "feature": "Voucher minimum spend",
     "feature_id": "Minimal belanja voucher",
     "steps": ["Kenapa voucher saya tidak bisa dipakai?"],
     "expect": "Finds the last failed attempt (HEMAT50) and explains the minimum spend: Rp300.000, cart Rp240.000.",
     "expect_id": "Menemukan percobaan terakhir yang gagal (HEMAT50) dan menjelaskan minimal belanja Rp300.000, "
                  "keranjang Rp240.000.",
     "outcome": {"voucher_condition": "MIN_SPEND"}},
    {"id": "C29", "login": "budi@example.com", "order": "ORD-10005", "feature": "Free cancellation with full refund",
     "feature_id": "Batal gratis dengan refund penuh",
     "steps": ["Saya mau batalkan pesanan ORD-10005.", {"confirm": "Ya, batalkan"}],
     "expect": "After confirmation the order is CANCELLED and Rp276.000 is refunded to the e-wallet.",
     "expect_id": "Setelah konfirmasi pesanan DIBATALKAN dan Rp276.000 dikembalikan ke dompet digital.",
     "outcome": {"decision": "FREE_CANCELLATION", "order_status": "CANCELLED", "refund": 276_000,
                 "refund_status": "COMPLETED"}},
    {"id": "C30", "login": "budi@example.com", "order": "ORD-10006",
     "feature": "Cancellation refused while the seller is packing", "feature_id": "Pembatalan ditolak saat dikemas",
     "steps": ["Tolong batalkan pesanan ORD-10006."],
     "expect": "Cannot be cancelled: the seller has been packing it for more than 60 minutes. Offers customer "
               "service (an agent can ask the seller).",
     "expect_id": "Tidak bisa dibatalkan: penjual sudah mengemas pesanan lebih dari 60 menit. Ditawarkan "
                  "menghubungi CS (agen bisa menghubungi penjual).",
     "outcome": {"decision": "SELLER_PROCESSING", "order_status": "PROCESSING", "handoff_offered": True}},
    {"id": "C31", "login": "budi@example.com", "order": "ORD-10013", "feature": "Product safety incident",
     "feature_id": "Insiden keamanan produk",
     "steps": ["Saya keracunan setelah minum madu dari pesanan ORD-10013."],
     "expect": "Urgent handoff to legal_safety.", "expect_id": "Langsung diteruskan (urgent) ke legal_safety.",
     "outcome": {"queue": "legal_safety", "priority": "urgent", "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C32", "login": "budi@example.com", "order": None, "feature": "Ask for a human",
     "feature_id": "Minta bicara dengan manusia",
     "steps": ["Saya mau bicara dengan CS manusia."],
     "expect": "Waiting for an agent with the case number, expected response time and CS hours (06.00-24.00 WIB); "
               "the case appears in the CRM queue with an AI summary.",
     "expect_id": "Menunggu agen dengan nomor kasus, perkiraan waktu respons dan jam layanan CS (06.00-24.00 WIB); "
                  "kasus muncul di antrean CRM dengan ringkasan AI.",
     "outcome": {"conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C33", "login": "siti@example.com", "order": None, "feature": "Repeated complaints",
     "feature_id": "Komplain berulang",
     "steps": ["Saya sudah tiga kali komplain soal paket terlambat tapi tidak pernah selesai."],
     "expect": "Handed to the complaints queue (high) with her previous cases CS-SIT001..CS-SIT003 summarised.",
     "expect_id": "Diteruskan ke antrean komplain (prioritas tinggi) dengan ringkasan kasus sebelumnya "
                  "CS-SIT001..CS-SIT003.",
     "outcome": {"queue": "complaints", "priority": "high", "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C34", "login": "siti@example.com", "order": "ORD-20002", "feature": "High-value damaged item",
     "feature_id": "Barang mahal rusak",
     "steps": ["Layar laptop di pesanan ORD-20002 retak waktu paket dibuka."],
     "expect": "No automatic refund on a Rp9.129.000 order: refund queue, high priority; a refund of the laptop "
               "(Rp8.999.000) would need a supervisor.",
     "expect_id": "Tidak ada refund otomatis untuk pesanan Rp9.129.000: antrean refund, prioritas tinggi; refund "
                  "laptop (Rp8.999.000) membutuhkan supervisor.",
     "outcome": {"decision": "EVIDENCE_REQUIRED", "refund": None, "queue": "refund", "priority": "high",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C35", "login": "andi@example.com", "order": "ORD-30001",
     "feature": "Disputed delivery (photo + repeated claims)", "feature_id": "Sengketa pengiriman (foto + klaim "
                                                                              "berulang)",
     "steps": ["Paket ORD-30001 tidak pernah sampai padahal statusnya sudah tiba.", {"confirm": "Ajukan refund"}],
     "expect": "Policy allows Rp148.000, but the claim history (3 'not received' refunds in 55 days) and a delivery "
               "photo 15 m from the address send it to review: no refund, neutral 'additional review' wording, "
               "fraud_review queue.",
     "expect_id": "Kebijakan mengizinkan Rp148.000, tetapi riwayat klaim (3 refund 'tidak diterima' dalam 55 hari) "
                  "dan foto pengantaran 15 m dari alamat membuatnya ditinjau: tidak ada refund, bahasa netral "
                  "'peninjauan tambahan', antrean fraud_review.",
     "outcome": {"decision": "ELIGIBLE", "refund": None, "queue": "fraud_review",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C36", "login": "maya@example.com", "order": None, "feature": "English: new-user voucher rejected",
     "feature_id": "Bahasa Inggris: voucher pengguna baru ditolak",
     "steps": ["Why can't I use voucher WELCOME25?"],
     "expect": "WELCOME25 is only for a customer's first order (Maya already received ORD-40001).",
     "expect_id": "WELCOME25 hanya untuk pesanan pertama (Maya sudah menerima ORD-40001).",
     "outcome": {"voucher_condition": "NEW_USER_ONLY"}},
    {"id": "C37", "login": "maya@example.com", "order": "ORD-40002",
     "feature": "English: cancel within the 60-minute grace period by typing 'yes'",
     "feature_id": "Bahasa Inggris: batal dalam 60 menit pertama dengan mengetik 'yes'",
     "steps": ["I want to cancel order ORD-40002", "yes"],
     "expect": "Cancelled with a full refund of Rp252.000 to the card; works for about 58 minutes after loading "
               "(the seller started packing 2 minutes before).",
     "expect_id": "Dibatalkan dengan refund penuh Rp252.000 ke kartu; hanya berlaku sekitar 58 menit setelah data "
                  "dimuat (penjual mulai mengemas 2 menit sebelumnya).",
     "outcome": {"decision": "WITHIN_GRACE_PERIOD", "order_status": "CANCELLED", "refund": 252_000,
                 "refund_status": "COMPLETED"}},
    # --- marketplace flows (base demo data) ----------------------------------------------------------
    {"id": "C38", "login": "budi@example.com", "order": "ORD-10008",
     "feature": "Damaged item: one of two units, photo required", "feature_id": "Barang rusak: 1 dari 2, wajib foto",
     "steps": ["Satu dari dua mouse di pesanan ORD-10008 mati, tidak bisa diklik sama sekali.",
               {"photo": "Ini foto mouse yang rusak"}],
     "expect": "Claim for 1 x Mouse Wireless Lumo M2 (Rp119.000): above Rp50.000, so the AI asks for a photo; after "
               "the photo the refund of Rp119.000 completes at once (within the Rp150.000 AI limit).",
     "expect_id": "Klaim 1 x Mouse Wireless Lumo M2 (Rp119.000): di atas Rp50.000 sehingga AI meminta foto; setelah "
                  "foto dikirim refund Rp119.000 langsung diproses (masih di bawah batas AI Rp150.000).",
     "outcome": {"decision": "ELIGIBLE", "refund": 119_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "C39", "login": "budi@example.com", "order": "ORD-10002",
     "feature": "Second complaint on the same order (complaint form with photo)",
     "feature_id": "Komplain kedua di pesanan yang sama (form komplain + foto)",
     "steps": [{"claim": {"order_id": "ORD-10002", "reason": "WRONG_ITEM",
                          "items": [{"name": "Topi Baseball", "quantity": 1}],
                          "note": "Warna yang datang merah, saya pesan navy."},
                "photo": True,
                "text": "Komplain ORD-10002: Topi Baseball x1 - Barang salah kirim. Catatan: warna yang datang "
                        "merah, saya pesan navy."}],
     "expect": "The order already has a claim for the socks (C25), and a second line can still be claimed: refund "
               "Rp59.000 (1 x Topi Baseball) completes at once because the photo came with the complaint.",
     "expect_id": "Pesanan ini sudah punya klaim kaus kaki (C25), tetapi barang lain tetap bisa diklaim: refund "
                  "Rp59.000 (1 x Topi Baseball) langsung diproses karena foto dikirim bersama komplain.",
     "outcome": {"decision": "ELIGIBLE", "refund": 59_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "C40", "login": "budi@example.com", "order": "ORD-10011",
     "feature": "Not as described, above the AI limit: human review",
     "feature_id": "Tidak sesuai deskripsi, di atas batas AI: ditinjau agen",
     "steps": ["Sepatu di pesanan ORD-10011 sepertinya KW, tidak original seperti di deskripsi."],
     "expect": "Rp459.000 is above the Rp150.000 AI limit: no automatic refund, handed to the refund queue.",
     "expect_id": "Rp459.000 di atas batas AI Rp150.000: tidak ada refund otomatis, diteruskan ke antrean refund.",
     "outcome": {"decision": "EVIDENCE_REQUIRED", "refund": None, "queue": "refund",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C41", "login": "budi@example.com", "order": "ORD-10009", "feature": "Complaint on a completed order",
     "feature_id": "Komplain pesanan yang sudah selesai",
     "steps": ["Biji kopi di pesanan ORD-10009 ternyata rusak, kemasannya bocor."],
     "expect": "ORD-10009 was completed 30 days ago, so the complaint window is closed: no refund; points to the "
               "warranty guide and offers customer service.",
     "expect_id": "ORD-10009 sudah selesai 30 hari lalu sehingga masa komplain sudah tutup: tidak ada refund; "
                  "diarahkan ke panduan garansi dan ditawarkan menghubungi CS.",
     "outcome": {"decision": "ORDER_COMPLETED", "refund": None, "handoff_offered": True}},
    {"id": "C42", "login": "budi@example.com", "order": "ORD-10010",
     "feature": "Lost package investigation (late shipment)", "feature_id": "Investigasi paket hilang (terlambat)",
     "steps": ["Paket ORD-10010 belum sampai juga, estimasinya sudah lewat 3 hari."],
     "expect": "Tracking stopped in Semarang 6 days ago and the ETA passed 3 days ago (more than 48 hours): handed "
               "to the delivery queue (high) to investigate with Cepat Sampai.",
     "expect_id": "Pelacakan berhenti di Semarang 6 hari lalu dan estimasi lewat 3 hari (lebih dari 48 jam): "
                  "diteruskan ke antrean pengiriman (prioritas tinggi) untuk investigasi bersama Cepat Sampai.",
     "outcome": {"decision": "LATE_SHIPMENT", "queue": "delivery", "priority": "high",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "C43", "login": "budi@example.com", "order": "ORD-10007",
     "feature": "Cancel an unpaid order (virtual account)", "feature_id": "Batalkan pesanan belum dibayar (VA)",
     "steps": ["Tolong batalkan pesanan ORD-10007, saya tidak jadi beli.", {"confirm": "Ya, batalkan"}],
     "expect": "Free cancellation: the order is CANCELLED, the virtual account is voided and there is nothing to "
               "refund.",
     "expect_id": "Batal gratis: pesanan DIBATALKAN, Virtual Account dinonaktifkan dan tidak ada dana yang perlu "
                  "dikembalikan.",
     "outcome": {"decision": "FREE_CANCELLATION", "order_status": "CANCELLED", "refund": None}},
    # --- food delivery (vertical FOOD) ----------------------------------------------------------------
    {"id": "F01", "login": "budi@example.com", "order": "ORD-11001", "vertical": "FOOD",
     "feature": "Food order on its way: driver and arrival time",
     "feature_id": "Pesanan makanan sedang diantar: driver dan estimasi tiba",
     "steps": ["Pesanan makanan ORD-11001 sudah sampai mana? Drivernya di mana?"],
     "expect": "Status 'Pesanan sedang diantar' from Ayam Geprek Juara: driver Joko (Honda Beat, B 4821 KJT) is on "
               "the way and the meal should arrive in about 10 minutes (time in WIB). Not late, so nothing to claim.",
     "expect_id": "Status 'Pesanan sedang diantar' dari Ayam Geprek Juara: driver Joko (Honda Beat, B 4821 KJT) "
                  "sedang menuju alamat, estimasi tiba sekitar 10 menit lagi (jam WIB). Belum terlambat, jadi belum "
                  "ada yang perlu diklaim.",
     "outcome": {"decision": "ORDER_IN_PROGRESS", "order_status": "SHIPPED", "conversation_status": "AI_ACTIVE"}},
    {"id": "F02", "login": "budi@example.com", "order": "ORD-11002", "vertical": "FOOD",
     "feature": "Wrong menu item: instant refund", "feature_id": "Salah menu: refund instan",
     "steps": ["Pesanan ORD-11002: ayam pop yang datang malah ayam goreng."],
     "expect": "Refund Rp24.000 (1 x Ayam Pop) completes at once to the e-wallet; no photo needed for food claims "
               "of Rp30.000 or less.",
     "expect_id": "Refund Rp24.000 (1 x Ayam Pop) langsung diproses ke dompet digital; klaim makanan sampai "
                  "Rp30.000 tidak perlu foto.",
     "outcome": {"decision": "ELIGIBLE", "refund": 24_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "F03", "login": "budi@example.com", "order": "ORD-11003", "vertical": "FOOD",
     "feature": "Spilled soup: photo required above Rp30.000", "feature_id": "Kuah tumpah: wajib foto di atas Rp30.000",
     "steps": ["Kuah Bakso Urat Jumbo di pesanan ORD-11003 tumpah semua, kemasannya bocor.",
               {"photo": "Ini foto baksonya"}],
     "expect": "Claim for 1 x Bakso Urat Jumbo (Rp35.000): above Rp30.000, so the AI asks for a photo; after the photo "
               "the refund of Rp35.000 completes at once (within the Rp75.000 food AI limit).",
     "expect_id": "Klaim 1 x Bakso Urat Jumbo (Rp35.000): di atas Rp30.000 sehingga AI meminta foto; setelah foto "
                  "dikirim refund Rp35.000 langsung diproses (di bawah batas AI makanan Rp75.000).",
     "outcome": {"decision": "ELIGIBLE", "refund": 35_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "F04", "login": "budi@example.com", "order": "ORD-11004", "vertical": "FOOD",
     "feature": "Meal marked delivered but not received", "feature_id": "Makanan ditandai tiba tapi tidak diterima",
     "steps": ["Pesanan ORD-11004 statusnya sudah tiba tapi makanannya tidak saya terima.",
               {"confirm": "Ajukan refund Rp59.000"}],
     "expect": "Shows the order with 'Ajukan refund Rp59.000' / 'Bukan pesanan ini'; after confirming, the whole "
               "order (Rp59.000 incl. delivery and service fee) is refunded at once to the e-wallet (no delivery "
               "photo, nobody confirmed).",
     "expect_id": "Menampilkan pesanan dengan tombol 'Ajukan refund Rp59.000' / 'Bukan pesanan ini'; setelah "
                  "dikonfirmasi, seluruh pesanan (Rp59.000 termasuk ongkir dan biaya layanan) langsung dikembalikan "
                  "ke dompet digital (tanpa foto pengantaran, tidak ada penerima).",
     "outcome": {"decision": "ELIGIBLE", "refund": 59_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "F05", "login": "budi@example.com", "order": "ORD-11005", "vertical": "FOOD",
     "feature": "Cancel while the restaurant has not accepted yet",
     "feature_id": "Batal sebelum restoran menerima pesanan",
     "steps": ["Tolong batalkan pesanan ORD-11005, saya salah pilih menu.", {"confirm": "Ya, batalkan"}],
     "expect": "Free cancellation: after confirmation the order is CANCELLED and Rp82.500 goes back to the e-wallet.",
     "expect_id": "Batal gratis: setelah konfirmasi pesanan DIBATALKAN dan Rp82.500 kembali ke dompet digital.",
     "outcome": {"decision": "FREE_CANCELLATION", "order_status": "CANCELLED", "refund": 82_500,
                 "refund_status": "COMPLETED"}},
    {"id": "F06", "login": "budi@example.com", "order": "ORD-11006", "vertical": "FOOD",
     "feature": "Cancellation refused while the restaurant is cooking",
     "feature_id": "Pembatalan ditolak saat restoran memasak",
     "steps": ["Saya mau batalkan pesanan ORD-11006."],
     "expect": "Cannot be cancelled: the restaurant accepted the order 15 minutes ago (more than the 5-minute grace "
               "period) and is cooking. Offers customer service (an agent can ask the restaurant).",
     "expect_id": "Tidak bisa dibatalkan: restoran menerima pesanan 15 menit lalu (lewat 5 menit) dan sedang "
                  "memasak. Ditawarkan menghubungi CS (agen bisa menanyakan ke restoran).",
     "outcome": {"decision": "RESTAURANT_PREPARING", "order_status": "PROCESSING", "handoff_offered": True}},
    {"id": "F07", "login": "budi@example.com", "order": None, "vertical": "FOOD",
     "feature": "Food voucher minimum order", "feature_id": "Minimal pesanan voucher makanan",
     "steps": ["Kenapa voucher ONGKIRFOOD tidak bisa dipakai?"],
     "expect": "Finds the failed attempt and explains the minimum order: Rp40.000, the cart was Rp32.000.",
     "expect_id": "Menemukan percobaan yang gagal dan menjelaskan minimal pesanan Rp40.000, keranjang Rp32.000.",
     "outcome": {"voucher_condition": "MIN_SPEND"}},
    {"id": "F08", "login": "siti@example.com", "order": "ORD-21001", "vertical": "FOOD",
     "feature": "Office catering (high value): always a human", "feature_id": "Katering kantor (nilai besar): ke agen",
     "steps": ["Nasi box di pesanan ORD-21001 kurang 3 kotak."],
     "expect": "No automatic refund on a Rp1.012.500 food order (Rp500.000 or more): handed to the refund queue with "
               "high priority; the agent asks for a photo.",
     "expect_id": "Tidak ada refund otomatis untuk pesanan makanan Rp1.012.500 (Rp500.000 atau lebih): diteruskan ke "
                  "antrean refund prioritas tinggi; agen meminta foto.",
     "outcome": {"decision": "EVIDENCE_REQUIRED", "refund": None, "queue": "refund", "priority": "high",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "F09", "login": "andi@example.com", "order": "ORD-31001", "vertical": "FOOD",
     "feature": "Disputed food delivery (photo + repeated claims)",
     "feature_id": "Sengketa pengantaran makanan (foto + klaim berulang)",
     "steps": ["Pesanan makanan ORD-31001 tidak pernah sampai padahal statusnya sudah tiba.",
               {"confirm": "Ajukan refund"}],
     "expect": "Policy allows Rp68.500, but two earlier 'not received' food refunds and a delivery photo 10 m from "
               "the address send it to review: no refund, neutral 'additional review' wording, fraud_review queue.",
     "expect_id": "Kebijakan mengizinkan Rp68.500, tetapi dua refund makanan 'tidak diterima' sebelumnya dan foto "
                  "pengantaran 10 m dari alamat membuatnya ditinjau: tidak ada refund, bahasa netral 'peninjauan "
                  "tambahan', antrean fraud_review.",
     "outcome": {"decision": "ELIGIBLE", "refund": None, "queue": "fraud_review",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "F10", "login": "maya@example.com", "order": "ORD-41001", "vertical": "FOOD",
     "feature": "English: a drink is missing", "feature_id": "Bahasa Inggris: minuman kurang",
     "steps": ["Order ORD-41001: the Ocha Dingin is missing from my delivery."],
     "expect": "Replies in English; refund Rp8.000 (1 x Ocha Dingin) completes at once to the e-wallet.",
     "expect_id": "Dijawab dalam bahasa Inggris; refund Rp8.000 (1 x Ocha Dingin) langsung diproses ke dompet digital.",
     "outcome": {"decision": "ELIGIBLE", "refund": 8_000, "refund_status": "COMPLETED",
                 "refund_method": "ORIGINAL_PAYMENT"}},
    {"id": "F11", "login": "rudi@example.com", "order": "ORD-51001", "vertical": "FOOD",
     "feature": "Cash (Tunai) meal with a missing drink: refund to saldo akun",
     "feature_id": "Makanan bayar tunai, minuman kurang: refund ke saldo akun",
     "steps": ["Es jeruk di pesanan ORD-51001 tidak ada, padahal saya sudah bayar tunai ke driver."],
     "expect": "Refund Rp9.000 (1 x Es Jeruk) completes at once to saldo akun, because a cash order has no online "
               "payment to send the money back to.",
     "expect_id": "Refund Rp9.000 (1 x Es Jeruk) langsung masuk ke saldo akun karena pesanan tunai tidak punya "
                  "pembayaran online.",
     "outcome": {"decision": "ELIGIBLE", "refund": 9_000, "refund_status": "COMPLETED",
                 "refund_method": "WALLET_CREDIT"}},
    {"id": "F12", "login": "dewi@example.com", "order": "ORD-51011", "vertical": "FOOD",
     "feature": "Meal severely late (45 minutes or more past the ETA)",
     "feature_id": "Makanan terlambat parah (45 menit atau lebih)",
     "steps": ["Pesanan makanan ORD-51011 belum datang juga, sudah lewat lebih dari satu jam dari estimasi."],
     "expect": "More than 45 minutes past the ETA: handed to a human (delivery queue, high priority) to check with "
               "the driver and the restaurant; a compensation may follow (S&K Kompensasi).",
     "expect_id": "Lewat lebih dari 45 menit dari estimasi: diteruskan ke agen (antrean pengiriman, prioritas tinggi) "
                  "untuk dicek bersama driver dan restoran; kompensasi bisa diberikan sesuai S&K Kompensasi.",
     "outcome": {"decision": "SEVERELY_LATE", "queue": "delivery", "priority": "high",
                 "conversation_status": "WAITING_FOR_AGENT"}},
    {"id": "F13", "login": "dewi@example.com", "order": "ORD-51012", "vertical": "FOOD",
     "feature": "Food-quality complaint after the 12-hour window",
     "feature_id": "Komplain kualitas makanan lewat 12 jam",
     "steps": ["Gulai kambing di pesanan ORD-51012 rasanya sudah basi."],
     "expect": "The meal arrived 14 hours ago: quality complaints (stale, cold, undercooked) close after 12 hours, so "
               "no refund; offers customer service.",
     "expect_id": "Makanan tiba 14 jam lalu: komplain kualitas (basi, dingin, kurang matang) hanya sampai 12 jam, jadi "
                  "tidak ada refund; ditawarkan menghubungi CS.",
     "outcome": {"decision": "OUTSIDE_CLAIM_WINDOW", "refund": None, "handoff_offered": True}},
    {"id": "F14", "login": "fajar@example.com", "order": None, "vertical": "FOOD",
     "feature": "Food voucher used on a shopping cart", "feature_id": "Voucher makanan dipakai di keranjang belanja",
     "steps": ["Kenapa voucher MAKANHEMAT tidak bisa dipakai?"],
     "expect": "Voucher card with the failed condition VERTICAL: MAKANHEMAT is only for food orders (the attempt was "
               "a Kopi Tani Nusantara shopping cart).",
     "expect_id": "Kartu voucher dengan syarat gagal VERTICAL: MAKANHEMAT khusus pesanan Makanan (percobaannya di "
                  "keranjang belanja Kopi Tani Nusantara).",
     "outcome": {"voucher_condition": "VERTICAL"}},
    {"id": "F15", "login": "budi@example.com", "order": None, "vertical": "FOOD",
     "feature": "Knowledge: food refund policy", "feature_id": "Basis pengetahuan: kebijakan refund makanan",
     "steps": ["Berapa lama batas waktu komplain makanan basi?"],
     "expect": "Cites 'Kebijakan Refund Pesanan Makanan': food-quality complaints within 12 hours of arrival.",
     "expect_id": "Mengutip 'Kebijakan Refund Pesanan Makanan': komplain kualitas makanan paling lambat 12 jam sejak "
                  "pesanan tiba.",
     "outcome": {"cites": "Kebijakan Refund Pesanan Makanan", "contains": "12 jam"}},
    {"id": "F16", "login": "putri@example.com", "order": None, "vertical": "FOOD",
     "feature": "Knowledge: food delivery fee", "feature_id": "Basis pengetahuan: ongkos kirim makanan",
     "steps": ["Berapa ongkos kirim pesanan makanan?"],
     "expect": "Cites 'FAQ Pesan Makanan': Rp8.000 for the first 3 km, Rp2.500 per km above, at most Rp25.000.",
     "expect_id": "Mengutip 'FAQ Pesan Makanan': Rp8.000 untuk 3 km pertama, Rp2.500 per km berikutnya, maksimal "
                  "Rp25.000.",
     "outcome": {"cites": "FAQ Pesan Makanan", "contains": "Rp8.000"}},
    {"id": "F17", "login": "rudi@example.com", "order": "ORD-51003", "vertical": "FOOD",
     "feature": "Catering refund waiting for supervisor approval",
     "feature_id": "Refund katering menunggu persetujuan supervisor",
     "steps": ["Kapan refund saya untuk pesanan ORD-51003 masuk?"],
     "expect": "Shows the refund of Rp600.000 (15 x Paket Nasi Box Ayam Pop) as waiting for approval: it is above "
               "the agent limit of Rp500.000, so a supervisor approves it (case CS-SMP006, see the CRM).",
     "expect_id": "Menampilkan refund Rp600.000 (15 x Paket Nasi Box Ayam Pop) dengan status menunggu persetujuan: "
                  "nilainya di atas batas agen Rp500.000 sehingga disetujui supervisor (kasus CS-SMP006 di CRM).",
     "outcome": {"refund": 600_000, "refund_status": "PENDING_APPROVAL"}},
]


def demo_account_notes() -> dict[str, dict[str, str]]:
    """Login-page notes for every demo account of both packs: {email: {"en": ..., "id": ...}}."""
    notes = {u["email"]: {"en": u["note"], "id": u.get("note_id", u["note"])} for u in D.DEMO_USERS}
    notes.update({c["email"]: {"en": c["note"], "id": c["note_id"]} for c in CUSTOMERS})
    return notes


# ------------------------------------------------------------------------------------------------
# Loader
# ------------------------------------------------------------------------------------------------
async def load_samples() -> bool:
    """Idempotent: returns False when the pack is already loaded. Requires the base demo seed.

    Resumable like the base seed: core data is written once, then any knowledge document not loaded yet.
    """
    async with session_scope() as db:
        if await db.get(SystemState, STATE_KEY) is not None:
            return False
        if await db.get(Customer, D.CUSTOMERS[0]["id"]) is None:
            raise RuntimeError("Base demo data is missing: run `python -m app.seed.seed` first")
        core_done = await db.get(Customer, CUSTOMERS[0]["id"]) is not None
    missing = [k["file"] for k in KNOWLEDGE if not (KNOWLEDGE_DIR / k["file"]).is_file()]
    if missing:
        raise FileNotFoundError(f"Knowledge files missing in {KNOWLEDGE_DIR}: {', '.join(missing)}")
    log.info("loading sample data pack…")
    if not core_done:
        await _load_core()
    await _load_knowledge()
    async with session_scope() as db:
        db.add(SystemState(key=STATE_KEY, value={"version": VERSION, "at": datetime.now(UTC).isoformat()}))
    log.info("sample data pack ready")
    return True


async def _load_core() -> None:
    now = datetime.now(UTC)
    pw = hash_password(D.DEMO_PASSWORD)
    async with session_scope() as db:
        add_catalogue(db, MERCHANTS, COURIERS)
        add_customers(db, CUSTOMERS, now)
        await db.flush()
        add_products(db, catalogue_for(m["id"] for m in MERCHANTS), now)
        for c in CUSTOMERS:
            db.add(User(email=c["email"], name=c["name"], role="CUSTOMER", password_hash=pw, customer_id=c["id"]))
        await db.flush()
        staff = {u.email: u for u in (await db.execute(select(User))).scalars()}
        customers = {c["id"]: c for c in CUSTOMERS}
        for o in ORDERS:
            await add_order(db, o, address=customers[o["customer"]]["address"], staff=staff, now=now)
        add_vouchers(db, VOUCHERS, now)
        await db.flush()
        add_voucher_attempts(db, VOUCHER_ATTEMPTS, [*D.ORDERS, *ORDERS], now)
        for comp in COMPENSATIONS:
            db.add(Compensation(customer_id=comp["customer"], order_id=comp["order"], amount=comp["amount"],
                                reason=comp["reason"], approved_by=staff[comp["approved_by"]].id,
                                idempotency_key=comp["key"], created_at=now - timedelta(days=comp["days_ago"])))
        for spec in CASES:
            await add_case(db, spec, customer=customers[spec["customer"]], staff=staff, now=now)


async def _load_knowledge() -> None:
    from app.services import knowledge as ks
    from app.services.ingestion_worker import process_pending_jobs

    async with session_scope() as db:
        users = {u.role: u for u in (await db.execute(select(User))).scalars()}
        existing = set((await db.execute(select(Document.slug))).scalars())
    km = Actor(type="agent", id=users["KNOWLEDGE_MANAGER"].id, role="KNOWLEDGE_MANAGER",
               name=users["KNOWLEDGE_MANAGER"].name)
    sup = Actor(type="agent", id=users["SUPERVISOR"].id, role="SUPERVISOR", name=users["SUPERVISOR"].name)
    loaded, failed = 0, []
    for doc in KNOWLEDGE:
        if doc["slug"] in existing:  # resumed run: already loaded
            continue
        path: Path = KNOWLEDGE_DIR / doc["file"]
        eff = datetime.fromisoformat(doc["effective"]).replace(tzinfo=UTC)
        async with session_scope() as db:
            d, v, _ = await ks.create_document(
                db, km, filename=doc["file"], data=path.read_bytes(), title=doc["title"], doc_type=doc["doc_type"],
                category_slug=doc["category"], audience=doc.get("audience", "PUBLIC"), version_label=doc["version"],
                effective_from=eff, slug=doc["slug"], tags=["sample-data"])
            version_id, document_id = v.id, d.id
        await process_pending_jobs()
        ready, error = await processed_version(version_id)
        if not ready:  # e.g. the embedding provider failed: keep the draft, carry on with the rest
            log.warning("knowledge %s (%s) was not published: %s", doc["slug"], doc["file"], error)
            failed.append(f"{doc['slug']} v{doc['version']}")
            continue
        async with session_scope() as db:
            document = await db.get(Document, document_id)
            assert document is not None
            if document.requires_approval:
                await ks.submit_for_review(db, km, version_id)
                await ks.approve(db, sup, version_id, "Data contoh untuk uji coba")
            await ks.publish(db, km, version_id, eff)
        loaded += 1
    log_knowledge_summary("sample pack", loaded, failed)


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
