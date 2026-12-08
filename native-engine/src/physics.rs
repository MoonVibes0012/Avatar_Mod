//! ============================================================================
//! SPRING BONE PHYSICS (native-engine/src/physics.rs)
//! ============================================================================
use crate::playcanvas_core::{Mat4, Quat, Vec3};
use crate::skinning::Skeleton;

// --- Helper Math (Agar tidak perlu ubah playcanvas_core.rs) ---
fn vec3_add(a: &Vec3, b: &Vec3) -> Vec3 { Vec3::new(a.x + b.x, a.y + b.y, a.z + b.z) }
fn vec3_mul(a: &Vec3, s: f32) -> Vec3 { Vec3::new(a.x * s, a.y * s, a.z * s) }

fn quat_inverse(q: &Quat) -> Quat { Quat { x: -q.x, y: -q.y, z: -q.z, w: q.w } }

fn quat_mul(a: &Quat, b: &Quat) -> Quat {
    Quat {
        x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
        y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
        z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
        w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    }
}

fn quat_from_rotation_arc(from: Vec3, to: Vec3) -> Quat {
    let dot = from.dot(&to);
    if dot > 0.999999 { return Quat::IDENTITY; }
    if dot < -0.999999 {
        let mut axis = Vec3::new(1.0, 0.0, 0.0);
        if from.x.abs() > 0.9 { axis = Vec3::new(0.0, 1.0, 0.0); }
        let cross = from.cross(&axis).normalized();
        return Quat { x: cross.x, y: cross.y, z: cross.z, w: 0.0 };
    }
    let cross = from.cross(&to);
    let w = 1.0 + dot;
    let len = (cross.x*cross.x + cross.y*cross.y + cross.z*cross.z + w*w).sqrt();
    Quat { x: cross.x / len, y: cross.y / len, z: cross.z / len, w: w / len }
}

fn mat4_to_quat(m: &Mat4) -> Quat {
    let m00 = m.data[0]; let m11 = m.data[5]; let m22 = m.data[10];
    let tr = m00 + m11 + m22;
    if tr > 0.0 {
        let s = (tr + 1.0).sqrt() * 2.0;
        Quat { x: (m.data[6] - m.data[9]) / s, y: (m.data[8] - m.data[2]) / s, z: (m.data[1] - m.data[4]) / s, w: 0.25 * s }
    } else if m00 > m11 && m00 > m22 {
        let s = (1.0 + m00 - m11 - m22).sqrt() * 2.0;
        Quat { x: 0.25 * s, y: (m.data[4] + m.data[1]) / s, z: (m.data[8] + m.data[2]) / s, w: (m.data[6] - m.data[9]) / s }
    } else if m11 > m22 {
        let s = (1.0 + m11 - m00 - m22).sqrt() * 2.0;
        Quat { x: (m.data[4] + m.data[1]) / s, y: 0.25 * s, z: (m.data[9] + m.data[6]) / s, w: (m.data[8] - m.data[2]) / s }
    } else {
        let s = (1.0 + m22 - m00 - m11).sqrt() * 2.0;
        Quat { x: (m.data[8] + m.data[2]) / s, y: (m.data[9] + m.data[6]) / s, z: 0.25 * s, w: (m.data[1] - m.data[4]) / s }
    }
}

// --- Physics System ---

#[derive(Debug, Clone)]
pub struct SpringJoint {
    pub bone_index: usize,
    pub length: f32,
    
    // Posisi simulasi (World Space)
    pub current_tail_pos: Vec3,
    pub prev_tail_pos: Vec3,
    
    // Parameter (0.0 - 1.0)
    pub stiffness: f32,    // Seberapa cepat kembali ke posisi awal
    pub gravity_power: f32, // Seberapa kuat tertarik ke bawah
    pub drag: f32,         // Gesekan (0 = melayang selamanya, 1 = langsung berhenti)
}

#[derive(Debug, Clone)]
pub struct SpringChain {
    pub root_bone_index: usize, // Tulang tempat rantai ini menempel (misal: Kepala)
    pub joints: Vec<SpringJoint>,
}

