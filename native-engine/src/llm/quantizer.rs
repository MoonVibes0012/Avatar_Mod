//! ============================================================================
//! QUANTIZER — konversi blok tensor (F32/F16/Q8_0/Q4_0)
//! ============================================================================
//! Hanya format yang bisa dikonversi *tanpa* tabel kode tambahan yang
//! didukung di sini. Kuantisasi K-quant / I-quant (Q4_K_M, IQ1_S, …) butuh
//! tabel dan prosedur khusus dari llama.cpp; memalsukannya akan menghasilkan
//! berkas yang "terlihat valid" tetapi menghasilkan output sampah — karena itu
//! fungsi ini mengembalikan `Err` yang jelas alih-alih menebak.
//!
//! Rumus (identik dengan ggml):
//!   Q8_0 : blok 32 elemen → f16 d + 32×i8 q,  q = round(x / d), d = max|x|/127
//!   Q4_0 : blok 32 elemen → f16 d + 16 byte (nibble), d = max|x|/-8, q∈[-8,7]
//! ============================================================================

use super::gguf::type_layout;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuantType {
    F32,
    F16,
    Q8_0,
    Q4_0,
}

impl QuantType {
    pub fn ggml_id(self) -> u32 {
        match self {
            QuantType::F32 => 0,
            QuantType::F16 => 1,
            QuantType::Q8_0 => 8,
            QuantType::Q4_0 => 2,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            QuantType::F32 => "F32",
            QuantType::F16 => "F16",
            QuantType::Q8_0 => "Q8_0",
            QuantType::Q4_0 => "Q4_0",
        }
    }

    pub fn from_id(t: u32) -> Option<Self> {
        match t {
            0 => Some(QuantType::F32),
            1 => Some(QuantType::F16),
            8 => Some(QuantType::Q8_0),
            2 => Some(QuantType::Q4_0),
            _ => None,
        }
    }

    pub fn bytes_for(self, elements: u64) -> Option<u64> {
        let (block, bytes) = type_layout(self.ggml_id())?;
        if elements % block != 0 {
            return None;
        }
        Some(elements / block * bytes)
    }
}

/// f32 → f16 (round-to-nearest-even sederhana, cukup untuk bobot).
pub fn f32_to_f16(v: f32) -> u16 {
    let bits = v.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32;
    let frac = bits & 0x7f_ffff;

    if exp == 0xff {
        // inf / nan
        return sign | 0x7c00 | if frac != 0 { 0x200 } else { 0 };
    }
    let mut e = exp - 127 + 15;
    if e >= 0x1f {
        return sign | 0x7c00; // overflow → inf
    }
    if e <= 0 {
        // subnormal / nol
        if e < -10 {
            return sign;
        }
        let m = (frac | 0x80_0000) >> (1 - e + 13);
        return sign | (m as u16);
    }
    // pembulatan: gunakan bit ke-13
    let round = (frac >> 12) & 1;
    let mut f = (frac >> 13) as u16;
    if round == 1 {
        f = f.wrapping_add(1);
        if f == 0x400 {
            f = 0;
            e += 1;
            if e >= 0x1f {
                return sign | 0x7c00;
            }
        }
    }
    sign | ((e as u16) << 10) | f
}

/// f16 → f32.
pub fn f16_to_f32(h: u16) -> f32 {
    let sign = ((h & 0x8000) as u32) << 16;
    let exp = ((h >> 10) & 0x1f) as u32;
    let frac = (h & 0x3ff) as u32;
    if exp == 0 {
        if frac == 0 {
            return f32::from_bits(sign);
        }
        // subnormal
        let mut e = -1i32;
        let mut f = frac;
        while f & 0x400 == 0 {
            f <<= 1;
            e -= 1;
        }
        f &= 0x3ff;
        let bits = sign | (((127 - 15 + e + 1) as u32) << 23) | (f << 13);
        return f32::from_bits(bits);
    }
    if exp == 0x1f {
        return f32::from_bits(sign | 0x7f80_0000 | (frac << 13));
    }
    f32::from_bits(sign | ((exp + 112) << 23) | (frac << 13))
}

