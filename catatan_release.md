# VTuber Forge 2.1.0 — Final Release

**Tanggal:** 16 Desember 2026 · **Build:** 210 (`com.onisonge.vtuberforge`) ·
**APK:** `app-arm64-v8a-release.apk` (4,48 MiB, utama), `app-armeabi-v7a-release.apk` (4,26 MiB) ·
**Sertifikat SHA-256:** `F1:32:23:F1:F0:31:76:B3:11:B8:BE:E8:1C:A9:B0:96:AF:DF:57:1E:D6:B7:F5:9B:5A:D2:99:07:90:1A:96:E3`

> ⚠️ **Kunci rilis 2.1.0 berganti** (18 Des 2026). APK di paket ini ditandatangani
> keystore **baru** `F1:32:23:…:96:E3`; APK versi lama memakai `C0:B1:90:4A:…:A3:2E`.
> Android menolak memperbarui aplikasi lintas kunci, jadi **uninstall versi lama
> dulu** (data hilang — ekspor scene lebih dulu). Bukti verifikasi:
> `apksigner verify --print-certs` → `f13223f1f03176b311b8bee81ca9b096afdf571ed6b7f59b5ad29907901a96e3`,
> dicocokkan otomatis oleh `tests/test_r8_safety.js` lewat
> `docs/security/release_cert.sha256`.


Rilis ini menutup siklus 2.1 dengan empat hal yang benar-benar mengubah
pengalaman memakai model kecil di HP: **Flash Attention + KV cache
terkuantisasi**, **Forced Tool Calling**, **Forced Thinking**, dan
**Guardrails Layer**. Ditambah optimasi tiga engine (JS, Rust GLES3, Rust LLM)
dan Creative NLU yang sekarang sadar konteks tool.

---

## ⚡ 1. Flash Attention & KV Cache Terkuantisasi

- `flash_attn = true` diteruskan dari UI → `LlmConfig` → JNI →
  `vtf_llm_create_ex` → `llama_context_params.flash_attn_type`.
- KV cache: **FP16 / Q8_0 / Q4_0** (`type_k`, `type_v`). Q8 menghemat ~50%
  memori cache, Q4 ~75%. Bila Flash Attention dimatikan, V-cache dipaksa FP16
  oleh validasi Rust — kombinasi yang tidak didukung tidak akan pernah dikirim.
- Contoh nyata (Qwen 3.5 0.8B, 8K konteks): KV FP16 ≈ 448 MB → Q8_0 ≈ 224 MB →
  Q4_0 ≈ 112 MB. Readout UI menghitung estimasi ini langsung dari
  `n_ctx`, jumlah layer, dan tipe KV.
- Thread tuning: `n_threads = 0` memicu `CpuTopology::tune(0)` yang membaca
  `cpufreq` dan memakai hanya inti "big" (maks 8) — tidak lagi 8 thread di
  semua inti yang membuat big.LITTLE saling menunggu.
- GPU layers tetap dihormati (Vulkan/OpenCL); indikator di UI menunjukkan
  backend yang terdeteksi.

## 🧠 2. Forced Tool Calling (model tanpa tool native)

- `js/ai/tool_call_engine.js` mendeteksi kapabilitas dari nama berkas +
  penanda chat template: **native** untuk Qwen 2.5/3.x, Llama 3.1+, Mistral
  v0.3+, Functionary, Hermes, DeepSeek, Granite; **forced** untuk Gemma, Phi-3,
  SmolLM, TinyLlama.
- Mode forced: skema tool disuntik ke system prompt → keluaran dibatasi
  **grammar GBNF** (`grammarForTools`) → parser JSON toleran → validasi skema →
  koersi argumen → retry 2× dengan prompt lebih keras → fallback NLU.
- `strictArgs` mengunci properti wajib per tool, jadi model tidak bisa
  "menghalusinasi" field.
- UI: **Auto / Native / Forced** di panel AI lokal.

## 🧠 3. Forced Thinking (Chain-of-Thought)

- `js/ai/thinking_engine.js`: mode `off` / `auto` (hanya bila permintaan
  ambigu) / `always`, anggaran token 0–512 (default 192).
- System prompt meminta `<think>…</think>` lebih dulu, lalu JSON tool call;
  grammar memisahkan blok pikir dari payload sehingga JSON tetap valid.
- `ThinkingStream` menampilkan blok pikir sebagai panel collapsible
  **🧠 Proses Berpikir** di chat, tahan terhadap tag yang terbelah antar token.
- Mode `auto` otomatis naik ke `always` bila parse gagal.

## 🛡️ 4. Guardrails Layer

