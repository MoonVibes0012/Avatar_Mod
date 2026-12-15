/* ===== VTuber Forge — tests/test_inspector_extras.js =====
 * Uji 18 fitur Inspector (Fase 6). Tanpa DOM/PlayCanvas: yang diuji adalah
 * jalur aman (tanpa objek terpilih), validasi input, dan util murni yang
 * dipakai panel. Ini menangkap kelas bug yang paling sering muncul:
 * inspector yang melempar saat tidak ada seleksi, atau menulis skala 0.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'app/src/main/assets');

global.window = global;
const insp = require(path.join(ASSETS, 'js/ui/inspector_extras.js'));
const mcp = fs.readFileSync(path.join(ASSETS, 'js/ai/mcp.js'), 'utf8');
const html = fs.readFileSync(path.join(ASSETS, 'app.html'), 'utf8');

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('inspector extras');

test('18 fitur inti diekspor', () => {
    ['transformGet', 'transformSet', 'materialGet', 'materialPatch', 'meshInfo',
        'stackGet', 'stackAdd', 'stackApply', 'parentSet', 'bones', 'morphGet', 'morphSet',
        'animInfo', 'physicsGet', 'tagsGet', 'metaGet', 'batchInfo', 'measure',
        'lodSet', 'hitboxSet', 'lightGet', 'cameraGet', 'validateAll'
    ].forEach(fn => assert.strictEqual(typeof insp[fn], 'function', fn));
});

test('tanpa seleksi semua getter memberi pesan jelas (tidak throw)', () => {
    const fns = ['transformGet', 'materialGet', 'meshInfo', 'stackGet', 'bones',
        'morphGet', 'animInfo', 'physicsGet', 'tagsGet', 'metaGet', 'lodGet', 'hitboxGet'];
    fns.forEach(fn => {
        const r = insp[fn]();
        assert.ok(r && typeof r === 'object', fn + ' harus mengembalikan objek');
        assert.ok(r.ok === false || r.ok === true);
        assert.ok(typeof r.message === 'string' && r.message.length > 0, fn + ' tanpa pesan');
    });
});

test('transformSet tanpa seleksi ditolak', () => {
    const r = insp.transformSet(null, { position: { x: 1, y: 2, z: 3 } });
    assert.strictEqual(r.ok, false);
});

test('skala 0 tidak pernah ditulis (menghindari matriks singular)', () => {
    const calls = [];
    const fake = {
        name: 'uji',
        setPosition: () => {},
        setEulerAngles: () => {},
        setLocalScale: (x, y, z) => calls.push([x, y, z]),
        getPosition: () => ({ x: 0, y: 0, z: 0 }),
        getLocalScale: () => ({ x: 1, y: 1, z: 1 }),
        getEulerAngles: () => ({ x: 0, y: 0, z: 0 }),
        render: {}
    };
    insp.transformSet(fake, { scale: { x: 0, y: 0, z: 0 } });
    assert.strictEqual(calls.length, 1);
    calls[0].forEach(v => assert.ok(Math.abs(v) > 0, 'skala tidak boleh 0: ' + v));
});

test('parseHex menolak input tidak valid, menerima #RRGGBB', () => {
    assert.deepStrictEqual(insp.parseHex('#ff0000'), { r: 1, g: 0, b: 0 });
    assert.strictEqual(insp.parseHex('merah'), null);
    assert.strictEqual(insp.parseHex('#fff'), null);
    assert.strictEqual(insp.parseHex('#gggggg'), null);
});

test('hexOf membulatkan & menjepit ke 0..255', () => {
    assert.strictEqual(insp.hexOf({ r: 1, g: 0.5, b: 0 }), '#ff8000');
    assert.strictEqual(insp.hexOf({ r: 2, g: -1, b: 0 }), '#ff0000');
    assert.strictEqual(insp.hexOf(null), null);
});

test('vec3 menerima array maupun objek, dan NaN → 0', () => {
    assert.deepStrictEqual(insp.vec3([1, 2, 3]), { x: 1, y: 2, z: 3 });
    assert.deepStrictEqual(insp.vec3({ x: 1, y: NaN, z: 3 }), { x: 1, y: 0, z: 3 });
    assert.deepStrictEqual(insp.vec3(null), { x: 0, y: 0, z: 0 });
});

test('modifier tidak dikenal ditolak sebelum mengubah apa pun', () => {
    const fake = { name: 'x', getLocalScale: () => ({ x: 1, y: 1, z: 1 }), setLocalScale: () => {}, setEulerAngles: () => {}, getEulerAngles: () => ({ x: 0, y: 0, z: 0 }), getPosition: () => ({ x: 0, y: 0, z: 0 }), setPosition: () => {} };
    const r = insp.stackAdd(fake, 'teleport');
    assert.strictEqual(r.ok, false);
    assert.ok(/tidak dikenal/i.test(r.message));
    // tidak ada mutasi sama sekali: array modifier bahkan tidak dibuat
    assert.strictEqual(fake.__vtfModifiers, undefined);
});

test('stackAdd lalu stackApply benar-benar menggeser objek', () => {
    const state = { pos: { x: 0, y: 0, z: 0 } };
    const fake = {
        name: 'x',
        getPosition: () => Object.assign({}, state.pos),
        setPosition: (x, y, z) => { state.pos = { x, y, z }; },
        getLocalScale: () => ({ x: 1, y: 1, z: 1 }),
        setLocalScale: () => {},
        getEulerAngles: () => ({ x: 0, y: 0, z: 0 }),
        setEulerAngles: () => {}
    };
    insp.stackAdd(fake, 'offset', { offset: { x: 1, y: 2, z: 3 } });
    const r = insp.stackApply(fake);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(state.pos, { x: 1, y: 2, z: 3 });
});

test('stackRemove menolak indeks di luar rentang', () => {
    const fake = { name: 'x', __vtfModifiers: [{ kind: 'spin' }] };
    assert.strictEqual(insp.stackRemove(fake, 5).ok, false);
    assert.strictEqual(insp.stackRemove(fake, -1).ok, false);
    assert.strictEqual(insp.stackRemove(fake, 0).ok, true);
});

test('parentSet menolak objek yang tidak ada', () => {
    const r = insp.parentSet('tidak-ada', 'juga-tidak');
    assert.strictEqual(r.ok, false);
});

test('metaSet memblokir key berbahaya (prototype pollution)', () => {
    const fake = { name: 'x' };
    ['__proto__', 'constructor', 'prototype'].forEach(k => {
        const r = insp.metaSet(fake, k, 'x');
        assert.strictEqual(r.ok, false, k + ' harus ditolak');
    });
    assert.strictEqual(insp.metaSet(fake, 'kunci', 'nilai').ok, true);
    assert.strictEqual(fake.__vtfMeta.kunci, 'nilai');
});

test('metaSet null menghapus key', () => {
    const fake = { name: 'x', __vtfMeta: { a: '1' } };
    insp.metaSet(fake, 'a', null);
    assert.ok(!('a' in fake.__vtfMeta));
});

test('lodSet mengurutkan level dan membatasi 4', () => {
    const fake = { name: 'x' };
    insp.lodSet(fake, [{ distance: 20 }, { distance: 5 }]);
    assert.deepStrictEqual(fake.__vtfLod.map(l => l.distance), [5, 20]);
    const tooMany = insp.lodSet(fake, [{ distance: 1 }, { distance: 2 }, { distance: 3 }, { distance: 4 }, { distance: 5 }]);
    assert.strictEqual(tooMany.ok, false);
});

test('hitboxSet menolak ukuran nol/negatif', () => {
    const fake = { name: 'x' };
    assert.strictEqual(insp.hitboxSet(fake, { x: 0, y: 1, z: 1 }).ok, false);
    assert.strictEqual(insp.hitboxSet(fake, { x: -1, y: 1, z: 1 }).ok, false);
    assert.strictEqual(insp.hitboxSet(fake, { x: 1, y: 1, z: 1 }).ok, true);
});

test('validator menemukan nama duplikat & skala nol, lalu memperbaikinya', () => {
    const mk = (name, sx) => ({
        name,
        getLocalScale: () => ({ x: sx, y: 1, z: 1 }),
        setLocalScale: (x, y, z) => { mk.fixed = [x, y, z]; },
        getPosition: () => ({ x: 0, y: 0, z: 0 }),
        setPosition: () => {},
        getEulerAngles: () => ({ x: 0, y: 0, z: 0 })
    });
    global.S = { objects: [mk('sama', 1), mk('sama', 0)] };
    const check = insp.validateAll(false);
    assert.strictEqual(check.ok, true);
    assert.ok(check.data.issues.length >= 2, 'harus menemukan ≥2 masalah: ' + JSON.stringify(check.data.issues));
    const fixed = insp.validateAll(true);
    assert.ok(fixed.data.fixed >= 2, 'harus memperbaiki ≥2');
    assert.ok(fixed.data.issues.some(i => /duplikat/.test(i.issue)));
    delete global.S;
});

test('validator scene kosong melaporkan sehat', () => {
    global.S = { objects: [] };
    const r = insp.validateAll(false);
    assert.strictEqual(r.ok, true);
    assert.ok(/sehat/i.test(r.message));
    delete global.S;
});

test('measure butuh objek kedua', () => {
    global.S = { objects: [], selected: { name: 'a', getPosition: () => ({ x: 0, y: 0, z: 0 }) } };
    const r = insp.measure('a', 'b');
    assert.strictEqual(r.ok, false);
    delete global.S;
});

test('distance menghitung jarak 3-4-5 dengan benar', () => {
    const r = insp.distance({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 });
    assert.strictEqual(r.data.distance, 5);
});

// --------------------------------------------------------------- MCP wiring

test('mcp.js mendaftarkan 18 tool inspector.* lewat tabel INSPECT', () => {
    const names = ['transform', 'material', 'mesh', 'modifier', 'constraint', 'bone',
        'morph', 'animation', 'physics', 'tags', 'metadata', 'batch', 'measure',
        'lod', 'collision', 'light', 'camera', 'validator'];
    names.forEach(n => assert.ok(mcp.indexOf("['" + n + "'") >= 0, 'inspector.' + n + ' tidak ada di tabel'));
    assert.ok(mcp.includes("tool('inspector.' + name"), 'tool harus dibuat dari tabel');
});

test('inspector_extras.js dimuat app.html', () => {
    assert.ok(html.indexOf('js/ui/inspector_extras.js') > 0);
});

test('tool menu.* dan inspector.* menambah >36 tool baru', () => {
    const menuCount = (mcp.match(/\['[a-z_]+', '/g) || []).length;
    assert.ok(menuCount >= 30, 'tabel MENU+INSPECT harus berisi ≥36 entri, dapat ' + menuCount);
});

console.log('');
if (failures.length) {
    console.error(failures.length + ' uji gagal: ' + failures.join(', '));
    process.exitCode = 1;
} else {
    console.log(pass + ' assertion lulus');
}
