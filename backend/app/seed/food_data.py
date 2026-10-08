"""Food delivery demo data (vertical FOOD): ten fictional restaurants with their menus, eight drivers and the seeded
food orders of the demo customers.

Menus follow ``app.models.catalog``: a dish has a ``section`` (display name) and a ``category`` (canonical
section slug, ``FOOD_CATEGORIES``), required choices (Level pedas, Bumbu, Ukuran…) and optional paid add-ons
(Tambahan, Topping). One dish per restaurant is ``available=False`` ("Habis"). Seeded food order lines
are built with ``dish(key, qty, options, notes)`` through ``app.domain.checkout.validate_options``, so their
variant text and unit price are exactly what a checkout would produce; delivery fees and ETAs come from the same
pricing helpers (Rp8.000 for 3 km + Rp2.500 per started km, ETA = prep time + 3 min/km).

Food order ids never collide with the marketplace ranges: ORD-11001.. Budi, ORD-21001.. Siti, ORD-31001.. Andi,
ORD-41001.. Maya (base pack, ``BASE_FOOD_ORDERS``) and ORD-51001.. for the sample pack (``SAMPLE_FOOD_ORDERS``).
Minutes are relative to loading time; the order spec keys are those of ``app.seed.data.ORDERS`` plus the food
milestones ``accepted`` (RESTAURANT_ACCEPTED), ``driver_at`` (DRIVER_ASSIGNED), ``picked`` (PICKED_UP = the
SHIPPED status) and ``out`` (OUT_FOR_DELIVERY).
"""

from __future__ import annotations

from typing import Any

from app.domain.checkout import food_delivery_fee, food_eta_minutes, validate_options

MIN, HOUR, DAY = 1, 60, 24 * 60

RESTAURANTS: list[dict[str, Any]] = [
    {"id": "MER-21", "vertical": "FOOD", "name": "Ayam Geprek Juara", "badge": "FAVORITE", "city": "Jakarta",
     "phone": "021-5551-2101", "rating": 4.8, "rating_count": 2_340, "cuisine": "Ayam, Indonesia",
     "prep_minutes": 15, "distance_km": 2.8, "open_hours": "09.00–22.00", "position": 1,
     "description": "Ayam geprek renyah dengan sambal bawang ulek dadakan. Level pedas 0 sampai 5, tambahan keju "
                    "mozarela dan telur ceplok."},
    {"id": "MER-22", "vertical": "FOOD", "name": "Nasi Padang Uni Rasa", "badge": "FAVORITE", "city": "Jakarta",
     "phone": "021-5551-2202", "rating": 4.7, "rating_count": 1_870, "cuisine": "Padang, Nasi",
     "prep_minutes": 10, "distance_km": 3.6, "open_hours": "08.00–21.00", "position": 2,
     "description": "Masakan Padang rumahan: rendang dimasak 8 jam, ayam pop dan gulai. Menerima pesanan nasi box "
                    "untuk acara kantor."},
    {"id": "MER-23", "vertical": "FOOD", "name": "Sate Pak Kumis Cikini", "badge": None, "city": "Jakarta",
     "phone": "021-5551-2303", "rating": 4.6, "rating_count": 980, "cuisine": "Sate, Indonesia",
     "prep_minutes": 20, "distance_km": 4.2, "open_hours": "10.00–23.00", "position": 3,
     "description": "Sate ayam dan kambing bakar arang dengan bumbu kacang atau kecap, tongseng dan gulai kambing."},
    {"id": "MER-24", "vertical": "FOOD", "name": "Bakso & Mie Ayam Mas Bejo", "badge": "FAVORITE",
     "city": "Jakarta", "phone": "021-5551-2404", "rating": 4.7, "rating_count": 3_120, "cuisine": "Bakso, Mie",
     "prep_minutes": 10, "distance_km": 1.4, "open_hours": "09.00–21.30", "position": 4,
     "description": "Bakso urat jumbo dan mie ayam homemade. Kuah dikemas terpisah agar tidak tumpah di jalan."},
    {"id": "MER-25", "vertical": "FOOD", "name": "Kopi Ruang Teduh", "badge": "FAVORITE", "city": "Jakarta",
     "phone": "021-5551-2505", "rating": 4.8, "rating_count": 4_510, "cuisine": "Kopi, Roti",
     "prep_minutes": 8, "distance_km": 0.9, "open_hours": "07.00–22.00", "position": 5,
     "description": "Kedai kopi lokal dengan es kopi susu gula aren andalan, roti bakar dan pastry yang dipanggang "
                    "setiap pagi."},
    {"id": "MER-26", "vertical": "FOOD", "name": "Martabak Bulan Purnama", "badge": None, "city": "Jakarta",
     "phone": "021-5551-2606", "rating": 4.6, "rating_count": 1_450, "cuisine": "Martabak, Jajanan",
     "prep_minutes": 20, "distance_km": 3.2, "open_hours": "15.00–23.30", "position": 6,
     "description": "Martabak manis tebal dan martabak telur dengan isian melimpah, dibuat saat dipesan."},
    {"id": "MER-27", "vertical": "FOOD", "name": "Seafood Bahari 99", "badge": None, "city": "Bandung",
     "phone": "022-5551-2707", "rating": 4.5, "rating_count": 860, "cuisine": "Seafood, Indonesia",
     "prep_minutes": 25, "distance_km": 5.3, "open_hours": "11.00–22.00", "position": 7,
     "description": "Cumi, udang, kerang dan ikan bakar dengan saus Padang, mentega atau rica-rica."},
    {"id": "MER-28", "vertical": "FOOD", "name": "Hijau Bowl & Salad", "badge": None, "city": "Jakarta",
     "phone": "021-5551-2808", "rating": 4.8, "rating_count": 640, "cuisine": "Sehat, Salad",
     "prep_minutes": 12, "distance_km": 2.2, "open_hours": "08.00–20.00", "position": 8,
     "description": "Salad, rice bowl dan jus segar dengan pilihan nasi merah dan dressing rendah gula."},
    {"id": "MER-29", "vertical": "FOOD", "name": "Ramen Hinode Kitchen", "badge": "FAVORITE", "city": "Surabaya",
     "phone": "031-5551-2909", "rating": 4.7, "rating_count": 1_120, "cuisine": "Jepang, Ramen",
     "prep_minutes": 15, "distance_km": 2.4, "open_hours": "11.00–22.00", "position": 9,
     "description": "Ramen kaldu ayam ala Jepang, donburi dan gyoza. Semua bahan halal."},
    {"id": "MER-30", "vertical": "FOOD", "name": "Boba Senja Bandung", "badge": None, "city": "Bandung",
     "phone": "022-5551-3010", "rating": 4.6, "rating_count": 2_050, "cuisine": "Minuman, Boba",
     "prep_minutes": 7, "distance_km": 1.9, "open_hours": "10.00–22.00", "position": 10,
     "description": "Boba gula aren dimasak setiap jam, teh susu, teh buah dan camilan."},
]

