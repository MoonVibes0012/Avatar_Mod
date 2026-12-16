# CHANGELOG

Semua perubahan penting dicatat di sini. Format mengikuti Keep a Changelog;
versi mengikuti SemVer.

## [2.2.0] — 2026-12-16 (build 220)

Sesi lanjutan setelah 2.1.0: menutup jarak antara "fitur ada di kode" dan
"fitur ada di layar", plus audit ketahanan terhadap enam model cacat.

### Ditambahkan

- **`DESIGN_RULES.md`** — kontrak desain yang mengikat: 12 larangan (radius
  >12 px, tombol pill, glassmorphism, gradient dekoratif, Inter/Roboto/Arial/
  system-ui sebagai font utama, layout template, `transition: all`, ikon emoji),
  skala spasi 4/8/12/16/24/32, radius 4–12, tangga z-index, checklist rilis.
  Disarikan dari skill `nutlope/hallmark` + `cyxzdev/Uncodixfy` (keduanya
  terpasang di `.agents/skills/`).
- **`app/src/main/assets/css/studio.css`** — lapisan desain baru yang dimuat
  setelah `style.css`/`ai.css`: token warna & tipografi, permukaan datar,
  garis rambut, kontrol segmen, plus §16 penjaga normatif yang mematikan
  gradient/glow/pill warisan dan §15 aturan responsif (side sheet ≥720 px).
- **Font lokal** — IBM Plex Sans (400/500/600), IBM Plex Mono (400/500),
  Space Grotesk (500/600) sebagai `.woff2` di `assets/fonts/`; tidak ada
  permintaan jaringan saat runtime.
- **`js/ui/tooltip.js`** — tooltip in-app berbasis `data-tip` (long-press 420 ms
  di sentuh, hover 260 ms di desktop), satu balon global, diposisikan agar tidak
  keluar layar.
- **`js/ui/menu_features.js`: `VtfMenu.mount()`** — 5 blok / 18 aksi (Alat &
  Proyek, Riwayat & Autosave, Ekspor/Impor/Cadangan, Diagnostik, Tampilan)
  benar-benar dirender dan bereaksi. Baris "Rekam layar" dinonaktifkan dengan
  label "Segera hadir".
- **`js/ui/inspector_extras.js`: `VtfInspector.mount()/refresh()`** — 15 section
  baru (Mesh Info, Modifier, Bone, Morph, Animation, Physics, Tag, Metadata,
  Batch, Measure, LOD, Collision, Light, Camera, Validator).
- **Thinking UI** — chip `Think` di header chat (Off → Auto → Always), blok
  "Proses berpikir" yang bisa dilipat (`<details>`, default tertutup) dengan
  perkiraan token, terhubung ke `thinking_engine.js` lewat
  `VtfAiModels.setGuard('thinking', …)`.
- **Thinking language** — pemilih Indonesia/English di AI Settings; aturan
  bahasa disuntik ke system prompt, label UI ikut berganti, preferensi disimpan
  di `localStorage['vtf.llm.guard.v1']` dan dipulihkan saat aplikasi dibuka.
- **`llm/llama/hardening.rs`** — `FailureKind` + tangga eskalasi 0–3,
  `LoopDetector` (n-gram di tengah stream), `repair_json`, `ModelLedger`
  (percobaan/gagal/retry/loop/repair/failure rate per model).
- **`examples/llm_bad_matrix.rs`** + **`tests/test_bad_models_matrix.js`** —
  matriks 12 skenario × 6 model cacat (load, streaming, tool native, tool GBNF,
  GBNF sempit, forced thinking, forced vision, repair JSON, loop, cancel,
  budget, unload).
- **Test UI baru**: `test_primitive_variants.js`, `test_toolbar_ux.js`,
  `test_no_dead_buttons.js`, `test_user_journey.js` (3 viewport + 21 screenshot),
  `test_thinking_ui.js`.
- **`docs/screenshots/user-journey/`** — bukti visual 3 viewport × 7 panel.

### Diperbaiki

