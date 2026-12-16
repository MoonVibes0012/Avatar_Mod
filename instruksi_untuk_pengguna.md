# Instruksi untuk Pengguna — VTuber Forge 2.1

Panduan singkat dari instalasi sampai siaran. Tidak perlu akun, tidak perlu
internet.

---

## 0. Yang baru di 2.1.0-final (baca 5 menit)

### 0.1 Panel ⚡ Performa LLM

**Pengaturan → AI lokal → ⚡ Performa LLM.**

| Kontrol | Fungsi | Saran |
| --- | --- | --- |
| **Flash Attention** | Menghitung attention per blok; KV cache turun 30–50% | **Aktif** untuk semua HP modern |
| **KV Cache** | Presisi cache: FP16 (paling akurat), Q8_0 (hemat ~50%), Q4_0 (hemat ~75%) | 4–6 GB: Q8_0 · 8 GB+: FP16 · 3 GB: Q4_0 |
| **GPU Layers** | Berapa lapisan dilempar ke GPU (Vulkan/OpenCL) | Mulai 0; naikkan bila "Uji Model" lancar |
| **Threads** | Thread CPU; `0` = otomatis big.LITTLE | Biarkan 0 |
| **Readout** | `Flash Attn · KV · GPU · Thread · Est RAM` | Perhatikan Est RAM vs RAM bebas |

Catatan: KV **Q8/Q4 hanya berlaku bila Flash Attention aktif**. Kalau kamu
mematikan Flash Attention, V-cache otomatis kembali FP16 (kalau tidak, hasil
generasi bisa rusak).

### 0.2 Paksa Tool Call

Model kecil sering "ngobrol" padahal harusnya memanggil tool. Pilih mode di
**Paksa Tool Call**:

- **Auto** — aplikasi mendeteksi: Qwen, Llama 3.1+, Mistral v0.3+, Functionary,
  Hermes → *native*; Gemma, Phi-3, SmolLM, TinyLlama → *forced*.
- **Native** — pakai format bawaan model (`<tool_call>`, `[TOOL_CALLS]`, …).
- **Forced** — skema tool disuntik ke system prompt + dibatasi **grammar GBNF**,
  jadi keluarannya dijamin JSON valid, lalu di-parse, divalidasi, dan
  dieksekusi. Gagal → retry 2× dengan prompt lebih keras → fallback NLU.

Untuk **Gemma 3 4B** (tidak punya format tool): pilih **Forced**.

### 0.3 Berpikir dulu (Thinking)

**Thinking Mode**: `Off` · `Auto` (hanya saat permintaan ambigu) · `Always`.
Slider **Max Thinking Tokens** (0–512, default 192) membatasi panjang
`<think>…</think>`. Blok pikir muncul sebagai panel collapsible
**🧠 Proses Berpikir** di chat — bisa dibuka/tutup, tidak mengganggu jawaban.
Kalau model mengulang-ulang di dalam blok pikir, loop guard memotongnya.

### 0.4 Panel 🛡️ Guardrails

- **Kesehatan** 🟢 (normal) / 🟡 (ada perbaikan JSON atau retry) / 🔴 (circuit
  breaker aktif → sementara pakai NLU, pulih sendiri 60 detik).
- **Guardrails Strict** — validasi skema ketat; matikan bila model benar tapi
  ditolak.
- **Temperature / Repetition Penalty / Maks Retry** — untuk model yang
  mengulang atau terlalu kreatif.
- **Uji Model** — 5 probe cepat: sapaan, JSON, panggilan tool, argumen angka,
  ketahanan loop. Hasil per probe muncul di panel; kalau 3+ gagal, turunkan
  kuantisasi atau ganti model.

### 0.5 Kalau terasa lambat / aneh

| Gejala | Coba |
| --- | --- |
| HP panas, token lambat | Flash Attention aktif, KV Q8/Q4, GPU layers 0, thread 0 |
| Jawaban terpotong/ngawur | Matikan Q4 KV, naikkan Max Retry, turunkan temperature |
| Model "ngobrol" saat harus memanggil tool | Mode **Forced** |
| Tool dipanggil tapi argumen salah tipe | Guardrails Strict aktif (koersi otomatis) |
| Pesan "AI Lokal sibuk, pakai NLU" | Circuit breaker; tunggu 60 detik atau reset di panel |
| Aplikasi tertutup saat memuat model | Model terlalu besar: pakai Q4_K_M ≤3B atau naikkan `n_ctx` kecil (512) |

