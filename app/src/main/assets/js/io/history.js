/* ===== VTuber Forge — js/io/history.js ===== */
// Manajemen undo/redo stack dan pemulihan state scene (mendukung tombstone rig VRM/GLB saat Delete -> Undo)

(function () {
    'use strict';

    function setHistoryStatus(msg) {
        const el = document.getElementById('status');
        if (el) el.textContent = msg;
    }

    function logHistory(msg) {
        if (typeof window.dbg === 'function') {
            try { window.dbg(msg); } catch (e) {}
        } else if (typeof console !== 'undefined') {
            console.log(msg);
        }
    }

    function getHistoryApp() {
        if (typeof window.getPcApp === 'function') {
            const pcApp = window.getPcApp();
            if (pcApp) return pcApp;
        }
        if (typeof window.app !== 'undefined' && window.app) return window.app;
        try {
            if (typeof app !== 'undefined' && app) return app;
        } catch (e) {}
        return null;
    }

    function getSceneStateSafe() {
        if (typeof window.S !== 'undefined' && window.S) return window.S;
        try {
            if (typeof S !== 'undefined' && S) return S;
        } catch (e) {}
        return null;
    }

    function callGlobalFn(name, ...args) {
        if (typeof window[name] === 'function') {
            return window[name](...args);
        }
        try {
            const fn = Function('"use strict"; return (typeof ' + name + ' === "function") ? ' + name + ' : null;')();
            if (typeof fn === 'function') return fn(...args);
        } catch (e) {}
        return undefined;
    }

    function getUndoStack() {
        if (!Array.isArray(window.undoStack)) window.undoStack = [];
        return window.undoStack;
    }

    function getRedoStack() {
        if (!Array.isArray(window.redoStack)) window.redoStack = [];
        return window.redoStack;
    }

    function getTombstoneStore() {
        if (!(window.__vtfRiggedTombstones instanceof Map)) {
            window.__vtfRiggedTombstones = new Map();
        }
        return window.__vtfRiggedTombstones;
    }

    // ===== Baseline riwayat =====
    // Baseline adalah snapshot keadaan "sebelum edit pertama". Tanpa ini, saveState() pertama hanya
    // menghasilkan satu entri sehingga triggerUndo() menolak (length <= 1) dan edit pertama user
    // tidak bisa dibatalkan. Baseline dibuat ulang setiap kali scene diganti secara menyeluruh:
    // init, import model, Load Scene, dan New Scene.
    const IMPORT_BASELINE_TTL_MS = 120000; // 2 menit: import yang gagal tidak boleh meracuni riwayat

    function takeImportBaselineFlag() {
        const flag = window.__vtfImportBaselinePending;
        if (!flag) return false;
        window.__vtfImportBaselinePending = null;
        const at = (typeof flag === 'number') ? flag : 0;
        if (!at || (Date.now() - at) > IMPORT_BASELINE_TTL_MS) return false;
        return true;
    }

    function resetHistoryBaseline(reason) {
        const uStack = getUndoStack();
        const rStack = getRedoStack();
        if (!window.VtfSave || !window.VtfEngine) {
            logHistory('Baseline riwayat ditunda: engine/vtf-save belum siap (' + (reason || 'init') + ')');
            return false;
        }
        try {
            const doc = (window.VtfSave)
                ? window.VtfSave.toDocument({ includeMesh: true })
                : null;
            if (!doc || !window.VtfEngine) {
                logHistory('Baseline ditunda: engine belum siap');
                return false;
            }
            window.VtfSave.adopt(doc);
            uStack.length = 0;
            rStack.length = 0;
            uStack.push(doc);
            window.VtfEngine.history.reset(doc, reason || 'baseline');
            window.__vtfImportBaselinePending = null;
            logHistory('Baseline riwayat dibuat: ' + (reason || 'init'));
            return true;
        } catch (e) {
            logHistory('resetHistoryBaseline gagal: ' + (e && e.message ? e.message : e));
            return false;
        }
    }
    window.resetHistoryBaseline = resetHistoryBaseline;

    function pruneUnreferencedTombstones() {
        const store = getTombstoneStore();
        if (store.size === 0) return;

        const referencedNames = new Set();
        const collectFromStack = (stack) => {
            for (let i = 0; i < stack.length; i++) {
                try {
                    const parsed = parseAnySnapshot(stack[i]);
                    if (Array.isArray(parsed)) {
                        parsed.forEach((it) => {
                            if (it && it.name) referencedNames.add(it.name);
                        });
                    }
                } catch (e) {}
            }
        };

        collectFromStack(getUndoStack());
        collectFromStack(getRedoStack());

        store.forEach((ent, key) => {
            if (!referencedNames.has(key)) {
                store.delete(key);
                if (ent) {
                    if (window.VrmPartExtractor && typeof window.VrmPartExtractor.disposeForEntity === 'function') {
                        try { window.VrmPartExtractor.disposeForEntity(ent); } catch (e) {}
                    }
                    try { ent.destroy(); } catch (e) {}
                }
            }
        });
    }

    function normalizeCachedMeshList(rawCache) {
        if (window.SceneSerializer && typeof window.SceneSerializer.normalizeMeshCacheArray === 'function') {
            return window.SceneSerializer.normalizeMeshCacheArray(rawCache);
        }
        if (!rawCache) return [];
        const list = Array.isArray(rawCache) ? rawCache : [rawCache];
        const out = [];
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            if (!item || typeof item !== 'object') continue;
            const posSrc = item.pos || item.positions;
            if (!posSrc || !posSrc.length) continue;
            out.push({
                pos: Array.isArray(posSrc) ? posSrc : Array.from(posSrc),
                idx: Array.isArray(item.idx || item.indices) ? (item.idx || item.indices) : Array.from(item.idx || item.indices || []),
                uvs: Array.isArray(item.uvs) ? item.uvs : Array.from(item.uvs || []),
                normals: Array.isArray(item.normals) ? item.normals : Array.from(item.normals || [])
            });
        }
        return out;
    }

    function hasAnySkinnedEntity() {
        const st = getSceneStateSafe();
        if (!st || !Array.isArray(st.objects)) return false;
        return st.objects.some(o => {
            if (!o || typeof o.findComponents !== 'function') return false;
            return o.findComponents('render').some(c =>
                c && Array.isArray(c.meshInstances) && c.meshInstances.some(mi => mi && mi.skinInstance != null)
            );
        });
    }
    window.hasAnySkinnedEntity = hasAnySkinnedEntity;

    function applyMorphWeightsToEntity(entity, morphWeights) {
        if (!entity || !Array.isArray(morphWeights) || morphWeights.length === 0) return;

        const api = window.VtfModelExpressionApi;
        if (api && typeof api.getMorphSlots === 'function' && typeof api.setMorphWeight === 'function') {
            const slots = api.getMorphSlots(entity);
            if (slots.length > 0) {
                for (let i = 0; i < Math.min(slots.length, morphWeights.length); i++) {
                    const rawW = Number(morphWeights[i]);
                    if (isFinite(rawW)) {
                        api.setMorphWeight(entity, i, rawW);
                    }
                }
                return;
            }
        }

        if (entity._morphInstance && typeof entity._morphInstance.setWeight === 'function') {
            for (let i = 0; i < morphWeights.length; i++) {
                const rawW = Number(morphWeights[i]);
                if (!isFinite(rawW)) continue;
                try {
                    entity._morphInstance.setWeight(i, Math.max(0, Math.min(1, rawW)));
                } catch (e) {}
            }
        }
    }

    function applyBoneStatesToEntity(entity, boneStates) {
        if (!entity || !Array.isArray(boneStates) || boneStates.length === 0) return;
        const rig = (typeof window.collectRigFromEntity === 'function')
            ? window.collectRigFromEntity(entity, false)
            : null;
        if (!rig || !rig.hasSkinned || !Array.isArray(rig.bones)) return;

        const byName = new Map();
        rig.bones.forEach((b) => {
            if (b && b.name && !byName.has(b.name)) {
                byName.set(b.name, b);
            }
        });

        boneStates.forEach((bs) => {
            if (!bs) return;
            let targetBone = (typeof bs.index === 'number' && rig.bones[bs.index]) ? rig.bones[bs.index] : null;
            if ((!targetBone || (bs.name && targetBone.name !== bs.name)) && bs.name && byName.has(bs.name)) {
                targetBone = byName.get(bs.name);
            }
            if (!targetBone) return;

            if (Array.isArray(bs.pos) && bs.pos.length >= 3 && typeof targetBone.setLocalPosition === 'function') {
                targetBone.setLocalPosition(bs.pos[0] || 0, bs.pos[1] || 0, bs.pos[2] || 0);
            }
            if (Array.isArray(bs.rot) && bs.rot.length >= 3 && typeof targetBone.setLocalEulerAngles === 'function') {
                targetBone.setLocalEulerAngles(bs.rot[0] || 0, bs.rot[1] || 0, bs.rot[2] || 0);
            }
            if (Array.isArray(bs.scale) && bs.scale.length >= 3 && typeof targetBone.setLocalScale === 'function') {
                targetBone.setLocalScale(
                    isFinite(bs.scale[0]) ? bs.scale[0] : 1,
                    isFinite(bs.scale[1]) ? bs.scale[1] : 1,
                    isFinite(bs.scale[2]) ? bs.scale[2] : 1
                );
            }
        });
    }

    function applyCommonSnapshotState(entity, item) {
        if (!entity || !item) return;
        const p = Array.isArray(item.pos) ? item.pos : [0, 0, 0];
        const r = Array.isArray(item.rot) ? item.rot : [0, 0, 0];
        const s = Array.isArray(item.scale) ? item.scale : [1, 1, 1];
        entity.setPosition(p[0] || 0, p[1] || 0, p[2] || 0);
        entity.setEulerAngles(r[0] || 0, r[1] || 0, r[2] || 0);
        entity.setLocalScale(s[0] || 1, s[1] || 1, s[2] || 1);

        if (Array.isArray(item.boneStates) && item.boneStates.length > 0) {
            applyBoneStatesToEntity(entity, item.boneStates);
        }
        if (Array.isArray(item.morphWeights) && item.morphWeights.length > 0) {
            applyMorphWeightsToEntity(entity, item.morphWeights);
        }

        entity._animSpin = !!item.animSpin;
        entity._animPulse = !!item.animPulse;
        entity._animWobble = !!item.animWobble;
        entity._baseScale = Array.isArray(item.baseScale)
            ? new pc.Vec3(item.baseScale[0] || 1, item.baseScale[1] || 1, item.baseScale[2] || 1)
            : entity.getLocalScale().clone();
        entity._baseRot = Array.isArray(item.baseRot)
            ? new pc.Vec3(item.baseRot[0] || 0, item.baseRot[1] || 0, item.baseRot[2] || 0)
            : entity.getEulerAngles().clone();
    }

    /**
     * Memulihkan state scene dari JSON snapshot:
     * - Jika entitas VRM/GLB masih aktif di scene atau tersimpan di tombstone Undo, pulihkan instance rig aslinya.
     * - Jika file model VRM sumber tidak tersedia (misal Load JSON dari file eksternal), tolak rekonstruksi
     *   mesh statis palsu dan laporkan keterbatasannya secara jujur.
     */
    /**
     * Menerima dokumen vtf-engine/2 (string/objek) ATAU array legacy.
     * Selalu mengembalikan array node gaya runtime untuk rekonstruksi entitas.
     */
    function parseAnySnapshot(input) {
        try {
            var doc;
            if (typeof input === 'string') {
                doc = window.VtfSave ? window.VtfSave.parse(input) : JSON.parse(input);
            } else {
                doc = input;
            }
            if (Array.isArray(doc)) {
                doc = window.VtfEngineCore.schema.migrateLegacy(doc);
            }
            if (doc && doc.schema === 'vtf-engine/2') {
                return window.VtfEngineCore.schema.toLegacyNodes(doc);
            }
            return Array.isArray(doc) ? doc : null;
        } catch (e) {
            logHistory('Gagal parse snapshot: ' + e.message);
            return null;
        }
    }

    function applyNodesArray(arr, skipClearRedo) {
        const pcApp = getHistoryApp();
        const st = getSceneStateSafe();
        if (!pcApp || !pcApp.root || !st) return false;
        if (!Array.isArray(arr)) {
            logHistory("Format state tidak valid: bukan array.");
            return false;
        }

        callGlobalFn('selectObject', null);
        callGlobalFn('resetMode');

        const tombstones = getTombstoneStore();
        const liveRiggedMap = new Map();
        (st.objects || []).forEach((o) => {
            if (o && (o._isGLB || o._isVtfModelRoot || o._gltfJson) && o.name && !liveRiggedMap.has(o.name)) {
                liveRiggedMap.set(o.name, o);
            }
        });

        const reusedEntities = new Set();
        const nextObjects = [];
        let skippedUnbackedVrmCount = 0;
        const skippedVrmNames = [];

        arr.forEach(item => {
            if (!item || typeof item !== 'object') return;

            // 1a. Entitas VRM/GLB masih aktif di scene
            if (item.name && liveRiggedMap.has(item.name) && !reusedEntities.has(liveRiggedMap.get(item.name))) {
                const existingRigEnt = liveRiggedMap.get(item.name);
                reusedEntities.add(existingRigEnt);
                applyCommonSnapshotState(existingRigEnt, item);
                nextObjects.push(existingRigEnt);
                return;
            }

            // 1b. Entitas VRM/GLB tersimpan di tombstone akibat Delete/New Scene -> pulihkan kembali ke scene
            if (item.name && tombstones.has(item.name)) {
                const restoredEnt = tombstones.get(item.name);
                tombstones.delete(item.name);
                if (restoredEnt) {
                    reusedEntities.add(restoredEnt);
                    restoredEnt.enabled = true;
                    if (!restoredEnt.parent) {
                        pcApp.root.addChild(restoredEnt);
                    }
                    applyCommonSnapshotState(restoredEnt, item);
                    nextObjects.push(restoredEnt);
                    return;
                }
            }

            // 2. Snapshot VRM/GLB eksternal tanpa instance biner di sesi ini
            if (item.hasSkeleton || item.isVrmOrGlb) {
                skippedUnbackedVrmCount++;
                skippedVrmNames.push(item.sourceFileName || item.name || 'Model_VRM');
                return;
            }

            // 3. Rekonstruksi objek primitif / custom mesh non-rigged
            const e = new pc.Entity(item.name || 'Obj');
            const m = new pc.StandardMaterial();
            const c = Array.isArray(item.color) ? item.color : [0.5, 0.5, 0.5];
            m.diffuse = new pc.Color(c[0] || 0.5, c[1] || 0.5, c[2] || 0.5);
            m.gloss = (typeof item.rough === 'number') ? item.rough : 0.5;
            m.metalness = (typeof item.metal === 'number') ? item.metal : 0;
            if (typeof m.update === 'function') m.update();

            let cachedMeshData = normalizeCachedMeshList(item.meshDataArr);
            if (cachedMeshData.length === 0 && item.name && window.meshCachePool && typeof window.meshCachePool.get === 'function' && window.meshCachePool.has(item.name)) {
                cachedMeshData = normalizeCachedMeshList(window.meshCachePool.get(item.name));
            }

            if ((item.type === 'custom' || cachedMeshData.length > 0) && cachedMeshData.length > 0 && pcApp.graphicsDevice) {
                e.addComponent('render', { type: 'asset', castShadows: false });
                const mis = [];
                cachedMeshData.forEach(md => {
                    if (!md || !md.pos || !md.pos.length) return;
                    const mesh = new pc.Mesh(pcApp.graphicsDevice);
                    mesh.setPositions(new Float32Array(md.pos));
                    if (md.idx && md.idx.length) {
                        const maxIdx = md.idx.reduce((a, b) => Math.max(a, b), 0);
                        mesh.setIndices(maxIdx > 65535 ? new Uint32Array(md.idx) : new Uint16Array(md.idx));
                    }
                    if (md.uvs && md.uvs.length) mesh.setUvs(0, new Float32Array(md.uvs));
                    if (md.normals && md.normals.length) mesh.setNormals(new Float32Array(md.normals));
                    else if (typeof mesh.calculateNormals === 'function') mesh.calculateNormals();
                    mesh.update(pc.PRIMITIVE_TRIANGLES);

                    const mi = new pc.MeshInstance(mesh, m);
                    if (typeof pc.BoundingBox !== 'undefined') {
                        mi.aabb = pc.BoundingBox.fromMesh(mesh);
                    }
                    mis.push(mi);
                });
                e.render.meshInstances = mis;
                e._meshCache = cachedMeshData;
            } else if (item.type === 'group' || item.isAvatarRoot) {
                // Grup tak terlihat (root avatar): tanpa komponen render,
                // dipakai sebagai poros animasi spin/pulse.
                e._isVtfGroup = true;
                if (item.isAvatarRoot) e.__vtfAvatarRoot = true;
            } else {
                // Semua primitif dibangun dari geometri engine (winding & limit
                // sama dengan CLI). Tipe bawaan PlayCanvas hanya fallback.
                const kind = (item.type && item.type !== 'custom' && item.type !== 'asset') ? item.type : 'box';
                const Core = window.VtfEngineCore;
                if (Core && Core.geometry && Core.geometry.kindExists(kind) && pcApp.graphicsDevice) {
                    const geo = Core.geometry.build(kind, item.params || {});
                    const mesh = new pc.Mesh(pcApp.graphicsDevice);
                    mesh.setPositions(geo.positions);
                    mesh.setNormals(geo.normals);
                    mesh.setUvs(0, geo.uvs);
                    let maxIdx = 0;
                    for (let gi = 0; gi < geo.indices.length; gi++) if (geo.indices[gi] > maxIdx) maxIdx = geo.indices[gi];
                    mesh.setIndices(maxIdx > 65535 ? new Uint32Array(geo.indices) : new Uint16Array(geo.indices));
                    mesh.update(pc.PRIMITIVE_TRIANGLES);
                    e.addComponent('render', { type: 'asset', castShadows: false });
                    const mi = new pc.MeshInstance(mesh, m);
                    if (typeof pc.BoundingBox !== 'undefined') {
                        try { mi.aabb = pc.BoundingBox.fromMesh(mesh); } catch (err) {}
                    }
                    e.render.meshInstances = [mi];
                } else {
                    const primType = ['box', 'sphere', 'cylinder', 'cone', 'capsule', 'plane'].indexOf(kind) !== -1 ? kind : 'box';
                    e.addComponent('render', { type: primType, castShadows: false });
                    e.render.material = m;
                }
            }

            if (Array.isArray(item.morphNames) && item.morphNames.length > 0) {
                e._morphNames = item.morphNames.slice();
            }

            applyCommonSnapshotState(e, item);

            pcApp.root.addChild(e);
            nextObjects.push(e);
        });

        // Tangani entitas lama yang tidak ada di snapshot tujuan
        (st.objects || []).forEach(o => {
            if (!o || reusedEntities.has(o)) return;
            if (o._isGLB || o._isVtfModelRoot || o._gltfJson) {
                // Simpan ke tombstone jika beralih via Undo/Redo (misal Redo Delete)
                if (o.parent) {
                    try { o.parent.removeChild(o); } catch (e) {}
                }
                o.enabled = false;
                tombstones.set(o.name || ('Model_' + Date.now()), o);
                return;
            }
            if (typeof window.destroyEntity === 'function') {
                window.destroyEntity(o);
            } else if (typeof o.destroy === 'function') {
                o.destroy();
            }
        });

        st.objects = nextObjects;
        if (Array.isArray(st.objs) && st.objs !== st.objects) {
            st.objs = st.objects;
        }

        if (!skipClearRedo) {
            getRedoStack().length = 0;
        }
        pruneUnreferencedTombstones();

        callGlobalFn('updateTree');
        if (st.objects.length > 0) {
            callGlobalFn('selectObject', st.objects[st.objects.length - 1]);
        }

        if (skippedUnbackedVrmCount > 0) {
            const warnMsg = `⚠ ${skippedUnbackedVrmCount} model VRM/GLB (${skippedVrmNames.join(', ')}) tidak dapat direkonstruksi dari JSON saja karena rig & tekstur berada di file biner asli. Silakan import ulang file .VRM/.GLB tersebut terlebih dahulu.`;
            logHistory(warnMsg);
            setHistoryStatus(warnMsg);
        }

        return true;
    }
    window.__vtfApplyNodesArray = applyNodesArray;

    function loadState(stateStr, skipClearRedo) {
        const arr = parseAnySnapshot(stateStr);
        if (!arr) return false;
        return applyNodesArray(arr, skipClearRedo);
    }
    window.loadState = loadState;

    function applySnapshotOverlayToLoadedModels(stateStr) {
        const st = getSceneStateSafe();
        if (!st || !Array.isArray(st.objects)) return 0;
        let arr;
        try {
            arr = parseAnySnapshot(stateStr);
        } catch (e) {
            return 0;
        }
        if (!Array.isArray(arr)) return 0;

        let appliedCount = 0;
        arr.forEach((item) => {
            if (!item || (!item.hasSkeleton && !item.isVrmOrGlb)) return;
            const match = st.objects.find((o) =>
                o && (
                    o.name === item.name ||
                    (item.sourceFileName && o._sourceFileName === item.sourceFileName)
                )
            );
            if (match) {
                applyCommonSnapshotState(match, item);
                appliedCount++;
            }
        });
        if (appliedCount > 0 && st.selected) {
            callGlobalFn('selectObject', st.selected);
        }
        return appliedCount;
    }
    window.applySnapshotOverlayToLoadedModels = applySnapshotOverlayToLoadedModels;

    /**
     * Satu jalur simpan state (Fase 3.1):
     * snapshot = dokumen vtf-engine/2 lengkap, disimpan di SATU stack riwayat
     * milik engine. Tidak ada lagi array snapshot terpisah.
     */
    function saveState(label) {
        if (!window.VtfSave || !window.VtfEngine) return;
        const maxUndo = (window.CONFIG && window.CONFIG.MAX_UNDO) || 40;
        try {
            if (window.VtfEngine.history.limit !== maxUndo) {
                window.VtfEngine.history.limit = maxUndo;
            }
            const doc = window.VtfSave.toDocument({ includeMesh: true });
            window.VtfSave.adopt(doc);

            // Import model adalah titik putus riwayat: snapshot pertama sesudahnya
            // menjadi baseline baru, sehingga Undo tidak menghapus model baru.
            if (takeImportBaselineFlag()) {
                window.VtfEngine.history.reset(doc, 'import');
                pruneUnreferencedTombstones();
                return;
            }
            window.VtfEngine.history.commit(label || 'edit', doc);
            pruneUnreferencedTombstones();
        } catch (e) {
            logHistory("saveState warning: " + e.message);
        }
    }
    window.saveState = saveState;

    function triggerUndo() {
        if (!window.VtfEngine) return;
        const res = window.VtfEngine.history.undo();
        if (res.ok) {
            setHistoryStatus("↶ Undo: " + (res.label || 'edit'));
            syncAppFromEngineDoc();
        } else {
            setHistoryStatus(res.message || "Tidak ada yang bisa di-Undo.");
        }
    }
    window.triggerUndo = triggerUndo;

    function triggerRedo() {
        if (!window.VtfEngine) return;
        const res = window.VtfEngine.history.redo();
        if (res.ok) {
            setHistoryStatus("↷ Redo: " + (res.label || 'edit'));
            syncAppFromEngineDoc();
        } else {
            setHistoryStatus(res.message || "Tidak ada yang bisa di-Redo.");
        }
    }
    window.triggerRedo = triggerRedo;

    function syncAppFromEngineDoc() {
        if (!window.VtfSave || !window.VtfEngine) return;
        window.VtfSave.applyDocument(window.VtfEngine.scene.doc);
        callGlobalFn('updateTree');
        if (window.VtfEngine.scene.selectedId) callGlobalFn('selectObject', window.VtfEngine.scene.selectedId);
    }
    window.syncAppFromEngineDoc = syncAppFromEngineDoc;

    window.triggerUndo = triggerUndo;

    // Baseline awal sesi: setelah seluruh modul lain ter-load, agar edit pertama pada scene
    // kosong (buat objek pertama) tetap bisa di-Undo kembali ke keadaan kosong.
    function initHistoryBaseline() {
        resetHistoryBaseline('init');
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initHistoryBaseline);
    } else {
        setTimeout(initHistoryBaseline, 0);
    }

    logHistory("✅ history.js loaded");
})();
