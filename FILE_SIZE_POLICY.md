# FILE_SIZE_POLICY.md — Aturan Ukuran File & Larangan Commit Artefak Biner

> Kontrak wajib. Melanggar = commit diblokir / wajib di-purge.

## 1. Latar Belakang
GitHub memberi peringatan lunak pada file >25 MB dan menolak keras pada >100 MB.
Batas keras repo ini: **24 MB per file** (margin aman di bawah 25 MB).
Melampaui batas membuat repo lambat di-clone, merusak riwayat, dan berisiko ditolak GitHub.

## 2. Larangan Mutlak: File Biner Hasil Build TIDAK BOLEH Di-commit
Pola berikut **DILARANG masuk Git** **kecuali `.so`**(kecil maupun besar):
- `*.apk`, `*.aab`, `*.dex`, `*.class`
- `*.gguf`, `*.safetensors`, `*.bin` (model AI)
- `*.keystore`, `*.jks`, `keystore.properties`, `user_keystore*.md`, `*.b64`
- `node_modules/`, `native-engine/target/`, `app/build/`, `build/`, `.gradle/`
- `*.o`, `*.a`, `*.rlib`, `git_push_instructions.md`, `instruksi_untuk_pengguna.md`

Jika pernah ter-commit → **wajib purge** dengan `git filter-repo --invert-paths` sebelum push.
`.gitignore` wajib memblokir semua pola di atas.

## 3. Batas Keras: Tidak Ada File di Repo > 24 MB
Berlaku untuk source/aset yang memang harus di-commit (`.rs`, `.js`, `.css`, `.html`,
`.md`, `.json`, `.woff2`, `.so`, dsb.). Setiap file **wajib ≤ 24 MB** (jika lebih maka **buat file baru**, **file baru wajib connect ke projek**).

Verifikasi sebelum commit:
```bash
find . -type f -not -path './.git/*' -not -path './node_modules/*' \
  -not -path './native-engine/target/*' -not -path './app/build/*' \
  -not -path './build/*' -size +24M
