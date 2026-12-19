//! ============================================================================
//! LLAMA — lapisan tinggi di atas shim C llama.cpp
//! ============================================================================
//! Modul ini adalah "mesin" LLM yang dipakai `llama_backend.rs` (API lama) dan
//! `jni_bridge.rs` (API Android). Tujuannya: satu tempat yang tahu cara
//! **memuat, mengganti, dan membatalkan** model, sehingga tidak ada logika
//! yang tercecer di tiga berkas.
//!
//! ## Peta berkas
//!
//! | berkas | isi |
//! |---|---|
//! | `llama.rs` (ini) | `Engine`: registry sesi, ganti model, status |
//! | `llama/context.rs` | `RuntimeConfig`, `LlamaContext` (FFI), multi-part GGUF |
//! | `llama/session.rs` | `Session`: prompt → token → stream, metrik |
//! | `llama/sampling.rs` | rantai sampler + profil model kecil |
//! | `llama/grammar.rs` | GBNF: sanitas, validasi, tool enum |
//! | `llama/streaming.rs` | `GenOptions`, `CancelToken`, stop, `<think>` |
//! | `llama/metrics.rs` | tok/s, ttft, rata-rata bergerak |
//!
//! ## Kontrak
//!
//! 1. **Tidak ada bobot yang menyeberang ke Rust.** Yang disimpan hanya pointer
//!    opaque + metadata kecil; tensor tetap di mmap milik llama.cpp.
//! 2. **Satu model aktif per id.** `Engine::switch_model` memuat model baru
//!    dulu, baru membuang yang lama; kalau gagal, model lama tetap hidup.
//! 3. **Semua jalur gagal adalah `Err`.** Tidak ada `unwrap` pada data dari
//!    disk (berkas terpotong, kuantisasi asing, prompt NUL).
//! 4. **Generasi bisa dibatalkan dari thread lain** (`Engine::cancel`) tanpa
//!    menunggu token berikutnya selesai dihitung lebih dari satu token.

// Bagian murni selalu dikompilasi: bisa diuji tanpa llama.cpp.
pub mod grammar;
pub mod hardening;
pub mod metrics;
pub mod prompt;
pub mod sampling;
pub mod streaming;

// Bagian yang menyentuh pointer llama.cpp hanya ada saat fitur `llm` aktif
// (uji cepat & build debug tetap jalan tanpa toolchain C++).
#[cfg(feature = "llm")]
pub mod context;
#[cfg(feature = "llm")]
pub mod session;

pub use hardening::{FailureKind, Ledger, LoopDetector, ModelStats};
pub use metrics::{Metrics, ThroughputMeter};
pub use prompt::{detect_template, TemplateKind};
pub use sampling::SamplerConfig;
pub use streaming::{CancelToken, FinishReason, GenOptions, GenOutcome, Segment, ThinkSplitter};

#[cfg(feature = "llm")]
pub use context::{plan_for_file, LlamaContext, ModelInfo, MultipartPlan, RuntimeConfig};
#[cfg(feature = "llm")]
pub use session::Session;

#[cfg(feature = "llm")]
use std::collections::HashMap;
#[cfg(feature = "llm")]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(feature = "llm")]
use std::sync::{Arc, Mutex, OnceLock};

#[cfg(feature = "llm")]
use crate::llm::core::LlmError;


// ===========================================================================
// ROUTER — satu tempat yang memutuskan "cara menjalankan permintaan ini"
// ===========================================================================
// Sebelum ini `llama.rs` hanya registry: ia tahu *sesi mana*, tetapi tidak tahu
// *bagaimana* menjalankannya. Akibatnya keputusan sampling, grammar, anggaran
// pikir, stop sequence, dan susunan system prompt tersebar di `jni_bridge.rs`,
// `session.rs`, dan JS — dan ketiganya bisa berbeda pendapat.
//
// `RoutePlan` adalah jawaban tunggal untuk satu permintaan. Ia **murni**:
// tidak menyentuh pointer llama.cpp, tidak membaca disk, tidak mengalokasi
// buffer besar. Karena itu bisa diuji penuh di mesin tanpa NDK/llama.cpp, dan
// setiap penyimpangan tercatat di `notes` supaya UI bisa menjelaskan
// "mengapa setelan saya berubah".

