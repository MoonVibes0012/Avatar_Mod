//! ============================================================================
//! MODEL OPTIMIZER — prun layer + (opsional) re-kuantisasi
//! ============================================================================
//! Tujuan: dari model 0.1B–beberapa B, buat varian lebih kecil (mis. 0.8B →
//! 0.3B) tanpa menyentuh model asli, langsung di perangkat.
//!
//! Yang dilakukan:
//!   1. baca header GGUF (`gguf.rs`), hitung parameter per layer dari dimensi
//!      tensor `blk.N.*` (bukan menebak dari nama berkas)
//!   2. hitung jumlah layer yang harus disisakan agar mendekati target
//!      parameter, dengan batas minimal layer + embedding/output tetap utuh
//!   3. bangun berkas baru: tensor layer di atas batas dibuang, metadata
//!      `block_count` disesuaikan, offset dihitung ulang (`GgufWritePlan`)
//!   4. bila target kuantisasi berbeda, tensor didequant hanya jika tipenya
//!      F32/F16 (lihat `quantizer.rs`); selain itu proses ditolak dengan
//!      daftar tensor yang menghalangi
//!
//! Jujur soal batas: pruning layer menurunkan kualitas model secara nyata —
//! ini alat eksperimen/hemat RAM, bukan cara ajaib mengecilkan model tanpa
//! kerugian. Karena itu plan selalu menyertakan peringatan.
//! ============================================================================

use super::gguf::{GgufModel, GgufWritePlan, MetaValue, TensorInfo};
use super::quantizer::{decode_to_f32, encode_from_f32, QuantType};
use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuantTarget {
    /// Ikuti kuantisasi sumber (hanya prune).
    Keep,
    F32,
    F16,
    Q8_0,
    Q4_0,
}

impl QuantTarget {
    pub fn label(self) -> &'static str {
        match self {
            QuantTarget::Keep => "KEEP",
            QuantTarget::F32 => "F32",
            QuantTarget::F16 => "F16",
            QuantTarget::Q8_0 => "Q8_0",
            QuantTarget::Q4_0 => "Q4_0",
        }
    }

    pub fn from_label(s: &str) -> Option<Self> {
        match s.trim().to_uppercase().as_str() {
            "KEEP" | "SAMA" | "" => Some(QuantTarget::Keep),
            "F32" => Some(QuantTarget::F32),
            "F16" => Some(QuantTarget::F16),
            "Q8_0" | "Q8" => Some(QuantTarget::Q8_0),
            "Q4_0" | "Q4" => Some(QuantTarget::Q4_0),
            _ => None,
        }
    }

    fn as_quant_type(self) -> Option<QuantType> {
        match self {
            QuantTarget::Keep => None,
            QuantTarget::F32 => Some(QuantType::F32),
            QuantTarget::F16 => Some(QuantType::F16),
            QuantTarget::Q8_0 => Some(QuantType::Q8_0),
            QuantTarget::Q4_0 => Some(QuantType::Q4_0),
        }
    }
}

#[derive(Debug, Clone)]
pub struct OptimizeRequest {
    pub src: PathBuf,
    pub out_dir: PathBuf,
    /// Target parameter (0 = tidak prune, hanya re-kuantisasi).
    pub target_params: u64,
    pub quant: QuantTarget,
    /// Jumlah layer minimal yang wajib disisakan.
    pub min_layers: u32,
}

impl OptimizeRequest {
    pub fn new(src: impl AsRef<Path>, out_dir: impl AsRef<Path>) -> Self {
        Self {
            src: src.as_ref().to_path_buf(),
            out_dir: out_dir.as_ref().to_path_buf(),
            target_params: 0,
            quant: QuantTarget::Keep,
            min_layers: 4,
        }
    }
}

#[derive(Debug, Clone)]
pub struct OptimizePlan {
    pub arch: String,
    pub quant_source: String,
    pub layers_total: u32,
    pub layers_keep: u32,
    pub layers_drop: Vec<u32>,
    pub params_total: u64,
    pub params_estimate: u64,
    pub bytes_estimate: u64,
    pub out_path: PathBuf,
    pub requant: bool,
    pub warnings: Vec<String>,
    /// Tensor (nama) yang tidak bisa di-requant dengan aman.
    pub blocked_requant: Vec<String>,
}

fn layer_of(name: &str) -> Option<u32> {
    // "blk.12.attn_q.weight" → 12
    let rest = name.strip_prefix("blk.")?;
    let (idx, _) = rest.split_once('.')?;
    idx.parse::<u32>().ok()
}

