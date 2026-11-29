/* ===== VTuber Forge — js/io/export.js ===== */
// Helper download (VTuberNativeBridge MediaStore & fallback), Export OBJ (seluruh hierarki & world transform), dan Screenshot

(function () {
    'use strict';

    function setExportStatus(msg) {
        try {
            const el = document.getElementById('status');
            if (el) el.textContent = msg;
        } catch (e) {}
    }

    function logExport(msg) {
        if (typeof window.dbg === 'function') {
            try { window.dbg(msg); } catch (e) {}
        } else if (typeof console !== 'undefined') {
            console.log(msg);
        }
    }

    function getExportApp() {
        if (typeof window.getPcApp === 'function') {
            try {
                const pcApp = window.getPcApp();
                if (pcApp) return pcApp;
            } catch (e) {}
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

    function uint8ArrayToBase64(uint8Array) {
        const chunkSize = 0x8000;
        const parts = [];
        for (let i = 0; i < uint8Array.length; i += chunkSize) {
            const slice = uint8Array.subarray(i, Math.min(i + chunkSize, uint8Array.length));
            parts.push(String.fromCharCode.apply(null, slice));
        }
        return btoa(parts.join(''));
    }

    function utf8TextToBase64(text) {
        try {
            const encoder = new TextEncoder();
            return uint8ArrayToBase64(encoder.encode(String(text || '')));
        } catch (e) {
            return btoa(unescape(encodeURIComponent(String(text || ''))));
        }
    }

    // Listener hasil penyimpanan native asynchronous dari WebViewBridge / FileIoBridge
    if (!window.__vtfNativeSaveListenerBound) {
        window.__vtfNativeSaveListenerBound = true;
        window.addEventListener('vtuberforge:native', function (ev) {
            const detail = ev && ev.detail ? ev.detail : null;
            if (!detail || detail.event !== 'nativeSaveResult') return;
            try {
                const res = typeof detail.payload === 'string'
                    ? JSON.parse(detail.payload)
                    : detail.payload;
                if (!res) return;
                if (res.ok) {
                    const loc = res.location ? ` (${res.location})` : '';
                    setExportStatus(`✓ File disimpan: ${res.fileName}${loc}`);
                } else {
                    const errDetail = res.error ? `: ${res.error}` : '';
                    setExportStatus(`⚠ Gagal menyimpan ${res.fileName || 'file'}${errDetail}`);
                }
            } catch (parseErr) {
                logExport('nativeSaveResult parse error: ' + parseErr.message);
            }
        });
    }

    function postToNativeBridge(payloadObj) {
        if (window.VTuberNativeBridge && typeof window.VTuberNativeBridge.postMessage === 'function') {
            window.VTuberNativeBridge.postMessage(JSON.stringify(payloadObj));
            return true;
        }
        return false;
    }

    function downloadNative(filename, content, mimeType) {
        const safeName = filename || 'export.txt';
        const textStr = String(content || '');
        const safeMime = mimeType || 'text/plain;charset=utf-8';

        // Jalur utama Android: VTuberNativeBridge -> FileIoBridge (MediaStore Downloads/VTuberForge)
        if (postToNativeBridge({
            type: 'saveText',
            fileName: safeName,
            content: textStr,
            mimeType: safeMime
        })) {
            setExportStatus(`⏳ Menyimpan ke Downloads/VTuberForge: ${safeName}...`);
            return true;
        }

        // Fallback lama (jika VTuberNativeBridge tidak tersedia)
        if (window.AndroidBridge && typeof window.AndroidBridge.downloadFile === 'function') {
            try {
                const b64 = utf8TextToBase64(textStr);
                window.AndroidBridge.downloadFile(safeName, b64, safeMime);
                setExportStatus(`✓ File disimpan: ${safeName}`);
                return true;
            } catch (e) {
                logExport("AndroidBridge.downloadFile error: " + e.message);
            }
        }

        // Fallback browser desktop
        try {
            const blob = new Blob([textStr], { type: safeMime });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = safeName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setExportStatus(`✓ File diunduh: ${safeName}`);
            return true;
        } catch (e) {
            setExportStatus("⚠ Gagal download: " + e.message);
            return false;
        }
    }
    window.downloadNative = downloadNative;

    function downloadBinary(filename, uint8Array, mimeType) {
        const safeName = filename || 'export.bin';
        const safeMime = mimeType || 'application/octet-stream';
        const bytes = (uint8Array instanceof Uint8Array) ? uint8Array : new Uint8Array(uint8Array);

        // Jalur utama Android: VTuberNativeBridge -> FileIoBridge (MediaStore Downloads/VTuberForge)
        if (window.VTuberNativeBridge && typeof window.VTuberNativeBridge.postMessage === 'function') {
            try {
                const base64 = uint8ArrayToBase64(bytes);
                postToNativeBridge({
                    type: 'saveBase64',
                    fileName: safeName,
                    base64Data: base64,
                    mimeType: safeMime
                });
                setExportStatus(`⏳ Menyimpan ke Downloads/VTuberForge: ${safeName}...`);
                return true;
            } catch (e) {
                logExport("VTuberNativeBridge.saveBase64 error: " + e.message);
            }
        }

        if (window.AndroidBridge && typeof window.AndroidBridge.downloadFile === 'function') {
            try {
                const base64 = uint8ArrayToBase64(bytes);
                window.AndroidBridge.downloadFile(safeName, base64, safeMime);
                setExportStatus("✓ File binary disimpan: " + safeName);
                return true;
            } catch (e) {
                logExport("AndroidBridge.downloadFile binary error: " + e.message);
            }
        }

        try {
            const blob = new Blob([bytes], { type: safeMime });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = safeName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setExportStatus("✓ File binary diunduh: " + safeName);
            return true;
        } catch (e) {
            setExportStatus("⚠ Gagal download binary: " + e.message);
            return false;
        }
    }
    window.downloadBinary = downloadBinary;

    function collectRenderComponentsInHierarchy(rootEntity) {
        if (!rootEntity) return [];
        const allRenders = typeof rootEntity.findComponents === 'function'
            ? (rootEntity.findComponents('render') || [])
            : (rootEntity.render ? [rootEntity.render] : []);

        return allRenders.filter((rc) => {
            if (!rc || !rc.entity) return false;
            const entName = String(rc.entity.name || '');
            return entName.indexOf('vtf_anatomy_') !== 0;
        });
    }

    function exportOBJ() {
        const pcApp = getExportApp();
        if (!pcApp || !pcApp.root) {
            setExportStatus("⚠ Scene belum siap.");
            return;
        }
        const selected = getSelectedEntitySafe();
        if (!selected) {
            setExportStatus("⚠ Pilih objek dulu sebelum Export OBJ!");
            return;
        }

        const renderComps = collectRenderComponentsInHierarchy(selected);
        if (renderComps.length === 0) {
            setExportStatus("⚠ Tidak ada komponen render/mesh ditemukan di hierarki objek.");
            return;
        }

        const lines = [
            '# VTuber Forge Static Mesh OBJ Export',
            `# Root Object: ${selected.name || 'Object'}`,
            '# Note: OBJ is a static mesh format (skeleton/skinning/animations are not exported)',
            ''
        ];

        let vertexOffset = 1;
        let normalOffset = 1;
        let uvOffset = 1;
        let exportedMeshCount = 0;
        let hasSkinnedWarning = false;

        const tmpPos = new pc.Vec3();
        const tmpNorm = new pc.Vec3();

        renderComps.forEach((rc, rcIdx) => {
            const meshInstances = Array.isArray(rc.meshInstances) ? rc.meshInstances : [];
            const nodeEntity = rc.entity || selected;
            const worldMat = (typeof nodeEntity.getWorldTransform === 'function')
                ? nodeEntity.getWorldTransform()
                : null;

            meshInstances.forEach((mi, miIdx) => {
                if (!mi || !mi.mesh || typeof mi.mesh.getPositions !== 'function') return;
                if (mi.skinInstance) hasSkinnedWarning = true;

                const pos = mi.mesh.getPositions();
                const indices = typeof mi.mesh.getIndices === 'function' ? mi.mesh.getIndices() : null;
                const normals = typeof mi.mesh.getNormals === 'function' ? mi.mesh.getNormals() : null;
                const uvs = typeof mi.mesh.getUvs === 'function' ? mi.mesh.getUvs(0) : null;

                if (!pos || pos.length < 3) return;

                const vCount = Math.floor(pos.length / 3);
                if (vCount <= 0) return;

                exportedMeshCount++;
                const partLabel = `${(nodeEntity.name || 'Node').replace(/\s+/g, '_')}_${rcIdx}_${miIdx}`;
                lines.push(`o ${partLabel}`);

                for (let i = 0; i < vCount; i++) {
                    tmpPos.set(pos[i * 3] || 0, pos[i * 3 + 1] || 0, pos[i * 3 + 2] || 0);
                    if (worldMat && typeof worldMat.transformPoint === 'function') {
                        worldMat.transformPoint(tmpPos, tmpPos);
                    }
                    lines.push(`v ${tmpPos.x.toFixed(6)} ${tmpPos.y.toFixed(6)} ${tmpPos.z.toFixed(6)}`);
                }

                const hasNormals = normals && normals.length >= vCount * 3;
                if (hasNormals) {
                    for (let i = 0; i < vCount; i++) {
                        tmpNorm.set(normals[i * 3] || 0, normals[i * 3 + 1] || 0, normals[i * 3 + 2] || 0);
                        if (worldMat && typeof worldMat.transformVector === 'function') {
                            worldMat.transformVector(tmpNorm, tmpNorm);
                            if (tmpNorm.lengthSq() > 1e-8) tmpNorm.normalize();
                        }
                        lines.push(`vn ${tmpNorm.x.toFixed(6)} ${tmpNorm.y.toFixed(6)} ${tmpNorm.z.toFixed(6)}`);
                    }
                }

                const hasUvs = uvs && uvs.length >= vCount * 2;
                if (hasUvs) {
                    for (let i = 0; i < vCount; i++) {
                        lines.push(`vt ${(uvs[i * 2] || 0).toFixed(6)} ${(uvs[i * 2 + 1] || 0).toFixed(6)}`);
                    }
                }

                const formatFaceVert = (vIdx) => {
                    const v = vIdx + vertexOffset;
                    if (hasUvs && hasNormals) return `${v}/${vIdx + uvOffset}/${vIdx + normalOffset}`;
                    if (hasUvs) return `${v}/${vIdx + uvOffset}`;
                    if (hasNormals) return `${v}//${vIdx + normalOffset}`;
                    return `${v}`;
                };

                if (indices && indices.length >= 3) {
                    const triLimit = indices.length - (indices.length % 3);
                    for (let i = 0; i < triLimit; i += 3) {
                        lines.push(`f ${formatFaceVert(indices[i])} ${formatFaceVert(indices[i + 1])} ${formatFaceVert(indices[i + 2])}`);
                    }
                } else {
                    const triLimit = vCount - (vCount % 3);
                    for (let i = 0; i < triLimit; i += 3) {
                        lines.push(`f ${formatFaceVert(i)} ${formatFaceVert(i + 1)} ${formatFaceVert(i + 2)}`);
                    }
                }

                vertexOffset += vCount;
                if (hasNormals) normalOffset += vCount;
                if (hasUvs) uvOffset += vCount;
            });
        });

        if (exportedMeshCount === 0) {
            setExportStatus("⚠ Tidak ada geometri mesh valid yang dapat diekspor ke OBJ.");
            return;
        }

        const cleanName = (selected.name || 'model').replace(/[^a-zA-Z0-9_-]/g, '_');
        const outName = `${cleanName}_static.obj`;
        if (downloadNative(outName, lines.join('\n'), 'text/plain;charset=utf-8')) {
            const skinNote = hasSkinnedWarning ? ' (mesh statis saja; rig/animasi tidak disimpan di OBJ)' : '';
            logExport(`OBJ exported (${exportedMeshCount} sub-mesh): ${outName}${skinNote}`);
        }
    }
    window.exportOBJ = exportOBJ;

    function takeScreenshot() {
        const pcApp = getExportApp();
        if (!pcApp || !pcApp.graphicsDevice) {
            setExportStatus("⚠ Scene belum siap.");
            return;
        }
        const canvas = document.getElementById('gl') || pcApp.graphicsDevice.canvas;
        if (!canvas) {
            setExportStatus("⚠ Canvas tidak ditemukan.");
            return;
        }

        try {
            if (typeof pcApp.render === 'function') pcApp.render();
            const dataUrl = canvas.toDataURL('image/png');
            if (!dataUrl || dataUrl === 'data:,') {
                throw new Error("Canvas kosong atau diblokir.");
            }
            const base64 = dataUrl.split(',')[1];
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            downloadBinary(`vtuber_screenshot_${Date.now()}.png`, bytes, 'image/png');
        } catch (e) {
            logExport("Screenshot error: " + e.message);
            setExportStatus("⚠ Gagal mengambil screenshot: " + e.message);
        }
    }
    window.takeScreenshot = takeScreenshot;

    function bindExportControls() {
        try {
            const xObjBtn = document.getElementById('x-obj');
            if (xObjBtn) xObjBtn.onclick = exportOBJ;
        } catch (e) {
            logExport("bindExportControls error: " + e.message);
        }
    }

    bindExportControls();
    window.__vtfBindExportControls = bindExportControls;

    logExport("✅ export.js loaded");
})();
