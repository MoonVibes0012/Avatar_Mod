//! Backend GLES 3.2 Native untuk ARM Mali-G73 MP3 (Valhall TBDR)
//! Menggunakan `glow` + `khronos-egl` + `android-activity`.

pub mod playcanvas_core;

use glow::HasContext;
use khronos_egl as egl;
use playcanvas_core::{
    AddressMode, Application, BlendType, CameraComponent, Color, CullMode, FilterMode, FogType,
    GraphicsBackend, IndexData, LightComponent, LightType, Logger, Mat4, Mesh, PixelFormat, Quat,
    RenderBackend, RenderComponent, Scene, SceneLightUniform, Shader, StandardMaterial, Texture,
    Vec3, Vertex,
};
use std::collections::HashMap;
use std::ffi::c_void;
use std::mem::{offset_of, size_of};
use std::sync::Arc;
use std::time::{Duration, Instant};

// ============================================================================
// 3. GPU RESOURCE HANDLES (VBO 32B Interleaved, IBO U16/U32, Texture, Per-Program Uniforms)
// ============================================================================
struct GpuMesh {
    vao: glow::VertexArray,
    vbo: glow::Buffer,
    ibo: glow::Buffer,
    index_count: i32,
    index_type: u32,
}

struct GpuTexture {
    texture: glow::Texture,
}

struct GpuShaderProgram {
    program: glow::Program,
    u_mvp: Option<glow::UniformLocation>,
    u_model: Option<glow::UniformLocation>,
    u_normal_mat: Option<glow::UniformLocation>,
    u_diffuse_color: Option<glow::UniformLocation>,
    u_diffuse_map: Option<glow::UniformLocation>,
    u_has_diffuse_map: Option<glow::UniformLocation>,
    u_metalness: Option<glow::UniformLocation>,
    u_gloss: Option<glow::UniformLocation>,
    u_camera_pos: Option<glow::UniformLocation>,
    u_ambient_color: Option<glow::UniformLocation>,
    u_light_pos_or_dir: Option<glow::UniformLocation>,
    u_light_color: Option<glow::UniformLocation>,
    u_light_is_dir: Option<glow::UniformLocation>,
    u_light_range: Option<glow::UniformLocation>,
    u_fog_color: Option<glow::UniformLocation>,
    u_fog_density: Option<glow::UniformLocation>,
    u_fog_type: Option<glow::UniformLocation>,
}

// ============================================================================
// 4. GLES3 MALI RENDERER (`glow::Context` + Implementasi `RenderBackend`)
// ============================================================================
pub struct Gles3MaliRenderer {
    gl: glow::Context,
    meshes: HashMap<String, GpuMesh>,
    textures: HashMap<String, GpuTexture>,
    programs: HashMap<String, GpuShaderProgram>,
    has_astc: bool,
    active_program: Option<glow::Program>,
    active_cull: Option<CullMode>,
    active_blend: Option<BlendType>,
    pub aspect_ratio: f32,
    view_proj: Mat4,
    cam_pos: Vec3,
    ambient_light: Color,
    primary_light: SceneLightUniform,
}

impl Gles3MaliRenderer {
    pub unsafe fn new(egl: &EglContext) -> Result<Self, String> {
        let gl = glow::Context::from_loader_function(|s| egl.get_proc_address(s));

        let renderer_str = gl.get_parameter_string(glow::RENDERER);
        let version_str = gl.get_parameter_string(glow::VERSION);
        let extensions = gl.supported_extensions();
        let has_astc = extensions.iter().any(|e| e.contains("ASTC"));
        let has_discard_fb = extensions.iter().any(|e| e.contains("discard_framebuffer"));

        Logger::info(&format!(
            "GLES3.2 Initialized | GPU: {} | Version: {} | ASTC: {} | TileDiscard: {}",
            renderer_str, version_str, has_astc, has_discard_fb
        ));

        gl.enable(glow::DEPTH_TEST);
        gl.depth_func(glow::LEQUAL);
        gl.viewport(0, 0, egl.width as i32, egl.height as i32);

        Ok(Self {
            gl,
            meshes: HashMap::new(),
            textures: HashMap::new(),
            programs: HashMap::new(),
            has_astc,
            active_program: None,
            active_cull: None,
            active_blend: None,
            aspect_ratio: egl.width as f32 / egl.height.max(1) as f32,
            view_proj: Mat4::IDENTITY,
            cam_pos: Vec3::ZERO,
            ambient_light: Color::new(0.2, 0.2, 0.25, 1.0),
            primary_light: SceneLightUniform::default(),
        })
    }

