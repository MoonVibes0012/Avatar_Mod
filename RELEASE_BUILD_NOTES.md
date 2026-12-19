# RELEASE_BUILD_NOTES.md — VTuber Forge 2.1.0 (build 210)

Catatan build rilis. **Bukan** berisi kata sandi/keystore: hanya sidik jari
SHA-256 sertifikat (publik) dan hasil verifikasi.

## Sidik jari sertifikat rilis

```
SHA-256: EC:1B:48:3E:48:1A:A2:13:E5:FD:5A:97:AC:D9:40:F4:10:E9:ED:91:8C:7C:64:D8:CA:7F:8A:44:26:B5:0D:B4
```

Sumber tunggal: `docs/security/release_cert.sha256`. Berkas keystore, alias,
dan sandi **tidak** disimpan di repo maupun di dokumen ini (lihat
`FILE_SIZE_POLICY.md` §2).

Sertifikat lama (`F1:32:…`, `C0:B1:…`) dicabut. Pengguna versi lama **wajib
uninstall** sebelum memasang 2.1.0 (Android menolak pembaruan lintas
sertifikat: `INSTALL_FAILED_UPDATE_INCOMPATIBLE`).

## Status build pada sesi ini (19 Desember 2026)

| Langkah | Status | Catatan |
|---|---|---|
| `cargo test --lib` | ✅ lulus | 220 uji, 0 gagal |
| `node tests/run_all.js` | lihat laporan | suite JS dijalankan ulang di akhir sesi |
| `cargo ndk … --release --features llm,jni-bridge` | ⛔ tidak dijalankan | NDK 27 tidak terpasang di mesin sesi ini; kode Rust lolos `cargo check` dengan feature tersebut |
| `./gradlew assembleRelease` | ⛔ tidak dijalankan | JDK 17 + Android SDK tidak tersedia di mesin sesi ini |
| APK ter-sign | ⛔ tidak ada | Butuh SDK/NDK **dan** berkas `vtuber-forge-release.jks`; keduanya tidak ada di mesin sesi ini |
| Verifikasi sertifikat APK | ⛔ belum bisa | tidak ada APK untuk diperiksa |

**Tidak ada klaim "APK sudah dibangun" pada sesi ini.** Yang diserahkan:
perubahan kode + dokumen + ZIP delta, plus instruksi build di mesin yang
memiliki toolchain (lihat `git_push_instructions.md`).

## Yang harus dijalankan di mesin dengan toolchain

```bash
# 1) native
cd native-engine
cargo ndk -t arm64-v8a -t armeabi-v7a -o ../app/src/main/jniLibs \
  build --release --features llm,jni-bridge
# 2) APK
cd ..
./gradlew assembleRelease
# 3) verifikasi sertifikat (harus sama dengan docs/security/release_cert.sha256)
apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk
```

Kriteria lulus: `apksigner` mencetak sidik jari di atas, APK memuat
`lib/arm64-v8a/libplaycanvas_mali_gles3.so` + `lib/armeabi-v7a/…` +
`libc++_shared.so` di kedua ABI, dan `llvm-nm` tidak menemukan simbol
`vtf_stub_*`.

## Perubahan yang memengaruhi rilis

- Crash diagnostics: panel `Ctrl/⌘+Shift+E`, ring buffer 40 entri, penangkapan
  `error` + `unhandledrejection` + kegagalan JNI.
- Chat tidak lagi bisa "mati": `VtfLocalAi.chat()` selalu mengembalikan pesan.
- Model Optimizer memvalidasi hasil sebelum menyatakan sukses (header GGUF,
  offset, `block_count`, sisa metadata `split.*`).
- Pengaturan Upaya 5 tingkat + badge di header chat.
- 7 berkas inti `native-engine/src/llm/llama/` dinaikkan: deteksi template,
  cache grammar, tangga eskalasi, anggaran pikir, pembundelan streaming,
  metrik profil.