# Food delivery drivers (Courier.kind DRIVER). Phones are never shown to customers.
DRIVERS: list[dict[str, Any]] = [
    {"id": "CRR-D01", "kind": "DRIVER", "name": "Joko Susilo", "code": "DRV", "service": "Motor",
     "phone": "081377700011", "rating": 4.9, "vehicle": "Honda Beat", "plate": "B 4821 KJT", "city": "Jakarta"},
    {"id": "CRR-D02", "kind": "DRIVER", "name": "Agus Setiawan", "code": "DRV", "service": "Motor",
     "phone": "081377700022", "rating": 4.8, "vehicle": "Yamaha NMAX", "plate": "B 3310 PQR", "city": "Jakarta"},
    {"id": "CRR-D03", "kind": "DRIVER", "name": "Dedi Kurniawan", "code": "DRV", "service": "Motor",
     "phone": "081377700033", "rating": 4.9, "vehicle": "Honda Vario 125", "plate": "B 5521 TFA",
     "city": "Jakarta"},
    {"id": "CRR-D04", "kind": "DRIVER", "name": "Wawan Gunawan", "code": "DRV", "service": "Motor",
     "phone": "081377700044", "rating": 4.8, "vehicle": "Suzuki Nex II", "plate": "B 7781 KXY", "city": "Jakarta"},
    {"id": "CRR-D05", "kind": "DRIVER", "name": "Rahmat Hidayat", "code": "DRV", "service": "Motor",
     "phone": "081377700055", "rating": 4.7, "vehicle": "Honda Vario 125", "plate": "B 6634 UYT",
     "city": "Jakarta"},
    {"id": "CRR-D06", "kind": "DRIVER", "name": "Bambang Wijaya", "code": "DRV", "service": "Motor",
     "phone": "081377700066", "rating": 4.8, "vehicle": "Honda Beat", "plate": "D 6612 TKL", "city": "Bandung"},
    {"id": "CRR-D07", "kind": "DRIVER", "name": "Eko Prasetyo", "code": "DRV", "service": "Motor",
     "phone": "081377700077", "rating": 4.9, "vehicle": "Yamaha Mio", "plate": "D 2290 QWE", "city": "Bandung"},
    {"id": "CRR-D08", "kind": "DRIVER", "name": "Yusuf Hidayat", "code": "DRV", "service": "Motor",
     "phone": "081377700088", "rating": 4.8, "vehicle": "Honda Scoopy", "plate": "L 3345 MN", "city": "Surabaya"},
]


def _opt(name: str, *values: Any, required: bool = False, multi: bool = False, max_: int | None = None,
         ) -> dict[str, Any]:
    group: dict[str, Any] = {"name": name, "values": list(values), "required": required}
    if multi:
        group["multi"] = True
    if max_ is not None:
        group["max"] = max_
    return group


def _add(label: str, price: int) -> dict[str, Any]:
    return {"label": label, "price": price}


SPICY = _opt("Level pedas", "Level 0", "Level 1", "Level 3", "Level 5", required=True)
ICE = _opt("Es", "Normal", "Sedikit es", "Tanpa es")
SUGAR = _opt("Gula", "Normal", "Less sugar")
DRINK_SIZE = _opt("Ukuran", "Regular", _add("Large", 6_000), required=True)

# Canonical section slug per menu section name (Product.category of a dish).
_SECTION_SLUGS = {
    "Rekomendasi": "rekomendasi", "Ayam Geprek": "ayam", "Paket Hemat": "paket", "Nasi & Lauk": "nasi",
    "Camilan": "camilan", "Minuman": "minuman", "Lauk Pauk": "lauk", "Nasi": "nasi",
    "Nasi Box & Katering": "paket", "Sate": "sate", "Gulai & Tongseng": "gulai", "Nasi & Lontong": "nasi",
    "Bakso": "bakso", "Mie Ayam": "mie", "Kopi": "kopi", "Non-Kopi": "minuman", "Roti & Pastry": "roti",
    "Martabak Manis": "martabak", "Martabak Telur": "martabak", "Seafood": "seafood", "Nasi & Sayur": "nasi",
    "Salad": "salad", "Rice Bowl": "bowl", "Jus & Smoothie": "minuman", "Ramen": "ramen",
    "Rice & Donburi": "donburi", "Side Dish": "camilan", "Boba Milk Tea": "boba", "Fresh Tea": "minuman",
}


def _d(pid: str, key: str, merchant: str, name: str, price: int, section: str, *,
       options: list[dict[str, Any]] | None = None, original: int | None = None, available: bool = True,
       rating: float = 4.8, reviews: int = 120, sold: int = 800, tags: tuple[str, ...] = (),
       description: str = "") -> dict[str, Any]:
    return {"id": pid, "key": key, "merchant": merchant, "vertical": "FOOD", "name": name, "price": price,
            "original_price": original, "category": _SECTION_SLUGS[section], "section": section, "sku": None,
            "options": options or [], "stock": None, "available": available, "rating": rating,
            "rating_count": reviews, "sold_count": sold, "tags": list(tags), "description": description}


