/* ===== VTuber Forge — tests/test_model_optimizer.js =====
 * Uji 🎚️ Model Optimizer: logika panel (tanpa DOM) + kontrak rantai
 * UI → payload JNI → op Rust → berkas GGUF.
 *
 * Yang dikunci:
 *  - slider target: batas 0.1B…parameter asli, langkah 0.1B, preset tersedia
 *  - peringatan <0.2B, kuantisasi non-native, RAM tidak cukup
 *  - payload JNI memakai nama field yang benar-benar dibaca Rust
 *    (op/path/out_dir/target_params/quant/min_layers)
 *  - parse nama varian + penamaan unik
 *  - modul benar-benar dimuat app.html dan tombolnya ada di panel AI
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'app/src/main/assets');

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('model optimizer');

const opt = require(path.join(ASSETS, 'js/ui/model_optimizer_ui.js'));
const rust = read('native-engine/src/llm/optimizer.rs');
const gguf = read('native-engine/src/llm/gguf.rs');
const jni = read('native-engine/src/llm/jni_bridge.rs');
const ui = read('app/src/main/assets/js/ui/ai_models_ui.js');
const html = fs.readFileSync(path.join(ASSETS, 'app.html'), 'utf8');
const mcp = read('app/src/main/assets/js/ai/mcp.js');

// ------------------------------------------------------------------ target

test('target dijepit ke 0.1B…parameter asli', () => {
    assert.strictEqual(opt.clampTargetB(5, 0.8), 0.8, 'tidak boleh melebihi model asli');
    assert.strictEqual(opt.clampTargetB(0.01, 0.8), 0.1, 'batas bawah 0.1B');
    assert.strictEqual(opt.clampTargetB('abc', 0.8), 0.8, 'nilai tak valid → parameter asli');
    assert.strictEqual(opt.clampTargetB(-3, 2), 0.1);
});

test('target selalu kelipatan 0.1B', () => {
    assert.strictEqual(opt.clampTargetB(0.27, 2), 0.3);
    assert.strictEqual(opt.clampTargetB(1.04, 2), 1.0);
});

test('step naik/turun 0.1B dan berhenti di batas', () => {
    assert.strictEqual(opt.stepTarget(0.5, 1, 2), 0.6);
    assert.strictEqual(opt.stepTarget(0.5, -1, 2), 0.4);
    assert.strictEqual(opt.stepTarget(0.1, -1, 2), 0.1);
    assert.strictEqual(opt.stepTarget(2, 1, 2), 2);
});

test('preset 0.1/0.2/0.3/0.5/0.8/1/1.5/2 tersedia', () => {
    assert.deepStrictEqual(opt.PRESETS, [0.1, 0.2, 0.3, 0.5, 0.8, 1, 1.5, 2]);
});

// -------------------------------------------------------------- kuantisasi

test('dropdown punya Q8_0, Q4_K_M, Q2_K, IQ1_S', () => {
    const ids = opt.QUANTS.map(q => q.id);
    ['KEEP', 'Q8_0', 'Q4_0', 'Q4_K_M', 'Q2_K', 'IQ1_S'].forEach(id => {
        assert.ok(ids.indexOf(id) >= 0, 'kuantisasi ' + id + ' harus ada di dropdown');
    });
});

test('hanya Q8_0/Q4_0/F16/F32 ditandai native (jujur soal K-quant)', () => {
    assert.strictEqual(opt.quantById('Q8_0').native, true);
    assert.strictEqual(opt.quantById('Q4_0').native, true);
    assert.strictEqual(opt.quantById('Q4_K_M').native, false);
    assert.strictEqual(opt.quantById('IQ1_S').native, false);
});

test('kuantisasi tak dikenal jatuh ke KEEP, bukan undefined', () => {
    assert.strictEqual(opt.quantById('NGARANG').id, 'KEEP');
});

// ---------------------------------------------------------------- estimasi

test('estimasi ukuran turun saat quant lebih kecil', () => {
    const q8 = opt.estimate(8e8, 'Q8_0', { nCtx: 2048, layers: 24, embd: 1024 });
    const q4 = opt.estimate(8e8, 'Q4_0', { nCtx: 2048, layers: 24, embd: 1024 });
    assert.ok(q4.weightsBytes < q8.weightsBytes, 'Q4_0 harus lebih kecil dari Q8_0');
    assert.ok(q8.weightsBytes > 700 * 1048576 && q8.weightsBytes < 900 * 1048576);
});

test('estimasi menyertakan KV cache hanya bila layer/embd diketahui', () => {
    const withKv = opt.estimate(1e9, 'Q8_0', { nCtx: 2048, layers: 24, embd: 1024 });
    const noKv = opt.estimate(1e9, 'Q8_0', { nCtx: 2048 });
    assert.ok(withKv.kvBytes > 0);
    assert.strictEqual(noKv.kvBytes, 0);
});

test('formatBytes membaca MB/GB dengan benar', () => {
    assert.strictEqual(opt.formatBytes(512), '512 B');
    assert.strictEqual(opt.formatBytes(2048), '2.0 KB');
    assert.strictEqual(opt.formatBytes(5 * 1048576), '5.0 MB');
    assert.strictEqual(opt.formatBytes(2 * 1073741824), '2.00 GB');
    assert.strictEqual(opt.formatBytes(-1), '—');
});

// ---------------------------------------------------------------- peringatan

test('peringatan muncul untuk target <0.2B', () => {
    const w = opt.warningsFor({ targetB: 0.1, srcParamsB: 0.8, quant: 'KEEP', ramFreeMb: 0 }, null);
    assert.ok(w.some(t => /0\.2B/.test(t)), 'harus memperingatkan target <0.2B');
});

test('peringatan muncul untuk kuantisasi non-native', () => {
    const w = opt.warningsFor({ targetB: 0.5, srcParamsB: 0.8, quant: 'Q4_K_M', ramFreeMb: 0 }, null);
    assert.ok(w.some(t => /tidak bisa dibuat di perangkat/.test(t)));
});

test('peringatan RAM muncul bila estimasi melebihi RAM bebas', () => {
    const est = opt.estimate(2e9, 'Q8_0', { nCtx: 4096, layers: 32, embd: 4096 });
    const w = opt.warningsFor({ targetB: 2, srcParamsB: 2, quant: 'Q8_0', ramFreeMb: 64 }, est);
    assert.ok(w.some(t => /RAM bebas/.test(t)));
});

test('tanpa masalah → tidak ada peringatan palsu', () => {
    const w = opt.warningsFor({ targetB: 0.5, srcParamsB: 0.8, quant: 'Q8_0', ramFreeMb: 4096, layers: 24 }, null);
    assert.deepStrictEqual(w, []);
});

// ------------------------------------------------------------------ payload

test('payload preview memakai op optimize_plan', () => {
    const b = opt.buildRequest({ path: '/m/a.gguf', outDir: '/d', quant: 'Q8_0', targetB: 0.3, srcParamsB: 0.8 }, false);
    assert.strictEqual(b.op, 'optimize_plan');
    assert.strictEqual(b.path, '/m/a.gguf');
    assert.strictEqual(b.out_dir, '/d');
    assert.strictEqual(b.target_params, 300000000);
    assert.strictEqual(b.quant, 'Q8_0');
    assert.strictEqual(b.min_layers, 4);
});

test('payload apply memakai op optimize_model', () => {
    const b = opt.buildRequest({ path: '/m/a.gguf', outDir: '/d', quant: 'KEEP', targetB: 0.5, srcParamsB: 0.8 }, true);
    assert.strictEqual(b.op, 'optimize_model');
});

test('target sama dengan asli tidak mengirim target_params (tanpa pruning)', () => {
    const b = opt.buildRequest({ path: '/m/a.gguf', outDir: '/d', quant: 'KEEP', targetB: 0.8, srcParamsB: 0.8 }, false);
    assert.strictEqual(b.target_params, undefined, 'jangan minta prune bila target = asli');
});

test('setiap field payload dibaca oleh jni_bridge Rust', () => {
    const b = opt.buildRequest({ path: '/m/a.gguf', outDir: '/d', quant: 'Q8_0', targetB: 0.3, srcParamsB: 0.8 }, true);
    Object.keys(b).forEach(k => {
        if (k === 'op') return;
        assert.ok(jni.includes('"' + k + '"'), 'Rust harus membaca field ' + k);
    });
});

test('op optimizer terdaftar di jni_bridge', () => {
    ['model_meta', 'optimize_plan', 'optimize_model', 'list_variants', 'delete_variant'].forEach(op => {
        assert.ok(jni.includes('"' + op + '" =>'), 'op ' + op + ' belum ada di match');
    });
});

// ------------------------------------------------------------------ rencana

test('summarizePlan menampilkan layer & penurunan parameter', () => {
    const s = opt.summarizePlan({
        ok: true, layers_total: 30, layers_keep: 18, params_total: 8e8, params_estimate: 5e8,
        bytes_estimate: 400 * 1048576, quant_source: 'Q8_0', requant: false, out_name: 'x.gguf',
        warnings: ['a'], blocked: []
    });
    assert.ok(s.ok);
    assert.ok(s.lines.some(l => /18 \/ 30/.test(l)));
    assert.ok(s.lines.some(l => /−38%/.test(l)), 'persentase penurunan: ' + s.lines.join(' | '));
    assert.deepStrictEqual(s.warnings, ['a']);
});

test('summarizePlan meneruskan error native apa adanya', () => {
    const s = opt.summarizePlan({ ok: false, error: 'berkas terpotong', hint: 'impor ulang' });
    assert.strictEqual(s.ok, false);
    assert.strictEqual(s.error, 'berkas terpotong');
    assert.strictEqual(s.hint, 'impor ulang');
});

test('summary menangani plan kosong tanpa throw', () => {
    const s = opt.summarizePlan(null);
    assert.strictEqual(s.ok, false);
    assert.ok(s.error.length > 0);
});

// ------------------------------------------------------------------ varian

test('parseVariants membaca nama pruned → label/param/quant', () => {
    const v = opt.parseVariants({
        ok: true, items: [{ name: 'Qwen_pruned_0.3B_Q8_0.gguf', path: '/d/x', bytes: 300 * 1048576, mb: 300 }]
    });
    assert.strictEqual(v.length, 1);
    assert.strictEqual(v[0].paramsLabel, '0.3B');
    assert.strictEqual(v[0].quant, 'Q8_0');
    assert.ok(v[0].label.indexOf('0.3B') >= 0);
});

test('parseVariants aman untuk JSON rusak / kosong', () => {
    assert.deepStrictEqual(opt.parseVariants('{bukan json'), []);
    assert.deepStrictEqual(opt.parseVariants(null), []);
    assert.deepStrictEqual(opt.parseVariants({ ok: true }), []);
});

test('variantName unik dan membersihkan karakter aneh', () => {
    const a = opt.variantName('Qwen 3.5 / 0.8b.gguf', 0.3, 'Q8_0', []);
    assert.strictEqual(a, 'Qwen_3.5___0.8b_pruned_0.3B_Q8_0.gguf');
    const b = opt.variantName('Qwen 3.5 / 0.8b.gguf', 0.3, 'Q8_0', [a]);
    assert.notStrictEqual(b, a, 'nama harus unik bila sudah ada');
    assert.ok(/_v2\.gguf$/.test(b));
});

// ------------------------------------------------------------ rantai Rust

test('optimizer.rs memangkas tensor layer di atas batas', () => {
    assert.ok(rust.includes('fn layer_of'), 'harus mengenali nama blk.N.*');
    assert.ok(rust.includes('l as u32) < plan.layers_keep') || rust.includes('< plan.layers_keep'));
    assert.ok(rust.includes('format!("{}.block_count", arch)'), 'block_count wajib disesuaikan');
});

test('optimizer.rs tidak pernah menyentuh berkas sumber', () => {
    assert.ok(!/remove_file\(&?model\.path/.test(rust), 'model asli tidak boleh dihapus/ditimpa');
    assert.ok(rust.includes('delete_variant'), 'hapus varian punya jalur sendiri');
    assert.ok(rust.includes('starts_with(&canon_dir)') || rust.includes('canon_dir'), 'hapus harus dibatasi folder');
});

test('gguf.rs menolak berkas terpotong & magic salah', () => {
    assert.ok(gguf.includes('bukan berkas GGUF'));
    assert.ok(gguf.includes('berkas terpotong'));
    assert.ok(gguf.includes('MAX_TENSORS'));
});

test('requant hanya untuk tipe yang bisa didequant', () => {
    const q = read('native-engine/src/llm/quantizer.rs');
    assert.ok(q.includes('dequant {} belum didukung'));
    assert.ok(q.includes('decode_to_f32'));
});

// ------------------------------------------------------------ rantai UI

test('modul optimizer dimuat app.html setelah ai_models_ui', () => {
    const a = html.indexOf('js/ui/ai_models_ui.js');
    const b = html.indexOf('js/ui/model_optimizer_ui.js');
    assert.ok(a > 0 && b > 0, 'keduanya harus dimuat');
    assert.ok(b > a, 'optimizer perlu ai_models_ui lebih dulu (VtfLlmHost)');
});

test('panel AI punya tombol Optimalkan per model', () => {
    assert.ok(ui.includes('data-act="optimize"'));
    assert.ok(ui.includes('doOptimize'));
    assert.ok(ui.includes("request('model_meta'"), 'metadata diambil dari header GGUF, bukan tebakan');
});

test('MCP menyediakan llm.optimize_model / list_variants / delete_variant', () => {
    ['llm.optimize_model', 'llm.list_variants', 'llm.delete_variant'].forEach(n => {
        assert.ok(mcp.includes("tool('" + n + "'"), 'tool ' + n + ' belum terdaftar');
    });
});

test('MCP memakai satu jalur native (tidak menduplikasi map pending)', () => {
    assert.ok(mcp.includes('opt.call(body)'), 'MCP harus lewat VtfModelOptimizer.call');
});

test('Kotlin menyediakan folder optimized nyata, bukan path tebakan', () => {
    const kt = read('app/src/main/java/com/onisonge/vtuberforge/LocalLlmBridge.kt');
    assert.ok(kt.includes('fun optimizedDir()'));
    assert.ok(kt.includes('llm"), "optimized"'));
});

console.log('');
if (failures.length) {
    console.error(failures.length + ' uji gagal: ' + failures.join(', '));
    process.exitCode = 1;
} else {
    console.log(pass + ' assertion lulus');
}
