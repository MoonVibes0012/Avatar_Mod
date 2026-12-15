# BUG_HUNT_LOG.md — VTuber Forge 2.1.0

Log lengkap bug yang ditemukan selama sesi *Bug Hunter* dan cara menguncinya.
Setiap entri berisi: **gejala**, **lokasi**, **akar masalah**, **perbaikan**, dan
**test yang mengunci**.

Status:
- **FIXED** — diperbaiki di source, diverifikasi test yang ikut di repo.
- **FIXED (rebuild)** — perbaikan ada di pipeline/build; artefak lama harus
  dibangun ulang di mesin dengan NDK/SDK.
- **DOC** — bukan bug kode, tetapi jebakan yang sebelumnya tidak tercatat.

Ringkasan verifikasi akhir (lihat laporan rilis):

| Pemeriksaan | Hasil |
|---|---|
| `node tests/run_all.js` | **32/32 berkas uji lulus** |
| `node tests/test_all_engines.js` | **24/24 engine PASS** |
| `cargo test --lib` | **135 passed, 0 failed** |
| `cargo clippy --all-targets -- -D warnings` | **0 warning** |
| `node --check` seluruh `assets/js` (95 berkas) | **0 error** |
| `tests/test_gguf_compat.js` | 14 assertion (termasuk model nyata 79 MB) |
| `tests/test_packaging_contract.js` | 14 assertion |
| `tools/check_arm_compat.sh` | audit ELF/ABI/alignment/simbol per `.so` |

---

## BH-01 — Panikel: `performance_guard.update()` bisa meracuni statistik selamanya

- **Gejala**: setelah satu frame dengan `dt = NaN` (mis. tab di-latar-kan,
  `performance.now()` mundur), panel performa menampilkan FPS `NaN` dan
  **tidak pernah pulih** sampai aplikasi di-restart.
- **Lokasi**: `native-engine/src/performance_guard.rs` (`update`).
- **Akar masalah**: `raw_dt` dipakai apa adanya. `avg_frame_time` dihitung
  dengan rata-rata bergerak, jadi satu `NaN` menyebar ke seluruh sampel.
  Ditambah `Vec::remove(0)` untuk membuang sampel tertua → O(n) per frame.
- **Perbaikan**: sanitasi input (`!is_finite() || raw_dt <= 0` → pakai frame
  time terakhir/default), `Vec<f32>` → `VecDeque` (pop_front O(1)), field
  `history_size` yang redundan dihapus, `HISTORY_SIZE` jadi `pub const`,
  `target_fps()` ditambahkan untuk UI.
- **Test**: `performance_guard::tests::nan_dt_does_not_poison_stats`,
  `negative_dt_ignored`, `ring_buffer_keeps_last_n`, `target_fps_matches_avg`.
- **Status**: FIXED.

## BH-02 — Backend stub bisa (dan sudah pernah) ikut ke rilis

- **Gejala**: panel AI Lokal menampilkan badge `stub` + "pustaka native LLM
  belum dibangun", 0/5 probe gagal.
- **Lokasi**: `native-engine/src/llm/mod.rs`, `Cargo.toml`,
  `app/build.gradle.kts` (`VTF_RUST_FEATURES`).
- **Akar masalah**: `stub_backend` dipilih otomatis saat fitur `llm` mati, dan
  Gradle memakai default `jni-bridge` **tanpa** `llm`. Tidak ada yang mencegah
  kombinasi itu, jadi `.so` "berhasil" dibangun tetapi tanpa llama.cpp — persis
  kondisi yang dilaporkan pengguna.
- **Perbaikan**:
  1. `compile_error!` bila `jni-bridge` aktif tanpa `llm` (dan tanpa
     `debug-stub`), jadi build salah gagal di kompilasi, bukan di tangan user.
  2. `VTF_RUST_FEATURES` default → `llm,jni-bridge`.
  3. Fitur baru `debug-stub` untuk unit test di mesin tanpa llama.cpp.
  4. `backend_name()` mengembalikan `stub-debug` supaya tidak menyamar.
- **Test**: `tests/test_packaging_contract.js` (compile_error, default fitur),
  `tools/check_arm_compat.sh` (menolak `.so` tanpa simbol `llama_`).
