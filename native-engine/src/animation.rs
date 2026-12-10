//! ============================================================================
//! ANIMATION SYSTEM (native-engine/src/animation.rs)
//! ============================================================================
//! Modul ini mengevaluasi Keyframe dan menerapkannya ke Skeleton.

use crate::playcanvas_core::{Quat, Vec3, Mat4};
use crate::skinning::Skeleton;

#[derive(Debug, Clone)]
pub struct Vec3Keyframe { pub time: f32, pub value: Vec3 }
#[derive(Debug, Clone)]
pub struct QuatKeyframe { pub time: f32, pub value: Quat }

#[derive(Debug, Clone)]
pub enum ChannelData {
    Translation(Vec<Vec3Keyframe>),
    Rotation(Vec<QuatKeyframe>),
    Scale(Vec<Vec3Keyframe>),
}

#[derive(Debug, Clone)]
pub struct AnimationChannel {
    pub bone_index: usize,
    pub data: ChannelData,
}

#[derive(Debug, Clone)]
pub struct AnimationClip {
    pub name: String,
    pub duration: f32,
    pub channels: Vec<AnimationChannel>,
}

impl AnimationClip {
    pub fn new(name: &str) -> Self {
        Self { name: name.to_string(), duration: 0.0, channels: Vec::new() }
    }
}

/// Helper: Mencari 2 keyframe yang mengapit waktu saat ini dan menghitung persentase (t).
fn find_keyframe_index(times: &[f32], time: f32) -> (usize, usize, f32) {
    if times.is_empty() { return (0, 0, 0.0); }
    if time <= times[0] { return (0, 0, 0.0); }
    if time >= times[times.len() - 1] { return (times.len() - 1, times.len() - 1, 0.0); }

    // Binary search untuk performa
    let mut low = 0;
    let mut high = times.len() - 1;
    while low < high - 1 {
        let mid = (low + high) / 2;
        if times[mid] <= time { low = mid; } else { high = mid; }
    }
    
    let t0 = times[low];
    let t1 = times[high];
    let t = if t1 > t0 { (time - t0) / (t1 - t0) } else { 0.0 };
    (low, high, t)
}

/// Interpolasi Bola (Slerp) untuk Rotasi (Quaternion)
fn slerp(q1: &Quat, q2: &Quat, t: f32) -> Quat {
    let mut dot = q1.x*q2.x + q1.y*q2.y + q1.z*q2.z + q1.w*q2.w;
    let mut q2 = *q2;
    
    if dot < 0.0 {
        q2.x = -q2.x; q2.y = -q2.y; q2.z = -q2.z; q2.w = -q2.w;
        dot = -dot;
    }
    
    if dot > 0.9995 {
        // Jika sudut terlalu kecil, gunakan lerp biasa untuk mencegah error pembagian
        let x = q1.x + (q2.x - q1.x) * t;
        let y = q1.y + (q2.y - q1.y) * t;
        let z = q1.z + (q2.z - q1.z) * t;
        let w = q1.w + (q2.w - q1.w) * t;
        let len = (x*x + y*y + z*z + w*w).sqrt();
        return Quat { x: x/len, y: y/len, z: z/len, w: w/len };
    }
    
    let theta_0 = dot.acos();
    let theta = theta_0 * t;
    let sin_theta = theta.sin();
    let sin_theta_0 = theta_0.sin();
    // Bobot slerp standar: sin((1-t)θ)/sinθ dan sin(tθ)/sinθ.
    // Versi lama memakai cos(θ0-θ) - dot*sinθ/sinθ0, yang pada t=0 menghasilkan s0 = dot
    // sehingga rotasi awal ikut menyusut sebesar cos(θ0) (≈4.5% pada uji di bawah).
    let s0 = ((1.0 - t) * theta_0).sin() / sin_theta_0;
    let s1 = sin_theta / sin_theta_0;
    
    Quat {
        x: q1.x * s0 + q2.x * s1,
        y: q1.y * s0 + q2.y * s1,
        z: q1.z * s0 + q2.z * s1,
        w: q1.w * s0 + q2.w * s1,
    }
}

