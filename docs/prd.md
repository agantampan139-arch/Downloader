# PRD — bmz downlod

**Status:** MVP Specification  
**Platform:** Localhost / Windows-first  
**Product name:** `bmz downlod`

---

# 1. Product Summary

`bmz downlod` adalah web localhost sederhana untuk mengambil media dari sebuah post publik Instagram, X/Twitter, atau TikTok.

Alur utama:

**Paste link → Analyze → Pilih media → Download**

Target utama produk adalah efisiensi. Pengguna tidak perlu login ke aplikasi, membuat akun, membuka dashboard, atau mengatur banyak opsi.

---

# 2. Technology Stack

## Frontend
- HTML5
- CSS3
- Vanilla JavaScript

Framework frontend seperti React, Vue, atau Angular tidak digunakan pada MVP.

## Backend
- Java 21+
- Spring Boot
- Maven

## Media extractor
Java bertugas sebagai backend/orchestrator.

Untuk membaca media dari platform, backend boleh memanggil utility lokal:

- `yt-dlp`
- `gallery-dl`
- `ffmpeg` bila diperlukan untuk merge video/audio

Utility tersebut dipanggil menggunakan Java `ProcessBuilder`.

Jangan menjalankan command melalui string shell mentah dari input user.

---

# 3. Product Goals

1. Berjalan sepenuhnya di localhost.
2. Mudah dijalankan.
3. User cukup paste link.
4. Support Instagram, X/Twitter, dan TikTok.
5. Menampilkan semua media yang berhasil ditemukan dari satu post.
6. Media dapat dipilih satu per satu.
7. Memiliki Select All.
8. Memiliki Unselect All.
9. Satu media terpilih → download langsung.
10. Banyak media terpilih → download sebagai ZIP.
11. Tidak memakai database.
12. Tidak menyimpan history.
13. UI sederhana dan ringan.
14. Setelah setup pertama, aplikasi dapat dijalankan melalui satu file launcher.

---

# 4. Scope MVP

## Supported

### Instagram
Target:
- post
- reel
- carousel
- public content yang bisa diakses extractor

### X / Twitter
Target:
- post/status
- image
- multiple image
- GIF/video

### TikTok
Target:
- video
- slideshow/image post bila extractor mendukung
- short URL yang bisa di-resolve

---

# 5. Non-Goals

MVP tidak memiliki:

- login aplikasi
- register
- database
- history download
- dashboard
- analytics
- cloud sync
- profile downloader
- bulk account downloader
- feed downloader
- video editor
- image editor
- watermark removal
- audio converter
- download scheduler
- browser extension
- private-content bypass
- authentication bypass
- CAPTCHA bypass
- DRM bypass

---

# 6. Main User Flow

## Initial

User membuka:

`http://127.0.0.1:8765`

Tampilan utama:

```text
>> bmz downlod

                 supported services

                 [ simple logo ]

        [ paste the link here......... ] [ paste ]

                    [ analyze ]

          instagram · x · tiktok
```

## Paste Link

User paste URL melalui:

- Ctrl+V
- Paste button

Frontend melakukan validasi awal.

Supported domain:

- instagram.com
- www.instagram.com
- x.com
- twitter.com
- tiktok.com
- www.tiktok.com
- vm.tiktok.com
- vt.tiktok.com

Domain lain ditolak.

## Analyze

Frontend mengirim request:

`POST /api/analyze`

Backend:

1. validasi URL
2. identifikasi platform
3. resolve short link jika diperlukan
4. jalankan extractor
5. baca metadata
6. normalisasi hasil
7. kembalikan daftar media

Pada fase analyze, backend sebisa mungkin tidak mengunduh semua file final.

## Result

Jika ditemukan media:

```text
instagram
@username

6 media found

[ select all ] [ unselect all ]

[ media ] [ media ] [ media ]
[ media ] [ media ] [ media ]

[ download selected (6) ]
```

Semua media dipilih secara default.

## Download

### 1 media selected

Backend mengirim satu file langsung.

### 2+ media selected

Backend:

1. download item terpilih
2. buat ZIP
3. stream ZIP ke browser
4. hapus temporary files

---

# 7. Media Card

Setiap media ditampilkan sebagai card.

Isi:

- thumbnail
- selected indicator
- nomor media
- media type
- resolution jika tersedia
- duration jika video

Contoh:

```text
┌─────────────────────┐
│ ✓                   │
│                     │
│      thumbnail      │
│                     │
│ IMAGE 01            │
│ 1080 × 1350         │
└─────────────────────┘
```

Klik card:

- selected → unselected
- unselected → selected

Checkbox native browser tidak harus terlihat.

---

# 8. Selection Controls

Controls:

```text
select all
unselect all
```

JavaScript menyimpan state media yang terpilih.

Download button:

```text
download selected (4)
```

Jika tidak ada media terpilih:

```text
download selected (0)
```

Button disabled.

---

# 9. API

## POST `/api/analyze`

Request:

```json
{
  "url": "https://..."
}
```

Response:

```json
{
  "success": true,
  "jobId": "abc123",
  "post": {
    "platform": "instagram",
    "postId": "...",
    "author": "...",
    "title": "...",
    "mediaCount": 3
  },
  "media": [
    {
      "id": "media_01",
      "type": "image",
      "thumbnail": "...",
      "width": 1080,
      "height": 1350,
      "duration": null
    }
  ]
}
```

---

## POST `/api/download`

Request:

```json
{
  "jobId": "abc123",
  "mediaIds": [
    "media_01",
    "media_03"
  ]
}
```

Response:

- single file jika satu media
- ZIP jika lebih dari satu

---

## GET `/api/health`

Response:

```json
{
  "status": "ok"
}
```

Launcher menggunakan endpoint ini untuk mengetahui kapan browser bisa dibuka.

---

# 10. Java Backend Architecture

Suggested package structure:

```text
src/main/java/com/bmz/downlod/
├── BmzDownlodApplication.java
│
├── controller/
│   ├── AnalyzeController.java
│   ├── DownloadController.java
│   └── HealthController.java
│
├── service/
│   ├── UrlValidationService.java
│   ├── PlatformResolverService.java
│   ├── ExtractorService.java
│   ├── YtDlpService.java
│   ├── GalleryDlService.java
│   ├── DownloadService.java
│   ├── ZipService.java
│   └── CleanupService.java
│
├── model/
│   ├── AnalyzeRequest.java
│   ├── AnalyzeResponse.java
│   ├── DownloadRequest.java
│   ├── MediaItem.java
│   └── DownloadJob.java
│
└── util/
    ├── FilenameUtil.java
    └── ProcessUtil.java
```

Frontend:

```text
src/main/resources/static/
├── index.html
├── css/
│   └── style.css
├── js/
│   └── app.js
└── assets/
```

---

# 11. Extractor Strategy

Backend Java tidak mencoba membuat scraper kompleks sendiri.

Gunakan extractor battle-tested sebagai utility lokal.

Priority:

1. `yt-dlp`
2. `gallery-dl` sebagai fallback
3. platform error jika keduanya gagal

Java menjalankannya dengan:

`ProcessBuilder`

Contoh konsep:

```text
Java
 ↓
ProcessBuilder
 ↓
yt-dlp/gallery-dl
 ↓
JSON metadata
 ↓
Java parser
 ↓
normalized media model
 ↓
frontend
```

---

# 12. Normalized Media Model

Semua platform harus dikonversi menjadi struktur internal yang sama.

Example:

```json
{
  "id": "media_01",
  "platform": "instagram",
  "type": "image",
  "thumbnail": "...",
  "source": "...",
  "filename": "instagram_user_post_01.jpg",
  "width": 1080,
  "height": 1350,
  "duration": null,
  "filesize": null
}
```

Frontend tidak perlu tahu extractor apa yang digunakan.

---

# 13. Temporary Job

Tidak memakai database.

Gunakan memory + temporary folder.

Example:

```text
temp/
└── abc123/
    ├── metadata.json
    └── downloads/
```

Job ID dibuat backend.

Client tidak boleh memberikan filesystem path sendiri.

---

# 14. Download Quality

## Image

- jangan resize
- jangan recompress
- gunakan sumber kualitas terbaik yang ditemukan

## Video

Default:

- best practical quality
- prefer MP4-compatible output
- merge video/audio hanya bila perlu

Tidak ada quality selector pada MVP.

---

# 15. Filename

Single media:

```text
instagram_username_postid_01.jpg
```

atau:

```text
tiktok_username_postid_01.mp4
```

ZIP:

```text
bmz-downlod_instagram_postid.zip
```

Nama file harus di-sanitize untuk Windows.

---

