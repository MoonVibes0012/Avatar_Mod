//! ============================================================================
//! LLAMA BACKEND — FFI ke shim C (llm_shim/vtf_llm_shim.c)
//! ============================================================================
//! Hanya scalar + `char*` yang menyeberang batas bahasa, jadi tidak ada
//! ketergantungan pada layout struct llama.cpp di sisi Rust.
//!
//! Aktifkan dengan:  cargo build --features llm
//! dan sediakan llama.cpp:
//!   VTF_LLAMA_CPP_DIR=/path/ke/llama.cpp
//!   VTF_LLAMA_BUILD_DIR=/path/ke/build   (berisi libllama.a / .so)

use super::core::{GenerationConfig, GenerationResult, LlmError};
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::Mutex;
use std::time::Instant;

extern "C" {
    fn vtf_llm_create_ex(
        path: *const c_char,
        n_ctx: i32,
        n_gpu_layers: i32,
        n_threads: i32,
        flash_attn: i32,
        type_k: i32,
        type_v: i32,
        err: *mut c_char,
        errlen: i32,
    ) -> *mut c_void;
    fn vtf_llm_generate_ex(
        handle: *mut c_void,
        prompt: *const c_char,
        max_tokens: i32,
        temperature: f32,
        top_p: f32,
        repeat_penalty: f32,
        frequency_penalty: f32,
        presence_penalty: f32,
        top_k: i32,
        min_p: f32,
        grammar: *const c_char,
        stops: *const c_char,
        out: *mut c_char,
        outlen: i32,
        cb: Option<unsafe extern "C" fn(*const c_char, i32, *mut c_void)>,
        user: *mut c_void,
        err: *mut c_char,
        errlen: i32,
    ) -> i32;
    fn vtf_llm_perf_json(handle: *mut c_void, out: *mut c_char, outlen: i32);
    fn vtf_llm_create(
        path: *const c_char,
        n_ctx: i32,
        n_gpu_layers: i32,
        n_threads: i32,
        err: *mut c_char,
        errlen: i32,
    ) -> *mut c_void;
    fn vtf_llm_generate(
        handle: *mut c_void,
        prompt: *const c_char,
        max_tokens: i32,
        temperature: f32,
        top_p: f32,
        repeat_penalty: f32,
        out: *mut c_char,
        outlen: i32,
        err: *mut c_char,
        errlen: i32,
    ) -> i32;
    fn vtf_llm_generate_stream(
        handle: *mut c_void,
        prompt: *const c_char,
        max_tokens: i32,
        temperature: f32,
        top_p: f32,
        repeat_penalty: f32,
        cb: Option<unsafe extern "C" fn(*const c_char, i32, *mut c_void)>,
        user: *mut c_void,
        err: *mut c_char,
        errlen: i32,
    ) -> i32;
    fn vtf_llm_apply_chat_template(
        handle: *mut c_void,
        system: *const c_char,
        user: *const c_char,
        out: *mut c_char,
        outlen: i32,
    ) -> i32;
    fn vtf_llm_context_size(handle: *mut c_void) -> i32;
    fn vtf_llm_vocab_size(handle: *mut c_void) -> i32;
    fn vtf_llm_free(handle: *mut c_void);
    fn vtf_llm_version() -> *const c_char;
}

/// Pointer mentah tidak Send; akses dilindungi mutex karena JNI bisa
/// dipanggil dari thread UI maupun worker.
struct Handle(*mut c_void);
unsafe impl Send for Handle {}

static SESSIONS: Mutex<Vec<(u64, Handle)>> = Mutex::new(Vec::new());
static NEXT: Mutex<u64> = Mutex::new(1);

pub fn name() -> &'static str {
    "llama.cpp"
}

pub fn version() -> String {
    unsafe {
        let p = vtf_llm_version();
        if p.is_null() {
            "unknown".into()
        } else {
            CStr::from_ptr(p).to_string_lossy().to_string()
        }
    }
}

const ERR_LEN: usize = 512;

