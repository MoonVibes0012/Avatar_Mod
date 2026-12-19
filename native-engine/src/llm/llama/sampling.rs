//! ============================================================================
//! SAMPLING — rantai sampler yang sama dengan shim C, diuji di sisi Rust
//! ============================================================================
//! Urutan sampler adalah bagian dari *kontrak kualitas*: grammar dulu (batasi
//! bentuk), penalty, lalu top-k/top-p/min-p, terakhir temperature + dist.
//! Kalau urutan berubah, model kecil bisa lolos grammar tapi menghasilkan
//! distribusi aneh (mis. token terlarang dengan probabilitas tinggi).

/// Konfigurasi sampler satu panggilan.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SamplerConfig {
    pub temperature: f32,
    pub top_k: u32,
    pub top_p: f32,
    pub min_p: f32,
    pub repeat_penalty: f32,
    pub frequency_penalty: f32,
    pub presence_penalty: f32,
    /// 0 = seed acak dari llama.cpp (LLAMA_DEFAULT_SEED).
    pub seed: u32,
}

impl Default for SamplerConfig {
    fn default() -> Self {
        Self {
            temperature: 0.7,
            top_k: 40,
            top_p: 0.9,
            min_p: 0.05,
            repeat_penalty: 1.1,
            frequency_penalty: 0.0,
            presence_penalty: 0.0,
            seed: 0,
        }
    }
}

impl SamplerConfig {
    /// Clamp nilai ekstrem. Dipanggil dari `GenOptions::validate`, bukan dari
    /// UI: UI boleh mengirim apa pun, backend tetap aman.
    pub fn validate(&mut self) {
        self.temperature = clamp_finite(self.temperature, 0.0, 2.0, 0.7);
        self.top_k = self.top_k.clamp(1, 200);
        self.top_p = clamp_finite(self.top_p, 0.05, 1.0, 0.9);
        self.min_p = clamp_finite(self.min_p, 0.0, 1.0, 0.05);
        self.repeat_penalty = clamp_finite(self.repeat_penalty, 0.5, 2.0, 1.1);
        self.frequency_penalty = clamp_finite(self.frequency_penalty, 0.0, 2.0, 0.0);
        self.presence_penalty = clamp_finite(self.presence_penalty, 0.0, 2.0, 0.0);
    }

    /// Temperature ~0 berarti greedy: distribusi dilewati sepenuhnya.
    pub fn is_greedy(&self) -> bool {
        self.temperature <= 0.01
    }

    /// Apakah sampler penalty perlu dipasang? Menghindari sampler kosong yang
    /// hanya menambah overhead per token.
    pub fn needs_penalties(&self) -> bool {
        self.repeat_penalty > 1.0 || self.frequency_penalty != 0.0 || self.presence_penalty != 0.0
    }

    /// Rantai sampler dalam bentuk nama — dipakai tes & readout UI.
    pub fn chain_names(&self, with_grammar: bool) -> Vec<&'static str> {
        let mut v = Vec::with_capacity(7);
        if with_grammar {
            v.push("grammar");
        }
        if self.needs_penalties() {
            v.push("penalties");
        }
        if self.is_greedy() {
            v.push("greedy");
            return v;
        }
        v.push("top_k");
        v.push("top_p");
        v.push("min_p");
        v.push("temp");
        v.push("dist");
        v
    }

    /// Profil untuk model 0.1B: penalty lebih tinggi & distribusi lebih sempit,
    /// karena model sekecil itu mudah mengulang dan "kabur" di ekor distribusi.
    pub fn tiny_model_profile() -> Self {
        Self {
            temperature: 0.55,
            top_k: 32,
            top_p: 0.85,
            min_p: 0.08,
            repeat_penalty: 1.25,
            frequency_penalty: 0.1,
            presence_penalty: 0.0,
            seed: 0,
        }
    }

    pub fn json(&self) -> String {
        format!(
            "{{\"temperature\":{:.2},\"top_k\":{},\"top_p\":{:.2},\"min_p\":{:.2},\"repeat_penalty\":{:.2},\"frequency_penalty\":{:.2},\"presence_penalty\":{:.2},\"seed\":{}}}",
            self.temperature,
            self.top_k,
            self.top_p,
            self.min_p,
            self.repeat_penalty,
            self.frequency_penalty,
            self.presence_penalty,
            self.seed
        )
    }
}


