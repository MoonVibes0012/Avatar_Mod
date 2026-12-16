# Catatan build rilis — VTuber Forge 2.1.0 (build 210)

**Status: APK ter-sign SUDAH dibuat di sesi ini.** Dokumen ini mencatat
persis bagaimana, dengan tool apa, dan bagaimana memverifikasinya ulang.

---

## 1. Hasil

| Artefak | Ukuran | SHA-256 |
|---|---|---|
| `app-arm64-v8a-release.apk` | 4.457.756 B (4,25 MiB) | `ddc0fde552c270c979498bec7aa1c43c4b4102a466ada7f5ecd99fab1bff36cb` |
| `app-armeabi-v7a-release.apk` | 4.233.280 B (4,04 MiB) | `21a10087b6dd6655bdaf3b7da245d5cdd16ca49948ca7ca223381c6e44c0a6fa` |
| `jniLibs/arm64-v8a/libplaycanvas_mali_gles3.so` | 5.628.008 B (5,4 MiB) | `bd9f7b93904e78f33a3ce938457a696a44e01355b5a7453bc6a71df92907717b` |
| `jniLibs/armeabi-v7a/libplaycanvas_mali_gles3.so` | 4.037.924 B (3,9 MiB) | `ba7e77ca3d7642935a7afeb4257c261491372bf1de8efdddf04347f39b0fa882` |

- Sertifikat penanda tangan: `CN=VTuber Forge, OU=Release, O=Onisonge, L=Jakarta`
- **SHA-256 sertifikat: `D7:C9:F2:B5:B8:32:16:C4:8C:6E:6A:D2:E8:35:29:A4:15:AD:1E:5D:E1:88:A7:34:AB:22:DB:52:C6:2D:66:14`** (cocok dengan `user_keystore.md`)
- Skema tanda tangan: **APK Signature Scheme v2 + v3** (v1 dimatikan; `minSdk 26` tidak butuh v1)
- `libc++_shared.so` dari NDK ikut dipaketkan di kedua ABI (DT_NEEDED engine harus terpenuhi, kalau tidak `dlopen` gagal di perangkat)

## 2. Toolchain yang dipakai

| Komponen | Versi / lokasi |
|---|---|
| JDK | Temurin 17 (`$HOME/opt/jdk17`) — image ini tidak menyediakan JDK 17 lewat apt |
| Android cmdline-tools | `commandlinetools-linux-11076708_latest` (`$HOME/android-sdk/cmdline-tools/latest`) |
| platforms | `android-35` (compileSdk/targetSdk 35, minSdk 26) |
| build-tools | `35.0.0` (+ `34.0.0` ditarik otomatis AGP untuk d8/aapt2) |
| NDK | **27.2.12479018** (r27c). Catatan: r27b melaporkan `Pkg.Revision 27.1.12297006` — jangan tertukar |
| Gradle | wrapper 8.9 (`./gradlew` mengunduh sendiri) |
| Rust | 1.100.1 + target `aarch64-linux-android`, `armv7-linux-androideabi` + `cargo-ndk` |
| llama.cpp | master Des 2026, `$HOME/llama.cpp`, dibangun **statis** per ABI |

## 3. Perintah reproduksi (persis yang dijalankan)

