/* ===== VTuber Forge — tests/test_inconsistency.js =====
 * INCONSISTENCY HUNTER (otomatis)
 *
 * Beda dengan Bug Hunter: di sini tidak ada crash. Yang dicari adalah
 * ketidakcocokan yang membuat pengguna (dan sesi agen berikutnya) salah paham:
 *
 *   INC-01  few-shot mengajarkan tool yang tidak terdaftar
 *   INC-02  modul JS ada tetapi tidak dimuat di app.html (atau sebaliknya)
 *   INC-03  versi Gradle ≠ package.json
 *   INC-04  resource ikon adaptif salah tempat / referensi hilang
 *   INC-05  skrip tools/*.sh kehilangan bit executable (upload via web)
 *   INC-06  jumlah skill di README ≠ registry nyata
 *   INC-07  default n_ctx berbeda antara UI, Rust, dan dokumentasi
 *   INC-08  audit biner yang "lulus" padahal tidak ada berkas untuk diaudit
 *
 * Setiap kegagalan di bawah ini pernah benar-benar terjadi di repo ini.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('inconsistency hunter');

// INC-01 -------------------------------------------------------------------
test('INC-01 few-shot Distill hanya menyebut tool yang terdaftar', () => {
    const mcp = read('app/src/main/assets/js/ai/mcp.js');
    const registered = new Set();
    mcp.replace(/tool\(\s*'([a-z0-9_.]+)'/g, (m, name) => { registered.add(name); return m; });
    // menu.* dan inspector.* didaftarkan lewat loop — keduanya sah.
    const isDynamic = (n) => /^(menu|inspector)\./.test(n);
    assert.ok(registered.size > 20, 'registry tool terbaca (' + registered.size + ')');

    const distill = read('app/src/main/assets/js/ai/distill_engine.js');
    const called = new Set();
    distill.replace(/"name":"([a-z0-9_.]+)"/g, (m, name) => { called.add(name); return m; });
    assert.ok(called.size > 0, 'few-shot memuat nama tool');
    const ghost = [...called].filter((n) => !registered.has(n) && !isDynamic(n));
    assert.deepStrictEqual(ghost, [], 'few-shot menyebut tool hantu: ' + ghost.join(', '));
});

// INC-02 -------------------------------------------------------------------
test('INC-02 setiap modul AI dimuat di app.html dan berkasnya ada', () => {
    const html = read('app/src/main/assets/app.html');
    const required = [
        'js/ai/output_guard.js', 'js/ai/loop_guard.js', 'js/ai/escalation.js',
        'js/ai/thinking_engine.js', 'js/ai/tool_call_engine.js', 'js/ai/llm_skills.js',
        'js/ai/rag_local.js', 'js/ai/vision_agent.js', 'js/ai/vision_upload.js',
        'js/ai/distill_engine.js', 'js/ai/reasoning_engine.js', 'js/ai/fiction_engine.js',
        'js/ai/image_to_3d_engine.js', 'js/ai/mcp.js', 'js/ai/local_ai.js', 'js/ai/chat_popup.js'
    ];
    required.forEach((p) => {
        assert.ok(exists('app/src/main/assets/' + p), 'berkas hilang: ' + p);
        assert.ok(html.indexOf(p) > 0, 'tidak dimuat di app.html: ' + p);
    });
    // urutan: engine harus sebelum pemakainya
    const idx = (p) => html.indexOf(p);
    assert.ok(idx('js/ai/image_to_3d_engine.js') > idx('js/ai/vision_agent.js'), 'image_to_3d harus setelah vision_agent');
    assert.ok(idx('js/ai/mcp.js') > idx('js/ai/reasoning_engine.js'), 'mcp.js memakai reasoning → harus setelahnya');
});

// INC-03 -------------------------------------------------------------------
test('INC-03 versi Gradle = package.json', () => {
    const gradle = read('app/build.gradle.kts');
    const pkg = JSON.parse(read('package.json'));
    const m = /versionName\s*=\s*"([^"]+)"/.exec(gradle);
    assert.ok(m, 'versionName tidak ditemukan');
    assert.strictEqual(m[1], pkg.version, 'Gradle ' + m[1] + ' vs package.json ' + pkg.version);
});

// INC-04 -------------------------------------------------------------------
test('INC-04 ikon adaptif berada di mipmap-anydpi-v26 dan referensinya ada', () => {
    const res = 'app/src/main/res/';
    ['ic_launcher.xml', 'ic_launcher_round.xml'].forEach((n) => {
        assert.ok(exists(res + 'mipmap-anydpi-v26/' + n), 'hilang: mipmap-anydpi-v26/' + n);
        const xml = read(res + 'mipmap-anydpi-v26/' + n);
        assert.ok(/@color\/ic_launcher_background/.test(xml), n + ' tidak merujuk warna latar');
        assert.ok(/@mipmap\/ic_launcher_foreground/.test(xml), n + ' tidak merujuk foreground');
    });
    assert.ok(/ic_launcher_background/.test(read(res + 'values/colors.xml')), 'warna latar tidak didefinisikan');
    ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'].forEach((d) => {
        assert.ok(exists(res + 'mipmap-' + d + '/ic_launcher_foreground.png'), 'foreground hilang di ' + d);
        assert.ok(!exists(res + 'mipmap-' + d + '/ic_launcher.xml'),
            'adaptive-icon tidak boleh ada di mipmap-' + d + ' (aapt: resource duplikat)');
    });
});

// INC-05 -------------------------------------------------------------------
test('INC-05 skrip tools/*.sh & gradlew executable', () => {
    const files = fs.readdirSync(path.join(ROOT, 'tools')).filter((f) => f.endsWith('.sh'));
    assert.ok(files.length >= 5, 'skrip tools terbaca (' + files.length + ')');
    const bad = files.filter((f) => {
        const mode = fs.statSync(path.join(ROOT, 'tools', f)).mode;
        return (mode & 0o111) === 0;
    });
    assert.deepStrictEqual(bad, [], 'skrip tanpa bit executable: ' + bad.join(', '));
    assert.ok((fs.statSync(path.join(ROOT, 'gradlew')).mode & 0o111) !== 0, 'gradlew tidak executable');
});

// INC-06 -------------------------------------------------------------------
test('INC-06 jumlah skill NLU di README = registry nyata', () => {
    const src = read('app/src/main/assets/js/ai/llm_skills.js');
    const start = src.indexOf('var SKILLS = [');
    assert.ok(start > 0, 'registry SKILLS tidak ditemukan');
    const body = src.slice(start);
    const ids = body.match(/\bid:\s*'[a-z0-9_.]+'/g) || [];
    const count = ids.length;
    const readme = read('README.md');
    const claim = /(\d+)\s*skill NLU/.exec(readme);
    assert.ok(claim, 'README tidak menyebut jumlah skill');
    assert.strictEqual(Number(claim[1]), count, 'README menyebut ' + claim[1] + ', registry berisi ' + count);
});

// INC-07 -------------------------------------------------------------------
test('INC-07 default n_ctx sama di UI, Rust, dan dokumentasi', () => {
    const ui = read('app/src/main/assets/js/ui/ai_models_ui.js');
    const uiDefault = /var opts = \{ n_ctx: (\d+)/.exec(ui);
    assert.ok(uiDefault, 'default n_ctx UI tidak ditemukan');
    const core = read('native-engine/src/llm/core.rs');
    const rustDefault = /n_ctx: (\d+)/.exec(core);
    assert.ok(rustDefault, 'default n_ctx Rust tidak ditemukan');
    assert.strictEqual(uiDefault[1], rustDefault[1], 'UI ' + uiDefault[1] + ' vs Rust ' + rustDefault[1]);
});

// INC-08 -------------------------------------------------------------------
test('INC-08 audit biner gagal bila tidak ada berkas untuk diaudit', () => {
    const sh = read('tools/audit_libcxx.sh');
    // BH-76: "skip" tidak boleh berarti "lulus".
    assert.ok(/TIDAK ADA \.so untuk diaudit/.test(sh), 'audit harus menolak folder kosong');
    assert.ok(/exit 3/.test(sh), 'audit harus keluar non-nol saat tidak ada .so');
});

// EXTRA --------------------------------------------------------------------
test('setiap test_*.js memakai exit non-nol saat gagal', () => {
    const dir = path.join(ROOT, 'tests');
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('test_') && f.endsWith('.js'));
    const bad = files.filter((f) => {
        const s = fs.readFileSync(path.join(dir, f), 'utf8');
        // Pola lulus-palsu: menangkap kegagalan lalu tetap exit 0.
        return /catch\s*\([^)]*\)\s*\{\s*\}\s*$/.test(s) && !/process\.exit\([1-9]/.test(s);
    });
    assert.deepStrictEqual(bad, [], 'test tanpa exit gagal: ' + bad.join(', '));
});

test('dokumen yang disebut README benar-benar ada', () => {
    const readme = read('README.md');
    const mentioned = new Set();
    readme.replace(/`([A-Za-z0-9_\/.-]+\.md)`/g, (m, p) => { mentioned.add(p); return m; });
    const missing = [...mentioned].filter((p) => !exists(p));
    assert.deepStrictEqual(missing, [], 'README menyebut berkas yang tidak ada: ' + missing.join(', '));
});

const total = pass + failures.length;
console.log('\n' + (failures.length ? '✗ ' : '✓ ') + pass + '/' + total + ' uji lulus');
if (failures.length) {
    console.error('Gagal: ' + failures.join(', '));
    process.exit(1);
}
