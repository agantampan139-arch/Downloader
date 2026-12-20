# TikTok session dan verified unmark

> Update 7 Oktober 2026: login memakai owned browser runtime dari Settings,
> tanpa Bridge/tab platform manual. Auth dipertahankan saat shutdown.
> Ikuti [CENTRAL_ACCOUNT_RUNTIME.md](CENTRAL_ACCOUNT_RUNTIME.md) untuk flow terbaru.
> Catatan bridge/session di bawah merupakan hasil patch sebelumnya.


Patch terfokus, 6 Oktober 2026. Tidak ada dependency baru.

## 1. Root cause

Audit source menemukan dua celah nyata pada jalur lama:

- `bookmark-actions.js` menganggap hydration/SSR `collected:false` sebagai bukti
  bahwa post sudah tidak tersimpan. Jalur itu dapat mengembalikan `removed:true`
  tanpa menekan kontrol Favorite, walaupun post masih ada di Favorites.
- Background hanya memuat ulang post dan memeriksa state tombol/SSR; tidak
  memuat ulang Favorites dan tidak memeriksa post ID terhadap daftar terbaru.
- Pembacaan Favorites/media mengimpor ulang cookies browser, sehingga consumer
  dapat mengganti session pusat tanpa memastikan account/context Settings cocok.

Ini temuan dari source dan reproduksi fixture. Trace akun TikTok pengguna belum
tersedia; penyebab penolakan spesifik pada akun asli belum dapat dikonfirmasi.

## 2. Mutation sekarang

Setelah semua media pilihan selesai diproses dan terkirim ke browser:

1. Validasi account/context Settings dan fingerprint auth cookie store browser.
2. Muat Favorites fresh dan pastikan post ID memang tersimpan.
3. Gunakan tab TikTok authenticated existing pada cookie store yang sama.
4. Buka post, temukan satu kontrol Favorite native dan klik sekali. Tidak ada
   koordinat hardcoded, guessed private endpoint, static signature atau token.
5. Periksa rate limit/auth rejection dan lakukan verification fresh.

Jika state ARIA/hydration tidak jelas, membership Favorites fresh merupakan
prasyarat klik. Ambiguitas kontrol, challenge, rate limit atau session berubah
menghasilkan failure; tidak ada blind retry/bypass. TikTok mutations diserialkan.

Pilihan postingan/media disalin saat tombol ditekan. Setiap item menjalankan
transaksi download -> unmark -> verification sebelum item berikutnya.
Download gagal tidak pernah meminta unmark. Keep Marked tidak melakukan mutation.
Download berhasil + unmark gagal mempertahankan hasil download dan kartu.

## 3. Verification

Bridge kembali ke profil account Settings, memuat ulang tanpa cache, memilih
Favorites lalu membaca daftar berdasarkan TikTok post ID, termasuk pagination.
`favorites-evidence.js` mengamati respons fetch/XHR native yang benar-benar
berasal dari halaman. Request tidak dibuat ulang atau diubah. Observer memilih
request Favorites/collect saat panel Favorites aktif, dan hanya menyimpan ID
serta terminal pagination; respons feed lain diabaikan.

`UNMARKED` membutuhkan semuanya:

- post ID dan context ID sama dengan transaksi;
- sumber proof `FAVORITES_RELOADED`;
- post tidak ditemukan;
- bukti native pagination lengkap sesuai daftar DOM yang telah dibaca;
- account/context Settings masih valid.

HTTP 200, tombol berubah, hydration `collected:false`, settled DOM, boolean
`removed:true`, serta absence pada halaman parsial tidak cukup.
Post masih ada -> `UNMARK_FAILED`. Bukti tidak lengkap/format native berubah ->
`verification_incomplete`, kartu dipertahankan. Scan dibatasi waktu 45 detik;
koleksi sangat besar dapat gagal dikonfirmasi daripada memberikan sukses palsu.
Hanya hasil verified UNMARKED yang menghapus kartu BMZ.

State: PENDING, DOWNLOADING, DOWNLOADED, UNMARKING, UNMARKED, DOWNLOAD_FAILED,
UNMARK_FAILED, SESSION_EXPIRED. Phase internal lama tetap dipertahankan untuk
kompatibilitas workflow lain. Hasil download tidak di-rollback.

