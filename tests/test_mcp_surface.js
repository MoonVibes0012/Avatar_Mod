/* ===== tests/test_mcp_surface.js =====
 * Permukaan MCP untuk Forced Vision & Force Distill (FASE 3G / 6C-5).
 *
 * Yang dijaga:
 *   1. Setiap tool yang dijanjikan di dokumen benar-benar dideklarasikan.
 *   2. Handler-nya memanggil API nyata (bukan stub kosong): setMode harus
 *      menyentuh VtfVisionUpload.setMode / VtfDistill.setMode, dst.
 *   3. Nama tool unik — dua deklarasi berarti yang satu menimpa yang lain.
 *
 * Uji ini statis (tanpa DOM) karena mcp.js butuh WebView; perilaku penuh
 * diuji di test_vision_upload.js dan test_distill_ui.js.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'app/src/main/assets/js/ai/mcp.js'), 'utf8');

let pass = 0;
const failures = [];
function test(name, fn) {
    try {
        fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        failures.push(name + ' — ' + (e && e.message));
        console.log('  ✗ ' + name + ' — ' + (e && e.message));
    }
}

/** Ambil potongan sumber untuk satu deklarasi tool('nama', …). */
function block(name) {
    const at = SRC.indexOf("tool('" + name + "'");
    if (at < 0) return '';
    const next = SRC.indexOf("\n    tool('", at + 5);
    return SRC.slice(at, next > 0 ? next : SRC.length);
}

const REQUIRED = [
    'vision.upload', 'vision.describe', 'vision.extractColors', 'vision.ocr',
    'vision.compare', 'vision.setMode',
    'distill.setMode', 'distill.setLanguage', 'distill.status',
    'distill.patterns', 'distill.collectTraces'
];

test('semua tool Vision & Distill dideklarasikan', () => {
    const missing = REQUIRED.filter((n) => SRC.indexOf("tool('" + n + "'") < 0);
    if (missing.length) throw new Error('tidak ada: ' + missing.join(', '));
});

test('tidak ada deklarasi ganda', () => {
    const dup = REQUIRED.filter((n) => (SRC.match(new RegExp("tool\\('" + n.replace(/\./g, '\\.') + "'", 'g')) || []).length > 1);
    if (dup.length) throw new Error('ganda: ' + dup.join(', '));
});

test('vision.setMode menyentuh VtfVisionUpload.setMode + badge', () => {
    const b = block('vision.setMode');
    if (!/VtfVisionUpload/.test(b)) throw new Error('handler tidak memakai VtfVisionUpload');
    if (!/\.setMode\(/.test(b)) throw new Error('handler tidak memanggil setMode');
    if (!/readMode\(/.test(b)) throw new Error('handler tidak mengembalikan mode terbaca');
});

test('vision.upload benar-benar menganalisis gambar', () => {
    const b = block('vision.upload');
    if (!/data:image/.test(b)) throw new Error('tidak memvalidasi data URI');
    if (!/analyze\(/.test(b)) throw new Error('tidak memanggil vision.analyze');
    if (!/new Image\(\)/.test(b)) throw new Error('tidak memuat gambar ke <img>');
});

test('distill.setMode memakai engine + memberi tahu UI', () => {
    const b = block('distill.setMode');
    // Handler memakai helper `distill()` yang mengembalikan window.VtfDistill.
    if (!/distill\(\)/.test(b) && !/VtfDistill/.test(b)) throw new Error('tidak memakai engine distill');
    if (!/setMode\('?a\.mode|\bsetMode\(a\.mode\)/.test(b)) throw new Error('tidak memanggil setMode(a.mode)');
    if (!/vtf:distill-mode/.test(b)) throw new Error('tidak mengirim event UI');
});

test('distill.status mengembalikan status engine', () => {
    const b = block('distill.status');
    if (!/status\(\)/.test(b)) throw new Error('tidak memanggil status()');
});

test('distill.collectTraces butuh model aktif (tidak mengarang trace)', () => {
    const b = block('distill.collectTraces');
    if (!/VtfLocalAi/.test(b)) throw new Error('tidak memeriksa model lokal');
    if (!/collectTraces\(/.test(b)) throw new Error('tidak memanggil collectTraces');
    if (!/fail\(/.test(b)) throw new Error('tidak ada jalur gagal eksplisit');
});

test('skema input memakai enum untuk mode', () => {
    if (!/enum: \['native', 'forced', 'auto'\]/.test(block('vision.setMode'))) throw new Error('vision.setMode tanpa enum');
    if (!/enum: \['off', 'light', 'full'\]/.test(block('distill.setMode'))) throw new Error('distill.setMode tanpa enum');
});

console.log('\n' + pass + ' lulus, ' + failures.length + ' gagal');
if (failures.length) process.exit(1);
console.log('test_mcp_surface: OK');
