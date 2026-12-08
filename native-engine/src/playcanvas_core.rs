use std::collections:: {
    HashMap,
    HashSet
};
use std::f32::consts::PI;
use std::sync::Arc;

// ============================================================================
// 1. LOGGING, TRACING & DIAGNOSTICS (Zero-Allocation di Hot Path tanpa feature "trace")
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TraceChannel {
    Core,
    Graphics,
    Shader,
    Mesh,
    Audio,
    Input,
    Scene,
}

pub struct Logger;

impl Logger {
    pub fn info(msg: &str) {
        println!("[INFO] {}", msg);
    }

    pub fn warn(msg: &str) {
        eprintln!("[WARN] {}", msg);
    }

    pub fn error(msg: &str) {
        eprintln!("[ERROR] {}", msg);
    }

    #[inline(always)]
    pub fn trace(channel: TraceChannel, msg: &str) {
        #[cfg(feature = "trace")]
        println!("[TRACE::{:?}] {}", channel, msg);
        #[cfg(not(feature = "trace"))]
        {
            let _ = (channel, msg);
        }
    }
}

/// Macro zero-overhead lintas-crate (`$crate::Logger`).
/// Catatan: Saat feature `trace` nonaktif, ekspresi argumen tidak akan dievaluasi (lazy),
/// sehingga hindari menaruh side-effect di dalam argumen `trace_log!`.
#[macro_export]
macro_rules! trace_log {
    ($channel: expr, $($arg: tt)*) => {{
        #[cfg(feature = "trace")]
        {
            $crate::Logger::trace($channel, &format!($($arg)*));
        }
        #[cfg(not(feature = "trace"))]
        {
            let _ = $channel;
        }
    }};
}

// ============================================================================
// 2. EVENT SYSTEM (Setara dengan pc.EventHandler dengan Listener Token)
// ============================================================================
pub type ListenerId = usize;
type EventCallback = Box<dyn Fn(&str)>;

pub struct EventHandler {
    callbacks: HashMap<String,
    Vec<(ListenerId, EventCallback)>>,
    next_id: ListenerId,
}

impl Default for EventHandler {
    fn default() -> Self {
        Self::new()
    }
}

impl EventHandler {
    pub fn new() -> Self {
        Self {
            callbacks: HashMap::new(),
            next_id: 1,
        }
    }

    pub fn on<F>(&mut self, event_name: &str, callback: F) -> ListenerId
    where
    F: Fn(&str) + 'static,
    {
        let id = self.next_id;
        self.next_id += 1;
        self.callbacks
        .entry(event_name.to_string())
        .or_default()
        .push((id, Box::new(callback)));
        id
    }

    pub fn off(&mut self, event_name: &str, id: ListenerId) -> bool {
        if let Some(listeners) = self.callbacks.get_mut(event_name) {
            let initial_len = listeners.len();
            listeners.retain(|(listener_id, _)| *listener_id != id);
            let removed = listeners.len() != initial_len;
            if listeners.is_empty() {
                self.callbacks.remove(event_name);
            }
            return removed;
        }
        false
    }

    pub fn off_all(&mut self, event_name: &str) {
        self.callbacks.remove(event_name);
    }

    pub fn fire(&self, event_name: &str, payload: &str) {
        if let Some(listeners) = self.callbacks.get(event_name) {
            for (_, callback) in listeners {
                callback(payload);
            }
        }
    }
}

