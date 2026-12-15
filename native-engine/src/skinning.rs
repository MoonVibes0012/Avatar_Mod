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
    /// Urutan joint di glTF tidak menjamin parent muncul lebih dulu, jadi proses ini
    /// diselesaikan secara topologis dan tidak berasumsi indeks parent lebih kecil.
    pub fn update_world_transforms(&mut self) {
        let bone_count = self.bones.len();
        let mut resolved = vec![false; bone_count];

        for _ in 0..=bone_count {
            for i in 0..bone_count {
                if resolved[i] {
                    continue;
                }

                let parent_ready = match self.bones[i].parent_index {
                    None => true,
                    Some(parent) if parent >= bone_count => false,
                    Some(parent) => resolved[parent],
                };
                if !parent_ready {
                    continue;
                }

                let parent_world = match self.bones[i].parent_index {
                    Some(parent) if parent < bone_count => self.bones[parent].world_transform,
                    _ => Mat4::IDENTITY,
                };
                // Rumus: World = ParentWorld * Local
                self.bones[i].world_transform = mat4_mul(&parent_world, &self.bones[i].local_transform);
                resolved[i] = true;
            }
        }

        // Hierarki cacat (misalnya siklus/parent keluar rentang) tidak boleh diam-diam
        // memakai world frame tulang lain; pakai local transform sebagai fallback.
        for i in 0..bone_count {
            if !resolved[i] {
                self.bones[i].world_transform = self.bones[i].local_transform;
            }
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

impl Default for Skeleton {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playcanvas_core::{Mat4, Quat, Vec3};

    fn local_translation(x: f32) -> Mat4 {
        Mat4::set_trs(Vec3::new(x, 0.0, 0.0), Quat::IDENTITY, Vec3::ONE)
    }

    #[test]
    fn child_before_parent_still_uses_parent_world() {
        let mut skeleton = Skeleton::new();
        skeleton.bones.push(Bone {
            name: "child".into(),
            parent_index: Some(1),
            local_transform: local_translation(1.0),
            world_transform: Mat4::IDENTITY,
            bind_pose_inverse: Mat4::IDENTITY,
        });
        skeleton.bones.push(Bone {
            name: "parent".into(),
            parent_index: None,
            local_transform: local_translation(2.0),
            world_transform: Mat4::IDENTITY,
            bind_pose_inverse: Mat4::IDENTITY,
        });

        skeleton.update_world_transforms();

        assert!((skeleton.bones[0].world_transform.data[12] - 3.0).abs() < 1e-6);
        assert!((skeleton.bones[1].world_transform.data[12] - 2.0).abs() < 1e-6);
    }

    #[test]
    fn invalid_parent_falls_back_to_local_without_panic() {
        let mut skeleton = Skeleton::new();
        skeleton.bones.push(Bone {
            name: "orphan".into(),
            parent_index: Some(99),
            local_transform: local_translation(4.0),
            world_transform: Mat4::IDENTITY,
            bind_pose_inverse: Mat4::IDENTITY,
        });

        skeleton.update_world_transforms();

        assert!((skeleton.bones[0].world_transform.data[12] - 4.0).abs() < 1e-6);
    }

    #[test]
    fn skin_matrices_count_matches_bones() {
        let skeleton = Skeleton::new();
        assert!(skeleton.get_skinning_matrices().is_empty());
    }
}