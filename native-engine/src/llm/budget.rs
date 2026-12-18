//! ============================================================================
//! BUDGET — pencegahan OOM untuk LLM lokal di HP
//! ============================================================================
//! Android membunuh proses WebView kalau RAM habis. Modul ini menghitung
//! anggaran SEBELUM model dimuat, bukan sesudahnya:
//!
//!   budget_total = min(ram_available * safety, app_heap_limit)
//!   budget_model = size_model + kv_cache(n_ctx) + overhead(n_layers)
//!
//! Kalau tidak muat: turunkan n_ctx, lalu turunkan n_gpu_layers, lalu tolak
//! dengan pesan yang bisa ditampilkan UI ("model terlalu besar").

use std::fs;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BudgetVerdict {
    /// Muat dengan konfigurasi yang diminta.
    Fits,
    /// Muat, tapi parameter harus diturunkan (lihat `BudgetPlan`).
    Reduced,
    /// Tidak muat sama sekali — jangan dimuat.
    Rejected,
}

#[derive(Debug, Clone, Copy)]
pub struct DeviceProfile {
    pub cpu_threads: u32,
    pub ram_total_mb: u64,
    pub ram_free_mb: u64,
    /// Perkiraan batas layer yang aman di GPU (Vulkan/OpenCL).
    pub recommended_gpu_layers: u32,
}

impl DeviceProfile {
    /// Deteksi sederhana tanpa dependensi Android: pakai /proc/meminfo & core count.
    pub fn detect() -> Self {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(4)
            .clamp(1, 12);
        let (total, free) = read_meminfo_mb();
        // GPU mobile: 0 layer adalah default paling aman; 20-30 layer untuk
        // perangkat dengan RAM lega (>= 6 GB) dan driver Vulkan stabil.
        let recommended = if free >= 4096 {
            32
        } else if free >= 2560 {
            20
        } else {
            0
        };
        Self {
            cpu_threads: threads,
            ram_total_mb: total,
            ram_free_mb: free,
            recommended_gpu_layers: recommended,
        }
    }

    /// Profil sintetis untuk test (tanpa membaca /proc).
    pub fn synthetic(cpu_threads: u32, ram_total_mb: u64, ram_free_mb: u64) -> Self {
        let recommended = if ram_free_mb >= 4096 {
            32
        } else if ram_free_mb >= 2560 {
            20
        } else {
            0
        };
        Self {
            cpu_threads,
            ram_total_mb,
            ram_free_mb,
            recommended_gpu_layers: recommended,
        }
    }
}

fn read_meminfo_mb() -> (u64, u64) {
    let text = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let mut total = 0;
    let mut available = 0;
    for line in text.lines() {
        let mut it = line.split_whitespace();
        match it.next() {
            Some("MemTotal:") => total = it.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0) / 1024,
            Some("MemAvailable:") => {
                available = it.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0) / 1024
            }
            _ => {}
        }
    }
    if total == 0 {
        total = 2048;
    }
    if available == 0 {
        available = total / 2;
    }
    (total, available)
}

#[derive(Debug, Clone, Copy)]
pub struct ModelFootprint {
    pub file_bytes: u64,
    pub n_layers: u32,
    pub n_ctx: u32,
    /// Ukuran tersimpan (mmap) + KV cache + scratch.
    pub resident_bytes: u64,
}

impl ModelFootprint {
    pub fn new(file_bytes: u64, n_layers: u32, n_ctx: u32) -> Self {
        Self::new_with(file_bytes, n_layers, n_ctx, 4096, KvType::F16)
    }

    /// Versi jujur: ukuran KV bergantung pada `hidden` model dan tipe KV.
    ///
    /// Versi lama menganggap semua model ber-`hidden` 4096 dan KV f16. Untuk
    /// model kecil (hidden 1024) itu melebih-lebihkan KV 4×, sehingga pratinjau
    /// anggaran menolak konteks yang sebenarnya muat. Untuk KV Q8_0/Q4_0
    /// (didukung shim lewat `VTF_KV_*`) angkanya juga salah arah yang sama.
    pub fn new_with(file_bytes: u64, n_layers: u32, n_ctx: u32, hidden: u32, kv: KvType) -> Self {
        let kv_bytes = estimate_kv_cache_bytes_kv(n_layers, n_ctx, hidden, kv);
        let scratch = 48 * 1024 * 1024; // buffer compute + tokenizer
        Self {
            file_bytes,
            n_layers,
            n_ctx,
            resident_bytes: file_bytes + kv_bytes + scratch,
        }
    }
}

