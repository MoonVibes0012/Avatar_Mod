# USER_HUNTER_LOG.md — pengguna normal, ceroboh, dan "masuk akal tapi bug"

Catatan hasil uji peran pengguna. Setiap baris berasal dari uji yang benar-benar
dijalankan (`tests/test_user_hunter_*.js`, Playwright Chromium, 3 viewport:
360×640, 412×915, 480×854) atau dari inspeksi statis yang disebut metodenya.

Mesin sesi: Linux 2 vCPU / 3,9 GB RAM, tanpa perangkat Android, tanpa
`/dev/kvm` dan tanpa docker → **redroid tidak mungkin dijalankan**. Semua uji
"di perangkat" di bawah karena itu **tidak** diklaim; yang ada adalah uji
browser nyata + inspeksi biner.

## 1. Pengguna normal (alur yang diharapkan berjalan)

| Langkah | Hasil | Bukti |
|---|---|---|
| Buka aplikasi → layar utama tampil | OK | `test_user_journey.js`, `test_ui_contract.js` |
| Menu/Inspector/AI Settings terbuka | OK | `test_effort_ui.js`, `test_panel_*` (suite) |
| Upload gambar → Bangun 3D | OK (primitif dibuat, panel spec tampil) | `test_image_to_3d.js` 14/14 |
| Chat NLU tanpa model | OK ("Avatar dasar dibuat.") | `test_nlu_no_fc.js` |
| Chat dengan model native | Tidak dapat diuji di sini (tanpa APK/`.so`) | jalur disimulasikan lewat bridge palsu di `test_user_hunter_fc.js` |
| Ganti level Effort 5 tingkat | OK, badge + readout berubah, tersimpan | `test_effort_ui.js` |
| Muat/lepas model | OK pada jalur UI (bridge palsu); perilaku native belum diuji | `test_model_optimizer_load.js` |
| Save/Load proyek, ekspor/impor | OK | `test_user_journey.js`, `test_save_*` |
| Undo/redo setelah 3D | OK (satu entri undo per batch) | `test_user_hunter_fc.js` (atomisitas) |

## 2. Pengguna ceroboh (sengaja tidak masuk akal)

| Perilaku | Hasil | Catatan |
|---|---|---|
| Tekan Kirim 6× dalam 600 ms | Aman: satu perintah dijalankan, input bersih, tidak ada objek ganda | `test_user_hunter_abuse.js` |
| Buka-tutup chat 8× beruntun | Aman: panel tetap 337 px, tidak ada pageerror | idem |
| Kirim 10.000 karakter | Aman: dijawab < 1,6 dtk, input bersih | idem |
| Kirim hanya spasi / newline / emoji | Aman: pesan "Tulis perintah dulu…" / "belum mengenali" | `test_nlu_no_fc.js` |
| Tekan "Bangun 3D" tanpa gambar | Aman: tidak ada objek baru, tidak ada undo baru | `test_user_hunter_abuse.js` |
| Tekan Bangun 3D 10× beruntun | Aman: batch atomik, tidak ada sisa objek | `test_user_hunter_fc.js` |
| Upload gambar rusak / fitur `null` / NaN | Aman: error terstruktur, scene tidak berubah | `test_user_hunter_fc.js` |
| Lepas model di tengah chat | Aman: jawaban tetap keluar (NLU) atau pesan `⚠` | idem |
| JNI melempar (`nativeRequest` gagal) | Aman: pesan `⚠` + entri crash log | idem, `test_nlu_no_fc.js` |
| JNI menjawab OOM setelah model dimuat | Aman: NLU menjalankan perintah, crash log mencatat | `test_user_hunter_fc.js` |
| 10 perintah dikirim beruntun | Aman: antrean tidak saling menimpa | idem |
| Command Palette dibuka saat model error | Aman: tidak melempar | `test_user_hunter_abuse.js` |
| Rotate/layar mati/background, cabut izin kamera, airplane mode | **Tidak diuji** — butuh perangkat/emulator | — |
| Uninstall/reinstall, RAM/disk penuh di perangkat | **Tidak diuji** — butuh perangkat | — |
| Nama berkas unicode/spasi/panjang saat impor `.gguf` | Tidak diuji end-to-end (butuh jembatan native) | jalur penamaan ada di `jni_bridge` (escape JSON) |

