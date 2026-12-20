# Profile, Settings dan shared account sessions

> Update 7 Oktober 2026: login memakai owned browser runtime dari Settings,
> tanpa Bridge/tab platform manual. Auth dipertahankan saat shutdown.
> Ikuti [CENTRAL_ACCOUNT_RUNTIME.md](CENTRAL_ACCOUNT_RUNTIME.md) untuk flow terbaru.
> Catatan bridge/session di bawah merupakan hasil patch sebelumnya.


Patch additive untuk backend Java 21/Spring Boot dan UI HTML/CSS/JavaScript existing.
Tidak ada framework, library icon, crop library, DB, atau dependency baru.

## Cara pakai

1. Klik Profile Card sidebar, kemudian Edit Profile.
2. Pilih avatar JPG/PNG/WEBP atau banner JPG/PNG/WEBP/GIF/MP4/WEBM dari file atau URL publik.
3. Atur drag, Zoom/Scale, horizontal/vertical, grid 3x3 (default ON), Center/Reset.
   Avatar memakai crop lingkaran 1:1. Banner default 3:1; tersedia 16:9, 4:1 dan Free
   (rasio lebar/tinggi 1?6). Grid mengikuti crop frame; source di luar frame tetap terlihat.
4. Apply mengubah draft. Save meng-commit media dan metadata; sidebar/Profile langsung
   diperbarui. Cancel media maupun Cancel Profile mempertahankan profil tersimpan.
5. Settings > Connected Accounts: install/reload BMZ Browser Bridge v1.7.0, refresh
   aplikasi, Connect, login di browser, lalu Gunakan sesi browser.
6. Manage menyediakan stay login. Username TikTok berasal dari browser authenticated,
   read-only; label username opsional X/Instagram tetap tersedia. Username lokal BMZ
   tetap terpisah. Disconnect menghapus session aplikasi per platform. Login, import,
   dan setup bridge Scraper/Batcher hanya tersedia di Settings.

TikTok session update: [TIKTOK_SESSION_UNMARK.md](TIKTOK_SESSION_UNMARK.md).
Laporan test Profile di bagian akhir berasal dari patch Profile sebelumnya;
regresi terbaru tercatat pada laporan TikTok.

## Audit dan batas modul

- Framework/routing: Spring Boot REST API; view switch JS menjaga view lama tetap mounted.
- Persistence existing: Config.data()/BMZ_DATA, settings/history/bookmarks JSON dan CookieService.
- Auth existing: browser bridge dengan consent click pengguna, CookieService, SessionProvider,
  ExtractorRuntime, serta InstagramAdapter/XAdapter/TikTokAdapter.
- ProfileService menyimpan media/config tanpa mengakses resolver atau downloader.
- ProfileController hanya mengekspos profile read/save, stage file/URL, discard dan local media.
- profile.js/css menangani Profile/Card, draft media editor dan Settings. app.js hanya
  menambah dua view, event view, dan batas kecil untuk shared UI/session refresh.
- AccountController adalah entrypoint Settings untuk **SessionProvider** existing, equivalent
  AccountSessionManager. Tidak ada manager/session store kedua.

## Profile dan Media Editor

Media baru distream ke staging, dibatasi ukurannya, diperiksa FFprobe dan didecode satu
frame dengan FFmpeg existing. Input corrupt/unsupported, URL invalid/non-media, network
error, ukuran berlebih, dan dimensi berlebih mendapat pesan UI. Browser harus berhasil
memuat preview sebelum Apply aktif. Rotasi media dari display-matrix dihitung pada dimensi.

Media source disimpan utuh; tidak di-stretch/reencode. Config berisi reference source lokal,
sourceType, mediaType, width/height, scale, positionX/Y, aspectRatio dan ratio.
Editor, final preview, Profile, dan sidebar memakai satu rumus cover/scale/posisi dan
ukuran pecahan CSS agar crop konsisten pada window kecil. Free tetap memakai frame landscape.

Save memindahkan media staging ke avatar/banner, lalu mengganti config secara atomic.
Profil lama tetap valid bila request validasi gagal. Config corrupt/media hilang menampilkan
placeholder dan warning tanpa menimpa config sampai pengguna Save. Media URL dicache
lokal; rerender tidak mengambil gambar dari internet lagi. Node media dipakai ulang;
video hidden/background dipause, video editor dibuang saat dialog ditutup, observer/event
media dibersihkan. Tidak memakai base64 besar dalam config atau temporary object URL.

## AccountSessionManager dan security

SessionProvider tetap menjadi API shared `getSession(platform)`. CookieService menjadi
satu store bersama, mempertahankan cookie-domain isolation dan stay-login per platform.

