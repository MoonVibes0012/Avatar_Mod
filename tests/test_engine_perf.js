/* ===== VTuber Forge — tests/test_engine_perf.js =====
 * Uji optimasi engine JS: object pool + cache geometri + pengukur frame.
 *
 * Yang dijaga: cache TIDAK boleh mengembalikan buffer yang salah untuk
 * parameter berbeda, dan pool TIDAK boleh membocorkan field node lama.
 */
'use strict';

const assert = require('assert');
const {
    ObjectPool, GeometryCache, FrameMeter, signature, geoBytes
} = require('../app/src/main/assets/js/engine/core/perf.js');
const Geometry = require('../app/src/main/assets/js/engine/core/geometry.js');
const { createEngine } = require('../app/src/main/assets/js/engine/core/engine.js');
const { NullAdapter } = require('../app/src/main/assets/js/engine/core/adapters/null.js');

let pass = 0;
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) {
        console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n    '));
        process.exitCode = 1;
    }
}

console.log('engine perf');

test('ObjectPool memakai ulang objek yang dilepas', () => {
    let n = 0;
    const pool = new ObjectPool({ factory: () => ({ i: ++n }), max: 4 });
    const a = pool.acquire();
    pool.release(a);
    const b = pool.acquire();
    assert.strictEqual(a, b, 'objek yang sama harus dipakai ulang');
    assert.strictEqual(n, 1, 'factory hanya sekali');
    assert.strictEqual(pool.stats().hitRate, 0.5);
});

test('ObjectPool menghormati batas kapasitas', () => {
    const pool = new ObjectPool({ factory: () => ({}), max: 2 });
    const items = [pool.acquire(), pool.acquire(), pool.acquire(), pool.acquire()];
    items.forEach((i) => pool.release(i));
    assert.strictEqual(pool.free.length, 2);
});

test('ObjectPool nonaktif selalu membuat objek baru', () => {
    let n = 0;
    const pool = new ObjectPool({ factory: () => ({ i: ++n }), enabled: false });
    const a = pool.acquire(); pool.release(a); const b = pool.acquire();
    assert.notStrictEqual(a, b);
});

test('reset pool membersihkan referensi berat', () => {
    const pool = new ObjectPool({
        factory: () => ({ geometry: null, tags: [] }),
        reset: (o) => { o.geometry = null; o.tags.length = 0; }
    });
    const o = pool.acquire();
    o.geometry = { huge: true };
    o.tags.push('x');
    pool.release(o);
    const again = pool.acquire();
    assert.strictEqual(again.geometry, null);
    assert.strictEqual(again.tags.length, 0);
});

test('signature stabil terhadap urutan parameter', () => {
    assert.strictEqual(signature('box', { a: 1, b: 2 }), signature('box', { b: 2, a: 1 }));
    assert.notStrictEqual(signature('box', { a: 1 }), signature('sphere', { a: 1 }));
});

test('signature membulatkan angka halus', () => {
    assert.strictEqual(signature('sphere', { r: 0.50001 }), signature('sphere', { r: 0.5 }));
    assert.notStrictEqual(signature('sphere', { r: 0.51 }), signature('sphere', { r: 0.5 }));
});

test('GeometryCache berbagi hasil untuk parameter sama', () => {
    const cache = new GeometryCache({ maxEntries: 4 });
    let built = 0;
    const build = (kind, p) => { built++; return { positions: new Float32Array(3), kind }; };
    const a = cache.get('box', { size: 1 }, build);
    const b = cache.get('box', { size: 1 }, build);
    assert.strictEqual(a, b);
    assert.strictEqual(built, 1, 'build hanya sekali');
    assert.strictEqual(cache.stats().hits, 1);
});

test('GeometryCache memisahkan parameter berbeda', () => {
    const cache = new GeometryCache();
    const build = (kind, p) => ({ id: kind + p.size });
    const a = cache.get('box', { size: 1 }, build);
    const b = cache.get('box', { size: 2 }, build);
    assert.notStrictEqual(a.id, b.id);
});

test('GeometryCache mengevakuasi entri terlama saat penuh', () => {
    const cache = new GeometryCache({ maxEntries: 2 });
    const build = (k, p) => ({ n: p.n });
    cache.get('x', { n: 1 }, build);
    cache.get('x', { n: 2 }, build);
    cache.get('x', { n: 3 }, build);
    assert.strictEqual(cache.stats().entries, 2);
    assert.strictEqual(cache.map[signature('x', { n: 1 })], undefined, 'entri tertua keluar');
});

