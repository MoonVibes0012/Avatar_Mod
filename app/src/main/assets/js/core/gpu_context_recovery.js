/* ===== VTuber Forge — js/core/gpu_context_recovery.js ===== */
// Deteksi renderer/GPU, penanganan WebGL Context Lost/Restored (dengan status pemulihan jujur & opsi muat ulang), & pembersihan cache memori

(function () {
    'use strict';

    const deviceState = {
        renderer: 'WebGL',
        maxPixelRatio: 1.5,
        actualDpr: 1.0,
        precision: 'mediump',
        precisionNeedsReload: false,
        lastGpuEvent: 'Normal',
        contextLostCount: 0,
        needsSceneReload: false,
        fps: 0,
        frameTimeMs: 0
    };

    let boundCanvas = null;
    let lastFrameSampleTs = 0;
    let frameCounter = 0;

    function getAppSafe() {
        if (typeof window.getPcApp === 'function') {
            const a = window.getPcApp();
            if (a) return a;
        }
        return (typeof window.app !== 'undefined' && window.app) ? window.app : null;
    }

    function setRecoveryStatus(msg) {
        try {
            const el = document.getElementById('status');
            if (el) el.textContent = msg;
        } catch (e) {}
    }

    function logGpu(msg) {
        if (typeof window.dbg === 'function') {
            try { window.dbg(msg); } catch (e) {}
        } else if (typeof console !== 'undefined') {
            console.log(msg);
        }
    }

    function sampleFrameMetrics() {
        const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
            ? performance.now()
            : Date.now();
        if (lastFrameSampleTs === 0) {
            lastFrameSampleTs = now;
            frameCounter = 0;
            return;
        }
        frameCounter++;
        const elapsed = now - lastFrameSampleTs;
        if (elapsed >= 1000) {
            deviceState.fps = Math.round((frameCounter * 1000) / elapsed);
            deviceState.frameTimeMs = Number((elapsed / frameCounter).toFixed(1));
            lastFrameSampleTs = now;
            frameCounter = 0;
        }
    }

    function detectDeviceInfo(currentSettings) {
        const pcApp = getAppSafe();
        const gd = pcApp && pcApp.graphicsDevice ? pcApp.graphicsDevice : null;
        let rendererLabel = 'WebGL';

        if (gd && gd.gl) {
            const gl = gd.gl;
            try {
                const dbgExt = gl.getExtension('WEBGL_debug_renderer_info');
                if (dbgExt) {
                    const r = gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL);
                    if (r) rendererLabel = String(r);
                } else {
                    const ver = gl.getParameter(gl.RENDERER);
                    if (ver) rendererLabel = String(ver);
                }
            } catch (e) {}
        }

        deviceState.renderer = rendererLabel;
        if (gd && typeof gd.maxPixelRatio === 'number') {
            deviceState.actualDpr = Number(gd.maxPixelRatio) || 1.0;
        }
        if (currentSettings) {
            deviceState.maxPixelRatio = Number(currentSettings.maxPixelRatio) || 1.5;
            deviceState.precision = currentSettings.precision || 'mediump';
        }
        return deviceState;
    }

    /**
     * Membersihkan cache memori CPU (baik Map maupun Array) serta membatasi riwayat undo.
     */
    function trimGpuMemoryCache(currentSettings) {
        let trimmed = 0;

        if (window.meshCachePool) {
            if (window.meshCachePool instanceof Map) {
                const activeNames = new Set();
                if (window.S && Array.isArray(window.S.objects)) {
                    window.S.objects.forEach((o) => {
                        if (o && o.name) activeNames.add(o.name);
                    });
                }
                const keys = Array.from(window.meshCachePool.keys());
                for (let i = 0; i < keys.length; i++) {
                    const k = keys[i];
                    if (!activeNames.has(k) || window.meshCachePool.size > 4) {
                        window.meshCachePool.delete(k);
                        trimmed++;
                    }
                }
            } else if (Array.isArray(window.meshCachePool) && window.meshCachePool.length > 4) {
                const excess = window.meshCachePool.splice(0, window.meshCachePool.length - 4);
                trimmed += excess.length;
            }
        }

        if (Array.isArray(window.undoStack) && window.undoStack.length > 8) {
            const removed = window.undoStack.splice(0, window.undoStack.length - 8);
            trimmed += removed.length;
        }

        if (Array.isArray(window.redoStack) && window.redoStack.length > 0) {
            trimmed += window.redoStack.length;
            window.redoStack.length = 0;
        }

        const pcApp = getAppSafe();
        if (pcApp && pcApp.graphicsDevice && typeof pcApp.graphicsDevice.maxPixelRatio === 'number') {
            const cap = Number(currentSettings && currentSettings.maxPixelRatio) || 1.5;
            const nativeDpr = window.devicePixelRatio || 1;
            const appliedDpr = Math.max(0.5, Math.min(nativeDpr, cap));
            pcApp.graphicsDevice.maxPixelRatio = appliedDpr;
            deviceState.actualDpr = appliedDpr;
            if (typeof pcApp.resizeCanvas === 'function') {
                try { pcApp.resizeCanvas(); } catch (e) {}
            }
        }

        deviceState.lastGpuEvent = 'Cache Dibersihkan (' + trimmed + ')';
        logGpu('🧹 Memory/Undo cache trimmed: ' + trimmed + ' item');
        if (typeof window.__vtfOnGpuSettingsUpdated === 'function') {
            try { window.__vtfOnGpuSettingsUpdated(); } catch (e) {}
        }
        return trimmed;
    }

    /**
     * Membangun ulang mesh prosedural dasar (seperti Grid Floor) dan memaksa pembaruan material setelah context restored.
     */
    function attemptBasicSceneReinit() {
        const pcApp = getAppSafe();
        if (!pcApp || !pcApp.root) return false;

        try {
            if (window.VtfProceduralMotion && typeof window.VtfProceduralMotion.createGridFloor === 'function') {
                const oldGrid = pcApp.root.findByName ? pcApp.root.findByName('GridFloor') : null;
                if (oldGrid && typeof oldGrid.destroy === 'function') {
                    oldGrid.destroy();
                }
                window.VtfProceduralMotion.createGridFloor(pcApp);
            }

            const renders = typeof pcApp.root.findComponents === 'function'
                ? (pcApp.root.findComponents('render') || [])
                : [];
            renders.forEach((rc) => {
                if (!rc || !Array.isArray(rc.meshInstances)) return;
                rc.meshInstances.forEach((mi) => {
                    if (mi && mi.material && typeof mi.material.update === 'function') {
                        try { mi.material.update(); } catch (e) {}
                    }
                });
            });

            if (typeof pcApp.render === 'function') {
                pcApp.render();
            }
            return true;
        } catch (e) {
            logGpu('attemptBasicSceneReinit warning: ' + e.message);
            return false;
        }
    }

    function bindContextEvents(getSettingsFn, onRestoredFn) {
        const pcApp = getAppSafe();
        if (pcApp && typeof pcApp.on === 'function' && !pcApp.__vtfGpuMetricsBound) {
            pcApp.__vtfGpuMetricsBound = true;
            pcApp.on('update', sampleFrameMetrics);
        }

        const canvas = (pcApp && pcApp.graphicsDevice && pcApp.graphicsDevice.canvas) || document.getElementById('gl');
        if (!canvas || boundCanvas === canvas) return;
        boundCanvas = canvas;

        canvas.addEventListener('webglcontextlost', function (e) {
            const s = (typeof getSettingsFn === 'function') ? getSettingsFn() : {};
            deviceState.contextLostCount += 1;
            deviceState.lastGpuEvent = 'Context Lost (Resource GPU perlu dimuat ulang)';
            deviceState.needsSceneReload = true;
            logGpu('⚠ WebGL context lost #' + deviceState.contextLostCount);

            if (s && s.autoRecoverContext !== false) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof window.__vtfShowLoading === 'function') {
                    window.__vtfShowLoading('Konteks WebGL terputus, menunggu pemulihan driver...');
                }
            }

            setRecoveryStatus('⚠ Konteks GPU (WebGL) terputus. Resource mesh/tekstur custom mungkin perlu dimuat ulang.');

            if (typeof window.__vtfOnGpuSettingsUpdated === 'function') {
                try { window.__vtfOnGpuSettingsUpdated(); } catch (err) {}
            }
        }, false);

        canvas.addEventListener('webglcontextrestored', function () {
            if (typeof onRestoredFn === 'function') {
                try { onRestoredFn(); } catch (e) {}
            }

            attemptBasicSceneReinit();

            const hasCustomModels = !!(window.S && Array.isArray(window.S.objects) && window.S.objects.length > 0);
            if (hasCustomModels) {
                deviceState.lastGpuEvent = 'Context Restored (Sebagian — Model custom perlu re-import jika tidak tampil)';
                deviceState.needsSceneReload = true;
                setRecoveryStatus('⚠ Context WebGL dipulihkan. Jika model VRM/GLB tidak tampil, klik Muat Ulang / Import ulang model.');
            } else {
                deviceState.lastGpuEvent = 'Context Restored (Scene dasar siap)';
                deviceState.needsSceneReload = false;
                setRecoveryStatus('✓ Context WebGL dipulihkan.');
            }

            logGpu('ℹ WebGL context restored (hasCustomModels=' + hasCustomModels + ')');

            if (typeof window.__vtfHideLoading === 'function') {
                window.__vtfHideLoading();
            }

            if (typeof window.__vtfOnGpuSettingsUpdated === 'function') {
                try { window.__vtfOnGpuSettingsUpdated(); } catch (e) {}
            }
        }, false);
    }

    window.VtfGpuContextRecovery = {
        getDeviceState: function () { return deviceState; },
        detectDeviceInfo: detectDeviceInfo,
        trimGpuMemoryCache: trimGpuMemoryCache,
        attemptBasicSceneReinit: attemptBasicSceneReinit,
        bindContextEvents: bindContextEvents
    };
})();
