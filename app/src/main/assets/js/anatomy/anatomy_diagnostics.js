/* ===== VTuber Forge — js/anatomy/anatomy_diagnostics.js ===== */
// Diagnostik Terukur per Model: Hierarki Node, Render Components, SkinInstance, Joint Unik, Helper Node, Morph per Mesh, & Validasi Binding Ekspresi VRM

(function () {
    'use strict';

    function getSelectedEntity() {
        if (typeof window.S !== 'undefined' && window.S && window.S.selected) return window.S.selected;
        return null;
    }

    function collectMorphPerMeshStats(selEnt) {
        const api = window.VtfModelExpressionApi;
        const slots = (api && selEnt && typeof api.getMorphSlots === 'function')
            ? api.getMorphSlots(selEnt)
            : [];

        const byMesh = new Map();
        slots.forEach((slot) => {
            const key = slot.nodeName || (slot.meshIndex !== undefined ? ('Mesh_' + slot.meshIndex) : 'DefaultMesh');
            byMesh.set(key, (byMesh.get(key) || 0) + 1);
        });

        const perMeshList = [];
        byMesh.forEach((count, meshName) => {
            perMeshList.push(`${meshName}:${count}`);
        });

        return {
            totalMorphTargets: slots.length,
            morphMeshCount: byMesh.size,
            morphPerMesh: perMeshList
        };
    }

    function collectDiagnostics() {
        const selEnt = getSelectedEntity();
        const rec = (window.AnatomySolver && typeof window.AnatomySolver.getRecord === 'function')
            ? window.AnatomySolver.getRecord()
            : null;

        const modelDiag = (selEnt && selEnt._modelDiagnostics) ? selEnt._modelDiagnostics : null;
        const vrmMeta = (selEnt && selEnt._vrmMeta) ? selEnt._vrmMeta : null;
        const rigLive = (selEnt && typeof window.collectRigFromEntity === 'function')
            ? window.collectRigFromEntity(selEnt, false)
            : null;

        const morphStats = collectMorphPerMeshStats(selEnt);

        const api = window.VtfModelExpressionApi;
        const availableExprs = (api && selEnt && typeof api.getAvailableExpressions === 'function')
            ? api.getAvailableExpressions(selEnt)
            : [];
        const vrmExprNames = availableExprs.map(e => e.name);

        const validBindCount = vrmMeta
            ? (vrmMeta.validBindCount || 0)
            : (modelDiag ? (modelDiag.vrmValidBinds || 0) : 0);
        const invalidBindCount = vrmMeta
            ? (vrmMeta.invalidBindCount || 0)
            : (modelDiag ? (modelDiag.vrmInvalidBinds || 0) : 0);

        const mappedIds = (rec && rec.parts) ? Object.keys(rec.parts) : [];
        const activeBoxes = !!(window.AnatomyAnchorBoxes && window.AnatomyAnchorBoxes.isEnabled());
        const density = (window.AnatomyAnchorBoxes && window.AnatomyAnchorBoxes.getDensityMode)
            ? window.AnatomyAnchorBoxes.getDensityMode()
            : 'core';
        const selectedPart = (window.AnatomySelectionSphere && window.AnatomySelectionSphere.getSelectedPart)
            ? window.AnatomySelectionSphere.getSelectedPart()
            : null;
        const dragMode = (window.AnatomySelectionSphere && window.AnatomySelectionSphere.getDragMode)
            ? window.AnatomySelectionSphere.getDragMode()
            : 'rotate';

        return {
            modelName: selEnt ? (selEnt.name || 'Unnamed') : 'none',
            isRootModel: !!(selEnt && (selEnt._isVtfModelRoot || selEnt._isGLB)),
            vrmVersion: (vrmMeta && vrmMeta.vrmVersion) || (selEnt && selEnt._vrmVersion) || (modelDiag && modelDiag.vrmVersion) || 'N/A',
            hierarchyNodes: rigLive ? rigLive.hierarchyNodes.length : (modelDiag ? (modelDiag.nodeCount || 0) : 0),
            renderComponents: rigLive ? rigLive.renderComponents.length : (modelDiag ? (modelDiag.renderComponentCount || 0) : 0),
            skinInstances: rigLive ? rigLive.skinInstances.length : (modelDiag ? (modelDiag.skinInstanceCount || 0) : 0),
            declaredSkinJoints: modelDiag ? (modelDiag.skinJointSlots || 0) : 0,
            uniqueDeformBones: rigLive ? rigLive.bones.length : (modelDiag ? (modelDiag.uniqueDeformBones || 0) : 0),
            helperNodes: rigLive ? rigLive.helperNodes.length : (modelDiag ? (modelDiag.helperNodeCount || 0) : 0),
            morphMeshCount: morphStats.morphMeshCount,
            morphPerMesh: morphStats.morphPerMesh,
            totalMorphTargets: morphStats.totalMorphTargets,
            vrmExpressionCount: vrmExprNames.length,
            vrmExpressionNames: vrmExprNames,
            vrmValidBinds: validBindCount,
            vrmInvalidBinds: invalidBindCount,
            hasRecord: !!rec,
            isRigged: !!(rec && rec.isRigged),
            anatomyMappedCount: mappedIds.length,
            accessoryCount: (rec && Array.isArray(rec.accessories)) ? rec.accessories.length : 0,
            activeBoxes: activeBoxes,
            density: density,
            selectedPart: selectedPart,
            dragMode: dragMode,
            modelScale: rec ? Number((rec.modelScale || 0).toFixed(3)) : 0
        };
    }

    function formatSummary(info, verbose) {
        const d = info || collectDiagnostics();
        const isDebugVerbose = !!verbose || !!window.__VTF_DEBUG_VERBOSE;

        const morphDetail = isDebugVerbose
            ? '[' + (d.morphPerMesh.length > 0 ? d.morphPerMesh.join(',') : 'none') + ']'
            : '(' + d.morphMeshCount + 'mesh)';

        const exprDetail = isDebugVerbose
            ? '[' + (d.vrmExpressionNames.length > 0 ? d.vrmExpressionNames.join(',') : 'none') + ']'
            : `(valid:${d.vrmValidBinds},invalid:${d.vrmInvalidBinds})`;

        return [
            'MODEL_DIAG',
            'model=' + d.modelName + (d.isRootModel ? '(ROOT)' : '(CHILD)'),
            'ver=' + d.vrmVersion,
            'nodes=' + d.hierarchyNodes,
            'renders=' + d.renderComponents,
            'skins=' + d.skinInstances,
            'joints=' + d.uniqueDeformBones + '/' + d.declaredSkinJoints,
            'helpers=' + d.helperNodes,
            'anatomy=' + d.anatomyMappedCount,
            'morphs=' + d.totalMorphTargets + morphDetail,
            'vrmExpr=' + d.vrmExpressionCount + exprDetail,
            'boxes=' + (d.activeBoxes ? 'ON' : 'OFF') + ':' + d.density
        ].join(' | ');
    }

    function printReport(verbose) {
        const summary = formatSummary(null, verbose);
        if (typeof window.dbg === 'function') {
            try { window.dbg(summary); } catch (e) {}
        }
        if (typeof console !== 'undefined' && typeof console.log === 'function') {
            console.log(summary);
        }
        return summary;
    }

    window.AnatomyDiagnostics = {
        collect: collectDiagnostics,
        formatSummary: formatSummary,
        printReport: printReport
    };
})();
