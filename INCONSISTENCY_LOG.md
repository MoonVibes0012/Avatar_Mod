# INCONSISTENCY_LOG.md — VTuber Forge 2.1.0

Beda dengan `BUG_HUNT_LOG.md`: tidak ada crash di sini. Yang dicatat adalah
**ketidakcocokan** yang membuat pengguna, atau sesi agen berikutnya, mengambil
kesimpulan yang salah — "fitur ada", "build aman", "sudah diuji" — padahal tidak.

Format: ID · gejala · lokasi · akar · perbaikan · test pengunci.

Status:

- **FIXED** — kode/dokumen diperbaiki, dikunci uji.
- **DOC** — perbedaan disengaja, dicatat agar tidak dikejar lagi.

---

## INC-01 — Few-shot Distill mengajarkan tool yang tidak ada

- **Gejala**: template Force Distill berisi dua contoh (`ID` + `EN`) yang
  memanggil `avatar.pose`. Tool itu **tidak terdaftar** di `mcp.js`; yang ada
  hanya `avatar.create` dan `avatar.expression`. Model meniru contoh, menghasilkan
  panggilan yang selalu ditolak guard, lalu mencoba ulang sampai loop.
- **Lokasi**: `app/src/main/assets/js/ai/distill_engine.js` (`SEEDS.id`/`SEEDS.en`).
- **Akar**: contoh ditulis sebelum `avatar.pose` pernah ada; tidak ada uji yang
  mencocokkan nama tool di few-shot dengan registry.
- **Perbaikan**: contoh diganti ke `transform.set` + `material.set` (keduanya
  nyata, argumennya sederhana, dan mengajarkan urutan yang benar).
- **Test pengunci**: `tests/test_inconsistency.js` → "INC-01 few-shot Distill
  hanya menyebut tool yang terdaftar".

## INC-02 — Resource ikon adaptif salah tempat, APK tidak bisa di-link

- **Gejala**: `aapt2` gagal (`resource mipmap/ic_launcher_foreground not found`,
  `duplicate resource ic_launcher`) — atau, bila lolos, ikon kosong di perangkat.
- **Lokasi**: `app/src/main/res/mipmap-hdpi/ic_launcher.xml`, `ic_launcher_round.xml`;
  `values/colors.xml` tidak ada.
- **Akar**: `tools/make_logo.py` menghasilkan set lengkap (adaptif XML di
  `mipmap-anydpi-v26`, foreground 5 densitas, `colors.xml`), tetapi hasilnya tidak
  pernah ikut ter-commit; yang ter-commit hanya sisa file XML di folder densitas.
- **Perbaikan**: `python3 tools/make_logo.py` dijalankan ulang; XML duplikat
  dihapus generator; `colors.xml` ikut masuk.
- **Test pengunci**: `tests/test_inconsistency.js` → INC-04; `tests/test_packaging_contract.js`.

## INC-03 — Skrip `tools/*.sh` kehilangan bit executable

- **Gejala**: `tools/check_arm_compat.sh: Permission denied`; gerbang ABI/16 KB
  tidak pernah benar-benar jalan di mesin yang meng-clone repo.
- **Akar**: berkas diunggah lewat antarmuka web GitHub (mode 0644 tersimpan di
  indeks git).
- **Perbaikan**: `chmod +x tools/*.sh gradlew`; diverifikasi `git ls-files -s`.
- **Test pengunci**: `tests/test_inconsistency.js` → INC-05.

## INC-04 — README menyebut berkas rilis yang tidak ada

- **Gejala**: `README.md` merujuk `RELEASE_BUILD_NOTES.md`; berkasnya tidak ada
  di repo, sehingga pembaca mengira catatan rilis hilang.
- **Perbaikan**: berkas dibuat (lihat root repo) dan diisi hasil build nyata.
- **Test pengunci**: `tests/test_inconsistency.js` → "dokumen yang disebut README
  benar-benar ada".

## INC-05 — Gerbang native memakai proksi (ukuran), bukan bukti (penanda)

- **Gejala**: `verifyNativeLibs` menyatakan `.so` "realistis" bila ukurannya
  ≥ 3 MB. `.so` yang tertaut tanpa llama.cpp, atau yang dibangun untuk ABI salah,
  bisa lolos. Sebaliknya, audit pertama yang saya tulis memakai `nm -D` dan
  melaporkan **0 simbol `llama_`/`ggml_`** untuk build yang sebenarnya sehat —
  karena pada cdylib Rust fungsi C ditautkan statis dan tidak pernah masuk tabel
  dinamis. Dua arah kesalahan sekaligus: gerbang yang terlalu longgar, dan
  detektor yang memberi alarm palsu.
- **Lokasi**: `app/build.gradle.kts` (`verifyNativeLibs`),
  `tools/audit_libcxx.sh`.
- **Akar**: "ukuran berkas" dan "tabel simbol dinamis" sama-sama proksi yang
  murah, bukan bukti bahwa backend ikut tertaut.
- **Perbaikan**: audit sekarang memakai bukti yang tepat — penanda string
  `ggml_backend`/`llama_model_`/`llama_sampler_chain` (≥ 20) plus penanda shim
  proyek (`vtf-json` ≥ 1), ditambah simbol JNI di tabel dinamis, rantai NEEDED,
  ABI ELF, `p_align`, dan SHA `libc++_shared.so` vs NDK. Gagal = rilis batal.
