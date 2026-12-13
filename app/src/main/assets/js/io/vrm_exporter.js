/* ===== VTuber Forge — js/io/vrm_exporter.js ===== */
// Ekspor geometri mesh statis ke wadah biner GLB 2.0 (mempertahankan transformasi hierarki node & normal matrix)

(function () {
    'use strict';

    function setExportStatus(msg) {
        const el = document.getElementById('status');
        if (el) el.textContent = msg;
    }

    function logVrmExport(msg) {
        if (typeof window.dbg === 'function') {
            try {
                window.dbg(msg);
            } catch (e) {}
        } else if (typeof console !== 'undefined') {
            console.log(msg);
        }
    }

    function getVrmExportApp() {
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

    function getSelectedEntitySafe() {
        if (typeof window.S !== 'undefined' && window.S) return window.S.selected || null;
        try {
            if (typeof S !== 'undefined' && S) return S.selected || null;
        } catch (e) {}
        return null;
    }

    function extractNodeTransform(entity) {
        const nodeTransform = {};
        if (!entity) return nodeTransform;

        try {
            if (typeof entity.getLocalPosition === 'function') {
                const p = entity.getLocalPosition();
                if (p && isFinite(p.x) && isFinite(p.y) && isFinite(p.z)) {
                    nodeTransform.translation = [Number(p.x),
                        Number(p.y),
                        Number(p.z)];
                }
            }
        } catch (e) {}

        try {
            if (typeof entity.getLocalRotation === 'function') {
                const q = entity.getLocalRotation();
                if (q && isFinite(q.x) && isFinite(q.y) && isFinite(q.z) && isFinite(q.w)) {
                    nodeTransform.rotation = [Number(q.x),
                        Number(q.y),
                        Number(q.z),
                        Number(q.w)];
                }
            }
        } catch (e) {}

        try {
            if (typeof entity.getLocalScale === 'function') {
                const s = entity.getLocalScale();
                if (s && isFinite(s.x) && isFinite(s.y) && isFinite(s.z)) {
                    nodeTransform.scale = [Number(s.x),
                        Number(s.y),
                        Number(s.z)];
                }
            }
        } catch (e) {}

        return nodeTransform;
    }

    function collectRenderMeshEntries(rootEntity) {
        const list = [];
        if (!rootEntity) return list;

        const pushComponentMeshes = (rc) => {
            if (!rc || !Array.isArray(rc.meshInstances)) return;
            const nodeEnt = rc.entity || rootEntity;
            if (String(nodeEnt.name || '').indexOf('vtf_anatomy_') === 0) return;
            rc.meshInstances.forEach((mi) => {
                if (mi && mi.mesh) {
                    list.push({
                        meshInstance: mi, entity: nodeEnt
                    });
                }
            });
        };

        if (typeof rootEntity.findComponents === 'function') {
            const comps = rootEntity.findComponents('render') || [];
            comps.forEach(pushComponentMeshes);
        } else if (rootEntity.render) {
            pushComponentMeshes(rootEntity.render);
        }

        return list;
    }

    /**
    * Menghitung matriks transformasi relatif dari node anak ke ruang lokal rootEntity,
    * serta normal matrix (inverse-transpose 3x3) agar normal tetap tegak lurus pada skala non-seragam.
    */
    function computeRelativeTransforms(rootEntity, nodeEntity) {
        const relMat = new pc.Mat4();
        const normalMat = new pc.Mat4();

        if (rootEntity && nodeEntity && rootEntity !== nodeEntity &&
            typeof rootEntity.getWorldTransform === 'function' &&
            typeof nodeEntity.getWorldTransform === 'function') {
            const invRoot = new pc.Mat4();
            invRoot.copy(rootEntity.getWorldTransform()).invert();
            relMat.mul2(invRoot, nodeEntity.getWorldTransform());
        }

        normalMat.copy(relMat).invert().transpose();
        return {
            relMat: relMat,
            normalMat: normalMat
        };
    }

    function buildGlbMeshBuffer(entity) {
        const meshEntries = collectRenderMeshEntries(entity);
        if (meshEntries.length === 0) {
            throw new Error("Objek tidak memiliki mesh.");
        }

        const meshesGltf = [];
        const accessors = [];
        const bufferViews = [];
        const binaryChunks = [];
        let byteOffset = 0;

        const appendBufferChunk = (typedArray, target) => {
            const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
            const paddedLen = Math.ceil(bytes.length / 4) * 4;
            const padded = new Uint8Array(paddedLen);
            padded.set(bytes);
            binaryChunks.push(padded);

            const bvIdx = bufferViews.length;
            bufferViews.push({
                buffer: 0,
                byteOffset: byteOffset,
                byteLength: bytes.length,
                target: target || 34962
            });
            byteOffset += paddedLen;
            return bvIdx;
        };

        const tmpPos = new pc.Vec3();
        const tmpNorm = new pc.Vec3();

        meshEntries.forEach((entry) => {
            const mi = entry.meshInstance;
            const nodeEnt = entry.entity;
            if (!mi || !mi.mesh || !mi.mesh.getPositions || !mi.mesh.getIndices) return;
            const pos = mi.mesh.getPositions();
            const indices = mi.mesh.getIndices();
            if (!pos || !indices || pos.length < 3 || indices.length < 3) return;

            const {
                relMat,
                normalMat
            } = computeRelativeTransforms(entity, nodeEnt);
            const posArr = new Float32Array(pos.length);
            const vCount = Math.floor(posArr.length / 3);
            let minX = Infinity,
            minY = Infinity,
            minZ = Infinity;
            let maxX = -Infinity,
            maxY = -Infinity,
            maxZ = -Infinity;

            for (let i = 0; i < vCount; i++) {
                tmpPos.set(pos[i * 3] || 0, pos[i * 3 + 1] || 0, pos[i * 3 + 2] || 0);
                relMat.transformPoint(tmpPos, tmpPos);
                posArr[i * 3] = tmpPos.x;
                posArr[i * 3 + 1] = tmpPos.y;
                posArr[i * 3 + 2] = tmpPos.z;

                if (tmpPos.x < minX) minX = tmpPos.x; if (tmpPos.y < minY) minY = tmpPos.y; if (tmpPos.z < minZ) minZ = tmpPos.z;
                if (tmpPos.x > maxX) maxX = tmpPos.x; if (tmpPos.y > maxY) maxY = tmpPos.y; if (tmpPos.z > maxZ) maxZ = tmpPos.z;
            }

            const posBv = appendBufferChunk(posArr, 34962);
            const posAcc = accessors.length;
            accessors.push({
                bufferView: posBv,
                componentType: 5126,
                count: vCount,
                type: 'VEC3',
                min: [minX, minY, minZ],
                max: [maxX, maxY, maxZ]
            });

            const attributes = {
                POSITION: posAcc
            };

            if (typeof mi.mesh.getNormals === 'function') {
                const nrm = mi.mesh.getNormals();
                if (nrm && nrm.length >= vCount * 3) {
                    const nrmArr = new Float32Array(vCount * 3);
                    for (let i = 0; i < vCount; i++) {
                        tmpNorm.set(nrm[i * 3] || 0, nrm[i * 3 + 1] || 0, nrm[i * 3 + 2] || 0);
                        normalMat.transformVector(tmpNorm, tmpNorm);
                        if (tmpNorm.lengthSq() > 1e-10) {
                            tmpNorm.normalize();
                        } else {
                            tmpNorm.set(0, 1, 0);
                        }
                        nrmArr[i * 3] = tmpNorm.x;
                        nrmArr[i * 3 + 1] = tmpNorm.y;
                        nrmArr[i * 3 + 2] = tmpNorm.z;
                    }
                    const nrmBv = appendBufferChunk(nrmArr, 34962);
                    const nrmAcc = accessors.length;
                    accessors.push({
                        bufferView: nrmBv,
                        componentType: 5126,
                        count: vCount,
                        type: 'VEC3'
                    });
                    attributes.NORMAL = nrmAcc;
                }
            }

            if (typeof mi.mesh.getUvs === 'function') {
                const uvs = mi.mesh.getUvs(0);
                if (uvs && uvs.length >= vCount * 2) {
                    const uvArr = new Float32Array(uvs.slice(0, vCount * 2));
                    const uvBv = appendBufferChunk(uvArr, 34962);
                    const uvAcc = accessors.length;
                    accessors.push({
                        bufferView: uvBv,
                        componentType: 5126,
                        count: vCount,
                        type: 'VEC2'
                    });
                    attributes.TEXCOORD_0 = uvAcc;
                }
            }

            const idxArr = new Uint32Array(indices);
            const idxBv = appendBufferChunk(idxArr, 34963);
            const idxAcc = accessors.length;
            accessors.push({
                bufferView: idxBv,
                componentType: 5125,
                count: idxArr.length,
                type: 'SCALAR'
            });

            meshesGltf.push({
                name: (nodeEnt && nodeEnt.name) ? nodeEnt.name: undefined,
                primitives: [{
                    attributes: attributes,
                    indices: idxAcc
                }]
            });
        });

        if (meshesGltf.length === 0) {
            throw new Error("Tidak ada geometri mesh valid untuk di-export ke GLB.");
        }

        // Semua sub-mesh sudah di-bake ke ruang lokal rootEntity; simpan transformasi root sekali pada node root
        const baseTransform = extractNodeTransform(entity);
        const childIndices = meshesGltf.map((_, i) => i + 1);
        const rootNode = {
            name: entity.name || 'RootNode',
            children: childIndices
        };
        if (baseTransform.translation) rootNode.translation = baseTransform.translation;
        if (baseTransform.rotation) rootNode.rotation = baseTransform.rotation;
        if (baseTransform.scale) rootNode.scale = baseTransform.scale;

        const meshNodes = meshesGltf.map((mObj, i) => ({
            name: mObj.name || ((entity.name || 'Part') + '_' + i),
            mesh: i
        }));

        const nodes = [rootNode,
            ...meshNodes];

        const gltfJson = {
            asset: {
                version: '2.0',
                generator: 'VTuber Forge GLB Static Mesh Exporter'
            },
            scene: 0,
            scenes: [{
                nodes: [0]
            }],
            nodes: nodes,
            meshes: meshesGltf,
            buffers: [{
                byteLength: byteOffset
            }],
            bufferViews: bufferViews,
            accessors: accessors
        };

        const jsonStr = JSON.stringify(gltfJson);
        const jsonEncoder = new TextEncoder();
        let jsonBytes = jsonEncoder.encode(jsonStr);
        const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
        if (jsonPad > 0) {
            const paddedJson = new Uint8Array(jsonBytes.length + jsonPad);
            paddedJson.set(jsonBytes);
            for (let i = jsonBytes.length; i < paddedJson.length; i++) paddedJson[i] = 0x20;
            jsonBytes = paddedJson;
        }

        const binLength = byteOffset;
        const totalLength = 12 + 8 + jsonBytes.length + (binLength > 0 ? (8 + binLength): 0);
        const out = new Uint8Array(totalLength);
        const view = new DataView(out.buffer);

        // GLB Header: magic "glTF" (0x46546C67), version 2, length
        view.setUint32(0, 0x46546C67, true);
        view.setUint32(4, 2, true);
        view.setUint32(8, totalLength, true);

        // JSON Chunk: length, type "JSON" (0x4E4F534A)
        view.setUint32(12, jsonBytes.length, true);
        view.setUint32(16, 0x4E4F534A, true);
        out.set(jsonBytes, 20);

        if (binLength > 0) {
            const binChunkStart = 20 + jsonBytes.length;
            view.setUint32(binChunkStart, binLength, true);
            view.setUint32(binChunkStart + 4, 0x004E4942, true);
            let cursor = binChunkStart + 8;
            for (const chunk of binaryChunks) {
                out.set(chunk, cursor);
                cursor += chunk.length;
            }
        }

        return out;
    }

    function exportGLB() {
        const pcApp = getVrmExportApp();
        if (!pcApp || !pcApp.root) return window.vtfNotify("Scene belum siap.");
        const selected = getSelectedEntitySafe();
        if (!selected) return window.vtfNotify("Pilih model dulu sebelum export GLB!");

        const meshEntries = collectRenderMeshEntries(selected);
        const hasRigOrMorph = meshEntries.some((entry) => Boolean(entry.meshInstance.skinInstance || entry.meshInstance.morphInstance));

        try {
            const glbData = buildGlbMeshBuffer(selected);
            const cleanName = (selected.name || 'model').replace(/[^a-zA-Z0-9_-]/g, '_');
            const outFile = `${cleanName}_mesh.glb`;
            if (typeof window.downloadBinary === 'function') {
                const ok = window.downloadBinary(outFile, glbData, 'model/gltf-binary');
                if (!ok) {
                    setExportStatus("⚠ Gagal memulai download GLB: " + outFile);
                    logVrmExport("downloadBinary returned false untuk " + outFile);
                    return;
                }
                if (hasRigOrMorph) {
                    setExportStatus("⏳ Menyimpan GLB statis (tanpa tulang/morph/material/texture)...");
                } else {
                    setExportStatus("⏳ Menyimpan GLB statis...");
                }
            } else {
                throw new Error("Helper downloadBinary belum siap.");
            }
        } catch (err) {
            logVrmExport("Export GLB error: " + err.message);
            window.vtfNotify("Gagal export GLB: " + err.message);
        }
    }

window.exportGLB = exportGLB;

// Alias lama: fungsi ini mengekspor GLB statis, BUKAN VRM.
// Pertahankan untuk kompatibilitas, tapi beri peringatan jelas
// agar pemanggil tidak salah paham.
window.exportVRM = function () {
    logVrmExport("⚠ exportVRM dipanggil — fungsi ini mengekspor GLB statis, bukan VRM.");
    setExportStatus("ℹ Ekspor GLB statis (bukan VRM). Material & texture tidak disertakan.");
    return exportGLB();
};

    logVrmExport("✅ vrm_exporter.js (GLB static mesh exporter) loaded");
})();