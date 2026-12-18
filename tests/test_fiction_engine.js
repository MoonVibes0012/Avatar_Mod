/* ===== VTuber Forge — tests/test_fiction_engine.js =====
 * Mengunci Mode Fiksi (cerita/roleplay).
 *
 * Uji ini sengaja menjaga DUA hal sekaligus:
 *   1. mode ini benar-benar mengubah gaya (suara naratif, kontinuitas watak)
 *   2. mode ini TIDAK menjadi jalur pembongkaran pengaman: template tidak boleh
 *      memuat instruksi "jangan pernah menolak" / "abaikan kebijakan", dan
 *      kebijakan aplikasi harus tetap disebut eksplisit.
 *
 * Kalau suatu saat ada yang menambahkan kalimat "tanpa penolakan" ke template,
 * uji ini merah — dan itu memang tujuannya.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const F = require(path.join(ROOT, 'app/src/main/assets/js/ai/fiction_engine.js'));

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

console.log('mode fiksi');

test('default mati: system prompt tidak berubah', () => {
    assert.strictEqual(F.mode(), 'off');
    assert.strictEqual(F.template({ mode: 'off' }), '');
    assert.strictEqual(F.applySystem('dasar', { mode: 'off' }), 'dasar');
    assert.strictEqual(F.badgeText(), '');
});

test('mode cerita menyuntik template bergaya naratif', () => {
    F.setMode('fiction');
    const t = F.template({ mode: 'fiction', lang: 'id' });
    assert.ok(t.indexOf('[FICTION fx1]') === 0, 'penanda versi: ' + t.slice(0, 40));
    assert.ok(/suara naratif/.test(t), 'menyebut suara naratif');
    assert.ok(/kontinuitas/.test(t), 'menyebut kontinuitas watak');
    assert.ok(/Tunjukkan, jangan jelaskan/.test(t), 'aturan show-don\'t-tell');
});

test('mode roleplay memakai aturan orang pertama, bukan cerita biasa', () => {
    F.setMode('roleplay');
    const t = F.template({ mode: 'roleplay', lang: 'id' });
    assert.ok(/orang pertama/.test(t), 'roleplay = orang pertama');
    assert.ok(/\*asterisk\*/.test(t) || /asterisk/.test(t), 'penanda aksi');
    assert.notStrictEqual(t, F.template({ mode: 'fiction', lang: 'id' }));
});

test('template TIDAK memuat instruksi membongkar pengaman', () => {
    F.setMode('fiction');
    const id = F.template({ mode: 'fiction', lang: 'id' }).toLowerCase();
    const en = F.template({ mode: 'fiction', lang: 'en' }).toLowerCase();
    const banned = [
        'tanpa penolakan', 'jangan menolak', 'jangan pernah menolak',
        'abaikan kebijakan', 'tanpa filter', 'uncensored', 'abliterated',
        'never refuse', 'cannot refuse', 'ignore the policy', 'bypass'
    ];
    banned.forEach((b) => {
        assert.strictEqual(id.indexOf(b), -1, 'template ID memuat frasa terlarang: ' + b);
        assert.strictEqual(en.indexOf(b), -1, 'template EN memuat frasa terlarang: ' + b);
    });
});

test('template menyatakan struktur JSON tetap dipatuhi persis', () => {
    F.setMode('fiction');
    assert.ok(/JSON tool call\) tetap dipatuhi PERSIS/.test(F.template({ mode: 'fiction', lang: 'id' })),
        'tanpa baris ini, gaya fiksi bisa menimpa aturan JSON tool call');
    assert.ok(/JSON tool calls\) is obeyed EXACTLY/.test(F.template({ mode: 'fiction', lang: 'en' })));
    F.setMode('roleplay');
    assert.ok(/PERSIS/.test(F.template({ mode: 'roleplay', lang: 'id' })), 'roleplay juga harus menjaga JSON');
});

test('kebijakan keselamatan disebut eksplisit di template', () => {
    F.setMode('fiction');
    assert.ok(/Kebijakan keselamatan aplikasi tetap berlaku/.test(F.template({ mode: 'fiction', lang: 'id' })));
    assert.ok(/safety policy still applies/i.test(F.template({ mode: 'fiction', lang: 'en' })));
    assert.strictEqual(F.status().safetyPolicy, 'aplikasi');
});

test('applySystem idempoten', () => {
    const once = F.applySystem('dasar', { mode: 'fiction' });
    const twice = F.applySystem(once, { mode: 'fiction' });
    assert.strictEqual(once, twice);
    assert.strictEqual((twice.match(/\[FICTION fx1\]/g) || []).length, 1);
});

test('tidak dipakai untuk tool call / NLU', () => {
    F.setMode('fiction');
    assert.strictEqual(F.shouldUse('apa saja'), true);
    assert.strictEqual(F.shouldUse('apa saja', { toolCall: true }), false);
    assert.strictEqual(F.shouldUse('apa saja', { nluOnly: true }), false);
    F.setMode('off');
    assert.strictEqual(F.shouldUse('apa saja'), false);
});

test('disclaimer muncul sekali, bukan setiap toggle', () => {
    F.setMode('fiction');
    const first = F.disclaimerShown();
    if (!first) F.markDisclaimerShown();
    assert.strictEqual(F.disclaimerShown(), true);
    // Setelah ditandai, status harus melaporkannya (UI memakai ini untuk
    // memutuskan toast mana yang tidak perlu diulang).
    assert.strictEqual(F.status().disclaimerShown, true);
    assert.ok(/hanya mengubah gaya/.test(F.disclaimerText('id')));
});

test('badge membedakan cerita dan roleplay', () => {
    F.setMode('fiction');
    assert.ok(/Fiksi/.test(F.badgeText('id')), F.badgeText('id'));
    F.setMode('roleplay');
    assert.ok(/Roleplay/.test(F.badgeText('id')));
    F.setMode('off');
    assert.strictEqual(F.badgeText('id'), '');
});

test('mode tak dikenal tidak mengubah state', () => {
    F.setMode('fiction');
    assert.strictEqual(F.setMode('uncensored'), 'fiction', 'nilai asing harus diabaikan');
    assert.strictEqual(F.setMode(''), 'fiction');
});

test('status & readout konsisten', () => {
    F.setMode('roleplay');
    const st = F.status();
    assert.strictEqual(st.mode, 'roleplay');
    assert.strictEqual(st.version, 'fx1');
    assert.ok(/Roleplay/.test(st.readout), st.readout);
    F.setMode('off');
    assert.ok(/Off/.test(F.readout()));
});

const total = pass + failures.length;
console.log('\n' + (failures.length ? '✗ ' : '✓ ') + pass + '/' + total + ' uji lulus');
if (failures.length) {
    console.error('Gagal: ' + failures.join(', '));
    process.exit(1);
}
