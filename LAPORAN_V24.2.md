# LAPORAN AKHIR — VTuber Forge v24.2 (sesi 19 Desember 2026)

Ringkasan jujur: **7 dari 8 fase dikerjakan sampai kode + uji**, satu fase
(FASE 5, uji di redroid) **tidak mungkin** di mesin ini, dan **APK ter-sign
tidak ada** karena SDK/NDK **dan** keystore tidak tersedia. Semua klaim di
bawah punya bukti yang bisa dijalankan ulang, kecuali yang ditandai ⛔.

---

## FASE 0 — 3 grup tools + orientasi

| Kebutuhan brief | Kenyataan di mesin sesi | Bukti |
|---|---|---|
| JDK 17 | ⛔ hanya JDK 11.0.33.1 (tanpa `javac`) | `java -version` |
| Android SDK 35 + build-tools + platform-tools | ⛔ tidak ada (`sdkmanager`, `adb`, `apksigner` absen) | `which` kosong |
| NDK 27.2.12479018 | ⛔ tidak ada | `ANDROID_NDK_HOME` kosong |
| Rust + target Android + cargo-ndk | ⚠ Rust 1.100.1 ada (dipasang sesi ini); target Android & cargo-ndk tidak | `rustc --version` |
| Node 20 + Playwright/Chromium | ✅ Node 22.23.4, Playwright 1.66.1, Chromium jalan | 64 uji browser lulus |
| llama.cpp host tools | ✅ dibangun dari source `a537382` (`llama-completion`, `llama-bench`, `llama-quantize`) | `build2/bin` |
| LLVM NDK (`llvm-nm` dll.) | ⛔ tidak ada | — |
| KVM / redroid | ⛔ `/dev/kvm` tidak ada, `docker` tidak ada | `ls /dev/kvm`, `docker -v` |
| Python gguf | ✅ `gguf` + `numpy 1.26.4` | `import gguf` |

**Fallback yang dipakai** (sesuai izin brief): Playwright 3 viewport, inspeksi
statis XML/PNG, dan llama.cpp host untuk menguji model nyata. **Tidak ada klaim
"diuji di perangkat".**

Orientasi: `HANDOFF.md`, `BUG_HUNT_LOG.md`, `INCONSISTENCY_LOG.md`,
`FILE_SIZE_POLICY.md`, `R8_RELEASE_POLICY.md`, `DESIGN_RULES.md` dibaca.
`docs/security/release_cert.sha256` dibuat (hanya sidik jari, tanpa sandi).
`fixtures/vision/dummy` tidak ada lagi di repo (sudah bersih sebelumnya).

Baseline awal vs akhir:

| Gerbang | Awal sesi | Akhir sesi |
|---|---|---|
| `node tests/run_all.js` | 55/59 | **64/66** (2 merah karena lingkungan, lihat FASE 7) |
| `cargo test --lib` | 186 lulus | **220 lulus** |
| `cargo clippy -D warnings` | clippy belum terpasang | **bersih** (dua konfigurasi fitur) |

---

## FASE 1 — bug lama + keystore

### 1A/1B — FC setelah model dimuat (chat, NLU, LLM, i3d)

Tiga akar yang diperbaiki:

1. **Tidak ada penangkap global.** Ditambahkan `js/ui/crash_log.js`:
   ring buffer 40 entri, `guard()/wrap()`, panel **Ctrl/⌘+Shift+E**,
   `window.__vtfCrashLog`, plus pencatatan kegagalan JNI.
2. **`VtfLocalAi.chat()` melempar ke handler tombol.** Sekarang `chat()` adalah
   pintu anti-lempar: kegagalan jadi pesan `⚠ …` + entri diagnostik.
3. **Dua model residen (OOM).** `doLoad()` memeriksa `busy`, melepas model lama
   sebelum memuat, dan memakai `try/catch/finally`; `request()` punya timeout
   per operasi (load 300 dtk, optimize 600 dtk, generate 180 dtk).

Bukti: `tests/test_crash_log.js` (13), `tests/test_nlu_no_fc.js` (JNI dilempar
→ NLU tetap menjawab "Avatar dasar dibuat."), `tests/test_user_hunter_fc.js`
(bridge melempar, OOM, unload di tengah chat, 10× Bangun 3D, batch atomik).

### 1C — Model Optimizer: hasil tidak bisa dimuat

`optimizer.rs` kini punya `OutputCheck`/`validate_output()`: magic GGUF, versi 3,
tensor tidak kosong, offset selaras, rentang tensor di dalam data,
`{arch}.block_count` = layer maksimum+1, dan **menolak** sisa metadata
`split.*`. Bila validasi gagal, berkas **dihapus** dan `execute()` → `Err`.
Target kuantisasi ditambah (Q2_K, Q3_K_S/M, Q4_0, Q4_K_S/M, Q5_K_S/M, Q6_K,
Q8_0, IQ1_S, IQ2_XXS, IQ3_XS, IQ4_XS, F16, F32); yang belum didukung perangkat
ditandai jelas "butuh `llama-quantize` di desktop", bukan pura-pura bisa.
Op JNI baru: `optimize_validate`, `quant_targets`.

