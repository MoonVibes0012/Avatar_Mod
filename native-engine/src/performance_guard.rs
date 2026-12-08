//! ============================================================================
//! PERFORMANCE GUARD (native-engine/src/performance_guard.rs)
//! ============================================================================
//! Modul ini bertugas mencegah "lag spike" yang membuat fisika/animasi berantakan.
//! Juga mendeteksi jika FPS terlalu rendah agar engine bisa bereaksi.

pub struct PerformanceGuard {
    target_frame_time: f32, // misal: 1.0 / 60.0 = 0.0166 detik
    max_allowed_dt: f32,    // Batas maksimal dt (mencegah teleportasi saat lag)
    
    frame_time_history: Vec<f32>,
    history_size: usize,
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
    pub fn new(target_fps: f32) -> Self {
        let target_frame_time = 1.0 / target_fps;
        Self {
            target_frame_time,
            max_allowed_dt: target_frame_time * 3.0, // Maksimal 3x frame time (misal 50ms)
            frame_time_history: vec![target_frame_time; 60], // Simpan 60 frame terakhir
            history_size: 60,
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
        // 1. Clamp dt (mencegah lag spike merusak perhitungan waktu)
        let safe_dt = raw_dt.min(self.max_allowed_dt);

        // 2. Update history (geser array dan masukkan nilai baru)
        self.frame_time_history.remove(0);
        self.frame_time_history.push(safe_dt);

        // 3. Hitung rata-rata frame time
        let sum: f32 = self.frame_time_history.iter().sum();
        self.avg_frame_time = sum / self.history_size as f32;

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
        else if self.high_fps_counter > 120 {
            if self.is_struggling {
                println!("[PERF GUARD] ✅ FPS pulih. Mengembalikan kualitas...");
                self.is_struggling = false;
            }
        }

        safe_dt
    }
}