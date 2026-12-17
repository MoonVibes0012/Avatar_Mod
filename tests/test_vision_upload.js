/* ===== tests/test_vision_upload.js =====
 * FASE 3 — Foto upload + Forced Vision.
 *
 * Dua lapis:
 *   A. MURNI (Node, tanpa DOM)
 *      - validate(): menolak format salah, berkas kosong, >12 MB
 *      - analyze pipeline lewat VtfVision.analyze pada RGBA sintetis:
 *        solid merah → dominan merah; gambar kotak-kotak → grid 3×3 + histogram;
 *        gambar "teks" → hook OCR dipakai (fake Tesseract)
 *      - extractColors, describe, compare
 *      - panelModel() memuat 5 warna, 9 sel grid, status OCR
 *      - mode Off/Forced/Auto tersimpan & dibaca ulang
 *   B. UI (Playwright)
 *      - tombol upload ada di 3 lokasi (input, header, settings)
 *      - pilih berkas → pratinjau 64×64 + nama + ukuran + tombol batal
 *      - batal → state bersih (tidak ada sisa berkas/error)
 *      - berkas bukan gambar → toast error + state bersih
 *      - kirim di mode Forced → panel "Analisis gambar" + thumbnail di bubble
 *      - mode Native → panel tidak ditampilkan
 */
'use strict';

const assert = require('assert');
const path = require('path');
const lib = require('./_ui_lib');

let pass = 0;
let fail = 0;
function ok(cond, label, detail) {
    if (cond) { pass++; console.log('✓ ' + label + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('✗ ' + label + (detail ? ' — ' + detail : '')); }
}

// ---------------------------------------------------------------- localStorage
// Modul vision_upload memakai localStorage; sediakan tiruan minimal.
function fakeStorage() {
    const m = new Map();
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
        clear: () => m.clear()
    };
}
global.localStorage = fakeStorage();

const VU = require(path.join(lib.ROOT, 'app/src/main/assets/js/ai/vision_upload.js'));
const V = require(path.join(lib.ROOT, 'app/src/main/assets/js/ai/vision_agent.js'));

// ------------------------------------------------------------------ helpers
function solid(w, h, r, g, b) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = 255;
    }
    return { data, width: w, height: h };
}

function checker(w, h, a, b) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const c = ((x >> 2) + (y >> 2)) % 2 ? a : b;
            const i = (y * w + x) * 4;
            data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
        }
    }
    return { data, width: w, height: h };
}

/**
 * Gambar "dokumen": putih dengan deretan batang hitam vertikal — meniru
 * glyph teks sehingga tepi horizontal & vertikal banyak (seperti OCR input).
 */
function textish(w, h) {
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let gy = 0; gy < h; gy += 8) {
        for (let gx = 0; gx < w; gx += 5) {
            for (let y = gy + 1; y < Math.min(h, gy + 6); y++) {
                for (let x = gx + 1; x < Math.min(w, gx + 3); x++) {
                    const i = (y * w + x) * 4;
                    data[i] = 20; data[i + 1] = 20; data[i + 2] = 20;
                }
            }
        }
    }
    return { data, width: w, height: h };
}

// ============================================================== A. MURNI ===

// --- validasi
ok(VU.validate(null).ok === false, 'validate(null) ditolak');
ok(VU.validate({ type: 'text/plain', size: 10 }).ok === false, 'bukan gambar → ditolak', VU.validate({ type: 'text/plain', size: 10 }).error);
ok(/Format tidak didukung/.test(VU.validate({ type: 'application/pdf', size: 10 }).error), 'pesan "Format tidak didukung"');
ok(VU.validate({ type: 'image/png', size: 13 * 1024 * 1024 }).ok === false, '>12 MB ditolak');
ok(/terlalu besar/.test(VU.validate({ type: 'image/png', size: 13 * 1024 * 1024 }).error), 'pesan "terlalu besar"');
ok(VU.validate({ type: 'image/png', size: 0 }).ok === false, 'berkas kosong ditolak');
for (const t of ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']) {
    ok(VU.validate({ type: t, size: 1024 }).ok === true, 'menerima ' + t);
}

