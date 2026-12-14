/* ===== VTuber Forge — tests/test_forced_thinking.js =====
 * Uji Forced Thinking: instruksi <think>, grammar pembatas, dan pemisahan
 * aliran token untuk panel "🧠 Proses Berpikir".
 */
'use strict';

const assert = require('assert');
const path = require('path');

const TH = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/thinking_engine.js'));
const TC = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/tool_call_engine.js'));

let pass = 0;
const failures = [];
async function test(name, fn) {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

(async function main() {
    console.log('forced thinking');

    await test('mode tidak dikenal jatuh ke auto', () => {
        assert.strictEqual(TH.normaliseMode('ngawur'), 'auto');
        assert.strictEqual(TH.normaliseMode('ALWAYS'), 'always');
    });

    await test('shouldThink: permintaan panjang dianggap ambigu', () => {
        assert.strictEqual(TH.shouldThink('pendek'), false);
        assert.strictEqual(TH.shouldThink('x'.repeat(150)), true);
    });

    await test('shouldThink: banyak klausa / kata sambung', () => {
        assert.strictEqual(TH.shouldThink('buat kotak, kasih warna merah, lalu tambah lampu'), true);
        assert.strictEqual(TH.shouldThink('kenapa bayangannya gelap?'), true);
        assert.strictEqual(TH.shouldThink('buat kotak'), false);
    });

    await test('shouldThink: kegagalan sebelumnya memaksa berpikir', () => {
        assert.strictEqual(TH.shouldThink('buat kotak', { prevFailed: true }), true);
    });

    await test('resolveMode: auto hanya berpikir saat ambigu', () => {
        assert.strictEqual(TH.resolveMode('auto', 'buat kotak'), 'off');
        assert.strictEqual(TH.resolveMode('auto', 'buat kotak, lalu render, dan simpan'), 'always');
        assert.strictEqual(TH.resolveMode('always', 'buat kotak'), 'always');
        assert.strictEqual(TH.resolveMode('off', 'buat kotak, lalu render'), 'off');
    });

    await test('buildSystem menyisipkan instruksi <think> + anggaran', () => {
        const s = TH.buildSystem('Kamu asisten.', { mode: 'always', budget: 128 });
        assert.ok(s.indexOf('Kamu asisten.') === 0, 'system asli dipertahankan');
        assert.ok(s.indexOf('<think>') >= 0);
        assert.ok(s.indexOf('</think>') >= 0);
        assert.ok(s.indexOf('128') >= 0, 'anggaran token disebut');
    });

    await test('buildSystem mode off mengembalikan system apa adanya', () => {
        assert.strictEqual(TH.buildSystem('asli', { mode: 'off' }), 'asli');
    });

    await test('grammar berpikir berdiri sendiri', () => {
        const g = TH.grammar({ budget: 64 });
        assert.ok(g.indexOf('think-open ::= "<think>"') >= 0);
        assert.ok(g.indexOf('think-close ::= "</think>"') >= 0);
        assert.ok(g.indexOf('root ::= think') >= 0);
        assert.ok(/think-char\{0,\d+\}/.test(g), 'harus ada batas panjang blok pikir');
    });

    await test('grammar berpikir digabung dengan grammar tool', () => {
        const tools = [{ name: 'scene.create', parameters: { type: 'object', properties: {}, required: [] } }];
        const toolG = TC.grammarForTools(tools);
        const g = TH.grammar({ budget: 96, tailGrammar: toolG, required: true });
        assert.ok(g.indexOf('tool-root ::=') >= 0, 'root tool diganti nama');
        assert.ok(g.indexOf('root ::= think "\\n" tool-root') >= 0, 'urutan pikir → JSON');
        assert.ok(g.indexOf('scene.create') >= 0, 'enum tool tetap ada');
        assert.strictEqual((g.match(/^root ::=/gm) || []).length, 1, 'hanya satu aturan root');
    });

    await test('parse memisahkan pikir, jawaban, dan JSON', () => {
        const r = TH.parse('<think>pilih scene.create</think>{"name":"scene.create","args":{}}');
        assert.strictEqual(r.hadThink, true);
        assert.strictEqual(r.think, 'pilih scene.create');
        assert.ok(r.json.indexOf('"name"') >= 0);
        assert.strictEqual(r.answer.indexOf('<think>'), -1, 'jawaban bersih dari tag');
    });

    await test('parse: JSON di dalam blok pikir tidak dianggap hasil', () => {
        const r = TH.parse('<think>{"draft":true}</think>{"name":"scene.clear","args":{}}');
        assert.ok(r.json.indexOf('scene.clear') >= 0, 'yang diambil JSON setelah </think>');
    });

    await test('ThinkingStream: potongan tag terbelah antar token', () => {
        const chunks = ['<thi', 'nk>', 'saya pilih', ' tool', '</thi', 'nk>', '{"name":"x"}'];
        const st = new TH.ThinkingStream();
        chunks.forEach((c) => st.push(c));
        const snap = st.snapshot();
        assert.strictEqual(snap.think, 'saya pilih tool');
        assert.strictEqual(snap.answer, '{"name":"x"}');
    });

    await test('ThinkingStream: tanpa blok pikir semua masuk jawaban', () => {
        const st = new TH.ThinkingStream();
        st.push('{"name":"scene.clear"}');
        assert.strictEqual(st.snapshot().answer, '{"name":"scene.clear"}');
        assert.strictEqual(st.snapshot().think, '');
    });

    await test('ThinkingStream: callback menerima fase yang benar', () => {
        const phases = [];
        const st = new TH.ThinkingStream((ev) => phases.push(ev.phase));
        st.push('<think>a</think>b');
        assert.deepStrictEqual(phases, ['think', 'answer']);
    });

    await test('ThinkingStream: flush mengeluarkan sisa buffer', () => {
        const st = new TH.ThinkingStream();
        st.push('<th');
        const s = st.flush();
        assert.ok(s.answer.length + s.think.length > 0, 'tidak ada teks yang hilang');
        assert.strictEqual(s.pending, '');
    });

    await test('ThinkingStream: blok pikir belum ditutup tetap terbaca', () => {
        const st = new TH.ThinkingStream();
        st.push('<think>berpikir panjang tanpa penutup');
        const s = st.flush();
        assert.strictEqual(s.phase, 'think');
        assert.ok(s.think.indexOf('berpikir panjang') >= 0);
    });

    await test('stopSequences memuat penutup blok pikir', () => {
        const s = TH.stopSequences();
        assert.ok(s.indexOf('</think>') >= 0);
        assert.strictEqual(TH.DEFAULT_BUDGET, 192);
    });

    console.log('');
    if (failures.length) { console.error('GAGAL: ' + failures.length + ' uji'); process.exit(1); }
    else console.log(pass + ' uji lulus');
})();
