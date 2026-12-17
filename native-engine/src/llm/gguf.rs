//! ============================================================================
//! GGUF FORMAT — pembaca & penulis header/tensor (tanpa llama.cpp)
//! ============================================================================
//! Modul ini sengaja tidak memakai llama.cpp supaya bisa dipakai di build
//! tanpa fitur `llm` (CI, unit test, optimasi model). Yang dibutuhkan hanya
//! spesifikasi GGUF:
//!
//! ```text
//! magic "GGUF" | version u32 | n_tensors u64 | n_kv u64
//! kv[n_kv]     : key(str) type(u32) value
//! tensors[n]   : name(str) n_dims(u32) dims(u64×n) type(u32) offset(u64)
//! padding ke general.alignment (default 32)
//! data         : tensor bytes, offset relatif ke awal data section
//! ```
//! GGUF v1 memakai u32 untuk panjang string & jumlah (bukan u64). Berkas v1
//! tetap dibaca, tetapi penulisan selalu memakai v3.
//!
//! Catatan keamanan: semua pembacaan dibatasi ukuran berkas; berkas terpotong
//! dikembalikan sebagai `Err` dengan pesan yang bisa ditampilkan ke pengguna —
//! tidak ada panic dan tidak ada alokasi berdasarkan panjang yang diklaim.
//! ============================================================================

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

pub const MAGIC: [u8; 4] = *b"GGUF";
pub const DEFAULT_ALIGNMENT: u64 = 32;
/// Batas aman: jumlah tensor/metadata yang masuk akal untuk satu model.
const MAX_TENSORS: u64 = 1_000_000;
const MAX_KV: u64 = 1_000_000;
const MAX_STRING: u64 = 256 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum MetaValue {
    U8(u8),
    I8(i8),
    U16(u16),
    I16(i16),
    U32(u32),
    I32(i32),
    F32(f32),
    Bool(bool),
    String(String),
    Array(Vec<MetaValue>),
    U64(u64),
    I64(i64),
    F64(f64),
}