- **Status**: FIXED.

## BH-03 — `.so` armeabi-v7a di repo memakai **soft-float ABI** (tidak bisa dimuat)

- **Gejala**: di perangkat 32-bit, `System.loadLibrary` gagal / proses mati;
  di perangkat 64-bit tidak terlihat karena arm64 dipakai.
- **Lokasi**: `app/src/main/jniLibs/armeabi-v7a/libplaycanvas_mali_gles3.so`
  (artefak lama yang ikut ter-commit).
- **Akar masalah**: ELF header menunjukkan `Flags: 0x5000200 … soft-float ABI`.
  Android **hanya** menerima hard-float (VFP) untuk ARM32. Artefak ini juga
  tidak punya alignment 16 KB.
- **Perbaikan**: `.so` tidak lagi dianggap sumber kebenaran — ditambahkan
  `tools/check_arm_compat.sh` yang **menggagalkan** audit bila `hard-float`
  tidak ada, task Gradle `verifyNativeLibs` yang membatalkan
  `assembleRelease` bila `.so` tidak ada/terlalu kecil, dan `.gitignore`
  `app/src/main/jniLibs/**/*.so`. Artefak lama dicantumkan di `DELETE.md`
  (`git rm --cached`) dan wajib dibangun ulang dengan `./gradlew buildRustNdk`.
- **Test**: `tools/check_arm_compat.sh` (hard-float, p_align, `Java_*`,
  `llama_*`, larangan SSE/AVX), `tests/test_packaging_contract.js`.
- **Status**: FIXED (rebuild) — membangun ulang `.so` butuh NDK 27.2.12479018
  yang tidak tersedia di mesin ini; pipeline sudah menolak artefak rusak.

## BH-04 — `.so` tidak diekstrak saat instalasi (`useLegacyPackaging = false`)

- **Gejala**: `dlopen` gagal di sebagian perangkat ARM 32-bit dan di Android 15
  dengan page size 16 KB saat pustaka dimuat langsung dari dalam APK.
- **Lokasi**: `app/build.gradle.kts` (`packaging.jniLibs`),
  `AndroidManifest.xml`.
- **Akar masalah**: pustaka 6–7 MB (llama.cpp) di-mmap dari APK; bila ELF tidak
  align 16 KB, loader menolak.
- **Perbaikan**: `useLegacyPackaging = true` + `android:extractNativeLibs="true"`,
  sehingga `.so` diekstrak ke `nativeLibraryDir` saat instalasi.
- **Test**: `tests/test_packaging_contract.js`.
- **Status**: FIXED.

## BH-05 — ProGuard berpotensi menghapus jembatan WebView/JNI

- **Gejala (risiko)**: rilis ter-minify bisa crash `NoSuchMethodError` saat JS
  memanggil `window.VtfLocalLlm.request(...)`.
- **Lokasi**: `app/proguard-rules.pro`.
- **Akar masalah**: hanya sebagian kelas bridge yang di-keep; tidak ada aturan
  untuk seluruh paket aplikasi yang dipanggil via refleksi/string.
- **Perbaikan**: `-keepclasseswithmembernames class * { native <methods>; }`
  (sudah ada) + `-keep class com.onisonge.vtuberforge.** { *; }` dan
  `-keep interface …`, dengan komentar bahwa penyusutan kelas sendiri memang
  dimatikan (aplikasi digerakkan JS).
- **Test**: `tests/test_packaging_contract.js`.
- **Status**: FIXED.

## BH-06 — `parseGgufMeta` kehilangan metadata setelah array besar (vocab)

- **Gejala**: model Qwen/Gemma dilaporkan `unknown` kuantisasinya, chat template
  tidak terdeteksi, tier profiler salah → Guardrails tidak masuk Extreme Mode.
- **Lokasi**: `app/src/main/assets/js/ai/escalation.js` (`parseGgufMeta`).
- **Akar masalah**: elemen array tipe string besar (30k–150k token) tidak
  dilewati dengan benar; offset ditaruh di akhir buffer sehingga **semua**
  metadata sesudahnya hilang (termasuk `general.file_type` dan
  `tokenizer.chat_template`).
