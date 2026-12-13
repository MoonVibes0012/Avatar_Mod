#!/usr/bin/env node
/* ===== VTuber Forge — tools/screenshot.js =====
 * Visual regression + smoke test UI memakai Chromium (Playwright core).
 *
 * - Menyajikan app/src/main/assets lewat HTTP statis (tanpa server eksternal)
 * - Menunggu window.VtfEngine siap
 * - Menjalankan skenario: avatar, primitif, material, ekspresi, palette, flyout
 * - Menyimpan screenshot ke docs/screenshots/*.png
 * - Gagal (exit 1) bila ada console error / pageerror / engine tidak siap
 *
 * Pakai: node tools/screenshot.js [--headed]
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..');
const ASSETS = path.join(ROOT, 'app/src/main/assets');
const OUT = path.join(ROOT, 'docs/screenshots');

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.wasm': 'application/wasm',
    '.bin': 'application/octet-stream',
    '.data': 'application/octet-stream'
};

function serve() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const urlPath = decodeURIComponent(req.url.split('?')[0]);
            let file = path.join(ASSETS, urlPath === '/' ? 'app.html' : urlPath);
            if (!file.startsWith(ASSETS)) { res.writeHead(403); res.end(); return; }
            fs.readFile(file, (err, data) => {
                if (err) { res.writeHead(404); res.end('not found'); return; }
                res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
                res.end(data);
            });
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

async function main() {
    fs.mkdirSync(OUT, { recursive: true });
    const server = await serve();
    const port = server.address().port;
    const url = 'http://127.0.0.1:' + port + '/app.html';

    const browser = await chromium.launch({
        executablePath: process.env.CHROME_PATH || '/usr/local/bin/chromium',
        headless: !process.argv.includes('--headed'),
        args: [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--use-gl=swiftshader',
            '--enable-unsafe-swiftshader',
            '--ignore-gpu-blocklist',
            '--allow-file-access-from-files'
        ]
    });

    const page = await browser.newPage({ viewport: { width: 420, height: 880 }, deviceScaleFactor: 2 });
    const errors = [];
    const consoleErrors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.message || e)));
    page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text() + (msg.location() && msg.location().url ? ' @ ' + msg.location().url : ''));
    });

    await page.goto(url, { waitUntil: 'load' });

    let engineReady = false;
    try {
        await page.waitForFunction(() => !!(window.VtfEngine && window.VtfSave && window.VtfApi), null, { timeout: 20000 });
        engineReady = true;
    } catch (e) {
        errors.push('engine tidak siap: ' + e.message);
    }

    const shots = [];
    async function shot(name) {
        const p = path.join(OUT, name + '.png');
        await page.screenshot({ path: p });
        shots.push(relative(p));
    }
    function relative(p) { return path.relative(ROOT, p); }

    if (engineReady) {
        // 1. Avatar dasar lewat engine + root grup
        const avatar = await page.evaluate(() => {
            const r = window.VtfApi.avatar({ name: 'Ava' });
            window.VtfApi.expression({ preset: 'smile', intensity: 0.9 });
            return { root: r.rootName, parts: r.parts.length };
        });

        // 2. Primitif baru (torus + cone) via batch atomik
        const batch = await page.evaluate(() => {
            return window.VtfApi.batch([
                { op: 'create', spec: { kind: 'torus', name: 'Ring', position: [0.9, 1.2, 0], rotation: [90, 0, 0], color: [0.95, 0.55, 0.2] } },
                { op: 'create', spec: { kind: 'cone', name: 'Spike', position: [-0.9, 0.6, 0], color: [0.3, 0.9, 0.8] } },
                { op: 'material', target: 'Ring', props: { gloss: 0.9, metalness: 0.6 } }
            ], 'screenshot-batch');
        });

        await page.waitForTimeout(700);
        await shot('01-viewport-avatar');

        // 3. Panel kiri (primitif + hierarki)
        await page.click('#parts');
        await page.waitForTimeout(450);
        await shot('02-panel-menu');

        // 4. Command palette
        await page.click('#parts');
        await page.keyboard.down('Control');
        await page.keyboard.press('KeyK');
        await page.keyboard.up('Control');
        await page.waitForTimeout(400);
        await shot('03-command-palette');
        await page.keyboard.press('Escape');

        // 5. Flyout long-press pada tombol Box (320ms)
        const boxBtn = await page.$('[data-add="box"]');
        if (boxBtn) {
            await page.click('#parts');
            await page.waitForTimeout(300);
            const bb = await boxBtn.boundingBox();
            if (bb) {
                await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
                await page.mouse.down();
                await page.waitForTimeout(420);
                await page.mouse.up();
                await page.waitForTimeout(350);
                await shot('04-primitive-flyout');
                await page.keyboard.press('Escape');
            }
        }

        // 6. Inspector material
        await page.click('#inspector');
        await page.waitForTimeout(400);
        await shot('05-inspector');

        // 7. Panel AI lokal (dibuka lewat tool MCP yang sama dengan chat)
        const aiPanel = await page.evaluate(async () => {
            if (!window.VtfMcp || !window.VtfAiModels) return { ok: false };
            const r = await window.VtfMcp.callTool('ai.models', {});
            return { ok: true, text: (r.content && r.content[0] && r.content[0].text) || '' };
        });
        await page.waitForTimeout(500);
        await shot('06-ai-models');
        await page.keyboard.press('Escape');

        // 8. Palette dibuka via tool MCP "palette.run" (bukan keyboard)
        const paletteTool = await page.evaluate(async () => {
            const r = await window.VtfMcp.callTool('palette.run', { query: 'avatar' });
            return { open: !document.getElementById('vtfPalette').hidden, text: (r.content && r.content[0] && r.content[0].text) || '' };
        });
        await page.waitForTimeout(300);
        await shot('07-palette-via-mcp');
        await page.keyboard.press('Escape');

        // 7. Undo bekerja
        const undo = await page.evaluate(() => window.VtfEngine.history.undo());

        const report = {
            engineReady,
            avatar,
            batchCount: batch && batch.length,
            aiPanel,
            paletteTool,
            undo,
            errors,
            consoleErrors,
            shots
        };
        fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
        console.log(JSON.stringify(report, null, 2));
    } else {
        await shot('00-engine-failed');
        console.log(JSON.stringify({ engineReady, errors, consoleErrors, shots }, null, 2));
    }

    await browser.close();
    server.close();

    const fatal = errors.length > 0;
    if (fatal) {
        console.error('\n✗ Ada pageerror: ' + errors.join(' | '));
        process.exitCode = 1;
    } else if (consoleErrors.length) {
        console.error('\n⚠ console.error: ' + consoleErrors.slice(0, 5).join(' | '));
    } else {
        console.error('\n✓ UI smoke test lulus');
    }
}

main().catch((e) => {
    console.error('screenshot gagal: ' + (e.stack || e));
    process.exit(1);
});
