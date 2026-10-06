"""Base demo data, loaded automatically on the first server start (``SEED_DEMO_DATA=true``).

A general e-commerce marketplace: fictional stores, logistics companies and products, four shoppers and
orders that cover every status and every main AI flow (each flow has its own untouched order). Times are
minutes relative to loading time (negative = in the past), so the data always looks fresh after a reset.

Besides the records this module holds small pure helpers (amounts, timeline, payments, refunds) that turn an
order spec into what the loaders write. ``seed.py`` and ``sample_data.py`` use them, and so do the scenario
runner and the PDF data sheets, so everything describes exactly what ends up in the database.
"""

from __future__ import annotations

import re
from typing import Any

from app.domain.commerce import REFUND_REASON_LABELS, cancellation_description, rupiah

DEMO_PASSWORD = "Demo123!"
MIN, HOUR, DAY = 1, 60, 24 * 60
SERVICE_FEE = 1_000  # biaya layanan, flat per order

# Staff and base-pack customers. "note" (English) and "note_id" (Indonesian) are shown on the login page.
DEMO_USERS = [
    {"email": "admin@cs.local", "name": "Alya Admin", "role": "ADMIN", "note": "Everything",
     "note_id": "Akses penuh"},
    {"email": "km@cs.local", "name": "Kevin Knowledge", "role": "KNOWLEDGE_MANAGER",
     "note": "Upload / publish knowledge (CMS)", "note_id": "Unggah dan terbitkan basis pengetahuan (CMS)"},
    {"email": "supervisor@cs.local", "name": "Sari Supervisor", "role": "SUPERVISOR",
     "note": "Approve documents and refunds above the agent limit (up to Rp10.000.000), risk context",
     "note_id": "Setujui dokumen dan refund di atas batas agen (s.d. Rp10.000.000), konteks risiko"},
    {"email": "agent@cs.local", "name": "Dimas Pratama", "role": "CUSTOMER_SERVICE_AGENT",
     "note": "CRM agent: take over chats, refunds up to Rp500.000",
     "note_id": "Agen CRM: ambil alih chat, refund s.d. Rp500.000"},
    {"email": "agent2@cs.local", "name": "Rina Wulandari", "role": "CUSTOMER_SERVICE_AGENT",
     "note": "CRM agent: take over chats, refunds up to Rp500.000",
     "note_id": "Agen CRM: ambil alih chat, refund s.d. Rp500.000"},
    {"email": "viewer@cs.local", "name": "Vina Viewer", "role": "VIEWER", "note": "Read-only",
     "note_id": "Hanya bisa melihat"},
    {"email": "budi@example.com", "name": "Budi Santoso", "role": "CUSTOMER", "customer_id": "CUS-1001",
     "note": "Showcase shopper: track a package, missing item, not received, damaged item + photo, late package, "
             "cancel, double charge, voucher",
     "note_id": "Pembeli utama: lacak paket, barang kurang, paket tidak diterima, barang rusak + foto, paket "
                "terlambat, batal, tagihan ganda, voucher"},
    {"email": "siti@example.com", "name": "Siti Rahayu", "role": "CUSTOMER", "customer_id": "CUS-1002",
     "note": "Platinum: repeated delivery complaints, Rp8.999.000 laptop claim (needs a supervisor)",
     "note_id": "Platinum: komplain keterlambatan berulang, klaim laptop Rp8.999.000 (butuh supervisor)"},
    {"email": "andi@example.com", "name": "Andi Wijaya", "role": "CUSTOMER", "customer_id": "CUS-1003",
     "note": "Disputed 'not received' claim with a delivery photo: goes to fraud review",
     "note_id": "Klaim 'paket tidak diterima' dengan foto pengantaran: diteruskan ke tinjauan tim"},
    {"email": "maya@example.com", "name": "Maya Lestari", "role": "CUSTOMER", "customer_id": "CUS-1004",
     "note": "English, 3-day-old account: new-user voucher refused, cancel within the 60-minute grace period",
     "note_id": "Bahasa Inggris, akun baru: voucher pengguna baru ditolak, batal dalam 60 menit pertama"},
]

CUSTOMERS = [
    {"id": "CUS-1001", "name": "Budi Santoso", "email": "budi@example.com", "phone": "081234567890", "tier": "GOLD",
     "city": "Jakarta", "address": "Jl. Kemang Raya No. 12, Mampang Prapatan, Jakarta Selatan 12730",
     "language": "id", "age_days": 420},
    {"id": "CUS-1002", "name": "Siti Rahayu", "email": "siti@example.com", "phone": "081298765432",
     "tier": "PLATINUM", "city": "Jakarta", "address": "Jl. Jend. Sudirman Kav. 45, Lt. 12, Jakarta Pusat 10210",
     "language": "id", "age_days": 900},
    {"id": "CUS-1003", "name": "Andi Wijaya", "email": "andi@example.com", "phone": "085711223344",
     "tier": "REGULAR", "city": "Bandung", "address": "Jl. Dago No. 88, Coblong, Bandung 40135", "language": "id",
     "age_days": 75},
    {"id": "CUS-1004", "name": "Maya Lestari", "email": "maya@example.com", "phone": "081355566677",
     "tier": "REGULAR", "city": "Surabaya", "address": "Jl. Raya Darmo No. 5, Wonokromo, Surabaya 60264",
     "language": "en", "age_days": 3},
]

# Stores (toko). badge: OFFICIAL = Official Store, STAR = Star Seller, None = regular seller.
MERCHANTS = [
    {"id": "MER-01", "name": "Lumo Gadget Official", "badge": "OFFICIAL", "city": "Jakarta", "phone": "021-5550-0101",
     "rating": 4.9},
    {"id": "MER-02", "name": "Rumah Rapi Store", "badge": "STAR", "city": "Bandung", "phone": "022-5550-0102",
     "rating": 4.8},
    {"id": "MER-03", "name": "Arka Sport", "badge": "OFFICIAL", "city": "Surabaya", "phone": "031-5550-0103",
     "rating": 4.9},
    {"id": "MER-04", "name": "Kain Nusantara", "badge": "STAR", "city": "Yogyakarta", "phone": "0274-555-0104",
     "rating": 4.8},
    {"id": "MER-05", "name": "Dapur Bunda Shop", "badge": None, "city": "Jakarta", "phone": "021-5550-0105",
     "rating": 4.6},
    {"id": "MER-06", "name": "Glow Beauty ID", "badge": "STAR", "city": "Bandung", "phone": "022-5550-0106",
     "rating": 4.8},
    {"id": "MER-07", "name": "Buku Pelangi", "badge": None, "city": "Yogyakarta", "phone": "0274-555-0107",
     "rating": 4.7},
    {"id": "MER-08", "name": "Mainan Ceria", "badge": None, "city": "Semarang", "phone": "024-5550-0108",
     "rating": 4.5},
    {"id": "MER-09", "name": "Sora Home Living", "badge": "OFFICIAL", "city": "Tangerang", "phone": "021-5550-0109",
     "rating": 4.8},
    {"id": "MER-10", "name": "Toko Serba Ada Jaya", "badge": None, "city": "Jakarta", "phone": "021-5550-0110",
     "rating": 4.4},
    {"id": "MER-11", "name": "Kopi Tani Nusantara", "badge": "STAR", "city": "Bandung", "phone": "022-5550-0111",
     "rating": 4.9},
    {"id": "MER-12", "name": "Bayi Sehat Store", "badge": None, "city": "Surabaya", "phone": "031-5550-0112",
     "rating": 4.7},
    {"id": "MER-13", "name": "Sora Digital Official", "badge": "OFFICIAL", "city": "Jakarta",
     "phone": "021-5550-0113", "rating": 4.9},
]

