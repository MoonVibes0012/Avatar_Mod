use playcanvas_mali_gles3::llm::llama::*;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let model = &a[1];
    let max: u32 = a[2].parse().unwrap();
    let cfg = RuntimeConfig { n_ctx: 256, n_threads: 2, n_threads_batch: 2, ..Default::default() };
    let opts = GenOptions { max_tokens: max, grammar: Some(grammar::json_object_grammar().to_string()), ..Default::default() };
    let id = Engine::load(model, cfg, opts).expect("load");
    let s = Engine::session(id).unwrap();
    let mut g = s.lock().unwrap();
    eprintln!("== max={}", max);
    match g.generate("Output JSON:") {
        Ok(o) => eprintln!("OK {:?}", o.text),
        Err(e) => eprintln!("ERR {}", e),
    }
}
