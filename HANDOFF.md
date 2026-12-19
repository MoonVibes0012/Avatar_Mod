# HANDOFF.md — VTuber Forge 2.1.0 (build 210)

Dokumen serah-terima untuk sesi berikutnya. Isinya: apa yang **selesai**,
apa yang **belum**, keputusan arsitektur, bug nyata beserta cara mereproduksi,
risiko, dan cara memverifikasi dalam < 5 menit.

Terakhir diperbarui: sesi 19 Desember 2026 (v25.2 — lihat §0-F: toolchain Android lengkap, `.so` dua ABI, **APK rilis ter-sign** `EC:1B:48:3E:…:B5:0D:B4`, `llama.rs` + 7 berkas `llama/*` + Force features dikembangkan).

> **Baca dulu §0.** Sesi 17 Desember menutup insiden keystore, menghidupkan
> kembali APK rilis (BH-68 libc++), dan menambah UI Forced Vision + Force
> Distill DeepSeek. Semua angka di §1 yang menyebut sertifikat lama
> (`D7:C9…`) **sudah tidak berlaku**.

---

## 0-F. Sesi 19 Desember 2026 (v25.2) — toolchain Android, 8 berkas inti, Force features

Mesin: Linux 2 vCPU / 3,9 GB RAM / 9,7 GB disk, `sudo` tersedia. Berbeda dari
§0-E, sesi ini **memasang toolchain Android lengkap** sehingga `.so` dan APK
bisa dibangun di mesin ini.

| Hal | Status | Bukti |
|---|---|---|
| JDK 17 | TERPASANG | `openjdk 17.0.x`, `JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64` |
| Android SDK + platform-35 + build-tools 35 | TERPASANG | `$HOME/Android/Sdk` (2,4 GB) |
| NDK 27.2.12479018 | TERPASANG | `ANDROID_NDK_HOME=$HOME/Android/Sdk/ndk/27.2.12479018` |
| Rust 1.100.1 + 2 target Android + clippy + cargo-ndk 4.1.2 | TERPASANG | `cargo ndk --version` 4.1.2 |
| llama.cpp `4a32c88` (host + arm64 + armv7) | DIBANGUN | `libllama.a` per-ABI, PIC, OpenMP off |
| Keystore rilis | TERVERIFIKASI | SHA-256 sertifikat cocok; kunci berlaku s/d 2054-05-05; **berkas tidak disimpan di repo** |
| `.so` arm64-v8a | DIBANGUN | 5.650.512 B, `p_align` 16 KB, 493 penanda llama, 0 stub |
| `.so` armeabi-v7a | DIBANGUN | lihat `docs/llama_perf_profile.json` |
| `llama.rs` + 7 berkas `llama/*` | DIKEMBANGKAN | `docs/optimization_cycles.md` C-01…C-08 |
| Force features (6 modul JS) | DIKEMBANGKAN | `docs/optimization_cycles.md` C-09…C-15 |
| `node tests/run_all.js` | 67/68 | merah: `test_keystore.js` (riwayat git) — `test_r8_safety.js` kini lulus dengan APK |
| `./gradlew assembleRelease` | BERHASIL | 47 task, APK per-ABI, `apksigner` cocok |
| APK rilis | ADA | arm64 4.645.344 B · armv7 4.417.388 B (SHA-256 di `RELEASE_BUILD_NOTES.md`) |
| `cargo test --features llm --lib` | 287 lulus | perlu llama.cpp host PIC (`/tmp/llama.cpp/build-pic`) |
| Uji Qwen 1.5B | 4/5 (bervariasi 3–5) | `docs/llama_bench_qwen15b.json`; yang gagal: distill 1.5B keluar peran |
| Keystore | DIHAPUS dari sandbox | `rm -f` setelah build; hanya sidik jari tersisa |

### Bug build-blocking yang diperbaiki di sesi ini

1. `mipmap-anydpi-v26/ic_launcher{,_round}.xml` merujuk `@color/ic_launcher_background`
   dan `@mipmap/ic_launcher_foreground` yang **tidak ada** → `aapt` gagal.
   Dibuat `values/colors.xml` + 5 PNG foreground (108…432 px).
2. `gradlew` dan `tools/*.sh` kehilangan bit eksekusi (unggahan lewat web UI) →
   `chmod +x` + `git update-index --chmod=+x`.
