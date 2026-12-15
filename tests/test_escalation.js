/* ===== VTuber Forge — tests/test_escalation.js =====
 * Uji tangga eskalasi, circuit breaker, profiler model, kebersihan konteks,
 * dan penjaga stop sequence.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ES = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/escalation.js'));

let pass = 0;
const failures = [];

/** Semua uji dijalankan berurutan (beberapa memakai async/await). */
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

function gguf(entries) {
    const parts = [];
    const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
    const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
    const str = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u64(b.length), b]); };
    parts.push(Buffer.from('GGUF', 'ascii'), u32(3), u64(0), u64(entries.length));
    for (const [key, value] of entries) {
        parts.push(str(key));
        if (typeof value === 'string') parts.push(u32(8), str(value));
        else if (typeof value === 'number') parts.push(u32(4), u32(value));
    }
    return Buffer.concat(parts);
}

(async function main() {
    console.log('escalation');

    await test('tangga punya 4 level dengan suhu menurun', () => {
        assert.strictEqual(ES.LEVELS.length, 4);
        const temps = ES.LEVELS.map((l) => l.temperature);
        for (let i = 1; i < 3; i++) assert.ok(temps[i] <= temps[i - 1], 'suhu harus tidak naik');
        assert.strictEqual(ES.LEVELS[2].greedy, true, 'level 2 greedy');
        assert.strictEqual(ES.LEVELS[3].nlu, true, 'level 3 = NLU');
    });

    test('configFor mempertahankan konfigurasi dasar', () => {
        const c = ES.configFor(1, { repeat_penalty: 1.2, max_tokens: 128 });
        assert.strictEqual(c.max_tokens, 128);
        assert.strictEqual(c.temperature, 0.3);
        assert.strictEqual(c.level, 1);
    });

    await test('run berhenti di level pertama yang berhasil', async () => {
        const calls = [];
        const res = await ES.run(async (cfg, lv) => {
            calls.push(lv);
            return { ok: lv >= 1, text: '{"name":"scene.create"}' };
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.level, 1);
        assert.deepStrictEqual(calls, [0, 1]);
        assert.ok(res.log[0].reason, 'kegagalan level 0 dicatat');
    });

    await test('semua level gagal → fallback NLU', async () => {
        const res = await ES.run(async () => ({ ok: false, error: 'rusak' }));
        assert.strictEqual(res.ok, false);
        assert.strictEqual(res.level, 3);
        assert.strictEqual(res.log[res.log.length - 1].result, 'nlu');
        assert.strictEqual(res.log.length, 4);
    });

    await test('pengecualian di exec tidak menggagalkan tangga', async () => {
        let n = 0;
        const res = await ES.run(async () => { n++; if (n === 1) throw new Error('OOM'); return { ok: true, text: 'ok' }; });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.level, 1);
    });

    test('circuit breaker membuka setelah 3 kegagalan', () => {
        const cb = new ES.CircuitBreaker({ threshold: 3, cooldownMs: 60000 });
        assert.strictEqual(cb.isOpen(), false);
        cb.recordFailure('a'); cb.recordFailure('b');
        assert.strictEqual(cb.isOpen(), false, '2 kegagalan belum cukup');
        const opened = cb.recordFailure('c');
        assert.strictEqual(opened, true);
        assert.strictEqual(cb.isOpen(), true);
        assert.ok(cb.remainingMs() > 55000);
    });

    test('circuit breaker menutup otomatis setelah cooldown', () => {
        const cb = new ES.CircuitBreaker({ threshold: 1, cooldownMs: 1000 });
        cb.recordFailure('x');
        const t0 = Date.now();
        assert.strictEqual(cb.isOpen(t0 + 500), true);
        assert.strictEqual(cb.isOpen(t0 + 1500), false);
    });

    test('keberhasilan mereset hitungan kegagalan', () => {
        const cb = new ES.CircuitBreaker({ threshold: 3, cooldownMs: 1000 });
        cb.recordFailure('a'); cb.recordFailure('b');
        cb.recordSuccess();
        assert.strictEqual(cb.failures, 0);
        // failureRate() kini KUMULATIF (2 gagal dari 3 panggilan = 0.66).
        // Versi lama menghitung 0 karena pembilang & penyebut sama-sama direset.
        assert.ok(Math.abs(cb.failureRate() - 2 / 3) < 1e-9, 'rate ' + cb.failureRate());
    });

    test('parseGgufMeta membaca header v3', () => {
        const buf = gguf([
            ['general.architecture', 'qwen3'],
            ['qwen3.block_count', 28],
            ['qwen3.embedding_length', 1024]
        ]);
        const meta = ES.parseGgufMeta(buf);
        assert.ok(meta, 'metadata harus terbaca');
        assert.strictEqual(meta.version, 3);
        assert.strictEqual(meta.kv['general.architecture'], 'qwen3');
        assert.strictEqual(meta.kv['qwen3.block_count'], 28);
    });

    test('parseGgufMeta menolak berkas bukan GGUF', () => {
        assert.strictEqual(ES.parseGgufMeta(Buffer.from('SAFETENSORS....')), null);
        assert.strictEqual(ES.parseGgufMeta(Buffer.alloc(4)), null);
    });

    test('profiler memakai nama berkas untuk ukuran', () => {
        const a = ES.profile({ name: 'Qwen_Qwen3.5-0.8B-Q4_K_M-vendor-sampling.gguf', bytes: 532517344 });
        assert.strictEqual(a.tier, 'tiny');
        assert.strictEqual(a.family, 'qwen');
        const b = ES.profile({ name: 'gemma-3-4b-it-Q4_K_M.gguf', bytes: 2489757856 });
        assert.strictEqual(b.tier, 'standard');
        assert.strictEqual(b.family, 'gemma');
        const c = ES.profile({ name: 'phi-3-mini-Q4.gguf', bytes: 2200000000 });
        assert.strictEqual(c.family, 'phi');
    });

    test('profiler dari metadata bila nama tanpa ukuran', () => {
        const meta = ES.parseGgufMeta(gguf([
            ['general.architecture', 'llama'],
            ['llama.block_count', 32],
            ['llama.embedding_length', 4096]
        ]));
        const p = ES.profile({ name: 'model.gguf', bytes: 4e9, meta });
        assert.strictEqual(p.arch, 'llama');
        assert.ok(p.params > 1e9, 'perkiraan parameter dari layer × emb²');
    });

    test('override manual menimpa deteksi tier', () => {
        const p = ES.profile({ name: 'gemma-3-4b.gguf', override: 'small' });
        assert.strictEqual(p.tier, 'small');
        assert.strictEqual(p.detected, 'standard');
    });

    test('hygiene memotong riwayat menjadi 6 giliran', () => {
        const msgs = [];
        for (let i = 0; i < 20; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', text: 'pesan ' + i });
        const h = ES.hygiene(msgs, { nCtx: 4096 });
        assert.strictEqual(h.messages.length, 12);
        assert.strictEqual(h.dropped, 8);
        assert.ok(h.usedTokens > 0);
    });

    test('hygiene meringkas saat konteks > 80%', () => {
        const msgs = [];
        for (let i = 0; i < 10; i++) msgs.push({ role: 'user', text: 'x'.repeat(700) });
        const h = ES.hygiene(msgs, { nCtx: 2048, maxTurns: 6 });
        assert.strictEqual(h.summarized, true);
        assert.ok(h.summary && h.summary.length > 0);
        assert.ok(h.ratio <= 1.05, 'rasio harus turun setelah ringkas');
    });

    test('hygiene membatasi system prompt 40% n_ctx', () => {
        const h = ES.hygiene([], { nCtx: 1024, system: 'S'.repeat(4000) });
        assert.strictEqual(h.systemClipped, true);
        assert.ok(ES.estimateTokens(h.system) <= 420, 'system prompt harus ≤ 40% n_ctx');
    });

    test('findStop menemukan stop sequence paling awal', () => {
        const r = ES.findStop('jawaban</json>sisa');
        assert.strictEqual(r.stop, '</json>');
        assert.strictEqual(r.text, 'jawaban');
        const r2 = ES.findStop('halo\n\nUser: apa kabar');
        assert.strictEqual(r2.stop, '\n\nUser:');
        assert.strictEqual(ES.findStop('tidak ada stop').stop, null);
    });

    test('cleanBanned membuang token kontrol chat', () => {
        assert.strictEqual(ES.cleanBanned('halo<|im_end|> dunia'), 'halo dunia');
    });

    test('stop sequence daftar bawaan mencakup think & json', () => {
        assert.ok(ES.STOP_SEQUENCES.indexOf('</think>') >= 0);
        assert.ok(ES.STOP_SEQUENCES.indexOf('</json>') >= 0);
        assert.ok(ES.STOP_SEQUENCES.length >= 8);
    });

    console.log('');
    if (failures.length) { console.error('GAGAL: ' + failures.length + ' uji'); process.exit(1); }
    else console.log(pass + ' uji lulus');
})();
