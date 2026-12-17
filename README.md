# VTuber Forge

Editor avatar Android offline yang mengutamakan perangkat seluler. Editor ini dibundel di dalam APK dan tidak memerlukan jaringan saat dijalankan.

> **Status: 2.1 "Forge" — siap rilis.** Mesin tunggal `vtf-engine/2`, LLM lokal
> asli (Rust + llama.cpp, streaming), face tracking anti-blur, lip-sync,
> VMC/OSC, stage builder, dan 43 skill NLU. Lihat
> [`catatan_release.md`](catatan_release.md) untuk ringkasan rilis dan
> [`instruksi_untuk_pengguna.md`](instruksi_untuk_pengguna.md) untuk panduan pakai.

## Yang baru di 2.2 (sesi ini)

- **Anti-AI design pass.** `DESIGN_RULES.md` (kontrak: 12 larangan keras, skala
  spasi 4/8/12/16/24/32, tangga z-index) + lapisan `css/studio.css` dengan font
  IBM Plex Sans/Mono + Space Grotesk yang dibundel lokal. Tidak ada radius >12px,
  tombol pill, glassmorphism, atau gradient dekoratif di komponen.
- **33 fitur yang sebelumnya hanya API sekarang punya UI.** `menu_features.js`
  (5 blok, 18 aksi) dan `inspector_extras.js` (15 section: Mesh Info, Modifier,
  Bone, Morph, Animation, Physics, Tag, Metadata, Batch, Measure, LOD, Collision,
  Light, Camera, Validator) benar-benar di-mount ke panel; tombol yang belum
  siap diberi label "Segera hadir" dan dinonaktifkan.
- **Toolbar atas berlabel.** Ikon tetap ada, tetapi setiap tombol punya teks
  pendek + tooltip in-app (`js/ui/tooltip.js`, long-press di layar sentuh) dan
  target sentuh ≥44 px.
- **Thinking UI + bahasa jawaban.** Chip `Think` di header chat (Off → Auto →
  Always), blok "Proses berpikir" yang bisa dilipat dengan perkiraan token, dan
  pemilih **Indonesia / English** yang disuntik ke system prompt serta disimpan
  di `localStorage`.
- **Avatar proporsi 1:6–1:7** dengan wajah lengkap (dagu, hidung, telinga, alis,
  kelopak, pupil+iris, mulut bersudut), rambut dua lapis (gloss + dalam), lima
  jari tersegmentasi, sepatu, 3 gaya rambut, 3 outfit, dan 10 blendshape
  (`Blink_L/R`, `Mouth_A/I/U/E/O`, `Smile`, `Brow_Up`, `Squint`).
- **Variasi primitif & bone benar-benar berbeda.** 8 grup × 4 varian dengan
  geometri berbeda (frustum sejati, belahan bola, tabung berongga, plane tiga
  orientasi, humanoid/backbone bone) — dikunci `tests/test_primitive_variants.js`.
- **Ketahanan model cacat.** `llm/llama/hardening.rs`: deteksi loop n-gram di
  tengah stream, eskalasi 0→3, fallback GBNF → sampling, repair JSON, dan buku
  besar failure rate per model. Audit 6 model cacat lewat
  `examples/llm_bad_matrix.rs` + `tests/test_bad_models_matrix.js`.

## Yang baru di 2.1.0 final

- **APK ter-sign benar-benar ada.** `app-arm64-v8a-release.apk` (4,25 MiB) dan
  `app-armeabi-v7a-release.apk` (4,04 MiB), skema v2+v3, sertifikat
  `C0:B1:…:A3:2E` (kunci baru). `.so` berisi llama.cpp statis: audit menemukan **5.044**
  (arm64) / **5.030** (armv7) simbol `llama_*`/`ggml_*`.
- **Modul LLM high-level baru**: `native-engine/src/llm/llama.rs` + submodul
  (`context`, `session`, `streaming`, `grammar`, `sampling`, `metrics`).
  `llama_backend.rs` sekarang adaptor tipis — API lama tidak berubah.
- **Matriks 6 model 0.1B Q1** (+2 model rusak): 5 dimuat & mengalir
  135–204 tok/s (CPU host), 2 ditolak dengan pesan jelas tanpa crash.
  Lihat `docs/model_matrix.json`.
