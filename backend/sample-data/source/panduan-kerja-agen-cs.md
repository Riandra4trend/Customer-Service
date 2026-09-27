# Panduan Kerja Agen Customer Service

Dokumen internal. Versi 1.0, berlaku sejak 1 September 2026. Tidak untuk dibagikan kepada pelanggan.

Panduan ini menjelaskan wewenang, antrean, target waktu, dan cara menangani kasus yang diteruskan asisten AI kepada agen dan supervisor di panel CRM. Gunakan panduan ini bersama SOP Sengketa Pengiriman dan Refund, Kebijakan Refund, dan Syarat dan Ketentuan Voucher.

## 1. Peran dan Wewenang

Wewenang setiap peran staf diatur oleh sistem dan tidak dapat diubah dari panel CRM.

- Agen (peran CUSTOMER_SERVICE_AGENT) membaca data CRM, membalas pelanggan, mengambil alih percakapan, menyelesaikan kasus, membatalkan pesanan, dan membuat refund.
- Supervisor (peran SUPERVISOR) memiliki wewenang agen, ditambah menyetujui refund, memberikan kompensasi, melakukan override atas keputusan klaim dan pembatalan, menugaskan percakapan, melihat data pribadi pelanggan secara lengkap, konteks risiko, log audit menyeluruh, dan metrik, serta menyetujui dokumen pengetahuan dan mengaktifkan set aturan kebijakan.
- Admin (peran ADMIN) memiliki seluruh wewenang staf, dengan batas persetujuan refund yang sama dengan supervisor.
- Knowledge manager (peran KNOWLEDGE_MANAGER) mengelola dokumen pengetahuan dan set aturan kebijakan.
- Viewer (peran VIEWER) hanya dapat membaca data.

Riwayat audit per kasus dapat dilihat oleh semua staf yang memiliki akses baca CRM. Aturan empat mata berlaku: staf yang mengunggah dokumen pengetahuan, membuat set aturan kebijakan, atau mengajukan refund tidak dapat menyetujuinya sendiri. Tindakan di luar wewenang peran Anda dieskalasikan kepada supervisor dengan catatan alasan.

## 2. Batas Wewenang Refund dan Kompensasi

- Asisten AI memproses refund otomatis hanya hingga Rp50.000 per pesanan, dan hanya jika klaim lolos mesin kebijakan dan penilaian risiko.
- Agen memproses refund langsung hingga Rp250.000. Refund di atas nilai tersebut berstatus PENDING_APPROVAL dan menunggu persetujuan supervisor. Sistem tidak menerapkan batas ini pada pengembalian dana tagihan ganda terverifikasi, sehingga agen wajib meminta persetujuan supervisor sebelum mengembalikan dana tagihan ganda di atas Rp250.000.
- Supervisor dan admin dapat menyetujui refund hingga Rp5.000.000.
- Pesanan bernilai Rp500.000 atau lebih selalu ditinjau manusia.

Agen hanya dapat membuat refund untuk klaim yang layak menurut mesin kebijakan dan dalam batas nominal kebijakan. Klaim yang ditolak kebijakan, misalnya di luar batas waktu, hanya dapat diputuskan ulang oleh supervisor melalui override keputusan klaim. Refund untuk kasus di antrean fraud_review hanya dapat dibuat oleh supervisor, dan aturan ini juga berlaku untuk pengembalian dana tagihan ganda meskipun sistem tidak memblokirnya. Pembatalan pesanan di luar Kebijakan Pembatalan Pesanan juga memerlukan override supervisor.

Kompensasi sebesar Rp1.000-Rp200.000 per kasus hanya dapat diberikan oleh supervisor dan admin.

## 3. Antrean Kasus

Setiap kasus yang diteruskan kepada tim customer service masuk ke salah satu antrean berikut.

