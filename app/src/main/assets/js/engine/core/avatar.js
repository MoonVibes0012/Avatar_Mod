/* ===== VTuber Forge — tools/vtf-engine/src/avatar.js =====
 * Avatar & ekspresi.
 *
 * Bug fix #5: avatar dasar dibuat di bawah grup root TAK TERLIHAT
 * (`VtfAvatarRoot`, group tanpa render). Tanpa grup ini, animasi spin/pulse
 * yang bekerja pada entitas terpilih tidak bisa memutar seluruh avatar sekaligus
 * dan justru menimpa transform bagian tubuh.
 *
 * Bug fix #8: pencarian morph target dilakukan ke SELURUH scene (semua node yang
 * punya morph/blendshape), bukan hanya objek terpilih. Slot yang tidak ada
 * dilaporkan jujur di `missing`, bukan diam-diam gagal.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;
    var Schema = isNode ? require('./schema.js') : g.VtfEngineCore.schema;

    // channel -> pola nama morph (ARKit, VRM, Mixamo, dan variasi umum)
    var PRESETS = {
        neutral: {},
        blink: { eyeBlinkLeft: 1, eyeBlinkRight: 1 },
        happy: { mouthSmile: 0.8, cheekSquint: 0.45, browUp: 0.15 },
        smile: { mouthSmile: 0.7, cheekSquint: 0.3 },
        laugh: { mouthSmile: 0.95, jawOpen: 0.35, eyeSquint: 0.55 },
        sad: { mouthFrown: 0.7, browInnerUp: 0.55, eyeSquint: 0.2 },
        angry: { browDown: 0.85, mouthFrown: 0.45 },
        surprised: { jawOpen: 0.6, browUp: 0.8, eyeWide: 0.7 },
        shock: { jawOpen: 0.9, eyeWide: 0.95, browUp: 0.9 },
        wink: { eyeBlinkLeft: 1 },
        cool: { mouthSmile: 0.45, browDown: 0.2, eyeSquint: 0.35 },
        love: { mouthSmile: 0.55, cheekSquint: 0.5, eyeWide: 0.15 }
    };

    // setiap channel: [regex, bobot tambahan]
    var CHANNELS = {
        eyeBlinkLeft: [/blink.*l(eft)?\b/i, /^blink_l$/i, /eye[_-]?blink[_-]?l/i, /blinkleft/i],
        eyeBlinkRight: [/blink.*r(ight)?\b/i, /^blink_r$/i, /eye[_-]?blink[_-]?r/i, /blinkright/i],
        eyeBlink: [/blink/i, /eye[_-]?close/i],
        mouthSmile: [/smile/i, /mouth[_-]?happy/i, /\bjoy\b/i],
        mouthFrown: [/frown/i, /sad/i, /mouth[_-]?down/i],
        jawOpen: [/jaw.*open/i, /mouth.*open/i, /\bA\b/, /mouth_a/i, /viseme_aa/i],
        browUp: [/brow.*up/i, /surpris/i, /eyebrow[_-]?raise/i],
        browDown: [/brow.*down/i, /angry/i, /frown.*brow/i],
        browInnerUp: [/brow.*inner/i, /sad.*brow/i],
        eyeWide: [/eye.*wide/i, /surpris/i, /shock/i],
        eyeSquint: [/squint/i, /eye.*narrow/i],
        cheekSquint: [/cheek/i, /mouth.*smile[_-]?l/i],
        mouthOpenWide: [/mouth.*wide/i]
    };

    function AvatarSystem(engine) {
        this.engine = engine;
        this.adapter = engine.adapter;
    }

    // ------------------------------------------------------------------ dasar

    /**
     * Avatar dasar: root grup tak terlihat + bagian tubuh.
     * Semua bagian menjadi child dari root sehingga transform root memutar
     * seluruh karakter (dipakai spin/pulse/wobble).
     */
    AvatarSystem.prototype.createBase = function (opts) {
        opts = opts || {};
        var scene = this.engine.scene;
        var prefix = opts.name || 'Avatar';
        var parts = [];
        var root;

        var ops = [];
        ops.push({
            op: 'create',
            spec: {
                name: prefix + 'Root',
                type: 'group',
                tags: ['avatar', 'avatar-root'],
                flags: { isAvatarRoot: true },
                position: opts.position || [0, 0, 0]
            }
        });

        var layout = [
            { name: 'Body', kind: 'capsule', params: { radius: 0.32, height: 0.78, segments: 20, rings: 10 }, position: [0, 1.0, 0], scale: [1, 1, 0.62], color: [0.28, 0.32, 0.45] },
            { name: 'Head', kind: 'sphere', params: { radius: 0.26, segments: 24, rings: 16 }, position: [0, 1.62, 0], color: [0.94, 0.80, 0.72] },
            { name: 'Hair', kind: 'sphere', params: { radius: 0.275, segments: 20, rings: 14 }, position: [0, 1.68, -0.03], scale: [1, 0.95, 1.02], color: [0.16, 0.14, 0.20] },
            { name: 'EyeL', kind: 'sphere', params: { radius: 0.05, segments: 14, rings: 10 }, position: [-0.085, 1.63, 0.225], scale: [1, 1.25, 0.6], color: [0.06, 0.07, 0.12] },
            { name: 'EyeR', kind: 'sphere', params: { radius: 0.05, segments: 14, rings: 10 }, position: [0.085, 1.63, 0.225], scale: [1, 1.25, 0.6], color: [0.06, 0.07, 0.12] },
            { name: 'Mouth', kind: 'roundedBox', params: { width: 0.09, height: 0.02, depth: 0.02, radius: 0.01, segments: 2 }, position: [0, 1.53, 0.235], color: [0.62, 0.28, 0.32] },
            { name: 'ArmL', kind: 'capsule', params: { radius: 0.075, height: 0.52, segments: 14, rings: 8 }, position: [-0.40, 1.18, 0], rotation: [0, 0, 14], color: [0.94, 0.80, 0.72] },
            { name: 'ArmR', kind: 'capsule', params: { radius: 0.075, height: 0.52, segments: 14, rings: 8 }, position: [0.40, 1.18, 0], rotation: [0, 0, -14], color: [0.94, 0.80, 0.72] },
            { name: 'LegL', kind: 'capsule', params: { radius: 0.095, height: 0.6, segments: 14, rings: 8 }, position: [-0.14, 0.32, 0], color: [0.20, 0.22, 0.30] },
            { name: 'LegR', kind: 'capsule', params: { radius: 0.095, height: 0.6, segments: 14, rings: 8 }, position: [0.14, 0.32, 0], color: [0.20, 0.22, 0.30] }
        ];

        layout.forEach(function (part) {
            ops.push({
                op: 'create',
                spec: {
                    name: prefix + part.name,
                    geometry: { kind: part.kind, params: part.params },
                    position: part.position,
                    rotation: part.rotation || [0, 0, 0],
                    scale: part.scale || [1, 1, 1],
                    color: part.color,
                    tags: ['avatar', 'avatar-part'],
                    // Blendshape dasar yang dipakai lip-sync & ekspresi.
                    // Lima viseme vokal + kedip + senyum + alis + sipit.
                    morphNames: ['Blink_L', 'Blink_R', 'Mouth_A', 'Mouth_I', 'Mouth_U',
                                 'Mouth_E', 'Mouth_O', 'Smile', 'Brow_Up', 'Squint']
                }
            });
        });

        var results = scene.batch(ops, { label: 'avatar.create' });
        root = results[0];
        // reparent semua bagian ke root (batch kedua supaya tetap 2 entri undo maksimal)
        var rootId = root.id;
        var children = results.slice(1);
        children.forEach(function (child) {
            var node = scene.get(child.id);
            node.parent = rootId;
        });
        if (this.adapter) {
            children.forEach(function (child) {
                var node = scene.get(child.id);
                if (this.adapter.onNodeReparented) this.adapter.onNodeReparented(node, scene.doc);
            }, this);
        }
        scene.recordUndo('avatar.reparent');
        parts = children.map(function (c) { return scene.get(c.id).name; });

        if (opts.select !== false) scene.select(rootId);

        return {
            root: rootId,
            rootName: root.name,
            parts: parts,
            count: parts.length + 1,
            note: 'Root tak terlihat: spin/pulse/wobble memutar seluruh avatar tanpa menimpa transform bagian.'
        };
    };

    // ------------------------------------------------------------- ekspresi

    AvatarSystem.prototype.presets = function () {
        return Object.keys(PRESETS);
    };

    AvatarSystem.prototype.channels = function () {
        return Object.keys(CHANNELS);
    };

    /**
     * Terapkan ekspresi ke SELURUH node dengan morph di scene.
     * opts: { preset, intensity=1, target?, reset? }
     */
    AvatarSystem.prototype.expression = function (opts) {
        opts = opts || {};
        var scene = this.engine.scene;
        var presetName = String(opts.preset || opts.name || 'neutral').toLowerCase();
        var intensity = isFinite(Number(opts.intensity)) ? Math.max(0, Math.min(2, Number(opts.intensity))) : 1;

        var report = {
            preset: presetName,
            intensity: intensity,
            applied: 0,
            nodes: [],
            channels: {},
            missing: [],
            skippedNoMorph: 0
        };

        if (!PRESETS[presetName]) {
            // izinkan ekspresi kustom: { mouthSmile: 0.4 }
            if (opts.values && typeof opts.values === 'object') {
                PRESETS[presetName] = opts.values;
            } else {
                throw new Error('Ekspresi tidak dikenal: ' + presetName + ' (tersedia: ' + Object.keys(PRESETS).join(', ') + ')');
            }
        }

        var targetWeights = opts.reset ? {} : PRESETS[presetName];
        var targets = scene.doc.nodes.filter(function (n) {
            if (n.morph && n.morph.names && n.morph.names.length) return true;
            return false;
        });
        if (opts.target) {
            var only = scene.get(opts.target);
            targets = only ? [only] : [];
        }

        var self = this;
        targets.forEach(function (node) {
            var names = node.morph.names;
            var weights = node.morph.weights.slice();
            while (weights.length < names.length) weights.push(0);
            // reset dulu supaya ekspresi tidak menumpuk
            for (var i = 0; i < weights.length; i++) weights[i] = 0;

            var touched = 0;
            Object.keys(targetWeights).forEach(function (channel) {
                var patterns = CHANNELS[channel] || [new RegExp(channel, 'i')];
                var value = targetWeights[channel] * intensity;
                var hit = false;
                names.forEach(function (nm, idx) {
                    if (hit) return;
                    var match = patterns.some(function (re) { return re.test(nm); });
                    if (match) {
                        weights[idx] = Math.max(weights[idx], Math.min(1, value));
                        hit = true;
                        touched++;
                        report.channels[channel] = true;
                    }
                });
                if (!hit && value > 0) {
                    if (report.missing.indexOf(channel) === -1) report.missing.push(channel);
                }
            });

            node.morph.weights = weights;
            if (touched > 0) {
                report.applied++;
                report.nodes.push(node.name);
            } else {
                report.skippedNoMorph++;
            }
            if (self.adapter && self.adapter.onMorphChanged) {
                self.adapter.onMorphChanged(node, names, weights);
            }
        });

        if (targets.length === 0) {
            report.warning = 'Tidak ada node dengan morph/blendshape di scene. Import model VRM/GLB atau pakai "Buat Shape Wajah" di Morph Lab.';
        }

        scene.emit('expression', report);
        scene.recordUndo('expression:' + presetName);
        return report;
    };

    AvatarSystem.prototype.setMorph = function (opts) {
        opts = opts || {};
        var node = this.engine.scene.get(opts.target);
        if (!node) throw new Error('Node tidak ditemukan: ' + opts.target);
        var names = node.morph.names;
        var idx = names.indexOf(opts.name);
        if (idx === -1) throw new Error('Morph "' + opts.name + '" tidak ada. Tersedia: ' + names.join(', '));
        while (node.morph.weights.length <= idx) node.morph.weights.push(0);
        node.morph.weights[idx] = Math.max(0, Math.min(1, Number(opts.value) || 0));
        if (this.adapter && this.adapter.onMorphChanged) {
            this.adapter.onMorphChanged(node, node.morph.names, node.morph.weights);
        }
        this.engine.scene.recordUndo('morph.set');
        return { node: node.name, morph: opts.name, value: node.morph.weights[idx] };
    };

    if (isNode) module.exports = { AvatarSystem: AvatarSystem, PRESETS: PRESETS };
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.AvatarSystem = AvatarSystem;
        g.VtfEngineCore.PRESETS = PRESETS;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
