/* ===== VTuber Forge — js/ai/thinking_engine.js =====
 * FORCED THINKING / Chain-of-Thought untuk model kecil.
 *
 * Fakta yang sering dilupakan: model 0.8B–4B jauh lebih akurat memanggil tool
 * bila diberi "kertas coretan" sebelum menjawab. Tapi coretan itu tidak boleh
 * masuk ke JSON tool call, dan tidak boleh tampil sebagai jawaban.
 *
 * Jadi alurnya:
 *   1. system prompt memaksa urutan: <think>…</think> lalu JSON.
 *   2. grammar (GBNF) mengunci bentuknya, jadi model tidak bisa "lupa" menutup
 *      blok pikir.
 *   3. ThinkingStream memisahkan aliran token menjadi dua kanal: panel
 *      "🧠 Proses Berpikir" (collapsible) dan teks jawaban.
 *
 * Mode:
 *   off     — tidak ada blok pikir; token lebih hemat
 *   auto    — hanya dipakai saat permintaan ambigu atau parsing gagal
 *   always  — selalu berpikir (akurasi terbaik, ~2× token)
 */
(function (g) {
    'use strict';

    var MODES = ['off', 'auto', 'always'];
    var DEFAULT_BUDGET = 192;

    var AMBIGUOUS = [
        / atau /i, /mungkin/i, /entah/i, /kalau bisa/i, /sepertinya/i,
        /gimana kalau/i, /yang tadi/i, /itu tadi/i, /semua yang/i, /dan juga/i,
        /sambil/i, /setelah itu/i, /lalu/i, /kemudian/i
    ];
    var REASONING = [
        /kenapa|mengapa|kok/i, /bagaimana cara|gimana cara/i, /bandingkan|lebih baik/i,
        /hitung|perkirakan/i, /rencana|langkah/i, /jelaskan/i
    ];

    function normaliseMode(mode) {
        var m = String(mode || 'auto').toLowerCase();
        return MODES.indexOf(m) >= 0 ? m : 'auto';
    }

    /**
     * Apakah permintaan ini layak diberi waktu berpikir?
     * Ambigu = banyak klausa, kata sambung, atau pertanyaan sebab-akibat.
     * @param {string} prompt
     * @param {{toolCount?:number, prevFailed?:boolean}} [opts]
     */
    function shouldThink(prompt, opts) {
        var s = String(prompt || '');
        var o = opts || {};
        if (o.prevFailed) return true;
        if (s.length > 140) return true;
        var clauses = s.split(/,|;|\bdan\b|\blalu\b|\bkarena\b/i).filter(function (x) { return x.trim(); }).length;
        if (clauses >= 3) return true;
        for (var i = 0; i < AMBIGUOUS.length; i++) if (AMBIGUOUS[i].test(s)) return true;
        for (var j = 0; j < REASONING.length; j++) if (REASONING[j].test(s)) return true;
        if ((o.toolCount || 0) > 12 && s.length > 60) return true;
        return false;
    }

    /** Mode efektif untuk satu permintaan. */
    function resolveMode(mode, prompt, opts) {
        var m = normaliseMode(mode);
        if (m === 'always') return 'always';
        if (m === 'off') return 'off';
        return shouldThink(prompt, opts) ? 'always' : 'off';
    }

    /**
     * System prompt dengan instruksi berpikir. Blok ini sengaja pendek dan
     * imperatif — model kecil mengabaikan paragraf panjang.
     * @param {string} system
     * @param {{mode?:string, budget?:number, json?:boolean}} [opts]
     */
    function buildSystem(system, opts) {
        var o = opts || {};
        var base = String(system || '').trim();
        if (o.mode === 'off') return base;
        var budget = o.budget || DEFAULT_BUDGET;
        var think = [
            'Pikirkan dulu di dalam <think>...</think> (maksimal ' + budget + ' token),',
            'lalu TUTUP dengan </think> dan langsung tulis jawaban akhir.',
            o.json === false ? 'Jangan ulangi proses berpikir di jawaban.' : 'Jawaban akhir HARUS JSON valid tanpa teks lain.',
            'Jangan pernah memakai karakter { atau } di dalam blok pikir.'
        ].join(' ');
        return base ? base + '\n\n' + think : think;
    }

    /** Stop sequence: hanya dipakai bila kita memang ingin memotong di akhir pikir. */
    function stopSequences() {
        return ['</think>', '</thinking>', '\n\nUser:', '\n\nAssistant:'];
    }

    /**
     * Grammar GBNF untuk membatasi blok pikir, lalu menyerahkan sisa kalimat
     * ke grammar tool-call (`toolsGrammar`) bila diberikan.
     * @param {{budget?:number, tailGrammar?:string, required?:boolean}} opts
     * @returns {string}
     */
    function grammar(opts) {
        var o = opts || {};
        // BH-83: batas bawah 32 terlalu tinggi untuk jendela token kecil.
        // ToolCallEngine sudah memotong anggaran ke sisa jendela; di sini nilai
        // itu tidak boleh dinaikkan lagi, cukup dijaga tetap > 0.
        var budget = Math.max(8, Math.min(1024, o.budget || DEFAULT_BUDGET));
        var maxChars = budget * 4;
        // Saat mode wajib, pikirkan minimal beberapa karakter. Tanpa batas bawah,
        // model kecil sering mengirim "<think>\n\n</think>" kosong lalu langsung JSON.
        var minChars = o.required ? Math.min(24, maxChars) : 0;
        var lines = [
            'think-open ::= "<think>"',
            'think-close ::= "</think>"',
            'think-char ::= [^<] | "<" [^/]',
            'think-body ::= think-char{' + minChars + ',' + maxChars + '}',
            'think ::= think-open think-body think-close'
        ];
        if (o.tailGrammar) {
            return o.tailGrammar.replace(/^root\s*::=/m, 'tool-root ::=') + '\n' +
                lines.join('\n') + '\n' + (o.required ? 'root ::= think "\\n" tool-root' : 'root ::= think "\\n" tool-root | tool-root');
        }
        lines.push('root ::= think "\\n" answer');
        lines.push('answer ::= [^<]{1,' + maxChars + '}');
        return lines.join('\n');
    }

    /**
     * Pisahkan keluaran model menjadi pikir + jawaban + JSON (bila ada).
     * @param {string} text
     * @returns {{think:string, answer:string, json:string|null, hadThink:boolean, open:boolean}}
     */
    function parse(text) {
        var s = String(text == null ? '' : text);
        var OG = (typeof module === 'object' && module.exports)
            ? require('./output_guard.js')
            : (g.VtfOutputGuard || null);
        var split = OG && OG.splitThink ? OG.splitThink(s) : { think: '', answer: s, hadThink: false, open: false };
        // Ekstraksi seimbang (bukan regex greedy) agar array berisi beberapa
        // tool call dan objek bersarang tetap utuh.
        var json = null;
        if (split.answer) {
            json = (OG && OG.extract) ? OG.extract(split.answer) : null;
        }
        return {
            think: split.think,
            answer: split.answer,
            json: json,
            hadThink: split.hadThink,
            open: split.open
        };
    }

    /**
     * Pembaca aliran token untuk UI: setiap potongan diklasifikasikan ke
     * `think` atau `answer`, sehingga panel pikir bisa diisi real-time.
     * @param {(evt:{phase:string, delta:string, think:string, answer:string})=>void} [onDelta]
     */
    function ThinkingStream(onDelta) {
        this.phase = 'start';
        this.think = '';
        this.answer = '';
        this.pending = '';
        this.onDelta = onDelta || null;
    }

    ThinkingStream.prototype.push = function (piece) {
        var chunk = this.pending + String(piece == null ? '' : piece);
        this.pending = '';
        var self = this;
        var openRe = /<think(?:ing)?>/i;
        var closeRe = /<\/think(?:ing)?>/i;

        if (this.phase === 'start') {
            var mo = openRe.exec(chunk);
            if (mo) {
                var head = chunk.slice(0, mo.index);
                if (head) { this.answer += head; self.emit('answer', head); }
                chunk = chunk.slice(mo.index + mo[0].length);
                this.phase = 'think';
            } else {
                var holdOpen = partialSuffix(chunk, ['<think>', '<thinking>']);
                var probe = holdOpen ? chunk.slice(0, chunk.length - holdOpen.length) : chunk;
                if (probe.length > 12) {
                    this.answer += probe;
                    self.emit('answer', probe);
                    this.phase = 'answer';
                    if (holdOpen) this.pending = holdOpen;
                    return this.snapshot();
                }
                this.pending = chunk;
                return this.snapshot();
            }
        }

        // Model distill bisa mengirim beberapa blok <think> berurutan; fase
        // harus bisa kembali dari 'answer' ke 'think' (BH-87). Tanpa itu blok
        // kedua tampil mentah di gelembung jawaban.
        while (chunk) {
            if (this.phase === 'think') {
                var mc = closeRe.exec(chunk);
                if (!mc) {
                    var hold = partialSuffix(chunk, ['</think>', '</thinking>']);
                    if (hold) { chunk = chunk.slice(0, chunk.length - hold.length); this.pending = hold; }
                    if (this.think === '') chunk = chunk.replace(/^\s+/, '');
                    if (chunk) { this.think += chunk; self.emit('think', chunk); }
                    return this.snapshot();
                }
                var part = chunk.slice(0, mc.index);
                if (this.think === '') part = part.replace(/^\s+/, '');
                if (part) { this.think += part; self.emit('think', part); }
                chunk = chunk.slice(mc.index + mc[0].length).replace(/^\s+/, '');
                this.phase = 'answer';
                continue;
            }

            var mo2 = openRe.exec(chunk);
            if (mo2) {
                var before = chunk.slice(0, mo2.index);
                if (before.trim()) { this.answer += before; self.emit('answer', before); }
                chunk = chunk.slice(mo2.index + mo2[0].length);
                this.phase = 'think';
                continue;
            }
            var hold2 = partialSuffix(chunk, ['<think>', '<thinking>']);
            if (hold2) { this.pending = hold2; chunk = chunk.slice(0, chunk.length - hold2.length); }
            if (this.answer === '') chunk = chunk.replace(/^\s+/, '');
            if (chunk) { this.answer += chunk; self.emit('answer', chunk); }
            return this.snapshot();
        }
        return this.snapshot();
    };

    /** Ekor chunk yang merupakan awalan dari salah satu tag (bisa berlanjut). */
    function partialSuffix(chunk, tags) {
        var max = 1;
        tags.forEach(function (t) { max = Math.max(max, t.length - 1); });
        for (var len = Math.min(chunk.length, max); len > 0; len--) {
            var tail = chunk.slice(chunk.length - len);
            for (var i = 0; i < tags.length; i++) {
                if (tags[i].indexOf(tail) === 0) return tail;
            }
        }
        return '';
    }

    ThinkingStream.prototype.emit = function (phase, delta) {
        if (this.onDelta) {
            this.onDelta({ phase: phase, delta: delta, think: this.think, answer: this.answer });
        }
    };

    ThinkingStream.prototype.flush = function () {
        if (this.pending) {
            // Ekor yang ditahan ternyata bukan tag: tampilkan sebagai teks.
            if (this.phase === 'think') { this.think += this.pending; this.emit('think', this.pending); }
            else { this.answer += this.pending; this.emit('answer', this.pending); }
            this.pending = '';
        }
        return this.snapshot();
    };

    ThinkingStream.prototype.snapshot = function () {
        return { phase: this.phase, think: this.think, answer: this.answer, pending: this.pending };
    };

    // --------------------------------------------------- ANGGARAN ADAPTIF

    /* Anggaran pikir statis salah dua arah: pada permintaan sepele
     * ("berapa objek?") 192 token terbuang, sedangkan pada permintaan rumit
     * ("buat avatar lalu animasikan") model terpotong sebelum menutup
     * </think>. Anggaran di sini dihitung dari tiga sinyal yang sudah tersedia
     * sebelum generasi dimulai: kompleksitas prompt, effort level, dan sisa
     * jendela konteks. Semua murni fungsi — tidak menyentuh state. */

    var EFFORT_FACTOR = { low: 0.5, medium: 1.0, high: 1.35, veryhigh: 1.7, ultra: 2.0 };

    /** 0..1 — seberapa banyak hal yang diminta dalam satu prompt. */
    function complexity(prompt) {
        var s = String(prompt || '').toLowerCase();
        if (!s) return 0;
        var score = 0;
        var words = s.split(/\s+/).filter(Boolean).length;
        score += Math.min(0.30, words / 120);                 // panjang
        var conj = (s.match(/\b(lalu|kemudian|setelah itu|dan juga|sambil|then|and then|after that)\b/g) || []).length;
        score += Math.min(0.25, conj * 0.09);                  // rangkaian aksi
        var verbs = (s.match(/\b(buat|tambah|hapus|ubah|atur|gerak|animasi|warnai|ekspor|import|create|add|remove|change|set|move|animate|paint|export)\b/g) || []).length;
        score += Math.min(0.25, verbs * 0.07);                 // jumlah aksi
        if (/\b(mengapa|kenapa|jelaskan|analisis|bandingkan|rencana|strategi|why|explain|analy[sz]e|compare|plan)\b/.test(s)) score += 0.25;
        if (/\?$/.test(s.trim())) score += 0.05;
        return Math.max(0, Math.min(1, score));
    }

    /**
     * Hitung anggaran pikir.
     * @param {{prompt?:string, effort?:string, ctxLeft?:number, reserve?:number,
     *          base?:number, minThink?:number, maxThink?:number}} ctx
     * @returns {{budget:number, mode:'short'|'normal'|'deep', reasons:string[],
     *            complexity:number, capped:boolean}}
     */
    function planBudget(ctx) {
        var c = ctx || {};
        var reasons = [];
        var cx = complexity(c.prompt);
        var base = Number(c.base) > 0 ? Number(c.base) : DEFAULT_BUDGET;
        var effort = String(c.effort || 'medium').toLowerCase();
        var f = EFFORT_FACTOR[effort];
        if (f == null) f = 1;

        var budget = base * f * (0.55 + 1.35 * cx);
        if (f !== 1) reasons.push('effort ' + effort + ' ×' + f);
        reasons.push('kompleksitas ' + Math.round(cx * 100) + '%');

        // Model yang minta thinking minimal (Force Thinking) tidak boleh
        // dipotong di bawah ambangnya.
        var minThink = Number(c.minThink) || 0;
        if (minThink > 0 && budget < minThink) {
            budget = minThink;
            reasons.push('naik ke minimum ' + minThink);
        }

        var capped = false;
        var left = Number(c.ctxLeft);
        if (isFinite(left) && left > 0) {
            var reserve = Number(c.reserve) > 0 ? Number(c.reserve) : 96;
            var room = Math.max(24, left - reserve);
            if (budget > room) {
                budget = room;
                capped = true;
                reasons.push('dipotong sisa konteks ' + left + ' (reserve ' + reserve + ')');
            }
            if (room < 64) reasons.push('konteks hampir habis — jawaban pendek');
        }

        var maxThink = Number(c.maxThink) || 1024;
        if (budget > maxThink) { budget = maxThink; reasons.push('batas atas ' + maxThink); }
        budget = Math.max(16, Math.round(budget));

        var mode = capped ? 'short' : (budget < 96 ? 'short' : (budget > 320 ? 'deep' : 'normal'));
        return { budget: budget, mode: mode, reasons: reasons, complexity: cx, capped: capped };
    }

    /**
     * Bungkus resolveMode + planBudget jadi satu keputusan.
     * @returns {{mode:string, budget:number, reasons:string[]}}
     */
    function decide(opts) {
        var o = opts || {};
        var mode = resolveMode(o.thinking || 'off', o.prompt, { toolCount: o.toolCount || 0 });
        if (mode === 'off') {
            // Mode off tetap boleh punya anggaran 0 — jangan panggil planBudget
            // supaya tidak ada biaya token sama sekali.
            return { mode: 'off', budget: 0, reasons: ['thinking off'] };
        }
        /* Model distill menalar panjang bahkan untuk soal sepele: diukur pada
         * Qwen 1.5B distill, "17 + 25" butuh >128 token penalaran dan terpotong
         * sebelum </think>. Karena itu fitur penalaran diberi lantai anggaran,
         * bukan mengandalkan perkiraan kompleksitas prompt. */
        var minThink = Number(o.minThink) || 0;
        var feats = Array.isArray(o.features) ? o.features : [];
        if (feats.indexOf('reasoning') >= 0 || feats.indexOf('distill') >= 0) {
            minThink = Math.max(minThink, 192);
        }
        var plan = planBudget({
            prompt: o.prompt, effort: o.effort, ctxLeft: o.ctxLeft,
            reserve: o.reserve, base: o.base, minThink: minThink, maxThink: o.maxThink
        });
        return { mode: mode, budget: plan.budget, reasons: plan.reasons };
    }

    // ------------------------------------------------------------- PREFILL
    /* Instruksi "pikirkan dulu" di system prompt sering diabaikan model 1.5B:
     * diukur pada Qwen 1.5B distill, permintaan "berapa 17 + 25?" dengan
     * instruksi <think> tetap dijawab langsung tanpa blok pikir. Solusinya
     * bukan menambah kalimat (sudah dicoba, tetap diabaikan) melainkan
     * MEMBUKA blok itu untuk model: prefill `<think>\n` di awal giliran
     * asisten. Diuji ulang: model mengisi penalaran dan menutup </think>
     * sendiri. Biayanya nol token tambahan — teks itu bagian dari prompt. */

    /** Teks yang ditempel setelah awal giliran asisten. */
    function prefill(opts) {
        var o = opts || {};
        if (o.mode === 'off') return '';
        return '<think>\n';
    }

    // Penanda giliran per template. Tanpa ini, model ChatML yang "selesai"
    // tetap menulis <|im_start|>user … dan aplikasi menampilkan dialog palsu.
    // Diukur pada Qwen 1.5B distill: 2 giliran palsu dalam satu balasan.
    var TEMPLATE_STOPS = {
        chatml: ['<|im_end|>', '<|im_start|>'],
        qwen: ['<|im_end|>', '<|im_start|>'],
        llama3: ['<|eot_id|>', '<|start_header_id|>'],
        llama2: ['</s>', '[INST]'],
        gemma: ['<end_of_turn>', '<start_of_turn>'],
        mistral: ['</s>', '[INST]'],
        phi: ['<|end|>', '<|user|>'],
        plain: []
    };

    /**
     * Stop sequence yang sadar-template.
     * @param {string} [template] chatml|qwen|llama3|llama2|gemma|mistral|phi|plain
     */
    function stopSequencesFor(template) {
        var base = stopSequences().slice();
        var key = String(template || 'plain').toLowerCase().replace(/[^a-z0-9]/g, '');
        var extra = TEMPLATE_STOPS[key] || [];
        extra.forEach(function (m) { if (base.indexOf(m) < 0) base.push(m); });
        return base;
    }

    var api = {
        MODES: MODES,
        DEFAULT_BUDGET: DEFAULT_BUDGET,
        normaliseMode: normaliseMode,
        shouldThink: shouldThink,
        resolveMode: resolveMode,
        buildSystem: buildSystem,
        stopSequences: stopSequences,
        grammar: grammar,
        parse: parse,
        ThinkingStream: ThinkingStream,
        complexity: complexity,
        planBudget: planBudget,
        decide: decide,
        prefill: prefill,
        stopSequencesFor: stopSequencesFor,
        TEMPLATE_STOPS: TEMPLATE_STOPS
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfThinking = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
