# Panduan Kerja Agen Customer Service

Dokumen internal. Versi 1.0, berlaku sejak 1 September 2026. Tidak untuk dibagikan kepada pelanggan.

Panduan ini menjelaskan wewenang, antrean, target waktu, dan cara menangani kasus layanan Belanja dan layanan Makanan yang diteruskan asisten AI kepada agen dan supervisor di panel CRM. Gunakan panduan ini bersama SOP Sengketa Pengiriman dan Pengembalian, Kebijakan Pengembalian Barang dan Dana, Kebijakan Refund Pesanan Makanan, Kebijakan Pengantaran Makanan, Kebijakan Pembatalan Pesanan Makanan, dan Syarat dan Ketentuan Voucher.

## 1. Peran dan wewenang

Wewenang setiap peran staf diatur oleh sistem dan tidak dapat diubah dari panel CRM.

- Agen (peran CUSTOMER_SERVICE_AGENT) membaca data CRM, membalas pelanggan, mengambil alih percakapan, menyelesaikan kasus, membatalkan pesanan, dan membuat refund.
- Supervisor (peran SUPERVISOR) memiliki wewenang agen, ditambah menyetujui refund, memberikan kompensasi, melakukan override keputusan komplain dan pembatalan, menugaskan percakapan, melihat data pribadi lengkap dan konteks risiko, serta menyetujui dokumen pengetahuan.
- Admin (peran ADMIN) memiliki seluruh wewenang staf, dengan batas persetujuan refund yang sama dengan supervisor.
- Knowledge manager (peran KNOWLEDGE_MANAGER) mengelola dokumen pengetahuan dan set aturan kebijakan.
- Viewer (peran VIEWER) hanya dapat membaca data.

Aturan empat mata berlaku: staf yang mengunggah dokumen pengetahuan, membuat set aturan kebijakan, atau mengajukan refund tidak dapat menyetujuinya sendiri. Tindakan di luar wewenang peran Anda dieskalasikan kepada supervisor dengan catatan alasan.

## 2. Batas wewenang refund dan kompensasi

Batas refund yang dapat diproses setiap peran, untuk layanan Belanja maupun Makanan:

- Asisten AI menyetujui refund otomatis hanya jika klaim lolos mesin kebijakan dan penilaian risiko, dengan batas per klaim Rp150.000 untuk pesanan Belanja dan Rp75.000 untuk pesanan Makanan.
- Agen memproses refund langsung hingga Rp500.000. Refund di atas nilai tersebut berstatus PENDING_APPROVAL dan menunggu persetujuan supervisor.
- Supervisor dan admin dapat menyetujui refund hingga Rp10.000.000.
- Pesanan Belanja dengan total Rp2.000.000 atau lebih dan pesanan Makanan dengan total Rp500.000 atau lebih, misalnya pesanan katering, selalu ditinjau manusia, berapa pun nilai klaimnya.
- Asisten AI mengembalikan tagihan ganda terverifikasi hingga Rp2.000.000; di atas nilai tersebut kasus masuk antrean payment.

Agen hanya dapat membuat refund untuk klaim yang layak menurut mesin kebijakan. Klaim yang ditolak kebijakan, misalnya di luar batas waktu 7 hari untuk barang atau 12 dan 24 jam untuk makanan, hanya dapat diputuskan ulang oleh supervisor melalui override. Refund untuk kasus di antrean fraud_review hanya dibuat oleh supervisor. Kompensasi Rp1.000-Rp200.000 per kasus hanya dapat diberikan oleh supervisor dan admin.

## 3. Antrean kasus

Setiap kasus yang diteruskan kepada tim customer service masuk ke salah satu antrean berikut:

- general: pertanyaan umum dan permintaan agen tanpa topik khusus.
- refund: komplain barang atau makanan yang salah, kurang, rusak, tumpah, atau tidak sesuai deskripsi.
- delivery: paket tidak diterima, paket terlambat, paket hilang, serta pesanan makanan yang tidak diterima atau terlambat parah.
- payment: tagihan ganda dan kendala pembayaran.
- voucher: voucher yang tidak dapat dipakai.
- fraud_review: klaim dengan penilaian risiko tinggi.
- account_security: dugaan pengambilalihan akun.
- complaints: keluhan berulang yang belum terselesaikan.
- legal_safety: keselamatan produk, insiden, dan masalah hukum.

Kasus di antrean fraud_review, account_security, legal_safety, dan payment harus diselesaikan manusia dan tidak dapat dikembalikan ke asisten AI. Setiap kasus menampilkan layanan pesanannya, Belanja atau Makanan; gunakan filter layanan di antrean CRM untuk memisahkan kasus makanan, yang perlu ditangani lebih cepat.

