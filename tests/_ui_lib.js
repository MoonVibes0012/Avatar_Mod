/* ===== VTuber Forge — tests/_ui_lib.js =====
 * Perkakas bersama untuk uji Playwright (bukan berkas uji; awalan "_" membuat
 * run_all.js melewatinya).
 *
 * Isinya: booting app.html dengan jembatan native palsu, pengukuran bounding
 * box/overlap, dan penelusuran panel seperti yang dilakukan pengguna.
 */
'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
/* VTF_ASSETS memaksa uji memakai aset hasil ekstraksi APK rilis
 * (tools/release_asset_check.js). Ini gerbang anti-regresi BH-67: build dev
 * lulus bukan bukti, yang diuji harus aset yang benar-benar dikirim. */
const ASSET_DIR = process.env.VTF_ASSETS
    ? path.resolve(ROOT, process.env.VTF_ASSETS)
    : path.join(ROOT, 'app/src/main/assets');
const APP = 'file://' + path.join(ASSET_DIR, 'app.html');

const VIEWPORTS = [
    { name: '360x640', width: 360, height: 640 },
    { name: '412x915', width: 412, height: 915 },
    { name: '480x854', width: 480, height: 854 }
];

/* Jembatan native: di WebView Android objek ini disuntik Kotlin. Di Chromium
 * harus dipalsukan supaya boot tidak melempar TypeError. Nilai yang dikirim
 * balik adalah JSON string, sama seperti kontrak nyatanya. */
const BRIDGES = `
    (function () {
        var models = JSON.stringify({ ok: true, models: [], libs: [] });
        window.VtfLocalLlm = {
            /* Kontrak nyata: call(json, id) lalu host memanggil
               window.VtfLlmHost._resolve(id, jsonString). Versi lama memanggil
               'cb(...)' sehingga janji request() tidak pernah selesai dan
               "Kumpulkan trace" menggantung. */
            call: function (json, id) {
                setTimeout(function () {
                    var host = window.VtfLlmHost;
                    if (host && typeof host._resolve === 'function') {
                        var op = {};
                        try { op = JSON.parse(json); } catch (e) {}
                        var payload = { ok: true, text: '', tokens: 0, ms: 1, backend: 'test' };
                        if (op && op.op === 'info') payload = { ok: true, backend: { backend: 'test' }, session: { loaded: false } };
                        try { host._resolve(id, JSON.stringify(payload)); } catch (e) {}
                    }
                }, 0);
            },
            listModels: function () { return models; },
            pickModel: function () { return JSON.stringify({ ok: true }); },
            deleteModel: function () { return JSON.stringify({ ok: true }); },
            deviceInfo: function () {
                return JSON.stringify({
                    ok: true, native: false, abi: 'x86_64', abis: 'x86_64',
                    libs: [], sdk: 0, pageSizeKb: 4, version: '-', loadError: 'browser preview'
                });
            },
            optimizedDir: function () { return JSON.stringify({ ok: true, dir: '/tmp' }); }
        };
        window.VtfVmcBridge = { send: function () { return ''; }, status: function () { return '{}'; } };
        window.AndroidBridge = { toast: function () {}, version: function () { return 'browser'; } };
        window.WebViewBridge = {
            saveFile: function () { return ''; },
            openFile: function () { return ''; },
            readText: function () { return ''; }
        };
        window.VtfNativeBridge = {
            version: function () { return 'browser'; },
            ping: function () { return 'pong'; }
        };
        // Dialog & unduhan tidak boleh menghentikan uji.
        window.confirm = function () { return true; };
        window.alert = function () {};
        window.prompt = function (_m, d) { return d || 'test'; };
    })();
`;

/* Loki Chromium milik distribusi (BH-76): paket `playwright` hanya menyertakan
 * meta-paket, binernya diunduh terpisah. Di mesin tanpa unduhan itu semua uji
 * UI berubah jadi SKIP yang tidak terlihat, sehingga laporan "Playwright
 * hijau" tidak membuktikan apa pun. VTF_CHROMIUM memaksa biner tertentu, dan
 * kandidat di bawah dicoba berurutan sebelum menyerah. */
const CHROMIUM_CANDIDATES = [
    process.env.VTF_CHROMIUM,
    '/usr/local/bin/chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
].filter(Boolean);

async function launch() {
    let chromium;
    try {
        chromium = require('playwright').chromium;
    } catch (err) {
        return noBrowser('modul playwright tidak terpasang');
    }
    const args = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'];
    let lastErr = null;
    for (const exe of CHROMIUM_CANDIDATES) {
        if (!fs.existsSync(exe)) continue;
        try {
            return { browser: await chromium.launch({ executablePath: exe, args }) };
        } catch (err) {
            lastErr = err;
        }
    }
    try {
        return { browser: await chromium.launch({ args }) };
    } catch (err) {
        lastErr = lastErr || err;
    }
    return noBrowser('chromium tidak tersedia: ' +
        String((lastErr && lastErr.message) || lastErr || 'tidak ditemukan').split('\n')[0] +
        ' (set VTF_CHROMIUM=/path/ke/chromium)');
}