- 33 fitur terdaftar tidak punya elemen UI (BH-49) dan 16 tombol inspector mati
  karena `dataset.bound` dipasang sebelum `bind()` (BH-50).
- Variasi primitif hanya mengganti nama: `topRadius`, `hemisphere`,
  `openEnded`, dan bentuk bone diabaikan builder (BH-51).
- Tombol ekspresi kehilangan listener setelah panel di-render ulang (BH-52).
- Panel AI Lokal meluber keluar viewport dan memakai gradient ungu (BH-53);
  status & toast bertumpuk dengan dock (BH-54).
- `<details>` tidak benar-benar menutup isinya (BH-55).
- Aset ikon adaptif hilang sehingga build resource gagal (BH-47) dan
  `check_arm_compat.sh` kehilangan bit executable (BH-48).
- KV cache tidak dibersihkan saat `prefix = 0`, sehingga percakapan baru bisa
  mewarisi token percakapan lama (BH-61).
- GBNF yang tidak terjangkau model kecil menghasilkan keluaran kosong tanpa
  pemulihan; kini ada fallback ke sampling + `output_guard` (BH-62).
- Tidak ada penghenti untuk model yang mengulang satu frasa sampai anggaran
  token habis (BH-63).

### Catatan

- Semua angka uji ada di laporan rilis dan `docs/bad_model_matrix.json`.

## [2.1.0] — 2026-12-16 (build 210, APK final)

Rilis penutup: modul LLM high-level baru, toolchain Android dibangun dari nol,
dan APK ter-sign benar-benar dihasilkan (bukan lagi "belum bisa").

### Ditambahkan

- **`native-engine/src/llm/llama`** — lapisan LLM high-level di atas llama.cpp:
  `Engine` (registry sesi, switch model atomik), `Session` (streaming + cancel
  token + KV reuse), `RuntimeConfig` (n_ctx/n_batch/n_ubatch/threads big.LITTLE/
  Flash Attention/KV Q8_0), `SamplerConfig`, `ThinkSplitter` (`<think>` tahan
  potongan terbelah), `Metrics`, dan GBNF (`json_object_grammar`,
  `tool_call_grammar`) dengan validator multi-baris.
- **`native-engine/examples/llm_matrix.rs`** — harness matriks model (load,
  streaming tok/s, TTFT, tool call, forced thinking, budget, 10 probe, 2 model
  rusak) yang mengisi `docs/model_matrix.json`.
- **`native-engine/examples/fa_bench.rs`** — benchmark Flash Attention ON/OFF
  lewat API publik (pengganti `llama-bench` yang tidak dibangun).
- **`docs/flash_attn_bench.json`**, **`docs/guardrails_stress_0.1b.json`**,
  **`HANDOFF.md`**.
- **APK ter-sign**: `app-arm64-v8a-release.apk` (4,25 MiB) dan
  `app-armeabi-v7a-release.apk` (4,04 MiB), skema v2+v3, sertifikat
  `D7:C9:…:66:14`.

### Diperbaiki

- `android_main` demo yang mustahil dikompilasi untuk Android (BH-33) —
  memblokir seluruh build `.so`.
- KV cache tidak dibersihkan saat prefix = 0 (BH-36) dan state model hibrida
  Mamba (BH-37) — prompt kedua gagal decode.
- Penjaga JSON meloloskan karakter mustahil (BH-38).
- `libc++_shared.so` tidak ikut APK (BH-39) — `dlopen` akan gagal.
- APK hanya v2 (BH-40), `.so` tanpa alignment 16 KB (BH-41).
- Audit ARM: aturan hard-float salah (BH-34), `nm` host salah hitung (BH-35).
- `test_flash_attn_ui.js` menunjuk berkas `.c` yang sudah jadi `.cpp` (BH-42).
- `.kotlin/` membuat uji packaging merah (BH-43).
- Matriks tidak deterministik (BH-44), uji kurung salah hitung (BH-45),
  4 lint clippy (BH-46).

### Catatan