FOOD_PRODUCTS: list[dict[str, Any]] = [
    # --- MER-21 Ayam Geprek Juara -----------------------------------------------------------------------
    _d("PRD-22101", "geprek_ori", "MER-21", "Ayam Geprek Original", 22_000, "Rekomendasi",
       options=[SPICY, _opt("Tambahan", _add("Telur ceplok", 4_000), _add("Keju mozarela", 6_000),
                            _add("Sambal bawang ekstra", 2_000), multi=True, max_=3)],
       rating=4.8, reviews=1_250, sold=8_900, tags=("terlaris",),
       description="Dada ayam goreng tepung yang digeprek bersama sambal bawang. Pilih level pedasnya."),
    _d("PRD-22102", "geprek_keju", "MER-21", "Ayam Geprek Keju", 27_000, "Ayam Geprek",
       options=[SPICY, _opt("Tambahan", _add("Telur ceplok", 4_000), _add("Nasi tambahan", 5_000), multi=True)],
       reviews=640, sold=3_870, description="Ayam geprek dengan lelehan keju mozarela."),
    _d("PRD-22103", "geprek_matah", "MER-21", "Ayam Geprek Sambal Matah", 25_000, "Ayam Geprek",
       options=[SPICY], reviews=410, sold=2_210, description="Ayam geprek dengan sambal matah bawang merah dan serai."),
    _d("PRD-22104", "paket_geprek", "MER-21", "Paket Geprek Hemat", 30_000, "Paket Hemat", options=[SPICY],
       original=35_000, reviews=880, sold=5_430, tags=("promo",),
       description="Ayam geprek original, nasi putih dan es teh manis."),
    _d("PRD-22105", "nasi_21", "MER-21", "Nasi Putih", 5_000, "Nasi & Lauk", reviews=300, sold=9_100),
    _d("PRD-22106", "tahu_tempe", "MER-21", "Tahu Tempe Goreng", 8_000, "Camilan", reviews=210, sold=1_930),
    _d("PRD-22107", "kulit_crispy", "MER-21", "Kulit Ayam Crispy", 12_000, "Camilan", available=False,
       reviews=330, sold=2_640, description="Sedang habis, tersedia lagi besok."),
    _d("PRD-22108", "es_teh_21", "MER-21", "Es Teh Manis", 6_000, "Minuman", options=[ICE], reviews=520,
       sold=7_880),
    _d("PRD-22109", "es_jeruk_21", "MER-21", "Es Jeruk", 9_000, "Minuman", reviews=240, sold=2_010),
    _d("PRD-22110", "air_21", "MER-21", "Air Mineral 600ml", 5_000, "Minuman", reviews=90, sold=1_200),
    # --- MER-22 Nasi Padang Uni Rasa --------------------------------------------------------------------
    _d("PRD-22201", "nasi_rendang", "MER-22", "Nasi Rendang", 32_000, "Rekomendasi",
       options=[_opt("Kuah", "Kuah campur", "Kuah gulai", "Tanpa kuah"),
                _opt("Tambahan", _add("Perkedel", 6_000), _add("Telur balado", 7_000), multi=True)],
       rating=4.8, reviews=1_020, sold=6_110, tags=("terlaris",),
       description="Nasi putih, rendang sapi, sayur nangka, daun singkong dan sambal hijau."),
    _d("PRD-22202", "ayam_pop", "MER-22", "Ayam Pop", 24_000, "Lauk Pauk", reviews=530, sold=3_040,
       description="Ayam kampung rebus bumbu khas Padang dengan sambal merah."),
    _d("PRD-22203", "ayam_bakar_22", "MER-22", "Ayam Bakar Padang", 24_000, "Lauk Pauk", reviews=310, sold=1_980),
    _d("PRD-22204", "dendeng", "MER-22", "Dendeng Balado", 34_000, "Lauk Pauk", reviews=280, sold=1_420),
    _d("PRD-22205", "gulai_tunjang", "MER-22", "Gulai Tunjang", 30_000, "Lauk Pauk", reviews=170, sold=860),
    _d("PRD-22206", "perkedel", "MER-22", "Perkedel Kentang", 6_000, "Lauk Pauk", reviews=240, sold=2_330),
    _d("PRD-22207", "nasi_22", "MER-22", "Nasi Putih", 6_000, "Nasi", reviews=180, sold=4_870),
    _d("PRD-22208", "nasibox_rendang", "MER-22", "Paket Nasi Box Rendang", 45_000, "Nasi Box & Katering",
       options=[_opt("Sambal", "Sambal hijau", "Sambal merah", required=True)], reviews=150, sold=2_900,
       description="Nasi, rendang, sayur nangka, sambal dan kerupuk dalam kotak. Untuk acara kantor, pesan minimal "
                   "10 kotak."),
    _d("PRD-22209", "nasibox_ayam", "MER-22", "Paket Nasi Box Ayam Pop", 40_000, "Nasi Box & Katering",
       reviews=96, sold=1_640),
    _d("PRD-22210", "es_jeruk_22", "MER-22", "Es Jeruk", 10_000, "Minuman", reviews=150, sold=2_210),
    _d("PRD-22211", "teh_tawar", "MER-22", "Es Teh Tawar", 5_000, "Minuman", reviews=80, sold=1_430),
    _d("PRD-22212", "air_22", "MER-22", "Air Mineral 600ml", 5_000, "Minuman", reviews=60, sold=2_980),
    _d("PRD-22213", "gulai_otak", "MER-22", "Gulai Otak Sapi", 28_000, "Lauk Pauk", available=False,
       reviews=120, sold=640),
    # --- MER-23 Sate Pak Kumis Cikini -------------------------------------------------------------------
    _d("PRD-22301", "sate_ayam10", "MER-23", "Sate Ayam 10 Tusuk", 30_000, "Rekomendasi",
       options=[_opt("Bumbu", "Bumbu kacang", "Bumbu kecap", required=True),
                _opt("Tambahan", _add("Lontong", 5_000), _add("Nasi putih", 5_000), multi=True)],
       rating=4.7, reviews=610, sold=4_020, tags=("terlaris",)),
    _d("PRD-22302", "sate_ayam20", "MER-23", "Sate Ayam 20 Tusuk", 55_000, "Sate",
       options=[_opt("Bumbu", "Bumbu kacang", "Bumbu kecap", required=True),
                _opt("Tambahan", _add("Lontong", 5_000), _add("Nasi putih", 5_000), multi=True)],
       reviews=340, sold=1_870),
    _d("PRD-22303", "sate_kambing", "MER-23", "Sate Kambing 10 Tusuk", 48_000, "Sate",
       options=[_opt("Bumbu", "Bumbu kecap", "Bumbu kacang", required=True)], reviews=290, sold=1_430),
    _d("PRD-22304", "sate_taichan", "MER-23", "Sate Taichan 10 Tusuk", 28_000, "Sate",
       options=[_opt("Level pedas", "Level 1", "Level 2", "Level 3", required=True)], reviews=260, sold=1_640),
    _d("PRD-22305", "sate_kulit", "MER-23", "Sate Kulit 10 Tusuk", 20_000, "Sate", reviews=130, sold=780),
    _d("PRD-22306", "tongseng", "MER-23", "Tongseng Kambing", 38_000, "Gulai & Tongseng", reviews=170, sold=920),
    _d("PRD-22307", "gulai_kambing", "MER-23", "Gulai Kambing", 35_000, "Gulai & Tongseng", reviews=150, sold=860),
    _d("PRD-22308", "lontong_23", "MER-23", "Lontong", 5_000, "Nasi & Lontong", reviews=110, sold=2_010),
    _d("PRD-22309", "nasi_23", "MER-23", "Nasi Putih", 5_000, "Nasi & Lontong", reviews=90, sold=1_660),
    _d("PRD-22310", "es_teh_23", "MER-23", "Es Teh Manis", 6_000, "Minuman", options=[ICE], reviews=140,
       sold=2_440),
    _d("PRD-22311", "es_kelapa", "MER-23", "Es Kelapa Muda", 15_000, "Minuman", available=False, reviews=70,
       sold=540),
    # --- MER-24 Bakso & Mie Ayam Mas Bejo ---------------------------------------------------------------
    _d("PRD-22401", "bakso_urat", "MER-24", "Bakso Urat Jumbo", 35_000, "Rekomendasi",
       options=[_opt("Isi", "Komplit", "Bakso saja", required=True),
                _opt("Tambahan", _add("Mie kuning", 3_000), _add("Bihun", 3_000), _add("Tetelan", 8_000),
                     multi=True)],
       rating=4.8, reviews=1_480, sold=9_320, tags=("terlaris",),
       description="Bakso urat sebesar kepalan tangan dengan kuah kaldu sapi, sawi dan bawang goreng."),
    _d("PRD-22402", "bakso_halus", "MER-24", "Bakso Halus Kuah", 25_000, "Bakso", reviews=620, sold=4_210),
    _d("PRD-22403", "bakso_beranak", "MER-24", "Bakso Beranak", 38_000, "Bakso", reviews=330, sold=1_760),
    _d("PRD-22404", "mie_bakso", "MER-24", "Mie Ayam Bakso", 28_000, "Mie Ayam",
       options=[_opt("Tambahan", _add("Pangsit goreng", 4_000), _add("Ceker", 5_000), multi=True)],
       reviews=890, sold=6_040),
    _d("PRD-22405", "mie_pangsit", "MER-24", "Mie Ayam Pangsit", 26_000, "Mie Ayam", reviews=540, sold=3_380),
    _d("PRD-22406", "mie_jamur", "MER-24", "Mie Ayam Jamur", 25_000, "Mie Ayam", reviews=310, sold=1_990),
    _d("PRD-22407", "pangsit_goreng", "MER-24", "Pangsit Goreng isi 5", 12_000, "Camilan", reviews=200, sold=2_120),
    _d("PRD-22408", "es_teh_24", "MER-24", "Es Teh Manis", 6_000, "Minuman", options=[ICE], reviews=260,
       sold=5_030),
    _d("PRD-22409", "es_jeruk_24", "MER-24", "Es Jeruk", 8_000, "Minuman", reviews=150, sold=1_870),
    _d("PRD-22410", "es_campur", "MER-24", "Es Campur", 15_000, "Minuman", available=False, reviews=90, sold=760),
    # --- MER-25 Kopi Ruang Teduh ------------------------------------------------------------------------
    _d("PRD-22501", "kopsus_aren", "MER-25", "Es Kopi Susu Gula Aren", 24_000, "Rekomendasi",
       options=[DRINK_SIZE, SUGAR, _opt("Es", "Normal", "Less ice")], rating=4.9, reviews=2_870, sold=18_400,
       tags=("terlaris",), description="Espresso, susu segar dan gula aren cair. Andalan sejak 2019."),
    _d("PRD-22502", "kopsus_pandan", "MER-25", "Kopi Susu Pandan", 26_000, "Kopi", options=[DRINK_SIZE, SUGAR],
       reviews=640, sold=3_220),
    _d("PRD-22503", "americano", "MER-25", "Americano", 20_000, "Kopi",
       options=[_opt("Suhu", "Panas", "Dingin", required=True)], reviews=420, sold=2_870),
    _d("PRD-22504", "latte", "MER-25", "Cafe Latte", 27_000, "Kopi",
       options=[_opt("Suhu", "Panas", "Dingin", required=True)], reviews=530, sold=3_410),
    _d("PRD-22505", "matcha", "MER-25", "Matcha Latte", 28_000, "Non-Kopi", options=[SUGAR], reviews=380,
       sold=2_150),
    _d("PRD-22506", "cokelat", "MER-25", "Cokelat Dingin", 25_000, "Non-Kopi", reviews=290, sold=1_760),
    _d("PRD-22507", "croissant", "MER-25", "Croissant Cokelat", 22_000, "Roti & Pastry", reviews=510, sold=3_020),
    _d("PRD-22508", "roti_bakar", "MER-25", "Roti Bakar Cokelat Keju", 25_000, "Roti & Pastry", reviews=460,
       sold=2_840),
    _d("PRD-22509", "banana_bread", "MER-25", "Banana Bread", 20_000, "Roti & Pastry", available=False,
       reviews=180, sold=1_110),
    _d("PRD-22510", "cinnamon", "MER-25", "Cinnamon Roll", 23_000, "Roti & Pastry", reviews=230, sold=1_420),
    # --- MER-26 Martabak Bulan Purnama ------------------------------------------------------------------
    _d("PRD-22601", "mtb_keju_coklat", "MER-26", "Martabak Manis Keju Cokelat", 58_000, "Martabak Manis",
       options=[_opt("Ukuran", "Biasa", _add("Jumbo", 20_000), required=True),
                _opt("Tambahan", _add("Wijen", 3_000), _add("Kacang", 4_000), _add("Susu kental manis ekstra", 4_000),
                     multi=True)],
       rating=4.7, reviews=760, sold=4_380, tags=("terlaris",)),
    _d("PRD-22602", "mtb_pandan", "MER-26", "Martabak Manis Pandan Keju", 62_000, "Martabak Manis",
       options=[_opt("Ukuran", "Biasa", _add("Jumbo", 20_000), required=True)], reviews=310, sold=1_520),
    _d("PRD-22603", "mtb_redvelvet", "MER-26", "Martabak Red Velvet Oreo", 68_000, "Martabak Manis",
       options=[_opt("Ukuran", "Biasa", _add("Jumbo", 20_000), required=True)], reviews=240, sold=1_130,
       tags=("baru",)),
    _d("PRD-22604", "mtb_telur", "MER-26", "Martabak Telur Spesial 3 Telur", 45_000, "Martabak Telur",
       options=[_opt("Tambahan", _add("Daging sapi ekstra", 10_000), multi=True)], reviews=420, sold=2_360),
    _d("PRD-22605", "mtb_bebek", "MER-26", "Martabak Telur Bebek 4 Telur", 55_000, "Martabak Telur", reviews=210,
       sold=980),
    _d("PRD-22606", "mtb_mini", "MER-26", "Martabak Mini Cokelat isi 4", 25_000, "Martabak Manis", reviews=190,
       sold=1_270),
    _d("PRD-22607", "terang_bulan", "MER-26", "Terang Bulan Tipis Kering", 40_000, "Martabak Manis",
       available=False, reviews=150, sold=870),
    _d("PRD-22608", "es_teh_26", "MER-26", "Es Teh Manis", 6_000, "Minuman", options=[ICE], reviews=80, sold=990),
    _d("PRD-22609", "teh_melati", "MER-26", "Teh Melati Dingin", 8_000, "Minuman", reviews=110, sold=1_340),
    # --- MER-27 Seafood Bahari 99 (Bandung) -------------------------------------------------------------
    _d("PRD-22701", "cumi_padang", "MER-27", "Cumi Saus Padang", 45_000, "Rekomendasi",
       options=[_opt("Level pedas", "Tidak pedas", "Sedang", "Pedas", required=True),
                _opt("Tambahan", _add("Kerupuk udang", 4_000), _add("Saus ekstra", 3_000), multi=True)],
       rating=4.6, reviews=320, sold=1_740, tags=("terlaris",)),
    _d("PRD-22702", "udang_mentega", "MER-27", "Udang Goreng Mentega", 52_000, "Seafood", reviews=260, sold=1_390),
    _d("PRD-22703", "kerang_hijau", "MER-27", "Kerang Hijau Rebus", 35_000, "Seafood", reviews=150, sold=770),
    _d("PRD-22704", "gurame_bakar", "MER-27", "Ikan Gurame Bakar", 85_000, "Seafood",
       options=[_opt("Bumbu", "Kecap", "Rica-rica", required=True)], reviews=190, sold=820),
    _d("PRD-22705", "kepiting_padang", "MER-27", "Kepiting Saus Padang", 120_000, "Seafood", available=False,
       reviews=80, sold=310),
    _d("PRD-22706", "cah_kangkung", "MER-27", "Cah Kangkung", 18_000, "Nasi & Sayur", reviews=140, sold=1_120),
    _d("PRD-22707", "nasi_27", "MER-27", "Nasi Putih", 6_000, "Nasi & Sayur", reviews=90, sold=2_400),
    _d("PRD-22708", "es_jeruk_nipis", "MER-27", "Es Jeruk Nipis", 10_000, "Minuman", reviews=70, sold=880),
    _d("PRD-22709", "es_teh_27", "MER-27", "Es Teh Manis", 6_000, "Minuman", options=[ICE], reviews=60, sold=1_010),
    # --- MER-28 Hijau Bowl & Salad ----------------------------------------------------------------------
    _d("PRD-22801", "caesar", "MER-28", "Chicken Caesar Salad", 45_000, "Rekomendasi",
       options=[_opt("Dressing", "Caesar", "Wijen sangrai", "Tanpa dressing", required=True),
                _opt("Tambahan", _add("Telur rebus", 5_000), _add("Alpukat", 8_000), multi=True)],
       rating=4.8, reviews=310, sold=1_820, tags=("terlaris",)),
    _d("PRD-22802", "salad_buah", "MER-28", "Salad Buah Yoghurt", 32_000, "Salad", reviews=180, sold=1_040),
    _d("PRD-22803", "garden_tahu", "MER-28", "Garden Salad Tahu", 35_000, "Salad",
       options=[_opt("Dressing", "Caesar", "Wijen sangrai", "Tanpa dressing", required=True)], reviews=120,
       sold=640),
    _d("PRD-22804", "teriyaki_bowl", "MER-28", "Teriyaki Chicken Rice Bowl", 42_000, "Rice Bowl",
       options=[_opt("Nasi", "Nasi merah", "Nasi putih", required=True)], reviews=260, sold=1_570),
    _d("PRD-22805", "salmon_poke", "MER-28", "Salmon Poke Bowl", 68_000, "Rice Bowl", reviews=140, sold=690,
       tags=("baru",)),
    _d("PRD-22806", "tofu_quinoa", "MER-28", "Tofu Quinoa Bowl", 45_000, "Rice Bowl", available=False,
       reviews=60, sold=280),
    _d("PRD-22807", "jus_alpukat", "MER-28", "Jus Alpukat", 22_000, "Jus & Smoothie",
       options=[_opt("Gula", "Normal", "Tanpa gula")], reviews=200, sold=1_310),
    _d("PRD-22808", "green_smoothie", "MER-28", "Green Smoothie", 28_000, "Jus & Smoothie", reviews=110, sold=560),
    _d("PRD-22809", "infused_water", "MER-28", "Infused Water Lemon", 12_000, "Jus & Smoothie", reviews=70,
       sold=430),
    # --- MER-29 Ramen Hinode Kitchen (Surabaya) ---------------------------------------------------------
    _d("PRD-22901", "shoyu", "MER-29", "Shoyu Ramen", 48_000, "Rekomendasi",
       options=[_opt("Kuah pedas", "Original", "Pedas level 1", "Pedas level 2", required=True),
                _opt("Tambahan", _add("Ajitama (telur)", 8_000), _add("Chashu ayam ekstra", 15_000),
                     _add("Nori", 3_000), multi=True)],
       rating=4.8, reviews=520, sold=3_110, tags=("terlaris",),
       description="Ramen kuah kecap asin dengan kaldu ayam, chashu ayam, menma dan daun bawang."),
    _d("PRD-22902", "miso", "MER-29", "Miso Ramen", 50_000, "Ramen", reviews=290, sold=1_640),
    _d("PRD-22903", "paitan", "MER-29", "Chicken Paitan Ramen", 52_000, "Ramen", reviews=240, sold=1_270),
    _d("PRD-22904", "tantanmen", "MER-29", "Spicy Tantanmen", 55_000, "Ramen", reviews=200, sold=1_090),
    _d("PRD-22905", "katsu_don", "MER-29", "Chicken Katsu Don", 42_000, "Rice & Donburi", reviews=330, sold=2_020),
    _d("PRD-22906", "gyudon", "MER-29", "Gyudon", 45_000, "Rice & Donburi", reviews=210, sold=1_180),
    _d("PRD-22907", "gyoza", "MER-29", "Gyoza isi 5", 28_000, "Side Dish", reviews=280, sold=1_870),
    _d("PRD-22908", "karaage", "MER-29", "Chicken Karaage", 30_000, "Side Dish", reviews=190, sold=1_240),
    _d("PRD-22909", "takoyaki", "MER-29", "Takoyaki isi 6", 25_000, "Side Dish", available=False, reviews=110,
       sold=620),
    _d("PRD-22910", "ocha_dingin", "MER-29", "Ocha Dingin", 8_000, "Minuman", reviews=150, sold=2_460),
    _d("PRD-22911", "ocha_panas", "MER-29", "Ocha Panas", 7_000, "Minuman", reviews=60, sold=780),
    # --- MER-30 Boba Senja Bandung ----------------------------------------------------------------------
    _d("PRD-23001", "brown_sugar", "MER-30", "Brown Sugar Boba Milk", 25_000, "Rekomendasi",
       options=[_opt("Ukuran", "Regular", _add("Large", 5_000), required=True),
                _opt("Gula", "100%", "50%", "0%", required=True),
                _opt("Topping", _add("Pudding", 4_000), _add("Cheese foam", 6_000), _add("Extra boba", 4_000),
                     multi=True, max_=2)],
       rating=4.7, reviews=1_120, sold=7_940, tags=("terlaris",)),
    _d("PRD-23002", "taro", "MER-30", "Taro Milk Tea", 23_000, "Boba Milk Tea",
       options=[_opt("Ukuran", "Regular", _add("Large", 5_000), required=True)], reviews=430, sold=2_610),
    _d("PRD-23003", "thai_tea", "MER-30", "Thai Tea Boba", 22_000, "Boba Milk Tea",
       options=[_opt("Ukuran", "Regular", _add("Large", 5_000), required=True)], reviews=510, sold=3_220),
    _d("PRD-23004", "matcha_boba", "MER-30", "Matcha Boba Latte", 26_000, "Boba Milk Tea", reviews=260, sold=1_330),
    _d("PRD-23005", "lychee_tea", "MER-30", "Lychee Tea", 18_000, "Fresh Tea", reviews=190, sold=1_250),
    _d("PRD-23006", "lemon_tea", "MER-30", "Lemon Tea", 16_000, "Fresh Tea", reviews=150, sold=1_080),
    _d("PRD-23007", "mango_yogurt", "MER-30", "Mango Yogurt Drink", 20_000, "Fresh Tea", available=False,
       reviews=90, sold=640),
    _d("PRD-23008", "french_fries", "MER-30", "French Fries", 18_000, "Camilan", reviews=170, sold=1_460),
    _d("PRD-23009", "chicken_pop", "MER-30", "Chicken Pop", 20_000, "Camilan", reviews=140, sold=1_120),
]

