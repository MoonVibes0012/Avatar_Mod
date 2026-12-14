/* ===== VTuber Forge — js/animation/mixer.js =====
 * Animation Mixer: memutar beberapa clip sekaligus dengan bobot, cross-fade,
 * layer aditif, dan generator prosedural (idle/napas/sway).
 *
 * Kenapa dipisah dari character_driver.js: driver menggerakkan bone langsung
 * (satu pose), sedangkan mixer harus MENJUMLAHKAN banyak sumber gerak
 * (clip VRMA + idle + lip-sync + gestur) tanpa saling menimpa.
 *
 * Model data clip (JSON, bisa diekspor):
 *   { name, duration, loop, tracks: [
 *       { target: 'Kepala-1'|nodeId, channel: 'position'|'rotation'|'scale'|'morph',
 *         axis?: 'x'|'y'|'z', index?: 0..n,
 *         keys: [[time, value], ...] } ] }
 *
 * Semua sampling memakai interpolasi smoothstep sehingga tidak ada patahan
 * saat cross-fade. Mixer tidak pernah menyimpan undo (dipanggil tiap frame).
 */
(function (g) {
    'use strict';

    function now() {
        return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    }

    function smooth(t) {
        t = Math.max(0, Math.min(1, t));
        return t * t * (3 - 2 * t);
    }

    function lerp(a, b, t) { return a + (b - a) * t; }

    function Mixer(engine, opts) {
        opts = opts || {};
        this.engine = engine;
        this.clips = Object.create(null);
        this.actions = [];
        this.time = 0;
        this.enabled = true;
        this._last = now();
        this._applied = Object.create(null);
        this.frameCount = 0;
    }

    Mixer.prototype.addClip = function (name, clip) {
        if (!clip || !Array.isArray(clip.tracks)) throw new Error('clip tidak valid: ' + name);
        var c = {
            name: name,
            duration: Number(clip.duration) || 1,
            loop: clip.loop !== false,
            tracks: clip.tracks.map(function (t) {
                return {
                    target: t.target,
                    channel: t.channel || 'rotation',
                    axis: t.axis,
                    index: t.index,
                    keys: (t.keys || []).map(function (k) { return [Number(k[0]) || 0, Number(k[1]) || 0]; })
                };
            })
        };
        this.clips[name] = c;
        return c;
    };

    Mixer.prototype.list = function () {
        var self = this;
        return Object.keys(this.clips).map(function (k) {
            return { name: k, duration: self.clips[k].duration, tracks: self.clips[k].tracks.length, loop: self.clips[k].loop };
        });
    };

    Mixer.prototype.play = function (name, opts) {
        opts = opts || {};
        var clip = this.clips[name];
        if (!clip) throw new Error('clip tidak ditemukan: ' + name);
        var existing = this.actions.filter(function (a) { return a.name === name && !a.dead; })[0];
        var action = existing || { name: name };
        action.t = opts.from === undefined ? 0 : opts.from;
        action.speed = opts.speed === undefined ? 1 : opts.speed;
        action.loop = opts.loop === undefined ? clip.loop : !!opts.loop;
        action.targetWeight = opts.weight === undefined ? 1 : Math.max(0, opts.weight);
        action.weight = opts.fadeIn ? 0 : action.targetWeight;
        action.fadeIn = opts.fadeIn || 0;
        action.fadeElapsed = 0;
        action.dead = false;
        action.priority = opts.priority === undefined ? 0 : opts.priority;
        if (!existing) this.actions.push(action);
        return action;
    };

    /** Cross-fade: clip baru masuk sambil clip lama turun bobotnya. */
    Mixer.prototype.crossFade = function (name, duration, opts) {
        opts = opts || {};
        var dur = duration === undefined ? 0.35 : duration;
        this.actions.forEach(function (a) {
            if (a.name !== name && !a.dead && a.targetWeight > 0) {
                a.targetWeight = 0;
                a.fadeOut = dur;
                a.fadeElapsed = 0;
            }
        });
        return this.play(name, Object.assign({}, opts, { fadeIn: dur }));
    };

    Mixer.prototype.stop = function (name, fade) {
        var dur = fade === undefined ? 0.2 : fade;
        this.actions.forEach(function (a) {
            if (a.name === name) {
                a.targetWeight = 0;
                a.fadeIn = 0;
                a.fadeElapsed = 0;
                a.fadeOut = dur;
            }
        });
    };

    Mixer.prototype.stopAll = function () {
        this.actions.forEach(function (a) { a.dead = true; a.weight = 0; });
        this.actions = [];
    };

    Mixer.prototype.isPlaying = function (name) {
        return this.actions.some(function (a) { return a.name === name && !a.dead && a.weight > 0.001; });
    };

    Mixer.prototype.update = function (dt) {
        if (!this.enabled) return { applied: 0 };
        var t = now();
        if (dt === undefined) dt = Math.max(0, (t - this._last) / 1000);
        this._last = t;
        this.time += dt;
        this.frameCount++;

        // 1. majukan waktu + bobot tiap action
        var self0 = this;
        var live = [];
        this.actions.forEach(function (a) {
            a.t += dt * a.speed;
            var clip = self0.clips[a.name];
            if (!clip) { a.dead = true; return; }
            if (a.fadeIn > 0) {
                a.fadeElapsed += dt;
                a.weight = a.targetWeight * smooth(a.fadeElapsed / a.fadeIn);
                if (a.fadeElapsed >= a.fadeIn) { a.weight = a.targetWeight; a.fadeIn = 0; }
            } else if (a.fadeOut > 0) {
                a.fadeElapsed += dt;
                a.weight = a.targetWeight * (1 - smooth(a.fadeElapsed / a.fadeOut));
                if (a.fadeElapsed >= a.fadeOut) { a.dead = true; a.weight = 0; }
            } else {
                a.weight = a.targetWeight;
            }
            if (a.loop && clip.duration > 0) a.t = a.t % clip.duration;
            if (!a.loop && a.t >= clip.duration) { a.t = clip.duration; a.dead = true; }
            if (a.weight > 0.0005) live.push(a);
        });
        this.actions = this.actions.filter(function (a) { return !a.dead || a.weight > 0.0005; });

        // 2. kumpulkan nilai per (target, channel, axis/index)
        var acc = Object.create(null);
        var self = this;
        live.forEach(function (a) {
            var clip = self.clips[a.name];
            clip.tracks.forEach(function (tr) {
                var v = sampleTrack(tr, a.t, clip.duration);
                if (v === null) return;
                var key = tr.target + '|' + tr.channel + '|' + (tr.axis || '') + '|' + (tr.index === undefined ? '' : tr.index);
                var slot = acc[key] || (acc[key] = { target: tr.target, channel: tr.channel, axis: tr.axis, index: tr.index, sum: 0, w: 0 });
                slot.sum += v * a.weight;
                slot.w += a.weight;
            });
        });

        // 2b. layer prosedural (napas, sway, spring) dijumlahkan dengan bobot.
        if (this.procedural) {
            Object.keys(this.procedural).forEach(function (name) {
                var layer = self.procedural[name];
                if (!layer || !layer.weight) return;
                var values = null;
                try { values = layer.fn(self.time); } catch (e) { values = null; }
                if (!values) return;
                Object.keys(values).forEach(function (k) {
                    var parts = k.split('|');
                    var v = Number(values[k]);
                    if (!isFinite(v)) return;
                    var slot = acc[k] || (acc[k] = {
                        target: parts[0], channel: parts[1] || 'rotation',
                        axis: parts[1] === 'morph' ? undefined : parts[2],
                        index: parts[1] === 'morph' ? Number(parts[2] || 0) : undefined,
                        sum: 0, w: 0
                    });
                    slot.sum += v * layer.weight;
                    slot.w += layer.weight;
                });
            });
        }

        // 3. terapkan ke scene (tanpa undo)
        var applied = 0;
        var scene = this.engine && this.engine.scene;
        if (!scene) return { applied: 0 };
        scene.withSilent(function () {
            Object.keys(acc).forEach(function (k) {
                var slot = acc[k];
                if (slot.w <= 0) return;
                var value = slot.sum / slot.w;
                var node = scene.get(slot.target);
                if (!node) return;
                if (slot.channel === 'morph') {
                    if (!node.morph) node.morph = { names: [], weights: [] };
                    var idx = slot.index;
                    if (idx === undefined && slot.axis) {
                        idx = node.morph.names.indexOf(slot.axis);
                        if (idx === -1) { node.morph.names.push(slot.axis); idx = node.morph.names.length - 1; }
                    }
                    idx = idx === undefined ? 0 : idx;
                    while (node.morph.weights.length <= idx) node.morph.weights.push(0);
                    node.morph.weights[idx] = value;
                } else {
                    var tr2 = node.transform[slot.channel];
                    if (!tr2) return;
                    var ax = slot.axis === undefined ? 0 : 'xyz'.indexOf(String(slot.axis).toLowerCase());
                    if (ax < 0) ax = 0;
                    tr2[ax] = value;
                }
                applied++;
            });
            // Pantulkan ke GPU satu kali per node yang berubah.
            Object.keys(acc).forEach(function (k) {
                var node = scene.get(acc[k].target);
                if (node && self.engine.adapter && self.engine.adapter.onNodeUpdated) {
                    self.engine.adapter.onNodeUpdated(node, null, scene.doc);
                }
            });
        });
        return { applied: applied, actions: live.length };
    };

    function sampleTrack(track, t, duration) {
        var keys = track.keys;
        if (!keys || keys.length === 0) return null;
        if (keys.length === 1) return keys[0][1];
        var clamped = duration > 0 ? Math.max(0, t || 0) : 0;
        if (clamped <= keys[0][0]) return keys[0][1];
        for (var i = 1; i < keys.length; i++) {
            if (clamped <= keys[i][0]) {
                var t0 = keys[i - 1][0], t1 = keys[i][0];
                var f = t1 > t0 ? smooth((clamped - t0) / (t1 - t0)) : 1;
                return lerp(keys[i - 1][1], keys[i][1], f);
            }
        }
        return keys[keys.length - 1][1];
    }

    // ------------------------------------------------------------- procedural

    /**
     * Layer prosedural: generator dipanggil tiap frame dengan (time) dan
     * mengembalikan object { 'Node|rotation|x': value }. Nilainya ditambahkan
     * ke hasil clip dengan bobot. Contoh: napas, idle sway, spring wobble.
     */
    Mixer.prototype.addProceduralLayer = function (name, fn, weight) {
        this.procedural = this.procedural || Object.create(null);
        this.procedural[name] = { fn: fn, weight: weight === undefined ? 1 : weight };
        return this;
    };

    Mixer.prototype.removeProceduralLayer = function (name) {
        if (this.procedural) delete this.procedural[name];
    };

    // ---------------------------------------------------------------- presets

    /** Clip napas sederhana untuk node badan/kepala. */
    Mixer.proceduralBreath = function (target, opts) {
        opts = opts || {};
        var amp = opts.amp === undefined ? 1.5 : opts.amp;
        var period = opts.period === undefined ? 3.6 : opts.period;
        return function (t) {
            var s = Math.sin((t / period) * Math.PI * 2);
            var out = {};
            out[target + '|scale|x'] = 1 + s * amp * 0.004;
            out[target + '|scale|y'] = 1 + s * amp * 0.006;
            out[target + '|rotation|x'] = s * amp * 0.35;
            return out;
        };
    };

    Mixer.proceduralSway = function (target, opts) {
        opts = opts || {};
        var amp = opts.amp === undefined ? 2 : opts.amp;
        return function (t) {
            var out = {};
            out[target + '|rotation|y'] = Math.sin(t * 0.7) * amp;
            out[target + '|rotation|z'] = Math.sin(t * 0.53 + 1.1) * amp * 0.4;
            return out;
        };
    };

    var api = {
        Mixer: Mixer,
        create: function (engine, opts) { return new Mixer(engine, opts); },
        smooth: smooth,
        sampleTrack: sampleTrack
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfAnimation = g.VtfAnimation || {}, g.VtfAnimation.Mixer = Mixer, g.VtfAnimation.createMixer = api.create;
})(typeof globalThis !== 'undefined' ? globalThis : this);
