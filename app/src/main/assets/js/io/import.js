/* ===== VTuber Forge — js/io/import.js ===== */
// Koordinator import aset (.OBJ dengan indeks relatif negatif, .DDS dengan isolasi material, & delegasi .GLB/.VRM)

(function () {
    'use strict';

    function getAppSafe() {
        if (typeof window.getPcApp === 'function') {
            const a = window.getPcApp();
            if (a) return a;
        }
        return (typeof window.app !== 'undefined' && window.app) ? window.app: null;
    }

    function getStateSafe() {
        if (typeof window.S !== 'undefined' && window.S) return window.S;
        try {
            if (typeof S !== 'undefined' && S) return S;
        } catch (e) {}
        return null;
    }

    function checkFileSize(file) {
        if (!file) return false;
        const limit = (window.CONFIG && Number(window.CONFIG.MAX_IMPORT_SIZE)) || (20 * 1024 * 1024);
        if (Number(file.size) > limit) {
            const limitMB = Math.round(limit / (1024 * 1024));
            const actualMB = (Number(file.size) / (1024 * 1024)).toFixed(1);
            notifyImportError(
                'File terlalu besar: ' + actualMB + ' MB (maksimal ' + limitMB +
                ' MB). Perkecil atau kompres file sebelum import.'
            );
            return false;
        }
        return true;
    }

    function notifyImportError(msg) {
        console.error(msg);
        setImportStatus('⚠ ' + msg);
    }

    function setImportStatus(msg) {
        try {
            const el = document.getElementById('status');
            if (el) el.textContent = msg;
        } catch (e) {}
    }
    window.setImportStatus = setImportStatus;

    function isTextureStillReferencedInScene(tex, ignoreMaterial) {
        if (!tex) return false;
        const st = getStateSafe();
        const objects = (st && Array.isArray(st.objects)) ? st.objects: [];
        for (let i = 0; i < objects.length; i++) {
            const obj = objects[i];
            if (!obj || typeof obj.findComponents !== 'function') continue;
            const renders = obj.findComponents('render') || [];
            for (let r = 0; r < renders.length; r++) {
                const mis = renders[r].meshInstances || [];
                for (let m = 0; m < mis.length; m++) {
                    const mi = mis[m];
                    if (!mi || !mi.material) continue;
                    const mats = Array.isArray(mi.material) ? mi.material: [mi.material];
                    for (let k = 0; k < mats.length; k++) {
                        const mat = mats[k];
                        if (!mat || mat === ignoreMaterial) continue;
                        if (mat.diffuseMap === tex) return true;
                    }
                }
            }
        }
        return false;
    }

    function applyDdsTextureToEntity(targetEntity, ddsTex, fileName) {
        if (!targetEntity || !ddsTex) return 0;
        let appliedCount = 0;
        const clonedMaterials = new Map();
        const oldTexturesToCheck = new Set();

        if (typeof targetEntity.findComponents === 'function') {
            const renders = targetEntity.findComponents('render');
            for (let i = 0; i < renders.length; i++) {
                const mis = renders[i].meshInstances || [];
                for (let j = 0; j < mis.length; j++) {
                    const mi = mis[j];
                    if (!mi || !mi.material) continue;

                    const replaceMaterial = (origMat) => {
                        if (!origMat) return origMat;
                        if (clonedMaterials.has(origMat)) {
                            return clonedMaterials.get(origMat);
                        }
                        if (origMat.diffuseMap && origMat.diffuseMap !== ddsTex) {
                            oldTexturesToCheck.add(origMat.diffuseMap);
                        }
                        // Clone material agar perubahan tidak mencemari entitas lain yang berbagi material sama
                        const nextMat = (typeof origMat.clone === 'function') ? origMat.clone(): origMat;
                        nextMat.diffuseMap = ddsTex;
                        nextMat.diffuse = new pc.Color(1, 1, 1);
                        if (typeof nextMat.update === 'function') nextMat.update();
                        clonedMaterials.set(origMat, nextMat);
                        appliedCount++;
                        return nextMat;
                    };

                    if (Array.isArray(mi.material)) {
                        mi.material = mi.material.map(replaceMaterial);
                    } else {
                        mi.material = replaceMaterial(mi.material);
                    }
                }
            }
        }

        // Hancurkan tekstur lama hanya jika tidak lagi dipakai oleh material/entitas lain di scene
        oldTexturesToCheck.forEach((oldTex) => {
            if (oldTex && oldTex !== ddsTex && !isTextureStillReferencedInScene(oldTex, null)) {
                if (typeof oldTex.destroy === 'function') {
                    try {
                        oldTex.destroy();
                    } catch (e) {}
                }
            }
        });

        targetEntity._ddsTextureName = fileName || 'texture.dds';
        return appliedCount;
    }

    /**
     * Membuat pc.Texture dari File gambar biasa (PNG/JPG/WEBP) memakai ImageBitmap.
     */
    function createImageTexture(graphicsDevice, file) {
        return new Promise(function (resolve, reject) {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = function () {
                try {
                    const tex = new pc.Texture(graphicsDevice, {
                        width: img.width,
                        height: img.height,
                        format: pc.PIXELFORMAT_RGBA8,
                        mipmaps: true,
                        minFilter: pc.FILTER_LINEAR_MIPMAP_LINEAR,
                        magFilter: pc.FILTER_LINEAR,
                        addressU: pc.ADDRESS_REPEAT,
                        addressV: pc.ADDRESS_REPEAT
                    });
                    if (typeof tex.setSource === 'function') {
                        tex.setSource(img);
                    } else if (typeof tex.upload === 'function') {
                        tex.upload();
                    }
                    tex.name = file.name || 'texture';
                    URL.revokeObjectURL(url);
                    resolve(tex);
                } catch (err) {
                    URL.revokeObjectURL(url);
                    reject(err);
                }
            };
            img.onerror = function () {
                URL.revokeObjectURL(url);
                reject(new Error('Gambar tidak dapat dibaca.'));
            };
            img.src = url;
        });
    }

    function resolveTextureTarget() {
        const st = getStateSafe();
        const selected = (st && st.selected) ? st.selected : null;
        if (selected) return selected;

        // Fallback: jika tidak ada seleksi tapi scene hanya punya 1 objek, pakai objek itu.
        const objects = (st && Array.isArray(st.objects)) ? st.objects : [];
        if (objects.length === 1) return objects[0];
        return null;
    }

    /**
     * Import tekstur .DDS (DXT1/3/5, BC7) maupun .PNG/.JPG menjadi diffuse map objek terpilih.
     */
    function importDdsFile(file) {
        const pcApp = getAppSafe();
        if (!pcApp || !pcApp.graphicsDevice) {
            notifyImportError('Graphics device belum siap untuk import tekstur.');
            return;
        }
        const target = resolveTextureTarget();
        if (!target) {
            notifyImportError('Pilih objek/model dulu sebelum import tekstur.');
            return;
        }

        const name = String(file.name || '').toLowerCase();
        setImportStatus('⏳ Memuat tekstur: ' + file.name + '...');

        const applyTexture = function (tex, label) {
            const applied = applyDdsTextureToEntity(target, tex, file.name);
            if (typeof window.selectObject === 'function') {
                try { window.selectObject(target); } catch (e) {}
            }
            if (typeof window.saveState === 'function') {
                try { window.saveState(); } catch (e) {}
            }
            if (applied > 0) {
                setImportStatus('✓ Tekstur ' + label + ' terpasang pada ' + (target.name || 'objek') + ' (' + applied + ' material)');
            } else {
                setImportStatus('⚠ Tekstur ' + label + ' dimuat, tetapi objek tidak punya material untuk ditempeli.');
            }
        };

        if (name.endsWith('.dds')) {
            if (!window.VtfDdsLoader || typeof window.VtfDdsLoader.createTexture !== 'function') {
                notifyImportError('Modul DDS Loader tidak tersedia.');
                return;
            }
            const reader = new FileReader();
            reader.onload = function (ev) {
                try {
                    const tex = window.VtfDdsLoader.createTexture(pcApp.graphicsDevice, ev.target.result, file.name);
                    applyTexture(tex, 'DDS');
                } catch (err) {
                    notifyImportError('Gagal decode DDS: ' + (err && err.message ? err.message : err));
                }
            };
            reader.onerror = function () {
                notifyImportError('Gagal membaca berkas DDS.');
            };
            reader.readAsArrayBuffer(file);
            return;
        }

        createImageTexture(pcApp.graphicsDevice, file).then(function (tex) {
            applyTexture(tex, 'gambar');
        }).catch(function (err) {
            notifyImportError('Gagal memuat gambar: ' + (err && err.message ? err.message : err));
        });
    }
    window.importDdsFile = importDdsFile;
    window.importTextureFile = importDdsFile;

    function resolveObjIndex(rawToken,
        currentCount) {
        if (!rawToken) return -1;
        const parsed = parseInt(rawToken, 10);
        if (!Number.isFinite(parsed) || parsed === 0) return -1;
        return parsed < 0 ? (currentCount + parsed): (parsed - 1);
    }

    function importOBJ(file) {
        const pcApp = getAppSafe();
        const st = getStateSafe();
        if (!pcApp || !pcApp.graphicsDevice || !st) {
            notifyImportError('Scene atau graphics device belum siap untuk import OBJ.');
            return;
        }

        setImportStatus('⏳ Memuat OBJ: ' + file.name + '...');
        const r = new FileReader();
        r.onload = function (e) {
            try {
                const lines = String(e.target.result || '').split('\n');
                const v = [],
                n = [],
                u = [],
                f = [];
                lines.forEach((l) => {
                    const trimmed = l.trim();
                    if (!trimmed || trimmed.startsWith('#')) return;
                    const p = trimmed.split(/\s+/);
                    if (p[0] === 'v') {
                        v.push([parseFloat(p[1]) || 0, parseFloat(p[2]) || 0, parseFloat(p[3]) || 0]);
                    } else if (p[0] === 'vn') {
                        n.push([parseFloat(p[1]) || 0, parseFloat(p[2]) || 0, parseFloat(p[3]) || 0]);
                    } else if (p[0] === 'vt') {
                        u.push([parseFloat(p[1]) || 0, parseFloat(p[2]) || 0]);
                    } else if (p[0] === 'f') {
                        const poly = p.slice(1).map((s) => {
                            const parts = s.split('/');
                            return {
                                v: resolveObjIndex(parts[0], v.length),
                                u: resolveObjIndex(parts[1], u.length),
                                n: resolveObjIndex(parts[2], n.length)
                            };
                        });
                        for (let j = 1; j < poly.length - 1; j++) {
                            f.push(poly[0], poly[j], poly[j + 1]);
                        }
                    }
                });

                if (v.length === 0 || f.length === 0) {
                    throw new Error('File OBJ kosong atau format tidak valid.');
                }

                const pos = [],
                norm = [],
                uv = [],
                idx = [];
                let c = 0;
                f.forEach((pt) => {
                    if (pt.v >= 0 && pt.v < v.length && v[pt.v]) {
                        pos.push(...v[pt.v]);
                        norm.push(...((pt.n >= 0 && pt.n < n.length && n[pt.n]) ? n[pt.n]: [0, 1, 0]));
                        uv.push(...((pt.u >= 0 && pt.u < u.length && u[pt.u]) ? u[pt.u]: [0, 0]));
                        idx.push(c++);
                    }
                });

                if (pos.length === 0 || idx.length < 3) {
                    throw new Error('Face OBJ tidak merujuk ke vertex yang valid.');
                }

                const m = new pc.Mesh(pcApp.graphicsDevice);
                m.setPositions(pos);
                m.setNormals(norm);
                m.setUvs(0, uv);
                m.setIndices(idx);
                m.update();

                st.cnt = st.cnt || 1;
                st.objects = st.objects || [];
                const ent = new pc.Entity(file.name.replace(/\.obj$/i, '') + '_' + (st.cnt++));
                const mat = new pc.StandardMaterial();
                mat.diffuse = new pc.Color(0.55, 0.45, 0.85);
                mat.gloss = 0.5;
                mat.update();

                ent.addComponent('render', {
                    type: 'asset'
                });
                ent.render.meshInstances = [new pc.MeshInstance(m, mat)];
                ent.setPosition(0, 1, 0);

                const cacheEntry = {
                    pos: Array.from(pos),
                    idx: Array.from(idx),
                    uvs: Array.from(uv),
                    normals: Array.from(norm)
                };
                ent._meshCache = [cacheEntry];
                ent._isObj = true;
                if (window.meshCachePool && typeof window.meshCachePool.set === 'function') {
                    window.meshCachePool.set(ent.name, ent._meshCache);
                } else if (Array.isArray(window.meshCachePool)) {
                    window.meshCachePool.push(cacheEntry);
                }

                pcApp.root.addChild(ent);
                st.objects.push(ent);
                if (typeof window.selectObject === 'function') window.selectObject(ent);
                else if (typeof selectObject === 'function') selectObject(ent);
                if (typeof window.updateTree === 'function') window.updateTree();
                else if (typeof updateTree === 'function') updateTree();
                if (typeof window.saveState === 'function') window.saveState();
                else if (typeof saveState === 'function') saveState();

                setImportStatus('✓ OBJ Imported: ' + file.name);
            } catch (err) {
                notifyImportError('Gagal import OBJ: ' + (err && err.message ? err.message: err));
            }
        };
        r.onerror = function () {
            notifyImportError('Gagal membaca berkas OBJ.');
        };
        r.readAsText(file);
    }

    /**
     * Menandai bahwa import model (OBJ/GLB/VRM) sedang berjalan. history.js memakai tanda ini
     * agar saveState() pertama sesudah import menjadi baseline baru, bukan entri undo biasa —
     * supaya Undo tidak menghapus model yang baru diimpor. Trend: .dds tidak dihitung import
     * model karena hanya menempel tekstur pada objek yang sudah ada (tetap bisa di-Undo).
     */
    function markImportHistoryBreak() {
        window.__vtfImportBaselinePending = Date.now();
    }
    window.__vtfMarkImportHistoryBreak = markImportHistoryBreak;

    function handleSelectedFile(f) {
        if (!f) return;
        if (!checkFileSize(f)) return;
        const name = String(f.name || '').toLowerCase();
        if (name.endsWith('.dds') || name.endsWith('.png') || name.endsWith('.jpg') || name.endsWith('.jpeg') || name.endsWith('.webp')) {
            importDdsFile(f);
        } else if (name.endsWith('.obj')) {
            markImportHistoryBreak();
            importOBJ(f);
        } else if (name.endsWith('.glb') || name.endsWith('.vrm')) {
            markImportHistoryBreak();
            if (typeof window.importGLB === 'function') {
                setImportStatus('⏳ Memuat model: ' + f.name + '...');
                window.importGLB(f);
            } else {
                notifyImportError('Modul GLB/VRM Loader belum siap.');
            }
        } else {
            notifyImportError('Format tidak didukung! Gunakan file .VRM, .GLB, .OBJ, .DDS, atau gambar .PNG/.JPG.');
        }
    }

    async function loadModelFromIntent(fileUrl, explicitFileName) {
        if (!fileUrl) return;
        const fallbackName = String(fileUrl).split('/').pop().replace(/^intent_\d+_/, '') || 'intent_model.glb';
        const finalName = (explicitFileName && String(explicitFileName).trim())
        ? String(explicitFileName).trim(): fallbackName;

        setImportStatus('⏳ Membuka file dari intent: ' + finalName + '...');
        try {
            const response = await fetch(fileUrl);
            if (!response.ok) {
                throw new Error('HTTP ' + response.status + ' saat membaca file intent');
            }
            const blob = await response.blob();
            const fileObj = new File([blob], finalName, {
                type: blob.type || 'application/octet-stream'
            });
            handleSelectedFile(fileObj);
        } catch (err) {
            notifyImportError('Gagal memuat file dari intent Android: ' + (err && err.message ? err.message: err));
        }
    }

    function bindFileImport() {
        const fileInput = document.getElementById('file');
        if (!fileInput) return;
        if (fileInput.dataset.vtfImportBound === '1') return;
        fileInput.dataset.vtfImportBound = '1';

        fileInput.addEventListener('change', function (e) {
            const files = e && e.target ? e.target.files: null;
            const f = files && files[0] ? files[0]: null;
            handleSelectedFile(f);
            try {
                e.target.value = '';
            } catch (err) {}
        });
    }

    window.applyDdsTextureToEntity = applyDdsTextureToEntity;
    window.importDdsFile = importDdsFile;
    window.importOBJ = importOBJ;
    window.handleSelectedFile = handleSelectedFile;
    window.loadModelFromIntent = loadModelFromIntent;
    window.__vtfBindFileImport = bindFileImport;

    bindFileImport();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindFileImport);
    }

    if (window.__pendingIntentModel && window.__pendingIntentModel.url) {
        const pending = window.__pendingIntentModel;
        window.__pendingIntentModel = null;
        setTimeout(() => {
            loadModelFromIntent(pending.url, pending.fileName);
        }, 150);
    }
})();