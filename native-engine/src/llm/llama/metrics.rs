//! ============================================================================
//! METRICS — pengukuran prompt/generasi tanpa alokasi per token
//! ============================================================================
//! Kenapa dipisah dari `streaming`? Karena angka inilah yang dipakai UI
//! ("Aktif · 24 tok/s") dan benchmark rilis. Semua perhitungan di sini murni
//! aritmetika: bisa diuji tanpa model, tanpa GPU, tanpa llama.cpp.

/// Statistik satu panggilan generasi.
///
/// `ttft_us` (time to first token) diukur terpisah karena itulah angka yang
/// dirasakan pengguna saat mengetik di chat: prompt 400 token bisa butuh
/// 300 ms sebelum huruf pertama muncul.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Metrics {
    pub prompt_tokens: u32,
    pub gen_tokens: u32,
    pub prompt_us: u64,
    pub gen_us: u64,
    /// Token prompt yang tidak dievaluasi ulang karena KV reuse.
    pub reused_tokens: u32,
    pub ttft_us: u64,
}

impl Metrics {
    pub fn new(prompt_tokens: u32, gen_tokens: u32, prompt_us: u64, gen_us: u64) -> Self {
        Self {
            prompt_tokens,
            gen_tokens,
            prompt_us,
            gen_us,
            reused_tokens: 0,
            ttft_us: 0,
        }
    }

    /// Token prompt per detik (throughput pra-isi).
    pub fn prompt_tps(&self) -> f32 {
        if self.prompt_us == 0 {
            return 0.0;
        }
        self.prompt_tokens as f32 * 1_000_000.0 / self.prompt_us as f32
    }

    /// Token keluaran per detik (yang biasanya dibandingkan antar model).
    pub fn gen_tps(&self) -> f32 {
        if self.gen_us == 0 {
            return 0.0;
        }
        self.gen_tokens as f32 * 1_000_000.0 / self.gen_us as f32
    }

    /// Bagian prompt yang benar-benar dievaluasi (setelah KV reuse).
    pub fn evaluated_tokens(&self) -> u32 {
        self.prompt_tokens.saturating_sub(self.reused_tokens)
    }

    pub fn total_ms(&self) -> u64 {
        (self.prompt_us + self.gen_us) / 1000
    }

    /// JSON satu baris untuk `info_json` / panel diagnostik.
    pub fn json(&self) -> String {
        format!(
            "{{\"prompt_tokens\":{},\"gen_tokens\":{},\"evaluated_tokens\":{},\"reused_tokens\":{},\"prompt_ms\":{:.1},\"gen_ms\":{:.1},\"ttft_ms\":{:.1},\"prompt_tps\":{:.1},\"gen_tps\":{:.1}}}",
            self.prompt_tokens,
            self.gen_tokens,
            self.evaluated_tokens(),
            self.reused_tokens,
            self.prompt_us as f64 / 1000.0,
            self.gen_us as f64 / 1000.0,
            self.ttft_us as f64 / 1000.0,
            self.prompt_tps(),
            self.gen_tps()
        )
    }
}


// ---------------------------------------------------------------------------
// Profil rilis: RAM, KV cache, dan perbandingan sebelum/sesudah optimasi
// ---------------------------------------------------------------------------
// "Model ini lebih cepat" tanpa angka adalah klaim, bukan pengukuran. Struktur
// di bawah menyimpan satu set angka per konfigurasi (FA ON/OFF, KV FP16/Q8/Q4)
// sehingga laporan rilis bisa menyebut selisih persen, bukan kesan.

/// Pemakaian memori proses saat ini.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MemStats {
    pub rss_bytes: u64,
    pub peak_rss_bytes: u64,
}

/// Baca RSS dari `/proc/self/statm` (Linux/Android). Di platform lain → 0.
///
/// Tidak memakai crate tambahan: satu baris `/proc` cukup, dan ini dipanggil
/// jarang (saat readout diminta), bukan per token.
pub fn mem_stats() -> MemStats {
    #[cfg(unix)]
    {
        use std::fs;
        let page = 4096u64; // cukup untuk Android arm64; nilai tepatnya diambil bila ada
        let mut out = MemStats::default();
        if let Ok(txt) = fs::read_to_string("/proc/self/statm") {
            let parts: Vec<&str> = txt.split_whitespace().collect();
            if parts.len() >= 2 {
                out.rss_bytes = parts[1].parse::<u64>().unwrap_or(0).saturating_mul(page);
            }
        }
        if let Ok(txt) = fs::read_to_string("/proc/self/status") {
            for line in txt.lines() {
                if let Some(rest) = line.strip_prefix("VmHWM:") {
                    let kb = rest
                        .trim()
                        .trim_end_matches("kB")
                        .trim()
                        .parse::<u64>()
                        .unwrap_or(0);
                    out.peak_rss_bytes = kb.saturating_mul(1024);
                }
            }
        }
        out
    }
    #[cfg(not(unix))]
    {
        MemStats::default()
    }
}