    /// Mengunggah tekstur RGBA/RGB atau ASTC terkompresi (dengan mip-chain) ke GPU Mali
    pub unsafe fn upload_texture(&mut self, tex: &Texture) -> Result<(), String> {
        if self.textures.contains_key(&tex.name) || tex.data.is_empty() {
            return Ok(());
        }

        let gl_tex = self.gl.create_texture()?;
        self.gl.bind_texture(glow::TEXTURE_2D, Some(gl_tex));

        let min_filter = match tex.sampler.min_filter {
            FilterMode::Nearest => glow::NEAREST,
            FilterMode::Linear => glow::LINEAR,
            FilterMode::LinearMipmapLinear => {
                if tex.mip_count > 1 {
                    glow::LINEAR_MIPMAP_LINEAR
                } else {
                    glow::LINEAR
                }
            }
        };
        let mag_filter = match tex.sampler.mag_filter {
            FilterMode::Nearest => glow::NEAREST,
            _ => glow::LINEAR,
        };
        let wrap_s = match tex.sampler.address_u {
            AddressMode::Repeat => glow::REPEAT,
            AddressMode::ClampToEdge => glow::CLAMP_TO_EDGE,
            AddressMode::MirroredRepeat => glow::MIRRORED_REPEAT,
        };
        let wrap_t = match tex.sampler.address_v {
            AddressMode::Repeat => glow::REPEAT,
            AddressMode::ClampToEdge => glow::CLAMP_TO_EDGE,
            AddressMode::MirroredRepeat => glow::MIRRORED_REPEAT,
        };

        self.gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MIN_FILTER, min_filter as i32);
        self.gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MAG_FILTER, mag_filter as i32);
        self.gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_WRAP_S, wrap_s as i32);
        self.gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_WRAP_T, wrap_t as i32);

        match tex.format {
            PixelFormat::R8G8B8A8 => {
                self.gl.tex_image_2d(
                    glow::TEXTURE_2D,
                    0,
                    glow::RGBA8 as i32,
                    tex.width as i32,
                    tex.height as i32,
                    0,
                    glow::RGBA,
                    glow::UNSIGNED_BYTE,
                    glow::PixelUnpackData::Slice(Some(&tex.data)),
                );
                if tex.mip_count > 1 {
                    self.gl.generate_mipmap(glow::TEXTURE_2D);
                }
            }
            PixelFormat::R8G8B8 => {
                self.gl.tex_image_2d(
                    glow::TEXTURE_2D,
                    0,
                    glow::RGB8 as i32,
                    tex.width as i32,
                    tex.height as i32,
                    0,
                    glow::RGB,
                    glow::UNSIGNED_BYTE,
                    glow::PixelUnpackData::Slice(Some(&tex.data)),
                );
                if tex.mip_count > 1 {
                    self.gl.generate_mipmap(glow::TEXTURE_2D);
                }
            }
            PixelFormat::Astc4x4Rgba | PixelFormat::Astc6x6Rgba => {
                if !self.has_astc {
                    self.gl.delete_texture(gl_tex);
                    return Err(format!("GPU tidak mendukung ekstensi ASTC untuk '{}'", tex.name));
                }
                let (internal_fmt, bw, bh) = if tex.format == PixelFormat::Astc4x4Rgba {
                    (glow::COMPRESSED_RGBA_ASTC_4x4_KHR, 4usize, 4usize)
                } else {
                    (glow::COMPRESSED_RGBA_ASTC_6x6_KHR, 6usize, 6usize)
                };
                let mut offset = 0usize;
                for level in 0..tex.mip_count.max(1) {
                    let mip_w = (tex.width >> level).max(1) as usize;
                    let mip_h = (tex.height >> level).max(1) as usize;
                    let byte_size = ((mip_w + bw - 1) / bw) * ((mip_h + bh - 1) / bh) * 16;
                    if offset + byte_size > tex.data.len() {
                        break;
                    }
                    self.gl.compressed_tex_image_2d(
                        glow::TEXTURE_2D,
                        level as i32,
                        internal_fmt as i32,
                        mip_w as i32,
                        mip_h as i32,
                        0,
                        byte_size as i32,
                        glow::CompressedPixelUnpackData::Slice(&tex.data[offset..offset + byte_size]),
                    );
                    offset += byte_size;
                }
            }
            other => {
                self.gl.delete_texture(gl_tex);
                return Err(format!("Format tekstur {:?} belum didukung pada backend GLES3", other));
            }
        }

        self.gl.bind_texture(glow::TEXTURE_2D, None);
        self.textures.insert(tex.name.clone(), GpuTexture { texture: gl_tex });
        Ok(())
    }

    pub unsafe fn destroy_all(&mut self) {
        for (_, mesh) in self.meshes.drain() {
            self.gl.delete_vertex_array(mesh.vao);
            self.gl.delete_buffer(mesh.vbo);
            self.gl.delete_buffer(mesh.ibo);
        }
        for (_, tex) in self.textures.drain() {
            self.gl.delete_texture(tex.texture);
        }
        for (_, prog) in self.programs.drain() {
            self.gl.delete_program(prog.program);
        }
    }

    pub unsafe fn upload_mesh(&mut self, mesh: &Mesh) -> Result<(), String> {
        if self.meshes.contains_key(&mesh.name) {
            return Ok(());
        }

        let vao = self.gl.create_vertex_array()?;
        let vbo = self.gl.create_buffer()?;
        let ibo = self.gl.create_buffer()?;

        self.gl.bind_vertex_array(Some(vao));

        self.gl.bind_buffer(glow::ARRAY_BUFFER, Some(vbo));
        let verts = &mesh.vertex_buffer.vertices;
        let vertex_bytes = std::slice::from_raw_parts(
            verts.as_ptr() as *const u8,
            verts.len() * size_of::<Vertex>(),
        );
        self.gl.buffer_data_u8_slice(glow::ARRAY_BUFFER, vertex_bytes, glow::STATIC_DRAW);

        let stride = size_of::<Vertex>() as i32; // 32 bytes

        self.gl.enable_vertex_attrib_array(0);
        self.gl.vertex_attrib_pointer_f32(
            0,
            3,
            glow::FLOAT,
            false,
            stride,
            offset_of!(Vertex, position) as i32,
        );

        self.gl.enable_vertex_attrib_array(1);
        self.gl.vertex_attrib_pointer_f32(
            1,
            3,
            glow::FLOAT,
            false,
            stride,
            offset_of!(Vertex, normal) as i32,
        );

        self.gl.enable_vertex_attrib_array(2);
        self.gl.vertex_attrib_pointer_f32(
            2,
            2,
            glow::FLOAT,
            false,
            stride,
            offset_of!(Vertex, uv) as i32,
        );

        self.gl.bind_buffer(glow::ELEMENT_ARRAY_BUFFER, Some(ibo));
        let (index_count, index_type) = match &mesh.index_buffer.data {
            IndexData::U16(indices) => {
                let bytes = std::slice::from_raw_parts(
                    indices.as_ptr() as *const u8,
                    indices.len() * size_of::<u16>(),
                );
                self.gl.buffer_data_u8_slice(glow::ELEMENT_ARRAY_BUFFER, bytes, glow::STATIC_DRAW);
                (indices.len() as i32, glow::UNSIGNED_SHORT)
            }
            IndexData::U32(indices) => {
                let bytes = std::slice::from_raw_parts(
                    indices.as_ptr() as *const u8,
                    indices.len() * size_of::<u32>(),
                );
                self.gl.buffer_data_u8_slice(glow::ELEMENT_ARRAY_BUFFER, bytes, glow::STATIC_DRAW);
                (indices.len() as i32, glow::UNSIGNED_INT)
            }
        };

        self.gl.bind_vertex_array(None);

        self.meshes.insert(
            mesh.name.clone(),
            GpuMesh {
                vao,
                vbo,
                ibo,
                index_count,
                index_type,
            },
        );
        Ok(())
    }

    /// Mengompilasi source GLSL ES 3.00 langsung dari `Shader` core (dengan pembersihan resource saat gagal)
    pub unsafe fn compile_shader(&mut self, shader: &Shader) -> Result<(), String> {
        if self.programs.contains_key(&shader.name) {
            return Ok(());
        }

        let program = self.gl.create_program()?;
        let vs = self.gl.create_shader(glow::VERTEX_SHADER)?;
        self.gl.shader_source(vs, &shader.vertex_code);
        self.gl.compile_shader(vs);
        if !self.gl.get_shader_compile_status(vs) {
            let err = self.gl.get_shader_info_log(vs);
            self.gl.delete_shader(vs);
            self.gl.delete_program(program);
            return Err(format!("VS '{}' Compile Error: {}", shader.name, err));
        }

        let fs = self.gl.create_shader(glow::FRAGMENT_SHADER)?;
        self.gl.shader_source(fs, &shader.fragment_code);
        self.gl.compile_shader(fs);
        if !self.gl.get_shader_compile_status(fs) {
            let err = self.gl.get_shader_info_log(fs);
            self.gl.delete_shader(vs);
            self.gl.delete_shader(fs);
            self.gl.delete_program(program);
            return Err(format!("FS '{}' Compile Error: {}", shader.name, err));
        }

        self.gl.attach_shader(program, vs);
        self.gl.attach_shader(program, fs);
        self.gl.link_program(program);
        self.gl.delete_shader(vs);
        self.gl.delete_shader(fs);

        if !self.gl.get_program_link_status(program) {
            let err = self.gl.get_program_info_log(program);
            self.gl.delete_program(program);
            return Err(format!("Program '{}' Link Error: {}", shader.name, err));
        }

        let u_mvp = self.gl.get_uniform_location(program, "matrix_mvp");
        let u_model = self.gl.get_uniform_location(program, "matrix_model");
        let u_normal_mat = self.gl.get_uniform_location(program, "matrix_normal");
        let u_diffuse_color = self.gl.get_uniform_location(program, "u_diffuseColor");
        let u_diffuse_map = self.gl.get_uniform_location(program, "u_diffuseMap");
        let u_has_diffuse_map = self.gl.get_uniform_location(program, "u_hasDiffuseMap");
        let u_metalness = self.gl.get_uniform_location(program, "u_metalness");
        let u_gloss = self.gl.get_uniform_location(program, "u_gloss");
        let u_camera_pos = self.gl.get_uniform_location(program, "u_cameraPos");
        let u_ambient_color = self.gl.get_uniform_location(program, "u_ambientColor");
        let u_light_pos_or_dir = self.gl.get_uniform_location(program, "u_lightPosOrDir");
        let u_light_color = self.gl.get_uniform_location(program, "u_lightColor");
        let u_light_is_dir = self.gl.get_uniform_location(program, "u_lightIsDir");
        let u_light_range = self.gl.get_uniform_location(program, "u_lightRange");
        let u_fog_color = self.gl.get_uniform_location(program, "u_fogColor");
        let u_fog_density = self.gl.get_uniform_location(program, "u_fogDensity");
        let u_fog_type = self.gl.get_uniform_location(program, "u_fogType");

        self.programs.insert(
            shader.name.clone(),
            GpuShaderProgram {
                program,
                u_mvp,
                u_model,
                u_normal_mat,
                u_diffuse_color,
                u_diffuse_map,
                u_has_diffuse_map,
                u_metalness,
                u_gloss,
                u_camera_pos,
                u_ambient_color,
                u_light_pos_or_dir,
                u_light_color,
                u_light_is_dir,
                u_light_range,
                u_fog_color,
                u_fog_density,
                u_fog_type,
            },
        );
        Ok(())
    }
}

