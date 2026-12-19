# git_push_instructions.md — mengunggah delta tanpa terminal

Repo: `https://github.com/MoonVibes0012/Avatar_Mod` (publik, tanpa auth di sesi
ini). Tidak ada kata sandi, kunci, atau Base64 di berkas ini.

## 1. Urutan yang aman (5–10 menit)

1. **Cadangkan dulu**: unduh `VTuberForge-2.1.0-checkpoint-*.zip` (berisi source
   lengkap) sebelum menyentuh repo.
2. **Hapus berkas yang salah tempat** (lihat `DELETED_FILES.md`): buka
   `app/src/main/res/mipmap-hdpi/ic_launcher.xml` → `…` → **Delete file** →
   commit `chore: hapus ikon adaptif salah folder`. Ulangi untuk
   `ic_launcher_round.xml`.
3. **Unggah delta**: ekstrak `VTuberForge-2.1.0-changed-files.zip` ke folder
   kerja. Buka GitHub → **Add file** → **Upload files** → seret **isi folder**
   (bukan ZIP-nya) → commit message:
   `chore: v2.1.0 delta (FASE 0–7)`.
   GitHub akan menimpa berkas dengan path sama; berkas baru muncul sebagai
   tambahan.
4. **Periksa hasil**: buka `CHANGED_FILES.md` di repo, bandingkan jumlah berkas
   dengan commit. Bila ada berkas yang tertinggal (biasanya karena nama folder
   berbeda huruf besar/kecil), unggah ulang berkas itu saja.
5. **Bit executable** tidak bisa diatur lewat web. Setelah unggah, jalankan di
   mesin yang punya terminal:

   ```bash
   git update-index --chmod=+x gradlew tools/*.sh
   git commit -m "chore: pulihkan bit executable skrip"
   git push
   ```

   Tanpa langkah ini, `./gradlew` dan `tools/*.sh` tetap 0644 di repo
   (penyebab INC-05/INC-03 kambuh).

## 2. Bila ZIP delta tidak bisa diunggah (folder terlalu banyak)

Unggah per kelompok, urut dari yang paling penting:

1. `native-engine/src/llm/**` (7 berkas inti + prompt.rs + optimizer/jni/core)
2. `app/src/main/assets/js/**` + `app.html` + `studio.css`
3. `app/src/main/res/**` (ikon adaptif + colors.xml) — sekalian hapus yang lama
4. `tests/**`, `tools/**`, `docs/**`, `*.md`

## 3. Riwayat keystore lama (butuh terminal — untuk Anda, bukan agent)

Audit dulu, **jangan** langsung purge:

```bash
git log --all --name-only -- '*keystore*' '*.jks' '*.b64' 'user_keystore*' | sort -u
```

Bila hasilnya kosong: tidak ada kebocoran di riwayat, tidak perlu tindakan.
Bila ada:

```bash
pip install git-filter-repo
git clone --mirror https://github.com/MoonVibes0012/Avatar_Mod.git repo.git
cd repo.git
git filter-repo --path vtuber-forge-release.jks --path user_keystore_NEW.md --invert-paths
git push --force
```

Setelah force-push: **kunci lama tetap dianggap bocor** — itulah alasan rotasi
ke `EC:1B:48:3E:…:0D:B4` sudah dilakukan. Purge hanya membersihkan salinan,
bukan membatalkan kebocoran.

Alternatif tanpa terminal: hapus repo → buat repo baru dengan nama sama →
unggah ZIP source penuh. Riwayat hilang (termasuk isu/PR), jadi catat dulu apa
yang perlu disimpan.

## 4. Jangan pernah

- Meng-commit `user_keystore_NEW.md`, `*.jks`, `*.keystore`,
  `keystore.properties`, `*.b64`.
- Menaruh sandi di `catatan_release.md`, `HANDOFF.md`, `BUG_HUNT_LOG.md`,
  `INCONSISTENCY_LOG.md`, `DELETE.md`, `instruksi_untuk_pengguna.md`.
- Meng-commit `.so` > 24 MB, `*.gguf`, `*.apk`, `node_modules/`, `target/`.

Bila ragu: `tests/test_file_size.js` dan `tests/test_keystore.js` adalah
gerbangnya — jalankan sebelum commit.
