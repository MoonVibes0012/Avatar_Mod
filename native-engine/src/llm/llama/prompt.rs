//! ============================================================================
//! PROMPT — deteksi template chat & validasi konfigurasi konteks
//! ============================================================================
//! Berkas ini **murni**: tidak menyentuh pointer llama.cpp, jadi bisa diuji di
//! mesin tanpa toolchain C++ (`cargo test --lib`). `context.rs` memakainya
//! lewat pembungkus tipis.
//!
//! Kenapa deteksi template perlu ada di sisi Rust padahal shim C sudah
//! menerapkan template dari GGUF: dua hal bergantung pada *jenis* template dan
//! tidak boleh ditebak —
//!
//! 1. **Stop sequence.** Model Qwen yang dianggap ChatML kehilangan
//!    `<|im_end|>`, lalu melanjutkan percakapan sendiri dan "memerankan"
//!    pengguna.
//! 2. **Slot sistem.** Gemma dan Mistral tidak selalu punya tempat untuk
//!    system prompt; menaruhnya di sana membuat instruksi "jawab Bahasa
//!    Indonesia" hilang tanpa error.

/// Keluarga template yang dikenali dari metadata `tokenizer.chat_template`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TemplateKind {
    ChatMl,
    Qwen,
    Llama2,
    Llama3,
    Gemma,
    Mistral,
    Phi,
    Plain,
}

impl TemplateKind {
    pub fn as_str(self) -> &'static str {
        match self {
            TemplateKind::ChatMl => "chatml",
            TemplateKind::Qwen => "qwen",
            TemplateKind::Llama2 => "llama2",
            TemplateKind::Llama3 => "llama3",
            TemplateKind::Gemma => "gemma",
            TemplateKind::Mistral => "mistral",
            TemplateKind::Phi => "phi",
            TemplateKind::Plain => "plain",
        }
    }

    /// Penanda akhir giliran untuk stop sequence.
    pub fn stop_markers(self) -> &'static [&'static str] {
        match self {
            TemplateKind::ChatMl | TemplateKind::Qwen => {
                &["<|im_end|>", "<|im_start|>", "<|endoftext|>"]
            }
            TemplateKind::Llama2 => &["</s>", "[/INST]"],
            TemplateKind::Llama3 => &["<|eot_id|>", "<|end_of_text|>"],
            TemplateKind::Gemma => &["<end_of_turn>", "<start_of_turn>"],
            TemplateKind::Mistral => &["</s>", "[/INST]"],
            TemplateKind::Phi => &["<|end|>", "<|user|>"],
            TemplateKind::Plain => &[],
        }
    }

    /// Apakah template menyediakan tempat untuk instruksi sistem.
    pub fn has_system_slot(self) -> bool {
        !matches!(self, TemplateKind::Gemma | TemplateKind::Mistral | TemplateKind::Plain)
    }

    /// Template ini menulis blok pikir sendiri (Qwen3/DeepSeek-distill)?
    /// Kalau ya, Forced Thinking tidak perlu menambahkan pembuka manual.
    pub fn thinks_by_default(self) -> bool {
        matches!(self, TemplateKind::Qwen)
    }
}

/// Deteksi dari isi template; urutan pemeriksaan dari yang paling khas.
pub fn detect_template(template: Option<&str>, model_name: &str) -> TemplateKind {
    let name = model_name.to_ascii_lowercase();
    if let Some(t) = template {
        if t.contains("<|im_start|>") {
            if name.contains("qwen") {
                return TemplateKind::Qwen;
            }
            return TemplateKind::ChatMl;
        }
        if t.contains("<|start_header_id|>") || t.contains("<|eot_id|>") {
            return TemplateKind::Llama3;
        }
        if t.contains("<start_of_turn>") || t.contains("<end_of_turn>") {
            return TemplateKind::Gemma;
        }
        if t.contains("<<SYS>>") || t.contains("[INST]") {
            if name.contains("mistral") || name.contains("mixtral") {
                return TemplateKind::Mistral;
            }
            return TemplateKind::Llama2;
        }
        if t.contains("<|user|>") || t.contains("<|assistant|>") {
            return TemplateKind::Phi;
        }
    }
    // Tanpa metadata: tebak dari nama. Ini hanya memengaruhi stop & peringatan;
    // prompt tetap dirender shim.
    if name.contains("qwen") {
        return TemplateKind::Qwen;
    }
    if name.contains("llama-3") || name.contains("llama3") {
        return TemplateKind::Llama3;
    }
    if name.contains("gemma") {
        return TemplateKind::Gemma;
    }
    if name.contains("mistral") || name.contains("mixtral") {
        return TemplateKind::Mistral;
    }
    if name.contains("phi-") {
        return TemplateKind::Phi;
    }
    TemplateKind::Plain
}

