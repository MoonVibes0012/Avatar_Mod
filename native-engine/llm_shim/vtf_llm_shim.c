// ============================================================================
// vtf_llm_shim.c — jembatan C tipis di atas llama.cpp (API 2026)
// ============================================================================
// Kenapa ada shim C?
//   Struct `llama_model_params`, `llama_context_params`, dan `llama_batch`
//   berubah antar versi llama.cpp. Kalau Rust menyalin layout struct itu,
//   setiap update llama.cpp merusak ABI secara diam-diam (salah baca memori,
//   crash tanpa pesan). Shim ini membuat Rust hanya melihat pointer opaque +
//   skalar + char*, sehingga layout tetap urusan header C.
//
// Fitur (2.1.1):
//   - muat model (mmap, tanpa mlock → aman di Android)
//   - FLASH ATTENTION + KV cache terkuantisasi (Q8_0 / Q4_0 / F16)
//   - sampler chain lengkap: penalties (repeat/freq/present), top-k, top-p,
//     min-p, temperature, dist — plus GBNF grammar (forced tool calling)
//   - stop sequence berbasis teks (</think>, </json>, \n\nUser:, …)
//   - chat template bawaan model (Qwen/Llama/Gemma/Phi)
//   - streaming token lewat callback (UI mengetik real-time)
//
// Dibangun oleh build.rs saat fitur `llm` aktif.
// ============================================================================

#include "llama.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Kode KV cache yang dipakai Rust (jangan diubah tanpa mengubah perf.rs).
#define VTF_KV_F16  0
#define VTF_KV_Q8_0 1
#define VTF_KV_Q4_0 2

typedef struct {
    struct llama_model *model;
    struct llama_context *ctx;
    const struct llama_vocab *vocab;
    int32_t n_ctx;
    int32_t n_threads;
    int32_t flash_attn;
    int32_t type_k;
    int32_t type_v;
    uint64_t total_tokens;
} vtf_llm;

typedef void (*vtf_token_cb)(const char *piece, int32_t len, void *user);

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
 * Buat sesi LLM dengan konfigurasi performa lengkap.
 * flash_attn: 1 = paksa aktif, 0 = mati (AUTO dilewati agar perilaku
 *   deterministik antar perangkat — pada Mali/Xclipse AUTO sering memilih
 *   jalur lambat).
 */
void *vtf_llm_create_ex(const char *path, int32_t n_ctx, int32_t n_gpu_layers,
                        int32_t n_threads, int32_t flash_attn,
                        int32_t type_k, int32_t type_v,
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
    // Muat langsung (tidak menunggu semua buffer) supaya splash tidak 8 detik.
    mp.use_extra_bufts = true;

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
    cp.no_perf = true;

    // --- FLASH ATTENTION -----------------------------------------------------
    // Menghemat KV cache 30–50% pada konteks panjang (tidak menyimpan matriks
    // skor penuh) dan memangkas bandwidth memori — kunci di GPU Mali/Adreno.
    cp.flash_attn_type = flash_attn ? LLAMA_FLASH_ATTN_TYPE_ENABLED
                                    : LLAMA_FLASH_ATTN_TYPE_DISABLED;

    // --- KV CACHE TERKUANTISASI ---------------------------------------------
    // Q8_0: ukuran ~53% F16, kualitas hampir sama. Q4_0: ~28%, cocok untuk
    // model < 2B dengan konteks panjang. V-cache terkuantisasi WAJIB flash attn.
    cp.type_k = kv_from_code(type_k);
    cp.type_v = kv_from_code(type_v);
    if (type_v != VTF_KV_F16 && !flash_attn) {
        cp.type_v = GGML_TYPE_F16; // jaga-jaga: V kuantisasi tanpa FA tidak valid
    }

    struct llama_context *ctx = llama_init_from_model(model, cp);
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
    h->vocab = llama_model_get_vocab(model);
    h->n_ctx = (int32_t)cp.n_ctx;
    h->n_threads = (int32_t)cp.n_threads;
    h->flash_attn = flash_attn ? 1 : 0;
    h->type_k = type_k;
    h->type_v = type_v;
    return h;
}

/** Kompatibilitas: konfigurasi default (FA aktif, KV Q8_0). */
void *vtf_llm_create(const char *path, int32_t n_ctx, int32_t n_gpu_layers,
                     int32_t n_threads, char *err, int32_t errlen) {
    return vtf_llm_create_ex(path, n_ctx, n_gpu_layers, n_threads,
                             1, VTF_KV_Q8_0, VTF_KV_Q8_0, err, errlen);
}

void vtf_llm_free(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h) return;
    if (h->ctx) llama_free(h->ctx);
    if (h->model) llama_model_free(h->model);
    free(h);
}

int32_t vtf_llm_context_size(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    return h ? h->n_ctx : 0;
}

