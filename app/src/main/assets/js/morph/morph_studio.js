/* ===== VTuber Forge — js/morph/morph_studio.js ===== */
// MORPH LAB — ekstraksi blendshape/morph dari model apa pun, plus pembuat shape wajah
// prosedural untuk model yang tidak punya morph target sama sekali.
//
// Fitur:
//   1. Scan Morph      : mengumpulkan semua morph target dari SEMUA mesh (bukan hanya mesh
//                        pertama, bug lama), termasuk milik VRM (0.x/1.0).
//   2. Buat Shape Wajah: mendeteksi area wajah secara heuristik dari distribusi vertex lalu
//                        membangkitkan blendshape sendiri (Blink L/R, Mouth A, Smile,
//                        Brow Up, Squint) yang langsung bisa dianimasikan Auto-Blink.
//   3. Ekstrak ke Mesh : membakar (bake) kombinasi morph saat ini — atau satu shape tertentu —
//                        menjadi objek mesh statis baru yang siap diekspor OBJ/GLB.
//   4. Profil .json    : menyimpan/memuat kombinasi bobot morph + delta shape buatan sendiri.

(function () {
    'use strict';

    const PROFILE_FORMAT = 'vtf-morph-profile';
    const PRESET_KEY = 'vtf.morph.presets.v1';
    const MAX_SHAPE_VERTEX = 120000;

    let pendingApply = null;

    function log(msg) {
        if (typeof window.dbg === 'function') {
            try { window.dbg('[MorphLab] ' + msg); return; } catch (e) {}
        }
        console.log('[MorphLab] ' + msg);
    }

    function setStatus(msg) {
        try {
            const el = document.getElementById('status');
            if (el) el.textContent = msg;
        } catch (e) {}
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
        if (typeof window.S !== 'undefined' && window.S) return window.S;
        return null;
    }

    function getSelected() {
        const st = getSt();
        return (st && st.selected) ? st.selected : null;
    }

    // ---------------------------------------------------------------- mesh helper

    function getMeshInstances(entity) {
        if (!entity || typeof entity.findComponents !== 'function') return [];
        const comps = entity.findComponents('render') || [];
        const list = [];
        comps.forEach(function (rc) {
            if (!rc || !Array.isArray(rc.meshInstances)) return;
            rc.meshInstances.forEach(function (mi) {
                if (mi && mi.mesh) list.push(mi);
            });
        });
        return list;
    }

    function readPositions(mesh) {
        if (window.VtfMeshIO && typeof window.VtfMeshIO.readPositions === 'function') {
            return window.VtfMeshIO.readPositions(mesh);
        }
        try { return mesh.getPositions(); } catch (e) { return null; }
    }

    function readIndices(mesh) {
        if (window.VtfMeshIO && typeof window.VtfMeshIO.readIndices === 'function') {
            return window.VtfMeshIO.readIndices(mesh);
        }
        try { return mesh.getIndices(); } catch (e) { return null; }
    }

    function readNormals(mesh) {
        if (window.VtfMeshIO && typeof window.VtfMeshIO.readNormals === 'function') {
            return window.VtfMeshIO.readNormals(mesh);
        }
        try { return mesh.getNormals(); } catch (e) { return null; }
    }

    function readUvs(mesh) {
        if (window.VtfMeshIO && typeof window.VtfMeshIO.readUvs === 'function') {
            return window.VtfMeshIO.readUvs(mesh, 0);
        }
        try { return mesh.getUvs(0); } catch (e) { return null; }
    }

    function computeBounds(pos) {
        const b = {
            minX: Infinity, minY: Infinity, minZ: Infinity,
            maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity,
            count: pos ? Math.floor(pos.length / 3) : 0
        };
        if (!pos) return b;
        for (let i = 0; i < pos.length; i += 3) {
            const x = pos[i], y = pos[i + 1], z = pos[i + 2];
            if (x < b.minX) b.minX = x;
            if (y < b.minY) b.minY = y;
            if (z < b.minZ) b.minZ = z;
            if (x > b.maxX) b.maxX = x;
            if (y > b.maxY) b.maxY = y;
            if (z > b.maxZ) b.maxZ = z;
        }
        b.w = Math.max(1e-6, b.maxX - b.minX);
        b.h = Math.max(1e-6, b.maxY - b.minY);
        b.d = Math.max(1e-6, b.maxZ - b.minZ);
        return b;
    }

    // ---------------------------------------------------------------- slots

    /**
     * Membangun daftar slot morph milik entity: morph GPU asli + shape virtual buatan kita.
     */
    function buildSlots(entity, opts) {
        if (!entity) return [];
        const options = opts || {};
        const slots = [];

        const vrmSlots = (entity._vrmMeta && Array.isArray(entity._vrmMeta.morphSlots))
            ? entity._vrmMeta.morphSlots
            : null;

        if (vrmSlots && vrmSlots.length > 0) {
            vrmSlots.forEach(function (s) {
                slots.push({
                    kind: 'gpu',
                    morphInstance: s.morphInstance,
                    targetIndex: s.targetIndex,
                    targetName: s.targetName || s.displayName || 'Shape',
                    displayName: s.displayName || s.targetName || 'Shape'
                });
            });
        } else {
            const miList = getMeshInstances(entity);
            miList.forEach(function (mi, miIdx) {
                const morphInst = mi.morphInstance;
                const morph = mi.mesh && mi.mesh.morph;
                if (!morphInst || !morph || !Array.isArray(morph.targets)) return;
                morph.targets.forEach(function (t, tIdx) {
                    const nm = (t && t.name) || ('Shape_' + tIdx);
                    slots.push({
                        kind: 'gpu',
                        meshIndex: miIdx,
                        meshInstance: mi,
                        morphInstance: morphInst,
                        targetIndex: tIdx,
                        targetName: nm,
                        displayName: nm
                    });
                });
            });
        }

        // Shape virtual (buatan Morph Lab)
        const defs = Array.isArray(entity._vtfShapeDefs) ? entity._vtfShapeDefs : [];
        defs.forEach(function (def, si) {
            slots.push({
                kind: 'virtual',
                shapeIndex: si,
                meshIndex: def.meshIndex,
                id: def.id,
                targetName: def.name,
                displayName: def.name
            });
        });

        if (options.assign !== false) {
            entity._vtfMorphSlots = slots;
        }
        return slots;
    }

    function getSlots(entity) {
        if (!entity) return [];
        if (Array.isArray(entity._vtfMorphSlots)) return entity._vtfMorphSlots;
        return buildSlots(entity);
    }

    // ---------------------------------------------------------------- virtual shape engine

    function ensureBase(entity, meshIndex) {
        if (!entity._vtfBaseCache) entity._vtfBaseCache = {};
        const key = String(meshIndex);
        if (entity._vtfBaseCache[key]) return entity._vtfBaseCache[key];
        const mi = getMeshInstances(entity)[meshIndex];
        if (!mi) return null;
        const pos = readPositions(mi.mesh);
        if (!pos || pos.length < 9) return null;
        const copy = Float32Array.from(pos);
        entity._vtfBaseCache[key] = copy;
        return copy;
    }

    function applyVirtual(entity) {
        if (!entity) return;
        if (pendingApply && pendingApply.entity === entity) return;
        pendingApply = { entity: entity };
        requestAnimationFrame(function () {
            pendingApply = null;
            try {
                applyVirtualNow(entity);
            } catch (e) {
                log('applyVirtual error: ' + (e && e.message));
            }
        });
    }

    function applyVirtualNow(entity) {
        const defs = Array.isArray(entity._vtfShapeDefs) ? entity._vtfShapeDefs : [];
        const active = defs.filter(function (d) { return d.weight > 0.0005; });
        if (active.length === 0 && !entity._vtfShapeApplied) return;

        const miList = getMeshInstances(entity);
        const byMesh = new Map();
        active.forEach(function (d) {
            if (!byMesh.has(d.meshIndex)) byMesh.set(d.meshIndex, []);
            byMesh.get(d.meshIndex).push(d);
        });

        // Mesh yang sebelumnya terdeformasi tapi sekarang tidak aktif → kembalikan base.
        if (entity._vtfShapeApplied) {
            Object.keys(entity._vtfShapeApplied).forEach(function (k) {
                const idx = Number(k);
                if (!byMesh.has(idx)) {
                    const base = ensureBase(entity, idx);
                    if (base) writePositions(entity, miList[idx], base);
                }
            });
        }

        const applied = {};
        byMesh.forEach(function (list, meshIndex) {
            const mi = miList[meshIndex];
            if (!mi) return;
            const base = ensureBase(entity, meshIndex);
            if (!base) return;
            const out = Float32Array.from(base);
            list.forEach(function (d) {
                const deltas = d.deltas;
                if (!deltas) return;
                const lim = Math.min(out.length, deltas.length);
                for (let i = 0; i < lim; i++) out[i] += d.weight * deltas[i];
            });
            writePositions(entity, mi, out);
            applied[meshIndex] = true;
        });
        entity._vtfShapeApplied = applied;

        applyPartAnimations(entity, active);
    }

    /**
     * Avatar dasar memakai mata & mulut sebagai objek terpisah (bukan vertex kepala).
     * Supaya Blink/Mouth A tetap terlihat, objek bagian itu ikut dianimasikan dengan
     * penskalaan sumbu Y — pendekatan sederhana ala "sprite rig".
     */
    function applyPartAnimations(entity, active) {
        const st = getSt();
        if (!st || !Array.isArray(st.objects)) return;
        const weightOf = function (id) {
            const hit = active.find(function (d) { return d.id === id; });
            return hit ? Math.max(0, Math.min(1, hit.weight || 0)) : 0;
        };
        const blinkL = weightOf('v:blink_l');
        const blinkR = weightOf('v:blink_r');
        const mouth = weightOf('v:mouth_a');
        if (blinkL <= 0 && blinkR <= 0 && mouth <= 0 && !entity._vtfPartAnimTouched) return;

        st.objects.forEach(function (obj) {
            if (!obj || obj._vtfPartOwner !== entity) return;
            const base = obj._baseScale;
            if (!base) return;
            if (obj._vtfPartKind === 'eye') {
                const w = obj._vtfEyeSide === 'R' ? blinkR : blinkL;
                const sy = Math.max(0.06, 1 - 0.92 * w);
                obj.setLocalScale(base.x, base.y * sy, base.z);
            } else if (obj._vtfPartKind === 'mouth') {
                const sy = 1 + 1.6 * mouth;
                obj.setLocalScale(base.x, base.y * sy, base.z);
            }
        });
        entity._vtfPartAnimTouched = true;
    }

    function writePositions(entity, mi, arr) {
        if (!mi || !mi.mesh || !arr) return;
        const mesh = mi.mesh;
        try {
            mesh.setPositions(arr);
            if (typeof mesh.update === 'function') mesh.update();
            if (pc && pc.BoundingBox && typeof pc.BoundingBox.fromMesh === 'function') {
                mi.aabb = pc.BoundingBox.fromMesh(mesh);
            }
        } catch (e) {
            log('writePositions error: ' + (e && e.message));
        }
    }

    // ---------------------------------------------------------------- face heuristic

    function pickFaceMesh(entity) {
        const miList = getMeshInstances(entity);
        let best = null;
        miList.forEach(function (mi, idx) {
            const pos = readPositions(mi.mesh);
            if (!pos || pos.length < 300) return;
            const b = computeBounds(pos);
            const score = b.count;
            if (!best || score > best.score) {
                best = { mi: mi, index: idx, bounds: b, score: score, pos: pos };
            }
        });
        return best;
    }

    function smoothFalloff(value, center, radius) {
        const d = Math.abs(value - center) / Math.max(1e-6, radius);
        if (d >= 1) return 0;
        const t = 1 - d;
        return t * t * (3 - 2 * t);
    }

    function bandFalloff(value, center, radius) {
        const d = Math.abs(value - center) / Math.max(1e-6, radius);
        return d >= 1 ? 0 : (1 - d);
    }

    /**
     * Membuat 6 shape wajah secara prosedural dari sebaran vertex mesh kepala.
     */
    function generateFaceShapes(entity, opts) {
        if (!entity) {
            setStatus('⚠ Pilih model dulu untuk membuat shape wajah.');
            return { ok: false };
        }
        const target = pickFaceMesh(entity);
        if (!target) {
            setStatus('⚠ Tidak ada mesh dengan cukup vertex untuk dianalisa wajah.');
            return { ok: false, reason: 'no-mesh' };
        }
        const b = target.bounds;
        const pos = target.pos;
        const n = b.count;
        if (n > MAX_SHAPE_VERTEX) {
            setStatus('⚠ Mesh terlalu besar untuk shape wajah (' + n + ' vertex, maksimal ' + MAX_SHAPE_VERTEX + ').');
            return { ok: false, reason: 'too-large' };
        }

        // Rasio anatomis kasar untuk kepala humanoid: mata ~60% tinggi kepala,
        // mulut ~33%, sudut mulut ~37%, alis ~72%.
        const eyeY = b.minY + b.h * 0.60;
        const mouthY = b.minY + b.h * 0.33;
        const smileY = b.minY + b.h * 0.37;
        const browY = b.minY + b.h * 0.72;

        // Sanity check: apakah ada cukup vertex di area wajah (atas 55% mesh)?
        let zoneCount = 0;
        for (let i = 0; i < pos.length; i += 3) {
            if (pos[i + 1] >= b.minY + b.h * 0.45) zoneCount++;
        }
        if (zoneCount < 80 || b.h <= 0.001) {
            setStatus('⚠ Mesh terlalu sederhana untuk shape wajah. Butuh mesh dengan ≥80 vertex di area atas.');
            return { ok: false, reason: 'too-simple' };
        }

        const shapes = [];

        const mk = function (name) {
            return { name: name, deltas: new Float32Array(n * 3) };
        };

        const blinkL = mk('Blink L');
        const blinkR = mk('Blink R');
        const mouthA = mk('Mouth A');
        const smile = mk('Smile');
        const brow = mk('Brow Up');
        const browDown = mk('Brow Down');
        const squint = mk('Squint');
        // Vokal mulut A/I/U/E/O: bentuk berbeda supaya lip-sync tidak monoton.
        const mouthI = mk('Mouth I');
        const mouthU = mk('Mouth U');
        const mouthE = mk('Mouth E');
        const mouthO = mk('Mouth O');

        for (let i = 0; i < n; i++) {
            const x = pos[i * 3];
            const y = pos[i * 3 + 1];
            const i3 = i * 3;

            const ax = Math.abs(x);
            const side = x < 0 ? -1 : 1;

            // Area mata: pita horizontal di sekitar eyeY, jauh dari garis tengah.
            const eyeBand = smoothFalloff(y, eyeY, b.h * 0.095);
            const eyeHoriz = 1 - Math.min(1, Math.abs(ax - b.w * 0.17) / (b.w * 0.13));
            const eyeFactor = eyeBand * Math.max(0, eyeHoriz);

            if (eyeFactor > 0) {
                // Kelopak menutup: vertex ditarik menuju garis mata.
                const close = -(y - eyeY) * 1.05 * eyeFactor;
                if (side < 0) blinkL.deltas[i3 + 1] = close;
                else blinkR.deltas[i3 + 1] = close;
                squint.deltas[i3 + 1] = -b.h * 0.012 * eyeFactor;
            }

            // Area mulut: rahang bawah, dekat tengah.
            const mouthVert = smoothFalloff(y, mouthY, b.h * 0.13);
            const mouthHoriz = Math.max(0, 1 - ax / (b.w * 0.16));
            const mouthFactor = mouthVert * mouthHoriz;
            if (mouthFactor > 0) {
                // A: buka lebar ke bawah
                mouthA.deltas[i3 + 1] = -b.h * 0.075 * mouthFactor;
                mouthA.deltas[i3 + 2] = b.d * 0.015 * mouthFactor;
                // I: sudut mulut melebar, bukaan tipis
                mouthI.deltas[i3] = side * b.w * 0.012 * mouthFactor;
                mouthI.deltas[i3 + 1] = -b.h * 0.012 * mouthFactor;
                // U: mulut menyempit & maju (pucker)
                mouthU.deltas[i3] = -side * b.w * 0.010 * mouthFactor;
                mouthU.deltas[i3 + 2] = b.d * 0.020 * mouthFactor;
                // E: bukaan sedang + lebar sedikit
                mouthE.deltas[i3 + 1] = -b.h * 0.040 * mouthFactor;
                mouthE.deltas[i3] = side * b.w * 0.006 * mouthFactor;
                // O: bulat, maju, tanpa melebar
                mouthO.deltas[i3 + 1] = -b.h * 0.055 * mouthFactor;
                mouthO.deltas[i3 + 2] = b.d * 0.027 * mouthFactor;
            }

            // Sudut mulut naik saat senyum.
            const smileVert = smoothFalloff(y, smileY, b.h * 0.11);
            const smileHoriz = Math.max(0, 1 - Math.abs(ax - b.w * 0.14) / (b.w * 0.10));
            const smileFactor = smileVert * smileHoriz;
            if (smileFactor > 0) {
                smile.deltas[i3 + 1] = b.h * 0.035 * smileFactor;
                smile.deltas[i3] = side * b.w * 0.012 * smileFactor;
            }

            // Alis terangkat.
            const browFactor = smoothFalloff(y, browY, b.h * 0.07) * Math.max(0, 1 - ax / (b.w * 0.34));
            if (browFactor > 0) {
                brow.deltas[i3 + 1] = b.h * 0.025 * browFactor;
                browDown.deltas[i3 + 1] = -b.h * 0.018 * browFactor;
            }
        }

        const sources = [blinkL, blinkR, mouthA, mouthI, mouthU, mouthE, mouthO, smile, brow, browDown, squint];
        const ids = ['blink_l', 'blink_r', 'mouth_a', 'mouth_i', 'mouth_u', 'mouth_e', 'mouth_o', 'smile', 'brow_up', 'brow_down', 'squint'];
        let created = 0;
        sources.forEach(function (s, idx) {
            // Buang shape yang tidak menggerakkan apa pun.
            let maxDelta = 0;
            for (let i = 1; i < s.deltas.length; i += 3) {
                const v = Math.abs(s.deltas[i]);
                if (v > maxDelta) maxDelta = v;
            }
            if (maxDelta <= 1e-5) return;
            if (!Array.isArray(entity._vtfShapeDefs)) entity._vtfShapeDefs = [];
            entity._vtfShapeDefs.push({
                id: 'v:' + ids[idx],
                name: s.name,
                meshIndex: target.index,
                deltas: s.deltas,
                weight: 0
            });
            created++;
        });

        if (created === 0) {
            setStatus('⚠ Tidak ada shape yang bisa dibentuk dari mesh ini.');
            return { ok: false, reason: 'no-shape' };
        }

        // Base pose diambil dari kondisi mesh saat ini.
        if (entity._vtfBaseCache) delete entity._vtfBaseCache[String(target.index)];
        ensureBase(entity, target.index);
        buildSlots(entity);
        refreshUi(entity);
        reselect(entity);

        setStatus('✓ ' + created + ' shape wajah dibuat untuk ' + (entity.name || 'model') + '. Geser slider Morph untuk mencoba.');
        log('generateFaceShapes: ' + created + ' shape, mesh #' + target.index + ', ' + n + ' vertex');
        return { ok: true, created: created, vertexCount: n, meshIndex: target.index };
    }

    // ---------------------------------------------------------------- bake

    function buildMesh(gd, positions, normals, uvs, indices) {
        const mesh = new pc.Mesh(gd);
        if (!positions || positions.length < 9 || !indices || indices.length < 3) return null;
        mesh.setPositions(positions);
        if (normals) mesh.setNormals(normals);
        if (uvs) mesh.setUvs(0, uvs);
        mesh.setIndices(indices);
        if (normals) mesh.update();
        else {
            if (typeof mesh.calculateNormals === 'function') mesh.calculateNormals();
            mesh.update();
        }
        return mesh;
    }

    /**
     * Membakar morph aktif (atau satu shape) menjadi objek mesh statis baru.
     */
    function bakeToEntity(entity, opts) {
        const source = entity || getSelected();
        const options = opts || {};
        const pcApp = getApp();
        if (!source || !pcApp || !pcApp.root) {
            setStatus('⚠ Pilih model dulu untuk diekstrak.');
            return null;
        }
        const miList = getMeshInstances(source);
        if (miList.length === 0) {
            setStatus('⚠ Sumber tidak punya mesh.');
            return null;
        }

        const onlyShape = options.shapeName ? String(options.shapeName).toLowerCase() : null;
        const onlyShapeAll = options.shapeName ? true : false;

        const newInstances = [];
        let bakedVerts = 0;

        miList.forEach(function (mi) {
            const mesh = mi.mesh;
            const pos = readPositions(mesh);
            if (!pos || pos.length < 9) return;

            const positions = Float32Array.from(pos);
            const normalsSrc = readNormals(mesh);
            const normals = normalsSrc ? Float32Array.from(normalsSrc) : null;
            const uvsSrc = readUvs(mesh);
            const uvs = uvsSrc ? Float32Array.from(uvsSrc) : null;
            const indices = readIndices(mesh);
            if (!indices || indices.length < 3) return;

            const morph = mesh.morph;
            const morphInst = mi.morphInstance;
            if (morph && morphInst && Array.isArray(morph.targets)) {
                morph.targets.forEach(function (t, tIdx) {
                    const tName = String((t && t.name) || '').toLowerCase();
                    let w = 0;
                    if (onlyShapeAll) {
                        if (tName !== onlyShape) return;
                        w = 1.0;
                    } else {
                        try {
                            w = Number(morphInst.getWeight(tIdx)) || 0;
                        } catch (e) { w = 0; }
                    }
                    if (w <= 0.0001 || !t) return;
                    const dp = t.deltaPositions;
                    if (dp) {
                        const lim = Math.min(positions.length, dp.length);
                        for (let i = 0; i < lim; i++) positions[i] += dp[i] * w;
                    }
                    const dn = t.deltaNormals;
                    if (dn && normals) {
                        const lim = Math.min(normals.length, dn.length);
                        for (let i = 0; i < lim; i++) normals[i] += dn[i] * w;
                    }
                });
            }

            const newMesh = buildMesh(pcApp.graphicsDevice, positions, normals, uvs, indices);
            if (!newMesh) return;

            let mat = mi.material;
            if (Array.isArray(mat)) mat = mat[0];
            let newMat = mat;
            try {
                if (mat && typeof mat.clone === 'function') newMat = mat.clone();
            } catch (e) { newMat = mat; }

            newInstances.push(new pc.MeshInstance(newMesh, newMat));
            bakedVerts += Math.floor(positions.length / 3);
        });

        if (newInstances.length === 0) {
            setStatus('⚠ Tidak ada mesh yang bisa diekstrak.');
            return null;
        }

        const st = getSt();
        st.cnt = st.cnt || 1;
        const suffix = onlyShapeAll ? ('_' + options.shapeName.replace(/[^a-z0-9]+/gi, '_')) : '_baked';
        const ent = new pc.Entity((source.name || 'Model') + suffix + '_' + (st.cnt++));
        ent.addComponent('render');
        ent.render.meshInstances = newInstances;
        ent.render.castShadows = false;

        ent.setPosition(source.getPosition());
        ent.setRotation(source.getRotation());
        ent.setLocalScale(source.getLocalScale());

        const parent = source.parent || pcApp.root;
        parent.addChild(ent);
        if (!Array.isArray(st.objects)) st.objects = [];
        st.objects.push(ent);
        ent._isBakedMorph = true;
        ent._morphNames = [];

        if (typeof window.saveState === 'function') window.saveState();
        if (typeof window.updateTree === 'function') window.updateTree();
        if (typeof window.selectObject === 'function') window.selectObject(ent);

        setStatus('✓ Morph diekstrak ke objek "' + ent.name + '" (' + bakedVerts.toLocaleString('id-ID') + ' vertex). Siap diekspor.');
        log('bake: ' + newInstances.length + ' part, ' + bakedVerts + ' vertex');
        return ent;
    }

    // ---------------------------------------------------------------- profile

    function collectProfile(entity, includeShapes) {
        const slots = getSlots(entity);
        const defs = Array.isArray(entity._vtfShapeDefs) ? entity._vtfShapeDefs : [];
        const profile = {
            format: PROFILE_FORMAT,
            version: 1,
            model: entity ? (entity.name || 'Model') : 'Model',
            createdAt: new Date().toISOString(),
            slots: slots.map(function (s, i) {
                return { name: s.displayName || s.targetName, kind: s.kind, weight: getWeight(entity, i) };
            }),
            shapes: []
        };
        if (includeShapes) {
            defs.forEach(function (d) {
                profile.shapes.push({
                    id: d.id,
                    name: d.name,
                    meshIndex: d.meshIndex,
                    vertexCount: Math.floor(d.deltas.length / 3),
                    weight: d.weight || 0,
                    deltas: Array.from(d.deltas)
                });
            });
        }
        return profile;
    }

    function exportProfile(entity) {
        const source = entity || getSelected();
        if (!source) {
            setStatus('⚠ Pilih model dulu.');
            return false;
        }
        const profile = collectProfile(source, true);
        if (profile.slots.length === 0 && profile.shapes.length === 0) {
            setStatus('ℹ Objek ini tidak punya morph/shape untuk diekspor. Jalankan "Scan Morph" atau "Buat Shape Wajah" dulu.');
            return false;
        }
        const json = JSON.stringify(profile);
        if (typeof window.downloadNative !== 'function') {
            setStatus('⚠ Helper penyimpanan tidak tersedia.');
            return false;
        }
        const fname = (source.name || 'model') + '_morph.json';
        const ok = window.downloadNative(fname, json, 'application/json;charset=utf-8');
        if (!ok) {
            setStatus('⚠ Gagal menyimpan profil morph.');
            return false;
        }
        const kb = Math.round(json.length / 1024);
        setStatus('✓ Profil morph disimpan: ' + fname + ' (' + kb + ' KB, ' + profile.slots.length + ' slot).');
        return true;
    }

    function importProfileText(entity, text) {
        let data = null;
        try {
            data = JSON.parse(text);
        } catch (e) {
            setStatus('⚠ File profil bukan JSON yang valid.');
            return { applied: 0, missing: 0 };
        }
        const slots = getSlots(entity);
        let applied = 0;
        let missing = 0;
        (data.slots || []).forEach(function (item) {
            const nm = String(item.name || '').toLowerCase();
            if (!nm) return;
            let idx = -1;
            for (let i = 0; i < slots.length; i++) {
                if (String(slots[i].displayName || slots[i].targetName || '').toLowerCase() === nm) { idx = i; break; }
            }
            if (idx < 0) { missing++; return; }
            setWeight(entity, idx, Number(item.weight) || 0);
            applied++;
        });

        // Shape buatan sendiri (delta) bisa dipindah ke mesh dengan jumlah vertex sama.
        let shapesApplied = 0;
        const miList = getMeshInstances(entity);
        (data.shapes || []).forEach(function (sh) {
            if (!Array.isArray(sh.deltas)) return;
            const mi = miList[sh.meshIndex];
            if (!mi) return;
            const pos = readPositions(mi.mesh);
            if (!pos || pos.length !== sh.deltas.length) return;
            const existing = (entity._vtfShapeDefs || []).findIndex(function (d) { return d.id === sh.id; });
            const def = {
                id: sh.id || ('imp:' + (sh.name || 'shape')),
                name: sh.name || 'Imported Shape',
                meshIndex: sh.meshIndex,
                deltas: Float32Array.from(sh.deltas),
                weight: Number(sh.weight) || 0
            };
            if (!Array.isArray(entity._vtfShapeDefs)) entity._vtfShapeDefs = [];
            if (existing >= 0) entity._vtfShapeDefs[existing] = def;
            else entity._vtfShapeDefs.push(def);
            shapesApplied++;
        });

        if (shapesApplied > 0) {
            if (entity._vtfBaseCache) delete entity._vtfBaseCache[String(0)];
            buildSlots(entity);
            applyVirtual(entity);
        }
        refreshUi(entity);
        reselect(entity);
        setStatus('✓ Profil diterapkan: ' + applied + ' bobot' + (shapesApplied ? ', ' + shapesApplied + ' shape' : '') + (missing ? ', ' + missing + ' tidak cocok' : '') + '.');
        return { applied: applied, missing: missing, shapesApplied: shapesApplied };
    }

    // ---------------------------------------------------------------- presets

    function loadPresetStore() {
        try {
            const raw = localStorage.getItem(PRESET_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (e) {
            return {};
        }
    }

    function savePresetStore(store) {
        try {
            localStorage.setItem(PRESET_KEY, JSON.stringify(store));
            return true;
        } catch (e) {
            return false;
        }
    }

    function savePreset(entity, name) {
        const st = getSt();
        if (!st || !name) return false;
        const slots = getSlots(entity);
        const store = loadPresetStore();
        store[name] = {
            createdAt: Date.now(),
            weights: slots.map(function (s, i) {
                return { name: s.displayName || s.targetName, weight: getWeight(entity, i) };
            })
        };
        savePresetStore(store);
        return true;
    }

    function applyPreset(entity, name) {
        const store = loadPresetStore();
        const preset = store[name];
        if (!preset) return 0;
        const slots = getSlots(entity);
        let applied = 0;
        (preset.weights || []).forEach(function (w) {
            const nm = String(w.name || '').toLowerCase();
            for (let i = 0; i < slots.length; i++) {
                if (String(slots[i].displayName || slots[i].targetName || '').toLowerCase() === nm) {
                    setWeight(entity, i, Number(w.weight) || 0);
                    applied++;
                    break;
                }
            }
        });
        return applied;
    }

    function listPresets() {
        return Object.keys(loadPresetStore());
    }

    // ---------------------------------------------------------------- weight access

    function getWeight(entity, slotIndex) {
        const slots = getSlots(entity);
        const slot = slots[slotIndex];
        if (!slot) return 0;
        if (slot.kind === 'virtual') {
            const def = entity._vtfShapeDefs && entity._vtfShapeDefs[slot.shapeIndex];
            return def ? Math.max(0, Math.min(1, def.weight || 0)) : 0;
        }
        if (!slot.morphInstance || typeof slot.morphInstance.getWeight !== 'function') return 0;
        try {
            const w = Number(slot.morphInstance.getWeight(slot.targetIndex));
            return isFinite(w) ? Math.max(0, Math.min(1, w)) : 0;
        } catch (e) {
            return 0;
        }
    }

    function setWeight(entity, slotIndex, weight) {
        const slots = getSlots(entity);
        const slot = slots[slotIndex];
        if (!slot) return false;
        const w = Math.max(0, Math.min(1, Number(weight) || 0));
        if (slot.kind === 'virtual') {
            const def = entity._vtfShapeDefs && entity._vtfShapeDefs[slot.shapeIndex];
            if (!def) return false;
            def.weight = w;
            applyVirtual(entity);
            return true;
        }
        if (!slot.morphInstance || typeof slot.morphInstance.setWeight !== 'function') return false;
        try {
            slot.morphInstance.setWeight(slot.targetIndex, w);
            return true;
        } catch (e) {
            return false;
        }
    }

    function resetAll(entity) {
        if (!entity) return;
        const slots = getSlots(entity);
        slots.forEach(function (slot) {
            if (slot.kind === 'virtual') {
                const def = entity._vtfShapeDefs && entity._vtfShapeDefs[slot.shapeIndex];
                if (def) def.weight = 0;
            } else if (slot.morphInstance && typeof slot.morphInstance.setWeight === 'function') {
                try { slot.morphInstance.setWeight(slot.targetIndex, 0); } catch (e) {}
            }
        });
        applyVirtual(entity);
    }

    // ---------------------------------------------------------------- UI

    function reselect(entity) {
        if (typeof window.selectObject === 'function') {
            try { window.selectObject(entity); } catch (e) {}
        }
    }

    function refreshUi(entity) {
        const target = entity || getSelected();
        const info = document.getElementById('mlInfo');
        const sel = document.getElementById('mlShapeSelect');
        if (!info) return;

        if (!target) {
            info.textContent = 'Pilih model untuk memindai morph.';
            if (sel) sel.innerHTML = '<option value="">-- Ekstrak shape tertentu --</option>';
            return;
        }

        const slots = getSlots(target);
        const gpu = slots.filter(function (s) { return s.kind === 'gpu'; }).length;
        const virt = slots.length - gpu;
        const vrm = target._vrmMeta ? (target._vrmMeta.vrmVersion || 'VRM') : null;

        info.innerHTML = [
            '<b>', (target.name || 'Model'), '</b>', vrm ? ' · ' + vrm : '',
            '<br>Morph GPU: ', String(gpu), ' · Shape buatan: ', String(virt)
        ].join('');

        if (sel) {
            const prev = sel.value;
            sel.innerHTML = '<option value="">-- Ekstrak shape tertentu --</option>' +
                slots.map(function (s) {
                    return '<option value="' + escapeAttr(s.displayName || s.targetName) + '">' +
                        escapeAttr(s.displayName || s.targetName) + '</option>';
                }).join('');
            if (prev) sel.value = prev;
        }
    }

    function escapeAttr(s) {
        return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    }

    function scan(entity) {
        const target = entity || getSelected();
        if (!target) {
            setStatus('⚠ Pilih model dulu untuk memindai morph.');
            return;
        }
        const slots = buildSlots(target);
        refreshUi(target);
        reselect(target);
        if (slots.length === 0) {
            setStatus('ℹ Model ini tidak punya morph target. Tekan "Buat Shape Wajah" untuk membuatnya sendiri.');
        } else {
            setStatus('✓ ' + slots.length + ' slot morph ditemukan pada ' + (target.name || 'model') + '.');
        }
    }

    function bindUi() {
        const bind = function (id, fn) {
            const el = document.getElementById(id);
            if (!el || el.dataset.vtfMorphBound === '1') return;
            el.dataset.vtfMorphBound = '1';
            el.onclick = fn;
        };

        bind('mlScan', function () { scan(); });
        bind('mlFace', function () {
            const sel = getSelected();
            if (!sel) { setStatus('⚠ Pilih model dulu.'); return; }
            generateFaceShapes(sel, {});
        });
        bind('mlBake', function () {
            const sel = getSelected();
            if (!sel) { setStatus('⚠ Pilih model dulu.'); return; }
            bakeToEntity(sel, {});
        });
        bind('mlBakeShape', function () {
            const sel = getSelected();
            const selEl = document.getElementById('mlShapeSelect');
            const name = selEl ? selEl.value : '';
            if (!sel) { setStatus('⚠ Pilih model dulu.'); return; }
            if (!name) { setStatus('ℹ Pilih shape yang mau diekstrak dulu.'); return; }
            bakeToEntity(sel, { shapeName: name });
        });
        bind('mlReset', function () {
            const sel = getSelected();
            if (!sel) return;
            resetAll(sel);
            reselect(sel);
            setStatus('↩ Semua morph direset ke 0.');
        });
        bind('mlExport', function () { exportProfile(getSelected()); });
        bind('mlImportBtn', function () {
            const f = document.getElementById('mlFile');
            if (f) f.click();
        });

        const fileInput = document.getElementById('mlFile');
        if (fileInput && fileInput.dataset.vtfMorphBound !== '1') {
            fileInput.dataset.vtfMorphBound = '1';
            fileInput.onchange = function (e) {
                const f = e.target.files && e.target.files[0];
                e.target.value = '';
                if (!f) return;
                const sel = getSelected();
                if (!sel) { setStatus('⚠ Pilih model tujuan dulu.'); return; }
                const reader = new FileReader();
                reader.onload = function (ev) {
                    importProfileText(sel, String(ev.target.result || ''));
                };
                reader.readAsText(f);
            };
        }
    }
    window.__vtfBindMorphLab = bindUi;

    // ---------------------------------------------------------------- API patch

    function patchExpressionApi() {
        const api = window.VtfModelExpressionApi;
        if (!api || api.__vtfMorphPatched) return;
        api.__vtfMorphPatched = true;

        const origGetSlots = api.getMorphSlots;
        const origGetWeight = api.getMorphWeight;
        const origSetWeight = api.setMorphWeight;
        const origReset = api.resetAllMorphs;
        const origSetExpr = api.setExpressionWeight;

        api.getMorphSlots = function (entity) {
            if (entity && Array.isArray(entity._vtfMorphSlots)) return entity._vtfMorphSlots;
            return origGetSlots.call(this, entity) || [];
        };

        api.getMorphWeight = function (entity, slotIndex) {
            const slots = this.getMorphSlots(entity);
            const slot = slots[slotIndex];
            if (slot && slot.kind === 'virtual') return getWeight(entity, slotIndex);
            return origGetWeight.call(this, entity, slotIndex);
        };

        api.setMorphWeight = function (entity, slotIndex, weight) {
            const slots = this.getMorphSlots(entity);
            const slot = slots[slotIndex];
            if (slot && slot.kind === 'virtual') return setWeight(entity, slotIndex, weight);
            return origSetWeight.call(this, entity, slotIndex, weight);
        };

        api.resetAllMorphs = function (entity) {
            origReset.call(this, entity);
            if (entity && Array.isArray(entity._vtfShapeDefs)) {
                resetAll(entity);
            }
        };

        api.setExpressionWeight = function (entity, expressionName, weight, options) {
            const applied = origSetExpr.call(this, entity, expressionName, weight, options) || 0;
            if (applied > 0 || !entity) return applied;

            const tokens = [];
            if (options && Array.isArray(options.fallbackTokens)) {
                options.fallbackTokens.forEach(function (t) { tokens.push(String(t).toLowerCase()); });
            }
            if (options && Array.isArray(options.aliasKeys)) {
                options.aliasKeys.forEach(function (t) { tokens.push(String(t).toLowerCase()); });
            }
            tokens.push(String(expressionName || '').toLowerCase());

            const slots = this.getMorphSlots(entity);
            let matched = 0;
            slots.forEach(function (slot, i) {
                if (slot.kind !== 'virtual') return;
                const nm = String(slot.targetName || '').toLowerCase().replace(/_/g, ' ');
                const hit = tokens.some(function (t) {
                    const tt = t.replace(/_/g, ' ');
                    return tt && nm.indexOf(tt) !== -1;
                });
                if (hit) {
                    setWeight(entity, i, weight);
                    matched++;
                }
            });
            return matched;
        };

        log('Expression API dipatch untuk shape virtual.');
    }

    // ---------------------------------------------------------------- public API

    window.VtfMorphStudio = {
        buildSlots: buildSlots,
        getSlots: getSlots,
        getWeight: getWeight,
        setWeight: setWeight,
        resetAll: resetAll,
        scan: scan,
        generateFaceShapes: generateFaceShapes,
        bakeToEntity: bakeToEntity,
        exportProfile: exportProfile,
        importProfileText: importProfileText,
        savePreset: savePreset,
        applyPreset: applyPreset,
        listPresets: listPresets,
        refreshUi: refreshUi,
        applyVirtual: applyVirtual
    };

    function init() {
        patchExpressionApi();
        bindUi();
        refreshUi();

        // Panel bisa dirender ulang setiap kali dibuka; pastikan tombol Morph Lab
        // selalu terikat tanpa MutationObserver global (yang bisa memicu loop).
        let tries = 0;
        const timer = setInterval(function () {
            tries++;
            bindUi();
            if (tries > 30) clearInterval(timer);
        }, 700);

        // Sinkronkan info setiap kali seleksi berubah.
        const origSelect = window.selectObject;
        if (typeof origSelect === 'function' && !origSelect.__vtfMorphWrapped) {
            const wrapped = function (ent) {
                const res = origSelect.apply(this, arguments);
                try { refreshUi(ent); } catch (e) {}
                return res;
            };
            wrapped.__vtfMorphWrapped = true;
            window.selectObject = wrapped;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
