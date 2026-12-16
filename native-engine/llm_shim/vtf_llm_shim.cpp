// ============================================================================
// vtf_llm_shim.c — jembatan C tipis di atas llama.cpp (API 2026, batch-ext)
// ============================================================================
// Kenapa ada shim C?
//   Struct `llama_model_params`, `llama_context_params`, dan `llama_batch`
//   berubah antar versi llama.cpp. Kalau Rust menyalin layout struct itu,
//   setiap update llama.cpp merusak ABI secara diam-diam (salah baca memori,
//   crash tanpa pesan). Shim ini membuat Rust hanya melihat pointer opaque +
//   skalar + char*, sehingga layout tetap urusan header C.
//
// Isi (shim/2.2):
//   - lifecycle: mmap, konfigurasi penuh (n_ctx/n_batch/n_ubatch/threads/
//     gpu_layers/flash-attn/KV terkuantisasi), model switch, unload
//   - tokenisasi 2 langkah (hitung -> alokasi -> isi), tokenisasi chunk
//   - chat template dari metadata GGUF (dengan fallback ChatML)
//   - generasi streaming: sampler chain (penalty/top-k/top-p/min-p/temp/dist),
//     GBNF grammar, stop sequence, CANCEL lewat flag atomik, KV REUSE
//     (prefix bersama tidak dievaluasi ulang)
//   - statistik: token prompt/generasi + waktu tempuh (tok/s di sisi Rust)
//
// API lama (`vtf_llm_create`, `vtf_llm_generate`, `vtf_llm_generate_ex`,
// `vtf_llm_generate_stream`) tetap diekspor supaya ABI tidak putus.
//
// Dibangun oleh build.rs saat fitur `llm` aktif.
// ============================================================================

#include "llama.h"
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
#include <vector>
#include <exception>
#include <new>
#include <string>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Kode KV cache yang dipakai Rust (jangan diubah tanpa mengubah core.rs).
#define VTF_KV_F16  0
#define VTF_KV_Q8_0 1
#define VTF_KV_Q4_0 2

#define VTF_MAX_STOPS     16
#define VTF_MAX_STOP_LEN  64
#define VTF_ACC_CAP       65536


// ---------------------------------------------------------------- penjaga C++
// llama.cpp bisa melempar std::exception (mis. std::bad_alloc saat KV kurang,
// atau runtime_error dari loader). Exception C++ TIDAK bisa ditangkap
// `catch_unwind` Rust: kalau lolos ke frame Rust, proses langsung abort
// ("Rust cannot catch foreign exceptions"). Karena itu setiap panggilan
// berisiko dibungkus di sini dan diubah menjadi kode error + pesan.
static thread_local char g_ex_text[512];
static thread_local int32_t g_ex_code = 0;

#define VTF_TRY(expr, fallback)                                                  \
    ([&]() -> decltype(expr) {                                                   \
        try {                                                                    \
            return (expr);                                                       \
        } catch (const std::bad_alloc &) {                                       \
            std::snprintf(g_ex_text, sizeof(g_ex_text),                          \
                          "kehabisan RAM saat memproses graf (model terlalu besar)"); \
            g_ex_code = -7;                                                      \
        } catch (const std::exception &e) {                                      \
            std::snprintf(g_ex_text, sizeof(g_ex_text), "%s", e.what());          \
            g_ex_code = -8;                                                      \
        } catch (...) {                                                          \
            std::snprintf(g_ex_text, sizeof(g_ex_text),                          \
                          "exception tak dikenal di llama.cpp");                 \
            g_ex_code = -9;                                                      \
        }                                                                        \
        return (fallback);                                                       \
    }())