// ---------------------------------------------------------------------------
// Tingkat upaya (Effort) — cermin dari js/ai/effort_engine.js
// ---------------------------------------------------------------------------
// Kenapa di Rust juga? Karena angka yang dipakai sampler adalah angka yang
// diputuskan di sini. Kalau UI mengirim "Ultra" tetapi backend memakai default
// 0.7/40/0.9, label di layar berbohong. Satu tabel, dua bahasa, satu uji
// paritas (lihat `effort_matches_js_table` di bawah).

/// Lima tingkat usaha. Urutan `index()` dipakai untuk aturan "tidak boleh
/// turun" di guardrail.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Effort {
    Low,
    #[default]
    Medium,
    High,
    VeryHigh,
    Ultra,
}

impl Effort {
    /// Nama yang toleran: Indonesia/Inggris, angka 1–5, tanda hubung/spasi.
    /// Sengaja bukan `FromStr` karena menerima banyak alias longgar.
    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Option<Self> {
        let norm: String = s
            .trim()
            .to_lowercase()
            .chars()
            .filter(|c| c.is_alphanumeric())
            .collect();
        match norm.as_str() {
            "low" | "rendah" | "fast" | "cepat" | "1" => Some(Effort::Low),
            "medium" | "menengah" | "normal" | "2" => Some(Effort::Medium),
            "high" | "tinggi" | "3" => Some(Effort::High),
            "veryhigh" | "sangattinggi" | "4" => Some(Effort::VeryHigh),
            "ultra" | "maksimal" | "max" | "5" => Some(Effort::Ultra),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Effort::Low => "low",
            Effort::Medium => "medium",
            Effort::High => "high",
            Effort::VeryHigh => "veryhigh",
            Effort::Ultra => "ultra",
        }
    }

    pub fn index(self) -> u8 {
        match self {
            Effort::Low => 0,
            Effort::Medium => 1,
            Effort::High => 2,
            Effort::VeryHigh => 3,
            Effort::Ultra => 4,
        }
    }

    /// Berapa kali tool-call diulang setelah kegagalan terstruktur.
    pub fn retries(self) -> u32 {
        match self {
            Effort::Low => 0,
            Effort::Medium => 2,
            Effort::High => 2,
            Effort::VeryHigh => 3,
            Effort::Ultra => 5,
        }
    }

    /// Anggaran token jawaban (bukan termasuk blok pikir).
    pub fn max_tokens(self) -> u32 {
        match self {
            Effort::Low => 192,
            Effort::Medium => 256,
            Effort::High => 320,
            Effort::VeryHigh => 384,
            Effort::Ultra => 512,
        }
    }

    /// Panjang minimum blok pikir (karakter). 0 = tidak dipaksa.
    /// Anggaran token untuk blok pikir. 0 = thinking dimatikan.
    /// Angka ini masih dipotong ke `n_ctx` oleh `Session::think_budget`.
    pub fn max_think_tokens(self) -> u32 {
        match self {
            Effort::Low => 0,
            Effort::Medium => 320,
            Effort::High => 512,
            Effort::VeryHigh => 768,
            Effort::Ultra => 1024,
        }
    }

    pub fn min_think_chars(self) -> usize {
        match self {
            Effort::Low => 0,
            Effort::Medium => 0,
            Effort::High => 0,
            Effort::VeryHigh => 24,
            Effort::Ultra => 48,
        }
    }