- Benchmark: SmolLM/SmolLM2/Aclevo +11…12% gen tok/s dengan Flash Attention;
  Falcon-H1 (hibrida) justru **wajib** FA ON.
- 5 model 0.1B Q1 dimuat & mengalir 135–204 tok/s (CPU host); 2 model rusak
  ditolak dengan pesan jelas tanpa crash.
- Uji runtime di perangkat Android **belum** dilakukan (tanpa emulator/ADB) —
  lihat `HANDOFF.md` §5.

## [2.1.0-build210] — 2026-12-15

Sesi Bug Hunter: menutup seluruh sisa stub, packaging, kompatibilitas ARM/GGUF,
plus Model Optimizer dan gerbang kualitas keluaran. 32 bug dicatat di
`BUG_HUNT_LOG.md`.

### Diperbaiki

- **Stub tidak bisa lagi ikut rilis** — `compile_error!` bila `jni-bridge`
  aktif tanpa `llm`; `VTF_RUST_FEATURES` default `llm,jni-bridge`.
- **Panel AI** menampilkan badge merah `BACKEND STUB` + diagnostik konkret
  (ABI, page size, `nativeLibraryDir`, daftar `.so`, `nativeVersion`,
  `UnsatisfiedLinkError`).
- **Packaging**: `extractNativeLibs="true"`, `useLegacyPackaging = true`,
  ProGuard menjaga native & seluruh paket, `verifyNativeLibs` memblokir
  `assembleRelease` tanpa `.so`.
- **`performance_guard`**: `dt` NaN/negatif tidak lagi meracuni FPS; riwayat
  jadi `VecDeque` (O(1) per frame).
- **GGUF**: `parseGgufMeta` tidak lagi kehilangan metadata setelah array besar;
  kuantisasi `file_type` mengikuti `llama.h` (24 = IQ1_S); berkas terpotong
  ditandai `truncated`; multi-part didukung.
- **`.so` armeabi-v7a lama** di repo bertanda *soft-float ABI* dan tidak bisa
  dimuat Android — di-`.gitignore`, masuk `DELETE.md`, build ulang dipaksa.
- **Ikon**: `mipmap-*/dummy` dihapus, adaptive icon API 26+ ditambahkan.
- **Versi** `package.json` disamakan ke 2.1.0.

### Ditambahkan

- **`llm/gguf.rs`** (reader v1–v3, writer align 32, layout tensor),
  **`llm/quantizer.rs`** (F16/Q8_0/Q4_0), **`llm/optimizer.rs`**
  (prune layer + re-quant + varian) + 4 op JNI baru.
- **`js/ui/model_optimizer_ui.js`** — panel Optimalkan Model (slider target
  0.1B…asli, preset, dropdown kuantisasi, preview ukuran/RAM, daftar varian).
- **`output_guard.quality()`** — gerbang kualitas untuk keluaran model kecil
  (rasio simbol, kata bermakna, run karakter, pola angka, validitas JSON/tool).
- **18 fitur Menu** (`js/ui/menu_features.js`) dan **18 fitur Inspector**
  (`js/ui/inspector_extras.js`), semuanya juga terdaftar sebagai tool MCP
  (registry 27 → **84 tool**; Command Palette 88 perintah).
- **Avatar**: proporsi 6,5 kepala, 3 gaya rambut, 3 pakaian, jari tersegmentasi,
  `VtfAvatarCatalog`; morph vokal `mouth_i/u/e/o` + `brow_down`.
- **Alat**: `tools/check_arm_compat.sh`, `tools/stress_model_c.js`,
  `tools/build_jar.sh`.
- **Test**: `test_gguf_compat.js`, `test_packaging_contract.js`,
  `test_smoke_browser.js` (Playwright), `test_all_engines.js` (24 engine),
  plus 8 uji `quality()` di `test_output_guard_v2.js`.

### Catatan

- `cargo test --lib` 135 lulus; `cargo clippy --all-targets -- -D warnings`
  bersih, termasuk dengan `--features llm,jni-bridge`.