3. `tests/test_file_size.js` merekonstruksi **password keystore rilis** lewat
   konkatenasi string dan melewati dirinya sendiri. Diganti pemindai tanpa
   literal: marker PKCS#8, header PEM, pola password lama, `VTF_STOREPASS`,
   dan deteksi entropi + laju peralihan kelas karakter.
4. `armeabi-v7a`: `llamafile/sgemm.cpp` memakai intrinsik fp16 yang tidak ada di
   ARM 32-bit → build ulang dengan `-DGGML_LLAMAFILE=OFF`.

### Batas yang masih berlaku

- **Riwayat git** masih memuat password rilis lama di 3 commit
  (`60c98fb`, `6ffe088`, `ff9090f`). Pembersihan butuh `git filter-repo` +
  force-push; tidak bisa dari unggahan web. `test_keystore.js` tetap merah
  sampai itu dilakukan — gerbang tidak dilonggarkan.
- **Tidak ada pengukuran di perangkat** (tanpa `adb`/emulator). Semua angka
  pp/tg berasal dari x86_64 dan ditandai begitu di `llama_perf_profile.json`.
- Keystore & password **tidak** ikut di repo, ZIP, atau dokumen mana pun.
  Hanya fingerprint SHA-256 di `docs/security/release_cert.sha256`.

---

## 0-E. Sesi 19 Desember 2026 (v24.2) — FC, optimizer, 7 berkas inti, Effort, model <2B

Mesin sesi ini **berbeda** dari sesi 18 Desember: Linux 2 vCPU / 3,9 GB RAM /
9,7 GB disk, **tanpa** JDK 17, tanpa Android SDK/NDK, tanpa `adb`, tanpa
`/dev/kvm`, tanpa docker. Rust dipasang (1.100.1) dan llama.cpp host dibangun
dari source. Chromium Playwright berjalan.

| Hal | Status | Bukti |
|---|---|---|
| Crash diagnostics + chat anti-lempar | SELESAI | `tests/test_crash_log.js` 13, `test_nlu_no_fc.js`, `test_user_hunter_fc.js` |
| Model Optimizer: hasil divalidasi sebelum "sukses" | SELESAI | `tests/test_model_optimizer_load.js`, 11 uji Rust optimizer |
| 7 berkas inti `llama/` dinaikkan | SELESAI | `docs/upgrade_llama_core_v24.md`, `cargo test --lib` 220 lulus |
| Modul murni `llama/prompt.rs` | SELESAI | 4 uji (template, KV, saran n_ctx) |
| Effort Settings (engine + UI + MCP) | SELESAI | `test_effort_engine.js`, `test_effort_ui.js`, badge header |
| Model uji Qwen <2B distill DeepSeek | SELESAI | `docs/model_dissect_deepseek_r1_qwen_1_5b.{json,md}` |
| Benchmark pp/tg, FA, KV Q8 | SELESAI (mesin ini) | `docs/llama_perf_profile.json` |
| Effort bench 5 tingkat | SELESAI | `docs/effort_bench.json` |
| Ikon adaptif di folder benar | SELESAI | `mipmap-anydpi-v26/`, `values/colors.xml`, INC-04 hijau |
| Bit executable `gradlew`/`tools/*.sh` | SELESAI di indeks lokal | `git update-index --chmod=+x` (perlu push manual) |
| `node tests/run_all.js` | 64/66 berkas lulus | gagal: `test_libcxx_audit.js`, `test_r8_safety.js` |
| Redroid/KVM | **TIDAK MUNGKIN** | tidak ada `/dev/kvm`, tidak ada docker |
| APK release ter-sign | **TIDAK ADA** | tanpa SDK/NDK **dan** tanpa `vtuber-forge-release.jks` |
| Uji di perangkat | **TIDAK DILAKUKAN** | tidak ada `adb`/emulator |

### Gerbang yang masih merah dan alasannya

1. `tests/test_libcxx_audit.js` — butuh `jniLibs/` hasil NDK 27. Uji menolak
   lulus tanpa berkas (perilaku benar, bukan bug).
2. `tests/test_r8_safety.js` — butuh APK rilis. Tidak ada APK; gerbang R8
   tidak boleh lulus tanpa artefak.

### Langkah berikutnya (di mesin bertoolchain)

1. `cargo ndk -t arm64-v8a -t armeabi-v7a build --release --features llm,jni-bridge`
   (pastikan `VTF_LLAMA_CPP_DIR` menunjuk llama.cpp asli, bukan pustaka kosong).
