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


// ===========================================================================
// GBNF BUILDER GENERIK DARI JSON SCHEMA
// ===========================================================================
// Versi sebelumnya hanya mengenal satu bentuk tool call (`name` + `arguments`
// bebas). Itu cukup untuk `scene.create`, tetapi gagal untuk tool yang punya
// argumen berskema — model 0.1B lalu mengisi `"segments": "tiga"` padahal yang
// diminta bilangan, dan harness harus memperbaikinya setelah fakta.
//
// Di bawah ini pembangun yang menurunkan aturan GBNF langsung dari JSON Schema:
// required/enum/const/array/objek bersarang/anyOf/oneOf/additionalProperties.
// Semua keputusan bentuk keluarannya dibuat di sini, bukan di prompt, sehingga
// model **tidak bisa** menghasilkan bentuk yang salah.
//
// Batas yang disengaja (didokumentasikan, bukan disembunyikan):
//   * `pattern` (regex) tidak diterjemahkan ke GBNF — nilainya diterima sebagai
//     string bebas. GBNF tidak punya konstruksi regex, dan meniru subset regex
//     akan menghasilkan aturan yang bisa cocok dengan string kosong (jebakan
//     `GGML_ASSERT(!stacks.empty())` di llama.cpp).
//   * `allOf` diperlakukan sebagai anggota pertama (gabungan schema penuh butuh
//     resolver `$ref`, yang tidak ada di sini).
//   * Properti required diwajibkan **berurutan sesuai deklarasi**; properti
//     opsional boleh muncul dalam urutan apa pun. Urutan tetap dipilih karena
//     model kecil jauh lebih patuh pada bentuk yang deterministik.
//   * Kedalaman dibatasi 8 dan ukuran 64 KB; melewati itu → `Err`, pemanggil
//     memakai grammar objek bebas.

use serde_json::Value;

const SCHEMA_MAX_DEPTH: usize = 8;
const SCHEMA_MAX_BYTES: usize = 62 * 1024;

/// Pembangun state: satu aturan per node, nama unik supaya bersarang aman.
struct SchemaBuilder {
    rules: Vec<(String, String)>,
    next: usize,
    /// true bila salah satu node butuh `additionalProperties` terbuka.
    open_object: bool,
}

impl SchemaBuilder {
    fn new() -> Self {
        Self { rules: Vec::new(), next: 0, open_object: false }
    }

    fn fresh(&mut self, hint: &str) -> String {
        self.next += 1;
        let clean: String = hint
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        let name = format!("r{}_{}", self.next, clean.trim_matches('_'));
        name.trim_end_matches('_').to_string()
    }

    fn push(&mut self, name: &str, rhs: String) {
        self.rules.push((name.to_string(), rhs));
    }