# Logistics companies (ekspedisi). Tracking numbers are the code + 10 digits.
COURIERS = [
    {"id": "CRR-KLT", "name": "Kilat Kirim", "code": "KLT", "service": "Reguler", "phone": "021-5550-1100",
     "rating": 4.7},
    {"id": "CRR-ENX", "name": "Ekspres Nusantara", "code": "ENX", "service": "YES", "phone": "021-5550-2200",
     "rating": 4.8},
    {"id": "CRR-CPS", "name": "Cepat Sampai", "code": "CPS", "service": "Ekonomi", "phone": "021-5550-3300",
     "rating": 4.5},
    {"id": "CRR-ANI", "name": "Antar Instan", "code": "ANI", "service": "Same Day", "phone": "021-5550-4400",
     "rating": 4.8},
]

# Catalogue: key -> (store, name, unit price, category, SKU). Brands are fictional (Lumo, Arka, Sora, Glow…).
PRODUCTS: dict[str, tuple[str, str, int, str, str]] = {
    "pods2": ("MER-01", "Earbuds TWS Lumo Pods 2", 289_000, "elektronik", "LMO-PODS2"),
    "m2": ("MER-01", "Mouse Wireless Lumo M2", 119_000, "komputer", "LMO-M2"),
    "usbc": ("MER-01", "Kabel Data USB-C 1m", 39_000, "aksesoris_hp", "LMO-USBC1"),
    "mousepad": ("MER-01", "Mousepad Gaming XL", 65_000, "komputer", "LMO-PADXL"),
    "powerbank": ("MER-01", "Power Bank Lumo 10000mAh", 199_000, "aksesoris_hp", "LMO-PB10"),
    "charger": ("MER-01", "Charger Fast Charging 20W", 89_000, "aksesoris_hp", "LMO-CHG20"),
    "case_x5": ("MER-01", "Casing HP Lumo X5 Silikon", 49_000, "aksesoris_hp", "LMO-X5-CASE"),
    "sp_x5": ("MER-01", "Screen Protector Tempered Glass", 19_000, "aksesoris_hp", "LMO-X5-TG"),
    "rak_sepatu": ("MER-02", "Rak Sepatu Susun 4", 129_000, "rumah", "RR-RAK4"),
    "keranjang": ("MER-02", "Keranjang Lipat Serbaguna", 45_000, "rumah", "RR-KRJ"),
    "lampu_meja": ("MER-02", "Lampu Meja Belajar LED", 139_000, "rumah", "RR-LMP"),
    "ricecooker": ("MER-02", "Rice Cooker Digital 1.8L", 429_000, "dapur", "RR-RC18"),
    "kaos": ("MER-03", "Kaos Polos Premium", 79_000, "fashion", "ARK-KAOS"),
    "topi": ("MER-03", "Topi Baseball", 59_000, "fashion", "ARK-TOPI"),
    "kaus_kaki": ("MER-03", "Kaus Kaki Sport isi 3", 35_000, "olahraga", "ARK-SOCK3"),
    "botol": ("MER-03", "Botol Minum Termos 750ml", 89_000, "olahraga", "ARK-BTL750"),
    "swift": ("MER-03", "Sepatu Lari Arka Swift", 459_000, "sepatu", "ARK-SWIFT"),
    "jaket": ("MER-03", "Jaket Running Arka Windbreaker", 289_000, "olahraga", "ARK-WIND"),
    "matras": ("MER-03", "Matras Yoga 6mm", 169_000, "olahraga", "ARK-YOGA6"),
    "futsal": ("MER-03", "Sepatu Futsal Arka Strike", 329_000, "sepatu", "ARK-STRIKE"),
    "batik_parang": ("MER-04", "Kemeja Batik Parang", 189_000, "fashion", "KN-PARANG"),
    "kain_mega": ("MER-04", "Kain Batik Tulis Mega Mendung", 385_000, "fashion", "KN-MEGA"),
    "outer_batik": ("MER-04", "Outer Batik Kimono", 229_000, "fashion", "KN-OUTER"),
    "panci": ("MER-05", "Panci Set Anti Lengket 3 in 1", 259_000, "dapur", "DB-PANCI3"),
    "piring": ("MER-05", "Piring Keramik Set 6 pcs", 135_000, "dapur", "DB-PRG6"),
    "gelas": ("MER-05", "Gelas Kaca 350ml isi 6", 59_000, "dapur", "DB-GLS6"),
    "spatula": ("MER-05", "Spatula Silikon", 25_000, "dapur", "DB-SPT"),
    "wadah": ("MER-05", "Wadah Makanan Kedap Udara isi 3", 45_000, "dapur", "DB-WDH3"),
    "serum": ("MER-06", "Serum Wajah Glow 30ml", 99_000, "kecantikan", "GLW-SRM30"),
    "sunscreen": ("MER-06", "Sunscreen Glow SPF 50", 79_000, "kecantikan", "GLW-SPF50"),
    "toner": ("MER-06", "Toner Glow Hydrating 100ml", 69_000, "kecantikan", "GLW-TNR100"),
    "skincare_set": ("MER-06", "Paket Skincare Glow Brightening", 289_000, "kecantikan", "GLW-SET"),
    "novel": ("MER-07", "Novel Senja di Pelabuhan", 98_000, "buku", "BP-NSP"),
    "resep": ("MER-07", "Buku Resep Masakan Rumahan", 75_000, "buku", "BP-RMR"),
    "python": ("MER-07", "Panduan Praktis Python untuk Pemula", 119_000, "buku", "BP-PY"),
    "kamus": ("MER-07", "Kamus Inggris-Indonesia Lengkap", 125_000, "buku", "BP-KMS"),
    "balok": ("MER-08", "Balok Susun Kreatif 500 pcs", 179_000, "hobi", "MC-BLK500"),
    "puzzle": ("MER-08", "Puzzle Kayu Peta Indonesia", 99_000, "hobi", "MC-PZL"),
    "rak_buku": ("MER-09", "Rak Buku Kayu 5 Susun", 649_000, "rumah", "SHL-RB5"),
    "kursi": ("MER-09", "Kursi Kerja Ergonomis", 1_299_000, "rumah", "SHL-ERGO"),
    "lampu_sensor": ("MER-10", "Lampu LED Sensor Gerak", 69_000, "rumah", "TSA-LSG"),
    "bohlam": ("MER-10", "Lampu LED Bohlam 12W isi 4", 58_000, "rumah", "TSA-BHL4"),
    "stopkontak": ("MER-10", "Stop Kontak 4 Lubang", 49_000, "rumah", "TSA-SK4"),
    "senter": ("MER-10", "Senter LED Rechargeable", 89_000, "lainnya", "TSA-SNT"),
    "masker": ("MER-10", "Masker Medis 3 Ply isi 50", 35_000, "kesehatan", "TSA-MSK50"),
    "gayo": ("MER-11", "Biji Kopi Arabika Gayo 250g", 85_000, "makanan", "KTN-GAYO250"),
    "teh": ("MER-11", "Teh Hijau Premium 100g", 55_000, "makanan", "KTN-TEH100"),
    "madu": ("MER-11", "Madu Hutan Asli 500ml", 135_000, "makanan", "KTN-MADU500"),
    "popok": ("MER-12", "Popok Bayi Celana L isi 30", 95_000, "ibu_bayi", "BSS-POPL30"),
    "botol_susu": ("MER-12", "Botol Susu Bayi 250ml", 89_000, "ibu_bayi", "BSS-BTL250"),
    "tisu_basah": ("MER-12", "Tisu Basah Bayi isi 3", 39_000, "ibu_bayi", "BSS-TB3"),
    "termometer": ("MER-12", "Termometer Digital Bayi", 45_000, "kesehatan", "BSS-TRM"),
    "sorabook": ("MER-13", "Laptop Sora Book 14", 8_999_000, "komputer", "SRD-BOOK14"),
    "sleeve": ("MER-13", "Sleeve Laptop 14 inci", 129_000, "komputer", "SRD-SLV14"),
    "soratab": ("MER-13", "Tablet Sora Tab 11", 3_299_000, "elektronik", "SRD-TAB11"),
    "flanel": ("MER-14", "Kemeja Flanel Kotak", 159_000, "fashion", "DKB-FLANEL"),  # store of the sample pack
}


