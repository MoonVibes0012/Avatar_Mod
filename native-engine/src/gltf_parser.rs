//! ============================================================================
//! GLTF / VRM PARSER (native-engine/src/gltf_parser.rs)
//! ============================================================================
use std::sync::Arc;
use std::path::Path;

use crate::playcanvas_core::{Mesh, Vertex};
use crate::skinning::{Bone, Skeleton};
use crate::playcanvas_core::Mat4;

pub struct LoadedModel {
    pub meshes: Vec<Arc<Mesh>>,
    pub skeleton: Option<Skeleton>,
}

/// Membaca file .gltf / .glb / .vrm dan mengonversinya ke tipe data engine kita.
pub fn load_gltf(path: &str) -> Result<LoadedModel, String> {
    let (document, buffers, _images) = gltf::import(path)
        .map_err(|e| format!("Gagal membaca file GLTF/GLB: {:?}", e))?;

    // 1. EKSTRAK SKELETON (TULANG)
    let mut skeleton_opt = None;
    if let Some(skin) = document.skins().next() {
        let mut skeleton = Skeleton::new();
        
        // Ambil matriks inverse bind pose
        let ibms: Vec<Mat4> = skin.reader(|buffer| Some(&buffers[buffer.index()]))
            .read_inverse_bind_matrices()
            .map(|iter| iter.map(|m| {
                let mut arr = [0.0; 16];
                for (i, val) in m.iter().enumerate() { arr[i] = *val; }
                Mat4 { data: arr }
            }).collect())
            .unwrap_or_default();

        for (i, joint) in skin.joints().enumerate() {
            let node = joint.node();
            let name = node.name().unwrap_or("Bone").to_string();
            
            // Cari indeks parent (jika ada)
            let parent_index = node.parent().and_then(|p| {
                skin.joints().position(|j| j.node().index() == p.index())
            });

            // Transformasi lokal awal (biasanya identity untuk bind pose)
            let local_transform = if let Some(trs) = node.transform().decomposed() {
                let t = crate::playcanvas_core::Vec3::new(trs.0[0], trs.0[1], trs.0[2]);
                let r = crate::playcanvas_core::Quat { x: trs.1[0], y: trs.1[1], z: trs.1[2], w: trs.1[3] };
                let s = crate::playcanvas_core::Vec3::new(trs.2[0], trs.2[1], trs.2[2]);
                Mat4::set_trs(t, r, s)
            } else if let Some(m) = node.transform().matrix() {
                let mut arr = [0.0; 16];
                for (idx, val) in m.iter().enumerate() { arr[idx] = *val; }
                Mat4 { data: arr }
            } else {
                Mat4::IDENTITY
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

    // 2. EKSTRAK MESH & VERTEX
    let mut meshes = Vec::new();
    let mut mesh_index = 0;

    for mesh in document.meshes() {
        for (prim_index, primitive) in mesh.primitives().enumerate() {
            if primitive.mode() != gltf::mesh::Mode::Triangles {
                continue;
            }

            let reader = primitive.reader(|buffer| Some(&buffers[buffer.index()]));
            
            let positions = reader.read_positions().ok_or("Mesh tidak punya posisi")?;
            let mut verts: Vec<Vertex> = positions.map(|p| Vertex {
                position: p,
                normal: [0.0, 1.0, 0.0], // Akan di-override jika ada
                uv: [0.0, 0.0],
                joints: [0; 4],
                weights: [0.0; 4],
            }).collect();

            // Normals
            if let Some(normals) = reader.read_normals() {
                for (i, n) in normals.enumerate() {
                    if i < verts.len() { verts[i].normal = n; }
                }
            }

            // UVs
            if let Some(uvs) = reader.read_tex_coords(0) {
                for (i, uv) in uvs.into_f32().enumerate() {
                    if i < verts.len() { verts[i].uv = uv; }
                }
            }

            // Joints & Weights (Skinning)
            if let Some(joints) = reader.read_joints(0) {
                let j_u16 = joints.into_u16();
                for (i, j) in j_u16.enumerate() {
                    if i < verts.len() { verts[i].joints = j; }
                }
            }
            if let Some(weights) = reader.read_weights(0) {
                let w_f32 = weights.into_f32();
                for (i, w) in w_f32.enumerate() {
                    if i < verts.len() { verts[i].weights = w; }
                }
            }

            // Indices
            let indices: Vec<u32> = if let Some(indices) = reader.read_indices() {
                indices.into_u32().collect()
            } else {
                (0..verts.len() as u32).collect() // Fallback jika tidak ada index
            };

            let mesh_name = format!("{}_{}", mesh.name().unwrap_or("Mesh"), prim_index);
            let created_mesh = Mesh::new(&mesh_name, verts, indices);
            meshes.push(Arc::new(created_mesh));
            mesh_index += 1;
        }
    }

    Ok(LoadedModel { meshes, skeleton: skeleton_opt })
}