- Stres nyata SmolLM2-135M IQ1_S: 8/10 keluaran ditangani Guardrails,
  0 crash (lihat `catatan_release.md`).
- Build `.so` Android final & APK tetap harus dijalankan di mesin dengan
  NDK 27.2.12479018 (`./gradlew buildRustNdk && ./gradlew assembleRelease`).

## [2.1.0-final] — 2026-12-14

Build rilis final: Flash Attention + KV cache terkuantisasi, Forced Tool Calling
& Forced Thinking untuk model tanpa tool native, Guardrails Layer penuh, dan
optimasi tiga engine. Sesi Bug Hunter 2.1.0 menutup sisa stub, packaging,
kompatibilitas ARM/GGUF, dan menambah Model Optimizer. Semua uji lulus
(JS 33 berkas / 533 assertion, Rust 135 uji, clippy 0 warning).

### Ditambahkan

- **`js/ai/tool_call_engine.js`** — deteksi kapabilitas model (Qwen 2.5/3.x,
  Llama 3.1+, Mistral v0.3+, Functionary, Hermes, DeepSeek, Granite = native;
  Gemma, Phi-3, SmolLM, TinyLlama = forced). Mode **Forced** menyuntik skema
  tool ke system prompt, membatasi keluaran dengan **GBNF grammar**
  (`grammarForTools`, termasuk `strictArgs` untuk mengunci properti wajib),
  mem-parse JSON toleran, retry 2× dengan prompt lebih keras, lalu fallback ke
  NLU.
- **`js/ai/thinking_engine.js`** — Forced Thinking mode `off`/`auto`/`always`,
  anggaran token pikir (default 192), grammar blok `<think>` (dengan batas
  karakter), `ThinkingStream` yang memisahkan aliran token ke panel
  "🧠 Proses Berpikir" dan jawaban (tahan tag yang terbelah antar token).
- **`js/ai/output_guard.js`** — auto-repair JSON (koma berlebih, kurung/string
  belum ditutup, kutip tunggal, kunci tanpa kutip, komentar, code fence),
  ekstraksi objek pertama yang sadar-string, validasi subset JSON Schema, dan
  koersi argumen (`"3"` → 3, `"true"` → true, kunci asing dibuang).
- **`js/ai/loop_guard.js`** — deteksi n-gram (n=3), baris identik, dan siklus
  ekor karakter; pemotongan aman; saran sampler (repeat/frequency/presence
  penalty naik, suhu turun) untuk percobaan ulang.
- **`js/ai/escalation.js`** — tangga eskalasi 4 level (0.7 → 0.3 → greedy →
  NLU) dengan log alasan, `CircuitBreaker` (3 gagal → jeda 60 detik), pembaca
  metadata **GGUF** (v2/v3) untuk profiler model (Tiny/Small/Standard + override),
  kebersihan konteks (jendela 6 giliran, ringkas di >80%, system prompt ≤40%
  n_ctx), dan penjaga stop sequence.
- **`js/engine/core/perf.js`** — `ObjectPool` (dipakai `SceneGraph` untuk daur
  ulang node yang dihapus), `GeometryCache` LRU berbasis byte, `FrameMeter`.
- **`native-engine/src/llm/perf.rs`** — deteksi big.LITTLE dari cpufreq sysfs
  dan `tune()` (0 = inti besar saja) + laporan topologi ke UI.
- **`native-engine/src/simd.rs`** — jalur NEON untuk `mat4_mul`,
  `transform_point`, `add_slices`, `scale_slice`, dengan uji kesetaraan
  terhadap versi skalar.
- **`native-engine/src/render_opt.rs`** — `UniformCache` (uniform yang tidak
  berubah tidak dikirim ulang), `SkinScratch` (buffer 128×16 dipakai ulang,
  nol alokasi per draw), `BatchPlanner`/statistik batching.
- **`tools/probe_models.js`** — uji model GGUF sungguhan lewat `llama-cli`
  dengan engine aplikasi sebagai penilai (bukan asumsi).