// ============================================================================
// 3. MATH & COLOR LIBRARY (pc.Vec2, pc.Vec3, pc.Quat, pc.Mat4, pc.BoundingBox, pc.Color)
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Color {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Color {
    pub const WHITE: Self = Self {
        r: 1.0,
        g: 1.0,
        b: 1.0,
        a: 1.0
    };
    pub const BLACK: Self = Self {
        r: 0.0,
        g: 0.0,
        b: 0.0,
        a: 1.0
    };
    pub const RED: Self = Self {
        r: 1.0,
        g: 0.0,
        b: 0.0,
        a: 1.0
    };
    pub const GREEN: Self = Self {
        r: 0.0,
        g: 1.0,
        b: 0.0,
        a: 1.0
    };
    pub const BLUE: Self = Self {
        r: 0.0,
        g: 0.0,
        b: 1.0,
        a: 1.0
    };

    pub fn new(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self {
            r,
            g,
            b,
            a
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec2 {
    pub x: f32,
    pub y: f32,
}

impl Vec2 {
    pub const ZERO: Self = Self {
        x: 0.0,
        y: 0.0
    };
    pub fn new(x: f32, y: f32) -> Self {
        Self {
            x,
            y
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl Vec3 {
    pub const ZERO: Self = Self {
        x: 0.0,
        y: 0.0,
        z: 0.0
    };
    pub const ONE: Self = Self {
        x: 1.0,
        y: 1.0,
        z: 1.0
    };
    pub const UP: Self = Self {
        x: 0.0,
        y: 1.0,
        z: 0.0
    };
    pub const FORWARD: Self = Self {
        x: 0.0,
        y: 0.0,
        z: -1.0
    };
    pub const RIGHT: Self = Self {
        x: 1.0,
        y: 0.0,
        z: 0.0
    };

    pub fn new(x: f32, y: f32, z: f32) -> Self {
        Self {
            x,
            y,
            z
        }
    }

    #[inline]
    pub fn sub(&self, other: &Self) -> Self {
        Self {
            x: self.x - other.x,
            y: self.y - other.y,
            z: self.z - other.z,
        }
    }

    #[inline]
    pub fn dot(&self, other: &Self) -> f32 {
        self.x * other.x + self.y * other.y + self.z * other.z
    }

    #[inline]
    pub fn cross(&self, other: &Self) -> Self {
        Self {
            x: self.y * other.z - self.z * other.y,
            y: self.z * other.x - self.x * other.z,
            z: self.x * other.y - self.y * other.x,
        }
    }

    #[inline]
    pub fn length(&self) -> f32 {
        self.dot(self).sqrt()
    }

    #[inline]
    pub fn distance_squared(&self, other: &Self) -> f32 {
        let dx = self.x - other.x;
        let dy = self.y - other.y;
        let dz = self.z - other.z;
        dx * dx + dy * dy + dz * dz
    }

    #[inline]
    pub fn distance(&self, other: &Self) -> f32 {
        self.distance_squared(other).sqrt()
    }

    pub fn normalize(&mut self) -> &mut Self {
        let len = self.length();
        if len > f32::EPSILON {
            let inv_len = 1.0 / len;
            self.x *= inv_len;
            self.y *= inv_len;
            self.z *= inv_len;
        } else {
            #[cfg(debug_assertions)]
            Logger::warn("Vec3::normalize() called on a near-zero vector; returning unchanged.");
        }
        self
    }

    #[inline]
    pub fn normalized(&self) -> Self {
        let mut v = *self;
        v.normalize();
        v
    }

    pub fn lerp(a: &Self, b: &Self, t: f32) -> Self {
        // Catatan: Mengikuti perilaku PlayCanvas, nilai `t` tidak di-clamp ke [0, 1]
        Self {
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
            z: a.z + (b.z - a.z) * t,
        }
    }
}

/// Axis-Aligned Bounding Box (Setara dengan pc.BoundingBox)
#[derive(Debug, Clone, Copy)]
pub struct BoundingBox {
    pub center: Vec3,
    pub half_extents: Vec3,
}

impl BoundingBox {
    pub fn new(center: Vec3, half_extents: Vec3) -> Self {
        Self {
            center,
            half_extents
        }
    }

    pub fn compute_from_vertices(vertices: &[Vertex]) -> (Self, f32) {
        if vertices.is_empty() {
            return (Self::new(Vec3::ZERO, Vec3::ZERO), 0.0);
        }
        let mut min = Vec3::new(f32::MAX, f32::MAX, f32::MAX);
        let mut max = Vec3::new(f32::MIN, f32::MIN, f32::MIN);

        for v in vertices {
            min.x = min.x.min(v.position[0]);
            min.y = min.y.min(v.position[1]);
            min.z = min.z.min(v.position[2]);
            max.x = max.x.max(v.position[0]);
            max.y = max.y.max(v.position[1]);
            max.z = max.z.max(v.position[2]);
        }

        let center = Vec3::new(
            (min.x + max.x) * 0.5,
            (min.y + max.y) * 0.5,
            (min.z + max.z) * 0.5,
        );
        let half_extents = Vec3::new(
            (max.x - min.x) * 0.5,
            (max.y - min.y) * 0.5,
            (max.z - min.z) * 0.5,
        );

        let mut max_radius_sq = 0.0f32;
        for v in vertices {
            let dx = v.position[0] - center.x;
            let dy = v.position[1] - center.y;
            let dz = v.position[2] - center.z;
            max_radius_sq = max_radius_sq.max(dx * dx + dy * dy + dz * dz);
        }

        (Self {
            center, half_extents
        }, max_radius_sq.sqrt())
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Quat {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub w: f32,
}

impl Quat {
    pub const IDENTITY: Self = Self {
        x: 0.0,
        y: 0.0,
        z: 0.0,
        w: 1.0
    };

    pub fn from_euler_angles(ex: f32, ey: f32, ez: f32) -> Self {
        let deg_to_rad = PI / 180.0;
        let x = ex * deg_to_rad * 0.5;
        let y = ey * deg_to_rad * 0.5;
        let z = ez * deg_to_rad * 0.5;

        let (sx, cx) = x.sin_cos();
        let (sy, cy) = y.sin_cos();
        let (sz, cz) = z.sin_cos();

        Self {
            x: sx * cy * cz - cx * sy * sz,
            y: cx * sy * cz + sx * cy * sz,
            z: cx * cy * sz - sx * sy * cz,
            w: cx * cy * cz + sx * sy * sz,
        }
    }

    pub fn transform_vector(&self, v: Vec3) -> Vec3 {
        let qv = Vec3::new(self.x, self.y, self.z);
        let tx = 2.0 * (qv.y * v.z - qv.z * v.y);
        let ty = 2.0 * (qv.z * v.x - qv.x * v.z);
        let tz = 2.0 * (qv.x * v.y - qv.y * v.x);

        Vec3::new(
            v.x + self.w * tx + (qv.y * tz - qv.z * ty),
            v.y + self.w * ty + (qv.z * tx - qv.x * tz),
            v.z + self.w * tz + (qv.x * ty - qv.y * tx),
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat4 {
    pub data: [f32; 16],
}

impl Mat4 {
    pub const IDENTITY: Self = Self {
        data: [
            1.0,
            0.0,
            0.0,
            0.0,
            0.0,
            1.0,
            0.0,
            0.0,
            0.0,
            0.0,
            1.0,
            0.0,
            0.0,
            0.0,
            0.0,
            1.0,
        ],
    };

    pub fn set_trs(t: Vec3, r: Quat, s: Vec3) -> Self {
        let x2 = r.x + r.x;
        let y2 = r.y + r.y;
        let z2 = r.z + r.z;

        let xx = r.x * x2;
        let xy = r.x * y2;
        let xz = r.x * z2;
        let yy = r.y * y2;
        let yz = r.y * z2;
        let zz = r.z * z2;
        let wx = r.w * x2;
        let wy = r.w * y2;
        let wz = r.w * z2;

        Self {
            data: [
                (1.0 - (yy + zz)) * s.x,
                (xy + wz) * s.x,
                (xz - wy) * s.x,
                0.0,
                (xy - wz) * s.y,
                (1.0 - (xx + zz)) * s.y,
                (yz + wx) * s.y,
                0.0,
                (xz + wy) * s.z,
                (yz - wx) * s.z,
                (1.0 - (xx + yy)) * s.z,
                0.0,
                t.x,
                t.y,
                t.z,
                1.0,
            ],
        }
    }

    /// Menghitung matriks normal 3x3 column-major (transpose dari inverse upper-3x3)
    /// sehingga pencahayaan tetap akurat meski entitas memiliki skala non-uniform.
    pub fn normal_matrix_3x3(&self) -> [f32; 9] {
        let a00 = self.data[0];
        let a01 = self.data[1];
        let a02 = self.data[2];
        let a10 = self.data[4];
        let a11 = self.data[5];
        let a12 = self.data[6];
        let a20 = self.data[8];
        let a21 = self.data[9];
        let a22 = self.data[10];

        let b01 = a22 * a11 - a12 * a21;
        let b11 = -a22 * a10 + a12 * a20;
        let b21 = a21 * a10 - a11 * a20;

        let det = a00 * b01 + a01 * b11 + a02 * b21;
        if det.abs() < 1e-8 {
            return [1.0,
                0.0,
                0.0,
                0.0,
                1.0,
                0.0,
                0.0,
                0.0,
                1.0];
        }
        let inv_det = 1.0 / det;

        // Transpose dari inverse 3x3 (disimpan dalam urutan column-major)
        [
            b01 * inv_det,
            b11 * inv_det,
            b21 * inv_det,
            (-a22 * a01 + a02 * a21) * inv_det,
            (a22 * a00 - a02 * a20) * inv_det,
            (-a21 * a00 + a01 * a20) * inv_det,
            (a12 * a01 - a02 * a11) * inv_det,
            (-a12 * a00 + a02 * a10) * inv_det,
            (a11 * a00 - a01 * a10) * inv_det,
        ]
    }

    /// Right-handed OpenGL View Matrix dengan fallback anti-degenerasi bila `f` sejajar `up`
    pub fn look_at(eye: Vec3, target: Vec3, up: Vec3) -> Self {
        let f = target.sub(&eye).normalized();
        let safe_up = if f.cross(&up).length() < 1e-6 {
            Vec3::new(0.0, 0.0, 1.0)
        } else {
            up
        };
        let s = f.cross(&safe_up).normalized();
        let u = s.cross(&f);

        Self {
            data: [
                s.x,
                u.x,
                -f.x,
                0.0,
                s.y,
                u.y,
                -f.y,
                0.0,
                s.z,
                u.z,
                -f.z,
                0.0,
                -s.dot(&eye),
                -u.dot(&eye),
                f.dot(&eye),
                1.0,
            ],
        }
    }

    pub fn get_translation(&self) -> Vec3 {
        Vec3::new(self.data[12], self.data[13], self.data[14])
    }
}

// ============================================================================
// 4. BUFFERS, TEXTURES & MESH PRIMITIVES (32B Interleaved Vertex + U16 Index untuk Mali-G73)
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum BufferUsage {
    Static,
    Dynamic,
    Stream,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PixelFormat {
    R8G8B8,
    R8G8B8A8,
    RGBA16F,
    RGBA32F,
    Depth32F,
    Astc4x4Rgba,
    Astc6x6Rgba,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FilterMode {
    Nearest,
    Linear,
    LinearMipmapLinear,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum AddressMode {
    Repeat,
    ClampToEdge,
    MirroredRepeat,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SamplerState {
    pub min_filter: FilterMode,
    pub mag_filter: FilterMode,
    pub address_u: AddressMode,
    pub address_v: AddressMode,
    pub max_anisotropy: f32,
}

impl Default for SamplerState {
    fn default() -> Self {
        Self {
            min_filter: FilterMode::LinearMipmapLinear,
            mag_filter: FilterMode::Linear,
            address_u: AddressMode::Repeat,
            address_v: AddressMode::Repeat,
            max_anisotropy: 1.0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Texture {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub mip_count: u32,
    pub cubemap: bool,
    pub sampler: SamplerState,
    pub data: Vec<u8>,
}

impl Texture {
    pub fn new(name: &str, width: u32, height: u32, format: PixelFormat) -> Self {
        Self {
            name: name.to_string(),
            width,
            height,
            format,
            mip_count: 1,
            cubemap: false,
            sampler: SamplerState::default(),
            data: Vec::new(),
        }
    }

    pub fn with_compressed_data(
        name: &str,
        width: u32,
        height: u32,
        format: PixelFormat,
        mip_count: u32,
        data: Vec<u8>,
    ) -> Self {
        let mips = mip_count.max(1);
        #[cfg(debug_assertions)]
        {
            let expected_min = match format {
                PixelFormat::Astc4x4Rgba | PixelFormat::Astc6x6Rgba => {
                    let (bw, bh) = if format == PixelFormat::Astc4x4Rgba {
                        (4usize, 4usize)
                    } else {
                        (6usize, 6usize)
                    };
                    let mut total_bytes = 0usize;
                    for level in 0..mips {
                        let mip_w = (width >> level).max(1) as usize;
                        let mip_h = (height >> level).max(1) as usize;
                        total_bytes += ((mip_w + bw - 1) / bw) * ((mip_h + bh - 1) / bh) * 16;
                    }
                    total_bytes
                }
                _ => 0,
            };
            debug_assert!(
                data.len() >= expected_min,
                "Texture '{}' ASTC mip-chain ({} mips) data too small: {} bytes < expected {} bytes",
                name,
                mips,
                data.len(),
                expected_min
            );
        }

        Self {
            name: name.to_string(),
            width,
            height,
            format,
            mip_count: mips,
            cubemap: false,
            sampler: SamplerState::default(),
            data,
        }
    }
}

/// 32-Byte Interleaved Vertex Layout: pas 2 vertex dalam satu 64-byte cache line Mali-G73
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vertex {
    pub position: [f32; 3],
    // 12 bytes
    pub normal: [f32; 3],
    // 12 bytes
    pub uv: [f32; 2],
    // 8 bytes
}

#[derive(Debug, Clone)]
pub struct VertexBuffer {
    pub usage: BufferUsage,
    pub vertices: Vec<Vertex>,
}

impl VertexBuffer {
    #[inline]
    pub fn num_vertices(&self) -> usize {
        self.vertices.len()
    }
}

#[derive(Debug, Clone)]
pub enum IndexData {
    U16(Vec<u16>),
    U32(Vec<u32>),
}

impl IndexData {
    #[inline]
    pub fn len(&self) -> usize {
        match self {
            IndexData::U16(v) => v.len(),
            IndexData::U32(v) => v.len(),
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[derive(Debug, Clone)]
pub struct IndexBuffer {
    pub data: IndexData,
    pub usage: BufferUsage,
}

/// Gunakan `Arc<Mesh>` untuk berbagi geometri antar entitas; `.clone()` menyalin seluruh buffer vertex & index.
#[derive(Debug, Clone)]
pub struct Mesh {
    pub name: String,
    pub vertex_buffer: VertexBuffer,
    pub index_buffer: IndexBuffer,
    pub aabb: BoundingBox,
    /// Radius dihitung dari pusat AABB mesh. Diasumsikan mesh di-center pada origin entity;
    /// untuk mesh dengan offset origin, tambahkan koreksi `aabb.center` yang dirotasi ke world.
    pub bounding_radius: f32,
}

impl Mesh {
    pub fn new(name: &str, vertices: Vec<Vertex>, indices_u32: Vec<u32>) -> Self {
        let (aabb, bounding_radius) = BoundingBox::compute_from_vertices(&vertices);
        let max_idx = indices_u32.iter().copied().max().unwrap_or(0);
        let index_data = if max_idx <= u16::MAX as u32 {
            IndexData::U16(indices_u32.into_iter().map(|i| i as u16).collect())
        } else {
            IndexData::U32(indices_u32)
        };

        Self {
            name: name.to_string(),
            vertex_buffer: VertexBuffer {
                usage: BufferUsage::Static,
                vertices,
            },
            index_buffer: IndexBuffer {
                data: index_data,
                usage: BufferUsage::Static,
            },
            aabb,
            bounding_radius,
        }
    }

    #[inline]
    pub fn world_bounding_radius(&self, scale: Vec3) -> f32 {
        let max_scale = scale.x.abs().max(scale.y.abs()).max(scale.z.abs());
        self.bounding_radius * max_scale
    }

    pub fn create_box(half_extents: Vec3) -> Self {
        let x = half_extents.x;
        let y = half_extents.y;
        let z = half_extents.z;

        let raw_pos = [
            [-x,
                -y,
                z],
            [x,
                -y,
                z],
            [x,
                y,
                z],
            [-x,
                y,
                z],
            [x,
                -y,
                -z],
            [-x,
                -y,
                -z],
            [-x,
                y,
                -z],
            [x,
                y,
                -z],
            [-x,
                y,
                z],
            [x,
                y,
                z],
            [x,
                y,
                -z],
            [-x,
                y,
                -z],
            [-x,
                -y,
                -z],
            [x,
                -y,
                -z],
            [x,
                -y,
                z],
            [-x,
                -y,
                z],
            [x,
                -y,
                z],
            [x,
                -y,
                -z],
            [x,
                y,
                -z],
            [x,
                y,
                z],
            [-x,
                -y,
                -z],
            [-x,
                -y,
                z],
            [-x,
                y,
                z],
            [-x,
                y,
                -z],
        ];

        let face_normals = [
            [0.0,
                0.0,
                1.0],
            [0.0,
                0.0,
                -1.0],
            [0.0,
                1.0,
                0.0],
            [0.0,
                -1.0,
                0.0],
            [1.0,
                0.0,
                0.0],
            [-1.0,
                0.0,
                0.0],
        ];
        let quad_uvs = [[0.0,
            0.0],
            [1.0,
                0.0],
            [1.0,
                1.0],
            [0.0,
                1.0]];

        let mut vertices = Vec::with_capacity(24);
        for i in 0..24 {
            vertices.push(Vertex {
                position: raw_pos[i],
                normal: face_normals[i / 4],
                uv: quad_uvs[i % 4],
            });
        }

        let mut indices = Vec::with_capacity(36);
        for face in 0..6u32 {
            let base = face * 4;
            indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }

        trace_log!(TraceChannel::Mesh, "Generated Procedural Box Mesh (24 interleaved vertices, 36 u16 indices)");
        Self::new("BoxPrimitive", vertices, indices)
    }

    pub fn create_sphere(radius: f32, latitude_bands: u32, longitude_bands: u32) -> Self {
        let lat_bands = latitude_bands.max(2);
        let lon_bands = longitude_bands.max(3);
        if latitude_bands < 2 || longitude_bands < 3 {
            Logger::warn(&format!(
                "create_sphere clamped degenerate bands ({}, {}) to ({}, {})",
                latitude_bands, longitude_bands, lat_bands, lon_bands
            ));
        }

        let vert_count = ((lat_bands + 1) * (lon_bands + 1)) as usize;
        let index_count = (lat_bands * lon_bands * 6) as usize;

        let mut vertices = Vec::with_capacity(vert_count);
        let mut indices = Vec::with_capacity(index_count);

        for lat in 0.. = lat_bands {
            let theta = (lat as f32) * PI / (lat_bands as f32);
            let (sin_theta, cos_theta) = theta.sin_cos();

            for lon in 0.. = lon_bands {
                let phi = (lon as f32) * 2.0 * PI / (lon_bands as f32);
                let (sin_phi, cos_phi) = phi.sin_cos();

                let nx = cos_phi * sin_theta;
                let ny = cos_theta;
                let nz = sin_phi * sin_theta;

                vertices.push(Vertex {
                    position: [nx * radius, ny * radius, nz * radius],
                    normal: [nx, ny, nz],
                    uv: [
                        1.0 - (lon as f32 / lon_bands as f32),
                        lat as f32 / lat_bands as f32,
                    ],
                });
            }
        }

        for lat in 0..lat_bands {
            for lon in 0..lon_bands {
                let first = lat * (lon_bands + 1) + lon;
                let second = first + lon_bands + 1;
                indices.extend_from_slice(&[first + 1, second, first, first + 1, second + 1, second]);
            }
        }

        trace_log!(
            TraceChannel::Mesh,
            "Generated Procedural Sphere Mesh ({} interleaved vertices, {} indices)",
            vertices.len(),
            indices.len()
        );
        Self::new("SpherePrimitive", vertices, indices)
    }
}

// ============================================================================
// 5. GRAPHICS DEVICE, SHADER CHUNKS, MATERIAL & RENDER BACKEND TRAIT
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum GraphicsBackend {
    GLES3,
    Vulkan,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum CullMode {
    None,
    Back,
    Front,
    FrontAndBack,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum BlendType {
    None = 0,
    Normal = 1,
    Additive = 2,
    Multiply = 3,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FogType {
    None,
    Linear,
    Exp,
    Exp2,
}

/// Potongan shader yang dioptimalkan untuk arsitektur ARM Mali Valhall (GLSL ES 3.00 mediump)
pub struct ShaderChunks;

impl ShaderChunks {
    pub fn get_chunk(name: &str) -> &'static str {
        match name {
            "fresnelSchlickPS" => "mediump vec3 getFresnel(mediump float cosTheta, mediump float gloss, mediump vec3 specularity) { mediump float x = 1.0 - max(cosTheta, 0.0); mediump float x2 = x * x; mediump float fresnel = x2 * x2 * x; return specularity + (max(vec3(gloss * gloss), specularity) - specularity) * fresnel; }",
            "fogExp2PS" => "mediump vec3 addFog(mediump vec3 color, highp float depth, mediump vec3 fogColor, mediump float density) { mediump float d = depth * density; mediump float f = clamp(exp2(-d * d * 1.442695), 0.0, 1.0); return mix(fogColor, color, f); }",
            "decodeRGBM" => "mediump vec3 decodeRGBM(mediump vec4 raw) { mediump vec3 color = (8.0 * raw.a) * raw.rgb; return color * color; }",
            "gamma2_0ApproxPS" => "mediump vec3 gammaCorrectOutput(mediump vec3 color) { return sqrt(max(color, vec3(0.0))); }",
            _ => "// Custom mobile shader chunk",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Shader {
    pub name: String,
    pub vertex_code: String,
    pub fragment_code: String,
    pub ready: bool,
}

impl Shader {
    pub fn new(name: &str, vs: &str, fs: &str) -> Self {
        trace_log!(TraceChannel::Shader, "Compiling Mobile Shader '{}'", name);
        Self {
            name: name.to_string(),
            vertex_code: vs.to_string(),
            fragment_code: fs.to_string(),
            ready: true,
        }
    }
}

#[derive(Debug, Clone)]
pub struct StandardMaterial {
    pub name: String,
    pub shader_name: String,
    pub diffuse: Color,
    pub metalness: f32,
    pub gloss: f32,
    pub clear_coat: f32,
    pub sheen: Color,
    pub iridescence: f32,
    pub diffuse_map: Option<Arc<Texture>>,
    pub normal_map: Option<Arc<Texture>>,
    pub cull: CullMode,
    pub blend_type: BlendType,
}

impl Default for StandardMaterial {
    fn default() -> Self {
        Self {
            name: "StandardMaterial".to_string(),
            shader_name: "StandardPBRMobile".to_string(),
            diffuse: Color::WHITE,
            metalness: 0.0,
            gloss: 0.5,
            clear_coat: 0.0,
            sheen: Color::BLACK,
            iridescence: 0.0,
            diffuse_map: None,
            normal_map: None,
            cull: CullMode::Back,
            blend_type: BlendType::None,
        }
    }
}

/// Informasi sumber cahaya aktif pertama pada scene untuk dikirim sebagai uniform ke backend GPU
#[derive(Debug, Clone, Copy)]
pub struct SceneLightUniform {
    pub direction_or_pos: Vec3,
    pub is_directional: bool,
    pub color: Color,
    pub intensity: f32,
    pub range: f32,
}

impl Default for SceneLightUniform {
    fn default() -> Self {
        Self {
            direction_or_pos: Vec3::new(0.4, 0.8, 0.5).normalized(),
            is_directional: true,
            color: Color::WHITE,
            intensity: 1.0,
            range: 20.0,
        }
    }
}

/// Trait jembatan antara Core Engine (culling, sorting, stats) dan Backend GPU (GLES3 / Vulkan)
pub trait RenderBackend {
    fn begin_pass(
        &mut self,
        clear_color: Option<Color>,
        cam_pos: Vec3,
        fov: f32,
        far_clip: f32,
        ambient_light: Color,
        primary_light: SceneLightUniform,
    );
    fn execute_draw(
        &mut self,
        mesh: &Mesh,
        material: &StandardMaterial,
        shader: &Shader,
        scene: &Scene,
        world_matrix: &Mat4,
    );
    fn end_pass(&mut self);
}

pub struct GraphicsDevice {
    pub backend: GraphicsBackend,
    pub width: u32,
    pub height: u32,
    pub samples: u32,
    pub afbc_enabled: bool,
    pub astc_supported: bool,
    pub supports_clustered_lighting: bool,
    pub draw_calls: u32,
    /// Menghitung transisi state dari sentinel awal (`None` -> `Some`) maupun antar draw call;
    /// minimal bernilai 3 pada frame dengan >= 1 draw call karena sentinel di-reset di `begin_render_pass`.
    pub state_changes: u32,
    pub culled_entities: u32,
    pub triangles_rendered: usize,
    active_shader: Option<String>,
    active_blend: Option<BlendType>,
    active_cull: Option<CullMode>,
}

impl GraphicsDevice {
    pub fn new(backend: GraphicsBackend, width: u32, height: u32) -> Self {
        let is_vulkan = backend == GraphicsBackend::Vulkan;
        Logger::info(&format!(
            "GraphicsDevice [{:?}] ({}x{}) | Mali-TBDR | AFBC: {} | ASTC: {} | MSAA: 2x",
            backend, width, height, true, true
        ));
        Self {
            backend,
            width,
            height,
            samples: 2,
            afbc_enabled: true,
            astc_supported: true,
            supports_clustered_lighting: is_vulkan,
            draw_calls: 0,
            state_changes: 0,
            culled_entities: 0,
            triangles_rendered: 0,
            active_shader: None,
            active_blend: None,
            active_cull: None,
        }
    }

    pub fn begin_render_pass(&mut self, clear_color: Option<Color>) {
        self.draw_calls = 0;
        self.state_changes = 0;
        self.culled_entities = 0;
        self.triangles_rendered = 0;
        self.active_shader = None;
        self.active_blend = None;
        self.active_cull = None;

        if let Some(color) = clear_color {
            trace_log!(
                TraceChannel::Graphics,
                "TBDR LoadOp::Clear RGBA({:.2}, {:.2}, {:.2}, {:.2}) | Depth/Stencil Tile Discard",
                color.r, color.g, color.b, color.a
            );
        } else {
            trace_log!(
                TraceChannel::Graphics,
                "TBDR LoadOp::DontCare (Skip Fullscreen Clear to Save Tile Bandwidth)"
            );
        }
    }

    pub fn record_draw_call(
        &mut self,
        mesh: &Mesh,
        material: &StandardMaterial,
        shader: &Shader,
        scene: &Scene,
        world_matrix: &Mat4,
    ) {
        self.draw_calls += 1;
        let tris = mesh.index_buffer.data.len() / 3;
        self.triangles_rendered += tris;

        let shader_changed = self.active_shader.as_deref() != Some(shader.name.as_str());
        if shader_changed {
            self.active_shader = Some(shader.name.clone());
            self.state_changes += 1;
        }

        let blend_changed = self.active_blend != Some(material.blend_type);
        if blend_changed {
            self.active_blend = Some(material.blend_type);
            self.state_changes += 1;
        }

        let cull_changed = self.active_cull != Some(material.cull);
        if cull_changed {
            self.active_cull = Some(material.cull);
            self.state_changes += 1;
        }

        let pos = world_matrix.get_translation();
        let idx_type = match mesh.index_buffer.data {
            IndexData::U16(_) => "U16",
            IndexData::U32(_) => "U32",
        };

        trace_log!(
            TraceChannel::Graphics,
            "DrawCall #{}: Mesh='{}' ({} tris, idx={}) @ ({:.2}, {:.2}, {:.2}) | Shader='{}' (bind={}) | Cull={:?} (bind={}) | Blend={:?} (bind={}) | Fog={:?}",
            self.draw_calls,
            mesh.name,
            tris,
            idx_type,
            pos.x,
            pos.y,
            pos.z,
            shader.name,
            shader_changed,
            material.cull,
            cull_changed,
            material.blend_type,
            blend_changed,
            scene.fog_type
        );
    }
}

// ============================================================================
// 6. INPUT DEVICES: KEYBOARD, MOUSE & GAMEPAD (Setara pc.Keyboard, pc.Mouse, pc.GamePads)
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum KeyCode {
    W,
    A,
    S,
    D,
    Space,
    Shift,
    Escape,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MouseButton {
    Left,
    Middle,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PadButton {
    Face1,
    Face2,
    LShoulder1,
    RShoulder1,
}

pub struct InputSystem {
    keys_down: HashSet<KeyCode>,
    mouse_buttons: HashSet<MouseButton>,
    pub mouse_pos: Vec2,
    pub mouse_delta: Vec2,
    pub wheel_delta: f32,
    pad_buttons: HashSet<PadButton>,
    pub pad_left_stick: Vec2,
}

impl Default for InputSystem {
    fn default() -> Self {
        Self::new()
    }
}

impl InputSystem {
    pub fn new() -> Self {
        Self {
            keys_down: HashSet::new(),
            mouse_buttons: HashSet::new(),
            mouse_pos: Vec2::ZERO,
            mouse_delta: Vec2::ZERO,
            wheel_delta: 0.0,
            pad_buttons: HashSet::new(),
            pad_left_stick: Vec2::ZERO,
        }
    }

    pub fn begin_frame(&mut self) {
        self.mouse_delta = Vec2::ZERO;
        self.wheel_delta = 0.0;
    }

    pub fn set_key(&mut self, key: KeyCode, pressed: bool) {
        if pressed {
            self.keys_down.insert(key);
        } else {
            self.keys_down.remove(&key);
        }
    }

    pub fn is_key_pressed(&self, key: KeyCode) -> bool {
        self.keys_down.contains(&key)
    }

    pub fn set_mouse_button(&mut self, btn: MouseButton, pressed: bool) {
        if pressed {
            self.mouse_buttons.insert(btn);
        } else {
            self.mouse_buttons.remove(&btn);
        }
    }

    pub fn is_mouse_pressed(&self, btn: MouseButton) -> bool {
        self.mouse_buttons.contains(&btn)
    }

    pub fn set_pad_button(&mut self, btn: PadButton, pressed: bool) {
        if pressed {
            self.pad_buttons.insert(btn);
        } else {
            self.pad_buttons.remove(&btn);
        }
    }

    pub fn is_pad_pressed(&self, btn: PadButton) -> bool {
        self.pad_buttons.contains(&btn)
    }
}

// ============================================================================
// 7. SPATIAL 3D AUDIO SYSTEM (Setara pc.SoundManager, pc.Sound, pc.SoundInstance3d)
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum DistanceModel {
    Linear,
    Inverse,
    Exponential,
}

#[derive(Debug, Clone)]
pub struct SoundAsset {
    pub name: String,
    pub duration: f32,
}

#[derive(Debug, Clone)]
pub struct SoundInstance3D {
    pub sound: SoundAsset,
    pub position: Vec3,
    pub volume: f32,
    pub pitch: f32,
    pub loop_sound: bool,
    pub min_distance: f32,
    pub max_distance: f32,
    pub roll_off_factor: f32,
    pub distance_model: DistanceModel,
    pub elapsed_time: f32,
    pub is_playing: bool,
}

impl SoundInstance3D {
    pub fn new(sound: SoundAsset, position: Vec3) -> Self {
        Self {
            sound,
            position,
            volume: 1.0,
            pitch: 1.0,
            loop_sound: false,
            min_distance: 1.0,
            max_distance: 100.0,
            roll_off_factor: 1.0,
            distance_model: DistanceModel::Inverse,
            elapsed_time: 0.0,
            is_playing: true,
        }
    }

    pub fn compute_attenuated_volume(&self, listener_pos: Vec3, master_volume: f32) -> f32 {
        if !self.is_playing {
            return 0.0;
        }
        let safe_min = self.min_distance.max(f32::EPSILON);
        let safe_max = self.max_distance.max(safe_min + f32::EPSILON);
        let dist = self.position.distance(&listener_pos);

        let gain = if dist <= safe_min {
            1.0
        } else if dist >= safe_max {
            0.0
        } else {
            match self.distance_model {
                DistanceModel::Linear => {
                    1.0 - self.roll_off_factor * (dist - safe_min) / (safe_max - safe_min)
                }
                DistanceModel::Inverse => {
                    safe_min / (safe_min + self.roll_off_factor * (dist - safe_min))
                }
                DistanceModel::Exponential => {
                    (dist / safe_min).powf(-self.roll_off_factor)
                }
            }
        };
        (self.volume * gain.clamp(0.0, 1.0) * master_volume).clamp(0.0, 1.0)
    }
}

pub struct SoundManager {
    pub master_volume: f32,
    pub listener_position: Vec3,
    pub active_sounds: Vec<SoundInstance3D>,
}

impl Default for SoundManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SoundManager {
    pub fn new() -> Self {
        Self {
            master_volume: 1.0,
            listener_position: Vec3::ZERO,
            active_sounds: Vec::new(),
        }
    }

    pub fn play_sound_3d(&mut self, sound: SoundAsset, position: Vec3, loop_sound: bool) {
        trace_log!(
            TraceChannel::Audio,
            "Playing 3D Sound '{}' at ({:.1}, {:.1}, {:.1}) [loop={}]",
            sound.name, position.x, position.y, position.z, loop_sound
        );
        let mut inst = SoundInstance3D::new(sound, position);
        inst.loop_sound = loop_sound;
        self.active_sounds.push(inst);
    }

    pub fn update(&mut self, dt: f32) {
        for inst in &mut self.active_sounds {
            if !inst.is_playing {
                continue;
            }
            if inst.pitch > 0.0 {
                inst.elapsed_time += dt * inst.pitch;
            }
            if inst.sound.duration > 0.0 && inst.elapsed_time >= inst.sound.duration {
                if inst.loop_sound {
                    inst.elapsed_time %= inst.sound.duration;
                } else {
                    inst.is_playing = false;
                    trace_log!(TraceChannel::Audio, "3D Audio '{}' finished", inst.sound.name);
                    continue;
                }
            }

            let effective_vol = inst.compute_attenuated_volume(self.listener_position, self.master_volume);
            trace_log!(
                TraceChannel::Audio,
                "3D Audio '{}' ({:.2}s/{:.2}s) | Effective Volume: {:.2}",
                inst.sound.name, inst.elapsed_time, inst.sound.duration, effective_vol
            );
        }
        self.active_sounds.retain(|s| s.is_playing);
    }
}

// ============================================================================
// 8. SCENE GRAPH, COMPONENTS & APPLICATION RUNTIME (pc.Entity, pc.Scene, pc.Application)
// ============================================================================
#[derive(Debug, Clone)]
pub struct CameraComponent {
    pub fov: f32,
    pub far_clip: f32,
    pub clear_color: Option<Color>,
}

impl Default for CameraComponent {
    fn default() -> Self {
        Self {
            fov: 45.0,
            far_clip: 100.0,
            clear_color: Some(Color::new(0.08, 0.1, 0.14, 1.0)),
        }
    }
}

#[derive(Debug, Clone)]
pub struct RenderComponent {
    pub mesh: Arc<Mesh>,
    pub material: StandardMaterial,
    pub cast_shadows: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LightType {
    Directional,
    Omni,
    Spot,
}

#[derive(Debug, Clone)]
pub struct LightComponent {
    pub light_type: LightType,
    pub color: Color,
    pub intensity: f32,
    pub range: f32,
    pub cast_shadows: bool,
}

pub struct Scene {
    pub ambient_light: Color,
    pub fog_type: FogType,
    pub fog_color: Color,
    pub fog_density: f32,
    pub skybox_intensity: f32,
}

impl Default for Scene {
    fn default() -> Self {
        Self {
            ambient_light: Color::new(0.2, 0.2, 0.25, 1.0),
            fog_type: FogType::None,
            fog_color: Color::BLACK,
            fog_density: 0.01,
            skybox_intensity: 1.0,
        }
    }
}

pub struct Entity {
    pub id: u64,
    pub name: String,
    pub position: Vec3,
    pub rotation: Quat,
    pub scale: Vec3,
    pub enabled: bool,
    pub camera: Option<CameraComponent>,
    pub render: Option<RenderComponent>,
    pub light: Option<LightComponent>,
}

impl Entity {
    pub fn new(id: u64, name: &str) -> Self {
        Self {
            id,
            name: name.to_string(),
            position: Vec3::ZERO,
            rotation: Quat::IDENTITY,
            scale: Vec3::ONE,
            enabled: true,
            camera: None,
            render: None,
            light: None,
        }
    }

    pub fn translate(&mut self, dx: f32, dy: f32, dz: f32) {
        let local_delta = Vec3::new(dx, dy, dz);
        let world_delta = self.rotation.transform_vector(local_delta);
        self.position.x += world_delta.x;
        self.position.y += world_delta.y;
        self.position.z += world_delta.z;
    }

    pub fn translate_world(&mut self, dx: f32, dy: f32, dz: f32) {
        self.position.x += dx;
        self.position.y += dy;
        self.position.z += dz;
    }

    pub fn get_world_transform(&self) -> Mat4 {
        Mat4::set_trs(self.position, self.rotation, self.scale)
    }
}

pub struct Application {
    pub graphics_device: GraphicsDevice,
    pub input: InputSystem,
    pub sound_manager: SoundManager,
    pub scene: Scene,
    pub events: EventHandler,
    pub shaders: HashMap<String,
    Shader>,
    pub entities: Vec<Entity>,
    render_queue: Vec<(usize, f32)>,
    next_entity_id: u64,
    pub time: f32,
}

impl Application {
    pub fn new(backend: GraphicsBackend, width: u32, height: u32) -> Self {
        let mut app = Self {
            graphics_device: GraphicsDevice::new(backend, width, height),
            input: InputSystem::new(),
            sound_manager: SoundManager::new(),
            scene: Scene::default(),
            events: EventHandler::new(),
            shaders: HashMap::new(),
            entities: Vec::new(),
            render_queue: Vec::with_capacity(64),
            next_entity_id: 1,
            time: 0.0,
        };
        // Mobile PBR Shader (#version 300 es) dengan matrix_normal, tekstur diffuse (ASTC/RGBA),
        // highp specular (anti FP16 banding), ambient_light tint, omni attenuation, & dynamic scene fog.
        let vs = r#"#version 300 es
        layout(location = 0) in highp vec3 vertex_position;
        layout(location = 1) in mediump vec3 vertex_normal;
        layout(location = 2) in mediump vec2 vertex_uv;

        uniform highp mat4 matrix_mvp;
        uniform highp mat4 matrix_model;
        uniform mediump mat3 matrix_normal;
        out mediump vec3 v_normal;
        out highp vec3 v_worldPos;
        out mediump vec2 v_uv;

        void main() {
        v_normal = matrix_normal * vertex_normal;
        v_uv = vertex_uv;
        highp vec4 wp = matrix_model * vec4(vertex_position, 1.0);
        v_worldPos = wp.xyz;
        gl_Position = matrix_mvp * vec4(vertex_position, 1.0);
        }"#;

        let fs = format!(
            "#version 300 es\nprecision mediump float;\nin mediump vec3 v_normal;\nin highp vec3 v_worldPos;\nin mediump vec2 v_uv;\nuniform mediump vec4 u_diffuseColor;\nuniform sampler2D u_diffuseMap;\nuniform mediump float u_hasDiffuseMap;\nuniform mediump float u_metalness;\nuniform mediump float u_gloss;\nuniform highp vec3 u_cameraPos;\nuniform mediump vec3 u_ambientColor;\nuniform highp vec3 u_lightPosOrDir;\nuniform mediump vec3 u_lightColor;\nuniform mediump float u_lightIsDir;\nuniform highp float u_lightRange;\nuniform mediump vec3 u_fogColor;\nuniform mediump float u_fogDensity;\nuniform mediump float u_fogType;\nout mediump vec4 fragColor;\n{}\n{}\nvoid main() {{\n    mediump vec4 albedo = u_diffuseColor;\n    if (u_hasDiffuseMap > 0.5) {{\n        albedo *= texture(u_diffuseMap, v_uv);\n    }}\n    mediump vec3 N = normalize(v_normal);\n    mediump vec3 V = normalize(u_cameraPos - v_worldPos);\n    highp vec3 toLight = u_lightPosOrDir - v_worldPos;\n    highp float lightDist = length(toLight);\n    mediump vec3 L = u_lightIsDir > 0.5 ? normalize(u_lightPosOrDir) : normalize(toLight);\n    mediump float atten = u_lightIsDir > 0.5 ? 1.0 : float(1.0 / (1.0 + (lightDist * lightDist) / max(u_lightRange * u_lightRange, 0.001)));\n    mediump vec3 H = normalize(L + V);\n    mediump float ndotl = max(dot(N, L), 0.0);\n    highp float ndoth = max(dot(N, H), 0.0);\n    mediump float vdoth = max(dot(V, H), 0.0);\n    mediump vec3 f0 = mix(vec3(0.04), albedo.rgb, u_metalness);\n    mediump vec3 fresnel = getFresnel(vdoth, u_gloss, f0);\n    highp float shininess = mix(8.0, 128.0, u_gloss);\n    highp float specPow = pow(ndoth, shininess);\n    mediump vec3 radiance = u_lightColor * atten;\n    mediump vec3 specular = fresnel * specPow * radiance;\n    mediump vec3 baseDiffuse = albedo.rgb * radiance * (1.0 - u_metalness * 0.85) * ndotl;\n    mediump vec3 ambientTerm = u_ambientColor * (albedo.rgb * (1.0 - u_metalness * 0.7) + f0 * 0.65);\n    mediump vec3 lit = ambientTerm + baseDiffuse + specular;\n    if (u_fogType > 0.5) {{\n        highp float dist = length(u_cameraPos - v_worldPos);\n        mediump float fogFactor = 1.0;\n        if (u_fogType < 1.5) {{\n            fogFactor = clamp(1.0 - dist * u_fogDensity, 0.0, 1.0);\n        }} else if (u_fogType < 2.5) {{\n            fogFactor = clamp(exp(-dist * u_fogDensity), 0.0, 1.0);\n        }} else {{\n            mediump float d = dist * u_fogDensity;\n            fogFactor = clamp(exp2(-d * d * 1.442695), 0.0, 1.0);\n        }}\n        lit = mix(u_fogColor, lit, fogFactor);\n    }}\n    fragColor = vec4(min(gammaCorrectOutput(lit), vec3(1.0)), albedo.a);\n}}",
            ShaderChunks::get_chunk("fresnelSchlickPS"),
            ShaderChunks::get_chunk("gamma2_0ApproxPS")
        );
        let pbr_shader = Shader::new("StandardPBRMobile", vs, &fs);
        app.shaders.insert(pbr_shader.name.clone(), pbr_shader);

        // FallbackUnlit shader (magenta) dalam GLSL ES 3.00
        let fallback_vs = r#"#version 300 es
        layout(location = 0) in highp vec3 vertex_position;
        uniform highp mat4 matrix_mvp;
        void main() {
        gl_Position = matrix_mvp * vec4(vertex_position, 1.0);
        }"#;
        let fallback_fs = r#"#version 300 es
        precision mediump float;
        out mediump vec4 fragColor;
        void main() {
        fragColor = vec4(1.0, 0.0, 1.0, 1.0);
        }"#;
        let fallback_shader = Shader::new("FallbackUnlit", fallback_vs, fallback_fs);
        app.shaders.insert(fallback_shader.name.clone(), fallback_shader);

        app
    }

    pub fn create_entity(&mut self, name: &str) -> Entity {
        let id = self.next_entity_id;
        self.next_entity_id += 1;
        Entity::new(id, name)
    }

    pub fn add_entity(&mut self, entity: Entity) {
        trace_log!(
            TraceChannel::Scene,
            "Entity '{}' (ID: {}) added to Scene",
            entity.name, entity.id
        );
        self.entities.push(entity);
    }

    pub fn update(&mut self, dt: f32) {
        self.input.begin_frame();
        self.time += dt;
        self.events.fire("update", &format!("dt={:.4}", dt));

        let mut active_listener_pos = Vec3::ZERO;
        let mut listener_found = false;

        for entity in &self.entities {
            if !entity.enabled {
                continue;
            }

            if entity.camera.is_some() && !listener_found {
                active_listener_pos = entity.position;
                listener_found = true;
                break;
            }
        }

        self.sound_manager.listener_position = active_listener_pos;
        self.sound_manager.update(dt);
    }

    /// Menjalankan seluruh pipeline rendering (culling, sorting, stats) ke backend GPU mana pun
    pub fn render_with<B: RenderBackend>(&mut self, backend: &mut B) {
        self.events.fire("prerender", "");

        let active_cam = self
        .entities
        .iter()
        .find(|e| e.enabled && e.camera.is_some())
        .map(|e| (e.position, e.camera.as_ref().unwrap()));

        let (cam_pos, fov, far_clip, clear_color) = match active_cam {
            Some((pos, cam)) => (pos, cam.fov, cam.far_clip, cam.clear_color),
            None => (Vec3::new(0.0, 0.0, 5.0), 45.0, 100.0, Some(Color::BLACK)),
        };

        let primary_light = self
        .entities
        .iter()
        .find(|e| e.enabled && e.light.is_some())
        .map(|e| {
            let l = e.light.as_ref().unwrap();
            let is_dir = l.light_type == LightType::Directional;
            let dir_or_pos = if is_dir {
                e.rotation.transform_vector(Vec3::new(0.4, 0.8, 0.5)).normalized()
            } else {
                e.position
            };
            SceneLightUniform {
                direction_or_pos: dir_or_pos,
                is_directional: is_dir,
                color: l.color,
                intensity: l.intensity,
                range: l.range.max(0.01),
            }
        })
        .unwrap_or_default();

        self.graphics_device.begin_render_pass(clear_color);
        backend.begin_pass(
            clear_color,
            cam_pos,
            fov,
            far_clip,
            self.scene.ambient_light,
            primary_light,
        );

        self.render_queue.clear();
        for (idx, entity) in self.entities.iter().enumerate() {
            if !entity.enabled {
                continue;
            }
            if let Some(render_comp) = &entity.render {
                if render_comp.material.cull == CullMode::FrontAndBack {
                    self.graphics_device.culled_entities += 1;
                    continue;
                }
                let world_radius = render_comp.mesh.world_bounding_radius(entity.scale);
                let dist_sq = entity.position.distance_squared(&cam_pos);
                let max_dist = far_clip + world_radius;
                if dist_sq <= max_dist * max_dist {
                    self.render_queue.push((idx, dist_sq));
                } else {
                    self.graphics_device.culled_entities += 1;
                }
            }
        }

        let entities_ref = &self.entities;
        self.render_queue.sort_by(|&(idx_a, dist_sq_a), &(idx_b, dist_sq_b)| {
            let mat_a = &entities_ref[idx_a].render.as_ref().unwrap().material;
            let mat_b = &entities_ref[idx_b].render.as_ref().unwrap().material;
            mat_a
            .blend_type
            .cmp(&mat_b.blend_type)
            .then_with( || mat_a.shader_name.cmp(&mat_b.shader_name))
            .then_with( || {
                if mat_a.blend_type != BlendType::None {
                    dist_sq_b
                    .partial_cmp(&dist_sq_a)
                    .unwrap_or(std::cmp::Ordering::Equal)
                } else {
                    std::cmp::Ordering::Equal
                }
            })
        });

        let fallback_shader = self
        .shaders
        .get("FallbackUnlit")
        .expect("FallbackUnlit shader must exist");

        for &(idx, _) in &self.render_queue {
            let entity = &self.entities[idx];
            if let Some(render_comp) = &entity.render {
                let world_mat = entity.get_world_transform();
                let shader = self
                .shaders
                .get(&render_comp.material.shader_name)
                .unwrap_or(fallback_shader);
                self.graphics_device.record_draw_call(
                    &render_comp.mesh,
                    &render_comp.material,
                    shader,
                    &self.scene,
                    &world_mat,
                );
                backend.execute_draw(
                    &render_comp.mesh,
                    &render_comp.material,
                    shader,
                    &self.scene,
                    &world_mat,
                );
            }
        }

        backend.end_pass();

        self.events.fire(
            "postrender",
            &format!(
                "draw_calls={}, state_changes={}, culled={}, triangles={}",
                self.graphics_device.draw_calls,
                self.graphics_device.state_changes,
                self.graphics_device.culled_entities,
                self.graphics_device.triangles_rendered
            ),
        );
    }

    pub fn render(&mut self) {
        struct NullBackend;
        impl RenderBackend for NullBackend {
            fn begin_pass(&mut self, _: Option<Color>, _: Vec3, _: f32, _: f32, _: Color, _: SceneLightUniform) {}
            fn execute_draw(&mut self, _: &Mesh, _: &StandardMaterial, _: &Shader, _: &Scene, _: &Mat4) {}
            fn end_pass(&mut self) {}
        }
        let mut null_backend = NullBackend;
        self.render_with(&mut null_backend);
    }
}

// ============================================================================
// 9. ENGINE SIMULATION ENTRY POINT
// ============================================================================
#[allow(dead_code)]
fn main() {
    let mut app = Application::new(GraphicsBackend::Vulkan, 1920, 1080);
    app.scene.fog_type = FogType::Exp2;

    let token = app.events.on("postrender", |stats| {
        Logger::info(&format!("Render Pass Complete -> {}", stats));
    });

    // Kamera ditempatkan di +Z menghadap ke origin (0, 0, 0)
    let mut camera = app.create_entity("MainCamera");
    camera.position = Vec3::new(0.0, 2.0, 5.0);
    camera.camera = Some(CameraComponent::default());
    app.add_entity(camera);

    let mut point_light = app.create_entity("ClusteredOmniLight");
    point_light.position = Vec3::new(2.0, 4.0, 3.0);
    point_light.light = Some(LightComponent {
        light_type: LightType::Omni,
        color: Color::new(1.0, 0.9, 0.7, 1.0),
        intensity: 1.5,
        range: 15.0,
        cast_shadows: true,
    });
    app.add_entity(point_light);

    let shared_car_albedo = Arc::new(Texture::new(
        "CarAlbedo_ASTC",
        1024,
        1024,
        PixelFormat::Astc4x4Rgba,
    ));

    let shared_sphere_mesh = Arc::new(Mesh::create_sphere(1.0, 16, 16));
    let mut sphere_entity = app.create_entity("CarPaintSphere");
    sphere_entity.position = Vec3::new(0.0, 0.0, 0.0);
    sphere_entity.rotation = Quat::from_euler_angles(0.0, 90.0, 0.0);
    sphere_entity.render = Some(RenderComponent {
        mesh: Arc::clone(&shared_sphere_mesh),
        material: StandardMaterial {
            name: "ClearCoatRed".to_string(),
            diffuse: Color::RED,
            metalness: 0.9,
            gloss: 0.95,
            clear_coat: 1.0,
            diffuse_map: Some(Arc::clone(&shared_car_albedo)),
            ..Default::default()
        },
        cast_shadows: true,
    });
    app.add_entity(sphere_entity);

    let mut distant_box = app.create_entity("FarCulledBox");
    distant_box.position = Vec3::new(0.0, 0.0, 500.0);
    distant_box.render = Some(RenderComponent {
        mesh: Arc::new(Mesh::create_box(Vec3::ONE)),
        material: StandardMaterial::default(),
        cast_shadows: false,
    });
    app.add_entity(distant_box);

    app.sound_manager.play_sound_3d(
        SoundAsset {
            name: "EngineHum.ogg".to_string(),
            duration: 12.0,
        },
        Vec3::new(0.0, 0.0, 0.0),
        true,
    );

    app.input.set_key(KeyCode::W, true);

    let dt = 1.0 / 60.0;
    for frame in 1.. = 2 {
        println!("\n================ FRAME {} ================", frame);
        app.update(dt);
        app.render();
    }

    app.events.off("postrender", token);
}