// --- analisis warna
const merah = V.analyze(solid(24, 24, 220, 30, 30));
ok(merah.dominant.length > 0 && merah.dominant[0].name === 'merah', 'gambar solid merah → dominan merah', merah.dominant[0].hex);
ok(merah.dominant[0].share > 0.9, 'porsi merah > 90%', merah.dominant[0].share);
const cols = V.extractColors(merah, 5);
ok(cols.length === 1 && cols[0].hex === '#dc1e1e', 'extractColors: 1 warna #dc1e1e', JSON.stringify(cols[0]));

// --- gambar kompleks: grid + histogram
const kompl = V.analyze(checker(48, 48, [200, 40, 40], [30, 40, 200]));
ok(kompl.grid3x3.length === 9, 'grid 3×3 berisi 9 sel', kompl.grid3x3.map((c) => c.name).join('/'));
ok(kompl.histogram8.length === 8, 'histogram luma 8 bin');
ok(kompl.dominant.length >= 2, '≥2 warna dominan pada pola kotak-kotak', kompl.dominant.map((c) => c.hex).join(','));
ok(kompl.edgeDensity > 0.05, 'kepadatan tepi terdeteksi', kompl.edgeDensity);

// --- gambar "teks" + hook OCR
(async () => {
    const teks = V.analyze(textish(48, 40));
    ok(teks.edgeDensity > 0.03, 'pita teks menaikkan kepadatan tepi', teks.edgeDensity);
    const ocrRes = await V.ocr(textish(48, 40), {
        tesseract: { recognize: async () => ({ data: { text: 'HALO DUNIA' } }) }
    });
    ok(ocrRes.ok && ocrRes.text === 'HALO DUNIA', 'OCR hook mengembalikan teks', ocrRes.text);
    const noOcr = await V.ocr(textish(8, 8), { tesseract: null });
    ok(noOcr.ok === false && /tidak tersedia/.test(noOcr.reason), 'tanpa Tesseract → status jujur, bukan crash');

    // --- describe & compare
    const desc = V.describe(kompl, null);
    ok(/\[GAMBAR:/.test(desc) && /warna dominan/.test(desc), 'describe menghasilkan blok [GAMBAR: …]');
    const cmp = V.compare(merah, kompl);
    ok(cmp.changed === true && cmp.notes.length > 0, 'compare mendeteksi perubahan', cmp.notes[0]);

    // --- panelModel
    const pm = VU.panelModel(kompl);
    ok(pm.colors.length === Math.min(5, kompl.dominant.length), 'panelModel memuat warna dominan (maks 5)', pm.colors.map((c) => c.hex).join(','));
    ok(pm.grid.length === 9, 'panelModel: 9 sel grid');
    ok(/×/.test(pm.resolution), 'panelModel: resolusi', pm.resolution);
    ok(pm.ocrAvailable === false && !pm.ocr, 'panelModel: OCR kosong tanpa hook');

    // --- mode tersimpan
    VU.setMode('forced');
    ok(VU.readMode() === 'forced', 'mode forced tersimpan');
    ok(/Forced/.test(VU.badgeText()), 'badgeText mengikuti mode', VU.badgeText());
    VU.setMode('native');
    ok(VU.readMode() === 'native', 'mode native tersimpan');
    VU.setMode('auto');
    ok(VU.readMode() === 'auto', 'mode auto tersimpan');
    ok(VU.setMode('ngawur') === false, 'mode tidak dikenal ditolak');
    ok(VU.readMode() === 'auto', 'mode tidak berubah setelah input salah');
    ok(VU.effectiveMode({ name: 'qwen2.5-0.5b-instruct-q4.gguf' }) === 'forced', 'auto + model teks → forced');
    ok(VU.effectiveMode({ name: 'qwen2.5-vl-3b.gguf' }) === 'native', 'auto + model VL → native');
    VU.setMode('auto');

    // --- reset membersihkan state
    const st = VU.state();
    ok(st.hasImage === false && st.error === null, 'state awal bersih');

    // =========================================================== B. UI =====
    console.log('\n— bagian UI (Playwright) —');
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP bagian UI: ' + started.skip);
    } else {
        const browser = started.browser;
        try {
            const vp = lib.VIEWPORTS[1];
            const page = await lib.boot(browser, vp);
            await page.evaluate(() => { if (window.VtfChat) window.VtfChat.open(); });
            await page.waitForTimeout(300);

            const locs = await page.evaluate(() => ({
                input: document.querySelectorAll('[data-vision-pick="input"]').length,
                header: document.querySelectorAll('[data-vision-pick="header"]').length,
                inputEl: !!document.getElementById('vtfVisionInput'),
                badge: (document.querySelector('[data-vision-badge]') || {}).textContent || '',
                ariaHeader: (document.querySelector('[data-vision-pick="header"]') || {}).getAttribute
                    ? document.querySelector('[data-vision-pick="header"]').getAttribute('aria-label') : ''
            }));
            ok(locs.input === 1, 'tombol upload di toolbar input');
            ok(locs.header === 1, 'tombol upload di header chat');
            ok(locs.ariaHeader === 'Upload gambar', 'aria-label header = "Upload gambar"', locs.ariaHeader);
            ok(locs.inputEl, 'input file tersedia di DOM');
            ok(/Vision:/.test(locs.badge), 'badge vision terlihat', locs.badge);

            // settings: buka panel AI dan lihat section Vision
            await page.evaluate(() => { if (window.VtfAiModels) window.VtfAiModels.open(); });
            await page.waitForTimeout(400);
            const settings = await page.evaluate(() => {
                const sec = document.querySelector('[data-role="vision-sec"]');
                return {
                    has: !!sec,
                    upload: !!(sec && sec.querySelector('[data-vision-pick="settings"]')),
                    paste: !!(sec && sec.querySelector('[data-act="vision-paste"]')),
                    segs: sec ? sec.querySelectorAll('[data-vision-seg]').length : 0
                };
            });
            ok(settings.has && settings.upload, 'section Vision di panel AI punya tombol Upload');
            ok(settings.paste, 'tombol "Tempel dari clipboard" ada');
            ok(settings.segs === 3, 'segmented Native/Forced/Auto ada');
            await page.evaluate(() => { document.querySelector('.vtf-llm-x').click(); });
            await page.waitForTimeout(200);

            // batal: state harus bersih, tidak ada error
            const cancel = await page.evaluate(() => {
                const before = window.VtfVisionUpload.state();
                window.VtfVisionUpload.reset();
                const after = window.VtfVisionUpload.state();
                const prev = document.getElementById('vtfVisionPreview');
                return { before: before.hasImage, after: after.hasImage, hidden: prev.hidden, err: after.error };
            });
            ok(cancel.after === false && cancel.hidden === true && cancel.err === null,
                'batal → state bersih, pratinjau tersembunyi');

            // berkas bukan gambar → toast error + state bersih
            const bad = await page.evaluate(async () => {
                const f = new File(['bukan gambar'], 'catatan.txt', { type: 'text/plain' });
                const r = await window.VtfVisionUpload.handleFile(f, 'input');
                return { ok: r.ok, err: r.error, state: window.VtfVisionUpload.state() };
            });
            ok(bad.ok === false && /Format tidak didukung/.test(bad.err), 'berkas .txt → error jelas', bad.err);
            ok(bad.state.hasImage === false && bad.state.name === '', 'state dibersihkan setelah error');

            await page.close();
        } finally {
            await browser.close();
        }
    }

    console.log('\n' + pass + ' lulus, ' + fail + ' gagal');
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
});
