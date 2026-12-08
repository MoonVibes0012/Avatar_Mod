//! ============================================================================
//! FAST ASSET I/O (native-engine/src/fast_asset_io.rs)
//! ============================================================================
//! Modul ini menangani Import/Export mesh menggunakan format biner kustom (.vtfmesh).
//! Sangat cepat dan presisi karena melewati parsing teks (JSON/OBJ).

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use crate::playcanvas_core::{Mesh, Vertex, IndexData};

const MAGIC: &[u8; 4] = b"VTFM";
const VERSION: u32 = 1;

/// Mengekspor Mesh ke format biner kustom dengan kecepatan maksimal.
pub fn export_mesh_fast(path: &str, mesh: &Mesh) -> Result<(), String> {
    let file = File::create(path).map_err(|e| format!("Gagal membuat file: {}", e))?;
    let mut writer = BufWriter::new(file);

    // 1. Tulis Header
    writer.write_all(MAGIC).map_err(|e| e.to_string())?;
    writer.write_all(&VERSION.to_le_bytes()).map_err(|e| e.to_string())?;

    let vert_count = mesh.vertex_buffer.vertices.len() as u32;
    
    // Konversi indeks U16 ke U32 agar formatnya seragam saat diekspor
    let mut indices_u32 = Vec::new();
    match &mesh.index_buffer.data {
        IndexData::U16(v) => indices_u32.extend(v.iter().map(|&i| i as u32)),
        IndexData::U32(v) => indices_u32.extend_from_slice(v),
    }
    let idx_count = indices_u32.len() as u32;

    writer.write_all(&vert_count.to_le_bytes()).map_err(|e| e.to_string())?;
    writer.write_all(&idx_count.to_le_bytes()).map_err(|e| e.to_string())?;

    // 2. Tulis Data Vertex (Presisi f32)
    for v in &mesh.vertex_buffer.vertices {
        // Position
        writer.write_all(&v.position[0].to_le_bytes()).map_err(|e| e.to_string())?;
        writer.write_all(&v.position[1].to_le_bytes()).map_err(|e| e.to_string())?;
        writer.write_all(&v.position[2].to_le_bytes()).map_err(|e| e.to_string())?;
        // Normal
        writer.write_all(&v.normal[0].to_le_bytes()).map_err(|e| e.to_string())?;
        writer.write_all(&v.normal[1].to_le_bytes()).map_err(|e| e.to_string())?;
        writer.write_all(&v.normal[2].to_le_bytes()).map_err(|e| e.to_string())?;
        // UV
        writer.write_all(&v.uv[0].to_le_bytes()).map_err(|e| e.to_string())?;
        writer.write_all(&v.uv[1].to_le_bytes()).map_err(|e| e.to_string())?;
    }

    // 3. Tulis Data Indeks
    for idx in indices_u32 {
        writer.write_all(&idx.to_le_bytes()).map_err(|e| e.to_string())?;
    }

    writer.flush().map_err(|e| e.to_string())?;
    println!("[FAST IO] Mesh '{}' berhasil diekspor ke {} ({} vertices)", mesh.name, path, vert_count);
    Ok(())
}

/// Mengimpor Mesh dari format biner kustom secara instan.
pub fn import_mesh_fast(path: &str) -> Result<Mesh, String> {
    let file = File::open(path).map_err(|e| format!("Gagal membuka file: {}", e))?;
    let mut reader = BufReader::new(file);

    // 1. Baca dan Verifikasi Header
    let mut magic = [0u8; 4];
    reader.read_exact(&mut magic).map_err(|e| e.to_string())?;
    if &magic != MAGIC {
        return Err("Format file tidak valid (Magic bytes tidak cocok).".to_string());
    }

    let mut ver_buf = [0u8; 4];
    reader.read_exact(&mut ver_buf).map_err(|e| e.to_string())?;
    let version = u32::from_le_bytes(ver_buf);
    if version != VERSION {
        return Err(format!("Versi file tidak didukung (v{}).", version));
    }

    // 2. Baca Jumlah Data
    let mut u32_buf = [0u8; 4];
    reader.read_exact(&mut u32_buf).map_err(|e| e.to_string())?;
    let vert_count = u32::from_le_bytes(u32_buf) as usize;

    reader.read_exact(&mut u32_buf).map_err(|e| e.to_string())?;
    let idx_count = u32::from_le_bytes(u32_buf) as usize;

    // 3. Baca Data Vertex
    let mut vertices = Vec::with_capacity(vert_count);
    let mut f32_buf = [0u8; 4];
    
    let mut read_f32 = |reader: &mut BufReader<File>| -> Result<f32, String> {
        reader.read_exact(&mut f32_buf).map_err(|e| e.to_string())?;
        Ok(f32::from_le_bytes(f32_buf))
    };

    for _ in 0..vert_count {
        let position = [read_f32(&mut reader)?, read_f32(&mut reader)?, read_f32(&mut reader)?];
        let normal = [read_f32(&mut reader)?, read_f32(&mut reader)?, read_f32(&mut reader)?];
        let uv = [read_f32(&mut reader)?, read_f32(&mut reader)?];
        vertices.push(Vertex { position, normal, uv });
    }

    // 4. Baca Data Indeks
    let mut indices = Vec::with_capacity(idx_count);
    for _ in 0..idx_count {
        reader.read_exact(&mut u32_buf).map_err(|e| e.to_string())?;
        indices.push(u32::from_le_bytes(u32_buf));
    }

    println!("[FAST IO] Mesh berhasil diimpor dari {} ({} vertices)", path, vert_count);
    
    // 5. Buat Mesh (fungsi new() akan otomatis menghitung bounding box)
    Ok(Mesh::new("ImportedMesh", vertices, indices))
}