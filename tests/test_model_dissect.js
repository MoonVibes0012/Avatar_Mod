/* ===== VTuber Forge — tests/test_model_dissect.js =====
 * Pembedahan model tanpa model besar: GGUF sintetis ditulis langsung oleh uji
 * ini (header + tabel tensor, tanpa bobot), lalu dibaca oleh
 * `tools/gguf_probe.py`. Yang dikunci:
 *   1. probe mengenali campuran tipe (selective/mixed quant);
 *   2. `output.weight` Q6_K dilaporkan terpisah;
 *   3. rollup per layer dan persentase byte konsisten;
 *   4. berkas rusak/terpotong ditolak, bukan crash.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PROBE = path.join(ROOT, 'tools', 'gguf_probe.py');

/* GGUF v3 minimal: 2 metadata + 4 tensor (Q4_K, IQ2_S, Q6_K output, F32 norm). */
function writeGguf(file) {
    const parts = [];
    const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
    const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
    const str = (s) => {
        const b = Buffer.from(s, 'utf8');
        return Buffer.concat([u64(b.length), b]);
    };

    const kvs = [
        ['general.architecture', 8, 'qwen35'],
        ['general.file_type', 10, 15],       // klaim Q4_K_M
        ['qwen35.block_count', 4, 2],
        ['qwen35.embedding_length', 4, 256],
        ['qwen35.context_length', 4, 262144]
    ];
    const tensors = [
        ['blk.0.attn_q.weight', 12, 256],    // Q4_K
        ['blk.0.ffn_down.weight', 22, 256],  // IQ2_S
        ['blk.1.attn_q.weight', 22, 256],    // IQ2_S
        ['output.weight', 14, 256],          // Q6_K
        ['blk.0.attn_norm.weight', 0, 4]     // F32
    ];

    parts.push(Buffer.from('GGUF', 'ascii'), u32(3), u64(tensors.length), u64(kvs.length));
    for (const [k, t, v] of kvs) {
        parts.push(str(k), u32(t));
        if (t === 8) parts.push(str(v));
        else if (t === 10) parts.push(u64(v));
        else parts.push(u32(v));
    }
    let offset = 0;
    const layout = { 0: [1, 4], 12: [256, 144], 14: [256, 210], 22: [256, 82] };
    for (const [name, ty, elems] of tensors) {
        parts.push(str(name), u32(1), u64(elems), u32(ty), u64(offset));
        const [blk, bytes] = layout[ty];
        offset += (elems / blk) * bytes;
    }
    let header = Buffer.concat(parts);
    const pad = (32 - (header.length % 32)) % 32;
    header = Buffer.concat([header, Buffer.alloc(pad)]);
    fs.writeFileSync(file, Buffer.concat([header, Buffer.alloc(offset)]));
    return offset;
}

function runProbe(file, extra) {
    const args = [PROBE, file, '--json', file + '.json'].concat(extra || []);
    const r = spawnSync('python3', args, { encoding: 'utf8' });
    return r;
}

function main() {
    let failures = 0;
    const check = (ok, label, detail) => {
        if (ok) console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
        else { failures++; console.log('FAIL ' + label + (detail ? ' — ' + detail : '')); }
    };

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vtf-dissect-'));
    const file = path.join(dir, 'synthetic-mixed.gguf');
    const md = path.join(dir, 'report.md');
    writeGguf(file);

    const r = runProbe(file, ['--markdown', md]);
    check(r.status === 0, 'probe membaca GGUF sintetis', (r.stderr || '').split('\n')[0]);
    let info = null;
    try { info = JSON.parse(fs.readFileSync(file + '.json', 'utf8')); } catch (e) { /* tetap gagal di bawah */ }
    check(!!info, 'laporan JSON dihasilkan');
    if (!info) { console.log('\n' + failures + ' uji gagal'); process.exit(1); }

    check(info.architecture === 'qwen35', 'arsitektur terbaca', info.architecture);
    check(info.tensor_count === 5, 'jumlah tensor', String(info.tensor_count));
    check(info.file_type === 15 && info.size_label === null, 'file_type mentah dilaporkan', String(info.file_type));
    check(Object.keys(info.type_bytes).length === 4, 'empat tipe quant terdeteksi',
        Object.keys(info.type_bytes).join(','));
    check(info.type_bytes.IQ2_S > info.type_bytes.Q4_K, 'IQ2_S dominan menurut byte',
        'IQ2_S=' + info.type_bytes.IQ2_S + ' Q4_K=' + info.type_bytes.Q4_K);
    const outw = info.top_tensors.find((t) => t.name === 'output.weight');
    check(!!outw && outw.type === 'Q6_K', 'output.weight dikenali Q6_K', outw ? outw.type : 'hilang');
    check(info.layer_quant_map['0'] && info.layer_quant_map['0'].Q4_K >= 1 &&
        info.layer_quant_map['0'].IQ2_S >= 1, 'rollup per layer memuat campuran',
        JSON.stringify(info.layer_quant_map['0'] || {}));
    const total = Object.values(info.type_bytes).reduce((a, b) => a + b, 0);
    check(total === info.tensor_bytes, 'byte per tipe menjumlah ke total tensor',
        total + ' vs ' + info.tensor_bytes);

    check(fs.existsSync(md), 'laporan markdown dihasilkan');
    const text = fs.readFileSync(md, 'utf8');
    check(/output\.weight/.test(text) && /Q6_K/.test(text), 'markdown menyebut output.weight Q6_K');
    check(/Chat template/.test(text), 'markdown memuat bagian chat template');

    // Berkas rusak: magic salah → harus gagal dengan pesan, bukan traceback panjang.
    const bad = path.join(dir, 'bad.gguf');
    fs.writeFileSync(bad, Buffer.from('BUKAN GGUF', 'ascii'));
    const rb = spawnSync('python3', [PROBE, bad], { encoding: 'utf8' });
    check(rb.status !== 0 && /bukan GGUF/.test(rb.stderr + rb.stdout), 'berkas non-GGUF ditolak');

    // Berkas terpotong: header mengklaim 5 tensor tetapi data hilang.
    const trunc = path.join(dir, 'trunc.gguf');
    fs.writeFileSync(trunc, fs.readFileSync(file).slice(0, 200));
    const rt = spawnSync('python3', [PROBE, trunc], { encoding: 'utf8' });
    check(rt.status !== 0, 'berkas terpotong ditolak (exit ' + rt.status + ')');

    fs.rmSync(dir, { recursive: true, force: true });
    if (failures) {
        console.log('\n' + failures + ' uji gagal');
        process.exit(1);
    }
    console.log('\nPembedahan model konsisten pada GGUF sintetis');
}

main();
