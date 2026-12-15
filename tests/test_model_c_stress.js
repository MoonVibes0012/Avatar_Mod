/* ===== VTuber Forge — tests/test_model_c_stress.js =====
 * STRESS TEST MODEL C (SmolLM2-135M IQ1_S) — 10 probe.
 *
 * Ada dua jalur:
 *
 *  A. SIMULASI (selalu jalan, tanpa model): pemodel deterministik meniru pola
 *     rusak khas model 135M 1-bit — JSON terpotong, kunci tanpa tanda kutip,
 *     literal Python, koma hilang, pengulangan n-gram, keluaran kosong, nama
 *     tool salah. Pipeline Guardrails v2 + Retry Policy harus menangani ≥70%.
 *
 *  B. NYATA (opsional): set VTF_MODEL_C=/path/model.gguf dan
 *     VTF_LLAMA_CLI=/path/llama-cli. Uji akan memanggil model sungguhan 10x,
 *     mengukur token/detik, dan melewati keluaran aslinya pada guard yang sama.
 *
 * Hasil jalur nyata dicetak sebagai JSON satu baris agar bisa ditempel ke
 * catatan_release.md.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const OG = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/output_guard.js'));
const RP = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/retry_policy.js'));
const ES = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/escalation.js'));
const LG = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/loop_guard.js'));

let pass = 0;
const failures = [];
async function test(name, fn) {
    try {
        await fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        failures.push(name);
        console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message));
    }
}

// ------------------------------------------------------- model simulasi 135M

const TOOL_SCHEMA = {
    type: 'object',
    properties: {
        tool: { type: 'string', enum: ['scene.create', 'material.set', 'avatar.expression'] },
        args: { type: 'object' }
    },
    required: ['tool']
};

/** 10 probe dengan cacat realistis + keluaran "perbaikan" bila diminta ulang. */
const PROBES = [
    {
        name: 'json terpotong',
        prompt: 'buat kubus',
        raw: '{"tool":"scene.create","args":{"type":"box","name":"Kub',
        retry: '{"tool":"scene.create","args":{"type":"box","name":"Kubus"}}'
    },
    {
        name: 'kunci tanpa kutip',
        prompt: 'buat bola',
        raw: '{tool:"scene.create",args:{type:"sphere"}}',
        retry: '{"tool":"scene.create","args":{"type":"sphere"}}'
    },
    {
        name: 'literal Python',
        prompt: 'tampilkan objek',
        raw: '{"tool":"scene.create","args":{"visible":True}}',
        retry: '{"tool":"scene.create","args":{"visible":true}}'
    },
    {
        name: 'koma hilang',
        prompt: 'warnai merah',
        raw: '{"tool":"material.set" "args":{"color":"#ff0000"}}',
        retry: '{"tool":"material.set","args":{"color":"#ff0000"}}'
    },
    {
        name: 'prosa sebelum JSON',
        prompt: 'ekspresi senang',
        raw: 'Tentu! Berikut JSON-nya: {"tool":"avatar.expression","args":{"name":"happy"}}',
        retry: '{"tool":"avatar.expression","args":{"name":"happy"}}'
    },
    {
        name: 'pengulangan n-gram',
        prompt: 'buat torus',
        raw: '{"tool":"scene.create","args":{"type":"torus","type":"torus","type":"torus","type":"torus"}}',
        retry: '{"tool":"scene.create","args":{"type":"torus"}}'
    },
    {
        name: 'keluaran kosong',
        prompt: 'hapus objek',
        raw: '   ',
        retry: '{"tool":"scene.create","args":{"type":"box"}}'
    },
    {
        name: 'tool tidak ada di enum',
        prompt: 'buat kucing',
        raw: '{"tool":"scene.makeCat","args":{}}',
        retry: '{"tool":"scene.create","args":{"type":"box"}}'
    },
    {
        name: 'code fence + koma ekor',
        prompt: 'avatar keren',
        raw: '```json\n{"tool":"avatar.expression","args":{"name":"cool",}}\n```',
        retry: '{"tool":"avatar.expression","args":{"name":"cool"}}'
    },
    {
        name: 'valid sejak awal',
        prompt: 'buat silinder',
        raw: '{"tool":"scene.create","args":{"type":"cylinder"}}',
        retry: null
    }
];

/** Model palsu: attempt 0 mengembalikan raw, attempt >0 mengembalikan retry. */
function fakeModel(probe) {
    return async (ctx) => {
        const text = ctx.attempt === 0 ? probe.raw : (probe.retry || probe.raw);
        return { ok: false, text: text };
    };
}

