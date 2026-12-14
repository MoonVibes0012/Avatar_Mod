//! ============================================================================
//! JNI BRIDGE — satu pintu JSON untuk Kotlin
//! ============================================================================
//! Aturan desain: JS tidak pernah menyentuh bobot model. Alurnya
//!   JS  --string JSON-->  Kotlin (LocalLlmBridge)  --JNI-->  Rust
//! dan sebaliknya hanya teks JSON. Itu membuat UI tetap ringan dan aman
//! kalau proses native mati (WebView tidak ikut crash).

use super::budget::{Budget, DeviceProfile, ModelFootprint, BudgetVerdict};
use super::core::{escape_json, GenerationConfig, LlmSession};
use super::model_file::{detect_format, estimate_layers};
use std::path::Path;
use std::sync::Mutex;

static SESSION: Mutex<Option<LlmSession>> = Mutex::new(None);

fn err_json(msg: &str, hint: &str) -> String {
    format!(
        "{{\"ok\":false,\"error\":\"{}\",\"hint\":\"{}\"}}",
        escape_json(msg),
        escape_json(hint)
    )
}

/// Parser JSON minimal: cukup untuk objek datar berisi string/angka/bool.
/// Tidak memakai serde supaya binari tetap kecil (target < 30 MB).
pub fn json_str(src: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let start = src.find(&needle)? + needle.len();
    let rest = &src[start..];
    let colon = rest.find(':')?;
    let after = rest[colon + 1..].trim_start();
    let body = after.strip_prefix('"')?;
    let mut out = String::new();
    let mut escaped = false;
    for c in body.chars() {
        if escaped {
            out.push(match c {
                'n' => '\n',
                't' => '\t',
                'r' => '\r',
                other => other,
            });
            escaped = false;
            continue;
        }
        match c {
            '\\' => escaped = true,
            '"' => return Some(out),
            other => out.push(other),
        }
    }
    None
}

pub fn json_num(src: &str, key: &str) -> Option<f64> {
    let needle = format!("\"{}\"", key);
    let start = src.find(&needle)? + needle.len();
    let rest = &src[start..];
    let colon = rest.find(':')?;
    let tail = &rest[colon + 1..];
    let num: String = tail
        .trim_start()
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-' || *c == 'e' || *c == '+')
        .collect();
    num.parse().ok()
}

pub fn json_bool(src: &str, key: &str) -> bool {
    let needle = format!("\"{}\"", key);
    if let Some(start) = src.find(&needle) {
        let rest = &src[start + needle.len()..];
        if let Some(colon) = rest.find(':') {
            return rest[colon + 1..].trim_start().starts_with("true");
        }
    }
    false
}

/// Parser array string datar: `"stop":["</think>","</json>"]`.
/// Cukup untuk stop sequence; tidak mencoba menjadi parser JSON lengkap.
pub fn json_str_array(src: &str, key: &str) -> Vec<String> {
    let needle = format!("\"{}\"", key);
    let start = match src.find(&needle) {
        Some(s) => s + needle.len(),
        None => return Vec::new(),
    };
    let rest = &src[start..];
    let open = match rest.find('[') {
        Some(i) => i,
        None => return Vec::new(),
    };
    let mut out = Vec::new();
    let mut i = start + open + 1;
    let bytes = src.as_bytes();
    while i < bytes.len() {
        match bytes[i] {
            b'\"' => {
                i += 1;
                let mut token = String::new();
                let mut escaped = false;
                while i < bytes.len() {
                    let c = bytes[i] as char;
                    if escaped {
                        token.push(match c {
                            'n' => '\n',
                            't' => '\t',
                            'r' => '\r',
                            other => other,
                        });
                        escaped = false;
                    } else if c == '\\' {
                        escaped = true;
                    } else if c == '"' {
                        break;
                    } else {
                        token.push(c);
                    }
                    i += 1;
                }
                out.push(token);
            }
            b']' => break,
            _ => {}
        }
        i += 1;
    }
    out
}

