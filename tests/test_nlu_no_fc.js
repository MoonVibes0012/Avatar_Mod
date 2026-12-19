/**
 * test_nlu_no_fc.js — jalur NLU tidak boleh membuat aplikasi mati.
 *
 * BH-96/97: setelah model lokal dimuat, chat bisa menutup aplikasi. Gejalanya
 * bermacam, tetapi yang paling sering: jalur NLU (yang dipakai saat model belum
 * siap atau gagal) melempar exception ke handler tombol kirim. Di layar,
 * pengguna hanya melihat "tidak ada jawaban" — tanpa pesan, tanpa log.
 *
 * Uji ini mengunci janji:
 *   1. `VtfLocalAi.chat()` TIDAK PERNAH melempar, apa pun masukannya
 *      (kosong, spasi, emoji, 10.000 karakter, perintah asing).
 *   2. Setiap kegagalan menghasilkan pesan yang bisa dibaca + entri crash log.
 *   3. `plan()` tetap mengenali perintah dasar walau tanpa model.
 *   4. Tidak ada `pageerror` selama seluruh sesi.
 */
const assert = require('assert');
const lib = require('./_ui_lib.js');

(async () => {
    const { browser, skip } = await lib.launch();
    if (skip) { console.log('test_nlu_no_fc: SKIP — ' + skip); return; }

    let failures = 0;
    const check = (ok, name, detail) => {
        if (ok) { console.log('  OK   ' + name + (detail ? ' — ' + detail : '')); }
        else { failures++; console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); }
    };

    let page;
    try {
        page = await lib.boot(browser, lib.VIEWPORTS[0]);

        // ---------------------------------------------------------- plan murni
        const plan = await page.evaluate(() => {
            const said = (t) => (window.VtfLocalAi.plan(t) || []).map((c) => c.name);
            return {
                dasar: said('buat avatar dasar'),
                box: said('tambah box merah'),
                ekspresi: said('ekspresi senang'),
                asing: said('qwertyuiop asdfgh'),
                emoji: said('🙂🙂🙂'),
                panjang: said('tambah box merah '.repeat(200)).length
            };
        });
        check(plan.dasar.length > 0, 'NLU mengenali "buat avatar dasar"', plan.dasar.join(','));
        check(plan.box.length > 0, 'NLU mengenali "tambah box merah"', plan.box.join(','));
        check(plan.ekspresi.length > 0, 'NLU mengenali "ekspresi senang"', plan.ekspresi.join(','));
        check(Array.isArray(plan.asing), 'perintah asing tidak melempar');
        check(typeof plan.panjang === 'number', 'masukan 2.800 karakter tidak melempar', String(plan.panjang));

        // --------------------------------------------------- chat tidak melempar
        const chat = await page.evaluate(async () => {
            const cases = ['', '   ', '\n\t ', '🙂', 'x'.repeat(10000), 'buat', '???', 'buat avatar dasar'];
            const out = [];
            for (const c of cases) {
                const t0 = Date.now();
                try {
                    const r = await window.VtfLocalAi.chat(c);
                    out.push({
                        input: c.length > 20 ? c.slice(0, 12) + '…(' + c.length + ')' : c,
                        ok: true,
                        reply: String((r && r.reply) || '').slice(0, 90),
                        hasError: !!(r && r.error),
                        ms: Date.now() - t0
                    });
                } catch (e) {
                    out.push({ input: String(c).slice(0, 12), ok: false, err: String(e && e.message || e) });
                }
            }
            return out;
        });
        chat.forEach((c) => {
            check(c.ok, 'chat tidak melempar untuk "' + c.input + '"', c.ok ? c.reply : c.err);
        });
        check(chat.every((c) => c.reply && c.reply.length > 0), 'setiap masukan menghasilkan jawaban');
        check(chat.filter((c) => c.ms > 3000).length === 0, 'tidak ada jawaban yang menggantung >3 dtk');

        // --------------------------------------------- bridge error → pesan jelas
        const broken = await page.evaluate(async () => {
            const before = (window.__vtfCrashLog || []).length;
            const real = window.VtfLocalLlm;
            window.VtfLocalLlm = {
                call: function () { throw new Error('JNI mati (uji)'); },
                listModels: function () { throw new Error('JNI mati (uji)'); },
                pickModel: function () { throw new Error('JNI mati (uji)'); },
                deleteModel: function () { return '{"ok":true}'; },
                deviceInfo: function () { return '{"ok":true}'; },
                optimizedDir: function () { return '{"ok":true,"dir":"/tmp"}'; }
            };
            let res;
            try {
                res = await window.VtfLocalAi.chat('buat avatar dasar');
            } catch (e) {
                res = { threw: String(e && e.message || e) };
            }
            window.VtfLocalLlm = real;
            const log = (window.__vtfCrashLog || []).slice(before);
            return {
                threw: res.threw || null,
                reply: String((res && res.reply) || ''),
                error: !!(res && res.error),
                logged: log.length
            };
        });
        check(!broken.threw, 'bridge rusak tidak melempar ke pemanggil', broken.threw || 'ok');
        check(broken.reply.length > 0, 'bridge rusak tetap menghasilkan pesan', broken.reply.slice(0, 70));
        // Dua hasil sama-sama benar: NLU menjawab tanpa menyentuh JNI (tidak ada
        // yang perlu dicatat), atau jalur native gagal lalu dicatat. Yang
        // dilarang hanya "gagal tanpa jejak".
        check(!broken.error || broken.logged > 0,
            'kegagalan punya jejak (atau tidak ada kegagalan sama sekali)',
            broken.error ? broken.logged + ' entri' : 'NLU menjawab tanpa JNI');
        check(!broken.error, 'NLU tetap menjawab walau JNI mati', broken.reply.slice(0, 40));

        // ---------------------------------------- provider jujur soal kemampuannya
        const prov = await page.evaluate(() => ({
            provider: window.VtfLocalAi.provider(),
            label: window.VtfLocalAi.providerLabel(),
            health: window.VtfLocalAi.health()
        }));
        check(['nlu', 'native-llm', 'browser-llm'].indexOf(prov.provider) >= 0,
            'provider dilaporkan apa adanya', prov.provider + ' / ' + prov.label);
        check(typeof prov.health.failureRate === 'number', 'health tersedia untuk panel');

        // ------------------------------------------------------------- pageerror
        const errs = (page._vtfErrors || []).filter((e) => !/favicon|net::ERR/i.test(e));
        check(errs.length === 0, 'tidak ada pageerror', errs.slice(0, 2).join(' | '));
    } finally {
        if (page) await page.close().catch(() => {});
        await browser.close();
    }

    assert.strictEqual(failures, 0, failures + ' pemeriksaan NLU gagal');
    console.log('test_nlu_no_fc: OK');
})().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
