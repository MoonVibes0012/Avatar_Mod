#!/usr/bin/env node
/* ===== tools/distill_bench.js =====
 * Benchmark Force Distill (Off / Light / Full) terhadap model GGUF nyata.
 *
 * Yang diuji adalah kode yang benar-benar dikirim ke APK:
 *   - js/ai/tool_call_engine.js   (skema + GBNF + retry + parser)
 *   - js/ai/thinking_engine.js    (blok <think> + grammar)
 *   - js/ai/distill_engine.js     (template DeepSeek Off/Light/Full)
 *   - js/ai/output_guard.js       (repair JSON, koersi argumen)
 * Bedanya hanya lapisan inferensi: di sini llama.cpp host (llama-server),
 * bukan .so Android. Angka tok/s karena itu CPU x86_64 2 core, bukan Mali.
 *
 *   node tools/distill_bench.js --server http://127.0.0.1:8199 \
 *        --out docs/distill_bench_4b.json --jsonl docs/distill_progress_4b.jsonl \
 *        --model qwen35-4b-deepseek-distill-uncensored-Q4_K_M.gguf
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const AI = path.join(ROOT, 'app/src/main/assets/js/ai');

const arg = (name, dflt) => {
    const i = process.argv.indexOf('--' + name);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};

const SERVER = arg('server', 'http://127.0.0.1:8199');
const OUT = path.resolve(ROOT, arg('out', 'docs/distill_bench_4b.json'));
const JSONL = path.resolve(ROOT, arg('jsonl', 'docs/distill_progress_4b.jsonl'));
const MODEL = arg('model', 'unknown.gguf');
const MAX_TOKENS = Number(arg('max-tokens', '128'));
const ONLY = arg('mode', '');            // off | light | full
const ONLY_IDS = (arg('only', '') || '').split(',').filter(Boolean); // p06,p07

const Distill = require(path.join(AI, 'distill_engine.js'));
const ToolCall = require(path.join(AI, 'tool_call_engine.js'));
const Thinking = require(path.join(AI, 'thinking_engine.js'));

/* Subset tool nyata (skema diambil dari MCP lewat docs/tools_schema.json).
 * 91 tool tidak muat di konteks 4B — prompt evaluation di 2 core saja ~4 menit.
 * Tool di bawah adalah yang benar-benar dipakai prompt uji. */
const TOOL_NAMES = [
    'scene.create', 'scene.list', 'scene.select', 'scene.delete', 'scene.clear',
    'transform.set', 'transform.nudge', 'material.set',
    'avatar.create', 'avatar.expression', 'anim.procedural', 'stage.build',
    'export.glb', 'export.obj', 'project.health'
];

const allTools = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/tools_schema.json'), 'utf8'));
const picked = allTools.filter((t) => TOOL_NAMES.indexOf(t.name) >= 0);
const TOOLS = ToolCall.fromMcp(picked);

const PROMPTS = [
    { id: 'p01', cat: 'objek', text: 'buat kotak merah berukuran 1 meter', expect: ['scene.create'] },
    { id: 'p02', cat: 'objek-en', text: 'add a blue sphere named Ball1', expect: ['scene.create'] },
    { id: 'p03', cat: 'transform', text: 'geser objek yang dipilih ke atas setengah meter', expect: ['transform.nudge', 'transform.set'] },
    { id: 'p04', cat: 'material', text: 'ubah warna objek terpilih jadi hijau dengan gloss 0,6', expect: ['material.set'] },
    { id: 'p05', cat: 'multilangkah', text: 'buat avatar dasar, lalu ganti ekspresinya jadi senang', expect: ['avatar.create', 'avatar.expression'] },
    { id: 'p06', cat: 'animasi', text: 'nyalakan animasi prosedural wobble pada objek terpilih', expect: ['anim.procedural'] },
    { id: 'p07', cat: 'ekspor', text: 'ekspor scene ini ke glb', expect: ['export.glb', 'export.obj'] },
    { id: 'p08', cat: 'english-bertahap', text: 'clear the scene and build a studio stage', expect: ['scene.clear', 'stage.build'] }
];

function thinkModeFor(mode) {
    // Force Distill butuh thinking minimal Light/Ful: template merit meminta
    // blok pikir. Off memakai mode "off" (tanpa <think>).
    return mode === 'off' ? 'off' : 'always';
}