- Antrean general untuk pertanyaan umum.
- Antrean refund untuk klaim item salah, kurang, atau rusak.
- Antrean delivery untuk pesanan tidak diterima dan keterlambatan.
- Antrean payment untuk tagihan ganda dan kendala pembayaran.
- Antrean voucher untuk voucher yang tidak dapat digunakan.
- Antrean fraud_review untuk klaim berisiko tinggi.
- Antrean account_security untuk dugaan pengambilalihan akun.
- Antrean complaints untuk keluhan berulang.
- Antrean legal_safety untuk insiden keselamatan dan masalah hukum.

Kasus di antrean fraud_review, account_security, legal_safety, dan payment harus diselesaikan oleh manusia dan tidak dapat dikembalikan ke asisten AI.

## 4. Prioritas dan Target SLA

### 4.1 Target SLA

Target SLA setiap kasus dihitung sejak kasus dibuat: prioritas mendesak 15 menit, tinggi 60 menit, sedang 4 jam, dan rendah 24 jam. Kasus yang masih aktif setelah melewati target SLA ditandai terlambat di panel CRM.

Target SLA berjalan 24 jam sehari tanpa memperhitungkan jam operasional agen, sehingga kasus yang masuk pada malam hari dapat sudah ditandai terlambat saat shift pagi dimulai. Jika asisten AI menaikkan prioritas kasus yang sudah ada, target SLA dihitung ulang sejak kenaikan tersebut bila hasilnya lebih cepat. Perubahan prioritas melalui tindakan eskalasi oleh agen tidak mengubah target SLA.

Kasus mendesak ditangani 24 jam, sedangkan kasus lain ditangani pada jam operasional agen, yaitu pukul 06.00-24.00 WIB.

### 4.2 Penetapan Antrean dan Prioritas

Asisten AI menetapkan antrean dan prioritas secara otomatis untuk alur berikut.

- Keselamatan atau hukum masuk legal_safety dengan prioritas mendesak.
- Pengambilalihan akun masuk account_security dengan prioritas mendesak.
- Keluhan berulang yang belum terselesaikan masuk complaints dengan prioritas tinggi.
- Klaim refund yang perlu peninjauan masuk refund atau delivery dengan prioritas sedang, atau tinggi jika nilai refund di atas Rp50.000 atau pesanan bernilai Rp500.000 atau lebih.
- Klaim berisiko tinggi masuk fraud_review dengan prioritas tinggi.
- Pesanan belum diantar yang terlambat lebih dari 60 menit dari estimasi waktu tiba masuk delivery dengan prioritas tinggi.
- Tagihan ganda yang tidak dapat dikembalikan otomatis masuk payment dengan prioritas tinggi.
- Gangguan sistem saat asisten AI memproses permintaan masuk general dengan prioritas sedang.
- Permintaan berbicara dengan agen masuk antrean topik sebelumnya dengan prioritas sedang.
- Tiket tindak lanjut berprioritas rendah.

Untuk permintaan di luar alur tersebut, antrean dan prioritas dipilih oleh asisten AI. Periksa kembali antrean dan prioritas kasus tersebut, lalu ubah melalui tindakan eskalasi jika perlu.

## 5. Mengambil Alih dan Mengembalikan Percakapan

Setiap kasus dilengkapi ringkasan AI berisi masalah, klaim pelanggan, fakta terverifikasi, tindakan yang sudah dilakukan, dan langkah yang disarankan. Baca ringkasan dan riwayat percakapan agar pelanggan tidak perlu mengulang ceritanya.

- Ambil alih percakapan sebelum membalas; pelanggan akan menerima pesan bahwa Anda telah bergabung.
- Percakapan yang ditugaskan kepada agen lain hanya dapat dipindahkan oleh supervisor.
- Gunakan tindakan minta informasi saat menunggu foto atau data dari pelanggan.

Percakapan dapat dikembalikan ke asisten AI jika kasus tidak lagi memerlukan agen. Pengembalian ke AI menutup kasus dengan kode RETURNED_TO_AI, dan pelanggan tetap dapat meminta agen kembali. Kasus yang perlu ditangani supervisor dieskalasikan dengan catatan alasan, lalu kasus kembali ke antrean.

