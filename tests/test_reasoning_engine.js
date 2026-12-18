/* ===== VTuber Forge — tests/test_reasoning_engine.js =====
 * Mengunci Force Reasoning (R1-Style):
 *   - mode off benar-benar tidak menyuntik apa pun
 *   - anggaran token dijepit 128..2048 dan tidak melebihi sisa konteks
 *   - template idempoten (dua applySystem tidak menghasilkan blok ganda)
 *   - parseSteps membaca "Langkah N", "Verifikasi", "Koreksi"
 *   - reverify benar-benar memanggil model, dan verdict-nya dibaca
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'app/src/main/assets/js/ai/reasoning_engine.js'));

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}
async function testAsync(name, fn) {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('reasoning (r1)');

test('default mati: tidak ada blok di system prompt', () => {
    assert.strictEqual(R.mode(), 'off');
    assert.strictEqual(R.template({ mode: 'off' }), '');
    assert.strictEqual(R.applySystem('dasar', { mode: 'off' }), 'dasar');
});

test('mode r1 menyuntik template dengan penanda versi', () => {
    R.setMode('r1');
    const t = R.template({ mode: 'r1', lang: 'id' });
    assert.ok(t.indexOf('[REASON r1]') === 0, 'penanda versi di awal: ' + t.slice(0, 40));
    assert.ok(/<think>/.test(t), 'harus meminta blok pikir');
    assert.ok(/Langkah 1/.test(t), 'harus menyebut format langkah');
    assert.ok(/Verifikasi/.test(t), 'harus meminta verifikasi');
});

test('applySystem idempoten', () => {
    const once = R.applySystem('dasar', { mode: 'r1' });
    const twice = R.applySystem(once, { mode: 'r1' });
    assert.strictEqual(once, twice, 'blok tidak boleh menumpuk');
    assert.strictEqual((twice.match(/\[REASON r1\]/g) || []).length, 1);
});

test('anggaran dijepit 128..2048', () => {
    assert.strictEqual(R.setMaxTokens(10), 128);
    assert.strictEqual(R.setMaxTokens(99999), 2048);
    assert.strictEqual(R.setMaxTokens(640), 640);
});

test('effectiveBudget tidak melebihi sisa konteks', () => {
    R.setMaxTokens(2048);
    assert.ok(R.effectiveBudget(700) <= 604, 'sisa 700 → maks 604 (sisakan 96)');
    assert.strictEqual(R.effectiveBudget(4096), 2048, 'konteks besar → pakai anggaran penuh');
    assert.ok(R.effectiveBudget(0) >= 128, 'konteks tak diketahui → anggaran tidak jadi 0');
});

test('template mengikuti bahasa', () => {
    const en = R.template({ mode: 'r1', lang: 'en' });
    assert.ok(/Step 1/.test(en), 'versi EN memakai "Step 1"');
    assert.ok(/Verify/.test(en), 'versi EN memakai "Verify"');
});

test('shouldUse menghormati nluOnly & mode', () => {
    R.setMode('off');
    assert.strictEqual(R.shouldUse('apa saja'), false);
    R.setMode('r1');
    assert.strictEqual(R.shouldUse('apa saja'), true);
    assert.strictEqual(R.shouldUse('apa saja', { nluOnly: true }), false);
    assert.strictEqual(R.shouldUse('apa saja', { budgetLeft: 40 }), false);
});

test('parseSteps membaca langkah, verifikasi, koreksi', () => {
    const think = [
        'Langkah 1 — Pahami: pengguna minta 3 box biru.',
        'Langkah 2 — Rencana: scene.create box, material.set biru.',
        'Verifikasi — nama tool ada di daftar, warna hex valid.',
        'Koreksi — jumlah box belum 3, ulangi.'
    ].join('\n');
    const p = R.parseSteps(think);
    assert.strictEqual(p.steps.length, 2);
    assert.strictEqual(p.steps[0].n, 1);
    assert.ok(/Pahami/.test(p.steps[0].text));
    assert.strictEqual(p.verifications, 1);
    assert.strictEqual(p.corrections, 1);
    assert.strictEqual(p.lines[2].kind, 'verify');
});

test('parseSteps aman untuk teks kosong & narasi bebas', () => {
    assert.deepStrictEqual(R.parseSteps('').steps, []);
    const p = R.parseSteps('Saya pikir ini sederhana.\nNamun ada jebakan.');
    assert.strictEqual(p.steps.length, 0);
    assert.strictEqual(p.lines.length, 2);
    assert.strictEqual(p.lines[0].kind, 'note');
});

test('reverifyPrompt memuat jawaban dan daftar periksa', () => {
    const p = R.reverifyPrompt('Buat 3 box biru', 'id');
    assert.ok(/Periksa ulang/.test(p));
    assert.ok(/Buat 3 box biru/.test(p));
    assert.ok(/"verdict":"ok"/.test(p));
});

test('status & readout mencerminkan mode', () => {
    R.setMode('r1');
    R.setMaxTokens(768);
    const st = R.status();
    assert.strictEqual(st.mode, 'r1');
    assert.strictEqual(st.maxTokens, 768);
    assert.ok(/R1-Style/.test(st.readout), st.readout);
    assert.ok(/768/.test(R.readout()));
});

(async () => {
    await testAsync('reverify memanggil model dan membaca verdict ok', async () => {
        let called = 0;
        const res = await R.reverify({
            answer: 'hasil lama',
            generate: async (prompt) => { called++; return { text: '{"verdict":"ok"}' }; }
        });
        assert.strictEqual(called, 1, 'model harus dipanggil sekali');
        assert.strictEqual(res.verdict, 'ok');
    });

    await testAsync('reverify mengenali jawaban yang diperbaiki', async () => {
        const res = await R.reverify({
            answer: 'hasil lama',
            generate: async () => ({ text: '<think>Langkah 1 — cek nama tool.</think>\nBuat 3 box, bukan 2.' })
        });
        assert.strictEqual(res.verdict, 'revised');
        assert.ok(/3 box/.test(res.text));
    });

    await testAsync('reverify tanpa model → gagal jujur', async () => {
        const res = await R.reverify({ answer: 'x' });
        assert.strictEqual(res.ok, false);
        assert.ok(/tidak aktif/.test(res.error));
    });

    const total = pass + failures.length;
    console.log('\n' + (failures.length ? '✗ ' : '✓ ') + pass + '/' + total + ' uji lulus');
    if (failures.length) {
        console.error('Gagal: ' + failures.join(', '));
        process.exit(1);
    }
})();
