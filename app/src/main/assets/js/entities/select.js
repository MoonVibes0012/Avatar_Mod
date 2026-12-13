/* ===== VTuber Forge — js/entities/select.js ===== */
// Seleksi objek (resolusi otomatis ke root model hasil impor), update tree, inspector UI, mode switching, & multi-mesh morph slider

(function () {
    'use strict';

    function setStatusSafe(msg) {
        const el = document.getElementById('status');
        if (el) el.textContent = msg;
    }

    function fallbackEscapeHtml(str) {
        return String(str === undefined || str === null ? '' : str).replace(/[&<>"']/g, c => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[c]));
    }

    /**
     * Memastikan jika yang diklik/dipilih adalah node anak di dalam hierarki model hasil impor,
     * seleksi otomatis diarahkan ke root model induknya.
     */
    function resolveModelRootEntity(entity) {
        if (!entity) return null;
        if (entity._vtfModelRoot) return entity._vtfModelRoot;
        let cur = entity;
        while (cur && cur.parent) {
            if (cur._isVtfModelRoot || cur._isGLB || cur._gltfJson) return cur;
            if (typeof window.S !== 'undefined' && window.S && Array.isArray(window.S.objects) && window.S.objects.indexOf(cur) !== -1) {
                return cur;
            }
            cur = cur.parent;
        }
        return entity;
    }
    window.resolveModelRootEntity = resolveModelRootEntity;

    function inspectEntityRig(entity) {
        if (!entity) return { hasSkinned: false, bones: [], skinInstances: [] };
        if (typeof window.collectRigFromEntity === 'function') {
            return window.collectRigFromEntity(entity, false);
        }
        const renders = typeof entity.findComponents === 'function'
            ? (entity.findComponents('render') || [])
            : (entity.render ? [entity.render] : []);
        let hasSkinned = false;
        for (let i = 0; i < renders.length; i++) {
            const rc = renders[i];
            if (rc && Array.isArray(rc.meshInstances) && rc.meshInstances.some(mi => mi && mi.skinInstance)) {
                hasSkinned = true;
                break;
            }
        }
        return { hasSkinned: hasSkinned, bones: [], skinInstances: [] };
    }

    function getEntityMorphSlots(entity) {
        if (!entity) return [];
        if (window.VtfModelExpressionApi && typeof window.VtfModelExpressionApi.getMorphSlots === 'function') {
            return window.VtfModelExpressionApi.getMorphSlots(entity);
        }
        if (entity._vrmMeta && Array.isArray(entity._vrmMeta.morphSlots)) {
            return entity._vrmMeta.morphSlots;
        }
        if (Array.isArray(entity._morphSlots) && entity._morphSlots.length > 0) {
            return entity._morphSlots;
        }
        if (entity._morphInstance && Array.isArray(entity._morphNames)) {
            return entity._morphNames.map((n, idx) => ({
                slotIndex: idx,
                morphInstance: entity._morphInstance,
                targetIndex: idx,
                targetName: n,
                displayName: n
            }));
        }
        return [];
    }

    function resetMode() {
        S.mode = 'object';
        document.querySelectorAll('[data-mode]').forEach(b => {
            b.classList.toggle('on', b.dataset.mode === 'object');
        });
        const vp = document.getElementById('vertexPanel'); if (vp) vp.style.display = 'none';
        const bp = document.getElementById('bonePanel'); if (bp) bp.style.display = 'none';
        const bec = document.getElementById('boneEditControls'); if (bec) bec.style.display = 'none';
        const modeEl = document.getElementById('mode'); if (modeEl) modeEl.textContent = 'OBJECT';
    }
    window.resetMode = resetMode;

    function setMode(mode) {
        if (mode === S.mode) return;

        if (mode !== 'object' && !S.selected) {
            window.vtfNotify("Pilih objek dulu sebelum masuk mode " + mode.toUpperCase() + ".");
            return;
        }

        if (mode === 'vertex' || mode === 'bone') {
            const rigInfo = inspectEntityRig(S.selected);
            const hasSkinned = rigInfo.hasSkinned;
            if (mode === 'vertex' && hasSkinned) {
                window.vtfNotify("Mode Vertex tidak tersedia untuk model skinned.\n\nGunakan mode Bone untuk model VRM/GLB skinned.");
                return;
            }
            if (mode === 'bone' && !hasSkinned) {
                window.vtfNotify("Mode Bone hanya tersedia untuk model dengan skeleton.\n\nImport model VRM/GLB yang punya tulang.");
                return;
            }
        }

        S.mode = mode;
        document.querySelectorAll('[data-mode]').forEach(b => {
            b.classList.toggle('on', b.dataset.mode === mode);
        });
        const vp = document.getElementById('vertexPanel'); if (vp) vp.style.display = 'none';
        const bp = document.getElementById('bonePanel'); if (bp) bp.style.display = 'none';
        const bec = document.getElementById('boneEditControls'); if (bec) bec.style.display = 'none';
        const modeEl = document.getElementById('mode'); if (modeEl) modeEl.textContent = mode.toUpperCase();

        if (mode === 'vertex' && typeof setupVertexEditing === 'function') {
            setupVertexEditing();
            if (S.mode === 'vertex' && vp) {
                vp.style.display = 'block';
                setStatusSafe("Mode Vertex aktif — geser slider untuk edit vertex");
            }
        } else if (mode === 'bone' && typeof setupBoneEditing === 'function') {
            setupBoneEditing();
            if (bp && bp.style.display === 'block') {
                setStatusSafe("Mode Bone aktif — pilih bone lalu rotasi");
            } else {
                resetMode();
                setStatusSafe("Mode Bone gagal — balik ke mode Object.");
            }
        } else if (mode === 'object') {
            setStatusSafe("Mode Object aktif — transform objek");
        }
    }
    window.setMode = setMode;

    function bindModeButtons() {
        document.querySelectorAll('[data-mode]').forEach(btn => {
            const mode = btn.dataset.mode;
            if (!btn.title) {
                btn.title = mode === 'object'
                    ? 'Transform objek (posisi / rotasi / scale)'
                    : mode === 'vertex'
                        ? 'Edit per-vertex (mesh non-skinned, maks 5000 vertex)'
                        : 'Rotasi bone (butuh model dengan skeleton)';
            }
            btn.classList.toggle('on', mode === (S.mode || 'object'));
            btn.onclick = () => setMode(mode);
        });
    }
    window.bindModeButtons = bindModeButtons;
    bindModeButtons();

    function syncTransformUI(entity) {
        if (!entity) return;
        const p = entity.getPosition ? entity.getPosition() : { x: 0, y: 0, z: 0 };
        const r = entity.getEulerAngles ? entity.getEulerAngles() : { x: 0, y: 0, z: 0 };
        const s = entity.getLocalScale ? entity.getLocalScale() : { x: 1, y: 1, z: 1 };

        const setPair = (numId, sliderId, outId, v, decimals, sMin, sMax) => {
            const numVal = Number(v);
            const safeV = isFinite(numVal) ? numVal : 0;
            const n = document.getElementById(numId);
            const sl = document.getElementById(sliderId);
            const out = document.getElementById(outId);
            if (n) n.value = String(safeV);
            if (sl) {
                const clamped = (sMin !== undefined && sMax !== undefined)
                    ? Math.max(sMin, Math.min(sMax, safeV))
                    : safeV;
                sl.value = String(clamped);
            }
            if (out) out.textContent = decimals !== undefined ? safeV.toFixed(decimals) : String(safeV);
        };

        setPair('px', 'pxR', 'pxo', p.x, 2, -10, 10);
        setPair('py', 'pyR', 'pyo', p.y, 2, -10, 10);
        setPair('pz', 'pzR', 'pzo', p.z, 2, -10, 10);
        setPair('sc', 'scR', 'sco', s.x, 2, 0.1, 5);
        setPair('rx', 'rxR', 'rxo', r.x, 0, -180, 180);
        setPair('ry', 'ryR', 'ryo', r.y, 0, -180, 180);
        setPair('rz', 'rzR', 'rzo', r.z, 0, -180, 180);
    }
    window.syncTransformUI = syncTransformUI;

    function updateTree() {
        const treeEl = document.getElementById('tree');
        if (!treeEl) return;
        const safeEscape = typeof window.escapeHtml === 'function'
            ? window.escapeHtml
            : fallbackEscapeHtml;
        treeEl.innerHTML = S.objects.map((o, i) => `<button type="button" class="${o === S.selected ? 'sel' : ''}" data-idx="${i}">${safeEscape(o && o.name ? o.name : ('Obj_' + i))}</button>`).join('');
        treeEl.querySelectorAll('button').forEach(b => {
            b.onclick = () => selectObject(S.objects[parseInt(b.dataset.idx, 10)]);
        });
    }
    window.updateTree = updateTree;

    function selectObject(rawEntity) {
        const entity = resolveModelRootEntity(rawEntity);

        if (S.selected !== entity && S.mode === 'bone') {
            resetMode();
        }

        S.selected = entity || null;
        const selEl = document.getElementById('sel');
        if (selEl) selEl.textContent = S.selected ? (S.selected.name || 'Objek') : 'Nothing selected';
        updateTree();

        if (S.selected) {
            inspectEntityRig(S.selected);
            syncTransformUI(S.selected);

            if (S.selected.render && S.selected.render.material) {
                let m = S.selected.render.material;
                if (Array.isArray(m)) m = m[0];
                if (m && m.diffuse) {
                    const colorEl = document.getElementById('color');
                    const roughEl = document.getElementById('rough');
                    const roughOut = document.getElementById('rougho');
                    const metalEl = document.getElementById('metal');
                    const metalOut = document.getElementById('meto');
                    if (colorEl && typeof window.rgbToHex === 'function') {
                        colorEl.value = window.rgbToHex(m.diffuse.r, m.diffuse.g, m.diffuse.b);
                    }
                    const glossVal = Number(m.gloss);
                    const metalVal = Number(m.metalness);
                    if (roughEl && isFinite(glossVal)) roughEl.value = String(glossVal);
                    if (roughOut) roughOut.textContent = (isFinite(glossVal) ? glossVal : 0).toFixed(2);
                    if (metalEl && isFinite(metalVal)) metalEl.value = String(metalVal);
                    if (metalOut) metalOut.textContent = (isFinite(metalVal) ? metalVal : 0).toFixed(2);
                }
            }

            const animControls = document.getElementById('animControls');
            const animSelect = document.getElementById('animSelect');
            if (animControls && animSelect) {
                if (Array.isArray(S.selected._animNames) && S.selected._animNames.length > 0) {
                    animControls.style.display = 'block';
                    animSelect.innerHTML = '<option value="">-- Pilih Animasi --</option>';
                    S.selected._animNames.forEach((name, idx) => {
                        const opt = document.createElement('option');
                        opt.value = String(idx);
                        opt.textContent = name;
                        animSelect.appendChild(opt);
                    });
                } else {
                    animControls.style.display = 'none';
                }
            }

            const morphSection = document.getElementById('morphSection');
            const morphControls = document.getElementById('morphControls');
            const expressionSection = document.getElementById('expressionSection');
            const morphSlots = getEntityMorphSlots(S.selected);
            const hasExpressions = window.VtfModelExpressionApi
                ? window.VtfModelExpressionApi.getAvailableExpressions(S.selected).length > 0
                : false;

            if (morphSection && morphControls) {
                morphControls.innerHTML = '';
                if (morphSlots.length > 0 || hasExpressions) {
                    morphSection.style.display = 'block';
                    if (expressionSection) expressionSection.style.display = 'block';
                    const safeEscape = typeof window.escapeHtml === 'function'
                        ? window.escapeHtml
                        : fallbackEscapeHtml;

                    morphSlots.forEach((slot, idx) => {
                        const div = document.createElement('div');
                        div.className = 'field';
                        const curWeight = window.VtfModelExpressionApi
                            ? window.VtfModelExpressionApi.getMorphWeight(S.selected, idx)
                            : 0;
                        const labelText = slot.displayName || slot.targetName || `Shape_${idx}`;
                        div.innerHTML = `<label>${safeEscape(labelText)} <span id="morphVal_${idx}">${curWeight.toFixed(2)}</span></label> <input type="range" min="0" max="1" step="0.01" value="${curWeight.toFixed(2)}" data-morph-idx="${idx}" class="morph-slider">`;
                        morphControls.appendChild(div);
                    });

                    morphControls.querySelectorAll('input[type=range]').forEach(input => {
                        input.oninput = (e) => {
                            const val = parseFloat(e.target.value);
                            if (!isFinite(val)) return;
                            const idx = parseInt(e.target.dataset.morphIdx, 10);
                            if (isNaN(idx) || !morphSlots[idx]) return;
                            const label = document.getElementById('morphVal_' + idx);
                            if (label) label.textContent = val.toFixed(2);
                            if (window.VtfModelExpressionApi) {
                                window.VtfModelExpressionApi.setMorphWeight(S.selected, idx, val);
                            } else if (morphSlots[idx].morphInstance && typeof morphSlots[idx].morphInstance.setWeight === 'function') {
                                morphSlots[idx].morphInstance.setWeight(morphSlots[idx].targetIndex, val);
                            }
                        };
                    });
                } else {
                    // Objek tanpa morph: tampilkan jalan keluar, jangan biarkan panel kosong.
                    morphSection.style.display = 'block';
                    if (expressionSection) expressionSection.style.display = 'none';
                    var vcount = 0;
                    try {
                        var rc0 = (typeof S.selected.findComponents === 'function') ? S.selected.findComponents('render') : [];
                        rc0.forEach(function (c) {
                            (c.meshInstances || []).forEach(function (mi) {
                                if (mi && mi.mesh && mi.mesh.vertexBuffer) {
                                    vcount = Math.max(vcount, mi.mesh.vertexBuffer.numVertices || 0);
                                }
                            });
                        });
                    } catch (e) {}
                    if (vcount >= 300) {
                        morphControls.innerHTML =
                            '<div style="font-size:11px;opacity:.7;line-height:1.5;margin-bottom:6px;">'
                            + 'Objek ini belum punya shape. Buat 6 shape wajah otomatis (Blink, Mouth, Smile, Brow, Squint) lalu ekstrak jadi objek baru.'
                            + '</div>'
                            + '<button type="button" id="morphQuickGen" style="width:100%;">Buat Shape Wajah</button>';
                    } else {
                        morphControls.innerHTML =
                            '<div style="font-size:11px;opacity:.7;line-height:1.5;">'
                            + 'Objek ini terlalu sederhana (' + vcount + ' vertex) untuk shape wajah. '
                            + 'Impor model VRM/GLB dengan mesh padat, atau pakai <b>Buat avatar dasar</b> dari menu kosong.'
                            + '</div>';
                    }
                    const quickGen = document.getElementById('morphQuickGen');
                    if (quickGen) {
                        quickGen.onclick = function () {
                            if (window.VtfMorphStudio && typeof window.VtfMorphStudio.generateFaceShapes === 'function') {
                                window.VtfMorphStudio.generateFaceShapes(S.selected);
                                selectObject(S.selected);
                            } else {
                                setStatusSafe('⚠ Modul Morph Lab belum siap.');
                            }
                        };
                    }
                }
            }

            if (S.mode === 'vertex' && typeof setupVertexEditing === 'function') {
                setupVertexEditing();
                if (S.mode === 'vertex') {
                    const vp = document.getElementById('vertexPanel'); if (vp) vp.style.display = 'block';
                }
            }
            if (S.mode === 'bone' && typeof setupBoneEditing === 'function') {
                setupBoneEditing();
                const bp = document.getElementById('bonePanel');
                if (bp && bp.style.display !== 'block') {
                    resetMode();
                    setStatusSafe("Objek baru tidak punya skeleton — kembali ke mode Object.");
                }
            }
        } else {
            resetMode();
            const ac = document.getElementById('animControls'); if (ac) ac.style.display = 'none';
            const ms = document.getElementById('morphSection'); if (ms) ms.style.display = 'none';
            const es = document.getElementById('expressionSection'); if (es) es.style.display = 'none';
            if (typeof window.updateExprButtonState === 'function') window.updateExprButtonState(null);
        }
    }
    window.selectObject = selectObject;
})();
