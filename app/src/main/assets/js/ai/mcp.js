/* ===== VTuber Forge — js/ai/mcp.js =====
 * Implementasi Model Context Protocol (MCP) versi ringan, 100% offline.
 *
 * Tidak ada server HTTP/WebSocket dan tidak ada socket: transport-nya
 * "in-process" (fungsi `dispatch()` + `window.postMessage` opsional untuk
 * jembatan native). Jadi seluruh protokol JSON-RPC 2.0 tetap sama seperti MCP
 * biasa, tetapi berjalan di dalam WebView.
 *
 * Yang disediakan:
 *  - initialize / ping / tools/list / tools/call / resources/list /
 *    resources/read / prompts/list
 *  - registry tool + JSON Schema untuk tiap tool
 *  - manifest import (.vtfmcp.json) supaya tool bisa ditambah tanpa ubah kode
 *
 * Pemakaian:
 *   const r = await VtfMcp.client.request('tools/list', {});
 *   await VtfMcp.client.callTool('scene.create', { type: 'box' });
 */
(function () {
    'use strict';

    var PROTOCOL_VERSION = '2025-06-18';
    var SERVER_INFO = { name: 'vtuber-forge', title: 'VTuber Forge Editor', version: '1.1.0' };

    var tools = Object.create(null);
    var resources = Object.create(null);
    var prompts = Object.create(null);
    var rpcId = 0;
    var listeners = [];

    // Status fitur streaming/animasi (dipakai tool 2.1)
    var vmcSender = null;
    var vmcState = { running: false };
    var actionMixer = null;
    var mixerTimer = null;
    var lipSync = null;
    var lipTimer = null;
    var gestureRec = null;
    var gestureTimer = null;

    // ------------------------------------------------------------------ util

    function status(msg) {
        try {
            var el = document.getElementById('status');
            if (el) el.textContent = msg;
        } catch (e) {}
        if (window.VtfMotion && typeof window.VtfMotion.toast === 'function') {
            try { window.VtfMotion.toast(msg); } catch (e2) {}
        }
    }

    function num(v, dflt) {
        var n = Number(v);
        return isFinite(n) ? n : dflt;
    }

    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    function selected() {
        return (window.S && window.S.selected) || null;
    }

    function objects() {
        return (window.S && window.S.objects) ? window.S.objects : [];
    }

    function findEntity(name) {
        if (!name) return selected();
        var list = objects();
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].name === name) return list[i];
        }
        var lower = String(name).toLowerCase();
        for (var j = 0; j < list.length; j++) {
            if (list[j] && String(list[j].name).toLowerCase().indexOf(lower) !== -1) return list[j];
        }
        return null;
    }

    function snapshot() {
        if (typeof window.saveState === 'function') {
            try { window.saveState(); } catch (e) {}
        }
    }

    function ok(text, data) {
        var res = { content: [{ type: 'text', text: String(text) }] };
        if (data !== undefined) {
            try { res.structuredContent = data; } catch (e) {}
        }
        return res;
    }

    function fail(text) {
        return { isError: true, content: [{ type: 'text', text: String(text) }] };
    }

    function requireSelection() {
        var ent = selected();
        if (!ent) return { error: 'Belum ada objek terpilih. Pilih objek di viewport atau jalankan scene.select.' };
        return { entity: ent };
    }

    // ------------------------------------------------------- tool definition

    function tool(name, spec, handler) {
        tools[name] = {
            name: name,
            title: spec.title || name,
            description: spec.description || '',
            group: spec.group || 'umum',
            inputSchema: spec.inputSchema || { type: 'object', properties: {} },
            handler: handler
        };
    }

    function listTools() {
        return Object.keys(tools).map(function (k) {
            var t = tools[k];
            return {
                name: t.name,
                title: t.title,
                description: t.description,
                inputSchema: t.inputSchema,
                annotations: { group: t.group, readOnlyHint: !!t.readOnly }
            };
        });
    }

    // ----------------------------------------------------------------- tools

    /* --- Scene ------------------------------------------------------- */

    tool('scene.create', {
        title: 'Tambah objek', group: 'scene',
        description: 'Menambahkan primitif ke scene. type: box|sphere|capsule|cylinder|plane|bone|body|head|eye|hair.',
        inputSchema: {
            type: 'object',
            properties: {
                type: { type: 'string', enum: ['box', 'sphere', 'capsule', 'cylinder', 'plane', 'bone', 'body', 'head', 'eye', 'hair'] },
                name: { type: 'string' }
            },
            required: ['type']
        }
    }, function (a) {
        if (typeof window.addObj !== 'function') return fail('addObj() tidak tersedia.');
        var e = window.addObj(a.type || 'box', a.name);
        if (!e) return fail('Gagal menambah objek.');
        snapshot();
        return ok('Objek "' + e.name + '" dibuat.', { name: e.name, type: a.type });
    });

    tool('scene.list', {
        title: 'Daftar objek', group: 'scene', readOnly: true,
        description: 'Mengembalikan semua objek di scene beserta jumlah vertex.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var list = objects().map(function (e, i) {
            var v = 0;
            try { v = (e.render && e.render.mesh) ? e.render.mesh.numVertices : 0; } catch (err) {}
            return {
                i: i, name: e.name, verts: v,
                selected: e === selected(),
                children: e.children ? e.children.length : 0
            };
        });
        var text = list.length
            ? list.map(function (o) { return (o.selected ? '* ' : '- ') + o.name + ' (' + o.verts + ' v)'; }).join('\n')
            : 'Scene kosong.';
        return ok(text, { objects: list, count: list.length });
    });

    tool('scene.select', {
        title: 'Pilih objek', group: 'scene',
        description: 'Memilih objek berdasarkan nama (pencocokan sebagian, tidak peka huruf besar).',
        inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
    }, function (a) {
        var e = findEntity(a.name);
        if (!e) return fail('Objek "' + a.name + '" tidak ditemukan.');
        if (typeof window.selectObject === 'function') window.selectObject(e);
        return ok('Terpilih: ' + e.name, { name: e.name });
    });

    tool('scene.delete', {
        title: 'Hapus objek', group: 'scene',
        description: 'Menghapus objek terpilih, atau objek dengan nama tertentu.',
        inputSchema: { type: 'object', properties: { name: { type: 'string' } } }
    }, function (a) {
        var e = a.name ? findEntity(a.name) : selected();
        if (!e) return fail('Tidak ada objek untuk dihapus.');
        var name = e.name;
        snapshot();
        try {
            if (typeof window.deleteObject === 'function') window.deleteObject(e);
            else { e.destroy(); var arr = objects(); var i = arr.indexOf(e); if (i >= 0) arr.splice(i, 1); }
        } catch (err) { return fail('Gagal menghapus: ' + err.message); }
        if (typeof window.updateTree === 'function') window.updateTree();
        return ok('Dihapus: ' + name, { name: name });
    });

    tool('scene.duplicate', {
        title: 'Duplikat objek', group: 'scene',
        description: 'Menduplikasi objek terpilih (mesh statis).',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var ent = requireSelection();
        if (ent.error) return fail(ent.error);
        if (typeof window.duplicateObject !== 'function') return fail('duplicateObject() tidak tersedia.');
        var before = objects().length;
        window.duplicateObject();
        var after = objects().length;
        if (after <= before) return fail('Duplikasi tidak menghasilkan objek baru (mesh skinned tidak didukung).');
        var copy = objects()[after - 1];
        return ok('Duplikat dibuat: ' + (copy ? copy.name : '?'), { name: copy && copy.name });
    });

    tool('scene.clear', {
        title: 'Scene baru', group: 'scene',
        description: 'Menghapus semua objek dari scene.',
        inputSchema: { type: 'object', properties: { confirm: { type: 'boolean' } } }
    }, function (a) {
        if (a.confirm !== true) return fail('Butuh konfirmasi: kirim { "confirm": true }.');
        snapshot();
        var arr = objects().slice();
        arr.forEach(function (e) { try { e.destroy(); } catch (err) {} });
        if (window.S) { window.S.objects = []; window.S.selected = null; }
        if (typeof window.updateTree === 'function') window.updateTree();
        if (typeof window.clearSelection === 'function') window.clearSelection();
        return ok('Scene dikosongkan.');
    });

    /* --- Transform --------------------------------------------------- */

    tool('transform.set', {
        title: 'Atur transform', group: 'transform',
        description: 'Mengatur posisi (x,y,z), rotasi derajat (rx,ry,rz), dan skala objek terpilih. Semua argumen opsional.',
        inputSchema: {
            type: 'object',
            properties: {
                x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
                rx: { type: 'number' }, ry: { type: 'number' }, rz: { type: 'number' },
                scale: { type: 'number' }
            }
        }
    }, function (a) {
        var r = requireSelection();
        if (r.error) return fail(r.error);
        var e = r.entity;
        var p = e.getPosition().clone();
        var rot = e.getEulerAngles().clone();
        var s = e.getLocalScale().clone();
        if (a.x !== undefined) p.x = num(a.x, p.x);
        if (a.y !== undefined) p.y = num(a.y, p.y);
        if (a.z !== undefined) p.z = num(a.z, p.z);
        if (a.rx !== undefined) rot.x = num(a.rx, rot.x);
        if (a.ry !== undefined) rot.y = num(a.ry, rot.y);
        if (a.rz !== undefined) rot.z = num(a.rz, rot.z);
        if (a.scale !== undefined) { var k = num(a.scale, 1); s.set(k, k, k); }
        e.setPosition(p);
        e.setEulerAngles(rot);
        e.setLocalScale(s);
        if (typeof window.updateTransformInputs === 'function') {
            try { window.updateTransformInputs(e); } catch (err) {}
        }
        return ok('Transform "' + e.name + '" diperbarui.', {
            pos: [p.x, p.y, p.z], rot: [rot.x, rot.y, rot.z], scale: [s.x, s.y, s.z]
        });
    });

    tool('transform.nudge', {
        title: 'Geser objek', group: 'transform',
        description: 'Menggeser objek terpilih sebesar dx/dy/dz.',
        inputSchema: {
            type: 'object',
            properties: { dx: { type: 'number' }, dy: { type: 'number' }, dz: { type: 'number' } }
        }
    }, function (a) {
        var r = requireSelection();
        if (r.error) return fail(r.error);
        var p = r.entity.getPosition().clone();
        p.x += num(a.dx, 0); p.y += num(a.dy, 0); p.z += num(a.dz, 0);
        r.entity.setPosition(p);
        return ok('Digeser ke (' + p.x.toFixed(2) + ', ' + p.y.toFixed(2) + ', ' + p.z.toFixed(2) + ')');
    });

    tool('transform.reset', {
        title: 'Reset transform', group: 'transform',
        description: 'Mengembalikan posisi/rotasi/skala objek ke kondisi dasar.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var r = requireSelection();
        if (r.error) return fail(r.error);
        var e = r.entity;
        e.setPosition(0, 0, 0);
        e.setEulerAngles(0, 0, 0);
        if (e._baseScale && e._baseScale.clone) e.setLocalScale(e._baseScale.clone());
        else e.setLocalScale(1, 1, 1);
        return ok('Transform "' + e.name + '" direset.');
    });

    /* --- Material ---------------------------------------------------- */

    tool('material.set', {
        title: 'Atur material', group: 'material',
        description: 'Mengubah warna (#rrggbb atau nama), gloss 0..1, metalness 0..1, dan skala tekstur objek terpilih.',
        inputSchema: {
            type: 'object',
            properties: {
                color: { type: 'string' }, gloss: { type: 'number' }, metal: { type: 'number' }, texScale: { type: 'number' }
            }
        }
    }, function (a) {
        var r = requireSelection();
        if (r.error) return fail(r.error);
        var e = r.entity;
        if (!e.render || !e.render.material) return fail('Objek ini tidak punya material.');
        var m = e.render.material;
        if (a.color) {
            var hex = String(a.color).trim();
            var named = { merah: '#e04b5a', biru: '#4b7be0', hijau: '#3fbf7f', kuning: '#e8c15a', ungu: '#8c73d9', hitam: '#1b1e26', putih: '#f0f3fa', pink: '#e87ab0', oranye: '#e88a3c' };
            if (named[hex.toLowerCase()]) hex = named[hex.toLowerCase()];
            var v = window.rgbToHex ? null : null;
            var rgb = /^#?([0-9a-f]{6})$/i.exec(hex);
            if (rgb) {
                var intv = parseInt(rgb[1], 16);
                m.diffuse = new pc.Color(((intv >> 16) & 255) / 255, ((intv >> 8) & 255) / 255, (intv & 255) / 255);
            } else if (window.pc && m.diffuse) {
                var c = new pc.Color(); c.fromString ? c.fromString(hex) : null; m.diffuse = c;
            }
        }
        if (a.gloss !== undefined) m.gloss = clamp(num(a.gloss, 0.5), 0, 1);
        if (a.metal !== undefined) m.metalness = clamp(num(a.metal, 0), 0, 1);
        if (a.texScale !== undefined && m.diffuseMap) {
            try { m.diffuseMapTiling = new pc.Vec2(num(a.texScale, 1), num(a.texScale, 1)); } catch (err) {}
        }
        if (typeof m.update === 'function') m.update();
        var col = m.diffuse ? (window.rgbToHex ? window.rgbToHex(m.diffuse.r, m.diffuse.g, m.diffuse.b) : '') : '';
        return ok('Material diperbarui' + (col ? ' → ' + col : '') + '.', { color: col, gloss: m.gloss, metal: m.metalness });
    });

    /* --- Kamera ------------------------------------------------------ */

    tool('camera.focus', {
        title: 'Fokus kamera', group: 'camera',
        description: 'Memusatkan kamera ke objek terpilih.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        if (typeof window.focusCamera === 'function') { window.focusCamera(); return ok('Kamera difokuskan.'); }
        var btn = document.getElementById('focusBtn');
        if (!btn) return fail('Kontrol fokus kamera tidak ditemukan.');
        btn.click();
        return ok('Kamera difokuskan.');
    });

    /* --- Avatar ------------------------------------------------------ */

    tool('avatar.create', {
        title: 'Buat avatar dasar', group: 'avatar',
        description: 'Membuat karakter dasar lengkap (kepala, mata, badan, lengan, kaki) + 6 shape wajah prosedural.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        if (typeof window.createQuickAvatar !== 'function') return fail('createQuickAvatar() tidak tersedia.');
        window.createQuickAvatar();
        snapshot();
        return ok('Avatar dasar dibuat.');
    });

    tool('avatar.expression', {
        title: 'Ekspresi wajah', group: 'avatar',
        description: 'Menerapkan ekspresi: neutral|happy|angry|sad|surprised|blink. intensity 0..1.',
        inputSchema: {
            type: 'object',
            properties: {
                preset: { type: 'string', enum: ['neutral', 'happy', 'angry', 'sad', 'surprised', 'blink', 'smile', 'wink'] },
                intensity: { type: 'number' }
            },
            required: ['preset']
        }
    }, function (a) {
        if (typeof window.applyExpression !== 'function') return fail('applyExpression() tidak tersedia.');
        var res = window.applyExpression(a.preset, a.intensity === undefined ? 1 : a.intensity);
        return ok(res && res.message ? res.message : ('Ekspresi: ' + a.preset), res);
    });

    /* --- Morph ------------------------------------------------------- */

    tool('morph.scan', {
        title: 'Pindai morph', group: 'morph', readOnly: true,
        description: 'Memindai blendshape/morph target pada objek terpilih.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var r = requireSelection();
        if (r.error) return fail(r.error);
        var M = window.VtfMorphStudio;
        if (!M) return fail('Morph Lab tidak tersedia.');
        var slots = M.scan ? M.scan(r.entity) : M.getSlots(r.entity);
        var list = (slots || []).map(function (s, i) { return { i: i, name: s.name || ('shape' + i), weight: s.weight || 0 }; });
        return ok(list.length ? list.length + ' morph ditemukan.' : 'Tidak ada morph target.', { shapes: list });
    });

    tool('morph.set', {
        title: 'Atur bobot morph', group: 'morph',
        description: 'Mengatur bobot satu shape berdasarkan nama atau indeks.',
        inputSchema: {
            type: 'object',
            properties: { name: { type: 'string' }, index: { type: 'number' }, weight: { type: 'number' } },
            required: ['weight']
        }
    }, function (a) {
        var r = requireSelection();
        if (r.error) return fail(r.error);
        var M = window.VtfMorphStudio;
        if (!M) return fail('Morph Lab tidak tersedia.');
        var slots = M.getSlots(r.entity) || [];
        var idx = a.index;
        if (idx === undefined && a.name) {
            for (var i = 0; i < slots.length; i++) {
                if (String(slots[i].name).toLowerCase().indexOf(String(a.name).toLowerCase()) !== -1) { idx = i; break; }
            }
        }
        if (idx === undefined || idx < 0 || idx >= slots.length) return fail('Shape tidak ditemukan.');
        M.setWeight(r.entity, idx, clamp(num(a.weight, 0), 0, 1));
        if (M.refreshUi) M.refreshUi(r.entity);
        return ok('Bobot "' + slots[idx].name + '" = ' + clamp(num(a.weight, 0), 0, 1));
    });

    tool('morph.face_shapes', {
        title: 'Buat shape wajah', group: 'morph',
        description: 'Membuat 6 shape wajah prosedural (Blink L/R, Mouth A, Smile, Brow Up, Squint) tanpa blendshape dari file.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var r = requireSelection();
        var head = r.entity || findEntity('Kepala') || findEntity('head');
        if (!head) return fail('Pilih mesh kepala dulu.');
        var M = window.VtfMorphStudio;
        if (!M || !M.generateFaceShapes) return fail('generateFaceShapes() tidak tersedia.');
        var n = M.generateFaceShapes(head);
        return ok('Shape wajah dibuat: ' + (n && n.count !== undefined ? n.count : n) + '', { result: n });
    });

    tool('morph.bake', {
        title: 'Bekukan morph', group: 'morph',
        description: 'Mengekstrak deformasi morph aktif menjadi objek mesh statis baru.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var r = requireSelection();
        if (r.error) return fail(r.error);
        var M = window.VtfMorphStudio;
        if (!M || !M.bakeToEntity) return fail('bakeToEntity() tidak tersedia.');
        var out = M.bakeToEntity(r.entity);
        return ok('Morph dibekukan.', { result: out && out.name });
    });

    /* --- Animasi ----------------------------------------------------- */

    tool('anim.procedural', {
        title: 'Animasi prosedural', group: 'anim',
        description: 'Menyalakan/mematikan animasi prosedural: spin|pulse|wobble|autoBlink|breathing.',
        inputSchema: {
            type: 'object',
            properties: {
                kind: { type: 'string', enum: ['spin', 'pulse', 'wobble', 'autoBlink', 'breathing'] },
                on: { type: 'boolean' }
            },
            required: ['kind']
        }
    }, function (a) {
        var fn = typeof window.toggleProcedural === 'function' ? window.toggleProcedural : null;
        if (fn) {
            var res = fn(a.kind, a.on);
            return ok((res && res.message) || ('Animasi ' + a.kind + ' diperbarui.'), res);
        }
        var btn = document.getElementById('anim' + a.kind.charAt(0).toUpperCase() + a.kind.slice(1));
        if (btn) { btn.click(); return ok('Animasi ' + a.kind + ' di-toggle.'); }
        return fail('Kontrol animasi "' + a.kind + '" tidak ditemukan.');
    });

    tool('anim.clip', {
        title: 'Kontrol clip', group: 'anim',
        description: 'Memutar/menjeda/menghentikan clip animasi pada objek terpilih: play|pause|stop.',
        inputSchema: {
            type: 'object',
            properties: { action: { type: 'string', enum: ['play', 'pause', 'stop'] } },
            required: ['action']
        }
    }, function (a) {
        var id = { play: 'animPlay', pause: 'animPause', stop: 'animStop' }[a.action];
        var el = id && document.getElementById(id);
        if (!el) return fail('Kontrol clip tidak ditemukan.');
        el.click();
        return ok('Clip: ' + a.action);
    });

    /* --- Editing ----------------------------------------------------- */

    tool('edit.mode', {
        title: 'Mode editing', group: 'edit',
        description: 'Mengganti mode editing: object|vertex|bone.',
        inputSchema: {
            type: 'object',
            properties: { mode: { type: 'string', enum: ['object', 'vertex', 'bone'] } },
            required: ['mode']
        }
    }, function (a) {
        if (typeof window.setMode !== 'function') return fail('setMode() tidak tersedia.');
        var res = window.setMode(a.mode);
        return ok((res && res.message) || ('Mode: ' + a.mode), { mode: a.mode });
    });

    tool('edit.smooth', {
        title: 'Haluskan mesh', group: 'edit',
        description: 'Menjalankan smoothing Laplacian pada objek terpilih.',
        inputSchema: { type: 'object', properties: { iterations: { type: 'number' } } }
    }, function () {
        var el = document.getElementById('smooth');
        if (!el) return fail('Tombol smooth tidak ada.');
        el.click();
        return ok('Smoothing dijalankan.');
    });

    tool('edit.split', {
        title: 'Pisah mesh', group: 'edit',
        description: 'Memisahkan mesh berdasarkan connected component atau material.',
        inputSchema: {
            type: 'object',
            properties: { by: { type: 'string', enum: ['connected', 'material'] } },
            required: ['by']
        }
    }, function (a) {
        var el = document.getElementById(a.by === 'material' ? 'splitMaterial' : 'splitConnected');
        if (!el) return fail('Tombol split tidak ada.');
        el.click();
        return ok('Split dijalankan (' + a.by + ').');
    });

    /* --- Export & simpan --------------------------------------------- */

    tool('export.obj', {
        title: 'Ekspor OBJ', group: 'export',
        description: 'Mengekspor objek terpilih ke berkas .obj.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        if (typeof window.exportOBJ !== 'function') return fail('exportOBJ() tidak tersedia.');
        window.exportOBJ();
        return ok('Ekspor OBJ dimulai.');
    });

    tool('export.glb', {
        title: 'Ekspor GLB', group: 'export',
        description: 'Mengekspor scene ke GLB statis.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var fn = window.exportVRM || window.exportGLB;
        if (typeof fn !== 'function') return fail('Fungsi ekspor GLB tidak tersedia.');
        fn();
        return ok('Ekspor GLB dimulai.');
    });

    tool('export.png', {
        title: 'Screenshot viewport', group: 'export',
        description: 'Menyimpan tangkapan viewport sebagai PNG.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        if (typeof window.takeScreenshot !== 'function') return fail('takeScreenshot() tidak tersedia.');
        window.takeScreenshot();
        return ok('Screenshot disimpan.');
    });

    tool('scene.save', {
        title: 'Simpan scene', group: 'export',
        description: 'Menyimpan scene ke berkas .vforge.json.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        if (typeof window.triggerSaveScene !== 'function') return fail('triggerSaveScene() tidak tersedia.');
        window.triggerSaveScene();
        return ok('Scene disimpan.');
    });

    tool('history.undo', {
        title: 'Undo', group: 'history',
        description: 'Membatalkan aksi terakhir.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var b = document.getElementById('btnUndo');
        if (!b) return fail('Tombol undo tidak ada.');
        b.click(); return ok('Undo.');
    });

    tool('history.redo', {
        title: 'Redo', group: 'history',
        description: 'Mengulang aksi yang dibatalkan.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var b = document.getElementById('btnRedo');
        if (!b) return fail('Tombol redo tidak ada.');
        b.click(); return ok('Redo.');
    });

    /* --- Project ----------------------------------------------------- */

    tool('project.health', {
        title: 'Cek kesehatan proyek', group: 'project', readOnly: true,
        description: 'Menghitung objek, vertex, material, objek tanpa material, dan memberi saran.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var list = objects();
        var verts = 0, noMat = 0, skinned = 0, mats = 0;
        list.forEach(function (e) {
            try {
                if (e.render && e.render.mesh) verts += e.render.mesh.numVertices || 0;
                if (e.render && !e.render.material) noMat++;
                if (e.render && e.render.material) mats++;
                if (e.render && e.render.meshInstances && e.render.meshInstances[0] && e.render.meshInstances[0].skinInstance) skinned++;
            } catch (err) {}
        });
        var warn = [];
        if (!list.length) warn.push('Scene kosong — coba "buat avatar dasar".');
        if (noMat) warn.push(noMat + ' objek tanpa material.');
        if (verts > 200000) warn.push('Vertex tinggi (' + verts + ') — pertimbangkan split.');
        var data = { objects: list.length, vertices: verts, materials: mats, missingMaterial: noMat, skinned: skinned, warnings: warn };
        var text = 'Objek: ' + list.length + ' · Vertex: ' + verts + ' · Material: ' + mats +
            (skinned ? ' · Skinned: ' + skinned : '') + (warn.length ? '\n⚠ ' + warn.join('\n⚠ ') : '\n✓ Tidak ada masalah terdeteksi.');
        return ok(text, data);
    });

    tool('ui.panel', {
        title: 'Buka panel', group: 'ui',
        description: 'Membuka/menutup panel: left|right|chat|palette|debug.',
        inputSchema: {
            type: 'object',
            properties: { panel: { type: 'string', enum: ['left', 'right', 'chat', 'palette', 'debug'] }, open: { type: 'boolean' } }
        }
    }, function (a) {
        var p = a.panel;
        if (p === 'chat') {
            if (window.VtfChat) { a.open === false ? window.VtfChat.close() : window.VtfChat.open(); return ok('Chat AI dibuka.'); }
            return fail('Chat belum siap.');
        }
        if (p === 'palette') {
            if (window.VtfPalette) { window.VtfPalette.open(); return ok('Command palette dibuka.'); }
            return fail('Palette belum siap.');
        }
        var btn = document.getElementById(p === 'left' ? 'parts' : p === 'right' ? 'inspector' : 'btnDebug');
        if (!btn) return fail('Panel tidak ditemukan.');
        btn.click();
        return ok('Panel ' + p + ' di-toggle.');
    });

    tool('ai.models', {
        title: 'AI lokal (Rust)', group: 'ai',
        description: 'Membuka pengaturan model AI lokal: impor .gguf, anggaran RAM, n_gpu_layers, uji generasi.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        if (!window.VtfAiModels) return fail('Panel AI lokal belum dimuat.');
        window.VtfAiModels.open();
        var nativeReady = !!(window.VtfLlm && window.VtfLlm.available());
        return nativeReady
            ? ok('Pengaturan AI lokal dibuka.', { native: true })
            : ok('Panel AI lokal dibuka dalam mode pratinjau (butuh aplikasi Android).', { native: false });
    });

    // Palette sebagai tool MCP: agen/AI lokal bisa membuka menu perintah dan
    // bahkan menjalankannya tanpa menyentuh DOM.
    tool('palette.run', {
        title: 'Menu perintah', group: 'ui',
        description: 'Membuka Command Palette (Ctrl+K). Isi "query" untuk mencari aksi, ' +
            '"execute": true untuk langsung menjalankannya. Juga bisa dipakai untuk ' +
            'menjalankan aksi berdasarkan nama, mis. "avatar".',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Kata kunci aksi, mis. "avatar" atau "ekspor obj".' },
                execute: { type: 'boolean', description: 'true = jalankan aksi pertama yang cocok.' }
            }
        }
    }, function (a) {
        if (!window.VtfPalette) return fail('Command Palette belum siap.');
        var q = typeof a.query === 'string' ? a.query : '';
        if (a.execute) {
            var ran = window.VtfPalette.run(q);
            if (!ran) return fail('Tidak ada aksi yang cocok dengan "' + q + '".');
            return ok('Aksi dijalankan: ' + ran, { ran: ran });
        }
        window.VtfPalette.open(q);
        var count = window.VtfPalette.list().length;
        return ok('Menu perintah dibuka (' + count + ' aksi tersedia)' + (q ? ' · filter: ' + q : '') + '.', { opened: true, count: count });
    });

    /* --- Fitur VTuber 2.1 (stage, VMC, mixer, lip-sync, gestur) -------- */

    tool('stage.build', {
        title: 'Bangun panggung', group: 'stage',
        description: 'Membuat panggung siap pakai: studio | void | room | concert. ' +
            'Objek diberi tag "stage" agar bisa dihapus lewat stage.clear.',
        inputSchema: {
            type: 'object',
            properties: { preset: { type: 'string' }, replace: { type: 'boolean' } },
            required: ['preset']
        }
    }, function (a) {
        if (typeof window.addObj !== 'function') return fail('addObj() tidak tersedia.');
        var presets = window.VtfStage && window.VtfStage.PRESETS;
        if (!presets) return fail('Stage Builder belum dimuat.');
        var preset = presets[a.preset];
        if (!preset) return fail('Preset tidak dikenal: ' + a.preset + ' (studio|void|room|concert)');
        if (a.replace !== false && typeof window.VtfStage.clear === 'function') {
            // bersihkan lewat engine (objek stage dari sesi sebelumnya)
            try { if (window.VtfEngine) window.VtfStage.clear(window.VtfEngine); } catch (e) {}
        }
        var made = [];
        var skipped = [];
        preset.build().forEach(function (spec) {
            var kind = spec.kind;
            var okKinds = { box: 1, sphere: 1, capsule: 1, cylinder: 1, plane: 1 };
            if (!okKinds[kind]) { skipped.push(spec.name); return; }
            var e = window.addObj(kind, spec.name);
            if (!e) { skipped.push(spec.name); return; }
            if (spec.position) e.setPosition(spec.position[0], spec.position[1], spec.position[2]);
            if (spec.rotation) e.setEulerAngles(spec.rotation[0], spec.rotation[1], spec.rotation[2]);
            if (spec.scale) e.setLocalScale(spec.scale[0], spec.scale[1], spec.scale[2]);
            if (spec.color && e.render && e.render.material && window.pc) {
                try {
                    e.render.material.diffuse = new pc.Color(spec.color[0], spec.color[1], spec.color[2]);
                    e.render.material.update();
                } catch (err) {}
            }
            e.__vtfStage = true;
            made.push(e.name);
        });
        snapshot();
        if (typeof window.updateTree === 'function') window.updateTree();
        return ok(made.length + ' objek panggung dibuat' + (skipped.length ? ' (' + skipped.length + ' dilewati: bentuk belum didukung)' : '') + '.',
            { made: made, skipped: skipped });
    });

    tool('vmc.control', {
        title: 'VMC Protocol', group: 'stream',
        description: 'Mengaktifkan/mematikan pengiriman pose ke VSeeFace/Unity lewat VMC (UDP 39539).',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['start', 'stop', 'status'] },
                host: { type: 'string' }, port: { type: 'number' }
            }
        }
    }, function (a) {
        if (!window.VtfVmc) return fail('Modul VMC belum dimuat.');
        var action = a.action || 'start';
        if (action === 'status') {
            return ok(vmcState.running ? 'VMC aktif → ' + vmcState.host + ':' + vmcState.port : 'VMC tidak aktif.', vmcState);
        }
        if (action === 'stop') {
            if (vmcSender) vmcSender.stop();
            vmcState = { running: false };
            return ok('VMC dihentikan.');
        }
        if (!window.VtfEngine) return fail('Engine belum siap.');
        if (!vmcSender) vmcSender = window.VtfVmc.create({ engine: window.VtfEngine });
        var res = vmcSender.start({ host: a.host, port: a.port });
        vmcState = res.ok
            ? { running: true, mode: res.mode, host: res.host, port: res.port }
            : { running: false, error: res.error };
        return res.ok ? ok('VMC aktif (' + res.mode + ') → ' + res.host + ':' + res.port, vmcState)
            : fail(res.error);
    });

    tool('mixer.control', {
        title: 'Mixer animasi', group: 'anim',
        description: 'Memutar layer prosedural (idle | breath | sway) pada node, atau stop/list.',
        inputSchema: {
            type: 'object',
            properties: { action: { type: 'string' }, clip: { type: 'string' }, target: { type: 'string' } }
        }
    }, function (a) {
        if (!window.VtfEngine || !window.VtfAnimation) return fail('Mixer belum dimuat.');
        if (!actionMixer) actionMixer = window.VtfAnimation.createMixer(window.VtfEngine);
        var action = (a.action || 'list').toLowerCase();
        if (action === 'list') return ok('Layer: ' + Object.keys(actionMixer.procedural || {}).join(', ') || 'belum ada layer.');
        if (action === 'stop') { actionMixer.stopAll(); if (actionMixer.procedural) actionMixer.procedural = {}; return ok('Mixer dihentikan.'); }
        var target = a.target || (window.VtfEngine.scene.list()[0] && window.VtfEngine.scene.list()[0].name);
        if (!target) return fail('Scene kosong.');
        var clip = (a.clip || 'idle').toLowerCase();
        var layer = clip === 'sway' ? window.VtfAnimation.Mixer.proceduralSway(target, {})
            : window.VtfAnimation.Mixer.proceduralBreath(target, {});
        actionMixer.addProceduralLayer(clip, layer, 1);
        if (!mixerTimer) mixerTimer = setInterval(function () { actionMixer.update(1 / 30); }, 33);
        return ok('Layer "' + clip + '" aktif pada ' + target + '.');
    });

    tool('lipsync.speak', {
        title: 'Lip-sync', group: 'anim',
        description: 'Menggerakkan mulut avatar sesuai teks (viseme offline).',
        inputSchema: {
            type: 'object',
            properties: { text: { type: 'string' }, speed: { type: 'number' } },
            required: ['text']
        }
    }, function (a) {
        var LS = window.VtfLipSync;
        if (!LS) return fail('Modul lip-sync belum dimuat.');
        if (!lipSync) lipSync = LS.create({ engine: window.VtfEngine });
        var info = lipSync.speak(String(a.text || ''), { speed: a.speed || 1 });
        if (lipTimer) clearInterval(lipTimer);
        lipTimer = setInterval(function () {
            lipSync.update(1 / 30);
            var applied = lipSync.apply(window.VtfEngine);
            if (info.visemes === 0 || (lipSync.done() && lipSync.open < 0.01)) clearInterval(lipTimer);
            void applied;
        }, 33);
        return ok('Mengucapkan ' + info.visemes + ' viseme (~' + info.seconds + ' detik).', info);
    });

    tool('gesture.control', {
        title: 'Pengenal gestur', group: 'tracking',
        description: 'Menyalakan/mematikan pengenal gestur dari data FaceTracking (nod, wave, wink, dst).',
        inputSchema: { type: 'object', properties: { action: { type: 'string' } } }
    }, function (a) {
        if (!window.VtfGestures) return fail('Modul gestur belum dimuat.');
        var start = (a.action || 'start') !== 'stop';
        if (!gestureRec) gestureRec = window.VtfGestures.create({ cooldown: 900 });
        if (start) {
            if (!gestureRec.__wired) {
                gestureRec.on(function (ev) { window.vtfNotify('Gestur: ' + ev.name); });
                gestureRec.__wired = true;
            }
            if (!gestureTimer) {
                gestureTimer = setInterval(function () {
                    var f = window.FaceTracking && window.FaceTracking.lastFrame ? window.FaceTracking.lastFrame() : null;
                    if (f) gestureRec.push(f);
                }, 50);
            }
            return ok('Pengenal gestur aktif (' + window.VtfGestures.GESTURES.join(', ') + ').');
        }
        if (gestureTimer) { clearInterval(gestureTimer); gestureTimer = null; }
        return ok('Pengenal gestur dimatikan.');
    });

    tool('skills.list', {
        title: 'Daftar skill AI', group: 'ai', readOnly: true,
        description: 'Menampilkan 30+ skill NLU yang bisa dipanggil chat dan agen.',
        inputSchema: { type: 'object', properties: { group: { type: 'string' } } }
    }, function (a) {
        if (!window.VtfSkills) return fail('Skill Registry belum dimuat.');
        var d = window.VtfSkills.describe();
        var rows = (a.group ? window.VtfSkills.list(a.group) : d.skills);
        return ok(d.count + ' skill dalam ' + Object.keys(d.groups).length + ' grup.', {
            count: d.count, groups: d.groups, skills: rows
        });
    });

    tool('skills.run', {
        title: 'Jalankan skill', group: 'ai',
        description: 'Menjalankan skill berdasarkan id (lihat skills.list).',
        inputSchema: {
            type: 'object',
            properties: { id: { type: 'string' }, args: { type: 'object' } },
            required: ['id']
        }
    }, function (a) {
        if (!window.VtfSkills) return fail('Skill Registry belum dimuat.');
        var sk = window.VtfSkills.get(a.id);
        if (!sk) return fail('Skill tidak dikenal: ' + a.id);
        if (!sk.tool) {
            var meta = window.VtfSkills.plan(a.id);
            void meta;
        }
        // Jalankan sinkron lewat tool MCP yang dipetakan skill.
        if (!sk.tool) {
            var r0 = window.VtfSkills.SKILLS.filter(function (x) { return x.id === a.id; })[0];
            if (r0 && r0.run) {
                var out0 = r0.run(a.args || {}, {});
                return ok(out0.text || 'OK');
            }
            return fail('Skill ini tidak punya tool.');
        }
        var t = tools[sk.tool];
        if (!t) return fail('Tool "' + sk.tool + '" tidak tersedia di editor.');
        var res = t.handler(a.args || {});
        return res;
    });

    tool('skills.manager', {
        title: 'Skill Manager', group: 'ai',
        description: 'Membuka panel Skill Manager (cari, aktif/nonaktif, uji skill).',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        if (!window.VtfSkillManager) return fail('Skill Manager belum dimuat.');
        window.VtfSkillManager.open();
        return ok('Skill Manager dibuka.');
    });

    tool('mcp.import_manifest', {
        title: 'Impor tool MCP', group: 'mcp',
        description: 'Mengimpor manifest tool JSON. Setiap tool memakai "action" yang sudah ada di editor.',
        inputSchema: {
            type: 'object',
            properties: { manifest: { type: 'object' }, replace: { type: 'boolean' } }
        }
    }, function (a) {
        var res = importManifest(a.manifest, !!a.replace);
        if (res.error) return fail(res.error);
        return ok(res.count + ' tool diimpor: ' + res.names.join(', '), res);
    });

    // -------------------------------------------------- manifest importing

    var ACTION_MAP = {
        'scene.create': 'scene.create', 'scene.select': 'scene.select', 'scene.delete': 'scene.delete',
        'transform.set': 'transform.set', 'transform.nudge': 'transform.nudge', 'material.set': 'material.set',
        'camera.focus': 'camera.focus', 'avatar.expression': 'avatar.expression', 'anim.procedural': 'anim.procedural',
        'edit.mode': 'edit.mode', 'project.health': 'project.health', 'export.png': 'export.png',
        'stage.build': 'stage.build', 'vmc.control': 'vmc.control', 'mixer.control': 'mixer.control',
        'lipsync.speak': 'lipsync.speak', 'gesture.control': 'gesture.control',
        'skills.manager': 'skills.manager'
    };

    function importManifest(manifest, replace) {
        if (!manifest || typeof manifest !== 'object') return { error: 'Manifest kosong / bukan objek JSON.' };
        var incoming = manifest.tools || manifest;
        if (!Array.isArray(incoming)) return { error: 'Manifest harus berisi array "tools".' };
        if (replace) {
            Object.keys(tools).forEach(function (k) { if (tools[k].imported) delete tools[k]; });
        }
        var names = [];
        incoming.forEach(function (t) {
            if (!t || !t.name) return;
            var base = t.action || t.name;
            var target = tools[ACTION_MAP[base] || base];
            if (!target) return;
            var wrapped = {
                name: String(t.name).replace(/[^a-zA-Z0-9_.-]/g, '_'),
                title: t.title || t.name,
                description: t.description || target.description,
                group: 'import',
                inputSchema: t.inputSchema || target.inputSchema,
                handler: (function (tgt, preset, aliases) {
                    return function (args) {
                        var merged = {};
                        var k;
                        for (k in preset) merged[k] = preset[k];
                        for (k in (args || {})) merged[k] = args[k];
                        if (aliases) {
                            for (var ak in aliases) {
                                if (merged[ak] !== undefined && merged[aliases[ak]] === undefined) merged[aliases[ak]] = merged[ak];
                            }
                        }
                        return tgt.handler(merged);
                    };
                })(target, t.defaults || {}, t.aliases || {})
            };
            wrapped.imported = true;
            tools[wrapped.name] = wrapped;
            names.push(wrapped.name);
        });
        return { count: names.length, names: names, error: names.length ? null : 'Tidak ada tool yang cocok (periksa field "action").' };
    }

    /* --- Menu (🎛️ 18 fitur) ------------------------------------------- */

    /** Bungkus hasil `{ok,message,data}` dari modul UI jadi respons MCP. */
    async function M(modName, fnName, args) {
        var mod = window[modName];
        if (!mod || typeof mod[fnName] !== 'function') {
            return fail(modName + '.' + fnName + ' belum tersedia (buka di aplikasi).');
        }
        try {
            var r = await mod[fnName].apply(mod, args);
            if (!r) return fail('Tidak ada hasil dari ' + fnName + '.');
            if (r.ok === false) return fail(r.message + (r.hint ? ' — ' + r.hint : ''));
            return ok(r.message || 'Selesai', r.data);
        } catch (e) {
            return fail(fnName + ' gagal: ' + ((e && e.message) || e));
        }
    }

    function argsOf(a, keys) {
        return keys.map(function (k) { return a ? a[k] : undefined; });
    }

    var MENU = [
        ['project_manager', 'Project Manager', 'Simpan/muat/hapus/ekspor proyek scene.',
            ['list', 'save', 'load', 'delete', 'export'], ['name'],
            { action: { type: 'string', enum: ['list', 'save', 'load', 'delete', 'export'] }, name: { type: 'string' }, id: { type: 'string' } }],
        ['asset_library', 'Asset Library', 'Daftar & masukkan aset (primitif/material) ke scene.',
            ['assetList', 'assetInsert'], ['id'],
            { action: { type: 'string', enum: ['list', 'insert'] }, id: { type: 'string' }, name: { type: 'string' }, filter: { type: 'string' } }],
        ['preset_manager', 'Preset Manager', 'Simpan & terapkan preset transform/material.',
            ['presetList', 'presetSave', 'presetApply'], ['name'],
            { action: { type: 'string', enum: ['list', 'save', 'apply'] }, name: { type: 'string' } }],
        ['scene_templates', 'Scene Templates', 'Template scene siap pakai (studio/outdoor/void/neon).',
            ['templatesList', 'templateApply'], ['id'],
            { action: { type: 'string', enum: ['list', 'apply'] }, id: { type: 'string' } }],
        ['undo_timeline', 'Undo Timeline', 'Riwayat langkah & mundur beberapa langkah sekaligus.',
            ['timelineList', 'timelineRewind'], ['steps'],
            { action: { type: 'string', enum: ['list', 'rewind'] }, steps: { type: 'integer' } }],
        ['autosave', 'Auto-Save & Versioning', 'Auto-save berkala dengan 8 versi terakhir.',
            ['autosaveVersions', 'autosaveStart', 'autosaveStop', 'autosaveNow'], ['seconds'],
            { action: { type: 'string', enum: ['versions', 'start', 'stop', 'now', 'restore'] }, seconds: { type: 'integer' }, index: { type: 'integer' } }],
        ['import_export', 'Import/Export Wizard', 'Ekspor scene (JSON/OBJ) atau impor JSON tervalidasi.',
            ['exportWizard', 'importWizard'], ['format'],
            { action: { type: 'string', enum: ['export', 'import'] }, format: { type: 'string' }, name: { type: 'string' }, text: { type: 'string' } }],
        ['model_manager', 'Model Manager', 'Daftar model .gguf & pratinjau optimasi.',
            ['modelList', 'modelOptimize'], ['path'],
            { action: { type: 'string', enum: ['list', 'optimize'] }, path: { type: 'string' }, target_params: { type: 'integer' }, quant: { type: 'string' } }],
        ['tool_pack', 'Tool Pack Manager', 'Daftar & impor tool pack MCP (.vtfmcp.json).',
            ['toolpackList', 'toolpackImport'], ['json'],
            { action: { type: 'string', enum: ['list', 'import'] }, json: { type: 'string' } }],
        ['recording_studio', 'Recording Studio', 'Rekam kanvas ke WebM (MediaRecorder).',
            ['recordStart', 'recordStop'], [],
            { action: { type: 'string', enum: ['start', 'stop'] }, fps: { type: 'integer' } }],
        ['screenshot', 'Screenshot', 'Simpan tangkapan kanvas sebagai PNG.',
            ['screenshot'], [], {}],
        ['performance_dashboard', 'Performance Dashboard', 'FPS, objek, vertex, memori + grade 🟢🟡🔴.',
            ['perfSnapshot'], [], {}],
        ['theme', 'Theme & Accent', 'Ganti tema & warna aksen antarmuka.',
            ['themeList', 'themeApply'], ['id'],
            { action: { type: 'string', enum: ['list', 'apply'] }, id: { type: 'string' }, accent: { type: 'string' } }],
        ['shortcuts', 'Keyboard Shortcuts', 'Daftar & tambah pintasan keyboard.',
            ['shortcutsList', 'shortcutBind'], ['keys'],
            { action: { type: 'string', enum: ['list', 'bind'] }, keys: { type: 'string' }, target: { type: 'string' } }],
        ['about', 'About & Credits', 'Versi, engine, dan kredit.',
            ['about'], [], {}],
        ['help', 'Bantuan & Tutorial', 'Topik bantuan singkat.',
            ['helpTopics', 'helpShow'], ['topic'],
            { action: { type: 'string', enum: ['topics', 'show'] }, topic: { type: 'string' } }],
        ['backup', 'Backup & Restore', 'Bundel semua proyek/preset/tema/scene ke satu berkas.',
            ['backupCreate', 'backupRestore'], ['text'],
            { action: { type: 'string', enum: ['create', 'restore'] }, text: { type: 'string' } }],
        ['diagnostics', 'Diagnostics & Logs', 'Laporan lingkungan + log error terakhir.',
            ['diagnostics', 'diagnosticsExport'], [],
            { action: { type: 'string', enum: ['report', 'export'] } }]
    ];

    MENU.forEach(function (def) {
        var name = def[0], title = def[1], desc = def[2], fns = def[3], req = def[4], props = def[5];
        tool('menu.' + name, {
            title: title, group: 'menu',
            description: desc,
            inputSchema: { type: 'object', properties: props, required: req.length ? ['action'] : [] }
        }, async function (a) {
            var act = (a && a.action) || (fns.length === 1 ? 'run' : 'list');
            var map = {
                list: fns[0], save: 'projectSave', load: 'projectLoad', delete: 'projectDelete',
                export: 'exportWizard', insert: 'assetInsert', apply: 'templateApply',
                rewind: 'timelineRewind', versions: 'autosaveVersions', start: 'autosaveStart',
                stop: 'autosaveStop', now: 'autosaveNow', restore: 'autosaveRestore',
                import: 'importWizard', optimize: 'modelOptimize', bind: 'shortcutBind',
                topics: 'helpTopics', show: 'helpShow', create: 'backupCreate',
                report: 'diagnostics', run: fns[0]
            };
            var fn = map[act];
            // beberapa tool punya nama fungsi spesifik per aksi
            var special = {
                'preset_manager': { list: 'presetList', save: 'presetSave', apply: 'presetApply' },
                'asset_library': { list: 'assetList', insert: 'assetInsert' },
                'scene_templates': { list: 'templatesList', apply: 'templateApply' },
                'undo_timeline': { list: 'timelineList', rewind: 'timelineRewind' },
                'autosave': { versions: 'autosaveVersions', start: 'autosaveStart', stop: 'autosaveStop', now: 'autosaveNow', restore: 'autosaveRestore' },
                'import_export': { export: 'exportWizard', 'import': 'importWizard' },
                'model_manager': { list: 'modelList', optimize: 'modelOptimize' },
                'tool_pack': { list: 'toolpackList', 'import': 'toolpackImport' },
                'recording_studio': { start: 'recordStart', stop: 'recordStop' },
                'theme': { list: 'themeList', apply: 'themeApply' },
                'shortcuts': { list: 'shortcutsList', bind: 'shortcutBind' },
                'help': { topics: 'helpTopics', show: 'helpShow' },
                'backup': { create: 'backupCreate', restore: 'backupRestore' },
                'diagnostics': { report: 'diagnostics', export: 'diagnosticsExport' },
                'about': { run: 'about', list: 'about' },
                'screenshot': { run: 'screenshot', list: 'screenshot' },
                'performance_dashboard': { run: 'perfSnapshot', list: 'perfSnapshot' }
            };
            var table = special[name] || {};
            if (table[act]) fn = table[act];
            if (!fn) return fail('Aksi "' + act + '" tidak dikenal untuk ' + name);

            var call = {
                projectSave: ['name'], projectLoad: ['id'], projectDelete: ['id'], projectExport: ['id'],
                assetInsert: ['id', 'name'], assetList: ['filter'],
                presetSave: ['name', 'kind'], presetApply: ['name'],
                templateApply: ['id'], timelineRewind: ['steps'], autosaveStart: ['seconds'],
                autosaveRestore: ['index'], exportWizard: ['format', 'name'], importWizard: ['text'],
                modelOptimize: ['path', 'target_params', 'quant'], toolpackImport: ['json'],
                recordStart: ['fps'], themeApply: ['id', 'accent'], shortcutBind: ['keys', 'target'],
                helpShow: ['topic'], backupRestore: ['text']
            }[fn] || [];
            return M('VtfMenu', fn, argsOf(a, call));
        });
    });

    /* --- Inspector (🔍 18 fitur) -------------------------------------- */

    var INSPECT = [
        ['transform', 'Transform lengkap', 'Posisi/rotasi/skala (+world scale).',
            { action: { type: 'string', enum: ['get', 'set'] }, position: { type: 'object' }, rotation: { type: 'object' }, scale: { type: 'object' } }],
        ['material', 'Material lanjutan', 'Diffuse/specular/gloss/metal/opacity/emissive/cull.',
            { action: { type: 'string', enum: ['get', 'set'] }, diffuse: { type: 'string' }, emissive: { type: 'string' }, gloss: { type: 'number' }, metalness: { type: 'number' }, opacity: { type: 'number' } }],
        ['mesh', 'Mesh info', 'Vertex/triangle/AABB/primitive/skin.',
            {}],
        ['modifier', 'Modifier stack', 'Tumpukan modifier non-destruktif (mirror/spin/offset/jitter).',
            { action: { type: 'string', enum: ['get', 'add', 'remove', 'apply'] }, kind: { type: 'string' }, index: { type: 'integer' }, params: { type: 'object' } }],
        ['constraint', 'Constraint & parent', 'Ubah induk objek sambil mempertahankan posisi dunia.',
            { parent: { type: 'string' }, child: { type: 'string' }, keep_world: { type: 'boolean' } }],
        ['bone', 'Bone inspector', 'Daftar bone pada skinned mesh.',
            {}],
        ['morph', 'Morph & expression', 'Baca/tulis blendshape sederhana (blink, mouth, brow).',
            { action: { type: 'string', enum: ['get', 'set'] }, name: { type: 'string' }, value: { type: 'number' } }],
        ['animation', 'Animation inspector', 'Klip & state animasi objek.',
            {}],
        ['physics', 'Physics inspector', 'Parameter spring bone.',
            { action: { type: 'string', enum: ['get', 'set'] }, stiffness: { type: 'number' }, damping: { type: 'number' }, gravity: { type: 'number' }, length: { type: 'number' } }],
        ['tags', 'Tag & layer', 'Tag dan layer render objek.',
            { action: { type: 'string', enum: ['get', 'set'] }, tags: { type: 'string' }, layer: { type: 'integer' } }],
        ['metadata', 'Metadata', 'Key/value kustom pada objek.',
            { action: { type: 'string', enum: ['get', 'set'] }, key: { type: 'string' }, value: { type: 'string' } }],
        ['batch', 'Batch inspector', 'Ringkasan banyak objek sekaligus.',
            { names: { type: 'array' } }],
        ['measure', 'Measure & ruler', 'Jarak antar objek/posisi.',
            { to: { type: 'string' } }],
        ['lod', 'LOD Manager', 'Konfigurasi level of detail.',
            { action: { type: 'string', enum: ['get', 'set'] }, levels: { type: 'array' } }],
        ['collision', 'Collision & hitbox', 'Ukuran hitbox kustom + AABB otomatis.',
            { action: { type: 'string', enum: ['get', 'set'] }, size: { type: 'object' } }],
        ['light', 'Light inspector', 'Tipe/warna/intensitas/range/shadow.',
            { action: { type: 'string', enum: ['get', 'set'] }, color: { type: 'string' }, intensity: { type: 'number' }, range: { type: 'number' }, castShadows: { type: 'boolean' } }],
        ['camera', 'Camera inspector', 'FOV/clip/posisi kamera.',
            { action: { type: 'string', enum: ['get', 'set'] }, fov: { type: 'number' }, nearClip: { type: 'number' }, farClip: { type: 'number' }, position: { type: 'object' } }],
        ['validator', 'Validator + auto-fix', 'Cari & perbaiki nama duplikat, skala nol, NaN, material hilang.',
            { action: { type: 'string', enum: ['check', 'fix'] } }]
    ];

    INSPECT.forEach(function (def) {
        var name = def[0], title = def[1], desc = def[2], props = def[3];
        tool('inspector.' + name, {
            title: title, group: 'inspector',
            description: desc,
            inputSchema: { type: 'object', properties: props, required: [] }
        }, async function (a) {
            var act = (a && a.action) || 'get';
            var I = window.VtfInspector;
            if (!I) return fail('Inspector belum dimuat.');
            var ent = (window.S && window.S.selected) || null;
            switch (name) {
                case 'transform':
                    return M('VtfInspector', act === 'set' ? 'transformSet' : 'transformGet', act === 'set' ? [ent, a] : [ent]);
                case 'material':
                    if (act === 'get') return M('VtfInspector', 'materialGet', [ent]);
                    return M('VtfInspector', 'materialPatch', [ent, a]);
                case 'mesh': return M('VtfInspector', 'meshInfo', [ent]);
                case 'modifier':
                    if (act === 'add') return M('VtfInspector', 'stackAdd', [ent, a.kind, a.params]);
                    if (act === 'remove') return M('VtfInspector', 'stackRemove', [ent, a.index]);
                    if (act === 'apply') return M('VtfInspector', 'stackApply', [ent]);
                    return M('VtfInspector', 'stackGet', [ent]);
                case 'constraint': return M('VtfInspector', 'parentSet', [a.child, a.parent, a.keep_world !== false]);
                case 'bone': return M('VtfInspector', 'bones', [ent]);
                case 'morph':
                    if (act === 'set') return M('VtfInspector', 'morphSet', [ent, a.name, a.value]);
                    return M('VtfInspector', 'morphGet', [ent]);
                case 'animation': return M('VtfInspector', 'animInfo', [ent]);
                case 'physics':
                    if (act === 'set') return M('VtfInspector', 'physicsSet', [ent, a]);
                    return M('VtfInspector', 'physicsGet', [ent]);
                case 'tags':
                    if (act === 'set') return M('VtfInspector', 'tagsSet', [ent, a.tags, a.layer]);
                    return M('VtfInspector', 'tagsGet', [ent]);
                case 'metadata':
                    if (act === 'set') return M('VtfInspector', 'metaSet', [ent, a.key, a.value]);
                    return M('VtfInspector', 'metaGet', [ent]);
                case 'batch': return M('VtfInspector', 'batchInfo', [a.names]);
                case 'measure': return M('VtfInspector', 'measure', [null, a.to]);
                case 'lod':
                    if (act === 'set') return M('VtfInspector', 'lodSet', [ent, a.levels]);
                    return M('VtfInspector', 'lodGet', [ent]);
                case 'collision':
                    if (act === 'set') return M('VtfInspector', 'hitboxSet', [ent, a.size]);
                    return M('VtfInspector', 'hitboxGet', [ent]);
                case 'light':
                    if (act === 'set') return M('VtfInspector', 'lightSet', [ent, a]);
                    return M('VtfInspector', 'lightGet', [ent]);
                case 'camera':
                    if (act === 'set') return M('VtfInspector', 'cameraSet', [a]);
                    return M('VtfInspector', 'cameraGet', []);
                case 'validator': return M('VtfInspector', 'validateAll', [act === 'fix']);
                default: return fail('Inspector tidak dikenal: ' + name);
            }
        });
    });

    /* --- LLM / Model Optimizer (🎚️) ---------------------------------- */

    /** Panggil native LLM lewat modul optimizer (satu jalur, satu map pending). */
    function llmNative(body) {
        var opt = window.VtfModelOptimizer;
        if (!opt || typeof opt.call !== 'function') {
            return Promise.resolve({ ok: false, error: 'Model Optimizer belum dimuat', hint: 'buka aplikasi Android' });
        }
        return opt.call(body);
    }

    function optDir(a) {
        if (a && a.dir) return a.dir;
        try {
            var j = JSON.parse(window.VtfLocalLlm.optimizedDir());
            if (j && j.dir) return j.dir;
        } catch (e) {}
        return '';
    }

    tool('llm.optimize_model', {
        title: 'Optimalkan model GGUF', group: 'ai',
        description: 'Memangkas layer dan/atau re-kuantisasi model GGUF menjadi varian lebih kecil (target 0.1B–asli). Model asli tidak diubah. Butuh aplikasi Android.',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'path model .gguf sumber' },
                target_params: { type: 'integer', description: 'target parameter (mis. 300000000). 0 = tanpa pruning' },
                quant: { type: 'string', enum: ['KEEP', 'Q8_0', 'Q4_0'], description: 'kuantisasi target yang bisa dibuat di perangkat' },
                min_layers: { type: 'integer', description: 'layer minimal yang disisakan (default 4)' },
                apply: { type: 'boolean', description: 'false = pratinjau saja (default false)' },
                dir: { type: 'string', description: 'folder tujuan (default filesDir/llm/optimized)' }
            },
            required: ['path']
        }
    }, async function (a) {
        if (!a.path) return fail('path model wajib diisi.');
        var body = {
            op: a.apply ? 'optimize_model' : 'optimize_plan',
            path: a.path,
            out_dir: optDir(a),
            quant: a.quant || 'KEEP',
            target_params: Math.max(0, Number(a.target_params) || 0),
            min_layers: Math.max(1, Number(a.min_layers) || 4)
        };
        var r = await llmNative(body);
        if (!r || r.ok === false) return fail((r && r.error) || 'optimasi gagal');
        if (a.apply) {
            return ok('Varian dibuat: ' + r.name + ' (' + r.mb + ' MB)', r);
        }
        var lines = [
            'Layer ' + r.layers_keep + '/' + r.layers_total,
            'Parameter ' + (r.params_total / 1e9).toFixed(2) + 'B → ' + (r.params_estimate / 1e9).toFixed(2) + 'B',
            'Perkiraan ' + r.est_mb + ' MB',
            'Nama: ' + r.out_name
        ].concat((r.warnings || []).map(function (w) { return '⚠ ' + w; }));
        return ok(lines.join('\n'), r);
    });

    tool('llm.list_variants', {
        title: 'Daftar varian model', group: 'ai', readOnly: true,
        description: 'Menampilkan varian hasil optimasi di filesDir/llm/optimized.',
        inputSchema: { type: 'object', properties: { dir: { type: 'string' } } }
    }, async function (a) {
        var dir = optDir(a);
        if (!dir) return fail('Folder varian tidak tersedia (bukan aplikasi Android).');
        var r = await llmNative({ op: 'list_variants', dir: dir });
        if (!r || r.ok === false) return fail((r && r.error) || 'gagal membaca daftar');
        var text = r.items.length
            ? r.items.map(function (it) { return '- ' + it.name + ' (' + it.mb + ' MB)'; }).join('\n')
            : 'Belum ada varian.';
        return ok(text, r);
    });

    tool('llm.delete_variant', {
        title: 'Hapus varian model', group: 'ai',
        description: 'Menghapus satu varian hasil optimasi (tidak pernah menyentuh model asli).',
        inputSchema: {
            type: 'object',
            properties: { name: { type: 'string' }, dir: { type: 'string' } },
            required: ['name']
        }
    }, async function (a) {
        var dir = optDir(a);
        if (!dir) return fail('Folder varian tidak tersedia.');
        if (!a.name) return fail('nama varian wajib diisi.');
        var r = await llmNative({ op: 'delete_variant', dir: dir, name: a.name });
        if (!r || r.ok === false) return fail((r && r.error) || 'gagal menghapus');
        return ok('Dihapus: ' + a.name, r);
    });

    /* --- Vision (🖼️) --------------------------------------------------- */

    function vision() {
        return (window.VtfVision && typeof window.VtfVision.analyze === 'function') ? window.VtfVision : null;
    }

    function canvasNow() {
        var c = window.canvas || document.querySelector('canvas');
        return c || null;
    }

    tool('vision.describe', {
        title: 'Deskripsikan gambar', group: 'vision', readOnly: true,
        description: 'Menganalisis kanvas/gambar (resolusi, kecerahan, kontras, warna dominan, grid 3×3) untuk model text-only. Forced Vision.',
        inputSchema: { type: 'object', properties: { selector: { type: 'string' }, maxColors: { type: 'integer' } } }
    }, function (a) {
        var v = vision();
        if (!v) return fail('Vision agent belum dimuat.');
        var c = a.selector ? document.querySelector(a.selector) : canvasNow();
        if (!c) return fail('Kanvas tidak ditemukan.');
        var info = v.analyze(c);
        var colors = (info.dominant || []).slice(0, Math.max(1, Number(a.maxColors) || 5))
            .map(function (d) { return d.hex + ' (' + d.name + ', ' + Math.round(d.share * 100) + '%)'; });
        var text = 'Kanvas ' + info.width + '×' + info.height + ' (rasio ' + info.aspect.toFixed(2) + ')\n' +
            'Kecerahan ' + Math.round(info.brightness * 100) + '% · kontras ' + Math.round(info.contrast * 100) +
            '% · saturasi ' + Math.round(info.saturation * 100) + '%\n' +
            'Warna dominan: ' + colors.join(', ') + '\n' +
            'Tone: ' + info.tone;
        return ok(text, info);
    });

    tool('vision.extractColors', {
        title: 'Ambil warna dominan', group: 'vision', readOnly: true,
        description: 'Mengekstrak warna dominan sebagai hex + nama (siap dipakai material.set).',
        inputSchema: {
            type: 'object',
            properties: { count: { type: 'integer' }, selector: { type: 'string' } }
        }
    }, function (a) {
        var v = vision();
        if (!v) return fail('Vision agent belum dimuat.');
        var c = a.selector ? document.querySelector(a.selector) : canvasNow();
        if (!c) return fail('Kanvas tidak ditemukan.');
        var list = v.extractColors(c, Math.max(1, Number(a.count) || 5));
        return ok(list.map(function (d) { return d.hex + ' ' + d.name; }).join(', '), { colors: list });
    });

    tool('vision.ocr', {
        title: 'OCR gambar', group: 'vision', readOnly: true,
        description: 'Membaca teks dari kanvas bila Tesseract.js tersedia; kalau tidak, laporkan alasannya dengan jujur.',
        inputSchema: { type: 'object', properties: { selector: { type: 'string' } } }
    }, async function (a) {
        var v = vision();
        if (!v || typeof v.ocr !== 'function') return fail('Vision agent belum dimuat.');
        var c = a.selector ? document.querySelector(a.selector) : canvasNow();
        if (!c) return fail('Kanvas tidak ditemukan.');
        var r = await v.ocr(c);
        if (!r || r.ok === false) return fail((r && r.error) || 'OCR tidak tersedia');
        return ok(r.text || '(tidak ada teks terbaca)', r);
    });

    tool('vision.compare', {
        title: 'Bandingkan dua gambar', group: 'vision', readOnly: true,
        description: 'Membandingkan dua kanvas/gambar: selisih kecerahan, warna dominan, dan grid.',
        inputSchema: {
            type: 'object',
            properties: { a: { type: 'string' }, b: { type: 'string' } },
            required: ['a', 'b']
        }
    }, function (a) {
        var v = vision();
        if (!v || typeof v.compare !== 'function') return fail('Vision agent belum dimuat.');
        var ca = document.querySelector(a.a), cb = document.querySelector(a.b);
        if (!ca || !cb) return fail('Salah satu elemen tidak ditemukan.');
        var r = v.compare(ca, cb);
        return ok('Selisih kecerahan ' + Math.round(r.brightnessDelta * 100) + '%, warna dominan ' +
            (r.sameDominant ? 'sama' : 'berbeda'), r);
    });

    tool('vision.upload', {
        title: 'Analisis gambar dari data URI', group: 'vision', readOnly: true,
        description: 'Menerima gambar (data URI base64 atau elemen <img>) dan menjalankan pipeline Forced Vision: resolusi, 5 warna dominan, grid 3×3, tone. Jalur UI tetap tombol 📷; tool ini untuk model .gguf.',
        inputSchema: {
            type: 'object',
            properties: { dataUrl: { type: 'string' }, selector: { type: 'string' }, maxColors: { type: 'integer' } }
        }
    }, async function (a) {
        var v = vision();
        if (!v) return fail('Vision agent belum dimuat.');
        var img = null;
        if (a.dataUrl) {
            if (!/^data:image\//.test(a.dataUrl)) return fail('dataUrl harus data:image/...');
            img = await new Promise(function (resolve, reject) {
                var el = new Image();
                el.onload = function () { resolve(el); };
                el.onerror = function () { reject(new Error('gambar tidak bisa dibaca')); };
                el.src = a.dataUrl;
            }).catch(function (e) { return { error: String(e && e.message || e) }; });
            if (img && img.error) return fail(img.error);
        } else if (a.selector) {
            img = document.querySelector(a.selector);
            if (!img) return fail('Elemen ' + a.selector + ' tidak ditemukan.');
        } else {
            return fail('Sebutkan dataUrl atau selector.');
        }
        // vision.analyze() menuntut ImageData/typed array — elemen <img> harus
        // digambar ke kanvas dulu. Tanpa ini tool selalu gagal "ImageData kosong"
        // walaupun dataUrl valid (BH-88).
        var frame = v.capture(img, 64, 48);
        var info = v.analyze(frame);
        var n = Math.max(1, Number(a.maxColors) || 5);
        var colors = (info.dominant || []).slice(0, n);
        return ok(v.describe ? v.describe(info, n) : (info.width + '×' + info.height), {
            width: info.width, height: info.height, aspect: info.aspect,
            dominant: colors, grid: info.grid || null, tone: info.tone
        });
    });

    tool('vision.setMode', {
        title: 'Atur mode Vision', group: 'vision',
        description: 'Mengubah mode Vision (native/forced/auto) dan menyegarkan badge di UI.',
        inputSchema: {
            type: 'object',
            properties: { mode: { type: 'string', enum: ['native', 'forced', 'auto'] } },
            required: ['mode']
        }
    }, function (a) {
        var U = window.VtfVisionUpload;
        if (!U || typeof U.setMode !== 'function') return fail('Modul unggah gambar belum dimuat.');
        if (['native', 'forced', 'auto'].indexOf(a.mode) < 0) return fail('mode harus native/forced/auto');
        U.setMode(a.mode);
        return ok('Mode Vision: ' + a.mode, { mode: U.readMode() });
    });

    /* --- Image-to-3D (🧊) ---------------------------------------------- */

    function i2d() {
        return (window.VtfImageTo3d && typeof window.VtfImageTo3d.buildSpec === 'function') ? window.VtfImageTo3d : null;
    }

    /** Feature gambar dari dataUrl (lewat pipeline unggah yang sudah diuji). */
    async function featuresFrom(a) {
        var U = window.VtfVisionUpload;
        if (!U) return { error: 'Modul unggah gambar belum dimuat.' };
        if (a.dataUrl) {
            if (!/^data:image\//.test(String(a.dataUrl))) return { error: 'dataUrl harus data:image/...' };
            try {
                var blob = await (await fetch(a.dataUrl)).blob();
                var f = new File([blob], 'mcp-3d.' + (blob.type.split('/')[1] || 'png'), { type: blob.type });
                var res = await U.analyzeFile(f);
                if (!res.ok) return { error: res.error };
                return { features: res.features };
            } catch (e) {
                return { error: 'gambar tidak bisa dibaca: ' + (e && e.message || e) };
            }
        }
        var st = typeof U.state === 'function' ? U.state() : null;
        if (st && st.features) return { features: st.features };
        return { error: 'Tidak ada gambar: kirim dataUrl atau unggah lewat 📷 dulu.' };
    }

    tool('vision.build3dSpec', {
        title: 'Spec 3D dari gambar', group: 'vision', readOnly: true,
        description: 'Menghitung spec 3D (bagian, warna, posisi, skala) dari gambar TANPA mengubah scene.',
        inputSchema: {
            type: 'object',
            properties: { dataUrl: { type: 'string' } }
        }
    }, async function (a) {
        var I = i2d();
        if (!I) return fail('Engine Image-to-3D belum dimuat.');
        var got = await featuresFrom(a);
        if (got.error) return fail(got.error);
        var spec = I.buildSpec(got.features);
        return ok(I.summaryText(spec) + ' (' + spec.kind + ')', spec);
    });

    tool('vision.build3d', {
        title: 'Bangun 3D dari gambar', group: 'vision',
        description: 'Menjalankan pipeline Forced Vision → primitif 3D di scene. Mengembalikan daftar objek yang dibuat.',
        inputSchema: {
            type: 'object',
            properties: { dataUrl: { type: 'string' }, replaceScene: { type: 'boolean' } }
        }
    }, async function (a) {
        var I = i2d();
        if (!I) return fail('Engine Image-to-3D belum dimuat.');
        var got = await featuresFrom(a);
        if (got.error) return fail(got.error);
        if (a.replaceScene !== undefined) I.setReplaceScene(!!a.replaceScene);
        var res = I.build(got.features);
        if (!res.ok) return fail('Pipeline 3D gagal: ' + (res.errors.join('; ') || 'tidak ada objek'));
        return ok(res.created.length + ' objek dibuat · ' + res.spec.kind, {
            created: res.created, errors: res.errors, spec: res.spec
        });
    });

    tool('vision.setAutoBuild3d', {
        title: 'Auto-build 3D saat unggah', group: 'vision',
        description: 'Menyalakan/mematikan pembangunan 3D otomatis setiap kali gambar diunggah.',
        inputSchema: {
            type: 'object',
            properties: { on: { type: 'boolean' } },
            required: ['on']
        }
    }, function (a) {
        var I = i2d();
        if (!I) return fail('Engine Image-to-3D belum dimuat.');
        var v = I.setAutoBuild(!!a.on);
        return ok('Auto-build 3D: ' + (v ? 'aktif' : 'mati'), { autoBuild: v });
    });

    /* --- Force Reasoning R1-Style (🧠🧠) -------------------------------- */

    function reasoning() {
        return (window.VtfReasoning && typeof window.VtfReasoning.status === 'function') ? window.VtfReasoning : null;
    }

    tool('reasoning.setMode', {
        title: 'Atur Force Reasoning', group: 'reasoning',
        description: 'Mode reasoning: off | r1 (R1-Style, rantai penalaran panjang + verifikasi).',
        inputSchema: {
            type: 'object',
            properties: { mode: { type: 'string', enum: ['off', 'r1'] } },
            required: ['mode']
        }
    }, function (a) {
        var R = reasoning();
        if (!R) return fail('Modul reasoning belum dimuat.');
        var m = R.setMode(a.mode);
        document.dispatchEvent(new CustomEvent('vtf:reasoning', { detail: R.status() }));
        return ok('Reasoning: ' + m, R.status());
    });

    tool('reasoning.setMaxTokens', {
        title: 'Anggaran penalaran', group: 'reasoning',
        description: 'Mengatur Max Reasoning Tokens (128–2048, dijepit otomatis).',
        inputSchema: {
            type: 'object',
            properties: { tokens: { type: 'integer' } },
            required: ['tokens']
        }
    }, function (a) {
        var R = reasoning();
        if (!R) return fail('Modul reasoning belum dimuat.');
        var v = R.setMaxTokens(a.tokens);
        return ok('Max reasoning: ' + v + ' token', { maxTokens: v });
    });

    tool('reasoning.status', {
        title: 'Status reasoning', group: 'reasoning', readOnly: true,
        description: 'Mengembalikan {mode, maxTokens, autoReverify, readout}.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var R = reasoning();
        if (!R) return fail('Modul reasoning belum dimuat.');
        return ok(R.status().readout, R.status());
    });

    tool('reasoning.reverify', {
        title: 'Verifikasi ulang jawaban', group: 'reasoning',
        description: 'Meminta model memeriksa ulang jawaban terakhir dengan daftar periksa R1.',
        inputSchema: { type: 'object', properties: { answer: { type: 'string' } } }
    }, async function (a) {
        var R = reasoning();
        if (!R) return fail('Modul reasoning belum dimuat.');
        var answer = a.answer || (window.VtfChat && window.VtfChat.lastAnswer ? window.VtfChat.lastAnswer() : '');
        if (!answer) return fail('Belum ada jawaban untuk diverifikasi.');
        var gen = (window.VtfLocalAi && typeof window.VtfLocalAi.generate === 'function')
            ? function (p) { return window.VtfLocalAi.generate(p); } : null;
        if (!gen) return fail('Model lokal tidak aktif.');
        var res = await R.reverify({ answer: answer, generate: gen });
        return ok('Verdikt: ' + res.verdict, res);
    });

    /* --- Mode Fiksi (📖) ------------------------------------------------ */

    function fiction() {
        return (window.VtfFiction && typeof window.VtfFiction.status === 'function') ? window.VtfFiction : null;
    }

    tool('fiction.setMode', {
        title: 'Mode fiksi', group: 'fiction',
        description: 'Mode fiksi: off | fiction (cerita) | roleplay. Hanya mengubah gaya; kebijakan keselamatan aplikasi tetap berlaku.',
        inputSchema: {
            type: 'object',
            properties: { mode: { type: 'string', enum: ['off', 'fiction', 'roleplay'] } },
            required: ['mode']
        }
    }, function (a) {
        var F = fiction();
        if (!F) return fail('Modul fiksi belum dimuat.');
        var m = F.setMode(a.mode);
        document.dispatchEvent(new CustomEvent('vtf:fiction', { detail: F.status() }));
        return ok('Mode fiksi: ' + m + ' · ' + F.disclaimerText(), F.status());
    });

    tool('fiction.status', {
        title: 'Status mode fiksi', group: 'fiction', readOnly: true,
        description: 'Mengembalikan {mode, badge, readout, disclaimerShown}.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var F = fiction();
        if (!F) return fail('Modul fiksi belum dimuat.');
        return ok(F.status().readout, F.status());
    });

    /* --- Pengaturan Upaya (⚡) ----------------------------------------- */

    function effort() {
        return (window.VtfEffort && typeof window.VtfEffort.status === 'function') ? window.VtfEffort : null;
    }

    tool('effort.setLevel', {
        title: 'Atur tingkat upaya AI', group: 'ai',
        description: 'Memilih tingkat upaya AI lokal (low/medium/high/veryhigh/ultra). ' +
            'Mengubah temperature, retry, guardrails, thinking, Distill, dan Force Reasoning sekaligus. ' +
            'NLU fallback tetap aktif di semua tingkat.',
        inputSchema: {
            type: 'object',
            properties: {
                level: { type: 'string', enum: ['low', 'medium', 'high', 'veryhigh', 'ultra'] }
            },
            required: ['level']
        }
    }, function (a) {
        var E = effort();
        if (!E) return fail('Effort engine belum dimuat (js/ai/effort_engine.js).');
        var r = E.setLevel(a.level);
        if (!r.ok) return fail(r.error);
        // Panel pengaturan membaca ulang state setelah event ini.
        try { document.dispatchEvent(new CustomEvent('vtf:effort-level', { detail: { level: r.level } })); } catch (e) {}
        return ok('Effort: ' + E.preset().label + ' — ' + E.readout(), E.status());
    });

    tool('effort.status', {
        title: 'Status tingkat upaya', group: 'ai', readOnly: true,
        description: 'Mengembalikan {level, params, overrides, nluFallback, readout}.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var E = effort();
        if (!E) return fail('Effort engine belum dimuat.');
        var st = E.status();
        return ok(E.badge() + ' · ' + st.readout, st);
    });

    tool('effort.setOverride', {
        title: 'Override parameter upaya', group: 'ai',
        description: 'Menimpa satu parameter preset (temp/maxTokens/thinkBudget/retry/minThink) ' +
            'tanpa mengganti tingkat. Nilai dijepit ke batas wajar.',
        inputSchema: {
            type: 'object',
            properties: {
                key: { type: 'string', enum: ['temp', 'maxTokens', 'thinkBudget', 'retry', 'minThink'] },
                value: { type: 'number' }
            },
            required: ['key', 'value']
        }
    }, function (a) {
        var E = effort();
        if (!E) return fail('Effort engine belum dimuat.');
        var r = E.setOverride(a.key, a.value);
        if (!r.ok) return fail(r.error);
        try { document.dispatchEvent(new CustomEvent('vtf:effort-override', { detail: { key: r.key, value: r.value } })); } catch (e) {}
        return ok(a.key + ' = ' + r.value, E.status());
    });

    /* --- Force Distill DeepSeek (🧠) ----------------------------------- */

    function distill() {
        return (window.VtfDistill && typeof window.VtfDistill.status === 'function') ? window.VtfDistill : null;
    }

    tool('distill.setMode', {
        title: 'Atur Force Distill', group: 'distill',
        description: 'Mengubah mode Force Distill (off/light/full). UI toggle di panel AI Settings ikut berubah.',
        inputSchema: {
            type: 'object',
            properties: { mode: { type: 'string', enum: ['off', 'light', 'full'] } },
            required: ['mode']
        }
    }, function (a) {
        var D = distill();
        if (!D) return fail('Distill engine belum dimuat.');
        if (['off', 'light', 'full'].indexOf(a.mode) < 0) return fail('mode harus off/light/full');
        D.setMode(a.mode);
        if (typeof D.paint === 'function') D.paint();
        document.dispatchEvent(new CustomEvent('vtf:distill-mode', { detail: { mode: a.mode } }));
        return ok('Distill: ' + a.mode, D.status());
    });

    tool('distill.setLanguage', {
        title: 'Bahasa thinking Distill', group: 'distill',
        description: 'Menyamakan bahasa template Distill + Thinking Language (en/id) dan menyimpannya.',
        inputSchema: {
            type: 'object',
            properties: { lang: { type: 'string', enum: ['en', 'id'] } },
            required: ['lang']
        }
    }, function (a) {
        var D = distill();
        if (!D) return fail('Distill engine belum dimuat.');
        D.setLanguage(a.lang === 'en' ? 'en' : 'id');
        document.dispatchEvent(new CustomEvent('vtf:distill-lang', { detail: { lang: a.lang } }));
        return ok('Bahasa thinking: ' + (a.lang === 'en' ? 'English' : 'Indonesia'), D.status());
    });

    tool('distill.status', {
        title: 'Status Force Distill', group: 'distill', readOnly: true,
        description: 'Mengembalikan {mode, language, seeds, minThinkingTokens}.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var D = distill();
        if (!D) return fail('Distill engine belum dimuat.');
        var st = D.status();
        return ok('Distill ' + st.mode + ' · ' + st.language + ' · ' + st.seeds + ' few-shot', st);
    });

    tool('distill.patterns', {
        title: 'Pola Distill', group: 'distill', readOnly: true,
        description: 'Ringkasan pola penalaran DeepSeek-Distill yang dipakai template.',
        inputSchema: { type: 'object', properties: {} }
    }, function () {
        var D = distill();
        if (!D) return fail('Distill engine belum dimuat.');
        var ptn = D.patterns();
        return ok(ptn.heading + ' — ' + (ptn.phases || []).join(' → '), ptn);
    });

    tool('distill.collectTraces', {
        title: 'Kumpulkan trace Distill', group: 'distill',
        description: 'Menjalankan probe ke model aktif dan mengumpulkan <think> trace (debug).',
        inputSchema: {
            type: 'object',
            properties: { count: { type: 'integer' }, lang: { type: 'string', enum: ['en', 'id'] } }
        }
    }, async function (a) {
        var D = distill();
        if (!D || typeof D.collectTraces !== 'function') return fail('Distill engine belum dimuat.');
        var gen = window.VtfLocalAi && typeof window.VtfLocalAi.generate === 'function'
            ? function (p) { return window.VtfLocalAi.generate(p); }
            : null;
        if (!gen) return fail('Model lokal tidak aktif — buka panel AI Lokal dulu.');
        var traces = await D.collectTraces({ count: Math.max(1, Number(a.count) || 10), lang: a.lang, generate: gen });
        return ok(traces.length + ' trace terkumpul', { count: traces.length, traces: traces.slice(0, 3) });
    });

    // ------------------------------------------------ resources & prompts

    resources['scene://graph'] = {
        uri: 'scene://graph', name: 'Scene Graph', mimeType: 'application/json',
        read: function () {
            return {
                uri: 'scene://graph', mimeType: 'application/json',
                text: JSON.stringify(objects().map(function (e) {
                    return { name: e.name, pos: e.getPosition(), scale: e.getLocalScale(), selected: e === selected() };
                }), null, 2)
            };
        }
    };

    resources['project://health'] = {
        uri: 'project://health', name: 'Project Health', mimeType: 'application/json',
        read: function () { return { uri: 'project://health', mimeType: 'application/json', text: tools['project.health'].handler({}).content[0].text }; }
    };

    prompts['rapikan_scene'] = {
        name: 'rapikan_scene', title: 'Rapikan scene',
        description: 'Membersihkan scene: pilih objek, pusatkan, fokus kamera.',
        messages: [{ role: 'user', content: { type: 'text', text: 'Rapikan scene ini dan laporkan hasilnya.' } }]
    };

    // ---------------------------------------------------------- JSON-RPC core

    function rpcError(code, message, data) {
        return { code: code, message: message, data: data };
    }

    async function dispatch(msg) {
        if (!msg || typeof msg !== 'object') return { jsonrpc: '2.0', id: null, error: rpcError(-32600, 'Invalid Request') };
        var isNotification = msg.id === undefined || msg.id === null;
        var method = msg.method;
        var params = msg.params || {};

        function reply(result) {
            if (isNotification) return null;
            return { jsonrpc: '2.0', id: msg.id, result: result };
        }
        function error(code, message, data) {
            if (isNotification) return null;
            return { jsonrpc: '2.0', id: msg.id, error: rpcError(code, message, data) };
        }

        try {
            switch (method) {
                case 'initialize':
                    return reply({
                        protocolVersion: PROTOCOL_VERSION,
                        capabilities: { tools: { listChanged: true }, resources: { subscribe: false }, prompts: {} },
                        serverInfo: SERVER_INFO,
                        instructions: 'Editor avatar offline. Gunakan tools untuk mengubah scene. Semua aksi lokal.'
                    });
                case 'ping':
                    return reply({});
                case 'tools/list':
                    return reply({ tools: listTools() });
                case 'tools/call': {
                    var name = params.name;
                    var t = tools[name];
                    if (!t) return error(-32602, 'Tool tidak dikenal: ' + name);
                    var out = await t.handler(params.arguments || {});
                    return reply(out);
                }
                case 'resources/list':
                    return reply({ resources: Object.keys(resources).map(function (k) {
                        return { uri: resources[k].uri, name: resources[k].name, mimeType: resources[k].mimeType };
                    }) });
                case 'resources/read': {
                    var r = resources[params.uri];
                    if (!r) return error(-32602, 'Resource tidak dikenal: ' + params.uri);
                    return reply({ contents: [r.read()] });
                }
                case 'prompts/list':
                    return reply({ prompts: Object.keys(prompts).map(function (k) {
                        return { name: prompts[k].name, title: prompts[k].title, description: prompts[k].description };
                    }) });
                case 'prompts/get': {
                    var pr = prompts[params.name];
                    if (!pr) return error(-32602, 'Prompt tidak dikenal.');
                    return reply({ description: pr.description, messages: pr.messages });
                }
                default:
                    return error(-32601, 'Method tidak didukung: ' + method);
            }
        } catch (err) {
            return error(-32603, 'Internal error: ' + (err && err.message ? err.message : err));
        }
    }

    var client = {
        request: function (method, params) {
            var id = ++rpcId;
            return dispatch({ jsonrpc: '2.0', id: id, method: method, params: params || {} })
                .then(function (res) {
                    if (!res) return null;
                    if (res.error) throw new Error(res.error.message);
                    return res.result;
                });
        },
        notify: function (method, params) {
            return dispatch({ jsonrpc: '2.0', method: method, params: params || {} });
        },
        listTools: function () { return client.request('tools/list', {}); },
        callTool: function (name, args) {
            return client.request('tools/call', { name: name, arguments: args || {} });
        }
    };

    // Transport tambahan: window.postMessage (tanpa server, untuk bridge native
    // atau console debugging). Format: { __vtfMcp: true, payload: <jsonrpc> }
    window.addEventListener('message', function (ev) {
        var d = ev.data;
        if (!d || d.__vtfMcp !== true) return;
        dispatch(d.payload).then(function (res) {
            if (res && ev.source && ev.source.postMessage) ev.source.postMessage({ __vtfMcpResponse: true, payload: res }, '*');
        });
    });

    // Notifikasi sederhana ke listener lokal
    function onEvent(fn) { listeners.push(fn); }
    function emit(name, data) { listeners.forEach(function (f) { try { f(name, data); } catch (e) {} }); }

    window.VtfMcp = {
        protocolVersion: PROTOCOL_VERSION,
        serverInfo: SERVER_INFO,
        client: client,
        dispatch: dispatch,
        listTools: listTools,
        callTool: client.callTool,
        importManifest: importManifest,
        on: onEvent,
        emit: emit,
        status: status
    };

    if (typeof window.dbg === 'function') {
        try { window.dbg('[mcp] server siap — ' + Object.keys(tools).length + ' tool, transport in-process.'); } catch (e) {}
    } else {
        console.log('[mcp] server siap — ' + Object.keys(tools).length + ' tool.');
    }
})();