// Semua simbol yang dipanggil Rust wajib C-linkage: tanpa blok ini, C++
// memberi nama mangling dan `extern "C"` di Rust tidak menemukan apa pun.
extern "C" {

typedef struct {
    struct llama_model *model;
    struct llama_context *ctx;
    const struct llama_vocab *vocab;
    int32_t n_ctx;
    int32_t n_batch;
    int32_t n_ubatch;
    int32_t n_threads;
    int32_t n_threads_batch;
    int32_t n_gpu_layers;
    int32_t flash_attn;
    int32_t type_k;
    int32_t type_v;
    uint64_t total_tokens;

    // --- KV reuse -----------------------------------------------------------
    // Token yang saat ini menempati KV cache (prompt + token yang dihasilkan).
    // Dipakai untuk menghitung prefix bersama pada panggilan berikutnya.
    llama_token *cached;
    int32_t n_cached;
    int32_t cap_cached;
    // Posisi token yang logits-nya masih valid di context (-1 = tidak ada).
    int32_t logits_pos;

    // --- statistik panggilan terakhir --------------------------------------
    int32_t last_prompt_tokens;
    int32_t last_gen_tokens;
    int64_t last_prompt_us;
    int64_t last_gen_us;
    int32_t last_reused_tokens;

    // --- batch yang dipakai ulang ------------------------------------------
    // Dialokasikan sekali (kapasitas n_batch) lalu dibersihkan tiap panggilan:
    // menghindari malloc/free per token, yang di HP 2 core terasa sebagai
    // "jeda" 2–5 ms tiap token.
    struct llama_batch batch;
    int32_t batch_cap;
    char last_err[512];
    std::vector<std::string> *piece_table; // lazily built untuk mode JSON
    // Mamba/hibrida tidak mendukung pemotongan state parsial.
    int is_recurrent;
    int is_hybrid;
} vtf_llm;

typedef void (*vtf_token_cb)(const char *piece, int32_t len, void *user);

// ggml_time_us() dipakai alih-alih clock_gettime: tersedia di semua backend
// (Android/Linux/macOS) dan tidak terpengaruh flag `-std=c11` yang
// menyembunyikan deklarasi POSIX di glibc.
static int64_t now_us(void) {
    return (int64_t)ggml_time_us();
}

static void set_err(char *err, int errlen, const char *msg) {
    if (!err || errlen <= 0) return;
    snprintf(err, (size_t)errlen, "%s", msg ? msg : "unknown error");
}

static enum ggml_type kv_from_code(int32_t code) {
    switch (code) {
        case VTF_KV_Q8_0: return GGML_TYPE_Q8_0;
        case VTF_KV_Q4_0: return GGML_TYPE_Q4_0;
        default:          return GGML_TYPE_F16;
    }
}

// ------------------------------------------------------------------ lifecycle

/**
 * Buat sesi LLM dengan konfigurasi lengkap.
 * flash_attn: 1 = paksa aktif, 0 = mati (AUTO sengaja dilewati agar perilaku
 *   deterministik antar perangkat — di sebagian driver AUTO memilih jalur lambat).
 * n_batch/n_ubatch 0 = default aman (n_ctx, minimal 512).
 */
void *vtf_llm_create_full(const char *path, int32_t n_ctx, int32_t n_batch,
                          int32_t n_ubatch, int32_t n_gpu_layers,
                          int32_t n_threads, int32_t n_threads_batch,
                          int32_t flash_attn, int32_t type_k, int32_t type_v,
                          char *err, int32_t errlen) {
    if (!path || !*path) {
        set_err(err, errlen, "path model kosong");
        return NULL;
    }
    llama_backend_init();

    struct llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = n_gpu_layers;
    // llama.cpp 2025+ mengganti use_mmap/use_mlock dengan satu enum.
    // MMAP = bobot tidak disalin ke heap (hemat RAM); mlock sengaja TIDAK
    // dipakai karena di Android memicu OOM killer.
    mp.load_mode = LLAMA_LOAD_MODE_MMAP;
    mp.use_extra_bufts = true;

    struct llama_model *model = VTF_TRY(llama_model_load_from_file(path, mp), (struct llama_model *)nullptr);
    if (!model) {
        set_err(err, errlen, g_ex_code ? g_ex_text
                                        : "gagal memuat model (format/kuantisasi tidak didukung?)");
        return NULL;
    }

    struct llama_context_params cp = llama_context_default_params();
    uint32_t want_ctx = (uint32_t)(n_ctx > 0 ? n_ctx : 2048);
    cp.n_ctx = want_ctx;
    cp.n_batch = (uint32_t)(n_batch > 0 ? n_batch : (want_ctx < 512 ? want_ctx : 512));
    cp.n_ubatch = (uint32_t)(n_ubatch > 0 ? n_ubatch : (cp.n_batch < 128 ? cp.n_batch : 128));
    if (cp.n_ubatch > cp.n_batch) cp.n_ubatch = cp.n_batch;
    cp.n_threads = n_threads > 0 ? n_threads : 4;
    cp.n_threads_batch = n_threads_batch > 0 ? n_threads_batch : cp.n_threads;
    cp.no_perf = true;

    // --- FLASH ATTENTION -----------------------------------------------------
    // Menghemat KV cache 30–50% pada konteks panjang dan memangkas bandwidth
    // memori. Wajib untuk V-cache terkuantisasi.
    cp.flash_attn_type = flash_attn ? LLAMA_FLASH_ATTN_TYPE_ENABLED
                                    : LLAMA_FLASH_ATTN_TYPE_DISABLED;

    // --- KV CACHE TERKUANTISASI ---------------------------------------------
    // Q8_0: ~53% F16, kualitas hampir sama. Q4_0: ~28% untuk model < 2B.
    cp.type_k = kv_from_code(type_k);
    cp.type_v = kv_from_code(type_v);
    if (type_v != VTF_KV_F16 && !flash_attn) {
        cp.type_v = GGML_TYPE_F16; // V terkuantisasi tanpa flash-attn tidak valid
    }

    struct llama_context *ctx = VTF_TRY(llama_init_from_model(model, cp), (struct llama_context *)nullptr);
    if (!ctx) {
        llama_model_free(model);
        set_err(err, errlen, g_ex_code ? g_ex_text
                                        : "gagal membuat context (RAM tidak cukup untuk KV cache?)");
        return NULL;
    }

    vtf_llm *h = (vtf_llm *)calloc(1, sizeof(vtf_llm));
    if (!h) {
        llama_free(ctx);
        llama_model_free(model);
        set_err(err, errlen, "alokasi handle gagal");
        return NULL;
    }
    h->model = model;
    h->ctx = ctx;
    h->vocab = llama_model_get_vocab(model);
    h->n_ctx = (int32_t)cp.n_ctx;
    h->n_batch = (int32_t)cp.n_batch;
    h->n_ubatch = (int32_t)cp.n_ubatch;
    h->n_threads = (int32_t)cp.n_threads;
    h->n_threads_batch = (int32_t)cp.n_threads_batch;
    h->n_gpu_layers = n_gpu_layers;
    h->flash_attn = flash_attn ? 1 : 0;
    h->type_k = type_k;
    h->type_v = type_v;
    h->logits_pos = -1;
    // Batch reusable: satu alokasi per sesi, bukan per token.
    h->batch = llama_batch_init(h->n_batch, 0, 1);
    h->batch_cap = h->batch.n_tokens >= 0 ? h->n_batch : 0;
    if (!h->batch.token) {
        llama_free(ctx);
        llama_model_free(model);
        free(h);
        set_err(err, errlen, "alokasi batch gagal");
        return NULL;
    }
    return h;
}

/** Kompatibilitas: konfigurasi default (FA aktif, KV Q8_0, batch 512/128). */
void *vtf_llm_create_ex(const char *path, int32_t n_ctx, int32_t n_gpu_layers,
                        int32_t n_threads, int32_t flash_attn,
                        int32_t type_k, int32_t type_v,
                        char *err, int32_t errlen) {
    return vtf_llm_create_full(path, n_ctx, 0, 0, n_gpu_layers, n_threads, 0,
                               flash_attn, type_k, type_v, err, errlen);
}

/** Kompatibilitas: konfigurasi default lama. */
void *vtf_llm_create(const char *path, int32_t n_ctx, int32_t n_gpu_layers,
                     int32_t n_threads, char *err, int32_t errlen) {
    return vtf_llm_create_full(path, n_ctx, 0, 0, n_gpu_layers, n_threads, 0,
                               1, VTF_KV_Q8_0, VTF_KV_Q8_0, err, errlen);
}

void vtf_llm_free(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h) return;
    if (h->ctx) llama_free(h->ctx);
    llama_batch_free(h->batch);
    delete h->piece_table;
    if (h->model) llama_model_free(h->model);
    free(h->cached);
    free(h);
}

