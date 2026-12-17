# HANDOFF.md — VTuber Forge 2.1.0 (build 210)

Dokumen serah-terima untuk sesi berikutnya. Isinya: apa yang **selesai**,
apa yang **belum**, keputusan arsitektur, bug nyata beserta cara mereproduksi,
risiko, dan cara memverifikasi dalam < 5 menit.

Terakhir diperbarui: sesi 17 Desember 2026 (rotasi kunci + APK rilis baru).

> **Baca dulu §0.** Sesi 17 Desember menutup insiden keystore, menghidupkan
> kembali APK rilis (BH-68 libc++), dan menambah UI Forced Vision + Force
> Distill DeepSeek. Semua angka di §1 yang menyebut sertifikat lama
> (`D7:C9…`) **sudah tidak berlaku**.

---

## 0. Sesi 17 Desember 2026 — yang berubah

| Hal | Status | Bukti |
|---|---|---|
| Purge keystore dari git history | **SELESAI** | `git filter-repo --invert-paths` + redaksi password; `git log --all --name-only` kosong untuk `*.jks/*.keystore/keystore.properties/user_keystore.md/*.b64` |
| Keystore baru (RSA 4096, 10.000 hari, alias `vtuberforge`) | **SELESAI** | `docs/security/release_cert.sha256` = `C0:B1:…:A3:2E`; rahasia di `user_keystore_NEW.md` (gitignored) |
| `libc++_shared.so` ikut APK (BH-68) | **SELESAI** | `unzip -l` → `lib/arm64-v8a/libc++_shared.so` + `lib/armeabi-v7a/…`; `llvm-readelf -d` NEEDED tertutup |
| APK rilis ditandatangani kunci baru | **SELESAI** | `apksigner verify --print-certs` cocok `C0:B1:…`; 2 APK per-ABI |
| Kelas JNI bertahan R8 (BH-67/70) | **SELESAI** | `node tests/test_r8_safety.js` 18/18 pada APK nyata |
| UI Forced Vision (3 titik masuk, badge, panel analisis) | **SELESAI** | `tests/test_vision_upload.js`, journey 3 viewport pada aset APK |
| UI Force Distill DeepSeek (Off/Light/Full, slider, modal pola, kumpulkan trace) | **SELESAI** | `tests/test_distill_ui.js`, `test_distill_engine.js`, `test_distill_quality.js` |
| MCP `vision.upload/setMode`, `distill.*` | **SELESAI** | `tests/test_mcp_surface.js` |
| Model uji 4B Qwen3.5-DeepSeek-Distill | **SELESAI (terbatas)** | dimuat & di-bench di mesin 2 vCPU / 4 GB: pp64 12,55 t/s, tg16 0,67 t/s — lihat §0.1 |
| Uji di HP/emulator | **BELUM** | tidak ada perangkat/KVM di mesin ini |

### 0.1 Batas jujur pengujian model 4B di mesin ini

Mesin uji hanya punya **2 vCPU dan 4 GB RAM** sementara bobot Q4_K_M = 2,61 GiB.
Akibatnya:

- Model **bisa dimuat** (2,2 detik, mmap) dan menghasilkan token, tetapi
  throughput jatuh ke **0,37–0,67 token/detik** karena swap.
- Matriks 11 skenario FASE 5 yang dijalankan penuh pada model 4B **tidak
  realistis** di sini (satu generasi 200 token ≈ 9 menit). Yang dijalankan:
  load, bench pp/tg, streaming pendek, plus seluruh suite unit Rust
  (`cargo test --features llm,jni-bridge`: 195+54+6 hijau) yang menguji jalur
  cancel/loop/repair/GBNF tanpa butuh bobot.
- **Angka performa ponsel tidak boleh disimpulkan dari sini.** Target nyata
  adalah perangkat ARM dengan ≥6 GB RAM.

---

## 1. Ringkasan status

