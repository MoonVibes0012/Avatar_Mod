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
}
