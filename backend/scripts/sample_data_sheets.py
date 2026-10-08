"""Data sheets for ``sample-data/data/`` (used by make_sample_pdfs.py), in Indonesian:

* ``panduan-uji-coba.pdf`` — the test playbook: what to load, which account to use, where to click in the customer
  app (Beranda, Belanja, Makanan, Pesanan, Komplain, Bantuan) and what should happen, for both services (Belanja and
  Makanan), plus the staff (CRM, CMS) scenarios and the API fallback;
* ``data-transaksi.pdf`` — every dummy order, payment, refund, voucher, store, restaurant, courier, driver and
  catalogue product;
* ``data-crm.pdf`` — accounts, customer profiles, cases and chat transcripts.

Rendered from ``app.seed.data`` (base demo data) and ``app.seed.sample_data`` (sample pack) with the same helpers the
loaders use (``order_amounts``, ``order_payments``, ``order_refunds``, ``order_events``), so the sheets list exactly
what is written to the database. Times are relative to loading time, as the loaders store them.
"""

from __future__ import annotations

from collections import Counter
from pathlib import Path
from typing import Any

from fpdf.fonts import FontFace
from make_sample_pdfs import ACCENT, INK, MUTED, DocPDF, clean

from app.seed import data as D
from app.seed import sample_data as S

FOOTER = "DATA DUMMY untuk uji coba - jangan diunggah ke basis pengetahuan"
HEAD = FontFace(emphasis="BOLD", color=(255, 255, 255), fill_color=ACCENT)
ZEBRA = (242, 246, 246)
SERVICE = {"MARKET": "Belanja", "FOOD": "Makanan"}
STATUS = {  # customer labels per service (SPEC v2 §3)
    "MARKET": {"AWAITING_PAYMENT": "Menunggu pembayaran", "PAID": "Menunggu diproses penjual",
               "PROCESSING": "Sedang dikemas", "SHIPPED": "Sedang dikirim", "DELIVERED": "Tiba di tujuan",
               "COMPLETED": "Selesai", "CANCELLED": "Dibatalkan"},
    "FOOD": {"AWAITING_PAYMENT": "Menunggu pembayaran", "PAID": "Menunggu konfirmasi restoran",
             "PROCESSING": "Pesanan sedang disiapkan", "SHIPPED": "Pesanan sedang diantar", "DELIVERED": "Pesanan tiba",
             "COMPLETED": "Selesai", "CANCELLED": "Dibatalkan"},
}
TAB = {  # "Pesanan" tab of a status (food wording where it differs)
    "MARKET": {"AWAITING_PAYMENT": "Belum Bayar", "PAID": "Diproses", "PROCESSING": "Diproses", "SHIPPED": "Dikirim",
               "DELIVERED": "Tiba", "COMPLETED": "Selesai", "CANCELLED": "Dibatalkan"},
    "FOOD": {"AWAITING_PAYMENT": "Belum Bayar", "PAID": "Disiapkan", "PROCESSING": "Disiapkan", "SHIPPED": "Diantar",
             "DELIVERED": "Tiba", "COMPLETED": "Selesai", "CANCELLED": "Dibatalkan"},
}
METHOD = {"EWALLET": "Dompet digital", "CARD": "Kartu", "BANK_TRANSFER": "Virtual Account", "COD": "COD / Tunai"}
REASON = {"WRONG_ITEM": "Salah kirim", "MISSING_ITEM": "Barang kurang", "DAMAGED_ITEM": "Barang rusak",
          "NOT_AS_DESCRIBED": "Tidak sesuai deskripsi", "NOT_RECEIVED": "Pesanan tidak diterima",
          "CANCELLATION": "Pembatalan", "DUPLICATE_CHARGE": "Tagihan ganda"}
STAFF_NOTES = {
    "ADMIN": "Akses penuh",
    "KNOWLEDGE_MANAGER": "Unggah, ajukan dan terbitkan dokumen pengetahuan (CMS)",
    "SUPERVISOR": "Menyetujui dokumen, aturan kebijakan dan refund di atas batas agen (s.d. Rp10.000.000); melihat "
                  "konteks risiko dan data pribadi lengkap",
    "CUSTOMER_SERVICE_AGENT": "Agen CRM: ambil alih chat, balas, batalkan pesanan, refund s.d. Rp500.000",
    "VIEWER": "Hanya melihat",
}


def rp(n: int | None) -> str:
    return "-" if n is None else f"Rp{n:,}".replace(",", ".")


def rel(minutes: float | None) -> str:
    """Minutes relative to loading time, in Indonesian ("2 jam lalu", "dalam 1 hari")."""
    if minutes is None:
        return "-"
    m = abs(minutes)
    if m < 1:
        return "saat dimuat"
    size = f"{m:g} menit" if m < 120 else f"{m / 60:.0f} jam" if m < 60 * 48 else f"{m / 1440:.0f} hari"
    return f"{size} lalu" if minutes < 0 else f"dalam {size}"


# ------------------------------------------------------------------------------------------------
# One flat view over base + sample records (what the loaders write)
# ------------------------------------------------------------------------------------------------
def all_customers() -> list[dict[str, Any]]:
    notes = {u.get("customer_id"): u.get("note_id") or u["note"] for u in D.DEMO_USERS if u.get("customer_id")}
    base = [c | {"note_id": notes.get(c["id"], ""), "pack": "dasar"} for c in D.CUSTOMERS]
    return base + [c | {"pack": "sampel"} for c in S.CUSTOMERS]


def all_orders() -> list[dict[str, Any]]:
    return [o | {"pack": "dasar"} for o in D.ORDERS] + [o | {"pack": "sampel"} for o in S.ORDERS]


def all_merchants() -> list[dict[str, Any]]:
    return [m | {"pack": "dasar"} for m in D.MERCHANTS] + [m | {"pack": "sampel"} for m in S.MERCHANTS]


def all_cases() -> list[dict[str, Any]]:
    return [c | {"pack": "dasar"} for c in D.PRIOR_CASES] + [c | {"pack": "sampel"} for c in S.CASES]


def names() -> dict[str, str]:
    return {x["id"]: x["name"] for x in (*D.CUSTOMERS, *S.CUSTOMERS, *D.MERCHANTS, *S.MERCHANTS, *D.COURIERS,
                                         *S.COURIERS)}


def vertical(o: dict[str, Any]) -> str:
    return D.vertical_of(o)


def order_index() -> dict[str, dict[str, Any]]:
    return {o["id"]: o for o in all_orders()}