    /// Nama aturan untuk satu nilai schema. Mengembalikan nama aturan yang
    /// sudah didaftarkan (atau `s_str` untuk kasus yang tidak perlu aturan baru).
    fn value(&mut self, v: &Value, depth: usize, hint: &str) -> Result<String, String> {
        if depth > SCHEMA_MAX_DEPTH {
            return Err(format!("schema terlalu dalam (>{} tingkat)", SCHEMA_MAX_DEPTH));
        }
        // `anyOf` / `oneOf` — alternasi. Ini yang membuat tool dengan dua
        // bentuk argumen (mis. `{"box":{...}}` atau `{"sphere":{...}}`) tetap
        // valid tanpa dua grammar berbeda.
        for key in ["anyOf", "oneOf"] {
            if let Some(Value::Array(items)) = v.get(key) {
                if !items.is_empty() {
                    let mut alts = Vec::new();
                    for (i, item) in items.iter().enumerate() {
                        alts.push(self.value(item, depth + 1, &format!("{}_alt{}", hint, i))?);
                    }
                    let name = self.fresh(&format!("{}_any", hint));
                    self.push(&name, alts.join(" | "));
                    return Ok(name);
                }
            }
        }
        if let Some(Value::Array(items)) = v.get("allOf") {
            if let Some(first) = items.first() {
                return self.value(first, depth + 1, hint);
            }
        }
        // `enum` dan `const` mengunci nilai secara literal.
        if let Some(Value::Array(vals)) = v.get("enum") {
            let mut lits: Vec<String> = Vec::new();
            for val in vals {
                match val {
                    Value::String(s) => lits.push(q(s)),
                    Value::Number(n) => lits.push(gbnf_literal(&n.to_string())),
                    Value::Bool(b) => lits.push(gbnf_literal(if *b { "true" } else { "false" })),
                    Value::Null => lits.push("null".to_string()),
                    _ => {}
                }
            }
            lits.dedup();
            if lits.is_empty() {
                return Ok("s_value".to_string());
            }
            let name = self.fresh(&format!("{}_enum", hint));
            self.push(&name, lits.join(" | "));
            return Ok(name);
        }
        if let Some(c) = v.get("const") {
            let lit = match c {
                Value::String(s) => q(s),
                Value::Number(n) => gbnf_literal(&n.to_string()),
                Value::Bool(b) => gbnf_literal(if *b { "true" } else { "false" }),
                _ => "null".to_string(),
            };
            let name = self.fresh(&format!("{}_const", hint));
            self.push(&name, lit);
            return Ok(name);
        }

        let ty = schema_type(v);
        match ty.as_str() {
            "object" => self.object(v, depth, hint),
            "array" => self.array(v, depth, hint),
            "integer" => Ok("s_int".to_string()),
            "number" => Ok("s_num".to_string()),
            "boolean" => Ok("s_bool".to_string()),
            "null" => Ok("s_null".to_string()),
            "string" => {
                // Batas panjang diterjemahkan menjadi repetisi tetap: ini satu-
                // satunya kendala string yang bisa dijamin GBNF.
                if let Some(max) = v.get("maxLength").and_then(|x| x.as_u64()) {
                    let cap = max.min(64) as usize;
                    let name = self.fresh(&format!("{}_strmax{}", hint, cap));
                    self.push(
                        &name,
                        format!("s_strchar{{0,{}}}", cap.min(48)),
                    );
                    return Ok(name);
                }
                Ok("s_str".to_string())
            }
            // Tipe tak dikenal / tidak ditulis: nilai JSON apa pun boleh.
            _ => Ok("s_value".to_string()),
        }
    }

