# Laporan verifikasi bmz downlod

## Update 14 November 2026

Baseline 284 tes Java lulus. Perubahan memakai test baru untuk bundle/cache,
origin/membership/stream HTTP, recovery storage failure, dan stale preview.
Playwright scripts baru: `navigation-autoload.mjs`, `unmark-controls.mjs`,
`bundles-cache.mjs`; pengujian URL asli `update-live-downloader.mjs` memakai
server/data/browser terisolasi. Benchmark `download-benchmark.mjs` hanya packaging
ZIP lokal. Hasil akhir dan batas live ada di
[UPDATE_IMPLEMENTATION_20261114.md](UPDATE_IMPLEMENTATION_20261114.md).

> Bukti pengembangan awal. Hasil build dan pengujian pipeline terbaru ada di
> [PIPELINE_AUDIT.md](PIPELINE_AUDIT.md); versi, jumlah test dan kebijakan sesi di
> bawah merupakan kondisi saat pengujian awal.

Tanggal: **3 Oktober 2026 (Asia/Jakarta)**. Pengujian dilakukan dengan menjalankan
JAR Spring Boot sebenarnya di Windows, bukan server mock. Cookies pengguna tidak
tersedia dan tidak diambil otomatis dari browser.

## Build dan instalasi

- JDK portable 21.0.12.1, Maven 3.9.11, yt-dlp 2026.08.19, gallery-dl 1.32.14,
  FFmpeg dan FFprobe 9.0.2 tersedia.
- `mvnw.cmd -B spotless:apply verify`: exit **0**. **45 test lulus**, tanpa
  failure/error/skip: URL 28, queue 7, extractor wrapper 5, cookies 2,
  integration API 3.
- `mvnw.cmd -B spotless:check`: exit **0**.
- `npm run lint`: exit **0**, termasuk ESLint dan pemeriksaan Prettier.
- Instalasi terpisah diuji pada folder `verification/clean-install`: hanya
  source dan arsip toolchain cache disalin; virtualenv, unpacked runtime, dan
  target build dibuat baru lewat `setup.bat`. Build installer berhasil dengan
  40 test yang tersedia pada snapshot tersebut. Lima regression test extractor
  tambahan diverifikasi pada build final utama.
- Launcher instance bersih berhasil di `127.0.0.1:8766`; launcher utama berhasil
  di `127.0.0.1:8765`. Kedua socket hanya listen di loopback. Arsip resmi yang
  sudah diunduh dipakai ulang pada uji instalasi, sehingga ini bukan pengukuran
  download dependency dari cache kosong.
- UI dependency check dan endpoint update extractor dijalankan sukses, dengan
  versi upstream saat itu tetap sama setelah update.
- HTTP Range nyata menghasilkan **206**, 16 byte untuk `bytes=0-15`.
  Permintaan dengan Origin atau Host asing menghasilkan **403**; bukti di
  `verification/results/security-results.json`.

## Pengujian otomatis

Unit test memeriksa normalisasi mobile/share links, whitelist, protocol,
credentials di URL, port, path post, template nama Windows, dan klasifikasi
error. Queue diuji dengan 12 URL, concurrency 3, pause/resume/cancel/retry,
retry jaringan, single original bytes, ZIP dan pemulihan paused setelah restart.
Wrapper extractor diuji untuk fallback foto/audio, mixed tweet, format video,
gallery JSON error, respons exit 0 dengan stderr 403, dan penolakan DRM sebelum
fallback. Cookies dummy diuji terisolasi per domain, validasi format, pengabaian
domain lain dan penghapusan. Integration API memakai extractor mock dan temp
folder: analyze → queue → download → file delivery, selection palsu, Origin dan
Host tidak tepercaya.

## Browser

`node verification/ui-smoke.mjs` lulus: initial state, warna #050505,
URL tidak valid, select/unselect all, toggle keyboard, pilihan format berbeda
per media, inline error/action, dan viewport mobile 390px tanpa overflow.
Bagian carousel pada uji ini **memakai response fixture di test browser saja**;
aplikasi produksi tidak memiliki fixture mode. Tidak ada error JavaScript.