/** Ubah jumlah thread saat runtime (slider big.LITTLE di UI). */
void vtf_llm_set_threads(void *handle, int32_t n_threads, int32_t n_threads_batch) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !h->ctx || n_threads <= 0) return;
    h->n_threads = n_threads;
    h->n_threads_batch = n_threads_batch > 0 ? n_threads_batch : n_threads;
    llama_set_n_threads(h->ctx, h->n_threads, h->n_threads_batch);
}

int32_t vtf_llm_context_size(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    return h ? h->n_ctx : 0;
}

int32_t vtf_llm_vocab_size(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    return (h && h->vocab) ? llama_vocab_n_tokens(h->vocab) : 0;
}

/** Kosongkan KV cache (dipakai saat model diganti / reset percakapan). */
void vtf_llm_reset_kv(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !h->ctx) return;
    llama_memory_clear(llama_get_memory(h->ctx), true);
    h->n_cached = 0;
    h->logits_pos = -1;
}

/** Ringkasan konfigurasi aktif — dipakai UI untuk readout performa. */
void vtf_llm_perf_json(void *handle, char *out, int32_t outlen) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!out || outlen <= 0) return;
    if (!h) { snprintf(out, (size_t)outlen, "{}"); return; }
    snprintf(out, (size_t)outlen,
             "{\"flash_attn\":%d,\"type_k\":%d,\"type_v\":%d,\"n_threads\":%d,"
             "\"n_threads_batch\":%d,\"n_ctx\":%d,\"n_batch\":%d,\"n_ubatch\":%d,"
             "\"n_gpu_layers\":%d,\"cached_tokens\":%d}",
             h->flash_attn, h->type_k, h->type_v, h->n_threads,
             h->n_threads_batch, h->n_ctx, h->n_batch, h->n_ubatch,
             h->n_gpu_layers, h->n_cached);
}

/** Statistik panggilan generate terakhir (token + mikrodetik). */
void vtf_llm_last_stats(void *handle, int32_t *prompt_tokens, int32_t *gen_tokens,
                        int64_t *prompt_us, int64_t *gen_us, int32_t *reused) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h) return;
    if (prompt_tokens) *prompt_tokens = h->last_prompt_tokens;
    if (gen_tokens) *gen_tokens = h->last_gen_tokens;
    if (prompt_us) *prompt_us = h->last_prompt_us;
    if (gen_us) *gen_us = h->last_gen_us;
    if (reused) *reused = h->last_reused_tokens;
}

const char *vtf_llm_version(void) {
    return "llama.cpp (vtf-shim/2.2)";
}

/** Metadata model sebagai JSON (desc, params, layer, ctx_train, template). */
int32_t vtf_llm_model_info(void *handle, char *out, int32_t outlen) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !h->model || !out || outlen <= 0) return -1;
    char desc[256];
    if (llama_model_desc(h->model, desc, sizeof(desc)) < 0) desc[0] = '\0';
    const char *tmpl = llama_model_chat_template(h->model, NULL);
    int32_t n = snprintf(out, (size_t)outlen,
             "{\"desc\":\"%s\",\"n_params\":%llu,\"n_embd\":%d,\"n_layer\":%d,"
             "\"n_ctx_train\":%d,\"size_bytes\":%llu,\"has_chat_template\":%s,"
             "\"n_vocab\":%d}",
             desc,
             (unsigned long long)llama_model_n_params(h->model),
             llama_model_n_embd(h->model),
             llama_model_n_layer(h->model),
             llama_model_n_ctx_train(h->model),
             (unsigned long long)llama_model_size(h->model),
             (tmpl && *tmpl) ? "true" : "false",
             h->vocab ? llama_vocab_n_tokens(h->vocab) : 0);
    return n;
}

// ------------------------------------------------------------------ tokenisasi

/**
 * Tokenisasi 2 langkah: panggil dengan out=NULL untuk menghitung, lalu
 * alokasikan dan panggil lagi. Mengembalikan jumlah token (bisa > outcap bila
 * buffer kurang), atau negatif bila gagal.
 */
int32_t vtf_llm_tokenize(void *handle, const char *text, int32_t add_special,
                         llama_token *out, int32_t outcap) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !h->vocab || !text) return -1;
    int32_t len = (int32_t)strlen(text);
    if (!out || outcap <= 0) {
        int32_t n = VTF_TRY(llama_tokenize(h->vocab, text, len, NULL, 0, add_special != 0, true), (int32_t)0);
        return n == 0 ? -1 : -n;
    }
    return VTF_TRY(llama_tokenize(h->vocab, text, len, out, outcap, add_special != 0, true), (int32_t)-1);
}

/** Jumlah token sebuah teks (tanpa menyimpan hasil) — untuk budget konteks. */
int32_t vtf_llm_count_tokens(void *handle, const char *text) {
    int32_t n = vtf_llm_tokenize(handle, text, 1, NULL, 0);
    return n < 0 ? -n : n;
}

/** Token ids sebagai JSON array (diagnostik; teks saja, tanpa bobot). */
int32_t vtf_llm_tokenize_json(void *handle, const char *text, char *out, int32_t outlen) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !out || outlen <= 0) return -1;
    int32_t need = vtf_llm_tokenize(handle, text, 1, NULL, 0);
    if (need < 0) need = -need;
    if (need <= 0) { snprintf(out, (size_t)outlen, "[]"); return 2; }
    llama_token *toks = (llama_token *)malloc(sizeof(llama_token) * (size_t)need);
    if (!toks) return -1;
    int32_t n = vtf_llm_tokenize(handle, text, 1, toks, need);
    if (n < 0) { free(toks); return -1; }
    int32_t w = snprintf(out, (size_t)outlen, "[");
    for (int32_t i = 0; i < n && w < outlen; i++) {
        w += snprintf(out + w, (size_t)(outlen - w), i ? ",%d" : "%d", toks[i]);
    }
    if (w < outlen) w += snprintf(out + w, (size_t)(outlen - w), "]");
    free(toks);
    return w;
}

