/* ===== VTuber Forge — tests/test_effort_engine.js =====
 * Mengunci "Pengaturan Upaya" (Effort Settings).
 *
 * Yang dijaga:
 *   1. lima tingkat punya mapping yang benar-benar berbeda (bukan label kosong);
 *   2. tingkat Render/hemat tidak mematikan NLU fallback (Level 3 escalation
 *      harus tetap hidup walau LLM dimatikan pengguna);
 *   3. override manual menang atas preset, dibatasi nilai wajar, dan bisa
 *      di-reset;
 *   4. pilihan bertahan setelah "aplikasi dibuka ulang" (localStorage);
 *   5. parameter yang dikirim ke sampler native sama dengan yang tampil di UI.
 */
'use strict';

const assert = require('assert');
const path = require('path');

/* Modul membaca `window.localStorage` saat dimuat. Di Node, `window` tidak ada,
 * jadi kita sediakan tiruan minimal supaya jalur persistensi ikut teruji. */
const store = new Map();
global.window = {
    localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); }
    }
};

const ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'app/src/main/assets/js/ai/effort_engine.js'));

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('effort engine');

test('lima tingkat, urutan dari hemat ke maksimal', () => {
    assert.deepStrictEqual(E.ORDER, ['low', 'medium', 'high', 'veryhigh', 'ultra']);
    assert.strictEqual(E.DEFAULT_LEVEL, 'medium');
    assert.strictEqual(E.describe().length, 5);
});

test('setiap tingkat menaikkan usaha: retry, guard, verifikasi tidak menurun', () => {
    const order = E.ORDER;
    let prevRetry = -1;
    let prevVerify = -1;
    order.forEach((id) => {
        const p = E.preset(id);
        assert.ok(p.retry >= prevRetry, id + ': retry menurun (' + p.retry + ' < ' + prevRetry + ')');
        assert.ok(p.selfVerify >= prevVerify, id + ': selfVerify menurun');
        prevRetry = p.retry;
        prevVerify = p.selfVerify;
    });
    assert.strictEqual(E.preset('low').retry, 0);
    assert.strictEqual(E.preset('ultra').retry, 5);
});

test('temperature menurun seiring naiknya tingkat (lebih deterministik)', () => {
    const temps = E.ORDER.map((id) => E.preset(id).temp);
    for (let i = 1; i < temps.length; i++) {
        assert.ok(temps[i] <= temps[i - 1], 'temperature naik di ' + E.ORDER[i]);
    }
    assert.strictEqual(E.preset('low').temp, 0.7);
    assert.strictEqual(E.preset('ultra').temp, 0.1);
});

test('mode berpikir mengikuti tingkat', () => {
    assert.strictEqual(E.preset('low').think, 'off');
    assert.strictEqual(E.preset('medium').think, 'auto');
    ['high', 'veryhigh', 'ultra'].forEach((id) => {
        assert.strictEqual(E.preset(id).think, 'always', id);
    });
    assert.ok(E.preset('ultra').minThink > E.preset('veryhigh').minThink,
        'ultra wajib punya panjang pikir minimum lebih besar');
});

test('NLU fallback tetap aktif di SEMUA tingkat, termasuk Rendah', () => {
    E.ORDER.forEach((id) => {
        E.setLevel(id);
        const p = E.params();
        assert.strictEqual(p.nluFallback, true, id + ': NLU fallback mati — tidak boleh');
        assert.strictEqual(E.applyTo({}, {}).nluFallback, true, id + ': applyTo membuang NLU');
        assert.strictEqual(E.status().nluFallback, true, id + ': status melaporkan NLU mati');
    });
    E.setLevel('medium');
});

test('ubah tingkat mengubah parameter efektif + readout', () => {
    E.setLevel('low');
    assert.strictEqual(E.params().retry, 0);
    assert.strictEqual(E.params().guard, 'basic');
    const rendah = E.readout();

    E.setLevel('ultra');
    assert.strictEqual(E.params().retry, 5);
    assert.strictEqual(E.params().guard, 'max');
    assert.strictEqual(E.params().gbnf, 'on');
    assert.strictEqual(E.params().reasoning, true);
    const ultra = E.readout();

    assert.notStrictEqual(rendah, ultra);
    assert.ok(ultra.indexOf('Effort: Ultra') === 0, ultra);
    assert.ok(E.badge() === '⚡ Effort: Ultra', E.badge());
});

