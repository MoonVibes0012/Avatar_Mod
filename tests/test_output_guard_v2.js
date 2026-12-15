/* ===== VTuber Forge — tests/test_output_guard_v2.js =====
 * Uji GUARDRAILS LAYER v2: perbaikan deterministik yang ditambahkan setelah
 * bug hunt menemukan dua kegagalan nyata pada v1:
 *
 *   1. teks pembuka sebelum ARRAY tidak pernah dipotong
 *   2. koma hilang antar anggota objek tidak diperbaiki
 *
 * Ditambah keluarga error baru yang khas model kecil: literal gaya Python
 * (True/False/None), NaN/undefined, angka 007/.5/1., anggota menggantung
 * karena keluaran terpotong, dan literal terpotong ("tru").
 */
'use strict';

const assert = require('assert');
const path = require('path');
const OG = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/output_guard.js'));
const G = OG;                       // modul mengekspor API langsung di Node
const ok = (cond, msg) => assert.ok(cond, msg);

let pass = 0;
const failures = [];

function test(name, fn) {
    try {
        fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        failures.push(name);
        console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message));
    }
}

// ---------------------------------------------------------------- regresi bug

test('teks pembuka sebelum array dipotong (bug v1)', () => {
    const r = OG.parse('hasilnya seperti ini: [1,2,3]');
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.value, [1, 2, 3]);
});

test('array objek setelah prosa', () => {
    const r = OG.parse('ok: [{"a":1},{"b":2}] selesai');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.value.length, 2);
});

test('koma hilang antar anggota disisipkan (bug v1)', () => {
    const r = OG.parse('{"a":1 "b":2}');
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.value, { a: 1, b: 2 });
});

test('koma hilang setelah string juga diperbaiki', () => {
    const r = OG.parse('{"name":"Kotak" "size":2}');
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.value, { name: 'Kotak', size: 2 });
});

// ------------------------------------------------------------- literal model

test('literal gaya Python: True/False/None', () => {
    const r = OG.parse('{"on":True,"off":False,"none":None}');
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.value, { on: true, off: false, none: null });
});

test('NaN dan undefined menjadi null', () => {
    const r = OG.parse('{"a":NaN,"b":undefined}');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.value.a, null);
    assert.strictEqual(r.value.b, null);
});

test('literal terpotong "tru" dilengkapi saat di posisi nilai', () => {
    assert.strictEqual(OG.parse('{"v":tru}').value.v, true);
    assert.strictEqual(OG.parse('{"v":fals}').value.v, false);
    assert.strictEqual(OG.parse('{"v":nul}').value.v, null);
});

test('kunci bernama "true" tidak ikut diubah', () => {
    const r = OG.parse('{"true":1}');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.value.true, 1);
});

// -------------------------------------------------------------------- angka

test('nol di depan dibuang: 007 -> 7', () => {
    assert.strictEqual(OG.parse('{"n":007}').value.n, 7);
});

test('titik desimal tanpa digit di depan: .5 -> 0.5', () => {
    assert.strictEqual(OG.parse('{"n":.5}').value.n, 0.5);
});

test('titik di akhir: 1. -> 1.0', () => {
    assert.strictEqual(OG.parse('{"n":1.}').value.n, 1);
});

test('tanda plus dibuang: +2 -> 2', () => {
    assert.strictEqual(OG.parse('{"n":+2}').value.n, 2);
});

test('angka negatif di dalam string tidak diubah', () => {
    const r = OG.parse('{"s":"-007 hampir 1.5"}');
    assert.strictEqual(r.value.s, '-007 hampir 1.5');
});

// ------------------------------------------------------- keluaran terpotong

test('kunci menggantung di akhir dibuang', () => {
    assert.deepStrictEqual(OG.parse('{"a":1,"b"').value, { a: 1 });
    assert.deepStrictEqual(OG.parse('{"a":1,"b"').value, { a: 1 });
});

test('kunci menggantung dengan titik dua dibuang', () => {
    assert.deepStrictEqual(OG.parse('{"a":1,"b":').value, { a: 1 });
});

test('kunci menggantung sebelum penutup dibuang', () => {
    assert.deepStrictEqual(OG.parse('{"a":1,"b"}').value, { a: 1 });
    assert.deepStrictEqual(OG.parse('{"a":1,"b":}').value, { a: 1 });
});

test('semua pemotongan JSON valid bisa dipulihkan', () => {
    const src = JSON.stringify({ tool: 'scene.create', args: { type: 'box', name: 'Kotak', size: 1.5, visible: true }, meta: { tags: ['a', 'b'] } });
    const broken = [];
    for (let i = 1; i < src.length; i++) {
        const r = OG.parse(src.slice(0, i));
        if (!r.ok) broken.push(i);
    }
    assert.deepStrictEqual(broken, [], 'pemotongan gagal di indeks: ' + broken.join(', '));
});