int32_t vtf_llm_vocab_size(void *handle) {
    vtf_llm *h = (vtf_llm *)handle;
    return (h && h->vocab) ? llama_vocab_n_tokens(h->vocab) : 0;
}

/** Ringkasan konfigurasi aktif — dipakai UI untuk readout performa. */
void vtf_llm_perf_json(void *handle, char *out, int32_t outlen) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!out || outlen <= 0) return;
    if (!h) { snprintf(out, (size_t)outlen, "{}"); return; }
    snprintf(out, (size_t)outlen,
             "{\"flash_attn\":%d,\"type_k\":%d,\"type_v\":%d,\"n_threads\":%d,\"n_ctx\":%d}",
             h->flash_attn, h->type_k, h->type_v, h->n_threads, h->n_ctx);
}

const char *vtf_llm_version(void) {
    return "llama.cpp (vtf-shim/2.1.1)";
}

// --------------------------------------------------------------- chat template

/**
 * Format system+user memakai template bawaan model. Mengembalikan panjang
 * hasil (>=0) atau negatif bila buffer kurang / template tidak ada.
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
    int32_t written = llama_chat_apply_template(tmpl, msgs, n, true, out, outlen);
    if (written < 0) {
        // Model tanpa template: fallback format ChatML yang paling umum.
        return snprintf(out, (size_t)outlen,
                        "<|im_start|>system\n%s<|im_end|>\n<|im_start|>user\n%s<|im_end|>\n<|im_start|>assistant\n",
                        system ? system : "", user ? user : "");
    }
    return written;
}

// ------------------------------------------------------------------ generate

static int32_t decode_prompt(vtf_llm *h, const char *prompt) {
    int32_t need = -llama_tokenize(h->vocab, prompt, (int32_t)strlen(prompt), NULL, 0, true, true);
    if (need <= 0) return -1;
    if (need > h->n_ctx) need = h->n_ctx; // potong, jangan crash
    llama_token *tokens = (llama_token *)malloc(sizeof(llama_token) * (size_t)need);
    if (!tokens) return -1;
    int32_t n = llama_tokenize(h->vocab, prompt, (int32_t)strlen(prompt), tokens, need, true, true);
    if (n < 0) { free(tokens); return -1; }
    for (int32_t i = 0; i < n; i += 128) {
        int32_t take = (n - i) > 128 ? 128 : (n - i);
        struct llama_batch batch = llama_batch_get_one(tokens + i, take);
        if (llama_decode(h->ctx, batch) != 0) {
            free(tokens);
            return -2;
        }
    }
    free(tokens);
    return n;
}

typedef struct {
    float temperature;
    float top_p;
    float repeat_penalty;
    float freq_penalty;
    float pres_penalty;
    int32_t top_k;
    float min_p;
    const char *grammar;   // GBNF, boleh NULL
} vtf_sampler_cfg;

static struct llama_sampler *make_sampler(vtf_llm *h, const vtf_sampler_cfg *c) {
    struct llama_sampler *smpl = llama_sampler_chain_init(llama_sampler_chain_default_params());
    int32_t n_vocab = llama_vocab_n_tokens(h->vocab);

    // Grammar paling depan: setiap token berikutnya sudah dibatasi bentuknya,
    // sehingga model kecil tidak bisa "keluar jalur" walau suhunya tinggi.
    if (c->grammar && *c->grammar) {
        struct llama_sampler *g = llama_sampler_init_grammar(h->vocab, c->grammar, "root");
        if (g) llama_sampler_chain_add(smpl, g);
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
    llama_sampler_chain_add(smpl, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
    return smpl;
}

/**
 * Cek apakah akumulasi teks memuat salah satu stop sequence.
 * `stops` = daftar dipisah '|' (mis. "</think>|</json>|\n\nUser:").
 * Mengembalikan offset tempat keluaran harus dipotong, atau -1.
 */
static int32_t stop_offset(const char *acc, int32_t len, const char *stops) {
    if (!stops || !*stops) return -1;
    const char *p = stops;
    int32_t best = -1;
    while (*p) {
        const char *bar = strchr(p, '|');
        size_t n = bar ? (size_t)(bar - p) : strlen(p);
        if (n > 0 && n < 64) {
            char pat[64];
            memcpy(pat, p, n);
            pat[n] = '\0';
            // cari di acc (acc sudah NUL-terminated oleh pemanggil)
            char *hit = strstr(acc, pat);
            if (hit) {
                int32_t off = (int32_t)(hit - acc);
                if (best < 0 || off < best) best = off;
            }
        }
        if (!bar) break;
        p = bar + 1;
    }
    (void)len;
    return best;
}

#define VTF_ACC_CAP 8192

