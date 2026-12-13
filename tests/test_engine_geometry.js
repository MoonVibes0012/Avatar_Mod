/* ===== VTuber Forge — tests/test_engine_geometry.js =====
 * Menguji generator primitif bersama (bug #3 & #7):
 *   - winding CCW konsisten untuk seluruh primitif
 *   - tidak ada segitiga degenerate / indeks di luar jangkauan
 *   - parameter dibatasi (MAX_SEG / MAX_RING / MAX_VERTICES) sebelum build
 */
'use strict';

const assert = require('assert');
const G = require('../app/src/main/assets/js/engine/core/geometry.js');

let pass = 0;
function test(name, fn) {
    try {
        fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        console.error('  ✗ ' + name + '\n    ' + e.message);
        process.exitCode = 1;
    }
}

const KINDS = ['box', 'roundedBox', 'sphere', 'cylinder', 'cone', 'torus', 'capsule', 'plane', 'bone', 'humanoidBone'];

console.log('geometry: primitif & winding');

KINDS.forEach((kind) => {
    test(kind + ' menghasilkan geometri valid', () => {
        const geo = G.build(kind, {});
        const v = G.validate(geo);
        assert.ok(v.ok, kind + ' tidak valid: ' + v.issues.join('; '));
        assert.ok(geo.stats.vertices > 0, 'tanpa vertex');
        assert.ok(geo.stats.triangles > 0, 'tanpa segitiga');
        assert.strictEqual(geo.stats.windingFixed, 0, kind + ' masih butuh auto-fix winding (urutan dasar salah)');
        // Kutub UV-sphere/kapsul memang menghasilkan quad runtuh; itu dibuang
        // oleh finalize(), jadi hasil akhir tidak boleh punya degenerate.
        if (geo.stats.degenerateDropped > 0) {
            assert.ok(['sphere', 'capsule'].indexOf(kind) !== -1, kind + ' tidak boleh punya degenerate');
        }
        assert.strictEqual(geo.indices.length % 3, 0, 'indeks bukan kelipatan 3');
    });
});

test('semua indeks berada dalam jangkauan vertex', () => {
    KINDS.forEach((kind) => {
        const geo = G.build(kind, {});
        const max = geo.positions.length / 3;
        geo.indices.forEach((i) => assert.ok(i >= 0 && i < max, kind + ': indeks ' + i + ' >= ' + max));
    });
});

test('setiap segitiga punya normal geometri searah normal vertex', () => {
    KINDS.forEach((kind) => {
        const g = G.build(kind, { segments: 12, rings: 8 });
        const p = g.positions, n = g.normals, idx = g.indices;
        for (let i = 0; i < idx.length; i += 3) {
            const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
            const e1 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
            const e2 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
            const cr = [
                e1[1] * e2[2] - e1[2] * e2[1],
                e1[2] * e2[0] - e1[0] * e2[2],
                e1[0] * e2[1] - e1[1] * e2[0]
            ];
            const vn = [n[a] + n[b] + n[c], n[a + 1] + n[b + 1] + n[c + 1], n[a + 2] + n[b + 2] + n[c + 2]];
            const dot = cr[0] * vn[0] + cr[1] * vn[1] + cr[2] * vn[2];
            assert.ok(dot > 0, kind + ' tri#' + (i / 3) + ' winding terbalik (dot=' + dot + ')');
        }
    });
});

test('segmen & ring dibatasi sebelum build', () => {
    const huge = G.build('sphere', { segments: 999999, rings: 999999 });
    assert.ok(huge.stats.vertices <= G.LIMITS.MAX_VERTICES, 'vertex melebihi batas');
    const tiny = G.build('torus', { segments: 0, rings: 0 });
    assert.ok(tiny.stats.triangles > 0, 'torus dengan segmen 0 harus jatuh ke minimum');
    const cl = G.build('cylinder', { segments: 10000 });
    assert.ok(cl.stats.triangles <= G.LIMITS.MAX_SEG * 4 + 10, 'segmen silinder tidak di-clamp');
});

test('parameter tidak valid jatuh ke default, bukan NaN', () => {
    const geo = G.build('box', { width: 'abc', height: null, depth: NaN });
    geo.positions.forEach((v) => assert.ok(Number.isFinite(v), 'posisi NaN pada box'));
    const g2 = G.build('capsule', { radius: -5, height: -3 });
    g2.positions.forEach((v) => assert.ok(Number.isFinite(v), 'posisi NaN pada capsule'));
});

test('fixed winding helper menukar arah bila normal berlawanan', () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const flipped = G.fixWinding(pos, nrm, [0, 2, 1]); // CW dilihat dari +Z
    assert.strictEqual(flipped.flipped, 1);
    assert.deepStrictEqual(Array.from(flipped.indices), [0, 1, 2]);
});

test('primitif tak dikenal ditolak dengan pesan jelas', () => {
    assert.throws(() => G.build('banana', {}), /tidak dikenal/);
    assert.strictEqual(G.kindExists('torus'), true);
    assert.strictEqual(G.kindExists('banana'), false);
});

test('describe() memuat cone, torus, plane (kategori baru)', () => {
    const kinds = G.describe().map((d) => d.kind);
    ['cone', 'torus', 'plane'].forEach((k) => assert.ok(kinds.indexOf(k) !== -1, 'kategori ' + k + ' hilang'));
});

console.log('\n' + pass + ' pengujian geometri lulus' + (process.exitCode ? ' (dengan kegagalan)' : ''));
