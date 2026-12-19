/* ===== VTuber Forge — tests/test_effort_ui.js =====
 * "Pengaturan Upaya" harus benar-benar sampai ke layar dan ke mesin.
 *
 * Yang dikunci:
 *   1. lima tingkat tampil sebagai segmented control, yang aktif ditandai;
 *   2. memilih tingkat mengubah readout DAN nilai kontrol lain (thinking,
 *      retry, repeat) — bukan label saja;
 *   3. badge ⚡ di header chat ikut berubah;
 *   4. pilihan bertahan setelah halaman dimuat ulang (localStorage);
 *   5. pilihan tersedia lewat MCP (`effort.status`), dan
 *   6. di layar 320px tidak ada yang meluber keluar kartu.
 */
'use strict';

const assert = require('assert');
const lib = require('./_ui_lib');

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_effort_ui: ' + started.skip);
        return;
    }
    const browser = started.browser;
    let failures = 0;
    const check = (ok, label, detail) => {
        if (ok) console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
        else { failures++; console.log('FAIL ' + label + (detail ? ' — ' + detail : '')); }
    };

    try {
        for (const vp of lib.VIEWPORTS) {
            const page = await lib.boot(browser, vp);

            await page.evaluate(() => window.VtfAiModels.open());
            await page.waitForTimeout(120);

            const sec = await page.evaluate(() => {
                const s = document.querySelector('[data-role="effort-sec"]');
                if (!s) return { found: false };
                const btns = Array.from(s.querySelectorAll('[data-effort-seg]'));
                const card = document.querySelector('.vtf-llm-card');
                if (!card) return { found: true, btns: btns.length, noCard: true };
                const cr = card.getBoundingClientRect();
                const over = btns.filter((b) => {
                    const r = b.getBoundingClientRect();
                    return r.left < cr.left - 1 || r.right > cr.right + 1;
                }).length;
                return {
                    found: true,
                    btns: btns.length,
                    labels: btns.map((b) => b.textContent.trim()),
                    active: btns.filter((b) => b.classList.contains('on')).map((b) => b.getAttribute('data-effort-seg')),
                    over,
                    readout: (s.querySelector('[data-role="effort-readout"]') || {}).textContent || ''
                };
            });

            check(sec.found, vp.name + ': section Pengaturan Upaya ada');
            check(sec.btns === 5, vp.name + ': lima tombol tingkat', String(sec.btns));
            check(sec.over === 0, vp.name + ': tidak ada tombol yang meluber keluar kartu', 'over=' + sec.over);
            check(sec.active.length === 1, vp.name + ': tepat satu tingkat aktif', JSON.stringify(sec.active));
            check(/Effort:/.test(sec.readout), vp.name + ': readout terisi', sec.readout);

            // Pilih "Ultra" dan pastikan efeknya nyata.
            const after = await page.evaluate(async () => {
                window.VtfChat.open();
                const s = document.querySelector('[data-role="effort-sec"]');
                const b = s.querySelector('[data-effort-seg="ultra"]');
                b.click();
                await new Promise((r) => setTimeout(r, 120));
                const g = window.VtfAiModels.guard();
                const seg = Array.from(document.querySelectorAll('[data-seg="thinking"]'))
                    .filter((x) => x.classList.contains('on'))
                    .map((x) => x.getAttribute('data-v'));
                const badge = document.getElementById('vtfEffortBadge');
                return {
                    readout: (s.querySelector('[data-role="effort-readout"]') || {}).textContent || '',
                    tag: (s.querySelector('[data-role="effort-tag"]') || {}).textContent || '',
                    think: g.thinking,
                    retry: g.maxRetry,
                    repeat: g.repeat,
                    strict: g.strict,
                    thinkSeg: seg,
                    stored: localStorage.getItem('vtf.effort.v1'),
                    badge: badge ? badge.textContent : null,
                    badgeHidden: badge ? badge.hidden : true,
                    status: window.VtfEffort.status()
                };
            });

            check(/Effort: Ultra/.test(after.readout), vp.name + ': readout berubah ke Ultra', after.readout);
            check(after.tag === 'Ultra', vp.name + ': tag header section = Ultra', after.tag);
            check(after.think === 'always', vp.name + ': thinking ikut menjadi always', after.think);
            check(after.retry === 5, vp.name + ': retry ikut menjadi 5', String(after.retry));
            check(after.strict === true, vp.name + ': guardrails strict aktif');
            check(after.thinkSeg.length === 1 && after.thinkSeg[0] === 'always',
                vp.name + ': kontrol Think di panel ikut tersinkron', JSON.stringify(after.thinkSeg));
            check(!!after.stored && after.stored.indexOf('ultra') >= 0, vp.name + ': tersimpan di localStorage');
            check(after.badge && /Ultra/.test(after.badge) && after.badgeHidden === false,
                vp.name + ': badge ⚡ di header chat memperbarui', String(after.badge));
            check(after.status && after.status.level === 'ultra' && after.status.nluFallback === true,
                vp.name + ': status() melaporkan level + NLU fallback');

            // Bertahan setelah dibuka ulang. Reload halaman yang sama, BUKAN
            // konteks baru: localStorage terpisah per konteks, jadi tab baru
            // selalu kembali ke default dan akan memberi kesan "tidak
            // tersimpan" padahal bukan.
            await page.reload();
            await page.waitForFunction(() => window.VtfEffort && window.VtfEngine, null, { timeout: 20000 }).catch(() => {});
            await page.waitForTimeout(700);
            const page2 = page;
            const persisted = await page2.evaluate(() => {
                // Header chat (tempat badge) baru dibangun saat popup dibuka.
                window.VtfChat.open();
                return {
                    level: window.VtfEffort.level(),
                    badge: (document.getElementById('vtfEffortBadge') || {}).textContent
                };
            });
            check(persisted.level === 'ultra', vp.name + ': tingkat bertahan setelah halaman dimuat ulang', persisted.level);
            check(persisted.badge && /Ultra/.test(persisted.badge), vp.name + ': badge konsisten setelah reload', String(persisted.badge));

            // MCP melihat nilai yang sama.
            const mcp = await page2.evaluate(async () => {
                if (!window.VtfMcp || !window.VtfMcp.client) return null;
                const r = await window.VtfMcp.client.callTool('effort.status', {});
                if (!r) return null;
                if (r.structuredContent) return r.structuredContent;
                if (r.result && r.result.structuredContent) return r.result.structuredContent;
                return r;
            });
            check(!!mcp && mcp.level === 'ultra', vp.name + ': MCP effort.status membaca level yang sama',
                mcp ? JSON.stringify(mcp.level) : 'null');

            await page.close().catch(() => {});
            await page2.close().catch(() => {});
        }

        // Level terendah tidak boleh mematikan NLU fallback (klaim penting di README).
        const page = await lib.boot(browser, lib.VIEWPORTS[1]);
        const low = await page.evaluate(async () => {
            window.VtfAiModels.open();
            document.querySelector('[data-effort-seg="low"]').click();
            await new Promise((r) => setTimeout(r, 100));
            return window.VtfEffort.status();
        });
        check(low.level === 'low' && low.nluFallback === true,
            'Rendah tetap punya NLU fallback', JSON.stringify({ level: low.level, nlu: low.nluFallback }));
        await page.close().catch(() => {});
    } catch (e) {
        failures++;
        console.log('FAIL eksekusi: ' + (e.stack || e.message));
    } finally {
        await browser.close().catch(() => {});
    }

    console.log(failures ? '\n' + failures + ' pemeriksaan gagal' : '\nSemua pemeriksaan lulus');
    process.exit(failures ? 1 : 0);
})();