- **Flash Attention terukur**: +11…12% gen tok/s pada SmolLM/Aclevo; model
  hibrida Falcon-H1 justru **wajib** FA ON (`docs/flash_attn_bench.json`).
- **Laporan serah-terima lengkap**: `HANDOFF.md`, `BUG_HUNT_LOG.md` (+14 bug
  baru: BH-33…BH-46), `RELEASE_BUILD_NOTES.md`.

## Yang baru di build 210 (sesi Bug Hunter)

- **Stub dihapus.** Build JNI tanpa `llm` kini **gagal kompilasi**; panel AI
  hanya punya dua status: native siap, atau error konkret + panduan. Panel
  menampilkan **Diagnostik native** (ABI, SDK, page size, `nativeLibraryDir`,
  daftar `.so` + ukuran, `nativeVersion`, pesan `UnsatisfiedLinkError`).
- **Packaging benar.** `extractNativeLibs` + `useLegacyPackaging`, ProGuard
  menjaga `native <methods>` dan seluruh paket aplikasi, task
  `verifyNativeLibs` membatalkan rilis tanpa `.so`, adaptive icon asli,
  `mipmap-*/dummy` dihapus.
- **Kompatibilitas ARM & GGUF.** `tools/check_arm_compat.sh` (hard-float,
  `p_align` 16 KB, simbol JNI, simbol `llama_`, larangan SSE/AVX);
  `tests/test_gguf_compat.js` (7 arsitektur, GGUF v1–v3, deteksi berkas
  terpotong, multi-part).
- **Model Optimizer.** Prune layer + re-quant (F16/Q8_0/Q4_0) dari UI,
  tersimpan sebagai `filesDir/llm/optimized/*.gguf`, dengan estimasi
  ukuran/RAM dan daftar varian.
- **Guardrails v2 + gerbang kualitas.** Model 0.1B yang menghasilkan
  "omong kosong simbolik" (bukan JSON rusak, bukan loop) sekarang ditolak dan
  di-retry/fallback. Stres nyata SmolLM2-135M IQ1_S: **80 % tertangani,
  0 crash**.
- **18 fitur Menu + 18 fitur Inspector**, avatar proporsi 6,5 kepala
  (tiga gaya rambut, tiga pakaian), Forced Vision v2, `BUG_HUNT_LOG.md`
  berisi 32 bug.

## Yang baru di 2.1

- **⚡ Flash Attention + KV cache terkuantisasi.** Panel *Pengaturan → AI lokal*
  kini punya sakelar Flash Attention (hemat 30–50% KV cache, wajib untuk
  V-cache Q8/Q4), pilihan KV FP16/Q8/Q4, slider GPU layers dengan indikator
  Vulkan/OpenCL, dan slider thread **big.LITTLE** (0 = hanya inti besar).
  Readout langsung: `Flash Attn: Aktif · KV: Q8_0 · GPU: 0/24 · Est RAM: 1.2 GB`.
- **Paksa Tool Calling.** Model tanpa format tool native (Gemma 3, Phi-3,
  SmolLM, TinyLlama) dipaksa memanggil tool lewat skema di system prompt +
  **GBNF grammar** sehingga keluarannya 100% JSON valid. Qwen/Llama 3.1/Mistral
  tetap memakai format native. Mode: Auto / Native / Forced.
- **Forced Thinking.** Model diminta menulis `<think>…</think>` lebih dulu,
  dengan anggaran token (slider 0–512). Blok pikir tampil sebagai panel
  collapsible "🧠 Proses Berpikir" di chat, tidak mengotori jawaban.
- **Guardrails Layer.** Auto-repair JSON, deteksi loop n-gram, tangga eskalasi
  4 level (0.7 → 0.3 → greedy → NLU), circuit breaker 3 kegagalan, profiler
  model dari metadata GGUF (Tiny/Small/Standard), kebersihan konteks (6 giliran,
  system prompt ≤40% n_ctx), dan penjaga stop sequence.
- **Optimasi 3 engine.** JS: object pool + cache geometri LRU 24 MB (slider
  60 Hz tidak lagi mengalokasi ~100 MB/detik). Rust GLES3: NEON `mat4_mul`,
  buffer skinning tanpa alokasi per draw, cache uniform, statistik batching.
  Rust LLM: mmap cepat, sampler lengkap, grammar, stop sequence, thread tuning.