pub fn load(path: &str, cfg: &GenerationConfig) -> Result<u64, LlmError> {
    let cpath = CString::new(path).map_err(|_| LlmError::Io("path berisi NUL".into()))?;
    let mut err = [0i8; ERR_LEN];
    // Konfigurasi performa diteruskan sekaligus: flash attention, tipe KV
    // cache, jumlah layer GPU, dan jumlah thread (big.LITTLE).
    let ptr = unsafe {
        vtf_llm_create_ex(
            cpath.as_ptr(),
            cfg.n_ctx as i32,
            cfg.n_gpu_layers as i32,
            cfg.n_threads as i32,
            if cfg.flash_attn { 1 } else { 0 },
            cfg.kv_k.code(),
            cfg.kv_v.code(),
            err.as_mut_ptr() as *mut c_char,
            ERR_LEN as i32,
        )
    };
    if ptr.is_null() {
        let msg = unsafe { CStr::from_ptr(err.as_ptr() as *const c_char) }
            .to_string_lossy()
            .to_string();
        return Err(LlmError::Backend(msg));
    }
    let id = {
        let mut n = NEXT.lock().unwrap_or_else(|e| e.into_inner());
        let id = *n;
        *n += 1;
        id
    };
    let mut guard = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    guard.push((id, Handle(ptr)));
    Ok(id)
}

pub fn unload(handle: u64) {
    let mut guard = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(pos) = guard.iter().position(|(id, _)| *id == handle) {
        let (_, h) = guard.remove(pos);
        unsafe { vtf_llm_free(h.0) };
    }
}

pub fn generate(handle: u64, prompt: &str, cfg: &GenerationConfig) -> Result<GenerationResult, LlmError> {
    let started = Instant::now();
    let ptr = {
        let guard = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .iter()
            .find(|(id, _)| *id == handle)
            .map(|(_, h)| h.0)
            .ok_or(LlmError::NotLoaded)?
    };
    let cprompt = CString::new(prompt).map_err(|_| LlmError::Backend("prompt berisi NUL".into()))?;
    let out_cap = cfg.max_output_bytes.min(256 * 1024);
    let mut out = vec![0u8; out_cap];
    let mut err = [0i8; ERR_LEN];
    let cgrammar = cfg
        .grammar
        .as_ref()
        .and_then(|g| CString::new(g.as_str()).ok());
    let cstops = stops_to_c(&cfg.stops);
    let n = unsafe {
        vtf_llm_generate_ex(
            ptr,
            cprompt.as_ptr(),
            cfg.max_tokens as i32,
            cfg.temperature,
            cfg.top_p,
            cfg.repeat_penalty,
            cfg.frequency_penalty,
            cfg.presence_penalty,
            cfg.top_k as i32,
            cfg.min_p,
            cgrammar.as_ref().map(|c| c.as_ptr()).unwrap_or(std::ptr::null()),
            cstops.as_ref().map(|c| c.as_ptr()).unwrap_or(std::ptr::null()),
            out.as_mut_ptr() as *mut c_char,
            out_cap as i32,
            None,
            std::ptr::null_mut(),
            err.as_mut_ptr() as *mut c_char,
            ERR_LEN as i32,
        )
    };
    if n < 0 {
        let msg = unsafe { CStr::from_ptr(err.as_ptr() as *const c_char) }
            .to_string_lossy()
            .to_string();
        return Err(LlmError::Backend(msg));
    }
    let len = out.iter().position(|b| *b == 0).unwrap_or(out_cap);
    let text = String::from_utf8_lossy(&out[..len]).to_string();
    Ok(GenerationResult {
        text,
        tokens: n as u32,
        ms: started.elapsed().as_millis() as u64,
        backend: name(),
    })
}

/// Gabungkan stop sequence menjadi satu string `a|b|c` yang dipahami shim C
/// (pemisah '|' dipilih karena newline tidak aman melewati FFI).
fn stops_to_c(stops: &[String]) -> Option<CString> {
    if stops.is_empty() {
        return None;
    }
    let joined = stops
        .iter()
        .map(|s| s.replace('|', ""))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("|");
    if joined.is_empty() {
        None
    } else {
        CString::new(joined).ok()
    }
}

fn handle_of(handle: u64) -> Result<*mut c_void, LlmError> {
    let guard = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .iter()
        .find(|(id, _)| *id == handle)
        .map(|(_, h)| h.0)
        .ok_or(LlmError::NotLoaded)
}