async function generate(req) {
    const body = {
        messages: [
            { role: 'system', content: req.system || '' },
            { role: 'user', content: req.prompt }
        ],
        max_tokens: req.max_tokens || MAX_TOKENS,
        temperature: req.temperature == null ? 0.3 : req.temperature,
        cache_prompt: true,
        chat_template_kwargs: { enable_thinking: false }
    };
    if (req.grammar) body.grammar = req.grammar;
    if (req.stop && req.stop.length) body.stop = req.stop;
    const started = Date.now();
    let json;
    try {
        const r = await fetch(SERVER + '/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        json = await r.json();
    } catch (e) {
        return { ok: false, error: String(e && e.message || e), ms: Date.now() - started };
    }
    if (!json || !json.choices || !json.choices[0]) {
        return { ok: false, error: JSON.stringify(json).slice(0, 300), ms: Date.now() - started };
    }
    const msg = json.choices[0].message || {};
    const timings = json.timings || {};
    return {
        ok: true,
        text: String(msg.content || ''),
        reasoning: String(msg.reasoning_content || ''),
        ms: Date.now() - started,
        prompt_n: timings.prompt_n || 0,
        gen_n: timings.predicted_n || 0,
        pp_tps: timings.prompt_per_second || 0,
        tg_tps: timings.predicted_per_second || 0
    };
}

async function runOne(mode, prompt) {
    let distillUsed = false;
    let distillFallback = false;
    Distill.setMode(mode);
    const res = await ToolCall.execute({
        prompt: prompt.text,
        tools: TOOLS,
        mode: 'forced',
        thinking: thinkModeFor(mode),
        thinkBudget: 192,
        maxTokens: MAX_TOKENS,
        maxRetry: 1,
        model: { name: MODEL, template: 'qwen', tools: 'none' },
        generate: generate,
        systemHook: function (system, info) {
            if (mode === 'off') {
                if (info.attempt > 0 && Distill.shouldUse(prompt.text, { failed: true })) {
                    distillFallback = true;
                    return Distill.applySystem(system, { mode: 'light', lang: 'id' });
                }
                return system;
            }
            distillUsed = true;
            return Distill.applySystem(system, {
                mode: mode,
                lang: 'id',
                withSeeds: Distill.withSeeds({ mode: mode })
            });
        }
    });

    const hit = (res.calls || []).some((c) => (prompt.expect || []).indexOf(c.name) >= 0);
    return {
        id: prompt.id,
        cat: prompt.cat,
        mode,
        prompt: prompt.text,
        expect: prompt.expect,
        ok: !!res.ok,
        level: res.mode,
        calls: (res.calls || []).map((c) => ({ name: c.name, args: c.args })),
        hit,
        think_chars: (res.think || '').length,
        options_count: (res.calls || []).length,
        attempts: (res.attempts || []).length,
        repaired: !!res.repaired,
        last_text: String(res.lastText || '').slice(0, 600),
        distill_used: distillUsed,
        distill_fallback: distillFallback,
        error: res.error || ''
    };
}

(async () => {
    const modes = ONLY ? [ONLY] : ['off', 'light', 'full'];
    const rows = [];
    const startedAll = Date.now();
    for (const mode of modes) {
        for (const p of PROMPTS) {
            if (ONLY_IDS.length && ONLY_IDS.indexOf(p.id) < 0) continue;
            const r = await runOne(mode, p);
            rows.push(r);
            fs.appendFileSync(JSONL, JSON.stringify(Object.assign({
                ts: new Date().toISOString(), model: MODEL
            }, r)) + '\n');
            console.log(
                (r.hit ? 'HIT ' : 'miss') + ' ' +
                mode.padEnd(5) + ' ' + r.id + ' ' + r.cat.padEnd(17) +
                ' calls=' + r.calls.map((c) => c.name).join(',') +
                ' think=' + r.think_chars + 'ch att=' + r.attempts
            );
        }
    }

    const summary = {};
    for (const mode of modes) {
        const own = rows.filter((r) => r.mode === mode);
        const hits = own.filter((r) => r.hit).length;
        summary[mode] = {
            runs: own.length,
            tool_hit: hits,
            tool_hit_rate: own.length ? Number((hits / own.length).toFixed(3)) : 0,
            json_ok: own.filter((r) => r.ok).length,
            repaired: own.filter((r) => r.repaired).length,
            avg_think_chars: Math.round(own.reduce((a, r) => a + r.think_chars, 0) / Math.max(1, own.length)),
            avg_attempts: Number((own.reduce((a, r) => a + r.attempts, 0) / Math.max(1, own.length)).toFixed(2))
        };
    }

    const report = {
        model: MODEL,
        server: SERVER,
        engine: 'tool_call_engine + thinking_engine + distill_engine (JS, jalur APK)',
        inference: 'llama.cpp host (CPU x86_64), bukan .so Android',
        produced_at: new Date().toISOString(),
        wall_seconds: Math.round((Date.now() - startedAll) / 1000),
        prompts: PROMPTS.length,
        tools: TOOLS.map((t) => t.name),
        summary,
        rows
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log('\n' + JSON.stringify(summary, null, 2));
    console.log('→ ' + path.relative(ROOT, OUT));
})().catch((e) => { console.error(e); process.exit(1); });