// --------------------------------------------------------------- chat template

/**
 * Format system+user memakai template bawaan model. Mengembalikan panjang
 * hasil (>=0) atau negatif bila gagal total.
 */
int32_t vtf_llm_apply_chat_template(void *handle, const char *system,
                                    const char *user, char *out, int32_t outlen) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !h->model || !out || outlen <= 0) return -1;
    const char *tmpl = llama_model_chat_template(h->model, NULL);
    struct llama_chat_message msgs[2];
    size_t n = 0;
    if (system && *system) {
        msgs[n].role = "system";
        msgs[n].content = system;
        n++;
    }
    msgs[n].role = "user";
    msgs[n].content = user ? user : "";
    n++;
    int32_t written = VTF_TRY(llama_chat_apply_template(tmpl, msgs, n, true, out, outlen), (int32_t)-1);
    if (written < 0) {
        // Model tanpa template: fallback format ChatML yang paling umum.
        return snprintf(out, (size_t)outlen,
                        "<|im_start|>system\n%s<|im_end|>\n<|im_start|>user\n%s<|im_end|>\n<|im_start|>assistant\n",
                        system ? system : "", user ? user : "");
    }
    return written;
}

/** True bila model membawa chat template di metadata GGUF. */
int32_t vtf_llm_has_chat_template(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !h->model) return 0;
    const char *tmpl = llama_model_chat_template(h->model, NULL);
    return (tmpl && *tmpl) ? 1 : 0;
}

// ------------------------------------------------------------------ decode

static int32_t cache_reserve(vtf_llm *h, int32_t need) {
    if (need <= h->cap_cached) return 0;
    int32_t cap = h->cap_cached ? h->cap_cached : 512;
    while (cap < need) cap *= 2;
    llama_token *p = (llama_token *)realloc(h->cached, sizeof(llama_token) * (size_t)cap);
    if (!p) return -1;
    h->cached = p;
    h->cap_cached = cap;
    return 0;
}

/**
 * Decode `n` token mulai posisi `pos0`.
 *
 * Memakai `struct llama_batch` yang dipakai ulang (bukan batch-ext): API ini
 * yang dipakai semua contoh llama.cpp, jadi paling stabil terhadap perubahan
 * internal. Posisi diisi eksplisit — inilah yang membuat KV reuse mungkin:
 * kita bisa melanjutkan dari posisi `common` tanpa mengevaluasi ulang prefix.
 */
static int32_t decode_range(vtf_llm *h, const llama_token *toks, int32_t n, int32_t pos0) {
    int32_t done = 0;
    while (done < n) {
        int32_t take = n - done;
        if (take > h->batch_cap) take = h->batch_cap;
        if (take <= 0) return -1;
        h->batch.n_tokens = 0; // reset tanpa alokasi (llama_batch_clear sudah dihapus di API 2026)
        for (int32_t i = 0; i < take; i++) {
            int32_t idx = done + i;
            h->batch.token[idx] = toks[idx];
            h->batch.pos[idx] = (llama_pos)(pos0 + idx);
            h->batch.n_seq_id[idx] = 1;
            h->batch.seq_id[idx][0] = 0;
            // logits hanya untuk token terakhir dari seluruh rentang
            h->batch.logits[idx] = (idx == n - 1) ? 1 : 0;
        }
        h->batch.n_tokens = take;
        g_ex_code = 0;
        int32_t rc = VTF_TRY(llama_decode(h->ctx, h->batch), (int32_t)-7);
        if (rc == -7) {
            std::snprintf(h->last_err, sizeof(h->last_err), "%s", g_ex_text);
            return -7;
        }
        if (rc < 0) return rc;
        // rc > 0 = peringatan (mis. KV penuh); lanjut bila masih bisa.
        if (rc == 1) return -3;
        done += take;
    }
    return 0;
}

typedef struct {
    float temperature;
    float top_p;
    float repeat_penalty;
    float freq_penalty;
    float pres_penalty;
    int32_t top_k;
    float min_p;
    int32_t seed;
    const char *grammar;   // GBNF, boleh NULL
} vtf_sampler_cfg;

// ------------------------------------------------- penjaga bentuk JSON (aman)
//
// Kenapa bukan `llama_sampler_init_grammar` saja?
//   Di llama.cpp master (Des 2026) sampler grammar memanggil
//   `GGML_ASSERT(!stacks.empty())` ketika state grammar habis (mis. model
//   mengirim token EOG kosong di tengah objek). GGML_ASSERT = abort(), bukan
//   exception: aplikasi Android langsung mati dan tidak bisa ditangkap
//   `catch_unwind`. GBNF juga tidak bisa memaksa apa pun bila vocab model tidak
//   punya token yang cocok dengan karakter awal grammar.
//
// Jadi jalur default memakai sampler kustom di bawah ini:
//   - keluaran WAJIB dimulai dengan literal `{"name":` (mode tool) atau `{`
//   - string/escape/kurung dijaga seimbang, kedalaman tidak pernah negatif
//   - token EOG kosong ditolak selama objek belum selesai
//   - setelah objek selesai, generasi dihentikan (lihat json_scan di run_generate)
// Semua operasi murni tabel token + DFA: tidak ada asersi, tidak ada abort.
//
// GBNF asli tetap tersedia lewat env `VTF_NATIVE_GRAMMAR=1` untuk eksperimen.

typedef struct {
    int32_t depth;
    int32_t in_string;
    int32_t escaped;
} vtf_json_state;

