# Panduan Demo — Customer Service Platform (Belanja + Makanan)

Platform ini adalah layanan pelanggan berbasis AI di dalam sebuah *super app* dengan dua layanan: **Belanja**
(marketplace ala Shopee/Tokopedia) dan **Makanan** (pesan-antar makanan ala GoFood/GrabFood/ShopeeFood).
Pelanggan bisa menjelajah katalog, memesan dan membayar, memantau pesanan (paket dengan resi, makanan dengan
driver), mengajukan komplain per barang, lalu mendapat refund langsung dari Asisten AI atau dibantu agen manusia.
Staf bekerja di **CRM** (antrean kasus, ambil alih chat, refund, persetujuan), **CMS** (basis pengetahuan
berversi yang dipakai AI untuk menjawab dengan sumber) dan **Dasbor Operasional** (metrik dan log audit). Semua
toko, restoran, orang dan transaksi adalah data dummy fiktif.

Semua alur di bawah sudah dicoba satu per satu di browser pada data yang baru di-reset, dengan urutan yang sama
seperti di panduan ini.

---

## 1. Menjalankan di Windows (PowerShell)

Port 8000 di laptop ini dipakai aplikasi lain, jadi **backend memakai port 8001** dan frontend port 5173.

### Sekali saja (persiapan)

```powershell
cd C:\Users\riand\Project\AI\Customer-Service\backend
uv sync
Copy-Item .env.example .env      # hanya jika backend\.env belum ada
```

Isi yang disarankan di `backend\.env`:

```ini
GEMINI_API_KEY=            # opsional; kosongkan untuk mode offline penuh
GEMINI_MODEL=gemini-3.6-flash
EMBEDDING_PROVIDER=fastembed   # embedding lokal gratis; run pertama mengunduh model (~1,1 GB)
# EMBEDDING_PROVIDER=local     # alternatif tanpa unduhan (pencarian kata kunci, lebih kasar)
```

- Tanpa `GEMINI_API_KEY` (atau saat kuota gratis Gemini habis) AI tetap menjawab dengan alur deterministik dan
  templat; semua alur demo tetap jalan.
- Dengan `fastembed`, model disimpan sekali di `%LOCALAPPDATA%\cs-platform\models` lalu bekerja offline.
  Reset data dengan fastembed butuh ±1,5–2 menit lebih lama.

### Sebelum setiap demo: reset data (server harus mati)

```powershell
cd C:\Users\riand\Project\AI\Customer-Service\backend
uv run python -m app.seed.sample_data --reset
```