/// Validasi parameter konteks tanpa bergantung pada tipe FFI.
///
/// Dipisah ke parameter primitif supaya bisa dipanggil dari mana saja
/// (`context.rs`, `jni_bridge`, test JS lewat JSON) dan diuji tanpa feature
/// `llm`.
pub fn validate_params(
    flash_attn: bool,
    kv_v_is_f16: bool,
    n_ctx: u32,
    n_batch: u32,
    n_ubatch: u32,
) -> Result<(), String> {
    if !flash_attn && !kv_v_is_f16 {
        return Err(
            "KV V terkuantisasi membutuhkan flash attention; matikan kuantisasi V atau aktifkan FA"
                .to_string(),
        );
    }
    if n_batch == 0 {
        return Err("n_batch tidak boleh 0".to_string());
    }
    if n_ubatch > n_batch {
        return Err(format!("n_ubatch ({n_ubatch}) tidak boleh melebihi n_batch ({n_batch})"));
    }
    if n_ctx < 256 {
        return Err(format!("n_ctx {n_ctx} terlalu kecil (minimum 256)"));
    }
    if n_ctx > 131_072 {
        return Err(format!("n_ctx {n_ctx} melebihi batas aman 131072"));
    }
    Ok(())
}

/// Saran konteks untuk model kecil: jangan minta 8k kalau bobotnya 1 GB.
///
/// Setiap 1024 token konteks menambah KV cache yang harus dibayar RAM
/// (FP16 ≈ 32 MB/1k untuk model 24 layer, 8 KV head, head_dim 128). Karena itu
/// konteks diturunkan sebelum menyentuh thread atau GPU layer.
pub fn suggest_ctx(n_ctx_train: u32, free_ram_mb: u32, kv_quant: &str) -> u32 {
    let train = if n_ctx_train == 0 { 2048 } else { n_ctx_train };
    let per_1k_mb: u32 = match kv_quant.to_ascii_lowercase().as_str() {
        "q8" | "q8_0" => 17,
        "q4" | "q4_0" => 9,
        _ => 32,
    };
    // Sisakan 60% RAM bebas untuk bobot & runtime, jangan dihabiskan KV.
    let kv_budget_mb = free_ram_mb.saturating_mul(40) / 100;
    let by_ram = kv_budget_mb / per_1k_mb.max(1) * 1024;
    train.min(by_ram.max(512)).min(8192)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn template_detection_prefers_specific_markers() {
        assert_eq!(
            detect_template(Some("<|im_start|>system\n{{ .System }}<|im_end|>"), "qwen2.5-1.5b"),
            TemplateKind::Qwen
        );
        assert_eq!(
            detect_template(Some("<|im_start|>system\n{{ .System }}<|im_end|>"), "smollm2"),
            TemplateKind::ChatMl
        );
        assert_eq!(
            detect_template(Some("<|start_header_id|>user<|end_header_id|>"), "x"),
            TemplateKind::Llama3
        );
        assert_eq!(
            detect_template(Some("<start_of_turn>user\n{{ .Prompt }}<end_of_turn>"), "x"),
            TemplateKind::Gemma
        );
        assert_eq!(
            detect_template(
                Some("[INST] <<SYS>>\n{{ .System }}\n<</SYS>>\n{{ .Prompt }} [/INST]"),
                "mistral-7b"
            ),
            TemplateKind::Mistral
        );
        assert_eq!(detect_template(None, "gemma-2-2b-it"), TemplateKind::Gemma);
        assert_eq!(detect_template(None, "model-aneh"), TemplateKind::Plain);
    }

    #[test]
    fn stops_and_system_slot_follow_template() {
        assert!(TemplateKind::Qwen.stop_markers().contains(&"<|im_end|>"));
        assert!(TemplateKind::Llama3.stop_markers().contains(&"<|eot_id|>"));
        assert!(!TemplateKind::Gemma.has_system_slot(), "Gemma tidak punya slot sistem");
        assert!(TemplateKind::ChatMl.has_system_slot());
        assert!(TemplateKind::Plain.stop_markers().is_empty());
        assert!(TemplateKind::Qwen.thinks_by_default());
        assert!(!TemplateKind::ChatMl.thinks_by_default());
    }

    #[test]
    fn kv_validation_rejects_quantized_v_without_flash_attn() {
        assert!(validate_params(false, false, 4096, 512, 128).is_err());
        assert!(validate_params(false, true, 4096, 512, 128).is_ok());
        assert!(validate_params(true, false, 4096, 128, 256).is_err(), "ubatch > batch");
        assert!(validate_params(true, false, 128, 512, 128).is_err());
        assert!(validate_params(true, false, 4096, 0, 0).is_err());
        assert!(validate_params(true, false, 262_144, 512, 128).is_err());
    }

    #[test]
    fn ctx_suggestion_is_bounded_by_ram_and_training_window() {
        let big = suggest_ctx(32768, 300, "q8_0");
        assert!(big <= 8192, "jangan minta 32k di HP: {big}");
        let small = suggest_ctx(2048, 64, "f16");
        assert!((512..=2048).contains(&small), "{small}");
        assert_eq!(suggest_ctx(0, 0, "q4_0"), 512, "minimum tetap 512");
        assert!(suggest_ctx(4096, 8000, "q4_0") >= suggest_ctx(4096, 800, "q4_0"));
    }
}
