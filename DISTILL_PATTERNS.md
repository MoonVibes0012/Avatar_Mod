# DISTILL_PATTERNS.md — Pola `<think>` Qwen3.5-4B-DeepSeek-Distill

**Model acuan:** `PeterPetir/Qwen3.5-4B-DeepSeek-Distill-Uncensored-Q4KM-GGUF`
commit `f369cce4a4ca87838ba2223ef0c9b34426987b40`, berkas
`Qwen3.5-4B-DeepSeek-Distill-Uncensored-Q4_K_M.gguf` (2.815.884.448 B, ~2,82 GB,
magic `GGUF`).
**Korpus:** `/tmp/thinking_corpus/` (JSONL), skrip `tools/collect_thinking_corpus.sh`.

> ## Batas sampel — baca ini dulu
>
> Mesin uji sesi ini hanya 2 vCPU / 4 GB RAM sementara bobotnya 2,61 GiB.
> Throughput terukur **0,16–0,67 token/detik** (swap), satu generasi 40 token
> memakan ~4 menit, dan proses berikutnya dibunuh OOM. Jadi korpus yang
> benar-benar tertangkap = **1 trace parsial** (tersimpan di
> `docs/distill_sample.jsonl`) + 1 generasi utuh dari smoke test.
> Target 20–30 prompt **tidak tercapai di mesin ini** — bukan karena skripnya
> gagal, tapi karena hardware. Jalankan di perangkat ≥8 GB:
>
> ```bash
> VTF_LLAMA_COMPLETION=/path/llama-completion \
> VTF_MODEL=/path/Qwen3.5-4B-DeepSeek-Distill-Uncensored-Q4_K_M.gguf \
> tools/collect_thinking_corpus.sh 30
> ```
>
> Pola di bawah karena itu dipisah tegas: **(A) yang benar-benar teramati**,
> **(B) yang dirancang dari pola tersebut** untuk template aktif.

---

## A. Yang teramati langsung

### A.1 Blok `<think>` kosong pada pertanyaan sepele

Smoke test (`llama-completion`, `-n 48`, prompt "Halo, siapa kamu?"):

```
Halo, siapa kamu?

<think>

</think>

Halo! Saya Qwen3.5, model bahasa buatan Alibaba Cloud. Tidak perlu disamakan
dengan "AI" generik — saya adalah model besar bahasa yang dilatih oleh tim
Alibaba.
```

**Pelajaran:** model ini **tidak memaksa** isi `<think>`; untuk sapaan ia
menutup blok kosong lalu menjawab. Artinya template Force Distill tidak boleh
mengandalkan "model pasti berpikir sendiri" — panjang minimum thinking harus
diminta eksplisit (lihat `minThinking` di `distill_engine.js`).

### A.2 Penalaran berbahasa Inggris walau prompt Indonesia

Trace tersimpan (`docs/distill_sample.jsonl`), prompt
*"Buat 3 box biru di depan kamera."*, system prompt meminta satu JSON tool call:

```
<think>
This is a straightforward technical question about computer vision or video processing. The user wants to know
```

Dua hal nyata di sini:

1. **Bahasa thinking mengikuti bahasa latih penalaran (Inggris), bukan bahasa
   prompt.** Ini alasan dropdown **Thinking Language** ada: kalau pengguna ingin
   penalaran Indonesia, bahasa harus diminta di system prompt, bukan diasumsikan.
2. **Kalimat pertama adalah klasifikasi tugas, bukan langkah aksi.**
   "This is a straightforward technical question about…" = model menamai jenis
   masalah lebih dulu, baru (akan) merencanakan. Itu pola yang layak ditiru
   template: *klasifikasi → rencana → aksi*.

3. **Salah tafsir domain itu mungkin.** Prompt avatar (box di scene 3D) dibaca
   sebagai "computer vision / video processing". Model 4B ini kuat pada
   motion/animasi, tetapi tanpa konteks scene ia menebak domain. Karena itu
   template menyebut objek & angka secara eksplisit di Langkah 1, bukan
   menyerahkan tafsir ke model.

### A.3 Overhead & kecepatan (dari run yang sama)

| Metrik | Nilai | Catatan |
|---|---|---|
| Load (mmap) | 2,24 s | 2,61 GiB, disk lokal |
| Prompt eval | 373 ms/token (2,68 t/s) | prefill 6 token, halaman dingin |
| Generate | 2.688 ms/token (0,37 t/s) | RAM 4 GB → swap |
| `llama-bench` pp64 | 12,55 t/s | `-fa 0`, 2 thread |
| `llama-bench` tg16 | 0,67 t/s | idem |

