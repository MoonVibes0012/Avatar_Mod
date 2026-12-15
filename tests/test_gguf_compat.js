/* ===== VTuber Forge — tests/test_gguf_compat.js =====
 * Uji kompatibilitas GGUF (Fase 7.6) di sisi JS: parser header yang dipakai
 * UI (escalation.js) harus mengenali arsitektur & kuantisasi apa pun, bukan
 * hanya satu keluarga model.
 *
 * Header dibuat sintetis persis mengikuti spesifikasi GGUF v2/v3, jadi test
 * tidak butuh berkas model besar dan bisa jalan di CI.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'app/src/main/assets');

global.window = global;
global.document = { addEventListener() {}, getElementById() { return null; } };
const esc = require(path.join(ASSETS, 'js/ai/escalation.js'));
const E = esc.VtfEscalation || esc;

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('gguf compat');

// ------------------------------------------------------------ pembangun header

function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function str(s, v1) {
    const b = Buffer.from(s, 'utf8');
    return v1 ? Buffer.concat([u32(b.length), b]) : Buffer.concat([u64(b.length), b]);
}

/**
 * Bangun header GGUF dengan metadata tertentu.
 * kv: [{key, type, value}] type: 'u32' | 'f32' | 'str' | 'arr_str'
 */
function buildGguf(opts) {
    const o = opts || {};
    const version = o.version || 3;
    const v1 = version === 1;
    const kv = o.kv || [];
    // default: 1 tensor F32 256 elemen = 1024 byte data
    const tensors = o.tensors || [{ name: 'token_embd.weight', dims: [64], type: 0 }];
    const parts = [
        Buffer.from('GGUF', 'ascii'),
        u32(version),
        v1 ? u32(tensors.length) : u64(tensors.length),
        v1 ? u32(kv.length) : u64(kv.length)
    ];
    kv.forEach(e => {
        parts.push(str(e.key, v1));
        if (e.type === 'u32') { parts.push(u32(4), u32(e.value)); }
        else if (e.type === 'f32') { const b = Buffer.alloc(4); b.writeFloatLE(e.value); parts.push(u32(6), b); }
        else if (e.type === 'str') { parts.push(u32(8), str(e.value, v1)); }
        else if (e.type === 'arr_str') {
            parts.push(u32(9), u32(8));
            parts.push(v1 ? u32(e.value.length) : u64(e.value.length));
            e.value.forEach(s => parts.push(str(s, v1)));
        }
    });
    tensors.forEach(t => {
        parts.push(str(t.name, v1));
        parts.push(u32(t.dims.length));
        t.dims.forEach(d => parts.push(v1 ? u32(d) : u64(d)));
        parts.push(u32(t.type));
        parts.push(u64(t.offset || 0));
    });
    let buf = Buffer.concat(parts);
    const pad = (32 - (buf.length % 32)) % 32;
    if (pad) buf = Buffer.concat([buf, Buffer.alloc(pad)]);
    const data = o.dataBytes === undefined ? 1024 : o.dataBytes;
    return Buffer.concat([buf, Buffer.alloc(data)]);
}

const ARCHS = ['llama', 'qwen2', 'qwen3', 'phi3', 'gemma3', 'mistral', 'smollm2'];

// ------------------------------------------------------------------ test

test('parser mengenali 7 arsitektur berbeda', () => {
    ARCHS.forEach(arch => {
        const buf = buildGguf({
            kv: [
                { key: 'general.architecture', type: 'str', value: arch },
                { key: arch + '.block_count', type: 'u32', value: 24 },
                { key: arch + '.embedding_length', type: 'u32', value: 1024 },
                { key: 'general.file_type', type: 'u32', value: 15 }
            ]
        });
        const meta = E.parseGgufMeta(buf);
        assert.ok(meta, arch + ': metadata harus terbaca');
        assert.strictEqual(meta.kv['general.architecture'], arch, arch + ': arch salah');
        assert.strictEqual(meta.kv[arch + '.block_count'], 24, arch + ': block_count hilang');
    });
});

