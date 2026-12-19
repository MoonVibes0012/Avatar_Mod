# git_push_instructions.md — VTuber Forge 2.1.0 (v25.2)

Tanpa terminal. Semua langkah di bawah bisa dilakukan di GitHub web UI.

## 1. Unggah perubahan (changed-files)

1. Unduh `VTuberForge-2.1.0-changed-files.zip` lalu **ekstrak**.
2. Buka repo → tombol **Add file → Upload files**.
3. Seret **seluruh isi hasil ekstrak** (bukan foldernya, tapi isinya) ke halaman.
   GitHub mempertahankan struktur folder (`app/src/main/assets/js/ai/...` tetap
   di tempatnya).
4. Pesan commit yang disarankan:

   ```
   chore: v2.1.0 delta (FASE 0-5) — llama.rs + 7 modul, Force features, ikon adaptif
   ```

5. **Commit changes**.

Verifikasi: jumlah berkas berubah di halaman commit harus **46**
(lihat `CHANGED_FILES.md`; 44 berkas kode/dokumen + 2 dokumen manifest).

Berkas yang **tidak** ada di ZIP dan tidak perlu diunggah manual:
`app/src/main/jniLibs/*/libplaycanvas_mali_gles3.so` (biner; sudah dipakai
membangun APK) dan `docs/screenshots/**` (bukti uji).

## 2. Hapus berkas (bila ada)

`DELETED_FILES.md` menyatakan **tidak ada** berkas yang perlu dihapus pada
rilis ini. Tidak ada tindakan.

## 3. Pembersihan riwayat (WAJIB, terpisah dari unggahan)

Tiga commit lama masih memuat sandi keystore rilis lama di
`tests/test_keystore.js` (kini sudah diganti pemindai tanpa literal):

- `60c98fb`, `6ffe088`, `ff9090f`

GitHub web UI **tidak bisa** menulis ulang riwayat. Pilih satu:

### Opsi A — `git filter-repo` (butuh terminal, sekali saja)

```bash
pip install git-filter-repo
git clone https://github.com/MoonVibes0012/Avatar_Mod.git
cd Avatar_Mod
# ganti <SANDI_LAMA> dengan sandi lama (jangan simpan berkas ini ke repo)
git filter-repo --replace-text <(printf '<SANDI_LAMA>==>REDACTED\n')
git remote add origin https://github.com/MoonVibes0012/Avatar_Mod.git
git push --force --all
git push --force --tags
```

Setelah itu, **rotasi keystore** (anggap sandi lama sudah bocor) dan perbarui
`docs/security/release_cert.sha256` bila kunci berganti.

### Opsi B — hapus lalu buat ulang repo

1. Repo → **Settings → Danger Zone → Delete this repository**.
2. Buat repo baru dengan nama sama.
3. Unggah `VTuberForge-2.1.0-changed-files.zip` **di atas** salinan bersih
   (tanpa `.git`), atau unggah source lengkap dari mesin yang punya terminal.

Opsi B menghapus seluruh riwayat — semua commit, issue, dan bintang ikut
hilang. Opsi A mempertahankan riwayat tetapi menulis ulang hash commit.

## 4. Setelah push

- Buka `docs/security/release_cert.sha256` di GitHub dan pastikan isinya
  `EC:1B:48:3E:…:B5:0D:B4`.
- Jalankan ulang `node tests/run_all.js` di mesin ber-toolchain; target
  68/68 (butir riwayat hanya hijau setelah langkah 3).
- Unggah dua APK dari `VTuberForge-2.1.0-release-files.zip` ke halaman
  **Releases** (keduanya perlu: arm64-v8a dan armeabi-v7a).

## Jangan pernah

- Meng-commit `keystore.properties`, `*.jks`, sandi, atau Base64 keystore.
- Mengunggah ZIP source penuh (paket ini sengaja hanya berisi delta).
