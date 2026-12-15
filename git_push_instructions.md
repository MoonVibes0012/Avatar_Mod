# git_push_instructions.md — cara mengunggah VTuber Forge 2.1.0 sendiri

Sesi ini **tidak** melakukan `git push`, `gh release create`, atau menyentuh
kredensial GitHub Anda (sesuai aturan). Semua perubahan ada di working tree
repo lokal/ZIP source. Ikuti langkah ini di komputer Anda.

Repo: `https://github.com/MoonVibes0012/Avatar_Mod` (branch `main`).

---

## 0. Sebelum mulai — pastikan tidak ada rahasia

```bash
cd Avatar_Mod
git status --short
git ls-files | grep -Ei 'keystore|\.jks$|\.so$|\.apk$|\.gguf$|node_modules|dummy' && echo "ADA YANG HARUS DIBERSIHKAN" || echo "aman"
```

Kalau ada yang muncul, ikuti `DELETE.md` (bagian 3) lebih dulu. **Jangan pernah**
meng-commit `keystore.properties`, `release.keystore`, atau `user_keystore.md`.

---

## 1. Siapkan identitas & remote

```bash
git config user.name  "Nama Anda"
git config user.email "email@anda.dev"

git remote -v                     # pastikan origin benar
# kalau belum ada:
git remote add origin https://github.com/MoonVibes0012/Avatar_Mod.git
git fetch origin
git checkout main
```

## 2. Commit bertahap (lebih mudah di-review)

```bash
# a) perbaikan inti & pengunci bug
git add native-engine/src app/src/main/java app/src/main/assets/js
git commit -m "fix(llm): hapus stub dari rilis, GGUF v3 reader/writer, quantizer+optimizer

- compile_error! bila jni-bridge tanpa llm (stub tak bisa ikut APK)
- gguf.rs: reader v1-v3, validasi layout, split multi-part, writer align
- quantizer.rs: F16/Q8_0/Q4_0; optimizer.rs: prune + re-quant + varian
- performance_guard: sanitasi dt, ring buffer O(1)
- panel AI: deteksi stub + diagnostik ABI/.so/loadLibrary"

# b) packaging & resource
git add app/build.gradle.kts app/src/main/AndroidManifest.xml app/proguard-rules.pro \
        app/src/main/res app/src/main/assets/css app/src/main/assets/app.html
git commit -m "build(android): extractNativeLibs, useLegacyPackaging, proguard, adaptive icon

- verifyNativeLibs memblokir assembleRelease tanpa .so asli
- hapus mipmap-*/dummy, tambah adaptive icon (API 26+)
- VTF_RUST_FEATURES default llm,jni-bridge"

# c) fitur & UI
git add app/src/main/assets/js/ui app/src/main/assets/js/ai app/src/main/assets/js/entities app/src/main/assets/js/morph
git commit -m "feat(ui): 18 menu + 18 inspector, model optimizer, avatar 6.5 kepala, vision v2"

# d) test & alat
git add tests tools
git commit -m "test: 32 berkas JS (525 assertion) + audit ARM/build_jar; GGUF compat"

# e) dokumen
git add README.md AGENTS_GUIDE.md CHANGELOG.md catatan_release.md \
        instruksi_untuk_pengguna.md BUG_HUNT_LOG.md DELETE.md package.json
git commit -m "docs: catatan rilis 2.1.0, BUG_HUNT_LOG, DELETE.md, panduan build"
```

Periksa sekilas sebelum push:

```bash
git log --oneline -5
git diff --stat origin/main..HEAD | tail -3
```

## 3. Push

```bash
git push origin main
```

Bila ditolak (`non-fast-forward`), **jangan** `--force`. Tarik dulu:

```bash
git pull --rebase origin main
# selesaikan konflik bila ada, lalu
git push origin main
```

## 4. Rilis (tag) — opsional

`.apk` tidak di-commit. Unggah manual ke GitHub Releases:

```bash
git tag -a v2.1.0 -m "VTuber Forge 2.1.0 — no stub, ARM/GGUF compat, Guardrails v2"
git push origin v2.1.0
```

Lalu di web GitHub: **Releases → Draft a new release → pilih tag `v2.1.0`**,
lampirkan berkas dari `VTuberForge-2.1.0-release-files.zip`:

- `app-arm64-v8a-release.apk`
- `app-armeabi-v7a-release.apk`
- `catatan_release.md`, `PRIVACY.md`

Jangan lampirkan `user_keystore.md` dalam bentuk apa pun.

## 5. Membangun ulang artefak (di mesin Anda, bukan di git)

```bash
# 1) pustaka native (butuh NDK 27.2.12479018 + llama.cpp statis)
export ANDROID_NDK_HOME=$HOME/Android/Sdk/ndk/27.2.12479018
./gradlew buildRustNdk
tools/check_arm_compat.sh          # WAJIB lulus sebelum rilis

# 2) APK
cp keystore.properties.example keystore.properties   # isi password Anda
./gradlew assembleRelease

# 3) verifikasi
unzip -l app/build/outputs/apk/release/app-arm64-v8a-release.apk | grep libplaycanvas
apksigner verify --verbose app/build/outputs/apk/release/app-arm64-v8a-release.apk
```

`verifyNativeLibs` akan **menggagalkan** build bila `.so` tidak ada — itu
disengaja, supaya APK tanpa LLM tidak pernah terkirim lagi.

## 6. Kalau CI yang membangun

`.github/workflows/android.yml` berjalan manual (`workflow_dispatch`).
Tambahkan secret berikut di **Settings → Secrets and variables → Actions** bila
ingin APK ter-sign di CI:

| Secret | Isi |
|---|---|
| `KEYSTORE_BASE64` | `base64 -w0 release.keystore` |
| `KEYSTORE_PASSWORD` | password store |
| `KEY_ALIAS` | `vtuberforge` |
| `KEY_PASSWORD` | password key |

Workflow men-decode keystore ke `$RUNNER_TEMP` (bukan ke repo) lalu menghapusnya
di langkah terakhir.

## 7. Checklist akhir

- [ ] `git ls-files` bersih dari keystore/`.so`/`.apk`/`.gguf`
- [ ] `node tests/run_all.js` → 32/32 lulus
- [ ] `cargo test --lib` → 135 lulus, `cargo clippy -- -D warnings` → 0
- [ ] `tools/check_arm_compat.sh` lulus untuk kedua ABI
- [ ] `apksigner verify` → `Verifies`
- [ ] `user_keystore.md` disimpan offline, tidak ikut terunggah