| Area | Status | Bukti |
|---|---|---|
| Modul baru `native-engine/src/llm/llama` (high-level optimized LLM) | **SELESAI** | 7 berkas, 68 KB total, 16 test integrasi hijau dengan model nyata |
| Refactor `llama_backend.rs` jadi adaptor tipis | **SELESAI** | API lama utuh, 183 test lib hijau dengan `llm` |
| Matriks 6 model 0.1B IQ1_S (+2 model rusak) | **SELESAI** | `docs/model_matrix.json`, 5 ok / 2 ditolak bersih |
| Guardrails stress 10 probe/model | **SELESAI** | `docs/guardrails_stress_0.1b.json`, 0 crash, 100% pass di 12 probe sintetis |
| Benchmark tok/s + Flash Attention ON/OFF | **SELESAI** | `docs/flash_attn_bench.json` (FA +11…12% pada model non-hibrida; Falcon **wajib** FA ON) |
| Toolchain Android (JDK 17, SDK 35, NDK 27.2.12479018, Gradle 8.9) | **SELESAI** | dipasang di `$HOME/opt/jdk17`, `$HOME/android-sdk` |
| `.so` arm64 + armv7 (llama.cpp statis) | **SELESAI** | 5,4 MiB / 3,9 MiB; 5.044 / 5.030 simbol llama_/ggml_ |
| APK ter-sign (keystore SHA-256 sesuai) | **SELESAI** | 2 APK, v2+v3, sertifikat baru `C0:B1…:A3:2E` |
| Audit packaging/UI delta | **SELESAI** (statis + Playwright) | 36/36 suite JS, 19/19 smoke |
| Uji di perangkat Android / emulator | **BELUM** | mesin tanpa KVM & tanpa ADB device — lihat §6 |
| `git push` / `gh release` | **TIDAK DILAKUKAN** (dilarang) | `git_push_instructions.md` |

Angka kunci: **36/36 berkas uji JS**, **16/16 integrasi Rust**, **183 test lib**
(dengan `llm`), **0 clippy warning** (`--all-targets`, `-D warnings`),
**19/19 Playwright** (0 pageerror, 0 console.error).

---

## 2. Peta modul `llm/llama`

`native-engine/src/llm/llama.rs` tetap ada sebagai module root sekaligus peta
berkas (semua jauh di bawah batas 20 MB per berkas):

| Berkas | Ukuran | Tanggung jawab |
|---|---|---|
| `llm/llama.rs` | 8.498 B | `Engine` (registry `HashMap<u64, Arc<Mutex<Session>>>`), `load`, `switch_model` (muat baru → baru buang lama), `unload_all`, `status_json` |
| `llm/llama/context.rs` | 24.374 B | FFI ke shim C, `RuntimeConfig` (n_ctx/n_batch/n_ubatch/threads/FA/KV Q8_0), deteksi multipart GGUF, tokenisasi 2 langkah, chat template dari metadata |
| `llm/llama/session.rs` | 11.845 B | siklus hidup sesi, `generate`/`generate_stream` dengan trampolin C + `catch_unwind`, cancel token, KV reuse |
| `llm/llama/streaming.rs` | 13.608 B | `CancelToken`, `GenOptions` (stop sequence, `reuse_kv`), `ThinkSplitter` (tahan `</think` terbelah antar potongan) |
| `llm/llama/grammar.rs` | 8.913 B | GBNF: sanitasi, `json_object_grammar` (salinan `grammars/json.gbnf` resmi), `tool_call_grammar`, validator multi-baris |
| `llm/llama/sampling.rs` | 6.425 B | `SamplerConfig` (validate/clamp, `tiny_model_profile`), urutan chain |
| `llm/llama/metrics.rs` | 5.317 B | `Metrics` (prompt/gen tok/s, TTFT), `ThroughputMeter` (rata-rata 8 sampel) |

`llm/llama_backend.rs` (8 KB) kini hanya adaptor: tidak ada logika baru, hanya
menerjemahkan API lama (`load/generate/generate_stream/generate_stream_tagged/
apply_chat_template/switch/info_json`) ke `llm::llama`.

Lapisan C++ `llm_shim/vtf_llm_shim.cpp` memegang semua panggilan llama.cpp:
sampler chain, penjaga bentuk JSON, KV reuse, statistik, dan konversi error
menjadi string (tidak ada `abort()` yang bisa menjatuhkan aplikasi).

---

## 3. Keputusan arsitektur (dan alasannya)

1. **Satu crate, banyak berkas.** Batas 20 MB per berkas Rust dipenuhi dengan
   memecah `llama/`; `llama.rs` tetap jadi pintu masuk agar `use
   llm::llama::Engine` tidak berubah.
2. **`catch_unwind` di setiap potongan FFI, bukan di seluruh generate.** Kalau
   panic terjadi di tengah streaming, UI tetap menerima potongan yang sudah
   dihasilkan, dan sesi ditandai error alih-alih mati.
3. **Penjaga bentuk JSON kustom, bukan hanya `llama_sampler_init_grammar`.**
   Di llama.cpp master, sampler GBNF memanggil `GGML_ASSERT(!stacks.empty())`
   saat model mengirim EOG kosong di tengah objek — `GGML_ASSERT` = `abort()`,
   tidak bisa ditangkap `catch_unwind`, aplikasi Android langsung mati. GBNF
   asli tetap tersedia lewat `VTF_NATIVE_GRAMMAR=1` untuk eksperimen.