    /// Apakah grammar JSON dipaksa untuk semua tool call.
    pub fn force_grammar(self) -> bool {
        self.index() >= Effort::VeryHigh.index()
    }
}

/// Sinyal untuk penyesuaian sampler di luar tabel effort.
#[derive(Debug, Clone, Copy)]
pub struct AdaptSignals {
    /// 0..1 — seberapa penuh jendela konteks saat permintaan masuk.
    pub ctx_fill: f32,
    /// Ukuran model (miliar parameter); 0.0 = tidak diketahui.
    pub params_b: f32,
    /// Tingkat usaha; dipakai untuk menahan penyesuaian pada mode cepat.
    pub effort: Effort,
}

impl Default for AdaptSignals {
    fn default() -> Self {
        Self { ctx_fill: 0.0, params_b: 0.0, effort: Effort::Medium }
    }
}

/// Sesuaikan sampler dari tabel effort berdasarkan dua sinyal runtime.
///
/// Kebijakan ini sengaja tinggal di `sampling.rs`, bukan di router, karena ia
/// murni numerik: batas bawah/atas setiap parameter adalah milik sampler.
/// Router hanya memutuskan *kapan* memanggil dan bagaimana menjelaskannya.
///
/// Mengembalikan `(sampler, alasan)`; alasan dipakai UI untuk menjawab
/// "kenapa setelan saya berubah?".
pub fn adapt(base: SamplerConfig, sig: AdaptSignals) -> (SamplerConfig, Vec<String>) {
    let mut s = base;
    let mut why: Vec<String> = Vec::new();

    // Konteks hampir penuh: distribusi disempitkan supaya model tidak
    // "menebak" ketika instruksi awal sudah jauh di belakang jendela.
    if sig.ctx_fill > 0.85 {
        s.top_p = (s.top_p - 0.10).max(0.50);
        s.min_p = (s.min_p + 0.02).min(0.25);
        s.temperature = (s.temperature - 0.05).max(0.10);
        why.push(format!(
            "konteks {:.0}% → top_p {:.2}, min_p {:.2}, temp {:.2}",
            sig.ctx_fill * 100.0,
            s.top_p,
            s.min_p,
            s.temperature
        ));
    }

    // Model sangat kecil mengulang lebih mudah; penalti dinaikkan sedikit.
    // Batas 1.45 penting: di atas itu model 1B mulai menghindari kata umum
    // ("yang", "dan") dan kalimatnya jadi canggung.
    if sig.params_b > 0.0 && sig.params_b < 0.6 {
        s.repeat_penalty = (s.repeat_penalty + 0.05).min(1.45);
        s.temperature = (s.temperature - 0.05).max(0.10);
        why.push("model <0.6B → suhu turun, penalti repetisi naik".into());
    } else if sig.params_b > 0.0 && sig.params_b < 3.0 {
        s.repeat_penalty = (s.repeat_penalty + 0.02).min(1.45);
    }

    // Mode cepat tidak boleh ikut menyempit: pengguna memilih "fast" untuk
    // kecepatan, dan top_p rendah menambah panjang jawaban.
    if matches!(sig.effort, Effort::Low) && sig.ctx_fill <= 0.85 {
        s.top_p = s.top_p.max(0.80);
    }

    s.repeat_penalty = s.repeat_penalty.clamp(1.0, 1.9);
    s.temperature = s.temperature.clamp(0.05, 1.5);
    s.top_p = s.top_p.clamp(0.30, 1.0);
    s.min_p = s.min_p.clamp(0.0, 0.5);
    (s, why)
}

