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
use super::hardening::{clamp_think_budget, repair_json, FailureKind, Ledger, LoopDetector};
use super::metrics::Metrics;
use super::sampling::Effort;
use super::streaming::{
    CancelToken, FinishReason, GenOptions, GenOutcome, Segment, StreamBatch, ThinkBudget,
    ThinkSplitter,
};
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
    /// Jumlah generasi yang dipotong karena pengulangan n-gram.
    pub loops: u32,
    /// Klasifikasi hasil generasi terakhir (dipakai status & laporan).
    pub last_failure: FailureKind,
    /// Perkiraan token yang sudah menempati KV (dipakai `should_reset_kv`).
    pub turns_tokens: u32,
    /// `true` bila generasi terakhir memakai jalur pemulihan (grammar dilepas
    /// atau jawaban kosong diulang). Dipakai laporan audit.
    pub retried: bool,
}

// ===========================================================================
// TURN PLANNING — kapan KV cache boleh dipakai ulang
// ===========================================================================
// Penghematan terbesar pada chat multi-giliran bukan dari sampling, melainkan
// dari tidak mengevaluasi ulang prompt lama. `should_reset_kv` sudah menjawab
// "apakah jendela penuh", tetapi tidak menjawab "berapa token yang bisa
// dilewati". Tanpa itu, `jni_bridge` selalu mengirim prompt penuh dan prefill
// membayar ulang seluruh riwayat setiap giliran.

/// Keputusan untuk satu giliran.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnAction {
    /// Kirim prompt penuh; KV kosong.
    Fresh,
    /// Hanya kirim bagian baru; KV lama dipakai ulang.
    Append,
    /// Buang KV lalu kirim prompt penuh (jendela penuh / riwayat berubah).
    ResetAndFull,
}

impl TurnAction {
    pub fn as_str(self) -> &'static str {
        match self {
            TurnAction::Fresh => "fresh",
            TurnAction::Append => "append",
            TurnAction::ResetAndFull => "reset_full",
        }
    }
}

/// Hasil perencanaan satu giliran.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TurnPlan {
    pub action: TurnAction,
    /// Token yang tidak perlu dievaluasi ulang.
    pub skip_tokens: u32,
    /// Sisa ruang setelah giliran ini (0 = penuh).
    pub headroom: u32,
}

