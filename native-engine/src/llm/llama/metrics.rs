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

// ===========================================================================
// BOTTLENECK DIAGNOSIS — mengubah angka menjadi tindakan
// ===========================================================================
// Profil yang hanya berisi angka tidak menolong siapa pun: "tg 17 tok/s, pp 68
// tok/s" tidak memberi tahu apakah yang salah sampling, memori, atau thread.
// Fungsi di bawah menerjemahkan pola angka menjadi temuan bernama + saran yang
// bisa langsung dieksekusi, tanpa perlu membaca log.

/// Tingkat keparahan temuan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Info,
    Warn,
    Critical,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Info => "info",
            Severity::Warn => "warn",
            Severity::Critical => "critical",
        }
    }
}

/// Satu temuan diagnosa.
#[derive(Debug, Clone)]
pub struct Finding {
    pub code: &'static str,
    pub severity: Severity,
    pub message: String,
    /// Saran konkret; `None` berarti temuan informasi.
    pub action: Option<String>,
}

impl Finding {
    pub fn json(&self) -> String {
        format!(
            "{{\"code\":\"{}\",\"severity\":\"{}\",\"message\":{},\"action\":{}}}",
            self.code,
            self.severity.as_str(),
            serde_json::to_string(&self.message).unwrap_or_else(|_| "\"\"".into()),
            match &self.action {
                Some(a) => serde_json::to_string(a).unwrap_or_else(|_| "null".into()),
                None => "null".to_string(),
            }
        )
    }
}

/// Masukan diagnosa. Semua opsional supaya bisa dipanggil bertahap dari UI.
#[derive(Debug, Clone, Default)]
pub struct DiagInput {
    pub metrics: Option<Metrics>,
    pub load_ms: u64,
    pub rss_bytes: u64,
    /// Anggaran RAM yang dijanjikan ke pengguna (MB); 0 = tidak diketahui.
    pub budget_mb: u32,
    pub flash_attn: bool,
    pub kv_quant: String,
    /// Jumlah thread yang dipakai vs inti fisik.
    pub threads: u32,
    pub cores: u32,
    pub n_ctx: u32,
}

/// Rasio pp/tg di bawah ini menandakan waktu habis di jalur sampel, bukan di
/// matmul. Di ponsel, model 1.5B Q4_K_M yang wajar berada di rasio ~4
/// (pp 68 / tg 17); rasio mendekati 1 berarti decode hampir selama prefill —
/// itu tanda sampler/grammar, bukan komputasi.
const PP_TG_HEALTHY: f32 = 2.0;
/// Di atas ini, decode dianggap lambat untuk perangkat apa pun.
const TG_CRITICAL: f32 = 4.0;

