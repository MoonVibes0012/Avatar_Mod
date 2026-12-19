//! ============================================================================
//! CORE — sesi LLM, prompt builder, sanitasi keluaran
//! ============================================================================
//! Logika murni yang bisa diuji tanpa GPU/model. Backend (llama.cpp / stub)
//! hanya bertugas memuat bobot dan menghasilkan token.

use std::fmt;

#[derive(Debug, Clone)]
pub enum LlmError {
    NotLoaded,
    ModelTooBig(String),
    Io(String),
    Backend(String),
    Cancelled,
}

impl fmt::Display for LlmError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LlmError::NotLoaded => write!(f, "model belum dimuat"),
            LlmError::ModelTooBig(s) => write!(f, "model terlalu besar: {}", s),
            LlmError::Io(s) => write!(f, "io: {}", s),
            LlmError::Backend(s) => write!(f, "backend: {}", s),
            LlmError::Cancelled => write!(f, "dibatalkan"),
        }
    }
}

impl std::error::Error for LlmError {}

/// Tipe penyimpanan KV cache. Kode angka dipakai lintas FFI
/// (0 = F16, 1 = Q8_0, 2 = Q4_0) dan harus sama dengan vtf_llm_shim.c.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KvType {
    F16,
    Q8_0,
    Q4_0,
}

impl KvType {
    pub fn code(self) -> i32 {
        match self {
            KvType::F16 => 0,
            KvType::Q8_0 => 1,
            KvType::Q4_0 => 2,
        }
    }

    /// Terima nama dari UI ("f16", "q8_0", "q4_0") atau angka.
    pub fn parse(s: &str) -> KvType {
        match s.trim().to_lowercase().as_str() {
            "q8" | "q8_0" | "1" => KvType::Q8_0,
            "q4" | "q4_0" | "2" => KvType::Q4_0,
            _ => KvType::F16,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            KvType::F16 => "f16",
            KvType::Q8_0 => "q8_0",
            KvType::Q4_0 => "q4_0",
        }
    }
}

#[derive(Debug, Clone)]
pub struct GenerationConfig {
    pub n_ctx: u32,
    pub n_gpu_layers: u32,
    pub n_threads: u32,
    pub max_tokens: u32,
    pub temperature: f32,
    pub top_p: f32,
    pub repeat_penalty: f32,
    /// Flash attention: memangkas KV cache & bandwidth 30–50% pada konteks
    /// panjang. Wajib aktif bila V-cache terkuantisasi dipakai.
    pub flash_attn: bool,
    pub kv_k: KvType,
    pub kv_v: KvType,
    pub top_k: u32,
    pub min_p: f32,
    pub frequency_penalty: f32,
    pub presence_penalty: f32,
    /// GBNF grammar (forced tool calling). `None` = tanpa batasan.
    pub grammar: Option<String>,
    /// Stop sequence berbasis teks; dicocokkan di sisi C saat streaming.
    pub stops: Vec<String>,
    /// Batas aman keluaran (byte) agar UI tidak kebanjiran teks.
    pub max_output_bytes: usize,
    /// Tingkat upaya (Rendah…Ultra). Menentukan anggaran pikir, retry, dan
    /// kekuatan guardrails; nilainya dipetakan di `llama::sampling::Effort`.
    pub effort: super::llama::sampling::Effort,
}

impl Default for GenerationConfig {
    fn default() -> Self {
        Self {
            n_ctx: 2048,
            n_gpu_layers: 0,
            n_threads: 4,
            max_tokens: 256,
            temperature: 0.7,
            top_p: 0.9,
            repeat_penalty: 1.1,
            flash_attn: true,
            kv_k: KvType::Q8_0,
            kv_v: KvType::Q8_0,
            top_k: 40,
            min_p: 0.05,
            frequency_penalty: 0.0,
            presence_penalty: 0.0,
            grammar: None,
            stops: Vec::new(),
            max_output_bytes: 32 * 1024,
            effort: super::llama::sampling::Effort::Medium,
        }
    }
}

