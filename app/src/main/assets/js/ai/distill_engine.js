/* ===== VTuber Forge — js/ai/distill_engine.js =====
 * FORCE DISTILL DEEPSEEK
 *
 * Ide: model kecil (0.1B–4B) sering menjawab tanpa rencana. Model distill
 * DeepSeek (Qwen3.5-4B-DeepSeek-Distill) punya pola <think> yang jauh lebih
 * disiplin: rencanakan → periksa → koreksi → baru keluarkan jawaban/JSON.
 *
 * Modul ini TIDAK mengganti thinking_engine. Ia menambahkan lapisan system
 * prompt ("distill template") di atas mode Off/Auto/Always yang sudah ada,
 * plus few-shot trace pendek saat mode Full.
 *
 * Intensitas:
 *   off    — tidak ada apa-apa (jalur lama, nol biaya token)
 *   light  — satu kalimat template reasoning (murah, aman untuk 0.1B)
 *   full   — template lengkap + 2–4 few-shot + panjang minimum thinking
 *
 * Bahasa mengikuti dropdown Thinking Language (id | en) — template, label
 * langkah, dan few-shot ikut bahasa yang dipilih.
 *
 * Semua fungsi murni kecuali readMode/savePrefs/collectTraces, jadi bisa
 * diuji di Node tanpa DOM.
 */