`node verification/ui-live.mjs` lulus dengan URL X nyata: analyze, thumbnail,
format, klik download, progress SSE, dan browser download. File MP4 **539.283
byte** benar-benar tersimpan lewat event download Chrome. Primary button kembali
enabled setelah selesai. Screenshot nyata: `verification/artifacts/desktop-real-results.png`.
Hasil mesin ada di `verification/results/ui-results.json` dan `verification/results/ui-live-results.json`.

Browser terhubung plugin tidak tersedia; uji menggunakan Chrome lokal headless
dengan context terisolasi. Tidak memakai sesi akun pengguna.

## Unduhan publik nyata

Semua keberhasilan berikut menggunakan extractor asli, tanpa mock atau cookies.
File di output diperiksa ukurannya dan SHA-256; file/ZIP juga diambil kembali
melalui endpoint delivery. Bukti terstruktur ada di `verification/results/live-results.json`
dan `verification/results/extended-results.json`.

| Kasus | URL | Hasil |
| --- | --- | --- |
| Instagram reel | https://www.instagram.com/reel/Chunk8-jurw/ | MP4, 1.949.801 byte |
| Instagram carousel | https://www.instagram.com/p/BQ0eAlwhDrw/ | 3 MP4 + ZIP 3.516.612 byte |
| X video/GIF pendek | https://x.com/captainamerica/status/719944021058060289 | MP4, 539.284 byte pada probe awal |
| TikTok video | https://www.tiktok.com/@patroxofficial/video/6742501081818877190 | MP4, 2.748.647 byte |
| TikTok video | https://www.tiktok.com/@hankgreen1/video/7047596209028074758 | MP4, 5.076.682 byte |
| X gambar | https://x.com/NASA/status/2040059770237849635 | JPG original, 4.786.157 byte |
| TikTok slideshow | https://www.tiktok.com/@chillezy/photo/7240568259186019630 | 16 JPG + 1 MP3, ZIP 6.470.311 byte |
| X tidak tersedia | https://x.com/starwars/status/665052190608723968 | Error `unavailable` yang bersih |

Byte video dapat sedikit berbeda pada unduhan ulang karena respons sumber dan
container. FFprobe mengonfirmasi stream video/audio pada MP4 TikTok yang diunduh.
Tidak ada resize atau recompress gambar oleh aplikasi.

## Batch dan audio

Batch nyata berisi **12 URL** (4 Instagram, 4 X, 4 TikTok), concurrency 2:
**11 complete, 1 failed**, tanpa crash. TikTok yang gagal dicoba lagi dari queue;
permintaan berikutnya ditolak sumber. Hasil awal dan retry tercatat di
`verification/results/batch-live-results.json`. Pengujian mock 12/12 berhasil; angka itu
tidak dipakai untuk mengklaim unduhan publik 12/12.

Konversi sumber X menjadi **MP3 62.403 byte** dan **M4A 52.879 byte** berhasil.
FFprobe mengonfirmasi codec MP3 dan AAC, keduanya berdurasi 3,178667s.
Bukti: `verification/results/audio-x-results.json` dan `verification/results/audio-ffprobe-results.json`.
Uji audio TikTok pada permintaan berikutnya gagal di ekstraksi karena akses
platform, bukan karena FFmpeg; bukti kegagalan juga disimpan di
`verification/results/audio-results.json`.

## Batas verifikasi dan temuan platform

- Story Instagram `/stories/nasa/` ditolak dengan `login_required`.
- Foto Instagram contoh `/p/BqvsDleB3lV/` meminta sesi login.
- Foto profil `/nasa/` dan `/instagram/avatar/` tidak tersedia melalui endpoint
  guest extractor saat diuji. **Foto profil/story belum terverifikasi berhasil**.
  Routing dan extractor didukung; akses dengan cookies akun pengguna belum diuji.