- Persistent cookie jar dienkripsi dengan Windows DPAPI **CurrentUser** melalui helper
  PowerShell/.NET bawaan. Tidak ada key lokal, password, atau secret di argument proses.
  Payload dikirim lewat stdin; output/error helper tidak dilog.
- ACL secret hanya mengizinkan owner. Extractor CLI membutuhkan Netscape cookie file:
  jar didekripsi lazily ke runtime directory dengan ACL owner-only, lalu dipakai bersama.
- Shutdown menghapus plaintext runtime. Runtime lease mencegah cleanup menyentuh instance
  aktif; startup membersihkan plaintext dari instance yang crash.
- Legacy cookies.txt di-upgrade pada saat dipakai; file lama dipertahankan jika enkripsi gagal.
  Import identik mempertahankan revision agar cache tidak invalid tanpa perubahan sesi.
- Disconnect menulis logout marker, menghapus DPAPI/runtime jar, menghapus label akun, dan
  menginvalidasi session serta listing/media cache platform tersebut. Platform lain tetap ada.
- Request DTO yang mengandung cookies memakai toString ter-redact untuk debug framework.
- Sesi gagal didekripsi bisa diganti lewat reconnect; tidak ada fallback ke plaintext storage.

Referensi API OS: [Microsoft ProtectedData / DPAPI CurrentUser](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata?view=netframework-4.8).

Settings menyajikan empat status: NOT_CONNECTED, CONNECTED, SESSION_EXPIRED, ERROR.
CONNECTED dengan verified=false berarti cookie authenticated tersedia, **akses platform
belum diverifikasi**; verified=true hanya setelah operasi authenticated berhasil. Cookie
expiry lokal dan auth rejection ditampilkan jelas; error auth mengarahkan ke
`Settings > Connected Accounts`. State internal Scraper lama tetap dipertahankan.

## Integrasi fitur lama

- Downloader: tetap analyze/download URL yang diberikan; policy anonymous-first existing
  tetap berlaku. Bila auth diperlukan, ExtractorRuntime meminta sesi shared yang sama.
  Session tidak memicu inspeksi creator, baca profile, bookmark atau crawling tambahan.
- Scraper: memakai SessionProvider di ExtractorRuntime untuk saved posts; sumber/bookmark
  X/Instagram tetap sama. TikTok membaca Favorites dari identity/session Settings;
  auth UI hanya di Settings.
- Batcher: memakai shared listing/session/resolver dan engine download existing.
  TikTok menambah snapshot selection multi-post dan verification Favorites fresh.
  Output, retry/resume, browser delivery, serta workflow X/Instagram tetap sama.
- Cache fingerprint kini membaca persistent DPAPI jar (legacy jar sebagai compatibility),
  termasuk logout marker, tanpa memaksa decrypt/read browser saat post publik berhasil.

## Lokasi persistent data

Semua lokasi mengikuti Config.data()/`BMZ_DATA`; default runtime data directory adalah `data`.
Tidak mengubah path download/output existing.

| Lokasi | Isi |
| --- | --- |
| `data/profile/profile.json` | Username lokal dan crop metadata; tidak ada secret |
| `data/profile/avatar/<uuid>.*` | Source avatar yang disimpan |
| `data/profile/banner/<uuid>.*` | Source banner, GIF/video utuh |
| `data/profile/staging/<uuid>.*` | Media belum di-commit; Cancel menghapus stage aktif |
| `data/accounts.json` | Label username akun opsional, tidak ada auth secret |
| `data/cookies/<platform>.dpapi` | Persistent session terenkripsi untuk Windows user |
| `data/cookies/runtime-<uuid>/` | Cookie jar plaintext sementara, ACL owner-only + lease |
| `data/cookies/preferences.json` | Preferensi stay login per platform |
| `data/cookies/<platform>.logged-out` | Guard logout terhadap login browser implicit |

Avatar dibatasi 16MB, banner 64MB, source 50 megapixel; transfer stream dibatasi waktu.
Cookie upload tetap maksimal 16MB meski batas multipart banner dinaikkan menjadi 64MB.
Storage Settings menampilkan lokasi dan ukuran tanpa menghapus data pengguna.

## File baru

- `src/main/java/com/bmz/downlod/ProfileService.java`
- `src/main/java/com/bmz/downlod/ProfileController.java`
- `src/main/java/com/bmz/downlod/AccountController.java`
- `src/main/java/com/bmz/downlod/SecureSessionStorage.java`
- `src/main/resources/static/js/profile.js`
- `src/main/resources/static/css/profile.css`
- `src/test/java/com/bmz/downlod/ProfileSessionTest.java`
- `verification/profile-settings.mjs`
- `docs/PROFILE_SETTINGS.md`

## File dimodifikasi

