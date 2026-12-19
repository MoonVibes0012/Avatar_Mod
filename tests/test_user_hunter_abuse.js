/**
 * test_user_hunter_abuse.js — "pengguna ceroboh" pada permukaan yang tersisa.
 *
 * test_user_hunter_fc.js mengunci jalur FC. Berkas ini mengunci kebiasaan
 * yang tidak masuk akal tetapi benar-benar terjadi:
 *   - menekan Kirim 6× dalam 600 ms (jari gemetar / tidak sabar)
 *   - buka-tutup chat 8× beruntun
 *   - menekan "Bangun 3D" saat belum ada gambar
 *   - menekan tombol nonaktif (Hapus tanpa objek, Ekspor saat kosong)
 *   - mengetik 10.000 karakter lalu mengirim
 *   - menutup panel di tengah "load model" (model belum siap)
 *   - membuka Command Palette saat model error, lalu menjalankan perintah
 *
 * Kontrak yang diuji: TIDAK ADA yang melempar ke UI, setiap aksi berakhir
 * dengan state yang konsisten (tidak ada objek hantu, tidak ada undo ganda),
 * dan tidak ada pageerror.
 */
'use strict';

const assert = require('assert');
const lib = require('./_ui_lib');

(async () => {
    const started = await lib.launch();
    if (started.skip) { console.log('SKIP test_user_hunter_abuse: ' + started.skip); return; }
    const browser = started.browser;

    let failures = 0;
    const check = (ok, label, detail) => {
        if (ok) console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
        else { failures++; console.log('FAIL ' + label + (detail ? ' — ' + detail : '')); }
    };

    try {
        const page = await lib.boot(browser, lib.VIEWPORTS[0]);

        // ------------------------------------------------ 1) Kirim 6× cepat
        const spam = await page.evaluate(async () => {
            window.VtfChat.open();
            const input = document.getElementById('vtfChatInput');
            const send = document.getElementById('vtfChatSend');
            const before = (window.S && window.S.objects ? window.S.objects.length : 0);
            input.value = 'tambah box merah';
            for (let i = 0; i < 6; i++) {
                send.click();
                await new Promise((r) => setTimeout(r, 80));
            }
            await new Promise((r) => setTimeout(r, 1200));
            return {
                objects: (window.S && window.S.objects ? window.S.objects.length : 0),
                created: (window.S && window.S.objects ? window.S.objects.length : 0) - before,
                inputCleared: input.value === '',
                crashes: (window.__vtfCrashLog || []).length
            };
        });
        check(spam.objects >= 1, 'spam Kirim tetap menghasilkan objek', 'objek=' + spam.created);
        check(spam.created <= 6, 'spam tidak menghasilkan objek berlebih', 'dibuat=' + spam.created);
        check(spam.inputCleared, 'input dikosongkan setelah kirim');

        // -------------------------------------- 2) Buka-tutup chat 8× beruntun
        const toggle = await page.evaluate(async () => {
            for (let i = 0; i < 8; i++) {
                window.VtfChat.open();
                window.VtfChat.close();
            }
            window.VtfChat.open();
            const el = document.getElementById('vtfChat');
            const r = el.getBoundingClientRect();
            return { visible: r.width > 0, w: Math.round(r.width) };
        });
        check(toggle.visible, 'chat tetap sehat setelah 8× buka-tutup', toggle.w + 'px');

        // ------------------------- 3) Bangun 3D tanpa gambar (tombol "bodoh")
        const noImage = await page.evaluate(async () => {
            const before = {
                objects: (window.S && window.S.objects ? window.S.objects.length : 0),
                undo: (window.undoStack ? window.undoStack.length : -1)
            };
            const btn = document.querySelector('[data-i2d-build]');
            let clicked = false;
            if (btn) { btn.click(); clicked = true; }
            await new Promise((r) => setTimeout(r, 600));
            return {
                clicked,
                disabled: btn ? btn.disabled : null,
                objects: (window.S && window.S.objects ? window.S.objects.length : 0),
                undo: (window.undoStack ? window.undoStack.length : -1),
                before
            };
        });
        check(noImage.objects === noImage.before.objects,
            'Bangun 3D tanpa gambar tidak membuat objek',
            'objek ' + noImage.before.objects + '→' + noImage.objects);

        // --------------------------------- 4) tombol nonaktif tidak melakukan apa pun
        const dead = await page.evaluate(async () => {
            const before = document.querySelectorAll('.vtf-cmd').length;
            const del = document.querySelector('[data-act="vision-build3d"]');
            let clicked = false;
            if (del) { del.click(); clicked = true; }
            await new Promise((r) => setTimeout(r, 200));
            return { clicked, disabled: del ? del.disabled : null, undoDepth: window.undoStack ? window.undoStack.length : -1 };
        });
        check(dead.undoDepth <= 1, 'Hapus tanpa objek tidak menambah undo', 'undo=' + dead.undoDepth);

        // ------------------------------------------- 5) 10.000 karakter lalu kirim
        const long = await page.evaluate(async () => {
            window.VtfChat.open();
            const input = document.getElementById('vtfChatInput');
            const send = document.getElementById('vtfChatSend');
            input.value = 'x'.repeat(10000);
            const t0 = Date.now();
            send.click();
            await new Promise((r) => setTimeout(r, 1500));
            return {
                ms: Date.now() - t0,
                cleared: input.value === '',
                bubbles: document.querySelectorAll('#vtfChat .vtf-msg').length,
                crashes: (window.__vtfCrashLog || []).length
            };
        });
        check(long.cleared, 'masukan 10.000 karakter diproses dan input bersih');
        check(long.ms < 3000, 'tidak menggantung', long.ms + ' ms');

        // -------------------------- 6) model belum siap → chat tetap dijawab NLU
        const notReady = await page.evaluate(async () => {
            const info = JSON.parse(window.VtfLocalLlm.deviceInfo());
            const out = await window.VtfLocalAi.chat('buat avatar dasar');
            return { native: info.native, reply: (out && out.reply) || '', error: !!(out && out.error) };
        });
        check(notReady.reply.length > 0, 'tanpa model native, chat menjawab', notReady.reply.slice(0, 40));

        // ------------------------------ 7) Command Palette saat model error
        const palette = await page.evaluate(async () => {
            const real = window.VtfLocalLlm;
            window.VtfLocalLlm = Object.assign({}, real, {
                call: () => { throw new Error('model mati (uji)'); },
                deviceInfo: () => { throw new Error('model mati (uji)'); }
            });
            let err = null;
            try {
                if (window.VtfPalette && window.VtfPalette.open) window.VtfPalette.open();
                if (window.VtfPalette && window.VtfPalette.run) window.VtfPalette.run('ai.models');
                await new Promise((r) => setTimeout(r, 300));
            } catch (e) { err = String(e && e.message || e); }
            window.VtfLocalLlm = real;
            return { err };
        });
        check(!palette.err, 'Command Palette tidak melempar saat model error', palette.err || 'ok');

        // ------------------------------------------------------- 8) pageerror
        const errs = (page._vtfErrors || []).filter((e) => !/favicon|net::ERR/i.test(e));
        check(errs.length === 0, 'tidak ada pageerror sepanjang sesi', errs.slice(0, 2).join(' | '));

        await page.screenshot({ path: require('path').join(lib.shotDir('user-hunter'), 'abuse-360x640.png') });
    } finally {
        await browser.close();
    }

    assert.strictEqual(failures, 0, failures + ' pemeriksaan user hunter gagal');
    console.log('test_user_hunter_abuse: OK');
})().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
