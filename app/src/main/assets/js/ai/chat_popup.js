/* ===== VTuber Forge — js/ai/chat_popup.js =====
 * Popup chat AI: bisa digeser (drag header), diperkecil/diperbesar (handle
 * sudut), di-minimize, dan mengingat posisi + ukuran terakhir.
 * Semua gerak memakai easing dari css/ai.css; logika bisnis ada di local_ai.js.
 */
(function () {
    'use strict';

    var LS_KEY = 'vtf.ai.geom.v1';
    var root = null, logEl = null, inputEl = null, sendBtn = null, headEl = null;
    var minimized = false, busy = false;
    var geom = { x: null, y: null, w: 344, h: 460 };

    function $(sel) { return root ? root.querySelector(sel) : null; }

    function loadGeom() {
        try {
            var raw = localStorage.getItem(LS_KEY);
            if (raw) {
                var g = JSON.parse(raw);
                if (g && isFinite(g.w) && isFinite(g.h)) geom = { x: g.x, y: g.y, w: g.w, h: g.h };
            }
        } catch (e) {}
    }
    function saveGeom() {
        try { localStorage.setItem(LS_KEY, JSON.stringify(geom)); } catch (e) {}
    }

    function isMobile() { return window.matchMedia('(max-width: 520px)').matches; }

    /**
     * Geometri layar yang benar saat keyboard muncul.
     * window.innerHeight tidak mengecil ketika keyboard Android terbuka,
     * visualViewport mengecil — tanpa ini pop-up bisa terdorong keluar layar.
     */
    function vp() {
        var v = window.visualViewport;
        if (v && v.width && v.height) {
            return { w: v.width, h: v.height, left: v.offsetLeft || 0, top: v.offsetTop || 0 };
        }
        return { w: window.innerWidth, h: window.innerHeight, left: 0, top: 0 };
    }

    function applyGeom() {
        if (!root) return;
        var v = vp();
        var w = Math.max(280, Math.min(geom.w, v.w - 16));
        var h = Math.max(260, Math.min(geom.h, v.h - 96));
        if (isMobile()) {
            root.classList.add('vtf-sheet');
            root.style.left = '';
            root.style.top = '';
            root.style.width = '';
            root.style.height = '';
            return;
        }
        root.classList.remove('vtf-sheet');
        var x = geom.x === null ? v.left + v.w - w - 14 : geom.x;
        var y = geom.y === null ? v.top + v.h - h - 84 : geom.y;
        x = Math.max(v.left + 8, Math.min(x, v.left + v.w - w - 8));
        y = Math.max(v.top + 8, Math.min(y, v.top + v.h - h - 8));
        geom.x = x; geom.y = y; geom.w = w; geom.h = h;
        root.style.left = x + 'px';
        root.style.top = y + 'px';
        root.style.width = w + 'px';
        root.style.height = h + 'px';
    }

    function build() {
        if (root) return;
        root = document.createElement('div');
        root.id = 'vtfChat';
        root.className = 'vtf-hidden';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-label', 'Asisten AI lokal');
        root.innerHTML = [
            '<div class="vtf-chat-head" data-drag="1">',
            '  <div class="vtf-chat-avatar">AI</div>',
            '  <div class="vtf-chat-title"><b>Forge AI</b><small id="vtfAiEngine">lokal, offline</small></div>',
            '  <button type="button" class="vtf-effort-badge" id="vtfEffortBadge" data-tip="Tingkat upaya AI — ubah di Pengaturan AI Lokal" aria-label="Tingkat upaya">⚡ Effort: —</button>',
            '  <button type="button" class="vtf-think-btn" id="vtfThinkBtn" data-tip="Mode berpikir: Off, Auto, Always" aria-label="Mode berpikir"><span class="k">Think</span><span class="v" id="vtfThinkVal">Auto</span></button>',
            '  <button type="button" class="vtf-chat-btn vtf-vision-hdr" data-vision-pick="header" data-tip="Upload gambar untuk dianalisis (Forced Vision)" aria-label="Upload gambar">' +
            '    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13.2" r="3.4"/></svg></button>',
            '  <button type="button" class="vtf-chat-btn" data-act="min" data-tip="Perkecil jendela chat" aria-label="Perkecil">' +
            '    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg></button>',
            '  <button type="button" class="vtf-chat-btn" data-act="clear" data-tip="Bersihkan riwayat chat" aria-label="Bersihkan">' +
            '    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7v13h12V7"/></svg></button>',
            '  <button type="button" class="vtf-chat-btn" data-act="close" data-tip="Tutup chat" aria-label="Tutup">' +
            '    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>',
            '</div>',
            '<div class="vtf-chat-log" id="vtfChatLog"></div>',
            '<div class="vtf-chips" id="vtfChatChips">',
            '  <button type="button" class="vtf-chip" data-q="buat avatar dasar">Avatar</button>',
            '  <button type="button" class="vtf-chip" data-q="tambah box merah">Box merah</button>',
            '  <button type="button" class="vtf-chip" data-q="ekspresi senang">Ekspresi</button>',
            '  <button type="button" class="vtf-chip" data-q="cek kesehatan proyek">Cek proyek</button>',
            '  <button type="button" class="vtf-chip" data-q="ekspor obj">Ekspor</button>',
            '</div>',
            '<div class="vtf-chat-foot">',
            '  <div id="vtfVisionPreview" class="vtf-vp" hidden></div>',
            '  <div class="vtf-foot-bar">',
            '    <button type="button" class="vtf-upload-btn" data-vision-pick="input" data-tip="Upload gambar (SAF: JPG/PNG/WEBP)" aria-label="Upload gambar">',
            '      <span aria-hidden="true">📷</span><span class="lb">Upload</span></button>',
            '    <button type="button" class="vtf-upload-btn" data-i2d-build="1" data-tip="Bangun 3D dari gambar terakhir (Forced Vision → primitif)" aria-label="Bangun 3D dari gambar">',
            '      <span aria-hidden="true">🧊</span><span class="lb">3D</span></button>',
            '    <textarea class="vtf-chat-input" id="vtfChatInput" rows="1" placeholder="Perintah… mis. buat 3 box biru"></textarea>',
            '    <button type="button" class="vtf-chat-send" id="vtfChatSend" data-tip="Kirim perintah" aria-label="Kirim">' +
            '      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15"/><path d="M13 6l6 6-6 6"/></svg></button>',
            '  </div>',
            '  <div class="vtf-foot-meta">',
            '    <span class="vtf-vbadge" data-vision-badge="1" data-mode="auto" role="status">Vision: Auto</span>',
            '  </div>',
            '</div>',
            '<div class="vtf-resize" data-resize="1" aria-hidden="true"></div>'
        ].join('');

        document.body.appendChild(root);
        logEl = document.getElementById('vtfChatLog');
        inputEl = document.getElementById('vtfChatInput');
        sendBtn = document.getElementById('vtfChatSend');
        headEl = root.querySelector('.vtf-chat-head');

        var engineEl = document.getElementById('vtfAiEngine');
        if (engineEl && window.VtfLocalAi) {
            var lbl = String(window.VtfLocalAi.providerLabel() || 'NLU');
            engineEl.textContent = lbl;
        }

        bindHeader();
        bindResize();
        bindInput();
        bindChips();
        bindEffortBadge();
        loadGeom();
        applyGeom();
        bindThinking();
        applyLanguage();
        paintVisionBadge();
        paintEffort();
        seed();
    }

    function seed() {
        var en = currentLang() === 'en';
        addBot(en
            ? 'Hello. I am Forge AI, running fully on this device, no server and no internet.\n\nI can create objects, set colour and transform, scan morphs, change expressions, and export files.'
            : 'Halo. Saya Forge AI, berjalan penuh di perangkat ini, tanpa server dan tanpa internet.\n\nSaya bisa membuat objek, mengatur warna dan transformasi, memindai morph, mengubah ekspresi, sampai mengekspor berkas.');
        addSys((en ? 'Transport MCP in-process. Engine ' : 'Transport MCP in-process. Engine ') +
            (window.VtfLocalAi ? window.VtfLocalAi.providerLabel() : 'NLU') + '.');
    }

    // ------------------------------------------------------------- messages

    function scrollDown() {
        requestAnimationFrame(function () { logEl.scrollTop = logEl.scrollHeight; });
    }

    function addMsg(cls, text) {
        var d = document.createElement('div');
        d.className = 'vtf-msg ' + cls;
        d.textContent = text;
        logEl.appendChild(d);
        scrollDown();
        return d;
    }
    function addBot(t) { return addMsg('bot', t); }

    /**
     * Bubble AI + penanda Force Distill. Badge hanya muncul saat mode aktif
     * (light/full), supaya pengguna tahu kenapa jawabannya lebih panjang.
     */
    function addBotRich(t, meta) {
        var el = addBot(t);
        var m = meta || {};
        var mode = m.distill;
        if (mode === 'light' || mode === 'full') {
            var b = document.createElement('span');
            b.className = 'vtf-dbadge';
            b.setAttribute('data-distill', mode);
            b.textContent = '🧠 Distill ' + (mode === 'full' ? 'Full' : 'Light');
            el.insertBefore(b, el.firstChild);
        }
        if (m.distillFallback) {
            var n = document.createElement('small');
            n.className = 'vtf-dfallback';
            n.textContent = 'Distill fallback: normal thinking';
            el.appendChild(n);
        }
        return el;
    }
    function addUser(t) { return addMsg('user', t); }
    function addSys(t) { return addMsg('sys', t); }

    /**
     * Panel "🧠 Proses Berpikir" — collapsible, tertutup secara default supaya
     * jawaban utama tetap jadi fokus. Isinya blok <think> dari model.
     */
    function addThink(text, meta) {
        if (!text || !String(text).trim()) return null;
        var d = document.createElement('details');
        d.className = 'vtf-think';
        // Default TERTUTUP: jawaban utama harus tetap fokus. Token dihitung
        // kasar (4 karakter ~ 1 token) karena UI tidak menerima angka dari
        // backend saat streaming.
        var body = String(text).trim();
        var approx = meta && meta.tokens ? meta.tokens : Math.max(1, Math.round(body.length / 4));
        var tags = [];
        if (meta && meta.mode) tags.push(meta.mode === 'always' ? 'dipaksa' : 'otomatis');
        tags.push(approx + ' token');
        if (meta && meta.retried) tags.push('percobaan ' + meta.retried);
        var esc = window.escapeHtml || function (s) { return String(s); };
        d.innerHTML = '<summary>Proses berpikir' +
            (tags.length ? ' <span class="t">' + esc(tags.join(', ')) + '</span>' : '') +
            '</summary><div class="vtf-think-body">' + esc(body) + '</div>';
        // BH-79: tanpa ini, panel yang dibuka di akhir riwayat "terpotong" di
        // batas baris chip. Isi pikir memang berada di DOM, tetapi pengguna
        // hanya melihat judulnya dan menyimpulkan fitur tidak ada.
        d.addEventListener('toggle', function () {
            if (!d.open) return;
            try { d.scrollIntoView({ block: 'nearest' }); } catch (e) { /* WebView lama */ }
            scrollDown();
        });
        logEl.appendChild(d);
        scrollDown();
        return d;
    }
    function addTool(step) {        var d = document.createElement('div');
        d.className = 'vtf-tool';
        var ok = !step.error;
        d.innerHTML = '<span class="' + (ok ? 'n' : 'n') + '">' + (ok ? '✓' : '⚠') + ' ' +
            String(step.name || 'tool').replace(/\./g, ' › ') + '</span><br><span class="s">' +
            (window.escapeHtml ? window.escapeHtml(step.text || '') : String(step.text || '')) + '</span>';
        logEl.appendChild(d);
        scrollDown();
    }

    var typingEl = null;
    function showTyping(on) {
        if (on) {
            if (typingEl) return;
            typingEl = document.createElement('div');
            typingEl.className = 'vtf-typing';
            typingEl.innerHTML = '<i></i><i></i><i></i>';
            logEl.appendChild(typingEl);
            scrollDown();
        } else if (typingEl) {
            typingEl.remove();
            typingEl = null;
        }
    }


    // ---------------------------------------------------------- thinking UI
    // Tombol "Think Auto" di header adalah saklar cepat untuk mode berpikir.
    // Nilainya disimpan oleh ai_models_ui (localStorage) supaya panel Pengaturan
    // dan chat tidak pernah berbeda pendapat.
    var THINK_MODES = ['off', 'auto', 'always'];
    var THINK_LABEL = { off: 'Off', auto: 'Auto', always: 'Always' };

    function currentThinkMode() {
        if (window.VtfAiModels && typeof window.VtfAiModels.guard === 'function') {
            var g = window.VtfAiModels.guard();
            if (g && THINK_MODES.indexOf(g.thinking) >= 0) return g.thinking;
        }
        return 'auto';
    }

    function paintThink(mode) {
        var v = document.getElementById('vtfThinkVal');
        var btn = document.getElementById('vtfThinkBtn');
        if (v) v.textContent = THINK_LABEL[mode] || 'Auto';
        if (btn) {
            btn.classList.toggle('on', mode === 'always');
            btn.setAttribute('aria-pressed', mode === 'always' ? 'true' : 'false');
            btn.setAttribute('data-tip', 'Mode berpikir: ' + (THINK_LABEL[mode] || 'Auto') +
                '. Ketuk untuk ganti Off / Auto / Always.');
        }
    }

    function bindThinking() {
        var btn = document.getElementById('vtfThinkBtn');
        paintThink(currentThinkMode());
        if (!btn) return;
        btn.addEventListener('click', function () {
            var now = currentThinkMode();
            var next = THINK_MODES[(THINK_MODES.indexOf(now) + 1) % THINK_MODES.length];
            if (window.VtfAiModels && typeof window.VtfAiModels.setGuard === 'function') {
                window.VtfAiModels.setGuard('thinking', next);
            }
            paintThink(next);
            addSys('Mode berpikir: ' + THINK_LABEL[next] + '.');
        });
        document.addEventListener('vtf:thinking', function (e) {
            var m = e && e.detail && e.detail.mode;
            if (THINK_MODES.indexOf(m) >= 0) paintThink(m);
        });
    }

    // ---------------------------------------------------------- language UI
    function currentLang() {
        if (window.VtfAiModels && typeof window.VtfAiModels.guard === 'function') {
            var g = window.VtfAiModels.guard();
            if (g && g.lang) return g.lang === 'en' ? 'en' : 'id';
        }
        return 'id';
    }

    function applyLanguage(lang) {
        var l = lang || currentLang();
        if (l !== 'en' && l !== 'id') l = 'id';
        var input = document.getElementById('vtfChatInput');
        if (input) {
            input.setAttribute('placeholder', l === 'en'
                ? 'Command, e.g. add three blue boxes'
                : 'Perintah, mis. buat 3 box biru');
        }
        var chips = root ? root.querySelectorAll('[data-q]') : [];
        var labels = l === 'en'
            ? ['Avatar', 'Red box', 'Expression', 'Check project', 'Export']
            : ['Avatar', 'Box merah', 'Ekspresi', 'Cek proyek', 'Ekspor'];
        chips.forEach(function (b, i) { if (labels[i]) b.textContent = labels[i]; });
        if (root) root.setAttribute('data-lang', l);
        return l;
    }

    function setLanguage(lang) {
        if (window.VtfAiModels && typeof window.VtfAiModels.setGuard === 'function') {
            window.VtfAiModels.setGuard('lang', lang === 'en' ? 'en' : 'id');
        }
        applyLanguage(lang);
    }

    // --------------------------------------------------------------- actions

    var lastStepText = '';
    // Pertukaran terakhir (pikir + jawaban). Dipakai tombol "Verifikasi ulang"
    // dan "Lihat langkah" di panel AI Settings — tanpa ini mereka harus
    // menebak isi bubble terakhir dari DOM.
    var lastExchange = { think: '', answer: '', ts: 0 };

    // ------------------------------------------------------------ vision UI
    // Forced Vision: gambar dianalisis di perangkat (js/ai/vision_upload.js),
    // metriknya ikut dikirim ke chat sebagai konteks. Panel analisis hanya
    // ditampilkan pada mode Forced — model native tidak butuh metrik kanvas.

    var analyzingEl = null;
    function showAnalyzing(on, label) {
        if (on) {
            if (analyzingEl) { if (label) analyzingEl.querySelector('span.s').textContent = label; return; }
            analyzingEl = document.createElement('div');
            analyzingEl.className = 'vtf-analyzing';
            analyzingEl.innerHTML = '<i class="vtf-spin" aria-hidden="true"></i><span class="s">' +
                (label || 'Menganalisis gambar…') + '</span>';
            logEl.appendChild(analyzingEl);
            scrollDown();
        } else if (analyzingEl) {
            analyzingEl.remove();
            analyzingEl = null;
        }
    }

    function paintVisionBadge() {
        if (window.VtfVisionUpload) window.VtfVisionUpload.paintBadge();
    }

    function visionState() {
        return (window.VtfVisionUpload && typeof window.VtfVisionUpload.state === 'function')
            ? window.VtfVisionUpload.state() : null;
    }

    function visionModeEffective() {
        if (!window.VtfVisionUpload) return 'auto';
        try { return window.VtfVisionUpload.effectiveMode(); } catch (e) { return 'auto'; }
    }

    /** Tempel thumbnail ke bubble pengguna + panel analisis bila mode Forced. */
    function decorateUserBubble(bubble, img) {
        if (!bubble || !img || !img.hasImage) return null;
        var srcUrl = img.dataUrl || img.objectUrl;
        if (srcUrl) {
            var thumb = document.createElement('img');
            thumb.className = 'vtf-msg-img';
            thumb.src = srcUrl;
            thumb.alt = 'Gambar dikirim: ' + (img.name || 'gambar');
            thumb.width = 96; thumb.height = 96;
            bubble.appendChild(thumb);
        }
        var mode = visionModeEffective();
        if (mode !== 'forced' || !img.features) return null;
        var panel = window.VtfVisionUpload.panelHtml(img.features);
        if (!panel) return null;
        var holder = document.createElement('div');
        holder.innerHTML = panel;
        var node = holder.firstElementChild;
        bubble.insertAdjacentElement('afterend', node);
        scrollDown();
        return node;
    }

    async function send(text) {
        var img = visionState();
        var hasImg = !!(img && img.hasImage);
        var msg = (text === undefined ? (inputEl ? inputEl.value : '') : text).trim();
        if (!msg && !hasImg) return;
        if (busy) return;
        if (!msg && hasImg) msg = 'Analisis gambar ini dan beri saran perbaikan.';
        busy = true;
        if (sendBtn) sendBtn.disabled = true;
        if (inputEl) { inputEl.value = ''; inputEl.style.height = '36px'; inputEl.disabled = true; }
        var bubble = addUser(msg);
        if (hasImg) {
            decorateUserBubble(bubble, img);
            showAnalyzing(true, 'Menganalisis gambar…');
        } else {
            showTyping(true);
        }

        try {
            if (!window.VtfLocalAi) throw new Error('Mesin AI belum dimuat.');
            // beri jeda kecil supaya indikator mengetik terlihat natural
            await new Promise(function (r) { setTimeout(r, 220); });
            lastStepText = '';
            lastExchange = { think: '', answer: '', ts: Date.now() };
            var res = await window.VtfLocalAi.chat(msg, function (step) {
                showTyping(false);
                lastStepText = step.text || '';
                addTool(step);
                if (!hasImg) showTyping(true);
            }, hasImg ? { image: img.features, imageName: img.name } : undefined);
            showTyping(false);
            showAnalyzing(false);
            lastExchange.think = res.think || '';
            lastExchange.answer = res.reply || '';
            if (res.reply && res.reply.trim() !== lastStepText.trim()) addBotRich(res.reply, res.thinkMeta);
            // Transparansi: bila model berpikir, tampilkan panelnya (tertutup).
            if (res.think) addThink(res.think, res.thinkMeta);
            // Panel analisis sudah ditempel saat bubble dibuat; kalau mode
            // berubah setelah kirim, tempel sekarang supaya tidak hilang.
            if (hasImg && !logEl.querySelector('[data-vision-panel]')) decorateUserBubble(bubble, img);
            if (window.VtfVisionUpload) window.VtfVisionUpload.reset();
        } catch (err) {
            showTyping(false);
            showAnalyzing(false);
            addBot('⚠ ' + (err.message || err));
        } finally {
            busy = false;
            if (sendBtn) sendBtn.disabled = false;
            showTyping(false);
            if (inputEl) { inputEl.disabled = false; if (!isMobile()) inputEl.focus(); }
        }
    }

    // ------------------------------------------------------------ interactions

    /**
     * Tombol 🧊 di bilah bawah: bangun primitif 3D dari gambar terakhir.
     * Semua kerja berat ada di image_to_3d_engine; di sini hanya laporan.
     */
    function build3dInChat() {
        var I = window.VtfImageTo3d;
        var VU = window.VtfVisionUpload;
        if (!I) { addSys('Modul Image-to-3D belum dimuat.'); return; }
        var st = VU && typeof VU.state === 'function' ? VU.state() : null;
        if (!st || !st.features) {
            addSys('Unggah gambar dulu (📷 Upload), lalu tekan 🧊 3D.');
            return;
        }
        var res = I.build(st.features);
        if (!res.ok) {
            addSys('⚠ Gagal membangun 3D: ' + (res.errors.join('; ') || 'tidak ada objek'));
            return;
        }
        var spec = res.spec;
        addSys('🧊 ' + res.created.length + ' objek dari gambar · ' + spec.kind +
            ' · keyakinan ' + Math.round(spec.stats.confidence * 100) + ' %');
        addTool({ text: 'Objek dibuat: ' + res.created.join(', ') });
    }

    function bindHeader() {
        root.querySelectorAll('[data-act]').forEach(function (b) {
            b.addEventListener('click', function (e) {
                e.stopPropagation();
                var act = b.getAttribute('data-act');
                if (act === 'close') close();
                else if (act === 'min') toggleMin();
                else if (act === 'clear') {
                    logEl.innerHTML = '';
                    addSys('Riwayat dibersihkan.');
                    if (window.VtfLocalAi) window.VtfLocalAi.clear();
                }
            });
        });

        // Tombol 🧊 3D di bilah bawah (bukan data-act: dipakai juga saat
        // panel AI Settings memicu pipeline yang sama).
        var i2dBtn = root.querySelector('[data-i2d-build]');
        if (i2dBtn) {
            i2dBtn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                build3dInChat();
            });
        }

        // Drag dengan pointer events (mouse + sentuh)
        var dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;        headEl.addEventListener('pointerdown', function (e) {
            if (e.target.closest('[data-act]')) return;
            if (isMobile()) return;
            dragging = true;
            root.classList.add('vtf-dragging');
            sx = e.clientX; sy = e.clientY;
            ox = root.offsetLeft; oy = root.offsetTop;
            headEl.setPointerCapture(e.pointerId);
        });
        headEl.addEventListener('pointermove', function (e) {
            if (!dragging) return;
            var nx = ox + (e.clientX - sx);
            var ny = oy + (e.clientY - sy);
            var v = vp();
            var w = root.offsetWidth, h = root.offsetHeight;
            nx = Math.max(v.left + 4, Math.min(nx, v.left + v.w - w - 4));
            ny = Math.max(v.top + 4, Math.min(ny, v.top + v.h - 40));
            root.style.left = nx + 'px';
            root.style.top = ny + 'px';
        });
        headEl.addEventListener('pointerup', function () {
            if (!dragging) return;
            dragging = false;
            root.classList.remove('vtf-dragging');
            geom.x = root.offsetLeft; geom.y = root.offsetTop;
            saveGeom();
        });
    }

    function bindResize() {
        var h = root.querySelector('[data-resize]');
        if (!h) return;
        var resizing = false, sx = 0, sy = 0, ow = 0, oh = 0;
        h.addEventListener('pointerdown', function (e) {
            e.preventDefault();
            resizing = true;
            sx = e.clientX; sy = e.clientY;
            ow = root.offsetWidth; oh = root.offsetHeight;
            h.setPointerCapture(e.pointerId);
            root.classList.add('vtf-dragging');
        });
        h.addEventListener('pointermove', function (e) {
            if (!resizing) return;
            var v = vp();
            var w = Math.max(280, Math.min(ow + (e.clientX - sx), v.w - 16));
            var ht = Math.max(260, Math.min(oh + (e.clientY - sy), v.h - 80));
            root.style.width = w + 'px';
            root.style.height = ht + 'px';
        });
        h.addEventListener('pointerup', function () {
            if (!resizing) return;
            resizing = false;
            root.classList.remove('vtf-dragging');
            geom.w = root.offsetWidth; geom.h = root.offsetHeight;
            geom.x = root.offsetLeft; geom.y = root.offsetTop;
            saveGeom();
        });
    }

    function bindInput() {
        sendBtn.addEventListener('click', function () { send(); });
        inputEl.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
        });
        inputEl.addEventListener('input', function () {
            inputEl.style.height = 'auto';
            inputEl.style.height = Math.min(96, inputEl.scrollHeight) + 'px';
        });
    }

    function bindChips() {
        root.querySelectorAll('[data-q]').forEach(function (b) {
            b.addEventListener('click', function () { send(b.getAttribute('data-q')); });
        });
    }

    function toggleMin() {
        minimized = !minimized;
        if (minimized) {
            logEl.style.display = 'none';
            root.querySelector('.vtf-chips').style.display = 'none';
            root.querySelector('.vtf-chat-foot').style.display = 'none';
            root.style.height = 'auto';
        } else {
            logEl.style.display = '';
            root.querySelector('.vtf-chips').style.display = '';
            root.querySelector('.vtf-chat-foot').style.display = '';
            applyGeom();
        }
    }

    // ------------------------------------------------------------ public API

    function open() {
        build();
        root.classList.remove('vtf-hidden');
        root.classList.remove('vtf-closing');
        applyGeom();
        if (window.VtfMotion) window.VtfMotion.enter(root);
        setTimeout(function () { if (inputEl && !isMobile()) inputEl.focus(); }, 180);
    }

    function close() {
        if (!root) return;
        root.classList.add('vtf-closing');
        setTimeout(function () {
            root.classList.add('vtf-hidden');
            root.classList.remove('vtf-closing');
        }, 150);
    }

    function toggle() {
        if (!root || root.classList.contains('vtf-hidden')) open(); else close();
    }

    /**
     * Badge ⚡ Effort di header: satu-satunya tempat pengguna melihat tingkat
     * upaya saat sedang mengetik. Nilainya dibaca dari VtfEffort (bukan variabel
     * lokal), jadi berubah begitu pengguna memilih tingkat lain di Pengaturan.
     * Klik badge membuka panel AI Lokal langsung pada bagian upaya.
     */
    function paintEffort() {
        var el = document.getElementById('vtfEffortBadge');
        if (!el) return;
        var E = window.VtfEffort;
        if (!E) { el.hidden = true; return; }
        el.hidden = false;
        el.textContent = E.badge();
        var p = E.params();
        el.setAttribute('data-effort', E.level());
        el.setAttribute('data-tip', E.tooltip(E.level()));
        el.setAttribute('aria-label', E.badge() + ' — ' + p.think + ' thinking, ' + p.retry + ' retry');
    }

    function bindEffortBadge() {
        var el = document.getElementById('vtfEffortBadge');
        if (!el) return;
        el.addEventListener('click', function () {
            if (window.VtfAiModels && typeof window.VtfAiModels.open === 'function') {
                window.VtfAiModels.open();
            }
        });
        // Tingkat bisa berubah dari panel pengaturan atau MCP.
        document.addEventListener('vtf:effort', paintEffort);
        document.addEventListener('vtf:effort-level', paintEffort);
    }

    window.VtfChat = {
        open: open, close: close, toggle: toggle, send: send,
        isOpen: function () { return !!root && !root.classList.contains('vtf-hidden'); },
        applyLanguage: applyLanguage, setLanguage: setLanguage,
        language: currentLang, thinkMode: currentThinkMode,
        // Dipakai local_ai saat model mengirim blok <think>, dan oleh test UI.
        renderThink: addThink,
        renderBot: addBotRich,
        paintEffort: paintEffort,
        // Forced Vision (js/ai/vision_upload.js) memakai shell chat ini.
        visionMode: visionModeEffective,
        // Isi pertukaran terakhir — dipakai reasoning_engine/UI pengaturan.
        lastThink: function () { return lastExchange.think || ''; },
        lastAnswer: function () { return lastExchange.answer || ''; },
    };

    window.addEventListener('resize', function () { if (root && !root.classList.contains('vtf-hidden')) applyGeom(); });
    // Keyboard Android / URL bar: visualViewport berubah tanpa event resize.
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', function () {
            if (root && !root.classList.contains('vtf-hidden')) applyGeom();
        });
        window.visualViewport.addEventListener('scroll', function () {
            if (root && !root.classList.contains('vtf-hidden') && !isMobile()) applyGeom();
        });
    }

    // Tombol di dock
    function mountButton() {
        var dock = document.querySelector('.dock');
        if (!dock) return;
        if (document.getElementById('vtfAiBtn')) return;
        var b = document.createElement('button');
        b.id = 'vtfAiBtn';
        b.type = 'button';
        b.className = 'dock-item vtf-ai-btn';
        b.title = 'Asisten AI lokal (MCP)';
        b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2 13.9 9l5.8 1.9-5.8 1.9L12 18.6 10.1 12.8 4.3 10.9 10.1 9 12 3.2Z"/><circle cx="18.4" cy="18.2" r="1.7"/></svg><span>AI</span><i class="vtf-ai-dot"></i>';
        b.addEventListener('click', function (e) { e.stopPropagation(); toggle(); });
        dock.insertBefore(b, dock.lastElementChild);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountButton);
    else mountButton();
})();
