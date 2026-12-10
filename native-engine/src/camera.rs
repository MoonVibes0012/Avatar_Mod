//! ============================================================================
//! ORBIT CAMERA (native-engine/src/camera.rs)
//! ============================================================================
//! Kamera untuk memutar karakter (Yaw, Pitch, Zoom, Pan).
//! Menghasilkan View Matrix dan Projection Matrix yang dibutuhkan oleh Renderer.

use crate::playcanvas_core::{Mat4, Vec3, mat4_perspective_gl};
use std::f32::consts::PI;

pub struct OrbitCamera {
    pub yaw: f32,
    pub pitch: f32,
    pub distance: f32,
    pub target: Vec3,
    pub fov: f32,
    pub near: f32,
    pub far: f32,
    pub aspect: f32,
}

impl OrbitCamera {
    pub fn new(aspect: f32) -> Self {
        Self {
            yaw: 0.0,
            pitch: 15.0, // Sedikit menunduk agar terlihat 3D
            distance: 4.5,
            target: Vec3::new(0.0, 1.1, 0.0), // Fokus di dada karakter
            fov: 45.0,
            near: 0.05,
            far: 100.0,
            aspect,
        }
    }

    /// Mengubah rasio aspek saat layar diputar (landscape/portrait)
    pub fn resize(&mut self, width: f32, height: f32) {
        self.aspect = width / height.max(1.0);
    }

    /// Dipanggil saat layar di-drag (sentuhan 1 jari)
    pub fn rotate(&mut self, dx: f32, dy: f32) {
        let sensitivity = 0.35;
        self.yaw -= dx * sensitivity;
        self.pitch += dy * sensitivity;

        // Batasi pitch agar tidak jungkir balik (Gimbal Lock)
        if self.pitch > 80.0 { self.pitch = 80.0; }
        if self.pitch < -60.0 { self.pitch = -60.0; }

        // Normalisasi yaw ke [0, 360) agar putaran berlebihan tidak menumpuk/overflow.
        if self.yaw.is_finite() {
            self.yaw = self.yaw.rem_euclid(360.0);
        }
    }

    /// Dipanggil saat pinch-to-zoom
    pub fn zoom(&mut self, delta: f32) {
        self.distance -= delta * 0.01;
        // Batasi jarak zoom
        if self.distance < 1.0 { self.distance = 1.0; }
        if self.distance > 15.0 { self.distance = 15.0; }
    }

    /// Menghitung posisi kamera di ruang 3D berdasarkan Yaw, Pitch, dan Distance
    pub fn get_position(&self) -> Vec3 {
        let yaw_r = self.yaw * PI / 180.0;
        let pitch_r = self.pitch * PI / 180.0;

        // Konversi Spherical ke Cartesian
        let x = self.target.x + self.distance * pitch_r.cos() * yaw_r.sin();
        let y = self.target.y + self.distance * pitch_r.sin();
        let z = self.target.z + self.distance * pitch_r.cos() * yaw_r.cos();

        Vec3::new(x, y, z)
    }

    /// Menghasilkan View Matrix (Posisi Kamera di dunia)
    pub fn get_view_matrix(&self) -> Mat4 {
        let eye = self.get_position();
        Mat4::look_at(eye, self.target, Vec3::UP)
    }

    /// Menghasilkan Projection Matrix (Perspektif / FOV)
    pub fn get_projection_matrix(&self) -> Mat4 {
        mat4_perspective_gl(self.fov, self.aspect, self.near, self.far)
    }
}