use crate::llm::llama::prompt::{FeatureSet, Lang};
use crate::llm::llama::sampling::Effort;

/// Masukan router. Semua angka berasal dari metadata model + UI, bukan tebakan.
#[derive(Debug, Clone)]
pub struct RouteInput {
    pub features: FeatureSet,
    pub effort: Effort,
    pub lang: Lang,
    pub template: TemplateKind,
    /// Ukuran model dalam miliar parameter; 0.0 = tidak diketahui.
    pub model_params_b: f32,
    pub n_ctx: u32,
    pub prompt_tokens: u32,
    pub tool_names: Vec<String>,
    /// JSON Schema argumen tool (opsional). Kalau ada, grammar mengunci bentuk.
    pub args_schema: Option<String>,
}

impl Default for RouteInput {
    fn default() -> Self {
        Self {
            features: FeatureSet::default(),
            effort: Effort::Medium,
            lang: Lang::Id,
            template: TemplateKind::Plain,
            model_params_b: 0.0,
            n_ctx: 2048,
            prompt_tokens: 0,
            tool_names: Vec::new(),
            args_schema: None,
        }
    }
}

/// Keputusan lengkap untuk satu generasi.
#[derive(Debug, Clone)]
pub struct RoutePlan {
    pub sampler: SamplerConfig,
    pub think_tokens: u32,
    pub max_tokens: u32,
    pub grammar: Option<String>,
    pub stop: Vec<String>,
    pub retries: u32,
    pub system: String,
    /// 0.0–1.0: seberapa penuh konteks saat permintaan ini masuk.
    pub ctx_fill: f32,
    /// Penjelasan manusia untuk setiap penyesuaian (urutan = urutan keputusan).
    pub notes: Vec<String>,
}

impl RoutePlan {
    pub fn json(&self) -> String {
        format!(
            "{{\"ctx_fill\":{:.3},\"max_tokens\":{},\"think_tokens\":{},\"retries\":{},\"grammar\":{},\"stops\":{},\"sampler\":{},\"notes\":{}}}",
            self.ctx_fill,
            self.max_tokens,
            self.think_tokens,
            self.retries,
            self.grammar.as_ref().map(|g| g.len()).unwrap_or(0),
            self.stop.len(),
            self.sampler.json(),
            serde_json::to_string(&self.notes).unwrap_or_else(|_| "[]".into())
        )
    }
}

/// Ambang "konteks hampir penuh". Di atas ini model mulai lupa instruksi awal
/// dan sampler yang lebar justru menambah halusinasi.
// Batas konteks ketat kini hidup di `sampling::AdaptSignals` (satu sumber
// kebenaran); konstanta lama dihapus agar tidak ada dua ambang berbeda.
/// Ruang yang selalu disisakan untuk penutup giliran + stop token.
const CTX_RESERVE: u32 = 64;

