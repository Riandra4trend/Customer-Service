"""Demo data: one scenario per spec use case. Times are relative to seeding time."""

from __future__ import annotations

DEMO_PASSWORD = "Demo123!"

DEMO_USERS = [
    {"email": "admin@cs.local", "name": "Alya Admin", "role": "ADMIN", "note": "Everything"},
    {"email": "km@cs.local", "name": "Kevin Knowledge", "role": "KNOWLEDGE_MANAGER", "note": "Upload / publish knowledge"},
    {"email": "supervisor@cs.local", "name": "Sari Supervisor", "role": "SUPERVISOR",
     "note": "Approve documents, refunds > agent limit, risk context"},
    {"email": "agent@cs.local", "name": "Dimas Pratama", "role": "CUSTOMER_SERVICE_AGENT", "note": "CRM agent"},
    {"email": "agent2@cs.local", "name": "Rina Wulandari", "role": "CUSTOMER_SERVICE_AGENT", "note": "CRM agent"},
    {"email": "viewer@cs.local", "name": "Vina Viewer", "role": "VIEWER", "note": "Read-only"},
    {"email": "budi@example.com", "name": "Budi Santoso", "role": "CUSTOMER", "customer_id": "CUS-1001",
     "note": "Customer: status, wrong item, not received, double charge, voucher, cancel"},
    {"email": "siti@example.com", "name": "Siti Rahayu", "role": "CUSTOMER", "customer_id": "CUS-1002",
     "note": "Customer: repeated complaints, high-value order"},
    {"email": "andi@example.com", "name": "Andi Wijaya", "role": "CUSTOMER", "customer_id": "CUS-1003",
     "note": "Customer: disputed delivery (routes to human review)"},
    {"email": "maya@example.com", "name": "Maya Lestari", "role": "CUSTOMER", "customer_id": "CUS-1004",
     "note": "Customer (English): new-user voucher, cancellation"},
]

CUSTOMERS = [
    {"id": "CUS-1001", "name": "Budi Santoso", "email": "budi@example.com", "phone": "081234567890", "tier": "GOLD",
     "city": "Jakarta", "address": "Jl. Kemang Raya No. 12, Jakarta Selatan", "language": "id", "age_days": 420},
    {"id": "CUS-1002", "name": "Siti Rahayu", "email": "siti@example.com", "phone": "081298765432",
     "tier": "PLATINUM", "city": "Jakarta", "address": "Jl. Sudirman Kav. 45, Jakarta Pusat", "language": "id",
     "age_days": 900},
    {"id": "CUS-1003", "name": "Andi Wijaya", "email": "andi@example.com", "phone": "085711223344",
     "tier": "REGULAR", "city": "Bandung", "address": "Jl. Dago No. 88, Bandung", "language": "id", "age_days": 75},
    {"id": "CUS-1004", "name": "Maya Lestari", "email": "maya@example.com", "phone": "081355566677",
     "tier": "REGULAR", "city": "Surabaya", "address": "Jl. Darmo No. 5, Surabaya", "language": "en", "age_days": 3},
]

MERCHANTS = [
    {"id": "MER-01", "name": "Ayam Geprek Mantap", "city": "Jakarta", "phone": "0217001001", "rating": 4.6},
    {"id": "MER-02", "name": "Warung Nasi Bu Tini", "city": "Jakarta", "phone": "0217001002", "rating": 4.7},
    {"id": "MER-03", "name": "Kopi Senja Selatan", "city": "Jakarta", "phone": "0217001003", "rating": 4.8},
    {"id": "MER-04", "name": "Martabak Bangka Asli", "city": "Jakarta", "phone": "0217001004", "rating": 4.5},
    {"id": "MER-05", "name": "Sate Madura Cak Imron", "city": "Jakarta", "phone": "0217001005", "rating": 4.7},
    {"id": "MER-06", "name": "Bakso Solo Pak Min", "city": "Jakarta", "phone": "0217001006", "rating": 4.4},
    {"id": "MER-07", "name": "Dapur Katering Nusantara", "city": "Jakarta", "phone": "0217001007", "rating": 4.9},
    {"id": "MER-08", "name": "Mie Kocok Mang Dadang", "city": "Bandung", "phone": "0227001008", "rating": 4.5},
    {"id": "MER-09", "name": "Rawon Setan Surabaya", "city": "Surabaya", "phone": "0317001009", "rating": 4.6},
]

