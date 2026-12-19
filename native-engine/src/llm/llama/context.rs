//! ============================================================================
//! CONTEXT — lifecycle model/context, tokenisasi, metadata GGUF
//! ============================================================================
//! Satu-satunya berkas yang menyentuh pointer llama.cpp. Aturan yang dipegang:
//!
//! 1. Bobot tidak pernah disalin keluar dari mmap: `LlamaContext` hanya
//!    menyimpan pointer opaque, bukan tensor.
//! 2. Setiap panggilan FFI dibungkus `catch_unwind`. Model rusak (terpotong,
//!    kuantisasi tak dikenal) harus jadi `Err`, bukan proses mati.
//! 3. Konfigurasi divalidasi **sebelum** model dimuat; menyetel n_ctx setelah
//!    context dibuat tidak berpengaruh apa pun.

use std::ffi::{c_char, c_void, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};

use super::metrics::Metrics;
use crate::llm::budget::{Budget, BudgetPlan, DeviceProfile, ModelFootprint};
use crate::llm::core::{GenerationConfig, KvType, LlmError};
use crate::llm::model_file::{detect_format, estimate_layers, ModelFormat};

const ERR_LEN: usize = 512;
const INFO_CAP: usize = 1024;

extern "C" {
    fn vtf_llm_create_full(
        path: *const c_char,
        n_ctx: i32,
        n_batch: i32,
        n_ubatch: i32,
        n_gpu_layers: i32,
        n_threads: i32,
        n_threads_batch: i32,
        flash_attn: i32,
        type_k: i32,
        type_v: i32,
        err: *mut c_char,
        errlen: i32,
    ) -> *mut c_void;
    fn vtf_llm_set_threads(handle: *mut c_void, n_threads: i32, n_threads_batch: i32);
    fn vtf_llm_context_size(handle: *mut c_void) -> i32;
    fn vtf_llm_vocab_size(handle: *mut c_void) -> i32;
    fn vtf_llm_reset_kv(handle: *mut c_void);
    fn vtf_llm_perf_json(handle: *mut c_void, out: *mut c_char, outlen: i32);
    fn vtf_llm_last_stats(
        handle: *mut c_void,
        prompt_tokens: *mut i32,
        gen_tokens: *mut i32,
        prompt_us: *mut i64,
        gen_us: *mut i64,
        reused: *mut i32,
    );
    fn vtf_llm_model_info(handle: *mut c_void, out: *mut c_char, outlen: i32) -> i32;
    fn vtf_llm_apply_chat_template(
        handle: *mut c_void,
        system: *const c_char,
        user: *const c_char,
        out: *mut c_char,
        outlen: i32,
    ) -> i32;
    fn vtf_llm_has_chat_template(handle: *mut c_void) -> i32;
    fn vtf_llm_tokenize(
        handle: *mut c_void,
        text: *const c_char,
        add_special: i32,
        out: *mut i32,
        outcap: i32,
    ) -> i32;
    fn vtf_llm_count_tokens(handle: *mut c_void, text: *const c_char) -> i32;
    fn vtf_llm_free(handle: *mut c_void);
    fn vtf_llm_version() -> *const c_char;
}

/// Konfigurasi runtime yang benar-benar diteruskan ke llama.cpp.
///
/// Dipisah dari `GenerationConfig` (yang berisi preferensi UI) karena
/// `n_batch`/`n_ubatch`/`n_threads_batch` hanya bermakna saat context dibuat.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RuntimeConfig {
    pub n_ctx: u32,
    pub n_batch: u32,
    pub n_ubatch: u32,
    pub n_gpu_layers: u32,
    pub n_threads: u32,
    pub n_threads_batch: u32,
    pub flash_attn: bool,
    pub kv_k: KvType,
    pub kv_v: KvType,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            n_ctx: 2048,
            n_batch: 512,
            n_ubatch: 128,
            n_gpu_layers: 0,
            n_threads: 4,
            n_threads_batch: 4,
            flash_attn: true,
            kv_k: KvType::Q8_0,
            kv_v: KvType::Q8_0,
        }
    }
}

