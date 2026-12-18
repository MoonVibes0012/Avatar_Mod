/* ===== VTuber Forge — tests/test_ai_modes_ui.js =====
 * Uji UI (3 viewport) untuk tiga mode baru:
 *   - Force Reasoning (R1-Style): segmen, slider, readout, panel "Lihat langkah"
 *   - Mode Fiksi: segmen Off/Cerita/Roleplay + disclaimer sekali
 *   - Image-to-3D: tombol 🧊 di panel Vision + toggle auto-build + readout
 *
 * Fokusnya bukan "cantik", tetapi: kontrol benar-benar mengubah state engine,
 * tidak ada luberan horizontal di 360 px, dan tidak ada pageerror.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const lib = require('./_ui_lib');

let pass = 0;
const failures = [];
function ok(cond, label, detail) {
    if (cond) { pass++; console.log('  ✓ ' + label + (detail ? ' — ' + detail : '')); }
    else { failures.push(label); console.error('  ✗ ' + label + (detail ? ' — ' + detail : '')); }
}

async function openSettings(page) {
    await page.evaluate(() => {
        if (window.VtfAiModels && typeof window.VtfAiModels.open === 'function') window.VtfAiModels.open();
    });
    await page.waitForTimeout(420);
}

async function closeSettings(page) {
    await page.evaluate(() => {
        if (window.VtfAiModels && typeof window.VtfAiModels.close === 'function') window.VtfAiModels.close();
    });
    await page.waitForTimeout(200);
}

(async () => {
    console.log('ai modes ui');
    const { browser, skip } = await lib.launch();
    if (skip) { console.log('  (dilewati: ' + skip + ')'); process.exit(0); }
    try {
        for (const vp of lib.VIEWPORTS) {
            console.log('-- ' + vp.name);
            const page = await lib.boot(browser, vp);
            await openSettings(page);

            // ---- ada tiga section baru
            const secs = await page.evaluate(() => ({
                reason: !!document.querySelector('[data-role="reason-sec"]'),
                fiction: !!document.querySelector('[data-role="fiction-sec"]'),
                i2d: !!document.querySelector('[data-role="i2d-readout"]'),
                buildBtn: !!document.querySelector('[data-act="vision-build3d"]')
            }));
            ok(secs.reason, 'section Force Reasoning ada');
            ok(secs.fiction, 'section Mode Fiksi ada');
            ok(secs.i2d && secs.buildBtn, 'readout + tombol 🧊 Image-to-3D ada');

            // ---- reasoning: pilih R1 → slider aktif, state engine berubah
            await page.click('[data-reason-seg="r1"]');
            await page.waitForTimeout(200);
            const r1 = await page.evaluate(() => ({
                mode: window.VtfReasoning.mode(),
                readout: document.querySelector('[data-role="reason-readout"]').textContent,
                sliderOn: !document.querySelector('input[data-reason="max"]').disabled,
                tag: document.querySelector('[data-role="reason-tag"]').textContent
            }));
            ok(r1.mode === 'r1', 'klik R1-Style mengubah engine', r1.mode);
            ok(/R1-Style/.test(r1.readout), 'readout reasoning diperbarui', r1.readout);
            ok(r1.sliderOn, 'slider Max Reasoning Tokens aktif di mode R1');
            ok(/R1-Style/.test(r1.tag), 'tag section = R1-Style');

            // geser slider → anggaran berubah (dijepit)
            await page.evaluate(() => {
                const el = document.querySelector('input[data-reason="max"]');
                el.value = '1024';
                el.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await page.waitForTimeout(160);
            const budget = await page.evaluate(() => window.VtfReasoning.maxTokens());
            ok(budget === 1024, 'slider mengubah anggaran token', String(budget));

            // "Lihat langkah" mengurai blok pikir terakhir (kosong → 0 langkah, tidak error)
            await page.click('[data-act="reason-preview"]');
            await page.waitForTimeout(200);
            const steps = await page.evaluate(() => {
                const box = document.querySelector('[data-role="reason-out"]');
                return { hidden: box.hidden, text: box.textContent.trim().slice(0, 80) };
            });
            ok(!steps.hidden && steps.text.length > 0, 'panel "Lihat langkah" menampilkan ringkasan', steps.text.slice(0, 40));

            // ---- fiction: roleplay + disclaimer
            await page.click('[data-fiction-seg="roleplay"]');
            await page.waitForTimeout(220);
            const fx = await page.evaluate(() => ({
                mode: window.VtfFiction.mode(),
                readout: document.querySelector('[data-role="fiction-readout"]').textContent,
                note: document.querySelector('[data-role="fiction-note"]').textContent,
                tag: document.querySelector('[data-role="fiction-tag"]').textContent,
                shown: window.VtfFiction.disclaimerShown()
            }));
            ok(fx.mode === 'roleplay', 'klik Roleplay mengubah engine', fx.mode);
            ok(/Roleplay/.test(fx.readout) && /Roleplay/.test(fx.tag), 'readout + tag fiksi = Roleplay');
            ok(/kebijakan keselamatan/i.test(fx.note), 'catatan kebijakan keselamatan tampil di panel', fx.note.slice(0, 40));
            ok(fx.shown === true, 'disclaimer ditandai sudah tampil (tidak diulang)');

            // ---- image-to-3d: toggle auto-build mengubah engine
            await page.evaluate(() => {
                const el = document.querySelector('input[data-switch="autoBuild3d"]');
                el.checked = true;
                el.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await page.waitForTimeout(160);
            const auto = await page.evaluate(() => window.VtfImageTo3d.autoBuild());
            ok(auto === true, 'toggle auto-build 3D tersimpan di engine');

            // tombol 🧊 tanpa gambar → toast jelas, bukan diam.
            // Toast menghilang sendiri dalam ~1,2 s, jadi dipasang perekam
            // MutationObserver sebelum klik — bukan membaca DOM setelahnya.
            await page.evaluate(() => {
                window.__vtfToasts = [];
                new MutationObserver((muts) => {
                    muts.forEach((m) => m.addedNodes.forEach((n) => {
                        if (n.nodeType === 1 && n.classList && n.classList.contains('vtf-toast')) {
                            window.__vtfToasts.push(n.textContent.trim());
                        }
                    }));
                }).observe(document.body, { childList: true, subtree: true });
            });
            await page.click('[data-act="vision-build3d"]');
            await page.waitForTimeout(420);
            const toasts = await page.evaluate(() => window.__vtfToasts || []);
            const toast = toasts.join(' | ');
            ok(/unggah|upload|gambar/i.test(toast), 'tanpa gambar → pesan jelas', toast.slice(0, 60));

            // ---- tidak ada luberan & error
            const m = await lib.measure(page);
            ok(m.scrollWidth <= m.innerWidth + 2, 'tidak ada luberan horizontal', m.scrollWidth + '/' + m.innerWidth);
            ok(page._vtfErrors.length === 0, '0 pageerror/console.error', page._vtfErrors.slice(0, 2).join(' | '));

            const dir = lib.shotDir('ai-modes');
            await page.screenshot({ path: path.join(dir, 'settings-' + vp.name + '.png'), fullPage: false });
            await page.close();
        }
    } finally {
        await browser.close();
    }

    console.log('\n' + pass + ' lulus, ' + failures.length + ' gagal');
    if (failures.length) {
        console.error('Gagal: ' + failures.join(' | '));
        process.exit(1);
    }
    console.log('test_ai_modes_ui: OK');
})().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
});