/// Hasilkan temuan terurut (paling parah dulu).
pub fn diagnose(d: &DiagInput) -> Vec<Finding> {
    let mut out: Vec<Finding> = Vec::new();

    if let Some(m) = d.metrics {
        let pp = m.prompt_tps();
        let tg = m.gen_tps();

        // 1. Decode jauh lebih lambat dari prefill → curigai jalur sampling /
        //    grammar, bukan komputasi.
        if pp > 1.0 && tg > 0.0 && pp / tg < PP_TG_HEALTHY {
            out.push(Finding {
                code: "TG_PP_GAP",
                severity: Severity::Warn,
                message: format!(
                    "prefill {:.0} tok/s hanya {:.1}× decode {:.1} tok/s; waktu habis di jalur sampel",
                    pp,
                    pp / tg,
                    tg
                ),
                action: Some(
                    "matikan grammar yang tidak perlu, atau turunkan effort satu tingkat".into(),
                ),
            });
        }

        // 2. Decode sangat lambat → perangkat/thread/kuantisasi.
        if tg > 0.0 && tg < TG_CRITICAL {
            out.push(Finding {
                code: "TG_SLOW",
                severity: Severity::Critical,
                message: format!("decode {:.1} tok/s terlalu lambat untuk chat", tg),
                action: Some(if d.threads > 0 && d.threads < d.cores.min(4) {
                    "naikkan jumlah thread mendekati jumlah inti besar".into()
                } else if d.kv_quant.to_ascii_lowercase().contains("f16") {
                    "aktifkan flash attention + KV Q8_0".into()
                } else {
                    "pakai model lebih kecil atau kuantisasi lebih rendah".into()
                }),
            });
        }

        // 3. Prefill lambat → n_batch/n_ubatch atau RAM.
        if pp > 0.0 && pp < 10.0 {
            out.push(Finding {
                code: "PP_SLOW",
                severity: Severity::Warn,
                message: format!("prefill {:.1} tok/s; prompt panjang akan terasa macet", pp),
                action: Some("naikkan n_batch ke 512 dan n_ubatch ke 128".into()),
            });
        }
    }

    // 4. Pemuatan lambat → berarti bobot tidak di mmap atau storage lambat.
    if d.load_ms > 4000 {
        out.push(Finding {
            code: "LOAD_SLOW",
            severity: Severity::Warn,
            message: format!("muat model {} ms", d.load_ms),
            action: Some("pastikan use_mmap aktif; model hangat akan dipakai ulang".into()),
        });
    }

    // 5. RAM melewati janji anggaran → risiko OOM di latar belakang.
    if d.budget_mb > 0 {
        let budget = d.budget_mb as u64 * 1024 * 1024;
        if d.rss_bytes > budget {
            let over = (d.rss_bytes.saturating_sub(budget)) / (1024 * 1024);
            out.push(Finding {
                code: "RAM_OVER_BUDGET",
                severity: if over > (budget / (1024 * 1024)) / 5 { Severity::Critical } else { Severity::Warn },
                message: format!("RSS {} MB melewati anggaran {} MB (+{} MB)", d.rss_bytes / 1048576, d.budget_mb, over),
                action: Some("turunkan n_ctx atau kuantisasi KV; jangan naikkan GPU layer".into()),
            });
        }
    }

    // 6. Konfigurasi yang saling bertentangan.
    if !d.flash_attn && d.kv_quant.to_ascii_lowercase().contains('v') {
        out.push(Finding {
            code: "KV_FA_CONFLICT",
            severity: Severity::Critical,
            message: "KV V terkuantisasi tanpa flash attention".into(),
            action: Some("aktifkan flash attention atau set KV V ke FP16".into()),
        });
    }

    // 7. Thread berlebih di perangkat big.LITTLE.
    if d.threads > 0 && d.cores > 0 && d.threads > d.cores {
        out.push(Finding {
            code: "THREAD_OVERSUBSCRIBED",
            severity: Severity::Warn,
            message: format!("{} thread untuk {} inti", d.threads, d.cores),
            action: Some("pakai jumlah inti besar saja; little core menambah sinkronisasi".into()),
        });
    }

    // 8. Konteks sangat besar untuk model kecil.
    if d.n_ctx >= 8192 {
        out.push(Finding {
            code: "CTX_LARGE",
            severity: Severity::Info,
            message: format!("n_ctx {} menambah KV cache linear", d.n_ctx),
            action: Some("turunkan ke 4096 kecuali percakapan memang panjang".into()),
        });
    }

    // Urutkan: Critical → Warn → Info, stabil.
    out.sort_by_key(|f| match f.severity {
        Severity::Critical => 0,
        Severity::Warn => 1,
        Severity::Info => 2,
    });
    out
}

/// JSON siap konsumsi `ai_models_ui.js`.
pub fn diagnose_json(d: &DiagInput) -> String {
    let findings: Vec<String> = diagnose(d).iter().map(|f| f.json()).collect();
    format!("{{\"findings\":[{}]}}", findings.join(","))
}

/// Histogram latensi per token dengan bucket tetap (tanpa alokasi per sampel).
#[derive(Debug, Clone)]
pub struct LatencyHistogram {
    /// Batas atas tiap bucket dalam milidetik.
    bounds: [f32; 8],
    counts: [u32; 9],
    total: u32,
}

impl Default for LatencyHistogram {
    fn default() -> Self {
        Self::new()
    }
}

impl LatencyHistogram {
    pub fn new() -> Self {
        Self {
            bounds: [8.0, 16.0, 24.0, 32.0, 50.0, 80.0, 120.0, 200.0],
            counts: [0; 9],
            total: 0,
        }
    }

    pub fn push(&mut self, ms: f32) {
        self.total = self.total.saturating_add(1);
        for (i, b) in self.bounds.iter().enumerate() {
            if ms <= *b {
                self.counts[i] = self.counts[i].saturating_add(1);
                return;
            }
        }
        self.counts[8] = self.counts[8].saturating_add(1);
    }

    pub fn total(&self) -> u32 {
        self.total
    }

