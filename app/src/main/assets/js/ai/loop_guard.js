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

    var api = {
        LoopGuard: LoopGuard,
        detect: detect,
        monitor: monitor,
        DEFAULTS: DEFAULTS
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfLoopGuard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