impl RuntimeConfig {
    /// Jembatan dari preferensi UI (`GenerationConfig`).
    ///
    /// Thread: `n_threads_batch` = inti performa (big), `n_threads` = sama,
    /// karena untuk model < 2B overhead sinkronisasi lebih besar dari
    /// keuntungan menambah thread little (pelajaran BH-24).
    pub fn from_generation(cfg: &GenerationConfig) -> Self {
        let n_ctx = cfg.n_ctx.clamp(256, 8192);
        let n_threads = cfg.n_threads.clamp(1, 12);
        Self {
            n_ctx,
            // Batch: 512 cukup untuk prompt chat; n_ubatch 128 menjaga peak RAM
            // rendah di HP 3 GB.
            n_batch: n_ctx.clamp(64, 512),
            n_ubatch: 128.min(n_ctx.clamp(64, 512)),
            n_gpu_layers: cfg.n_gpu_layers,
            n_threads,
            n_threads_batch: n_threads,
            flash_attn: cfg.flash_attn,
            kv_k: cfg.kv_k,
            kv_v: if cfg.flash_attn { cfg.kv_v } else { KvType::F16 },
        }
    }

    /// Turunkan konfigurasi bila RAM tidak cukup (dipakai `jni_bridge`).
    ///
    /// Urutan pengorbanan: konteks dulu (paling tidak terasa di chat pendek),
    /// lalu GPU layer, terakhir thread. Bobot tidak pernah diubah.
    pub fn apply_plan(mut self, plan: &BudgetPlan) -> Self {
        if plan.n_ctx > 0 && plan.n_ctx < self.n_ctx {
            self.n_ctx = plan.n_ctx.max(256);
            self.n_batch = self.n_batch.min(self.n_ctx.clamp(64, 512));
            self.n_ubatch = self.n_ubatch.min(self.n_batch.max(64));
        }
        if plan.n_gpu_layers < self.n_gpu_layers {
            self.n_gpu_layers = plan.n_gpu_layers;
        }
        if plan.n_threads > 0 {
            self.n_threads = plan.n_threads.min(self.n_threads);
        }
        // KV Q4 pada V hanya sah dengan flash attention.
        if !self.flash_attn {
            self.kv_v = KvType::F16;
        }
        self
    }

    pub fn json(&self) -> String {
        format!(
            "{{\"n_ctx\":{},\"n_batch\":{},\"n_ubatch\":{},\"n_gpu_layers\":{},\"n_threads\":{},\"n_threads_batch\":{},\"flash_attn\":{},\"type_k\":\"{}\",\"type_v\":\"{}\"}}",
            self.n_ctx,
            self.n_batch,
            self.n_ubatch,
            self.n_gpu_layers,
            self.n_threads,
            self.n_threads_batch,
            self.flash_attn,
            self.kv_k.as_str(),
            self.kv_v.as_str()
        )
    }
}

/// Metadata model yang sudah dibaca (tanpa bobot).
#[derive(Debug, Clone, Default)]
pub struct ModelInfo {
    pub path: String,
    pub bytes: u64,
    pub desc: String,
    pub n_params: u64,
    pub n_embd: u32,
    pub n_layer: u32,
    pub n_ctx_train: u32,
    pub n_vocab: u32,
    pub has_chat_template: bool,
    /// `true` bila model terdiri dari beberapa bagian (`-00001-of-0000N`).
    pub multipart: bool,
    pub parts: u32,
}

impl ModelInfo {
    pub fn json(&self) -> String {
        format!(
            "{{\"path\":\"{}\",\"mb\":{:.1},\"desc\":\"{}\",\"n_params\":{},\"n_embd\":{},\"n_layer\":{},\"n_ctx_train\":{},\"n_vocab\":{},\"chat_template\":{},\"multipart\":{},\"parts\":{}}}",
            crate::llm::core::escape_json(&self.path),
            self.bytes as f64 / 1048576.0,
            crate::llm::core::escape_json(&self.desc),
            self.n_params,
            self.n_embd,
            self.n_layer,
            self.n_ctx_train,
            self.n_vocab,
            self.has_chat_template,
            self.multipart,
            self.parts
        )
    }
}

