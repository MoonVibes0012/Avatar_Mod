/* ===== VTuber Forge — tests/test_primitive_variants.js =====
 * Mengunci janji "variasi primitif benar-benar beda".
 *
 * Bug BH-51: menu tekan-lama menampilkan Cube / Rounded Box / Frustum / Plane
 * berorientasi / Humanoid Bone, tetapi beberapa entri memanggil builder yang
 * sama dengan parameter yang diabaikan, sehingga mesh yang dihasilkan identik
 * dan hanya namanya berbeda.
 *
 * Test ini membaca daftar VARIANTS langsung dari js/ui/create_flyout.js
 * (sumber kebenaran yang dipakai UI), membangun setiap varian lewat
 * js/engine/core/geometry.js, lalu menuntut sidik jari geometri yang unik:
 * jumlah vertex, jumlah indeks, dan bounding box.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const GEOMETRY = path.join(ROOT, 'app/src/main/assets/js/engine/core/geometry.js');
const FLYOUT = path.join(ROOT, 'app/src/main/assets/js/ui/create_flyout.js');

const geometry = require(GEOMETRY);

/* ------------------------------------------------------------------ helpers */

function loadVariants() {
    const src = fs.readFileSync(FLYOUT, 'utf8');
    const start = src.indexOf('var VARIANTS = {');
    assert.ok(start > -1, 'VARIANTS tidak ditemukan di create_flyout.js');
    const end = src.indexOf('var overlay', start);
    assert.ok(end > start, 'akhir blok VARIANTS tidak ditemukan');
    const body = src.slice(start, end);
    // `var VARIANTS = {...};` dievaluasi di sandbox tanpa DOM.
    const sandbox = { console };
    vm.createContext(sandbox);
    const value = vm.runInContext(body + '\nVARIANTS;', sandbox);
    assert.ok(value && typeof value === 'object', 'VARIANTS gagal dievaluasi');
    return value;
}

function fingerprint(geo) {
    const pos = geo.positions || geo.pos;
    assert.ok(pos && pos.length, 'geometri tanpa posisi');
    const n = pos.length / 3;
    let minx = Infinity, maxx = -Infinity;
    let miny = Infinity, maxy = -Infinity;
    let minz = Infinity, maxz = -Infinity;
    for (let i = 0; i < n; i++) {
        const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
        if (x < minx) minx = x; if (x > maxx) maxx = x;
        if (y < miny) miny = y; if (y > maxy) maxy = y;
        if (z < minz) minz = z; if (z > maxz) maxz = z;
    }
    const r3 = (v) => Math.round(v * 1000) / 1000;
    return {
        verts: n,
        indices: (geo.indices || []).length,
        bounds: [r3(maxx - minx), r3(maxy - miny), r3(maxz - minz)].join('x'),
        key: n + '|' + (geo.indices || []).length + '|' +
            [r3(maxx - minx), r3(maxy - miny), r3(maxz - minz)].join('x')
    };
}

function sampleNormals(geo, count) {
    const nrm = geo.normals || geo.nrm;
    if (!nrm || !nrm.length) return [];
    const n = nrm.length / 3;
    const step = Math.max(1, Math.floor(n / (count || 8)));
    const out = [];
    for (let i = 0; i < n; i += step) {
        out.push([nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]].map((v) => Math.round(v * 100) / 100).join(','));
    }
    return out.slice(0, count || 8);
}

/* -------------------------------------------------------------------- tests */

const VARIANTS = loadVariants();
const groups = Object.keys(VARIANTS);
const results = [];

console.log('\n== Variasi primitif ==');

assert.ok(groups.length >= 8, 'harus ada minimal 8 grup primitif, dapat ' + groups.length);

groups.forEach((group) => {
    const list = VARIANTS[group];
    assert.ok(Array.isArray(list) && list.length >= 2, 'grup ' + group + ' tanpa variasi');

    const seen = new Map();
    list.forEach((v) => {
        const params = Object.assign({}, v.params || {});
        let geo;
        try {
            geo = geometry.build(v.kind, params);
        } catch (err) {
            assert.fail('varian ' + group + '/' + v.label + ' gagal dibangun: ' + err.message);
        }
        const fp = fingerprint(geo);
        fp.group = group;
        fp.label = v.label;
        fp.kind = v.kind;
        fp.normals = sampleNormals(geo).join(';');
        results.push(fp);

        assert.ok(!seen.has(fp.key), 'varian identik: "' + v.label + '" sama dengan "' +
            seen.get(fp.key) + '" di grup ' + group + ' (vertex/indeks/bounds = ' + fp.key + ')');
        seen.set(fp.key, v.label);
    });
    console.log('  ' + group.padEnd(9) + list.length + ' varian unik: ' +
        list.map((v) => v.label).join(', '));
});

/* Label wajib dari spesifikasi produk. */
const labels = results.map((r) => r.label);
const required = [
    'Cube', 'Rounded Box', 'Torus', 'Cone', 'Frustum', 'UV Sphere',
    'Cylinder', 'Capsule', 'Plane XY', 'Plane Lantai', 'Plane Samping',
    'Humanoid Bone', 'Bone Punggung'
];
const missing = required.filter((l) => labels.indexOf(l) === -1);
assert.deepStrictEqual(missing, [], 'label varian wajib hilang: ' + missing.join(', '));

/* Tiga orientasi plane harus punya normal utama yang berbeda. */
const planes = results.filter((r) => r.kind === 'plane');
assert.ok(planes.length >= 3, 'plane harus punya 3 orientasi');
const planeNormals = planes.map((p) => p.normals);
assert.ok(new Set(planeNormals).size >= 3, 'normal plane XY/lantai/samping harus berbeda');

/* Bone humanoid dan punggung harus berbeda dari bone dasar. */
const bones = results.filter((r) => r.group === 'bone');
assert.ok(bones.length >= 3, 'grup bone minimal 3 varian');
assert.ok(new Set(bones.map((b) => b.key)).size === bones.length, 'varian bone harus unik');

/* Geometri hasil build harus lolos validasi engine. */
results.forEach((r) => {
    if (typeof geometry.validate === 'function') {
        const geo = geometry.build(r.kind, VARIANTS[r.group].find((v) => v.label === r.label).params || {});
        const report = geometry.validate(geo) || { ok: true, issues: [] };
        const issues = Array.isArray(report) ? report : (report.issues || []);
        assert.deepStrictEqual(issues, [], 'geometri tidak valid untuk ' + r.label + ': ' + issues.join(', '));
    }
});

console.log('\n' + results.length + ' varian diperiksa, semuanya unik dan valid.');
console.log('test_primitive_variants: OK');