## 6. Penanganan per Jenis Kasus

### 6.1 Pesanan Tidak Diterima

Tangani klaim pesanan tidak diterima sesuai SOP Sengketa Pengiriman dan Refund. Klaim pesanan tidak diterima diajukan paling lambat 48 jam setelah pesanan berstatus "sudah diantar", yaitu status selesai dalam Kebijakan Refund. Periksa foto pengantaran dan jarak titik pengantaran dari alamat, hubungi kurir, dan minta pelanggan memeriksa lobi, resepsionis, atau pos keamanan. Jika bukti pengantaran lemah, yaitu tanpa foto atau berjarak lebih dari 100 meter, refund penuh termasuk ongkos kirim dapat diberikan.

Sesuai SOP, pelanggan dengan dua atau lebih sengketa dalam 90 hari diteruskan ke antrean fraud_review. Riwayat sengketa tersebut membuat klaim tidak diproses otomatis, tetapi sistem memindahkan kasus ke antrean fraud_review hanya jika penilaian risiko keseluruhan tinggi. Karena itu, periksa riwayat kasus dan refund pelanggan di profil CRM. Jika kasus pelanggan dengan dua atau lebih sengketa dalam 90 hari masih berada di antrean delivery atau refund, eskalasikan kasus ke antrean fraud_review dengan catatan alasan.

### 6.2 Item Salah, Kurang, atau Rusak

Klaim item salah, kurang, atau rusak diajukan paling lambat 24 jam setelah pesanan diterima. Refund diberikan sebesar harga item yang bermasalah, dan biaya layanan tidak dikembalikan untuk klaim item. Klaim item dengan nilai di atas Rp30.000 wajib disertai foto item yang diterima; pelanggan dapat melampirkan hingga 4 foto per pesan. Panel CRM tidak memblokir refund klaim item tanpa foto. Karena itu, pastikan foto item sudah ada di percakapan sebelum membuat refund.

Mesin kebijakan menerapkan batas waktu 12 jam setelah pesanan diterima untuk klaim berkode alasan QUALITY_ISSUE, yaitu keluhan kualitas makanan, sehingga klaim kualitas makanan yang diajukan setelah batas tersebut ditolak. Untuk pesanan belanja, item yang habis tanpa izin penggantian saat checkout sudah dihapus dan tidak ditagihkan, sehingga tidak memerlukan refund.

### 6.3 Tagihan Ganda

Sistem menandai tagihan ganda sebagai terverifikasi jika ada dua pembayaran berhasil untuk pesanan yang sama dengan nominal yang sama dalam rentang 15 menit. Asisten AI mengembalikan dana tagihan ganda terverifikasi secara otomatis hingga Rp500.000; di atas nilai tersebut kasus masuk antrean payment dengan prioritas tinggi. Gunakan tindakan verifikasi tagihan ganda sebelum mengembalikan dana tagihan ganda.

Tindakan pengembalian tagihan ganda oleh agen langsung diproses berapa pun nominalnya, karena sistem tidak menerapkan batas refund agen Rp250.000 pada tindakan ini. Karena itu, eskalasikan kasus kepada supervisor sebelum mengembalikan dana tagihan ganda di atas Rp250.000 atau pada kasus di antrean fraud_review. Dana yang tertahan setelah pembayaran gagal kembali otomatis dalam 1x24 jam dan tidak memerlukan refund.

### 6.4 Voucher Tidak Dapat Digunakan

Gunakan tindakan cek voucher untuk melihat syarat voucher yang gagal, lalu jelaskan dengan merujuk Syarat dan Ketentuan Voucher. Minimum pembelian dihitung dari subtotal sebelum ongkos kirim dan biaya layanan. Voucher kedaluwarsa tidak dapat diaktifkan kembali, dan hanya satu voucher berlaku per pesanan.

