/* ===== VTuber Forge — tests/test_thinking_visible_release.js =====
 * Keluhan nyata pengguna: "panel Proses berpikir tidak pernah terlihat di APK
 * rilis", padahal Playwright hijau. Ternyata uji lama hanya memanggil
 * `VtfChat.renderThink()` langsung — jalur pengguna (ketik → kirim → jawaban
 * model) tidak pernah disentuh, jadi dua bug besar tidak terdeteksi:
 *
 *   BH-77  provider LLM dibekukan saat skrip dimuat (VtfLlm belum ada) →
 *          model .gguf tidak pernah dipanggil dari chat.
 *   BH-78  mode Think "Always" tidak memaksa jalur LLM untuk kalimat pendek.
 *
 * Uji ini menempuh jalur pengguna yang sebenarnya: model palsu yang
 * mengeluarkan blok <think>, lalu tombol kirim di DOM ditekan. Yang diperiksa
 * hanya hal yang bisa dilihat pengguna — bounding box, isi, dan buka/tutup —
 * pada tiga viewport. Screenshot disimpan ke docs/screenshots/user-journey/.
 *
 *   node tests/test_thinking_visible_release.js
 *   VTF_ASSETS=/tmp/apk_assets/assets node tests/test_thinking_visible_release.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = require('./_ui_lib');

const OUT_DIR = path.join(__dirname, '..', 'docs', 'screenshots', 'user-journey');

const THINK_TEXT = [
    '<think>Pengguna minta avatar dasar: satu badan, rambut pendek, baju biru.',
    'Urutan yang benar: scene.create lalu avatar.create, baru material.set.</think>',
    '{"reply":"Avatar dasar sudah dibuat.","calls":[{"name":"avatar.create","args":{}}]}'
].join('\n');

async function runViewport(browser, vp) {
    const page = await lib.boot(browser, vp);
    const out = { vp: vp.name, ok: true, notes: [] };

    // Model palsu dipasang setelah boot: persis kondisi perangkat setelah
    // model .gguf dimuat di panel AI Lokal.
    await page.evaluate((thinkText) => {
        window.__genCalls = 0;
        window.VtfLlm.generate = async function (prompt) {
            window.__genCalls++;
            window.__lastPrompt = prompt;
            return { ok: true, text: thinkText, tokens: 64, backend: 'test' };
        };
        window.VtfLlm.available = function () { return true; };
        if (window.VtfAiModels && window.VtfAiModels.setGuard) {
            window.VtfAiModels.setGuard('thinking', 'always');
        }
    }, THINK_TEXT);

    // Jalur pengguna: buka chat, ketik, tekan kirim.
    await page.evaluate(() => window.VtfChat.open ? window.VtfChat.open() : null);
    await page.waitForSelector('#vtfChatInput', { state: 'visible', timeout: 8000 });
    await page.fill('#vtfChatInput', 'buat avatar dasar');
    await page.click('#vtfChatSend');

    await page.waitForFunction(() => !!document.querySelector('#vtfChatLog .vtf-think'), null, { timeout: 15000 })
        .catch(() => {});

    const measured = await page.evaluate(() => {
        const root = document.getElementById('vtfChat');
        const log = document.getElementById('vtfChatLog');
        const panel = log && log.querySelector('.vtf-think');
        const res = {
            provider: window.VtfLocalAi ? window.VtfLocalAi.provider() : 'n/a',
            genCalls: window.__genCalls || 0,
            found: !!panel,
            thinkMode: (window.VtfAiModels && window.VtfAiModels.guard) ? window.VtfAiModels.guard().thinking : 'n/a',
            rootVisible: !!root && !root.classList.contains('vtf-hidden'),
            logScrollW: log ? log.scrollWidth : 0,
            logClientW: log ? log.clientWidth : 0
        };
        if (!panel) return res;
        const r = panel.getBoundingClientRect();
        const summary = panel.querySelector('summary');
        const body = panel.querySelector('.vtf-think-body');
        const headR = document.querySelector('.vtf-chat-head').getBoundingClientRect();
        res.box = { x: r.x, y: r.y, w: r.width, h: r.height };
        res.visible = r.width > 0 && r.height > 0;
        res.openByDefault = panel.open;
        res.summaryLabel = summary ? summary.textContent.trim() : '';
        res.thinkLen = body ? body.textContent.length : 0;
        res.bodyHClosed = body ? body.getBoundingClientRect().height : -1;
        res.overlapsHeader = r.top < headR.bottom - 1;
        res.clippedRight = r.right > window.innerWidth + 1;
        res.bottomInView = r.bottom <= window.innerHeight + 1;
        if (summary) summary.click();
        res.bodyHOpen = body ? body.getBoundingClientRect().height : -1;
        res.openAfterClick = panel.open;
        if (body) {
            const br = body.getBoundingClientRect();
            res.bodyScrollOk = body.scrollHeight <= body.clientHeight + 2;
            res.bodyBox = { w: br.width, h: br.height };
        }
        return res;
    });

    assert.strictEqual(measured.provider, 'native-llm', vp.name + ': provider harus native-llm saat model tersedia (BH-77)');
    assert.ok(measured.genCalls >= 1, vp.name + ': model harus benar-benar dipanggil (genCalls=' + measured.genCalls + ')');
    assert.strictEqual(measured.thinkMode, 'always', vp.name + ': preferensi Think harus always');
    assert.ok(measured.rootVisible, vp.name + ': jendela chat harus terbuka');
    assert.ok(measured.found, vp.name + ': panel .vtf-think harus ada di DOM setelah kirim (BH-77/BH-78)');
    assert.ok(measured.visible, vp.name + ': panel harus punya luas > 0 (bounding box ' + JSON.stringify(measured.box) + ')');
    assert.ok(measured.thinkLen > 20, vp.name + ': isi pikir harus terbawa ke DOM, dapat ' + measured.thinkLen + ' karakter');
    assert.strictEqual(measured.openByDefault, false, vp.name + ': panel harus tertutup secara default');
    assert.ok(measured.bodyHClosed <= 1, vp.name + ': isi tersembunyi saat tertutup, dapat ' + measured.bodyHClosed);
    assert.ok(measured.bodyHOpen > 10, vp.name + ': isi harus terlihat setelah dibuka, dapat ' + measured.bodyHOpen);
    assert.ok(!measured.overlapsHeader, vp.name + ': panel tidak boleh menimpa header chat');
    assert.ok(!measured.clippedRight, vp.name + ': panel tidak boleh terpotong di kanan');
    assert.ok(measured.bottomInView, vp.name + ': panel harus berada di dalam viewport');
    assert.ok(measured.logScrollW <= measured.logClientW + 1,
        vp.name + ': log tidak boleh melebar horizontal (' + measured.logScrollW + ' > ' + measured.logClientW + ')');

    // Screenshot bukti untuk laporan.
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const file = path.join(OUT_DIR, 'thinking-' + vp.name + '.png');
    await page.screenshot({ path: file });
    out.shot = path.relative(path.join(__dirname, '..'), file);
    out.measured = measured;

    const errs = page._vtfErrors || [];
    assert.deepStrictEqual(errs, [], vp.name + ': tidak boleh ada pageerror/console.error: ' + errs.join(' | '));

    await page.close();
    return out;
}

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_thinking_visible_release: ' + started.skip);
        return;
    }
    const browser = started.browser;
    let failed = 0;
    try {
        for (const vp of lib.VIEWPORTS) {
            try {
                const r = await runViewport(browser, vp);
                console.log('OK   ' + vp.name + ' — panel ' + r.measured.box.w.toFixed(0) + '×' +
                    r.measured.box.h.toFixed(0) + ' px, pikir ' + r.measured.thinkLen + ' char → ' + r.shot);
            } catch (err) {
                failed++;
                console.log('FAIL ' + vp.name + ' — ' + (err && err.message ? err.message : err));
            }
        }
    } finally {
        await browser.close();
    }
    if (failed) {
        console.log('\n' + failed + ' viewport gagal: Thinking UI tidak terlihat oleh pengguna');
        process.exit(1);
    }
    console.log('\nThinking UI terlihat pada ' + lib.VIEWPORTS.length + ' viewport (aset: ' +
        (process.env.VTF_ASSETS || 'app/src/main/assets') + ')');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