- **UI** — seksi **⚡ Performa LLM** (toggle Flash Attention + badge "Hemat
  30–50% KV Cache" + estimasi RAM dinamis, KV Cache FP16/Q8/Q4, slider GPU
  layers + indikator Vulkan/OpenCL, slider thread big.LITTLE, readout
  "Flash Attn · KV · GPU · Est RAM"), seksi **Paksa Tool Call** (Auto/Native/
  Forced), **Thinking** (Off/Auto/Always + slider token), dan panel
  **🛡️ Guardrails** (indikator kesehatan 🟢🟡🔴, Guardrails Strict, temperature,
  repetition penalty, maks retry, tombol "Uji Model" 5 probe).
- **Uji baru**: `test_output_guard.js`, `test_loop_guard.js`,
  `test_escalation.js`, `test_forced_tool_call.js`, `test_forced_thinking.js`,
  `test_flash_attn_ui.js`, `test_engine_perf.js`.

### Diubah

- **`llm_shim/vtf_llm_shim.c`** — `vtf_llm_create_ex` (flash attention, KV
  Q8_0/Q4_0, thread), `vtf_llm_generate_ex` (penalties lengkap, top-k, min-p,
  GBNF grammar, stop sequence berbasis teks, streaming), chat template bawaan
  model, `vtf_llm_perf_json`. Tetap memakai API llama.cpp 2026
  (`flash_attn_type`, `llama_model_load_from_file`, `llama_memory_clear`).
- **`llm/core.rs`** — `KvType` (F16/Q8_0/Q4_0), field `flash_attn`, `grammar`,
  `stops`, `top_k`, `min_p`, frequency/presence penalty; validasi memaksa
  V-cache F16 bila flash attention mati.
- **`llm/jni_bridge.rs`** — membaca `flash_attn`, `type_k`, `type_v`, `grammar`,
  array `stop`, dan menuning `n_threads` lewat topologi CPU.
- **`gles3_mali_backend.rs`** — MVP lewat `simd::mat4_mul`, skinning memakai
  `SkinScratch` (dulu alokasi `Vec<f32>` 8 KB setiap draw), cache uniform untuk
  metalness/gloss, statistik `draw_stats_json()`.
- **`scene.js`/`schema.js`** — `Schema.makeNodeInto` + pool node
  (`keepRefs` untuk pemanggil yang masih memegang referensi).
- **`geometry.js`** — semua `build()` melewati `GeometryCache`, plus
  `cacheStats()`, `clearCache()`, `setCacheEnabled()`.
- **`local_ai.js`** — jalur LLM memakai ToolCallEngine (native/forced),
  ThinkingEngine, escalation, loop guard, dan circuit breaker; `health()` dan
  `resetBreaker()` untuk panel guardrails; hasil `think` diteruskan ke chat.
- **`chat_popup.js`** — panel collapsible "🧠 Proses Berpikir".
- **`ai_models_ui.js`** — ditulis ulang; preferensi performa & guardrails
  disimpan di `localStorage` (`vtf.llm.perf.v1`, `vtf.llm.guard.v1`) dan
  diteruskan ke `LlmConfig` saat `load()`.
- **`.gitignore`** — memblokir `*.gguf`, `models/`, `user_keystore.md`,
  `git_push_instructions.md`, `release.keystore`, `*.b64`, `.kotlin/`.
- **`jniLibs/*.so` dikeluarkan dari git** (dulu ter-commit meski sudah ada di
  `.gitignore`); `.so` dibangun ulang oleh CI/Gradle.

### Diperbaiki

- Berkas `dummy` di `res/mipmap-*` membuat `mergeReleaseResources` gagal
  ("file name must end with .xml or .png") — dihapus.
- `keystore.properties` dengan path relatif gagal di `validateSigningRelease`;
  sekarang path absolut.
- `escalation.configFor` tidak meneruskan flag `nlu` sehingga level 3 tetap
  memanggil model; sudah diperbaiki.