Menurut Syarat dan Ketentuan Voucher, voucher dikembalikan ke akun jika pesanan dibatalkan sebelum diproses restoran dan masa berlakunya belum habis. Sistem belum mengembalikan voucher tersebut secara otomatis. Jika cek voucher menunjukkan batas penggunaan tercapai untuk voucher dari pesanan yang dibatalkan, buat catatan kasus dan eskalasikan kepada supervisor. Panel CRM tidak menyediakan pembuatan voucher pengganti, sehingga agen tidak boleh menjanjikan voucher baru.

### 6.5 Keamanan Akun

Kasus keamanan akun berprioritas mendesak dan ditangani 24 jam. Verifikasi identitas dengan data terdaftar, yaitu nama, email, dan pesanan terakhir. Agen melihat email dan nomor telepon pelanggan dalam bentuk tersamar, sehingga agen perlu meminta pelanggan menyebutkan email lengkapnya, lalu mencocokkannya dengan huruf awal dan domain yang tampil. Jika data tidak cocok, eskalasikan kepada supervisor, karena hanya supervisor dan admin yang dapat melihat data pribadi pelanggan secara lengkap.

Jangan pernah meminta kata sandi, kode OTP, PIN, atau nomor kartu lengkap. Minta pelanggan mengganti kata sandi dan keluar dari semua perangkat melalui Pengaturan > Keamanan > Perangkat Aktif. Jika pelanggan ingin mengganti nomor telepon tetapi nomor lama tidak lagi dapat diakses, tim keamanan akun memverifikasi identitas pelanggan melalui customer service dalam 1-3 hari kerja. Eskalasikan permintaan penggantian nomor telepon tersebut kepada supervisor.

### 6.6 Keselamatan dan Hukum

Kasus keselamatan dan hukum, seperti keracunan makanan, kecelakaan, pelecehan, atau ancaman tuntutan hukum, berprioritas mendesak. Tanggapi dengan empati dan catat kronologi serta nomor pesanan di catatan kasus. Jangan berspekulasi tentang penyebab, jangan mengakui kesalahan, dan jangan menjanjikan ganti rugi. Jika pelanggan dalam bahaya, sarankan pelanggan segera menghubungi layanan darurat setempat. Libatkan supervisor sejak awal penanganan kasus keselamatan.

### 6.7 Keluhan Berulang

Untuk keluhan berulang, ringkasan AI mencantumkan kasus-kasus sebelumnya dan jumlah kasus yang belum selesai. Tinjau seluruh kasus terkait sebelum membalas, lalu tangani keluhan berulang sampai tuntas tanpa meminta pelanggan membuka percakapan baru. Sampaikan perkembangan keluhan berulang kepada pelanggan secara berkala. Pada masalah layanan ketiga dalam 30 hari, supervisor dapat mempertimbangkan kompensasi sesuai pedoman kompensasi.

### 6.8 Pesanan Terlambat

Pesanan yang belum diantar dan terlambat lebih dari 60 menit dari estimasi waktu tiba masuk antrean delivery dengan prioritas tinggi. Hubungi kurir atau restoran untuk memastikan posisi pesanan terlambat tersebut. Sesuai Kebijakan Refund tentang keterlambatan pesanan, tawarkan pembatalan dengan refund penuh atau kompensasi.

Mesin kebijakan menandai pesanan terlambat sebagai layak refund penuh, tetapi jangan membuat refund untuk pesanan yang masih dalam proses tanpa membatalkannya. Pesanan yang sedang disiapkan restoran, sudah diambil kurir, atau sedang diantar hanya dapat dibatalkan melalui override supervisor, sehingga kasus perlu dieskalasikan kepada supervisor jika pelanggan memilih pembatalan. Saat pesanan terlambat dibatalkan, refund penuh dibuat otomatis, kecuali untuk pesanan COD yang tidak memerlukan refund. Jika pesanan terlambat akhirnya diterima, supervisor dapat mempertimbangkan kompensasi sesuai pedoman kompensasi. Kompensasi tidak diberikan di samping refund penuh untuk keterlambatan yang sama.

## 7. Pedoman Kompensasi