- `CookieService.java`: encrypted store, owner ACL, runtime cleanup, kompatibilitas import/stay login.
- `SessionProvider.java`: status ERROR untuk secure-storage failure.
- `ExtractorRuntime.java`: shared session untuk bookmarks, auth success/failure status dan reconnect error.
- `MediaResolver.java`: fingerprint untuk lokasi session terenkripsi/logout marker.
- `BookmarkService.java`: cek session availability tanpa decrypt saat membaca source config.
- `BatcherService.java`: pesan reconnect mengarah ke Settings.
- `ApiController.java`: redact request DTO auth untuk debug log.
- `ErrorHandler.java` / `application.properties`: upload-limit message dan multipart banner.
- `static/index.html` / `static/js/app.js`: navigasi additive dan batas UI bersama.
- `browser-extension/content.js` / `manifest.json`: consent Settings dan version v1.6.0, izin tetap sama.
- `ExtractorServiceTest.java`: assert path runtime/encrypted session, bukan jar plaintext permanen.
- `verification/batcher.mjs`: version assertion extension v1.6.0.
- `verification/download-status.mjs`: optional BMZ_HISTORY untuk verifikasi history isolated;
  default check history lama tetap sama.
- `README.md`: penggunaan dan lokasi persistence baru.

## Verification

- Maven verify: **257 test, 0 failure, 0 error**, executable Spring Boot JAR berhasil.
- `npm run lint`: ESLint dan Prettier lulus.
- `verification/profile-settings.mjs`: real browser/UI + real MV3 bridge dengan cookies fixture;
  avatar JPG/PNG/WEBP, GIF animation, MP4/WEBM playback, crop/drag/grid/ratio/Reset/Center,
  Save/Cancel, reload/persistence, matching crop sampai 320px, no JS errors, no social crawling.
  Perubahan stay login Settings mempertahankan selection Scraper existing.
- Image URL publik `https://httpbin.org/image/png`: fetched, decoded, cached lokal dan committed.
- Existing `ui-smoke.mjs`, `batcher.mjs`, `download-status.mjs`: lulus dengan data/server isolated.
- Restart process: profil/crop/media URL/video dan tiga encrypted cookie fixture dipertahankan;
  stale plaintext runtime dibersihkan dan sesi dapat didekripsi ulang.
- Security check: 234 file teks source/app data aktif, tidak menemukan field password plaintext;
  test juga memeriksa ciphertext, owner ACL, DTO redaction, secure-storage corruption,
  reconnect, expiry dan disconnect isolation. Tidak menampilkan nilai secret.

Reproduksi backend/lint:

```powershell
./mvnw.cmd '-Dbmz.build.directory=target/profile-final-build' verify
npm run lint
```

Browser test membutuhkan server isolated pada port 8779 dengan BMZ_DATA
`target/profile-verification/data` dan BMZ_OUTPUT `target/profile-verification/downloads`.
Test menolak server yang lokasi datanya berbeda. Script menghasilkan fixture media sendiri.

```powershell
node verification/profile-settings.mjs
$env:BMZ_URL = 'http://127.0.0.1:8779'
node verification/ui-smoke.mjs
node verification/batcher.mjs
$env:BMZ_HISTORY = 'target/profile-verification/data/queue.json'
node verification/download-status.mjs
```

JAR verified disalin ke `target/downlod-1.0.0.jar`, lokasi yang dipakai `run.bat`.
Server/browser pengujian sudah dihentikan; sesi fixture isolated dihapus.

Bukti: `verification/results/profile-settings.json`, `profile-security.json`,
`profile-restart.json`, log `verification/logs/profile-*.log`, dan screenshot
`verification/artifacts/profile-*.png`. Cookies fixture bukan kredensial akun asli.

## Batasan yang masih ada

- **Login sosial live, challenge/2FA dan download authenticated akun asli belum dites.**
  Pengujian browser memakai cookies/platform fixture; ini bukan klaim login riil berhasil.
- Secure persistence ini khusus Windows/DPAPI user yang sama. OS lain gagal secara jelas;
  tidak ada fallback plaintext. Memindahkan DPAPI jar ke Windows user lain tidak cukup.
- Username connected-account merupakan label opsional yang diisi pengguna, bukan hasil
  inspeksi/crawling profil. Tidak disinkronkan paksa dengan username lokal BMZ.
- Codec MP4/WEBM tergantung browser; preview yang tidak didukung menampilkan error dan
  tidak mengaktifkan Apply. Validasi decoder membaca satu frame, bukan audit seluruh video.
- Network/website bisa menolak URL media; HTTP error/timeout/non-media dilaporkan.
- Source media tersimpan versi lama tidak dihapus otomatis; stage dari force-close/crash
  dapat tertinggal. Ukurannya termasuk dalam Storage. Ini tidak menyentuh data fitur lama.
