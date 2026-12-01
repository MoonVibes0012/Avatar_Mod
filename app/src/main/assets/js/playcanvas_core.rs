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
    Asset,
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

    /// Mendaftarkan listener untuk event tertentu (setara .on())
    pub fn on<F>(&mut self, event_name: &str, callback: F)
    where
        F: Fn(&str) + 'static,
    {
        self.callbacks
            .entry(event_name.to_string())
            .or_default()
            .push(Box::new(callback));
    }

    /// Menghapus semua listener pada event tertentu (setara .off())
    pub fn off(&mut self, event_name: &str) {
        self.callbacks.remove(event_name);
    }

    /// Memicu event (setara .fire())
    pub fn fire(&self, event_name: &str, payload: &str) {
        if let Some(listeners) = self.callbacks.get(event_name) {
            for callback in listeners {
                callback(payload);
            }
        }
    }
}

// ============================================================================
// 3. MATH & COLOR LIBRARY (Setara dengan pc.Vec3, pc.Quat, pc.Mat4, pc.Color)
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

    pub fn dot(&self, other: &Self) -> f32 {
        self.x * other.x + self.y * other.y + self.z * other.z
    }

    pub fn cross(&self, other: &Self) -> Self {
        Self {
            x: self.y * other.z - self.z * other.y,
            y: self.z * other.x - self.x * other.z,
            z: self.x * other.y - self.y * other.x,
        }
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
        w: 1.0,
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
}

/// Matrix 4x4 Column-Major (Setara dengan pc.Mat4)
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

    /// Membentuk matriks TRS (Translation, Rotation, Scale)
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
// 4. GRAPHICS DEVICE, SHADER & MATERIAL (Setara pc.GraphicsDevice, pc.Shader, pc.StandardMaterial)
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum GraphicsBackend {
    WebGL2,
    WebGPU,
    Vulkan,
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
}

#[derive(Debug, Clone)]
pub struct Shader {
    pub name: String,
    pub vertex_code: String,
    pub fragment_code: String,
    pub compiled: bool,
}

impl Shader {
    pub fn new(name: &str, vs: &str, fs: &str) -> Self {
        Logger::trace(TraceChannel::Shader, &format!("Compiling shader '{}'", name));
        Self {
            name: name.to_string(),
            vertex_code: vs.to_string(),
            fragment_code: fs.to_string(),
            compiled: true,
        }
    }
}

#[derive(Debug, Clone)]
pub struct StandardMaterial {
    pub name: String,
    pub diffuse: Color,
    pub metalness: f32,
    pub gloss: f32,
    pub cull: CullMode,
    pub blend_type: BlendType,
}

impl Default for StandardMaterial {
    fn default() -> Self {
        Self {
            name: "DefaultMaterial".to_string(),
            diffuse: Color::WHITE,
            metalness: 0.0,
            gloss: 0.5,
            cull: CullMode::Back,
            blend_type: BlendType::None,
        }
    }
}

pub struct GraphicsDevice {
    pub backend: GraphicsBackend,
    pub width: u32,
    pub height: u32,
    pub cull_mode: CullMode,
    pub blend_type: BlendType,
    pub depth_test: bool,
    pub depth_write: bool,
    pub draw_calls: u32,
}

impl GraphicsDevice {
    pub fn new(backend: GraphicsBackend, width: u32, height: u32) -> Self {
        Logger::info(&format!(
            "Initializing GraphicsDevice [{:?}] ({}x{})",
            backend, width, height
        ));
        Self {
            backend,
            width,
            height,
            cull_mode: CullMode::Back,
            blend_type: BlendType::None,
            depth_test: true,
            depth_write: true,
            draw_calls: 0,
        }
    }

    pub fn set_cull_mode(&mut self, mode: CullMode) {
        if self.cull_mode != mode {
            self.cull_mode = mode;
        }
    }

    pub fn set_blend_type(&mut self, blend: BlendType) {
        if self.blend_type != blend {
            self.blend_type = blend;
        }
    }

    pub fn clear(&mut self, color: Color) {
        self.draw_calls = 0;
        Logger::trace(
            TraceChannel::Graphics,
            &format!(
                "Clear Framebuffer RGBA({:.2}, {:.2}, {:.2}, {:.2})",
                color.r, color.g, color.b, color.a
            ),
        );
    }

    pub fn draw_mesh(&mut self, mesh_name: &str, material: &StandardMaterial, _world_matrix: &Mat4) {
        self.set_cull_mode(material.cull);
        self.set_blend_type(material.blend_type);
        self.draw_calls += 1;
        Logger::trace(
            TraceChannel::Graphics,
            &format!(
                "DrawCall #{}: Mesh='{}' | Material='{}' | Diffuse=({:.2},{:.2},{:.2})",
                self.draw_calls,
                mesh_name,
                material.name,
                material.diffuse.r,
                material.diffuse.g,
                material.diffuse.b
            ),
        );
    }
}

// ============================================================================
// 5. INPUT SYSTEM (Setara dengan pc.Keyboard & pc.Mouse)
// ============================================================================
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum KeyCode {
    W,
    A,
    S,
    D,
    Space,
    Escape,
}

pub struct InputDevice {
    pressed_keys: HashMap<KeyCode, bool>,
    pub mouse_position: (f32, f32),
}

impl Default for InputDevice {
    fn default() -> Self {
        Self::new()
    }
}

impl InputDevice {
    pub fn new() -> Self {
        Self {
            pressed_keys: HashMap::new(),
            mouse_position: (0.0, 0.0),
        }
    }

    pub fn set_key_down(&mut self, key: KeyCode, is_down: bool) {
        self.pressed_keys.insert(key, is_down);
    }

