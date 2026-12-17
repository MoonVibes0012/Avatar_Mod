#!/usr/bin/env node
/**
 * test_think_multiblock.js — BH-87
 *
 * Model distill nyata (Qwen3.5-4B-DeepSeek-Distill) mengeluarkan DUA blok pikir:
 *
 *     <think>\n\n</think>\n<think>rencana …</think>\n{"name":"..."}
 *
 * Versi lama `splitThink`, `ThinkingStream`, dan `ThinkSplitter` (Rust) hanya
 * mengenali blok pertama, sehingga:
 *   · panel "Proses Berpikir" kosong / tidak muncul (keluhan user), dan
 *   · blok kedua tampil mentah di gelembung jawaban, lalu JSON-nya gagal
 *     diparse pada Force Distill Full.
 *
 * Test ini mengunci ketiga jalur dengan keluaran nyata yang ditangkap dari
 * llama-server (`/tmp/one2.jsonl`, prompt p06).
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OG = require(path.join(ROOT, 'app/src/main/assets/js/ai/output_guard.js'));
const TH = require(path.join(ROOT, 'app/src/main/assets/js/ai/thinking_engine.js'));

const REAL = '<think>\n\n</think>\n\n<think>\n1) Pahami: pengguna ingin menyalakan animasi.\n' +
  '2) Rencana: anim.procedural(kind="wobble", on=true).\n</think>\n\n' +
  '{"name":"anim.procedural","args":{"kind":"wobble","on":true}}';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

console.log('== splitThink (output_guard) ==');

check('blok kedua diambil sebagai think, bukan jawaban', () => {
  const r = OG.splitThink(REAL);
  assert.ok(r.hadThink, 'hadThink harus true');
  assert.ok(/Rencana: anim\.procedural/.test(r.think), 'think: ' + JSON.stringify(r.think));
  assert.ok(!/<think>/i.test(r.answer), 'jawaban masih memuat tag: ' + r.answer);
});

check('jawaban hanya JSON, bisa diekstrak', () => {
  const r = OG.splitThink(REAL);
  const json = OG.extract(r.answer);
  assert.ok(json, 'JSON tidak terekstrak dari ' + JSON.stringify(r.answer));
  assert.strictEqual(JSON.parse(json).name, 'anim.procedural');
});

check('tiga blok digabung berurutan', () => {
  const r = OG.splitThink('<think>a</think><think>b</think><think>c</think>jawab');
  assert.strictEqual(r.think, 'a\n\nb\n\nc');
  assert.strictEqual(r.answer, 'jawab');
});

check('teks tanpa blok tetap utuh', () => {
  const r = OG.splitThink('Halo, apa kabar?');
  assert.strictEqual(r.think, '');
  assert.strictEqual(r.hadThink, false);
  assert.strictEqual(r.answer, 'Halo, apa kabar?');
});

check('blok belum ditutup ditandai open', () => {
  const r = OG.splitThink('<think>masih mikir');
  assert.strictEqual(r.open, true);
  assert.strictEqual(r.think, 'masih mikir');
});

console.log('== ThinkingStream (UI real-time) ==');

function stream(pieces) {
  const st = new TH.ThinkingStream();
  pieces.forEach((p) => st.push(p));
  st.flush();
  return st.snapshot();
}

check('stream dua blok: think terisi, answer tanpa tag', () => {
  const s = stream(['<thi', 'nk>', '\n\n', '</think>', '\n', '<think>', 'rencana: ', 'satu tool',
    '</think>', '\n', '{"name":"x"}']);
  assert.ok(/rencana: satu tool/.test(s.think), 'think: ' + JSON.stringify(s.think));
  assert.strictEqual(s.answer, '{"name":"x"}');
  assert.strictEqual(s.phase, 'answer');
});

check('stream tidak kehilangan karakter di tag terbelah', () => {
  const s = stream(['<think>a</think>', 'Halo<thi', 'nk>lagi</think>!']);
  assert.strictEqual(s.think, 'alagi');
  assert.strictEqual(s.answer, 'Halo!');
});

check('stream jawaban biasa langsung keluar', () => {
  const s = stream(['Halo, apa kabar?']);
  assert.strictEqual(s.answer, 'Halo, apa kabar?');
  assert.strictEqual(s.think, '');
});

check('stream tanpa close: semua masuk think', () => {
  const s = stream(['<think>a', 'b', 'c']);
  assert.strictEqual(s.think, 'abc');
  assert.strictEqual(s.answer, '');
});

console.log('== Integrasi parse + tool_call_engine ==');

check('think.parse mengembalikan json dari blok kedua', () => {
  const p = TH.parse(REAL);
  assert.ok(/Rencana/.test(p.think));
  assert.ok(p.json && /anim\.procedural/.test(p.json), 'json: ' + p.json);
});

check('tool_call_engine.parse menerima keluaran dua blok', () => {
  const TE = require(path.join(ROOT, 'app/src/main/assets/js/ai/tool_call_engine.js'));
  const r = TE.parse(REAL, [{ name: 'anim.procedural' }]);
  assert.ok(r.ok, 'harus ok, errors=' + JSON.stringify(r.errors));
  assert.strictEqual(r.calls.length, 1);
  assert.strictEqual(r.calls[0].name, 'anim.procedural');
  assert.ok(/Rencana/.test(r.think), 'think hilang: ' + JSON.stringify(r.think));
});

console.log('== Kontrak sumber Rust (ThinkSplitter) ==');

check('streaming.rs punya cabang blok kedua', () => {
  const src = require('fs').readFileSync(
    path.join(ROOT, 'native-engine/src/llm/llama/streaming.rs'), 'utf8');
  assert.ok(/open_prefix_len/.test(src), 'helper open_prefix_len hilang');
  assert.ok(/if let Some\(i\) = self\.buf\.find\(OPEN\)/.test(src),
    'cabang Outside→Inside hilang');
});

console.log('\n' + (fail ? 'FAILED ' + fail + ' / ' + (pass + fail) : 'PASS ' + pass + '/' + pass));
process.exit(fail ? 1 : 0);