COURIERS = [
    {"id": "CRR-01", "name": "Joko Susilo", "phone": "081377700011", "vehicle": "Honda Beat", "plate": "B 4821 KJT"},
    {"id": "CRR-02", "name": "Agus Setiawan", "phone": "081377700022", "vehicle": "Yamaha NMAX", "plate": "B 3310 PQR"},
    {"id": "CRR-03", "name": "Rudi Hartono", "phone": "081377700033", "vehicle": "Honda Vario", "plate": "D 5521 ABC"},
    {"id": "CRR-04", "name": "Wawan Kurniawan", "phone": "081377700044", "vehicle": "Suzuki Nex", "plate": "L 7781 XY"},
]

# minutes are relative to "now" (negative = in the past). Items: (name, qty, unit_price)
ORDERS = [
    # --- Budi -------------------------------------------------------------------------------------
    {"id": "ORD-10001", "customer": "CUS-1001", "merchant": "MER-03", "courier": "CRR-01", "status": "DELIVERING",
     "placed": -25, "eta": 10, "method": "EWALLET", "fee": 9000,
     "items": [("Es Kopi Susu Gula Aren", 2, 24000), ("Croissant Cokelat", 1, 22000)],
     "events": [(-25, "CREATED", "Pesanan dibuat"), (-25, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-23, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-15, "COURIER_ASSIGNED", "Kurir ditugaskan"),
                (-8, "PICKED_UP", "Pesanan diambil kurir"), (-7, "DELIVERING", "Pesanan dalam perjalanan")]},
    {"id": "ORD-10002", "customer": "CUS-1001", "merchant": "MER-01", "courier": "CRR-02", "status": "DELIVERED",
     "placed": -75, "delivered": -30, "method": "EWALLET", "fee": 8000,
     "items": [("Ayam Geprek Level 3", 1, 25000), ("Nasi Putih", 1, 5000), ("Es Teh Manis", 1, 6000)],
     "evidence": {"photo": False, "distance": 8, "confirmed": True, "note": "Diterima langsung oleh pelanggan"},
     "events": [(-75, "CREATED", "Pesanan dibuat"), (-75, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-72, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-60, "COURIER_ASSIGNED", "Kurir ditugaskan"),
                (-48, "PICKED_UP", "Pesanan diambil kurir"), (-30, "DELIVERED", "Pesanan diantar")]},
    {"id": "ORD-10003", "customer": "CUS-1001", "merchant": "MER-02", "courier": "CRR-01", "status": "DELIVERED",
     "placed": -110, "delivered": -50, "method": "CARD", "fee": 7000,
     "items": [("Nasi Rames Komplit", 1, 28000), ("Es Jeruk", 1, 8000)],
     "evidence": {"photo": False, "distance": None, "confirmed": False, "note": None},
     "events": [(-110, "CREATED", "Pesanan dibuat"), (-110, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-105, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-90, "COURIER_ASSIGNED", "Kurir ditugaskan"),
                (-70, "PICKED_UP", "Pesanan diambil kurir"), (-50, "DELIVERED", "Pesanan ditandai selesai")]},
    {"id": "ORD-10004", "customer": "CUS-1001", "merchant": "MER-04", "courier": "CRR-02", "status": "DELIVERED",
     "placed": -60 * 20, "delivered": -60 * 19, "method": "EWALLET", "fee": 10000, "duplicate_payment": True,
     "items": [("Martabak Manis Keju Cokelat", 1, 58000)],
     "evidence": {"photo": True, "distance": 12, "confirmed": True, "note": "Diterima satpam"},
     "events": [(-60 * 20, "CREATED", "Pesanan dibuat"), (-60 * 20, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-60 * 19, "DELIVERED", "Pesanan diantar")]},
    {"id": "ORD-10005", "customer": "CUS-1001", "merchant": "MER-05", "courier": None, "status": "PAYMENT_CONFIRMED",
     "placed": -2, "eta": 40, "method": "EWALLET", "fee": 9000,
     "items": [("Sate Ayam 20 Tusuk", 1, 45000), ("Lontong", 2, 5000)],
     "events": [(-2, "CREATED", "Pesanan dibuat"), (-2, "PAYMENT_CONFIRMED", "Pembayaran berhasil")]},
    {"id": "ORD-10006", "customer": "CUS-1001", "merchant": "MER-06", "courier": "CRR-02", "status": "PREPARING",
     "placed": -18, "eta": 22, "method": "CARD", "fee": 8000,
     "items": [("Bakso Urat Jumbo", 2, 28000)],
     "events": [(-18, "CREATED", "Pesanan dibuat"), (-18, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-16, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-12, "PREPARING", "Makanan sedang disiapkan")]},
    # --- Siti -------------------------------------------------------------------------------------
    {"id": "ORD-20001", "customer": "CUS-1002", "merchant": "MER-02", "courier": "CRR-01", "status": "DELIVERED",
     "placed": -60 * 50, "delivered": -60 * 48, "method": "EWALLET", "fee": 8000,
     "items": [("Nasi Ayam Bakar", 2, 32000)],
     "events": [(-60 * 50, "CREATED", "Pesanan dibuat"), (-60 * 48, "DELIVERED", "Pesanan diantar (terlambat 55 menit)")]},
    {"id": "ORD-20002", "customer": "CUS-1002", "merchant": "MER-07", "courier": "CRR-02", "status": "DELIVERED",
     "placed": -150, "delivered": -60, "method": "BANK_TRANSFER", "fee": 25000,
     "items": [("Paket Nasi Box Premium", 20, 38000), ("Air Mineral 600ml", 20, 4000)],
     "evidence": {"photo": True, "distance": 20, "confirmed": True, "note": "Diterima resepsionis kantor"},
     "events": [(-150, "CREATED", "Pesanan dibuat"), (-150, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-140, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-60, "DELIVERED", "Pesanan diantar")]},
    # --- Andi (suspicious pattern) -------------------------------------------------------------------
    {"id": "ORD-30001", "customer": "CUS-1003", "merchant": "MER-08", "courier": "CRR-03", "status": "DELIVERED",
     "placed": -95, "delivered": -40, "method": "EWALLET", "fee": 9000,
     "items": [("Mie Kocok Spesial", 2, 32000), ("Es Cendol", 2, 12000)],
     "evidence": {"photo": True, "distance": 15, "confirmed": False, "note": "Diletakkan di depan pintu, foto terlampir"},
     "events": [(-95, "CREATED", "Pesanan dibuat"), (-95, "PAYMENT_CONFIRMED", "Pembayaran berhasil"),
                (-90, "MERCHANT_ACCEPTED", "Restoran menerima pesanan"), (-60, "PICKED_UP", "Pesanan diambil kurir"),
                (-40, "DELIVERED", "Pesanan diantar")]},
    {"id": "ORD-30002", "customer": "CUS-1003", "merchant": "MER-08", "courier": "CRR-03", "status": "DELIVERED",
     "placed": -60 * 24 * 12, "delivered": -60 * 24 * 12 + 40, "method": "EWALLET", "fee": 9000,
     "items": [("Mie Kocok Spesial", 1, 32000)], "prior_refund": ("NOT_RECEIVED", 41000, 12)},
    {"id": "ORD-30003", "customer": "CUS-1003", "merchant": "MER-08", "courier": "CRR-03", "status": "DELIVERED",
     "placed": -60 * 24 * 30, "delivered": -60 * 24 * 30 + 40, "method": "EWALLET", "fee": 9000,
     "items": [("Batagor Kuah", 2, 18000)], "prior_refund": ("MISSING_ITEM", 18000, 30)},
    {"id": "ORD-30004", "customer": "CUS-1003", "merchant": "MER-08", "courier": "CRR-03", "status": "DELIVERED",
     "placed": -60 * 24 * 55, "delivered": -60 * 24 * 55 + 40, "method": "EWALLET", "fee": 9000,
     "items": [("Seblak Komplit", 1, 27000)], "prior_refund": ("NOT_RECEIVED", 36000, 55)},
    # --- Maya (English, new user) --------------------------------------------------------------------
    {"id": "ORD-40001", "customer": "CUS-1004", "merchant": "MER-09", "courier": "CRR-04", "status": "DELIVERED",
     "placed": -60 * 26, "delivered": -60 * 25, "method": "EWALLET", "fee": 8000,
     "items": [("Rawon Daging", 1, 35000), ("Es Teh", 1, 5000)],
     "events": [(-60 * 26, "CREATED", "Order created"), (-60 * 25, "DELIVERED", "Order delivered")]},
    {"id": "ORD-40002", "customer": "CUS-1004", "merchant": "MER-09", "courier": None, "status": "MERCHANT_ACCEPTED",
     "placed": -4, "eta": 35, "method": "CARD", "fee": 8000,
     "items": [("Rawon Daging", 2, 35000)],
     "events": [(-4, "CREATED", "Order created"), (-4, "PAYMENT_CONFIRMED", "Payment confirmed"),
                (-2, "MERCHANT_ACCEPTED", "Restaurant accepted the order")]},
]

