/* ===== VTuber Forge — js/entities/create.js ===== */
// Pembuatan objek primitive, bone, dan avatar parts.
//
// Sejak vtf-engine/2, tombol primitif TIDAK lagi memanggil PlayCanvas langsung:
// semua lewat VtfEngine.scene.create() supaya geometri, limit, winding,
// material, dan undo identik dengan CLI/MCP headless.

(function () {
    'use strict';

    function setCreateStatus(msg) {
        try {
            const el = document.getElementById('status');
            if (el) el.textContent = msg;
        } catch (e) {}
    }

    function getCreateApp() {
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

    function getCreateState() {
        if (typeof window.S !== 'undefined' && window.S) return window.S;
        try {
            if (typeof S !== 'undefined' && S) return S;
        } catch (e) {}
        return null;
    }

    // Tipe lama -> kind engine
    var KIND_ALIAS = {
        box: 'box',
        cube: 'box',
        roundedbox: 'roundedBox',
        sphere: 'sphere',
        uvsphere: 'sphere',
        cylinder: 'cylinder',
        cone: 'cone',
        torus: 'torus',
        capsule: 'capsule',
        plane: 'plane',
        bone: 'bone',
        humanoidbone: 'humanoidBone',
        body: 'capsule',
        head: 'sphere',
        eye: 'sphere',
        hair: 'box'
    };

    var PRESET = {
        bone: { scale: [0.16, 0.65, 0.16], position: [0, 1.0, 0], color: [0.22, 0.85, 0.65], flags: { isBoneHelper: true } },
        humanoidBone: { scale: [0.12, 0.5, 0.12], position: [0, 1.0, 0], color: [0.35, 0.9, 0.75], flags: { isBoneHelper: true } },
        plane: { scale: [2.0, 1.0, 2.0], params: { axis: 'y' } },
        body: { scale: [0.7, 1.0, 0.45] },
        head: { scale: [0.55, 0.6, 0.55], position: [0, 1.65, 0] },
        eye: { scale: [0.1, 0.14, 0.08], position: [0.11, 1.68, 0.24] },
        hair: { scale: [0.6, 0.7, 0.35], position: [0, 1.55, -0.18] }
    };

    function resolveKind(type) {
        const key = String(type || 'box').toLowerCase();
        return KIND_ALIAS[key] || 'box';
    }

    /**
     * @param {string} type  kind primitif (box|cone|torus|bone|...)
     * @param {string} [name]
     * @param {object} [options] { params, position, rotation, scale, color, select }
     */
    function addObj(type, name, options) {
        const pcApp = getCreateApp();
        const st = getCreateState();
        if (!pcApp || !pcApp.root || !st) {
            setCreateStatus("⚠ Scene belum siap.");
            return null;
        }

        const kind = resolveKind(type);
        const preset = PRESET[String(type || '').toLowerCase()] || {};
        const opts = Object.assign({}, preset, options || {});
        const label = name || type || kind;

        try {
            if (!window.VtfEngine || !window.VtfApi) {
                return legacyAddObj(kind, label, opts);
            }

            let node = null;
            let entity = null;

            window.VtfEngine.scene.withSilent(function () {
                node = window.VtfApi.create(kind, {
                    name: label === kind ? null : label,
                    position: opts.position,
                    rotation: opts.rotation,
                    scale: opts.scale,
                    color: opts.color,
                    params: opts.params
                });
                const adapter = window.VtfEngine.adapter;
                entity = adapter && adapter.nodes ? adapter.nodes[node.id] : null;
                if (entity) {
                    entity._baseScale = entity.getLocalScale().clone();
                    entity._baseRot = entity.getEulerAngles().clone();
                    if (opts.flags) {
                        Object.assign(node.flags, opts.flags);
                        if (opts.flags.isBoneHelper) entity._isBoneHelper = true;
                    }
                    if (!Array.isArray(st.objects)) st.objects = [];
                    if (st.objects.indexOf(entity) === -1) st.objects.push(entity);
                }
            });

            if (!entity) {
                setCreateStatus("⚠ Objek dibuat di data, tapi entity GPU gagal dibuat.");
                return null;
            }

            if (typeof window.saveState === 'function') window.saveState('create:' + node.name);
            if (typeof window.updateTree === 'function') window.updateTree();
            if (opts.select !== false && typeof window.selectObject === 'function') window.selectObject(entity);

            setCreateStatus("Ditambahkan: " + node.name + " (" + kind + ")");
            return entity;
        } catch (err) {
            setCreateStatus("⚠ Gagal menambah objek: " + err.message);
            return null;
        }
    }
    window.addObj = addObj;

    /**
     * Jalur cadangan bila engine belum termuat (mis. di unit test lama).
     * Sengaja memakai geometri engine juga agar bentuknya sama.
     */
    function legacyAddObj(kind, label, opts) {
        const pcApp = getCreateApp();
        const st = getCreateState();
        const id = (typeof st.maxId === 'number' && isFinite(st.maxId)) ? st.maxId++ : 1;
        const e = new pc.Entity(`${label}-${id}`);
        const geo = window.VtfEngineCore.geometry.build(kind, opts.params || {});
        const mesh = new pc.Mesh(pcApp.graphicsDevice);
        mesh.setPositions(geo.positions);
        mesh.setNormals(geo.normals);
        mesh.setUvs(0, geo.uvs);
        mesh.setIndices(new Uint16Array(geo.indices));
        mesh.update(pc.PRIMITIVE_TRIANGLES);

        const m = new pc.StandardMaterial();
        const c = opts.color || [0.68, 0.32, 0.92];
        m.diffuse = new pc.Color(c[0], c[1], c[2]);
        m.gloss = 0.45;
        if (typeof m.update === 'function') m.update();

        e.addComponent('render', { type: 'asset', castShadows: false });
        e.render.meshInstances = [new pc.MeshInstance(mesh, m)];
        if (opts.position) e.setPosition(opts.position[0], opts.position[1], opts.position[2]);
        if (opts.scale) e.setLocalScale(opts.scale[0], opts.scale[1], opts.scale[2]);
        e._baseScale = e.getLocalScale().clone();
        e._baseRot = e.getEulerAngles().clone();

        pcApp.root.addChild(e);
        if (!Array.isArray(st.objects)) st.objects = [];
        st.objects.push(e);
        if (typeof window.saveState === 'function') window.saveState('create:' + e.name);
        if (typeof window.updateTree === 'function') window.updateTree();
        if (typeof window.selectObject === 'function') window.selectObject(e);
        return e;
    }

    function bindCreateControls() {
        try {
            document.querySelectorAll('[data-add]').forEach(b => {
                b.onclick = () => addObj(b.dataset.add);
            });
        } catch (err) {
            setCreateStatus("⚠ Gagal bind tombol primitif: " + err.message);
        }
    }

    bindCreateControls();
    window.__vtfBindCreateControls = bindCreateControls;
})();
