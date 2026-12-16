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
  js/ui/skill_manager.js          panel Skill Manager (cari/toggle/uji skill)
  js/scene/stage_builder.js       preset panggung (studio/void/room/concert)
  js/animation/mixer.js           animation mixer + layer prosedural
  js/animation/lip_sync.js        viseme teks + RMS audio
  js/tracking/one_euro.js         One Euro Filter + skor blur
  js/tracking/gestures.js         pengenal gestur (nod/wave/wink/…)
  js/tracking/face.js             MediaPipe + Kalidokit + filter anti-blur
  js/net/vmc.js                   encoder OSC/VMC (UDP lewat VmcBridge.kt)
  js/ai/mcp.js                    server MCP in-app (tool editor)
  js/ai/llm_skills.js             registry 43 skill NLU
  js/ai/local_ai.js               NLU chat + jembatan LLM
  js/ai/rag_local.js              RAG lokal (TF-IDF, tanpa server)
  js/ai/vision_agent.js           metrik frame -> prompt -> aksi skill
  js/animation/spring_bone.js     physics rambut/ekor (Verlet)
tools/vtf-engine/src/cli.js       CLI headless (vtf)
tools/vtf-engine/src/mcp_server.js server MCP stdio (vtf-mcp)
tools/screenshot.js               smoke test Chromium + screenshot
tests/                            semua uji Node
native-engine/src/llm/            LLM native Rust (budget, core, backend, JNI)
native-engine/src/llm/llama.rs    module root + Engine (registry sesi, switch model)
native-engine/src/llm/llama/      context | session | streaming | grammar | sampling | metrics
native-engine/llm_shim/           shim C++ di atas llama.cpp (sampler, KV, error)
native-engine/examples/           llm_matrix (matriks 6 model) + fa_bench (FA ON/OFF)
app/src/main/java/.../LocalLlmBridge.kt  JS -> Kotlin -> Rust
app/src/main/java/.../VmcBridge.kt       OSC/UDP dari WebView
app/src/main/java/.../SplashActivity.kt  splash native (bukan HTML)
app/src/main/java/.../PermissionGate.kt  izin runtime + penjelasan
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

## 3. Empat belas jebakan (dan cara menghindarinya)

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

### 9. `.so` kehilangan simbol JNI setelah LTO/strip

`strip = "symbols"` + `lto = "fat"` bisa menghapus simbol non-dinamis. Simbol
JNI harus tetap ada di `.dynsym`. Audit setiap build:

```bash
llvm-nm -D --defined-only app/src/main/jniLibs/arm64-v8a/libplaycanvas_mali_gles3.so \
  | grep Java_com_onisonge_vtuberforge
```

Kalau kosong: pastikan `#[no_mangle] pub extern "system"` dan nama paket Java
sama, lalu build dengan `--profile audit` (strip none).

### 10. llama.cpp berubah API

`llama_tokenize`, `llama_token_to_piece`, dan `llama_token_is_eog` sekarang
menerima `const llama_vocab*`, bukan `llama_model*`; `llama_kv_cache_clear`
diganti `llama_memory_clear(llama_get_memory(ctx), true)`. Semua itu
diisolasi di `llm_shim/vtf_llm_shim.c` — **jangan** panggil llama.cpp langsung
dari Rust. CI mem-pin commit llama.cpp (`LLAMA_CPP_COMMIT`).

### 11. LLM adalah modul, bukan crate terpisah

Permintaan awal menyebut `native-engine/llm/` sebagai crate. Di repo ini LLM
adalah **modul** `native-engine/src/llm/` di dalam crate
`playcanvas_mali_gles3`. Alasannya: simbol JNI pada crate dependensi bisa
hilang saat `cdylib` di-link (dead-code elimination), dan `cargo ndk` hanya
mengemas satu `.so`. Struktur modul menjaga simbol `Java_...` tetap di crate
yang sama dengan `#[no_mangle]`.

Catatan alat: `cargo-ndk` 4.x memakai `--platform 26`, bukan `-p 26` —
`-p` kini berarti nama paket dan menghasilkan panic "unknown package: 26".
Selain itu `libc++_shared.so` **tidak** disalin otomatis; ambil dari
`$NDK/toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/<triple>/`.

