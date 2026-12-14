/* ===== VTuber Forge — tests/test_output_guard.js =====
 * Uji lapisan pemulihan JSON untuk model kecil.
 *
 * Kasus yang diuji adalah keluaran nyata model 0.5B–4B:
 *   - kalimat sopan sebelum JSON
 *   - koma berlebih sebelum penutup
 *   - kurung belum ditutup (generasi terpotong max_tokens)
 *   - kunci tanpa tanda kutip, kutip tunggal, komentar
 *   - kode fence ```json
 */
'use strict';

const assert = require('assert');
const path = require('path');

const OG = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/output_guard.js'));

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
        process.exitCode = 1;
    }
}

console.log('output_guard');

test('JSON bersih di-parse tanpa repair', () => {
    const r = OG.parse('{"name":"scene.create","args":{"type":"box"}}');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.repaired, false);
    assert.deepStrictEqual(r.value.args, { type: 'box' });
});

test('teks pembuka dibuang (model menulis kalimat dulu)', () => {
    const r = OG.parse('Tentu! Ini perintahnya: {"name":"scene.create","args":{"type":"box"}}');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.repaired, true);
    assert.ok(r.steps.some((s) => /pembuka/.test(s)), JSON.stringify(r.steps));
});

test('koma berlebih sebelum } dan ] dibuang', () => {
    const r = OG.parse('{"calls":[{"name":"a","args":{},},],}');
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(Array.isArray(r.value.calls), true);
});

test('kurung belum ditutup ditambal (keluaran terpotong)', () => {
    const r = OG.parse('{"name":"material.set","args":{"color":"#ff0000"');
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.value.args.color, '#ff0000');
    assert.ok(r.steps.some((s) => /tutup/.test(s)));
});

test('string belum ditutup ditambal', () => {
    const r = OG.parse('{"reply":"halo dunia');
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.value.reply, 'halo dunia');
});

test('kutip tunggal & kunci tanpa kutip dinormalisasi', () => {
    const r = OG.parse("{name: 'scene.create', args: {type: 'box'}}");
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.value.name, 'scene.create');
});

test('code fence ```json dilepas', () => {
    const r = OG.parse('```json\n{"ok":true}\n```');
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.value.ok, true);
});

test('komentar // dan /* */ dibuang', () => {
    const r = OG.parse('{"a":1, // catatan\n "b":2 /* akhir */}');
    assert.strictEqual(r.ok, true, r.error);
    assert.deepStrictEqual(r.value, { a: 1, b: 2 });
});

test('newline di dalam string di-escape, bukan merusak JSON', () => {
    const r = OG.parse('{"reply":"baris satu\nbaris dua"}');
    assert.strictEqual(r.ok, true, r.error);
    assert.ok(r.value.reply.indexOf('baris dua') >= 0);
});

test('{ di dalam string tidak memotong ekstraksi', () => {
    const raw = '{"a":"} bukan penutup {","b":2}';
    const ex = OG.extract(raw);
    assert.strictEqual(ex, raw);
    const r = OG.parse(raw);
    assert.strictEqual(r.value.b, 2);
});

test('teks tanpa JSON dilaporkan gagal dengan alasan', () => {
    const r = OG.parse('Maaf, saya tidak bisa melakukannya.');
    assert.strictEqual(r.ok, false);
    assert.ok(r.error);
});

test('validasi skema: tipe salah & field wajib hilang', () => {
    const schema = {
        type: 'object',
        required: ['type'],
        properties: { type: { type: 'string' }, count: { type: 'integer', minimum: 1 } }
    };
    assert.strictEqual(OG.validate({ type: 'box' }, schema).ok, true);
    const bad = OG.validate({ count: 2 }, schema);
    assert.strictEqual(bad.ok, false);
    assert.ok(bad.errors.some((e) => /wajib/.test(e)));
    const badType = OG.validate({ type: 'box', count: 3.5 }, schema);
    assert.strictEqual(badType.ok, false, 'integer tidak boleh pecahan');
    const badMin = OG.validate({ type: 'box', count: 0 }, schema);
    assert.strictEqual(badMin.ok, false);
});

test('enum ditolak bila nilai di luar daftar', () => {
    const schema = { type: 'object', properties: { preset: { type: 'string', enum: ['happy', 'sad'] } } };
    assert.strictEqual(OG.validate({ preset: 'happy' }, schema).ok, true);
    assert.strictEqual(OG.validate({ preset: 'marah' }, schema).ok, false);
});

test('coerceArgs: "3" → 3, "true" → true, kunci asing dibuang', () => {
    const schema = {
        type: 'object',
        properties: {
            count: { type: 'integer' },
            shadow: { type: 'boolean' },
            type: { type: 'string' }
        },
        required: ['type']
    };
    const r = OG.coerceArgs({ count: '3', shadow: 'true', type: 'box', ngawur: 1 }, schema);
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.strictEqual(r.args.count, 3);
    assert.strictEqual(r.args.shadow, true);
    assert.deepStrictEqual(r.dropped, ['ngawur']);
    assert.ok(r.coerced.indexOf('count') >= 0);
});

test('coerceArgs mengisi default dari skema', () => {
    const schema = { type: 'object', properties: { intensity: { type: 'number', default: 1 } } };
    const r = OG.coerceArgs({}, schema);
    assert.strictEqual(r.args.intensity, 1);
});

test('splitThink memisahkan blok pikir dari jawaban', () => {
    const s = OG.splitThink('<think>pikir dulu {x}</think>{"name":"a"}');
    assert.strictEqual(s.hadThink, true);
    assert.strictEqual(s.think, 'pikir dulu {x}');
    assert.strictEqual(s.answer, '{"name":"a"}');
});

test('splitThink menandai blok pikir yang belum ditutup', () => {
    const s = OG.splitThink('<think>belum selesai');
    assert.strictEqual(s.open, true);
    assert.strictEqual(s.think, 'belum selesai');
});

test('typeOf membedakan integer dan number', () => {
    assert.strictEqual(OG.typeOf(3), 'integer');
    assert.strictEqual(OG.typeOf(3.5), 'number');
    assert.strictEqual(OG.typeOf([]), 'array');
    assert.strictEqual(OG.typeOf(null), 'null');
});

console.log('');
if (failures.length) console.error('GAGAL: ' + failures.length + ' uji');
else console.log(pass + ' assertion lulus');
process.exitCode = failures.length ? 1 : 0;