    fn object(&mut self, v: &Value, depth: usize, hint: &str) -> Result<String, String> {
        let props = v.get("properties").and_then(|p| p.as_object());
        let required: Vec<String> = v
            .get("required")
            .and_then(|r| r.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();

        let name = self.fresh(&format!("{}_obj", hint));
        let (props, _) = match props {
            Some(p) if !p.is_empty() => (p.clone(), ()),
            _ => {
                // Objek tanpa properti: pakai bentuk bebas (argumen kosong sah).
                self.push(&name, "\"{}\" s_ws".to_string());
                return Ok(name);
            }
        };

        // Aturan per properti: `"key" ws ":" ws <nilai>`.
        let mut req_parts: Vec<String> = Vec::new();
        let mut opt_parts: Vec<String> = Vec::new();
        for (key, sub) in props.iter() {
            let val_rule = self.value(sub, depth + 1, key)?;
            let key_rule = self.fresh(&format!("{}_k", key));
            self.push(&key_rule, format!("{} s_ws \":\" s_ws {}", q(key), val_rule));
            if required.iter().any(|r| r == key) {
                req_parts.push(key_rule);
            } else {
                opt_parts.push(key_rule);
            }
        }

        // Urutan: required (berurutan) lalu opsional (bebas, boleh nol).
        //
        // Bentuk rantai opsional ditulis `rule ::= | "," ws (alts) rule` —
        // alternatif kosong di KIRI, persis pola `ws ::= | " "` milik
        // json.gbnf resmi. Itu penting: repetisi `*`/`+` pada aturan yang bisa
        // cocok kosong membuat llama.cpp abort lewat GGML_ASSERT, bukan error.
        let mut body = String::from("\"{\" s_ws");
        if !req_parts.is_empty() {
            body.push(' ');
            body.push_str(&req_parts[0]);
            for r in req_parts.iter().skip(1) {
                body.push_str(&format!(" \",\" s_ws {}", r));
            }
        }
        if !opt_parts.is_empty() {
            let alts = opt_parts.join(" | ");
            let opt_rule = self.fresh(&format!("{}_opt", hint));
            self.push(&opt_rule, format!("| \",\" s_ws ( {} ) {}", alts, opt_rule));
            if req_parts.is_empty() {
                // Tanpa required, pasangan pertama tidak didahului koma.
                let first = self.fresh(&format!("{}_optfirst", hint));
                self.push(&first, format!("| ( {} ) {}", alts, opt_rule));
                body.push_str(&format!(" {}", first));
            } else {
                body.push_str(&format!(" {}", opt_rule));
            }
        }
        // additionalProperties: true → izinkan pasangan tak dikenal di akhir.
        let extra_open = match v.get("additionalProperties") {
            Some(Value::Bool(true)) => true,
            Some(Value::Object(_)) => true,
            None => false, // default JSON Schema = true, tapi tool call lebih baik tertutup
            _ => false,
        };
        if extra_open {
            self.open_object = true;
            let extra = self.fresh(&format!("{}_extra", hint));
            self.push(&extra, format!("\",\" s_ws s_str s_ws \":\" s_ws s_value {}", extra));
            body.push_str(&format!("{} ", extra));
        }
        body.push_str(" \"}\" s_ws");
        self.push(&name, body);
        Ok(name)
    }

    fn array(&mut self, v: &Value, depth: usize, hint: &str) -> Result<String, String> {
        let item = v.get("items").cloned().unwrap_or(Value::Null);
        let item_rule = if item.is_null() {
            "s_value".to_string()
        } else {
            self.value(&item, depth + 1, &format!("{}_item", hint))?
        };
        let name = self.fresh(&format!("{}_arr", hint));
        // Bentuk rekursif menghindari `*` pada aturan yang bisa kosong.
        let tail = self.fresh(&format!("{}_arrtail", hint));
        self.push(&tail, format!("\",\" s_ws {} {}", item_rule, tail));
        self.push(
            &name,
            format!("\"[\" s_ws ( {} {} )? \"]\" s_ws", item_rule, tail),
        );
        Ok(name)
    }
}

/// `q("name")` → `"name"` sebagai literal GBNF (kutip sudah di-escape).
fn q(s: &str) -> String {
    format!("\"{}\"", gbnf_literal(s))
}

fn schema_type(v: &Value) -> String {
    match v.get("type") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(|x| x.as_str())
            .find(|s| *s != "null")
            .unwrap_or("string")
            .to_string(),
        _ => {
            // Tipe tidak ditulis: simpulkan dari kata kunci yang ada.
            if v.get("properties").is_some() {
                "object".into()
            } else if v.get("items").is_some() {
                "array".into()
            } else {
                "string".into()
            }
        }
    }
}

/// Aturan dasar bersama. Sengaja memakai prefix `s_` supaya tidak bentrok
/// dengan nama aturan dari `json_object_grammar()`.
fn shared_rules() -> &'static str {
    r#"# Nilai bebas (dipakai additionalProperties): skalar. Objek/array tak dikenal
# sengaja tidak diizinkan — bentuknya tidak diketahui, dan aturan rekursif
# tanpa batas membuat llama.cpp berhenti dengan asersi, bukan error.
s_value ::= s_str | s_num | s_int | ("true" | "false" | "null") s_ws
s_num ::= ("-"? ("0" | [1-9][0-9]{0,15})) ("." [0-9]{1,15})? ([eE] [-+]? [0-9][0-9]{0,3})? s_ws
s_int ::= "-"? ("0" | [1-9][0-9]{0,15}) s_ws
s_bool ::= ("true" | "false") s_ws
s_null ::= "null" s_ws
s_str ::= "\"" s_strchar* "\"" s_ws
s_strchar ::= [^"\\\x7F\x00-\x1F] | "\\" (["\\/bfnrt] | "u" [0-9a-fA-F]{4})
s_ws ::= | " " | "\n" [ \t]{0,20}"#
}