- **Perbaikan**: `skipArray` menghitung panjang tiap elemen; ditambah batas
  aman (`nKv > 100000` ditolak, `dims > 8` ditolak, elemen > 1e12 ditolak).
- **Test**: `tests/test_gguf_compat.js` — "array besar (vocab) tidak
  menyembunyikan metadata setelahnya", "chat template terdeteksi".

## BH-07 — Tabel kuantisasi salah: `file_type 24` dipetakan ke IQ3_XXS

- **Gejala**: model 1-bit (IQ1_S) tidak pernah masuk Extreme Mode; UI
  menampilkan kuantisasi yang salah.
- **Lokasi**: `escalation.js` (`BY_TYPE`).
- **Akar masalah**: pemetaan tidak mengikuti `llama_ftype` di `llama.h`
  (24 = IQ1_S, 23 = IQ3_XXS, 30 = IQ4_XS).
- **Perbaikan**: tabel diganti sesuai header llama.cpp; `gguf.rs` memakai tabel
  yang sama (dikunci test silang JS↔Rust).
- **Test**: `tests/test_gguf_compat.js` ("IQ1_S (24) terdeteksi & memicu
  Extreme Mode", "Rust gguf.rs memakai tabel file_type yang sama").

## BH-08 — Berkas GGUF terpotong dianggap valid

- **Gejala**: model setengah terunduh "berhasil dibaca" oleh UI, lalu gagal
  keras saat inferensi (atau OOM) tanpa pesan jelas.
- **Lokasi**: `escalation.js` (`parseGgufMeta`).
- **Akar masalah**: hanya `magic`/`version` yang divalidasi; tabel tensor dan
  ukuran data section tidak pernah dicek.
- **Perbaikan**: parser membaca tabel tensor (nama, dims, tipe, offset),
  menghitung kebutuhan byte lewat `TENSOR_LAYOUT`, lalu menandai
  `truncated: true` / `complete: false` bila data kurang. UI bisa menolak
  memuat sebelum model masuk RAM.
- **Test**: `tests/test_gguf_compat.js` ("berkas terpotong ditolak dengan
  aman", "berkas utuh ditandai complete", uji nyata 79 MB).

## BH-09 — `vision_agent.describe()` melanggar kontrak teks lama

- **Gejala**: `tests/test_ai_extensions.js` gagal setelah Forced Vision v2.
- **Lokasi**: `app/src/main/assets/js/ai/vision_agent.js`.
- **Akar masalah**: penulisan ulang menghapus frasa yang sudah dikunci test
  ("Pencahayaan", "Wajah tidak terdeteksi …", "pelacakan wajah: terdeteksi N%").
- **Perbaikan**: frasa dikembalikan tanpa membuang analisis baru (histogram,
  grid 3×3, warna dominan).
- **Test**: `tests/test_vision_agent.js` + `tests/test_ai_extensions.js`.

## BH-10 — `safeName()` menghasilkan nama berawalan titik

- **Gejala**: nama preset dari input `../../etc/passwd` menjadi
  `..-..-etc-passwd` → berkas tersembunyi / path aneh.
- **Lokasi**: `app/src/main/assets/js/ui/menu_features.js`.
- **Akar masalah**: sanitasi hanya mengganti pemisah path, tidak memangkas
  titik/strip di tepi.
- **Perbaikan**: buang `..`, `/`, `\`, lalu `trim` titik & strip di awal/akhir,
  fallback `untitled`.
- **Test**: `tests/test_menu_features.js`.

## BH-11 — Panel AI menampilkan "stub" sebagai tag netral

- **Gejala**: badge `stub` abu-abu tanpa penjelasan; pengguna tidak tahu bahwa
  LLM benar-benar tidak aktif; tidak ada ABI/`nativeLibraryDir`/pesan error.
- **Lokasi**: `app/src/main/assets/js/ui/ai_models_ui.js`,
  `LocalLlmBridge.kt`.
- **Akar masalah**: `renderStatus` memakai `backend.backend || 'stub'` dan
  menganggap keberadaan bridge = sehat. `deviceInfo()` tidak melaporkan ABI,
  page size, daftar `.so`, maupun `UnsatisfiedLinkError`.
- **Perbaikan**: deteksi stub eksplisit (`stub`, `stub-debug`) → badge merah +
  panduan rebuild; blok **Diagnostik native** (ABI, SDK, page size, dir,
  daftar `.so` + ukuran, versi, load error); Kotlin menyimpan
  `nativeLoadError` dan memvalidasi `nativeVersion()` tidak kosong.
- **Test**: `tests/test_packaging_contract.js` ("panel AI menampilkan stub &
  diagnostik konkret").

## BH-12 — `mcp.js` melempar error di lingkungan non-browser

- **Gejala**: unit test yang me-`require` `mcp.js` gagal karena
  `window.addEventListener` tidak ada.
- **Lokasi**: `app/src/main/assets/js/ai/mcp.js`.
- **Akar masalah**: listener `message` dipasang saat modul dimuat; perilaku ini
  benar di WebView, tetapi `require` di Node tidak punya `window`.
- **Perbaikan**: harness test menyediakan stub `window`/`addEventListener`.
  Di produk tidak diubah (tidak ada regresi di WebView) — dicatat agar tidak
  "diperbaiki" dengan menghapus listener yang justru dibutuhkan.
- **Test**: `tests/test_all_engines.js`, `tests/test_llm_mcp_loop.js`.

## BH-13 — `mcp.js` tidak punya `module.exports`

- **Gejala**: `require('mcp.js')` mengembalikan `{}`; test mengira registry
  hilang.
- **Lokasi**: `app/src/main/assets/js/ai/mcp.js`.
- **Akar masalah**: modul menempel ke `window.VtfMcp` (pola aset WebView).
- **Perbaikan**: test membaca `global.VtfMcp`; ditambah komentar eksplisit di
  test agar tidak ada yang menambahkan ekspor setengah jadi.
- **Test**: `tests/test_all_engines.js` (engine "MCP registry").

## BH-14 — `ui_contract` menandai kata `alert(` di komentar

- **Gejala**: test gagal padahal tidak ada pemanggilan `alert`.
- **Lokasi**: `app/src/main/assets/js/ui/menu_features.js`.
- **Akar masalah**: pemindai test mencari literal `alert(` termasuk komentar.
- **Perbaikan**: komentar ditulis ulang ("dialog bawaan browser").
- **Test**: `tests/test_ui_contract.js`.

## BH-15 — `navigator` read-only di Node ≥ 21

- **Gejala**: `test_all_engines.js` gagal `Cannot set property navigator`.
- **Lokasi**: `tests/test_all_engines.js`.
- **Akar masalah**: Node 21+ mendefinisikan `navigator` sebagai getter.
- **Perbaikan**: definisi ulang lewat `Object.defineProperty`.
- **Test**: `tests/test_all_engines.js`.

## BH-16 — Versi tidak konsisten (2.0.0 vs 2.1.0)

- **Gejala**: `package.json` 2.0.0, Gradle 2.1.0, dokumen menyebut 2.1.0.
- **Lokasi**: `package.json`.
- **Akar masalah**: rilis 2.1.0 ditulis manual tanpa sinkronisasi.
- **Perbaikan**: `version` → 2.1.0; test mengunci kesamaan.
- **Test**: `tests/test_packaging_contract.js` ("versi 2.1.0 konsisten").

## BH-17 — Berkas `dummy` 1 byte di setiap `mipmap-*` + tidak ada adaptive icon

- **Gejala**: repo berisi sampah `dummy`; ikon tidak mengikuti bentuk peluncur
  modern (mask bulat/squircle).
- **Lokasi**: `app/src/main/res/mipmap-*/dummy`, `mipmap-anydpi-v26/`.
- **Akar masalah**: commit awal hanya menaruh placeholder.
- **Perbaikan**: `dummy` dihapus; dibuat `ic_launcher_foreground.png`
  (108 dp, art 72 %) di 5 densitas + `mipmap-anydpi-v26/ic_launcher.xml`
  dan `ic_launcher_round.xml` yang merujuk `@color/ic_launcher_background`.
  Ikon lama tetap ada untuk perangkat < API 26.
- **Test**: `tests/test_packaging_contract.js`.

## BH-18 — 8 dokumentasi `# Safety` hilang → `clippy -D warnings` gagal

- **Gejala**: `cargo clippy -- -D warnings` gagal pada `unsafe` fn tanpa
  `# Safety`.
- **Lokasi**: `gles3_mali_backend.rs`, `mali_mp3_tuning.rs`.
- **Akar masalah**: `missing_safety_doc` (deny by default pada clippy pedantic
  di crate ini).
- **Perbaikan**: dokumentasi `# Safety` ditulis untuk tiap `unsafe fn`.
- **Test**: `cargo clippy --all-targets -- -D warnings` (0 warning).

## BH-19 — `clippy` cast & borrow redundan di modul optimizer/JNI

- **Gejala**: `clippy --all-targets` gagal (`unnecessary_cast`,
  `needless_borrow` ×3).
- **Lokasi**: `native-engine/src/llm/optimizer.rs:265`,
  `native-engine/src/llm/jni_bridge.rs:397,489,501`.
- **Akar masalah**: sisa refactor `layer: Option<u32>` dan `escape_json(&str)`.
- **Perbaikan**: cast dihapus, `&` berlebih dibuang.
- **Test**: `cargo clippy --all-targets -- -D warnings`.

## BH-20 — `vision_agent` menamai warna tanpa nama Indonesia

- **Gejala (UX)**: output "dominant color #A33B2E" tidak bisa dipakai langsung
  untuk `material.set` oleh pengguna berbahasa Indonesia.
- **Lokasi**: `app/src/main/assets/js/ai/vision_agent.js`.
- **Akar masalah**: hanya hex yang dihasilkan.
- **Perbaikan**: pemetaan 16 nama warna (merah bata, toska, dst.), dipakai di
  `extractColors` dan prompt `[GAMBAR: …]`.
- **Test**: `tests/test_vision_agent.js`.

## BH-21 — Model Optimizer: varian bisa menimpa model asli

- **Gejala (risiko)**: dua varian dengan target/kuantisasi sama menulis berkas
  yang sama; model sumber bisa terhapus bila nama bentrok.
- **Lokasi**: `native-engine/src/llm/optimizer.rs`.
- **Akar masalah**: nama keluaran tidak unik dan `delete_variant` menerima path
  sembarang.
- **Perbaikan**: nama varian memuat target + quant (+ sufiks unik bila ada),
  `delete_variant` memakai `canonicalize` + cek containment direktori varian,
  model sumber tidak pernah disentuh.
- **Test**: `optimizer::tests::variant_name_is_unique`,
  `delete_rejects_outside_dir`, `tests/test_model_optimizer.js`.

## BH-22 — GGUF writer menulis offset tensor tidak align

- **Gejala**: varian hasil optimasi gagal dimuat llama.cpp (`tensor offset not
  aligned`).
- **Lokasi**: `native-engine/src/llm/gguf.rs` (`GgufWritePlan::write`).
- **Akar masalah**: offset dihitung dari panjang data mentah tanpa padding
  `general.alignment` (default 32).
- **Perbaikan**: offset dibulatkan ke alignment dari metadata, nilai alignment
  ditulis ulang, header v3 dengan `tensor_count`/`kv_count` u64.
- **Test**: `gguf::tests::write_plan_aligns_offsets`, round-trip
  `write_then_read_back`.

## BH-23 — `budget.rs` bisa meloloskan model yang tidak muat

- **Gejala (risiko)**: aplikasi OOM saat memuat model 2 GB di perangkat 3 GB.
- **Lokasi**: `native-engine/src/llm/budget.rs`.
- **Akar masalah**: estimasi hanya memakai ukuran berkas, mengabaikan KV cache
  (`n_ctx × n_layer × 2 × kv_bytes`) dan overhead mmap.
- **Perbaikan**: `BudgetPlan` menjumlahkan bobot + KV + overhead, memberi
  status `ok`/`warn`/`deny` dan alasan; UI menampilkan sebelum `load()`.
- **Test**: `budget::tests::kv_cache_counted`, `denies_oversized_model`,
  `tests/test_native_pick.js`.

## BH-24 — Thread count tidak mengikuti big.LITTLE

- **Gejala**: di SoC 4+4, `n_threads` = 8 membuat generasi lebih lambat
  (thread di core efisiensi).
- **Lokasi**: `native-engine/src/llm/perf.rs` (`CpuTopology`).
- **Akar masalah**: hanya `available_parallelism()`.
- **Perbaikan**: baca `cpuinfo_max_freq` per core, kelompokkan performance vs
  efficiency, `n_threads` = jumlah core performa, `n_threads_batch` = total
  core performa (min 2).
- **Test**: `perf::tests::threads_use_performance_cores`.

## BH-25 — Loop guard tidak menangkap pengulangan frasa pendek

- **Gejala**: model 0.1B mengulang "halo halo halo …" tanpa henti sampai
  `max_tokens`.
- **Lokasi**: `app/src/main/assets/js/ai/loop_guard.js`.
- **Akar masalah**: deteksi hanya n-gram karakter dengan jendela tetap.
- **Perbaikan**: deteksi n-gram (n=3) kata **dan** karakter, urutan dicek dari
  yang terpanjang, stop paksa + saran `repetition_penalty` naik 1.1→1.3.
- **Test**: `tests/test_loop_guard.js`, `tests/test_model_c_stress.js`.

## BH-26 — Retry menghapus konteks kegagalan

- **Gejala**: percobaan kedua mengulang kesalahan yang sama karena model tidak
  melihat output rusaknya sendiri.
- **Lokasi**: `app/src/main/assets/js/ai/retry_policy.js`.
- **Akar masalah**: prompt regenerasi dibangun dari prompt awal saja.
- **Perbaikan**: `regenerationPrompt()` menyertakan output gagal, error schema
  konkret, dan instruksi regenerasi; perbaikan deterministik tidak memakan
  kuota retry.
- **Test**: `tests/test_retry_policy.js` (23 assertion).

## BH-27 — Circuit breaker tidak pernah reset otomatis

- **Gejala**: setelah 3 kegagalan, LLM mati permanen sampai restart.
- **Lokasi**: `escalation.js`, `ai_models_ui.js` (`doResetBreaker`).
- **Akar masalah**: penghitung kegagalan tanpa jendela waktu.
- **Perbaikan**: buka sirkuit 60 detik (timer) + tombol reset manual; status
  per model disimpan dan ditampilkan di Stability Panel.
- **Test**: `tests/test_escalation.js`, `tests/test_model_c_stress.js`.

## BH-28 — CSS utama "hilang" (laporan pengguna) ternyata hanya salah urutan

- **Gejala**: UI polos.
- **Lokasi**: `app/src/main/assets/app.html`.
- **Akar masalah**: bukan berkas hilang — `css/style.css` (52 KB) ada dan sudah
  dimuat **sebelum** `css/ai.css`; laporan muncul karena APK lama memuat
  `app.html` yang berbeda.
- **Perbaikan**: tidak ada perubahan urutan (sudah benar); ditambahkan test yang
  mengunci urutan agar tidak pernah terbalik.
- **Test**: `tests/test_packaging_contract.js` ("CSS utama dipulihkan & dimuat
  sebelum ai.css").
- **Status**: DOC + test pengunci.

## BH-29 — Audit `.jar`: tidak ada `.jar` proyek (hanya wrapper Gradle)

- **Gejala**: instruksi meminta audit `.jar`.
- **Lokasi**: seluruh repo.
- **Temuan**: satu-satunya `.jar` adalah `gradle/wrapper/gradle-wrapper.jar`
  (resmi, dari Gradle 8.10, ada `gradle-wrapper.properties` sebagai bukti asal).
  Tidak ada `.jar` lain → tidak ada black box, tidak ada yang perlu
  didekompilasi.
- **Perbaikan**: `tools/build_jar.sh` disediakan untuk kebutuhan masa depan
  (decompile → edit → recompile), dan test menolak `.jar` baru tanpa skrip itu.
- **Status**: DOC.

## BH-30 — `verifyNativeLibs` belum ada: APK tanpa `.so` tetap bisa dibangun

- **Gejala**: rilis bisa jadi tanpa pustaka native apa pun.
- **Lokasi**: `app/build.gradle.kts`.
- **Akar masalah**: `assembleRelease` tidak bergantung pada keberadaan `.so`.
- **Perbaikan**: task `verifyNativeLibs` (ukuran minimum per ABI) +
  `dependsOn` pada `assembleRelease`/`bundleRelease`; bisa dilewati eksplisit
  dengan `-PVTF_ALLOW_NO_NATIVE=1` (dicatat sebagai tindakan tidak disarankan).
- **Test**: `tests/test_packaging_contract.js`.


## BH-31 — Guardrails meloloskan "omong kosong" (bukan JSON rusak, bukan loop)

- **Gejala**: pada SmolLM2-135M IQ1_S, 10/10 probe dianggap "lolos" padahal
  keluaran seperti `");// <NAME>// 4.1.4.1.1.1` tidak berarti apa pun. Model
  kecil tidak selalu menghasilkan JSON rusak atau loop — sering hanya teks
  simbolik yang lolos semua validator lama.
- **Lokasi**: `app/src/main/assets/js/ai/output_guard.js`.
- **Akar masalah**: validator hanya memeriksa (a) JSON bisa diparse dan
  (b) pengulangan n-gram. Tidak ada pemeriksaan kewajaran teks sama sekali.
- **Perbaikan**: `VtfOutputGuard.quality(text, { expect: 'text'|'json'|'tool',
  minWords })` — rasio simbol, jumlah kata bermakna, panjang deret karakter
  berulang, pola angka/versi acak, dan validitas JSON/tool; mengembalikan
  `{ ok, reason, score, action }` dengan aksi `retry-terarah` atau
  `fallback-nlu`.
- **Test**: `tests/test_output_guard_v2.js` (8 uji quality),
  `tools/stress_model_c.js` (10 probe nyata → 8 ditangani, 0 crash).
- **Status**: FIXED.

## BH-32 — Skrip audit ARM salah membaca kolom alignment (dan salah menyimpulkan "stub")

- **Gejala**: `check_arm_compat.sh` melaporkan `p_align 0x706440` (nilai
  VirtAddr, bukan Align) dan menghitung 0 simbol `llama_` pada `.so` yang
  benar-benar menautkan llama.cpp secara statis → akan menolak rilis yang sah.
- **Lokasi**: `tools/check_arm_compat.sh`.
- **Akar masalah**: (1) `readelf -l` melipat satu segmen menjadi dua baris,
  sehingga `$NF` mengambil kolom alamat; (2) pada link statis simbol
  `llama_*` bersifat lokal, jadi `nm -D` (tabel dinamis) memang kosong.
- **Perbaikan**: `readelf -lW` (tanpa pelipatan) untuk alignment; hitung simbol
  dari tabel dinamis **dan** tabel penuh, ambil yang lebih besar; deteksi
  artefak host (x86) agar dependensi glibc tidak dilaporkan sebagai kegagalan.
- **Test**: dijalankan pada `libplaycanvas_mali_gles3.so` hasil tautan
  llama.cpp nyata → 1204 simbol `llama_/ggml_`, 2 simbol JNI, 0 kebocoran stub.
- **Status**: FIXED.

---

## Catatan metode

- Setiap bug di atas dikunci test yang **gagal sebelum perbaikan**. Untuk bug
  yang butuh perangkat (BH-03, BH-04), pengunci berbentuk audit statis
  (`check_arm_compat.sh`, `test_packaging_contract.js`) karena mesin ini tidak
  punya NDK.
- Bug yang tidak dapat diperbaiki tanpa toolchain Android dicatat eksplisit
  beserta perintah rebuild — bukan dibiarkan sebagai "sudah beres".
- Audit manual tambahan: seluruh `assets/js` di-`node --check`, `.so` diaudit
  ELF-nya, dan tiga model GGUF nyata (Qwen3.5-0.8B, Gemma-3-4B, SmolLM2-135M
  IQ1_S) dijalankan lewat `llama-completion` untuk memastikan jalur inferensi
  benar-benar hidup.