- Profiler model salah memilih preset saat override manual (tier tetap).
- `output_guard.repair` tidak melacak jenis kutip sehingga string berkutip
  tunggal menelan sisa JSON.
- `ThinkingStream` membocorkan tag `</think>` yang terbelah antar token ke
  panel pikir.

## [2.1.0] — 2026-12-13

Rilis "Forge": LLM native asli, optimasi ARM ekstrem, fitur VTuber lengkap,
registry 43 skill, dan persiapan rilis produksi.

### Ditambahkan

- **LLM native asli** (`native-engine/src/llm/llama_backend.rs`): memuat GGUF
  dengan llama.cpp, chat template model (`llama_chat_apply_template`), sampler
  chain (top-k, top-p, min-p, temperature, repetition penalty), streaming token
  lewat callback C → Rust → JSON `chunks`, dan info `n_ctx`/`n_vocab`.
- **Shim C diperbarui ke API llama.cpp 2025/2026**: `llama_model_get_vocab`,
  `llama_init_from_model`, `llama_memory_clear`, `llama_vocab_is_eog`,
  `llama_sampler_init_min_p`. Kompatibel dengan llama.cpp commit `4a32c88`.
- **`test_llm_mcp_loop.js`**: simulasi kontrak .gguf (deteksi magic, budget
  RAM, penolakan safetensors) + loop NLU→tool MCP tanpa model sungguhan.
- **Face tracking anti-blur**: `js/tracking/one_euro.js` (One Euro Filter
  adaptif, hold-last pose, skor blur Laplacian) diintegrasikan ke `face.js`.
- **Animation mixer** (`js/animation/mixer.js`): clip, cross-fade, layer
  prosedural (napas, sway), sampling smoothstep, tanpa mengotori undo.
- **Lip-sync** (`js/animation/lip_sync.js`): viseme Indonesia/Inggris dari teks
  dan mode RMS audio dengan attack/release.
- **VMC/OSC** (`js/net/vmc.js`): encoder OSC lengkap (string padding, float
  big-endian, bundle + timetag), quaternion dari Euler, pengiriman UDP lewat
  `VmcBridge.kt` atau WebSocket fallback.
- **Stage builder** (`js/scene/stage_builder.js`): preset studio, void, room,
  concert; objek bertag `stage` sehingga bisa dibersihkan sekali panggil.
- **RAG lokal** (`js/ai/rag_local.js`): indeks TF-IDF di perangkat, chunking
  paragraf/kalimat, bonus tag, `context()` untuk prompt, persistensi aman
  saat kuota penuh.
- **Vision Agent** (`js/ai/vision_agent.js`): metrik frame (kecerahan,
  kontras, kepadatan tepi, warna dominan) → prompt LLM → aksi skill;
  toleran terhadap balasan JSON dalam code fence.
- **Spring bone** (`js/animation/spring_bone.js`): Verlet + constraint
  panjang, gravitasi/angin, tanpa mengotori undo.
- **Gesture recognition** (`js/tracking/gestures.js`): nod, shake, wave, talk,
  wink, smile, brow up, thumbs up, hand up; cooldown 900 ms.
- **Registry 43 skill** (`js/ai/llm_skills.js`) + panel **Skill Manager**
  (`js/ui/skill_manager.js`): pencarian, filter grup, toggle aktif, uji contoh.
- **MCP in-app 9 tool baru**: `stage.build`, `vmc.control`, `mixer.control`,
  `lipsync.speak`, `gesture.control`, `skills.list/run/manager`.
- **MCP stdio 27 tool**: `engine.execute_script`, `fs.read`, `fs.write`
  (dibatasi `VTF_FS_ROOT`), `skills.*`, `stage.*`, `anim.mixer`, `lipsync.text`.
- **Tool MCP `engine.execute_script` + `fs.read/write`** untuk agen mandiri.
- **Splash native** (`SplashActivity.kt`, `res/layout/activity_splash.xml`),
  **logo & ikon** prosedural (`tools/make_logo.py`, 512px + mipmap + feature
  graphic), tema `SplashTheme`.
