/* ===== VTuber Forge — tests/test_user_hunter_fc.js =====
 * "User Hunter — jalur FC": satu berkas uji untuk keluhan yang paling mahal,
 * yaitu aplikasi mati/berhenti setelah model dimuat.
 *
 * Kita tidak bisa menebak satu baris penyebab FC di perangkat tanpa logcat.
 * Yang bisa dikunci adalah kontraknya: SEPAKET kegagalan yang dulu menghasilkan
 * FC (atau chat yang tidak pernah menjawab) sekarang harus berakhir sebagai
 * pesan terstruktur, tanpa exception yang lolos ke UI.
 *
 * Kasus yang diuji, semuanya disengaja "ceroboh":
 *   1. jembatan native MELEMPAR saat generate (JNI error, WebView mati)
 *   2. native MENJAWAB gagal (OOM setelah model dimuat) → NLU harus tetap kerja
 *   3. model dilepas di tengah chat
 *   4. gambar rusak / fitur kosong pada pipeline gambar→3D
 *   5. menekan "Bangun 3D" sepuluh kali berturut-turut
 *   6. batch scene yang gagal di tengah jalan harus atomik (tidak ada sisa)
 *   7. sepuluh perintah dikirim beruntun tanpa menunggu
 */
'use strict';

const assert = require('assert');
const lib = require('./_ui_lib');