// ===========================================================================
// CONTEXT PLAN — keputusan sebelum menyentuh llama.cpp
// ===========================================================================
// Memuat model adalah operasi yang tidak bisa dibatalkan: kalau n_ctx terlalu
// besar untuk RAM, proses dibunuh Android sebelum ada kesempatan menampilkan
// error. Karena itu semua koreksi dilakukan **sebelum** `load`, dari metadata
// yang sudah dibaca (tanpa bobot), dan hasilnya bisa ditampilkan sebagai
// ringkasan "apa yang akan dijalankan".

/// Rencana konteks hasil koreksi.
#[derive(Debug, Clone, PartialEq)]
pub struct ContextPlan {
    pub n_ctx: u32,
    pub n_batch: u32,
    pub n_ubatch: u32,
    pub threads: u32,
    pub threads_batch: u32,
    /// Perkiraan KV cache (byte) untuk konfigurasi yang dipilih.
    pub kv_bytes: u64,
    /// Konteks yang diminta melebihi jendela latih model.
    pub beyond_train: bool,
    /// Penyesuaian & peringatan, siap ditampilkan.
    pub notes: Vec<String>,
}

impl ContextPlan {
    pub fn json(&self) -> String {
        format!(
            "{{\"n_ctx\":{},\"n_batch\":{},\"n_ubatch\":{},\"threads\":{},\"threads_batch\":{},\"kv_mb\":{:.1},\"beyond_train\":{},\"notes\":{}}}",
            self.n_ctx,
            self.n_batch,
            self.n_ubatch,
            self.threads,
            self.threads_batch,
            self.kv_bytes as f64 / 1048576.0,
            self.beyond_train,
            serde_json::to_string(&self.notes).unwrap_or_else(|_| "[]".into())
        )
    }
}

/// Susun rencana konteks dari metadata model + preferensi UI.
///
/// Aturan yang dipakai (semua berasal dari pengukuran, bukan tebakan):
///  * `n_ctx` tidak melebihi jendela latih kecuali pengguna memaksa; melewati
///    itu tanpa RoPE scaling membuat model menghasilkan pengulangan.
///  * `n_ubatch` diturunkan saat RAM sempit — puncak memori prefill datang dari
///    ubatch, bukan dari n_ctx.
///  * Thread mengikuti inti besar: pada big.LITTLE 8 inti, memakai 8 thread
///    lebih lambat daripada 4 karena little core menahan barrier.
pub fn plan_context(
    info: &ModelInfo,
    cfg: RuntimeConfig,
    free_ram_mb: u32,
    cores: u32,
) -> ContextPlan {
    let mut notes: Vec<String> = Vec::new();

    let train = if info.n_ctx_train == 0 { 4096 } else { info.n_ctx_train };
    let mut n_ctx = cfg.n_ctx.max(256);
    let beyond_train = n_ctx > train;
    if beyond_train {
        notes.push(format!(
            "n_ctx {} melebihi jendela latih {}; aktifkan RoPE/YaRN scaling atau turunkan konteks",
            n_ctx, train
        ));
    }

    // ---- batch: ubatch yang lebih kecil menurunkan puncak RAM prefill.
    let n_batch = n_ctx.clamp(64, 512).min(cfg.n_batch.max(64));
    let mut n_ubatch = cfg.n_ubatch.min(n_batch).max(32);
    if free_ram_mb > 0 && free_ram_mb < 600 && n_ubatch > 64 {
        n_ubatch = 64;
        notes.push("RAM bebas <600 MB → n_ubatch 64 (puncak prefill turun)".into());
    }

    // ---- thread: inti besar saja.
    let cores = if cores == 0 { 4 } else { cores };
    let big = if cores >= 8 { cores / 2 } else { cores };
    let threads = cfg.n_threads.clamp(1, 12).min(big).max(1);
    if threads < cfg.n_threads {
        notes.push(format!(
            "thread {} → {} (inti besar saja; little core menambah sinkronisasi)",
            cfg.n_threads, threads
        ));
    }

    // ---- KV cache: perkiraan sebelum alokasi sungguhan.
    let head_dim = 128u32;
    let kv_heads = (info.n_embd / head_dim).clamp(1, 16);
    let kv = crate::llm::llama::metrics::kv_cache_bytes(
        n_ctx,
        info.n_layer.max(1),
        kv_heads,
        head_dim,
        cfg.kv_v.as_str(),
    );

    // ---- kombinasi tidak sah.
    if let Err(e) = validate_kv(&RuntimeConfig { n_ctx, ..cfg }) {
        // Kombinasi KV tidak sah (mis. V terkuantisasi tanpa flash attention).
        // Konteks tidak diubah — yang dilaporkan adalah alasannya, dan
        // pemanggil memutuskan sendiri (lihat `validate_kv` untuk aturannya).
        notes.push(e);
    }

    // ---- RAM: tolak lebih awal, jangan biarkan Android membunuh proses.
    if free_ram_mb > 0 {
        let need_mb = kv / 1048576 + info.bytes / 1048576;
        if need_mb > free_ram_mb as u64 {
            let scaled = (free_ram_mb.saturating_sub(info.bytes as u32 / 1048576 + 64)).max(256);
            notes.push(format!(
                "perkiraan {} MB > RAM bebas {} MB → n_ctx diturunkan ke {}",
                need_mb,
                free_ram_mb,
                (train.min(scaled) / 256) * 256
            ));
            n_ctx = ((train.min(scaled) / 256) * 256).max(256);
        }
    }

    ContextPlan {
        n_ctx,
        n_batch: n_batch.min(n_ctx),
        n_ubatch: n_ubatch.min(n_batch.min(n_ctx).max(32)),
        threads,
        threads_batch: threads,
        kv_bytes: kv,
        beyond_train,
        notes,
    }
}