4. **Model hibrida (Falcon-H1) butuh perlakuan khusus.** State-nya tidak bisa
   dipangkas parsial: `llama_memory_seq_rm(0, common, -1)` membuat decode
   berikutnya gagal ("inconsistent sequence positions"). Solusi: kalau
   `seq_rm` mengembalikan false **atau** model recurrent/hibrida, buang seluruh
   state (`llama_memory_clear` + `seq_rm(0,0,-1)`). Konsekuensi: KV reuse = 0
   untuk Falcon (jujur dilaporkan di matriks), bukan bug.
5. **Flash Attention default ON.** Diukur +11…12% gen tok/s pada SmolLM/Aclevo;
   untuk Falcon FA justru **wajib** (FA OFF berhenti setelah 1 token).
6. **`libc++_shared.so` ikut APK.** `cargo:rustc-link-lib=dylib=c++` membuat
   DT_NEEDED; tanpa `.so` itu di APK, `dlopen` gagal di perangkat meski APK
   ter-sign benar.
7. **`android_main` (NativeActivity demo) dihapus.** Kode itu tidak pernah bisa
   dikompilasi untuk Android (30 error tipe tak terdefinisi) dan tidak dipakai:
   APK memakai Activity Kotlin + JNI.

---

## 4. Bug nyata yang ditemukan sesi ini (detail di `BUG_HUNT_LOG.md`)

Semua di bawah ini **gagal sebelum diperbaiki** dan punya pengunci (test/skrip):

- **BH-33** — `android_main` di `gles3_mali_backend.rs` mustahil dikompilasi
  untuk target Android → blokir seluruh build `.so`. *Reproduksi:* `cargo ndk -t
  arm64-v8a build` → 30 error `cannot find type Application/GraphicsBackend/...`.
- **BH-34** — `check_arm_compat.sh` menuntut hard-float untuk armeabi-v7a.
  Android memakai **softfp** (`0x5000200`), sebagaimana `libc++_shared.so` NDK
  sendiri → rilis sah ditolak. *Reproduksi:* jalankan skrip pada `.so` NDK.
- **BH-35** — skrip yang sama memakai `nm` host sehingga hanya melihat 700 dari
  5.044 simbol → menyimpulkan "stub". *Perbaikan:* `llvm-nm` + hitung simbol
  termangled.
- **BH-36** — KV cache tidak dibersihkan ketika prefix bersama = 0, sehingga
  prompt kedua yang berbeda gagal decode (`inconsistent sequence positions`).
  *Gejala:* probe ke-1..10 matriks error semua; hanya prompt pertama jalan.
- **BH-37** — `llama_memory_clear` tidak cukup untuk model hibrida; perlu
  `seq_rm(0,0,-1)` penuh (Falcon-H1).
- **BH-38** — penjaga JSON menerima karakter mustahil (`.!<`) di luar string →
  keluaran tidak bisa diperbaiki. *Perbaikan:* hanya pemisah/angka/huruf
  `true|false|null` yang lolos.
- **BH-39** — `libc++_shared.so` tidak ikut APK → `dlopen` gagal di perangkat.
- **BH-40** — APK hanya v2; v3 diaktifkan (rotasi kunci, Android 9+).
- **BH-41** — `.so` tanpa `-z max-page-size=16384` → gagal di perangkat 16 KB
  page. *Perbaikan:* flag linker untuk kedua ABI.
- **BH-42** — `test_flash_attn_ui.js` membaca `vtf_llm_shim.c` yang sudah
  menjadi `.cpp` → suite merah.
- **BH-43** — `.kotlin/` hasil Gradle membuat `test_packaging_contract.js`
  gagal; folder dibersihkan dan sudah masuk `.gitignore`.
- **BH-44** — matriks memakai seed acak → laporan rilis berubah tiap jalan.
- **BH-45** — uji kurung menghitung `{`/`}` **di dalam string** → false failure.
- **BH-46** — 4 lint clippy baru (clamp, `Default::default()` lalu assign,
  reference berlebih) memblokir `-D warnings`.

---

## 5. Yang masih gagal / terbatas (jujur)

1. **Tidak ada uji runtime di perangkat.** Tanpa emulator (tidak ada KVM, RAM
   3 GB) dan tanpa perangkat ADB, semua verifikasi APK bersifat statis. Risiko
   terbesar yang belum tertutup: perilaku `dlopen` + GLES di Mali sungguhan,
   dan page size 16 KB pada perangkat Android 15.