impl RenderBackend for Gles3MaliRenderer {
    fn begin_pass(
        &mut self,
        clear_color: Option<Color>,
        cam_pos: Vec3,
        fov: f32,
        far_clip: f32,
        ambient_light: Color,
        primary_light: SceneLightUniform,
    ) {
        unsafe {
            if let Some(c) = clear_color {
                self.gl.clear_color(c.r, c.g, c.b, c.a);
                self.gl.clear(glow::COLOR_BUFFER_BIT | glow::DEPTH_BUFFER_BIT);
            } else {
                self.gl.clear(glow::DEPTH_BUFFER_BIT);
            }
        }

        self.active_program = None;
        self.active_cull = None;
        self.active_blend = None;
        self.cam_pos = cam_pos;
        self.ambient_light = ambient_light;
        self.primary_light = primary_light;

        let proj = mat4_perspective_gl(fov, self.aspect_ratio, 0.1, far_clip);
        let view = Mat4::look_at(cam_pos, Vec3::ZERO, Vec3::UP);
        self.view_proj = mat4_mul(&proj, &view);
    }

    fn execute_draw(
        &mut self,
        mesh: &Mesh,
        material: &StandardMaterial,
        shader: &Shader,
        scene: &Scene,
        world_matrix: &Mat4,
    ) {
        let Some(gpu_mesh) = self.meshes.get(&mesh.name) else {
            return;
        };
        let Some(gpu_prog) = self.programs.get(&shader.name) else {
            return;
        };

        unsafe {
            if self.active_program != Some(gpu_prog.program) {
                self.gl.use_program(Some(gpu_prog.program));
                self.active_program = Some(gpu_prog.program);
            }

            if self.active_cull != Some(material.cull) {
                match material.cull {
                    CullMode::None => self.gl.disable(glow::CULL_FACE),
                    CullMode::Back => {
                        self.gl.enable(glow::CULL_FACE);
                        self.gl.cull_face(glow::BACK);
                    }
                    CullMode::Front => {
                        self.gl.enable(glow::CULL_FACE);
                        self.gl.cull_face(glow::FRONT);
                    }
                    CullMode::FrontAndBack => {}
                }
                self.active_cull = Some(material.cull);
            }

            if self.active_blend != Some(material.blend_type) {
                match material.blend_type {
                    BlendType::None => self.gl.disable(glow::BLEND),
                    BlendType::Normal => {
                        self.gl.enable(glow::BLEND);
                        self.gl.blend_func(glow::SRC_ALPHA, glow::ONE_MINUS_SRC_ALPHA);
                    }
                    BlendType::Additive => {
                        self.gl.enable(glow::BLEND);
                        self.gl.blend_func(glow::SRC_ALPHA, glow::ONE);
                    }
                    BlendType::Multiply => {
                        self.gl.enable(glow::BLEND);
                        self.gl.blend_func(glow::DST_COLOR, glow::ZERO);
                    }
                }
                self.active_blend = Some(material.blend_type);
            }

            let mvp = mat4_mul(&self.view_proj, world_matrix);
            if let Some(loc) = &gpu_prog.u_mvp {
                self.gl.uniform_matrix_4_f32_slice(Some(loc), false, &mvp.data);
            }
            if let Some(loc) = &gpu_prog.u_model {
                self.gl.uniform_matrix_4_f32_slice(Some(loc), false, &world_matrix.data);
            }
            if let Some(loc) = &gpu_prog.u_normal_mat {
                let norm_mat = world_matrix.normal_matrix_3x3();
                self.gl.uniform_matrix_3_f32_slice(Some(loc), false, &norm_mat);
            }
            if let Some(loc) = &gpu_prog.u_diffuse_color {
                let d = material.diffuse;
                self.gl.uniform_4_f32(Some(loc), d.r, d.g, d.b, d.a);
            }
            let bound_tex = material
                .diffuse_map
                .as_ref()
                .and_then(|t| self.textures.get(&t.name));
            if let Some(gpu_tex) = bound_tex {
                self.gl.active_texture(glow::TEXTURE0);
                self.gl.bind_texture(glow::TEXTURE_2D, Some(gpu_tex.texture));
                if let Some(loc) = &gpu_prog.u_diffuse_map {
                    self.gl.uniform_1_i32(Some(loc), 0);
                }
                if let Some(loc) = &gpu_prog.u_has_diffuse_map {
                    self.gl.uniform_1_f32(Some(loc), 1.0);
                }
            } else if let Some(loc) = &gpu_prog.u_has_diffuse_map {
                self.gl.uniform_1_f32(Some(loc), 0.0);
            }
            if let Some(loc) = &gpu_prog.u_metalness {
                self.gl.uniform_1_f32(Some(loc), material.metalness);
            }
            if let Some(loc) = &gpu_prog.u_gloss {
                self.gl.uniform_1_f32(Some(loc), material.gloss);
            }
            if let Some(loc) = &gpu_prog.u_camera_pos {
                self.gl.uniform_3_f32(Some(loc), self.cam_pos.x, self.cam_pos.y, self.cam_pos.z);
            }
            if let Some(loc) = &gpu_prog.u_ambient_color {
                self.gl.uniform_3_f32(
                    Some(loc),
                    self.ambient_light.r,
                    self.ambient_light.g,
                    self.ambient_light.b,
                );
            }
            if let Some(loc) = &gpu_prog.u_light_pos_or_dir {
                let lp = self.primary_light.direction_or_pos;
                self.gl.uniform_3_f32(Some(loc), lp.x, lp.y, lp.z);
            }
            if let Some(loc) = &gpu_prog.u_light_color {
                let lc = self.primary_light.color;
                let i = self.primary_light.intensity;
                self.gl.uniform_3_f32(Some(loc), lc.r * i, lc.g * i, lc.b * i);
            }
            if let Some(loc) = &gpu_prog.u_light_is_dir {
                self.gl.uniform_1_f32(
                    Some(loc),
                    if self.primary_light.is_directional { 1.0 } else { 0.0 },
                );
            }
            if let Some(loc) = &gpu_prog.u_light_range {
                self.gl.uniform_1_f32(Some(loc), self.primary_light.range);
            }
            if let Some(loc) = &gpu_prog.u_fog_color {
                self.gl.uniform_3_f32(
                    Some(loc),
                    scene.fog_color.r,
                    scene.fog_color.g,
                    scene.fog_color.b,
                );
            }
            if let Some(loc) = &gpu_prog.u_fog_density {
                self.gl.uniform_1_f32(Some(loc), scene.fog_density);
            }
            if let Some(loc) = &gpu_prog.u_fog_type {
                let fog_id = match scene.fog_type {
                    FogType::None => 0.0,
                    FogType::Linear => 1.0,
                    FogType::Exp => 2.0,
                    FogType::Exp2 => 3.0,
                };
                self.gl.uniform_1_f32(Some(loc), fog_id);
            }

            self.gl.bind_vertex_array(Some(gpu_mesh.vao));
            self.gl.draw_elements(
                glow::TRIANGLES,
                gpu_mesh.index_count,
                gpu_mesh.index_type,
                0,
            );
        }
    }

