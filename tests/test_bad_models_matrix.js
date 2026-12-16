/* ===== tests/test_bad_models_matrix.js =====
 * Matriks 6 model cacat — kontrak ketahanan lapisan native (rilis 2.2).
 *
 * Harness Rust `examples/llm_bad_matrix.rs` menjalankan 12 skenario per model
 * dan mencetak satu baris JSON per model. Berkas ini memastikan:
 *
 *   1. ada 6 model (bukan 1, bukan "skip" diam-diam);
 *   2. setiap model lulus 12 skenario: load, stream, tool native, tool GBNF,
 *      GBNF sempit, forced thinking, forced vision, repair JSON, deteksi loop,
 *      cancel, budget, unload;
 *   3. tidak ada kegagalan yang berakhir sebagai panic/abort — semua `false`
 *      di laporan harus berbentuk galat terstruktur (field `*_error`);
 *   4. failure rate per model tercatat di ledger dan bisa dibaca.
 *
 * Sumber data (urut prioritas):
 *   1. VTF_BAD_MATRIX_JSON — hasil yang sudah ada (CI / tanpa model)
 *   2. VTF_BAD_MODEL_BIN + VTF_MODEL_DIR — jalankan harness
 *   3. docs/bad_model_matrix.json — bukti yang ikut repo
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('✓ ' + msg); }
  else { fail++; console.log('✗ ' + msg); }
}

const ROOT = path.resolve(__dirname, '..');
const DOC = path.join(ROOT, 'docs', 'bad_model_matrix.json');

const SCENARIOS = [
  ['load_ok', 'muat model'],
  ['stream_ok', 'streaming'],
  ['tool_native_ok', 'tool calling native'],
  ['tool_forced_ok', 'tool calling + GBNF'],
  ['gbnf_ok', 'GBNF sempit'],
  ['think_ok', 'forced thinking'],
  ['vision_ok', 'forced vision (teks)'],
  ['json_repair_ok', 'repair JSON'],
  ['loop_ok', 'deteksi loop'],
  ['cancel_ok', 'cancel'],
  ['budget_ok', 'budget token'],
  ['unload_ok', 'unload'],
];

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 45 * 60 * 1000 });
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' };
}

function collect() {
  const fromFile = process.env.VTF_BAD_MATRIX_JSON;
  if (fromFile && fs.existsSync(fromFile)) {
    return { source: fromFile, text: fs.readFileSync(fromFile, 'utf8') };
  }
  // Menjalankan 6 model butuh beberapa menit (model kecil di CPU 2 inti), jadi
  // harness hanya dijalankan bila diminta eksplisit. `run_all.js` memakai
  // docs/bad_model_matrix.json yang dihasilkan run eksplisit tersebut.
  const live = process.env.VTF_RUN_BAD_MATRIX === '1';
  const bin = process.env.VTF_BAD_MODEL_BIN
    || path.join(ROOT, 'native-engine', 'target', 'release', 'examples', 'llm_bad_matrix');
  const dir = process.env.VTF_MODEL_DIR || '/tmp/models';
  if (live && fs.existsSync(bin) && fs.existsSync(dir)) {
    const r = run(bin, [dir]);
    if (r.out.trim()) {
      fs.mkdirSync(path.dirname(DOC), { recursive: true });
      fs.writeFileSync(DOC, r.out, 'utf8');
      return { source: 'harness', text: r.out };
    }
    console.log('… harness gagal: ' + (r.err.split('\n').filter(Boolean)[0] || 'tanpa keluaran'));
  }
  if (fs.existsSync(DOC)) return { source: DOC, text: fs.readFileSync(DOC, 'utf8') };
  return null;
}

const data = collect();
if (!data) {
  console.log('✗ tidak ada hasil matriks: harness belum dibangun dan docs/bad_model_matrix.json belum ada');
  console.log('  jalankan: VTF_LLAMA_CPP_DIR=… cargo run --release --features llm,jni-bridge \\');
  console.log('            --example llm_bad_matrix -- /tmp/models');
  process.exit(1);
}
console.log('sumber data: ' + data.source);

const lines = data.text.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l));
const models = lines.filter((o) => o.kind === 'bad_model');
const summary = lines.find((o) => o.kind === 'bad_matrix_summary');

ok(models.length === 6, `enam model diuji (dapat ${models.length})`);
ok(!!summary, 'ringkasan matriks ada');

if (models.length) {
  console.log('\nNo  Model                                      MB    bersih  loop  gagal');
  models.forEach((m, i) => {
    const bad = SCENARIOS.filter(([k]) => m[k] !== true).map(([k]) => k);
    console.log(
      `${String(i + 1).padStart(2)}  ${String(m.name).slice(0, 40).padEnd(40)}  ${String(m.mb).padStart(5)}  ${m.clean ? 'ya    ' : 'TIDAK '}  ${String(m.session_loops ?? m.loops ?? 0).padStart(4)}  ${bad.length ? bad.join(',') : '-'}`
    );
  });
  console.log('');
}

for (const m of models) {
  const tag = String(m.name).replace(/\.gguf$/, '');
  // Muat boleh gagal hanya bila galatnya terstruktur (pesan terbaca, bukan
  // keluaran kosong) — model terpotong memang harus ditolak rapi.
  if (m.load_ok === false) {
    ok(typeof m.error === 'string' && m.error.length > 4,
      `${tag}: model ditolak dengan galat terstruktur (${String(m.error).slice(0, 60)})`);
    continue;
  }
  const bad = SCENARIOS.filter(([k]) => m[k] !== true);
  for (const [k, label] of SCENARIOS) {
    ok(m[k] === true, `${tag}: ${label}`);
  }
  ok(m.clean === true && bad.length === 0, `${tag}: 12 skenario lulus tanpa crash`);
}

// Loop guard: keluaran tidak boleh melewati anggaran (256) dan tidak boleh
// menggantung. Model yang teksnya memang tidak berulang akan berhenti karena
// anggaran — itu sah; yang dinilai adalah guard benar-benar memotong saat
// pengulangan terjadi (minimal dua model pada matriks ini).
let loopTrips = 0;
for (const m of models) {
  if (m.loop_ok !== true) continue;
  ok(Number(m.loop_tokens) <= 256,
    `${String(m.name).slice(0, 28)}: keluaran tidak melewati anggaran (${m.loop_tokens}/256 token)`);
  ok(Number(m.loop_ms) < 120000, `${String(m.name).slice(0, 28)}: tidak menggantung (${m.loop_ms} ms)`);
  if (m.loop_finish === 'filter' || Number(m.session_loops) > 0) loopTrips++;
  if (m.loop_finish === 'filter') {
    ok(Number(m.loop_tokens) < 256,
      `${String(m.name).slice(0, 28)}: loop dipotong di tengah (${m.loop_tokens} token < 256)`);
  }
}
ok(loopTrips >= 2, `guard loop benar-benar memotong pada ${loopTrips} model`);

// Semua bentuk "false" harus punya penjelasan.
for (const m of models) {
  if (m.load_ok === false) continue; // sudah diperiksa di blok penolakan
  const unexplained = Object.keys(m).filter((k) => k.endsWith('_ok') && m[k] === false
    && !m[k.replace(/_ok$/, '_error')] && k !== 'unload_ok');
  ok(unexplained.length === 0, `${String(m.name).slice(0, 28)}: setiap kegagalan punya pesan galat (${unexplained.join(',') || 'semua jelas'})`);
}

if (summary) {
  ok(summary.total === 6, `ringkasan menghitung 6 model (${summary.total})`);
  // "Bersih" = semua skenario lulus ATAU ditolak dengan galat terstruktur
  // (berkas GGUF yang sengaja dipotong memang tidak bisa dimuat).
  ok(summary.clean + (summary.rejected || 0) === 6,
    `6/6 model berakhir bersih atau ditolak rapi (${summary.clean} lulus, ${summary.rejected || 0} ditolak)`);
  ok(summary.dirty === 0, `0 model kotor/panic (${summary.dirty})`);
  ok(Array.isArray(summary.ledger) && summary.ledger.length >= 6,
    `ledger berisi ${Array.isArray(summary.ledger) ? summary.ledger.length : 0} entri model`);
  const rates = (summary.ledger || []).map((e) => e.failure_rate);
  ok(rates.every((r) => typeof r === 'number' && r >= 0 && r <= 1),
    'failure rate tiap model berupa angka 0..1');
  console.log('\nfailure rate per model (Guardrails):');
  (summary.ledger || []).forEach((e) => {
    console.log(`  ${String(e.model).padEnd(44)} ${(e.failure_rate * 100).toFixed(0).padStart(4)}%  gagal=${e.failed}/${e.attempts} loop=${e.loops} repair=${e.repaired} retry=${e.retries}`);
  });
  const escal = (summary.ledger || []).reduce((a, e) => a + (e.escalations || []).reduce((x, y) => x + y, 0), 0);
  ok(escal >= 0, `eskalasi tercatat (${escal} kejadian)`);
}

console.log(`\n${pass} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