(async () => {
    const started = await lib.launch();
    if (started.skip) {
        console.log('SKIP test_user_hunter_fc: ' + started.skip);
        return;
    }
    const browser = started.browser;
    let failures = 0;
    const check = (ok, label, detail) => {
        if (ok) console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
        else { failures++; console.log('FAIL ' + label + (detail ? ' — ' + detail : '')); }
    };

    try {
        const page = await lib.boot(browser, lib.VIEWPORTS[1]);

        // ---------------------------------------------------- 1) jembatan melempar
        const threw = await page.evaluate(async () => {
            const before = (window.__vtfCrashLog || []).length;
            const orig = window.VtfLocalLlm.call;
            // "forced" memaksa jalur LLM walau NLU mengenali kalimatnya.
            window.VtfAiModels.setGuard('toolMode', 'forced');
            window.VtfLocalLlm.call = () => { throw new Error('JNI: nativeRequest gagal'); };
            const out = await window.VtfLocalAi.chat('buat box merah');
            window.VtfLocalLlm.call = orig;
            window.VtfAiModels.setGuard('toolMode', 'auto');
            return {
                reply: out && out.reply,
                steps: (out && out.steps || []).length,
                crash: (window.__vtfCrashLog || []).length - before
            };
        });
        check(!!threw.reply && threw.reply.length > 3, 'bridge melempar → chat tetap menjawab', (threw.reply || '').slice(0, 60));
        check(threw.crash >= 1, 'kegagalan jembatan tercatat di diagnostik', 'entri baru=' + threw.crash);

        // ------------------------------------------- 2) native jawab ok:false (OOM)
        const oom = await page.evaluate(async () => {
            const orig = window.VtfLlm.generate;
            window.VtfAiModels.setGuard('toolMode', 'forced');
            window.VtfLlm.generate = async () => ({ ok: false, error: 'gagal alokasi KV cache (OOM)' });
            const before = (window.__vtfCrashLog || []).length;
            // Kalimat panjang memaksa jalur LLM (NLU hanya yakin pada kalimat
            // pendek). Tanpa ini, NLU menjawab lebih dulu dan kegagalan native
            // tidak pernah terjadi — bukan bug, tetapi bukan yang mau diuji.
            const out = await window.VtfLocalAi.chat(
                'tolong buatkan saya sebuah box berwarna biru di sebelah kanan panggung utama');
            const after = (window.__vtfCrashLog || []).slice(before);
            window.VtfLlm.generate = orig;
            window.VtfAiModels.setGuard('toolMode', 'auto');
            const scene = window.VtfEngine.scene.doc.nodes.length;
            return { reply: out && out.reply, steps: (out.steps || []).length, scene, notes: after.map((e) => e.kind + ':' + e.msg.slice(0, 40)) };
        });
        check(oom.steps > 0, 'native OOM → perintah tetap dieksekusi (fallback NLU)', 'langkah=' + oom.steps);
        check(oom.scene > 0, 'scene tetap hidup setelah kegagalan native', 'node=' + oom.scene);
        check(oom.notes.some((n) => n.indexOf('native') === 0),
            'kegagalan native tercatat di diagnostik', JSON.stringify(oom.notes.slice(0, 2)));

        // --------------------------------------- 3) lepas model di tengah chat
        const midUnload = await page.evaluate(async () => {
            const orig = window.VtfLlm.generate;
            window.VtfLlm.generate = () => new Promise((r) => setTimeout(() => r({ ok: false, error: 'model dilepas' }), 60));
            const p = window.VtfLocalAi.chat('tambah box hijau');
            const u = window.VtfLocalAi.provider();
            const out = await p;
            window.VtfLlm.generate = orig;
            return { ok: !!out, steps: (out.steps || []).length, provider: u };
        });
        check(midUnload.ok, 'chat selesai walau model dilepas di tengah jalan');

        // -------------------------------------------- 4) gambar → 3D dengan sampah
        const i3d = await page.evaluate(() => {
            const I = window.VtfImageTo3d;
            const out = [];
            // a) fitur kosong: harus error terstruktur, bukan throw ke UI
            try { I.buildSpec(null); out.push({ case: 'null', threw: false }); }
            catch (e) { out.push({ case: 'null', threw: true, msg: String(e.message || e) }); }
            // b) host yang gagal membuat objek
            const r = I.build({ dominant: ['#ff0000'], aspect: 1, skinRatio: 0.1 },
                { addObj: () => { throw new Error('editor belum siap'); } });
            out.push({ case: 'host-gagal', ok: r.ok, errors: r.errors.length });
            // c) host yang mengembalikan null
            const r2 = I.build({ dominant: ['#00ff00'], aspect: 1, skinRatio: 0.1 }, { addObj: () => null });
            out.push({ case: 'host-null', ok: r2.ok, errors: r2.errors.length });
            // d) NaN / nilai aneh tidak boleh menghasilkan geometri rusak (NaN)
            const r3 = I.buildSpec({ dominant: ['#123456'], aspect: NaN, skinRatio: NaN, brightness: NaN });
            const bad = JSON.stringify(r3).indexOf('NaN') >= 0;
            out.push({ case: 'nan', nan: bad, parts: r3.parts.length });
            return out;
        });
        const cNull = i3d.find((x) => x.case === 'null');
        check(cNull.threw === true && /features/i.test(cNull.msg || ''), 'fitur kosong → error jelas', cNull.msg);
        const cHost = i3d.find((x) => x.case === 'host-gagal');
        check(cHost.ok === false && cHost.errors > 0, 'host gagal → ok:false + daftar galat', JSON.stringify(cHost));
        check(i3d.find((x) => x.case === 'host-null').ok === false, 'host mengembalikan null → ok:false');
        const nan = i3d.find((x) => x.case === 'nan');
        check(nan.nan === false && nan.parts > 0, 'input NaN tidak menghasilkan geometri NaN', JSON.stringify(nan));

        // ------------------------------------- 5) sepuluh kali "Bangun 3D" cepat
        const spam = await page.evaluate(async () => {
            const I = window.VtfImageTo3d;
            const feats = { dominant: ['#3355ff'], aspect: 1.2, skinRatio: 0.2, brightness: 0.5 };
            let ok = 0, err = 0;
            for (let i = 0; i < 10; i++) {
                try {
                    const r = I.build(feats);
                    if (r && r.ok) ok++; else err++;
                } catch (e) { err++; }
            }
            // Batas wajar: tidak ada ledakan objek tanpa kendali.
            return { ok, err, nodes: window.VtfEngine.scene.doc.nodes.length };
        });
        check(spam.err === 0 && spam.ok === 10, '10× Bangun 3D tanpa satu exception', JSON.stringify(spam));
        check(spam.nodes < 400, 'jumlah objek tetap wajar', 'node=' + spam.nodes);

        // ------------------------------------------------- 6) batch atomik
        const atomic = await page.evaluate(() => {
            const S = window.VtfEngine.scene;
            const before = S.doc.nodes.length;
            const undoBefore = window.VtfEngine.history.stack.length;
            let threw = false;
            try {
                S.batch([
                    { op: 'create', spec: { type: 'box', name: 'A' } },
                    { op: 'create', spec: { type: 'box', name: 'B' } },
                    { op: 'bogus' }
                ]);
            } catch (e) { threw = true; }
            return {
                threw,
                after: S.doc.nodes.length,
                before,
                undoDelta: window.VtfEngine.history.stack.length - undoBefore
            };
        });
        check(atomic.threw === true, 'batch dengan operasi tidak dikenal ditolak');
        check(atomic.after === atomic.before, 'batch gagal tidak meninggalkan objek setengah jadi',
            atomic.before + ' → ' + atomic.after);
        check(atomic.undoDelta === 0, 'batch gagal tidak menambah entri undo', 'delta=' + atomic.undoDelta);

        // ------------------------------- 7) sepuluh perintah beruntun tanpa jeda
        const burst = await page.evaluate(async () => {
            const before = (window.__vtfCrashLog || []).length;
            const ps = [];
            for (let i = 0; i < 10; i++) ps.push(window.VtfLocalAi.chat('buat box ' + i));
            const all = await Promise.all(ps);
            return {
                n: all.length,
                empty: all.filter((r) => !r || !r.reply).length,
                crash: (window.__vtfCrashLog || []).length - before
            };
        });
        check(burst.n === 10 && burst.empty === 0, '10 perintah beruntun semuanya terjawab', JSON.stringify(burst));
        check(burst.crash === 0, 'tidak ada galat baru dari burst perintah', 'baru=' + burst.crash);

        // Tidak ada pageerror sepanjang uji — inilah "tidak FC" versi Chromium.
        const errs = (page._vtfErrors || []).filter((e) => !/favicon|net::ERR_FILE/i.test(e));
        check(errs.length === 0, 'tidak ada pageerror/console.error sepanjang sesi', errs.slice(0, 2).join(' | '));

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