/// Bangun GBNF dari JSON Schema (string JSON). `Err` berisi alasan yang bisa
/// ditampilkan ke UI — pemanggil lalu memakai `json_object_grammar()`.
pub fn grammar_from_schema(schema_json: &str) -> Result<String, String> {
    let v: Value = serde_json::from_str(schema_json)
        .map_err(|e| format!("schema bukan JSON sah: {}", e))?;
    let mut b = SchemaBuilder::new();
    let root = b.value(&v, 0, "root")?;
    let mut out = String::new();
    out.push_str(&format!("root ::= {}\n", root));
    for (name, rhs) in &b.rules {
        out.push_str(&format!("{} ::= {}\n", name, rhs));
    }
    out.push_str(shared_rules());
    out.push('\n');
    if out.len() > SCHEMA_MAX_BYTES {
        return Err(format!("grammar > {} KB", SCHEMA_MAX_BYTES / 1024));
    }
    validate(&out)?;
    Ok(out)
}

/// Tool call dengan argumen berskema: `{"name": <enum>, "arguments": <schema>}`.
///
/// Berbeda dari `tool_call_grammar`, `arguments` tidak lagi bebas — ia mengikuti
/// schema yang diberikan, sehingga `segments` tidak bisa diisi string.
pub fn tool_call_grammar_for_schema(
    tool_names: &[&str],
    args_schema_json: &str,
) -> Result<String, String> {
    let base = grammar_from_schema(args_schema_json)?;
    let names: Vec<String> = tool_names
        .iter()
        .map(|n| n.trim())
        .filter(|n| !n.is_empty())
        .map(q)
        .collect();
    let name_rule = if names.is_empty() { "s_str".to_string() } else { names.join(" | ") };
    // Ganti `root ::= X` menjadi `root ::= {...}` dengan argumen = X.
    let first_line = base.lines().next().unwrap_or("root ::= s_value");
    let args_rule = first_line.trim_start_matches("root ::= ").to_string();
    let rest: String = base
        .lines()
        .skip(1)
        .collect::<Vec<_>>()
        .join("\n");
    let out = format!(
        "root ::= \"{{\" s_ws \"\\\"name\\\"\" s_ws \":\" s_ws ( {} ) s_ws \",\" s_ws \"\\\"arguments\\\"\" s_ws \":\" s_ws {} s_ws \"}}\" s_ws\n{}",
        name_rule, args_rule, rest
    );
    validate(&out)?;
    Ok(out)
}

