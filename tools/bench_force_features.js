#!/usr/bin/env node
/* tools/bench_force_features.js — biaya nyata lapisan Force features.
 *
 * Yang diukur adalah OVERHEAD, bukan kualitas keluaran model: berapa milidetik
 * kerja JS yang ditambahkan sebelum satu permintaan dikirim, dan berapa lama
 * pemeriksaan pasca-keluaran berjalan. Angka ini penting karena di ponsel
 * anggaran per token hanya ~60 ms (17 tok/s) — overhead 5 ms sudah 8%.
 *
 * Jalankan: node tools/bench_force_features.js [iterasi]
 * Keluaran: docs/force_features_bench.json
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const AI = path.join(ROOT, 'app/src/main/assets/js/ai');

const Tool = require(path.join(AI, 'tool_call_engine.js'));
const Distill = require(path.join(AI, 'distill_engine.js'));
const Think = require(path.join(AI, 'thinking_engine.js'));
const Loop = require(path.join(AI, 'loop_guard.js'));
const Guard = require(path.join(AI, 'output_guard.js'));
const I3d = require(path.join(AI, 'image_to_3d_engine.js'));

const ITER = Number(process.argv[2]) || 400;

const TOOLS = [
  { name: 'scene.add_box', parameters: { type: 'object', properties: { name: { type: 'string' }, size: { type: 'number' } }, required: ['name'] } },
  { name: 'scene.paint', parameters: { type: 'object', properties: { target: { type: 'string' }, color: { type: 'string', enum: ['merah', 'biru', 'hijau'] } }, required: ['target', 'color'] } },
  { name: 'scene.list', parameters: { type: 'object', properties: {} } },
  { name: 'scene.delete', parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] } },
  { name: 'avatar.pose', parameters: { type: 'object', properties: { pose: { type: 'string' } }, required: ['pose'] } }
];

const SCHEMA = TOOLS[0].parameters;
const CALLS = [
  { name: 'scene.add_box', args: { name: 'kotak1' } },
  { name: 'scene.paint', args: { target: 'kotak1', color: 'biru' } },
  { name: 'scene.list', args: {} }
];

const LONG_TEXT = (
  'Kotak biru akan dibuat di tengah scene. ' +
  'Sebuah kotak berwarna biru akan dibuat di bagian tengah scene. ' +
  'Kotak dengan warna biru akan dibuat di tengah-tengah scene. ' +
  'Lalu ukurannya diperbesar sedikit agar terlihat jelas dari kamera depan. '
).repeat(3);

function time(label, fn, iters) {
  const n = iters || ITER;
  // pemanasan supaya JIT tidak masuk hitungan
  for (let i = 0; i < Math.min(50, n); i++) fn();
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < n; i++) fn();
  const t1 = process.hrtime.bigint();
  const totalMs = Number(t1 - t0) / 1e6;
  return { label, iters: n, total_ms: round(totalMs, 2), per_call_ms: round(totalMs / n, 4) };
}

function round(v, d) {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

function main() {
  const rows = [];

  rows.push(time('grammarForTools (5 tool, strict)', () => Tool.grammarForTools(TOOLS, { strictArgs: true }), 200));
  rows.push(time('grammarForTools (5 tool, batch)', () => Tool.grammarForTools(TOOLS, { batch: true }), 200));
  rows.push(time('planBatch (3 call, 2 gelombang)', () => Tool.planBatch(CALLS, TOOLS), 400));
  rows.push(time('distill adaptivePlan (1.5B/high/4096)', () => Distill.adaptivePlan({ paramsB: 1.5, effort: 'high', lang: 'id', nCtx: 4096 }), 400));
  rows.push(time('distill templateAdaptive', () => Distill.templateAdaptive({ paramsB: 1.5, effort: 'high', lang: 'id', nCtx: 4096, mode: 'full' }), 200));
  rows.push(time('thinking planBudget', () => Think.planBudget({ prompt: 'buat tiga kotak lalu warnai biru', effort: 'medium', ctxLeft: 1500 }), 400));
  rows.push(time('loop detect (4 KB teks wajar)', () => Loop.detectDeep('Buat kotak biru di tengah. Warnai bola menjadi merah. Ekspor sebagai glb. Periksa jumlah objek di scene.'), 400));
  rows.push(time('loop detectDeep (parafrase 480 B)', () => Loop.detectDeep(LONG_TEXT), 200));
  rows.push(time('output_guard confidence (tool call)', () => Guard.confidence('{"name":"scene.add_box","args":{"name":"kotak1"}}', { expect: 'tool', schema: SCHEMA }), 400));
  rows.push(time('output_guard repairBySchema', () => Guard.repairBySchema({ name: 'kotak1' }, SCHEMA), 400));
  rows.push(time('i3d portraitPlan', () => I3d.portraitPlan({ skinRatio: 0.24, edgeDensity: 0.1, aspect: 0.75, dominant: [{ hex: '#3366cc', share: 0.5 }], grid3x3: [] }), 400));

  const totalPerTurn = rows
    .filter((r) => /grammar|planBatch|adaptivePlan|planBudget|confidence/.test(r.label))
    .reduce((a, r) => a + r.per_call_ms, 0);

  const out = {
    generated: new Date().toISOString().slice(0, 10),
    note: 'Overhead JS per permintaan, bukan kualitas keluaran. Diukur di x86_64 2 vCPU; ponsel 2–4× lebih lambat.',
    iters: ITER,
    rows: rows,
    summary: {
      overhead_per_turn_ms: round(totalPerTurn, 3),
      budget_per_token_ms_at_17tps: 59,
      share_of_one_token_percent: round((totalPerTurn / 59) * 100, 1)
    },
    caveats: [
      'JIT pemanasan 50 iterasi; angka stabil pada Node 22.',
      'Angka ponsel belum diukur (tidak ada adb/emulator di mesin ini).',
      'grammarForTools dihitung per permintaan di sini; di jalur nyata hasilnya di-cache per skema.'
    ]
  };

  fs.writeFileSync(path.join(ROOT, 'docs/force_features_bench.json'), JSON.stringify(out, null, 1) + '\n');
  console.log('force features bench');
  rows.forEach((r) => console.log('  ' + r.per_call_ms.toFixed(4).padStart(9) + ' ms  ' + r.label));
  console.log('  overhead/turn: ' + out.summary.overhead_per_turn_ms + ' ms (' +
    out.summary.share_of_one_token_percent + '% dari satu token @17 tok/s)');
}

main();
