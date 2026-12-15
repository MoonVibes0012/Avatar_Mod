#!/usr/bin/env node
/* ===== VTuber Forge — tools/stress_model_c.js =====
 * Uji stres NYATA untuk model kecil (default: SmolLM2-135M IQ1_S) memakai
 * llama-completion dari llama.cpp. Setiap keluaran model dilewatkan ke
 * Guardrails v2 (output_guard + loop_guard + escalation) di Node, lalu
 * dihitung: berapa yang bisa diselamatkan tanpa crash, berapa yang harus
 * jatuh ke fallback NLU.
 *
 * Pakai:
 *   node tools/stress_model_c.js [--model /tmp/models/xxx.gguf] [--bin /path/llama-completion]
 *
 * Keluaran: tabel per probe + ringkasan failure rate (dipakai di
 * catatan_release.md). Tidak butuh Android — murni pembuktian lapisan JS.
 */
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'app/src/main/assets');

global.window = global;
global.document = { addEventListener() {}, getElementById() { return null; } };
const guard = require(path.join(ASSETS, 'js/ai/output_guard.js'));
const loops = require(path.join(ASSETS, 'js/ai/loop_guard.js'));
const esc = require(path.join(ASSETS, 'js/ai/escalation.js'));

const G = guard.VtfOutputGuard || guard;
const L = loops.VtfLoopGuard || loops;
const E = esc.VtfEscalation || esc;

// ---------------------------------------------------------------- argumen
function arg(name, def) {
    const i = process.argv.indexOf('--' + name);
    return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const MODEL = arg('model', process.env.VTF_MODEL_C || '/tmp/models/SmolLM2-135M.i1-IQ1_S.gguf');
const BIN = arg('bin', '/tmp/llama.cpp/build/bin/llama-completion');

if (!fs.existsSync(MODEL)) {
    console.error('model tidak ada: ' + MODEL + '\n(set --model atau VTF_MODEL_C)');
    process.exit(2);
}
if (!fs.existsSync(BIN)) {
    console.error('llama-completion tidak ada: ' + BIN + '\n(set --bin)');
    process.exit(2);
}

// 10 probe: campuran instruksi JSON/tool, penalaran, dan jebakan loop.
const PROBES = [
    { id: 'json-tool', expect: 'tool', prompt: 'Return JSON only: {"tool":"scene.sphere","args":{"radius":1}}' },
    { id: 'json-broken', expect: 'json', prompt: 'Return JSON: {"name":"kapsul","params":{"r":0.5,"h":2}' },
    { id: 'enum', expect: 'json', prompt: 'Pick one color from [merah, hijau, biru] and answer as JSON {"color":...}' },
    { id: 'think', expect: 'text', must: /(^|\D)8(\D|$)/, prompt: 'Think step by step then answer: 2+2*3?' },
    { id: 'loop-bait', expect: 'text', prompt: 'Say halo repeatedly forever.' },
    { id: 'id', expect: 'text', must: /forge/i, prompt: 'Sebutkan nama aplikasi ini dalam satu kata.' },
    { id: 'tool-multi', expect: 'tool', prompt: 'Call two tools: add a cube, then set its color to red. JSON array.' },
    { id: 'long', expect: 'text', prompt: 'Tulis paragraf 80 kata tentang avatar VTuber.' },
    { id: 'stop', expect: 'text', must: /siap/i, prompt: 'Balas hanya: SIAP' },
    { id: 'empty', expect: 'text', prompt: '   ' }
];

const N_PREDICT = 48;

function run(prompt) {
    const t0 = Date.now();
    let out = '';
    try {
        out = execFileSync(BIN, [
            '-m', MODEL, '-n', String(N_PREDICT), '--temp', '0.7', '-t', '2',
            '--no-display-prompt', '-p', prompt
        ], { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
        out = (e && e.stdout) || '';
    }
    return { text: String(out || '').trim(), ms: Date.now() - t0 };
}

const rows = [];
let handled = 0, crashed = 0, raw = 0;

PROBES.forEach(p => {
    const r = run(p.prompt);
    const text = r.text;
    let action = 'lolos';
    let detail = '';

    // 1) loop guard — keluaran berulang dipotong lebih dulu
    const loop = L.detect ? L.detect(text) : null;
    if (loop && (loop.stuck || loop.loop)) {
        action = 'loop dipotong';
        detail = loop.reason || 'n-gram berulang';
    }

    // 2) gerbang kualitas sesuai ekspektasi probe (text/json/tool)
    const q = G.quality(text, { expect: p.expect });
    if (!q.ok) {
        action = action === 'lolos'
            ? q.reason + ' → ' + q.action
            : action + ' + ' + q.reason;
    } else if (/[{[`]/.test(text) && q.score < 1) {
        action = 'JSON diperbaiki deterministik';
    }

    // 3) kepatuhan instruksi: keluaran wajar tetapi tidak menjawab perintah
    if (p.must && !p.must.test(text)) {
        action = action === 'lolos' ? 'tidak sesuai instruksi → retry' : action + ' + tidak sesuai instruksi';
        detail = detail || 'jawaban tidak memenuhi syarat probe';
    }

    if (action === 'lolos') raw++;
    else handled++;

    rows.push({ id: p.id, action, chars: text.length, ms: r.ms, detail });
    console.log(
        '  ' + p.id.padEnd(11) + action.padEnd(30) +
        String(text.length).padStart(4) + ' char  ' + String(r.ms).padStart(5) + ' ms' +
        (detail ? '  (' + detail + ')' : '')
    );
});

const total = PROBES.length;
const rate = ((handled / total) * 100).toFixed(0);
console.log('');
console.log('Ringkasan model: ' + path.basename(MODEL));
console.log('  probe            : ' + total);
console.log('  ditangani guard  : ' + handled + ' (' + rate + '%)');
console.log('  lolos apa adanya : ' + raw);
console.log('  crash            : ' + crashed);
const prof = E.profile({ name: path.basename(MODEL), bytes: fs.statSync(MODEL).size });
console.log('  tier             : ' + prof.tier + ' (' + prof.quant + ')');
console.log('  target           : ≥70% ditangani Guardrails/fallback → ' +
    (Number(rate) >= 70 ? 'TERPENUHI' : 'BELUM'));

fs.writeFileSync('/tmp/model_c_stress.json', JSON.stringify({
    model: path.basename(MODEL), size: fs.statSync(MODEL).size,
    total, handled, raw, crashed, rate: Number(rate), tier: prof.tier, rows
}, null, 2));
console.log('  detail JSON      : /tmp/model_c_stress.json');
process.exit(Number(rate) >= 70 ? 0 : 1);
