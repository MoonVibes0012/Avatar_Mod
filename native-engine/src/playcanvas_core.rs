//! ============================================================================
//! PLAYCANVAS CORE (native-engine/src/playcanvas_core.rs)
//! ============================================================================
//! Engine murni Rust (tanpa OpenGL/Android).
//! Menyimpan Scene, Entity, Mesh, Material, Light, Math, dan RenderBackend.
//!
//! Catatan desain:
//! - Semua matriks 4x4 disimpan column-major (`data[0..4]` = kolom 0), cocok untuk
//!   `glUniformMatrix4fv(..., transpose = false, ...)` dan untuk skin matrix.
//! - Tipe di file ini juga dipakai modul lain (gles3_mali_backend, gltf_parser,
//!   skinning, physics, camera, animation, fast_asset_io). API publik yang sudah ada
//!   dipertahankan; penambahan bersifat aditif dan tidak mengubah tata letak struct
//!   yang dikonstruksi lewat literal di modul lain (Vertex, CameraComponent,
//!   RenderComponent, LightComponent, Scene).
//! - Konvensi kamera: backend melihat `Vec3::ZERO` dari `cam_pos` (lihat
//!   `Gles3MaliRenderer::begin_pass`). Culling di sini memakai konvensi yang sama.

use std::collections::{HashMap, HashSet};
use std::f32::consts::PI;
use std::fmt::Write as FmtWrite;
use std::ops::{Add, AddAssign, Mul, Neg, Sub, SubAssign};
use std::sync::Arc;

/// Batas jumlah joint skin yang didukung shader (`u_skinMatrices[128]`).
/// Harus sama dengan `skinning::MAX_BONES`: indeks joint di atas nilai ini akan
/// membaca di luar array uniform di GPU, jadi disaring saat mesh dibuat.
pub const MAX_SKIN_JOINTS: usize = 128;

// ============================================================================
// 1. LOGGING & EVENTS
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TraceChannel { Core, Graphics, Shader, Mesh, Audio, Input, Scene }

pub struct Logger;
impl Logger {
    pub fn info(msg: &str) { println!("[INFO] {}", msg); }
    pub fn warn(msg: &str) { eprintln!("[WARN] {}", msg); }
    pub fn error(msg: &str) { eprintln!("[ERROR] {}", msg); }
    #[inline(always)]
    pub fn trace(channel: TraceChannel, msg: &str) {
        #[cfg(feature = "trace")]
        println!("[TRACE::{:?}] {}", channel, msg);
        #[cfg(not(feature = "trace"))]
        let _ = (channel, msg);
    }
}

#[macro_export]
macro_rules! trace_log {
    ($channel: expr, $($arg: tt)*) => {{
        #[cfg(feature = "trace")]
        { $crate::Logger::trace($channel, &format!($($arg)*)); }
        #[cfg(not(feature = "trace"))]
        { let _ = $channel; }
    }};
}

pub type ListenerId = usize;
type EventCallback = Box<dyn Fn(&str)>;

pub struct EventHandler { callbacks: HashMap<String, Vec<(ListenerId, EventCallback)>>, next_id: ListenerId }
impl Default for EventHandler { fn default() -> Self { Self::new() } }
impl EventHandler {
    pub fn new() -> Self { Self { callbacks: HashMap::new(), next_id: 1 } }
    pub fn on<F>(&mut self, event_name: &str, callback: F) -> ListenerId where F: Fn(&str) + 'static {
        let id = self.next_id; self.next_id += 1;
        self.callbacks.entry(event_name.to_string()).or_default().push((id, Box::new(callback))); id
    }
    pub fn off(&mut self, event_name: &str, id: ListenerId) -> bool {
        if let Some(listeners) = self.callbacks.get_mut(event_name) {
            let initial_len = listeners.len();
            listeners.retain(|(listener_id, _)| *listener_id != id);
            let removed = listeners.len() != initial_len;
            if listeners.is_empty() { self.callbacks.remove(event_name); }
            return removed;
        }
        false
    }
    pub fn off_all(&mut self, event_name: &str) { self.callbacks.remove(event_name); }
    pub fn fire(&self, event_name: &str, payload: &str) {
        if let Some(listeners) = self.callbacks.get(event_name) {
            for (_, callback) in listeners { callback(payload); }
        }
    }
    /// Jumlah listener aktif pada satu event (0 jika event belum pernah didaftarkan).
    pub fn listener_count(&self, event_name: &str) -> usize {
        self.callbacks.get(event_name).map(|v| v.len()).unwrap_or(0)
    }
    pub fn has_listener(&self, event_name: &str) -> bool { self.listener_count(event_name) > 0 }
}

// ============================================================================
// 2. MATH & COLOR LIBRARY
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Color { pub r: f32, pub g: f32, pub b: f32, pub a: f32 }
impl Color {
    pub const WHITE: Self = Self { r: 1.0, g: 1.0, b: 1.0, a: 1.0 };
    pub const BLACK: Self = Self { r: 0.0, g: 0.0, b: 0.0, a: 1.0 };
    pub const RED: Self = Self { r: 1.0, g: 0.0, b: 0.0, a: 1.0 };
    pub const GREEN: Self = Self { r: 0.0, g: 1.0, b: 0.0, a: 1.0 };
    pub const BLUE: Self = Self { r: 0.0, g: 0.0, b: 1.0, a: 1.0 };
    pub fn new(r: f32, g: f32, b: f32, a: f32) -> Self { Self { r, g, b, a } }
    /// Dari komponen 0..255 (nyaman untuk preset UI).
    pub fn from_rgb8(r: u8, g: u8, b: u8) -> Self { Self::new(r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, 1.0) }
    /// Dari heksadesimal `0xRRGGBB` atau `0xRRGGBBAA`.
    pub fn from_hex(hex: u32) -> Self {
        let has_alpha = hex > 0x00FF_FFFF;
        let (r, g, b, a) = if has_alpha {
            ((hex >> 24) & 0xFF, (hex >> 16) & 0xFF, (hex >> 8) & 0xFF, hex & 0xFF)
        } else {
            ((hex >> 16) & 0xFF, (hex >> 8) & 0xFF, hex & 0xFF, 0xFF)
        };
        Self::new(r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, a as f32 / 255.0)
    }
    /// Warna dengan alpha diganti (untuk material transparan).
    #[inline] pub fn with_alpha(self, a: f32) -> Self { Self { a, ..self } }
    #[inline] pub fn rgb(&self) -> Vec3 { Vec3::new(self.r, self.g, self.b) }
    #[inline] pub fn to_array(&self) -> [f32; 4] { [self.r, self.g, self.b, self.a] }
    #[inline] pub fn is_finite(&self) -> bool { self.r.is_finite() && self.g.is_finite() && self.b.is_finite() && self.a.is_finite() }
    /// Interpolasi linear antar warna (`t` dijepit ke [0,1]).
    pub fn lerp(a: &Self, b: &Self, t: f32) -> Self {
        let t = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 };
        Self::new(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t, a.a + (b.a - a.a) * t)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec2 { pub x: f32, pub y: f32 }
impl Vec2 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };
    pub const ONE: Self = Self { x: 1.0, y: 1.0 };
    pub fn new(x: f32, y: f32) -> Self { Self { x, y } }
    #[inline] pub fn from_array(v: [f32; 2]) -> Self { Self { x: v[0], y: v[1] } }
    #[inline] pub fn to_array(&self) -> [f32; 2] { [self.x, self.y] }
    #[inline] pub fn dot(&self, other: &Self) -> f32 { self.x * other.x + self.y * other.y }
    #[inline] pub fn length_squared(&self) -> f32 { self.dot(self) }
    #[inline] pub fn length(&self) -> f32 { self.length_squared().sqrt() }
    #[inline] pub fn is_finite(&self) -> bool { self.x.is_finite() && self.y.is_finite() }
    /// Vektor tegak lurus 90° (dipakai untuk basis kamera 2D).
    #[inline] pub fn perp(&self) -> Self { Self::new(-self.y, self.x) }
    pub fn normalize(&mut self) -> &mut Self {
        let len = self.length();
        if len > f32::EPSILON { let inv = 1.0 / len; self.x *= inv; self.y *= inv; }
        else { *self = Self::ZERO; }
        self
    }
    #[inline] pub fn normalized(&self) -> Self { let mut v = *self; v.normalize(); v }
}
impl Add for Vec2 { type Output = Self; #[inline] fn add(self, o: Self) -> Self { Self::new(self.x + o.x, self.y + o.y) } }
impl Sub for Vec2 { type Output = Self; #[inline] fn sub(self, o: Self) -> Self { Self::new(self.x - o.x, self.y - o.y) } }
impl Mul<f32> for Vec2 { type Output = Self; #[inline] fn mul(self, s: f32) -> Self { Self::new(self.x * s, self.y * s) } }
impl Mul<Vec2> for f32 { type Output = Vec2; #[inline] fn mul(self, v: Vec2) -> Vec2 { v * self } }
impl Neg for Vec2 { type Output = Self; #[inline] fn neg(self) -> Self { Self::new(-self.x, -self.y) } }
impl AddAssign for Vec2 { #[inline] fn add_assign(&mut self, o: Self) { self.x += o.x; self.y += o.y; } }
impl SubAssign for Vec2 { #[inline] fn sub_assign(&mut self, o: Self) { self.x -= o.x; self.y -= o.y; } }

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec3 { pub x: f32, pub y: f32, pub z: f32 }
impl Vec3 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0, z: 0.0 };
    pub const ONE: Self = Self { x: 1.0, y: 1.0, z: 1.0 };
    pub const UP: Self = Self { x: 0.0, y: 1.0, z: 0.0 };
    pub const DOWN: Self = Self { x: 0.0, y: -1.0, z: 0.0 };
    pub const FORWARD: Self = Self { x: 0.0, y: 0.0, z: -1.0 };
    pub const RIGHT: Self = Self { x: 1.0, y: 0.0, z: 0.0 };
    pub fn new(x: f32, y: f32, z: f32) -> Self { Self { x, y, z } }
    pub fn splat(v: f32) -> Self { Self { x: v, y: v, z: v } }
    #[inline] pub fn from_array(v: [f32; 3]) -> Self { Self { x: v[0], y: v[1], z: v[2] } }
    #[inline] pub fn to_array(&self) -> [f32; 3] { [self.x, self.y, self.z] }

    // Nama `add`/`sub` sengaja dipakai agar 1:1 dengan API playcanvas (`vec.add`).
    #[allow(clippy::should_implement_trait)]
    #[inline] pub fn add(self, other: &Self) -> Self { Self { x: self.x + other.x, y: self.y + other.y, z: self.z + other.z } }
    #[allow(clippy::should_implement_trait)]
    #[inline] pub fn sub(self, other: &Self) -> Self { Self { x: self.x - other.x, y: self.y - other.y, z: self.z - other.z } }
    #[inline] pub fn mul_scalar(&self, s: f32) -> Self { Self { x: self.x * s, y: self.y * s, z: self.z * s } }
    /// Perkalian komponen-per-komponen (warna/modulasi).
    #[inline] pub fn hadamard(&self, other: &Self) -> Self { Self { x: self.x * other.x, y: self.y * other.y, z: self.z * other.z } }
    #[inline] pub fn dot(&self, other: &Self) -> f32 { self.x * other.x + self.y * other.y + self.z * other.z }
    #[inline] pub fn cross(&self, other: &Self) -> Self { Self { x: self.y * other.z - self.z * other.y, y: self.z * other.x - self.x * other.z, z: self.x * other.y - self.y * other.x } }
    #[inline] pub fn length_squared(&self) -> f32 { self.dot(self) }
    #[inline] pub fn length(&self) -> f32 { self.dot(self).sqrt() }
    #[inline] pub fn distance_squared(&self, other: &Self) -> f32 { let dx = self.x - other.x; let dy = self.y - other.y; let dz = self.z - other.z; dx * dx + dy * dy + dz * dz }
    #[inline] pub fn distance(&self, other: &Self) -> f32 { self.distance_squared(other).sqrt() }
    #[inline] pub fn is_finite(&self) -> bool { self.x.is_finite() && self.y.is_finite() && self.z.is_finite() }
    #[inline] pub fn min(&self, other: &Self) -> Self { Self { x: self.x.min(other.x), y: self.y.min(other.y), z: self.z.min(other.z) } }
    #[inline] pub fn max(&self, other: &Self) -> Self { Self { x: self.x.max(other.x), y: self.y.max(other.y), z: self.z.max(other.z) } }
    #[inline] pub fn abs(&self) -> Self { Self { x: self.x.abs(), y: self.y.abs(), z: self.z.abs() } }
    #[inline] pub fn min_component(&self) -> f32 { self.x.min(self.y).min(self.z) }
    #[inline] pub fn max_component(&self) -> f32 { self.x.max(self.y).max(self.z) }

    /// Normalisasi in-place. Vektor nol/NaN menjadi ZERO, bukan NaN.
    pub fn normalize(&mut self) -> &mut Self {
        let len = self.length();
        if len > f32::EPSILON {
            let inv = 1.0 / len;
            self.x *= inv; self.y *= inv; self.z *= inv;
        } else {
            *self = Self::ZERO;
        }
        self
    }
    #[inline] pub fn normalized(&self) -> Self { let mut v = *self; v.normalize(); v }
    pub fn lerp(a: &Self, b: &Self, t: f32) -> Self { Self { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t } }
    /// Batasi panjang vektor (dipakai untuk clamping velocity physics).
    pub fn clamp_length(&self, max_len: f32) -> Self {
        let len_sq = self.length_squared();
        if max_len > 0.0 && len_sq > max_len * max_len { self.mul_scalar(max_len / len_sq.sqrt()) } else { *self }
    }
    /// Pantulan terhadap normal `n` (harus ternormalisasi).
    #[inline] pub fn reflect(&self, n: &Self) -> Self { *self - n.mul_scalar(2.0 * self.dot(n)) }
    /// Proyeksi vektor ini ke arah `onto` (vektor nol menghasilkan ZERO).
    pub fn project_on(&self, onto: &Self) -> Self {
        let len_sq = onto.length_squared();
        if len_sq < 1e-12 { Vec3::ZERO } else { onto.mul_scalar(self.dot(onto) / len_sq) }
    }
}
impl Add for Vec3 { type Output = Self; #[inline] fn add(self, o: Self) -> Self { self.add(&o) } }
impl Sub for Vec3 { type Output = Self; #[inline] fn sub(self, o: Self) -> Self { self.sub(&o) } }
impl Mul<f32> for Vec3 { type Output = Self; #[inline] fn mul(self, s: f32) -> Self { self.mul_scalar(s) } }
impl Mul<Vec3> for f32 { type Output = Vec3; #[inline] fn mul(self, v: Vec3) -> Vec3 { v.mul_scalar(self) } }
impl Neg for Vec3 { type Output = Self; #[inline] fn neg(self) -> Self { Self::new(-self.x, -self.y, -self.z) } }
impl AddAssign for Vec3 { #[inline] fn add_assign(&mut self, o: Self) { self.x += o.x; self.y += o.y; self.z += o.z; } }
impl SubAssign for Vec3 { #[inline] fn sub_assign(&mut self, o: Self) { self.x -= o.x; self.y -= o.y; self.z -= o.z; } }

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Quat { pub x: f32, pub y: f32, pub z: f32, pub w: f32 }
impl Quat {
    pub const IDENTITY: Self = Self { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };
    pub fn new(x: f32, y: f32, z: f32, w: f32) -> Self { Self { x, y, z, w } }

    pub fn from_euler_angles(ex: f32, ey: f32, ez: f32) -> Self {
        let d = PI / 180.0; let x = ex * d * 0.5; let y = ey * d * 0.5; let z = ez * d * 0.5;
        let (sx, cx) = x.sin_cos(); let (sy, cy) = y.sin_cos(); let (sz, cz) = z.sin_cos();
        Self { x: sx*cy*cz - cx*sy*sz, y: cx*sy*cz + sx*cy*sz, z: cx*cy*sz - sx*sy*cz, w: cx*cy*cz + sx*sy*sz }
    }

    /// Rotasi terhadap sumbu (derajat). Sumbu nol menghasilkan IDENTITY, bukan NaN.
    pub fn from_axis_angle(axis: Vec3, degrees: f32) -> Self {
        let a = axis.normalized();
        if a.length_squared() < 1e-12 || !degrees.is_finite() { return Self::IDENTITY; }
        let half = degrees.to_radians() * 0.5;
        let (s, c) = half.sin_cos();
        Self { x: a.x * s, y: a.y * s, z: a.z * s, w: c }
    }

    /// Kuaternion rotasi terpendek yang memetakan arah `from` ke `to`.
    /// Arah nol / berlawanan 180° ditangani tanpa NaN.
    pub fn from_two_vectors(from: Vec3, to: Vec3) -> Self {
        let a = from.normalized(); let b = to.normalized();
        if a.length_squared() < 1e-12 || b.length_squared() < 1e-12 { return Self::IDENTITY; }
        let d = a.dot(&b);
        if d > 1.0 - 1e-6 { return Self::IDENTITY; }
        if d < -1.0 + 1e-6 {
            // Berlawanan arah: pilih sumbu ortogonal yang stabil sebagai poros 180°.
            let axis = if a.x.abs() < 0.9 { a.cross(&Vec3::RIGHT) } else { a.cross(&Vec3::UP) };
            let axis = if axis.length_squared() < 1e-12 { Vec3::UP } else { axis.normalized() };
            return Self::from_axis_angle(axis, 180.0);
        }
        let c = a.cross(&b);
        Self::new(c.x, c.y, c.z, 1.0 + d).normalized()
    }

