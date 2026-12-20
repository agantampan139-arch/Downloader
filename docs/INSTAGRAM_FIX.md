# Audit dan perbaikan Instagram — 3 Oktober 2026

## Penyebab

1. yt-dlp membaca metadata foto publik, kemudian menolak post dengan
   `There is no video in this post`. Jalur alternatif gallery-dl meminta sesi
   untuk API media yang digunakan. Ini membuat foto publik bergantung pada
   cookies browser walaupun metadata post tersedia tanpa login.
2. Kegagalan membaca database cookies diklasifikasikan sebagai `login_required`.
   Error tersebut menghentikan analyze sebelum extractor alternatif dicoba.
3. Kandidat gambar dari API publik terkadang tidak menyertakan dimensi. Memilih
   kandidat pertama menghasilkan thumbnail 150×150. Dimensi transformasi CDN
   dan dimensi asli post diperlukan untuk memilih gambar terbesar.

Implementasi upstream yang diperiksa:
[yt-dlp Instagram](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/instagram.py)
dan [gallery-dl Instagram](https://github.com/mikf/gallery-dl/blob/master/gallery_dl/extractor/instagram.py).
Perilaku di atas juga direproduksi dengan executable lokal, bukan hanya disimpulkan
dari dokumentasi.

## Perubahan

- Ekstensi kecil menggunakan extractor Instagram yt-dlp yang sudah terpasang;
  permintaan metadata, sesi, video, dan download tetap ditangani yt-dlp.
- Foto kini menjadi media tersendiri. Foto dan video carousel mempertahankan
  urutan serta ID pilihan. Video tanpa sumber playable tidak diubah menjadi foto cover.
- Foto memakai URL kandidat terbesar tanpa mengubah parameter URL bertanda tangan.
- Ekstensi dibundel dalam JAR dan dimuat otomatis dari folder data. Tidak ada
  dependency baru atau instalasi plugin manual.
- Metadata lengkap menghentikan kebutuhan menjalankan gallery-dl atau membaca
  sesi browser. Gallery-dl tetap menjadi fallback untuk hasil tidak lengkap.
- Error sesi menjadi `browser_session_unreadable`, mengizinkan extractor lain
  dicoba, serta menunjukkan langkah import cookies.txt dalam aplikasi.

## Hasil verifikasi

Build `spotless:apply verify`: **128 pengujian Java lulus**.
Pengujian ekstensi Python: **4 lulus**. Lint dan format frontend lulus.

Unduhan nyata melalui aplikasi berjalan di `http://127.0.0.1:8765`, tanpa cookies:

| Kasus | Hasil |
| --- | --- |
| Foto `BqvsDleB3lV` | JPG 1080×1350, 383.468 byte |
| Reel `Chunk8-jurw` | MP4 720×1280, 1.949.801 byte |
| Carousel video `BQ0eAlwhDrw` | 3 MP4 dan ZIP valid; pilihan item kedua berhasil |
| Carousel foto `BoHk1haB5tM` | 5 JPG 1080×1080 dan ZIP valid |

FFprobe memeriksa file hasil, ZIP diperiksa integritasnya, dan endpoint file
mengirim isi unduhan. Pengujian Chrome lokal juga menjalankan analyze dan tombol
download nyata untuk foto serta reel: file tersimpan dan tidak ada error JavaScript.
Smoke test UI terpisah menggunakan mock hanya untuk interaksi/state UI.

Bukti tersimpan di:

- `verification/results/instagram-fix-live-results.json`: ukuran, SHA-256, stream file,
  isi ZIP, dan pilihan satu item.
- `verification/results/instagram-photo-ui-results.json` dan
  `verification/results/instagram-video-ui-results.json`: download nyata melalui UI.
- `verification/logs/instagram-build.log`: hasil build dan pengujian Java.
- `verification/test_instagram_plugin.py`: pengujian offline ekstensi.

## Batas verifikasi

URL yang semula gagal belum diberikan, sehingga hasil ini membuktikan contoh
publik di atas. Carousel campuran foto/video diuji offline dengan metadata uji.
Post privat, story, atau post yang dibatasi Instagram masih dapat memerlukan
cookies akun yang memiliki akses. Pembacaan/dekripsi Chrome tidak dipaksa.
Sesi pengguna dan post privat tidak diuji karena cookies tidak diimpor.

JAR baru sudah dibangun dan server aplikasi dimulai ulang. Refresh halaman
aplikasi untuk memakai versi terbaru.
