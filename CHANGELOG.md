# CHANGELOG

Semua perubahan penting dicatat di sini. Format mengikuti Keep a Changelog;
versi mengikuti SemVer.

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