/** Satu karakter masuk ke state JSON; false = karakter itu tidak sah. */
static bool json_step(vtf_json_state *st, unsigned char c) {
    if (st->in_string) {
        if (st->escaped) { st->escaped = 0; return true; }
        if (c == '\\') { st->escaped = 1; return true; }
        if (c == '"') { st->in_string = 0; return true; }
        return c >= 0x20; // kontrol mentah tidak sah di dalam string
    }
    if (c == '"') { st->in_string = 1; return true; }
    if (c == '{' || c == '[') { st->depth++; return true; }
    if (c == '}' || c == ']') { if (st->depth <= 0) return false; st->depth--; return true; }
    // Di luar string hanya karakter yang mungkin muncul di JSON sah: pemisah,
    // angka, dan huruf penyusun true/false/null. Tanpa ini model 0.1B menyisipkan
    // sampah seperti `.!<` yang membuat hasil mustahil diperbaiki.
    if (c == ' ' || c == '\t' || c == '\n' || c == '\r') return true;
    if (c == ',' || c == ':') return true;
    if (c == '-' || c == '+' || c == '.' || (c >= '0' && c <= '9')) return true;
    if (c == 'e' || c == 'E') return true;
    if (c == 't' || c == 'r' || c == 'u' || c == 'f' || c == 'a' || c == 'l' || c == 's' || c == 'n') return true;
    return false;
}

typedef struct {
    const struct llama_vocab *vocab;
    std::vector<std::string> *pieces;
    const char *literal;   // literal pembuka yang wajib
    int32_t lit_len;
    int32_t lit_pos;
    vtf_json_state st;
    int32_t done;
} vtf_json_guard;

static bool json_guard_accepts(const vtf_json_guard *g, const std::string &piece) {
    if (piece.empty()) {
        // EOG: hanya sah bila literal & objek sudah selesai.
        return g->lit_pos >= g->lit_len && g->st.depth == 0 && !g->st.in_string;
    }
    vtf_json_state t = g->st;
    int32_t lp = g->lit_pos;
    for (size_t i = 0; i < piece.size(); i++) {
        unsigned char c = (unsigned char)piece[i];
        if (lp < g->lit_len) {
            if (c != (unsigned char)g->literal[lp]) return false;
            lp++;
            continue;
        }
        if (!json_step(&t, c)) return false;
    }
    return true;
}

static void json_guard_commit(vtf_json_guard *g, const std::string &piece) {
    if (piece.empty()) return;
    int32_t lp = g->lit_pos;
    for (size_t i = 0; i < piece.size(); i++) {
        unsigned char c = (unsigned char)piece[i];
        if (lp < g->lit_len) { lp++; continue; }
        json_step(&g->st, c);
    }
    g->lit_pos = lp;
    if (g->lit_pos >= g->lit_len && g->st.depth == 0 && !g->st.in_string) g->done = 1;
}

static const char *vjs_name(const struct llama_sampler *) { return "vtf-json"; }

static void vjs_accept(struct llama_sampler *smpl, llama_token token) {
    auto *g = (vtf_json_guard *)smpl->ctx;
    if (!g) return;
    if (token < 0 || (size_t)token >= g->pieces->size()) return;
    json_guard_commit(g, (*g->pieces)[(size_t)token]);
}

static void vjs_apply(struct llama_sampler *smpl, llama_token_data_array *cur_p) {
    auto *g = (vtf_json_guard *)smpl->ctx;
    if (!g || !cur_p) return;
    for (size_t i = 0; i < cur_p->size; i++) {
        llama_token id = cur_p->data[i].id;
        if (id < 0 || (size_t)id >= g->pieces->size()) {
            cur_p->data[i].logit = -INFINITY;
            continue;
        }
        if (!json_guard_accepts(g, (*g->pieces)[(size_t)id])) {
            cur_p->data[i].logit = -INFINITY;
        }
    }
}

static void vjs_reset(struct llama_sampler *smpl) {
    auto *g = (vtf_json_guard *)smpl->ctx;
    if (!g) return;
    g->lit_pos = 0;
    g->st.depth = 0;
    g->st.in_string = 0;
    g->st.escaped = 0;
    g->done = 0;
}

static struct llama_sampler *vjs_clone(const struct llama_sampler *smpl) {
    auto *g = (const vtf_json_guard *)smpl->ctx;
    if (!g) return NULL;
    auto *copy = new vtf_json_guard(*g);
    static struct llama_sampler_i iface = { vjs_name, vjs_accept, vjs_apply, vjs_reset, vjs_clone, NULL, NULL, NULL, NULL };
    return llama_sampler_init(&iface, copy);
}

static void vjs_free(struct llama_sampler *smpl) {
    auto *g = (vtf_json_guard *)smpl->ctx;
    delete g;
}

static struct llama_sampler *make_json_guard(const struct llama_vocab *vocab,
                                             std::vector<std::string> *pieces,
                                             const char *literal) {
    auto *g = new vtf_json_guard();
    g->vocab = vocab;
    g->pieces = pieces;
    g->literal = literal;
    g->lit_len = (int32_t)std::strlen(literal);
    g->lit_pos = 0;
    g->st.depth = 0;
    g->st.in_string = 0;
    g->st.escaped = 0;
    g->done = 0;
    static struct llama_sampler_i iface = { vjs_name, vjs_accept, vjs_apply, vjs_reset, vjs_clone, NULL, NULL, NULL, NULL };
    return llama_sampler_init(&iface, g);
}

/** Tabel potongan teks per token, dibangun sekali per sesi (bukan per token). */
static void build_piece_table(vtf_llm *h) {
    if (h->piece_table) return;
    auto *table = new std::vector<std::string>();
    int32_t n = llama_vocab_n_tokens(h->vocab);
    table->reserve((size_t)n);
    char buf[128];
    for (int32_t i = 0; i < n; i++) {
        int32_t k = llama_token_to_piece(h->vocab, i, buf, (int32_t)sizeof(buf), 0, false);
        if (k < 0) k = 0;
        if (k > (int32_t)sizeof(buf)) k = (int32_t)sizeof(buf);
        table->emplace_back(buf, (size_t)k);
    }
    h->piece_table = table;
}

static struct llama_sampler *make_sampler_inner(vtf_llm *h, const vtf_sampler_cfg *c) {
    struct llama_sampler *smpl = llama_sampler_chain_init(llama_sampler_chain_default_params());
    if (!smpl) return NULL;
    int32_t n_vocab = llama_vocab_n_tokens(h->vocab);

