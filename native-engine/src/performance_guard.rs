//! ============================================================================
//! PERFORMANCE GUARD (native-engine/src/performance_guard.rs)
//! ============================================================================
//! Modul ini bertugas mencegah "lag spike" yang membuat fisika/animasi berantakan.
//! Juga mendeteksi jika FPS terlalu rendah agar engine bisa bereaksi.

use std::collections::VecDeque;

/// Panjang jendela rata-rata (60 frame ≈ 1 detik pada 60 fps).
pub const HISTORY_SIZE: usize = 60;

pub struct PerformanceGuard {
    target_frame_time: f32, // misal: 1.0 / 60.0 = 0.0166 detik
    max_allowed_dt: f32,    // Batas maksimal dt (mencegah teleportasi saat lag)
    
    /// Ring buffer 60 frame terakhir: `pop_front`+`push_back` O(1), jadi
    /// update() tidak pernah menggeser seluruh isi Vec (dulu O(n) per frame).
    frame_time_history: VecDeque<f32>,
    pub avg_frame_time: f32,
    pub current_fps: f32,
    
    // Deteksi jika FPS turun drastis
    pub is_struggling: bool,
    low_fps_counter: u32,
    high_fps_counter: u32,
}

impl Default for PerformanceGuard {
    fn default() -> Self {
        Self::new(60.0)
    }
}

impl PerformanceGuard {
    /// Target FPS yang dikonfigurasi (dipakai panel diagnostik & test).
    pub fn target_fps(&self) -> f32 {
        1.0 / self.target_frame_time
    }

    pub fn new(target_fps: f32) -> Self {
        let target_frame_time = 1.0 / target_fps;
        Self {
            target_frame_time,
            max_allowed_dt: target_frame_time * 3.0, // Maksimal 3x frame time (misal 50ms)
            frame_time_history: VecDeque::from(vec![target_frame_time; HISTORY_SIZE]),
            avg_frame_time: target_frame_time,
            current_fps: target_fps,
            is_struggling: false,
            low_fps_counter: 0,
            high_fps_counter: 0,
        }
    }

    /// Dipanggil setiap frame di dalam loop utama dengan nilai `dt` mentah
    /// Mengembalikan `dt` yang sudah diamankan (di-clamp) agar tidak merusak fisika.
    pub fn update(&mut self, raw_dt: f32) -> f32 {
        // 0. Sanitasi: dt NaN/negatif/tak hingga akan meracuni seluruh history
        //    (sum -> NaN, current_fps -> NaN) dan mematikan deteksi FPS.
        let raw_dt = if raw_dt.is_finite() && raw_dt >= 0.0 { raw_dt } else { self.target_frame_time };
        // 1. Clamp dt (mencegah lag spike merusak perhitungan waktu)
        let safe_dt = raw_dt.min(self.max_allowed_dt);

        // 2. Update history (geser array dan masukkan nilai baru)
        self.frame_time_history.pop_front();
        self.frame_time_history.push_back(safe_dt);

        // 3. Hitung rata-rata frame time
        let sum: f32 = self.frame_time_history.iter().sum();
        self.avg_frame_time = sum / self.frame_time_history.len().max(1) as f32;

        // 4. Hitung FPS
        self.current_fps = if self.avg_frame_time > 0.0 {
            1.0 / self.avg_frame_time
        } else {
            0.0
        };

        // 5. Deteksi apakah perangkat sedang kesulitan (FPS < 30)
        if self.current_fps < 30.0 {
            self.low_fps_counter += 1;
            self.high_fps_counter = 0;
        } else if self.current_fps > 50.0 {
            self.high_fps_counter += 1;
            self.low_fps_counter = 0;
        } else {
            self.low_fps_counter = 0;
            self.high_fps_counter = 0;
        }

        // Jika FPS rendah selama 60 frame berturut-turut (~2 detik), tandai struggling
        if self.low_fps_counter > 60 {
            if !self.is_struggling {
                println!("[PERF GUARD] ⚠ Peringatan: FPS di bawah 30. Menurunkan kualitas...");
                self.is_struggling = true;
            }
        } 
        // Jika FPS sudah stabil kembali di atas 50 selama 2 detik, pulihkan
        else if self.high_fps_counter > 120 && self.is_struggling {
            println!("[PERF GUARD] ✅ FPS pulih. Mengembalikan kualitas...");
            self.is_struggling = false;
        }

        safe_dt
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dt_nan_dan_negatif_tidak_meracuni_state() {
        let mut g = PerformanceGuard::new(60.0);
        for dt in [f32::NAN, -5.0, f32::INFINITY, 0.016] {
            let out = g.update(dt);
            assert!(out.is_finite() && out >= 0.0, "dt keluar tidak aman: {out}");
        }
        assert!(g.current_fps.is_finite() && g.current_fps > 0.0);
        assert!(g.avg_frame_time.is_finite());
    }

    #[test]
    fn history_tetap_60_dan_tidak_tumbuh() {
        let mut g = PerformanceGuard::new(60.0);
        for _ in 0..10_000 {
            g.update(1.0 / 60.0);
        }
        assert_eq!(g.frame_time_history.len(), HISTORY_SIZE);
        assert!((g.target_fps() - 60.0).abs() < 0.01, "target {}", g.target_fps());
        assert!((g.current_fps - 60.0).abs() < 0.5, "fps {}", g.current_fps);
    }

    #[test]
    fn lag_spike_dijepit_ke_tiga_kali_frame_time() {
        let mut g = PerformanceGuard::new(60.0);
        let out = g.update(10.0);
        assert!((out - 3.0 / 60.0).abs() < 1e-6, "dt {out}");
    }

    #[test]
    fn struggle_butuh_60_frame_berturut_turut() {
        let mut g = PerformanceGuard::new(60.0);
        for _ in 0..40 {
            g.update(1.0 / 10.0);
        }
        assert!(!g.is_struggling, "terlalu cepat menandai struggling");
    }
}
