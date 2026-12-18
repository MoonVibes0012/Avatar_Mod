/* ===== tests/test_r8_safety.js =====
 * Gerbang rilis: audit statis APK hasil `assembleRelease` (R8 ON).
 *
 * Latar belakang (BH-67): Thinking UI hilang di build rilis padahal Playwright
 * hijau — karena yang diuji adalah build dev. Test ini memeriksa BARANG YANG
 * AKAN DIKIRIM, bukan kode sumber.
 *
 * Yang diperiksa pada APK:
 *   1. kelas bridge JNI/WebView masih ada di classes*.dex
 *      (LocalLlmBridge, LlamaBridge, WebViewBridge, FileIoBridge,
 *       VtfNativeBridge, JsNativeBridge, VlmBridge)
 *   2. lib/<abi>/lib*.so ada untuk arm64-v8a & armeabi-v7a, plus
 *      libc++_shared.so (BH-68)
 *   3. setiap NEEDED setiap .so tersedia di lib/<abi>/
 *   4. simbol Java_com_onisonge_vtuberforge_* ada di .so (JNI tidak di-strip)
 *   5. aset JS/CSS/HTML penting ikut terpaket (isShrinkResources = true)
 *   6. sertifikat APK cocok dengan docs/security/release_cert.sha256
 *
 * Pemakaian:
 *   node tests/test_r8_safety.js                 # cari APK di app/build/outputs
 *   VTF_APK=path/app-arm64-v8a-release.apk node tests/test_r8_safety.js
 *
 * Tanpa APK → SKIP (exit 0) dengan pesan jelas; APK tidak pernah di-commit.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0, skip = 0;
function ok(cond, label, detail) {
    if (cond) { pass++; console.log('✓ ' + label + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('✗ ' + label + (detail ? ' — ' + detail : '')); }
}
function warn(label, detail) { skip++; console.log('… ' + label + (detail ? ' — ' + detail : '')); }

// ---------------------------------------------------------------- temukan APK
function findApks() {
    if (process.env.VTF_APK) {
        return [path.resolve(process.env.VTF_APK)].filter((p) => fs.existsSync(p));
    }
    const base = path.join(ROOT, 'app/build/outputs/apk');
    if (!fs.existsSync(base)) return [];
    const out = [];
    (function walk(d) {
        for (const f of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, f.name);
            if (f.isDirectory()) walk(p);
            else if (f.name.endsWith('.apk') && /release/.test(p)) out.push(p);
        }
    })(base);
    return out;
}

const apks = findApks();
if (!apks.length) {
    if (process.env.VTF_ALLOW_NO_APK === '1') {
        console.log('SKIP-DIIZINKAN test_r8_safety: tidak ada APK release (hasil R8 TIDAK terbukti).');
        process.exit(0);
    }
    console.error('✗ test_r8_safety: tidak ada APK release — gerbang R8 tidak bisa lulus tanpa artefak.');
    console.error('  Jalankan `./gradlew assembleRelease` lalu ulangi, atau set VTF_APK=<path>.');
    process.exit(1);
}

// ------------------------------------------------------------- util zip/elf
function unzipList(apk) {
    const r = spawnSync('unzip', ['-Z1', apk], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    if (r.status !== 0) return [];
    return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

function unzipEntry(apk, entry) {
    const r = spawnSync('unzip', ['-p', apk, entry], { encoding: null, maxBuffer: 128 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
}

function ndkReadelf() {
    const ndk = process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_ROOT || '';
    const cand = ndk ? path.join(ndk, 'toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf') : '';
    if (cand && fs.existsSync(cand)) return cand;
    const r = spawnSync('which', ['llvm-readelf'], { encoding: 'utf8' });
    return (r.status === 0 ? r.stdout.trim() : '') || '';
}

function apksigner() {
    const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
    const cand = home ? path.join(home, 'build-tools/35.0.0/apksigner') : '';
    if (cand && fs.existsSync(cand)) return cand;
    const r = spawnSync('which', ['apksigner'], { encoding: 'utf8' });
    return (r.status === 0 ? r.stdout.trim() : '') || '';
}

// Nama kelas nyata di app/src/main/java/com/onisonge/vtuberforge/.
// (Daftar lama menyebut LlamaBridge/VtfNativeBridge/VlmBridge — kelas itu
// tidak pernah ada; lihat BH-70.)
const REQUIRED_CLASSES = [
    'LocalLlmBridge', 'WebViewBridge', 'FileIoBridge', 'VmcBridge',
    'JsNativeBridge', 'MainActivity', 'PermissionGate', 'DebugBridge'
];

// Nama method @JavascriptInterface: R8 boleh mengganti nama kelas, tapi nama
// method yang dipanggil JS lewat string harus tetap ada.
const REQUIRED_JS_METHODS = [
    'pickModel', 'listModels', 'deleteModel', 'hasNativeModel',
    'getNativeModelPath', 'switchToNativeEngine', 'postMessage', 'deviceInfo'
];

const REQUIRED_ASSETS = [
    'assets/app.html',
    'assets/css/ai.css',
    'assets/css/studio.css',
    'assets/js/ai/thinking_engine.js',
    'assets/js/ai/chat_popup.js',
    'assets/js/ai/local_ai.js',
    'assets/js/ai/vision_agent.js',
    'assets/js/ai/vision_upload.js',
    'assets/js/ai/distill_engine.js',
    'assets/js/ai/tool_call_engine.js',
    'assets/js/ui/ai_models_ui.js'
];

const ABIS = ['arm64-v8a', 'armeabi-v7a'];

/** ABI yang benar-benar ada di APK ini. APK universal (semua ABI) tetap
 *  terdeteksi; APK hasil `splits { abi { } }` hanya memuat satu ABI. */