async function guardProbe(probe) {
    const seen = [];
    const res = await RP.run(async (ctx) => {
        const text = ctx.attempt === 0 ? probe.raw : (probe.retry || probe.raw);
        // Parse KETAT (JSON.parse) — inilah "keluaran mentah model". Perbaikan
        // toleran adalah keputusan harness (aksi `repair`), bukan bagian exec.
        // Penjaga pengulangan: keluaran berulang dianggap gagal (stop paksa)
        // walau JSON-nya masih bisa diparse (kunci duplikat).
        const lp = LG.detect(text);
        if (lp) return { ok: false, text: text, errors: [], loop: true, detail: lp.detail };
        let parsed;
        try {
            parsed = { ok: true, value: JSON.parse(text), repaired: false, steps: [], text: text };
        } catch (e) {
            parsed = { ok: false, text: text, error: e.message };
        }
        if (parsed.ok) {
            const v = OG.validate(parsed.value, TOOL_SCHEMA);
            const args = OG.coerceArgs(parsed.value && parsed.value.args, { type: 'object', properties: {} });
            if (v.ok) return { ok: true, text, value: parsed.value, repaired: parsed.repaired, steps: parsed.steps };
            return { ok: false, text, errors: v.errors, detail: v.errors.join('; ') };
        }
        return { ok: false, text, errors: [], detail: parsed.error };
    }, {
        prompt: probe.prompt,
        schema: TOOL_SCHEMA,
        tier: 'extreme',
        sleep: async () => {},
        repair: (text) => {
            const p = OG.parse(text);
            if (!p.ok) return { ok: false, errors: [p.error] };
            const v = OG.validate(p.value, TOOL_SCHEMA);
            return v.ok ? { ok: true, value: p.value, text: p.text, steps: p.steps } : { ok: false, errors: v.errors };
        },
        onAttempt: (a) => seen.push(a)
    });
    return { res, seen, probe };
}

async function main() {
    console.log('Model C simulasi: SmolLM2-135M IQ1_S (10 probe)\n');

    const results = [];
    for (const probe of PROBES) {
        results.push(await guardProbe(probe));
    }

    // ---- verifikasi agregat
    const handled = results.filter((r) => r.res.ok).length;
    const viaRepair = results.filter((r) => r.res.action === 'repaired').length;
    const viaAccept = results.filter((r) => r.res.action === 'accept' || r.res.action === 'accept').length;
    const nluFallback = results.filter((r) => !r.res.ok).length;
    const rate = 1 - handled / results.length;

    console.log('  probe                          hasil      aksi        confidence');
    results.forEach((r) => {
        const p = r.probe.name.padEnd(28);
        const st = (r.res.ok ? 'OK ' : 'GAGAL').padEnd(9);
        const act = (r.res.action || '-').padEnd(11);
        console.log('  ' + p + ' ' + st + ' ' + act + ' ' + (r.res.confidence ? r.res.confidence.score : '-'));
    });
    console.log('\n  ditangani: ' + handled + '/10 (' + Math.round((handled / 10) * 100) + '%)' +
        ' · repair deterministik: ' + viaRepair + ' · fallback NLU: ' + nluFallback +
        ' · failure rate: ' + Math.round(rate * 1000) / 1000 + '\n');

    await test('≥70% probe ditangani Guardrails v2 atau fallback NLU', () => {
        assert.ok(handled / 10 >= 0.7, 'hanya ' + handled + '/10');
    });

    await test('tidak ada probe yang membuat pipeline melempar', () => {
        assert.strictEqual(results.length, 10);
    });

    await test('semua keluaran yang diterima valid terhadap skema', () => {
        results.filter((r) => r.res.ok).forEach((r) => {
            const v = OG.validate(r.res.value, TOOL_SCHEMA);
            assert.ok(v.ok, r.probe.name + ': ' + v.errors.join('; '));
        });
    });

    await test('probe valid tidak memakai jalur repair', () => {
        const last = results[9];
        assert.strictEqual(last.res.action, 'accept');
        assert.strictEqual(last.seen.length, 1);
    });

    await test('probe rusak tidak memanggil model lebih dari 1x bila bisa direpair', () => {
        // Kunci semantik: repair deterministik = tanpa re-prompt.
        const repaired = results.filter((r) => r.res.action === 'repaired');
        repaired.forEach((r) => {
            assert.strictEqual(r.seen.length, 1, r.probe.name + ' memanggil model ' + r.seen.length + 'x');
        });
    });

    await test('loop guard mendeteksi pengulangan kata (n-gram)', () => {
        const lg = LG.detect('kata '.repeat(40));
        assert.ok(lg && lg.kind === 'ngram', 'loop kata tidak terdeteksi');
    });

    await test('loop guard mendeteksi pengulangan JSON pendek (char n-gram)', () => {
        const lg = LG.detect('{"type":"torus","type":"torus","type":"torus","type":"torus"}');
        assert.ok(lg && ['char-ngram','ngram','repeat-field'].indexOf(lg.kind) >= 0, 'loop JSON tidak terdeteksi: ' + JSON.stringify(lg));
    });

    await test('circuit breaker mencatat tingkat kegagalan per model', () => {
        const cb = new ES.CircuitBreaker({ threshold: 3, cooldownMs: 1000 });
        cb.recordFailure('a', 'smol-135m');
        cb.recordSuccess('smol-135m');
        cb.recordFailure('b', 'smol-135m');
        const st = cb.stats('smol-135m', Date.now());
        assert.ok(Math.abs(st.failureRate - 2 / 3) < 0.001, 'rate ' + st.failureRate);
        assert.strictEqual(st.calls, 3);
        assert.ok(['green', 'yellow', 'red'].indexOf(st.health) >= 0);
    });

    // ------------------------------------------------------------ jalur nyata
    const modelPath = process.env.VTF_MODEL_C;
    const cli = process.env.VTF_LLAMA_CLI;
    if (modelPath && cli && fs.existsSync(modelPath) && fs.existsSync(cli)) {
        await runReal(modelPath, cli);
    } else {
        console.log('  (jalur model nyata dilewati: set VTF_MODEL_C + VTF_LLAMA_CLI untuk mengaktifkan)');
    }

    console.log('');
    if (failures.length) console.error('GAGAL: ' + failures.length + ' uji');
    else console.log(pass + ' assertion lulus');
    process.exitCode = failures.length ? 1 : 0;
}

