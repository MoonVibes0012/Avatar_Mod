/* ===== VTuber Forge — tests/run_all.js =====
 * Menjalankan seluruh rangkaian uji dan mencetak ringkasan yang bisa dibaca
 * agen (dan CI): satu baris per berkas, exit code 1 bila ada yang gagal.
 *
 *   node tests/run_all.js            # semua
 *   node tests/run_all.js engine     # hanya nama yang mengandung "engine"
 */
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = __dirname;
const filter = (process.argv[2] || '').toLowerCase();

const files = fs
  .readdirSync(dir)
  .filter((f) => f.startsWith('test_') && f.endsWith('.js'))
  .filter((f) => !filter || f.toLowerCase().includes(filter))
  .sort();

if (!files.length) {
  console.error('Tidak ada berkas uji yang cocok dengan filter: ' + filter);
  process.exit(2);
}

const results = [];
let failed = 0;

for (const file of files) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [path.join(dir, file)], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { VTF_TEST: '1' }),
    timeout: 120000
  });
  const ms = Date.now() - started;
  const ok = res.status === 0;
  if (!ok) failed++;
  results.push({ file, ok, ms, out: (res.stdout || '') + (res.stderr || '') });

  const marks = (res.stdout || '').match(/✓/g);
  const count = marks ? marks.length : 0;
  console.log(
    (ok ? '✅' : '❌') + ' ' + file.padEnd(34) + String(ms).padStart(6) + ' ms' +
    (ok ? (count ? '  (' + count + ' assertion)' : '') : '')
  );
  if (!ok) {
    const tail = (res.stdout || '').trim().split('\n').slice(-14).join('\n');
    const err = (res.stderr || '').trim().split('\n').slice(-14).join('\n');
    if (tail) console.log(indent(tail));
    if (err) console.log(indent(err));
  }
}

function indent(t) {
  return t.split('\n').map((l) => '   │ ' + l).join('\n');
}

const total = results.length;
const passed = total - failed;
console.log('\n' + '─'.repeat(56));
console.log(`Ringkasan: ${passed}/${total} berkas uji lulus` + (failed ? `, ${failed} gagal` : ''));
console.log('─'.repeat(56));

if (failed) {
  console.log('\nBerkas gagal: ' + results.filter((r) => !r.ok).map((r) => r.file).join(', '));
  process.exit(1);
}
process.exit(0);