_DISHES = {p["key"]: p for p in FOOD_PRODUCTS}
_RESTAURANTS = {r["id"]: r for r in RESTAURANTS}
_DRIVERS = {d["id"]: d for d in DRIVERS}


def dish(key: str, qty: int = 1, options: dict[str, Any] | None = None, notes: str | None = None) -> dict[str, Any]:
    """A food order line priced like a checkout: {key, store, name, qty, price (incl. add-ons), variant, category,
    sku, product, notes}."""
    p = _DISHES[key]
    chosen = validate_options(p["options"], options, product_id=p["id"])
    return {"key": key, "store": p["merchant"], "name": p["name"], "qty": qty, "price": p["price"] + chosen.addon_price,
            "variant": chosen.variant, "category": p["category"], "sku": None, "product": p["id"], "notes": notes}


def driver_description(driver_id: str) -> str:
    """DRIVER_ASSIGNED text: "Driver Joko Susilo (Honda Beat · B 4821 KJT) menuju restoran"."""
    d = _DRIVERS[driver_id]
    return f"Driver {d['name']} ({d['vehicle']} · {d['plate']}) menuju restoran"


def _food(order_id: str, customer: str, merchant: str, status: str, method: str, items: list[dict[str, Any]],
          purpose: str, **spec: Any) -> dict[str, Any]:
    """A food order spec with the restaurant's delivery fee and ETA (prep time + 3 min/km after placing) and an
    online payment 6 seconds after placing (EWALLET / CARD)."""
    r = _RESTAURANTS[merchant]
    out: dict[str, Any] = {"id": order_id, "customer": customer, "merchant": merchant, "vertical": "FOOD",
                           "status": status, "method": method, "purpose": purpose, "items": items,
                           "fee": food_delivery_fee(r["distance_km"])}
    out.update(spec)
    if method in ("EWALLET", "CARD") and "paid" not in out:
        out["paid"] = out["placed"] + 0.1
    out.setdefault("eta", out["placed"] + food_eta_minutes(r["prep_minutes"], r["distance_km"]))
    return out