    fn end_pass(&mut self) {
        unsafe {
            // Mali TBDR Optimization: Buang depth tile di akhir frame agar tidak di-store ke RAM
            self.gl.invalidate_framebuffer(glow::FRAMEBUFFER, &[glow::DEPTH_ATTACHMENT]);
        }
    }
}

// ============================================================================
// 5. ANDROID ACTIVITY ENTRYPOINT (`android_main`)
// ============================================================================
#[cfg(target_os = "android")]
#[no_mangle]
pub fn android_main(android_app: android_activity::AndroidApp) {
    use android_activity::input::{InputEvent, KeyAction, Keycode};
    use android_activity::{InputStatus, MainEvent, PollEvent};

    let mut engine = Application::new(GraphicsBackend::GLES3, 1920, 1080);

    // Kamera di Z = +4.0 memandang ke origin (0, 0, 0) via Mat4::look_at
    let mut cam = engine.create_entity("MainCamera");
    cam.position = Vec3::new(0.0, 0.5, 4.0);
    cam.camera = Some(CameraComponent::default());
    engine.add_entity(cam);

    // Sumber cahaya scene yang diteruskan langsung sebagai uniform ke shader PBR
    let mut key_light = engine.create_entity("KeyOmniLight");
    key_light.position = Vec3::new(2.0, 3.5, 3.0);
    key_light.light = Some(LightComponent {
        light_type: LightType::Omni,
        color: Color::new(1.0, 0.96, 0.9, 1.0),
        intensity: 1.45,
        range: 20.0,
        cast_shadows: false,
    });
    engine.add_entity(key_light);

    let sphere_mesh = Arc::new(Mesh::create_sphere(1.0, 24, 24));
    let mut sphere = engine.create_entity("MaliSphere");
    sphere.render = Some(RenderComponent {
        mesh: Arc::clone(&sphere_mesh),
        material: StandardMaterial {
            name: "RedMetal".to_string(),
            diffuse: Color::new(0.95, 0.2, 0.25, 1.0),
            metalness: 0.85,
            gloss: 0.9,
            ..Default::default()
        },
        cast_shadows: false,
    });
    engine.add_entity(sphere);

    let mut egl_ctx: Option<EglContext> = None;
    let mut renderer: Option<Gles3MaliRenderer> = None;
    let mut running = true;
    let mut last_frame = Instant::now();

    while running {
        // Hindari busy-loop 100% CPU saat window/surface belum siap atau sedang background
        let poll_timeout = if renderer.is_some() {
            Duration::from_millis(0)
        } else {
            Duration::from_secs(1)
        };

        android_app.poll_events(Some(poll_timeout), |event| match event {
            PollEvent::Main(MainEvent::InitWindow { .. }) => {
                if let Some(window) = android_app.native_window() {
                    let w = window.width().max(1) as u32;
                    let h = window.height().max(1) as u32;
                    let win_ptr = window.ptr().as_ptr().cast::<c_void>();
                    unsafe {
                        if let Some(mut old_ren) = renderer.take() {
                            old_ren.destroy_all();
                        }
                        egl_ctx = None;

                        match EglContext::new(win_ptr, w, h) {
                            Ok(egl) => match Gles3MaliRenderer::new(&egl) {
                                Ok(mut ren) => {
                                    if let Err(e) = ren.upload_mesh(&sphere_mesh) {
                                        Logger::error(&format!("Mesh upload gagal: {}", e));
                                    }
                                    for shader in engine.shaders.values() {
                                        if let Err(e) = ren.compile_shader(shader) {
                                            Logger::error(&format!("Shader compile gagal: {}", e));
                                        }
                                    }
                                    renderer = Some(ren);
                                    egl_ctx = Some(egl);
                                }
                                Err(e) => Logger::error(&format!("Gles3MaliRenderer init gagal: {}", e)),
                            },
                            Err(e) => Logger::error(&format!("EglContext init gagal: {}", e)),
                        }
                    }
                }
            }
            PollEvent::Main(MainEvent::WindowResized { .. }) => {
                if let (Some(window), Some(egl), Some(ren)) =
                    (android_app.native_window(), &mut egl_ctx, &mut renderer)
                {
                    egl.width = window.width().max(1) as u32;
                    egl.height = window.height().max(1) as u32;
                    ren.aspect_ratio = egl.width as f32 / egl.height as f32;
                    unsafe {
                        ren.gl.viewport(0, 0, egl.width as i32, egl.height as i32);
                    }
                }
            }
            PollEvent::Main(MainEvent::TerminateWindow { .. }) => {
                if let Some(mut old_ren) = renderer.take() {
                    unsafe {
                        old_ren.destroy_all();
                    }
                }
                egl_ctx = None;
            }
            PollEvent::Main(MainEvent::Destroy) => {
                if let Some(mut old_ren) = renderer.take() {
                    unsafe {
                        old_ren.destroy_all();
                    }
                }
                egl_ctx = None;
                running = false;
            }
            _ => {}
        });

        // Tangani tombol Back Android secara aman tanpa meminjam `android_app` di dalam closure
        let mut should_finish = false;
        if let Ok(mut iter) = android_app.input_events_iter() {
            while iter.next(|event| match event {
                InputEvent::KeyEvent(key_event)
                    if key_event.key_code() == Keycode::Back
                        && key_event.action() == KeyAction::Up =>
                {
                    should_finish = true;
                    InputStatus::Handled
                }
                _ => InputStatus::Unhandled,
            }) {}
        }
        if should_finish {
            Logger::info("Tombol Back ditekan; menutup NativeActivity Rust.");
            running = false;
        }
                                    for shader in engine.shaders.values() {
                                        if let Err(e) = ren.compile_shader(shader) {
                                            Logger::error(&format!("Shader compile gagal: {}", e));
                                        }
                                    }
                                    renderer = Some(ren);
                                    egl_ctx = Some(egl);
                                }
                                Err(e) => Logger::error(&format!("Gles3MaliRenderer init gagal: {}", e)),
                            },
                            Err(e) => Logger::error(&format!("EglContext init gagal: {}", e)),
                        }
                    }
                }
            }
            PollEvent::Main(MainEvent::TermWindow { .. }) => {
                renderer = None;
                egl_ctx = None;
            }
            PollEvent::Main(MainEvent::Destroy) => {
                running = false;
            }
            _ => {}
        });

        // Tangani tombol Back Android tanpa meminjam `android_app` di dalam closure iterator
        let mut should_finish = false;
        if let Ok(mut iter) = android_app.input_events_iter() {
            while iter.next(|event| match event {
                InputEvent::KeyEvent(key_event)
                    if key_event.key_code() == Keycode::Back
                        && key_event.action() == KeyAction::Up =>
                {
                    should_finish = true;
                    InputStatus::Handled
                }
                _ => InputStatus::Unhandled,
            }) {}
        }
        if should_finish {
            Logger::info("Tombol Back ditekan; menutup NativeActivity Rust.");
            android_app.finish();
        }

        let now = Instant::now();
        let dt = (now - last_frame).as_secs_f32().min(0.1);
        last_frame = now;

        // Jalankan siklus update engine (input reset, events, audio, dll.)
        engine.update(dt);

        // Jaga sphere tetap di pusat layar sambil berputar mulus pada sumbu Y
        if let Some(ent) = engine.entities.iter_mut().find(|e| e.name == "MaliSphere") {
            ent.position = Vec3::ZERO;
            ent.rotation = Quat::from_euler_angles(0.0, engine.time * 45.0, 0.0);
        }

        if let (Some(egl), Some(ren)) = (&egl_ctx, &mut renderer) {
            ren.aspect_ratio = egl.width as f32 / egl.height.max(1) as f32;
            engine.render_with(ren);
            egl.swap_buffers();
        }
    }
}