2. **Validitas semantik tool call pada model 0.1B.** Grammar menjamin awalan
   `{"name":` dipaksa dan kurung tidak pernah negatif; JSON utuh hanya tercapai
   pada 3 dari 5 model (`docs/model_matrix.json → tool_repairable`). Sisanya
   perlu repair+retry di lapisan JS (sudah ada) atau model lebih besar.
   Ini batas model, bukan batas backend.
3. **`llama-bench` tidak dibangun.** Target `common` terlalu berat di mesin 2
   core; benchmark FA dilakukan lewat `examples/fa_bench.rs` yang memakai API
   publik yang sama dengan APK — justru lebih relevan, tapi angka absolutnya
   CPU x86_64, bukan Mali.
4. **`--features debug-stub`** masih bisa membangun stub; `compile_error!`
   hanya menjaga kombinasi `jni-bridge` tanpa `llm` tanpa `debug-stub`.
5. **Model 100M/135M hanya untuk uji pipeline.** Kualitas jawaban rendah; jangan
   dipakai sebagai default pengguna.

---

## 6. Cara verifikasi cepat (< 5 menit)

```bash
# 1) Suite JS (36 berkas) + engine
node tests/run_all.js && node tests/test_all_engines.js

# 2) Rust
cd native-engine
cargo test --lib                                    # 167
cargo test --features llm,jni-bridge --lib          # 183
VTF_MODEL_DIR=$HOME/models \
  cargo test --features llm,jni-bridge --test test_llama_engine -- --test-threads=1   # 16
cargo clippy --all-targets --features llm,jni-bridge -- -D warnings

# 3) UI (tanpa perangkat)
PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright node tests/test_smoke_browser.js

# 4) APK yang sudah ada
$ANDROID_SDK/build-tools/35.0.0/apksigner verify --print-certs \
  app/build/outputs/apk/release/app-arm64-v8a-release.apk
unzip -l app/build/outputs/apk/release/app-arm64-v8a-release.apk | grep lib/
```

Matriks model butuh binary harness (bukan bagian repo — sengaja, agar tidak ada
`.so`/binari di source ZIP):

```bash
cd native-engine
VTF_LLAMA_CPP_DIR=$HOME/llama.cpp VTF_LLAMA_BUILD_DIR=$HOME/llama.cpp/build \
  cargo run --release --features llm --example llm_matrix -- $HOME/models
```

---

## 7. Langkah berikutnya (urutan yang disarankan)

1. **Pasang APK arm64 di perangkat nyata**, impor satu model IQ1_S, lalu:
   - cek badge backend = `llama.cpp` (bukan `BACKEND STUB`),
   - cek `nativeVersion` != `stub`,
   - jalankan prompt panjang dan tekan Stop (uji cancel token di perangkat),
   - `adb logcat | grep -i vtf` untuk memastikan tidak ada `UnsatisfiedLinkError`.
2. **Ukur FPS/GLES di Mali** — angka performa di dokumen ini masih dari CPU host.
3. **Naikkan kualitas tool call** untuk model 0.1B: pertimbangkan DFA JSON penuh
   di penjaga (bukan hanya kurung+string), atau auto-close saat `max_tokens`
   tercapai, lalu ukur `tool_repairable` lagi.
4. **Uji 16 KB page** di emulator Android 15 bila tersedia (`adb shell getconf
   PAGE_SIZE`).
5. Kalau ingin mengecilkan APK: pertimbangkan `-lc++` statis agar
   `libc++_shared.so` (±1,3–1,8 MB) tidak perlu ikut.

---

## 8. Batas lingkungan sesi ini

- 2 vCPU, RAM 3 GB, disk `/home/user` 10 TB (lega), `/` overlay 9,8 GB.
- Tidak ada perangkat/emulator Android, tidak ada KVM.
- llama.cpp di-clone ke `$HOME/llama.cpp` (bukan `/tmp`: `/tmp` ada di overlay
  kecil).
- Build memakai `-j2` agar tidak OOM.
- Kredensial GitHub **tidak** dipakai; tidak ada `git push` / `gh release`.
- `release.keystore` dan `keystore.properties` dihapus dari sandbox setelah
  build (pengguna sudah memegang salinannya di `user_keystore.md`).

---

## 8. Delta sesi 2.2 (lanjutan 2.1.0)

Ringkas: yang berubah setelah rilis 2.1.0 — semua terverifikasi test yang ikut repo.