// ------------------------------------------------------------- ketahanan

test('20.000 mutasi acak tidak melempar dan tetap cepat', () => {
    const src = JSON.stringify({ tool: 'x', args: { a: [1, 2, 3], b: 'teks', c: true } });
    const ops = [
        (t) => t.replace(/,/g, ''),
        (t) => t.replace(/"/g, ''),
        (t) => t + '}',
        (t) => t.slice(0, -1),
        (t) => t.replace(/:/g, ''),
        (t) => t.replace(/true/g, 'tru'),
        (t) => t.replace(/\{/g, '['),
        (t) => t.replace(/\[/g, '{')
    ];
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const t0 = Date.now();
    for (let i = 0; i < 20000; i++) {
        const op = ops[Math.floor(rnd() * ops.length)];
        OG.parse(op(src));
    }
    const ms = Date.now() - t0;
    assert.ok(ms < 5000, 'terlalu lambat: ' + ms + 'ms');
});

test('input bukan string tidak melempar', () => {
    [null, undefined, 0, {}, []].forEach((v) => {
        const r = OG.parse(v);
        assert.strictEqual(typeof r.ok, 'boolean');
    });
});

// -------------------------------------------------------------- repair steps

test('setiap langkah perbaikan tercatat untuk UI', () => {
    const r = OG.parse('```json\n{"a":1,}\n```');
    assert.strictEqual(r.ok, true);
    assert.ok(r.steps.length > 0, 'steps kosong');
    assert.ok(r.steps.some((s) => /fence/.test(s)));
});


// ------------------------------------------------------- gerbang kualitas
// Model 0.1B menghasilkan teks yang bukan JSON rusak dan bukan loop, tetapi
// tetap sampah simbolik. Tanpa gate ini semuanya lolos sebagai "jawaban".
test('quality: teks wajar lolos dengan skor tinggi', () => {
    const q = G.quality('Halo, saya avatar VTuber Forge.', { expect: 'text' });
    ok(q.ok, 'teks normal harus lolos');
    ok(q.score >= 0.9, 'skor mendekati 1, dapat ' + q.score);
});

test('quality: sampah simbolik ditolak + aksi jelas', () => {
    const q = G.quality('");// <NAME>// 4.1.4.1.1.1// 4.1.2.1.1', { expect: 'text' });
    ok(!q.ok, 'sampah harus ditolak');
    ok(/simbol|kata|angka/.test(q.reason), 'alasan harus spesifik: ' + q.reason);
    ok(/retry|fallback/.test(q.action), 'aksi harus terarah: ' + q.action);
});

test('quality: kosong / satu kata ditolak', () => {
    ok(!G.quality('', { expect: 'text' }).ok);
    ok(!G.quality('   ', { expect: 'text' }).ok);
    ok(!G.quality('ok', { expect: 'text' }).ok, 'satu kata < minWords');
    ok(G.quality('ok', { expect: 'text', minWords: 1 }).ok, 'minWords bisa diturunkan');
});

test('quality: expect=json menolak teks biasa', () => {
    const q = G.quality('maaf saya tidak bisa', { expect: 'json' });
    ok(!q.ok, 'teks bukan JSON harus ditolak');
    ok(q.action === 'retry-terarah');
});

test('quality: JSON rusak yang bisa direparasi tetap lolos', () => {
    const q = G.quality('{"a":1,,"b":2}', { expect: 'json' });
    ok(q.ok, 'harus direparasi: ' + q.reason);
    ok(q.score <= 0.9, 'skor diturunkan karena hasil repair');
});

test('quality: expect=tool menolak JSON yang bukan tool call', () => {
    ok(!G.quality('{"warna":"merah"}', { expect: 'tool' }).ok);
    ok(G.quality('{"name":"scene.sphere","arguments":{}}', { expect: 'tool' }).ok);
    ok(G.quality('[{"name":"a"},{"name":"b"}]', { expect: 'tool' }).ok, 'array tool call valid');
});

test('quality: karakter berulang ekstrem ditolak', () => {
    const q = G.quality('halo aaaaaaaaaaaaaaaaaaaa dunia', { expect: 'text' });
    ok(!q.ok, 'run 20 karakter harus ditolak');
    ok(/berulang/.test(q.reason));
});

test('quality: deretan angka versi berulang ditolak', () => {
    const q = G.quality('versi 4.1.4.1.1.1 lalu 4.1.2.1.1 dan 3.2.1.4.5.6', { expect: 'text' });
    ok(!q.ok, 'pola angka acak harus ditolak');
});

console.log('');
if (failures.length) console.error('GAGAL: ' + failures.length + ' uji');
else console.log(pass + ' assertion lulus');
process.exitCode = failures.length ? 1 : 0;
