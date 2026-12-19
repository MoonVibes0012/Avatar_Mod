/* ===== VTuber Forge — tests/test_model_optimizer_load.js =====
 * "Optimize selesai, tapi model hasilnya tidak bisa dimuat."
 *
 * Uji ini mengunci janji baru dari panel Optimizer: hasil optimasi tidak
 * diumumkan "berhasil" sebelum lolos validator GGUF native, dan berkas yang
 * tidak lolos TIDAK ditawarkan untuk dimuat.
 *
 * Karena native tidak tersedia di Chromium, jembatan `VtfLocalLlm` diganti
 * tiruan yang menjawab tiga op persis seperti kontrak nyatanya:
 *   optimize_plan   → rencana
 *   optimize_model  → menulis varian (ok / gagal)
 *   optimize_validate → hasil pemeriksaan berkas
 *
 * Ini menguji LOGIKA gerbang (yang dulu tidak ada), bukan kualitas kuantisasi
 * itu sendiri — bagian itu dikunci unit test Rust (optimizer.rs).
 */
'use strict';

const lib = require('./_ui_lib');

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_model_optimizer_load: ' + started.skip);
        return;
    }
    const browser = started.browser;
    let failures = 0;
    const check = (ok, label, detail) => {
        if (ok) console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
        else { failures++; console.log('FAIL ' + label + (detail ? ' — ' + detail : '')); }
    };

    /** Pasang jembatan tiruan; kembalikan daftar op yang dipanggil. */
    async function installFake(page, behaviour) {
        return page.evaluate((b) => {
            window.__ops = [];
            const replies = {
                optimize_plan: { ok: true, applied: false, layers_total: 24, layers_keep: 18, params_total: 1e9, params_estimate: 8e8, bytes_estimate: 5e8, blocked: [], warnings: [] },
                optimize_model: b.model,
                optimize_validate: b.validate,
                list_variants: { ok: true, items: [] }
            };
            window.VtfLocalLlm.call = function (json, id) {
                let body = {};
                try { body = JSON.parse(json); } catch (e) {}
                window.__ops.push(body.op);
                const payload = replies[body.op] || { ok: true };
                setTimeout(() => window.VtfLlmHost._resolve(id, JSON.stringify(payload)), 0);
            };
            window.__notices = [];
            if (window.VtfMotion) window.VtfMotion.toast = (m) => window.__notices.push(String(m));
            window.vtfConfirm = async () => true;
        }, behaviour);
    }

    try {
        const page = await lib.boot(browser, lib.VIEWPORTS[1]);

        // ---------------------------------------------- A) hasil TIDAK valid
        await installFake(page, {
            model: { ok: true, applied: true, path: '/data/llm/optimized/m_pruned_Q8_0.gguf', name: 'm_pruned_Q8_0.gguf', bytes: 1234567, layers_keep: 18 },
            validate: { ok: false, valid: false, summary: 'offset tensor blk.3 tidak selaras 32 B', problems: ['offset tidak selaras'] }
        });
        const bad = await page.evaluate(async () => {
            window.VtfModelOptimizer.open({ path: '/data/models/m.gguf', name: 'm.gguf', paramsB: 1.0, layers: 24, outDir: '/data/llm/optimized' });
            const r = await window.VtfModelOptimizer.run();
            return { ok: r && r.ok, ops: window.__ops.slice(), notices: window.__notices.slice() };
        });
        check(bad.ops.indexOf('optimize_model') >= 0, 'optimize_model dipanggil', bad.ops.join(','));
        check(bad.ops.indexOf('optimize_validate') >= 0,
            'hasil optimasi WAJIB divalidasi sebelum diumumkan', bad.ops.join(','));
        const badMsg = bad.notices.join(' | ');
        check(/TIDAK valid/.test(badMsg), 'pesan menyebut varian tidak valid', badMsg.slice(0, 90));

        // ---------------------------------------------- B) hasil valid
        await installFake(page, {
            model: { ok: true, applied: true, path: '/data/llm/optimized/m_pruned_Q8_0.gguf', name: 'm_pruned_Q8_0.gguf', bytes: 1234567, layers_keep: 18 },
            validate: { ok: true, valid: true, tensors: 194, layers: 18, quant: 'Q8_0', summary: '194 tensor · 18 layer · Q8_0 · 1.2 MB' }
        });
        const good = await page.evaluate(async () => {
            window.VtfModelOptimizer.open({ path: '/data/models/m.gguf', name: 'm.gguf', paramsB: 1.0, layers: 24, outDir: '/data/llm/optimized' });
            const r = await window.VtfModelOptimizer.run();
            return { ok: r && r.ok, ops: window.__ops.slice(), notices: window.__notices.slice() };
        });
        const goodMsg = good.notices.join(' | ');
        check(/lolos validasi/.test(goodMsg), 'hasil valid diumumkan dengan bukti (tensor/layer)', goodMsg.slice(0, 100));
        check(/194/.test(goodMsg), 'jumlah tensor dari validator ditampilkan');

        // ---------------------------------------------- C) kuantisasi jujur
        const quants = await page.evaluate(() => window.VtfModelOptimizer.QUANTS.map((q) => ({ id: q.id, native: q.native })));
        const nativeIds = quants.filter((q) => q.native).map((q) => q.id);
        check(nativeIds.indexOf('Q4_0') >= 0 && nativeIds.indexOf('Q8_0') >= 0 && nativeIds.indexOf('KEEP') >= 0,
            'target yang benar-benar bisa ditulis di perangkat ditandai native', nativeIds.join(','));
        ['Q4_K_M', 'Q2_K', 'IQ1_S'].forEach((id) => {
            const q = quants.find((x) => x.id === id);
            check(!!q && q.native === false, id + ' ditandai butuh desktop (tidak berpura-pura)');
        });

        // ---------------------------------------------- D) jalur desktop disebut
        const note = await page.evaluate(() => {
            const q = window.VtfModelOptimizer.QUANTS.find((x) => x.id === 'Q4_K_M');
            return q ? q.note : '';
        });
        check(/llama-quantize/.test(note), 'catatan K-quant menyebut llama-quantize', note.slice(0, 60));

        await page.close();
    } catch (e) {
        failures++;
        console.log('FAIL eksekusi: ' + (e.stack || e.message));
    } finally {
        await browser.close().catch(() => {});
    }

    console.log(failures ? '\n' + failures + ' pemeriksaan gagal' : '\nSemua pemeriksaan lulus');
    process.exit(failures ? 1 : 0);
})();