## 4. Prioritas dan target SLA

### 4.1 Target SLA

Target SLA dihitung sejak kasus dibuat: prioritas mendesak 15 menit, tinggi 60 menit, sedang 4 jam, dan rendah 24 jam. Kasus aktif yang melewati target SLA ditandai terlambat di panel CRM, sedangkan kasus yang mendekati batas ditandai segera jatuh tempo.

Target SLA berjalan 24 jam sehari, sehingga kasus yang masuk pada malam hari dapat sudah terlambat saat shift pagi dimulai. Kasus mendesak ditangani 24 jam, sedangkan kasus lain ditangani pada jam operasional agen, yaitu pukul 06.00-24.00 WIB. Untuk prioritas yang sama, dahulukan kasus pesanan makanan yang masih berjalan, lalu pelanggan Platinum sesuai Program Loyalitas Member. Untuk pesanan makanan yang terlambat parah, kirim balasan pertama dalam 15 menit walaupun target SLA prioritas tinggi adalah 60 menit, karena makanan masih dalam perjalanan.

### 4.2 Penetapan antrean dan prioritas

Asisten AI menetapkan antrean dan prioritas secara otomatis untuk alur berikut:

- Keselamatan, keamanan pangan, atau hukum masuk legal_safety dengan prioritas mendesak.
- Pengambilalihan akun masuk account_security dengan prioritas mendesak.
- Keluhan berulang masuk complaints dengan prioritas tinggi.
- Komplain yang perlu ditinjau masuk refund atau delivery, dengan prioritas tinggi jika nilai klaim melebihi batas persetujuan otomatis asisten AI, pesanannya bernilai tinggi, atau risikonya tinggi.
- Klaim berisiko tinggi masuk fraud_review dengan prioritas tinggi.
- Paket yang belum tiba lebih dari 48 jam setelah estimasi tiba masuk delivery dengan prioritas tinggi.
- Pesanan makanan yang belum tiba 45 menit atau lebih setelah estimasi tiba masuk delivery dengan prioritas tinggi.
- Tagihan ganda yang tidak dapat dikembalikan otomatis masuk payment dengan prioritas tinggi.
- Permintaan berbicara dengan agen masuk antrean topik sebelumnya dengan prioritas sedang.
- Tiket tindak lanjut berprioritas rendah.

Periksa kembali antrean dan prioritas kasus di luar alur tersebut, lalu ubah melalui tindakan eskalasi jika perlu.

## 5. Mengambil alih dan mengembalikan percakapan

Setiap kasus dilengkapi ringkasan AI berisi masalah, klaim pelanggan, fakta terverifikasi, tindakan yang sudah dilakukan, dan langkah yang disarankan. Baca ringkasan dan riwayat percakapan agar pelanggan tidak perlu mengulang ceritanya.

- Ambil alih percakapan sebelum membalas; pelanggan menerima pesan bahwa Anda telah bergabung.
- Percakapan yang ditugaskan kepada agen lain hanya dapat dipindahkan oleh supervisor.
- Gunakan tindakan minta informasi saat menunggu foto atau data dari pelanggan.

Percakapan dapat dikembalikan ke asisten AI jika kasus tidak lagi memerlukan agen, dan kasus ditutup dengan kode RETURNED_TO_AI. Selama menunggu agen, pelanggan juga dapat menekan Kembali ke Asisten AI untuk antrean selain fraud_review, account_security, legal_safety, dan payment; kasus tersebut tertutup dengan kode CUSTOMER_RETURNED_TO_AI.

## 6. Penanganan per jenis kasus

### 6.1 Paket ditandai tiba tetapi tidak diterima

Laporan paket tidak diterima diajukan paling lambat 3 hari sejak status Tiba di tujuan. Periksa foto pengantaran, nama penerima, dan jarak titik pengantaran dari alamat, hubungi hotline ekspedisi, dan minta pelanggan memeriksa keluarga, tetangga, atau pos keamanan. Jika bukti pengantaran lemah, yaitu tanpa foto atau foto diambil lebih dari 60 meter dari alamat dan penerima tidak terkonfirmasi, refund penuh sebesar total pesanan dapat diberikan.

Pelanggan dengan dua atau lebih laporan paket tidak diterima dalam 90 hari memerlukan peninjauan tambahan. Jika kasus pelanggan seperti ini masih berada di antrean delivery atau refund, eskalasikan ke fraud_review dengan catatan alasan.

### 6.2 Barang salah, kurang, rusak, atau tidak sesuai deskripsi

Komplain barang diajukan paling lambat 7 hari sejak paket tiba. Refund sebesar harga satuan dikalikan jumlah yang diklaim, tanpa ongkos kirim dan biaya layanan. Satu pesanan dapat menerima hingga 3 klaim, dan jumlah yang diklaim tidak boleh melebihi jumlah dibeli dikurangi jumlah yang sudah diklaim.

