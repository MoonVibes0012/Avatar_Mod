//! ============================================================================
//! GLES3 MALI BACKEND (native-engine/src/gles3_mali_backend.rs)
//! ============================================================================
pub mod playcanvas_core;
pub mod mali_mp3_tuning;
pub mod performance_guard;
pub mod fast_asset_io;
pub mod skinning;
pub mod animation;
pub mod camera;
pub mod input_manager;
pub mod gltf_parser;
pub mod physics;
pub mod llm;
pub mod simd;
pub mod render_opt;

use glow::HasContext;
use mali_mp3_tuning::MaliTuningProfile;
use render_opt::{DrawKey, SkinScratch, UniformCache};
use playcanvas_core::{
    AddressMode, BlendType, Color, CullMode, FilterMode, FogType, IndexData, Mat4, Mesh, PixelFormat,
    RenderBackend, Scene, SceneLightUniform, Shader, StandardMaterial, Texture,
    Vec3, Vertex, mat4_mul, mat4_perspective_gl,
};
use std::collections::HashMap;
use std::ffi::c_void;
use std::mem::{offset_of, size_of};

struct GpuMesh { vao: glow::VertexArray, vbo: glow::Buffer, ibo: glow::Buffer, index_count: i32, index_type: u32 }
struct GpuTexture { texture: glow::Texture }
struct GpuShaderProgram {
    program: glow::Program, u_mvp: Option<glow::UniformLocation>, u_model: Option<glow::UniformLocation>,
    u_normal_mat: Option<glow::UniformLocation>, u_diffuse_color: Option<glow::UniformLocation>,
    u_diffuse_map: Option<glow::UniformLocation>, u_has_diffuse_map: Option<glow::UniformLocation>,
    u_metalness: Option<glow::UniformLocation>, u_gloss: Option<glow::UniformLocation>,
    u_camera_pos: Option<glow::UniformLocation>, u_ambient_color: Option<glow::UniformLocation>,
    u_light_pos_or_dir: Option<glow::UniformLocation>, u_light_color: Option<glow::UniformLocation>,
    u_light_is_dir: Option<glow::UniformLocation>, u_light_range: Option<glow::UniformLocation>,
    u_fog_color: Option<glow::UniformLocation>, u_fog_density: Option<glow::UniformLocation>,
    u_fog_type: Option<glow::UniformLocation>,
    u_skin_matrices: Option<glow::UniformLocation>,
}

pub struct EglContext {
    instance: khronos_egl::Instance<khronos_egl::Static>,
    display: khronos_egl::Display,
    surface: khronos_egl::Surface,
    /// Handle context disimpan hanya untuk RAII: begitu `EglContext` di-drop,
    /// khronos-egl menghancurkan context GL. Jangan dihapus walau tidak dibaca.
    #[allow(dead_code)]
    context: khronos_egl::Context,
    pub width: u32,
    pub height: u32,
}

impl EglContext {
    /// Membuat surface + context EGL dan menjadikannya current di thread ini.
    ///
    /// # Safety
    /// `window` harus pointer `ANativeWindow` (atau native window platform lain)
    /// yang valid dan tetap hidup selama `EglContext` dipakai. Fungsi ini juga
    /// mengubah state global EGL (context current), jadi hanya boleh dipanggil
    /// dari thread pemilik window.
    pub unsafe fn new(window: *mut c_void, width: u32, height: u32) -> Result<Self, String> {
        let instance = khronos_egl::Instance::new(khronos_egl::Static);
        let display = instance.get_display(khronos_egl::DEFAULT_DISPLAY).ok_or("Failed to get EGL display")?;
        instance.initialize(display).map_err(|e| format!("EGL initialize failed: {:?}", e))?;

        let config_attribs = [
            khronos_egl::SURFACE_TYPE, khronos_egl::WINDOW_BIT,
            khronos_egl::RENDERABLE_TYPE, khronos_egl::OPENGL_ES3_BIT,
            khronos_egl::RED_SIZE, 8, khronos_egl::GREEN_SIZE, 8,
            khronos_egl::BLUE_SIZE, 8, khronos_egl::ALPHA_SIZE, 8,
            khronos_egl::DEPTH_SIZE, 24, khronos_egl::NONE
        ];

        let config = instance.choose_first_config(display, &config_attribs).map_err(|e| format!("EGL choose config failed: {:?}", e))?.ok_or("No matching EGL config found")?;
        let surface = instance.create_window_surface(display, config, window as khronos_egl::NativeWindowType, Some(&[khronos_egl::NONE])).map_err(|e| format!("EGL create window surface failed: {:?}", e))?;
        let context = instance.create_context(display, config, None, &[khronos_egl::CONTEXT_CLIENT_VERSION, 3, khronos_egl::NONE]).map_err(|e| format!("EGL create context failed: {:?}", e))?;
        instance.make_current(display, Some(surface), Some(surface), Some(context)).map_err(|e| format!("EGL make current failed: {:?}", e))?;

        Ok(Self { instance, display, surface, context, width, height })
    }