/// Hitung parameter per-layer dan parameter non-layer (embedding, output, norm).
pub fn param_split(model: &GgufModel) -> (u64, u64) {
    let mut per_layer: BTreeMap<u32, u64> = BTreeMap::new();
    let mut fixed: u64 = 0;
    for t in &model.tensors {
        match layer_of(&t.name) {
            Some(l) => *per_layer.entry(l).or_default() += t.elements(),
            None => fixed += t.elements(),
        }
    }
    let layer_params = if per_layer.is_empty() {
        0
    } else {
        per_layer.values().sum::<u64>() / per_layer.len() as u64
    };
    (layer_params, fixed)
}

impl OptimizePlan {
    /// Susun rencana tanpa menulis apa pun.
    pub fn build(model: &GgufModel, req: &OptimizeRequest) -> Result<Self, String> {
        let layers = model.tensors.iter().filter_map(|t| layer_of(&t.name)).max().map(|m| m + 1).unwrap_or(0);
        let (per_layer, fixed) = param_split(model);
        let total: u64 = model.tensors.iter().map(|t| t.elements()).sum();
        let min_layers = req.min_layers.clamp(1, layers.max(1));

        let keep = if req.target_params == 0 || per_layer == 0 {
            layers
        } else {
            let want = req.target_params.saturating_sub(fixed);
            let k = (want / per_layer.max(1)) as u32;
            k.clamp(min_layers, layers.max(min_layers))
        };

        let drop: Vec<u32> = (keep..layers).collect();
        let est_params = fixed.saturating_add(per_layer.saturating_mul(keep as u64));

        // Estimasi ukuran: pakai rasio byte/param dari sumber.
        let src_bytes = model
            .tensors
            .iter()
            .filter_map(|t| t.byte_len())
            .sum::<u64>()
            .max(1);
        let bytes_per_param = src_bytes as f64 / total.max(1) as f64;
        let quant_factor = match req.quant {
            QuantTarget::Keep => 1.0,
            QuantTarget::F32 => 4.0 / bytes_per_param.max(0.01),
            QuantTarget::F16 => 2.0 / bytes_per_param.max(0.01),
            QuantTarget::Q8_0 => (34.0 / 32.0) / bytes_per_param.max(0.01),
            QuantTarget::Q4_0 => (18.0 / 32.0) / bytes_per_param.max(0.01),
        };
        let bytes_estimate = (est_params as f64 * bytes_per_param * quant_factor) as u64;

        // Tensor yang tipenya tidak didukung requant.
        let mut blocked = Vec::new();
        if req.quant != QuantTarget::Keep {
            for t in &model.tensors {
                if QuantType::from_id(t.ggml_type).is_none() {
                    blocked.push(format!("{} ({})", t.name, super::gguf::type_name(t.ggml_type)));
                }
            }
        }

        let mut warnings = Vec::new();
        if keep < layers {
            warnings.push(format!(
                "Pruning {} dari {} layer menurunkan kualitas (perplexity naik, kemampuan bahasa turun). Model asli tidak diubah.",
                layers - keep,
                layers
            ));
        }
        if est_params < 200_000_000 {
            warnings.push("Di bawah 0.2B parameter: model biasanya hanya bisa menjawab sangat pendek dan sering gagal format.".to_string());
        }
        if !blocked.is_empty() {
            warnings.push(format!(
                "{} tensor bertipe K-quant/I-quant tidak bisa di-requant di perangkat ini; gunakan target KEEP atau konversi di desktop.",
                blocked.len()
            ));
        }
        if keep == min_layers && req.target_params > 0 {
            warnings.push(format!("Target terlalu kecil; dibatasi ke {} layer minimum.", min_layers));
        }

        let base = model
            .path
            .file_stem()
            .and_then(OsStr::to_str)
            .unwrap_or("model")
            .to_string();
        let params_b = format!("{:.1}B", est_params as f64 / 1e9);
        let qlabel = if req.quant == QuantTarget::Keep {
            model.quant_label()
        } else {
            req.quant.label().to_string()
        };
        let out_name = format!("{}_pruned_{}_{}.gguf", base, params_b, qlabel);
        let out_path = req.out_dir.join(out_name);

        Ok(Self {
            arch: model.arch(),
            quant_source: model.quant_label(),
            layers_total: layers,
            layers_keep: keep,
            layers_drop: drop,
            params_total: total,
            params_estimate: est_params,
            bytes_estimate,
            out_path,
            requant: req.quant != QuantTarget::Keep,
            warnings,
            blocked_requant: blocked,
        })
    }
}