- **Izin runtime ramah** (`PermissionGate.kt`): penjelasan sebelum dialog,
  kamera/mikrofon/berkas terpisah, penolakan tidak mematikan aplikasi.
- **`VmcBridge.kt`**: UDP DatagramSocket dengan cache socket & thread tunggal.
- **Rilis produksi**: R8 (`isMinifyEnabled`), `isShrinkResources`,
  `proguard-rules.pro`, template `keystore.properties.example`, ABI splits,
  `PRIVACY.md`, `catatan_release.md`, `instruksi_untuk_pengguna.md`.
- **CI GitHub Actions baru**: llama.cpp (pin commit) untuk dua ABI, cargo-ndk,
  audit simbol JNI `llvm-nm`, upload APK + mapping.

### Diubah

- `app_adapter.js` ditulis ulang: satu MeshInstance per entitas (tidak ada
  `addComponent` ganda), LRU mesh baker 24 entri, opacity reset ke
  `BLEND_NONE`, isolasi material per mesh, penanganan parent yang belum ada,
  dan rebuild penuh saat `onSceneLoaded` (undo/redo akurat).
- `scene.js`: bone/humanoid kini bertipe `bone`; `batch()` bersarang hanya
  membuka satu transaksi undo; kegagalan mengembalikan dokumen **dan** seleksi.
- `engine.js`: sandbox menolak `globalThis/window/process/require/eval/…`,
  ring buffer audit 200 entri, `evaluate(code, ctx, {dryRun})`,
  alias `engine.execute_script`.
- `material.js`: nilai NaN/Infinity tidak lagi merusak material.
- `history.js`: pemotongan stack tidak lagi menyisakan satu entri berlebih.
- `local_ai.js`: `plan()` mencoba registry skill lebih dulu, lalu NLU lama;
  system prompt menyertakan ringkasan skill.
- `face.js`: filter lerp 0.25 diganti One Euro; frame buram menahan pose
  terakhir, bukan melompat.
- Profil rilis Rust: `lto = "fat"`, `codegen-units = 1`, `opt-level = 3`;
  NEON via `.cargo/config.toml` (`+neon,+fp-armv8,+dotprod` untuk arm64).
  **Catatan:** `panic` rilis memakai `unwind`, bukan `abort`, karena JNI
  memakai `catch_unwind`; `panic="abort"` tersedia di profil
  `release-abort` untuk binari CLI.
- Gradle: `compileSdk 35`, `ndkVersion 27.2.12479018`, versi 2.1.0 (210),
  ABI splits, `buildFeatures.buildConfig`.

### Diperbaiki

- Mesh menumpuk saat rebuild berulang (kini satu MeshInstance + LRU).
- Material ikut berubah di objek lain saat mengedit satu objek.
- Transparansi tidak kembali ke opaque setelah opacity 1.0.
- Undo/redo setelah `onSceneLoaded` menghasilkan mesh ganda/hilang.
- Parent yang dibuat setelah child tidak terhubung (kini ditunda & diselesaikan).
- `batch()` bersarang mencatat dua entri undo untuk satu aksi.
- `history` menyisakan `limit+1` entri.
- Peringatan `alert()` di WebView Android (sudah diganti toast in-app sejak 2.0).



## [2.0.0] — 2026-12-13

Rilis "Studio": engine tunggal `vtf-engine/2`, lingkungan headless untuk agen,
LLM lokal native, dan pemolesan UI mobile.

### Ditambahkan

- **Engine portabel** `app/src/main/assets/js/engine/core/` (geometry, schema,
  scene, material, avatar, history, io, engine) yang berjalan di browser dan Node.
- **CLI headless** `tools/vtf-engine/src/cli.js` (`vtf`) dengan perintah
  `describe`, `scene.*`, `batch`, `eval`, `material.set`, `avatar.*`, `geo.*`,
  `history.*`, `io.*`, `export.obj`; stdout = payload, stderr = diagnostik.
