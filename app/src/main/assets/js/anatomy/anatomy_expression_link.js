/* ===== VTuber Forge — js/anatomy/anatomy_expression_link.js ===== */
// Sinkronisasi antara bagian kepala/wajah anatomi & morph/ekspresi VRM via Kanonis VtfModelExpressionApi

(function () {
    'use strict';

    let expressionSyncEnabled = true;

    function getSelectedModelEntity() {
        if (typeof window.S !== 'undefined' && window.S && window.S.selected) return window.S.selected;
        return null;
    }

    function getHeadPartEntry() {
        if (!window.AnatomySolver || typeof window.AnatomySolver.getRecord !== 'function') return null;
        const rec = window.AnatomySolver.getRecord();
        if (!rec || !rec.parts) return null;
        return rec.parts.head || rec.parts.neck || null;
    }

    function collectMorphNames(entity) {
        const api = window.VtfModelExpressionApi;
        if (api && entity && typeof api.getMorphSlots === 'function') {
            return api.getMorphSlots(entity).map(s => s.displayName || s.targetName);
        }
        return [];
    }

    function applyExpressionWeight(name, weight) {
        if (!expressionSyncEnabled || !name) return false;
        const entity = getSelectedModelEntity();
        if (!entity) return false;

        const w = Math.max(0, Math.min(1, Number(weight) || 0));
        const api = window.VtfModelExpressionApi;

        if (api && typeof api.setExpressionWeight === 'function') {
            const matchedBinds = api.setExpressionWeight(entity, name, w, {
                resetOthers: false,
                fallbackTokens: [String(name).toLowerCase()]
            });
            if (matchedBinds > 0) return true;

            const slots = api.getMorphSlots(entity);
            const targetLower = String(name).trim().toLowerCase();
            for (let i = 0; i < slots.length; i++) {
                const s = slots[i];
                if (
                    String(s.targetName || '').trim().toLowerCase() === targetLower ||
                    String(s.displayName || '').trim().toLowerCase() === targetLower
                ) {
                    return api.setMorphWeight(entity, i, w);
                }
            }
        }
        return false;
    }

    function getHeadTiltSummary() {
        const headEntry = getHeadPartEntry();
        if (!headEntry || !headEntry.offsetEuler) {
            return { pitch: 0, yaw: 0, roll: 0 };
        }
        return {
            pitch: Number(headEntry.offsetEuler.x.toFixed(2)),
            yaw: Number(headEntry.offsetEuler.y.toFixed(2)),
            roll: Number(headEntry.offsetEuler.z.toFixed(2))
        };
    }

    window.AnatomyExpressionLink = {
        setEnabled: function (flag) { expressionSyncEnabled = !!flag; },
        isEnabled: function () { return expressionSyncEnabled; },
        getMorphNames: function () {
            return collectMorphNames(getSelectedModelEntity());
        },
        getAvailableExpressions: function () {
            const entity = getSelectedModelEntity();
            const api = window.VtfModelExpressionApi;
            if (!entity || !api || typeof api.getAvailableExpressions !== 'function') return [];
            return api.getAvailableExpressions(entity).map(e => e.name);
        },
        setExpressionWeight: applyExpressionWeight,
        resetNeutral: function () {
            const entity = getSelectedModelEntity();
            const api = window.VtfModelExpressionApi;
            if (entity && api && typeof api.resetToNeutral === 'function') {
                api.resetToNeutral(entity);
            }
        },
        getHeadTiltSummary: getHeadTiltSummary
    };
})();
