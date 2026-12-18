/* ===== VTuber Forge — tests/test_image_to_3d.js =====
 * Mengunci pipeline Forced Vision → primitif 3D.
 *
 * Yang diuji bukan "apakah hasilnya cantik", tetapi kontrak yang mudah rusak
 * diam-diam:
 *   - gambar satu warna tidak boleh melahirkan enam bagian anatomi palsu
 *   - gambar figur harus melahirkan kepala + badan + 2 lengan + 2 kaki
 *   - gambar acak tidak boleh melempar error (tombol harus selalu bereaksi)
 *   - spec harus deterministik (gambar sama → spec sama)
 *   - apply() memakai host yang disuntik, jadi bisa diuji tanpa WebGL
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const V = require(path.join(ROOT, 'app/src/main/assets/js/ai/vision_agent.js'));
const I = require(path.join(ROOT, 'app/src/main/assets/js/ai/image_to_3d_engine.js'));

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}
async function testAsync(name, fn) {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

// ---------------------------------------------------------------- sintesis

/** Kanvas kecil RGBA dengan pelukis sederhana (tanpa canvas/DOM). */
function canvas(w, h, bg) {
    const data = new Uint8ClampedArray(w * h * 4);
    function put(x, y, c) {
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        const i = (y * w + x) * 4;
        data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
    function fill(c) { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, c); }
    function rect(x0, y0, x1, y1, c) { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) put(x, y, c); }
    function ellipse(cx, cy, rx, ry, c) {
        for (let y = cy - ry; y <= cy + ry; y++) {
            for (let x = cx - rx; x <= cx + rx; x++) {
                const dx = (x - cx) / rx, dy = (y - cy) / ry;
                if (dx * dx + dy * dy <= 1) put(x, y, c);
            }
        }
    }
    fill(bg);
    return { width: w, height: h, data, put, fill, rect, ellipse };
}

const WHITE = [246, 246, 246];
const GREEN = [47, 174, 74];
const SKIN = [232, 190, 160];

/** Figur manusia sederhana: kepala (kulit), badan, 2 lengan, 2 kaki. */
function figureCanvas() {
    const c = canvas(64, 96, WHITE);
    c.ellipse(32, 20, 10, 11, SKIN);          // kepala
    c.rect(24, 31, 41, 60, GREEN);            // badan
    c.rect(15, 33, 23, 58, SKIN);             // lengan kiri
    c.rect(42, 33, 50, 58, SKIN);             // lengan kanan
    c.rect(25, 60, 31, 92, [47, 60, 120]);    // kaki kiri
    c.rect(34, 60, 40, 92, [47, 60, 120]);    // kaki kanan
    // rambut gelap di atas kepala
    c.ellipse(32, 13, 10, 6, [40, 34, 52]);
    return c;
}

function noiseCanvas(seed) {
    const c = canvas(32, 32, [128, 128, 128]);
    let s = seed || 7;
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            s = (s * 1103515245 + 12345) & 0x7fffffff;
            const v = s % 256;
            c.put(x, y, [v, (v * 3) % 256, (v * 7) % 256]);
        }
    }
    return c;
}

function hexRgb(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex));
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// ------------------------------------------------------------------- uji

console.log('image-to-3d');

test('gambar solid merah → satu objek, bukan anatomi palsu', () => {
    const c = canvas(32, 32, [224, 30, 30]);
    const f = V.analyze(c);
    const spec = I.buildSpec(f);
    assert.strictEqual(spec.kind, 'solid', 'kind harus solid');
    assert.strictEqual(spec.parts.length, 1, 'hanya satu objek');
    const rgb = hexRgb(spec.parts[0].color);
    assert.ok(rgb && rgb[0] > 180 && rgb[1] < 80 && rgb[2] < 80, 'warna harus merah: ' + spec.parts[0].color);
});

test('gambar figur → kepala, badan, 2 lengan, 2 kaki', () => {
    const f = V.analyze(figureCanvas());
    const spec = I.buildSpec(f);
    assert.strictEqual(spec.kind, 'figure', 'kind harus figure (dapat ' + spec.kind + ')');
    const roles = spec.parts.map((p) => p.role);
    ['head', 'body', 'armL', 'armR', 'legL', 'legR'].forEach((r) => {
        assert.ok(roles.indexOf(r) >= 0, 'bagian "' + r + '" harus ada; dapat: ' + roles.join(','));
    });
    assert.ok(spec.parts.length >= 6, 'minimal 6 objek, dapat ' + spec.parts.length);
    // badan memakai warna hijau dominan
    const body = spec.parts.find((p) => p.role === 'body');
    const rgb = hexRgb(body.color);
    assert.ok(rgb[1] > rgb[0] && rgb[1] > rgb[2], 'badan harus hijau dominan: ' + body.color);
});

test('bagian punya posisi & skala yang masuk akal (tidak NaN, tidak 0)', () => {
    const spec = I.buildSpec(V.analyze(figureCanvas()));
    spec.parts.forEach((p) => {
        p.pos.concat(p.scale).forEach((n) => {
            assert.ok(typeof n === 'number' && isFinite(n), p.name + ': angka tidak valid');
        });
        p.scale.forEach((n) => assert.ok(n > 0, p.name + ': skala harus positif'));
    });
});

