/* ===== VTuber Forge — tools/vtf-engine/src/material.js =====
 * Manajemen material lewat satu jalur.
 *
 * Bug fix #2: setiap `material.set()` WAJIB
 *   a. memanggil `mat.update()` (PlayCanvas tidak menerapkan perubahan tanpa ini)
 *   b. menempelkan ulang material ke setiap meshInstance (meshInstance menyimpan
 *      referensi material sendiri; mengganti properti saja tidak cukup setelah
 *      mesh di-split).
 * Di sini bagian itu didelegasikan ke adapter.onMaterialChanged() supaya core
 * tetap bebas dari PlayCanvas.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;
    var Schema = isNode ? require('./schema.js') : g.VtfEngineCore.schema;

    function MaterialSystem(engine) {
        this.engine = engine;
        this.adapter = engine.adapter;
    }

    MaterialSystem.prototype.list = function () {
        return this.engine.scene.doc.materials;
    };

    MaterialSystem.prototype.create = function (props) {
        var mat = Schema.defaultMaterial(props || {});
        this.engine.scene.doc.materials.push(mat);
        if (this.adapter && this.adapter.onMaterialCreated) {
            this.adapter.onMaterialCreated(mat);
        }
        return mat;
    };

    MaterialSystem.prototype.get = function (id) {
        if (!id) return null;
        return this.engine.scene.doc.materials.find(function (m) { return m.id === id || m.name === id; }) || null;
    };

    MaterialSystem.prototype.of = function (target) {
        var node = this.engine.scene.get(target) || (target && target.id ? target : null);
        if (!node) return null;
        return this.get(node.material);
    };

    /**
     * set({ target, diffuse|color, gloss|roughness, metalness, opacity, emissive, texture, unlit, name })
     * target: nama/id node, node object, 'all'/'*', atau id material langsung.
     */
    MaterialSystem.prototype.set = function (opts) {
        opts = opts || {};
        var self = this;
        var targets = this.resolveTargets(opts.target);
        if (targets.length === 0) {
            throw new Error('material.set: target tidak ditemukan (' + opts.target + ')');
        }

        var changed = [];
        targets.forEach(function (node) {
            var mat = self.get(node.material);
            if (!mat) {
                mat = self.create({ name: node.name + ' Mat' });
                node.material = mat.id;
            }
            applyProps(mat, opts);
            changed.push({ node: node, material: mat });
        });

        if (this.adapter && this.adapter.onMaterialChanged) {
            changed.forEach(function (c) {
                self.adapter.onMaterialChanged(c.material, c.node);
            });
        }

        if (this.engine.scene) {
            this.engine.scene.emit('material', changed);
            this.engine.scene.recordUndo('material.set');
        }
        return {
            updated: changed.length,
            targets: changed.map(function (c) { return c.node.name; }),
            materials: changed.map(function (c) { return c.material.id; })
        };
    };

    MaterialSystem.prototype.resolveTargets = function (target) {
        var scene = this.engine.scene;
        if (!target || target === 'all' || target === '*') {
            return scene.doc.nodes.filter(function (n) { return n.material || (n.geometry && n.geometry.kind); });
        }
        var node = scene.get(target);
        if (node) return [node];
        // mungkin id material
        var mat = this.get(target);
        if (mat) {
            return scene.doc.nodes.filter(function (n) { return n.material === mat.id; });
        }
        return [];
    };

    function applyProps(mat, opts) {
        if (opts.diffuse !== undefined || opts.color !== undefined) {
            // Guard NaN: dulu `diffuse:[NaN,0,0]` diterima dan seluruh mesh
            // menjadi hitam tanpa pesan error apa pun.
            var d = Schema.vec3(opts.diffuse || opts.color, mat.diffuse);
            for (var i = 0; i < 3; i++) if (!isFinite(d[i])) d[i] = mat.diffuse[i];
            mat.diffuse = d;
        }
        if (opts.gloss !== undefined) mat.gloss = clamp01(Number(opts.gloss));
        if (opts.roughness !== undefined) mat.gloss = clamp01(1 - Number(opts.roughness));
        if (opts.metalness !== undefined) mat.metalness = clamp01(Number(opts.metalness));
        if (opts.opacity !== undefined) mat.opacity = clamp01(Number(opts.opacity));
        if (opts.emissive !== undefined) mat.emissive = Schema.vec3(opts.emissive, [0, 0, 0]);
        if (opts.texture !== undefined) mat.texture = opts.texture;
        if (opts.unlit !== undefined) mat.unlit = !!opts.unlit;
        if (opts.name !== undefined) mat.name = String(opts.name);
        return mat;
    }

    function clamp01(v) {
        if (!isFinite(v)) return 0;
        return Math.max(0, Math.min(1, v));
    }

    if (isNode) module.exports = { MaterialSystem: MaterialSystem };
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.MaterialSystem = MaterialSystem;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