static int32_t run_generate(vtf_llm *h, const char *prompt, int32_t max_tokens,
                            const vtf_sampler_cfg *cfg, const char *stops,
                            char *out, int32_t outlen, vtf_token_cb cb, void *user,
                            char *err, int32_t errlen) {
    llama_memory_clear(llama_get_memory(h->ctx), true);
    if (decode_prompt(h, prompt) < 0) {
        set_err(err, errlen, "tokenisasi/decode prompt gagal (konteks terlalu panjang?)");
        return -1;
    }
    struct llama_sampler *smpl = make_sampler(h, cfg);
    int32_t produced = 0;
    int32_t written = 0;
    char piece[256];
    char acc[VTF_ACC_CAP];
    int32_t alen = 0;
    acc[0] = '\0';

    while (produced < max_tokens) {
        llama_token id = llama_sampler_sample(smpl, h->ctx, -1);
        if (llama_vocab_is_eog(h->vocab, id)) break;
        llama_sampler_accept(smpl, id);
        int32_t n = llama_token_to_piece(h->vocab, id, piece, (int32_t)sizeof(piece), 0, false);
        if (n > 0) {
            piece[n] = '\0';
            // akumulasi untuk deteksi stop sequence (dibatasi 8 KB)
            if (alen + n < VTF_ACC_CAP) {
                memcpy(acc + alen, piece, (size_t)n);
                alen += n;
                acc[alen] = '\0';
            }
            int32_t cut = stop_offset(acc, alen, stops);
            if (cut >= 0) {
                // potong di stop sequence: tulis sisa yang masih aman
                if (out && written < outlen) {
                    int32_t room = outlen - written - 1;
                    int32_t keep = cut - written;
                    if (keep > room) keep = room;
                    if (keep > 0) {
                        memcpy(out + written, acc + written, (size_t)keep);
                        written += keep;
                        out[written] = '\0';
                    }
                }
                break;
            }
            if (out && written + n < outlen) {
                memcpy(out + written, piece, (size_t)n);
                written += n;
                out[written] = '\0';
            }
            if (cb) cb(piece, n, user);
            produced++;
        }
        // Hentikan bila konteks hampir penuh.
        if (llama_memory_seq_pos_max(llama_get_memory(h->ctx), 0) >= (llama_pos)(h->n_ctx - 4)) break;
        struct llama_batch batch = llama_batch_get_one(&id, 1);
        if (llama_decode(h->ctx, batch) != 0) break;
    }
    llama_sampler_free(smpl);
    h->total_tokens += (uint64_t)produced;
    return produced;
}

/** Versi lama (tanpa grammar/stop) — dipertahankan untuk kompatibilitas. */
int32_t vtf_llm_generate(void *handle, const char *prompt, int32_t max_tokens,
                         float temperature, float top_p, float repeat_penalty,
                         char *out, int32_t outlen, char *err, int32_t errlen) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !h->ctx) {
        set_err(err, errlen, "sesi tidak aktif");
        return -1;
    }
    if (out && outlen > 0) out[0] = '\0';
    vtf_sampler_cfg cfg = {
        temperature, top_p, repeat_penalty, 0.0f, 0.0f, 40, 0.05f, NULL
    };
    return run_generate(h, prompt ? prompt : "", max_tokens > 0 ? max_tokens : 128,
                        &cfg, NULL, out, outlen, NULL, NULL, err, errlen);
}

/** Versi lengkap: sampler chain + grammar + stop sequence + streaming. */
int32_t vtf_llm_generate_ex(void *handle, const char *prompt, int32_t max_tokens,
                            float temperature, float top_p, float repeat_penalty,
                            float frequency_penalty, float presence_penalty,
                            int32_t top_k, float min_p, const char *grammar,
                            const char *stops,
                            char *out, int32_t outlen,
                            vtf_token_cb cb, void *user,
                            char *err, int32_t errlen) {
    vtf_llm *h = (vtf_llm *)handle;
    if (!h || !h->ctx) {
        set_err(err, errlen, "sesi tidak aktif");
        return -1;
    }
    if (out && outlen > 0) out[0] = '\0';
    vtf_sampler_cfg cfg = {
        temperature, top_p, repeat_penalty, frequency_penalty, presence_penalty,
        top_k, min_p, grammar
    };
    return run_generate(h, prompt ? prompt : "", max_tokens > 0 ? max_tokens : 128,
                        &cfg, stops, out, outlen, cb, user, err, errlen);
}

int32_t vtf_llm_generate_stream(void *handle, const char *prompt, int32_t max_tokens,
                                float temperature, float top_p, float repeat_penalty,
                                vtf_token_cb cb, void *user, char *err, int32_t errlen) {
    return vtf_llm_generate_ex(handle, prompt, max_tokens, temperature, top_p,
                               repeat_penalty, 0.0f, 0.0f, 40, 0.05f,
                               NULL, NULL, NULL, 0, cb, user, err, errlen);
}