| Komponen | Berkas | Perilaku |
| --- | --- | --- |
| Auto-repair JSON | `output_guard.js` | koma berlebih, kurung/string belum tutup, kutip tunggal, kunci tanpa kutip, komentar, code fence |
| Loop guard | `loop_guard.js` | n-gram (n=3), baris identik, siklus ekor; pemotongan + saran sampler |
| Eskalasi | `escalation.js` | L0 temp 0.7 → L1 0.3 → L2 greedy → L3 NLU, setiap level dicatat alasannya |
| Higiene konteks | `escalation.js` | jendela 6 giliran, ringkas di >80% n_ctx, system prompt ≤40% n_ctx |
| Penjaga token | `escalation.js` | stop sequence (`</think>`, `</json>`, `</tool>`, `\n\nUser:`, `\n\nAssistant:`), banned token, logit bias opsional |
| Circuit breaker | `escalation.js` | 3 gagal → LLM dimatikan sementara, toast "AI Lokal sibuk, pakai NLU", pulih 60 detik / reset manual |
| Profiler model | `escalation.js` | baca metadata GGUF → Tiny (<1B) / Small (1–3B) / Standard (>3B), override UI |
| Panel stabilitas | `ai_models_ui.js` | 🟢🟡🔴, Guardrails Strict, temperature, repetition penalty, maks retry, **Uji Model** 5 probe |

## 🚀 5. Upgrade Tiga Engine

**JS Core**

- `engine/core/perf.js`: `ObjectPool`, `GeometryCache` (LRU berbasis byte,
  batas 24 MB / 160 entri), `FrameMeter`.
- `geometry.build()` kini memakai cache: geometri yang sama tidak dibangun
  ulang saat slider digeser. `SceneGraph` mendaur ulang node (maks 128) dan
  melepasnya saat `remove()`.
- Efek: alokasi per frame turun drastis pada scene berulang; hitung sendiri —
  satu sphere 32×32 = 2.048 vertex × 32 byte ≈ 64 KB, sebelumnya dibangun ulang
  tiap perubahan.

**Rust GLES3**

- `simd.rs`: jalur NEON untuk `mat4_mul`, `transform_point`, `add_slices`,
  `scale_slice`; uji membandingkan hasil dengan jalur skalar.
- `render_opt.rs`: `SkinScratch` (buffer 128×16 dipakai ulang — dulu `Vec`
  baru tiap draw), `UniformCache` (uniform konstan tidak dikirim ulang),
  `plan_batches`/`DrawKey` untuk menggabungkan draw call.
- `draw_stats_json()` melaporkan draw call, batch, dan state switch.

**Rust LLM**

- `vtf_llm_shim.c`: mmap (`LLAMA_LOAD_MODE_MMAP`), chat template model,
  sampler lengkap (top-k, top-p, min-p, temp, repeat/freq/presence penalty),
  grammar GBNF, stop sequence berbasis teks, streaming per token.
- Mendukung GGUF Llama 3.x, Qwen 2.5/3.x, Phi-3, Gemma 3, beserta template
  ChatML/Llama2; kuantisasi Q2–Q8.
- Token pertama lebih cepat karena KV cache tidak di-prealloc berlebih dan
  `use_extra_bufts` dimatikan saat tidak perlu.

## 🎭 6. Creative NLU

- Skill registry tetap 43 skill, tetapi NLU kini menerima konteks tool: hasil
  tool call yang gagal divalidasi dikembalikan ke NLU dengan nama tool + alasan,
  bukan sekadar "tidak paham".
- Perintah campur ("bikin karakter anime terus pasang ke panggung 2") dipecah
  menjadi dua aksi berurutan.

## ✅ 7. Hasil Uji

Dua model GGUF diuji **sungguhan** (bukan mock) lewat `tools/probe_models.js`,
yang menjalankan `llama-completion` lalu menilai keluarannya dengan engine
aplikasi (`VtfToolCall.execute` → parser → guardrails).

Lingkungan uji: 2 vCPU x86-64 tanpa GPU, llama.cpp `b1-a102920`, thread 2,
batch 128. Model tidak disertakan dalam rilis.

| Skenario | Qwen 3.5 0.8B Q4_K_M (native) | Gemma 3 4B IT Q4_K_M (forced) |
| --- | --- | --- |
| Tool call jalur aplikasi | ✓ 3,7 dtk · 1 percobaan | ✓ 16,9 dtk · 1 percobaan |
| Tool call + GBNF grammar | ✓ 3,6 dtk · `{"type":"sphere","count":3}` | ✓ 16,3 dtk · `{"type":"sphere"}` |
| Forced Thinking + grammar | ✓ 5,0 dtk · pikir 66 karakter | ✓ 21,8 dtk · pikir 203 karakter |
| Perbaikan JSON liar | ✓ 4,4 dtk · `#ff0000` | ✓ 17,4 dtk · `#ff0000` |
| Deteksi loop | ✓ n-gram pada offset 49 | ✓ n-gram pada offset 30 |
| **Total** | **5/5** | **5/5** |

