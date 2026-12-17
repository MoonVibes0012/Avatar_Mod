/* ===== tests/test_distill_quality.js =====
 * FASE 6D — apakah Force Distill benar-benar membantu?
 *
 * Menjalankan 10 prompt standar dalam 3 mode (off / light / full) dan mengukur:
 *   - pass rate tool calling (JSON tool call valid & nama tool dikenal)
 *   - validitas JSON
 *   - panjang blok <think> (token ≈ char/4)
 * Hasil ditulis ke docs/distill_bench.json.
 *
 * DUA SUMBER, dan hasilnya tidak pernah dicampur:
 *   1. MODEL NYATA — set VTF_LLAMA_CLI + VTF_MODEL_PATH (mis. llama-cli hasil
 *      build host). Ini satu-satunya angka yang boleh dikutip sebagai kualitas.
 *   2. HARNESS — tanpa model, dipakai "model tiruan" deterministik yang hanya
 *      menguji bahwa template masuk ke prompt dan metrik dihitung benar.
 *      Ditandai "source": "harness-simulated" di JSON dan di konsol.
 *
 * Harness bukan bukti kualitas model. Ia menjaga pipa pengukuran tetap hidup
 * di CI tanpa 2,8 GB bobot.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

// ------------------------------------------------------------ lingkungan

const MEM = new Map();
global.localStorage = {
    getItem: (k) => (MEM.has(k) ? MEM.get(k) : null),
    setItem: (k, v) => MEM.set(k, String(v)),
    removeItem: (k) => MEM.delete(k)
};

const D = require(path.join(ROOT, 'app/src/main/assets/js/ai/distill_engine.js'));
D.readPrefs();

const TOOLS = [
    { name: 'scene.create', description: 'buat primitif', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['box', 'sphere', 'cylinder', 'capsule', 'plane'] } }, required: ['type'] } },
    { name: 'material.set', description: 'atur warna/gloss', parameters: { type: 'object', properties: { color: { type: 'string' }, gloss: { type: 'number' } } } },
    { name: 'transform.set', description: 'skala/rotasi', parameters: { type: 'object', properties: { scale: { type: 'number' }, ry: { type: 'number' } } } },
    { name: 'avatar.expression', description: 'ekspresi wajah', parameters: { type: 'object', properties: { preset: { type: 'string', enum: ['happy', 'angry', 'sad', 'surprised', 'neutral'] } }, required: ['preset'] } },
    { name: 'avatar.pose', description: 'pose tulang', parameters: { type: 'object', properties: { side: { type: 'string', enum: ['left', 'right'] }, angle: { type: 'number' } } } },
    { name: 'anim.procedural', description: 'animasi prosedural', parameters: { type: 'object', properties: { kind: { type: 'string' }, on: { type: 'boolean' } } } },
    { name: 'scene.list', description: 'daftar objek', parameters: { type: 'object', properties: {} } }
];

const PROMPTS = [
    { id: 'p1', text: 'buat 3 box biru', expect: ['scene.create', 'material.set'] },
    { id: 'p2', text: 'gerakkan lengan kanan ke atas', expect: ['avatar.pose'] },
    { id: 'p3', text: 'atur pose idle untuk avatar', expect: ['avatar.pose'] },
    { id: 'p4', text: 'buat animasi jalan di tempat', expect: ['anim.procedural'] },
    { id: 'p5', text: 'warnai bola jadi merah lalu perbesar 1.5', expect: ['material.set', 'transform.set'] },
    { id: 'p6', text: 'ekspresi senang lalu kedip', expect: ['avatar.expression'] },
    { id: 'p7', text: 'add three blue boxes', expect: ['scene.create'] },
    { id: 'p8', text: 'raise the right arm', expect: ['avatar.pose'] },
    { id: 'p9', text: 'berapa jumlah objek di scene?', expect: ['scene.list'] },
    { id: 'p10', text: 'make a walking animation in place', expect: ['anim.procedural'] }
];

// --------------------------------------------------------- model tiruan

/**
 * Model tiruan: meniru pola kegagalan model kecil tanpa model sungguhan.
 * Semakin sedikit petunjuk struktur di prompt, semakin besar peluang keluaran
 * rusak. Tujuannya menyalakan seluruh jalur ukur (parse, hitung, tulis JSON),
 * bukan mengklaim kualitas.
 */
