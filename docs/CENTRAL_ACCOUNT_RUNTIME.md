# Central account session runtime

Patch 7 Oktober 2026. Login TikTok, Instagram dan X dilakukan dari Settings; Downloader tetap single-post.

## CENTRAL AUTH dan AccountSessionManager

Settings Connect/Reconnect membuka browser milik BMZ untuk login, 2FA/challenge. Password tidak diminta atau disimpan oleh UI BMZ. Setelah authentication cookie dan identity dari navigasi account sendiri valid, state disimpan encrypted dan browser login ditutup.

AccountSessionManager mengorkestrasi CookieService, SessionProvider dan RuntimeManager existing/new. Cookie store shared tetap satu; browser state tambahan terikat fingerprint auth cookie yang sama. Downloader menggunakan SessionProvider/shared jar ketika auth diperlukan, tanpa profile lookup atau Favorites crawling. Policy anonymous-first dan explicit legacy extractor configuration dipertahankan.

Scraper/Batcher meminta session pusat. TikTok Favorites/media/unmark memakai browser background; Instagram Saved/X Bookmarks memakai identity account dan extractor shared-session existing. Koleksi Saved Instagram existing dipertahankan hanya jika milik account aktif. Tidak ada URL profil manual atau tab platform yang harus dibuka pengguna.

## RUNTIME dan RuntimeManager

RuntimeManager memiliki satu worker Node via stdin/stdout privat. Context platform dibuat lazy, terisolasi per platform, dan dipakai ulang. Platform lain sleeping. Worker memakai Playwright yang sudah ada dan Chromium/Chrome/Edge/Brave milik BMZ, dengan temporary profile sendiri. Browser pribadi pengguna tidak ditempeli.

- Startup/metadata Settings tidak membuat browser atau account worker.
- Idle default 300 detik; BMZ_BROWSER_IDLE_SECONDS dapat mengaturnya.
- Idle menutup context/browser; worker exit saat semua context sudah ditutup.
- Login window dibatasi 5 menit.
- Request berikutnya memulihkan auth secara lazy.
- Operasi worker diserialkan; mutation batch tetap berurutan. Per-platform queues hanya diperlukan bila throughput lintas platform dibutuhkan.

## SECURITY dan restore

Persistent files mengikuti BMZ_DATA, default data:

| Data | File/folder |
| --- | --- |
| Shared extractor cookie jar | cookies/<platform>.dpapi |
| Browser cookies/localStorage/IndexedDB | cookies/<platform>.storage.dpapi |
| Identity/context metadata | cookies/<platform>.context.json |
| Plaintext jar sementara, owner ACL + lease | cookies/runtime-<uuid>/ |
| Browser temporary data, owner ACL + lease | browser-runtime/runtime-<uuid>/ |

