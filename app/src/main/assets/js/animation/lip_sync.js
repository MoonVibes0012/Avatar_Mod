/* ===== VTuber Forge — js/animation/lip_sync.js =====
 * Lip-sync dua mode, 100% offline dan deterministik:
 *
 *   1. TEXT  — teks diubah menjadi urutan viseme (bukan fonem penuh), lalu
 *      dimainkan dengan durasi per suku kata. Cukup untuk pengumuman/stream.
 *   2. AUDIO — level RMS mikrofon (dari AnalyserNode) → bukaan mulut dengan
 *      attack/release supaya tidak "bergetar" saat hening.
 *
 * Keluaran selalu dua angka 0..1: `open` (bukaan mulut) dan `wide` (lebar,
 * untuk viseme I/E). Pemetaan ke blendshape dilakukan lewat nama yang umum
 * dipakai VRM/ARKit: aa, ih, ou, ee, oh, Mouth A.
 */
(function (g) {
    'use strict';

    // Vokal → [open, wide, durasi relatif]
    var VOWELS = {
        a: [1.0, 0.15, 1.0],
        i: [0.35, 0.65, 0.8],
        u: [0.42, 0.0, 0.9],
        e: [0.62, 0.45, 0.9],
        o: [0.82, 0.12, 1.0],
        é: [0.6, 0.4, 0.9],
        ai: [0.9, 0.3, 1.1],
        au: [0.85, 0.05, 1.1],
        oi: [0.6, 0.3, 1.05]
    };

    // Konsonan bibir menutup sebentar sebelum vokal berikutnya.
    var BILABIAL = /[mbp]/;
    var FRICATIVE = /[szfvx]/;

    function visemes(text) {
        var s = String(text || '').toLowerCase().replace(/[^a-z\u00e0-\u00ff\s]/g, ' ');
        var out = [];
        var words = s.split(/\s+/).filter(Boolean);
        words.forEach(function (w, wi) {
            var i = 0;
            while (i < w.length) {
                var ch = w[i];
                var pair = w.substr(i, 2);
                if (VOWELS[pair] && /[aeiou]/.test(ch)) {
                    pushVowel(out, pair);
                    i += 2;
                    continue;
                }
                if (VOWELS[ch]) {
                    pushVowel(out, ch);
                    i++;
                    continue;
                }
                if (BILABIAL.test(ch)) {
                    out.push({ v: 'm', open: 0.03, wide: 0, dur: 0.055 });
                } else if (FRICATIVE.test(ch)) {
                    out.push({ v: ch, open: 0.18, wide: 0.35, dur: 0.05 });
                }
                i++;
            }
            if (wi < words.length - 1) out.push({ v: ' ', open: 0.02, wide: 0.1, dur: 0.11 });
        });
        return out;
    }

    function pushVowel(out, key) {
        var spec = VOWELS[key] || VOWELS.a;
        out.push({ v: key, open: spec[0], wide: spec[1], dur: 0.085 * spec[2] });
    }

    function LipSync(opts) {
        opts = opts || {};
        this.mode = 'text';
        this.queue = [];
        this.index = 0;
        this.elapsed = 0;
        this.open = 0;
        this.wide = 0;
        this.attack = opts.attack === undefined ? 0.55 : opts.attack;
        this.release = opts.release === undefined ? 0.22 : opts.release;
        this.level = 0;
        this.speed = opts.speed === undefined ? 1 : opts.speed;
        this.engine = opts.engine || null;
        this.target = opts.target || null;
        this.listeners = [];
    }

    LipSync.prototype.speak = function (text, opts) {
        opts = opts || {};
        this.mode = 'text';
        this.queue = visemes(text);
        this.index = 0;
        this.elapsed = 0;
        this.speed = opts.speed === undefined ? this.speed : opts.speed;
        if (opts.target) this.target = opts.target;
        this.total = this.queue.reduce(function (a, v) { return a + v.dur; }, 0);
        this._emit({ type: 'speak', visemes: this.queue.length, seconds: Number(this.total.toFixed(2)) });
        return { visemes: this.queue.length, seconds: Number((this.total / this.speed).toFixed(2)) };
    };

    LipSync.prototype.stop = function () {
        this.queue = [];
        this.index = 0;
        this.elapsed = 0;
        this.open = 0;
        this.wide = 0;
        this.level = 0;
        this._emit({ type: 'stop' });
    };

    /** Mode mikrofon: panggil tiap frame dengan RMS 0..1. */
    LipSync.prototype.setLevel = function (rms) {
        this.mode = 'audio';
        var v = Number(rms);
        if (!isFinite(v)) v = 0;
        this.level = Math.max(0, Math.min(1, v));
    };

    /** Mode audio: kalibrasi noise floor supaya hening benar-benar menutup mulut. */
    LipSync.prototype.calibrate = function (floor) {
        this.noiseFloor = Math.max(0, Math.min(0.2, Number(floor) || 0));
    };

    LipSync.prototype.update = function (dt) {
        dt = Math.max(0, Math.min(0.1, dt === undefined ? 0.016 : dt));
        var targetOpen = 0;
        var targetWide = 0;
        if (this.mode === 'audio') {
            var floor = this.noiseFloor === undefined ? 0.02 : this.noiseFloor;
            var lv = Math.max(0, this.level - floor) / Math.max(0.05, 1 - floor);
            targetOpen = Math.min(1, lv * 1.35);
            targetWide = 0.15;
        } else if (this.queue.length && this.index < this.queue.length) {
            var cur = this.queue[this.index];
            this.elapsed += dt * this.speed;
            targetOpen = cur.open;
            targetWide = cur.wide;
            if (this.elapsed >= cur.dur) {
                this.elapsed -= cur.dur;
                this.index++;
            }
        }
        var k = targetOpen > this.open ? this.attack : this.release;
        this.open += (targetOpen - this.open) * Math.max(0.02, Math.min(1, k * (dt * 60)));
        this.wide += (targetWide - this.wide) * Math.max(0.02, Math.min(1, 0.4 * (dt * 60)));
        if (this.open < 0.002) this.open = 0;
        return { open: this.open, wide: this.wide, done: this.done() };
    };

    LipSync.prototype.done = function () {
        return this.mode === 'audio' ? false : this.index >= this.queue.length;
    };

    /** Tulis hasil ke morph target avatar (nama aa/ih/ou/ee/oh). */
    LipSync.prototype.apply = function (engine, nodeName) {
        var eng = engine || this.engine;
        if (!eng || !eng.scene) return { applied: false };
        var node = eng.scene.get(nodeName || this.target) || null;
        if (!node) {
            // fallback: cari node dengan morph bernama aa/Mouth A
            node = eng.scene.list().filter(function (n) {
                return n.morph && n.morph.names && n.morph.names.some(function (nm) {
                    return /^(aa|mouth ?a|jawopen)$/i.test(nm);
                });
            })[0] || null;
        }
        if (!node) return { applied: false };
        var names = (node.morph && node.morph.names) || [];
        var weights = (node.morph && node.morph.weights) || [];
        function set(re, v) {
            for (var i = 0; i < names.length; i++) {
                if (re.test(names[i])) { weights[i] = v; return true; }
            }
            return false;
        }
        var o = this.open, w = this.wide;
        set(/^aa$|mouth ?a|jawopen/i, o);
        set(/^ih$|mouth ?i/i, Math.max(0, o * 0.45 * w * 2));
        set(/^ou$|mouth ?u/i, Math.max(0, o * 0.35));
        set(/^ee$|mouth ?e/i, Math.max(0, o * 0.25));
        set(/^oh$|mouth ?o/i, Math.max(0, o * 0.55));
        if (node.morph) node.morph.weights = weights;
        if (eng.adapter && eng.adapter.onMorphChanged) eng.adapter.onMorphChanged(node, names, weights);
        return { applied: true, node: node.name, open: Number(o.toFixed(3)) };
    };

    LipSync.prototype.on = function (fn) {
        this.listeners.push(fn);
        var self = this;
        return function () { self.listeners = self.listeners.filter(function (f) { return f !== fn; }); };
    };

    LipSync.prototype._emit = function (ev) {
        this.listeners.forEach(function (fn) { try { fn(ev); } catch (e) {} });
    };

    var api = {
        LipSync: LipSync,
        visemes: visemes,
        create: function (opts) { return new LipSync(opts); },
        VOWELS: VOWELS
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfLipSync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
