/* ===== VTuber Forge — tests/test_no_dead_buttons.js =====
 * Tombol mati lebih buruk daripada tombol yang tidak ada: pengguna menekan,
 * tidak terjadi apa pun, lalu menyimpulkan aplikasinya rusak.
 *
 * Aturan yang diuji (DESIGN_RULES.md §7):
 *   - setiap tombol aktif di Panel Menu & Inspector harus mengubah state/DOM,
 *   - tombol yang belum berfungsi wajib disabled dan berlabel "Segera hadir".
 *
 * Efek dideteksi dari signature DOM + status + jumlah objek scene + dialog file
 * yang dibuka. Tombol yang membuka pemilih berkas dianggap berfungsi bila
 * benar-benar memicu klik pada <input type="file">.
 */
'use strict';

const assert = require('assert');
const lib = require('./_ui_lib');

const MAX_PER_PANEL = 90;

/**
 * Sidik jari DOM. Memakai hash, bukan panjang string: dua pesan status berbeda
 * ("happy" vs "angry") bisa sama panjang, dan versi pertama test ini salah
 * menganggap tombol ekspresi tidak berefek karena itu.
 */
/**
 * Pemasangan penghitung mutasi DOM. Menulis teks yang sama persis ke #status
 * tetap menghasilkan mutasi (text node diganti), sedangkan tombol tanpa
 * listener tidak menghasilkan apa pun. Inilah sinyal "handler benar-benar
 * jalan" yang tidak bisa dipalsukan oleh teks status yang berulang.
 */
async function installMutationCounter(page) {
    await page.evaluate(() => {
        if (window.__vtfMutationCount !== undefined) return;
        window.__vtfMutationCount = 0;
        const obs = new MutationObserver((list) => { window.__vtfMutationCount += list.length; });
        obs.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    });
}

async function signature(page) {
    return page.evaluate(() => {
        const html = document.body.innerHTML;
        let h = 2166136261;
        for (let i = 0; i < html.length; i++) {
            h ^= html.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        const status = (document.getElementById('status') || {}).textContent || '';
        const expr = (document.getElementById('exprStatus') || {}).textContent || '';
        const objs = (window.S && Array.isArray(window.S.objects)) ? window.S.objects.length : 0;
        const openSheets = document.querySelectorAll('.vtf-llm-sheet:not([hidden])').length;
        const filePickers = window.__vtfFilePickerCount || 0;
        return [h >>> 0, status.trim(), expr.trim(), objs, openSheets, filePickers,
            window.__vtfMutationCount || 0].join('|');
    });
}

async function collectButtons(page, panelId) {
    return page.evaluate((id) => {
        const panel = document.getElementById(id);
        if (!panel) return [];
        const out = [];
        panel.querySelectorAll('button').forEach((b, i) => {
            if (b.closest('.vtf-llm-sheet')) return;
            const r = b.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return;
            out.push({
                i,
                text: (b.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30),
                act: b.getAttribute('data-act') || b.getAttribute('data-iex-act') || '',
                disabled: !!b.disabled,
                // Tombol keadaan (mode, tema, preset aktif) memang tidak berubah
                // saat ditekan kembali; itu bukan tombol mati.
                stateOn: b.classList.contains('on') || b.classList.contains('active') ||
                    b.getAttribute('aria-pressed') === 'true',
                soon: /segera hadir/i.test(b.textContent || '')
            });
        });
        return out;
    }, panelId);
}

async function clickByIndex(page, panelId, i) {
    return page.evaluate(([id, idx]) => {
        const panel = document.getElementById(id);
        if (!panel) return false;
        const b = panel.querySelectorAll('button')[idx];
        if (!b) return false;
        if (window.HTMLInputElement) {
            // Hitung pemilih berkas yang benar-benar dipicu handler.
            if (!window.__vtfFilePatch) {
                window.__vtfFilePickerCount = 0;
                const orig = HTMLInputElement.prototype.click;
                HTMLInputElement.prototype.click = function () {
                    if (this.type === 'file') window.__vtfFilePickerCount++;
                    return orig.apply(this, arguments);
                };
                window.__vtfFilePatch = true;
            }
        }
        b.click();
        return true;
    }, [panelId, i]);
}

async function auditPanel(page, panelId, label) {
    const buttons = await collectButtons(page, panelId);
    const dead = [];
    const soon = [];
    let checked = 0;

    for (const b of buttons.slice(0, MAX_PER_PANEL)) {
        if (b.stateOn) { continue; }
        if (b.disabled) {
            if (b.soon) soon.push(b.text);
            else if (b.text) dead.push(b.text + ' (disabled tanpa label "Segera hadir")');
            continue;
        }
        const before = await signature(page);
        await clickByIndex(page, panelId, b.i);
        await page.waitForTimeout(220);
        const after = await signature(page);
        checked++;

        // Tutup overlay yang mungkin terbuka (sheet AI / dialog) supaya
        // tombol berikutnya tetap bisa diklik, tapi catat efeknya lebih dulu.
        const opened = await page.evaluate(() => {
            let closed = false;
            const sheet = document.querySelector('.vtf-llm-sheet:not([hidden])');
            if (sheet) {
                const x = sheet.querySelector('.vtf-llm-x, [data-act="close"]');
                if (x) { x.click(); closed = true; }
                else { sheet.hidden = true; closed = true; }
            }
            return closed;
        });
        if (opened) await page.waitForTimeout(150);

        if (before === after) dead.push(b.text || b.act || '(tanpa label)');
    }

    if (dead.length) {
        console.log('FAIL ' + label + ': ' + dead.length + ' tombol tanpa efek');
        dead.forEach((d) => console.log('       - ' + d));
    } else {
        console.log('OK   ' + label + ': ' + checked + ' tombol aktif bereaksi, ' +
            soon.length + ' tombol "Segera hadir"');
    }
    return dead.length;
}

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_no_dead_buttons: ' + started.skip);
        return;
    }
    const browser = started.browser;
    let failures = 0;

    try {
        const vp = lib.VIEWPORTS[0];
        const page = await lib.boot(browser, vp);
        await installMutationCounter(page);

        // Panel Menu
        await lib.setPanel(page, 'left', true);
        failures += await auditPanel(page, 'left', 'Panel Menu (' + vp.name + ')');

        // Panel Inspector — perlu objek terpilih supaya section-nya hidup.
        await lib.setPanel(page, 'left', false);
        await page.evaluate(() => {
            if (window.VtfMenu && window.VtfMenu.assetInsert) window.VtfMenu.assetInsert('cube');
        });
        await page.waitForTimeout(300);
        await lib.setPanel(page, 'right', true);
        failures += await auditPanel(page, 'right', 'Panel Inspector (' + vp.name + ')');

        await page.close();
    } finally {
        await browser.close();
    }

    assert.strictEqual(failures, 0, failures + ' tombol mati ditemukan');
    console.log('test_no_dead_buttons: OK');
})().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