- TikTok video dan slideshow berhasil pada probe awal. Sesudah pengujian
  berulang, beberapa permintaan mendapat 403. gallery-dl kadang mengembalikan
  exit 0 dan array kosong meski stderr berisi error platform. Wrapper telah
  diperbaiki agar kondisi ini menjadi error/action spesifik; tidak dilaporkan
  sebagai sukses dan tidak diulang sebagai kegagalan generik.
  Probe akhir pada build terbaru mengonfirmasi `login_required` untuk penolakan
  ini (`verification/results/final-tiktok-status.json`).
- Tidak menguji private content dengan sesi akun asli, story aktif milik akun
  pengguna, variasi geo-block, atau unduhan jaringan multi-GB.
- Pause/resume dan `.part` diuji pada level antrean/mock. Resume byte-range
  jaringan yang terputus untuk file besar masih memerlukan verifikasi lapangan.
- Perilaku tanpa watermark mengikuti sumber yt-dlp; tidak ada pengujian visual
  terhadap setiap frame atau watermark removal oleh aplikasi.

Dengan demikian alur download publik **IG + X + TikTok**, batch yang stabil,
single/ZIP, slideshow, audio, launcher, UI dan test telah dijalankan. Jaminan
semua jenis konten publik selalu berhasil **belum** dapat diberikan; verifikasi
story/foto profil dan sesi autentikasi masih terbuka. Laporan ini tidak menandai
seluruh fitur platform sebagai terverifikasi hanya karena unit test lulus.

## Sidebar dan fondasi Scraper (4 Oktober 2026)

Perubahan dibatasi pada HTML, CSS, dan JavaScript yang sudah ada. Tidak ada
framework, dependency, endpoint, atau routing baru. Sidebar desktop tetap di kiri
dengan lebar 220px; konten memakai lebar maksimum 1180px dan padding 32px.
Di bawah 700px, identitas dan dua tombol navigasi menjadi bar atas.
Warna #050505/#0d0d0d, monospace, border tipis, dan gaya kartu lama dipertahankan.

Downloader selalu menjadi view awal. Tombol native dengan `aria-current` mengganti
atribut `hidden` pada dua view; seluruh DOM Downloader tetap terpasang.
URL, hasil, pilihan, format, batch, opsi, disclosure, antrean, dan riwayat tidak
dibuat ulang saat berpindah view. Selector pilihan kartu Downloader dibatasi ke
`#media-grid` agar kartu Scraper tidak terpengaruh.

Scraper memiliki pilihan X/Instagram/TikTok dan state terpisah per platform.
Render untuk disconnected, loading, connected, hasil kosong, kartu bookmark,
select/unselect, dan jumlah unduhan sudah disiapkan. Satu bookmark carousel tetap
menjadi satu kartu. Backend bookmark belum tersedia: connect dan download
bookmark hanya memberi keterangan bahwa fitur belum tersedia. Tidak ada login,
scraping, atau koneksi palsu. State connected dan hasil hanya dipasang oleh
pengujian, tidak muncul sebagai data nyata dalam aplikasi.

Validasi:

- `npm run lint`: ESLint dan format lulus.
- `mvnw.cmd -B verify`: 132 pengujian Java lulus. Packaging pertama tertahan oleh
  JAR yang digunakan server. Setelah server idle dihentikan, `mvnw.cmd -B
  -DskipTests verify` menyelesaikan packaging tanpa mengulang test yang sudah lulus.
- `verification/ui-smoke.mjs`: keyboard, ID unik, satu document load, preservasi
  state, pilihan media terpisah, paste, batch, opsi, riwayat, error, serta layout
  320/390/699/700/1024/1920px lulus. Interaksi mutasi dan hasil Scraper memakai
  fixture hanya dalam pengujian. Bukti: `verification/results/ui-results.json`.
- `verification/ui-live.mjs`: unduhan nyata foto Instagram 383.468 byte dan reel
  1.949.801 byte lulus. Keduanya selesai saat Scraper sedang tampil, lalu hasil
  download tetap terbaca setelah kembali ke Downloader. Tidak ada error JS.
  Bukti: `verification/results/sidebar-instagram-photo-results.json` dan
  `verification/results/sidebar-instagram-video-results.json`.

