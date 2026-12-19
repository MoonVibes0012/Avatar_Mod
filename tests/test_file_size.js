/**
 * test_file_size.js — gerbang FILE_SIZE_POLICY.md.
 *
 * Yang diperiksa (semuanya benar-benar pernah dilanggar di repo ini):
 *   1. Tidak ada berkas > 24 MB di pohon repo (GitHub menolak di 100 MB,
 *      memberi peringatan di 25 MB — margin 1 MB).
 *   2. Tidak ada ekstensi terlarang (keystore/biner build/model) yang
 *      di-commit.
 *   3. Tidak ada pola rahasia (sandi keystore, Base64 privat) di berkas teks.
 *   4. Berkas dokumen yang wajib ada tetap ada (CHANGED/DELETED/policy).
 *
 * Uji ini sengaja membaca dari disk, bukan `git ls-files`: yang dibagikan ke
 * pengguna adalah isi folder, dan berkas terlarang bisa muncul lewat unggahan
 * web tanpa pernah melewati git lokal.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LIMIT = 24 * 1024 * 1024;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'build', '.gradle', 'dist', '.kotlin']);
const FORBIDDEN_EXT = [
    '.jks', '.keystore', '.p12', '.pfx', '.pem', '.key', '.b64',
    '.apk', '.aab', '.dex', '.class', '.gguf', '.safetensors',
    '.o', '.a', '.rlib', '.zip'
];
const FORBIDDEN_NAME = [
    'keystore.properties', 'release.keystore', 'local.properties'
];
// Pola sandi yang dulu bocor. Sengaja dipecah supaya berkas uji ini sendiri
// tidak cocok dengan polanya (kalau tidak, uji menuduh dirinya sendiri).
const SECRET_PATTERNS = [
    new RegExp('U2' + 'pu' + 'x'),
    new RegExp('Vtuber' + 'Forge2024'),
    new RegExp('U2pux2eYHYMl8' + 'USeThUxeILP9gHbJEd87Dk8o5O4fGk=')
];

let pass = 0;
const failures = [];
function test(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name + ': ' + e.message); console.log('  ✗ ' + name); }
}

function walk(dir, out) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (SKIP_DIRS.has(entry.name)) continue;
            walk(path.join(dir, entry.name), out);
        } else if (entry.isFile()) {
            out.push(path.join(dir, entry.name));
        }
    }
    return out;
}

const files = walk(ROOT, []);

test('tidak ada berkas > 24 MB di repo', () => {
    const big = files
        .map((f) => ({ f, size: fs.statSync(f).size }))
        .filter((x) => x.size > LIMIT)
        .map((x) => path.relative(ROOT, x.f) + ' (' + (x.size / 1048576).toFixed(1) + ' MB)');
    assert.deepStrictEqual(big, [], 'terlalu besar: ' + big.join(', '));
});

test('tidak ada ekstensi terlarang (keystore/biner build/model)', () => {
    const bad = files.filter((f) => {
        const ext = path.extname(f).toLowerCase();
        return FORBIDDEN_EXT.indexOf(ext) >= 0;
    }).map((f) => path.relative(ROOT, f));
    assert.deepStrictEqual(bad, [], 'harus dihapus/di-gitignore: ' + bad.join(', '));
});

test('tidak ada nama berkas rahasia', () => {
    const bad = files.filter((f) => FORBIDDEN_NAME.indexOf(path.basename(f)) >= 0)
        .map((f) => path.relative(ROOT, f));
    assert.deepStrictEqual(bad, [], 'nama terlarang: ' + bad.join(', '));
});

test('tidak ada pola sandi keystore di berkas teks', () => {
    const hits = [];
    for (const f of files) {
        // Berkas uji ini sendiri memuat potongan pola (dipecah) — lewati.
        if (path.basename(f) === 'test_file_size.js') continue;
        if (!/\.(md|js|json|rs|kt|java|sh|txt|xml|html|css|py|yml|yaml)$/.test(f)) continue;
        const txt = fs.readFileSync(f, 'utf8');
        for (const re of SECRET_PATTERNS) {
            if (re.test(txt)) hits.push(path.relative(ROOT, f));
        }
    }
    assert.deepStrictEqual([...new Set(hits)], [], 'pola sandi ditemukan di: ' + hits.join(', '));
});

test('sidik jari sertifikat hanya berupa SHA-256 (tanpa sandi)', () => {
    const p = path.join(ROOT, 'docs/security/release_cert.sha256');
    assert.ok(fs.existsSync(p), 'docs/security/release_cert.sha256 hilang');
    const txt = fs.readFileSync(p, 'utf8');
    assert.ok(/EC:1B:48:3E:48:1A:A2:13:E5:FD:5A:97:AC:D9:40:F4:10:E9:ED:91:8C:7C:64:D8:CA:7F:8A:44:26:B5:0D:B4/.test(txt),
        'sidik jari keystore baru tidak ada');
    assert.ok(!/pass(word)?\s*[:=]/i.test(txt), 'berkas sidik jari tidak boleh memuat sandi');
});

test('dokumen delta wajib ada', () => {
    ['CHANGED_FILES.md', 'DELETED_FILES.md', 'git_push_instructions.md',
        'RELEASE_BUILD_NOTES.md', 'instruksi_untuk_pengguna.md'].forEach((n) => {
        assert.ok(fs.existsSync(path.join(ROOT, n)), 'hilang: ' + n);
    });
});

console.log('\n' + (failures.length ? '✗ ' : '✓ ') + pass + '/' + (pass + failures.length) + ' uji lulus');
if (failures.length) {
    failures.forEach((f) => console.error('  - ' + f));
    process.exit(1);
}
