# BMZ Downloader

Backend aplikasi sekarang **Node.js**, UI HTML/CSS/JS existing, berjalan lokal
pada `http://127.0.0.1:8765`. Jalankan dari folder proyek:

```powershell
npm start
```

Browser dibuka setelah server siap. Biarkan terminal tetap terbuka; Ctrl+C
menghentikan server dan proses milik BMZ. Tidak memerlukan Java/Maven atau BAT.
Electron, Immich dan video cutter belum termasuk implementasi ini.

## Perintah

| Perintah | Fungsi |
|---|---|
| `npm start` | Server Node dan UI browser |
| `npm test` | Tes Node termasuk integrasi HTTP/browser dan crash recovery |
| `npm run lint` | ESLint dan pemeriksaan format, tidak menulis source |
| `npm run check` | Memeriksa utility terpasang |
| `npm run clean-cache` | Preview cache development yang aman |
| `npm run clean-cache -- --apply` | Arsipkan cache development tersebut ke `_trash/` saat BMZ berhenti |
| `npm run update-extractor` | Stage, smoke tiga platform, backup dan update extractor saat BMZ berhenti |

Node.js 22+ dan Playwright existing diperlukan. Utility yt-dlp, gallery-dl,
FFmpeg/FFprobe tetap dipakai; ini bukan backend Python. `.venv` dipertahankan
untuk runtime gallery-dl dan pemeriksaan plugin; `requirements.txt` mematok
versi upstream. Tidak ada dependency baru atau versi utility yang dipasang
sebagai bagian migrasi. Untuk checkout ini seluruh utility sudah tersedia.

## Fitur existing

- Analyze/download Instagram, X, TikTok; pemilihan media/format, MP3/M4A,
  nama file, progress, pause/resume/retry, history dan browser download.
- Satu ZIP untuk pilihan beberapa post/media; unmark tidak diizinkan oleh HEAD,
  ZIP READY, transfer terputus atau penulisan status yang gagal.
- Scraper/Batcher memakai akun dari Settings. Login melalui browser milik BMZ,
  Windows DPAPI CurrentUser untuk sesi, dengan pemeriksaan identity/context.
- X/TikTok memakai pembacaan ulang Bookmarks/Favorites yang lengkap untuk
  verifikasi unmark; tidak percaya HTTP 200 atau perubahan tombol saja.
- Profil lokal, avatar/banner, URL/file, GIF/video, draft/crop/Apply/Save/Cancel.
- Settings > Hapus cache media mempertahankan preview/OK/Cancel dan guard antrean.
- Menu/platform per tab dipertahankan saat refresh; UI existing tetap dipakai.

HTTP selesai berarti file terkirim ke browser, bukan bukti Save As selesai di
folder pilihan pengguna. Unmark akun asli IG/X/TikTok belum diverifikasi pada
migrasi ini; tidak ada bookmark akun asli yang dimutasi untuk pengujian.

## Persyaratan & Setup

- **Sistem operasi**: Windows (penyimpanan sesi akun menggunakan **Windows DPAPI** `CurrentUser` yang terikat pada akun Windows pengguna).
- **Runtime**: Node.js 22+ dan Playwright (`npm install`).
- **Tools lokal (`tools/`)**: siapkan binary `yt-dlp.exe` di `tools/yt-dlp.exe`, serta opsional `FFmpeg`/`FFprobe` di `tools/ffmpeg/bin/` (lihat `.env.example` untuk override path).
- **Virtual environment Python (`.venv/`)**: buat `.venv` dan pasang dependency dari `requirements.txt` untuk `gallery-dl` (`.venv/Scripts/gallery-dl.exe`).
- Tidak ada sesi, cookie, token API, atau file `.env` pribadi yang disertakan di repositori ini.

## Izin Browser Extension (`cookies`)

Ekstensi browser lokal (BMZ Browser Bridge) meminta izin `cookies` dan akses halaman platform semata-mata agar aplikasi lokal di `127.0.0.1` dapat membantu membaca state sesi/Bookmarks/Favorites milik pengguna sendiri di browser. Semua komunikasi hanya berjalan di loopback lokal dan tidak dikirim ke pihak ketiga.

## Peringatan Ketentuan Layanan (ToS)

Penggunaan pengunduh/scraper pada Instagram, X, dan TikTok harus mematuhi Terms of Service masing-masing platform serta hak cipta kreator. Gunakan hanya untuk konten yang Anda miliki atau berhak Anda akses/simpan.

## GitHub dan keamanan sesi

Sesi akun dan data aplikasi tetap di komputer lokal (default `data/`); hasil unduhan disimpan di `downloads/`. Keduanya dikecualikan dari Git. Sesi yang disimpan dengan Windows DPAPI terikat pada akun Windows yang sama; setelah clone di komputer atau akun Windows lain, sambungkan kembali akun melalui Settings.

Sebelum commit, periksa `git status --short` dan `git diff --cached`. Jangan menambahkan cookie, token, `.env`, hasil browser, backup, atau data pribadi, termasuk dengan `git add -f`. Jika `BMZ_DATA` atau `BMZ_OUTPUT` diubah ke folder lain di dalam proyek, pastikan folder tersebut juga dikecualikan sebelum commit.

## Konfigurasi dan data

`.env` opsional; salin dari `.env.example` bila diperlukan. `BMZ_DATA` default `data`, `BMZ_OUTPUT` default `downloads`, `BMZ_PORT` default `8765`. `BMZ_NO_BROWSER=1` meniadakan pembukaan browser otomatis. Path utility dapat diatur melalui `BMZ_YTDLP`, `BMZ_GALLERYDL`, `BMZ_FFMPEG`, `BMZ_FFPROBE`; startup tidak melakukan update otomatis.

Backend hanya listen di loopback (`127.0.0.1`), memeriksa Host/Origin, menolak cross-site, dan membatasi akses file. Worker/browser dimiliki BMZ; runtime sementara baru mempunyai marker kepemilikan dan pemulihan PID mati. Lock maintenance yang tertinggal tidak dihapus otomatis; periksa proses dan status update sebelum pemulihan manual.

## Arsitektur dan referensi

- [Arsitektur](architecture.md)
- [Fitur & verifikasi](FEATURES.md)
- [PRD](docs/prd.md)
- [Desain](docs/design.md)

## Lisensi

Proyek ini dirilis di bawah lisensi [MIT](LICENSE).
