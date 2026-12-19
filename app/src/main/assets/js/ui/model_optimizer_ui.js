/* ===== VTuber Forge — js/ui/model_optimizer_ui.js =====
 * 🎚️ Model Optimizer — pratinjau & pembuatan varian GGUF lebih kecil.
 *
 * Alur data (tidak pernah menyentuh bobot di JS):
 *   panel → window.VtfLocalLlm.call({op:'optimize_plan'|'optimize_model',…})
 *         → Kotlin LocalLlmBridge → Rust llm::jni_bridge → gguf/optimizer.rs
 *
 * Yang dijanjikan panel ini:
 *  - target parameter 0.1B … parameter asli, langkah 0.1B + preset
 *  - dropdown kuantisasi (Q8_0/Q4_K_M/Q2_K/IQ1_S) dengan tanda jujur mana yang
 *    bisa dikonversi di perangkat dan mana yang butuh konversi desktop
 *  - estimasi ukuran & RAM dari `budget.rs` (native), bukan tebakan JS
 *  - peringatan bila target < 0.2B atau layer di bawah batas aman
 *  - daftar varian: pilih / muat / hapus (model asli tidak pernah diubah)
 *
 * Logika murni (estimasi, validasi, format, parsing) diekspor lewat
 * `module.exports` supaya bisa dikunci unit test tanpa DOM.
 */
