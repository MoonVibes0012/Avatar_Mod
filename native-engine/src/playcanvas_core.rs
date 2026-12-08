use std::collections::{HashMap, HashSet};
use std::f32::consts::PI;
use std::sync::Arc;

// ============================================================================
// 1. LOGGING, TRACING & DIAGNOSTICS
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

// ============================================================================
// 2. EVENT SYSTEM
// ============================================================================
pub type ListenerId = usize;
type EventCallback = Box<dyn Fn(&str)>;

pub struct EventHandler {
    callbacks: HashMap<String, Vec<(ListenerId, EventCallback)>>,
    next_id: ListenerId,
}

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
}

// ============================================================================
// 3. MATH & COLOR LIBRARY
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
        if len > f32::EPSILON { let inv_len = 1.0 / len; self.x *= inv_len; self.y *= inv_len; self.z *= inv_len; }
        self
    }
    #[inline] pub fn normalized(&self) -> Self { let mut v = *self; v.normalize(); v }
    pub fn lerp(a: &Self, b: &Self, t: f32) -> Self { Self { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t } }
}

#[derive(Debug, Clone, Copy)]
pub struct BoundingBox { pub center: Vec3, pub half_extents: Vec3 }

impl BoundingBox {
    pub fn new(center: Vec3, half_extents: Vec3) -> Self { Self { center, half_extents } }
    pub fn compute_from_vertices(vertices: &[Vertex]) -> (Self, f32) {
        if vertices.is_empty() { return (Self::new(Vec3::ZERO, Vec3::ZERO), 0.0); }
        let mut min = Vec3::new(f32::MAX, f32::MAX, f32::MAX);
        let mut max = Vec3::new(f32::MIN, f32::MIN, f32::MIN);
        for v in vertices {
            min.x = min.x.min(v.position[0]); min.y = min.y.min(v.position[1]); min.z = min.z.min(v.position[2]);
            max.x = max.x.max(v.position[0]); max.y = max.y.max(v.position[1]); max.z = max.z.max(v.position[2]);
        }
        let center = Vec3::new((min.x + max.x) * 0.5, (min.y + max.y) * 0.5, (min.z + max.z) * 0.5);
        let half_extents = Vec3::new((max.x - min.x) * 0.5, (max.y - min.y) * 0.5, (max.z - min.z) * 0.5);
        let mut max_radius_sq = 0.0f32;
        for v in vertices {
            let dx = v.position[0] - center.x; let dy = v.position[1] - center.y; let dz = v.position[2] - center.z;
            max_radius_sq = max_radius_sq.max(dx * dx + dy * dy + dz * dz);
        }
        (Self { center, half_extents }, max_radius_sq.sqrt())
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Quat { pub x: f32, pub y: f32, pub z: f32, pub w: f32 }

impl Quat {
    pub const IDENTITY: Self = Self { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };
    pub fn from_euler_angles(ex: f32, ey: f32, ez: f32) -> Self {
        let deg_to_rad = PI / 180.0;
        let x = ex * deg_to_rad * 0.5; let y = ey * deg_to_rad * 0.5; let z = ez * deg_to_rad * 0.5;
        let (sx, cx) = x.sin_cos(); let (sy, cy) = y.sin_cos(); let (sz, cz) = z.sin_cos();
        Self { x: sx * cy * cz - cx * sy * sz, y: cx * sy * cz + sx * cy * sz, z: cx * cy * sz - sx * sy * cz, w: cx * cy * cz + sx * sy * sz }
    }
    pub fn transform_vector(&self, v: Vec3) -> Vec3 {
        let qv = Vec3::new(self.x, self.y, self.z);
        let tx = 2.0 * (qv.y * v.z - qv.z * v.y); let ty = 2.0 * (qv.z * v.x - qv.x * v.z); let tz = 2.0 * (qv.x * v.y - qv.y * v.x);
        Vec3::new(v.x + self.w * tx + (qv.y * tz - qv.z * ty), v.y + self.w * ty + (qv.z * tx - qv.x * tz), v.z + self.w * tz + (qv.x * ty - qv.y * tx))
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat4 { pub data: [f32; 16] }

impl Mat4 {
    pub const IDENTITY: Self = Self { data: [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0] };
    pub fn set_trs(t: Vec3, r: Quat, s: Vec3) -> Self {
        let x2 = r.x + r.x; let y2 = r.y + r.y; let z2 = r.z + r.z;
        let xx = r.x * x2; let xy = r.x * y2; let xz = r.x * z2;
        let yy = r.y * y2; let yz = r.y * z2; let zz = r.z * z2;
        let wx = r.w * x2; let wy = r.w * y2; let wz = r.w * z2;
        Self { data: [
            (1.0 - (yy + zz)) * s.x, (xy + wz) * s.x, (xz - wy) * s.x, 0.0,
            (xy - wz) * s.y, (1.0 - (xx + zz)) * s.y, (yz + wx) * s.y, 0.0,
            (xz + wy) * s.z, (yz - wx) * s.z, (1.0 - (xx + yy)) * s.z, 0.0,
            t.x, t.y, t.z, 1.0,
        ]}
    }
    pub fn normal_matrix_3x3(&self) -> [f32; 9] {
        let a00 = self.data[0]; let a01 = self.data[1]; let a02 = self.data[2];
        let a10 = self.data[4]; let a11 = self.data[5]; let a12 = self.data[6];
        let a20 = self.data[8]; let a21 = self.data[9]; let a22 = self.data[10];
        let b01 = a22 * a11 - a12 * a21; let b11 = -a22 * a10 + a12 * a20; let b21 = a21 * a10 - a11 * a20;
        let det = a00 * b01 + a01 * b11 + a02 * b21;
        if det.abs() < 1e-8 { return [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]; }
        let inv_det = 1.0 / det;
        [ b01 * inv_det, b11 * inv_det, b21 * inv_det, (-a22 * a01 + a02 * a21) * inv_det, (a22 * a00 - a02 * a20) * inv_det, (-a21 * a00 + a01 * a20) * inv_det, (a12 * a01 - a02 * a11) * inv_det, (-a12 * a00 + a02 * a10) * inv_det, (a11 * a00 - a01 * a10) * inv_det ]
    }
    pub fn look_at(eye: Vec3, target: Vec3, up: Vec3) -> Self {
        let f = target.sub(&eye).normalized();
        let safe_up = if f.cross(&up).length() < 1e-6 { Vec3::new(0.0, 0.0, 1.0) } else { up };
        let s = f.cross(&safe_up).normalized(); let u = s.cross(&f);
        Self { data: [ s.x, u.x, -f.x, 0.0, s.y, u.y, -f.y, 0.0, s.z, u.z, -f.z, 0.0, -s.dot(&eye), -u.dot(&eye), f.dot(&eye), 1.0 ] }
    }
    pub fn get_translation(&self) -> Vec3 { Vec3::new(self.data[12], self.data[13], self.data[14]) }
}

// Tambahan fungsi matriks yang sempat hilang
pub fn mat4_mul(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [0.0; 16];
    for col in 0..4 {
        for row in 0..4 {
            out[col * 4 + row] =
                a.data[0 * 4 + row] * b.data[col * 4 + 0] +
                a.data[1 * 4 + row] * b.data[col * 4 + 1] +
                a.data[2 * 4 + row] * b.data[col * 4 + 2] +
                a.data[3 * 4 + row] * b.data[col * 4 + 3];
        }
    }
    Mat4 { data: out }
}

pub fn mat4_perspective_gl(fov_deg: f32, aspect: f32, near: f32, far: f32) -> Mat4 {
    let fov_rad = fov_deg * PI / 180.0;
    let f = 1.0 / (fov_rad * 0.5).tan();
    Mat4 {
        data: [
            f / aspect, 0.0, 0.0, 0.0,
            0.0, f, 0.0, 0.0,
            0.0, 0.0, (far + near) / (near - far), -1.0,
            0.0, 0.0, (2.0 * far * near) / (near - far), 0.0,
        ],
    }
}

// ============================================================================
// 4. BUFFERS, TEXTURES & MESH PRIMITIVES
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
    pub fn with_compressed_data(name: &str, width: u32, height: u32, format: PixelFormat, mip_count: u32, data: Vec<u8>) -> Self {
        let mips = mip_count.max(1);
        Self { name: name.to_string(), width, height, format, mip_count: mips, cubemap: false, sampler: SamplerState::default(), data }
    }
}

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vertex { pub position: [f32; 3], pub normal: [f32; 3], pub uv: [f32; 2] }

#[derive(Debug, Clone)] pub struct VertexBuffer { pub usage: BufferUsage, pub vertices: Vec<Vertex> }
impl VertexBuffer { #[inline] pub fn num_vertices(&self) -> usize { self.vertices.len() } }

#[derive(Debug, Clone)] pub enum IndexData { U16(Vec<u16>), U32(Vec<u32>) }
impl IndexData {
    #[inline] pub fn len(&self) -> usize { match self { IndexData::U16(v) => v.len(), IndexData::U32(v) => v.len() } }
    #[inline] pub fn is_empty(&self) -> bool { self.len() == 0 }
}

#[derive(Debug, Clone)] pub struct IndexBuffer { pub data: IndexData, pub usage: BufferUsage }

#[derive(Debug, Clone)]
pub struct Mesh { pub name: String, pub vertex_buffer: VertexBuffer, pub index_buffer: IndexBuffer, pub aabb: BoundingBox, pub bounding_radius: f32 }

impl Mesh {
    pub fn new(name: &str, vertices: Vec<Vertex>, indices_u32: Vec<u32>) -> Self {
        let (aabb, bounding_radius) = BoundingBox::compute_from_vertices(&vertices);
        let max_idx = indices_u32.iter().copied().max().unwrap_or(0);
        let index_data = if max_idx <= u16::MAX as u32 { IndexData::U16(indices_u32.into_iter().map(|i| i as u16).collect()) } else { IndexData::U32(indices_u32) };
        Self { name: name.to_string(), vertex_buffer: VertexBuffer { usage: BufferUsage::Static, vertices }, index_buffer: IndexBuffer { data: index_data, usage: BufferUsage::Static }, aabb, bounding_radius }
    }
    #[inline] pub fn world_bounding_radius(&self, scale: Vec3) -> f32 { let max_scale = scale.x.abs().max(scale.y.abs()).max(scale.z.abs()); self.bounding_radius * max_scale }
    pub fn create_box(half_extents: Vec3) -> Self {
        let x = half_extents.x; let y = half_extents.y; let z = half_extents.z;
        let raw_pos = [
            [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z], [x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z],
            [-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z], [-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z],
            [x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z], [-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]
        ];
        let face_normals = [[0.0, 0.0, 1.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0], [0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [-1.0, 0.0, 0.0]];
        let quad_uvs = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
        let mut vertices = Vec::with_capacity(24);
        for i in 0..24 { vertices.push(Vertex { position: raw_pos[i], normal: face_normals[i / 4], uv: quad_uvs[i % 4] }); }
        let mut indices = Vec::with_capacity(36);
        for face in 0..6u32 { let base = face * 4; indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]); }
        Self::new("BoxPrimitive", vertices, indices)
    }
    pub fn create_sphere(radius: f32, latitude_bands: u32, longitude_bands: u32) -> Self {
        let lat_bands = latitude_bands.max(2); let lon_bands = longitude_bands.max(3);
        let vert_count = ((lat_bands + 1) * (lon_bands + 1)) as usize;
        let index_count = (lat_bands * lon_bands * 6) as usize;
        let mut vertices = Vec::with_capacity(vert_count); let mut indices = Vec::with_capacity(index_count);
        
        // PERBAIKAN ERROR SYNTAX: Menghapus spasi pada 0..=lat_bands
        for lat in 0..=lat_bands {
            let theta = (lat as f32) * PI / (lat_bands as f32);
            let (sin_theta, cos_theta) = theta.sin_cos();
            for lon in 0..=lon_bands {
                let phi = (lon as f32) * 2.0 * PI / (lon_bands as f32);
                let (sin_phi, cos_phi) = phi.sin_cos();
                let nx = cos_phi * sin_theta; let ny = cos_theta; let nz = sin_phi * sin_theta;
                vertices.push(Vertex { position: [nx * radius, ny * radius, nz * radius], normal: [nx, ny, nz], uv: [1.0 - (lon as f32 / lon_bands as f32), lat as f32 / lat_bands as f32] });
            }
        }
        for lat in 0..lat_bands {
            for lon in 0..lon_bands {
                let first = lat * (lon_bands + 1) + lon; let second = first + lon_bands + 1;
                indices.extend_from_slice(&[first + 1, second, first, first + 1, second + 1, second]);
            }
        }
        Self::new("SpherePrimitive", vertices, indices)
    }
}

// ============================================================================
// 5. GRAPHICS DEVICE, SHADER CHUNKS & MATERIAL
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)] pub enum GraphicsBackend { GLES3, Vulkan }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum CullMode { None, Back, Front, FrontAndBack }
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)] pub enum BlendType { None = 0, Normal = 1, Additive = 2, Multiply = 3 }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum FogType { None, Linear, Exp, Exp2 }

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
pub struct Shader { pub name: String, pub vertex_code: String, pub fragment_code: String, pub ready: bool }
impl Shader { pub fn new(name: &str, vs: &str, fs: &str) -> Self { Self { name: name.to_string(), vertex_code: vs.to_string(), fragment_code: fs.to_string(), ready: true } } }

