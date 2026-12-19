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


// ===========================================================================
// PROMPT COMPOSER
// ===========================================================================
// Versi lama memilih satu template statis per fitur: mode distill dapat teks
// distill, mode reasoning dapat teks reasoning. Kombinasi ("distill + toolcall
// + strict, effort high, bahasa ID") tidak punya rumah, jadi pemanggil
// menempel-nempel string sendiri di JS — hasilnya instruksi yang saling
// bertabrakan (mis. "jelaskan langkahmu" bersama "keluarkan JSON saja").
//
// Composer di bawah menyusun system prompt dari BLOK yang punya prioritas dan
// aturan konflik. Semua keputusan ada di satu tempat, bisa diuji tanpa model.

use crate::llm::llama::sampling::Effort;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    Id,
    En,
}

impl Lang {
    pub fn parse(s: &str) -> Lang {
        match s.trim().to_ascii_lowercase().as_str() {
            "en" | "english" | "eng" => Lang::En,
            _ => Lang::Id,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Lang::Id => "id",
            Lang::En => "en",
        }
    }
}

/// Fitur yang aktif untuk satu permintaan. `Default` = semua mati.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FeatureSet {
    /// Tiru pola penalaran DeepSeek-distill.
    pub distill: bool,
    /// R1-style: pecah → verifikasi → jawab.
    pub reasoning: bool,
    /// Paksa keluaran berupa tool call JSON.
    pub toolcall: bool,
    /// Minta blok `<think>` sebelum jawaban.
    pub thinking: bool,
    /// Prompt menerima deskripsi gambar.
    pub vision: bool,
    /// Guardrails ketat: tanpa prosa di luar JSON.
    pub strict: bool,
}

impl FeatureSet {
    pub fn any(&self) -> bool {
        self.distill || self.reasoning || self.toolcall || self.thinking || self.vision || self.strict
    }
    /// Jumlah fitur aktif — dipakai composer untuk memilih panjang instruksi.
    pub fn count(&self) -> usize {
        [self.distill, self.reasoning, self.toolcall, self.thinking, self.vision, self.strict]
            .iter()
            .filter(|x| **x)
            .count()
    }
    pub fn from_names(names: &[&str]) -> FeatureSet {
        let mut f = FeatureSet::default();
        for n in names {
            match n.trim().to_ascii_lowercase().as_str() {
                "distill" | "force_distill" => f.distill = true,
                "reasoning" | "force_reasoning" | "r1" => f.reasoning = true,
                "toolcall" | "tool" | "force_toolcall" => f.toolcall = true,
                "thinking" | "think" | "force_thinking" => f.thinking = true,
                "vision" | "force_vision" => f.vision = true,
                "strict" | "guardrails" | "guardrails_strict" => f.strict = true,
                _ => {}
            }
        }
        f
    }
    pub fn json(&self) -> String {
        format!(
            "{{\"distill\":{},\"reasoning\":{},\"toolcall\":{},\"thinking\":{},\"vision\":{},\"strict\":{}}}",
            self.distill, self.reasoning, self.toolcall, self.thinking, self.vision, self.strict
        )
    }
}

/// Batas system prompt: 40% n_ctx, dengan asumsi konservatif 3,2 karakter/token
/// untuk bahasa Indonesia (lebih padat daripada Inggris).
pub fn max_system_chars(n_ctx: u32) -> usize {
    ((n_ctx as f64 * 0.40) * 3.2) as usize
}