Bukti: 11 uji Rust optimizer; `tests/test_model_optimizer_load.js` membuktikan
`optimize_validate` selalu dipanggil dan pesan "TIDAK valid" muncul untuk
varian rusak.

### 1D — Image-to-3D

Pipeline tetap berjalan dengan 3 gambar uji; kasus fitur `null`, host melempar,
NaN, gambar rusak, dan 10× tekan beruntun tidak membuat objek hantu.
Bukti: `tests/test_image_to_3d.js` (14), `test_user_hunter_fc.js`.

### 1E — `tests/test_keystore.js`

Diperiksa: **sudah bersih**. `git grep` tiga pola sandi lama → **nol hasil**;
uji memakai `process.env.VTF_STOREPASS` / `VTF_KEYSTORE` dan hanya mencatat
sidik jari. Tidak ada perubahan kode (BH-103).

### 1F — Keystore baru

- Sidik jari baru dicatat di `docs/security/release_cert.sha256`
  (`EC:1B:48:3E:…:0D:B4`), `R8_RELEASE_POLICY.md` §7 diperbarui: ketiga kunci
  lama (termasuk `F1:32:…`) ditandai **dicabut**.
- **Berkas `vtuber-forge-release.jks` / `user_keystore_NEW.md` tidak ada di
  mesin ini** → APK tidak bisa ditandatangani. Tidak ada keystore baru yang
  dibuat (itu akan menghasilkan sertifikat berbeda dan merusak rantai rilis).
- Prosedur purge riwayat ada di `git_push_instructions.md` (untuk Anda yang
  punya terminal); agent tidak melakukan push.

---

## FASE 2 — 7 berkas inti `native-engine/src/llm/llama/`

Detail lengkap: `docs/upgrade_llama_core_v24.md`. Ringkas:

| Berkas | Yang ditambahkan |
|---|---|
| `context.rs` | `template_for()`, `validate_kv()`, saran `n_ctx` (pembungkus ke `prompt.rs`) |
| `grammar.rs` | `GrammarCache` (FNV-1a, berbatas), `tool_call_grammar_cached()`, `extract_json()` sadar-string, `looks_repairable()` |
| `hardening.rs` | `ErrorFamily`, `EscalationLadder` (Action: Accept/Repair/Retry/Fallback/Stop), `confidence()`, stop bawaan + `merge_stops()` idempoten, `clamp_think_budget()` |
| `metrics.rs` | `mem_stats()` (`/proc/self/statm`, `VmHWM`), `kv_cache_bytes()`, `Profile`+JSON, `percent_delta()`, `is_meaningful_gain()` (2%) |
| `sampling.rs` | `Effort` 5 tingkat + `for_effort`/`apply_effort`/`max_think_tokens`; uji paritas tabel JS lewat `include_str!` |
| `session.rs` | `generate_stream_batched` (60 ms), `think_budget()`, `should_reset_kv()`, `turns_tokens` |
| `streaming.rs` | `ThinkBudget` (min adaptif), `StreamBatch` (throttle + coalesce), stop bawaan di `validate()`, `effort` di `GenOptions` |

Modul baru `llama/prompt.rs` (murni, 4 uji) supaya logika template/KV bisa
diuji tanpa menautkan llama.cpp.

**Benchmark (model nyata, `llama-bench`, 2 vCPU x86 — bukan ponsel):**

| Konfigurasi | pp512 (tok/s) | tg64 (tok/s) | KV /1k |
|---|---|---|---|
| Baseline (FA off, KV F16) | 67,88 ± 0,45 | 16,99 ± 0,23 | 28,0 MB |
| Flash attention ON | 67,74 ± 0,49 | 17,07 ± 0,22 | 28,0 MB |
| FA ON + KV Q8_0 | 59,19 ± 11,28 | 17,02 ± 0,20 | **14,8 MB** |

Load 751 ms. Temuan: KV Q8 memotong cache ~47% dengan tg sama; pp turun ~13%
(simpangan besar) — pada CPU 2 inti biaya dekuantisasi terasa di prompt panjang.
FA tidak mengubah throughput di 512 token; manfaatnya di konteks panjang dan
ia **syarat sah** KV V terkuantisasi (`validate_kv`).

`stub_backend.rs` tetap di balik `debug-stub`; tidak ada build rilis yang
menyertakannya (tidak ada build rilis di sesi ini — lihat FASE 7).

---