test('kuantisasi dibaca dari general.file_type (Q4_K_M = 15)', () => {
    const buf = buildGguf({
        kv: [
            { key: 'general.architecture', type: 'str', value: 'qwen2' },
            { key: 'general.file_type', type: 'u32', value: 15 }
        ]
    });
    const meta = E.parseGgufMeta(buf);
    assert.strictEqual(E.detectQuant('model.gguf', meta), 'Q4_K_M');
});

test('IQ1_S (24) terdeteksi & memicu Extreme Mode', () => {
    const buf = buildGguf({
        kv: [
            { key: 'general.architecture', type: 'str', value: 'llama' },
            { key: 'general.file_type', type: 'u32', value: 24 }
        ]
    });
    const meta = E.parseGgufMeta(buf);
    assert.strictEqual(E.detectQuant('x.gguf', meta), 'IQ1_S');
    const p = E.profile({ name: 'SmolLM2-135M', meta: meta });
    assert.strictEqual(p.tier, 'extreme');
    assert.strictEqual(p.quant, 'IQ1_S');
});

test('array besar (vocab) tidak menyembunyikan metadata setelahnya', () => {
    // 5 000 token: tanpa skip yang benar, file_type & chat_template akan hilang.
    const vocab = [];
    for (let i = 0; i < 5000; i++) vocab.push('tok' + i);
    const buf = buildGguf({
        kv: [
            { key: 'general.architecture', type: 'str', value: 'llama' },
            { key: 'tokenizer.ggml.tokens', type: 'arr_str', value: vocab },
            { key: 'general.file_type', type: 'u32', value: 7 },
            { key: 'tokenizer.chat_template', type: 'str', value: '{{messages}}' }
        ]
    });
    const meta = E.parseGgufMeta(buf);
    assert.strictEqual(meta.kv['general.file_type'], 7, 'file_type harus ditemukan setelah array besar');
    assert.strictEqual(meta.kv['tokenizer.chat_template'], '{{messages}}', 'chat_template harus ditemukan');
});

test('GGUF v1 (u32 panjang string) tetap terbaca', () => {
    const buf = buildGguf({
        version: 1,
        kv: [
            { key: 'general.architecture', type: 'str', value: 'llama' },
            { key: 'general.file_type', type: 'u32', value: 2 }
        ]
    });
    const meta = E.parseGgufMeta(buf);
    assert.ok(meta, 'v1 harus terbaca');
    assert.strictEqual(meta.kv['general.architecture'], 'llama');
    assert.strictEqual(E.detectQuant('x', meta), 'Q4_0');
});

test('magic salah ditolak (bukan crash)', () => {
    const bad = Buffer.from('NOPE' + 'x'.repeat(100));
    const meta = E.parseGgufMeta(bad);
    assert.ok(meta === null || meta === undefined || meta.ok === false, 'harus ditolak');
});

test('berkas terpotong ditolak dengan aman', () => {
    const full = buildGguf({
        kv: [
            { key: 'general.architecture', type: 'str', value: 'llama' },
            { key: 'tokenizer.chat_template', type: 'str', value: 'x'.repeat(200) }
        ]
    });
    const cut = full.subarray(0, Math.floor(full.length / 3));
    let threw = false;
    let meta = null;
    try { meta = E.parseGgufMeta(cut); } catch (e) { threw = true; }
    assert.ok(!threw, 'tidak boleh melempar');
    assert.ok(meta, 'parser tetap mengembalikan sebagian metadata');
    assert.strictEqual(meta.truncated, true, 'berkas terpotong harus ditandai truncated');
    assert.strictEqual(meta.complete, false);
});

