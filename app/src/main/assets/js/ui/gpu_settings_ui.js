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
        modal.className = 'modal';
        modal.style.display = 'none';

        modal.innerHTML = [
            '<div class="modal-card" role="document">',
            '  <div class="modal-head">',
            '    <span class="modal-dot" aria-hidden="true"></span>',
            '    <strong class="modal-title">Pengaturan &amp; Stabilitas GPU</strong>',
            '    <button type="button" id="gpuCloseBtn" class="modal-close" aria-label="Tutup">✕</button>',
            '  </div>',
            '  <div id="gpuDeviceInfo" class="modal-info">Memuat info GPU...</div>',
            '  <div id="gpuContextReloadNotice" class="modal-notice" style="display:none">',
            '    <div class="modal-notice-text">⚠ Terjadi WebGL Context Lost. Resource mesh/tekstur custom tidak dipulihkan otomatis oleh browser.</div>',
            '    <button type="button" id="gpuReloadEngineBtn" class="btn-danger">Muat Ulang WebView / Engine</button>',
            '  </div>',
            '  <div class="modal-field">',
            '    <label for="gpuPresetSelect" class="modal-label">Profil Beban GPU</label>',
            '    <select id="gpuPresetSelect">',
            '      <option value="balanced">Balanced (DPR 1.25, AA On)</option>',
            '      <option value="stability">Hemat / Mali G72 MP3 (DPR 1.0, AA Off, Grid Off)</option>',
            '      <option value="quality">High Visuals (DPR 2.0, Shadows On)</option>',
            '      <option value="custom">Custom</option>',
            '    </select>',
            '  </div>',
            '  <div class="modal-field">',
            '    <div class="modal-label-row">',
            '      <label for="gpuDprRange" class="modal-label">Max Pixel Ratio (DPR Cap)</label>',
            '      <span id="gpuDprVal" class="modal-value">1.25</span>',
            '    </div>',
            '    <input id="gpuDprRange" type="range" min="0.75" max="2.5" step="0.25" value="1.25">',
            '  </div>',
            '  <div class="modal-field">',
            '    <div class="modal-label-row">',
            '      <label for="gpuAmbientRange" class="modal-label">Ambient Light</label>',
            '      <span id="gpuAmbientVal" class="modal-value">0.65</span>',
            '    </div>',
            '    <input id="gpuAmbientRange" type="range" min="0.1" max="1.2" step="0.05" value="0.65">',
            '  </div>',
            '  <div class="modal-checks">',
            '    <label class="modal-check"><input id="gpuAaCheck" type="checkbox" checked> Antialiasing WebGL (efektif setelah reload)</label>',
            '    <label class="modal-check"><input id="gpuGridCheck" type="checkbox" checked> Tampilkan Grid Lantai (hemat draw call jika off)</label>',
            '    <label class="modal-check"><input id="gpuShadowCheck" type="checkbox"> Cast Shadows (Directional Light)</label>',
            '    <label class="modal-check"><input id="gpuRecoverCheck" type="checkbox" checked> Tangani Event WebGL Context Lost</label>',
            '  </div>',
            '  <div class="modal-actions">',
            '    <button type="button" id="gpuTrimCacheBtn" class="btn-ghost">Bersihkan Cache</button>',
            '    <button type="button" id="gpuResetBtn" class="btn-ghost">Reset</button>',
            '  </div>',
            '</div>'
        ].join('\n');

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