/**
 * BH-76 kambuh: dulu "browser tidak ada" menjadi SKIP yang dibaca run_all
 * sebagai LULUS. Sekarang default-nya GAGAL — gerbang UI tanpa piksel yang
 * diperiksa adalah laporan palsu. VTF_ALLOW_NO_BROWSER=1 hanya untuk mesin
 * yang mustahil memasang Chromium, dan itu harus disebut di laporan.
 */
function noBrowser(reason) {
    if (process.env.VTF_ALLOW_NO_BROWSER === '1') {
        console.log('  ! SKIP-DIIZINKAN (' + reason + ') — hasil UI TIDAK terbukti');
        return { skip: reason };
    }
    throw new Error('Uji UI tidak bisa dijalankan: ' + reason +
        '\n  Pasang: npm i -D playwright && npx playwright install chromium' +
        '\n  Atau set VTF_CHROMIUM=/path/ke/chromium (dan VTF_ALLOW_NO_BROWSER=1 bila memang mustahil).');
}

async function boot(browser, vp) {
    const page = await browser.newPage({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 2
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String((e && e.message) || e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.addInitScript(BRIDGES);
    await page.goto(APP);
    await page.waitForFunction(() => window.VtfEngine && window.VtfEngine.ready !== false, null, { timeout: 20000 })
        .catch(() => {});
    await page.waitForTimeout(900);
    page._vtfErrors = errors;
    return page;
}

/** Buka/tutup panel seperti menekan dock: lewat API yang dipakai dock. */
async function setPanel(page, side, open) {
    await page.evaluate(([s, o]) => {
        if (window.__vtfSetPanel) window.__vtfSetPanel(s, o);
    }, [side, open]);
    await page.waitForTimeout(280);
}

/** Ukur semua kotak penting + deteksi tumpang tindih & luberan. */
async function measure(page) {
    return page.evaluate(() => {
        const rectOf = (el) => {
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
        };
        const visible = (el) => {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        };
        const panels = Array.from(document.querySelectorAll('.panel'))
            .filter((p) => p.classList.contains('mobile-open') && visible(p))
            .map((p) => Object.assign({ id: p.id }, rectOf(p)));
        const dockEl = document.querySelector('.dock');
        const dock = dockEl && visible(dockEl) ? Object.assign({ id: 'dock' }, rectOf(dockEl)) : null;
        const statusEl = document.getElementById('status');
        const status = statusEl && visible(statusEl) ? Object.assign({ id: 'status' }, rectOf(statusEl)) : null;
        const chatEl = document.getElementById('vtfChat');
        const chat = chatEl && !chatEl.classList.contains('vtf-hidden') && visible(chatEl)
            ? Object.assign({ id: 'chat' }, rectOf(chatEl)) : null;

        const overlap = [];
        const boxes = panels.concat([dock, status, chat].filter(Boolean));
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const a = boxes[i], b = boxes[j];
                const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
                const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
                if (ox > 4 && oy > 4) overlap.push({ a: a.id, b: b.id, ox, oy });
            }
        }

        // Tombol/label yang terpotong: teks lebih lebar dari kotaknya.
        const clipped = [];
        document.querySelectorAll('.panel.mobile-open button, .dock-item, .tb').forEach((el) => {
            const r = el.getBoundingClientRect();
            if (r.width === 0) return;
            if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
                clipped.push({ text: (el.textContent || '').trim().slice(0, 24), over: el.scrollWidth - el.clientWidth });
            }
        });

        return {
            scrollWidth: document.documentElement.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            innerWidth: window.innerWidth,
            panels, dock, status, chat, overlap, clipped
        };
    });
}

/** Gulir panel sampai bawah lalu pastikan isi terakhir terlihat. */
async function scrollPanelToEnd(page, side) {
    return page.evaluate((s) => {
        const body = document.querySelector('#' + s + ' .panel-body');
        if (!body) return { ok: false, reason: 'panel-body tidak ada' };
        body.scrollTop = body.scrollHeight;
        const last = body.lastElementChild;
        if (!last) return { ok: true, atEnd: true };
        const br = body.getBoundingClientRect();
        const lr = last.getBoundingClientRect();
        return {
            ok: true,
            atEnd: lr.bottom <= br.bottom + 2,
            gap: Math.round(lr.bottom - br.bottom),
            scrollTop: body.scrollTop,
            scrollHeight: body.scrollHeight
        };
    }, side);
}

function shotDir(sub) {
    const dir = path.join(ROOT, 'docs/screenshots', sub);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

module.exports = { ROOT, APP, ASSET_DIR, VIEWPORTS, launch, boot, setPanel, measure, scrollPanelToEnd, shotDir };
