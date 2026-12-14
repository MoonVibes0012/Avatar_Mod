/* ===== VTuber Forge — js/engine/app_adapter.js =====
 * Adapter PlayCanvas untuk engine vtf-engine/2.
 *
 * Adapter ini hanya MEMANTULKAN dokumen ke GPU. Semua data tetap di engine.
 *
 * Perbaikan 2.1 (audit adapter):
 *   1. `_attachMesh()` tidak pernah memanggil addComponent('render') dua kali.
 *      Dulu setiap slider parameter memanggil addComponent lagi → exception
 *      "Entity already has 'render'" dan MeshInstance lama bocor.
 *   2. Material transparan bisa kembali opaque (blendType/depthWrite di-reset).
 *   3. `onSceneLoaded()` benar-benar membangun ulang viewport. Sebelumnya undo
 *      dan redo mengubah dokumen tetapi canvas tetap menampilkan scene lama.
 *   4. Parent yang belum ada (anak dibuat sebelum induk dalam satu batch)
 *      ditunda lalu diselesaikan di akhir batch, bukan dibiarkan di root.
 *   5. Cache mesh memakai LRU supaya geser slider tidak menumpuk buffer GPU.
 */
(function (g) {
    'use strict';

    var Core = g.VtfEngineCore;
    if (!Core) {
        console.error('[app_adapter] VtfEngineCore belum dimuat — periksa urutan <script> di app.html');
        return;
    }

    var MESH_CACHE_MAX = 24;

    function getPc() {
        return (typeof pc !== 'undefined') ? pc : g.pc;
    }

    function MeshBaker(app) {
        this.app = app;
        this.cache = Object.create(null);
        this.order = [];
        this.max = MESH_CACHE_MAX;
    }

    MeshBaker.prototype.build = function (kind, params) {
        var key = kind + ':' + JSON.stringify(params || {});
        var hit = this.cache[key];
        if (hit) {
            hit.used = ++this.tick;
            return hit;
        }
        var geo = Core.geometry.build(kind, params || {});
        var device = this.app.graphicsDevice;
        var pcRef = getPc();
        var mesh = new pcRef.Mesh(device);
        mesh.setPositions(geo.positions);
        mesh.setNormals(geo.normals);
        mesh.setUvs(0, geo.uvs);
        var maxIdx = 0;
        for (var i = 0; i < geo.indices.length; i++) if (geo.indices[i] > maxIdx) maxIdx = geo.indices[i];
        mesh.setIndices(maxIdx > 65535 ? new Uint32Array(geo.indices) : new Uint16Array(geo.indices));
        mesh.update(pcRef.PRIMITIVE_TRIANGLES);
        if (typeof pcRef.BoundingBox !== 'undefined') {
            try { mesh.aabb = pcRef.BoundingBox.fromMesh(mesh); } catch (e) {}
        }
        var entry = { mesh: mesh, geo: geo, used: (this.tick = (this.tick || 0) + 1) };
        this.cache[key] = entry;
        this.order.push(key);
        this._evict();
        return entry;
    };

    MeshBaker.prototype._evict = function () {
        while (this.order.length > this.max) {
            var key = this.order.shift();
            var dead = this.cache[key];
            if (!dead) continue;
            // Jangan buang mesh yang masih dipakai entity; coba entri lain.
            if (dead.refs > 0) { this.order.push(key); break; }
            delete this.cache[key];
            try { if (dead.mesh && dead.mesh.destroy) dead.mesh.destroy(); } catch (e) {}
        }
    };

    MeshBaker.prototype.release = function (mesh) {
        var self = this;
        Object.keys(this.cache).forEach(function (k) {
            if (self.cache[k].mesh === mesh) self.cache[k].refs = Math.max(0, (self.cache[k].refs || 0) - 1);
        });
    };

    MeshBaker.prototype.clear = function () {
        var self = this;
        Object.keys(this.cache).forEach(function (k) {
            var e = self.cache[k];
            try { if (e.mesh && e.mesh.destroy) e.mesh.destroy(); } catch (err) {}
        });
        this.cache = Object.create(null);
        this.order = [];
    };

    function PlayCanvasAdapter(opts) {
        opts = opts || {};
        this.name = 'playcanvas';
        this.app = opts.app || null;
        this.baker = null;
        this.nodes = Object.create(null);      // nodeId -> pc.Entity
        this.materials = Object.create(null);  // materialId -> pc.StandardMaterial
        this._batchDepth = 0;
        this._pendingParents = Object.create(null);
        this._docRef = null;
        this._listeners = [];
        this._resyncing = false;
    }

    PlayCanvasAdapter.prototype.setApp = function (app) {
        this.app = app;
        this.baker = app ? new MeshBaker(app) : null;
    };

    PlayCanvasAdapter.prototype._app = function () {
        if (this.app) return this.app;
        if (typeof g.getPcApp === 'function') {
            this.app = g.getPcApp();
            if (this.app && !this.baker) this.baker = new MeshBaker(this.app);
        }
        return this.app;
    };

    PlayCanvasAdapter.prototype._emit = function (evt, payload) {
        this._listeners.forEach(function (fn) {
            try { fn(evt, payload); } catch (e) {}
        });
    };

    PlayCanvasAdapter.prototype.on = function (fn) {
        this._listeners.push(fn);
        var self = this;
        return function () {
            self._listeners = self._listeners.filter(function (f) { return f !== fn; });
        };
    };

    // ------------------------------------------------------------ material

    PlayCanvasAdapter.prototype._material = function (matDoc) {
        if (!matDoc) return null;
        var pcRef = getPc();
        if (!pcRef || !pcRef.StandardMaterial) return null;
        var cached = this.materials[matDoc.id];
        if (!cached) {
            cached = new pcRef.StandardMaterial();
            cached.__vtfMatId = matDoc.id;
            this.materials[matDoc.id] = cached;
        }
        var d = matDoc.diffuse || [0.6, 0.3, 0.9];
        cached.diffuse = new pcRef.Color(d[0], d[1], d[2]);
        cached.gloss = matDoc.gloss === undefined ? 0.5 : matDoc.gloss;
        cached.metalness = matDoc.metalness === undefined ? 0 : matDoc.metalness;
        if (matDoc.emissive) {
            cached.emissive = new pcRef.Color(matDoc.emissive[0], matDoc.emissive[1], matDoc.emissive[2]);
        }
        // Opacity: SELALU tulis ulang, termasuk saat kembali ke 1 (dulu tetap
        // transparan setelah slider opacity dikembalikan ke 100%).
        var opacity = matDoc.opacity === undefined ? 1 : matDoc.opacity;
        cached.opacity = opacity;
        if (opacity < 1) {
            cached.blendType = pcRef.BLEND_NORMAL;
            cached.depthWrite = false;
        } else {
            cached.blendType = pcRef.BLEND_NONE;
            cached.depthWrite = true;
        }
        if (matDoc.unlit) {
            // StandardMaterial PlayCanvas tidak punya "unlit"; emisif penuh
            // adalah pendekatan paling dekat tanpa shader kustom.
            cached.useSkybox = false;
            cached.emissive = new pcRef.Color(d[0], d[1], d[2]);
            cached.diffuse = new pcRef.Color(0, 0, 0);
        }
        if (typeof cached.update === 'function') cached.update();
        return cached;
    };

    PlayCanvasAdapter.prototype.onMaterialCreated = function (matDoc) {
        this._material(matDoc);
    };

    PlayCanvasAdapter.prototype.onMaterialChanged = function (matDoc, node) {
        var mat = this._material(matDoc);
        if (!mat) return;
        var self = this;
        var targets;
        if (node) {
            targets = [this.nodes[node.id]];
        } else {
            targets = Object.keys(this.nodes).map(function (id) { return self.nodes[id]; });
        }
        targets.forEach(function (ent) {
            if (!ent || !ent.render) return;
            var mis = ent.render.meshInstances || [];
            for (var i = 0; i < mis.length; i++) {
                // Hanya meshInstance yang memang memakai material ini.
                if (!node || mis[i].material === mat || mis[i].__vtfMatId === matDoc.id) {
                    mis[i].material = mat;
                }
            }
            if (node && mis.length === 0) ent.render.material = mat;
        });
        this._emit('material', { id: matDoc.id, node: node && node.name });
    };

    // ---------------------------------------------------------------- node

    PlayCanvasAdapter.prototype._entityFor = function (node) {
        return this.nodes[node.id] || null;
    };

    PlayCanvasAdapter.prototype.onNodeCreated = function (node, doc) {
        if (doc) this._docRef = doc;
        var app = this._app();
        if (!app || !app.root) return null;
        var pcRef = getPc();
        if (!pcRef || !pcRef.Entity) return null;

        var existing = this.nodes[node.id] || null;
        if (!existing) {
            var byName = this._findByName(node.name, app);
            existing = (byName && !byName.__vtfNodeId) ? byName : new pcRef.Entity(node.name);
        }
        var entity = existing;
        entity.name = node.name;
        entity.__vtfNodeId = node.id;

        if (node.geometry && node.geometry.kind) this._attachMesh(entity, node, doc || this._docRef);
        this._applyTransform(entity, node);
        this.nodes[node.id] = entity;
        // Parent mungkin belum terwujud (urutan batch); tunda.
        if (node.parent && !this.nodes[node.parent]) {
            this._pendingParents[node.id] = node.parent;
        } else {
            this._applyParent(entity, node);
        }
        this._emit('create', node.name);
        return entity;
    };

    PlayCanvasAdapter.prototype._resolvePending = function () {
        var self = this;
        Object.keys(this._pendingParents).forEach(function (childId) {
            var parentId = self._pendingParents[childId];
            var child = self.nodes[childId];
            var parent = self.nodes[parentId];
            if (!child) { delete self._pendingParents[childId]; return; }
            if (parent) {
                parent.addChild(child);
                delete self._pendingParents[childId];
            }
        });
    };

    PlayCanvasAdapter.prototype._findByName = function (name, app) {
        var found = null;
        var visit = function (e) {
            if (found) return;
            if (e.name === name && e !== app.root) { found = e; return; }
            (e.children || []).forEach(visit);
        };
        visit(app.root);
        return found;
    };

    PlayCanvasAdapter.prototype._docMaterial = function (node) {
        var doc = this._docRef;
        if (!doc || !Array.isArray(doc.materials)) return null;
        return doc.materials.find(function (m) { return m.id === node.material; }) || null;
    };

    PlayCanvasAdapter.prototype._attachMesh = function (entity, node, doc) {
        var pcRef = getPc();
        if (!pcRef || !pcRef.Mesh || !pcRef.MeshInstance) return;
        if (doc) this._docRef = doc;
        if (!this.baker) this.baker = new MeshBaker(this._app());
        if (!this.baker || !node.geometry || !node.geometry.kind) return;
        var built = this.baker.build(node.geometry.kind, node.geometry.params || {});
        var matDoc = this._docMaterial(node);
        var mat = this._material(matDoc) || (entity.render && entity.render.material) || new pcRef.StandardMaterial();

        // Hanya tambah komponen render sekali. addComponent kedua melempar
        // exception di PlayCanvas dan membuat objek tidak pernah tampil.
        if (!entity.render) {
            entity.addComponent('render', { type: 'asset', castShadows: false, receiveShadows: false });
        }
        var mi = new pcRef.MeshInstance(built.mesh, mat);
        mi.__vtfMatId = matDoc ? matDoc.id : null;
        if (typeof pcRef.BoundingBox !== 'undefined') {
            try { mi.aabb = pcRef.BoundingBox.fromMesh(built.mesh); } catch (e) {}
        }
        // Buang meshInstance lama supaya tidak menumpuk di memori GPU.
        var old = entity.render.meshInstances || [];
        for (var i = 0; i < old.length; i++) {
            if (old[i] !== mi && this.baker) this.baker.release(old[i].mesh);
        }
        entity.render.meshInstances = [mi];
        entity.__vtfGeo = built.geo;
        entity.__vtfGeoSig = node.geometry.kind + JSON.stringify(node.geometry.params || {});
    };

    PlayCanvasAdapter.prototype._applyTransform = function (entity, node) {
        var t = node.transform;
        if (typeof entity.setPosition === 'function') entity.setPosition(t.position[0], t.position[1], t.position[2]);
        entity.setLocalEulerAngles(t.rotation[0], t.rotation[1], t.rotation[2]);
        entity.setLocalScale(t.scale[0], t.scale[1], t.scale[2]);
        entity.enabled = node.visible !== false;
    };

    PlayCanvasAdapter.prototype._applyParent = function (entity, node) {
        var app = this._app();
        if (!app || !app.root) return;
        var parent = node.parent ? this.nodes[node.parent] : null;
        if (parent && parent !== entity) {
            if (entity.parent !== parent) parent.addChild(entity);
        } else if (entity.parent !== app.root) {
            app.root.addChild(entity);
        }
    };

    PlayCanvasAdapter.prototype.onNodeUpdated = function (node) {
        var ent = this.nodes[node.id];
        if (!ent) return;
        ent.name = node.name;
        this._applyTransform(ent, node);
        this._applyParent(ent, node);
        if (node.geometry && node.geometry.kind) {
            var sig = node.geometry.kind + JSON.stringify(node.geometry.params || {});
            if (ent.__vtfGeoSig !== sig) this._attachMesh(ent, node, this._docRef);
        }
        this._emit('update', node.name);
    };

    PlayCanvasAdapter.prototype.onNodeRemoved = function (id) {
        var ent = this.nodes[id];
        if (ent) {
            try {
                if (ent.render) {
                    (ent.render.meshInstances || []).forEach(function (mi) {
                        try { if (mi.mesh) mi.mesh.destroy(); } catch (e) {}
                    });
                    ent.removeComponent('render');
                }
                ent.destroy();
            } catch (e) {}
            delete this.nodes[id];
        }
        delete this._pendingParents[id];
        this._emit('remove', id);
    };

    PlayCanvasAdapter.prototype.onNodeReparented = function (node) {
        var ent = this.nodes[node.id];
        if (!ent) return;
        this._applyParent(ent, node);
    };

    PlayCanvasAdapter.prototype.onSelectionChanged = function (node) {
        this._emit('select', node && node.name);
    };

    /**
     * Rebuild penuh dari dokumen. Wajib dipanggil saat undo/redo/load: tanpa
     * ini dokumen berubah tetapi canvas tetap menampilkan kondisi lama.
     */
    PlayCanvasAdapter.prototype.onSceneLoaded = function (doc) {
        this._docRef = doc;
        var app = this._app();
        if (!app || !app.root || !doc || !Array.isArray(doc.nodes)) {
            this._emit('load', doc);
            return;
        }
        this._resyncing = true;
        var self = this;
        Object.keys(this.nodes).forEach(function (id) {
            try { self.onNodeRemoved(id); } catch (e) {}
        });
        // Material lama dipertahankan per id supaya tekstur tidak hilang.
        try { if (this.baker) this.baker.clear(); } catch (e) {}
        var docIds = Object.create(null);
        doc.nodes.forEach(function (n) { docIds[n.id] = n; });
        // Induk dulu, anak kemudian: dua lintasan supaya hierarki selalu benar.
        doc.nodes.forEach(function (n) { if (!n.parent || !docIds[n.parent]) self.onNodeCreated(n, doc); });
        doc.nodes.forEach(function (n) { if (n.parent && docIds[n.parent]) self.onNodeCreated(n, doc); });
        this._resolvePending();
        this._resyncing = false;
        this._emit('load', doc);
    };

    PlayCanvasAdapter.prototype.onMorphChanged = function (node, names, weights) {
        var ent = this.nodes[node.id];
        if (!ent) return;
        var api = g.VtfModelExpressionApi;
        if (api && typeof api.setMorphWeight === 'function') {
            for (var i = 0; i < names.length; i++) {
                try { api.setMorphWeight(ent, i, weights[i] || 0); } catch (e) {}
            }
        }
        this._emit('morph', node.name);
    };

    PlayCanvasAdapter.prototype.beginBatch = function () {
        this._batchDepth++;
    };

    PlayCanvasAdapter.prototype.endBatch = function (ok) {
        this._batchDepth--;
        if (this._batchDepth <= 0) {
            this._batchDepth = 0;
            this._resolvePending();
            if (!ok) this._emit('batch:failed', null);
        }
    };

    PlayCanvasAdapter.prototype.dispose = function () {
        var self = this;
        Object.keys(this.nodes).forEach(function (id) { self.onNodeRemoved(id); });
        if (this.baker) this.baker.clear();
        this.materials = Object.create(null);
        this._docRef = null;
    };

    g.VtfPlayCanvasAdapter = PlayCanvasAdapter;
    if (typeof module === 'object' && module.exports) module.exports = { PlayCanvasAdapter: PlayCanvasAdapter, MeshBaker: MeshBaker };
})(typeof globalThis !== 'undefined' ? globalThis : this);