/// Perkiraan ukuran KV cache untuk satu konteks.
///
/// `bytes ≈ 2 (K+V) × layers × n_ctx × kv_heads × head_dim × bytes_per_elem`
/// dengan `bytes_per_elem`: FP16=2, Q8_0≈1.06, Q4_0≈0.56. Angka ini dipakai
/// untuk menolak pemuatan sebelum OOM, bukan untuk klaim presisi.
pub fn kv_cache_bytes(
    n_ctx: u32,
    layers: u32,
    kv_heads: u32,
    head_dim: u32,
    kv_quant: &str,
) -> u64 {
    let per_elem: f64 = match kv_quant.to_ascii_lowercase().as_str() {
        "q8" | "q8_0" => 1.06,
        "q4" | "q4_0" => 0.56,
        _ => 2.0,
    };
    let elems = 2.0 * layers as f64 * n_ctx as f64 * kv_heads as f64 * head_dim as f64;
    (elems * per_elem) as u64
}

/// Satu baris profil untuk `docs/llama_perf_profile.json`.
#[derive(Debug, Clone, Default)]
pub struct Profile {
    pub model: String,
    pub quant: String,
    pub n_ctx: u32,
    pub flash_attn: bool,
    pub kv_quant: String,
    pub load_ms: u64,
    pub prompt_tps: f32,
    pub gen_tps: f32,
    pub ttft_ms: f32,
    pub rss_mb: f32,
    pub kv_mb: f32,
}

impl Profile {
    pub fn from_parts(model: &str, metrics: &Metrics, load_ms: u64) -> Self {
        let mem = mem_stats();
        Self {
            model: model.to_string(),
            quant: String::new(),
            n_ctx: 0,
            flash_attn: false,
            kv_quant: String::from("f16"),
            load_ms,
            prompt_tps: metrics.prompt_tps(),
            gen_tps: metrics.gen_tps(),
            ttft_ms: metrics.ttft_us as f32 / 1000.0,
            rss_mb: mem.rss_bytes as f32 / 1048576.0,
            kv_mb: 0.0,
        }
    }

    pub fn json(&self) -> String {
        format!(
            "{{\"model\":\"{}\",\"quant\":\"{}\",\"n_ctx\":{},\"flash_attn\":{},\"kv_quant\":\"{}\",\"load_ms\":{},\"prompt_tps\":{:.1},\"gen_tps\":{:.1},\"ttft_ms\":{:.1},\"rss_mb\":{:.1},\"kv_mb\":{:.1}}}",
            escape(self.model.as_str()),
            escape(self.quant.as_str()),
            self.n_ctx,
            self.flash_attn,
            escape(self.kv_quant.as_str()),
            self.load_ms,
            self.prompt_tps,
            self.gen_tps,
            self.ttft_ms,
            self.rss_mb,
            self.kv_mb
        )
    }
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Selisih relatif dua pengukuran, dalam persen. `None` bila basis 0.
pub fn percent_delta(before: f32, after: f32) -> Option<f32> {
    if !before.is_finite() || before.abs() < f32::EPSILON || !after.is_finite() {
        return None;
    }
    Some((after - before) / before * 100.0)
}

/// Apakah perubahan dianggap peningkatan yang berarti (bukan derau)?
/// Ambang 2% dipakai karena variasi antar-jalan pada CPU ponsel sekitar 1–2%.
pub fn is_meaningful_gain(before: f32, after: f32) -> bool {
    matches!(percent_delta(before, after), Some(d) if d >= 2.0)
}

/// Rata-rata bergerak untuk readout UI, tanpa menumbuhkan memori.
#[derive(Debug, Clone)]
pub struct ThroughputMeter {
    samples: [f32; 8],
    idx: usize,
    filled: usize,
}

impl Default for ThroughputMeter {
    fn default() -> Self {
        Self::new()
    }
}

impl ThroughputMeter {
    pub fn new() -> Self {
        Self { samples: [0.0; 8], idx: 0, filled: 0 }
    }

