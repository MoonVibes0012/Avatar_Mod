use std::collections::HashMap;
use std::f32::consts::PI;

// ============================================================================
// 1. LOGGING, TRACING & DIAGNOSTICS (Setara dengan pc.Tracing / console)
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

    pub fn trace(channel: TraceChannel, msg: &str) {
        println!("[TRACE::{:?}] {}", channel, msg);
    }
}

// ============================================================================
// 2. EVENT SYSTEM (Setara dengan pc.EventHandler)
// ============================================================================
type EventCallback = Box<dyn Fn(&str)>;

pub struct EventHandler {
    callbacks: HashMap<String, Vec<EventCallback>>,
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
        }
    }

    pub fn on<F>(&mut self, event_name: &str, callback: F)
    where
        F: Fn(&str) + 'static,
    {
        self.callbacks
            .entry(event_name.to_string())
            .or_default()
            .push(Box::new(callback));
    }

    pub fn off(&mut self, event_name: &str) {
        self.callbacks.remove(event_name);
    }

    pub fn fire(&self, event_name: &str, payload: &str) {
        if let Some(listeners) = self.callbacks.get(event_name) {
            for callback in listeners {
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
    pub const WHITE: Self = Self { r: 1.0, g: 1.0, b: 1.0, a: 1.0 };
    pub const BLACK: Self = Self { r: 0.0, g: 0.0, b: 0.0, a: 1.0 };
    pub const RED: Self = Self { r: 1.0, g: 0.0, b: 0.0, a: 1.0 };
    pub const GREEN: Self = Self { r: 0.0, g: 1.0, b: 0.0, a: 1.0 };
    pub const BLUE: Self = Self { r: 0.0, g: 0.0, b: 1.0, a: 1.0 };

    pub fn new(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec2 {
    pub x: f32,
    pub y: f32,
}

impl Vec2 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };
    pub fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl Vec3 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0, z: 0.0 };
    pub const ONE: Self = Self { x: 1.0, y: 1.0, z: 1.0 };
    pub const UP: Self = Self { x: 0.0, y: 1.0, z: 0.0 };
    pub const FORWARD: Self = Self { x: 0.0, y: 0.0, z: -1.0 };
    pub const RIGHT: Self = Self { x: 1.0, y: 0.0, z: 0.0 };

    pub fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }

    pub fn length(&self) -> f32 {
        (self.x * self.x + self.y * self.y + self.z * self.z).sqrt()
    }

    pub fn distance(&self, other: &Self) -> f32 {
        let dx = self.x - other.x;
        let dy = self.y - other.y;
        let dz = self.z - other.z;
        (dx * dx + dy * dy + dz * dz).sqrt()
    }

    pub fn normalize(&mut self) -> &mut Self {
        let len = self.length();
        if len > 0.0 {
            let inv_len = 1.0 / len;
            self.x *= inv_len;
            self.y *= inv_len;
            self.z *= inv_len;
        }
        self
    }

    pub fn lerp(a: &Self, b: &Self, t: f32) -> Self {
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
        Self { center, half_extents }
    }

    pub fn compute_from_vertices(positions: &[f32]) -> Self {
        if positions.len() < 3 {
            return Self::new(Vec3::ZERO, Vec3::ZERO);
        }
        let mut min = Vec3::new(f32::MAX, f32::MAX, f32::MAX);
        let mut max = Vec3::new(f32::MIN, f32::MIN, f32::MIN);

        for chunk in positions.chunks_exact(3) {
            min.x = min.x.min(chunk[0]);
            min.y = min.y.min(chunk[1]);
            min.z = min.z.min(chunk[2]);
            max.x = max.x.max(chunk[0]);
            max.y = max.y.max(chunk[1]);
            max.z = max.z.max(chunk[2]);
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
        Self { center, half_extents }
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
    pub const IDENTITY: Self = Self { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };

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
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat4 {
    pub data: [f32; 16],
}

impl Mat4 {
    pub const IDENTITY: Self = Self {
        data: [
            1.0, 0.0, 0.0, 0.0,
            0.0, 1.0, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            0.0, 0.0, 0.0, 1.0,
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
}

// ============================================================================
// 4. BUFFERS, TEXTURES & MESH PRIMITIVES (Setara VertexBuffer, IndexBuffer, Texture, Mesh)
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
}

#[derive(Debug, Clone)]
pub struct Texture {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub mipmaps: bool,
    pub cubemap: bool,
}

impl Texture {
    pub fn new(name: &str, width: u32, height: u32, format: PixelFormat) -> Self {
        Self {
            name: name.to_string(),
            width,
            height,
            format,
            mipmaps: true,
            cubemap: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct VertexBuffer {
    pub num_vertices: usize,
    pub usage: BufferUsage,
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub uvs: Vec<f32>,
}

#[derive(Debug, Clone)]
pub struct IndexBuffer {
    pub indices: Vec<u32>,
    pub usage: BufferUsage,
}

#[derive(Debug, Clone)]
pub struct Mesh {
    pub name: String,
    pub vertex_buffer: VertexBuffer,
    pub index_buffer: IndexBuffer,
    pub aabb: BoundingBox,
}

impl Mesh {
    pub fn new(name: &str, positions: Vec<f32>, normals: Vec<f32>, uvs: Vec<f32>, indices: Vec<u32>) -> Self {
        let aabb = BoundingBox::compute_from_vertices(&positions);
        let num_vertices = positions.len() / 3;
        Self {
            name: name.to_string(),
            vertex_buffer: VertexBuffer {
                num_vertices,
                usage: BufferUsage::Static,
                positions,
                normals,
                uvs,
            },
            index_buffer: IndexBuffer {
                indices,
                usage: BufferUsage::Static,
            },
            aabb,
        }
    }

    /// Procedural Box Generator (Setara dengan pc.createBox)
    pub fn create_box(half_extents: Vec3) -> Self {
        let x = half_extents.x;
        let y = half_extents.y;
        let z = half_extents.z;

        // 24 vertex (4 per sisi untuk normal & UV yang tajam)
        let positions = vec![
            // Front
            -x, -y,  z,   x, -y,  z,   x,  y,  z,  -x,  y,  z,
            // Back
             x, -y, -z,  -x, -y, -z,  -x,  y, -z,   x,  y, -z,
            // Top
            -x,  y,  z,   x,  y,  z,   x,  y, -z,  -x,  y, -z,
            // Bottom
            -x, -y, -z,   x, -y, -z,   x, -y,  z,  -x, -y,  z,
            // Right
             x, -y,  z,   x, -y, -z,   x,  y, -z,   x,  y,  z,
            // Left
            -x, -y, -z,  -x, -y,  z,  -x,  y,  z,  -x,  y, -z,
        ];

        let normals = vec![
            0.0, 0.0, 1.0,  0.0, 0.0, 1.0,  0.0, 0.0, 1.0,  0.0, 0.0, 1.0,
            0.0, 0.0,-1.0,  0.0, 0.0,-1.0,  0.0, 0.0,-1.0,  0.0, 0.0,-1.0,
            0.0, 1.0, 0.0,  0.0, 1.0, 0.0,  0.0, 1.0, 0.0,  0.0, 1.0, 0.0,
            0.0,-1.0, 0.0,  0.0,-1.0, 0.0,  0.0,-1.0, 0.0,  0.0,-1.0, 0.0,
            1.0, 0.0, 0.0,  1.0, 0.0, 0.0,  1.0, 0.0, 0.0,  1.0, 0.0, 0.0,
           -1.0, 0.0, 0.0, -1.0, 0.0, 0.0, -1.0, 0.0, 0.0, -1.0, 0.0, 0.0,
        ];

        let uvs = vec![
            0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0,
            0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0,
            0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0,
            0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0,
            0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0,
            0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0,
        ];

        let mut indices = Vec::with_capacity(36);
        for face in 0..6u32 {
            let base = face * 4;
            indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }

        Logger::trace(TraceChannel::Mesh, "Generated Procedural Box Mesh (24 vertices, 36 indices)");
        Self::new("BoxPrimitive", positions, normals, uvs, indices)
    }

    /// Procedural Sphere Generator (Setara dengan pc.createSphere)
    pub fn create_sphere(radius: f32, latitude_bands: u32, longitude_bands: u32) -> Self {
        let mut positions = Vec::new();
        let mut normals = Vec::new();
        let mut uvs = Vec::new();
        let mut indices = Vec::new();

        for lat in 0..=latitude_bands {
            let theta = (lat as f32) * PI / (latitude_bands as f32);
            let (sin_theta, cos_theta) = theta.sin_cos();

            for lon in 0..=longitude_bands {
                let phi = (lon as f32) * 2.0 * PI / (longitude_bands as f32) - (PI * 0.5);
                let (sin_phi, cos_phi) = phi.sin_cos();

                let nx = cos_phi * sin_theta;
                let ny = cos_theta;
                let nz = sin_phi * sin_theta;

                positions.extend_from_slice(&[nx * radius, ny * radius, nz * radius]);
                normals.extend_from_slice(&[nx, ny, nz]);
                uvs.extend_from_slice(&[
                    1.0 - (lon as f32 / longitude_bands as f32),
                    lat as f32 / latitude_bands as f32,
                ]);
            }
        }

        for lat in 0..latitude_bands {
            for lon in 0..longitude_bands {
                let first = lat * (longitude_bands + 1) + lon;
                let second = first + longitude_bands + 1;
                indices.extend_from_slice(&[first + 1, second, first, first + 1, second + 1, second]);
            }
        }

        Logger::trace(
            TraceChannel::Mesh,
            &format!(
                "Generated Procedural Sphere Mesh ({} vertices, {} indices)",
                positions.len() / 3,
                indices.len()
            ),
        );
        Self::new("SpherePrimitive", positions, normals, uvs, indices)
    }
}

// ============================================================================
// 5. GRAPHICS DEVICE, SHADER CHUNKS & MATERIAL (WebGL2 / WebGPU / Clustered PBR)
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum GraphicsBackend {
    WebGL2,
    WebGPU,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum CullMode {
    None,
    Back,
    Front,
    FrontAndBack,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum BlendType {
    None,
    Normal,
    Additive,
    Multiply,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FogType {
    None,
    Linear,
    Exp,
    Exp2,
}

/// Library potongan shader bawaan (Setara dengan pc.shaderChunks)
pub struct ShaderChunks;

impl ShaderChunks {
    pub fn get_chunk(name: &str) -> &'static str {
        match name {
            "fresnelSchlickPS" => "vec3 getFresnel(float cosTheta, float gloss, vec3 specularity) { float fresnel = pow(1.0 - max(cosTheta, 0.0), 5.0); return specularity + (max(vec3(gloss * gloss), specularity) - specularity) * fresnel; }",
            "fogExp2PS" => "vec3 addFog(vec3 color, float depth, vec3 fogColor, float density) { float f = clamp(exp(-depth * depth * density * density), 0.0, 1.0); return mix(fogColor, color, f); }",
            "decodeRGBM" => "vec3 decodeRGBM(vec4 raw) { vec3 color = (8.0 * raw.a) * raw.rgb; return color * color; }",
            "gamma2_2PS" => "vec3 gammaCorrectOutput(vec3 color) { return pow(color + 0.0000001, vec3(1.0 / 2.2)); }",
            _ => "// Custom shader chunk",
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
        Logger::trace(TraceChannel::Shader, &format!("Compiling PBR Shader '{}'", name));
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
    pub diffuse: Color,
    pub metalness: f32,
    pub gloss: f32,
    pub clear_coat: f32,
    pub sheen: Color,
    pub iridescence: f32,
    pub cull: CullMode,
    pub blend_type: BlendType,
}

impl Default for StandardMaterial {
    fn default() -> Self {
        Self {
            name: "StandardMaterial".to_string(),
            diffuse: Color::WHITE,
            metalness: 0.0,
            gloss: 0.5,
            clear_coat: 0.0,
            sheen: Color::BLACK,
            iridescence: 0.0,
            cull: CullMode::Back,
            blend_type: BlendType::None,
        }
    }
}

pub struct GraphicsDevice {
    pub backend: GraphicsBackend,
    pub width: u32,
    pub height: u32,
    pub samples: u32,
    pub supports_clustered_lighting: bool,
    pub supports_timestamp_query: bool,
    pub draw_calls: u32,
    pub triangles_rendered: usize,
}

impl GraphicsDevice {
    pub fn new(backend: GraphicsBackend, width: u32, height: u32) -> Self {
        let is_webgpu = backend == GraphicsBackend::WebGPU;
        Logger::info(&format!(
            "GraphicsDevice [{:?}] ({}x{}) | ClusteredLighting: {} | GPUProfiler: {}",
            backend, width, height, true, is_webgpu
        ));
        Self {
            backend,
            width,
            height,
            samples: 4,
            supports_clustered_lighting: true,
            supports_timestamp_query: is_webgpu,
            draw_calls: 0,
            triangles_rendered: 0,
        }
    }

    pub fn clear(&mut self, color: Color) {
        self.draw_calls = 0;
        self.triangles_rendered = 0;
        Logger::trace(
            TraceChannel::Graphics,
            &format!("Clear RenderTarget RGBA({:.2}, {:.2}, {:.2}, {:.2})", color.r, color.g, color.b, color.a),
        );
    }

    pub fn draw_mesh(&mut self, mesh: &Mesh, material: &StandardMaterial, _world_matrix: &Mat4) {
        self.draw_calls += 1;
        let tris = mesh.index_buffer.indices.len() / 3;
        self.triangles_rendered += tris;

        Logger::trace(
            TraceChannel::Graphics,
            &format!(
                "DrawCall #{}: Mesh='{}' ({} tris) | Mat='{}' (Metal:{:.1}, Gloss:{:.1}, ClearCoat:{:.1})",
                self.draw_calls,
                mesh.name,
                tris,
                material.name,
                material.metalness,
                material.gloss,
                material.clear_coat
            ),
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
    Face1, // A / Cross
    Face2, // B / Circle
    LShoulder1,
    RShoulder1,
}

pub struct InputSystem {
    keys_down: HashMap<KeyCode, bool>,
    mouse_buttons: HashMap<MouseButton, bool>,
    pub mouse_pos: Vec2,
    pub mouse_delta: Vec2,
    pub wheel_delta: f32,
    pad_buttons: HashMap<PadButton, bool>,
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
            keys_down: HashMap::new(),
            mouse_buttons: HashMap::new(),
            mouse_pos: Vec2::ZERO,
            mouse_delta: Vec2::ZERO,
            wheel_delta: 0.0,
            pad_buttons: HashMap::new(),
            pad_left_stick: Vec2::ZERO,
        }
    }

    pub fn set_key(&mut self, key: KeyCode, pressed: bool) {
        self.keys_down.insert(key, pressed);
    }

    pub fn is_key_pressed(&self, key: KeyCode) -> bool {
        *self.keys_down.get(&key).unwrap_or(&false)
    }

    pub fn set_mouse_button(&mut self, btn: MouseButton, pressed: bool) {
        self.mouse_buttons.insert(btn, pressed);
    }

    pub fn is_mouse_pressed(&self, btn: MouseButton) -> bool {
        *self.mouse_buttons.get(&btn).unwrap_or(&false)
    }

    pub fn set_pad_button(&mut self, btn: PadButton, pressed: bool) {
        self.pad_buttons.insert(btn, pressed);
    }

    pub fn is_pad_pressed(&self, btn: PadButton) -> bool {
        *self.pad_buttons.get(&btn).unwrap_or(&false)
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
            is_playing: true,
        }
    }

    /// Menghitung attenuasi volume berdasarkan posisi Listener (setara PlayCanvas WebAudio fallback/panner)
    pub fn compute_attenuated_volume(&self, listener_pos: Vec3, master_volume: f32) -> f32 {
        if !self.is_playing {
            return 0.0;
        }
        let dist = self.position.distance(&listener_pos);
        let gain = if dist <= self.min_distance {
            1.0
        } else if dist >= self.max_distance {
            0.0
        } else {
            match self.distance_model {
                DistanceModel::Linear => {
                    1.0 - self.roll_off_factor * (dist - self.min_distance) / (self.max_distance - self.min_distance)
                }
                DistanceModel::Inverse => {
                    self.min_distance / (self.min_distance + self.roll_off_factor * (dist - self.min_distance))
                }
                DistanceModel::Exponential => {
                    (dist / self.min_distance).powf(-self.roll_off_factor)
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

    pub fn play_sound_3d(&mut self, sound: SoundAsset, position: Vec3) {
        Logger::trace(
            TraceChannel::Audio,
            &format!("Playing 3D Sound '{}' at ({:.1}, {:.1}, {:.1})", sound.name, position.x, position.y, position.z),
        );
        self.active_sounds.push(SoundInstance3D::new(sound, position));
    }

    pub fn update(&self) {
        for inst in &self.active_sounds {
            let effective_vol = inst.compute_attenuated_volume(self.listener_position, self.master_volume);
            Logger::trace(
                TraceChannel::Audio,
                &format!("3D Audio '{}' | Effective Volume: {:.2}", inst.sound.name, effective_vol),
            );
        }
    }
}

// ============================================================================
// 8. SCENE GRAPH, COMPONENTS & APPLICATION RUNTIME (pc.Entity, pc.Scene, pc.Application)
// ============================================================================
#[derive(Debug, Clone)]
pub struct CameraComponent {
    pub fov: f32,
    pub clear_color: Color,
}

impl Default for CameraComponent {
    fn default() -> Self {
        Self {
            fov: 45.0,
            clear_color: Color::new(0.08, 0.1, 0.14, 1.0),
        }
    }
}

#[derive(Debug, Clone)]
pub struct RenderComponent {
    pub mesh: Mesh,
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
    pub shaders: HashMap<String, Shader>,
    pub entities: Vec<Entity>,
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
            next_entity_id: 1,
            time: 0.0,
        };

        // Bangun Standard PBR Shader menggunakan ShaderChunks
        let vs = "attribute vec3 vertex_position; uniform mat4 matrix_viewProjection; void main() { gl_Position = matrix_viewProjection * vec4(vertex_position, 1.0); }";
        let fs = format!(
            "{}\n{}\nvoid main() {{ gl_FragColor = vec4(gammaCorrectOutput(vec3(1.0)), 1.0); }}",
            ShaderChunks::get_chunk("fresnelSchlickPS"),
            ShaderChunks::get_chunk("gamma2_2PS")
        );
        let pbr_shader = Shader::new("StandardPBRClustered", vs, &fs);
        app.shaders.insert(pbr_shader.name.clone(), pbr_shader);

        app
    }

    pub fn create_entity(&mut self, name: &str) -> Entity {
        let id = self.next_entity_id;
        self.next_entity_id += 1;
        Entity::new(id, name)
    }

    pub fn add_entity(&mut self, entity: Entity) {
        Logger::trace(
            TraceChannel::Scene,
            &format!("Entity '{}' (ID: {}) added to Scene", entity.name, entity.id),
        );
        self.entities.push(entity);
    }

    pub fn update(&mut self, dt: f32) {
        self.time += dt;
        self.events.fire("update", &format!("dt={:.4}", dt));

        let move_speed = if self.input.is_key_pressed(KeyCode::W) || self.input.is_pad_pressed(PadButton::RShoulder1) {
            6.0
        } else {
            1.5
        };

        for entity in &mut self.entities {
            if !entity.enabled {
                continue;
            }

            // Sinkronisasi posisi Audio Listener dengan Kamera Aktif
            if entity.camera.is_some() {
                self.sound_manager.listener_position = entity.position;
            }

            if entity.render.is_some() {
                entity.translate(0.0, 0.0, move_speed * dt);
            }
        }

        self.sound_manager.update();
    }

    pub fn render(&mut self) {
        self.events.fire("prerender", "");

        let clear_color = self
            .entities
            .iter()
            .find(|e| e.enabled && e.camera.is_some())
            .and_then(|e| e.camera.as_ref())
            .map(|c| c.clear_color)
            .unwrap_or(Color::BLACK);

        self.graphics_device.clear(clear_color);

        for entity in &self.entities {
            if !entity.enabled {
                continue;
            }

            if let Some(render_comp) = &entity.render {
                let world_mat = entity.get_world_transform();
                self.graphics_device.draw_mesh(
                    &render_comp.mesh,
                    &render_comp.material,
                    &world_mat,
                );
            }
        }

        self.events.fire(
            "postrender",
            &format!(
                "draw_calls={}, triangles={}",
                self.graphics_device.draw_calls, self.graphics_device.triangles_rendered
            ),
        );
    }
}

// ============================================================================
// 9. ENGINE SIMULATION ENTRY POINT
// ============================================================================
fn main() {
    let mut app = Application::new(GraphicsBackend::WebGPU, 1920, 1080);
    app.scene.fog_type = FogType::Exp2;

    app.events.on("postrender", |stats| {
        Logger::info(&format!("Render Pass Complete -> {}", stats));
    });

    // 1. Kamera Utama (sekaligus Audio Listener)
    let mut camera = app.create_entity("MainCamera");
    camera.position = Vec3::new(0.0, 2.0, -5.0);
    camera.camera = Some(CameraComponent::default());
    app.add_entity(camera);

    // 2. Clustered Omni Light
    let mut point_light = app.create_entity("ClusteredOmniLight");
    point_light.position = Vec3::new(2.0, 4.0, 0.0);
    point_light.light = Some(LightComponent {
        light_type: LightType::Omni,
        color: Color::new(1.0, 0.9, 0.7, 1.0),
        intensity: 2.5,
        range: 15.0,
        cast_shadows: true,
    });
    app.add_entity(point_light);

    // 3. Entitas dengan Procedural Sphere & ClearCoat PBR Material
    let mut sphere_entity = app.create_entity("CarPaintSphere");
    sphere_entity.position = Vec3::new(0.0, 0.0, 0.0);
    sphere_entity.render = Some(RenderComponent {
        mesh: Mesh::create_sphere(1.0, 16, 16),
        material: StandardMaterial {
            name: "ClearCoatRed".to_string(),
            diffuse: Color::RED,
            metalness: 0.9,
            gloss: 0.95,
            clear_coat: 1.0,
            ..Default::default()
        },
        cast_shadows: true,
    });
    app.add_entity(sphere_entity);

    // 4. Spatial 3D Audio Emitter
    app.sound_manager.play_sound_3d(
        SoundAsset {
            name: "EngineHum.ogg".to_string(),
            duration: 12.0,
        },
        Vec3::new(0.0, 0.0, 0.0),
    );

    // 5. Simulasi Input Keyboard/Gamepad & Game Loop
    app.input.set_key(KeyCode::W, true);

    let dt = 1.0 / 60.0;
    for frame in 1..=2 {
        println!("\n================ FRAME {} ================", frame);
        app.update(dt);
        app.render();
    }
}