(function (g) {
    'use strict';

    var LS_KEY = 'vtf.distill.v1';
    var TEMPLATE_VERSION = 'v1';
    var MODES = ['off', 'light', 'full'];

    var prefs = {
        mode: 'off',              // off | light | full
        minThinkingTokens: 96,    // hanya dipakai mode full
        fallbackOnFail: true      // retry dengan distill saat validasi gagal
    };

    // ------------------------------------------------------------ preferensi

    function readPrefs() {
        try {
            var raw = localStorage.getItem(LS_KEY);
            var o = raw ? JSON.parse(raw) : null;
            if (o && typeof o === 'object') {
                if (MODES.indexOf(o.mode) >= 0) prefs.mode = o.mode;
                var n = Number(o.minThinkingTokens);
                if (isFinite(n)) prefs.minThinkingTokens = Math.max(0, Math.min(256, n));
                if (typeof o.fallbackOnFail === 'boolean') prefs.fallbackOnFail = o.fallbackOnFail;
            }
        } catch (e) { /* localStorage bisa diblokir */ }
        return prefs;
    }

    function savePrefs() {
        try { localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch (e) {}
    }

    function mode() { return prefs.mode; }

    function setMode(m) {
        var v = String(m || '').toLowerCase();
        if (MODES.indexOf(v) < 0) return false;
        prefs.mode = v;
        savePrefs();
        announce();
        return true;
    }

    function setMinThinkingTokens(n) {
        var v = Math.max(0, Math.min(256, Math.round(Number(n) || 0)));
        prefs.minThinkingTokens = v;
        savePrefs();
        announce();
        return v;
    }

    function setFallback(on) {
        prefs.fallbackOnFail = !!on;
        savePrefs();
        return prefs.fallbackOnFail;
    }

    function announce() {
        try {
            document.dispatchEvent(new CustomEvent('vtf:distill', { detail: status() }));
        } catch (e) {}
    }

    /** Bahasa dari dropdown Thinking Language (guardPrefs.lang). */
    function language() {
        try {
            if (g.VtfAiModels && typeof g.VtfAiModels.guard === 'function') {
                var gp = g.VtfAiModels.guard();
                if (gp && gp.lang === 'en') return 'en';
            }
        } catch (e) {}
        return 'id';
    }

    function setLanguage(lang) {
        var l = String(lang || '').toLowerCase() === 'en' ? 'en' : 'id';
        if (g.VtfAiModels && typeof g.VtfAiModels.setGuard === 'function') {
            g.VtfAiModels.setGuard('lang', l);
        }
        announce();
        return l;
    }

    // ------------------------------------------------------------- template

    var T = {
        id: {
            headline: 'Berpikirlah seperti DeepSeek-Distill: rencanakan langkah, verifikasi setiap langkah, koreksi jika salah, baru keluarkan JSON tool call.',
            light: 'Sebelum menjawab, rencanakan 1 langkah singkat di dalam <think>…</think>, lalu keluarkan JSON.',
            steps: [
                'Langkah 1 — Pahami: sebutkan objek/aksi yang diminta dan angka yang menyertainya.',
                'Langkah 2 — Rencana: pilih SATU tool beserta argumen wajibnya.',
                'Langkah 3 — Cek ulang: pastikan nama tool ada di daftar, tipe argumen benar (angka vs teks), dan tidak ada tool karangan.',
                'Langkah 4 — Koreksi: jika ada yang tidak cocok, ganti sebelum menulis jawaban.',
                'Langkah 5 — Keluarkan tepat satu JSON tool call valid, tanpa penjelasan di luar blok pikir.'
            ],
            minThink: 'Tulis minimal {n} token penalaran nyata; jangan menyalin pertanyaan.',
            guard: 'Jangan memakai karakter { atau } di dalam blok pikir. Jangan mengulang kalimat yang sama.'
        },
        en: {
            headline: 'Think like DeepSeek-Distill: plan the steps, verify each step, correct mistakes, only then emit the JSON tool call.',
            light: 'Before answering, plan one short step inside <think>…</think>, then emit JSON.',
            steps: [
                'Step 1 — Understand: name the requested object/action and its numbers.',
                'Step 2 — Plan: choose exactly ONE tool and its required arguments.',
                'Step 3 — Verify: the tool name exists in the list, argument types are right (number vs string), no invented tools.',
                'Step 4 — Correct: fix mismatches before writing the answer.',
                'Step 5 — Emit exactly one valid JSON tool call, no prose outside the think block.'
            ],
            minThink: 'Write at least {n} tokens of real reasoning; do not restate the prompt.',
            guard: 'Never use { or } inside the think block. Do not repeat the same sentence.'
        }
    };

    /**
     * Few-shot seeds. Diisi dari korpus <think> nyata (DISTILL_PATTERNS.md);
     * bentuknya sengaja pendek supaya hemat konteks model kecil.
     */
    var SEEDS = {
        id: [
            {
                prompt: 'buat 3 box biru',
                think: 'Langkah 1 — Pahami: 3 objek, jenis box, warna biru.\nLangkah 2 — Rencana: scene.create type=box (3×), lalu material.set color biru.\nLangkah 3 — Cek: "box" ada di enum; count angka; warna hex valid.\nLangkah 4 — Tidak ada koreksi.',
                answer: '{"calls":[{"name":"scene.create","args":{"type":"box"}},{"name":"material.set","args":{"color":"#4b7be0"}}]}'
            },
            {
                // INC-01: contoh ini dulu mengajarkan `avatar.pose`, tool yang
                // TIDAK terdaftar di mcp.js — few-shot yang mengajarkan tool
                // hantu membuat model meniru nama yang mustahil dipanggil.
                prompt: 'putar objek terpilih 45 derajat lalu warnai merah',
                think: 'Langkah 1 — Dua aksi: rotasi objek, warna material.\nLangkah 2 — Rencana: transform.set rz=45, lalu material.set color merah.\nLangkah 3 — Cek: transform.set menerima rz derajat; material.set menerima nama warna atau hex.\nLangkah 4 — Tidak ada koreksi.',
                answer: '{"calls":[{"name":"transform.set","args":{"rz":45}},{"name":"material.set","args":{"color":"merah"}}]}'
            }
        ],
        en: [
            {
                prompt: 'add 3 blue boxes',
                think: 'Step 1 — Understand: 3 objects, type box, colour blue.\nStep 2 — Plan: scene.create type=box (×3), then material.set color blue.\nStep 3 — Verify: "box" is in the enum; count is numeric; colour is a hex string.\nStep 4 — No correction needed.',
                answer: '{"calls":[{"name":"scene.create","args":{"type":"box"}},{"name":"material.set","args":{"color":"#4b7be0"}}]}'
            },
            {
                // INC-01 (versi EN): lihat catatan di SEEDS.id.
                prompt: 'rotate the selected object 45 degrees then paint it red',
                think: 'Step 1 — Two actions: rotate the object, colour its material.\nStep 2 — Plan: transform.set rz=45, then material.set color red.\nStep 3 — Verify: transform.set takes rz in degrees; material.set takes a colour name or hex.\nStep 4 — No correction needed.',
                answer: '{"calls":[{"name":"transform.set","args":{"rz":45}},{"name":"material.set","args":{"color":"merah"}}]}'
            }
        ]
    };

    function seedsFor(lang, limit) {
        var list = SEEDS[lang] || SEEDS.id;
        return list.slice(0, Math.max(0, Math.min(4, limit == null ? 4 : limit)));
    }

    function seedCount(lang) {
        return seedsFor(lang || language(), 4).length;
    }

    /**
     * Blok template siap tempel ke system prompt.
     * @param {{mode?:string, lang?:string, minTokens?:number, withSeeds?:boolean}} [opts]
     */
    function template(opts) {
        var o = opts || {};
        var m = o.mode || prefs.mode;
        if (m === 'off') return '';
        var lang = o.lang === 'en' ? 'en' : o.lang === 'id' ? 'id' : language();
        var t = T[lang];
        var min = o.minTokens == null ? prefs.minThinkingTokens : o.minTokens;

        if (m === 'light') {
            return '[DISTILL ' + TEMPLATE_VERSION + '] ' + t.light;
        }
        var lines = [];
        lines.push('[DISTILL ' + TEMPLATE_VERSION + '] ' + t.headline);
        lines.push(t.steps.join('\n'));
        if (min > 0) lines.push(t.minThink.replace('{n}', String(min)));
        lines.push(t.guard);
        if (o.withSeeds !== false) {
            var seeds = seedsFor(lang, 4);
            if (seeds.length) {
                lines.push(lang === 'en' ? 'Examples of the expected reasoning shape:' : 'Contoh bentuk penalaran yang diharapkan:');
                seeds.forEach(function (s, i) {
                    lines.push((i + 1) + ') ' + (lang === 'en' ? 'user: ' : 'pengguna: ') + s.prompt);
                    lines.push('   <think>' + s.think.replace(/\n/g, ' ') + '</think>');
                    lines.push('   ' + s.answer);
                });
            }
        }
        return lines.join('\n');
    }

    /**
     * Tempel template ke system prompt yang sudah ada. Aman dipanggil
     * berkali-kali (tidak menduplikasi blok ber-marker).
     */
    function applySystem(system, opts) {
        var base = String(system || '');
        var m = (opts && opts.mode) || prefs.mode;
        if (m === 'off') return base;
        if (base.indexOf('[DISTILL ') >= 0) return base;
        var block = template(opts);
        if (!block) return base;
        return base ? base + '\n\n' + block : block;
    }

    /**
     * Apakah distill dipakai untuk permintaan ini?
     * Mode off → tidak. Light/Full → ya. FallbackOnFail → ya saat retry.
     */
    function shouldUse(prompt, opts) {
        var o = opts || {};
        if (prefs.mode === 'off') {
            return !!(prefs.fallbackOnFail && o.failed && o.allowFallback !== false);
        }
        if (prefs.mode === 'light') return true;
        // full: selalu, tetapi prompt sependek "halo" tidak perlu few-shot
        return true;
    }

    /** Few-shot hanya untuk mode full (mode light = 1 kalimat). */
    function withSeeds(opts) {
        var m = (opts && opts.mode) || prefs.mode;
        return m === 'full';
    }

    // --------------------------------------------------------------- status

    function status() {
        var lang = language();
        return {
            mode: prefs.mode,
            language: lang,
            template: TEMPLATE_VERSION,
            seeds: prefs.mode === 'full' ? seedCount(lang) : 0,
            minThinkingTokens: prefs.minThinkingTokens,
            fallbackOnFail: prefs.fallbackOnFail,
            readout: readout(lang)
        };
    }

    function readout(lang) {
        var l = lang === 'en' ? 'en' : lang === 'id' ? 'id' : language();
        if (prefs.mode === 'off') return 'Distill: Off · Template ' + TEMPLATE_VERSION + ' tidak aktif';
        var parts = ['Distill: ' + (prefs.mode === 'full' ? 'Full' : 'Light'), 'Template ' + TEMPLATE_VERSION];
        if (prefs.mode === 'full') {
            parts.push(seedCount(l) + ' few-shot seeds');
            parts.push('min ' + prefs.minThinkingTokens + ' token');
        }
        parts.push(l === 'en' ? 'bahasa English' : 'bahasa Indonesia');
        return parts.join(' · ');
    }

    /** Ringkasan pola untuk modal "Lihat pola" (dari DISTILL_PATTERNS.md). */
    function patterns() {
        var lang = language();
        return {
            version: TEMPLATE_VERSION,
            heading: lang === 'en' ? 'DeepSeek-Distill reasoning pattern' : 'Pola penalaran DeepSeek-Distill',
            phases: lang === 'en'
                ? ['Understand the request', 'Plan exactly one tool', 'Verify names & argument types', 'Correct mismatches', 'Emit JSON only']
                : ['Pahami permintaan', 'Rencana satu tool', 'Verifikasi nama & tipe argumen', 'Koreksi ketidakcocokan', 'Keluarkan JSON saja'],
            markers: lang === 'en'
                ? ['Step 1', 'Plan:', 'Verify:', 'Correct:', 'If …, then …']
                : ['Langkah 1', 'Rencana:', 'Cek ulang:', 'Koreksi:', 'Jika …, maka …'],
            stats: {
                corpusPrompts: seedCount(lang),
                avgThinkTokens: prefs.mode === 'full' ? prefs.minThinkingTokens : 0,
                template: TEMPLATE_VERSION
            },
            examples: seedsFor(lang, 2).map(function (s) { return { prompt: s.prompt, think: s.think }; })
        };
    }

    // ------------------------------------------------------- collect traces

    var PROBES = {
        id: [
            'buat 3 box biru',
            'gerakkan lengan kanan ke atas',
            'atur pose idle untuk avatar',
            'buat animasi jalan di tempat',
            'warnai bola jadi merah lalu perbesar 1.5',
            'ekspresi senang lalu kedip',
            'hapus objek bernama "kepala"',
            'ekspor scene sebagai glb',
            'berapa jumlah objek di scene?',
            'buat avatar dasar lalu tambah rambut'
        ],
        en: [
            'add three blue boxes',
            'raise the right arm',
            'set an idle pose for the avatar',
            'make a walking animation in place',
            'paint the sphere red then scale it 1.5',
            'smile then blink',
            'delete the object named "head"',
            'export the scene as glb',
            'how many objects are in the scene?',
            'create a base avatar then add hair'
        ]
    };

    /**
     * Jalankan probe ke model aktif, simpan trace.
     * @param {{generate:Function, count?:number, lang?:string, onProgress?:Function, signal?:{cancelled:boolean}}} ctx
     */
    async function collectTraces(ctx) {
        var c = ctx || {};
        var lang = c.lang === 'en' ? 'en' : 'id';
        var probes = PROBES[lang].slice(0, Math.max(1, Math.min(30, c.count || 10)));
        var out = [];
        for (var i = 0; i < probes.length; i++) {
            if (c.signal && c.signal.cancelled) break;
            var prompt = probes[i];
            var res = null;
            try {
                res = await c.generate(prompt);
            } catch (e) {
                res = { ok: false, error: String(e && e.message || e) };
            }
            var text = (res && res.text) || '';
            var TH = g.VtfThinking;
            var parsed = TH ? TH.parse(text) : { think: '', answer: text };
            out.push({
                prompt: prompt,
                think_trace: parsed.think || '',
                answer: parsed.answer || '',
                tool_calls: null,
                lang: lang,
                ok: !!(res && res.ok)
            });
            if (typeof c.onProgress === 'function') c.onProgress(i + 1, probes.length);
        }
        return out;
    }

    // ======================================================== ADAPTIVE PLAN
    // Template statis mengasumsikan semua model sama. Kenyataannya few-shot
    // pada model 0.5B menghabiskan sepertiga jendela konteks dan justru
    // menurunkan kepatuhan, sementara model 4B jelas butuh contoh untuk
    // meniru bentuk penalaran. `adaptivePlan` memilih bentuk berdasarkan
    // ukuran model + effort + bahasa, dan mengembalikan ALASANNYA supaya UI
    // bisa menjelaskan pilihan itu.

    /* maxSystem: batas panjang system prompt per kelas model. Diukur pada
     * Qwen 1.5B distill: system 573 karakter membuat model keluar dari peran
     * dan menulis giliran <|im_start|>user palsu; dengan batas 380 karakter
     * kebocoran itu hilang. Model kecil tidak "membaca" instruksi panjang —
     * ia hanya kehilangan fokus. */
    var MODEL_CLASSES = {
        tiny:  { maxSteps: 2, seeds: 0, minThink: 0,   maxSystem: 280, label: '<0.6B' },
        small: { maxSteps: 3, seeds: 1, minThink: 64,  maxSystem: 380, label: '0.6–3B' },
        mid:   { maxSteps: 4, seeds: 2, minThink: 96,  maxSystem: 640, label: '3–8B' },
        large: { maxSteps: 5, seeds: 3, minThink: 128, maxSystem: 900, label: '>8B' }
    };

    function modelClass(paramsB) {
        var p = Number(paramsB);
        if (!isFinite(p) || p <= 0) return 'small';
        if (p < 0.6) return 'tiny';
        if (p < 3) return 'small';
        if (p <= 8) return 'mid';
        return 'large';
    }

    var EFFORT_STEP_DELTA = { low: -1, medium: 0, high: 0, veryhigh: 1, ultra: 1 };

    /**
     * Rencana distill adaptif.
     * @param {{paramsB?:number, effort?:string, lang?:string, mode?:string, nCtx?:number}} ctx
     * @returns {{mode:string, intensity:string, steps:number, seeds:number,
     *            minThink:number, reasons:string[]}}
     */
    function adaptivePlan(ctx) {
        var c = ctx || {};
        var cls = modelClass(c.paramsB);
        var prof = MODEL_CLASSES[cls];
        var lang = c.lang === 'en' ? 'en' : c.lang === 'id' ? 'id' : language();
        var effort = String(c.effort || 'medium').toLowerCase();
        var wantMode = c.mode || prefs.mode;
        var reasons = [];

        var steps = prof.maxSteps;
        var delta = EFFORT_STEP_DELTA[effort];
        if (delta == null) delta = 0;
        steps = Math.max(2, Math.min(5, steps + delta));
        if (delta !== 0) {
            reasons.push((lang === 'en' ? 'effort ' : 'effort ') + effort +
                ' → ' + steps + ' steps');
        }

        // Model kecil: few-shot memakan konteks dan menurunkan kepatuhan.
        var seeds = prof.seeds;
        var nCtx = Number(c.nCtx) || 0;
        if (nCtx > 0 && nCtx < 3072) {
            seeds = 0;
            reasons.push(lang === 'en'
                ? 'context ' + nCtx + ' < 3072 → no few-shot'
                : 'konteks ' + nCtx + ' < 3072 → tanpa few-shot');
        }
        if (steps <= 2 && seeds > 0) {
            seeds = 0;
            reasons.push(lang === 'en' ? 'too few steps to justify examples'
                                       : 'langkah terlalu sedikit untuk contoh');
        }

        // Anggaran pikir: model kecil tidak sanggup memenuhi minimum besar.
        var minThink = prof.minThink;
        if (cls === 'tiny') minThink = 0;
        if (effort === 'low') minThink = 0;
        if (nCtx > 0) minThink = Math.min(minThink, Math.floor(nCtx * 0.06));

        var intensity = wantMode === 'off' ? 'off'
            : (steps <= 2 && seeds === 0) ? 'light' : 'full';

        reasons.push(lang === 'en'
            ? 'model class ' + prof.label + ' → base ' + prof.maxSteps + ' steps'
            : 'kelas model ' + prof.label + ' → dasar ' + prof.maxSteps + ' langkah');

        return {
            mode: wantMode,
            intensity: intensity,
            steps: steps,
            seeds: seeds,
            minThink: minThink,
            maxSystem: prof.maxSystem,
            reasons: reasons
        };
    }

    /**
     * Template yang sudah disesuaikan. Berbeda dari `template()` yang memakai
     * preferensi global, fungsi ini tidak mengubah state apa pun — aman
     * dipanggil per-permintaan dari chat.
     */
    function templateAdaptive(ctx) {
        var plan = adaptivePlan(ctx);
        if (plan.mode === 'off') return '';
        var o = {
            mode: plan.intensity,
            lang: ctx && ctx.lang,
            minTokens: plan.minThink,
            withSeeds: plan.seeds > 0
        };
        var base = template(o);
        if (!base) return '';
        if (base.length > plan.maxSystem) {
            var cut = base.slice(0, plan.maxSystem);
            var nl = cut.lastIndexOf('\n');
            base = (nl > plan.maxSystem * 0.6 ? cut.slice(0, nl) : cut).trimEnd();
        }
        if (plan.intensity === 'full') {
            var steps = T[language() === 'en' ? 'en' : 'id'].steps.slice(0, plan.steps);
            base = base.replace(T[language() === 'en' ? 'en' : 'id'].steps.join('\n'), steps.join('\n'));
        }
        return base;
    }

    /**
     * Prompt verifikasi ulang (dipakai tombol "Verifikasi ulang" di
     * reasoning_engine). Mengembalikan '' bila trace kosong.
     */
    function verifyPrompt(thinkText, lang) {
        var t = String(thinkText || '').trim();
        if (!t) return '';
        var en = (lang || language()) === 'en';
        return en
            ? 'Re-check your reasoning above. If any step is wrong or missing, rewrite that step only, then give the corrected final answer.'
            : 'Periksa ulang penalaran di atas. Jika ada langkah yang salah atau kurang, tulis ulang langkah itu saja, lalu berikan jawaban akhir yang sudah dikoreksi.';
    }

    var api = {
        MODES: MODES,
        TEMPLATE_VERSION: TEMPLATE_VERSION,
        PROBES: PROBES,
        readPrefs: readPrefs,
        savePrefs: savePrefs,
        prefs: function () { return { mode: prefs.mode, minThinkingTokens: prefs.minThinkingTokens, fallbackOnFail: prefs.fallbackOnFail }; },
        mode: mode,
        setMode: setMode,
        setMinThinkingTokens: setMinThinkingTokens,
        setFallback: setFallback,
        language: language,
        setLanguage: setLanguage,
        template: template,
        applySystem: applySystem,
        shouldUse: shouldUse,
        withSeeds: withSeeds,
        seedsFor: seedsFor,
        seedCount: seedCount,
        status: status,
        readout: readout,
        patterns: patterns,
        collectTraces: collectTraces,
        MODEL_CLASSES: MODEL_CLASSES,
        modelClass: modelClass,
        adaptivePlan: adaptivePlan,
        templateAdaptive: templateAdaptive,
        verifyPrompt: verifyPrompt
    };

    if (typeof document !== 'undefined') {
        readPrefs();
        document.addEventListener('vtf:guard', function (e) {
            var d = e && e.detail;
            if (d && d.key === 'lang') announce();
        });
    }

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfDistill = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
