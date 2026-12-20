# Scraper bookmark dan login browser

## Update 14 November 2026

Memilih platform terhubung langsung memuat daftar; tidak perlu Load awal. Klik
ulang memakai listing yang tersedia, Refresh meminta ulang, dan Load More tetap
manual. Akun belum terhubung diarahkan ke Settings. Respons lama setelah akun
disconnect tidak boleh memunculkan kembali daftar akun itu. Menu/platform terakhir
disimpan per tab; selection setelah reload tetap kosong. Download pilihan lintas
post menghasilkan satu ZIP dengan media langsung, bukan ZIP per postingan.

> Update 7 Oktober 2026: login memakai owned browser runtime dari Settings,
> tanpa Bridge/tab platform manual. Auth dipertahankan saat shutdown.
> Ikuti [CENTRAL_ACCOUNT_RUNTIME.md](CENTRAL_ACCOUNT_RUNTIME.md) untuk flow terbaru.
> Catatan bridge/session di bawah merupakan hasil patch sebelumnya.


## Cara menggunakan (bridge v1.7.0)

1. Refresh aplikasi. Buka **Settings > Connected Accounts**.
2. Install/reload BMZ Browser Bridge dari setup/ZIP di Settings. Load unpacked folder
   `src/main/resources/static/browser-extension` di Brave/Chrome/Edge Extensions.
3. Connect platform, login sendiri di tab browser, lalu **Gunakan sesi browser**
   di Settings. Stay login dan Disconnect juga berada di Settings.
4. Pilih Scraper dan platform. X/Instagram tetap memakai bookmark/source URL
   existing. TikTok memakai username dan URL profil dari account identity Settings,
   tanpa input URL profil manual. Biarkan tab authenticated TikTok tetap terbuka.
5. Refresh/load Favorites atau bookmarks. TikTok memakai Favorites, bukan Liked.
   Pembacaan tidak mengganti session Settings. Load more memuat postingan berikutnya.
6. Hasil awal dan setelah refresh **0 selected**. Checkbox kanan memilih seluruh
   postingan; klik gambar membuka overlay untuk memilih sebagian/seluruh media.
   Apply mengubah pilihan; Cancel/Escape mempertahankannya. Download selected
   tetap mengantrekan media terpilih ke Downloader.
7. Session mismatch/expired menghentikan operasi dan menyediakan **Open Settings**.
   Scraper tidak memiliki Login/Logout/Stay Login/Import/setup bridge sendiri.

Arsitektur dan hasil pemeriksaan terbaru:
[TIKTOK_SESSION_UNMARK.md](TIKTOK_SESSION_UNMARK.md).

## Detail dan catatan pemeriksaan versi sebelumnya

Detail di bawah merupakan dokumentasi bridge sebelum v1.7.0. Untuk penggunaan
sekarang, ikuti langkah di atas: semua pengelolaan auth ada di Settings; session
permanen Windows disimpan sebagai DPAPI, bukan plaintext cookies.txt. Hasil uji
historis di bawah tidak menjadi bukti akses akun TikTok asli pada patch terbaru.

