/* ===== VTuber Forge — js/ai/reasoning_engine.js =====
 * FORCE REASONING (R1-STYLE)
 *
 * Beda dengan Thinking biasa dan Force Distill:
 *   - Thinking  : "berpikirlah dulu" (satu instruksi, anggaran kecil)
 *   - Distill   : pola DeepSeek-Distill untuk tool call (5 langkah, few-shot)
 *   - Reasoning : rantai penalaran PANJANG ala DeepSeek-R1 — pecah masalah,
 *                 kerjakan langkah demi langkah, VERIFIKASI tiap langkah,
 *                 periksa ulang sebelum menjawab. Anggaran token 128–2048.
 *
 * Ini demo prompt-level, bukan model R1 sungguhan: tidak ada bobot R1 di APK.
 * Yang dijamin modul ini: template konsisten, anggaran yang dihormati, langkah
 * yang bisa diurai (`parseSteps`) untuk ditampilkan, dan siklus "Verifikasi
 * ulang" yang benar-benar memanggil model kedua kali.
 *
 * Semua fungsi murni (kecuali readPrefs/savePrefs/reverify), jadi bisa diuji
 * di Node tanpa DOM.
 */
(function (g) {
    'use strict';

    var LS_KEY = 'vtf.reasoning.v1';
    var VERSION = 'r1';
    var MODES = ['off', 'r1'];
    var MIN_TOKENS = 128;
    var MAX_TOKENS = 2048;
    var DEFAULT_TOKENS = 512;

    var prefs = {
        mode: 'off',        // off | r1
        maxTokens: DEFAULT_TOKENS,
        autoReverify: false // verifikasi otomatis sekali setelah jawaban
    };

    // ------------------------------------------------------------ preferensi

    function readPrefs() {
        try {
            var raw = (g.localStorage ? g.localStorage.getItem(LS_KEY) : null);
            var o = raw ? JSON.parse(raw) : null;
            if (o && typeof o === 'object') {
                if (MODES.indexOf(o.mode) >= 0) prefs.mode = o.mode;
                var n = Number(o.maxTokens);
                if (isFinite(n)) prefs.maxTokens = clampTokens(n);
                if (typeof o.autoReverify === 'boolean') prefs.autoReverify = o.autoReverify;
            }
        } catch (e) { /* localStorage bisa diblokir */ }
        return prefs;
    }

    function savePrefs() {
        try { if (g.localStorage) g.localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch (e) {}
    }

    function clampTokens(n) {
        var v = Math.round(Number(n) || 0);
        if (!isFinite(v) || v <= 0) return DEFAULT_TOKENS;
        return Math.max(MIN_TOKENS, Math.min(MAX_TOKENS, v));
    }

    function mode() { return prefs.mode; }

    function setMode(m) {
        var v = String(m || '').toLowerCase();
        if (v === 'r1' || v === 'on' || v === 'true') v = 'r1';
        else if (v === 'off' || v === 'false' || v === '0') v = 'off';
        else return mode();
        prefs.mode = v;
        savePrefs();
        announce();
        return prefs.mode;
    }

    function maxTokens() { return prefs.maxTokens; }

    function setMaxTokens(n) {
        prefs.maxTokens = clampTokens(n);
        savePrefs();
        announce();
        return prefs.maxTokens;
    }

    function setAutoReverify(on) {
        prefs.autoReverify = !!on;
        savePrefs();
        return prefs.autoReverify;
    }

    function announce() {
        try {
            if (typeof document !== 'undefined' && document.dispatchEvent) {
                document.dispatchEvent(new CustomEvent('vtf:reasoning', { detail: status() }));
            }
        } catch (e) {}
    }

    /** Bahasa mengikuti dropdown Thinking Language (guardPrefs.lang). */
    function language() {
        try {
            if (g.VtfAiModels && typeof g.VtfAiModels.guard === 'function') {
                var gp = g.VtfAiModels.guard();
                if (gp && gp.lang === 'en') return 'en';
            }
        } catch (e) {}
        return 'id';
    }

    // ------------------------------------------------------------- template

    var T = {
        id: {
            head: 'Berpikirlah seperti DeepSeek-R1: teliti, bertahap, dan verifikatif. Jangan menebak.',
            rules: [
                'Tulis SELURUH penalaran di dalam <think>...</think>, lalu tutup dan baru jawab.',
                'Format di dalam blok pikir: "Langkah 1 — …", "Langkah 2 — …", lalu "Verifikasi — …".',
                'Setiap langkah harus menyebut bukti/angka yang dipakai (nama objek, nilai, satuan).',
                'Jika satu langkah ternyata salah, tulis "Koreksi — …" dan perbaiki di langkah berikutnya, jangan diam-diam dibuang.',
                'Sebelum menutup blok pikir, periksa ulang: apakah jawaban menjawab pertanyaan, apakah tipe argumen benar, apakah ada tool/objek yang dikarang?',
                'Jangan memakai karakter { atau } di dalam blok pikir.'
            ],
            budget: 'Anggaran penalaran: maksimal {n} token. Berhenti sebelum anggaran habis, jangan terpotong di tengah kalimat.',
            tail: 'Jawaban akhir tetap mengikuti format yang diminta (JSON tool call bila aplikasi memintanya).'
        },
        en: {
            head: 'Reason like DeepSeek-R1: careful, stepwise, and verificatory. Do not guess.',
            rules: [
                'Write the WHOLE reasoning inside <think>...</think>, close it, only then answer.',
                'Inside the think block use: "Step 1 — …", "Step 2 — …", then "Verify — …".',
                'Each step must name the evidence it uses (object name, value, unit).',
                'If a step turns out wrong, write "Correct — …" and fix it in the next step instead of silently dropping it.',
                'Before closing the think block, re-check: does the answer address the request, are argument types right, did you invent any tool or object?',
                'Never use { or } inside the think block.'
            ],
            budget: 'Reasoning budget: at most {n} tokens. Stop before the budget runs out; never get cut mid-sentence.',
            tail: 'The final answer keeps the requested format (JSON tool call when the app asks for one).'
        }
    };

    /**
     * Blok template untuk system prompt.
     * @param {{mode?:string, lang?:string, maxTokens?:number}} [opts]
     */
    function template(opts) {
        var o = opts || {};
        var m = o.mode || prefs.mode;
        if (m !== 'r1') return '';
        var lang = o.lang === 'en' ? 'en' : o.lang === 'id' ? 'id' : language();
        var t = T[lang];
        var n = o.maxTokens == null ? prefs.maxTokens : clampTokens(o.maxTokens);
        var lines = ['[REASON ' + VERSION + '] ' + t.head];
        lines = lines.concat(t.rules);
        lines.push(t.budget.replace('{n}', String(n)));
        lines.push(t.tail);
        return lines.join('\n');
    }

    /** Tempel ke system prompt; idempoten (tidak menduplikasi blok ber-marker). */
    function applySystem(system, opts) {
        var base = String(system || '');
        var m = (opts && opts.mode) || prefs.mode;
        if (m !== 'r1') return base;
        if (base.indexOf('[REASON ') >= 0) return base;
        var block = template(opts);
        if (!block) return base;
        return base ? base + '\n\n' + block : block;
    }

    /** Reasoning hanya dipakai bila modenya r1 dan model benar-benar dipanggil. */
    function shouldUse(prompt, opts) {
        var o = opts || {};
        if (prefs.mode !== 'r1') return false;
        if (o.nluOnly) return false;          // jalur NLU tidak butuh penalaran
        if (o.budgetLeft !== undefined && o.budgetLeft <= 64) return false;
        return true;
    }

    /**
     * Anggaran token efektif: tidak boleh lebih besar dari sisa jendela konteks.
     * @param {number} ctxTokens sisa token untuk jawaban
     */
    function effectiveBudget(ctxTokens) {
        var left = Number(ctxTokens);
        if (!isFinite(left) || left <= 0) return prefs.maxTokens;
        // Sisakan ruang untuk jawaban (minimal 96 token).
        return Math.max(MIN_TOKENS, Math.min(prefs.maxTokens, Math.floor(left - 96)));
    }

    // ------------------------------------------------------------ penguraian

    var STEP_RE = /^\s*(?:Langkah|Step)\s*(\d+)\s*[—\-–:.]\s*(.*)$/i;
    var VERIFY_RE = /^\s*(?:Verifikasi|Verify|Pemeriksaan)\b\s*[—\-–:.]?\s*(.*)$/i;
    var FIX_RE = /^\s*(?:Koreksi|Correct|Perbaikan)\b\s*[—\-–:.]?\s*(.*)$/i;

    /**
     * Urai blok pikir menjadi langkah bernomor + baris verifikasi/koreksi.
     * Dipakai UI untuk menebalkan "Langkah N" dan menghitung progres.
     * @param {string} think
     * @returns {{steps:Array, verifications:number, corrections:number, lines:Array}}
     */
    function parseSteps(think) {
        var text = String(think || '');
        var out = { steps: [], verifications: 0, corrections: 0, lines: [] };
        if (!text.trim()) return out;
        text.split(/\r?\n/).forEach(function (raw) {
            var line = raw.trim();
            if (!line) return;
            var m = STEP_RE.exec(line);
            if (m) {
                out.steps.push({ n: Number(m[1]), label: (raw.match(/Langkah/i) ? 'Langkah ' : 'Step ') + m[1], text: m[2].trim() });
                out.lines.push({ kind: 'step', text: line });
                return;
            }
            if (VERIFY_RE.test(line)) { out.verifications++; out.lines.push({ kind: 'verify', text: line }); return; }
            if (FIX_RE.test(line)) { out.corrections++; out.lines.push({ kind: 'fix', text: line }); return; }
            out.lines.push({ kind: 'note', text: line });
        });
        return out;
    }

    /** Prompt verifikasi ulang (dipakai tombol "Verifikasi ulang"). */
    function reverifyPrompt(answer, lang) {
        var l = (lang === 'en' || (lang === undefined && language() === 'en')) ? 'en' : 'id';
        var a = String(answer || '').slice(0, 1200);
        if (l === 'en') {
            return 'Re-examine the answer below with the R1 checklist: does it address the request, are the numbers and ' +
                'units right, are tool/object names real, is anything invented?\n\n' +
                'If it is correct, reply with exactly: {"verdict":"ok"}.\n' +
                'If not, rewrite it fully and correctly, using <think>...</think> for the check first.\n\n' +
                'ANSWER:\n' + a;
        }
        return 'Periksa ulang jawaban di bawah dengan daftar periksa R1: apakah menjawab permintaan, apakah angka dan ' +
            'satuannya benar, apakah nama tool/objek nyata, apakah ada yang dikarang?\n\n' +
            'Jika benar, balas tepat: {"verdict":"ok"}.\n' +
            'Jika salah, tulis ulang seluruhnya dengan benar, gunakan <think>...</think> untuk pemeriksaan lebih dulu.\n\n' +
            'JAWABAN:\n' + a;
    }

    /** Baca balasan verifikasi: ok / diperbaiki. */
    function parseVerdict(text) {
        var s = String(text || '');
        if (/"verdict"\s*:\s*"ok"/i.test(s)) return { verdict: 'ok', text: s };
        var TH = g.VtfThinking;
        var parsed = TH && TH.parse ? TH.parse(s) : { think: '', answer: s };
        return { verdict: parsed.answer && parsed.answer.trim() ? 'revised' : 'unknown', text: parsed.answer || s, think: parsed.think || '' };
    }

    /**
     * Satu siklus verifikasi ulang (memanggil model lagi).
     * @param {{generate:Function, answer:string, lang?:string}} ctx
     */
    async function reverify(ctx) {
        var c = ctx || {};
        if (typeof c.generate !== 'function') {
            return { ok: false, error: 'model tidak aktif', verdict: 'unknown' };
        }
        var prompt = reverifyPrompt(c.answer, c.lang);
        var res = null;
        try { res = await c.generate(prompt); }
        catch (e) { return { ok: false, error: String(e && e.message || e), verdict: 'unknown' }; }
        var text = (res && res.text) || '';
        var v = parseVerdict(text);
        return { ok: true, verdict: v.verdict, text: v.text, think: v.think || '', raw: text };
    }

    // ---------------------------------------------------------------- status

    function readout() {
        if (prefs.mode !== 'r1') return 'Reasoning: Off';
        return 'Reasoning: R1-Style · max ' + prefs.maxTokens + ' token' + (prefs.autoReverify ? ' · auto-verifikasi' : '');
    }

    function status() {
        return {
            mode: prefs.mode,
            version: VERSION,
            maxTokens: prefs.maxTokens,
            minTokens: MIN_TOKENS,
            maxAllowed: MAX_TOKENS,
            autoReverify: prefs.autoReverify,
            language: language(),
            readout: readout()
        };
    }

    readPrefs();

    var api = {
        MODES: MODES,
        VERSION: VERSION,
        MIN_TOKENS: MIN_TOKENS,
        MAX_TOKENS: MAX_TOKENS,
        DEFAULT_TOKENS: DEFAULT_TOKENS,
        readPrefs: readPrefs,
        savePrefs: savePrefs,
        mode: mode,
        setMode: setMode,
        maxTokens: maxTokens,
        setMaxTokens: setMaxTokens,
        setAutoReverify: setAutoReverify,
        autoReverify: function () { return prefs.autoReverify; },
        language: language,
        template: template,
        applySystem: applySystem,
        shouldUse: shouldUse,
        effectiveBudget: effectiveBudget,
        parseSteps: parseSteps,
        reverifyPrompt: reverifyPrompt,
        parseVerdict: parseVerdict,
        reverify: reverify,
        status: status,
        readout: readout
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfReasoning = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
