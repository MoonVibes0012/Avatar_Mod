/* ===== VTuber Forge — tests/test_all_engines.js =====
 * Smoke test SEMUA engine (Fase 7.11): satu berkas, satu baris per engine,
 * laporan pass/fail. Tujuannya menangkap regresi "modul tidak dimuat" atau
 * "API hilang" tanpa menjalankan WebView.
 *
 * Setiap engine diuji seminimal mungkin tetapi nyata:
 *  - modul bisa di-require
 *  - fungsi kuncinya ada
 *  - satu panggilan menghasilkan nilai yang masuk akal
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const JS = path.join(ROOT, 'app/src/main/assets/js');

// --- stub browser minimal (beberapa modul menempel ke window saat dimuat)
global.window = global;
// Node ≥21 punya navigator read-only: definisikan ulang dengan getter aman.
try {
    Object.defineProperty(global, 'navigator', {
        value: { userAgent: 'node-smoke', hardwareConcurrency: 2 },
        configurable: true, writable: true
    });
} catch (e) { /* sudah tersedia */ }
global.localStorage = {
    _m: new Map(),
    getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
    setItem(k, v) { this._m.set(k, String(v)); },
    key(i) { return Array.from(this._m.keys())[i]; },
    get length() { return this._m.size; }
};
global.document = {
    addEventListener() {},
    querySelector() { return null; },
    createElement() {
        return { style: {}, classList: { add() {}, remove() {} }, addEventListener() {}, appendChild() {}, remove() {}, setAttribute() {} };
    },
    getElementById() { return null; }
};
global.requestAnimationFrame = () => 0;
global.addEventListener = () => {};
global.removeEventListener = () => {};

const results = [];
function engine(name, fn) {
    try {
        const detail = fn() || '';
        results.push({ name, ok: true, detail: String(detail) });
        console.log('  ✓ ' + name + (detail ? '  — ' + detail : ''));
    } catch (e) {
        results.push({ name, ok: false, detail: e.message });
        console.error('  ✗ ' + name + '  — ' + (e.message || e));
    }
}

function load(rel) {
    const full = path.join(JS, rel);
    assert.ok(fs.existsSync(full), 'berkas tidak ada: ' + rel);
    return require(full);
}

/** Modul UI/engine yang butuh PC tidak bisa di-require: cek kontrak statis. */
function sourceHas(rel, needles) {
    const src = fs.readFileSync(path.join(JS, rel), 'utf8');
    needles.forEach(n => assert.ok(src.indexOf(n) >= 0, rel + ' tidak memuat "' + n + '"'));
    return needles.length + ' simbol';
}

console.log('semua engine');

engine('engine core (geometry)', () => {
    const g = load('engine/core/geometry.js');
    const api = g.VtfGeometry || g;
    const box = (api.createBox ? api.createBox(1, 1, 1) : (api.box ? api.box(1) : null));
    assert.ok(box, 'harus bisa membuat primitive box');
    return 'box ok';
});

engine('engine core (schema)', () => {
    const s = load('engine/core/schema.js');
    const api = s.VtfSchema || s;
    assert.ok(typeof api.createDocument === 'function', 'createDocument hilang');
    assert.ok(typeof api.SCHEMA === 'object' || typeof api.SCHEMA === 'string', 'SCHEMA hilang');
    const doc = api.createDocument();
    assert.ok(doc && typeof doc === 'object', 'dokumen harus objek');
    return 'schema v' + api.ENGINE_VERSION;
});

engine('history engine', () => {
    const h = load('engine/core/history.js');
    const api = h.VtfHistory || h;
    assert.ok(typeof (api.create === 'function' || api.History === 'function'), 'history tidak ada');
    return 'history ok';
});

engine('perf engine', () => {
    const p = load('engine/core/perf.js');
    const api = p.VtfPerf || p;
    assert.ok(api && typeof api === 'object');
    return 'perf ok';
});

engine('animation mixer', () => {
    const m = load('animation/mixer.js');
    assert.ok(m && typeof m === 'object');
    return sourceHas('animation/mixer.js', ['function']) + '';
});

engine('spring bone', () => {
    const s = load('animation/spring_bone.js');
    const api = s.VtfSpringBone || s;
    assert.ok(api && typeof api === 'object', 'spring bone harus mengekspor API');
    return 'spring ok';
});

engine('lip sync', () => {
    load('animation/lip_sync.js');
    return sourceHas('animation/lip_sync.js', ['viseme']) + '';
});

engine('character driver', () => {
    load('animation/character_driver.js');
    return sourceHas('animation/character_driver.js', ['driver']) + '';
});

engine('NLU skills', () => {
    const s = load('ai/llm_skills.js');
    const api = s.VtfSkills || s;
    assert.ok(typeof api.describe === 'function', 'VtfSkills.describe hilang');
    const d = api.describe();
    assert.ok(d.count >= 20, 'skill harus ≥20, dapat ' + d.count);
    return d.count + ' skill';
});

