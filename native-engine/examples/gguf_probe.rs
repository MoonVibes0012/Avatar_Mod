use playcanvas_mali_gles3::llm::gguf::GgufModel;
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let m = GgufModel::open(std::path::Path::new(&args[1])).expect("gagal baca");
    println!("arch={} quant={} version={} tensors={} blocks={:?} emb={:?} params={} file_mb={:.1}",
        m.arch(), m.quant_label(), m.version, m.tensors.len(), m.block_count(), m.embedding_length(),
        m.param_estimate(), m.file_size as f64/1048576.0);
    println!("validate={:?}", m.validate_layout());
}
