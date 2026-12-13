# CHANGELOG

Semua perubahan penting dicatat di sini. Format mengikuti Keep a Changelog;
versi mengikuti SemVer.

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