Uji browser dijalankan di Chrome headless karena koneksi Browser dalam aplikasi
tidak menyediakan browser. Server pengujian memakai data/output terpisah pada
port 8771. Instance aplikasi utama memakai JAR baru pada port 8765.
Screenshot tampilan nyata: `verification/artifacts/sidebar-final-scraper.png`.
Server pengujian sudah dihentikan. Penghapusan folder data/output sementara
`verification/artifacts/sidebar-runtime` ditolak pemeriksaan persetujuan otomatis
dengan alasan `blocked by policy`; folder tersebut masih tersimpan.

## Bookmark backend dan login browser (4 Oktober 2026)

Fondasi Scraper di atas kini memiliki backend nyata. Tautan sumber disimpan pada
`data/bookmarks.json`; Instagram Saved, X history/bookmarks dan profil TikTok
dinormalisasi per platform. gallery-dl membaca metadata 50 postingan per halaman,
carousel digabung menjadi satu kartu, dan pilihan listing terbaru diantrekan lewat
Downloader yang sudah ada. Source, thumbnail/caption, URL post dan pilihan divalidasi;
raw cookies/header tidak dikembalikan ke frontend.

Login tidak memerlukan ekspor cookies dari menu akun. Tombol **login via browser**
membuka Chrome dengan profil aplikasi `data/browser-session/`; **gunakan sesi browser**
memilih cookies platform yang sedang dibuka, memeriksa cookie login, menyimpan sesi
lokal lewat CookieService, lalu menutup browser aplikasi. Profil Chrome utama tidak
dibaca oleh fitur ini. Endpoint dibatasi pengamanan localhost/origin yang sudah ada.

Validasi:

- Build dan **149 pengujian Java** lulus (`verification/logs/browser-login-build.log`).
  Setelah perbaikan cleanup proses gagal-start, empat pengujian BrowserSessionService
  dijalankan ulang dan packaging lulus (`browser-login-final-package.log`).
- Uji Chrome sungguhan memakai profil sementara dan cookie fixture, termasuk RPC,
  penolakan sesi belum login, pemilihan domain/expiry, preservasi platform lain,
  penyimpanan lokal dan penutupan browser. Tidak menggunakan sesi akun asli.
- `npm run lint`, `verification/ui-smoke.mjs`, dan `verification/bookmarks-ui.mjs`
  lulus; tidak ada error JavaScript. UI mencakup persistensi sumber melalui API,
  pagination, antrean pilihan, pergantian platform saat read berlangsung, login/error/
  simpan sesi, dan layar mobile. Respons bookmark/login memakai fixture.
- `verification/results/bookmarks-live.json` merekam probe nyata sebelum login:
  ketiga sumber pengguna menghasilkan `browser_session_unreadable`. Uji akun asli
  setelah login browser masih memerlukan pengguna menyelesaikan login.
- Hash history utama tetap
  `EDAF14D214125DDEA6147ABA4694E879A7C57F763BA88ED9B62CFC26AA4AA4E9`.
  Sebanyak 100 file output (174.087.149 byte) tetap utuh.

Screenshot UI dengan fixture sesi tersedia di
`verification/artifacts/bookmarks-login-desktop.png` dan `bookmarks-login-mobile.png`.
Build terbaru berjalan pada port 8765. Peluncuran awal melalui Start-Process ditolak
pemeriksaan otomatis (`blocked by policy`); proses Java yang dipantau langsung oleh
terminal berhasil dijalankan. Server fixture port 8772 dihentikan setelah pemeriksaan.
Panduan operasional/retensi: [SCRAPER.md](SCRAPER.md).

## Stay login, logout dan tab browser aktif (4 Oktober 2026)