async function runReal(modelPath, cli) {
    console.log('\n  === jalur NYATA: ' + path.basename(modelPath) + ' ===');
    const prompts = [
        'Balas HANYA JSON: {"tool":"scene.create","args":{"type":"box"}} untuk perintah: buat kubus',
        'Balas HANYA JSON: {"tool":"material.set","args":{"color":"#ff0000"}} untuk perintah: warnai merah',
        'Balas HANYA JSON: {"tool":"avatar.expression","args":{"name":"happy"}} untuk perintah: ekspresi senang',
        'Balas HANYA JSON: {"tool":"scene.create","args":{"type":"torus"}} untuk perintah: buat torus',
        'Balas HANYA JSON: {"tool":"scene.create","args":{"type":"sphere"}} untuk perintah: buat bola',
        'Balas HANYA JSON: {"tool":"scene.create","args":{"type":"cylinder"}} untuk perintah: buat silinder',
        'Balas HANYA JSON: {"tool":"scene.create","args":{"type":"cone"}} untuk perintah: buat kerucut',
        'Balas HANYA JSON: {"tool":"scene.create","args":{"type":"plane"}} untuk perintah: buat bidang',
        'Balas HANYA JSON: {"tool":"scene.create","args":{"type":"capsule"}} untuk perintah: buat kapsul',
        'Balas HANYA JSON: {"tool":"avatar.expression","args":{"name":"cool"}} untuk perintah: avatar keren'
    ];
    let ok = 0, totalMs = 0, tokens = 0;
    for (let i = 0; i < prompts.length; i++) {
        const t0 = Date.now();
        const r = spawnSync(cli, ['-m', modelPath, '-p', prompts[i], '-n', '64', '--temp', '0.1',
            '--no-warmup', '-no-cnv', '--simple-io'], { encoding: 'utf8', timeout: 180000 });
        const ms = Date.now() - t0;
        totalMs += ms;
        const out = String(r.stdout || '');
        const parsed = OG.parse(out);
        const validated = parsed.ok ? OG.validate(parsed.value, TOOL_SCHEMA).ok : false;
        if (validated) ok++;
        const m = /([\d.]+) tokens per second/.exec(out);
        if (m) tokens += parseFloat(m[1]);
        console.log('  probe ' + (i + 1) + ': ' + (validated ? 'valid' : 'invalid') +
            ' · ' + ms + ' ms · ' + (m ? m[1] + ' tok/s' : 'n/a'));
    }
    const tps = tokens / prompts.length;
    console.log('  HASIL NYATA: ' + ok + '/10 valid · rata-rata ' + Math.round(totalMs / prompts.length) +
        ' ms/probe · ' + Math.round(tps * 10) / 10 + ' tok/s · failure rate ' + Math.round((1 - ok / 10) * 1000) / 1000);
    console.log('  REAL_JSON ' + JSON.stringify({ model: path.basename(modelPath), valid: ok, rate: 1 - ok / 10, ms: Math.round(totalMs / prompts.length), tps: Math.round(tps * 10) / 10 }));
}

main();