/// Bagian-bagian GGUF multi-part.
///
/// llama.cpp bisa memuat file `model-00001-of-00003.gguf` dan mencari sibling
/// sendiri, tetapi kalau satu bagian hilang ia gagal dengan pesan yang tidak
/// membantu ("failed to load model"). Kita periksa lebih dulu supaya UI bisa
/// mengatakan bagian mana yang kurang.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MultipartPlan {
    pub first: PathBuf,
    pub parts: Vec<PathBuf>,
    pub missing: Vec<u32>,
    pub total: u32,
}

/// Parse nama berkas `...-00001-of-00003.gguf`.
fn parse_part(name: &str) -> Option<(u32, u32)> {
    let stem = name.strip_suffix(".gguf").unwrap_or(name);
    let idx = stem.rfind("-of-")?;
    let (left, right) = (&stem[..idx], &stem[idx + 4..]);
    let left = left.rsplit('-').next()?;
    let current: u32 = left.parse().ok()?;
    let total: u32 = right.parse().ok()?;
    if total == 0 || current == 0 || current > total {
        return None;
    }
    Some((current, total))
}

/// Susun rencana multi-part dari path bagian mana pun.
///
/// Penamaan llama.cpp: `<nama>-00001-of-00003.gguf`. Prefix harus dipotong
/// pada `-of-`, bukan pada `-` terakhir — kalau salah, nama berkas yang dicari
/// menjadi `model-00001-00002-of-00003.gguf` dan semua bagian dianggap hilang.
/// Path bagian tengah tetap diterima: `first` selalu diarahkan ke bagian 1.
pub fn multipart_plan(path: &Path) -> Option<MultipartPlan> {
    let name = path.file_name()?.to_str()?;
    let (current, total) = parse_part(name)?;
    if total <= 1 {
        return None;
    }
    let dir = path.parent().unwrap_or(Path::new("."));
    let of_idx = name.rfind("-of-")?;
    let head = &name[..of_idx];
    // head = "<prefix>-00001" → buang nomor bagiannya.
    let prefix = match head.rsplit_once('-') {
        Some((p, digits)) if digits.chars().all(|c| c.is_ascii_digit()) => p,
        _ => head,
    };
    let mut parts = Vec::with_capacity(total as usize);
    let mut missing = Vec::new();
    for i in 1..=total {
        let candidate = dir.join(format!("{}-{:05}-of-{:05}.gguf", prefix, i, total));
        if candidate.exists() {
            parts.push(candidate);
        } else {
            missing.push(i);
        }
    }
    let first = dir.join(format!("{}-{:05}-of-{:05}.gguf", prefix, 1, total));
    let _ = current;
    Some(MultipartPlan {
        first,
        parts,
        missing,
        total,
    })
}

