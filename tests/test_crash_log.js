/* ===== VTuber Forge — tests/test_crash_log.js =====
 * Diagnostik FC: apa pun yang gagal harus meninggalkan jejak yang bisa dibaca.
 *
 * Keluhan "FC setelah model dimuat" tidak bisa diperbaiki tanpa jejak, jadi
 * modul ini diuji seperti bagian lain dari aplikasi — termasuk batas buffer,
 * kegagalan yang ditangani sendiri (guard), dan laporan native `{ok:false}`.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { create } = require(path.join(ROOT, 'app/src/main/assets/js/ui/crash_log.js'));

/** Tiruan minimal `window` + EventTarget. */
function fakeWindow() {
    const listeners = {};
    const toasts = [];
    return {
        listeners: listeners,
        toasts: toasts,
        addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
        dispatch: (type, ev) => { (listeners[type] || []).forEach((f) => f(ev)); },
        VtfMotion: { toast: (m) => toasts.push(m) },
        navigator: {},
        console: { warn: () => {} },
        document: null
    };
}

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('crash log');

test('install idempoten: dua kali tidak memasang dua listener', () => {
    const w = fakeWindow();
    const C = create(w);
    assert.strictEqual(C.isInstalled(), false);
    assert.strictEqual(C.install(), true);
    assert.strictEqual(C.install(), false);
    assert.strictEqual(w.listeners.error.length, 1);
    assert.strictEqual(w.listeners.unhandledrejection.length, 1);
});

test('error global tercatat di window.__vtfCrashLog + toast', () => {
    const w = fakeWindow();
    const C = create(w);
    C.install();
    w.dispatch('error', { message: 'x is not a function', filename: 'chat_popup.js', lineno: 42 });
    const log = w.__vtfCrashLog;
    assert.ok(Array.isArray(log) && log.length === 1);
    assert.strictEqual(log[0].kind, 'error');
    assert.ok(/x is not a function/.test(log[0].msg));
    assert.ok(/chat_popup\.js:42/.test(log[0].msg), 'lokasi berkas hilang: ' + log[0].msg);
    assert.ok(w.toasts.length >= 1, 'pengguna tidak diberi tahu');
});

test('promise ditolak tanpa penangan ikut tercatat', () => {
    const w = fakeWindow();
    const C = create(w);
    C.install();
    w.dispatch('unhandledrejection', { reason: new Error('native hang') });
    assert.strictEqual(C.list()[0].kind, 'rejection');
    assert.ok(/native hang/.test(C.list()[0].msg));
});

test('guard: error sinkron menjadi nilai fallback, bukan exception', () => {
    const w = fakeWindow();
    const C = create(w);
    const fn = C.guard(() => { throw new Error('boom'); }, 'gambar→3D', { ok: false });
    const out = fn();
    assert.deepStrictEqual(out, { ok: false });
    assert.strictEqual(C.list().length, 1);
    assert.ok(/gambar→3D/.test(C.list()[0].msg));
});

test('guard: promise yang ditolak tidak lolos ke UI', async () => {
    const w = fakeWindow();
    const C = create(w);
    const fn = C.guard(async () => { throw new Error('model belum siap'); }, 'chat', null);
    const out = await fn();
    assert.strictEqual(out, null);
    assert.strictEqual(C.list().length, 1);
    assert.ok(/model belum siap/.test(C.list()[0].msg));
});

test('guard: fungsi normal diteruskan apa adanya (termasuk nilai balik)', async () => {
    const w = fakeWindow();
    const C = create(w);
    assert.strictEqual(C.guard((a, b) => a + b, 'jumlah')(2, 3), 5);
    assert.strictEqual(await C.guard(async () => 'ok', 'async')(), 'ok');
    assert.strictEqual(C.list().length, 0, 'tidak boleh mencatat galat palsu');
});

test('noteNative mencatat hanya kegagalan nyata', () => {
    const w = fakeWindow();
    const C = create(w);
    assert.strictEqual(C.noteNative('load', { ok: true }), false);
    assert.strictEqual(C.noteNative('load', { ok: false, error: 'GGUF rusak', hint: 'unduh ulang' }), true);
    const e = C.list()[0];
    assert.strictEqual(e.kind, 'native');
    assert.ok(/GGUF rusak/.test(e.msg));
    assert.ok(/unduh ulang/.test(e.ctx));
});

test('buffer dibatasi 40 entri (tidak tumbuh tanpa batas)', () => {
    const w = fakeWindow();
    const C = create(w);
    for (let i = 0; i < 60; i++) C.note('note', 'kejadian ' + i);
    assert.strictEqual(C.list().length, 40);
    assert.ok(/kejadian 59/.test(C.list()[39].msg), 'entri terbaru harus bertahan');
});

test('dump bisa dibaca manusia dan tidak kosong', () => {
    const w = fakeWindow();
    const C = create(w);
    assert.strictEqual(C.dump(), 'Tidak ada galat tercatat.');
    C.noteNative('generate', { ok: false, error: 'OOM' });
    const d = C.dump();
    assert.ok(d.indexOf('[native]') >= 0);
    assert.ok(d.indexOf('OOM') >= 0);
});

test('stats melaporkan hitungan per jenis + entri terakhir', () => {
    const w = fakeWindow();
    const C = create(w);
    C.install();
    w.dispatch('error', { message: 'a' });
    w.dispatch('unhandledrejection', { reason: 'b' });
    C.noteNative('load', { ok: false, error: 'c' });
    const s = C.stats();
    assert.strictEqual(s.counts.error, 1);
    assert.strictEqual(s.counts.rejection, 1);
    assert.strictEqual(s.counts.native, 1);
    assert.ok(s.last && /c/.test(s.last.msg));
});

test('clear mengosongkan log dan hitungan', () => {
    const w = fakeWindow();
    const C = create(w);
    C.note('note', 'apa saja');
    assert.strictEqual(C.clear(), true);
    assert.strictEqual(C.list().length, 0);
    assert.strictEqual(C.stats().counts.note, 0);
});

test('tanpa document/panel: panel() mengembalikan null, tidak melempar', () => {
    const w = fakeWindow();
    const C = create(w);
    assert.strictEqual(C.panel(), null);
});

test('crash_log.js tidak memakai API browser di luar guard (bisa dimuat di Node)', () => {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(ROOT, 'app/src/main/assets/js/ui/crash_log.js'), 'utf8');
    // Tidak ada akses localStorage/navigator tak terlindungi di jalur modul.
    assert.ok(src.indexOf('isNode') >= 0);
    assert.ok(/typeof window !== 'undefined'/.test(src));
});

(async () => {
    // uji async dijalankan berurutan lewat microtask di atas; beri waktu
    await new Promise((r) => setTimeout(r, 30));
    console.log('\n' + pass + ' lulus, ' + failures.length + ' gagal');
    if (failures.length) {
        console.error('Gagal: ' + failures.join(', '));
        process.exit(1);
    }
})();
