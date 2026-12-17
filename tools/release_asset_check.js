#!/usr/bin/env node
/* ===== tools/release_asset_check.js =====
 * Ekstrak folder `assets/` dari APK rilis ke `.release-assets/` lalu siapkan
 * untuk Playwright:
 *
 *   node tools/release_asset_check.js
 *   VTF_ASSETS=.release-assets node tests/test_user_journey.js
 *
 * Ini jawaban langsung untuk BH-67: "screenshot lama lulus karena masih dev
 * build". Sekarang uji UI bisa dijalankan pada aset yang benar-benar dikirim.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.release-assets');

function findApk() {
    if (process.env.VTF_APK) return path.resolve(process.env.VTF_APK);
    const base = path.join(ROOT, 'app/build/outputs/apk');
    if (!fs.existsSync(base)) return '';
    const found = [];
    (function walk(d) {
        for (const f of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, f.name);
            if (f.isDirectory()) walk(p);
            else if (f.name.endsWith('.apk') && /release/.test(p)) found.push(p);
        }
    })(base);
    // utamakan arm64-v8a (aset identik di semua ABI)
    found.sort((a, b) => (/arm64/.test(b) ? 1 : 0) - (/arm64/.test(a) ? 1 : 0));
    return found[0] || '';
}

const apk = findApk();
if (!apk || !fs.existsSync(apk)) {
    /* BH-81: tanpa APK, uji aset rilis sebelumnya langsung mati sehingga
     * satu-satunya bukti UI adalah folder dev. Mode staging menyalin folder
     * yang PERSIS ikut ke APK (Gradle menyalin app/src/main/assets apa adanya,
     * tanpa kompresi ulang atau transformasi), lalu memberi tahu dengan jelas
     * bahwa ini bukan APK. Jangan pernah menyebutnya "aset APK". */
    if (process.env.VTF_STAGE === '1' || process.argv.includes('--stage')) {
        const src = path.join(ROOT, 'app/src/main/assets');
        fs.rmSync(OUT, { recursive: true, force: true });
        fs.cpSync(src, OUT, { recursive: true });
        console.log('⚠ APK tidak ada — memakai mode staging (salinan app/src/main/assets).');
        console.log('  Ini bukan bukti APK; jalankan ulang dengan VTF_APK=… untuk bukti rilis.');
    } else {
        console.error('✗ APK rilis tidak ditemukan. Jalankan ./gradlew assembleRelease, set VTF_APK,');
        console.error('  atau pakai VTF_STAGE=1 untuk menyiapkan aset staging dari app/src/main/assets.');
        process.exit(1);
    }
} else {
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    const r = spawnSync('unzip', ['-q', '-o', apk, 'assets/*', '-d', OUT], { encoding: 'utf8' });
    if (r.status !== 0) {
        console.error('✗ gagal mengekstrak assets: ' + (r.stderr || ''));
        process.exit(1);
    }

    // unzip menyimpan prefiks "assets/". Ratakan supaya VTF_ASSETS menunjuk
    // folder yang berisi app.html (itu yang dibaca tests/_ui_lib.js).
    const nested = path.join(OUT, 'assets');
    if (fs.existsSync(nested)) {
        for (const f of fs.readdirSync(nested)) {
            fs.renameSync(path.join(nested, f), path.join(OUT, f));
        }
        fs.rmdirSync(nested);
    }
}

const assets = OUT;
const must = ['app.html', 'js/ai/chat_popup.js', 'js/ai/thinking_engine.js', 'js/ai/distill_engine.js',
    'js/ai/vision_upload.js', 'js/ui/ai_models_ui.js', 'css/ai.css', 'css/studio.css'];
const missing = must.filter((m) => !fs.existsSync(path.join(assets, m)));
if (missing.length) {
    console.error('✗ aset hilang dari APK: ' + missing.join(', '));
    process.exit(1);
}

const count = (function walk(d) {
    let n = 0;
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        n += f.isDirectory() ? walk(path.join(d, f.name)) : 1;
    }
    return n;
})(assets);

console.log('✓ ' + path.basename(apk) + ' → .release-assets/ (' + count + ' berkas aset)');
console.log('  Jalankan: VTF_ASSETS=.release-assets node tests/test_user_journey.js');
