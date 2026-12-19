# Upgrade 7 berkas inti LLM (`native-engine/src/llm/llama/`) — v24.2

Dokumen ini menjelaskan **apa yang berubah, mengapa, dan apa buktinya**.
Angka performa diambil dari mesin sesi (x86_64, 2 vCPU) — bukan proyeksi
ponsel. Semua uji Rust dijalankan dengan `cargo test --lib`.

## Ringkasan sebelum → sesudah

| Berkas | Sebelum | Sesudah | Alasan (dari pembedahan GGUF) |
|---|---|---|---|
| `context.rs` | `RuntimeConfig` + load + chat template lewat shim | + deteksi template (`template_for`), validasi kombinasi KV/batch/ctx, saran `n_ctx` berbasis RAM | Qwen 1.5B: `n_ctx_train` 131072, KV Q8 14,8 MB/1k → 8k = 118 MB. Tanpa validasi, KV V Q4 tanpa FA menghasilkan jawaban ngawur tanpa error |
| `grammar.rs` | Grammar dibangun tiap panggilan tool | + `GrammarCache` (Mutex, berbatas), `schema_key()` (FNV-1a), `extract_json()` sadar-string, `looks_repairable()` | Skema tool konstan per sesi; membangun ulang GBNF memakan 2–8 ms tiap giliran di ponsel |
| `hardening.rs` | `FailureKind`, `LoopDetector`, `Ledger`, `repair_json` | + `ErrorFamily`, `EscalationLadder` (0→3, dibatasi Effort), `confidence()`, stop bawaan + `merge_stops()` idempoten, `clamp_think_budget()` | Satu tempat memutuskan retry/repair/fallback; sebelumnya keputusan itu tersebar dan menyimpang (BH-83) |
| `metrics.rs` | tok/s + TTFT + rata-rata bergerak | + `mem_stats()` (`/proc/self/statm`, `VmHWM`), `kv_cache_bytes()`, `Profile` + JSON, `percent_delta()`, `is_meaningful_gain()` (ambang 2%) | "Lebih cepat" tanpa angka adalah klaim; 2% dipilih karena derau antar-jalan CPU ponsel ±1–2% |
| `sampling.rs` | Rantai sampler + profil model kecil | + `Effort` (5 tingkat) + `for_effort`/`apply_effort`/`max_think_tokens`, uji paritas tabel JS↔Rust | Tabel upaya harus satu sumber; uji `effort_matches_js_table` membaca `effort_engine.js` lewat `include_str!` |
| `session.rs` | `generate` + `generate_stream` | + `generate_stream_batched` (60 ms), `think_budget()`, `should_reset_kv()`, `turns_tokens` | 40 token/dtk = 40 lintas JNI + 40 update DOM; itu penyebab "chat tersendat setelah model dimuat" |
| `streaming.rs` | `ThinkSplitter` (multi-blok), stop, cancel | + `ThinkBudget` (anggaran karakter, minimum adaptif), `StreamBatch` (throttle 60 ms + coalesce), stop bawaan di `validate()` | Model distill R1 menulis blok pikir panjang; tanpa anggaran, jendela habis sebelum jawaban |

Modul baru `llama/prompt.rs` memuat logika **murni** (deteksi template,
validasi parameter, saran `n_ctx`) supaya bisa diuji tanpa menautkan
llama.cpp. `context.rs` hanya membungkusnya menjadi tipe FFI.

## Keputusan yang diambil dari pembedahan GGUF

Sumber: `docs/model_dissect_deepseek_r1_qwen_1_5b.{json,md}` (model uji FASE 3).

- Arsitektur `qwen2`, 28 layer, `n_embd` 1536, 12 head / **2 KV head**
  (`head_dim` 128) → GQA ekstrem. Karena KV hanya 2 head, KV cache murah
  (14,8 MB/1k pada Q8_0), sehingga **konteks 4096 aman** di 3 GB RAM.
- 339 tensor: 169 Q4_K, 29 Q6_K, 141 F32 (norm/embedding). Rencana mixed quant
  menaikkan layer 0,1,26,27 ke Q6_K (+52 MB) — layer tepi paling berpengaruh
  per byte.
- `tokenizer.chat_template` ada dan bergaya Qwen (ChatML + `<|im_end|>`),
  sehingga `prompt.rs` mengenalinya sebagai `Qwen`, bukan `ChatMl`; stop
  `<|im_end|>` ikut dipasang otomatis.
- `eos_token_id` 151643 = `<|endoftext|>`; tidak ada `eot` terpisah →
  stop tambahan `</think>`, `</json>`, `</tool>` dipasang oleh
  `hardening::default_stops()`.

## 5 fitur yang harus lewat 7 berkas

| Fitur | Jalur |
|---|---|
| **Force Distill** | `effort_engine` → `Effort::distillLevel` → `hardening::EscalationLadder` (retry) + `grammar` (skema tool) + `session` (generate ulang) |
| **Force Reasoning (R1-Style)** | `hardening::clamp_think_budget` + `streaming::ThinkBudget` + `session::think_budget` |
| **Thinking** | `streaming::ThinkSplitter`/`StreamBatch` + `session::generate_stream_batched` |
| **Toolcall** | `grammar::tool_call_grammar_cached` + `hardening::confidence` + `repair_json` |
| **Guardrails Strict** | `hardening::ErrorFamily`/`Action`/`merge_stops` + `sampling::Effort` |

## Bukti (dijalankan di sesi ini)

- `cargo test --lib` → **220 lulus, 0 gagal** (sebelum sesi: 186).
- Uji baru: `prompt` 4, `hardening` +6, `metrics` +4, `streaming` +5,
  `sampling` +1 (paritas JS), `grammar` +6.
- `cargo check --features llm,jni-bridge` (dengan `VTF_LLAMA_CPP_DIR`) →
  **bersih, tanpa warning**. `cargo test --features llm,jni-bridge` tidak bisa
  **menaut** di mesin ini karena tidak ada `libllama.a` asli (hanya header +
  pustaka kosong untuk pemeriksaan kompilasi) — disebut apa adanya, bukan
  diklaim lulus.

## Yang belum bisa dibuktikan di sini

- Benchmark pp/tg di perangkat: butuh biner Android + ponsel.
- `cargo clippy --all-targets -- -D warnings`: komponen clippy dipasang di
  sesi ini; hasilnya dicatat di laporan akhir (bila ada peringatan, tidak
  diklaim bersih).
