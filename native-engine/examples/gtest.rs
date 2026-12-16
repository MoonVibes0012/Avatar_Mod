fn main() {
    println!("{}", playcanvas_mali_gles3::llm::llama::grammar::tool_call_grammar(&["a.b","c.d"]));
    println!("---JSON---");
    println!("{}", playcanvas_mali_gles3::llm::llama::grammar::json_object_grammar());
}
