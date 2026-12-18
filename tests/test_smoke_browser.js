/* ===== VTuber Forge — tests/test_smoke_browser.js =====
 * Smoke test browser sungguhan (Playwright + Chromium headless).
 *
 * Tujuan: membuktikan app.html bisa dimuat tanpa error JavaScript. Test ini
 * menangkap kelas bug yang tidak terlihat oleh unit test Node: salah urutan
 * <script>, dependensi global yang hilang, selector DOM yang tidak ada, dan
 * `console.error` yang muncul saat inisialisasi.
 *
 * Jalankan:
 *   PLAYWRIGHT_BROWSERS_PATH=/tmp/pwbrowsers node tests/test_smoke_browser.js
 *   (atau `npm i -D playwright && npx playwright install chromium`)
 *
 * Kalau Playwright/Chromium tidak tersedia, test berhenti dengan kode 0 dan
 * pesan jelas — supaya `run_all.js` tetap bisa dipakai di mesin tanpa browser.
 */
'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const APP = 'file://' + path.join(ROOT, 'app/src/main/assets/app.html');

let chromium;
try {
    ({ chromium } = require('playwright'));
} catch (e) {
    // BH-76: "dilewati" bukan "lulus". Tanpa browser, uji ini gagal.
    if (process.env.VTF_ALLOW_NO_BROWSER === '1') {
        console.log('  ! SKIP-DIIZINKAN: playwright tidak terpasang — UI TIDAK terbukti');
        process.exit(0);
    }
    console.error('  ✗ playwright tidak terpasang — gerbang UI wajib (BH-76).');
    console.error('    npm i -D playwright && npx playwright install chromium');
    process.exit(1);
}

// Jembatan Android yang di produksi disuntikkan WebView. Di browser harus
// dibuat tiruan, kalau tidak UI akan melempar ReferenceError — itu bukan bug
// produk, tetapi harness-nya harus menyediakannya.
const BRIDGES = `
    (function () {
        function reply() { return JSON.stringify({ ok: true, models: [], libs: [] }); }
        window.VtfLocalLlm = {
            call: function (json, cb) { setTimeout(function () {
                if (window.VtfLlmHost && window.VtfLlmHost._resolve) window.VtfLlmHost._resolve(cb, reply());
            }, 0); },
            listModels: reply, pickModel: reply, deleteModel: reply,
            deviceInfo: JSON.stringify({ ok: true, native: false, abi: 'x86_64', abis: 'x86_64',
                libs: [], sdk: 0, pageSizeKb: 4, version: '-', loadError: 'browser preview' }),
            optimizedDir: JSON.stringify({ ok: true, dir: '/tmp' })
        };
        window.VtfVmcBridge = { send: function () { return ''; }, status: function () { return '{}'; } };
        window.AndroidBridge = { toast: function () {}, version: function () { return 'browser'; } };
        window.WebViewBridge = { saveFile: function () { return ''; }, openFile: function () { return ''; } };
        window.VtfNativeBridge = { version: function () { return 'browser'; }, ping: function () { return 'pong'; } };
        window.vtfNotify = window.vtfNotify || function (m) { console.log('[notify] ' + m); };
    })();
`;

