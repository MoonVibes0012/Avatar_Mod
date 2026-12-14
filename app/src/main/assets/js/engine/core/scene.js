/* ===== VTuber Forge — tools/vtf-engine/src/scene.js =====
 * Scene graph portabel (sumber kebenaran = data, bukan engine GPU).
 *
 * Adapter (PlayCanvas / null / custom) hanya *memantulkan* perubahan; semua
 * keputusan ada di sini, sehingga scene bisa dibangun di Node tanpa WebGL.
 *
 * `batch()` mengimplementasikan bug fix #4:
 *   - engine.silent() selama eksekusi (tidak ada snapshot per operasi)
 *   - SATU pushUndo di akhir bila semua operasi sukses
 *   - restoreRaw(backup) bila ada satu operasi gagal (atomik, tidak setengah jadi)
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;
    var Schema = isNode ? require('./schema.js') : g.VtfEngineCore.schema;
    var Geometry = isNode ? require('./geometry.js') : g.VtfEngineCore.geometry;
    var Perf = isNode ? require('./perf.js') : (g.VtfEngineCore && g.VtfEngineCore.perf);

    var VALID_TYPES = ['group', 'mesh', 'bone', 'camera', 'light'];

    function deepClone(v) {
        return JSON.parse(JSON.stringify(v));
    }

    function SceneGraph(engine) {
        this.engine = engine;
        this.adapter = engine.adapter;
        this.doc = Schema.createDocument({});
        this.selectedId = null;
        this.silent = 0;
        this.listeners = [];
        this._batchDepth = 0;
        this.maxNodes = 2000;
        // Pool node: menghapus 200 objek (mis. scene.clear) lalu membangunnya
        // kembali tidak perlu 200 objek baru. Reset hanya melepas referensi
        // berat; isi field ditimpa total oleh Schema.makeNodeInto.
        this.nodePool = Perf
            ? new Perf.ObjectPool({
                max: 128,
                factory: function () { return {}; },
                reset: function (n) {
                    n.geometry = null;
                    n.mesh = null;
                    n.rig = null;
                    n.material = null;
                    n.parent = null;
                    if (n.tags) n.tags.length = 0;
                    if (n.morph) {
                        if (n.morph.names) n.morph.names.length = 0;
                        if (n.morph.weights) n.morph.weights.length = 0;
                    }
                }
            })
            : null;
    }

    SceneGraph.prototype.on = function (fn) {
        this.listeners.push(fn);
        var self = this;
        return function () {
            self.listeners = self.listeners.filter(function (f) { return f !== fn; });
        };
    };

    SceneGraph.prototype.emit = function (event, payload) {
        this.listeners.forEach(function (fn) {
            try { fn(event, payload); } catch (e) { /* listener tidak boleh mematikan engine */ }
        });
    };

    SceneGraph.prototype.isSilent = function () {
        return this.silent > 0 || this._batchDepth > 0;
    };

    // ------------------------------------------------------------- lookups

    SceneGraph.prototype.list = function () {
        return this.doc.nodes;
    };

    SceneGraph.prototype.get = function (target) {
        if (!target) return null;
        if (typeof target === 'object' && target.id) {
            return this.doc.nodes.find(function (n) { return n.id === target.id; }) || null;
        }
        var key = String(target);
        var byId = this.doc.nodes.find(function (n) { return n.id === key; });
        if (byId) return byId;
        var byName = this.doc.nodes.find(function (n) { return n.name === key; });
        if (byName) return byName;
        var lower = key.toLowerCase();
        return this.doc.nodes.find(function (n) {
            return String(n.name).toLowerCase().indexOf(lower) !== -1;
        }) || null;
    };

    SceneGraph.prototype.byTag = function (tag) {
        return this.doc.nodes.filter(function (n) { return n.tags.indexOf(tag) !== -1; });
    };

    SceneGraph.prototype.selected = function () {
        return this.selectedId ? this.get(this.selectedId) : null;
    };

    SceneGraph.prototype.select = function (target) {
        var node = target ? this.get(target) : null;
        this.selectedId = node ? node.id : null;
        if (this.adapter && this.adapter.onSelectionChanged) {
            this.adapter.onSelectionChanged(node);
        }
        this.emit('select', node);
        return node;
    };

    // -------------------------------------------------------------- create

    SceneGraph.prototype.create = function (spec) {
        spec = spec || {};
        if (this.doc.nodes.length >= this.maxNodes) {
            throw new Error('Batas objek scene tercapai (' + this.maxNodes + '). Hapus objek lama dulu.');
        }
        var kind = spec.geometry ? spec.geometry.kind : (spec.kind || spec.type);
        if (spec.type === 'group' || kind === 'group' || (!kind && spec.children)) {
            kind = 'group';
        } else if (kind && !Geometry.kindExists(kind) && kind !== 'custom' && kind !== 'imported') {
            throw new Error('Tipe primitif tidak dikenal: ' + kind);
        }

        var geometry = null;
        if (kind && kind !== 'group') {
            var params = (spec.geometry && spec.geometry.params) || spec.params || {};
            geometry = { kind: kind, params: Object.assign({}, params) };
            // Validasi parameter di muka: build sekali dengan limit, hasil dibuang.
            if (Geometry.kindExists(kind)) {
                Geometry.build(kind, params);
            }
        }

        var name = spec.name || this.suggestName(kind || 'Object');
        // Bug fix: primitif rig dulu dipaksa menjadi `type:'mesh'`, sehingga
        // mode Bone di UI tidak menemukan satu bone pun.
        var nodeType = 'mesh';
        if (kind === 'group') nodeType = 'group';
        else if (kind === 'bone' || kind === 'humanoidBone') nodeType = 'bone';
        else if (kind === 'camera') nodeType = 'camera';
        else if (kind === 'light') nodeType = 'light';
        var draft = {
            name: name,
            type: nodeType,
            parent: spec.parent || null,
            position: spec.position,
            rotation: spec.rotation,
            scale: spec.scale,
            tags: spec.tags,
            geometry: geometry,
            material: null,
            flags: spec.flags,
            morphNames: spec.morphNames,
            morphWeights: spec.morphWeights
        };

        // Ambil objek dari pool bila tersedia (hemat alokasi saat undo/redo
        // atau hapus-tambah berulang), lalu isi ulang seluruh fieldnya.
        var node = this.nodePool
            ? Schema.makeNodeInto(draft, this.nodePool.acquire())
            : Schema.makeNode(draft);

        var materialId = null;
        if (spec.material && typeof spec.material === 'object') {
            var m = Schema.defaultMaterial(spec.material);
            this.doc.materials.push(m);
            materialId = m.id;
        } else if (typeof spec.material === 'string' && this.doc.materials.some(function (mm) { return mm.id === spec.material; })) {
            materialId = spec.material;
        } else if (kind && kind !== 'group') {
            var mat = this.engine.material.create({
                name: name + ' Mat',
                diffuse: spec.color
            });
            materialId = mat.id;
        }
        node.material = materialId;

        this.doc.nodes.push(node);
        this.doc.meta.revision = (this.doc.meta.revision || 0) + 1;

        if (this.adapter && this.adapter.onNodeCreated) {
            this.adapter.onNodeCreated(node, this.doc);
        }
        this.emit('create', node);
        this.recordUndo('create:' + node.name);
        return node;
    };

    SceneGraph.prototype.suggestName = function (base) {
        var i = 1;
        var names = this.doc.nodes.map(function (n) { return n.name; });
        var label = base.charAt(0).toUpperCase() + base.slice(1);
        while (names.indexOf(label + '-' + i) !== -1) i++;
        return label + '-' + i;
    };

    SceneGraph.prototype.createMany = function (specs) {
        var self = this;
        return this.batch(specs.map(function (s) { return { op: 'create', spec: s }; }), { label: 'create-many' });
    };

    // -------------------------------------------------------------- update

    SceneGraph.prototype.update = function (target, patch) {
        var node = this.get(target);
        if (!node) throw new Error('Objek tidak ditemukan: ' + target);
        patch = patch || {};
        var before = deepClone(node);

        if (patch.name) node.name = String(patch.name);
        if (patch.visible !== undefined) node.visible = !!patch.visible;
        if (patch.locked !== undefined) node.locked = !!patch.locked;
        if (Array.isArray(patch.tags)) node.tags = patch.tags.slice();

        var t = patch.transform || {};
        var pos = patch.position || t.position;
        var rot = patch.rotation || patch.rot || t.rotation;
        var scl = patch.scale || t.scale;
        if (pos) node.transform.position = Schema.vec3(pos, node.transform.position);
        if (rot) node.transform.rotation = Schema.vec3(rot, node.transform.rotation);
        if (scl) node.transform.scale = Schema.vec3(scl, node.transform.scale);

        if (patch.flags) Object.assign(node.flags, patch.flags);
        if (patch.morphWeights) {
            node.morph.weights = patch.morphWeights.slice();
            if (!node.morph.names.length) {
                node.morph.names = patch.morphWeights.map(function (_, i) { return 'Shape_' + i; });
            }
        }
        if (patch.morphSet && typeof patch.morphSet === 'object') {
            node.morph.names = node.morph.names.length ? node.morph.names : Object.keys(patch.morphSet);
            Object.keys(patch.morphSet).forEach(function (k) {
                var i = node.morph.names.indexOf(k);
                if (i === -1) { node.morph.names.push(k); i = node.morph.names.length - 1; }
                while (node.morph.weights.length <= i) node.morph.weights.push(0);
                node.morph.weights[i] = Number(patch.morphSet[k]) || 0;
            });
        }

        if (this.adapter && this.adapter.onNodeUpdated) {
            this.adapter.onNodeUpdated(node, before, this.doc);
        }
        this.emit('update', { node: node, before: before });
        this.recordUndo('update:' + node.name);
        return node;
    };

    SceneGraph.prototype.move = function (target, delta) {
        var node = this.get(target);
        if (!node) throw new Error('Objek tidak ditemukan: ' + target);
        var d = Schema.vec3(delta, [0, 0, 0]);
        node.transform.position = [
            node.transform.position[0] + d[0],
            node.transform.position[1] + d[1],
            node.transform.position[2] + d[2]
        ];
        if (this.adapter && this.adapter.onNodeUpdated) this.adapter.onNodeUpdated(node, null, this.doc);
        this.recordUndo('move:' + node.name);
        return node;
    };

    SceneGraph.prototype.reparent = function (target, parentTarget) {
        var node = this.get(target);
        if (!node) throw new Error('Objek tidak ditemukan: ' + target);
        if (parentTarget === null) {
            node.parent = null;
        } else {
            var p = this.get(parentTarget);
            if (!p) throw new Error('Parent tidak ditemukan: ' + parentTarget);
            if (p.id === node.id) throw new Error('Objek tidak bisa menjadi parent dirinya sendiri');
            // cegah siklus
            var cursor = p;
            while (cursor && cursor.parent) {
                if (cursor.parent === node.id) throw new Error('Siklus hierarki terdeteksi');
                cursor = this.get(cursor.parent);
            }
            node.parent = p.id;
        }
        if (this.adapter && this.adapter.onNodeReparented) this.adapter.onNodeReparented(node, this.doc);
        this.emit('reparent', node);
        this.recordUndo('reparent:' + node.name);
        return node;
    };

    SceneGraph.prototype.remove = function (target, opts) {
        opts = opts || {};
        var node = this.get(target);
        if (!node) return false;
        var self = this;
        var ids = [node.id];
        if (opts.cascade !== false) {
            var collect = function (id) {
                self.doc.nodes.forEach(function (n) {
                    if (n.parent === id && ids.indexOf(n.id) === -1) {
                        ids.push(n.id);
                        collect(n.id);
                    }
                });
            };
            collect(node.id);
        }
        var removed = this.doc.nodes.filter(function (n) { return ids.indexOf(n.id) !== -1; });
        this.doc.nodes = this.doc.nodes.filter(function (n) { return ids.indexOf(n.id) === -1; });
        if (this.selectedId && ids.indexOf(this.selectedId) !== -1) this.selectedId = null;
        removed.forEach(function (n) {
            if (self.adapter && self.adapter.onNodeRemoved) self.adapter.onNodeRemoved(n.id, n);
        });
        // Kembalikan objek node ke pool (kecuali pemanggil masih butuh
        // referensinya, mis. untuk toast/undo diff).
        if (this.nodePool && opts.keepRefs !== true) {
            removed.forEach(function (n) { self.nodePool.release(n); });
        }
        this.emit('remove', removed);
        this.recordUndo('remove:' + node.name);
        return true;
    };

    SceneGraph.prototype.duplicate = function (target) {
        var node = this.get(target);
        if (!node) throw new Error('Objek tidak ditemukan: ' + target);
        if (node.flags && node.flags.isSkinned) {
            throw new Error('Objek skinned tidak bisa diduplikasi (batas engine): impor ulang model.');
        }
        var clone = deepClone(node);
        clone.id = Schema.newId('node');
        clone.name = node.name + ' Copy';
        clone.geometry = node.geometry ? deepClone(node.geometry) : null;
        clone.transform.position[0] += 0.25;
        this.doc.nodes.push(clone);
        if (this.adapter && this.adapter.onNodeCreated) this.adapter.onNodeCreated(clone, this.doc);
        this.emit('create', clone);
        this.recordUndo('duplicate:' + node.name);
        return clone;
    };

    // ---------------------------------------------------------- undo record

    SceneGraph.prototype.recordUndo = function (label, opts) {
        opts = opts || {};
        if (opts.noUndo || this.isSilent()) return;
        if (!this.engine.history) return;
        this.engine.history.commit(label, this.snapshot());
    };

    // ------------------------------------------------------------ snapshot

    SceneGraph.prototype.snapshot = function () {
        var doc = deepClone(this.doc);
        doc.meta.modified = new Date().toISOString();
        return doc;
    };

    SceneGraph.prototype.toDocument = function () {
        var doc = this.snapshot();
        doc.selected = this.selectedId;
        return doc;
    };

    SceneGraph.prototype.loadDocument = function (doc, opts) {
        opts = opts || {};
        if (Schema.looksLikeDocument(doc)) {
            if (doc.schema !== Schema.SCHEMA) {
                throw new Error('Versi skema tidak didukung: ' + doc.schema);
            }
            this.doc = Schema.normalizeDocument(doc);
        } else if (Array.isArray(doc)) {
            this.doc = Schema.migrateLegacy(doc);
        } else {
            throw new Error('Dokumen scene tidak valid');
        }
        this.selectedId = null;
        if (this.adapter && this.adapter.onSceneLoaded) {
            this.adapter.onSceneLoaded(this.doc);
        }
        this.emit('load', this.doc);
        if (!opts.noUndo) this.recordUndo('load');
        return this.doc;
    };

    /** Restore tanpa menyentuh stack undo — dipakai recovery batch yang gagal. */
    SceneGraph.prototype.restoreRaw = function (doc) {
        this.doc = deepClone(doc);
        this.selectedId = null;
        if (this.adapter && this.adapter.onSceneLoaded) {
            this.adapter.onSceneLoaded(this.doc);
        }
        this.emit('restore', this.doc);
        return this.doc;
    };

    SceneGraph.prototype.clear = function () {
        this.doc.nodes = [];
        this.doc.materials = [Schema.defaultMaterial({ id: 'mat-default', name: 'Default' })];
        this.selectedId = null;
        if (this.adapter && this.adapter.onSceneLoaded) this.adapter.onSceneLoaded(this.doc);
        this.recordUndo('clear');
    };

    // --------------------------------------------------------------- batch

    /**
     * Eksekusi atomik. Operasi yang didukung:
     *   {op:'create', spec} | {op:'update', target, patch} | {op:'move', target, delta}
     *   {op:'remove', target} | {op:'material', target, props} | {op:'expression', preset, intensity}
     *   {op:'select', target} | {op:'duplicate', target}
     */
    SceneGraph.prototype.batch = function (ops, opts) {
        opts = opts || {};
        if (!Array.isArray(ops) || ops.length === 0) {
            throw new Error('batch: daftar operasi kosong');
        }
        if (ops.length > (opts.maxOps || 500)) {
            throw new Error('batch: terlalu banyak operasi (' + ops.length + ')');
        }

        // Batch bersarang: hanya batch TERLUAR yang boleh membuka transaksi
        // adapter dan mencatat undo. Dulu batch di dalam batch menghasilkan
        // dua entri undo dan menutup transaksi adapter terlalu awal.
        var nested = this._batchDepth > 0;
        var backup = this.snapshot();
        var backupSelection = this.selectedId;
        var results = [];
        this._batchDepth++;
        if (!nested && this.adapter && this.adapter.beginBatch) this.adapter.beginBatch();
        try {
            for (var i = 0; i < ops.length; i++) {
                results.push(this.applyOperation(ops[i]));
            }
        } catch (err) {
            // Atomik: tidak ada perubahan setengah jadi.
            this._batchDepth--;
            if (!nested && this.adapter && this.adapter.endBatch) this.adapter.endBatch(false);
            this.restoreRaw(backup);
            if (backupSelection && this.get(backupSelection)) this.select(backupSelection);
            var wrapped = new Error('batch gagal pada operasi #' + (results.length + 1) + ': ' + err.message);
            wrapped.code = 'VTFE_BATCH_FAILED';
            wrapped.opIndex = results.length;
            wrapped.cause = err;
            this.emit('batch:error', wrapped);
            throw wrapped;
        }
        this._batchDepth--;
        if (!nested && this.adapter && this.adapter.endBatch) this.adapter.endBatch(true);

        // Satu entri undo untuk seluruh batch (state SESUDAH batch).
        if (!opts.noUndo && !nested) {
            if (!opts.label && this.engine.history) {
                this.engine.history.commit('batch:' + ops.length, this.snapshot());
            } else if (this.engine.history) {
                this.engine.history.commit(opts.label, this.snapshot());
            }
        }
        this.emit('batch', { count: ops.length, results: results });
        return results;
    };

    SceneGraph.prototype.applyOperation = function (op) {
        if (!op || typeof op !== 'object') throw new Error('operasi bukan objek');
        switch (op.op) {
            case 'create':
                return this.create(op.spec || op);
            case 'update':
                return this.update(op.target, op.patch || op);
            case 'move':
                return this.move(op.target, op.delta);
            case 'remove':
                return this.remove(op.target);
            case 'duplicate':
                return this.duplicate(op.target);
            case 'reparent':
                return this.reparent(op.target, op.parent);
            case 'select':
                return this.select(op.target);
            case 'material':
                return this.engine.material.set(Object.assign({ target: op.target }, op.props || op));
            case 'expression':
                return this.engine.avatar.expression(Object.assign({ preset: op.preset }, op));
            case 'clear':
                this.clear();
                return true;
            default:
                throw new Error('operasi tidak dikenal: ' + op.op);
        }
    };

    /**
     * Jalankan fungsi tanpa merekam undo (dipakai UI saat menggeser slider:
     * satu commit di akhir, bukan 60 commit per detik).
     */
    SceneGraph.prototype.withSilent = function (fn) {
        this.silent++;
        try {
            return fn();
        } finally {
            this.silent--;
        }
    };

    SceneGraph.prototype.stats = function () {
        var byKind = Object.create(null);
        var tris = 0;
        var triCache = Object.create(null);
        this.doc.nodes.forEach(function (n) {
            var k = (n.geometry && n.geometry.kind) || n.type;
            byKind[k] = (byKind[k] || 0) + 1;

            // Hitung segitiga: pakai mesh yang sudah dibakar bila ada (browser),
            // kalau tidak bangun dari parameter (headless). Hasil di-cache per
            // kind+params supaya avatar 30 bagian tidak dihitung 30 kali.
            if (n.mesh && n.mesh.indices && n.mesh.indices.length) {
                tris += n.mesh.indices.length / 3;
                return;
            }
            if (!n.geometry || !Geometry.kindExists(n.geometry.kind)) return;
            var key = n.geometry.kind + '|' + JSON.stringify(n.geometry.params || {});
            if (triCache[key] === undefined) {
                try {
                    triCache[key] = Geometry.build(n.geometry.kind, n.geometry.params || {}).indices.length / 3;
                } catch (e) {
                    triCache[key] = 0;
                }
            }
            tris += triCache[key];
        });
        return {
            nodes: this.doc.nodes.length,
            materials: this.doc.materials.length,
            byKind: byKind,
            triangles: tris,
            revision: this.doc.meta.revision || 0
        };
    };

    if (isNode) module.exports = { SceneGraph: SceneGraph, VALID_TYPES: VALID_TYPES };
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.SceneGraph = SceneGraph;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
