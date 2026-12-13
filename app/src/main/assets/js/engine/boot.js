/* ===== VTuber Forge — js/engine/boot.js =====
 * Menyalakan engine vtf-engine/2 di dalam WebView, dengan adapter PlayCanvas.
 *
 * Setelah file ini dimuat:
 *   - window.VtfEngine : engine (scene, material, avatar, history, io)
 *   - seluruh pembuatan objek, material, ekspresi, undo, dan simpan
 *     melewati SATU jalur data yang sama dengan CLI & MCP headless.
 */
(function (g) {
    'use strict';

    var Core = g.VtfEngineCore;
    if (!Core) {
        console.error('[engine/boot] core belum dimuat — cek urutan script di app.html');
        return;
    }
    if (g.VtfEngine) return;

    var Adapter = g.VtfPlayCanvasAdapter;
    if (!Adapter) {
        console.error('[engine/boot] adapter PlayCanvas tidak ada');
        return;
    }

    var adapter = new Adapter({ app: null });

    // Saat dokumen diganti (undo/redo/load), scene hidup dibangun ulang lewat
    // satu jalur rekonstruksi yang sudah menangani tombstone rig VRM.
    adapter.onSceneLoaded = function (doc) {
        if (g.VtfSave && g.__vtfRebuilding !== true) {
            g.VtfSave.applyDocument(doc);
        }
    };

    var engine = Core.createEngine({
        adapter: adapter,
        historyLimit: (g.CONFIG && g.CONFIG.MAX_UNDO) || 40
    });
    g.VtfEngine = engine;

    // Pastikan adapter terhubung ke app yang benar (app dibuat oleh init.js).
    engine.ensureApp = function () {
        var app = (typeof g.getPcApp === 'function') ? g.getPcApp() : g.app;
        if (app && adapter.app !== app) adapter.setApp(app);
        return adapter.app;
    };
    engine.ensureApp();

    /**
     * API tingkat UI. Semua fungsi mengembalikan data polos (bukan entity),
     * sehingga bisa dipakai Command Palette, chat AI, maupun MCP di WebView.
     */
    g.VtfApi = {
        create: function (kind, opts) {
            engine.ensureApp();
            opts = opts || {};
            return engine.scene.create({
                kind: kind,
                name: opts.name,
                position: opts.position,
                rotation: opts.rotation,
                scale: opts.scale,
                color: opts.color,
                params: opts.params || (opts.geometry && opts.geometry.params)
            });
        },
        batch: function (ops, label) {
            engine.ensureApp();
            return engine.scene.batch(ops, { label: label || 'ui-batch' });
        },
        material: function (opts) { return engine.material.set(opts); },
        expression: function (opts) { return engine.avatar.expression(opts); },
        avatar: function (opts) { return engine.avatar.createBase(opts || {}); },
        undo: function () { return engine.history.undo(); },
        redo: function () { return engine.history.redo(); },
        describe: function () { return engine.describe(); },
        state: function () { return g.VtfSave ? g.VtfSave.toDocument({ includeMesh: true }) : null; }
    };

    // Sinkronkan scene hidup -> dokumen engine saat pertama kali dipakai.
    if (g.VtfSave) {
        try {
            var doc = g.VtfSave.toDocument({ includeMesh: true });
            g.VtfSave.adopt(doc);
            engine.history.reset(doc, 'baseline');
        } catch (e) {
            console.warn('[engine/boot] baseline gagal: ' + e.message);
        }
    }

    console.log('✅ vtf-engine/2 aktif (adapter PlayCanvas)');
})(typeof globalThis !== 'undefined' ? globalThis : this);
