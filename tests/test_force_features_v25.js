/* tests/test_force_features_v25.js — kunci perilaku yang ditambahkan v25.2.
 *
 * Setiap butir di sini berasal dari pengukuran pada model nyata (Qwen 1.5B
 * DeepSeek-distill), bukan dari selera arsitektur. Bila salah satu putus,
 * yang rusak adalah fitur yang sudah terbukti dibutuhkan.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const AI = path.join(__dirname, '../app/src/main/assets/js/ai');
const Tool = require(path.join(AI, 'tool_call_engine.js'));
const Distill = require(path.join(AI, 'distill_engine.js'));
const Think = require(path.join(AI, 'thinking_engine.js'));
const Loop = require(path.join(AI, 'loop_guard.js'));
const Guard = require(path.join(AI, 'output_guard.js'));
const I3d = require(path.join(AI, 'image_to_3d_engine.js'));

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); }
}

const TOOLS = [
  { name: 'scene.add_box', parameters: { type: 'object', properties: { name: { type: 'string' }, size: { type: 'number' } }, required: ['name'] } },
  { name: 'scene.paint', parameters: { type: 'object', properties: { target: { type: 'string' }, color: { type: 'string' } }, required: ['target', 'color'] } },
  { name: 'scene.list', parameters: { type: 'object', properties: {} } }
];

console.log('force features v25.2');

test('GBNF: spasi dibatasi (tidak ada loop baris baru)', () => {
  const g = Tool.grammarForTools(TOOLS, { strictArgs: true });
  const wsLine = g.split('\n').find((l) => l.startsWith('ws ::='));
  assert.ok(wsLine, 'aturan ws harus ada');
  assert.ok(!/\*$/.test(wsLine), 'ws tidak boleh tak terbatas: ' + wsLine);
});

test('GBNF: nama tool terkunci ke skema argumennya sendiri', () => {
  const g = Tool.grammarForTools(TOOLS, { strictArgs: true });
  assert.ok(/^call0 ::= .*scene\.add_box.*args0/m.test(g), g.slice(-400));
  assert.ok(/^call1 ::= .*scene\.paint.*args1/m.test(g));
  const call = g.split('\n').find((l) => l.startsWith('call ::= call0'));
  assert.ok(call, 'call harus memilih salah satu callN, bukan nama+args bebas');
  assert.ok(!/tool-args ::=/.test(g), 'aturan tool-args lepas harus hilang di mode strict');
});

test('GBNF: mode longgar tetap punya satu call & root', () => {
  const g = Tool.grammarForTools(TOOLS);
  assert.ok(g.indexOf('root ::= ws call ws') >= 0);
  assert.ok(g.indexOf('tool-args ::= obj') >= 0);
});

test('planBatch: call dependen masuk gelombang berikutnya', () => {
  const calls = [
    { name: 'scene.add_box', args: { name: 'kotak1' } },
    { name: 'scene.paint', args: { target: 'kotak1', color: 'biru' } },
    { name: 'scene.list', args: {} }
  ];
  const plan = Tool.planBatch(calls, TOOLS);
  assert.strictEqual(plan.total, 3);
  assert.strictEqual(plan.groups.length, 2, 'dua gelombang');
  assert.strictEqual(plan.groups[0].length, 2, 'add_box + list paralel');
  assert.strictEqual(plan.groups[1][0].name, 'scene.paint');
});

test('planBatch: tool tak dikenal ditolak dengan alasan', () => {
  const plan = Tool.planBatch([{ name: 'scene.hack', args: {} }], TOOLS);
  assert.strictEqual(plan.total, 0);
  assert.ok(/tidak dikenal/.test(plan.rejected[0].reason));
});

test('distill: template dipangkas untuk model kecil', () => {
  const small = Distill.templateAdaptive({ paramsB: 1.5, effort: 'high', lang: 'id', nCtx: 4096, mode: 'full' });
  const big = Distill.templateAdaptive({ paramsB: 9, effort: 'high', lang: 'id', nCtx: 8192, mode: 'full' });
  assert.ok(small.length <= 380, 'system 1.5B harus ≤380 char, dapat ' + small.length);
  assert.ok(big.length > small.length, 'model besar boleh lebih panjang');
});

test('distill: few-shot mati pada konteks sempit', () => {
  const p = Distill.adaptivePlan({ paramsB: 1.5, effort: 'high', lang: 'id', nCtx: 2048, mode: 'full' });
  assert.strictEqual(p.seeds, 0);
  assert.ok(p.reasons.some((r) => /few-shot/.test(r)));
});

test('thinking: prefill hanya saat mode bukan off', () => {
  assert.strictEqual(Think.prefill({ mode: 'off' }), '');
  assert.ok(Think.prefill({ mode: 'always' }).indexOf('<think>') >= 0);
  assert.strictEqual(Think.prefill({}), '<think>\n', 'default mengikuti mode aktif');
});

test('thinking: stop sequence mengikuti template', () => {
  const chatml = Think.stopSequencesFor('chatml');
  assert.ok(chatml.indexOf('<|im_end|>') >= 0);
  assert.ok(chatml.indexOf('<|im_start|>') >= 0, 'penanda giliran baru harus jadi stop');
  assert.ok(Think.stopSequencesFor('llama3').indexOf('<|eot_id|>') >= 0);
  assert.deepStrictEqual(Think.stopSequencesFor('plain'), Think.stopSequences());
});

test('thinking: anggaran punya lantai untuk fitur penalaran', () => {
  const withReasoning = Think.decide({ thinking: 'always', prompt: 'berapa 17 + 25?', features: ['reasoning'] });
  const plain = Think.decide({ thinking: 'always', prompt: 'berapa 17 + 25?' });
  assert.ok(withReasoning.budget >= 192, 'dapat ' + withReasoning.budget);
  assert.ok(plain.budget < withReasoning.budget);
  assert.strictEqual(Think.decide({ thinking: 'off', prompt: 'x', features: ['reasoning'] }).budget, 0);
});

test('loop: pengulangan penanda giliran pada teks panjang tertangkap', () => {
  const text = 'Saya akan membantu. ' + '|<|user> '.repeat(30);
  const hit = Loop.detectDeep(text);
  assert.ok(hit, 'harus terdeteksi');
  assert.ok(hit.kind === 'char-ngram' || hit.kind === 'ngram', 'dapat ' + hit.kind);
});

test('loop: parafrase terdeteksi, daftar bernomor tidak', () => {
  const para = 'Kotak biru akan dibuat di tengah scene.\n' +
    'Sebuah kotak berwarna biru akan dibuat di bagian tengah scene.\n' +
    'Kotak dengan warna biru akan dibuat di tengah-tengah scene.';
  assert.strictEqual(Loop.detectDeep(para).kind, 'paraphrase');
  const list = '1. Buat kotak biru di tengah scene.\n2. Warnai kotak biru di tengah scene.\n3. Simpan kotak biru di tengah scene.';
  assert.strictEqual(Loop.detectDeep(list), null);
});

test('output_guard: teks berulang ditolak, kalimat wajar diterima', () => {
  assert.strictEqual(Guard.confidence('aaaa aaaa aaaa', { expect: 'text' }).band, 'reject');
  assert.strictEqual(Guard.confidence('Kotak biru sudah dibuat di tengah scene.', { expect: 'text' }).band, 'accept');
});

test('output_guard: repairBySchema mengisi wajib & membuang asing', () => {
  const schema = { type: 'object', properties: { name: { type: 'string' }, count: { type: 'integer' } }, required: ['name', 'count'], additionalProperties: false };
  const r = Guard.repairBySchema({ name: 'kotak', extra: 1 }, schema);
  assert.deepStrictEqual(r.filled, ['count']);
  assert.deepStrictEqual(r.dropped, ['extra']);
  assert.strictEqual(r.value.count, 0);
  assert.strictEqual(Guard.confidence(JSON.stringify(r.value), { expect: 'tool', schema }).band, 'accept');
});

test('i3d: proporsi berbeda untuk chibi vs realistis', () => {
  const base = { edgeDensity: 0.1, aspect: 0.75, dominant: [{ hex: '#3366cc', share: 0.5 }], grid3x3: [] };
  const chibi = I3d.portraitPlan(Object.assign({}, base, { skinRatio: 0.35 }));
  const real = I3d.portraitPlan(Object.assign({}, base, { skinRatio: 0.05 }));
  assert.strictEqual(chibi.style, 'chibi');
  assert.strictEqual(real.style, 'realistic');
  assert.ok(chibi.headSize > real.headSize, 'kepala chibi lebih besar');
});

console.log('\n' + (fail === 0 ? '✓ ' + pass + ' uji lulus' : '✗ ' + pass + ' lulus, ' + fail + ' gagal'));
process.exit(fail === 0 ? 0 : 1);
