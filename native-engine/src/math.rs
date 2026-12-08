//! ============================================================================
//! MATH & COLOR LIBRARY (native-engine/src/math.rs)
//! ============================================================================
//! Modul ini berisi tipe data dasar untuk matematika 3D dan warna.
//! Dipisahkan dari playcanvas_core agar lebih mudah dikelola.

use std::f32::consts::PI;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Color { pub r: f32, pub g: f32, pub b: f32, pub a: f32 }
impl Color {
    pub const WHITE: Self = Self { r: 1.0, g: 1.0, b: 1.0, a: 1.0 };
    pub const BLACK: Self = Self { r: 0.0, g: 0.0, b: 0.0, a: 1.0 };
    pub const RED: Self = Self { r: 1.0, g: 0.0, b: 0.0, a: 1.0 };
    pub const GREEN: Self = Self { r: 0.0, g: 1.0, b: 0.0, a: 1.0 };
    pub const BLUE: Self = Self { r: 0.0, g: 0.0, b: 1.0, a: 1.0 };
    pub fn new(r: f32, g: f32, b: f32, a: f32) -> Self { Self { r, g, b, a } }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec2 { pub x: f32, pub y: f32 }
impl Vec2 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };
    pub fn new(x: f32, y: f32) -> Self { Self { x, y } }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec3 { pub x: f32, pub y: f32, pub z: f32 }
impl Vec3 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0, z: 0.0 };
    pub const ONE: Self = Self { x: 1.0, y: 1.0, z: 1.0 };
    pub const UP: Self = Self { x: 0.0, y: 1.0, z: 0.0 };
    pub const FORWARD: Self = Self { x: 0.0, y: 0.0, z: -1.0 };
    pub const RIGHT: Self = Self { x: 1.0, y: 0.0, z: 0.0 };
    
    pub fn new(x: f32, y: f32, z: f32) -> Self { Self { x, y, z } }
    #[inline] pub fn sub(&self, other: &Self) -> Self { Self { x: self.x - other.x, y: self.y - other.y, z: self.z - other.z } }
    #[inline] pub fn dot(&self, other: &Self) -> f32 { self.x * other.x + self.y * other.y + self.z * other.z }
    #[inline] pub fn cross(&self, other: &Self) -> Self { Self { x: self.y * other.z - self.z * other.y, y: self.z * other.x - self.x * other.z, z: self.x * other.y - self.y * other.x } }
    #[inline] pub fn length(&self) -> f32 { self.dot(self).sqrt() }
    #[inline] pub fn distance_squared(&self, other: &Self) -> f32 { let dx = self.x - other.x; let dy = self.y - other.y; let dz = self.z - other.z; dx * dx + dy * dy + dz * dz }
    #[inline] pub fn distance(&self, other: &Self) -> f32 { self.distance_squared(other).sqrt() }
    
    pub fn normalize(&mut self) -> &mut Self { 
        let len = self.length(); 
        if len > f32::EPSILON { 
            let inv = 1.0 / len; 
            self.x *= inv; self.y *= inv; self.z *= inv; 
        } 
        self 
    }
    #[inline] pub fn normalized(&self) -> Self { let mut v = *self; v.normalize(); v }
    pub fn lerp(a: &Self, b: &Self, t: f32) -> Self { Self { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t } }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Quat { pub x: f32, pub y: f32, pub z: f32, pub w: f32 }
