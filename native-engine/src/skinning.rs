//! ============================================================================
//! SKELETAL ANIMATION (native-engine/src/skinning.rs)
//! ============================================================================
use crate::playcanvas_core::{Mat4, mat4_mul};

pub const MAX_BONES: usize = 128;

#[derive(Debug, Clone)]
pub struct Bone {
    pub name: String,
    pub parent_index: Option<usize>, // Indeks tulang induk (misal: lengan -> bahu)
    pub local_transform: Mat4,       // Rotasi/Posisi relatif terhadap induk
    pub world_transform: Mat4,       // Rotasi/Posisi absolut di dunia
    pub bind_pose_inverse: Mat4,     // Invers matriks saat karakter belum bergerak
}

#[derive(Debug, Clone)]
pub struct Skeleton {
    pub bones: Vec<Bone>,
}

impl Skeleton {
    pub fn new() -> Self {
        Self { bones: Vec::new() }
    }

    /// Menghitung posisi absolut semua tulang berdasarkan hierarki (Parent -> Child).
    /// Wajib dipanggil setiap frame SETELAH animasi mengubah `local_transform`.
    pub fn update_world_transforms(&mut self) {
        for i in 0..self.bones.len() {
            let parent_world = if let Some(p_idx) = self.bones[i].parent_index {
                self.bones[p_idx].world_transform
            } else {
                Mat4::IDENTITY
            };
            // Rumus: World = ParentWorld * Local
            self.bones[i].world_transform = mat4_mul(&parent_world, &self.bones[i].local_transform);
        }
    }

    /// Menghasilkan array Mat4 yang siap dikirim ke GPU (Shader).
    /// Rumus: SkinMatrix = WorldTransform * InverseBindPose
    pub fn get_skinning_matrices(&self) -> Vec<Mat4> {
        let mut matrices = Vec::with_capacity(self.bones.len());
        for bone in &self.bones {
            let skin_matrix = mat4_mul(&bone.world_transform, &bone.bind_pose_inverse);
            matrices.push(skin_matrix);
        }
        matrices
    }
}