- **LLM native sungguhan.** `stub_backend` tidak lagi dipakai saat fitur `llm`
  aktif: `llama_backend.rs` memuat GGUF lewat llama.cpp, memakai chat template
  bawaan model, sampler chain (top-k/top-p/min-p/temp/penalty), dan
  **streaming token** ke UI. `.so` menautkan `libllama.a` secara statis.
- **Face tracking anti-blur.** One Euro Filter adaptif per sumbu + hold-last
  pose saat frame buram (Laplacian variance), jadi kepala tidak "meleleh"
  ketika cahaya turun.
- **VTuber lengkap.** Animation mixer (cross-fade + layer prosedural napas/
  sway), lip-sync dari teks & RMS audio, VMC/OSC lewat UDP natives, stage
  builder 4 preset, gesture recognition (nod/shake/wave/wink/smile/…).
- **43 skill NLU** dengan registry, contoh ucapan, dan panel **Skill Manager**
  (cari, aktif/nonaktif, uji). MCP in-app dan MCP stdio sama-sama bisa
  memanggil skill.
- **Rilis produksi.** R8 + resource shrink, template signing, ABI splits,
  splash native, ikon adaptif, izin runtime dengan penjelasan, `PRIVACY.md`.
- **CI penuh.** GitHub Actions mengompilasi llama.cpp + Rust untuk
  `arm64-v8a` dan `armeabi-v7a`, mengaudit simbol JNI dengan `llvm-nm`,
  lalu membangun APK per ABI.

## Yang baru di 2.0

- **Satu engine, dua wajah.** `app/src/main/assets/js/engine/core/` berjalan di
  WebView *dan* di Node. UI hanya lapisan tipis di atas `window.VtfEngine`.
- **Headless untuk agen.** `tools/vtf-engine/src/cli.js` dan `mcp_server.js`
  membuat agen bisa `scene.create`, `material.set`, `avatar.expression`,
  `scene.batch_execute` tanpa membuka aplikasi.
- **Simpan/undo tunggal.** Semua state memakai dokumen `vtf-engine/2`; format
  lama dimigrasikan otomatis, tidak ada lagi dua jalur penyimpanan.
- **Command Palette = tool MCP.** Ketik "Buka menu perintah" di chat, palette
  terbuka; agen juga bisa memanggil `palette.run` langsung.
- **Primitif & bone lengkap.** Long-press 320 ms pada tombol Box/Bone membuka
  flyout: Cube, Rounded Box, UV Sphere, Cone, Torus, Plane, Cylinder, Capsule,
  Humanoid Bone, Octahedral Bone.
- **AI lokal native.** Impor `.gguf` di Pengaturan, inferensi berjalan di Rust
  (llama.cpp) lewat JNI; bobot tidak pernah masuk ke JavaScript dan RAM
  dihitung dulu supaya tidak OOM.
- **UI mobile dipoles.** Target sentuh 44×44 px, animasi 60fps, pop-up chat
  di-clamp dengan `visualViewport`, dan semua `alert()` diganti toast in-app.

## Tampilan

| Viewport + avatar | Flyout variasi 320 ms | AI lokal (Rust) |
| --- | --- | --- |
| ![viewport](docs/screenshots/01-viewport-avatar.png) | ![flyout](docs/screenshots/04-primitive-flyout.png) | ![ai](docs/screenshots/06-ai-models.png) |

Screenshot dihasilkan otomatis oleh `node tools/screenshot.js` di Chromium
(viewport 420×880 @2x) dan sekaligus menjadi smoke test: gagal bila ada
`pageerror`, `console.error`, atau engine tidak siap.

## Mulai cepat (tanpa Android)

```bash
npm install                                  # playwright-core (untuk screenshot)
node tests/run_all.js                       # seluruh uji JS
node tools/vtf-engine/src/cli.js describe --json
node tools/vtf-engine/src/cli.js avatar create --json
node tools/vtf-engine/src/cli.js avatar expression happy --json
```

Build pustaka native (butuh NDK 27.2.12479018 + Rust):

```bash
export ANDROID_NDK_HOME=$HOME/Android/Sdk/ndk/27.2.12479018
rustup target add aarch64-linux-android armv7-linux-androideabi
cargo install cargo-ndk

cd native-engine && cargo test --lib        # 167 uji Rust (stub backend)
cd .. && ./gradlew buildRustNdk             # .so arm64-v8a + armeabi-v7a
```