    /// Ekstrak rotasi dari matriks (skala pada kolom dinormalisasi lebih dulu).
    /// Matriks bercermin (determinan negatif) ditangani dengan membalik kolom Z.
    pub fn from_mat4(m: &Mat4) -> Self {
        let d = &m.data;
        let mut c0 = Vec3::new(d[0], d[1], d[2]);
        let mut c1 = Vec3::new(d[4], d[5], d[6]);
        let mut c2 = Vec3::new(d[8], d[9], d[10]);
        c0.normalize(); c1.normalize(); c2.normalize();
        if c0.length_squared() < 1e-12 || c1.length_squared() < 1e-12 || c2.length_squared() < 1e-12 {
            return Self::IDENTITY;
        }
        if c0.cross(&c1).dot(&c2) < 0.0 { c2 = c2.neg(); }

        // Baris-baris matriks rotasi (column-major: m[r][c] = data[c*4+r]).
        let (m00, m01, m02) = (c0.x, c1.x, c2.x);
        let (m10, m11, m12) = (c0.y, c1.y, c2.y);
        let (m20, m21, m22) = (c0.z, c1.z, c2.z);
        let trace = m00 + m11 + m22;

        let q = if trace > 0.0 {
            let s = (trace + 1.0).sqrt() * 2.0;
            Self::new((m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s)
        } else if m00 > m11 && m00 > m22 {
            let s = (1.0 + m00 - m11 - m22).sqrt() * 2.0;
            Self::new(0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s)
        } else if m11 > m22 {
            let s = (1.0 + m11 - m00 - m22).sqrt() * 2.0;
            Self::new((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s)
        } else {
            let s = (1.0 + m22 - m00 - m11).sqrt() * 2.0;
            Self::new((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s)
        };
        // q dan -q sama-sama valid; pilih tanda w >= 0 agar hasil stabil antar frame.
        let q = if q.w < 0.0 { q.negated() } else { q };
        q.normalized()
    }

    /// Sudut Euler (derajat) dengan urutan yang sama seperti `from_euler_angles`
    /// (X lalu Y lalu Z; q = qz * qy * qx). Gimbal lock di |sin(y)| ~ 1 memilih z = 0.
    pub fn to_euler_angles(&self) -> Vec3 {
        let m = self.to_mat4();
        // Column-major: m[r][c] = data[c*4+r].
        let (m00, m10) = (m.data[0], m.data[1]);
        let (m11, m21) = (m.data[5], m.data[6]);
        let (m12, m20, m22) = (m.data[9], m.data[2], m.data[10]);
        let sy = (-m20).clamp(-1.0, 1.0);
        // Di dekat kutub, asin() kehilangan presisi: kunci ke ±90° agar rumus gimbal
        // (yang mengasumsikan ey tepat 90°) konsisten saat direkonstruksi.
        let near_pole = sy.abs() >= 0.999_999;
        let ey = if near_pole { sy.signum() * PI * 0.5 } else { sy.asin() };
        let (ex, ez) = if !near_pole {
            (m21.atan2(m22), m10.atan2(m00))
        } else {
            // Gimbal lock: hanya (ex - ez) atau (ex + ez) yang terdefinisi; pilih ez = 0.
            ((-m12).atan2(m11), 0.0)
        };
        Vec3::new(ex.to_degrees(), ey.to_degrees(), ez.to_degrees())
    }

    #[inline] pub fn dot(&self, other: &Self) -> f32 { self.x * other.x + self.y * other.y + self.z * other.z + self.w * other.w }
    #[inline] pub fn length_squared(&self) -> f32 { self.dot(self) }
    #[inline] pub fn length(&self) -> f32 { self.length_squared().sqrt() }
    #[inline] pub fn is_finite(&self) -> bool { self.x.is_finite() && self.y.is_finite() && self.z.is_finite() && self.w.is_finite() }
    #[inline] pub fn conjugate(&self) -> Self { Self { x: -self.x, y: -self.y, z: -self.z, w: self.w } }
    #[inline] pub fn negated(&self) -> Self { Self { x: -self.x, y: -self.y, z: -self.z, w: -self.w } }

    /// Invers rotasi. Kuarterion nol menghasilkan IDENTITY agar skinning tidak menghasilkan NaN.
    pub fn inverse(&self) -> Self {
        let len_sq = self.length_squared();
        if len_sq < 1e-12 { return Self::IDENTITY; }
        let inv = 1.0 / len_sq;
        Self { x: -self.x * inv, y: -self.y * inv, z: -self.z * inv, w: self.w * inv }
    }

    pub fn normalize(&mut self) -> &mut Self {
        let len = self.length();
        if len > f32::EPSILON { let inv = 1.0 / len; self.x *= inv; self.y *= inv; self.z *= inv; self.w *= inv; }
        else { *self = Self::IDENTITY; }
        self
    }
    #[inline] pub fn normalized(&self) -> Self { let mut q = *self; q.normalize(); q }

    /// Komposisi rotasi: `a.mul(b)` berarti rotasi b lebih dulu, lalu a.
    ///
    /// Sengaja bukan `std::ops::Mul`: dipanggil dengan `&Self` supaya cocok
    /// dengan pemakaian `q.mul(&r)` di seluruh engine.
    #[allow(clippy::should_implement_trait)]
    /// (menerima `self` by value agar tetap menang atas trait `Mul` saat dipanggil `q.mul(&r)`.)
    pub fn mul(self, other: &Self) -> Self {
        Self {
            x: self.w * other.x + self.x * other.w + self.y * other.z - self.z * other.y,
            y: self.w * other.y - self.x * other.z + self.y * other.w + self.z * other.x,
            z: self.w * other.z + self.x * other.y - self.y * other.x + self.z * other.w,
            w: self.w * other.w - self.x * other.x - self.y * other.y - self.z * other.z,
        }
    }

    pub fn transform_vector(&self, v: Vec3) -> Vec3 {
        let qv = Vec3::new(self.x, self.y, self.z);
        // t = qv × v; rumus rotasi v' = v + 2*(w*t + qv × t).
        let tx = qv.y * v.z - qv.z * v.y;
        let ty = qv.z * v.x - qv.x * v.z;
        let tz = qv.x * v.y - qv.y * v.x;
        let cx = qv.y * tz - qv.z * ty;
        let cy = qv.z * tx - qv.x * tz;
        let cz = qv.x * ty - qv.y * tx;
        Vec3::new(
            v.x + 2.0 * (self.w * tx + cx),
            v.y + 2.0 * (self.w * ty + cy),
            v.z + 2.0 * (self.w * tz + cz),
        )
    }

    /// Slerp jalur terpendek. Hasil selalu ternormalisasi; `t` dijepit ke [0,1].
    pub fn slerp(a: &Self, b: &Self, t: f32) -> Self {
        let t = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 };
        let mut dot = a.dot(b);
        let b_adj = if dot < 0.0 { let q = b.negated(); dot = -dot; q } else { *b };

        // Bobot standar: sin((1-t)θ)/sinθ dan sin(tθ)/sinθ.
        let (s0, s1) = if dot > 0.9995 {
            (1.0 - t, t)
        } else {
            let theta0 = dot.clamp(-1.0, 1.0).acos();
            let sin_theta0 = theta0.sin();
            if sin_theta0.abs() < 1e-6 { (1.0 - t, t) }
            else { (((1.0 - t) * theta0).sin() / sin_theta0, (t * theta0).sin() / sin_theta0) }
        };

        Self {
            x: a.x * s0 + b_adj.x * s1,
            y: a.y * s0 + b_adj.y * s1,
            z: a.z * s0 + b_adj.z * s1,
            w: a.w * s0 + b_adj.w * s1,
        }.normalized()
    }

    /// Matriks rotasi 4x4 (tanpa translasi/skala).
    #[inline] pub fn to_mat4(&self) -> Mat4 { Mat4::set_trs(Vec3::ZERO, *self, Vec3::ONE) }
}
impl Mul for Quat { type Output = Self; #[inline] fn mul(self, o: Self) -> Self { self.mul(&o) } }
impl Mul<Vec3> for Quat { type Output = Vec3; #[inline] fn mul(self, v: Vec3) -> Vec3 { self.transform_vector(v) } }

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat4 { pub data: [f32; 16] }
impl Mat4 {
    pub const IDENTITY: Self = Self { data: [1.0,0.0,0.0,0.0, 0.0,1.0,0.0,0.0, 0.0,0.0,1.0,0.0, 0.0,0.0,0.0,1.0] };

    pub fn set_trs(t: Vec3, r: Quat, s: Vec3) -> Self {
        let x2 = r.x+r.x; let y2 = r.y+r.y; let z2 = r.z+r.z; let xx = r.x*x2; let xy = r.x*y2; let xz = r.x*z2;
        let yy = r.y*y2; let yz = r.y*z2; let zz = r.z*z2; let wx = r.w*x2; let wy = r.w*y2; let wz = r.w*z2;
        Self { data: [ (1.0-(yy+zz))*s.x, (xy+wz)*s.x, (xz-wy)*s.x, 0.0, (xy-wz)*s.y, (1.0-(xx+zz))*s.y, (yz+wx)*s.y, 0.0, (xz+wy)*s.z, (yz-wx)*s.z, (1.0-(xx+yy))*s.z, 0.0, t.x, t.y, t.z, 1.0 ]}
    }
    #[inline] pub fn from_trs(t: Vec3, r: Quat, s: Vec3) -> Self { Self::set_trs(t, r, s) }
    #[inline] pub fn from_translation(t: Vec3) -> Self { Self::set_trs(t, Quat::IDENTITY, Vec3::ONE) }
    #[inline] pub fn from_scale(s: Vec3) -> Self { Self::set_trs(Vec3::ZERO, Quat::IDENTITY, s) }
    #[inline] pub fn from_quat(r: Quat) -> Self { Self::set_trs(Vec3::ZERO, r, Vec3::ONE) }

    /// Perkalian matriks * vektor kolom 4 komponen.
    #[inline] pub fn mul_vec4(&self, v: [f32; 4]) -> [f32; 4] {
        let m = &self.data;
        [
            m[0]*v[0] + m[4]*v[1] + m[8]*v[2]  + m[12]*v[3],
            m[1]*v[0] + m[5]*v[1] + m[9]*v[2]  + m[13]*v[3],
            m[2]*v[0] + m[6]*v[1] + m[10]*v[2] + m[14]*v[3],
            m[3]*v[0] + m[7]*v[1] + m[11]*v[2] + m[15]*v[3],
        ]
    }
    /// Transformasi titik (w = 1), termasuk translasi & perspektif.
    pub fn transform_point(&self, p: Vec3) -> Vec3 {
        let r = self.mul_vec4([p.x, p.y, p.z, 1.0]);
        if r[3] != 0.0 && r[3] != 1.0 { Vec3::new(r[0] / r[3], r[1] / r[3], r[2] / r[3]) } else { Vec3::new(r[0], r[1], r[2]) }
    }
    /// Transformasi arah (w = 0), mengabaikan translasi.
    pub fn transform_direction(&self, d: Vec3) -> Vec3 {
        let r = self.mul_vec4([d.x, d.y, d.z, 0.0]);
        Vec3::new(r[0], r[1], r[2])
    }

    pub fn normal_matrix_3x3(&self) -> [f32; 9] {
        let a00 = self.data[0]; let a01 = self.data[1]; let a02 = self.data[2]; let a10 = self.data[4]; let a11 = self.data[5]; let a12 = self.data[6]; let a20 = self.data[8]; let a21 = self.data[9]; let a22 = self.data[10];
        let b01 = a22*a11 - a12*a21; let b11 = -a22*a10 + a12*a20; let b21 = a21*a10 - a11*a20; let det = a00*b01 + a01*b11 + a02*b21;
        if det.abs() < 1e-8 { return [1.0,0.0,0.0, 0.0,1.0,0.0, 0.0,0.0,1.0]; }
        let inv = 1.0/det;
        [b01*inv, b11*inv, b21*inv, (-a22*a01+a02*a21)*inv, (a22*a00-a02*a20)*inv, (-a21*a00+a01*a20)*inv, (a12*a01-a02*a11)*inv, (-a12*a00+a02*a10)*inv, (a11*a00-a01*a10)*inv]
    }

    /// Matriks VIEW (dunia -> kamera) untuk kamera yang menghadap `target`.
    /// Perhatikan: ini kebalikan dari transform kamera, bukan transform kamera.
    pub fn look_at(eye: Vec3, target: Vec3, up: Vec3) -> Self {
        let mut f = target.sub(&eye);
        if f.length_squared() < 1e-12 { f = Vec3::FORWARD; } // eye == target: hindari NaN
        let f = f.normalized();
        let mut up_ref = up.normalized();
        if up_ref.length_squared() < 1e-12 { up_ref = Vec3::UP; }
        let s = f.cross(&up_ref);
        let s = if s.length_squared() < 1e-12 { f.cross(&Vec3::FORWARD).normalized() } else { s.normalized() };
        let u = s.cross(&f);
        Self { data: [s.x, u.x, -f.x, 0.0, s.y, u.y, -f.y, 0.0, s.z, u.z, -f.z, 0.0, -s.dot(&eye), -u.dot(&eye), f.dot(&eye), 1.0] }
    }

    #[inline] pub fn get_translation(&self) -> Vec3 { Vec3::new(self.data[12], self.data[13], self.data[14]) }
    /// Skala per-sumbu yang tersimpan di tiga kolom basis (panjang kolom).
    pub fn get_scale(&self) -> Vec3 {
        Vec3::new(
            (self.data[0]*self.data[0] + self.data[1]*self.data[1] + self.data[2]*self.data[2]).sqrt(),
            (self.data[4]*self.data[4] + self.data[5]*self.data[5] + self.data[6]*self.data[6]).sqrt(),
            (self.data[8]*self.data[8] + self.data[9]*self.data[9] + self.data[10]*self.data[10]).sqrt(),
        )
    }
    /// Uraikan matriks TRS menjadi (translasi, rotasi, skala).
    /// Determinan negatif (mirror) dipindahkan ke skala X agar rotasi tetap valid.
    pub fn decompose(&self) -> (Vec3, Quat, Vec3) {
        let t = self.get_translation();
        let mut s = self.get_scale();
        let det = self.determinant();
        if det < 0.0 { s.x = -s.x; }
        if s.x.abs() < 1e-8 || s.y.abs() < 1e-8 || s.z.abs() < 1e-8 {
            return (t, Quat::IDENTITY, s);
        }
        (t, Quat::from_mat4(self), s)
    }

    #[inline] pub fn transpose(&self) -> Self {
        let m = &self.data;
        Self { data: [m[0],m[4],m[8],m[12], m[1],m[5],m[9],m[13], m[2],m[6],m[10],m[14], m[3],m[7],m[11],m[15]] }
    }
    pub fn determinant(&self) -> f32 {
        let m = &self.data;
        let b00 = m[0]*m[5] - m[1]*m[4]; let b01 = m[0]*m[6] - m[2]*m[4]; let b02 = m[0]*m[7] - m[3]*m[4];
        let b03 = m[1]*m[6] - m[2]*m[5]; let b04 = m[1]*m[7] - m[3]*m[5]; let b05 = m[2]*m[7] - m[3]*m[6];
        let b06 = m[8]*m[13] - m[9]*m[12]; let b07 = m[8]*m[14] - m[10]*m[12]; let b08 = m[8]*m[15] - m[11]*m[12];
        let b09 = m[9]*m[14] - m[10]*m[13]; let b10 = m[9]*m[15] - m[11]*m[13]; let b11 = m[10]*m[15] - m[11]*m[14];
        b00*b11 - b01*b10 + b02*b09 + b03*b08 - b04*b07 + b05*b06
    }
    #[inline] pub fn is_finite(&self) -> bool { self.data.iter().all(|v| v.is_finite()) }
    #[inline] pub fn is_identity(&self) -> bool {
        self.data.iter().enumerate().all(|(i, v)| (*v - if i % 5 == 0 { 1.0 } else { 0.0 }).abs() <= 1e-6)
    }

    /// Invers matriks 4x4 (diperlukan untuk Skin Matrix: World * InvBind).
    /// Matriks singular mengembalikan IDENTITY agar pipeline tetap jalan tanpa NaN.
    pub fn inverse(&self) -> Self {
        match self.try_inverse() {
            Some(inv) => inv,
            None => {
                Logger::warn("Mat4::inverse pada matriks singular; memakai IDENTITY.");
                Self::IDENTITY
            }
        }
    }

    /// Invers tanpa efek samping: `None` bila determinan mendekati nol.
    pub fn try_inverse(&self) -> Option<Self> {
        let m = &self.data;
        let mut inv = [0.0; 16];
        inv[0] = m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10];
        inv[4] = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10];
        inv[8] = m[4]*m[9]*m[15] - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[9];
        inv[12] = -m[4]*m[9]*m[14] + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[9];
        inv[1] = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10];
        inv[5] = m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] + m[12]*m[2]*m[11] - m[12]*m[3]*m[10];
        inv[9] = -m[0]*m[9]*m[15] + m[0]*m[11]*m[13] + m[8]*m[1]*m[15] - m[8]*m[3]*m[13] - m[12]*m[1]*m[11] + m[12]*m[3]*m[9];
        inv[13] = m[0]*m[9]*m[14] - m[0]*m[10]*m[13] - m[8]*m[1]*m[14] + m[8]*m[2]*m[13] + m[12]*m[1]*m[10] - m[12]*m[2]*m[9];
        inv[2] = m[1]*m[6]*m[15] - m[1]*m[7]*m[14] - m[5]*m[2]*m[15] + m[5]*m[3]*m[14] + m[13]*m[2]*m[7] - m[13]*m[3]*m[6];
        inv[6] = -m[0]*m[6]*m[15] + m[0]*m[7]*m[14] + m[4]*m[2]*m[15] - m[4]*m[3]*m[14] - m[12]*m[2]*m[7] + m[12]*m[3]*m[6];
        inv[10] = m[0]*m[5]*m[15] - m[0]*m[7]*m[13] - m[4]*m[1]*m[15] + m[4]*m[3]*m[13] + m[12]*m[1]*m[7] - m[12]*m[3]*m[5];
        inv[14] = -m[0]*m[5]*m[14] + m[0]*m[6]*m[13] + m[4]*m[1]*m[14] - m[4]*m[2]*m[13] - m[12]*m[1]*m[6] + m[12]*m[2]*m[5];
        inv[3] = -m[1]*m[6]*m[11] + m[1]*m[7]*m[10] + m[5]*m[2]*m[11] - m[5]*m[3]*m[10] - m[9]*m[2]*m[7] + m[9]*m[3]*m[6];
        inv[7] = m[0]*m[6]*m[11] - m[0]*m[7]*m[10] - m[4]*m[2]*m[11] + m[4]*m[3]*m[10] + m[8]*m[2]*m[7] - m[8]*m[3]*m[6];
        inv[11] = -m[0]*m[5]*m[11] + m[0]*m[7]*m[9] + m[4]*m[1]*m[11] - m[4]*m[3]*m[9] - m[8]*m[1]*m[7] + m[8]*m[3]*m[5];
        inv[15] = m[0]*m[5]*m[10] - m[0]*m[6]*m[9] - m[4]*m[1]*m[10] + m[4]*m[2]*m[9] + m[8]*m[1]*m[6] - m[8]*m[2]*m[5];

        let det = m[0]*inv[0] + m[1]*inv[4] + m[2]*inv[8] + m[3]*inv[12];
        if !det.is_finite() || det.abs() < 1e-8 { return None; }
        let inv_det = 1.0 / det;
        for v in inv.iter_mut() { *v *= inv_det; }
        Some(Self { data: inv })
    }
}
impl Mul for Mat4 { type Output = Self; #[inline] fn mul(self, o: Self) -> Self { mat4_mul(&self, &o) } }
impl Mul<&Mat4> for &Mat4 { type Output = Mat4; #[inline] fn mul(self, o: &Mat4) -> Mat4 { mat4_mul(self, o) } }

pub fn mat4_mul(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [0.0; 16];
    for c in 0..4 { for r in 0..4 { out[c*4+r] = a.data[r]*b.data[c*4] + a.data[4+r]*b.data[c*4+1] + a.data[2*4+r]*b.data[c*4+2] + a.data[3*4+r]*b.data[c*4+3]; }}
    Mat4 { data: out }
}

/// Matriks proyeksi perspektif OpenGL (NDC z: -1..1), column-major.
/// Parameter yang tidak masuk akal dijepit agar tidak menghasilkan NaN/inf.
pub fn mat4_perspective_gl(fov_deg: f32, aspect: f32, near: f32, far: f32) -> Mat4 {
    let fov = if fov_deg.is_finite() { fov_deg.clamp(1.0, 179.0) } else { 45.0 };
    let aspect = if aspect.is_finite() && aspect > 0.0 { aspect } else { 1.0 };
    let near = if near.is_finite() && near > 0.0 { near } else { 0.1 };
    let far = if far.is_finite() && far > near { far } else { near + 100.0 };
    let f = 1.0 / ((fov * PI / 180.0) * 0.5).tan();
    Mat4 { data: [ f/aspect,0.0,0.0,0.0, 0.0,f,0.0,0.0, 0.0,0.0,(far+near)/(near-far),-1.0, 0.0,0.0,(2.0*far*near)/(near-far),0.0 ] }
}

/// Kotak pembatas sejajar sumbu (dipakai untuk culling & framing kamera).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Aabb { pub min: Vec3, pub max: Vec3 }
impl Default for Aabb { fn default() -> Self { Self::EMPTY } }
impl Aabb {
    /// Kotak kosong: min = +inf, max = -inf sehingga `union` bekerja tanpa kasus khusus.
    pub const EMPTY: Self = Self { min: Vec3 { x: f32::INFINITY, y: f32::INFINITY, z: f32::INFINITY }, max: Vec3 { x: f32::NEG_INFINITY, y: f32::NEG_INFINITY, z: f32::NEG_INFINITY } };

