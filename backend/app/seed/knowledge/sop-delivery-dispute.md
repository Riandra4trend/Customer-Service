# SOP Sengketa Pengiriman dan Pengembalian

Versi 1.1, berlaku sejak 20 Juni 2026. Dokumen internal untuk tim customer service, tidak untuk dibagikan kepada pelanggan.

SOP ini mengatur cara agen dan supervisor memeriksa sengketa pengiriman, komplain barang, dan komplain pesanan makanan yang diteruskan asisten AI ke panel CRM, untuk layanan Belanja dan layanan Makanan. Gunakan bersama Kebijakan Pengembalian Barang dan Dana, Kebijakan Pengiriman, Kebijakan Refund Pesanan Makanan, Kebijakan Pengantaran Makanan, dan Panduan Kerja Agen Customer Service.

## 1. Batas wewenang persetujuan refund

- Asisten AI hanya menyetujui refund otomatis jika klaim lolos mesin kebijakan dan penilaian risiko, dengan batas per klaim Rp150.000 untuk pesanan Belanja dan Rp75.000 untuk pesanan Makanan.
- Agen dapat memproses refund hingga Rp500.000. Refund di atas nilai tersebut dibuat berstatus menunggu persetujuan supervisor.
- Supervisor dan admin dapat menyetujui refund hingga Rp10.000.000.
- Pesanan bernilai tinggi selalu ditinjau manusia, berapa pun nilai klaimnya: pesanan Belanja dengan total Rp2.000.000 atau lebih, dan pesanan Makanan dengan total Rp500.000 atau lebih, misalnya pesanan katering.
- Tagihan ganda terverifikasi dikembalikan otomatis oleh asisten AI hingga Rp2.000.000. Di atas nilai tersebut, kasus masuk antrean payment.

Klaim yang ditolak mesin kebijakan, misalnya di luar batas waktu 7 hari untuk barang atau 24 jam untuk makanan, hanya dapat diputuskan ulang oleh supervisor melalui override.

## 2. Antrean dan target SLA

Kasus sengketa masuk ke antrean berikut:

- delivery: paket tidak diterima, paket terlambat lebih dari 2 hari dari estimasi tiba, paket hilang, pesanan makanan tidak diterima, dan pesanan makanan terlambat 45 menit atau lebih dari estimasi tiba.
- refund: barang atau makanan yang salah, kurang, rusak, tumpah, atau tidak sesuai deskripsi yang perlu ditinjau.
- fraud_review: klaim dengan penilaian risiko tinggi.
- complaints: keluhan berulang yang belum terselesaikan.

Antrean fraud_review, account_security, legal_safety, dan payment wajib diselesaikan manusia dan tidak dapat dikembalikan ke asisten AI. Target SLA dihitung sejak kasus dibuat: mendesak 15 menit, tinggi 60 menit, sedang 4 jam, dan rendah 24 jam. Gunakan filter Belanja atau Makanan di antrean CRM. Untuk prioritas yang sama, tangani lebih dulu kasus makanan yang pesanannya masih berjalan, karena keputusan harus diambil selagi makanan disiapkan atau diantar.

## 3. Pemeriksaan bukti komplain barang

1) Pastikan pesanan berstatus Tiba di tujuan dan komplain masih dalam 7 hari sejak paket tiba.
2) Untuk klaim di atas Rp50.000, pastikan ada foto barang sebelum membuat refund.
3) Cocokkan foto dengan pesanan: label pengiriman, nomor resi, nama barang, dan varian.
4) Untuk barang rusak, pastikan kerusakan terlihat jelas dan kemasan luar ikut difoto.
5) Untuk dugaan barang tidak original, bandingkan foto dengan deskripsi produk dan libatkan penjual.
6) Pastikan jumlah yang diklaim tidak melebihi jumlah dibeli dikurangi jumlah yang sudah diklaim.

Satu pesanan dapat menerima paling banyak 3 klaim. Panel CRM tidak memblokir refund klaim barang tanpa foto, sehingga pemeriksaan foto menjadi tanggung jawab agen.

## 4. Verifikasi paket ditandai tiba tetapi tidak diterima

1) Pastikan laporan masuk dalam 3 hari sejak status Tiba di tujuan.
2) Periksa bukti pengantaran: foto, nama penerima, dan jarak titik pengantaran dari alamat.
3) Hubungi hotline ekspedisi untuk konfirmasi lokasi penitipan.
4) Minta pelanggan memeriksa keluarga, tetangga, resepsionis, atau pos keamanan.