Klaim di atas Rp50.000 wajib disertai foto atau tangkapan layar video unboxing. Panel CRM tidak memblokir refund tanpa foto, sehingga pastikan foto sudah ada di percakapan. Untuk dugaan barang tidak original, libatkan penjual dan minta foto label, nomor seri, atau IMEI sebelum memutuskan.

### 6.3 Paket terlambat dan paket hilang

Paket yang belum tiba lebih dari 48 jam setelah estimasi tiba masuk antrean delivery dengan prioritas tinggi. Buka investigasi melalui hotline ekspedisi dengan nomor resi dan sampaikan perkembangannya kepada pelanggan. Investigasi diselesaikan paling lambat 3 hari kerja.

Jika paket dinyatakan hilang, buat refund penuh sebesar total pesanan. Jika paket akhirnya tiba terlambat, supervisor dapat memberikan kompensasi ongkos kirim sesuai pedoman kompensasi.

### 6.4 Tagihan ganda

Sistem menandai tagihan ganda sebagai terverifikasi jika ada dua pembayaran berhasil untuk pesanan yang sama dengan nominal yang sama dalam rentang 15 menit. Gunakan tindakan verifikasi tagihan ganda sebelum mengembalikan dana. Dua pesanan berbeda dengan nominal sama bukan tagihan ganda.

Tindakan pengembalian tagihan ganda oleh agen langsung diproses berapa pun nominalnya. Karena itu, minta persetujuan supervisor sebelum mengembalikan tagihan ganda di atas Rp500.000 atau pada kasus di antrean fraud_review. Dana yang tertahan setelah pembayaran gagal kembali otomatis dalam 1x24 jam dan tidak memerlukan refund.

### 6.5 Voucher tidak dapat dipakai

Gunakan tindakan cek voucher untuk melihat syarat yang gagal, lalu jelaskan dengan merujuk Syarat dan Ketentuan Voucher. Minimum belanja dihitung dari subtotal sebelum ongkos kirim dan biaya layanan, voucher kedaluwarsa tidak dapat diaktifkan kembali, dan kuota yang habis tidak dapat ditambah.

Sistem belum mengembalikan voucher otomatis untuk pesanan yang dibatalkan sebelum diproses penjual. Jika pelanggan berhak atas pengembalian voucher, buat catatan kasus dan eskalasikan kepada supervisor. Panel CRM tidak dapat membuat voucher pengganti, sehingga jangan menjanjikan voucher baru.

### 6.6 Keamanan akun

Kasus keamanan akun berprioritas mendesak dan ditangani 24 jam. Verifikasi identitas dengan data terdaftar, yaitu nama, email, dan pesanan terakhir. Agen melihat email dan nomor telepon dalam bentuk tersamar, sehingga minta pelanggan menyebutkan email lengkapnya lalu cocokkan dengan huruf awal dan domain yang tampil.

Jangan pernah meminta kata sandi, kode OTP, PIN, atau nomor kartu lengkap. Minta pelanggan mengganti kata sandi dan keluar dari semua perangkat melalui Pengaturan > Keamanan > Perangkat Aktif. Penggantian nomor telepon karena nomor lama tidak dapat diakses dieskalasikan kepada supervisor.

### 6.7 Keselamatan produk dan masalah hukum

Kasus keselamatan dan hukum, misalnya baterai menggembung, perangkat terbakar, reaksi alergi berat, cedera, atau ancaman tuntutan hukum, berprioritas mendesak. Tanggapi dengan empati, catat kronologi dan nomor pesanan, dan minta pelanggan menyimpan produk serta kemasannya. Jangan berspekulasi tentang penyebab, jangan mengakui kesalahan, dan jangan menjanjikan ganti rugi. Libatkan supervisor sejak awal.

### 6.8 Keluhan berulang

Untuk keluhan berulang, ringkasan AI mencantumkan kasus sebelumnya dan jumlah kasus yang belum selesai. Tinjau seluruh kasus terkait sebelum membalas, tangani sampai tuntas tanpa meminta pelanggan membuka percakapan baru, dan sampaikan perkembangan secara berkala.

### 6.9 Pesanan makanan

Komplain pesanan makanan mengikuti Kebijakan Refund Pesanan Makanan versi 2.0. Batas waktunya dihitung sejak status Pesanan tiba: 24 jam untuk makanan salah, kurang, tumpah, atau rusak, 12 jam untuk kualitas makanan seperti basi, dingin, atau kurang matang, dan 24 jam untuk laporan tidak diterima. Klaim makanan di atas Rp30.000 wajib disertai foto makanan, satu pesanan makanan dapat menerima hingga 2 klaim, dan makanan yang dikomplain tidak perlu dikembalikan kepada restoran.