def _received(name: str, relation: str = "penerima", note: str = "Diterima langsung oleh pemesan",
              distance: int = 6) -> dict[str, Any]:
    return {"photo": True, "distance": distance, "confirmed": True, "recipient": name, "relation": relation,
            "note": note}


# ------------------------------------------------------------------------------------------------
# Base pack food orders (Budi, Siti, Andi, Maya)
# ------------------------------------------------------------------------------------------------
BASE_FOOD_ORDERS: list[dict[str, Any]] = [
    # --- Budi: showcase for food too ----------------------------------------------------------------
    _food("ORD-11001", "CUS-1001", "MER-21", "SHIPPED", "EWALLET",
          [dish("geprek_ori", 2, {"Level pedas": "Level 3", "Tambahan": ["Telur ceplok"]}, "Sambal dipisah ya"),
           dish("es_teh_21", 2)],
          "Driver on the way: Joko Susilo (Honda Beat · B 4821 KJT), arrives in about 10 minutes",
          courier="CRR-D01", placed=-14, accepted=-13, driver_at=-11, picked=-3, out=-2.9),
    _food("ORD-11002", "CUS-1001", "MER-22", "DELIVERED", "EWALLET",
          [dish("nasi_rendang", 1, {"Kuah": "Kuah campur"}), dish("ayam_pop"), dish("es_jeruk_22")],
          "Wrong menu item: fried chicken instead of Ayam Pop (Rp24.000): instant refund, no photo needed",
          courier="CRR-D02", placed=-62, accepted=-60, driver_at=-57, picked=-48, out=-47.9, delivered=-35,
          evidence=_received("Budi", distance=7)),
    _food("ORD-11003", "CUS-1001", "MER-24", "DELIVERED", "EWALLET",
          [dish("bakso_urat", 1, {"Isi": "Komplit"}), dish("mie_bakso"), dish("es_teh_24")],
          "Spilled soup: Bakso Urat Jumbo Rp35.000 > Rp30.000 needs a photo, then an instant refund",
          courier="CRR-D03", placed=-80, accepted=-79, driver_at=-76, picked=-64, out=-63.9, delivered=-45,
          evidence=_received("Budi", distance=4)),
    _food("ORD-11004", "CUS-1001", "MER-25", "DELIVERED", "EWALLET",
          [dish("kopsus_aren", 1, {"Ukuran": "Regular"}), dish("roti_bakar")],
          "Marked delivered but not received (no photo, nobody confirmed): instant refund of the Rp59.000 total",
          courier="CRR-D04", placed=-85, accepted=-84, driver_at=-82, picked=-70, out=-69.9, delivered=-55,
          delivered_note="Pesanan ditandai tiba oleh driver",
          evidence={"photo": False, "distance": None, "confirmed": False, "recipient": None,
                    "note": "Ditandai tiba oleh driver, tanpa foto bukti pengantaran"}),
    _food("ORD-11005", "CUS-1001", "MER-26", "PAID", "EWALLET",
          [dish("mtb_keju_coklat", 1, {"Ukuran": "Biasa", "Tambahan": ["Kacang"]}), dish("teh_melati")],
          "Waiting for the restaurant to accept: free cancellation, Rp82.500 back to the e-wallet",
          placed=-2),
    _food("ORD-11006", "CUS-1001", "MER-23", "PROCESSING", "CARD",
          [dish("sate_ayam20", 1, {"Bumbu": "Bumbu kacang", "Tambahan": ["Lontong"]}), dish("es_teh_23", 2)],
          "Restaurant cooking for 15 minutes (beyond the 5-minute grace): cancellation refused, human offered",
          courier="CRR-D03", placed=-17, accepted=-15, driver_at=-12),
    _food("ORD-11007", "CUS-1001", "MER-28", "COMPLETED", "EWALLET",
          [dish("caesar", 1, {"Dressing": "Caesar", "Tambahan": ["Alpukat"]}), dish("jus_alpukat", 1,
                                                                                     {"Gula": "Normal"})],
          "Ordinary completed meal (completed automatically 24 hours after delivery)",
          courier="CRR-D01", placed=-3 * DAY - 2 * HOUR, accepted=-3 * DAY - 2 * HOUR + 1,
          driver_at=-3 * DAY - 2 * HOUR + 3, picked=-3 * DAY - 2 * HOUR + 13, out=-3 * DAY - 2 * HOUR + 13.1,
          delivered=-3 * DAY - 2 * HOUR + 30, completed=-2 * DAY - 2 * HOUR + 30, completed_by="auto",
          evidence=_received("Budi")),
    _food("ORD-11008", "CUS-1001", "MER-26", "CANCELLED", "EWALLET",
          [dish("mtb_telur"), dish("es_teh_26")],
          "Rejected by the restaurant (ingredients ran out) 6 days ago, refunded in full",
          placed=-6 * DAY, cancelled=-6 * DAY + 8, cancel_reason="Restoran kehabisan bahan",
          cancel_event="Pesanan dibatalkan oleh restoran: bahan habis", cancelled_by="seller",
          refunds=[{"reason": "CANCELLATION", "status": "COMPLETED", "at": -6 * DAY + 9, "by": "system",
                    "key": "cancel:ORD-11008", "detail": "Restoran kehabisan bahan"}]),
    # --- Siti: office catering (high value) -----------------------------------------------------------
    _food("ORD-21001", "CUS-1002", "MER-22", "DELIVERED", "CARD",
          [dish("nasibox_rendang", 20, {"Sambal": "Sambal hijau"}), dish("air_22", 20)],
          "Office catering Rp1.012.500: any claim goes to a human (high value, Rp500.000 or more)",
          courier="CRR-D02", placed=-95, accepted=-93, driver_at=-90, picked=-78, out=-77.9, delivered=-70,
          evidence=_received("Lia", relation="resepsionis", note="Diterima resepsionis kantor", distance=20)),
    _food("ORD-21002", "CUS-1002", "MER-25", "COMPLETED", "EWALLET",
          [dish("latte", 2, {"Suhu": "Dingin"}), dish("croissant", 2)],
          "Completed coffee order paid with voucher MAKANHEMAT (Rp15.000 off)",
          voucher="MAKANHEMAT", discount=15_000, courier="CRR-D02",
          placed=-8 * DAY - 3 * HOUR, accepted=-8 * DAY - 3 * HOUR + 1, driver_at=-8 * DAY - 3 * HOUR + 2,
          picked=-8 * DAY - 3 * HOUR + 10, out=-8 * DAY - 3 * HOUR + 10.1, delivered=-8 * DAY - 3 * HOUR + 18,
          completed=-8 * DAY - 2 * HOUR, completed_by="buyer",
          evidence=_received("Lia", relation="resepsionis", note="Diterima resepsionis kantor", distance=15)),
    # --- Andi: repeated "not received" food claims ----------------------------------------------------
    _food("ORD-31001", "CUS-1003", "MER-27", "DELIVERED", "EWALLET",
          [dish("cumi_padang", 1, {"Level pedas": "Sedang"}), dish("nasi_27")],
          "New 'not received' claim despite a delivery photo 10 m away and two earlier food claims: fraud review",
          courier="CRR-D06", placed=-100, accepted=-99, driver_at=-96, picked=-70, out=-69.9, delivered=-40,
          delivered_note="Pesanan ditandai tiba — diletakkan di depan pintu (foto terlampir)",
          evidence={"photo": True, "distance": 10, "confirmed": False, "recipient": None,
                    "note": "Diletakkan di depan pintu, foto terlampir"}),
    _food("ORD-31002", "CUS-1003", "MER-27", "COMPLETED", "EWALLET", [dish("udang_mentega")],
          "Earlier food 'not received' refund (9 days ago)",
          courier="CRR-D06", placed=-9 * DAY - 2 * HOUR, accepted=-9 * DAY - 2 * HOUR + 1,
          driver_at=-9 * DAY - 2 * HOUR + 4, picked=-9 * DAY - 2 * HOUR + 30, out=-9 * DAY - 2 * HOUR + 30.1,
          delivered=-9 * DAY - 80, completed=-8 * DAY - 80, completed_by="auto",
          delivered_note="Pesanan ditandai tiba — diletakkan di depan pagar (foto terlampir)",
          evidence={"photo": True, "distance": 14, "confirmed": False, "recipient": None,
                    "note": "Diletakkan di depan pagar, foto terlampir"},
          refunds=[{"reason": "NOT_RECEIVED", "status": "COMPLETED", "at": -9 * DAY - 50, "by": "ai",
                    "key": "seed:ORD-31002:not-received", "detail": "Pelanggan menyatakan pesanan tidak diterima"}]),
    _food("ORD-31003", "CUS-1003", "MER-30", "COMPLETED", "EWALLET", [dish("thai_tea", 2, {"Ukuran": "Regular"})],
          "Earlier food 'not received' refund (24 days ago)",
          courier="CRR-D07", placed=-24 * DAY - 90, accepted=-24 * DAY - 89, driver_at=-24 * DAY - 87,
          picked=-24 * DAY - 78, out=-24 * DAY - 77.9, delivered=-24 * DAY - 66, completed=-23 * DAY - 66,
          completed_by="auto", delivered_note="Pesanan ditandai tiba — diletakkan di depan pintu (foto terlampir)",
          evidence={"photo": True, "distance": 18, "confirmed": False, "recipient": None,
                    "note": "Diletakkan di depan pintu, foto terlampir"},
          refunds=[{"reason": "NOT_RECEIVED", "status": "COMPLETED", "at": -24 * DAY - 40, "by": "ai",
                    "key": "seed:ORD-31003:not-received", "detail": "Pelanggan menyatakan pesanan tidak diterima"}]),
    # --- Maya (English): a drink missing --------------------------------------------------------------
    _food("ORD-41001", "CUS-1004", "MER-29", "DELIVERED", "EWALLET",
          [dish("shoyu", 1, {"Kuah pedas": "Original"}), dish("gyoza"), dish("ocha_dingin")],
          "English: the Ocha Dingin (Rp8.000) was missing: instant refund",
          courier="CRR-D08", placed=-70, accepted=-69, driver_at=-66, picked=-50, out=-49.9, delivered=-30,
          evidence=_received("Maya", distance=5)),
]

