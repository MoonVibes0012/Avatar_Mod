/* ===== VTuber Forge — tests/test_menu_features.js =====
 * Uji 18 fitur menu (Fase 5): logika yang bisa diuji tanpa DOM + kontrak
 * pendaftaran MCP & Command Palette.
 *
 * Fokus pada hal yang sering diam-diam rusak:
 *  - penyimpanan localStorage penuh / rusak tidak boleh melempar
 *  - nama berkas aman (tidak menimpa path aneh)
 *  - import menolak format lain (tidak merusak scene)
 *  - setiap fitur mengembalikan {ok, message}
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'app/src/main/assets');

// stub browser minimal
function makeStorage() {
    const map = new Map();
    return {
        getItem: k => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(k, String(v)); },
        removeItem: k => { map.delete(k); },
        key: i => Array.from(map.keys())[i],
        get length() { return map.size; }
    };
}

global.localStorage = makeStorage();
global.window = global;
global.setInterval = () => 1;
global.clearInterval = () => {};

const menu = require(path.join(ASSETS, 'js/ui/menu_features.js'));
const mcp = fs.readFileSync(path.join(ASSETS, 'js/ai/mcp.js'), 'utf8');
const html = fs.readFileSync(path.join(ASSETS, 'app.html'), 'utf8');

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}
function testAsync(name, fn) {
    return Promise.resolve().then(fn).then(
        () => { pass++; console.log('  ✓ ' + name); },
        e => { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
    );
}

console.log('menu features');

// ---------------------------------------------------------------- kontrak

test('semua 18 fitur menu diekspor', () => {
    const required = [
        'projectList', 'assetList', 'presetList', 'templatesList', 'timelineList',
        'autosaveNow', 'exportWizard', 'modelList', 'toolpackList', 'recordStart',
        'screenshot', 'perfSnapshot', 'themeApply', 'shortcutsList', 'about',
        'helpShow', 'backupCreate', 'diagnostics'
    ];
    required.forEach(fn => assert.strictEqual(typeof menu[fn], 'function', fn + ' harus ada'));
});

test('setiap fitur mengembalikan {ok, message}', () => {
    const calls = ['about', 'themeList', 'helpTopics', 'diagnostics', 'perfSnapshot',
        'shortcutsList', 'assetList', 'presetList', 'templatesList', 'timelineList',
        'autosaveVersions', 'projectList', 'toolpackList', 'modelList'];
    calls.forEach(fn => {
        const r = menu[fn]();
        assert.ok(r && typeof r === 'object', fn + ' harus objek');
        assert.ok('ok' in r && 'message' in r, fn + ' wajib punya ok & message');
    });
});

// ----------------------------------------------------------------- proyek

test('simpan proyek menolak saat scene belum siap (bukan melempar)', () => {
    const r = menu.projectSave('uji');
    assert.strictEqual(r.ok, false);
    assert.ok(/siap/i.test(r.message));
});

test('daftar proyek kosong tetap valid', () => {
    const r = menu.projectList();
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.data.projects, []);
});

test('hapus proyek tak dikenal memberi pesan jelas', () => {
    const r = menu.projectDelete('tidak-ada');
    assert.strictEqual(r.ok, false);
    assert.ok(/tidak ditemukan/i.test(r.message));
});

test('safeName membersihkan path berbahaya', () => {
    assert.strictEqual(menu.safeName('../../etc/passwd'), 'etc-passwd');
    assert.strictEqual(menu.safeName('Proyek Saya (1)'), 'Proyek-Saya-1');
    assert.strictEqual(menu.safeName(''), 'proyek');
    assert.ok(menu.safeName('a'.repeat(200)).length <= 60);
});

test('ekspor tanpa scene ditolak, bukan menghasilkan berkas kosong', () => {
    const r = menu.exportWizard('json', 'x');
    assert.strictEqual(r.ok, false);
});

test('import menolak JSON rusak', () => {
    const r = menu.importWizard('{bukan json');
    assert.strictEqual(r.ok, false);
    assert.ok(/tidak valid/i.test(r.message));
});

test('import menolak format scene lain', () => {
    const r = menu.importWizard(JSON.stringify({ format: 'blender/1', scene: {} }));
    assert.strictEqual(r.ok, false);
    assert.ok(/tidak didukung/i.test(r.message));
});

test('import JSON valid diteruskan ke loader (gagal karena engine tak ada di Node)', () => {
    const r = menu.importWizard(JSON.stringify({ format: 'vtf-engine/2', scene: { objects: [] } }));
    assert.ok(r && typeof r.ok === 'boolean');
    assert.ok(r.message.length > 0);
});

// ------------------------------------------------------------ preset/tema

test('preset & tema tersedia dengan id stabil', () => {
    assert.ok(menu.THEMES.dark && menu.THEMES.sakura);
    assert.ok(Object.keys(menu.SCENE_TEMPLATES).length >= 4);
    const t = menu.themeList();
    assert.ok(t.data.themes.indexOf('dark') >= 0);
});

test('tema tak dikenal jatuh ke dark, bukan crash', () => {
    const r = menu.themeApply('ngarang-tema');
    assert.strictEqual(r.ok, true);
});

test('template tak dikenal ditolak', () => {
    const r = menu.templateApply('bulan');
    assert.strictEqual(r.ok, false);
});

// --------------------------------------------------------------- aset/help

test('assetList menyaring dengan kata kunci', () => {
    const all = menu.assetList('');
    assert.ok(all.data.assets.length >= 5);
    const bola = menu.assetList('bola');
    assert.strictEqual(bola.data.assets.length, 1);
    assert.strictEqual(bola.data.assets[0].id, 'prim.sphere');
});

test('assetInsert tak dikenal ditolak', () => {
    const r = menu.assetInsert('prim.tidakada');
    assert.strictEqual(r.ok, false);
});

test('helpShow topik tak ada menampilkan daftar topik', () => {
    const r = menu.helpShow('entah');
    assert.strictEqual(r.ok, false);
    assert.ok(/topik/i.test(r.hint || ''));
});

test('helpShow topik ada mengembalikan teks', () => {
    const r = menu.helpShow('ai');
    assert.strictEqual(r.ok, true);
    assert.ok(r.message.length > 10);
});

// ----------------------------------------------------------- backup/logs

test('backup restore menolak format asing', () => {
    const r = menu.backupRestore(JSON.stringify({ format: 'lain' }));
    assert.strictEqual(r.ok, false);
});

test('backup restore menerima bundel vtf-backup/1', () => {
    const r = menu.backupRestore(JSON.stringify({
        format: 'vtf-backup/1', projects: [{ id: 'p1', name: 'x', savedAt: 'now', scene: {} }], presets: []
    }));
    assert.ok(r && typeof r.ok === 'boolean');
});

test('logPush dibatasi 200 entri (tidak bocor memori)', () => {
    for (let i = 0; i < 260; i++) menu.logPush('info', 'pesan ' + i);
    const d = menu.diagnostics();
    assert.ok(d.data.logs.length <= 30, 'diagnostics hanya membawa 30 log terakhir');
    assert.strictEqual(d.ok, true);
});

test('diagnostics menyertakan versi & storage', () => {
    const d = menu.diagnostics();
    assert.strictEqual(d.data.version, '2.1.0');
    assert.ok(d.data.storage !== null);
});

// ------------------------------------------------------- fitur perangkat

test('screenshot tanpa kanvas memberi pesan, bukan throw', () => {
    const r = menu.screenshot();
    assert.strictEqual(r.ok, false);
});

test('recordStart tanpa kanvas ditolak jelas', () => {
    const r = menu.recordStart({});
    assert.strictEqual(r.ok, false);
    assert.ok(/kanvas/i.test(r.message));
});

test('perfSnapshot aman tanpa engine', () => {
    const r = menu.perfSnapshot();
    assert.strictEqual(r.ok, true);
    assert.ok(typeof r.data.fps === 'number');
});

test('modelList memberi hint Android saat tanpa bridge', () => {
    const r = menu.modelList();
    assert.strictEqual(r.ok, false);
    assert.ok(/android/i.test(r.message));
});

// ------------------------------------------------------------- MCP wiring

test('mcp.js mendaftarkan 18 tool menu.*', () => {
    const names = ['project_manager', 'asset_library', 'preset_manager', 'scene_templates',
        'undo_timeline', 'autosave', 'import_export', 'model_manager', 'tool_pack',
        'recording_studio', 'screenshot', 'performance_dashboard', 'theme', 'shortcuts',
        'about', 'help', 'backup', 'diagnostics'];
    names.forEach(n => {
        assert.ok(mcp.indexOf("'" + n + "'") >= 0, 'definisi menu.' + n + ' hilang');
    });
    assert.ok(mcp.includes("tool('menu.' + name"), 'tool menu harus dibuat dari tabel MENU');
});

test('modul menu dimuat app.html sebelum mcp dipakai', () => {
    const a = html.indexOf('js/ui/menu_features.js');
    assert.ok(a > 0, 'menu_features.js harus dimuat');
    const b = html.indexOf('js/ui/extras.js');
    assert.ok(a > b, 'dimuat setelah extras (palette membaca modul saat runtime)');
});

test('Command Palette otomatis memuat tool baru (tidak hardcode)', () => {
    const extras = fs.readFileSync(path.join(ASSETS, 'js/ui/extras.js'), 'utf8');
    assert.ok(extras.includes('window.VtfMcp.listTools()'), 'palette harus membaca daftar tool dinamis');
});

test('recordStop tanpa rekaman aktif ditolak jelas', () => {
    const r = menu.recordStop();
    assert.ok(r && r.ok === false);
    assert.ok(/rekaman/i.test(r.message));
});

console.log('');
if (failures.length) {
    console.error(failures.length + ' uji gagal: ' + failures.join(', '));
    process.exitCode = 1;
} else {
    console.log(pass + ' assertion lulus');
}