    /// Resolusi alamat fungsi GL lewat EGL.
    ///
    /// # Safety
    /// Pointer hasil harus diinterpretasikan dengan signature yang benar
    /// (loader `glow` bertanggung jawab). Jangan dipanggil setelah context
    /// dihancurkan.
    pub unsafe fn get_proc_address(&self, name: &str) -> *const c_void {
        match self.instance.get_proc_address(name) {
            Some(f) => f as *const c_void,
            None => std::ptr::null(),
        }
    }

    /// Menukar buffer depan/belakang (present frame).
    ///
    /// # Safety
    /// Surface EGL harus masih valid dan thread ini harus memegang context
    /// current; pelanggaran membuat driver crash, bukan error Rust.
    pub unsafe fn swap_buffers(&self) {
        let _ = self.instance.swap_buffers(self.display, self.surface);
    }
}

pub struct Gles3MaliRenderer {
    /// Buffer skinning yang dipakai ulang (nol alokasi per draw).
    skin_scratch: SkinScratch,
    /// Cache uniform skalar: nilai yang tidak berubah tidak dikirim ulang.
    uniform_cache: UniformCache,
    /// Statistik batching untuk panel performa.
    draw_calls: u32,
    batched_draws: u32,
    state_switches: u32,
    last_draw_key: Option<DrawKey>,
    gl: glow::Context, meshes: HashMap<String, GpuMesh>, textures: HashMap<String, GpuTexture>, programs: HashMap<String, GpuShaderProgram>,
    has_astc: bool, active_program: Option<glow::Program>, active_cull: Option<CullMode>, active_blend: Option<BlendType>,
    pub aspect_ratio: f32, view_proj: Mat4, cam_pos: Vec3, ambient_light: Color, primary_light: SceneLightUniform,
    pub tuning: MaliTuningProfile,
}

impl Gles3MaliRenderer {
    /// Membuat renderer GLES3 di atas context EGL yang sudah current.
    ///
    /// # Safety
    /// `egl` harus masih hidup dan current di thread ini; semua panggilan GL
    /// berikutnya mengasumsikan itu.
    pub unsafe fn new(egl: &EglContext) -> Result<Self, String> {
        let gl = glow::Context::from_loader_function(|s| egl.get_proc_address(s));
        let extensions = gl.supported_extensions();
        let has_astc = extensions.iter().any(|e| e.contains("ASTC"));

        let renderer_str = gl.get_parameter_string(glow::RENDERER);
        let tuning_profile = MaliTuningProfile::detect(&renderer_str);

        gl.enable(glow::DEPTH_TEST); gl.depth_func(glow::LEQUAL); gl.viewport(0, 0, egl.width as i32, egl.height as i32);

        Ok(Self {
            skin_scratch: SkinScratch::default(),
            uniform_cache: UniformCache::new(24),
            draw_calls: 0,
            batched_draws: 0,
            state_switches: 0,
            last_draw_key: None,
            gl, meshes: HashMap::new(), textures: HashMap::new(), programs: HashMap::new(), has_astc, active_program: None, active_cull: None, active_blend: None,
            aspect_ratio: egl.width as f32 / egl.height.max(1) as f32, view_proj: Mat4::IDENTITY, cam_pos: Vec3::ZERO,
            ambient_light: Color::new(0.2, 0.2, 0.25, 1.0), primary_light: SceneLightUniform::default(),
            tuning: tuning_profile,
        })
    }