# ------------------------------------------------------------------------------------------------
# Layout helpers
# ------------------------------------------------------------------------------------------------
class Sheet(DocPDF):
    def __init__(self, title: str, orientation: str = "L") -> None:
        super().__init__(title, footer_text=FOOTER, orientation=orientation)
        self.set_margins(12, 12, 12)
        self.set_auto_page_break(auto=True, margin=16)
        self.alias_nb_pages()
        self.add_page()

    def footer(self) -> None:
        self.set_y(-12)
        self.set_font("Helvetica", "", 8)
        self.set_text_color(*MUTED)
        self.cell(0, 5, clean(f"{FOOTER}  |  Halaman {self.page_no()}/{{nb}}"), align="C")
        self.set_text_color(*INK)

    def cover(self, title: str, subtitle: str, warning: str) -> None:
        self.para(title, size=20, style="B", color=ACCENT, h=10)
        self.para(subtitle, size=10, color=MUTED)
        self.ln(2)
        self.set_fill_color(253, 236, 200)
        self.set_font("Helvetica", "B", 9.5)
        self.multi_cell(0, 6, clean(warning), fill=True, new_x="LMARGIN", new_y="NEXT", padding=2)
        self.set_fill_color(*ZEBRA)
        self.ln(3)

    def heading(self, text: str, size: float = 14) -> None:
        self.keep_with_next(30)
        self.ln(2)
        self.para(text, size=size, style="B", color=ACCENT, h=8)
        self.ln(1)

    def subheading(self, text: str) -> None:
        self.keep_with_next(24)
        self.para(text, size=10.5, style="B", h=6)

    def note(self, text: str) -> None:
        self.para(text, size=9.5, color=MUTED, h=5)
        self.ln(1.5)

    def bullets(self, lines: list[str], size: float = 9.5) -> None:
        for line in lines:
            self.para("- " + line, size=size, h=5)
        self.ln(1.5)

    def grid(self, header: list[str], rows: list[list], widths: list[float], size: float = 8.5) -> None:
        self.set_font("Helvetica", "", size)
        self.set_text_color(*INK)
        with self.table(col_widths=widths, headings_style=HEAD, line_height=4.6, padding=1.2,
                        cell_fill_color=ZEBRA, cell_fill_mode="ROWS", borders_layout="HORIZONTAL_LINES",
                        text_align="LEFT") as table:
            for r in [header, *rows]:
                row = table.row()
                for cell in r:
                    row.cell(clean(str(cell)))
        self.ln(3)


# ------------------------------------------------------------------------------------------------
# 1. Test playbook (Indonesian, UI first)
# ------------------------------------------------------------------------------------------------
def order_path(order_id: str | None) -> str:
    """Where the order is in the customer app: Pesanan > Belanja|Makanan > tab > order."""
    o = order_index().get(order_id or "")
    if o is None:
        return ""
    v = vertical(o)
    return f"Pesanan > {SERVICE[v]} > tab {TAB[v][o['status']]} > {order_id}"


def ui_steps(sc: dict[str, Any]) -> str:
    """The scenario as clicks in the customer app (the chat is Bantuan; the complaint form is on the order)."""
    out: list[str] = []
    for step in sc["steps"]:
        if isinstance(step, str):
            out.append(f'ketik "{step}"')
        elif "claim" in step:
            c = step["claim"]
            lines = ", ".join(f"{i['name']} x{i.get('quantity', 1)}" for i in c.get("items", []))
            parts = [f"{order_path(c['order_id'])} > Ajukan Komplain", f"alasan {REASON[c['reason']]}"]
            if lines:
                parts.append(f"pilih {lines}")
            if step.get("photo"):
                parts.append("Lampirkan foto")
            if c.get("note"):
                parts.append(f'catatan "{c["note"]}"')
            parts.append("Kirim komplain (chat Bantuan terbuka sendiri)")
            out.append(" > ".join(parts))
        elif "pick" in step:
            out.append(f'tekan tombol "{step["pick"]}"')
        elif "pick_order" in step:
            out.append(f"tekan tombol pesanan {step['pick_order']}")
        elif "confirm" in step:
            out.append(f'tekan "{step["confirm"]}"')
        elif "photo" in step:
            out.append(f'lampirkan foto (ikon klip) dan ketik "{step["photo"]}"')
    starts_in_chat = isinstance(sc["steps"][0], str)
    prefix = "Bantuan: " if starts_in_chat else ""
    return prefix + "  ->  ".join(out)


def scenario_rows(scenarios: list[dict[str, Any]]) -> list[list[str]]:
    rows = []
    for s in scenarios:
        where = order_path(s.get("order")) or "-"
        rows.append([s["id"], s["login"].split("@")[0], where, ui_steps(s), s["expect_id"], s["feature_id"]])
    return rows


CRM_SCENARIOS = [
    ("R01", "supervisor@cs.local",
     ("Buka CRM > Antrean. Coba filter Antrean (queue), Prioritas, SLA, Layanan (Belanja/Makanan), Status kasus dan "
      "pencarian nomor kasus (mis. SMP001)."),
     ("Kasus contoh tampil: CS-SMP001 (Dewi, ditangani Dimas, SLA terlewati), CS-SMP002 (Hendra, menunggu, "
      "fraud_review), CS-SMP005 (Fajar, makanan terlambat parah, menunggu), CS-SMP006 (Rudi, refund katering "
      "menunggu supervisor), CS-SIT002/CS-SIT003 (Siti), CS-SMP003 (selesai), CS-SMP004 (ditutup). Angka di setiap "
      "filter (facet) sama dengan jumlah baris setelah filter dipilih.")),
    ("R02", "agent@cs.local, lalu supervisor@cs.local",
     ("Buka CRM > Persetujuan (atau percakapan CS-SMP001 / CS-SMP006 > panel Tindakan) > Setujui refund ORD-50013 "
      "(Rp867.000, Belanja) dan ORD-51003 (Rp600.000, katering Makanan)."),
     ("Agen ditolak (tidak punya izin menyetujui; keduanya di atas batas agen Rp500.000); supervisor menyetujui dan "
      "refund menjadi COMPLETED.")),
    ("R03", "agent@cs.local vs supervisor@cs.local", "Buka profil pelanggan CUS-2005 (Hendra) dari panel pelanggan.",
     "Agen melihat email dan telepon tersamar tanpa panel risiko; supervisor melihat data lengkap dan panel risiko."),
    ("R04", "agent@cs.local", "Di percakapan CS-SMP001 tekan Bantuan AI (assist).",
     ("Saran balasan dan langkah berikutnya dengan sumber dari dokumen INTERNAL (SOP / Panduan Kerja Agen); tidak ada "
      "yang terkirim ke pelanggan.")),
    ("R05", "agent@cs.local", "Ambil alih CS-SMP002 (fraud_review), lalu coba buat refund untuk ORD-50041.",
     "Ditolak: kasus di antrean fraud_review hanya bisa di-refund oleh supervisor."),
    ("R06", "pelanggan mana saja, lalu agent@cs.local",
     ("Pelanggan: Bantuan > ketik \"Saya mau bicara dengan CS manusia.\" Agen: ambil alih, balas, lalu Selesaikan "
      "kasus. Pelanggan: beri nilai (CSAT) di kartu penilaian."),
     ("Percakapan WAITING_FOR_AGENT -> HUMAN_ACTIVE; balasan agen muncul di chat yang sama; setelah diselesaikan "
      "percakapan RESOLVED dan pelanggan bisa memberi nilai 1-5 (tampil di CRM dan Ops).")),
    ("R07", "pelanggan mana saja",
     "Minta agen (seperti R06), lalu di kartu antrean tekan \"Kembali ke Asisten AI\".",
     ("Kasus ditutup (CUSTOMER_RETURNED_TO_AI) dan AI menjawab lagi. Tidak tersedia untuk kasus keamanan akun, "
      "fraud_review, pembayaran atau keselamatan (harus ditangani manusia).")),
]

