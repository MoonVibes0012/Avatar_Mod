# Bedah `deepseek-ai/dspark_qwen3_4b_block7`

Sumber: <https://huggingface.co/deepseek-ai/dspark_qwen3_4b_block7> · commit `3457dff1417c…` · 2,79 GB
Metode: header safetensors dibaca utuh (64 tensor), bukan ditebak dari nama repo.

## Ringkasan satu paragraf

Repo ini **bukan** model chat 4B. Ia adalah **drafter spekulatif** untuk target Qwen3-4B:
5 layer Transformer (hidden 2560), blok draft 7 token, plus `fc` 12800→2560 yang
memproyeksikan hidden state dari **5 layer target** (`target_layer_ids: [1, 9, 17, 25, 33]`
dari 36 layer), ditambah `markov_head` dan `confidence_head`. Total **1,393,133,569**
parameter (1,39 B) dalam BF16. Angka "4b" pada nama menunjuk model target, bukan
model ini.

## Fakta terukur

| Item | Nilai |
|---|---|
| Kelas arsitektur | `Qwen3DSparkModel` (`model_type: qwen3`) |
| Layer drafter | 5 (`num_hidden_layers`) |
| Layer target | 36, diambil `[1, 9, 17, 25, 33]` |
| `block_size` | 7 |
| `num_anchors` | 512 |
| hidden / intermediate | 2560 / 9728 |
| head / KV head / head_dim | 32 / 8 / 128 |
| vocab | 151 936 |
| konteks maksimum | 40 960 |
| head tambahan | `confidence_head` (aktif), `markov_head` rank 256 |
| `tie_word_embeddings` | false (lm_head 389 M terpisah) |
| tensor | 64 |
| parameter | 1 393 133 569 (1,39 B) |
| byte | 2 786 267 138 (BF16) |

## Sebaran parameter

| Grup | Tensor | Parameter | Ukuran |
|---|---|---|---|
| `embed_tokens` | 1 | 388 956 160 | 742 MB |
| `lm_head` | 1 | 388 956 160 | 742 MB |
| `layers.*` (5 layer) | 55 | 504 654 080 | 962 MB |
| `markov_head` | 2 | 77 791 232 | 148 MB |
| `fc` (12800→2560) | 1 | 32 768 000 | 62 MB |
| `confidence_head` | 2 | 2 817 | 5,5 KB |
| `hidden_norm` / `norm` | 2 | 5 120 | 10 KB |

Setengah bobot ada di embedding + lm_head. Itu wajar untuk drafter: ia harus
memberi skor token untuk 151 936 kosakata.

## Kenapa tidak bisa diuji di `llama.rs`

1. **Tidak ada arsitektur `qwen3dspark` di llama.cpp.** `src/llama-arch.cpp`
   mendaftar `qwen3`, `qwen3moe`, `qwen3next`, `qwen3vl`, `qwen35`, `qwen35moe` —
   tanpa varian DSpark.
2. **Dukungan DSpark yang ada bukan untuk Qwen3.** `common/arg.cpp` punya
   `COMMON_SPECULATIVE_TYPE_DRAFT_DSPARK`, dan `conversion/deepseek41.py` punya
   `class DeepseekV41DSparkModel` — keduanya untuk **DeepSeek-V4.1** (`mtp.*`
   dengan flag `--dspark`), bukan drafter Qwen3.
3. **Header checkpoint-nya pun tidak cocok dengan jalur konversi mana pun**:
   `fc.weight` `[2560, 12800]`, `markov_head.markov_w1/w2`, `confidence_head.proj`
   tidak ada di pemetaan Qwen3 biasa.
4. **Repo tanpa tokenizer.** Hanya `config.json` + `model.safetensors`; konversi
   GGUF mana pun butuh `tokenizer.json`/`spiece.model` dari repo lain.

Artinya: kegagalan memuat model ini **bukan** batas RAM VM dan **bukan** bug
`llama.rs`. Ini artefak yang salah alamat: drafter spekulatif diperlakukan
seperti model chat. Karena itu `docs/llama_bench_dspark.json` dan
`docs/distill_bench_dspark.json` tidak berisi angka tok/s — mengisinya berarti
mengarang.

## Yang berguna dari bedah ini

- **`fc.weight` 12800 = 5 × 2560** mengonfirmasi drafter memakan hidden state
  5 layer, bukan logits. Kalau suatu saat DSpark Qwen3 masuk ke llama.cpp,
  `budget.rs` harus menghitung memori **drafter + target**, bukan salah satunya.
- **`block_size 7`** berarti satu langkah draft = 7 token; biaya verifikasi
  tumbuh 7× per langkah di target.
- **`num_anchors 512`** dan `markov_rank 256` menjelaskan kenapa `lm_head`
  terpisah: skor token dihitung dari anchor + bias Markov, bukan hanya matmul
  terakhir.

## Kalau tetap ingin mengeksperimen

Rute yang benar (belum dikerjakan di sesi ini, dan tidak diklaim selesai):
tambah `Qwen3DSpark` ke `llama-arch` + graf drafter + jalur `--spec-type draft-dspark`,
lalu uji bersama target `Qwen3-4B`. Itu pekerjaan C++ tingkat lanjut, bukan
penyesuaian `llama.rs`.
