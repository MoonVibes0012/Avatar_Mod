# AGENTS_GUIDE — VTuber Forge

Peta kode untuk agen AI dan pengembang. Baca ini dulu sebelum menyentuh apa pun.
Tujuan arsitektur: **satu logika engine, dua wajah** (WebView UI dan terminal headless),
supaya agen bisa menguji tanpa membuka aplikasi.

---

## 1. Aturan main

1. **Engine adalah satu-satunya sumber kebenaran.** Jangan menyimpan state scene di
   variabel UI. Semua perubahan lewat `window.VtfEngine` (browser) atau CLI/MCP.
2. **Jangan menambah format simpan baru.** Hanya `vtf-engine/2` (`app/src/main/assets/js/engine/core/schema.js`).
3. **Jangan memanggil `alert()`.** Pakai `window.vtfNotify(msg)` (didefinisikan di `app.html`,
   memakai toast in-app; WebView Android tidak menampilkan dialog `alert`).
4. **Semua perubahan scene harus bisa di-undo.** Bungkus dengan `VtfEngine.batch()` atau
   `saveState(label)`; satu aksi = satu entri undo.
5. **Diagnostik ke stderr, payload ke stdout.** CLI `--json` harus tetap bisa diparse.
6. **Bobot model AI tidak boleh lewat JS.** JS ↔ Kotlin ↔ Rust hanya teks/JSON.
7. Setelah mengubah kode: `node tests/run_all.js` dan (bila menyentuh Rust)
   `cargo test --lib` di `native-engine/`.

---

## 2. Peta kode

```
app/src/main/assets/
  app.html                        urutan pemuatan skrip (penting!)
  css/style.css                   tema studio + target sentuh 44px + panel AI
  js/engine/core/                 MESIN PORTABEL (UMD: Node + browser)
    geometry.js                   generator primitif + batas + auto winding
    schema.js                     dokumen vtf-engine/2, migrasi, validasi
    scene.js                      SceneGraph, batch atomik, silent, stats
    material.js                   material.set
    avatar.js                     avatar dasar, root tak terlihat, ekspresi
    history.js                    satu stack undo berisi dokumen v2
    io.js                         serialize/parse/exportOBJ/exportMTL
    engine.js                     createEngine, evaluate(), describe()
    adapters/null.js              adapter headless (tanpa render)
  js/engine/app_adapter.js        adapter PlayCanvas (mesh, material, root)
  js/engine/save_bridge.js        VtfSave: entity PlayCanvas <-> node v2
  js/engine/boot.js               membuat window.VtfEngine + window.VtfApi
  js/entities/create.js           pembuatan objek lewat engine
  js/entities/quick_avatar.js     avatar cepat (root grup tak terlihat)
  js/io/history.js                saveState / undo / redo (delegasi ke engine)
  js/ui/create_flyout.js          long-press 320ms, varian primitif/bone
  js/ui/ai_models_ui.js           panel AI lokal (impor .gguf, budget, uji)
  js/ai/mcp.js                    server MCP in-app (tool editor)
  js/ai/local_ai.js               NLU chat + jembatan LLM
tools/vtf-engine/src/cli.js       CLI headless (vtf)
tools/vtf-engine/src/mcp_server.js server MCP stdio (vtf-mcp)
tools/screenshot.js               smoke test Chromium + screenshot
tests/                            semua uji Node
native-engine/src/llm/            LLM native Rust (budget, core, backend, JNI)
native-engine/llm_shim/           shim C tipis di atas llama.cpp
app/src/main/java/.../LocalLlmBridge.kt  JS -> Kotlin -> Rust
```

### Alur data

```
UI (DOM) ──► window.VtfApi / VtfEngine ──► core/*.js ──► adapter (PlayCanvas | null)
                                                     └──► history (dokumen v2)
CLI/MCP ──► tools/vtf-engine/src ──► require core/*.js (salinan yang sama)
Chat ──► local_ai.js ──► mcp.js (tool) ──► VtfApi
AI native ──► VtfLlm (JS) ──► VtfLocalLlm (Kotlin) ──► JNI ──► Rust ──► llama.cpp
```

---

## 3. Delapan jebakan (dan cara menghindarinya)

Ini bukan teori: semuanya pernah menjadi bug nyata di repo ini.

### 1. `alert()` tidak muncul di WebView
`MainActivity.createWebChromeClient()` tidak menyediakan `onJsAlert`, jadi `alert()`
kembali tanpa dialog dan tombol terasa mati. **Jangan pakai `alert`.** Gunakan
`window.vtfNotify(msg)`; kalau dipanggil sebelum `VtfMotion` siap, pesan diantre dulu.

### 2. Adapter PlayCanvas kehilangan `root` dan material basi
Di `app_adapter.js`, selalu ambil `this.app.root` (bukan `app.root` dari scope lain).
Setelah `material.set`, panggil `mat.update()` **dan** pasang ulang
`meshInstance.material` — PlayCanvas 2.x tidak selalu menyegarkan material di
mesh instance yang sudah ada.

### 3. Winding segitiga terbalik = objek hitam/tembus pandang
Primitif yang dibangun dari grid (torus, capsule, sphere, cone, cylinder, bone,
roundedBox) mudah terbalik. Aturan di `geometry.js`: setiap quad ditulis
`quad(a, d, c, b)` untuk permukaan luar, dan basis face harus right-handed
(`v = n × u`). Setelah menambah primitif, jalankan
`node tools/vtf-engine/src/cli.js geo check` — `windingFixed` harus 0.