### 8.1 UI: dari "API ada" ke "ada di layar"

- `js/ui/menu_features.js` — `VtfMenu.mount(host)` merender 5 blok/18 aksi ke
  `#menuFeatureHost` (panel kiri), lengkap dengan delegasi klik, opsi dinamis,
  autosave, dan baris status `say()`. Baris "Rekam layar" **disabled** dengan
  label "Segera hadir" (belum ada API perekam di WebView).
- `js/ui/inspector_extras.js` — `VtfInspector.mount(host)` + `refresh()`
  merender 15 section ke `#inspectExtraHost` (panel kanan). `mount()` tidak lagi
  memasang `dataset.bound` sebelum `bind()` (bug BH-50).
- `js/ui/panels_template.js` — dua host di atas + pemanggilan mount setelah
  `bindModeButtons`; `js/ui/boot.js` me-refresh inspector saat panel dibuka dan
  tiap 1,2 s (pemilihan objek terjadi di engine, bukan event DOM).
- Toolbar atas: `data-tip` + `<span class="tb-lb">` (Undo/Redo/Baru/GPU/Native/
  Log) dan `js/ui/tooltip.js` (long-press 420 ms). `title` bawaan tidak dipakai
  lagi karena tidak pernah muncul di WebView sentuh.

### 8.2 Desain

`DESIGN_RULES.md` (kontrak) + `css/studio.css` (lapisan eksekusi) + font lokal
di `assets/fonts/`. `studio.css` dimuat **setelah** `style.css` dan `ai.css`;
§16 berisi penjaga `!important` yang mematikan gradient/glow/pill warisan, §17
memperbaiki `<details>` (isi tidak menutup karena `display` kustom), §15 aturan
responsif (side sheet ≥720 px, brand disembunyikan ≤419 px).

### 8.3 Thinking UI & bahasa

- Chip `Think` di header chat: siklus Off → Auto → Always →
  `VtfAiModels.setGuard('thinking', …)` → `thinking_engine.js`.
- Blok "Proses berpikir": `<details class="vtf-think">` default tertutup,
  ringkasan memuat mode + perkiraan token, `VtfChat.renderThink()` diekspos.
- Bahasa: `guardPrefs.lang` ('id'/'en'), disuntik ke system prompt lewat
  `local_ai.answerLanguage()/languageRule()`, disimpan di
  `localStorage['vtf.llm.guard.v1']`, dipulihkan saat boot.

### 8.4 Ketahanan model cacat (`llm/llama/hardening.rs`)

| Bagian | Fungsi |
|---|---|
| `FailureKind` | klasifikasi (load/decode/empty/loop/grammar_deadend/json_invalid/budget/cancel) + level eskalasi 0–3 |
| `LoopDetector` | exact n-gram, kepadatan shingel 6 karakter, dan rasio awalan kata (loop morfologis) |
| `repair_json` | menutup string/kurung, membuang `\u` menggantung, melepas pagar ```json |
| `ModelLedger` | attempts/ok/failed/retries/loops/repaired/escalations/failure_rate per model, diekspor di `Engine::status_json()` |

Perubahan perilaku di `session.rs`: `reset_kv()` saat `reuse_kv = false`,
fallback grammar→sampling sekali (level 1), repair JSON otomatis, penanda batal
selalu dibersihkan (BH-64), dan `FinishReason::Filter` saat loop dipotong.

### 8.5 Shim (`vtf_llm_shim.cpp`)

im (`vtf_llm_shim.cpp`)

Grammar dari pemanggil kini **dipakai apa adanya** (`llama_sampler_init_grammar`).
Sebelumnya shim menggantinya dengan penjaga JSON `{"name":` kecuali env
`VTF_NATIVE_GRAMMAR` diset — itu sebabnya audit GBNF melaporkan "tidak
dipatuhi". Penjaga JSON sekarang hanya cadangan bila inisialisasi gagal;
`VTF_JSON_GUARD=1` memaksa perilaku lama.

### 8.6 Cara memverifikasi (< 5 menit)

```bash
node tests/run_all.js                                  # 42 berkas
node tests/test_user_journey.js                        # 3 viewport + screenshot
VTF_RUN_BAD_MATRIX=1 node tests/test_bad_models_matrix.js   # butuh /tmp/models
(cd native-engine && cargo test --lib && cargo clippy --all-targets -- -D warnings)
bash tools/check_arm_compat.sh
./gradlew assembleRelease && apksigner verify --print-certs app/build/outputs/apk/release/app-arm64-v8a-release.apk
```