# ------------------------------------------------------------------------------------------------
# Sample pack food orders (ORD-51001..)
# ------------------------------------------------------------------------------------------------
SAMPLE_FOOD_ORDERS: list[dict[str, Any]] = [
    _food("ORD-51001", "CUS-2001", "MER-21", "DELIVERED", "COD",
          [dish("geprek_keju", 1, {"Level pedas": "Level 1"}), dish("nasi_21"), dish("es_jeruk_21")],
          "Cash (Tunai) order, Es Jeruk missing: Rp9.000 refunded to saldo akun",
          courier="CRR-D01", placed=-95, accepted=-94, driver_at=-91, picked=-75, out=-74.9, delivered=-50,
          evidence=_received("Rudi", note="Diterima langsung, dibayar tunai ke driver", distance=6)),
    _food("ORD-51002", "CUS-2001", "MER-24", "COMPLETED", "EWALLET", [dish("mie_pangsit", 2), dish("es_teh_24", 2)],
          "Ordinary completed meal",
          courier="CRR-D03", placed=-4 * DAY - 5 * HOUR, accepted=-4 * DAY - 5 * HOUR + 1,
          driver_at=-4 * DAY - 5 * HOUR + 3, picked=-4 * DAY - 5 * HOUR + 11, out=-4 * DAY - 5 * HOUR + 11.1,
          delivered=-4 * DAY - 5 * HOUR + 20, completed=-4 * DAY - 4 * HOUR, completed_by="buyer",
          evidence=_received("Rudi")),
    _food("ORD-51003", "CUS-2001", "MER-22", "DELIVERED", "EWALLET",
          [dish("nasibox_ayam", 30), dish("air_22", 30)],
          "Catering for a house blessing (Rp1.362.500): 15 boxes went stale, the agent's refund of Rp600.000 waits "
          "for a supervisor (CS-SMP006)",
          courier="CRR-D02", placed=-130, accepted=-128, driver_at=-125, picked=-113, out=-112.9, delivered=-105,
          evidence=_received("Rudi", note="Diterima langsung oleh pemesan", distance=8),
          refunds=[{"reason": "NOT_AS_DESCRIBED", "items": [("nasibox_ayam", 15)], "status": "PENDING_APPROVAL",
                    "at": -32, "by": "agent", "key": "sample:ORD-51003:not-as-described",
                    "detail": "15 dari 30 nasi box ayam pop basi: nasi berlendir dan ayam berbau asam"}]),
    _food("ORD-51011", "CUS-2002", "MER-23", "SHIPPED", "EWALLET",
          [dish("sate_kambing", 2, {"Bumbu": "Bumbu kecap"}), dish("lontong_23", 2), dish("es_teh_23", 2)],
          "Severely late: more than 45 minutes past the ETA, escalated to a human (delivery, high)",
          courier="CRR-D05", placed=-125, accepted=-122, driver_at=-118, picked=-95, out=-94.9),
    _food("ORD-51012", "CUS-2002", "MER-23", "DELIVERED", "CARD",
          [dish("sate_taichan", 1, {"Level pedas": "Level 2"}), dish("gulai_kambing")],
          "Delivered 14 hours ago: a food-quality complaint (12-hour window) is refused, other problems still "
          "open (24 hours)",
          courier="CRR-D04", placed=-14 * HOUR - 50, accepted=-14 * HOUR - 49, driver_at=-14 * HOUR - 46,
          picked=-14 * HOUR - 24, out=-14 * HOUR - 23.9, delivered=-14 * HOUR, evidence=_received("Dewi")),
    _food("ORD-51021", "CUS-2003", "MER-30", "COMPLETED", "EWALLET",
          [dish("brown_sugar", 2, {"Ukuran": "Large", "Gula": "50%"}), dish("french_fries")],
          "Paid with voucher ONGKIRFOOD (free delivery up to Rp10.000), so it is used up for this account",
          voucher="ONGKIRFOOD", shipping_discount=8_000, courier="CRR-D07",
          placed=-5 * DAY - 3 * HOUR, accepted=-5 * DAY - 3 * HOUR + 1, driver_at=-5 * DAY - 3 * HOUR + 2,
          picked=-5 * DAY - 3 * HOUR + 9, out=-5 * DAY - 3 * HOUR + 9.1, delivered=-5 * DAY - 3 * HOUR + 18,
          completed=-4 * DAY - 3 * HOUR + 18, completed_by="auto", evidence=_received("Fajar")),
    _food("ORD-51022", "CUS-2003", "MER-27", "SHIPPED", "EWALLET",
          [dish("gurame_bakar", 1, {"Bumbu": "Rica-rica"}), dish("cumi_padang", 1, {"Level pedas": "Pedas"}),
           dish("nasi_27", 2), dish("es_jeruk_nipis", 2)],
          "Severely late meal (picked up 95 minutes ago, ETA passed 89 minutes ago), already escalated: waiting for "
          "an agent in the delivery queue (CS-SMP005)",
          courier="CRR-D06", placed=-130, accepted=-128, driver_at=-124, picked=-95, out=-94.9),
    _food("ORD-51031", "CUS-2004", "MER-29", "COMPLETED", "CARD", [dish("katsu_don"), dish("ocha_dingin")],
          "Ordinary completed meal (English customer)",
          courier="CRR-D08", placed=-2 * DAY - 4 * HOUR, accepted=-2 * DAY - 4 * HOUR + 1,
          driver_at=-2 * DAY - 4 * HOUR + 3, picked=-2 * DAY - 4 * HOUR + 16, out=-2 * DAY - 4 * HOUR + 16.1,
          delivered=-2 * DAY - 4 * HOUR + 27, completed=-2 * DAY - 3 * HOUR, completed_by="buyer",
          evidence=_received("Kevin")),
    _food("ORD-51041", "CUS-2005", "MER-24", "COMPLETED", "EWALLET", [dish("bakso_halus"), dish("es_jeruk_24")],
          "Ordinary completed meal",
          courier="CRR-D03", placed=-6 * DAY - 2 * HOUR, accepted=-6 * DAY - 2 * HOUR + 1,
          driver_at=-6 * DAY - 2 * HOUR + 3, picked=-6 * DAY - 2 * HOUR + 11, out=-6 * DAY - 2 * HOUR + 11.1,
          delivered=-6 * DAY - 2 * HOUR + 19, completed=-5 * DAY - 2 * HOUR + 19, completed_by="auto",
          evidence=_received("Hendra")),
]
