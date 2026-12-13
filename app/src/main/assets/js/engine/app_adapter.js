/* ===== VTuber Forge — js/engine/app_adapter.js =====
 * Adapter PlayCanvas untuk engine vtf-engine/2.
 *
 * Bug fix #2 (adapter):
 *   - SELALU memakai `this.app.root` — tidak ada variabel `root` bebas yang
 *     bisa undefined di scope lain.
 *   - `onMaterialChanged()` memanggil `mat.update()` LALU menempelkan ulang
 *     material ke setiap meshInstance (termasuk anak mesh hasil split), karena
 *     meshInstance menyimpan referensi material sendiri.
 *
 * Adapter ini hanya MEMANTULKAN dokumen ke GPU. Semua data tetap di engine.
 */
(function (g) {
    'use strict';

    var Core = g.VtfEngineCore;
    if (!Core) {
        console.error('[app_adapter] VtfEngineCore belum dimuat — periksa urutan <script> di app.html');
        return;
    }

    function getPc() {
        return (typeof pc !== 'undefined') ? pc : g.pc;
    }

    function MeshBaker(app) {
        this.app = app;
        this.cache = Object.create(null);
    }

    MeshBaker.prototype.build = function (kind, params) {
        var key = kind + ':' + JSON.stringify(params || {});
        if (this.cache[key]) return this.cache[key];
        var geo = Core.geometry.build(kind, params || {});
        var device = this.app.graphicsDevice;
        var mesh = new (getPc().Mesh)(device);
        mesh.setPositions(geo.positions);
        mesh.setNormals(geo.normals);
        mesh.setUvs(0, geo.uvs);
        var maxIdx = 0;
        for (var i = 0; i < geo.indices.length; i++) if (geo.indices[i] > maxIdx) maxIdx = geo.indices[i];
        mesh.setIndices(maxIdx > 65535 ? new Uint32Array(geo.indices) : new Uint16Array(geo.indices));
        mesh.update(getPc().PRIMITIVE_TRIANGLES);
        if (typeof getPc().BoundingBox !== 'undefined') {
            try { mesh.aabb = getPc().BoundingBox.fromMesh(mesh); } catch (e) {}
        }
        this.cache[key] = { mesh: mesh, geo: geo };
        return this.cache[key];
    };

    MeshBaker.prototype.clear = function () {
        this.cache = Object.create(null);
    };

    function PlayCanvasAdapter(opts) {
        opts = opts || {};
        this.name = 'playcanvas';
        this.app = opts.app || null;
        this.baker = null;
        this.nodes = Object.create(null);   // nodeId -> pc.Entity
        this.materials = Object.create(null); // materialId -> pc.StandardMaterial
        this._batchDepth = 0;
        this._pending = [];
        this._listeners = [];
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
    };

    // ------------------------------------------------------------ material

    PlayCanvasAdapter.prototype._material = function (matDoc) {
        if (!matDoc) return null;
        var cached = this.materials[matDoc.id];
        var pcRef = getPc();
        if (!cached) {
            cached = new pcRef.StandardMaterial();
            this.materials[matDoc.id] = cached;
        }
        var d = matDoc.diffuse || [0.6, 0.3, 0.9];
        cached.diffuse = new pcRef.Color(d[0], d[1], d[2], matDoc.opacity === undefined ? 1 : matDoc.opacity);
        cached.gloss = matDoc.gloss === undefined ? 0.5 : matDoc.gloss;
        cached.metalness = matDoc.metalness === undefined ? 0 : matDoc.metalness;
        if (matDoc.emissive && (matDoc.emissive[0] + matDoc.emissive[1] + matDoc.emissive[2]) > 0) {
            cached.emissive = new pcRef.Color(matDoc.emissive[0], matDoc.emissive[1], matDoc.emissive[2]);
        }
        if (matDoc.opacity !== undefined && matDoc.opacity < 1) {
            cached.opacity = matDoc.opacity;
            cached.blendType = pcRef.BLEND_NORMAL;
            cached.depthWrite = false;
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
        var entity = node ? this.nodes[node.id] : null;
        var targets = entity ? [entity] : Object.keys(this.nodes).map(function (k) { return undefined; }, this);
        if (!entity) {
            var self = this;
            targets = Object.keys(this.nodes).map(function (id) { return self.nodes[id]; });
        }
        var self2 = this;
        targets.forEach(function (ent) {
            if (!ent || !ent.render) return;
            // hanya sentuh entity yang memang memakai material ini
            if (node && ent !== self2.nodes[node.id]) return;
            var mis = ent.render.meshInstances || [];
            mis.forEach(function (mi) {
                if (mi.material === mat || !node) mi.material = mat;
            });
            if (mis.length === 0 && node) ent.render.material = mat;
        });
        // Pastikan material yang berubah benar-benar dipakai ulang oleh semua
        // meshInstance anak (mis. objek hasil Split Material).
        if (entity && entity.render && entity.render.meshInstances) {
            entity.render.meshInstances.forEach(function (mi) { mi.material = mat; });
        }
        this._emit('material', { id: matDoc.id, node: node && node.name });
    };

    // ---------------------------------------------------------------- node

    PlayCanvasAdapter.prototype._entityFor = function (node) {
        return this.nodes[node.id] || null;
    };

    PlayCanvasAdapter.prototype.onNodeCreated = function (node, doc) {
        var app = this._app();
        if (!app || !app.root) return null;
        var pcRef = getPc();
        var entity;
        var existing = this._findByName(node.name, app);
        if (existing && !existing.__vtfNodeId) {
            entity = existing; // adopsi entitas yang sudah dibuat jalur lama
        } else {
            entity = new pcRef.Entity(node.name);
        }
        entity.name = node.name;
        entity.__vtfNodeId = node.id;

        if (node.geometry && node.geometry.kind && !entity.render) {
            this._attachMesh(entity, node, doc);
        }
        if (!entity.render && node.type !== 'group' && node.geometry) {
            this._attachMesh(entity, node, doc);
        }
        // Grup (termasuk root avatar) sengaja TIDAK diberi komponen render:
        // tidak terlihat, tapi transform-nya memutar seluruh anak.
        this._applyTransform(entity, node);
        this._applyParent(entity, node);

        this.nodes[node.id] = entity;
        this._emit('create', node.name);
        return entity;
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

    PlayCanvasAdapter.prototype._attachMesh = function (entity, node, doc) {
        var pcRef = getPc();
        if (!this.baker) this.baker = new MeshBaker(this._app());
        var built = this.baker.build(node.geometry.kind, node.geometry.params || {});
        var matDoc = null;
        if (doc && Array.isArray(doc.materials)) {
            matDoc = doc.materials.find(function (m) { return m.id === node.material; }) || null;
        }
        var mat = this._material(matDoc) || new pcRef.StandardMaterial();
        entity.addComponent('render', { type: 'asset', castShadows: false, receiveShadows: false });
        var mi = new pcRef.MeshInstance(built.mesh, mat);
        if (typeof pcRef.BoundingBox !== 'undefined') {
            try { mi.aabb = pcRef.BoundingBox.fromMesh(built.mesh); } catch (e) {}
        }
        entity.render.meshInstances = [mi];
        entity.__vtfGeo = built.geo;
    };

    PlayCanvasAdapter.prototype._applyTransform = function (entity, node) {
        var t = node.transform;
        if (typeof entity.setPosition === 'function') entity.setPosition(t.position[0], t.position[1], t.position[2]);
        if (typeof entity.setEulerAngles === 'function') entity.setEulerAngles(t.rotation[0], t.rotation[1], t.rotation[2]);
        if (typeof entity.setLocalScale === 'function') entity.setLocalScale(t.scale[0], t.scale[1], t.scale[2]);
        entity.enabled = node.visible !== false;
    };

    PlayCanvasAdapter.prototype._applyParent = function (entity, node) {
        var app = this._app();
        if (!app || !app.root) return;
        var parent = node.parent ? this.nodes[node.parent] : null;
        if (parent && parent !== entity) {
            parent.addChild(entity);
        } else if (entity.parent !== app.root) {
            app.root.addChild(entity);
        }
    };

    PlayCanvasAdapter.prototype.onNodeUpdated = function (node) {
        var ent = this.nodes[node.id];
        if (!ent) return;
        this._applyTransform(ent, node);
        if (node.geometry && node.geometry.kind && ent.render) {
            // ganti geometri bila parameter berubah
            var sig = node.geometry.kind + JSON.stringify(node.geometry.params || {});
            if (ent.__vtfGeoSig !== sig) {
                this._attachMesh(ent, node, this._docRef);
                ent.__vtfGeoSig = sig;
            }
        } else if (node.geometry && node.geometry.kind && !ent.render) {
            this._attachMesh(ent, node, this._docRef);
        }
        this._emit('update', node.name);
    };

    PlayCanvasAdapter.prototype.onNodeRemoved = function (id) {
        var ent = this.nodes[id];
        if (ent) {
            try {
                if (ent.render) ent.removeComponent('render');
                ent.destroy();
            } catch (e) {}
            delete this.nodes[id];
        }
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

    PlayCanvasAdapter.prototype.onSceneLoaded = function (doc) {
        this._docRef = doc;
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
            if (!ok) this._emit('batch:failed', null);
        }
    };

    PlayCanvasAdapter.prototype.dispose = function () {
        var self = this;
        Object.keys(this.nodes).forEach(function (id) { self.onNodeRemoved(id); });
        this.materials = Object.create(null);
    };

    g.VtfPlayCanvasAdapter = PlayCanvasAdapter;
})(typeof globalThis !== 'undefined' ? globalThis : this);