Untuk LLM asli, bangun llama.cpp statis lalu arahkan build.rs:

```bash
git clone https://github.com/ggerganov/llama.cpp /tmp/llama.cpp
cmake -S /tmp/llama.cpp -B /tmp/llama.cpp/build -DBUILD_SHARED_LIBS=OFF \
      -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=OFF
cmake --build /tmp/llama.cpp/build -j --target llama

cd native-engine
VTF_LLAMA_CPP_DIR=/tmp/llama.cpp VTF_LLAMA_BUILD_DIR=/tmp/llama.cpp/build \
  cargo build --release --features llm,jni-bridge
```

Untuk Android, bangun llama.cpp dengan toolchain NDK (PIC, OpenMP mati)
supaya bisa ditautkan statis:

```bash
export ANDROID_NDK_HOME=$HOME/Android/Sdk/ndk/27.2.12479018
cmake -S /tmp/llama.cpp -B /tmp/llama-arm64 \
  -DCMAKE_TOOLCHAIN_FILE=$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=26 \
  -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DGGML_OPENMP=OFF \
  -DBUILD_SHARED_LIBS=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF
cmake --build /tmp/llama-arm64 -j1 --target llama

cd native-engine
VTF_LLAMA_CPP_DIR=/tmp/llama.cpp VTF_LLAMA_BUILD_DIR=/tmp/llama-arm64 \
  cargo ndk -t arm64-v8a --platform 26 -o ../app/src/main/jniLibs \
  build --release --features llm,jni-bridge
```

`cargo-ndk` 4.x memakai `--platform`, bukan `-p` (itu nama paket). Hasil
lokal: `.so` 6.5 MB, llama.cpp tertaut; salin juga `libc++_shared.so` dari
NDK ke `jniLibs/arm64-v8a/`. Tambahkan `-t armeabi-v7a` (dan build llama.cpp
untuk ABI itu) untuk perangkat 32-bit — atau biarkan CI
(`.github/workflows/android.yml`) yang melakukannya untuk kedua ABI.

## Fitur Utama

- Editor anatomi per-bagian parametrik: tinggi, lebar, kedalaman, volume, pembentukan otot/jaringan lunak, tag wilayah, dan kontrol reset
- Anatomi dasar yang dapat diedit secara detail: dada, payudara, panggul, leher, kepala, telinga, mata, hidung, mulut, rambut, lengan atas/bawah, tangan, jari-jari, paha, betis, kaki, dan jari kaki
- Viewport 3D WebGL dengan orbit/zoom sentuh dan pemilihan ketuk
- Bagian avatar prosedural dan primitif (cube, sphere, cylinder, capsule)
- Transformasi objek dan kontrol material (warna, gloss, metalness)
- Mode verteks dengan pengeditan per-verteks (maks 5000 vertex)
- Hierarki tulang / status target IK dan kontrol ekspresi
- Status garis waktu/keyframe
- Penyimpanan otomatis offline ke penyimpanan lokal perangkat
- Undo/Redo dengan stack management
- ASTC texture optimization untuk Mali GPU (otomatis saat import)
- Intent handler untuk membuka file GLB/VRM langsung dari file manager

## Morph Lab (baru)

Bagian "Morph Lab" di panel kiri bekerja untuk semua model, bukan hanya VRM:

- **Scan Morph** — mencari semua morph target / blendshape di setiap mesh (bukan hanya mesh pertama), termasuk skinned mesh dan multi-material.
- **Buat Shape Wajah** — membuat 6 shape prosedural dari sebaran vertex kepala tanpa perlu blendshape dari file: Blink L, Blink R, Mouth A, Smile, Brow Up, Squint. Posisi mata/mulut/alis dihitung dari rasio bounding box lokal, jadi tetap masuk akal untuk proporsi kepala apa pun.
- **Ekstrak ke Objek** — "membekukan" seluruh deformasi aktif (bobot morph GPU + shape prosedural) menjadi objek statis baru yang siap diekspor ke OBJ/GLB.
- **Ekstrak Shape Tertentu** — pilih satu shape di dropdown, lalu bekukan shape itu saja pada bobot 1.0.
- **Simpan/Impor Profil** — `.json` berisi daftar slot dan delta shape; bisa dipakai ulang di model lain yang punya topologi sama.
- **Preset** — ekspresi kustom tersimpan di `localStorage` (`vtf.morph.presets.v1`) dan bertahan setelah app ditutup.