CMS_SCENARIOS = [
    ("K01", "km@cs.local, lalu supervisor@cs.local",
     ("CMS > Dokumen > Syarat Layanan > Versi baru: unggah cms-tests/syarat-layanan-v4.1.pdf (label 4.1). km "
      "mengajukan, supervisor menyetujui, km menerbitkan."),
     ("Proses ingest READY; km tidak bisa menyetujui unggahannya sendiri (empat mata); setelah terbit v4.0 menjadi "
      "SUPERSEDED dan jawaban AI mengutip v4.1.")),
    ("K02", "km@cs.local",
     ("Unggah cms-tests/uji-injeksi-prompt.pdf sebagai dokumen baru \"Panduan Promo Toko Mitra\" (GUIDE, voucher) lalu "
      "terbitkan."),
     ("Muncul peringatan prompt injection; hanya chunk bagian 4 yang ditandai (flagged) dan tidak pernah ditampilkan "
      "ke pelanggan (pencarian staf dengan include_internal tetap menemukannya).")),
    ("K03", "km@cs.local",
     ("Unggah cms-tests/scan-jadwal-libur-akhir-tahun.pdf (PDF hasil pindai tanpa lapisan teks) sebagai \"Jadwal "
      "Operasional Ekspedisi Akhir Tahun 2026\"."),
     ("Dengan OCR (Gemini) halaman dibaca dan dokumen READY; tanpa OCR prosesnya FAILED dengan pesan \"No extractable "
      "text\" dan dokumen tetap DRAFT (tidak pernah terbit kosong).")),
    ("K04", "km@cs.local / supervisor@cs.local",
     ("CMS > Aturan kebijakan: buat versi baru refund_food (mis. photo_required_above 5000), aktifkan dengan akun "
      "supervisor."),
     ("Aturan Makanan berubah tanpa memengaruhi aturan Belanja; label audit \"food-refund-policy v...\"; pembuat tidak "
      "bisa mengaktifkan aturannya sendiri.")),
]

APP_MENU = [
    ["Beranda (/)", "Sapaan, pintasan Belanja / Makanan, pesanan yang sedang berjalan, promo, kartu Butuh bantuan?",
     "Masuk ke pesanan aktif, buka promo"],
    ["Belanja (/shop)", "Kategori, produk unggulan, toko (Official Store / Star Seller), cari produk",
     "Toko > produk > pilih varian > Masukkan Keranjang / Beli Sekarang"],
    ["Makanan (/food)", "Pilihan masakan, restoran (rating, jarak, estimasi, ongkir), menu per bagian",
     "Restoran > menu > pilih level/tambahan + catatan > Tambah > Keranjang (satu restoran per keranjang)"],
    ["Keranjang (/cart) + Checkout", "Keranjang Belanja (banyak toko) dan Makanan (satu restoran) terpisah",
     "Pilih ekspedisi per toko, voucher, metode bayar > Buat Pesanan"],
    ["Pesanan (/orders)", ("Saklar Semua / Belanja / Makanan + tab Semua, Belum Bayar, Diproses, Dikirim/Diantar, "
                           "Tiba, Selesai, Dibatalkan, Komplain; cari pesanan"),
     ("Detail: status, resi atau driver, rincian biaya, Bayar sekarang (simulasi), Lanjutkan status, Pesanan Diterima, "
      "Ajukan Komplain, Tanya CS")],
    ["Komplain (/claims)",
     "Semua klaim refund dan kasus: Diajukan > Ditinjau > Disetujui > Dana dikembalikan / Ditolak",
     "Buka pesanan atau percakapan terkait"],
    ["Bantuan (/help)", "Chat dengan Asisten AI 24 jam; tombol jawaban; minta agen manusia; riwayat percakapan",
     "Ketik pertanyaan atau tekan tombol yang ditawarkan; lampirkan foto lewat ikon klip"],
    ["Akun (/account)", "Profil, tier member, alamat, saldo akun, bahasa, tema, keluar",
     "Cek saldo setelah refund COD"],
]

API_FALLBACK = [
    ["Masuk", "POST /api/auth/login {email, password}", "Gunakan access_token sebagai Authorization: Bearer ..."],
    ["Mulai chat (Bantuan)", "POST /api/chat/session {\"new\": true}", "Ambil conversation.id"],
    ["Kirim pesan / tekan tombol", ("POST /api/chat/message {conversation_id, client_message_id, content, action?, "
                                    "attachment_ids?, wait: true}"),
     "Tombol = kirim label sebagai content dan objek action dari suggested_actions apa adanya"],
    ["Lampirkan foto", "POST /api/chat/attachments (form: conversation_id, file)", "Masukkan id ke attachment_ids"],
    ["Ajukan Komplain (form)", ("POST /api/chat/message dengan action {type: \"claim\", order_id, reason, items: "
                                "[{item_id, quantity}], note?}"),
     "item_id dari GET /api/shop/orders/{id}; NOT_RECEIVED tanpa items; foto lewat attachment_ids"],
    ["Pesanan Saya", "GET /api/shop/orders?tab=&vertical=MARKET|FOOD&q=  /  GET /api/shop/orders/{id}",
     "Tab: all, unpaid, processing, shipped, delivered, completed, cancelled, complaints"],
    ["Bayar / batal / diterima / lanjutkan", "POST /api/shop/orders/{id}/pay | cancel | confirm | advance",
     "cancel langsung hanya untuk Belum Bayar; pesanan lain dibatalkan lewat chat"],
    ["Katalog dan checkout", ("GET /api/catalog/home?vertical=  /  POST /api/shop/checkout/quote  /  POST "
                              "/api/shop/checkout (+ client_request_id)"),
     "Voucher tidak valid tidak memblokir quote; checkout dengan voucher tidak valid = 422 voucher_invalid"],
    ["Komplain saya", "GET /api/shop/claims", "Status klaim yang sudah dinormalkan"],
    ["Kembali ke AI / CSAT", ("POST /api/chat/return-to-ai {conversation_id}  /  POST /api/chat/csat {conversation_id, "
                              "score}"), "409 not_waiting / workflow_forbids / not_resolved bila tidak berlaku"],
]


