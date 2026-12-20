# Batcher

## Update 14 November 2026

Pilih platform untuk langsung load dari akun Settings; Refresh dan Load More tetap
tersedia. Refresh browser mempertahankan menu/platform, tanpa mengulang mutation.
TikTok multi-post menyiapkan semua pilihan, mengirim satu ZIP berisi media langsung,
lalu menjalankan unmark berurutan bila diminta. Error source_changed,
source_unavailable, network_schema_changed, sesi, challenge atau rate limit
menghentikan mutation berikutnya. Persiapan terhenti membatalkan bundle dan
mempertahankan file sementara untuk retry; tidak mengirim ZIP kurang lengkap.
Download Status menyediakan cancel ZIP pilihan dan retry. X/Instagram tetap
memakai overlay satu postingan. Dedup label SVG/tombol Instagram telah diuji di
fixture; unmark akun asli belum diverifikasi. Detail: [audit update](UPDATE_RELIABILITY_AUDIT.md).

> Update 7 Oktober 2026: login memakai owned browser runtime dari Settings,
> tanpa Bridge/tab platform manual. Auth dipertahankan saat shutdown.
> Ikuti [CENTRAL_ACCOUNT_RUNTIME.md](CENTRAL_ACCOUNT_RUNTIME.md) untuk flow terbaru.
> Catatan bridge/session di bawah merupakan hasil patch sebelumnya.


Upgrade dari `PRD_UPDATE_Batcher_bmz_downlod.md`, 5 Oktober 2026.

## Penggunaan (bridge v1.7.0)

1. Connect/reconnect akun di **Settings > Connected Accounts**, lalu buka Batcher.
   Pengelolaan login, session, import cookie dan setup bridge hanya di Settings.
2. TikTok menggunakan identity/session Settings dan tab authenticated yang sama.
   Klik Refresh Favorites. URL profil manual tidak diperlukan; default **0 selected**.
3. Pilih kartu atau Select All / Unselect All. Overlay TikTok mulai tanpa pilihan
   otomatis dan bisa menentukan media parsial. X/Instagram tetap memakai overlay
   dan tindakan download per postingan existing.
4. **Download and Keep Marked** hanya mengunduh. **Download with Unmark** membuat
   snapshot pilihan, mengunduh berurutan, lalu menekan kontrol Favorite native
   hanya setelah semua media pilihan terkirim ke browser.
5. TikTok memuat ulang Favorites dan memeriksa post ID dengan bukti respons native
   sampai pagination lengkap. Hanya hasil terverifikasi **UNMARKED** menghapus kartu.
   Download berhasil + unmark gagal menyimpan hasil dan mempertahankan kartu.
   Rate limit/session expired menghentikan batch; reconnect hanya melalui Settings.

Reload ekstensi v1.7.0, aplikasi dan tab TikTok setelah update.
Audit, daftar perubahan, state dan test:
[TIKTOK_SESSION_UNMARK.md](TIKTOK_SESSION_UNMARK.md).

## Catatan implementasi dan test versi sebelumnya

Bagian berikut mencatat Batcher v1.5.0. Ketentuan TikTok terbaru di atas menggantikan
batas single-card, sumber session Scraper, dan verifikasi melalui tombol post.
Output/download engine dan workflow X/Instagram tetap dipertahankan.

## Perilaku aman

Batcher tidak memiliki checkbox pada daftar postingan atau tombol bulk download. Media baru di-resolve saat satu kartu dibuka. Downloader, cache, nama file, output folder, ZIP, riwayat, serta retry/resume tetap memakai layanan yang ada.

Download yang gagal sebagian tetap menyimpan file yang berhasil; file/ZIP tersebut bisa diambil dari riwayat Downloader. Jumlah keberhasilan berdasarkan media yang selesai, bukan jumlah file ZIP. Tidak ada unmark pada hasil partial, paused, canceled, sumber yang hilang, atau file kosong/hilang.

Backend mengizinkan unmark hanya setelah seluruh ID media terpilih selesai dan file output tersedia. Browser Bridge memakai persetujuan klik Download & Unmark untuk satu aksi. Adapter X, Instagram, dan TikTok membaca status bookmark sebelum klik; status yang tidak jelas menghasilkan `bookmark_state_unknown`, tanpa blind toggle. Tab platform yang sudah terbuka dipakai sementara untuk membuka postingan, kemudian dimuat ulang untuk memverifikasi status remote dan dikembalikan ke URL semula. Tidak ada tab baru. TikTok mungkin perlu memilih Favorites > Posts kembali bila platform tidak memulihkan tab tersebut setelah navigasi.

Kegagalan unmark mempertahankan file dan kartu serta menampilkan error. Unmark tidak diulang otomatis. Restart server tidak memutar ulang unmark yang tertunda. Refresh merekonsiliasi daftar dengan state remote; sesi tidak direset. Kartu hilang hanya setelah keberhasilan terkonfirmasi, tanpa full refresh atau scroll ke atas.

## Pemeriksaan

- Baseline: **230 tes Java** lulus. Setelah upgrade: **244 tes Java**, tanpa penghapusan tes lama.
- Unit/integrasi: subset image+video, ZIP/history, no-unmark pada normal/partial, error I/O dan file kosong, file hilang, duplicate request, expiry/challenge, unmark gagal, serta restart yang tidak melakukan replay.
- Browser B1–B10: UI dan Browser Bridge asli pada Brave, dengan fixture X/Instagram/TikTok; mencakup verified unmark, kegagalan remote, sesi kedaluwarsa, tanpa tab baru, dan preservasi state navigasi.
- Regresi: UI Downloader, overlay Scraper, daftar bookmark, ekstensi browser; lint/format, build JAR, plugin Instagram dan cleanup pada folder uji terisolasi.

Pengujian akun sosial asli belum dilakukan. Fixture tidak membuktikan semua variasi layout, bahasa, atau challenge platform bekerja. Jika selector/state berubah, unmark berhenti dengan error dan kartu tetap ada.

```powershell
.\mvnw.cmd test
npm run lint
$env:BMZ_URL = 'http://127.0.0.1:8772' # server uji terisolasi
node verification/batcher.mjs
```

Bukti: `verification/logs/batcher-tests.log`, `verification/results/batcher.json`, dan screenshot `verification/artifacts/batcher-{desktop,mobile}.png`. Artefak runnable diperbarui di `target/downlod-1.0.0.jar`.