    pub fn new(min: Vec3, max: Vec3) -> Self { Self { min, max } }

    /// Dari pusat + setengah-ukuran.
    pub fn from_center_extents(center: Vec3, half: Vec3) -> Self {
        let half = half.abs();
        Self { min: center - half, max: center + half }
    }

    /// Bangun dari titik-titik; nilai non-finite dilewati agar hasilnya tetap valid.
    pub fn from_points<I: IntoIterator<Item = Vec3>>(points: I) -> Self {
        let mut box3 = Self::EMPTY;
        for p in points { if p.is_finite() { box3 = box3.union_point(p); } }
        box3
    }

    #[inline] pub fn is_empty(&self) -> bool { self.min.x > self.max.x || self.min.y > self.max.y || self.min.z > self.max.z }
    #[inline] pub fn center(&self) -> Vec3 { if self.is_empty() { Vec3::ZERO } else { (self.min + self.max) * 0.5 } }
    #[inline] pub fn extents(&self) -> Vec3 { if self.is_empty() { Vec3::ZERO } else { (self.max - self.min) * 0.5 } }
    /// Ukuran penuh (max - min).
    #[inline] pub fn size(&self) -> Vec3 { if self.is_empty() { Vec3::ZERO } else { self.max - self.min } }
    /// Sumbu terpanjang (dipakai untuk memilih bidang pemisah/LOD).
    #[inline] pub fn max_extent(&self) -> f32 { let s = self.size(); s.x.max(s.y).max(s.z) }
    pub fn radius(&self) -> f32 { self.extents().length() }
    /// Radius bola yang melingkupi seluruh kotak (dari pusat AABB).
    #[inline] pub fn bounding_sphere(&self) -> (Vec3, f32) { (self.center(), self.extents().length()) }
    pub fn union_point(&self, p: Vec3) -> Self { Self { min: self.min.min(&p), max: self.max.max(&p) } }
    pub fn union(&self, other: &Self) -> Self {
        if self.is_empty() { return *other; }
        if other.is_empty() { return *self; }
        Self { min: self.min.min(&other.min), max: self.max.max(&other.max) }
    }
    /// Perbesar kotak ke segala arah sebesar `amount`.
    pub fn expand(&self, amount: f32) -> Self {
        if self.is_empty() || !amount.is_finite() { return *self; }
        let e = Vec3::splat(amount.abs());
        Self { min: self.min - e, max: self.max + e }
    }
    pub fn contains_point(&self, p: Vec3) -> bool {
        !self.is_empty()
            && p.x >= self.min.x && p.x <= self.max.x
            && p.y >= self.min.y && p.y <= self.max.y
            && p.z >= self.min.z && p.z <= self.max.z
    }
    /// Uji cepat bola-vs-kotak (untuk frustum/objek culling bertingkat).
    pub fn intersects_sphere(&self, center: Vec3, radius: f32) -> bool {
        if self.is_empty() { return false; }
        let closest = Vec3::new(
            center.x.clamp(self.min.x, self.max.x),
            center.y.clamp(self.min.y, self.max.y),
            center.z.clamp(self.min.z, self.max.z),
        );
        center.distance_squared(&closest) <= radius * radius
    }
    /// Uji AABB-vs-AABB (dipakai untuk broadphase/overlap seleksi).
    pub fn intersects_aabb(&self, other: &Self) -> bool {
        if self.is_empty() || other.is_empty() { return false; }
        self.min.x <= other.max.x && self.max.x >= other.min.x
            && self.min.y <= other.max.y && self.max.y >= other.min.y
            && self.min.z <= other.max.z && self.max.z >= other.min.z
    }
    /// Kotak baru setelah seluruh 8 sudut ditransformasi (rotasi/skala ikut dihitung).
    pub fn transformed(&self, m: &Mat4) -> Self {
        if self.is_empty() { return Self::EMPTY; }
        let (x0, y0, z0) = (self.min.x, self.min.y, self.min.z);
        let (x1, y1, z1) = (self.max.x, self.max.y, self.max.z);
        Self::from_points([
            m.transform_point(Vec3::new(x0, y0, z0)),
            m.transform_point(Vec3::new(x1, y0, z0)),
            m.transform_point(Vec3::new(x0, y1, z0)),
            m.transform_point(Vec3::new(x1, y1, z0)),
            m.transform_point(Vec3::new(x0, y0, z1)),
            m.transform_point(Vec3::new(x1, y0, z1)),
            m.transform_point(Vec3::new(x0, y1, z1)),
            m.transform_point(Vec3::new(x1, y1, z1)),
        ])
    }
}

/// Frustum kamera hasil ekstraksi matriks view-projection (Gribb-Hartmann).
/// Dipakai untuk culling objek di luar layar sebelum draw call dikirim ke GPU.
#[derive(Debug, Clone, Copy)]
pub struct Frustum { pub planes: [[f32; 4]; 6] }
impl Default for Frustum { fn default() -> Self { Self { planes: [[0.0, 0.0, 0.0, 1.0]; 6] } } }
impl Frustum {
    /// Frustum "tak terbatas": semua uji bola/AABB lolos (untuk mematikan culling).
    pub const INFINITE: Self = Self { planes: [[0.0, 0.0, 0.0, 1.0]; 6] };

    /// Ekstrak 6 bidang dari `proj * view`. Urutan: kiri, kanan, bawah, atas, near, far.
    /// Bidang dinormalisasi agar jarak bersatuan dan toleransi radius konsisten.
    pub fn from_view_projection(vp: &Mat4) -> Self {
        let row = |i: usize| [vp.data[i], vp.data[4 + i], vp.data[8 + i], vp.data[12 + i]];
        let (r0, r1, r2, r3) = (row(0), row(1), row(2), row(3));
        let add = |a: [f32; 4], b: [f32; 4]| [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];
        let sub = |a: [f32; 4], b: [f32; 4]| [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]];

        let mut planes = [add(r3, r0), sub(r3, r0), add(r3, r1), sub(r3, r1), add(r3, r2), sub(r3, r2)];
        for p in planes.iter_mut() {
            let len = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
            if len > 1e-8 {
                let inv = 1.0 / len;
                p[0] *= inv; p[1] *= inv; p[2] *= inv; p[3] *= inv;
            } else {
                // Bidang rusak tidak boleh meng-cull segalanya: jadikan netral.
                *p = [0.0, 0.0, 0.0, 1.0];
            }
        }
        Self { planes }
    }

    /// `true` bila bola masih menyentuh frustum (di luar satu bidang pun berarti tidak terlihat).
    pub fn contains_sphere(&self, center: Vec3, radius: f32) -> bool {
        if !center.is_finite() { return false; }
        let r = if radius.is_finite() { radius.abs() } else { 0.0 };
        for p in &self.planes {
            if p[0] * center.x + p[1] * center.y + p[2] * center.z + p[3] < -r { return false; }
        }
        true
    }