## 4. Session

Settings > Connected Accounts menggunakan SessionProvider/CookieService existing
sebagai AccountSessionManager. Settings merupakan satu-satunya penulis session
pada flow browser Scraper/Batcher; kedua consumer hanya memvalidasi/memakai sesi.
Tidak ada browser profile atau session baru untuk Batcher.

Connect TikTok membaca identity account dari tab authenticated. URL profil
dihasilkan internal dari username itu; field TikTok manual disembunyikan.
Context metadata/fingerprint terikat pada auth session Settings. Reads Favorites,
reads media, preflight mutation dan completion proof memeriksa binding yang sama.
Disconnect/reconnect/context changed membatalkan binding transaksi lama.
Sesi cookie existing tetap terenkripsi Windows DPAPI CurrentUser dan memakai
ACL/runtime lease existing. Metadata context tidak mengandung raw cookies/token.

Raw cookies hanya berada di isolated extension world dan request langsung ke API
lokal; tidak dikirim ke application page world. Frontend menerima metadata/status.
Log `[TikTokUnmark]` memuat post_id, session valid, mutation requested,
verification absent/still_present/not_confirmed dan result. Tidak ada cookies,
token, header authorization, password atau full session dalam log.

Jika TikTok cookies lama belum memiliki identity browser, reconnect dari Settings
untuk menggunakan Favorites/unmark. Cookie store lama tetap tersedia untuk
extractor/Downloader sesuai policy sebelumnya.

## 5. File yang diubah

Production backend:

- `src/main/java/com/bmz/downlod/CookieService.java`
- `src/main/java/com/bmz/downlod/SessionProvider.java`
- `src/main/java/com/bmz/downlod/AccountController.java`
- `src/main/java/com/bmz/downlod/BookmarkService.java`
- `src/main/java/com/bmz/downlod/BatcherService.java`
- `src/main/java/com/bmz/downlod/BatcherController.java`
- `src/main/java/com/bmz/downlod/ApiController.java`

Production UI/bridge:

- `src/main/resources/static/index.html`
- `src/main/resources/static/js/app.js`
- `src/main/resources/static/js/profile.js`
- `src/main/resources/static/browser-extension/manifest.json`
- `src/main/resources/static/browser-extension/background.js`
- `src/main/resources/static/browser-extension/content.js`
- `src/main/resources/static/browser-extension/tiktok.js`
- `src/main/resources/static/browser-extension/bookmark-actions.js`
- `src/main/resources/static/browser-extension/favorites-evidence.js` (baru)

Tests/checks:

- `src/test/java/com/bmz/downlod/TikTokSessionTest.java` (baru)
- `src/test/java/com/bmz/downlod/BatcherServiceTest.java`
- `src/test/java/com/bmz/downlod/BookmarkServiceTest.java`
- `src/test/java/com/bmz/downlod/ApiIntegrationTest.java`
- `src/test/java/com/bmz/downlod/TikTokPhotoCacheTest.java`
- `src/test/java/com/bmz/downlod/ProfileSessionTest.java`
- `verification/tiktok-session-unmark.mjs` (baru)
- `verification/ui-smoke.mjs`
- `verification/batcher.mjs`
- `verification/profile-settings.mjs`

Dokumentasi: README.md, docs/BATCHER.md, docs/SCRAPER.md,
docs/PROFILE_SETTINGS.md, dan laporan ini.

## 6. Auth UI yang dihapus

Scraper/Batcher tidak lagi menyediakan Login via Browser, Use Browser Session,
Logout, Stay Login, Import cookies, browser connector setup, atau tombol yang
mengarahkan ke auth Scraper. Pengelolaan ini berada di Settings > Connected Accounts.
Status ringkas dan Open Settings tetap tersedia. TikTok manual profile/source URL
hilang. Input source X/Instagram yang dibutuhkan workflow existing dipertahankan.

TikTok Batcher menambah Select All / Unselect All, hitungan pilihan, dua tombol
batch dan hasil per item. Default setelah load/refresh tetap 0 selected.
Scraper selection terpisah dari Batcher; tidak ada state media lintas fitur.

## 7. Test result