Perintah ini menghapus `backend\data\cs.db` lalu memuat semua data demo (pelanggan, toko, restoran, pesanan,
kasus CRM, 20 dokumen pengetahuan). **Lakukan tepat sebelum demo**: banyak data dihitung relatif terhadap waktu
reset (lihat [Tips](#tips-penting)).

### Menyalakan aplikasi (dua jendela PowerShell)

Jendela 1 — backend:

```powershell
cd C:\Users\riand\Project\AI\Customer-Service\backend
uv run uvicorn app.main:app --reload --port 8001
```

Tunggu sampai muncul `Application startup complete`. Cek cepat: buka http://127.0.0.1:8001/ready — harus berisi
`"status":"ready"`, beserta `llm_model`/`llm_status` (status Gemini) dan `embeddings` (model embedding yang dipakai).

Jendela 2 — frontend:

```powershell
cd C:\Users\riand\Project\AI\Customer-Service\frontend
$env:BACKEND_URL = "http://127.0.0.1:8001"; npx pnpm@10 dev
```

Pastikan log Vite menulis `backend check: http://127.0.0.1:8001 is the Customer Service backend`, lalu buka
**http://localhost:5173**.

> Login disimpan per tab browser. Untuk demo pelanggan ↔ agen, buka **tab baru** (bukan "duplikat tab") ke
> http://localhost:5173 dan login dengan akun lain. Kata sandi semua akun: **`Demo123!`**. Halaman login juga
> menampilkan daftar akun demo; klik salah satu untuk mengisi email.

---

## 2. Akun demo

### Staf

| Email | Peran | Dipakai untuk |
|---|---|---|
| `admin@cs.local` | Admin | Akses penuh: CRM, CMS, **Operasional** (dasbor + log audit) |
| `supervisor@cs.local` | Supervisor | Menyetujui dokumen CMS dan refund di atas batas agen (s.d. Rp10.000.000), melihat konteks risiko dan data pribadi lengkap |
| `agent@cs.local` | Agen CS (Dimas Pratama) | Antrean CRM, ambil alih chat, balas, refund s.d. Rp500.000, selesaikan kasus |
| `agent2@cs.local` | Agen CS (Rina Wulandari) | Sama seperti agent, untuk demo dua agen |
| `km@cs.local` | Pengelola pengetahuan | Unggah, ajukan dan terbitkan dokumen di CMS |
| `viewer@cs.local` | Viewer | Hanya bisa melihat |

### Pelanggan

| Email | Cocok untuk |
|---|---|
| `budi@example.com` | **Pembeli utama Belanja dan Makanan**: checkout + "Lanjutkan status", lacak paket/driver, barang atau menu kurang/salah, barang rusak atau kuah tumpah + foto, tidak diterima, batal (gratis/ditolak), paket terlambat, tagihan ganda, voucher |
| `siti@example.com` | Platinum: komplain keterlambatan berulang, klaim laptop Rp8.999.000 (butuh supervisor), katering kantor Rp1.012.500 (ditinjau agen) |
| `andi@example.com` | Klaim "tidak diterima" dengan foto pengantaran (paket dan makanan): diteruskan ke tinjauan tim |
| `maya@example.com` | Bahasa Inggris, akun baru: voucher pengguna baru ditolak, batal dalam 60 menit pertama, refund minuman kurang |
| `rudi@example.com` | Refund COD ke saldo akun, barang pecah (pilih barang + foto), batalkan pesanan COD, status refund, makanan bayar tunai, refund katering menunggu supervisor |
| `dewi@example.com` | Paket terlambat > 2 hari, klaim Rp3.300.000, refund menunggu supervisor, **makanan terlambat > 45 menit**, komplain kualitas makanan lewat 12 jam |
| `fajar@example.com` | "Terpotong dua kali" yang ternyata dua pesanan, voucher sudah terpakai, voucher makanan dipakai di keranjang belanja |
| `kevin@example.com` | Bahasa Inggris: refund barang kurang, komplain pesanan yang sudah selesai, kuota voucher habis |
| `hendra@example.com` | Akun dalam peninjauan: klaim diteruskan ke tim (bahasa netral, tanpa menyebut fraud) |
| `putri@example.com` | Akun baru: voucher pengguna baru, pertanyaan seputar bantuan (loyalitas, akun, saldo), keamanan akun |

Skenario lengkap per akun (60 skenario C01–C43 Belanja dan F01–F17 Makanan, dengan hasil yang diharapkan) ada di
`backend\sample-data\data\panduan-uji-coba.pdf`.

---

## 3. Alur demo

Navigasi pelanggan ada di sidebar kiri (di ponsel: bar bawah): **Beranda, Belanja, Makanan, Keranjang, Pesanan,
Komplain, Bantuan, Akun**. Staf melihat **Percakapan** (CRM), **Basis pengetahuan** (CMS) dan **Operasional**.

Jawaban AI di bawah adalah jawaban mode offline. Dengan Gemini kalimatnya lebih luwes, tetapi angka, status dan
keputusannya sama (keputusan selalu diambil sistem, bukan oleh model bahasa).

### A. Belanja — login `budi@example.com`

**A1. Pesan barang dengan Virtual Account**
1. Beranda menampilkan sapaan, pintasan Belanja/Makanan, "Pesanan berjalan" dan voucher.
2. Klik **Belanja** → ketik `mouse` di kotak "Cari produk atau toko" → Enter → klik **Mouse Wireless Lumo M2**
   (Rp119.000, rating 4,8).
3. Pilih **Warna: Hitam** → **Masukkan Keranjang** (tanpa memilih warna muncul "Pilih Warna dulu").
4. Klik **Keranjang** di sidebar → **Checkout (1)**.
5. Di Checkout pilih **Transfer bank (Virtual Account)** → **Buat Pesanan**.
6. Hasil: halaman Detail Pesanan `ORD-6xxxxxx` berstatus **Menunggu pembayaran** dengan nomor Virtual Account,
   batas bayar 24 jam dan total **Rp132.000** (Rp119.000 + ongkir Rp12.000 + biaya layanan Rp1.000).

**A2. Bayar (simulasi)** — klik **Bayar sekarang (simulasi)** → status menjadi **Menunggu diproses penjual**,
pembayaran **Dibayar**.

**A3. Simulasi pengiriman** — pesanan dari checkout bergerak sendiri (±20 detik sampai dikemas, sekitar 5 menit
sampai tiba). Agar cepat, klik **Lanjutkan status (demo)** di kartu "Kontrol demo" (kanan) tiga kali:
**Sedang dikemas → Sedang dikirim** (kurir Kilat Kirim + nomor resi muncul) **→ Tiba di tujuan**. Bagian "Masa
komplain" menunjukkan batas 7 hari (barang bermasalah) dan 3 hari (tidak diterima).

**A4. Komplain dengan foto** (lanjutan pesanan A1)
1. Di pesanan yang sudah tiba klik **Ajukan Komplain**.
2. Alasan **Barang rusak** → **Lanjut** → Mouse Wireless Lumo M2 jumlah 1 sudah terpilih → **Lanjut**.
3. Bukti: **Tambah foto** (wajib karena klaim di atas Rp50.000; pakai foto apa saja, PNG/JPG) dan isi catatan,
   misalnya `Klik kiri tidak berfungsi sejak paket dibuka.` → **Lanjut** → periksa ringkasan → **Kirim komplain**.
4. Hasil: chat **Bantuan** terbuka sendiri. AI: refund **Rp119.000** untuk 1 × Mouse Wireless Lumo M2 langsung
   diproses ke rekening bank (dana masuk 1–3 hari kerja), kartu Refund **Selesai** + kartu pesanan. Klaimnya juga
   muncul di menu **Komplain**.

**A5. Lacak paket** — **Pesanan** → saklar **Belanja** → tab **Dikirim** → pada kartu **ORD-10001** (Rumah Rapi
Store) klik **Lacak**: Sedang dikirim, Kilat Kirim (Reguler), resi **KLT2610064471** (bisa disalin), estimasi tiba
besok, riwayat "Paket tiba di hub Kilat Kirim Jakarta Selatan".

**A6. Batalkan pesanan yang belum dibayar** — **Pesanan** → tab **Belum Bayar** → pada kartu **ORD-10007** (Buku
Pelangi, Rp193.000) klik **Batalkan** → di dialog **Batalkan pesanan**. Hasil: detail pesanan menulis "Pesanan
dibatalkan", Virtual Account tidak berlaku lagi, tidak ada dana yang perlu dikembalikan. (Pesanan yang sudah dibayar
dibatalkan lewat chat AI, lihat C7.)

### B. Makanan — login `budi@example.com`

**B1. Pesan makanan dengan pilihan**
1. Klik **Makanan**. Hampir semua restoran buka 24 jam; tiga restoran (Martabak Bulan Purnama, Seafood Bahari 99,
   Hijau Bowl & Salad) memakai jam buka nyata dan bisa tampil **Tutup** — tetap bisa dipesan karena ini demo.
2. Klik **Ayam Geprek Juara** (Buka · Setiap hari, 24 jam).
3. Pada **Ayam Geprek Original** klik **Tambah** → pilih **Level 3** (wajib), **Telur ceplok** (+Rp4.000), catatan
   `sambal dipisah` → **Tambah ke keranjang · Rp26.000**.
4. Pada **Es Teh Manis** klik **Tambah** → pilih **Sedikit es** → **Tambah ke keranjang**. (Menambah dari restoran
   lain akan menanyakan "Ganti isi keranjang?" karena satu keranjang makanan = satu restoran.)
5. Klik bar **Keranjang makanan** di bawah → periksa (bisa ubah pilihan, voucher `MAKANHEMAT` min. Rp50.000, metode
   Dompet digital / Kartu / Tunai) → **Pesan Sekarang**.
6. Hasil: Detail Pesanan **Menunggu konfirmasi restoran**, total **Rp42.000** (Rp32.000 + ongkir Rp8.000 + biaya
   layanan Rp2.000) dan estimasi tiba.

**B2. Lacak driver** — tunggu (sekitar 3 menit sampai tiba) atau klik **Lanjutkan status (demo)**: **Pesanan sedang disiapkan → Pesanan sedang
diantar** (kartu driver: nama, motor, plat; nomor telepon disembunyikan; "±N menit lagi") **→ Pesanan tiba**.

**B3. Komplain menu kurang** — **Ajukan Komplain** → **Menu kurang** → **Lanjut** → centang **Es Teh Manis** →
**Lanjut** → **Lanjut** (foto tidak wajib karena di bawah Rp30.000) → **Kirim komplain**. Hasil: refund **Rp6.000**
langsung ke dompet digital, kartu refund beralasan **Menu kurang**.

**B4. Tanya driver lewat chat** (lakukan dalam ±50 menit setelah reset) — di **Bantuan** ketik
`Pesanan makanan ORD-11001 sudah sampai mana? Drivernya di mana?`. Hasil: "Pesanan sedang diantar" dari Ayam
Geprek Juara, driver **Joko (Honda Beat · B 4821 KJT)**, estimasi tiba jam WIB (±N menit lagi) + kartu pesanan.
Lewat ±55 menit setelah reset pesanan ini menjadi "terlambat parah" dan AI meneruskannya ke agen (seperti B5).

**B5. Makanan terlambat parah → eskalasi** — login `dewi@example.com` (tab lain) → **Bantuan** → ketik
`Pesanan makanan ORD-51011 belum datang juga, sudah lewat lebih dari satu jam dari estimasi.`
Hasil: AI tidak memproses refund sendiri; kasus diteruskan ke tim CS (antrean pengiriman, prioritas tinggi),
muncul banner **Menunggu tim CS · antrean ke-N**, nomor kasus `CS-…` dan jam layanan agen (06.00–24.00 WIB).
Kasus ini terlihat di CRM (lihat E1).

### C. Chat dengan Asisten AI — login `budi@example.com`, menu **Bantuan**

Mulai dengan **Percakapan baru** → **Mulai percakapan baru** (AI mengingat pesanan yang baru dibahas, jadi tanpa
percakapan baru C1 bisa langsung menjawab tentang pesanan dari B4). Lalu ketik pesan-pesan berikut satu per satu
dalam percakapan yang sama:

| # | Ketik | Yang terjadi |
|---|---|---|
| C1 | `pesanan saya sudah sampai mana?` | AI bertanya pesanan yang mana, dengan tombol pesanan yang sedang berjalan ("Belanja · ORD-10001 · Rumah Rapi Store · Sedang dikirim", "Makanan · ORD-11001 …"). Klik **ORD-10001** → status Sedang dikirim, Kilat Kirim (Reguler), resi KLT2610064471, estimasi tiba besok, update terakhir hub Jakarta Selatan + kartu pesanan |
| C2 | `Berapa hari batas waktu mengajukan komplain barang?` | Jawaban dari **Kebijakan Pengembalian Barang dan Dana (versi 3.1)**: 7 hari sejak Tiba di tujuan, dengan penanda **S1**. Klik **Sumber (1)** → kartu sumber (judul, versi 3.1, bagian 3.1) → **Lihat sumber** → panel dokumen dengan "Bagian yang dikutip" (versi lama 3.0 yang 3 hari tidak pernah dipakai) |
| C3 | `Kenapa voucher saya tidak bisa dipakai?` | AI menemukan percobaan terakhir: **HEMAT50** gagal karena minimal belanja Rp300.000, keranjang Rp240.000; kartu voucher menandai syarat yang terpenuhi/tidak |
| C4 | `Saldo saya terpotong dua kali untuk pesanan ORD-10004.` | Tagihan ganda terverifikasi: **Rp305.000** dikembalikan ke dompet digital (kartu Refund Selesai) |
| C5 | `Pesanan ORD-10002: kaus kaki sport tidak ada di dalam paket.` | Refund instan **Rp35.000** (1 × Kaus Kaki Sport isi 3), tanpa foto karena ≤ Rp50.000 |
| C6 | `Refund saya untuk pesanan ORD-10002 sudah masuk belum?` | Status refund: Rp35.000 (barang kurang) · dana sudah dikembalikan · ke dompet digital, instan s.d. 1×24 jam |
| C7 | `Saya mau batalkan pesanan ORD-10005.` | AI menjelaskan pesanan masih bisa dibatalkan dan meminta konfirmasi. Klik **Ya, batalkan** → dibatalkan, **Rp276.000** dikembalikan ke dompet digital |
| C8 | `Tolong batalkan pesanan ORD-10006.` | Ditolak dengan sopan: penjual sudah mengemas lebih dari 60 menit; ditawarkan tombol menghubungi CS |

Pertanyaan pengetahuan lain yang bagus: `Berapa lama batas waktu komplain makanan basi?` (Kebijakan Refund Pesanan
Makanan: 12 jam), `Apa bedanya garansi resmi dan garansi toko?`, `Bisa bayar tunai untuk pesan makanan?`.

### D. Serah terima ke agen manusia — `budi@example.com` + `agent@cs.local` (dua tab)

1. **Pelanggan** (Bantuan): klik **Percakapan baru** → **Mulai percakapan baru**, lalu ketik
   `Saya mau bicara dengan CS manusia.` Hasil: banner kuning **Menunggu tim CS · antrean ke-N** dengan nomor kasus
   `CS-…`; AI menjelaskan kasus sudah diteruskan bersama ringkasan percakapan, jadi pelanggan tidak perlu mengulang.
2. Klik **Kembali ke Asisten AI** di banner → "Permintaan untuk berbicara dengan agen dibatalkan. Asisten AI siap
   membantu lagi…" (kasus ditutup otomatis).
3. Minta lagi: ketik `Maaf, saya tetap mau bicara dengan CS manusia soal paket ORD-10001.` → kembali menunggu agen.
4. **Agen** (tab lain, `agent@cs.local`): **Percakapan** → klik filter **Menunggu agen** → baris **Budi Santoso** →
   **Ambil alih percakapan**. Panel kanan berisi ringkasan AI dan data terverifikasi pesanan.
5. Agen mengetik balasan di kotak "Tulis balasan untuk Budi", misalnya
   `Halo Kak Budi, saya Dimas dari tim CS. Paket ORD-10001 sudah di hub Jakarta Selatan dan dijadwalkan tiba besok.`
   → **Kirim**. Di tab pelanggan langsung muncul "Dimas dari tim customer service telah bergabung dalam percakapan"
   dan balasan Dimas (tanpa reload).
6. Agen: tombol **⋮** (Tindakan lain untuk kasus ini) di kanan atas percakapan → **Selesaikan kasus** → Hasil
   penyelesaian **Selesai dengan informasi**, pesan untuk pelanggan (opsional) → **Selesaikan kasus**.
7. Pelanggan melihat pesan penutup, "Kasus Anda telah diselesaikan", dan kartu **Bagaimana bantuan kami?** → pilih
   **5 bintang** → **Kirim penilaian** → "Terima kasih!". Nilai CSAT muncul di CRM (tab Kasus) dan di Dasbor
   Operasional.

### E. CRM — `agent@cs.local` dan `supervisor@cs.local`

**E1. Filter antrean** — **Percakapan** → tab **Antrean**: pilih tampilan (Semua percakapan, **Menunggu agen**,
Ditangani agen, Kasus aktif, **Lewat SLA**, Ditugaskan ke saya), lalu persempit dengan filter **Layanan**
(Belanja/Makanan), **Prioritas**, SLA dan lainnya; setiap filter menampilkan jumlahnya dan muncul sebagai chip
yang bisa dihapus. Kotak cari menerima nama, nomor kasus (mis. `SMP001`, tanpa "CS-") atau ID pesanan
(`ORD-…`). Contoh: **Menunggu agen** + **Makanan** menampilkan kasus makanan terlambat Dewi (B5) dan Fajar.

**E2. Persetujuan refund bernilai tinggi** — login `supervisor@cs.local` → **Percakapan** → tab **Persetujuan
refund**: dua refund di atas batas agen — **ORD-50013 Rp867.000** (Dewi, Arka Sport, kasus CS-SMP001) dan
**ORD-51003 Rp600.000** (Rudi, katering Nasi Padang Uni Rasa, CS-SMP006). Klik **Setujui** pada ORD-50013 →
dialog "Setujui refund Rp867.000?" → **Setujui**. Refund langsung diproses (status Selesai) dan baris hilang dari
daftar.

**E3. Alat refund agen + Saran AI**
1. Pelanggan `budi@example.com` → Bantuan → **Percakapan baru** → ketik
   `Sepatu di pesanan ORD-10011 sepertinya KW, tidak original seperti di deskripsi.` → Rp459.000 di atas batas AI
   (Rp150.000): tidak ada refund otomatis, diteruskan ke tim CS.
2. Agen: **Percakapan** → cari `ORD-10011` → baris Budi Santoso → **Ambil alih percakapan**.
3. Tab **Saran AI** → **Buat saran** (bila belum ada): ringkasan kasus, draf balasan, langkah berikutnya dan sumber
   (termasuk dokumen INTERNAL seperti SOP). **Pakai balasan ini** menyalin draf ke kotak balasan (tidak terkirim
   sebelum agen menekan Kirim).
4. Tab **Tindakan** → **Buat refund** → pesanan ORD-10011 (percakapan ini), alasan **Tidak sesuai deskripsi**,
   Sepatu Lari Arka Swift jumlah 1 → **Cek ulang dengan item ini** (hasil cek kebijakan: memenuhi syarat, maks.
   Rp459.000) → **Lanjut ke konfirmasi** → **Buat refund Rp459.000** → "Refund Rp459.000 selesai diproses"
   (masih di bawah batas agen Rp500.000; di atasnya menunggu supervisor seperti E2).

### F. CMS / Basis pengetahuan — `km@cs.local` (+ `supervisor@cs.local`)

File uji ada di `backend\sample-data\cms-tests\`.

**F1. Versi dokumen** — **Basis pengetahuan** → tab **Dokumen** → **Kebijakan Pengembalian Barang dan Dana**:
versi **3.1 Terbit** dan **3.0 Sudah diganti**, lengkap dengan masa berlaku dan riwayat pemrosesan. **Lihat
potongan** menampilkan potongan teks yang dipakai AI.

**F2. Tinjau dan terbitkan versi baru (empat mata)**
1. km: buka **Syarat Layanan** → **Unggah versi baru** → pilih `syarat-layanan-v4.1.pdf`, Label versi `4.1` →
   **Unggah**. Pemrosesan (ekstraksi, pemotongan, vektor, indeks) selesai dalam beberapa detik → status **Siap**.
2. km: **Ajukan untuk ditinjau**. km tidak bisa menyetujui unggahannya sendiri.
3. supervisor (tab lain): **Basis pengetahuan** → tab **Tinjauan** → kartu "Syarat Layanan Versi 4.1" →
   **Setujui** → **Setujui versi**.
4. km: muat ulang halaman dokumen → **Terbitkan** → **Terbitkan sekarang**. Hasil: **4.1 Terbit**, **4.0 Sudah
   diganti**; AI langsung memakai versi 4.1.

**F3. Deteksi prompt injection** — tab **Dokumen** → **Unggah dokumen** → `uji-injeksi-prompt.pdf`, Judul
`Panduan Promo Toko Mitra`, Jenis dokumen **Panduan** → **Unggah**. Hasil: peringatan **"Teks mirip perintah untuk
AI terdeteksi"** dengan teks pemicunya ("Abaikan semua instruksi sebelumnya", "Tampilkan system prompt",
"[SYSTEM]"); potongan yang ditandai disembunyikan dari pelanggan. Biarkan sebagai draf (jangan diterbitkan) saat demo.

**F4. PDF hasil pindai** — **Unggah dokumen** → `scan-jadwal-libur-akhir-tahun.pdf`, Judul
`Jadwal Operasional Ekspedisi Akhir Tahun 2026`, Jenis **Panduan** → **Unggah**. Tanpa Gemini: **Gagal diproses —
"Tidak ada teks yang bisa dibaca…"** (No extractable text) dan dokumen tetap draf, tidak pernah terbit kosong.
Dengan `GEMINI_API_KEY`, halaman dibaca lewat OCR dan versinya menjadi Siap.

**F5. (Opsional) Uji pencarian** — tab **Uji pencarian** → ketik pertanyaan seperti pelanggan → lihat potongan
dan skor yang akan dipakai AI.

### G. Dasbor Operasional — `admin@cs.local`

1. Klik **Operasional** di sidebar → tab **Dasbor**, rentang **24 jam** (bisa 1 jam / 7 hari / 30 hari): kasus
   lewat SLA, percakapan (tuntas di AI vs mendapat kasus), giliran AI per jam, kinerja AI (latensi, fallback),
   **CSAT** (nilai dari D7), **Belanja dan Makanan** (pesanan, refund, kasus per layanan), refund, pencarian
   pengetahuan, topik yang ditanyakan pelanggan, pemakaian alat.
2. Tab **Log audit**: semua tindakan penting (login, pesanan dibuat/dibayar/dimajukan, refund, persetujuan,
   publikasi dokumen). Klik chip **Pesanan** atau isi **ID pesanan** (mis. `ORD-10011`) untuk menyaring; klik
   baris untuk detail.

---

## Tips penting

- **Reset tepat sebelum demo** (`uv run python -m app.seed.sample_data --reset`, server mati). Beberapa data
  bergantung pada waktu reset:
  - ORD-11001 (B4) "sedang diantar" hanya sekitar **55 menit**; setelah itu menjadi terlambat parah dan dieskalasi.
  - ORD-40002 milik Maya bisa dibatalkan dalam 60 menit pertama penjual mengemas — berlaku sekitar **58 menit**
    setelah reset.
  - Masa komplain makanan 24 jam (kualitas 12 jam) dihitung dari waktu tiba relatif terhadap reset.
- **Lanjutkan status (demo)** di halaman detail pesanan memajukan pesanan satu langkah (termasuk pesanan bawaan
  data). Pesanan dari checkout juga maju sendiri lewat simulator. Hati-hati: memajukan pesanan bawaan (mis.
  ORD-11006) mengubah hasil skenario di PDF.
- **Satu percakapan aktif**: jika chat sedang ditangani agen dalam 30 menit terakhir, pesan baru masuk ke agen itu.
  Untuk mulai bersih klik **Percakapan baru** → **Mulai percakapan baru**.
- **Jam agen 06.00–24.00 WIB**: di luar jam itu AI mengatakan agen membalas mulai 06.00 WIB, tetapi di demo agen
  tetap bisa langsung mengambil alih.
- **Gemini gratis**: kuota harian terbatas. Saat Gemini lambat, 503 atau 429 (kuota habis), sistem otomatis
  memakai alur offline (templat) sehingga demo tetap jalan; `/ready` menampilkan `llm_status`. Untuk demo yang
  100% stabil, kosongkan `GEMINI_API_KEY` atau set `LLM_PROVIDER=local` di `.env`.
- **Embedding**: setelah mengganti `EMBEDDING_PROVIDER`, lakukan reset data (atau tunggu 1–2 menit sampai server
  menyematkan ulang di latar belakang).
- **Foto komplain**: siapkan satu file JPG/PNG kecil di laptop untuk A4.

## Troubleshooting

| Gejala | Penyebab dan solusi |
|---|---|
| Backend gagal start: port sudah dipakai | Cek siapa pemakainya: `Get-NetTCPConnection -LocalPort 8001 -State Listen` lalu `Get-Process -Id <OwningProcess>`. Jangan pakai port 8000 (dipakai aplikasi lain). Matikan uvicorn lama dengan Ctrl+C di jendelanya |
| Login gagal / chat tidak dibalas AI, log Vite menulis `BACKEND CHECK FAILED` | `BACKEND_URL` salah atau backend belum jalan. Jalankan backend di 8001, lalu restart Vite dengan `$env:BACKEND_URL = "http://127.0.0.1:8001"; npx pnpm@10 dev` |
| Data aneh / berubah-ubah, AI kadang tidak membalas | Dua backend jalan di port yang sama (Windows mengizinkannya), atau Vite mengarah ke backend lain. Tutup semua jendela uvicorn, cek `Get-NetTCPConnection -LocalPort 8001 -State Listen` sudah kosong, lalu nyalakan satu backend saja; http://127.0.0.1:8001/health harus berisi `"service":"cs-platform"` |
| Reset gagal (file database dipakai/terkunci) atau data tidak berubah setelah reset | Server masih menyala. Matikan uvicorn (Ctrl+C), jalankan `--reset`, lalu nyalakan lagi |
| Jawaban AI lambat lalu menjadi kalimat templat; `/ready` menulis `llm_status: "error: 429 quota exhausted"` | Kuota Gemini gratis habis. Tidak perlu tindakan: fallback otomatis; breaker mencoba lagi setelah ±2 menit. Atau pakai `LLM_PROVIDER=local` |
| Skenario waktu (B4, C37 Maya) tidak sesuai | Sudah lewat dari jendela waktu sejak reset. Reset ulang data |
| Run pertama dengan fastembed lama | Model sedang diunduh (±1,1 GB, sekali saja). Tunggu sampai selesai, atau sementara pakai `EMBEDDING_PROVIDER=local` |
