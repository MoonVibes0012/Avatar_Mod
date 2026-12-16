use playcanvas_mali_gles3::llm::llama::{context::LlamaContext, context::RuntimeConfig};
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let path = &args[0];
    let text = args.get(1).cloned().unwrap_or_else(|| "Halo!".to_string());
    let ctx = LlamaContext::load(path, RuntimeConfig::default()).expect("load");
    // (probe manual; dijalankan hanya saat diagnosis tokenizer)
    let toks = ctx.tokenize(&text).unwrap_or_default();
    println!("text={:?} tokens={} -> {:?}", text, toks.len(), toks.iter().take(12).copied().collect::<Vec<i32>>());
    let rendered = ctx.chat_template("You are helpful.", &text).unwrap_or_default();
    println!("rendered_len={} rendered={:?}", rendered.len(), rendered.chars().take(90).collect::<String>());
    let rt2 = ctx.tokenize(&rendered).unwrap_or_default();
    let head: Vec<i32> = rt2.iter().take(12).copied().collect();
    println!("rendered tokens={} -> {:?}", rt2.len(), head);
}