### 4. Batch tidak atomik
`scene.batch_execute` harus: `engine.silent()` → jalankan operasi → satu
`pushUndo` → `restoreRaw` bila ada error. Jangan commit snapshot **sebelum**
perubahan (bug lama: history mendeteksi state "sama" lalu tidak mencatat apa pun).

### 5. Animasi tidak jalan karena tidak ada grup root
Spin/pulse butuh node induk yang bisa diputar tanpa merusak pose tiap bagian.
Avatar dibuat dengan grup `AvatarRoot-<id>` **tak terlihat** (`enabled:false`,
tanpa render component) yang membawahi semua bagian.

### 6. Diagnostik CLI mencemari stdout
`--json` hanya boleh berisi payload. Semua log, peringatan, dan progres ke
`stderr`. Kalau menambah `console.log` di CLI, pastikan itu benar-benar payload.

### 7. Parameter ekstrem membekukan HP
`MAX_VERTICES 65532`, `MAX_TRIANGLES 131072`, `MAX_SEG 128`, `MAX_RING 96`,
`MAX_GRID 128`, `MAX_TORUS_SEG 128`, `MAX_TORUS_RING 64`, `MAX_ROUNDED_SEG 24`.
Clamp **sebelum** build, dan tolak angka non-finite (fallback ke default).

### 8. Ekspresi hanya mencari objek terpilih
`avatar.expression` harus memindai **seluruh scene** (`scene.nodes`), bukan
`selection`. Kanal yang tidak ditemukan dikembalikan di `missing` + `warning`,
jangan diam-diam sukses.

---

## 4. Bekerja lewat terminal (headless)

```bash
# ringkasan mesin
node tools/vtf-engine/src/cli.js describe --json

# buat scene + objek, lalu periksa
node tools/vtf-engine/src/cli.js scene create box --name Kucing --json
node tools/vtf-engine/src/cli.js scene list --json
node tools/vtf-engine/src/cli.js avatar create --json
node tools/vtf-engine/src/cli.js avatar expression happy --json

# batch atomik (satu undo)
node tools/vtf-engine/src/cli.js batch --ops '[{"op":"scene.create","type":"torus"},{"op":"material.set","color":"#22d3ee"}]' --json

# simpan / muat sesi
node tools/vtf-engine/src/cli.js io save --out /tmp/scene.vforge.json --json
node tools/vtf-engine/src/cli.js --session /tmp/s.json scene create cone --json
```

Aturan keluaran: **stdout = payload JSON**, **stderr = `[vtf] …` diagnostik**,
exit code `0` sukses / `1` error operasi / `2` argumen salah.

## 5. Bekerja lewat MCP

```bash
node tools/vtf-engine/src/mcp_server.js --session /tmp/s.json
```

JSON-RPC per baris di stdio, protokol `2025-06-18`. Tool utama:
`engine.describe`, `engine.evaluate`, `scene.create`, `scene.batch_execute`,
`scene.inspect`, `scene.remove`, `material.set`, `avatar.create`,
`avatar.expression`, `history.undo|redo`, `palette.run`, `io.save`,
`io.export_obj`, `geo.list`, `geo.check`.

Di dalam aplikasi, `js/ai/mcp.js` mengekspos tool yang sama ke chat.
Contoh: mengetik **"Buka menu perintah"** di chat memanggil `palette.run` dan
membuka Command Palette (Ctrl/Cmd+K di desktop).

## 6. AI lokal (Rust)

```
JS  window.VtfLlm.generate(text)        (js/ui/ai_models_ui.js)
 └► Kotlin LocalLlmBridge.call(json, id)
     └► JNI LocalLlmBridge.nativeRequest
         └► Rust llm::jni_bridge::handle_request
             └► budget.rs → core.rs → stub_backend | llama_backend
```

- Build default: backend **stub** (tanpa bobot), semua jalur tetap teruji.
- Backend nyata: `cargo build --release --features llm` dengan
  `VTF_LLAMA_CPP_DIR` dan `VTF_LLAMA_BUILD_DIR` menunjuk build llama.cpp.
- `budget.rs` menolak model yang tidak muat **sebelum** memuat, dan menurunkan
  `n_ctx` lalu `n_gpu_layers` bila perlu.
- Format: `.gguf` bisa langsung; `.safetensors` hanya dideteksi — konversi ke
  GGUF lebih dulu (`convert_hf_to_gguf.py`).

## 7. Batasan yang harus diketahui

- Target "pustaka ≤ 30 MB berisi llama.cpp + bobot" **tidak mungkin**: satu
  berkas bobot Q4 saja 1–4 GB. Yang bisa dicapai: pustaka tanpa bobot tetap
  kecil (stub ~1 MB; dengan llama.cpp statis puluhan MB tergantung ABI), dan
  bobot diunduh/diimpor terpisah oleh pengguna.
- Build APK penuh butuh Android SDK + NDK; di lingkungan tanpa SDK hanya
  `cargo test`, uji Node, dan screenshot Chromium yang bisa dijalankan.
- Skinned mesh belum bisa di-undo/redo per-vertex (batasan engine lama).
