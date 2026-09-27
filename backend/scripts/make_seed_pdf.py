"""Regenerates app/seed/knowledge/syarat-layanan.pdf (a multi-page PDF with a real text layer).

Run: uv run python scripts/make_seed_pdf.py
"""

from pathlib import Path

from fpdf import FPDF

SECTIONS = [
    ("1. Ketentuan Umum", [
        "Syarat Layanan ini mengatur penggunaan aplikasi pemesanan makanan dan belanja oleh pelanggan. Dengan "
        "menggunakan aplikasi, pelanggan menyetujui Syarat Layanan ini beserta kebijakan terkait, termasuk "
        "Kebijakan Refund, Kebijakan Pengiriman, dan Kebijakan Pembatalan Pesanan.",
        "Kami dapat memperbarui Syarat Layanan ini. Versi terbaru selalu tersedia di aplikasi dan berlaku sejak "
        "tanggal efektif yang tercantum.",
    ]),
    ("2. Akun Pelanggan", [
        "Pelanggan bertanggung jawab menjaga kerahasiaan kata sandi dan kode OTP. Kami tidak pernah meminta kode "
        "OTP melalui telepon, pesan, atau media sosial.",
        "Kami dapat membatasi atau menangguhkan akun yang terindikasi melanggar Syarat Layanan, termasuk "
        "penyalahgunaan promosi atau klaim.",
    ]),
    ("3. Pesanan dan Harga", [
        "Harga menu ditentukan oleh merchant. Total pembayaran terdiri dari subtotal, ongkos kirim, biaya layanan, "
        "dan potongan voucher jika ada.",
        "Pesanan dianggap sah setelah pembayaran berhasil atau, untuk COD, setelah pesanan dikonfirmasi merchant.",
    ]),
    ("4. Pembayaran", [
        "Pembayaran dapat dilakukan melalui saldo e-wallet, kartu, transfer bank virtual account, atau bayar di "
        "tempat untuk wilayah tertentu. Tagihan ganda yang terverifikasi dikembalikan penuh.",
    ]),
    ("5. Keluhan dan Penyelesaian", [
        "Keluhan dapat disampaikan melalui fitur customer service di aplikasi. Asisten AI menangani pertanyaan umum "
        "dan kasus sederhana; kasus kompleks diteruskan kepada agen customer service.",
        "Keputusan atas klaim refund mengikuti Kebijakan Refund yang berlaku pada saat klaim diajukan.",
    ]),
    ("6. Batasan Tanggung Jawab", [
        "Kami tidak bertanggung jawab atas kerugian tidak langsung akibat keterlambatan yang disebabkan oleh "
        "keadaan di luar kendali wajar, seperti cuaca ekstrem atau gangguan jaringan.",
    ]),
]


def main() -> None:
    pdf = FPDF(format="A4")
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.set_title("Syarat Layanan")
    for i, (heading, paragraphs) in enumerate(SECTIONS):
        if i % 2 == 0:
            pdf.add_page()
            if i == 0:
                pdf.set_font("Helvetica", "B", 18)
                pdf.cell(0, 12, "Syarat Layanan", new_x="LMARGIN", new_y="NEXT")
                pdf.set_font("Helvetica", "", 10)
                pdf.cell(0, 8, "Versi 4.0 - berlaku sejak 1 Januari 2026", new_x="LMARGIN", new_y="NEXT")
                pdf.ln(4)
        pdf.set_font("Helvetica", "B", 13)
        pdf.cell(0, 10, heading, new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", "", 11)
        for p in paragraphs:
            pdf.multi_cell(0, 6, p)
            pdf.ln(2)
    out = Path(__file__).resolve().parent.parent / "app" / "seed" / "knowledge" / "syarat-layanan.pdf"
    pdf.output(str(out))
    print(f"wrote {out} ({out.stat().st_size} bytes, {pdf.page} pages)")


if __name__ == "__main__":
    main()