Alur Chrome terpisah pada bagian sebelumnya kini diganti. Login memvalidasi dan
menyimpan tautan lalu membuka tab baru melalui browser yang menampilkan aplikasi.
Tidak ada peluncuran browser sistem/default atau remote debugging dalam alur baru.
BMZ Browser Bridge memakai cookies API browser dengan izin domain tiga platform;
nilai cookies tetap dalam dunia terisolasi ekstensi sebelum dikirim langsung ke
API localhost. Halaman hanya menerima status. Permintaan pembacaan/penghapusan
cookies harus didahului klik nyata pada tombol sesi/logout platform terpilih.

Stay login dipersistkan per platform dalam `data/cookies/preferences.json`.
Tanpa centang, sesi extractor dibersihkan saat shutdown dan startup. Lokasi data
ditangkap saat service dibuat agar shutdown test tidak menyentuh data utama.
Logout menghapus sesi terpilih, menginvalidasi listing termasuk read yang masih
berjalan, dan menandai platform agar fallback tidak memakai sesi browser lain.
Cookie jar yang ditulis ulang oleh worker lama tidak dapat mengaktifkan sesi itu.
Ekstensi menghapus cookies platform terpilih dalam cookie store browser tab
aktif; platform lain tetap tersedia. Tanpa ekstensi, UI melaporkan logout aplikasi
dan kegagalan logout browser secara terpisah.

Validasi:

- **153 pengujian Java lulus** pada `browser-retention-tests-verified.log`.
  Pengujian CookieService/ApiIntegration dan packaging diulang setelah perbaikan
  jar worker lama, pada `browser-retention-final-build.log`.
- ESLint/Prettier lulus. `ui-smoke.mjs` memeriksa preservasi Downloader/sidebar.
- `browser-extension.mjs` memakai Brave sungguhan, profil sementara baru, cookies
  buatan dan server dengan data/output terpisah pada port 8772. Ketiga platform
  disimpan lewat ekstensi ke API nyata; stay login bertahan per platform setelah
  reload; logout X menghapus cookie store X dan sesi X di backend; sesi Instagram
  tetap tersedia. Tab login berada di konteks Brave yang sama dengan opener kosong.
  Respons ke halaman tidak berisi cookies; pesan tanpa klik ditolak.
  Bukti: `verification/results/browser-extension.json`.
- `bookmarks-ui.mjs` memeriksa persistensi tautan/pagination/pilihan serta kondisi
  tanpa ekstensi: UI tidak mengklaim browser telah logout. Respons bookmark/login
  URL memakai fixture; preferensi, import dan logout aplikasi memakai API nyata
  yang terisolasi. Tidak ada error JavaScript dalam kedua pengujian browser.
- History utama tetap berhash
  `EDAF14D214125DDEA6147ABA4694E879A7C57F763BA88ED9B62CFC26AA4AA4E9`;
  file final dipertahankan. Profil Chrome lama tidak dibaca atau dihapus.

Screenshot desktop/mobile: `verification/artifacts/browser-session-desktop.png`
dan `browser-session-mobile.png`. Login akun asli dan pembacaan bookmark asli
setelah instalasi ekstensi masih memerlukan pengguna; uji cookie buatan tidak
menjadi bukti akses akun asli. Panduan pemasangan: [SCRAPER.md](SCRAPER.md).

## Favorites TikTok dan overlay media Scraper (4 Oktober 2026)

Alur UI TikTok kini membaca Favorites dari tab profil/koleksi yang sudah login
melalui BMZ Browser Bridge 1.1. Daftar postingan diambil dari DOM yang terlihat;
Videos/Liked tidak dianggap Favorites. Collector memuat 50 item per halaman,
menggulir daftar, mempertahankan URL yang ditemukan, dan meminta pembacaan baru
jika koleksi berubah saat pagination. Cookies tetap dikirim langsung dari dunia
terisolasi ke API lokal, bersama metadata; respons ke halaman tidak berisi cookies.
Versi ekstensi lama mendapat instruksi Reload/update 1.1 sebelum pembacaan.

