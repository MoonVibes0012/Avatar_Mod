/* ===== VTuber Forge — js/ai/vision_upload.js =====
 * UI + state untuk Forced Vision: memilih foto, menganalisisnya di perangkat,
 * lalu mengirim hasil analisis ke model teks (lihat js/ai/vision_agent.js).
 *
 * Kenapa modul terpisah:
 *   vision_agent.js sengaja murni (bisa diuji di Node tanpa DOM). Semua hal
 *   "kotor" — input file, canvas, thumbnail, toast, localStorage — ada di sini.
 *
 * Tiga titik masuk (semua memanggil pick()):
 *   1. tombol 📷 Upload di toolbar input chat   (data-vision-pick="input")
 *   2. tombol ikon 📷 di header chat            (data-vision-pick="header")
 *   3. section Vision di panel AI Settings      (data-vision-pick="settings")
 *
 * Mode:
 *   native  → model punya proyektor visual; gambar dikirim apa adanya
 *   forced  → model teks; metrik kanvas disuntik sebagai blok [GAMBAR: …]
 *   auto    → dipilih dari metadata model (default)
 */
(function (g) {
    'use strict';

    var LS_MODE = 'vtf.vision.mode.v1';
    var MODES = ['native', 'forced', 'auto'];
    var MODE_LABEL = { native: 'Native', forced: 'Forced', auto: 'Auto' };
    var MAX_BYTES = 12 * 1024 * 1024;      // 12 MB — cukup untuk foto HP
    var MAX_EDGE = 96;                      // sisi analisis (cepat, tetap akurat)
    var ACCEPT = /^image\/(png|jpe?g|webp|gif|bmp)$/i;

    var state = {
        file: null,
        name: '',
        size: 0,
        mime: '',
        objectUrl: '',
        features: null,
        analyzing: false,
        error: null,
        source: ''
    };

    /**
     * Ambil modul vision_agent. Di browser ia global (VtfVision); di Node
     * (unit test) ia di-require, karena modul itu mengekspor CommonJS lebih
     * dulu sebelum menempel ke global.
     */
    function vision() {
        if (g.VtfVision) return g.VtfVision;
        if (typeof module === 'object' && module.exports && typeof require === 'function') {
            try { return require('./vision_agent.js'); } catch (e) { return null; }
        }
        return null;
    }

    // ------------------------------------------------------------- preferensi

    function readMode() {
        try {
            var m = localStorage.getItem(LS_MODE);
            if (MODES.indexOf(m) >= 0) return m;
        } catch (e) { /* localStorage bisa diblokir */ }
        return 'auto';
    }

    function setMode(mode) {
        var m = String(mode || '').toLowerCase();
        if (MODES.indexOf(m) < 0) return false;
        try { localStorage.setItem(LS_MODE, m); } catch (e) {}
        paintBadge();
        try {
            document.dispatchEvent(new CustomEvent('vtf:vision-mode', { detail: { mode: m } }));
        } catch (e) {}
        return true;
    }

    function cycleMode() {
        var i = MODES.indexOf(readMode());
        setMode(MODES[(i + 1) % MODES.length]);
        return readMode();
    }

    /** Mode efektif untuk model yang sedang dimuat. */
    function effectiveMode(modelInfo) {
        var req = readMode();
        var V = vision();
        if (V && typeof V.resolveMode === 'function') return V.resolveMode(req, modelInfo || currentModel());
        return req === 'native' ? 'forced' : req;
    }

    function currentModel() {
        try {
            if (g.VtfAiModels && typeof g.VtfAiModels.modelName === 'function') {
                return { name: g.VtfAiModels.modelName() || '' };
            }
        } catch (e) {}
        return { name: '' };
    }

    // ------------------------------------------------------------ validasi

    /**
     * Validasi berkas sebelum dipakai. Dipisah supaya bisa diuji tanpa DOM.
     * @returns {{ok:boolean, error?:string}}
     */
    function validate(file) {
        if (!file) return { ok: false, error: 'Tidak ada berkas dipilih.' };
        var type = String(file.type || '');
        var size = Number(file.size || 0);
        if (!ACCEPT.test(type)) {
            return { ok: false, error: 'Format tidak didukung (' + (type || 'tidak dikenal') + '). Pakai JPG, PNG, WEBP, GIF, atau BMP.' };
        }
        if (size <= 0) return { ok: false, error: 'Berkas kosong.' };
        if (size > MAX_BYTES) {
            return { ok: false, error: 'Gambar terlalu besar (' + (size / 1048576).toFixed(1) + ' MB, batas 12 MB).' };
        }
        return { ok: true };
    }

    // -------------------------------------------------------------- decode

    function decode(file) {
        if (typeof document === 'undefined') return Promise.reject(new Error('DOM tidak tersedia'));
        if (g.createImageBitmap) {
            return g.createImageBitmap(file).catch(function () { return decodeViaImg(file); });
        }
        return decodeViaImg(file);
    }

    function decodeViaImg(file) {
        return new Promise(function (resolve, reject) {
            var url = URL.createObjectURL(file);
            var img = new Image();
            img.onload = function () { resolve(img); };
            img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Gambar tidak bisa dibaca')); };
            img.src = url;
        });
    }

    /**
     * Kecilkan ke MAX_EDGE lalu ambil ImageData — 96×96 = 9.216 piksel.
     * Data URL ikut dikembalikan: bubble chat butuh thumbnail permanen,
     * sedangkan object URL di-revoke saat state dibersihkan.
     */
    function toImageData(source) {
        var w = source.width || source.naturalWidth || 1;
        var h = source.height || source.naturalHeight || 1;
        var scale = Math.min(1, MAX_EDGE / Math.max(w, h));
        var tw = Math.max(8, Math.round(w * scale));
        var th = Math.max(8, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = tw; canvas.height = th;
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(source, 0, 0, tw, th);
        var dataUrl = '';
        try { dataUrl = canvas.toDataURL('image/jpeg', 0.72); } catch (e) { dataUrl = ''; }
        return { imageData: ctx.getImageData(0, 0, tw, th), dataUrl: dataUrl };
    }

    function thumbUrl(file) {
        if (g.URL && URL.createObjectURL) {
            try { return URL.createObjectURL(file); } catch (e) {}
        }
        return '';
    }

    // ------------------------------------------------------------ analisis

    /**
     * Analisis penuh satu berkas: validasi → decode → metrik → (opsional) OCR.
     * @returns {Promise<{ok:boolean, features?:object, error?:string}>}
     */
    async function analyzeFile(file) {
        var v = validate(file);
        if (!v.ok) return { ok: false, error: v.error };
        var V = vision();
        if (!V) return { ok: false, error: 'Modul vision belum dimuat.' };
        try {
            var src = await decode(file);
            var canvasOut = toImageData(src);
            var data = canvasOut.imageData;
            var features = V.analyze(data);
            features.thumb = canvasOut.dataUrl;
            // OCR hanya kalau hook tersedia; jangan menggagalkan analisis.
            try {
                var t = await V.ocr(data, {});
                if (t && t.ok && t.text) { features.ocrText = t.text; features.ocrOk = true; }
                else features.ocrOk = false;
            } catch (e) { features.ocrOk = false; }
            features.fileName = file.name || 'gambar';
            features.fileSize = file.size || 0;
            features.mime = file.type || '';
            return { ok: true, features: features };
        } catch (err) {
            return { ok: false, error: 'Gagal membaca gambar: ' + (err && err.message || err) };
        }
    }

    // ---------------------------------------------------------------- state

    function reset() {
        if (state.objectUrl) {
            try { URL.revokeObjectURL(state.objectUrl); } catch (e) {}
        }
        state = {
            file: null, name: '', size: 0, mime: '', objectUrl: '', dataUrl: '',
            features: null, analyzing: false, error: null, source: ''
        };
        paintPreview();
        paintBadge();
        return state;
    }

    function snapshot() {
        return {
            hasImage: !!state.features,
            analyzing: !!state.analyzing,
            name: state.name,
            size: state.size,
            mime: state.mime,
            objectUrl: state.objectUrl,
            dataUrl: state.dataUrl || (state.features && state.features.thumb) || '',
            features: state.features,
            error: state.error
        };
    }

    // -------------------------------------------------------------- DOM

    var inputEl = null;
    var pendingSource = '';

    function ensureInput() {
        if (inputEl || typeof document === 'undefined') return inputEl;
        inputEl = document.createElement('input');
        inputEl.type = 'file';
        inputEl.id = 'vtfVisionInput';
        inputEl.accept = 'image/*';
        inputEl.setAttribute('aria-hidden', 'true');
        inputEl.tabIndex = -1;
        inputEl.style.position = 'fixed';
        inputEl.style.left = '-9999px';
        inputEl.style.width = '1px';
        inputEl.style.height = '1px';
        inputEl.addEventListener('change', function () {
            var f = inputEl.files && inputEl.files[0];
            inputEl.value = '';           // agar berkas yang sama bisa dipilih lagi
            if (!f) {                      // batal → state tetap bersih
                pendingSource = '';
                paintPreview();
                return;
            }
            handleFile(f, pendingSource);
        });
        document.body.appendChild(inputEl);
        return inputEl;
    }

    /** Buka pemilih berkas. `source` hanya untuk telemetri/analitik UI. */
    function pick(source) {
        if (state.analyzing) {
            toast('Tunggu, gambar sedang dianalisis…');
            return false;
        }
        pendingSource = source || 'input';
        var el = ensureInput();
        if (!el) return false;
        try { el.click(); } catch (e) { toast('Pemilih berkas tidak tersedia.'); return false; }
        return true;
    }

    /**
     * Proses berkas yang sudah dipilih (dipanggil dari change handler atau
     * langsung oleh test dengan objek File/Blob).
     */
    async function handleFile(file, source) {
        state.error = null;
        var v = validate(file);
        if (!v.ok) {
            state.error = v.error;
            reset();
            state.error = v.error;
            toast('⚠ ' + v.error, 'error');
            return { ok: false, error: v.error };
        }
        if (state.objectUrl) { try { URL.revokeObjectURL(state.objectUrl); } catch (e) {} }
        state.file = file;
        state.name = file.name || 'gambar';
        state.size = file.size || 0;
        state.mime = file.type || '';
        state.objectUrl = thumbUrl(file);
        state.source = source || '';
        state.analyzing = true;
        state.features = null;
        paintPreview();
        paintBadge();

        var res = await analyzeFile(file);
        state.analyzing = false;
        if (!res.ok) {
            state.error = res.error;
            toast('⚠ ' + res.error, 'error');
            paintPreview();
            return res;
        }
        state.features = res.features;
        state.dataUrl = (res.features && res.features.thumb) || '';
        paintPreview();
        paintBadge();
        toast('✓ Gambar siap: ' + state.name + ' (' + kb(state.size) + ')');
        // Auto-build 3D (opsional, default mati): pengguna yang menyalakannya
        // ingin satu langkah, bukan dua.
        if (g.VtfImageTo3d && typeof g.VtfImageTo3d.autoBuild === 'function' && g.VtfImageTo3d.autoBuild()) {
            try {
                var built = g.VtfImageTo3d.build(res.features);
                if (built && built.ok) toast('🧊 ' + built.created.length + ' objek 3D dibuat dari gambar');
            } catch (e) { /* jangan gagalkan unggahan karena auto-build */ }
        }
        return res;
    }

    function kb(n) {
        var v = Number(n || 0);
        return v >= 1048576 ? (v / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(v / 1024)) + ' KB';
    }

    function toast(msg, kind) {
        if (g.vtfNotify) { g.vtfNotify(msg, kind === 'error' ? 'error' : undefined); return; }
        if (g.VtfMotion && g.VtfMotion.toast) { g.VtfMotion.toast(msg); return; }
        if (typeof console !== 'undefined') console.log('[vision] ' + msg);
    }

    // --------------------------------------------------------- preview chat

    /** Tempat preview thumbnail di chat popup (dibuat chat_popup.js). */
    function previewHost() {
        return typeof document !== 'undefined' ? document.getElementById('vtfVisionPreview') : null;
    }

    function paintPreview() {
        var host = previewHost();
        if (!host) return;
        if (!state.file && !state.error) {
            host.hidden = true;
            host.innerHTML = '';
            return;
        }
        host.hidden = false;
        if (state.error && !state.file) {
            host.innerHTML = '<div class="vtf-vp-err">⚠ ' + esc(state.error) + '</div>';
            return;
        }
        var thumb = state.objectUrl
            ? '<img class="vtf-vp-img" src="' + esc(state.objectUrl) + '" alt="Pratinjau ' + esc(state.name) + '">'
            : '<div class="vtf-vp-img vtf-vp-ph"></div>';
        var status = state.analyzing
            ? '<span class="vtf-vp-spin" aria-hidden="true"></span> Menganalisis…'
            : (state.features
                ? state.features.width + '×' + state.features.height + ' · ' + (state.features.dominant || []).length + ' warna'
                : '');
        host.innerHTML =
            thumb +
            '<div class="vtf-vp-meta">' +
            '  <b>' + esc(shortName(state.name)) + '</b>' +
            '  <small>' + esc(kb(state.size)) + ' · ' + esc(state.mime) + '</small>' +
            '  <span class="vtf-vp-status">' + status + '</span>' +
            '</div>' +
            '<button type="button" class="vtf-vp-x" data-vision-clear="1" aria-label="Batal gambar" title="Batal gambar">✕</button>';
    }

    function shortName(n) {
        var s = String(n || 'gambar');
        return s.length > 22 ? s.slice(0, 10) + '…' + s.slice(-9) : s;
    }

    // -------------------------------------------------------- badge mode

    function badgeText() {
        return 'Vision: ' + (MODE_LABEL[readMode()] || 'Auto');
    }

    function paintBadge() {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('[data-vision-badge]').forEach(function (el) {
            var m = readMode();
            // "+3D" hanya muncul bila Image-to-3D benar-benar aktif — badge
            // harus mencerminkan kemampuan, bukan sekadar ada tombolnya.
            var i2d = g.VtfImageTo3d;
            var with3d = !!(i2d && typeof i2d.mode === 'function' && i2d.mode() === 'on');
            el.textContent = badgeText() + (with3d ? ' +3D' : '');
            el.setAttribute('data-mode', m);
            el.setAttribute('data-i2d', with3d ? 'on' : 'off');
            el.setAttribute('aria-label', 'Mode vision: ' + (MODE_LABEL[m] || 'Auto') + (with3d ? ' + bangun 3D' : '') + '. Ketuk untuk ganti.');
            el.title = 'Mode vision: ' + (MODE_LABEL[m] || 'Auto') + (with3d ? ' + bangun 3D' : '') +
                ' — ketuk untuk ganti Native / Forced / Auto';
        });
        document.querySelectorAll('[data-vision-seg]').forEach(function (b) {
            var on = b.getAttribute('data-vision-seg') === readMode();
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        var info = document.getElementById('vtfVisionModeInfo');
        if (info) {
            var eff = effectiveMode();
            info.textContent = readMode() === 'forced' || (readMode() === 'auto' && eff === 'forced')
                ? 'Forced Vision aktif — gambar dianalisis di perangkat lalu dikirim ke LLM sebagai metrik.'
                : readMode() === 'native'
                    ? 'Native Vision — gambar dikirim langsung; hanya untuk model dengan proyektor visual.'
                    : 'Auto — mode dipilih dari metadata model (model teks → Forced).';
        }
    }

    /** Klik pada elemen apa pun ber-atribut data-vision-* (delegasi global). */
    function bindGlobal() {
        if (typeof document === 'undefined' || bindGlobal.done) return;
        bindGlobal.done = true;
        document.addEventListener('click', function (e) {
            var t = e.target;
            if (!t || !t.closest) return;
            var pickEl = t.closest('[data-vision-pick]');
            if (pickEl) {
                e.preventDefault();
                pick(pickEl.getAttribute('data-vision-pick'));
                return;
            }
            var clearEl = t.closest('[data-vision-clear]');
            if (clearEl) {
                e.preventDefault();
                reset();
                return;
            }
            var badge = t.closest('[data-vision-badge]');
            if (badge) {
                e.preventDefault();
                cycleMode();
                return;
            }
            var seg = t.closest('[data-vision-seg]');
            if (seg) {
                e.preventDefault();
                setMode(seg.getAttribute('data-vision-seg'));
                return;
            }
        });
        document.addEventListener('keydown', function (e) {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            var t = e.target;
            if (!t || !t.getAttribute) return;
            if (t.getAttribute('data-vision-pick') || t.getAttribute('data-vision-seg')) {
                e.preventDefault();
                if (t.getAttribute('data-vision-pick')) pick(t.getAttribute('data-vision-pick'));
                else setMode(t.getAttribute('data-vision-seg'));
            }
        });
    }

    // ------------------------------------------------- panel "Analisis gambar"

    /**
     * Data panel analisis (dipakai UI & test).
     * @param {object} f features dari vision_agent.analyze
     */
    function panelModel(f) {
        if (!f) return null;
        var colors = (f.dominant || []).slice(0, 5).map(function (c) {
            return { hex: c.hex, name: c.name, share: Math.round((c.share || 0) * 100) };
        });
        return {
            resolution: f.width + '×' + f.height,
            aspect: f.aspect + ':1',
            tone: f.tone,
            brightness: f.brightness,
            contrast: f.contrast,
            edgeDensity: f.edgeDensity,
            colors: colors,
            grid: (f.grid3x3 || []).map(function (c) { return c.hex; }),
            ocr: f.ocrText || '',
            ocrAvailable: !!f.ocrOk,
            blob: f.fileName + ' · ' + kb(f.fileSize) + ' · ' + (f.mime || '?')
        };
    }

    /** HTML panel collapsible "🔍 Analisis gambar". */
    function panelHtml(features) {
        var m = panelModel(features);
        if (!m) return '';
        var chips = m.colors.map(function (c) {
            return '<span class="vtf-vcol" title="' + esc(c.name + ' ' + c.hex + ' ' + c.share + '%') + '">' +
                '<i style="background:' + esc(c.hex) + '"></i>' +
                '<b>' + esc(c.hex) + '</b><small>' + esc(c.name) + ' ' + c.share + '%</small></span>';
        }).join('');
        var grid = m.grid.map(function (hex) {
            return '<i style="background:' + esc(hex) + '" title="' + esc(hex) + '"></i>';
        }).join('');
        var ocr = m.ocr
            ? '<div class="vtf-vrow"><span>OCR</span><b>' + esc(m.ocr.slice(0, 200)) + '</b></div>'
            : '<div class="vtf-vrow"><span>OCR</span><b>' + (m.ocrAvailable ? 'tidak ada teks terdeteksi' : 'OCR tidak tersedia (opsional)') + '</b></div>';
        return '<details class="vtf-vpanel" data-vision-panel="1">' +
            '<summary>🔍 Analisis gambar <span class="t">' + esc(m.resolution) + ' · ' + m.colors.length + ' warna · grid 3×3</span></summary>' +
            '<div class="vtf-vpanel-body">' +
            '<div class="vtf-vrow"><span>Resolusi</span><b>' + esc(m.resolution) + ' (' + esc(m.aspect) + ')</b></div>' +
            '<div class="vtf-vrow"><span>Cahaya</span><b>' + esc(m.tone) + ' · kecerahan ' + m.brightness + ' · kontras ' + m.contrast + '</b></div>' +
            '<div class="vtf-vrow"><span>Kepadatan tepi</span><b>' + m.edgeDensity + '</b></div>' +
            '<div class="vtf-vsec">5 warna dominan</div><div class="vtf-vcolors">' + chips + '</div>' +
            '<div class="vtf-vsec">Grid 3×3</div><div class="vtf-vgrid">' + grid + '</div>' +
            ocr +
            '<div class="vtf-vrow"><span>Berkas</span><b>' + esc(m.blob) + '</b></div>' +
            '</div></details>';
    }

    /** Ringkasan satu baris untuk prompt / bubble. */
    function describeShort(features) {
        var V = vision();
        if (!V || !features) return '';
        try { return V.describe(features, null); } catch (e) { return ''; }
    }

    function esc(s) {
        return String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    var api = {
        MODES: MODES,
        MODE_LABEL: MODE_LABEL,
        MAX_BYTES: MAX_BYTES,
        readMode: readMode,
        setMode: setMode,
        cycleMode: cycleMode,
        effectiveMode: effectiveMode,
        badgeText: badgeText,
        validate: validate,
        analyzeFile: analyzeFile,
        handleFile: handleFile,
        pick: pick,
        reset: reset,
        state: snapshot,
        panelModel: panelModel,
        panelHtml: panelHtml,
        describeShort: describeShort,
        paintPreview: paintPreview,
        paintBadge: paintBadge,
        bindGlobal: bindGlobal
    };

    if (typeof document !== 'undefined') {
        function boot() {
            bindGlobal();
            ensureInput();   // elemen file harus ada sejak awal: test & SAF
            paintBadge();
        }
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
        else boot();
        document.addEventListener('vtf:vision-mode', function () { paintBadge(); });
    }

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfVisionUpload = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