    /// Uji AABB memakai "p-vertex" (titik terjauh searah normal bidang).
    pub fn contains_aabb(&self, a: &Aabb) -> bool {
        if a.is_empty() { return true; }
        for p in &self.planes {
            let (nx, ny, nz, d) = (p[0], p[1], p[2], p[3]);
            let px = if nx >= 0.0 { a.max.x } else { a.min.x };
            let py = if ny >= 0.0 { a.max.y } else { a.min.y };
            let pz = if nz >= 0.0 { a.max.z } else { a.min.z };
            if nx * px + ny * py + nz * pz + d < 0.0 { return false; }
        }
        true
    }
}

// ============================================================================
// 3. BUFFERS & MESHES
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)] pub enum BufferUsage { Static, Dynamic, Stream }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum PixelFormat { R8G8B8, R8G8B8A8, RGBA16F, RGBA32F, Depth32F, Astc4x4Rgba, Astc6x6Rgba }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum FilterMode { Nearest, Linear, LinearMipmapLinear }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum AddressMode { Repeat, ClampToEdge, MirroredRepeat }

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SamplerState { pub min_filter: FilterMode, pub mag_filter: FilterMode, pub address_u: AddressMode, pub address_v: AddressMode, pub max_anisotropy: f32 }
impl Default for SamplerState { fn default() -> Self { Self { min_filter: FilterMode::LinearMipmapLinear, mag_filter: FilterMode::Linear, address_u: AddressMode::Repeat, address_v: AddressMode::Repeat, max_anisotropy: 1.0 } } }

#[derive(Debug, Clone)]
pub struct Texture { pub name: String, pub width: u32, pub height: u32, pub format: PixelFormat, pub mip_count: u32, pub cubemap: bool, pub sampler: SamplerState, pub data: Vec<u8> }
impl Texture {
    pub fn new(name: &str, width: u32, height: u32, format: PixelFormat) -> Self { Self { name: name.to_string(), width, height, format, mip_count: 1, cubemap: false, sampler: SamplerState::default(), data: Vec::new() } }
    pub fn with_compressed_data(name: &str, width: u32, height: u32, format: PixelFormat, mip_count: u32, data: Vec<u8>) -> Self { Self { name: name.to_string(), width, height, format, mip_count: mip_count.max(1), cubemap: false, sampler: SamplerState::default(), data } }
    /// Ukuran tekstur valid (bukan 0x0) supaya backend tidak mengalokasikan buffer kosong.
    #[inline] pub fn is_valid(&self) -> bool { self.width > 0 && self.height > 0 }
}

/// Vertex 56-byte: 32 byte atribut dasar (posisi/normal/uv) + 24 byte atribut skinning.
/// Tata letak ini dipakai langsung oleh `vertex_attrib_pointer` di backend (offset-nya
/// diambil dari `offset_of!`), jangan diubah urutannya.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vertex {
    pub position: [f32; 3], // offset 0,  12 bytes
    pub normal: [f32; 3],   // offset 12, 12 bytes
    pub uv: [f32; 2],       // offset 24,  8 bytes
    pub joints: [u16; 4],   // offset 32,  8 bytes (indeks tulang, max 4 per vertex)
    pub weights: [f32; 4],  // offset 40, 16 bytes (bobot, total 1.0)
}
impl Vertex {
    /// Vertex statis (tanpa skinning).
    pub fn new(position: [f32; 3], normal: [f32; 3], uv: [f32; 2]) -> Self {
        Self { position, normal, uv, joints: [0; 4], weights: [0.0; 4] }
    }
    /// Apakah vertex ini benar-benar dipengaruhi tulang (total bobot > 0).
    #[inline] pub fn is_skinned(&self) -> bool { self.weights.iter().sum::<f32>() > 0.0 }
    /// Total bobot skin (1.0 untuk vertex yang sudah dinormalisasi).
    #[inline] pub fn total_weight(&self) -> f32 { self.weights.iter().sum() }
    /// Indeks joint tertinggi yang dipakai, `None` bila vertex statis.
    pub fn max_joint_index(&self) -> Option<u16> {
        let mut max_joint = None;
        for (i, w) in self.weights.iter().enumerate() {
            if *w > 0.0 { max_joint = Some(max_joint.map_or(self.joints[i], |m: u16| m.max(self.joints[i]))); }
        }
        max_joint
    }
    #[inline] pub fn is_finite(&self) -> bool {
        self.position.iter().all(|v| v.is_finite()) && self.normal.iter().all(|v| v.is_finite()) && self.uv.iter().all(|v| v.is_finite())
    }
    /// Normalisasi bobot skin + saring indeks joint di luar kapasitas shader.
    /// Vertex tanpa bobot (statis) dibiarkan apa adanya.
    fn sanitize_skinning(&mut self) {
        let total: f32 = self.weights.iter().sum();
        if !total.is_finite() || total <= 0.0 {
            self.joints = [0; 4];
            self.weights = [0.0; 4];
            return;
        }
        // Bobot negatif/NaN dijadikan nol, lalu seluruh bobot diskalakan agar berjumlah 1.0.
        let mut valid_total = 0.0;
        for w in self.weights.iter_mut() {
            if !w.is_finite() || *w < 0.0 { *w = 0.0; }
            valid_total += *w;
        }
        if valid_total <= 0.0 {
            self.joints = [0; 4];
            self.weights = [0.0; 4];
            return;
        }
        let inv = 1.0 / valid_total;
        for w in self.weights.iter_mut() { *w *= inv; }
        // Indeks joint >= MAX_SKIN_JOINTS akan membaca di luar array uniform di GPU.
        for j in self.joints.iter_mut() { if *j as usize >= MAX_SKIN_JOINTS { *j = 0; } }
    }
}

#[derive(Debug, Clone)] pub struct VertexBuffer { pub usage: BufferUsage, pub vertices: Vec<Vertex> }
impl VertexBuffer {
    #[inline] pub fn num_vertices(&self) -> usize { self.vertices.len() }
    pub fn new(usage: BufferUsage, vertices: Vec<Vertex>) -> Self { Self { usage, vertices } }
}

#[derive(Debug, Clone)] pub enum IndexData { U16(Vec<u16>), U32(Vec<u32>) }
impl IndexData {
    #[inline] pub fn len(&self) -> usize { match self { IndexData::U16(v) => v.len(), IndexData::U32(v) => v.len() } }
    #[inline] pub fn is_empty(&self) -> bool { self.len() == 0 }
    #[inline] pub fn is_u16(&self) -> bool { matches!(self, IndexData::U16(_)) }
    /// Indeks maksimum (0 bila kosong) — dipakai untuk validasi & pemilihan tipe buffer.
    pub fn max_index(&self) -> u32 { match self { IndexData::U16(v) => v.iter().copied().max().unwrap_or(0) as u32, IndexData::U32(v) => v.iter().copied().max().unwrap_or(0) } }
    /// Salinan seluruh indeks sebagai u32 (dipakai untuk validasi winding & split mesh).
    pub fn to_u32_vec(&self) -> Vec<u32> { match self { IndexData::U16(v) => v.iter().map(|i| *i as u32).collect(), IndexData::U32(v) => v.clone() } }
}
#[derive(Debug, Clone)] pub struct IndexBuffer { pub data: IndexData, pub usage: BufferUsage }
impl IndexBuffer {
    #[inline] pub fn len(&self) -> usize { self.data.len() }
    #[inline] pub fn is_empty(&self) -> bool { self.data.is_empty() }
    #[inline] pub fn new(data: IndexData, usage: BufferUsage) -> Self { Self { data, usage } }
}

#[derive(Debug, Clone)]
pub struct Mesh {
    pub name: String,
    pub vertex_buffer: VertexBuffer,
    pub index_buffer: IndexBuffer,
    pub bounding_radius: f32,
    /// AABB lokal yang dihitung sekali saat mesh dibuat (dipakai untuk culling & framing).
    /// Tidak ikut berubah bila `vertex_buffer` dimodifikasi manual — panggil
    /// `recompute_bounds()` setelah mengubah vertex di luar konstruktor.
    pub local_aabb: Aabb,
}
impl Mesh {
    pub fn new(name: &str, mut vertices: Vec<Vertex>, indices_u32: Vec<u32>) -> Self {
        // Bobot skin dinormalisasi & indeks joint disaring agar shader tidak membaca
        // di luar `u_skinMatrices[128]` dan vertex tidak "meledak" ke origin.
        for v in vertices.iter_mut() { v.sanitize_skinning(); }

        // Hitung pusat AABB hanya dari vertex finite, lalu radius = jarak terjauh dari pusat itu.
        let mut min = Vec3::new(f32::INFINITY, f32::INFINITY, f32::INFINITY);
        let mut max = Vec3::new(f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
        for v in &vertices {
            if !v.position.iter().all(|c| c.is_finite()) { continue; }
            min = min.min(&Vec3::new(v.position[0], v.position[1], v.position[2]));
            max = max.max(&Vec3::new(v.position[0], v.position[1], v.position[2]));
        }
        let local_aabb = if min.x > max.x { Aabb::EMPTY } else { Aabb::new(min, max) };
        let bounding_radius = if local_aabb.is_empty() {
            0.0 // tidak ada vertex valid
        } else {
            let center = local_aabb.center();
            let mut max_r_sq = 0.0f32;
            for v in &vertices {
                let dx = v.position[0] - center.x; let dy = v.position[1] - center.y; let dz = v.position[2] - center.z;
                let d = dx * dx + dy * dy + dz * dz;
                if d.is_finite() { max_r_sq = max_r_sq.max(d); }
            }
            max_r_sq.sqrt()
        };

        let max_idx = indices_u32.iter().copied().max().unwrap_or(0);
        let index_data = if max_idx <= u16::MAX as u32 { IndexData::U16(indices_u32.into_iter().map(|i| i as u16).collect()) } else { IndexData::U32(indices_u32) };
        Self { name: name.to_string(), vertex_buffer: VertexBuffer { usage: BufferUsage::Static, vertices }, index_buffer: IndexBuffer { data: index_data, usage: BufferUsage::Static }, bounding_radius, local_aabb }
    }

    #[inline] pub fn vertex_count(&self) -> usize { self.vertex_buffer.vertices.len() }
    #[inline] pub fn triangle_count(&self) -> usize { self.index_buffer.len() / 3 }
    #[inline] pub fn is_empty(&self) -> bool { self.vertex_buffer.vertices.is_empty() || self.index_buffer.is_empty() }

    /// AABB lokal (di-cache saat konstruksi; O(1) sehingga aman dipanggil per frame).
    #[inline] pub fn aabb(&self) -> Aabb { self.local_aabb }

    /// Pusat geometri lokal (pusat AABB). Dipakai sebagai pivot rotasi/kamera.
    #[inline] pub fn center(&self) -> Vec3 { self.local_aabb.center() }

    /// Hitung ulang AABB + radius setelah vertex diubah manual (mis. hasil edit vertex).
    pub fn recompute_bounds(&mut self) {
        self.local_aabb = Aabb::from_points(self.vertex_buffer.vertices.iter().map(|v| Vec3::new(v.position[0], v.position[1], v.position[2])));
        self.bounding_radius = if self.local_aabb.is_empty() {
            0.0
        } else {
            let c = self.local_aabb.center();
            self.vertex_buffer.vertices.iter()
                .map(|v| Vec3::new(v.position[0], v.position[1], v.position[2]).distance(&c))
                .filter(|d| d.is_finite())
                .fold(0.0f32, f32::max)
        };
    }

    /// Sidik jari geometri 64-bit (FNV-1a). Backend GLES meng-cache buffer GPU
    /// berdasarkan `name`; hash ini memungkinkan cache yang benar untuk mesh
    /// berukuran sama tetapi berbeda isi (mis. dua sphere radius berbeda).
    pub fn content_hash(&self) -> u64 {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        let mut mix = |bytes: &[u8]| { for b in bytes { h ^= *b as u64; h = h.wrapping_mul(0x0000_0100_0000_01b3); } };
        mix(&(self.vertex_count() as u64).to_le_bytes());
        mix(&(self.index_buffer.len() as u64).to_le_bytes());
        mix(&self.bounding_radius.to_bits().to_le_bytes());
        for v in self.vertex_buffer.vertices.iter().take(8).chain(self.vertex_buffer.vertices.iter().rev().take(8)) {
            mix(&v.position[0].to_bits().to_le_bytes());
            mix(&v.position[1].to_bits().to_le_bytes());
            mix(&v.position[2].to_bits().to_le_bytes());
        }
        h
    }

    /// Radius dunia setelah skala non-seragam (dipakai untuk culling jarak).
    #[inline] pub fn world_bounding_radius(&self, scale: Vec3) -> f32 { let max = scale.x.abs().max(scale.y.abs()).max(scale.z.abs()); self.bounding_radius * max }

    /// Periksa masalah yang membuat upload ke GPU gagal atau hasil render rusak.
    /// Mengembalikan daftar masalah (maksimal 8) tanpa memodifikasi mesh.
    pub fn validate(&self) -> Vec<String> {
        let mut issues = Vec::new();
        let vcount = self.vertex_count() as u32;

        if self.index_buffer.is_empty() && !self.vertex_buffer.vertices.is_empty() {
            issues.push("mesh punya vertex tetapi tidak punya indeks".to_string());
        }
        if self.index_buffer.len() % 3 != 0 {
            issues.push(format!("jumlah indeks {} bukan kelipatan 3", self.index_buffer.len()));
        }
        let max_idx = self.index_buffer.data.max_index();
        if max_idx >= vcount && vcount > 0 {
            issues.push(format!("indeks maksimum {} di luar jumlah vertex {}", max_idx, vcount));
        }
        for (i, v) in self.vertex_buffer.vertices.iter().enumerate() {
            if !v.is_finite() {
                if issues.len() < 8 { issues.push(format!("vertex {} mengandung nilai non-finite", i)); }
                else { break; }
            }
            // Weight 0 dengan joint tidak nol tidak berbahaya, tetapi weight > 0 dengan
            // joint di luar kapasitas shader akan membaca uniform di luar batas.
            if let Some(j) = v.max_joint_index() {
                if j as usize >= MAX_SKIN_JOINTS && issues.len() < 8 {
                    issues.push(format!("vertex {} memakai joint {} (maks {})", i, j, MAX_SKIN_JOINTS - 1));
                }
            }
            if v.is_skinned() && (v.total_weight() - 1.0).abs() > 1e-3 && issues.len() < 8 {
                issues.push(format!("vertex {} total bobot skin {} (harus 1.0)", i, v.total_weight()));
            }
        }
        if !self.bounding_radius.is_finite() {
            issues.push("bounding_radius tidak finite".to_string());
        }
        issues
    }

    pub fn create_box(half_extents: Vec3) -> Self {
        let x=half_extents.x; let y=half_extents.y; let z=half_extents.z;
        let raw = [[-x,-y,z],[x,-y,z],[x,y,z],[-x,y,z],[x,-y,-z],[-x,-y,-z],[-x,y,-z],[x,y,-z],[-x,y,z],[x,y,z],[x,y,-z],[-x,y,-z],[-x,-y,-z],[x,-y,-z],[x,-y,z],[-x,-y,z],[x,-y,z],[x,-y,-z],[x,y,-z],[x,y,z],[-x,-y,-z],[-x,-y,z],[-x,y,z],[-x,y,-z]];
        let norms = [[0.0,0.0,1.0],[0.0,0.0,-1.0],[0.0,1.0,0.0],[0.0,-1.0,0.0],[1.0,0.0,0.0],[-1.0,0.0,0.0]];
        let uvs = [[0.0,0.0],[1.0,0.0],[1.0,1.0],[0.0,1.0]];
        let mut v = Vec::with_capacity(24);
        for i in 0..24 { v.push(Vertex::new(raw[i], norms[i/4], uvs[i%4])); }
        let mut idx = Vec::with_capacity(36);
        for f in 0..6u32 { let b = f*4; idx.extend_from_slice(&[b,b+1,b+2,b,b+2,b+3]); }
        Self::new("BoxPrimitive", v, idx)
    }

    pub fn create_sphere(radius: f32, lat_bands: u32, lon_bands: u32) -> Self {
        let lb = lat_bands.max(2); let nb = lon_bands.max(3);
        let radius = if radius.is_finite() && radius != 0.0 { radius } else { 1.0 };
        let stride = nb + 1;
        let mut v = Vec::with_capacity(((lb + 1) * stride) as usize);
        let mut idx = Vec::with_capacity((lb * nb * 6) as usize);

        for lat in 0..=lb {
            let theta = (lat as f32) * PI / (lb as f32); let (st, ct) = theta.sin_cos();
            for lon in 0..=nb {
                let phi = (lon as f32) * 2.0 * PI / (nb as f32); let (sp, cp) = phi.sin_cos();
                let nx=cp*st; let ny=ct; let nz=sp*st;
                v.push(Vertex::new([nx*radius, ny*radius, nz*radius], [nx,ny,nz], [1.0-(lon as f32/nb as f32), lat as f32/lb as f32]));
            }
        }

        // Kutub menghasilkan segitiga dengan dua vertex identik; lewati agar tidak ada
        // triangle degenerat (area nol) yang memboroskan vertex shader & bikin artefak normal.
        for lat in 0..lb {
            for lon in 0..nb {
                let f = lat * stride + lon; let s = f + stride;
                if lat != 0 { idx.extend_from_slice(&[f + 1, s, f]); }
                if lat != lb - 1 { idx.extend_from_slice(&[f + 1, s + 1, s]); }
            }
        }
        Self::new("SpherePrimitive", v, idx)
    }

    /// Silinder tegak pada sumbu Y, dengan tutup atas/bawah (watertight).
    /// Vertex rim tutup diduplikasi agar normal tutup tetap rata (+Y/-Y).
    pub fn create_cylinder(radius: f32, height: f32, radial_segments: u32) -> Self {
        let r = if radius.is_finite() && radius > 0.0 { radius } else { 1.0 };
        let h = if height.is_finite() && height.abs() > 1e-6 { height.abs() } else { 1.0 };
        let seg = radial_segments.max(3);
        let half = h * 0.5;
        let stride = seg + 1;

        let mut v: Vec<Vertex> = Vec::with_capacity((stride * 4 + 2) as usize);
        // Sisi: ring atas lalu ring bawah (normal radial), urutan atas->bawah seperti sphere.
        for y in [half, -half] {
            for lon in 0..=seg {
                let phi = (lon as f32) * 2.0 * PI / (seg as f32);
                let (sp, cp) = phi.sin_cos();
                v.push(Vertex::new([cp * r, y, sp * r], [cp, 0.0, sp], [lon as f32 / seg as f32, if y > 0.0 { 1.0 } else { 0.0 }]));
            }
        }
        // Rim tutup atas (+Y) dan bawah (-Y), posisi sama tetapi normal rata.
        for y in [half, -half] {
            for lon in 0..=seg {
                let phi = (lon as f32) * 2.0 * PI / (seg as f32);
                let (sp, cp) = phi.sin_cos();
                let ny = if y > 0.0 { 1.0 } else { -1.0 };
                v.push(Vertex::new([cp * r, y, sp * r], [0.0, ny, 0.0], [0.5 + 0.5 * cp, 0.5 + 0.5 * sp * ny]));
            }
        }
        let top_center = v.len() as u32; v.push(Vertex::new([0.0, half, 0.0], [0.0, 1.0, 0.0], [0.5, 0.5]));
        let bot_center = v.len() as u32; v.push(Vertex::new([0.0, -half, 0.0], [0.0, -1.0, 0.0], [0.5, 0.5]));

        let cap_top = stride * 2; // indeks awal ring rim atas
        let cap_bot = stride * 3; // indeks awal ring rim bawah
        let mut idx: Vec<u32> = Vec::with_capacity((seg * 12) as usize);
        for lon in 0..seg {
            let (t0, t1) = (lon, lon + 1);
            let (b0, b1) = (stride + lon, stride + lon + 1);
            // Sisi: (atas[phi], atas[phi+d], bawah[phi]) menghadap keluar.
            idx.extend_from_slice(&[t0, t1, b0]);
            idx.extend_from_slice(&[t1, b1, b0]);
            // Tutup: kipas dari pusat. Rim +Y diurutkan phi+d -> phi, rim -Y sebaliknya,
            // supaya normal geometri searah dengan normal vertex (keluar dari silinder).
            idx.extend_from_slice(&[top_center, cap_top + lon + 1, cap_top + lon]);
            idx.extend_from_slice(&[bot_center, cap_bot + lon, cap_bot + lon + 1]);
        }
        Self::new("CylinderPrimitive", v, idx)
    }

    /// Kapsul tegak pada sumbu Y: `height` = panjang bagian silinder saja
    /// (tinggi total = height + 2 * radius). Dibentuk sebagai sapuan profil
    /// setengah bola + silinder + setengah bola dengan normal analitis.
    pub fn create_capsule(radius: f32, height: f32, radial_segments: u32, cap_segments: u32) -> Self {
        let r = if radius.is_finite() && radius > 0.0 { radius } else { 1.0 };
        let h = if height.is_finite() && height.abs() > 1e-6 { height.abs() } else { r * 0.02 };
        let seg = radial_segments.max(3);
        let cap = cap_segments.max(1);
        let half = h * 0.5;
        let stride = seg + 1;

        // Daftar ring: (y, sudut polar). Sudut +PI/2 (kutub atas) turun ke -PI/2 (kutub bawah),
        // sehingga urutan ring sama dengan sphere dan pola indeksnya bisa dipakai ulang.
        let mut rings: Vec<(f32, f32)> = Vec::with_capacity((2 * cap + 2) as usize);
        for k in 0..=cap {
            let ang = PI * 0.5 * (1.0 - k as f32 / cap as f32); // +PI/2 .. 0
            rings.push((half + r * ang.sin(), ang));
        }
        for k in 0..=cap {
            let ang = -PI * 0.5 * (k as f32 / cap as f32); // 0 .. -PI/2
            rings.push((-half + r * ang.sin(), ang));
        }

        let mut v: Vec<Vertex> = Vec::with_capacity((rings.len() as u32 * stride) as usize);
        let last = rings.len() as f32 - 1.0;
        for (ri, (y, ang)) in rings.iter().enumerate() {
            let (sa, ca) = ang.sin_cos(); // ca = cos(ang) >= 0
            let ring_r = r * ca;
            for lon in 0..=seg {
                let phi = (lon as f32) * 2.0 * PI / (seg as f32);
                let (sp, cp) = phi.sin_cos();
                v.push(Vertex::new(
                    [ring_r * cp, *y, ring_r * sp],
                    [ca * cp, sa, ca * sp],
                    [lon as f32 / seg as f32, 1.0 - ri as f32 / last],
                ));
            }
        }

        let bands = rings.len() - 1;
        let last_band = bands as u32 - 1;
        let mut idx: Vec<u32> = Vec::with_capacity(bands * seg as usize * 6);
        for lat in 0..bands as u32 {
            for lon in 0..seg {
                let f = lat * stride + lon;
                let s = f + stride;
                if lat != 0 { idx.extend_from_slice(&[f + 1, s, f]); }
                if lat != last_band { idx.extend_from_slice(&[f + 1, s + 1, s]); }
            }
        }
        Self::new("CapsulePrimitive", v, idx)
    }
}

// ============================================================================
// 4. GRAPHICS & MATERIALS
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)] pub enum GraphicsBackend { GLES3, Vulkan }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum CullMode { None, Back, Front, FrontAndBack }
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)] pub enum BlendType { None = 0, Normal = 1, Additive = 2, Multiply = 3 }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum FogType { None, Linear, Exp, Exp2 }

#[derive(Debug, Clone)] pub struct Shader { pub name: String, pub vertex_code: String, pub fragment_code: String, pub ready: bool }
impl Shader {
    pub fn new(n: &str, v: &str, f: &str) -> Self { Self { name: n.to_string(), vertex_code: v.to_string(), fragment_code: f.to_string(), ready: true } }
    /// Shader yang gagal dikompilasi di backend ditandai tidak siap; objek yang
    /// memakainya dilewati agar tidak menghasilkan draw call dengan program invalid.
    pub fn mark_not_ready(&mut self) { self.ready = false; }
}

#[derive(Debug, Clone)]
pub struct StandardMaterial { pub name: String, pub shader_name: String, pub diffuse: Color, pub metalness: f32, pub gloss: f32, pub clear_coat: f32, pub sheen: Color, pub iridescence: f32, pub diffuse_map: Option<Arc<Texture>>, pub normal_map: Option<Arc<Texture>>, pub cull: CullMode, pub blend_type: BlendType }
impl Default for StandardMaterial {
    fn default() -> Self { Self { name: "StandardMaterial".into(), shader_name: "StandardPBRMobile".into(), diffuse: Color::WHITE, metalness: 0.0, gloss: 0.5, clear_coat: 0.0, sheen: Color::BLACK, iridescence: 0.0, diffuse_map: None, normal_map: None, cull: CullMode::Back, blend_type: BlendType::None } }
}
impl StandardMaterial {
    /// Material campuran (perlu diurutkan dari jauh ke dekat).
    #[inline] pub fn is_transparent(&self) -> bool { self.blend_type != BlendType::None || self.diffuse.a < 1.0 }
    /// Apakah ada nilai yang perlu dijepit/dibersihkan sebelum dikirim ke GPU.
    /// Pemeriksaan murah (tanpa alokasi) supaya bisa dipanggil tiap draw.
    #[inline] pub fn needs_sanitize(&self) -> bool {
        !self.metalness.is_finite() || !(0.0..=1.0).contains(&self.metalness)
            || !self.gloss.is_finite() || !(0.0..=1.0).contains(&self.gloss)
            || !self.clear_coat.is_finite() || !(0.0..=1.0).contains(&self.clear_coat)
            || !self.iridescence.is_finite() || !(0.0..=1.0).contains(&self.iridescence)
            || !self.diffuse.is_finite() || !self.sheen.is_finite()
    }
    /// Nilai material yang tidak masuk akal dijepit agar shader tidak menghasilkan NaN.
    pub fn sanitized(&self) -> Self {
        let mut m = self.clone();
        m.metalness = if m.metalness.is_finite() { m.metalness.clamp(0.0, 1.0) } else { 0.0 };
        m.gloss = if m.gloss.is_finite() { m.gloss.clamp(0.0, 1.0) } else { 0.5 };
        m.clear_coat = if m.clear_coat.is_finite() { m.clear_coat.clamp(0.0, 1.0) } else { 0.0 };
        m.iridescence = if m.iridescence.is_finite() { m.iridescence.clamp(0.0, 1.0) } else { 0.0 };
        if !m.diffuse.is_finite() { m.diffuse = Color::WHITE; }
        if !m.sheen.is_finite() { m.sheen = Color::BLACK; }
        m
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SceneLightUniform { pub direction_or_pos: Vec3, pub is_directional: bool, pub color: Color, pub intensity: f32, pub range: f32 }
impl Default for SceneLightUniform { fn default() -> Self { Self { direction_or_pos: Vec3::new(0.4,0.8,0.5).normalized(), is_directional: true, color: Color::WHITE, intensity: 1.0, range: 20.0 } } }
impl SceneLightUniform {
    /// Arah cahaya ternormalisasi (aman untuk directional maupun point light).
    pub fn light_direction(&self) -> Vec3 {
        if self.is_directional { self.direction_or_pos.normalized() } else { Vec3::ZERO }
    }
    /// Warna x intensitas yang dikirim ke shader.
    #[inline] pub fn radiance(&self) -> Vec3 {
        let i = if self.intensity.is_finite() { self.intensity.max(0.0) } else { 0.0 };
        Vec3::new(self.color.r, self.color.g, self.color.b).mul_scalar(i)
    }
}

pub trait RenderBackend {
    fn begin_pass(&mut self, clear: Option<Color>, cam_pos: Vec3, fov: f32, far: f32, ambient: Color, light: SceneLightUniform);
    fn execute_draw(&mut self, mesh: &Mesh, mat: &StandardMaterial, shader: &Shader, scene: &Scene, world: &Mat4, skin_matrices: &[Mat4]);
    fn end_pass(&mut self);
}

/// Statistik satu frame render (dipakai untuk HUD/debug & uji regresi).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FrameStats {
    pub draw_calls: u32,
    pub state_changes: u32,
    pub culled_entities: u32,
    pub triangles_rendered: usize,
    /// Entitas yang benar-benar dikirim ke backend (setelah culling & validasi).
    pub visible_entities: u32,
    /// Draw yang dilewati karena shader belum siap / material invalid.
    pub skipped_draws: u32,
}

pub struct GraphicsDevice { pub backend: GraphicsBackend, pub width: u32, pub height: u32, pub samples: u32, pub afbc_enabled: bool, pub astc_supported: bool, pub supports_clustered_lighting: bool, pub frustum_culling: bool, pub draw_calls: u32, pub state_changes: u32, pub culled_entities: u32, pub triangles_rendered: usize, pub visible_entities: u32, pub skipped_draws: u32, active_shader: Option<String>, active_blend: Option<BlendType>, active_cull: Option<CullMode> }
impl GraphicsDevice {
    pub fn new(b: GraphicsBackend, w: u32, h: u32) -> Self {
        Self {
            backend: b, width: w.max(1), height: h.max(1), samples: 2, afbc_enabled: true, astc_supported: true,
            supports_clustered_lighting: b == GraphicsBackend::Vulkan, frustum_culling: true,
            draw_calls: 0, state_changes: 0, culled_entities: 0, triangles_rendered: 0, visible_entities: 0, skipped_draws: 0,
            active_shader: None, active_blend: None, active_cull: None,
        }
    }
    /// Ukuran viewport (aspek dipakai untuk frustum culling di core).
    /// Panggil ini saat surface Android berubah ukuran agar culling ikut menyesuaikan.
    pub fn set_viewport(&mut self, w: u32, h: u32) { self.width = w.max(1); self.height = h.max(1); }
    #[inline] pub fn aspect(&self) -> f32 { self.width as f32 / self.height.max(1) as f32 }
    pub fn begin_render_pass(&mut self, _c: Option<Color>) {
        self.draw_calls = 0; self.state_changes = 0; self.culled_entities = 0; self.triangles_rendered = 0;
        self.visible_entities = 0; self.skipped_draws = 0;
        self.active_shader = None; self.active_blend = None; self.active_cull = None;
    }
    pub fn record_draw_call(&mut self, m: &Mesh, mat: &StandardMaterial, s: &Shader, _sc: &Scene, _wm: &Mat4) {
        self.draw_calls+=1; self.triangles_rendered+=m.index_buffer.len()/3;
        if self.active_shader.as_deref()!=Some(s.name.as_str()) { self.active_shader=Some(s.name.clone()); self.state_changes+=1; }
        if self.active_blend!=Some(mat.blend_type) { self.active_blend=Some(mat.blend_type); self.state_changes+=1; }
        if self.active_cull!=Some(mat.cull) { self.active_cull=Some(mat.cull); self.state_changes+=1; }
    }
    /// Snapshot statistik frame berjalan.
    #[inline] pub fn stats(&self) -> FrameStats {
        FrameStats {
            draw_calls: self.draw_calls, state_changes: self.state_changes, culled_entities: self.culled_entities,
            triangles_rendered: self.triangles_rendered, visible_entities: self.visible_entities, skipped_draws: self.skipped_draws,
        }
    }
    /// Rasio piksel efektif vs resolusi (berguna saat memantau dynamic resolution).
    #[inline] pub fn pixel_count(&self) -> u64 { (self.width as u64) * (self.height as u64) }
}

// ============================================================================
// 5. INPUT & AUDIO
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)] pub enum KeyCode { W, A, S, D, Space, Shift, Escape }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)] pub enum MouseButton { Left, Middle, Right }
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)] pub enum PadButton { Face1, Face2, LShoulder1, RShoulder1 }