def build_playbook(path: Path) -> None:
    pdf = Sheet("Panduan uji coba data sampel")
    pdf.cover("Panduan Uji Coba",
              "Customer Service Platform untuk super app Belanja (marketplace) dan Makanan (pesan antar makanan): data "
              "yang dimuat, akun yang dipakai, langkah di aplikasi pelanggan dan hasil yang diharapkan.",
              "Semua orang, toko, restoran, pesanan, pembayaran dan dokumen di paket ini adalah DATA DUMMY fiktif. "
              "Lembar data transaksi dan CRM hanya untuk dibaca: AI membaca transaksi dari database, bukan dari PDF, "
              "jadi jangan unggah data-transaksi.pdf, data-crm.pdf atau panduan ini ke basis pengetahuan.")

    pdf.heading("1. Isi paket")
    pdf.grid(["Folder / file", "Isi", "Cara dipakai"], [
        ["knowledge/*.pdf (7 file)", "Panduan dan S&K untuk AI (6 publik, 1 internal untuk agen)",
         "Dimuat otomatis lewat pipeline ingest + persetujuan oleh pemuat paket sampel"],
        ["cms-tests/syarat-layanan-v4.1.pdf", "Versi baru 'Syarat Layanan' (v4.0)", "Diunggah manual di CMS (K01)"],
        ["cms-tests/uji-injeksi-prompt.pdf", "Panduan promo toko mitra dengan instruksi tersembunyi",
         "Diunggah manual untuk uji penandaan prompt injection (K02)"],
        ["cms-tests/scan-jadwal-libur-akhir-tahun.pdf", "PDF hasil pindai (gambar saja)", "Uji OCR (K03)"],
        ["data/panduan-uji-coba.pdf", "Panduan ini", "Langkah uji per skenario"],
        ["data/data-transaksi.pdf",
         "Semua pesanan, pembayaran, refund, voucher, toko, restoran, kurir, driver, katalog",
         "Referensi saat menguji (pemuat menulis data yang sama ke database)"],
        ["data/data-crm.pdf", "Akun staf dan pelanggan, profil, kasus, transkrip chat", "Referensi saat menguji"],
        ["source/*.md", "Sumber Markdown PDF pengetahuan", "Ubah lalu jalankan scripts/make_sample_pdfs.py"],
    ], [62, 110, 101])

    pdf.heading("2. Memuat data dan menjalankan")
    pdf.grid(["Langkah", "Perintah (dari folder backend/)", "Catatan"], [
        ["1. Muat data dasar + sampel", "uv run python -m app.seed.sample_data --reset",
         "Menghapus database dev SQLite dan memuat kedua paket dengan waktu baru. Hentikan server dulu."],
        ["2. Jalankan API", "uv run uvicorn app.main:app --port 8001",
         "Swagger di http://localhost:8001/api/docs. Frontend: pnpm dev di folder frontend/."],
        ["3. Putar semua skenario otomatis", "uv run python scripts/run_sample_scenarios.py --offline",
         ("Memutar bagian 5-8 di database sementara, mencetak transkrip dan memeriksa hasil setiap skenario (keluar "
          "dengan kode 0 bila semua sesuai). Tanpa --offline memakai Gemini dari .env.")],
        ["Atau: isi database dev", "uv run python scripts/run_sample_scenarios.py --dev-db",
         ("Pengganti langkah 1: reset database dev lalu putar semua skenario ke dalamnya agar CRM, CMS, audit dan Ops "
          "terisi. Hentikan server dulu.")],
        ["4. Pemeriksaan otomatis", "uv run pytest -q", "Semua hasil di panduan ini diuji tanpa jaringan."],
        ["Bangun ulang PDF", "uv run python scripts/make_sample_pdfs.py", "Membuat ulang semua PDF di sample-data/."],
    ], [48, 95, 130])
    pdf.note("Beberapa data peka waktu (dihitung sejak data dimuat): pesanan makanan ORD-11001 menjadi terlambat parah "
             "sekitar 55 menit setelah dimuat (F01 mengharapkan 'sedang diantar'), masa batal 60 menit ORD-40002 "
             "berakhir sekitar 58 menit setelah dimuat (C37), batas komplain makanan 24 jam (kualitas 12 jam) berakhir "
             "sekitar 23 jam setelah dimuat. Muat ulang dengan --reset sebelum demo.")

    pdf.heading("3. Akun (kata sandi semua akun: Demo123!)")
    staff = [[u["email"], u["name"], u["role"], STAFF_NOTES.get(u["role"], u.get("note_id", ""))]
             for u in D.DEMO_USERS if u["role"] != "CUSTOMER"]
    pdf.grid(["Email staf", "Nama", "Peran", "Untuk apa"], staff, [55, 45, 62, 111])
    cust = [[c["email"], c["name"], c["id"], c["tier"], c.get("account_status", "ACTIVE"), c["language"], c["note_id"]]
            for c in all_customers()]
    pdf.grid(["Email pelanggan", "Nama", "ID", "Tier", "Akun", "Bahasa", "Skenario"], cust,
             [42, 34, 22, 20, 28, 14, 113])

    pdf.heading("4. Aplikasi pelanggan: menu dan alur")
    pdf.grid(["Menu", "Isi", "Yang bisa dicoba"], APP_MENU, [45, 120, 108])
    pdf.note("Di ponsel menu bawah berisi Beranda, Belanja, Makanan, Pesanan dan Bantuan (Keranjang di bilah atas, "
             "Komplain dan Akun dari Beranda / Akun). Di desktop semua menu ada di bilah samping. Chat Bantuan bisa "
             "dibuka langsung tentang satu pesanan lewat tombol Tanya CS di detail pesanan.")

    market = [s for s in S.SCENARIOS if s.get("vertical", "MARKET") == "MARKET"]
    food = [s for s in S.SCENARIOS if s.get("vertical") == "FOOD"]
    header = ["#", "Login", "Pesanan di aplikasi", "Langkah di aplikasi", "Hasil yang diharapkan", "Fitur"]
    widths = [10, 14, 46, 78, 85, 40]
    pdf.heading("5. Skenario Belanja (marketplace)")
    pdf.note("Jalankan dari atas ke bawah tepat setelah data dimuat. Setiap klaim masuk ke riwayat klaim pelanggan "
             "yang dibaca mesin risiko, jadi mengulang skenario bisa membuatnya masuk tinjauan; muat ulang dengan "
             "--reset. Dengan Gemini kalimat jawaban berbeda dari mode offline, tetapi keputusan (nominal refund, "
             "antrean, penolakan) berasal dari mesin kebijakan dan risiko sehingga tetap sama.")
    pdf.grid(header, scenario_rows(market), widths, size=7.8)
    pdf.heading("6. Skenario Makanan (pesan antar makanan)")
    pdf.note("Aturan Makanan berbeda dari Belanja: komplain 24 jam sejak pesanan tiba (kualitas basi/dingin/kurang "
             "matang 12 jam), foto wajib di atas Rp30.000, maksimal 2 klaim per pesanan, batal gratis sebelum restoran "
             "menerima atau dalam 5 menit sesudahnya, terlambat 45 menit dari estimasi diteruskan ke agen.")
    pdf.grid(header, scenario_rows(food), widths, size=7.8)

    pdf.heading("7. Memesan sendiri dan simulasi status")
    pdf.grid(["Alur", "Langkah di aplikasi", "Yang terjadi"], [
        ["Belanja, banyak toko",
         ("Belanja > Lumo Gadget Official > Mouse Wireless Lumo M2 (Hitam) dan Kabel Data USB-C 1m (2 buah) > Masukkan "
          "Keranjang; Arka Sport > Sepatu Lari Arka Swift (Hitam, 42) > Masukkan Keranjang > Keranjang > Checkout > "
          "voucher HEMAT50 > Dompet digital > Buat Pesanan"),
         ("Satu pesanan per toko (ORD-6xxxxxx), diskon voucher dibagi proporsional (Rp15.015 + Rp34.985), stok "
          "berkurang. Simulasi: Diproses 20 detik, Dikirim 60 detik kemudian (resi), Tiba 180 detik setelah dikirim.")],
        ["Belanja, Virtual Account", "Checkout dengan Virtual Account > detail pesanan > Bayar sekarang (simulasi)",
         ("Pesanan Belum Bayar dengan nomor VA dan batas 24 jam; setelah dibayar statusnya Menunggu diproses penjual. "
          "Batalkan langsung hanya untuk pesanan Belum Bayar (voucher kembali).")],
        ["Makanan",
         ("Makanan > Ayam Geprek Juara > Ayam Geprek Original > Level 3 + Telur ceplok, catatan 'tanpa sambal' > "
          "Tambah > Keranjang > Checkout > Tunai atau Dompet digital > Buat Pesanan"),
         ("Ongkir sesuai jarak (Rp8.000 sampai 3 km), biaya layanan Rp2.000. Simulasi: restoran menerima 12 detik, "
          "driver ditugaskan, diambil 60 detik, tiba 90 detik kemudian dengan bukti foto.")],
        ["Lanjutkan status",
         "Detail pesanan (pesanan sendiri atau pesanan contoh yang belum selesai) > Lanjutkan status",
         "Pesanan maju satu status sekarang (tidak pernah melewati Tiba). Cocok untuk demo tanpa menunggu."],
        ["Komplain pesanan sendiri",
         "Setelah Tiba: Ajukan Komplain > alasan > barang dan jumlah > foto bila diminta > Kirim komplain",
         ("AI memproses klaim tanpa bertanya ulang: refund instan bila kecil (Belanja s.d. Rp50.000 tanpa foto, "
          "Makanan s.d. Rp30.000), atau diteruskan ke agen bila di atas batas AI.")],
    ], [40, 128, 105])

    pdf.heading("8. Skenario CRM (staf)")
    pdf.grid(["#", "Login", "Lakukan ini", "Hasil yang diharapkan"], [list(r) for r in CRM_SCENARIOS],
             [11, 45, 105, 112])
    pdf.heading("9. Skenario CMS (knowledge manager + supervisor)")
    pdf.grid(["#", "Login", "Lakukan ini", "Hasil yang diharapkan"], [list(r) for r in CMS_SCENARIOS],
             [11, 45, 105, 112])

    pdf.heading("10. Basis pengetahuan setelah dimuat")
    kb = [[k["title"], ", ".join(v[1] for v in k["versions"]), k["doc_type"], k.get("audience", "PUBLIC"),
           k["category"], "data dasar (" + ", ".join(v[0] for v in k["versions"]) + ")"] for k in D.KNOWLEDGE]
    kb += [[k["title"], k["version"], k["doc_type"], k.get("audience", "PUBLIC"), k["category"],
            f"paket sampel (knowledge/{k['file']})"] for k in S.KNOWLEDGE]
    pdf.grid(["Dokumen", "Versi", "Jenis", "Audiens", "Kategori", "Sumber"], kb, [88, 18, 16, 22, 24, 105])

    pdf.heading("11. Jalur API (bila UI belum tersedia)")
    pdf.grid(["Aksi di aplikasi", "Endpoint", "Catatan"], API_FALLBACK, [45, 128, 100])
    pdf.note("Contoh form komplain lewat API: {\"conversation_id\": \"cnv_...\", \"client_message_id\": \"uji-1\", "
             "\"content\": \"Komplain ORD-10002: Topi Baseball x1 - Barang salah kirim\", \"attachment_ids\": "
             "[\"att_...\"], \"action\": {\"type\": \"claim\", \"order_id\": \"ORD-10002\", \"reason\": "
             "\"WRONG_ITEM\", \"items\": [{\"item_id\": \"itm_...\", \"quantity\": 1}]}, \"wait\": true}.")

    pdf.heading("12. Perlu diketahui")
    pdf.bullets([
        ("Aturan Belanja: komplain 7 hari sejak paket tiba (paket tidak diterima 3 hari), foto wajib di atas Rp50.000, "
         "maksimal 3 klaim per pesanan, paket terlambat lebih dari 48 jam dari estimasi diinvestigasi agen, batal "
         "gratis sebelum dikemas atau dalam 60 menit pertama pengemasan."),
        ("AI menyetujui refund sendiri hanya sampai batas internal (Belanja Rp150.000, Makanan Rp75.000); pesanan "
         "bernilai besar (Belanja Rp2.000.000+, Makanan Rp500.000+) selalu ditinjau agen. Angka internal ini tidak ada "
         "di dokumen publik."),
        ("Pesan tentang OTP, akun diretas atau keracunan selalu langsung diteruskan (urgent) ke tim yang tepat dan "
         "tidak bisa dikembalikan ke AI."),
        "Pesanan pelanggan lain tidak pernah bisa dilihat: di chat AI menjawab tidak menemukan pesanan, di API 404.",
        "Dokumen INTERNAL hanya dipakai panel Bantuan AI di CRM, tidak pernah dikutip ke pelanggan.",
        "Refund pesanan COD/Tunai masuk ke saldo akun (lihat Akun), refund lain kembali ke metode pembayaran asal.",
    ])
    pdf.output(str(path))