/// Hitung rencana. `Err` hanya untuk keadaan yang benar-benar tidak bisa
/// dijalankan (konteks habis); sisanya dikoreksi dan dicatat.
pub fn plan_route(input: &RouteInput) -> Result<RoutePlan, String> {
    let mut notes: Vec<String> = Vec::new();
    let n_ctx = input.n_ctx.max(256);

    // ---- 1. konteks
    let prompt_tokens = input.prompt_tokens.min(n_ctx);
    let ctx_fill = prompt_tokens as f32 / n_ctx as f32;
    let remaining = n_ctx.saturating_sub(prompt_tokens);
    if remaining <= CTX_RESERVE {
        return Err(format!(
            "konteks habis: {} dari {} token terpakai; reset percakapan dulu",
            prompt_tokens, n_ctx
        ));
    }

    // ---- 2. sampler: dasar dari effort, lalu dikoreksi sinyal runtime.
    //     Kebijakan angka tinggal di `sampling::adapt`; router hanya
    //     memanggil dan meneruskan alasannya ke UI.
    let (sampler, why) = crate::llm::llama::sampling::adapt(
        SamplerConfig::for_effort(input.effort),
        crate::llm::llama::sampling::AdaptSignals {
            ctx_fill,
            params_b: input.model_params_b,
            effort: input.effort,
        },
    );
    notes.extend(why);

    // ---- 3. anggaran jawaban
    let want_tokens = input.effort.max_tokens();
    let max_tokens = want_tokens.min(remaining.saturating_sub(CTX_RESERVE)).max(16);
    if max_tokens < want_tokens {
        notes.push(format!(
            "max_tokens dipotong {} → {} (sisa konteks)",
            want_tokens, max_tokens
        ));
    }

    // ---- 4. anggaran pikir
    //     Dimatikan bila strict+toolcall: model kecil menaruh <think> di dalam
    //     JSON dan merusak keluaran yang seharusnya ter-template.
    let strict_json = input.features.strict && input.features.toolcall;
    let mut think_tokens = if input.features.thinking && !strict_json {
        input.effort.max_think_tokens()
    } else {
        0
    };
    if think_tokens > 0 {
        let reserve = prompt_tokens + max_tokens + CTX_RESERVE;
        think_tokens = crate::llm::llama::hardening::clamp_think_budget(n_ctx, think_tokens, reserve);
        if think_tokens == 0 {
            notes.push("anggaran pikir 0: konteks tidak cukup".into());
        } else if think_tokens < input.effort.max_think_tokens() {
            notes.push(format!(
                "anggaran pikir dipotong {} → {}",
                input.effort.max_think_tokens(),
                think_tokens
            ));
        }
    }
    if strict_json && input.features.thinking {
        notes.push("thinking dimatikan: strict+toolcall butuh JSON bersih".into());
    }

    // ---- 5. grammar
    let mut grammar = None;
    if input.features.toolcall {
        let want_grammar = input.features.strict || input.effort.force_grammar();
        if want_grammar {
            let names: Vec<&str> = input.tool_names.iter().map(|s| s.as_str()).collect();
            let built = match input.args_schema.as_deref() {
                Some(sc) if !sc.trim().is_empty() => {
                    match crate::llm::llama::grammar::tool_call_grammar_for_schema(&names, sc) {
                        Ok(g) => {
                            notes.push("grammar dari JSON Schema (argumen terkunci)".into());
                            Some(g)
                        }
                        Err(e) => {
                            // Schema cacat tidak boleh mematikan tool call:
                            // turun ke grammar nama-saja, catat alasannya.
                            notes.push(format!("schema ditolak ({}); pakai grammar nama saja", e));
                            None
                        }
                    }
                }
                _ => None,
            };
            grammar = built.or_else(|| {
                Some(crate::llm::llama::grammar::tool_call_grammar_cached(&names))
            });
        }
    }

    // ---- 6. stop sequence: template + penanda blok pikir
    let mut stops: Vec<String> = Vec::new();
    for m in input.template.stop_markers() {
        stops.push((*m).to_string());
    }
    if think_tokens > 0 {
        stops.push("</think>".to_string());
    }
    let stop = crate::llm::llama::hardening::merge_stops(&stops);

    // ---- 7. system prompt
    let names: Vec<&str> = input.tool_names.iter().map(|s| s.as_str()).collect();
    let system = crate::llm::llama::prompt::compose(
        input.features,
        input.effort,
        input.lang,
        n_ctx,
        &names,
    );

    // ---- 8. retry
    let retries = if input.features.toolcall {
        input.effort.retries()
    } else {
        0
    };

    Ok(RoutePlan {
        sampler,
        think_tokens,
        max_tokens,
        grammar,
        stop,
        retries,
        system,
        ctx_fill,
        notes,
    })
}