(function () {
    'use strict';

    // ------------------------------------------------------------- konstanta

    /** Preset target parameter (miliar). */
    var PRESETS = [0.1, 0.2, 0.3, 0.5, 0.8, 1, 1.5, 2];

    /**
     * Opsi kuantisasi. `native` = bisa benar-benar dikonversi oleh
     * quantizer.rs di perangkat (F32/F16/Q8_0/Q4_0). Untuk K-quant/I-quant
     * native hanya bisa MEMPRTANPA requant (prune saja) — panel menyatakannya
     * terang-terangan daripada menghasilkan berkas rusak.
     */
    var QUANTS = [
        { id: 'KEEP', label: 'Sama dengan asli (prune saja)', bpw: 0, native: true, note: 'Paling aman: bobot disalin apa adanya.' },
        { id: 'Q8_0', label: 'Q8_0 — 8 bit/blok (aman)', bpw: 8.5, native: true, note: 'Kualitas hampir sama dengan F16, ukuran ~setengah F16.' },
        { id: 'Q4_0', label: 'Q4_0 — 4 bit (eksperimen)', bpw: 4.5, native: true, note: 'Kecil, tetapi kualitas turun jelas pada model <1B.' },
        { id: 'Q4_K_M', label: 'Q4_K_M — standar komunitas', bpw: 4.85, native: false, note: 'Butuh konversi desktop (llama-quantize). Di perangkat: pakai KEEP.' },
        { id: 'Q2_K', label: 'Q2_K — sangat kecil', bpw: 2.6, native: false, note: 'Butuh konversi desktop. Kualitas rendah untuk model kecil.' },
        { id: 'IQ1_S', label: 'IQ1_S — ekstrem 1 bit', bpw: 1.56, native: false, note: 'Butuh konversi desktop. Hanya untuk uji ketahanan Guardrails.' }
    ];

    var MIN_PARAM_B = 0.1;
    var SAFE_PARAM_B = 0.2;
    var MIN_LAYERS = 4;

    // ---------------------------------------------------------- logika murni

    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    function quantById(id) {
        for (var i = 0; i < QUANTS.length; i++) if (QUANTS[i].id === id) return QUANTS[i];
        return QUANTS[0];
    }

    function formatBytes(bytes) {
        var n = Number(bytes);
        if (!isFinite(n) || n < 0) return '—';
        if (n < 1024) return n + ' B';
        if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
        if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
        return (n / 1073741824).toFixed(2) + ' GB';
    }

    /** Batas atas target: parameter asli, bawah 0.1B, langkah 0.1B. */
    function clampTargetB(value, srcParamsB) {
        var src = Number(srcParamsB) || 0;
        var v = Number(value);
        if (!isFinite(v)) v = src;
        var max = Math.max(MIN_PARAM_B, src);
        v = clamp(v, MIN_PARAM_B, max);
        return Math.round(v * 10) / 10;
    }

    function stepTarget(current, dir, srcParamsB) {
        return clampTargetB((Number(current) || 0) + dir * 0.1, srcParamsB);
    }

    /**
     * Estimasi kasar di sisi klien (UI langsung bereaksi tanpa menunggu native).
     * Angka final tetap dari `optimize_plan` (budget.rs).
     */
    function estimate(params, quantId, opt) {
        var o = opt || {};
        var p = Number(params) || 0;
        var q = quantById(quantId);
        var bpw = q.id === 'KEEP' ? (Number(o.sourceBpw) || 4.85) : q.bpw;
        var weights = p * bpw / 8;
        var nCtx = Number(o.nCtx) || 2048;
        var layers = Number(o.layers) || 0;
        var embd = Number(o.embd) || 0;
        // batas atas KV: 2 (K+V) × layer × embd × 2 byte per token
        var kv = (layers && embd) ? nCtx * 2 * layers * embd * 2 : 0;
        var overhead = weights * 0.03 + 32 * 1048576;
        return {
            params: p,
            bpw: bpw,
            weightsBytes: Math.round(weights),
            kvBytes: Math.round(kv),
            totalBytes: Math.round(weights + kv + overhead),
            native: !!q.native,
            quant: q.id
        };
    }

    function warningsFor(state, est) {
        var out = [];
        var target = Number(state.targetB) || 0;
        var src = Number(state.srcParamsB) || 0;
        if (target && src && target >= src) {
            out.push('Target sama dengan model asli: tidak ada pruning, hanya re-kuantisasi bila dipilih.');
        }
        if (target && target < SAFE_PARAM_B) {
            out.push('Target di bawah 0.2B: model biasanya hanya bisa menjawab sangat pendek dan sering gagal format. Guardrails akan mengeskalasi ke NLU.');
        }
        var q = quantById(state.quant);
        if (!q.native) {
            out.push('Kuantisasi ' + q.id + ' tidak bisa dibuat di perangkat ini. Pilih "Sama dengan asli" (prune saja) atau Q8_0.');
        }
        if (q.id === 'Q4_0' && target && target < 0.5) {
            out.push('Q4_0 pada model <0.5B: kualitas biasanya rusak. Gunakan Q8_0.');
        }
        if (est && est.totalBytes > (Number(state.ramFreeMb) || 0) * 1048576 && Number(state.ramFreeMb) > 0) {
            out.push('Perkiraan RAM ' + formatBytes(est.totalBytes) + ' melebihi RAM bebas (' + state.ramFreeMb + ' MB).');
        }
        if (state.layers && Number(state.layers) <= MIN_LAYERS) {
            out.push('Model hanya punya ' + state.layers + ' layer; pruning tidak disarankan.');
        }
        return out;
    }

    /** Payload JNI. `out_dir` wajib dari Kotlin (filesDir/llm/optimized). */
    function buildRequest(state, apply) {
        var body = {
            op: apply ? 'optimize_model' : 'optimize_plan',
            path: state.path,
            out_dir: state.outDir,
            quant: state.quant,
            min_layers: MIN_LAYERS
        };
        var target = Number(state.targetB) || 0;
        var src = Number(state.srcParamsB) || 0;
        if (target > 0 && src > 0 && target < src) {
            body.target_params = Math.round(target * 1e9);
        }
        return body;
    }

    /** Ringkasan hasil `optimize_plan` untuk ditampilkan. */
    function summarizePlan(plan) {
        if (!plan || plan.ok === false) {
            return { ok: false, lines: [], error: (plan && plan.error) || 'rencana gagal dibuat', hint: (plan && plan.hint) || '' };
        }
        var from = Number(plan.params_total) || 0;
        var to = Number(plan.params_estimate) || 0;
        var pct = from > 0 ? Math.round((1 - to / from) * 100) : 0;
        var lines = [
            'Layer: ' + plan.layers_keep + ' / ' + plan.layers_total + ' (dibuang ' + (plan.layers_total - plan.layers_keep) + ')',
            'Parameter: ' + (from / 1e9).toFixed(2) + 'B → ' + (to / 1e9).toFixed(2) + 'B (−' + pct + '%)',
            'Perkiraan ukuran: ' + formatBytes(plan.bytes_estimate),
            'Kuantisasi: ' + (plan.quant_source || '?') + ' → ' + (plan.requant ? 'target' : 'sama'),
            'Nama berkas: ' + (plan.out_name || '—')
        ];
        return { ok: true, lines: lines, warnings: plan.warnings || [], blocked: plan.blocked || [], name: plan.out_name };
    }

    function parseVariants(json) {
        var obj = json;
        if (typeof json === 'string') {
            try { obj = JSON.parse(json); } catch (e) { return []; }
        }
        if (!obj || !obj.items) return [];
        return obj.items.map(function (it) {
            var name = String(it.name || '');
            var m = name.match(/_pruned_([0-9.]+B)_([A-Za-z0-9_]+)\.gguf$/);
            return {
                name: name,
                path: it.path,
                bytes: Number(it.bytes) || 0,
                label: m ? (m[1] + ' · ' + m[2]) : name,
                paramsLabel: m ? m[1] : '—',
                quant: m ? m[2] : '—'
            };
        });
    }

    /** Nama varian harus unik & aman untuk filesystem. */
    function variantName(base, targetB, quant, existing) {
        var clean = String(base || 'model').replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.gguf$/i, '');
        var q = quantById(quant);
        var qLabel = q.id === 'KEEP' ? 'asli' : q.id;
        var stem = clean + '_pruned_' + (Number(targetB) || 0).toFixed(1) + 'B_' + qLabel;
        var name = stem + '.gguf';
        var taken = {};
        (existing || []).forEach(function (n) { taken[n] = true; });
        var i = 2;
        while (taken[name]) { name = stem + '_v' + i + '.gguf'; i++; }
        return name;
    }

    // ------------------------------------------------------------- panel DOM

    var state = {
        open: false,
        path: '',
        name: '',
        srcParamsB: 0,
        targetB: 0,
        quant: 'KEEP',
        layers: 0,
        embd: 0,
        nCtx: 2048,
        sourceBpw: 4.85,
        ramFreeMb: 0,
        outDir: '',
        plan: null,
        busy: false,
        variants: []
    };

    function bridge() {
        return (window.VtfLocalLlm && typeof window.VtfLocalLlm.call === 'function') ? window.VtfLocalLlm : null;
    }

    var seq = 0, pending = Object.create(null);

    function request(body) {
        ensureHost();
        return new Promise(function (resolve) {
            var b = bridge();
            if (!b) {
                resolve({ ok: false, error: 'Optimizer hanya berjalan di aplikasi Android.', hint: 'Browser tidak punya akses ke mesin native.' });
                return;
            }
            var id = 'opt' + (++seq);
            pending[id] = resolve;
            try { b.call(JSON.stringify(body), id); }
            catch (e) {
                delete pending[id];
                resolve({ ok: false, error: String((e && e.message) || e), hint: 'jembatan native gagal dipanggil' });
            }
        });
    }

    /**
     * Kotlin membalas lewat `window.VtfLlmHost._resolve(id, json)`. Panel lain
     * (ai_models_ui) juga memakai jalur itu, jadi kita *membungkus* fungsi yang
     * ada — bukan menggantinya — dan meneruskan id yang bukan milik kita.
     * Dipanggil ulang setiap request karena modul lain bisa mengganti objeknya.
     */
    function ensureHost() {
        var host = window.VtfLlmHost || (window.VtfLlmHost = {});
        var base = host._resolve;
        if (typeof base === 'function' && base.__vtfOpt) return host;
        var prev = typeof base === 'function' ? base : null;
        var wrapper = function (id, json) {
            var done = pending[id];
            if (done) {
                delete pending[id];
                var obj;
                try { obj = JSON.parse(json); } catch (e) { obj = { ok: false, error: 'respons native tidak valid' }; }
                done(obj);
                return;
            }
            if (prev) { try { prev(id, json); } catch (e) { /* panel lain gagal: jangan ganggu kita */ } }
        };
        wrapper.__vtfOpt = true;
        host._resolve = wrapper;
        return host;
    }

    function notify(msg) {
        if (typeof window.vtfNotify === 'function') { try { window.vtfNotify(msg); return; } catch (e) {} }
        var el = document.getElementById('status');
        if (el) el.textContent = msg;
    }

    function el(tag, cls, text) {
        var d = document.createElement(tag);
        if (cls) d.className = cls;
        if (text != null) d.textContent = text;
        return d;
    }

    function dirs() {
        // Kotlin menyediakan path nyata; tanpa bridge, pakai placeholder.
        try {
            if (window.VtfLocalLlm && typeof window.VtfLocalLlm.optimizedDir === 'function') {
                var j = JSON.parse(window.VtfLocalLlm.optimizedDir());
                if (j && j.dir) return j.dir;
            }
        } catch (e) { /* fallthrough */ }
        return state.outDir || '';
    }

    async function refreshVariants() {
        state.outDir = state.outDir || dirs();
        if (!state.outDir) { state.variants = []; return; }
        var r = await request({ op: 'list_variants', dir: state.outDir });
        state.variants = parseVariants(r);
        renderVariants();
    }

    var panel = null;

    function renderVariants() {
        if (!panel) return;
        var box = panel.querySelector('[data-opt-variants]');
        if (!box) return;
        box.innerHTML = '';
        if (!state.variants.length) {
            box.appendChild(el('p', 'opt-empty', 'Belum ada varian. Model asli tidak pernah diubah.'));
            return;
        }
        state.variants.forEach(function (v) {
            var row = el('div', 'opt-variant');
            row.appendChild(el('b', null, v.label));
            row.appendChild(el('span', 'opt-meta', formatBytes(v.bytes)));
            var load = el('button', 'btn-mini', 'Muat');
            load.addEventListener('click', function () {
                if (window.VtfLocalLlm && typeof window.VtfLocalLlm.call === 'function') {
                    notify('Memuat varian ' + v.name + '…');
                    request({ op: 'load', path: v.path }).then(function (r2) {
                        notify(r2.ok ? 'Varian dimuat: ' + v.label : 'Gagal memuat: ' + (r2.error || '?'));
                    });
                } else {
                    notify('Muat model hanya tersedia di aplikasi.');
                }
            });
            var del = el('button', 'btn-mini danger', 'Hapus');
            del.addEventListener('click', async function () {
                var yes = true;
                if (typeof window.vtfConfirm === 'function') {
                    yes = await window.vtfConfirm('Hapus varian ' + v.name + '?');
                }
                if (!yes) return;
                var r3 = await request({ op: 'delete_variant', dir: state.outDir, name: v.name });
                notify(r3.ok ? 'Varian dihapus.' : 'Gagal hapus: ' + (r3.error || '?'));
                refreshVariants();
            });
            row.appendChild(load);
            row.appendChild(del);
            box.appendChild(row);
        });
    }

    function renderPreview() {
        if (!panel) return;
        var box = panel.querySelector('[data-opt-preview]');
        var warnBox = panel.querySelector('[data-opt-warn]');
        var est = estimate(state.targetB * 1e9, state.quant, {
            nCtx: state.nCtx, layers: state.layers, embd: state.embd, sourceBpw: state.sourceBpw
        });
        var lines = [
            'Perkiraan ukuran: ' + formatBytes(est.totalBytes) + ' (bobot ' + formatBytes(est.weightsBytes) + ')',
            'KV cache maks @ ' + state.nCtx + ' token: ' + formatBytes(est.kvBytes),
            'Efisiensi: ' + est.bpw.toFixed(2) + ' bit/parameter'
        ];
        box.innerHTML = '';
        lines.forEach(function (t) { box.appendChild(el('div', 'opt-line', t)); });
        if (state.plan && state.plan.ok) {
            var s = summarizePlan(state.plan);
            s.lines.forEach(function (t) { box.appendChild(el('div', 'opt-line strong', t)); });
        }
        warnBox.innerHTML = '';
        var warns = [].concat(warningsFor(state, est), (state.plan && state.plan.warnings) || []);
        warns.forEach(function (w) { warnBox.appendChild(el('div', 'opt-warn-line', '⚠ ' + w)); });
    }

    function open(opts) {
        var o = opts || {};
        ensureHost();
        state.path = o.path || state.path;
        state.name = o.name || (state.path ? String(state.path).split('/').pop() : 'model.gguf');
        state.srcParamsB = Number(o.paramsB) || Number(o.params) / 1e9 || state.srcParamsB;
        state.layers = Number(o.layers) || state.layers;
        state.embd = Number(o.embd) || state.embd;
        state.ramFreeMb = Number(o.ramFreeMb) || state.ramFreeMb;
        state.outDir = o.outDir || dirs() || state.outDir;
        state.targetB = clampTargetB(o.targetB || state.srcParamsB, state.srcParamsB);
        state.plan = null;

        if (typeof document === 'undefined') return state;

        if (!panel) {
            panel = el('div', 'vtf-opt-panel');
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-label', 'Model Optimizer');
            panel.innerHTML =
                '<div class="opt-head"><b>🎚️ Model Optimizer</b>' +
                '<button class="opt-close" aria-label="Tutup">✕</button></div>' +
                '<div class="opt-body">' +
                '<div class="opt-src" data-opt-src></div>' +
                '<label class="opt-lab">Target parameter (miliar)</label>' +
                '<div class="opt-row"><input type="range" data-opt-slider min="0.1" max="2" step="0.1">' +
                '<input type="number" data-opt-num min="0.1" step="0.1">' +
                '<span class="opt-unit">B</span></div>' +
                '<div class="opt-presets" data-opt-presets></div>' +
                '<label class="opt-lab">Target kuantisasi</label>' +
                '<select data-opt-quant></select>' +
                '<div class="opt-preview" data-opt-preview></div>' +
                '<div class="opt-warn" data-opt-warn></div>' +
                '<div class="opt-actions"><button class="btn primary" data-opt-run>Optimalkan Model</button>' +
                '<button class="btn" data-opt-cancel>Batal</button></div>' +
                '<div class="opt-variants-head">Varian tersimpan</div>' +
                '<div class="opt-variants" data-opt-variants></div>' +
                '</div>';
            document.body.appendChild(panel);

            panel.querySelector('.opt-close').addEventListener('click', function () { close(); });
            panel.querySelector('[data-opt-cancel]').addEventListener('click', function () { close(); });

            var sel = panel.querySelector('[data-opt-quant]');
            QUANTS.forEach(function (q) {
                var opt = el('option', null, q.label + (q.native ? '' : ' — butuh desktop'));
                opt.value = q.id;
                sel.appendChild(opt);
            });
            sel.addEventListener('change', function () {
                state.quant = sel.value;
                state.plan = null;
                renderPreview();
            });

            var slider = panel.querySelector('[data-opt-slider]');
            var num = panel.querySelector('[data-opt-num]');
            function syncTarget(v) {
                state.targetB = clampTargetB(v, state.srcParamsB);
                slider.value = String(state.targetB);
                num.value = String(state.targetB);
                state.plan = null;
                renderPreview();
            }
            slider.addEventListener('input', function () { syncTarget(slider.value); });
            num.addEventListener('change', function () { syncTarget(num.value); });

            var presets = panel.querySelector('[data-opt-presets]');
            PRESETS.forEach(function (p) {
                var b = el('button', 'chip', p + 'B');
                b.addEventListener('click', function () { syncTarget(p); });
                presets.appendChild(b);
            });

            panel.querySelector('[data-opt-run]').addEventListener('click', runOptimize);
        }

        panel.style.display = 'flex';
        state.open = true;

        panel.querySelector('[data-opt-src]').textContent =
            state.name + ' · ' + (state.srcParamsB ? state.srcParamsB.toFixed(2) + 'B' : '?') +
            (state.layers ? ' · ' + state.layers + ' layer' : '');

        var slider = panel.querySelector('[data-opt-slider]');
        var num = panel.querySelector('[data-opt-num]');
        slider.max = String(Math.max(MIN_PARAM_B, state.srcParamsB));
        num.max = slider.max;
        slider.value = String(state.targetB);
        num.value = String(state.targetB);
        panel.querySelector('[data-opt-quant]').value = state.quant;

        renderPreview();
        refreshVariants();
        planPreview();
        return state;
    }

    function close() {
        if (panel) panel.style.display = 'none';
        state.open = false;
    }

    async function planPreview() {
        if (!state.path) return;
        var r = await request(buildRequest(state, false));
        state.plan = r;
        if (r && r.ok && r.out_name) state.plannedName = r.out_name;
        renderPreview();
    }

    /**
     * Periksa satu berkas varian lewat native (`optimize_validate`).
     * Dipakai setelah optimize dan sebelum varian ditawarkan untuk dimuat.
     */
    async function verifyVariant(path) {
        if (!path) return { ok: false, error: 'path kosong' };
        var r = await request({ op: 'optimize_validate', path: path });
        if (!r || r.ok === false) {
            return { ok: false, error: (r && r.error) || 'validasi gagal', summary: (r && r.summary) || '' };
        }
        return r;
    }

    async function runOptimize() {
        if (state.busy) return;
        var q = quantById(state.quant);
        if (!q.native) {
            notify('Kuantisasi ' + q.id + ' tidak tersedia di perangkat. Pilih Q8_0 atau "Sama dengan asli".');
            return;
        }
        if (!state.path) { notify('Belum ada model sumber.'); return; }
        var est = estimate(state.targetB * 1e9, state.quant, {
            nCtx: state.nCtx, layers: state.layers, embd: state.embd, sourceBpw: state.sourceBpw
        });
        var msg = 'Buat varian ' + state.targetB.toFixed(1) + 'B (' + q.id + ')?\n' +
            'Perkiraan ' + formatBytes(est.totalBytes) + '. Model asli tidak diubah.';
        if (typeof window.vtfConfirm === 'function') {
            var yes = await window.vtfConfirm(msg);
            if (!yes) return;
        }
        state.busy = true;
        var run = panel && panel.querySelector('[data-opt-run]');
        if (run) { run.disabled = true; run.textContent = 'Memproses…'; }
        var t0 = Date.now();
        var r = await request(buildRequest(state, true));
        state.busy = false;
        if (run) { run.disabled = false; run.textContent = 'Optimalkan Model'; }
        if (r && r.ok) {
            // Sebelum mengumumkan "berhasil", hasilnya diperiksa ulang oleh
            // validator GGUF yang sama dengan yang dipakai mesin. Dulu panel
            // langsung menampilkan sukses, lalu pengguna menemukan sendiri
            // bahwa varian itu tidak bisa dimuat — kegagalan yang paling mahal
            // karena terlihat seperti aplikasi rusak, bukan berkas rusak.
            var check = r.valid === true ? r : await verifyVariant(r.path);
            if (!check || check.ok !== true) {
                notify('⚠ Varian dibuat tetapi TIDAK valid: ' +
                    ((check && (check.summary || check.error)) || 'pemeriksaan gagal') +
                    ' — berkas tidak ditawarkan untuk dimuat.');
                refreshVariants();
                return r;
            }
            notify('Varian dibuat & lolos validasi: ' + (r.name || '') +
                ' (' + formatBytes(r.bytes) + ', ' + (check.tensors || '?') + ' tensor, ' +
                Math.round((Date.now() - t0) / 1000) + ' dtk)');
            refreshVariants();
        } else {
            notify('Optimasi gagal: ' + ((r && r.error) || 'tidak diketahui') + ((r && r.hint) ? ' — ' + r.hint : ''));
        }
        return r;
    }

    // ---------------------------------------------------------------- ekspor

    var api = {
        // state & aksi UI
        open: open,
        close: close,
        refresh: refreshVariants,
        run: runOptimize,
        verify: verifyVariant,
        /** Jalur native generik, dipakai MCP (llm.*) tanpa menduplikasi map pending. */
        call: request,
        get state() { return state; },
        // logika murni (dikunci test)
        PRESETS: PRESETS,
        QUANTS: QUANTS,
        MIN_LAYERS: MIN_LAYERS,
        SAFE_PARAM_B: SAFE_PARAM_B,
        MIN_PARAM_B: MIN_PARAM_B,
        clampTargetB: clampTargetB,
        stepTarget: stepTarget,
        quantById: quantById,
        estimate: estimate,
        warningsFor: warningsFor,
        buildRequest: buildRequest,
        summarizePlan: summarizePlan,
        parseVariants: parseVariants,
        variantName: variantName,
        formatBytes: formatBytes
    };

    if (typeof window !== 'undefined') {
        window.VtfModelOptimizer = api;
        // Kotlin: VtfLlmHost sudah dipakai ai_models_ui; pastikan resolver ada.
        if (document && document.addEventListener) {
            document.addEventListener('DOMContentLoaded', ensureHost, { once: true });
        }
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