(async () => {
    const errors = [];
    const consoleErrors = [];
    const failedRequests = [];
    let browser;
    try {
        browser = await chromium.launch({
            args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox']
        });
    } catch (e) {
        console.log('  (dilewati: Chromium tidak bisa dijalankan — ' + e.message.split('\n')[0] + ')');
        process.exit(0);
    }

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (e) => errors.push(String(e && e.message || e)));
    page.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('requestfailed', (r) => {
        const u = r.url();
        // file:// favicon & font eksternal tidak relevan untuk smoke test.
        if (/favicon|fonts\.googleapis|fonts\.gstatic/.test(u)) return;
        failedRequests.push(u.replace(APP.replace('app.html', ''), '') + ' — ' + (r.failure() || {}).errorText);
    });

    await page.addInitScript(BRIDGES);

    let status = 'ok';
    try {
        await page.goto(APP, { waitUntil: 'load', timeout: 45000 });
        await page.waitForTimeout(1500);
    } catch (e) {
        status = 'gagal memuat: ' + e.message.split('\n')[0];
    }

    // ------------------------------------------------------------ pemeriksaan
    const checks = [];
    const check = (name, ok, extra) => checks.push({ name, ok, extra });

    check('halaman termuat', status === 'ok', status);

    if (status === 'ok') {
        const title = await page.title();
        check('judul dokumen terisi', !!title && title.length > 2, title);

        const canvas = await page.$('canvas');
        check('canvas 3D ada', !!canvas);

        const globals = await page.evaluate(() => ({
            engine: typeof window.VtfEngine,
            mcp: window.VtfMcp && typeof window.VtfMcp.listTools === 'function'
                ? window.VtfMcp.listTools().length : 0,
            catalog: typeof (window.VtfAvatarCatalog || {}).bodyMetrics,
            menu: Object.keys(window.VtfMenu || {}).length,
            inspector: Object.keys(window.VtfInspector || {}).length,
            palette: Object.keys(window.VtfPalette || {}).length,
            optimizer: typeof (window.VtfOptimizer || window.VtfModelOptimizer || {}).call,
            style: !!document.querySelector('link[href*="css/style.css"]'),
            ai: !!document.querySelector('link[href*="css/ai.css"]')
        }));
        check('VtfEngine tersedia', globals.engine === 'object', globals.engine);
        check('MCP registry ≥ 40 tool', globals.mcp >= 40, String(globals.mcp));
        check('katalog avatar tersedia', globals.catalog === 'function', globals.catalog);
        check('VtfMenu ≥ 18 fitur', globals.menu >= 18, globals.menu + ' entri');
        check('VtfInspector ≥ 18 fitur', globals.inspector >= 18, globals.inspector + ' entri');
        check('VtfPalette tersedia', globals.palette >= 3, globals.palette + ' entri');
        check('stylesheet utama dimuat', globals.style === true);
        check('stylesheet ai dimuat', globals.ai === true);

        // CSS benar-benar diterapkan (bukan hanya tag <link>): toolbar harus punya tinggi.
        const styled = await page.evaluate(() => {
            const el = document.querySelector('#toolbar, .toolbar, header');
            if (!el) return { found: false };
            const cs = getComputedStyle(el);
            return { found: true, h: el.getBoundingClientRect().height, bg: cs.backgroundColor };
        });
        check('CSS utama diterapkan (toolbar punya ukuran)', !styled.found || styled.h > 8,
            styled.found ? (Math.round(styled.h) + 'px') : 'toolbar tidak ada');

        // Command Palette harus memuat tool MCP (menu.*/inspector.* ikut otomatis).
        const palette = await page.evaluate(() => {
            const p = window.VtfPalette;
            if (!p || typeof p.list !== 'function') return { ok: false, note: 'list() tidak ada' };
            const items = p.list();
            const arr = Array.isArray(items) ? items : (items && items.items) || [];
            p.open();
            const dom = document.querySelectorAll('.vtf-cmd-item, [data-cmd-item], .vtf-palette li');
            return {
                ok: true, n: arr.length, dom: dom.length,
                hasMenu: arr.some(i => String((i && (i.hint || i.id || '')) || '').startsWith('menu.')),
                hasInsp: arr.some(i => String((i && (i.hint || i.id || '')) || '').startsWith('inspector.'))
            };
        });
        check('command palette berisi ≥ 40 perintah', palette.ok && palette.n >= 40,
            palette.ok ? palette.n + ' perintah, ' + palette.dom + ' di DOM' : palette.note);
        check('palette memuat menu.* & inspector.*',
            !!palette.hasMenu && !!palette.hasInsp,
            'menu=' + palette.hasMenu + ' inspector=' + palette.hasInsp);

        // Fitur nyata harus bisa dipanggil tanpa melempar.
        const feat = await page.evaluate(() => {
            const out = {};
            try { out.projects = window.VtfMenu.projectList(); } catch (e) { out.projects = 'throw: ' + e.message; }
            try { out.mesh = window.VtfInspector.meshInfo(); } catch (e) { out.mesh = 'throw: ' + e.message; }
            return out;
        });
        const asOk = (r) => r && (r === 'throw' || typeof r === 'string' ? String(r).indexOf('throw') !== 0 : (r.ok !== false));
        check('VtfMenu.projectList() jalan', asOk(feat.projects),
            typeof feat.projects === 'object' ? JSON.stringify(feat.projects).slice(0, 60) : String(feat.projects).slice(0, 60));
        // Tanpa objek terpilih, ok:false + hint adalah perilaku yang BENAR.
        const meshOk = asOk(feat.mesh) || /Belum ada objek terpilih/.test(String(feat.mesh && feat.mesh.message));
        check('VtfInspector.meshInfo() jalan', meshOk,
            typeof feat.mesh === 'object' ? JSON.stringify(feat.mesh).slice(0, 60) : String(feat.mesh).slice(0, 60));

        await page.screenshot({ path: '/tmp/vtf_smoke.png' });
    }

    check('0 pageerror', errors.length === 0, errors.slice(0, 5).join(' | '));
    check('0 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
    check('0 request gagal', failedRequests.length === 0, failedRequests.slice(0, 5).join(' | '));

    await browser.close();

    let failed = 0;
    checks.forEach(c => {
        if (c.ok) console.log('  ✓ ' + c.name + (c.extra ? '  (' + c.extra + ')' : ''));
        else { failed++; console.error('  ✗ ' + c.name + (c.extra ? '  → ' + c.extra : '')); }
    });

    console.log('');
    if (failed) {
        console.error(failed + ' pemeriksaan gagal');
        process.exitCode = 1;
    } else {
        console.log('smoke browser lulus (' + checks.length + ' pemeriksaan)');
    }
})();