Kompensasi adalah bentuk itikad baik (goodwill) atas pertimbangan tim customer service, bukan hak pelanggan. Kompensasi diberikan oleh supervisor sebagai saldo akun. Sesuai Syarat dan Ketentuan Kompensasi, saldo kompensasi berlaku 90 hari sejak diberikan. Panel CRM belum mencatat tanggal kedaluwarsa saldo kompensasi, sehingga masa berlaku dihitung dari tanggal kompensasi diberikan. Matriks kompensasi berikut melengkapi Syarat dan Ketentuan Kompensasi yang berlaku untuk pelanggan.

- Keterlambatan 60-90 menit dari estimasi: Rp10.000-Rp20.000.
- Keterlambatan lebih dari 90 menit dari estimasi: Rp25.000.
- Masalah layanan ketiga dalam 30 hari: hingga Rp50.000.
- Kompensasi di atas Rp100.000 wajib disertai catatan kasus berisi alasannya.
- Kompensasi tidak pernah melebihi Rp200.000.

Kompensasi tidak diberikan di samping refund penuh untuk masalah yang sama, dan maksimal satu kompensasi per pesanan atau insiden. Sistem tidak memblokir pelanggaran aturan ini, sehingga supervisor perlu memeriksa refund pesanan dan riwayat kasus pelanggan, termasuk kasus yang ditutup dengan kode RESOLVED_COMPENSATED, sebelum memberikan kompensasi. Jangan menjanjikan kompensasi sebelum supervisor memberikannya di sistem.

## 8. Kode Penyelesaian Kasus

Setiap kasus ditutup dengan satu kode penyelesaian dan catatan singkat.

- RESOLVED_REFUNDED: refund telah diproses.
- RESOLVED_REPLACED: item atau pesanan telah diganti.
- RESOLVED_INFO_PROVIDED: pelanggan menerima informasi tanpa tindakan finansial.
- RESOLVED_COMPENSATED: kompensasi saldo akun telah diberikan.
- CLAIM_REJECTED: klaim tidak memenuhi kebijakan dan keputusannya telah dijelaskan.
- NO_RESPONSE: pelanggan tidak membalas permintaan informasi.
- DUPLICATE: kasus sama dengan kasus lain.
- RETURNED_TO_AI: percakapan dikembalikan ke asisten AI.
- OTHER: hasil lain yang dijelaskan di catatan kasus.

Setelah kasus diselesaikan, pelanggan menerima pemberitahuan dan tetap dapat membalas jika masih ada kendala.

## 9. Pedoman Komunikasi

Gunakan bahasa Indonesia yang formal, sapa pelanggan dengan "Anda", dan bedakan klaim pelanggan dari fakta terverifikasi. Jangan menuduh pelanggan, dan jangan menyebutkan skor risiko, aturan deteksi, atau batas wewenang internal. Jangan mengonfirmasi keberhasilan tindakan sebelum sistem mengonfirmasinya, dan tutup setiap percakapan dengan ringkasan keputusan dan langkah selanjutnya. Templat balasan berikut dapat disesuaikan.

"Terima kasih atas informasinya. Kami sudah memeriksa data pesanan Anda. Kasus Anda memerlukan peninjauan tambahan, dan hasilnya akan kami sampaikan melalui percakapan ini."

"Agar klaim Anda dapat kami proses, mohon lampirkan foto item yang Anda terima. Anda dapat mengirim hingga 4 foto dalam satu pesan."

"Refund sebesar Rp[nominal] untuk pesanan [nomor pesanan] telah berhasil diproses ke [metode pembayaran asal, atau saldo akun untuk pesanan COD]. Refund ke saldo akun atau e-wallet diterima instan, sedangkan kartu atau rekening bank dalam 1-3 hari kerja."

"Mohon maaf, klaim untuk pesanan [nomor pesanan] belum dapat kami setujui karena melewati batas waktu klaim dalam Kebijakan Refund. Silakan balas pesan ini jika ada informasi tambahan."