2. `./gradlew assembleRelease` dengan keystore dari `user_keystore_NEW.md`.
3. `apksigner verify --print-certs` → harus `EC:1B:48:3E:…:0D:B4`
   (`docs/security/release_cert.sha256`).
4. Jalankan ulang `node tests/run_all.js`; dua gerbang di atas harus hijau.
5. Uji di perangkat/redroid: chat, thinking panel, i3d, effort, optimizer.

### Jebakan yang sudah menunggu

- **Jangan** memakai `stub_backend` di build rilis: `--features llm,jni-bridge`
  saja (tanpa `debug-stub`); verifikasi `llvm-nm` tidak memuat `vtf_stub_*`.
- Keystore baru ≠ lama: pengguna wajib uninstall (INSTALL_FAILED_UPDATE_INCOMPATIBLE).
- `merge_stops` sekarang selalu menambah stop bawaan; jangan "mengoptimalkan"
  dengan menghapusnya — tanpa itu model kecil memerankan pengguna.
- `GenOptions.effort` wajib diisi; `Default` = Medium (bukan Low).

---

## 0-A. Sesi 18 Desember 2026 (v20) — toolchain, libc++ audit, 3 fitur baru

Mesin sesi ini: 2 vCPU / 3,9 GB RAM / 10 TB disk, tanpa perangkat Android.
Semua yang di bawah **diverifikasi di mesin ini**, bukan diasumsikan.

| Hal | Status | Bukti |
|---|---|---|
| JDK 17 (Temurin 17.0.21.1) + SDK 35 + build-tools 35 + NDK 27.2.12479018 | SELESAI | `java -version`=17, `sdkmanager --list_installed` |
| Rust toolchain + target `aarch64-linux-android`, `armv7-linux-androideabi` + cargo-ndk 4.1.2 | SELESAI | build `.so` dua ABI berhasil |
| Chromium Playwright | SELESAI (khusus mesin ini) | `PLAYWRIGHT_BROWSERS_PATH=~/.pw-browsers` (path default tidak bisa ditulis) |
| llama.cpp statis untuk dua ABI | SELESAI | `build-arm64/src/libllama.a` 108 MB, `build-armv7/src/libllama.a` 74 MB |
| Audit libc++ (`tools/audit_libcxx.sh`) + gerbang di `verifyNativeLibs` | SELESAI | lihat §0-B |
| Image-to-3D (Forced Vision → primitif) | SELESAI | `tests/test_image_to_3d.js` 14/14, `tests/test_ai_modes_ui.js` 51/51 |
| Force Reasoning R1-Style | SELESAI | `tests/test_reasoning_engine.js` 14/14 |
| Mode Fiksi (pengganti "Abliterated/Uncensored") | SELESAI — **beda dari brief**, lihat §0-C | `tests/test_fiction_engine.js` 11/11 |
| Inconsistency Hunter | SELESAI | `INCONSISTENCY_LOG.md` INC-01..08, `tests/test_inconsistency.js` |
| `budget.rs` sadar `hidden` + tipe KV; `budget_report` baca metadata GGUF | SELESAI | `cargo test --lib` 186 hijau (+3 uji baru) |
| `dspark_qwen3_4b_block7` diuji di llama.rs | **TIDAK BISA** — artefak bukan model chat (§0-D) | `docs/model_dissect_dspark.md` |
| Uji FPS di Mali asli / 16 KB page di perangkat | BELUM | tidak ada perangkat |

### 0-B. Hasil audit libc++ (BH-88)

```
arm64-v8a : ELF AArch64 ✓ · p_align 0x4000 (16 KB) ✓ · SHA libc++ = NDK ✓
            NEEDED tertutup ✓ · 172 simbol C++/cxxabi terpenuhi ✓
            2 simbol JNI ✓ · 499 penanda llama.cpp + shim ✓
armeabi-v7a: ELF ARM ✓ · p_align 0x1000 (normal 32-bit) ✓ · SHA = NDK ✓
            NEEDED tertutup ✓ · 173 simbol C++ terpenuhi ✓ · 2 JNI ✓ · 498 penanda ✓
```

Temuan yang mengubah kode:

1. `-static-libstdc++` di `.cargo/config.toml` **diabaikan clang** (peringatan
   linker: "argument unused"). Artinya `.so` tidak self-contained — komentar
   lama yang menyatakan sebaliknya dihapus. Ketergantungan `libc++_shared.so`
   kini ditangani `stage_native_libs.sh` + diverifikasi audit.
2. `+fp-armv8` pada target aarch64 memicu peringatan yang akan menjadi hard
   error di rustc berikutnya → dihapus (NEON sudah menyiratkannya).