/// Tipe KV cache yang benar-benar dipakai backend (`VTF_KV_*` di shim).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KvType {
    F16,
    Q8_0,
    Q4_0,
}

impl KvType {
    /// Byte per elemen dalam bentuk pecahan (pembilang, penyebut):
    /// f16 = 2, q8_0 = 1 + 2/32, q4_0 = 0,5 + 2/32. Bagian 2/32 adalah skala
    /// per blok 32 elemen.
    pub fn bytes_per_element(&self) -> (u64, u64) {
        match self {
            KvType::F16 => (2, 1),
            KvType::Q8_0 => (34, 32),
            KvType::Q4_0 => (18, 32),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            KvType::F16 => "f16",
            KvType::Q8_0 => "q8_0",
            KvType::Q4_0 => "q4_0",
        }
    }
}

/// KV cache ≈ 2 (K+V) * layers * ctx * hidden * byte_per_element.
pub fn estimate_kv_cache_bytes_kv(n_layers: u32, n_ctx: u32, hidden: u32, kv: KvType) -> u64 {
    let (num, den) = kv.bytes_per_element();
    let elements = 2u64
        .saturating_mul(n_layers as u64)
        .saturating_mul(n_ctx as u64)
        .saturating_mul(hidden as u64);
    elements.saturating_mul(num) / den
}

/// KV cache ≈ 2 (K+V) * layers * ctx * hidden * 2 byte (f16).
/// Dipertahankan untuk pemanggil lama; hidden 4096 adalah asumsi konservatif.
pub fn estimate_kv_cache_bytes(n_layers: u32, n_ctx: u32) -> u64 {
    estimate_kv_cache_bytes_kv(n_layers, n_ctx, 4096, KvType::F16)
}

#[derive(Debug, Clone)]
pub struct BudgetPlan {
    pub verdict: BudgetVerdict,
    pub n_ctx: u32,
    pub n_gpu_layers: u32,
    pub n_threads: u32,
    pub resident_bytes: u64,
    pub available_bytes: u64,
    pub reason: String,
}

pub struct Budget {
    pub available_bytes: u64,
    pub safety: f32,
    pub profile: DeviceProfile,
}

impl Budget {
    pub fn new(profile: DeviceProfile) -> Self {
        let safety = 0.55f32; // sisakan RAM untuk WebView, GC, dan sistem
        let available = ((profile.ram_free_mb as f32) * safety * 1024.0 * 1024.0) as u64;
        Self {
            available_bytes: available,
            safety,
            profile,
        }
    }

    pub fn with_available(available_bytes: u64, profile: DeviceProfile) -> Self {
        Self {
            available_bytes,
            safety: 1.0,
            profile,
        }
    }

    /// Rencanakan konfigurasi muat: turunkan ctx dulu, lalu GPU layers.
    pub fn plan(&self, footprint_hint: ModelFootprint, want_ctx: u32, want_gpu_layers: u32) -> BudgetPlan {
        let mut ctx = want_ctx.clamp(256, 8192);
        let mut gpu = want_gpu_layers.min(self.profile.recommended_gpu_layers);
        let mut reduced = false;

        loop {
            let fp = ModelFootprint::new(footprint_hint.file_bytes, footprint_hint.n_layers, ctx);
            if fp.resident_bytes <= self.available_bytes {
                return BudgetPlan {
                    verdict: if reduced { BudgetVerdict::Reduced } else { BudgetVerdict::Fits },
                    n_ctx: ctx,
                    n_gpu_layers: gpu,
                    n_threads: self.profile.cpu_threads,
                    resident_bytes: fp.resident_bytes,
                    available_bytes: self.available_bytes,
                    reason: if reduced {
                        "n_ctx diturunkan agar tidak OOM".to_string()
                    } else {
                        "muat".to_string()
                    },
                };
            }
            if ctx > 512 {
                ctx = (ctx / 2).max(512);
                reduced = true;
                continue;
            }
            if gpu > 0 {
                gpu /= 2;
                reduced = true;
                continue;
            }
            return BudgetPlan {
                verdict: BudgetVerdict::Rejected,
                n_ctx: ctx,
                n_gpu_layers: 0,
                n_threads: 1,
                resident_bytes: ModelFootprint::new(footprint_hint.file_bytes, footprint_hint.n_layers, ctx)
                    .resident_bytes,
                available_bytes: self.available_bytes,
                reason: "model lebih besar dari RAM tersedia; turunkan kuantisasi (Q4/Q3)".to_string(),
            };
        }
    }

