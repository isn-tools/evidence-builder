# Evidence Builder

Tool untuk membuat **dokumen evidence kegiatan/meeting (PDF)** yang akan diperiksa tim Finance:
Nota Dinas → Plan Budget → foto evidence per hari & kategori (dengan watermark tanggal & jam) → Daftar Hadir.

## 👉 Buka tool

**https://muhammadisnan10-cpu.github.io/evidence-builder/**

Gunakan Google Chrome atau Microsoft Edge versi terbaru. Tidak perlu login dan tidak perlu install apa pun.

> **Data Anda aman.** Semua proses (watermark, pembuatan PDF) berjalan di browser Anda sendiri.
> Nota Dinas, foto, dan budget **tidak pernah di-upload** ke GitHub atau server mana pun.

## Langkah pemakaian

1. **Info Kegiatan:** isi judul dokumen, lokasi, tanggal mulai, dan jumlah hari.
2. **Nota Dinas:** upload Nota Dinas (PDF atau scan JPG/PNG).
3. **Plan Budget:** upload file Plan Budget, lalu isi item budget.
   - Item bisa di-copy dari Excel lalu ditempel lewat **Tempel dari Excel**
     (urutan kolom: Uraian · Volume · Satuan · Harga Satuan).
   - Hubungkan tiap item ke kategori foto supaya terlihat item mana yang sudah ada evidence-nya.
4. **Foto Evidence:** upload foto ke tiap kategori (Meeting, Snack Pagi, Makan Siang, Snack Sore, Makan Malam, Mobil, Kamar; bisa ditambah/diganti).
   - Tanggal & jam watermark terisi otomatis dan bisa diubah per foto.
   - **Jam tidak boleh sama pada tanggal yang sama.** Foto yang bentrok ditandai merah dan harus diperbaiki dulu.
5. **Lampiran & Generate:** upload Daftar Hadir / lampiran lain (opsional), lalu klik **Generate PDF** atau **Generate Word**.
   - **Word (.docx)** cocok kalau dokumen masih perlu dikoreksi: tabel ringkasan budget bisa diedit langsung, foto bisa dihapus/dipindah.
     Halaman Nota Dinas, Plan Budget, dan Daftar Hadir masuk sebagai gambar.

**Urutan isi dokumen:** Nota Dinas → Plan Budget → Ringkasan Plan Budget vs Evidence → foto evidence per hari & kategori → Daftar Hadir → lampiran lain.

Tombol **Download foto ber-watermark (.zip)** menyimpan semua foto yang sudah diberi watermark, dikelompokkan per hari dan kategori.

## Penting

- Pekerjaan **tersimpan otomatis di browser** komputer Anda. Kalau browser ditutup, data masih ada saat dibuka lagi (di komputer & browser yang sama).
- Menghapus data browser (*Clear browsing data*) ikut menghapus pekerjaan yang belum di-generate. **Generate PDF dulu** sebelum membersihkan browser.
- Satu browser = satu dokumen yang sedang dikerjakan. Selesaikan dan generate PDF sebelum mulai dokumen berikutnya (tombol **Mulai baru**).

## Pakai tanpa internet

Klik **Code → Download ZIP** di halaman repo ini, extract, lalu dobel-klik `index.html`.

## Teknis

HTML + JavaScript murni, tanpa server dan tanpa database. Pembuatan PDF memakai [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT License); untuk Word, halaman PDF diubah menjadi gambar dengan [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0). Keduanya disertakan di folder `lib/`.