test('kepala berada di atas badan', () => {
    const spec = I.buildSpec(V.analyze(figureCanvas()));
    const head = spec.parts.find((p) => p.role === 'head');
    const body = spec.parts.find((p) => p.role === 'body');
    assert.ok(head.pos[1] > body.pos[1], 'kepala (' + head.pos[1] + ') harus di atas badan (' + body.pos[1] + ')');
});

test('gambar acak → tidak melempar, tetap menghasilkan objek fallback', () => {
    const spec = I.buildSpec(V.analyze(noiseCanvas(11)));
    assert.ok(spec.ok, 'spec harus ok');
    assert.ok(spec.parts.length >= 1, 'minimal satu objek');
    assert.ok(['fallback', 'shape'].indexOf(spec.kind) >= 0, 'kind harus fallback/shape, dapat ' + spec.kind);
});

test('spec deterministik untuk gambar yang sama', () => {
    const f = V.analyze(figureCanvas());
    assert.deepStrictEqual(I.buildSpec(f), I.buildSpec(f));
});

test('features kosong → error jelas, bukan TypeError', () => {
    assert.throws(() => I.buildSpec(null), /features kosong/);
});

test('apply() memakai host yang disuntik (tanpa WebGL)', () => {
    const spec = I.buildSpec(V.analyze(figureCanvas()));
    const made = [];
    const host = {
        addObj: (type, name) => {
            const e = {
                name, type,
                pos: [0, 0, 0], scale: [1, 1, 1], rot: [0, 0, 0], color: null,
                setPosition(x, y, z) { this.pos = [x, y, z]; },
                setLocalScale(x, y, z) { this.scale = [x, y, z]; },
                setEulerAngles(x, y, z) { this.rot = [x, y, z]; }
            };
            made.push(e);
            return e;
        },
        setColor: (e, hex) => { e.color = hex; return true; }
    };
    const res = I.apply(spec, host);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.created.length, spec.parts.length, 'semua bagian dibuat');
    assert.strictEqual(made.length, spec.parts.length);
    assert.deepStrictEqual(res.errors, []);
    const body = made.find((e) => e.name === 'Badan');
    assert.ok(body && body.color, 'warna badan terterap');
    assert.deepStrictEqual(body.pos, spec.parts.find((p) => p.role === 'body').pos);
});

test('apply() tanpa editor → gagal jujur, bukan crash', () => {
    const spec = I.buildSpec(V.analyze(figureCanvas()));
    const res = I.apply(spec, { addObj: null });
    assert.strictEqual(res.ok, false);
    assert.ok(/editor tidak siap/.test(res.errors[0]), 'pesan harus jelas: ' + res.errors[0]);
});

test('apply() dengan satu objek gagal → sisanya tetap dibuat', () => {
    const spec = I.buildSpec(V.analyze(figureCanvas()));
    let n = 0;
    const host = {
        addObj: () => {
            n++;
            if (n === 2) throw new Error('mesh habis');
            return { setPosition() {}, setLocalScale() {}, setEulerAngles() {} };
        },
        setColor: () => true
    };
    const res = I.apply(spec, host);
    assert.ok(res.ok, 'masih ada objek yang berhasil');
    assert.strictEqual(res.created.length, spec.parts.length - 1);
    assert.ok(/mesh habis/.test(res.errors.join(' ')), 'error bagian yang gagal dilaporkan');
});

test('readout & status mengikuti preferensi', () => {
    I.setMode('off');
    assert.ok(/Off/.test(I.readout()), 'readout off: ' + I.readout());
    I.setMode('on');
    assert.ok(/Aktif/.test(I.readout()), 'readout on: ' + I.readout());
    const st = I.status();
    assert.strictEqual(st.version, 'i2d/1');
    assert.strictEqual(st.mode, 'on');
});

test('summaryText & panelModel konsisten dengan spec', () => {
    const spec = I.buildSpec(V.analyze(figureCanvas()));
    const s = I.summaryText(spec);
    assert.ok(new RegExp(spec.parts.length + ' objek').test(s), 'ringkasan memuat jumlah objek: ' + s);
    const pm = I.panelModel(spec);
    assert.strictEqual(pm.parts.length, spec.parts.length);
    assert.strictEqual(pm.kind, spec.kind);
    assert.ok(pm.palette && pm.palette.skin, 'palet memuat warna kulit');
});

(async () => {
    await testAsync('build() = buildSpec + apply dalam satu panggilan', async () => {
        const made = [];
        const host = { addObj: (t, n) => { made.push(n); return { setPosition() {}, setLocalScale() {}, setEulerAngles() {} }; }, setColor: () => true };
        const res = I.build(V.analyze(figureCanvas()), host);
        assert.ok(res.ok);
        assert.strictEqual(made.length, res.spec.parts.length);
    });

    const total = pass + failures.length;
    console.log('\n' + (failures.length ? '✗ ' : '✓ ') + pass + '/' + total + ' uji lulus');
    if (failures.length) {
        console.error('Gagal: ' + failures.join(', '));
        process.exit(1);
    }
})();
