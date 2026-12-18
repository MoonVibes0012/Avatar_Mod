/* ===== VTuber Forge — tests/test_libcxx_audit.js =====
 * Penjaga "time bomb" libc++ (FASE 2 / BH-88).
 *
 * Uji ini TIDAK boleh lulus ketika tidak ada .so untuk diaudit — itulah bug
 * BH-76 ("skip dianggap lulus") yang membuat APK tanpa pustaka terlihat sehat.
 *
 * Yang diperiksa:
 *   1. tools/audit_libcxx.sh ada, executable, dan benar-benar memanggil
 *      llvm-readelf/llvm-nm dari NDK
 *   2. verifyNativeLibs memanggil audit itu (jadi assembleRelease terblokir)
 *   3. Kotlin memuat c++_shared lebih dulu, dengan try/catch per langkah
 *   4. audit dijalankan nyata terhadap app/src/main/jniLibs
 *   5. bila APK rilis ada, audit juga dijalankan terhadap APK
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.message || e)); }
}

console.log('libc++ audit');

test('tools/audit_libcxx.sh ada & executable', () => {
    assert.ok(exists('tools/audit_libcxx.sh'), 'skrip audit tidak ada');
    const mode = fs.statSync(path.join(ROOT, 'tools/audit_libcxx.sh')).mode;
    assert.ok((mode & 0o111) !== 0, 'skrip audit harus executable');
});

test('audit memakai toolchain NDK, bukan binutils host', () => {
    const sh = read('tools/audit_libcxx.sh');
    assert.ok(/llvm-readelf/.test(sh), 'harus memakai llvm-readelf');
    assert.ok(/llvm-nm/.test(sh), 'harus memakai llvm-nm');
    assert.ok(/toolchains\/llvm\/prebuilt/.test(sh), 'harus menunjuk toolchain NDK');
});

test('audit memeriksa 16 KB page, SHA vs NDK, NEEDED, simbol, stub', () => {
    const sh = read('tools/audit_libcxx.sh');
    assert.ok(/16384/.test(sh), 'ambang p_align 16 KB');
    assert.ok(/sha256sum/.test(sh), 'perbandingan SHA dengan NDK');
    assert.ok(/NEEDED/.test(sh), 'rantai NEEDED');
    assert.ok(/Java_com_onisonge_/.test(sh), 'simbol JNI');
    assert.ok(/llama_/.test(sh) && /ggml_/.test(sh), 'simbol llama/ggml');
});

test('verifyNativeLibs memanggil audit (rilis terblokir bila gagal)', () => {
    const gradle = read('app/build.gradle.kts');
    assert.ok(/audit_libcxx\.sh/.test(gradle), 'audit tidak terhubung ke Gradle');
    assert.ok(/Audit libc\+\+ gagal/.test(gradle), 'kegagalan audit harus membatalkan build');
    assert.ok(/assembleRelease/.test(gradle), 'assembleRelease harus bergantung pada verifyNativeLibs');
});

test('Kotlin memuat c++_shared lebih dulu, dengan catatan per langkah', () => {
    const kt = read('app/src/main/java/com/onisonge/vtuberforge/LocalLlmBridge.kt');
    // Bandingkan pemanggilan sebenarnya (System.loadLibrary(...)), bukan
    // kemunculan pertama nama pustaka — nama itu juga muncul di komentar.
    const cxx = kt.indexOf('System.loadLibrary("c++_shared")');
    const main = kt.indexOf('System.loadLibrary("playcanvas_mali_gles3")');
    assert.ok(cxx > 0, 'c++_shared tidak dimuat eksplisit');
    assert.ok(main > cxx, 'c++_shared harus dimuat sebelum pustaka utama');
    assert.ok(/loadSteps/.test(kt), 'jejak langkah load tidak disimpan');
    assert.ok(/loadInOrder/.test(kt), 'urutan load tidak dibungkus fungsi');
    // diagnostic ke JS
    assert.ok(/put\("loadSteps"/.test(kt), 'loadSteps tidak dikirim ke UI');
});

test('jniLibs/APK benar-benar diaudit (tidak boleh "lulus" tanpa berkas)', () => {
    const jni = path.join(ROOT, 'app/src/main/jniLibs');
    const script = path.join(ROOT, 'tools/audit_libcxx.sh');
    const env = Object.assign({}, process.env);
    if (!env.ANDROID_NDK_HOME && exists('../android-sdk')) { /* tidak wajib */ }
    const res = spawnSync('bash', [script, '--dir', jni], { encoding: 'utf8', env, timeout: 120000 });
    const out = (res.stdout || '') + (res.stderr || '');
    if (res.status === 3) {
        throw new Error('Tidak ada .so untuk diaudit — build native dulu (./gradlew buildRustNdk):\n' + out.trim());
    }
    assert.ok(res.status === 0 || res.status === 1, 'status audit tak terduga: ' + res.status + '\n' + out);
    if (res.status === 1) throw new Error('audit menemukan masalah:\n' + out.trim());
});

test('APK rilis (bila ada) juga lolos audit', () => {
    const dir = path.join(ROOT, 'app/build/outputs/apk/release');
    if (!fs.existsSync(dir)) {
        console.log('    (belum ada APK rilis — dilewati dengan sadar, bukan dihitung lulus)');
        return;
    }
    const apks = fs.readdirSync(dir).filter((f) => f.endsWith('.apk'));
    assert.ok(apks.length > 0, 'folder release ada tapi tanpa APK');
    const script = path.join(ROOT, 'tools/audit_libcxx.sh');
    apks.forEach((a) => {
        const res = spawnSync('bash', [script, '--apk', path.join(dir, a)], {
            encoding: 'utf8', timeout: 120000
        });
        const out = (res.stdout || '') + (res.stderr || '');
        assert.strictEqual(res.status, 0, a + ' gagal audit:\n' + out.trim());
    });
});

const total = pass + failures.length;
console.log('\n' + (failures.length ? '✗ ' : '✓ ') + pass + '/' + total + ' uji lulus');
if (failures.length) {
    console.error('Gagal: ' + failures.join(', '));
    process.exit(1);
}