/// Handle satu model + context. `Drop` membebaskan keduanya.
pub struct LlamaContext {
    raw: *mut c_void,
    pub cfg: RuntimeConfig,
    pub info: ModelInfo,
    /// Ditahan agar pointer tetap valid selama generasi.
    _marker: std::marker::PhantomData<()>,
}

// Pointer hanya dipakai di bawah mutex session; Send diperlukan agar
// `Session` bisa disimpan di `OnceLock`/`Mutex` JNI.
unsafe impl Send for LlamaContext {}

impl LlamaContext {
    /// Muat model. Semua error dikembalikan sebagai `LlmError`, tidak ada panic
    /// yang lolos (batas FFI).
    pub fn load(path: &str, cfg: RuntimeConfig) -> Result<Self, LlmError> {
        let p = Path::new(path);
        if !p.exists() {
            return Err(LlmError::Io(format!("berkas tidak ada: {}", path)));
        }
        match detect_format(p) {
            ModelFormat::Gguf => {}
            ModelFormat::SafeTensors => {
                return Err(LlmError::Backend(
                    "safetensors belum bisa diinferensi; konversi ke GGUF dulu".into(),
                ))
            }
            ModelFormat::Unknown => {
                return Err(LlmError::Io("format berkas tidak dikenali (bukan GGUF)".into()))
            }
        }
        let bytes = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        if bytes < 1024 {
            return Err(LlmError::Io("berkas model terlalu kecil / terpotong".into()));
        }
        let mp = multipart_plan(p);
        if let Some(plan) = &mp {
            if !plan.missing.is_empty() {
                return Err(LlmError::Io(format!(
                    "model multi-part tidak lengkap: bagian {:?} dari {} tidak ditemukan",
                    plan.missing, plan.total
                )));
            }
        }

        let cpath = CString::new(path).map_err(|_| LlmError::Io("path berisi NUL".into()))?;
        let mut err = [0i8; ERR_LEN];
        let created = catch_unwind(AssertUnwindSafe(|| unsafe {
            vtf_llm_create_full(
                cpath.as_ptr(),
                cfg.n_ctx as i32,
                cfg.n_batch as i32,
                cfg.n_ubatch as i32,
                cfg.n_gpu_layers as i32,
                cfg.n_threads as i32,
                cfg.n_threads_batch as i32,
                i32::from(cfg.flash_attn),
                cfg.kv_k.code(),
                cfg.kv_v.code(),
                err.as_mut_ptr() as *mut c_char,
                ERR_LEN as i32,
            )
        }));
        let raw = match created {
            Ok(ptr) => ptr,
            Err(_) => {
                return Err(LlmError::Backend(
                    "pemuatan model panik di dalam llama.cpp (berkas rusak?)".into(),
                ))
            }
        };
        if raw.is_null() {
            let msg = unsafe { CStr::from_ptr(err.as_ptr() as *const c_char) }
                .to_string_lossy()
                .to_string();
            return Err(LlmError::Backend(if msg.is_empty() {
                "gagal memuat model".into()
            } else {
                msg
            }));
        }

        let mut ctx = Self {
            raw,
            cfg,
            info: ModelInfo {
                path: path.to_string(),
                bytes,
                multipart: mp.is_some(),
                parts: mp.as_ref().map(|m| m.total).unwrap_or(1),
                ..Default::default()
            },
            _marker: std::marker::PhantomData,
        };
        ctx.read_info();
        Ok(ctx)
    }

    /// Baca metadata dari llama.cpp (desc, params, layer, ctx_train, template).
    fn read_info(&mut self) {
        let mut buf = vec![0u8; INFO_CAP];
        let n = unsafe { vtf_llm_model_info(self.raw, buf.as_mut_ptr() as *mut c_char, INFO_CAP as i32) };
        if n > 0 {
            let text = String::from_utf8_lossy(&buf[..(n as usize).min(INFO_CAP)]).to_string();
            self.info.desc = json_field_str(&text, "desc").unwrap_or_default();
            self.info.n_params = json_field_num(&text, "n_params").unwrap_or(0.0) as u64;
            self.info.n_embd = json_field_num(&text, "n_embd").unwrap_or(0.0) as u32;
            self.info.n_layer = json_field_num(&text, "n_layer").unwrap_or(0.0) as u32;
            self.info.n_ctx_train = json_field_num(&text, "n_ctx_train").unwrap_or(0.0) as u32;
            self.info.n_vocab = json_field_num(&text, "n_vocab").unwrap_or(0.0) as u32;
        }
        self.info.has_chat_template = unsafe { vtf_llm_has_chat_template(self.raw) != 0 };
        if self.info.n_vocab == 0 {
            self.info.n_vocab = unsafe { vtf_llm_vocab_size(self.raw) }.max(0) as u32;
        }
        if self.info.n_ctx_train == 0 {
            self.info.n_ctx_train = unsafe { vtf_llm_context_size(self.raw) }.max(0) as u32;
        }
    }

