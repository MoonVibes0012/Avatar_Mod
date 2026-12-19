# instruksi_untuk_pengguna.md — VTuber Forge 2.1.0

Panduan singkat untuk memasang dan memakai aplikasi. Tidak ada kata sandi,
sertifikat, atau kunci di berkas ini.

## 1. Memasang

1. Unduh `VTuberForge-2.1.0-arm64-v8a.apk` (ponsel 64-bit, hampir semua
   perangkat 2018 ke atas) atau `…-armeabi-v7a.apk` (perangkat lama 32-bit).
2. Buka berkas → izinkan "Instal dari sumber tidak dikenal" untuk aplikasi
   pengelola berkas.
3. **Jika pernah memasang versi lama, hapus dulu aplikasinya.** Rilis 2.1.0
   ditandatangani dengan sertifikat baru (rotasi kunci), jadi Android menolak
   pembaruan di tempat dengan pesan `INSTALL_FAILED_UPDATE_INCOMPATIBLE`.
   Menghapus aplikasi lama akan menghapus proyek yang tersimpan di dalamnya —
   ekspor dulu proyek yang penting (Menu → Ekspor).

## 2. Memuat model AI lokal

1. Siapkan berkas `.gguf` (disarankan Q4_K_M, ukuran 0,3–1,2 GB untuk kelas
   di bawah 2B parameter).
2. Buka **AI Lokal** → **Impor model** → pilih berkas.
3. Tekan **Muat**. Status berubah menjadi "aktif" bila berhasil; bila gagal,
   pesannya menyebut penyebabnya (RAM kurang, berkas rusak, atau kuantisasi
   tidak didukung) — bukan layar kosong.
4. Model di bawah 2B parameter berjalan paling nyaman di perangkat 3–4 GB RAM.
   Bila aplikasi terasa berat, turunkan `n_ctx` ke 2048 dan pakai KV `Q8_0`.

## 3. Pengaturan Upaya (Effort)

Lima tingkat: **Rendah · Menengah · Tinggi · Sangat Tinggi · Ultra**.

| Tingkat | Perilaku |
|---|---|
| Rendah | tanpa thinking, temperature 0,7, tanpa retry — tercepat |
| Menengah | thinking otomatis, temperature 0,5, 1–2 retry |
| Tinggi | thinking selalu, temperature 0,35, guardrails ketat |
| Sangat Tinggi | + Force Distill penuh, Force Reasoning, verifikasi 2× |
| Ultra | temperature 0,1, 5 retry, grammar selalu aktif, verifikasi 3× |

Semakin tinggi tingkatnya, semakin lama tetapi semakin rapi hasilnya. **NLU
selalu menjadi cadangan**: bila model gagal total, chat tetap menjawab dengan
perintah dasar (Level 3 eskalasi) — tidak pernah diam.

## 4. Panel "Proses Berpikir"

Saat model menulis blok `<think>…</think>`, isinya tampil di panel yang bisa
dibuka-tutup di atas jawaban. Blok ganda (kosong lalu berisi) ditangani; blok
yang tidak pernah ditutup tidak akan "menelan" jawaban.

## 5. Membangun 3D dari foto

1. Buka chat → tombol gambar di header → pilih foto.
2. Ketik "Bangun 3D dari gambar" (atau tekan tombol yang muncul).
3. Hasilnya primitif 3D di scene. Bila gambar tidak bisa dianalisis, muncul
   pesan terstruktur dan scene tidak berubah (tidak ada objek setengah jadi).

## 6. Kalau ada masalah

- **Chat tidak menjawab setelah model dimuat** → lepas model (AI Lokal →
  Lepas), muat ulang. Jejak galat: `Ctrl/⌘ + Shift + E` (panel Diagnostik) →
  "Salin".
- **Aplikasi menutup sendiri** → buka lagi, panel Diagnostik akan memuat
  entri terakhir dari sesi sebelumnya bila tersimpan.
- **Model hasil Optimasi tidak bisa dimuat** → versi 2.1.0 memvalidasi hasil
  sebelum menyatakan sukses; bila pesannya "Varian dibuat tetapi TIDAK valid",
  berkas itu memang tidak layak dipakai — pakai target kuantisasi lain
  (Q4_K_M paling aman).
- **RAM penuh** → satu model aktif per sesi; melepas model membebaskan RAM.

## 7. Privasi

Semua inferensi berjalan di perangkat. Tidak ada prompt, gambar, atau model
yang diunggah ke server. Rincian: `PRIVACY.md`.