---

## 1. Memasang aplikasi

1. Unduh APK yang sesuai perangkat (ada di `VTuberForge-2.1.0-release-files.zip`):
   - **arm64-v8a** (`app-arm64-v8a-release.apk`, 4,25 MiB) — hampir semua HP
     Android 2017 ke atas (disarankan).
   - **armeabi-v7a** (`app-armeabi-v7a-release.apk`, 4,04 MiB) — perangkat 32-bit.
   Keduanya sudah ditandatangani sertifikat rilis
   `D7:C9:…:66:14`; unduhan ±4 MB karena `.so` dikompres di dalam APK.
2. Buka berkas APK → izinkan "Instal dari sumber ini" bila diminta.
3. Versi rilis ditandatangani; kalau muncul "aplikasi tidak terpasang", hapus
   versi lama (data scene akan hilang, ekspor dulu).

Syarat sistem:

| Komponen | Minimum | Disarankan |
| --- | --- | --- |
| Android | 8.0 (API 26) | 12+ |
| RAM | 3 GB | 6 GB |
| Penyimpanan | 200 MB | 2 GB (untuk model .gguf) |
| GPU | OpenGL ES 3.0 | ES 3.2, Mali/G58 ke atas |

---

## 2. Saat pertama dibuka

Splash native muncul ±0,9 detik, lalu editor. Kamu akan melihat penjelasan
izin **kamera** — pilih **Lanjut** kalau ingin memakai face tracking, atau
**Nanti** kalau hanya ingin mengedit model. Menolak izin tidak mematikan
aplikasi: editor, render, ekspor, dan AI tetap jalan.

Izin lain diminta saat fiturnya dipakai:

- **Mikrofon** — saat menekan tombol lip-sync audio.
- **Berkas/Foto** — saat mengimpor `.vrm`, `.glb`, atau `.gguf`.

---

## 3. Memuat avatar

1. Ketuk **Import** di toolbar → pilih `.vrm` atau `.glb`.
2. Model muncul di viewport. Gunakan satu jari untuk orbit, dua jari untuk
   zoom, ketuk untuk memilih objek.
3. Panel kanan: ubah transform, material (warna, gloss, metalness), dan
   morph/shape key.
4. **Simpan**: menu → Save. Berkas tersimpan di penyimpanan aplikasi
   (`vtf-engine/2`), ikut terhapus bila aplikasi di-uninstall.

Ekspor: **Export → OBJ / GLB / PNG**. OBJ paling kompatibel untuk Blender;
GLB mempertahankan material.

---

## 4. Face tracking

1. Buka **Tracking** → aktifkan kamera.
2. Hadapkan wajah ke cahaya, Jarak 40–70 cm.
3. Kalau ruangan redup, aplikasi **menahan pose terakhir** alih-alih membuat
   kepala bergetar — ini disengaja (anti-blur).
4. Slider **Smoothing** mengatur kecepatan reaksi:
   - ke kiri = lebih responsif, sedikit jitter;
   - ke kanan = lebih halus, sedikit tertinggal.

Gestur yang dikenali: angguk, geleng, lambaian tangan, bicara, kedip, senyum,
alis naik, jempol, telapak terbuka. Aktifkan di **Tracking → Gestures**.

---

## 5. Lip-sync

Dua mode:

- **Teks** — tempel kalimat, avatar mengucapkan viseme yang sesuai
  (a/i/u/e/o, m/b/p, f/v). Cocok untuk dialog yang sudah ditulis.
- **Audio** — nyalakan mikrofon; volume suara menggerakkan mulut dengan
  attack/release agar tidak "klep-klep".

Kalibrasi sekali di ruangan yang akan dipakai (tombol **Kalibrasi**), supaya
ambang diam dan bicara sesuai.

---

## 6. VMC / OSC (kirim gerakan ke aplikasi lain)