test('GeometryCache memakai hitungan byte', () => {
    const geo = { positions: new Float32Array(400), indices: new Uint16Array(400) };
    assert.ok(geoBytes(geo) > 2000);
    const cache = new GeometryCache({ maxBytes: 5000, maxEntries: 10 });
    cache.get('big', { n: 1 }, () => geo);
    // geometri > maxBytes/4 tidak disimpan
    assert.strictEqual(cache.stats().entries, 0);
});

test('Geometry.build memakai cache lintas pemanggilan', () => {
    Geometry.clearCache();
    const a = Geometry.build('sphere', { radius: 0.5, segments: 16, rings: 8 });
    const b = Geometry.build('sphere', { radius: 0.5, segments: 16, rings: 8 });
    assert.strictEqual(a, b, 'objek geometri harus sama');
    const c = Geometry.build('sphere', { radius: 0.7, segments: 16, rings: 8 });
    assert.notStrictEqual(a, c);
    const stats = Geometry.cacheStats();
    assert.strictEqual(stats.hits, 1);
    assert.ok(stats.bytes > 0);
});

test('Geometry cache bisa dimatikan dan dibersihkan', () => {
    Geometry.setCacheEnabled(false);
    const a = Geometry.build('box', { size: 1 });
    const b = Geometry.build('box', { size: 1 });
    assert.notStrictEqual(a, b, 'tanpa cache objek baru');
    Geometry.setCacheEnabled(true);
    Geometry.clearCache();
    assert.strictEqual(Geometry.cacheStats().entries, 0);
});

test('scene mendaur-ulang objek node setelah remove', () => {
    const engine = createEngine({ adapter: new NullAdapter(), historyLimit: 5 });
    engine.history.reset();
    const a = engine.scene.create({ kind: 'box', name: 'Kotak', tags: ['lama'] });
    const objA = a;
    engine.scene.remove(a.id);
    const b = engine.scene.create({ kind: 'sphere', name: 'Bola', tags: ['baru'] });
    assert.strictEqual(b, objA, 'objek node harus dipakai ulang');
    assert.strictEqual(b.name, 'Bola');
    assert.strictEqual(b.type, 'mesh');
    assert.strictEqual(b.geometry.kind, 'sphere');
    assert.deepStrictEqual(b.tags, ['baru'], 'tag lama tidak boleh bocor');
    assert.strictEqual(b.parent, null);
});

test('node yang didaur ulang punya id unik baru', () => {
    const engine = createEngine({ adapter: new NullAdapter(), historyLimit: 5 });
    engine.history.reset();
    const a = engine.scene.create({ kind: 'box' });
    const idA = a.id;
    engine.scene.remove(a.id);
    const b = engine.scene.create({ kind: 'box' });
    assert.notStrictEqual(b.id, idA);
    assert.ok(engine.scene.get(b.id), 'node baru terdaftar');
});

test('keepRefs mencegah daur ulang saat pemanggil masih memakai referensi', () => {
    const engine = createEngine({ adapter: new NullAdapter(), historyLimit: 5 });
    engine.history.reset();
    const a = engine.scene.create({ kind: 'box', name: 'Tetap' });
    engine.scene.remove(a.id, { keepRefs: true });
    const b = engine.scene.create({ kind: 'box', name: 'Baru' });
    assert.notStrictEqual(a, b);
    assert.strictEqual(a.name, 'Tetap', 'referensi lama tidak boleh berubah');
});

test('FrameMeter menghaluskan fps tanpa alokasi', () => {
    const m = new FrameMeter(0.5);
    m.tick(0); // baseline
    let t = 0;
    for (let i = 0; i < 10; i++) { t += 16.7; m.tick(t); }
    assert.ok(m.fps > 55 && m.fps < 65, 'fps sekitar 60: ' + m.fps);
    assert.strictEqual(m.frames, 11);
    assert.ok(m.worstMs > 0);
    m.reset();
    assert.strictEqual(m.frames, 0);
});

console.log('');
if (process.exitCode) console.error('ADA UJI GAGAL');
else console.log(pass + ' uji lulus');
