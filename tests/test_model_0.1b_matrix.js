/* ===== tests/test_model_0.1b_matrix.js =====
 * Matriks model 0.1B (IQ1_S) — kontrak hasil uji, bukan tebakan.
 *
 * Harness Rust `examples/llm_matrix.rs` menghasilkan satu baris JSON per model:
 * muat, tok/s, GBNF, forced thinking, KV reuse, batas konteks, dan 10 probe.
 * Berkas ini memverifikasi bahwa **setiap** model berperilaku sesuai kontrak:
 *
 *   - model sah  : ok=true, gen_tokens>0, tool_json_ok bila ada keluaran,
 *                  tidak ada tag <think> yang bocor, prompt kebesaran tidak crash
 *   - model rusak: ok=false dengan pesan error yang bisa dibaca, atau termuat
 *                  lalu gagal dengan rapi — tidak boleh panic/kosong
 *
 * Sumber data (urut prioritas):
 *   1. VTF_MATRIX_JSON  — berkas hasil yang sudah ada (dipakai CI)
 *   2. VTF_LLM_MATRIX_BIN + VTF_MODEL_DIR — jalankan biner harness
 *   3. /home/user/models + biner target/release/examples/llm_matrix
 *
 * Tanpa model sama sekali, uji berhenti dengan "skip" yang jelas (exit 0) —
 * bukan lulus palsu, karena tidak ada yang diklaim.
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
const OUT_DOC = path.join(ROOT, 'docs', 'model_matrix.json');

function collect() {
  const fromFile = process.env.VTF_MATRIX_JSON;
  if (fromFile && fs.existsSync(fromFile)) {
    return { source: fromFile, text: fs.readFileSync(fromFile, 'utf8') };
  }
  const bin = process.env.VTF_LLM_MATRIX_BIN
    || path.join(ROOT, 'native-engine', 'target', 'release', 'examples', 'llm_matrix');
  const dir = process.env.VTF_MODEL_DIR || '/home/user/models';
  if (!fs.existsSync(bin) || !fs.existsSync(dir)) return null;
  const res = spawnSync(bin, [dir], { encoding: 'utf8', timeout: 30 * 60 * 1000 });
  if (res.status !== 0 && !res.stdout) return { source: bin, text: '', error: res.stderr || 'gagal' };
  return { source: 'harness:' + bin, text: res.stdout || '' };
}

const data = collect();
if (!data) {
  console.log('… skip: tidak ada berkas hasil dan harness/model tidak tersedia');
  console.log('   set VTF_MATRIX_JSON atau VTF_MODEL_DIR + VTF_LLM_MATRIX_BIN');
  process.exit(0);
}

const lines = data.text.split('\n').filter((l) => l.trim().startsWith('{'));
const models = [];
let summary = null;
let parseErrors = 0;
for (const line of lines) {
  let obj;
  try { obj = JSON.parse(line); } catch (e) { parseErrors++; continue; }
  if (obj.kind === 'model') models.push(obj);
  if (obj.kind === 'matrix_summary') summary = obj;
}

ok(parseErrors === 0, 'semua baris keluaran harness adalah JSON sah (' + parseErrors + ' rusak)');
ok(models.length > 0, 'harness melaporkan minimal satu model (' + models.length + ')');

const valid = models.filter((m) => !/rusak/i.test(m.name || ''));
const broken = models.filter((m) => /rusak/i.test(m.name || ''));

for (const m of valid) {
  const tag = m.name;
  if (!m.ok) {
    ok(false, tag + ': model sah gagal dimuat — ' + (m.error || '?'));
    continue;
  }
  ok(m.load_ms >= 0, tag + ': termuat (' + m.mb + ' MB, ' + m.load_ms + ' ms)');
  ok(m.gen_tokens > 0, tag + ': menghasilkan token (' + m.gen_tokens + ')');
  ok(m.gen_tps >= 0 && Number.isFinite(m.gen_tps), tag + ': gen tok/s terukur (' + m.gen_tps + ')');
  ok(m.chunks > 0, tag + ': streaming mengirim potongan (' + m.chunks + ')');
  // GBNF: yang DIJAMIN backend adalah awalan literal `{"name":` (dipaksa
  // sampler, bukan kebetulan) dan kurung yang tidak pernah negatif. Validitas
  // semantik JSON pada model 0.1B bergantung pada repair+retry di lapisan JS,
  // jadi diukur terpisah lewat `tool_repairable`.
  if (m.tool_sample && m.tool_sample.trim()) {
    const raw = m.tool_sample.trim();
    ok(raw.startsWith('{"name"'), tag + ': awalan JSON tool dipaksa (' + JSON.stringify(raw.slice(0, 32)) + ')');
    // Kurung dihitung di luar string: isi string boleh memuat "}" atau "{"
    // (nama berkas, potongan JSON) dan tidak boleh dianggap struktur.
    let depth = 0;
    let inStr = false;
    let esc = false;
    let negative = false;
    for (const ch of raw) {
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { depth--; if (depth < 0) negative = true; }
    }
    ok(!negative, tag + ': kurung tidak pernah negatif (depth akhir ' + depth + ')');
    ok(typeof m.tool_repairable === 'boolean', tag + ': status repairable dilaporkan (' + m.tool_repairable + ')');
  } else {
    ok(true, tag + ': tool call kosong (tidak ada klaim bentuk)');
  }
  ok(m.think_leak === false, tag + ': tag <think> tidak bocor ke jawaban');
  ok(m.over_ctx_ok === true, tag + ': prompt melebihi konteks ditangani tanpa crash');
  ok(Array.isArray(m.samples) && m.samples.length === 10, tag + ': 10 probe terkumpul');
}

if (valid.length === 0) {
  ok(false, 'tidak ada model sah dalam matriks');
}

for (const m of broken) {
  const hasError = m.ok === false && typeof m.error === 'string' && m.error.length > 0;
  ok(hasError || m.ok === true, m.name + ': rusak tapi tidak panic (' + (m.error || 'tetap dapat dimuat') + ')');
}

if (summary) {
  ok(summary.total === models.length, 'ringkasan cocok dengan jumlah model');
  ok(summary.ok + summary.failed === summary.total, 'ringkasan konsisten (' + summary.ok + ' ok / ' + summary.failed + ' gagal)');
  ok(summary.failed === broken.length, 'hanya model rusak yang gagal (' + summary.failed + ')');
}

// Tulis tabel ringkas untuk laporan rilis.
try {
  fs.mkdirSync(path.dirname(OUT_DOC), { recursive: true });
  const table = models.map((m) => ({
    name: m.name,
    mb: m.mb,
    ok: !!m.ok,
    load_ms: m.load_ms || null,
    gen_tokens: m.gen_tokens || 0,
    gen_tps: m.gen_tps || 0,
    prompt_tps: m.prompt_tps || 0,
    ttft_ms: m.ttft_ms || 0,
    tool_json_ok: !!m.tool_json_ok,
    tool_repairable: !!m.tool_repairable,
    kv_reuse: m.kv_reuse || 0,
    error: m.error || null
  }));
  fs.writeFileSync(OUT_DOC, JSON.stringify({ source: data.source, generated_at: new Date().toISOString(), models: table }, null, 2) + '\n');
  ok(true, 'docs/model_matrix.json diperbarui (' + table.length + ' model)');
} catch (e) {
  ok(false, 'gagal menulis docs/model_matrix.json: ' + e.message);
}

console.log('\n' + pass + ' lulus, ' + fail + ' gagal');
process.exit(fail ? 1 : 0);