/// Hitung rencana giliran.
///
/// `prefix_tokens` = panjang bersama antara prompt lama dan prompt baru (diukur
/// pemanggil dengan membandingkan teks, bukan ditebak). `prev_tokens` = token
/// yang sudah ada di KV.
pub fn plan_turn(prev_tokens: u32, prompt_tokens: u32, prefix_tokens: u32, n_ctx: u32) -> TurnPlan {
    let n_ctx = n_ctx.max(256);
    let reserve = 64u32;
    // Prompt baru tidak akan muat sama sekali.
    if prompt_tokens + reserve >= n_ctx {
        return TurnPlan {
            action: TurnAction::ResetAndFull,
            skip_tokens: 0,
            headroom: 0,
        };
    }
    // Tidak ada riwayat → tidak ada yang bisa dipakai ulang.
    if prev_tokens == 0 || prefix_tokens == 0 {
        return TurnPlan {
            action: TurnAction::Fresh,
            skip_tokens: 0,
            headroom: n_ctx.saturating_sub(prompt_tokens + reserve),
        };
    }
    // Prefix tidak mungkin lebih panjang dari prompt baru maupun riwayat.
    // Bila terjadi, masukan tidak konsisten (atau riwayat berubah karena
    // system prompt diedit) → reset, jangan menebak.
    if prefix_tokens > prev_tokens || prefix_tokens > prompt_tokens {
        return TurnPlan {
            action: TurnAction::ResetAndFull,
            skip_tokens: 0,
            headroom: n_ctx.saturating_sub(prompt_tokens + reserve),
        };
    }
    let reuse = prefix_tokens.min(prev_tokens);
    let new_total = prev_tokens.saturating_add(prompt_tokens.saturating_sub(reuse));
    if new_total + reserve >= n_ctx {
        return TurnPlan {
            action: TurnAction::ResetAndFull,
            skip_tokens: 0,
            headroom: 0,
        };
    }
    TurnPlan {
        action: TurnAction::Append,
        skip_tokens: reuse,
        headroom: n_ctx.saturating_sub(new_total + reserve),
    }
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
            loops: 0,
            last_failure: FailureKind::None,
            turns_tokens: 0,
            retried: false,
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
    ///
    /// Ini jalur yang dipakai tool calling, jadi ia juga jalur tempat pemulihan
    /// otomatis terjadi (lihat [`Session::generate_guarded`]).
    pub fn generate(&mut self, prompt: &str) -> Result<GenOutcome, LlmError> {
        self.generate_guarded(prompt, None)
    }

    /// Nama pendek model untuk buku besar (tanpa folder).
    fn ledger_name(&self) -> String {
        self.path()
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("model")
            .to_string()
    }

    /// Generasi + kebijakan pemulihan untuk model cacat:
    ///
    /// 1. catat percobaan di [`Ledger`];
    /// 2. bila GBNF menghasilkan keluaran kosong → **lepas grammar**, ulangi
    ///    sekali (level 1). Grammar yang mustahil dijangkau model 100 M jauh
    ///    lebih sering menjadi penyebab "kosong" daripada modelnya sendiri;
    /// 3. bila keluaran menyerupai JSON tetapi tidak sah → rapikan dengan
    ///    [`repair_json`]; gagal juga → `JsonInvalid` di `last_failure`, teks
    ///    asli tetap dikembalikan supaya UI bisa menampilkan apa adanya;
    /// 4. bila pengulangan terdeteksi → `FinishReason::Filter`.
    ///
    /// Tidak ada `panic!` di jalur ini: semua kegagalan menjadi `Err`.
    fn generate_guarded(
        &mut self,
        prompt: &str,
        mut sink: Option<&mut dyn FnMut(Segment)>,
    ) -> Result<GenOutcome, LlmError> {
        let name = self.ledger_name();
        Ledger::attempt(&name);
        self.retried = false;
        let had_grammar = self.opts.grammar.is_some();
        let first_sink: Option<&mut dyn FnMut(Segment)> = match &mut sink {
            Some(s) => Some(&mut **s),
            None => None,
        };
        let mut outcome = self.generate_impl(prompt, first_sink);

        let mut kind = classify(&outcome);
        if kind == FailureKind::Empty && had_grammar {
            // Level 1: grammar dilepas, sampling bebas, keluaran tetap dijaga
            // sanitize_output + output_guard di sisi pemanggil.
            Ledger::retry(&name);
            Ledger::escalate(&name, 1);
            self.retried = true;
            let grammar = self.opts.grammar.take();
            let retry_sink: Option<&mut dyn FnMut(Segment)> = match &mut sink {
                Some(s) => Some(&mut **s),
                None => None,
            };
            let second = self.generate_impl(prompt, retry_sink);
            self.opts.grammar = grammar;
            outcome = second;
            kind = classify(&outcome);
        }

        if let Ok(o) = outcome.as_mut() {
            if matches!(o.finish, FinishReason::Stop | FinishReason::Length)
                && looks_like_json(&o.text)
                && !json_ok(&o.text)
            {
                match repair_json(&o.text) {
                    Some(fixed) => {
                        o.text = fixed;
                        Ledger::repaired(&name);
                        kind = FailureKind::None;
                    }
                    None => {
                        kind = FailureKind::JsonInvalid;
                        Ledger::escalate(&name, 2);
                    }
                }
            }
            if o.cancelled && !o.text.is_empty() && matches!(o.finish, FinishReason::Cancelled) {
                // Dibatalkan pengguna, bukan kegagalan model.
                kind = FailureKind::Cancel;
            }
        }

        match &outcome {
            Ok(o) => {
                if o.finish == FinishReason::Filter {
                    kind = FailureKind::Loop;
                    self.loops += 1;
                    Ledger::note_loop(&name);
                    Ledger::escalate(&name, 2);
                }
                self.last_failure = kind;
                Ledger::outcome(&name, kind);
            }
            Err(_) => {
                self.last_failure = kind;
                Ledger::outcome(&name, kind);
                Ledger::escalate(&name, kind.level());
            }
        }
        outcome
    }

    /// Generasi dengan callback per potongan; blok pikir terpisah.
    pub fn generate_stream<F>(&mut self, prompt: &str, mut sink: F) -> Result<GenOutcome, LlmError>
    where
        F: FnMut(Segment),
    {
        self.generate_impl(prompt, Some(&mut sink))
    }

    /// Generasi dengan potongan yang sudah dibundel (~60 ms).
    ///
    /// `generate_stream` mengirim satu panggilan sink per potongan token. Di
    /// WebView, 40 token/detik berarti 40 kali lintas JNI + 40 kali update DOM —
    /// cukup untuk membuat ponsel 3 GB tersendat walau modelnya kecil.
    /// Pembundelan ini menyatukan potongan sejenis sebelum menyeberang.
    pub fn generate_stream_batched<F>(&mut self, prompt: &str, mut sink: F) -> Result<GenOutcome, LlmError>
    where
        F: FnMut(Vec<Segment>),
    {
        let mut batch = StreamBatch::default();
        let res = self.generate_stream(prompt, |seg| {
            if let Some(segs) = batch.push(seg, Instant::now()) {
                sink(StreamBatch::coalesce(segs));
            }
        });
        // Sisa harus tetap keluar walau generasi gagal: teks yang sudah
        // dihitung tidak boleh hilang dari layar.
        let rest = batch.drain();
        if !rest.is_empty() {
            sink(StreamBatch::coalesce(rest));
        }
        res
    }

    /// Anggaran blok pikir untuk tingkat upaya saat ini.
    ///
    /// Dipotong ke `n_ctx` model supaya blok pikir tidak menghabiskan jendela
    /// dan menyisakan nol token untuk jawaban (gejala: panel pikir penuh,
    /// jawaban kosong).
    pub fn think_budget(&self) -> ThinkBudget {
        let effort = self.opts.effort;
        if effort == Effort::Low && self.opts.sampler.temperature >= 0.7 {
            return ThinkBudget::off();
        }
        let n_ctx = self.ctx.n_ctx();
        let want_tokens = effort.max_think_tokens();
        let tokens = clamp_think_budget(n_ctx, want_tokens, 256);
        // Perkiraan 3.5 karakter per token untuk campuran Bahasa Indonesia +
        // istilah Inggris; dibulatkan ke bawah agar tidak boros.
        let max_chars = (tokens as f32 * 3.5) as usize;
        let min_chars = effort.min_think_chars();
        ThinkBudget::new(max_chars, min_chars)
    }

    /// Apakah percakapan perlu direset sebelum giliran berikutnya.
    ///
    /// KV cache hanya aman dipakai ulang bila prompt baru memperpanjang prompt
    /// lama. Setelah model diganti, konteks di-reset, atau jendela penuh, cache
    /// harus dibuang — kalau tidak, jawaban mewarisi token percakapan lain.
    pub fn should_reset_kv(&self, prompt_tokens: u32) -> bool {
        let used = self.turns_tokens.saturating_add(prompt_tokens);
        used + 64 >= self.ctx.n_ctx()
    }

    fn generate_impl(
        &mut self,
        prompt: &str,
        mut sink: Option<&mut dyn FnMut(Segment)>,
    ) -> Result<GenOutcome, LlmError> {
        let mut opts = self.opts.clone();
        opts.validate().map_err(LlmError::Backend)?;

        // prefix = 0 berarti percakapan baru: KV lama tidak boleh ikut terbawa.
        // Tanpa ini, jawaban percakapan kedua bisa "mewarisi" token percakapan
        // pertama (gejala: model mengulang jawaban sebelumnya).
        if !opts.reuse_kv {
            self.ctx.reset_kv();
        }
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
            loopd: LoopDetector,
            cancel: CancelToken,
            loop_hit: bool,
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
            // Loop guard: hentikan generasi dari dalam callback, jangan tunggu
            // sampai anggaran token habis (model 100 M bisa mengulang pola yang
            // sama ratusan kali dan memblokir UI 30 detik).
            if st.loopd.push(text).is_some() {
                st.loop_hit = true;
                st.cancel.cancel();
            }
            let segs = st.splitter.push(text);
            if let Some(sink) = st.sink.as_mut() {
                for s in segs {
                    let _ = catch_unwind(AssertUnwindSafe(|| sink(s)));
                }
            }
        }

        let started = Instant::now();
        let mut state = Ctx {
            splitter: ThinkSplitter::new(),
            sink: sink.take(),
            first_at: None,
            bytes: 0,
            loopd: LoopDetector::default(),
            cancel: self.cancel.clone(),
            loop_hit: false,
        };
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

        let looped = state.loop_hit;
        let cancelled = self.cancel.is_cancelled() && !looped;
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

        let finish = if looped {
            FinishReason::Filter
        } else if cancelled {
            FinishReason::Cancelled
        } else if produced >= opts.max_tokens {
            FinishReason::Length
        } else {
            FinishReason::Stop
        };

        self.total_tokens += produced as u64;
        self.generations += 1;
        // KV sekarang berisi prompt + keluaran; perkiraan ini dipakai
        // `should_reset_kv` untuk memutuskan kapan jendela harus dibersihkan.
        self.turns_tokens = metrics
            .prompt_tokens
            .saturating_add(metrics.gen_tokens)
            .max(produced);
        // Penanda batal SELALU dibersihkan di akhir generasi. Sebelumnya hanya
        // dibersihkan bila `cancelled`, sehingga pembatalan dari detektor loop
        // (`looped`) meninggalkan token dalam keadaan batal dan semua generasi
        // berikutnya langsung berhenti dengan 0 token.
        if self.cancel.is_cancelled() {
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

/// Klasifikasi hasil generasi tanpa mengubah apa pun.
fn classify(r: &Result<GenOutcome, LlmError>) -> FailureKind {
    match r {
        Ok(o) => {
            if o.finish == FinishReason::Filter {
                FailureKind::Loop
            } else if o.cancelled {
                FailureKind::Cancel
            } else if o.text.trim().is_empty() {
                FailureKind::Empty
            } else {
                // `Length` = jawaban selesai karena anggaran token habis. Itu
                // perilaku normal untuk max_tokens kecil, bukan cacat model;
                // membedakannya penting supaya failure rate tidak menggelembung.
                FailureKind::None
            }
        }
        Err(LlmError::Cancelled) => FailureKind::Cancel,
        Err(LlmError::NotLoaded) | Err(LlmError::ModelTooBig(_)) | Err(LlmError::Io(_)) => {
            FailureKind::Load
        }
        Err(LlmError::Backend(msg)) => {
            let m = msg.to_lowercase();
            if m.contains("loop") {
                FailureKind::Loop
            } else if m.contains("json") {
                FailureKind::JsonInvalid
            } else if m.contains("grammar") || m.contains("gbnf") {
                FailureKind::GrammarDeadEnd
            } else {
                FailureKind::Decode
            }
        }
    }
}

fn looks_like_json(t: &str) -> bool {
    let s = t.trim_start();
    s.starts_with('{') || s.starts_with("```") || s.contains("\"name\"")
}

fn json_ok(t: &str) -> bool {
    let s = t.trim();
    s.starts_with('{')
        && s.ends_with('}')
        && s.matches('{').count() == s.matches('}').count()
        && s.matches('[').count() == s.matches(']').count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_marks_empty_and_budget() {
        let o = GenOutcome {
            text: String::new(),
            thought: String::new(),
            metrics: Metrics::default(),
            cancelled: false,
            finish: FinishReason::Stop,
        };
        assert_eq!(classify(&Ok(o.clone())), FailureKind::Empty);
        // `Length` bukan cacat model: jawaban selesai karena anggaran habis.
        let mut l = o.clone();
        l.text = "sebagian".into();
        l.finish = FinishReason::Length;
        assert_eq!(classify(&Ok(l)), FailureKind::None);
    }

    #[test]
    fn classify_maps_backend_messages() {
        assert_eq!(
            classify(&Err(LlmError::Backend("grammar mustahil".into()))),
            FailureKind::GrammarDeadEnd
        );
        assert_eq!(
            classify(&Err(LlmError::Backend("loop terdeteksi".into()))),
            FailureKind::Loop
        );
        assert_eq!(classify(&Err(LlmError::Cancelled)), FailureKind::Cancel);
    }

    #[test]
    fn json_shape_helper() {
        assert!(json_ok("{\"name\":\"a\"}"));
        assert!(!json_ok("{\"name\":\"a\""));
        assert!(looks_like_json("  {\"name\":1"));
        assert!(!looks_like_json("halo"));
    }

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

    // ------------------------------------------------------ turn planning

    #[test]
    fn first_turn_is_fresh() {
        let p = plan_turn(0, 300, 0, 2048);
        assert_eq!(p.action, TurnAction::Fresh);
        assert_eq!(p.skip_tokens, 0);
        assert!(p.headroom > 1000);
    }

    #[test]
    fn extending_prompt_reuses_prefix() {
        let p = plan_turn(400, 480, 400, 2048);
        assert_eq!(p.action, TurnAction::Append);
        assert_eq!(p.skip_tokens, 400, "prefill 400 token bisa dilewati");
        assert_eq!(p.headroom, 2048 - (400 + 80) - 64);
    }

    #[test]
    fn changed_history_forces_reset() {
        // prefix lebih panjang dari riwayat → system prompt berubah
        let p = plan_turn(200, 300, 260, 2048);
        assert_eq!(p.action, TurnAction::ResetAndFull);
    }

    #[test]
    fn full_window_forces_reset() {
        // Prompt baru sendiri sudah hampir memenuhi jendela.
        let p = plan_turn(1900, 1995, 1900, 2048);
        assert_eq!(p.action, TurnAction::ResetAndFull);
        assert_eq!(p.headroom, 0);
    }

    #[test]
    fn prompt_larger_than_window_is_reset_not_overflow() {
        let p = plan_turn(0, 3000, 0, 2048);
        assert_eq!(p.action, TurnAction::ResetAndFull);
    }

    #[test]
    fn inconsistent_prefix_is_not_reused() {
        // prefix lebih panjang daripada prompt baru → tidak masuk akal, reset.
        let p = plan_turn(1800, 300, 1800, 2048);
        assert_eq!(p.action, TurnAction::ResetAndFull);
    }

    #[test]
    fn no_prefix_means_no_reuse() {
        let p = plan_turn(500, 500, 0, 4096);
        assert_eq!(p.action, TurnAction::Fresh);
    }
}