test('nama tingkat toleran: "Sangat Tinggi", "very-high", angka', () => {
    assert.strictEqual(E.normalizeLevel('Sangat Tinggi'), 'veryhigh');
    assert.strictEqual(E.normalizeLevel('very-high'), 'veryhigh');
    assert.strictEqual(E.normalizeLevel('TINGGI'), 'high');
    assert.strictEqual(E.normalizeLevel('5'), 'ultra');
    const bad = E.setLevel('kacau');
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(E.level(), 'ultra', 'tingkat lama harus bertahan saat input salah');
});

test('override manual menang atas preset dan dibatasi', () => {
    E.setLevel('high');
    const before = E.params().temp;
    const r = E.setOverride('temp', 0.9);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(E.params().temp, 0.9);
    assert.notStrictEqual(before, E.params().temp);

    E.setOverride('temp', 99);
    assert.ok(E.params().temp <= 2, 'temperature harus dijepit ke <= 2');

    const no = E.setOverride('nluFallback', false);
    assert.strictEqual(no.ok, false, 'NLU fallback tidak boleh di-override');
});

test('ganti tingkat membuang override lama (angka tidak nyasar antar tingkat)', () => {
    E.setLevel('ultra');
    E.setOverride('retry', 0);
    assert.strictEqual(E.params().retry, 0);
    E.setLevel('high');
    assert.deepStrictEqual(E.overrides(), {});
    assert.strictEqual(E.params().retry, E.preset('high').retry);
});

test('reset override mengembalikan preset', () => {
    E.setLevel('veryhigh');
    E.setOverride('maxTokens', 999);
    assert.strictEqual(E.params().maxTokens, 999);
    E.resetOverrides();
    assert.strictEqual(E.params().maxTokens, E.preset('veryhigh').maxTokens);
});

test('pilihan bertahan di localStorage (buka ulang aplikasi)', () => {
    E.setLevel('veryhigh');
    const raw = store.get('vtf.effort.v1');
    assert.ok(raw && raw.indexOf('veryhigh') >= 0, 'localStorage tidak menyimpan tingkat: ' + raw);
    const parsed = JSON.parse(raw);
    assert.strictEqual(parsed.level, 'veryhigh');
});

test('applyTo: angka UI = angka sampler yang dikirim ke native', () => {
    E.setLevel('high');
    const gen = E.applyTo({ lang: 'id', toolMode: 'forced' }, {});
    const p = E.params();
    assert.strictEqual(gen.temperature, p.temp);
    assert.strictEqual(gen.top_p, p.topP);
    assert.strictEqual(gen.top_k, p.topK);
    assert.strictEqual(gen.min_p, p.minP);
    assert.strictEqual(gen.max_tokens, p.maxTokens);
    assert.strictEqual(gen.maxRetry, p.retry);
    assert.strictEqual(gen.thinking, p.think);
    assert.strictEqual(gen.effort, 'high');
    assert.strictEqual(gen.lang, 'id', 'applyTo tidak boleh membuang field lain');
    assert.strictEqual(gen.toolMode, 'forced');

    const s = E.samplerConfig();
    assert.strictEqual(s.temperature, p.temp);
    assert.strictEqual(s.repeat_penalty, p.repeat);
    assert.strictEqual(s.effort, 'high');
});

test('status() bisa dipakai MCP: bentuk stabil dan lengkap', () => {
    E.setLevel('ultra');
    const s = E.status();
    assert.strictEqual(s.ok, true);
    assert.strictEqual(s.level, 'ultra');
    assert.ok(s.readout && s.badge);
    ['temp', 'topP', 'topK', 'minP', 'repeat', 'maxTokens', 'retry', 'guard',
        'distill', 'reasoning', 'selfVerify', 'gbnf', 'loop', 'nctxCap'].forEach((k) => {
        assert.ok(k in s.params, 'status.params.' + k + ' hilang');
    });
});

test('onChange dipanggil dan bisa dilepas', () => {
    let n = 0;
    const off = E.onChange(() => { n++; });
    E.setLevel('low');
    E.setLevel('high');
    assert.strictEqual(n, 2, 'pendengar dipanggil ' + n + ' kali');
    off();
    E.setLevel('ultra');
    assert.strictEqual(n, 2, 'pendengar masih dipanggil setelah dilepas');
});

test('cycle berputar dua arah', () => {
    E.setLevel('medium');
    assert.strictEqual(E.cycle(1).level, 'high');
    assert.strictEqual(E.cycle(-1).level, 'medium');
});

console.log('\n' + pass + ' lulus, ' + failures.length + ' gagal');
if (failures.length) {
    console.error('Gagal: ' + failures.join(', '));
    process.exit(1);
}