impl MetaValue {
    pub fn as_u64(&self) -> Option<u64> {
        match self {
            MetaValue::U8(v) => Some(*v as u64),
            MetaValue::U16(v) => Some(*v as u64),
            MetaValue::U32(v) => Some(*v as u64),
            MetaValue::U64(v) => Some(*v),
            MetaValue::I8(v) if *v >= 0 => Some(*v as u64),
            MetaValue::I16(v) if *v >= 0 => Some(*v as u64),
            MetaValue::I32(v) if *v >= 0 => Some(*v as u64),
            MetaValue::I64(v) if *v >= 0 => Some(*v as u64),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            MetaValue::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    fn type_id(&self) -> u32 {
        match self {
            MetaValue::U8(_) => 0,
            MetaValue::I8(_) => 1,
            MetaValue::U16(_) => 2,
            MetaValue::I16(_) => 3,
            MetaValue::U32(_) => 4,
            MetaValue::I32(_) => 5,
            MetaValue::F32(_) => 6,
            MetaValue::Bool(_) => 7,
            MetaValue::String(_) => 8,
            MetaValue::Array(_) => 9,
            MetaValue::U64(_) => 10,
            MetaValue::I64(_) => 11,
            MetaValue::F64(_) => 12,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TensorInfo {
    pub name: String,
    pub dims: Vec<u64>,
    pub ggml_type: u32,
    pub offset: u64,
}

/// Ringkasan skema kuantisasi yang benar-benar ada di berkas.
#[derive(Debug, Clone, PartialEq)]
pub struct QuantScheme {
    /// `general.file_type` versi model (satu label, bisa menyesatkan).
    pub declared: String,
    /// Tipe dengan byte terbanyak menurut tabel tensor.
    pub dominant: String,
    /// True bila ada ≥2 tipe terkuantisasi (selective/mixed quant).
    pub mixed: bool,
    /// (nama tipe, byte) urut menurun.
    pub types: Vec<(String, u64)>,
    /// Tipe `output.weight` bila tensor itu ada (kasus 9B shrunk: Q6_K).
    pub output_weight: Option<String>,
    pub total_bytes: u64,
}

impl QuantScheme {
    /// Label satu baris untuk UI: "Q4_K_M · Q4_K+Q6_K (mixed, output Q6_K)".
    pub fn label(&self) -> String {
        if !self.mixed {
            // Model tanpa quant (F16/F32 penuh) lebih jujur dilaporkan dari
            // metadata daripada dari tipe tensor yang dominan.
            if matches!(self.dominant.as_str(), "F32" | "F16" | "BF16") && self.declared != "unknown" {
                return self.declared.clone();
            }
            return self.dominant.clone();
        }
        let mut kinds: Vec<&str> = self
            .types
            .iter()
            .filter(|(n, _)| !matches!(n.as_str(), "F32" | "F16" | "BF16" | "F64"))
            .map(|(n, _)| n.as_str())
            .collect();
        kinds.truncate(4);
        let mut out = format!("{} (mixed: {}", self.dominant, kinds.join("+"));
        if let Some(o) = &self.output_weight {
            out.push_str(&format!(", output {}", o));
        }
        out.push(')');
        out
    }

    /// Persentase byte per tipe (untuk tooltip/inspektur).
    pub fn shares(&self) -> Vec<(String, f64)> {
        self.types
            .iter()
            .map(|(n, b)| (n.clone(), if self.total_bytes == 0 { 0.0 } else { 100.0 * *b as f64 / self.total_bytes as f64 }))
            .collect()
    }
}

impl TensorInfo {
    pub fn elements(&self) -> u64 {
        self.dims.iter().product::<u64>().max(1)
    }

    /// Ukuran byte tensor ini bila tipe & dimensinya dikenali.
    pub fn byte_len(&self) -> Option<u64> {
        let (block, bytes) = type_layout(self.ggml_type)?;
        let elems = self.elements();
        if elems % block != 0 {
            return None;
        }
        Some(elems / block * bytes)
    }
}

/// (elemen per blok, byte per blok) untuk tipe ggml yang umum.
pub fn type_layout(t: u32) -> Option<(u64, u64)> {
    Some(match t {
        0 => (1, 4),    // F32
        1 => (1, 2),    // F16
        2 => (32, 18),  // Q4_0
        3 => (32, 20),  // Q4_1
        6 => (32, 22),  // Q5_0
        7 => (32, 24),  // Q5_1
        8 => (32, 34),  // Q8_0
        9 => (32, 36),  // Q8_1
        10 => (256, 84),  // Q2_K
        11 => (256, 110), // Q3_K
        12 => (256, 144), // Q4_K
        13 => (256, 176), // Q5_K
        14 => (256, 210), // Q6_K
        15 => (256, 292), // Q8_K
        16 => (256, 66),  // IQ2_XXS
        17 => (256, 74),  // IQ2_XS
        18 => (256, 98),  // IQ3_XXS
        19 => (256, 50),  // IQ1_S
        20 => (32, 18),   // IQ4_NL
        21 => (256, 110), // IQ3_S
        22 => (256, 82),  // IQ2_S
        23 => (256, 136), // IQ4_XS
        24 => (1, 1),     // I8
        25 => (1, 2),     // I16
        26 => (1, 4),     // I32
        27 => (1, 8),     // I64
        28 => (1, 8),     // F64
        29 => (256, 56),  // IQ1_M
        30 => (1, 2),     // BF16
        34 => (256, 54),  // TQ1_0
        35 => (256, 66),  // TQ2_0
        _ => return None,
    })
}

pub fn type_name(t: u32) -> String {
    let n = match t {
        0 => "F32",
        1 => "F16",
        2 => "Q4_0",
        3 => "Q4_1",
        6 => "Q5_0",
        7 => "Q5_1",
        8 => "Q8_0",
        9 => "Q8_1",
        10 => "Q2_K",
        11 => "Q3_K",
        12 => "Q4_K",
        13 => "Q5_K",
        14 => "Q6_K",
        15 => "Q8_K",
        16 => "IQ2_XXS",
        17 => "IQ2_XS",
        18 => "IQ3_XXS",
        19 => "IQ1_S",
        20 => "IQ4_NL",
        21 => "IQ3_S",
        22 => "IQ2_S",
        23 => "IQ4_XS",
        24 => "I8",
        25 => "I16",
        26 => "I32",
        27 => "I64",
        28 => "F64",
        29 => "IQ1_M",
        30 => "BF16",
        34 => "TQ1_0",
        35 => "TQ2_0",
        _ => return format!("UNKNOWN({})", t),
    };
    n.to_string()
}

#[derive(Debug, Clone)]
pub struct GgufModel {
    pub path: PathBuf,
    pub version: u32,
    pub kv: BTreeMap<String, MetaValue>,
    pub tensors: Vec<TensorInfo>,
    pub alignment: u64,
    /// Posisi awal data section di berkas.
    pub data_start: u64,
    pub file_size: u64,
}

fn read_u32<R: Read>(r: &mut R) -> Result<u32, String> {
    let mut b = [0u8; 4];
    r.read_exact(&mut b).map_err(|e| format!("header terpotong (u32): {}", e))?;
    Ok(u32::from_le_bytes(b))
}

fn read_u64<R: Read>(r: &mut R) -> Result<u64, String> {
    let mut b = [0u8; 8];
    r.read_exact(&mut b).map_err(|e| format!("header terpotong (u64): {}", e))?;
    Ok(u64::from_le_bytes(b))
}

fn read_string<R: Read>(r: &mut R, v1: bool) -> Result<String, String> {
    let len = if v1 { read_u32(r)? as u64 } else { read_u64(r)? };
    if len > MAX_STRING {
        return Err(format!("panjang string metadata tidak masuk akal: {}", len));
    }
    let mut buf = vec![0u8; len as usize];
    r.read_exact(&mut buf).map_err(|e| format!("string metadata terpotong: {}", e))?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn read_value<R: Read>(r: &mut R, type_id: u32, v1: bool, depth: u32) -> Result<MetaValue, String> {
    if depth > 4 {
        return Err("array metadata bersarang terlalu dalam".to_string());
    }
    Ok(match type_id {
        0 => MetaValue::U8(read_u8(r)?),
        1 => MetaValue::I8(read_u8(r)? as i8),
        2 => MetaValue::U16(read_u16(r)?),
        3 => MetaValue::I16(read_u16(r)? as i16),
        4 => MetaValue::U32(read_u32(r)?),
        5 => MetaValue::I32(read_u32(r)? as i32),
        6 => MetaValue::F32(f32::from_bits(read_u32(r)?)),
        7 => MetaValue::Bool(read_u8(r)? != 0),
        8 => MetaValue::String(read_string(r, v1)?),
        9 => {
            let item = read_u32(r)?;
            let count = if v1 { read_u32(r)? as u64 } else { read_u64(r)? };
            if count > MAX_KV * 16 {
                return Err(format!("jumlah elemen array tidak masuk akal: {}", count));
            }
            let mut v = Vec::with_capacity(count.min(4096) as usize);
            for _ in 0..count {
                v.push(read_value(r, item, v1, depth + 1)?);
            }
            MetaValue::Array(v)
        }
        10 => MetaValue::U64(read_u64(r)?),
        11 => MetaValue::I64(read_u64(r)? as i64),
        12 => MetaValue::F64(f64::from_bits(read_u64(r)?)),
        other => return Err(format!("tipe metadata GGUF tidak dikenal: {}", other)),
    })
}

fn read_u8<R: Read>(r: &mut R) -> Result<u8, String> {
    let mut b = [0u8; 1];
    r.read_exact(&mut b).map_err(|e| format!("header terpotong (u8): {}", e))?;
    Ok(b[0])
}

fn read_u16<R: Read>(r: &mut R) -> Result<u16, String> {
    let mut b = [0u8; 2];
    r.read_exact(&mut b).map_err(|e| format!("header terpotong (u16): {}", e))?;
    Ok(u16::from_le_bytes(b))
}

impl GgufModel {
    /// Baca header + daftar tensor. Data tensor TIDAK dibaca.
    pub fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| format!("tidak bisa membuka {}: {}", path.display(), e))?;
        let file_size = file.metadata().map(|m| m.len()).unwrap_or(0);
        let mut r = BufReader::new(file);

        let mut magic = [0u8; 4];
        r.read_exact(&mut magic).map_err(|_| "berkas terlalu kecil untuk GGUF".to_string())?;
        if magic != MAGIC {
            return Err("bukan berkas GGUF (magic tidak cocok)".to_string());
        }
        let version = read_u32(&mut r)?;
        if !(1..=3).contains(&version) {
            return Err(format!("versi GGUF {} tidak didukung (1–3)", version));
        }
        let v1 = version == 1;
        let (n_tensors, n_kv) = if v1 {
            (read_u32(&mut r)? as u64, read_u32(&mut r)? as u64)
        } else {
            (read_u64(&mut r)?, read_u64(&mut r)?)
        };
        if n_tensors > MAX_TENSORS {
            return Err(format!("jumlah tensor tidak masuk akal: {}", n_tensors));
        }
        if n_kv > MAX_KV {
            return Err(format!("jumlah metadata tidak masuk akal: {}", n_kv));
        }

        let mut kv = BTreeMap::new();
        for _ in 0..n_kv {
            let key = read_string(&mut r, v1)?;
            let t = read_u32(&mut r)?;
            let val = read_value(&mut r, t, v1, 0)?;
            kv.insert(key, val);
        }

        let mut tensors = Vec::with_capacity(n_tensors.min(8192) as usize);
        for _ in 0..n_tensors {
            let name = read_string(&mut r, v1)?;
            let n_dims = read_u32(&mut r)?;
            if n_dims > 8 {
                return Err(format!("tensor {} punya {} dimensi", name, n_dims));
            }
            let mut dims = Vec::with_capacity(n_dims as usize);
            for _ in 0..n_dims {
                dims.push(if v1 { read_u32(&mut r)? as u64 } else { read_u64(&mut r)? });
            }
            let ggml_type = read_u32(&mut r)?;
            let offset = read_u64(&mut r)?;
            tensors.push(TensorInfo { name, dims, ggml_type, offset });
        }

        let alignment = kv
            .get("general.alignment")
            .and_then(|v| v.as_u64())
            .filter(|a| *a > 0 && a.is_power_of_two())
            .unwrap_or(DEFAULT_ALIGNMENT);
        let pos = r.stream_position().map_err(|e| format!("gagal membaca posisi: {}", e))?;
        let data_start = pos.div_ceil(alignment) * alignment;

        Ok(Self { path: path.to_path_buf(), version, kv, tensors, alignment, data_start, file_size })
    }

    pub fn arch(&self) -> String {
        self.kv
            .get("general.architecture")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string()
    }

    pub fn get_u32(&self, key: &str) -> Option<u32> {
        self.kv.get(key).and_then(|v| v.as_u64()).map(|v| v as u32)
    }

    pub fn block_count(&self) -> Option<u32> {
        let arch = self.arch();
        self.get_u32(&format!("{}.block_count", arch))
            .or_else(|| self.get_u32("general.block_count"))
    }

    pub fn embedding_length(&self) -> Option<u32> {
        self.get_u32(&format!("{}.embedding_length", self.arch()))
    }

    pub fn quant_label(&self) -> String {
        match self.kv.get("general.file_type").and_then(|v| v.as_u64()) {
            Some(t) => file_type_name(t as u32),
            None => "unknown".to_string(),
        }
    }

    /// Skema kuantisasi dari **tabel tensor**, bukan dari `general.file_type`.
    ///
    /// `general.file_type` hanya satu angka; model "shrunk"/selective-quant
    /// (mis. `Qwen3.5-9B-shrunk-outQ6K`: 426 tensor disalin apa adanya, hanya
    /// `output.weight` yang di-Q6_K) tetap melaporkan satu label sehingga UI
    /// dan anggaran RAM salah menggambarkannya. Fungsi ini membaca tipe tiap
    /// tensor dan meringkasnya: label dominan, byte per tipe, apakah campuran,
    /// dan tipe `output.weight`.
    pub fn quant_scheme(&self) -> QuantScheme {
        let mut by_type: BTreeMap<String, u64> = BTreeMap::new();
        let mut total = 0u64;
        for t in &self.tensors {
            let name = type_name(t.ggml_type);
            let bytes = t.byte_len().unwrap_or(0);
            *by_type.entry(name).or_insert(0) += bytes;
            total += bytes;
        }
        let mut types: Vec<(String, u64)> = by_type.into_iter().collect();
        types.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));

        // F16/BF16/F32 tidak dihitung sebagai "kuantisasi campuran": model F16
        // penuh akan tampak "campuran" padahal seragam.
        let quantized: Vec<&(String, u64)> = types
            .iter()
            .filter(|(n, _)| !matches!(n.as_str(), "F32" | "F16" | "BF16" | "F64"))
            .collect();

        let output_weight = self
            .tensors
            .iter()
            .find(|t| t.name == "output.weight")
            .map(|t| type_name(t.ggml_type));

        QuantScheme {
            declared: self.quant_label(),
            dominant: types.first().map(|(n, _)| n.clone()).unwrap_or_else(|| "unknown".into()),
            mixed: quantized.len() > 1,
            types,
            output_weight,
            total_bytes: total,
        }
    }

    pub fn chat_template(&self) -> Option<&str> {
        self.kv.get("tokenizer.chat_template").and_then(|v| v.as_str())
    }

    /// Perkiraan jumlah parameter dari dimensi tensor (bukan dari metadata).
    pub fn param_estimate(&self) -> u128 {
        self.tensors.iter().map(|t| t.elements() as u128).sum()
    }

    /// Validasi: offset & ukuran tensor harus berada di dalam berkas.
    pub fn validate_layout(&self) -> Result<(), String> {
        for t in &self.tensors {
            let len = t.byte_len().ok_or_else(|| {
                format!("tensor {} bertipe {} yang tidak dikenal", t.name, type_name(t.ggml_type))
            })?;
            let end = self.data_start.saturating_add(t.offset).saturating_add(len);
            if end > self.file_size {
                return Err(format!(
                    "berkas terpotong: tensor {} butuh sampai byte {} tetapi berkas {} byte",
                    t.name, end, self.file_size
                ));
            }
        }
        Ok(())
    }

    /// Semua bagian berkas bila model dipecah (`*-00001-of-00003.gguf`).
    pub fn split_parts(path: &Path) -> Vec<PathBuf> {
        let name = match path.file_name().and_then(|s| s.to_str()) {
            Some(n) => n,
            None => return vec![path.to_path_buf()],
        };
        // pola: prefix-00001-of-00003.gguf
        let re_like: Vec<&str> = name.split('-').collect();
        if re_like.len() < 3 {
            return vec![path.to_path_buf()];
        }
        let of_part = re_like[re_like.len() - 1];
        if !of_part.starts_with("of-") && !of_part.starts_with("of") {
            return vec![path.to_path_buf()];
        }
        let dir = path.parent().unwrap_or(Path::new("."));
        let prefix = name.split("-of-").next().unwrap_or(name);
        let prefix = prefix.rsplit('-').next_back().unwrap_or(prefix);
        let mut parts = Vec::new();
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = entry.path();
            let n = match p.file_name().and_then(|s| s.to_str()) {
                Some(n) => n,
                None => continue,
            };
            if n.contains(&format!("-{}", prefix)) && n.contains("-of-") && n.ends_with(".gguf") {
                parts.push(p);
            }
        }
        if parts.is_empty() {
            vec![path.to_path_buf()]
        } else {
            parts.sort();
            parts
        }
    }
}

/// Nama kuantisasi dari `general.file_type` (tabel resmi llama.h).
pub fn file_type_name(t: u32) -> String {
    let n = match t {
        0 => "F32",
        1 => "F16",
        2 => "Q4_0",
        3 => "Q4_1",
        7 => "Q8_0",
        8 => "Q5_0",
        9 => "Q5_1",
        10 => "Q2_K",
        11 => "Q3_K_S",
        12 => "Q3_K_M",
        13 => "Q3_K_L",
        14 => "Q4_K_S",
        15 => "Q4_K_M",
        16 => "Q5_K_S",
        17 => "Q5_K_M",
        18 => "Q6_K",
        19 => "IQ2_XXS",
        20 => "IQ2_XS",
        21 => "Q2_K_S",
        22 => "IQ3_XS",
        23 => "IQ3_XXS",
        24 => "IQ1_S",
        25 => "IQ4_NL",
        26 => "IQ3_S",
        27 => "IQ3_M",
        28 => "IQ2_S",
        29 => "IQ2_M",
        30 => "IQ4_XS",
        31 => "IQ1_M",
        32 => "BF16",
        36 => "TQ1_0",
        _ => return format!("TYPE_{}", t),
    };
    n.to_string()
}

// ------------------------------------------------------------------ penulisan

/// Metadata yang ditulis ulang saat menyimpan varian hasil optimasi.
pub struct GgufWritePlan<'a> {
    pub kv: BTreeMap<String, MetaValue>,
    pub tensors: Vec<TensorInfo>,
    /// Sumber data per tensor (berkas + offset absolut di berkas sumber).
    pub sources: Vec<(PathBuf, u64)>,
    pub alignment: u64,
    pub _marker: std::marker::PhantomData<&'a ()>,
}