    /// Mengunggah `Texture` ke GPU (idempoten per nama).
    ///
    /// # Safety
    /// Memerlukan context GL current; objek GL yang dibuat terikat pada context
    /// tersebut dan tidak boleh dipakai setelah `destroy_all()`/context hilang.
    pub unsafe fn upload_texture(&mut self, tex: &Texture) -> Result<(), String> {
        if self.textures.contains_key(&tex.name) || tex.data.is_empty() { return Ok(()); }
        let gl_tex = self.gl.create_texture()?;
        self.gl.bind_texture(glow::TEXTURE_2D, Some(gl_tex));
        let min_filter = match tex.sampler.min_filter { FilterMode::Nearest => glow::NEAREST, FilterMode::Linear => glow::LINEAR, FilterMode::LinearMipmapLinear => if tex.mip_count > 1 { glow::LINEAR_MIPMAP_LINEAR } else { glow::LINEAR } };
        let mag_filter = match tex.sampler.mag_filter { FilterMode::Nearest => glow::NEAREST, _ => glow::LINEAR };
        let wrap_s = match tex.sampler.address_u { AddressMode::Repeat => glow::REPEAT, AddressMode::ClampToEdge => glow::CLAMP_TO_EDGE, AddressMode::MirroredRepeat => glow::MIRRORED_REPEAT };
        let wrap_t = match tex.sampler.address_v { AddressMode::Repeat => glow::REPEAT, AddressMode::ClampToEdge => glow::CLAMP_TO_EDGE, AddressMode::MirroredRepeat => glow::MIRRORED_REPEAT };

        self.gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MIN_FILTER, min_filter as i32);
        self.gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MAG_FILTER, mag_filter as i32);
        self.gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_WRAP_S, wrap_s as i32);
        self.gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_WRAP_T, wrap_t as i32);

        match tex.format {
            PixelFormat::R8G8B8A8 => {
                self.gl.tex_image_2d(glow::TEXTURE_2D, 0, glow::RGBA8 as i32, tex.width as i32, tex.height as i32, 0, glow::RGBA, glow::UNSIGNED_BYTE, glow::PixelUnpackData::Slice(Some(&tex.data)));
                if tex.mip_count > 1 { self.gl.generate_mipmap(glow::TEXTURE_2D); }
            }
            PixelFormat::R8G8B8 => {
                self.gl.tex_image_2d(glow::TEXTURE_2D, 0, glow::RGB8 as i32, tex.width as i32, tex.height as i32, 0, glow::RGB, glow::UNSIGNED_BYTE, glow::PixelUnpackData::Slice(Some(&tex.data)));
                if tex.mip_count > 1 { self.gl.generate_mipmap(glow::TEXTURE_2D); }
            }
            PixelFormat::Astc4x4Rgba | PixelFormat::Astc6x6Rgba => {
                if !self.has_astc { self.gl.delete_texture(gl_tex); return Err(format!("No ASTC for {}", tex.name)); }
                let (fmt, bw, bh) = if tex.format == PixelFormat::Astc4x4Rgba { (glow::COMPRESSED_RGBA_ASTC_4x4_KHR, 4usize, 4usize) } else { (glow::COMPRESSED_RGBA_ASTC_6x6_KHR, 6usize, 6usize) };
                let mut offset = 0usize;
                for level in 0..tex.mip_count.max(1) {
                    let mw = (tex.width >> level).max(1) as usize; let mh = (tex.height >> level).max(1) as usize;
                    let size = mw.div_ceil(bw) * mh.div_ceil(bh) * 16;
                    if offset + size > tex.data.len() { break; }
                    self.gl.compressed_tex_image_2d(
                        glow::TEXTURE_2D, level as i32, fmt as i32, mw as i32, mh as i32, 0, size as i32,
                        &tex.data[offset..offset + size]
                    );
                    offset += size;
                }
            }
            _ => { self.gl.delete_texture(gl_tex); return Err(format!("Format {:?} unsupported", tex.format)); }
        }
        self.gl.bind_texture(glow::TEXTURE_2D, None);
        self.textures.insert(tex.name.clone(), GpuTexture { texture: gl_tex });
        Ok(())
    }

    /// Menghapus seluruh objek GPU yang dikelola renderer.
    ///
    /// # Safety
    /// Harus dipanggil saat context GL masih current. Setelah itu semua nama
    /// GL di struct ini menggantung dan tidak boleh dipakai lagi.
    pub unsafe fn destroy_all(&mut self) {
        for (_, m) in self.meshes.drain() { self.gl.delete_vertex_array(m.vao); self.gl.delete_buffer(m.vbo); self.gl.delete_buffer(m.ibo); }
        for (_, t) in self.textures.drain() { self.gl.delete_texture(t.texture); }
        for (_, p) in self.programs.drain() { self.gl.delete_program(p.program); }
    }

    /// Mengunggah vertex/index buffer `Mesh` ke GPU (idempoten per nama).
    ///
    /// # Safety
    /// Memerlukan context GL current; `mesh.vertex_buffer` harus berisi data
    /// `Vertex` yang padat (repr(C)) karena dikirim sebagai byte mentah.
    pub unsafe fn upload_mesh(&mut self, mesh: &Mesh) -> Result<(), String> {
        if self.meshes.contains_key(&mesh.name) { return Ok(()); }
        let vao = self.gl.create_vertex_array()?; let vbo = self.gl.create_buffer()?; let ibo = self.gl.create_buffer()?;
        self.gl.bind_vertex_array(Some(vao)); self.gl.bind_buffer(glow::ARRAY_BUFFER, Some(vbo));
        let verts = &mesh.vertex_buffer.vertices;
        let bytes = std::slice::from_raw_parts(verts.as_ptr() as *const u8, verts.len() * size_of::<Vertex>());
        self.gl.buffer_data_u8_slice(glow::ARRAY_BUFFER, bytes, glow::STATIC_DRAW);
        let stride = size_of::<Vertex>() as i32;

        self.gl.enable_vertex_attrib_array(0); self.gl.vertex_attrib_pointer_f32(0, 3, glow::FLOAT, false, stride, offset_of!(Vertex, position) as i32);
        self.gl.enable_vertex_attrib_array(1); self.gl.vertex_attrib_pointer_f32(1, 3, glow::FLOAT, false, stride, offset_of!(Vertex, normal) as i32);
        self.gl.enable_vertex_attrib_array(2); self.gl.vertex_attrib_pointer_f32(2, 2, glow::FLOAT, false, stride, offset_of!(Vertex, uv) as i32);

        self.gl.enable_vertex_attrib_array(3);
        self.gl.vertex_attrib_pointer_f32(3, 4, glow::UNSIGNED_SHORT, false, stride, offset_of!(Vertex, joints) as i32);
        self.gl.enable_vertex_attrib_array(4);
        self.gl.vertex_attrib_pointer_f32(4, 4, glow::FLOAT, false, stride, offset_of!(Vertex, weights) as i32);

        self.gl.bind_buffer(glow::ELEMENT_ARRAY_BUFFER, Some(ibo));
        let (count, ty) = match &mesh.index_buffer.data {
            IndexData::U16(i) => { self.gl.buffer_data_u8_slice(glow::ELEMENT_ARRAY_BUFFER, std::slice::from_raw_parts(i.as_ptr() as *const u8, i.len() * 2), glow::STATIC_DRAW); (i.len() as i32, glow::UNSIGNED_SHORT) }
            IndexData::U32(i) => { self.gl.buffer_data_u8_slice(glow::ELEMENT_ARRAY_BUFFER, std::slice::from_raw_parts(i.as_ptr() as *const u8, i.len() * 4), glow::STATIC_DRAW); (i.len() as i32, glow::UNSIGNED_INT) }
        };
        self.gl.bind_vertex_array(None);
        self.meshes.insert(mesh.name.clone(), GpuMesh { vao, vbo, ibo, index_count: count, index_type: ty });
        Ok(())
    }

    /// Mengompilasi program shader GLSL ES (idempoten per nama).
    ///
    /// # Safety
    /// Memerlukan context GL current; program hasil terikat pada context itu.
    pub unsafe fn compile_shader(&mut self, s: &Shader) -> Result<(), String> {
        if self.programs.contains_key(&s.name) { return Ok(()); }
        let p = self.gl.create_program()?; let vs = self.gl.create_shader(glow::VERTEX_SHADER)?;
        self.gl.shader_source(vs, &s.vertex_code); self.gl.compile_shader(vs);
        if !self.gl.get_shader_compile_status(vs) { let e = self.gl.get_shader_info_log(vs); self.gl.delete_shader(vs); return Err(e); }
        let fs = self.gl.create_shader(glow::FRAGMENT_SHADER)?;
        self.gl.shader_source(fs, &s.fragment_code); self.gl.compile_shader(fs);
        if !self.gl.get_shader_compile_status(fs) { let e = self.gl.get_shader_info_log(fs); self.gl.delete_shader(fs); return Err(e); }
        self.gl.attach_shader(p, vs); self.gl.attach_shader(p, fs); self.gl.link_program(p); self.gl.delete_shader(vs); self.gl.delete_shader(fs);
        if !self.gl.get_program_link_status(p) { return Err(self.gl.get_program_info_log(p)); }

        let get = |n: &str| self.gl.get_uniform_location(p, n);
        self.programs.insert(s.name.clone(), GpuShaderProgram {
            program: p, u_mvp: get("matrix_mvp"), u_model: get("matrix_model"), u_normal_mat: get("matrix_normal"),
            u_diffuse_color: get("u_diffuseColor"), u_diffuse_map: get("u_diffuseMap"), u_has_diffuse_map: get("u_hasDiffuseMap"),
            u_metalness: get("u_metalness"), u_gloss: get("u_gloss"), u_camera_pos: get("u_cameraPos"),
            u_ambient_color: get("u_ambientColor"), u_light_pos_or_dir: get("u_lightPosOrDir"), u_light_color: get("u_lightColor"),
            u_light_is_dir: get("u_lightIsDir"), u_light_range: get("u_lightRange"), u_fog_color: get("u_fogColor"),
            u_fog_density: get("u_fogDensity"), u_fog_type: get("u_fogType"),
            u_skin_matrices: get("u_skinMatrices"),
        });
        Ok(())
    }
}

