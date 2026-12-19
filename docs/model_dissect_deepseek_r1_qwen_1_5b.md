# Pembedahan GGUF — DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf

- SHA-256: `1741e5b2d062b07acf048bf0d2c514dadf2a48f94e2b4aa0cfe069af3838ee2f`
- Ukuran: 1.041 GB (1117320800 byte)
- Repo: bartowski/DeepSeek-R1-Distill-Qwen-1.5B-GGUF @ 9cc28b17e86fa2415fcb070f8ee5ec27c965aa61
- Arsitektur: **qwen2** · 28 layer · n_embd 1536 · head 12 (KV 2) · head_dim 128
- Konteks latih: 131072 · vocab: 151936 · tensor: 339
- Label: 1.5B · file_type 15
- Chat template: ada
- Stop/eos: eos=151643 bos=151646 eot=None
- KV cache per 1k token: F16 28.0 MB · Q8_0 14.84 MB

## Sebaran tipe tensor

| Tipe | Jumlah |
|---|---|
| Q4_K | 169 |
| F32 | 141 |
| Q6_K | 29 |

## Layer terberat

| Layer | MB | Tensor |
|---|---|---|
| 0 | 28.6 | 12 |
| 1 | 28.6 | 12 |
| 2 | 28.6 | 12 |
| 5 | 28.6 | 12 |
| 8 | 28.6 | 12 |
| 11 | 28.6 | 12 |
| 14 | 28.6 | 12 |
| 17 | 28.6 | 12 |

## Implikasi untuk 7 berkas inti

- `context.rs`: n_ctx_train 131072; saran konteks runtime ≤ 4096 di HP 3 GB. KV Q8_0 menghemat ±47% vs F16.
- `grammar.rs`: template Qwen (ChatML + <|im_end|>).
- `streaming.rs`: model distill R1 menulis `<think>…</think>`; splitter multi-blok wajib.
- `metrics.rs`: baseline pp/tg diukur dengan llama-bench, lihat `docs/llama_bench_*.json`.

## Rencana mixed quant

Naikkan layer [0, 1, 26, 27] ke Q6_K (+52.44 MB). Layer pertama & terakhir paling berpengaruh pada kualitas keluaran per byte tambahan.
