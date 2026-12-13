/* ===== VTuber Forge — tests/test_ui_contract.js =====
 * Uji kontrak statis: hal-hal yang tidak terlihat oleh unit test engine tapi
 * sering merusak aplikasi saat dijalankan di WebView.
 *
 * Yang dijaga:
 *  1. Semua <script src> / <link href> di app.html benar-benar ada (dulu
 *     create_flyout.js & ai_models_ui.js 404 tanpa ketahuan).
 *  2. Tidak ada alert() liar di kode aplikasi (WebView tidak menampilkannya).
 *  3. Target sentuh 44px dan long-press 320ms tertulis di kode.
 *  4. Tool MCP penting terdaftar: palette.run, ai.models, scene.batch_execute,
 *     engine.evaluate.
 *  5. Versi dokumen tunggal vtf-engine/2 (tidak ada skema simpan ganda).
 *  6. Modul LLM native lengkap dan simbol JNI cocok dengan nama kelas Kotlin.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'app/src/main/assets');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

let checks = 0;
function check(name, fn) {
  fn();
  checks++;
  console.log('  ✓ ' + name);
}

console.log('UI contract');

check('setiap script & stylesheet di app.html ada di disk', () => {
  const html = fs.readFileSync(path.join(ASSETS, 'app.html'), 'utf8');
  const refs = [];
  const scriptRe = /<script[^>]+src="([^"]+)"/g;
  const linkRe = /<link[^>]+href="([^"]+)"/g;
  let m;
  while ((m = scriptRe.exec(html))) refs.push(m[1]);
  while ((m = linkRe.exec(html))) refs.push(m[1]);
  const missing = refs.filter(
    (r) => !/^(https?:|data:|blob:)/.test(r) && !fs.existsSync(path.join(ASSETS, r))
  );
  assert.deepStrictEqual(missing, [], 'aset hilang: ' + missing.join(', '));
  assert.ok(refs.includes('js/ui/ai_models_ui.js'), 'panel AI lokal belum dimuat');
  assert.ok(refs.includes('js/ui/create_flyout.js'), 'flyout primitif belum dimuat');
  assert.ok(refs.includes('js/engine/boot.js'), 'engine boot belum dimuat');
});

check('tidak ada alert() di kode aplikasi (vendor dikecualikan)', () => {
  const jsDir = path.join(ASSETS, 'js');
  const offenders = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) { walk(full); continue; }
      if (!name.endsWith('.js')) continue;
      // face_mesh.js adalah bundel vendor MediaPipe, bukan kode kita.
      if (name === 'face_mesh.js') continue;
      const src = fs.readFileSync(full, 'utf8');
      const re = /(?<![.\w])alert\s*\(/g;
      let hit;
      while ((hit = re.exec(src))) {
        offenders.push(path.relative(ROOT, full) + ':' + src.slice(0, hit.index).split('\n').length);
      }
    }
  })(jsDir);
  assert.deepStrictEqual(offenders, [], 'alert() tersisa: ' + offenders.join(', '));
});

check('notifikasi in-app tersedia sebelum skrip lain', () => {
  const html = read('app/src/main/assets/app.html');
  assert.ok(html.includes('window.vtfNotify'), 'vtfNotify tidak didefinisikan');
  assert.ok(html.indexOf('window.vtfNotify') < html.indexOf('js/engine/boot.js'), 'polyfill harus lebih awal');
});

check('target sentuh 44px dan long-press 320ms', () => {
  const css = read('app/src/main/assets/css/style.css');
  assert.ok(/--vtf-touch:\s*44px/.test(css), 'variabel --vtf-touch 44px hilang');
  const flyout = read('app/src/main/assets/js/ui/create_flyout.js');
  assert.ok(/320/.test(flyout), 'durasi long-press 320ms tidak ditemukan');
  assert.ok(/LONG_PRESS_MS\s*=\s*320/.test(flyout), 'konstanta LONG_PRESS_MS harus eksplisit');
});

check('flyout memakai visualViewport agar tidak keluar layar', () => {
  const flyout = read('app/src/main/assets/js/ui/create_flyout.js');
  assert.ok(/visualViewport/.test(flyout), 'clamp visualViewport tidak ada');
});

check('tool MCP inti terdaftar', () => {
  const mcp = read('app/src/main/assets/js/ai/mcp.js');
  ['palette.run', 'ai.models', 'ui.panel'].forEach((name) => {
    assert.ok(mcp.includes("'" + name + "'"), 'tool MCP hilang: ' + name);
  });
  const server = read('tools/vtf-engine/src/mcp_server.js');
  ['engine.evaluate', 'scene.batch_execute', 'palette.run'].forEach((name) => {
    assert.ok(server.includes("'" + name + "'"), 'tool MCP server hilang: ' + name);
  });
});

check('hanya satu skema simpan: vtf-engine/2', () => {
  const schema = read('app/src/main/assets/js/engine/core/schema.js');
  assert.ok(schema.includes("vtf-engine/2"), 'versi dokumen harus vtf-engine/2');
  const history = read('app/src/main/assets/js/io/history.js');
  assert.ok(!/SCHEMA_VERSION\s*=\s*2\b/.test(history) || history.includes('VtfSave'), 'history masih menyimpan format sendiri');
  assert.ok(history.includes('VtfEngine'), 'history harus lewat engine');
});

check('modul LLM Rust lengkap dan fitur benar', () => {
  ['budget.rs', 'core.rs', 'model_file.rs', 'stub_backend.rs', 'llama_backend.rs', 'jni_bridge.rs', 'mod.rs']
    .forEach((f) => assert.ok(exists('native-engine/src/llm/' + f), 'modul hilang: ' + f));
  const cargo = read('native-engine/Cargo.toml');
  assert.ok(/^llm = \[\]/m.test(cargo), 'fitur llm tidak terdaftar');
  assert.ok(/jni-bridge/.test(cargo), 'fitur jni-bridge tidak terdaftar');
  assert.ok(exists('native-engine/build.rs'), 'build.rs untuk shim llama.cpp hilang');
});

check('simbol JNI cocok dengan kelas Kotlin', () => {
  const kotlin = read('app/src/main/java/com/onisonge/vtuberforge/LocalLlmBridge.kt');
  assert.ok(kotlin.includes('external fun nativeRequest'), 'nativeRequest tidak dideklarasikan');
  const rs = read('native-engine/src/llm/jni_bridge.rs');
  assert.ok(
    rs.includes('Java_com_onisonge_vtuberforge_LocalLlmBridge_nativeRequest'),
    'nama simbol JNI tidak cocok dengan package/kelas'
  );
  assert.ok(/System\.loadLibrary\("playcanvas_mali_gles3"\)/.test(kotlin), 'nama pustaka tidak cocok dengan Cargo [lib] name');
});

check('dokumentasi wajib ada', () => {
  ['README.md', 'AGENTS_GUIDE.md', 'CHANGELOG.md'].forEach((f) => assert.ok(exists(f), f + ' belum ada'));
  const guide = read('AGENTS_GUIDE.md');
  assert.ok(/jebakan/i.test(guide), 'AGENTS_GUIDE harus memuat daftar jebakan');
  const changelog = read('CHANGELOG.md');
  assert.ok(/2\.0\.0/.test(changelog), 'CHANGELOG belum mencatat versi 2.0.0');
});

check('CLI geo check bersih dan stdout murni JSON', () => {
  const { spawnSync } = require('child_process');
  const res = spawnSync(process.execPath, [path.join(ROOT, 'tools/vtf-engine/src/cli.js'), 'geo', 'check', '--json'], {
    encoding: 'utf8'
  });
  assert.strictEqual(res.status, 0, 'CLI keluar dengan status ' + res.status + ': ' + res.stderr);
  const data = JSON.parse(res.stdout); // akan melempar bila ada diagnostik bocor ke stdout
  assert.strictEqual(data.failed, 0, 'ada primitif tidak valid: ' + JSON.stringify(data.rows.filter((r) => !r.ok)));
  assert.strictEqual(data.windingFixed, 0, 'masih ada winding yang diperbaiki otomatis');
  assert.ok(data.checked >= 10, 'jumlah primitif yang diperiksa kurang');
});

check('chat memakai visualViewport (keyboard tidak mendorong keluar layar)', () => {
  const chat = read('app/src/main/assets/js/ai/chat_popup.js');
  assert.ok(/visualViewport/.test(chat), 'clamp visualViewport hilang dari chat');
  assert.ok(/addEventListener\('resize'/.test(chat), 're-clamp saat viewport berubah tidak ada');
});

check('geometri punya primitif baru', () => {
  const geo = read('app/src/main/assets/js/engine/core/geometry.js');
  ['cone', 'torus', 'plane'].forEach((k) => {
    assert.ok(new RegExp('\\b' + k + '\\s*:').test(geo), 'primitif hilang: ' + k);
  });
  assert.ok(/MAX_VERTICES/.test(geo) && /MAX_SEG/.test(geo) && /MAX_RING/.test(geo), 'batas build tidak ada');
});

console.log('\nUI contract: ' + checks + ' pemeriksaan lulus.');