fn read_range(path: &Path, off: u64, len: u64) -> Result<Vec<u8>, String> {
    let mut f = File::open(path).map_err(|e| format!("tidak bisa membuka {}: {}", path.display(), e))?;
    f.seek(SeekFrom::Start(off)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; len as usize];
    f.read_exact(&mut buf).map_err(|e| format!("gagal membaca {} byte: {}", len, e))?;
    Ok(buf)
}

/// Jalankan rencana: tulis berkas varian. `progress(done, total)` dipanggil per tensor.
pub fn execute<F>(model: &GgufModel, req: &OptimizeRequest, plan: &OptimizePlan, mut progress: F) -> Result<PathBuf, String>
where
    F: FnMut(usize, usize),
{
    if plan.requant && !plan.blocked_requant.is_empty() {
        return Err(format!(
            "requant ke {} diblokir: {} tensor bertipe K/I-quant. Pilih target KEEP.",
            req.quant.label(),
            plan.blocked_requant.len()
        ));
    }
    std::fs::create_dir_all(&req.out_dir).map_err(|e| format!("tidak bisa membuat {}: {}", req.out_dir.display(), e))?;

    // Tensor yang dipertahankan.
    let keep: Vec<&TensorInfo> = model
        .tensors
        .iter()
        .filter(|t| match layer_of(&t.name) {
            Some(l) => l < plan.layers_keep,
            None => true,
        })
        .collect();
    if keep.is_empty() {
        return Err("tidak ada tensor yang tersisa setelah pruning".to_string());
    }

    // Metadata: sesuaikan block_count + nama, tambahkan penanda.
    let mut kv: BTreeMap<String, MetaValue> = model.kv.clone();
    let arch = plan.arch.clone();
    if plan.layers_keep != plan.layers_total {
        kv.insert(format!("{}.block_count", arch), MetaValue::U32(plan.layers_keep));
    }
    let base_name = model
        .kv
        .get("general.name")
        .and_then(|v| v.as_str())
        .unwrap_or("model")
        .to_string();
    kv.insert(
        "general.name".to_string(),
        MetaValue::String(format!("{}-pruned{}-{}", base_name, plan.layers_keep, req.quant.label())),
    );
    kv.insert(
        "vtf.optimized".to_string(),
        MetaValue::String(format!(
            "pruned {}->{} layer, quant {}->{}",
            plan.layers_total,
            plan.layers_keep,
            plan.quant_source,
            if req.quant == QuantTarget::Keep { plan.quant_source.clone() } else { req.quant.label().to_string() }
        )),
    );

    // Siapkan tensor + sumber data.
    let requant = req.quant.as_quant_type();
    let mut out_tensors: Vec<TensorInfo> = Vec::with_capacity(keep.len());
    let mut sources: Vec<(PathBuf, u64)> = Vec::with_capacity(keep.len());
    let mut cursor: u64 = 0;
    let align = model.alignment.max(1);

    for (i, t) in keep.iter().enumerate() {
        progress(i, keep.len());
        let src_off = model.data_start + t.offset;
        match requant {
            None => {
                let len = t
                    .byte_len()
                    .ok_or_else(|| format!("tensor {} bertipe tak dikenal", t.name))?;
                out_tensors.push(TensorInfo { name: t.name.clone(), dims: t.dims.clone(), ggml_type: t.ggml_type, offset: cursor });
                sources.push((model.path.clone(), src_off));
                cursor = (cursor + len).div_ceil(align) * align;
            }
            Some(target) => {
                let src_type = QuantType::from_id(t.ggml_type)
                    .ok_or_else(|| format!("tipe tensor {} tidak didukung", t.name))?;
                let len = t.byte_len().ok_or_else(|| format!("ukuran tensor {} tak dikenal", t.name))?;
                let raw = read_range(&model.path, src_off, len)?;
                let floats = decode_to_f32(&raw, src_type)?;
                let encoded = encode_from_f32(&floats, target)?;
                // Tensor hasil ditulis ke berkas sementara per-tensor agar penulis
                // GGUF tetap generik (sumber = berkas).
                let tmp = req.out_dir.join(format!(".vtf-tmp-{}-{}.bin", std::process::id(), i));
                std::fs::write(&tmp, &encoded).map_err(|e| e.to_string())?;
                out_tensors.push(TensorInfo { name: t.name.clone(), dims: t.dims.clone(), ggml_type: target.ggml_id(), offset: cursor });
                sources.push((tmp, 0));
                cursor = (cursor + encoded.len() as u64).div_ceil(align) * align;
            }
        }
    }
    progress(keep.len(), keep.len());

    let plan_w = GgufWritePlan {
        kv,
        tensors: out_tensors,
        sources,
        alignment: align,
        _marker: std::marker::PhantomData,
    };
    let result = plan_w.write(&plan.out_path);

    // Bersihkan berkas sementara apa pun hasilnya.
    if requant.is_some() {
        for i in 0..keep.len() {
            let tmp = req.out_dir.join(format!(".vtf-tmp-{}-{}.bin", std::process::id(), i));
            std::fs::remove_file(tmp).ok();
        }
    }
    result?;
    Ok(plan.out_path.clone())
}

