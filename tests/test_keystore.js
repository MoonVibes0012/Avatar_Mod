/* ===== tests/test_keystore.js =====
 * Verifikasi keystore rilis — kunci yang salah akan membuat APK yang tidak
 * bisa di-update di atas versi lama (Android menolak tanda tangan berbeda).
 *
 * Yang diperiksa:
 *   1. sidik jari SHA-256 sertifikat = D7:C9:F2:…:66:14 (dari user_keystore.md)
 *   2. alias `vtuberforge` ada dan bertipe PrivateKeyEntry
 *   3. hanya satu entri (tidak ada kunci nyasar)
 *   4. `keystore.properties` menunjuk berkas absolut & tidak ikut ter-commit
 *
 * Keystore TIDAK ada di repo (gitignored). Uji ini mencari di
 * VTF_KEYSTORE atau /home/user/build-assets/release.keystore; kalau tidak ada,
 * bagian sertifikat dilewati dengan pesan jelas.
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
const EXPECTED = 'D7:C9:F2:B5:B8:32:16:C4:8C:6E:6A:D2:E8:35:29:A4:15:AD:1E:5D:E1:88:A7:34:AB:22:DB:52:C6:2D:66:14';
const STOREPASS = process.env.VTF_STOREPASS || 'VtuberForge2024!';

// ------------------------------------------------------------- bagian statis

const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
for (const pattern of ['*.keystore', '*.jks', 'keystore.properties', 'user_keystore.md']) {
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
  ok(!txt.includes('VtuberForge2024'), 'contoh properties tidak memuat password asli');
}

// ------------------------------------------------------------- sertifikat

function findKeytool() {
  const candidates = [
    process.env.KEYTOOL,
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'keytool') : null,
    '/home/user/opt/jdk17/bin/keytool',
    'keytool'
  ].filter(Boolean);
  for (const c of candidates) {
    const r = spawnSync(c, ['-help'], { encoding: 'utf8' });
    if (r.status === 0 || (r.stdout || '').includes('keytool') || (r.stderr || '').includes('keytool')) return c;
  }
  return null;
}

const ksPath = process.env.VTF_KEYSTORE || '/home/user/build-assets/release.keystore';
const keytool = findKeytool();

if (!fs.existsSync(ksPath)) {
  console.log('… skip sertifikat: keystore tidak ada di ' + ksPath);
  console.log('   (keystore memang gitignored; set VTF_KEYSTORE untuk memverifikasi)');
} else if (!keytool) {
  console.log('… skip sertifikat: keytool tidak ditemukan (set JAVA_HOME)');
} else {
  const res = spawnSync(keytool, ['-list', '-v', '-keystore', ksPath, '-storepass', STOREPASS], { encoding: 'utf8' });
  const out = (res.stdout || '') + (res.stderr || '');
  ok(res.status === 0, 'keystore bisa dibuka dengan password yang diberikan');
  ok(/Keystore type:\s*PKCS12/i.test(out), 'format PKCS12 (didukung Android modern)');

  const aliases = out.match(/Alias name:/g) || [];
  ok(aliases.length === 1, 'tepat satu entri di keystore (' + aliases.length + ')');
  ok(/Alias name:\s*vtuberforge/.test(out), 'alias vtuberforge ada');
  ok(/Entry type:\s*PrivateKeyEntry/.test(out), 'entri bertipe PrivateKeyEntry');

  const sha = (out.match(/SHA256:\s*([0-9A-F:]{95})/i) || [])[1] || '';
  ok(sha.toUpperCase() === EXPECTED, 'SHA-256 sertifikat cocok dengan user_keystore.md');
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
