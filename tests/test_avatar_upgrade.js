/* ===== VTuber Forge — tests/test_avatar_upgrade.js =====
 * Uji upgrade Avatar Dasar (Fase 5.2) + kompatibilitas Morph Lab (5.3).
 *
 * Yang dijaga:
 *  - proporsi kepala:badan 1:6–1:7 (bukan chibi tak sengaja)
 *  - metrik monoton & masuk akal (bahu > pinggang, lutut di antara pinggul–mata kaki)
 *  - 3 gaya rambut & 3 pakaian benar-benar ada dan warnanya berbeda
 *  - 5 jari × 2 tangan, 2 kaki + sepatu, 2 telinga, kelopak, sudut mulut
 *  - tag Morph Lab (_vtfPartKind/_vtfEyeSide) tetap dipasang
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'app/src/main/assets/js/entities/quick_avatar.js'), 'utf8');
const morph = fs.readFileSync(path.join(ROOT, 'app/src/main/assets/js/morph/morph_studio.js'), 'utf8');

global.window = global;
require(path.join(ROOT, 'app/src/main/assets/js/entities/quick_avatar.js'));
const cat = global.VtfAvatarCatalog;

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('avatar upgrade');

test('katalog mengekspor 3 gaya rambut & 3 pakaian', () => {
    assert.deepStrictEqual(cat.hair, ['short', 'long', 'twin']);
    assert.deepStrictEqual(cat.outfit, ['casual', 'school', 'suit']);
});

test('proporsi kepala:badan antara 1:6 dan 1:7', () => {
    const m = cat.bodyMetrics(1.69);
    const ratio = m.total / m.headHeight;
    assert.strictEqual(m.headRatio, 6.5);
    assert.ok(ratio >= 6 && ratio <= 7, 'rasio ' + ratio);
});

test('metrik tubuh konsisten secara anatomis', () => {
    const m = cat.bodyMetrics(1.69);
    assert.ok(m.headCenter > m.chin, 'pusat kepala di atas dagu');
    assert.ok(m.chin > m.shoulder, 'dagu di atas bahu');
    assert.ok(m.shoulder > m.chest && m.chest > m.waist && m.waist > m.hip, 'torso menurun');
    assert.ok(m.hip > m.knee && m.knee > m.ankle, 'kaki menurun');
    assert.ok(m.shoulderWidth > m.waistWidth, 'bahu lebih lebar dari pinggang');
    assert.ok(m.hipWidth > m.waistWidth, 'pinggul lebih lebar dari pinggang');
});

test('tinggi total berbeda menghasilkan proporsi tetap 1:6.5', () => {
    [1.5, 1.69, 1.9].forEach(h => {
        const m = cat.bodyMetrics(h);
        assert.ok(Math.abs(m.total / m.headHeight - 6.5) < 0.01, 'tinggi ' + h);
    });
});

test('warna 3 outfit berbeda (bukan salinan)', () => {
    const keys = Object.keys(cat.outfitColors);
    assert.deepStrictEqual(keys.sort(), ['casual', 'school', 'suit']);
    const tops = keys.map(k => cat.outfitColors[k].top.join(','));
    assert.strictEqual(new Set(tops).size, 3, 'warna atasan harus unik');
});

test('kode membuat 5 jari per tangan (10 total) + ibu jari', () => {
    const loop = /for \(let f = 0; f < 4; f\+\+\)/.test(SRC);
    assert.ok(loop, 'harus ada loop 4 jari');
    assert.ok(SRC.includes("'IbuJari'"), 'ibu jari harus ada');
    assert.ok(SRC.includes('buildArm(-1)') && SRC.includes('buildArm(1)'), 'dua tangan');
    assert.ok(SRC.includes('JariUjung'), 'jari harus tersegmentasi (2 ruas)');
});

test('kaki punya paha, betis, sepatu, dan ujung sepatu', () => {
    ['Paha', 'Betis', 'Sepatu', 'UjungSepatu'].forEach(k => {
        assert.ok(SRC.includes(k), 'bagian ' + k + ' hilang');
    });
    assert.ok(SRC.includes('buildLeg(-1)') && SRC.includes('buildLeg(1)'));
});

test('wajah lengkap: telinga, kelopak, sudut mulut, hidung, alis, iris, pupil', () => {
    ['TelingaL', 'TelingaR', 'KelopakL', 'KelopakR', 'SudutMulutL', 'SudutMulutR',
        'AlisL', 'AlisR', 'IrisL', 'PupilL'].forEach(k => {
        assert.ok(SRC.includes(k), 'detail wajah ' + k + ' hilang');
    });
    assert.ok(SRC.includes('Hidung kecil di depan') || SRC.includes('hidung'), 'hidung');
});

test('tiga gaya rambut punya geometri masing-masing', () => {
    assert.ok(SRC.includes("hairStyle === 'long'"));
    assert.ok(SRC.includes("hairStyle === 'twin'"));
    assert.ok(SRC.includes('RambutBelakang'), 'gaya long butuh panel belakang');
    assert.ok(SRC.includes('TwinTail'), 'gaya twin butuh ekor');
    assert.ok(SRC.includes('Poni'), 'gaya short butuh poni');
});

test('tag Morph Lab tetap dipasang pada mata & mulut', () => {
    assert.ok(SRC.includes("_vtfPartKind = 'eye'"));
    assert.ok(SRC.includes("_vtfEyeSide = pair[0]"));
    assert.ok(SRC.includes("_vtfPartKind = 'mouth'"));
});

test('Morph Lab mendukung blink L/R & mouth A/I/U/E/O', () => {
    ['blinkL', 'blinkR', 'mouthA', 'mouthI', 'mouthU', 'mouthE', 'mouthO'].forEach(k => {
        assert.ok(morph.includes(k), 'morph ' + k + ' tidak ada di Morph Lab');
    });
});

test('createQuickAvatar menerima opsi gaya tanpa merusak pemanggilan lama', () => {
    assert.ok(/function createQuickAvatar\(opts\)/.test(SRC));
    assert.ok(SRC.includes('opts && opts.hair'), 'opsi hair dibaca');
    assert.ok(SRC.includes('opts && opts.outfit'), 'opsi outfit dibaca');
});

test('material rambut punya gloss tinggi & backface mati', () => {
    assert.ok(/mat\(hair, 0\.62/.test(SRC), 'gloss rambut ≥0.6');
    assert.ok(SRC.includes('CULLFACE_NONE'), 'cangkang rambut harus tanpa culling');
});

console.log('');
if (failures.length) {
    console.error(failures.length + ' uji gagal: ' + failures.join(', '));
    process.exitCode = 1;
} else {
    console.log(pass + ' assertion lulus');
}