#[derive(Debug, Clone)]
pub struct StandardMaterial {
    pub name: String, pub shader_name: String, pub diffuse: Color, pub metalness: f32, pub gloss: f32, pub clear_coat: f32, pub sheen: Color, pub iridescence: f32, pub diffuse_map: Option<Arc<Texture>>, pub normal_map: Option<Arc<Texture>>, pub cull: CullMode, pub blend_type: BlendType
}
impl Default for StandardMaterial {
    fn default() -> Self {
        Self { name: "StandardMaterial".to_string(), shader_name: "StandardPBRMobile".to_string(), diffuse: Color::WHITE, metalness: 0.0, gloss: 0.5, clear_coat: 0.0, sheen: Color::BLACK, iridescence: 0.0, diffuse_map: None, normal_map: None, cull: CullMode::Back, blend_type: BlendType::None }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SceneLightUniform { pub direction_or_pos: Vec3, pub is_directional: bool, pub color: Color, pub intensity: f32, pub range: f32 }
impl Default for SceneLightUniform { fn default() -> Self { Self { direction_or_pos: Vec3::new(0.4, 0.8, 0.5).normalized(), is_directional: true, color: Color::WHITE, intensity: 1.0, range: 20.0 } } }

pub trait RenderBackend {
    fn begin_pass(&mut self, clear_color: Option<Color>, cam_pos: Vec3, fov: f32, far_clip: f32, ambient_light: Color, primary_light: SceneLightUniform);
    fn execute_draw(&mut self, mesh: &Mesh, material: &StandardMaterial, shader: &Shader, scene: &Scene, world_matrix: &Mat4);
    fn end_pass(&mut self);
}

pub struct GraphicsDevice {
    pub backend: GraphicsBackend, pub width: u32, pub height: u32, pub samples: u32, pub afbc_enabled: bool, pub astc_supported: bool, pub supports_clustered_lighting: bool, pub draw_calls: u32, pub state_changes: u32, pub culled_entities: u32, pub triangles_rendered: usize, active_shader: Option<String>, active_blend: Option<BlendType>, active_cull: Option<CullMode>
}

impl GraphicsDevice {
    pub fn new(backend: GraphicsBackend, width: u32, height: u32) -> Self {
        let is_vulkan = backend == GraphicsBackend::Vulkan;
        Self { backend, width, height, samples: 2, afbc_enabled: true, astc_supported: true, supports_clustered_lighting: is_vulkan, draw_calls: 0, state_changes: 0, culled_entities: 0, triangles_rendered: 0, active_shader: None, active_blend: None, active_cull: None }
    }
    pub fn begin_render_pass(&mut self, _clear_color: Option<Color>) {
        self.draw_calls = 0; self.state_changes = 0; self.culled_entities = 0; self.triangles_rendered = 0; self.active_shader = None; self.active_blend = None; self.active_cull = None;
    }
    pub fn record_draw_call(&mut self, mesh: &Mesh, material: &StandardMaterial, shader: &Shader, _scene: &Scene, _world_matrix: &Mat4) {
        self.draw_calls += 1; self.triangles_rendered += mesh.index_buffer.data.len() / 3;
        if self.active_shader.as_deref() != Some(shader.name.as_str()) { self.active_shader = Some(shader.name.clone()); self.state_changes += 1; }
        if self.active_blend != Some(material.blend_type) { self.active_blend = Some(material.blend_type); self.state_changes += 1; }
        if self.active_cull != Some(material.cull) { self.active_cull = Some(material.cull); self.state_changes += 1; }
    }
}

// ============================================================================
// 6. SCENE GRAPH & APPLICATION RUNTIME
// ============================================================================
#[derive(Debug, Clone)] pub struct CameraComponent { pub fov: f32, pub far_clip: f32, pub clear_color: Option<Color> }
impl Default for CameraComponent { fn default() -> Self { Self { fov: 45.0, far_clip: 100.0, clear_color: Some(Color::new(0.08, 0.1, 0.14, 1.0)) } } }

#[derive(Debug, Clone)] pub struct RenderComponent { pub mesh: Arc<Mesh>, pub material: StandardMaterial, pub cast_shadows: bool }
#[derive(Debug, Clone, Copy, PartialEq)] pub enum LightType { Directional, Omni, Spot }
#[derive(Debug, Clone)] pub struct LightComponent { pub light_type: LightType, pub color: Color, pub intensity: f32, pub range: f32, pub cast_shadows: bool }

pub struct Scene { pub ambient_light: Color, pub fog_type: FogType, pub fog_color: Color, pub fog_density: f32, pub skybox_intensity: f32 }
impl Default for Scene { fn default() -> Self { Self { ambient_light: Color::new(0.2, 0.2, 0.25, 1.0), fog_type: FogType::None, fog_color: Color::BLACK, fog_density: 0.01, skybox_intensity: 1.0 } } }

pub struct Entity { pub id: u64, pub name: String, pub position: Vec3, pub rotation: Quat, pub scale: Vec3, pub enabled: bool, pub camera: Option<CameraComponent>, pub render: Option<RenderComponent>, pub light: Option<LightComponent> }
impl Entity {
    pub fn new(id: u64, name: &str) -> Self { Self { id, name: name.to_string(), position: Vec3::ZERO, rotation: Quat::IDENTITY, scale: Vec3::ONE, enabled: true, camera: None, render: None, light: None } }
    pub fn get_world_transform(&self) -> Mat4 { Mat4::set_trs(self.position, self.rotation, self.scale) }
}

pub struct Application {
    pub graphics_device: GraphicsDevice, pub input: crate::playcanvas_core::InputSystem, pub sound_manager: crate::playcanvas_core::SoundManager, pub scene: Scene, pub events: EventHandler, pub shaders: HashMap<String, Shader>, pub entities: Vec<Entity>, render_queue: Vec<(usize, f32)>, next_entity_id: u64, pub time: f32
}

impl Application {
    pub fn new(backend: GraphicsBackend, width: u32, height: u32) -> Self {
        let mut app = Self {
            graphics_device: GraphicsDevice::new(backend, width, height), input: crate::playcanvas_core::InputSystem::new(), sound_manager: crate::playcanvas_core::SoundManager::new(), scene: Scene::default(), events: EventHandler::new(), shaders: HashMap::new(), entities: Vec::new(), render_queue: Vec::with_capacity(64), next_entity_id: 1, time: 0.0,
        };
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
            ShaderChunks::get_chunk("fresnelSchlickPS"), ShaderChunks::get_chunk("gamma2_0ApproxPS")
        );
        app.shaders.insert("StandardPBRMobile".to_string(), Shader::new("StandardPBRMobile", vs, &fs));
        let fallback_vs = r#"#version 300 es\nlayout(location = 0) in highp vec3 vertex_position;\nuniform highp mat4 matrix_mvp;\nvoid main() { gl_Position = matrix_mvp * vec4(vertex_position, 1.0); }"#;
        let fallback_fs = r#"#version 300 es\nprecision mediump float;\nout mediump vec4 fragColor;\nvoid main() { fragColor = vec4(1.0, 0.0, 1.0, 1.0); }"#;
        app.shaders.insert("FallbackUnlit".to_string(), Shader::new("FallbackUnlit", fallback_vs, fallback_fs));
        app
    }

    pub fn create_entity(&mut self, name: &str) -> Entity { let id = self.next_entity_id; self.next_entity_id += 1; Entity::new(id, name) }
    pub fn add_entity(&mut self, entity: Entity) { self.entities.push(entity); }
    pub fn update(&mut self, dt: f32) { self.input.begin_frame(); self.time += dt; self.events.fire("update", &format!("dt={:.4}", dt)); self.sound_manager.listener_position = Vec3::ZERO; self.sound_manager.update(dt); }

    pub fn render_with<B: RenderBackend>(&mut self, backend: &mut B) {
        self.events.fire("prerender", "");
        let active_cam = self.entities.iter().find(|e| e.enabled && e.camera.is_some()).map(|e| (e.position, e.camera.as_ref().unwrap()));
        let (cam_pos, fov, far_clip, clear_color) = match active_cam { Some((pos, cam)) => (pos, cam.fov, cam.far_clip, cam.clear_color), None => (Vec3::new(0.0, 0.0, 5.0), 45.0, 100.0, Some(Color::BLACK)) };
        let primary_light = self.entities.iter().find(|e| e.enabled && e.light.is_some()).map(|e| {
            let l = e.light.as_ref().unwrap(); let is_dir = l.light_type == LightType::Directional;
            SceneLightUniform { direction_or_pos: if is_dir { e.rotation.transform_vector(Vec3::new(0.4, 0.8, 0.5)).normalized() } else { e.position }, is_directional: is_dir, color: l.color, intensity: l.intensity, range: l.range.max(0.01) }
        }).unwrap_or_default();

        self.graphics_device.begin_render_pass(clear_color);
        backend.begin_pass(clear_color, cam_pos, fov, far_clip, self.scene.ambient_light, primary_light);

        self.render_queue.clear();
        for (idx, entity) in self.entities.iter().enumerate() {
            if !entity.enabled { continue; }
            if let Some(render_comp) = &entity.render {
                if render_comp.material.cull == CullMode::FrontAndBack { self.graphics_device.culled_entities += 1; continue; }
                let world_radius = render_comp.mesh.world_bounding_radius(entity.scale); let dist_sq = entity.position.distance_squared(&cam_pos); let max_dist = far_clip + world_radius;
                if dist_sq <= max_dist * max_dist { self.render_queue.push((idx, dist_sq)); } else { self.graphics_device.culled_entities += 1; }
            }
        }

        let entities_ref = &self.entities;
        self.render_queue.sort_by(|&(idx_a, dist_sq_a), &(idx_b, dist_sq_b)| {
            let mat_a = &entities_ref[idx_a].render.as_ref().unwrap().material; let mat_b = &entities_ref[idx_b].render.as_ref().unwrap().material;
            mat_a.blend_type.cmp(&mat_b.blend_type).then_with(|| mat_a.shader_name.cmp(&mat_b.shader_name)).then_with(|| {
                if mat_a.blend_type != BlendType::None { dist_sq_b.partial_cmp(&dist_sq_a).unwrap_or(std::cmp::Ordering::Equal) } else { std::cmp::Ordering::Equal }
            })
        });

        let fallback_shader = self.shaders.get("FallbackUnlit").expect("FallbackUnlit shader must exist");
        for &(idx, _) in &self.render_queue {
            let entity = &self.entities[idx];
            if let Some(render_comp) = &entity.render {
                let world_mat = entity.get_world_transform(); let shader = self.shaders.get(&render_comp.material.shader_name).unwrap_or(fallback_shader);
                self.graphics_device.record_draw_call(&render_comp.mesh, &render_comp.material, shader, &self.scene, &world_mat);
                backend.execute_draw(&render_comp.mesh, &render_comp.material, shader, &self.scene, &world_mat);
            }
        }
        backend.end_pass();
        self.events.fire("postrender", "");
    }
}

// Sisa InputSystem, SoundManager, dan Main() dari file Anda sebelumnya tidak diubah.
// Pastikan struct InputSystem, KeyCode, SoundManager, SoundAsset tetap ada di file Anda.