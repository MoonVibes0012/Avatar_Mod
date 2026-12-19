/* ===== VTuber Forge — js/ai/loop_guard.js =====
 * PENGAMAN LOOP (pengulangan tak berujung).
 *
 * Model kecil yang kuantisasinya agresif (Q2/Q3) punya satu penyakit khas:
 * setelah beberapa ratus token ia masuk "orbit" dan mengulang n-gram yang sama
 * sampai `max_tokens` habis. Deteksinya murah (hanya n-gram, bukan model), dan
 * menghentikan lebih awal menghemat baterai + menjaga UI responsif.
 *
 * Tiga sinyal yang dipakai:
 *   1. n-gram berulang (default n=3, 4 kemunculan) — pola "saya akan / saya akan"
 *   2. baris identik berulang
 *   3. siklus ekor (tail) — potongan 12–48 karakter yang berulang 3×
 *
 * Saat terdeteksi, modul ini TIDAK membuang hasil: ia mengembalikan teks yang
 * sudah dipotong di titik aman, plus saran sampler (repetition_penalty naik,
 * presence_penalty aktif) untuk percobaan ulang.
 */
(function (g) {
    'use strict';

    var DEFAULTS = {
        n: 3,                 // panjang n-gram kata
        repeatLimit: 4,       // kemunculan sebelum dianggap loop
        minWords: 12,         // jangan menilai sebelum cukup teks
        tailMin: 12,          // panjang minimum siklus ekor
        tailMax: 48,
        tailRepeats: 3,
        lineRepeats: 3,
        windowWords: 240      // hanya periksa ekor sepanjang ini
    };

    function words(text) {
        return String(text || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
    }

    /**
     * @constructor
     * @param {object} [opts] override DEFAULTS
     */
    function LoopGuard(opts) {
        this.opts = Object.assign({}, DEFAULTS, opts || {});
        this.reset();
    }

    LoopGuard.prototype.reset = function () {
        this.buf = '';
        this.loop = false;
        this.reason = null;
        this.trips = 0;
        this.lastCheck = 0;
    };

    /**
     * Tambahkan potongan token; kembalikan true bila loop terdeteksi.
     * Pemeriksaan dilakukan maksimal setiap 16 karakter agar tidak boros CPU
     * saat streaming 60 token/detik.
     * @param {string} piece
     * @returns {boolean}
     */
    LoopGuard.prototype.push = function (piece) {
        if (this.loop) return true;
        this.buf += String(piece == null ? '' : piece);
        if (this.buf.length - this.lastCheck < 16) return false;
        this.lastCheck = this.buf.length;
        return this.check();
    };

    /** Periksa seluruh buffer sekarang (dipakai saat generasi selesai). */
    LoopGuard.prototype.check = function () {
        var hit = detect(this.buf, this.opts);
        if (hit) {
            this.loop = true;
            this.reason = hit;
            this.trips++;
            return true;
        }
        return false;
    };

    /**
     * Teks yang aman ditampilkan: bila loop, potong di awal pengulangan.
     * @returns {string}
     */
    LoopGuard.prototype.clean = function () {
        if (!this.loop || !this.reason) return this.buf;
        if (typeof this.reason.at === 'number' && this.reason.at > 0) {
            return this.buf.slice(0, this.reason.at).trimEnd();
        }
        return this.buf.trimEnd();
    };

    /** Saran sampler untuk percobaan ulang setelah loop. */
    LoopGuard.prototype.nextSampler = function (cfg) {
        var c = Object.assign({}, cfg || {});
        c.repeat_penalty = Math.min(1.6, Number(c.repeat_penalty || 1.1) + 0.15);
        c.frequency_penalty = Math.min(1.0, Number(c.frequency_penalty || 0) + 0.25);
        c.presence_penalty = Math.min(1.0, Number(c.presence_penalty || 0) + 0.2);
        c.temperature = Math.max(0.1, Number(c.temperature == null ? 0.7 : c.temperature) * 0.8);
        c.min_p = Number(c.min_p == null ? 0.05 : c.min_p);
        c.top_p = Math.min(0.95, Number(c.top_p == null ? 0.9 : c.top_p));
        return c;
    };

    // ---------------------------------------------------------------- deteksi

    /**
     * Deteksi loop pada teks apa adanya (tanpa state).
     * @param {string} text
     * @param {object} [opts]
     * @returns {{kind:string, at:number, detail:string}|null}
     */
    function detect(text, opts) {
        var o = Object.assign({}, DEFAULTS, opts || {});
        var s = String(text || '');
        var ws = words(s);
        // 0) Pengulangan n-gram KARAKTER — hanya untuk keluaran pendek (JSON tool
        // call). Teks panjang tetap dinilai oleh n-gram kata di bawah.
        // Kasus nyata: JSON pendek yang mengulang pasangan kunci-nilai
        //   {"type":"torus","type":"torus","type":"torus","type":"torus"}
        // hanya 1 "kata", jadi guard di bawah tidak pernah jalan.
        if (ws.length < o.minWords && s.length >= 24) {
            // 0a) Pasangan kunci-nilai JSON yang sama muncul ≥3×: pola loop yang
            // paling sering pada tool call model kecil. Dicek semantik, bukan
            // hanya kedekatan karakter, karena koma pemisah memutus kecocokan.
            var pairRe = /"([^"]{1,40})"\s*:\s*("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|null)/g;
            var counts = Object.create(null), pm;
            while ((pm = pairRe.exec(s))) {
                counts[pm[0]] = (counts[pm[0]] || 0) + 1;
                if (counts[pm[0]] >= 3) {
                    return { kind: 'repeat-field', at: pm.index, detail: pm[0].slice(0, 32) + ' muncul 3×' };
                }
            }
            // 3 kemunculan sudah cukup: JSON pendek biasanya berakhir tanpa koma
            // sehingga blok terakhir tidak identik dengan blok sebelumnya.
            var rep = /(.{8,40}?)\1{2,}/.exec(s);
            if (rep) {
                return { kind: 'char-ngram', at: rep.index, detail: '"' + rep[1].slice(0, 24) + '" diulang' };
            }
        }
        if (ws.length < o.minWords) return null;
        var from = Math.max(0, ws.length - o.windowWords);
        var win = ws.slice(from);

        // 1) n-gram berulang
        var seen = Object.create(null);
        for (var i = 0; i + o.n <= win.length; i++) {
            var key = win.slice(i, i + o.n).join(' ');
            seen[key] = (seen[key] || 0) + 1;
            if (seen[key] >= o.repeatLimit) {
                var at = indexOfWords(s, key, o.repeatLimit);
                return {
                    kind: 'ngram',
                    at: at,
                    detail: '"' + key + '" muncul ' + seen[key] + '×'
                };
            }
        }

        // 2) baris identik berulang
        var lines = s.split(/\n+/).map(function (l) { return l.trim(); }).filter(Boolean);
        var last = lines[lines.length - 1];
        if (last && last.length > 3) {
            var same = 1;
            for (var j = lines.length - 2; j >= 0 && lines[j] === last; j--) same++;
            if (same >= o.lineRepeats) {
                return { kind: 'line', at: s.lastIndexOf(last), detail: same + ' baris identik' };
            }
        }

        // 2b) pengulangan n-gram KARAKTER.
        // Kasus nyata: model JSON mengulang pasangan pendek
        //   {"type":"torus","type":"torus","type":"torus","type":"torus"}
        // Kalimat ini hanya 1 "kata", jadi cek kata di atas tidak pernah jalan.
        // 3) siklus ekor (karakter)
        for (var len = o.tailMin; len <= o.tailMax && len * o.tailRepeats <= s.length; len++) {
            var tail = s.slice(-len);
            var prev = s.slice(-len * 2, -len);
            var prev2 = s.slice(-len * 3, -len * 2);
            if (tail.trim().length >= o.tailMin && tail === prev && tail === prev2) {
                return { kind: 'tail', at: s.length - len * 2, detail: 'siklus ' + len + ' karakter' };
            }
        }
        // 2c) n-gram karakter pada teks PANJANG.
        // Sebelumnya cek karakter hanya jalan untuk keluaran pendek, sehingga
        // model yang mengulang penanda giliran dalam balasan panjang
        // ("|<|user> |<|user> |<|user> …") lolos. Diukur pada Qwen 1.5B:
        // 30+ ulangan sebelum terpotong max_tokens.
        var tailChunk = s.slice(-400);
        var repLong = /(.{8,40}?)\1{4,}/.exec(tailChunk);
        if (repLong) {
            return {
                kind: 'char-ngram', at: s.length - tailChunk.length + repLong.index,
                detail: '"' + repLong[1].slice(0, 24) + '" diulang ' + (repLong[0].length / repLong[1].length).toFixed(0) + '×'
            };
        }

        return null;
    }

    /** Posisi karakter awal kemunculan ke-`nth` sebuah frasa kata. */
    function indexOfWords(text, phrase, nth) {
        var re = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'gi');
        var count = 0, m;
        while ((m = re.exec(text)) !== null) {
            count++;
            if (count === nth - 1) return m.index; // potong sebelum pengulangan mulai
            if (m.index === re.lastIndex) re.lastIndex++;
        }
        return -1;
    }

    /**
     * Monitor streaming: bungkus LoopGuard agar bisa dipakai di dalam callback
     * token Rust/Kotlin (di mana kita perlu sinyal berhenti segera).
     */
    function monitor(opts) {
        var guard = new LoopGuard(opts);
        return {
            push: function (piece) { return guard.push(piece); },
            stop: function () { return guard.loop; },
            text: function () { return guard.clean(); },
            reason: function () { return guard.reason; },
            guard: guard
        };
    }

    // ------------------------------------------------------- LAPIS SEMANTIK
    /* Tiga lapis di atas semuanya menangkap pengulangan PERMUKAAN (karakter,
     * n-gram, baris). Model 1.5B–4B punya mode gagal lain: ia mengulang GAGASAN
     * yang sama dengan kata berbeda —
     *
     *   "Kotak biru akan dibuat di tengah scene."
     *   "Sebuah kotak berwarna biru akan dibuat di bagian tengah."
     *   "Kotak dengan warna biru akan dibuat di tengah-tengah scene."
     *
     * Tidak ada n-gram yang berulang cukup sering, jadi guard lama meloloskannya
     * dan token terus terbakar sampai max_tokens. Lapis ini membandingkan
     * kalimat secara makna: irisan kata isi (Jaccard) + urutan bigram (Dice).
     * Tanpa embedding, tanpa dependensi — cukup untuk mendeteksi parafrase. */

    var STOP = Object.create(null);
    ('yang dan di ke dari untuk dengan pada itu ini adalah akan sudah telah juga saja ' +
     'atau tapi karena agar bila jika saat ketika oleh dalam atas bawah sini sana ' +
     'the a an of to in on for with and or but is are was were be been will would ' +
     'it its this that these those as at by from into than then so if when while ' +
     'i you we they he she my your our their').split(/\s+/).forEach(function (w) {
        if (w) STOP[w] = 1;
    });

    function contentWords(sentence) {
        var ws = String(sentence || '').toLowerCase()
            .replace(/[^a-z0-9\u00c0-\u024f\s-]/g, ' ')
            .split(/[\s-]+/)
            .filter(function (w) { return w.length >= 3 && !STOP[w]; });
        return ws;
    }

    function jaccard(a, b) {
        if (!a.length || !b.length) return 0;
        var sa = Object.create(null), inter = 0;
        for (var i = 0; i < a.length; i++) sa[a[i]] = 1;
        var sb = Object.create(null);
        for (var j = 0; j < b.length; j++) {
            sb[b[j]] = 1;
            if (sa[b[j]]) inter++;
        }
        var union = Object.keys(sa).length + Object.keys(sb).length - inter;
        return union > 0 ? inter / union : 0;
    }

    function bigrams(ws) {
        var out = [];
        for (var i = 0; i + 1 < ws.length; i++) out.push(ws[i] + ' ' + ws[i + 1]);
        return out;
    }

    function dice(a, b) {
        var ba = bigrams(a), bb = bigrams(b);
        if (!ba.length || !bb.length) return jaccard(a, b);
        var counts = Object.create(null), hit = 0;
        for (var i = 0; i < ba.length; i++) counts[ba[i]] = (counts[ba[i]] || 0) + 1;
        for (var j = 0; j < bb.length; j++) {
            if (counts[bb[j]]) { hit++; counts[bb[j]]--; }
        }
        return (2 * hit) / (ba.length + bb.length);
    }

    /** Pecah teks jadi kalimat; penggabung baris pendek dianggap satu kalimat. */
    function sentences(text) {
        var raw = String(text || '').split(/(?:\n+|[.!?]+\s+)/);
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var t = raw[i].trim();
            if (t.length >= 12) out.push(t);
        }
        return out;
    }

    /** Kemiripan gabungan: 60% makna (Jaccard) + 40% urutan (Dice). */
    function similarity(a, b) {
        var wa = contentWords(a), wb = contentWords(b);
        if (wa.length < 3 || wb.length < 3) return 0;
        return 0.6 * jaccard(wa, wb) + 0.4 * dice(wa, wb);
    }

    /**
     * Deteksi pengulangan gagasan.
     * @param {string} text
     * @param {{threshold?:number, lookback?:number, minHits?:number}} [opts]
     * @returns {{kind:string, at:number, detail:string, score:number}|null}
     */
    function paraphraseLoop(text, opts) {
        var o = opts || {};
        // Daftar bernomor ("1. buat kotak… 2. warnai…") memang mirip secara
        // leksikal tapi bukan loop. Model tidak pernah memakai penomoran saat
        // mengulang gagasan, jadi ini penjaga yang aman.
        if (/^\s*(?:[-*•]|\d+[.)])\s/m.test(String(text || ''))) return null;
        // 0.55 dikalibrasi pada korpus uji: parafrase nyata 0.52–0.96,
        // kalimat berbeda topik ≤0.07. Marginnya lebar, jadi ambang rendah
        // tidak menimbulkan false positive.
        var thr = Number(o.threshold) > 0 ? Number(o.threshold) : 0.55;
        var lookback = Number(o.lookback) > 0 ? Number(o.lookback) : 6;
        var minHits = Number(o.minHits) > 0 ? Number(o.minHits) : 2;
        var list = sentences(text);
        if (list.length < 3) return null;
        var tail = list.slice(-lookback);
        var last = tail[tail.length - 1];
        var hits = 0, best = 0, at = -1;
        for (var i = 0; i < tail.length - 1; i++) {
            var sim = similarity(tail[i], last);
            if (sim > best) best = sim;
            if (sim >= thr) {
                hits++;
                if (at < 0) at = String(text).indexOf(tail[i]);
            }
        }
        if (hits >= minHits) {
            return {
                kind: 'paraphrase', at: at < 0 ? 0 : at, score: best,
                detail: hits + ' kalimat bermakna sama (mirip ' + Math.round(best * 100) + '%)'
            };
        }
        return null;
    }

    /**
     * Deteksi lengkap: lapis permukaan dulu (murah), lapis semantik hanya bila
     * teks cukup panjang. Urutan ini penting untuk latensi di HP.
     */
    function detectDeep(text, opts) {
        var o = Object.assign({}, DEFAULTS, opts || {});
        var surface = detect(text, o);
        if (surface) return surface;
        if (o.semantic === false) return null;
        var s = String(text || '');
        if (s.length < Number(o.semanticMinChars || 160)) return null;
        return paraphraseLoop(s, o);
    }

    var api = {
        LoopGuard: LoopGuard,
        detect: detect,
        detectDeep: detectDeep,
        paraphraseLoop: paraphraseLoop,
        similarity: similarity,
        contentWords: contentWords,
        monitor: monitor,
        DEFAULTS: DEFAULTS
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfLoopGuard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