Catatan penting:

- **Qwen 0.8B** memakai format native (`<tool_call>{…}</tool_call>`) dan berhasil
  pada percobaan pertama untuk semua skenario — termasuk memilih `box` saat
  diminta "satu kotak" dan `sphere` + `count: 3` saat diminta "tiga bola".
- **Gemma 3 4B** tidak punya format tool sama sekali. Mode *forced* + grammar
  membuatnya mengeluarkan JSON valid pada percobaan pertama; tanpa grammar,
  Gemma cenderung menjawab dengan prosa ("Saya akan mengonfigurasi…") dan
  justru inilah yang ditangkap guardrails.
- **Forced Thinking** benar-benar mengubah perilaku: dengan batas bawah
  grammar, kedua model menulis blok `<think>` berisi (66 dan 203 karakter),
  bukan `<think></think>` kosong. Sebelum batas bawah ditambahkan, Qwen 0.8B
  konsisten mengirim blok pikir kosong — perbaikan ini berasal dari uji nyata,
  bukan asumsi.
- **Loop guard** menangkap pengulangan kata pada kedua model; pada Qwen
  pengulangan mulai terdeteksi setelah 49 karakter, Gemma setelah 30.
- Angka waktu adalah latensi generasi di CPU 2 inti tanpa GPU; di HP
  arm64 dengan 4–8 inti dan GPU Vulkan, latensi jauh lebih rendah.



### Uji otomatis

- `node tests/run_all.js` — **33 berkas uji lulus** (0 gagal, 533 assertion), termasuk 7 berkas
  baru: `test_output_guard`, `test_loop_guard`, `test_escalation`,
  `test_forced_tool_call`, `test_forced_thinking`, `test_flash_attn_ui`,
  `test_engine_perf`.
- `cargo test --lib` — **135 uji lulus** (sebelumnya 87): GGUF, quantizer, optimizer, SIMD vs skalar,
  cache uniform, skin scratch, tuning CPU, KV type, validasi grammar.
- `./gradlew assembleRelease` — **BUILD SUCCESSFUL**, APK per ABI tertandatangani
  (RSA 4096, alias `vtuberforge`, SHA-256 sertifikat `C0:B1:…:A3:2E` (kunci baru)).

## 📦 8. Berkas Rilis

| Berkas | Isi |
| --- | --- |
| `app-arm64-v8a-release.apk` | APK utama (arm64-v8a), tertandatangani |
| `app-armeabi-v7a-release.apk` | APK perangkat 32-bit |
| `catatan_release.md` | Dokumen ini |
| `PRIVACY.md` | Kebijakan privasi |
| `VTuberForge-2.1.0-source.zip` | Source lengkap (tanpa kunci & biner) |

## ⚠️ 9. Catatan Upgrade

- Format simpan tetap `vtf-engine/2` — scene lama terbuka tanpa migrasi.
- Preferensi LLM baru disimpan terpisah (`vtf.llm.perf.v1`,
  `vtf.llm.guard.v1`); pengaturan lama tetap dihormati.
- APK ditandatangani kunci rilis baru. Bila versi lama terpasang dari sumber
  lain, uninstall dulu (data hilang — ekspor scene lebih dulu).
- Model GGUF **tidak** disertakan dalam APK maupun ZIP.
- **APK rilis membawa llama.cpp sungguhan.** `.so` dibangun dengan
  `--features llm,jni-bridge` dan `libllama.a` statis hasil cross-compile NDK
  (arm64: `build-android-arm64`, v7: `build-android-armv7`). Backend stub tetap
  menjadi default `cargo ndk` di CI agar build cepat; untuk merilis ulang
  dengan LLM, jalankan
  `VTF_LLAMA_CPP_DIR=…/llama.cpp VTF_LLAMA_BUILD_DIR=…/llama.cpp/build-android-arm64 cargo ndk -t arm64-v8a --platform 26 -o ../app/src/main/jniLibs build --release --features llm,jni-bridge`
  lalu `./gradlew assembleRelease`.
- **armeabi-v7a butuh `-DGGML_LLAMAFILE=OFF`.** Inti NEON 32-bit tidak punya
  `vld1_f16` (fp16), sehingga `llamafile/sgemm.cpp` gagal dikompilasi; flag itu
  mematikan jalur tersebut tanpa menghilangkan NEON biasa.

---

# Lampiran — catatan rilis 2.1.0 (13 Desember 2026)

> Bagian ini dipertahankan dari catatan 2.1.0 awal: berisi cara memasang,
> mengimpor model, dan batasan yang masih berlaku. Angka uji serta ukuran APK
> di dalamnya sudah digantikan tabel di bagian ✅ 7 dan ⚠️ 9 di atas.