## FASE 3 — model Qwen <2B distill DeepSeek

| Item | Nilai |
|---|---|
| Repo | `bartowski/DeepSeek-R1-Distill-Qwen-1.5B-GGUF` |
| Revisi | `9cc28b17e86fa2415fcb070f8ee5ec27c965aa61` |
| Berkas | `…-Q4_K_M.gguf`, 1,041 GB (1.117.320.800 byte) |
| SHA-256 | `1741e5b2d062b07acf048bf0d2c514dadf2a48f94e2b4aa0cfe069af3838ee2f` |
| Arsitektur | `qwen2`, 28 layer, n_embd 1536, 12 head / 2 KV head, head_dim 128 |
| Parameter | 1,78 B (termasuk embedding 151.936 × 1536) → < 2B |
| Tensor | 339 (169 Q4_K, 29 Q6_K, 141 F32) |
| Template | ada (Qwen/ChatML, `<|im_end|>`) |
| eos/bos | 151643 / 151646 · tanpa eot terpisah |
| KV cache | 28,0 MB/1k (F16) → 14,8 MB/1k (Q8_0) |

Pembedahan: `docs/model_dissect_deepseek_r1_qwen_1_5b.{json,md}` (dibuat oleh
`tools/dissect_gguf.py`, read-only). Rencana mixed quant: naikkan layer
0,1,26,27 ke Q6_K (+52 MB).

Uji nyata dengan `llama-completion`: model dimuat, menghasilkan blok `<think>`
(membuktikan `ThinkSplitter` perlu multi-blok), dan dengan `--grammar-file`
keluaran menjadi JSON valid dalam 44 token (vs 200–450 token tanpa grammar).

---

## FASE 4 — Pengaturan Upaya

- `js/ai/effort_engine.js`: 5 tingkat (`low…ultra`), preset lengkap
  (think/minThink/temp/topP/topK/minP/repeat/maxTokens/retry/guard/distill/
  reasoning/selfVerify/gbnf/loop/nctxCap), `nluFallback` **selalu** true,
  override terbatas + clamp, persist `localStorage['vtf.effort.v1']`,
  API MCP (`effort.setLevel`, `effort.status`, `effort.setOverride`).
- UI: section pertama di panel AI Settings, 5 tombol segmen, readout
  "Effort: Tinggi · temp 0,35 · retry 2 · guardrails strict · distill light",
  badge `⚡` di header chat (klik → panel).
- Sisi Rust: `Effort` di `sampling.rs` + `GenOptions.effort` +
  `Session::think_budget()`; uji `effort_matches_js_table` membaca tabel JS
  sehingga UI dan mesin tidak bisa menyimpang.

Bukti: `tests/test_effort_engine.js` (15), `tests/test_effort_ui.js`
(3 viewport + MCP), `docs/effort_bench.json`.

Hasil bench (1 sampel/tingkat, jujur soal keterbatasan):

| Level | temp | JSON valid (preset) | JSON valid (tanpa GBNF) | think chars |
|---|---|---|---|---|
| Rendah | 0,7 | ❌ | ❌ | 0 |
| Menengah | 0,5 | ❌ | ✅ | 833 |
| Tinggi | 0,35 | ✅ | ✅ | 828 |
| Sangat Tinggi | 0,2 | ✅ (GBNF) | ✅ | 0 |
| Ultra | 0,1 | ✅ (GBNF) | ❌ | 0 |

Temuan penting: pada 1.5B distill, blok pikir menghabiskan seluruh anggaran
token sebelum JSON ditulis; GBNF memotong jalan itu. **Bentuk valid ≠ tool
benar**: satu jalankan memilih `set_expression` untuk perintah `add_box` —
itulah alasan `confidence()` dan validasi skema tetap diperlukan.

---

## FASE 5 — uji thinking/i3d/optimizer di redroid

⛔ **Tidak dijalankan.** Tidak ada `/dev/kvm`, tidak ada docker, tidak ada
`adb`, tidak ada APK. Yang bisa dan sudah dilakukan: uji Playwright
(3 viewport) untuk panel `<think>`, badge Effort, i3d, dan optimizer dengan
bridge palsu; uji model nyata lewat `llama-completion` di host.

---

## FASE 6 — Bug / Inconsistency / User Hunter

- `BUG_HUNT_LOG.md`: BH-96 … BH-103 (FC, NLU, stop ganda, header 320 px,
  optimizer, sertifikat hilang, ikon adaptif, keystore test).
- `INCONSISTENCY_LOG.md`: INC-11 … INC-14.
- `USER_HUNTER_LOG.md`: 30+ skenario, termasuk yang **tidak** bisa diuji.
- Uji pengunci baru: `test_user_hunter_abuse.js` (spam kirim 6×, buka-tutup 8×,
  Bangun 3D tanpa gambar, tombol nonaktif, 10.000 karakter, Command Palette saat
  model error) dan `test_nlu_no_fc.js`.
