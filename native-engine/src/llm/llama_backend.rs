//! ============================================================================
//! LLAMA BACKEND — adaptor API lama di atas `llm/llama`
//! ============================================================================
//! Sebelum 2.2, berkas ini memegang sendiri daftar sesi, deklarasi FFI, dan
//! penanganan error. Sekarang semua itu ada di `llm/llama.rs` (+
//! `llama/context.rs`, `llama/session.rs`), dan berkas ini hanya menerjemahkan
//! `core::GenerationConfig` menjadi `RuntimeConfig`/`GenOptions`.
//!
//! Alasannya bukan kerapian kosmetik: dua tempat yang sama-sama memegang
//! handle membuat `cancel`, `switch model`, dan statistik tidak punya satu
//! sumber kebenaran. API publik berkas ini **tidak berubah** supaya `core.rs`
//! dan seluruh 135 uji lama tetap jalan.
//!
//! Aktifkan dengan:  cargo build --features llm
//! dan sediakan llama.cpp:
//!   VTF_LLAMA_CPP_DIR=/path/ke/llama.cpp
//!   VTF_LLAMA_BUILD_DIR=/path/ke/build   (berisi libllama.a)

use super::core::{GenerationConfig, GenerationResult, LlmError};
use super::llama::{Engine, GenOptions, RuntimeConfig, SamplerConfig, Segment, Session};
use std::time::Instant;

pub fn name() -> &'static str {
    "llama.cpp"
}

pub fn version() -> String {
    super::llama::context::version()
}

/// Terjemahkan preferensi UI menjadi konfigurasi runtime + opsi generasi.
pub fn plan(cfg: &GenerationConfig) -> (RuntimeConfig, GenOptions) {
    let runtime = RuntimeConfig::from_generation(cfg);
    let mut opts = GenOptions {
        max_tokens: cfg.max_tokens,
        sampler: SamplerConfig {
            temperature: cfg.temperature,
            top_k: cfg.top_k,
            top_p: cfg.top_p,
            min_p: cfg.min_p,
            repeat_penalty: cfg.repeat_penalty,
            frequency_penalty: cfg.frequency_penalty,
            presence_penalty: cfg.presence_penalty,
            seed: 0,
        },
        grammar: cfg.grammar.clone(),
        stops: cfg.stops.clone(),
        // KV reuse otomatis: percakapan chat hampir selalu mengulang prefix,
        // dan menghemat evaluasi 200–800 token per giliran di HP.
        reuse_kv: true,
        max_output_bytes: cfg.max_output_bytes,
        effort: cfg.effort,
    };
    let _ = opts.validate();
    (runtime, opts)
}

pub fn load(path: &str, cfg: &GenerationConfig) -> Result<u64, LlmError> {
    let (runtime, opts) = plan(cfg);
    Engine::load(path, runtime, opts)
}

pub fn unload(handle: u64) {
    Engine::unload(handle);
}

/// Batalkan generasi yang sedang berjalan (dipanggil dari tombol "Stop").
pub fn cancel(handle: u64) -> bool {
    Engine::cancel(handle)
}

pub fn generate(handle: u64, prompt: &str, cfg: &GenerationConfig) -> Result<GenerationResult, LlmError> {
    let started = Instant::now();
    let session = Engine::session(handle).ok_or(LlmError::NotLoaded)?;
    let (_, opts) = plan(cfg);
    let mut guard = session.lock().unwrap_or_else(|e| e.into_inner());
    if guard.opts.max_tokens != opts.max_tokens
        || guard.opts.sampler != opts.sampler
        || guard.opts.grammar != opts.grammar
        || guard.opts.stops != opts.stops
    {
        guard.set_opts(opts);
    }
    let out = guard.generate(prompt)?;
    Ok(GenerationResult {
        text: out.text,
        tokens: out.metrics.gen_tokens,
        ms: started.elapsed().as_millis() as u64,
        backend: name(),
    })
}

/// Streaming: setiap potongan token dikirim ke `sink` begitu dihasilkan.
///
/// Blok `<think>` **tidak** ikut ke `sink` teks jawaban? Justru sebaliknya:
/// sink menerima jawaban, sedangkan blok pikir dikumpulkan di
/// `GenerationResult::text` hanya bila model tidak menutup tag. UI memakai
/// varian `generate_stream_tagged` kalau perlu membedakan keduanya.
pub fn generate_stream<F: FnMut(&str)>(
    handle: u64,
    prompt: &str,
    cfg: &GenerationConfig,
    mut sink: F,
) -> Result<GenerationResult, LlmError> {
    let started = Instant::now();
    let session = Engine::session(handle).ok_or(LlmError::NotLoaded)?;
    let (_, opts) = plan(cfg);
    let mut guard = session.lock().unwrap_or_else(|e| e.into_inner());
    guard.set_opts(opts);
    let out = guard.generate_stream(prompt, |seg: Segment| {
        if !seg.is_thought() {
            sink(seg.text());
        }
    })?;
    Ok(GenerationResult {
        text: out.text,
        tokens: out.metrics.gen_tokens,
        ms: started.elapsed().as_millis() as u64,
        backend: name(),
    })
}

