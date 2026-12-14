//! ============================================================================
//! STUB BACKEND — dipakai kalau fitur `llm` tidak diaktifkan
//! ============================================================================
//! Tujuannya bukan menghasilkan teks pintar, tapi memastikan seluruh jalur
//! (Kotlin JNI -> Rust -> JSON -> JS) bisa diuji di CI tanpa bobot model
//! berukuran gigabyte. Keluarannya deterministik sehingga assertion stabil.

use super::core::{GenerationConfig, GenerationResult, LlmError};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

static HANDLES: Mutex<Option<HashMap<u64, StubState>>> = Mutex::new(None);
static NEXT: Mutex<u64> = Mutex::new(1);

#[derive(Clone)]
struct StubState {
    path: String,
    n_ctx: u32,
    calls: u32,
}

fn with_handles<T>(f: impl FnOnce(&mut HashMap<u64, StubState>) -> T) -> T {
    let mut guard = HANDLES.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Some(HashMap::new());
    }
    f(guard.as_mut().unwrap())
}

pub fn name() -> &'static str {
    "stub"
}

/// Stub tidak punya tokenizer, jadi pakai format ChatML sederhana supaya jalur
/// prompt yang sama tetap teruji.
pub fn apply_chat_template(_handle: u64, system: &str, user: &str) -> Result<String, LlmError> {
    Ok(format!(
        "<|im_start|>system\n{}<|im_end|>\n<|im_start|>user\n{}<|im_end|>\n<|im_start|>assistant\n",
        system, user
    ))
}

pub fn generate_stream<F: FnMut(&str)>(
    handle: u64,
    prompt: &str,
    cfg: &GenerationConfig,
    mut sink: F,
) -> Result<GenerationResult, LlmError> {
    let res = generate(handle, prompt, cfg)?;
    for chunk in res.text.as_bytes().chunks(12) {
        sink(std::str::from_utf8(chunk).unwrap_or(""));
    }
    Ok(GenerationResult { text: String::new(), ..res })
}

pub fn load(path: &str, cfg: &GenerationConfig) -> Result<u64, LlmError> {
    if path.trim().is_empty() {
        return Err(LlmError::Io("path kosong".into()));
    }
    let id = {
        let mut n = NEXT.lock().unwrap_or_else(|e| e.into_inner());
        let id = *n;
        *n += 1;
        id
    };
    with_handles(|m| {
        m.insert(
            id,
            StubState {
                path: path.to_string(),
                n_ctx: cfg.n_ctx,
                calls: 0,
            },
        )
    });
    Ok(id)
}

pub fn unload(handle: u64) {
    with_handles(|m| {
        m.remove(&handle);
    });
}

pub fn generate(handle: u64, prompt: &str, cfg: &GenerationConfig) -> Result<GenerationResult, LlmError> {
    let started = Instant::now();
    let state = with_handles(|m| {
        if let Some(s) = m.get_mut(&handle) {
            s.calls += 1;
            Some(s.clone())
        } else {
            None
        }
    })
    .ok_or(LlmError::NotLoaded)?;

    let last_user = prompt
        .rsplit("### Assistant:")
        .next()
        .unwrap_or(prompt)
        .trim();
    let last_line = last_user
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim();
    let words: Vec<&str> = last_line.split_whitespace().take(12).collect();
    let text = format!(
        "[stub] Sesi LLM native (belum ada bobot model). Permintaan diterima: \"{}\". \
         Muat berkas .gguf dengan fitur `llm` aktif untuk jawaban sebenarnya.",
        words.join(" ")
    );
    let tokens = (text.split_whitespace().count() as u32).min(cfg.max_tokens);
    let _ = (state.path, state.n_ctx, state.calls);
    Ok(GenerationResult {
        text,
        tokens,
        ms: started.elapsed().as_millis() as u64,
        backend: name(),
    })
}

/// Info build untuk UI.
pub fn info_json() -> String {
    let loaded = with_handles(|m| m.len());
    format!(
        "{{\"backend\":\"stub\",\"compiled\":true,\"loaded_sessions\":{},\"note\":\"fitur llm nonaktif\"}}",
        loaded
    )
}
