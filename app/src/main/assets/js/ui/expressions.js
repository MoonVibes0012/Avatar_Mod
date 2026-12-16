/* ===== VTuber Forge — js/ui/expressions.js ===== */
// Blendshape / Facial Expressions Preset & Custom Expressions (Menggunakan Kanonis VtfModelExpressionApi lintas Multi-Mesh)

(function () {
    'use strict';

    const EXPRESSION_PRESETS = {
        neutral:   { label: '😐 Neutral',   vrmKeys: ['neutral'], fallbackTokens: [] },
        happy:     { label: '😊 Happy',     vrmKeys: ['happy', 'joy', 'fun', 'smile'], fallbackTokens: ['happy', 'joy', 'smile', 'fun'] },
        angry:     { label: '😠 Angry',     vrmKeys: ['angry', 'anger'], fallbackTokens: ['angry', 'anger', 'frown'] },
        sad:       { label: '😢 Sad',       vrmKeys: ['sad', 'sorrow'], fallbackTokens: ['sad', 'sorrow'] },
        surprised: { label: '😮 Surprised', vrmKeys: ['surprised', 'surprise', 'oh'], fallbackTokens: ['surprised', 'surprise', 'oh'] },
        blink:     { label: '😉 Blink',     vrmKeys: ['blink', 'blinkLeft', 'blinkRight'], fallbackTokens: ['blink', 'eye_close', 'eyeclose'] }
    };

    const CUSTOM_EXPR_KEY = 'vtf.morph.presets.v1';

    // Ekspresi kustom dibaca dari localStorage supaya tidak hilang saat aplikasi ditutup.
    function loadCustomExpressions() {
        try {
            const raw = localStorage.getItem(CUSTOM_EXPR_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            const out = {};
            Object.keys(parsed || {}).forEach(function (name) {
                const entry = parsed[name];
                if (entry && Array.isArray(entry.weights)) out[name] = entry.weights;
            });
            return out;
        } catch (e) {
            return {};
        }
    }

    let customExpressions = loadCustomExpressions();
    let activePresetKey = null;

    function persistCustomExpressions() {
        try {
            const store = {};
            Object.keys(customExpressions).forEach(function (name) {
                store[name] = { createdAt: Date.now(), weights: customExpressions[name] };
            });
            localStorage.setItem(CUSTOM_EXPR_KEY, JSON.stringify(store));
            return true;
        } catch (e) {
            return false;
        }
    }

    function byId(id) {
        try {
            return document.getElementById(id);
        } catch (e) {
            return null;
        }
    }

    function setExprStatus(msg) {
        const el = byId('status');
        if (el) el.textContent = msg;
    }

    function logExpr(msg) {
        if (typeof window.dbg === 'function') {
            try { window.dbg(msg); } catch (e) {}
        } else if (typeof console !== 'undefined') {
            console.log(msg);
        }
    }

    function getSelectedModel() {
        if (typeof window.S !== 'undefined' && window.S && window.S.selected) return window.S.selected;
        try {
            if (typeof S !== 'undefined' && S && S.selected) return S.selected;
        } catch (e) {}
        return null;
    }

    function getExprApi() {
        return window.VtfModelExpressionApi || null;
    }

    function updateExprButtonState(presetKey) {
        activePresetKey = presetKey || null;
        document.querySelectorAll('.expr-btn[data-expr]').forEach(btn => {
            const key = btn.getAttribute('data-expr');
            btn.classList.toggle('active', !!activePresetKey && key === activePresetKey);
        });
    }
    window.updateExprButtonState = updateExprButtonState;

    function syncMorphSliderUI(slotIdx, weight) {
        const clamped = Math.max(0, Math.min(1, Number(weight) || 0));
        const slider = document.querySelector('#morphControls input[data-morph-idx="' + slotIdx + '"]');
        if (slider) slider.value = clamped.toFixed(2);
        const label = byId('morphVal_' + slotIdx);
        if (label) label.textContent = clamped.toFixed(2);
    }

    function syncAllSlidersFromInstances(entity) {
        const api = getExprApi();
        if (!api || !entity) return;
        const slots = api.getMorphSlots(entity);
        slots.forEach((slot, sIdx) => {
            syncMorphSliderUI(sIdx, api.getMorphWeight(entity, sIdx));
        });
    }

    /**
     * Menentukan objek yang benar-benar punya morph/shape untuk ekspresi.
     * Sebelumnya ekspresi hanya bekerja pada objek yang sedang terpilih, sehingga
     * menekan "Happy" saat yang terpilih adalah bone/tangan tidak melakukan apa pun.
     */
    function resolveExpressionTarget() {
        const api = getExprApi();
        if (!api) return getSelectedModel();

        const hasShapes = (ent) => {
            if (!ent) return false;
            try {
                const slots = api.getMorphSlots(ent);
                if (slots && slots.length) return true;
                const av = api.getAvailableExpressions ? api.getAvailableExpressions(ent) : [];
                return !!(av && av.length);
            } catch (e) { return false; }
        };

        const current = getSelectedModel();
        if (hasShapes(current)) return current;

        const list = (window.S && window.S.objects) || [];
        for (let i = 0; i < list.length; i++) {
            if (hasShapes(list[i])) return list[i];
        }

        // Belum ada shape sama sekali: buat 6 shape wajah prosedural pada kepala.
        const head = list.find(e => /kepala|head|wajah|face/i.test(String(e.name || ''))) || current;
        if (head && window.VtfMorphStudio && typeof window.VtfMorphStudio.generateFaceShapes === 'function') {
            try { window.VtfMorphStudio.generateFaceShapes(head); } catch (e) {}
            if (hasShapes(head)) return head;
        }
        return current;
    }

    function applyExpressionPreset(presetKey) {
        const selected = resolveExpressionTarget();
        if (!selected) {
            setExprStatus("⚠ Ekspresi '" + presetKey + "' belum bisa: belum ada objek di scene.");
            return;
        }

        const api = getExprApi();
        if (!api) {
            setExprStatus("⚠ API Ekspresi model belum tersedia.");
            return;
        }

        const slots = api.getMorphSlots(selected);
        const availableExprs = api.getAvailableExpressions(selected);

        if (slots.length === 0 && availableExprs.length === 0) {
            setExprStatus("⚠ Model ini tidak memiliki blendshape / ekspresi VRM.");
            return;
        }

        const preset = EXPRESSION_PRESETS[presetKey];
        if (!preset) return;

        if (presetKey === 'neutral') {
            api.resetToNeutral(selected);
            syncAllSlidersFromInstances(selected);
            updateExprButtonState('neutral');
            setExprStatus("Ekspresi: Neutral");
            return;
        }

        const matchedCount = api.setExpressionWeight(selected, presetKey, 1.0, {
            resetOthers: true,
            aliasKeys: preset.vrmKeys,
            fallbackTokens: preset.fallbackTokens
        });

        syncAllSlidersFromInstances(selected);
        updateExprButtonState(presetKey);

        if (matchedCount > 0) {
            setExprStatus("Ekspresi " + preset.label + " diterapkan (" + matchedCount + " binding)");
        } else {
            setExprStatus("Ekspresi '" + presetKey + "' tidak terpetakan pada model ini.");
        }
    }

    function renderCustomExpressions() {
        const listEl = byId('customExprList');
        if (!listEl) return;

        const keys = Object.keys(customExpressions);
        if (keys.length === 0) {
            listEl.innerHTML = '';
            return;
        }

        const safeEscape = (typeof window.escapeHtml === 'function')
            ? window.escapeHtml
            : (s => String(s || '').replace(/[&<>"']/g, c => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
            }[c])));

        listEl.innerHTML = keys.map(name =>
            `<div style="display:flex;gap:4px;align-items:stretch;">
                <button type="button" data-custom-expr="${safeEscape(name)}" style="flex:1;min-width:0;">★ ${safeEscape(name)}</button>
                <button type="button" data-del-expr="${safeEscape(name)}" title="Hapus ekspresi" style="flex:none;width:32px;color:#ff8a9a;">×</button>
            </div>`
        ).join('');

        listEl.querySelectorAll('button[data-del-expr]').forEach(btn => {
            btn.onclick = (ev) => {
                ev.stopPropagation();
                const name = btn.getAttribute('data-del-expr');
                if (!name || !customExpressions[name]) return;
                delete customExpressions[name];
                persistCustomExpressions();
                renderCustomExpressions();
                setExprStatus("🗑 Ekspresi kustom dihapus: " + name);
            };
        });

        listEl.querySelectorAll('button[data-custom-expr]').forEach(btn => {
            btn.onclick = () => {
                const name = btn.getAttribute('data-custom-expr');
                const weights = customExpressions[name];
                const selected = getSelectedModel();
                const api = getExprApi();
                if (!selected || !api || !Array.isArray(weights)) return;

                const slots = api.getMorphSlots(selected);
                if (slots.length === 0) return;

                api.resetAllMorphs(selected);
                weights.forEach((w, idx) => {
                    if (idx < slots.length) {
                        const num = Math.max(0, Math.min(1, Number(w) || 0));
                        api.setMorphWeight(selected, idx, num);
                        syncMorphSliderUI(idx, num);
                    }
                });
                updateExprButtonState(null);
                setExprStatus("Ekspresi custom diterapkan: " + name);
            };
        });
    }

    function saveCustomExpression() {
        const selected = getSelectedModel();
        const api = getExprApi();
        const slots = api ? api.getMorphSlots(selected) : [];
        if (!selected || slots.length === 0) {
            setExprStatus("⚠ Pilih model yang memiliki morph targets dulu!");
            return;
        }

        const nameInput = byId('customExprName');
        const rawName = nameInput ? nameInput.value.trim() : '';
        if (!rawName) {
            setExprStatus("⚠ Masukkan nama ekspresi kustom terlebih dahulu.");
            return;
        }

        const weights = slots.map((_, idx) => api.getMorphWeight(selected, idx));

        customExpressions[rawName] = weights;
        persistCustomExpressions();
        if (nameInput) nameInput.value = '';
        renderCustomExpressions();
        setExprStatus("✓ Ekspresi kustom disimpan: " + rawName);
        logExpr("Saved custom expression: " + rawName);
    }

    /**
     * Delegasi klik: panel kiri di-render ulang setiap boot/perubahan mode,
     * sehingga listener per-tombol (onclick) hilang bersama elemen lamanya.
     * Satu listener di document bertahan untuk semua render berikutnya.
     */
    function installExpressionDelegation() {
        if (window.__vtfExprDelegated) return;
        window.__vtfExprDelegated = true;
        document.addEventListener('click', (e) => {
            const btn = e.target && e.target.closest ? e.target.closest('.expr-btn[data-expr]') : null;
            if (!btn) return;
            if (btn.id === 'resetExprBtn') return; // punya jalur sendiri di bawah
            applyExpressionPreset(btn.getAttribute('data-expr'));
        }, true);
    }
    window.VtfInstallExpressionDelegation = installExpressionDelegation;

    function bindExpressionControls() {
        try {
            installExpressionDelegation();
            document.querySelectorAll('#exprButtons button[data-expr], .expr-btn[data-expr]').forEach(btn => {
                btn.onclick = () => {
                    const key = btn.getAttribute('data-expr');
                    applyExpressionPreset(key);
                };
            });

            const resetExprBtn = byId('resetExprBtn');
            if (resetExprBtn) {
                resetExprBtn.onclick = () => {
                    const selected = getSelectedModel();
                    const api = getExprApi();
                    if (!selected || !api) {
                        setExprStatus("⚠ Pilih model dulu!");
                        return;
                    }
                    api.resetToNeutral(selected);
                    syncAllSlidersFromInstances(selected);
                    updateExprButtonState('neutral');
                    setExprStatus("Semua ekspresi / morph di-reset ke neutral.");
                };
            }

            const saveCustomBtn = byId('saveCustomExprBtn');
            if (saveCustomBtn) {
                saveCustomBtn.onclick = saveCustomExpression;
            }

            renderCustomExpressions();
            if (activePresetKey) {
                updateExprButtonState(activePresetKey);
            }
        } catch (err) {
            logExpr("bindExpressionControls warning: " + err.message);
        }
    }

    /**
     * Pembungkus publik agar bisa dipanggil dari tool MCP `avatar.expression`.
     * @returns {{message: string}}
     */
    function applyExpression(presetKey, intensity) {
        try {
            applyExpressionPreset(presetKey);
        } catch (err) {
            setExprStatus("⚠ Ekspresi gagal: " + err.message);
        }
        const el = byId('status');
        return { message: el ? el.textContent : ('Ekspresi: ' + presetKey), preset: presetKey, intensity: intensity === undefined ? 1 : intensity };
    }
    window.applyExpression = applyExpression;

    bindExpressionControls();
    window.__vtfBindExpressionControls = bindExpressionControls;

    logExpr("✅ expressions.js loaded");
})();