pub struct PhysicsSystem {
    pub chains: Vec<SpringChain>,
    pub gravity: Vec3,
}

impl Default for PhysicsSystem {
    fn default() -> Self { Self::new() }
}

impl PhysicsSystem {
    pub fn new() -> Self {
        Self {
            chains: Vec::new(),
            gravity: Vec3::new(0.0, -9.8, 0.0), // Gravitasi bumi standar
        }
    }

    /// Memperbarui semua rantai fisika. Panggil ini setiap frame SETELAH animasi.
    pub fn update(&mut self, dt: f32, skeleton: &mut Skeleton) {
        skeleton.update_world_transforms(); // Pastikan posisi tulang induk sudah benar

        for chain in &mut self.chains {
            let root_bone = &skeleton.bones[chain.root_bone_index];
            let root_pos = root_bone.world_transform.get_translation();
            let root_rot = mat4_to_quat(&root_bone.world_transform);

            for i in 0..chain.joints.len() {
                let joint = &mut chain.joints[i];
                
                // 1. Tentukan Posisi & Rotasi Induk
                let (parent_pos, parent_rot) = if i == 0 {
                    (root_pos, root_rot)
                } else {
                    let prev_joint = &chain.joints[i - 1];
                    // Rotasi rantai induk dihitung dari arah ujung rantai sebelumnya
                    let prev_bone = &skeleton.bones[prev_joint.bone_index];
                    let prev_parent_pos = if i == 1 { root_pos } else { chain.joints[i - 2].current_tail_pos };
                    let dir = prev_joint.current_tail_pos.sub(&prev_parent_pos).normalized();
                    let rot = quat_from_rotation_arc(Vec3::new(0.0, -1.0, 0.0), dir);
                    (prev_joint.current_tail_pos, rot)
                };

                // 2. Posisi Target (Rest Pose) saat karakter diam
                let rest_local = Vec3::new(0.0, -joint.length, 0.0);
                let rest_world = vec3_add(&parent_pos, &parent_rot.transform_vector(rest_local));

                // 3. Verlet Integration (Inersia)
                let mut velocity = joint.current_tail_pos.sub(&joint.prev_tail_pos);
                
                // 4. Tambahkan Gravitasi
                let g = vec3_mul(&self.gravity, joint.gravity_power * dt * dt);
                velocity = vec3_add(&velocity, &g);
                
                // 5. Tambahkan Drag (Angin)
                velocity = vec3_mul(&velocity, 1.0 - joint.drag);
                
                let mut next_tail = vec3_add(&joint.current_tail_pos, &velocity);
                
                // 6. Tarik ke Posisi Istirahat (Stiffness)
                next_tail = Vec3::lerp(&next_tail, &rest_world, joint.stiffness * dt * 60.0);
                
                // 7. Constraint Jarak (Tulang tidak bisa memanjang/memendek)
                let diff = next_tail.sub(&parent_pos);
                let dist = diff.length();
                if dist > 0.0 {
                    next_tail = vec3_add(&parent_pos, &vec3_mul(&diff.normalized(), joint.length));
                }

                // 8. Simpan State
                joint.prev_tail_pos = joint.current_tail_pos;
                joint.current_tail_pos = next_tail;

                // 9. Terapkan Rotasi Baru ke Skeleton
                let target_dir = next_tail.sub(&parent_pos).normalized();
                let target_rot_world = quat_from_rotation_arc(Vec3::new(0.0, -1.0, 0.0), target_dir);
                let local_rot = quat_mul(&quat_inverse(&parent_rot), &target_rot_world);

                let bone = &mut skeleton.bones[joint.bone_index];
                let local_pos = Vec3::new(bone.local_transform.data[12], bone.local_transform.data[13], bone.local_transform.data[14]);
                let scale = Vec3::new(1.0, 1.0, 1.0);
                bone.local_transform = Mat4::set_trs(local_pos, local_rot, scale);
            }
        }
        
        // Update matriks akhir setelah fisika
        skeleton.update_world_transforms();
    }
}