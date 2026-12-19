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


// ---------------------------------------------------------------------------
// Cache grammar + ekstraksi JSON yang toleran
// ---------------------------------------------------------------------------
// Membangun ulang GBNF untuk setiap request adalah pemborosan yang terukur:
// `tool_call_grammar` menyusun ~1,5 KB string dan menyalin tabel JSON resmi
// setiap kali model dipanggil. Pada model kecil yang dipanggil 10× dalam satu
// percakapan, itu 15 KB alokasi per percakapan hanya untuk teks yang isinya
// sama persis. Cache di bawah menyimpan hasil per-kunci (daftar nama tool).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// FNV-1a 64-bit: cukup untuk kunci cache, tidak untuk kriptografi.
pub fn schema_key(tool_names: &[&str]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for name in tool_names {
        for b in name.trim().as_bytes() {
            h ^= *b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        // pemisah supaya ["ab","c"] != ["a","bc"]
        h ^= 0x1f;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Cache grammar per skema tool. Aman dipakai lintas thread (Mutex) dan
/// dibatasi jumlah entri supaya aplikasi yang mengganti skema terus-menerus
/// tidak tumbuh tanpa batas.
pub struct GrammarCache {
    map: Mutex<HashMap<u64, String>>,
    limit: usize,
}

impl GrammarCache {
    pub fn new(limit: usize) -> Self {
        Self { map: Mutex::new(HashMap::new()), limit: limit.max(1) }
    }

    pub fn get_or_build<F>(&self, key: u64, build: F) -> String
    where
        F: FnOnce() -> String,
    {
        {
            let guard = self.map.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(g) = guard.get(&key) {
                return g.clone();
            }
        }
        let built = build();
        let mut guard = self.map.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= self.limit {
            // Buang satu entri sembarang: skema tool jarang berubah, jadi
            // kebijakan ini cukup dan tidak butuh clock/LRU.
            if let Some(k) = guard.keys().next().copied() {
                guard.remove(&k);
            }
        }
        guard.insert(key, built.clone());
        built
    }

    pub fn len(&self) -> usize {
        self.map.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn clear(&self) {
        self.map.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

fn tool_cache() -> &'static GrammarCache {
    static CACHE: OnceLock<GrammarCache> = OnceLock::new();
    CACHE.get_or_init(|| GrammarCache::new(32))
}

/// `tool_call_grammar` dengan cache global. Dipakai jalur produksi; versi
/// tanpa cache tetap tersedia untuk uji dan untuk skema sekali pakai.
pub fn tool_call_grammar_cached(tool_names: &[&str]) -> String {
    let key = schema_key(tool_names);
    tool_cache().get_or_build(key, || tool_call_grammar(tool_names))
}

pub fn cache_stats() -> (usize, usize) {
    (tool_cache().len(), 32)
}

/// Ambil objek JSON pertama yang seimbang dari teks bebas.
///
/// Model kecil sering menulis "Ini hasilnya: ```json {…} ``` semoga membantu".
/// `repair_json` bisa memperbaiki isi, tetapi ia butuh string yang dimulai dari
/// `{`. Fungsi ini mencari awal objek dengan menghormati string & escape,
/// sehingga `{"a":"}"}` tidak berakhir terlalu awal — kesalahan klasik yang
/// membuat tool call sah ditolak.
pub fn extract_json(text: &str) -> Option<String> {
    let bytes: Vec<char> = text.chars().collect();
    let mut start: Option<usize> = None;
    let mut depth = 0i32;
    let mut in_str = false;
    let mut esc = false;

    for (i, c) in bytes.iter().enumerate() {
        let c = *c;
        if start.is_none() {
            if c == '{' {
                start = Some(i);
                depth = 1;
                in_str = false;
                esc = false;
            }
            continue;
        }
        if in_str {
            if esc {
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match c {
            '"' => in_str = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    let s: String = bytes[start.unwrap()..=i].iter().collect();
                    return Some(s);
                }
            }
            _ => {}
        }
    }
    None
}

/// Apakah teks mengandung tool call yang bisa dipulihkan? Dipakai hardening
/// untuk memutuskan "coba repair" vs "fallback NLU" tanpa memanggil parser dua
/// kali.
pub fn looks_repairable(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return false;
    }
    if extract_json(t).is_some() {
        return true;
    }
    // Objek terpotong: ada `{` dan `"name"` tetapi belum tertutup.
    t.contains('{') && (t.contains("\"name\"") || t.contains("'name'")) && t.contains(':')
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

    // --------------------------------------------------------- cache & ekstraksi

    #[test]
    fn schema_key_separates_names() {
        assert_ne!(schema_key(&["ab", "c"]), schema_key(&["a", "bc"]));
        assert_eq!(schema_key(&["box", "sphere"]), schema_key(&["box", "sphere"]));
        // urutan berpengaruh: skema adalah daftar, bukan himpunan
        assert_ne!(schema_key(&["box", "sphere"]), schema_key(&["sphere", "box"]));
    }

    #[test]
    fn cache_builds_once_and_returns_identical_grammar() {
        let c = GrammarCache::new(4);
        let mut built = 0;
        let a = c.get_or_build(7, || { built += 1; "root ::= \"a\"".to_string() });
        let b = c.get_or_build(7, || { built += 1; "root ::= \"b\"".to_string() });
        assert_eq!(built, 1, "pembangun dipanggil lebih dari sekali");
        assert_eq!(a, b, "entri cache harus identik");
        assert_eq!(c.len(), 1);
        let _ = c.get_or_build(8, || "root ::= \"c\"".to_string());
        assert_eq!(c.len(), 2);
        c.clear();
        assert!(c.is_empty());
    }

    #[test]
    fn cache_is_bounded() {
        let c = GrammarCache::new(2);
        for k in 0..10 {
            c.get_or_build(k, || format!("root ::= \"{}\"", k));
        }
        assert!(c.len() <= 2, "cache tumbuh tanpa batas: {}", c.len());
    }

    #[test]
    fn cached_tool_grammar_is_valid_and_stable() {
        let names = ["scene.create", "material.set"];
        let g1 = tool_call_grammar_cached(&names);
        let g2 = tool_call_grammar_cached(&names);
        assert_eq!(g1, g2);
        validate(&g1).expect("grammar cache harus tetap valid");
        assert!(g1.contains("scene.create"));
        let (used, limit) = cache_stats();
        assert!(used <= limit);
    }

    #[test]
    fn extract_json_ignores_braces_inside_strings() {
        let text = "Ini hasilnya: {\"name\":\"a\",\"arguments\":{\"note\":\"pakai } dan {\"}} selesai.";
        let got = extract_json(text).expect("objek harus ditemukan");
        assert_eq!(got, "{\"name\":\"a\",\"arguments\":{\"note\":\"pakai } dan {\"}}");
        assert!(extract_json("tak ada json di sini").is_none());
        assert!(extract_json("{\"a\":1").is_none(), "objek terpotong tidak boleh dianggap utuh");
    }

    #[test]
    fn extract_json_handles_escaped_quotes() {
        let text = r#"prefix {"name":"x","arguments":{"s":"a\"b"}} suffix"#;
        let got = extract_json(text).expect("harus menemukan objek");
        assert!(got.ends_with("}}"));
        assert!(got.contains("a\\\"b"));
    }

    #[test]
    fn looks_repairable_separates_truncated_from_garbage() {
        assert!(looks_repairable("{\"name\":\"scene.create\",\"arguments\":{"));
        assert!(looks_repairable("```json\n{\"name\":\"a\"}\n```"));
        assert!(!looks_repairable("maaf saya tidak bisa"));
        assert!(!looks_repairable("   "));
    }
}
