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
        ThinkingStream: ThinkingStream
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfThinking = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