Backend memvalidasi URL setiap Favorite dan membentuk ID dari postingan sebenarnya,
menolak URL platform lain, menyimpan sesi terpilih, serta mempertahankan listing
pada pagination. Endpoint overlay hanya menganalisis postingan dalam listing aktif;
ID media parsial diperiksa terhadap analisis sebenarnya. Sesi/logout/refresh
menginvalidasi detail lama; detail yang hilang dari cache Downloader dianalisis
ulang saat overlay dibuka. Unduhan seluruh postingan memakai batch yang sudah ada,
sedangkan unduhan sebagian memakai QueueService.selected.

Hasil Scraper tampil tanpa autoselect dan tanpa toolbar select global. Checkbox
kanan memilih seluruh postingan; gambar/bagian utama membuka dialog native berisi
medianya. Overlay mempunyai select all/unselect all, apply/cancel, dan Escape.
Draft dibuang saat ditutup; fokus kembali ke kartu dan respons terlambat diabaikan.

Validasi:

- **156 pengujian Java lulus**, termasuk API Favorites -> analisis overlay ->
  antrean nyata dengan dua media fixture. Hanya media kedua diteruskan ke
  extractor.download dan menghasilkan satu file. Log: `favorites-package.log`.
- `npm run lint` lulus. Packaging resource akhir pada
  `favorites-final-resources-package.log` setelah penambahan handshake versi.
- Brave sungguhan, profil sementara dan cookies buatan: 53 Favorites dibaca dalam
  dua halaman; pilihan tetap pada pagination; Videos/Liked ditolak; koleksi
  terpisah dibaca dan perpindahan koleksi meminta refresh. Cookie values tidak
  sampai ke page messages. Session/logout/stay login ketiga platform tetap lulus.
  Bukti: `verification/results/browser-extension.json`.
- Overlay diuji di Chrome desktop/mobile: pilihan sebagian + seluruh postingan
  dikirim dalam satu request; select all/unselect all konsisten; cancel/Escape
  mempertahankan pilihan sebelumnya dan mengembalikan fokus; respons terlambat
  tidak membuka ulang dialog; versi bridge lama menampilkan instruksi update.
  Bukti: `verification/results/scraper-overlay.json` dan screenshot
  `verification/artifacts/scraper-overlay-desktop.png`, `scraper-overlay-mobile.png`.
- `ui-smoke.mjs` dan `bookmarks-ui.mjs` lulus setelah adaptasi checkbox baru;
  tidak ada error JavaScript. Data/output fixture terpisah pada port 8772.
- Deployment port 8765 diverifikasi mempunyai dialog/handshake versi, ZIP 4 file
  versi 1.1.0, history berhash sama dan 100 file output (174.087.149 byte).
  Bukti: `verification/results/favorites-deployed.json`.

Favorites akun asli belum diverifikasi. User perlu Reload/update ekstensi lalu
refresh aplikasi dan tab TikTok, membuka Favorites > Posts atau koleksi, dan
menekan load Favorites. Data simulasi tidak membuktikan akses akun asli maupun
seluruh 4.464 Favorites. Penolakan sesi dan perubahan DOM TikTok tetap dapat
menghasilkan error yang terlihat. Panduan: [SCRAPER.md](SCRAPER.md).

## Preview TikTok dari browser dan jumlah pilihan (4 Oktober 2026)

Bridge 1.2 membaca foto carousel/video dari metadata halaman postingan di browser
yang sama. Backend memvalidasi postingan terhadap listing aktif dan URL terhadap
CDN TikTok; analisis disimpan pada cache Downloader. Unduhan memakai metadata
tersebut melalui yt-dlp `--load-info-json`, sehingga endpoint analisis halaman
TikTok lama tidak digunakan dalam alur Scraper ini. Video mempunyai player di
overlay dan tombol pilih terpisah. Setelah apply, kotak kanan menunjukkan jumlah
foto/video terpilih, termasuk ketika seluruh postingan dipilih.

