/* ===== VTuber Forge — js/core/gpu_stability.js ===== */
// Pengaturan preset & stabilitas GPU (Balanced, Stability / Mali G72 MP3, Quality) + opsi grid & antialias

(function () {
    'use strict';

    const STORAGE_KEY = 'vtuber_forge_gpu_settings_v2';

    const PRESETS = {
        balanced: {
            preset: 'balanced',
            maxPixelRatio: 1.25,
            precision: 'mediump',
            antialias: true,
            gridVisible: true,
            ambientIntensity: 0.65,
            shadowsEnabled: false,
            autoRecoverContext: true
        },
        stability: {
            preset: 'stability',
            maxPixelRatio: 1.0,
            precision: 'mediump',
            antialias: false,
            gridVisible: false,
            ambientIntensity: 0.72,
            shadowsEnabled: false,
            autoRecoverContext: true
        },
        quality: {
            preset: 'quality',
            maxPixelRatio: 2.0,
            precision: 'highp',
            antialias: true,
            gridVisible: true,
            ambientIntensity: 0.60,
            shadowsEnabled: true,
            autoRecoverContext: true
        }
    };

    let currentSettings = Object.assign({}, PRESETS.balanced);

    function getAppSafe() {
        if (typeof window.getPcApp === 'function') {
            const a = window.getPcApp();
            if (a) return a;
        }
        return (typeof window.app !== 'undefined' && window.app) ? window.app : null;
    }

    function loadSavedSettings() {
        try {
            if (!window.localStorage) return;
            const raw = window.localStorage.getItem(STORAGE_KEY) || window.localStorage.getItem('vtuber_forge_gpu_settings_v1');
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                currentSettings = Object.assign({}, PRESETS.balanced, parsed);
            }
        } catch (e) {}
    }

    function persistSettings(saveToStorage) {
        if (!saveToStorage) return;
        try {
            if (!window.localStorage) return;
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(currentSettings));
        } catch (e) {}
    }

    function detectActualPrecision(gd) {
        if (!gd) return 'mediump';
        if (typeof gd.precision === 'string' && gd.precision) return gd.precision;
        try {
            const gl = gd.gl;
            if (gl && typeof gl.getShaderPrecisionFormat === 'function') {
                const fmt = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
                return (fmt && fmt.precision > 0) ? 'highp' : 'mediump';
            }
        } catch (e) {}
        return 'mediump';
    }

    function applyGridVisibility(pcApp, visible) {
        if (!pcApp || !pcApp.root) return;
        try {
            const grid = pcApp.root.findByName ? pcApp.root.findByName('GridFloor') : null;
            if (grid) {
                grid.enabled = !!visible;
            }
        } catch (e) {}
    }

