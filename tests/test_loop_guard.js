/* ===== VTuber Forge — tests/test_loop_guard.js =====
 * Model kecil punya satu kegagalan khas: setelah beberapa ratus token ia
 * mengulang kalimat yang sama sampai `max_tokens` habis. Uji ini memastikan
 * deteksi terjadi cepat, hasil dipotong di titik aman, dan teks normal tidak
 * salah dituduh loop.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const LG = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/loop_guard.js'));

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('loop_guard');

test('teks normal tidak dianggap loop', () => {
    const t = 'Buat kotak merah, lalu tambahkan cahaya lembut dari kiri atas agar bayangan jatuh ke kanan.';
    assert.strictEqual(LG.detect(t), null);
});

test('n-gram berulang terdeteksi (n=3)', () => {
    const t = 'saya akan membuat kotak biru. '.repeat(6);
    const hit = LG.detect(t);
    assert.ok(hit, 'harus terdeteksi');
    assert.strictEqual(hit.kind, 'ngram');
    assert.ok(/muncul/.test(hit.detail));
});

test('titik potong berada sebelum pengulangan membeludak', () => {
    const t = 'saya akan membuat kotak biru. '.repeat(6);
    const hit = LG.detect(t);
    assert.ok(hit.at > 0, 'posisi potong harus > 0');
    assert.ok(hit.at < t.length * 0.8, 'potong di awal pengulangan, bukan di ujung');
});

test('baris identik berulang terdeteksi', () => {
    const t = 'Langkah satu: siapkan model\nLangkah satu: siapkan model\nLangkah satu: siapkan model\nLangkah satu: siapkan model';
    const hit = LG.detect(t);
    assert.ok(hit);
    assert.ok(hit.kind === 'line' || hit.kind === 'ngram');
});

test('siklus ekor karakter terdeteksi', () => {
    const unit = 'dan kemudian saya menambahkan cahaya. ';
    const hit = LG.detect(unit.repeat(5), { n: 99, repeatLimit: 99 });
    assert.ok(hit, 'deteksi ekor harus menangkap siklus');
    assert.strictEqual(hit.kind, 'tail');
});

test('LoopGuard.push memicu stop saat streaming', () => {
    const g = new LG.LoopGuard({ n: 3, repeatLimit: 3 });
    let stopped = false;
    for (let i = 0; i < 40 && !stopped; i++) {
        stopped = g.push('membuat kotak ');
    }
    assert.strictEqual(stopped, true);
    assert.ok(g.reason, 'alasan harus dicatat');
    assert.ok(g.trips >= 1);
});

test('clean() memotong hasil tapi tidak mengosongkannya', () => {
    const g = new LG.LoopGuard({ n: 3, repeatLimit: 3 });
    for (let i = 0; i < 30; i++) g.push('ulangi kalimat ini ');
    const out = g.clean();
    assert.ok(out.length > 0, 'jangan sampai kosong');
    assert.ok(out.length < g.buf.length, 'harus lebih pendek dari buffer');
});

test('nextSampler menaikkan penalti secara terbatas', () => {
    const g = new LG.LoopGuard();
    const c = { repeat_penalty: 1.1, frequency_penalty: 0, presence_penalty: 0, temperature: 0.7 };
    const n = g.nextSampler(c);
    assert.ok(n.repeat_penalty > c.repeat_penalty, 'penalti harus naik');
    assert.ok(n.repeat_penalty <= 1.6);
    assert.ok(n.temperature < c.temperature, 'suhu turun agar lebih patuh');
    assert.ok(n.frequency_penalty > 0 && n.frequency_penalty <= 1);
    const capped = g.nextSampler({ repeat_penalty: 1.58, frequency_penalty: 0.95, presence_penalty: 0.95, temperature: 0.2 });
    assert.ok(capped.repeat_penalty <= 1.6, 'tidak boleh melampaui 1.6');
    assert.ok(capped.frequency_penalty <= 1 && capped.presence_penalty <= 1);
});

test('monitor() memberi sinyal stop untuk callback streaming', () => {
    const m = LG.monitor({ n: 2, repeatLimit: 3 });
    for (let i = 0; i < 20; i++) m.push('halo dunia ');
    assert.strictEqual(m.stop(), true);
    assert.strictEqual(typeof m.text(), 'string');
    assert.ok(m.reason());
});

test('teks pendek tidak dinilai (minWords)', () => {
    assert.strictEqual(LG.detect('halo halo halo'), null);
});

test('kata berbeda tidak dianggap n-gram berulang', () => {
    const t = 'satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas dua belas';
    assert.strictEqual(LG.detect(t), null);
});

console.log('');
if (failures.length) { console.error('GAGAL: ' + failures.length + ' uji'); process.exitCode = 1; }
else console.log(pass + ' assertion lulus');