    // Pembatas bentuk paling depan: hanya token yang menjaga JSON sah yang
    // punya peluang dipilih. Urutan ini penting — kalau penalty/top-k berjalan
    // lebih dulu, token "haram" bisa lolos lewat kandidat yang sempit.
    if (c->grammar && *c->grammar) {
        // Grammar dari pemanggil WAJIB dipakai apa adanya. Sebelumnya shim
        // diam-diam menggantinya dengan penjaga JSON bergaya `{"name":` kecuali
        // env VTF_NATIVE_GRAMMAR diset — akibatnya grammar sah seperti
        // `root ::= "atas" | "bawah"` tidak pernah berlaku dan audit GBNF
        // melaporkan "tidak dipatuhi" padahal penyebabnya shim.
        // Penjaga JSON kini hanya cadangan bila grammar gagal diinisialisasi.
        struct llama_sampler *g = NULL;
        if (!getenv("VTF_JSON_GUARD")) {
            g = llama_sampler_init_grammar(h->vocab, c->grammar, "root");
        }
        if (g) {
            llama_sampler_chain_add(smpl, g);
        } else {
            build_piece_table(h);
            if (h->piece_table) {
                struct llama_sampler *jg = make_json_guard(h->vocab, h->piece_table, "{\"name\":");
                if (jg) llama_sampler_chain_add(smpl, jg);
            }
        }
    }
    if (c->repeat_penalty > 1.0f || c->freq_penalty != 0.0f || c->pres_penalty != 0.0f) {
        llama_sampler_chain_add(smpl,
            llama_sampler_init_penalties(n_vocab, 128,
                                         c->repeat_penalty > 0.0f ? c->repeat_penalty : 1.0f,
                                         c->freq_penalty, c->pres_penalty));
    }
    if (c->temperature <= 0.01f) {
        llama_sampler_chain_add(smpl, llama_sampler_init_greedy());
        return smpl;
    }
    llama_sampler_chain_add(smpl, llama_sampler_init_top_k(c->top_k > 0 ? c->top_k : 40));
    llama_sampler_chain_add(smpl, llama_sampler_init_top_p(c->top_p > 0 ? c->top_p : 0.95f, 1));
    llama_sampler_chain_add(smpl, llama_sampler_init_min_p(c->min_p > 0 ? c->min_p : 0.05f, 1));
    llama_sampler_chain_add(smpl, llama_sampler_init_temp(c->temperature));
    uint32_t seed = c->seed > 0 ? (uint32_t)c->seed : LLAMA_DEFAULT_SEED;
    llama_sampler_chain_add(smpl, llama_sampler_init_dist(seed));
    return smpl;
}

/**
 * Versi tahan-exception: konstruksi sampler tidak boleh menjatuhkan aplikasi.
 * Kalau gagal, generasi tetap jalan tanpa pembatas bentuk (dan alasannya
 * dicatat untuk UI).
 */
static struct llama_sampler *make_sampler(vtf_llm *h, const vtf_sampler_cfg *c) {
    try {
        struct llama_sampler *s = make_sampler_inner(h, c);
        if (s) return s;
    } catch (const std::exception &e) {
        std::snprintf(h->last_err, sizeof(h->last_err),
                      "sampler ditolak: %s", e.what());
    } catch (...) {
        std::snprintf(h->last_err, sizeof(h->last_err),
                      "sampler ditolak (exception tak dikenal)");
    }
    vtf_sampler_cfg tanpa = *c;
    tanpa.grammar = NULL;
    try {
        return make_sampler_inner(h, &tanpa);
    } catch (...) {
        return NULL;
    }
}

/**
 * Cek stop sequence pada akumulasi teks. `stops` = daftar dipisah '|'.
 * Mengembalikan offset pertama tempat keluaran harus dipotong, atau -1.
 */
static int32_t stop_offset(const char *acc, const char *stops) {
    if (!stops || !*stops) return -1;
    const char *p = stops;
    int32_t best = -1;
    while (*p) {
        const char *bar = strchr(p, '|');
        size_t n = bar ? (size_t)(bar - p) : strlen(p);
        if (n > 0 && n < VTF_MAX_STOP_LEN) {
            char pat[VTF_MAX_STOP_LEN];
            memcpy(pat, p, n);
            pat[n] = '\0';
            const char *hit = strstr(acc, pat);
            if (hit) {
                int32_t off = (int32_t)(hit - acc);
                if (best < 0 || off < best) best = off;
            }
        }
        if (!bar) break;
        p = bar + 1;
    }
    return best;
}

static int32_t common_prefix(const llama_token *a, int32_t na, const llama_token *b, int32_t nb) {
    int32_t n = na < nb ? na : nb;
    int32_t i = 0;
    while (i < n && a[i] == b[i]) i++;
    return i;
}

/**
 * Pelacak kedalaman JSON untuk mode grammar.
 *
 * Kenapa perlu: setelah grammar mencapai akhir (JSON sudah lengkap),
 * llama.cpp memanggil `GGML_ASSERT(!stacks.empty())` pada token berikutnya —
 * asersi itu meng-abort proses, bukan error yang bisa ditangkap. Jadi kita
 * berhenti **tepat** saat objek JSON selesai: kedalaman kembali 0 dan karakter
 * terakhir (non-spasi) menutup objek. Ini juga menghemat token.
 */
typedef struct {
    int32_t depth;
    int32_t in_string;
    int32_t escaped;
    int32_t saw_open;
    char last_non_ws;
} vtf_json_scan;

static void json_scan_feed(vtf_json_scan *st, const char *buf, int32_t n) {
    for (int32_t i = 0; i < n; i++) {
        char c = buf[i];
        if (c != ' ' && c != '\t' && c != '\n' && c != '\r') st->last_non_ws = c;
        if (st->in_string) {
            if (st->escaped) {
                st->escaped = 0;
            } else if (c == '\\') {
                st->escaped = 1;
            } else if (c == '"') {
                st->in_string = 0;
            }
            continue;
        }
        if (c == '"') { st->in_string = 1; continue; }
        if (c == '{' || c == '[') { st->depth++; st->saw_open = 1; }
        else if (c == '}' || c == ']') { if (st->depth > 0) st->depth--; }
    }
}

static int32_t json_scan_complete(const vtf_json_scan *st) {
    return st->saw_open && st->depth == 0 && !st->in_string &&
           (st->last_non_ws == '}' || st->last_non_ws == ']');
}

