/* ===== VTuber Forge — js/entities/quick_avatar.js ===== */
// Pembuat avatar dasar bergaya stylized dari primitif + mesh kepala resolusi tinggi.
// Tujuannya: layar tidak lagi kosong saat aplikasi dibuka, dan pengguna punya objek
// wajah nyata untuk dicoba dengan Morph Lab / Auto-Blink / Character Driver.

(function () {
    'use strict';

    /* ---------------------------------------------------------------- katalog
     * 3 gaya rambut × 3 pakaian, plus metrik proporsi tubuh 1:6.5.
     * Semua angka di `bodyMetrics` dipakai bersama oleh bagian tubuh dan
     * Morph Lab, supaya ekspresi tidak "melayang" saat proporsi diubah.
     */
    var HAIR_STYLES = ['short', 'long', 'twin'];
    var OUTFITS = ['casual', 'school', 'suit'];
    var OUTFIT_COLORS = {
        casual: { top: [0.35, 0.42, 0.78], bottom: [0.20, 0.23, 0.34], accent: [0.92, 0.93, 0.97] },
        school: { top: [0.94, 0.94, 0.97], bottom: [0.16, 0.22, 0.40], accent: [0.72, 0.16, 0.22] },
        suit: { top: [0.13, 0.15, 0.21], bottom: [0.11, 0.12, 0.17], accent: [0.78, 0.78, 0.84] }
    };

    /**
     * Proporsi tubuh realistis: kepala : badan = 1 : 6.5.
     * `headHeight` = 0.26 m untuk tinggi total 1.69 m (≈ 6.5 kepala).
     */
    function bodyMetrics(totalHeight) {
        var h = Number(totalHeight) || 1.69;
        var headHeight = h / 6.5;
        var headCenter = h - headHeight / 2;
        var chin = headCenter - headHeight * 0.5;
        var neckTop = chin + headHeight * 0.06;
        var shoulder = chin - headHeight * 0.30;
        var chest = shoulder - headHeight * 0.55;
        var waist = chest - headHeight * 0.55;
        var hip = waist - headHeight * 0.35;
        var knee = hip * 0.52;
        var ankle = h * 0.045;
        return {
            total: h,
            headHeight: headHeight,
            headRatio: 6.5,
            headCenter: headCenter,
            chin: chin,
            neckTop: neckTop,
            shoulder: shoulder,
            chest: chest,
            waist: waist,
            hip: hip,
            knee: knee,
            ankle: ankle,
            shoulderWidth: headHeight * 0.72,
            hipWidth: headHeight * 0.62,
            waistWidth: headHeight * 0.46
        };
    }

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


    /* ---------------------------------------------------------- blendshape
     * Kepala dibuat dari UV-sphere yang sudah dideformasi. Blendshape di sini
     * dihitung sebagai delta posisi per-vertex dari wilayah wajah, jadi model
     * avatar bawaan punya mulut, alis, dan mata yang bisa dianimasikan oleh
     * lip-sync / Morph Lab — bukan hanya mesh statis.
     *
     * Koordinat memakai ruang unit-sphere (sebelum skala entity), sehingga
     * delta tetap benar walau proporsi avatar diubah.
     */
    var FACE_REGIONS = {
        mouth: function (x, y, z) { return z > 0.55 && y < -0.12 && y > -0.62 && Math.abs(x) < 0.42; },
        brow: function (x, y, z) { return z > 0.5 && y > 0.14 && y < 0.42 && Math.abs(x) < 0.55; },
        eye: function (x, y, z) { return z > 0.55 && y >= -0.05 && y <= 0.18 && Math.abs(x) > 0.12 && Math.abs(x) < 0.5; },
        jaw: function (x, y, z) { return y < -0.25 && z > 0.15; }
    };

    function buildFaceMorphs(geo) {
        var n = geo.pos.length / 3;
        var shapes = [];

        function add(name, fn) {
            var d = new Float32Array(n * 3);
            var moved = 0;
            for (var i = 0; i < n; i++) {
                var x = geo.pos[i * 3], y = geo.pos[i * 3 + 1], z = geo.pos[i * 3 + 2];
                var o = fn(x, y, z) || null;
                if (!o) continue;
                d[i * 3] = o[0];
                d[i * 3 + 1] = o[1];
                d[i * 3 + 2] = o[2];
                moved++;
            }
            if (moved > 0) shapes.push({ name: name, deltaPositions: d });
        }

        function inMouth(x, y, z) { return FACE_REGIONS.mouth(x, y, z); }

        // Rah terbuka (dipakai viseme A dan bicara umum).
        add('Mouth_A', function (x, y, z) {
            if (!FACE_REGIONS.jaw(x, y, z)) return null;
            var w = 1 - Math.min(1, Math.abs(y + 0.42) / 0.4);
            return [0, -0.22 * w, 0.02 * w];
        });
        // I: mulut melebar tipis.
        add('Mouth_I', function (x, y, z) {
            if (!inMouth(x, y, z)) return null;
            return [x * 0.30, 0.05, 0];
        });
        // U: monyong ke depan.
        add('Mouth_U', function (x, y, z) {
            if (!inMouth(x, y, z)) return null;
            return [-x * 0.18, -0.02, 0.11];
        });
        // E: melebar sedang.
        add('Mouth_E', function (x, y, z) {
            if (!inMouth(x, y, z)) return null;
            return [x * 0.18, 0.02, 0.01];
        });
        // O: bulat terbuka.
        add('Mouth_O', function (x, y, z) {
            if (!inMouth(x, y, z)) return null;
            return [-x * 0.22, -0.10, 0.05];
        });
        // Senyum: sudut mulut naik.
        add('Smile', function (x, y, z) {
            if (!inMouth(x, y, z) || Math.abs(x) < 0.1) return null;
            return [0, 0.10 * Math.min(1, Math.abs(x) / 0.35), 0];
        });
        // Alis naik.
        add('Brow_Up', function (x, y, z) {
            if (!FACE_REGIONS.brow(x, y, z)) return null;
            return [0, 0.10, 0];
        });
        // Mata menyipit (brow turun + pipi naik).
        add('Squint', function (x, y, z) {
            if (!FACE_REGIONS.eye(x, y, z)) return null;
            return [0, -0.06, 0];
        });
        // Kedip: kelopak atas turun menutup bola mata.
        add('Blink_L', function (x, y, z) {
            if (!FACE_REGIONS.eye(x, y, z) || x > 0) return null;
            return [0, -0.10, 0];
        });
        add('Blink_R', function (x, y, z) {
            if (!FACE_REGIONS.eye(x, y, z) || x < 0) return null;
            return [0, -0.10, 0];
        });

        return shapes;
    }

    function attachMorphs(mesh, shapes) {
        if (!mesh || !shapes || !shapes.length) return null;
        if (!window.VtfPcCompat || typeof window.VtfPcCompat.buildMorphSafe !== 'function') return null;
        var n = mesh.positions ? mesh.positions.length / 3 : 0;
        var morph = window.VtfPcCompat.buildMorphSafe(shapes, n, mesh.device);
        if (morph) mesh.morph = morph;
        return morph;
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
    function createQuickAvatar(opts) {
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
            const headMesh = buildMesh(gd, geo);
            // Blendshape wajah: tanpa ini wajah hanya mesh statis dan lip-sync
            // tidak punya target untuk digerakkan.
            const faceShapes = buildFaceMorphs(geo);
            attachMorphs(headMesh, faceShapes);
            head._vtfMorphNames = faceShapes.map(function (f) { return f.name; });
            head.render.meshInstances = [new pc.MeshInstance(headMesh, mat(skin, 0.32, 0))];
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

            // Telinga (kanan-kiri, menempel di sisi kepala) + kelopak mata +
            // sudut mulut: detail kecil yang membuat siluet wajah terbaca.
            const earMat = mat([0.96, 0.77, 0.66], 0.3, 0);
            spherePart('TelingaL', earMat, [-0.183, 1.545, 0.005], [0.022, 0.042, 0.030]);
            spherePart('TelingaR', earMat, [0.183, 1.545, 0.005], [0.022, 0.042, 0.030]);
            const lidMat = mat([0.93, 0.72, 0.63], 0.25, 0);
            spherePart('KelopakL', lidMat, [-0.070, 1.590, 0.150], [0.038, 0.014, 0.016]);
            spherePart('KelopakR', lidMat, [0.070, 1.590, 0.150], [0.038, 0.014, 0.016]);
            spherePart('SudutMulutL', mouthMat, [-0.030, 1.4555, 0.166], [0.008, 0.006, 0.005]);
            spherePart('SudutMulutR', mouthMat, [0.030, 1.4555, 0.166], [0.008, 0.006, 0.005]);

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

            // --- Rambut: 3 gaya (short / long / twin) ---
            // Cangkang dari belahan bola, lalu ditambah panel belakang/samping
            // sesuai gaya. Material gloss tinggi memberi kesan rambut sehat.
            function hairShell(radiusScale, cut) {
                const hg = uvSphere(1, 32, 22);
                const keepP = [];
                const mapH = new Map();
                let ni = 0;
                for (let v = 0; v < hg.pos.length / 3; v++) {
                    const y = hg.pos[v * 3 + 1];
                    const z = hg.pos[v * 3 + 2];
                    // cut: 'top' = hanya atas, 'back' = atas + belakang
                    const okTop = y > cut.yMin;
                    const okBack = cut.back && z < -0.05;
                    if (okTop || okBack) {
                        mapH.set(v, ni++);
                        keepP.push(hg.pos[v * 3], hg.pos[v * 3 + 1], hg.pos[v * 3 + 2]);
                    }
                }
                const idxH = [];
                for (let t = 0; t < hg.idx.length; t += 3) {
                    const a = hg.idx[t], b = hg.idx[t + 1], c = hg.idx[t + 2];
                    if (mapH.has(a) && mapH.has(b) && mapH.has(c)) {
                        idxH.push(mapH.get(a), mapH.get(b), mapH.get(c));
                    }
                }
                if (idxH.length < 3) return null;
                const hm = new pc.Mesh(gd);
                hm.setPositions(keepP);
                hm.setIndices(idxH);
                if (typeof hm.calculateNormals === 'function') hm.calculateNormals();
                hm.update();
                return hm;
            }

            const hairMat = mat(hair, 0.62, 0.05);   // gloss tinggi = kilau rambut
            const hairDarkMat = mat([hair[0] * 0.82, hair[1] * 0.82, hair[2] * 0.86], 0.55, 0.03);
            const hairStyle = (opts && opts.hair && HAIR_STYLES.indexOf(opts.hair) >= 0) ? opts.hair : 'short';

            // Rambut dua lapis: lapisan luar (gloss tinggi) + lapisan dalam lebih
            // gelap dan sedikit lebih kecil. Dua lapis inilah yang membuat siluet
            // rambut punya kedalaman, bukan tempelan satu cangkang.
            const shellOuter = hairShell(1, { yMin: 0.34, back: hairStyle !== 'short' });
            const shellInner = hairShell(0.965, { yMin: 0.30, back: true });
            if (shellOuter) {
                const he = new pc.Entity('Rambut-' + id);
                he.addComponent('render');
                if (pc.CULLFACE_NONE !== undefined) {
                    hairMat.cull = pc.CULLFACE_NONE;
                    hairDarkMat.cull = pc.CULLFACE_NONE;
                }
                he.render.meshInstances = [new pc.MeshInstance(shellOuter, hairMat)];
                he.render.castShadows = false;
                finalize(he, st, pcApp, { position: [0, 1.528, -0.006], scale: [0.196, 0.234, 0.192] });
            }
            if (shellInner) {
                const hi = new pc.Entity('RambutDalam-' + id);
                hi.addComponent('render');
                hi.render.meshInstances = [new pc.MeshInstance(shellInner, hairDarkMat)];
                hi.render.castShadows = false;
                finalize(hi, st, pcApp, { position: [0, 1.524, -0.004], scale: [0.191, 0.228, 0.187] });
            }

            if (hairStyle === 'long') {
                // panel belakang menjuntai sampai punggung
                const back = new pc.Entity('RambutBelakang-' + id);
                back.addComponent('render', { type: 'box' });
                back.render.material = hairMat;
                finalize(back, st, pcApp, { position: [0, 1.34, -0.115], scale: [0.30, 0.34, 0.07] });
                const sideL = spherePart('RambutSisiL', hairMat, [-0.175, 1.42, 0.02], [0.052, 0.16, 0.055]);
                const sideR = spherePart('RambutSisiR', hairMat, [0.175, 1.42, 0.02], [0.052, 0.16, 0.055]);
                sideL._vtfPartOwner = head; sideL._vtfPartKind = 'hair';
                sideR._vtfPartOwner = head; sideR._vtfPartKind = 'hair';
            } else if (hairStyle === 'twin') {
                // dua ekor kiri-kanan (twintails) + ikat
                [-1, 1].forEach(function (dir) {
                    const tail = spherePart('TwinTail' + (dir < 0 ? 'L' : 'R'), hairMat,
                        [dir * 0.20, 1.36, -0.06], [0.055, 0.17, 0.055]);
                    tail.setEulerAngles(0, 0, dir * 12);
                    tail._vtfPartOwner = head;
                    tail._vtfPartKind = 'hair';
                    const tie = spherePart('TwinTie' + (dir < 0 ? 'L' : 'R'), hairDarkMat,
                        [dir * 0.175, 1.48, -0.02], [0.026, 0.022, 0.026]);
                    tie._vtfPartOwner = head;
                });
            } else {
                // gaya pendek: poni depan
                const fringe = spherePart('Poni', hairMat, [0, 1.585, 0.145], [0.135, 0.045, 0.055]);
                fringe._vtfPartOwner = head;
                fringe._vtfPartKind = 'hair';
            }

            // --- Badan, leher, lengan, tangan, kaki (proporsi 1:6.5) ---
            const M = bodyMetrics(1.69);
            const outfit = (opts && opts.outfit && OUTFITS.indexOf(opts.outfit) >= 0) ? opts.outfit : 'casual';
            const OC = OUTFIT_COLORS[outfit];
            const bodyMat = mat(OC.top, 0.35, 0.05);
            const pantsMat = mat(OC.bottom, 0.4, 0.03);
            const accentMat = mat(OC.accent, 0.3, 0.02);

            const leher = new pc.Entity('Leher-' + id);
            leher.addComponent('render', { type: 'cylinder' });
            leher.render.material = mat(skin, 0.3, 0);
            finalize(leher, st, pcApp, {
                position: [0, (M.chin + M.shoulder) / 2, 0],
                scale: [0.070, (M.chin - M.shoulder) * 0.55, 0.070]
            });

            // Torso tiga bagian: bahu lebar → pinggang sempit → pinggul.
            const bahu = new pc.Entity('Bahu-' + id);
            bahu.addComponent('render', { type: 'capsule' });
            bahu.render.material = bodyMat;
            finalize(bahu, st, pcApp, {
                position: [0, M.shoulder - M.headHeight * 0.12, 0],
                scale: [M.shoulderWidth, M.headHeight * 0.24, M.shoulderWidth * 0.55]
            });

            const dada = new pc.Entity('Dada-' + id);
            dada.addComponent('render', { type: 'capsule' });
            dada.render.material = bodyMat;
            finalize(dada, st, pcApp, {
                position: [0, (M.chest + M.waist) / 2, 0],
                scale: [M.waistWidth * 1.06, (M.chest - M.waist) * 0.85, M.waistWidth * 0.62]
            });

            const pinggul = new pc.Entity('Pinggul-' + id);
            pinggul.addComponent('render', { type: 'capsule' });
            pinggul.render.material = outfit === 'school' ? mat(OC.bottom, 0.4, 0.03) : pantsMat;
            finalize(pinggul, st, pcApp, {
                position: [0, M.hip - M.headHeight * 0.12, 0],
                scale: [M.hipWidth, M.headHeight * 0.26, M.hipWidth * 0.6]
            });

            // Detail pakaian: kerah & dasi/aksen
            const kerah = new pc.Entity('Kerah-' + id);
            kerah.addComponent('render', { type: 'box' });
            kerah.render.material = accentMat;
            finalize(kerah, st, pcApp, {
                position: [0, M.shoulder - M.headHeight * 0.02, 0.085],
                scale: [M.shoulderWidth * 0.5, M.headHeight * 0.07, 0.05]
            });
            if (outfit === 'suit' || outfit === 'school') {
                const dasi = new pc.Entity('Dasi-' + id);
                dasi.addComponent('render', { type: 'box' });
                dasi.render.material = outfit === 'school' ? mat(OC.accent, 0.45, 0.02) : mat([0.55, 0.16, 0.20], 0.45, 0.02);
                finalize(dasi, st, pcApp, {
                    position: [0, M.chest - M.headHeight * 0.05, 0.095],
                    scale: [0.028, M.headHeight * 0.34, 0.02]
                });
            }

            /**
             * Lengan 2 segmen + tangan 5 jari.
             * Jari memakai kapsul kecil; ukurannya proporsional terhadap kepala
             * supaya tidak terlihat seperti sosis saat skala avatar diubah.
             */
            function buildArm(dir) {
                const x = dir * (M.shoulderWidth * 0.52);
                const upper = new pc.Entity('LenganAtas' + (dir < 0 ? 'L' : 'R') + '-' + id);
                upper.addComponent('render', { type: 'capsule' });
                upper.render.material = bodyMat;
                finalize(upper, st, pcApp, {
                    position: [x, M.shoulder - M.headHeight * 0.45, 0],
                    scale: [M.headHeight * 0.15, (M.shoulder - M.chest) * 0.62, M.headHeight * 0.15]
                });
                upper.setEulerAngles(0, 0, dir * 4);

                const fore = new pc.Entity('LenganBawah' + (dir < 0 ? 'L' : 'R') + '-' + id);
                fore.addComponent('render', { type: 'capsule' });
                fore.render.material = mat(skin, 0.3, 0);
                finalize(fore, st, pcApp, {
                    position: [x + dir * 0.012, M.waist + M.headHeight * 0.10, 0.005],
                    scale: [M.headHeight * 0.12, (M.chest - M.waist) * 0.55, M.headHeight * 0.12]
                });

                const palm = new pc.Entity('Telapak' + (dir < 0 ? 'L' : 'R') + '-' + id);
                palm.addComponent('render', { type: 'box' });
                palm.render.material = mat(skin, 0.28, 0);
                const palmY = M.waist - M.headHeight * 0.10;
                finalize(palm, st, pcApp, {
                    position: [x + dir * 0.014, palmY, 0.008],
                    scale: [M.headHeight * 0.085, M.headHeight * 0.11, M.headHeight * 0.045]
                });

                // 5 jari: 4 jari + ibu jari, tersegmentasi (2 ruas per jari).
                const fingerLen = M.headHeight * 0.085;
                for (let f = 0; f < 4; f++) {
                    const off = (f - 1.5) * M.headHeight * 0.022;
                    const seg1 = new pc.Entity('Jari' + f + (dir < 0 ? 'L' : 'R') + '-' + id);
                    seg1.addComponent('render', { type: 'capsule' });
                    seg1.render.material = mat(skin, 0.28, 0);
                    finalize(seg1, st, pcApp, {
                        position: [x + dir * 0.014 + off, palmY - fingerLen * 0.55, 0.012],
                        scale: [M.headHeight * 0.017, fingerLen * 0.55, M.headHeight * 0.017]
                    });
                    const seg2 = new pc.Entity('JariUjung' + f + (dir < 0 ? 'L' : 'R') + '-' + id);
                    seg2.addComponent('render', { type: 'capsule' });
                    seg2.render.material = mat(skin, 0.28, 0);
                    finalize(seg2, st, pcApp, {
                        position: [x + dir * 0.014 + off, palmY - fingerLen * 1.25, 0.016],
                        scale: [M.headHeight * 0.015, fingerLen * 0.5, M.headHeight * 0.015]
                    });
                }
                // Ibu jari juga dua ruas (pangkal + ujung), seperti jari lain.
                const thumb = new pc.Entity('IbuJari' + (dir < 0 ? 'L' : 'R') + '-' + id);
                thumb.addComponent('render', { type: 'capsule' });
                thumb.render.material = mat(skin, 0.28, 0);
                finalize(thumb, st, pcApp, {
                    position: [x + dir * (M.headHeight * 0.085), palmY - fingerLen * 0.25, 0.02],
                    scale: [M.headHeight * 0.019, fingerLen * 0.42, M.headHeight * 0.019]
                });
                thumb.setEulerAngles(0, 0, dir * 38);
                const thumbTip = new pc.Entity('IbuJariUjung' + (dir < 0 ? 'L' : 'R') + '-' + id);
                thumbTip.addComponent('render', { type: 'capsule' });
                thumbTip.render.material = mat(skin, 0.28, 0);
                finalize(thumbTip, st, pcApp, {
                    position: [x + dir * (M.headHeight * 0.105), palmY - fingerLen * 0.62, 0.026],
                    scale: [M.headHeight * 0.016, fingerLen * 0.36, M.headHeight * 0.016]
                });
                thumbTip.setEulerAngles(0, 0, dir * 26);
            }
            buildArm(-1);
            buildArm(1);

            // Kaki: paha + betis + sepatu (dengan ujung kaki, bukan kotak polos).
            function buildLeg(dir) {
                const x = dir * (M.hipWidth * 0.30);
                const thigh = new pc.Entity('Paha' + (dir < 0 ? 'L' : 'R') + '-' + id);
                thigh.addComponent('render', { type: 'capsule' });
                thigh.render.material = pantsMat;
                finalize(thigh, st, pcApp, {
                    position: [x, (M.hip + M.knee) / 2, 0],
                    scale: [M.headHeight * 0.185, (M.hip - M.knee) * 0.55, M.headHeight * 0.185]
                });
                const calf = new pc.Entity('Betis' + (dir < 0 ? 'L' : 'R') + '-' + id);
                calf.addComponent('render', { type: 'capsule' });
                calf.render.material = outfit === 'school' ? mat(skin, 0.3, 0) : pantsMat;
                finalize(calf, st, pcApp, {
                    position: [x, (M.knee + M.ankle) / 2 + M.headHeight * 0.04, 0],
                    scale: [M.headHeight * 0.135, (M.knee - M.ankle) * 0.58, M.headHeight * 0.135]
                });
                const shoeMat = mat([0.10, 0.11, 0.15], 0.5, 0.05);
                const shoe = new pc.Entity('Sepatu' + (dir < 0 ? 'L' : 'R') + '-' + id);
                shoe.addComponent('render', { type: 'box' });
                shoe.render.material = shoeMat;
                finalize(shoe, st, pcApp, {
                    position: [x, M.ankle * 0.62, M.headHeight * 0.045],
                    scale: [M.headHeight * 0.155, M.ankle * 0.95, M.headHeight * 0.24]
                });
                const toe = new pc.Entity('UjungSepatu' + (dir < 0 ? 'L' : 'R') + '-' + id);
                toe.addComponent('render', { type: 'sphere' });
                toe.render.material = shoeMat;
                finalize(toe, st, pcApp, {
                    position: [x, M.ankle * 0.55, M.headHeight * 0.16],
                    scale: [M.headHeight * 0.075, M.ankle * 0.42, M.headHeight * 0.075]
                });
            }
            buildLeg(-1);
            buildLeg(1);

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
    // Katalog + metrik dipakai UI (dropdown gaya) dan unit test.
    window.VtfAvatarCatalog = {
        hair: HAIR_STYLES.slice(),
        outfit: OUTFITS.slice(),
        outfitColors: OUTFIT_COLORS,
        bodyMetrics: bodyMetrics
    };
})();