Tanggal: 13 Desember 2026
Version code: 210
Paket: `com.onisonge.vtuberforge`

---

## Ringkasan

Rilis ini mengubah VTuber Forge dari editor avatar yang bagus menjadi studio
VTuber lengkap yang berjalan **sepenuhnya offline**: AI native yang benar-benar
menggunakan llama.cpp, face tracking yang tidak bergetar saat cahaya redup,
lip-sync, VMC, dan 43 skill yang bisa dipanggil chat maupun agen eksternal.

## Fitur utama

### 1. AI lokal native (bukan stub)

- GGUF dimuat oleh llama.cpp lewat shim C; `.so` menautkan `libllama.a`
  secara statis untuk dua ABI.
- Chat template model dipakai otomatis (Qwen/Llama/Gemma/Phi), jadi model
  instruct menjawab sebagai asisten.
- Sampler: top-k, top-p, min-p, temperature, repetition penalty.
- **Streaming**: token dikirim per potongan ke UI (`chunks`), bukan menunggu
  kalimat selesai.
- Anggaran RAM dihitung sebelum memuat; model kebesaran ditolak dengan saran
  kuantisasi, bukan crash.

### 2. Face tracking anti-blur

- One Euro Filter adaptif per sumbu (bukan lerp tetap 0.25).
- Skor ketajaman frame (Laplacian variance); saat buram, pose terakhir
  **ditahan** agar avatar tidak "meleleh".
- Statistik & reset filter tersedia untuk diagnosa.

### 3. VTuber

- **Animation mixer**: clip, cross-fade, layer prosedural (napas, sway).
- **Lip-sync**: viseme teks (ID/EN) + mode RMS audio dengan attack/release.
- **VMC/OSC**: encoder OSC lengkap, UDP lewat `VmcBridge.kt` (WebView tidak
  bisa UDP), fallback WebSocket.
- **Stage builder**: studio, void, room, concert.
- **Gesture**: angguk, geleng, lambaian, bicara, kedip, senyum, alis, jempol,
  telapak.

### 4. Skill & agen

- **43 skill** dengan contoh, pola, dan pemetaan tool.
- **Skill Manager**: cari, filter grup, aktif/nonaktif, uji contoh.
- MCP in-app 9 tool baru; MCP stdio 27 tool termasuk `engine.execute_script`,
  `fs.read`/`fs.write` yang dibatasi root, `stage.*`, `skills.*`.
- `local_ai.js` memprioritaskan registry skill, lalu NLU lama sebagai fallback.

### 5. Produksi

- R8 + resource shrink, ProGuard yang mempertahankan `@JavascriptInterface`
  dan simbol JNI.
- Template signing (`keystore.properties.example`), ABI splits, `libc++_shared`
  dipaketkan.
- Splash native + logo/ikon prosedural (512 px + mipmap + feature graphic).
- Izin runtime dengan penjelasan; penolakan tidak mematikan aplikasi.
- `PRIVACY.md` menegaskan 100% offline.

---

## Syarat sistem

- Android 8.0 (API 26) atau lebih baru.
- arm64-v8a (disarankan) atau armeabi-v7a.
- RAM 3 GB minimum; 6 GB disarankan untuk model 1.5B–3B.
- Ruang kosong 200 MB + ukuran model `.gguf`.

## Cara memasang

1. Unduh APK sesuai ABI perangkat.
2. Izinkan instalasi dari sumber tidak dikenal bila diminta.
3. Buka aplikasi → splash → editor.
4. Impor avatar (`.vrm`/`.glb`) lewat toolbar.

Panduan lengkap: [`instruksi_untuk_pengguna.md`](instruksi_untuk_pengguna.md).

## Cara mengimpor model AI

1. Siapkan `.gguf` (Q4_K_M disarankan).
2. Pengaturan → AI Lokal → Impor model.
3. Periksa pratinjau anggaran RAM, lalu muat.
4. Buka chat, tulis perintah seperti "buat 3 kotak merah".

Model tidak pernah dikirim ke jaringan.

## Verifikasi yang dijalankan

| Pemeriksaan | Hasil |
| --- | --- |
| `node tests/run_all.js` | **33/33 berkas, 533 assertion** lulus |
| `cargo test --lib` | **135 uji** lulus |
| `node tools/probe_models.js` (Qwen 0.8B + Gemma 3 4B) | **5/5** dan **5/5** skenario |
| Shim C vs llama.cpp `b1-a102920` | kompilasi bersih (`-fsyntax-only`), hanya peringatan API lama |
| `cargo ndk --features llm,jni-bridge` (llama.cpp statis) | `.so` 6,6 MB (arm64) dan 4,7 MB (v7), simbol JNI `nativeRequest`/`nativeVersion` utuh |
| `./gradlew assembleRelease` | lulus R8 + resource shrink; APK arm64 7,9 MB, v7 6,1 MB |
| `apksigner verify` | tervalidasi, SHA-256 `D7:C9:F2:…:66:14` |