/**
 * Inti generasi. Semua parameter eksplisit; `cancel` boleh NULL.
 * Mengembalikan jumlah token yang dihasilkan, atau negatif pada error.
 */
static int32_t run_generate(vtf_llm *h, const char *prompt, int32_t max_tokens,
                            const vtf_sampler_cfg *cfg, const char *stops,
                            int32_t reuse_kv, const volatile int32_t *cancel,
                            char *out, int32_t outlen, vtf_token_cb cb, void *user,
                            char *err, int32_t errlen) {
    if (!h || !h->ctx) {
        set_err(err, errlen, "sesi tidak aktif");
        return -1;
    }
    if (out && outlen > 0) out[0] = '\0';

    // --- tokenisasi prompt --------------------------------------------------
    int64_t t0 = now_us();
    int32_t need = vtf_llm_tokenize(h, prompt ? prompt : "", 1, NULL, 0);
    if (need < 0) need = -need;
    if (need <= 0) {
        set_err(err, errlen, "tokenisasi prompt gagal (teks kosong?)");
        return -1;
    }
    // Sisakan ruang untuk generasi; potong dari depan bila prompt kebesaran.
    int32_t room = h->n_ctx - max_tokens - 4;
    if (room < 16) room = h->n_ctx / 2;
    llama_token *toks = (llama_token *)malloc(sizeof(llama_token) * (size_t)need);
    if (!toks) {
        set_err(err, errlen, "alokasi buffer token gagal");
        return -1;
    }
    int32_t n_prompt = vtf_llm_tokenize(h, prompt ? prompt : "", 1, toks, need);
    if (n_prompt < 0) {
        free(toks);
        set_err(err, errlen, "tokenisasi prompt gagal");
        return -1;
    }
    if (n_prompt > room) {
        int32_t drop = n_prompt - room;
        memmove(toks, toks + drop, sizeof(llama_token) * (size_t)room);
        n_prompt = room;
    }

    llama_memory_t mem = llama_get_memory(h->ctx);

    // --- KV REUSE -----------------------------------------------------------
    int32_t common = 0;
    if (reuse_kv && h->n_cached > 0) {
        common = common_prefix(h->cached, h->n_cached, toks, n_prompt);
        // Jangan percaya logits lama: minimal satu token harus dievaluasi ulang
        // agar sampling membaca posisi terakhir prompt.
        if (common == n_prompt && h->logits_pos == n_prompt - 1) {
            // persis sama & logits valid -> tidak perlu decode apa pun
        } else if (common >= n_prompt) {
            common = n_prompt > 0 ? n_prompt - 1 : 0;
        }
        // Model recurrent/hibrida (mis. Falcon-H1 = Mamba+attention) menyimpan
        // state yang TIDAK bisa dipotong sebagian: `seq_rm(0, common, -1)` akan
        // membuat decode berikutnya gagal. Untuk model seperti ini KV hanya
        // dipakai ulang bila prompt baru persis memperpanjang cache.
        if ((h->is_recurrent || h->is_hybrid) && common < h->n_cached) {
            llama_memory_clear(mem, true);
            h->n_cached = 0;
            h->logits_pos = -1;
            common = 0;
        }
        if (common == 0) {
            // Prefix tidak berbagi satu token pun: sisa KV lama WAJIB dibuang,
            // kalau tidak `llama_decode` menabrak sel posisi 0 yang masih terisi
            // (gejala: "decode prompt gagal" pada prompt kedua yang berbeda).
            llama_memory_clear(mem, true);
            // `clear` tidak selalu membuang state rekuren (Falcon-H1: modul
            // "mixed slots"), jadi buang juga seluruh rentang sequence 0.
            llama_memory_seq_rm(mem, 0, 0, -1);
            h->n_cached = 0;
            h->logits_pos = -1;
        } else if (common < h->n_cached) {
            // `seq_rm` mengembalikan false bila memory tidak bisa memangkas
            // sebagian (Mamba/hibrida/SWA). Jangan percaya begitu saja: kalau
            // gagal, buang seluruh state supaya posisi token berikutnya sah.
            if (!llama_memory_seq_rm(mem, 0, (llama_pos)common, -1)) {
                llama_memory_clear(mem, true);
                h->n_cached = 0;
                h->logits_pos = -1;
                common = 0;
            }
        }
        if (getenv("VTF_DEBUG_KV")) {
            fprintf(stderr, "[kv] hybrid=%d rec=%d common=%d n_cached=%d\n",
                    h->is_hybrid, h->is_recurrent, common, h->n_cached);
        }
        h->last_reused_tokens = common;
    } else {
        llama_memory_clear(mem, true);
        llama_memory_seq_rm(mem, 0, 0, -1);
        h->n_cached = 0;
        h->logits_pos = -1;
        h->last_reused_tokens = 0;
    }

    if (cache_reserve(h, n_prompt + max_tokens + 8) != 0) {
        free(toks);
        set_err(err, errlen, "alokasi cache token gagal");
        return -1;
    }
    memcpy(h->cached, toks, sizeof(llama_token) * (size_t)n_prompt);
    h->n_cached = n_prompt;

    if (common < n_prompt) {
        int32_t rc = decode_range(h, toks, n_prompt, common);
        if (rc != 0) {
            free(toks);
            set_err(err, errlen, h->last_err[0] ? h->last_err
                                                 : "decode prompt gagal (konteks penuh / RAM kurang?)");
            h->last_err[0] = '\0';
            return -2;
        }
        h->logits_pos = n_prompt - 1;
    }
    free(toks);
    int64_t t1 = now_us();

    // --- loop generasi ------------------------------------------------------
    struct llama_sampler *smpl = make_sampler(h, cfg);
    if (!smpl) {
        set_err(err, errlen, "gagal membuat sampler");
        return -1;
    }
    char *acc = (char *)malloc(VTF_ACC_CAP);
    if (!acc) {
        llama_sampler_free(smpl);
        set_err(err, errlen, "alokasi buffer keluaran gagal");
        return -1;
    }
    acc[0] = '\0';
    int32_t alen = 0;
    int32_t produced = 0;
    int32_t stopped = 0;
    char piece[256];
    int64_t t2 = t1;
    vtf_json_scan jscan;
    memset(&jscan, 0, sizeof(jscan));
    const int32_t json_mode = (cfg->grammar && *cfg->grammar) ? 1 : 0;

    int32_t pos = n_prompt;
    while (produced < max_tokens) {
        if (cancel && *cancel) { stopped = 2; break; }
        llama_token id = VTF_TRY(llama_sampler_sample(smpl, h->ctx, -1), (llama_token)-1);
        if (id < 0) { stopped = 7; break; }
        if (llama_vocab_is_eog(h->vocab, id)) { stopped = 1; break; }
        // JANGAN memanggil llama_sampler_accept di sini: sejak llama.cpp 2025
        // `llama_sampler_sample` sudah meng-accept token yang dipilih. Memanggil
        // lagi membuat state grammar maju dua kali per token — persis bug yang
        // membuat keluaran "{"m" padahal literal yang dipaksa "{"name":".

        int32_t np = VTF_TRY(llama_token_to_piece(h->vocab, id, piece, (int32_t)sizeof(piece), 0, false), (int32_t)0);
        // Token tanpa teks (EOG varian / token kontrol) = akhir sekuens.
        // Ini juga mencegah grammar llama.cpp masuk ke keadaan kosong lalu
        // menabrak `GGML_ASSERT(!stacks.empty())` pada token berikutnya.
        if (np <= 0) { stopped = 6; break; }
        if (np > 0 && alen + np < VTF_ACC_CAP) {
            memcpy(acc + alen, piece, (size_t)np);
            alen += np;
            acc[alen] = '\0';
            if (h->n_cached < h->cap_cached) h->cached[h->n_cached++] = id;
            produced++;
            if (cb) cb(piece, np, user);
            int32_t cut = stop_offset(acc, stops);
            if (cut >= 0) { stopped = 3; alen = cut; acc[alen] = '\0'; break; }
            if (json_mode) {
                json_scan_feed(&jscan, piece, np);
                if (json_scan_complete(&jscan)) { stopped = 5; break; }
            }
        }
        // Hentikan bila konteks hampir penuh.
        if (pos >= h->n_ctx - 4) { stopped = 4; break; }
        if (decode_range(h, &id, 1, pos) != 0) break;
        h->logits_pos = pos;
        pos++;
        t2 = now_us();
    }
    llama_sampler_free(smpl);

    if (out && outlen > 0) {
        int32_t keep = alen < outlen - 1 ? alen : outlen - 1;
        memcpy(out, acc, (size_t)keep);
        out[keep] = '\0';
    }
    h->total_tokens += (uint64_t)produced;
    h->last_prompt_tokens = n_prompt;
    h->last_gen_tokens = produced;
    h->last_prompt_us = t1 - t0;
    h->last_gen_us = t2 > t1 ? t2 - t1 : 0;
    free(acc);

    if (stopped == 2) {
        set_err(err, errlen, "dibatalkan");
        // pembatalan bukan error fatal: kembalikan jumlah token yang dihasilkan
    }
    return produced;
}