## Avatar Dasar & Layar Kosong

- Saat belum ada objek, muncul kartu sambutan: **Buat avatar dasar**, **Import model**, atau **Objek primitif**. Kartu hilang sendiri begitu scene terisi dan bisa ditutup permanen.
- Avatar dasar dibuat penuh dari primitif + kepala UV-sphere kustom (dagu menyempit, tonjolan hidung), lengkap dengan mata, iris, pupil, alis, mulut, rambut, leher, badan, lengan, dan kaki. Mata & mulut diberi tag sehingga Auto-Blink dan Anim Mouth langsung bekerja.

## Perbaikan penting

- **Import file benar-benar berfungsi**: `js/io/import.js` sebelumnya berhenti saat dieksekusi karena memanggil `importDdsFile` yang tidak ada, sehingga seluruh handler import (dan intent "buka file GLB" dari file manager) tidak pernah terpasang.
- **Pembacaan mesh di PlayCanvas 2.x**: `getPositions/getNormals/getUvs/getIndices` rusak di bundel 2.24.4. `js/core/mesh_io.js` membaca langsung dari vertex/index buffer dan menambal API yang hilang, sehingga Export OBJ, Smooth Mesh, Split Connected, Split Material, dan Edit Vertex kembali hidup.
- **Import tekstur**: PNG/JPG/WEBP/DDS sekarang diterapkan ke material terpilih (sebelumnya diam saja).
- **Status anatomi** tidak lagi menimpa pesan status utama saat mode anatomi mati.
- **Fokus kamera** menghitung ukuran objek dan menyesuaikan jarak kamera, plus memberi konfirmasi status.
- **Ekspresi kustom** bisa dihapus satu per satu dan tidak hilang setelah reload.


## Editor Anatomi

- Kontrol parametrik per bagian tubuh
- Transformasi posisi, rotasi, dan scale dengan slider + number input
- Grid snap untuk presisi penempatan
- Mirror X untuk simetri
- Center untuk reset posisi
- Smooth mesh dengan algoritma Laplacian (maks 20k vertex)
- Split Parts untuk memisahkan mesh berdasarkan connected components
- Split Material untuk memisahkan mesh berdasarkan material berbeda

## Mode Editing

- Mode Object: transformasi objek (posisi/rotasi/scale)
- Mode Vertex: pengeditan per-vertex dengan slider X/Y/Z
- Mode Bone: rotasi bone individual untuk model skinned
- Reset Bone dan Reset All untuk kembali ke bind pose
- Duplicate, Delete, dan operasi objek lainnya
- New Scene untuk menghapus semua objek

## Animasi & Tracking

- Auto-Spin, Idle Pulse, dan Spring Wobble procedural
- Animation Clip playback (Play/Pause/Stop) dari model import
- Character Driver dengan fitur:
  - Auto-Blink (kedipan mata natural)
  - Breathing (gerakan napas pada spine/chest)
  - Idle Sway (goyangan badan halus)
  - Head Bob (anggukan kepala natural)
  - Walk Cycle (animasi jalan procedural)
  - Reset Pose dan Detach
- Face Tracking dengan MediaPipe + Kalidokit
- Blendshape/Morph Targets dengan slider per-morph
- Expression Presets: neutral, smile, laugh, surprise, angry, sad, wink, shock, happy, cool, love
- Custom Expression save/load ke localStorage
- Intensity control untuk expression

## Import & Export

- Import biner GLB/VRM untuk geometri mesh
- Import via file picker atau intent Android
- Export OBJ dengan vertex/UV/normal
- Export GLB (biner glTF)
- Export VRM 1.0 dengan metadata humanoid, ekspresi, metadata orang-pertama/lihat-dan ekstensi spring-bone
- Screenshot viewport ke PNG
- Save/Load scene ke `.vforge.json`
- Save Debug Log untuk troubleshooting

## Build APK

