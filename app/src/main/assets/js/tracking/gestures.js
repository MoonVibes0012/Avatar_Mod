/* ===== VTuber Forge — js/tracking/gestures.js =====
 * Pengenal gestur ringan (tanpa model tambahan) dari data tracking yang sudah
 * ada: sudut kepala, blendshape wajah, dan posisi tangan.
 *
 * Prinsip: semua detektor memakai jendela waktu pendek dan histeresis, sehingga
 * satu gerakan tidak memicu puluhan event. Setiap gestur punya cooldown.
 *
 *   VtfGestures.push({t, head:{x,y,z}, yaw, pitch, mouth, blinkL, blinkR,
 *                     smile, brow, hand:{x,y,open}})  -> [event]
 *   VtfGestures.on(fn)  // fn({name, at, confidence})
 *
 * Gestur: nod, shake, wave, talk, wink, smile, brow_up, thumbs_up, hand_up.
 * Semua fungsi murni; aman diuji di Node tanpa kamera.
 */
(function (g) {
    'use strict';

    var WINDOW_MS = 1600;
    var COOLDOWN_MS = 900;
    var MAX_FRAMES = 120;

    function Recognizer(opts) {
        opts = opts || {};
        this.frames = [];
        this.listeners = [];
        this.lastFire = Object.create(null);
        this.cooldown = opts.cooldown === undefined ? COOLDOWN_MS : opts.cooldown;
        this.windowMs = opts.window === undefined ? WINDOW_MS : opts.window;
        this.counts = Object.create(null);
    }

    Recognizer.prototype.on = function (fn) {
        this.listeners.push(fn);
        var self = this;
        return function () { self.listeners = self.listeners.filter(function (f) { return f !== fn; }); };
    };

    Recognizer.prototype.reset = function () {
        this.frames = [];
        this.lastFire = Object.create(null);
    };

    Recognizer.prototype.push = function (frame) {
        if (!frame) return [];
        var f = {
            t: isFinite(frame.t) ? frame.t : Date.now(),
            head: frame.head || { x: 0, y: 0, z: 0 },
            mouth: clamp01(frame.mouth),
            blinkL: clamp01(frame.blinkL === undefined ? frame.blink : frame.blinkL),
            blinkR: clamp01(frame.blinkR === undefined ? frame.blink : frame.blinkR),
            smile: clamp01(frame.smile),
            brow: clamp01(frame.brow),
            hand: frame.hand || null
        };
        this.frames.push(f);
        if (this.frames.length > MAX_FRAMES) this.frames.shift();
        var cutoff = f.t - this.windowMs;
        while (this.frames.length && this.frames[0].t < cutoff && this.frames.length > 12) this.frames.shift();

        var events = [];
        var self = this;
        this._detectors().forEach(function (d) {
            var hit = null;
            try { hit = d.fn(self.frames); } catch (e) { hit = null; }
            if (!hit) return;
            var last = self.lastFire[d.name] || 0;
            if (f.t - last < self.cooldown) return;
            self.lastFire[d.name] = f.t;
            self.counts[d.name] = (self.counts[d.name] || 0) + 1;
            var ev = { name: d.name, at: f.t, confidence: hit.confidence === undefined ? 0.8 : hit.confidence };
            events.push(ev);
            self.listeners.forEach(function (fn) {
                try { fn(ev); } catch (e) {}
            });
        });
        return events;
    };

    Recognizer.prototype._detectors = function () {
        return [
            { name: 'nod', fn: detectNod },
            { name: 'shake', fn: detectShake },
            { name: 'wave', fn: detectWave },
            { name: 'talk', fn: detectTalk },
            { name: 'wink', fn: detectWink },
            { name: 'smile', fn: detectSmile },
            { name: 'brow_up', fn: detectBrow },
            { name: 'thumbs_up', fn: detectThumbsUp },
            { name: 'hand_up', fn: detectHandUp }
        ];
    };

    Recognizer.prototype.stats = function () {
        return { frames: this.frames.length, counts: Object.assign({}, this.counts) };
    };

    // ------------------------------------------------------------- detectors

    function turningPoints(values, minDelta) {
        var turns = 0;
        var dir = 0;
        var ext = values[0];
        for (var i = 1; i < values.length; i++) {
            var d = values[i] - ext;
            if (Math.abs(d) < minDelta) continue;
            var nd = d > 0 ? 1 : -1;
            if (dir && nd !== dir) turns++;
            dir = nd;
            ext = values[i];
        }
        return turns;
    }

    function detectNod(frames) {
        if (frames.length < 10) return null;
        var pitch = frames.map(function (f) { return f.head.x; });
        var amp = Math.max.apply(null, pitch) - Math.min.apply(null, pitch);
        var turns = turningPoints(pitch, 2.5);
        if (amp > 7 && turns >= 2) return { confidence: Math.min(1, amp / 20) };
        return null;
    }

    function detectShake(frames) {
        if (frames.length < 10) return null;
        var yaw = frames.map(function (f) { return f.head.y; });
        var amp = Math.max.apply(null, yaw) - Math.min.apply(null, yaw);
        var turns = turningPoints(yaw, 4);
        if (amp > 12 && turns >= 2) return { confidence: Math.min(1, amp / 30) };
        return null;
    }

    function detectWave(frames) {
        var hands = frames.filter(function (f) { return f.hand; });
        if (hands.length < 12) return null;
        var xs = hands.map(function (f) { return f.hand.x; });
        var amp = Math.max.apply(null, xs) - Math.min.apply(null, xs);
        var open = hands.reduce(function (a, f) { return a + (f.hand.open || 0); }, 0) / hands.length;
        var turns = turningPoints(xs, 0.05);
        if (amp > 0.10 && turns >= 3 && open > 0.4) return { confidence: Math.min(1, amp * 3) };
        return null;
    }

    function detectTalk(frames) {
        if (frames.length < 14) return null;
        var vals = frames.map(function (f) { return f.mouth; });
        var mean = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
        var varr = vals.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / vals.length;
        var crossings = 0;
        for (var i = 1; i < vals.length; i++) {
            if ((vals[i - 1] < mean) !== (vals[i] < mean)) crossings++;
        }
        if (mean > 0.10 && crossings >= 5 && varr > 0.004) return { confidence: Math.min(1, crossings / 12) };
        return null;
    }

    function detectWink(frames) {
        if (frames.length < 4) return null;
        var last = frames.slice(-4);
        var ok = last.every(function (f) { return f.blinkL > 0.55 && f.blinkR < 0.25; }) ||
                 last.every(function (f) { return f.blinkR > 0.55 && f.blinkL < 0.25; });
        return ok ? { confidence: 0.9 } : null;
    }

    function detectSmile(frames) {
        if (frames.length < 8) return null;
        var last = frames.slice(-8);
        var ok = last.every(function (f) { return f.smile > 0.45; });
        return ok ? { confidence: 0.75 } : null;
    }

    function detectBrow(frames) {
        if (frames.length < 6) return null;
        var last = frames.slice(-6);
        var ok = last.every(function (f) { return f.brow > 0.5; });
        return ok ? { confidence: 0.7 } : null;
    }

    function detectThumbsUp(frames) {
        var hands = frames.filter(function (f) { return f.hand; });
        if (hands.length < 8) return null;
        var last = hands.slice(-8);
        var ok = last.every(function (f) { return (f.hand.open || 0) < 0.35 && f.hand.y < 0.55; });
        return ok ? { confidence: 0.65 } : null;
    }

    function detectHandUp(frames) {
        var hands = frames.filter(function (f) { return f.hand; });
        if (hands.length < 6) return null;
        var last = hands.slice(-6);
        var ok = last.every(function (f) { return f.hand.y < 0.3; });
        return ok ? { confidence: 0.6 } : null;
    }

    function clamp01(v) {
        var n = Number(v);
        if (!isFinite(n)) return 0;
        return Math.max(0, Math.min(1, n));
    }

    var api = {
        Recognizer: Recognizer,
        create: function (opts) { return new Recognizer(opts); },
        GESTURES: ['nod', 'shake', 'wave', 'talk', 'wink', 'smile', 'brow_up', 'thumbs_up', 'hand_up']
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfGestures = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