#[cfg(feature = "llm")]
/// Registry sesi: id → `Session` di dalam mutex.
///
/// Mutex per sesi (bukan satu mutex global untuk generasi) supaya `cancel`
/// dan `info` tidak harus menunggu generasi 30 detik selesai.
#[cfg(feature = "llm")]
pub struct Engine {
    sessions: Mutex<HashMap<u64, Arc<Mutex<Session>>>>,
    next_id: AtomicU64,
    active: Mutex<Option<u64>>,
    unloads: AtomicU64,
    /// Sesi terakhir yang dimuat: dipakai `load_reusing` untuk menghindari
    /// memuat ulang bobot 1 GB saat model yang sama diminta lagi (jalur paling
    /// sering di UI: tutup panel → buka panel → chat).
    warm: Mutex<Option<WarmEntry>>,
    /// Berapa kali permintaan memakai sesi hangat alih-alih memuat baru.
    reused: AtomicU64,
    /// Berapa kali router dipanggil (dasar rasio reuse).
    routed: AtomicU64,
}

#[cfg(feature = "llm")]
#[derive(Clone, Copy)]
struct WarmEntry {
    id: u64,
    cfg: RuntimeConfig,
}

#[cfg(feature = "llm")]
fn engine() -> &'static Engine {
    static ENGINE: OnceLock<Engine> = OnceLock::new();
    ENGINE.get_or_init(|| Engine {
        sessions: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
        active: Mutex::new(None),
        unloads: AtomicU64::new(0),
        warm: Mutex::new(None),
        reused: AtomicU64::new(0),
        routed: AtomicU64::new(0),
    })
}

#[cfg(feature = "llm")]
impl Engine {
    /// Muat model baru dan jadikan aktif.
    pub fn load(path: &str, cfg: RuntimeConfig, opts: GenOptions) -> Result<u64, LlmError> {
        let e = engine();
        // Model yang gagal dimuat tetap masuk buku besar: laporan rilis harus
        // bisa menyebut "berkas ini ditolak, bukan crash".
        let name = path.rsplit(['/', '\\']).next().unwrap_or("model").to_string();
        hardening::Ledger::attempt(&name);
        // Muat di luar lock registry: pemuatan model bisa 1–3 detik dan tidak
        // boleh memblokir `info`/`cancel` dari thread UI.
        let session = match Session::open(path, cfg, opts) {
            Ok(s) => s,
            Err(e) => {
                hardening::Ledger::outcome(&name, hardening::FailureKind::Load);
                return Err(e);
            }
        };
        let id = e.next_id.fetch_add(1, Ordering::SeqCst);
        {
            let mut map = e.sessions.lock().unwrap_or_else(|x| x.into_inner());
            map.insert(id, Arc::new(Mutex::new(session)));
        }
        *e.active.lock().unwrap_or_else(|x| x.into_inner()) = Some(id);
        Ok(id)
    }

    /// Hitung rencana untuk satu permintaan, tanpa memuat/mengunci apa pun.
    ///
    /// Ini titik masuk orkestrasi: UI memanggil ini lebih dulu, menampilkan
    /// `notes` (mis. "anggaran pikir dipotong"), lalu memakai `RoutePlan` untuk
    /// `Session::generate_stream`. Kalau `Err`, permintaan tidak dijalankan dan
    /// pesannya bisa ditampilkan apa adanya.
    pub fn plan(input: &RouteInput) -> Result<RoutePlan, String> {
        engine().routed.fetch_add(1, Ordering::Relaxed);
        plan_route(input)
    }