/// Susun system prompt dari fitur aktif.
///
/// Aturan yang dijaga (dan diuji):
///  1. `strict` + `toolcall` → instruksi "tanpa prosa" SELALU menang; blok
///     distill/reasoning yang meminta narasi dibuang, bukan dipertentangkan.
///  2. `thinking` dimatikan bila `strict`+`toolcall`, karena model kecil
///     menaruh `<think>` di dalam JSON dan merusaknya.
///  3. Bahasa hanya muncul sekali, di akhir, supaya tidak terpotong saat
///     dipangkas.
///  4. Panjang menyesuaikan effort dan jumlah fitur: model 1.5B diberi
///     instruksi lebih ringkas daripada 4B, karena instruksi panjang pada
///     model kecil justru menurunkan kepatuhan.
pub fn compose(
    features: FeatureSet,
    effort: Effort,
    lang: Lang,
    n_ctx: u32,
    tools: &[&str],
) -> String {
    let terse = matches!(effort, Effort::Low);
    let mut blocks: Vec<String> = Vec::new();

    // ---- identitas (selalu, sangat pendek)
    blocks.push(match lang {
        Lang::Id => "Kamu asisten editor avatar VTuber yang bekerja offline.".into(),
        Lang::En => "You are an offline VTuber avatar editor assistant.".into(),
    });

    let strict_json = features.strict && features.toolcall;
    let thinking_on = features.thinking && !strict_json;

    // ---- penalaran
    if features.reasoning && !strict_json {
        blocks.push(if lang == Lang::Id {
            "+ Pecah masalah jadi langkah bernomor.\n+ Periksa tiap langkah terhadap permintaan.\n+ Jika ada celah, ulangi langkah itu, lalu beri jawaban akhir.".into()
        } else {
            "+ Break the task into numbered steps.\n+ Check each step against the request.\n+ If a step is wrong, redo it, then give the final answer.".into()
        });
    }
    if features.distill && !strict_json {
        blocks.push(if lang == Lang::Id {
            "+ Tiru pola penalaran ringkas: alasan singkat → hasil → cek ulang satu kali.".into()
        } else {
            "+ Follow a terse reasoning pattern: short reason -> result -> one re-check.".into()
        });
    }

    // ---- thinking
    if thinking_on {
        blocks.push(if lang == Lang::Id {
            "+ Tulis proses berpikir di dalam <think>...</think>, lalu jawaban final di luar blok itu.".into()
        } else {
            "+ Put your reasoning inside <think>...</think>, then the final answer outside it.".into()
        });
    }

    // ---- tool call
    if features.toolcall {
        let list = if tools.is_empty() {
            String::new()
        } else {
            format!(" Alat yang boleh dipakai: {}.", tools.join(", "))
        };
        blocks.push(if strict_json {
            format!(
                "+ Balas HANYA satu objek JSON {{\"name\":...,\"arguments\":{{...}}}}. Tanpa prosa, tanpa pagar kode.{}",
                list
            )
        } else if lang == Lang::Id {
            format!("+ Jika perlu alat, balas dengan JSON {{\"name\":...,\"arguments\":{{...}}}}.{}", list)
        } else {
            format!("+ If a tool is needed, reply with JSON {{\"name\":...,\"arguments\":{{...}}}}.{}", list)
        });
    }

    // ---- vision
    if features.vision {
        blocks.push(if lang == Lang::Id {
            "+ Kamu menerima deskripsi gambar hasil analisis kanvas; jangan mengarang detail yang tidak ada di deskripsi.".into()
        } else {
            "+ You receive a description of an analysed canvas image; do not invent details absent from it.".into()
        });
    }

    // ---- strict tanpa toolcall: tetap tegas soal bentuk
    if features.strict && !features.toolcall {
        blocks.push(if lang == Lang::Id {
            "+ Jawab langsung. Tanpa pembuka, tanpa penutup, tanpa basa-basi.".into()
        } else {
            "+ Answer directly. No preamble, no closing filler.".into()
        });
    }

    // ---- effort menambah satu baris saja
    blocks.push(match (effort, lang) {
        (Effort::Low, Lang::Id) => "+ Jawab sesingkat mungkin.",
        (Effort::Low, Lang::En) => "+ Answer as briefly as possible.",
        (Effort::Ultra, Lang::Id) => "+ Periksa ulang seluruh jawaban sekali sebelum dikirim.",
        (Effort::Ultra, Lang::En) => "+ Re-check the whole answer once before sending.",
        (_, Lang::Id) => "+ Utamakan ketepatan daripada panjang.",
        (_, Lang::En) => "+ Prefer accuracy over length.",
    }.to_string());

    // ---- bahasa, selalu terakhir
    blocks.push(match lang {
        Lang::Id => "Bahasa jawaban: Indonesia.".to_string(),
        Lang::En => "Answer language: English.".to_string(),
    });

    let mut out = blocks.join("\n");
    // Model kecil: buang baris dekoratif kalau instruksinya sudah panjang.
    if terse && features.count() >= 4 && out.len() > 700 {
        out = blocks
            .iter()
            .filter(|b| !b.contains("Tiru pola") && !b.contains("terse reasoning pattern"))
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
    }
    cap_chars(&out, max_system_chars(n_ctx))
}

/// Pangkas pada batas baris agar instruksi tidak terputus di tengah kalimat.
/// Baris bahasa (selalu baris terakhir) dipertahankan.
pub fn cap_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let lines: Vec<&str> = s.lines().collect();
    if lines.is_empty() {
        return String::new();
    }
    let last = lines[lines.len() - 1];
    let mut kept: Vec<&str> = Vec::new();
    let mut used = last.chars().count() + 1;
    for line in &lines[..lines.len() - 1] {
        let n = line.chars().count() + 1;
        if used + n > max_chars {
            break;
        }
        kept.push(line);
        used += n;
    }
    if kept.is_empty() {
        return last.chars().take(max_chars).collect();
    }
    kept.push(last);
    kept.join("\n")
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
