/* ===== VTuber Forge — js/ai/image_to_3d_engine.js =====
 * FORCE VISION → IMAGE-TO-3D
 *
 * Masalah: Forced Vision hanya bisa MENDESKRIPSIKAN foto. Pengguna tetap harus
 * menyusun avatar sendiri dari nol. Modul ini menutup jarak itu: metrik gambar
 * (warna dominan, grid 3×3, rasio kulit, rasio aspek) diterjemahkan menjadi
 * SPEC 3D, lalu spec itu dibangun sebagai primitif di scene.
 *
 * Ini BUKAN model generatif 3D (tidak ada jaringan, tidak ada bobot). Ini
 * "prosedural dari gambar": warna + proporsi → kepala, badan, lengan, kaki,
 * rambut. Hasilnya kasar tapi jujur, deterministik, dan bisa diuji di Node.
 *
 * Alurnya:
 *   1. VtfVision.analyze(imageData)  → features terukur
 *   2. buildSpec(features)           → spec murni (tanpa DOM)
 *   3. apply(spec, host)             → objek nyata di scene (host bisa di-mock)
 *
 * Aturan penting:
 *   - Tidak pernah melempar error untuk gambar "aneh": selalu ada fallback
 *     minimal satu objek, supaya tombol "Bangun 3D" tidak pernah mati diam.
 *   - Gambar solid (satu warna ≥90 %) sengaja jadi SATU objek. Membuat enam
 *     bagian dari foto dinding polos hanya menghasilkan sampah di scene.
 */
