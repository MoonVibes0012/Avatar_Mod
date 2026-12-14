# Kebijakan Privasi — VTuber Forge

**Terakhir diperbarui: 14 Desember 2026 · berlaku untuk versi 2.1.0 (build 210)**

## Ringkasan

VTuber Forge adalah aplikasi **100% offline**. Kami tidak mengumpulkan,
mengirim, menjual, atau membagikan data apa pun. Tidak ada akun, tidak ada
analitik, tidak ada iklan, tidak ada pelacakan.

## Data yang diproses di perangkat

| Data | Tujuan | Disimpan di mana | Dikirim ke |
| --- | --- | --- | --- |
| Model avatar (.vrm/.glb) | Ditampilkan & diedit | Penyimpanan aplikasi | Tidak dikirim |
| Scene & pengaturan | Simpan/muat | Penyimpanan aplikasi | Tidak dikirim |
| Gambar kamera | Face tracking | Memori sementara (frame) | Tidak dikirim |
| Suara mikrofon | Lip-sync / perintah suara | Memori sementara (RMS) | Tidak dikirim |
| Model AI (.gguf) | Inferensi lokal | Penyimpanan aplikasi | Tidak dikirim |
| Riwayat chat | Konteks percakapan | Memori sesi | Tidak dikirim |
| Preferensi performa LLM (Flash Attention, KV cache, thread, GPU layers) | Agar pengaturan bertahan | `localStorage` WebView | Tidak dikirim |
| Log guardrails (level eskalasi, alasan retry) | Diagnosa model kecil | Memori sesi | Tidak dikirim |

Tidak ada rekaman audio, foto, atau video yang disimpan oleh aplikasi.
Frame kamera diproses di memori dan langsung dibuang setelah landmark wajah
diambil.

## Izin dan alasannya

- **Kamera** — face tracking. Opsional; ditolak = fitur tracking mati.
- **Mikrofon** — lip-sync dari suara dan perintah suara. Opsional.
- **Berkas/Foto** — mengimpor model avatar dan model AI.
- **Internet** — hanya deklarasi untuk WebView dan fitur VMC/WebSocket
  **opsional** yang kamu nyalakan sendiri. Aplikasi tidak melakukan permintaan
  jaringan saat idle.

## VMC / OSC

Kalau kamu menyalakan pengiriman VMC, paket UDP dikirim ke alamat IP di
jaringan lokal yang kamu masukkan sendiri (mis. PC dengan VSeeFace). Tidak ada
server perantara, tidak ada data yang melewati internet.

## Anak-anak

Aplikasi tidak ditujukan untuk anak di bawah 13 tahun dan tidak mengumpulkan
data pribadi siapa pun.

## Perubahan kebijakan

Perubahan akan dicatat di `CHANGELOG.md` dan tanggal di atas diperbarui.
Karena aplikasi tidak memiliki server, tidak ada data lama yang perlu dihapus
saat kebijakan berubah.

## Kontak

Pertanyaan privasi: buka *issue* di repositori proyek
(`github.com/MoonVibes0012/Avatar_Mod`). Jangan sertakan data pribadi di issue.

## Inferensi & guardrails

Sejak 2.1.0-final, LLM lokal memakai Flash Attention, KV cache terkuantisasi,
dan grammar GBNF untuk memaksa format keluaran. Semua itu **berjalan di
perangkat**:

- Prompt, potongan token, blok `<think>`, dan hasil tool call tidak pernah
  meninggalkan perangkat. Tidak ada fallback ke API cloud — kalau model gagal,
  aplikasi memakai NLU lokal, bukan server.
- Grammar dan skema tool dibangun dari daftar skill yang ada di aplikasi
  (`js/ai/*.js`), bukan diunduh.
- Profiler model hanya membaca metadata berkas `.gguf` yang kamu impor sendiri
  (nama arsitektur, jumlah parameter, kuantisasi). Tidak ada sidik jari
  perangkat yang dikirim keluar.
- Circuit breaker dan log eskalasi disimpan di memori sesi dan hilang saat
  aplikasi ditutup.
- `tools/probe_models.js` adalah alat pengembang di desktop; ia menjalankan
  `llama-cli` lokal dan tidak mengunggah apa pun.

## Verifikasi mandiri

Kamu bisa memeriksa sendiri:

```bash
# tidak ada endpoint jaringan di kode aplikasi
grep -rn "http://\|https://\|fetch(\|XMLHttpRequest\|WebSocket" \
  app/src/main/assets/js --include=*.js | grep -v "^.*//"
```

Satu-satunya WebSocket ada di `js/net/vmc.js` dan hanya aktif setelah kamu
menekan **Start**.