- Maven verify: **267 tests, 0 failures, 0 errors, 0 skipped**, BUILD SUCCESS.
  Bukti: `verification/logs/tiktok-session-final-verify.log`.
- ESLint + Prettier lulus: `verification/logs/tiktok-session-lint.log`.
- TikTok real MV3 bridge + real Settings/session/Favorites/media backend memakai
  browser profile terisolasi dan situs fixture. Download transport/job fixture
  dimock; ini bukan actual TikTok download. Cek immutable batch, sequential
  mutation, stale SSR/ARIA, HTTP 200 refusal, incomplete pagination/feed evidence,
  Keep Marked, download failure, rate limit dan wrong browser session.
  Bukti: `verification/results/tiktok-session-unmark.json` dan
  `verification/logs/tiktok-session-ui-final.log`.
- Backend tests memeriksa actual file/delivery preconditions, proof salah post,
  boolean-only success, partial/absent proof, context changed dan session security.
- Downloader/UI regression lulus:
  `verification/logs/tiktok-session-ui-regression.log` dan
  `verification/logs/tiktok-session-download-status-regression.log`.
- X/Instagram Batcher regression lulus:
  `verification/logs/tiktok-session-x-instagram-regression.log`.
- Profile/Settings regression lulus: avatar/banner/crop, media format, Cancel/Save,
  actual fixture bridge consent, local disconnect, input Downloader tetap,
  mobile 320/390px dan tidak ada JS errors.
  Bukti: `verification/logs/tiktok-session-profile-regression.log`.
  Check resize menunggu rendering cycle ResizeObserver sebelum membandingkan crop;
  tidak mengubah crop implementation atau assertion tolerance.

Downloader tetap single-post URL, tanpa profile inspection, Favorite discovery,
atau crawling tambahan. Nama/path/output, history, retry/resume dan file delivery
existing dipertahankan. Profile UI/media/crop dan workflow X/Instagram tetap.

## 8. Apakah Favorites TikTok asli berubah?

**Belum diverifikasi. Tidak ada mutation terhadap akun TikTok asli oleh Codex.**
Fixture server Favorites benar-benar berubah pada skenario success dan tidak
berubah pada refusal, tetapi fixture bukan bukti akun TikTok asli.
`liveTikTokAccountTested=false`, `fixturesOnly=true` pada hasil pemeriksaan.

## 9. Failure reason dan langkah live yang masih wajib

Browser connector Codex mengembalikan `No browser is available`; browser list
kosong. Permintaan sambungan browser dan URL satu Favorite target telah diajukan,
namun belum tersedia. Tidak ada captured native request/response akun pengguna.
Diagnostic source/fixture sudah disanitasi; tidak mengklaim live success.

Reload BMZ Browser Bridge v1.7.0, refresh aplikasi dan tab TikTok, reconnect
TikTok dari Settings agar identity/context tersimpan. Live acceptance yang masih
harus dilakukan: pilih satu Favorite target, Download with Unmark, pastikan file
tersimpan, refresh Favorites pada account/browser sama, lalu pastikan post ID
hilang. Jika post tetap ada, hasil harus UNMARK_FAILED; ambil sanitized post_id,
result code dan verification status untuk diagnosis. Definition of Done akun
TikTok asli belum terpenuhi sampai langkah ini berhasil.

## Artefak dan status aplikasi

JAR final siap: `target/tiktok-session-final-build/downlod-1.0.0.jar`.
Build/package selesai setelah perubahan terakhir; lint dan browser fixture akhir lulus.
Server test terisolasi dihentikan dan sesi fixture TikTok dibersihkan.

Aplikasi yang sedang berjalan masih memakai JAR lama `target/downlod-1.0.0.jar`.
Automatic approval review menolak penggantian JAR + restart aplikasi aktif dengan
alasan `blocked by policy`, tanpa rincian tambahan. Tidak ada restart/penggantian
JAR aktif yang dilakukan. Setelah menutup aplikasi, salin JAR final ke
`target/downlod-1.0.0.jar`, lalu jalankan `run.bat` kembali. Reload extension
v1.7.0 juga diperlukan. Tidak ada perubahan configuration/data akun pengguna
oleh proses deployment yang ditolak tersebut.