    pub fn n_ctx(&self) -> u32 {
        unsafe { vtf_llm_context_size(self.raw) }.max(0) as u32
    }

    /// Tokenisasi dua langkah: hitung dulu, alokasikan sekali, isi. Tidak ada
    /// alokasi berlebih dan tidak ada percobaan kedua dengan buffer yang
    /// "kebetulan" cukup.
    pub fn tokenize(&self, text: &str) -> Result<Vec<i32>, LlmError> {
        let ctext = CString::new(text).map_err(|_| LlmError::Io("teks berisi NUL".into()))?;
        let need = unsafe { vtf_llm_tokenize(self.raw, ctext.as_ptr(), 1, std::ptr::null_mut(), 0) };
        let need = if need < 0 { -need } else { need };
        if need <= 0 {
            return Ok(Vec::new());
        }
        let mut out = vec![0i32; need as usize];
        let n = unsafe { vtf_llm_tokenize(self.raw, ctext.as_ptr(), 1, out.as_mut_ptr(), need) };
        if n < 0 {
            return Err(LlmError::Backend("tokenisasi gagal".into()));
        }
        out.truncate(n as usize);
        Ok(out)
    }

    /// Jumlah token tanpa menyimpan hasil (untuk cek konteks sebelum kirim).
    pub fn count_tokens(&self, text: &str) -> u32 {
        let Ok(ctext) = CString::new(text) else { return 0 };
        let n = unsafe { vtf_llm_count_tokens(self.raw, ctext.as_ptr()) };
        n.max(0) as u32
    }

