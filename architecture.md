# Routing TikTok dan Batcher read-only — 4 Desember 2026

`server/tiktok-router.mjs` adalah resolver bersama di atas primitive `extractor.analyzeLocal`, browser akun yang sudah tersedia, dan layanan Apify `public-scraper.mjs`. `analyze` tetap entrypoint Downloader/Batcher. Dua kegagalan teknis/5menit membuka jalur Apify terlebih dahulu15menit; satu probe memulihkan lokal. Gate akun lebih tinggi prioritasnya daripada health extractor/cache. API429 dibatasi pada jalur cloud, tidak dianggap sesi sosial expired.

Penyimpanan JSON atomik tetap dipakai: `tiktok-routing.json` untuk health/gate/Settings, `bookmark-snapshots.json` untuk daftar per fingerprint akun, `public-scraper.json` untuk run/ref/reserve, dan `queue.json` untuk manifest/progress/hash/referensi sumber. Serializer publik tidak mengekspos ref/token/sumber bertanda tangan. Run otomatis baru tidak menyimpan URL CDN bertanda tangan pada disk; dataset di-hydrate memakai token asal. Jalur profil legacy tetap kompatibel.

Batcher menolak cleanup di server. Pipeline transfer/PNG/MP4/ZIP/history dan DPAPI lama dipakai ulang. Tidak menambah SQL, provider SDK, antrean cleanup, browser permanen baru atau integrasi ASTRA. Bukti/batas: docs/TIKTOK_ROUTING_VERIFICATION_20261204.md.

# Delete History - 1 Desember 2026

Pemilik state tetap createTransfers di server/transfers.mjs; tidak ada perubahan struktur modul, dependency, launcher atau endpoint lama. POST /api/history/preview menerima IDs opsional dan includeTestMedia, menyimpan snapshot server-side 5 menit (maksimum 20 preview). POST /api/history/delete menerima token sekali pakai. Queue dan bundle dipersist dengan pemulihan map bila penyimpanan gagal; file yang terlanjur dihapus tidak dapat dipulihkan otomatis. Retry menerima file yang sudah hilang.

Validasi ancestor menolak symlink/junction, output source/internal dilindungi, referensi path Windows dinormalisasi. Dialog native di index.html dan app.js memakai showModal(), preview revision, safe autofocus dan SSE/refreshQueue existing. Tombol cache lama mempertahankan kontraknya.

Media tes terdaftar menggunakan .bmz-test-media.json di runtime tes, format BMZ_TEST_MEDIA_V1, completed:true, PID producer yang terbukti mati, daftar file relatif, dan queue terminal. Legacy tanpa marker hanya menerima output proof yang dibuktikan laporan browser-download.json/live-result.json. Di Windows, inventaris proses node/java/javaw/python/pythonw/yt-dlp/gallery-dl/ffmpeg/ffprobe harus membuktikan tidak ada producer lain selain server saat ini; error/ambigu gagal tertutup. Gate diulang saat konfirmasi. Proses lain yang tidak terkait pun dapat menyebabkan skip konservatif. Backup/checkpoint tidak masuk cakupan. Tidak memindai seluruh target/verification untuk penghapusan.

# Arsitektur BMZ - backend Node, 15 November 2026

`npm start` menjalankan server/server.mjs. Node HTTP melayani UI vanilla existing
pada loopback, memeriksa Host/Origin/Sec-Fetch-Site, CSP, batas body dan static
path. Tidak ada backend Java atau proxy ke JAR. Browser dibuka setelah siap.

- core.mjs: konfigurasi .env/environment, atomic JSON, subprocess tanpa shell,
  pembatasan output/timeout/cancel, multipart dan pengiriman file.
- extractor.mjs: normalisasi URL, pipeline/fallback yt-dlp/gallery-dl,
  plugin Instagram, cache metadata, keputusan format TikTok dan download CLI.
- transfers.mjs: antrean/history, concurrency/retry/pause/resume, settings,
  delivery, bundle dan cache. Event perubahan diteruskan sebagai SSE queue.
- zip.mjs: streaming ZIP64 STORE tanpa dependency baru; tidak recompress media.
- accounts.mjs: cookies/DPAPI, identity/context, worker stdio existing,
  bookmark listings, Batcher, verified unmark. profiles.mjs menangani draft
  media/profil, crop, decoder CLI dan fetch URL dengan DNS pinning/SSRF guards.
- maintenance.mjs: utility check, arsip cache development, updater staged/smoke/
  backup/rollback. Lock bersama mencegah update berjalan bersamaan dengan server.

Data JSON, .storage.dpapi, .context.json dan cookies menggunakan lokasi/schema
lama. Resume memakai direktori ID media Java yang tervalidasi jika sudah ada,
sehingga .part dan selection.json lama tidak dipindahkan. Folder data pengguna
asli tidak digunakan dalam pengujian migrasi.

Windows named pipe menjadi pemilik runtime yang dilepas OS saat crash. Lock
file runtime hanya dipulihkan bila format/kind/nonce valid dan PID terbukti mati;
lock aktif/unknown/maintenance tetap ditolak. Runtime cookie/browser baru hanya
dibersihkan dengan marker Node dan pemilik/worker terbukti tidak aktif. Tidak
menghentikan PID dari metadata lama. DACL privat hanya untuk current user tanpa
meminta privilege audit. DPAPI tetap memerlukan akun Windows asal.

Transfer file/ZIP baru mengakui delivery setelah stream selesai dan status
tersimpan; gagal/interrupted mempertahankan file dan memulihkan READY. Unmark
memerlukan semua media selesai, akun/context sesuai dan proof server-side untuk
X/TikTok. Tidak ada replay mutation setelah restart. HTTP selesai tidak membuktikan
Save As pengguna selesai. Media cache memakai token snapshot/revalidasi/guard
antrean, bukan menjalankan script cleanup.

Utility yt-dlp, gallery-dl, FFmpeg dan Playwright tetap diperlukan. .venv adalah
runtime utility upstream; Java/Maven/Electron tidak menjadi runtime aktif.
Arsip `_trash/legacy-20261115` dan backup penuh memungkinkan rollback source,
tanpa menimpa data pengguna yang lebih baru. Belum ada kemasan Electron/build step
Node terpisah; source ESM langsung dijalankan dan diuji oleh Node.
