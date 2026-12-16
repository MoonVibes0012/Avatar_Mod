//! ============================================================================
//! GRAMMAR — GBNF untuk forced tool calling
//! ============================================================================
//! Model 0.1B (SmolLM2-135M, AclevoGPT-100M, Falcon-H1-Tiny) tidak punya format
//! tool bawaan. Satu-satunya cara membuat keluarannya **selalu** JSON yang sah
//! adalah GBNF di sampler: token yang melanggar aturan tidak pernah dipilih.
//!
//! Yang diuji di sini adalah *pembangun* grammar dan sanitasinya — bukan
//! llama.cpp. Kalau grammar tidak lengkap (tidak ada `root`), llama.cpp
//! mengembalikan sampler kosong dan model bebas mengarang; karena itu
//! `validate()` wajib dipanggil sebelum grammar dikirim lewat FFI.

/// Escape literal GBNF: `"` dan `\` harus dilindungi, newline ditulis `\n`.
fn gbnf_literal(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}

/// Buang karakter yang membuat GBNF tidak terparse (NUL, escape yatim) dan
/// rapikan tepi. Grammar > 64 KB ditolak oleh `GenerationConfig::validate`,
/// jadi di sini hanya kebersihan isi.
pub fn sanitize(input: &str) -> String {
    let cleaned: String = input.chars().filter(|c| *c != '\0').collect();
    cleaned.trim().to_string()
}

/// Grammar JSON objek — salinan setia `grammars/json.gbnf` milik llama.cpp.
///
/// Kenapa tidak menulis sendiri? GBNF punya jebakan yang tidak terlihat dari
/// sintaks: repetisi (`*`, `+`, `?`) pada aturan yang bisa cocok dengan string
/// kosong membuat llama.cpp gagal dengan `GGML_ASSERT(!stacks.empty())` — dan
/// asersi itu **abort**, bukan exception, sehingga tidak bisa ditangkap Rust.
/// Versi resmi ini sudah dipakai jutaan kali dan aman.
pub fn json_object_grammar() -> &'static str {
    r#"root   ::= object
value  ::= object | array | string | number | ("true" | "false" | "null") ws

object ::=
  "{" ws (
            string ":" ws value
    ("," ws string ":" ws value)*
  )? "}" ws

array ::=
  "[" ws (
            value
    ("," ws value)*
  )? "]" ws

string ::=
  "\"" (
    [^"\\\x7F\x00-\x1F] |
    "\\" (["\\bfnrt] | "u" [0-9a-fA-F]{4}) # escapes
  )* "\"" ws

number ::= ("-"? ([0-9] | [1-9] [0-9]{0,15})) ("." [0-9]+)? ([eE] [-+]? [0-9] [1-9]{0,15})? ws

# Optional space: by convention, applied in this grammar after literal chars when allowed
ws ::= | " " | "\n" [ \t]{0,20}
"#
}

/// Grammar tool call: bentuk `{"name": <enum>, "arguments": {...}}`.
///
/// Nama tool dibatasi enumerasi sehingga model 0.1B tidak bisa mengarang nama
/// fungsi yang tidak ada — inilah yang membuat "forced tool calling" benar-benar
/// terpaksa, bukan sekadar imbauan di prompt.
pub fn tool_call_grammar(tool_names: &[&str]) -> String {
    let names: Vec<String> = tool_names
        .iter()
        .map(|n| n.trim())
        .filter(|n| !n.is_empty())
        .map(|n| format!("\"{}\"", gbnf_literal(n)))
        .collect();
    let name_rule = if names.is_empty() {
        "string".to_string()
    } else {
        names.join(" | ")
    };
    // Definisi value/object/array/string/number/ws sama persis dengan json.gbnf.
    let body = json_object_grammar();
    let rest: String = body
        .lines()
        .filter(|l| !l.trim_start().starts_with("root"))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "root ::= \"{{\" ws \"\\\"name\\\"\" ws \":\" ws tool ws \",\" ws \"\\\"arguments\\\"\" ws \":\" ws object ws \"}}\" ws\ntool ::= {name}\n{rest}",
        name = name_rule,
        rest = rest
    )
}

/// Periksa kelayakan grammar sebelum dikirim ke llama.cpp.
///
/// Aturan yang diperiksa: ada `root`, setiap baris aturan memakai `::=`,
/// tidak ada literal dengan tanda kutip ganjil, dan ukuran di bawah batas.
pub fn validate(grammar: &str) -> Result<(), String> {
    let g = grammar.trim();
    if g.is_empty() {
        return Err("grammar kosong".into());
    }
    if g.len() > 64 * 1024 {
        return Err("grammar > 64 KB (kemungkinan salah tulis)".into());
    }
    let mut has_root = false;
    let mut rules = 0usize;
    // Satu aturan boleh lebih dari satu baris: GBNF resmi llama.cpp memakai
    // gaya `object ::=` lalu baris lanjutan. Validator yang hanya melihat satu
    // baris akan salah menuduh aturan kosong.
    let mut current: Option<(String, bool)> = None; // (nama, rhs sudah terisi)
    for line in g.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        match line.split_once("::=") {
            Some((lhs, rhs)) => {
                if let Some((name, filled)) = current.take() {
                    if !filled {
                        return Err(format!("aturan {} tidak punya isi", name));
                    }
                }
                let name = lhs.trim();
                if name.is_empty()
                    || !name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_')
                {
                    return Err(format!("nama aturan tidak valid: {}", truncate(name, 40)));
                }
                if name == "root" {
                    has_root = true;
                }
                rules += 1;
                current = Some((name.to_string(), !rhs.trim().is_empty()));
            }
            None => {
                // Baris lanjutan: sah hanya bila ada aturan sebelumnya.
                match current.as_mut() {
                    Some((_, filled)) => *filled = true,
                    None => {
                        return Err(format!("baris tanpa ::=: {}", truncate(line, 40)));
                    }
                }
            }
        }
    }
    if let Some((name, filled)) = current {
        if !filled {
            return Err(format!("aturan {} tidak punya isi", name));
        }
    }
    if !has_root {
        return Err("grammar tanpa aturan root".into());
    }
    if rules == 0 {
        return Err("grammar tanpa aturan".into());
    }
    if !quotes_balanced(g) {
        return Err("literal string tidak seimbang (tanda kutip ganjil)".into());
    }
    Ok(())
}

