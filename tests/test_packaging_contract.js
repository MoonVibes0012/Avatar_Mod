/* ===== VTuber Forge — tests/test_packaging_contract.js =====
 * Mengunci keputusan packaging yang dulu rusak diam-diam:
 *  - .so LLM benar-benar diekstrak (useLegacyPackaging + extractNativeLibs)
 *  - ProGuard tidak menghapus simbol native / kelas paket aplikasi
 *  - ikon launcher asli ada, dummy hilang, adaptive icon XML valid
 *  - versi 2.1.0 konsisten di Gradle & package.json
 *  - stub backend tidak bisa lolos ke build JNI
 *  - skrip audit ARM ada & executable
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

console.log('packaging contract');

test('jniLibs diekstrak saat instalasi (bukan mmap dari APK)', () => {
    const gradle = read('app/build.gradle.kts');
    assert.ok(/useLegacyPackaging\s*=\s*true/.test(gradle), 'useLegacyPackaging harus true');
    assert.ok(/extractNativeLibs="true"/.test(read('app/src/main/AndroidManifest.xml')),
        'manifest harus extractNativeLibs="true"');
});

test('buildRustNdk memakai fitur llm,jni-bridge secara default', () => {
    const gradle = read('app/build.gradle.kts');
    assert.ok(gradle.includes('?: "llm,jni-bridge"'), 'default VTF_RUST_FEATURES harus "llm,jni-bridge"');
});

test('assembleRelease dipagari verifyNativeLibs', () => {
    const gradle = read('app/build.gradle.kts');
    assert.ok(gradle.includes('verifyNativeLibs'), 'task verifyNativeLibs hilang');
    assert.ok(/assembleRelease[\s\S]{0,200}dependsOn\("verifyNativeLibs"\)/.test(gradle),
        'assembleRelease harus dependsOn verifyNativeLibs');
});

test('ProGuard menjaga native methods & kelas paket aplikasi', () => {
    const pg = read('app/proguard-rules.pro');
    assert.ok(pg.includes('-keepclasseswithmembernames'), 'keepclasseswithmembernames hilang');
    assert.ok(/native <methods>;/.test(pg), 'keep native <methods> hilang');
    assert.ok(pg.includes('-keep class com.onisonge.vtuberforge.** { *; }'), 'keep paket aplikasi hilang');
    assert.ok(pg.includes('@android.webkit.JavascriptInterface'), 'keep JavascriptInterface hilang');
});

test('ikon launcher asli ada di semua densitas', () => {
    ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'].forEach(d => {
        const f = 'app/src/main/res/mipmap-' + d + '/ic_launcher.png';
        assert.ok(exists(f), f + ' hilang');
        assert.ok(fs.statSync(path.join(ROOT, f)).size > 1000, f + ' terlalu kecil (dummy?)');
        assert.ok(exists('app/src/main/res/mipmap-' + d + '/ic_launcher_round.png'), d + ': round hilang');
    });
});

test('adaptive icon XML merujuk foreground + background yang ada', () => {
    ['ic_launcher.xml', 'ic_launcher_round.xml'].forEach(name => {
        const p = 'app/src/main/res/mipmap-anydpi-v26/' + name;
        assert.ok(exists(p), p + ' hilang');
        const xml = read(p);
        assert.ok(xml.includes('<adaptive-icon'), p + ': bukan adaptive-icon');
        assert.ok(xml.includes('@mipmap/ic_launcher_foreground'), p + ': foreground tidak dirujuk');
        assert.ok(xml.includes('@color/ic_launcher_background'), p + ': background tidak dirujuk');
    });
    assert.ok(exists('app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png'));
    assert.ok(read('app/src/main/res/values/colors.xml').includes('ic_launcher_background'));
});

test('tidak ada berkas dummy tersisa', () => {
    const bad = [];
    ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'].forEach(d => {
        if (exists('app/src/main/res/mipmap-' + d + '/dummy')) bad.push('mipmap-' + d + '/dummy');
    });
    // `.kotlin/sessions` adalah cache Gradle/Kotlin yang sah (dibuat saat
    // build); yang dilarang adalah berkas dummy yang ikut terpaket.
    const ktDir = path.join(ROOT, '.kotlin');
    if (fs.existsSync(ktDir)) {
        const stray = fs.readdirSync(ktDir).filter((n) => n !== 'sessions');
        if (stray.length) bad.push('.kotlin/ (' + stray.join(',') + ')');
    }
    assert.deepStrictEqual(bad, [], 'masih ada: ' + bad.join(', '));
});

test('versi 2.1.0 konsisten', () => {
    const gradle = read('app/build.gradle.kts');
    const pkg = JSON.parse(read('package.json'));
    assert.ok(gradle.includes('versionName = "2.1.0"'), 'gradle versionName bukan 2.1.0');
    assert.strictEqual(pkg.version, '2.1.0', 'package.json bukan 2.1.0');
});

test('stub backend tidak bisa lolos ke build JNI', () => {
    const mod = read('native-engine/src/llm/mod.rs');
    assert.ok(mod.includes('compile_error!'), 'compile_error! penjaga stub hilang');
    assert.ok(/jni-bridge[\s\S]{0,80}not\(feature = "llm"\)/.test(mod), 'kondisi compile_error salah');
    assert.ok(read('native-engine/Cargo.toml').includes('debug-stub'), 'fitur debug-stub hilang');
});

test('skrip audit ARM ada, executable, memeriksa 16 KB & hard-float', () => {
    const p = path.join(ROOT, 'tools/check_arm_compat.sh');
    assert.ok(fs.existsSync(p), 'tools/check_arm_compat.sh hilang');
    const st = fs.statSync(p);
    assert.ok(st.mode & 0o100, 'skrip tidak executable');
    const sh = fs.readFileSync(p, 'utf8');
    assert.ok(sh.includes('0x4000'), 'tidak memeriksa alignment 16 KB');
    assert.ok(/hard-float/.test(sh), 'tidak memeriksa hard-float ABI armv7');
    assert.ok(sh.includes('Java_com_onisonge_vtuberforge'), 'tidak memeriksa simbol JNI');
});

test('panel AI menampilkan stub & diagnostik konkret', () => {
    const ui = read('app/src/main/assets/js/ui/ai_models_ui.js');
    assert.ok(ui.includes('BACKEND STUB'), 'peringatan stub hilang dari UI');
    assert.ok(ui.includes('nativeLibraryDir'), 'diagnostik nativeLibraryDir hilang');
    assert.ok(ui.includes('loadError'), 'loadError tidak ditampilkan');
    assert.ok(ui.includes('Diagnostik native'), 'bagian diagnostik hilang');
    const kt = read('app/src/main/java/com/onisonge/vtuberforge/LocalLlmBridge.kt');
    assert.ok(kt.includes('SUPPORTED_ABIS'), 'Kotlin tidak melaporkan ABI');
    assert.ok(kt.includes('nativeLoadError'), 'Kotlin tidak menyimpan pesan loadLibrary');
});

test('CSS utama dipulihkan & dimuat sebelum ai.css', () => {
    const html = read('app/src/main/assets/app.html');
    assert.ok(exists('app/src/main/assets/css/style.css'), 'style.css hilang');
    const iStyle = html.indexOf('css/style.css');
    const iAi = html.indexOf('css/ai.css');
    assert.ok(iStyle >= 0, 'app.html tidak memuat style.css');
    assert.ok(iAi >= 0, 'app.html tidak memuat ai.css');
    assert.ok(iStyle < iAi, 'style.css harus dimuat sebelum ai.css');
});

test('gradle-wrapper.jar terdokumentasi (wrapper resmi, bukan black box)', () => {
    const jar = 'gradle/wrapper/gradle-wrapper.jar';
    assert.ok(exists(jar), 'gradle wrapper jar hilang — gradlew tidak bisa jalan');
    assert.ok(fs.statSync(path.join(ROOT, jar)).size > 20000, 'wrapper jar mencurigakan kecil');
    // Wrapper resmi berasal dari Gradle, versinya harus cocok dengan distribusi.
    const props = read('gradle/wrapper/gradle-wrapper.properties');
    assert.ok(/distributionUrl=.*gradle-\d+\.\d+/.test(props), 'distributionUrl tidak valid');
});

test('tidak ada .jar lain yang jadi black box', () => {
    const jars = [];
    (function walk(dir) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (['.git', 'build', 'target', 'node_modules', '.gradle'].includes(e.name)) continue;
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.name.endsWith('.jar') && !/gradle-wrapper\.jar$/.test(e.name)) jars.push(path.relative(ROOT, p));
        }
    })(ROOT);
    if (jars.length) assert.ok(exists('tools/build_jar.sh'), '.jar ada tapi tools/build_jar.sh tidak ada');
});

console.log('');
if (failures.length) {
    console.error(failures.length + ' uji gagal: ' + failures.join(', '));
    process.exitCode = 1;
} else {
    console.log(pass + ' uji lulus');
}
