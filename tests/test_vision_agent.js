/* ===== VTuber Forge — tests/test_vision_agent.js =====
 * Uji FORCED VISION v2: metrik, warna dominan, grid 3×3, deskripsi prompt,
 * mode native/forced/auto, OCR opsional, dan ketahanan terhadap input rusak.
 *
 * Frame dibuat sintetis (RGBA) supaya uji deterministik tanpa kamera.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const VA = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/vision_agent.js'));

let pass = 0;
const failures = [];
async function test(name, fn) {
    try {
        await fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        failures.push(name);
        console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message));
    }
}

/** Frame solid satu warna. */
function solid(r, g, b, w, h) {
    w = w || 32; h = h || 24;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
    return { data, width: w, height: h };
}

/** Frame dua warna: kiri/kanan (uji grid + dominan). */
function halves(c1, c2, w, h) {
    w = w || 30; h = h || 30;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const c = x < w / 2 ? c1 : c2;
            data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
        }
    }
    return { data, width: w, height: h };
}

async function main() {
    await test('frame hitam: gelap, kontras nol, dominan hitam', () => {
        const f = VA.analyze(solid(0, 0, 0));
        assert.strictEqual(f.tone, 'gelap');
        assert.strictEqual(f.contrast, 0);
        assert.strictEqual(f.dominant[0].hex, '#000000');
        assert.strictEqual(f.dominant[0].name, 'hitam');
        assert.ok(f.dominant[0].share > 0.99);
    });

    await test('frame putih: terlalu terang, dominan putih', () => {
        const f = VA.analyze(solid(255, 255, 255));
        assert.strictEqual(f.tone, 'terlalu terang');
        assert.strictEqual(f.dominant[0].name, 'putih');
    });

    await test('merah murni dikenali sebagai "merah"', () => {
        const f = VA.analyze(solid(220, 30, 30));
        assert.strictEqual(f.dominant[0].name, 'merah');
        assert.strictEqual(f.dominant[0].hex, '#dc1e1e');
    });

    await test('dominan tidak pernah mengklasifikasi abu sebagai merah (bug v1)', () => {
        const f = VA.analyze(solid(128, 128, 128));
        assert.strictEqual(f.dominant[0].name, 'abu');
        assert.ok(Math.abs(f.saturation) < 0.01);
    });

    await test('dua warna terdeteksi dengan porsi ±50%', () => {
        const f = VA.analyze(halves([20, 40, 220], [240, 200, 40]));
        assert.strictEqual(f.dominant.length >= 2, true);
        const shares = f.dominant.slice(0, 2).map((c) => c.share);
        shares.forEach((s) => assert.ok(s > 0.35 && s < 0.65, 'share ' + s));
    });

    await test('grid 3×3 memisahkan kiri dan kanan', () => {
        const f = VA.analyze(halves([20, 40, 220], [240, 200, 40]));
        assert.strictEqual(f.grid3x3.length, 9);
        assert.ok(f.grid3x3[0].b > f.grid3x3[0].r, 'kiri atas harus biru');
        assert.ok(f.grid3x3[2].r > f.grid3x3[2].b, 'kanan atas harus kekuningan');
    });

    await test('histogram 8 bin berjumlah 1', () => {
        const f = VA.analyze(halves([0, 0, 0], [255, 255, 255]));
        const sum = f.histogram8.reduce((a, b) => a + b, 0);
        assert.ok(Math.abs(sum - 1) < 0.01, 'jumlah ' + sum);
    });

    await test('frame bertepi tinggi punya edgeDensity besar', () => {
        const w = 32, h = 32;
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < data.length; i += 4) {
            const p = i / 4;
            const on = (p % 2) === 0;
            data[i] = data[i + 1] = data[i + 2] = on ? 255 : 0;
            data[i + 3] = 255;
        }
        const f = VA.analyze({ data, width: w, height: h });
        assert.ok(f.edgeDensity > 0.4, 'edge ' + f.edgeDensity);
        assert.ok(f.sharpness > 1000, 'sharp ' + f.sharpness);
    });

    await test('frame seragam tidak dianggap tajam', () => {
        const f = VA.analyze(solid(90, 90, 90));
        assert.ok(f.sharpness < 1, 'sharp ' + f.sharpness);
        assert.ok(f.edgeDensity < 0.01);
    });

    await test('kandidat wajah terdeteksi pada warna kulit di tengah', () => {
        const f = VA.analyze(solid(232, 190, 160, 30, 30));
        assert.ok(f.skinRatio > 0.9, 'skin ' + f.skinRatio);
    });

    await test('extractColors membatasi jumlah dan memuat hex+nama', () => {
        const f = VA.analyze(halves([20, 40, 220], [240, 200, 40]));
        const c = VA.extractColors(f, 1);
        assert.strictEqual(c.length, 1);
        assert.ok(/^#[0-9a-f]{6}$/.test(c[0].hex));
        assert.ok(c[0].name.length > 2);
    });

    await test('describe menghasilkan blok [GAMBAR: …] terstruktur', () => {
        const f = VA.analyze(solid(230, 190, 160, 32, 32));
        const d = VA.describe(f, { visible: true, confidence: 0.9 });
        assert.ok(d.startsWith('[GAMBAR: '));
        assert.ok(d.indexOf('warna dominan') >= 0);
        assert.ok(d.indexOf('grid 3x3') >= 0);
        assert.ok(d.indexOf('pelacakan wajah') >= 0);
    });

    await test('describe tanpa frame tetap aman', () => {
        assert.strictEqual(VA.describe(null), '[GAMBAR: tidak ada frame]');
    });

    await test('prompt memuat pertanyaan + blok gambar + instruksi JSON', () => {
        const f = VA.analyze(solid(10, 10, 10, 16, 16));
        const p = VA.buildPrompt('kenapa gelap?', f, null, 'SKILL: a, b');
        assert.ok(p.indexOf('kenapa gelap?') >= 0);
        assert.ok(p.indexOf('[GAMBAR:') >= 0);
        assert.ok(p.indexOf('{"reply"') >= 0);
        assert.ok(p.indexOf('SKILL: a, b') >= 0);
    });

    await test('mode auto: model teks -> forced', () => {
        assert.strictEqual(VA.resolveMode('auto', { name: 'Qwen3.5-0.8B', arch: 'qwen3' }), 'forced');
    });

    await test('mode auto: model dengan mmproj -> native', () => {
        assert.strictEqual(VA.resolveMode('auto', { name: 'gemma-3-4b', mmproj: true }), 'native');
        assert.strictEqual(VA.resolveMode('auto', { name: 'Qwen2-VL-2B' }), 'native');
    });

    await test('mode native dipaksa pada model teks tetap jatuh ke forced', () => {
        assert.strictEqual(VA.resolveMode('native', { name: 'SmolLM2-135M' }), 'forced');
    });

    await test('run forced: menjalankan skill yang dipilih model', async () => {
        const f = VA.analyze(solid(220, 30, 30, 16, 16));
        const calls = [];
        const out = await VA.run('warnai seperti ini', f, {
            mode: 'forced',
            llm: { generate: async () => '{"reply":"dominan merah","skill":"material.set","args":{"color":"#dc1e1e"}}' },
            callTool: async (name, args) => { calls.push([name, args]); return { content: [{ text: 'ok' }] }; }
        });
        assert.strictEqual(out.mode, 'forced');
        assert.strictEqual(out.applied, true);
        assert.strictEqual(calls[0][0], 'material.set');
        assert.strictEqual(calls[0][1].color, '#dc1e1e');
    });

    await test('run tanpa LLM hanya melaporkan metrik, tidak melempar', async () => {
        const f = VA.analyze(solid(0, 0, 0, 16, 16));
        const out = await VA.run('gimana?', f, {});
        assert.ok(out.error);
        assert.ok(out.reply.indexOf('[GAMBAR') >= 0);
    });

    await test('run dengan LLM error tidak melempar', async () => {
        const f = VA.analyze(solid(0, 0, 0, 16, 16));
        const out = await VA.run('gimana?', f, { llm: { generate: async () => { throw new Error('timeout'); } } });
        assert.strictEqual(out.error, 'timeout');
    });

    await test('run native memakai nativeVision bila tersedia', async () => {
        const out = await VA.run('apa ini?', VA.analyze(solid(1, 2, 3, 8, 8)), {
            mode: 'native',
            modelInfo: { mmproj: true },
            nativeVision: async () => ({ reply: 'kubus biru', skill: null, args: {} })
        });
        assert.strictEqual(out.mode, 'native');
        assert.strictEqual(out.reply, 'kubus biru');
    });

    await test('run native yang gagal jatuh ke forced', async () => {
        const out = await VA.run('apa ini?', VA.analyze(solid(1, 2, 3, 8, 8)), {
            mode: 'native',
            modelInfo: { mmproj: true },
            nativeVision: async () => { throw new Error('no projector'); },
            llm: { generate: async () => '{"reply":"fallback","skill":null,"args":{}}' }
        });
        assert.strictEqual(out.mode, 'forced');
        assert.strictEqual(out.reply, 'fallback');
    });

    await test('OCR tanpa Tesseract mengembalikan alasan, bukan error', async () => {
        const r = await VA.ocr(solid(0, 0, 0, 8, 8));
        assert.strictEqual(r.ok, false);
        assert.ok(/Tesseract/.test(r.reason));
    });

    await test('OCR dengan hook palsu mengembalikan teks', async () => {
        const r = await VA.ocr(solid(0, 0, 0, 8, 8), { tesseract: { recognize: async () => ({ data: { text: 'HALO' } }) } });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.text, 'HALO');
    });

    await test('bandingkan dua frame: perubahan dilaporkan', () => {
        const a = VA.analyze(solid(10, 10, 10, 16, 16));
        const b = VA.analyze(solid(240, 240, 240, 16, 16));
        const c = VA.compare(a, b);
        assert.strictEqual(c.changed, true);
        assert.ok(c.notes.join(' ').indexOf('kecerahan') >= 0);
    });

    await test('bandingkan frame identik: tidak ada perubahan', () => {
        const a = VA.analyze(solid(90, 90, 90, 16, 16));
        const b = VA.analyze(solid(90, 90, 90, 16, 16));
        assert.strictEqual(VA.compare(a, b).changed, false);
    });

    await test('input rusak ditolak dengan pesan jelas', () => {
        assert.throws(() => VA.analyze(null), /kosong/);
        assert.throws(() => VA.analyze(new Uint8ClampedArray(5)), /kelipatan 4/);
    });

    await test('capture di Node memberi error yang jelas (tidak crash)', () => {
        assert.throws(() => VA.capture({}), /canvas/);
    });

    console.log('');
    if (failures.length) console.error('GAGAL: ' + failures.length + ' uji');
    else console.log(pass + ' assertion lulus');
    process.exitCode = failures.length ? 1 : 0;
}

main();
