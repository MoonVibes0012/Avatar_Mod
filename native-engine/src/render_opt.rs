//! ============================================================================
//! RENDER_OPT — render loop tanpa alokasi + eliminasi state berlebih
//! ============================================================================
//! Di Mali-G57 (Redmi 9C) satu frame 400 draw bisa menghabiskan 3–5 ms hanya
//! untuk panggilan driver yang tidak mengubah apa pun:
//!
//!   * `glUniform*` untuk nilai yang sama dengan draw sebelumnya
//!     (camera pos, ambient, fog — semua konstan per frame)
//!   * `glUseProgram` / `glCullFace` / `glBlendFunc` yang diulang
//!   * `Vec` skinning 8 KB yang di-`Vec::with_capacity` setiap draw
//!
//! Modul ini menyediakan tiga alat kecil yang dipakai `Gles3MaliRenderer`:
//!
//!   1. `UniformCache` — simpan nilai terakhir per (program, lokasi); uniform
//!      yang tidak berubah tidak dikirim ulang.
//!   2. `SkinScratch` — buffer tetap 128×16 f32; nol alokasi setelah warm-up.
//!   3. `BatchPlanner` — hitung pengelompokan draw berurutan yang berbagi
//!      program+material, lalu laporkan berapa panggilan state yang bisa
//!      dilewati.
//!
//! Semuanya murni logika (tanpa GL), jadi bisa diuji di host x86.

use crate::playcanvas_core::Mat4;

/// Cache uniform skalar. Kapasitas dibatasi karena jumlah uniform per program
/// hanya belasan; HashMap justru lebih mahal (hashing per draw).
#[derive(Debug, Default)]
pub struct UniformCache {
    entries: Vec<(u64, f32)>,
    hits: u32,
    misses: u32,
    program: u32,
    /// Program berganti → semua nilai lama tidak berlaku.
    generation: u32,
}

impl UniformCache {
    pub fn new(capacity: usize) -> Self {
        Self {
            entries: Vec::with_capacity(capacity.max(8)),
            hits: 0,
            misses: 0,
            program: 0,
            generation: 0,
        }
    }

    /// Ganti program aktif; mengosongkan cache logis (tanpa dealokasi).
    pub fn use_program(&mut self, program: u32) {
        if self.program != program {
            self.program = program;
            self.generation = self.generation.wrapping_add(1);
            self.entries.clear();
        }
    }

    /// True bila nilai ini berbeda dari yang terakhir dikirim untuk lokasi itu.
    /// `loc` boleh berupa indeks lokasi GL (u32) agar tidak perlu pointer.
    pub fn changed(&mut self, loc: u32, value: f32) -> bool {
        let key = ((self.program as u64) << 32) | ((self.generation as u64 & 0x7fff) << 17) | loc as u64;
        for e in self.entries.iter_mut() {
            if e.0 == key {
                let same = (e.1 - value).abs() < 1e-7;
                if same {
                    self.hits += 1;
                    return false;
                }
                e.1 = value;
                self.misses += 1;
                return true;
            }
        }
        if self.entries.len() < 256 {
            self.entries.push((key, value));
        }
        self.misses += 1;
        true
    }

    pub fn stats(&self) -> (u32, u32) {
        (self.hits, self.misses)
    }

    pub fn reset_stats(&mut self) {
        self.hits = 0;
        self.misses = 0;
    }
}

/// Buffer skinning yang dipakai ulang antar draw.
///
/// Slot di luar jumlah joint nyata diisi matriks identitas: tanpa itu, vertex
/// berbobot yang joint-nya tidak ada akan dikalikan nol dan "jatuh" ke origin
/// (bug visual yang dulu sempat muncul pada rig < 128 bone).
#[derive(Debug)]
pub struct SkinScratch {
    buf: Vec<f32>,
    cap: usize,
}

impl Default for SkinScratch {
    fn default() -> Self {
        Self::new(128)
    }
}

impl SkinScratch {
    pub fn new(cap: usize) -> Self {
        let cap = cap.clamp(1, 128);
        Self { buf: vec![0.0; cap * 16], cap }
    }

    pub fn cap(&self) -> usize {
        self.cap
    }

    /// Isi buffer dengan `mats` lalu identitas; mengembalikan slice siap kirim.
    /// Kapasitas tidak pernah bertambah setelah konstruksi → nol alokasi.
    pub fn fill<'a>(&'a mut self, mats: &[Mat4]) -> &'a [f32] {
        let n = mats.len().min(self.cap);
        for i in 0..self.cap {
            let src = if i < n { mats[i].data } else { Mat4::IDENTITY.data };
            let base = i * 16;
            self.buf[base..base + 16].copy_from_slice(&src);
        }
        &self.buf[..self.cap * 16]
    }

    /// Jumlah joint yang benar-benar dipakai (untuk laporan performa).
    pub fn active_joints(mats: &[Mat4]) -> usize {
        mats.len().min(128)
    }
}

