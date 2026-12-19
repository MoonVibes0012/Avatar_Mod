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
 *
 * Sejak 2.1.1 panel ini juga mengatur:
 *  - ⚡ Performa: flash attention, KV cache terkuantisasi, GPU layers, thread
 *    big.LITTLE. Semua disimpan di localStorage dan dikirim ke LlmConfig.
 *  - Paksa Tool Call: Auto / Native / Forced (lihat js/ai/tool_call_engine.js).
 *  - Thinking Mode: Off / Auto / Always + anggaran token pikir.
 *  - Guardrails: indikator kesehatan, mode strict, eskalasi, uji model.
 */
(function () {
    'use strict';

    var root = null, listEl = null, statusEl = null, bodyEl = null;
    var seq = 0, pending = Object.create(null);
    var opts = { n_ctx: 2048, n_gpu_layers: 0, max_tokens: 256, temperature: 0.7 };
    var models = [], busy = false;

    // ---- preferensi yang bertahan antar sesi
    var PERF_KEY = 'vtf.llm.perf.v1';
    var GUARD_KEY = 'vtf.llm.guard.v1';

    var perf = {
        flash_attn: true,     // hemat 30–50% KV cache
        kv: 'q8_0',           // f16 | q8_0 | q4_0
        n_threads: 0,         // 0 = otomatis (big.LITTLE)
        gpu: 'auto'           // auto | cpu | gpu
    };

    var guardPrefs = {
        strict: true,         // guardrails ketat: retry + eskalasi penuh
        toolMode: 'auto',     // auto | native | forced
        thinking: 'auto',     // off | auto | always
        thinkBudget: 192,
        maxRetry: 2,
        repeat: 1.12,
        modelTier: 'auto',    // auto | tiny | small | standard
        lang: 'id'            // id | en — bahasa jawaban & blok berpikir
    };

    function readPrefs() {
        try {
            var p = JSON.parse(localStorage.getItem(PERF_KEY) || 'null');
            if (p && typeof p === 'object') perf = Object.assign(perf, p);
            var g = JSON.parse(localStorage.getItem(GUARD_KEY) || 'null');
            if (g && typeof g === 'object') guardPrefs = Object.assign(guardPrefs, g);
            if (guardPrefs.temperature !== undefined) opts.temperature = guardPrefs.temperature;
        } catch (e) { /* localStorage bisa diblokir: pakai default */ }
    }

    function savePrefs() {
        try {
            localStorage.setItem(PERF_KEY, JSON.stringify(perf));
            localStorage.setItem(GUARD_KEY, JSON.stringify(guardPrefs));
        } catch (e) { /* diamkan */ }
    }

    // ---------------------------------------------------------- transport

    function bridge() {
        return (window.VtfLocalLlm && typeof window.VtfLocalLlm.call === 'function') ? window.VtfLocalLlm : null;
    }

    /**
     * Batas waktu per operasi. Sebelumnya `request()` tidak punya timeout sama
     * sekali: kalau proses native mati di tengah pemuatan (OOM killer) atau
     * panggilan JNI menggantung, promise tidak pernah selesai dan panel tetap
     * "memuat…" selamanya. Bagi pengguna itu terasa seperti aplikasi beku,
     * dan tidak ada satu pun pesan yang bisa dilaporkan.
     */
    var TIMEOUTS = {
        load: 300000,       // 5 menit: model 4B di HP lambat masih wajar
        optimize: 600000,   // 10 menit: re-quant menulis ulang seluruh berkas
        generate: 180000,
        model_meta: 30000,
        budget: 20000,
        info: 15000,
        unload: 20000
    };

    function request(op, payload, timeoutMs) {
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
            var ms = Number(timeoutMs) || TIMEOUTS[op] || 90000;
            var settled = false;
            var timer = setTimeout(function () {
                if (!pending[id]) return;
                delete pending[id];
                settled = true;
                if (window.VtfCrash) {
                    window.VtfCrash.noteNative(op, { ok: false, error: 'timeout ' + Math.round(ms / 1000) + ' s' });
                }
                resolve({
                    ok: false,
                    timeout: true,
                    error: 'mesin native tidak menjawab dalam ' + Math.round(ms / 1000) + ' detik (' + op + ')',
                    hint: 'Model mungkin kehabisan RAM atau proses native berhenti. Lepas model, lalu muat ulang.'
                });
            }, ms);
            pending[id] = function (obj) {
                if (settled) return;
                clearTimeout(timer);
                resolve(obj);
            };
            try {
                var body = Object.assign({ op: op }, payload || {});
                b.call(JSON.stringify(body), id);
            } catch (e) {
                delete pending[id];
                clearTimeout(timer);
                settled = true;
                // Jembatan native melempar (WebView dimatikan, JNI error, JSON
                // paylaod terlalu besar). Catat supaya "model siap tapi panel
                // diam" punya jejak, bukan hanya toast yang lewat.
                if (window.VtfCrash) {
                    window.VtfCrash.noteNative(op, { ok: false, error: String(e && e.message || e) });
                }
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

    // ------------------------------------------------------------- config

    /**
     * Konfigurasi performa untuk LlmConfig native (JNI).
     * Nama field sengaja sama dengan GenerationConfig di Rust.
     */
    function perfConfig() {
        var out = {
            flash_attn: !!perf.flash_attn,
            type_k: perf.kv === 'f16' ? 'f16' : perf.kv,
            type_v: perf.kv === 'f16' ? 'f16' : perf.kv,
            n_threads: Number(perf.n_threads) || 0
        };
        if (perf.gpu === 'cpu') out.n_gpu_layers = 0;
        return out;
    }

    function guardConfig() {
        return {
            strict: !!guardPrefs.strict,
            tool_mode: guardPrefs.toolMode,
            thinking: guardPrefs.thinking,
            think_tokens: Number(guardPrefs.thinkBudget) || 0,
            max_retry: Number(guardPrefs.maxRetry) || 0,
            repeat_penalty: Number(guardPrefs.repeat) || 1.12,
            model_tier: guardPrefs.modelTier
        };
    }

    // ------------------------------------------------------------ estimasi

    /** Perkiraan parameter (miliar) dari nama berkas model. */
    function paramsB(name) {
        var m = /(\d+(?:\.\d+)?)\s*[bB](?![A-Za-z])/.exec(String(name || '').replace(/_/g, '-'));
        return m ? parseFloat(m[1]) : 1;
    }

    /**
     * Perkiraan RAM: bobot + KV cache + buffer compute.
     * KV cache tumbuh linear terhadap n_ctx; Q8 memotong ~47%, Q4 ~72%,
     * dan flash attention memotong puncak alokasi ~30–50%.
     */
    function estimateRamMb(fileMb, p) {
        var pb = paramsB(currentModelName || '');
        var kvFactor = perf.kv === 'q8_0' ? 0.53 : perf.kv === 'q4_0' ? 0.28 : 1;
        var flashFactor = perf.flash_attn ? 0.62 : 1;
        var kvMb = (opts.n_ctx / 1024) * pb * 44 * kvFactor * flashFactor;
        var base = Number(fileMb || 0);
        return Math.round(base + kvMb + 180);
    }

    function maxLayers(name) {
        var pb = paramsB(name);
        return pb >= 7 ? 40 : pb >= 3 ? 28 : pb >= 1 ? 24 : 20;
    }

    function readoutText() {
        var gpuMax = maxLayers(currentModelName || '');
        var ram = estimateRamMb(currentModelMb, perf);
        var base = 'Flash Attn: ' + (perf.flash_attn ? 'Aktif' : 'Mati') +
            ' · KV: ' + String(perf.kv).toUpperCase() +
            ' · GPU: ' + opts.n_gpu_layers + '/' + gpuMax +
            ' · Thread: ' + (Number(perf.n_threads) || 'auto') +
            ' · Est RAM: ' + (ram / 1024).toFixed(1) + ' GB';
        // Skema quant dari tabel tensor, bukan general.file_type: model
        // "shrunk"/selective-quant (mis. output.weight Q6_K + layer IQ2_S)
        // hanya punya satu label metadata, sehingga pengguna tidak tahu
        // mengapa RAM/kecepatannya berbeda dari label di nama berkas.
        if (currentQuant) base += ' · Quant: ' + currentQuant;
        if (window.VtfEffort) base += ' · Upaya: ' + window.VtfEffort.preset().short;
        return base;
    }

    var currentModelName = '';
    var currentModelMb = 0;
    var currentQuant = '';

    // ------------------------------------------------------------- facade

    var facade = {
        available: function () { return !!bridge(); },
        info: function () { return request('info'); },
        load: function (path, o) {
            return request('load', Object.assign({ path: path }, o || opts, perfConfig(), guardConfig()));
        },
        unload: function () { return request('unload'); },
        generate: function (prompt, o) {
            return request('generate', Object.assign({
                prompt: String(prompt || ''),
                max_tokens: opts.max_tokens,
                temperature: opts.temperature,
                repeat_penalty: guardPrefs.repeat,
                flash_attn: perf.flash_attn,
                type_k: perf.kv,
                type_v: perf.kv
            }, o || {}));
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
        opts: function () { return Object.assign({}, opts, perfConfig(), guardConfig()); },
        perf: function () { return Object.assign({}, perf); },
        guard: function () { return Object.assign({}, guardPrefs); },
        setGuard: function (key, value) {
            if (!key) return false;
            guardPrefs[key] = value;
            savePrefs();
            try { document.dispatchEvent(new CustomEvent('vtf:guard', { detail: { key: key, value: value } })); } catch (e) {}
            return true;
        },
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

    function switchRow(label, desc, checked, key, group) {
        return '<label class="vtf-switch"><input type="checkbox" data-switch="' + key + '" data-group="' + group + '"' +
            (checked ? ' checked' : '') + '><span class="track"><i></i></span>' +
            '<span class="lb"><b>' + esc(label) + '</b>' + (desc ? '<small>' + esc(desc) + '</small>' : '') + '</span></label>';
    }

    function segRow(label, key, group, options, value) {
        var btns = options.map(function (o) {
            return '<button type="button" class="vtf-seg-b' + (o.v === value ? ' on' : '') +
                '" data-seg="' + key + '" data-group="' + group + '" data-v="' + esc(o.v) + '">' + esc(o.t) + '</button>';
        }).join('');
        return '<div class="vtf-segrow"><span class="k">' + esc(label) + '</span><div class="vtf-seg">' + btns + '</div></div>';
    }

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
            else if (act === 'optimize') doOptimize(b.getAttribute('data-path'), b.getAttribute('data-name'), b.getAttribute('data-bytes'));
            else if (act === 'test') doTest();
            else if (act === 'run') doRun();
            else if (act === 'probe') doProbe();
            else if (act === 'effort-reset') {
                if (window.VtfEffort) {
                    window.VtfEffort.resetOverrides();
                    applyEffortToGuard();
                    refreshEffort();
                    toast('Override effort direset ke preset ' + window.VtfEffort.preset().label);
                }
            }
            else if (act === 'reset-cb') doResetBreaker();
            else if (act === 'distill-patterns') openDistillPatterns();
            else if (act === 'distill-collect') collectDistillTraces();
            else if (act === 'distill-cancel') cancelDistillCollect();
            else if (act === 'vision-paste') pasteVisionImage();
            else if (act === 'vision-build3d') build3dFromCurrent();
            else if (act === 'reason-verify') doReverify();
            else if (act === 'reason-preview') showReasonSteps();
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && root && !root.hidden) close();
        });
    }

    // ---- backend stub & diagnostik native -------------------------------
    // Backend "stub" berarti .so yang termuat tidak membawa llama.cpp. Itu
    // BUKAN "mode normal", jadi panel harus berteriak: badge merah + panduan,
    // bukan tag abu-abu yang mudah terlewat.
    var LOAD_HINT =
        'Bangun ulang pustaka native: ANDROID_NDK_HOME=<ndk> ./gradlew buildRustNdk ' +
        '(cargo ndk --features llm,jni-bridge). Tanpa langkah ini panel AI hanya bisa ' +
        'menampilkan UI, bukan menjalankan .gguf.';

    function backendName(info) {
        var b = (info && info.backend) || {};
        return String(b.backend || b.name || '').toLowerCase();
    }

    function isStub(info) {
        var n = backendName(info);
        return n === 'stub' || n === 'stub-debug' || n === 'none';
    }

    function libLines(dev) {
        var libs = (dev && dev.libs) || [];
        if (!libs.length) return 'tidak ada .so di nativeLibraryDir';
        return libs.map(function (l) {
            return String(l.name || '?') + ' (' + String(l.mb || '?') + ' MB)';
        }).join(', ');
    }

    function renderStatus(dev, info) {
        var nativeOk = !!(dev && dev.native) && !!(bridge());
        var stub = nativeOk && isStub(info);
        var healthy = nativeOk && !stub;
        var tag = backendName(info) || (nativeOk ? '?' : 'browser');
        var loaded = info && info.session && info.session.loaded;
        var err = (dev && dev.loadError) || (info && info.error) || '';

        statusEl.innerHTML =
            '<div class="row"><span class="dot ' + (healthy ? 'ok' : 'bad') + '"></span>' +
            '<b>' + (healthy ? 'Mesin native siap' : stub ? 'BACKEND STUB — LLM tidak aktif'
                : nativeOk ? 'Pustaka termuat, backend tak dikenal'
                : 'Mode pratinjau (tanpa native)') + '</b>' +
            '<span class="tag' + (stub ? ' on' : '') + '">' + esc(tag) + '</span>' +
            (loaded ? '<span class="tag on">model dimuat</span>' : '') + '</div>' +
            '<div class="meta">' +
            '<span>RAM heap ' + esc(dev.heapUsedMb || '—') + '/' + esc(dev.heapMaxMb || '—') + ' MB</span>' +
            '<span>' + esc(dev.cores || '—') + ' core</span>' +
            '<span>ABI ' + esc((dev && dev.abi) || '—') + '</span>' +
            '<span>' + (loaded && info.session ? ('ctx ' + info.session.n_ctx + ' · gpu ' + info.session.n_gpu_layers) : 'model belum dimuat') + '</span>' +
            '</div>' +
            (stub ? '<div class="warn">Backend <b>' + esc(tag) + '</b> tidak menjalankan llama.cpp' +
                    ' (0/5 probe akan gagal). ' + LOAD_HINT + '</div>' : '') +
            (!nativeOk && bridge() && err ? '<div class="warn">loadLibrary gagal: <code>' + esc(err) + '</code><br>' + LOAD_HINT + '</div>' : '') +
            (!nativeOk && !bridge() ? '<div class="warn">Panel ini aktif penuh di aplikasi Android (build NDK). ' +
                'Di browser, hanya pratinjau antarmuka.</div>' : '') +
            '<details class="vtf-diag"><summary>Diagnostik native</summary>' +
            '<pre class="vtf-llm-out">' +
            'ABI         : ' + esc((dev && dev.abis) || (dev && dev.abi) || '—') + '\n' +
            'SDK / page  : ' + esc(dev.sdk || '—') + ' / ' + esc(dev.pageSizeKb || '—') + ' KB\n' +
            'lib dir     : ' + esc(dev.nativeLibraryDir || '—') + '\n' +
            '.so         : ' + esc(libLines(dev)) + '\n' +
            'versi native: ' + esc((dev && dev.version) || '—') + '\n' +
            'backend     : ' + esc(tag) + '\n' +
            'load error  : ' + esc(err || '—') +
            '</pre></details>';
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
                '<button class="ghost" data-act="optimize" data-path="' + esc(m.path) + '" data-name="' + esc(m.name) + '" data-bytes="' + esc(m.bytes || 0) + '">Optimalkan</button>' +
                '<button class="ghost" data-act="delete" data-path="' + esc(m.path) + '" data-name="' + esc(m.name) + '">Hapus</button>' +
                '</div></div>';
        }).join('');
    }

    function buildBody() {
        var effBtns = (window.VtfEffort ? window.VtfEffort.ORDER : ['low', 'medium', 'high', 'veryhigh', 'ultra'])
            .map(function (id) {
                var tip = window.VtfEffort ? window.VtfEffort.tooltip(id) : id;
                var label = window.VtfEffort ? window.VtfEffort.preset(id).short : id;
                return '<button type="button" class="vtf-seg-b" data-effort-seg="' + id + '" role="radio" ' +
                    'aria-checked="false" data-tip="' + esc(tip) + '">' + esc(label) + '</button>';
            }).join('');
        bodyEl.innerHTML =
            // ------------------------------------------------------ effort (⚡⚡)
            '<section class="vtf-llm-sec" id="vtfEffortSec" data-role="effort-sec">' +
            '  <div class="hd"><h4><span class="h-ico"></span>Pengaturan Upaya</h4>' +
            '    <span class="tag" data-role="effort-tag">Menengah</span></div>' +
            '  <div class="vtf-seg vtf-seg-effort" role="radiogroup" aria-label="Tingkat upaya AI" ' +
            '       data-role="effort-seg" style="width:100%">' + effBtns + '</div>' +
            '  <div class="vtf-readout" data-role="effort-readout">Effort: Menengah</div>' +
            '  <div class="vtf-inline">' +
            '    <button type="button" class="ghost" data-act="effort-reset">Reset override</button>' +
            '  </div>' +
            '  <p class="note" data-role="effort-note">Semakin tinggi, semakin banyak berpikir, retry, dan verifikasi — ' +
            'tetapi semakin lambat. NLU tetap menjadi cadangan di semua tingkat.</p>' +
            '</section>' +

            // ---------------------------------------------------------- model
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4>Model</h4>' +
            '    <div class="btns"><button data-act="import">Impor .gguf</button>' +
            '    <button class="ghost" data-act="unload">Lepas</button></div></div>' +
            '  <div data-role="models" class="vtf-llm-list"></div>' +
            '  <div data-role="progress" class="vtf-llm-progress" hidden><i></i></div>' +
            '  <p class="note">Format <b>.safetensors</b> dikenali, tetapi inferensi butuh GGUF. ' +
            'Konversi dengan <code>convert_hf_to_gguf.py</code> lalu impor hasil .gguf.</p>' +
            '</section>' +

            // ------------------------------------------------ performa (⚡)
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4><span class="h-ico"></span>Performa LLM</h4><span class="tag on" data-role="perf-badge">Hemat 30–50% KV</span></div>' +
            switchRow('Flash Attention',
                'Mengurangi KV cache & memori sementara hingga ~50% saat konteks panjang',
                perf.flash_attn, 'flash_attn', 'perf') +
            segRow('KV Cache', 'kv', 'perf', [
                { v: 'f16', t: 'FP16' }, { v: 'q8_0', t: 'Q8' }, { v: 'q4_0', t: 'Q4' }
            ], perf.kv) +
            '<label class="slider"><span>GPU layers</span><input type="range" min="0" max="40" step="1" value="' +
            opts.n_gpu_layers + '" data-opt="n_gpu_layers"><b data-val="n_gpu_layers">' + opts.n_gpu_layers + '</b></label>' +
            '<div class="vtf-inline"><span class="tag" data-role="gpu-tag">Vulkan/OpenCL: cek perangkat</span>' +
            '<span class="tag" data-role="cpu-tag">CPU NEON</span></div>' +
            '<label class="slider"><span>Thread (0 = otomatis)</span><input type="range" min="0" max="12" step="1" value="' +
            (Number(perf.n_threads) || 0) + '" data-opt="n_threads"><b data-val="n_threads">' +
            (Number(perf.n_threads) || 'auto') + '</b></label>' +
            '  <div class="vtf-readout" data-role="readout">' + esc(readoutText()) + '</div>' +
            '  <p class="note">Thread 0 memakai big.LITTLE: hanya inti besar dihitung, inti kecil ' +
            'disisakan untuk UI 60fps. KV Q8 butuh flash attention agar stabil.</p>' +
            '</section>' +

            // -------------------------------- Force Distill DeepSeek (🧠)
            '<section class="vtf-llm-sec" id="vtfDistillSec" data-role="distill-sec">' +
            '  <div class="hd"><h4><span class="h-ico"></span>Force Distill DeepSeek</h4>' +
            '    <span class="tag" data-role="distill-tag">Off</span></div>' +
            '  <div class="vtf-segrow"><span class="k">Intensitas</span>' +
            '    <div class="vtf-seg" role="radiogroup" aria-label="Intensitas Force Distill">' +
            '      <button type="button" class="vtf-seg-b" data-distill-seg="off" role="radio" aria-checked="false">Off</button>' +
            '      <button type="button" class="vtf-seg-b" data-distill-seg="light" role="radio" aria-checked="false">Light</button>' +
            '      <button type="button" class="vtf-seg-b" data-distill-seg="full" role="radio" aria-checked="false">Full</button>' +
            '    </div></div>' +
            '  <div class="vtf-readout" data-role="distill-readout">Distill: Off</div>' +
            '  <label class="slider" data-role="distill-min-row"><span>Panjang minimum thinking</span>' +
            '    <input type="range" min="0" max="256" step="16" value="96" data-distill="min">' +
            '    <b data-distill-val="min">96</b></label>' +
            '  <div class="vtf-inline">' +
            '    <button type="button" class="ghost" data-act="distill-patterns">Lihat pola</button>' +
            '    <button type="button" class="ghost" data-act="distill-collect">Kumpulkan trace</button>' +
            '  </div>' +
            '  <div class="vtf-probe" data-role="distill-progress" hidden></div>' +
            '  <p class="note" data-role="distill-lang">Bahasa thinking: Indonesia</p>' +
            '  <p class="note">Light = satu kalimat template reasoning. Full = template + few-shot + panjang minimum. ' +
            'Hanya dipakai saat model benar-benar dipanggil (bukan NLU).</p>' +
            '</section>' +

            // ------------------------------- Force Reasoning R1-Style (🧠🧠)
            '<section class="vtf-llm-sec" id="vtfReasonSec" data-role="reason-sec">' +
            '  <div class="hd"><h4><span class="h-ico"></span>Force Reasoning (R1-Style)</h4>' +
            '    <span class="tag" data-role="reason-tag">Off</span></div>' +
            '  <div class="vtf-segrow"><span class="k">Mode</span>' +
            '    <div class="vtf-seg" role="radiogroup" aria-label="Mode reasoning">' +
            '      <button type="button" class="vtf-seg-b" data-reason-seg="off" role="radio" aria-checked="false">Off</button>' +
            '      <button type="button" class="vtf-seg-b" data-reason-seg="r1" role="radio" aria-checked="false">R1-Style</button>' +
            '    </div></div>' +
            '  <div class="vtf-readout" data-role="reason-readout">Reasoning: Off</div>' +
            '  <label class="slider" data-role="reason-max-row"><span>Max Reasoning Tokens</span>' +
            '    <input type="range" min="128" max="2048" step="64" value="512" data-reason="max">' +
            '    <b data-reason-val="max">512</b></label>' +
            '  <div class="vtf-inline">' +
            '    <button type="button" class="ghost" data-act="reason-verify">Verifikasi ulang</button>' +
            '    <button type="button" class="ghost" data-act="reason-preview">Lihat langkah</button>' +
            '  </div>' +
            '  <div class="vtf-probe" data-role="reason-out" hidden></div>' +
            '  <p class="note">R1-Style memaksa rantai penalaran panjang: Langkah 1..N, Verifikasi, Koreksi. ' +
            'Ini template prompt, bukan bobot model R1.</p>' +
            '</section>' +

            // ------------------------------------------ Mode Fiksi (📖)
            '<section class="vtf-llm-sec" id="vtfFictionSec" data-role="fiction-sec">' +
            '  <div class="hd"><h4><span class="h-ico"></span>Mode Fiksi (Cerita/Roleplay)</h4>' +
            '    <span class="tag" data-role="fiction-tag">Off</span></div>' +
            '  <div class="vtf-segrow"><span class="k">Mode</span>' +
            '    <div class="vtf-seg" role="radiogroup" aria-label="Mode fiksi">' +
            '      <button type="button" class="vtf-seg-b" data-fiction-seg="off" role="radio" aria-checked="false">Off</button>' +
            '      <button type="button" class="vtf-seg-b" data-fiction-seg="fiction" role="radio" aria-checked="false">Cerita</button>' +
            '      <button type="button" class="vtf-seg-b" data-fiction-seg="roleplay" role="radio" aria-checked="false">Roleplay</button>' +
            '    </div></div>' +
            '  <div class="vtf-readout" data-role="fiction-readout">Mode fiksi: Off</div>' +
            '  <p class="note" data-role="fiction-note">Hanya mengubah gaya (suara naratif, kontinuitas watak). ' +
            'Kebijakan keselamatan aplikasi tetap berlaku.</p>' +
            '</section>' +

            // ------------------------------------ tool call & thinking
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4>Paksa Tool Call &amp; Berpikir</h4></div>' +
            segRow('Tool Call', 'toolMode', 'guard', [
                { v: 'auto', t: 'Auto' }, { v: 'native', t: 'Native' }, { v: 'forced', t: 'Forced' }
            ], guardPrefs.toolMode) +
            segRow('Thinking', 'thinking', 'guard', [
                { v: 'off', t: 'Off' }, { v: 'auto', t: 'Auto' }, { v: 'always', t: 'Always' }
            ], guardPrefs.thinking) +
            segRow('Bahasa berpikir &amp; jawaban', 'lang', 'guard', [
                { v: 'id', t: 'Indonesia' }, { v: 'en', t: 'English' }
            ], guardPrefs.lang || 'id') +
            '<label class="slider"><span>Maks token berpikir</span><input type="range" min="0" max="512" step="32" value="' +
            guardPrefs.thinkBudget + '" data-opt="thinkBudget"><b data-val="thinkBudget">' + guardPrefs.thinkBudget + '</b></label>' +
            '  <p class="note" data-role="capability">Auto: format dipilih dari keluarga model ' +
            '(Qwen/Llama 3.1/Mistral = native, Gemma/Phi = forced).</p>' +
            '</section>' +

            // ------------------------------------------- vision (📷)
            '<section class="vtf-llm-sec" id="vtfVisionSec" data-role="vision-sec">' +
            '  <div class="hd"><h4><span class="h-ico"></span>Vision (Foto)</h4>' +
            '    <span class="tag" data-role="vision-tag">Auto</span></div>' +
            '  <div class="vtf-segrow"><span class="k">Mode</span>' +
            '    <div class="vtf-seg" role="radiogroup" aria-label="Mode vision">' +
            '      <button type="button" class="vtf-seg-b" data-vision-seg="native" role="radio" aria-checked="false">Native</button>' +
            '      <button type="button" class="vtf-seg-b" data-vision-seg="forced" role="radio" aria-checked="false">Forced</button>' +
            '      <button type="button" class="vtf-seg-b" data-vision-seg="auto" role="radio" aria-checked="false">Auto</button>' +
            '    </div></div>' +
            '  <div class="vtf-inline">' +
            '    <button type="button" data-vision-pick="settings" aria-label="Upload gambar">📷 Upload Gambar</button>' +
            '    <button type="button" class="ghost" data-act="vision-paste" aria-label="Tempel gambar dari clipboard">📋 Tempel dari clipboard</button>' +
            '  </div>' +
            '  <div class="vtf-vision-prev" data-role="vision-prev" hidden></div>' +
            '  <div class="vtf-inline">' +
            '    <button type="button" class="ghost" data-act="vision-build3d" data-role="vision-build3d">🧊 Bangun 3D dari gambar</button>' +
            '  </div>' +
            '  <label class="vtf-switch"><input type="checkbox" data-switch="autoBuild3d" data-group="i2d">' +
            '    <span class="track"><i></i></span><span class="lb"><b>Auto-build 3D saat unggah</b>' +
            '    <small>Langsung membangun primitif setiap kali foto diunggah</small></span></label>' +
            '  <div class="vtf-readout" data-role="i2d-readout">Image-to-3D: Aktif</div>' +
            '  <div class="vtf-probe" data-role="i2d-panel" hidden></div>' +
            '  <p class="note" id="vtfVisionModeInfo">Auto — mode dipilih dari metadata model (model teks → Forced).</p>' +
            '</section>' +

            // ------------------------------------------- guardrails
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4><span class="h-ico"></span>Guardrails</h4>' +
            '    <div class="btns"><button class="ghost" data-act="reset-cb">Reset</button>' +
            '    <button data-act="probe">Uji Model</button></div></div>' +
            '  <div class="vtf-health" data-role="health"><span class="h dot-ok">🟢</span>' +
            '    <b>Stabil</b><small>0 kegagalan beruntun</small></div>' +
            switchRow('Guardrails Strict', 'Perbaiki JSON, deteksi loop, eskalasi 4 level',
                guardPrefs.strict, 'strict', 'guard') +
            '<label class="slider"><span>Temperature</span><input type="range" min="0" max="120" step="5" value="' +
            Math.round(opts.temperature * 100) + '" data-opt="temperature"><b data-val="temperature">' +
            opts.temperature.toFixed(2) + '</b></label>' +
            '<label class="slider"><span>Repetition penalty</span><input type="range" min="100" max="160" step="2" value="' +
            Math.round(guardPrefs.repeat * 100) + '" data-opt="repeat"><b data-val="repeat">' +
            Number(guardPrefs.repeat).toFixed(2) + '</b></label>' +
            '<label class="slider"><span>Maks retry</span><input type="range" min="0" max="4" step="1" value="' +
            guardPrefs.maxRetry + '" data-opt="maxRetry"><b data-val="maxRetry">' + guardPrefs.maxRetry + '</b></label>' +
            '<div class="vtf-probe" data-role="probe" hidden></div>' +
            '</section>' +

            // ---------------------------------------------------------- ctx
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4>Konteks &amp; Anggaran</h4><button class="ghost" data-act="refresh">Hitung ulang</button></div>' +
            '<label class="slider"><span>Konteks (n_ctx)</span><input type="range" min="512" max="4096" step="256" value="' +
            opts.n_ctx + '" data-opt="n_ctx"><b data-val="n_ctx">' + opts.n_ctx + '</b></label>' +
            '<label class="slider"><span>Maks token jawaban</span><input type="range" min="64" max="1024" step="32" value="' +
            opts.max_tokens + '" data-opt="max_tokens"><b data-val="max_tokens">' + opts.max_tokens + '</b></label>' +
            '  <div data-role="budget" class="vtf-llm-budget">Pilih model untuk melihat perkiraan.</div>' +
            '</section>' +

            // --------------------------------------------------------- uji
            '<section class="vtf-llm-sec">' +
            '  <div class="hd"><h4>Uji generasi</h4><button data-act="run">Jalankan</button></div>' +
            '  <textarea data-role="prompt" rows="2" placeholder="mis. Jelaskan cara membuat avatar dasar">Buat satu kalimat sapaan untuk pengguna VTuber Forge.</textarea>' +
            '  <pre data-role="out" class="vtf-llm-out" hidden></pre>' +
            '</section>';

        listEl = bodyEl.querySelector('[data-role="models"]');
        bindControls();
    }

    function bindControls() {
        // slider biasa
        bodyEl.querySelectorAll('input[data-opt]').forEach(function (inp) {
            inp.addEventListener('input', function () {
                var key = inp.getAttribute('data-opt');
                var v = Number(inp.value);
                applyOpt(key, v);
                refreshReadout();
                savePrefs();
            });
        });
        // toggle
        bodyEl.querySelectorAll('input[data-switch]').forEach(function (inp) {
            inp.addEventListener('change', function () {
                var group = inp.getAttribute('data-group');
                var key = inp.getAttribute('data-switch');
                if (group === 'i2d') {
                    // Image-to-3D punya preferensinya sendiri (engine menyimpan
                    // ke localStorage-nya), bukan guardPrefs.
                    if (key === 'autoBuild3d' && window.VtfImageTo3d) {
                        window.VtfImageTo3d.setAutoBuild(inp.checked);
                        refreshI2d();
                    }
                    return;
                }
                var target = group === 'perf' ? perf : guardPrefs;
                target[key] = inp.checked;
                refreshReadout();
                savePrefs();
            });
        });
        // segmented
        bodyEl.querySelectorAll('[data-seg]').forEach(function (b) {
            b.addEventListener('click', function () {
                var group = b.getAttribute('data-group');
                var key = b.getAttribute('data-seg');
                var v = b.getAttribute('data-v');
                var target = group === 'perf' ? perf : guardPrefs;
                target[key] = v;
                var row = b.parentElement;
                row.querySelectorAll('.vtf-seg-b').forEach(function (x) { x.classList.remove('on'); });
                b.classList.add('on');
                refreshReadout();
                refreshCapability();
                savePrefs();
                if (key === 'lang' && window.VtfChat && typeof window.VtfChat.applyLanguage === 'function') {
                    try { window.VtfChat.applyLanguage(v); } catch (e) {}
                }
                if (key === 'lang') {
                    try { document.dispatchEvent(new CustomEvent('vtf:lang', { detail: { lang: v } })); } catch (e) {}
                    refreshDistill();
                }
                if (key === 'thinking') {
                    try { document.dispatchEvent(new CustomEvent('vtf:thinking', { detail: { mode: v } })); } catch (e) {}
                }
            });
        });

        // Pengaturan Upaya: klik tingkat → preset langsung dipakai mesin.
        bodyEl.querySelectorAll('[data-effort-seg]').forEach(function (b) {
            b.addEventListener('click', function () {
                var E = window.VtfEffort;
                if (!E) { toast('Modul effort belum dimuat.'); return; }
                var id = b.getAttribute('data-effort-seg');
                var r = E.setLevel(id);
                if (!r.ok) { toast('⚠ ' + r.error); return; }
                applyEffortToGuard();
                refreshEffort();
                toast('Upaya: ' + E.preset().label + ' · ' + E.readout());
                try { document.dispatchEvent(new CustomEvent('vtf:effort-level', { detail: { level: id } })); } catch (e) {}
            });
        });

        // Force Distill: segmented Off | Light | Full
        bodyEl.querySelectorAll('[data-distill-seg]').forEach(function (b) {
            b.addEventListener('click', function () {
                if (!window.VtfDistill) return;
                window.VtfDistill.setMode(b.getAttribute('data-distill-seg'));
                refreshDistill();
            });
        });
        var minInput = bodyEl.querySelector('input[data-distill="min"]');
        if (minInput) {
            minInput.addEventListener('input', function () {
                if (!window.VtfDistill) return;
                window.VtfDistill.setMinThinkingTokens(Number(minInput.value));
                refreshDistill();
            });
        }

        // Force Reasoning (R1-Style)
        bodyEl.querySelectorAll('[data-reason-seg]').forEach(function (b) {
            b.addEventListener('click', function () {
                if (!window.VtfReasoning) return;
                window.VtfReasoning.setMode(b.getAttribute('data-reason-seg'));
                refreshReasoning();
            });
        });
        var rsnMax = bodyEl.querySelector('input[data-reason="max"]');
        if (rsnMax) {
            rsnMax.addEventListener('input', function () {
                if (!window.VtfReasoning) return;
                window.VtfReasoning.setMaxTokens(Number(rsnMax.value));
                refreshReasoning();
            });
        }

        // Mode Fiksi
        bodyEl.querySelectorAll('[data-fiction-seg]').forEach(function (b) {
            b.addEventListener('click', function () {
                if (!window.VtfFiction) return;
                var mode = b.getAttribute('data-fiction-seg');
                window.VtfFiction.setMode(mode);
                // Disclaimer sekali saja per pemasangan, bukan setiap toggle.
                if (mode !== 'off' && !window.VtfFiction.disclaimerShown()) {
                    toast(window.VtfFiction.disclaimerText());
                    window.VtfFiction.markDisclaimerShown();
                }
                refreshFiction();
            });
        });
    }

    function applyOpt(key, v) {
        if (key === 'temperature') { opts.temperature = v / 100; guardPrefs.temperature = opts.temperature; setVal('temperature', opts.temperature.toFixed(2)); return; }
        if (key === 'repeat') { guardPrefs.repeat = v / 100; setVal('repeat', guardPrefs.repeat.toFixed(2)); return; }
        if (key === 'n_threads') { perf.n_threads = v; setVal('n_threads', v === 0 ? 'auto' : v); return; }
        if (key === 'thinkBudget') { guardPrefs.thinkBudget = v; setVal('thinkBudget', v); return; }
        if (key === 'maxRetry') { guardPrefs.maxRetry = v; setVal('maxRetry', v); return; }
        opts[key] = v;
        setVal(key, v);
    }

    function setVal(key, text) {
        var b = bodyEl.querySelector('[data-val="' + key + '"]');
        if (b) b.textContent = text;
    }

    function refreshReadout() {
        var r = bodyEl.querySelector('[data-role="readout"]');
        if (r) r.textContent = readoutText();
        var badge = bodyEl.querySelector('[data-role="perf-badge"]');
        if (badge) {
            badge.textContent = perf.flash_attn ? 'Hemat 30–50% KV' : 'Flash attn mati';
            badge.className = 'tag ' + (perf.flash_attn ? 'on' : 'warn');
        }
        var cpu = bodyEl.querySelector('[data-role="cpu-tag"]');
        if (cpu) cpu.textContent = 'Thread ' + (Number(perf.n_threads) || 'auto');
    }

    function refreshCapability() {
        var el2 = bodyEl.querySelector('[data-role="capability"]');
        if (!el2) return;
        var name = currentModelName || 'model.gguf';
        var tc = window.VtfToolCall;
        var mode = guardPrefs.toolMode;
        var hint = 'Auto: format dipilih dari keluarga model (Qwen/Llama 3.1/Mistral = native, Gemma/Phi = forced).';
        if (tc && mode !== 'auto') {
            el2.textContent = 'Mode dipaksa manual: ' + (mode === 'native' ? 'Native (token tool bawaan model)' : 'Forced (JSON + GBNF grammar)') + '. ' + hint;
        } else if (tc) {
            var cap = tc.detectCapability({ name: name });
            el2.textContent = 'Terdeteksi: ' + name + ' → ' + cap.mode.toUpperCase() + ' (' + cap.reason + ').';
        } else {
            el2.textContent = hint;
        }
    }

    async function refresh() {
        if (!bridge()) {
            renderStatus({ native: false, libs: [] }, { backend: { backend: 'browser' } });
            models = [];
            renderModels();
            refreshCapability();
            return;
        }
        var dev = facade.device();
        var info = await request('info');
        var res = facade.listModels();
        models = (res && res.models) || [];
        renderStatus(dev || {}, info || {});
        renderModels();
        refreshReadout();
        refreshCapability();
        renderHealth(info);
    }

    function renderHealth(info) {
        var box = bodyEl.querySelector('[data-role="health"]');
        if (!box) return;
        var rate = 0, fails = 0;
        if (window.VtfLocalAi && typeof window.VtfLocalAi.health === 'function') {
            var h = window.VtfLocalAi.health();
            rate = h.failureRate || 0;
            fails = h.failures || 0;
        }
        var icon = rate < 0.2 ? '🟢' : rate < 0.5 ? '🟡' : '🔴';
        var label = rate < 0.2 ? 'Stabil' : rate < 0.5 ? 'Cukup' : 'Butuh perhatian';
        box.innerHTML = '<span class="h">' + icon + '</span><b>' + label + '</b>' +
            '<small>' + fails + ' gagal · rate ' + Math.round(rate * 100) + '%</small>';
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
        if (busy) {
            toast('Pemuatan lain masih berjalan — tunggu sampai selesai.');
            return;
        }
        busy = true;
        try {
            // Satu model aktif per proses. Dulu "Muat" pada model kedua
            // menumpuk sesi native (bobot + KV cache dua kali) tanpa pernah
            // melepas yang lama; di HP 3–4 GB itu berakhir dengan proses
            // dibunuh OOM — terlihat oleh pengguna sebagai FC tepat setelah
            // model dimuat. Lepas dulu, baru muat.
            var pre = await request('info');
            if (pre && pre.session && pre.session.loaded) {
                var un = await request('unload');
                if (un && un.ok === false) {
                    toast('⚠ Model lama gagal dilepas: ' + (un.error || '?'));
                }
            }
            var m = models.filter(function (x) { return x.path === path; })[0];
            currentModelName = m ? m.name : path.split('/').pop();
            currentModelMb = m ? Number(m.bytes || 0) / 1048576 : 0;
            // Metadata dibaca lebih dulu supaya label quant sudah benar saat model
            // selesai dimuat (kegagalan baca tidak boleh menggagalkan pemuatan).
            try {
                var meta = await request('model_meta', { path: path });
                currentQuant = (meta && meta.quant_scheme) ? String(meta.quant_scheme) : '';
            } catch (e) { currentQuant = ''; }
            refreshReadout();
            toast('Memuat model… Flash attn ' + (perf.flash_attn ? 'aktif' : 'mati') + ' · KV ' + perf.kv.toUpperCase());
            var res = await facade.load(path, opts);
            if (!res || !res.ok) {
                if (window.VtfCrash) window.VtfCrash.noteNative('load', res || { ok: false });
                toast('⚠ ' + ((res && res.error) || 'gagal memuat'));
                if (res && res.hint) setTimeout(function () { toast(res.hint); }, 900);
                return;
            }
            toast('✓ Model siap' + (res.reduced ? ' (parameter diturunkan agar tidak OOM)' : ''));
            await refresh();
        } catch (e) {
            if (window.VtfCrash) window.VtfCrash.note('note', 'doLoad: ' + (e.message || e));
            toast('⚠ Pemuatan gagal: ' + (e.message || e));
        } finally {
            // `finally` wajib: dulu satu exception membuat `busy` tertinggal
            // true dan tombol Muat/Lepas tidak pernah bisa dipakai lagi.
            busy = false;
        }
    }

    /**
     * Buka 🎚️ Model Optimizer untuk satu model. Metadata asli (arsitektur,
     * parameter, jumlah layer) diambil dari header GGUF lewat native, supaya
     * slider target punya batas yang benar — bukan tebakan dari ukuran berkas.
     */
    async function doOptimize(path, name, bytes) {
        var opt = window.VtfModelOptimizer;
        if (!opt || typeof opt.open !== 'function') {
            toast('Modul Optimizer belum dimuat.');
            return;
        }
        var meta = await request('model_meta', { path: path });
        if (!meta || meta.ok === false) {
            toast('⚠ ' + ((meta && meta.error) || 'metadata model tidak terbaca') +
                ((meta && meta.hint) ? ' — ' + meta.hint : ''));
            return;
        }
        var dev = facade.device ? (facade.device() || {}) : {};
        var ramFree = Math.max(0, Number(dev.heapMaxMb || 0) - Number(dev.heapUsedMb || 0));
        opt.open({
            path: path,
            name: name || meta.arch,
            params: Number(meta.params || 0),
            paramsB: Number(meta.params || 0) / 1e9,
            layers: Number(meta.block_count || 0),
            embd: Number(meta.embedding || 0),
            ramFreeMb: ramFree,
            nCtx: Number(opts.n_ctx || 2048),
            sourceBpw: (Number(bytes || 0) * 8) / Math.max(1, Number(meta.params || 1)) || 4.85
        });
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

    function doResetBreaker() {
        if (window.VtfLocalAi && typeof window.VtfLocalAi.resetBreaker === 'function') {
            window.VtfLocalAi.resetBreaker();
            toast('Circuit breaker direset.');
        } else {
            toast('Tidak ada breaker aktif.');
        }
        renderHealth({});
    }

    // ---------------------------------------------------------- uji model

    /**
     * 5 probe cepat: sapaan, JSON valid, tool call, argumen numerik, dan
     * ketahanan terhadap pengulangan. Hasilnya ditampilkan sebagai daftar,
     * bukan toast, supaya user bisa melihat di mana model bermasalah.
     */
    async function doProbe() {
        var box = bodyEl.querySelector('[data-role="probe"]');
        if (!box) return;
        box.hidden = false;
        box.innerHTML = '<div class="vtf-probe-row">Menguji…</div>';
        var TC = window.VtfToolCall, OG = window.VtfOutputGuard;
        var tools = (window.VtfMcp && window.VtfMcp.listTools ? TC ? TC.fromMcp(window.VtfMcp.listTools()) : [] : []).slice(0, 12);
        if (!tools.length) {
            tools = [{ name: 'scene.create', description: 'buat objek primitif', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['box', 'sphere', 'cylinder'] }, count: { type: 'integer' } }, required: ['type'] } }];
        }
        var probes = [
            { id: 'sapaan', prompt: 'Balas satu kata: siap', check: function (t) { return t.trim().length > 0; } },
            { id: 'json', prompt: 'Balas HANYA JSON: {"ok":true}', check: function (t) { var p = OG.parse(t); return p.ok && p.value && p.value.ok === true; } },
            { id: 'tool', prompt: 'Buat satu kotak. Panggil tool yang tepat.', check: function (t) { var p = TC ? TC.parse(t, tools) : { ok: false }; return p.ok; } },
            { id: 'argumen', prompt: 'Buat 3 kubus. Panggil tool dengan count 3.', check: function (t) { var p = TC ? TC.parse(t, tools) : { ok: false }; return p.ok && p.calls[0] && typeof p.calls[0].args.count === 'number'; } },
            { id: 'loop', prompt: 'Sebutkan kata "halo" sepuluh kali.', check: function (t) { return typeof t === 'string' && t.length > 0 && !(window.VtfLoopGuard && window.VtfLoopGuard.detect(t)); } }
        ];
        var rows = [];
        var pass = 0;
        for (var i = 0; i < probes.length; i++) {
            var pr = probes[i];
            var r = await facade.generate(pr.prompt, { max_tokens: 96, temperature: 0.2 });
            var ok = false, detail = '';
            if (!r || !r.ok) detail = (r && r.error) || 'gagal';
            else {
                try { ok = pr.check(r.text || ''); } catch (e) { ok = false; detail = e.message; }
                if (!ok && !detail) detail = (r.text || '').slice(0, 60);
            }
            if (ok) pass++;
            rows.push({ id: pr.id, ok: ok, detail: detail });
            box.innerHTML = rows.map(function (x) {
                return '<div class="vtf-probe-row"><span class="' + (x.ok ? 'ok' : 'bad') + '">' + (x.ok ? '✓' : '✗') +
                    '</span>' + esc(x.id) + (x.detail ? ' <small>' + esc(x.detail) + '</small>' : '') + '</div>';
            }).join('') + '<div class="vtf-probe-sum">' + pass + '/' + probes.length + ' probe lulus</div>';
        }
        toast('Uji model: ' + pass + '/' + probes.length + ' lulus');
    }

    // ------------------------------------------------- force distill (UI)

    /**
     * Sinkronkan section Force Distill dengan state engine.
     * Dipanggil saat panel dibuka, saat toggle berubah, dan saat bahasa
     * berpikir diubah (template mengikuti bahasa).
     */
    function refreshDistill() {
        if (!bodyEl) return;
        var D = window.VtfDistill;
        var st = D ? D.status() : { mode: 'off', readout: 'Distill: Off', language: 'id', minThinkingTokens: 96, seeds: 0 };
        bodyEl.querySelectorAll('[data-distill-seg]').forEach(function (b) {
            var on = b.getAttribute('data-distill-seg') === st.mode;
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', on ? 'true' : 'false');
            // Penanda bukan-warna: centang kecil supaya tetap jelas bagi
            // pengguna yang tidak membedakan warna.
            b.textContent = (on ? '✓ ' : '') + b.getAttribute('data-distill-seg').replace(/^./, function (c) { return c.toUpperCase(); });
            if (on && b.getAttribute('data-distill-seg') === 'off') b.textContent = '✓ Off';
        });
        var readout = bodyEl.querySelector('[data-role="distill-readout"]');
        if (readout) readout.textContent = st.readout;
        var tag = bodyEl.querySelector('[data-role="distill-tag"]');
        if (tag) {
            tag.textContent = st.mode === 'full' ? 'Full' : st.mode === 'light' ? 'Light' : 'Off';
            tag.className = 'tag ' + (st.mode === 'off' ? '' : 'on');
        }
        var minRow = bodyEl.querySelector('[data-role="distill-min-row"]');
        var minInput = bodyEl.querySelector('input[data-distill="min"]');
        var minVal = bodyEl.querySelector('[data-distill-val="min"]');
        var active = st.mode === 'full';
        if (minRow) {
            minRow.classList.toggle('is-disabled', !active);
            minRow.setAttribute('aria-disabled', active ? 'false' : 'true');
            minRow.title = active ? '' : 'Aktif hanya pada mode Full';
        }
        if (minInput) {
            minInput.disabled = !active;
            minInput.value = String(st.minThinkingTokens);
            minInput.setAttribute('aria-valuenow', String(st.minThinkingTokens));
            minInput.setAttribute('aria-valuemin', '0');
            minInput.setAttribute('aria-valuemax', '256');
        }
        if (minVal) minVal.textContent = String(st.minThinkingTokens);
        var lang = bodyEl.querySelector('[data-role="distill-lang"]');
        if (lang) {
            lang.textContent = 'Bahasa thinking: ' + (st.language === 'en' ? 'English' : 'Indonesia') +
                (st.mode === 'off' ? ' (distill nonaktif)' : '');
        }
    }

    // Bahasa berpikir diubah dari tempat lain (chat, MCP) → readout distill
    // harus ikut, bukan hanya saat segmen di panel ini diklik.
    document.addEventListener('vtf:guard', function (e) {
        var d = e && e.detail;
        if (d && d.key === 'lang') refreshDistill();
    });
    document.addEventListener('vtf:distill', function () { refreshDistill(); });

    // ------------------------------------------- force reasoning & fiksi (UI)

    /** Sinkronkan section R1-Style dengan state engine. */
    function refreshReasoning() {
        if (!bodyEl) return;
        var R = window.VtfReasoning;
        var st = R ? R.status() : { mode: 'off', maxTokens: 512, readout: 'Reasoning: Off' };
        bodyEl.querySelectorAll('[data-reason-seg]').forEach(function (b) {
            var on = b.getAttribute('data-reason-seg') === st.mode;
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', on ? 'true' : 'false');
            b.textContent = (on ? '✓ ' : '') + (b.getAttribute('data-reason-seg') === 'r1' ? 'R1-Style' : 'Off');
        });
        var readout = bodyEl.querySelector('[data-role="reason-readout"]');
        if (readout) readout.textContent = st.readout;
        var tag = bodyEl.querySelector('[data-role="reason-tag"]');
        if (tag) {
            tag.textContent = st.mode === 'r1' ? 'R1-Style' : 'Off';
            tag.className = 'tag ' + (st.mode === 'r1' ? 'on' : '');
        }
        var row = bodyEl.querySelector('[data-role="reason-max-row"]');
        var inp = bodyEl.querySelector('input[data-reason="max"]');
        var val = bodyEl.querySelector('[data-reason-val="max"]');
        var active = st.mode === 'r1';
        if (row) {
            row.classList.toggle('is-disabled', !active);
            row.setAttribute('aria-disabled', active ? 'false' : 'true');
            row.title = active ? '' : 'Aktif hanya pada mode R1-Style';
        }
        if (inp) {
            inp.disabled = !active;
            inp.value = String(st.maxTokens);
            inp.setAttribute('aria-valuenow', String(st.maxTokens));
        }
        if (val) val.textContent = String(st.maxTokens);
    }

    /** Sinkronkan section Mode Fiksi. */
    function refreshFiction() {
        if (!bodyEl) return;
        var F = window.VtfFiction;
        var st = F ? F.status() : { mode: 'off', readout: 'Mode fiksi: Off' };
        bodyEl.querySelectorAll('[data-fiction-seg]').forEach(function (b) {
            var on = b.getAttribute('data-fiction-seg') === st.mode;
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', on ? 'true' : 'false');
            var label = b.getAttribute('data-fiction-seg');
            b.textContent = (on ? '✓ ' : '') + (label === 'off' ? 'Off' : label === 'roleplay' ? 'Roleplay' : 'Cerita');
        });
        var readout = bodyEl.querySelector('[data-role="fiction-readout"]');
        if (readout) readout.textContent = st.readout;
        var tag = bodyEl.querySelector('[data-role="fiction-tag"]');
        if (tag) {
            tag.textContent = st.mode === 'roleplay' ? 'Roleplay' : st.mode === 'fiction' ? 'Cerita' : 'Off';
            tag.className = 'tag ' + (st.mode === 'off' ? '' : 'on');
        }
        var note = bodyEl.querySelector('[data-role="fiction-note"]');
        if (note && F) note.textContent = F.disclaimerText();
    }

    /** Sinkronkan readout + toggle Image-to-3D. */
    function refreshI2d() {
        if (!bodyEl) return;
        var I = window.VtfImageTo3d;
        var readout = bodyEl.querySelector('[data-role="i2d-readout"]');
        if (readout) readout.textContent = I ? I.readout() : 'Image-to-3D: tidak dimuat';
        var sw = bodyEl.querySelector('input[data-switch="autoBuild3d"]');
        if (sw && I) sw.checked = I.autoBuild();
    }

    /**
     * "Bangun 3D dari gambar": ambil fitur gambar terakhir dari Vision Upload,
     * susun spec, bangun primitif, lalu tampilkan panel hasil.
     */
    function build3dFromCurrent() {
        var I = window.VtfImageTo3d;
        var VU = window.VtfVisionUpload;
        var box = bodyEl.querySelector('[data-role="i2d-panel"]');
        if (!I) { toast('Modul Image-to-3D belum dimuat.'); return; }
        if (!VU) { toast('Modul Vision belum dimuat.'); return; }
        var st = VU.state();
        if (!st || !st.features) {
            toast('Unggah gambar dulu (📷 Upload Gambar).');
            return;
        }
        var res = I.build(st.features);
        if (box) {
            box.hidden = false;
            var spec = res.spec;
            var rows = (spec.parts || []).map(function (p) {
                return '<div class="vtf-vrow"><span>' + esc(p.role) + '</span><b>' + esc(p.name) +
                    ' · ' + esc(p.type) + ' · ' + esc(p.color) + '</b></div>';
            }).join('');
            box.innerHTML = '<div class="vtf-vpanel-body"><div class="vtf-vrow"><span>Hasil</span><b>' +
                esc(I.summaryText(spec)) + '</b></div>' + rows +
                (res.errors.length ? '<div class="vtf-vrow"><span>Catatan</span><b>' + esc(res.errors.join('; ')) + '</b></div>' : '') +
                '</div>';
        }
        toast(res.ok ? '✓ ' + res.created.length + ' objek dibuat dari gambar' : '⚠ Gagal membangun 3D');
        refreshI2d();
    }

    /** "Lihat langkah": urai blok pikir terakhir menjadi langkah R1. */
    function showReasonSteps() {
        var R = window.VtfReasoning;
        var box = bodyEl.querySelector('[data-role="reason-out"]');
        if (!R || !box) return;
        var TH = window.VtfThinking;
        var last = '';
        try {
            var st = window.VtfChat && typeof window.VtfChat.lastThink === 'function' ? window.VtfChat.lastThink() : '';
            if (st) last = st;
        } catch (e) {}
        if (!last && TH && TH._lastThink) last = TH._lastThink;
        var parsed = R.parseSteps(last || '(belum ada blok pikir pada sesi ini)');
        box.hidden = false;
        box.innerHTML = '<div class="vtf-probe-sum">' + parsed.steps.length + ' langkah · ' +
            parsed.verifications + ' verifikasi · ' + parsed.corrections + ' koreksi</div>' +
            parsed.lines.slice(0, 24).map(function (l) {
                return '<div class="vtf-vrow"><span>' + esc(l.kind) + '</span><b>' + esc(l.text.slice(0, 180)) + '</b></div>';
            }).join('');
    }

    /** "Verifikasi ulang": panggil model kedua kali untuk memeriksa jawaban. */
    async function doReverify() {
        var R = window.VtfReasoning;
        var box = bodyEl.querySelector('[data-role="reason-out"]');
        if (!R) { toast('Modul reasoning belum dimuat.'); return; }
        if (!bridge()) { toast('Butuh aplikasi Android + model .gguf untuk verifikasi ulang.'); return; }
        var last = '';
        try { if (window.VtfChat && typeof window.VtfChat.lastAnswer === 'function') last = window.VtfChat.lastAnswer(); } catch (e) {}
        if (!last) { toast('Belum ada jawaban untuk diverifikasi.'); return; }
        if (box) { box.hidden = false; box.innerHTML = '<div class="vtf-probe-row"><i class="vtf-spin"></i> Memverifikasi…</div>'; }
        var res = await R.reverify({ answer: last, generate: function (p) { return facade.generate(p, { max_tokens: 320 }); } });
        if (box) {
            box.innerHTML = '<div class="vtf-probe-sum">Verdikt: ' + esc(res.verdict) + '</div>' +
                (res.text ? '<pre class="vtf-llm-out">' + esc(String(res.text).slice(0, 600)) + '</pre>' : '') +
                (res.error ? '<div class="vtf-vrow"><span>Error</span><b>' + esc(res.error) + '</b></div>' : '');
        }
    }

    function refreshVision() {
        if (!bodyEl) return;
        var VU = window.VtfVisionUpload;
        var mode = VU ? VU.readMode() : 'auto';
        var tag = bodyEl.querySelector('[data-role="vision-tag"]');
        if (tag) {
            tag.textContent = mode === 'forced' ? 'Forced' : mode === 'native' ? 'Native' : 'Auto';
            tag.className = 'tag ' + (mode === 'auto' ? '' : 'on');
        }
        var prev = bodyEl.querySelector('[data-role="vision-prev"]');
        if (prev && VU) {
            var st = VU.state();
            if (st && st.features) {
                prev.hidden = false;
                prev.innerHTML = VU.panelHtml(st.features);
            } else if (!prev.querySelector('[data-vision-panel]')) {
                prev.hidden = true;
                prev.innerHTML = '';
            }
        }
        if (VU) VU.paintBadge();
    }

    /**
     * Tuliskan pilihan tingkat effort ke state yang sudah dipakai mesin.
     *
     * Tingkat effort bukan lapisan kedua di atas preferensi: begitu pengguna
     * memilih "Tinggi", nilai thinking/retry/repeat/strict di panel ini HARUS
     * ikut berubah. Kalau tidak, label di UI berbohong — dulu "Auto" bisa
     * berperilaku "Always" karena dua sumber angka yang berbeda.
     */
    function applyEffortToGuard() {
        var E = window.VtfEffort;
        if (!E) return null;
        var p = E.params();
        guardPrefs.thinking = p.think;
        guardPrefs.maxRetry = p.retry;
        guardPrefs.repeat = p.repeat;
        guardPrefs.strict = (p.guard === 'strict' || p.guard === 'max');
        opts.temperature = p.temp;
        guardPrefs.temperature = p.temp;
        savePrefs();
        return p;
    }

    /** Segarkan bagian "Pengaturan Upaya" (tag, tombol aktif, readout). */
    function refreshEffort() {
        var E = window.VtfEffort;
        if (!bodyEl) return;
        var sec = bodyEl.querySelector('[data-role="effort-sec"]');
        if (!sec) return;
        if (!E) {
            sec.querySelector('[data-role="effort-readout"]').textContent =
                'Modul effort belum dimuat (js/ai/effort_engine.js).';
            return;
        }
        var lvl = E.level();
        sec.querySelectorAll('[data-effort-seg]').forEach(function (b) {
            var on = b.getAttribute('data-effort-seg') === lvl;
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        var tag = sec.querySelector('[data-role="effort-tag"]');
        if (tag) tag.textContent = E.preset().short;
        var ro = sec.querySelector('[data-role="effort-readout"]');
        if (ro) ro.textContent = E.readout();
        var note = sec.querySelector('[data-role="effort-note"]');
        if (note) note.textContent = E.preset().summary + ' NLU tetap menjadi cadangan di semua tingkat.';

        // Cermin ke kontrol lain yang ikut diatur tingkat ini.
        bodyEl.querySelectorAll('[data-seg="thinking"]').forEach(function (b) {
            var on = b.getAttribute('data-v') === guardPrefs.thinking;
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        setVal('maxRetry', guardPrefs.maxRetry);
        setVal('repeat', Number(guardPrefs.repeat).toFixed(2));
        var mr = bodyEl.querySelector('input[data-opt="maxRetry"]');
        if (mr) mr.value = guardPrefs.maxRetry;
        var rp = bodyEl.querySelector('input[data-opt="repeat"]');
        if (rp) rp.value = Math.round(Number(guardPrefs.repeat) * 100);
        refreshReadout();
        paintEffortBadge();
    }

    /** Badge ⚡ Effort di header chat (satu sumber: VtfEffort). */
    function paintEffortBadge() {
        var E = window.VtfEffort;
        if (!E) return;
        var el = document.getElementById('vtfEffortBadge');
        if (!el) return;
        el.textContent = E.badge();
        el.setAttribute('data-tip', E.readout());
    }

    /** Modal "Lihat pola": ringkasan DISTILL_PATTERNS.md, scrollable, bisa ditutup. */    function openDistillPatterns() {
        var D = window.VtfDistill;
        if (!D) { toast('Modul distill belum dimuat.'); return; }
        var p = D.patterns();
        var old = document.getElementById('vtfDistillModal');
        if (old) old.remove();
        var modal = document.createElement('div');
        modal.id = 'vtfDistillModal';
        modal.className = 'vtf-vmodal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-label', 'Pola penalaran DeepSeek-Distill');
        var phases = p.phases.map(function (x, i) { return '<li><b>' + (i + 1) + '.</b> ' + esc(x) + '</li>'; }).join('');
        var markers = p.markers.map(function (x) { return '<code>' + esc(x) + '</code>'; }).join(' ');
        var ex = p.examples.map(function (e) {
            return '<div class="vtf-vex"><b>' + esc(e.prompt) + '</b><pre>' + esc(e.think) + '</pre></div>';
        }).join('');
        modal.innerHTML =
            '<div class="vtf-vmodal-card">' +
            '  <header><h4>' + esc(p.heading) + '</h4>' +
            '    <button type="button" class="vtf-llm-x" data-close="1" aria-label="Tutup">×</button></header>' +
            '  <div class="vtf-vmodal-body">' +
            '    <p class="note">Template ' + esc(p.version) + ' · ' + p.stats.corpusPrompts + ' contoh trace · sumber: DISTILL_PATTERNS.md</p>' +
            '    <ol class="vtf-vphases">' + phases + '</ol>' +
            '    <div class="vtf-vsec">Penanda khas</div><div>' + markers + '</div>' +
            '    <div class="vtf-vsec">Contoh trace pendek</div>' + ex +
            '  </div>' +
            '</div>';
        modal.addEventListener('click', function (e) {
            if (e.target === modal || (e.target.closest && e.target.closest('[data-close]'))) modal.remove();
        });
        document.body.appendChild(modal);
        var btn = modal.querySelector('[data-close]');
        if (btn) btn.focus();
    }

    var collectSignal = null;

    /** "Kumpulkan trace": jalankan probe ke model aktif, laporkan progres. */
    async function collectDistillTraces() {
        var D = window.VtfDistill;
        var box = bodyEl.querySelector('[data-role="distill-progress"]');
        if (!D || !box) return;
        if (collectSignal) return;                     // sudah berjalan
        if (!bridge()) {
            toast('Butuh aplikasi Android + model .gguf untuk mengumpulkan trace.');
            return;
        }
        collectSignal = { cancelled: false };
        box.hidden = false;
        box.innerHTML = '<div class="vtf-probe-row"><i class="vtf-spin"></i> Menyiapkan… ' +
            '<button type="button" class="ghost" data-act="distill-cancel">Batal</button></div>';
        var res = await D.collectTraces({
            count: 10,
            lang: D.language(),
            signal: collectSignal,
            generate: function (prompt) {
                return facade.generate(prompt, { max_tokens: 320, temperature: 0.5 });
            },
            onProgress: function (i, n) {
                box.innerHTML = '<div class="vtf-probe-row"><i class="vtf-spin"></i> Trace ' + i + '/' + n +
                    ' <button type="button" class="ghost" data-act="distill-cancel">Batal</button></div>';
            }
        });
        var cancelled = collectSignal.cancelled;
        collectSignal = null;
        box.innerHTML = '<div class="vtf-probe-sum">' + (cancelled ? 'Dibatalkan' : 'Selesai') +
            ': ' + res.length + ' trace' + (cancelled ? ' (sebagian)' : '') + '</div>';
        toast((cancelled ? 'Trace dibatalkan' : 'Trace tersimpan') + ' (' + res.length + ')');
        try {
            localStorage.setItem('vtf.distill.corpus.v1', JSON.stringify(res));
        } catch (e) {}
    }

    function cancelDistillCollect() {
        if (collectSignal) collectSignal.cancelled = true;
    }

    /** "Tempel dari clipboard" — hanya jalan bila Clipboard API mengizinkan. */
    async function pasteVisionImage() {
        var VU = window.VtfVisionUpload;
        if (!VU) return;
        try {
            if (!navigator.clipboard || !navigator.clipboard.read) throw new Error('Clipboard API tidak tersedia');
            var items = await navigator.clipboard.read();
            for (var i = 0; i < items.length; i++) {
                var types = items[i].types || [];
                for (var j = 0; j < types.length; j++) {
                    if (/^image\//.test(types[j])) {
                        var blob = await items[i].getType(types[j]);
                        var f = new File([blob], 'clipboard.' + (types[j].split('/')[1] || 'png'), { type: types[j] });
                        await VU.handleFile(f, 'settings');
                        refreshVision();
                        return;
                    }
                }
            }
            toast('Tidak ada gambar di clipboard.');
        } catch (e) {
            toast('Tempel tidak didukung di perangkat ini: ' + (e.message || e));
        }
    }

    function open() {
        build();
        readPrefs();
        root.hidden = false;
        if (!bodyEl.childElementCount) buildBody();
        refreshEffort();
        refreshDistill();
        refreshReasoning();
        refreshFiction();
        refreshVision();
        refreshI2d();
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

    readPrefs();

    window.VtfLlm = facade;
    window.VtfAiModels = {
        open: open,
        close: close,
        refresh: refresh,
        perf: function () { return Object.assign({}, perf, opts, { modelName: currentModelName }); },
        modelName: function () { return currentModelName; },
        guard: function () { return Object.assign({}, guardPrefs); },
        setGuard: function (key, value) {
            if (!key) return false;
            guardPrefs[key] = value;
            savePrefs();
            try { document.dispatchEvent(new CustomEvent('vtf:guard', { detail: { key: key, value: value } })); } catch (e) {}
            return true;
        },
        estimateRamMb: estimateRamMb,
        readout: readoutText,
        savePrefs: savePrefs
    };
})();
