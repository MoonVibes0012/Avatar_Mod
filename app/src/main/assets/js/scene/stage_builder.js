/* ===== VTuber Forge — js/scene/stage_builder.js =====
 * Stage Builder: panggung siap pakai yang dibangun 100% dari primitif engine.
 *
 * Semua objek diberi tag `stage` sehingga bisa dihapus sekaligus tanpa
 * mengganggu avatar. Preset:
 *   studio   — lantai + cyclorama melengkung + podium + ring aksen
 *   void     — hanya lantai gelap dengan grid ringan
 *   room     — ruangan 4 dinding rendah + meja
 *   concert  — panggung tinggi + dua tiang + ring besar di belakang
 *
 * Dipakai lewat MCP `stage.build`, chat ("buat panggung studio"), atau
 * `VtfStage.build(engine, 'studio')`.
 */
(function (g) {
    'use strict';

    var PRESETS = {
        studio: {
            label: 'Studio',
            desc: 'Cyclorama + podium, cocok untuk stream harian',
            build: function () {
                return [
                    { kind: 'plane', name: 'Studio Floor', params: { width: 14, height: 14, axis: 'y' }, position: [0, 0, 0], color: [0.09, 0.1, 0.13] },
                    { kind: 'plane', name: 'Studio Backdrop', params: { width: 12, height: 8 }, position: [0, 4.2, -4.2], rotation: [-90, 0, 0], color: [0.13, 0.15, 0.2] },
                    { kind: 'cylinder', name: 'Podium', params: { radiusBottom: 1.15, radiusTop: 1.15, height: 0.16, segments: 48 }, position: [0, 0.08, 0], color: [0.18, 0.2, 0.26] },
                    { kind: 'torus', name: 'Accent Ring', params: { radius: 1.7, tube: 0.035, segments: 64, rings: 16 }, position: [0, 1.35, -1.2], rotation: [90, 0, 0], color: [0.35, 0.85, 1.0] }
                ];
            }
        },
        void: {
            label: 'Void',
            desc: 'Latar kosong gelap, fokus penuh ke avatar',
            build: function () {
                return [
                    { kind: 'plane', name: 'Void Floor', params: { width: 20, height: 20, axis: 'y' }, position: [0, 0, 0], color: [0.05, 0.06, 0.08] },
                    { kind: 'plane', name: 'Void Horizon', params: { width: 20, height: 12 }, position: [0, 6, -8], rotation: [-90, 0, 0], color: [0.07, 0.08, 0.11] }
                ];
            }
        },
        room: {
            label: 'Kamar',
            desc: 'Ruangan kecil dengan dinding rendah dan meja',
            build: function () {
                return [
                    { kind: 'box', name: 'Room Floor', params: { width: 7, height: 0.12, depth: 7 }, position: [0, -0.06, 0], color: [0.16, 0.13, 0.11] },
                    { kind: 'box', name: 'Room Wall L', params: { width: 0.12, height: 2.6, depth: 7 }, position: [-3.5, 1.3, 0], color: [0.22, 0.19, 0.17] },
                    { kind: 'box', name: 'Room Wall R', params: { width: 0.12, height: 2.6, depth: 7 }, position: [3.5, 1.3, 0], color: [0.22, 0.19, 0.17] },
                    { kind: 'box', name: 'Room Wall Back', params: { width: 7, height: 2.6, depth: 0.12 }, position: [0, 1.3, -3.5], color: [0.24, 0.2, 0.18] },
                    { kind: 'box', name: 'Desk', params: { width: 2.2, height: 0.08, depth: 0.8 }, position: [0, 0.74, 1.1], color: [0.32, 0.24, 0.18] },
                    { kind: 'cylinder', name: 'Desk Leg L', params: { radiusBottom: 0.05, radiusTop: 0.05, height: 0.74 }, position: [-0.95, 0.37, 1.1], color: [0.2, 0.2, 0.22] },
                    { kind: 'cylinder', name: 'Desk Leg R', params: { radiusBottom: 0.05, radiusTop: 0.05, height: 0.74 }, position: [0.95, 0.37, 1.1], color: [0.2, 0.2, 0.22] }
                ];
            }
        },
        concert: {
            label: 'Konser',
            desc: 'Panggung tinggi + ring cahaya besar',
            build: function () {
                return [
                    { kind: 'box', name: 'Stage Deck', params: { width: 8, height: 0.6, depth: 5 }, position: [0, 0.3, 0], color: [0.12, 0.12, 0.15] },
                    { kind: 'cylinder', name: 'Pillar L', params: { radiusBottom: 0.18, radiusTop: 0.18, height: 5.2, segments: 24 }, position: [-3.4, 2.6, -1.6], color: [0.2, 0.2, 0.24] },
                    { kind: 'cylinder', name: 'Pillar R', params: { radiusBottom: 0.18, radiusTop: 0.18, height: 5.2, segments: 24 }, position: [3.4, 2.6, -1.6], color: [0.2, 0.2, 0.24] },
                    { kind: 'torus', name: 'Halo Ring', params: { radius: 2.6, tube: 0.06, segments: 96, rings: 20 }, position: [0, 3.1, -2.1], rotation: [90, 0, 0], color: [0.55, 0.35, 1.0] },
                    { kind: 'plane', name: 'Crowd Floor', params: { width: 22, height: 12, axis: 'y' }, position: [0, 0, 4], color: [0.04, 0.04, 0.06] }
                ];
            }
        }
    };

    function list() {
        return Object.keys(PRESETS).map(function (k) {
            return { id: k, label: PRESETS[k].label, desc: PRESETS[k].desc };
        });
    }

    function build(engine, preset, opts) {
        opts = opts || {};
        if (!engine || !engine.scene) throw new Error('stage.build: engine tidak tersedia');
        var p = PRESETS[preset || 'studio'];
        if (!p) throw new Error('stage.build: preset tidak dikenal (' + preset + ')');
        if (opts.replace !== false) clear(engine);
        var specs = p.build(opts).map(function (s) {
            return {
                op: 'create',
                spec: {
                    kind: s.kind,
                    name: s.name,
                    position: s.position,
                    rotation: s.rotation,
                    scale: s.scale,
                    params: s.params,
                    color: s.color,
                    tags: ['stage']
                }
            };
        });
        var results = engine.scene.batch(specs, { label: 'stage:' + preset, noUndo: opts.noUndo });
        return {
            preset: preset,
            objects: results.length,
            names: results.map(function (n) { return n.name; }),
            stats: engine.scene.stats()
        };
    }

    function clear(engine) {
        if (!engine || !engine.scene) return 0;
        var nodes = engine.scene.list().filter(function (n) {
            return n.tags && n.tags.indexOf('stage') !== -1;
        });
        if (!nodes.length) return 0;
        engine.scene.batch(nodes.map(function (n) { return { op: 'remove', target: n.id }; }), { label: 'stage:clear' });
        return nodes.length;
    }

    var api = {
        presets: list,
        build: build,
        clear: clear,
        PRESETS: PRESETS
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfStage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