Halaman web tidak dapat membaca cookies sosial media lintas domain. Ekstensi
menggunakan [cookies API resmi browser](https://developer.chrome.com/docs/extensions/reference/api/cookies)
dengan izin domain Instagram, X/Twitter dan TikTok saja. Brave mendukung
[ekstensi Chromium](https://support.brave.com/hc/en-us/articles/360017909112-How-can-I-add-extensions-to-Brave).
Nilai sesi dikirim langsung dari dunia terisolasi ekstensi ke API lokal setelah
klik pengguna; halaman aplikasi hanya menerima status. Tidak ada cookie database
normal yang dibaca atau dekripsi paksa. Import `cookies.txt` tetap tersedia
sebagai alternatif. Browser lain tetap membuka tab login sendiri, tetapi bridge
ini ditujukan untuk Brave/Chrome/Edge desktop; penggunaan sesi memerlukan ekstensi.

Versi 1.4.0 menggunakan izin `scripting` untuk memasang kembali pembaca TikTok
pada tab yang sudah terbuka setelah ekstensi di-update/Reload. Domain yang diizinkan
tetap Instagram, X/Twitter dan TikTok; pemulihan hanya memasang file `tiktok.js`
pada tab TikTok yang sesuai sesi browser. Tab tidak dibuat atau dinavigasi.

Jika muncul **Extension context invalidated**, halaman aplikasi masih memegang
sambungan ekstensi lama. Tekan **Ctrl+R pada halaman aplikasi**, buka Scraper >
TikTok dan klik **load Favorites** lagi. Jika ekstensi belum 1.4.0, update/Reload
ekstensinya terlebih dahulu. Tidak perlu logout atau menghapus cookies. Jika
pembaca TikTok tidak bisa dipasang ulang, refresh tab TikTok dan pilih
**Favorites > Posts** atau koleksi sebelum mencoba kembali. Pemeriksaan koneksi
baru menghubungi worker ekstensi; skrip lama tidak lagi dianggap koneksi aktif.

**Stay login** terpisah per platform dan berlaku untuk sesi aplikasi: centang
mempertahankan file sesi setelah restart; tanpa centang, file dibersihkan saat
shutdown dan kembali diperiksa saat startup untuk menangani aplikasi yang berhenti
paksa. Login akun di browser utama mengikuti pengaturan browser Anda sendiri.

**Logout** menghapus file sesi dan hasil bookmark platform terpilih. Dengan
penghubung aktif, cookies akun platform itu dalam cookie store browser/tab yang
sedang dipakai juga dihapus; refresh tab sosial media untuk menerapkan perubahan.
Platform lain tidak ikut logout. Jika ekstensi tidak aktif/gagal, UI menjelaskan
bahwa sesi aplikasi sudah dihapus tetapi logout browser belum selesai. Untuk
mencabut sesi akun di perangkat lain, gunakan pengaturan akun platform.

TikTok memakai tautan profil sebagai sumber dan **Favorites** sebagai nama tab.
Alur UI membaca DOM Favorites lewat ekstensi pada tab browser yang sudah login,
karena memutar ulang API daftar TikTok dari extractor dapat tetap ditolak walaupun
cookies tersedia. Jalur CLI `/saved` masih tersedia bagi extractor lama; bukan
halaman web yang harus dicari. Favorites berbeda dengan Liked. Halaman X history/bookmarks dibaca
dari akun yang login. Profil publik saja tidak memberi akses ke bookmark pribadi.
Jika akun atau sesi tidak cocok, aplikasi menampilkan error; tidak menandai koneksi
berhasil atau mengisi kartu contoh sebagai hasil asli.

Preview TikTok menggunakan tab TikTok yang sudah terbuka. Ekstensi membaca
metadata yang sudah tersedia, atau mengambil HTML postingan melalui permintaan
same-origin dengan sesi tab itu. **Klik kartu tidak membuka, menutup atau
memindahkan tab**; halaman Favorites tetap tersedia. Tidak perlu menunggu gambar,
video atau seluruh halaman TikTok selesai dimuat untuk memilih media. Backend
memvalidasi ID terhadap Favorites aktif dan sumber HTTPS terhadap domain CDN
TikTok yang didukung. Downloader memakai metadata sumber tersebut melalui
`--load-info-json`; analisis halaman TikTok oleh extractor tidak diulang untuk
media ini. Metadata disimpan dalam RAM selama **lima menit** untuk membuka ulang
kartu dan mengantrekan pilihan tanpa membaca ulang sumber. Metadata yang lebih
lama diperbarui saat membuka kartu atau mengunduh pilihan seluruh/sebagian.
Refresh Favorites, perubahan sumber, logout dan restart menghapus cache pilihan.
Foto awal overlay diminta segera, foto berikutnya dimuat saat diperlukan, dan
video hanya mengambil metadata sampai diputar. Kecepatan mengikuti respons
TikTok/CDN dan koneksi; aplikasi menghapus penantian buatan, bukan menaikkan
bandwidth koneksi.

Biarkan satu tab TikTok yang sudah login tetap terbuka. Jika TikTok meminta
login/verifikasi, periksa tab tersebut dan selesaikan permintaan sebelum membuka
ulang kartu. Tautan **buka postingan di TikTok** merupakan tindakan manual jika
ingin memeriksa postingan; pembacaan otomatis tidak memakai tautan itu. Pilihan sebelumnya
tetap tersedia. Challenge platform dan tautan CDN kedaluwarsa tetap dapat terjadi;
aplikasi tidak menyelesaikan challenge otomatis. Buka ulang kartu untuk memperoleh
sumber terbaru setelah cache berakhir, atau refresh Favorites untuk membaca ulang
segera. Tanpa tab TikTok, aplikasi memberi petunjuk dan tidak membuat tab sendiri.

## Penyimpanan dan pembersihan

Bridge **1.4.0** mempertahankan URL `/photo/` dan membaca beberapa bentuk metadata
TikTok. Jika metadata browser tidak tersedia, extension mengirim sesi langsung ke
resolver backend yang juga digunakan Downloader. Pembacaan ini tidak membuka,
menavigasi, atau menutup tab. Discovery hanya membuat kartu; media dibaca saat
kartu dibuka atau dipilih untuk download. Kegagalan detail tidak menghapus kartu.

Status sesi berasal dari `GET /api/scraper/status/{platform}`. Cookies yang ada
tetapi belum dipakai untuk discovery berstatus UNKNOWN; discovery berhasil
menjadi CONNECTED, expiry menjadi EXPIRED, dan challenge/login mempunyai status
sendiri. `checkedAt` menunjukkan waktu pemeriksaan terakhir. Tidak ada login
tambahan atau pemeriksaan jaringan otomatis saat startup.

| Data | Lokasi dan retensi |
| --- | --- |
| Tautan sumber | `data/bookmarks.json`; tetap tersedia setelah refresh/restart |
| Daftar bookmark/thumbnail/caption dan detail overlay | RAM; diganti saat refresh/logout dan hilang saat restart; metadata/selection TTL 60 menit, direct media extractor 15 menit, native browser 5 menit. Sumber expired diperbarui per post sebelum download. |
| Sesi extractor | `data/cookies/<platform>.txt`; disimpan lokal, tidak dikirim ke UI atau log |
| Preferensi sesi | `data/cookies/preferences.json`; pilihan stay login per platform |
| Penanda logout | `data/cookies/<platform>.logged-out`; mencegah fallback otomatis ke sesi browser lain sampai login/import baru |
| Profil login lama | `data/browser-session/`; sisa alur Chrome lama, tidak dipakai oleh login tab baru dan tidak otomatis dihapus |
| Metadata dan fragmen unduhan | `data/temp/<job-id>/`; mengikuti cleanup Downloader |
| Foto/video/ZIP final | Folder output; tetap disimpan |

`clean-cache.bat` mengikuti alur pada [STORAGE_AUDIT.md](STORAGE_AUDIT.md): temp
job sukses/yatim dibersihkan; temp gagal/paused dipertahankan untuk retry/resume.
Cookies yang dipertahankan, tautan bookmark, history dan hasil final tidak ikut
cleanup cache. Gunakan **logout** per platform untuk menghapus sesi aplikasi dan
browser saat bridge aktif; **clear cookies** di download options menghapus seluruh
file sesi aplikasi. Folder Chrome lama tidak ikut logout browser aktif karena
terpisah; tutup aplikasi/jendela Chrome lama sebelum menghapus profil lama jika
sudah tidak diperlukan. Cache browser aktif dikelola browser itu sendiri.

## Verifikasi dan batas hasil

Backend menormalisasi/validasi platform dan tautan, menerima daftar Favorites
TikTok dari tab browser atau membaca metadata Instagram/X dengan gallery-dl,
mengelompokkan carousel, dan memvalidasi pilihan terhadap listing terbaru.
Overlay menganalisis hanya URL postingan yang sudah ada di listing; ID media
parsial divalidasi terhadap hasil analisis sebelum dikirim ke antrean Downloader. Endpoint hanya mengembalikan tautan/status
sesi dan metadata kartu; tidak mengembalikan nilai cookies atau port browser.

158 pengujian Java dan pemeriksaan frontend lulus. Uji Brave sungguhan menggunakan
profil sementara dan cookies buatan: sesi ketiga platform dikirim melalui ekstensi
ke API terisolasi, preferensi stay login dipersistkan, logout hanya menghapus
platform terpilih di browser dan backend, dan login membuka tab di konteks Brave
sama. Pesan ke halaman tidak berisi nilai cookies; permintaan tanpa klik nyata
ditolak. Pembacaan Favorites 53 postingan pada dua halaman diuji lewat tab Brave
fixture; daftar Videos/Liked ditolak. Bukti: `verification/results/browser-extension.json`.
Foto carousel dari metadata tab, preview video yang dapat diputar, label jumlah,
retry setelah verifikasi dan unduhan seluruh kartu juga diuji. Endpoint extractor
lama sengaja dibuat gagal pada pengujian; alur baru tidak memanggilnya.
Overlay, pilihan sebagian/seluruh postingan, pembatalan, fokus keyboard, respons
terlambat dan lebar mobile diuji di `verification/results/scraper-overlay.json`.
Uji API nyata dengan extractor fixture memeriksa bahwa hanya media kedua dari
slideshow yang diteruskan ke downloader.
yt-dlp terpasang juga diuji dengan PNG/MP4 dan server lokal: metadata sumber
browser menghasilkan file identik. Bukti: `verification/results/native-source-check.json`.

Pengujian bookmark/pagination memakai fixture. Bookmark akun asli setelah login
masih memerlukan tindakan Anda; lulusnya uji cookies buatan bukan bukti akun asli
sudah bisa diakses. Penolakan platform atau sesi kedaluwarsa tetap ditampilkan.
