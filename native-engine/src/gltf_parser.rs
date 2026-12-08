//! ============================================================================
//! GLTF / VRM PARSER (native-engine/src/gltf_parser.rs)
//! ============================================================================
use std::sync::Arc;

use crate::playcanvas_core::{Mesh, Vertex, Mat4};
use crate::skinning::{Bone, Skeleton};

pub struct LoadedModel {
    pub meshes: Vec<Arc<Mesh>>,
    pub skeleton: Option<Skeleton>,
}

pub fn load_gltf(path: &str) -> Result<LoadedModel, String> {
    let (document, buffers, _images) = gltf::import(path)
        .map_err(|e| format!("Gagal membaca file GLTF/GLB: {:?}", e))?;

    // === 1. EKSTRAK SKELETON ===
    let mut skeleton_opt = None;
    if let Some(skin) = document.skins().next() {
        let mut skeleton = Skeleton::new();

        // Baca inverse bind matrices
        let ibms: Vec<Mat4> = skin.reader(|buffer| Some(&buffers[buffer.index()]))
            .read_inverse_bind_matrices()
            .map(|iter| iter.map(|m| {
                // m adalah [[f32; 4]; 4] (row-major)
                let mut arr = [0.0; 16];
                for row in 0..4 {
                    for col in 0..4 {
                        arr[col * 4 + row] = m[row][col]; // transpose ke column-major
                    }
                }
                Mat4 { data: arr }
            }).collect())
            .unwrap_or_default();

        // Kumpulkan semua node joint beserta indeksnya
        let joints_vec: Vec<_> = skin.joints().collect();

        // Bangun peta: node_index -> parent_node_index (dari seluruh document)
        let mut parent_map: std::collections::HashMap<usize, usize> = std::collections::HashMap::new();
        for node in document.nodes() {
            for child in node.children() {
                parent_map.insert(child.index(), node.index());
            }
        }

        for (i, joint_node) in joints_vec.iter().enumerate() {
            let name = joint_node.name().unwrap_or("Bone").to_string();

            // Cari parent di dalam daftar joints (bukan di seluruh hierarchy)
            let parent_node_idx = parent_map.get(&joint_node.index()).copied();
            let parent_index = parent_node_idx.and_then(|p_idx| {
                joints_vec.iter().position(|j| j.index() == p_idx)
            });

            // Baca transformasi lokal
            // .matrix() mengembalikan [[f32; 4]; 4] langsung
            let matrix = joint_node.transform().matrix();
            let is_identity_matrix = matrix[0][0] == 1.0 && matrix[1][1] == 1.0
                && matrix[2][2] == 1.0 && matrix[3][3] == 1.0
                && matrix[0][1] == 0.0 && matrix[0][2] == 0.0 && matrix[0][3] == 0.0
                && matrix[1][0] == 0.0 && matrix[1][2] == 0.0 && matrix[1][3] == 0.0
                && matrix[2][0] == 0.0 && matrix[2][1] == 0.0 && matrix[2][3] == 0.0
                && matrix[3][0] == 0.0 && matrix[3][1] == 0.0 && matrix[3][2] == 0.0;

            let local_transform = if !is_identity_matrix {
                // Pakai matrix jika ada
                let mut arr = [0.0; 16];
                for row in 0..4 {
                    for col in 0..4 {
                        arr[col * 4 + row] = matrix[row][col];
                    }
                }
                Mat4 { data: arr }
            } else {
                // Fallback: pakai decomposed (T, R, S)
                let (t, r, s) = joint_node.transform().decomposed();
                let tv = crate::playcanvas_core::Vec3::new(t[0], t[1], t[2]);
                let rv = crate::playcanvas_core::Quat { x: r[0], y: r[1], z: r[2], w: r[3] };
                let sv = crate::playcanvas_core::Vec3::new(s[0], s[1], s[2]);
                Mat4::set_trs(tv, rv, sv)
            };

            skeleton.bones.push(Bone {
                name,
                parent_index,
                local_transform,
                world_transform: local_transform,
                bind_pose_inverse: if i < ibms.len() { ibms[i] } else { Mat4::IDENTITY },
            });
        }
        skeleton.update_world_transforms();
        skeleton_opt = Some(skeleton);
    }

    // === 2. EKSTRAK MESH ===
    let mut meshes = Vec::new();

    for mesh in document.meshes() {
        for (prim_index, primitive) in mesh.primitives().enumerate() {
            if primitive.mode() != gltf::mesh::Mode::Triangles {
                continue;
            }

            let reader = primitive.reader(|buffer| Some(&buffers[buffer.index()]));

            let positions = reader.read_positions().ok_or("Mesh tidak punya posisi")?;
            let mut verts: Vec<Vertex> = positions.map(|p| Vertex {
                position: p,
                normal: [0.0, 1.0, 0.0],
                uv: [0.0, 0.0],
                joints: [0; 4],
                weights: [0.0; 4],
            }).collect();

            if let Some(normals) = reader.read_normals() {
                for (i, n) in normals.enumerate() {
                    if i < verts.len() { verts[i].normal = n; }
                }
            }

            if let Some(uvs) = reader.read_tex_coords(0) {
                for (i, uv) in uvs.into_f32().enumerate() {
                    if i < verts.len() { verts[i].uv = uv; }
                }
            }

            if let Some(joints) = reader.read_joints(0) {
                for (i, j) in joints.into_u16().enumerate() {
                    if i < verts.len() { verts[i].joints = j; }
                }
            }

            if let Some(weights) = reader.read_weights(0) {
                for (i, w) in weights.into_f32().enumerate() {
                    if i < verts.len() { verts[i].weights = w; }
                }
            }

            let indices: Vec<u32> = if let Some(indices) = reader.read_indices() {
                indices.into_u32().collect()
            } else {
                (0..verts.len() as u32).collect()
            };

            let mesh_name = format!("{}_{}", mesh.name().unwrap_or("Mesh"), prim_index);
            let created_mesh = Mesh::new(&mesh_name, verts, indices);
            meshes.push(Arc::new(created_mesh));
        }
    }

    Ok(LoadedModel { meshes, skeleton: skeleton_opt })
}