    /// Muat model, tetapi **pakai ulang** sesi hangat bila path + konfigurasi
    /// runtime sama persis.
    ///
    /// Kenapa aman: `Session::reset_conversation` membersihkan KV sebelum
    /// dipakai, jadi tidak ada sisa token percakapan sebelumnya. Yang dihemat
    /// benar-benar hanya pembacaan bobot + alokasi context (1–3 detik pada
    /// model 1 GB di HP kelas menengah).
    ///
    /// Hasil kedua `true` berarti dipakai ulang. Kalau sesi hangat sudah
    /// di-unload (atau gagal di-lock), fungsi jatuh ke pemuatan normal.
    pub fn load_reusing(
        path: &str,
        cfg: RuntimeConfig,
        opts: GenOptions,
    ) -> Result<(u64, bool), LlmError> {
        let e = engine();
        // Cek hangat lebih dulu.
        let warm = *e.warm.lock().unwrap_or_else(|x| x.into_inner());
        if let Some(w) = warm {
            if w.cfg == cfg {
                if let Some(sess) = Engine::session(w.id) {
                    if let Ok(mut g) = sess.lock() {
                        if g.path() == path {
                            g.set_opts(opts);
                            g.reset_conversation();
                            *e.active.lock().unwrap_or_else(|x| x.into_inner()) = Some(w.id);
                            e.reused.fetch_add(1, Ordering::Relaxed);
                            return Ok((w.id, true));
                        }
                    }
                } else {
                    // Sudah dibuang; bersihkan penanda supaya tidak dicoba lagi.
                    *e.warm.lock().unwrap_or_else(|x| x.into_inner()) = None;
                }
            }
        }
        let id = Engine::load(path, cfg, opts)?;
        *e.warm.lock().unwrap_or_else(|x| x.into_inner()) = Some(WarmEntry { id, cfg });
        Ok((id, false))
    }

    /// Ambil sesi tanpa menahan lock registry.
    pub fn session(id: u64) -> Option<Arc<Mutex<Session>>> {
        let e = engine();
        let map = e.sessions.lock().unwrap_or_else(|x| x.into_inner());
        map.get(&id).cloned()
    }

    pub fn unload(id: u64) -> bool {
        let e = engine();
        let removed = {
            let mut map = e.sessions.lock().unwrap_or_else(|x| x.into_inner());
            map.remove(&id)
        };
        let mut active = e.active.lock().unwrap_or_else(|x| x.into_inner());
        if *active == Some(id) {
            *active = None;
        }
        drop(active);
        {
            let mut w = e.warm.lock().unwrap_or_else(|x| x.into_inner());
            if matches!(*w, Some(x) if x.id == id) {
                *w = None;
            }
        }
        if let Some(s) = removed {
            // Batalkan generasi yang masih berjalan sebelum model dibebaskan.
            if let Ok(sess) = s.lock() {
                sess.cancel();
            }
            drop(s);
            e.unloads.fetch_add(1, Ordering::Relaxed);
            true
        } else {
            false
        }
    }

    pub fn unload_all() {
        let ids: Vec<u64> = {
            let e = engine();
            let map = e.sessions.lock().unwrap_or_else(|x| x.into_inner());
            map.keys().copied().collect()
        };
        for id in ids {
            Engine::unload(id);
        }
    }

    pub fn active_id() -> Option<u64> {
        *engine().active.lock().unwrap_or_else(|x| x.into_inner())
    }

    /// Batalkan generasi yang sedang berjalan pada sesi ini.
    pub fn cancel(id: u64) -> bool {
        match Engine::session(id) {
            Some(s) => match s.lock() {
                Ok(sess) => {
                    sess.cancel();
                    true
                }
                Err(_) => false,
            },
            None => false,
        }
    }

    /// Ganti model: muat yang baru, baru buang yang lama.
    ///
    /// Kalau pemuatan gagal, model lama **tetap** aktif — ini yang membuat
    /// "coba model lain" aman di HP dengan RAM terbatas.
    pub fn switch_model(
        old: Option<u64>,
        path: &str,
        cfg: RuntimeConfig,
        opts: GenOptions,
    ) -> Result<u64, LlmError> {
        let new_id = Engine::load(path, cfg, opts)?;
        if let Some(old) = old {
            if old != new_id {
                Engine::unload(old);
            }
        }
        Ok(new_id)
    }

    pub fn loaded_count() -> usize {
        engine().sessions.lock().unwrap_or_else(|x| x.into_inner()).len()
    }