pub struct InputSystem {
    keys_down: HashSet<KeyCode>, mouse_buttons: HashSet<MouseButton>,
    pub mouse_pos: Vec2, pub mouse_delta: Vec2, pub wheel_delta: f32,
    pad_buttons: HashSet<PadButton>, pub pad_left_stick: Vec2,
}
impl Default for InputSystem { fn default() -> Self { Self::new() } }
impl InputSystem {
    pub fn new() -> Self { Self { keys_down: HashSet::new(), mouse_buttons: HashSet::new(), mouse_pos: Vec2::ZERO, mouse_delta: Vec2::ZERO, wheel_delta: 0.0, pad_buttons: HashSet::new(), pad_left_stick: Vec2::ZERO } }
    pub fn begin_frame(&mut self) { self.mouse_delta = Vec2::ZERO; self.wheel_delta = 0.0; }
    pub fn set_key(&mut self, k: KeyCode, p: bool) { if p { self.keys_down.insert(k); } else { self.keys_down.remove(&k); } }
    pub fn is_key_pressed(&self, k: KeyCode) -> bool { self.keys_down.contains(&k) }
    pub fn set_mouse_button(&mut self, b: MouseButton, p: bool) { if p { self.mouse_buttons.insert(b); } else { self.mouse_buttons.remove(&b); } }
    pub fn is_mouse_pressed(&self, b: MouseButton) -> bool { self.mouse_buttons.contains(&b) }
    pub fn set_pad_button(&mut self, b: PadButton, p: bool) { if p { self.pad_buttons.insert(b); } else { self.pad_buttons.remove(&b); } }
    pub fn is_pad_pressed(&self, b: PadButton) -> bool { self.pad_buttons.contains(&b) }
    /// Pindahkan kursor dan akumulasikan `mouse_delta` (dipakai orbit kamera).
    /// Delta dikumpulkan dalam satu frame lalu direset oleh `begin_frame`.
    pub fn set_mouse_position(&mut self, x: f32, y: f32) {
        if !x.is_finite() || !y.is_finite() { return; }
        let p = Vec2::new(x, y);
        self.mouse_delta += p - self.mouse_pos;
        self.mouse_pos = p;
    }
    /// Tambahkan putaran roda (zoom) pada frame berjalan.
    pub fn add_wheel(&mut self, delta: f32) { if delta.is_finite() { self.wheel_delta += delta; } }
    /// Vektor WASD ternormalisasi (panjang maksimum 1, diagonal tidak lebih cepat).
    pub fn movement_axis(&self) -> Vec2 {
        let mut x = 0.0; let mut y = 0.0;
        if self.is_key_pressed(KeyCode::D) { x += 1.0; }
        if self.is_key_pressed(KeyCode::A) { x -= 1.0; }
        if self.is_key_pressed(KeyCode::W) { y += 1.0; }
        if self.is_key_pressed(KeyCode::S) { y -= 1.0; }
        Vec2::new(x, y).normalized()
    }
    /// Lepas semua tombol (dipakai saat aplikasi kehilangan fokus, mis. onPause Android).
    pub fn release_all(&mut self) {
        self.keys_down.clear(); self.mouse_buttons.clear(); self.pad_buttons.clear();
        self.pad_left_stick = Vec2::ZERO; self.mouse_delta = Vec2::ZERO; self.wheel_delta = 0.0;
    }
}

#[derive(Debug, Clone, Copy, PartialEq)] pub enum DistanceModel { Linear, Inverse, Exponential }
#[derive(Debug, Clone)] pub struct SoundAsset { pub name: String, pub duration: f32 }
#[derive(Debug, Clone)]
pub struct SoundInstance3D { pub sound: SoundAsset, pub position: Vec3, pub volume: f32, pub pitch: f32, pub loop_sound: bool, pub min_distance: f32, pub max_distance: f32, pub roll_off_factor: f32, pub distance_model: DistanceModel, pub elapsed_time: f32, pub is_playing: bool }
impl SoundInstance3D {
    pub fn new(s: SoundAsset, p: Vec3) -> Self { Self { sound: s, position: p, volume: 1.0, pitch: 1.0, loop_sound: false, min_distance: 1.0, max_distance: 100.0, roll_off_factor: 1.0, distance_model: DistanceModel::Inverse, elapsed_time: 0.0, is_playing: true } }
    pub fn compute_attenuated_volume(&self, l: Vec3, m: f32) -> f32 {
        if !self.is_playing { return 0.0; }
        let mn = self.min_distance.max(f32::EPSILON); let mx = self.max_distance.max(mn + f32::EPSILON); let d = self.position.distance(&l);
        let g = if d <= mn { 1.0 } else if d >= mx { 0.0 } else { match self.distance_model { DistanceModel::Linear => 1.0 - self.roll_off_factor*(d-mn)/(mx-mn), DistanceModel::Inverse => mn / (mn + self.roll_off_factor*(d-mn)), DistanceModel::Exponential => (d/mn).powf(-self.roll_off_factor) } };
        (self.volume * g.clamp(0.0, 1.0) * m).clamp(0.0, 1.0)
    }
}
pub struct SoundManager { pub master_volume: f32, pub listener_position: Vec3, pub active_sounds: Vec<SoundInstance3D> }
impl Default for SoundManager { fn default() -> Self { Self::new() } }
impl SoundManager {
    pub fn new() -> Self { Self { master_volume: 1.0, listener_position: Vec3::ZERO, active_sounds: Vec::new() } }
    /// Posisi pendengar (biasanya kamera). Tidak ditimpa otomatis kecuali pemanggil
    /// memakai listener kamera lewat `Application::update`.
    #[inline] pub fn set_listener(&mut self, position: Vec3) { if position.is_finite() { self.listener_position = position; } }
    pub fn play_sound_3d(&mut self, s: SoundAsset, p: Vec3, l: bool) { let mut i = SoundInstance3D::new(s, p); i.loop_sound = l; self.active_sounds.push(i); }
    pub fn update(&mut self, dt: f32) {
        let dt = if dt.is_finite() && dt > 0.0 { dt } else { 0.0 };
        for i in &mut self.active_sounds {
            if !i.is_playing { continue; }
            if i.pitch > 0.0 { i.elapsed_time += dt * i.pitch; }
            if i.sound.duration > 0.0 && i.elapsed_time >= i.sound.duration {
                if i.loop_sound { i.elapsed_time %= i.sound.duration; } else { i.is_playing = false; continue; }
            }
            let _ = i.compute_attenuated_volume(self.listener_position, self.master_volume);
        }
        self.active_sounds.retain(|s| s.is_playing);
    }
    pub fn stop_all(&mut self) { self.active_sounds.clear(); }
    #[inline] pub fn playing_count(&self) -> usize { self.active_sounds.len() }
}

// ============================================================================
// 6. SCENE & APPLICATION RUNTIME
// ============================================================================
#[derive(Debug, Clone)] pub struct CameraComponent { pub fov: f32, pub far_clip: f32, pub clear_color: Option<Color> }
impl Default for CameraComponent { fn default() -> Self { Self { fov: 45.0, far_clip: 100.0, clear_color: Some(Color::new(0.08,0.1,0.14,1.0)) } } }
impl CameraComponent {
    /// Matriks proyeksi untuk aspek layar tertentu (parameter dijepit di mat4_perspective_gl).
    #[inline] pub fn projection_matrix(&self, aspect: f32) -> Mat4 { mat4_perspective_gl(self.fov, aspect, NEAR_CLIP, self.far_clip) }
    /// Matriks view untuk posisi mata + target. Konvensi engine: kamera melihat target,
    /// sumbu -Z kamera mengarah ke target.
    #[inline] pub fn view_matrix(&self, eye: Vec3, target: Vec3) -> Mat4 { Mat4::look_at(eye, target, Vec3::UP) }
}

/// Jarak near clip yang dipakai backend GLES (`begin_pass` memakai 0.1).
pub const NEAR_CLIP: f32 = 0.1;

#[derive(Debug, Clone)] pub struct RenderComponent { pub mesh: Arc<Mesh>, pub material: StandardMaterial, pub cast_shadows: bool, pub skin_matrices: Vec<Mat4> }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum LightType { Directional, Omni, Spot }
#[derive(Debug, Clone)] pub struct LightComponent { pub light_type: LightType, pub color: Color, pub intensity: f32, pub range: f32, pub cast_shadows: bool }
pub struct Scene { pub ambient_light: Color, pub fog_type: FogType, pub fog_color: Color, pub fog_density: f32, pub skybox_intensity: f32 }
impl Default for Scene { fn default() -> Self { Self { ambient_light: Color::new(0.2,0.2,0.25,1.0), fog_type: FogType::None, fog_color: Color::BLACK, fog_density: 0.01, skybox_intensity: 1.0 } } }
impl Scene {
    /// Faktor kabut 0..1 untuk jarak tertentu; rumusnya identik dengan fragment shader
    /// sehingga nilai di CPU (mis. fade audio/particle) konsisten dengan yang digambar.
    pub fn fog_factor(&self, distance: f32) -> f32 {
        if self.fog_type == FogType::None || !distance.is_finite() { return 1.0; }
        let density = if self.fog_density.is_finite() { self.fog_density.max(0.0) } else { 0.0 };
        match self.fog_type {
            FogType::None => 1.0,
            FogType::Linear => (1.0 - distance * density).clamp(0.0, 1.0),
            FogType::Exp => (-distance * density).exp().clamp(0.0, 1.0),
            FogType::Exp2 => {
                let d = distance * density;
                (-d * d * std::f32::consts::LOG2_E).exp().clamp(0.0, 1.0)
            }
        }
    }
}

pub struct Entity { pub id: u64, pub name: String, pub position: Vec3, pub rotation: Quat, pub scale: Vec3, pub enabled: bool, pub camera: Option<CameraComponent>, pub render: Option<RenderComponent>, pub light: Option<LightComponent> }
impl Entity {
    pub fn new(id: u64, n: &str) -> Self { Self { id, name: n.into(), position: Vec3::ZERO, rotation: Quat::IDENTITY, scale: Vec3::ONE, enabled: true, camera: None, render: None, light: None } }
    pub fn get_world_transform(&self) -> Mat4 { Mat4::set_trs(self.position, self.rotation, self.scale) }
    /// Transform lokal dibangun dari TRS lalu dipakai untuk menempatkan titik lokal ke dunia.
    #[inline] pub fn local_to_world(&self, p: Vec3) -> Vec3 { self.get_world_transform().transform_point(p) }
    #[inline] pub fn is_renderable(&self) -> bool { self.enabled && self.render.is_some() }
    /// Arah pandang objek (-Z lokal) di ruang dunia.
    #[inline] pub fn forward(&self) -> Vec3 { self.rotation.transform_vector(Vec3::FORWARD).normalized() }
    /// Putar objek agar -Z lokal mengarah ke `target` (dipakai kamera & lampu sorot).
    pub fn look_at(&mut self, target: Vec3) {
        let dir = target - self.position;
        if dir.length_squared() < 1e-12 { return; }
        self.rotation = Quat::from_two_vectors(Vec3::FORWARD, dir);
    }
    /// Radius bola dunia (mesh radius x skala terbesar), atau None bila bukan objek render.
    pub fn world_bounding_radius(&self) -> Option<f32> {
        self.render.as_ref().map(|r| r.mesh.world_bounding_radius(self.scale))
    }
    /// Pusat geometri di ruang dunia (pusat AABB lokal yang ikut transformasi).
    pub fn world_center(&self) -> Vec3 {
        match self.render.as_ref() {
            Some(rc) if !rc.mesh.local_aabb.is_empty() => self.get_world_transform().transform_point(rc.mesh.local_aabb.center()),
            _ => self.position,
        }
    }
    /// AABB dunia hasil transformasi seluruh sudut (untuk culling/pemilihan presisi).
    pub fn world_aabb(&self) -> Aabb {
        match self.render.as_ref() {
            Some(rc) => rc.mesh.local_aabb.transformed(&self.get_world_transform()),
            None => Aabb::new(self.position, self.position),
        }
    }
    /// Jarak maksimum yang masih terlihat dari `cam_pos` terhadap far clip kamera.
    pub fn is_within_far_clip(&self, cam_pos: Vec3, far_clip: f32) -> bool {
        match self.world_bounding_radius() {
            Some(radius) => {
                let max_dist = far_clip.max(0.0) + radius;
                self.world_center().distance_squared(&cam_pos) <= max_dist * max_dist
            }
            None => true,
        }
    }
}

/// Satu entri antrean gambar: kunci urutan sudah dihitung sekali agar comparator
/// tidak perlu membandingkan string (deterministik & murah).
#[derive(Debug, Clone, Copy)]
struct DrawItem { entity_index: usize, blend: BlendType, shader_rank: u32, dist_sq: f32, entity_id: u64 }

pub struct Application {
    pub graphics_device: GraphicsDevice, pub input: InputSystem, pub sound_manager: SoundManager,
    pub scene: Scene, pub events: EventHandler, pub shaders: HashMap<String, Shader>,
    pub entities: Vec<Entity>, render_queue: Vec<DrawItem>, shader_ranks: HashMap<String, u32>, next_entity_id: u64, pub time: f32,
    /// Jumlah frame yang sudah dirender (dipakai untuk animasi berbasis frame).
    pub frame_count: u64,
    /// Buffer payload event "update" yang dipakai ulang agar tidak alokasi tiap frame.
    update_payload: String,
}

impl Application {
    pub fn new(backend: GraphicsBackend, width: u32, height: u32) -> Self {
        let mut app = Self {
            graphics_device: GraphicsDevice::new(backend, width, height), input: InputSystem::new(), sound_manager: SoundManager::new(), scene: Scene::default(), events: EventHandler::new(), shaders: HashMap::new(), entities: Vec::new(), render_queue: Vec::with_capacity(64), shader_ranks: HashMap::new(), next_entity_id: 1, time: 0.0, frame_count: 0, update_payload: String::with_capacity(32),
        };

        // Vertex Shader dengan dukungan SKINNING (up to 128 bones)
        let vs = r#"#version 300 es
        layout(location = 0) in highp vec3 vertex_position;
        layout(location = 1) in mediump vec3 vertex_normal;
        layout(location = 2) in mediump vec2 vertex_uv;
        layout(location = 3) in highp vec4 vertex_joints;
        layout(location = 4) in highp vec4 vertex_weights;
        
        uniform highp mat4 matrix_mvp;
        uniform highp mat4 matrix_model;
        uniform mediump mat3 matrix_normal;
        uniform highp mat4 u_skinMatrices[128];
        
        out mediump vec3 v_normal;
        out highp vec3 v_worldPos;
        out mediump vec2 v_uv;
        
        void main() {
            // Hitung skin transform (Blend 4 bones)
            highp mat4 skinMat = 
                u_skinMatrices[int(vertex_joints.x)] * vertex_weights.x +
                u_skinMatrices[int(vertex_joints.y)] * vertex_weights.y +
                u_skinMatrices[int(vertex_joints.z)] * vertex_weights.z +
                u_skinMatrices[int(vertex_joints.w)] * vertex_weights.w;
            
            // Jika total weight = 0 (vertex statis), gunakan identity matrix
            highp float totalWeight = vertex_weights.x + vertex_weights.y + vertex_weights.z + vertex_weights.w;
            if (totalWeight < 0.001) {
                skinMat = mat4(1.0);
            }
            
            highp vec4 skinnedPos = skinMat * vec4(vertex_position, 1.0);
            highp vec3 skinnedNormal = mat3(skinMat) * vertex_normal;
            
            v_normal = matrix_normal * skinnedNormal;
            v_uv = vertex_uv;
            highp vec4 wp = matrix_model * skinnedPos;
            v_worldPos = wp.xyz;
            gl_Position = matrix_mvp * skinnedPos;
        }"#;

        // Fragment shader tetap sama (tidak berubah)
        let fs = "#version 300 es\nprecision mediump float;\nin mediump vec3 v_normal;\nin highp vec3 v_worldPos;\nin mediump vec2 v_uv;\nuniform mediump vec4 u_diffuseColor;\nuniform sampler2D u_diffuseMap;\nuniform mediump float u_hasDiffuseMap;\nuniform mediump float u_metalness;\nuniform mediump float u_gloss;\nuniform highp vec3 u_cameraPos;\nuniform mediump vec3 u_ambientColor;\nuniform highp vec3 u_lightPosOrDir;\nuniform mediump vec3 u_lightColor;\nuniform mediump float u_lightIsDir;\nuniform highp float u_lightRange;\nuniform mediump vec3 u_fogColor;\nuniform mediump float u_fogDensity;\nuniform mediump float u_fogType;\nout mediump vec4 fragColor;\nmediump vec3 getFresnel(mediump float cosTheta, mediump float gloss, mediump vec3 specularity) { mediump float x = 1.0 - max(cosTheta, 0.0); mediump float x2 = x * x; mediump float fresnel = x2 * x2 * x; return specularity + (max(vec3(gloss * gloss), specularity) - specularity) * fresnel; }\nmediump vec3 gammaCorrectOutput(mediump vec3 color) { return sqrt(max(color, vec3(0.0))); }\nvoid main() {\n    mediump vec4 albedo = u_diffuseColor;\n    if (u_hasDiffuseMap > 0.5) { albedo *= texture(u_diffuseMap, v_uv); }\n    mediump vec3 N = normalize(v_normal);\n    mediump vec3 V = normalize(u_cameraPos - v_worldPos);\n    highp vec3 toLight = u_lightPosOrDir - v_worldPos;\n    highp float lightDist = length(toLight);\n    mediump vec3 L = u_lightIsDir > 0.5 ? normalize(u_lightPosOrDir) : normalize(toLight);\n    mediump float atten = u_lightIsDir > 0.5 ? 1.0 : float(1.0 / (1.0 + (lightDist * lightDist) / max(u_lightRange * u_lightRange, 0.001)));\n    mediump vec3 H = normalize(L + V);\n    mediump float ndotl = max(dot(N, L), 0.0);\n    highp float ndoth = max(dot(N, H), 0.0);\n    mediump float vdoth = max(dot(V, H), 0.0);\n    mediump vec3 f0 = mix(vec3(0.04), albedo.rgb, u_metalness);\n    mediump vec3 fresnel = getFresnel(vdoth, u_gloss, f0);\n    highp float shininess = mix(8.0, 128.0, u_gloss);\n    highp float specPow = pow(ndoth, shininess);\n    mediump vec3 radiance = u_lightColor * atten;\n    mediump vec3 specular = fresnel * specPow * radiance;\n    mediump vec3 baseDiffuse = albedo.rgb * radiance * (1.0 - u_metalness * 0.85) * ndotl;\n    mediump vec3 ambientTerm = u_ambientColor * (albedo.rgb * (1.0 - u_metalness * 0.7) + f0 * 0.65);\n    mediump vec3 lit = ambientTerm + baseDiffuse + specular;\n    if (u_fogType > 0.5) {\n        highp float dist = length(u_cameraPos - v_worldPos);\n        mediump float fogFactor = 1.0;\n        if (u_fogType < 1.5) { fogFactor = clamp(1.0 - dist * u_fogDensity, 0.0, 1.0); }\n        else if (u_fogType < 2.5) { fogFactor = clamp(exp(-dist * u_fogDensity), 0.0, 1.0); }\n        else { mediump float d = dist * u_fogDensity; fogFactor = clamp(exp2(-d * d * 1.442695), 0.0, 1.0); }\n        lit = mix(u_fogColor, lit, fogFactor);\n    }\n    fragColor = vec4(min(gammaCorrectOutput(lit), vec3(1.0)), albedo.a);\n}";

        app.shaders.insert("StandardPBRMobile".to_string(), Shader::new("StandardPBRMobile", vs, fs));

        let fallback_vs = r#"#version 300 es
        layout(location = 0) in highp vec3 vertex_position;
        uniform highp mat4 matrix_mvp;
        void main() { gl_Position = matrix_mvp * vec4(vertex_position, 1.0); }"#;
        let fallback_fs = r#"#version 300 es
        precision mediump float;
        out mediump vec4 fragColor;
        void main() { fragColor = vec4(1.0, 0.0, 1.0, 1.0); }"#;
        app.shaders.insert("FallbackUnlit".to_string(), Shader::new("FallbackUnlit", fallback_vs, fallback_fs));

        app
    }

