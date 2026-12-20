# TikTok Photo Root Cause

Audit lanjutan ini dibatasi pada foto/slideshow TikTok dan cache. Baseline sebelum
perubahan: **186 tes Java lulus**, lint lulus, 68 job dan 110 file unduhan.
Checkpoint: `verification/checkpoints/pre-photo-audit.zip`.

Jalur lama mencoba yt-dlp terlebih dahulu untuk semua postingan TikTok, termasuk
URL `/photo/`. Pada executable yang terpasang, URL foto uji masuk ke generic
extractor dan menghasilkan `Unsupported URL`. Ketika URL postingan yang sama
diubah menjadi `/video/` khusus untuk fallback, extractor dapat mengembalikan
musik slideshow saja. Musik atau thumbnail cover bukan daftar foto, sehingga
exit code 0 tersebut tidak membuktikan foto sudah berhasil dibaca.

gallery-dl terpasang memiliki parser `imagePost.images` dan output JSON per
gambar. Namun request langsung masih dapat ditolak TikTok sebelum metadata
terbaca. Pada beberapa percobaan, gallery-dl menerima challenge/403 dan fallback
yt-dlp tidak menyediakan URL foto. Percobaan slideshow terakhir tanpa sesi
berhasil mendapatkan 16 gambar. Respons upstream belum konsisten; jalur video
publik tetap berhasil.