### 12. UDP tidak tersedia di WebView

`js/net/vmc.js` hanya membangun paket; pengiriman lewat
`VtfVmcBridge.send(host, port, base64)`. Jangan menambah `fetch`/WebSocket
sebagai jalur utama VMC — VMC wajib UDP.

### 13. Izin runtime bukan formalitas

Kamera/mikrofon diminta saat fitur dipakai, dengan `PermissionGate`. Menolak
izin tidak boleh membuat aplikasi keluar atau WebView putih: fitur terkait
nonaktif, sisanya tetap jalan.

### 14. Splash tidak boleh HTML

WebView cold start 400–900 ms. Splash native (`SplashActivity`) mencegah layar
hitam; jangan menggantinya dengan overlay HTML di `app.html`.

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
27 tool: `engine.describe`, `engine.evaluate`, `engine.execute_script`,
`scene.create`, `scene.batch_execute`, `scene.inspect`, `scene.remove`,
`material.set`, `avatar.create`, `avatar.expression`, `history.undo|redo`,
`palette.run`, `io.save`, `io.export_obj`, `geo.list`, `geo.check`,
`fs.read`, `fs.write` (dibatasi `VTF_FS_ROOT`), `skills.list`, `skills.run`,
`skills.plan`, `stage.build`, `stage.clear`, `anim.mixer`, `lipsync.text`.

`fs.write` menolak path di luar root (uji: `/tmp/escape.txt` → error).

Di dalam aplikasi, `js/ai/mcp.js` mengekspos tool yang sama ke chat.
Contoh: mengetik **"Buka menu perintah"** di chat memanggil `palette.run` dan
membuka Command Palette (Ctrl/Cmd+K di desktop).

## 6. AI lokal (Rust)

### 6.-1 Peta `llm/llama` (baru di 2.1.0)

```
llama.rs        Engine: load / session / switch_model / unload_all / status_json
llama/context   FFI ke vtf_llm_*, RuntimeConfig, multipart GGUF, chat template
llama/session   generate + generate_stream (trampolin C, catch_unwind per potongan)
llama/streaming CancelToken, GenOptions (stops, reuse_kv), ThinkSplitter, Segment
llama/grammar   GBNF: json_object_grammar, tool_call_grammar, validate (multi-baris)
llama/sampling  SamplerConfig (validate/clamp, tiny_model_profile), urutan chain
llama/metrics   Metrics (prompt/gen tok/s, TTFT), ThroughputMeter
```

Aturan yang tidak boleh dilanggar:

1. **Jangan menyalin bobot ke JS/Java.** Yang menyeberang batas hanya teks/JSON.
2. **Jangan memanggil `llama.cpp` langsung dari `jni_bridge`.** Semua lewat
   `llm::llama` supaya `catch_unwind` dan metrik tetap bekerja.
3. **Model hibrida (Falcon-H1) tidak boleh dipangkas KV-nya sebagian** —
   `seq_rm` parsial membuat decode berikutnya gagal. Lihat BH-37.
4. **`libc++_shared.so` wajib ikut `jniLibs/<abi>/`**, kalau tidak `dlopen`
   gagal di perangkat (BH-39).

### 6.0 Lapisan penalaran (JS) — baca sebelum menyentuh prompt

```
chat_popup ─► VtfLocalAi.chat
                └► VtfToolCall.execute        (native | forced + grammar + retry)
                     ├► VtfThinking             (off | auto | always, blok <think>)
                     ├► VtfEscalation.run       (0.7 → 0.3 → greedy → NLU)
                     ├► VtfLoopGuard            (n-gram, ekor, baris)
                     └► VtfOutputGuard          (repair → validate → coerce)
```

Kontrak penting:

1. **Grammar adalah sumber kebenaran format.** Kalau mengubah bentuk JSON tool
   call, ubah `grammarForTools()` DAN `parse()` dalam satu commit — keduanya
   harus sepakat, kalau tidak model akan "lulus grammar" tapi gagal divalidasi.
2. **Jangan menambah tool tanpa skema.** `parameters` dipakai untuk membangun
   GBNF (`strictArgs`) dan untuk koersi tipe. Tool tanpa `parameters` hanya
   bisa dipanggil di mode non-strict.
