//! Benchmark Flash Attention ON vs OFF untuk satu model.
//!
//! `llama-bench` tidak ikut dibangun di mesin 2 core ini (target `common`
//! butuh waktu puluhan menit), jadi jalur yang sama diukur lewat API publik
//! `llm::llama` — angka yang dilaporkan justru berasal dari kode yang benar
//! benar dipakai APK.
use playcanvas_mali_gles3::llm::llama::{
    context::RuntimeConfig, session::Session, streaming::GenOptions, sampling::SamplerConfig,
};
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let path = args.first().cloned().unwrap_or_default();
    if path.is_empty() {
        eprintln!("pakai: fa_bench <model.gguf>");
        return;
    }
    let prompt = "Tulis satu paragraf pendek tentang kucing.";
    for (label, fa) in [("off", false), ("on", true)] {
        let rt = RuntimeConfig { flash_attn: fa, n_threads: 2, n_threads_batch: 2, n_ctx: 512, ..Default::default() };
        let t0 = Instant::now();
        let mut s = match Session::open(&path, rt, GenOptions::default()) {
            Ok(s) => s,
            Err(e) => {
                println!("{{\"fa\":\"{}\",\"error\":\"{}\"}}", label, e);
                continue;
            }
        };
        let load_ms = t0.elapsed().as_millis();
        // Pemanasan: token pertama membayar alokasi graph.
        let _ = s.generate("Halo");
        let opts = GenOptions {
            max_tokens: 48,
            sampler: SamplerConfig { temperature: 0.0, seed: 7, ..SamplerConfig::tiny_model_profile() },
            ..Default::default()
        };
        s.set_opts(opts);
        let t1 = Instant::now();
        let out = s.generate(prompt);
        let ms = t1.elapsed().as_millis().max(1);
        match out {
            Ok(o) => {
                let n = o.metrics.gen_tokens.max(1);
                let gps = o.metrics.gen_tps() as f64;
                println!(
                    "{{\"fa\":\"{}\",\"load_ms\":{},\"gen_tokens\":{},\"ms\":{},\"gen_tps\":{:.1},\"prompt_tps\":{:.1},\"ttft_ms\":{:.0}}}",
                    label,
                    load_ms,
                    n,
                    ms,
                    gps,
                    o.metrics.prompt_tps(),
                    o.metrics.ttft_us as f64 / 1000.0
                );
            }
            Err(e) => println!("{{\"fa\":\"{}\",\"error\":\"{}\"}}", label, e),
        }
    }
}
