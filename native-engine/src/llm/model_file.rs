//! ============================================================================
//! MODEL FILE — deteksi format dari isi berkas, bukan dari ekstensi
//! ============================================================================
//! Pengguna sering mengganti nama berkas (`.bin`, `.gguf`, tanpa ekstensi).
//! Deteksi berbasis magic bytes membuat impor tidak salah tebak.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelFormat {
    Gguf,
    SafeTensors,
    Unknown,
}

impl ModelFormat {
    pub fn as_str(&self) -> &'static str {
        match self {
            ModelFormat::Gguf => "gguf",
            ModelFormat::SafeTensors => "safetensors",
            ModelFormat::Unknown => "unknown",
        }
    }
}

/// Deteksi dari magic bytes:
///  - GGUF   : 4 byte pertama "GGUF"
///  - safetensors: u64 little-endian panjang header JSON, lalu '{'
pub fn detect_format(path: &Path) -> ModelFormat {
    let mut f = match File::open(path) {
        Ok(f) => f,
        Err(_) => return ModelFormat::Unknown,
    };
    let mut magic = [0u8; 8];
    if f.read_exact(&mut magic).is_err() {
        return ModelFormat::Unknown;
    }
    if &magic[0..4] == b"GGUF" {
        return ModelFormat::Gguf;
    }
    let header_len = u64::from_le_bytes(magic);
    if header_len > 16 && header_len < 256 * 1024 * 1024 {
        if f.seek(SeekFrom::Start(8)).is_ok() {
            let mut buf = [0u8; 1];
            if f.read_exact(&mut buf).is_ok() && buf[0] == b'{' {
                // baca potongan header untuk memastikan ini JSON tensor
                let take = header_len.min(4096) as usize;
                let mut head = vec![0u8; take];
                if f.seek(SeekFrom::Start(8)).is_ok() && f.read(&mut head).is_ok() {
                    let s = String::from_utf8_lossy(&head);
                    if s.contains("__metadata__") || s.contains("dtype") || s.contains("shape") {
                        return ModelFormat::SafeTensors;
                    }
                }
            }
        }
    }
    ModelFormat::Unknown
}

/// Perkiraan jumlah layer & dimensi dari nama berkas + ukuran.
/// Dipakai untuk mengisi `ModelFootprint` sebelum metadata GGUF dibaca penuh.
pub fn estimate_layers(file_bytes: u64, format: ModelFormat) -> u32 {
    match format {
        ModelFormat::Gguf => {
            if file_bytes < 600 * 1024 * 1024 {
                22
            } else if file_bytes < 2500 * 1024 * 1024 {
                24
            } else if file_bytes < 5000 * 1024 * 1024 {
                32
            } else {
                40
            }
        }
        ModelFormat::SafeTensors => {
            if file_bytes < 900 * 1024 * 1024 {
                24
            } else if file_bytes < 4000 * 1024 * 1024 {
                32
            } else {
                40
            }
        }
        ModelFormat::Unknown => 24,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("vtf-model-{}-{}", std::process::id(), name))
    }

    #[test]
    fn detects_gguf_magic() {
        let p = tmp("a.gguf");
        let mut f = File::create(&p).unwrap();
        f.write_all(b"GGUF\x03\x00\x00\x00rest").unwrap();
        assert_eq!(detect_format(&p), ModelFormat::Gguf);
        std::fs::remove_file(p).ok();
    }

    #[test]
    fn detects_safetensors_header() {
        let p = tmp("b.safetensors");
        let json = br#"{"__metadata__":{"format":"pt"},"w":{"dtype":"F16","shape":[2],"data_offsets":[0,4]}}"#;
        let mut f = File::create(&p).unwrap();
        f.write_all(&(json.len() as u64).to_le_bytes()).unwrap();
        f.write_all(json).unwrap();
        assert_eq!(detect_format(&p), ModelFormat::SafeTensors);
        std::fs::remove_file(p).ok();
    }

    #[test]
    fn unknown_for_text_file() {
        let p = tmp("c.txt");
        let mut f = File::create(&p).unwrap();
        f.write_all(b"hello world this is not a model").unwrap();
        assert_eq!(detect_format(&p), ModelFormat::Unknown);
        std::fs::remove_file(p).ok();
    }

    #[test]
    fn layer_estimate_grows_with_size() {
        let a = estimate_layers(300 * 1024 * 1024, ModelFormat::Gguf);
        let b = estimate_layers(4000 * 1024 * 1024, ModelFormat::Gguf);
        assert!(b > a);
    }
}
