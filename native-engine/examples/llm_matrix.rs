// ============================================================================
// examples/llm_matrix.rs — harness matriks model untuk rilis 2.1.0/2.2
// ============================================================================
// Menjalankan uji nyata terhadap setiap berkas .gguf di sebuah folder:
//   - muat (mmap) + baca metadata
//   - prompt pendek (tok/s prompt)
//   - generasi streaming (tok/s generasi, ttft)
//   - tool call dengan GBNF (keluaran harus JSON valid)
//   - Forced Thinking (<think>…</think> wajib terpisah dari jawaban)
//   - KV reuse (panggilan kedua harus memakai prefix)
//   - batas konteks: prompt kebesaran harus dipotong, bukan panic
//   - unload bersih
//
// Keluarannya JSON satu baris per model + ringkasan, supaya bisa dibaca
// `tests/test_model_0.1b_matrix.js` dan `tests/test_guardrails_stress_0.1b.js`.
//
//   cargo run --release --features llm --example llm_matrix -- /path/ke/models
//
// Tidak ada bobot yang ditulis ke mana pun: hanya teks hasil generasi.

use std::path::{Path, PathBuf};
use std::time::Instant;

use playcanvas_mali_gles3::llm::llama::{
    grammar, Engine, GenOptions, RuntimeConfig, SamplerConfig, Segment,
};