/// Daftar varian di folder optimasi (nama + ukuran).
pub fn list_variants(dir: &Path) -> Vec<(PathBuf, u64)> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(OsStr::to_str) == Some("gguf") {
                let sz = e.metadata().map(|m| m.len()).unwrap_or(0);
                out.push((p, sz));
            }
        }
    }
    out.sort();
    out
}

/// Hapus varian, hanya di dalam `dir` (mencegah path traversal).
pub fn delete_variant(dir: &Path, name: &str) -> Result<(), String> {
    let target = dir.join(name);
    let canon_dir = dir.canonicalize().map_err(|e| format!("folder tidak ada: {}", e))?;
    let canon = target
        .canonicalize()
        .map_err(|e| format!("berkas tidak ada: {}", e))?;
    if !canon.starts_with(&canon_dir) {
        return Err("path di luar folder model ditolak".to_string());
    }
    std::fs::remove_file(canon).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::gguf::{GgufModel, MetaValue};
    use std::io::Write;

    fn tmp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("vtf-opt-{}-{}", std::process::id(), name));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// GGUF uji: 6 layer × 1 tensor 64 elemen F32 + 1 tensor non-layer.
    fn build_model(path: &Path, layers: u32) {
        let mut hdr = Vec::new();
        hdr.extend_from_slice(&super::super::gguf::MAGIC);
        hdr.extend_from_slice(&3u32.to_le_bytes());
        hdr.extend_from_slice(&((layers + 1) as u64).to_le_bytes());
        hdr.extend_from_slice(&2u64.to_le_bytes());
        let k = b"general.architecture";
        hdr.extend_from_slice(&(k.len() as u64).to_le_bytes());
        hdr.extend_from_slice(k);
        hdr.extend_from_slice(&8u32.to_le_bytes());
        let v = b"llama";
        hdr.extend_from_slice(&(v.len() as u64).to_le_bytes());
        hdr.extend_from_slice(v);
        let k2 = b"llama.block_count";
        hdr.extend_from_slice(&(k2.len() as u64).to_le_bytes());
        hdr.extend_from_slice(k2);
        hdr.extend_from_slice(&4u32.to_le_bytes());
        hdr.extend_from_slice(&layers.to_le_bytes());

        for i in 0..layers {
            let name = format!("blk.{}.weight", i);
            hdr.extend_from_slice(&(name.len() as u64).to_le_bytes());
            hdr.extend_from_slice(name.as_bytes());
            hdr.extend_from_slice(&1u32.to_le_bytes());
            hdr.extend_from_slice(&64u64.to_le_bytes());
            hdr.extend_from_slice(&0u32.to_le_bytes());
            hdr.extend_from_slice(&((i as u64) * 256).to_le_bytes());
        }
        let name = "output_norm.weight";
        hdr.extend_from_slice(&(name.len() as u64).to_le_bytes());
        hdr.extend_from_slice(name.as_bytes());
        hdr.extend_from_slice(&1u32.to_le_bytes());
        hdr.extend_from_slice(&64u64.to_le_bytes());
        hdr.extend_from_slice(&0u32.to_le_bytes());
        hdr.extend_from_slice(&((layers as u64) * 256).to_le_bytes());
        while hdr.len() % 32 != 0 {
            hdr.push(0);
        }
        let mut f = File::create(path).unwrap();
        f.write_all(&hdr).unwrap();
        for i in 0..=layers {
            for j in 0..64 {
                let val = (i as f32 + 1.0) * (j as f32) * 0.01;
                f.write_all(&val.to_le_bytes()).unwrap();
            }
        }
    }

    #[test]
    fn plan_prunes_towards_target_param() {
        let dir = tmp_dir("plan");
        let src = dir.join("m.gguf");
        build_model(&src, 6);
        let m = GgufModel::open(&src).unwrap();
        let mut req = OptimizeRequest::new(&src, &dir);
        req.target_params = 200; // fixed 64 + per-layer 64 → butuh ~2 layer
        let plan = OptimizePlan::build(&m, &req).unwrap();
        assert_eq!(plan.layers_total, 6);
        assert!(plan.layers_keep < 6, "harus memangkas layer");
        assert_eq!(plan.layers_drop.len(), (plan.layers_total - plan.layers_keep) as usize);
        assert!(plan.out_path.to_string_lossy().contains("_pruned_"));
        assert!(!plan.warnings.is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn plan_respects_min_layers() {
        let dir = tmp_dir("min");
        let src = dir.join("m.gguf");
        build_model(&src, 6);
        let m = GgufModel::open(&src).unwrap();
        let mut req = OptimizeRequest::new(&src, &dir);
        req.target_params = 1;
        req.min_layers = 4;
        let plan = OptimizePlan::build(&m, &req).unwrap();
        assert_eq!(plan.layers_keep, 4);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn execute_writes_loadable_gguf_with_fewer_layers() {
        let dir = tmp_dir("exec");
        let src = dir.join("m.gguf");
        build_model(&src, 6);
        let m = GgufModel::open(&src).unwrap();
        let mut req = OptimizeRequest::new(&src, &dir);
        req.target_params = 300;
        let plan = OptimizePlan::build(&m, &req).unwrap();
        let mut seen = Vec::new();
        let out = execute(&m, &req, &plan, |d, t| seen.push((d, t))).unwrap();
        let out_model = GgufModel::open(&out).expect("hasil harus GGUF valid");
        out_model.validate_layout().expect("layout valid");
        assert!(out_model.tensors.len() < m.tensors.len());
        assert_eq!(out_model.block_count(), Some(plan.layers_keep));
        assert!(out_model.kv.contains_key("vtf.optimized"));
        assert!(!seen.is_empty());
        // tensor non-layer tetap ada
        assert!(out_model.tensors.iter().any(|t| t.name == "output_norm.weight"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn requant_f32_to_q8_0_halves_and_stays_valid() {
        let dir = tmp_dir("requant");
        let src = dir.join("m.gguf");
        build_model(&src, 2);
        let m = GgufModel::open(&src).unwrap();
        let mut req = OptimizeRequest::new(&src, &dir);
        req.quant = QuantTarget::Q8_0;
        let plan = OptimizePlan::build(&m, &req).unwrap();
        assert!(plan.blocked_requant.is_empty(), "F32 harus bisa di-requant");
        let out = execute(&m, &req, &plan, |_, _| {}).unwrap();
        let om = GgufModel::open(&out).unwrap();
        om.validate_layout().unwrap();
        assert!(om.tensors.iter().all(|t| t.ggml_type == 8));
        let src_bytes: u64 = m.tensors.iter().filter_map(|t| t.byte_len()).sum();
        let out_bytes: u64 = om.tensors.iter().filter_map(|t| t.byte_len()).sum();
        assert!(out_bytes < src_bytes, "Q8_0 harus lebih kecil dari F32");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn list_and_delete_variants_stay_inside_dir() {
        let dir = tmp_dir("list");
        std::fs::write(dir.join("a.gguf"), b"x").unwrap();
        let list = list_variants(&dir);
        assert_eq!(list.len(), 1);
        assert!(delete_variant(&dir, "a.gguf").is_ok());
        assert!(!dir.join("a.gguf").exists());
        assert!(delete_variant(&dir, "../../etc/passwd").is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn param_split_counts_layer_tensors() {
        let dir = tmp_dir("split");
        let src = dir.join("m.gguf");
        build_model(&src, 4);
        let m = GgufModel::open(&src).unwrap();
        let (per_layer, fixed) = param_split(&m);
        assert_eq!(per_layer, 64);
        assert_eq!(fixed, 64);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn quant_target_labels_roundtrip() {
        for q in ["KEEP", "F16", "Q8_0", "Q4_0", "F32"] {
            assert!(QuantTarget::from_label(q).is_some(), "{}", q);
        }
        assert!(QuantTarget::from_label("IQ1_S").is_none());
        assert_eq!(QuantTarget::from_label("q8").unwrap().label(), "Q8_0");
    }

    #[test]
    fn meta_value_string_roundtrip_is_used_by_plan() {
        let dir = tmp_dir("meta");
        let src = dir.join("m.gguf");
        build_model(&src, 2);
        let m = GgufModel::open(&src).unwrap();
        assert!(matches!(m.kv.get("general.architecture"), Some(MetaValue::String(_))));
        std::fs::remove_dir_all(dir).ok();
    }
}
