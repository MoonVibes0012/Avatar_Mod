# R8_RELEASE_POLICY.md — Kontrak rilis VTuber Forge

> **Dokumen ini aturan wajib, bukan saran.** Setiap perubahan pada
> `app/proguard-rules.pro`, `app/build.gradle.kts` (blok `buildTypes`,
> `packaging`, `splits`), atau `native-engine/.cargo/config.toml` harus
> melewati seluruh verifikasi di §5 sebelum ada yang boleh menyebut "rilis".
>
> Berlaku sejak 2026-12-17 (insiden BH-67: Thinking UI hilang di build rilis
> padahal lulus di dev/Playwright). Rujuk juga `AGENTS_GUIDE.md` §Rilis.

---

## 1. Prinsip

R8/AGP boleh mengecilkan kode Kotlin yang tidak dipanggil dari luar. R8
**tidak boleh** menyentuh apa pun yang namanya dipakai sebagai *string*:

| Tidak boleh di-shrink / di-rename | Alasan |
|---|---|
| Kelas & method ber-`native` | Simbol `Java_com_onisonge_vtuberforge_*` di `.so` mencari nama persis |
| Kelas dengan method `@JavascriptInterface` | `addJavascriptInterface(obj, "Nama")` memakai nama method sebagai string |
| `MainActivity$JsNativeBridge`, `WebViewBridge`, `LocalLlmBridge`, `FileIoBridge`, `VmcBridge`, `DebugBridge` | Dipanggil `window.X.method()` dari JS (BH-70: `VtfLlmBridge`/`VtfNativeBridge` tidak pernah ada — jangan salin daftar lama) |
| Subclass `WebViewClient` / `WebChromeClient` | Framework memanggil lewat refleksi; client yang ter-rename memutus `shouldInterceptRequest` → aset lokal tidak termuat |
| Aset `assets/**` (JS, CSS, HTML, JSON, font, skema GGUF) | Tidak diproses R8 sama sekali; kalau hilang dari APK, penyebabnya `isShrinkResources`/packaging, bukan R8 |
| `org.json.**` | Dipakai refleksi longgar di beberapa ROM |

**Jika ragu → matikan R8 (`isMinifyEnabled = false`) dan laporkan.** APK sedikit
lebih besar jauh lebih baik daripada fitur yang mati di perangkat pengguna.

---

## 2. Isi minimum `app/proguard-rules.pro`

```proguard
# JNI
-keepclasseswithmembernames,includedescriptorclasses class * { native <methods>; }
-keepattributes *Annotation*

# WebView bridge
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keepattributes JavascriptInterface
-keep class * extends android.webkit.WebViewClient { *; }
-keep class * extends android.webkit.WebChromeClient { *; }

# Paket aplikasi (dipakai sebagai string oleh JS)
-keep class com.onisonge.vtuberforge.** { *; }
-keep interface com.onisonge.vtuberforge.** { *; }

# Pendukung
-keep class org.json.** { *; }
-keep class kotlin.Metadata { *; }
-keep class kotlinx.serialization.** { *; }
-dontwarn kotlinx.serialization.**
-keepattributes Signature,InnerClasses,EnclosingMethod
```

Aturan di repo sudah memuat semuanya (lihat komentar `BH-67` / `BH-68` di
`app/proguard-rules.pro`).

---

## 3. Dilarang

1. **Menghapus `-keep` yang sudah ada.** Menambah boleh; menghapus butuh
   persetujuan eksplisit + test regresi yang membuktikan aman.
2. Menyalakan `isShrinkResources = true` tanpa §5.3 hijau (aset + resource
   diperiksa dari APK hasil build, bukan dari source).
3. `-assumenosideeffects` pada kelas JNI/WebView/bridge.
4. Meng-obfuscate nama kelas yang dipanggil JS (`window.AndroidBridge`,
   `VtfNativeBridge`, `VtfLlmBridge`) atau bridge native (`LocalLlmBridge`,
   `LlamaBridge`, `WebViewBridge`, `FileIoBridge`).
5. Commit perubahan ProGuard tanpa menjalankan `tests/test_r8_safety.js`.
6. Menyebut "Thinking UI aman" hanya karena Playwright lulus di **dev build**.
   Playwright wajib dijalankan pada **aset dari APK rilis** (§5.4).

---

## 4. Penanganan `libc++_shared.so` (BH-68)

`native-engine/build.rs` menautkan `dylib=c++`; crate `cc` menambahkan
`c++_shared` untuk `llm_shim/vtf_llm_shim.cpp`. Tanpa langkah tambahan,
`libvtf_llm.so` punya `NEEDED libc++_shared.so` yang **tidak** ikut ke APK →
`dlopen failed: library "libc++_shared.so" not found`.

Dua lapis (keduanya aktif):

1. `native-engine/.cargo/config.toml`: `-C link-arg=-static-libstdc++` untuk
   `aarch64-linux-android` dan `armv7-linux-androideabi`.
2. `tools/stage_native_libs.sh`: menyalin `libc++_shared.so` dari NDK ke
   `app/src/main/jniLibs/<abi>/`, lalu memverifikasi setiap `NEEDED` tersedia.

`verifyNativeLibs` menolak `assembleRelease` bila `libc++_shared.so` tidak ada
atau ada `NEEDED` yang tidak terpenuhi. `packaging { jniLibs { useLegacyPackaging = true } }`
**tidak boleh** diubah tanpa mengulang §5.2 — llama.cpp butuh `.so` di
`nativeLibraryDir` yang nyata.