Pemeriksaan menggunakan source extractor terpasang, stderr tanpa kredensial,
dan contoh foto/slideshow dari [test resmi gallery-dl](https://github.com/mikf/gallery-dl/blob/v1.32.14/test/results/tiktok.py).
Bukti awal: [photo-root-cause-live.json](../verification/results/photo-root-cause-live.json).

## Solution

```text
VIDEO                 → jalur yt-dlp yang sudah bekerja
PHOTO / SLIDESHOW     → gallery-dl primary
                     → yt-dlp fallback jika failure policy mengizinkan
                     → MediaItem IMAGE terpisah, berurutan
```

Deteksi mengenali `VIDEO`, `PHOTO`, `SLIDESHOW`, dan `UNKNOWN`. Metadata post
seperti `imagePost`/`image_post_info` mengalahkan petunjuk URL; ekstensi thumbnail
tidak digunakan. Petunjuk URL foto menentukan extractor awal sebelum metadata
tersedia. Post yang datang dengan URL video tetapi terbukti memiliki imagePost
masuk strategi foto setelah pemeriksaan metadata awal.

gallery-dl membaca foto tanpa mengambil music, cover, subtitle atau menggabungkan
slideshow menjadi video. Fallback mempertahankan canonical URL pengguna;
perubahan `/photo/` menjadi `/video/` hanya argumen internal yt-dlp untuk post ID
yang sama. Fallback yang hanya memberi audio dinyatakan `PHOTO_EXTRACTION_FAILED`,
sehingga tidak menyembunyikan challenge awal. Deleted/private/DRM tidak dicoba
berulang tanpa alasan. Attempt dicatat dengan `[TIKTOK][PHOTO]`, tanpa URL signed,
cookies atau token.

Setiap foto menyimpan URL sumber original/best dan format asal. Download memakai
transport **`yt-dlp --load-info-json` yang sudah ada**, setelah gallery-dl selesai
me-resolve daftar gambar. Transport ini tidak mengekstrak ulang postingan,
mengubah ukuran, mengompres atau memanggil FFmpeg untuk foto. Ini menjaga satu
pipeline unduhan dan resume yang sudah diuji. Konvensi nama tetap
`tiktok_<author>_<postid>_<index>.<extension>` melalui sanitizer yang sama.

Favorites tetap hanya discovery `BookmarkItem`. Media dibaca saat kartu dibuka
atau dipilih. Kegagalan satu kartu tidak menghapus listing/kartu lain. Source
gambar yang tidak valid dapat dilewati tanpa membuang gambar valid; indeks asal
dipertahankan. Jika unduhan satu gambar gagal, job gagal dengan temp yang tetap
tersedia untuk resume; bukan diam-diam mengklaim seluruh slideshow lengkap.
Overlay, checkbox, Select All/Unselect All, pemilihan parsial dan ZIP tetap memakai
alur yang sudah ada. Browser Bridge tetap **1.4.0**, tanpa perubahan file ekstensi
atau pembukaan tab otomatis.

## Cache

| Jenis | TTL / aturan |
|---|---|
| Post metadata | **60 menit**, key platform + canonical URL dengan normalisasi trailing slash |
| Direct media hasil extractor | **15 menit** |
| Direct media native browser | **5 menit**, batas existing dipertahankan |
| Session | Validity-based; tidak logout setelah 60 menit |
| Auth/challenge/network/rate-limit/timeout failure | Tidak di-cache sebagai hasil metadata |

Metadata cache memiliki snapshot tanpa thumbnail/CDN URL, credential headers
atau detail extractor yang berisi signed source. Ia menyimpan post, identitas,
tipe, dimensi, durasi dan pilihan format. Direct cache menyimpan analysis yang
punya sumber berumur pendek. Registry selection antrean kini bertahan 60 menit;
source snapshot di registry tersebut tetap diperiksa sebelum download dan tidak
dipercaya selama satu jam.

Metadata HIT setelah 30/59 menit tidak berarti signed URL masih valid. Untuk
menampilkan/mengunduh sumber yang expired, resolver membaca ulang **satu post**.
Extractor dapat sekaligus mengembalikan metadata, tetapi snapshot metadata yang
tidak berubah tetap memakai waktu kedaluwarsa awal; refresh sumber tidak membuat
TTL metadata terus bergeser. Media list yang berubah memperbarui snapshot, dan
seleksi lama ditolak jika identitas foto terpilih berubah.

401/403, signature-expired, atau 404 dari sumber direct memicu invalidasi direct,
re-resolve post terkait, lalu **satu retry**. Kegagalan kedua mempertahankan kode
aslinya dan tidak diulang lagi oleh retry antrean. Partial files tetap disimpan.
Failure sementara pada sumber tidak menghapus seluruh metadata cache.

Sesi impor yang berubah membuat entry lama tidak berlaku. Logout memakai
invalidasi platform yang sudah ada; deleted/private menginvalidasi post terkait.
Refresh eksplisit satu post tersedia melalui body `POST /api/analyze`:

```json
{"url":"https://www.tiktok.com/@owner/photo/123","refresh":true}
```

Saat `-Dbmz.debug.extractor=true`, log `[CACHE]` menunjukkan jenis, HIT/MISS/EXPIRED,
umur dan TTL, tanpa menampilkan signed URL. `clean-cache.bat` beserta preview/apply
tidak diubah; cache RAM hilang saat restart dan tidak menyentuh history/hasil final.

## Files Changed

Backend:

- `src/main/java/com/bmz/downlod/TikTokAdapter.java`
- `src/main/java/com/bmz/downlod/MediaResolver.java`
- `src/main/java/com/bmz/downlod/DownloadService.java`
- `src/main/java/com/bmz/downlod/ExtractorRuntime.java`
- `src/main/java/com/bmz/downlod/ExtractionFailure.java`
- `src/main/java/com/bmz/downlod/ExtractorService.java`
- `src/main/java/com/bmz/downlod/Models.java`
- `src/main/java/com/bmz/downlod/QueueService.java`
- `src/main/java/com/bmz/downlod/BookmarkService.java`
- `src/main/java/com/bmz/downlod/ApiController.java`
- `src/main/java/com/bmz/downlod/AppError.java`

Verifikasi/dokumentasi:

- `src/test/java/com/bmz/downlod/TikTokPhotoCacheTest.java`
- `src/test/java/com/bmz/downlod/TikTokExtractorTest.java`
- `src/test/java/com/bmz/downlod/ExtractorServiceTest.java`
- `verification/photo-audit.py`
- `verification/photo-original-check.py`
- `docs/TIKTOK_PHOTO_CACHE.md`
- `docs/SCRAPER.md`
- `docs/STORAGE_AUDIT.md`
- `docs/FULL_AUDIT.md`

Tidak ada Git. Daftar hasil perbandingan checkpoint tersedia di
[photo-files.json](../verification/results/photo-files.json).
Tidak mengubah source InstagramAdapter/XAdapter, Browser Bridge, frontend,
desain, sidebar, ZIP, cleanup, setup atau updater.

## Regression Results

| Platform | Downloader | Scraper | Download | Result |
|---|---|---|---|---|
| TikTok Video | Publik resolve nyata lulus | Favorites/video overlay fixture lulus | MP4 publik nyata lulus | PASS pada alur yang diuji |
| TikTok Photo | Foto tunggal/7-foto, fallback, urutan dan failure isolation lulus regresi | Lazy discovery/overlay/native photos lulus fixture | Slideshow publik 16 foto + ZIP lulus; PNG/JPEG/WebP byte-identical | PARTIAL: foto tunggal masih challenge; akses slideshow belum konsisten |
| Instagram | Photo/reel/carousel lulus | Saved/overlay fixture lulus | Photo/reel/carousel publik nyata lulus | PASS pada alur yang diuji |
| X | Photo/video lulus | Bookmarks fixture lulus | Photo/video publik nyata lulus | PASS pada alur yang diuji |

## Tests

- **Java: 230/230 PASS**, 0 failure/error/skipped. Build/package PASS.
- JavaScript lint/format PASS.
- Browser Bridge, UI smoke, bookmark UI, overlay: PASS pada server terisolasi.
- Original transport: 7 PNG/JPEG/WebP, byte-identical, tanpa re-extraction post.
- Cleaner preview/apply: PASS di folder disposable, termasuk preservasi resume.
- History 68 job dan 110 file utama: hash/content tetap, extractor binary tetap.

44 kasus baru mencakup TP1–TP6 dan C1–C6, sesi, TTL native, URL trailing slash,
signed source refresh, material media changes, whole/partial ZIP, lazy Favorites
dan penghentian retry antrean setelah source retry gagal. Tidak ada tes lama
dihapus. Tiga fixture lama mengganti URL TikTok `/photo/` menjadi `/video/` untuk
tetap menguji jalur fallback video/audio yang dipertahankan; jalur foto yang baru
mempunyai assertion terpisah bahwa music bukan gambar.

Bukti: [Java/build](../verification/logs/photo-final-verify.log),
[lint](../verification/logs/photo-final-lint.log),
[Bridge](../verification/logs/photo-browser-extension.log),
[UI](../verification/logs/photo-ui-smoke.log),
[bookmark UI](../verification/logs/photo-bookmarks-ui.log),
[overlay](../verification/logs/photo-overlay.log),
[original bytes](../verification/results/photo-original-check.json),
[cleaner](../verification/logs/photo-cleaner.log),
[preservation](../verification/results/photo-preservation.json).

Build final dipasang pada port 8765 dan health OK. Hash JAR yang berjalan sama
dengan build teruji; Bridge tetap 1.4.0. Build stabil sebelumnya disimpan di
`target/pre-photo-stable.jar`. Bukti: [deployment](../verification/results/photo-deployed.json).

## Remaining Limitation

Uji terakhir mencoba foto tunggal `@hullcity/photo/7557376330036153622` dan
slideshow `@chillezy/photo/7240568259186019630` dari kasus upstream. Foto tunggal
masih **CHALLENGE**, baik tanpa sesi maupun dengan sesi aplikasi yang tersedia.
Slideshow terakhir **berhasil tanpa sesi** melalui gallery-dl primary: **16 foto
dan ZIP**, selesai dalam 31,08 detik; fallback extractor tidak diperlukan.
Percobaan slideshow dengan sesi aplikasi kemudian masih CHALLENGE. Ketika
challenge muncul, yt-dlp fallback hanya menyediakan metadata audio/tidak memiliki
URL foto. Tidak mengklaim semua foto TikTok telah pulih atau aksesnya selalu
konsisten, dan tidak memaksakan dekripsi atau melewati verifikasi.

Sesi yang tersedia tidak membuktikan login akun valid; akses Favorites akun asli
tidak diuji ulang. Native browser yang mengembalikan metadata foto valid tetap
bisa menggunakan overlay/transport existing. Uji sumber lokal dan fixtures
membuktikan behavior aplikasi, bukan akses bebas challenge di platform.

Bukti publik [tanpa sesi](../verification/results/photo-final-live-anonymous.json)
dan [sesi aplikasi](../verification/results/photo-final-live-app-session.json)
mencatat extractor, fallback, jumlah/type media ketika tersedia, failure dan
hasil download. Sesi utama tidak diubah; salinan uji dihapus setelah pemeriksaan.

Versi tetap: yt-dlp Windows **2026.09.27.232945**, Python yt-dlp **2026.8.19**,
gallery-dl **1.32.14**, FFmpeg **9.0.2**. Automatic extractor update tetap DISABLED.