fn read_f32_le(b: &[u8]) -> f32 {
    f32::from_le_bytes([b[0], b[1], b[2], b[3]])
}

/// Decode tensor ke f32 (hanya F32/F16). `Err` untuk tipe lain.
pub fn decode_to_f32(data: &[u8], src: QuantType) -> Result<Vec<f32>, String> {
    match src {
        QuantType::F32 => {
            if data.len() % 4 != 0 {
                return Err("panjang data F32 bukan kelipatan 4".to_string());
            }
            Ok(data.chunks_exact(4).map(read_f32_le).collect())
        }
        QuantType::F16 => {
            if data.len() % 2 != 0 {
                return Err("panjang data F16 bukan kelipatan 2".to_string());
            }
            Ok(data
                .chunks_exact(2)
                .map(|c| f16_to_f32(u16::from_le_bytes([c[0], c[1]])))
                .collect())
        }
        other => Err(format!(
            "dequant {} belum didukung (butuh tabel kode ggml). Pakai F32/F16 sebagai sumber.",
            other.label()
        )),
    }
}

/// Encode f32 → tipe target.
pub fn encode_from_f32(values: &[f32], target: QuantType) -> Result<Vec<u8>, String> {
    match target {
        QuantType::F32 => {
            let mut out = Vec::with_capacity(values.len() * 4);
            for v in values {
                out.extend_from_slice(&v.to_le_bytes());
            }
            Ok(out)
        }
        QuantType::F16 => {
            let mut out = Vec::with_capacity(values.len() * 2);
            for v in values {
                out.extend_from_slice(&f32_to_f16(*v).to_le_bytes());
            }
            Ok(out)
        }
        QuantType::Q8_0 => {
            if values.len() % 32 != 0 {
                return Err(format!("Q8_0 butuh jumlah elemen kelipatan 32 (dapat {})", values.len()));
            }
            let mut out = Vec::with_capacity(values.len() / 32 * 34);
            for block in values.chunks_exact(32) {
                let amax = block.iter().fold(0.0f32, |a, v| a.max(v.abs()));
                let d = if amax == 0.0 { 0.0 } else { amax / 127.0 };
                out.extend_from_slice(&f32_to_f16(d).to_le_bytes());
                for v in block {
                    let q = if d == 0.0 { 0.0 } else { (v / d).round().clamp(-127.0, 127.0) };
                    out.push(q as i8 as u8);
                }
            }
            Ok(out)
        }
        QuantType::Q4_0 => {
            if values.len() % 32 != 0 {
                return Err(format!("Q4_0 butuh jumlah elemen kelipatan 32 (dapat {})", values.len()));
            }
            let mut out = Vec::with_capacity(values.len() / 32 * 18);
            for block in values.chunks_exact(32) {
                let amax = block.iter().fold(0.0f32, |a, v| a.max(v.abs()));
                let d = if amax == 0.0 { 0.0 } else { amax / -8.0 };
                out.extend_from_slice(&f32_to_f16(d).to_le_bytes());
                // 16 byte: pasangan (i, i+16)
                for j in 0..16 {
                    let q0 = if d == 0.0 { 0 } else { (block[j] / d).round().clamp(-8.0, 7.0) as i8 };
                    let q1 = if d == 0.0 { 0 } else { (block[j + 16] / d).round().clamp(-8.0, 7.0) as i8 };
                    let lo = (q0 + 8) as u8 & 0x0f;
                    let hi = (q1 + 8) as u8 & 0x0f;
                    out.push(lo | (hi << 4));
                }
            }
            Ok(out)
        }
    }
}

/// Decode Q8_0 → f32 (untuk verifikasi round-trip di test).
pub fn dequant_q8_0(data: &[u8]) -> Result<Vec<f32>, String> {
    if data.len() % 34 != 0 {
        return Err("panjang Q8_0 bukan kelipatan 34".to_string());
    }
    let mut out = Vec::with_capacity(data.len() / 34 * 32);
    for block in data.chunks_exact(34) {
        let d = f16_to_f32(u16::from_le_bytes([block[0], block[1]]));
        for i in 0..32 {
            out.push(d * (block[2 + i] as i8) as f32);
        }
    }
    Ok(out)
}

