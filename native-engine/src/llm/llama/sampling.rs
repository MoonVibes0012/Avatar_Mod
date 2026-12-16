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
}
