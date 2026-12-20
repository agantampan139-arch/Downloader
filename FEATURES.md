# Batcher read-only dan routing TikTok — 4 Desember 2026

- Batcher hanya membaca Favorites/Saved/Bookmarks dan mengunduh; cleanup ditolak server. Likes tidak ikut dipilih/dihapus.
- Downloader dan Batcher TikTok berbagi routing lokal/Apify; dua kegagalan teknis dalam5menit mengaktifkan Apify terlebih dahulu selama15menit. Challenge/auth/rate limit TikTok menjeda pekerjaan, bukan menyuruh update atau melewati verifikasi.
- Settings menyimpan toggle/plafon routing otomatis (default USD0.05/run, USD1/bulan UTC); key tetap DPAPI/env. Reservasi konservatif melindungi biaya yang dilaporkan terlambat. Snapshot akun, referensi run dan hash media mendukung recovery tanpa run berbayar ganda.
- Validasi:127 test, lint/check, browser Downloader/Batcher tiga platform tanpa mutation, serta live TikTok satu MP4 dan tujuh PNG. Koleksi privat asli belum diuji live. Rincian: docs/TIKTOK_ROUTING_VERIFICATION_20261204.md.

# Scraper profil publik dengan Apify — 4 Desember 2026

- Scraper membaca media profil publik TikTok, Instagram, dan X melalui tiga Actor Apify di Settings, memakai satu token terenkripsi. Batcher mengurus pembacaan bookmark/Favorites milik akun terhubung tanpa unmark.
- Run dimulai eksplisit, dengan batas 1–100 postingan dan biaya USD0.01–1/run (default USD0.10). Memilih media dan download ZIP PNG/MP4 memakai hasil run; tidak menjalankan Actor ulang otomatis.
- Uji asli menghasilkan foto Instagram/X dan video TikTok, lalu ketiga ZIP diterima Chrome. Tes lokal dan browser memakai data terisolasi; bookmark asli tidak diubah.
- Bukti, batas pengujian, dan perbaikan parameter TikTok: docs/PUBLIC_SCRAPER_APIFY_20261204.md.

# Delete History - 1 Desember 2026

Uji publik terbaru: video dan foto TikTok/Instagram/X berhasil melalui UI Chrome
dan server Node nyata tanpa sesi akun. Satu URL video TikTok pembanding ditolak
karena IP diblokir (challenge_required), sedangkan video TikTok lain berhasil.
Enam attachment hasil tes dapat ditemukan oleh preview cleanup Delete History.
Bukti/batas: docs/LIVE_PUBLIC_DOWNLOAD_TEST_20261201.md. Ini tidak membuktikan
seluruh URL, akun authenticated atau live unmark berfungsi.

- Delete per item dan Delete All History di Downloader/Download Status; dialog preview dengan OK / Cancel dan opsi sisa media pengujian (default off).
- Endpoint baru POST /api/history/preview dan /api/history/delete; token sekali pakai 5 menit, revalidasi state/file, persist queue dan SSE existing.
- File bersama, paused/READY, partial belum terkirim, unmark PENDING/REMOVING dan bundle belum selesai dilindungi. Bundle selesai dihapus seluruh anggota bersama.
- File di luar cakupan dipertahankan dan dilaporkan. Kegagalan cleanup mempertahankan catatan untuk retry; penghapusan file permanen tidak dapat dibatalkan.
- Hasil tes hanya pada output terverifikasi target/browser-download-* dan target/update-runtime; arsip backup/checkpoint tetap utuh. Runtime ambigu dilewati.
- Bukti dan batas: docs/superpowers/plans/2026-12-01-delete-history.md; verification/delete-history.mjs memakai HTTP/browser nyata dan data terisolasi.

# Fitur BMZ - migrasi Node, 15 November 2026

| Fitur | Source aktif | Bukti/batas |
|---|---|---|
| Start UI browser | server/server.mjs, core.mjs | npm start runtime Node, health/utilities/shutdown terisolasi |
| Analyze/download IG/X/TikTok, format/audio/fallback | extractor.mjs | 26 focused tests; TikTok publik nyata via UI 9.475.491 byte, hash sama dengan Java |
| Queue/history/pause/resume/retry | transfers.mjs | 16 focused tests termasuk resume .part/selection.json Java |
| Satu ZIP, delivery dan partial failure | transfers.mjs, zip.mjs | HTTP/browser integrasi nyata + ZIP64/CRC dibaca ulang Python |
| Sesi/akun/Scraper/Batcher/unmark | accounts.mjs, account-runtime/* | 7 focused tests; mock mutation/fresh proof; akun asli belum diuji |
| Avatar/banner/crop/GIF/video | profiles.mjs, static/js/profile.js existing | 4 focused tests, browser view/profil existing |
| Cache UI | transfers.mjs, static/js/app.js | token/state/file revalidation, fixture OK/Cancel; hanya data uji |
| Refresh/menu/autoload | UI existing | fixture baseline + browser nyata dengan backend Node |
| Maintenance | maintenance.mjs | 7 focused tests stage/smoke/rollback/lock; CLI check utility asli |
| Crash recovery | server.mjs, accounts.mjs | forced-exit/restart nyata pada temp; plaintext stale milik Node dibersihkan |

SSE, metadata/preview, pilihan sebagian, opsi nama file, settings dan fail-closed
unmark tetap menjadi kontrak. Pengujian tidak menyentuh sesi/media asli. Tidak
ada klaim live IG/X/authenticated TikTok/unmark semua platform atau benchmark
RAM/startup/throughput. Electron, Immich dan cutter belum diimplementasikan.

Bukti: docs/NODE_MIGRATION_FINAL_20261115.md dan verification/node-migration-final-20261115/.