    pub fn status_json() -> String {
        let e = engine();
        let ids: Vec<u64> = {
            let map = e.sessions.lock().unwrap_or_else(|x| x.into_inner());
            let mut v: Vec<u64> = map.keys().copied().collect();
            v.sort_unstable();
            v
        };
        let active = Engine::active_id().unwrap_or(0);
        let sessions: Vec<String> = ids
            .iter()
            .map(|id| {
                let info = Engine::session(*id)
                    .and_then(|s| s.lock().ok().map(|g| g.info().json()))
                    .unwrap_or_else(|| "{}".to_string());
                format!("{{\"id\":{},\"info\":{}}}", id, info)
            })
            .collect();
        format!(
            "{{\"backend\":\"llama.cpp\",\"version\":\"{}\",\"loaded\":{},\"active\":{},\"unloads\":{},\"reused\":{},\"routed\":{},\"sessions\":[{}],\"hardening\":{}}}",
            context::version(),
            ids.len(),
            active,
            e.unloads.load(Ordering::Relaxed),
            e.reused.load(Ordering::Relaxed),
            e.routed.load(Ordering::Relaxed),
            sessions.join(","),
            hardening::Ledger::json()
        )
    }
}

/// Ringkasan satu baris untuk log logcat (tanpa isi prompt).
#[cfg(feature = "llm")]
pub fn status_line() -> String {
    format!(
        "llama: {} sesi, aktif={:?}",
        Engine::loaded_count(),
        Engine::active_id()
    )
}

#[cfg(test)]
mod route_tests {
    use super::*;

    fn base() -> RouteInput {
        RouteInput {
            features: FeatureSet::default(),
            effort: Effort::Medium,
            lang: Lang::Id,
            template: TemplateKind::Qwen,
            model_params_b: 1.5,
            n_ctx: 4096,
            prompt_tokens: 400,
            tool_names: vec!["scene.create".into()],
            args_schema: None,
        }
    }

    #[test]
    fn exhausted_context_is_a_clear_error_not_a_silent_truncation() {
        let mut i = base();
        i.prompt_tokens = 4096;
        let e = plan_route(&i).unwrap_err();
        assert!(e.contains("konteks habis"), "{}", e);
        i.prompt_tokens = 4096 - 32;
        assert!(plan_route(&i).is_err());
    }

    #[test]
    fn tight_context_narrows_the_sampler() {
        let mut i = base();
        i.prompt_tokens = 3800; // 92%
        let p = plan_route(&i).unwrap();
        let loose = plan_route(&base()).unwrap();
        assert!(p.ctx_fill > 0.9);
        assert!(p.sampler.top_p < loose.sampler.top_p, "top_p harus menyempit");
        assert!(p.sampler.min_p > loose.sampler.min_p, "min_p harus naik");
        assert!(p.notes.iter().any(|n| n.contains("top_p")), "{:?}", p.notes);
    }

    #[test]
    fn tiny_model_gets_lower_temperature() {
        let mut i = base();
        i.model_params_b = 0.135;
        let tiny = plan_route(&i).unwrap();
        let normal = plan_route(&base()).unwrap();
        assert!(tiny.sampler.temperature <= normal.sampler.temperature);
        assert!(tiny.notes.iter().any(|n| n.contains("0.6B")), "{:?}", tiny.notes);
        // Model besar (7B) tidak boleh terkena penyesuaian model kecil.
        let mut big = base();
        big.model_params_b = 7.0;
        assert!(!plan_route(&big).unwrap().notes.iter().any(|n| n.contains("0.6B")));
    }

    #[test]
    fn strict_toolcall_kills_thinking_and_locks_json() {
        let mut i = base();
        i.features = FeatureSet { toolcall: true, strict: true, thinking: true, ..Default::default() };
        i.effort = Effort::Ultra;
        let p = plan_route(&i).unwrap();
        assert_eq!(p.think_tokens, 0, "strict+toolcall tidak boleh berpikir");
        assert!(p.grammar.is_some(), "grammar wajib");
        assert!(p.notes.iter().any(|n| n.contains("thinking dimatikan")), "{:?}", p.notes);
        assert!(p.system.contains("JSON"));
        assert!(!p.system.contains("<think>"), "instruksi think harus dibuang");
    }