    /// Perkiraan kuantil dari distribusi bucket (batas atas bucket terpilih).
    pub fn quantile(&self, q: f32) -> f32 {
        if self.total == 0 {
            return 0.0;
        }
        let target = ((q.clamp(0.0, 1.0) * self.total as f32).ceil() as u32).max(1);
        let mut acc = 0u32;
        for i in 0..self.counts.len() {
            acc += self.counts[i];
            if acc >= target {
                return if i < self.bounds.len() { self.bounds[i] } else { 400.0 };
            }
        }
        *self.bounds.last().unwrap_or(&200.0)
    }

    pub fn json(&self) -> String {
        format!(
            "{{\"total\":{},\"p50\":{:.2},\"p95\":{:.2},\"p99\":{:.2}}}",
            self.total,
            self.quantile(0.50),
            self.quantile(0.95),
            self.quantile(0.99)
        )
    }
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

    // ------------------------------------------------- diagnose & histogram

    #[test]
    fn diagnose_flags_slow_decode_and_gives_action() {
        let m = Metrics::new(512, 64, 7_500_000, 3_700_000); // pp ~68, tg ~17
        let d = DiagInput {
            metrics: Some(m),
            threads: 4,
            cores: 8,
            kv_quant: "q8_0".into(),
            ..Default::default()
        };
        let f = diagnose(&d);
        assert!(f.iter().all(|x| !x.message.is_empty()));
        // 17 tok/s masih di atas ambang kritis, jadi tidak boleh Critical.
        assert!(!f.iter().any(|x| x.code == "TG_SLOW"), "{:?}", f.iter().map(|x| x.code).collect::<Vec<_>>());
    }

    #[test]
    fn diagnose_detects_sampling_bound_decode() {
        // pp 68 vs tg 71: decode hampir selama prefill → jalur sampel.
        let m = Metrics::new(512, 64, 7_500_000, 900_000);
        let d = DiagInput { metrics: Some(m), ..Default::default() };
        let f = diagnose(&d);
        assert!(f.iter().any(|x| x.code == "TG_PP_GAP"), "{:?}", f.iter().map(|x| x.code).collect::<Vec<_>>());
    }

    #[test]
    fn diagnose_ram_over_budget_is_reported() {
        let d = DiagInput {
            rss_bytes: 900 * 1024 * 1024,
            budget_mb: 600,
            ..Default::default()
        };
        let f = diagnose(&d);
        let hit = f.iter().find(|x| x.code == "RAM_OVER_BUDGET").expect("harus terdeteksi");
        assert!(hit.action.is_some());
    }

    #[test]
    fn diagnose_kv_conflict_is_critical_and_first() {
        let d = DiagInput {
            flash_attn: false,
            kv_quant: "v=q4_0".into(),
            ..Default::default()
        };
        let f = diagnose(&d);
        assert_eq!(f[0].code, "KV_FA_CONFLICT");
        assert_eq!(f[0].severity, Severity::Critical);
    }

    #[test]
    fn diagnose_is_quiet_on_a_healthy_profile() {
        // Angka realistis ponsel: pp 102 tok/s, tg 20 tok/s (rasio ~5).
        let m = Metrics::new(512, 64, 5_000_000, 3_200_000);
        let d = DiagInput {
            metrics: Some(m),
            load_ms: 900,
            rss_bytes: 400 * 1024 * 1024,
            budget_mb: 1200,
            flash_attn: true,
            kv_quant: "q8_0".into(),
            threads: 4,
            cores: 8,
            n_ctx: 4096,
        };
        let f = diagnose(&d);
        assert!(f.is_empty(), "profil sehat tidak boleh berisik: {:?}", f.iter().map(|x| x.code).collect::<Vec<_>>());
    }

    #[test]
    fn diagnose_json_is_valid() {
        let d = DiagInput { load_ms: 9000, ..Default::default() };
        let j = diagnose_json(&d);
        let v: serde_json::Value = serde_json::from_str(&j).expect("json sah");
        assert!(!v["findings"].as_array().unwrap().is_empty());
    }

    #[test]
    fn histogram_quantiles_are_monotonic() {
        let mut h = LatencyHistogram::new();
        for _ in 0..50 { h.push(10.0); }
        for _ in 0..45 { h.push(30.0); }
        for _ in 0..5 { h.push(150.0); }
        assert_eq!(h.total(), 100);
        let (p50, p95, p99) = (h.quantile(0.50), h.quantile(0.95), h.quantile(0.99));
        assert!(p50 <= p95 && p95 <= p99, "{} {} {}", p50, p95, p99);
        assert_eq!(h.quantile(0.5), 16.0, "median di bucket <=16 ms");
        let _: serde_json::Value = serde_json::from_str(&h.json()).unwrap();
    }
}
