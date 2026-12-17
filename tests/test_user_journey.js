/* ===== VTuber Forge — tests/test_user_journey.js =====
 * Audit "seperti pengguna HP", bukan menjalankan fungsi satu per satu.
 *
 * Untuk setiap viewport HP (360x640, 412x915, 480x854):
 *   1. buka setiap permukaan UI: Menu, Inspector, AI Lokal, Chat, Palette,
 *      Skill Manager;
 *   2. pastikan permukaan itu benar-benar terlihat (bukan elemen 0x0);
 *   3. gulir sampai bawah dan pastikan tidak ada isi terpotong;
 *   4. pastikan tidak ada dua kotak yang beririsan (kecuali overlay modal);
 *   5. pastikan scrollWidth dokumen tidak melewati lebar viewport;
 *   6. simpan tangkapan layar ke docs/screenshots/user-journey/.
 *
 * Test ini juga menuntut section wajib ada: 17 section inspector, 5 blok fitur
 * menu tambahan, pengaturan bahasa di panel AI, dan blok <think> yang bisa
 * dibuka-tutup di chat.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const lib = require('./_ui_lib');

const INSPECTOR_SECTIONS = [
    'Transform', 'Material', 'Mesh Info', 'Modifier', 'Bone', 'Morph', 'Animation',
    'Physics', 'Tag', 'Metadata', 'Batch', 'Measure', 'LOD', 'Collision', 'Light',
    'Camera', 'Validator'
];

const MENU_FEATURES = ['Alat & Proyek', 'Riwayat & Autosave', 'Ekspor, Impor, Cadangan', 'Diagnostik', 'Tampilan'];

const AI_SECTIONS = ['Model', 'Performa LLM', 'Force Distill DeepSeek', 'Paksa Tool Call', 'Vision (Foto)', 'Guardrails'];


/** BMP 24-bit kecil: cukup untuk menguji jalur decode → canvas → analyze. */
function bmpSolid(w, h, r, g, b) {
    const rowSize = Math.ceil((w * 3) / 4) * 4;
    const dataSize = rowSize * h;
    const buf = Buffer.alloc(54 + dataSize);
    buf.write('BM', 0, 'ascii');
    buf.writeUInt32LE(54 + dataSize, 2);
    buf.writeUInt32LE(54, 10);
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(w, 18);
    buf.writeInt32LE(h, 22);
    buf.writeUInt16LE(1, 26);
    buf.writeUInt16LE(24, 28);
    buf.writeUInt32LE(dataSize, 34);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const o = 54 + y * rowSize + x * 3;
            buf[o] = b; buf[o + 1] = g; buf[o + 2] = r;
        }
    }
    return buf;
}

function report(pass, vp, surface, msg) {
    console.log((pass ? 'OK   ' : 'FAIL ') + vp + ' / ' + surface.padEnd(14) + ' ' + msg);
}