# ------------------------------------------------------------------------------------------------
# 2. Transactions
# ------------------------------------------------------------------------------------------------
def build_transactions(path: Path) -> None:
    n = names()
    orders = all_orders()
    pdf = Sheet("Data transaksi dummy")
    pdf.cover("Data Transaksi Dummy",
              "Pesanan, pembayaran, refund, voucher, toko, restoran, kurir, driver dan katalog yang ditulis oleh "
              "app/seed/seed.py (paket dasar) dan app/seed/sample_data.py (paket sampel). Total = subtotal + ongkir + "
              "biaya layanan (Belanja Rp1.000, Makanan Rp2.000) - diskon - potongan ongkir.",
              "DATA DUMMY - hanya referensi. AI membaca data ini dari database; jangan unggah file ini ke basis "
              "pengetahuan. Waktu dihitung relatif terhadap saat data dimuat.")

    count = Counter(vertical(o) for o in orders)
    products = Counter(p["vertical"] for p in D.CATALOG)
    pdf.heading("1. Ringkasan")
    pdf.grid(["Data", "Belanja", "Makanan", "Total"], [
        ["Pesanan", count["MARKET"], count["FOOD"], len(orders)],
        ["Toko / restoran", sum(m.get("vertical", "MARKET") == "MARKET" for m in all_merchants()),
         sum(m.get("vertical") == "FOOD" for m in all_merchants()), len(all_merchants())],
        ["Produk / menu", products["MARKET"], products["FOOD"], len(D.CATALOG)],
        ["Ekspedisi / driver", len(D.LOGISTICS_COURIERS), len(D.COURIERS) - len(D.LOGISTICS_COURIERS),
         len(D.COURIERS)],
        ["Refund yang sudah ada", sum(len(D.order_refunds(o)) for o in orders if vertical(o) == "MARKET"),
         sum(len(D.order_refunds(o)) for o in orders if vertical(o) == "FOOD"),
         sum(len(D.order_refunds(o)) for o in orders)],
    ], [70, 50, 50, 50])

    pdf.heading("2. Pesanan")
    rows = []
    for o in orders:
        a = D.order_amounts(o)
        v = vertical(o)
        when = (f"tiba {rel(o['delivered'])}" if "delivered" in o else f"batal {rel(o['cancelled'])}"
                if "cancelled" in o else f"estimasi {rel(o.get('eta'))}")
        flags = []
        if o.get("duplicate_payment"):
            flags.append("tagihan ganda")
        if o.get("failed_payments"):
            flags.append(f"{len(o['failed_payments'])} pembayaran gagal")
        for r in D.order_refunds(o):
            flags.append(f"refund {REASON.get(r['reason'], r['reason'])} {rp(r['amount'])} {r['status']}")
        if "evidence" in o:
            flags.append("ada foto bukti" if o["evidence"]["photo"] else "tanpa foto bukti")
        rows.append([o["id"], SERVICE[v], n[o["customer"]], n[o["merchant"]], STATUS[v][o["status"]],
                     METHOD[o["method"]], rp(a["subtotal"]), rp(a["delivery_fee"]), rp(a["total"]), rel(o["placed"]),
                     when, "; ".join(flags) or "-"])
    pdf.grid(["Pesanan", "Layanan", "Pelanggan", "Toko / restoran", "Status", "Bayar", "Subtotal", "Ongkir", "Total",
              "Dipesan", "Pengiriman", "Catatan"], rows, [19, 15, 24, 30, 27, 20, 17, 14, 17, 17, 24, 49], size=7)

    pdf.heading("3. Rincian pesanan")
    for o in orders:
        v = vertical(o)
        a = D.order_amounts(o)
        pdf.keep_with_next(46)
        pdf.para(f"{o['id']}  -  {SERVICE[v]}  -  {n[o['customer']]} ({o['customer']})  -  {n[o['merchant']]}  -  "
                 f"{STATUS[v][o['status']]} ({o['status']})", size=10, style="B")
        pdf.para(f"Tujuan data: {o.get('purpose', '-')}", size=8.5, color=MUTED, h=4.6)
        detail = [[f"{line['quantity']}x {line['name']}", line["variant"] or "-", line["notes"] or "-",
                   rp(line["unit_price"]), rp(line["quantity"] * line["unit_price"])] for line in D.order_lines(o)]
        detail += [["Ongkos kirim", "", "", "", rp(a["delivery_fee"])],
                   ["Biaya layanan", "", "", "", rp(a["service_fee"])]]
        if a["discount"]:
            detail.append([f"Diskon voucher {o.get('voucher') or ''}".strip(), "", "", "", "-" + rp(a["discount"])])
        if a["shipping_discount"]:
            detail.append(["Potongan ongkir", "", "", "", "-" + rp(a["shipping_discount"])])
        detail.append(["TOTAL", "", "", "", rp(a["total"])])
        pdf.grid(["Barang / menu", "Varian", "Catatan", "Harga satuan", "Jumlah"], detail, [110, 55, 50, 28, 30],
                 size=8)
        lines = []
        c = D.courier(o.get("courier"))
        if c and c.get("kind") == "DRIVER":
            lines.append(f"Driver: {c['name']} ({c['vehicle']} - {c['plate']}), {c['city']}")
        elif c:
            lines.append(f"Ekspedisi: {c['name']} ({c['service']}), resi {o.get('tracking') or '-'}")
        if o.get("address"):
            lines.append(f"Alamat pengiriman: {o['address']}")
        if "cancel_reason" in o:
            lines.append(f"Alasan batal: {o['cancel_reason']}")
        for p in D.order_payments(o):
            lines.append(f"Pembayaran {p['id']}: {rp(p['amount'])} {METHOD[p['method']]} {p['status']}"
                         + (f", VA {p['va_number']}" if p.get("va_number") else "")
                         + f" ({rel(p['captured'] if p['captured'] is not None else p['created'])})")
        if o["method"] == "COD":
            lines.append("Pembayaran: bayar di tempat / tunai ke kurir atau driver (tidak ada transaksi online)")
        for r in D.order_refunds(o):
            items = ", ".join(f"{i['name']} x{i['quantity']}" for i in r["items"])
            lines.append(f"Refund: {REASON.get(r['reason'], r['reason'])} {rp(r['amount'])} {r['status']} "
                         f"({rel(r['at'])})" + (f" - {items}" if items else ""))
        if "evidence" in o:
            ev = o["evidence"]
            dist = f"{ev['distance']} m dari alamat" if ev.get("distance") is not None else "tanpa jarak GPS"
            lines.append(f"Bukti pengantaran: foto {'ada' if ev['photo'] else 'tidak ada'}, {dist}, penerima "
                         f"{ev.get('recipient') or 'tidak dikonfirmasi'}. Catatan: {ev.get('note') or '-'}")
        lines.append("Riwayat: " + " | ".join(f"{rel(m)} {t}" for m, t, _ in D.order_events(o)))
        for line in lines:
            pdf.para(line, size=8.5, h=4.6)
        pdf.ln(3)

    pdf.heading("4. Pembayaran")
    rows = [[p["id"], o["id"], n[o["customer"]], rp(p["amount"]), METHOD[p["method"]], p["status"],
             p.get("va_number") or "-", rel(p["captured"] if p["captured"] is not None else p["created"])]
            for o in orders for p in D.order_payments(o)]
    pdf.grid(["Pembayaran", "Pesanan", "Pelanggan", "Nominal", "Metode", "Status", "Nomor VA", "Waktu"], rows,
             [32, 24, 38, 24, 32, 38, 40, 45])
    pdf.note("Pesanan COD / Tunai tidak punya baris pembayaran online.")

    pdf.heading("5. Refund yang sudah ada di database")
    rows = [[o["id"], SERVICE[vertical(o)], n[o["customer"]], REASON.get(r["reason"], r["reason"]), rp(r["amount"]),
             r["status"], ", ".join(f"{i['name']} x{i['quantity']}" for i in r["items"]) or "seluruh pesanan",
             rel(r["at"])] for o in orders for r in D.order_refunds(o)]
    pdf.grid(["Pesanan", "Layanan", "Pelanggan", "Alasan", "Nominal", "Status", "Barang", "Waktu"], rows,
             [22, 18, 34, 34, 22, 32, 70, 41])
    pdf.note("Refund yang dibuat selama pengujian (oleh AI atau agen) ditambahkan di atas data ini.")

    pdf.heading("6. Voucher")
    rows = []
    for v, pack in [(v, "dasar") for v in D.VOUCHERS] + [(v, "sampel") for v in S.VOUCHERS]:
        value = f"{v['discount_value']}%" if v["discount_type"] == "PERCENT" else rp(v["discount_value"])
        rules = []
        if v.get("new_user_only"):
            rules.append("khusus pengguna baru")
        if v.get("merchant_ids"):
            rules.append("toko " + ", ".join(v["merchant_ids"]))
        if v.get("payment_methods"):
            rules.append("bayar " + ", ".join(METHOD[m] for m in v["payment_methods"]))
        if v.get("total_quota") is not None and v.get("used_count", 0) >= v["total_quota"]:
            rules.append("kuota habis")
        validity = (f"kedaluwarsa {-v['days_valid']} hari lalu" if v["days_valid"] < 0
                    else f"{v['days_valid']} hari lagi")
        rows.append([v["code"], v["title"], SERVICE.get(v.get("vertical"), "Keduanya"), v["discount_type"], value,
                     rp(v.get("max_discount")), rp(v["min_spend"]), validity, "; ".join(rules) or "-", pack])
    pdf.grid(["Kode", "Judul", "Layanan", "Jenis", "Nilai", "Maks", "Min. belanja", "Berlaku", "Syarat", "Paket"], rows,
             [24, 62, 18, 26, 16, 18, 20, 28, 47, 14], size=7.8)
    rows = [[n[c], code, rp(sub), n[m], METHOD[method], status, reason or "-", rel(-mins)]
            for c, code, sub, m, method, status, reason, mins in D.VOUCHER_ATTEMPTS + S.VOUCHER_ATTEMPTS]
    pdf.grid(["Pelanggan", "Voucher", "Keranjang", "Toko / restoran", "Bayar", "Hasil", "Syarat gagal", "Waktu"], rows,
             [34, 28, 24, 46, 28, 24, 34, 35], size=8)

    pdf.heading("7. Toko dan restoran")
    rows = []
    for m in all_merchants():
        food = m.get("vertical") == "FOOD"
        detail = (f"{m['cuisine']}; siap {m['prep_minutes']} menit; {m['distance_km']} km" if food
                  else f"{m.get('followers', 0):,} pengikut".replace(",", "."))
        rows.append([m["id"], m["name"], SERVICE[m.get("vertical", "MARKET")], m.get("badge") or "-", m["city"],
                     m.get("open_hours") or "-", f"{m['rating']} ({m.get('rating_count', 0)})", detail, m["pack"]])
    pdf.grid(["ID", "Nama", "Layanan", "Lencana", "Kota", "Jam buka", "Rating", "Detail", "Paket"], rows,
             [17, 52, 18, 22, 22, 24, 22, 80, 16], size=8)

    pdf.heading("8. Ekspedisi dan driver")
    pdf.grid(["ID", "Nama", "Jenis", "Kode / layanan", "Kendaraan", "Plat", "Kota", "Telepon (staf saja)", "Rating"],
             [[c["id"], c["name"], "Ekspedisi" if c.get("kind") == "LOGISTICS" else "Driver",
               f"{c['code']} / {c['service']}", c.get("vehicle") or "-", c.get("plate") or "-", c.get("city") or "-",
               c["phone"], c["rating"]] for c in D.COURIERS], [18, 40, 22, 30, 32, 26, 24, 40, 14], size=8)
    pdf.note("Nomor telepon kurir dan driver tidak pernah ditampilkan ke pelanggan (hanya ke staf, tersamar tanpa izin "
             "data pribadi).")

    pdf.heading("9. Katalog produk dan menu")
    rows = []
    for p in D.CATALOG:
        status = "tersedia" if p.get("available", True) and p.get("stock") != 0 else "habis"
        options = "; ".join(g["name"] for g in p.get("options") or []) or "-"
        price = rp(p["price"]) + (f" (dari {rp(p['original_price'])})" if p.get("original_price") else "")
        rows.append([p["id"], n.get(p["merchant"], p["merchant"]), p["name"], price, p["category"],
                     options, "-" if p.get("stock") is None else p["stock"], status])
    pdf.grid(["Produk", "Toko / restoran", "Nama", "Harga", "Kategori", "Pilihan", "Stok", "Status"], rows,
             [20, 42, 62, 38, 22, 48, 14, 22], size=7.5)
    pdf.output(str(path))