fn cfg_from(req: &str) -> GenerationConfig {
    let mut cfg = GenerationConfig::default();
    if let Some(v) = json_num(req, "n_ctx") {
        cfg.n_ctx = v as u32;
    }
    if req.contains("\"flash_attn\"") {
        cfg.flash_attn = json_bool(req, "flash_attn");
    }
    if let Some(v) = json_str(req, "type_k") {
        cfg.kv_k = super::core::KvType::parse(&v);
    }
    if let Some(v) = json_str(req, "type_v") {
        cfg.kv_v = super::core::KvType::parse(&v);
    }
    if let Some(v) = json_num(req, "top_k") {
        cfg.top_k = v as u32;
    }
    if let Some(v) = json_num(req, "min_p") {
        cfg.min_p = v as f32;
    }
    if let Some(v) = json_num(req, "frequency_penalty") {
        cfg.frequency_penalty = v as f32;
    }
    if let Some(v) = json_num(req, "presence_penalty") {
        cfg.presence_penalty = v as f32;
    }
    if let Some(v) = json_num(req, "repeat_penalty") {
        cfg.repeat_penalty = v as f32;
    }
    if let Some(v) = json_str(req, "grammar") {
        if !v.trim().is_empty() {
            cfg.grammar = Some(v);
        }
    }
    let stops = json_str_array(req, "stop");
    if !stops.is_empty() {
        cfg.stops = stops;
    }
    if let Some(v) = json_num(req, "n_gpu_layers") {
        cfg.n_gpu_layers = v as u32;
    }
    if let Some(v) = json_num(req, "n_threads") {
        // 0 = otomatis: ambil inti big saja (big.LITTLE), sisakan little
        // untuk UI WebView supaya animasi tidak turun ke 30fps.
        cfg.n_threads = super::perf::CpuTopology::detect().tune(v as u32);
    }
    if let Some(v) = json_num(req, "max_tokens") {
        cfg.max_tokens = v as u32;
    }
    if let Some(v) = json_num(req, "temperature") {
        cfg.temperature = v as f32;
    }
    let _ = cfg.validate();
    cfg
}

/// Pratinjau anggaran RAM untuk sebuah berkas (dipanggil UI sebelum impor).
pub fn budget_report(path: &str, want_ctx: u32) -> String {
    let p = Path::new(path);
    let bytes = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    if bytes == 0 {
        return err_json("berkas tidak ditemukan atau kosong", "periksa path model");
    }
    let fmt = detect_format(p);
    let layers = estimate_layers(bytes, fmt);
    let profile = DeviceProfile::detect();
    let budget = Budget::new(profile);
    let plan = budget.plan(ModelFootprint::new(bytes, layers, want_ctx), want_ctx, 0);
    let verdict = match plan.verdict {
        BudgetVerdict::Fits => "fits",
        BudgetVerdict::Reduced => "reduced",
        BudgetVerdict::Rejected => "rejected",
    };
    format!(
        "{{\"ok\":{},\"verdict\":\"{}\",\"format\":\"{}\",\"file_mb\":{:.1},\"ram_free_mb\":{},\"ram_total_mb\":{},\"n_ctx\":{},\"n_gpu_layers\":{},\"n_threads\":{},\"resident_mb\":{:.1},\"available_mb\":{:.1},\"reason\":\"{}\"}}",
        plan.verdict != BudgetVerdict::Rejected,
        verdict,
        fmt.as_str(),
        bytes as f64 / 1048576.0,
        profile.ram_free_mb,
        profile.ram_total_mb,
        plan.n_ctx,
        plan.n_gpu_layers,
        plan.n_threads,
        plan.resident_bytes as f64 / 1048576.0,
        plan.available_bytes as f64 / 1048576.0,
        escape_json(&plan.reason)
    )
}

