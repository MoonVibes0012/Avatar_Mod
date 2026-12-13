/* ===== VTuber Forge — js/engine/save_bridge.js =====
 * Jembatan antara scene PlayCanvas yang sedang hidup dan dokumen vtf-engine/2.
 *
 * Satu-satunya tempat konversi entity <-> node. Tidak ada lagi format kedua:
 * file simpan, stack undo, CLI, dan MCP semuanya membaca/menulis dokumen v2.
 */
(function (g) {
    'use strict';

    var Core = g.VtfEngineCore;
    if (!Core) {
        console.error('[save_bridge] VtfEngineCore belum dimuat');
        return;
    }

    function pcApp() {
        return (typeof g.getPcApp === 'function') ? g.getPcApp() : g.app;
    }

    function listObjects() {
        return (g.S && Array.isArray(g.S.objects)) ? g.S.objects : [];
    }

    function vec(v, dflt) {
        if (!v) return dflt.slice();
        if (Array.isArray(v)) return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
        if (typeof v.x === 'number') return [v.x, v.y, v.z];
        if (typeof v.r === 'number') return [v.r, v.g, v.b];
        return dflt.slice();
    }

    function entityMaterial(entity) {
        if (!entity || !entity.render) return null;
        var mat = entity.render.material;
        if (Array.isArray(mat)) mat = mat[0];
        if (!mat && entity.render.meshInstances && entity.render.meshInstances.length) {
            mat = entity.render.meshInstances[0].material;
        }
        return mat || null;
    }

    function morphInfo(entity) {
        var api = g.VtfModelExpressionApi;
        if (api && typeof api.getMorphSlots === 'function') {
            try {
                var slots = api.getMorphSlots(entity);
                if (slots && slots.length) {
                    return {
                        names: slots.map(function (s, i) {
                            return s.displayName || s.targetName || ('Shape_' + i);
                        }),
                        weights: slots.map(function (s, i) {
                            var w = (typeof api.getMorphWeight === 'function') ? api.getMorphWeight(entity, i) : 0;
                            return Number(w) || 0;
                        })
                    };
                }
            } catch (e) {}
        }
        if (entity && entity._morphInstance && Array.isArray(entity._morphNames)) {
            return {
                names: entity._morphNames.slice(),
                weights: entity._morphNames.map(function (_, i) {
                    try { return entity._morphInstance.getWeight ? entity._morphInstance.getWeight(i) : 0; } catch (e) { return 0; }
                })
            };
        }
        return { names: (entity && entity._morphNames) || [], weights: [] };
    }

    function boneStates(entity) {
        if (g.SceneSerializer && typeof g.SceneSerializer.extractBoneStates === 'function') {
            try { return g.SceneSerializer.extractBoneStates(entity) || []; } catch (e) { return []; }
        }
        return [];
    }

    /**
     * Bangun dokumen v2 dari scene hidup.
     * `includeMesh` menyertakan data vertex untuk objek custom (agar undo
     * benar-benar mengembalikan bentuk mesh, bukan kotak kosong).
     */
    function toDocument(opts) {
        opts = opts || {};
        var includeMesh = opts.includeMesh !== false;
        var objects = listObjects();
        var doc = Core.schema.createDocument({
            name: (g.S && g.S.sceneName) || 'VTuber Forge Scene'
        });
        doc.materials = [Core.schema.defaultMaterial({ id: 'mat-default', name: 'Default' })];
        var mats = Object.create(null);
        mats['mat-default'] = doc.materials[0];

        objects.forEach(function (ent, idx) {
            if (!ent) return;
            if (!ent.__vtfNodeId) {
                ent.__vtfNodeId = Core.schema.newId('node');
            }
            var mat = entityMaterial(ent);
            var matId = 'mat-default';
            if (mat) {
                var key = ent.__vtfNodeId + '-mat';
                if (!mats[key]) {
                    var md = Core.schema.defaultMaterial({
                        id: key,
                        name: (ent.name || 'Obj') + ' Mat',
                        diffuse: vec(mat.diffuse, [0.6, 0.3, 0.9]).slice(0, 3),
                        gloss: (typeof mat.gloss === 'number') ? mat.gloss : 0.5,
                        metalness: (typeof mat.metalness === 'number') ? mat.metalness : 0,
                        opacity: (typeof mat.opacity === 'number') ? mat.opacity : 1
                    });
                    if (mat.diffuseMap) md.texture = 'embedded';
                    mats[key] = md;
                    doc.materials.push(md);
                }
                matId = key;
            }

            var kind = ent.__vtfKind
                || (ent.render && ent.render.type && ent.render.type !== 'asset' ? ent.render.type : null)
                || (ent._isGLB || ent._gltfJson ? 'imported' : 'box');
            var hasMesh = Array.isArray(ent._meshCache) && ent._meshCache.length > 0;

            var node = {
                id: ent.__vtfNodeId,
                name: ent.name || ('Obj-' + idx),
                type: ent._isVtfGroup || !ent.render ? 'group' : 'mesh',
                parent: (ent.parent && ent.parent.__vtfNodeId && ent.parent !== pcApp().root) ? ent.parent.__vtfNodeId : null,
                visible: ent.enabled !== false,
                tags: [],
                transform: {
                    position: vec(ent.getPosition && ent.getPosition(), [0, 0, 0]),
                    rotation: vec(ent.getEulerAngles && ent.getEulerAngles(), [0, 0, 0]),
                    scale: vec(ent.getLocalScale && ent.getLocalScale(), [1, 1, 1])
                },
                geometry: ent.render ? { kind: hasMesh ? 'custom' : kind, params: ent.__vtfParams || {} } : null,
                material: matId,
                morph: morphInfo(ent),
                rig: (ent._isGLB || ent._gltfJson || ent._isVtfModelRoot)
                    ? { hasSkeleton: true, boneStates: boneStates(ent), bones: [] }
                    : null,
                mesh: (includeMesh && hasMesh) ? { meshDataArr: ent._meshCache } : null,
                flags: {
                    animSpin: !!ent._animSpin,
                    animPulse: !!ent._animPulse,
                    animWobble: !!ent._animWobble,
                    isBoneHelper: !!ent._isBoneHelper,
                    isSkinned: !!(ent._isGLB || ent._gltfJson || ent._isVtfModelRoot),
                    isAvatarRoot: !!ent.__vtfAvatarRoot
                }
            };
            if (ent._isGLB || ent._gltfJson) node.tags.push('imported');
            if (ent.__vtfAvatarRoot) node.tags.push('avatar-root');
            doc.nodes.push(node);
        });

        doc.meta.revision = ((g.S && g.S.revision) || 0) + 1;
        if (g.S && typeof g.S.maxId === 'number') doc.meta.maxId = g.S.maxId;
        return doc;
    }

    /**
     * Terapkan dokumen ke scene hidup. Menggunakan jalur rekonstruksi yang
     * sudah teruji (tombstone rig, reuse entity VRM) lewat history.js.
     */
    function applyDocument(doc) {
        if (!doc) return false;
        var arr = Core.schema.toLegacyNodes(doc);
        if (typeof g.__vtfApplyNodesArray === 'function') {
            var ok = g.__vtfApplyNodesArray(arr, true);
            syncNames(doc);
            return ok;
        }
        console.warn('[save_bridge] __vtfApplyNodesArray belum tersedia');
        return false;
    }

    /** Samakan __vtfNodeId entity dengan id node dokumen setelah rebuild. */
    function syncNames(doc) {
        var objects = listObjects();
        var byName = Object.create(null);
        doc.nodes.forEach(function (n) { byName[n.name] = n; });
        objects.forEach(function (ent) {
            var n = byName[ent.name];
            if (n) ent.__vtfNodeId = n.id;
        });
    }

    /** Simpan dokumen sebagai sumber kebenaran engine tanpa rebuild scene. */
    function adopt(doc) {
        if (g.VtfEngine && g.VtfEngine.scene) {
            g.VtfEngine.scene.doc = doc;
            g.VtfEngine.scene.selectedId = null;
        }
    }

    function toJSON(opts) {
        return Core.io.serialize(toDocument(opts), { pretty: true });
    }

    var api = {
        toDocument: toDocument,
        applyDocument: applyDocument,
        adopt: adopt,
        toJSON: toJSON,
        serialize: Core.io.serialize,
        parse: Core.io.parse,
        toLegacyNodes: Core.schema.toLegacyNodes
    };

    g.VtfSave = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