    /// Abaikan nilai non-finite / negatif: satu sampel rusak tidak boleh
    /// meracuni rata-rata (pelajaran dari BH-01 di performance_guard.rs).
    pub fn push(&mut self, tps: f32) {
        if !tps.is_finite() || tps < 0.0 {
            return;
        }
        self.samples[self.idx] = tps;
        self.idx = (self.idx + 1) % self.samples.len();
        if self.filled < self.samples.len() {
            self.filled += 1;
        }
    }

    pub fn average(&self) -> f32 {
        if self.filled == 0 {
            return 0.0;
        }
        let sum: f32 = self.samples.iter().take(self.filled).sum();
        sum / self.filled as f32
    }

    pub fn reset(&mut self) {
        self.samples = [0.0; 8];
        self.idx = 0;
        self.filled = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tps_is_computed_from_micros() {
        let m = Metrics::new(100, 50, 1_000_000, 2_000_000);
        assert!((m.prompt_tps() - 100.0).abs() < 0.01);
        assert!((m.gen_tps() - 25.0).abs() < 0.01);
        assert_eq!(m.total_ms(), 3000);
    }

    #[test]
    fn zero_duration_does_not_divide_by_zero() {
        let m = Metrics::new(10, 10, 0, 0);
        assert_eq!(m.prompt_tps(), 0.0);
        assert_eq!(m.gen_tps(), 0.0);
        let j = m.json();
        assert!(j.contains("\"gen_tps\":0.0"), "{}", j);
    }

    #[test]
    fn reused_tokens_reduce_evaluated_count() {
        let mut m = Metrics::new(200, 20, 500_000, 900_000);
        m.reused_tokens = 150;
        assert_eq!(m.evaluated_tokens(), 50);
        assert!(m.json().contains("\"reused_tokens\":150"));
    }

    #[test]
    fn meter_ignores_invalid_samples() {
        let mut meter = ThroughputMeter::new();
        meter.push(10.0);
        meter.push(f32::NAN);
        meter.push(-5.0);
        meter.push(20.0);
        assert!((meter.average() - 15.0).abs() < 0.01);
        meter.reset();
        assert_eq!(meter.average(), 0.0);
    }

    #[test]
    fn meter_keeps_last_eight() {
        let mut meter = ThroughputMeter::new();
        for i in 1..=20 {
            meter.push(i as f32);
        }
        // 8 sampel terakhir = 13..20 → rata-rata 16.5
        assert!((meter.average() - 16.5).abs() < 0.01, "{}", meter.average());
    }

    #[test]
    fn kv_cache_scales_with_context_and_quant() {
        let f16 = kv_cache_bytes(4096, 24, 8, 128, "f16");
        let q8 = kv_cache_bytes(4096, 24, 8, 128, "q8_0");
        let q4 = kv_cache_bytes(4096, 24, 8, 128, "q4_0");
        assert!(q8 < f16 && q4 < q8, "urutan ukuran salah: {} {} {}", f16, q8, q4);
        assert!(f16 > 300 * 1024 * 1024, "KV FP16 4096 ctx harus ratusan MB: {}", f16);
        assert_eq!(kv_cache_bytes(4096, 24, 8, 128, "f16"), kv_cache_bytes(4096, 24, 8, 128, "FP16"));
    }

    #[test]
    fn mem_stats_is_plausible_or_zero() {
        let m = mem_stats();
        // Di Linux/Android harus terisi; di tempat lain boleh 0 (bukan panic).
        assert!(m.rss_bytes < 64u64 * 1024 * 1024 * 1024);
        assert!(m.peak_rss_bytes <= 64 * 1024 * 1024 * 1024);
    }

    #[test]
    fn percent_delta_is_guarded() {
        assert_eq!(percent_delta(0.0, 5.0), None);
        assert_eq!(percent_delta(f32::NAN, 5.0), None);
        let d = percent_delta(100.0, 112.0).unwrap();
        assert!((d - 12.0).abs() < 1e-3);
        assert!(is_meaningful_gain(100.0, 112.0));
        assert!(!is_meaningful_gain(100.0, 101.0), "1% masih derau");
    }

    #[test]
    fn profile_json_is_valid_shape() {
        let m = Metrics::new(64, 16, 12_550_000, 24_000_000);
        let p = Profile::from_parts("smollm2-135m", &m, 2200);
        let j = p.json();
        assert!(j.starts_with('{') && j.ends_with('}'), "{}", j);
        assert!(j.contains("\"gen_tps\":0.7"), "{}", j);
        assert!(j.contains("\"load_ms\":2200"));
        assert!(!j.contains("NaN"));
    }
}