function applyToScene() {
    const pcApp = getAppSafe();
    const recovery = window.VtfGpuContextRecovery;
    const dev = (recovery && typeof recovery.getDeviceState === 'function')
        ? recovery.getDeviceState()
        : null;

        if (pcApp && pcApp.graphicsDevice) {
            const gd = pcApp.graphicsDevice;
            const nativeDpr = window.devicePixelRatio || 1;
            const cap = Number(currentSettings.maxPixelRatio) || 1.25;
            const appliedDpr = Math.max(0.5, Math.min(nativeDpr, cap));
            gd.maxPixelRatio = appliedDpr;

            const actualPrec = detectActualPrecision(gd);
            const desiredPrec = (currentSettings.precision === 'highp') ? 'highp' : 'mediump';
            if (dev) {
                dev.maxPixelRatio = cap;
                dev.actualDpr = appliedDpr;
                dev.precision = actualPrec;
                dev.precisionNeedsReload = (actualPrec !== desiredPrec);
            }

            if (typeof pcApp.resizeCanvas === 'function') {
                try { pcApp.resizeCanvas(); } catch (e) {}
            }
        }

        if (pcApp && pcApp.scene) {
            const amb = Number(currentSettings.ambientIntensity);
            if (!isNaN(amb) && pcApp.scene.ambientLight) {
                pcApp.scene.ambientLight.set(amb, amb, amb);
            }
            if (pcApp.root && typeof pcApp.root.findComponents === 'function') {
                const lights = pcApp.root.findComponents('light');
                for (let i = 0; i < lights.length; i++) {
                    const l = lights[i];
                    if (l && l.type === 'directional') {
                        l.castShadows = !!currentSettings.shadowsEnabled;
                    }
                }
            }
            applyGridVisibility(pcApp, currentSettings.gridVisible !== false);
        }

if (recovery) {
    if (typeof recovery.detectDeviceInfo === 'function') {
        recovery.detectDeviceInfo(currentSettings);
    }
    if (typeof recovery.bindContextEvents === 'function') {
        recovery.bindContextEvents(
            function () { return currentSettings; },
            function () { applyToScene(); }
        );
    }
}

        if (typeof window.__vtfOnGpuSettingsUpdated === 'function') {
            try { window.__vtfOnGpuSettingsUpdated(); } catch (e) {}
        }
    }

    function applyPreset(presetName, saveToStorage) {
        const p = PRESETS[presetName] || PRESETS.balanced;
        currentSettings = Object.assign({}, currentSettings, p);
        persistSettings(!!saveToStorage);
        applyToScene();
    }

    function applySettings(partial, saveToStorage) {
        if (!partial || typeof partial !== 'object') return;
        currentSettings = Object.assign({}, currentSettings, partial);
        if (!partial.preset) {
            currentSettings.preset = 'custom';
        }
        persistSettings(!!saveToStorage);
        applyToScene();
    }

    function trimGpuMemoryCache() {
        if (window.VtfGpuContextRecovery && typeof window.VtfGpuContextRecovery.trimGpuMemoryCache === 'function') {
            return window.VtfGpuContextRecovery.trimGpuMemoryCache(currentSettings);
        }
        return 0;
    }

    function getPreInitContextOptions() {
        loadSavedSettings();
        return {
            antialias: currentSettings.antialias !== false,
            maxPixelRatio: Number(currentSettings.maxPixelRatio) || 1.25
        };
    }

    function getInfo() {
        const pcApp = getAppSafe();
const dev = (window.VtfGpuContextRecovery
        && typeof window.VtfGpuContextRecovery.detectDeviceInfo === 'function')
    ? window.VtfGpuContextRecovery.detectDeviceInfo(currentSettings)
    : { renderer: 'WebGL', contextLostCount: 0, lastGpuEvent: 'Normal', fps: 0, frameTimeMs: 0 };
        if (pcApp && pcApp.graphicsDevice) {
            const actualPrec = detectActualPrecision(pcApp.graphicsDevice);
            dev.precision = actualPrec;
            dev.precisionNeedsReload = (actualPrec !== (currentSettings.precision || 'mediump'));
            dev.actualDpr = pcApp.graphicsDevice.maxPixelRatio || dev.actualDpr || 1.0;
        }
        return {
            settings: Object.assign({}, currentSettings),
            device: Object.assign({}, dev)
        };
    }

    window.GpuStability = {
        PRESETS: PRESETS,
        applyPreset: applyPreset,
        applySettings: applySettings,
        applyToScene: applyToScene,
        trimGpuMemoryCache: trimGpuMemoryCache,
        getPreInitContextOptions: getPreInitContextOptions,
        getInfo: getInfo
    };

    loadSavedSettings();

    function trySyncInitial() {
        if (!getAppSafe()) return false;
        applyToScene();
        return true;
    }

    // Tunda sinkronisasi awal sampai DOM siap. Saat file ini dievaluasi,
    // canvas #gl mungkin sudah ada di DOM, tetapi kita sengaja menunda
    // pembuatan pc.Application agar parser tidak terblokir oleh init WebGL
    // di tengah urutan 50 <script>.
    function scheduleInitialSync() {
        if (!trySyncInitial()) {
            let tries = 0;
            const t = setInterval(function () {
                tries++;
                let ok = false;
                try {
                    ok = trySyncInitial();
                } catch (e) {
                    // Jangan biarkan interval berjalan selamanya saat init gagal
                    console.warn('gpu_stability init failed:', e);
                    ok = true;
                }
                if (ok || tries > 120) clearInterval(t);
            }, 100);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', scheduleInitialSync);
    } else {
        scheduleInitialSync();
    }
})();