impl RenderBackend for Gles3MaliRenderer {
    fn begin_pass(&mut self, clear: Option<Color>, cam: Vec3, fov: f32, far: f32, amb: Color, light: SceneLightUniform) {
        unsafe {
            if let Some(c) = clear { self.gl.clear_color(c.r, c.g, c.b, c.a); self.gl.clear(glow::COLOR_BUFFER_BIT | glow::DEPTH_BUFFER_BIT); }
            else { self.gl.clear(glow::DEPTH_BUFFER_BIT); }
        }
        self.active_program = None; self.active_cull = None; self.active_blend = None; self.cam_pos = cam;
        self.draw_calls = 0; self.batched_draws = 0; self.state_switches = 0; self.last_draw_key = None; self.ambient_light = amb; self.primary_light = light;
        let proj = mat4_perspective_gl(fov, self.aspect_ratio, 0.1, far);
        let view = Mat4::look_at(cam, Vec3::ZERO, Vec3::UP);
        self.view_proj = mat4_mul(&proj, &view);
    }

    fn execute_draw(&mut self, mesh: &Mesh, mat: &StandardMaterial, sh: &Shader, scene: &Scene, wm: &Mat4, skin_matrices: &[Mat4]) {
        let Some(gm) = self.meshes.get(&mesh.name) else { return; };
        let Some(gp) = self.programs.get(&sh.name) else { return; };
        unsafe {
            if self.active_program != Some(gp.program) { self.gl.use_program(Some(gp.program)); self.active_program = Some(gp.program); }
            if self.active_cull != Some(mat.cull) {
                match mat.cull { CullMode::None => self.gl.disable(glow::CULL_FACE), CullMode::Back => { self.gl.enable(glow::CULL_FACE); self.gl.cull_face(glow::BACK); }, CullMode::Front => { self.gl.enable(glow::CULL_FACE); self.gl.cull_face(glow::FRONT); }, CullMode::FrontAndBack => {} }
                self.active_cull = Some(mat.cull);
            }
            if self.active_blend != Some(mat.blend_type) {
                match mat.blend_type { BlendType::None => self.gl.disable(glow::BLEND), BlendType::Normal => { self.gl.enable(glow::BLEND); self.gl.blend_func(glow::SRC_ALPHA, glow::ONE_MINUS_SRC_ALPHA); }, BlendType::Additive => { self.gl.enable(glow::BLEND); self.gl.blend_func(glow::SRC_ALPHA, glow::ONE); }, BlendType::Multiply => { self.gl.enable(glow::BLEND); self.gl.blend_func(glow::DST_COLOR, glow::ZERO); } }
                self.active_blend = Some(mat.blend_type);
            }
            // MVP lewat jalur NEON (aarch64) / skalar (host) — hasil identik
            // dengan mat4_mul referensi, diuji di simd.rs.
            let mvp = crate::simd::mat4_mul(&self.view_proj, wm);
            // Program berubah → cache uniform lama tidak berlaku.
            self.uniform_cache.use_program(hash_key(&sh.name));
            if let Some(l) = &gp.u_mvp { self.gl.uniform_matrix_4_f32_slice(Some(l), false, &mvp.data); }
            if let Some(l) = &gp.u_model { self.gl.uniform_matrix_4_f32_slice(Some(l), false, &wm.data); }
            if let Some(l) = &gp.u_normal_mat { let nm = wm.normal_matrix_3x3(); self.gl.uniform_matrix_3_f32_slice(Some(l), false, &nm); }
            if let Some(l) = &gp.u_diffuse_color { let d = mat.diffuse; self.gl.uniform_4_f32(Some(l), d.r, d.g, d.b, d.a); }
            if let Some(gt) = mat.diffuse_map.as_ref().and_then(|t| self.textures.get(&t.name)) {
                self.gl.active_texture(glow::TEXTURE0); self.gl.bind_texture(glow::TEXTURE_2D, Some(gt.texture));
                if let Some(l) = &gp.u_diffuse_map { self.gl.uniform_1_i32(Some(l), 0); }
                if let Some(l) = &gp.u_has_diffuse_map { self.gl.uniform_1_f32(Some(l), 1.0); }
            } else if let Some(l) = &gp.u_has_diffuse_map { self.gl.uniform_1_f32(Some(l), 0.0); }
            // Nilai material sering sama antar-draw (avatar memakai satu
            // material). Cache mencegah 2 panggilan driver per draw.
            if let Some(l) = &gp.u_metalness {
                if self.uniform_cache.changed(1, mat.metalness) { self.gl.uniform_1_f32(Some(l), mat.metalness); }
            }
            if let Some(l) = &gp.u_gloss {
                if self.uniform_cache.changed(2, mat.gloss) { self.gl.uniform_1_f32(Some(l), mat.gloss); }
            }
            if let Some(l) = &gp.u_camera_pos { self.gl.uniform_3_f32(Some(l), self.cam_pos.x, self.cam_pos.y, self.cam_pos.z); }
            if let Some(l) = &gp.u_ambient_color { self.gl.uniform_3_f32(Some(l), self.ambient_light.r, self.ambient_light.g, self.ambient_light.b); }
            if let Some(l) = &gp.u_light_pos_or_dir { let lp = self.primary_light.direction_or_pos; self.gl.uniform_3_f32(Some(l), lp.x, lp.y, lp.z); }
            if let Some(l) = &gp.u_light_color { let lc = self.primary_light.color; let i = self.primary_light.intensity; self.gl.uniform_3_f32(Some(l), lc.r * i, lc.g * i, lc.b * i); }
            if let Some(l) = &gp.u_light_is_dir { self.gl.uniform_1_f32(Some(l), if self.primary_light.is_directional { 1.0 } else { 0.0 }); }
            if let Some(l) = &gp.u_light_range { self.gl.uniform_1_f32(Some(l), self.primary_light.range); }
            if let Some(l) = &gp.u_fog_color { self.gl.uniform_3_f32(Some(l), scene.fog_color.r, scene.fog_color.g, scene.fog_color.b); }
            if let Some(l) = &gp.u_fog_density { self.gl.uniform_1_f32(Some(l), scene.fog_density); }
            if let Some(l) = &gp.u_fog_type { let id = match scene.fog_type { FogType::None => 0.0, FogType::Linear => 1.0, FogType::Exp => 2.0, FogType::Exp2 => 3.0 }; self.gl.uniform_1_f32(Some(l), id); }

            if let Some(loc) = &gp.u_skin_matrices {
                // Buffer 128×16 dipakai ulang; slot joint nyata ditimpa, sisanya
                // identitas agar vertex berbobot tidak jatuh ke origin.
                let flat_data = self.skin_scratch.fill(skin_matrices);
                self.gl.uniform_matrix_4_f32_slice(Some(loc), false, flat_data);
            }

            self.gl.bind_vertex_array(Some(gm.vao)); self.gl.draw_elements(glow::TRIANGLES, gm.index_count, gm.index_type, 0);
            self.count_draw(DrawKey {
                program: hash_key(&sh.name),
                material: mat as *const _ as usize as u32,
                mesh: hash_key(&mesh.name),
            });
        }
    }
    fn end_pass(&mut self) {
        unsafe {
            MaliTuningProfile::apply_tbdr_optimizations(&self.gl);
        }
    }
}

