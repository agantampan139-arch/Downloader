# TikTok extractor reliability — 3 Oktober 2026

> Laporan historis patch TikTok sebelumnya. Kebijakan sesi, error dan pemilihan
> format terbaru untuk ketiga platform ada di [PIPELINE_AUDIT.md](PIPELINE_AUDIT.md).

Patch pada project Java/Spring Boot existing. HTML/CSS/JavaScript produksi tidak
diubah; batch, options, history, selection, file delivery, dan ZIP dipertahankan.

## Penyebab

`ExtractorService` menjalankan yt-dlp tanpa Chrome impersonation dan tanpa retry
sesi browser. Setelah kegagalan yt-dlp, gallery-dl dapat mengembalikan exit 0
dengan JSON kosong tetapi stderr 403. Classifier global menyamakan 403/challenge
dengan login. Pesan itu tidak membuktikan bahwa post memerlukan autentikasi.
Instalasi pip lama juga belum menyediakan extra curl_cffi untuk impersonation.

## Alur sesudah patch

1. URL divalidasi terhadap whitelist; URL TikTok lengkap dibersihkan dari query
   dan fragment. Query short/share link dipertahankan sampai redirect diperiksa.
2. Analyze memakai anonymous yt-dlp: `--dump-single-json --skip-download
   --no-playlist --impersonate chrome -- URL`, dengan config upstream diabaikan
   dan cache disabled. Default timeout TikTok 60 detik per attempt.
3. Hanya error login/cookies/challenge/403/forbidden/unexpected response yang
   memicu satu fallback `--cookies-from-browser chrome`. Browser/profil sendiri
   dapat dikonfigurasi dengan `BMZ_TIKTOK_BROWSER`.
4. DRM, privat, deleted, geo-block, rate limit, network, dependency missing, dan
   timeout tidak memicu pembacaan browser. Tidak ada bypass CAPTCHA/autentikasi.
5. Download memakai kebijakan yang sama, termasuk resume/format/audio/progress.
   TikTok diekstrak ulang dari URL, bukan dari file metadata yang menyimpan sesi.
6. gallery-dl tetap menangani slideshow bila yt-dlp tidak menyediakan format.
   Denial yt-dlp yang sudah final tidak dilempar lagi ke extractor lain.
   gallery-dl memakai kebijakan sesi yang sama; error JSON serta exit 0 dengan
   media kosong dan stderr error dikenali sebagai kegagalan.
7. Error akhir berisi `success=false`, `code`, `message`, dan `action`, HTTP 422.
   UI menampilkan satu error inline. Tidak ada alert atau error attempt internal.

Browser cookies hanya dipakai sementara oleh utility upstream. Tidak ada export
otomatis, cookies.txt baru, browser session cache, raw header/token logging, atau
credentials pada frontend. TikTok tidak menambahkan `--cookies` bersama
`--cookies-from-browser`, karena kombinasi itu dapat mengekspor seluruh cookie
browser ([FAQ yt-dlp](https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp)).
Import/delete cookies yang dilakukan pengguna sendiri tetap tersedia; Instagram/X
tetap menggunakan file import. Kebijakan otomatis TikTok sekarang menggunakan
sesi browser seperti permintaan patch, bukan file import sebagai attempt pertama.

## Dependency dan setup

Windows default sekarang `tools/yt-dlp.exe`, dengan `BMZ_YTDLP` sebagai override.
Executable hilang memberikan `dependency_missing` dan pesan yt-dlp yang jelas.
`setup.bat` meneruskan ke `setup.ps1`: download binary Windows x64 resmi dengan
verifikasi SHA-256, `--update-to nightly`, dan `--list-impersonate-targets`.
Update offline serta diagnostic gagal hanya memberi warning; binary existing
tetap dipakai. Tombol updater juga mendukung binary/nightly dan instalasi pip.