test('berkas utuh ditandai complete', () => {
    const buf = buildGguf({
        kv: [{ key: 'general.architecture', type: 'str', value: 'llama' }],
        dataBytes: 4096
    });
    const meta = E.parseGgufMeta(buf);
    assert.strictEqual(meta.truncated, false);
    assert.strictEqual(meta.complete, true);
    assert.strictEqual(meta.kvCount, meta.kvExpected);
});

test('chat template terdeteksi untuk model yang punya, null untuk yang tidak', () => {
    const withTpl = buildGguf({
        kv: [
            { key: 'general.architecture', type: 'str', value: 'qwen2' },
            { key: 'tokenizer.chat_template', type: 'str', value: '<|im_start|>' }
        ]
    });
    const noTpl = buildGguf({
        kv: [{ key: 'general.architecture', type: 'str', value: 'smollm2' }]
    });
    assert.ok(E.parseGgufMeta(withTpl).kv['tokenizer.chat_template']);
    assert.ok(!E.parseGgufMeta(noTpl).kv['tokenizer.chat_template']);
});

test('tier profiler: 135M → extreme, 0.8B → tiny, 4B → standard', () => {
    assert.strictEqual(E.profile({ name: 'SmolLM2-135M.i1-IQ1_S' }).tier, 'extreme');
    assert.strictEqual(E.profile({ name: 'Qwen3.5-0.8B-Q4_K_M' }).tier, 'tiny');
    assert.strictEqual(E.profile({ name: 'gemma-3-4b-it-Q4_K_M' }).tier, 'standard');
});

test('preset extreme memaksa GBNF, thinking off, retry ≤3', () => {
    const p = E.profile({ name: 'Falcon-H1-Tiny-100M-abliterated-IQ1_S' });
    assert.strictEqual(p.tier, 'extreme');
    assert.ok(p.preset);
    assert.strictEqual(p.preset.alwaysGbnf, true);
    assert.strictEqual(p.preset.thinking, 0);
    assert.ok(p.preset.maxRetry <= 3);
    assert.ok(p.preset.temperature <= 0.2);
});

test('Rust gguf.rs memakai tabel file_type yang sama dengan llama.h', () => {
    const rust = fs.readFileSync(path.join(ROOT, 'native-engine/src/llm/gguf.rs'), 'utf8');
    const pairs = [[15, 'Q4_K_M'], [24, 'IQ1_S'], [30, 'IQ4_XS'], [18, 'Q6_K'], [10, 'Q2_K']];
    pairs.forEach(([id, name]) => {
        assert.ok(rust.includes(id + ' => "' + name + '"'), 'file_type ' + id + ' harus ' + name);
    });
});

test('Rust gguf.rs mendukung split multi-part', () => {
    const rust = fs.readFileSync(path.join(ROOT, 'native-engine/src/llm/gguf.rs'), 'utf8');
    assert.ok(rust.includes('split_parts'), 'API split_parts hilang');
    assert.ok(rust.includes('-of-'), 'pola nama split harus dikenali');
});

test('uji model nyata bila tersedia (SmolLM2-135M IQ1_S)', () => {
    const p = process.env.VTF_MODEL_C || '/tmp/models/SmolLM2-135M.i1-IQ1_S.gguf';
    if (!fs.existsSync(p)) {
        console.log('    (dilewati: model uji tidak ada)');
        return;
    }
    const buf = fs.readFileSync(p);
    const meta = E.parseGgufMeta(buf);
    assert.strictEqual(meta.complete, true, 'model nyata harus lolos validasi struktur');
    assert.strictEqual(meta.kv['general.architecture'], 'llama');
    assert.strictEqual(E.detectQuant(p, meta), 'IQ1_S');
    const prof = E.profile({ name: p.split('/').pop(), bytes: buf.length, meta: meta });
    assert.strictEqual(prof.tier, 'extreme');
});

console.log('');
if (failures.length) {
    console.error(failures.length + ' uji gagal: ' + failures.join(', '));
    process.exitCode = 1;
} else {
    console.log(pass + ' assertion lulus');
}