/// Kunci pengelompokan draw: program + material + mesh.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DrawKey {
    pub program: u32,
    pub material: u32,
    pub mesh: u32,
}

/// Rencana batch sederhana: hitung berapa draw berurutan yang berbagi kunci.
/// Tidak mengubah urutan (urutan penting untuk transparansi/blending); yang
/// dihemat adalah panggilan state di antara draw yang sama.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BatchStats {
    pub draws: u32,
    pub batches: u32,
    pub merged: u32,
    pub state_switches: u32,
}

pub fn plan_batches(keys: &[DrawKey]) -> BatchStats {
    let mut stats = BatchStats { draws: keys.len() as u32, batches: 0, merged: 0, state_switches: 0 };
    let mut last: Option<DrawKey> = None;
    for k in keys {
        match last {
            Some(prev) if prev == *k => {
                stats.merged += 1;
            }
            Some(prev) => {
                stats.batches += 1;
                if prev.program != k.program { stats.state_switches += 1; }
                if prev.material != k.material { stats.state_switches += 1; }
                if prev.mesh != k.mesh { stats.state_switches += 1; }
            }
            None => {
                stats.batches += 1;
            }
        }
        last = Some(*k);
    }
    stats
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uniform_cache_skips_unchanged_values() {
        let mut c = UniformCache::new(16);
        c.use_program(1);
        assert!(c.changed(5, 0.5), "nilai pertama selalu dikirim");
        assert!(!c.changed(5, 0.5), "nilai sama tidak dikirim ulang");
        assert!(c.changed(5, 0.75), "nilai berubah harus dikirim");
        assert!(c.changed(6, 0.5), "lokasi berbeda dianggap baru");
        let (hits, misses) = c.stats();
        assert_eq!(hits, 1);
        assert_eq!(misses, 3);
    }

    #[test]
    fn uniform_cache_dibersihkan_saat_program_berganti() {
        let mut c = UniformCache::new(8);
        c.use_program(1);
        c.changed(3, 1.0);
        c.use_program(2);
        assert!(c.changed(3, 1.0), "program baru = nilai baru");
    }

    #[test]
    fn uniform_cache_tidak_tumbuh_tanpa_batas() {
        let mut c = UniformCache::new(8);
        c.use_program(1);
        for i in 0..1000u32 {
            c.changed(i, i as f32);
        }
        assert!(c.entries.len() <= 256);
    }

    #[test]
    fn skin_scratch_nol_alokasi_dan_padding_identitas() {
        let mut s = SkinScratch::new(4);
        let mats = vec![Mat4::IDENTITY, Mat4::IDENTITY];
        let out = s.fill(&mats);
        assert_eq!(out.len(), 4 * 16);
        // slot 2 & 3 harus identitas (bukan nol)
        assert_eq!(&out[32..36], &[1.0, 0.0, 0.0, 0.0]);
        assert_eq!(out[40], 0.0);
        assert_eq!(out[47], 1.0, "diagonal identitas pada slot padding");
        let ptr_before = s.buf.as_ptr();
        s.fill(&mats);
        assert_eq!(ptr_before, s.buf.as_ptr(), "buffer tidak dialokasi ulang");
    }

    #[test]
    fn skin_scratch_menangani_matrix_lebih_banyak_dari_kapasitas() {
        let mut s = SkinScratch::new(2);
        let mats = vec![Mat4::IDENTITY; 10];
        let out = s.fill(&mats);
        assert_eq!(out.len(), 2 * 16, "dipotong sesuai kapasitas, tidak overflow");
    }

    #[test]
    fn plan_batches_menghitung_merge_dan_switch() {
        let a = DrawKey { program: 1, material: 1, mesh: 1 };
        let b = DrawKey { program: 1, material: 2, mesh: 1 };
        let c = DrawKey { program: 2, material: 2, mesh: 1 };
        let stats = plan_batches(&[a, a, a, b, c, c]);
        assert_eq!(stats.draws, 6);
        assert_eq!(stats.merged, 3, "dua a + satu c");
        assert_eq!(stats.batches, 3);
        assert_eq!(stats.state_switches, 2, "a→b (material) dan b→c (program)");
    }

    #[test]
    fn plan_batches_kosong_aman() {
        let stats = plan_batches(&[]);
        assert_eq!(stats.draws, 0);
        assert_eq!(stats.batches, 0);
    }
}
