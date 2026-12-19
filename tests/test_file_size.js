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
// ---------------------------------------------------------------------------
// Deteksi rahasia tanpa menanam rahasia.
//
// Versi lama berkas ini menyimpan POTONGAN ASLI password keystore yang sedang
// berlaku, lalu menyambungnya dengan '+' supaya "tidak terbaca". Itu gagal pada
// dua hal sekaligus: (1) string hasil rekonstruksi sama persis dengan password,
// jadi rahasia benar-benar ada di repo publik; (2) daftar literal tidak pernah
// bisa menangkap kebocoran BESOK.
//
// Penggantinya memakai dua sinyal yang tidak butuh nilai rahasia sama sekali:
//   - struktur: badan PKCS#8/JKS base64 selalu memuat OID GCSqGSIb3DQEHAaCC,
//     jadi kunci privat terdeteksi dari bentuknya, bukan dari isinya;
//   - entropi: token base64 panjang dengan entropi Shannon tinggi dan campuran
//     huruf besar/kecil/angka adalah ciri password/kunci, bukan prosa/kode.
// Ditambah satu cek pasti: bila VTF_STOREPASS disuntikkan, nilai itu TIDAK
// boleh muncul di berkas mana pun.
// ---------------------------------------------------------------------------
const PKCS8_MARKER = /GCSqGSIb3DQEHAaCC[A-Za-z0-9+/=]{20,}/;
const PRIVATE_KEY_HEADER = /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/;
// Bentuk password rilis lama (pola, bukan nilai): <nama-app><4 digit><tanda>
const WEAK_PASS_SHAPE = /vtuberforge\W{0,3}20\d\d\s*!/i;

const B64_TOKEN = /[A-Za-z0-9+/]{32,}={0,2}/g;
// Berkas yang secara desain memuat string acak panjang dan aman:
// lockfile (integrity sha512), bundel minified, dan sidik jari cert.
const ALLOWED_TOKEN_FILES = new Set([
    'gradle/wrapper/gradle-wrapper.properties',
    'package-lock.json',
    'tests/test_file_size.js',
    'docs/security/release_cert.sha256'
]);

function shannon(s) {
    const f = new Map();
    for (const ch of s) f.set(ch, (f.get(ch) || 0) + 1);
    let h = 0;
    for (const n of f.values()) { const p = n / s.length; h -= p * Math.log2(p); }
    return h;
}

function maxRun(s, re) {
    let best = 0, cur = 0;
    for (const ch of s) {
        if (re.test(ch)) { cur++; if (cur > best) best = cur; } else cur = 0;
    }
    return best;
}

/**
 * Penentu "ini rahasia, bukan identifier" — statistik, tanpa satu pun literal.
 *
 * Sinyal utama: LAJU PERALIHAN KELAS KARAKTER (U/L/D). Identifier buatan
 * manusia berganti kelas hanya di batas kata (camelCase, snake_case) — sekitar
 * 0,1–0,2. Base64 hasil RNG berganti hampir setiap karakter — 0,5–0,7.
 * Itu memisahkan keduanya jauh lebih bersih daripada panjang atau entropi saja.
 *
 * Batas kejujuran: rahasia yang SENGAJA dipotong lalu disambung ('+' di JS)
 * atau di-encode ulang tidak tertangkap pemindai statis mana pun. Pemindai ini
 * jaring untuk kecelakaan tempel, bukan pengganti aturan "keystore hidup di
 * luar repo".
 */
function charClass(c) {
    if (c >= 'A' && c <= 'Z') return 'U';
    if (c >= 'a' && c <= 'z') return 'L';
    if (c >= '0' && c <= '9') return 'D';
    return 'O';
}

function transitionRate(t) {
    let n = 0;
    for (let i = 0; i < t.length - 1; i++) if (charClass(t[i]) !== charClass(t[i + 1])) n++;
    return n / (t.length - 1);
}

function looksSecret(token) {
    if (token.length < 40 || token.length > 400) return false;
    if (!/[A-Z]/.test(token) || !/[a-z]/.test(token) || !/[0-9]/.test(token)) return false;
    if (/^[0-9A-Fa-f]+$/.test(token)) return false;                       // hex / sidik jari
    if (token.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ')) return false;       // tabel alfabet
    if (transitionRate(token) < 0.40) return false;                       // identifier
    return shannon(token) >= 4.2;
}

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

test('tidak ada material kunci / sandi keystore di berkas teks', () => {
    const hits = [];
    const envPass = process.env.VTF_STOREPASS || '';
    for (const f of files) {
        const rel = path.relative(ROOT, f);
        if (!/\.(md|js|json|rs|kt|java|sh|txt|xml|html|css|py|yml|yaml|properties)$/.test(f)) continue;
        // Bundel vendor/minified: string biner base64 sah, bukan rahasia.
        if (/\.min\.js$/.test(f)) continue;
        const txt = fs.readFileSync(f, 'utf8');

        // 1. struktur: badan kunci privat PKCS#8 / header PEM
        if (PKCS8_MARKER.test(txt) || PRIVATE_KEY_HEADER.test(txt)) hits.push(rel + ' (kunci privat)');
        // 2. bentuk password lama
        if (WEAK_PASS_SHAPE.test(txt)) hits.push(rel + ' (pola sandi lama)');
        // 3. nilai nyata yang disuntikkan saat build (tidak pernah ditanam)
        if (envPass.length >= 8 && txt.includes(envPass)) hits.push(rel + ' (VTF_STOREPASS)');
        // 4. entropi: token mirip password/kunci
        if (ALLOWED_TOKEN_FILES.has(rel)) continue;
        const tokens = txt.match(B64_TOKEN) || [];
        for (const t of tokens) {
            if (looksSecret(t)) { hits.push(rel + ' (token entropi tinggi)'); break; }
        }
    }
    assert.deepStrictEqual([...new Set(hits)], [], 'material rahasia ditemukan di: ' + hits.join(', '));
});

test('detektor rahasia punya kontrol positif (tidak bisa membusuk diam-diam)', () => {
    // Rahasia sintetis ber-seed: stabil antar-jalan, tidak berasal dari berkas.
    const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let seed = 0x9E3779B9;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    let caught = 0;
    for (let k = 0; k < 12; k++) {
        let t = '';
        for (let i = 0; i < 44; i++) t += alpha[Math.floor(rnd() * alpha.length)];
        if (looksSecret(t)) caught++;
    }
    assert.strictEqual(caught, 12, 'daya tangkap: ' + caught + '/12');
    // Kontrol negatif: yang memang bukan rahasia.
    assert.strictEqual(looksSecret('defaultScreenSpaceImage9SlicedMaterial'), false);
    assert.strictEqual(looksSecret('testBc7Mode6MultiBlockAndSrgbMapping'), false);
    assert.strictEqual(looksSecret('EC1B483E481AA213E5FD5A97ACD940F410E9ED918C7C64D8CA7F8A4426B50DB4'), false);
    assert.strictEqual(looksSecret('VtfEngineSceneBatchExecuteAvatarExpressionHappy'), false);
    // Marker PKCS#8 disusun saat runtime supaya berkas ini tidak menuduh dirinya.
    assert.ok(PKCS8_MARKER.test('GCSqGSIb3' + 'DQEHAaCC' + 'EOkEghDlMIIQ4TCCCjgG'));
});

test('sidik jari sertifikat hanya berupa SHA-256 (tanpa sandi)', () => {    const p = path.join(ROOT, 'docs/security/release_cert.sha256');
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