- GitHub Actions membangun `app-debug.apk` saat push atau dispatch manual
- Alur kerja ini menginstal Android SDK 35 dan Gradle 8.10
- APK diunggah sebagai artifact `vtuber-forge-debug-apk`
- Target SDK 35 (Android 15)
- Min SDK 26 (Android 8.0 Oreo)
- ABI filter: arm64-v8a dan armeabi-v7a (Rust di-build untuk kedua ABI)
- CI menjalankan `node tests/run_all.js` (engine, geometri, headless, kontrak UI), `cargo test --lib`, dan smoke test Chromium
- Java 17 dan Kotlin 2.0.21

**Build lokal dengan LLM sungguhan** (yang dipakai APK 2.1.0-final):

```bash
./gradlew assembleRelease        # memakai .so yang ada di jniLibs/
```

`.so` dengan llama.cpp statis dibuat lewat NDK — resep lengkap ada di
`AGENTS_GUIDE.md` §6, termasuk `-DGGML_LLAMAFILE=OFF` yang wajib untuk
armeabi-v7a. Tanpa langkah itu, `.so` default memakai backend *stub*.

## Native Engine (Demo Rust GLES3)

Tombol switch engine membuka `NativeActivity` native (`libplaycanvas_mali_gles3.so`); ini mode demo terpisah dari editor WebView, bukan sesi edit yang tersinkron.

- Model dibaca dari `filesDir/model.bin` (fallback `model.vrm`, `model.glb`); parser `gltf` mendeteksi format dari magic bytes, sehingga ekstensi berkas tidak menentukan keberhasilan muat.
- Salin otomatis ke `filesDir/model.bin` terjadi saat model dibuka lewat intent Android maupun pemilih file di editor, untuk berkas `.vrm`, `.glb`, atau `.gltf`.
- Seluruh primitive/mesh model dirender; skin matrix `world × inverse bind pose` dihitung ulang setiap frame pada mesh berskeleton.
- Batas demo: tekstur/MToon, ekspresi VRM, spring bone, dan animasi morf belum diputar di sisi Rust; perubahan pose/objek di editor WebView tidak ikut ke native engine. Tidak ada jalur komunikasi JS↔Rust selain berkas model di `filesDir`.

## Runtime

- Tidak ada CDN, server web, akun, atau koneksi jaringan yang diperlukan oleh editor
- WebView dengan hardware acceleration
- Large heap enabled untuk model besar
- Render process gone handler untuk crash recovery
- Trim memory handler untuk low memory condition
- Cache cleanup otomatis untuk file intent lama (>24 jam)
- File download ke folder Downloads dengan timestamp

## Catatan Penting tentang Format

- Ekspor VRM dihasilkan secara lokal sebagai biner glTF VRM 1.0 dengan metadata humanoid
- Aset VRM kompleks yang dibuat secara eksternal mungkin berisi data skinning, morph, tekstur, MToon, dan spring yang belum dipertahankan oleh editor ringan ini saat impor bolak-balik
- Model skinned tidak bisa di-duplicate, di-save ke JSON, atau di-undo/redo (batasan engine)
- Mesh Draco compressed tidak didukung untuk edit vertex
- File JSON hanya menyimpan bentuk/warna, tekstur gambar akan hilang (menjadi warna solid)
- Split Parts tidak mendukung skinned mesh (hanya mesh statis)

## Arsitektur Engine & Headless

```
UI (DOM)  ─►  window.VtfApi / VtfEngine  ─►  core/*.js  ─►  adapter PlayCanvas
CLI / MCP ─►  tools/vtf-engine/src      ─►  core/*.js  ─►  adapter null
```

- Dokumen scene: `vtf-engine/2` (`nodes[]`, `materials[]`, `meta`). Node grup
  (`type: "group"`) tidak punya mesh; avatar memakai `AvatarRoot-<id>` tak terlihat.
- `scene.batch_execute` atomik: `silent()` → operasi → satu entri undo →
  `restoreRaw` bila gagal.
- Batas build: 65.532 vertex, 131.072 segitiga, `MAX_SEG` 128, `MAX_RING` 96.
  Parameter di-clamp sebelum build, bukan setelah.
- CLI: stdout hanya payload (`--json`), diagnostik ke stderr, exit 0/1/2.
- 17 tool MCP di server stdio, termasuk `engine.evaluate`, `scene.batch_execute`,
  `palette.run`; protokol `2025-06-18`.

## AI Lokal (native Rust)

