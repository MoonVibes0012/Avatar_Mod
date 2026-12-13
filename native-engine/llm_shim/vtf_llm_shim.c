// ============================================================================
// vtf_llm_shim.c — jembatan C tipis di atas llama.cpp
// ============================================================================
// Kenapa ada shim C? Struct `llama_model_params` / `llama_context_params`
// berubah antar versi llama.cpp. Kalau Rust menyalin layout struct itu,
// setiap update llama.cpp akan merusak ABI secara diam-diam (salah baca
// memori, crash tanpa pesan). Dengan shim ini Rust hanya melihat 4 fungsi
// dengan tipe skalar + char*, jadi layout struct tetap urusan header C.
//
// Dibangun oleh build.rs saat fitur `llm` aktif.

#include "llama.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    struct llama_model *model;
    struct llama_context *ctx;
    int32_t n_ctx;
    int32_t n_threads;
    uint64_t total_tokens;
} vtf_llm;

static void set_err(char *err, int errlen, const char *msg) {
    if (!err || errlen <= 0) return;
    snprintf(err, (size_t)errlen, "%s", msg ? msg : "unknown error");
}

void *vtf_llm_create(const char *path, int32_t n_ctx, int32_t n_gpu_layers,
                     int32_t n_threads, char *err, int32_t errlen) {
    if (!path || !*path) {
        set_err(err, errlen, "path model kosong");
        return NULL;
    }
    llama_backend_init();

    struct llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = n_gpu_layers;
    mp.use_mmap = true;   // bobot tidak disalin ke heap -> hemat RAM
    mp.use_mlock = false; // mlock di Android memicu OOM killer

    struct llama_model *model = llama_model_load_from_file(path, mp);
    if (!model) {
        set_err(err, errlen, "gagal memuat model (format/kuantisasi tidak didukung?)");
        return NULL;
    }

    struct llama_context_params cp = llama_context_default_params();
    cp.n_ctx = (uint32_t)(n_ctx > 0 ? n_ctx : 2048);
    cp.n_batch = 256;
    cp.n_ubatch = 128;
    cp.n_threads = n_threads > 0 ? n_threads : 4;
    cp.n_threads_batch = cp.n_threads;

    struct llama_context *ctx = llama_new_context_with_model(model, cp);
    if (!ctx) {
        llama_model_free(model);
        set_err(err, errlen, "gagal membuat context (RAM tidak cukup untuk KV cache?)");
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
    h->n_ctx = (int32_t)cp.n_ctx;
    h->n_threads = (int32_t)cp.n_threads;
    return h;
}

// Mengembalikan jumlah token keluaran, atau -1 saat gagal (pesan di `err`).
int32_t vtf_llm_generate(void *handle, const char *prompt, int32_t max_tokens,
                         float temperature, float top_p, float repeat_penalty,
                         char *out, int32_t outlen, char *err, int32_t errlen) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h) {
        set_err(err, errlen, "handle null");
        return -1;
    }
    if (!prompt || !out || outlen <= 0) {
        set_err(err, errlen, "argumen tidak valid");
        return -1;
    }
    out[0] = '\0';

    // Prompt penuh dikirim setiap panggilan (histori ada di sisi Rust),
    // jadi KV cache dibersihkan agar tidak menumpuk antar giliran.
    llama_kv_cache_clear(h->ctx);

    int32_t n_prompt_max = h->n_ctx - max_tokens - 8;
    if (n_prompt_max < 32) n_prompt_max = 32;

    int32_t n_tokens = -llama_tokenize(h->model, prompt, (int32_t)strlen(prompt), NULL, 0, true, true);
    if (n_tokens <= 0) {
        set_err(err, errlen, "tokenisasi gagal");
        return -1;
    }
    llama_token *tokens = (llama_token *)malloc(sizeof(llama_token) * (size_t)n_tokens);
    if (!tokens) {
        set_err(err, errlen, "OOM saat tokenisasi");
        return -1;
    }
    if (llama_tokenize(h->model, prompt, (int32_t)strlen(prompt), tokens, n_tokens, true, true) < 0) {
        free(tokens);
        set_err(err, errlen, "tokenisasi gagal (buffer)");
        return -1;
    }

    // Potong dari depan: instruksi terbaru ada di ekor prompt.
    int32_t start = 0;
    if (n_tokens > n_prompt_max) start = n_tokens - n_prompt_max;

    for (int32_t i = start; i < n_tokens; i++) {
        struct llama_batch batch = llama_batch_get_one(&tokens[i], 1);
        if (llama_decode(h->ctx, batch) != 0) {
            free(tokens);
            set_err(err, errlen, "llama_decode gagal (konteks penuh?)");
            return -1;
        }
    }
    free(tokens);

    struct llama_sampler *smpl = llama_sampler_chain_init(llama_sampler_chain_default_params());
    llama_sampler_chain_add(smpl, llama_sampler_init_penalties(64, repeat_penalty, 0.0f, 0.0f));
    llama_sampler_chain_add(smpl, llama_sampler_init_top_k(40));
    llama_sampler_chain_add(smpl, llama_sampler_init_top_p(top_p, 1));
    llama_sampler_chain_add(smpl, llama_sampler_init_temp(temperature > 0.0f ? temperature : 0.01f));
    llama_sampler_chain_add(smpl, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));

    int32_t produced = 0;
    size_t used = 0;
    while (produced < max_tokens) {
        llama_token id = llama_sampler_sample(smpl, h->ctx, -1);
        if (llama_token_is_eog(h->model, id)) break;
        llama_sampler_accept(smpl, id);

        char piece[256];
        int32_t n = llama_token_to_piece(h->model, id, piece, (int32_t)sizeof(piece), 0, false);
        if (n > 0) {
            if (used + (size_t)n + 1 >= (size_t)outlen) break; // UI tidak boleh kebanjiran
            memcpy(out + used, piece, (size_t)n);
            used += (size_t)n;
            out[used] = '\0';
        }
        produced++;

        struct llama_batch batch = llama_batch_get_one(&id, 1);
        if (llama_decode(h->ctx, batch) != 0) break;
    }

    llama_sampler_free(smpl);
    h->total_tokens += (uint64_t)produced;

    // Model bisa mengeluarkan byte non-UTF8 di tengah karakter: buang ekor rusak.
    while (used > 0 && (out[used - 1] & 0xC0) == 0x80) out[--used] = '\0';
    return produced;
}

void vtf_llm_free(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h) return;
    if (h->ctx) llama_free(h->ctx);
    if (h->model) llama_model_free(h->model);
    free(h);
}

// Versi runtime llama.cpp (string statis aman untuk JNI).
const char *vtf_llm_version(void) { return "llama.cpp (shim v1)"; }