VOUCHERS = [
    {"code": "HEMAT50", "title": "Hemat Rp15.000 min. belanja Rp50.000", "discount_type": "FIXED",
     "discount_value": 15000, "min_spend": 50000, "days_valid": 30},
    {"code": "WELCOME25", "title": "Diskon 25% pengguna baru", "discount_type": "PERCENT", "discount_value": 25,
     "max_discount": 25000, "min_spend": 20000, "new_user_only": True, "days_valid": 60},
    {"code": "KOPI10", "title": "Potongan Rp10.000 Kopi Senja (e-wallet)", "discount_type": "FIXED",
     "discount_value": 10000, "min_spend": 30000, "merchant_ids": ["MER-03"], "payment_methods": ["EWALLET"],
     "days_valid": 14},
    {"code": "RAMADAN20", "title": "Promo Ramadan 20%", "discount_type": "PERCENT", "discount_value": 20,
     "max_discount": 20000, "min_spend": 40000, "days_valid": -7},
]

# (customer, code, cart_subtotal, merchant, payment_method, status, failure_reason, minutes_ago)
VOUCHER_ATTEMPTS = [
    ("CUS-1001", "HEMAT50", 42000, "MER-01", "EWALLET", "REJECTED", "MIN_SPEND", 35),
    ("CUS-1004", "WELCOME25", 70000, "MER-09", "CARD", "REJECTED", "NEW_USER_ONLY", 6),
    ("CUS-1002", "RAMADAN20", 64000, "MER-02", "EWALLET", "REJECTED", "EXPIRED", 60 * 30),
]

