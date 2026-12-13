# Instruksi untuk Pengguna — VTuber Forge 2.1

Panduan singkat dari instalasi sampai siaran. Tidak perlu akun, tidak perlu
internet.

---

## 1. Memasang aplikasi

1. Unduh APK yang sesuai perangkat:
   - **arm64-v8a** — hampir semua HP Android 2017 ke atas (disarankan).
   - **armeabi-v7a** — perangkat 32-bit lama.
2. Buka berkas APK → izinkan "Instal dari sumber ini" bila diminta.
3. Versi rilis ditandatangani; kalau muncul "aplikasi tidak terpasang", hapus
   versi lama (data scene akan hilang, ekspor dulu).

Syarat sistem:

| Komponen | Minimum | Disarankan |
| --- | --- | --- |
| Android | 8.0 (API 26) | 12+ |
| RAM | 3 GB | 6 GB |
| Penyimpanan | 200 MB | 2 GB (untuk model .gguf) |
| GPU | OpenGL ES 3.0 | ES 3.2, Mali/G58 ke atas |

---

## 2. Saat pertama dibuka

Splash native muncul ±0,9 detik, lalu editor. Kamu akan melihat penjelasan
izin **kamera** — pilih **Lanjut** kalau ingin memakai face tracking, atau
**Nanti** kalau hanya ingin mengedit model. Menolak izin tidak mematikan
aplikasi: editor, render, ekspor, dan AI tetap jalan.

Izin lain diminta saat fiturnya dipakai:

- **Mikrofon** — saat menekan tombol lip-sync audio.
- **Berkas/Foto** — saat mengimpor `.vrm`, `.glb`, atau `.gguf`.

---

## 3. Memuat avatar

1. Ketuk **Import** di toolbar → pilih `.vrm` atau `.glb`.
2. Model muncul di viewport. Gunakan satu jari untuk orbit, dua jari untuk
   zoom, ketuk untuk memilih objek.
3. Panel kanan: ubah transform, material (warna, gloss, metalness), dan
   morph/shape key.
4. **Simpan**: menu → Save. Berkas tersimpan di penyimpanan aplikasi
   (`vtf-engine/2`), ikut terhapus bila aplikasi di-uninstall.

Ekspor: **Export → OBJ / GLB / PNG**. OBJ paling kompatibel untuk Blender;
GLB mempertahankan material.

---

## 4. Face tracking

1. Buka **Tracking** → aktifkan kamera.
2. Hadapkan wajah ke cahaya, Jarak 40–70 cm.
3. Kalau ruangan redup, aplikasi **menahan pose terakhir** alih-alih membuat
   kepala bergetar — ini disengaja (anti-blur).
4. Slider **Smoothing** mengatur kecepatan reaksi:
   - ke kiri = lebih responsif, sedikit jitter;
   - ke kanan = lebih halus, sedikit tertinggal.

Gestur yang dikenali: angguk, geleng, lambaian tangan, bicara, kedip, senyum,
alis naik, jempol, telapak terbuka. Aktifkan di **Tracking → Gestures**.

---

## 5. Lip-sync

Dua mode:

- **Teks** — tempel kalimat, avatar mengucapkan viseme yang sesuai
  (a/i/u/e/o, m/b/p, f/v). Cocok untuk dialog yang sudah ditulis.
- **Audio** — nyalakan mikrofon; volume suara menggerakkan mulut dengan
  attack/release agar tidak "klep-klep".

Kalibrasi sekali di ruangan yang akan dipakai (tombol **Kalibrasi**), supaya
ambang diam dan bicara sesuai.

---

## 6. VMC / OSC (kirim gerakan ke aplikasi lain)

VTuber Forge bisa mengirim data tracking ke VSeeFace, Warudo, VRChat, atau
aplikasi lain yang mendukung VMC.

1. Pastikan HP dan PC di jaringan Wi-Fi yang sama.
2. Buka **Tracking → VMC**, isi IP PC (mis. `192.168.1.10`) dan port `39539`.
3. Nyalakan **Start**. Data dikirim 30–60 paket/detik lewat UDP.
4. Di aplikasi penerima, aktifkan "VMC receive".

Tidak ada data yang keluar dari jaringan lokal. Kalau Wi-Fi memblokir UDP,
gunakan hotspot dari PC.

---

## 7. Panggung (stage builder)

Menu **Scene → Stage** menyediakan empat preset:

- **Studio** — lantai, backdrop, dua lampu.
- **Void** — hanya lantai dan backdrop gelap.
- **Room** — ruangan dengan meja dan properti.
- **Concert** — panggung tinggi + lampu sorot.

Semua objek diberi tag `stage`, jadi **Clear stage** hanya menghapus panggung,
bukan avatar atau objek lain.

---

## 8. AI lokal (.gguf)

1. Siapkan berkas `.gguf` (Q4_K_M disarankan). Contoh: Qwen2.5-1.5B-Instruct,
   Llama-3.2-1B-Instruct, Gemma-2-2B.
2. **Pengaturan → AI Lokal → Impor model** → pilih berkas.
3. Aplikasi menghitung anggaran RAM sebelum memuat. Kalau tidak muat, kamu
   diberi tahu dan disarankan memakai kuantisasi lebih kecil — bukan crash.
4. Setelah dimuat, buka chat dan tulis perintah biasa:

   - "buat 3 kotak merah"
   - "buat panggung konser"
   - "ekspresi senang"
   - "warnai objek jadi toska"
   - "buka skill manager"

5. Balasan model bisa berupa teks atau pemanggilan skill. Token muncul
   bertahap (streaming), jadi tidak perlu menunggu selesai.

**Tips ukuran model**

| RAM perangkat | Model yang aman |
| --- | --- |
| 3 GB | 0.5B–1B Q4_K_M, `n_ctx` 2048 |
| 4–6 GB | 1.5B–3B Q4_K_M, `n_ctx` 4096 |
| 8 GB+ | 7B Q4_K_M, `n_ctx` 4096–8192 |

Model tidak pernah dikirim ke mana pun; inferensi berjalan di CPU/GPU
perangkat.

---

## 9. Skill Manager

Panel untuk melihat **43 skill** yang bisa dipanggil chat/agen:

- Cari nama skill, filter per grup.
- Matikan skill yang tidak dipakai agar model kecil tidak bingung.
- Ketuk contoh kalimat untuk langsung menguji.
- Pengaturan disimpan di perangkat.

---

## 10. Masalah umum

| Gejala | Penyebab & solusi |
| --- | --- |
| Layar putih setelah splash | WebView crash. Tutup paksa, buka lagi. Kalau berulang, hapus data aplikasi. |
| Kamera hitam | Izin ditolak atau kamera dipakai aplikasi lain. Cek Pengaturan Android → Izin. |
| Avatar gelap | Normal map/DDS tidak terbaca; coba ekspor ulang GLB dengan tekstur PNG. |
| Model AI gagal dimuat | Format bukan GGUF, atau kuantisasi terlalu besar. Coba Q4_K_M / Q3_K_M. |
| VMC tidak sampai | Wi-Fi beda jaringan, firewall, atau port salah. UDP 39539 harus terbuka. |
| Aplikasi terasa berat | Turunkan resolusi viewport di Pengaturan → Render, matikan bayangan. |

---

## 11. Privasi

Semua proses berjalan di perangkat. Tidak ada akun, analitik, iklan, atau
unggahan. Detail lengkap ada di [`PRIVACY.md`](PRIVACY.md).
