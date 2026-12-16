//! ============================================================================
//! tests_llama_engine.rs — uji integrasi modul `llm::llama` (2.2)
//! ============================================================================
//! Berkas ini sebelumnya tertimpa catatan rilis (teks bebas) sehingga
//! `cargo clippy --all-targets` dan `cargo test --features llm` gagal parse.
//! Isinya sekarang: kontrak yang bisa diuji **tanpa model**, plus satu uji
//! opsional yang memakai model nyata bila `VTF_MODEL_DIR` diisi.
//!
//!   cargo test --features llm,jni-bridge --test tests_llama_engine
//!   VTF_MODEL_DIR=/tmp/models cargo test --features llm,jni-bridge --test tests_llama_engine
//!
//! Yang dikunci:
//!   - status engine berbentuk JSON dan menyebut backend llama.cpp;
//!   - unload/cancel id asing mengembalikan `false`, bukan panic;
//!   - hardening: repair JSON, deteksi loop, tangga eskalasi;
//!   - grammar: tool_call_grammar & json_object_grammar lolos validator;
//!   - dengan model: muat → streaming → unload bersih, atau `Err` terstruktur.

use playcanvas_mali_gles3::llm::llama::{
    grammar, hardening, Engine, GenOptions, RuntimeConfig, SamplerConfig, Segment,
};

#[test]
fn status_json_is_well_formed() {
    let j = Engine::status_json();
    assert!(j.starts_with('{') && j.ends_with('}'), "{}", j);
    assert!(j.contains("\"backend\":\"llama.cpp\""), "{}", j);
    assert!(j.contains("\"hardening\":["), "{}", j);
}

#[test]
fn unknown_ids_are_false_not_panic() {
    assert!(!Engine::unload(9_999_999));
    assert!(!Engine::cancel(9_999_999));
    assert!(Engine::session(9_999_999).is_none());
}

#[test]
fn grammar_builders_pass_validation() {
    let tool = grammar::tool_call_grammar(&["scene.create", "material.set"]);
    assert!(grammar::validate(&tool).is_ok(), "tool grammar ditolak");
    assert!(grammar::validate(grammar::json_object_grammar()).is_ok());
    assert!(grammar::validate("root ::= \"atas\" | \"bawah\"").is_ok());
    assert!(grammar::validate("tanpa aturan").is_err());
}

#[test]
fn hardening_repairs_and_classifies() {
    let fixed = hardening::repair_json("{\"name\":\"scene.create\",\"args\":{\"x\":1").unwrap();
    assert!(fixed.starts_with('{') && fixed.ends_with("}}"));
    assert!(hardening::repair_json("maaf, saya tidak bisa").is_none());

    assert_eq!(hardening::FailureKind::Loop.level(), 2);
    assert_eq!(hardening::FailureKind::Decode.level(), 3);
    assert!(!hardening::FailureKind::Load.retryable());
}

#[test]
fn loop_detector_catches_repetition_and_spares_prose() {
    let mut d = hardening::LoopDetector::default();
    let mut hit = None;
    for _ in 0..8 {
        hit = d.push("Saya tidak tahu. ");
        if hit.is_some() {
            break;
        }
    }
    assert!(hit.is_some(), "pengulangan tidak terdeteksi");

    let mut ok = hardening::LoopDetector::default();
    assert!(ok
        .push("Panel Inspect menampilkan transform, material, dan mesh info. Objek dipilih lewat hierarki.")
        .is_none());
}

/// Uji opsional dengan model nyata. Tanpa `VTF_MODEL_DIR` uji ini hanya
/// memastikan jalur "tidak ada model" tetap menghasilkan `Err` terstruktur.
#[test]
fn load_stream_unload_or_structured_error() {
    let dir = std::env::var("VTF_MODEL_DIR").unwrap_or_default();
    if dir.is_empty() {
        let err = Engine::load(
            "/nonexistent/model.gguf",
            RuntimeConfig::default(),
            GenOptions::default(),
        );
        assert!(err.is_err(), "berkas tidak ada seharusnya Err");
        return;
    }
    let mut models: Vec<std::path::PathBuf> = std::fs::read_dir(&dir)
        .map(|it| {
            it.filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| p.extension().map(|x| x == "gguf").unwrap_or(false))
                .collect()
        })
        .unwrap_or_default();
    models.sort();
    if models.is_empty() {
        eprintln!("… tidak ada .gguf di {}", dir);
        return;
    }
    let path = models[0].clone();
    let cfg = RuntimeConfig { n_ctx: 256, n_threads: 2, n_threads_batch: 2, ..Default::default() };
    let opts = GenOptions {
        max_tokens: 8,
        sampler: SamplerConfig { seed: 1, ..SamplerConfig::tiny_model_profile() },
        reuse_kv: false,
        ..Default::default()
    };
    let id = match Engine::load(path.to_str().unwrap_or(""), cfg, opts) {
        Ok(id) => id,
        Err(e) => {
            // Berkas cacat: yang dinilai adalah pesannya terbaca.
            assert!(!e.to_string().is_empty());
            return;
        }
    };
    let session = Engine::session(id).expect("sesi hilang");
    let mut chunks = 0usize;
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        let out = g.generate_stream("Halo", |seg: Segment| {
            if !seg.is_thought() {
                chunks += 1;
            }
        });
        assert!(out.is_ok(), "generasi gagal: {:?}", out.err());
    }
    assert!(chunks > 0, "tidak ada potongan yang dialirkan");
    assert!(Engine::unload(id));
    assert!(Engine::session(id).is_none(), "sesi masih ada setelah unload");
}