# ------------------------------------------------------------------------------------------------
# 3. CRM
# ------------------------------------------------------------------------------------------------
def build_crm(path: Path) -> None:
    n = names()
    orders = all_orders()
    cases = all_cases()
    pdf = Sheet("Data CRM dummy")
    pdf.cover("Data CRM Dummy",
              "Akun, profil pelanggan, riwayat kasus dan transkrip chat yang ditulis oleh paket dasar dan paket "
              "sampel. Layar CRM (/crm) menampilkan data ini.",
              "DATA DUMMY - orang fiktif. Hanya referensi; jangan unggah file ini ke basis pengetahuan.")

    pdf.heading("1. Akun staf (kata sandi Demo123!)")
    pdf.grid(["Email", "Nama", "Peran", "Hak akses singkat"],
             [[u["email"], u["name"], u["role"], STAFF_NOTES.get(u["role"], u.get("note_id", ""))]
              for u in D.DEMO_USERS if u["role"] != "CUSTOMER"], [60, 50, 65, 98])

    pdf.heading("2. Pelanggan (kata sandi Demo123!)")
    pdf.grid(["ID", "Nama", "Email (login)", "Telepon", "Tier", "Kota", "Bahasa", "Member", "Akun", "Paket"],
             [[c["id"], c["name"], c["email"], c["phone"], c["tier"], c["city"], c["language"],
               f"{c['age_days']} hari", c.get("account_status", "ACTIVE"), c["pack"]] for c in all_customers()],
             [20, 32, 40, 28, 22, 24, 14, 22, 30, 16], size=8)

    pdf.heading("3. Profil pelanggan")
    for c in all_customers():
        mine = [o for o in orders if o["customer"] == c["id"]]
        refunds = [(o["id"], r) for o in mine for r in D.order_refunds(o)]
        own_cases = [x for x in cases if x["customer"] == c["id"]]
        attempts = [a for a in D.VOUCHER_ATTEMPTS + S.VOUCHER_ATTEMPTS if a[0] == c["id"]]
        comps = [x for x in S.COMPENSATIONS if x["customer"] == c["id"]]
        pdf.keep_with_next(40)
        pdf.para(f"{c['name']} ({c['id']}) - {c['tier']}, {c['city']}, {c.get('account_status', 'ACTIVE')}",
                 size=10.5, style="B")
        pdf.para(f"Alamat: {c['address']}. Fokus skenario: {c['note_id']}", size=8.5, color=MUTED, h=4.6)
        lines = []
        for v in ("MARKET", "FOOD"):
            vs = [o for o in mine if vertical(o) == v]
            lines.append(f"Pesanan {SERVICE[v]} ({len(vs)}): " + (", ".join(
                f"{o['id']} {STATUS[v][o['status']]} {rp(D.order_totals(o)[1])}" for o in vs) or "belum ada"))
        lines += [
            "Refund: " + ("; ".join(f"{oid} {REASON.get(r['reason'], r['reason'])} {rp(r['amount'])} {r['status']}"
                                    for oid, r in refunds) or "belum ada"),
            "Kasus: " + ("; ".join(f"{x['reference']} {x['queue']}/{x['priority']} {x['status']}" for x in own_cases)
                         or "belum ada"),
            "Percobaan voucher: " + ("; ".join(f"{a[1]} {a[5]}{' (' + a[6] + ')' if a[6] else ''}" for a in attempts)
                                     or "belum ada"),
        ]
        if comps:
            lines.append("Kompensasi: " + "; ".join(f"{rp(x['amount'])} {x['days_ago']} hari lalu - {x['reason']}"
                                                    for x in comps))
        for line in lines:
            pdf.para("- " + line, size=8.5, h=4.6)
        pdf.ln(2.5)

    pdf.heading("4. Kasus")
    sla = {"urgent": "15 menit", "high": "60 menit", "medium": "4 jam", "low": "24 jam"}
    rows = [[x["reference"], n[x["customer"]], x["order"] or "-",
             SERVICE[vertical(order_index()[x["order"]])] if x.get("order") else "-", x["queue"], x["priority"],
             x["status"], rel(-x["minutes_ago"]), sla[x["priority"]], (x.get("assigned") or "-").split("@")[0],
             x["issue"]] for x in cases]
    pdf.grid(["Referensi", "Pelanggan", "Pesanan", "Layanan", "Antrean", "Prioritas", "Status", "Dibuka", "SLA", "Agen",
              "Masalah"], rows, [20, 26, 20, 16, 22, 16, 26, 20, 14, 14, 79], size=7.5)
    pdf.note("Target SLA per prioritas dari app/config.py (urgent 15 menit, high 60 menit, medium 4 jam, low 24 jam). "
             "CS-SMP001 sudah melewati SLA saat dimuat. Semua percakapan kasus terakhir aktif lebih dari 30 menit "
             "lalu, jadi pelanggan yang masuk lagi mendapat percakapan AI baru (riwayat tetap ada).")

    pdf.heading("5. Transkrip chat kasus")
    for x in cases:
        agent = (x.get("assigned") or "").split("@")[0] or "-"
        pdf.keep_with_next(40)
        pdf.para(f"{x['reference']} - {n[x['customer']]} - percakapan {x['conversation_status']} - agen {agent}"
                 + (f" - CSAT {x['csat'][0]}/5" if x.get("csat") else ""), size=10, style="B")
        rows = [[rel(m), role, text] for m, role, text in x["messages"]]
        pdf.grid(["Waktu", "Dari", "Pesan"], rows, [24, 18, 231], size=8)
        if x.get("note"):
            pdf.para(f"Catatan internal kasus: {x['note']}", size=8.5, color=MUTED, h=4.6)
        if x.get("risk"):
            pdf.para(f"Konteks risiko (hanya staf dengan izin risk:view): level {x['risk']['level']}, sinyal "
                     f"{', '.join(x['risk']['signals'])}", size=8.5, color=MUTED, h=4.6)
        pdf.ln(3)
    pdf.output(str(path))


BUILDERS = {"panduan-uji-coba": build_playbook, "data-transaksi": build_transactions, "data-crm": build_crm}


def build_data_docs(out_dir: Path, only: set[str] | None = None) -> bool:
    """Render the data sheets and check that every page has a text layer; returns False on a problem."""
    import pypdfium2 as pdfium

    out_dir.mkdir(parents=True, exist_ok=True)
    ok = True
    for name, build in BUILDERS.items():
        if only and name not in only:
            continue
        path = out_dir / f"{name}.pdf"
        build(path)
        doc = pdfium.PdfDocument(str(path))
        try:
            empty = []
            for i in range(len(doc)):
                tp = doc[i].get_textpage()
                if len(tp.get_text_range().strip()) < 40:
                    empty.append(i + 1)
                tp.close()
            pages = len(doc)
        finally:
            doc.close()
        status = "FAIL" if empty else "ok  "
        size = path.stat().st_size // 1024
        print(f"{status}  {path.relative_to(out_dir.parent.parent)} ({pages} halaman, {size} KB)")
        if empty:
            print(f"      - pages without text: {empty}")
            ok = False
    return ok