# Previous cases (Siti: three complaints, two unresolved)
PRIOR_CASES = [
    {"customer": "CUS-1002", "order": "ORD-20001", "queue": "delivery", "priority": "medium", "status": "RESOLVED",
     "issue": "Pesanan terlambat hampir 1 jam", "days_ago": 20},
    {"customer": "CUS-1002", "order": "ORD-20001", "queue": "delivery", "priority": "medium", "status": "OPEN",
     "issue": "Keterlambatan berulang, meminta kompensasi", "days_ago": 2},
    {"customer": "CUS-1002", "order": None, "queue": "complaints", "priority": "low", "status": "PENDING_CUSTOMER",
     "issue": "Keluhan kompensasi belum ditindaklanjuti", "days_ago": 1},
]

CATEGORIES = [
    ("refund", "Refund", "refund"), ("delivery", "Pengiriman", "delivery"), ("payment", "Pembayaran", "payment"),
    ("voucher", "Voucher & Promo", "voucher"), ("cancellation", "Pembatalan", "cancellation"),
    ("account", "Akun & Keamanan", "account"), ("general", "Umum", "general"),
]

# Knowledge documents. Versions are uploaded in order; each is processed, approved (if needed) and published.
KNOWLEDGE = [
    {"slug": "refund-policy", "title": "Kebijakan Refund", "doc_type": "POLICY", "category": "refund",
     "source_url": "https://help.example.com/kebijakan-refund",
     "versions": [("refund-policy-v3.0.md", "3.0", "2026-03-01"), ("refund-policy-v3.1.md", "3.1", "2026-08-01")]},
    {"slug": "delivery-policy", "title": "Kebijakan Pengiriman", "doc_type": "POLICY", "category": "delivery",
     "source_url": "https://help.example.com/kebijakan-pengiriman", "versions": [("delivery-policy.md", "2.3", "2026-06-15")]},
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
    {"slug": "sop-delivery-dispute", "title": "SOP Sengketa Pengiriman dan Refund", "doc_type": "SOP",
     "category": "delivery", "audience": "INTERNAL", "versions": [("sop-delivery-dispute.md", "1.1", "2026-06-20")]},
]

POLICY_RULES = [
    {"policy_key": "refund", "version_label": "3.0", "status": "INACTIVE", "linked": "refund-policy",
     "rules": {"claim_window_hours": {"WRONG_ITEM": 12, "MISSING_ITEM": 12, "DAMAGED_ITEM": 12, "QUALITY_ISSUE": 12,
                                      "NOT_RECEIVED": 24}}},
    {"policy_key": "refund", "version_label": "3.1", "status": "ACTIVE", "linked": "refund-policy", "rules": {}},
    {"policy_key": "cancellation", "version_label": "2.0", "status": "ACTIVE", "linked": "cancellation-policy",
     "rules": {}},
    {"policy_key": "payment", "version_label": "1.2", "status": "ACTIVE", "linked": "payment-faq", "rules": {}},
]