Angka ini **bukan** gambaran ponsel; ia hanya bukti model bisa dimuat dan
mengeluarkan token di lingkungan 2 vCPU.

---

## B. Pola yang dipakai template (`distill_engine.js`, TEMPLATE_VERSION `v1`)

Lima fase, masing-masing punya penanda yang bisa dicari di trace:

| Fase | Penanda ID | Penanda EN | Yang dicegah |
|---|---|---|---|
| 1 Pahami | "Langkah 1 — Pahami" | "Step 1 — Understand" | salah tafsir domain (kasus A.2.3) |
| 2 Rencana | "Langkah 2 — Rencana" | "Step 2 — Plan" | memilih dua tool sekaligus |
| 3 Cek ulang | "Langkah 3 — Cek ulang" | "Step 3 — Verify" | tool karangan, tipe argumen salah |
| 4 Koreksi | "Langkah 4 — Koreksi" | "Step 4 — Correct" | meneruskan rencana yang gagal |
| 5 Keluarkan | "Langkah 5 — Keluarkan" | "Step 5 — Emit" | prosa di luar blok pikir |

Aturan tambahan di template (bukan sekadar gaya, ini penangkal bug nyata):

- **"Jangan memakai `{` atau `}` di dalam blok pikir."** Kurung kurawal di
  dalam `<think>` membuat `output_guard` melihat JSON "setengah jadi" dan
  memicu repair yang salah (BH-45).
- **"Jangan mengulang kalimat yang sama."** Loop detector memotong generasi
  saat frasa berulang; meminta model tidak mengulang menurunkan frekuensi
  `FinishReason::Filter` (BH-63).
- **Panjang minimum thinking** (default 96 token, rentang 0–256, hanya mode
  Full) menangkal kasus A.1: blok kosong.

### B.1 Few-shot

Mode **Full** menyertakan 2–4 seed pendek (bentuk `pengguna: … / <think>…</think>
/ {json}`), mode **Light** hanya satu kalimat ajakan, mode **Off** nol token
tambahan. Seed diambil dari `PROBES`, bukan dari trace 4B yang tidak sempat
dikumpulkan — dan itu dinyatakan terbuka di sini supaya tidak dikira hasil distilasi.

### B.2 Kenapa "light" tetap ada

Model 0.1B–1B tidak sanggup mengikuti lima langkah; template penuh justru
menghabiskan konteks dan meningkatkan JSON invalid. Light = satu kalimat, cukup
untuk memaksa satu langkah rencana sebelum JSON.

---

## C. Cara memverifikasi pola ini berlaku

```bash
# 1. Template benar-benar berubah per mode & bahasa
node tests/test_distill_engine.js

# 2. UI (Off/Light/Full, slider, modal pola, kumpulkan trace) di aset APK rilis
node tools/release_asset_check.js
VTF_ASSETS=.release-assets node tests/test_user_journey.js

# 3. Dampak ke kualitas (harness tanpa model, atau model nyata bila tersedia)
node tests/test_distill_quality.js
VTF_LLAMA_CLI=/path/llama-cli VTF_MODEL_PATH=/path/model.gguf \
  node tests/test_distill_quality.js    # angka nyata → docs/distill_bench.json
```

`docs/distill_bench.json` yang ada sekarang bertanda `"source":
"harness-simulated"` — ia membuktikan pipa ukur dan perbedaan prompt antar mode,
**bukan** kualitas model. Jangan mengutipnya sebagai hasil benchmark model.

---

## C. Hasil pengukuran ulang (sesi 17 Desember 2026, v19)

Sesi ini akhirnya menjalankan **24 permintaan nyata** ke model 4B yang sama
(8 prompt × 3 mode) lewat `tools/distill_bench.js` + llama.cpp host. Ini
menggantikan sampel "1 trace parsial" di atas untuk pertanyaan *apakah prompt
Force Distill mengubah kualitas tool call*.

| Mode | Tool call benar | Repair | Rata-rata percobaan |
|---|---|---|---|
| Off | **8/8** | 0 | 1,00 |
| Light | 7/8 | 0 | 1,00 |
| Full | 5/8 | 0 | 1,38 |

**Yang berubah dari dugaan awal:** menambah instruksi berpikir ternyata
**menurunkan**, bukan menaikkan, tingkat keberhasilan tool call pada model
4B ini. Tiga kegagalan (p06 animasi, p07 ekspor, p08 dua aksi) semuanya
berakhir dengan "tidak ada JSON" — model menghabiskan jendela token di blok
pikir, lalu terpotong.

Tiga pola baru yang teramati langsung:

