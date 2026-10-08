"""Regenerates app/seed/knowledge/syarat-layanan.pdf (Syarat Layanan v4.0, a multi-page PDF with a real text layer).

The file is read back through the real extractor (``app.rag.extract``) to check that every section heading is
detected and that the document chunks cleanly, the same check ``make_sample_pdfs.py`` runs on the sample pack.

Run: uv run python scripts/make_seed_pdf.py
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from fpdf import FPDF

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
OUT = BACKEND / "app" / "seed" / "knowledge" / "syarat-layanan.pdf"

TITLE = "Syarat Layanan"
META = "Versi 4.0, berlaku sejak 1 Januari 2026."
SECTIONS = [
    ("1. Ketentuan Umum", [
        ("Syarat Layanan ini mengatur penggunaan aplikasi kami oleh pelanggan, baik untuk berbelanja barang dari toko "
         "di layanan Belanja maupun memesan makanan dari restoran mitra di layanan Makanan, mulai dari mencari produk "
         "atau menu, memesan, membayar, menerima pesanan, hingga menggunakan layanan customer service. Dengan "
         "menggunakan aplikasi, Anda menyetujui Syarat Layanan ini beserta kebijakan terkait, yaitu Kebijakan "
         "Pengembalian Barang dan Dana, Kebijakan Pengiriman, Kebijakan Pembatalan Pesanan, kebijakan pesanan "
         "makanan, dan Syarat dan Ketentuan Voucher."),
        ("Kami dapat memperbarui Syarat Layanan ini. Versi terbaru selalu tersedia di aplikasi dan berlaku sejak "
         "tanggal efektif yang tercantum."),
    ]),
    ("2. Akun Pengguna", [
        ("Satu akun dipakai untuk layanan Belanja dan layanan Makanan. Anda bertanggung jawab menjaga kerahasiaan "
         "kata sandi dan kode OTP akun Anda. Kami tidak pernah meminta kode OTP, kata sandi, atau PIN melalui "
         "telepon, pesan, atau media sosial."),
        ("Kami dapat membatasi atau menangguhkan akun yang terindikasi melanggar Syarat Layanan, termasuk "
         "penyalahgunaan voucher, promosi, atau komplain."),
    ]),
    ("3. Peran Aplikasi, Penjual, Restoran, dan Mitra Pengiriman", [
        ("Kami menyediakan platform yang mempertemukan pelanggan dengan toko dan restoran mitra. Penjual bertanggung "
         "jawab atas keakuratan deskripsi produk, harga, stok, kualitas barang, dan garansi toko. Restoran "
         "bertanggung jawab atas menu, harga menu, kualitas dan keamanan makanan, serta informasi halal dan alergen. "
         "Paket dikirim oleh ekspedisi mitra yang Anda pilih saat checkout, sedangkan pesanan makanan diantar oleh "
         "driver mitra."),
        ("Pembayaran Anda disimpan oleh aplikasi dan baru diteruskan kepada penjual atau restoran setelah pesanan "
         "berstatus Selesai. Dengan cara ini, dana untuk komplain yang disetujui dapat dikembalikan kepada Anda."),
    ]),
    ("4. Pesanan, Harga, dan Biaya", [
        ("Harga barang ditetapkan oleh penjual, dan harga menu ditetapkan oleh restoran. Total pembayaran terdiri "
         "dari subtotal, ongkos kirim, dan biaya layanan, dikurangi potongan voucher dan potongan ongkos kirim jika "
         "ada. Biaya layanan sebesar Rp1.000 untuk setiap pesanan Belanja dan Rp2.000 untuk setiap pesanan Makanan."),
        ("Pesanan dianggap sah setelah pembayaran berhasil atau, untuk pesanan bayar di tempat (COD atau tunai), "
         "setelah pesanan dikonfirmasi. Barang dari toko yang berbeda diproses sebagai pesanan terpisah, dan satu "
         "pesanan makanan hanya berisi menu dari satu restoran."),
    ]),
    ("5. Pembayaran", [
        ("Pesanan Belanja dapat dibayar melalui transfer bank virtual account, e-wallet, kartu kredit atau debit, dan "
         "bayar di tempat untuk pesanan yang memenuhi syarat. Pesanan Makanan dapat dibayar dengan e-wallet, kartu "
         "kredit atau debit, atau tunai kepada driver. Pesanan virtual account yang tidak dibayar dalam 24 jam "
         "dibatalkan otomatis."),
        "Tagihan ganda yang terverifikasi dikembalikan penuh ke metode pembayaran asal.",
    ]),
    ("6. Pengiriman dan Pengantaran", [
        ("Estimasi tiba merupakan perkiraan dan bukan jaminan waktu tiba. Ketentuan nomor resi, keterlambatan, "
         "paket hilang, dan bukti pengantaran paket diatur dalam Kebijakan Pengiriman, sedangkan pengantaran "
         "pesanan makanan oleh driver diatur dalam Kebijakan Pengantaran Makanan."),
    ]),
    ("7. Komplain dan Pengembalian Dana", [
        ("Komplain atas barang atau makanan yang diterima diajukan melalui halaman pesanan atau fitur customer "
         "service di aplikasi, sesuai batas waktu dalam Kebijakan Pengembalian Barang dan Dana untuk pesanan Belanja "
         "dan Kebijakan Refund Pesanan Makanan untuk pesanan Makanan. Asisten AI menangani pertanyaan umum dan kasus "
         "sederhana, sedangkan kasus kompleks diteruskan kepada agen customer service."),
        "Keputusan atas komplain mengikuti kebijakan yang berlaku pada saat komplain diajukan.",
    ]),
    ("8. Larangan Penggunaan", [
        ("Anda dilarang membuat pesanan fiktif, menulis ulasan yang tidak jujur, memakai beberapa akun untuk "
         "memperoleh voucher berulang kali, atau mengajukan komplain yang tidak sesuai kejadian sebenarnya. "
         "Pelanggaran dapat berakibat pembatalan voucher, penolakan komplain, serta pembatasan atau penangguhan "
         "akun."),
    ]),
    ("9. Batasan Tanggung Jawab", [
        ("Kami tidak bertanggung jawab atas kerugian tidak langsung akibat keterlambatan yang disebabkan keadaan di "
         "luar kendali wajar, seperti bencana alam atau gangguan jaringan. Batasan ini tidak mengurangi hak Anda "
         "atas refund atau pembatalan sesuai kebijakan yang berlaku."),
    ]),
]


def build() -> bytes:
    pdf = FPDF(format="A4")
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.set_title(TITLE)
    for i, (heading, paragraphs) in enumerate(SECTIONS):
        if i % 2 == 0:  # two sections per page, so the document spans several pages
            pdf.add_page()
            if i == 0:
                pdf.set_font("Helvetica", "B", 18)
                pdf.cell(0, 12, TITLE, new_x="LMARGIN", new_y="NEXT")
                pdf.set_font("Helvetica", "", 10)
                pdf.cell(0, 8, META, new_x="LMARGIN", new_y="NEXT")
                pdf.ln(4)
        pdf.set_font("Helvetica", "B", 13)
        pdf.cell(0, 10, heading, new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", "", 11)
        for p in paragraphs:
            pdf.multi_cell(0, 6, p, new_x="LMARGIN", new_y="NEXT")
            pdf.ln(2)
    return bytes(pdf.output())


def check(data: bytes) -> list[str]:
    """Read the PDF back like the ingestion pipeline does: headings detected, text layer present, >= 3 chunks."""
    from app.llm.ocr import NoOCR
    from app.rag.chunking import chunk_blocks
    from app.rag.extract import extract_pdf

    doc = asyncio.run(extract_pdf(data, NoOCR()))
    problems: list[str] = []
    found = [b.text for b in doc.blocks if b.kind == "heading"]
    expected = [heading for heading, _ in SECTIONS]
    if found != expected:
        missing = [h for h in expected if h not in found]
        extra = [h for h in found if h not in expected]
        problems.append(f"headings differ (missing {missing}, misread {extra})")
    if doc.warnings:
        problems.append(f"extraction warnings: {doc.warnings}")
    chunks = chunk_blocks(doc.blocks)
    if len(chunks) < 3:
        problems.append(f"only {len(chunks)} chunks")
    return problems


def main() -> None:
    data = build()
    problems = check(data)
    OUT.write_bytes(data)
    print(f"{'FAIL' if problems else 'ok  '}  wrote {OUT.relative_to(BACKEND)} ({len(data)} bytes)")
    for p in problems:
        print(f"      - {p}")
    if problems:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