---

## 5. Verifikasi wajib setelah `assembleRelease`

Urutan ini tidak boleh dibalik. Semua harus hijau; satu merah = **tidak rilis**.

### 5.1 Kelas JNI masih ada di dex

```bash
unzip -p app-arm64-v8a-release.apk classes.dex | strings | \
  grep -E 'LocalLlmBridge|WebViewBridge|FileIoBridge|VmcBridge|JsNativeBridge|MainActivity'
# semua nama harus muncul; nama method @JavascriptInterface juga:
unzip -p app-arm64-v8a-release.apk classes.dex | strings | \
  grep -E 'pickModel|listModels|deleteModel|hasNativeModel|getNativeModelPath|postMessage'
```

### 5.2 Simbol JNI & NEEDED library

```bash
# Nama berkas nyata: libplaycanvas_mali_gles3.so (bukan libvtf_llm.so)
llvm-nm -D lib/arm64-v8a/libplaycanvas_mali_gles3.so | grep 'Java_com_onisonge_vtuberforge_'
llvm-readelf -d lib/arm64-v8a/libplaycanvas_mali_gles3.so | grep NEEDED
unzip -l app-arm64-v8a-release.apk | grep -E '\.so$'   # kedua ABI + libc++_shared.so
tools/stage_native_libs.sh --check <hasil-unzip>/lib
```

### 5.3 Aset tidak hilang (karena `isShrinkResources = true`)

```bash
unzip -l app-arm64-v8a-release.apk | grep -E 'assets/(app\.html|js/ai/(chat_popup|thinking_engine|local_ai|vision_agent|distill_engine)\.js|css/(ai|studio)\.css)'
```

### 5.4 Playwright terhadap **aset dari APK rilis**

```bash
node tools/release_asset_check.js      # ekstrak assets APK → .release-assets/
VTF_ASSETS=.release-assets node tests/test_user_journey.js
```

### 5.5 Satu perintah untuk semuanya

```bash
node tests/test_r8_safety.js   # audit statis APK: dex + .so + aset + NEEDED
```

`test_r8_safety.js` adalah gerbang utama: ia membaca APK, memeriksa kelas,
simbol, aset, dan closure `NEEDED`, lalu keluar dengan kode 1 bila ada yang
hilang. Jalankan juga `node tests/run_all.js` untuk regresi JS penuh.

---

## 6. Alur kerja perubahan

```
ubah -keep / packaging
        ↓
./gradlew assembleRelease
        ↓
node tests/test_r8_safety.js          → merah? berhenti, jangan rilis
        ↓
node tools/release_asset_check.js && VTF_ASSETS=… node tests/test_user_journey.js
        ↓
apksigner verify --print-certs        → SHA-256 harus cocok §7
        ↓
catat di BUG_HUNT_LOG.md + HANDOFF.md, baru distribusi
```

---

## 7. Key Rotation (rotasi kunci)

Kejadian 2026-12-17: password keystore rilis lama bocor di `catatan_release.md`
dan `tests/test_keystore.js`, lalu dipurge dari seluruh sejarah git
(`docs/security/PRA_PURGE_EVIDENCE.md`).

| | Keystore lama (dicabut) | Keystore baru (berlaku) |
|---|---|---|
| Alias | `vtuberforge` | `vtuberforge` |
| Ukuran kunci | RSA 4096 | RSA 4096 |
| SHA-256 | `D7:C9:F2:B5:…:66:14` / `C0:B1:90:4A:…:A3:2E` / `F1:32:23:F1:…:96:E3` (semua dicabut) | `EC:1B:48:3E:48:1A:A2:13:E5:FD:5A:97:AC:D9:40:F4:10:E9:ED:91:8C:7C:64:D8:CA:7F:8A:44:26:B5:0D:B4` (acuan: `docs/security/release_cert.sha256`) |
| Password | dicabut, jangan dipakai | HANYA di `user_keystore_NEW.md` (gitignored, tidak pernah di repo) |
| Berlaku sampai | — | 2054-05-04 |

Aturan:

1. **APK baru wajib diverifikasi** terhadap SHA-256 baru:
   `apksigner verify --print-certs` harus menampilkan sidik jari di atas.
   `tests/test_keystore.js` membaca acuan dari `docs/security/release_cert.sha256`.
2. **Jangan pernah** memakai keystore lama untuk menandatangani apa pun.
3. Karena kunci berubah, APK 2.1.0 baru **tidak bisa** menimpa APK lama —
   Android menolak dengan `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. Pengguna lama
   harus uninstall dulu (paket tetap `com.onisonge.vtuberforge`), kecuali kita
   memilih jalur ganti `applicationId` (`com.onisonge.vtuberforge2`) yang
   memaksa instalasi paralel + kehilangan data lama. Rekomendasi resmi:
   **uninstall → install baru**, lihat `catatan_rotasi_keystore.md`.
4. Jika kunci baru juga bocor: ulangi §7, perbarui `docs/security/release_cert.sha256`,
   `test_keystore.js` (hanya membaca berkas itu), dan `HANDOFF.md`.

---

## 8. Jika ragu

Matikan `isMinifyEnabled` sementara, build, jalankan §5.4, dan **laporkan**
apa adanya. Tidak ada yang boleh mengklaim "R8 aman" tanpa keluaran
`test_r8_safety.js` yang hijau pada APK yang benar-benar akan dikirim.