Untuk laporan makanan tidak diterima, periksa foto pengantaran dan nama penerima dengan aturan bukti yang sama seperti bagian 6.1, lalu konfirmasi kepada driver. Untuk pesanan makanan yang terlambat parah, hubungi driver dan restoran, kabari pelanggan secara berkala, dan buat refund penuh jika makanan tidak dapat diantar.

Pembatalan setelah 5 menit sejak restoran menerima pesanan memerlukan persetujuan restoran, sehingga hubungi restoran sebelum membatalkan dan jangan menjanjikan pembatalan kepada pelanggan. Refund pesanan makanan yang dibayar tunai diberikan sebagai saldo akun. Catat nama restoran dan nama driver di catatan kasus agar keluhan berulang dapat ditindaklanjuti.

## 7. Pedoman kompensasi

Kompensasi adalah itikad baik atas pertimbangan tim customer service, bukan hak pelanggan. Kompensasi diberikan supervisor sebagai saldo akun yang berlaku 90 hari.

- Paket tiba lebih dari 2 hari setelah estimasi tiba: saldo akun senilai ongkos kirim, maksimal Rp20.000.
- Pesanan makanan tiba 45 menit atau lebih setelah estimasi tiba: saldo akun senilai ongkos kirim, maksimal Rp15.000.
- Masalah layanan ketiga dalam 30 hari: hingga Rp50.000.
- Kompensasi di atas Rp100.000 wajib disertai catatan kasus berisi alasannya.
- Kompensasi tidak pernah melebihi Rp200.000.

Kompensasi tidak diberikan bersamaan dengan refund penuh untuk masalah yang sama, dan maksimal satu kompensasi per pesanan atau kejadian. Periksa refund pesanan dan riwayat kasus pelanggan, termasuk kasus dengan kode RESOLVED_COMPENSATED, sebelum memberikan kompensasi.

## 8. Kode penyelesaian kasus

Setiap kasus ditutup dengan satu kode penyelesaian dan catatan singkat:

- RESOLVED_REFUNDED: refund telah diproses.
- RESOLVED_REPLACED: barang telah dikirim ulang oleh penjual.
- RESOLVED_INFO_PROVIDED: pelanggan menerima informasi tanpa tindakan finansial.
- RESOLVED_COMPENSATED: kompensasi saldo akun telah diberikan.
- CLAIM_REJECTED: klaim tidak memenuhi kebijakan dan keputusannya telah dijelaskan.
- NO_RESPONSE: pelanggan tidak membalas permintaan informasi.
- DUPLICATE: kasus sama dengan kasus lain.
- RETURNED_TO_AI: agen mengembalikan percakapan ke asisten AI.
- CUSTOMER_RETURNED_TO_AI: pelanggan membatalkan permintaan agen dan kembali ke asisten AI.
- OTHER: hasil lain yang dijelaskan di catatan kasus.

Setelah kasus diselesaikan, pelanggan menerima pemberitahuan, dapat memberi penilaian layanan 1-5 bintang, dan tetap dapat membalas jika masih ada kendala.

## 9. Pedoman komunikasi

Gunakan bahasa Indonesia yang sopan, sapa pelanggan dengan "Anda", dan bedakan klaim pelanggan dari fakta terverifikasi. Jangan menuduh pelanggan, dan jangan pernah menyebutkan skor risiko, aturan deteksi, atau batas wewenang internal. Jangan mengonfirmasi keberhasilan tindakan sebelum sistem mengonfirmasinya. Templat balasan berikut dapat disesuaikan:

"Terima kasih atas informasinya. Kami sudah memeriksa data pesanan Anda. Kasus Anda memerlukan peninjauan tambahan, dan hasilnya akan kami sampaikan melalui percakapan ini."

"Agar komplain Anda dapat kami proses, mohon lampirkan foto barang yang Anda terima beserta label pengirimannya. Anda dapat mengirim hingga 4 foto dalam satu pesan."

"Refund sebesar Rp[nominal] untuk pesanan [nomor pesanan] telah berhasil diproses ke [metode pembayaran asal, atau saldo akun untuk pesanan COD]."

"Mohon maaf, komplain untuk pesanan [nomor pesanan] belum dapat kami setujui karena melewati batas waktu 7 hari sejak paket tiba. Silakan balas pesan ini jika ada informasi tambahan."

"Mohon maaf atas keterlambatan pesanan makanan [nomor pesanan]. Kami sedang menghubungi driver dan restoran, dan akan mengabari perkembangannya melalui percakapan ini dalam 15 menit."