## 3. "Masuk akal tapi ternyata bug" (yang ditemukan sesi ini)

| Dugaan perilaku | Kenyataan | Status |
|---|---|---|
| "Badge Upaya kecil, tidak mungkin merusak header" | Di 320 px tombol tutup terdorong 44 px keluar layar | Diperbaiki (BH-99) + uji pengunci |
| "`validate()` boleh dipanggil berkali-kali" | Stop sequence bertambah tiap panggilan (6→7→8) | Diperbaiki (BH-98) + uji idempotensi |
| "Optimizer bilang sukses berarti berkas bisa dimuat" | Tidak: tidak ada validasi keluaran | Diperbaiki (BH-100) + `optimize_validate` |
| "Chat pasti menjawab karena NLU ada" | Dulu tidak: exception lolos ke handler tombol | Diperbaiki (BH-96/97) + 2 berkas uji |
| "Ikon adaptif sudah ada, build aman" | XML ada di folder densitas → aapt menolak | Diperbaiki (BH-102) |
| "`release_cert.sha256` sudah dibuat" (BH-95) | Berkasnya tidak ada; uji tetap lulus | Diperbaiki (BH-101) |
| "Sertifikat F1:32 masih berlaku" (kebijakan R8) | Sudah dicabut | Diperbaiki (INC-12) |

## 4. Yang tidak bisa diklaim

- **Tidak ada uji di perangkat Android/redroid.** Tidak ada `/dev/kvm`, tidak
  ada docker, tidak ada `adb`. Semua pernyataan "di perangkat" pada brief
  **tidak** dipenuhi dan tidak akan diklaim.
- **Tidak ada APK** untuk diuji, karena SDK/NDK/keystore tidak tersedia di
  mesin ini (lihat `RELEASE_BUILD_NOTES.md`).
- Uji beban nyata (model 1,5B di ponsel 3 GB) belum dilakukan; angka performa
  di `docs/llama_perf_profile.json` berasal dari mesin x86 sesi ini dan
  **bukan** proyeksi performa ponsel.

---

## 5. Sesi 19 Desember 2026 (v25.2) — pengguna ceroboh pada model nyata

Pengujian dilakukan dengan menjalankan model **Qwen 1.5B DeepSeek-distill**
sungguhan (`tools/run_qwen_features.js`), bukan model tiruan. Hasil mentah:
`docs/llama_bench_qwen15b.json`.

| Perilaku ceroboh | Hasil | Tindakan |
|---|---|---|
| Permintaan singkat tanpa konteks ("buat kotak") | Model menulis 32 token spasi kosong karena grammar mengizinkan spasi tak terbatas | Memperbaiki grammar (C-16), dikunci `test_force_features_v25.js` |
| Meminta tool A tetapi model mengisi argumen tool B | Terjadi sungguhan: `scene.add_box` dengan `{"pos":[1,1]}` | Grammar nama↔args (C-17) |
| Menekan "Thinking" tetapi model menjawab langsung | Terjadi: instruksi `<think>` diabaikan 1.5B | Prefill `<think>` (C-18) |
| Balasan panjang berisi giliran pengguna palsu | Terjadi 2× dalam satu jawaban | Stop sadar-template (C-19), batas system prompt (C-20) |
| Model mengulang penanda giliran 30× | Terjadi; guard lama melewatkannya karena teks panjang | Cek karakter ekor untuk semua panjang (C-21) |
| Anggaran pikir kecil pada soal aritmetika | Penalaran terpotong sebelum `</think>` | Lantai 192 token untuk fitur penalaran (C-22); parser menandai `open` |

### Yang tetap tidak bisa diklaim

- **Tidak ada uji di perangkat.** Mesin ini tidak punya `adb`, emulator, atau
  `/dev/kvm`. APK dibangun dan ditandatangani, tetapi tidak pernah dipasang.
- **Tidak ada uji tekan (spam tap, rotate, cabut izin) yang baru** — uji itu
  sudah ada di `tests/test_user_hunter_*.js` dan dijalankan ulang di suite
  (hijau), tetapi tidak diperluas di sesi ini karena butuh perangkat/WebView
  nyata untuk memberi bukti baru.