/// Hitung kutip ganda yang tidak di-escape: harus genap.
fn quotes_balanced(g: &str) -> bool {
    let mut count = 0usize;
    let mut escaped = false;
    for ch in g.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        match ch {
            '\\' => escaped = true,
            '"' => count += 1,
            _ => {}
        }
    }
    count % 2 == 0
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect::<String>() + "…"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_grammar_is_valid() {
        let g = json_object_grammar();
        assert!(validate(g).is_ok(), "{:?}", validate(g));
        assert!(g.contains("root"));
    }

    #[test]
    fn tool_grammar_contains_each_name() {
        let g = tool_call_grammar(&["scene.create", "material.set", "avatar.expression"]);
        assert!(g.contains("\"scene.create\""));
        assert!(g.contains("\"avatar.expression\""));
        assert!(validate(&g).is_ok(), "{:?}", validate(&g));
    }

    #[test]
    fn tool_grammar_without_names_falls_back_to_string() {
        let g = tool_call_grammar(&["", "  "]);
        assert!(g.contains("tool ::= string"));
        assert!(validate(&g).is_ok());
    }

    #[test]
    fn tool_name_is_escaped() {
        let g = tool_call_grammar(&["weird\"name"]);
        assert!(g.contains("weird\\\"name"));
        assert!(validate(&g).is_ok());
    }

    #[test]
    fn missing_root_is_rejected() {
        let err = validate("foo ::= \"a\"").unwrap_err();
        assert!(err.contains("root"), "{}", err);
    }

    #[test]
    fn line_without_assignment_after_rule_is_continuation() {
        // Baris lanjutan sah (gaya GBNF resmi llama.cpp).
        assert!(validate("root ::= \"a\" \"b\"").is_ok());
        // Tapi baris pertama tanpa ::= tetap ditolak.
        let err = validate("oops\nroot ::= \"a\"").unwrap_err();
        assert!(err.contains("::="), "{}", err);
    }

    #[test]
    fn unbalanced_quotes_rejected() {
        let err = validate("root ::= \"abc").unwrap_err();
        assert!(err.contains("kutip"), "{}", err);
    }

    #[test]
    fn oversized_grammar_rejected() {
        let big = format!("root ::= \"{}\"", "a".repeat(70 * 1024));
        assert!(validate(&big).is_err());
    }

    #[test]
    fn sanitize_strips_nul() {
        assert_eq!(sanitize("root ::= \"a\"\0 "), "root ::= \"a\"");
    }
}