Bukti pengantaran dianggap kuat jika foto pengantaran diambil dalam radius 60 meter dari alamat atau penerima sudah mengonfirmasi penerimaan. Jika bukti pengantaran lemah, yaitu tanpa foto, foto diambil lebih dari 60 meter dari alamat, dan penerima tidak terkonfirmasi, refund penuh sebesar total pesanan dapat diberikan. Jika bukti pengantaran kuat, jelaskan hasil verifikasi dengan netral dan tawarkan investigasi lanjutan bersama ekspedisi.

## 5. Paket terlambat dan paket hilang

Paket yang belum tiba lebih dari 48 jam setelah estimasi tiba diteruskan asisten AI ke antrean delivery dengan prioritas tinggi. Buka investigasi melalui hotline ekspedisi dengan nomor resi, catat nomor laporan ekspedisi di catatan kasus, dan sampaikan perkembangan kepada pelanggan. Investigasi diselesaikan paling lambat 3 hari kerja.

Jika ekspedisi menyatakan paket hilang, atau paket tidak ditemukan dalam 3 hari kerja, buat refund penuh sebesar total pesanan termasuk ongkos kirim dan biaya layanan. Jika paket akhirnya tiba terlambat, supervisor dapat mempertimbangkan kompensasi sesuai pedoman kompensasi, tetapi tidak bersamaan dengan refund penuh untuk kejadian yang sama.

## 6. Sengketa pesanan makanan

Komplain pesanan makanan mengikuti Kebijakan Refund Pesanan Makanan versi 2.0:

1) Pastikan pesanan berstatus Pesanan tiba dan komplain masih dalam batas waktu: 24 jam untuk makanan salah, kurang, tumpah, atau rusak, 12 jam untuk kualitas makanan, dan 24 jam untuk laporan tidak diterima.
2) Untuk klaim makanan di atas Rp30.000, pastikan ada foto makanan beserta kemasan atau label pesanan sebelum membuat refund.
3) Refund komplain menu sebesar harga menu beserta tambahannya dikalikan porsi yang diklaim, tanpa ongkos kirim dan biaya layanan. Satu pesanan makanan dapat menerima paling banyak 2 klaim.
4) Untuk laporan tidak diterima, periksa foto pengantaran driver, nama penerima, dan jarak titik pengantaran dengan aturan bukti yang sama seperti bagian 4, lalu konfirmasi kepada driver. Refund yang disetujui sebesar total pesanan, termasuk ongkos kirim dan biaya layanan.
5) Pesanan makanan yang belum tiba 45 menit atau lebih setelah estimasi tiba diteruskan asisten AI ke antrean delivery dengan prioritas tinggi. Hubungi driver dan restoran segera, kabari pelanggan dalam 15 menit, dan buat refund penuh jika makanan tidak dapat diantar. Jika makanan akhirnya tiba, supervisor dapat memberikan kompensasi saldo akun senilai ongkos kirim, maksimal Rp15.000.
6) Pembatalan setelah 5 menit sejak restoran menerima pesanan memerlukan persetujuan restoran. Hubungi restoran sebelum membatalkan, dan jangan menjanjikan pembatalan kepada pelanggan.
7) Laporan keracunan, reaksi alergi, atau benda asing berbahaya di makanan masuk legal_safety dengan prioritas mendesak.

Makanan yang dikomplain tidak perlu dikembalikan kepada restoran. Catat nama restoran dan nama driver di catatan kasus agar keluhan berulang terhadap restoran atau driver yang sama dapat ditindaklanjuti.

## 7. Klaim berulang dan peninjauan risiko

Sistem menilai risiko setiap klaim dari riwayat pelanggan, misalnya beberapa laporan paket tidak diterima dalam 90 hari, jumlah klaim yang tinggi dibanding jumlah pesanan, nilai klaim yang besar dalam 30 hari, akun yang baru dibuat, atau akun berstatus Dalam Peninjauan. Klaim berisiko sedang diteruskan ke antrean refund atau delivery untuk ditinjau, sedangkan klaim berisiko tinggi masuk antrean fraud_review.

Periksa riwayat kasus dan refund pelanggan di profil CRM sebelum memutuskan. Jika pelanggan memiliki dua atau lebih laporan paket tidak diterima dalam 90 hari tetapi kasusnya masih berada di antrean delivery atau refund, eskalasikan ke fraud_review dengan catatan alasan.

Jangan pernah menuduh pelanggan melakukan kecurangan. Gunakan bahasa netral, misalnya "kasus Anda memerlukan peninjauan tambahan".

## 8. Komunikasi dengan pelanggan

- Bedakan dengan jelas klaim pelanggan dan fakta yang terverifikasi di sistem.
- Jangan pernah menyebutkan skor risiko, aturan deteksi, atau batas wewenang internal kepada pelanggan.
- Jangan mengonfirmasi refund sebelum sistem mencatatnya.
- Tutup setiap kasus dengan ringkasan keputusan, nilai refund jika ada, dan langkah selanjutnya.