def item(key: str, qty: int = 1, variant: str | None = None) -> dict[str, Any]:
    """An order line from the catalogue: {key, store, name, qty, price, variant, category, sku}."""
    store, name, price, category, sku = PRODUCTS[key]
    if variant:
        suffix = "-".join(re.sub(r"[^0-9A-Za-z]", "", part)[:4].upper() for part in variant.split(","))
        sku = f"{sku}-{suffix}"
    return {"key": key, "store": store, "name": name, "qty": qty, "price": price, "variant": variant,
            "category": category, "sku": sku}


# ------------------------------------------------------------------------------------------------
# Orders. Minutes relative to loading time. Keys:
#   merchant, courier (CRR-*), tracking, method (EWALLET|CARD|BANK_TRANSFER|COD), fee (ongkos kirim),
#   discount + voucher (voucher on goods), shipping_discount (gratis ongkir), items (item(...)),
#   milestones placed / paid / packed (SELLER_PROCESSING) / shipped / out (OUT_FOR_DELIVERY) / delivered /
#   completed (+ completed_by buyer|auto) / cancelled (+ cancel_reason stored on the order, cancel_event
#   timeline text, cancelled_by seller|system|customer), eta, transit [(minutes, text)], events [(minutes,
#   type, text)] for anything else, evidence (proof of delivery) + delivered_note, refunds, va (virtual
#   account number), va_status (EXPIRED|VOIDED for unpaid cancelled orders), failed_payments [minutes],
#   duplicate_payment, address (other delivery address). "purpose" documents what the order is for.
# Default "paid": EWALLET/CARD placed + 1 min, BANK_TRANSFER placed + 45 min, none for COD / unpaid.
# ------------------------------------------------------------------------------------------------
ORDERS = [
    # --- Budi: the showcase shopper (one untouched order per flow) -----------------------------------
    {"id": "ORD-10001", "customer": "CUS-1001", "merchant": "MER-02", "status": "SHIPPED", "method": "EWALLET",
     "purpose": "Track a package: courier, tracking number, ETA tomorrow, last hub",
     "items": [item("rak_sepatu", 1, "Hitam"), item("keranjang", 2, "Abu-abu")], "fee": 18_000,
     "courier": "CRR-KLT", "tracking": "KLT2610064471",
     "placed": -2 * DAY - 3 * HOUR, "packed": -2 * DAY + 1 * HOUR, "shipped": -1 * DAY - 18 * HOUR,
     "transit": [(-1 * DAY - 13 * HOUR, "Paket tiba di hub Kilat Kirim Bandung"),
                 (-1 * DAY - 4 * HOUR, "Paket diberangkatkan dari hub Bandung menuju Jakarta"),
                 (-5 * HOUR, "Paket tiba di hub Kilat Kirim Jakarta Selatan")],
     "eta": 1 * DAY},
    {"id": "ORD-10002", "customer": "CUS-1001", "merchant": "MER-03", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "Missing/wrong item on a cheap line: instant refund without photo; later a second claim on "
                "another line of the same order",
     "items": [item("kaos", 2, "Putih, L"), item("topi", 1, "Navy"), item("kaus_kaki", 1, "Hitam, 39-42"),
               item("botol", 1, "Silver")], "fee": 24_000, "shipping_discount": 20_000,
     "courier": "CRR-ENX", "tracking": "ENX0098123345",
     "placed": -3 * DAY - 2 * HOUR, "paid": -3 * DAY - 2 * HOUR + 2, "packed": -3 * DAY + 1 * HOUR,
     "shipped": -2 * DAY - 16 * HOUR,
     "transit": [(-2 * DAY - 9 * HOUR, "Paket tiba di hub Ekspres Nusantara Surabaya"),
                 (-1 * DAY - 20 * HOUR, "Paket tiba di hub Ekspres Nusantara Jakarta Selatan")],
     "out": -1 * DAY - 5 * HOUR, "delivered": -1 * DAY - 2 * HOUR, "eta": -1 * DAY,
     "evidence": {"photo": True, "distance": 6, "confirmed": True, "recipient": "Budi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-10003", "customer": "CUS-1001", "merchant": "MER-06", "status": "DELIVERED", "method": "CARD",
     "purpose": "Package marked delivered but not received (no photo, nobody confirmed): instant refund of "
                "the total",
     "items": [item("serum")], "fee": 12_000, "courier": "CRR-CPS", "tracking": "CPS3301928475",
     "placed": -4 * DAY - 2 * HOUR, "packed": -4 * DAY + 3 * HOUR, "shipped": -3 * DAY - 14 * HOUR,
     "transit": [(-3 * DAY - 6 * HOUR, "Paket tiba di hub Cepat Sampai Bandung"),
                 (-1 * DAY - 16 * HOUR, "Paket tiba di hub Cepat Sampai Jakarta Timur")],
     "out": -1 * DAY + 1 * HOUR, "delivered": -20 * HOUR, "eta": -1 * DAY,
     "delivered_note": "Paket ditandai tiba oleh kurir",
     "evidence": {"photo": False, "distance": None, "confirmed": False, "recipient": None,
                  "note": "Ditandai terkirim oleh kurir, tanpa foto bukti pengiriman"}},
    {"id": "ORD-10004", "customer": "CUS-1001", "merchant": "MER-01", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Charged twice 48 seconds apart (PAY-10004-1 and PAY-10004-2): automatic reversal",
     "items": [item("pods2", 1, "Putih")], "fee": 15_000, "courier": "CRR-KLT", "tracking": "KLT2609140032",
     "duplicate_payment": True,
     "placed": -24 * DAY, "packed": -24 * DAY + 2 * HOUR, "shipped": -23 * DAY - 17 * HOUR,
     "transit": [(-23 * DAY - 8 * HOUR, "Paket tiba di hub Kilat Kirim Jakarta Barat")],
     "out": -22 * DAY - 4 * HOUR, "delivered": -22 * DAY - 1 * HOUR, "eta": -22 * DAY,
     "completed": -20 * DAY, "completed_by": "buyer",
     "evidence": {"photo": True, "distance": 9, "confirmed": True, "recipient": "Pak Darto", "relation": "satpam",
                  "note": "Dititipkan ke satpam kompleks"}},
    {"id": "ORD-10005", "customer": "CUS-1001", "merchant": "MER-05", "status": "PAID", "method": "EWALLET",
     "purpose": "Paid 5 minutes ago, seller has not started: free cancellation with confirmation buttons",
     "items": [item("panci", 1, "Merah")], "fee": 16_000, "placed": -6, "paid": -5, "eta": 3 * DAY},
    {"id": "ORD-10006", "customer": "CUS-1001", "merchant": "MER-04", "status": "PROCESSING", "method": "CARD",
     "purpose": "Seller packing for 3 hours (beyond the 60-minute grace): cancellation refused, human offered",
     "items": [item("batik_parang", 1, "M"), item("kain_mega", 1, "Biru")], "fee": 21_000,
     "placed": -4 * HOUR, "paid": -4 * HOUR + 2, "packed": -3 * HOUR, "eta": 3 * DAY},
    {"id": "ORD-10007", "customer": "CUS-1001", "merchant": "MER-07", "status": "AWAITING_PAYMENT",
     "method": "BANK_TRANSFER", "purpose": "Unpaid virtual account (due in ~23 hours): pay or cancel, no refund",
     "items": [item("novel"), item("resep")], "fee": 19_000, "va": "8808081234567890",
     "placed": -1 * HOUR, "eta": 4 * DAY},
    {"id": "ORD-10008", "customer": "CUS-1001", "merchant": "MER-01", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "One of two mice is broken: photo required (Rp119.000 > Rp50.000), then instant refund",
     "items": [item("m2", 2, "Hitam"), item("usbc"), item("mousepad")], "fee": 11_000,
     "voucher": "LUMO10", "discount": 30_000, "courier": "CRR-ENX", "tracking": "ENX0098127781",
     "placed": -3 * DAY - 5 * HOUR, "packed": -3 * DAY - 1 * HOUR, "shipped": -2 * DAY - 20 * HOUR,
     "transit": [(-2 * DAY - 14 * HOUR, "Paket tiba di hub Ekspres Nusantara Jakarta Barat")],
     "out": -2 * DAY - 4 * HOUR, "delivered": -2 * DAY - 1 * HOUR, "eta": -2 * DAY,
     "evidence": {"photo": True, "distance": 4, "confirmed": True, "recipient": "Budi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-10009", "customer": "CUS-1001", "merchant": "MER-11", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Completed 30 days ago (an earlier claim was refunded): new complaints are refused",
     "items": [item("gayo", 2, "Biji utuh"), item("teh")], "fee": 14_000,
     "courier": "CRR-KLT", "tracking": "KLT2608270915",
     "placed": -40 * DAY, "paid": -40 * DAY + 2, "packed": -40 * DAY + 4 * HOUR, "shipped": -39 * DAY - 15 * HOUR,
     "transit": [(-39 * DAY - 6 * HOUR, "Paket tiba di hub Kilat Kirim Bandung"),
                 (-38 * DAY - 3 * HOUR, "Paket tiba di hub Kilat Kirim Jakarta Selatan")],
     "out": -37 * DAY - 5 * HOUR, "delivered": -37 * DAY - 2 * HOUR, "eta": -37 * DAY,
     "completed": -30 * DAY - 2 * HOUR, "completed_by": "auto",
     "evidence": {"photo": True, "distance": 5, "confirmed": True, "recipient": "Budi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"},
     "refunds": [{"reason": "MISSING_ITEM", "items": [("teh", 1)], "status": "COMPLETED", "at": -36 * DAY,
                  "by": "ai", "key": "seed:ORD-10009:missing-item",
                  "detail": "Teh Hijau Premium 100g tidak ada di dalam paket"}]},
    {"id": "ORD-10010", "customer": "CUS-1001", "merchant": "MER-08", "status": "SHIPPED", "method": "EWALLET",
     "purpose": "Stuck in transit, ETA passed 3 days ago (> 48 hours): late-shipment investigation by a human",
     "items": [item("balok")], "fee": 17_000, "courier": "CRR-CPS", "tracking": "CPS3302746610",
     "placed": -9 * DAY, "packed": -8 * DAY - 16 * HOUR, "shipped": -8 * DAY - 2 * HOUR,
     "transit": [(-7 * DAY - 12 * HOUR, "Paket tiba di hub Cepat Sampai Semarang"),
                 (-6 * DAY - 3 * HOUR, "Paket diberangkatkan dari hub Semarang menuju Jakarta")],
     "eta": -3 * DAY},
    {"id": "ORD-10011", "customer": "CUS-1001", "merchant": "MER-03", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "Rp459.000 shoes damaged / not as described: above the AI limit, human review (refund queue)",
     "items": [item("swift", 1, "Hitam, 42")], "fee": 26_000, "shipping_discount": 20_000,
     "courier": "CRR-KLT", "tracking": "KLT2610010587",
     "placed": -6 * DAY, "paid": -6 * DAY + 2, "packed": -5 * DAY - 21 * HOUR, "shipped": -5 * DAY - 9 * HOUR,
     "transit": [(-5 * DAY - 1 * HOUR, "Paket tiba di hub Kilat Kirim Surabaya"),
                 (-3 * DAY - 20 * HOUR, "Paket tiba di hub Kilat Kirim Jakarta Selatan")],
     "out": -3 * DAY - 6 * HOUR, "delivered": -3 * DAY - 2 * HOUR, "eta": -3 * DAY,
     "evidence": {"photo": True, "distance": 7, "confirmed": True, "recipient": "Budi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-10012", "customer": "CUS-1001", "merchant": "MER-12", "status": "CANCELLED", "method": "EWALLET",
     "purpose": "Cancelled by the seller 10 days ago (out of stock), refunded to the e-wallet",
     "items": [item("popok", 2, "L"), item("tisu_basah")], "fee": 18_000,
     "placed": -10 * DAY - 5 * HOUR, "cancelled": -10 * DAY - 1 * HOUR,
     "cancel_reason": "Stok habis di penjual", "cancel_event": "Pesanan dibatalkan oleh penjual: stok habis",
     "cancelled_by": "seller",
     "refunds": [{"reason": "CANCELLATION", "status": "COMPLETED", "at": -10 * DAY - 1 * HOUR, "by": "system",
                  "key": "cancel:ORD-10012", "detail": "Stok habis di penjual"}]},
    {"id": "ORD-10013", "customer": "CUS-1001", "merchant": "MER-11", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Completed order used for the product-safety scenario (urgent handoff)",
     "items": [item("madu")], "fee": 14_000, "courier": "CRR-KLT", "tracking": "KLT2609210448",
     "placed": -22 * DAY, "paid": -22 * DAY + 2, "packed": -22 * DAY + 3 * HOUR, "shipped": -21 * DAY - 14 * HOUR,
     "transit": [(-21 * DAY - 5 * HOUR, "Paket tiba di hub Kilat Kirim Bandung"),
                 (-20 * DAY - 2 * HOUR, "Paket tiba di hub Kilat Kirim Jakarta Selatan")],
     "out": -19 * DAY - 5 * HOUR, "delivered": -19 * DAY - 2 * HOUR, "eta": -19 * DAY,
     "completed": -17 * DAY, "completed_by": "buyer",
     "evidence": {"photo": True, "distance": 5, "confirmed": True, "recipient": "Budi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    # --- Siti: Platinum, repeated delivery complaints, high-value laptop ------------------------------
    {"id": "ORD-20001", "customer": "CUS-1002", "merchant": "MER-02", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Delivered 4 days late (case CS-SIT001, resolved)",
     "items": [item("ricecooker", 1, "Putih")], "fee": 19_000, "courier": "CRR-KLT", "tracking": "KLT2609080551",
     "placed": -27 * DAY, "packed": -26 * DAY - 18 * HOUR, "shipped": -26 * DAY - 6 * HOUR,
     "transit": [(-25 * DAY - 20 * HOUR, "Paket tiba di hub Kilat Kirim Bandung"),
                 (-23 * DAY - 10 * HOUR, "Paket tertahan di hub transit Kilat Kirim Cikarang (salah sortir)")],
     "events": [(-21 * DAY - 3 * HOUR, "DELIVERY_FAILED",
                 "Pengiriman gagal: penerima tidak di tempat (kantor tutup), dijadwalkan ulang")],
     "out": -20 * DAY - 4 * HOUR, "delivered": -20 * DAY - 1 * HOUR, "eta": -24 * DAY,
     "completed": -18 * DAY, "completed_by": "buyer",
     "evidence": {"photo": True, "distance": 18, "confirmed": True, "recipient": "Lia", "relation": "resepsionis",
                  "note": "Diterima resepsionis kantor"}},
    {"id": "ORD-20002", "customer": "CUS-1002", "merchant": "MER-13", "status": "DELIVERED",
     "method": "BANK_TRANSFER", "va": "8808081298765432",
     "purpose": "Rp8.999.000 laptop with a cracked screen: high value, always a human (refund queue, supervisor)",
     "items": [item("sorabook", 1, "Abu-abu, 16GB/512GB"), item("sleeve", 1, "Abu-abu")], "fee": 35_000,
     "shipping_discount": 35_000, "courier": "CRR-ENX", "tracking": "ENX0098120017",
     "placed": -3 * DAY - 6 * HOUR, "paid": -3 * DAY - 5 * HOUR, "packed": -3 * DAY - 2 * HOUR,
     "shipped": -2 * DAY - 18 * HOUR,
     "transit": [(-2 * DAY - 10 * HOUR, "Paket tiba di hub Ekspres Nusantara Jakarta Pusat")],
     "out": -1 * DAY - 5 * HOUR, "delivered": -1 * DAY - 2 * HOUR, "eta": -1 * DAY,
     "evidence": {"photo": True, "distance": 20, "confirmed": True, "recipient": "Lia", "relation": "resepsionis",
                  "note": "Diterima resepsionis kantor"}},
    {"id": "ORD-20003", "customer": "CUS-1002", "merchant": "MER-06", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Ordinary completed order",
     "items": [item("skincare_set"), item("sunscreen")], "fee": 15_000, "courier": "CRR-CPS",
     "tracking": "CPS3301770293",
     "placed": -14 * DAY, "packed": -13 * DAY - 20 * HOUR, "shipped": -13 * DAY - 8 * HOUR,
     "transit": [(-12 * DAY - 22 * HOUR, "Paket tiba di hub Cepat Sampai Bandung"),
                 (-11 * DAY - 6 * HOUR, "Paket tiba di hub Cepat Sampai Jakarta Pusat")],
     "out": -10 * DAY - 5 * HOUR, "delivered": -10 * DAY - 2 * HOUR, "eta": -10 * DAY,
     "completed": -9 * DAY, "completed_by": "buyer",
     "evidence": {"photo": True, "distance": 10, "confirmed": True, "recipient": "Lia", "relation": "resepsionis",
                  "note": "Diterima resepsionis kantor"}},
    {"id": "ORD-20004", "customer": "CUS-1002", "merchant": "MER-09", "status": "SHIPPED", "method": "EWALLET",
     "purpose": "Late again: ETA passed 1 day ago (under 48 hours, still in transit); open case CS-SIT002",
     "items": [item("kursi", 1, "Hitam")], "fee": 45_000, "courier": "CRR-KLT", "tracking": "KLT2610030219",
     "placed": -5 * DAY, "packed": -4 * DAY - 18 * HOUR, "shipped": -4 * DAY - 4 * HOUR,
     "transit": [(-3 * DAY - 20 * HOUR, "Paket tiba di hub Kilat Kirim Tangerang"),
                 (-2 * DAY - 8 * HOUR, "Paket diberangkatkan dari hub Tangerang menuju Jakarta Pusat")],
     "eta": -1 * DAY},
    # --- Andi: repeated "not received" claims -----------------------------------------------------------
    {"id": "ORD-30001", "customer": "CUS-1003", "merchant": "MER-10", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "New 'not received' claim despite a delivery photo 15 m from the address: fraud review",
     "items": [item("lampu_sensor", 2)], "fee": 9_000, "courier": "CRR-CPS", "tracking": "CPS3302915508",
     "placed": -3 * DAY - 4 * HOUR, "packed": -3 * DAY, "shipped": -2 * DAY - 16 * HOUR,
     "transit": [(-2 * DAY - 8 * HOUR, "Paket tiba di hub Cepat Sampai Jakarta Utara"),
                 (-1 * DAY - 10 * HOUR, "Paket tiba di hub Cepat Sampai Bandung")],
     "out": -1 * DAY - 1 * HOUR, "delivered": -22 * HOUR, "eta": -1 * DAY,
     "delivered_note": "Paket ditandai tiba — diletakkan di depan pintu (foto terlampir)",
     "evidence": {"photo": True, "distance": 15, "confirmed": False, "recipient": None,
                  "note": "Paket diletakkan di depan pintu, foto terlampir"}},
    {"id": "ORD-30002", "customer": "CUS-1003", "merchant": "MER-01", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Earlier 'not received' refund (12 days ago)",
     "items": [item("charger")], "fee": 13_000, "courier": "CRR-KLT", "tracking": "KLT2609230774",
     "placed": -16 * DAY, "packed": -15 * DAY - 20 * HOUR, "shipped": -15 * DAY - 8 * HOUR,
     "transit": [(-14 * DAY - 18 * HOUR, "Paket tiba di hub Kilat Kirim Bandung")],
     "out": -13 * DAY - 4 * HOUR, "delivered": -13 * DAY - 1 * HOUR, "eta": -13 * DAY,
     "completed": -6 * DAY - 1 * HOUR, "completed_by": "auto",
     "delivered_note": "Paket ditandai tiba — diletakkan di teras (foto terlampir)",
     "evidence": {"photo": True, "distance": 25, "confirmed": False, "recipient": None,
                  "note": "Paket diletakkan di teras, foto terlampir"},
     "refunds": [{"reason": "NOT_RECEIVED", "status": "COMPLETED", "at": -12 * DAY, "by": "ai",
                  "key": "seed:ORD-30002:not-received", "detail": "Pelanggan menyatakan paket tidak diterima"}]},
    {"id": "ORD-30003", "customer": "CUS-1003", "merchant": "MER-06", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Earlier 'not received' refund (29 days ago)",
     "items": [item("serum")], "fee": 13_000, "courier": "CRR-CPS", "tracking": "CPS3301500861",
     "placed": -33 * DAY, "packed": -33 * DAY + 5 * HOUR, "shipped": -32 * DAY - 10 * HOUR,
     "transit": [(-31 * DAY - 20 * HOUR, "Paket tiba di hub Cepat Sampai Bandung")],
     "out": -31 * DAY - 4 * HOUR, "delivered": -31 * DAY - 1 * HOUR, "eta": -31 * DAY,
     "completed": -24 * DAY - 1 * HOUR, "completed_by": "auto",
     "delivered_note": "Paket ditandai tiba — diletakkan di depan pintu (foto terlampir)",
     "evidence": {"photo": True, "distance": 30, "confirmed": False, "recipient": None,
                  "note": "Paket diletakkan di depan pintu, foto terlampir"},
     "refunds": [{"reason": "NOT_RECEIVED", "status": "COMPLETED", "at": -29 * DAY - 12 * HOUR, "by": "ai",
                  "key": "seed:ORD-30003:not-received", "detail": "Pelanggan menyatakan paket tidak diterima"}]},
    {"id": "ORD-30004", "customer": "CUS-1003", "merchant": "MER-10", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Earlier 'not received' refund (55 days ago)",
     "items": [item("senter")], "fee": 11_000, "courier": "CRR-KLT", "tracking": "KLT2608120336",
     "placed": -59 * DAY, "packed": -58 * DAY - 20 * HOUR, "shipped": -58 * DAY - 6 * HOUR,
     "transit": [(-57 * DAY - 12 * HOUR, "Paket tiba di hub Kilat Kirim Bandung")],
     "out": -56 * DAY - 4 * HOUR, "delivered": -56 * DAY - 1 * HOUR, "eta": -56 * DAY,
     "completed": -49 * DAY - 1 * HOUR, "completed_by": "auto",
     "delivered_note": "Paket ditandai tiba — diletakkan di depan pintu (foto terlampir)",
     "evidence": {"photo": True, "distance": 22, "confirmed": False, "recipient": None,
                  "note": "Paket diletakkan di depan pintu, foto terlampir"},
     "refunds": [{"reason": "NOT_RECEIVED", "status": "COMPLETED", "at": -55 * DAY, "by": "ai",
                  "key": "seed:ORD-30004:not-received", "detail": "Pelanggan menyatakan paket tidak diterima"}]},
    {"id": "ORD-30005", "customer": "CUS-1003", "merchant": "MER-02", "status": "COMPLETED", "method": "EWALLET",
     "purpose": "Ordinary completed order",
     "items": [item("keranjang", 2, "Krem")], "fee": 12_000, "courier": "CRR-KLT", "tracking": "KLT2608260190",
     "placed": -42 * DAY, "packed": -42 * DAY + 4 * HOUR, "shipped": -41 * DAY - 14 * HOUR,
     "transit": [(-41 * DAY - 4 * HOUR, "Paket tiba di hub Kilat Kirim Bandung")],
     "out": -40 * DAY - 4 * HOUR, "delivered": -40 * DAY - 1 * HOUR, "eta": -40 * DAY,
     "completed": -38 * DAY, "completed_by": "buyer",
     "evidence": {"photo": True, "distance": 8, "confirmed": True, "recipient": "Andi", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    # --- Maya (English, 3-day-old account) --------------------------------------------------------------
    {"id": "ORD-40001", "customer": "CUS-1004", "merchant": "MER-06", "status": "DELIVERED", "method": "EWALLET",
     "purpose": "Her first order (delivered 26 hours ago), so WELCOME25 no longer applies",
     "items": [item("serum"), item("sunscreen")], "fee": 19_000, "courier": "CRR-KLT", "tracking": "KLT2610040682",
     "placed": -2 * DAY - 20 * HOUR, "packed": -2 * DAY - 16 * HOUR, "shipped": -2 * DAY - 8 * HOUR,
     "transit": [(-2 * DAY - 1 * HOUR, "Paket tiba di hub Kilat Kirim Bandung"),
                 (-1 * DAY - 9 * HOUR, "Paket tiba di hub Kilat Kirim Surabaya")],
     "out": -1 * DAY - 5 * HOUR, "delivered": -1 * DAY - 2 * HOUR, "eta": -1 * DAY,
     "evidence": {"photo": True, "distance": 5, "confirmed": True, "recipient": "Maya", "relation": "penerima",
                  "note": "Diterima langsung oleh pembeli"}},
    {"id": "ORD-40002", "customer": "CUS-1004", "merchant": "MER-04", "status": "PROCESSING", "method": "CARD",
     "purpose": "Seller started packing 2 minutes ago: cancellation allowed within 60 minutes",
     "items": [item("outer_batik", 1, "All size, Biru")], "fee": 22_000,
     "placed": -35, "paid": -34, "packed": -2, "eta": 4 * DAY},
]

VOUCHERS = [
    {"code": "HEMAT50", "title": "Diskon Rp50.000 min. belanja Rp300.000", "discount_type": "FIXED",
     "discount_value": 50_000, "min_spend": 300_000, "days_active": 20, "days_valid": 30, "used_count": 2_340},
    {"code": "WELCOME25", "title": "Diskon 25% pengguna baru (maks. Rp50.000)", "discount_type": "PERCENT",
     "discount_value": 25, "max_discount": 50_000, "min_spend": 100_000, "new_user_only": True,
     "days_valid": 60, "used_count": 812},
    {"code": "GRATISONGKIR", "title": "Gratis ongkir hingga Rp20.000", "discount_type": "FREE_DELIVERY",
     "discount_value": 20_000, "max_discount": 20_000, "min_spend": 50_000, "days_valid": 30, "total_quota": 5_000,
     "used_count": 5_000},
    {"code": "LUMO10", "title": "Diskon 10% Lumo Gadget Official (maks. Rp30.000, dompet digital)",
     "discount_type": "PERCENT", "discount_value": 10, "max_discount": 30_000, "min_spend": 150_000,
     "merchant_ids": ["MER-01"], "payment_methods": ["EWALLET"], "days_active": 10, "days_valid": 14,
     "used_count": 431},
    {"code": "PAYDAY20", "title": "Promo Gajian 20% (maks. Rp40.000)", "discount_type": "PERCENT",
     "discount_value": 20, "max_discount": 40_000, "min_spend": 200_000, "days_active": 37, "days_valid": -7,
     "used_count": 3_118},
]

# (customer, code, cart_subtotal, merchant, payment_method, status, failure_reason, minutes_ago).
# An APPLIED attempt is linked to the customer's order that carries the same voucher code.
VOUCHER_ATTEMPTS = [
    ("CUS-1001", "LUMO10", 342_000, "MER-01", "EWALLET", "APPLIED", None, 3 * DAY + 5 * HOUR),
    ("CUS-1001", "HEMAT50", 240_000, "MER-06", "EWALLET", "REJECTED", "MIN_SPEND", 35),
    ("CUS-1004", "WELCOME25", 229_000, "MER-04", "CARD", "REJECTED", "NEW_USER_ONLY", 40),
    ("CUS-1002", "PAYDAY20", 368_000, "MER-06", "EWALLET", "REJECTED", "EXPIRED", 2 * DAY),
]

# Support cases with their chat history (same shape as sample_data.CASES). Keys: reference, customer, order,
# queue, priority, status (case), intent, reason (escalation), minutes_ago (created), assigned (agent e-mail),
# conversation_status, resolution, sentiment, csat (score, comment) for resolved threads, issue / claim /
# facts / policy / actions / next_step (the AI summary), note (internal), risk (staff-only risk context),
# refund_for (link that order's refund to the case) and messages: (minutes relative to loading, role, text),
# where role "agent" is the assigned agent. The SLA deadline is created + SLA(priority); the active cases here
# have headroom so the CRM is not all red.
PRIOR_CASES = [
    {"reference": "CS-SIT001", "customer": "CUS-1002", "order": "ORD-20001", "queue": "delivery",
     "priority": "medium", "status": "RESOLVED", "intent": "ORDER_STATUS", "reason": "severe_delay",
     "minutes_ago": 20 * DAY + 8 * HOUR, "assigned": "agent2@cs.local", "conversation_status": "RESOLVED",
     "resolution": "RESOLVED_INFO_PROVIDED", "sentiment": "negative",
     "csat": (3, "Dibantu cepat, tapi paketnya tetap terlambat."),
     "issue": "Paket ORD-20001 terlambat lebih dari 3 hari dari estimasi",
     "claim": "Pelanggan menyampaikan paket belum sampai padahal estimasi sudah lewat 3 hari",
     "facts": ["ORD-20001 dikirim dengan Kilat Kirim (Reguler), resi KLT2609080551",
               "Paket tertahan di hub transit Cikarang karena salah sortir"],
     "actions": ["Melacak paket bersama ekspedisi", "Pengantaran dijadwalkan ulang hari yang sama"],
     "next_step": "Pastikan paket diterima dan tawarkan kompensasi ongkir bila pelanggan meminta",
     "messages": [(-20 * DAY - 8 * HOUR, "customer", "Paket ORD-20001 sudah lewat estimasi 3 hari tapi belum juga "
                                                   "sampai. Tolong dicek."),
                  (-20 * DAY - 8 * HOUR + 1, "ai", "Mohon maaf atas keterlambatannya, Kak Siti. Saya teruskan ke tim "
                                                 "customer service agar paket Anda dilacak bersama ekspedisi."),
                  (-20 * DAY - 8 * HOUR + 1, "system", "Percakapan diteruskan ke tim customer service. Nomor kasus: "
                                                     "CS-SIT001."),
                  (-20 * DAY - 7 * HOUR - 30, "agent", "Halo Kak Siti, saya Rina. Paket Anda tertahan di hub transit "
                                                     "Cikarang karena salah sortir dan sudah dijadwalkan diantar hari "
                                                     "ini. Mohon maaf atas ketidaknyamanannya."),
                  (-20 * DAY - 5 * HOUR, "system", "Kasus ditutup: informasi sudah diberikan.")]},
    {"reference": "CS-SIT002", "customer": "CUS-1002", "order": "ORD-20004", "queue": "delivery",
     "priority": "medium", "status": "OPEN", "intent": "COMPLAINT_ESCALATION", "reason": "severe_delay",
     "minutes_ago": 2 * HOUR, "conversation_status": "WAITING_FOR_AGENT", "sentiment": "negative",
     "issue": "Paket ORD-20004 kembali terlambat; pelanggan meminta kompensasi atas keterlambatan berulang",
     "claim": "Pelanggan menyatakan ini keterlambatan yang kesekian kalinya dan meminta kompensasi",
     "facts": ["ORD-20004 dikirim dengan Kilat Kirim (Reguler), resi KLT2610030219",
               "Estimasi tiba sudah lewat sekitar 1 hari; pembaruan terakhir dari hub Tangerang",
               "Kasus keterlambatan sebelumnya: CS-SIT001 (ORD-20001)"],
     "actions": ["Memeriksa status dan riwayat pelacakan paket"],
     "next_step": "Hubungi Kilat Kirim untuk posisi paket dan putuskan kompensasi sesuai S&K Kompensasi",
     "messages": [(-2 * HOUR, "customer", "Paket ORD-20004 lagi-lagi terlambat, sudah lewat estimasi. Ini sudah "
                                         "kesekian kalinya, saya minta kompensasi."),
                  (-2 * HOUR + 1, "ai", "Mohon maaf, Kak Siti. Paket ORD-20004 masih dalam perjalanan dan sudah "
                                       "melewati estimasi tiba. Permintaan kompensasi perlu diputuskan tim kami, "
                                       "jadi saya teruskan ke agen customer service."),
                  (-2 * HOUR + 1, "system", "Percakapan diteruskan ke tim customer service. Nomor kasus: CS-SIT002.")]},
    {"reference": "CS-SIT003", "customer": "CUS-1002", "order": None, "queue": "complaints", "priority": "low",
     "status": "PENDING_CUSTOMER", "intent": "COMPLAINT_ESCALATION", "reason": "customer_request",
     "minutes_ago": 4 * HOUR, "assigned": "agent2@cs.local", "conversation_status": "HUMAN_ACTIVE",
     "sentiment": "negative",
     "issue": "Keluhan kompensasi atas keterlambatan sebelumnya belum ditindaklanjuti",
     "claim": "Pelanggan merasa keluhan kompensasinya belum ditanggapi",
     "facts": ["Riwayat kasus keterlambatan: CS-SIT001 (selesai)"],
     "actions": ["Agen menanyakan nomor pesanan yang dimaksud"],
     "next_step": "Tunggu balasan pelanggan, lalu proses kompensasi sesuai S&K Kompensasi",
     "note": "Menunggu pelanggan menyebutkan nomor pesanan. Jika ORD-20001, kompensasi voucher ongkir sesuai S&K.",
     "messages": [(-4 * HOUR, "customer", "Keluhan kompensasi saya sebelumnya belum ditindaklanjuti. Saya mau bicara "
                                         "dengan agen."),
                  (-4 * HOUR + 1, "system", "Percakapan diteruskan ke tim customer service. Nomor kasus: CS-SIT003."),
                  (-4 * HOUR + 10, "system", "Rina dari tim customer service telah bergabung dalam percakapan."),
                  (-4 * HOUR + 12, "agent", "Halo Kak Siti, saya Rina. Boleh sebutkan nomor pesanan yang dimaksud "
                                           "agar kompensasinya bisa saya proses?")]},
]

CATEGORIES = [
    ("refund", "Komplain & Pengembalian", "refund"), ("delivery", "Pengiriman", "delivery"),
    ("payment", "Pembayaran", "payment"), ("voucher", "Voucher & Promo", "voucher"),
    ("cancellation", "Pembatalan", "cancellation"), ("account", "Akun & Keamanan", "account"),
    ("general", "Umum", "general"),
]

# Knowledge documents (files in app/seed/knowledge/). Versions are uploaded in order; each is processed,
# approved (if its type needs approval) and published with its effective date.
KNOWLEDGE = [
    {"slug": "refund-policy", "title": "Kebijakan Pengembalian Barang dan Dana", "doc_type": "POLICY",
     "category": "refund",
     "versions": [("refund-policy-v3.0.md", "3.0", "2026-03-01"), ("refund-policy-v3.1.md", "3.1", "2026-08-01")]},
    {"slug": "delivery-policy", "title": "Kebijakan Pengiriman", "doc_type": "POLICY", "category": "delivery",
     "versions": [("delivery-policy.md", "2.3", "2026-06-15")]},
    {"slug": "cancellation-policy", "title": "Kebijakan Pembatalan Pesanan", "doc_type": "POLICY",
     "category": "cancellation", "versions": [("cancellation-policy.md", "2.0", "2026-05-01")]},
    {"slug": "voucher-terms", "title": "Syarat dan Ketentuan Voucher", "doc_type": "TNC", "category": "voucher",
     "versions": [("voucher-terms.md", "1.4", "2026-07-01")]},
    {"slug": "payment-faq", "title": "FAQ Pembayaran", "doc_type": "FAQ", "category": "payment",
     "versions": [("payment-faq.md", "1.2", "2026-07-10")]},
    {"slug": "general-faq", "title": "FAQ Umum", "doc_type": "FAQ", "category": "general",
     "versions": [("general-faq.csv", "1.0", "2026-01-15")]},
    {"slug": "terms-of-service", "title": "Syarat Layanan", "doc_type": "TNC", "category": "general",
     "versions": [("syarat-layanan.pdf", "4.0", "2026-01-01")]},
    {"slug": "sop-delivery-dispute", "title": "SOP Sengketa Pengiriman dan Pengembalian", "doc_type": "SOP",
     "category": "delivery", "audience": "INTERNAL", "versions": [("sop-delivery-dispute.md", "1.1", "2026-06-20")]},
    {"slug": "complaint-warranty-guide", "title": "Panduan Komplain dan Garansi Produk", "doc_type": "GUIDE",
     "category": "refund", "versions": [("complaint-warranty-guide.md", "1.0", "2026-08-01")]},
]

# Policy rule sets. "rules" are overrides on top of app.domain.policy.DEFAULT_RULES (the loader stores the
# merged, complete rule set so the CMS shows every parameter). 3.1 = the engine defaults.
POLICY_RULES = [
    {"policy_key": "refund", "version_label": "3.0", "status": "INACTIVE", "linked": "refund-policy",
     "effective": "2026-03-01",
     "rules": {"claim_window_hours": {"WRONG_ITEM": 72, "MISSING_ITEM": 72, "DAMAGED_ITEM": 72,
                                      "NOT_AS_DESCRIBED": 72, "NOT_RECEIVED": 48},
               "auto_approve_max_amount": 100_000}},
    {"policy_key": "refund", "version_label": "3.1", "status": "ACTIVE", "linked": "refund-policy",
     "effective": "2026-08-01", "rules": {}},
    {"policy_key": "cancellation", "version_label": "2.0", "status": "ACTIVE", "linked": "cancellation-policy",
     "effective": "2026-05-01", "rules": {}},
    {"policy_key": "payment", "version_label": "1.2", "status": "ACTIVE", "linked": "payment-faq",
     "effective": "2026-07-10", "rules": {}},
]


# ------------------------------------------------------------------------------------------------
# Pure helpers: what an order spec becomes in the database (used by both loaders and the data sheets)
# ------------------------------------------------------------------------------------------------
_PAYMENT_LABELS = {"EWALLET": "dompet digital", "CARD": "kartu kredit/debit", "BANK_TRANSFER": "Virtual Account"}
_EVENT_RANK = {"ORDER_CREATED": 0, "PAYMENT_CONFIRMED": 1, "SELLER_PROCESSING": 2, "SHIPPED": 3, "IN_TRANSIT": 4,
               "DELIVERY_FAILED": 4, "OUT_FOR_DELIVERY": 5, "DELIVERED": 6, "CANCELLED": 7, "REFUND_ISSUED": 8,
               "COMPLETED": 9}


def courier(courier_id: str | None) -> dict[str, Any] | None:
    return next((c for c in COURIERS if c["id"] == courier_id), None)


def order_lines(o: dict[str, Any]) -> list[dict[str, Any]]:
    """Order lines in display order: {position, key, name, variant, sku, category, quantity, unit_price}."""
    return [{"position": i, "key": it["key"], "name": it["name"], "variant": it["variant"], "sku": it["sku"],
             "category": it["category"], "quantity": it["qty"], "unit_price": it["price"]}
            for i, it in enumerate(o["items"])]


def order_amounts(o: dict[str, Any]) -> dict[str, int]:
    """total = subtotal + delivery_fee + service_fee - discount - shipping_discount."""
    subtotal = sum(it["qty"] * it["price"] for it in o["items"])
    discount, shipping_discount = o.get("discount", 0), o.get("shipping_discount", 0)
    total = subtotal + o["fee"] + SERVICE_FEE - discount - shipping_discount
    return {"subtotal": subtotal, "delivery_fee": o["fee"], "service_fee": SERVICE_FEE, "discount": discount,
            "shipping_discount": shipping_discount, "total": total}


def order_totals(o: dict[str, Any]) -> tuple[int, int]:
    """(subtotal, total) exactly as the loaders store them."""
    a = order_amounts(o)
    return a["subtotal"], a["total"]


def paid_at(o: dict[str, Any]) -> float | None:
    """Minute the order was paid online; None for COD and unpaid orders."""
    if o["method"] == "COD" or o["status"] == "AWAITING_PAYMENT" or o.get("va_status"):
        return None
    if "paid" in o:
        return o["paid"]
    return o["placed"] + (45 if o["method"] == "BANK_TRANSFER" else 1)


def payment_due(o: dict[str, Any]) -> float | None:
    """Virtual-account deadline (24 hours after checkout) for BANK_TRANSFER orders."""
    return o["placed"] + 24 * HOUR if o["method"] == "BANK_TRANSFER" else None


def order_refunds(o: dict[str, Any]) -> list[dict[str, Any]]:
    """Seeded refunds with amounts: items = [{key, name, quantity, amount}] for item claims.

    CANCELLATION refunds the total; NOT_RECEIVED the total minus earlier claims; item claims
    Σ unit price × claimed quantity.
    """
    total = order_totals(o)[1]
    lines = {it["key"]: it for it in o["items"]}
    out: list[dict[str, Any]] = []
    for r in o.get("refunds", []):
        items = [{"key": key, "name": lines[key]["name"], "quantity": qty, "amount": lines[key]["price"] * qty}
                 for key, qty in r.get("items", [])]
        if "amount" in r:
            amount = r["amount"]
        elif r["reason"] == "CANCELLATION":
            amount = total
        elif r["reason"] == "NOT_RECEIVED":
            amount = total - sum(x["amount"] for x in out if x["reason"] != "CANCELLATION")
        else:
            amount = sum(i["amount"] for i in items)
        done = r["status"] == "COMPLETED"
        out.append({**r, "items": items, "amount": amount,
                    "processed": r.get("processed", r["at"]) if done else None})
    return out


def order_payments(o: dict[str, Any]) -> list[dict[str, Any]]:
    """Payment rows: {id, amount, method, status, created, captured, va_number, refunded_amount}.

    COD orders have none (cash to the courier); failed attempts come first; a pending or unpaid virtual
    account keeps its number; refunds already COMPLETED are reflected on the main payment.
    """
    digits = o["id"][4:]
    total = order_totals(o)[1]
    rows = [{"id": f"PAY-{digits}-F{i}", "amount": total, "method": o["method"], "status": "FAILED",
             "created": m, "captured": None, "va_number": None, "refunded_amount": 0}
            for i, m in enumerate(o.get("failed_payments", []), start=1)]
    if o["method"] == "COD":
        return rows
    paid = paid_at(o)
    va = o.get("va") if o["method"] == "BANK_TRANSFER" else None
    if paid is None:
        status = "PENDING" if o["status"] == "AWAITING_PAYMENT" else o.get("va_status", "VOIDED")
        rows.append({"id": f"PAY-{digits}-1", "amount": total, "method": o["method"], "status": status,
                     "created": o["placed"], "captured": None, "va_number": va, "refunded_amount": 0})
        return rows
    refunded = sum(r["amount"] for r in order_refunds(o) if r["status"] == "COMPLETED")
    status = "CAPTURED" if refunded == 0 else ("REFUNDED" if refunded >= total else "PARTIALLY_REFUNDED")
    rows.append({"id": f"PAY-{digits}-1", "amount": total, "method": o["method"], "status": status,
                 "created": o["placed"] if va else paid, "captured": paid, "va_number": va,
                 "refunded_amount": refunded})
    if o.get("duplicate_payment"):  # the PSP captured the same checkout twice, 48 seconds apart
        rows.append({"id": f"PAY-{digits}-2", "amount": total, "method": o["method"], "status": "CAPTURED",
                     "created": paid + 0.8, "captured": paid + 0.8, "va_number": va, "refunded_amount": 0})
    return rows


def delivered_description(o: dict[str, Any]) -> str:
    ev = o.get("evidence") or {}
    if o.get("delivered_note"):
        return o["delivered_note"]
    if ev.get("recipient"):
        return f"Paket diterima oleh {ev['recipient']}" + (f" ({ev['relation']})" if ev.get("relation") else "")
    return "Paket ditandai tiba oleh kurir"


def order_events(o: dict[str, Any]) -> list[tuple[float, str, str]]:
    """The order timeline as (minutes, event type, Indonesian description), oldest first."""
    events: list[tuple[float, str, str]] = []
    if o["method"] == "COD":
        created = "Pesanan dibuat — bayar di tempat (COD)"
    elif o["method"] == "BANK_TRANSFER":
        created = "Pesanan dibuat, menunggu pembayaran Virtual Account"
    else:
        created = "Pesanan dibuat"
    events.append((o["placed"], "ORDER_CREATED", created))
    paid = paid_at(o)
    if paid is not None:
        attempt = len(o.get("failed_payments", []))
        events.append((paid, "PAYMENT_CONFIRMED", f"Pembayaran via {_PAYMENT_LABELS[o['method']]} berhasil"
                       + (f" (percobaan ke-{attempt + 1})" if attempt else "")))
    if "packed" in o:
        events.append((o["packed"], "SELLER_PROCESSING", "Penjual sedang mengemas pesanan"))
    if "shipped" in o:
        c = courier(o["courier"]) or {}
        events.append((o["shipped"], "SHIPPED",
                       f"Paket diserahkan ke {c.get('name')} ({c.get('service')}) — resi {o['tracking']}"))
    events += [(m, "IN_TRANSIT", text) for m, text in o.get("transit", [])]
    if "out" in o:
        events.append((o["out"], "OUT_FOR_DELIVERY", "Kurir sedang menuju alamat Anda"))
    if "delivered" in o:
        events.append((o["delivered"], "DELIVERED", delivered_description(o)))
    events += [(m, etype, text) for m, etype, text in o.get("events", [])]
    if "cancelled" in o:
        text = o.get("cancel_event") or cancellation_description(o["cancel_reason"])
        events.append((o["cancelled"], "CANCELLED", text))
    for r in order_refunds(o):
        if r["processed"] is not None:
            label = REFUND_REASON_LABELS["id"].get(r["reason"], r["reason"])
            events.append((r["processed"], "REFUND_ISSUED", f"Refund {rupiah(r['amount'])} diproses ({label})"))
    if "completed" in o:
        events.append((o["completed"], "COMPLETED", "Pesanan selesai otomatis 7 hari setelah paket tiba"
                       if o.get("completed_by") == "auto" else "Pembeli mengonfirmasi pesanan diterima"))
    return sorted(events, key=lambda e: (e[0], _EVENT_RANK.get(e[1], 5)))
