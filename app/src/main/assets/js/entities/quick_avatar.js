/* ===== VTuber Forge — js/entities/quick_avatar.js ===== */
// Pembuat avatar dasar bergaya stylized dari primitif + mesh kepala resolusi tinggi.
// Tujuannya: layar tidak lagi kosong saat aplikasi dibuka, dan pengguna punya objek
// wajah nyata untuk dicoba dengan Morph Lab / Auto-Blink / Character Driver.

(function () {
    'use strict';

    function getApp() {
        if (typeof window.getPcApp === 'function') {
            try {
                const a = window.getPcApp();
                if (a) return a;
            } catch (e) {}
        }
        return (typeof window.app !== 'undefined' && window.app) ? window.app : null;
    }

    function getSt() {
        return (typeof window.S !== 'undefined' && window.S) ? window.S : null;
    }

    function setStatus(msg) {
        const el = document.getElementById('status');
        if (el) el.textContent = msg;
    }

    function mat(color, gloss, metal) {
        const m = new pc.StandardMaterial();
        m.diffuse = new pc.Color(color[0], color[1], color[2]);
        m.gloss = gloss === undefined ? 0.45 : gloss;
        m.metalness = metal === undefined ? 0.0 : metal;
        if (typeof m.update === 'function') m.update();
        return m;
    }

    /**
     * Membuat bola UV (sphere) dengan kutub tertutup, dipakai untuk kepala.
     */
    function uvSphere(radius, segU, segV) {
        const pos = [];
        const norm = [];
        const uv = [];
        const idx = [];

        for (let v = 0; v <= segV; v++) {
            const phi = Math.PI * (v / segV);
            const y = Math.cos(phi);
            const r = Math.sin(phi);
            for (let u = 0; u <= segU; u++) {
                const theta = Math.PI * 2 * (u / segU);
                const x = Math.cos(theta) * r;
                const z = Math.sin(theta) * r;
                pos.push(x * radius, y * radius, z * radius);
                norm.push(x, y, z);
                uv.push(u / segU, 1 - v / segV);
            }
        }

        const stride = segU + 1;
        for (let v = 0; v < segV; v++) {
            for (let u = 0; u < segU; u++) {
                const a = v * stride + u;
                const b = a + 1;
                const c = a + stride;
                const d = c + 1;
                idx.push(a, c, b);
                idx.push(b, c, d);
            }
        }
        return { pos: pos, norm: norm, uv: uv, idx: idx };
    }

    function buildMesh(gd, geo) {
        const mesh = new pc.Mesh(gd);
        mesh.setPositions(geo.pos);
        mesh.setNormals(geo.norm);
        mesh.setUvs(0, geo.uv);
        mesh.setIndices(geo.idx);
        mesh.update();
        return mesh;
    }

    function finalize(ent, st, pcApp, opts) {
        const o = opts || {};
        if (o.position) ent.setPosition(o.position[0], o.position[1], o.position[2]);
        if (o.rotation) ent.setRotation(o.rotation[0], o.rotation[1], o.rotation[2]);
        if (o.scale) ent.setLocalScale(o.scale[0], o.scale[1], o.scale[2]);
        ent._baseScale = ent.getLocalScale().clone();
        ent._baseRot = ent.getEulerAngles().clone();

        pcApp.root.addChild(ent);
        if (!Array.isArray(st.objects)) st.objects = [];
        st.objects.push(ent);
        return ent;
    }

    /**
     * Membuat avatar stylized: kepala (mesh padat), mata, alis, mulut, badan, lengan, kaki.
     */
    function createQuickAvatar() {
        const pcApp = getApp();
        const st = getSt();
        if (!pcApp || !pcApp.root || !st) {
            setStatus('⚠ Scene belum siap.');
            return null;
        }
        try {
            st.maxId = st.maxId || 1;
            const id = st.maxId++;
            const skin = [0.98, 0.80, 0.68];
            const hair = [0.17, 0.14, 0.22];
            const cloth = [0.35, 0.42, 0.78];

            // --- Kepala (mesh padat 40x28) ---
            const gd = pcApp.graphicsDevice;
            const geo = uvSphere(1, 40, 28);
            // Bentuk wajah: pipi lebih lebar, dagu meruncing, belakang kepala mendatar.
            for (let i = 0; i < geo.pos.length; i += 3) {
                const x = geo.pos[i];
                const y = geo.pos[i + 1];
                const z = geo.pos[i + 2];
                const chin = y < 0 ? 1 - 0.24 * Math.min(1, -y) : 1;
                geo.pos[i] = x * chin;
                geo.pos[i + 1] = y * 1.06;
                geo.pos[i + 2] = z * (z < 0 ? 0.88 : 0.96);
                // Hidung kecil di depan.
                if (y > -0.15 && y < 0.2 && z > 0.75 && Math.abs(x) < 0.16) {
                    geo.pos[i + 2] += 0.06 * (1 - Math.abs(x) / 0.16);
                }
            }
            const head = new pc.Entity('Kepala-' + id);
            head.addComponent('render');
            head.render.meshInstances = [new pc.MeshInstance(buildMesh(gd, geo), mat(skin, 0.32, 0))];
            head.render.castShadows = false;
            head._isAvatarHead = true;
            finalize(head, st, pcApp, { position: [0, 1.52, 0], scale: [0.185, 0.225, 0.182] });

            // --- Mata (putih + iris) ---
            const eyeWhiteMat = mat([0.98, 0.98, 1.0], 0.15, 0);
            const irisMat = mat([0.16, 0.42, 0.62], 0.6, 0.1);
            const pupilMat = mat([0.05, 0.05, 0.08], 0.4, 0);

            function spherePart(name, colorMat, pos, scale, rotZ) {
                const e = new pc.Entity(name + '-' + id);
                e.addComponent('render', { type: 'sphere' });
                e.render.material = colorMat;
                e.render.castShadows = false;
                const r = [];
                if (rotZ) {
                    e.setEulerAngles(0, 0, rotZ);
                    r.push(e.getEulerAngles());
                }
                finalize(e, st, pcApp, { position: pos, scale: scale });
                return e;
            }

            spherePart('MataPutihL', eyeWhiteMat, [-0.070, 1.572, 0.152], [0.036, 0.040, 0.021]);
            spherePart('MataPutihR', eyeWhiteMat, [0.070, 1.572, 0.152], [0.036, 0.040, 0.021]);
            const irisL = spherePart('IrisL', irisMat, [-0.070, 1.571, 0.167], [0.021, 0.021, 0.008]);
            const irisR = spherePart('IrisR', irisMat, [0.070, 1.571, 0.167], [0.021, 0.021, 0.008]);
            const pupilL = spherePart('PupilL', pupilMat, [-0.070, 1.571, 0.172], [0.0095, 0.0095, 0.004]);
            const pupilR = spherePart('PupilR', pupilMat, [0.070, 1.571, 0.172], [0.0095, 0.0095, 0.004]);

            // --- Alis ---
            const browMat = mat(hair, 0.2, 0);
            spherePart('AlisL', browMat, [-0.070, 1.612, 0.156], [0.038, 0.0065, 0.009], 8);
            spherePart('AlisR', browMat, [0.070, 1.612, 0.156], [0.038, 0.0065, 0.009], -8);

            // --- Mulut ---
            const mouthMat = mat([0.55, 0.24, 0.28], 0.25, 0);
            const mulut = spherePart('Mulut', mouthMat, [0, 1.456, 0.168], [0.030, 0.0075, 0.006]);

            // Tandai bagian wajah supaya Morph Lab bisa menggerakkan mata/mulut
            // (blink & buka mulut) tanpa perlu rig tulang.
            [['L', [irisL, pupilL]], ['R', [irisR, pupilR]]].forEach(function (pair) {
                pair[1].forEach(function (e) {
                    e._vtfPartOwner = head;
                    e._vtfPartKind = 'eye';
                    e._vtfEyeSide = pair[0];
                });
            });
            mulut._vtfPartOwner = head;
            mulut._vtfPartKind = 'mouth';

            // --- Rambut (belahan atas bola) ---
            const hairGeo = uvSphere(1, 32, 22);
            const keep = [];
            const map = new Map();
            let newIdx = 0;
            for (let v = 0; v < hairGeo.pos.length / 3; v++) {
                const y = hairGeo.pos[v * 3 + 1];
                if (y > 0.40 || hairGeo.pos[v * 3 + 2] < -0.10) {
                    map.set(v, newIdx++);
                    keep.push(hairGeo.pos[v * 3], hairGeo.pos[v * 3 + 1], hairGeo.pos[v * 3 + 2]);
                }
            }
            const hairIdx = [];
            for (let t = 0; t < hairGeo.idx.length; t += 3) {
                const a = hairGeo.idx[t], b = hairGeo.idx[t + 1], c = hairGeo.idx[t + 2];
                if (map.has(a) && map.has(b) && map.has(c)) {
                    hairIdx.push(map.get(a), map.get(b), map.get(c));
                }
            }
            if (hairIdx.length >= 3) {
                const hairMesh = new pc.Mesh(gd);
                hairMesh.setPositions(keep);
                hairMesh.setIndices(hairIdx);
                if (typeof hairMesh.calculateNormals === 'function') hairMesh.calculateNormals();
                hairMesh.update();
                const hairEnt = new pc.Entity('Rambut-' + id);
                hairEnt.addComponent('render');
                const hairMat = mat(hair, 0.18, 0);
                // Cangkang rambut terbuka: matikan backface culling supaya tidak tembus pandang.
                if (pc.CULLFACE_NONE !== undefined) hairMat.cull = pc.CULLFACE_NONE;
                hairEnt.render.meshInstances = [new pc.MeshInstance(hairMesh, hairMat)];
                hairEnt.render.castShadows = false;
                finalize(hairEnt, st, pcApp, { position: [0, 1.528, -0.006], scale: [0.194, 0.232, 0.190] });
            }

            // --- Badan, leher, lengan, kaki ---
            const bodyMat = mat(cloth, 0.35, 0.05);
            const leher = new pc.Entity('Leher-' + id);
            leher.addComponent('render', { type: 'cylinder' });
            leher.render.material = mat(skin, 0.3, 0);
            finalize(leher, st, pcApp, { position: [0, 1.255, 0], scale: [0.075, 0.075, 0.075] });

            const badan = new pc.Entity('Badan-' + id);
            badan.addComponent('render', { type: 'capsule' });
            badan.render.material = bodyMat;
            finalize(badan, st, pcApp, { position: [0, 0.95, 0], scale: [0.40, 0.31, 0.23] });

            const armL = new pc.Entity('LenganL-' + id);
            armL.addComponent('render', { type: 'capsule' });
            armL.render.material = bodyMat;
            finalize(armL, st, pcApp, { position: [-0.252, 1.00, 0], scale: [0.108, 0.225, 0.108] });

            const armR = new pc.Entity('LenganR-' + id);
            armR.addComponent('render', { type: 'capsule' });
            armR.render.material = bodyMat;
            finalize(armR, st, pcApp, { position: [0.252, 1.00, 0], scale: [0.108, 0.225, 0.108] });

            const pantsMat = mat([0.20, 0.23, 0.34], 0.35, 0.02);
            const legL = new pc.Entity('KakiL-' + id);
            legL.addComponent('render', { type: 'capsule' });
            legL.render.material = pantsMat;
            finalize(legL, st, pcApp, { position: [-0.118, 0.35, 0], scale: [0.122, 0.30, 0.122] });

            const legR = new pc.Entity('KakiR-' + id);
            legR.addComponent('render', { type: 'capsule' });
            legR.render.material = pantsMat;
            finalize(legR, st, pcApp, { position: [0.118, 0.35, 0], scale: [0.122, 0.30, 0.122] });

            // Sepatu: kotak kecil supaya kaki tidak menggantung di atas grid.
            const shoeMat = mat([0.12, 0.13, 0.18], 0.45, 0.05);
            const shoeL = new pc.Entity('SepatuL-' + id);
            shoeL.addComponent('render', { type: 'box' });
            shoeL.render.material = shoeMat;
            finalize(shoeL, st, pcApp, { position: [-0.118, 0.055, 0.035], scale: [0.135, 0.105, 0.22] });

            const shoeR = new pc.Entity('SepatuR-' + id);
            shoeR.addComponent('render', { type: 'box' });
            shoeR.render.material = shoeMat;
            finalize(shoeR, st, pcApp, { position: [0.118, 0.055, 0.035], scale: [0.135, 0.105, 0.22] });

            // Root grup TAK TERLIHAT: poros animasi spin/pulse seluruh avatar.
            // Tanpa ini, memutar avatar menimpa transform tiap bagian tubuh.
            try {
                const rootEnt = new pc.Entity('AvatarRoot-' + id);
                rootEnt._isVtfGroup = true;
                rootEnt.__vtfAvatarRoot = true;
                pcApp.root.addChild(rootEnt);
                const parts = st.objects.filter(function (o) {
                    return o && o !== rootEnt && o.parent === pcApp.root && o.render;
                });
                parts.forEach(function (p) { rootEnt.addChild(p); });
                st.objects.push(rootEnt);
                st.avatarRoot = rootEnt;
            } catch (e) {
                console.warn('gagal membuat root avatar: ' + e.message);
            }

            if (typeof window.updateTree === 'function') window.updateTree();
            if (typeof window.selectObject === 'function') window.selectObject(head);
            if (typeof window.saveState === 'function') window.saveState();

            // Framing kamera agar avatar langsung terlihat.
            if (window.CameraControls) {
                try {
                    window.CameraControls.target = { x: 0, y: 0.92, z: 0 };
                    window.CameraControls.distance = 3.6;
                    if (typeof window.CameraControls.apply === 'function') window.CameraControls.apply();
                } catch (e) {}
            }

            setStatus('✓ Avatar dasar dibuat. Pilih "Buat Shape Wajah" di Morph Lab untuk ekspresi otomatis.');
            return head;
        } catch (err) {
            setStatus('⚠ Gagal membuat avatar: ' + (err && err.message ? err.message : err));
            console.error(err);
            return null;
        }
    }

    window.createQuickAvatar = createQuickAvatar;
})();