/// Varian bertag: pemanggil menerima `(is_thought, teks)` sehingga panel
/// "Proses Berpikir" bisa diisi tanpa mem-parse ulang string.
pub fn generate_stream_tagged<F: FnMut(bool, &str)>(
    handle: u64,
    prompt: &str,
    cfg: &GenerationConfig,
    mut sink: F,
) -> Result<GenerationResult, LlmError> {
    let started = Instant::now();
    let session = Engine::session(handle).ok_or(LlmError::NotLoaded)?;
    let (_, opts) = plan(cfg);
    let mut guard = session.lock().unwrap_or_else(|e| e.into_inner());
    guard.set_opts(opts);
    let out = guard.generate_stream(prompt, |seg: Segment| sink(seg.is_thought(), seg.text()))?;
    Ok(GenerationResult {
        text: out.text,
        tokens: out.metrics.gen_tokens,
        ms: started.elapsed().as_millis() as u64,
        backend: name(),
    })
}

/// Bungkus system+user memakai chat template bawaan model (Qwen/Llama/Gemma).
/// Ini yang membuat model instruct menjawab sebagai asisten, bukan melanjutkan
/// teks mentah.
pub fn apply_chat_template(handle: u64, system: &str, user: &str) -> Result<String, LlmError> {
    let session = Engine::session(handle).ok_or(LlmError::NotLoaded)?;
    let guard = session.lock().unwrap_or_else(|e| e.into_inner());
    let ctx: &Session = &guard;
    ctx.render_checked(system, user)
}

/// Info sesi aktif + status engine.
pub fn info_json() -> String {
    let active = Engine::active_id();
    let session = active
        .and_then(Engine::session)
        .and_then(|s| s.lock().ok().map(|g| g.info_json()))
        .unwrap_or_else(|| "null".to_string());
    format!(
        "{{\"backend\":\"llama.cpp\",\"compiled\":true,\"loaded_sessions\":{},\"active\":{},\"streaming\":true,\"version\":\"{}\",\"session\":{},\"engine\":{}}}",
        Engine::loaded_count(),
        active.unwrap_or(0),
        version().replace('"', ""),
        session,
        Engine::status_json()
    )
}

/// Muat model lain sambil membuang yang lama (dipakai UI saat ganti model).
pub fn switch(handle: Option<u64>, path: &str, cfg: &GenerationConfig) -> Result<u64, LlmError> {
    let (runtime, opts) = plan(cfg);
    Engine::switch_model(handle, path, runtime, opts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::core::KvType;

    #[test]
    fn plan_maps_all_sampler_fields() {
        let cfg = GenerationConfig {
            temperature: 0.3,
            top_k: 12,
            top_p: 0.8,
            min_p: 0.02,
            repeat_penalty: 1.2,
            frequency_penalty: 0.5,
            presence_penalty: 0.25,
            max_tokens: 64,
            stops: vec!["</s>".into()],
            ..Default::default()
        };
        let (rt, mut opts) = plan(&cfg);
        assert_eq!(rt.n_ctx, 2048);
        assert_eq!(opts.max_tokens, 64);
        assert!((opts.sampler.temperature - 0.3).abs() < 1e-6);
        assert_eq!(opts.sampler.top_k, 12);
        // Stop dari pemanggil selalu dipertahankan, tetapi `GenOptions::validate`
        // menambahkan stop pengaman (</think>, penanda giliran) — perilaku yang
        // diinginkan: tanpa itu model kecil memerankan pengguna sendiri.
        assert!(opts.stops.contains(&"</s>".to_string()), "stop pemanggil harus ada");
        assert!(opts.stops.len() > 1, "stop pengaman harus ditambahkan");
        let before = opts.stops.clone();
        let _ = opts.validate();
        assert_eq!(opts.stops, before, "validate harus idempoten (BH-98)");
        assert!(opts.reuse_kv);
    }

    #[test]
    fn plan_drops_kv_v_without_flash_attn() {
        let cfg = GenerationConfig { flash_attn: false, kv_v: KvType::Q4_0, ..Default::default() };
        let (rt, _) = plan(&cfg);
        assert_eq!(rt.kv_v, KvType::F16);
    }

    #[test]
    fn info_json_without_model_is_still_valid() {
        let j = info_json();
        assert!(j.contains("\"compiled\":true"), "{}", j);
        assert!(j.contains("\"engine\":"), "{}", j);
    }
}
