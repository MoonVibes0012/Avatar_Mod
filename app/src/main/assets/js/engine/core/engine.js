/* ===== VTuber Forge — tools/vtf-engine/src/engine.js =====
 * Titik masuk engine. Bisa dipakai di tiga tempat tanpa perubahan kode:
 *   1. WebView editor  -> adapter PlayCanvas (app/src/main/assets/js/engine/app_adapter.js)
 *   2. CLI headless    -> adapter null (tools/vtf-engine/src/cli.js)
 *   3. MCP server      -> adapter null (tools/vtf-engine/src/mcp_server.js)
 *
 * Prinsip decoupling: UI hanya boleh menyentuh `engine.*`, tidak pernah
 * menyentuh PlayCanvas langsung untuk operasi data (transform, material, morph).
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;
    var Schema, Geometry, SceneMod, MaterialMod, AvatarMod, HistoryMod, IoMod, NullAdapter;

    if (isNode) {
        Schema = require('./schema.js');
        Geometry = require('./geometry.js');
        SceneMod = require('./scene.js');
        MaterialMod = require('./material.js');
        AvatarMod = require('./avatar.js');
        HistoryMod = require('./history.js');
        IoMod = require('./io.js');
        NullAdapter = require('./adapters/null.js').NullAdapter;
    } else {
        var core = g.VtfEngineCore;
        Schema = core.schema;
        Geometry = core.geometry;
        SceneMod = core;
        MaterialMod = core;
        AvatarMod = core;
        HistoryMod = core;
        IoMod = core.io;
        NullAdapter = core.NullAdapter;
    }

    function createEngine(opts) {
        opts = opts || {};
        var engine = {
            version: Schema.ENGINE_VERSION,
            schema: Schema.SCHEMA,
            adapter: opts.adapter || new NullAdapter({ geometry: Geometry }),
            geometry: Geometry
        };

        engine.history = new HistoryMod.History(engine, { limit: opts.historyLimit === undefined ? 40 : opts.historyLimit });
        engine.scene = new SceneMod.SceneGraph(engine);
        engine.material = new MaterialMod.MaterialSystem(engine);
        engine.avatar = new AvatarMod.AvatarSystem(engine);
        engine.io = IoMod;

        if (opts.doc) {
            engine.scene.loadDocument(opts.doc, { noUndo: true });
        }
        engine.history.reset(engine.scene.snapshot(), 'baseline');

        /** Jalankan fn tanpa menyimpan undo (satu commit sesudahnya). */
        engine.silent = function (fn, label) {
            var result = engine.scene.withSilent(fn);
            if (label) engine.history.commit(label, engine.scene.snapshot());
            return result;
        };

        /**
         * Eksekusi ekspresi JS terhadap engine — dipakai MCP `engine.evaluate`.
         * Tidak ada akses require/process/fs: hanya API scene.
         */
        engine.evaluate = function (code, ctx) {
            if (typeof code !== 'string' || !code.trim()) {
                throw new Error('evaluate: kode kosong');
            }
            if (code.length > 20000) {
                throw new Error('evaluate: kode terlalu panjang (maks 20k karakter)');
            }
            var logs = [];
            var fakeConsole = {
                log: function () { logs.push(Array.prototype.slice.call(arguments).join(' ')); },
                warn: function () { logs.push('[warn] ' + Array.prototype.slice.call(arguments).join(' ')); },
                error: function () { logs.push('[error] ' + Array.prototype.slice.call(arguments).join(' ')); }
            };
            var fn;
            try {
                /* eslint-disable no-new-func */
                fn = new Function(
                    'scene', 'material', 'avatar', 'history', 'geometry', 'io', 'engine', 'console', 'ctx',
                    '"use strict";\n' + code + '\n//# sourceURL=vtf-eval.js'
                );
            } catch (e) {
                return { ok: false, error: 'SyntaxError: ' + e.message, logs: logs };
            }
            try {
                var result = fn(
                    engine.scene,
                    engine.material,
                    engine.avatar,
                    engine.history,
                    Geometry,
                    IoMod,
                    engine,
                    fakeConsole,
                    ctx || {}
                );
                return {
                    ok: true,
                    result: sanitize(result),
                    logs: logs,
                    stats: engine.scene.stats()
                };
            } catch (e) {
                return { ok: false, error: (e && e.message) || String(e), code: e && e.code, logs: logs };
            }
        };

        /** Ringkasan untuk agen AI: apa yang bisa dilakukan tanpa membaca kode. */
        engine.describe = function () {
            return {
                schema: Schema.SCHEMA,
                version: Schema.ENGINE_VERSION,
                adapter: engine.adapter && engine.adapter.name,
                primitives: Geometry.describe(),
                limits: Geometry.LIMITS,
                expressions: engine.avatar.presets(),
                scene: engine.scene.stats(),
                history: engine.history.describe(),
                api: {
                    'scene.create': 'scene.create({kind|geometry:{kind,params}, name, position, color})',
                    'scene.batch_execute': 'scene.batch([{op:"create",spec:{...}},{op:"material",target,props}])',
                    'scene.update': 'scene.update(target, {position,rotation,scale,visible,name})',
                    'scene.remove': 'scene.remove(target)',
                    'scene.select': 'scene.select(target)',
                    'scene.describe': 'scene.stats()',
                    'material.set': 'material.set({target:"all",diffuse:[r,g,b],gloss,metalness,opacity})',
                    'avatar.create': 'avatar.createBase({name})',
                    'avatar.expression': 'avatar.expression({preset:"smile",intensity:1})',
                    'avatar.morph': 'avatar.setMorph({target,name,value})',
                    'history.undo': 'history.undo()',
                    'history.redo': 'history.redo()',
                    'io.save': 'io.serialize(scene.toDocument())',
                    'io.export_obj': 'io.exportOBJ(scene.toDocument())'
                }
            };
        };

        return engine;
    }

    /**
     * Hasil evaluate harus bisa di-JSON-kan. Buang sirkular & fungsi.
     */
    function sanitize(v, depth) {
        depth = depth || 0;
        if (v === null || v === undefined) return v;
        if (typeof v === 'function') return '[function]';
        if (typeof v !== 'object') return v;
        if (depth > 6) return '[deep]';
        if (Array.isArray(v)) {
            return v.slice(0, 500).map(function (x) { return sanitize(x, depth + 1); });
        }
        if (v.positions && v.indices) {
            return { geometry: v.kind || 'mesh', vertices: v.positions.length / 3, triangles: v.indices.length / 3 };
        }
        var out = {};
        var keys = Object.keys(v).slice(0, 60);
        for (var i = 0; i < keys.length; i++) {
            var val = v[keys[i]];
            if (keys[i] === 'engine' || keys[i] === 'adapter' || keys[i] === 'geometry') continue;
            out[keys[i]] = sanitize(val, depth + 1);
        }
        return out;
    }

    var api = { createEngine: createEngine };
    if (isNode) module.exports = api;
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.createEngine = createEngine;
        g.VtfEngineCore.EngineApi = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