/// Titik masuk tunggal. `req` = JSON, hasil = JSON. Tidak pernah panic:
/// semua error dikembalikan sebagai `{"ok":false,...}` agar UI bisa
/// menampilkan toast, bukan layar putih.
pub fn handle_request(req: &str) -> String {
    let op = json_str(req, "op").unwrap_or_else(|| "info".to_string());
    match op.as_str() {
        "budget" => {
            let path = json_str(req, "path").unwrap_or_default();
            let ctx = json_num(req, "n_ctx").unwrap_or(2048.0) as u32;
            budget_report(&path, ctx)
        }
        "load" => {
            let path = json_str(req, "path").unwrap_or_default();
            let cfg = cfg_from(req);
            if path.trim().is_empty() {
                return err_json("path model kosong", "pilih berkas .gguf dulu");
            }
            let p = Path::new(&path);
            if !p.exists() {
                return err_json("berkas model tidak ditemukan", "impor ulang berkas .gguf");
            }
            let fmt = detect_format(p);
            if fmt == super::model_file::ModelFormat::Unknown {
                return err_json(
                    "format tidak dikenali (bukan GGUF/safetensors)",
                    "gunakan berkas .gguf hasil kuantisasi (Q4_K_M disarankan)",
                );
            }
            if fmt == super::model_file::ModelFormat::SafeTensors {
                return err_json(
                    "safetensors belum bisa diinferensi langsung",
                    "konversi ke GGUF lewat convert_hf_to_gguf.py lalu impor .gguf",
                );
            }
            let bytes = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
            let profile = DeviceProfile::detect();
            let budget = Budget::new(profile);
            if !budget.can_load_file(bytes) {
                return err_json(
                    "model lebih besar dari RAM tersedia",
                    "pakai kuantisasi lebih kecil (Q4_K_M/Q3_K_M)",
                );
            }
            let layers = estimate_layers(bytes, fmt);
            let plan = budget.plan(ModelFootprint::new(bytes, layers, cfg.n_ctx), cfg.n_ctx, cfg.n_gpu_layers);
            if plan.verdict == BudgetVerdict::Rejected {
                return err_json(&plan.reason, "turunkan n_ctx atau pakai model lebih kecil");
            }
            let mut planned = cfg.clone();
            planned.n_ctx = plan.n_ctx;
            planned.n_gpu_layers = plan.n_gpu_layers;
            planned.n_threads = plan.n_threads;

            let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(old) = guard.as_mut() {
                old.unload();
            }
            let mut session = LlmSession::new(&path, planned);
            match session.load() {
                Ok(()) => {
                    let info = session.info_json();
                    *guard = Some(session);
                    format!(
                        "{{\"ok\":true,\"loaded\":true,\"reduced\":{},\"info\":{}}}",
                        plan.verdict == BudgetVerdict::Reduced,
                        info
                    )
                }
                Err(e) => err_json(&e.to_string(), "cek log logcat: VtfLlm"),
            }
        }
        "generate" => {
            let prompt = json_str(req, "prompt").unwrap_or_default();
            if prompt.trim().is_empty() {
                return err_json("prompt kosong", "kirim teks pertanyaan");
            }
            let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            let session = match guard.as_mut() {
                Some(s) => s,
                None => return err_json("model belum dimuat", "buka Pengaturan > AI Lokal"),
            };
            let stream = json_bool(req, "stream");
            if stream {
                let mut chunks: Vec<String> = Vec::new();
                match session.generate_stream(&prompt, |piece| chunks.push(piece.to_string())) {
                    Ok(r) => format!(
                        "{{\"ok\":true,\"stream\":true,\"chunks\":[{}],\"text\":\"{}\",\"tokens\":{},\"ms\":{},\"backend\":\"{}\"}}",
                        chunks
                            .iter()
                            .map(|c| format!("\"{}\"", escape_json(c)))
                            .collect::<Vec<_>>()
                            .join(","),
                        escape_json(&r.text),
                        r.tokens,
                        r.ms,
                        r.backend
                    ),
                    Err(e) => err_json(&e.to_string(), "coba turunkan n_ctx atau muat ulang model"),
                }
            } else {
                match session.generate(&prompt) {
                    Ok(r) => format!(
                        "{{\"ok\":true,\"text\":\"{}\",\"tokens\":{},\"ms\":{},\"backend\":\"{}\"}}",
                        escape_json(&r.text),
                        r.tokens,
                        r.ms,
                        r.backend
                    ),
                    Err(e) => err_json(&e.to_string(), "coba turunkan n_ctx atau muat ulang model"),
                }
            }
        }
        "unload" => {
            let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(s) = guard.as_mut() {
                s.unload();
            }
            *guard = None;
            "{\"ok\":true,\"loaded\":false}".to_string()
        }
        "info" => {
            let guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            let backend = backend_info();
            match guard.as_ref() {
                Some(s) => format!("{{\"ok\":true,\"backend\":{},\"session\":{}}}", backend, s.info_json()),
                None => format!("{{\"ok\":true,\"backend\":{},\"session\":null}}", backend),
            }
        }
        other => err_json(&format!("op tidak dikenal: {}", other), "op: load|generate|unload|info|budget"),
    }
}