3. **`parse()` tidak boleh melempar.** Semua jalur gagal mengembalikan
   `{ok:false, errors:[...]}`, karena dipanggil di dalam loop retry.
4. **Thinking tidak boleh masuk jawaban.** Selalu lewat `VtfThinking.parse`
   atau `ThinkingStream`; `output_guard.splitThink` menangani teks mentah.
5. **Circuit breaker menyimpan alasan.** Saat menambah jalur gagal baru,
   panggil `breaker.recordFailure(reason)` agar UI bisa menjelaskan.
6. **Probe wajib sebelum rilis:** `node tools/probe_models.js --model <gguf>
   --cli <llama-cli>`; hasilnya JSON dan bisa dibandingkan antar model.

```
JS  window.VtfLlm.generate(text)        (js/ui/ai_models_ui.js)
 └► Kotlin LocalLlmBridge.call(json, id)
     └► JNI LocalLlmBridge.nativeRequest
         └► Rust llm::jni_bridge::handle_request
             └► budget.rs → core.rs → stub_backend | llama_backend
```

- Build default: backend **stub** (tanpa bobot), semua jalur tetap teruji.
- Dengan `--features llm`, backend asli memakai chat template model dan
  mengirim token per potongan (`generate_stream`); JNI membalas array
  `chunks` bila `"stream": true`.
- Backend nyata: `cargo build --release --features llm` dengan
  `VTF_LLAMA_CPP_DIR` dan `VTF_LLAMA_BUILD_DIR` menunjuk build llama.cpp.
- **Android + LLM (resep yang dipakai rilis 2.1.0-final):**

```bash
NDK=$ANDROID_NDK_HOME
# 1) llama.cpp statis untuk arm64
cmake -B llama.cpp/build-android-arm64 -S llama.cpp \
  -DCMAKE_TOOLCHAIN_FILE=$NDK/build/cmake/android.toolchain.cmake \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 \
  -DBUILD_SHARED_LIBS=OFF -DGGML_OPENMP=OFF -DLLAMA_CURL=OFF \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
  -DLLAMA_BUILD_SERVER=OFF -DCMAKE_BUILD_TYPE=Release
cmake --build llama.cpp/build-android-arm64 --target llama -j2

# 2) .so dengan shim + JNI
cd native-engine
VTF_LLAMA_CPP_DIR=$PWD/../llama.cpp \
VTF_LLAMA_BUILD_DIR=$PWD/../llama.cpp/build-android-arm64 \
cargo ndk -t arm64-v8a --platform 26 -o ../app/src/main/jniLibs \
  build --release --features llm,jni-bridge
```

- **armeabi-v7a wajib `-DGGML_LLAMAFILE=OFF`.** `llamafile/sgemm.cpp` memakai
  `vld1_f16` yang tidak ada di NEON 32-bit; tanpa flag itu build gagal.
- `.so` hasil resep ini 6,6 MB (arm64) / 4,7 MB (v7); tanpa `llm` hanya
  ~1,9 MB / 1,2 MB karena backend stub.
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
- Vision Agent **bukan** multimodal penuh: model GGUF teks tidak punya
  proyektor visual. Yang dikirim ke LLM adalah metrik frame (cahaya, kontras,
  tepi, warna dominan, kotak wajah), bukan piksel. Untuk multimodal sejati
  perlu `libmtmd` + `mmproj`, belum ditautkan.
- RAG lokal memakai TF-IDF, bukan embedding: cepat dan kecil, tapi tidak
  menangkap sinonim. Tambahkan tag saat memasukkan dokumen.

## 8. Sesi Bug Hunter 2.1.0 — aturan baru yang WAJIB dipatuhi

### 8.1 Jangan pernah membangun JNI tanpa `llm`

`native-engine/src/llm/mod.rs` memuat `compile_error!` bila fitur
`jni-bridge` aktif tanpa `llm` (dan tanpa `debug-stub`). Ini disengaja: `.so`
tanpa llama.cpp membuat panel AI menampilkan badge `stub` dan 0/5 probe gagal.

```bash
# benar
cargo ndk -t arm64-v8a -t armeabi-v7a -o ../app/src/main/jniLibs \
  build --release --features llm,jni-bridge

# hanya untuk unit test di mesin tanpa llama.cpp
cargo test --lib --features debug-stub,jni-bridge
```

