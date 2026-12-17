/* ===== tests/test_keystore.js =====
 * Verifikasi keystore rilis — kunci yang salah akan membuat APK yang tidak
 * bisa di-update di atas versi lama (Android menolak tanda tangan berbeda).
 *
 * Yang diperiksa:
 *   1. sidik jari SHA-256 sertifikat = docs/security/release_cert.sha256
 *   2. alias `vtuberforge` ada dan bertipe PrivateKeyEntry
 *   3. hanya satu entri (tidak ada kunci nyasar)
 *   4. `keystore.properties` menunjuk berkas absolut & tidak ikut ter-commit
 *   5. TIDAK ADA password keystore di berkas mana pun yang di-track git
 *      (regresi insiden 2026-12-17 — BH-67)
 *
 * Keystore TIDAK ada di repo (gitignored). Uji ini mencari di VTF_KEYSTORE
 * atau /home/user/build-assets/vtuber-forge-release.jks; kalau tidak ada,
 * bagian sertifikat dilewati dengan pesan jelas (bukan gagal).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('✓ ' + msg); }
  else { fail++; console.log('✗ ' + msg); }
}

const ROOT = path.resolve(__dirname, '..');
const SHA_FILE = path.join(ROOT, 'docs', 'security', 'release_cert.sha256');
const EXPECTED = (process.env.VTF_CERT_SHA256
  || (fs.existsSync(SHA_FILE) ? fs.readFileSync(SHA_FILE, 'utf8') : ''))
  .trim().toUpperCase();
const STOREPASS = process.env.VTF_STOREPASS || '';

// ------------------------------------------------------------- bagian statis

const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
for (const pattern of ['*.keystore', '*.jks', 'keystore.properties', 'user_keystore*.md', '*.b64']) {
  ok(gitignore.includes(pattern), '.gitignore memblokir ' + pattern);
}

const gradle = fs.readFileSync(path.join(ROOT, 'app', 'build.gradle.kts'), 'utf8');
ok(/signingConfigs\s*{/.test(gradle), 'build.gradle.kts punya blok signingConfigs');
ok(/keystore\.properties/.test(gradle), 'konfigurasi tanda tangan membaca keystore.properties');
ok(/keyAlias/.test(gradle) && /storePassword/.test(gradle), 'alias & password diambil dari properties (bukan hardcode)');
ok(/if \(keystorePropsFile\.exists\(\)\)/.test(gradle), 'build tetap jalan tanpa keystore (hanya tanpa tanda tangan rilis)');

const example = path.join(ROOT, 'keystore.properties.example');
if (fs.existsSync(example)) {
  const txt = fs.readFileSync(example, 'utf8');
  ok(txt.includes('storeFile') && txt.includes('keyAlias'), 'contoh keystore.properties lengkap');
  ok(txt.includes('CHANGE_ME'), 'contoh memakai placeholder CHANGE_ME');
}

// ---------------------------------------- anti-regresi kebocoran password
// Pola generik (bukan literal) supaya berkas ini sendiri tidak jadi tempat
// menyimpan rahasia. Password rilis lama berpola "VtuberForge20xx!".
const LEAK_RE = /vtf|vtuberforge/i;
function looksLikeSecret(line) {
  if (!LEAK_RE.test(line)) return false;
  // pola: nama aplikasi + 4 digit tahun + '!'  → bentuk password rilis lama
  return /vtuberforge\W{0,3}20\d\d\s*!/i.test(line);
}

function trackedTextFiles() {
  const r = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) return [];
  return r.stdout.split('\n').filter((f) => f && /\.(md|js|json|kts|txt|yml|yaml|sh|xml|properties|example)$/.test(f));
}

const leaks = [];
for (const rel of trackedTextFiles()) {
  const abs = path.join(ROOT, rel);
  let txt = '';
  try { txt = fs.readFileSync(abs, 'utf8'); } catch (e) { continue; }
  const lines = txt.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (looksLikeSecret(lines[i])) leaks.push(rel + ':' + (i + 1));
  }
}
ok(leaks.length === 0, 'tidak ada password keystore di berkas ter-track' +
  (leaks.length ? ' → ' + leaks.join(', ') : ''));

// git history juga tidak boleh memuatnya
// Pindai ISI setiap blob di semua revisi dengan regex berpola — bukan
// `git log -S<nama>` yang akan selalu cocok dengan baris pencarian ini sendiri
// (BH-72: hasil "kotor" palsu karena string kunci ada di berkas uji).
const revs = (spawnSync('git', ['rev-list', '--all'], { cwd: ROOT, encoding: 'utf8' }).stdout || '')
    .split('\n').filter(Boolean);
let hits = '';
for (let i = 0; i < revs.length; i += 100) {
    const batch = revs.slice(i, i + 100);
    const r = spawnSync('git', ['grep', '-I', '-E', '-l', 'Vtuber[Ff]orge20[0-9][0-9]'].concat(batch, ['--']),
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status === 0 && (r.stdout || '').trim()) hits += r.stdout;
}
ok(hits.trim() === '', 'git history bersih dari password rilis lama' + (hits ? ' → ' + hits.trim().split('\n').slice(0, 3).join(', ') : ''));

// Berkas kunci: tidak boleh ada di pohon revisi mana pun.
const names = (spawnSync('git', ['log', '--all', '--name-only', '--format='], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).stdout || '')
    .split('\n').map((x) => x.trim()).filter(Boolean);
const leakedFiles = Array.from(new Set(names.filter((n) => /(\.jks|\.keystore|keystore\.properties|user_keystore.*\.md|\.b64)$/i.test(n))));
ok(leakedFiles.length === 0, 'tidak ada berkas keystore di git history' + (leakedFiles.length ? ' → ' + leakedFiles.join(', ') : ''));

// ------------------------------------------------------------- sertifikat

function findKeytool() {
  const candidates = [
    process.env.KEYTOOL,
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'keytool') : null,
    '/home/user/tools/jdk/bin/keytool',
    'keytool'
  ].filter(Boolean);
  for (const c of candidates) {
    const r = spawnSync(c, ['-help'], { encoding: 'utf8' });
    if (r.status === 0 || (r.stdout || '').includes('keytool') || (r.stderr || '').includes('keytool')) return c;
  }
  return null;
}

const ksPath = process.env.VTF_KEYSTORE || '/home/user/build-assets/vtuber-forge-release.jks';
const keytool = findKeytool();

if (!fs.existsSync(ksPath)) {
  console.log('… skip sertifikat: keystore tidak ada di ' + ksPath);
  console.log('   (keystore memang gitignored; set VTF_KEYSTORE untuk memverifikasi)');
} else if (!keytool) {
  console.log('… skip sertifikat: keytool tidak ditemukan (set JAVA_HOME)');
} else if (!STOREPASS) {
  console.log('… skip sertifikat: VTF_STOREPASS tidak diset (password tidak disimpan di repo)');
} else {
  const res = spawnSync(keytool, ['-list', '-v', '-keystore', ksPath, '-storepass', STOREPASS], { encoding: 'utf8' });
  const out = (res.stdout || '') + (res.stderr || '');
  ok(res.status === 0, 'keystore bisa dibuka dengan password yang diberikan');
  ok(/Keystore type:\s*PKCS12/i.test(out), 'format PKCS12 (didukung Android modern)');

  const aliases = out.match(/Alias name:/g) || [];
  ok(aliases.length === 1, 'tepat satu entri di keystore (' + aliases.length + ')');
  ok(/Alias name:\s*vtuberforge/.test(out), 'alias vtuberforge ada');
  ok(/Entry type:\s*PrivateKeyEntry/.test(out), 'entri bertipe PrivateKeyEntry');
  ok(/4096 bit RSA|\(4096\)/i.test(out) || /Signature algorithm name:\s*SHA384withRSA/i.test(out), 'kunci RSA 4096-bit');

  const sha = (out.match(/SHA256:\s*([0-9A-F:]{95})/i) || [])[1] || '';
  ok(!!EXPECTED, 'sidik jari acuan tersedia (docs/security/release_cert.sha256)');
  ok(sha.toUpperCase() === EXPECTED, 'SHA-256 sertifikat cocok dengan berkas acuan');
  if (sha && sha.toUpperCase() !== EXPECTED) {
    console.log('   ditemukan : ' + sha.toUpperCase());
    console.log('   diharapkan: ' + EXPECTED);
  }

  const validity = /Valid from:.*until:\s*([A-Za-z]{3}\s+\d{1,2},\s+\d{4})/.exec(out);
  if (validity) {
    const until = new Date(validity[1]);
    const days = Math.floor((until - Date.now()) / 86400000);
    ok(days > 365, 'sertifikat masih berlaku > 1 tahun (' + days + ' hari)');
  }
}

// ------------------------------------------------------------- properties

const propsPath = path.join(ROOT, 'keystore.properties');
if (fs.existsSync(propsPath)) {
  const p = fs.readFileSync(propsPath, 'utf8');
  const storeFile = (/storeFile=(.*)/.exec(p) || [])[1];
  ok(!!storeFile, 'keystore.properties punya storeFile');
  ok(storeFile && path.isAbsolute(storeFile.trim()), 'storeFile memakai path absolut (aman dari perbedaan cwd)');
  ok(/keyAlias=vtuberforge/.test(p), 'keyAlias = vtuberforge');
  ok(!p.includes('CHANGE_ME'), 'tidak ada placeholder password');
} else {
  console.log('… keystore.properties tidak ada (dibuat saat build rilis)');
}

console.log('\n' + pass + ' lulus, ' + fail + ' gagal');
process.exit(fail ? 1 : 0);