impl Quat {
    pub const IDENTITY: Self = Self { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };
    pub fn from_euler_angles(ex: f32, ey: f32, ez: f32) -> Self {
        let d = PI / 180.0; let x = ex * d * 0.5; let y = ey * d * 0.5; let z = ez * d * 0.5;
        let (sx, cx) = x.sin_cos(); let (sy, cy) = y.sin_cos(); let (sz, cz) = z.sin_cos();
        Self { x: sx*cy*cz - cx*sy*sz, y: cx*sy*cz + sx*cy*sz, z: cx*cy*sz - sx*sy*cz, w: cx*cy*cz + sx*sy*sz }
    }
    pub fn transform_vector(&self, v: Vec3) -> Vec3 {
        let qv = Vec3::new(self.x, self.y, self.z);
        let tx = 2.0 * (qv.y * v.z - qv.z * v.y); let ty = 2.0 * (qv.z * v.x - qv.x * v.z); let tz = 2.0 * (qv.x * v.y - qv.y * v.x);
        Vec3::new(v.x + self.w*tx + (qv.y*tz - qv.z*ty), v.y + self.w*ty + (qv.z*tx - qv.x*tz), v.z + self.w*tz + (qv.x*ty - qv.y*tx))
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat4 { pub data: [f32; 16] }
impl Mat4 {
    pub const IDENTITY: Self = Self { data: [1.0,0.0,0.0,0.0, 0.0,1.0,0.0,0.0, 0.0,0.0,1.0,0.0, 0.0,0.0,0.0,1.0] };
    pub fn set_trs(t: Vec3, r: Quat, s: Vec3) -> Self {
        let x2 = r.x+r.x; let y2 = r.y+r.y; let z2 = r.z+r.z; let xx = r.x*x2; let xy = r.x*y2; let xz = r.x*z2;
        let yy = r.y*y2; let yz = r.y*z2; let zz = r.z*z2; let wx = r.w*x2; let wy = r.w*y2; let wz = r.w*z2;
        Self { data: [
            (1.0-(yy+zz))*s.x, (xy+wz)*s.x, (xz-wy)*s.x, 0.0, 
            (xy-wz)*s.y, (1.0-(xx+zz))*s.y, (yz+wx)*s.y, 0.0,
            (xz+wy)*s.z, (yz-wx)*s.z, (1.0-(xx+yy))*s.z, 0.0, 
            t.x, t.y, t.z, 1.0
        ]}
    }
    pub fn normal_matrix_3x3(&self) -> [f32; 9] {
        let a00 = self.data[0]; let a01 = self.data[1]; let a02 = self.data[2]; 
        let a10 = self.data[4]; let a11 = self.data[5]; let a12 = self.data[6]; 
        let a20 = self.data[8]; let a21 = self.data[9]; let a22 = self.data[10];
        let b01 = a22*a11 - a12*a21; let b11 = -a22*a10 + a12*a20; let b21 = a21*a10 - a11*a20; 
        let det = a00*b01 + a01*b11 + a02*b21;
        if det.abs() < 1e-8 { return [1.0,0.0,0.0, 0.0,1.0,0.0, 0.0,0.0,1.0]; }
        let inv = 1.0/det;
        [b01*inv, b11*inv, b21*inv, (-a22*a01+a02*a21)*inv, (a22*a00-a02*a20)*inv, (-a21*a00+a01*a20)*inv, (a12*a01-a02*a11)*inv, (-a12*a00+a02*a10)*inv, (a11*a00-a01*a10)*inv]
    }
    pub fn look_at(eye: Vec3, target: Vec3, up: Vec3) -> Self {
        let f = target.sub(&eye).normalized(); 
        let su = if f.cross(&up).length() < 1e-6 { Vec3::new(0.0,0.0,1.0) } else { up };
        let s = f.cross(&su).normalized(); let u = s.cross(&f);
        Self { data: [s.x, u.x, -f.x, 0.0, s.y, u.y, -f.y, 0.0, s.z, u.z, -f.z, 0.0, -s.dot(&eye), -u.dot(&eye), f.dot(&eye), 1.0] }
    }
    pub fn get_translation(&self) -> Vec3 { Vec3::new(self.data[12], self.data[13], self.data[14]) }
}

pub fn mat4_mul(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [0.0; 16];
    for c in 0..4 { for r in 0..4 {
        out[c*4+r] = a.data[0*4+r]*b.data[c*4+0] + a.data[1*4+r]*b.data[c*4+1] + a.data[2*4+r]*b.data[c*4+2] + a.data[3*4+r]*b.data[c*4+3];
    }}
    Mat4 { data: out }
}

pub fn mat4_perspective_gl(fov_deg: f32, aspect: f32, near: f32, far: f32) -> Mat4 {
    let f = 1.0 / ((fov_deg * PI / 180.0) * 0.5).tan();
    Mat4 { data: [ f/aspect,0.0,0.0,0.0, 0.0,f,0.0,0.0, 0.0,0.0,(far+near)/(near-far),-1.0, 0.0,0.0,(2.0*far*near)/(near-far),0.0 ] }
}