- **Server MCP** `tools/vtf-engine/src/mcp_server.js` (`vtf-mcp`), JSON-RPC
  stdio, 17 tool termasuk `engine.evaluate`, `scene.batch_execute`, `palette.run`.
- **Command Palette sebagai tool MCP**: `palette.run` bisa membuka menu
  (Ctrl/Cmd+K) dan menjalankan aksi; chat mengenali "Buka menu perintah" dan
  "Buka pengaturan AI".
- **Primitif baru**: Cone, Torus, Plane, Rounded Box, UV Sphere, Humanoid Bone,
  Octahedral Bone — dengan flyout long-press 320 ms di toolbar.
- **Avatar dengan grup root tak terlihat** sehingga spin/pulse tidak merusak pose.
- **LLM lokal native Rust** (`native-engine/src/llm/`): `budget.rs` (anti-OOM),
  `core.rs` (prompt/konfigurasi/sanitasi), `model_file.rs` (deteksi GGUF vs
  safetensors dari magic bytes), `stub_backend`, `llama_backend` (FFI ke shim C),
  `jni_bridge` (satu pintu JSON), plus shim C `llm_shim/vtf_llm_shim.c`.
- **Kotlin `LocalLlmBridge`**: panggilan asinkron JS→Kotlin→Rust, impor model
  via SAF dengan progres streaming (bobot tidak pernah masuk JS), daftar/hapus
  model, info perangkat.
- **Panel AI lokal** (`js/ui/ai_models_ui.js`): impor `.gguf`, pratinjau anggaran
  RAM, slider `n_ctx`/`n_gpu_layers`/`max_tokens`/`temperature`, uji generasi.
- **Notifikasi in-app** `window.vtfNotify` menggantikan seluruh `alert()`.
- **Uji**: `tests/test_engine_geometry.js` (17), `tests/test_engine_core.js` (31),
  `tests/test_engine_headless.js` (18), `tests/test_ui_contract.js` (13),
  `tests/run_all.js` sebagai orkestrator.
- **Dokumentasi**: `AGENTS_GUIDE.md` (peta kode + 8 jebakan), README diperbarui.

### Diubah

- Penyimpanan & undo **disatukan** ke dokumen `vtf-engine/2`; `saveState()` kini
  menulis dokumen v2 dan `VtfEngine.history` memegang satu stack saja. Format
  ganda (array PlayCanvas + JSON baru) dihapus; migrasi otomatis dari berkas lama.
- `create.js`, `quick_avatar.js`, `history.js` menjadi pembungkus tipis di atas
  engine (adapter PlayCanvas tetap untuk rendering).
- `deck` UI: target sentuh minimum 44×44 px, animasi 60fps, panel chat di-clamp
  `visualViewport` agar tidak bisa digeser keluar layar.
- Build Rust: toolchain default naik ke Rust stable terbaru; `build.rs`
  mengompilasi shim hanya saat fitur `llm` aktif.

### Diperbaiki

- `alert()` yang tidak pernah tampil di WebView (tombol terasa mati).
- Adapter PlayCanvas: `root` hilang dari scope, material tidak ter-update
  setelah `material.set`.
- Winding segitiga terbalik pada cone, torus, cylinder, capsule, bone, rounded
  box, sphere (`windingFixed = 0`, 0 segitiga degenerate).
- `scene.batch_execute` tidak atomik dan tidak tercatat di undo.
- Animasi spin/pulse tidak berjalan karena tidak ada node induk.
- Diagnostik CLI bocor ke stdout sehingga `--json` gagal diparse.
- Parameter ekstrem (vertex/segmen/ring) tidak dibatasi sebelum build.
- Ekspresi hanya mencari objek terpilih, bukan seluruh scene.

### Catatan

- Target "binary ≤ 30 MB berisi llama.cpp + bobot model" tidak dapat dicapai:
  satu berkas bobot Q4 berukuran 1–4 GB. Binary tanpa bobot tetap kecil; bobot
  diimpor terpisah oleh pengguna. Backend nyata diaktifkan lewat fitur `llm`.
