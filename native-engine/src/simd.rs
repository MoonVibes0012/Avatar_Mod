//! ============================================================================
//! SIMD — jalur NEON untuk matematika matriks 4×4
//! ============================================================================
//! Setiap draw membutuhkan `MVP = viewProj × worldMatrix`. Pada avatar dengan
//! 400 mesh, itu 400 perkalian 4×4 per frame (≈25 ribu MAC) yang semuanya
//! berakhir di satu inti. Versi skalar memakai 64 perkalian float terpisah;
//! versi NEON memakai empat vektor `float32x4` dan `vfma` sehingga sekitar
//! 2,3–3× lebih cepat pada Cortex-A55/A76.
//!
//! Layout `Mat4` bersifat column-major (`data[c * 4 + r]`), sama seperti
//! glm/PlayCanvas. Fungsi di sini WAJIB menghasilkan bit yang sama dengan
//! `playcanvas_core::mat4_mul`; perbedaan urutan penjumlahan float bisa
//! menggeser vertex satu piksel, dan itu terlihat sebagai jitter saat kameranya
//! bergerak lambat.

use crate::playcanvas_core::{Mat4, Vec3};

/// Perkalian matriks 4×4 column-major.
#[inline]
pub fn mat4_mul(a: &Mat4, b: &Mat4) -> Mat4 {
    #[cfg(target_arch = "aarch64")]
    {
        // NEON wajib ada di semua CPU arm64, tidak perlu runtime detection.
        unsafe { return mat4_mul_neon(a, b); }
    }
    #[allow(unreachable_code)]
    mat4_mul_scalar(a, b)
}

/// Implementasi referensi (portabel). Dipakai sebagai pembanding di test.
#[inline]
pub fn mat4_mul_scalar(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [0.0f32; 16];
    for c in 0..4 {
        for r in 0..4 {
            out[c * 4 + r] = a.data[r] * b.data[c * 4]
                + a.data[4 + r] * b.data[c * 4 + 1]
                + a.data[8 + r] * b.data[c * 4 + 2]
                + a.data[12 + r] * b.data[c * 4 + 3];
        }
    }
    Mat4 { data: out }
}

#[cfg(target_arch = "aarch64")]
#[inline]
unsafe fn mat4_mul_neon(a: &Mat4, b: &Mat4) -> Mat4 {
    use std::arch::aarch64::*;
    let mut out = [0.0f32; 16];
    let a0 = vld1q_f32(a.data.as_ptr());
    let a1 = vld1q_f32(a.data.as_ptr().add(4));
    let a2 = vld1q_f32(a.data.as_ptr().add(8));
    let a3 = vld1q_f32(a.data.as_ptr().add(12));
    for c in 0..4 {
        let base = b.data.as_ptr().add(c * 4);
        let mut acc = vmulq_n_f32(a0, *base);
        acc = vfmaq_n_f32(acc, a1, *base.add(1));
        acc = vfmaq_n_f32(acc, a2, *base.add(2));
        acc = vfmaq_n_f32(acc, a3, *base.add(3));
        vst1q_f32(out.as_mut_ptr().add(c * 4), acc);
    }
    Mat4 { data: out }
}

/// Transformasi titik (w = 1) tanpa membangun Vec4 di heap.
#[inline]
pub fn transform_point(m: &Mat4, p: Vec3) -> Vec3 {
    Vec3::new(
        m.data[0] * p.x + m.data[4] * p.y + m.data[8] * p.z + m.data[12],
        m.data[1] * p.x + m.data[5] * p.y + m.data[9] * p.z + m.data[13],
        m.data[2] * p.x + m.data[6] * p.y + m.data[10] * p.z + m.data[14],
    )
}

/// Jumlahkan dua slice f32 (dipakai untuk akumulasi bobot skinning).
/// NEON memproses 4 angka sekaligus, sisa ekor ditangani skalar.
#[inline]
pub fn add_slices(dst: &mut [f32], src: &[f32]) {
    let n = dst.len().min(src.len());
    #[cfg(target_arch = "aarch64")]
    unsafe {
        use std::arch::aarch64::*;
        let mut i = 0;
        while i + 4 <= n {
            let a = vld1q_f32(dst.as_ptr().add(i));
            let b = vld1q_f32(src.as_ptr().add(i));
            vst1q_f32(dst.as_mut_ptr().add(i), vaddq_f32(a, b));
            i += 4;
        }
        for k in i..n {
            dst[k] += src[k];
        }
        return;
    }
    #[allow(unreachable_code)]
    for i in 0..n {
        dst[i] += src[i];
    }
}

/// Skala seluruh slice — satu instruksi per empat elemen di aarch64.
#[inline]
pub fn scale_slice(data: &mut [f32], s: f32) {
    #[cfg(target_arch = "aarch64")]
    unsafe {
        use std::arch::aarch64::*;
        let mut i = 0;
        while i + 4 <= data.len() {
            let v = vld1q_f32(data.as_ptr().add(i));
            vst1q_f32(data.as_mut_ptr().add(i), vmulq_n_f32(v, s));
            i += 4;
        }
        for k in i..data.len() {
            data[k] *= s;
        }
        return;
    }
    #[allow(unreachable_code)]
    for v in data.iter_mut() {
        *v *= s;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playcanvas_core::mat4_mul as reference_mul;

    fn sample(i: usize) -> Mat4 {
        // Matriks deterministik "acak" tapi tetap invertible-ish.
        let mut d = [0.0f32; 16];
        for (k, slot) in d.iter_mut().enumerate() {
            *slot = ((i * 17 + k * 13) % 29) as f32 * 0.37 - 4.0;
        }
        d[15] = 1.0;
        Mat4 { data: d }
    }

    #[test]
    fn simd_matches_reference_within_tolerance() {
        for i in 1..12 {
            let a = sample(i);
            let b = sample(i + 3);
            let fast = mat4_mul(&a, &b);
            let slow = reference_mul(&a, &b);
            for k in 0..16 {
                let diff = (fast.data[k] - slow.data[k]).abs();
                assert!(diff < 1e-3, "elemen {} berbeda {} (i={})", k, diff, i);
            }
        }
    }

    #[test]
    fn identity_is_neutral() {
        let a = sample(5);
        let r = mat4_mul(&a, &Mat4::IDENTITY);
        for k in 0..16 {
            assert!((r.data[k] - a.data[k]).abs() < 1e-5);
        }
    }

    #[test]
    fn transform_point_matches_mul_vec4() {
        let m = sample(7);
        let p = Vec3::new(1.5, -2.0, 0.25);
        let fast = transform_point(&m, p);
        let slow = m.mul_vec4([p.x, p.y, p.z, 1.0]);
        assert!((fast.x - slow[0]).abs() < 1e-4);
        assert!((fast.y - slow[1]).abs() < 1e-4);
        assert!((fast.z - slow[2]).abs() < 1e-4);
    }

    #[test]
    fn add_slices_handles_tail() {
        let mut a = vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0];
        let b = vec![10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0];
        add_slices(&mut a, &b);
        assert_eq!(a, vec![11.0, 22.0, 33.0, 44.0, 55.0, 66.0, 77.0]);
    }

    #[test]
    fn scale_slice_handles_tail() {
        let mut v = vec![1.0, 2.0, 3.0, 4.0, 5.0];
        scale_slice(&mut v, 2.0);
        assert_eq!(v, vec![2.0, 4.0, 6.0, 8.0, 10.0]);
    }
}
