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
        let kv = estimate_kv_cache_bytes(n_layers, n_ctx);
        let scratch = 48 * 1024 * 1024; // buffer compute + tokenizer
        Self {
            file_bytes,
            n_layers,
            n_ctx,
            resident_bytes: file_bytes + kv + scratch,
        }
    }
}

/// KV cache ≈ 2 (K+V) * layers * ctx * hidden * 2 byte (f16).
/// hidden diasumsikan 4096 untuk model 7B; model kecil otomatis lebih hemat
/// karena layers-nya lebih sedikit.
pub fn estimate_kv_cache_bytes(n_layers: u32, n_ctx: u32) -> u64 {
    let hidden: u64 = 4096;
    let bytes = 2u64
        .saturating_mul(n_layers as u64)
        .saturating_mul(n_ctx as u64)
        .saturating_mul(hidden)
        .saturating_mul(2);
    bytes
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