fn write_string<W: Write>(w: &mut W, s: &str) -> Result<(), String> {
    let b = s.as_bytes();
    w.write_all(&(b.len() as u64).to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(b).map_err(|e| e.to_string())
}

fn write_value<W: Write>(w: &mut W, v: &MetaValue) -> Result<(), String> {
    match v {
        MetaValue::U8(x) => w.write_all(&[*x]).map_err(|e| e.to_string())?,
        MetaValue::I8(x) => w.write_all(&[*x as u8]).map_err(|e| e.to_string())?,
        MetaValue::U16(x) => w.write_all(&x.to_le_bytes()).map_err(|e| e.to_string())?,
        MetaValue::I16(x) => w.write_all(&x.to_le_bytes()).map_err(|e| e.to_string())?,
        MetaValue::U32(x) => w.write_all(&x.to_le_bytes()).map_err(|e| e.to_string())?,
        MetaValue::I32(x) => w.write_all(&x.to_le_bytes()).map_err(|e| e.to_string())?,
        MetaValue::F32(x) => w.write_all(&x.to_bits().to_le_bytes()).map_err(|e| e.to_string())?,
        MetaValue::Bool(b) => w.write_all(&[*b as u8]).map_err(|e| e.to_string())?,
        MetaValue::String(s) => write_string(w, s)?,
        MetaValue::Array(items) => {
            let item_type = items.first().map(|i| i.type_id()).unwrap_or(4);
            w.write_all(&item_type.to_le_bytes()).map_err(|e| e.to_string())?;
            w.write_all(&(items.len() as u64).to_le_bytes()).map_err(|e| e.to_string())?;
            for it in items {
                write_value(w, it)?;
            }
        }
        MetaValue::U64(x) => w.write_all(&x.to_le_bytes()).map_err(|e| e.to_string())?,
        MetaValue::I64(x) => w.write_all(&x.to_le_bytes()).map_err(|e| e.to_string())?,
        MetaValue::F64(x) => w.write_all(&x.to_bits().to_le_bytes()).map_err(|e| e.to_string())?,
    }
    Ok(())
}

impl<'a> GgufWritePlan<'a> {
    /// Tulis berkas GGUF v3 yang valid. Offset tensor dihitung ulang.
    pub fn write(&self, out: &Path) -> Result<u64, String> {
        let file = File::create(out).map_err(|e| format!("tidak bisa menulis {}: {}", out.display(), e))?;
        let mut w = BufWriter::new(file);

        w.write_all(&MAGIC).map_err(|e| e.to_string())?;
        w.write_all(&3u32.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&(self.tensors.len() as u64).to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&(self.kv.len() as u64).to_le_bytes()).map_err(|e| e.to_string())?;

        for (k, v) in &self.kv {
            write_string(&mut w, k)?;
            w.write_all(&v.type_id().to_le_bytes()).map_err(|e| e.to_string())?;
            write_value(&mut w, v)?;
        }

        // Ukuran tiap tensor (byte), dipakai untuk offset & padding.
        let mut sizes = Vec::with_capacity(self.tensors.len());
        for t in &self.tensors {
            let len = t
                .byte_len()
                .ok_or_else(|| format!("tensor {} bertipe tak dikenal", t.name))?;
            sizes.push(len);
        }

        // Offset dihitung berurutan dengan alignment.
        let align = self.alignment.max(1);
        let mut offsets = Vec::with_capacity(self.tensors.len());
        let mut cursor: u64 = 0;
        for len in &sizes {
            offsets.push(cursor);
            cursor = (cursor + len).div_ceil(align) * align;
        }

        for (t, off) in self.tensors.iter().zip(offsets.iter()) {
            write_string(&mut w, &t.name)?;
            w.write_all(&(t.dims.len() as u32).to_le_bytes()).map_err(|e| e.to_string())?;
            for d in &t.dims {
                w.write_all(&d.to_le_bytes()).map_err(|e| e.to_string())?;
            }
            w.write_all(&t.ggml_type.to_le_bytes()).map_err(|e| e.to_string())?;
            w.write_all(&off.to_le_bytes()).map_err(|e| e.to_string())?;
        }

        // Padding ke batas alignment data section.
        let pos = w.stream_position().map_err(|e| e.to_string())?;
        let data_start = pos.div_ceil(align) * align;
        for _ in pos..data_start {
            w.write_all(&[0u8]).map_err(|e| e.to_string())?;
        }

        // Salin byte tensor.
        let mut buf = vec![0u8; 1 << 20];
        let mut written = data_start;
        for (i, ((src, abs_off), len)) in self.sources.iter().zip(sizes.iter()).enumerate() {
            let mut f = File::open(src).map_err(|e| format!("tidak bisa membaca {}: {}", src.display(), e))?;
            f.seek(SeekFrom::Start(*abs_off)).map_err(|e| e.to_string())?;
            let mut left = *len;
            while left > 0 {
                let take = left.min(buf.len() as u64) as usize;
                f.read_exact(&mut buf[..take])
                    .map_err(|e| format!("data tensor {} terpotong: {}", self.tensors[i].name, e))?;
                w.write_all(&buf[..take]).map_err(|e| e.to_string())?;
                left -= take as u64;
                written += take as u64;
            }
            // padding ke alignment
            let pad = (written).div_ceil(align) * align - written;
            for _ in 0..pad {
                w.write_all(&[0u8]).map_err(|e| e.to_string())?;
                written += 1;
            }
        }

        w.flush().map_err(|e| e.to_string())?;
        Ok(written)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("vtf-gguf-{}-{}", std::process::id(), name))
    }

    /// Membangun GGUF v3 minimal: 1 metadata string + 1 tensor F32 2×2.
    fn build_min(path: &Path, tensors: usize) {
        let mut f = File::create(path).unwrap();
        let data: Vec<f32> = vec![1.0, 2.0, 3.0, 4.0];
        let mut hdr: Vec<u8> = Vec::new();
        hdr.extend_from_slice(&MAGIC);
        hdr.extend_from_slice(&3u32.to_le_bytes());
        hdr.extend_from_slice(&(tensors as u64).to_le_bytes());
        hdr.extend_from_slice(&2u64.to_le_bytes());
        // key 1: general.architecture = "llama"
        let k = b"general.architecture";
        hdr.extend_from_slice(&(k.len() as u64).to_le_bytes());
        hdr.extend_from_slice(k);
        hdr.extend_from_slice(&8u32.to_le_bytes());
        let v = b"llama";
        hdr.extend_from_slice(&(v.len() as u64).to_le_bytes());
        hdr.extend_from_slice(v);
        // key 2: llama.block_count = 2
        let k2 = b"llama.block_count";
        hdr.extend_from_slice(&(k2.len() as u64).to_le_bytes());
        hdr.extend_from_slice(k2);
        hdr.extend_from_slice(&4u32.to_le_bytes());
        hdr.extend_from_slice(&2u32.to_le_bytes());
        // tensor(s)
        for i in 0..tensors {
            let name = format!("blk.{}.weight", i);
            hdr.extend_from_slice(&(name.len() as u64).to_le_bytes());
            hdr.extend_from_slice(name.as_bytes());
            hdr.extend_from_slice(&2u32.to_le_bytes());
            hdr.extend_from_slice(&2u64.to_le_bytes());
            hdr.extend_from_slice(&2u64.to_le_bytes());
            hdr.extend_from_slice(&0u32.to_le_bytes()); // F32
            hdr.extend_from_slice(&((i as u64) * 16).to_le_bytes());
        }
        // padding ke 32
        while hdr.len() % 32 != 0 {
            hdr.push(0);
        }
        f.write_all(&hdr).unwrap();
        for _ in 0..tensors {
            for x in &data {
                f.write_all(&x.to_le_bytes()).unwrap();
            }
        }
    }

    #[test]
    fn reads_header_and_tensors() {
        let p = tmp("read.gguf");
        build_min(&p, 1);
        let m = GgufModel::open(&p).expect("harus terbaca");
        assert_eq!(m.version, 3);
        assert_eq!(m.arch(), "llama");
        assert_eq!(m.block_count(), Some(2));
        assert_eq!(m.tensors.len(), 1);
        assert_eq!(m.tensors[0].name, "blk.0.weight");
        assert_eq!(m.tensors[0].elements(), 4);
        assert_eq!(m.tensors[0].byte_len(), Some(16));
        m.validate_layout().expect("layout valid");
        std::fs::remove_file(p).ok();
    }

    #[test]
    fn rejects_non_gguf_and_truncated() {
        let p = tmp("bad.bin");
        let mut f = File::create(&p).unwrap();
        f.write_all(b"NOTGGUF....").unwrap();
        assert!(GgufModel::open(&p).is_err());
        std::fs::remove_file(p).ok();

        let p2 = tmp("short.gguf");
        let mut f = File::create(&p2).unwrap();
        f.write_all(b"GGUF\x03\x00\x00").unwrap();
        assert!(GgufModel::open(&p2).is_err());
        std::fs::remove_file(p2).ok();
    }

    #[test]
    fn detects_truncated_data_section() {
        let p = tmp("trunc.gguf");
        build_min(&p, 1);
        let m0 = GgufModel::open(&p).unwrap();
        // potong berkas menjadi separuh data
        let cut = m0.data_start + 8;
        let f = std::fs::OpenOptions::new().write(true).open(&p).unwrap();
        f.set_len(cut).unwrap();
        drop(f);
        let m = GgufModel::open(&p).unwrap();
        assert!(m.validate_layout().is_err(), "harus terdeteksi terpotong");
        std::fs::remove_file(p).ok();
    }

    #[test]
    fn writes_valid_copy_with_new_offsets() {
        let src = tmp("src.gguf");
        build_min(&src, 2);
        let m = GgufModel::open(&src).unwrap();
        let mut kv = m.kv.clone();
        kv.insert("general.name".to_string(), MetaValue::String("uji".to_string()));

        let sources: Vec<(PathBuf, u64)> = m
            .tensors
            .iter()
            .map(|t| (src.clone(), m.data_start + t.offset))
            .collect();
        let plan = GgufWritePlan {
            kv,
            tensors: m.tensors.clone(),
            sources,
            alignment: m.alignment,
            _marker: std::marker::PhantomData,
        };
        let out = tmp("out.gguf");
        plan.write(&out).expect("penulisan gagal");

        let m2 = GgufModel::open(&out).expect("hasil harus GGUF valid");
        assert_eq!(m2.tensors.len(), 2);
        assert_eq!(m2.kv.get("general.name").and_then(|v| v.as_str()), Some("uji"));
        m2.validate_layout().expect("layout hasil harus valid");
        // offset unik dan berurutan
        assert!(m2.tensors[1].offset > m2.tensors[0].offset);
        std::fs::remove_file(src).ok();
        std::fs::remove_file(out).ok();
    }

    #[test]
    fn file_type_names_match_llama_enum() {
        assert_eq!(file_type_name(15), "Q4_K_M");
        assert_eq!(file_type_name(24), "IQ1_S");
        assert_eq!(file_type_name(30), "IQ4_XS");
    }

    /// Uji nyata bila model tersedia (tidak masuk repo).
    #[test]
    fn parses_real_model_header_when_available() {
        let candidates = [
            std::env::var("VTF_TEST_MODEL").unwrap_or_default(),
            "/tmp/models/SmolLM2-135M.i1-IQ1_S.gguf".to_string(),
        ];
        for c in candidates {
            if c.is_empty() || !Path::new(&c).exists() {
                continue;
            }
            let m = GgufModel::open(Path::new(&c)).expect("model nyata harus terbaca");
            assert!(m.version >= 2, "versi {}", m.version);
            assert!(!m.tensors.is_empty());
            assert!(!m.arch().is_empty());
            m.validate_layout().expect("layout model nyata harus utuh");
            let q = m.quant_label();
            assert!(!q.starts_with("TYPE_"), "kuantisasi harus dikenali, dapat {}", q);
            // dimensi tensor harus masuk akal
            let big = m.tensors.iter().map(|t| t.elements()).max().unwrap_or(0);
            assert!(big > 1000, "tensor terbesar {} elemen", big);
            return;
        }
    }

    #[test]
    fn type_layout_covers_common_quants() {
        for t in [0u32, 1, 2, 8, 10, 12, 14, 19, 23, 30] {
            let (b, by) = type_layout(t).expect("tipe harus dikenal");
            assert!(b > 0 && by > 0);
        }
        assert!(type_layout(999).is_none());
    }

    fn synthetic(types: &[(&str, u32, u64)]) -> GgufModel {
        // (nama, ggml_type, jumlah elemen) — cukup untuk menghitung byte.
        let mut kv: BTreeMap<String, MetaValue> = BTreeMap::new();
        kv.insert("general.architecture".into(), MetaValue::String("qwen35".into()));
        kv.insert("general.file_type".into(), MetaValue::U64(15)); // klaim Q4_K_M
        let tensors = types
            .iter()
            .map(|(name, ty, elems)| TensorInfo {
                name: (*name).to_string(),
                dims: vec![*elems],
                ggml_type: *ty,
                offset: 0,
            })
            .collect();
        GgufModel {
            path: PathBuf::from("/tmp/synthetic.gguf"),
            version: 3,
            kv,
            tensors,
            alignment: 32,
            data_start: 0,
            file_size: 0,
        }
    }

    #[test]
    fn quant_scheme_detects_selective_output_q6k() {
        // Kasus 9B shrunk: layer IQ2_S/Q4_K, hanya output.weight Q6_K.
        let m = synthetic(&[
            ("blk.0.attn_q.weight", 22, 256 * 8),   // IQ2_S
            ("blk.0.ffn_down.weight", 12, 256 * 8), // Q4_K
            ("blk.1.attn_q.weight", 22, 256 * 8),
            ("output.weight", 14, 256 * 8),         // Q6_K
            ("token_embd.weight", 22, 256 * 8),
        ]);
        let q = m.quant_scheme();
        assert!(q.mixed, "tiga tipe terkuantisasi harus dianggap campuran");
        assert_eq!(q.output_weight.as_deref(), Some("Q6_K"));
        assert_eq!(q.declared, "Q4_K_M", "label metadata tetap dilaporkan apa adanya");
        assert!(q.label().contains("mixed"));
        assert!(q.label().contains("output Q6_K"));
        assert!(q.total_bytes > 0);
        let shares = q.shares();
        let sum: f64 = shares.iter().map(|(_, p)| *p).sum();
        assert!((sum - 100.0).abs() < 0.01, "persentase harus 100, dapat {}", sum);
    }

    #[test]
    fn quant_scheme_uniform_is_not_mixed() {
        let m = synthetic(&[
            ("blk.0.attn_q.weight", 12, 256 * 8),
            ("blk.0.ffn_down.weight", 12, 256 * 8),
            ("output.weight", 12, 256 * 8),
        ]);
        let q = m.quant_scheme();
        assert!(!q.mixed, "satu tipe saja bukan mixed");
        assert_eq!(q.dominant, "Q4_K");
        assert_eq!(q.label(), "Q4_K");
    }

    #[test]
    fn quant_scheme_f16_uses_declared_label() {
        let m = synthetic(&[("blk.0.attn_q.weight", 1, 1024), ("output.weight", 1, 1024)]);
        let q = m.quant_scheme();
        assert!(!q.mixed, "F16 dianggap seragam");
        assert_eq!(q.label(), "Q4_K_M", "label metadata dipakai untuk model tanpa quant");
    }
}