function harnessModel(system, prompt, seed) {
    const hasTemplate = /\[DISTILL /.test(system || '');
    const stepful = /Langkah 1|Step 1/.test(system || '');
    // pseudo-acak deterministik dari panjang sistem+prompt+seed
    const h = (system.length * 31 + prompt.length * 17 + seed * 7) % 100;
    const failChance = stepful ? 6 : hasTemplate ? 14 : 34;
    const bad = h < failChance;

    const thinkMatch = /minimal (\d+) token|at least (\d+) tokens/.exec(system || '');
    const minTok = thinkMatch ? Number(thinkMatch[1] || thinkMatch[2]) : 0;
    const thinkLen = hasTemplate ? Math.max(minTok, 40 + (h % 40)) : 8 + (h % 12);

    const hit = PROMPTS.find((p) => p.text === prompt);
    const tool = hit ? hit.expect[0] : 'scene.list';
    const args = tool === 'scene.create' ? { type: /box|kubus/i.test(prompt) ? 'box' : /bola|sphere/i.test(prompt) ? 'sphere' : 'box' }
        : tool === 'material.set' ? { color: /biru|blue/i.test(prompt) ? '#4b7be0' : '#e04b5a' }
            : tool === 'avatar.pose' ? { side: /kiri|left/i.test(prompt) ? 'left' : 'right', angle: 75 }
                : tool === 'avatar.expression' ? { preset: /senang|smile|happy/i.test(prompt) ? 'happy' : 'neutral' }
                    : tool === 'anim.procedural' ? { kind: 'walk', on: true }
                        : tool === 'scene.list' ? {}
                            : { scale: 1.5 };

    const body = bad
        ? '{"calls":[{"name":"' + tool + '","args":' + (h % 2 ? '{' : '["') + '}]}' // JSON rusak
        : '{"calls":[{"name":"' + tool + '","args":' + JSON.stringify(args) + '}]}';

    return '<think>' + 'rencana langkah '.repeat(Math.max(1, Math.round(thinkLen / 3))).trim() + '</think>\n' + body;
}

// ------------------------------------------------------------- model nyata

function llamaGenerate(cli, modelPath, system, prompt) {
    // llama-cli: system prompt lewat -sys, prompt lewat -p.
    const args = ['-m', modelPath, '-p', prompt, '-sys', system, '-n', '192', '--temp', '0.3',
        '-no-cnv', '--no-warmup', '-t', '2'];
    const res = spawnSync(cli, args, { encoding: 'utf8', timeout: 240000, maxBuffer: 8 * 1024 * 1024 });
    if (res.status !== 0) return { ok: false, text: '', error: (res.stderr || '').slice(-300) };
    return { ok: true, text: (res.stdout || '') };
}

// ------------------------------------------------------------------ ukur

function analyzeOutput(text, tools) {
    const TH = require(path.join(ROOT, 'app/src/main/assets/js/ai/thinking_engine.js'));
    const p = TH.parse(text);
    const thinkTokens = Math.round((p.think || '').length / 4);
    let jsonOk = false;
    let calls = [];
    try {
        const obj = JSON.parse(p.json || 'null');
        if (obj && Array.isArray(obj.calls)) {
            jsonOk = true;
            calls = obj.calls.filter((c) => c && tools.some((t) => t.name === c.name));
        }
    } catch (e) { jsonOk = false; }
    return { thinkTokens, jsonOk, calls, think: p.think || '' };
}

async function runMode(mode, lang, gen) {
    D.setMode(mode);
    const out = { mode, lang, prompts: [], pass: 0, jsonOk: 0, avgThink: 0 };
    for (const p of PROMPTS) {
        const system = D.applySystem('Kamu asisten VTuber Forge. Balas hanya JSON tool call. ' +
            'Tool: ' + TOOLS.map((t) => t.name).join(', ') + '.', { mode, lang, withSeeds: mode === 'full' });
        const res = await gen(system, p.text, p.id);
        const raw = typeof res === 'string' ? res : String((res && res.text) || '');
        const m = analyzeOutput(raw, TOOLS);
        const hit = m.calls.length > 0 && m.calls.some((c) => p.expect.indexOf(c.name) >= 0);
        if (hit) out.pass++;
        if (m.jsonOk) out.jsonOk++;
        out.avgThink += m.thinkTokens;
        out.prompts.push({ id: p.id, hit, jsonOk: m.jsonOk, thinkTokens: m.thinkTokens, sample: raw.slice(0, 160) });
    }
    out.avgThink = Math.round(out.avgThink / PROMPTS.length);
    out.passRate = Math.round((out.pass / PROMPTS.length) * 100) / 100;
    out.jsonRate = Math.round((out.jsonOk / PROMPTS.length) * 100) / 100;
    return out;
}

(async () => {
    const cli = process.env.VTF_LLAMA_CLI || '';
    const model = process.env.VTF_MODEL_PATH || '';
    const real = !!(cli && model && fs.existsSync(cli) && fs.existsSync(model));
    const lang = process.env.VTF_DISTILL_LANG === 'en' ? 'en' : 'id';

    console.log('sumber: ' + (real ? 'MODEL NYATA (' + path.basename(model) + ')' : 'harness-simulated (model tiruan)'));

    const gen = real
        ? (system, prompt) => Promise.resolve(llamaGenerate(cli, model, system, prompt))
        : (system, prompt, seed) => Promise.resolve({ ok: true, text: harnessModel(system, prompt, seed.length) });

    const rows = [];
    for (const mode of ['off', 'light', 'full']) {
        const r = await runMode(mode, lang, gen);
        rows.push(r);
        console.log(mode.padEnd(6) + ' pass=' + r.passRate + ' json=' + r.jsonRate + ' think≈' + r.avgThink + ' tok');
    }

    const off = rows[0], light = rows[1], full = rows[2];
    const ok = full.passRate >= off.passRate && full.jsonRate >= off.jsonRate;
    const better = full.passRate > off.passRate || light.passRate > off.passRate;

    const report = {
        generatedAt: new Date().toISOString(),
        source: real ? 'llama-cli' : 'harness-simulated',
        model: real ? path.basename(model) : 'none',
        lang,
        prompts: PROMPTS.length,
        modes: rows,
        verdict: {
            fullNotWorseThanOff: ok,
            lightOrFullImproved: better
        },
        note: real
            ? 'Angka dari model nyata via llama-cli.'
            : 'HARNESS: menguji pipa ukur & pengaruh template, BUKAN kualitas model. Jalankan dengan VTF_MODEL_PATH untuk angka nyata.'
    };

    const out = path.join(ROOT, 'docs', 'distill_bench.json');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(report, null, 2));
    console.log('ditulis: docs/distill_bench.json');

    if (!ok) {
        console.error('✗ mode Full MENURUNKAN pass rate / validitas JSON dibanding Off');
        process.exit(1);
    }
    console.log('✓ Full tidak menurunkan pass rate (' + off.passRate + ' → ' + full.passRate + ') & JSON (' + off.jsonRate + ' → ' + full.jsonRate + ')');
    console.log('test_distill_quality: OK');
})().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
});
