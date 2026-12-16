# DELETE.md — berkas yang harus dibersihkan dari repo lokal

Berkas di bawah ini **tidak boleh** ikut ke git. Sebagian besar sudah masuk
`.gitignore`, tetapi `.gitignore` tidak menghapus berkas yang **sudah
ter-track**. Jalankan perintah di kolom terakhir dari root repo.

Cara cepat memeriksa kondisi Anda:

```bash
git status --short          # perubahan yang belum di-commit
git ls-files | grep -Ei 'dummy|\.so$|\.apk$|\.gguf$|keystore|\.jks$|keystore\.properties|jniLibs'
```

Format tabel: | Path | Alasan | Wajib/Opsional |

## 1. Wajib dihapus

| Path | Alasan | Wajib/Opsional |
|---|---|---|
| `app/src/main/res/mipmap-mdpi/dummy` | Berkas placeholder 1 byte; bukan resource, hanya sampah commit. | **Wajib** |
| `app/src/main/res/mipmap-hdpi/dummy` | idem | **Wajib** |
| `app/src/main/res/mipmap-xhdpi/dummy` | idem | **Wajib** |
| `app/src/main/res/mipmap-xxhdpi/dummy` | idem | **Wajib** |
| `app/src/main/res/mipmap-xxxhdpi/dummy` | idem | **Wajib** |
| `.kotlin/sessions/` (termasuk `dummy`) | State IDE Kotlin, bukan bagian aplikasi. | **Wajib** |
| `app/src/main/jniLibs/arm64-v8a/libplaycanvas_mali_gles3.so` | Artefak build. Di repo lama bisa basi; wajib dibangun ulang lewat `./gradlew buildRustNdk`. | **Wajib** |
| `app/src/main/jniLibs/armeabi-v7a/libplaycanvas_mali_gles3.so` | **Rusak**: ELF tertanda *soft-float ABI* → Android menolak memuat. Jangan pernah dipakai. | **Wajib** |
| `app/build/` | Output Gradle (APK, intermediate, R.java). | **Wajib** |
| `native-engine/target/` | Output Cargo (ratusan MB). | **Wajib** |
| `build/`, `.gradle/` | Cache Gradle di root. | **Wajib** |
| `node_modules/` | Dependensi dev (Playwright dll). | **Wajib** |
| `dist/` | Paket rilis lokal. | **Wajib** |
| `keystore.properties` | **RAHASIA** — password keystore. | **Wajib** |
| `release.keystore`, `*.keystore`, `*.jks` | **RAHASIA** — kunci penandatangan. | **Wajib** |
| `user_keystore.md` | **RAHASIA** — salinan kredensial. | **Wajib** |
| `local.properties` | Path SDK/NDK milik mesin Anda. | **Wajib** |
| `*.apk`, `*.aab` di root repo | Artefak rilis; distribusi lewat ZIP rilis, bukan git. | **Wajib** |
| `*.gguf` (mis. `models/*.gguf`, `Qwen_Qwen3.5-0.8B-*.gguf`) | Bobot model 0,5–2,5 GB; melampaui batas GitHub dan bukan source. | **Wajib** |
| `*.log` build (`llama_build.log`, `gradle_build.log`) | Log lokal. | **Wajib** |

## 1b. Artefak build 2.1.0 (jangan pernah di-commit)

| Path | Alasan | Wajib/Opsional |
|---|---|---|
| `app/src/main/jniLibs/<abi>/*.so` | Hasil `cargo ndk` + `libc++_shared.so` NDK; 4–6 MB, biner. .gitignore sudah menutup `*.so`. | **Wajib** (jangan di-commit) |
| `app/build/`, `build/`, `.gradle/`, `.kotlin/` | Keluaran Gradle. `.kotlin/` baru muncul setelah `assembleRelease` dan membuat `test_packaging_contract.js` merah bila tersisa. | **Wajib** |
| `local.properties` | Berisi `sdk.dir` milik mesin build. | **Wajib** |
| `keystore.properties` | Password keystore. Sudah dihapus dari sandbox setelah build. | **Wajib** |
| `release.keystore`, `*.jks`, `user_keystore.md` | Kunci rilis. Pengguna memegang salinannya; jangan masuk repo/ZIP. | **Wajib** |
| `native-engine/target/`, `native-engine/examples/*.so` | Objek Rust. | **Wajib** |

## 2. Opsional (boleh disimpan, tapi sebaiknya tidak)

| Path | Alasan | Wajib/Opsional |
|---|---|---|
| `app/src/main/assets/js/vendor/playcanvas.js` | Vendor 1 MB — dipertahankan agar aplikasi tetap bisa dibuka offline. | Opsional |
| `gradle/wrapper/gradle-wrapper.jar` | Satu-satunya `.jar` di repo; resmi dari Gradle 8.10 (lihat `gradle-wrapper.properties`). **Jangan dihapus** — tanpa ini `./gradlew` mati. | Opsional (disarankan tetap) |
| `docs/` | Dokumentasi desain; aman. | Opsional |
| `*.b64` | Cadangan keystore terenkode. **Rahasia** — hapus dari git, simpan offline. | Opsional (disarankan hapus) |
| `native-engine/examples/gguf_probe.rs` | Alat diagnostik; aman. | Opsional |

## 3. Perintah untung-track (tanpa menghapus berkas lokal)

```bash
# 1) Sampah placeholder & state IDE
git rm --cached app/src/main/res/mipmap-*/dummy
git rm -r --cached .kotlin 2>/dev/null || true

# 2) Artefak native (bangun ulang, jangan commit)
git rm --cached app/src/main/jniLibs/arm64-v8a/*.so app/src/main/jniLibs/armeabi-v7a/*.so

# 3) Rahasia — WAJIB
git rm --cached keystore.properties release.keystore user_keystore.md 2>/dev/null || true
git rm --cached '*.jks' '*.keystore' 2>/dev/null || true

# 4) Model & APK yang terlanjur masuk
git rm --cached -r models 2>/dev/null || true
git rm --cached '*.gguf' '*.apk' '*.aab' 2>/dev/null || true

# 5) Verifikasi: tidak ada yang tersisa
git ls-files | grep -Ei 'dummy|\.so$|\.apk$|\.gguf$|keystore|\.jks$|node_modules' || echo "BERSIH"
git status --short
```

> `git rm --cached` hanya melepas dari indeks; berkas tetap ada di disk Anda.
> Setelah itu `git commit -m "chore: bersihkan artefak build & rahasia"`.

## 4. Yang **jangan** dihapus

- Seluruh source: `app/src/main/**`, `native-engine/src/**`, `tests/**`, `tools/**`.
- `gradle/wrapper/gradle-wrapper.jar` + `gradlew` + `gradlew.bat`.
- Dokumen: `README.md`, `AGENTS_GUIDE.md`, `CHANGELOG.md`, `catatan_release.md`,
  `instruksi_untuk_pengguna.md`, `PRIVACY.md`, `BUG_HUNT_LOG.md`, `DELETE.md`.
- `keystore.properties.example` (template, tanpa password asli).
- Ikon launcher asli: `mipmap-*/ic_launcher*.png`,
  `mipmap-anydpi-v26/*.xml`, `ic_launcher_foreground.png`.
- `app/src/main/assets/css/style.css` dan `css/ai.css` (keduanya dipakai).