Versi yang diuji: yt-dlp **2026.09.27.232945**, gallery-dl **1.32.14**, FFmpeg
**9.0.2**. Diagnostic menampilkan Chrome targets termasuk Chrome-146.
Dependency impersonation dan channel nightly mengikuti
[dokumentasi resmi yt-dlp](https://github.com/yt-dlp/yt-dlp#impersonation).

## Build dan test

`mvnw.cmd -B -q spotless:apply spotless:check verify`: **exit 0**, **74 test**, nol
failure/error/skipped. Test mencakup URL tracking/tanpa query, parameter short
link, domain unsupported sebelum proses, anonymous sukses tanpa cookies,
fallback tepat sekali, error akhir HTTP terstruktur, timeout subprocess nyata
dan kill, executable hilang, stdout/stderr besar tanpa deadlock, download dengan
policy sama, cancel tanpa fallback, gallery-dl denial dengan exit 0, cookie
isolation Instagram/X, serta seluruh queue/selection/ZIP regression existing.

`npm run lint`: **exit 0**, ESLint dan Prettier lulus. Source frontend produksi
tetap sama. Browser Chrome headless nyata berhasil analyze → preview → selected
download TikTok, menerima file **2.748.647 byte**, tanpa JavaScript error.

## Verifikasi publik nyata

CLI equivalent anonymous yang diminta dijalankan oleh
`verification/tiktok_probe.py`. Metadata/cookies/stderr tidak ditulis ke disk;
hanya outcome aman disimpan. URL contoh hanya berada dalam skrip verifikasi.

| URL/item | Hasil pada sesi ini |
| --- | --- |
| TikTok `@patroxofficial/video/6742501081818877190` | Anonymous metadata sukses: 8 format. Query tracking juga berhasil lewat API. MP4 2.748.647 byte; FFprobe H.264 + AAC, 27,47 detik |
| TikTok `@hankgreen1/video/7047596209028074758` | Anonymous metadata sukses: 10 format. API download MP4 1.790.611 byte; FFprobe HEVC + AAC, 21,27 detik |
| TikTok `@chillezy/photo/7240568259186019630` | yt-dlp tidak menyediakan format; gallery-dl anonymous dan sesi browser tetap ditolak 403. API memberikan `tiktok_rejected` + aksi update/challenge |
| Instagram `/p/BQ0eAlwhDrw/` | 3 video terunduh, ZIP 3.516.606 byte; file delivery sukses |
| X `captainamerica/status/719944021058060289` | MP4 539.283 byte; file delivery sukses |

Pada dua video, anonymous berhasil sehingga browser fallback yt-dlp sengaja tidak
dijalankan. Fallback yt-dlp untuk analyze/download diverifikasi dengan mock
terkontrol. Fallback browser gallery-dl dijalankan nyata pada slideshow yang
ditolak; hal itu belum membuktikan akses authenticated TikTok berhasil. Tidak
ada klaim bahwa semua TikTok/slideshow/private post sudah dapat diunduh.
Perubahan atau penolakan upstream masih dapat memerlukan pembaruan extractor
atau penyelesaian challenge secara manual dalam browser milik pengguna.

Bukti: `verification/results/tiktok-cli-results.json`, `tiktok-api-results.json`,
`tiktok-ui-results.json`, screenshot `verification/artifacts/tiktok-ui-results.png`,
log `verification/logs/tiktok-setup.log`, `tiktok-build.log`, dan laporan Surefire.

## File source yang diubah/ditambah

- `src/main/java/com/bmz/downlod/ExtractorService.java`
- `src/main/java/com/bmz/downlod/TikTokErrorClassifier.java` (baru)
- `src/main/java/com/bmz/downlod/ProcessRunner.java`
- `src/main/java/com/bmz/downlod/UrlService.java`
- `src/main/java/com/bmz/downlod/Config.java`
- `src/main/java/com/bmz/downlod/DependencyService.java`
- `src/main/java/com/bmz/downlod/QueueService.java` (retry timeout baru)
- `src/test/java/com/bmz/downlod/TikTokExtractorTest.java` (baru)
- `src/test/java/com/bmz/downlod/ProcessRunnerTest.java` (baru)
- `src/test/java/com/bmz/downlod/UrlServiceTest.java`
- `setup.ps1`, `.env.example`, `requirements.txt`, `README.md`, `PLAN.md`
- `verification/tiktok_probe.py` (baru), `verification/ui-live.mjs`
- `TIKTOK_FIX.md` dan bukti verifikasi di atas

Server final dijalankan kembali pada **127.0.0.1:8765**. Tidak ada framework baru,
scraper custom, layanan pihak ketiga, atau TODO penting pada alur patch.
