# DESIGN_RULES — VTuber Forge (studio instrument)

Ringkasan aturan desain yang **mengikat** semua perubahan UI di repo ini.
Disarikan dari dua skill desain yang dipasang di `.agents/skills/`
(`nutlope/hallmark` dan `cyxzdev/Uncodixfy`), lalu diterjemahkan ke kebutuhan
aplikasi studio avatar yang dipakai di HP, satu tangan, di ruangan gelap.

Berlaku untuk `app/src/main/assets/css/*.css`, markup `app.html`, dan semua
modul `js/ui/*` yang membangun DOM.

---

## 0. Arah visual: "instrumen studio", bukan "dashboard SaaS"

Aplikasi ini alat kerja: kanvas 3D di tengah, panel di tepi, angka di inspector.
Bahasa visualnya mengikuti instrumen audio/3D profesional — permukaan datar,
garis rambut 1px, angka monospasi, aksen hanya untuk status. Bukan landing page,
bukan "control room cosplay".

---

## 1. Larangan keras (tidak bisa dinegosiasikan)

| # | Dilarang | Kenapa |
|---|---|---|
| 1 | `border-radius` > 12px pada elemen apa pun | sudut besar = bahasa "kartu SaaS generik" |
| 2 | Tombol pill (`border-radius: 999px` / `50%` pada tombol persegi) | bentuk pil menyembunyikan hierarki |
| 3 | Glassmorphism (`backdrop-filter: blur/…`), panel melayang, shell kaca | membuat teks tidak terbaca di atas kanvas 3D |
| 4 | Gradient dekoratif (ungu→biru, radial glow, conic) | dekorasi yang menipu kedalaman |
| 5 | Font default sebagai font utama: `Inter`, `Roboto`, `Arial`, `Segoe UI`, `system-ui` | penanda paling jelas "AI generated" |
| 6 | Layout template: gradient ungu, satu kolom tengah, tiga kartu sama lebar | bukan struktur alat kerja |
| 7 | Animasi template: `hover translate`, `scale(.97)` di tekan, shadow besar | gerak tanpa makna |
| 8 | `transition: all` | tidak terprediksi, mahal di WebView |
| 9 | Emoji sebagai ikon, label eyebrow, label KAPITAL ber-tracking | dekorasi, bukan informasi |
| 10 | Kartu di dalam kartu (card in card) | kedalaman palsu |
| 11 | `title` bawaan browser sebagai satu-satunya penjelasan tombol | tidak muncul di WebView sentuh |
| 12 | Tombol aktif tanpa efek | tombol mati lebih buruk daripada tombol tidak ada |

---

## 2. Skala yang wajib dipakai

**Spasi:** 4 / 8 / 12 / 16 / 24 / 32 px. Tidak ada 5, 7, 9, 10, 13, 18, 20, 22.

**Radius:** 4 (chip kecil), 6 (tombol/input), 8 (kartu/section), 10 (sheet), 12 (maksimum, hanya sheet penuh).

**Tipe (rem/px):** 10 (meta) · 11 (label) · 12 (tombol kecil) · 13 (body) · 15 (judul section) · 18 (judul sheet) · 24 (angka besar).

**Ketuk:** minimum 44×44 px untuk setiap kontrol yang bisa ditekan; dock 48 px.

**Garis:** 1px `--rule` untuk pemisah, 1px `--rule-strong` untuk fokus/aktif.

**Bayangan:** maksimum `0 2px 8px rgba(0,0,0,.28)`. Tidak ada glow, tidak ada bayangan berwarna.

**Gerak:** 120–160 ms, hanya `opacity`, `background-color`, `color`, `border-color`.
Tidak pernah `width`, `height`, `top`, `left`, `transform: translateY`.

---

## 3. Token (satu sumber kebenaran)

Semua warna, font, radius, dan ukuran datang dari `:root` di `css/style.css`.
Tidak ada nilai warna literal di aturan komponen.

```
--bg / --bg-panel / --bg-raised / --bg-sunken
--text / --text-2 / --text-3
--rule / --rule-strong
--accent (satu aksen, cyan pudar) / --accent-ink / --danger / --warn / --ok
--font-ui / --font-display / --font-num
```

Aksen hanya menandai **status** (aktif, tersambung, error), tidak pernah dekorasi.

---

## 4. Font

- **UI/body:** IBM Plex Sans (400/500/600) — humanis, angka jelas, bukan font default sistem.
- **Judul & label panel:** Space Grotesk (500/600) — sedikit teknis, dipakai hemat.
- **Angka/metrik:** IBM Plex Mono (400/500) — agar kolom angka tidak "menari".

Dimuat lokal dari `assets/fonts/*.woff2` (`@font-face`, `font-display: swap`).
Tanpa internet, tanpa Google Fonts.

---

## 5. Struktur & tata letak

1. **Kanvas penuh** di belakang; panel adalah *sheet* yang menempel di tepi bawah, bukan modal melayang.
2. **Satu sumbu:** panel kiri = membuat/mengimpor, panel kanan = memeriksa/mengubah. Tidak pernah dua panel terbuka bersamaan.
3. **Sheet** memakai `display:flex; flex-direction:column;` dengan `min-height:0` pada isi yang menggulir — ini yang mencegah isi terpotong.
4. `overflow-x: clip` pada `html` dan `body`; tidak ada `100vw`.
5. Setiap baris angka memakai grid `minmax(0,1fr)` agar tidak meluber.
6. Panel tidak boleh menutupi dock: `bottom` sheet = tinggi dock + 8px.
7. `z-index` hanya dari skala tetap: kanvas 0, HUD 40, panel 60, backdrop 55, sheet AI 70, chat 80, palette 90, toast 100.

---

## 6. Kontrol

- **Tombol:** latar `--bg-raised`, garis 1px, radius 6, tinggi ≥ 40 (dock/menu utama 44), teks 12–13px, tanpa uppercase ber-tracking.
- **Tombol ikon di toolbar atas:** ikon 18px + label teks 10px di bawahnya; `aria-label` tetap ada; tooltip in-app saat ditekan lama.
- **Segmented control:** satu kotak bergaris, pembagi 1px, item aktif hanya berubah latar/teks.
- **Switch:** kotak 40×22 radius 4 (bukan pil), kenop persegi radius 2.
- **Slider:** track 2px, thumb 16×16 radius 4, tanpa glow.
- **Input:** radius 6, garis 1px, fokus `--rule-strong` + `outline: none` (fokus terlihat dari border).

---

## 7. Status & pesan

- Status memakai **teks + titik 6px**, bukan badge berpendar.
- Nama status ditulis apa adanya: "native siap", "pratinjau", "belum ada model".
- Tombol yang belum berfungsi: `disabled` + label "Segera hadir". Tidak ada tombol mati.

---

## 8. Checklist review (dipakai `tests/test_user_journey.js`)

- [ ] tidak ada `border-radius` > 12px
- [ ] tidak ada `backdrop-filter`
- [ ] tidak ada `linear-gradient` / `radial-gradient` pada komponen (kecuali kanvas)
- [ ] semua label tombol terlihat dan tidak terpotong
- [ ] semua target sentuh ≥ 44px
- [ ] `scrollWidth <= innerWidth` di 360/412/480
- [ ] tidak ada bounding box yang beririsan (kecuali overlay yang memang di atas sheet)
- [ ] setiap tombol aktif mengubah state/DOM saat diklik