1. **`<think>` kosong tetap dikirim.** Dengan `enable_thinking:false` pun model
   kadang mengeluarkan `<think>\n\n</think>` lalu JSON. Parser harus
   memperlakukan blok pikir kosong sebagai "tidak berpikir", bukan error.
2. **Anggaran pikir harus lebih kecil dari jendela token.** `thinkBudget: 192`
   dengan `max_tokens: 128` adalah kombinasi mustahil: grammar mengizinkan
   hingga 768 karakter pikir, sedangkan 128 token hanya ±512 karakter untuk
   pikir **dan** JSON. Perbaikan ada di `tool_call_engine.js` (BH-83).
3. **Prompt evaluation, bukan generasi, yang membatasi.** System prompt
   template Full ≈ 1.200 token; di 2 core itu 6 menit sebelum token pertama.
   Di perangkat, 1.200 token prompt adalah ~1–2 detik — jadi masalah ini khas
   mesin uji, bukan khas aplikasi.

**Kesimpulan praktis:** untuk model 4B, biarkan Force Distill **Off** sebagai
default; tawarkan **Light** hanya untuk prompt bertingkat, dan beri peringatan
di UI bahwa **Full** memakan 2× token dan bisa memotong jawaban bila
`max_tokens` kecil. Angka mentah: `docs/distill_bench_4b.json`,
`docs/distill_progress_4b.jsonl`.

### C.1 Koreksi setelah BH-87 (blok pikir ganda)

Re-run 3 prompt yang tadinya gagal di mode **Full**, setelah pemisah `<think>`
diperbaiki (mengumpulkan semua blok, bukan hanya yang pertama):

| Prompt | Sebelum | Sesudah | Percobaan |
|---|---|---|---|
| p06 animasi | gagal | lulus | 1 |
| p07 ekspor | gagal | lulus | 1 |
| p08 dua aksi | gagal | lulus | 1 |

Artinya **Full 5/8 → 8/8**; penyebab kegagalan bukan "model kurang pintar di
mode Full", melainkan blok pikir kedua yang bocor ke jawaban sehingga parser
tidak menemukan JSON. Angka lengkap: `docs/distill_bench_4b_after.json`.
Batas kejujuran: hanya 3 baris yang diuji ulang, bukan seluruh 24; sisa 21 baris
di `docs/distill_bench_4b.json` tetap dari sebelum perbaikan.

---

## D. Sesi v20 (18 Des 2026) — dspark tidak bisa diuji, pola diperbaiki

### D.1 `dspark_qwen3_4b_block7` bukan kandidat pola

`deepseek-ai/dspark_qwen3_4b_block7` (2,79 GB, 64 tensor, 1,39 B parameter)
adalah **drafter spekulatif** untuk target Qwen3-4B: 5 layer, `block_size 7`,
`fc` 12800→2560 yang memakan hidden state dari layer target 1/9/17/25/33, plus
`markov_head` dan `confidence_head`. Ia tidak menghasilkan bahasa sendiri, dan
llama.cpp tidak punya arsitektur `qwen3dspark`. Jadi ia **tidak** bisa dipakai
mengukur pola `<think>`. Detail: `docs/model_dissect_dspark.md`.

Konsekuensi untuk dokumen ini: pola di bagian A–C tetap berasal dari
Qwen3.5-4B-DeepSeek-Distill, dan itu satu-satunya dasar yang sah.

### D.2 Koreksi few-shot: tool hantu `avatar.pose` (INC-01)

Template `v1` mengajarkan `avatar.pose` — tool yang **tidak terdaftar** di
`mcp.js`. Model meniru contoh, guard menolak, lalu retry. Contoh diganti:

```json
{"calls":[{"name":"transform.set","args":{"rz":45}},
          {"name":"material.set","args":{"color":"merah"}}]}
```

Alasannya bukan selera: `transform.set` menerima `rz` derajat dan
`material.set` menerima nama warna, keduanya ada di registry, dan urutannya
(transform lalu material) mengajarkan pola "satu aksi per langkah". Uji
`tests/test_inconsistency.js` sekarang mencocokkan **setiap** nama tool di
few-shot dengan registry, jadi kelas bug ini tidak bisa kembali diam-diam.

### D.3 Rekomendasi untuk sesi berikut

1. Uji Force Distill pada model chat yang benar-benar bisa dimuat; jangan
   memakai drafter.
2. Bila ingin mengeksperimen DSpark, targetnya harus **pasangan**: drafter +
   Qwen3-4B target, dan itu butuh implementasi graf di llama.cpp (C++), bukan
   perubahan `llama.rs`.