VTuber Forge bisa mengirim data tracking ke VSeeFace, Warudo, VRChat, atau
aplikasi lain yang mendukung VMC.

1. Pastikan HP dan PC di jaringan Wi-Fi yang sama.
2. Buka **Tracking → VMC**, isi IP PC (mis. `192.168.1.10`) dan port `39539`.
3. Nyalakan **Start**. Data dikirim 30–60 paket/detik lewat UDP.
4. Di aplikasi penerima, aktifkan "VMC receive".

Tidak ada data yang keluar dari jaringan lokal. Kalau Wi-Fi memblokir UDP,
gunakan hotspot dari PC.

---

## 7. Panggung (stage builder)

Menu **Scene → Stage** menyediakan empat preset:

- **Studio** — lantai, backdrop, dua lampu.
- **Void** — hanya lantai dan backdrop gelap.
- **Room** — ruangan dengan meja dan properti.
- **Concert** — panggung tinggi + lampu sorot.

Semua objek diberi tag `stage`, jadi **Clear stage** hanya menghapus panggung,
bukan avatar atau objek lain.

---

## 8. AI lokal (.gguf)

1. Siapkan berkas `.gguf` (Q4_K_M disarankan). Contoh: Qwen2.5-1.5B-Instruct,
   Llama-3.2-1B-Instruct, Gemma-2-2B.
2. **Pengaturan → AI Lokal → Impor model** → pilih berkas.
3. Aplikasi menghitung anggaran RAM sebelum memuat. Kalau tidak muat, kamu
   diberi tahu dan disarankan memakai kuantisasi lebih kecil — bukan crash.
4. Setelah dimuat, buka chat dan tulis perintah biasa:

   - "buat 3 kotak merah"
   - "buat panggung konser"
   - "ekspresi senang"
   - "warnai objek jadi toska"
   - "buka skill manager"

5. Balasan model bisa berupa teks atau pemanggilan skill. Token muncul
   bertahap (streaming), jadi tidak perlu menunggu selesai.

**Tips ukuran model**

| RAM perangkat | Model yang aman |
| --- | --- |
| 3 GB | 0.5B–1B Q4_K_M, `n_ctx` 2048 |
| 4–6 GB | 1.5B–3B Q4_K_M, `n_ctx` 4096 |
| 8 GB+ | 7B Q4_K_M, `n_ctx` 4096–8192 |

Model tidak pernah dikirim ke mana pun; inferensi berjalan di CPU/GPU
perangkat.

---

## 9. Skill Manager

Panel untuk melihat **43 skill** yang bisa dipanggil chat/agen:

- Cari nama skill, filter per grup.
- Matikan skill yang tidak dipakai agar model kecil tidak bingung.
- Ketuk contoh kalimat untuk langsung menguji.
- Pengaturan disimpan di perangkat.

---

## 10. Masalah umum

| Gejala | Penyebab & solusi |
| --- | --- |
| Layar putih setelah splash | WebView crash. Tutup paksa, buka lagi. Kalau berulang, hapus data aplikasi. |
| Kamera hitam | Izin ditolak atau kamera dipakai aplikasi lain. Cek Pengaturan Android → Izin. |
| Avatar gelap | Normal map/DDS tidak terbaca; coba ekspor ulang GLB dengan tekstur PNG. |
| Model AI gagal dimuat | Format bukan GGUF, atau kuantisasi terlalu besar. Coba Q4_K_M / Q3_K_M. |
| VMC tidak sampai | Wi-Fi beda jaringan, firewall, atau port salah. UDP 39539 harus terbuka. |
| Aplikasi terasa berat | Turunkan resolusi viewport di Pengaturan → Render, matikan bayangan. |

---

## 11. Privasi

Semua proses berjalan di perangkat. Tidak ada akun, analitik, iklan, atau
unggahan. Detail lengkap ada di [`PRIVACY.md`](PRIVACY.md).

---

## Pembaruan build 210 — apa yang berubah untuk Anda

### 1. Panel AI Lokal sekarang jujur

Kalau pustaka native tidak siap, panel menampilkan **badge merah
"BACKEND STUB"** atau pesan `loadLibrary gagal: …`, bukan sekadar tulisan
"stub" kecil. Buka **Diagnostik native** di panel yang sama untuk melihat:

- ABI perangkat (`arm64-v8a` / `armeabi-v7a`) dan versi Android,
- lokasi `nativeLibraryDir` dan daftar `.so` beserta ukurannya,
- `nativeVersion` dan pesan error asli.

Kalau `.so` tidak ada atau ukurannya ~1 MB, APK-nya dibangun tanpa LLM.
APK rilis 2.1.0 membawa `libplaycanvas_mali_gles3.so` **5,4 MB (arm64)** /
**3,9 MB (armv7)** berisi llama.cpp statis + `libc++_shared.so`; pakai APK dari
kanal resmi, bukan build lokal
tanpa NDK.

### 2. Model Optimizer (menu 🎚 Optimalkan)

Di **Pengaturan → AI lokal → daftar model**, setiap model punya tombol
**🎚 Optimalkan**:

1. Pilih target parameter (slider 0.1B … ukuran asli, atau preset
   0.1/0.2/0.3/0.5/0.8/1/1.5/2B).
2. Pilih target kuantisasi. **Q8_0 / Q4_0** bisa diproses langsung di HP;
   **Q4_K_M / Q2_K / IQ1_S** ditandai "butuh desktop" (butuh tabel kuantisasi
   ggml) — varian tetap bisa dibuat tetapi tensor K-quant dibiarkan apa adanya.
3. Lihat perkiraan ukuran & RAM sebelum menekan **Optimalkan**.
4. Varian muncul di daftar: **Muat** atau **Hapus**. Model asli tidak pernah
   diubah atau dihapus.

Peringatan muncul bila target < 0.2B (kualitas turun drastis) atau layer yang
dibuang melewati batas aman.

### 3. Model 0.1B: apa yang realistis

SmolLM2-135M IQ1_S (79 MB) sangat cepat (155 tok/s di CPU 2 core) tetapi
jawabannya sering tidak nyambung. Guardrails sekarang menangkap 8 dari 10
keluaran kacau (retry atau fallback NLU) — tetapi **tidak** bisa mengubah model
0.1B menjadi pintar. Untuk chat yang enak dipakai:

| Kebutuhan | Model yang disarankan |
|---|---|
| Uji cepat / offline ketat | SmolLM2-135M (IQ1_S) |
| Chat ringan + tool call | Qwen3.5-0.8B (Q4_K_M) |
| Jawaban paling masuk akal | Gemma-3-4B (Q4_K_M, ±0,9 tok/s di CPU) |

### 4. Fitur baru yang mudah ditemukan

- **Menu** (Command Palette: `Ctrl/⌘+K`): Project Manager, Asset Library,
  Preset Manager, Scene Templates, Undo Timeline, Auto-Save & Versioning,
  Import/Export Wizard, Model Manager, Tool Pack, Recording Studio,
  Screenshot, Performance Dashboard, Theme, Shortcuts, About, Bantuan,
  Backup & Restore, Diagnostics.
- **Inspector**: transform lengkap, material lanjutan, mesh info, modifier
  stack, constraint/parent, bone, morph, animation, physics, tag & layer,
  metadata, batch, measure/ruler, LOD, hitbox, light, camera, validator +
  auto-fix.
- **Avatar dasar**: proporsi 6,5 kepala, tiga gaya rambut (pendek, panjang,
  twin tail) dan tiga pakaian (kasual, sekolah, jas).
- **Chat**: unggah foto → mode **Native / Forced / Auto**; model teks tetap
  bisa "melihat" lewat analisis warna/komposisi (Forced Vision).

### 5. Kalau aplikasi menolak memuat model

1. Buka **Diagnostik native** — pastikan `versi native` bukan `-`.
2. Pastikan ruang kosong ≥ ukuran model + 25 %.
3. Model 4B di HP 3 GB RAM akan ditolak `budget.rs` dengan alasan jelas;
   turunkan `n_ctx` (2048 → 1024) atau pakai model lebih kecil.
4. Berkas `.gguf` yang terpotong sekarang ditolak lebih awal dengan pesan
   "berkas tidak lengkap" — unduh ulang.