async function checkViewport(browser, vp, outDir) {
    const page = await lib.boot(browser, vp);
    let failures = 0;
    const shot = async (name) => {
        await page.screenshot({ path: path.join(outDir, vp.name + '-' + name + '.png'), fullPage: false });
    };

    const assertClean = async (surface, opts) => {
        const m = await lib.measure(page);
        const problems = [];
        if (m.scrollWidth > m.innerWidth + 1) {
            problems.push('scrollWidth ' + m.scrollWidth + ' > ' + m.innerWidth);
        }
        const allow = (opts && opts.allowOverlap) || [];
        m.overlap.forEach((o) => {
            const key = [o.a, o.b].sort().join('+');
            if (allow.indexOf(key) === -1) problems.push('overlap ' + o.a + ' x ' + o.b + ' (' + o.ox + 'x' + o.oy + ')');
        });
        if (m.clipped.length) {
            problems.push('teks terpotong: ' + m.clipped.map((c) => c.text + '(+' + c.over + ')').join(', '));
        }
        if (problems.length) {
            failures++;
            report(false, vp.name, surface, problems.join('; '));
        } else {
            const ids = m.panels.map((p) => p.id).concat([m.chat ? 'chat' : null]).filter(Boolean).join(',');
            report(true, vp.name, surface, 'terlihat=' + (ids || '-') + ', tanpa overlap, tanpa luberan');
        }
        return m;
    };

    // ---------------------------------------------------------------- dasar
    await assertClean('dasar');
    await shot('01-dasar');

    // ----------------------------------------------------------------- menu
    await lib.setPanel(page, 'left', true);
    const menuInfo = await page.evaluate((labels) => {
        const text = document.getElementById('left').textContent || '';
        const present = labels.filter((l) => text.indexOf(l) > -1);
        const secs = Array.from(document.querySelectorAll('#left .sec-title')).map((s) => s.textContent.trim());
        const body = document.querySelector('#left .panel-body');
        return {
            present,
            sections: secs,
            scrollable: body ? body.scrollHeight > body.clientHeight : false
        };
    }, MENU_FEATURES);

    if (menuInfo.present.length !== MENU_FEATURES.length) {
        failures++;
        report(false, vp.name, 'menu-fitur', 'blok hilang: ' +
            MENU_FEATURES.filter((l) => menuInfo.present.indexOf(l) === -1).join(', '));
    } else {
        report(true, vp.name, 'menu-fitur', MENU_FEATURES.length + ' blok fitur ter-mount (' +
            menuInfo.sections.length + ' section)');
    }

    await assertClean('menu');
    const endMenu = await lib.scrollPanelToEnd(page, 'left');
    if (!endMenu.ok || !endMenu.atEnd) {
        failures++;
        report(false, vp.name, 'menu-scroll', 'isi terakhir tidak tercapai: ' + JSON.stringify(endMenu));
    } else {
        report(true, vp.name, 'menu-scroll', 'gulir ke bawah mencapai elemen terakhir');
    }
    await shot('02-menu');
    await lib.setPanel(page, 'left', false);

    // ------------------------------------------------------------ inspector
    await page.evaluate(() => {
        if (window.VtfMenu && window.VtfMenu.assetInsert) window.VtfMenu.assetInsert('cube');
        if (window.VtfMenu && window.VtfMenu.assetInsert) window.VtfMenu.assetInsert('bone');
    });
    await page.waitForTimeout(300);
    await lib.setPanel(page, 'right', true);

    const insp = await page.evaluate((wanted) => {
        const titles = Array.from(document.querySelectorAll('#right .sec-title'))
            .map((s) => s.textContent.trim().toLowerCase());
        const found = wanted.filter((w) => titles.some((t) => t.indexOf(w.toLowerCase()) > -1));
        return { titles: titles.length, found, missing: wanted.filter((w) => found.indexOf(w) === -1) };
    }, INSPECTOR_SECTIONS);

    if (insp.missing.length) {
        failures++;
        report(false, vp.name, 'inspector', 'section hilang: ' + insp.missing.join(', '));
    } else {
        report(true, vp.name, 'inspector', INSPECTOR_SECTIONS.length + ' section lengkap (' + insp.titles + ' judul)');
    }

    await assertClean('inspector');
    const endInsp = await lib.scrollPanelToEnd(page, 'right');
    if (!endInsp.ok || !endInsp.atEnd) {
        failures++;
        report(false, vp.name, 'inspector-scroll', JSON.stringify(endInsp));
    } else {
        report(true, vp.name, 'inspector-scroll', 'isi terakhir terlihat');
    }
    await shot('03-inspector');
    await lib.setPanel(page, 'right', false);

    // ------------------------------------------------------------- AI lokal
    await page.evaluate(() => {
        const b = document.getElementById('openAiModels');
        if (b) b.click();
        else if (window.VtfAiModels && window.VtfAiModels.open) window.VtfAiModels.open();
    });
    await page.waitForTimeout(700);

    const ai = await page.evaluate((wanted) => {
        const sheet = document.querySelector('.vtf-llm-sheet:not([hidden])');
        if (!sheet) return { open: false };
        const card = sheet.querySelector('.vtf-llm-card');
        const body = sheet.querySelector('.vtf-llm-body');
        const cr = card.getBoundingClientRect();
        const text = sheet.textContent || '';
        return {
            open: true,
            card: { w: Math.round(cr.width), h: Math.round(cr.height), x: Math.round(cr.x) },
            vw: window.innerWidth,
            bodyScrollable: body ? body.scrollHeight > body.clientHeight : false,
            bodyOverflowX: body ? body.scrollWidth - body.clientWidth : 0,
            missing: wanted.filter((w) => text.indexOf(w) === -1),
            hasLang: text.indexOf('Bahasa berpikir') > -1,
            hasIndo: text.indexOf('Indonesia') > -1,
            hasEng: text.indexOf('English') > -1
        };
    }, AI_SECTIONS);

    if (!ai.open) {
        failures++;
        report(false, vp.name, 'ai-lokal', 'panel tidak terbuka');
    } else {
        const bad = [];
        if (ai.card.w > ai.vw + 1) bad.push('kartu ' + ai.card.w + 'px > viewport ' + ai.vw);
        if (ai.bodyOverflowX > 2) bad.push('isi meluber horizontal ' + ai.bodyOverflowX + 'px');
        if (ai.missing.length) bad.push('section hilang: ' + ai.missing.join(', '));
        if (!ai.hasLang || !ai.hasIndo || !ai.hasEng) bad.push('pemilih bahasa tidak lengkap');
        if (bad.length) {
            failures++;
            report(false, vp.name, 'ai-lokal', bad.join('; '));
        } else {
            report(true, vp.name, 'ai-lokal', 'kartu ' + ai.card.w + 'x' + ai.card.h +
                ', isi bisa digulir, 6 section + pemilih bahasa');
        }
    }
    await assertClean('ai-lokal');
    await shot('04-ai-lokal');

    // gulir panel AI sampai bawah
    const aiEnd = await page.evaluate(() => {
        const body = document.querySelector('.vtf-llm-body');
        if (!body) return { ok: false };
        body.scrollTop = body.scrollHeight;
        const r = body.getBoundingClientRect();
        const last = body.lastElementChild.getBoundingClientRect();
        return { ok: true, atEnd: last.bottom <= r.bottom + 2, gap: Math.round(last.bottom - r.bottom) };
    });
    if (!aiEnd.ok || !aiEnd.atEnd) {
        failures++;
        report(false, vp.name, 'ai-scroll', JSON.stringify(aiEnd));
    } else {
        report(true, vp.name, 'ai-scroll', 'blok terakhir (Guardrails) terlihat');
    }

    // ------------------------------ Force Distill di panel AI (FASE 6C)
    const distill = await page.evaluate(async () => {
        const D = window.VtfDistill;
        if (!D) return { ok: false, reason: 'VtfDistill tidak ada' };
        const sec = document.querySelector('[data-role="distill-sec"]');
        if (!sec) return { ok: false, reason: 'section distill tidak dirender' };
        const lightBtn = sec.querySelector('[data-distill-seg="light"]');
        const fullBtn = sec.querySelector('[data-distill-seg="full"]');
        const slider = sec.querySelector('input[data-distill="min"]');
        if (!lightBtn || !fullBtn || !slider) return { ok: false, reason: 'kontrol tidak lengkap' };

        lightBtn.click();
        await new Promise((r) => setTimeout(r, 60));
        const lightReadout = sec.querySelector('[data-role="distill-readout"]').textContent;
        const sliderDisabledLight = slider.disabled;

        fullBtn.click();
        await new Promise((r) => setTimeout(r, 60));
        const fullReadout = sec.querySelector('[data-role="distill-readout"]').textContent;
        const sliderEnabledFull = !slider.disabled;

        const patternsBtn = sec.querySelector('[data-act="distill-patterns"]');
        if (patternsBtn) patternsBtn.click();
        await new Promise((r) => setTimeout(r, 120));
        const modal = document.getElementById('vtfDistillModal');
        const modalOk = !!modal && (modal.textContent || '').indexOf('Contoh trace') > -1;
        if (modal) modal.querySelector('[data-close]').click();
        const modalClosed = !document.getElementById('vtfDistillModal');

        const collectBtn = sec.querySelector('[data-act="distill-collect"]');
        const hasCollect = !!collectBtn;

        // kembalikan ke Off agar viewport berikutnya netral
        sec.querySelector('[data-distill-seg="off"]').click();
        await new Promise((r) => setTimeout(r, 40));
        const stored = JSON.parse(localStorage.getItem('vtf.distill.v1') || 'null');
        return {
            ok: true, lightReadout, fullReadout, sliderDisabledLight, sliderEnabledFull,
            storedMode: stored && stored.mode, modalOk, modalClosed, hasCollect,
            sliders: !!sec.querySelector('input[data-distill="min"]'),
            langText: (sec.querySelector('[data-role="distill-lang"]') || {}).textContent || ''
        };
    });
    const distillBad = [];
    if (!distill.ok) distillBad.push(distill.reason || 'gagal');
    else {
        if (!/Light/.test(distill.lightReadout)) distillBad.push('readout Light salah: ' + distill.lightReadout);
        if (!/Full/.test(distill.fullReadout)) distillBad.push('readout Full salah: ' + distill.fullReadout);
        if (!distill.sliderDisabledLight) distillBad.push('slider min thinking aktif di mode Light');
        if (!distill.sliderEnabledFull) distillBad.push('slider min thinking mati di mode Full');
        if (distill.storedMode !== 'off') distillBad.push('mode tidak tersimpan (stored=' + distill.storedMode + ')');
        if (!distill.modalOk) distillBad.push('modal "Lihat pola" tidak berisi contoh trace');
        if (!distill.modalClosed) distillBad.push('modal tidak bisa ditutup');
        if (!distill.hasCollect) distillBad.push('tombol "Kumpulkan trace" tidak ada');
        if (!/Bahasa thinking/.test(distill.langText)) distillBad.push('indikator bahasa thinking tidak ada');
    }
    if (distillBad.length) {
        failures++;
        report(false, vp.name, 'distill-ui', distillBad.join('; '));
    } else {
        report(true, vp.name, 'distill-ui', 'Off/Light/Full + slider + modal pola + tombol trace, bahasa tersinkron');
    }

    await page.evaluate(() => {
        const x = document.querySelector('.vtf-llm-x');
        if (x) x.click();
    });
    await page.waitForTimeout(300);

    // ----------------------------------------------------------------- chat
    await page.evaluate(() => { if (window.VtfChat) window.VtfChat.open(); });
    await page.waitForTimeout(500);

    const chat = await page.evaluate(() => {
        const root = document.getElementById('vtfChat');
        if (!root) return { open: false };
        // Simulasikan jawaban model yang membawa blok pikir.
        if (window.VtfChat && window.VtfChat.renderThink) {
            window.VtfChat.renderThink('Pengguna ingin tiga kotak biru: panggil create.object 3x dengan warna #3b82f6.',
                { mode: 'auto', tokens: 24 });
        }
        const think = root.querySelector('.vtf-think');
        const before = think ? think.open : null;
        if (think) think.querySelector('summary').click();
        const after = think ? think.open : null;
        const btn = document.getElementById('vtfThinkBtn');
        const modeBefore = btn ? btn.textContent.trim() : '';
        if (btn) btn.click();
        const modeAfter = btn ? btn.textContent.trim() : '';
        return {
            open: !root.classList.contains('vtf-hidden'),
            hasThink: !!think,
            closedByDefault: before === false,
            expands: after === true,
            modeBefore, modeAfter,
            modeChanged: modeBefore !== modeAfter
        };
    });

    const chatBad = [];
    if (!chat.open) chatBad.push('chat tidak terbuka');
    if (!chat.hasThink) chatBad.push('blok <think> tidak dirender');
    if (chat.hasThink && !chat.closedByDefault) chatBad.push('<think> tidak tertutup secara default');
    if (chat.hasThink && !chat.expands) chatBad.push('<think> tidak bisa dibuka');
    if (!chat.modeChanged) chatBad.push('tombol mode berpikir tidak berubah (' + chat.modeBefore + ')');
    if (chatBad.length) {
        failures++;
        report(false, vp.name, 'chat', chatBad.join('; '));
    } else {
        report(true, vp.name, 'chat', '<think> tertutup lalu terbuka, mode ' +
            chat.modeBefore.replace(/\s+/g, ' ') + ' -> ' + chat.modeAfter.replace(/\s+/g, ' '));
    }

    // bahasa: ganti ke English, pastikan placeholder & preferensi tersimpan
    const lang = await page.evaluate(() => {
        if (window.VtfChat && window.VtfChat.setLanguage) window.VtfChat.setLanguage('en');
        const input = document.getElementById('vtfChatInput');
        let stored = null;
        try {
            stored = JSON.parse(localStorage.getItem('vtf.llm.guard.v1') || 'null');
        } catch (e) { stored = null; }
        const guard = window.VtfAiModels && window.VtfAiModels.guard ? window.VtfAiModels.guard() : null;
        return {
            placeholder: input ? input.getAttribute('placeholder') : '',
            guardLang: guard ? guard.lang : null,
            storedLang: stored ? stored.lang : null
        };
    });
    const langOk = /command|add|box/i.test(lang.placeholder) && lang.guardLang === 'en' && lang.storedLang === 'en';
    if (!langOk) {
        failures++;
        report(false, vp.name, 'chat-bahasa', JSON.stringify(lang));
    } else {
        report(true, vp.name, 'chat-bahasa', 'English aktif, tersimpan di localStorage (lang=' + lang.storedLang + ')');
    }

    // ------------------------------------------- vision upload (FASE 3)
    // Tiga titik masuk harus ada, dan alur pilih → pratinjau → kirim →
    // panel analisis harus berjalan tanpa error.
    const visionLoc = await page.evaluate(() => {
        const q = (sel) => document.querySelectorAll(sel).length;
        return {
            input: q('[data-vision-pick="input"]'),
            header: q('[data-vision-pick="header"]'),
            badge: q('[data-vision-badge]'),
            badgeText: (document.querySelector('[data-vision-badge]') || {}).textContent || '',
            uploadSize: (() => {
                const b = document.querySelector('[data-vision-pick="input"]');
                if (!b) return { w: 0, h: 0 };
                const r = b.getBoundingClientRect();
                return { w: Math.round(r.width), h: Math.round(r.height) };
            })()
        };
    });
    const visBad = [];
    if (!visionLoc.input) visBad.push('tombol upload di input tidak ada');
    if (!visionLoc.header) visBad.push('tombol upload di header tidak ada');
    if (!visionLoc.badge) visBad.push('badge vision tidak ada');
    if (visionLoc.uploadSize.h < 36) visBad.push('target sentuh upload hanya ' + visionLoc.uploadSize.h + 'px');
    if (!/Vision:/.test(visionLoc.badgeText)) visBad.push('teks badge aneh: ' + visionLoc.badgeText);

    // pilih gambar solid merah lewat input file (jalur yang sama dengan SAF)
    let uploadResult = { ok: false };
    try {
        await page.setInputFiles('#vtfVisionInput', {
            name: 'uji-merah.bmp', mimeType: 'image/bmp', buffer: bmpSolid(32, 32, 220, 30, 30)
        });
        await page.waitForFunction(() => {
            const st = window.VtfVisionUpload && window.VtfVisionUpload.state();
            return st && (st.hasImage || st.error);
        }, null, { timeout: 8000 });
        uploadResult = await page.evaluate(() => {
            const st = window.VtfVisionUpload.state();
            const prev = document.getElementById('vtfVisionPreview');
            return {
                ok: !!st.hasImage,
                error: st.error,
                dominant: st.features ? (st.features.dominant || []).map((c) => c.name) : [],
                previewVisible: !!(prev && !prev.hidden && prev.querySelector('img')),
                hasClear: !!(prev && prev.querySelector('[data-vision-clear]')),
                sizeText: prev ? prev.textContent.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
            };
        });
    } catch (e) {
        visBad.push('upload gagal: ' + (e.message || e));
    }
    if (uploadResult.error) visBad.push('error upload: ' + uploadResult.error);
    if (!uploadResult.ok) visBad.push('state tidak berisi gambar');
    if (uploadResult.ok && uploadResult.dominant.indexOf('merah') === -1) {
        visBad.push('warna dominan bukan merah: ' + uploadResult.dominant.join(','));
    }
    if (!uploadResult.previewVisible) visBad.push('thumbnail pratinjau tidak muncul');
    if (!uploadResult.hasClear) visBad.push('tombol batal gambar tidak ada');

    if (visBad.length) {
        failures++;
        report(false, vp.name, 'vision-upload', visBad.join('; '));
    } else {
        report(true, vp.name, 'vision-upload', '3 titik masuk, pratinjau 64px + batal, dominan merah');
    }

    // mode forced → badge berubah, lalu kirim → panel analisis muncul
    const visionSend = await page.evaluate(async () => {
        if (window.VtfVisionUpload) window.VtfVisionUpload.setMode('forced');
        const badge = document.querySelector('[data-vision-badge]');
        const badgeText = badge ? badge.textContent : '';
        const badgeMode = badge ? badge.getAttribute('data-mode') : '';
        await window.VtfChat.send('apa warna dominan gambar ini?');
        const panel = document.querySelector('[data-vision-panel]');
        const img = document.querySelector('.vtf-msg-img');
        return {
            badgeText, badgeMode,
            panel: !!panel,
            panelText: panel ? panel.textContent.replace(/\s+/g, ' ').slice(0, 120) : '',
            bubbleImg: !!img,
            cleared: !window.VtfVisionUpload.state().hasImage
        };
    });
    const vsBad = [];
    if (!/Forced/.test(visionSend.badgeText)) vsBad.push('badge tidak berubah ke Forced: ' + visionSend.badgeText);
    if (!visionSend.panel) vsBad.push('panel "Analisis gambar" tidak muncul di mode Forced');
    if (!visionSend.bubbleImg) vsBad.push('thumbnail tidak menempel di bubble pengguna');
    if (!visionSend.cleared) vsBad.push('state gambar tidak dibersihkan setelah kirim');
    if (vsBad.length) {
        failures++;
        report(false, vp.name, 'vision-kirim', vsBad.join('; '));
    } else {
        report(true, vp.name, 'vision-kirim', 'badge Forced, panel analisis + thumbnail di bubble');
    }
    await shot('05b-vision');
    await page.evaluate(() => { if (window.VtfVisionUpload) window.VtfVisionUpload.setMode('auto'); });

    await assertClean('chat');
    await shot('05-chat');

    // balikkan ke Indonesia supaya tangkapan layar berikutnya konsisten
    await page.evaluate(() => { if (window.VtfChat) window.VtfChat.setLanguage('id'); });
    await page.evaluate(() => { if (window.VtfChat) window.VtfChat.close(); });
    await page.waitForTimeout(300);

    // -------------------------------------------------------------- palette
    await page.evaluate(() => { if (window.VtfPalette) window.VtfPalette.open(); });
    await page.waitForTimeout(400);
    const pal = await page.evaluate(() => {
        const el = document.getElementById('vtfPalette');
        if (!el) return { open: false };
        const r = el.getBoundingClientRect();
        const input = el.querySelector('input');
        return { open: r.width > 0 && r.height > 0, w: Math.round(r.width), hasInput: !!input };
    });
    if (!pal.open || !pal.hasInput) {
        failures++;
        report(false, vp.name, 'palette', JSON.stringify(pal));
    } else {
        report(true, vp.name, 'palette', 'terbuka ' + pal.w + 'px dengan input perintah');
    }
    await assertClean('palette');
    await shot('06-palette');
    await page.evaluate(() => { if (window.VtfPalette) window.VtfPalette.close(); });
    await page.waitForTimeout(250);

    // --------------------------------------------------------- skill manager
    await page.evaluate(() => { if (window.VtfSkillManager) window.VtfSkillManager.open(); });
    await page.waitForTimeout(500);
    const sm = await page.evaluate(() => {
        const roots = Array.from(document.querySelectorAll('.vtf-sm, .vtf-skill-manager, [class*="skill"]'))
            .filter((e) => e.getBoundingClientRect().height > 0);
        const any = roots[0];
        if (!any) return { open: false };
        const r = any.getBoundingClientRect();
        return { open: r.width > 0, w: Math.round(r.width), h: Math.round(r.height), text: (any.textContent || '').slice(0, 40) };
    });
    if (!sm.open) {
        failures++;
        report(false, vp.name, 'skill-manager', 'panel tidak tampil');
    } else {
        report(true, vp.name, 'skill-manager', 'terbuka ' + sm.w + 'x' + sm.h);
    }
    await shot('07-skill-manager');
    await page.evaluate(() => { if (window.VtfSkillManager) window.VtfSkillManager.close(); });

    // ------------------------------------------------------- geometri varian
    const geo = await page.evaluate(() => {
        const G = window.VtfGeometry || (window.VtfEngineCore && window.VtfEngineCore.geometry);
        if (!G) return null;
        const a = G.build('cone', {});
        const b = G.build('cone', { topRadius: 0.3 });
        const sig = (g) => {
            const p = g.positions;
            let m = 0;
            for (let i = 0; i < p.length; i++) m = Math.max(m, Math.abs(p[i]));
            return (p.length / 3) + ':' + g.indices.length + ':' + m.toFixed(3);
        };
        return { a: sig(a), b: sig(b) };
    });
    if (!geo || geo.a === geo.b) {
        failures++;
        report(false, vp.name, 'geometri', 'Cone dan Frustum identik: ' + JSON.stringify(geo));
    } else {
        report(true, vp.name, 'geometri', 'Cone ' + geo.a + ' != Frustum ' + geo.b);
    }

    const errors = page._vtfErrors || [];
    if (errors.length) {
        failures++;
        report(false, vp.name, 'konsol', errors.slice(0, 3).join(' | '));
    } else {
        report(true, vp.name, 'konsol', '0 pageerror, 0 console.error');
    }

    await page.close();
    return failures;
}

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_user_journey: ' + started.skip);
        return;
    }
    const browser = started.browser;
    const outDir = lib.shotDir('user-journey');
    let failures = 0;

    try {
        for (const vp of lib.VIEWPORTS) {
            console.log('\n--- viewport ' + vp.name + ' ---');
            failures += await checkViewport(browser, vp, outDir);
        }
    } finally {
        await browser.close();
    }

    const shots = fs.readdirSync(outDir).filter((f) => f.endsWith('.png'));
    console.log('\n' + shots.length + ' tangkapan layar di docs/screenshots/user-journey/');
    assert.strictEqual(failures, 0, failures + ' pemeriksaan gagal');
    console.log('test_user_journey: OK');
})().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
