/* ===== VTuber Forge — js/core/gpu_context_recovery.js ===== */
// Penanganan kehilangan/pemulihan konteks WebGL, rekonstruksi mesh cache, & pemangkasan memori saat onTrimMemory

(function () {
    'use strict';

    let contextLostCount = 0;
    let isContextLost = false;
    let bannerEl = null;

    function getStatusEl() {
        return document.getElementById('status');
    }

    function setRecoveryStatus(msg) {
        const el = getStatusEl();
        if (el) el.textContent = msg;
        if (typeof window.dbg === 'function') {
            try {
                window.dbg(msg);
            } catch (e) {}
        }
    }

    function ensureRecoveryBanner() {
        if (bannerEl) return bannerEl;
        bannerEl = document.createElement('div');
        bannerEl.id = 'vtfGpuRecoveryBanner';
        bannerEl.style.cssText = [
            'position:fixed',
            'top:12px',
            'left:50%',
            'transform:translateX(-50%)',
            'z-index:99999',
            'background:rgba(20,22,30,0.94)',
            'border:1px solid #f59e0b',
            'color:#fef3c7',
            'padding:10px 14px',
            'border-radius:10px',
            'font-size:12px',
            'font-family:system-ui,-apple-system,sans-serif',
            'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
            'display:none',
            'max-width:92vw',
            'text-align:center',
            'backdrop-filter:blur(6px)'
        ].join(';');
        document.body.appendChild(bannerEl);
        return bannerEl;
    }

    function showRecoveryBanner(htmlContent, isWarning) {
        const el = ensureRecoveryBanner();
        el.style.borderColor = isWarning ? '#f59e0b': '#10b981';
        el.innerHTML = htmlContent;
        el.style.display = 'block';
    }

    function hideRecoveryBanner() {
        if (bannerEl) bannerEl.style.display = 'none';
    }

    function trimGpuMemoryCache() {
        if (Array.isArray(window.undoStack) && window.undoStack.length > 5) {
            window.undoStack.splice(0, window.undoStack.length - 5);
        }
        if (Array.isArray(window.redoStack) && window.redoStack.length > 0) {
            window.redoStack.length = 0;
        }
        if (window.__vtfRiggedTombstones instanceof Map && window.__vtfRiggedTombstones.size > 0) {
            window.__vtfRiggedTombstones.forEach((ent) => {
                if (ent && typeof ent.destroy === 'function') {
                    try {
                        ent.destroy();
                    } catch (e) {}
                }
            });
            window.__vtfRiggedTombstones.clear();
        }
        if (window.meshCachePool && typeof window.meshCachePool.clear === 'function') {
            const st = window.S;
            const activeNames = new Set((st && Array.isArray(st.objects)) ? st.objects.map(o => o && o.name).filter(Boolean): []);
            for (const key of window.meshCachePool.keys()) {
                if (!activeNames.has(key)) {
                    window.meshCachePool.delete(key);
                }
            }
        }
        if (typeof window.gc === 'function') {
            try {
                window.gc();
            } catch (e) {}
        }
        setRecoveryStatus('🧹 Cache memori dibebaskan karena memori perangkat rendah.');
    }

    function rebuildEntityMeshFromCache(ent, gd) {
        if (!ent || !gd || !Array.isArray(ent._meshCache) || ent._meshCache.length === 0) return false;
        if (ent._isGLB || ent._isVtfModelRoot) return false;
        if (!ent.render || !Array.isArray(ent.render.meshInstances)) return false;

        try {
            const origMat = (ent.render.meshInstances[0] && ent.render.meshInstances[0].material)
            ? ent.render.meshInstances[0].material: new pc.StandardMaterial();
            if (typeof origMat.update === 'function') origMat.update();

            const nextMis = [];
            ent._meshCache.forEach((md) => {
                if (!md || !md.pos || !md.pos.length) return;
                const mesh = new pc.Mesh(gd);
                mesh.setPositions(new Float32Array(md.pos));
                if (md.idx && md.idx.length) {
                    const maxIdx = md.idx.reduce((a, b) => Math.max(a, b), 0);
                    mesh.setIndices(maxIdx > 65535 ? new Uint32Array(md.idx): new Uint16Array(md.idx));
                }
                if (md.uvs && md.uvs.length) mesh.setUvs(0, new Float32Array(md.uvs));
                if (md.normals && md.normals.length) mesh.setNormals(new Float32Array(md.normals));
                else if (typeof mesh.calculateNormals === 'function') mesh.calculateNormals();
                mesh.update(pc.PRIMITIVE_TRIANGLES);

                const mi = new pc.MeshInstance(mesh, origMat);
                if (typeof pc.BoundingBox !== 'undefined') {
                    mi.aabb = pc.BoundingBox.fromMesh(mesh);
                }
                nextMis.push(mi);
            });

            if (nextMis.length > 0) {
                ent.render.meshInstances = nextMis;
                return true;
            }
        } catch (e) {
            console.warn('Gagal membangun ulang mesh dari cache setelah context restored:', e);
        }
        return false;
    }

    function attemptBasicSceneReinit() {
        const pcApp = (typeof window.getPcApp === 'function') ? window.getPcApp(): window.app;
        if (!pcApp || !pcApp.graphicsDevice) return false;

        try {
            const st = window.S;
            let rebuiltCount = 0;
            let unbackedModelCount = 0;

            if (st && Array.isArray(st.objects)) {
                st.objects.forEach((ent) => {
                    if (!ent || typeof ent.findComponents !== 'function') return;

                    if (ent._isGLB || ent._isVtfModelRoot) {
                        unbackedModelCount++;
                    } else if (Array.isArray(ent._meshCache) && ent._meshCache.length > 0) {
                        if (rebuildEntityMeshFromCache(ent, pcApp.graphicsDevice)) {
                            rebuiltCount++;
                        }
                    }

                    const renders = ent.findComponents('render') || [];
                    renders.forEach((rc) => {
                        if (!rc || !Array.isArray(rc.meshInstances)) return;
                        rc.meshInstances.forEach((mi) => {
                            if (mi && mi.material && typeof mi.material.update === 'function') {
                                mi.material.update();
                            }
                        });
                    });
                });
            }

            if (typeof pcApp.resizeCanvas === 'function') {
                pcApp.resizeCanvas();
            }
            if (typeof pcApp.render === 'function') {
                pcApp.render();
            }

            return {
                ok: true,
                rebuiltCount: rebuiltCount,
                unbackedModelCount: unbackedModelCount
            };
        } catch (e) {
            console.warn('Reinit scene dasar gagal setelah context restored:', e);
            return {
                ok: false,
                rebuiltCount: 0,
                unbackedModelCount: 0
            };
        }
    }

    function attachCanvasContextListeners() {
        const canvas = document.getElementById('c') || document.querySelector('canvas');
        if (!canvas || canvas.dataset.vtfContextListener === '1') return;
        canvas.dataset.vtfContextListener = '1';

        canvas.addEventListener('webglcontextlost', function (ev) {
            if (ev && typeof ev.preventDefault === 'function') {
                ev.preventDefault();
            }
            isContextLost = true;
            contextLostCount += 1;

            console.warn('WebGL context lost! Count =', contextLostCount);
            trimGpuMemoryCache();
            setRecoveryStatus('⚠ Konteks GPU terputus (memori penuh / background). Mencoba memulihkan...');

            showRecoveryBanner(
                '<strong>⚠ Konteks GPU / WebGL Terputus</strong><br>' +
                'Memori GPU penuh atau aplikasi berpindah latar. Menunggu pemulihan otomatis...' +
                '<div style="margin-top:8px;">' +
                '<button id="vtfBtnReloadViewport" style="background:#f59e0b;color:#111;border:none;padding:5px 12px;border-radius:6px;font-weight:600;cursor:pointer;">Muat Ulang Viewport</button>' +
                '</div>',
                true
            );

            const reloadBtn = document.getElementById('vtfBtnReloadViewport');
            if (reloadBtn) {
                reloadBtn.onclick = function () {
                    window.location.reload();
                };
            }
        },
            false);

        canvas.addEventListener('webglcontextrestored',
            function () {
                isContextLost = false;
                console.info('WebGL context restored!');
                const res = attemptBasicSceneReinit();

                const extraNote = (res && res.unbackedModelCount > 0)
                ? ` (${res.unbackedModelCount} model VRM/GLB perlu di-import ulang agar tekstur & skinning tampil)`: '';

                setRecoveryStatus('✓ Konteks GPU dipulihkan.' + extraNote);
                showRecoveryBanner(
                    '<strong>✓ Konteks GPU Dipulihkan</strong><br>' +
                    'Viewport berhasil dipulihkan.' + extraNote +
                    '<div style="margin-top:8px;">' +
                    '<button id="vtfBtnDismissBanner" style="background:#10b981;color:#fff;border:none;padding:5px 12px;border-radius:6px;font-weight:600;cursor:pointer;margin-right:6px;">Lanjutkan</button>' +
                    '<button id="vtfBtnReloadAfterRestore" style="background:#374151;color:#f9fafb;border:none;padding:5px 12px;border-radius:6px;cursor:pointer;">Reload Penuh</button>' +
                    '</div>',
                    false
                );

                const dismissBtn = document.getElementById('vtfBtnDismissBanner');
                if (dismissBtn) dismissBtn.onclick = hideRecoveryBanner;
                const reloadBtn = document.getElementById('vtfBtnReloadAfterRestore');
                if (reloadBtn) reloadBtn.onclick = function () {
                    window.location.reload();
                };
            },
            false);
    }

    // MainActivity.onTrimMemory memanggil window.clearUndoStack. Dulu baris ini MENIMPA handler
    // milik procedural_motion_loop.js (yang memuat lebih dulu), sehingga "clear undo" hanya
    // menyisakan 5 entri dan tidak pernah membersihkan undo sepenuhnya. Sekarang dirantai:
    // pembersihan undo penuh dijalankan dulu, lalu trim cache GPU.
    (function chainClearUndoStack() {
        const prevClear = (typeof window.clearUndoStack === 'function') ? window.clearUndoStack : null;
        window.clearUndoStack = function () {
            if (prevClear) {
                try { prevClear(); } catch (e) {}
            }
            trimGpuMemoryCache();
        };
    })();

    window.VtfGpuContextRecovery = {
        attach: attachCanvasContextListeners,
        trimGpuMemoryCache: trimGpuMemoryCache,
        isContextLost: function () {
            return isContextLost;
        },
        getLostCount: function () {
            return contextLostCount;
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', attachCanvasContextListeners);
    } else {
        attachCanvasContextListeners();
    }
})();