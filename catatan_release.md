# Catatan Rilis — VTuber Forge 2.1.0 "Forge"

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
| `node tests/run_all.js` | 14/14 berkas, 170 assertion lulus |
| `cargo test --lib` (stub) | 88 uji lulus |
| `cargo build --features llm,jni-bridge` (llama.cpp statis) | kompilasi + link berhasil di host |
| `cargo ndk -t arm64-v8a --platform 26 … --features llm,jni-bridge` | `.so` 6.5 MB, llama.cpp tertaut |
| Audit simbol JNI (`llvm-nm -D`) | `nativeRequest` + `nativeVersion` ada di `.so` arm64 |
| `./gradlew assembleRelease` | lulus R8 + resource shrink; APK arm64 9.0 MB, v7 1.4 MB |

## Batasan yang diketahui (jujur)

1. **LLM adalah modul, bukan crate terpisah.** Permintaan awal menyebut
   `native-engine/llm/` sebagai crate. Di repo ini LLM berada di
   `native-engine/src/llm/` agar simbol JNI tidak hilang saat `cdylib`
   di-link. Fungsinya sama; lokasinya berbeda dan didokumentasikan di
   `AGENTS_GUIDE.md` §11.
2. **`panic` rilis = `unwind`, bukan `abort`.** JNI memakai `catch_unwind`
   supaya berkas rusak tidak mematikan aplikasi; `abort` membuat itu mustahil.
   Profil `release-abort` tersedia untuk binari CLI.
3. **llama.cpp dipin** ke commit `4a32c88`. Upstream sering mengubah API;
   memperbarui pin harus disertai penyesuaian `vtf_llm_shim.c` dan uji ulang.
4. **Skinned mesh belum bisa di-undo per vertex** (batasan engine lama).
5. **Splash 850 ms** adalah waktu tunggu tetap; pada perangkat sangat lambat
   WebView bisa belum siap dan menampilkan frame gelap sebentar.
6. **APK tidak disertakan dalam paket sumber** — sesuai permintaan, hanya kode.
   CI yang membangun APK.

## Cara membangun dari sumber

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