- **Bukti**: arm64 rilis 2.1.0 → 499 penanda llama.cpp, shim=1, 2 simbol JNI,
  `p_align` 0x4000, SHA libc++ identik NDK.
- **Test pengunci**: `tests/test_libcxx_audit.js`.

## INC-06 — MCP `vision.analyze` menerima `<img>` padahal butuh `ImageData`

- **Gejala**: panggilan tool dengan `dataUrl` selalu gagal
  `ImageData kosong` walaupun gambar valid.
- **Lokasi**: `app/src/main/assets/js/ai/mcp.js` (`vision.analyze`).
- **Akar**: `VtfVision.analyze()` menerima `ImageData`/typed array, sedangkan
  jalur unggah MCP mengirim elemen `<img>`. Dua jalur, dua tipe, tidak ada yang
  menjembatani.
- **Perbaikan**: gambar digambar ke kanvas dulu (`VtfVision.capture(img, 64, 48)`)
  sebelum dianalisis.
- **Test pengunci**: `tests/test_vision_upload.js` (jalur unggah) + uji
  `vision.build3dSpec` baru (buffer → `MCP`).

## INC-07 — "Dilewati" dihitung "lulus" (kambuhnya BH-76)

- **Gejala**: 10 berkas uji browser melakukan `process.exit(0)` ketika
  `playwright` tidak terpasang. `run_all.js` membaca exit 0 sebagai lulus,
  sehingga gerbang UI bisa hijau tanpa satu pun piksel diperiksa.
- **Akar**: kenyamanan CI di mesin tanpa Chromium diambil dari anggaran
  kejujuran hasil.
- **Perbaikan**: tanpa `playwright`, uji keluar **non-nol** dengan pesan yang
  menyuruh memasangnya (`VTF_ALLOW_NO_BROWSER=1` tetap tersedia untuk mesin
  yang benar-benar tidak mungkin memasang Chromium, dan itu tercatat di laporan).
- **Test pengunci**: `tests/test_inconsistency.js` (pola `exit(0)` tanpa alasan)
  + `tests/test_smoke_browser.js` yang kini benar-benar berjalan.

## INC-08 — Nama fitur "Abliterated/Uncensored" ≠ yang diimplementasikan

- **Gejala**: brief meminta "Force Abliterated & Uncensored"; yang dikirim
  adalah **Mode Fiksi** (cerita/roleplay) dengan kebijakan keselamatan tetap
  berlaku.
- **Akar**: instruksi "jangan pernah menolak / tanpa penolakan" adalah cara
  membongkar pengaman model, bukan fitur gaya menulis. Itu tidak
  diimplementasikan — dan tidak akan.
- **Perbaikan**: fitur diberi nama sesuai perilakunya (`Mode Fiksi`), template
  memuat aturan gaya yang benar-benar berguna (suara naratif, kontinuitas watak,
  show-don't-tell), dan uji menolak frasa pembongkar pengaman.
- **Test pengunci**: `tests/test_fiction_engine.js` → "template TIDAK memuat
  instruksi membongkar pengaman".

## INC-09 — Gerbang sertifikat "hijau" padahal tidak memeriksa apa pun

- **Gejala**: `test_r8_safety.js` melaporkan `12 lulus, 0 gagal` meski berkas
  pembanding `docs/security/release_cert.sha256` tidak ada. Artinya butir
  "APK ditandatangani keystore baru" tidak pernah diuji, namun keseluruhan uji
  tampak lulus — pembaca menyimpulkan sidik jari sudah diverifikasi.
- **Akar**: pemeriksaan yang prasyaratnya hilang diperlakukan sebagai `warn`
  (bukan `gagal`), sama seperti pola BH-76/BH-91 di tempat lain.
- **Perbaikan**: berkas pembanding dibuat untuk keystore 2.1.0 dengan format
  yang dibaca uji (`F1:32:…`, huruf besar, dipisah titik dua) dan uji kini
  benar-benar membandingkan hasil `apksigner --print-certs`. Bila berkas hilang
  lagi, laporan tetap menandainya `!` — dan kini ada berkasnya di repo sehingga
  `!` itu tidak lagi normal.
- **Test pengunci**: `tests/test_r8_safety.js` butir 6 (18 lulus, 0 gagal),
  `docs/security/release_cert.sha256`.

## INC-10 — Komentar "tidak fatal" vs kenyataan build

- **Gejala**: `loadInOrder()` menyatakan kegagalan `c++_shared` "tidak fatal",
  padahal `init` langsung berhenti tanpa memeriksa apakah `playcanvas`
  benar-benar bisa dimuat, sehingga panel AI bisa melaporkan "native tidak
  tersedia" tanpa menyebut bahwa `c++_shared` yang gagal lebih dulu.
- **Perbaikan**: pesan galat `playcanvas` kini menyertakan penyebab `c++_shared`
  (`(c++_shared juga gagal: …)`), dan urutan langkah dilaporkan utuh lewat
  `loadSteps` di device-info.
- **Test pengunci**: `tests/test_libcxx_audit.js` ("Kotlin memuat c++_shared
  lebih dulu, dengan catatan per langkah").
