//! ============================================================================
//! LOCAL LLM RUNTIME (native-engine/src/llm/)
//! ============================================================================
//!
//! LLM generatif lokal yang berjalan 100% di Rust:
//!   JS (WebView)  ->  Kotlin (JNI)  ->  Rust (modul ini)  ->  llama.cpp
//!
//! Aturan yang dipegang:
//!   1. Bobot model TIDAK PERNAH lewat JS. JS hanya mengirim teks/JSON.
//!   2. Semua anggaran memori dihitung dulu (budget.rs) supaya tidak OOM.
//!   3. Offloading CPU/GPU diatur lewat `n_gpu_layers` hasil `plan_layers()`.
//!   4. Build default TANPA llama.cpp (fitur `llm` mati) memakai backend stub,
//!      sehingga `cargo test` dan build NDK tetap jalan di CI tanpa 4 GB toolchain.
//!
//! Aktifkan backend asli:
//!   cargo build --release --features llm
//! (butuh /tmp/llama.cpp atau LLAMA_CPP_DIR mengarah ke source llama.cpp)

pub mod budget;
pub mod core;
pub mod gguf;
pub mod model_file;
pub mod optimizer;
pub mod perf;
pub mod quantizer;

// Bagian murni (grammar/metrics/sampling/streaming/think) selalu tersedia dan
// diuji tanpa llama.cpp; lapisan FFI-nya aktif saat fitur `llm` menyala.
pub mod llama;
#[cfg(feature = "llm")]
pub mod llama_backend;

// Stub TIDAK boleh ikut ke rilis Android. Kombinasi `jni-bridge` tanpa `llm`
// berarti APK akan menampilkan badge "stub" dan 0/5 probe — persis bug yang
// dilaporkan. Sekarang kombinasi itu gagal saat kompilasi, bukan saat dipakai.
#[cfg(all(feature = "jni-bridge", not(feature = "llm"), not(feature = "debug-stub")))]
compile_error!(
    "Build JNI tanpa backend LLM asli. Tambahkan --features llm,jni-bridge, \
     atau paksa stub untuk unit test dengan --features debug-stub."
);

#[cfg(not(feature = "llm"))]
pub mod stub_backend;

// jni_bridge selalu dikompilasi: bagian `handle_request` murni diuji di
// Linux, simbol JNI-nya hanya muncul saat fitur `jni-bridge` aktif.
pub mod jni_bridge;

pub use budget::{Budget, BudgetPlan, DeviceProfile, ModelFootprint};
pub use core::{GenerationConfig, GenerationResult, LlmError, LlmSession, PromptBuilder};
pub use model_file::{detect_format, ModelFormat};
pub use gguf::{GgufModel, GgufWritePlan, MetaValue, TensorInfo};
pub use optimizer::{OptimizePlan, OptimizeRequest, QuantTarget};
pub use perf::CpuTopology;

/// Versi modul LLM, ditampilkan di Pengaturan.
pub const LLM_VERSION: &str = concat!("vtf-llm/", env!("CARGO_PKG_VERSION"));

/// Pilih backend yang tersedia saat kompilasi.
pub fn backend_name() -> &'static str {
    #[cfg(feature = "llm")]
    {
        "llama.cpp"
    }
    #[cfg(not(feature = "llm"))]
    {
        "stub-debug"
    }
}

/// Info ringkas untuk UI Pengaturan (dipakai lewat JNI `nativeInfo`).
pub fn runtime_info() -> String {
    let profile = DeviceProfile::detect();
    let topo = CpuTopology::detect();
    format!(
        "{{\"backend\":\"{}\",\"version\":\"{}\",\"cpu_threads\":{},\"ram_total_mb\":{},\"ram_free_mb\":{},\"gpu_layers_max\":{},\"topology\":{}}}",
        backend_name(),
        env!("CARGO_PKG_VERSION"),
        profile.cpu_threads,
        profile.ram_total_mb,
        profile.ram_free_mb,
        profile.recommended_gpu_layers,
        topo.json()
    )
}
