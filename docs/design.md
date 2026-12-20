# DESIGN — bmz downlod

**Design target:** minimal local downloader utility  
**Reference:** dark monochrome utility UI  
**Priority:** clarity > decoration

---

# 1. Design Philosophy

`bmz downlod` harus terasa seperti utility lokal yang cepat dan ringan.

Bukan:

- SaaS dashboard
- social media app
- file manager
- modern marketing landing page

Visual utama:

- dark
- monochrome
- terminal-inspired
- clean
- compact
- functional

User harus langsung memahami satu hal:

**paste link di tengah layar.**

---

# 2. Visual Identity

Brand:

```text
>> bmz downlod
```

Wordmark menggunakan teks.

Tidak memerlukan logo kompleks pada MVP.

Optional center mark:

```text
>>
```

atau simbol line-art sederhana.

---

# 3. Color System

## Background

```css
--bg-main: #050505;
--bg-panel: #0d0d0d;
--bg-hover: #161616;
```

## Text

```css
--text-main: #f3f3f3;
--text-secondary: #9a9a9a;
--text-muted: #666666;
```

## Border

```css
--border: #303030;
--border-hover: #555555;
```

## State

```css
--error: #d86c6c;
--success: #8fae8f;
```

Accent warna harus sangat minimal.

Jangan gunakan gradient.

---

# 4. Typography

Primary font:

```css
font-family:
  "JetBrains Mono",
  "Cascadia Code",
  "Consolas",
  monospace;
```

Tidak wajib load font dari internet.

System/local fallback wajib tersedia.

## Sizes

Brand:

```text
16–18px
```

Main input:

```text
15–16px
```

Button:

```text
13–14px
```

Media metadata:

```text
12–13px
```

Status/error:

```text
12–13px
```

---

# 5. Page Structure

Desktop:

```text
┌───────────────────────────────────────────────────────┐
│ >> bmz downlod                     supported services │
│                                                       │
│                                                       │
│                         >>                            │
│                                                       │
│          [ paste the link here.............. ] [paste]│
│                        [ analyze ]                     │
│                                                       │
│                instagram · x · tiktok                 │
│                                                       │
└───────────────────────────────────────────────────────┘
```

No sidebar pada MVP.

No top navigation menu.

Header hanya digunakan sebagai identity + supported services.

---

# 6. Global Layout

```css
body {
  min-height: 100vh;
}
```

Content center menggunakan container.

Recommended max width:

```text
1000–1120px
```

Main input area:

```text
620–760px
```

Horizontal padding:

```text
24px desktop
16px mobile
```

---

# 7. Header

Position:

top.

Layout:

```text
left:  >> bmz downlod
right: supported services
```

Recommended:

```text
height: 64px
padding: 0 32px
```

Header tidak perlu sticky.

Border bottom optional:

```css
border-bottom: 1px solid #161616;
```

---

# 8. Empty State

Main content vertical center.

Structure:

```text
                    >>

       [ paste the link here........ ] [ paste ]

                   [ analyze ]

             instagram · x · tiktok
```

Jangan gunakan card besar untuk membungkus input.

Biarkan background kosong.

---

# 9. Input Component

Recommended height:

```text
44px
```

Style:

```text
background: transparent
border: 1px solid #303030
border-radius: 10px
```

Padding:

```text
12px 14px
```

Placeholder:

```text
paste the link here
```

Focused state:

```text
border becomes slightly brighter
```

Tidak ada neon glow.

---

# 10. Paste Button

Diletakkan di kanan input.

Text:

```text
paste
```

Optional icon:

```text
clipboard
```

Style:

- background `#151515`
- border `#303030`
- white text
- rounded
- height sama dengan input

Hover:

```text
background #1b1b1b
border #555
```

---

# 11. Analyze Button

Di bawah input.

Text:

```text
analyze
```

Width:

```text
120–150px
```

Height:

```text
38–42px
```

Tidak perlu full width.

Disabled:

```text
opacity: .35
cursor: not-allowed
```

---

# 12. Loading State

Jangan memakai spinner besar.

Gunakan terminal-like status.

Example:

```text
> analyzing link...
```

Kemudian jika perlu:

```text
> resolving media...
```

Satu line cukup untuk MVP.

Animated dots boleh digunakan.

Contoh:

```text
resolving media.
resolving media..
resolving media...
```

Animation harus halus dan tidak mencolok.

---

# 13. Result Header

