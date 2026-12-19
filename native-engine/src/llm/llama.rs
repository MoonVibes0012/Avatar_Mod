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
}

#[cfg(feature = "llm")]
fn engine() -> &'static Engine {
    static ENGINE: OnceLock<Engine> = OnceLock::new();
    ENGINE.get_or_init(|| Engine {
        sessions: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
        active: Mutex::new(None),
        unloads: AtomicU64::new(0),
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
            "{{\"backend\":\"llama.cpp\",\"version\":\"{}\",\"loaded\":{},\"active\":{},\"unloads\":{},\"sessions\":[{}],\"hardening\":{}}}",
            context::version(),
            ids.len(),
            active,
            e.unloads.load(Ordering::Relaxed),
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
