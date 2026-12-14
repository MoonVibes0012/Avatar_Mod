//! ============================================================================
//! PERF — tuning thread big.LITTLE + deteksi kapasitas CPU
//! ============================================================================
//! Di Android, menyerahkan semua inti ke llama.cpp adalah kesalahan klasik:
//! inti "little" (Cortex-A5xx) dua sampai empat kali lebih lambat, dan memakai
//! semuanya membuat UI WebView kehilangan slot CPU sehingga animasi turun ke
//! 30fps. Yang benar: pakai inti besar saja (biasanya 4), sisakan inti kecil
//! untuk UI, dan hentikan ekstraksi saat frekuensi maksimum antar-inti berbeda
//! terlalu jauh.
//!
//! Deteksi memakai cpufreq sysfs (tersedia di hampir semua Android modern).
//! Kalau tidak ada (emulator, x86 host), dipakai pembagian 60/40 yang aman.

use std::fs;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CpuTopology {
    pub cores: u32,
    /// Inti berfrekuensi tinggi (big / prime).
    pub big: u32,
    /// Inti efisien (little).
    pub little: u32,
    pub max_freq_khz: u32,
    pub min_freq_khz: u32,
    /// true bila cpufreq terbaca; false berarti pakai perkiraan.
    pub measured: bool,
}

impl Default for CpuTopology {
    fn default() -> Self {
        Self {
            cores: 4,
            big: 4,
            little: 0,
            max_freq_khz: 0,
            min_freq_khz: 0,
            measured: false,
        }
    }
}

impl CpuTopology {
    /// Baca frekuensi maksimum tiap inti dari sysfs.
    pub fn detect() -> Self {
        let cores = std::thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(4)
            .max(1);

        let mut freqs: Vec<u32> = Vec::new();
        for i in 0..64u32 {
            let path = format!("/sys/devices/system/cpu/cpu{}/cpufreq/cpuinfo_max_freq", i);
            match fs::read_to_string(&path) {
                Ok(text) => {
                    if let Ok(v) = text.trim().parse::<u32>() {
                        freqs.push(v);
                    }
                }
                Err(_) => break,
            }
        }

        if freqs.is_empty() {
            // Perkiraan: 60% inti dianggap besar, sisanya little.
            let big = ((cores as f32) * 0.6).round().max(1.0) as u32;
            return Self {
                cores,
                big: big.min(cores),
                little: cores.saturating_sub(big),
                ..Default::default()
            };
        }

        let max_freq = *freqs.iter().max().unwrap_or(&0);
        let min_freq = *freqs.iter().min().unwrap_or(&0);
        // Ambang 75% dari frekuensi tertinggi: prime & big masuk, little tidak.
        let threshold = (max_freq as f32 * 0.75) as u32;
        let big = freqs.iter().filter(|f| **f >= threshold).count() as u32;

        Self {
            cores,
            big: big.max(1),
            little: (freqs.len() as u32).saturating_sub(big.max(1)),
            max_freq_khz: max_freq,
            min_freq_khz: min_freq,
            measured: true,
        }
    }

    /// Jumlah thread yang disarankan. Dibatasi 8: di atas itu overhead
    /// sinkronisasi llama.cpp melebihi keuntungannya pada model < 8B.
    pub fn recommended_threads(&self) -> u32 {
        self.big.clamp(1, 8).min(self.cores.max(1))
    }

    /// Terapkan permintaan user: 0 = otomatis (big saja).
    pub fn tune(&self, requested: u32) -> u32 {
        if requested == 0 {
            self.recommended_threads()
        } else {
            requested.clamp(1, self.cores.max(1))
        }
    }

    pub fn json(&self) -> String {
        format!(
            "{{\"cores\":{},\"big\":{},\"little\":{},\"max_freq_khz\":{},\"min_freq_khz\":{},\"measured\":{},\"recommended_threads\":{}}}",
            self.cores,
            self.big,
            self.little,
            self.max_freq_khz,
            self.min_freq_khz,
            self.measured,
            self.recommended_threads()
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detection_is_always_plausible() {
        let t = CpuTopology::detect();
        assert!(t.cores >= 1, "core minimal 1");
        assert!(t.big >= 1, "harus ada minimal satu inti besar");
        assert!(t.big <= t.cores, "inti besar tidak boleh melebihi total");
    }

    #[test]
    fn auto_threads_use_big_cores_only() {
        let t = CpuTopology {
            cores: 8,
            big: 4,
            little: 4,
            max_freq_khz: 2_800_000,
            min_freq_khz: 1_800_000,
            measured: true,
        };
        assert_eq!(t.tune(0), 4, "otomatis = inti besar");
        assert_eq!(t.tune(6), 6, "permintaan manual dihormati");
        assert_eq!(t.tune(99), 8, "tidak boleh melebihi jumlah inti");
        assert_eq!(t.recommended_threads(), 4);
    }

    #[test]
    fn recommended_is_capped_at_eight() {
        let t = CpuTopology { cores: 16, big: 12, little: 4, ..Default::default() };
        assert_eq!(t.recommended_threads(), 8);
    }

    #[test]
    fn json_contains_recommendation() {
        let t = CpuTopology { cores: 8, big: 4, little: 4, ..Default::default() };
        let j = t.json();
        assert!(j.contains("\"recommended_threads\":4"), "{}", j);
    }
}
