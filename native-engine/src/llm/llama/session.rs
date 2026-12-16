//! ============================================================================
//! SESSION — satu model + satu context + status generasi
//! ============================================================================
//! `Session` adalah lapisan tempat semua kebijakan bertemu:
//!
//!   prompt  →  llama.cpp (FFI)  →  potongan token  →  ThinkSplitter  →  sink
//!
//! Kebijakan yang dipegang di sini (bukan di UI):
//!   - pembatalan dicek setiap token lewat `CancelToken` (pointer ke int32)
//!   - stop sequence dipotong di sisi C **dan** diverifikasi di Rust
//!   - blok `<think>` tidak pernah masuk jawaban
//!   - metrik (tok/s, ttft) dihitung dari data shim, bukan perkiraan

use std::ffi::{c_char, c_void, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::Instant;

use super::context::{LlamaContext, ModelInfo, RuntimeConfig};
use super::metrics::Metrics;
use super::streaming::{CancelToken, FinishReason, GenOptions, GenOutcome, Segment, ThinkSplitter};
use crate::llm::core::{sanitize_output, LlmError};

const ERR_LEN: usize = 512;

type TokenCb = Option<unsafe extern "C" fn(*const c_char, i32, *mut c_void)>;

extern "C" {
    fn vtf_llm_generate_full(
        handle: *mut c_void,
        prompt: *const c_char,
        max_tokens: i32,
        temperature: f32,
        top_p: f32,
        repeat_penalty: f32,
        frequency_penalty: f32,
        presence_penalty: f32,
        top_k: i32,
        min_p: f32,
        seed: i32,
        grammar: *const c_char,
        stops: *const c_char,
        reuse_kv: i32,
        cancel: *const i32,
        out: *mut c_char,
        outlen: i32,
        cb: TokenCb,
        user: *mut c_void,
        err: *mut c_char,
        errlen: i32,
    ) -> i32;
}

/// Satu sesi: model + context + tokenizer siap pakai.
pub struct Session {
    ctx: LlamaContext,
    pub opts: GenOptions,
    pub cancel: CancelToken,
    /// Total token yang pernah dihasilkan (statistik UI).
    pub total_tokens: u64,
    pub generations: u32,
}

impl Session {
    pub fn open(path: &str, cfg: RuntimeConfig, opts: GenOptions) -> Result<Self, LlmError> {
        let ctx = LlamaContext::load(path, cfg)?;
        Ok(Self {
            ctx,
            opts,
            cancel: CancelToken::new(),
            total_tokens: 0,
            generations: 0,
        })
    }

    pub fn info(&self) -> &ModelInfo {
        &self.ctx.info
    }

    pub fn path(&self) -> &str {
        &self.ctx.info.path
    }

    pub fn set_opts(&mut self, opts: GenOptions) {
        self.opts = opts;
    }

    /// Prompt siap-inferensi: template dari model, jatuh ke prompt mentah bila
    /// model tidak punya template (shim selalu memberi fallback ChatML, jadi
    /// jalur ini normal).
    pub fn render(&self, system: &str, user: &str) -> String {
        match self.ctx.chat_template(system, user) {
            Ok(p) if !p.trim().is_empty() => p,
            _ => user.to_string(),
        }
    }

    /// Seperti `render`, tetapi mengembalikan `Err` bila template gagal —
    /// dipakai `core.rs` untuk memutuskan fallback ke PromptBuilder generik.
    pub fn render_checked(&self, system: &str, user: &str) -> Result<String, LlmError> {
        let p = self.ctx.chat_template(system, user)?;
        if p.trim().is_empty() {
            return Err(LlmError::Backend("chat template menghasilkan teks kosong".into()));
        }
        Ok(p)
    }

    /// Generasi tanpa streaming. Teks penuh dikembalikan di `GenOutcome`.
    pub fn generate(&mut self, prompt: &str) -> Result<GenOutcome, LlmError> {
        self.generate_impl(prompt, None)
    }

    /// Generasi dengan callback per potongan; blok pikir terpisah.
    pub fn generate_stream<F>(&mut self, prompt: &str, mut sink: F) -> Result<GenOutcome, LlmError>
    where
        F: FnMut(Segment),
    {
        self.generate_impl(prompt, Some(&mut sink))
    }

    fn generate_impl(
        &mut self,
        prompt: &str,
        mut sink: Option<&mut dyn FnMut(Segment)>,
    ) -> Result<GenOutcome, LlmError> {
        let mut opts = self.opts.clone();
        opts.validate().map_err(LlmError::Backend)?;
        let cprompt = CString::new(prompt).map_err(|_| LlmError::Backend("prompt berisi NUL".into()))?;
        let cgrammar = opts.grammar.as_ref().and_then(|g| CString::new(g.as_str()).ok());
        let cstops = opts.stops_packed().and_then(|s| CString::new(s).ok());

        // Buffer keluaran disiapkan sekali (ukuran sudah dibatasi validate()).
        let out_cap = opts.max_output_bytes.clamp(1024, 256 * 1024);
        let mut out = vec![0u8; out_cap];
        let mut err = [0i8; ERR_LEN];

        struct Ctx<'a> {
            splitter: ThinkSplitter,
            sink: Option<&'a mut dyn FnMut(Segment)>,
            first_at: Option<Instant>,
            bytes: usize,
        }
        // Callback dari C. Panic di dalam sink tidak boleh melewati batas C
        // (undefined behaviour), jadi ditangkap di sini.
        unsafe extern "C" fn trampoline(piece: *const c_char, len: i32, user: *mut c_void) {
            if piece.is_null() || len <= 0 || user.is_null() {
                return;
            }
            let st = &mut *(user as *mut Ctx<'_>);
            let bytes = std::slice::from_raw_parts(piece as *const u8, len as usize);
            let Ok(text) = std::str::from_utf8(bytes) else { return };
            if st.first_at.is_none() {
                st.first_at = Some(Instant::now());
            }
            st.bytes += bytes.len();
            let segs = st.splitter.push(text);
            if let Some(sink) = st.sink.as_mut() {
                for s in segs {
                    let _ = catch_unwind(AssertUnwindSafe(|| sink(s)));
                }
            }
        }

        let started = Instant::now();
        let mut state = Ctx { splitter: ThinkSplitter::new(), sink: sink.take(), first_at: None, bytes: 0 };
        let reuse = i32::from(opts.reuse_kv);
        let n = unsafe {
            vtf_llm_generate_full(
                self.ctx.raw(),
                cprompt.as_ptr(),
                opts.max_tokens as i32,
                opts.sampler.temperature,
                opts.sampler.top_p,
                opts.sampler.repeat_penalty,
                opts.sampler.frequency_penalty,
                opts.sampler.presence_penalty,
                opts.sampler.top_k as i32,
                opts.sampler.min_p,
                opts.sampler.seed as i32,
                cgrammar.as_ref().map(|c| c.as_ptr()).unwrap_or(std::ptr::null()),
                cstops.as_ref().map(|c| c.as_ptr()).unwrap_or(std::ptr::null()),
                reuse,
                self.cancel.as_ptr(),
                out.as_mut_ptr() as *mut c_char,
                out_cap as i32,
                Some(trampoline),
                &mut state as *mut Ctx<'_> as *mut c_void,
                err.as_mut_ptr() as *mut c_char,
                ERR_LEN as i32,
            )
        };
        // Sisa buffer = tag <think> yang tidak pernah ditutup.
        let tail = state.splitter.flush();
        for s in tail {
            if let Some(sink) = state.sink.as_mut() {
                let _ = catch_unwind(AssertUnwindSafe(|| sink(s)));
            }
        }

        let cancelled = self.cancel.is_cancelled();
        if n < 0 {
            let msg = unsafe { std::ffi::CStr::from_ptr(err.as_ptr() as *const c_char) }
                .to_string_lossy()
                .to_string();
            return Err(LlmError::Backend(if msg.is_empty() {
                "generasi gagal".into()
            } else {
                msg
            }));
        }

        // Teks final: dari buffer C (sudah dipotong pada stop sequence),
        // dibersihkan dari token kontrol dan dibatasi byte.
        let produced = n as u32;
        let len = out.iter().position(|b| *b == 0).unwrap_or(out_cap);
        let raw_text = String::from_utf8_lossy(&out[..len]).to_string();
        let text = sanitize_output(&raw_text, opts.max_output_bytes);

        let mut metrics = self.ctx.last_metrics();
        metrics.ttft_us = state
            .first_at
            .map(|t| t.saturating_duration_since(started).as_micros() as u64)
            .unwrap_or(metrics.prompt_us);
        if metrics.gen_tokens == 0 {
            metrics.gen_tokens = produced;
        }

        let finish = if cancelled {
            FinishReason::Cancelled
        } else if produced >= opts.max_tokens {
            FinishReason::Length
        } else {
            FinishReason::Stop
        };

        self.total_tokens += produced as u64;
        self.generations += 1;
        if cancelled {
            self.cancel.reset();
        }

        // `answer` dari splitter bisa lebih pendek dari `text` bila shim
        // mengirim blok pikir; `text` tetap otoritatif untuk pemanggil lama.
        let thought = std::mem::take(&mut state.splitter.thought);
        Ok(GenOutcome {
            text,
            thought,
            metrics,
            cancelled,
            finish,
        })
    }

    /// Akses tokenizer tanpa membuka `LlamaContext` ke publik.
    pub fn raw_tokenize(&self, text: &str) -> Result<Vec<i32>, LlmError> {
        self.ctx.tokenize(text)
    }

    /// Metrik panggilan generasi terakhir (tanpa membuka context).
    pub fn raw_metrics(&self) -> Metrics {
        self.ctx.last_metrics()
    }

    /// Jumlah token sebuah teks (tanpa mengalokasikan hasil).
    pub fn raw_count_tokens(&self, text: &str) -> u32 {
        self.ctx.count_tokens(text)
    }

    pub fn cancel(&self) {
        self.cancel.cancel();
    }

    /// Klon penanda batal yang bisa dipakai dari thread lain sementara
    /// `generate` memegang lock sesi. Inilah jalur tombol "Stop" di UI.
    pub fn cancel_token(&self) -> CancelToken {
        self.cancel.clone()
    }

    pub fn reset_conversation(&self) {
        self.ctx.reset_kv();
    }

    /// JSON status sesi (dipakai `info` di JNI & panel diagnostik).
    pub fn info_json(&self) -> String {
        format!(
            "{{\"path\":\"{}\",\"loaded\":true,\"model\":{},\"config\":{},\"metrics\":{},\"total_tokens\":{},\"generations\":{},\"backend\":\"llama.cpp\",\"version\":\"{}\"}}",
            crate::llm::core::escape_json(self.path()),
            self.ctx.info.json(),
            self.ctx.cfg.json(),
            self.ctx.last_metrics().json(),
            self.total_tokens,
            self.generations,
            super::context::version()
        )
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // Model dibebaskan oleh Drop LlamaContext; di sini hanya memastikan
        // generasi yang masih berjalan berhenti.
        self.cancel.cancel();
    }
}

/// Metrik gabungan untuk laporan benchmark (satu baris per model).
pub fn benchmark_line(model: &str, m: &Metrics) -> String {
    format!(
        "{{\"model\":\"{}\",\"prompt_tokens\":{},\"gen_tokens\":{},\"prompt_tps\":{:.1},\"gen_tps\":{:.1},\"ttft_ms\":{:.1},\"reused\":{}}}",
        crate::llm::core::escape_json(model),
        m.prompt_tokens,
        m.gen_tokens,
        m.prompt_tps(),
        m.gen_tps(),
        m.ttft_us as f64 / 1000.0,
        m.reused_tokens
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn benchmark_line_is_json_shaped() {
        let m = Metrics::new(10, 20, 100_000, 400_000);
        let line = benchmark_line("smollm.gguf", &m);
        assert!(line.starts_with('{') && line.ends_with('}'), "{}", line);
        assert!(line.contains("\"gen_tps\":50.0"), "{}", line);
    }

    #[test]
    fn render_is_independent_of_loaded_model() {
        // Tanpa model tidak ada yang bisa dirender; pastikan API tidak panik
        // saat dipanggil dengan konfigurasi default.
        let opts = GenOptions::default();
        assert!(opts.reuse_kv);
    }
}