DPAPI CurrentUser dan ACL owner memakai SecureSessionStorage existing. Tidak ada custom crypto/key atau persistent plaintext auth. State browser dipulihkan memakai [Playwright storageState](https://playwright.dev/docs/api/class-browsercontext#browser-context-storage-state). State account lain tidak digunakan; cookies-only lama dapat memulihkan identity saat account diminta.

Raw auth hanya berada di backend, pipe privat dan browser BMZ. Frontend menerima metadata/status/media. Private worker modules berada di luar direktori web static. Log hanya platform, action/failure code, runtime start/stop dan post ID/verification. Browser exception tidak diteruskan mentah. Tidak ada cookies, token, password, authorization header atau full storage state dalam log.

## Shutdown, Disconnect dan crash recovery

Shutdown mempertahankan auth encrypted, termasuk session dengan legacy stay-login false. Preference lama tetap valid tetapi shutdown tidak lagi berarti logout. Hanya explicit Disconnect/legacy explicit clear yang menghapus auth. Disconnect menutup runtime platform, menghapus auth/context platform itu, dan menginvalidasi cache/listing; account lain dan download tetap ada.

Central shutdown memakai cancellation/pause QueueService existing, menutup worker stdin, menunggu context/browser close, melepas handles/lease, dan membersihkan runtime folders. SSE ditutup agar UI tidak menahan graceful shutdown. Parent JVM berhenti mendadak menutup pipe sehingga worker juga menutup browser.

run.ps1/run.bat memakai Windows Job Object dengan JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE untuk JVM dan descendants milik launcher. Penutupan launcher/CMD paksa ikut menghentikan process tree tersebut. Browser pengguna bukan anggota job. Referensi: [Microsoft Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects).

Recovery hanya menyentuh folder runtime UUID dalam root BMZ, tanpa mengikuti symlinks. Lease aktif dilindungi; stale worker dicocokkan PID + start time sehingga PID reuse tidak dianggap ownership. Metadata invalid tidak mengizinkan penghentian proses tidak dikenal. Cleanup file terkunci ditunda. Download/media pengguna tidak dibersihkan. Partial files tetap tersedia untuk resume; unmark tidak direplay saat restart.

## UI REMOVED

Scraper/Batcher tidak mempunyai Login via Browser, Use Browser Session, Logout, Stay Login, Import Cookie, connector setup, session selector, Save Profile Link atau URL profil manual. Status singkat dan Open Settings tetap ada. Settings mempertahankan card/layout existing dan memakai Connect/Reconnect/Manage/Disconnect. Cookie import compatibility tetap tersedia sebagai Advanced session import di Settings.

TikTok tetap memiliki Select All, Unselect All, 0 selected setelah load/refresh, Download with Unmark/Keep Marked, hasil per item dan media overlay. Profile lokal, media cards, download destination/progress dan navigasi dipertahankan.

## TikTok Favorites dan Download with Unmark

Favorites: manager -> restore/reuse authenticated context -> own Favorites internally -> existing DOM/native response reader -> validated listing.

Unmark: completed chosen media + completed browser delivery -> original session binding -> native Favorite control -> fresh Favorites -> exact post ID + terminal native pagination -> BMZ state.

Tidak ada guessed private endpoint, signature/token statis atau koordinat. Shared DOM helper dipakai oleh runtime dan legacy bridge. DOM failure code diserialkan agar rate limit/expiry tidak hilang melewati browser IPC.

HTTP 200/optimistic toggle saja tidak cukup. Hanya proof lengkap menghasilkan UNMARKED. Still present/incomplete/unknown tetap UNMARK_FAILED; file dan kartu dipertahankan. Download failed/Keep Marked tidak melakukan mutation; rate limit menghentikan item berikutnya tanpa retry/bypass.

## File baru

- Java: AccountSessionManager.java, RuntimeManager.java, AccountRuntimeController.java, RuntimeController.java di src/main/java/com/bmz/downlod/.
- Worker: worker.mjs, platforms.mjs, tiktok.mjs di src/main/resources/account-runtime/.
- Launcher helper: scripts/windows-job.ps1.
- Tests: AccountSessionManagerTest.java, AccountRuntimeControllerTest.java di src/test/java/com/bmz/downlod/.
- Browser checks: verification/account-runtime-fixture.mjs, verification/central-account-runtime.mjs.
- Laporan ini.

## File diubah

- Java: CookieService, SessionProvider, AccountController, BatcherService, ApiController.
- UI: index.html, app.js, profile.js.
- Shared DOM helpers: tiktok.js, bookmark-actions.js, favorites-evidence.js.
- Launcher/setup: run.ps1, setup.ps1.
- NPM: package.json/package-lock.json; Playwright existing dipromosikan ke runtime, supported range dipertahankan.
- Checks: eslint.config.mjs, CookieServiceTest, profile-settings.mjs, ui-smoke.mjs.
- README dan docs BATCHER, SCRAPER, PROFILE_SETTINGS, TIKTOK_SESSION_UNMARK.

DownloadService, QueueService, MediaResolver dan extractor adapters tidak ditulis ulang.

## Tests dan process/RAM evidence

Hasil akhir: **272 Java tests, 0 failures/errors/skipped**, BUILD SUCCESS; ESLint/Prettier lulus. Semua 12 skenario browser/backend fixture lulus, 6 file PNG fixture berhasil diterima browser, tanpa JS errors.

Startup browser/worker: 0. Setelah idle: 0 account runtime processes. Sampel sebelum shutdown: 11 owned child processes, 604037120 bytes RAM; setelah graceful shutdown: 0 processes / 0 bytes. Forced launcher close: 0 processes / 0 bytes. Browser pemanggil tetap hidup. Ketiga account fixture tetap Connected setelah restart, tanpa browser/worker eager startup. PID + start time diperiksa; console host backend dipertahankan selama backend aktif dan ikut berhenti saat exit.


- Java tests/build: verification/logs/central-runtime-verify.log.
- ESLint/Prettier: verification/logs/central-runtime-lint.log.
- Owned browser/backend test: verification/results/central-account-runtime.json dan verification/logs/central-runtime-browser.log.
- Profile regression: verification/logs/central-runtime-profile-regression.log.
- Downloader/Scraper UI regression: verification/logs/central-runtime-ui-regression.log.

Browser test memakai situs dan extractor fixture, tanpa kredensial sosial asli. Settings/session persistence, backend queue, file delivery, bytes file yang disimpan browser, DOM mutation, fresh Favorites proof, idle/restart dan process ownership diperiksa. PNG fixture dibuat lokal oleh extractor fixture; bukan download TikTok asli. PID comparison menggunakan start time. Console host backend dibedakan dari browser/account worker saat idle, dan tetap harus berhenti saat backend exit.

## Limitation dan live acceptance

**Login/Favorites/unmark TikTok, Instagram dan X asli belum diverifikasi.** Fixture tidak membuktikan headless compatibility, layout localized, device-bound session, challenge atau native response format pada account asli. Jika restore/automation ditolak, operasi berhenti dan Reconnect tersedia di Settings; tidak ada bypass.

Playwright storageState mencakup cookies/localStorage/IndexedDB, bukan seluruh browser memory/sessionStorage. State lain yang benar-benar diperlukan harus diaudit melalui account/runtime nyata. Favorites sangat besar dapat melebihi budget verification 45 detik atau tidak memberi terminal evidence; hasil tetap UNMARK_FAILED daripada sukses palsu.

Browser-native download membuktikan transfer selesai, bukan pilihan penyimpanan file pengguna. Save As/destination existing dipertahankan. Gunakan run.bat untuk jaminan kernel Job Object; graceful shutdown/worker EOF juga bekerja pada direct Java start, tetapi forced kill tanpa launcher tidak memberi jaminan kernel untuk seluruh legacy extractor descendants.

Live Definition of Done masih memerlukan login account asli dari Settings, restart tanpa login ulang, Favorites/Saved/Bookmarks tanpa tab manual, satu target Favorite untuk Download with Unmark, pemeriksaan post ID benar-benar hilang pada account sama, serta close launcher dengan 0 BMZ-owned browser/worker processes. Keberhasilan fixture bukan klaim keberhasilan account asli.

## Paket dan penggunaan

Node.js 22+ dan Playwright runtime diperlukan; setup.bat memeriksa/memasang package. Browser memakai Chromium Playwright yang tersedia atau Chrome/Edge/Brave terpasang; BMZ_BROWSER_EXECUTABLE dapat menentukan executable.

JAR final telah dipasang di target/downlod-1.0.0.jar setelah aplikasi terverifikasi tidak berjalan; checksum sama dengan target/central-runtime-final-build/downlod-1.0.0.jar. Versi sebelumnya dicadangkan di target/downlod-before-central-runtime-20261007.jar. Aplikasi tidak dijalankan otomatis. Jalankan run.bat, refresh UI lalu Connect/Reconnect dari Settings. Browser Bridge tidak diperlukan. Tambahan test recovery memastikan metadata stale kosong dibersihkan tanpa menyentuh lease aktif atau profil tidak terkait.