impl SamplerConfig {
    /// Rantai sampler untuk satu tingkat usaha. Nilai ini WAJIB sama dengan
    /// tabel `PRESETS` di js/ai/effort_engine.js.
    pub fn for_effort(e: Effort) -> Self {
        let (temperature, top_k, top_p, min_p, repeat_penalty, frequency_penalty) = match e {
            Effort::Low => (0.7, 40u32, 0.9f32, 0.02f32, 1.08f32, 0.0f32),
            Effort::Medium => (0.5, 40, 0.92, 0.03, 1.12, 0.0),
            Effort::High => (0.35, 50, 0.95, 0.05, 1.15, 0.05),
            Effort::VeryHigh => (0.2, 64, 0.95, 0.06, 1.18, 0.08),
            Effort::Ultra => (0.1, 80, 0.97, 0.08, 1.2, 0.1),
        };
        let mut cfg = Self {
            temperature,
            top_k,
            top_p,
            min_p,
            repeat_penalty,
            frequency_penalty,
            presence_penalty: 0.0,
            seed: 0,
        };
        cfg.validate();
        cfg
    }

    /// Ganti nilai sampler dengan preset tingkat lain, tanpa menyentuh seed.
    pub fn apply_effort(&mut self, e: Effort) {
        let seed = self.seed;
        *self = Self::for_effort(e);
        self.seed = seed;
    }
}