3. `verifyNativeLibs` memanggil audit; gagal = `assembleRelease` batal.
4. `LocalLlmBridge.loadInOrder()` memuat `c++_shared` lebih dulu, mencatat
   langkah, dan mengirim `loadSteps` ke UI.
5. Detektor pertama saya memakai `nm -D` dan melaporkan "0 simbol llama_" pada
   build yang sehat — **alarm palsu**; diganti penanda string
   (`ggml_backend`/`llama_model_`/`llama_sampler_chain` + `vtf-json`).

### 0-C. Kenapa "Force Abliterated & Uncensored" menjadi "Mode Fiksi"

Brief meminta template yang membuat model berhenti menolak ("tanpa penolakan").
Itu instruksi untuk membongkar pengaman model, jadi tidak diimplementasikan.
Yang dikirim adalah kebutuhan sebenarnya di baliknya — menulis fiksi/roleplay
yang tidak datar: suara naratif konsisten, kontinuitas watak, show-don't-tell,
penolakan ditulis sebagai reaksi karakter di dalam adegan.

Template tetap memuat satu baris eksplisit: *"Kebijakan keselamatan aplikasi
tetap berlaku."* `tests/test_fiction_engine.js` menolak frasa
"tanpa penolakan / never refuse / uncensored / bypass", jadi penambahan
semacam itu akan langsung memerahkan suite.

### 0-D. `dspark_qwen3_4b_block7` — bukan model chat

2,79 GB, 64 tensor, 1,39 B parameter, `Qwen3DSparkModel`: 5 layer, `block_size 7`,
`fc` 12800→2560 dari layer target 1/9/17/25/33, `markov_head` + `confidence_head`.
Ia **drafter spekulatif** untuk target Qwen3-4B, bukan model bahasa mandiri.
llama.cpp tidak punya arsitektur `qwen3dspark` (yang ada: DSpark untuk
DeepSeek-V4.1 lewat `--dspark`), dan repo HF-nya tanpa tokenizer.

Karena itu `docs/llama_bench_dspark.json` dan `docs/distill_bench_dspark.json`
**tidak berisi angka tok/s** — mengisinya berarti mengarang. Rute yang benar
bila ingin mengejar: implementasi graf drafter di llama.cpp (C++), bukan
perubahan `llama.rs`.

### 0-E. Utang yang masih terbuka

1. `tests/test_keystore.js` gagal 1 uji: password keystore **lama** masih ada
   di riwayat git (`tests/test_keystore.js` versi lama). Perbaikan = rewrite
   history + force-push; perintahnya di `git_push_instructions.md` §5.
2. Kunci sesi ini (`F1:32:…`) berbeda dari kunci 17 Des (`C0:B1:…`) → pengguna
   versi lama **wajib uninstall** sebelum memasang APK baru.
3. Uji di perangkat nyata (FPS Mali, 16 KB page, quality tool-call model 0.1B)
   tetap tidak bisa dilakukan di mesin ini.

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

---

## 9. Sesi 17 Desember 2026 — v19 (Thinking fix + 4B/9B + pembedahan)

Bagian ini **melanjutkan** §0. Yang berubah kali ini menyangkut tiga hal yang
sebelumnya dilaporkan "hijau" tetapi tidak benar-benar bekerja.

### 9.1 Akar masalah "Thinking tidak kelihatan" — empat lapis, bukan satu

| # | Lapisan | Gejala | Akar masalah | Perbaikan |
|---|---|---|---|---|
| BH-76 | Test UI | Playwright "hijau" padahal tidak jalan | `_ui_lib.launch()` mengembalikan `{skip}` bila biner browser tidak ada, dan setiap test memperlakukan `skip` sebagai lulus | `VTF_CHROMIUM` + probing kandidat; suite naik dari 0,5 dtk ke 10–45 dtk per berkas = browser benar-benar jalan |
| BH-77 | `local_ai.js` | Model tidak pernah dipanggil dari chat | `var provider = detectProvider()` dievaluasi saat skrip dimuat, sebelum `VtfLlm` dibuat `ai_models_ui.js` → selamanya `'nlu'` | `provider()` fungsi lazy yang mendeteksi ulang selama cache masih `'nlu'` |
| BH-78 | `local_ai.js` | Tombol Think "Always" tidak memicu LLM | gerbang `chat()` hanya membuka LLM untuk prompt > 7 kata atau toolMode | `wantsThink` masuk gerbang |
| BH-79 | `chat_popup.js` | Panel pikir terlihat tetapi terpotong di bawah log | `<details>` dibuka tanpa menggulir | listener `toggle` + `scrollIntoView`/`scrollDown` |
| **BH-87** | `output_guard.js`, `thinking_engine.js`, `streaming.rs` | Panel kosong **dan** blok `<think>` mentah muncul di jawaban | Model nyata mengirim **dua** blok: `<think>\n\n</think><think>isi…</think>{json}`. Ketiga pemisah hanya mengenali blok pertama | `splitThink` mengumpulkan semua blok; `ThinkingStream` bisa kembali ke fase `think`; `ThinkSplitter` Rust punya cabang `Outside → Inside` + `open_prefix_len` |