pub struct Animator {
    pub clip: AnimationClip,
    pub current_time: f32,
    pub speed: f32,
    pub is_playing: bool,
    pub loop_animation: bool,
}

impl Animator {
    pub fn new(clip: AnimationClip) -> Self {
        Self { clip, current_time: 0.0, speed: 1.0, is_playing: true, loop_animation: true }
    }

    /// Dipanggil setiap frame untuk menggerakkan Skeleton berdasarkan waktu
    pub fn update(&mut self, dt: f32, skeleton: &mut Skeleton) {
        if !self.is_playing || self.clip.channels.is_empty() { return; }

        self.current_time += dt * self.speed;
        if self.current_time > self.clip.duration {
            if self.loop_animation && self.clip.duration > 0.0 {
                self.current_time %= self.clip.duration;
            } else {
                self.current_time = self.clip.duration;
                self.is_playing = false;
            }
        }

        // Terapkan setiap channel ke tulang yang sesuai
        for channel in &self.clip.channels {
            if channel.bone_index >= skeleton.bones.len() { continue; }
            let bone = &mut skeleton.bones[channel.bone_index];
            
            // Ekstrak data TRS (Translation, Rotation, Scale) dari local_transform saat ini
            // (Untuk menyederhanakan, kita asumsikan animasi meng-override TRS sepenuhnya)
            let mut pos = Vec3::new(bone.local_transform.data[12], bone.local_transform.data[13], bone.local_transform.data[14]);
            let mut rot = Quat::IDENTITY; // Default jika channel rotasi tidak ada
            let mut scale = Vec3::ONE;    // Default jika channel skala tidak ada

            match &channel.data {
                ChannelData::Translation(keys) => {
                    if !keys.is_empty() {
                        let times: Vec<f32> = keys.iter().map(|k| k.time).collect();
                        let (i0, i1, t) = find_keyframe_index(&times, self.current_time);
                        pos = Vec3::lerp(&keys[i0].value, &keys[i1].value, t);
                    }
                }
                ChannelData::Rotation(keys) => {
                    if !keys.is_empty() {
                        let times: Vec<f32> = keys.iter().map(|k| k.time).collect();
                        let (i0, i1, t) = find_keyframe_index(&times, self.current_time);
                        rot = slerp(&keys[i0].value, &keys[i1].value, t);
                    }
                }
                ChannelData::Scale(keys) => {
                    if !keys.is_empty() {
                        let times: Vec<f32> = keys.iter().map(|k| k.time).collect();
                        let (i0, i1, t) = find_keyframe_index(&times, self.current_time);
                        scale = Vec3::lerp(&keys[i0].value, &keys[i1].value, t);
                    }
                }
            }

            // Perbarui local transform tulang
            bone.local_transform = Mat4::set_trs(pos, rot, scale);
        }

        // Wajib dipanggil setelah local_transform berubah!
        skeleton.update_world_transforms();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slerp_handles_antipodal_quaternions() {
        let a = Quat { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };
        let b = Quat { x: 0.0, y: 0.0, z: 0.0, w: -1.0 };
        let mid = slerp(&a, &b, 0.5);
        let norm = mid.x * mid.x + mid.y * mid.y + mid.z * mid.z + mid.w * mid.w;
        assert!((norm - 1.0).abs() < 1e-6, "slerp hasil harus ternormalisasi, norm={}", norm);
    }

    #[test]
    fn slerp_endpoints_match_inputs() {
        let a = Quat { x: 0.0, y: 0.1, z: 0.0, w: 0.995 };
        let b = Quat { x: 0.0, y: -0.2, z: 0.0, w: 0.98 };
        assert_eq!(slerp(&a, &b, 0.0), a);
        assert_eq!(slerp(&a, &b, 1.0), b);
    }

    #[test]
    fn keyframe_lookup_clamps_before_first_and_after_last() {
        let times = vec![0.0, 1.0, 2.0];
        assert_eq!(find_keyframe_index(&times, -1.0), (0, 0, 0.0));
        assert_eq!(find_keyframe_index(&times, 3.0), (2, 2, 0.0));
    }
}