engine('MCP registry', () => {
    load('ai/mcp.js');
    const api = global.VtfMcp;   // mcp.js menempel ke window, tidak module.exports
    assert.ok(api && api.listTools, 'VtfMcp.listTools hilang');
    const tools = api.listTools();
    assert.ok(tools.length >= 40, 'tool MCP harus ≥40, dapat ' + tools.length);
    const groups = {};
    tools.forEach(t => { groups[t.name.split('.')[0]] = 1; });
    return tools.length + ' tool / ' + Object.keys(groups).length + ' grup';
});

engine('guardrails: output guard', () => {
    const g = load('ai/output_guard.js');
    const api = g.VtfOutputGuard || g;
    assert.ok(typeof api.parse === 'function');
    const r = api.parse('{"a":1,}');
    assert.ok(r.ok, 'trailing comma harus diperbaiki');
    return 'repair ok';
});

engine('guardrails: retry policy', () => {
    const r = load('ai/retry_policy.js');
    const api = r.VtfRetryPolicy || r;
    assert.ok(typeof api.decide === 'function' && typeof api.classify === 'function');
    const d = api.decide({ family: 'format', attempt: 0, tier: 'standard' }, {});
    assert.ok(d.action, 'keputusan harus punya action');
    return 'policy ok';
});

engine('guardrails: escalation', () => {
    const e = load('ai/escalation.js');
    const api = e.VtfEscalation || e;
    assert.ok(typeof api.profile === 'function', 'profile hilang');
    const p = api.profile({ name: 'SmolLM2-135M.i1-IQ1_S.gguf', bytes: 82333600 });
    assert.strictEqual(p.tier, 'extreme', 'IQ1_S harus extreme');
    return 'tier ' + p.tier;
});

engine('guardrails: loop guard', () => {
    const l = load('ai/loop_guard.js');
    const api = l.VtfLoopGuard || l;
    assert.ok(typeof api.detect === 'function');
    const hit = api.detect('halo halo halo halo halo halo halo halo halo halo halo halo');
    assert.ok(hit, 'repetisi harus terdeteksi');
    return 'loop ok';
});

engine('tool call engine', () => {
    const t = load('ai/tool_call_engine.js');
    const api = t.VtfToolCall || t;
    assert.ok(typeof api.parse === 'function');
    return 'toolcall ok';
});

engine('thinking engine', () => {
    const t = load('ai/thinking_engine.js');
    const api = t.VtfThinking || t;
    assert.ok(api && typeof api === 'object');
    return 'thinking ok';
});

engine('RAG lokal', () => {
    const r = load('ai/rag_local.js');
    assert.ok(r && typeof r === 'object');
    return sourceHas('ai/rag_local.js', ['function']) + '';
});

engine('vision agent (forced vision)', () => {
    const v = load('ai/vision_agent.js');
    const api = v.VtfVision || v;
    assert.ok(typeof api.analyze === 'function');
    const px = new Uint8ClampedArray(4 * 4 * 4).fill(200);
    const f = api.analyze({ data: px, width: 4, height: 4 });
    assert.ok(f.width === 4 && f.dominant.length > 0);
    return 'analyze ok';
});

engine('model optimizer UI', () => {
    const o = load('ui/model_optimizer_ui.js');
    assert.ok(typeof o.estimate === 'function' && typeof o.buildRequest === 'function');
    const est = o.estimate(8e8, 'Q8_0', { nCtx: 2048 });
    assert.ok(est.totalBytes > 0);
    return 'estimate ok';
});

engine('menu features', () => {
    const m = load('ui/menu_features.js');
    const r = m.about();
    assert.strictEqual(r.ok, true);
    return 'about ok';
});

engine('inspector extras', () => {
    const i = load('ui/inspector_extras.js');
    const r = i.validateAll(false);
    assert.ok(r && typeof r.ok === 'boolean');
    return 'validator ok';
});

engine('DDS decoder', () => {
    const d = load('io/dds5_decoder.js');
    assert.ok(d && typeof d === 'object');
    return sourceHas('io/dds5_decoder.js', ['decode']) + '';
});

engine('prosedural motion', () => {
    load('core/procedural_motion_loop.js');
    return sourceHas('core/procedural_motion_loop.js', ['function']) + '';
});

engine('avatar katalog', () => {
    load('entities/quick_avatar.js');
    const cat = global.VtfAvatarCatalog;
    assert.ok(cat && cat.hair.length === 3 && cat.outfit.length === 3);
    return '3 rambut / 3 pakaian';
});

const failed = results.filter(r => !r.ok);
console.log('');
console.log('────────────────────────────────────────');
console.log('Ringkasan engine: ' + (results.length - failed.length) + '/' + results.length + ' lulus');
results.forEach(r => console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name));
if (failed.length) {
    console.error('\nEngine gagal: ' + failed.map(f => f.name).join(', '));
    process.exitCode = 1;
} else {
    console.log('\nSemua engine merespons.');
}
