/* ===== VTuber Forge — js/ui/ai_models_ui.js =====
 * Pengaturan AI Lokal (native Rust LLM).
 *
 * Prinsip:
 *  - UI ini tidak pernah menyentuh bobot model. Ia hanya mengirim JSON kecil
 *    ke jembatan Kotlin (`window.VtfLocalLlm`), yang meneruskannya ke Rust.
 *  - Semua panggilan asinkron (callback id) supaya memuat model 2 GB tidak
 *    membekukan animasi 60fps.
 *  - Kalau dibuka di browser tanpa bridge native, panel tetap tampil dengan
 *    penjelasan — bukan error mentah.
 */
(function () {
    'use strict';

    var root = null, listEl = null, statusEl = null, bodyEl = null;
    var seq = 0, pending = Object.create(null);
    var opts = { n_ctx: 2048, n_gpu_layers: 0, max_tokens: 256, temperature: 0.7 };
    var models = [], busy = false;

    // ---------------------------------------------------------- transport

    function bridge() {
        return (window.VtfLocalLlm && typeof window.VtfLocalLlm.call === 'function') ? window.VtfLocalLlm : null;
    }

    function request(op, payload) {
        return new Promise(function (resolve) {
            var b = bridge();
            if (!b) {
                resolve({
                    ok: false,
                    error: 'AI lokal hanya berjalan di aplikasi Android.',
                    hint: 'Browser tidak memberi akses ke mesin native.'
                });
                return;
            }
            var id = 'llm' + (++seq);
            pending[id] = resolve;
            try {
                var body = Object.assign({ op: op }, payload || {});
                b.call(JSON.stringify(body), id);
            } catch (e) {
                delete pending[id];
                resolve({ ok: false, error: String(e && e.message || e), hint: 'jembatan native gagal dipanggil' });
            }
        });
    }

    // dipanggil Kotlin
    window.VtfLlmHost = {
        _resolve: function (id, json) {
            var done = pending[id];
            if (!done) return;
            delete pending[id];
            var obj;
            try { obj = JSON.parse(json); } catch (e) { obj = { ok: false, error: 'respons native tidak valid' }; }
            done(obj);
        },
        _progress: function (id, bytes) {
            var bar = document.querySelector('[data-llm-progress="' + id + '"] i');
            if (bar) bar.style.width = Math.min(96, (Number(bytes) / 1048576) * 0.6) + '%';
        }
    };

    // ------------------------------------------------------------- facade

    var facade = {
        available: function () { return !!bridge(); },
        info: function () { return request('info'); },
        load: function (path, o) { return request('load', Object.assign({ path: path }, o || opts)); },
        unload: function () { return request('unload'); },
        generate: function (prompt, o) {
            return request('generate', Object.assign({ prompt: String(prompt || '') }, o || { max_tokens: opts.max_tokens }));
        },
        budget: function (path, ctx) { return request('budget', { path: path, n_ctx: ctx || opts.n_ctx }); },
        device: function () {
            try { return JSON.parse(window.VtfLocalLlm.deviceInfo()); } catch (e) { return { ok: false }; }
        },
        listModels: function () {
            try { return JSON.parse(window.VtfLocalLlm.listModels()); } catch (e) { return { ok: false, models: [] }; }
        },
        pick: function () {
            return new Promise(function (resolve) {
                if (!bridge()) return resolve({ ok: false, error: 'butuh aplikasi Android' });
                var id = 'llm' + (++seq);
                pending[id] = resolve;
                window.VtfLocalLlm.pickModel(id);
            });
        },
        remove: function (path) {
            try { return JSON.parse(window.VtfLocalLlm.deleteModel(path)); } catch (e) { return { ok: false }; }
        },
        opts: function () { return Object.assign({}, opts); },
        open: open
    };

    // ------------------------------------------------------------ helpers

    function el(tag, cls, html) {
        var d = document.createElement(tag);
        if (cls) d.className = cls;
        if (html !== undefined) d.innerHTML = html;
        return d;
    }

    function toast(msg) {
        if (window.VtfMotion && window.VtfMotion.toast) window.VtfMotion.toast(msg);
        else console.log('[ai-models]', msg);
    }

    function esc(s) {
        return String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function mb(n) { return (Number(n || 0) / 1048576).toFixed(1) + ' MB'; }

    // --------------------------------------------------------------- view

    function build() {
        if (root) return;
        root = el('div', 'vtf-llm-sheet');
        root.hidden = true;
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-label', 'Pengaturan AI Lokal');
        root.innerHTML =
            '<div class="vtf-llm-card">' +
            '  <header>' +
            '    <div><h3>AI Lokal (Rust)</h3><p class="sub">llama.cpp · offline · tanpa internet</p></div>' +
            '    <button class="vtf-llm-x" data-act="close" aria-label="Tutup">×</button>' +
            '  </header>' +
            '  <div class="vtf-llm-status" data-role="status"></div>' +
            '  <div class="vtf-llm-body" data-role="body"></div>' +
            '</div>';
        document.body.appendChild(root);
        statusEl = root.querySelector('[data-role="status"]');
        bodyEl = root.querySelector('[data-role="body"]');
        root.addEventListener('click', function (e) {
            if (e.target === root) close();
            var b = e.target.closest('[data-act]');
            if (!b) return;
            var act = b.getAttribute('data-act');
            if (act === 'close') close();
            else if (act === 'import') doImport();
            else if (act === 'refresh') refresh();
            else if (act === 'load') doLoad(b.getAttribute('data-path'));
            else if (act === 'unload') doUnload();
            else if (act === 'delete') doDelete(b.getAttribute('data-path'), b.getAttribute('data-name'));
            else if (act === 'test') doTest();
            else if (act === 'run') doRun();
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && root && !root.hidden) close();
        });
    }

    function renderStatus(dev, info) {
        var nativeOk = bridge();
        var backend = (info && info.backend) || {};
        var loaded = info && info.session && info.session.loaded;
        statusEl.innerHTML =
            '<div class="row"><span class="dot ' + (nativeOk ? 'ok' : 'bad') + '"></span>' +
            '<b>' + (nativeOk ? 'Mesin native siap' : 'Mode pratinjau (tanpa native)') + '</b>' +
            '<span class="tag">' + esc(backend.backend || 'stub') + '</span>' +
            (loaded ? '<span class="tag on">model dimuat</span>' : '') + '</div>' +
            '<div class="meta">' +
            '<span>RAM heap ' + esc(dev.heapUsedMb || '—') + '/' + esc(dev.heapMaxMb || '—') + ' MB</span>' +
            '<span>' + esc(dev.cores || '—') + ' core</span>' +
            '<span>' + (loaded && info.session ? ('ctx ' + info.session.n_ctx + ' · gpu ' + info.session.n_gpu_layers) : 'model belum dimuat') + '</span>' +
            '</div>' +
            (nativeOk ? '' : '<div class="warn">Panel ini aktif penuh di aplikasi Android (build NDK). ' +
                'Di browser, hanya pratinjau antarmuka.</div>');
    }

    function renderModels() {
        if (!models.length) {
            listEl.innerHTML = '<div class="empty">Belum ada model. Impor berkas <b>.gguf</b> (Q4_K_M disarankan).</div>';
            return;
        }
        listEl.innerHTML = models.map(function (m) {
            return '<div class="vtf-llm-row">' +
                '<div class="nm"><b>' + esc(m.name) + '</b><span>' + esc(m.mb) + ' MB</span></div>' +
                '<div class="acts">' +
                '<button data-act="load" data-path="' + esc(m.path) + '">Muat</button>' +
                '<button class="ghost" data-act="delete" data-path="' + esc(m.path) + '" data-name="' + esc(m.name) + '">Hapus</button>' +
                '</div></div>';
        }).join('');
    }

    function buildBody() {
        bodyEl.innerHTML =
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4>Model</h4>' +
            '    <div class="btns"><button data-act="import">Impor .gguf</button>' +
            '    <button class="ghost" data-act="unload">Lepas</button></div></div>' +
            '  <div data-role="models" class="vtf-llm-list"></div>' +
            '  <div data-role="progress" class="vtf-llm-progress" hidden><i></i></div>' +
            '  <p class="note">Format <b>.safetensors</b> dikenali, tetapi inferensi butuh GGUF. ' +
            'Konversi dengan <code>convert_hf_to_gguf.py</code> lalu impor hasil .gguf.</p>' +
            '</section>' +
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4>Anggaran RAM</h4><button class="ghost" data-act="refresh">Hitung ulang</button></div>' +
            '  <div data-role="budget" class="vtf-llm-budget">Pilih model untuk melihat perkiraan.</div>' +
            '</section>' +
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4>Parameter</h4></div>' +
            '  <label class="slider"><span>Konteks (n_ctx)</span><input type="range" min="512" max="4096" step="256" value="' + opts.n_ctx + '" data-opt="n_ctx"><b data-val="n_ctx">' + opts.n_ctx + '</b></label>' +
            '  <label class="slider"><span>GPU layers</span><input type="range" min="0" max="32" step="1" value="' + opts.n_gpu_layers + '" data-opt="n_gpu_layers"><b data-val="n_gpu_layers">' + opts.n_gpu_layers + '</b></label>' +
            '  <label class="slider"><span>Maks token</span><input type="range" min="64" max="1024" step="32" value="' + opts.max_tokens + '" data-opt="max_tokens"><b data-val="max_tokens">' + opts.max_tokens + '</b></label>' +
            '  <label class="slider"><span>Temperature</span><input type="range" min="0" max="150" step="5" value="' + Math.round(opts.temperature * 100) + '" data-opt="temperature"><b data-val="temperature">' + opts.temperature + '</b></label>' +
            '  <p class="note">GPU layers 0 = paling stabil. Naikkan bila perangkat punya Vulkan/OpenCL sehat.</p>' +
            '</section>' +
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4>Uji generasi</h4><button data-act="run">Jalankan</button></div>' +
            '  <textarea data-role="prompt" rows="2" placeholder="mis. Jelaskan cara membuat avatar dasar">Buat satu kalimat sapaan untuk pengguna VTuber Forge.</textarea>' +
            '  <pre data-role="out" class="vtf-llm-out" hidden></pre>' +
            '</section>';
        listEl = bodyEl.querySelector('[data-role="models"]');

        bodyEl.querySelectorAll('input[data-opt]').forEach(function (inp) {
            inp.addEventListener('input', function () {
                var key = inp.getAttribute('data-opt');
                var v = Number(inp.value);
                if (key === 'temperature') { opts.temperature = v / 100; bodyEl.querySelector('[data-val="temperature"]').textContent = opts.temperature.toFixed(2); }
                else { opts[key] = v; bodyEl.querySelector('[data-val="' + key + '"]').textContent = v; }
            });
        });
    }

    async function refresh() {
        if (!bridge()) {
            renderStatus({}, { backend: { backend: 'stub' } });
            models = [];
            renderModels();
            return;
        }
        var dev = facade.device();
        var info = await request('info');
        var res = facade.listModels();
        models = (res && res.models) || [];
        renderStatus(dev || {}, info || {});
        renderModels();
    }

    // ------------------------------------------------------------- actions

    async function doImport() {
        if (busy) return;
        var prog = bodyEl.querySelector('[data-role="progress"]');
        var res = await facade.pick();
        if (res && res.cancelled) return;
        if (!res || !res.ok) { toast('⚠ ' + ((res && res.error) || 'impor gagal')); return; }
        toast('✓ Model diimpor: ' + res.name + ' (' + res.mb + ' MB)');
        await refresh();
        var bud = await facade.budget(res.path);
        showBudget(bud);
        if (prog) { prog.hidden = true; }
    }

    function showBudget(b) {
        var box = bodyEl.querySelector('[data-role="budget"]');
        if (!box) return;
        if (!b || b.ok === false && !b.verdict) {
            box.innerHTML = '<span class="bad">' + esc((b && b.error) || 'tidak bisa menghitung') + '</span>';
            return;
        }
        var cls = b.verdict === 'fits' ? 'ok' : b.verdict === 'reduced' ? 'warn' : 'bad';
        box.innerHTML =
            '<div class="row"><span class="tag ' + cls + '">' + esc(b.verdict) + '</span>' +
            '<span>' + esc(b.format) + ' · ' + esc(b.file_mb) + ' MB</span></div>' +
            '<div class="meta"><span>perkiraan pakai ' + esc(b.resident_mb) + ' MB</span>' +
            '<span>tersedia ' + esc(b.available_mb) + ' MB</span>' +
            '<span>ctx ' + esc(b.n_ctx) + ' · gpu ' + esc(b.n_gpu_layers) + '</span></div>' +
            '<p class="note">' + esc(b.reason || '') + '</p>';
    }

    async function doLoad(path) {
        if (busy) return;
        busy = true;
        toast('Memuat model…');
        var res = await facade.load(path, opts);
        busy = false;
        if (!res || !res.ok) {
            toast('⚠ ' + ((res && res.error) || 'gagal memuat'));
            if (res && res.hint) setTimeout(function () { toast(res.hint); }, 900);
            return;
        }
        toast('✓ Model siap' + (res.reduced ? ' (parameter diturunkan agar tidak OOM)' : ''));
        await refresh();
    }

    async function doUnload() {
        await facade.unload();
        toast('Model dilepas, RAM dibebaskan.');
        await refresh();
    }

    function doDelete(path, name) {
        var ok = window.confirm ? window.confirm('Hapus model ' + name + '?') : true;
        if (!ok) return;
        var res = facade.remove(path);
        toast(res && res.ok ? 'Model dihapus.' : '⚠ gagal menghapus');
        refresh();
    }

    async function doRun() {
        var prompt = (bodyEl.querySelector('[data-role="prompt"]') || {}).value || 'Halo';
        var out = bodyEl.querySelector('[data-role="out"]');
        out.hidden = false;
        out.textContent = 'Menghasilkan…';
        var res = await facade.generate(prompt, opts);
        if (!res || !res.ok) { out.textContent = '⚠ ' + ((res && res.error) || 'gagal'); return; }
        out.textContent = res.text + '\n\n— ' + res.tokens + ' token · ' + res.ms + ' ms · ' + res.backend;
    }

    async function doTest() {
        toast('Menguji mesin…');
        var r = await facade.generate('Balas satu kata: siap', { max_tokens: 16 });
        toast(r && r.ok ? '✓ Mesin menjawab: ' + r.text.slice(0, 40) : '⚠ ' + ((r && r.error) || 'tidak merespons'));
    }

    function open() {
        build();
        root.hidden = false;
        if (!bodyEl.childElementCount) buildBody();
        refresh();
        setTimeout(function () {
            var first = root.querySelector('button');
            if (first) first.focus();
        }, 40);
    }

    function close() { if (root) root.hidden = true; }

    // Tombol di panel kiri (delegasi, karena panel dirender ulang saat boot).
    document.addEventListener('click', function (e) {
        var btn = e.target.closest && e.target.closest('#openAiModels');
        if (btn) { e.preventDefault(); open(); }
    });

    window.VtfLlm = facade;
    window.VtfAiModels = { open: open, close: close, refresh: refresh };
})();
