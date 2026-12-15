# Catatan build APK — kenapa ZIP ini belum berisi .apk

Sesi ini berjalan di mesin Linux tanpa Android SDK/NDK (hanya JDK 11, Rust,
Node). Yang **sudah** dibuat dan diverifikasi:

- keystore rilis (`release.keystore`, alias `vtuberforge`) + `keystore.properties`
  — diserahkan terpisah di `user_keystore.md`;
- konfigurasi Gradle lengkap (splits per ABI, signing, `verifyNativeLibs`,
  ProGuard, `extractNativeLibs`, adaptive icon);
- seluruh source, test, skrip audit ARM, dan dokumen rilis.

Yang **harus** Anda jalankan di mesin dengan Android SDK + NDK
27.2.12479018 (± 10 menit setelah dependensi terunduh):

```bash
# 1) pustaka native (llama.cpp statis PIC + Rust JNI)
export ANDROID_NDK_HOME=$HOME/Android/Sdk/ndk/27.2.12479018
VTF_LLAMA_CPP_DIR=/path/llama.cpp \
VTF_LLAMA_BUILD_DIR=/path/llama.cpp/build-android \
./gradlew buildRustNdk

# 2) audit wajib
tools/check_arm_compat.sh          # harus 0 FAIL

# 3) APK ter-sign
cp keystore.properties.example keystore.properties   # isi dari user_keystore.md
./gradlew assembleRelease

# 4) verifikasi
unzip -l app/build/outputs/apk/release/app-arm64-v8a-release.apk | grep libplaycanvas
apksigner verify --verbose app/build/outputs/apk/release/app-arm64-v8a-release.apk
```

Hasil: `app-arm64-v8a-release.apk` dan `app-armeabi-v7a-release.apk`
(`applicationId com.onisonge.vtuberforge`, versionName 2.1.0, versionCode 210).

Kalau `assembleRelease` berhenti di `verifyNativeLibs`, artinya `.so` belum
dibangun — itu pengaman, bukan kesalahan konfigurasi.
