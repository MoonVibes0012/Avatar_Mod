/* ===== VTuber Forge — tests/test_toolbar_ux.js =====
 * Toolbar atas dulu hanya ikon tanpa teks: di HP pengguna harus menebak arti
 * tiap tombol, dan atribut `title` tidak pernah muncul di WebView sentuh.
 *
 * Test ini menuntut tiga hal untuk setiap tombol toolbar:
 *   1. label teks kelihatan (bukan hanya aria-label),
 *   2. target sentuh >= 44 x 44 px,
 *   3. penjelasan in-app lewat data-tip (dipakai js/ui/tooltip.js).
 */
'use strict';

const assert = require('assert');
const lib = require('./_ui_lib');

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_toolbar_ux: ' + started.skip);
        return;
    }
    const browser = started.browser;
    let failures = 0;

    try {
        for (const vp of lib.VIEWPORTS) {
            const page = await lib.boot(browser, vp);
            const info = await page.evaluate(() => {
                return Array.from(document.querySelectorAll('.tb')).map((b) => {
                    const r = b.getBoundingClientRect();
                    const lb = b.querySelector('.tb-lb');
                    const cs = lb ? getComputedStyle(lb) : null;
                    return {
                        id: b.id,
                        aria: b.getAttribute('aria-label'),
                        tip: b.getAttribute('data-tip'),
                        label: lb ? (lb.textContent || '').trim() : '',
                        labelVisible: !!(lb && cs && cs.display !== 'none' && cs.visibility !== 'hidden' &&
                            Number(cs.opacity) > 0 && lb.getBoundingClientRect().height > 0),
                        w: Math.round(r.width),
                        h: Math.round(r.height)
                    };
                });
            });

            assert.ok(info.length >= 4, 'toolbar harus punya minimal 4 tombol, dapat ' + info.length);

            const problems = [];
            info.forEach((b) => {
                if (!b.labelVisible) problems.push(b.id + ': label teks tidak terlihat');
                if (!b.aria) problems.push(b.id + ': aria-label hilang');
                if (!b.tip) problems.push(b.id + ': data-tip (tooltip in-app) hilang');
                if (b.w < 44 || b.h < 44) problems.push(b.id + ': target sentuh ' + b.w + 'x' + b.h + ' < 44');
            });

            if (problems.length) {
                failures++;
                console.log('FAIL ' + vp.name + '\n  ' + problems.join('\n  '));
            } else {
                console.log('OK   ' + vp.name + ' — ' + info.length + ' tombol berlabel, target >= 44px');
            }

            // Tooltip in-app harus benar-benar muncul (bukan atribut mati).
            await page.evaluate(() => {
                const btn = document.querySelector('.tb[data-tip]');
                if (btn && window.VtfTooltip) window.VtfTooltip.show(btn);
            });
            const tip = await page.evaluate(() => {
                const t = document.querySelector('.vtip.show');
                if (!t) return null;
                const r = t.getBoundingClientRect();
                return { text: (t.textContent || '').trim(), w: Math.round(r.width), h: Math.round(r.height) };
            });
            if (!tip || !tip.text || tip.w <= 0) {
                failures++;
                console.log('FAIL ' + vp.name + ': tooltip in-app tidak tampil');
            } else {
                console.log('     tooltip: "' + tip.text + '" (' + tip.w + 'x' + tip.h + ')');
            }

            await page.close();
        }
    } finally {
        await browser.close();
    }

    assert.strictEqual(failures, 0, failures + ' viewport gagal pada uji toolbar');
    console.log('test_toolbar_ux: OK');
})().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