- Panel: **Pengaturan → AI lokal** (atau chat: "buka pengaturan AI").
- **Performa:** Flash Attention, KV cache Q8/Q4, GPU layers, dan thread
  big.LITTLE diatur di seksi **⚡ Performa LLM**; nilainya disimpan di
  `localStorage` lalu dikirim sebagai bagian `LlmConfig` saat `load()`
  (`flash_attn`, `type_k`, `type_v`, `n_threads`, `n_gpu_layers`).
- **Tool call:** mode Auto memilih *native* (Qwen/Llama 3.1/Mistral/Functionary)
  atau *forced* (Gemma/Phi/SmolLM) berdasarkan nama berkas + chat template.
  Untuk model yang keras kepala, "Forced" + grammar GBNF menjamin JSON valid.
- **Guardrails:** panel 🛡️ menampilkan kesehatan 🟢🟡🔴, sakelar *Guardrails
  Strict*, temperature/repetition penalty/maks retry, serta tombol **Uji Model**
  (5 probe: sapaan, JSON, tool, argumen numerik, ketahanan loop).
- Impor `.gguf` lewat pemilih berkas Android; Kotlin menyalin dengan streaming
  ke `filesDir/models/` — bobot tidak pernah melewati JS.
- Sebelum memuat, `budget.rs` menghitung `file + KV cache + scratch` terhadap
  RAM tersedia (55% dari RAM bebas). Bila tidak muat: `n_ctx` diturunkan, lalu
  `n_gpu_layers`, terakhir ditolak dengan saran kuantisasi.
- Backend default = **stub** (tanpa bobot) agar seluruh jalur tetap bisa diuji.
  Backend nyata diaktifkan dengan fitur `llm` + llama.cpp terbuild.
- `.safetensors` dideteksi dari magic bytes, tetapi inferensi memerlukan konversi
  ke GGUF (`convert_hf_to_gguf.py`).
- Catatan jujur: target "≤30 MB berisi llama.cpp + bobot" tidak mungkin — satu
  berkas bobot Q4 saja 1–4 GB. Binary tanpa bobot tetap kecil.

## Uji & Verifikasi

| Perintah | Cakupan |
| --- | --- |
| `node tests/run_all.js` | **33 berkas uji / 533 assertion**: engine, geometri, headless, kontrak UI & packaging, guardrails v2, retry policy, GGUF compat, forced tool/thinking, vision, optimizer, menu & inspector |
| `node tools/probe_models.js --model …gguf` | uji model GGUF sungguhan lewat `llama-cli` (tool call, grammar, thinking, repair, loop) |
| `node tools/vtf-engine/src/cli.js geo check` | winding & degenerasi semua primitif |
| `cargo test --lib` (di `native-engine/`) | **167 uji Rust** (183 dengan `--features llm`): budget/prompt/JNI JSON, GGUF reader/writer, quantizer, optimizer, performance_guard, SIMD, skin scratch, tuning CPU |
| `node tools/screenshot.js` | smoke test Chromium + screenshot ke `docs/screenshots/` |

## Penjelasan Folder

- `.github/workflows/` — konfigurasi GitHub Actions untuk build APK otomatis
- `app/src/main/java/` — kode Kotlin untuk Android native (WebView host + JS bridge)
- `native-engine/` — Rust GLES3 demo engine (parser glTF, physics spring, skinning, backend Mali)
- `app/src/main/assets/` — file HTML, CSS, dan JavaScript editor
- `app/src/main/assets/js/core/` — konfigurasi, debug logging, dan inisialisasi aplikasi
- `app/src/main/assets/js/camera/` — kontrol kamera orbit, zoom, dan raycast
- `app/src/main/assets/js/entities/` — pembuatan, seleksi, operasi, dan split objek
- `app/src/main/assets/js/editing/` — mode edit vertex, bone, dan smooth mesh
- `app/src/main/assets/js/animation/` — character driver untuk animasi procedural
- `app/src/main/assets/js/io/` — import GLB/VRM, export OBJ/VRM, save/load JSON, jembatan `nativeFilePicked` ke pipeline import
- `app/src/main/assets/js/scene/` — serialisasi scene (placeholder)
- `app/src/main/assets/js/tracking/` — face tracking dengan MediaPipe
- `app/src/main/assets/js/ui/` — toolbar bindings dan expression presets
- `app/src/main/res/values/` — string resources dan theme styling Android
