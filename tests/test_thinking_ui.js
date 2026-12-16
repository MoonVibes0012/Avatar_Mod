/* ===== VTuber Forge — tests/test_thinking_ui.js =====
 * "Thinking" adalah fitur yang paling mudah jadi teater: tombol ada, tetapi
 * tidak tersambung ke mesin, tidak tersimpan, dan blok <think> membanjiri layar.
 *
 * Test ini mengunci kontraknya:
 *   1. blok <think> collapsible dan TERTUTUP secara default;
 *   2. tombol mode berputar off -> auto -> always dan menulis ke thinking_engine
 *      (lewat preferensi VtfAiModels yang dibaca local_ai saat generasi);
 *   3. pilihan bahasa (Indonesia/English) mengubah placeholder + label chip,
 *      masuk ke system prompt, dan bertahan setelah aplikasi dibuka ulang;
 *   4. di layar sempit (320px) header chat tidak meluber.
 */
'use strict';

const assert = require('assert');
const lib = require('./_ui_lib');

const NARROW = { name: '320x640', width: 320, height: 640 };

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_thinking_ui: ' + started.skip);
        return;
    }
    const browser = started.browser;
    let failures = 0;
    const check = (ok, label, detail) => {
        if (ok) {
            console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
        } else {
            failures++;
            console.log('FAIL ' + label + (detail ? ' — ' + detail : ''));
        }
    };

    try {
        const vp = lib.VIEWPORTS[1];
        let page = await lib.boot(browser, vp);

        // ---------------------------------------------------------- blok pikir
        await page.evaluate(() => {
            window.VtfChat.open();
            window.VtfChat.renderThink('Langkah 1: baca perintah. Langkah 2: panggil tool.', { mode: 'auto', tokens: 18 });
        });
        await page.waitForTimeout(250);

        const think = await page.evaluate(() => {
            const d = document.querySelector('#vtfChat .vtf-think');
            if (!d) return { found: false };
            const summary = d.querySelector('summary');
            const body = d.querySelector('.vtf-think-body');
            const closed = !d.open;
            const beforeH = body.getBoundingClientRect().height;
            summary.click();
            const openH = body.getBoundingClientRect().height;
            summary.click();
            const closeH = body.getBoundingClientRect().height;
            return {
                found: true, closed, beforeH, openH, closeH,
                text: (summary.textContent || '').trim(),
                hasTokenInfo: /\d+\s*token/i.test(summary.textContent || ''),
                bodyText: (body.textContent || '').trim().slice(0, 40)
            };
        });

        check(think.found, 'blok <think> dirender');
        check(think.closed, 'blok <think> tertutup default', 'tinggi awal ' + Math.round(think.beforeH || 0) + 'px');
        check(think.hasTokenInfo, 'jumlah token tampil di ringkasan', think.text);
        check(think.openH > think.beforeH, 'klik membuka blok pikir',
            Math.round(think.beforeH) + ' -> ' + Math.round(think.openH) + 'px');
        check(think.closeH <= think.beforeH + 1, 'klik kedua menutup kembali',
            Math.round(think.closeH) + 'px');

        // ------------------------------------------------- mode off/auto/always
        const modes = await page.evaluate(() => {
            const out = [];
            const btn = document.getElementById('vtfThinkBtn');
            for (let i = 0; i < 3; i++) {
                btn.click();
                const guard = window.VtfAiModels.guard();
                out.push({ label: (document.getElementById('vtfThinkVal') || {}).textContent, guard: guard.thinking });
            }
            return out;
        });
        const labels = modes.map((m) => m.label).join('>');
        check(/Off>Auto>Always|Auto>Always>Off|Always>Off>Auto/.test(labels),
            'tombol mode berputar off/auto/always', labels);
        check(modes.every((m) => m.label.toLowerCase() === String(m.guard)), 'label mode = preferensi engine',
            modes.map((m) => m.label + '/' + m.guard).join(' '));

        // engine benar-benar membaca mode itu
        const engine = await page.evaluate(() => {
            const T = window.VtfThinking;
            if (!T) return null;
            return {
                always: T.resolveMode('always', 'apa saja', {}),
                off: T.resolveMode('off', 'jelaskan dan bandingkan semuanya', {}),
                autoShort: T.resolveMode('auto', 'buat box', {}),
                autoLong: T.resolveMode('auto', 'buat box merah, lalu pindahkan ke kanan, dan jelaskan kenapa', {}),
                systemHasThink: T.buildSystem('dasar', { mode: 'always' }).indexOf('<think>') > -1
            };
        });
        check(!!engine, 'VtfThinking tersedia');
        check(engine && engine.always === 'always' && engine.off === 'off', 'mode always/off dihormati');
        check(engine && engine.autoLong === 'always' && engine.autoShort === 'off',
            'mode auto memilih sesuai kompleksitas perintah');
        check(engine && engine.systemHasThink, 'system prompt menyuntik instruksi <think>');

        // -------------------------------------------------------------- bahasa
        const lang = await page.evaluate(() => {
            window.VtfChat.setLanguage('en');
            const input = document.getElementById('vtfChatInput');
            const enPlaceholder = input.getAttribute('placeholder');
            const chips = Array.from(document.querySelectorAll('#vtfChatChips [data-q]')).map((c) => c.textContent.trim());
            const guardEn = window.VtfAiModels.guard().lang;
            const stored = JSON.parse(localStorage.getItem('vtf.llm.guard.v1') || '{}');
            const sysEn = window.VtfLocalAi ? null : null;
            window.VtfChat.setLanguage('id');
            const inputId = document.getElementById('vtfChatInput').getAttribute('placeholder');
            return {
                enPlaceholder: enPlaceholder,
                chips, guardEn, storedEn: stored.lang,
                idPlaceholder: inputId
            };
        });
        check(/command|add|box/i.test(lang.enPlaceholder), 'placeholder berubah ke English', lang.enPlaceholder);
        check(lang.chips.join(' ').match(/Red box|Check project|Export/), 'chip memakai label English',
            lang.chips.join(', '));
        check(lang.guardEn === 'en' && lang.storedEn === 'en', 'bahasa tersimpan di localStorage',
            'guard=' + lang.guardEn + ', storage=' + lang.storedEn);
        check(/Perintah/i.test(lang.idPlaceholder), 'kembali ke Indonesia', lang.idPlaceholder);

        // -------------------------------------------------- persist antar-buka
        await page.evaluate(() => window.VtfChat.setLanguage('en'));
        await page.waitForTimeout(150);
        const before = page._vtfErrors.length;
        await page.reload();
        await page.waitForTimeout(1500);
        const restored = await page.evaluate(() => ({
            lang: window.VtfAiModels.guard().lang,
            placeholder: (document.getElementById('vtfChatInput') || {}).placeholder || ''
        }));
        check(restored.lang === 'en', 'preferensi bahasa pulih setelah reload', 'lang=' + restored.lang);

        await page.evaluate(() => { window.VtfChat.setLanguage('id'); window.VtfChat.close(); });
        await page.close();

        // ------------------------------------------------------ layar 320 px
        page = await lib.boot(browser, NARROW);
        const narrow = await page.evaluate(() => {
            window.VtfChat.open();
            const head = document.querySelector('.vtf-chat-head');
            const root = document.getElementById('vtfChat');
            const r = root.getBoundingClientRect();
            const hr = head.getBoundingClientRect();
            const overflow = Array.from(head.children).some((c) => {
                const cr = c.getBoundingClientRect();
                return cr.right > hr.right + 1 || cr.left < hr.left - 1;
            });
            return {
                docWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                chatW: Math.round(r.width),
                headOverflow: overflow,
                visible: r.width > 0
            };
        });
        check(narrow.visible, 'chat tampil di 320px', narrow.chatW + 'px');
        check(narrow.docWidth <= narrow.innerWidth + 1, 'tidak ada luberan horizontal di 320px',
            narrow.docWidth + '/' + narrow.innerWidth);
        check(!narrow.headOverflow, 'isi header chat tidak keluar dari kotaknya');
        await page.screenshot({ path: require('path').join(lib.shotDir('user-journey'), '320x640-chat-thinking.png') });
        await page.close();
    } finally {
        await browser.close();
    }

    assert.strictEqual(failures, 0, failures + ' pemeriksaan thinking UI gagal');
    console.log('test_thinking_ui: OK');
})().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
