/* ===== VTuber Forge — js/ai/effort_engine.js =====
 * Pengaturan Upaya (Effort Settings) untuk AI lokal.
 *
 * Satu tingkat effort = satu paket parameter yang saling terkait:
 * sampling (temperature/top_p/top_k/min_p), mode berpikir, anggaran pikir,
 * jumlah retry, tingkat guardrails, Force Distill, Force Reasoning,
 * verifikasi mandiri, dan batas n_ctx. Memilih tingkat di UI TIDAK boleh
 * menyentuh kode pemanggil satu per satu — karena itu semua jalur generasi
 * membaca nilai dari sini lewat `applyTo()`.
 *
 * Aturan yang dipegang:
 *   1. NLU fallback TIDAK PERNAH dimatikan, termasuk di tingkat Rendah.
 *      Kalau LLM gagal total, jawaban tetap keluar dari jalur NLU.
 *   2. Tingkat hanya menaikkan "usaha", bukan mengubah bahasa jawaban.
 *      Bahasa tetap milik `local_ai.answerLanguage()`.
 *   3. Override manual (slider) selalu menang atas preset, dan selalu bisa
 *      di-reset ke preset tingkat yang sedang aktif.
 *   4. Semua nilai dipetakan juga ke sisi native (`SamplerConfig::for_effort`
 *      di sampling.rs) supaya angka di UI = angka yang dipakai mesin.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && !!module.exports;

    var LS_KEY = 'vtf.effort.v1';
    var DEFAULT_LEVEL = 'medium';

    /** Urutan tampil di UI: dari paling hemat ke paling "berusaha". */
    var ORDER = ['low', 'medium', 'high', 'veryhigh', 'ultra'];

    /**
     * Preset per tingkat.
     *
     * `think`      : 'off' | 'auto' | 'always'
     * `minThink`   : panjang minimum blok pikir (karakter) — 0 = tidak dipaksa
     * `temp/topP/topK/minP/repeat` : rantai sampler
     * `maxTokens`  : anggaran token jawaban (bukan termasuk pikir)
     * `retry`      : percobaan ulang tool-call setelah kegagalan terstruktur
     * `guard`      : 'basic' | 'standard' | 'strict' | 'max'
     * `distill`    : 'off' | 'light' | 'full'
     * `reasoning`  : Force Reasoning gaya R1
     * `selfVerify` : berapa kali jawaban diperiksa ulang sebelum dikirim
     * `gbnf`       : 'auto' | 'on' — 'on' memaksa grammar untuk semua tool call
     * `loop`       : 'basic' | 'standard' | 'aggressive'
     * `nctxCap`    : batas n_ctx yang boleh dipakai tingkat ini
     */
    var PRESETS = {
        low: {
            id: 'low',
            label: 'Rendah',
            short: 'Rendah',
            summary: 'Cepat & hemat. Berpikir mati, tanpa retry.',
            think: 'off',
            minThink: 0,
            temp: 0.7,
            topP: 0.9,
            topK: 40,
            minP: 0.02,
            repeat: 1.08,
            maxTokens: 192,
            retry: 0,
            guard: 'basic',
            distill: 'off',
            reasoning: false,
            selfVerify: 0,
            gbnf: 'auto',
            loop: 'basic',
            nctxCap: 2048
        },
        medium: {
            id: 'medium',
            label: 'Menengah',
            short: 'Menengah',
            summary: 'Seimbang; sama dengan perilaku bawaan 2.1.',
            think: 'auto',
            minThink: 0,
            temp: 0.5,
            topP: 0.92,
            topK: 40,
            minP: 0.03,
            repeat: 1.12,
            maxTokens: 256,
            retry: 2,
            guard: 'standard',
            distill: 'off',
            reasoning: false,
            selfVerify: 0,
            gbnf: 'auto',
            loop: 'standard',
            nctxCap: 4096
        },
        high: {
            id: 'high',
            label: 'Tinggi',
            short: 'Tinggi',
            summary: 'Selalu berpikir, guardrails ketat, Distill ringan.',
            think: 'always',
            minThink: 0,
            temp: 0.35,
            topP: 0.95,
            topK: 50,
            minP: 0.05,
            repeat: 1.15,
            maxTokens: 320,
            retry: 2,
            guard: 'strict',
            distill: 'light',
            reasoning: false,
            selfVerify: 1,
            gbnf: 'auto',
            loop: 'strict',
            nctxCap: 4096
        },
        veryhigh: {
            id: 'veryhigh',
            label: 'Sangat Tinggi',
            short: 'S. Tinggi',
            summary: 'Berpikir panjang, Distill penuh, Force Reasoning, verifikasi 2×.',
            think: 'always',
            minThink: 24,
            temp: 0.2,
            topP: 0.95,
            topK: 64,
            minP: 0.06,
            repeat: 1.18,
            maxTokens: 384,
            retry: 3,
            guard: 'strict',
            distill: 'full',
            reasoning: true,
            selfVerify: 2,
            gbnf: 'on',
            loop: 'aggressive',
            nctxCap: 6144
        },
        ultra: {
            id: 'ultra',
            label: 'Ultra',
            short: 'Ultra',
            summary: 'Maksimal: multi-pass, GBNF selalu aktif, berpikir panjang.',
            think: 'always',
            minThink: 48,
            temp: 0.1,
            topP: 0.97,
            topK: 80,
            minP: 0.08,
            repeat: 1.2,
            maxTokens: 512,
            retry: 5,
            guard: 'max',
            distill: 'full',
            reasoning: true,
            selfVerify: 3,
            gbnf: 'on',
            loop: 'aggressive',
            nctxCap: 8192
        }
    };

    /** Kunci yang boleh di-override manual dari UI. */
    var OVERRIDABLE = ['temp', 'maxTokens', 'thinkBudget', 'retry', 'minThink'];

    function storage() {
        try {
            return g && g.localStorage ? g.localStorage : null;
        } catch (e) {
            return null;
        }
    }

    var state = {
        level: DEFAULT_LEVEL,
        overrides: {}
    };

    function readPrefs() {
        var ls = storage();
        if (!ls) return;
        try {
            var raw = ls.getItem(LS_KEY);
            if (!raw) return;
            var p = JSON.parse(raw);
            if (p && ORDER.indexOf(p.level) >= 0) state.level = p.level;
            if (p && p.overrides && typeof p.overrides === 'object') {
                state.overrides = {};
                Object.keys(p.overrides).forEach(function (k) {
                    if (OVERRIDABLE.indexOf(k) >= 0 && isFinite(p.overrides[k])) {
                        state.overrides[k] = Number(p.overrides[k]);
                    }
                });
            }
        } catch (e) {
            /* localStorage bisa diblokir / isinya rusak — pakai default */
        }
    }

    function savePrefs() {
        var ls = storage();
        if (!ls) return false;
        try {
            ls.setItem(LS_KEY, JSON.stringify({ level: state.level, overrides: state.overrides }));
            return true;
        } catch (e) {
            return false;
        }
    }

    /** Normalisasi nama tingkat: 'very-high', 'VeryHigh', 'ultra' → id kanonik. */
    function normalizeLevel(name) {
        if (name === undefined || name === null) return null;
        var s = String(name).toLowerCase().replace(/[\s_-]/g, '');
        var alias = {
            low: 'low', rendah: 'low', fast: 'low', cepat: 'low', 1: 'low',
            medium: 'medium', menengah: 'medium', normal: 'medium', 2: 'medium',
            high: 'high', tinggi: 'high', 3: 'high',
            veryhigh: 'veryhigh', sangattinggi: 'veryhigh', 4: 'veryhigh',
            ultra: 'ultra', maksimal: 'ultra', max: 'ultra', 5: 'ultra'
        };
        return alias[s] || null;
    }

    function level() { return state.level; }

    /**
     * Ubah tingkat. Mengembalikan objek status (bukan boolean) supaya UI dan
     * MCP bisa langsung menampilkan hasilnya tanpa memanggil status() lagi.
     */
    function setLevel(name) {
        var id = normalizeLevel(name);
        if (!id) {
            return { ok: false, error: 'tingkat tidak dikenal: ' + name, level: state.level };
        }
        var changed = id !== state.level;
        state.level = id;
        // Override lama dibuang: angka slider dari tingkat sebelumnya bisa
        // berada di luar jangkauan tingkat baru (mis. retry 5 di Rendah).
        state.overrides = {};
        savePrefs();
        if (changed) emit('level', status());
        return { ok: true, changed: changed, level: id, params: params(), readout: readout() };
    }

    function cycle(dir) {
        var i = ORDER.indexOf(state.level);
        var next = ORDER[(i + (dir < 0 ? -1 : 1) + ORDER.length) % ORDER.length];
        return setLevel(next);
    }

    /** Preset mentah satu tingkat (tanpa override). */
    function preset(id) {
        return PRESETS[normalizeLevel(id) || state.level] || PRESETS[DEFAULT_LEVEL];
    }

    /** Parameter efektif: preset + override manual. */
    function params(id) {
        var base = preset(id);
        var out = {};
        Object.keys(base).forEach(function (k) { out[k] = base[k]; });
        if (!id || normalizeLevel(id) === state.level) {
            Object.keys(state.overrides).forEach(function (k) { out[k] = state.overrides[k]; });
        }
        // NLU fallback selalu ada di semua tingkat — ini bukan parameter yang
        // bisa dimatikan pengguna (Level 3 escalation).
        out.nluFallback = true;
        return out;
    }

    function setOverride(key, value) {
        if (OVERRIDABLE.indexOf(key) < 0) {
            return { ok: false, error: 'tidak bisa di-override: ' + key };
        }
        var n = Number(value);
        if (!isFinite(n)) return { ok: false, error: 'nilai bukan angka' };
        // Batas wajar supaya slider tidak bisa membuat mesin OOM/berputar.
        var clamp = {
            temp: [0, 2], maxTokens: [32, 4096], thinkBudget: [0, 2048],
            retry: [0, 8], minThink: [0, 512]
        }[key];
        if (clamp) n = Math.max(clamp[0], Math.min(clamp[1], n));
        state.overrides[key] = n;
        savePrefs();
        emit('override', status());
        return { ok: true, key: key, value: n, params: params() };
    }

    function resetOverrides() {
        state.overrides = {};
        savePrefs();
        emit('override', status());
        return status();
    }

    function overrides() {
        var out = {};
        Object.keys(state.overrides).forEach(function (k) { out[k] = state.overrides[k]; });
        return out;
    }

    /** Satu baris ringkas untuk readout panel. */
    function readout(id) {
        var p = params(id);
        var bits = [
            'Effort: ' + preset(id).short,
            'temp ' + p.temp,
            'retry ' + p.retry,
            'guardrails ' + p.guard
        ];
        if (p.distill !== 'off') bits.push('distill ' + p.distill);
        if (p.reasoning) bits.push('reasoning R1');
        if (p.selfVerify > 0) bits.push('verify ' + p.selfVerify + '×');
        if (Object.keys(state.overrides).length && (!id || normalizeLevel(id) === state.level)) {
            bits.push('override');
        }
        return bits.join(' · ');
    }

    /** Badge pendek untuk header chat. */
    function badge(id) {
        return '⚡ Effort: ' + preset(id).short;
    }

    /** Teks tooltip per tingkat (dipakai atribut data-tip). */
    function tooltip(id) {
        var p = preset(id);
        return p.label + ' — ' + p.summary +
            ' (temp ' + p.temp + ', retry ' + p.retry + ', guardrails ' + p.guard + ')';
    }

    function describe() {
        return ORDER.map(function (id) {
            var p = PRESETS[id];
            return {
                id: id, label: p.label, summary: p.summary,
                think: p.think, temp: p.temp, retry: p.retry,
                guard: p.guard, distill: p.distill, reasoning: p.reasoning,
                selfVerify: p.selfVerify, maxTokens: p.maxTokens, nctxCap: p.nctxCap
            };
        });
    }

    /**
     * Gabungkan parameter effort ke prefs guardrail yang sudah ada.
     *
     * Dipakai `local_ai.guardPrefs()`: nilai dari tingkat menimpa default,
     * tetapi field yang tidak dikenal (mis. bahasa) dibiarkan apa adanya.
     */
    function applyTo(guard, gen) {
        var p = params();
        var outGuard = {};
        Object.keys(guard || {}).forEach(function (k) { outGuard[k] = guard[k]; });
        Object.keys(gen || {}).forEach(function (k) { outGuard[k] = gen[k]; });
        outGuard.thinking = p.think;
        outGuard.thinkBudget = p.thinkBudget == null ? outGuard.thinkBudget : p.thinkBudget;
        outGuard.maxRetry = p.retry;
        outGuard.repeat = p.repeat;
        outGuard.strict = p.guard === 'strict' || p.guard === 'max';
        outGuard.guardLevel = p.guard;
        outGuard.minThink = p.minThink;
        outGuard.selfVerify = p.selfVerify;
        outGuard.gbnf = p.gbnf;
        outGuard.loop = p.loop;
        outGuard.distill = p.distill;
        outGuard.reasoning = p.reasoning;
        outGuard.effort = state.level;
        // Parameter generasi (dipakai VtfLlm.generate / shim native)
        outGuard.max_tokens = p.maxTokens;
        outGuard.temperature = p.temp;
        outGuard.top_p = p.topP;
        outGuard.top_k = p.topK;
        outGuard.min_p = p.minP;
        outGuard.nluFallback = true;
        return outGuard;
    }

    /** Parameter khusus sampler native (dikirim ke JNI sebagai `sampling`). */
    function samplerConfig() {
        var p = params();
        return {
            temperature: p.temp,
            top_p: p.topP,
            top_k: p.topK,
            min_p: p.minP,
            repeat_penalty: p.repeat,
            effort: state.level
        };
    }

    function status() {
        var p = params();
        return {
            ok: true,
            level: state.level,
            label: preset().label,
            summary: preset().summary,
            params: {
                think: p.think, minThink: p.minThink, temp: p.temp, topP: p.topP,
                topK: p.topK, minP: p.minP, repeat: p.repeat, maxTokens: p.maxTokens,
                retry: p.retry, guard: p.guard, distill: p.distill, reasoning: p.reasoning,
                selfVerify: p.selfVerify, gbnf: p.gbnf, loop: p.loop, nctxCap: p.nctxCap
            },
            overrides: overrides(),
            nluFallback: true,
            readout: readout(),
            badge: badge()
        };
    }

    var listeners = [];

    function onChange(fn) {
        if (typeof fn !== 'function') return function () {};
        listeners.push(fn);
        return function () {
            var i = listeners.indexOf(fn);
            if (i >= 0) listeners.splice(i, 1);
        };
    }

    function emit(kind, payload) {
        for (var i = 0; i < listeners.length; i++) {
            try { listeners[i](kind, payload); } catch (e) { /* satu pendengar rusak tidak memblokir yang lain */ }
        }
        try {
            if (!isNode && g && g.document && g.document.dispatchEvent && g.CustomEvent) {
                g.document.dispatchEvent(new g.CustomEvent('vtf:effort', { detail: payload }));
            }
        } catch (e) {}
    }

    readPrefs();

    var api = {
        ORDER: ORDER.slice(),
        OVERRIDABLE: OVERRIDABLE.slice(),
        DEFAULT_LEVEL: DEFAULT_LEVEL,
        level: level,
        setLevel: setLevel,
        cycle: cycle,
        normalizeLevel: normalizeLevel,
        preset: preset,
        params: params,
        describe: describe,
        readout: readout,
        badge: badge,
        tooltip: tooltip,
        applyTo: applyTo,
        samplerConfig: samplerConfig,
        setOverride: setOverride,
        resetOverrides: resetOverrides,
        overrides: overrides,
        status: status,
        onChange: onChange,
        /** Uji determinisme: paksa state tanpa menyentuh localStorage. */
        _setState: function (level, ov) {
            state.level = normalizeLevel(level) || DEFAULT_LEVEL;
            state.overrides = {};
            Object.keys(ov || {}).forEach(function (k) {
                if (OVERRIDABLE.indexOf(k) >= 0) state.overrides[k] = Number(ov[k]);
            });
        }
    };

    if (isNode) module.exports = api;
    else g.VtfEffort = api;
})(typeof window !== 'undefined' ? window : this);