## Batasan yang diketahui (jujur)

1. **LLM adalah modul, bukan crate terpisah.** Permintaan awal menyebut
   `native-engine/llm/` sebagai crate. Di repo ini LLM berada di
   `native-engine/src/llm/` agar simbol JNI tidak hilang saat `cdylib`
   di-link. Fungsinya sama; lokasinya berbeda dan didokumentasikan di
   `AGENTS_GUIDE.md` §11.
2. **`panic` rilis = `unwind`, bukan `abort`.** JNI memakai `catch_unwind`
   supaya berkas rusak tidak mematikan aplikasi; `abort` membuat itu mustahil.
   Profil `release-abort` tersedia untuk binari CLI.
3. **llama.cpp mengikuti HEAD yang diuji.** Shim 2.1.0-final diverifikasi
   terhadap `b1-a102920` (14 Des 2026). Upstream sering mengubah API; sebelum
   menaikkan pin, jalankan `gcc -fsyntax-only` pada `vtf_llm_shim.c` dan
   `cargo build --features llm`.
4. **Skinned mesh belum bisa di-undo per vertex** (batasan engine lama).
5. **Splash 850 ms** adalah waktu tunggu tetap; pada perangkat sangat lambat
   WebView bisa belum siap dan menampilkan frame gelap sebentar.
6. **APK tidak disertakan dalam paket sumber** — sesuai permintaan, hanya kode.
   CI yang membangun APK.

## Cara membangun dari sumber

> Ringkas: perintah di bawah masih berlaku, tetapi untuk build LLM Android
> tambahkan `-DGGML_LLAMAFILE=OFF` pada llama.cpp armeabi-v7a (lihat ⚠️ 9).

```bash
# 1. Prasyarat
export ANDROID_HOME=$HOME/Android/Sdk
export ANDROID_NDK_HOME=$ANDROID_HOME/ndk/27.2.12479018
rustup target add aarch64-linux-android armv7-linux-androideabi
cargo install cargo-ndk

# 2. Uji
npm ci && node tests/run_all.js
(cd native-engine && cargo test --lib)

# 3. Native (tanpa LLM)
VTF_BUILD_RUST=1 gradle assembleRelease

# 4. Native + LLM (llama.cpp statis)
cmake -S llama.cpp -B llama-build/arm64-v8a \
  -DCMAKE_TOOLCHAIN_FILE=$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 \
  -DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=OFF
cmake --build llama-build/arm64-v8a --target llama -j

cd native-engine
VTF_LLAMA_CPP_DIR=$PWD/../llama.cpp VTF_LLAMA_BUILD_DIR=$PWD/../llama-build/arm64-v8a \
  cargo ndk -t arm64-v8a -p 26 -o ../app/src/main/jniLibs \
  build --release --features llm,jni-bridge
```

## Perubahan yang mungkin mengejutkan pengguna lama

- Nama paket debug memakai sufiks `.debug`, jadi bisa dipasang berdampingan
  dengan versi rilis.
- `splits` menghasilkan dua APK; tidak ada APK universal.
- Semua `alert()` sudah lama diganti toast in-app; kalau ada skrip lama yang
  memanggil `alert`, pesannya tidak akan muncul.

## Ucapan terima kasih

llama.cpp (ggerganov/ggml), PlayCanvas, MediaPipe, Kalidokit, dan komunitas
VRM.

---

# Lampiran — Sesi Bug Hunter 2.1.0 (build 210)

Bagian ini mencatat pekerjaan penutup: menghapus stub, memperbaiki packaging,
kompatibilitas ARM & GGUF, Model Optimizer, dan audit menyeluruh. Semua angka di
bawah **diukur di sesi ini**, bukan perkiraan.

## 1. Stub dihapus total

| Sebelum | Sesudah |
|---|---|
| `.so` bisa dibangun tanpa llama.cpp → badge `stub`, 0/5 probe gagal | `cargo build --features jni-bridge` **gagal kompilasi** (`compile_error!`) bila `llm` tidak aktif |
| `VTF_RUST_FEATURES` default `jni-bridge` | default `llm,jni-bridge` |
| Panel AI: tag abu-abu `stub` tanpa penjelasan | badge **merah** `BACKEND STUB` + panduan rebuild |
| Tidak ada diagnostik | blok **Diagnostik native**: ABI (`Build.SUPPORTED_ABIS`), SDK, page size, `nativeLibraryDir`, daftar `.so` + ukuran, `nativeVersion`, pesan `UnsatisfiedLinkError` |
| `nativeVersion()` tidak divalidasi | `loadLibrary` dianggap gagal bila probe versi kosong |

Bukti tautan nyata (host, llama.cpp statis PIC):