    /// Cek cepat sebelum membaca berkas.
    pub fn can_load_file(&self, file_bytes: u64) -> bool {
        file_bytes < self.available_bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn small() -> DeviceProfile {
        DeviceProfile::synthetic(8, 8192, 4096)
    }

    #[test]
    fn kv_cache_scales_with_ctx_and_layers() {
        let a = estimate_kv_cache_bytes(32, 2048);
        let b = estimate_kv_cache_bytes(32, 4096);
        assert_eq!(b, a * 2);
        assert!(estimate_kv_cache_bytes(8, 2048) < a);
    }

    #[test]
    fn kv_type_shrinks_cache_in_the_right_order() {
        let f16 = estimate_kv_cache_bytes_kv(28, 4096, 4096, KvType::F16);
        let q8 = estimate_kv_cache_bytes_kv(28, 4096, 4096, KvType::Q8_0);
        let q4 = estimate_kv_cache_bytes_kv(28, 4096, 4096, KvType::Q4_0);
        assert!(f16 > q8, "q8_0 harus lebih kecil dari f16");
        assert!(q8 > q4, "q4_0 harus lebih kecil dari q8_0");
        // q8_0 ≈ setengah f16 (34/32 vs 2 byte per elemen) → ±6 %
        let ratio = q8 as f64 / f16 as f64;
        assert!(ratio > 0.5 && ratio < 0.56, "rasio q8/f16 = {ratio}");
    }

    #[test]
    fn small_hidden_is_not_overestimated() {
        // Model 0,5B (hidden 1024) dulu dihitung seperti 7B (hidden 4096).
        let small = estimate_kv_cache_bytes_kv(24, 4096, 1024, KvType::F16);
        let big = estimate_kv_cache_bytes_kv(24, 4096, 4096, KvType::F16);
        assert_eq!(big, small * 4, "hidden 4096 = 4× hidden 1024");
        // Pratinjau 0,5B: dulu memakai angka 7B → sekarang 4× lebih kecil.
        let legacy = estimate_kv_cache_bytes(24, 4096);
        assert_eq!(legacy, big);
        assert!(small < legacy);
    }

    #[test]
    fn legacy_constructor_still_means_f16_at_4096() {
        let a = ModelFootprint::new(1024, 32, 2048);
        let b = ModelFootprint::new_with(1024, 32, 2048, 4096, KvType::F16);
        assert_eq!(a.resident_bytes, b.resident_bytes);
        assert_eq!(a.n_ctx, b.n_ctx);
    }

    #[test]
    fn small_model_fits() {
        let budget = Budget::new(small());
        let fp = ModelFootprint::new(900 * 1024 * 1024, 24, 2048);
        let plan = budget.plan(fp, 2048, 0);
        assert_eq!(plan.verdict, BudgetVerdict::Fits);
        assert_eq!(plan.n_ctx, 2048);
    }

    #[test]
    fn huge_model_rejected_with_actionable_reason() {
        let budget = Budget::with_available(512 * 1024 * 1024, DeviceProfile::synthetic(8, 4096, 900));
        let fp = ModelFootprint::new(7 * 1024 * 1024 * 1024, 32, 4096);
        let plan = budget.plan(fp, 4096, 0);
        assert_eq!(plan.verdict, BudgetVerdict::Rejected);
        assert!(plan.reason.contains("kuantisasi"));
    }

    #[test]
    fn ctx_is_reduced_before_rejecting() {
        let budget = Budget::with_available(1400 * 1024 * 1024, DeviceProfile::synthetic(6, 4096, 2500));
        let fp = ModelFootprint::new(1100 * 1024 * 1024, 24, 4096);
        let plan = budget.plan(fp, 4096, 0);
        assert_ne!(plan.verdict, BudgetVerdict::Rejected);
        assert!(plan.n_ctx < 4096);
        assert_eq!(plan.verdict, BudgetVerdict::Reduced);
    }

    #[test]
    fn can_load_file_is_conservative() {
        let budget = Budget::with_available(100 * 1024 * 1024, DeviceProfile::synthetic(4, 2048, 200));
        assert!(budget.can_load_file(40 * 1024 * 1024));
        assert!(!budget.can_load_file(400 * 1024 * 1024));
    }
}