# 16. Platform Restrictions

Social platform dapat mengubah sistem mereka kapan saja.

Karena itu:

- public content diproses bila extractor dapat mengaksesnya
- private/deleted content harus gagal dengan bersih
- login wall tidak boleh di-bypass
- CAPTCHA tidak boleh di-bypass
- DRM tidak boleh di-bypass

Example:

```text
this media requires an authenticated session
```

---

# 17. Error Messages

## Unsupported URL

```text
unsupported link.
use an instagram, x, or tiktok post url.
```

## No Media

```text
no downloadable media found.
```

## Private / Deleted

```text
this post is private, deleted, or unavailable.
```

## Authentication Required

```text
this media requires a logged-in session.
```

## Rate Limit

```text
the platform temporarily rejected the request.
try again later.
```

## Extraction Failure

```text
media extraction failed.
the platform may have changed.
```

## Network Failure

```text
could not reach the source platform.
```

Raw Java exception tidak ditampilkan ke frontend.

---

# 18. Security

Backend hanya listen pada:

`127.0.0.1`

Bukan:

`0.0.0.0`

Requirements:

- supported-domain whitelist
- reject arbitrary protocols
- reject `file://`
- prevent path traversal
- sanitize filename
- timeout subprocess
- no shell command concatenation
- use `ProcessBuilder`
- validate redirect destination
- generated job IDs
- temporary-file isolation

---

# 19. Project Structure

```text
bmz-downlod/
├── pom.xml
├── run.bat
├── setup.bat
├── README.md
├── tools/
│   ├── yt-dlp.exe
│   ├── gallery-dl.exe
│   └── ffmpeg/
├── temp/
│
└── src/
    └── main/
        ├── java/
        │   └── com/bmz/downlod/
        │
        └── resources/
            ├── application.properties
            └── static/
                ├── index.html
                ├── css/style.css
                ├── js/app.js
                └── assets/
```

---

# 20. Setup

## `setup.bat`

Responsibilities:

1. cek Java
2. cek Maven / Maven Wrapper
3. cek yt-dlp
4. cek gallery-dl
5. cek FFmpeg
6. build project
7. tampilkan hasil

Maven Wrapper lebih disarankan:

```text
mvnw.cmd
```

supaya user tidak wajib install Maven global.

---

# 21. Run

## `run.bat`

User cukup double-click.

Responsibilities:

1. start Spring Boot
2. bind `127.0.0.1:8765`
3. wait `/api/health`
4. open browser
5. keep console visible

Target:

```text
run.bat
        ↓
bmz downlod server starts
        ↓
browser opens automatically
        ↓
ready to paste link
```

---

# 22. Performance

Frontend:

- no framework
- no CDN
- no external font requirement
- minimal JS
- lazy thumbnails

Backend:

- extractor metadata first
- download only selected media
- cleanup temporary file after delivery
- startup cleanup for stale jobs

---

# 23. Acceptance Criteria

MVP dianggap selesai ketika:

- [ ] `run.bat` menjalankan aplikasi.
- [ ] Browser terbuka otomatis.
- [ ] UI tersedia pada localhost.
- [ ] Instagram URL dikenali.
- [ ] X URL dikenali.
- [ ] TikTok URL dikenali.
- [ ] Unsupported domain ditolak.
- [ ] Analyze menampilkan semua media yang ditemukan.
- [ ] Media bisa dipilih satu per satu.
- [ ] Select All bekerja.
- [ ] Unselect All bekerja.
- [ ] Selected count akurat.
- [ ] Single selection download sebagai file.
- [ ] Multiple selection download sebagai ZIP.
- [ ] Image tidak di-recompress.
- [ ] Video mengambil best practical quality.
- [ ] Error private/login-required ditangani bersih.
- [ ] Tidak ada database.
- [ ] Temporary files dibersihkan.
- [ ] Server hanya bind ke localhost.
- [ ] Tidak ada framework frontend.
- [ ] Frontend hanya HTML + CSS + JavaScript.
- [ ] Backend menggunakan Java.
- [ ] UI mengikuti `design.md`.

---

# 24. Definition of Done

`bmz downlod` MVP selesai apabila user dapat:

1. double-click `run.bat`
2. paste link
3. analyze
4. melihat media
5. memilih media
6. menekan download
7. menerima file

Tanpa database, akun, dashboard, atau konfigurasi tambahan.