    pub fn create_entity(&mut self, name: &str) -> Entity { let id = self.next_entity_id; self.next_entity_id += 1; Entity::new(id, name) }
    /// Tambahkan entitas dan kembalikan id-nya (id berguna untuk relasi/undo).
    pub fn add_entity(&mut self, entity: Entity) -> u64 { let id = entity.id; self.entities.push(entity); id }
    #[inline] pub fn entity_count(&self) -> usize { self.entities.len() }
    pub fn find_entity(&self, name: &str) -> Option<&Entity> { self.entities.iter().find(|e| e.name == name) }
    pub fn find_entity_mut(&mut self, name: &str) -> Option<&mut Entity> { self.entities.iter_mut().find(|e| e.name == name) }
    pub fn entity_by_id(&self, id: u64) -> Option<&Entity> { self.entities.iter().find(|e| e.id == id) }
    pub fn entity_by_id_mut(&mut self, id: u64) -> Option<&mut Entity> { self.entities.iter_mut().find(|e| e.id == id) }
    /// Hapus entitas berdasarkan id. `true` bila ada yang terhapus.
    pub fn remove_entity(&mut self, id: u64) -> bool {
        let before = self.entities.len();
        self.entities.retain(|e| e.id != id);
        self.entities.len() != before
    }
    pub fn clear_entities(&mut self) { self.entities.clear(); }

    /// Kamera aktif pertama (entitas enabled dengan CameraComponent).
    pub fn active_camera(&self) -> Option<(&Entity, &CameraComponent)> {
        self.entities.iter().filter(|e| e.enabled).find_map(|e| e.camera.as_ref().map(|c| (e, c)))
    }
    /// Posisi kamera aktif; `None` bila scene belum punya kamera.
    pub fn active_camera_position(&self) -> Option<Vec3> { self.active_camera().map(|(e, _)| e.position) }
    /// Samakan ukuran viewport core dengan surface backend (memengaruhi frustum culling).
    pub fn set_viewport_size(&mut self, width: u32, height: u32) { self.graphics_device.set_viewport(width, height); }

    pub fn update(&mut self, dt: f32) {
        // dt negatif/NaN (mis. setelah context loss) tidak boleh merusak animasi.
        let dt = if dt.is_finite() && dt > 0.0 { dt.min(0.25) } else { 0.0 };
        self.input.begin_frame();
        self.time += dt;
        self.frame_count = self.frame_count.wrapping_add(1);
        self.update_payload.clear();
        let _ = write!(self.update_payload, "dt={:.4}", dt);
        self.events.fire("update", &self.update_payload);
        // Pendengar audio mengikuti kamera aktif; sebelumnya nilai ini selalu
        // dipaksa ke origin sehingga semua suara 3D terdengar dari titik nol.
        if let Some(cam_pos) = self.active_camera_position() { self.sound_manager.listener_position = cam_pos; }
        self.sound_manager.update(dt);
    }

    /// Urutan gambar: opaque lebih dulu (dikelompokkan per shader lalu jarak), baru
    /// transparan dari jauh ke dekat. Kunci urutan memakai `entity_id` sebagai
    /// tiebreak agar hasilnya deterministik antar frame dan antar platform.
    pub fn render_with<B: RenderBackend>(&mut self, backend: &mut B) {
        self.events.fire("prerender", "");

        // --- Kamera utama: entitas pertama yang punya CameraComponent dan aktif ---
        let active_cam = self.entities.iter().filter(|e| e.enabled).find_map(|e| e.camera.as_ref().map(|c| (e.position, c)));
        let (cam_pos, fov, far_clip, clear_color) = match active_cam {
            Some((pos, cam)) => (pos, cam.fov, cam.far_clip.max(0.01), cam.clear_color),
            None => (Vec3::new(0.0, 0.0, 5.0), 45.0, 100.0, Some(Color::BLACK)),
        };

        // --- Cahaya utama: directional memakai arah hasil rotasi entitas, lainnya memakai posisi ---
        let primary_light = self.entities.iter()
            .filter(|e| e.enabled)
            .find_map(|e| e.light.as_ref().map(|l| (e.position, e.rotation, l)))
            .map(|(pos, rot, l)| {
                let is_dir = l.light_type == LightType::Directional;
                SceneLightUniform {
                    direction_or_pos: if is_dir { rot.transform_vector(Vec3::new(0.4, 0.8, 0.5)).normalized() } else { pos },
                    is_directional: is_dir,
                    color: l.color,
                    intensity: if l.intensity.is_finite() { l.intensity.max(0.0) } else { 1.0 },
                    range: if l.range.is_finite() { l.range.max(0.01) } else { 20.0 },
                }
            })
            .unwrap_or_default();

        self.graphics_device.begin_render_pass(clear_color);
        backend.begin_pass(clear_color, cam_pos, fov, far_clip, self.scene.ambient_light, primary_light);

        // --- Frustum untuk culling. Backend membangun view `look_at(cam, ZERO, UP)`
        // (gles3_mali_backend.rs:228) dan proyeksi dengan aspek surface; core memakai
        // konvensi sama. Aspek diberi kelonggaran supaya beda ukuran surface vs
        // `graphics_device` tidak memotong objek di tepi layar.
        let frustum = if self.graphics_device.frustum_culling {
            let view = Mat4::look_at(cam_pos, Vec3::ZERO, Vec3::UP);
            let proj = mat4_perspective_gl(fov, self.cull_aspect(), NEAR_CLIP, far_clip);
            Frustum::from_view_projection(&mat4_mul(&proj, &view))
        } else {
            Frustum::INFINITE
        };

        // --- Kumpulkan objek yang lolos uji jarak + frustum ---
        self.render_queue.clear();
        self.shader_ranks.clear();
        for (idx, entity) in self.entities.iter().enumerate() {
            if !entity.enabled { continue; }
            let Some(render_comp) = entity.render.as_ref() else { continue };
            if render_comp.mesh.index_buffer.is_empty() { continue; }
            if render_comp.material.cull == CullMode::FrontAndBack { self.graphics_device.culled_entities += 1; continue; }

            let world_radius = render_comp.mesh.world_bounding_radius(entity.scale);
            let max_dist = far_clip + world_radius;
            let center = entity.world_center();
            let dist_sq = center.distance_squared(&cam_pos);
            // Uji jarak murah dulu (menolak objek di luar far clip), lalu frustum.
            if !dist_sq.is_finite() || dist_sq > max_dist * max_dist || !frustum.contains_sphere(center, world_radius) {
                self.graphics_device.culled_entities += 1;
                continue;
            }

            let shader_name = render_comp.material.shader_name.as_str();
            // `.copied()` mengakhiri pinjaman sebelum insert, jadi tidak ada String
            // baru yang dialokasikan untuk shader yang sudah dikenal.
            let shader_rank = match self.shader_ranks.get(shader_name).copied() {
                Some(rank) => rank,
                None => {
                    let rank = self.shader_ranks.len() as u32;
                    self.shader_ranks.insert(shader_name.to_string(), rank);
                    rank
                }
            };
            let blend = if render_comp.material.is_transparent() { render_comp.material.blend_type.max(BlendType::Normal) } else { BlendType::None };
            self.render_queue.push(DrawItem { entity_index: idx, blend, shader_rank, dist_sq, entity_id: entity.id });
        }

        // Urutan gambar: opaque dulu (dekat -> jauh, memaksimalkan early-Z), lalu material
        // transparan dari jauh -> dekat. Shader yang sama dikelompokkan agar state change minim.
        self.render_queue.sort_by(|a, b| {
            a.blend.cmp(&b.blend)
                .then_with(|| a.shader_rank.cmp(&b.shader_rank))
                .then_with(|| {
                    if a.blend != BlendType::None { b.dist_sq.partial_cmp(&a.dist_sq).unwrap_or(std::cmp::Ordering::Equal) }
                    else { a.dist_sq.partial_cmp(&b.dist_sq).unwrap_or(std::cmp::Ordering::Equal) }
                })
                .then_with(|| a.entity_id.cmp(&b.entity_id))
        });

        let queue = std::mem::take(&mut self.render_queue);
        for item in &queue {
            let Some(entity) = self.entities.get(item.entity_index) else { continue };
            let Some(render_comp) = entity.render.as_ref() else { continue };
            let world_mat = entity.get_world_transform();
            if !world_mat.is_finite() { continue; }

            // Shader yang belum siap (gagal compile) tidak boleh dipakai; `FallbackUnlit`
            // hanya dipakai bila shader yang diminta benar-benar tidak terdaftar.
            let shader = match self.shaders.get(&render_comp.material.shader_name) {
                Some(s) if s.ready => Some(s),
                Some(_) => None,
                None => self.shaders.get("FallbackUnlit").filter(|s| s.ready),
            };
            let Some(shader) = shader else { self.graphics_device.skipped_draws += 1; continue };

            // Material dengan nilai NaN/out-of-range dijepit sebelum masuk uniform.
            let sanitized;
            let material = if render_comp.material.needs_sanitize() {
                sanitized = render_comp.material.sanitized();
                &sanitized
            } else {
                &render_comp.material
            };

            self.graphics_device.visible_entities += 1;
            self.graphics_device.record_draw_call(&render_comp.mesh, material, shader, &self.scene, &world_mat);
            backend.execute_draw(&render_comp.mesh, material, shader, &self.scene, &world_mat, &render_comp.skin_matrices);
        }
        self.render_queue = queue;
        self.render_queue.clear();
        self.shader_ranks.clear();

        backend.end_pass();
        self.events.fire("postrender", "");
    }

    /// Aspek untuk frustum culling. Diberi kelonggaran 1.3x karena backend memakai
    /// aspek surface EGL yang bisa berbeda dari `graphics_device` (mis. 20:9 vs 16:9);
    /// tanpa kelonggaran, objek di tepi kiri/kanan layar bisa ikut ter-cull.
    #[inline]
    fn cull_aspect(&self) -> f32 {
        let aspect = self.graphics_device.aspect();
        if aspect.is_finite() && aspect > 0.0 { aspect * 1.3 } else { 1.3 }
    }
}

