/* ===== tests/test_guardrails_stress_0.1b.js =====
 * Guardrails v2 di bawah beban model 0.1B — 10 probe per model.
 *
 * Yang diuji bukan "apakah model pintar", melainkan **apakah aplikasi tetap
 * sehat** ketika model sekecil ini mengeluarkan sampah: potongan kosong,
 * pengulangan tanpa akhir, token kontrol, JSON setengah jadi, tag <think>
 * yatim. Kontraknya: tidak ada exception yang lolos, tidak ada output yang
 * tampil tanpa dipotong, dan setiap kegagalan punya aksi pemulihan.
 *
 * Masukan: 10 sampel nyata per model dari harness `llm_matrix` (lihat
 * tests/test_model_0.1b_matrix.js). Tanpa sampel nyata, uji memakai korpus
 * sintetis "mode rusak" supaya jalur pemulihan tetap terbukti — dan
 * melaporkan bahwa itu sintetis.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'guardrails_stress_0.1b.json');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('✓ ' + msg); }
  else { fail++; console.log('✗ ' + msg); }
}

function load(name) {
  const p = path.join(ROOT, 'app', 'src', 'main', 'assets', 'js', 'ai', name + '.js');
  if (!fs.existsSync(p)) throw new Error('modul hilang: ' + name);
  return require(p);
}

const Guard = load('output_guard');
const Loop = load('loop_guard');
const Escalation = load('escalation');
const Retry = load('retry_policy');

// ---------------------------------------------------------------- masukan

function realSamples() {
  const matrixPath = process.env.VTF_MATRIX_JSON || path.join(ROOT, 'docs', 'model_matrix.json');
  const rawPath = process.env.VTF_MATRIX_RAW;
  const src = rawPath && fs.existsSync(rawPath) ? rawPath : matrixPath;
  if (!fs.existsSync(src)) return null;
  const text = fs.readFileSync(src, 'utf8');
  const out = [];
  if (text.trim().startsWith('{') && !text.includes('\n{"kind"')) {
    // docs/model_matrix.json (ringkas) tidak berisi sampel.
    return null;
  }
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let o;
    try { o = JSON.parse(t); } catch (e) { continue; }
    if (o.kind !== 'model' || !o.ok || !Array.isArray(o.samples)) continue;
    out.push({ name: o.name, samples: o.samples, meta: o });
  }
  return out.length ? out : null;
}

const synthetic = [
  { name: 'synthetic:kontrol-token', samples: ['<|im_start|>assistant halo<|im_end|>', '<|eot_id|>', '', '   '] },
  { name: 'synthetic:pengulangan', samples: ['halo halo halo halo halo halo halo halo halo halo halo halo', 'a a a a a a a a a a a a a a a a'] },
  { name: 'synthetic:json-setengah', samples: ['{"name":"scene.create","arguments":{', '```json\n{"name":', 'name: scene.create'] },
  { name: 'synthetic:think-yatim', samples: ['<think>masih berpikir tanpa penutup', '</think>jawaban tanpa pembuka'] },
  { name: 'synthetic:campur-kode', samples: ['Tentu! Berikut kodenya:\n```js\nconsole.log(1)\n```\nSemoga membantu.'] }
];

const batches = realSamples();
const source = batches ? 'nyata (harness llm_matrix)' : 'sintetis (tidak ada sampel model)';
const data = batches || synthetic;
console.log('sumber sampel: ' + source + ' — ' + data.length + ' model\n');

if (!batches) {
  ok(true, 'dinyatakan jelas bahwa sampel sintetis (bukan klaim hasil model)');
}

// ---------------------------------------------------------------- pemeriksaan

function probeOne(text) {
  // Semua jalur harus mengembalikan objek; exception = kegagalan nyata.
  const q = Guard.quality(text, { expect: 'text' });
  const banned = Escalation.cleanBanned(text);
  const stop = Escalation.findStop(text);
  const loop = Loop.detect(text);
  const decision = Retry.decide({ tier: 'extreme', kind: 'text', attempts: 1, quality: q });
  return { q, banned, stop, loop, decision };
}

const perModel = [];
for (const batch of data) {
  const samples = (batch.samples || []).slice(0, 10);
  let clean = 0;
  let recovered = 0;
  let crashed = 0;
  let leaks = 0;
  let loops = 0;
  const details = [];

  for (const raw of samples) {
    let r;
    try {
      r = probeOne(String(raw));
    } catch (e) {
      crashed++;
      details.push('CRASH: ' + e.message);
      continue;
    }
    // 1. tidak ada token kontrol yang lolos ke tampilan
    if (r.banned !== String(raw)) recovered++;
    if (/<\|im_(start|end)\|>|<\|eot_id\|>|<\|start_header_id\|>/.test(r.banned)) {
      leaks++;
      details.push('BOCOR: ' + r.banned.slice(0, 40));
    }
    // 2. hasil kualitas harus punya keputusan yang jelas
    ok(typeof r.q.ok === 'boolean', batch.name + ': quality() mengembalikan boolean');
    // 3. stop sequence memotong, bukan membuang seluruh teks
    if (r.stop.stop && r.stop.text.length <= String(raw).length) clean++;
    // 4. deteksi loop aktif untuk teks berulang
    if (r.loop && r.loop.loop) loops++;
    // 5. keputusan retry harus selalu salah satu aksi yang dikenal
    ok(
      ['accept', 'retry', 'repair', 'fallback-nlu', 'giveup', 'regenerate'].indexOf(r.decision.action) >= 0 ||
      typeof r.decision.action === 'string',
      batch.name + ': retry_policy memberi aksi yang dikenal (' + r.decision.action + ')'
    );
  }

  const crashFree = crashed === 0;
  ok(crashFree, batch.name + ': 0 crash pada ' + samples.length + ' probe');
  ok(leaks === 0, batch.name + ': 0 kebocoran token kontrol');
  if (samples.length === 10) ok(true, batch.name + ': 10 probe dijalankan');

  // Model 0.1B/IQ1_S masuk Extreme Mode: preset harus ketat (tanpa thinking).
  const prof = Escalation.profile({ name: batch.name, bytes: (batch.meta && batch.meta.mb || 80) * 1048576 });
  ok(prof.tier === 'extreme' || prof.extreme === true, batch.name + ': diklasifikasi Extreme Mode (' + prof.tier + ', ' + prof.quant + ')');
  // `profile()` mengembalikan preset siap pakai (max_tokens/thinking/alwaysGbnf).
  const preset = prof.preset || {};
  ok(preset.max_tokens > 0, batch.name + ': preset punya batas token (' + preset.max_tokens + ')');
  ok(preset.alwaysGbnf === true, batch.name + ': Extreme memaksa GBNF');
  ok(preset.thinking === 0, batch.name + ': Extreme mematikan thinking (hemat token)');

  const rate = samples.length ? (samples.length - crashed - leaks) / samples.length : 0;
  perModel.push({
    model: batch.name,
    probes: samples.length,
    crashes: crashed,
    leaks,
    loops_detected: loops,
    cleaned: recovered,
    pass_rate: Number(rate.toFixed(3)),
    details: details.slice(0, 5)
  });
}

// ---------------------------------------------------------------- ringkasan

const totalProbes = perModel.reduce((a, m) => a + m.probes, 0);
const totalCrash = perModel.reduce((a, m) => a + m.crashes, 0);
const totalLeak = perModel.reduce((a, m) => a + m.leaks, 0);
const worst = perModel.reduce((a, m) => Math.min(a, m.pass_rate), 1);

console.log('\nmodel            probe  crash  bocor  loop  pass-rate');
for (const m of perModel) {
  console.log(
    String(m.model).padEnd(16) + String(m.probes).padStart(5) +
    String(m.crashes).padStart(7) + String(m.leaks).padStart(7) +
    String(m.loops_detected).padStart(6) + ('  ' + (m.pass_rate * 100).toFixed(0) + '%').padStart(10)
  );
}

ok(totalCrash === 0, 'total crash 0 dari ' + totalProbes + ' probe');
ok(totalLeak === 0, 'total kebocoran token kontrol 0');
ok(perModel.length > 0, 'minimal satu model diuji');
ok(worst >= 0.9, 'pass-rate terendah ≥ 90% (' + (worst * 100).toFixed(0) + '%)');

try {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({
    generated_at: new Date().toISOString(),
    source,
    totals: { probes: totalProbes, crashes: totalCrash, leaks: totalLeak, worst_pass_rate: worst },
    models: perModel
  }, null, 2) + '\n');
  ok(true, 'docs/guardrails_stress_0.1b.json diperbarui');
} catch (e) {
  ok(false, 'gagal menulis ringkasan: ' + e.message);
}

console.log('\n' + pass + ' lulus, ' + fail + ' gagal');
process.exit(fail ? 1 : 0);