- **158 pengujian Java lulus**: API native browser, URL CDN tidak valid,
  pilihan sebagian/seluruh postingan dan unduhan tanpa ekstraksi halaman ulang.
  Log: `verification/logs/browser-media-package.log`. Setelah penambahan izin
  CSP media, 35 pengujian API/TikTok lulus dan package berhasil pada
  `verification/logs/browser-media-final-package.log`.
- Binary yt-dlp terpasang berhasil mengunduh PNG dan MP4 dari server fixture lokal
  memakai saved metadata. File hasil identik dengan sumber. Bukti:
  `verification/results/native-source-check.json`.
- Brave dengan profil/cookies fixture dan API terisolasi port 8772: tiga foto
  carousel tampil, video dapat diputar, pilihan menghasilkan `foto 2 + video 0`
  dan `foto 0 + video 1`, seluruh kartu membaca sumber native sebelum antre.
  Endpoint extractor lama sengaja merespons challenge dan tidak pernah dipanggil.
  Tab yang meminta verifikasi tetap terbuka; setelah fixture verifikasi selesai,
  kartu bisa dibuka ulang tanpa menghilangkan pilihan sebelumnya. Hasil:
  `verification/results/browser-extension.json`.
- Routing test dipasang sebelum navigasi tab buatan ekstensi melalui tab blank
  sementara pada worker pengujian. Ini diperlukan agar fixture Playwright dapat
  menangkap request pertama `chrome.tabs.create`; kode produksi tetap membuka
  langsung URL postingan.
- Regresi overlay, sidebar/downloader, bookmark/session dan lint lulus. Label
  jumlah diuji setelah apply, select all dan unselect all. Screenshot:
  `verification/artifacts/tiktok-browser-photos.png` dan
  `verification/artifacts/scraper-overlay-mobile.png`.

Pengujian menggunakan fixture, bukan Favorites akun pengguna. Challenge asli
dan sumber CDN kedaluwarsa tetap memerlukan verifikasi atau pembacaan ulang di
browser. History utama serta 100 file hasil unduhan dipertahankan.

## Media tanpa tab baru dan cache lima menit (4 Oktober 2026)

Bridge 1.3 membaca metadata yang tersedia di tab TikTok, atau mengambil HTML
postingan lewat same-origin fetch dengan sesi tab tersebut. Pembacaan kartu tidak
membuat, menavigasi atau menutup tab. Favorites tetap pada halaman yang sama.
Timeout jaringan 15 detik menggantikan loop menunggu seluruh halaman 20 detik;
respons diproses segera. Empat foto awal overlay diminta segera, video tetap
preload metadata. Tidak ada perubahan izin ekstensi atau dependensi baru.

Cache UI lima menit dipakai ketika kartu dibuka ulang dan pilihan diunduh;
metadata lama diperbarui untuk pilihan seluruh/sebagian sebelum antre. Pilihan
dan label foto/video dipertahankan. Cache dihapus bersama hasil Favorites saat
refresh, perubahan sumber, logout atau restart.

- Build package dan lint lulus: `verification/logs/no-tabs-package.log` dan
  `no-tabs-lint.log`. Perubahan pada JavaScript/resource; kode Java tidak berubah.
- Brave dengan profil dan sesi fixture: API tab create/update/remove sengaja
  dibuat gagal jika dipanggil. Seluruh pembacaan kartu, video, carousel, retry
  verifikasi, pembaruan pilihan parsial dan unduhan lulus tanpa panggilan tersebut.
  Jumlah/URL tab sama sebelum dan sesudah. Tanpa tab TikTok, aplikasi menampilkan
  petunjuk dan tidak membuka tab sendiri.
- Respons fixture dengan delay 100 ms menghasilkan pembacaan foto 179 ms;
  pembukaan ulang dari cache 26 ms tanpa permintaan metadata tambahan. Video
  dengan delay 850 ms tampil/dapat diputar dalam 1.361 ms. Angka merupakan
  pengujian lokal, bukan pengukuran akun asli atau bandwidth pengguna.
- Jam UI dimajukan lebih dari lima menit: metadata diperbarui saat download,
  termasuk pilihan sebagian; daftar media terpilih tetap sesuai. Cookies tetap
  tidak dikirim ke page messages. Bukti: `verification/results/browser-extension.json`.
