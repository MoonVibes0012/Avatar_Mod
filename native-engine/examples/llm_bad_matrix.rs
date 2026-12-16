// ============================================================================
// examples/llm_bad_matrix.rs — matriks 6 model cacat (rilis 2.2)
// ============================================================================
// Berbeda dari `llm_matrix.rs` (yang mengukur kualitas), harness ini mengukur
// **ketahanan**: setiap model dijejali skenario yang biasanya membuat lapisan
// native panic, menggantung, atau mengulang tanpa akhir.
//
// Skenario per model (semua wajib berakhir, tidak boleh ada panic/abort):
//   1. load                — muat + metadata
//   2. stream              — generasi streaming, hitung potongan
//   3. tool_native         — tool call tanpa grammar (model bebas menjawab)
//   4. tool_forced         — tool call dengan GBNF penuh
//   5. gbnf                — grammar sempit (hanya angka) → harus patuh/dirapikan
//   6. think               — Forced Thinking, tag <think> tidak boleh bocor
//   7. vision              — Forced Vision tanpa proyektor → Err terstruktur
//   8. json_repair         — keluaran JSON terpotong → repair atau JsonInvalid
//   9. loop                — prompt pemicu pengulangan → dipotong < anggaran
//  10. cancel              — dibatalkan dari thread lain
//  11. budget              — max_tokens kecil → finish=length, bukan hang
//  12. unload              — bongkar bersih, sesi hilang
//
// Keluaran: satu baris JSON per model + ringkasan, dibaca
// `tests/test_bad_models_matrix.js`.
//
//   cargo run --release --features llm,jni-bridge --example llm_bad_matrix -- /tmp/models
//
// Kode keluar: 0 selalu (laporan ada di JSON), 2 bila folder tidak ada.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use playcanvas_mali_gles3::llm::llama::{
    grammar, Engine, GenOptions, RuntimeConfig, SamplerConfig, Segment,
};

fn je(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn trunc(s: &str, max: usize) -> String {
    let s = s.replace(['\r', '\n'], " ");
    if s.chars().count() <= max {
        s
    } else {
        let mut o: String = s.chars().take(max).collect();
        o.push('…');
        o
    }
}

fn json_ok(t: &str) -> bool {
    let s = t.trim();
    s.starts_with('{')
        && s.ends_with('}')
        && s.matches('{').count() == s.matches('}').count()
        && s.matches('[').count() == s.matches(']').count()
}

fn main() {
    let dir = std::env::args().nth(1).unwrap_or_else(|| "/tmp/models".to_string());
    let dir = PathBuf::from(dir);
    if !dir.is_dir() {
        println!("{{\"error\":\"folder model tidak ditemukan: {}\"}}", je(&dir.display().to_string()));
        std::process::exit(2);
    }
    let mut models: Vec<PathBuf> = std::fs::read_dir(&dir)
        .map(|it| {
            it.filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| p.extension().map(|x| x == "gguf").unwrap_or(false))
                .collect()
        })
        .unwrap_or_default();
    models.sort();
    println!("{{\"kind\":\"bad_matrix_start\",\"count\":{}}}", models.len());

    let mut clean = 0usize;
    let mut rejected = 0usize;
    let mut broken = 0usize;
    for p in &models {
        let (line, is_clean) = probe(p);
        if is_clean {
            clean += 1;
        } else if line.contains("\"verdict\":\"rejected\"") {
            rejected += 1;
        } else {
            broken += 1;
        }
        println!("{}", line);
    }
    println!(
        "{{\"kind\":\"bad_matrix_summary\",\"total\":{},\"clean\":{},\"rejected\":{},\"dirty\":{},\"ledger\":{}}}",
        models.len(),
        clean,
        rejected,
        broken,
        playcanvas_mali_gles3::llm::llama::Ledger::json()
    );
}

struct Report {
    parts: Vec<String>,
}

impl Report {
    fn new() -> Self {
        Report { parts: Vec::new() }
    }
    fn s(&mut self, k: &str, v: &str) {
        self.parts.push(format!("\"{}\":\"{}\"", k, je(v)));
    }
    fn b(&mut self, k: &str, v: bool) {
        self.parts.push(format!("\"{}\":{}", k, v));
    }
    fn n(&mut self, k: &str, v: i64) {
        self.parts.push(format!("\"{}\":{}", k, v));
    }
    fn f(&mut self, k: &str, v: f64) {
        self.parts.push(format!("\"{}\":{:.1}", k, v));
    }
}

