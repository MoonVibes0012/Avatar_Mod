# FILE_SIZE_POLICY.md — Aturan Ukuran File, Larangan Commit Biner & Perlindungan Rahasia

> Kontrak wajib. Melanggar = commit diblokir / wajib di-purge.
> **§2, §3, §6 adalah aturan keamanan keras — keystore/perahasia sempat bocor ke GitHub, jangan terulang.**

## 1. Latar Belakang
- GitHub memberi peringatan lunak pada file >25 MB dan menolak keras pada >100 MB.
- Batas keras repo ini: **24 MB per file** (margin aman di bawah 25 MB).
- **Keystore + password sempat bocor ke GitHub** (riwayat git & file kerja) → wajib perlindungan berlapis agar tidak terulang.

## 2. 🔴 LARANGAN MUTLAK — RAHASIA & BINER BUILD

### 2.1 Tidak boleh masuk Git (kecil maupun besar) — TANPA PENGECUALIAN

**Keystore & kredensial:**
- `*.keystore`, `*.jks`, `*.p12`, `*.pfx`, `*.pem`, `*.key`
- `keystore.properties`, `keystore.properties.*` (kecuali `keystore.properties.example` yang hanya placeholder)
- `user_keystore*.md`, `user_keystore*`, `*.b64`
- `release.keystore*`, `local.properties`

**Model AI & biner build:**
- `*.apk`, `*.aab`, `*.dex`, `*.class`
- `*.gguf`, `*.safetensors`, `*.bin`
- `*.o`, `*.a`, `*.rlib`
- `node_modules/`, `native-engine/target/`, `app/build/`, `build/`, `.gradle/`, `.kotlin/`

**Dokumen yang sering mengandung rahasia (HANYA boleh commit jika sudah di-redaksi):**
- `git_push_instructions.md`, `instruksi_untuk_pengguna.md`
- `DELETE.md`, `HANDOFF.md`, `BUG_HUNT_LOG.md`, `catatan_release.md`, `RELEASE_BUILD_NOTES.md`
  → tidak boleh ada password, Base64 keystore, private key. **SHA-256 sertifikat boleh** (itu publik/fingerprint).

### 2.2 Pengecualian `.so`
- `.so` **boleh** di-commit (build reproducible/offline) **tetapi tunduk pada §4: ≤ 24 MB**.
- Jika `.so` > 24 MB → **JANGAN split biner** (tidak aman). Solusi berurutan:
  1. Rebuild lebih kecil dulu (matikan Vulkan/OpenCL, strip debug, LTO) sampai ≤ 24 MB; atau
  2. Git LFS: `.gitattributes` berisi `*.so filter=lfs diff=lfs merge=lfs -text`; atau
  3. Jangan commit `.so` — bangun di CI/Gradle (`./gradlew buildRustNdk`).
- Default: rebuild lebih kecil dulu; LFS hanya jika benar-benar butuh.

### 2.3 Pola teks terlarang di file yang di-commit (secret patterns)
Scan file teks (`.md`, `.js`, `.kt`, `.rs`, `.json`, `.yml`, `.properties`, `.txt`) — jika ketemu → **commit diblokir**:
- `storePassword\s*=`, `keyPassword\s*=`, `-storepass`, `-keypass`
- String mirip password 32+ karakter acak di konteks keystore
- `-----BEGIN .*PRIVATE KEY-----`
- Base64 besar (> 4 KB berturut-turut) di `.md`/`.json`/`.txt` yang bukan aset sah
- Nama alias + password di baris yang sama (mis. `vtuberforge` + `=` + nilai)
- **Boleh:** SHA-1 / SHA-256 sertifikat (fingerprint publik) — jangan sampai tertukar dengan password.

## 3. 🛡️ PERLINDUNGAN BERLAPIS — WAJIB DIPASANG

### 3.1 `.gitignore` (wajib memuat semua)
```gitignore
# Keystore & rahasia
*.keystore
*.jks
*.p12
*.pfx
*.pem
*.key
keystore.properties
keystore.properties.*
!keystore.properties.example
user_keystore*.md
user_keystore*
*.b64
release.keystore*
release.keystore.b64
local.properties

# Biner build
*.apk
*.aab
*.dex
*.class
*.gguf
*.safetensors
*.bin
*.o
*.a
*.rlib
node_modules/
native-engine/target/
app/build/
build/
.gradle/
.kotlin/
