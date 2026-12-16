/* ===== VTuber Forge — tests/test_flash_attn_ui.js =====
 * Uji kontrak untuk UI Flash Attention + jalur konfigurasinya.
 *
 * Panel ini tidak bisa dijalankan di Node (butuh DOM), jadi yang diuji adalah
 * rantai kontraknya: label UI → kunci localStorage → payload JNI → field
 * GenerationConfig → parameter context llama.cpp. Kalau salah satu mata rantai
 * putus, fitur "hemat 30–50% KV" hanya jadi tombol hiasan.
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

console.log('flash attention UI');

const ui = read('app/src/main/assets/js/ui/ai_models_ui.js');
const localAi = read('app/src/main/assets/js/ai/local_ai.js');
const shim = read('native-engine/llm_shim/vtf_llm_shim.cpp');
const core = read('native-engine/src/llm/core.rs');
const backend = read('native-engine/src/llm/llama_backend.rs');
// Sejak 2.2 lapisan FFI pindah ke submodul `llama/`; kontraknya tetap sama,
// jadi uji ini membaca berkas baru alih-alih berkas adaptor.
const ctx = read('native-engine/src/llm/llama/context.rs');
const streaming = read('native-engine/src/llm/llama/streaming.rs');
const jni = read('native-engine/src/llm/jni_bridge.rs');
const html = fs.readFileSync(path.join(ASSETS, 'app.html'), 'utf8');

test('section Performa LLM ada', () => {
    // Emoji di judul dihapus (DESIGN_RULES §1): penanda status memakai titik aksen.
    assert.ok(ui.includes('Performa LLM'));
    assert.ok(ui.includes('Hemat 30–50% KV'), 'badge penghematan wajib ada');
});

test('toggle Flash Attention mengirim flash_attn', () => {
    assert.ok(/switchRow\('Flash Attention'/.test(ui));
    assert.ok(ui.includes('flash_attn: !!perf.flash_attn'));
});

test('KV cache punya tiga pilihan F16/Q8/Q4', () => {
    assert.ok(ui.includes("{ v: 'f16', t: 'FP16' }"));
    assert.ok(ui.includes("{ v: 'q8_0', t: 'Q8' }"));
    assert.ok(ui.includes("{ v: 'q4_0', t: 'Q4' }"));
    assert.ok(ui.includes("type_k: perf.kv === 'f16' ? 'f16' : perf.kv"));
    assert.ok(ui.includes("type_v: perf.kv === 'f16' ? 'f16' : perf.kv"));
});

test('slider n_gpu_layers dan n_threads ada', () => {
    assert.ok(ui.includes('data-opt="n_gpu_layers"'));
    assert.ok(ui.includes('data-opt="n_threads"'));
    assert.ok(ui.includes('big.LITTLE'), 'penjelasan thread otomatis');
});

test('readout menampilkan flash attn, KV, GPU, RAM', () => {
    const m = /Flash Attn: ' \+[\s\S]{0,400}?Est RAM/.exec(ui);
    assert.ok(m, 'format readout harus memuat keempat komponen');
    assert.ok(ui.includes('Est RAM'));
});

test('estimasi RAM bereaksi terhadap KV & flash attention', () => {
    assert.ok(ui.includes("perf.kv === 'q8_0' ? 0.53"));
    assert.ok(ui.includes('flashFactor'));
});

test('preferensi disimpan di localStorage dan dibaca ulang', () => {
    assert.ok(ui.includes("PERF_KEY = 'vtf.llm.perf.v1'"));
    assert.ok(ui.includes("GUARD_KEY = 'vtf.llm.guard.v1'"));
    assert.ok(ui.includes('localStorage.setItem(PERF_KEY'));
    assert.ok(ui.includes('readPrefs()'));
});

test('load() meneruskan konfigurasi performa ke JNI', () => {
    assert.ok(/load: function \(path, o\) \{\s*\n?\s*return request\('load', Object\.assign\(\{ path: path \}, o \|\| opts, perfConfig\(\), guardConfig\(\)\)\)/.test(ui)
        || ui.includes("request('load', Object.assign({ path: path }, o || opts, perfConfig(), guardConfig()))"));
    assert.ok(ui.includes('function perfConfig()'));
});

test('panel punya pilihan Paksa Tool Call (Auto/Native/Forced)', () => {
    assert.ok(ui.includes("{ v: 'auto', t: 'Auto' }, { v: 'native', t: 'Native' }, { v: 'forced', t: 'Forced' }"));
    assert.ok(ui.includes("data-seg=\"toolMode\"") || ui.includes("'toolMode', 'guard'"));
});

test('thinking mode & anggaran token ada di UI', () => {
    assert.ok(ui.includes("{ v: 'off', t: 'Off' }, { v: 'auto', t: 'Auto' }, { v: 'always', t: 'Always' }"));
    assert.ok(ui.includes('Maks token berpikir'));
});

test('panel guardrails: kesehatan, strict, retry, uji model', () => {
    assert.ok(ui.includes('Guardrails'));
    assert.ok(ui.includes('data-role="health"'));
    assert.ok(ui.includes("switchRow('Guardrails Strict'"));
    assert.ok(ui.includes('Maks retry'));
    assert.ok(ui.includes('data-act="probe"'), 'tombol Uji Model');
    assert.ok(ui.includes("id: 'sapaan'") && ui.includes("id: 'loop'"), '5 probe');
});

test('local_ai memakai ToolCallEngine + breaker + health()', () => {
    assert.ok(localAi.includes('window.VtfToolCall.execute'));
    assert.ok(localAi.includes('CircuitBreaker'));
    assert.ok(localAi.includes('health: function ()'));
    assert.ok(localAi.includes('resetBreaker'));
    assert.ok(localAi.includes('thinkMeta'), 'hasil pikir diteruskan ke chat');
});

test('chat_popup menampilkan panel 🧠 Proses Berpikir', () => {
    const chat = read('app/src/main/assets/js/ai/chat_popup.js');
    assert.ok(chat.includes('🧠 Proses Berpikir'));
    assert.ok(chat.includes('vtf-think'));
    assert.ok(chat.includes('addThink(res.think'));
});

test('app.html memuat modul guardrails sebelum pemakainya', () => {
    const order = ['output_guard.js', 'loop_guard.js', 'escalation.js', 'thinking_engine.js', 'tool_call_engine.js', 'local_ai.js'];
    const idx = order.map((f) => html.indexOf(f));
    idx.forEach((i, n) => assert.ok(i >= 0, order[n] + ' tidak dimuat'));
    for (let i = 1; i < idx.length; i++) assert.ok(idx[i] > idx[i - 1], order[i] + ' harus setelah ' + order[i - 1]);
});

test('shim C mengaktifkan flash attention & KV terkuantisasi', () => {
    assert.ok(shim.includes('LLAMA_FLASH_ATTN_TYPE_ENABLED'));
    assert.ok(shim.includes('GGML_TYPE_Q8_0'));
    assert.ok(shim.includes('cp.type_k = kv_from_code(type_k)'));
    assert.ok(shim.includes('type_v != VTF_KV_F16 && !flash_attn'), 'V-cache Q harus menolak tanpa FA');
});

test('shim C memakai grammar sampler & stop sequence', () => {
    assert.ok(shim.includes('llama_sampler_init_grammar'));
    assert.ok(shim.includes('llama_sampler_init_penalties'));
    assert.ok(shim.includes('stop_offset'));
    assert.ok(shim.includes('vtf_llm_generate_ex'));
});

test('Rust core: enum KvType + clamp V saat flash attn mati', () => {
    assert.ok(core.includes('pub enum KvType'));
    assert.ok(core.includes('if !self.flash_attn {'));
    assert.ok(core.includes('self.kv_v = KvType::F16'));
    assert.ok(core.includes('pub grammar: Option<String>'));
    assert.ok(core.includes('pub stops: Vec<String>'));
});

test('FFI Rust memanggil vtf_llm_create_full dengan konfigurasi lengkap', () => {
    assert.ok(ctx.includes('fn vtf_llm_create_full'), 'deklarasi FFI hilang');
    assert.ok(ctx.includes('i32::from(cfg.flash_attn)'), 'flash_attn tidak diteruskan');
    assert.ok(ctx.includes('cfg.kv_k.code()'), 'tipe K tidak diteruskan');
    assert.ok(ctx.includes('cfg.kv_v.code()'), 'tipe V tidak diteruskan');
    assert.ok(ctx.includes('cfg.n_ubatch as i32'), 'n_ubatch tidak diteruskan');
    // Stop sequence: dikemas di streaming.rs, dikirim sebagai char* di session.rs.
    assert.ok(streaming.includes('fn stops_packed'), 'pengemasan stop hilang');
    assert.ok(backend.includes('GenOptions'), 'adaptor memakai GenOptions baru');
});

test('JNI membaca type_k/type_v/grammar/stop & menuning thread', () => {
    assert.ok(jni.includes('json_str_array'));
    assert.ok(jni.includes('KvType::parse'));
    assert.ok(jni.includes('CpuTopology::detect().tune'));
    assert.ok(jni.includes('cfg.grammar = Some(v)'));
});

test('CSS panel baru tersedia', () => {
    const css = read('app/src/main/assets/css/style.css');
    ['vtf-switch', 'vtf-seg', 'vtf-readout', 'vtf-health', 'vtf-probe', 'vtf-think'].forEach((c) => {
        assert.ok(css.indexOf('.' + c) >= 0, c + ' belum ada di CSS');
    });
});

test('tidak ada alert() liar di modul baru', () => {
    [ui, localAi].forEach((src) => {
        assert.ok(!/(^|[^.\w])alert\(/.test(src), 'WebView tidak menampilkan alert');
    });
});

console.log('');
if (failures.length) { console.error('GAGAL: ' + failures.length + ' uji'); process.exit(1); }
else console.log(pass + ' uji lulus');
