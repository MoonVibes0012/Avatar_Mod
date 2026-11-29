/* ===== VTuber Forge — js/ui/gpu_settings_ui.js ===== */
// Antarmuka modal/drawer Pengaturan GPU, telemetri ringan (FPS/frame time/DPR), preset Stability, & tindakan pemulihan aman

(function () {
    'use strict';

    const MODAL_ID = 'gpuSettingsModal';
    let isOpen = false;
    let escBound = false;
    let telemetryTimer = null;

    function byId(id) {
        return document.getElementById(id);
    }

    function renderDeviceInfo(container, d, s) {
        if (!container) return;
        container.textContent = '';

        const row1 = document.createElement('div');
        const b1 = document.createElement('strong');
        b1.textContent = 'Renderer: ';
        row1.appendChild(b1);
        row1.appendChild(document.createTextNode(d.renderer || 'WebGL'));

        const activePrec = d.precision || 'mediump';
        const actualDpr = Number(d.actualDpr || d.maxPixelRatio || s.maxPixelRatio || 1).toFixed(2);
        const fpsLabel = (d.fps && d.fps > 0) ? `${d.fps} FPS (${d.frameTimeMs || 0} ms)` : 'Mengukur...';

        const row2 = document.createElement('div');
        const b2 = document.createElement('strong');
        b2.textContent = 'Performa: ';
        row2.appendChild(b2);
        row2.appendChild(document.createTextNode(`${fpsLabel} | DPR Aktual: ${actualDpr} | Shader: ${activePrec}`));

        const row3 = document.createElement('div');
        const b4 = document.createElement('strong');
        b4.textContent = 'Status Context: ';
        row3.appendChild(b4);
        row3.appendChild(document.createTextNode((d.lastGpuEvent || 'Normal') + ' (Context Lost: ' + (d.contextLostCount || 0) + ')'));

        container.appendChild(row1);
        container.appendChild(row2);
        container.appendChild(row3);

        const reloadNotice = byId('gpuContextReloadNotice');
        if (reloadNotice) {
            reloadNotice.style.display = d.needsSceneReload ? 'block' : 'none';
        }
    }

    function ensureModal() {
        let modal = byId(MODAL_ID);
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = MODAL_ID;
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-label', 'Pengaturan GPU');
        modal.style.cssText = [
            'position:fixed',
            'inset:0',
            'z-index:9990',
            'display:none',
            'align-items:center',
            'justify-content:center',
            'background:rgba(0,0,0,0.65)',
            'padding:14px'
        ].join(';');

        modal.innerHTML = [
            '<div id="gpuModalCard" style="width:100%;max-width:385px;max-height:86vh;overflow-y:auto;background:#161822;color:#f1f5f9;border:1px solid #2e3448;border-radius:10px;padding:14px;box-shadow:0 12px 32px rgba(0,0,0,0.55);font-family:system-ui,-apple-system,sans-serif;font-size:13px;">',
            '  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;border-bottom:1px solid #272c3d;padding-bottom:8px;">',
            '    <strong>🎮 Pengaturan & Stabilitas GPU</strong>',
            '    <button type="button" id="gpuCloseBtn" style="background:#262b3d;color:#fff;border:1px solid #3c435c;border-radius:6px;padding:4px 10px;cursor:pointer;">✕</button>',
            '  </div>',
            '  <div id="gpuDeviceInfo" style="background:#10121a;border:1px solid #232838;border-radius:7px;padding:8px;margin-bottom:10px;font-size:11px;line-height:1.5;color:#cbd5e1;">Memuat info GPU...</div>',
            '  <div id="gpuContextReloadNotice" style="display:none;background:#3b1d1d;border:1px solid #7f1d1d;border-radius:7px;padding:8px;margin-bottom:10px;font-size:11px;color:#fecaca;">',
            '    <div style="margin-bottom:6px;">⚠ Terjadi WebGL Context Lost. Resource mesh/tekstur custom tidak dipulihkan otomatis oleh browser.</div>',
            '    <button type="button" id="gpuReloadEngineBtn" style="width:100%;padding:6px;border-radius:5px;border:1px solid #ef4444;background:#991b1b;color:#fff;cursor:pointer;font-size:11px;">🔄 Muat Ulang WebView / Engine</button>',
            '  </div>',
            '  <div style="margin-bottom:10px;">',
            '    <label for="gpuPresetSelect" style="display:block;margin-bottom:4px;color:#94a3b8;font-size:12px;">Profil Beban GPU (Pilihan Eksplisit)</label>',
            '    <select id="gpuPresetSelect" style="width:100%;padding:7px 8px;border-radius:6px;background:#0e1017;color:#fff;border:1px solid #333a52;">',
            '      <option value="balanced">Balanced (DPR 1.25, AA On)</option>',
            '      <option value="stability">Hemat / Mali G72 MP3 (DPR 1.0, AA Off, Grid Off)</option>',
            '      <option value="quality">High Visuals (DPR 2.0, Shadows On)</option>',
            '      <option value="custom">Custom</option>',
            '    </select>',
            '  </div>',
            '  <div style="margin-bottom:10px;">',
            '    <div style="display:flex;justify-content:space-between;margin-bottom:4px;font-size:12px;">',
            '      <label for="gpuDprRange" style="color:#94a3b8;">Max Pixel Ratio (DPR Cap)</label>',
            '      <span id="gpuDprVal">1.25</span>',
            '    </div>',
            '    <input id="gpuDprRange" type="range" min="0.75" max="2.5" step="0.25" value="1.25" style="width:100%;">',
            '  </div>',
            '  <div style="margin-bottom:10px;">',
            '    <div style="display:flex;justify-content:space-between;margin-bottom:4px;font-size:12px;">',
            '      <label for="gpuAmbientRange" style="color:#94a3b8;">Ambient Light</label>',
            '      <span id="gpuAmbientVal">0.65</span>',
            '    </div>',
            '    <input id="gpuAmbientRange" type="range" min="0.1" max="1.2" step="0.05" value="0.65" style="width:100%;">',
            '  </div>',
            '  <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;font-size:12px;">',
            '    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">',
            '      <input id="gpuAaCheck" type="checkbox" checked> Antialiasing WebGL (efektif setelah reload)',
            '    </label>',
            '    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">',
            '      <input id="gpuGridCheck" type="checkbox" checked> Tampilkan Grid Lantai (hemat draw call jika off)',
            '    </label>',
            '    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">',
            '      <input id="gpuShadowCheck" type="checkbox"> Cast Shadows (Directional Light)',
            '    </label>',
            '    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">',
            '      <input id="gpuRecoverCheck" type="checkbox" checked> Tangani Event WebGL Context Lost',
            '    </label>',
            '  </div>',
            '  <div style="display:flex;gap:8px;flex-wrap:wrap;">',
            '    <button type="button" id="gpuTrimCacheBtn" style="flex:1;padding:8px;border-radius:6px;border:1px solid #3b4463;background:#20263a;color:#e2e8f0;cursor:pointer;font-size:12px;">🧹 Bersihkan Cache</button>',
            '    <button type="button" id="gpuResetBtn" style="padding:8px 10px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#f8fafc;cursor:pointer;font-size:12px;">Reset</button>',
            '  </div>',
            '</div>'
        ].join('');

        document.body.appendChild(modal);

        modal.addEventListener('click', function (e) {
            if (e.target === modal) setModalOpen(false);
        });

        if (!escBound) {
            escBound = true;
            document.addEventListener('keydown', function (e) {
                if (isOpen && e.key === 'Escape') {
                    setModalOpen(false);
                }
            });
        }

        byId('gpuCloseBtn').onclick = function () {
            setModalOpen(false);
        };

        byId('gpuReloadEngineBtn').onclick = function () {
            try {
                window.location.reload();
            } catch (e) {}
        };

        byId('gpuPresetSelect').onchange = function (e) {
            if (!window.GpuStability) return;
            const val = e.target.value;
            if (val === 'custom') return;
            window.GpuStability.applyPreset(val, true);
            syncControlsFromInfo();
        };

        byId('gpuDprRange').oninput = function (e) {
            const val = parseFloat(e.target.value);
            if (!isNaN(val) && window.GpuStability) {
                byId('gpuDprVal').textContent = val.toFixed(2);
                window.GpuStability.applySettings({ maxPixelRatio: val }, true);
                if (byId('gpuPresetSelect')) byId('gpuPresetSelect').value = 'custom';
            }
        };

        byId('gpuAmbientRange').oninput = function (e) {
            const val = parseFloat(e.target.value);
            if (!isNaN(val) && window.GpuStability) {
                byId('gpuAmbientVal').textContent = val.toFixed(2);
                window.GpuStability.applySettings({ ambientIntensity: val }, true);
                if (byId('gpuPresetSelect')) byId('gpuPresetSelect').value = 'custom';
            }
        };

        byId('gpuAaCheck').onchange = function (e) {
            if (!window.GpuStability) return;
            window.GpuStability.applySettings({ antialias: !!e.target.checked }, true);
            if (byId('gpuPresetSelect')) byId('gpuPresetSelect').value = 'custom';
        };

        byId('gpuGridCheck').onchange = function (e) {
            if (!window.GpuStability) return;
            window.GpuStability.applySettings({ gridVisible: !!e.target.checked }, true);
            if (byId('gpuPresetSelect')) byId('gpuPresetSelect').value = 'custom';
        };

        byId('gpuShadowCheck').onchange = function (e) {
            if (!window.GpuStability) return;
            window.GpuStability.applySettings({ shadowsEnabled: !!e.target.checked }, true);
            if (byId('gpuPresetSelect')) byId('gpuPresetSelect').value = 'custom';
        };

        byId('gpuRecoverCheck').onchange = function (e) {
            if (!window.GpuStability) return;
            window.GpuStability.applySettings({ autoRecoverContext: !!e.target.checked }, true);
        };

        byId('gpuTrimCacheBtn').onclick = function () {
            if (!window.GpuStability) return;
            window.GpuStability.trimGpuMemoryCache();
            syncControlsFromInfo();
        };

        byId('gpuResetBtn').onclick = function () {
            if (!window.GpuStability) return;
            window.GpuStability.applyPreset('balanced', true);
            syncControlsFromInfo();
        };

        return modal;
    }

    function syncControlsFromInfo() {
        const infoBox = byId('gpuDeviceInfo');
        if (!window.GpuStability || typeof window.GpuStability.getInfo !== 'function') {
            if (infoBox) infoBox.textContent = 'Modul GpuStability belum siap...';
            return;
        }
        const info = window.GpuStability.getInfo();
        const s = info.settings || {};
        const d = info.device || {};

        renderDeviceInfo(infoBox, d, s);

        if (byId('gpuPresetSelect')) byId('gpuPresetSelect').value = s.preset || 'balanced';
        if (byId('gpuDprRange')) {
            const dpr = Number(s.maxPixelRatio) || 1.25;
            byId('gpuDprRange').value = String(dpr);
            if (byId('gpuDprVal')) byId('gpuDprVal').textContent = dpr.toFixed(2);
        }
        if (byId('gpuAmbientRange')) {
            const amb = Number(s.ambientIntensity) || 0.65;
            byId('gpuAmbientRange').value = String(amb);
            if (byId('gpuAmbientVal')) byId('gpuAmbientVal').textContent = amb.toFixed(2);
        }
        if (byId('gpuAaCheck')) byId('gpuAaCheck').checked = (s.antialias !== false);
        if (byId('gpuGridCheck')) byId('gpuGridCheck').checked = (s.gridVisible !== false);
        if (byId('gpuShadowCheck')) byId('gpuShadowCheck').checked = !!s.shadowsEnabled;
        if (byId('gpuRecoverCheck')) byId('gpuRecoverCheck').checked = (s.autoRecoverContext !== false);
    }

    function setModalOpen(open) {
        const modal = ensureModal();
        isOpen = !!open;
        modal.style.display = isOpen ? 'flex' : 'none';
        if (telemetryTimer) {
            clearInterval(telemetryTimer);
            telemetryTimer = null;
        }
        if (isOpen) {
            syncControlsFromInfo();
            telemetryTimer = setInterval(function () {
                if (isOpen) syncControlsFromInfo();
            }, 1000);
        }
    }

    function toggleGpuSettingsModal() {
        setModalOpen(!isOpen);
    }

    window.__vtfOnGpuSettingsUpdated = function () {
        if (isOpen) syncControlsFromInfo();
    };

    window.toggleGpuSettingsModal = toggleGpuSettingsModal;

    const btnGpu = byId('btnGpuSettings');
    if (btnGpu) {
        btnGpu.addEventListener('click', function (e) {
            e.preventDefault();
            toggleGpuSettingsModal();
        });
    }
})();