- `tests/test_inconsistency.js` kini **10/10** (sebelumnya 7/10).

---

## FASE 7 — gate, APK, packaging

### Gate

| Gerbang | Hasil |
|---|---|
| `cargo test --lib` | ✅ 220 lulus, 0 gagal |
| `cargo clippy --all-targets -- -D warnings` | ✅ bersih |
| `cargo clippy --features llm,jni-bridge -- -D warnings` | ✅ bersih |
| `node --check` (berkas JS baru) | ✅ |
| `node tests/run_all.js` | ⚠️ **64/66** |
| `test_r8_safety.js` | ⛔ merah: tidak ada APK |
| `test_libcxx_audit.js` | ⛔ merah: tidak ada `jniLibs` (NDK absen) |
| `test_file_size.js` (baru) | ✅ 6/6 |
| `test_inconsistency.js` | ✅ 10/10 |
| `test_effort_engine.js` / `test_effort_ui.js` | ✅ 15 / 3 viewport |
| `test_nlu_no_fc.js`, `test_user_hunter_*.js` | ✅ |
| `test_model_optimizer_load.js` | ✅ |
| `test_thinking_visible_release.js`, `test_image_to_3d.js`, `test_user_journey.js` | ✅ |

### APK

⛔ **Tidak ada APK.** Tiga sebab, semuanya faktual:
1. JDK 17 + Android SDK + build-tools tidak ada (Gradle tidak bisa jalan).
2. NDK 27 tidak ada (`jniLibs` tidak bisa dibangun).
3. `vtuber-forge-release.jks` tidak ada di mesin → sertifikat
   `EC:1B:48:3E:…:0D:B4` tidak bisa dihasilkan.

Tidak ada klaim "APK ter-sign". `RELEASE_BUILD_NOTES.md` memuat langkah build
dan kriteria lulus untuk mesin yang punya toolchain.

### Packaging

| Berkas | Ukuran | Isi |
|---|---|---|
| `VTuberForge-2.1.0-changed-files.zip` | **394 KB** | 66 berkas (33 M · 33 A), struktur path utuh |
| `VTuberForge-2.1.0-checkpoint-fase7.zip` | **2,0 MB** | 327 berkas source+docs (tanpa .so/.apk/.gguf/.jks/biner) |
| `VTuberForge-2.1.0-release-files.zip` | 19,8 KB | catatan rilis, PRIVACY, status build, sidik jari, **PENTING-TIDAK-ADA-APK.txt** |

Verifikasi ZIP delta: 0 entri ber-ekstensi terlarang, 0 berkas > 24 MB, semua
SHA-256 cocok dengan `CHANGED_FILES.md` (kecuali berkas itu sendiri, ditandai
`(self)`). `DELETED_FILES.md` memuat 2 berkas ikon lama yang harus dihapus.

Catatan checkpoints: sesi berjalan dalam satu proses tanpa crash, sehingga
tidak ada checkpoint per fase yang terpisah; yang tersedia adalah snapshot
lengkap di akhir (`-checkpoint-fase7`). Ini disebut apa adanya, bukan
dibuat-buat menjadi 8 ZIP yang isinya sama.

### Bersih-bersih

`/tmp/models` (1,1 GB) dan `/tmp/thinking_corpus` dihapus setelah benchmark;
tidak ada `release.keystore`, `keystore.properties`, atau `*.jks` di sandbox.

---

## Konfirmasi terhadap brief

| Janji brief | Status |
|---|---|
| FC chat/NLU/LLM/i3d diperbaiki | ✅ diperbaiki + 3 berkas uji pengunci |
| Optimizer: hasil bisa dimuat | ✅ divalidasi sebelum "sukses"; tidak valid → dihapus + Err |
| 7 berkas inti maksimal | ✅ dinaikkan, 220 uji Rust hijau |
| Qwen <2B distill diuji | ✅ diunduh, dibedah, diuji (load/think/grammar/bench) |
| Effort Settings engine + UI | ✅ 5 tingkat, badge, MCP, paritas JS↔Rust |
| Thinking di popup + i3d diuji **di redroid** | ⛔ tidak mungkin (tanpa KVM/docker/adb) |
| Keystore baru dipakai | ⛔ berkasnya tidak ada; sidik jari dicatat |
| APK ter-sign | ⛔ tidak ada (SDK/NDK/keystore absen) |

Yang bisa Anda lakukan berikutnya: unggah delta lewat GitHub web
(`git_push_instructions.md`), lalu build APK di mesin/CI yang punya JDK 17,
SDK 35, NDK 27, dan keystore — langkahnya ada di `RELEASE_BUILD_NOTES.md`.