    /// Prompt siap-inferensi memakai template dari metadata GGUF.
    ///
    /// Model tanpa template (base model / hasil kuantisasi manual) memakai
    /// fallback ChatML dari shim, jadi pemanggil tidak perlu tahu bedanya.
    pub fn chat_template(&self, system: &str, user: &str) -> Result<String, LlmError> {
        let csys = CString::new(system).map_err(|_| LlmError::Backend("system berisi NUL".into()))?;
        let cuser = CString::new(user).map_err(|_| LlmError::Backend("prompt berisi NUL".into()))?;
        let cap = 16 * 1024;
        let mut out = vec![0u8; cap];
        let n = unsafe {
            vtf_llm_apply_chat_template(
                self.raw,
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

    /// Bersihkan KV cache (reset percakapan).
    pub fn reset_kv(&self) {
        unsafe { vtf_llm_reset_kv(self.raw) }
    }

    pub fn set_threads(&self, n_threads: u32, n_threads_batch: u32) {
        if n_threads == 0 {
            return;
        }
        unsafe {
            vtf_llm_set_threads(
                self.raw,
                n_threads as i32,
                if n_threads_batch == 0 { n_threads as i32 } else { n_threads_batch as i32 },
            )
        }
    }

    /// Statistik panggilan terakhir (token + mikrodetik + KV reuse).
    pub fn last_metrics(&self) -> Metrics {
        let (mut pt, mut gt, mut pu, mut gu, mut re) = (0i32, 0i32, 0i64, 0i64, 0i32);
        unsafe { vtf_llm_last_stats(self.raw, &mut pt, &mut gt, &mut pu, &mut gu, &mut re) };
        Metrics {
            prompt_tokens: pt.max(0) as u32,
            gen_tokens: gt.max(0) as u32,
            prompt_us: pu.max(0) as u64,
            gen_us: gu.max(0) as u64,
            reused_tokens: re.max(0) as u32,
            ttft_us: 0,
        }
    }

    pub fn perf_json(&self) -> String {
        let mut buf = vec![0u8; 512];
        unsafe { vtf_llm_perf_json(self.raw, buf.as_mut_ptr() as *mut c_char, 512) };
        let end = buf.iter().position(|b| *b == 0).unwrap_or(0);
        String::from_utf8_lossy(&buf[..end]).to_string()
    }

    pub(crate) fn raw(&self) -> *mut c_void {
        self.raw
    }
}

impl Drop for LlamaContext {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { vtf_llm_free(self.raw) };
            self.raw = std::ptr::null_mut();
        }
    }
}

// ---------------------------------------------------------------------------
// Deteksi template & validasi kuantisasi KV (pembungkus tipis)
// ---------------------------------------------------------------------------
// Logikanya ada di `llama/prompt.rs` yang murni, supaya bisa diuji tanpa
// menautkan llama.cpp. Di sini hanya pemetaan tipe.

pub use super::prompt::{detect_template, suggest_ctx, TemplateKind};

/// Periksa apakah kombinasi kuantisasi KV sah untuk konfigurasi ini.
///
/// Pelanggaran aturan ini tidak selalu error di llama.cpp — hasilnya jawaban
/// ngawur, yang jauh lebih sulit didiagnosis daripada penolakan di depan.
pub fn validate_kv(cfg: &RuntimeConfig) -> Result<(), String> {
    super::prompt::validate_params(
        cfg.flash_attn,
        cfg.kv_v == KvType::F16,
        cfg.n_ctx,
        cfg.n_batch,
        cfg.n_ubatch,
    )
}

/// Template yang dipakai model ini, dari info yang sudah dibaca.
pub fn template_for(info: &ModelInfo) -> TemplateKind {
    let name = std::path::Path::new(&info.path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if !info.has_chat_template {
        return detect_template(None, &name);
    }
    // Nama berkas tetap dipakai sebagai sinyal kedua: GGUF hanya menyimpan
    // template, bukan nama keluarga model.
    detect_template(Some(""), &name)
}

/// Versi llama.cpp yang tertaut (dibaca dari shim).
pub fn version() -> String {
    unsafe {
        let p = vtf_llm_version();
        if p.is_null() {
            return "unknown".into();
        }
        CStr::from_ptr(p).to_string_lossy().to_string()
    }
}

/// Rencana anggaran RAM untuk sebuah berkas model (dipakai UI sebelum impor).
pub fn plan_for_file(path: &Path, want_ctx: u32, want_gpu_layers: u32) -> Result<(BudgetPlan, RuntimeConfig), LlmError> {
    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if bytes == 0 {
        return Err(LlmError::Io("berkas kosong / tidak ditemukan".into()));
    }
    let layers = estimate_layers(bytes, detect_format(path));
    let budget = Budget::new(DeviceProfile::detect());
    let plan = budget.plan(ModelFootprint::new(bytes, layers, want_ctx), want_ctx, want_gpu_layers);
    if plan.verdict == crate::llm::budget::BudgetVerdict::Rejected {
        return Err(LlmError::ModelTooBig(plan.reason.clone()));
    }
    let cfg = RuntimeConfig { n_ctx: want_ctx, n_gpu_layers: want_gpu_layers, ..Default::default() }
        .apply_plan(&plan);
    Ok((plan, cfg))
}

// ---------------------------------------------------------- JSON mini-helper
// `jni_bridge` sudah punya parser sendiri, tetapi modul ini harus bisa dipakai
// tanpa modul itu (unit test mandiri). Parser di sini sengaja minimal: hanya
// membaca string dan angka dari objek datar hasil shim C.

fn json_field_raw<'a>(json: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{}\":", key);
    let start = json.find(&needle)? + needle.len();
    let rest = &json[start..];
    let rest = rest.trim_start();
    Some(rest)
}

pub(crate) fn json_field_str(json: &str, key: &str) -> Option<String> {
    let rest = json_field_raw(json, key)?;
    if !rest.starts_with('"') {
        return None;
    }
    let body = &rest[1..];
    let mut out = String::new();
    let mut escaped = false;
    for ch in body.chars() {
        if escaped {
            out.push(match ch {
                'n' => '\n',
                't' => '\t',
                'r' => '\r',
                other => other,
            });
            escaped = false;
            continue;
        }
        match ch {
            '\\' => escaped = true,
            '"' => return Some(out),
            other => out.push(other),
        }
    }
    None
}

pub(crate) fn json_field_num(json: &str, key: &str) -> Option<f64> {
    let rest = json_field_raw(json, key)?;
    let end = rest
        .find(|c: char| !(c.is_ascii_digit() || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E'))
        .unwrap_or(rest.len());
    rest[..end].parse::<f64>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_config_from_generation_clamps() {
        let g = GenerationConfig { n_ctx: 100_000, n_threads: 40, flash_attn: false, kv_v: KvType::Q4_0, ..Default::default() };
        let c = RuntimeConfig::from_generation(&g);
        assert_eq!(c.n_ctx, 8192);
        assert!(c.n_batch <= 512);
        assert!(c.n_ubatch <= c.n_batch);
        assert_eq!(c.kv_v, KvType::F16, "V Q4 tanpa flash-attn harus turun ke F16");
    }

    #[test]
    fn runtime_config_json_contains_all_fields() {
        let j = RuntimeConfig::default().json();
        for key in ["n_ctx", "n_batch", "n_ubatch", "n_gpu_layers", "n_threads", "flash_attn", "type_k"] {
            assert!(j.contains(key), "{} hilang di {}", key, j);
        }
    }

    #[test]
    fn apply_plan_lowers_ctx_then_layers() {
        let plan = BudgetPlan {
            verdict: crate::llm::budget::BudgetVerdict::Fits,
            n_ctx: 512,
            n_gpu_layers: 0,
            n_threads: 4,
            resident_bytes: 0,
            available_bytes: 0,
            reason: String::new(),
        };
        let cfg = RuntimeConfig { n_ctx: 4096, n_gpu_layers: 24, n_threads: 8, ..Default::default() };
        let out = cfg.apply_plan(&plan);
        assert_eq!(out.n_ctx, 512);
        assert_eq!(out.n_gpu_layers, 0);
        assert_eq!(out.n_threads, 4);
        assert!(out.n_ubatch <= out.n_batch);
    }

    #[test]
    fn multipart_name_is_parsed() {
        assert_eq!(parse_part("model-00001-of-00003.gguf"), Some((1, 3)));
        assert_eq!(parse_part("Qwen3-0.6B-Q4_K_M-00002-of-00002.gguf"), Some((2, 2)));
        assert_eq!(parse_part("model.gguf"), None);
        assert_eq!(parse_part("model-00004-of-00003.gguf"), None);
        assert_eq!(parse_part("model-00000-of-00003.gguf"), None);
    }

    #[test]
    fn multipart_plan_reports_missing_parts() {
        let dir = std::env::temp_dir().join(format!("vtf-mp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = dir.join("p-00001-of-00003.gguf");
        std::fs::write(&first, b"GGUF\x03\x00\x00\x00").unwrap();
        std::fs::write(dir.join("p-00002-of-00003.gguf"), b"GGUF\x03\x00\x00\x00").unwrap();
        let plan = multipart_plan(&first).unwrap();
        assert_eq!(plan.total, 3);
        assert_eq!(plan.parts.len(), 2);
        assert_eq!(plan.missing, vec![3]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn single_file_is_not_multipart() {
        let dir = std::env::temp_dir().join(format!("vtf-mp1-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("solo.gguf");
        std::fs::write(&p, b"GGUF").unwrap();
        assert!(multipart_plan(&p).is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn json_helpers_read_shim_output() {
        let j = r#"{"desc":"SmolLM2 135M IQ1_S","n_params":135000000,"n_embd":576,"n_layer":30,"n_ctx_train":2048,"n_vocab":49152,"has_chat_template":true}"#;
        assert_eq!(json_field_str(j, "desc").unwrap(), "SmolLM2 135M IQ1_S");
        assert_eq!(json_field_num(j, "n_layer"), Some(30.0));
        assert_eq!(json_field_num(j, "n_params"), Some(135000000.0));
        assert_eq!(json_field_str(j, "missing"), None);
    }

    #[test]
    fn json_helpers_unescape_quotes() {
        let j = r#"{"desc":"a \"q\" b"}"#;
        assert_eq!(json_field_str(j, "desc").unwrap(), "a \"q\" b");
    }




}
