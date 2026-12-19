# DELETED_FILES.md — berkas yang HARUS dihapus di GitHub

Hapus lewat web: buka berkas → tombol `…` (kanan atas) → **Delete file** → commit.

| Path | Alasan |
|---|---|
| `app/src/main/res/mipmap-hdpi/ic_launcher.xml` | `adaptive-icon` di folder densitas ditolak `aapt2` ("requires v26"); penggantinya ada di `mipmap-anydpi-v26/` |
| `app/src/main/res/mipmap-hdpi/ic_launcher_round.xml` | `adaptive-icon` di folder densitas ditolak `aapt2` ("requires v26"); penggantinya ada di `mipmap-anydpi-v26/` |

Bila tidak dihapus, `./gradlew assembleRelease` akan gagal dengan pesan
`android:icon` tidak valid, dan `tests/test_inconsistency.js` INC-04 tetap merah.