// ============================================================================
// 7. SIMULATION ENTRY POINT (Bin - untuk testing di PC, bukan Android)
// ============================================================================
struct NullBackend;
impl RenderBackend for NullBackend {
    fn begin_pass(&mut self, _: Option<Color>, _: Vec3, _: f32, _: f32, _: Color, _: SceneLightUniform) {}
    fn execute_draw(&mut self, _: &Mesh, _: &StandardMaterial, _: &Shader, _: &Scene, _: &Mat4, _: &[Mat4]) {}
    fn end_pass(&mut self) {}
}
#[allow(dead_code)]
fn main() {
    let mut app = Application::new(GraphicsBackend::Vulkan, 1920, 1080);
    app.scene.fog_type = FogType::Exp2;
    let token = app.events.on("postrender", |s| { Logger::info(&format!("Render Pass -> {}", s)); });
    let mut camera = app.create_entity("MainCamera"); camera.position = Vec3::new(0.0, 2.0, 5.0); camera.camera = Some(CameraComponent::default()); app.add_entity(camera);
    let mut light = app.create_entity("OmniLight"); light.position = Vec3::new(2.0, 4.0, 3.0); light.light = Some(LightComponent { light_type: LightType::Omni, color: Color::new(1.0, 0.9, 0.7, 1.0), intensity: 1.5, range: 15.0, cast_shadows: true }); app.add_entity(light);
    let tex = Arc::new(Texture::new("Albedo", 1024, 1024, PixelFormat::Astc4x4Rgba));
    let sphere = Arc::new(Mesh::create_sphere(1.0, 16, 16));
    let mut sphere_ent = app.create_entity("Sphere"); sphere_ent.rotation = Quat::from_euler_angles(0.0, 90.0, 0.0); sphere_ent.render = Some(RenderComponent { mesh: sphere, material: StandardMaterial { name: "Red".into(), diffuse: Color::RED, metalness: 0.9, gloss: 0.95, clear_coat: 1.0, diffuse_map: Some(tex), ..Default::default() }, cast_shadows: true, skin_matrices: Vec::new() }); app.add_entity(sphere_ent);
    let mut box_ent = app.create_entity("FarBox"); box_ent.position = Vec3::new(0.0, 0.0, 500.0); box_ent.render = Some(RenderComponent { mesh: Arc::new(Mesh::create_box(Vec3::ONE)), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() }); app.add_entity(box_ent);
    app.sound_manager.play_sound_3d(SoundAsset { name: "Hum".into(), duration: 12.0 }, Vec3::ZERO, true);
    app.input.set_key(KeyCode::W, true);
    let dt = 1.0 / 60.0;
    for f in 1..=2 { println!("\n=== FRAME {} ===", f); app.update(dt); app.render_with(&mut NullBackend); }
    app.events.off("postrender", token);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f32, b: f32, eps: f32) -> bool { (a - b).abs() <= eps }
    fn approx_vec(a: Vec3, b: Vec3, eps: f32) -> bool { approx(a.x, b.x, eps) && approx(a.y, b.y, eps) && approx(a.z, b.z, eps) }

    /// Backend yang mencatat urutan nama mesh agar urutan gambar bisa diuji.
    struct RecordingBackend { draws: Vec<String> }
    impl RenderBackend for RecordingBackend {
        fn begin_pass(&mut self, _: Option<Color>, _: Vec3, _: f32, _: f32, _: Color, _: SceneLightUniform) {}
        fn execute_draw(&mut self, mesh: &Mesh, _: &StandardMaterial, _: &Shader, _: &Scene, _: &Mat4, _: &[Mat4]) { self.draws.push(mesh.name.clone()); }
        fn end_pass(&mut self) {}
    }

    /// Kamera di +Z menghadap origin, sama seperti konfigurasi backend Android.
    fn app_with_camera(fov: f32, far_clip: f32) -> Application {
        let mut app = Application::new(GraphicsBackend::GLES3, 640, 360);
        let mut cam = app.create_entity("cam");
        cam.position = Vec3::new(0.0, 0.0, 5.0);
        cam.camera = Some(CameraComponent { fov, far_clip, clear_color: None });
        app.add_entity(cam);
        app
    }

    fn tri_mesh(name: &str) -> Arc<Mesh> {
        Arc::new(Mesh::new(name, vec![Vertex::new([0.0; 3], [0.0, 1.0, 0.0], [0.0, 0.0]); 3], vec![0, 1, 2]))
    }

    #[test]
    fn quat_y90_transforms_right_to_negative_z() {
        let q = Quat::from_euler_angles(0.0, 90.0, 0.0);
        let v = q.transform_vector(Vec3::RIGHT);
        assert!(v.x.abs() < 1e-6, "x harus mendekati nol, dapat {}", v.x);
        assert!(v.y.abs() < 1e-6, "y harus mendekati nol, dapat {}", v.y);
        assert!((v.z + 1.0).abs() < 1e-6, "z harus -1 untuk rotasi Y 90°, dapat {}", v.z);
    }

    #[test]
    fn empty_mesh_has_zero_finite_bounding_radius() {
        let mesh = Mesh::new("Empty", Vec::new(), Vec::new());
        assert_eq!(mesh.bounding_radius, 0.0);
        assert!(mesh.bounding_radius.is_finite());
        assert!(mesh.index_buffer.is_empty());
        assert!(mesh.is_empty());
        assert!(mesh.aabb().is_empty());
    }

    #[test]
    fn identity_inverse_remains_identity() {
        let inverse = Mat4::IDENTITY.inverse();
        assert_eq!(inverse.data, Mat4::IDENTITY.data);
        assert!(inverse.data.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn sound_at_or_beyond_max_distance_is_silent() {
        let sound = SoundInstance3D {
            sound: SoundAsset { name: "t.wav".into(), duration: 1.0 },
            position: Vec3::new(10.0, 0.0, 0.0),
            volume: 1.0,
            pitch: 1.0,
            loop_sound: false,
            min_distance: 1.0,
            max_distance: 10.0,
            roll_off_factor: 1.0,
            distance_model: DistanceModel::Linear,
            elapsed_time: 0.0,
            is_playing: true,
        };
        assert_eq!(sound.compute_attenuated_volume(Vec3::ZERO, 1.0), 0.0);
    }

    #[test]
    fn quat_mul_composes_right_to_left() {
        let qy = Quat::from_euler_angles(0.0, 90.0, 0.0);
        let qx = Quat::from_euler_angles(90.0, 0.0, 0.0);
        let composed = qx.mul(&qy); // qy lebih dulu, lalu qx
        let v = composed.transform_vector(Vec3::RIGHT);
        let expected = qx.transform_vector(qy.transform_vector(Vec3::RIGHT));
        assert!(approx_vec(v, expected, 1e-6), "hasil {:?} != {:?}", v, expected);
    }

    #[test]
    fn quat_inverse_undoes_rotation() {
        let q = Quat::from_euler_angles(12.0, -33.0, 71.0);
        let v = Vec3::new(0.3, -0.7, 1.1);
        let round_trip = q.inverse().transform_vector(q.transform_vector(v));
        assert!(approx_vec(round_trip, v, 1e-5), "round-trip harus kembali ke {:?}, dapat {:?}", v, round_trip);
    }

    #[test]
    fn quat_from_axis_angle_matches_euler() {
        let by_axis = Quat::from_axis_angle(Vec3::UP, 90.0);
        let by_euler = Quat::from_euler_angles(0.0, 90.0, 0.0);
        let a = by_axis.transform_vector(Vec3::RIGHT);
        let b = by_euler.transform_vector(Vec3::RIGHT);
        assert!(approx_vec(a, b, 1e-6), "axis-angle {:?} != euler {:?}", a, b);
        // Sumbu nol tidak boleh menghasilkan NaN.
        let zero_axis = Quat::from_axis_angle(Vec3::ZERO, 45.0);
        assert_eq!(zero_axis, Quat::IDENTITY);
    }

    #[test]
    fn quat_slerp_hits_endpoints_and_stays_normalized() {
        let a = Quat::from_euler_angles(0.0, 0.0, 0.0);
        let b = Quat::from_euler_angles(0.0, 120.0, 0.0);
        let start = Quat::slerp(&a, &b, 0.0);
        let end = Quat::slerp(&a, &b, 1.0);
        assert!(approx_vec(start.transform_vector(Vec3::RIGHT), a.transform_vector(Vec3::RIGHT), 1e-5));
        assert!(approx_vec(end.transform_vector(Vec3::RIGHT), b.transform_vector(Vec3::RIGHT), 1e-5));

        let mid = Quat::slerp(&a, &b, 0.5);
        assert!(approx(mid.length(), 1.0, 1e-5), "slerp harus ternormalisasi, |q| = {}", mid.length());
        // 60° seharusnya berada di tengah busur, bukan menyusut seperti bug bobot lama.
        let expected = Quat::from_euler_angles(0.0, 60.0, 0.0);
        assert!(approx_vec(mid.transform_vector(Vec3::RIGHT), expected.transform_vector(Vec3::RIGHT), 1e-4));
    }

    #[test]
    fn mat4_transform_point_applies_rotation_and_translation() {
        let m = Mat4::set_trs(Vec3::new(1.0, 2.0, 3.0), Quat::from_euler_angles(0.0, 90.0, 0.0), Vec3::ONE);
        let p = m.transform_point(Vec3::RIGHT);
        assert!(approx_vec(p, Vec3::new(1.0, 2.0, 2.0), 1e-5), "dapat {:?}", p);
        // Arah tidak boleh terpengaruh translasi.
        let d = m.transform_direction(Vec3::RIGHT);
        assert!(approx_vec(d, Vec3::new(0.0, 0.0, -1.0), 1e-5), "dapat {:?}", d);
    }

    #[test]
    fn mat4_inverse_roundtrips_with_non_uniform_scale() {
        let m = Mat4::set_trs(Vec3::new(-4.0, 0.5, 8.0), Quat::from_euler_angles(15.0, 40.0, -70.0), Vec3::new(2.0, 0.5, 3.0));
        let inv = m.inverse();
        let id = mat4_mul(&m, &inv);
        for (i, v) in id.data.iter().enumerate() {
            let expect = if i % 5 == 0 { 1.0 } else { 0.0 };
            assert!(approx(*v, expect, 1e-4), "elemen {} = {} (harus {})", i, v, expect);
        }
        // Matriks singular harus mengembalikan None, bukan angka tak hingga.
        let singular = Mat4::from_scale(Vec3::new(1.0, 0.0, 1.0));
        assert!(singular.try_inverse().is_none());
    }

    #[test]
    fn look_at_maps_eye_to_origin_and_target_to_minus_z() {
        let eye = Vec3::new(0.0, 0.0, 5.0);
        let target = Vec3::ZERO;
        let view = Mat4::look_at(eye, target, Vec3::UP);
        let eye_cam = view.transform_point(eye);
        assert!(approx_vec(eye_cam, Vec3::ZERO, 1e-5), "mata harus di origin kamera, dapat {:?}", eye_cam);
        let target_cam = view.transform_point(target);
        assert!(approx(target_cam.x, 0.0, 1e-5) && approx(target_cam.y, 0.0, 1e-5));
        assert!(target_cam.z < 0.0, "target harus di -Z kamera, dapat {}", target_cam.z);

        // eye == target tidak boleh menghasilkan NaN.
        let degenerate = Mat4::look_at(eye, eye, Vec3::UP);
        assert!(degenerate.is_finite());
    }

    #[test]
    fn perspective_maps_near_and_far_to_clip_bounds() {
        let (near, far) = (0.1, 100.0);
        let p = mat4_perspective_gl(45.0, 16.0 / 9.0, near, far);
        let z_at = |z: f32| { let c = p.mul_vec4([0.0, 0.0, -z, 1.0]); c[2] / c[3] };
        assert!(approx(z_at(near), -1.0, 1e-4), "near harus -1, dapat {}", z_at(near));
        assert!(approx(z_at(far), 1.0, 1e-4), "far harus +1, dapat {}", z_at(far));
        // Parameter rusak tidak boleh menghasilkan NaN.
        let bad = mat4_perspective_gl(f32::NAN, 0.0, -1.0, 0.0);
        assert!(bad.is_finite());
    }

    #[test]
    fn box_has_24_vertices_36_indices_and_outward_winding() {
        let mesh = Mesh::create_box(Vec3::ONE);
        assert_eq!(mesh.vertex_count(), 24);
        assert_eq!(mesh.triangle_count(), 12);
        assert!(mesh.validate().is_empty(), "primitive box harus valid: {:?}", mesh.validate());

        let v = &mesh.vertex_buffer.vertices;
        let idx = mesh.index_buffer.data.to_u32_vec();
        for t in idx.chunks(3) {
            let (a, b, c) = (v[t[0] as usize], v[t[1] as usize], v[t[2] as usize]);
            let pa = Vec3::new(a.position[0], a.position[1], a.position[2]);
            let pb = Vec3::new(b.position[0], b.position[1], b.position[2]);
            let pc = Vec3::new(c.position[0], c.position[1], c.position[2]);
            let geo_normal = pb.sub(&pa).cross(&pc.sub(&pa));
            let stored = Vec3::new(a.normal[0], a.normal[1], a.normal[2]);
            assert!(geo_normal.dot(&stored) > 0.0, "winding berlawanan dengan normal: {:?} vs {:?}", geo_normal, stored);
        }
    }

    #[test]
    fn sphere_has_outward_winding_and_no_degenerate_triangles() {
        let (lb, nb) = (12u32, 16u32);
        let mesh = Mesh::create_sphere(1.0, lb, nb);
        assert!(mesh.validate().is_empty(), "primitive sphere harus valid: {:?}", mesh.validate());

        let v = &mesh.vertex_buffer.vertices;
        let idx = mesh.index_buffer.data.to_u32_vec();
        for t in idx.chunks(3) {
            let (a, b, c) = (v[t[0] as usize], v[t[1] as usize], v[t[2] as usize]);
            let pa = Vec3::new(a.position[0], a.position[1], a.position[2]);
            let pb = Vec3::new(b.position[0], b.position[1], b.position[2]);
            let pc = Vec3::new(c.position[0], c.position[1], c.position[2]);
            let geo_normal = pb.sub(&pa).cross(&pc.sub(&pa));
            assert!(geo_normal.length() > 1e-9, "ada triangle degenerat (area nol)");
            let stored = Vec3::new(a.normal[0], a.normal[1], a.normal[2]);
            assert!(geo_normal.dot(&stored) > 0.0, "winding berlawanan dengan normal");
        }
        // Kutub tidak lagi memunculkan segitiga degenerat: 2 * nb segitiga dibuang.
        assert_eq!(mesh.triangle_count(), (lb * nb * 2 - 2 * nb) as usize);
    }

    #[test]
    fn mesh_widens_index_to_u32_only_when_needed() {
        let small = Mesh::new("small", vec![Vertex::new([0.0; 3], [0.0, 1.0, 0.0], [0.0, 0.0])], vec![0, 0, 0]);
        assert!(small.index_buffer.data.is_u16());
        let big_vertices = vec![Vertex::new([0.0; 3], [0.0, 1.0, 0.0], [0.0, 0.0]); 70_000];
        let big = Mesh::new("big", big_vertices, vec![0, 1, 69_999]);
        assert!(!big.index_buffer.data.is_u16(), "indeks > 65535 wajib U32");
    }

    #[test]
    fn mesh_validate_reports_out_of_range_index_and_bad_vertex() {
        let mesh = Mesh::new("bad", vec![Vertex::new([0.0; 3], [0.0, 1.0, 0.0], [0.0, 0.0])], vec![0, 1, 2]);
        let issues = mesh.validate();
        assert!(issues.iter().any(|s| s.contains("di luar jumlah vertex")), "issue: {:?}", issues);

        let nan_mesh = Mesh::new("nan", vec![Vertex::new([f32::NAN, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0])], vec![0, 0, 0]);
        assert!(nan_mesh.validate().iter().any(|s| s.contains("non-finite")));
        assert_eq!(nan_mesh.bounding_radius, 0.0, "vertex NaN tidak boleh merusak radius");
    }

    #[test]
    fn aabb_union_and_contains_work() {
        let a = Aabb::from_points(vec![Vec3::new(-1.0, 0.0, 0.0), Vec3::new(1.0, 2.0, 3.0)]);
        assert!(a.contains_point(Vec3::ZERO));
        assert!(!a.contains_point(Vec3::new(0.0, 3.0, 0.0)));
        let b = a.union(&Aabb::from_points(vec![Vec3::new(10.0, 10.0, 10.0)]));
        assert_eq!(b.max, Vec3::new(10.0, 10.0, 10.0));
        assert!(Aabb::EMPTY.union(&a) == a);
        assert!(!Aabb::EMPTY.contains_point(Vec3::ZERO));
        assert!(a.intersects_sphere(Vec3::new(2.0, 2.0, 3.0), 1.5));
    }

    #[test]
    fn render_culls_entities_beyond_far_clip() {
        let mut app = app_with_camera(45.0, 10.0);

        let mut near = app.create_entity("near");
        near.position = Vec3::new(0.0, 0.0, 2.0);
        near.render = Some(RenderComponent { mesh: Arc::new(Mesh::create_box(Vec3::ONE)), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(near);

        let mut far = app.create_entity("far");
        far.position = Vec3::new(0.0, 0.0, 500.0);
        far.render = Some(RenderComponent { mesh: Arc::new(Mesh::create_box(Vec3::ONE)), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(far);

        let mut backend = RecordingBackend { draws: Vec::new() };
        app.render_with(&mut backend);
        assert_eq!(backend.draws, vec!["BoxPrimitive".to_string()], "hanya objek dekat yang digambar");
        assert_eq!(app.graphics_device.culled_entities, 1);
        assert_eq!(app.graphics_device.stats().triangles_rendered, 12);
    }

    #[test]
    fn render_draws_opaque_before_transparent() {
        let mut app = app_with_camera(45.0, 100.0);

        // Transparan lebih dekat, opaque lebih jauh: opaque tetap harus digambar lebih dulu.
        let mut glass = app.create_entity("glass");
        glass.position = Vec3::new(0.0, 0.0, 1.0);
        glass.render = Some(RenderComponent { mesh: tri_mesh("glass"), material: StandardMaterial { blend_type: BlendType::Normal, ..Default::default() }, cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(glass);

        let mut wall = app.create_entity("wall");
        wall.position = Vec3::new(0.0, 0.0, -3.0);
        wall.render = Some(RenderComponent { mesh: tri_mesh("wall"), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(wall);

        let mut backend = RecordingBackend { draws: Vec::new() };
        app.render_with(&mut backend);
        assert_eq!(backend.draws, vec!["wall".to_string(), "glass".to_string()]);
    }

    #[test]
    fn update_sanitizes_delta_time() {
        let mut app = Application::new(GraphicsBackend::GLES3, 320, 240);
        app.update(f32::NAN);
        assert_eq!(app.time, 0.0, "dt NaN tidak boleh menggeser waktu");
        app.update(-1.0);
        assert_eq!(app.time, 0.0, "dt negatif tidak boleh menggeser waktu");
        app.update(10.0);
        assert!(approx(app.time, 0.25, 1e-6), "dt besar dijepit ke 0.25, dapat {}", app.time);
    }

    #[test]
    fn event_handler_on_off_and_payload() {
        let mut events = EventHandler::new();
        let hits = std::rc::Rc::new(std::cell::RefCell::new(Vec::<String>::new()));
        let hits_cb = std::rc::Rc::clone(&hits);
        let id = events.on("tick", move |p| hits_cb.borrow_mut().push(p.to_string()));
        assert!(events.has_listener("tick"));
        events.fire("tick", "a");
        assert_eq!(events.listener_count("tick"), 1);
        assert!(events.off("tick", id));
        assert!(!events.off("tick", id), "off kedua harus false");
        events.fire("tick", "b");
        assert_eq!(*hits.borrow(), vec!["a".to_string()]);
        assert!(!events.has_listener("tick"));
    }

    #[test]
    fn input_movement_axis_is_normalized_for_diagonals() {
        let mut input = InputSystem::new();
        input.set_key(KeyCode::W, true);
        input.set_key(KeyCode::D, true);
        let axis = input.movement_axis();
        assert!(approx(axis.length(), 1.0, 1e-5), "diagonal tidak boleh lebih cepat: |axis| = {}", axis.length());
        input.release_all();
        assert_eq!(input.movement_axis(), Vec2::ZERO);
    }

    #[test]
    fn entity_helpers_report_bounds_and_visibility() {
        let mut e = Entity::new(7, "obj");
        e.render = Some(RenderComponent { mesh: Arc::new(Mesh::create_box(Vec3::ONE)), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        e.scale = Vec3::new(2.0, 2.0, 2.0);
        let r = e.world_bounding_radius().expect("punya render");
        assert!(approx(r, 2.0 * 3.0f32.sqrt(), 1e-4), "radius dunia = {}, harus {}", r, 2.0 * 3.0f32.sqrt());
        e.position = Vec3::new(0.0, 0.0, 100.0);
        assert!(!e.is_within_far_clip(Vec3::ZERO, 10.0));
        assert!(e.local_to_world(Vec3::ZERO).z > 99.0);
    }

    // ------------------------------------------------------------------
    // Culling & render pipeline
    // ------------------------------------------------------------------
    #[test]
    fn frustum_rejects_objects_behind_the_camera() {
        let eye = Vec3::new(0.0, 0.0, 5.0);
        let view = Mat4::look_at(eye, Vec3::ZERO, Vec3::UP);
        let proj = mat4_perspective_gl(45.0, 16.0 / 9.0, NEAR_CLIP, 100.0);
        let frustum = Frustum::from_view_projection(&mat4_proj_view(&proj, &view));

        assert!(frustum.contains_sphere(Vec3::ZERO, 1.0), "objek di depan kamera harus lolos");
        assert!(!frustum.contains_sphere(Vec3::new(0.0, 0.0, 20.0), 0.5), "objek di belakang kamera harus ter-cull");
        assert!(frustum.contains_sphere(Vec3::new(0.0, 0.0, 20.0), 30.0), "bola besar yang menembus frustum harus lolos");
    }

    #[test]
    fn frustum_rejects_objects_far_outside_the_field_of_view() {
        let eye = Vec3::new(0.0, 0.0, 5.0);
        let view = Mat4::look_at(eye, Vec3::ZERO, Vec3::UP);
        let proj = mat4_perspective_gl(45.0, 16.0 / 9.0, NEAR_CLIP, 100.0);
        let frustum = Frustum::from_view_projection(&mat4_proj_view(&proj, &view));

        assert!(!frustum.contains_sphere(Vec3::new(500.0, 0.0, 0.0), 1.0), "objek jauh di samping harus ter-cull");
        let box_far_right = Aabb::from_center_extents(Vec3::new(500.0, 0.0, 0.0), Vec3::splat(1.0));
        assert!(!frustum.contains_aabb(&box_far_right));
        let box_center = Aabb::from_center_extents(Vec3::ZERO, Vec3::splat(1.0));
        assert!(frustum.contains_aabb(&box_center));
    }

    #[test]
    fn infinite_frustum_accepts_everything() {
        assert!(Frustum::INFINITE.contains_sphere(Vec3::new(1e30, 0.0, 0.0), 1.0));
        assert!(Frustum::INFINITE.contains_aabb(&Aabb::new(Vec3::ZERO, Vec3::ONE)));
    }

    #[test]
    fn render_skips_entities_outside_the_view() {
        let mut app = app_with_camera(45.0, 100.0);
        let mut visible = app.create_entity("visible");
        visible.position = Vec3::ZERO;
        visible.render = Some(RenderComponent { mesh: tri_mesh("visible"), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(visible);

        let mut behind = app.create_entity("behind");
        behind.position = Vec3::new(0.0, 0.0, 30.0);
        behind.render = Some(RenderComponent { mesh: tri_mesh("behind"), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(behind);

        let mut side = app.create_entity("side");
        side.position = Vec3::new(400.0, 0.0, 0.0);
        side.render = Some(RenderComponent { mesh: tri_mesh("side"), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(side);

        let mut backend = RecordingBackend { draws: Vec::new() };
        app.render_with(&mut backend);
        assert_eq!(backend.draws, vec!["visible".to_string()]);
        assert_eq!(app.graphics_device.culled_entities, 2);
        assert_eq!(app.graphics_device.stats().visible_entities, 1);
    }

    #[test]
    fn frustum_culling_can_be_disabled() {
        let mut app = app_with_camera(45.0, 100.0);
        app.graphics_device.frustum_culling = false;
        let mut behind = app.create_entity("behind");
        behind.position = Vec3::new(0.0, 0.0, 30.0);
        behind.render = Some(RenderComponent { mesh: tri_mesh("behind"), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(behind);

        let mut backend = RecordingBackend { draws: Vec::new() };
        app.render_with(&mut backend);
        assert_eq!(backend.draws, vec!["behind".to_string()], "culling dimatikan: semua objek dalam far clip digambar");
    }

    #[test]
    fn render_order_is_deterministic_for_equal_keys() {
        let mut app = app_with_camera(45.0, 100.0);
        for name in ["alpha", "beta", "gamma"] {
            let mut e = app.create_entity(name);
            e.position = Vec3::ZERO;
            e.render = Some(RenderComponent { mesh: tri_mesh(name), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
            app.add_entity(e);
        }
        let mut backend = RecordingBackend { draws: Vec::new() };
        app.render_with(&mut backend);
        assert_eq!(backend.draws, vec!["alpha".to_string(), "beta".to_string(), "gamma".to_string()], "urutan harus mengikuti id entitas (stabil)");
    }

    #[test]
    fn render_skips_shader_that_is_not_ready() {
        let mut app = app_with_camera(45.0, 100.0);
        app.shaders.get_mut("StandardPBRMobile").unwrap().mark_not_ready();
        let mut e = app.create_entity("obj");
        e.position = Vec3::ZERO;
        e.render = Some(RenderComponent { mesh: tri_mesh("obj"), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(e);

        let mut backend = RecordingBackend { draws: Vec::new() };
        app.render_with(&mut backend);
        assert!(backend.draws.is_empty(), "shader gagal compile tidak boleh dipakai");
        assert_eq!(app.graphics_device.stats().skipped_draws, 1);
    }

    #[test]
    fn render_uses_fallback_when_shader_name_unknown() {
        let mut app = app_with_camera(45.0, 100.0);
        let mut e = app.create_entity("obj");
        e.position = Vec3::ZERO;
        e.render = Some(RenderComponent { mesh: tri_mesh("obj"), material: StandardMaterial { shader_name: "TidakAda".into(), ..Default::default() }, cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(e);

        let mut backend = RecordingBackend { draws: Vec::new() };
        app.render_with(&mut backend);
        assert_eq!(backend.draws, vec!["obj".to_string()], "shader tidak dikenal memakai FallbackUnlit");
        assert_eq!(app.graphics_device.stats().skipped_draws, 0);
    }

    fn mat4_proj_view(proj: &Mat4, view: &Mat4) -> Mat4 { mat4_mul(proj, view) }

    // ------------------------------------------------------------------
    // Audio & input
    // ------------------------------------------------------------------
    #[test]
    fn audio_listener_follows_the_active_camera() {
        let mut app = Application::new(GraphicsBackend::GLES3, 320, 240);
        let mut cam = app.create_entity("cam");
        cam.position = Vec3::new(1.0, 2.0, 3.0);
        cam.camera = Some(CameraComponent::default());
        app.add_entity(cam);

        app.update(0.016);
        assert_eq!(app.sound_manager.listener_position, Vec3::new(1.0, 2.0, 3.0), "pendengar harus ikut kamera, bukan selalu origin");
    }

    #[test]
    fn audio_listener_position_is_preserved_without_a_camera() {
        let mut app = Application::new(GraphicsBackend::GLES3, 320, 240);
        app.sound_manager.set_listener(Vec3::new(4.0, 0.0, -2.0));
        app.update(0.016);
        assert_eq!(app.sound_manager.listener_position, Vec3::new(4.0, 0.0, -2.0));
    }

    #[test]
    fn mouse_position_produces_delta_and_release_clears_it() {
        let mut input = InputSystem::new();
        input.set_mouse_position(10.0, 5.0);
        input.set_mouse_position(12.0, 1.0);
        assert!(approx_vec2(input.mouse_delta, Vec2::new(12.0, 1.0), 1e-5), "delta harus akumulatif dalam satu frame: {:?}", input.mouse_delta);
        input.add_wheel(2.0);
        assert!(approx(input.wheel_delta, 2.0, 1e-6));

        input.release_all();
        assert_eq!(input.mouse_delta, Vec2::ZERO);
        assert_eq!(input.pad_left_stick, Vec2::ZERO);

        input.set_mouse_position(f32::NAN, 0.0);
        assert_eq!(input.mouse_pos, Vec2::new(12.0, 1.0), "input NaN harus diabaikan");
    }

    fn approx_vec2(a: Vec2, b: Vec2, eps: f32) -> bool { approx(a.x, b.x, eps) && approx(a.y, b.y, eps) }

    // ------------------------------------------------------------------
    // Math tambahan
    // ------------------------------------------------------------------
    #[test]
    fn quat_from_mat4_roundtrips_rotation_under_scale() {
        let q = Quat::from_euler_angles(20.0, -45.0, 130.0);
        let m = Mat4::set_trs(Vec3::new(3.0, -1.0, 7.0), q, Vec3::new(2.0, 0.5, 1.5));
        let extracted = Quat::from_mat4(&m);
        assert!(approx(extracted.length(), 1.0, 1e-5));
        let v = Vec3::new(0.3, 0.9, -0.4);
        assert!(approx_vec(extracted.transform_vector(v), q.transform_vector(v), 1e-4),
            "rotasi hasil ekstraksi {:?} != {:?}", extracted.transform_vector(v), q.transform_vector(v));
    }

    #[test]
    fn quat_from_mat4_handles_mirrored_matrix_without_nan() {
        let m = Mat4::set_trs(Vec3::ZERO, Quat::from_euler_angles(0.0, 30.0, 0.0), Vec3::new(-1.0, 1.0, 1.0));
        let q = Quat::from_mat4(&m);
        assert!(q.is_finite(), "matriks bercermin tidak boleh menghasilkan NaN");
        assert!(approx(q.length(), 1.0, 1e-5));
    }

    #[test]
    fn mat4_decompose_roundtrips_trs() {
        let t = Vec3::new(-2.0, 0.25, 6.0);
        let r = Quat::from_euler_angles(10.0, 25.0, -60.0);
        let s = Vec3::new(1.5, 2.0, 0.75);
        let m = Mat4::set_trs(t, r, s);
        let (dt, dr, ds) = m.decompose();
        assert!(approx_vec(dt, t, 1e-5), "translasi {:?} != {:?}", dt, t);
        assert!(approx_vec(ds, s, 1e-4), "skala {:?} != {:?}", ds, s);
        let v = Vec3::new(1.0, -2.0, 0.5);
        assert!(approx_vec(dr.transform_vector(v), r.transform_vector(v), 1e-4), "rotasi hasil dekomposisi salah");
    }

    #[test]
    fn quat_euler_roundtrip_preserves_rotation_matrix() {
        for angles in [(0.0, 0.0, 0.0), (15.0, -40.0, 80.0), (-120.0, 35.0, 5.0), (90.0, 90.0, 45.0)] {
            let q = Quat::from_euler_angles(angles.0, angles.1, angles.2);
            let e = q.to_euler_angles();
            let q2 = Quat::from_euler_angles(e.x, e.y, e.z);
            let a = q.transform_vector(Vec3::new(0.2, 0.5, -0.8));
            let b = q2.transform_vector(Vec3::new(0.2, 0.5, -0.8));
            assert!(approx_vec(a, b, 1e-4), "euler {:?} -> {:?} tidak mengembalikan rotasi yang sama", angles, e);
        }
    }

    #[test]
    fn quat_from_two_vectors_aligns_directions() {
        let q = Quat::from_two_vectors(Vec3::FORWARD, Vec3::new(0.0, 0.0, 1.0));
        assert!(approx_vec(q.transform_vector(Vec3::FORWARD), Vec3::new(0.0, 0.0, 1.0), 1e-5));
        // 180° dan vektor nol tidak boleh menghasilkan NaN.
        let opposite = Quat::from_two_vectors(Vec3::UP, Vec3::DOWN);
        assert!(opposite.is_finite() && approx(opposite.length(), 1.0, 1e-5));
        assert_eq!(Quat::from_two_vectors(Vec3::ZERO, Vec3::UP), Quat::IDENTITY);
    }

    #[test]
    fn vec3_reflect_and_project_are_correct() {
        let d = Vec3::new(1.0, -1.0, 0.0).normalized();
        let r = d.reflect(&Vec3::UP);
        assert!(approx_vec(r, Vec3::new(1.0, 1.0, 0.0).normalized(), 1e-5), "pantulan {:?}", r);
        let p = Vec3::new(1.0, 2.0, 3.0).project_on(&Vec3::UP);
        assert!(approx_vec(p, Vec3::new(0.0, 2.0, 0.0), 1e-5));
        assert_eq!(Vec3::ONE.project_on(&Vec3::ZERO), Vec3::ZERO);
    }

    #[test]
    fn aabb_transformed_uses_rotated_corners() {
        // Kotak 2x2x2 dirotasi 45° mengelilingi Y: lebar AABB harus membesar.
        let a = Aabb::from_center_extents(Vec3::ZERO, Vec3::splat(1.0));
        let m = Mat4::from_quat(Quat::from_euler_angles(0.0, 45.0, 0.0));
        let b = a.transformed(&m);
        let expected_half_width = 2.0f32.sqrt();
        assert!(approx(b.max.x, expected_half_width, 1e-4), "setengah lebar {} != {}", b.max.x, expected_half_width);
        assert!(approx(b.max.y, 1.0, 1e-5), "rotasi Y tidak mengubah tinggi");
        assert!(Aabb::EMPTY.transformed(&m).is_empty());
    }

    // ------------------------------------------------------------------
    // Mesh: skinning, primitives, cache key
    // ------------------------------------------------------------------
    #[test]
    fn mesh_normalizes_skin_weights_and_clamps_joint_indices() {
        let mut v = Vertex::new([0.0; 3], [0.0, 1.0, 0.0], [0.0, 0.0]);
        v.joints = [3, 200, 0, 0];
        v.weights = [0.5, 0.5, 0.0, 0.0]; // total 1 tapi joint 200 di luar batas
        let mesh = Mesh::new("skin", vec![v; 3], vec![0, 1, 2]);
        let saved = &mesh.vertex_buffer.vertices[0];
        assert!(approx(saved.total_weight(), 1.0, 1e-5));
        assert!(saved.joints[1] < MAX_SKIN_JOINTS as u16, "joint di luar batas harus disaring: {}", saved.joints[1]);
        assert_eq!(saved.joints[0], 3, "joint valid tidak boleh diubah");

        // Bobot yang tidak berjumlah 1 dinormalisasi.
        let mut w = Vertex::new([0.0; 3], [0.0, 1.0, 0.0], [0.0, 0.0]);
        w.joints = [1, 2, 0, 0];
        w.weights = [0.5, 0.5, 0.5, 0.0];
        let m2 = Mesh::new("skin2", vec![w; 3], vec![0, 1, 2]);
        assert!(approx(m2.vertex_buffer.vertices[0].total_weight(), 1.0, 1e-5));
        assert!(approx(m2.vertex_buffer.vertices[0].weights[0], 1.0 / 3.0, 1e-5));
        assert!(m2.validate().is_empty(), "mesh hasil sanitasi harus bersih: {:?}", m2.validate());
    }

    #[test]
    fn mesh_keeps_static_vertices_untouched() {
        let v = Vertex::new([1.0, 2.0, 3.0], [0.0, 1.0, 0.0], [0.0, 0.0]);
        let mesh = Mesh::new("static", vec![v; 3], vec![0, 1, 2]);
        assert!(!mesh.vertex_buffer.vertices[0].is_skinned());
        assert_eq!(mesh.vertex_buffer.vertices[0].weights, [0.0; 4]);
        assert_eq!(mesh.vertex_buffer.vertices[0].joints, [0; 4]);
    }

    #[test]
    fn mesh_caches_aabb_and_center() {
        let mesh = Mesh::create_box(Vec3::new(1.0, 2.0, 3.0));
        assert_eq!(mesh.aabb(), Aabb::new(Vec3::new(-1.0, -2.0, -3.0), Vec3::new(1.0, 2.0, 3.0)));
        assert_eq!(mesh.center(), Vec3::ZERO);
        let shifted = Mesh::new("shifted", vec![Vertex::new([5.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0]); 3], vec![0, 1, 2]);
        assert_eq!(shifted.center(), Vec3::new(5.0, 0.0, 0.0));
        assert!(approx(shifted.bounding_radius, 0.0, 1e-6));
    }

    #[test]
    fn mesh_content_hash_separates_different_geometry() {
        let a = Mesh::create_sphere(1.0, 8, 12);
        let b = Mesh::create_sphere(2.0, 8, 12);
        assert_ne!(a.content_hash(), b.content_hash(), "sphere radius berbeda harus punya hash berbeda");
        let a2 = Mesh::create_sphere(1.0, 8, 12);
        assert_eq!(a.content_hash(), a2.content_hash(), "geometri identik harus stabil");
    }

    #[test]
    fn cylinder_is_valid_with_outward_winding_including_caps() {
        let mesh = Mesh::create_cylinder(1.0, 2.0, 16);
        assert!(mesh.validate().is_empty(), "silinder harus valid: {:?}", mesh.validate());
        // 4 ring (2 sisi + 2 rim tutup) x (seg+1) vertex + 2 pusat tutup.
        assert_eq!(mesh.vertex_count(), 4 * 17 + 2);
        // Sisi 2 segitiga + tutup atas 1 + tutup bawah 1, per segmen.
        assert_eq!(mesh.triangle_count(), 16 * 4);
        assert!(approx(mesh.aabb().max.y, 1.0, 1e-5));

        let v = &mesh.vertex_buffer.vertices;
        for t in mesh.index_buffer.data.to_u32_vec().chunks(3) {
            let (a, b, c) = (v[t[0] as usize], v[t[1] as usize], v[t[2] as usize]);
            let pa = Vec3::from_array(a.position); let pb = Vec3::from_array(b.position); let pc = Vec3::from_array(c.position);
            let geo = pb.sub(&pa).cross(&pc.sub(&pa));
            assert!(geo.length() > 1e-7, "silinder tidak boleh punya segitiga degenerat");
            let stored = Vec3::from_array(a.normal);
            assert!(geo.dot(&stored) > 0.0, "winding silinder berlawanan dengan normal");
        }
    }

    #[test]
    fn capsule_is_valid_and_bounded_by_height_plus_radius() {
        let (r, h) = (0.5f32, 2.0f32);
        let mesh = Mesh::create_capsule(r, h, 16, 6);
        assert!(mesh.validate().is_empty(), "kapsul harus valid: {:?}", mesh.validate());
        let aabb = mesh.aabb();
        assert!(approx(aabb.max.y, h * 0.5 + r, 1e-5), "puncak kapsul {} != {}", aabb.max.y, h * 0.5 + r);
        assert!(approx(aabb.min.y, -(h * 0.5 + r), 1e-5));
        assert!(approx(aabb.max.x, r, 1e-4), "lebar kapsul harus sama dengan radius");
        // Radius maksimum = puncak kapsul (h/2 + r), bukan diagonal AABB.
        assert!(approx(mesh.bounding_radius, h * 0.5 + r, 1e-4));

        let v = &mesh.vertex_buffer.vertices;
        for t in mesh.index_buffer.data.to_u32_vec().chunks(3) {
            let (a, b, c) = (v[t[0] as usize], v[t[1] as usize], v[t[2] as usize]);
            let pa = Vec3::from_array(a.position); let pb = Vec3::from_array(b.position); let pc = Vec3::from_array(c.position);
            let geo = pb.sub(&pa).cross(&pc.sub(&pa));
            assert!(geo.length() > 1e-8, "kapsul tidak boleh punya segitiga degenerat");
            let stored = Vec3::from_array(a.normal);
            assert!(geo.dot(&stored) > 0.0, "winding kapsul berlawanan dengan normal");
        }
    }

    #[test]
    fn capsule_normals_are_unit_length() {
        let mesh = Mesh::create_capsule(1.0, 1.0, 12, 4);
        for v in &mesh.vertex_buffer.vertices {
            let n = Vec3::from_array(v.normal);
            assert!(approx(n.length(), 1.0, 1e-4), "normal kapsul tidak ternormalisasi: {:?}", n);
        }
    }

    // ------------------------------------------------------------------
    // Material & scene helpers
    // ------------------------------------------------------------------
    #[test]
    fn material_needs_sanitize_detects_bad_values_only_when_present() {
        let ok = StandardMaterial::default();
        assert!(!ok.needs_sanitize());
        let bad = StandardMaterial { metalness: f32::NAN, ..Default::default() };
        assert!(bad.needs_sanitize());
        let out_of_range = StandardMaterial { gloss: 4.0, ..Default::default() };
        assert!(out_of_range.needs_sanitize());
        let fixed = bad.sanitized();
        assert!(!fixed.needs_sanitize());
        assert_eq!(fixed.metalness, 0.0);
    }

    #[test]
    fn scene_fog_factor_matches_shader_formulas() {
        let mut scene = Scene::default();
        assert_eq!(scene.fog_factor(50.0), 1.0, "fog None harus 1.0");
        scene.fog_type = FogType::Linear;
        scene.fog_density = 0.01;
        assert!(approx(scene.fog_factor(50.0), 0.5, 1e-5));
        assert_eq!(scene.fog_factor(1e9), 0.0, "fog linear tidak boleh negatif");
        scene.fog_type = FogType::Exp;
        assert!(approx(scene.fog_factor(100.0), (-1.0f32).exp(), 1e-5));
    }

    #[test]
    fn color_helpers_convert_from_hex_and_rgb8() {
        assert_eq!(Color::from_hex(0xFF0000), Color::RED);
        // Nilai di atas 0x00FFFFFF dibaca sebagai RGBA (0xRRGGBBAA).
        let c = Color::from_hex(0xFF000080);
        assert!(approx(c.a, 128.0 / 255.0, 1e-6), "alpha 8-bit harus terbaca, dapat {}", c.a);
        assert!(approx(c.r, 1.0, 1e-6) && approx(c.g, 0.0, 1e-6));
        assert_eq!(Color::from_rgb8(0, 255, 0), Color::GREEN);
        let mid = Color::lerp(&Color::BLACK, &Color::WHITE, 0.5);
        assert!(approx(mid.r, 0.5, 1e-6));
    }

    #[test]
    fn viewport_size_controls_cull_aspect() {
        let mut app = Application::new(GraphicsBackend::GLES3, 1600, 900);
        assert!(approx(app.graphics_device.aspect(), 1600.0 / 900.0, 1e-5));
        app.set_viewport_size(2400, 1080);
        assert!(approx(app.graphics_device.aspect(), 2400.0 / 1080.0, 1e-5));
        app.set_viewport_size(0, 0);
        assert_eq!(app.graphics_device.width, 1, "ukuran nol dijepit ke 1");
    }

    #[test]
    fn entity_look_at_points_forward_at_target() {
        let mut e = Entity::new(1, "cam");
        e.position = Vec3::new(0.0, 0.0, 5.0);
        e.look_at(Vec3::ZERO);
        assert!(approx_vec(e.forward(), Vec3::new(0.0, 0.0, -1.0), 1e-5), "arah depan {:?}", e.forward());
        // Target sama dengan posisi: tidak boleh mengubah rotasi menjadi NaN.
        let before = e.rotation;
        e.look_at(e.position);
        assert_eq!(e.rotation, before);
    }

    #[test]
    fn frame_stats_report_visible_and_skipped_counts() {
        let mut app = app_with_camera(45.0, 100.0);
        let mut e = app.create_entity("obj");
        e.position = Vec3::ZERO;
        e.render = Some(RenderComponent { mesh: tri_mesh("obj"), material: StandardMaterial::default(), cast_shadows: false, skin_matrices: Vec::new() });
        app.add_entity(e);
        let mut backend = RecordingBackend { draws: Vec::new() };
        app.render_with(&mut backend);
        let stats = app.graphics_device.stats();
        assert_eq!(stats.draw_calls, 1);
        assert_eq!(stats.visible_entities, 1);
        assert_eq!(stats.skipped_draws, 0);
        assert_eq!(stats.triangles_rendered, 1);
    }
}
