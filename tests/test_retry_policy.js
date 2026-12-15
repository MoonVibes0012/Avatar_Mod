/* ===== VTuber Forge — tests/test_retry_policy.js =====
 * Uji harness retry: klasifikasi error, keputusan aksi, prompt regenerasi
 * yang membawa konteks, skor keyakinan, ranking tool, dan loop run().
 */
'use strict';

const assert = require('assert');
const path = require('path');
const RP = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/retry_policy.js'));
const OG = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/output_guard.js'));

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

async function main() {
    await test('klasifikasi: JSON rusak -> keluarga format', () => {
        const c = RP.classify({ ok: false, text: '{"a":1', error: "Unexpected end of JSON input" });
        assert.strictEqual(c.family, 'format');
        assert.strictEqual(c.kind, 'truncated');
    });

    await test('klasifikasi: field wajib hilang -> keluarga schema', () => {
        const c = RP.classify({ ok: false, text: '{}', errors: ['$.name: wajib ada "name"'] });
        assert.strictEqual(c.family, 'schema');
        assert.strictEqual(c.kind, 'missing_field');
    });

    await test('klasifikasi: enum salah', () => {
        const c = RP.classify({ ok: false, text: '{"t":"bulat"}', errors: ['$.t: nilai "bulat" tidak ada di enum'] });
        assert.strictEqual(c.kind, 'enum');
    });

    await test('klasifikasi: keluaran kosong', () => {
        assert.strictEqual(RP.classify({ ok: false, text: '   ' }).kind, 'empty');
    });

    await test('klasifikasi: timeout & loop', () => {
        assert.strictEqual(RP.classify({ ok: false, text: 'x', timeout: true }).kind, 'timeout');
        assert.strictEqual(RP.classify({ ok: false, text: 'x', loop: true }).kind, 'loop');
    });

    await test('keputusan: error format -> repair tanpa model', () => {
        const d = RP.decide({ kind: 'json_syntax', attempt: 0, canRepair: true });
        assert.strictEqual(d.action, 'repair');
    });

    await test('keputusan: schema -> retry dengan feedback', () => {
        const d = RP.decide({ kind: 'missing_field', attempt: 0, canRepair: true });
        assert.strictEqual(d.action, 'retry');
        assert.ok(d.delayMs >= 250);
    });

    await test('keputusan: batas retry per tier', () => {
        assert.strictEqual(RP.MAX_RETRY_BY_TIER.extreme, 3);
        const d = RP.decide({ kind: 'missing_field', attempt: 3, tier: 'extreme' });
        assert.strictEqual(d.action, 'giveup');
    });

    await test('keputusan: runtime tidak di-retry', () => {
        assert.strictEqual(RP.decide({ kind: 'runtime', attempt: 0 }).action, 'giveup');
    });

    await test('prompt regenerasi memuat keluaran lama + error + skema', () => {
        const p = RP.regenerationPrompt({
            original: 'Buat kubus biru',
            text: '{"type":"box"}',
            errors: ['$.color: wajib ada "color"'],
            schema: { type: 'object', properties: { color: { type: 'string' } } }
        });
        assert.ok(p.indexOf('Buat kubus biru') >= 0);
        assert.ok(p.indexOf('{"type":"box"}') >= 0);
        assert.ok(p.indexOf('wajib ada "color"') >= 0);
        assert.ok(p.indexOf('SKEMA') >= 0);
    });

    await test('prompt regenerasi memotong keluaran sangat panjang', () => {
        const p = RP.regenerationPrompt({ original: 'x', text: 'a'.repeat(2000), errors: [] });
        assert.ok(p.length < 1200);
        assert.ok(/dipotong/.test(p));
    });

    await test('keyakinan: keluaran bersih = tinggi', () => {
        const c = RP.confidence({ text: '{"a":1}' });
        assert.strictEqual(c.level, 'high');
        assert.strictEqual(c.score, 1);
    });

    await test('keyakinan: hasil repair menurun tapi tetap dipakai', () => {
        const c = RP.confidence({ text: '{"a":1,}', repaired: true, steps: ['a', 'b'] });
        assert.ok(c.score < 1 && c.score >= 0.6, 'score ' + c.score);
        assert.strictEqual(c.level, 'medium');
    });

    await test('keyakinan: error skema -> eskalasi cepat', () => {
        const c = RP.confidence({ text: '{}', errors: ['x'], attempt: 1 });
        assert.strictEqual(c.escalateFast, true);
    });

    await test('rankTools mengurutkan kandidat relevan lebih dulu', () => {
        const tools = [
            { name: 'scene.create', description: 'buat objek baru' },
            { name: 'material.set', description: 'ganti warna material' },
            { name: 'vmc.start', description: 'kirim OSC' }
        ];
        const r = RP.rankTools(tools, 'ganti warna material jadi biru');
        assert.strictEqual(r[0].name, 'material.set');
        assert.ok(r[0].score >= r[1].score);
    });

    await test('run: sukses pada percobaan pertama', async () => {
        let calls = 0;
        const res = await RP.run(async () => { calls++; return { ok: true, text: '{"a":1}', value: { a: 1 } }; },
            { prompt: 'p', sleep: async () => {} });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(calls, 1);
        assert.strictEqual(res.action, 'accept');
    });

    await test('run: repair deterministik tidak memanggil model lagi', async () => {
        let calls = 0;
        const res = await RP.run(async () => { calls++; return { ok: false, text: '{"a":1,}' }; }, {
            prompt: 'p',
            repair: (text) => { const p = OG.parse(text); return { ok: p.ok, value: p.value, text: p.text, steps: p.steps }; },
            sleep: async () => {}
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(calls, 1, 'model dipanggil ' + calls + 'x (harus 1)');
        assert.strictEqual(res.action, 'repaired');
        assert.deepStrictEqual(res.value, { a: 1 });
    });

    await test('run: retry membawa feedback dan menaikkan penalty', async () => {
        const seen = [];
        let n = 0;
        const res = await RP.run(async (ctx) => {
            seen.push(ctx);
            n++;
            return n === 1
                ? { ok: false, text: '{"a":1}', errors: ['$.b: wajib ada "b"'] }
                : { ok: true, text: '{"a":1,"b":2}', value: { a: 1, b: 2 } };
        }, { prompt: 'buat a dan b', tier: 'extreme', sleep: async () => {} });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(seen.length, 2);
        assert.ok(seen[1].feedback && seen[1].feedback.indexOf('wajib ada "b"') >= 0);
        assert.ok(seen[1].cfg.repeat_penalty > seen[0].cfg.repeat_penalty);
    });

    await test('run: menyerah setelah batas retry extreme (3)', async () => {
        let n = 0;
        const res = await RP.run(async () => { n++; return { ok: false, text: '{}', errors: ['$.x: wajib ada "x"'] }; },
            { prompt: 'p', tier: 'extreme', sleep: async () => {} });
        assert.strictEqual(res.ok, false);
        assert.strictEqual(n, 4, 'percobaan awal + 3 retry, dapat ' + n);
        assert.strictEqual(res.action, 'giveup');
        assert.ok(res.error);
    });

    await test('run: backoff dipanggil sesuai jadwal', async () => {
        const delays = [];
        await RP.run(async () => ({ ok: false, text: '{}', errors: ['$.x: wajib ada "x"'] }),
            { prompt: 'p', maxRetry: 2, sleep: async (ms) => { delays.push(ms); } });
        assert.deepStrictEqual(delays, [250, 500]);
    });

    await test('run: eskalasi memakai callback cfg', async () => {
        let cfgSeen = null;
        await RP.run(async (ctx) => {
            if (ctx.attempt >= 1) cfgSeen = ctx.cfg;
            return ctx.attempt >= 1
                ? { ok: true, text: '{}', value: {} }
                : { ok: false, text: '{}', errors: ['$.x: wajib ada "x"'] };
        }, {
            prompt: 'p', maxRetry: 2, sleep: async () => {},
            escalate: (cfg) => Object.assign({}, cfg, { temperature: 0.0, greedy: true })
        });
        assert.strictEqual(cfgSeen.temperature, 0);
        assert.strictEqual(cfgSeen.greedy, true);
    });

    await test('run: eksekusi yang melempar dihitung sebagai runtime', async () => {
        const res = await RP.run(async () => { throw new Error('boom'); }, { prompt: 'p', sleep: async () => {} });
        assert.strictEqual(res.ok, false);
        assert.strictEqual(res.attempts[0].kind, 'runtime');
    });

    await test('run: tidak pernah melempar walau repair juga gagal', async () => {
        const res = await RP.run(async () => ({ ok: false, text: 'zzz' }), {
            prompt: 'p', sleep: async () => {},
            repair: () => ({ ok: false, errors: ['masih rusak'] })
        });
        assert.strictEqual(res.ok, false);
        assert.ok(res.attempts.length >= 1);
    });

    console.log('');
    if (failures.length) console.error('GAGAL: ' + failures.length + ' uji');
    else console.log(pass + ' assertion lulus');
    process.exitCode = failures.length ? 1 : 0;
}

main();