function abisInApk(apkName, entries) {
    const present = ABIS.filter((a) => entries.some((e) => e.startsWith('lib/' + a + '/')));
    const named = ABIS.filter((a) => apkName.indexOf(a) !== -1);
    if (named.length) return ABIS.filter((a) => named.indexOf(a) !== -1 && present.indexOf(a) !== -1);
    return present;
}

// ------------------------------------------------------------------- audit
for (const apk of apks) {
    const name = path.basename(apk);
    console.log('\n=== ' + name + ' (' + (fs.statSync(apk).size / 1048576).toFixed(1) + ' MB) ===');
    const entries = unzipList(apk);
    if (!entries.length) { ok(false, 'APK bisa dibaca (unzip -Z1)'); continue; }

    // 1. dex: kelas bridge
    const dexes = entries.filter((e) => /^classes\d*\.dex$/.test(e));
    ok(dexes.length > 0, 'APK punya classes.dex', dexes.join(','));
    const dexBlob = dexes.map((d) => unzipEntry(apk, d) || Buffer.alloc(0));
    const allDex = Buffer.concat(dexBlob);
    const missingClasses = REQUIRED_CLASSES.filter((c) => allDex.indexOf(Buffer.from(c, 'utf8')) === -1);
    ok(missingClasses.length === 0, 'kelas JNI/bridge tidak di-strip R8',
        missingClasses.length ? 'hilang: ' + missingClasses.join(', ') : REQUIRED_CLASSES.length + ' kelas ditemukan di dex');

    const missingMethods = REQUIRED_JS_METHODS.filter((m) => allDex.indexOf(Buffer.from(m, 'utf8')) === -1);
    ok(missingMethods.length === 0, 'nama method @JavascriptInterface tidak di-obfuscate',
        missingMethods.length ? 'hilang: ' + missingMethods.join(', ') : REQUIRED_JS_METHODS.length + ' method ditemukan');

    // 2. .so per ABI + libc++_shared — APK dipecah per ABI (splits),
    //    jadi hanya ABI milik APK ini yang wajib ada.
    for (const abi of abisInApk(name, entries)) {
        const sos = entries.filter((e) => e.startsWith('lib/' + abi + '/') && e.endsWith('.so'));
        const hasMain = sos.some((e) => /libplaycanvas_mali_gles3\.so$/.test(e));
        ok(hasMain, abi + ': pustaka utama ada', sos.map((s) => path.basename(s)).join(', ') || 'kosong');
        ok(sos.some((e) => /libc\+\+_shared\.so$/.test(e)), abi + ': libc++_shared.so terpaket (BH-68)');
    }

    // 3. NEEDED closure + 4. simbol JNI
    const readelf = ndkReadelf();
    if (!readelf) {
        warn('NEEDED & simbol JNI tidak diperiksa', 'llvm-readelf tidak ditemukan (set ANDROID_NDK_HOME)');
    } else {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vtf-apk-'));
        try {
            for (const abi of abisInApk(name, entries)) {
                const dir = path.join(tmp, abi);
                fs.mkdirSync(dir, { recursive: true });
                const sos = entries.filter((e) => e.startsWith('lib/' + abi + '/') && e.endsWith('.so'));
                for (const e of sos) {
                    const data = unzipEntry(apk, e);
                    if (data) fs.writeFileSync(path.join(dir, path.basename(e)), data);
                }
                if (!sos.length) continue;

                const have = new Set(fs.readdirSync(dir));
                const missing = [];
                for (const so of fs.readdirSync(dir)) {
                    const r = spawnSync(readelf, ['-d', path.join(dir, so)], { encoding: 'utf8' });
                    const needed = (r.stdout || '').split('\n')
                        .map((l) => (/(?:NEEDED).*\[(.+)\]/.exec(l) || [])[1])
                        .filter(Boolean);
                    for (const n of needed) {
                        if (/^(liblog|libm|libdl|libc|libz|libstdc\+\+|libandroid|libGLESv[0-9]|libEGL|libvulkan|libOpenSLES|libjnigraphics|libmediandk)\.so$/.test(n)) continue;
                        if (!have.has(n)) missing.push(so + '→' + n);
                    }
                }
                ok(missing.length === 0, abi + ': semua NEEDED library ada di APK',
                    missing.length ? missing.join(', ') : (fs.readdirSync(dir).length + ' .so diperiksa'));
            }

            // simbol JNI di pustaka utama
            const mainAbi = abisInApk(name, entries)[0] || 'arm64-v8a';
            const mainEntry = entries.find((e) => e === 'lib/' + mainAbi + '/libplaycanvas_mali_gles3.so');
            if (mainEntry) {
                const p = path.join(tmp, mainAbi, 'libplaycanvas_mali_gles3.so');
                const r = spawnSync(readelf, ['--dyn-syms', p], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
                const syms = (r.stdout || '').match(/Java_com_onisonge_vtuberforge_[A-Za-z0-9_]+/g) || [];
                ok(syms.length > 0, 'simbol Java_com_onisonge_vtuberforge_* ada di .so',
                    syms.length + ' simbol (mis. ' + (syms[0] || '-') + ')');
            } else {
                ok(false, 'pustaka utama ' + mainAbi + ' ditemukan untuk audit simbol');
            }
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }

    // 5. aset (isShrinkResources = true tidak boleh menghapus assets/)
    const missingAssets = REQUIRED_ASSETS.filter((a) => entries.indexOf(a) === -1);
    ok(missingAssets.length === 0, 'aset JS/CSS/HTML lengkap di APK' +
        (missingAssets.length ? ' (hilang: ' + missingAssets.join(', ') + ')' : ''),
        REQUIRED_ASSETS.length + ' berkas wajib');

    // 6. sertifikat
    const signer = apksigner();
    const certFile = path.join(ROOT, 'docs/security/release_cert.sha256');
    if (!signer) {
        warn('sertifikat tidak diperiksa', 'apksigner tidak ditemukan (set ANDROID_HOME)');
    } else if (!fs.existsSync(certFile)) {
        warn('sertifikat tidak diperiksa', 'docs/security/release_cert.sha256 tidak ada');
    } else {
        const expected = fs.readFileSync(certFile, 'utf8').trim().toUpperCase();
        const r = spawnSync(signer, ['verify', '--print-certs', apk], { encoding: 'utf8' });
        const m = /Signer #1 certificate SHA-256 digest:\s*([0-9a-f]+)/i.exec(r.stdout || '');
        const got = m ? (m[1].toUpperCase().match(/.{2}/g) || []).join(':') : '';
        ok(!!got && got === expected, 'APK ditandatangani keystore baru (SHA-256 cocok)',
            got ? got.slice(0, 23) + '…' : 'tidak terbaca');
    }
}

console.log('\n' + pass + ' lulus, ' + fail + ' gagal' + (skip ? ', ' + skip + ' dilewati' : ''));
process.exit(fail ? 1 : 0);