    #[test]
    fn think_budget_is_clamped_by_context() {
        let mut i = base();
        i.features.thinking = true;
        i.effort = Effort::Ultra; // minta 1024
        i.n_ctx = 2048;
        i.prompt_tokens = 1200;
        let p = plan_route(&i).unwrap();
        assert!(p.think_tokens < 1024, "harus dipotong: {}", p.think_tokens);
        assert!(p.think_tokens + p.max_tokens <= 2048 - 1200);
    }

    #[test]
    fn grammar_without_schema_uses_names_only() {
        let mut i = base();
        i.features.toolcall = true;
        i.effort = Effort::Ultra;
        let p = plan_route(&i).unwrap();
        let g = p.grammar.unwrap();
        assert!(g.contains("scene.create"));
        assert!(crate::llm::llama::grammar::validate(&g).is_ok());
    }

    #[test]
    fn broken_schema_falls_back_with_a_note() {
        let mut i = base();
        i.features.toolcall = true;
        i.effort = Effort::Ultra;
        i.args_schema = Some("{bukan json".into());
        let p = plan_route(&i).unwrap();
        assert!(p.grammar.is_some(), "tool call tidak boleh mati karena schema cacat");
        assert!(p.notes.iter().any(|n| n.contains("schema ditolak")), "{:?}", p.notes);
    }

    #[test]
    fn schema_is_used_when_valid() {
        let mut i = base();
        i.features.toolcall = true;
        i.effort = Effort::Ultra;
        i.args_schema = Some(
            r#"{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}"#
                .into(),
        );
        let p = plan_route(&i).unwrap();
        let g = p.grammar.unwrap();
        assert!(g.contains("\"text\""), "argumen harus terkunci schema");
        assert!(p.notes.iter().any(|n| n.contains("JSON Schema")));
    }

    #[test]
    fn plain_chat_has_no_grammar_and_no_retries() {
        let p = plan_route(&base()).unwrap();
        assert!(p.grammar.is_none());
        assert_eq!(p.retries, 0, "tanpa tool call tidak ada retry terstruktur");
    }

    #[test]
    fn stops_combine_template_and_think_marker() {
        let mut i = base();
        i.features.thinking = true;
        i.effort = Effort::High;
        let p = plan_route(&i).unwrap();
        assert!(p.stop.iter().any(|s| s == "<|im_end|>"), "stop template Qwen: {:?}", p.stop);
        assert!(p.stop.iter().any(|s| s == "</think>"), "{:?}", p.stop);
    }

    #[test]
    fn max_tokens_never_exceeds_remaining_context() {
        let mut i = base();
        i.effort = Effort::Ultra;
        i.n_ctx = 512;
        i.prompt_tokens = 400;
        let p = plan_route(&i).unwrap();
        assert!(p.max_tokens + 400 + 64 <= 512, "max_tokens={}", p.max_tokens);
        assert!(p.notes.iter().any(|n| n.contains("max_tokens dipotong")));
    }

    #[test]
    fn plan_json_is_parseable_shape() {
        let p = plan_route(&base()).unwrap();
        let j = p.json();
        assert!(j.starts_with('{') && j.ends_with('}'), "{}", j);
        assert!(j.contains("\"ctx_fill\""));
        assert!(j.contains("\"notes\":["));
        let _: serde_json::Value = serde_json::from_str(&j).expect("plan json harus sah");
    }
}

#[cfg(all(test, feature = "llm"))]
mod tests {
    use super::*;

    #[test]
    fn unload_unknown_id_is_false_not_panic() {
        assert!(!Engine::unload(999_999));
    }

    #[test]
    fn cancel_on_missing_session_is_false() {
        assert!(!Engine::cancel(999_999));
    }

    #[test]
    fn status_json_is_valid_shape() {
        let j = Engine::status_json();
        assert!(j.starts_with('{') && j.ends_with('}'), "{}", j);
        assert!(j.contains("\"backend\":\"llama.cpp\""));
        assert!(j.contains("\"sessions\":["));
    }

    #[test]
    fn status_line_mentions_count() {
        let l = status_line();
        assert!(l.starts_with("llama:"), "{}", l);
    }

    #[test]
    fn engine_is_singleton() {
        assert!(std::ptr::eq(engine(), engine()));
    }
}