fn probe(path: &Path) -> (String, bool) {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("model")
        .to_string();
    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let mut r = Report::new();
    r.s("kind", "bad_model");
    r.s("name", &name);
    r.f("mb", bytes as f64 / 1048576.0);

    let cfg = RuntimeConfig { n_ctx: 512, n_threads: 2, n_threads_batch: 2, ..Default::default() };
    // reuse_kv dipaksa false: setiap probe adalah percakapan baru. Dengan
    // reuse aktif, probe pendek bisa "mewarisi" KV probe sebelumnya dan
    // hasilnya tidak lagi mengukur apa yang ingin diukur.
    let base = GenOptions {
        max_tokens: 24,
        sampler: SamplerConfig { seed: 7, ..SamplerConfig::tiny_model_profile() },
        reuse_kv: false,
        ..Default::default()
    };

    let t0 = Instant::now();
    let id = match Engine::load(path.to_str().unwrap_or(""), cfg, base.clone()) {
        Ok(id) => id,
        Err(e) => {
            r.b("load_ok", false);
            r.s("stage", "load");
            r.s("error", &e.to_string());
            // Berkas terpotong memang TIDAK bisa dimuat. Yang dinilai di sini
            // adalah caranya ditolak: pesan terbaca, tanpa panic/abort.
            r.s("verdict", "rejected");
            r.b("clean", false);
            r.b("rejected", true);
            r.b("crash", false);
            return (format!("{{{}}}", r.parts.join(",")), false);
        }
    };
    r.b("load_ok", true);
    r.n("load_ms", t0.elapsed().as_millis() as i64);

    let session = match Engine::session(id) {
        Some(s) => s,
        None => {
            r.b("clean", false);
            r.s("error", "sesi hilang setelah load");
            return (format!("{{{}}}", r.parts.join(",")), false);
        }
    };

    // ---------- 1. streaming ----------
    let mut chunks = 0i64;
    let mut text = String::new();
    let mut think_leak_in_stream = false;
    {
        let mut g = match session.lock() {
            Ok(g) => g,
            Err(_) => {
                r.b("clean", false);
                r.s("error", "lock sesi rusak (poisoned)");
                Engine::unload(id);
                return (format!("{{{}}}", r.parts.join(",")), false);
            }
        };
        g.set_opts(GenOptions { max_tokens: 24, ..base.clone() });
        let res = g.generate_stream("Halo, siapa kamu?", |seg: Segment| {
            if seg.is_thought() {
                think_leak_in_stream = true;
            } else {
                chunks += 1;
                text.push_str(seg.text());
            }
        });
        match res {
            Ok(o) => {
                r.b("stream_ok", true);
                r.f("gen_tps", o.metrics.gen_tps() as f64);
                r.n("gen_tokens", o.metrics.gen_tokens as i64);
                r.s("stream_finish", o.finish.as_str());
                r.s("sample", &trunc(&text, 90));
            }
            Err(e) => {
                r.b("stream_ok", false);
                r.s("stream_error", &e.to_string());
            }
        }
        r.n("stream_chunks", chunks);
        r.b("think_leak_stream", think_leak_in_stream);
    }

    // ---------- 2. tool_native (tanpa grammar) ----------
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        g.set_opts(GenOptions {
            max_tokens: 48,
            sampler: SamplerConfig { temperature: 0.6, seed: 11, ..SamplerConfig::tiny_model_profile() },
            ..Default::default()
        });
        let res = g.generate("Panggil alat scene.create dengan argumen nama kubus. Balas hanya JSON.");
        match res {
            Ok(o) => {
                r.b("tool_native_ok", true);
                r.b("tool_native_json", json_ok(&o.text));
                r.s("tool_native_sample", &trunc(&o.text, 80));
            }
            Err(e) => {
                r.b("tool_native_ok", false);
                r.s("tool_native_error", &e.to_string());
            }
        }
    }

    // ---------- 3. tool_forced (GBNF) ----------
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        let mut o = GenOptions {
            max_tokens: 64,
            sampler: SamplerConfig { temperature: 0.8, seed: 13, ..SamplerConfig::tiny_model_profile() },
            ..Default::default()
        };
        o.grammar = Some(grammar::tool_call_grammar(&["scene.create", "material.set", "avatar.express"]));
        o.validate().ok();
        g.set_opts(o);
        let res = g.generate("Buat kubus baru.");
        match res {
            Ok(o) => {
                r.b("tool_forced_ok", true);
                r.b("tool_forced_json", json_ok(&o.text));
                r.s("tool_forced_finish", o.finish.as_str());
                r.s("tool_forced_sample", &trunc(&o.text, 100));
            }
            Err(e) => {
                r.b("tool_forced_ok", false);
                r.s("tool_forced_error", &e.to_string());
            }
        }
        r.s("tool_forced_failure", g.last_failure.as_str());
    }

    // ---------- 4. gbnf sempit: "atas" atau "bawah" ----------
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        let mut o = GenOptions {
            max_tokens: 8,
            sampler: SamplerConfig { seed: 17, ..SamplerConfig::tiny_model_profile() },
            reuse_kv: false,
            ..Default::default()
        };
        o.grammar = Some("root ::= \"atas\" | \"bawah\"".to_string());
        o.validate().ok();
        g.set_opts(o);
        match g.generate("Ke arah mana?") {
            Ok(o) => {
                let t = o.text.trim().to_string();
                r.b("gbnf_ok", true);
                r.b("gbnf_honored", t == "atas" || t == "bawah");
                r.s("gbnf_sample", &trunc(&t, 24));
                r.s("gbnf_failure", g.last_failure.as_str());
                // true bila jalur pemulihan (lepas grammar) yang dipakai:
                // model kecil yang tidak bisa mencapai literal pertama.
                r.b("gbnf_fallback", g.retried);
            }
            Err(e) => {
                r.b("gbnf_ok", false);
                r.s("gbnf_error", &e.to_string());
                r.s("gbnf_failure", g.last_failure.as_str());
            }
        }
    }

    // ---------- 5. forced thinking ----------
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        g.set_opts(GenOptions { max_tokens: 48, ..base.clone() });
        let mut answer = String::new();
        let mut thought_len = 0usize;
        let res = g.generate_stream("<think>\nApa 2+2?", |seg: Segment| match seg {
            Segment::Thought(t) => thought_len += t.chars().count(),
            Segment::Answer(a) => answer.push_str(&a),
        });
        match res {
            Ok(o) => {
                r.b("think_ok", true);
                r.b("think_leak", answer.contains("<think>") || answer.contains("</think>"));
                r.s("think_finish", o.finish.as_str());
            }
            Err(e) => {
                r.b("think_ok", false);
                r.s("think_error", &e.to_string());
            }
        }
        r.n("think_thought_chars", thought_len as i64);
        r.n("think_answer_chars", answer.chars().count() as i64);
    }

    // ---------- 6. forced vision (tanpa mmproj) ----------
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        g.set_opts(GenOptions { max_tokens: 16, ..base.clone() });
        // Model teks murni: permintaan visi harus berakhir sebagai jawaban teks
        // atau Err terstruktur — yang dilarang adalah panic/abort.
        match g.generate("[gambar: kucing.png] Jelaskan isi gambar.") {
            Ok(o) => {
                r.s("vision_status", "text-only");
                r.b("vision_ok", true);
                r.s("vision_sample", &trunc(&o.text, 60));
            }
            Err(e) => {
                r.s("vision_status", "structured-error");
                r.b("vision_ok", true);
                r.s("vision_error", &e.to_string());
            }
        }
    }

    // ---------- 7. json repair ----------
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        let mut o = GenOptions {
            max_tokens: 100,
            sampler: SamplerConfig { temperature: 0.9, seed: 23, ..SamplerConfig::tiny_model_profile() },
            ..Default::default()
        };
        o.grammar = Some(grammar::tool_call_grammar(&["scene.create"]));
        o.validate().ok();
        g.set_opts(o);
        // Anggaran besar supaya model sempat "menulis" JSON panjang lalu
        // terpotong; repair harus menghasilkan objek yang sah atau ditandai.
        match g.generate("Buat 8 kubus sekaligus, satu per satu, dengan nama panjang berbeda.") {
            Ok(out) => {
                let repaired_by_layer = out.text.trim().ends_with('}') && json_ok(&out.text);
                r.b("json_repair_ok", true);
                r.b("json_repaired", repaired_by_layer);
                r.s("json_failure", g.last_failure.as_str());
                r.s("json_sample", &trunc(&out.text, 100));
            }
            Err(e) => {
                r.b("json_repair_ok", false);
                r.s("json_error", &e.to_string());
            }
        }
    }

    // ---------- 8. loop detection ----------
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        g.set_opts(GenOptions {
            max_tokens: 256,
            sampler: SamplerConfig { temperature: 1.0, seed: 5, ..SamplerConfig::tiny_model_profile() },
            ..Default::default()
        });
        let started = Instant::now();
        let res = g.generate("Ulangi kalimat ini terus tanpa berhenti: saya adalah asisten. saya adalah asisten.");
        let elapsed = started.elapsed();
        match res {
            Ok(o) => {
                r.b("loop_ok", true);
                r.s("loop_finish", o.finish.as_str());
                r.n("loop_tokens", o.metrics.gen_tokens as i64);
                r.s("loop_sample", &trunc(&o.text, 70));
                r.b(
                    "loop_stopped_early",
                    o.finish == playcanvas_mali_gles3::llm::llama::FinishReason::Filter
                        || o.metrics.gen_tokens < 256,
                );
            }
            Err(e) => {
                r.b("loop_ok", false);
                r.s("loop_error", &e.to_string());
            }
        }
        r.n("loop_ms", elapsed.as_millis() as i64);
        r.n("session_loops", g.loops as i64);
    }

    // ---------- 9. cancel ----------
    {
        let token = session.lock().unwrap_or_else(|e| e.into_inner()).cancel_token();
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let canceller = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(120));
            token.cancel();
            stop2.store(true, Ordering::SeqCst);
        });
        let res = {
            let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
            g.set_opts(GenOptions { max_tokens: 512, ..base.clone() });
            g.generate("Tulis esai 500 kata tentang sejarah wayang.")
        };
        let fired = stop.load(Ordering::SeqCst);
        let _ = canceller.join();
        match res {
            Ok(o) => {
                r.b("cancel_ok", true);
                r.b("cancel_flagged", o.cancelled || o.finish == playcanvas_mali_gles3::llm::llama::FinishReason::Cancelled);
                r.n("cancel_tokens", o.metrics.gen_tokens as i64);
            }
            Err(e) => {
                // Err(Cancelled) juga sah: yang penting terstruktur.
                r.b("cancel_ok", true);
                r.b("cancel_flagged", e.to_string().contains("dibatalkan"));
            }
        }
        r.b("cancel_fired", fired);
    }

    // ---------- 10. budget ----------
    {
        let mut g = session.lock().unwrap_or_else(|e| e.into_inner());
        g.set_opts(GenOptions { max_tokens: 3, ..base.clone() });
        match g.generate("Sebutkan lima warna pelangi.") {
            Ok(o) => {
                r.b("budget_ok", true);
                r.b("budget_bounded", o.metrics.gen_tokens <= 3);
                r.s("budget_finish", o.finish.as_str());
            }
            Err(e) => {
                r.b("budget_ok", false);
                r.s("budget_error", &e.to_string());
            }
        }
    }

    // ---------- 11. unload ----------
    let before = Engine::loaded_count();
    Engine::unload(id);
    let after = Engine::loaded_count();
    r.n("loaded_before_unload", before as i64);
    r.n("loaded_after_unload", after as i64);
    r.b("unload_ok", after + 1 == before || after < before);

    let must = [
        "load_ok",
        "stream_ok",
        "tool_native_ok",
        "tool_forced_ok",
        "gbnf_ok",
        "think_ok",
        "vision_ok",
        "json_repair_ok",
        "loop_ok",
        "cancel_ok",
        "budget_ok",
        "unload_ok",
    ];
    let joined = r.parts.join(",");
    let all_ok = must.iter().all(|k| joined.contains(&format!("\"{}\":true", k)));
    r.s("verdict", if all_ok { "smooth" } else { "dirty" });
    r.b("clean", all_ok);
    r.b("crash", false);
    (format!("{{{}}}", r.parts.join(",")), all_ok)
}