- Regresi overlay, sidebar/downloader dan bookmark/session lulus pada server
  terisolasi port 8772. Tidak ada error JavaScript.
- Deployment port 8765 menyediakan ZIP bridge 1.3.0 (empat file) dan cache UI
  baru. Baseline sebelum perubahan ini mencatat 68 job dan 110 file final
  (177.628.386 byte); hash history dan jumlah/ukuran file tetap sama sesudahnya.
  Bukti: `verification/results/no-tabs-deployed.json`.

Tab login yang diminta lewat tombol login tetap dibuka oleh tindakan pengguna.
Pembacaan kartu memerlukan satu tab TikTok yang sudah login. TikTok masih dapat
meminta verifikasi atau menolak respons HTML; permintaan tidak memaksa penyelesaian
challenge. Sumber private akun pengguna belum diverifikasi dalam pengujian fixture.

## Pemulihan setelah Reload ekstensi (4 Oktober 2026)

Bridge 1.3.1 memperbaiki `Extension context invalidated`: ping aplikasi kini
menghubungi worker ekstensi, bukan hanya menjawab dari skrip halaman yang lama.
Context terputus menampilkan instruksi Ctrl+R dan tidak dianggap koneksi aktif.
UI juga menerjemahkan pesan mentah dari bridge lama ke instruksi pemulihan.

Sebelum membaca Favorites/detail postingan, worker memeriksa pembaca TikTok.
Jika pembaca hilang setelah Reload, file `tiktok.js` dipasang kembali melalui
`chrome.scripting` pada tab TikTok yang sudah dipilih sesuai cookie store. Tidak
membuka/menavigasi tab atau menambah domain host. Reader memakai scope lokal dan
penanda runtime hidup agar pemasangan ulang tidak menduplikasi listener atau
menghapus state pagination yang masih aktif. Izin `scripting` ditambahkan untuk
pemulihan ini; tidak ada dependensi baru dan kode Java tidak berubah.

Validasi Brave memakai profil dan cookies fixture:

- Reload sungguhan melalui tombol **Reload** di `brave://extensions` saat app
  dan tab Favorites tetap terbuka. Menggunakan runtime.reload pada extension
  yang dimuat dari flag command-line ternyata melepas extension dalam konteks
  pengujian; uji akhir memakai tombol yang dipakai pengguna dengan Developer mode.
- Skrip app lama mendapat instruksi Ctrl+R, bukan pesan mentah. Ping dari context
  lama gagal dan status tidak mengklaim aktif.
- Setelah refresh hanya halaman app, load Favorites memasang reader baru tepat
  satu kali. Marker DOM, URL dan tab Favorites tetap sama. 50 kartu kembali tampil
  dan foto/video di overlay dapat dipilih/diputar.
- Pemasangan reader yang kedua tidak menggandakan listener atau menghapus
  pagination; 53 Favorites, collection, cache lima menit, download sebagian dan
  keseluruhan, logout/stay login serta batas cookie tetap lulus.
- Tidak ada panggilan tab create/update/remove dalam pembacaan media. Tidak ada
  error JavaScript atau nilai cookies dalam page messages.
- Build, lint serta regresi overlay/downloader/bookmark UI lulus pada server
  terisolasi port 8772. Log: `verification/logs/bridge-recovery-package.log`,
  `bridge-recovery-lint.log`, `bridge-recovery-brave.log`.

Bukti: `verification/results/browser-extension.json`. Data fixture bukan bukti
akses private Favorites akun pengguna. Riwayat dan 110 file final dijaga sesuai
baseline pada `verification/results/bridge-recovery-baseline.json`.

Audit menyeluruh berikutnya: [FULL_AUDIT.md](FULL_AUDIT.md), dengan baseline
sebelum patch, 186 tes Java, smoke publik, regresi Brave 1.4.0 dan updater
terkontrol. Laporan membedakan uji fixture dari akses akun asli.