/// Hash stabil untuk nama shader/mesh (FNV-1a 32-bit). Dipakai sebagai kunci
/// batching, bukan untuk keamanan.
pub fn hash_key(s: &str) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for b in s.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(0x01000193);
    }
    h
}

impl Gles3MaliRenderer {
    /// Catat satu draw dan hitung seberapa efektif pengelompokannya.
    fn count_draw(&mut self, key: DrawKey) {
        self.draw_calls += 1;
        if let Some(prev) = self.last_draw_key {
            if prev == key {
                self.batched_draws += 1;
            } else {
                if prev.program != key.program { self.state_switches += 1; }
                if prev.material != key.material { self.state_switches += 1; }
                if prev.mesh != key.mesh { self.state_switches += 1; }
            }
        }
        self.last_draw_key = Some(key);
    }

    /// Statistik frame terakhir — dibaca panel performa lewat JNI.
    pub fn draw_stats_json(&self) -> String {
        let (hits, misses) = self.uniform_cache.stats();
        format!(
            "{{\"draws\":{},\"batched\":{},\"batches\":{},\"state_switches\":{},\"uniform_hits\":{},\"uniform_sent\":{},\"skin_slots\":{}}}",
            self.draw_calls,
            self.batched_draws,
            self.draw_calls.saturating_sub(self.batched_draws),
            self.state_switches,
            hits,
            misses,
            self.skin_scratch.cap()
        )
    }
}