### 8.2 llama.cpp statis harus PIC

Tautan ke `cdylib` memerlukan Position Independent Code. Tanpa
`-DCMAKE_POSITION_INDEPENDENT_CODE=ON`, penautan gagal dengan
`relocation R_X86_64_PC32 ... recompile with -fPIC`.

```bash
cmake -B llama.cpp/build-android-arm64 -S llama.cpp \
  -DCMAKE_TOOLCHAIN_FILE=$NDK/build/cmake/android.toolchain.cmake \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 \
  -DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
  -DGGML_OPENMP=OFF -DGGML_LLAMAFILE=OFF -DLLAMA_CURL=OFF \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=OFF
cmake --build llama.cpp/build-android-arm64 --target llama -j2
```

`--target llama` saja: target `llama-app` butuh `server-common.h` dan gagal
saat `LLAMA_BUILD_SERVER=OFF`. Untuk armeabi-v7a **wajib**
`-DGGML_LLAMAFILE=OFF` (tanpa `vld1_f16`).

### 8.3 Sebelum rilis: dua gerbang ini harus lulus

```bash
tools/check_arm_compat.sh          # ELF, hard-float, p_align 16 KB, simbol JNI, simbol llama, no x86
./gradlew assembleRelease          # verifyNativeLibs menolak .so hilang/kecil
apksigner verify --verbose app/build/outputs/apk/release/app-arm64-v8a-release.apk
```

`check_arm_compat.sh` memeriksa tabel simbol dinamis **dan** penuh: pada link
statis, simbol `llama_*` bersifat lokal sehingga `nm -D` kosong — itu normal,
bukan stub.

### 8.4 Kebijakan `.jar`

- `.jar` hasil build → `.gitignore` + `DELETE.md`, dibangun ulang oleh skrip.
- `.jar` dependensi runtime → `app/libs/`, asal-usul dicatat di sini.
- Tidak pernah menambal `.class`: `tools/build_jar.sh --decompile` →
  edit `.java` → `--build` → `--verify`.
- Satu-satunya `.jar` saat ini: `gradle/wrapper/gradle-wrapper.jar` (resmi).

### 8.5 Guardrails: gerbang kualitas wajib dipakai

Setiap keluaran model yang akan ditampilkan **wajib** melewati:

```js
const q = window.VtfOutputGuard.quality(text, { expect: 'text' }); // atau 'json'/'tool'
if (!q.ok) { /* retry ke q.action ('retry-terarah' | 'fallback-nlu') */ }
```

Alasannya nyata: SmolLM2-135M IQ1_S menghasilkan `");// <NAME>// 4.1.4.1.1.1`
— bukan JSON rusak, bukan loop, tetapi tidak berarti apa pun. Lihat
`tools/stress_model_c.js` dan `tests/test_output_guard_v2.js`.

### 8.6 Model Optimizer

- Backend: `gguf.rs`, `quantizer.rs`, `optimizer.rs` (fitur `llm`).
- JNI op: `model_meta`, `optimize_plan`, `optimize_model`, `list_variants`,
  `delete_variant`.
- UI: `js/ui/model_optimizer_ui.js` (`window.VtfModelOptimizer`), dipanggil dari
  `ai_models_ui.js` dan menu MCP `llm.optimize_model`.
- Batas: K-quant/I-quant **tidak** di-re-quantize di perangkat (butuh tabel
  ggml); permintaan itu dilaporkan sebagai `blocked_requant`, bukan gagal
  senyap. Varian selalu ditulis ke `filesDir/llm/optimized/`.

### 8.7 Test yang harus tetap hijau

| Perintah | Cakupan |
|---|---|
| `node tests/run_all.js` | 33 berkas / 533 assertion |
| `node tests/test_all_engines.js` | 24 engine |
| `node tests/test_gguf_compat.js` | 7 arsitektur + model nyata (bila ada) |
| `node tests/test_packaging_contract.js` | manifest, proguard, ikon, versi, stub |
| `PLAYWRIGHT_BROWSERS_PATH=… node tests/test_smoke_browser.js` | 19 pemeriksaan browser |
| `cargo test --lib` | 135 uji |
| `cargo clippy --all-targets -- -D warnings` | 0 warning |
