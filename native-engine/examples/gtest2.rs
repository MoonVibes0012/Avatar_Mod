use playcanvas_mali_gles3::llm::llama::*;
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let model = &args[1];
    let kind = args.get(2).map(|s| s.as_str()).unwrap_or("json");
    let g = if kind == "json" {
        grammar::json_object_grammar().to_string()
    } else {
        grammar::tool_call_grammar(&["scene.create"])
    };
    println!("grammar kind={} len={}", kind, g.len());
    let cfg = RuntimeConfig { n_ctx: 256, n_threads: 2, n_threads_batch: 2, ..Default::default() };
    let opts = GenOptions { max_tokens: 48, grammar: Some(g), sampler: SamplerConfig { temperature: 0.8, ..Default::default() }, ..Default::default() };
    let id = Engine::load(model, cfg, opts).expect("load");
    let s = Engine::session(id).unwrap();
    let mut g2 = s.lock().unwrap();
    match g2.generate("Output JSON:") {
        Ok(o) => println!("OK tokens={} text={:?}", o.metrics.gen_tokens, o.text),
        Err(e) => println!("ERR {}", e),
    }
}