impl GenerationConfig {
    pub fn validate(&mut self) -> Result<(), LlmError> {
        self.n_ctx = self.n_ctx.clamp(256, 8192);
        self.n_threads = self.n_threads.clamp(1, 12);
        self.max_tokens = self.max_tokens.clamp(1, 2048);
        self.temperature = self.temperature.clamp(0.0, 2.0);
        self.top_p = self.top_p.clamp(0.05, 1.0);
        self.repeat_penalty = self.repeat_penalty.clamp(0.5, 2.0);
        self.top_k = self.top_k.clamp(1, 200);
        self.min_p = self.min_p.clamp(0.0, 1.0);
        self.frequency_penalty = self.frequency_penalty.clamp(0.0, 2.0);
        self.presence_penalty = self.presence_penalty.clamp(0.0, 2.0);
        // KV cache Q4/Q8 pada V hanya valid dengan flash attention.
        if !self.flash_attn {
            self.kv_v = KvType::F16;
        }
        // Grammar raksasa (> 64 KB) hampir pasti salah tulis; abaikan.
        if let Some(g) = &self.grammar {
            if g.len() > 64 * 1024 {
                self.grammar = None;
            }
        }
        if self.stops.len() > 16 {
            self.stops.truncate(16);
        }
        if self.max_output_bytes == 0 {
            self.max_output_bytes = 8 * 1024;
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct GenerationResult {
    pub text: String,
    pub tokens: u32,
    pub ms: u64,
    pub backend: &'static str,
}

/// Template chat ringkas. Tidak ada tokenizer di sini: panjang prompt diukur
/// dengan perkiraan 3.6 karakter/token (cukup akurat untuk bahasa Indonesia
/// dan Inggris, dan selalu konservatif).
pub struct PromptBuilder {
    pub system: String,
    pub history: Vec<(String, String)>,
}

impl PromptBuilder {
    pub fn new(system: &str) -> Self {
        Self {
            system: system.to_string(),
            history: Vec::new(),
        }
    }

    pub fn push(&mut self, role: &str, text: &str) {
        self.history.push((role.to_string(), text.to_string()));
        if self.history.len() > 12 {
            self.history.remove(0);
        }
    }

    /// Rakit prompt dan potong bagian terlama agar muat dalam n_ctx.
    pub fn build(&self, user: &str, n_ctx: u32, reserve_tokens: u32) -> String {
        let budget_tokens = n_ctx.saturating_sub(reserve_tokens) as usize;
        let budget_chars = budget_tokens.saturating_mul(36) / 10;

        let mut tail = String::new();
        tail.push_str("\n\n### User:\n");
        tail.push_str(user);
        tail.push_str("\n\n### Assistant:\n");

        let mut body = String::new();
        if !self.system.is_empty() {
            body.push_str("### System:\n");
            body.push_str(&self.system);
            body.push('\n');
        }
        for (role, text) in self.history.iter().rev() {
            let block = format!("\n### {}:\n{}\n", capitalize(role), text);
            if body.len() + block.len() + tail.len() > budget_chars {
                break;
            }
            body.insert_str(0, &block);
        }

        let mut prompt = body;
        prompt.push_str(&tail);
        if prompt.len() > budget_chars {
            // potong dari depan, sisakan ekor (instruksi terbaru paling penting)
            let cut = prompt.len() - budget_chars;
            prompt = prompt.chars().skip(cut).collect();
        }
        prompt
    }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// Buang token kontrol / artefak yang tidak boleh tampil di UI, lalu batasi
/// ukuran keluaran (byte) dan rapikan batas UTF-8.
pub fn sanitize_output(input: &str, max_bytes: usize) -> String {
    const SPECIALS: [&str; 7] = [
        "<|im_end|>",
        "<|im_start|>",
        "<|endoftext|>",
        "</s>",
        "<s>",
        "[INST]",
        "[/INST]",
    ];
    let mut cleaned = input.to_string();
    for sp in SPECIALS.iter() {
        if cleaned.contains(sp) {
            cleaned = cleaned.replace(sp, "");
        }
    }
    let trimmed = cleaned.trim();
    let mut end = trimmed.len().min(max_bytes);
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    trimmed[..end].trim_end().to_string()
}

// ---------------------------------------------------------------- session

pub struct LlmSession {
    pub path: String,
    pub config: GenerationConfig,
    handle: Option<u64>,
    builder: PromptBuilder,
    pub total_tokens: u64,
}

impl LlmSession {
    pub fn new(path: &str, mut config: GenerationConfig) -> Self {
        let _ = config.validate();
        Self {
            path: path.to_string(),
            config,
            handle: None,
            builder: PromptBuilder::new(
                "Kamu adalah asisten di dalam VTuber Forge, editor avatar Android offline. \
                 Jawab singkat, dalam bahasa Indonesia, dan jangan mengarang fitur yang tidak ada.",
            ),
            total_tokens: 0,
        }
    }

    pub fn is_loaded(&self) -> bool {
        self.handle.is_some()
    }

    /// Handle backend (dipakai JNI untuk `cancel` tanpa membuka internals).
    pub fn handle(&self) -> Option<u64> {
        self.handle
    }

    pub fn system_prompt(&mut self, text: &str) {
        self.builder.system = text.to_string();
    }

    pub fn load(&mut self) -> Result<(), LlmError> {
        if self.handle.is_some() {
            return Ok(());
        }
        let handle = backend::load(&self.path, &self.config)?;
        self.handle = Some(handle);
        Ok(())
    }

    pub fn unload(&mut self) {
        if let Some(h) = self.handle.take() {
            backend::unload(h);
        }
    }

    /// Prompt siap-inferensi: chat template bawaan model bila tersedia,
    /// jika gagal pakai PromptBuilder generik (model base/GGUF tanpa template).
    fn build_prompt(&self, handle: u64, user: &str) -> String {
        match backend::apply_chat_template(handle, &self.builder.system, user) {
            Ok(p) if !p.trim().is_empty() => p,
            _ => self
                .builder
                .build(user, self.config.n_ctx, self.config.max_tokens),
        }
    }

    /// Generasi dengan callback per potongan token (UI mengetik real-time).
    pub fn generate_stream<F: FnMut(&str)>(
        &mut self,
        user: &str,
        mut sink: F,
    ) -> Result<GenerationResult, LlmError> {
        let handle = self.handle.ok_or(LlmError::NotLoaded)?;
        let prompt = self.build_prompt(handle, user);
        self.builder.push("user", user);
        let mut acc = String::new();
        let mut res = backend::generate_stream(handle, &prompt, &self.config, |piece| {
            acc.push_str(piece);
            sink(piece);
        })?;
        res.text = sanitize_output(&acc, self.config.max_output_bytes);
        self.builder.push("assistant", &res.text);
        self.total_tokens += res.tokens as u64;
        Ok(res)
    }

    pub fn generate(&mut self, user: &str) -> Result<GenerationResult, LlmError> {
        let handle = self.handle.ok_or(LlmError::NotLoaded)?;
        let prompt = self.build_prompt(handle, user);
        self.builder.push("user", user);
        let mut res = backend::generate(handle, &prompt, &self.config)?;
        res.text = sanitize_output(&res.text, self.config.max_output_bytes);
        self.builder.push("assistant", &res.text);
        self.total_tokens += res.tokens as u64;
        Ok(res)
    }

    /// Ringkasan JSON untuk UI (tanpa bobot model).
    pub fn info_json(&self) -> String {
        format!(
            "{{\"path\":\"{}\",\"loaded\":{},\"n_ctx\":{},\"n_gpu_layers\":{},\"n_threads\":{},\"total_tokens\":{},\"backend\":\"{}\",\"flash_attn\":{},\"type_k\":\"{}\",\"type_v\":\"{}\",\"grammar\":{}}}",
            escape_json(&self.path),
            self.is_loaded(),
            self.config.n_ctx,
            self.config.n_gpu_layers,
            self.config.n_threads,
            self.total_tokens,
            backend::name(),
            self.config.flash_attn,
            self.config.kv_k.as_str(),
            self.config.kv_v.as_str(),
            self.config.grammar.is_some()
        )
    }
}

impl Drop for LlmSession {
    fn drop(&mut self) {
        self.unload();
    }
}

pub fn escape_json(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
        .replace('\t', "\\t")
}

#[cfg(feature = "llm")]
use crate::llm::llama_backend as backend;

#[cfg(not(feature = "llm"))]
use crate::llm::stub_backend as backend;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_is_clamped() {
        let mut c = GenerationConfig {
            n_ctx: 999999,
            n_threads: 0,
            max_tokens: 0,
            temperature: 9.0,
            top_p: 0.0,
            repeat_penalty: 0.0,
            ..Default::default()
        };
        c.validate().unwrap();
        assert_eq!(c.n_ctx, 8192);
        assert_eq!(c.n_threads, 1);
        assert_eq!(c.max_tokens, 1);
        assert_eq!(c.temperature, 2.0);
        assert_eq!(c.top_p, 0.05);
    }

    #[test]
    fn prompt_is_truncated_to_context() {
        let mut b = PromptBuilder::new("sys");
        for i in 0..20 {
            b.push("user", &format!("pesan panjang nomor {} {}", i, "x".repeat(200)));
            b.push("assistant", &"jawaban ".repeat(40));
        }
        let p = b.build("pertanyaan terakhir", 512, 128);
        assert!(p.len() < 512 * 4, "prompt melebihi budget: {}", p.len());
        assert!(p.contains("pertanyaan terakhir"), "instruksi terbaru harus dipertahankan");
    }

    #[test]
    fn sanitize_strips_special_tokens_and_caps_bytes() {
        let s = sanitize_output("halo<|im_end|>dunia</s>", 1024);
        assert_eq!(s, "halodunia");
        let long = "a".repeat(5000);
        assert!(sanitize_output(&long, 100).len() <= 100);
    }

    #[test]
    fn sanitize_handles_utf8_boundary() {
        let s = sanitize_output(&"é".repeat(400), 51);
        assert!(s.len() <= 51);
        assert!(s.chars().all(|c| c == 'é'));
    }

    #[test]
    fn generate_before_load_errors() {
        let mut sess = LlmSession::new("/tmp/none.gguf", GenerationConfig::default());
        assert!(matches!(sess.generate("hai"), Err(LlmError::NotLoaded)));
    }

    #[test]
    #[cfg(not(feature = "llm"))]
    fn stub_session_generates_without_model() {
        let mut sess = LlmSession::new("/tmp/tidak-ada.gguf", GenerationConfig::default());
        sess.load().unwrap();
        let out = sess.generate("buat avatar").unwrap();
        assert!(!out.text.is_empty());
        assert!(out.text.contains("stub") || out.tokens > 0);
        assert!(sess.info_json().contains("\"loaded\":true"));
        sess.unload();
        assert!(!sess.is_loaded());
    }

    #[test]
    #[cfg(not(feature = "llm"))]
    fn generation_is_bounded_by_max_tokens() {
        let cfg = GenerationConfig { max_tokens: 8, ..Default::default() };
        let mut sess = LlmSession::new("/tmp/none.gguf", cfg);
        sess.load().unwrap();
        let out = sess.generate("apa kabar").unwrap();
        assert!(out.tokens <= 8);
    }
}