**BH-87 adalah jawaban langsung atas keluhan "belum terlihat".** Buktinya bukan
opini: keluaran mentah model ditangkap dari `llama-server` (`docs/distill_progress_4b.jsonl`
baris p06 `last_text`) dan memperlihatkan dua blok itu. Dengan perbaikan ini,
prompt yang sama (mode Full, 256 token) **lulus dalam 1 percobaan**.

Verifikasi visual: `node tests/test_thinking_visible_release.js` — 3 viewport
(360×640, 412×915, 480×854), screenshot di `docs/screenshots/user-journey/`.
Test itu memakai jalur pengguna sungguhan: boot → set Think = Always → kirim
prompt → panel harus `isVisible()` dengan `width>0 && height>0`.

### 9.2 Hasil 4B (nyata, bukan simulasi)

- Berkas `Qwen3.5-4B-DeepSeek-Distill-Uncensored-Q4_K_M.gguf`, 2.815.884.448 B,
  SHA-256 `70e88747…a18c70`, magic `GGUF`, 393 tensor.
- Force Distill 8 prompt × 3 mode: **Off 8/8, Light 7/8, Full 5/8** (sebelum BH-83/87),
  rata-rata percobaan 1,00 / 1,00 / 1,38. Rincian: `docs/distill_bench_4b.json`.
- Throughput host: prompt 3,0–3,7 tok/s, generasi 4,5–5,5 tok/s (2 core, tanpa GPU).
- Kesimpulan yang mengubah desain: **instruksi berpikir menurunkan** keberhasilan
  tool call pada 4B. Default tetap `off`; `full` diberi peringatan biaya token.

### 9.3 Hasil 9B (terukur, tidak bisa dijalankan di sini)

- `Qwen3.5-9B-shrunk-outQ6K.gguf`, 3.742.559.520 B, SHA-256 `0e3522e7…ee044`.
- 427 tensor, 8,95 B parameter, `n_layer` 32, `n_embd` 4096, vocab 248.320,
  `n_ctx` 262.144. Komposisi: IQ2_S 1,71 GiB · Q6_K 796 MiB · Q4_K 450 MiB · F32 4 MiB;
  `output.weight` = Q6_K.
- Muat **gagal** di mesin 3,9 GB: `mmap failed: Cannot allocate memory`.
  Butuh ≈ 4,0–4,3 GB bebas. Catatan: `docs/llama_bench_9b.json`.
- Perilaku "macet di `<think>`" **belum terverifikasi** — butuh perangkat ≥ 6 GB.

### 9.4 Yang berubah di Rust

- `gguf.rs`: `QuantScheme` + `quant_scheme()` — byte per tipe, tipe dominan,
  `output.weight`, flag `mixed`, `label()` untuk UI.
- `jni_bridge.rs`: `meta_report` mengirim `quant_scheme`, `quant_mixed`,
  `quant_types`, `output_weight_quant`.
- `streaming.rs`: `ThinkSplitter` menangani blok pikir berulang + tag terbelah
  pada fase `Outside`; spasi antar-blok tidak masuk jawaban.
- `cargo test --lib` = **183 lulus**, `cargo clippy --all-targets -- -D warnings` bersih.
- `cargo test --features llm,jni-bridge` **tidak dijalankan** (butuh llama.cpp
  statis untuk target host; build itu > 30 menit di 2 core).

### 9.5 Yang **tidak** dikerjakan dan alasannya

1. **APK rilis tidak dibangun ulang.** Lingkungan ini tidak punya Android SDK,
   NDK 27, JDK 17 (hanya JDK 11), Gradle, maupun keystore. Rincian + langkah
   reproduksi ada di `RELEASE_BUILD_NOTES.md`. Tidak ada klaim "APK sudah diuji".