#[cfg(target_os = "android")]
#[no_mangle]
pub fn android_main(android_app: android_activity::AndroidApp) {
    use android_activity::input::{InputEvent, KeyAction, Keycode, MotionAction};
    use android_activity::{InputStatus, MainEvent, PollEvent};
    let mut engine = Application::new(GraphicsBackend::GLES3, 1920, 1080);

    let mut cam = engine.create_entity("MainCamera");
    cam.position = Vec3::new(0.0, 0.5, 4.0);
    cam.camera = Some(CameraComponent::default());
    engine.add_entity(cam);

    let mut light = engine.create_entity("KeyLight");
    light.position = Vec3::new(2.0, 3.5, 3.0);
    light.light = Some(LightComponent { light_type: LightType::Omni, color: Color::new(1.0, 0.96, 0.9, 1.0), intensity: 1.45, range: 20.0, cast_shadows: false });
    engine.add_entity(light);

    // Urutan kandidat berkas model di dataDir. Parser gltf mendeteksi format dari magic
    // bytes (bukan ekstensi), sehingga .glb/.vrm/.gltf semuanya terbaca dari model.bin.
    // Jangan meng-hardcode applicationId: path ini harus mengikuti internal/external dir APK.
    let data_dirs: Vec<PathBuf> = [
        android_app.internal_data_path(),
        android_app.external_data_path(),
    ]
    .into_iter()
    .flatten()
    .collect();
    if let Some(dir) = data_dirs.first() {
        let _ = std::fs::create_dir_all(dir);
    }
    let model_names = ["model.bin", "model.vrm", "model.glb"];
    let candidate_paths: Vec<PathBuf> = data_dirs
        .iter()
        .flat_map(|dir| model_names.iter().map(move |name| dir.join(name)))
        .collect();
    let fallback_dir = data_dirs
        .first()
        .cloned()
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let file_path = candidate_paths
        .iter()
        .find(|path| path.exists())
        .cloned()
        .unwrap_or_else(|| fallback_dir.join("model.bin"));
    let mut model_loaded = false;
    let mut loaded_skeleton: Option<skinning::Skeleton> = None;

    // Pinjam path, jangan pindahkan: file_path masih dipakai untuk log di kedua cabang match.
    match gltf_parser::load_gltf(&file_path) {
        Ok(loaded) => {
            println!("[GLTF] Berhasil memuat {} mesh dari {}", loaded.meshes.len(), file_path.display());
            // Render SEMUA primitive/mesh (sebelumnya hanya mesh pertama).
            for (idx, mesh) in loaded.meshes.iter().enumerate() {
                let mut model_entity = engine.create_entity(&format!("LoadedVRM_{}", idx));
                model_entity.position = Vec3::ZERO;
                model_entity.render = Some(RenderComponent {
                    mesh: Arc::clone(mesh),
                    material: StandardMaterial {
                        name: format!("VRM_Mat_{}", idx),
                        ..Default::default()
                    },
                    cast_shadows: true,
                    skin_matrices: Vec::new(),
                });
                engine.add_entity(model_entity);
            }
            model_loaded = !loaded.meshes.is_empty();
            loaded_skeleton = loaded.skeleton;
        }
        Err(e) => {
            println!("[GLTF] Gagal memuat model {}: {}", file_path.display(), e);
        }
    }

    if !model_loaded {
        println!("[GLTF] Model tidak tersedia atau gagal diparse; memakai sphere fallback (demo).");
        let sphere_mesh = Arc::new(Mesh::create_sphere(1.0, 24, 24));
        let mut sphere = engine.create_entity("MaliSphere");
        sphere.render = Some(RenderComponent {
            mesh: Arc::clone(&sphere_mesh),
            material: StandardMaterial { name: "RedMetal".into(), diffuse: Color::new(0.95, 0.2, 0.25, 1.0), metalness: 0.85, gloss: 0.9, ..Default::default() },
            cast_shadows: false,
            skin_matrices: Vec::new(),
        });
        engine.add_entity(sphere);

        let test_path = fallback_dir.join("test_mesh.vtfmesh");
        match fast_asset_io::export_mesh_fast(&test_path, &sphere_mesh) {
            Ok(_) => println!("[FAST IO TEST] Export BERHASIL: {}", test_path.display()),
            Err(e) => println!("[FAST IO TEST] Export GAGAL: {}", e),
        }
        match fast_asset_io::import_mesh_fast(&test_path) {
            Ok(loaded_mesh) => {
                println!("[FAST IO TEST] Import BERHASIL ({} vertices)", loaded_mesh.vertex_buffer.vertices.len());
                let mut test_sphere = engine.create_entity("LoadedSphere");
                test_sphere.position = Vec3::new(2.0, 0.0, 0.0);
                test_sphere.render = Some(RenderComponent { mesh: Arc::new(loaded_mesh), material: StandardMaterial::default(), cast_shadows: true, skin_matrices: Vec::new() });
                engine.add_entity(test_sphere);
            },
            Err(e) => println!("[FAST IO TEST] Import GAGAL: {}", e),
        }
    }

    let mut egl_ctx: Option<EglContext> = None;
    let mut renderer: Option<Gles3MaliRenderer> = None;
    let mut running = true;
    let mut last_frame = Instant::now();
    let mut perf_guard = PerformanceGuard::new(60.0);
    let mut camera_rig = camera::OrbitCamera::new(1920.0 / 1080.0);
    let mut input_mgr = input_manager::InputManager::new();
    let mut physics_sys = physics::PhysicsSystem::new();

    while running {
        let timeout = if renderer.is_some() { Duration::from_millis(0) } else { Duration::from_secs(1) };

        android_app.poll_events(Some(timeout), |event| match event {
            PollEvent::Main(MainEvent::InitWindow { .. }) => {
                if let Some(win) = android_app.native_window() {
                    let w = win.width().max(1) as u32;
                    let h = win.height().max(1) as u32;
                    unsafe {
                        if let Some(mut old) = renderer.take() { old.destroy_all(); }
                        egl_ctx = None;
                        match EglContext::new(win.ptr().as_ptr().cast::<c_void>(), w, h) {
                            Ok(egl) => match Gles3MaliRenderer::new(&egl) {
                                Ok(mut ren) => {
                                    camera_rig.resize(egl.width as f32, egl.height as f32);
                                    if ren.tuning.is_mp3_series {
                                        let nw = (egl.width as f32 * ren.tuning.max_pixel_ratio) as u32;
                                        let nh = (egl.height as f32 * ren.tuning.max_pixel_ratio) as u32;
                                        ren.gl.viewport(0, 0, nw as i32, nh as i32);
                                        println!("[MALI TUNING] Resolusi di-set ke {}x{}", nw, nh);
                                    }

                                    for entity in &engine.entities {
                                        if let Some(render) = &entity.render {
                                            if let Err(e) = ren.upload_mesh(&render.mesh) { Logger::error(&format!("Mesh err: {}", e)); }
                                            if let Some(texture) = &render.material.diffuse_map {
                                                if let Err(e) = ren.upload_texture(texture) { Logger::error(&format!("Texture err: {}", e)); }
                                            }
                                        }
                                    }

                                    for sh in engine.shaders.values() {
                                        if let Err(e) = ren.compile_shader(sh) { Logger::error(&format!("Shader err: {}", e)); }
                                    }
                                    renderer = Some(ren);
                                    egl_ctx = Some(egl);
                                }
                                Err(e) => Logger::error(&format!("Renderer err: {}", e)),
                            },
                            Err(e) => Logger::error(&format!("EGL err: {}", e)),
                        }
                    }
                }
            }
            PollEvent::Main(MainEvent::WindowResized { .. }) => {
                if let (Some(win), Some(egl), Some(ren)) = (android_app.native_window(), &mut egl_ctx, &mut renderer) {
                    egl.width = win.width().max(1) as u32;
                    egl.height = win.height().max(1) as u32;
                    ren.aspect_ratio = egl.width as f32 / egl.height as f32;
                    camera_rig.resize(egl.width as f32, egl.height as f32);
                    let nw = if ren.tuning.is_mp3_series { (egl.width as f32 * ren.tuning.max_pixel_ratio) as u32 } else { egl.width };
                    let nh = if ren.tuning.is_mp3_series { (egl.height as f32 * ren.tuning.max_pixel_ratio) as u32 } else { egl.height };
                    unsafe { ren.gl.viewport(0, 0, nw as i32, nh as i32); }
                }
            }
            PollEvent::Main(MainEvent::TerminateWindow { .. }) => {
                if let Some(mut old) = renderer.take() { unsafe { old.destroy_all(); } }
                egl_ctx = None;
            }
            PollEvent::Main(MainEvent::Destroy) => {
                if let Some(mut old) = renderer.take() { unsafe { old.destroy_all(); } }
                egl_ctx = None;
                running = false;
            }
            _ => {}
        });

        let mut should_finish = false;
        input_mgr.begin_frame();

        if let Ok(mut iter) = android_app.input_events_iter() {
            while iter.next(|event| match event {
                InputEvent::KeyEvent(k) if k.key_code() == Keycode::Back && k.action() == KeyAction::Up => {
                    should_finish = true;
                    InputStatus::Handled
                }
                InputEvent::MotionEvent(motion) => {
                    let action = match motion.action() {
                        MotionAction::Down => input_manager::TouchAction::Down,
                        MotionAction::Move => input_manager::TouchAction::Move,
                        MotionAction::Up => input_manager::TouchAction::Up,
                        MotionAction::Cancel => input_manager::TouchAction::Cancel,
                        _ => input_manager::TouchAction::Move,
                    };
                    let ptr_idx = motion.pointer_index();
                    let pointer = motion.pointer_at_index(ptr_idx);
                    input_mgr.handle_touch(input_manager::TouchInput {
                        action,
                        pointer_id: ptr_idx as u64,
                        x: pointer.x(),
                        y: pointer.y(),
                    });
                    InputStatus::Handled
                }
                _ => InputStatus::Unhandled,
            }) {}
        }
        if should_finish {
            Logger::info("Back pressed; exiting.");
            running = false;
        }

        let now = Instant::now();
        let raw_dt = (now - last_frame).as_secs_f32();
        last_frame = now;

        let safe_dt = perf_guard.update(raw_dt);
        engine.update(safe_dt);

        if let Some(ref mut skel) = loaded_skeleton {
            physics_sys.update(safe_dt, skel);
            // SkinMatrix = WorldTransform * InverseBindPose; dikirim ke setiap
            // entitas model supaya vertex ber-tulang ter-deformasi, bukan berdiam di bind pose.
            let skin_matrices = skel.get_skinning_matrices();
            if skin_matrices.len() > MAX_BONES {
                Logger::error(&format!(
                    "Skin matrix {} melebihi {} slot; frame ini tidak mengirim matrix rig.",
                    skin_matrices.len(),
                    MAX_BONES
                ));
            } else if !skin_matrices.is_empty() {
                for ent in engine.entities.iter_mut() {
                    if ent.name.starts_with("LoadedVRM_") {
                        if let Some(ref mut render_comp) = ent.render {
                            render_comp.skin_matrices = skin_matrices.clone();
                        }
                    }
                }
            }
        }

        if input_mgr.is_dragging {
            camera_rig.rotate(input_mgr.drag_delta.x, input_mgr.drag_delta.y);
        }
        if input_mgr.is_pinching {
            camera_rig.zoom(input_mgr.pinch_delta);
        }

        if let Some(e) = engine.entities.iter_mut().find(|e| e.name == "MaliSphere") {
            e.position = Vec3::ZERO;
            e.rotation = Quat::from_euler_angles(0.0, engine.time * 45.0, 0.0);
        }

        let new_cam_pos = camera_rig.get_position();
        if let Some(main_cam) = engine.entities.iter_mut().find(|c| c.name == "MainCamera") {
            main_cam.position = new_cam_pos;
        }

        if let (Some(egl), Some(ren)) = (&egl_ctx, &mut renderer) {
            ren.aspect_ratio = egl.width as f32 / egl.height.max(1) as f32;
            engine.render_with(ren);
            unsafe { egl.swap_buffers(); }
        }
    }
}