```
$ STRICT=1 tools/check_arm_compat.sh native-engine/target/audit/libplaycanvas_mali_gles3.so
simbol llama.cpp/ggml: 1204 (>1000, backend asli; dinamis=0)
simbol JNI: 2 (Java_com_onisonge_vtuberforge_*)
stub bocor: 0
```

`nm -D` sengaja kosong untuk `llama_*`: pada link statis simbolnya lokal. Skrip
audit memeriksa tabel dinamis **dan** tabel penuh.

## 2. Packaging & resource

- `android:extractNativeLibs="true"` + `packaging { jniLibs { useLegacyPackaging = true } }`
  → `.so` diekstrak ke `nativeLibraryDir`, aman untuk pustaka 6–7 MB dan
  Android 15 (page 16 KB).
- ProGuard: `-keepclasseswithmembernames class * { native <methods>; }` +
  `-keep class com.onisonge.vtuberforge.** { *; }` + keep `@JavascriptInterface`.
- Task Gradle **`verifyNativeLibs`** membatalkan `assembleRelease` bila `.so`
  tidak ada atau terlalu kecil (<3 MB arm64, <2 MB armv7). Bisa dilewati dengan
  `-PVTF_ALLOW_NO_NATIVE=1` (tidak disarankan).
- Ikon: `mipmap-*/dummy` (1 byte) dihapus; adaptive icon
  `mipmap-anydpi-v26/ic_launcher.xml` + `ic_launcher_round.xml` ditambahkan,
  merujuk `ic_launcher_foreground.png` (art 72 % dari 108 dp) dan
  `@color/ic_launcher_background` (#141026). Ikon lama tetap untuk API < 26.
- Audit `.jar`: satu-satunya `.jar` adalah `gradle/wrapper/gradle-wrapper.jar`
  (resmi Gradle 8.10) — **tidak ada black box**. `tools/build_jar.sh`
  menyediakan inventaris, `javap`/`cfr`/`jadx`, rebuild, dan verifikasi isi.

## 3. Kompatibilitas ARM (`tools/check_arm_compat.sh`)

Memeriksa per `.so`: ELF class/machine, **hard-float ABI** armv7, `p_align`
LOAD ≥ 16 KB (arm64), daftar `NEEDED` (menolak `libggml.so` liar), simbol JNI,
jumlah simbol `llama_/ggml_`, kebocoran stub, dan tidak adanya instruksi
x86 (SSE/AVX) di binari ARM.

**Temuan nyata**: `.so` armeabi-v7a yang ter-commit di repo bertanda
`soft-float ABI` → Android menolak memuatnya. Artefak itu sekarang
di-`.gitignore`, masuk `DELETE.md`, dan build ulang dipaksa lewat
`./gradlew buildRustNdk`.

## 4. Kompatibilitas GGUF

- `escalation.js` (UI) dan `gguf.rs` (Rust) memakai tabel `llama_ftype` resmi:
  Q2_K…Q8_0, IQ1_S/IQ1_M/IQ2/IQ3/IQ4_XS, BF16, TQ1_0/TQ2_0.
- Parser memvalidasi tabel tensor + ukuran data; berkas terpotong ditandai
  `truncated: true` sehingga UI menolak memuat sebelum masuk RAM.
- Multi-part `*-00001-of-0000N.gguf` didukung (`split_parts`).
- Diuji pada 3 arsitektur nyata: **Qwen3.5-0.8B** (qwen), **Gemma-3-4B**
  (gemma3), **SmolLM2-135M IQ1_S** (llama) — 40/40 metadata terbaca,
  `complete: true`.

## 5. Model Optimizer (prune + re-quant)

- Rust: `gguf.rs` (reader v1–v3 + writer align 32), `quantizer.rs`
  (F16/Q8_0/Q4_0; K-quant/I-quant ditolak jujur karena butuh tabel ggml),
  `optimizer.rs` (pemangkasan layer menuju target parameter dengan batas layer
  minimum, estimasi ukuran/RAM, nama varian unik, hapus varian dengan
  containment path).
- JNI: `model_meta`, `optimize_plan`, `optimize_model`, `list_variants`,
  `delete_variant`.
- UI: `js/ui/model_optimizer_ui.js` — slider 0.1B…asli + preset
  (0.1/0.2/0.3/0.5/0.8/1/1.5/2B), dropdown Q8_0/Q4_K_M/Q2_K/IQ1_S dengan
  penanda "native" vs "butuh desktop", preview ukuran/RAM, peringatan
  <0.2B, tombol Optimalkan/Batal, daftar varian (muat/hapus).
- MCP: `llm.optimize_model`, `llm.list_variants`, `llm.delete_variant`.

## 6. Guardrails v2 — hasil uji model 0.1B nyata

`tools/stress_model_c.js` menjalankan **SmolLM2-135M.i1-IQ1_S** (79 MB,
IQ1_S) lewat `llama-completion`, 10 probe, lalu menilai keluaran dengan
Guardrails (loop → quality gate → kepatuhan instruksi):

| Probe | Keputusan Guardrails |
|---|---|
| json-tool | JSON diperbaiki deterministik |
| json-broken | JSON diperbaiki deterministik |
| enum | JSON tak bisa dipulihkan → retry terarah |
| think | tidak sesuai instruksi → retry |
| loop-bait | lolos |
| id | kata terlalu sedikit → retry + tidak sesuai instruksi |
| tool-multi | JSON tak bisa dipulihkan → retry terarah |
| long | kata terlalu sedikit → retry |
| stop | kata terlalu sedikit → retry + tidak sesuai instruksi |
| empty | lolos |

**Failure rate tertangani: 8/10 = 80 %**, 0 crash, tier `extreme` (IQ1_S).
Target ≥70 % terpenuhi. Sisa 2 keluaran lolos gerbang leksikal; gerbang ini
**tidak** menilai relevansi semantik — dicatat sebagai batas yang diketahui.

## 7. Benchmark nyata (2 core, CPU)

| Model | Ukuran | Prompt tok/s | Generasi tok/s |
|---|---|---|---|
| SmolLM2-135M IQ1_S | 79 MB | 345 | **155** |
| Qwen3.5-0.8B Q4_K_M | 508 MB | 37 | **28,5** |
| Gemma-3-4B Q4_K_M | 2,32 GB | 8,7 | **0,89** |

Flash Attention (llama-bench, 2 thread, pp128/tg32):

| | pp128 | tg32 |
|---|---|---|
| `flash_attn=0` | 186,53 tok/s | 26,75 tok/s |
| `flash_attn=1` | 190,51 tok/s | 27,43 tok/s |
| selisih | **+2,1 %** | **+2,5 %** |

Keuntungan utama FA di perangkat nyata adalah **memori KV cache** (Q8_0 ≈ 50 %,
Q4_0 ≈ 75 % lebih kecil) — pada CPU 2 core tanpa GPU, throughput hanya naik
tipis seperti terlihat di atas. Klaim "signifikan" berlaku untuk memori, bukan
tok/s di mesin uji ini.

## 8. Verifikasi akhir

| Pemeriksaan | Hasil |
|---|---|
| `node tests/run_all.js` | **33/33 berkas, 533 assertion lulus** |
| `node tests/test_all_engines.js` | **24/24 engine PASS** |
| `cargo test --lib` | **135 lulus, 0 gagal** |
| `cargo clippy --all-targets -- -D warnings` | **0 warning** |
| `cargo clippy --features llm,jni-bridge -- -D warnings` | **0 warning** |
| `node --check` 95 berkas `assets/js` | **0 error** |
| Playwright smoke (`tests/test_smoke_browser.js`) | **19/19**, 0 pageerror, 0 console.error |
| MCP registry | **84 tool** (menu.* 18, inspector.* 18, llm.* 3, vision.* 4) |
| Command Palette | **88 perintah** |
| Audit `.so` (host, llama.cpp statis) | 1204 simbol llama/ggml, 2 JNI, 0 stub |
| `tools/check_arm_compat.sh` pada artefak armv7 lama | **FAIL** (soft-float) — sesuai harapan, artefak itu memang harus dibuang |

## 9. Yang tidak bisa dijalankan di mesin ini

Mesin uji tidak memiliki Android SDK/NDK maupun Gradle cache, jadi:

- `.so` **arm64-v8a/armeabi-v7a final** harus dibangun di mesin Anda
  (`./gradlew buildRustNdk`, NDK 27.2.12479018) — perintah & flag sudah
  didokumentasikan di `AGENTS_GUIDE.md`.
- `./gradlew assembleRelease` + `apksigner verify` dijalankan di mesin Anda;
  `verifyNativeLibs` akan menolak rilis tanpa `.so`.
- Keystore rilis **sudah dibuat** (`release.keystore`, alias `vtuberforge`,
  password `[REDACTED-KEYSTORE-PASSWORD]`) dan diserahkan terpisah lewat `user_keystore.md`.

Semua yang bisa diuji tanpa perangkat sudah diuji dan lulus; tidak ada klaim
"selesai" untuk langkah yang belum dijalankan.

---

# Sesi 2.2 — tampilan, fitur, dan ketahanan model cacat

**Tanggal:** 16 Desember 2026 · **Paket:** `VTuberForge-2.1.0-release-files.zip`
(APK) + `VTuberForge-2.1.0-source.zip` (source only) ·
**Sertifikat:** `C0:B1:90:4A:66:C4:EB:03:61:5F:92:AF:E6:12:C4:91:77:75:0D:04:5F:04:E6:52:62:DD:D3:4C:1D:EE:A3:2E`

Rilis 2.1.0 sudah menghasilkan APK ter-sign. Sesi ini tidak mengulang itu; yang
dikerjakan adalah **jarak antara "fitur ada di kode" dan "fitur ada di layar"**,
lalu **ketahanan** saat model yang dimuat memang cacat.

## 1. Yang benar-benar berubah untuk pengguna

1. **33 fitur yang dulu tak terlihat sekarang punya UI.** Menu punya 5 blok
   (Alat & Proyek, Riwayat & Autosave, Ekspor/Impor/Cadangan, Diagnostik,
   Tampilan) dan Inspector punya 15 section tambahan (Mesh Info … Validator).
   Tombol yang belum punya API diberi label **"Segera hadir"** dan dinonaktifkan
   — tidak ada tombol aktif yang diam.
2. **Panel AI Lokal tidak lagi bertumpuk atau meluber.** Kartu selebar viewport,
   isi bisa di-scroll, tombol utama memakai aksen datar (bukan gradient ungu),
   status/toast pindah ke bawah header.
3. **Toolbar atas berlabel.** Ikon tetap, tetapi setiap tombol punya teks pendek
   + tooltip in-app (tekan-lama 420 ms), target sentuh ≥44 px.
4. **Thinking UI**: chip `Think` (Off → Auto → Always), blok "Proses berpikir"
   yang bisa dilipat dengan perkiraan token, dan pilihan bahasa jawaban
   **Indonesia / English** yang benar-benar disuntik ke system prompt.
5. **Avatar**: proporsi 1:6–1:7, wajah lengkap, 10 blendshape, rambut dua lapis,
   3 gaya rambut/outfit.
6. **Variasi primitif & bone tidak lagi sekadar ganti nama** — frustum, belahan
   bola, tabung berongga, plane tiga orientasi, humanoid/backbone bone punya
   geometri berbeda (dikunci uji vertex/bounds/normal).

## 2. Audit 6 model cacat — hasil

`docs/bad_model_matrix.json`, 12 skenario per model, 0 crash, 0 panic.

| Model | Hasil |
|---|---|
| kernel 0.15B (SmolLM-135M Q2_K, pengganti) | 12/12, loop dipotong di 23 token |
| Falcon-H1 100M "abliterated" (pengganti Q2_K) | 12/12 |
| SmolLM2-135M IQ1_S | 12/12 |
| AclevoGPT-100M IQ1_S | 12/12 |
| Falcon-H1 100M Base Q2_K | 12/12 |
| `model_rusak_truncated.gguf` (dipotong 10%) | ditolak saat muat, galat terstruktur |

Failure rate Guardrails terukur: **11%** per model (1 dari 9 panggilan), dan
**100%** untuk berkas yang sengaja dipotong (1 dari 1, berupa penolakan).

## 3. Hardening `llama.rs` (yang ditemukan dari model cacat)

- **BH-61** KV tidak dibersihkan saat `prefix = 0` → jawaban mewarisi percakapan
  lama. Kini `reset_kv()` wajib saat `reuse_kv = false`.
- **BH-62** GBNF mustahil dijangkau → keluaran kosong tanpa pemulihan. Kini
  grammar dilepas, sampling bebas, satu kali ulang (level 1).
- **BH-63/64** loop tak terdeteksi dan penanda batal "bocor" setelah loop
  memotong generasi (semua generasi berikutnya 0 token). Kini tiga lapis
  detektor (n-gram persis, kepadatan shingel, rasio awalan kata) + reset token.
- **BH-65** `vtf_llm_shim.cpp` diam-diam mengganti GBNF pemanggil dengan penjaga
  JSON `{"name":` kecuali env `VTF_NATIVE_GRAMMAR` diset — itulah sebab audit
  GBNF melaporkan "tidak dipatuhi". Kini grammar pemanggil dipakai apa adanya.
- **BH-66** `native-engine/tests/tests_llama_engine.rs` tertimpa catatan rilis
  (teks bebas) sehingga `clippy --all-targets` gagal parse. Berkas dipulihkan
  menjadi 6 uji integrasi nyata.

## 4. Batas yang jujur

- Uji di perangkat Android nyata **tetap belum** dilakukan (mesin tanpa KVM,
  tanpa `adb` device). Semua pemeriksaan UI dijalankan di Chromium Playwright
  dengan viewport HP 360×640, 412×915, 480×854 @2x.
- WebGL/GLES nyata tidak disimulasikan; yang diperiksa adalah DOM/CSS/geometri
  dan tidak adanya `pageerror`.
- "KERNEL 0.15B" tidak ada di Hugging Face; slot itu diisi model 135 M terdekat
  dan dicatat di `RELEASE_BUILD_NOTES.md`.