    pub fn is_pressed(&self, key: KeyCode) -> bool {
        *self.pressed_keys.get(&key).unwrap_or(&false)
    }
}

// ============================================================================
// 6. COMPONENT SYSTEM & SCENE GRAPH (Setara pc.Component, pc.Entity, pc.Scene)
// ============================================================================
#[derive(Debug, Clone)]
pub struct CameraComponent {
    pub fov: f32,
    pub near_clip: f32,
    pub far_clip: f32,
    pub clear_color: Color,
}

impl Default for CameraComponent {
    fn default() -> Self {
        Self {
            fov: 45.0,
            near_clip: 0.1,
            far_clip: 1000.0,
            clear_color: Color::new(0.1, 0.12, 0.16, 1.0),
        }
    }
}

#[derive(Debug, Clone)]
pub struct RenderComponent {
    pub mesh_type: String,
    pub material: StandardMaterial,
    pub cast_shadows: bool,
}

#[derive(Debug, Clone)]
pub struct LightComponent {
    pub light_type: String,
    pub color: Color,
    pub intensity: f32,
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

// ============================================================================
// 7. APPLICATION RUNTIME (Setara dengan pc.Application)
// ============================================================================
pub struct Application {
    pub graphics_device: GraphicsDevice,
    pub input: InputDevice,
    pub events: EventHandler,
    pub shaders: HashMap<String, Shader>,
    pub entities: Vec<Entity>,
    next_entity_id: u64,
    pub time: f32,
    pub time_scale: f32,
}

impl Application {
    pub fn new(backend: GraphicsBackend, width: u32, height: u32) -> Self {
        let mut app = Self {
            graphics_device: GraphicsDevice::new(backend, width, height),
            input: InputDevice::new(),
            events: EventHandler::new(),
            shaders: HashMap::new(),
            entities: Vec::new(),
            next_entity_id: 1,
            time: 0.0,
            time_scale: 1.0,
        };

        // Registrasi shader bawaan (setara standard shader chunk)
        let standard_shader = Shader::new(
            "StandardPBR",
            "attribute vec3 aPosition; uniform mat4 matrix_model; void main() { gl_Position = matrix_model * vec4(aPosition, 1.0); }",
            "precision highp float; uniform vec4 uDiffuse; void main() { gl_FragColor = uDiffuse; }",
        );
        app.shaders.insert(standard_shader.name.clone(), standard_shader);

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
            &format!("Entity '{}' (ID: {}) added to root hierarchy", entity.name, entity.id),
        );
        self.entities.push(entity);
    }

    pub fn update(&mut self, raw_dt: f32) {
        let dt = raw_dt * self.time_scale;
        self.time += dt;
        self.events.fire("update", &format!("dt={:.4}, time={:.2}", dt, self.time));

        let move_forward = self.input.is_pressed(KeyCode::W);

        for entity in &mut self.entities {
            if !entity.enabled {
                continue;
            }

            if entity.render.is_some() {
                let speed = if move_forward { 5.0 } else { 1.0 };
                entity.translate(0.0, 0.0, speed * dt);
            }
        }
    }

    pub fn render(&mut self) {
        self.events.fire("prerender", "");

        // 1. Cari kamera aktif untuk menentukan clear color
        let clear_color = self
            .entities
            .iter()
            .find(|e| e.enabled && e.camera.is_some())
            .and_then(|e| e.camera.as_ref())
            .map(|c| c.clear_color)
            .unwrap_or(Color::BLACK);

        self.graphics_device.clear(clear_color);

        // 2. Render semua entitas yang memiliki RenderComponent
        for entity in &self.entities {
            if !entity.enabled {
                continue;
            }

            if let Some(render_comp) = &entity.render {
                let world_mat = entity.get_world_transform();
                self.graphics_device.draw_mesh(
                    &render_comp.mesh_type,
                    &render_comp.material,
                    &world_mat,
                );
            }
        }

        self.events.fire("postrender", &format!("draw_calls={}", self.graphics_device.draw_calls));
    }
}

// ============================================================================
// 8. FULL ENGINE ENTRY POINT
// ============================================================================
fn main() {
    // 1. Inisialisasi Engine
    let mut app = Application::new(GraphicsBackend::WebGPU, 1920, 1080);

    app.events.on("postrender", |stats| {
        Logger::info(&format!("Frame selesai dirender ({})", stats));
    });

    // 2. Setup Kamera Utama
    let mut camera = app.create_entity("MainCamera");
    camera.position = Vec3::new(0.0, 3.0, -8.0);
    camera.camera = Some(CameraComponent::default());
    app.add_entity(camera);

    // 3. Setup Directional Light
    let mut light = app.create_entity("DirectionalLight");
    light.rotation = Quat::from_euler_angles(45.0, 30.0, 0.0);
    light.light = Some(LightComponent {
        light_type: "directional".to_string(),
        color: Color::WHITE,
        intensity: 1.2,
    });
    app.add_entity(light);

    // 4. Setup Mesh Entity (Player Box)
    let mut box_entity = app.create_entity("HeroBox");
    box_entity.rotation = Quat::from_euler_angles(0.0, 45.0, 0.0);
    box_entity.render = Some(RenderComponent {
        mesh_type: "BoxPrimitive".to_string(),
        material: StandardMaterial {
            name: "RedMetallic".to_string(),
            diffuse: Color::RED,
            metalness: 0.8,
            gloss: 0.9,
            ..Default::default()
        },
        cast_shadows: true,
    });
    app.add_entity(box_entity);

    // 5. Simulasi Input & Main Loop
    app.input.set_key_down(KeyCode::W, true);

    let dt = 1.0 / 60.0;
    for frame in 1..=2 {
        println!("\n================ FRAME {} ================", frame);
        app.update(dt);
        app.render();
    }
}
