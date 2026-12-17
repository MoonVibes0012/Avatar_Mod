# Pembedahan model — Qwen3.5-4B-DeepSeek-Distill-Uncensored Q4_K_M

Berkas dihapus setelah FASE 2/3 selesai (hemat disk); angka di bawah diambil
dengan `tools/gguf_probe.py` sebelum penghapusan.

| Field | Nilai |
|---|---|
| Ukuran | 2.815.884.448 B (2.62 GiB) |
| SHA-256 | `70e88747…a18c70` (sama dengan LFS oid Hugging Face) |
| GGUF versi | 3 |
| Arsitektur | `qwen35` |
| `general.file_type` | 15 → Q4_K_M (klaim) |
| Sebaran tipe tensor | Q4_K 58.1%, Q6_K 41.7%, F32 0.1% |
| Tensor | 393 |
| Parameter | 4.33 B |
| Vocab | 248.320 |
| n_ctx metadata | 262.144 |
| n_layer / n_embd | 33 / 2560 |
| Chat template | 7.756 karakter, menyebut thinking |

Catatan: sama seperti model 9B, label `Q4_K_M` di nama berkas hanya menutupi
bagian terbesar. Enam tensor per layer berukuran kecil memakai Q6_K, dan itulah
sebabnya UI perlu membaca tabel tensor (lihat `QuantScheme` di `gguf.rs`).
