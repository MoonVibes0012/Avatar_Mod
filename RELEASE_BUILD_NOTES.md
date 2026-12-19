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

Semua langkah dijalankan di mesin ini (Linux 2 vCPU, JDK 17, SDK 35,
NDK 27.2.12479018).

| Langkah | Status | Bukti |
|---|---|---|
| `cargo test --lib` | ✅ | 261 uji lulus, 0 gagal |
| `cargo clippy --all-targets -- -D warnings` | ✅ | bersih (tanpa feature & dengan `--features llm`) |
| `cargo ndk -t arm64-v8a … --release --features llm,jni-bridge` | ✅ | `libplaycanvas_mali_gles3.so` 5.650.512 B |
| `cargo ndk -t armeabi-v7a …` | ✅ | 4.048.116 B |
| `bash tools/audit_libcxx.sh` | ✅ | 0 peringatan, `p_align` 16 KB (arm64), 493/498 penanda llama, 0 stub |
| `./gradlew assembleRelease` | ✅ | BUILD SUCCESSFUL, 47 task |
| `apksigner verify --print-certs` | ✅ | SHA-256 `ec1b483e…6b50db4` = `docs/security/release_cert.sha256` |
| `node tests/run_all.js` | 67/68 | merah: `test_keystore.js` (riwayat git, butuh force-push) |

### APK

| Berkas | Ukuran | SHA-256 |
|---|---|---|
| `app-arm64-v8a-release.apk` | 4.645.344 B | `b555e9af92cd6895e3df1c868286d9a411d72ee02eeca7b6f13579d28190ae72` |
| `app-armeabi-v7a-release.apk` | 4.417.388 B | `66a0f8e8df7f478b7fec0e5e03fabfd751eca218375f5640000ea645c0a8728e` |

APK dipecah per ABI (`splits.abi`), jadi **keduanya** perlu diunggah; pengguna
memilih sesuai arsitektur perangkat.

### Yang belum bisa dilakukan di mesin ini

- **Uji di perangkat**: tidak ada `adb`/emulator/KVM. Semua angka performa
  berasal dari x86_64 dan ditandai demikian di `docs/llama_perf_profile.json`.
- **Pembersihan riwayat git**: 3 commit lama masih memuat sandi keystore lama.
  Butuh `git filter-repo` + force-push (lihat `git_push_instructions.md`).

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
