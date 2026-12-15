//! ============================================================================
//! MALI MP3 TUNING & COMPATIBILITY (native-engine/src/mali_mp3_tuning.rs)
//! ============================================================================

#[derive(Debug, Clone)]
pub struct MaliTuningProfile {
    pub gpu_name: String,
    pub is_mp3_series: bool,
    pub max_pixel_ratio: f32, 
    pub disable_shadows: bool,
    pub prefer_astc: bool,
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
    pub fn detect(renderer_str: &str) -> Self {
        let lower = renderer_str.to_lowercase();
        let is_mali = lower.contains("mali");
        let is_mp3 = is_mali && lower.contains("mp3");

        if is_mp3 {
            println!("[MALI TUNING] Terdeteksi GPU Mali MP3: {}", renderer_str);
            println!("[MALI TUNING] Menerapkan profil performa (hemat bandwidth & fill-rate).");
            Self {
                gpu_name: renderer_str.to_string(),
                is_mp3_series: true,
                max_pixel_ratio: 1.0, 
                disable_shadows: true,
                prefer_astc: true,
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
            Self::default()
        }
    }

    /// Memberi tahu driver Mali bahwa depth buffer tidak perlu di-write-back
    /// (tile-based deferred rendering).
    ///
    /// # Safety
    /// `gl` harus context GLES3 yang current; `invalidate_framebuffer` hanya
    /// valid kalau framebuffer default sedang terikat saat frame digambar.
    pub unsafe fn apply_tbdr_optimizations(gl: &glow::Context) {
        use glow::HasContext;
        gl.invalidate_framebuffer(glow::FRAMEBUFFER, &[glow::DEPTH_ATTACHMENT]);
    }
}