#[cfg(feature = "llm")]
fn backend_info() -> String {
    super::llama_backend::info_json()
}

#[cfg(not(feature = "llm"))]
fn backend_info() -> String {
    super::stub_backend::info_json()
}

// ---------------------------------------------------------------- JNI symbols

#[cfg(feature = "jni-bridge")]
mod jni_exports {
    use super::handle_request;
    use jni::objects::{JClass, JString};
    use jni::sys::jstring;
    use jni::JNIEnv;

    fn run(env: &mut JNIEnv, req: JString) -> jstring {
        let input: String = match env.get_string(&req) {
            Ok(s) => s.into(),
            Err(_) => "{\"op\":\"info\"}".to_string(),
        };
        let out = std::panic::catch_unwind(|| handle_request(&input))
            .unwrap_or_else(|_| "{\"ok\":false,\"error\":\"panic di native\"}".to_string());
        match env.new_string(out) {
            Ok(s) => s.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    }

    #[no_mangle]
    pub extern "system" fn Java_com_onisonge_vtuberforge_LocalLlmBridge_nativeRequest(
        mut env: JNIEnv,
        _class: JClass,
        req: JString,
    ) -> jstring {
        run(&mut env, req)
    }

    /// Versi pustaka untuk ditampilkan di Pengaturan.
    #[no_mangle]
    pub extern "system" fn Java_com_onisonge_vtuberforge_LocalLlmBridge_nativeVersion(
        mut env: JNIEnv,
        _class: JClass,
    ) -> jstring {
        let v = crate::llm::LLM_VERSION;
        match env.new_string(v) {
            Ok(s) => s.into_raw(),
            Err(_) => std::ptr::null_mut(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp_file(name: &str, bytes: &[u8]) -> String {
        let p = std::env::temp_dir().join(format!("vtf-jni-{}-{}", std::process::id(), name));
        let mut f = std::fs::File::create(&p).unwrap();
        f.write_all(bytes).unwrap();
        p.to_string_lossy().to_string()
    }

    #[test]
    fn parses_flat_json() {
        let req = r#"{"op":"generate","prompt":"halo \"dunia\"","n_ctx":1024}"#;
        assert_eq!(json_str(req, "op").as_deref(), Some("generate"));
        assert_eq!(json_str(req, "prompt").as_deref(), Some("halo \"dunia\""));
        assert_eq!(json_num(req, "n_ctx"), Some(1024.0));
        assert_eq!(json_str(req, "tidakada"), None);
    }

    #[test]
    fn unknown_op_is_reported_not_panicking() {
        let out = handle_request("{\"op\":\"meledak\"}");
        assert!(out.contains("\"ok\":false"));
        assert!(out.contains("tidak dikenal"));
    }

    #[test]
    fn generate_without_model_is_graceful() {
        let _ = handle_request("{\"op\":\"unload\"}");
        let out = handle_request("{\"op\":\"generate\",\"prompt\":\"hai\"}");
        assert!(out.contains("belum dimuat"));
    }

    #[test]
    fn load_rejects_missing_file() {
        let out = handle_request("{\"op\":\"load\",\"path\":\"/tmp/tidak-ada-model.gguf\"}");
        assert!(out.contains("\"ok\":false"));
        assert!(out.contains("tidak ditemukan"));
    }

    #[test]
    fn load_rejects_non_model_bytes() {
        let path = tmp_file("bukan.gguf", b"ini teks biasa, bukan model");
        let req = format!("{{\"op\":\"load\",\"path\":\"{}\"}}", path.replace('\\', "\\\\"));
        let out = handle_request(&req);
        assert!(out.contains("\"ok\":false"), "hasil: {}", out);
        assert!(out.contains("format") || out.contains("GGUF"));
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn load_stub_gguf_then_generate() {
        let path = tmp_file("kecil.gguf", b"GGUF\x03\x00\x00\x00\x00\x00\x00\x00");
        let req = format!(
            "{{\"op\":\"load\",\"path\":\"{}\",\"n_ctx\":512,\"max_tokens\":16}}",
            path.replace('\\', "\\\\")
        );
        let out = handle_request(&req);
        #[cfg(not(feature = "llm"))]
        {
            assert!(out.contains("\"ok\":true"), "hasil: {}", out);
            let gen = handle_request("{\"op\":\"generate\",\"prompt\":\"buat avatar\"}");
            assert!(gen.contains("\"ok\":true"), "hasil: {}", gen);
            assert!(handle_request("{\"op\":\"info\"}").contains("\"backend\""));
            assert!(handle_request("{\"op\":\"unload\"}").contains("\"ok\":true"));
        }
        #[cfg(feature = "llm")]
        {
            // Berkas GGUF palsu: pemuatan harus gagal dengan pesan, bukan panic.
            assert!(out.contains("\"ok\":false"));
        }
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn stream_returns_incremental_chunks() {
        let path = tmp_file("stream.gguf", b"GGUF\x03\x00\x00\x00\x00\x00\x00\x00");
        let req = format!(
            "{{\"op\":\"load\",\"path\":\"{}\",\"n_ctx\":512}}",
            path.replace('\\', "\\\\")
        );
        let out = handle_request(&req);
        #[cfg(not(feature = "llm"))]
        {
            assert!(out.contains("\"ok\":true"), "load: {}", out);
            let gen = handle_request(
                "{\"op\":\"generate\",\"prompt\":\"halo\",\"stream\":true,\"max_tokens\":32}",
            );
            assert!(gen.contains("\"stream\":true"), "gen: {}", gen);
            assert!(gen.contains("\"chunks\":["), "gen: {}", gen);
            assert!(!gen.contains("\"chunks\":[]"), "chunks kosong: {}", gen);
            handle_request("{\"op\":\"unload\"}");
        }
        #[cfg(feature = "llm")]
        {
            let _ = out;
        }
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn budget_reports_rejection_for_giant_file() {
        let path = std::env::temp_dir().join(format!("vtf-jni-big-{}.gguf", std::process::id()));
        let f = std::fs::File::create(&path).unwrap();
        f.set_len(64 * 1024 * 1024 * 1024).unwrap(); // sparse 64 GB
        drop(f);
        let req = format!("{{\"op\":\"budget\",\"path\":\"{}\"}}", path.to_string_lossy());
        let out = handle_request(&req);
        assert!(out.contains("rejected"), "hasil: {}", out);
        std::fs::remove_file(path).ok();
    }
}