Setelah analyze selesai, center mark/input area bergeser menjadi result layout.

Example:

```text
instagram
@username

6 media found
```

Alignment:

left.

Metadata hierarchy:

```text
platform        small uppercase / muted
@username       main
6 media found   muted
```

Caption post boleh ditampilkan maksimal 2 baris.

Jika terlalu panjang:

ellipsis.

---

# 14. Selection Toolbar

Structure:

```text
[ select all ] [ unselect all ]             4 selected
```

Desktop:

- action kiri
- selected count kanan

Mobile:

boleh wrap.

Buttons compact.

Height:

```text
32–36px
```

---

# 15. Media Grid

Desktop:

```text
3 columns
```

Wide desktop optional:

```text
4 columns
```

Tablet:

```text
2 columns
```

Mobile:

```text
1–2 columns
```

Recommended CSS:

```css
grid-template-columns:
  repeat(auto-fill, minmax(220px, 1fr));
```

Gap:

```text
14–16px
```

---

# 16. Media Card

Card structure:

```text
┌─────────────────────┐
│ ✓                   │
│                     │
│      thumbnail      │
│                     │
├─────────────────────┤
│ IMAGE 01            │
│ 1080 × 1350         │
└─────────────────────┘
```

Recommended:

```text
border-radius: 10px
border: 1px solid #272727
background: #0d0d0d
overflow: hidden
```

Cursor:

```text
pointer
```

---

# 17. Thumbnail

Ratio:

```text
1:1
```

atau source-aware preview bila mudah.

Recommended default:

```css
aspect-ratio: 1 / 1;
object-fit: cover;
```

Image tidak boleh stretch.

Video preview boleh menampilkan:

```text
▶
```

kecil di tengah atau pojok.

---

# 18. Selected State

Default hasil analyze:

semua selected.

Selected card:

```text
border: #707070
```

Indicator:

```text
✓
```

position:

top-right.

Indicator container:

```text
28 × 28px
```

Tidak perlu checkbox native.

---

# 19. Unselected State

Unselected media:

```text
opacity: .45–.6
```

Thumbnail sedikit redup.

Border kembali default.

Card masih bisa diklik.

---

# 20. Hover State

Hover selected/unselected:

```text
border sedikit lebih terang
background sedikit naik
```

Transition:

```text
100–150ms
```

Do not use:

- scale besar
- bouncing
- glow
- tilt
- blur animation

---

# 21. Media Metadata

Bottom card:

```text
IMAGE 01
1080 × 1350
```

atau:

```text
VIDEO 03
00:18 · 1080p
```

Primary:

```text
13px
```

Secondary:

```text
12px
color muted
```

---

# 22. Download Area

Di bawah grid.

Recommended:

```text
center aligned
margin-top: 24–32px
```

Button:

```text
↓ download selected (6)
```

Height:

```text
44px
```

Padding:

```text
0 20–24px
```

Button dibuat sedikit lebih terang dari control lain karena merupakan primary action.

Tetap monochrome.

---

# 23. Download Disabled State

Jika selected count = 0:

```text
download selected (0)
```

State:

```text
opacity .35
cursor not-allowed
```

---

# 24. Downloading State

Button berubah menjadi:

```text
preparing download...
```

atau:

```text
downloading 4 media...
```

Disable selection controls selama backend sedang mempersiapkan ZIP jika diperlukan.

Setelah selesai:

```text
download ready
```

Status dapat hilang otomatis.

---

# 25. Error State

Error berada dekat input/result area.

Example:

```text
! this post is private or unavailable
```

Style:

```text
font-size: 12–13px
color: error
```

Tidak menggunakan modal.

Tidak menggunakan browser alert.

---

# 26. Success State

Example:

```text
download ready
```

atau:

```text
6 media found
```

Success feedback harus kecil.

Tidak perlu toast system kompleks.

---

# 27. Responsive Rules

## >= 1024px

- container max ~1100px
- 3–4 media columns
- header horizontal

## 640–1023px

- 2–3 media columns
- reduced horizontal padding

## < 640px

Header:

```text
>> bmz downlod
supported services
```

boleh menjadi dua baris.

Input:

```text
full width
```

Paste button tetap dapat berada di kanan atau pindah ke bawah bila terlalu sempit.

Media:

```text
1–2 columns
```

Download button:

```text
full width
```

---

# 28. Page States

Aplikasi hanya membutuhkan state berikut:

## State 1 — Empty

```text
input kosong
analyze disabled
```

## State 2 — URL Ready

```text
input berisi URL valid
analyze enabled
```

## State 3 — Loading

```text
analyze disabled
loading status shown
```

## State 4 — Results

```text
post metadata
selection toolbar
media grid
download button
```

## State 5 — Downloading

```text
download button loading
```

## State 6 — Error

```text
inline error
```

Tidak perlu route/page tambahan.

---

# 29. Interaction Rules

## Paste

Klik paste:

1. baca clipboard melalui Clipboard API
2. masukkan value ke input
3. validasi URL
4. update Analyze button

Jika clipboard permission ditolak:

jangan error besar.

User tetap bisa Ctrl+V.

---

## Analyze

Klik analyze:

1. lock Analyze
2. show loading
3. POST `/api/analyze`
4. render result
5. selected all by default

---

## Card Click

Klik card:

```text
selected = !selected
```

Kemudian:

- update visual
- update selected count
- update download button

---

## Select All

Semua:

```text
selected = true
```

---

## Unselect All

Semua:

```text
selected = false
```

---

## Download

Klik:

1. collect selected IDs
2. POST `/api/download`
3. receive Blob
4. trigger browser download
5. show completion status

---

# 30. Animation

Maximum transition:

```text
150ms
```

Allowed:

- hover background
- hover border
- opacity
- simple loading dots

Avoid:

- entrance animation panjang
- page transition
- bounce
- card zoom
- parallax
- glowing border
- animated gradient

---

# 31. Icons

Gunakan icon seminimal mungkin.

Allowed:

- `>>`
- clipboard
- download arrow
- play
- check

Jika icon library tidak diperlukan:

gunakan Unicode / SVG lokal.

Jangan load icon library hanya untuk 3–4 icon.

---

# 32. Assets

Frontend harus tetap berjalan tanpa internet.

Jangan bergantung pada:

- Google Fonts
- CDN stylesheet
- external JS library
- remote icon library

Thumbnail media dari source platform tetap dapat menggunakan remote source URL selama Analyze result aktif.

---

# 33. Accessibility

Minimum requirements:

- button memakai `<button>`
- input memakai `<input>`
- keyboard focus terlihat
- media card dapat di-toggle dengan keyboard bila dibuat sebagai interactive element
- `aria-pressed` atau equivalent untuk selected card
- error mempunyai readable text
- jangan hanya menggunakan warna untuk selected state

---

# 34. UI Copy

Gunakan lowercase untuk menjaga karakter interface.

Preferred copy:

```text
paste the link here
paste
analyze
select all
unselect all
download selected
media found
analyzing link...
resolving media...
preparing download...
download ready
```

Platform names tetap:

```text
Instagram
X
TikTok
```

---

# 35. Do Not Add

Codex/developer tidak boleh menambahkan tanpa permintaan:

- sidebar
- hamburger menu
- theme switcher
- account avatar
- dashboard
- analytics
- download history
- favorite
- search bar lain
- settings screen
- hero marketing copy
- gradient
- large logo
- background illustration
- promotional footer
- FAQ
- unnecessary cards
- popup/modal untuk normal flow

---

# 36. Design Acceptance Criteria

UI dianggap sesuai ketika:

- [ ] Background hampir hitam.
- [ ] Wordmark `>> bmz downlod` terlihat.
- [ ] Input adalah fokus utama initial screen.
- [ ] Tidak ada sidebar.
- [ ] Tidak ada dashboard.
- [ ] Tidak ada gradient.
- [ ] Analyze state jelas.
- [ ] Loading tidak menggunakan spinner besar.
- [ ] Results memakai media grid.
- [ ] Semua media selected secara default.
- [ ] Card bisa di-toggle.
- [ ] Selected state memiliki check indicator.
- [ ] Unselected card terlihat redup.
- [ ] Select All tersedia.
- [ ] Unselect All tersedia.
- [ ] Selected count selalu terlihat.
- [ ] Download button menjadi primary action.
- [ ] Error inline.
- [ ] Layout responsive.
- [ ] UI usable dengan keyboard.
- [ ] Tidak membutuhkan CDN.

---

# 37. Final Design Rule

`bmz downlod` harus selalu terasa seperti:

```text
paste → inspect → select → download
```

Jika elemen UI tidak membantu salah satu langkah tersebut, kemungkinan besar elemen itu tidak perlu ada pada MVP.
