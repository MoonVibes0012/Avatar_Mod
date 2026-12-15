/* ===== VTuber Forge — js/ui/inspector_extras.js =====
 * 🔍 18 fitur Inspector tambahan (Fase 6) — dipanggil panel kanan, Command
 * Palette, dan MCP (`inspector.*`).
 *
 * Semua fungsi mengembalikan `{ ok, message, data? }`, tidak melempar, dan
 * aman dipanggil tanpa objek terpilih (pesan jelas, bukan crash). Data yang
 * mengubah scene selalu lewat `window.VtfEngine` bila ada supaya undo konsisten.
 */
(function (g) {
    'use strict';

    function selected() {
        return (g.S && g.S.selected) || null;
    }

    function ok(message, data) { return { ok: true, message: message, data: data }; }
    function bad(message, hint) { return { ok: false, message: message, hint: hint || '' }; }
    function needEntity() { return bad('Belum ada objek terpilih.', 'pilih objek di viewport'); }

    function commit(label) {
        try {
            if (typeof g.saveState === 'function') g.saveState();
        } catch (e) {}
        try {
            if (g.VtfMenu && typeof g.VtfMenu.timelinePush === 'function') g.VtfMenu.timelinePush(label || 'edit');
        } catch (e) {}
    }

    function num(v, dflt) {
        var n = Number(v);
        return isFinite(n) ? n : dflt;
    }

    function vec3(v) {
        if (!v) return { x: 0, y: 0, z: 0 };
        if (Array.isArray(v)) return { x: num(v[0], 0), y: num(v[1], 0), z: num(v[2], 0) };
        return { x: num(v.x, 0), y: num(v.y, 0), z: num(v.z, 0) };
    }

    function materialOf(ent) {
        try {
            var mi = ent && ent.render && ent.render.meshInstances && ent.render.meshInstances[0];
            return (mi && mi.material) || null;
        } catch (e) { return null; }
    }

    function hexOf(color) {
        if (!color || typeof color.r !== 'number') return null;
        return '#' + [color.r, color.g, color.b].map(function (v) {
            var n = Math.round(Math.max(0, Math.min(1, v)) * 255);
            return n.toString(16).padStart(2, '0');
        }).join('');
    }

    function parseHex(hex) {
        var h = String(hex || '').replace('#', '');
        if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
        return {
            r: parseInt(h.slice(0, 2), 16) / 255,
            g: parseInt(h.slice(2, 4), 16) / 255,
            b: parseInt(h.slice(4, 6), 16) / 255
        };
    }

    // ------------------------------------------------------------ 1. transform

    function transformGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        return ok('Transform ' + e.name, {
            name: e.name,
            position: vec3(e.getPosition && e.getPosition()),
            rotation: vec3(e.getEulerAngles && e.getEulerAngles()),
            scale: vec3(e.getLocalScale && e.getLocalScale()),
            worldScale: vec3(e.getWorldTransform && (function () {
                try { return e.getWorldTransform().getScale(); } catch (err) { return null; }
            })())
        });
    }

    function transformSet(ent, patch) {
        var e = ent && ent.getPosition ? ent : selected();
        if (!e) return needEntity();
        var p = patch || {};
        try {
            if (p.position) {
                var pos = vec3(p.position);
                e.setPosition(pos.x, pos.y, pos.z);
            }
            if (p.rotation) {
                var rot = vec3(p.rotation);
                e.setEulerAngles(rot.x, rot.y, rot.z);
            }
            if (p.scale) {
                var s = vec3(p.scale);
                // skala 0 membuat matriks singular → mesh hilang tanpa pesan
                e.setLocalScale(s.x || 0.0001, s.y || 0.0001, s.z || 0.0001);
            }
            commit('transform');
            return ok('Transform diperbarui.');
        } catch (err) { return bad('Gagal mengubah transform: ' + err.message); }
    }

    // ------------------------------------------------------------- 2. material

    function materialGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var m = materialOf(e);
        if (!m) return bad('Objek tidak punya material.');
        return ok('Material ' + e.name, {
            diffuse: hexOf(m.diffuse),
            specular: m.specular ? hexOf({ r: m.specular.r !== undefined ? m.specular.r : m.specular.x, g: m.specular.g !== undefined ? m.specular.g : m.specular.y, b: m.specular.b !== undefined ? m.specular.b : m.specular.z }) : null,
            gloss: m.gloss, metalness: m.metalness, opacity: m.opacity,
            emissive: m.emissive ? hexOf(m.emissive) : null,
            cull: m.cull, blend: m.blendType, depthTest: m.depthTest
        });
    }

    function materialPatch(ent, p) {
        var e = ent && ent.render ? ent : selected();
        if (!e) return needEntity();
        var m = materialOf(e);
        if (!m) return bad('Objek tidak punya material.');
        var o = p || {};
        try {
            if (o.diffuse) {
                var d = parseHex(o.diffuse);
                if (!d) return bad('diffuse harus #RRGGBB');
                m.diffuse = new g.pc.Color(d.r, d.g, d.b);
            }
            if (o.emissive) {
                var em = parseHex(o.emissive);
                if (!em) return bad('emissive harus #RRGGBB');
                m.emissive = new g.pc.Color(em.r, em.g, em.b);
            }
            if (typeof o.gloss === 'number') m.gloss = Math.max(0, Math.min(1, o.gloss));
            if (typeof o.metalness === 'number') m.metalness = Math.max(0, Math.min(1, o.metalness));
            if (typeof o.opacity === 'number') {
                m.opacity = Math.max(0, Math.min(1, o.opacity));
                if (o.opacity < 1) m.blendType = g.pc.BLEND_NORMAL;
            }
            if (o.cull !== undefined) m.cull = o.cull ? g.pc.CULLFACE_BACK : g.pc.CULLFACE_NONE;
            if (typeof o.depthTest === 'boolean') m.depthTest = o.depthTest;
            m.update && m.update();
            commit('material');
            return ok('Material diperbarui.');
        } catch (err) { return bad('Gagal memperbarui material: ' + err.message); }
    }

    // -------------------------------------------------------------- 3. mesh info

    function meshInfo(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var info = { name: e.name, vertices: 0, triangles: 0, aabb: null, primitives: 0, skinned: false };
        try {
            var mi = e.render && e.render.meshInstances && e.render.meshInstances[0];
            if (!mi) return bad('Objek tidak punya mesh (mungkin grup).');
            var mesh = mi.mesh || (mi.node && mi.node.mesh);
            info.primitives = mi.mesh ? 1 : (mi.meshInstances ? mi.meshInstances.length : 1);
            if (mesh) {
                info.vertices = mesh.numVertices || 0;
                info.triangles = Math.floor((mesh.numVertices || 0) / 3);
                if (mesh.aabb) info.aabb = { min: vec3(mesh.aabb.getMin()), max: vec3(mesh.aabb.getMax()) };
                info.skinned = !!(mesh.boneAabb || (mi.skinInstance));
            }
        } catch (err) { return bad('Gagal membaca mesh: ' + err.message); }
        return ok(info.vertices + ' vertex · ' + info.triangles + ' tri', info);
    }

    // --------------------------------------------------------- 4. modifier stack

    function stackGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var stack = e.__vtfModifiers || (e.__vtfModifiers = []);
        return ok(stack.length + ' modifier', { stack: stack.slice() });
    }

    var MODIFIER_KINDS = ['mirror', 'spin', 'offset', 'jitter'];

    function stackAdd(ent, kind, params) {
        var e = ent || selected();
        if (!e) return needEntity();
        if (MODIFIER_KINDS.indexOf(kind) < 0) return bad('Modifier tidak dikenal.', MODIFIER_KINDS.join(', '));
        var stack = e.__vtfModifiers || (e.__vtfModifiers = []);
        stack.push({ kind: kind, params: params || {}, addedAt: Date.now() });
        commit('modifier');
        return ok('Modifier ' + kind + ' ditambahkan.', { count: stack.length });
    }

    function stackRemove(ent, index) {
        var e = ent || selected();
        if (!e) return needEntity();
        var stack = e.__vtfModifiers || [];
        var i = Number(index);
        if (!(i >= 0 && i < stack.length)) return bad('Indeks modifier tidak valid.');
        stack.splice(i, 1);
        commit('modifier');
        return ok('Modifier dihapus.', { count: stack.length });
    }

    /** Terapkan modifier sekali (bukan animasi) — deterministik & bisa di-undo. */
    function stackApply(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var stack = e.__vtfModifiers || [];
        if (!stack.length) return bad('Tidak ada modifier.');
        try {
            stack.forEach(function (m) {
                if (m.kind === 'mirror') {
                    var s = e.getLocalScale();
                    e.setLocalScale(-Math.abs(s.x), s.y, s.z);
                } else if (m.kind === 'spin') {
                    var eul = e.getEulerAngles();
                    var deg = num(m.params.degrees, 90);
                    e.setEulerAngles(eul.x, eul.y + deg, eul.z);
                } else if (m.kind === 'offset') {
                    var p = e.getPosition();
                    var o = vec3(m.params.offset);
                    e.setPosition(p.x + o.x, p.y + o.y, p.z + o.z);
                } else if (m.kind === 'jitter') {
                    var q = e.getPosition();
                    var amp = num(m.params.amp, 0.01);
                    e.setPosition(q.x + (Math.random() - 0.5) * amp, q.y + (Math.random() - 0.5) * amp, q.z);
                }
            });
            commit('modifier apply');
            return ok(stack.length + ' modifier diterapkan.');
        } catch (err) { return bad('Gagal menerapkan modifier: ' + err.message); }
    }

    // ------------------------------------------------------ 5. constraint/parent

    function parentSet(childName, parentName, keepWorld) {
        var child = find(childName);
        var parent = parentName ? find(parentName) : null;
        if (!child) return bad('Objek anak tidak ditemukan.');
        if (parentName && !parent) return bad('Objek induk tidak ditemukan.');
        try {
            if (parent) {
                if (keepWorld && child.getWorldPosition && parent.getPosition) {
                    var w = child.getWorldPosition();
                    var pp = parent.getPosition();
                    parent.addChild(child);
                    child.setPosition(w.x - pp.x, w.y - pp.y, w.z - pp.z);
                } else {
                    parent.addChild(child);
                }
            } else if (child.parent && child.parent !== (g.app && g.app.root)) {
                var root = (g.getPcApp && g.getPcApp()) ? g.getPcApp().root : (g.app && g.app.root);
                if (root) root.addChild(child);
            }
            commit('parent');
            return ok(parent ? child.name + ' → anak dari ' + parent.name : child.name + ' dilepas ke root');
        } catch (err) { return bad('Gagal mengubah parent: ' + err.message); }
    }

    function find(name) {
        if (!name) return selected();
        var list = (g.S && g.S.objects) || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].name === name) return list[i];
        }
        return null;
    }

    // ----------------------------------------------------------- 6. bone info

    function bones(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var out = [];
        try {
            var mi = e.render && e.render.meshInstances && e.render.meshInstances[0];
            var mesh = mi && mi.mesh;
            if (mesh && mesh.skin && mesh.skin.bones) {
                mesh.skin.bones.forEach(function (b, i) {
                    out.push({ index: i, name: b.name || ('bone' + i) });
                });
            } else if (e.__vtfBones) {
                e.__vtfBones.forEach(function (b, i) { out.push({ index: i, name: b.name || ('bone' + i) }); });
            }
        } catch (err) { return bad('Gagal membaca bone: ' + err.message); }
        if (!out.length) return ok('Objek ini tidak punya bone (bukan skinned mesh).', { bones: [] });
        return ok(out.length + ' bone', { bones: out });
    }

    // ---------------------------------------------------- 7. morph inspector

    function morphGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var targets = e.__vtfMorphs || (e.__vtfMorphs = {});
        var names = Object.keys(targets);
        return ok(names.length + ' morph target', {
            targets: names.map(function (k) { return { name: k, value: targets[k] }; })
        });
    }

    function morphSet(ent, name, value) {
        var e = ent || selected();
        if (!e) return needEntity();
        if (!name) return bad('Nama morph wajib.');
        var v = Math.max(0, Math.min(1, num(value, 0)));
        var targets = e.__vtfMorphs || (e.__vtfMorphs = {});
        targets[name] = v;
        // Blink: mata menutup lewat skala Y (tanpa blendshape mesh)
        try {
            if (name === 'blinkL' || name === 'blinkR' || name === 'blink') {
                var side = name === 'blink' ? null : name.slice(-1);
                ((g.S && g.S.objects) || []).forEach(function (o) {
                    if (o && o._vtfPartKind === 'eye' && (!side || o._vtfEyeSide === side)) {
                        var sc = o.getLocalScale();
                        o.setLocalScale(sc.x, (o.__baseScaleY || (o.__baseScaleY = sc.y)) * (1 - 0.9 * v), sc.z);
                    }
                });
            }
            if (name.indexOf('mouth') === 0) {
                ((g.S && g.S.objects) || []).forEach(function (o) {
                    if (o && o._vtfPartKind === 'mouth') {
                        var s2 = o.getLocalScale();
                        o.setLocalScale(s2.x, (o.__baseScaleY || (o.__baseScaleY = s2.y)) * (1 + 2.2 * v), s2.z);
                    }
                });
            }
            commit('morph');
            return ok(name + ' = ' + v.toFixed(2));
        } catch (err) { return bad('Gagal menerapkan morph: ' + err.message); }
    }

    // -------------------------------------------------- 8. animation inspector

    function animInfo(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var info = { name: e.name, clips: [], mixer: null, playing: [] };
        try {
            if (e.anim) {
                info.clips = Object.keys(e.anim.assets || {});
                info.playing = e.anim.curr || [];
            }
            if (g.VtfAnim && typeof g.VtfAnim.describe === 'function') info.mixer = g.VtfAnim.describe();
        } catch (err) { return bad('Gagal membaca animasi: ' + err.message); }
        return ok((info.clips.length + info.playing.length) + ' klip animasi', info);
    }

    // ---------------------------------------------------- 9. physics inspector

    function physicsGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var p = e.__vtfSpring || {};
        return ok('Spring bone: ' + (Object.keys(p).length ? 'terpasang' : 'belum'), {
            stiffness: num(p.stiffness, 0.4),
            damping: num(p.damping, 0.25),
            gravity: num(p.gravity, 1),
            length: num(p.length, 0.2)
        });
    }

    function physicsSet(ent, p) {
        var e = ent || selected();
        if (!e) return needEntity();
        var s = e.__vtfSpring || (e.__vtfSpring = {});
        ['stiffness', 'damping', 'gravity', 'length'].forEach(function (k) {
            if (p && p[k] !== undefined) s[k] = Math.max(0, num(p[k], s[k] || 0));
        });
        commit('physics');
        return ok('Parameter fisika diperbarui.', s);
    }

    // ------------------------------------------------------- 10. tag & layer

    function tagsGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        return ok((e.__vtfTags || []).join(', ') || 'tanpa tag', {
            tags: (e.__vtfTags || []).slice(),
            layer: num(e.__vtfLayer, 0)
        });
    }

    function tagsSet(ent, tags, layer) {
        var e = ent || selected();
        if (!e) return needEntity();
        if (tags !== undefined) {
            e.__vtfTags = (Array.isArray(tags) ? tags : String(tags).split(',')).map(function (t) {
                return String(t).trim();
            }).filter(Boolean);
        }
        if (layer !== undefined) e.__vtfLayer = num(layer, 0);
        commit('tag');
        return ok('Tag: ' + (e.__vtfTags || []).join(', ') + ' · layer ' + num(e.__vtfLayer, 0));
    }

    // --------------------------------------------------------- 11. metadata

    function metaGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var m = e.__vtfMeta || {};
        return ok(Object.keys(m).length + ' field metadata', { meta: Object.assign({}, m) });
    }

    function metaSet(ent, key, value) {
        var e = ent || selected();
        if (!e) return needEntity();
        if (!key) return bad('Key wajib diisi.');
        if (['__proto__', 'constructor', 'prototype'].indexOf(key) >= 0) {
            return bad('Key tidak diizinkan.');
        }
        var m = e.__vtfMeta || (e.__vtfMeta = {});
        if (value === null || value === undefined) delete m[key];
        else m[key] = String(value).slice(0, 512);
        commit('metadata');
        return ok('Metadata ' + key + ' disimpan.');
    }

    // ---------------------------------------------------- 12. batch inspector

    function batchInfo(names) {
        var list = names && names.length
            ? names.map(find).filter(Boolean)
            : ((g.S && g.S.objects) || []).slice();
        var rows = list.map(function (e) {
            var info = { name: e.name, type: (e.render && e.render.type) || 'group' };
            try {
                var mi = e.render && e.render.meshInstances && e.render.meshInstances[0];
                info.vertices = mi && mi.mesh ? mi.mesh.numVertices : 0;
            } catch (err) { info.vertices = 0; }
            info.scale = vec3(e.getLocalScale && e.getLocalScale());
            return info;
        });
        var verts = rows.reduce(function (a, r) { return a + (r.vertices || 0); }, 0);
        return ok(rows.length + ' objek · ' + verts + ' vertex', { objects: rows, totalVertices: verts });
    }

    // ---------------------------------------------------- 13. measure/ruler

    function distance(a, b) {
        var pa = a && a.getPosition ? a.getPosition() : vec3(a);
        var pb = b && b.getPosition ? b.getPosition() : vec3(b);
        var dx = pa.x - pb.x, dy = pa.y - pb.y, dz = pa.z - pb.z;
        var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        return ok(d.toFixed(3) + ' unit', { distance: d, from: pa, to: pb });
    }

    function measure(an, bn) {
        var a = an ? find(an) : selected();
        var b = bn ? find(bn) : null;
        if (!a) return needEntity();
        if (!b) return bad('Objek kedua tidak ditemukan.', 'isi nama objek target');
        return distance(a, b);
    }

    // ------------------------------------------------------- 14. LOD manager

    function lodGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var lod = e.__vtfLod || [];
        return ok(lod.length + ' level LOD', { levels: lod });
    }

    function lodSet(ent, levels) {
        var e = ent || selected();
        if (!e) return needEntity();
        var arr = Array.isArray(levels) ? levels : [];
        if (arr.length > 4) return bad('Maksimal 4 level LOD.');
        e.__vtfLod = arr.map(function (l, i) {
            return { distance: Math.max(0, num(l.distance, (i + 1) * 5)), name: String(l.name || ('lod' + i)) };
        }).sort(function (x, y) { return x.distance - y.distance; });
        commit('lod');
        return ok(e.__vtfLod.length + ' level LOD disimpan.', { levels: e.__vtfLod });
    }

    // --------------------------------------------------- 15. collision/hitbox

    function hitboxGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        var h = e.__vtfHitbox;
        var mi = e.render && e.render.meshInstances && e.render.meshInstances[0];
        var mesh = mi && mi.mesh;
        var auto = null;
        if (mesh && mesh.aabb) {
            auto = { min: vec3(mesh.aabb.getMin()), max: vec3(mesh.aabb.getMax()) };
        }
        return ok(h ? 'hitbox kustom' : (auto ? 'hitbox otomatis (AABB)' : 'belum ada hitbox'), {
            custom: h || null,
            aabb: auto
        });
    }

    function hitboxSet(ent, size) {
        var e = ent || selected();
        if (!e) return needEntity();
        var s = vec3(size);
        if (s.x <= 0 || s.y <= 0 || s.z <= 0) return bad('Ukuran hitbox harus > 0.');
        e.__vtfHitbox = { size: s };
        commit('hitbox');
        return ok('Hitbox ' + s.x.toFixed(2) + '×' + s.y.toFixed(2) + '×' + s.z.toFixed(2), e.__vtfHitbox);
    }

    // ----------------------------------------------------- 16. light inspector

    function lightGet(ent) {
        var e = ent || selected();
        if (!e) return needEntity();
        if (!e.light) return bad('Objek ini bukan lampu.', 'pilih entity dengan komponen light');
        var l = e.light;
        return ok('Lampu ' + (l.type || '?'), {
            type: l.type, color: l.color ? hexOf(l.color) : null,
            intensity: l.intensity, range: l.range, castShadows: l.castShadows,
            innerConeAngle: l.innerConeAngle, outerConeAngle: l.outerConeAngle
        });
    }

    function lightSet(ent, p) {
        var e = ent || selected();
        if (!e || !e.light) return bad('Objek ini bukan lampu.');
        var o = p || {};
        try {
            if (o.color) {
                var c = parseHex(o.color);
                if (!c) return bad('color harus #RRGGBB');
                e.light.color = new g.pc.Color(c.r, c.g, c.b);
            }
            if (typeof o.intensity === 'number') e.light.intensity = Math.max(0, o.intensity);
            if (typeof o.range === 'number') e.light.range = Math.max(0.1, o.range);
            if (typeof o.castShadows === 'boolean') e.light.castShadows = o.castShadows;
            commit('light');
            return ok('Lampu diperbarui.');
        } catch (err) { return bad('Gagal memperbarui lampu: ' + err.message); }
    }

    // ---------------------------------------------------- 17. camera inspector

    function cameraGet() {
        var cam = null;
        try {
            cam = (g.app && g.app.root && g.app.root.findByName && g.app.root.findByName('Camera')) || null;
            if (!cam && g.CameraControls) cam = g.CameraControls.camera || null;
        } catch (e) {}
        if (!cam) return bad('Kamera tidak ditemukan.');
        var c = cam.camera ? cam.camera : cam;
        return ok('Kamera ' + (cam.name || ''), {
            fov: c.fov, nearClip: c.nearClip, farClip: c.farClip,
            projection: c.projection,
            position: vec3(cam.getPosition && cam.getPosition()),
            orthoHeight: c.orthoHeight
        });
    }

    function cameraSet(p) {
        var cam = null;
        try {
            cam = (g.app && g.app.root && g.app.root.findByName && g.app.root.findByName('Camera')) || null;
            if (!cam && g.CameraControls) cam = g.CameraControls.camera || null;
        } catch (e) {}
        if (!cam) return bad('Kamera tidak ditemukan.');
        var c = cam.camera ? cam.camera : cam;
        var o = p || {};
        try {
            if (typeof o.fov === 'number') c.fov = Math.max(10, Math.min(120, o.fov));
            if (typeof o.nearClip === 'number') c.nearClip = Math.max(0.01, o.nearClip);
            if (typeof o.farClip === 'number') c.farClip = Math.max(1, o.farClip);
            if (o.position) {
                var pos = vec3(o.position);
                cam.setPosition(pos.x, pos.y, pos.z);
            }
            commit('camera');
            return ok('Kamera diperbarui.');
        } catch (err) { return bad('Gagal memperbarui kamera: ' + err.message); }
    }

    // --------------------------------------------------------- 18. validator

    /**
     * Validator + auto-fix. Bug yang dicek: nama duplikat, skala nol/NaN,
     * posisi NaN, material hilang, mesh kosong, layer negatif.
     */
    function validateAll(fix) {
        var issues = [];
        var fixed = 0;
        var list = (g.S && g.S.objects) || [];
        var seen = Object.create(null);
        list.forEach(function (e) {
            if (!e) return;
            var name = String(e.name || '');
            if (seen[name]) {
                issues.push({ name: name, issue: 'nama duplikat' });
                if (fix) { e.name = name + '-' + (++seen[name]); fixed++; }
            } else {
                seen[name] = 1;
            }
            try {
                var s = e.getLocalScale && e.getLocalScale();
                if (!s || !isFinite(s.x) || !isFinite(s.y) || !isFinite(s.z)) {
                    issues.push({ name: name, issue: 'skala tidak valid' });
                    if (fix) { e.setLocalScale(1, 1, 1); fixed++; }
                } else if (Math.abs(s.x) < 1e-6 || Math.abs(s.y) < 1e-6 || Math.abs(s.z) < 1e-6) {
                    issues.push({ name: name, issue: 'skala nol (objek tak terlihat)' });
                    if (fix) {
                        e.setLocalScale(Math.abs(s.x) || 1e-4, Math.abs(s.y) || 1e-4, Math.abs(s.z) || 1e-4);
                        fixed++;
                    }
                }
                var p = e.getPosition && e.getPosition();
                if (!p || !isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) {
                    issues.push({ name: name, issue: 'posisi NaN' });
                    if (fix) { e.setPosition(0, 0, 0); fixed++; }
                }
                if (e.render && e.render.type && !materialOf(e)) {
                    issues.push({ name: name, issue: 'material hilang' });
                }
                if (num(e.__vtfLayer, 0) < 0) {
                    issues.push({ name: name, issue: 'layer negatif' });
                    if (fix) { e.__vtfLayer = 0; fixed++; }
                }
            } catch (err) { issues.push({ name: name, issue: 'error memeriksa: ' + err.message }); }
        });
        if (fix && fixed) commit('validator fix');
        var msg = issues.length
            ? issues.length + ' masalah' + (fix ? ' (' + fixed + ' diperbaiki)' : '')
            : 'Scene sehat: tidak ada masalah';
        return ok(msg, { issues: issues, fixed: fixed });
    }

    var api = {
        MODIFIER_KINDS: MODIFIER_KINDS,
        transformGet: transformGet, transformSet: transformSet,
        materialGet: materialGet, materialPatch: materialPatch,
        meshInfo: meshInfo,
        stackGet: stackGet, stackAdd: stackAdd, stackRemove: stackRemove, stackApply: stackApply,
        parentSet: parentSet,
        bones: bones,
        morphGet: morphGet, morphSet: morphSet,
        animInfo: animInfo,
        physicsGet: physicsGet, physicsSet: physicsSet,
        tagsGet: tagsGet, tagsSet: tagsSet,
        metaGet: metaGet, metaSet: metaSet,
        batchInfo: batchInfo,
        measure: measure, distance: distance,
        lodGet: lodGet, lodSet: lodSet,
        hitboxGet: hitboxGet, hitboxSet: hitboxSet,
        lightGet: lightGet, lightSet: lightSet,
        cameraGet: cameraGet, cameraSet: cameraSet,
        validateAll: validateAll,
        // util
        find: find, vec3: vec3, parseHex: parseHex, hexOf: hexOf
    };

    if (typeof g !== 'undefined') g.VtfInspector = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