/** Versi lama (tanpa grammar/stop). */
int32_t vtf_llm_generate(void *handle, const char *prompt, int32_t max_tokens,
                         float temperature, float top_p, float repeat_penalty,
                         char *out, int32_t outlen, char *err, int32_t errlen) {
    vtf_llm *h = (vtf_llm *)handle;
    vtf_sampler_cfg cfg = { temperature, top_p, repeat_penalty, 0.0f, 0.0f, 40, 0.05f, 0, NULL };
    return run_generate(h, prompt, max_tokens > 0 ? max_tokens : 128, &cfg, NULL,
                        0, NULL, out, outlen, NULL, NULL, err, errlen);
}

/** Versi lengkap 2.1.x (kompatibilitas): sampler + grammar + stop + stream. */
int32_t vtf_llm_generate_ex(void *handle, const char *prompt, int32_t max_tokens,
                            float temperature, float top_p, float repeat_penalty,
                            float frequency_penalty, float presence_penalty,
                            int32_t top_k, float min_p, const char *grammar,
                            const char *stops, char *out, int32_t outlen,
                            vtf_token_cb cb, void *user, char *err, int32_t errlen) {
    vtf_sampler_cfg cfg = { temperature, top_p, repeat_penalty, frequency_penalty,
                            presence_penalty, top_k, min_p, 0, grammar };
    return run_generate((vtf_llm *)handle, prompt, max_tokens > 0 ? max_tokens : 128,
                        &cfg, stops, 0, NULL, out, outlen, cb, user, err, errlen);
}

/**
 * Versi 2.2: tambah KV reuse, pembatalan, dan seed.
 * `cancel` menunjuk flag int32 yang dibaca setiap token (0 = lanjut).
 */
int32_t vtf_llm_generate_full(void *handle, const char *prompt, int32_t max_tokens,
                              float temperature, float top_p, float repeat_penalty,
                              float frequency_penalty, float presence_penalty,
                              int32_t top_k, float min_p, int32_t seed,
                              const char *grammar, const char *stops,
                              int32_t reuse_kv, const volatile int32_t *cancel,
                              char *out, int32_t outlen,
                              vtf_token_cb cb, void *user, char *err, int32_t errlen) {
    vtf_sampler_cfg cfg = { temperature, top_p, repeat_penalty, frequency_penalty,
                            presence_penalty, top_k, min_p, seed, grammar };
    return run_generate((vtf_llm *)handle, prompt, max_tokens > 0 ? max_tokens : 128,
                        &cfg, stops, reuse_kv, cancel, out, outlen, cb, user, err, errlen);
}

int32_t vtf_llm_generate_stream(void *handle, const char *prompt, int32_t max_tokens,
                                float temperature, float top_p, float repeat_penalty,
                                vtf_token_cb cb, void *user, char *err, int32_t errlen) {
    vtf_sampler_cfg cfg = { temperature, top_p, repeat_penalty, 0.0f, 0.0f, 40, 0.05f, 0, NULL };
    return run_generate((vtf_llm *)handle, prompt, max_tokens, &cfg, NULL,
                        0, NULL, NULL, 0, cb, user, err, errlen);
}

} // extern "C"