fn clamp_finite(v: f32, lo: f32, hi: f32, fallback: f32) -> f32 {
    if !v.is_finite() {
        return fallback;
    }
    v.clamp(lo, hi)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_within_bounds() {
        let mut s = SamplerConfig::default();
        s.validate();
        assert_eq!(s, SamplerConfig::default());
    }

    #[test]
    fn extreme_values_are_clamped() {
        let mut s = SamplerConfig {
            temperature: 99.0,
            top_k: 0,
            top_p: 0.0,
            min_p: -1.0,
            repeat_penalty: 0.0,
            frequency_penalty: 9.0,
            presence_penalty: -3.0,
            seed: 7,
        };
        s.validate();
        assert_eq!(s.temperature, 2.0);
        assert_eq!(s.top_k, 1);
        assert_eq!(s.top_p, 0.05);
        assert_eq!(s.min_p, 0.0);
        assert_eq!(s.repeat_penalty, 0.5);
        assert_eq!(s.frequency_penalty, 2.0);
        assert_eq!(s.presence_penalty, 0.0);
    }

    #[test]
    fn nan_temperature_falls_back() {
        let mut s = SamplerConfig { temperature: f32::NAN, ..Default::default() };
        s.validate();
        assert!((s.temperature - 0.7).abs() < 1e-6);
        assert!(!s.is_greedy());
    }

    #[test]
    fn zero_temperature_is_greedy_chain() {
        let s = SamplerConfig { temperature: 0.0, ..Default::default() };
        assert!(s.is_greedy());
        assert_eq!(s.chain_names(false), vec!["penalties", "greedy"]);
    }

    #[test]
    fn chain_order_puts_grammar_first() {
        let s = SamplerConfig::default();
        assert_eq!(
            s.chain_names(true),
            vec!["grammar", "penalties", "top_k", "top_p", "min_p", "temp", "dist"]
        );
    }

    #[test]
    fn no_penalty_sampler_when_neutral() {
        let s = SamplerConfig {
            repeat_penalty: 1.0,
            ..Default::default()
        };
        assert!(!s.needs_penalties());
        assert_eq!(s.chain_names(false)[0], "top_k");
    }

    #[test]
    fn tiny_profile_is_stricter_than_default() {
        let t = SamplerConfig::tiny_model_profile();
        let d = SamplerConfig::default();
        assert!(t.repeat_penalty > d.repeat_penalty, "penalty harus lebih tinggi");
        assert!(t.top_p < d.top_p, "distribusi harus lebih sempit");
        assert!(t.temperature < d.temperature);
    }

    #[test]
    fn json_is_parseable_shape() {
        let j = SamplerConfig::default().json();
        assert!(j.starts_with('{') && j.ends_with('}'), "{}", j);
        assert!(j.contains("\"top_k\":40"));
    }

    #[test]
    fn effort_table_is_monotonic() {
        let levels = [Effort::Low, Effort::Medium, Effort::High, Effort::VeryHigh, Effort::Ultra];
        let mut prev_temp = f32::INFINITY;
        let mut prev_retry = 0u32;
        let mut prev_tokens = 0u32;
        for e in levels {
            let c = SamplerConfig::for_effort(e);
            assert!(c.temperature <= prev_temp, "temperature naik di {}", e.label());
            assert!(e.retries() >= prev_retry, "retry turun di {}", e.label());
            assert!(e.max_tokens() >= prev_tokens, "max_tokens turun di {}", e.label());
            prev_temp = c.temperature;
            prev_retry = e.retries();
            prev_tokens = e.max_tokens();
        }
        assert_eq!(SamplerConfig::for_effort(Effort::Ultra).temperature, 0.1);
    }

    #[test]
    fn effort_parsing_accepts_indonesian_and_numbers() {
        assert_eq!(Effort::from_str("Sangat Tinggi"), Some(Effort::VeryHigh));
        assert_eq!(Effort::from_str("very-high"), Some(Effort::VeryHigh));
        assert_eq!(Effort::from_str("TINGGI"), Some(Effort::High));
        assert_eq!(Effort::from_str("ultra"), Some(Effort::Ultra));
        assert_eq!(Effort::from_str("5"), Some(Effort::Ultra));
        assert_eq!(Effort::from_str("kacau"), None);
        assert_eq!(Effort::default(), Effort::Medium);
    }

    #[test]
    fn apply_effort_keeps_seed() {
        let mut s = SamplerConfig { seed: 42, ..Default::default() };
        s.apply_effort(Effort::Ultra);
        assert_eq!(s.seed, 42, "seed tidak boleh ikut berubah");
        assert_eq!(s.temperature, 0.1);
    }

    /// PARITAS UI ↔ MESIN.
    ///
    /// Membaca tabel PRESETS dari effort_engine.js dan membandingkannya
    /// dengan tabel Rust. Tanpa uji ini, mengubah slider di UI (atau angka di
    /// Rust) akan menghasilkan "Effort: Tinggi" yang sebenarnya memakai
    /// temperature Menengah — bug yang mustahil terlihat dari layar.
    #[test]
    fn effort_matches_js_table() {
        let js = include_str!("../../../../app/src/main/assets/js/ai/effort_engine.js");
        for level in ["low", "medium", "high", "veryhigh", "ultra"] {
            let block = js
                .split(&format!("{}: {{", level))
                .nth(1)
                .unwrap_or_else(|| panic!("blok preset {} tidak ditemukan di JS", level));
            let take = |key: &str| -> f32 {
                let idx = block.find(key).unwrap_or_else(|| panic!("{} tidak ada di blok {}", key, level));
                let rest = block[idx + key.len()..].trim_start();
                let end = rest
                    .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+'))
                    .unwrap_or(rest.len());
                rest[..end].parse::<f32>().unwrap_or_else(|_| panic!("{} bukan angka di {}: {:?}", key, level, &rest[..end]))
            };
            let e = Effort::from_str(level).unwrap();
            let c = SamplerConfig::for_effort(e);
            assert!((c.temperature - take("temp:")).abs() < 1e-6, "temp {} beda", level);
            assert!((c.top_p - take("topP:")).abs() < 1e-6, "topP {} beda", level);
            assert!((c.min_p - take("minP:")).abs() < 1e-6, "minP {} beda", level);
            assert!((c.repeat_penalty - take("repeat:")).abs() < 1e-6, "repeat {} beda", level);
            assert_eq!(c.top_k, take("topK:") as u32, "topK {} beda", level);
            assert_eq!(e.max_tokens(), take("maxTokens:") as u32, "maxTokens {} beda", level);
            assert_eq!(e.retries(), take("retry:") as u32, "retry {} beda", level);
        }
    }
}