/// Bungkus system+user memakai chat template bawaan model (Qwen/Llama/Gemma).
/// Ini yang membuat model instruct menjawab sebagai asisten, bukan melanjutkan
/// teks mentah.
pub fn apply_chat_template(handle: u64, system: &str, user: &str) -> Result<String, LlmError> {
    let ptr = handle_of(handle)?;
    let csys = CString::new(system).map_err(|_| LlmError::Backend("system berisi NUL".into()))?;
    let cuser = CString::new(user).map_err(|_| LlmError::Backend("prompt berisi NUL".into()))?;
    let cap = 16 * 1024;
    let mut out = vec![0u8; cap];
    let n = unsafe {
        vtf_llm_apply_chat_template(
            ptr,
            csys.as_ptr(),
            cuser.as_ptr(),
            out.as_mut_ptr() as *mut c_char,
            cap as i32,
        )
    };
    if n < 0 {
        return Err(LlmError::Backend("chat template gagal".into()));
    }
    let len = (n as usize).min(cap);
    Ok(String::from_utf8_lossy(&out[..len]).to_string())
}

/// Streaming: setiap potongan token dikirim ke `sink` begitu dihasilkan,
/// sehingga UI bisa menampilkan teks mengetik tanpa menunggu selesai.
pub fn generate_stream<F: FnMut(&str)>(
    handle: u64,
    prompt: &str,
    cfg: &GenerationConfig,
    mut sink: F,
) -> Result<GenerationResult, LlmError> {
    unsafe extern "C" fn trampoline(piece: *const c_char, len: i32, user: *mut c_void) {
        if piece.is_null() || len <= 0 || user.is_null() {
            return;
        }
        let bytes = std::slice::from_raw_parts(piece as *const u8, len as usize);
        let sink = &mut *(user as *mut &mut dyn FnMut(&str));
        if let Ok(text) = std::str::from_utf8(bytes) {
            sink(text);
        }
    }

    let started = Instant::now();
    let ptr = handle_of(handle)?;
    let cprompt = CString::new(prompt).map_err(|_| LlmError::Backend("prompt berisi NUL".into()))?;
    let mut err = [0i8; ERR_LEN];
    let mut dynamic: &mut dyn FnMut(&str) = &mut sink;
    let cgrammar = cfg
        .grammar
        .as_ref()
        .and_then(|g| CString::new(g.as_str()).ok());
    let cstops = stops_to_c(&cfg.stops);
    let n = unsafe {
        vtf_llm_generate_ex(
            ptr,
            cprompt.as_ptr(),
            cfg.max_tokens as i32,
            cfg.temperature,
            cfg.top_p,
            cfg.repeat_penalty,
            cfg.frequency_penalty,
            cfg.presence_penalty,
            cfg.top_k as i32,
            cfg.min_p,
            cgrammar.as_ref().map(|c| c.as_ptr()).unwrap_or(std::ptr::null()),
            cstops.as_ref().map(|c| c.as_ptr()).unwrap_or(std::ptr::null()),
            std::ptr::null_mut(),
            0,
            Some(trampoline),
            &mut dynamic as *mut &mut dyn FnMut(&str) as *mut c_void,
            err.as_mut_ptr() as *mut c_char,
            ERR_LEN as i32,
        )
    };
    if n < 0 {
        let msg = unsafe { CStr::from_ptr(err.as_ptr() as *const c_char) }
            .to_string_lossy()
            .to_string();
        return Err(LlmError::Backend(msg));
    }
    Ok(GenerationResult {
        text: String::new(), // teks sudah dikirim lewat sink
        tokens: n as u32,
        ms: started.elapsed().as_millis() as u64,
        backend: name(),
    })
}

pub fn info_json() -> String {
    let loaded = SESSIONS.lock().map(|g| g.len()).unwrap_or(0);
    let (n_ctx, n_vocab, perf) = {
        let guard = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
        match guard.first() {
            Some((_, h)) => unsafe {
                let mut buf = vec![0u8; 256];
                vtf_llm_perf_json(h.0, buf.as_mut_ptr() as *mut c_char, 256);
                let end = buf.iter().position(|b| *b == 0).unwrap_or(0);
                (
                    vtf_llm_context_size(h.0),
                    vtf_llm_vocab_size(h.0),
                    String::from_utf8_lossy(&buf[..end]).to_string(),
                )
            },
            None => (0, 0, "{}".to_string()),
        }
    };
    format!(
        "{{\"backend\":\"llama.cpp\",\"compiled\":true,\"loaded_sessions\":{},\"n_ctx\":{},\"n_vocab\":{},\"streaming\":true,\"version\":\"{}\",\"perf\":{}}}",
        loaded,
        n_ctx,
        n_vocab,
        version().replace('"', ""),
        perf
    )
}