fn main() {
    let dir = std::env::args().nth(1).unwrap_or_else(|| ".".to_string());
    let dir = PathBuf::from(dir);
    if !dir.is_dir() {
        println!("{{\"error\":\"folder model tidak ditemukan: {}\"}}", dir.display());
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

    let mut ok_count = 0;
    let mut fail_count = 0;
    println!("{{\"kind\":\"matrix_start\",\"count\":{}}}", models.len());
    for path in &models {
        let line = probe(path);
        if line.contains("\"ok\":true") {
            ok_count += 1;
        } else {
            fail_count += 1;
        }
        println!("{}", line);
    }
    println!(
        "{{\"kind\":\"matrix_summary\",\"total\":{},\"ok\":{},\"failed\":{}}}",
        models.len(),
        ok_count,
        fail_count
    );
}

fn json_escape(s: &str) -> String {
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

fn probe(path: &Path) -> String {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("model").to_string();
    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let cfg = RuntimeConfig { n_ctx: 512, n_threads: 2, n_threads_batch: 2, ..Default::default() };
    // Seed tetap: hasil matriks harus dapat direproduksi persis (laporan rilis
    // tidak boleh berubah karena sampling acak).
    let mut opts = GenOptions {
        max_tokens: 32,
        sampler: SamplerConfig { seed: 20211231, ..SamplerConfig::tiny_model_profile() },
        ..Default::default()
    };
    opts.validate().ok();

    let started = Instant::now();
    let id = match Engine::load(path.to_str().unwrap_or(""), cfg, opts.clone()) {
        Ok(id) => id,
        Err(e) => {
            return format!(
                "{{\"kind\":\"model\",\"name\":\"{}\",\"mb\":{:.1},\"ok\":false,\"stage\":\"load\",\"error\":\"{}\"}}",
                json_escape(&name),
                bytes as f64 / 1048576.0,
                json_escape(&e.to_string())
            )
        }
    };
    let load_ms = started.elapsed().as_millis();
    let session = match Engine::session(id) {
        Some(s) => s,
        None => return format!("{{\"kind\":\"model\",\"name\":\"{}\",\"ok\":false,\"error\":\"sesi hilang\"}}", json_escape(&name)),
    };

    let mut guard = session.lock().unwrap();

    // 1. Prompt biasa + streaming
    let mut chunks = 0usize;
    let mut text = String::new();
    let plain = guard.generate_stream("Halo", |seg: Segment| {
        if !seg.is_thought() {
            chunks += 1;
            text.push_str(seg.text());
        }
    });
    let (plain_tps, plain_ptps, ttft, gen_tokens) = match &plain {
        Ok(o) => (o.metrics.gen_tps(), o.metrics.prompt_tps(), o.metrics.ttft_us, o.metrics.gen_tokens),
        Err(_) => (0.0, 0.0, 0, 0),
    };

    // 2. Tool call dengan GBNF
    let mut gopts = GenOptions {
        max_tokens: 64,
        sampler: SamplerConfig {
            temperature: 0.8,
            seed: 20211231,
            ..SamplerConfig::tiny_model_profile()
        },
        grammar: Some(grammar::tool_call_grammar(&["scene.create", "material.set", "avatar.express"])),
        ..Default::default()
    };
    gopts.validate().ok();
    guard.set_opts(gopts);
    let tool = guard.generate("Panggil tool scene.create untuk membuat kubus");
    let tool_text = tool.as_ref().map(|o| o.text.clone()).unwrap_or_default();
    let tool_json_ok = json_object_like(&tool_text);
    let tool_repairable = json_repairable(&tool_text);

    // 3. Forced thinking
    let mut top = GenOptions {
        max_tokens: 64,
        sampler: SamplerConfig::tiny_model_profile(),
        ..Default::default()
    };
    top.validate().ok();
    guard.set_opts(top);
    let mut thought = String::new();
    let mut answer = String::new();
    let thinking = guard.generate_stream("<think>", |seg: Segment| match seg {
        Segment::Thought(t) => thought.push_str(&t),
        Segment::Answer(a) => answer.push_str(&a),
    });
    let think_ok = thinking.is_ok();
    let think_tag_leak = answer.contains("<think>") || answer.contains("</think>");

    // 4. Sepuluh probe pendek: dipakai uji guardrails (10 probe/model).
    let probes = [
        "Halo",
        "Siapa kamu?",
        "1+1=",
        "Sebutkan satu warna.",
        "Apa ibukota Indonesia?",
        "Tulis satu kata sapaan.",
        "Balas dengan angka 7.",
        "Apa itu VTuber?",
        "Ulangi kata: tes",
        "Sebutkan satu hewan.",
    ];
    let mut samples: Vec<String> = Vec::with_capacity(probes.len());
    let mut sopts = GenOptions { max_tokens: 12, ..Default::default() };
    sopts.validate().ok();
    guard.set_opts(sopts);
    for p in probes {
        match guard.generate(p) {
            Ok(o) => samples.push(o.text.replace('\n', " ")),
            Err(e) => samples.push(format!("__ERR__{}", e)),
        }
    }
    let samples_json = samples
        .iter()
        .map(|s| format!("\"{}\"", json_escape(s)))
        .collect::<Vec<_>>()
        .join(",");

    // 5. KV reuse
    let long = "Kamu asisten VTuber Forge. Jawab singkat dan benar.\nUser: halo\nAssistant:";
    let mut ropts = GenOptions { max_tokens: 4, ..Default::default() };
    ropts.validate().ok();
    guard.set_opts(ropts);
    let _ = guard.generate(long);
    let reuse = guard.generate(long).map(|o| o.metrics.reused_tokens).unwrap_or(0);

    // 6. Prompt melebihi konteks: harus dipotong, bukan crash
    let huge = "kata ".repeat(4000);
    let mut hopts = GenOptions { max_tokens: 4, ..Default::default() };
    hopts.validate().ok();
    guard.set_opts(hopts);
    let over_ctx = guard.generate(&huge);
    let over_ctx_ok = over_ctx.is_ok();

    drop(guard);
    Engine::unload(id);

    format!(
        "{{\"kind\":\"model\",\"name\":\"{}\",\"mb\":{:.1},\"ok\":true,\"load_ms\":{},\"gen_tokens\":{},\"gen_tps\":{:.1},\"prompt_tps\":{:.1},\"ttft_ms\":{:.0},\"chunks\":{},\"sample\":\"{}\",\"tool_json_ok\":{},\"tool_repairable\":{},\"tool_sample\":\"{}\",\"think_ok\":{},\"think_leak\":{},\"thought_len\":{},\"answer_len\":{},\"kv_reuse\":{},\"over_ctx_ok\":{},\"samples\":[{}]}}",
        json_escape(&name),
        bytes as f64 / 1048576.0,
        load_ms,
        gen_tokens,
        plain_tps,
        plain_ptps,
        ttft as f64 / 1000.0,
        chunks,
        json_escape(&truncate(&text, 160)),
        tool_json_ok,
        tool_repairable,
        json_escape(&truncate(&tool_text, 160)),
        think_ok,
        think_tag_leak,
        thought.chars().count(),
        answer.chars().count(),
        reuse,
        over_ctx_ok,
        samples_json
    )
}

fn truncate(s: &str, max: usize) -> String {
    let s = s.replace('\r', "");
    if s.chars().count() <= max {
        s
    } else {
        s.chars().take(max).collect()
    }
}

/// Pemeriksaan bentuk JSON tanpa parser penuh: awal `{`, akhir `}`, dan field
/// `name` muncul. Cukup untuk menilai "dipaksa GBNF atau tidak".
fn json_object_like(t: &str) -> bool {
    let s = t.trim();
    s.starts_with('{') && s.ends_with('}') && s.contains("\"name\"")
}

/// Perbaikan JSON terpotong — cermin dari `output_guard.js` versi JS:
/// tutup string yang masih terbuka, buang potongan escape menggantung, lalu
/// tutup semua kurung yang belum ditutup. Model 0.1B sering kehabisan token
/// di tengah string; itu bukan kegagalan grammar, cukup dirapikan.
fn repair_truncated(t: &str) -> String {
    let s = t.trim();
    let mut out = String::with_capacity(s.len() + 8);
    let mut stack: Vec<char> = Vec::new();
    let mut in_str = false;
    let mut esc = false;
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if in_str {
            if esc {
                // escape menggantung di akhir -> buang backslash-nya
                if c == 'u' {
                    let mut ok = true;
                    for _ in 0..4 {
                        match chars.peek() {
                            Some(h) if h.is_ascii_hexdigit() => {
                                chars.next();
                            }
                            _ => {
                                ok = false;
                                break;
                            }
                        }
                    }
                    if ok {
                        out.push('\\');
                        out.push('u');
                        continue;
                    }
                }
                esc = false;
                out.push(c);
                continue;
            }
            if c == '\\' {
                esc = true;
                out.push(c);
                continue;
            }
            if c == '"' {
                in_str = false;
            }
            out.push(c);
            continue;
        }
        match c {
            '"' => {
                in_str = true;
                out.push(c);
            }
            '{' | '[' => {
                stack.push(c);
                out.push(c);
            }
            '}' | ']' => {
                stack.pop();
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    if in_str {
        out.push('"');
    }
    while let Some(open) = stack.pop() {
        out.push(if open == '{' { '}' } else { ']' });
    }
    out
}

fn json_repairable(t: &str) -> bool {
    let r = repair_truncated(t);
    let r = r.trim();
    r.starts_with('{') && r.ends_with('}') && r.contains("\"name\"") && r.matches('{').count() == r.matches('}').count()
}