/// Decode Q4_0 → f32.
pub fn dequant_q4_0(data: &[u8]) -> Result<Vec<f32>, String> {
    if data.len() % 18 != 0 {
        return Err("panjang Q4_0 bukan kelipatan 18".to_string());
    }
    let mut out = Vec::with_capacity(data.len() / 18 * 32);
    for block in data.chunks_exact(18) {
        let d = f16_to_f32(u16::from_le_bytes([block[0], block[1]]));
        let mut lo = [0f32; 16];
        let mut hi = [0f32; 16];
        for j in 0..16 {
            let b = block[2 + j];
            lo[j] = d * (((b & 0x0f) as i32 - 8) as f32);
            hi[j] = d * (((b >> 4) as i32 - 8) as f32);
        }
        out.extend_from_slice(&lo);
        out.extend_from_slice(&hi);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f16_roundtrip_matches_for_typical_weights() {
        for v in [0.0f32, 1.0, -1.0, 0.5, 0.1, -0.3333, 1234.5, 1e-4] {
            let h = f32_to_f16(v);
            let back = f16_to_f32(h);
            let tol = (v.abs() * 0.001).max(1e-7);
            assert!((back - v).abs() <= tol, "{} -> {} -> {}", v, h, back);
        }
    }

    #[test]
    fn f16_special_values() {
        assert_eq!(f16_to_f32(f32_to_f16(f32::INFINITY)), f32::INFINITY);
        assert_eq!(f16_to_f32(f32_to_f16(0.0)), 0.0);
        assert!(f16_to_f32(f32_to_f16(f32::NAN)).is_nan());
        assert_eq!(f32_to_f16(70000.0) & 0x7c00, 0x7c00, "overflow harus jadi inf");
    }

    #[test]
    fn q8_0_roundtrip_is_close() {
        let vals: Vec<f32> = (0..64).map(|i| (i as f32 - 32.0) * 0.37).collect();
        let q = encode_from_f32(&vals, QuantType::Q8_0).unwrap();
        assert_eq!(q.len(), 64 / 32 * 34);
        let back = dequant_q8_0(&q).unwrap();
        for (a, b) in vals.iter().zip(back.iter()) {
            assert!((a - b).abs() < 0.6, "{} vs {}", a, b);
        }
    }

    #[test]
    fn q4_0_roundtrip_is_approximate() {
        let vals: Vec<f32> = (0..32).map(|i| (i as f32 - 16.0) * 0.5).collect();
        let q = encode_from_f32(&vals, QuantType::Q4_0).unwrap();
        assert_eq!(q.len(), 18);
        let back = dequant_q4_0(&q).unwrap();
        let err: f32 = vals.iter().zip(back.iter()).map(|(a, b)| (a - b).abs()).sum::<f32>() / 32.0;
        assert!(err < 1.0, "rata-rata error {}", err);
    }

    #[test]
    fn zero_block_does_not_produce_nan() {
        let vals = vec![0.0f32; 32];
        let q = encode_from_f32(&vals, QuantType::Q8_0).unwrap();
        let back = dequant_q8_0(&q).unwrap();
        assert!(back.iter().all(|v| v.is_finite() && *v == 0.0));
    }

    #[test]
    fn rejects_unsupported_source_and_split_shape() {
        assert!(decode_to_f32(&[0u8; 18], QuantType::Q4_0).is_err());
        assert!(encode_from_f32(&[1.0, 2.0], QuantType::Q8_0).is_err());
        assert!(encode_from_f32(&[1.0, 2.0], QuantType::Q4_0).is_err());
    }

    #[test]
    fn byte_sizes_match_ggml_layout() {
        assert_eq!(QuantType::Q8_0.bytes_for(64), Some(68));
        assert_eq!(QuantType::Q4_0.bytes_for(64), Some(36));
        assert_eq!(QuantType::F16.bytes_for(10), Some(20));
        assert_eq!(QuantType::Q8_0.bytes_for(10), None);
    }
}
