//! ============================================================================
//! MALI MP3 TUNING & COMPATIBILITY (native-engine/src/mali_mp3_tuning.rs)
//! ============================================================================
//! Modul ini mendeteksi tipe GPU (khususnya ARM Mali dengan 3 core/MP3)
//! dan memberikan rekomendasi pengaturan rendering agar performa tetap stabil
//! (mencegah thermal throttling dan frame drop).

#[derive(Debug, Clone)]
pub struct MaliTuningProfile {
    pub gpu_name: String,
    pub is_mp3_series: bool,
    /// Batas maksimal pixel ratio (resolusi). MP3 biasanya tidak kuat di resolusi tinggi.
    pub max_pixel_ratio: f32, 
    /// Apakah sebaiknya mematikan bayangan (shadows) secara default.
    pub disable_shadows: bool,
    /// Gunakan tekstur terkompresi (ASTC) jika tersedia untuk hemat bandwidth.
    pub prefer_astc: bool,
    /// Tingkat presisi shader yang disarankan (mediump lebih cepat di Mali).
    pub shader_precision: &'static str,
}

impl Default for MaliTuningProfile {
    fn default() -> Self {
        Self {
            gpu_name: "Unknown".to_string(),
            is_mp3_series: false,
            max_pixel_ratio: 1.0,
            disable_shadows: false,
            prefer_astc: true,
            shader_precision: "highp",
        }
    }
}

impl MaliTuningProfile {
    /// Mendeteksi profil berdasarkan string yang dikembalikan oleh glGetString(GL_RENDERER)
    pub fn detect(renderer_str: &str) -> Self {
        let lower = renderer_str.to_lowercase();
        let is_mali = lower.contains("mali");
        
        // Mendeteksi apakah ini seri MP3 (misal: Mali-G52 MP3, Mali-G72 MP3)
        let is_mp3 = is_mali && lower.contains("mp3");

        if is_mp3 {
            println!("[MALI TUNING] Terdeteksi GPU Mali MP3: {}", renderer_str);
            println!("[MALI TUNING] Menerapkan profil performa (hemat bandwidth & fill-rate).");
            Self {
                gpu_name: renderer_str.to_string(),
                is_mp3_series: true,
                // Batasi resolusi di 1.0 (jangan naikkan ke 1.5 atau 2.0)
                max_pixel_ratio: 1.0, 
                // Bayangan sangat mahal di MP3, matikan secara default
                disable_shadows: true,
                prefer_astc: true,
                // Shader mediump jauh lebih cepat di Mali, dan biasanya cukup untuk mobile
                shader_precision: "mediump",
            }
        } else if is_mali {
            println!("[MALI TUNING] Terdeteksi GPU Mali generik: {}", renderer_str);
            Self {
                gpu_name: renderer_str.to_string(),
                is_mp3_series: false,
                max_pixel_ratio: 1.25,
                disable_shadows: false,
                prefer_astc: true,
                shader_precision: "highp",
            }
        } else {
            // GPU lain (Adreno, PowerVR, dll)
            Self::default()
        }
    }

    /// Fungsi helper untuk memaksa sinkronisasi framebuffer (khusus TBDR Mali)
    /// Memanggil ini di akhir frame membantu Mali membuang tile depth yang tidak terpakai.
    pub unsafe fn apply_tbdr_optimizations(gl: &glow::Context) {
        use glow::HasContext;
        // gl.invalidate_framebuffer untuk membuang depth buffer di akhir frame
        gl.invalidate_framebuffer(glow::FRAMEBUFFER, &[glow::DEPTH_ATTACHMENT]);
    }
}