(function (g) {
    'use strict';

    var VERSION = 'i2d/1';
    var LS_KEY = 'vtf.i2d.v1';

    var prefs = {
        mode: 'on',          // off | on — tombol tetap ada, off = tidak membangun
        autoBuild: false,    // bangun otomatis setiap kali gambar diunggah
        replaceScene: false  // kosongkan scene dulu sebelum membangun
    };

    // ------------------------------------------------------------ preferensi

    function readPrefs() {
        try {
            var raw = g.localStorage ? g.localStorage.getItem(LS_KEY) : null;
            var o = raw ? JSON.parse(raw) : null;
            if (o && typeof o === 'object') {
                if (o.mode === 'off' || o.mode === 'on') prefs.mode = o.mode;
                if (typeof o.autoBuild === 'boolean') prefs.autoBuild = o.autoBuild;
                if (typeof o.replaceScene === 'boolean') prefs.replaceScene = o.replaceScene;
            }
        } catch (e) { /* localStorage bisa diblokir */ }
        return prefs;
    }

    function savePrefs() {
        try { if (g.localStorage) g.localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch (e) {}
    }

    function mode() { return prefs.mode; }

    function setMode(m) {
        var v = String(m || '').toLowerCase();
        prefs.mode = v === 'off' ? 'off' : 'on';
        savePrefs();
        announce();
        return prefs.mode;
    }

    function autoBuild() { return prefs.autoBuild; }

    function setAutoBuild(on) {
        prefs.autoBuild = !!on;
        savePrefs();
        announce();
        return prefs.autoBuild;
    }

    function setReplaceScene(on) {
        prefs.replaceScene = !!on;
        savePrefs();
        return prefs.replaceScene;
    }

    function announce() {
        try {
            if (typeof document !== 'undefined' && document.dispatchEvent) {
                document.dispatchEvent(new CustomEvent('vtf:i2d', { detail: status() }));
            }
        } catch (e) {}
    }

    // ------------------------------------------------------------- utilitas

    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    function r2(v) { return Math.round(v * 100) / 100; }
    function r3(v) { return Math.round(v * 1000) / 1000; }

    /** Jarak warna sederhana 0..1 (dipakai untuk mendeteksi "rambut beda"). */
    function colorDistance(a, b) {
        if (!a || !b) return 1;
        var dr = (a.r || 0) - (b.r || 0), dg = (a.g || 0) - (b.g || 0), db = (a.b || 0) - (b.b || 0);
        return Math.sqrt(dr * dr + dg * dg + db * db) / 441.67;
    }

    function hexOf(c, fallback) {
        if (!c) return fallback || '#8a8f9c';
        if (c.hex) return c.hex;
        if (c.r !== undefined) {
            var h = function (n) { var s = Math.round(clamp(n, 0, 255)).toString(16); return s.length < 2 ? '0' + s : s; };
            return '#' + h(c.r) + h(c.g) + h(c.b);
        }
        return fallback || '#8a8f9c';
    }

    /** Grid 3×3 → objek {t:[3], m:[3], b:[3], bg} agar kode mudah dibaca. */
    function rows(features) {
        var grid = (features && features.grid3x3) || [];
        var cell = function (i) { return grid[i] || { hex: '#808080', r: 128, g: 128, b: 128 }; };
        return {
            t: [cell(0), cell(1), cell(2)],
            m: [cell(3), cell(4), cell(5)],
            b: [cell(6), cell(7), cell(8)],
            cell: cell
        };
    }


    // ------------------------------------------------------- proporsi figur
    /* Versi pertama memakai satu resep proporsi (1:6,5) untuk semua gambar,
     * jadi potret close-up chibi dan foto badan penuh keluar dengan bentuk yang
     * sama. `portraitPlan` membaca tiga sinyal murah yang sudah dihitung
     * `VtfVision.analyze` — rasio kulit, kontras kolom tengah vs pinggir, dan
     * kerapatan tepi — untuk memilih kelas proporsi, lalu mengembalikan angka
     * ABSOLUT supaya pemanggil tidak perlu mengalikan lagi. */

    var PORTRAIT_STYLES = {
        chibi:     { head: 0.235, leg: 0.36, shoulder: 0.50 },
        stylized:  { head: 0.190, leg: 0.41, shoulder: 0.58 },
        realistic: { head: 0.155, leg: 0.46, shoulder: 0.62 }
    };

    /**
     * @param {object} features keluaran VtfVision.analyze
     * @param {{height?:number, wide?:number}} [opts]
     */
    function portraitPlan(features, opts) {
        var o = opts || {};
        var f = features || {};
        var grid = rows(f);
        var H = clamp(Number(o.height) || 1.8, 1.2, 2.4);
        var wide = clamp(Number(o.wide) || Number(f.aspect) || 1, 0.4, 2.4);

        var skin = clamp(Number(f.skinRatio || 0), 0, 0.7);
        var sideContrast = (colorDistance(grid.m[1], grid.m[0]) + colorDistance(grid.m[1], grid.m[2])) / 2;
        var edges = Number(f.edgeDensity || 0);

        // Kulit mendominasi frame = wajah memenuhi layar (potret dekat/chibi).
        var style = skin >= 0.30 ? 'chibi' : skin >= 0.18 ? 'stylized' : 'realistic';
        var profile = PORTRAIT_STYLES[style];
        var notes = ['proporsi ' + style + ' (kulit ' + Math.round(skin * 100) + '%)'];

        // Bahu: beda warna antara kolom tengah dan pinggir menandakan lengan
        // atau pakaian yang mengisi sisi frame.
        var shoulder = clamp(profile.shoulder * wide * (0.85 + sideContrast * 0.55), 0.40, 0.95);
        if (sideContrast > 0.25) notes.push('bahu dilebarkan: sisi frame berbeda warna');

        var headH = H * profile.head;
        // Kepala tidak pernah lebih besar dari 1,6× dasar, sekecil apa pun
        // gambar — model 3D dengan kepala raksasa terlihat seperti bug.
        var headSize = clamp(headH * (0.92 + skin * 0.45), headH * 0.8, headH * 1.6);
        var hipY = H * profile.leg;
        var bodyTop = H * (1 - profile.head * 1.35);
        if (bodyTop <= hipY + 0.1) bodyTop = hipY + H * 0.18;

        // Rambut dianggap ada bila pita atas cukup beda dari pita tengah.
        var hairDiff = colorDistance(grid.t[1], grid.m[1]);
        var hasHair = hairDiff > 0.16 || (edges > 0.12 && hairDiff > 0.10);

        return {
            style: style,
            height: r2(H),
            headFrac: profile.head,
            headSize: r2(headSize),
            hipY: r2(hipY),
            bodyTop: r2(bodyTop),
            shoulder: r2(shoulder),
            hasHair: hasHair,
            hairDiff: r3(hairDiff),
            sideContrast: r3(sideContrast),
            colors: {
                hair: hexOf(grid.t[1], '#3a2f46'),
                skin: hexOf(grid.m[1], '#e8c4a0'),
                torso: hexOf(grid.m[1], '#4b7be0'),
                legs: hexOf(grid.b[1], '#2f3542'),
                shoulders: hexOf(grid.m[0], '#c9a17e')
            },
            notes: notes
        };
    }

    // --------------------------------------------------------- klasifikasi

    /**
     * Jenis gambar → menentukan bentuk spec.
     *   solid    — satu warna mendominasi (≥90 %) atau kontras nyaris nol
     *   figure   — ada subjek vertikal di tengah (kandidat wajah/tubuh)
     *   shape    — ada 2+ warna jelas tapi bukan figur (objek/produk)
     *   fallback — terlalu berisik; tetap hasilkan satu objek jujur
     */
    function classify(features) {
        if (!features || !features.dominant || !features.dominant.length) return 'fallback';
        var top = features.dominant[0];
        var contrast = Number(features.contrast || 0);
        if ((top.share || 0) >= 0.9 || contrast < 0.02) return 'solid';

        var grid = rows(features);
        // Subjek vertikal: kolom tengah beda dari kolom pinggir, DAN ada
        // kandidat kulit/wajah di sepertiga tengah, ATAU tepi cukup padat.
        var centerVsSide = (colorDistance(grid.m[1], grid.m[0]) + colorDistance(grid.m[1], grid.m[2])) / 2;
        var skin = Number(features.skinRatio || 0);
        if (skin >= 0.10 && centerVsSide > 0.08) return 'figure';
        if (skin >= 0.22) return 'figure';
        if ((features.edgeDensity || 0) >= 0.05 && centerVsSide > 0.18) return 'figure';
        if ((features.dominant || []).length >= 2) return 'shape';
        return 'fallback';
    }

    // ------------------------------------------------------------- spec 3D

    /**
     * Susun spec 3D dari fitur gambar. Fungsi murni — tidak menyentuh DOM.
     * @param {object} features keluaran VtfVision.analyze
     * @param {{height?:number, withHair?:boolean}} [opts]
     * @returns {object} spec {version, kind, parts[], palette, stats, notes[]}
     */
    function buildSpec(features, opts) {
        var o = opts || {};
        if (!features || typeof features !== 'object') {
            throw new Error('features kosong — jalankan VtfVision.analyze() dulu');
        }
        var kind = classify(features);
        var grid = rows(features);
        var dom = features.dominant || [];
        var aspect = Number(features.aspect || 1) || 1;
        // Lebar:tinggi gambar menentukan lebar objek; dijepit agar avatar tidak
        // pernah jadi papan reklame.
        var wide = clamp(aspect, 0.4, 2.4);

        var palette = {
            hair: hexOf(grid.t[1], '#3a2f46'),
            skin: hexOf(grid.m[1], '#e8c4a0'),
            body: hexOf(grid.m[1], '#4b7be0'),
            armL: hexOf(grid.m[0], '#c9a17e'),
            armR: hexOf(grid.m[2], '#c9a17e'),
            legL: hexOf(grid.b[0], '#2f3542'),
            legR: hexOf(grid.b[2], '#2f3542'),
            accent: hexOf(dom[1] || dom[0], '#8c73d9'),
            background: hexOf(grid.t[0], '#1b1e26')
        };

        var parts = [];
        var notes = [];
        var H = clamp(Number(o.height) || 1.8, 1.2, 2.4);

        if (kind === 'solid') {
            var only = hexOf(dom[0], '#e04b5a');
            parts.push({
                role: 'body', type: 'box', name: 'Blok_3D',
                color: only,
                pos: [0, r2(H * 0.25), 0],
                scale: [r2(0.7 * wide), r2(H * 0.5), r2(0.7 * wide)],
                rot: [0, 0, 0]
            });
            notes.push('gambar hampir satu warna — dibuat satu blok utuh, bukan anatomi palsu');
        } else if (kind === 'figure') {
            // Proporsi dipilih per gambar (chibi/stylized/realistic) — lihat
            // portraitPlan. Angka di bawah ini absolut, bukan fraksi lagi.
            var plan = portraitPlan(features, { height: H, wide: wide });
            var headScale = plan.headSize;
            var shoulder = plan.shoulder;
            var hipY = plan.hipY;
            var bodyTop = plan.bodyTop;
            palette.hair = plan.colors.hair;
            palette.skin = plan.colors.skin;
            notes = notes.concat(plan.notes);

            parts.push({
                role: 'legL', type: 'capsule', name: 'Kaki_Kiri',
                color: palette.legL,
                pos: [-r2(shoulder * 0.22), r2(H * 0.2), 0],
                scale: [r2(headScale * 0.34), r2(H * 0.2), r2(headScale * 0.34)],
                rot: [0, 0, 0]
            });
            parts.push({
                role: 'legR', type: 'capsule', name: 'Kaki_Kanan',
                color: palette.legR,
                pos: [r2(shoulder * 0.22), r2(H * 0.2), 0],
                scale: [r2(headScale * 0.34), r2(H * 0.2), r2(headScale * 0.34)],
                rot: [0, 0, 0]
            });
            parts.push({
                role: 'body', type: 'capsule', name: 'Badan',
                color: palette.body,
                pos: [0, r2((hipY + bodyTop) / 2), 0],
                scale: [r2(shoulder * 0.5), r2((bodyTop - hipY) / 2), r2(shoulder * 0.34)],
                rot: [0, 0, 0]
            });
            parts.push({
                role: 'armL', type: 'capsule', name: 'Lengan_Kiri',
                color: palette.armL,
                pos: [-r2(shoulder * 0.62), r2(bodyTop - H * 0.12), 0],
                scale: [r2(headScale * 0.3), r2(H * 0.16), r2(headScale * 0.3)],
                rot: [0, 0, 8]
            });
            parts.push({
                role: 'armR', type: 'capsule', name: 'Lengan_Kanan',
                color: palette.armR,
                pos: [r2(shoulder * 0.62), r2(bodyTop - H * 0.12), 0],
                scale: [r2(headScale * 0.3), r2(H * 0.16), r2(headScale * 0.3)],
                rot: [0, 0, -8]
            });
            parts.push({
                role: 'head', type: 'sphere', name: 'Kepala',
                color: palette.skin,
                pos: [0, r2(bodyTop + headScale * 0.95), 0],
                scale: [r2(headScale), r2(headScale * 1.05), r2(headScale)],
                rot: [0, 0, 0]
            });

            // Rambut hanya bila warna atas jelas berbeda dari warna wajah —
            // kalau sama, menambah bola gelap hanya membuat kepala bengkak.
            var hairDiff = plan.hairDiff;
            if (o.withHair !== false && plan.hasHair) {
                parts.push({
                    role: 'hair', type: 'sphere', name: 'Rambut',
                    color: palette.hair,
                    pos: [0, r2(bodyTop + headScale * 1.15), r2(-headScale * 0.05)],
                    scale: [r2(headScale * 1.06), r2(headScale * 0.92), r2(headScale * 1.06)],
                    rot: [0, 0, 0]
                });
                notes.push('rambut terdeteksi dari warna atas yang berbeda (beda ' + Math.round(hairDiff * 100) + '%)');
            }
        } else if (kind === 'shape') {
            // Objek/produk: dua blok (badan + alas) dengan warna dua teratas.
            var c0 = hexOf(dom[0], '#8c73d9');
            var c1 = hexOf(dom[1] || dom[0], '#4b7be0');
            parts.push({
                role: 'body', type: 'box', name: 'Objek_Utama',
                color: c0,
                pos: [0, r2(H * 0.28), 0],
                scale: [r2(0.6 * wide), r2(H * 0.28), r2(0.6 * wide)],
                rot: [0, 0, 0]
            });
            parts.push({
                role: 'top', type: 'sphere', name: 'Bagian_Atas',
                color: c1,
                pos: [0, r2(H * 0.62), 0],
                scale: [r2(0.28 * wide), r2(0.28), r2(0.28 * wide)],
                rot: [0, 0, 0]
            });
            notes.push('bukan figur — dibuat objek dua bagian dari dua warna teratas');
        } else {
            parts.push({
                role: 'body', type: 'sphere', name: 'Objek_Fallback',
                color: hexOf(dom[0], '#8a8f9c'),
                pos: [0, r2(H * 0.25), 0],
                scale: [r2(0.5 * wide), r2(0.5), r2(0.5 * wide)],
                rot: [0, 0, 0]
            });
            notes.push('gambar terlalu berisik untuk dipetakan — satu objek fallback dibuat');
        }

        // Kepercayaan: seberapa konsisten sinyal yang dipakai. Bukan angka
        // ajaib — rumusnya sederhana dan dilaporkan apa adanya di UI.
        var confidence = kind === 'fallback' ? 0.2
            : kind === 'solid' ? 0.95
                : kind === 'figure' ? clamp(0.45 + (features.skinRatio || 0) * 1.2 + (features.edgeDensity || 0), 0.3, 0.95)
                    : 0.55;

        return {
            version: VERSION,
            ok: true,
            kind: kind,
            palette: palette,
            parts: parts,
            stats: {
                parts: parts.length,
                colors: (features.dominant || []).length,
                aspect: r2(aspect),
                skinRatio: r3(features.skinRatio || 0),
                edgeDensity: r3(features.edgeDensity || 0),
                confidence: r2(confidence)
            },
            notes: notes
        };
    }

    // ------------------------------------------------------------- eksekusi

    /** Host bawaan: objek nyata di scene (butuh window.addObj dari editor). */
    function defaultHost() {
        var w = (typeof window !== 'undefined') ? window : g;
        return {
            addObj: typeof w.addObj === 'function' ? function (t, n) { return w.addObj(t, n); } : null,
            clear: function () {
                try {
                    var arr = (w.S && w.S.objects) ? w.S.objects.slice() : [];
                    arr.forEach(function (e) { try { e.destroy(); } catch (err) {} });
                    if (w.S) { w.S.objects = []; w.S.selected = null; }
                } catch (e) {}
            },
            snapshot: function () { try { if (typeof w.snapshot === 'function') w.snapshot(); } catch (e) {} },
            setColor: function (e, hex) {
                try {
                    var m = e && e.render && e.render.material;
                    if (!m) return false;
                    if (w.pc && w.pc.Color) {
                        var intv = parseInt(String(hex).replace('#', ''), 16);
                        m.diffuse = new w.pc.Color(((intv >> 16) & 255) / 255, ((intv >> 8) & 255) / 255, (intv & 255) / 255);
                        if (typeof m.update === 'function') m.update();
                        return true;
                    }
                    return false;
                } catch (err) { return false; }
            }
        };
    }

    /**
     * Bangun objek dari spec.
     * @param {object} spec keluaran buildSpec
     * @param {object} [host] {addObj, setColor, clear, snapshot} — bisa di-mock
     * @returns {{ok:boolean, created:string[], errors:string[], spec:object}}
     */
    function apply(spec, host) {
        var h = host || defaultHost();
        var out = { ok: true, created: [], errors: [], spec: spec };
        if (!spec || !spec.parts || !spec.parts.length) {
            return { ok: false, created: [], errors: ['spec kosong'], spec: spec };
        }
        if (!h || typeof h.addObj !== 'function') {
            return { ok: false, created: [], errors: ['editor tidak siap (addObj tidak tersedia)'], spec: spec };
        }
        if (prefs.replaceScene && typeof h.clear === 'function') { try { h.clear(); } catch (e) {} }
        if (typeof h.snapshot === 'function') { try { h.snapshot(); } catch (e) {} }

        spec.parts.forEach(function (p) {
            var ent = null;
            try {
                ent = h.addObj(p.type, p.name);
            } catch (e) {
                out.errors.push(p.name + ': ' + (e && e.message || e));
                return;
            }
            if (!ent) {
                out.errors.push(p.name + ': objek tidak dibuat');
                return;
            }
            try {
                if (typeof ent.setPosition === 'function') ent.setPosition(p.pos[0], p.pos[1], p.pos[2]);
                if (typeof ent.setLocalScale === 'function') ent.setLocalScale(p.scale[0], p.scale[1], p.scale[2]);
                if (p.rot && typeof ent.setEulerAngles === 'function') ent.setEulerAngles(p.rot[0], p.rot[1], p.rot[2]);
                if (typeof h.setColor === 'function') h.setColor(ent, p.color);
                out.created.push(p.name);
            } catch (e) {
                out.errors.push(p.name + ': ' + (e && e.message || e));
            }
        });

        out.ok = out.created.length > 0;
        try {
            var w = (typeof window !== 'undefined') ? window : g;
            if (typeof w.updateTree === 'function') w.updateTree();
        } catch (e) {}
        return out;
    }

    /** buildSpec + apply dalam satu panggilan. */
    function build(features, host, opts) {
        var spec = buildSpec(features, opts);
        var res = apply(spec, host);
        res.spec = spec;
        return res;
    }

    // --------------------------------------------------------------- status

    function readout() {
        if (prefs.mode === 'off') return 'Image-to-3D: Off';
        var parts = ['Image-to-3D: Aktif'];
        if (prefs.autoBuild) parts.push('auto-build saat unggah');
        return parts.join(' · ');
    }

    function status() {
        return {
            version: VERSION,
            mode: prefs.mode,
            autoBuild: prefs.autoBuild,
            replaceScene: prefs.replaceScene,
            readout: readout()
        };
    }

    /** Ringkasan satu baris untuk bubble/panel: "6 objek · figure · 85 %". */
    function summaryText(spec) {
        if (!spec || !spec.stats) return '';
        var label = spec.kind === 'figure' ? 'figur' : spec.kind === 'solid' ? 'solid' : spec.kind === 'shape' ? 'objek' : 'fallback';
        return spec.stats.parts + ' objek · ' + label + ' · keyakinan ' + Math.round(spec.stats.confidence * 100) + ' %';
    }

    /** Model panel "Analisis gambar → 3D" (dipakai UI & uji). */
    function panelModel(spec) {
        if (!spec) return null;
        return {
            kind: spec.kind,
            summary: summaryText(spec),
            palette: spec.palette,
            parts: (spec.parts || []).map(function (p) {
                return { role: p.role, type: p.type, name: p.name, color: p.color };
            }),
            stats: spec.stats,
            notes: spec.notes || []
        };
    }

    readPrefs();

    var api = {
        VERSION: VERSION,
        readPrefs: readPrefs,
        savePrefs: savePrefs,
        mode: mode,
        setMode: setMode,
        autoBuild: autoBuild,
        setAutoBuild: setAutoBuild,
        setReplaceScene: setReplaceScene,
        classify: classify,
        portraitPlan: portraitPlan,
        PORTRAIT_STYLES: PORTRAIT_STYLES,
        buildSpec: buildSpec,
        apply: apply,
        build: build,
        summaryText: summaryText,
        panelModel: panelModel,
        status: status,
        readout: readout
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfImageTo3d = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
