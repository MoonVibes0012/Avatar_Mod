/* ===== VTuber Forge — js/scene/serialize.js ===== */
// Modul helper serialisasi & parsing snapshot scene (termasuk delta state rig & multi-mesh morph VRM)

(function () {
    'use strict';

    function logSerialize(msg) {
        if (typeof window.dbg === 'function') {
            try { window.dbg(msg); } catch (e) {}
        } else if (typeof console !== 'undefined') {
            console.log(msg);
        }
    }

    function toVec3Array(val, fallback) {
        if (!val) return fallback.slice();
        if (typeof val.toArray === 'function') {
            const arr = val.toArray();
            if (Array.isArray(arr) && arr.length >= 3) {
                return [
                    isFinite(Number(arr[0])) ? Number(arr[0]) : fallback[0],
                    isFinite(Number(arr[1])) ? Number(arr[1]) : fallback[1],
                    isFinite(Number(arr[2])) ? Number(arr[2]) : fallback[2]
                ];
            }
        }
        if (Array.isArray(val) && val.length >= 3) {
            return [
                isFinite(Number(val[0])) ? Number(val[0]) : fallback[0],
                isFinite(Number(val[1])) ? Number(val[1]) : fallback[1],
                isFinite(Number(val[2])) ? Number(val[2]) : fallback[2]
            ];
        }
        if (typeof val.x === 'number' && typeof val.y === 'number' && typeof val.z === 'number') {
            return [
                isFinite(val.x) ? val.x : fallback[0],
                isFinite(val.y) ? val.y : fallback[1],
                isFinite(val.z) ? val.z : fallback[2]
            ];
        }
        return fallback.slice();
    }

    /**
     * Menyeragamkan _meshCache (baik format array maupun objek tunggal) menjadi array [{ pos, idx, uvs, normals }].
     */
    function normalizeMeshCacheArray(rawCache) {
        if (!rawCache) return [];
        const list = Array.isArray(rawCache) ? rawCache : [rawCache];
        const out = [];
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            if (!item || typeof item !== 'object') continue;
            const posSrc = item.pos || item.positions;
            if (!posSrc || !posSrc.length) continue;
            const idxSrc = item.idx || item.indices || [];
            const uvSrc = item.uvs || [];
            const nrmSrc = item.normals || [];
            out.push({
                pos: Array.isArray(posSrc) ? posSrc : Array.from(posSrc),
                idx: Array.isArray(idxSrc) ? idxSrc : Array.from(idxSrc),
                uvs: Array.isArray(uvSrc) ? uvSrc : Array.from(uvSrc),
                normals: Array.isArray(nrmSrc) ? nrmSrc : Array.from(nrmSrc)
            });
        }
        return out;
    }

    /**
     * Mengekstrak seluruh bobot morph lintas semua mesh pada model menggunakan API kanonis.
     */
    function extractMorphWeights(entity) {
        if (!entity) return { names: [], weights: [] };

        const api = window.VtfModelExpressionApi;
        if (api && typeof api.getMorphSlots === 'function') {
            const slots = api.getMorphSlots(entity);
            if (slots.length > 0) {
                const names = [];
                const weights = [];
                for (let i = 0; i < slots.length; i++) {
                    names.push(slots[i].displayName || slots[i].targetName || ('Shape_' + i));
                    weights.push(api.getMorphWeight(entity, i));
                }
                return { names: names, weights: weights };
            }
        }

        if (entity._morphInstance && Array.isArray(entity._morphNames)) {
            const weights = [];
            for (let i = 0; i < entity._morphNames.length; i++) {
                let w = 0;
                try {
                    if (typeof entity._morphInstance.getWeight === 'function') {
                        w = Number(entity._morphInstance.getWeight(i));
                    }
                } catch (e) {
                    w = 0;
                }
                weights.push(isFinite(w) ? Math.max(0, Math.min(1, w)) : 0);
            }
            return { names: entity._morphNames.slice(), weights: weights };
        }

        return { names: [], weights: [] };
    }

    /**
     * Mengekstrak state transformasi seluruh deform bones dalam hierarki rig (identifikasi stabil via index + nama).
     */
    function extractBoneStates(entity) {
        if (!entity) return [];
        const rig = (typeof window.collectRigFromEntity === 'function')
            ? window.collectRigFromEntity(entity, false)
            : null;
        if (!rig || !rig.hasSkinned || !Array.isArray(rig.bones)) return [];

        return rig.bones.map((bone, idx) => {
            if (!bone) return null;
            const pos = typeof bone.getLocalPosition === 'function' ? bone.getLocalPosition() : { x: 0, y: 0, z: 0 };
            const rot = typeof bone.getLocalEulerAngles === 'function' ? bone.getLocalEulerAngles() : { x: 0, y: 0, z: 0 };
            const scl = typeof bone.getLocalScale === 'function' ? bone.getLocalScale() : { x: 1, y: 1, z: 1 };
            return {
                index: idx,
                name: bone.name || ('Bone_' + idx),
                pos: [Number(pos.x) || 0, Number(pos.y) || 0, Number(pos.z) || 0],
                rot: [Number(rot.x) || 0, Number(rot.y) || 0, Number(rot.z) || 0],
                scale: [
                    Number.isFinite(Number(scl.x)) ? Number(scl.x) : 1,
                    Number.isFinite(Number(scl.y)) ? Number(scl.y) : 1,
                    Number.isFinite(Number(scl.z)) ? Number(scl.z) : 1
                ]
            };
        }).filter(Boolean);
    }

    function serializeEntitySnapshot(entity, includeMeshData) {
        if (!entity || typeof entity.getPosition !== 'function') return null;

        const normalizedCache = normalizeMeshCacheArray(entity._meshCache);

        let mat = (entity.render && entity.render.material) ? entity.render.material : null;
        if (Array.isArray(mat)) mat = mat[0];

        const hasTex = !!(mat && mat.diffuseMap !== null && mat.diffuseMap !== undefined);
        const colorArr = hasTex
            ? [0.5, 0.5, 0.5]
            : ((mat && mat.diffuse) ? toVec3Array(mat.diffuse, [0.5, 0.5, 0.5]) : [0.5, 0.5, 0.5]);

        let objType = (entity.render && entity.render.type) ? entity.render.type : 'box';
        if (normalizedCache.length > 0) objType = 'custom';

        const renderComps = typeof entity.findComponents === 'function' ? entity.findComponents('render') : [];
        const hasSkeleton = renderComps.some(comp =>
            comp && Array.isArray(comp.meshInstances) && comp.meshInstances.some(mi => mi && mi.skinInstance != null)
        );
        const isVrmOrGlb = !!(entity._isGLB || entity._isVtfModelRoot || hasSkeleton);

        // Untuk model VRM/GLB skinned, jangan salin array vertex raksasa pada snapshot jika sudah ada sumber/rig
        const meshDataArr = (includeMeshData && !hasSkeleton) ? normalizedCache : [];

        const morphData = extractMorphWeights(entity);
        const boneStates = hasSkeleton ? extractBoneStates(entity) : [];

        return {
            schemaVersion: 2,
            name: entity.name || 'Obj',
            type: objType,
            isVrmOrGlb: isVrmOrGlb,
            vrmVersion: entity._vrmVersion || (entity._vrmMeta && entity._vrmMeta.vrmVersion) || null,
            sourceFileName: entity._sourceFileName || null,
            pos: toVec3Array(entity.getPosition(), [0, 0, 0]),
            rot: toVec3Array(typeof entity.getEulerAngles === 'function' ? entity.getEulerAngles() : null, [0, 0, 0]),
            scale: toVec3Array(typeof entity.getLocalScale === 'function' ? entity.getLocalScale() : null, [1, 1, 1]),
            color: colorArr,
            hasTex: hasTex,
            hasSkeleton: hasSkeleton,
            rough: (mat && typeof mat.gloss === 'number' && isFinite(mat.gloss)) ? mat.gloss : 0.5,
            metal: (mat && typeof mat.metalness === 'number' && isFinite(mat.metalness)) ? mat.metalness : 0,
            meshDataArr: meshDataArr,
            hasMeshCache: normalizedCache.length > 0,
            morphNames: morphData.names,
            morphWeights: morphData.weights,
            boneStates: boneStates,
            animSpin: !!(entity._animSpin),
            animPulse: !!(entity._animPulse),
            animWobble: !!(entity._animWobble),
            baseScale: entity._baseScale ? toVec3Array(entity._baseScale, [1, 1, 1]) : null,
            baseRot: entity._baseRot ? toVec3Array(entity._baseRot, [0, 0, 0]) : null
        };
    }

    function serializeSceneSnapshot(objects, includeMeshData) {
        const list = Array.isArray(objects) ? objects : [];
        const items = [];
        for (let i = 0; i < list.length; i++) {
            try {
                const snap = serializeEntitySnapshot(list[i], !!includeMeshData);
                if (snap) items.push(snap);
            } catch (err) {
                logSerialize("Serialize skip object: " + err.message);
            }
        }
        return JSON.stringify(items);
    }

    function parseSceneSnapshot(jsonStr) {
        if (typeof jsonStr !== 'string' || !jsonStr.trim()) {
            throw new Error("Snapshot kosong.");
        }
        const parsed = JSON.parse(jsonStr);
        if (!Array.isArray(parsed)) {
            throw new Error("Format snapshot harus array.");
        }
        return parsed;
    }

    window.SceneSerializer = {
        toVec3Array: toVec3Array,
        normalizeMeshCacheArray: normalizeMeshCacheArray,
        extractMorphWeights: extractMorphWeights,
        extractBoneStates: extractBoneStates,
        serializeEntitySnapshot: serializeEntitySnapshot,
        serializeSceneSnapshot: serializeSceneSnapshot,
        parseSceneSnapshot: parseSceneSnapshot
    };

    logSerialize("✅ serialize.js loaded");
})();
