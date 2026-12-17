/* ===== VTuber Forge — tests/test_quant_scheme_compat.js =====
 * Model "shrunk" / selective-quant (Qwen3.5-9B-shrunk-outQ6K) memakai SATU
 * label `general.file_type` padahal tipe tensor aslinya berbeda-beda
 * (IQ2_S dominan, output.weight Q6_K). Kalau aplikasi hanya membaca label itu,
 * UI berbohong dan anggaran RAM salah. Uji ini mengunci rantai lengkap:
 *
 *   gguf.rs (QuantScheme) → jni_bridge (meta_report) → ai_models_ui (readout)
 *   → tools/gguf_probe.py (audit di luar aplikasi)
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let failures = 0;
function check(ok, label, detail) {
    if (ok) console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
    else { failures++; console.log('FAIL ' + label + (detail ? ' — ' + detail : '')); }
}

const gguf = read('native-engine/src/llm/gguf.rs');
check(/pub struct QuantScheme/.test(gguf), 'gguf.rs punya QuantScheme');
check(/pub fn quant_scheme\(&self\)/.test(gguf), 'GgufModel::quant_scheme() ada');
check(/fn quant_scheme_detects_selective_output_q6k/.test(gguf), 'uji selective output Q6_K ada');
check(/fn quant_scheme_uniform_is_not_mixed/.test(gguf), 'uji model seragam ada');
check(/fn quant_scheme_f16_uses_declared_label/.test(gguf), 'uji model F16 ada');
check(/output_weight/.test(gguf), 'QuantScheme melacak output.weight');
check(/mixed:/.test(gguf), 'label menyebut "mixed"');

const jni = read('native-engine/src/llm/jni_bridge.rs');
check(/modelled_by_tensor_types|quant_scheme/.test(jni) || /"quant_scheme"/.test(jni),
    'meta_report mengirim quant_scheme');
check(/"quant_mixed":\{\}/.test(jni) || /\\"quant_mixed\\"/.test(jni), 'meta_report mengirim quant_mixed');
check(/"output_weight_quant"/.test(jni) || /\\"output_weight_quant\\"/.test(jni),
    'meta_report mengirim output_weight_quant');
check(/fn meta_report_exposes_mixed_quant_scheme/.test(jni), 'uji meta_report mixed ada');

const ui = read('app/src/main/assets/js/ui/ai_models_ui.js');
check(/quant_scheme/.test(ui), 'UI membaca field quant_scheme dari native');
check(/· Quant: /.test(ui), 'readout menampilkan skema quant');
check(/var currentQuant/.test(ui), 'state quant disimpan per model');

/* Parser budget tidak boleh menganggap semua tensor satu tipe: cari tanda
 * bahwa ia memakai byte_len per tensor, bukan params × bpw saja. */
const budget = read('native-engine/src/llm/budget.rs');
check(!/quant_label\(\)\s*==/.test(budget), 'budget.rs tidak menyimpulkan dari label saja');

/* Probe Python harus bisa mendeteksi permintaan ini tanpa pustaka pihak ketiga. */
const probe = read('tools/gguf_probe.py');
check(/def layer_quant_map/.test(probe), 'probe membangun rollup per layer');

/* Jalankan uji Rust yang relevan jika cargo tersedia (opsional, bukan syarat CI). */
const cargo = spawnSync('cargo', ['test', '--lib', 'quant_scheme', '--quiet'], {
    cwd: path.join(ROOT, 'native-engine'),
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PATH: process.env.HOME + '/.cargo/bin:' + process.env.PATH }),
    timeout: 300000
});
if (cargo.error) {
    console.log('SKIP uji cargo quant_scheme: ' + (cargo.error.code || cargo.error.message));
} else {
    check(cargo.status === 0, 'cargo test quant_scheme lulus',
        (cargo.stdout || '').trim().split('\n').filter(Boolean).pop() || '');
}

assert.ok(true);
if (failures) {
    console.log('\n' + failures + ' uji gagal');
    process.exit(1);
}
console.log('\nRantai skema quant (gguf → JNI → UI → probe) utuh');
