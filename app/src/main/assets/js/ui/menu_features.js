/* ===== VTuber Forge — js/ui/menu_features.js =====
 * 🎛️ 18 fitur menu (Fase 5) — dipakai toolbar, Command Palette, dan MCP.
 *
 * Prinsip:
 *  - Setiap fitur punya satu fungsi murni-API yang mengembalikan
 *    `{ ok, message, data? }` — tidak pernah melempar. UI/MCP tinggal memanggil.
 *  - Tidak ada dialog bawaan browser: notifikasi lewat `window.vtfNotify` / #status.
 *  - Data pengguna (project, preset, tema, backup) disimpan di localStorage
 *    dengan namespace `vtf.*` dan versi skema, supaya bisa dimigrasi.
 *  - Fitur yang butuh perangkat (rekam layar, model .gguf) memeriksa
 *    ketersediaan lebih dulu dan memberi pesan jelas, bukan gagal senyap.
 *
 * Modul ini sengaja tidak menyentuh `pc` saat dimuat: semua akses engine
 * lewat window (S, VtfEngine, VtfMcp) agar bisa diuji di Node.
 */
(function (g) {
    'use strict';

    var VERSION = '2.1.0';
    var LS = {
        projects: 'vtf.projects.v1',
        presets: 'vtf.presets.v1',
        theme: 'vtf.theme.v1',
        autosave: 'vtf.autosave.v1',
        toolpacks: 'vtf.toolpacks.v1',
        shortcuts: 'vtf.shortcuts.v1',
        logs: 'vtf.logs.v1'
    };

    // ------------------------------------------------------------ utilitas

    function store() {
        try { return g.localStorage || null; } catch (e) { return null; }
    }

    function readArr(key) {
        var s = store();
        if (!s) return [];
        try {
            var v = JSON.parse(s.getItem(key) || '[]');
            return Array.isArray(v) ? v : [];
        } catch (e) { return []; }
    }

    function writeArr(key, arr) {
        var s = store();
        if (!s) return false;
        try { s.setItem(key, JSON.stringify(arr)); return true; } catch (e) { return false; }
    }

    function notify(msg) {
        if (typeof g.vtfNotify === 'function') { try { g.vtfNotify(msg); return; } catch (e) {} }
        try {
            var el = g.document && g.document.getElementById('status');
            if (el) el.textContent = msg;
        } catch (e) {}
    }

    function ok(message, data) { return { ok: true, message: message, data: data }; }
    function bad(message, hint) { return { ok: false, message: message, hint: hint || '' }; }

    function nowIso() { return new Date().toISOString(); }

    function safeName(s) {
        // Titik di awal/akhir dibuang: nama seperti ".." atau ".env" tidak boleh
        // menjadi berkas tersembunyi atau relatif saat dipakai di path unduhan.
        return String(s || 'proyek')
            .replace(/[^A-Za-z0-9._-]+/g, '-')
            .replace(/^[.\-]+|[.\-]+$/g, '')
            .slice(0, 60) || 'proyek';
    }

    /** State scene saat ini sebagai objek biasa (untuk project/backup). */
    function captureScene() {
        try {
            if (typeof g.saveState === 'function') g.saveState();
        } catch (e) {}
        try {
            var S = g.S;
            if (!S) return null;
            // VtfEngine menyediakan serializer resmi; pakai itu lebih dulu.
            if (g.VtfEngine && typeof g.VtfEngine.serialize === 'function') {
                var out = g.VtfEngine.serialize();
                if (out) return out;
            }
            return JSON.parse(JSON.stringify({
                objects: (S.objects || []).map(function (o) {
                    return {
                        name: o.name, type: o._vtfType || 'group',
                        pos: o.getPosition ? o.getPosition() : null,
                        scale: o.getLocalScale ? o.getLocalScale() : null,
                        euler: o.getEulerAngles ? o.getEulerAngles() : null
                    };
                }),
                selected: S.selected && S.selected.name
            }));
        } catch (e) { return null; }
    }

    function applyScene(json) {
        if (!json) return bad('Data scene kosong.');
        try {
            if (g.VtfEngine && typeof g.VtfEngine.load === 'function') {
                var r = g.VtfEngine.load(json);
                if (r && r.ok === false) return bad(r.message || 'Engine menolak memuat scene.');
                notify('Scene dimuat.');
                return ok('Scene dimuat dari proyek.');
            }
            if (typeof g.loadState === 'function') { g.loadState(json); return ok('Scene dimuat (fallback).'); }
            return bad('Loader scene tidak tersedia.');
        } catch (e) {
            return bad('Gagal memuat scene: ' + (e && e.message));
        }
    }

    function download(name, content, mime) {
        try {
            var blob = content instanceof g.Blob ? content : new g.Blob([content], { type: mime || 'application/json' });
            var url = g.URL.createObjectURL(blob);
            var a = g.document.createElement('a');
            a.href = url;
            a.download = name;
            g.document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { g.URL.revokeObjectURL(url); }, 4000);
            return true;
        } catch (e) { return false; }
    }

    // ------------------------------------------------- 1. Project Manager

    function projectList() {
        var rows = readArr(LS.projects).map(function (p) {
            return { id: p.id, name: p.name, savedAt: p.savedAt, objects: p.objects || 0, bytes: p.bytes || 0 };
        });
        return ok(rows.length + ' proyek tersimpan.', { projects: rows });
    }

    function projectSave(name) {
        var scene = captureScene();
        if (!scene) return bad('Scene belum siap.');
        var projects = readArr(LS.projects);
        var id = 'p' + Date.now().toString(36);
        var json = JSON.stringify(scene);
        projects.unshift({
            id: id,
            name: String(name || 'Proyek ' + new Date().toLocaleString('id-ID')),
            savedAt: nowIso(),
            objects: (g.S && g.S.objects ? g.S.objects.length : 0),
            bytes: json.length,
            scene: scene
        });
        // batasi 20 proyek terbaru: localStorage terbatas (~5 MB)
        if (projects.length > 20) projects.length = 20;
        if (!writeArr(LS.projects, projects)) return bad('Penyimpanan penuh.', 'hapus proyek lama');
        notify('Proyek disimpan: ' + projects[0].name);
        return ok('Proyek disimpan.', { id: id, name: projects[0].name });
    }

    function projectLoad(id) {
        var p = readArr(LS.projects).filter(function (x) { return x.id === id; })[0];
        if (!p) return bad('Proyek tidak ditemukan.');
        return applyScene(p.scene);
    }

    function projectDelete(id) {
        var list = readArr(LS.projects);
        var next = list.filter(function (x) { return x.id !== id; });
        if (next.length === list.length) return bad('Proyek tidak ditemukan.');
        writeArr(LS.projects, next);
        return ok('Proyek dihapus.', { remaining: next.length });
    }

    function projectExport(id) {
        var p = id
            ? readArr(LS.projects).filter(function (x) { return x.id === id; })[0]
            : { name: 'scene', scene: captureScene() };
        if (!p || !p.scene) return bad('Tidak ada scene untuk diekspor.');
        var name = 'vtf-' + safeName(p.name || 'scene') + '.vtfproj.json';
        if (!download(name, JSON.stringify({ format: 'vtf-engine/2', name: p.name, scene: p.scene }, null, 2))) {
            return bad('Unduhan diblokir browser.');
        }
        return ok('Berkas proyek diunduh: ' + name, { file: name });
    }

    // -------------------------------------------------- 2. Asset Library

    var BUILTIN_ASSETS = [
        { id: 'prim.box', name: 'Kubus', kind: 'primitive', type: 'box' },
        { id: 'prim.sphere', name: 'Bola', kind: 'primitive', type: 'sphere' },
        { id: 'prim.cylinder', name: 'Silinder', kind: 'primitive', type: 'cylinder' },
        { id: 'prim.capsule', name: 'Kapsul', kind: 'primitive', type: 'capsule' },
        { id: 'prim.plane', name: 'Bidang', kind: 'primitive', type: 'plane' },
        { id: 'mat.skin', name: 'Kulit', kind: 'material', color: '#f8cdae' },
        { id: 'mat.hair', name: 'Rambut Gelap', kind: 'material', color: '#2b2540' },
        { id: 'mat.cloth', name: 'Kain Biru', kind: 'material', color: '#5a6bc7' },
        { id: 'mat.neon', name: 'Neon Ungu', kind: 'material', color: '#7c6cf0' }
    ];

    function assetList(filter) {
        var q = String(filter || '').toLowerCase();
        var items = BUILTIN_ASSETS.filter(function (a) {
            return !q || a.name.toLowerCase().indexOf(q) >= 0 || a.id.indexOf(q) >= 0;
        });
        // aset pengguna: nama entitas di scene
        var user = ((g.S && g.S.objects) || []).map(function (o) {
            return { id: 'scene.' + o.name, name: o.name, kind: 'scene' };
        });
        var all = items.concat(q ? [] : user);
        return ok(all.length + ' aset.', { assets: all, total: all.length });
    }

    function assetInsert(id, name) {
        var a = BUILTIN_ASSETS.filter(function (x) { return x.id === id; })[0];
        if (!a) return bad('Aset tidak ditemukan: ' + id);
        if (a.kind === 'primitive') {
            if (typeof g.addObj !== 'function') return bad('addObj() tidak tersedia.');
            var e = g.addObj(a.type, name);
            return e ? ok('Aset dimasukkan: ' + e.name, { name: e.name }) : bad('Gagal membuat objek.');
        }
        if (a.kind === 'material') {
            var sel = g.S && g.S.selected;
            if (!sel) return bad('Pilih objek dulu.', 'material diterapkan ke objek terpilih');
            return materialSet(sel, { color: a.color });
        }
        return bad('Jenis aset tidak didukung: ' + a.kind);
    }

    // ------------------------------------------------- 3. Preset Manager

    function presetList() {
        var rows = readArr(LS.presets);
        return ok(rows.length + ' preset.', { presets: rows.map(function (p) { return { name: p.name, kind: p.kind, savedAt: p.savedAt }; }) });
    }

    function presetSave(name, kind) {
        var sel = g.S && g.S.selected;
        if (!sel) return bad('Pilih objek dulu.');
        var data = {
            pos: sel.getPosition ? sel.getPosition() : null,
            scale: sel.getLocalScale ? sel.getLocalScale() : null,
            euler: sel.getEulerAngles ? sel.getEulerAngles() : null,
            color: readColor(sel)
        };
        var presets = readArr(LS.presets);
        presets.unshift({ name: String(name || 'Preset ' + presets.length), kind: kind || 'object', savedAt: nowIso(), data: data });
        if (presets.length > 50) presets.length = 50;
        writeArr(LS.presets, presets);
        return ok('Preset disimpan: ' + presets[0].name, { name: presets[0].name });
    }

    function presetApply(name) {
        var p = readArr(LS.presets).filter(function (x) { return x.name === name; })[0];
        if (!p) return bad('Preset tidak ditemukan.');
        var sel = g.S && g.S.selected;
        if (!sel) return bad('Pilih objek dulu.');
        try {
            if (p.data.pos && sel.setPosition) sel.setPosition(p.data.pos.x || 0, p.data.pos.y || 0, p.data.pos.z || 0);
            if (p.data.scale && sel.setLocalScale) sel.setLocalScale(p.data.scale.x || 1, p.data.scale.y || 1, p.data.scale.z || 1);
            if (p.data.euler && sel.setEulerAngles) sel.setEulerAngles(p.data.euler.x || 0, p.data.euler.y || 0, p.data.euler.z || 0);
            if (p.data.color) materialSet(sel, { color: p.data.color });
            return ok('Preset diterapkan: ' + name);
        } catch (e) { return bad('Gagal menerapkan preset: ' + e.message); }
    }

    function readColor(ent) {
        try {
            var mi = ent.render && ent.render.meshInstances && ent.render.meshInstances[0];
            var c = mi && mi.material && mi.material.diffuse;
            if (c && typeof c.r === 'number') {
                return '#' + [c.r, c.g, c.b].map(function (v) {
                    return Math.round(v * 255).toString(16).padStart(2, '0');
                }).join('');
            }
        } catch (e) {}
        return null;
    }

    function materialSet(ent, opts) {
        if (!ent || !ent.render) return bad('Objek tidak punya material.');
        try {
            var mi = ent.render.meshInstances && ent.render.meshInstances[0];
            var mat = mi && mi.material;
            if (!mat) return bad('Material tidak tersedia.');
            if (opts.color) {
                var hex = String(opts.color).replace('#', '');
                if (!/^[0-9a-f]{6}$/i.test(hex)) return bad('Warna harus #RRGGBB.');
                mat.diffuse = new g.pc.Color(
                    parseInt(hex.slice(0, 2), 16) / 255,
                    parseInt(hex.slice(2, 4), 16) / 255,
                    parseInt(hex.slice(4, 6), 16) / 255
                );
            }
            if (typeof opts.gloss === 'number') mat.gloss = opts.gloss;
            if (typeof opts.metalness === 'number') mat.metalness = opts.metalness;
            if (typeof opts.opacity === 'number') { mat.opacity = opts.opacity; mat.blendType = g.pc.BLEND_NORMAL; }
            if (typeof g.saveState === 'function') g.saveState();
            return ok('Material diperbarui.');
        } catch (e) { return bad('Gagal mengubah material: ' + e.message); }
    }

    // ------------------------------------------------ 4. Scene Templates

    var SCENE_TEMPLATES = {
        studio: { desc: 'Studio gelap dengan lampu utama & fill', ambient: 0.35 },
        outdoor: { desc: 'Luar ruangan siang, ambient terang', ambient: 0.85 },
        void: { desc: 'Latar kosong untuk render bersih', ambient: 0.55 },
        neon: { desc: 'Panggung neon ungu untuk VTuber', ambient: 0.28 }
    };

    function templatesList() {
        return ok(Object.keys(SCENE_TEMPLATES).length + ' template scene.', {
            templates: Object.keys(SCENE_TEMPLATES).map(function (k) {
                return { id: k, desc: SCENE_TEMPLATES[k].desc };
            })
        });
    }

    function templateApply(id) {
        var t = SCENE_TEMPLATES[id];
        if (!t) return bad('Template tidak dikenal: ' + id);
        try {
            if (g.VtfStage && typeof g.VtfStage.apply === 'function') {
                var r = g.VtfStage.apply(id);
                if (r && r.ok === false) return bad(r.message || 'stage menolak');
            } else if (g.VtfMcp && g.VtfMcp.callTool) {
                // stage.build sudah ada di MCP (2.0)
                g.VtfMcp.callTool('stage.build', { preset: id }).catch(function () {});
            }
            if (g.VtfEngine && g.VtfEngine.ambient && typeof g.VtfEngine.ambient === 'function') {
                g.VtfEngine.ambient(t.ambient);
            }
            notify('Template diterapkan: ' + id);
            return ok('Template scene: ' + t.desc, { id: id });
        } catch (e) { return bad('Gagal menerapkan template: ' + e.message); }
    }

    // ------------------------------------------------ 5. Undo Timeline

    var timeline = [];

    function timelinePush(label) {
        timeline.push({ label: String(label || 'edit'), at: Date.now() });
        if (timeline.length > 100) timeline.shift();
        return timeline.length;
    }

    function timelineList() {
        return ok(timeline.length + ' langkah pada timeline.', {
            steps: timeline.map(function (s, i) { return { index: i, label: s.label, ago: Math.round((Date.now() - s.at) / 1000) }; }),
            canUndo: !!(g.VtfEngine && g.VtfEngine.canUndo && g.VtfEngine.canUndo())
        });
    }

    function timelineRewind(steps) {
        var n = Math.max(1, Math.min(50, Number(steps) || 1));
        var done = 0;
        try {
            for (var i = 0; i < n; i++) {
                if (g.VtfEngine && typeof g.VtfEngine.undo === 'function') {
                    if (g.VtfEngine.undo() === false) break;
                } else if (typeof g.undo === 'function') g.undo();
                else break;
                done++;
            }
        } catch (e) { return bad('Undo gagal: ' + e.message); }
        return ok('Mundur ' + done + ' langkah.', { steps: done });
    }

    // -------------------------------------------- 6. Auto-Save & Versioning

    var autosaveTimer = null;

    function autosaveStart(seconds) {
        autosaveStop();
        var every = Math.max(15, Math.min(600, Number(seconds) || 60));
        autosaveTimer = g.setInterval(function () { autosaveNow(); }, every * 1000);
        return ok('Auto-save aktif setiap ' + every + ' detik.', { seconds: every });
    }

    function autosaveStop() {
        if (autosaveTimer) { g.clearInterval(autosaveTimer); autosaveTimer = null; }
        return ok('Auto-save dimatikan.');
    }

    function autosaveNow() {
        var scene = captureScene();
        if (!scene) return bad('Scene belum siap.');
        var slots = readArr(LS.autosave);
        slots.unshift({ at: nowIso(), scene: scene, objects: (g.S && g.S.objects ? g.S.objects.length : 0) });
        if (slots.length > 8) slots.length = 8;   // versi terbatas: hemat kuota
        writeArr(LS.autosave, slots);
        return ok('Auto-save tersimpan (' + slots.length + ' versi).', { versions: slots.length });
    }

    function autosaveVersions() {
        var slots = readArr(LS.autosave);
        return ok(slots.length + ' versi auto-save.', {
            versions: slots.map(function (s, i) { return { index: i, at: s.at, objects: s.objects }; })
        });
    }

    function autosaveRestore(index) {
        var slots = readArr(LS.autosave);
        var s = slots[Number(index) || 0];
        if (!s) return bad('Versi auto-save tidak ditemukan.');
        return applyScene(s.scene);
    }

    // ------------------------------------------------ 7. Import/Export

    function exportWizard(format, name) {
        var fmt = String(format || 'json').toLowerCase();
        var base = safeName(name || 'scene');
        try {
            if (fmt === 'obj') {
                if (g.VtfMcp) {
                    g.VtfMcp.callTool('io.export_obj', {}).catch(function () {});
                    return ok('Ekspor OBJ dijalankan lewat engine.');
                }
                return bad('io.export_obj tidak tersedia.');
            }
            if (fmt === 'gltf' || fmt === 'glb') {
                return bad('GLTF belum didukung.', 'gunakan OBJ atau JSON');
            }
            var scene = captureScene();
            if (!scene) return bad('Scene kosong.');
            var file = 'vtf-' + base + '.json';
            download(file, JSON.stringify({ format: 'vtf-engine/2', scene: scene }, null, 2));
            return ok('Scene diekspor: ' + file, { file: file });
        } catch (e) { return bad('Ekspor gagal: ' + e.message); }
    }

    function importWizard(text) {
        var raw = typeof text === 'string' ? text : '';
        if (!raw.trim()) return bad('Isi berkas kosong.');
        var obj;
        try { obj = JSON.parse(raw); } catch (e) { return bad('JSON tidak valid: ' + e.message); }
        var scene = obj && obj.scene ? obj.scene : obj;
        if (!scene || typeof scene !== 'object') return bad('Struktur scene tidak dikenali.');
        if (obj && obj.format && obj.format !== 'vtf-engine/2') {
            return bad('Format ' + obj.format + ' tidak didukung.', 'hanya vtf-engine/2');
        }
        return applyScene(scene);
    }

    // -------------------------------------------------- 8. Model Manager

    function modelList() {
        try {
            if (g.VtfLlm && typeof g.VtfLlm.listModels === 'function') {
                var r = g.VtfLlm.listModels();
                return ok((r.models || []).length + ' model terpasang.', r);
            }
        } catch (e) {}
        return bad('Model Manager butuh aplikasi Android.');
    }

    function modelOptimize(path, targetParams, quant) {
        if (!g.VtfModelOptimizer) return bad('Model Optimizer belum dimuat.');
        return g.VtfModelOptimizer.call({
            op: 'optimize_plan', path: path, out_dir: '', quant: quant || 'KEEP',
            target_params: Math.max(0, Number(targetParams) || 0), min_layers: 4
        });
    }

    // ------------------------------------------------ 9. Tool Pack Manager

    function toolpackList() {
        var packs = readArr(LS.toolpacks);
        var count = g.VtfMcp && g.VtfMcp.listTools ? g.VtfMcp.listTools().length : 0;
        return ok(packs.length + ' tool pack, ' + count + ' tool aktif.', { packs: packs, tools: count });
    }

    function toolpackImport(json) {
        if (typeof g.VtfImportToolPack !== 'function') return bad('Pengimpor tool pack tidak tersedia.');
        try {
            var r = g.VtfImportToolPack(typeof json === 'string' ? JSON.parse(json) : json);
            if (!r || r.count === 0) return bad((r && r.error) || 'tidak ada tool yang cocok');
            var packs = readArr(LS.toolpacks);
            packs.unshift({ name: (r.names && r.names[0]) || 'pack', at: nowIso(), count: r.count });
            writeArr(LS.toolpacks, packs);
            return ok(r.count + ' tool diimpor.', r);
        } catch (e) { return bad('Impor gagal: ' + e.message); }
    }

    // ---------------------------------------------- 10. Recording Studio

    var recorder = null, recChunks = [];

    function recordStart(opts) {
        var canvas = (g.document && g.document.querySelector('canvas')) || null;
        if (!canvas || typeof canvas.captureStream !== 'function') return bad('Kanvas tidak mendukung rekaman.');
        if (typeof g.MediaRecorder === 'undefined') return bad('MediaRecorder tidak tersedia di WebView ini.');
        var fps = Math.max(10, Math.min(60, (opts && opts.fps) || 30));
        try {
            var stream = canvas.captureStream(fps);
            var mime = 'video/webm;codecs=vp9';
            if (!g.MediaRecorder.isTypeSupported(mime)) mime = 'video/webm';
            recorder = new g.MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: (opts && opts.bitrate) || 4000000 });
            recChunks = [];
            recorder.ondataavailable = function (e) { if (e.data && e.data.size) recChunks.push(e.data); };
            recorder.start(1000);
            return ok('Rekaman dimulai (' + fps + ' fps).', { fps: fps, mime: mime });
        } catch (e) { return bad('Gagal merekam: ' + e.message); }
    }

    function recordStop() {
        if (!recorder) return bad('Tidak ada rekaman aktif.');
        var rec = recorder;
        recorder = null;
        return new Promise(function (resolve) {
            rec.onstop = function () {
                var blob = new g.Blob(recChunks, { type: 'video/webm' });
                var name = 'vtf-' + Date.now() + '.webm';
                download(name, blob, 'video/webm');
                recChunks = [];
                resolve(ok('Rekaman disimpan: ' + name, { file: name, bytes: blob.size }));
            };
            try { rec.stop(); } catch (e) { resolve(bad('Gagal menghentikan rekaman: ' + e.message)); }
        });
    }

    function screenshot() {
        var canvas = (g.document && g.document.querySelector('canvas')) || null;
        if (!canvas) return bad('Kanvas tidak ditemukan.');
        try {
            var url = canvas.toDataURL('image/png');
            var a = g.document.createElement('a');
            a.href = url;
            a.download = 'vtf-' + Date.now() + '.png';
            g.document.body.appendChild(a);
            a.click();
            a.remove();
            return ok('Screenshot disimpan.', { bytes: url.length });
        } catch (e) { return bad('Gagal mengambil screenshot: ' + e.message, 'kanvas mungkin ter-taint'); }
    }

    // ------------------------------------------- 12. Performance Dashboard

    function perfSnapshot() {
        var out = { fps: 0, frameMs: 0, objects: 0, vertices: 0, drawCalls: 0, memoryMb: 0 };
        try {
            if (g.VtfPerfGuard && typeof g.VtfPerfGuard.snapshot === 'function') {
                var s = g.VtfPerfGuard.snapshot();
                out.fps = s.fps || 0; out.frameMs = s.frameMs || 0;
            } else if (g.VtfEngine && g.VtfEngine.stats) {
                var st = g.VtfEngine.stats();
                out.fps = st.fps || 0; out.frameMs = st.frameMs || 0; out.drawCalls = st.drawCalls || 0;
            }
            out.objects = (g.S && g.S.objects ? g.S.objects.length : 0);
            out.vertices = ((g.S && g.S.objects) || []).reduce(function (a, o) {
                try { return a + ((o.render && o.render.mesh && o.render.mesh.numVertices) || 0); } catch (e) { return a; }
            }, 0);
            if (g.performance && g.performance.memory) out.memoryMb = Math.round(g.performance.memory.usedJSHeapSize / 1048576);
        } catch (e) {}
        var grade = out.fps >= 55 ? '🟢' : out.fps >= 30 ? '🟡' : '🔴';
        return ok(grade + ' ' + out.fps.toFixed(0) + ' fps · ' + out.objects + ' objek · ' + out.vertices + ' vertex',
            Object.assign({ grade: grade }, out));
    }

    // ------------------------------------------------- 13. Theme & Accent

    var THEMES = {
        dark: { bg: '#0e1118', panel: '#151a26', text: '#e7ecf7', accent: '#7c6cf0' },
        midnight: { bg: '#080b12', panel: '#101725', text: '#dfe7f5', accent: '#4f8cff' },
        sakura: { bg: '#1a1218', panel: '#241a24', text: '#f7e9ef', accent: '#ff7aa8' },
        mono: { bg: '#101010', panel: '#181818', text: '#ededed', accent: '#bbbbbb' }
    };

    function themeApply(id, accent) {
        var t = THEMES[id] || THEMES.dark;
        var root = g.document && g.document.documentElement;
        if (root) {
            root.style.setProperty('--vtf-bg', t.bg);
            root.style.setProperty('--vtf-panel', t.panel);
            root.style.setProperty('--vtf-text', t.text);
            root.style.setProperty('--vtf-accent', accent || t.accent);
            root.setAttribute('data-vtf-theme', id);
        }
        try { if (g.localStorage) g.localStorage.setItem(LS.theme, JSON.stringify({ id: id, accent: accent || t.accent })); } catch (e) {}
        return ok('Tema: ' + id, { id: id, accent: accent || t.accent });
    }

    function themeList() {
        return ok(Object.keys(THEMES).length + ' tema.', { themes: Object.keys(THEMES) });
    }

    // --------------------------------------------- 14. Keyboard Shortcuts

    var SHORTCUTS = [
        { keys: 'Ctrl+Z', action: 'undo', desc: 'Undo' },
        { keys: 'Ctrl+Shift+Z', action: 'redo', desc: 'Redo' },
        { keys: 'Ctrl+S', action: 'save', desc: 'Simpan proyek' },
        { keys: 'Ctrl+K', action: 'palette', desc: 'Command Palette' },
        { keys: 'F2', action: 'rename', desc: 'Ganti nama objek' },
        { keys: 'Delete', action: 'delete', desc: 'Hapus objek terpilih' },
        { keys: 'G', action: 'grab', desc: 'Mode geser' },
        { keys: 'R', action: 'rotate', desc: 'Mode putar' },
        { keys: 'S', action: 'scale', desc: 'Mode skala' },
        { keys: 'F', action: 'focus', desc: 'Fokus ke objek' },
        { keys: 'Ctrl+Shift+P', action: 'perf', desc: 'Performance Dashboard' },
        { keys: 'Ctrl+Shift+E', action: 'export', desc: 'Ekspor scene' }
    ];

    function shortcutsList() {
        var custom = readArr(LS.shortcuts);
        return ok((SHORTCUTS.length + custom.length) + ' pintasan.', { shortcuts: SHORTCUTS.concat(custom) });
    }

    function shortcutBind(keys, action) {
        if (!keys || !action) return bad('keys & action wajib.');
        var list = readArr(LS.shortcuts).filter(function (s) { return s.keys !== keys; });
        list.push({ keys: String(keys), action: String(action), custom: true });
        writeArr(LS.shortcuts, list);
        return ok('Pintasan ' + keys + ' → ' + action, { keys: keys, action: action });
    }

    // ------------------------------------------------- 15. About & Credits

    function about() {
        return ok('VTuber Forge ' + VERSION, {
            version: VERSION,
            engine: (g.VtfEngine && g.VtfEngine.version) || '2.1.0',
            credits: [
                'Engine: PlayCanvas (MIT)',
                'Inferensi: llama.cpp (MIT)',
                'Morph: Morph Lab internal',
                'Dibangun untuk animasi VTuber offline di Android'
            ],
            build: (g.VtfBuildInfo && g.VtfBuildInfo.stamp) || 'dev'
        });
    }

    // ------------------------------------------------- 16. Bantuan & Tutorial

    var HELP = {
        mulai: 'Klik "Avatar" untuk membuat avatar dasar, lalu buka Morph Lab untuk ekspresi.',
        ai: 'Impor model .gguf di Pengaturan > AI Lokal, lalu uji dengan Test Model (5 probe).',
        optimizer: 'Buka Pengaturan > AI Lokal > 🎚 Optimalkan untuk membuat varian lebih kecil.',
        export: 'Ekspor lewat File > Ekspor Wizard (JSON/OBJ).',
        performa: 'Jika fps merah, kurangi objek/turukan resolusi bayangan di Dashboard Performa.'
    };

    function helpTopics() {
        return ok(Object.keys(HELP).length + ' topik bantuan.', { topics: Object.keys(HELP) });
    }

    function helpShow(topic) {
        var t = HELP[topic];
        if (!t) return bad('Topik tidak ada.', 'topik: ' + Object.keys(HELP).join(', '));
        return ok(t, { topic: topic });
    }

    // ------------------------------------------------ 17. Backup & Restore

    function backupCreate() {
        var bundle = {
            format: 'vtf-backup/1',
            at: nowIso(),
            version: VERSION,
            projects: readArr(LS.projects),
            presets: readArr(LS.presets),
            theme: (function () { try { return JSON.parse(g.localStorage.getItem(LS.theme) || 'null'); } catch (e) { return null; } })(),
            scene: captureScene()
        };
        var name = 'vtf-backup-' + new Date().toISOString().slice(0, 10) + '.json';
        if (!download(name, JSON.stringify(bundle))) return bad('Unduhan diblokir.');
        return ok('Backup dibuat: ' + name, { file: name, projects: bundle.projects.length });
    }

    function backupRestore(text) {
        var obj;
        try { obj = typeof text === 'string' ? JSON.parse(text) : text; }
        catch (e) { return bad('Backup bukan JSON valid.'); }
        if (!obj || obj.format !== 'vtf-backup/1') return bad('Format backup tidak dikenali.');
        var restored = 0;
        if (Array.isArray(obj.projects)) { writeArr(LS.projects, obj.projects); restored += obj.projects.length; }
        if (Array.isArray(obj.presets)) writeArr(LS.presets, obj.presets);
        if (obj.theme && obj.theme.id) themeApply(obj.theme.id, obj.theme.accent);
        var sceneRes = obj.scene ? applyScene(obj.scene) : null;
        if (sceneRes && sceneRes.ok === false) return sceneRes;
        return ok('Backup dipulihkan (' + restored + ' proyek).', { projects: restored });
    }

    // --------------------------------------------- 18. Diagnostics & Logs

    var logs = [];

    function logPush(level, msg) {
        logs.push({ at: Date.now(), level: level || 'info', msg: String(msg).slice(0, 500) });
        if (logs.length > 200) logs.shift();
    }

    function diagnostics() {
        var info = {
            version: VERSION,
            ua: (g.navigator && g.navigator.userAgent) || 'node',
            hardwareConcurrency: (g.navigator && g.navigator.hardwareConcurrency) || 0,
            deviceMemoryGb: (g.navigator && g.navigator.deviceMemory) || 0,
            dpr: (g.devicePixelRatio || 1),
            canvas: null,
            logs: logs.slice(-30),
            native: null,
            storage: null
        };
        try {
            var c = g.document && g.document.querySelector('canvas');
            if (c) info.canvas = { w: c.width, h: c.height };
        } catch (e) {}
        try {
            if (g.VtfLlm && typeof g.VtfLlm.device === 'function') info.native = g.VtfLlm.device();
        } catch (e) {}
        try {
            if (g.localStorage) {
                var used = 0;
                for (var i = 0; i < g.localStorage.length; i++) {
                    var k = g.localStorage.key(i);
                    used += (k.length + (g.localStorage.getItem(k) || '').length);
                }
                info.storage = { entries: g.localStorage.length, kb: Math.round(used / 1024) };
            }
        } catch (e) {}
        return ok('Diagnostik: ' + logs.length + ' log, storage ' + (info.storage ? info.storage.kb + ' KB' : '?'), info);
    }

    function diagnosticsExport() {
        var d = diagnostics();
        var text = JSON.stringify(d.data, null, 2);
        var name = 'vtf-diagnostics-' + Date.now() + '.json';
        if (!download(name, text)) return bad('Unduhan diblokir.');
        return ok('Diagnostik diekspor: ' + name, { file: name });
    }

    // pasang penangkap error supaya Diagnostics punya isi
    function installLogCapture() {
        if (g.__vtfLogCapture) return;
        g.__vtfLogCapture = true;
        if (g.addEventListener) {
            g.addEventListener('error', function (e) {
                logPush('error', (e && e.message) || 'unknown error');
            });
            g.addEventListener('unhandledrejection', function (e) {
                logPush('reject', (e && e.reason && (e.reason.message || e.reason)) || 'unhandled rejection');
            });
        }
    }

    // --------------------------------------------------------------- ekspor


    // ============================================================ MOUNT UI
    // Panel Menu hanya "menitipkan" form ke DOM; semua aksi tetap lewat api di
    // bawah. Tidak ada state scene yang disimpan di sini (aturan #1 AGENTS_GUIDE).

    var hostEl = null;
    var outEl = null;

    function escHtml(s) {
        return String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function say(msg, kind) {
        var text = String(msg || '');
        if (outEl) {
            outEl.textContent = text;
            outEl.setAttribute('data-kind', kind || 'info');
        }
        if (typeof g.vtfNotify === 'function') g.vtfNotify(text, kind === 'error' ? 'error' : undefined);
        else notify(text);
    }

    function row(label, desc, control) {
        return '<div class="frow"><div class="fl"><b>' + escHtml(label) + '</b>' +
            (desc ? '<small>' + escHtml(desc) + '</small>' : '') + '</div>' + control + '</div>';
    }

    function optList(items, valueKey, labelKey) {
        return items.map(function (it) {
            var v = valueKey ? it[valueKey] : it;
            var l = labelKey ? it[labelKey] : it;
            return '<option value="' + escHtml(v) + '">' + escHtml(l) + '</option>';
        }).join('');
    }

    function refreshOptions() {
        if (!hostEl) return;
        var proj = hostEl.querySelector('#mfProj');
        if (proj) {
            var list = readArr(LS.projects);
            proj.innerHTML = list.length
                ? optList(list, 'id', 'name')
                : '<option value="">(belum ada proyek)</option>';
        }
        var pres = hostEl.querySelector('#mfPreset');
        if (pres) {
            var pl = readArr(LS.presets);
            pres.innerHTML = pl.length
                ? optList(pl, 'name', 'name')
                : '<option value="">(belum ada preset)</option>';
        }
        var ver = hostEl.querySelector('#mfVersion');
        if (ver) {
            var av = autosaveVersions();
            var rows = (av.data && av.data.versions) || [];
            ver.innerHTML = rows.length
                ? rows.map(function (r, i) { return '<option value="' + i + '">versi ' + (i + 1) + '</option>'; }).join('')
                : '<option value="">(belum ada)</option>';
        }
    }

    function template() {
        var themes = themeList();
        var tpl = templatesList();
        var assets = assetList();
        var themeRows = (themes.data && themes.data.themes) || [];
        var tplRows = (tpl.data && tpl.data.templates) || [];
        var assetRows = (assets.data && assets.data.assets) || [];

        return '' +
            '<details class="sec" id="menuFeatures">' +
            '  <summary class="sec-title">Alat &amp; Proyek</summary>' +
            '  <div class="sec-body">' +
            row('Simpan proyek', 'Scene saat ini ke penyimpanan lokal', '<button type="button" data-act="projectSave">Simpan</button>') +
            row('Proyek tersimpan', 'Muat, hapus, atau ekspor', '<select id="mfProj" aria-label="Proyek tersimpan"></select>') +
            '    <div class="grid3">' +
            '      <button type="button" data-act="projectLoad">Muat</button>' +
            '      <button type="button" data-act="projectDelete">Hapus</button>' +
            '      <button type="button" data-act="projectExport">Ekspor</button>' +
            '    </div>' +
            row('Preset objek', 'Posisi, skala, warna material terpilih', '<input id="mfPresetName" type="text" placeholder="nama preset" aria-label="Nama preset">') +
            '    <div class="grid3">' +
            '      <button type="button" data-act="presetSave">Simpan</button>' +
            '      <select id="mfPreset" aria-label="Preset tersimpan"></select>' +
            '      <button type="button" data-act="presetApply">Terapkan</button>' +
            '    </div>' +
            row('Template scene', 'Panggung bawaan', '<select id="mfTemplate" aria-label="Template">' + optList(tplRows, 'id', 'desc') + '</select>') +
            '    <div class="grid2"><button type="button" data-act="templateApply">Terapkan template</button>' +
            '    <button type="button" data-act="assetInsert">Sisipkan aset</button></div>' +
            row('Aset bawaan', 'Primitif & material siap pakai', '<select id="mfAsset" aria-label="Aset">' + optList(assetRows, 'id', 'name') + '</select>') +
            '  </div>' +
            '</details>' +
            '<details class="sec">' +
            '  <summary class="sec-title">Riwayat &amp; Autosave</summary>' +
            '  <div class="sec-body">' +
            row('Linimasa', 'Tandai langkah, mundur satu langkah', '<button type="button" data-act="timelinePush">Tandai</button>') +
            '    <div class="grid2"><button type="button" data-act="timelineUndo">Mundur 1</button>' +
            '    <button type="button" data-act="timelineList">Lihat daftar</button></div>' +
            row('Autosave', 'Simpan otomatis berkala', '<button type="button" data-act="autosaveToggle" id="mfAuto">Mulai</button>') +
            row('Versi autosave', 'Pulihkan versi lama', '<select id="mfVersion" aria-label="Versi autosave"></select>') +
            '    <div class="grid2"><button type="button" data-act="autosaveNow">Simpan sekarang</button>' +
            '    <button type="button" data-act="autosaveRestore">Pulihkan versi</button></div>' +
            '  </div>' +
            '</details>' +
            '<details class="sec">' +
            '  <summary class="sec-title">Ekspor, Impor, Cadangan</summary>' +
            '  <div class="sec-body">' +
            row('Ekspor wizard', 'JSON scene atau OBJ', '<select id="mfFormat" aria-label="Format ekspor"><option value="json">JSON</option><option value="obj">OBJ</option></select>') +
            '    <div class="grid2"><button type="button" data-act="exportWizard">Ekspor</button>' +
            '    <button type="button" data-act="importPick">Impor JSON</button></div>' +
            row('Cadangan', 'Semua proyek, preset, tema, scene', '<button type="button" data-act="backupCreate">Buat</button>') +
            '    <div class="grid2"><button type="button" data-act="backupPick">Pulihkan</button>' +
            '    <button type="button" data-act="shortcutsList">Pintasan</button></div>' +
            '  </div>' +
            '</details>' +
            '<details class="sec">' +
            '  <summary class="sec-title">Diagnostik</summary>' +
            '  <div class="sec-body">' +
            row('Performa', 'FPS, objek, draw call', '<button type="button" data-act="perf">Ukur</button>') +
            row('Kesehatan sistem', 'Versi, memori, konteks GPU', '<button type="button" data-act="diagnostics">Periksa</button>') +
            '    <div class="grid2"><button type="button" data-act="diagnosticsExport">Ekspor</button>' +
            '    <button type="button" data-act="helpTopics">Bantuan</button></div>' +
            row('Rekam layar', 'Belum tersedia di WebView', '<button type="button" class="soon" disabled aria-disabled="true">Segera hadir</button>') +
            '  </div>' +
            '</details>' +
            '<details class="sec">' +
            '  <summary class="sec-title">Tampilan</summary>' +
            '  <div class="sec-body">' +
            row('Tema', 'Aksen & permukaan panel', '<select id="mfTheme" aria-label="Tema">' + themeRows.map(function (t) { return '<option value="' + escHtml(t) + '">' + escHtml(t) + '</option>'; }).join('') + '</select>') +
            '    <button type="button" data-act="themeApply">Terapkan tema</button>' +
            '    <button type="button" data-act="about">Tentang aplikasi</button>' +
            '  </div>' +
            '</details>' +
            '<div class="note" data-role="mfOut" aria-live="polite">Pilih salah satu alat di atas.</div>';
    }

    function bind() {
        if (!hostEl || hostEl.dataset.bound === '1') return;
        hostEl.dataset.bound = '1';
        hostEl.addEventListener('click', function (e) {
            var b = e.target.closest && e.target.closest('[data-act]');
            if (!b) return;
            var act = b.getAttribute('data-act');
            var res = null;
            try {
                switch (act) {
                    case 'projectSave': res = projectSave(''); break;
                    case 'projectLoad': res = projectLoad(val('#mfProj')); break;
                    case 'projectDelete': res = projectDelete(val('#mfProj')); break;
                    case 'projectExport': res = projectExport(val('#mfProj')); break;
                    case 'presetSave': res = presetSave(val('#mfPresetName') || 'Preset ' + Date.now().toString(36), 'object'); break;
                    case 'presetApply': res = presetApply(val('#mfPreset')); break;
                    case 'templateApply': res = templateApply(val('#mfTemplate')); break;
                    case 'assetInsert': res = assetInsert(val('#mfAsset')); break;
                    case 'timelinePush': res = timelinePush('manual'); break;
                    case 'timelineUndo': res = timelineRewind(1); break;
                    case 'timelineList': res = timelineList(); break;
                    case 'autosaveToggle': res = toggleAutosave(b); break;
                    case 'autosaveNow': res = autosaveNow(); break;
                    case 'autosaveRestore': res = autosaveRestore(Number(val('#mfVersion')) || 0); break;
                    case 'exportWizard': res = exportWizard(val('#mfFormat')); break;
                    case 'importPick': pickFile('.json,.vtfproj,.json', importWizard); return;
                    case 'backupCreate': res = backupCreate(); break;
                    case 'backupPick': pickFile('.json', backupRestore); return;
                    case 'shortcutsList': res = shortcutsList(); break;
                    case 'perf': res = perfSnapshot(); break;
                    case 'diagnostics': res = diagnostics(); break;
                    case 'diagnosticsExport': res = diagnosticsExport(); break;
                    case 'helpTopics': res = helpShow('mulai'); break;
                    case 'themeApply': res = themeApply(val('#mfTheme')); break;
                    case 'about': res = about(); break;
                    default: return;
                }
            } catch (err) {
                res = { ok: false, message: 'Aksi gagal: ' + err.message };
            }
            if (res) say(res.message, res.ok ? 'ok' : 'error');
            refreshOptions();
        });
        refreshOptions();
    }

    function val(sel) {
        var el = hostEl && hostEl.querySelector(sel);
        return el ? el.value : '';
    }

    var autosaveTimer = null;

    function toggleAutosave(btn) {
        if (autosaveTimer) {
            clearInterval(autosaveTimer);
            autosaveTimer = null;
            if (btn) btn.textContent = 'Mulai';
            autosaveStop();
            return ok('Autosave dihentikan.');
        }
        autosaveStart(60);
        autosaveTimer = setInterval(function () { try { autosaveNow(); refreshOptions(); } catch (e) {} }, 60000);
        if (btn) btn.textContent = 'Stop';
        return ok('Autosave aktif tiap 60 detik.');
    }

    function pickFile(accept, handler) {
        var input = g.document.createElement('input');
        input.type = 'file';
        input.accept = accept;
        input.addEventListener('change', function () {
            var f = input.files && input.files[0];
            if (!f || !f.text) return;
            f.text().then(function (txt) {
                var res = handler(txt);
                if (res) say(res.message, res.ok ? 'ok' : 'error');
                refreshOptions();
            });
        });
        input.click();
    }

    function mount(host) {
        if (!host) return false;
        hostEl = host;
        host.innerHTML = template();
        outEl = host.querySelector('[data-role="mfOut"]');
        bind();
        return true;
    }

    function unmount() {
        if (autosaveTimer) clearInterval(autosaveTimer);
        autosaveTimer = null;
        hostEl = null;
        outEl = null;
    }

    var api = {
        version: VERSION,
        STORE_KEYS: LS,
        SCENE_TEMPLATES: SCENE_TEMPLATES,
        THEMES: THEMES,
        SHORTCUTS: SHORTCUTS,
        HELP: HELP,
        BUILTIN_ASSETS: BUILTIN_ASSETS,
        // project
        projectList: projectList, projectSave: projectSave, projectLoad: projectLoad,
        projectDelete: projectDelete, projectExport: projectExport,
        // asset / preset / template
        assetList: assetList, assetInsert: assetInsert,
        presetList: presetList, presetSave: presetSave, presetApply: presetApply,
        templatesList: templatesList, templateApply: templateApply,
        // timeline / autosave
        timelinePush: timelinePush, timelineList: timelineList, timelineRewind: timelineRewind,
        autosaveStart: autosaveStart, autosaveStop: autosaveStop, autosaveNow: autosaveNow,
        autosaveVersions: autosaveVersions, autosaveRestore: autosaveRestore,
        // io / model / tools
        exportWizard: exportWizard, importWizard: importWizard,
        modelList: modelList, modelOptimize: modelOptimize,
        toolpackList: toolpackList, toolpackImport: toolpackImport,
        // capture / perf / theme / keys
        recordStart: recordStart, recordStop: recordStop, screenshot: screenshot,
        perfSnapshot: perfSnapshot,
        themeApply: themeApply, themeList: themeList,
        shortcutsList: shortcutsList, shortcutBind: shortcutBind,
        // info
        about: about, helpTopics: helpTopics, helpShow: helpShow,
        backupCreate: backupCreate, backupRestore: backupRestore,
        diagnostics: diagnostics, diagnosticsExport: diagnosticsExport,
        logPush: logPush,
        // mount ke DOM (dipanggil panels_template.js)
        mount: mount, unmount: unmount, refreshOptions: refreshOptions,
        // util (dipakai test)
        safeName: safeName,
        captureScene: captureScene
    };

    installLogCapture();
    if (typeof g !== 'undefined' && g && g.document) {
        g.VtfMenu = api;
    } else {
        g.VtfMenu = api;
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
