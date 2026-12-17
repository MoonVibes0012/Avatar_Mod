/* ===== tests/test_distill_ui.js =====
 * FASE 6C — UI Force Distill di panel AI Settings.
 *
 * Kontrak yang dikunci:
 *   - segmented Off | Light | Full mengubah state + readout + localStorage;
 *   - slider "Panjang minimum thinking" hanya aktif di mode Full;
 *   - tombol "Lihat pola" membuka modal berisi fase + contoh trace, bisa ditutup;
 *   - "Kumpulkan trace" menampilkan spinner + progres + tombol Batal, lalu
 *     selesai dengan ringkasan (model dipalsukan lewat jembatan uji);
 *   - indikator bahasa mengikuti Thinking Language (English/Indonesia);
 *   - badge "🧠 Distill Full/Light" muncul di bubble AI;
 *   - tata letak rapi di 3 viewport (tidak meluber, tidak overlap) + screenshot.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const lib = require('./_ui_lib');

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_distill_ui: ' + started.skip);
        return;
    }
    const browser = started.browser;
    let failures = 0;
    const check = (ok, label, detail) => {
        if (ok) console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
        else { failures++; console.log('FAIL ' + label + (detail ? ' — ' + detail : '')); }
    };
    const outDir = lib.shotDir('user-journey');

    try {
        for (const vp of lib.VIEWPORTS) {
            console.log('\n--- ' + vp.name + ' ---');
            const page = await lib.boot(browser, vp);
            await page.evaluate(() => {
                if (window.VtfChat) window.VtfChat.open();
                if (window.VtfAiModels) window.VtfAiModels.open();
            });
            await page.waitForTimeout(500);

            // ------------------------------------------------- bagian dasar
            const base = await page.evaluate(() => {
                const sec = document.querySelector('[data-role="distill-sec"]');
                if (!sec) return { ok: false };
                sec.scrollIntoView({ block: 'center' });
                const segs = Array.from(sec.querySelectorAll('[data-distill-seg]')).map((b) => b.textContent.trim());
                const roles = sec.querySelector('[role="radiogroup"]') ? true : false;
                const slider = sec.querySelector('input[data-distill="min"]');
                const r = sec.getBoundingClientRect();
                return {
                    ok: true, segs, roles,
                    heading: (sec.querySelector('h4') || {}).textContent || '',
                    sliderAria: slider ? {
                        min: slider.getAttribute('aria-valuemin'),
                        max: slider.getAttribute('aria-valuemax'),
                        now: slider.getAttribute('aria-valuenow')
                    } : null,
                    box: { w: Math.round(r.width), h: Math.round(r.height) },
                    overflowX: sec.scrollWidth - sec.clientWidth
                };
            });
            check(base.ok, 'section Force Distill ada');
            check(base.roles, 'segmented memakai role="radiogroup"');
            check(base.overflowX <= 2, 'section tidak meluber horizontal', base.overflowX + 'px');
            check(!!base.sliderAria && base.sliderAria.max === '256', 'slider punya aria-valuemin/max/now',
                JSON.stringify(base.sliderAria));

            // ---------------------------------------------------- toggle mode
            const toggle = await page.evaluate(async () => {
                const sec = document.querySelector('[data-role="distill-sec"]');
                const out = {};
                const click = async (m) => {
                    sec.querySelector('[data-distill-seg="' + m + '"]').click();
                    await new Promise((r) => setTimeout(r, 60));
                    return {
                        readout: sec.querySelector('[data-role="distill-readout"]').textContent,
                        tag: sec.querySelector('[data-role="distill-tag"]').textContent,
                        slider: sec.querySelector('input[data-distill="min"]').disabled,
                        stored: JSON.parse(localStorage.getItem('vtf.distill.v1') || 'null'),
                        checked: sec.querySelector('[data-distill-seg="' + m + '"]').getAttribute('aria-checked'),
                        marked: /\u2713/.test(sec.querySelector('[data-distill-seg="' + m + '"]').textContent)
                    };
                };
                out.off = await click('off');
                out.light = await click('light');
                out.full = await click('full');
                return out;
            });
            check(/Off/.test(toggle.off.readout), 'Off → readout "Distill: Off"', toggle.off.readout);
            check(toggle.off.slider === true, 'Off → slider disabled');
            check(toggle.light.stored && toggle.light.stored.mode === 'light', 'Light tersimpan di localStorage');
            check(toggle.light.slider === true, 'Light → slider tetap disabled');
            check(/Light/.test(toggle.light.readout), 'Light → readout memuat "Light"', toggle.light.readout);
            check(toggle.full.stored && toggle.full.stored.mode === 'full', 'Full tersimpan di localStorage');
            check(toggle.full.slider === false, 'Full → slider aktif');
            check(/Full/.test(toggle.full.readout) && /seeds/.test(toggle.full.readout),
                'Full → readout "Full · Template v1 · N few-shot seeds"', toggle.full.readout);
            check(toggle.full.checked === 'true' && toggle.full.marked, 'penanda aktif bukan hanya warna (✓ + aria-checked)');

            // ------------------------------------------------ slider minimum
            const sliderRes = await page.evaluate(async () => {
                const sec = document.querySelector('[data-role="distill-sec"]');
                const s = sec.querySelector('input[data-distill="min"]');
                s.value = '160';
                s.dispatchEvent(new Event('input', { bubbles: true }));
                await new Promise((r) => setTimeout(r, 60));
                const d = JSON.parse(localStorage.getItem('vtf.distill.v1') || 'null');
                return {
                    stored: d && d.minThinkingTokens,
                    readout: sec.querySelector('[data-role="distill-readout"]').textContent,
                    label: sec.querySelector('[data-distill-val="min"]').textContent
                };
            });
            check(sliderRes.stored === 160, 'slider 160 tersimpan', String(sliderRes.stored));
            check(/min 160 token/.test(sliderRes.readout), 'readout ikut berubah', sliderRes.readout);
            check(sliderRes.label === '160', 'angka di samping slider = 160');

            // ------------------------------------------------------ modal pola
            const modal = await page.evaluate(async () => {
                document.querySelector('[data-role="distill-sec"] [data-act="distill-patterns"]').click();
                await new Promise((r) => setTimeout(r, 150));
                const m = document.getElementById('vtfDistillModal');
                if (!m) return { open: false };
                const text = m.textContent || '';
                const h = (m.querySelector('h4') || {}).textContent || '';
                const card = m.querySelector('.vtf-vmodal-card').getBoundingClientRect();
                const res = {
                    open: true, heading: h,
                    hasPhases: /Pahami permintaan/.test(text),
                    hasExample: /Contoh trace/.test(text),
                    cardH: Math.round(card.height), vh: window.innerHeight,
                    scrollable: (m.querySelector('.vtf-vmodal-body').scrollHeight > m.querySelector('.vtf-vmodal-body').clientHeight)
                };
                m.querySelector('[data-close]').click();
                await new Promise((r) => setTimeout(r, 80));
                res.closed = !document.getElementById('vtfDistillModal');
                return res;
            });
            check(modal.open && /DeepSeek/i.test(modal.heading), 'modal "Lihat pola" terbuka', modal.heading);
            check(modal.hasPhases, 'modal berisi fase penalaran');
            check(modal.hasExample, 'modal berisi contoh trace');
            check(modal.cardH <= modal.vh, 'modal tidak menutupi seluruh layar', modal.cardH + '/' + modal.vh);
            check(modal.closed, 'modal bisa ditutup');

            // ---------------------------------------------- kumpulkan trace
            const collect = await page.evaluate(async () => {
                const sec = document.querySelector('[data-role="distill-sec"]');
                const btn = sec.querySelector('[data-act="distill-collect"]');
                btn.click();
                await new Promise((r) => setTimeout(r, 60));
                const box = sec.querySelector('[data-role="distill-progress"]');
                const spin = !!box.querySelector('.vtf-spin');
                const cancel = !!box.querySelector('[data-act="distill-cancel"]');
                // tunggu selesai (model palsu menjawab kosong → cepat)
                for (let i = 0; i < 60; i++) {
                    if (!/Trace \d|Menyiapkan/.test(box.textContent) && box.textContent.trim()) break;
                    await new Promise((r) => setTimeout(r, 100));
                }
                return { spin, cancel, done: box.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) };
            });
            check(collect.spin, 'spinner muncul saat mengumpulkan trace');
            check(collect.cancel, 'tombol Batal tersedia saat mengumpulkan');
            check(/Selesai|Dibatalkan/.test(collect.done), 'progres berakhir dengan ringkasan', collect.done);

            // -------------------------------------------- sinkron bahasa
            const langSync = await page.evaluate(async () => {
                if (window.VtfAiModels) window.VtfAiModels.setGuard('lang', 'en');
                await new Promise((r) => setTimeout(r, 80));
                const en = document.querySelector('[data-role="distill-lang"]').textContent;
                if (window.VtfAiModels) window.VtfAiModels.setGuard('lang', 'id');
                await new Promise((r) => setTimeout(r, 80));
                const id = document.querySelector('[data-role="distill-lang"]').textContent;
                return { en, id };
            });
            check(/English/.test(langSync.en), 'bahasa EN tersinkron', langSync.en);
            check(/Indonesia/.test(langSync.id), 'bahasa ID tersinkron', langSync.id);

            // ------------------------------------------------ badge di bubble
            const badge = await page.evaluate(async () => {
                if (window.VtfAiModels) window.VtfAiModels.setGuard('lang', 'id');
                window.VtfChat.renderBot('Jawaban uji dengan distill.', { distill: 'full', thinkMode: 'always' });
                window.VtfChat.renderBot('Jawaban uji light.', { distill: 'light' });
                window.VtfChat.renderBot('Fallback.', { distill: 'full', distillFallback: true });
                await new Promise((r) => setTimeout(r, 100));
                const badges = Array.from(document.querySelectorAll('#vtfChat .vtf-dbadge')).map((b) => b.textContent);
                const fb = Array.from(document.querySelectorAll('#vtfChat .vtf-dfallback')).map((b) => b.textContent);
                return { badges, fb };
            });
            check(badge.badges.some((t) => /Distill Full/.test(t)), 'badge "🧠 Distill Full" muncul di bubble', badge.badges.join(' | '));
            check(badge.badges.some((t) => /Distill Light/.test(t)), 'badge "🧠 Distill Light" muncul di bubble');
            check(badge.fb.length === 1, 'info fallback tampil saat distill gagal');

            // -------------------------------------------------------- layout
            const m = await lib.measure(page);
            check(m.scrollWidth <= m.innerWidth + 1, 'dokumen tidak melebar', m.scrollWidth + '/' + m.innerWidth);
            const overlaps = m.overlap.filter((o) => o.a === 'chat' || o.b === 'chat');
            check(overlaps.length === 0, 'panel AI vs chat tidak tumpang tindih');

            await page.evaluate(() => {
                const sec = document.querySelector('[data-role="distill-sec"]');
                if (sec) sec.scrollIntoView({ block: 'start' });
            });
            await page.waitForTimeout(200);
            await page.screenshot({ path: path.join(outDir, vp.name + '-08-distill.png') });
            await page.close();
        }
    } finally {
        await browser.close();
    }

    console.log('\n' + (failures ? failures + ' pemeriksaan GAGAL' : 'semua pemeriksaan lulus'));
    assert.strictEqual(failures, 0, failures + ' pemeriksaan gagal');
    console.log('test_distill_ui: OK');
})().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
});