```bash
# 3.1 llama.cpp statis per ABI (GGML_OPENMP=OFF, GGML_NATIVE=OFF, PIC ON)
#     armv7 WAJIB -DGGML_LLAMAFILE=OFF (kernel llamafile tidak ada di 32-bit)
for ABI in arm64-v8a armeabi-v7a; do
  EXTRA=""; [ "$ABI" = "armeabi-v7a" ] && EXTRA="-DGGML_LLAMAFILE=OFF"
  cmake -S $HOME/llama.cpp -B $HOME/llama-android-$ABI \
    -DCMAKE_TOOLCHAIN_FILE=$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake \
    -DANDROID_ABI=$ABI -DANDROID_PLATFORM=android-24 \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DLLAMA_BUILD_TESTS=OFF \
    -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=OFF -DLLAMA_CURL=OFF \
    -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF $EXTRA
  cmake --build $HOME/llama-android-$ABI -j2 --target llama
done

# 3.2 Rust -> .so (JNI + backend LLM asli)
export ANDROID_NDK_HOME=$HOME/android-sdk/ndk/27.2.12479018
export VTF_LLAMA_CPP_DIR=$HOME/llama.cpp
VTF_LLAMA_BUILD_DIR=$HOME/llama-android-arm64-v8a \
  cargo ndk -t arm64-v8a -o app/src/main/jniLibs build --release --features llm,jni-bridge
VTF_LLAMA_BUILD_DIR=$HOME/llama-android-armeabi-v7a \
  cargo ndk -t armeabi-v7a -o app/src/main/jniLibs build --release --features llm,jni-bridge

# 3.3 libc++_shared.so (NDK) — wajib, engine menaut `-lc++`
cp $ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so app/src/main/jniLibs/arm64-v8a/
cp $ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/arm-linux-androideabi/libc++_shared.so app/src/main/jniLibs/armeabi-v7a/

# 3.4 audit + APK
tools/check_arm_compat.sh          # Lulus: 28  Warning: 2  Gagal: 0 (versi stripped)
./gradlew assembleRelease          # -> app/build/outputs/apk/release/app-<abi>-release.apk
```

`keystore.properties` (gitignored, dibuat sementara lalu dihapus):

```properties
storeFile=/home/user/build-assets/release.keystore
storePassword=VtuberForge2024!
keyAlias=vtuberforge
keyPassword=VtuberForge2024!
```

## 4. Verifikasi yang sudah dijalankan

```bash
$ANDROID_SDK/build-tools/35.0.0/apksigner verify --print-certs app-arm64-v8a-release.apk
# Signer #1 certificate SHA-256 digest: d7c9f2b5b83216c48c6e6ad2e83529a4
#                                     15ad1e5de188a734ab22db52c62d6614   (cocok)

$ANDROID_SDK/build-tools/35.0.0/apksigner verify -v app-arm64-v8a-release.apk
# Verified using v2 scheme: true / v3 scheme: true

unzip -l app-arm64-v8a-release.apk | grep lib/
# lib/arm64-v8a/libc++_shared.so
# lib/arm64-v8a/libplaycanvas_mali_gles3.so
```

Audit simbol pada build **un-stripped** (agar tabel simbol tersedia):

| ABI | simbol `llama_*`/`ggml_*` (semua, termasuk C++ mangled) | simbol C saja | JNI |
|---|---|---|---|
| arm64-v8a | **5.044** | 700 | 2 |
| armeabi-v7a | **5.030** | 706 | 2 |

Angka ini membuktikan llama.cpp benar-benar tertaut statis, bukan stub.
Build rilis memakai `strip = "symbols"` sehingga angka itu wajar jadi 0 saat
audit .so final — karena itu `check_arm_compat.sh` memberi **warning**, bukan
gagal, untuk .so yang sudah di-strip.

## 5. Yang TIDAK bisa diverifikasi di sesi ini

- **Instalasi di perangkat/emulator.** Mesin ini tidak punya emulator (tidak ada
  KVM) dan tidak ada perangkat ADB. Semua verifikasi APK bersifat statis
  (`apksigner`, `unzip -l`, `readelf`, `llvm-nm`) + smoke UI lewat Playwright.
  Artinya: kode berhasil dikemas dan ditandatangani dengan benar, tetapi
  *runtime* di Mali sungguhan belum diuji di sesi ini.
- **Performa GPU Mali.** Semua angka tok/s berasal dari CPU x86_64 host.
  Inspeksi `adb logcat`/`screencap` tidak mungkin tanpa perangkat.

Langkah pertama pengguna sebaiknya: pasang APK arm64 di perangkat, buka panel AI,
impor satu model IQ1_S, lalu cek `Diagnostik` (badge backend harus
`llama.cpp` dan `nativeVersion` harus menampilkan versi, bukan `stub`).