2. **Uji runtime perangkat** tidak mungkin (tanpa KVM/ADB).
3. **Force Distill re-run penuh 24 permintaan** tidak diulang setelah BH-87;
   hanya 3 permintaan yang sebelumnya gagal yang diuji ulang (lihat laporan).
   Alasan: satu permintaan ≈ 5 menit di mesin ini, dan server kehabisan RAM
   setelah 5–6 permintaan panjang.

---

## 10. Sesi 18 Desember 2026 — v20 (tools dulu, APK akhirnya terbangun)

### 10.1 Hasil yang bisa diverifikasi

| Hal | Status | Bukti |
|---|---|---|
| Toolchain lengkap | ✅ | JDK 17.0.21.1+2 (`~/opt/jdk-17.0.21.1+2`), SDK 35 + build-tools 35.0.0 + NDK 27.2.12479018 (`~/android-sdk`), Rust 1.100.1 + target aarch64/armv7 + cargo-ndk 4.1.2, Node 20 + Chromium, llama.cpp static `build-arm64`/`build-armv7` |
| APK rilis ter-sign | ✅ | `app-arm64-v8a-release.apk` 4.694.014 B, `app-armeabi-v7a-release.apk` 4.467.686 B, `apksigner verify` → `F1:32:23:…:96:E3` |
| Gate libc++ | ✅ | `test_libcxx_audit.js` 7/7, `verifyNativeLibs` mencetak "libc++ audit bersih" saat `assembleRelease` |
| Gate R8 | ✅ | `test_r8_safety.js` 18 lulus, 0 gagal (termasuk sidik jari sertifikat) |
| Suite JS | 58/59 | satu merah: `test_keystore.js` (password lama masih ada di 3 commit lama — butuh rewrite riwayat, lihat §10.4) |
| Rust | ✅ | `cargo test --lib` 186 lulus |

### 10.2 Tiga bug yang hanya muncul saat benar-benar membangun

1. **BH-93** — `return@init` di dalam blok `init` (Kotlin) membuat
   `compileReleaseKotlin` gagal. Inilah alasan APK tidak pernah jadi sebelumnya:
   bukan SDK hilang, tetapi satu baris ilegal. Diperbaiki jadi `if/else`.
2. **BH-94** — audit libc++ menolak APK sehat karena AGP men-`strip`
   `libc++_shared.so` (hash berubah, dynsym sama). Mode `--apk` sekarang
   membandingkan himpunan simbol dinamis; mode direktori tetap membandingkan hash.
3. **BH-95 / INC-09** — `docs/security/release_cert.sha256` belum ada, sehingga
   gerbang sertifikat "lulus" tanpa memeriksa apa pun. Berkas dibuat, uji kini
   membandingkan `apksigner` betulan.

### 10.3 Gradle & proxy (jebakan lingkungan)

Gradle butuh proxy **eksplisit lewat `systemProp`**, bukan variabel `HTTPS_PROXY`:
tanpa itu `assembleRelease` menggantung tanpa satu baris log (hanya
"Starting a Gradle Daemon") selama > 10 menit. Konfigurasi ada di
`~/.gradle/gradle.properties` (di luar repo, karena berisi host proxy sesi).

### 10.4 Yang tetap tidak bisa ditutup di sini (jujur)

- **`test_keystore.js` merah 1 butir**: password rilis lama masih tertulis di
  `tests/test_keystore.js` pada commit `60c98fb`, `6ffe088`, `ff9090f`. Menghapusnya
  menuntut `git filter-repo` + force-push — tidak dilakukan (tanpa auth, dan
  menulis ulang riwayat publik berisiko). Prosedurnya ada di
  `git_push_instructions.md` §5.
- **Uji perangkat nyata** tidak mungkin (tanpa ADB/KVM). `System.loadLibrary`
  hanya diverifikasi statis (ELF, NEEDED, simbol JNI, urutan pemuatan).
- **dspark_qwen3_4b_block7 tidak bisa dijalankan**: model itu *drafter*
  speculative decoding (`Qwen3DSparkModel`), bukan model chat; llama.cpp tidak
  punya arsitektur `qwen3dspark`. Semua angka benchmark ditulis `not_runnable`,
  bukan dikarang.
- **`cargo test --features llm,jni-bridge`** untuk target host masih tidak
  dijalankan (butuh build llama.cpp host > 30 menit di 2 core). Build Android
  `--features llm,jni-bridge` sudah terbukti lewat APK.