/// Kunci cache untuk pasangan (nama tool, schema) — dipakai agar grammar
/// berskema ikut ter-cache seperti grammar tool biasa.
pub fn schema_key_with_body(tool_names: &[&str], schema_json: &str) -> u64 {
    let base = schema_key(tool_names);
    let mut h = base;
    for b in schema_json.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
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

    // ------------------------------------------------- schema -> GBNF

    #[test]
    fn schema_object_with_required_and_optional() {
        let schema = r#"{"type":"object","properties":{
            "name":{"type":"string"},
            "count":{"type":"integer"},
            "color":{"enum":["red","green","blue"]}
        },"required":["name"]}"#;
        let g = grammar_from_schema(schema).expect("harus terbangun");
        validate(&g).expect("grammar harus valid");
        assert!(g.contains("root ::="));
        assert!(g.contains("\"name\""), "nama properti wajib muncul sebagai literal");
        assert!(g.contains("\"red\""), "enum harus jadi literal");
        assert!(g.contains("s_int"), "integer memakai aturan s_int");
    }

    #[test]
    fn schema_nested_object_and_array() {
        let schema = r#"{"type":"object","properties":{
            "scene":{"type":"object","properties":{
                "boxes":{"type":"array","items":{"type":"object","properties":{
                    "size":{"type":"number"}
                },"required":["size"]}}
            },"required":["boxes"]}
        },"required":["scene"]}"#;
        let g = grammar_from_schema(schema).expect("nested harus terbangun");
        validate(&g).expect("grammar nested harus valid");
        assert!(g.contains("\"scene\""), "kunci tingkat atas");
        assert!(g.contains("\"boxes\""), "kunci bersarang");
        assert!(g.contains("\"size\""), "kunci dua tingkat");
        assert!(g.len() < 64 * 1024);
    }

    #[test]
    fn schema_anyof_becomes_alternation() {
        let schema = r#"{"anyOf":[{"type":"string"},{"type":"integer"}]}"#;
        let g = grammar_from_schema(schema).expect("anyOf");
        assert!(validate(&g).is_ok());
        // Alternasi boleh berada di aturan turunan; yang penting ada `|`.
        assert!(g.lines().any(|l| l.contains(" | ")), "anyOf harus jadi alternasi:\n{}", g);
    }

    #[test]
    fn schema_additional_properties_open_object() {
        let schema = r#"{"type":"object","properties":{"a":{"type":"string"}},
                         "additionalProperties":true}"#;
        let g = grammar_from_schema(schema).expect("open object");
        validate(&g).expect("valid");
        assert!(g.contains("s_str s_ws \":\" s_ws s_value"), "pasangan bebas harus diizinkan");
    }

    #[test]
    fn schema_bool_null_const() {
        let schema = r#"{"type":"object","properties":{
            "on":{"type":"boolean"},"none":{"type":"null"},
            "mode":{"const":"fast"}},"required":["on","none","mode"]}"#;
        let g = grammar_from_schema(schema).expect("bool/null/const");
        validate(&g).expect("valid");
        assert!(g.contains("\"fast\""));
    }

    #[test]
    fn schema_invalid_json_is_err_not_panic() {
        let e = grammar_from_schema("{not json").unwrap_err();
        assert!(e.contains("JSON"), "{}", e);
        let e2 = grammar_from_schema("[").unwrap_err();
        assert!(!e2.is_empty());
    }

    #[test]
    fn schema_too_deep_is_bounded() {
        // Objek bersarang 20 tingkat harus ditolak, bukan membuat stack meluap.
        let mut s = String::from(r#"{"type":"object","properties":{"c":"#);
        for _ in 0..20 { s.push_str(r#"{"type":"object","properties":{"c":"#); }
        s.push_str(r#"{"type":"string"}"#);
        for _ in 0..21 { s.push_str("}}"); }
        let e = grammar_from_schema(&s).unwrap_err();
        assert!(e.contains("dalam"), "{}", e);
    }

    #[test]
    fn tool_call_with_schema_locks_arguments() {
        let schema = r#"{"type":"object","properties":{"text":{"type":"string"}},
                         "required":["text"]}"#;
        let g = tool_call_grammar_for_schema(&["chat.say", "scene.create"], schema)
            .expect("wrapper");
        validate(&g).expect("valid");
        assert!(g.contains("\"chat.say\""));
        assert!(g.contains(r#"\"arguments\""#), "literal arguments harus ada");
        assert!(g.contains("\"text\""), "argumen wajib ikut schema");
        // args_rule tidak boleh menyisakan `root ::=` kedua
        assert_eq!(g.matches("root ::=").count(), 1);
    }

    #[test]
    fn schema_key_with_body_separates_schemas() {
        let a = schema_key_with_body(&["x"], r#"{"type":"string"}"#);
        let b = schema_key_with_body(&["x"], r#"{"type":"integer"}"#);
        assert_ne!(a, b);
        assert_eq!(a, schema_key_with_body(&["x"], r#"{"type":"string"}"#));
    }

    #[test]
    fn looks_repairable_separates_truncated_from_garbage() {
        assert!(looks_repairable("{\"name\":\"scene.create\",\"arguments\":{"));
        assert!(looks_repairable("```json\n{\"name\":\"a\"}\n```"));
        assert!(!looks_repairable("maaf saya tidak bisa"));
        assert!(!looks_repairable("   "));
    }
}
