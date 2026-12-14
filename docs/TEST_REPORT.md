# Laporan Verifikasi — VTuber Forge 2.1.0

Dijalankan pada 2026-12-13 di lingkungan Linux (2 core, 3 GB RAM) tanpa Android
SDK/Gradle. Semua angka di bawah adalah keluaran nyata dari perintah yang
tercantum, bukan perkiraan.

## 1. Uji JavaScript

```
node tests/run_all.js
```

| Berkas | Assertion | Status |
| --- | --- | --- |
| test_camera_pan_basis.js | 2 | ✅ |
| test_character_driver_cache.js | 6 | ✅ |
| test_dds_decoder.js | 7 | ✅ |
| test_engine_core.js | 31 | ✅ |
| test_engine_geometry.js | 17 | ✅ |
| test_engine_headless.js | 18 | ✅ |
| test_native_pick.js | 6 | ✅ |
| test_toolbar_shortcuts.js | 3 | ✅ |
| test_transform_scale_base.js | 2 | ✅ |
| test_ui_contract.js | 13 | ✅ |
| test_playcanvas_adapter.js | 8 | ✅ |
| test_vtuber_core.js | 26 | ✅ |
| test_llm_mcp_loop.js | 11 | ✅ |
| test_ai_extensions.js | 18 | ✅ |

**Hasil: 14/14 berkas, 170 assertion lulus.**

## 2. Uji Rust

```
cd native-engine && cargo test --lib
cd native-engine && cargo test --lib --features jni-bridge
```

**Hasil: 88 uji lulus** pada kedua konfigurasi (termasuk uji modul LLM:
budget anti-OOM, prompt builder, sanitasi keluaran, deteksi GGUF/safetensors,
dan protokol JSON JNI).

## 3. Cross-compile Android (NDK 27.2.12479018)

```
cargo ndk -t arm64-v8a -t armeabi-v7a -o ../app/src/main/jniLibs \
  build --release --features jni-bridge
```

| ABI | Berkas | Ukuran | Fitur |
| --- | --- | --- | --- |
| arm64-v8a | libplaycanvas_mali_gles3.so | 6.5 MB | `llm,jni-bridge` (llama.cpp statis) |
| arm64-v8a | libc++_shared.so | 1.8 MB | runtime C++ NDK |
| armeabi-v7a | libplaycanvas_mali_gles3.so | 1.2 MB | stub (dibangun di CI dengan `llm`) |

Simbol JNI `Java_com_onisonge_vtuberforge_LocalLlmBridge_nativeRequest` dan
`…_nativeVersion` terverifikasi ada (`llvm-nm -D`). Untuk build arm64 dengan
llama.cpp, `llvm-strings` menemukan simbol ggml/llama dan path
`/tmp/llama.cpp/src/models/*` sehingga terbukti pustaka LLM benar-benar
tertaut, bukan stub.

APK hasil build lokal: `app-arm64-v8a-release-unsigned.apk` 9.0 MB (berisi
kedua `.so` di atas) dan `app-armeabi-v7a-release-unsigned.apk` 1.4 MB tanpa
pustaka native — versi v7 dengan LLM dibangun oleh CI. Bobot model tetap
1–4 GB dan diimpor terpisah oleh pengguna.

## 4. Smoke test UI (Chromium 146, viewport 420×880 @2x)

```
node tools/screenshot.js
```

- `engineReady: true`
- Avatar `AvaRoot` dengan 10 bagian
- Batch atomik: 3 operasi, 1 entri undo (`pointer: 3`, 11 node)
- Undo berhasil
- `aiPanel.ok: true` (panel AI terbuka lewat tool MCP `ai.models`)
- `paletteTool.open: true` — 37 aksi, filter "avatar"
- **0 pageerror, 0 console.error**
- 7 screenshot: `docs/screenshots/01…07`

## 5. CLI & MCP

```
node tools/vtf-engine/src/cli.js geo check --json
```

`checked: 10, failed: 0, windingFixed: 0` — seluruh primitif punya winding
keluar dan tidak ada segitiga degenerate. stdout murni JSON (diuji oleh
`test_ui_contract.js`).

```
node tools/vtf-engine/src/mcp_server.js
```

- `initialize` → protokol `2025-06-18`
- `tools/list` → 17 tool
- `scene.create` dengan alias `type` → node `torus`, 1.036 segitiga untuk
  torus+box (statistik segitiga kini dihitung, sebelumnya selalu 0)
- `scene.create` kind tidak dikenal → error berisi daftar primitif valid
- `palette.run` "buat torus merah" → node torus warna merah
- `scene.inspect` tanpa target → ringkasan scene (tidak lagi melempar error)

## 6. Yang tidak dapat diverifikasi di sini

- **Build APK penuh**: butuh Android SDK 35 + Gradle; lingkungan ini tidak
  memilikinya. Tugas `./gradlew buildRustNdk` sudah disediakan dan memakai
  NDK yang sama dengan build yang berhasil di atas.
- **Inferensi llama.cpp nyata**: membutuhkan model 1–4 GB dan build llama.cpp.
  Fitur `llm` disediakan, tetapi tidak dijalankan di sini; jalur stub diuji
  penuh agar kontrak JS→Kotlin→Rust tetap terjaga.
- **Perilaku perangkat Mali/Adreno**: hanya bisa diuji di HP.
