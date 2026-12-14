/* ===== VTuber Forge — js/ai/escalation.js =====
 * LAPISAN STABILITAS: eskalasi, circuit breaker, profiler model, kebersihan
 * konteks, dan penjaga tingkat token.
 *
 * Prinsipnya satu: model kecil tidak "salah", ia hanya butuh kesempatan kedua
 * dengan suhu lebih rendah. Jadi setiap kegagalan punya tangga:
 *
 *   Level 0  temp 0.7  → percobaan normal, paling kreatif
 *   Level 1  temp 0.3  → keluaran lebih patuh format
 *   Level 2  temp 0.0  → greedy; jika ini gagal, formatnya memang bermasalah
 *   Level 3  NLU       → matikan LLM untuk permintaan ini, pakai parser bawaan
 *
 * Setiap level mencatat alasannya, sehingga UI bisa menampilkan "kenapa AI
 * menyerah" alih-alih pesan kosong.
 */
(function (g) {
    'use strict';

    // ------------------------------------------------------------ eskalasi

    var LEVELS = [
        { level: 0, label: 'normal', temperature: 0.7, top_p: 0.9, greedy: false },
        { level: 1, label: 'hati-hati', temperature: 0.3, top_p: 0.85, greedy: false },
        { level: 2, label: 'greedy', temperature: 0.0, top_p: 1.0, greedy: true },
        { level: 3, label: 'NLU', temperature: 0.0, top_p: 1.0, greedy: true, nlu: true }
    ];

    function configFor(level, base) {
        var lv = LEVELS[Math.max(0, Math.min(3, level | 0))];
        var cfg = Object.assign({}, base || {});
        cfg.temperature = lv.temperature;
        cfg.top_p = lv.top_p;
        cfg.greedy = lv.greedy;
        cfg.nlu = !!lv.nlu;   // level 3 = serahkan ke parser NLU
        cfg.level = lv.level;
        cfg.levelLabel = lv.label;
        if (lv.greedy) {
            cfg.repeat_penalty = Math.max(1.05, Number(cfg.repeat_penalty || 1.1));
        }
        return cfg;
    }

    /**
     * Jalankan eksekusi bertingkat.
     * @param {(cfg:object, level:number)=>Promise<{ok:boolean, text?:string, error?:string}>} exec
     * @param {{base?:object, startLevel?:number, maxLevel?:number, onLevel?:(info:object)=>void}} [opts]
     * @returns {Promise<{ok:boolean, level:number, text:string, log:Array, error?:string}>}
     */
    async function run(exec, opts) {
        var o = opts || {};
        var start = o.startLevel || 0;
        var max = o.maxLevel == null ? 3 : o.maxLevel;
        var log = [];
        var lastError = '';
        for (var lv = start; lv <= max; lv++) {
            var cfg = configFor(lv, o.base);
            var entry = { level: lv, label: cfg.levelLabel, at: Date.now() };
            if (cfg.nlu) {
                entry.result = 'nlu';
                entry.reason = 'LLM gagal di semua level; serahkan ke NLU';
                log.push(entry);
                if (o.onLevel) o.onLevel(entry);
                return { ok: false, level: lv, text: '', log: log, error: lastError || 'fallback NLU' };
            }
            var out;
            try {
                out = await exec(cfg, lv);
            } catch (e) {
                out = { ok: false, error: String(e && e.message || e) };
            }
            entry.ok = !!(out && out.ok);
            entry.reason = entry.ok ? 'berhasil' : ((out && out.error) || 'gagal');
            log.push(entry);
            if (o.onLevel) o.onLevel(entry);
            if (entry.ok) {
                return { ok: true, level: lv, text: (out && out.text) || '', log: log };
            }
            lastError = entry.reason;
        }
        return { ok: false, level: max, text: '', log: log, error: lastError };
    }

    // ------------------------------------------------------ circuit breaker

    /**
     * Setelah 3 kegagalan berturut-turut, LLM dimatikan sementara supaya UI
     * tidak menunggu 8 detik untuk setiap perintah. Aktif lagi otomatis
     * setelah `cooldownMs`, atau manual lewat `reset()`.
     */
    function CircuitBreaker(opts) {
        var o = opts || {};
        this.threshold = o.threshold || 3;
        this.cooldownMs = o.cooldownMs || 60000;
        this.failures = 0;
        this.successes = 0;
        this.openedAt = 0;
        this.reason = '';
    }

    CircuitBreaker.prototype.recordSuccess = function () {
        this.failures = 0;
        this.successes++;
        this.openedAt = 0;
        this.reason = '';
    };

    CircuitBreaker.prototype.recordFailure = function (reason) {
        this.failures++;
        this.reason = reason || 'gagal';
        if (this.failures >= this.threshold && !this.openedAt) {
            this.openedAt = Date.now();
            return true;
        }
        return false;
    };

    CircuitBreaker.prototype.isOpen = function (now) {
        if (!this.openedAt) return false;
        if ((now || Date.now()) - this.openedAt >= this.cooldownMs) {
            this.reset();
            return false;
        }
        return true;
    };

    CircuitBreaker.prototype.remainingMs = function (now) {
        if (!this.openedAt) return 0;
        return Math.max(0, this.cooldownMs - ((now || Date.now()) - this.openedAt));
    };

    CircuitBreaker.prototype.reset = function () {
        this.failures = 0;
        this.openedAt = 0;
        this.reason = '';
    };

    /** 0..1 — dipakai indikator kesehatan 🟢🟡🔴. */
    CircuitBreaker.prototype.failureRate = function () {
        var total = this.failures + this.successes;
        return total ? this.failures / total : 0;
    };

    // ------------------------------------------------------------- profiler

    var GGUF_TYPES = {
        0: 'u8', 1: 'i8', 2: 'u16', 3: 'i16', 4: 'u32', 5: 'i32',
        6: 'f32', 7: 'bool', 8: 'string', 9: 'array', 10: 'u64', 11: 'i64', 12: 'f64'
    };

    /**
     * Baca metadata GGUF secukupnya: arsitektur, nama, jumlah layer, dimensi
     * embedding, dan panjang konteks latih. Format GGUF v2/v3 memakai
     * little-endian; semua pembacaan dibatasi agar berkas rusak tidak
     * membuat loop tak berujung.
     * @param {Buffer|Uint8Array} buf isi awal berkas (≥ 256 KB disarankan)
     * @returns {{magic:string, version:number, kv:object, tensors:number}|null}
     */
    function parseGgufMeta(buf) {
        if (!buf || buf.length < 24) return null;
        var dv = new DataView(buf.buffer ? buf.buffer : buf, buf.byteOffset || 0, buf.byteLength);
        var magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
        if (magic !== 'GGUF') return null;
        var version = dv.getUint32(4, true);
        var off = 8;
        var nTensors = Number(dv.getBigUint64(off, true)); off += 8;
        var nKv = Number(dv.getBigUint64(off, true)); off += 8;

        function readString() {
            var len = Number(dv.getBigUint64(off, true)); off += 8;
            if (len < 0 || off + len > dv.byteLength) throw new Error('string melewati buffer');
            var bytes = new Uint8Array(dv.buffer, dv.byteOffset + off, len);
            off += len;
            return new TextDecoder('utf-8').decode(bytes);
        }

        function readValue(type) {
            switch (type) {
                case 0: { var a = dv.getUint8(off); off += 1; return a; }
                case 1: { var b = dv.getInt8(off); off += 1; return b; }
                case 2: { var c = dv.getUint16(off, true); off += 2; return c; }
                case 3: { var d = dv.getInt16(off, true); off += 2; return d; }
                case 4: { var e = dv.getUint32(off, true); off += 4; return e; }
                case 5: { var f = dv.getInt32(off, true); off += 4; return f; }
                case 6: { var gv = dv.getFloat32(off, true); off += 4; return gv; }
                case 7: { var h = dv.getUint8(off); off += 1; return !!h; }
                case 8: return readString();
                case 10: { var i2 = Number(dv.getBigUint64(off, true)); off += 8; return i2; }
                case 11: { var j2 = Number(dv.getBigInt64(off, true)); off += 8; return j2; }
                case 12: { var k2 = dv.getFloat64(off, true); off += 8; return k2; }
                case 9: {
                    var itemType = dv.getUint32(off, true); off += 4;
                    var count = Number(dv.getBigUint64(off, true)); off += 8;
                    if (count > 4096) { off = dv.byteLength; return []; }
                    var arr = [];
                    for (var q = 0; q < count; q++) arr.push(readValue(itemType));
                    return arr;
                }
                default:
                    throw new Error('tipe metadata tidak dikenal: ' + type);
            }
        }

        var kv = {};
        try {
            for (var i = 0; i < nKv && off < dv.byteLength; i++) {
                var key = readString();
                var type = dv.getUint32(off, true); off += 4;
                if (!GGUF_TYPES[type]) break;
                kv[key] = readValue(type);
            }
        } catch (e) {
            // sebagian metadata sudah cukup untuk klasifikasi
        }
        return { magic: magic, version: version, kv: kv, tensors: nTensors };
    }

    /**
     * Klasifikasi model → mode kerja. Ukuran diambil dari nama berkas bila ada
     * ("…-0.8B-…", "…4b…"), lalu dari metadata, terakhir dari ukuran berkas
     * dengan asumsi kuantisasi Q4_K_M (~4.5 bit/bobot).
     * @param {{name?:string, bytes?:number, meta?:object, override?:string}} info
     */
    function profile(info) {
        var i = info || {};
        var name = String(i.name || '');
        var bytes = Number(i.bytes || 0);
        var meta = i.meta || null;
        var arch = (meta && meta.kv && meta.kv['general.architecture']) || '';

        var params = 0;
        var m = /(\d+(?:\.\d+)?)\s*[bB](?![\w])/.exec(name.replace(/_/g, '-'));
        if (m) params = parseFloat(m[1]) * 1e9;
        if (!params && meta && meta.kv) {
            var layers = meta.kv[arch + '.block_count'] || meta.kv['general.block_count'];
            var emb = meta.kv[arch + '.embedding_length'];
            if (layers && emb) params = layers * 12 * emb * emb; // perkiraan kasar transformer
        }
        if (!params && bytes) params = (bytes * 8) / 4.5;

        var tier = params >= 3e9 ? 'standard' : params >= 1e9 ? 'small' : 'tiny';
        var family = /qwen/i.test(name + ' ' + arch) ? 'qwen'
            : /gemma/i.test(name + ' ' + arch) ? 'gemma'
                : /llama/i.test(name + ' ' + arch) ? 'llama'
                    : /phi/i.test(name + ' ' + arch) ? 'phi'
                        : /mistral|mixtral/i.test(name + ' ' + arch) ? 'mistral'
                            : 'unknown';

        var PRESETS = {
            tiny: { max_tokens: 192, thinking: 96, temperature: 0.6, repeat_penalty: 1.15, maxRetry: 2 },
            small: { max_tokens: 256, thinking: 160, temperature: 0.7, repeat_penalty: 1.12, maxRetry: 2 },
            standard: { max_tokens: 384, thinking: 256, temperature: 0.7, repeat_penalty: 1.1, maxRetry: 1 }
        };
        var effective = (i.override && PRESETS[i.override]) ? i.override : tier;
        var result = {
            tier: effective,
            detected: tier,
            params: Math.round(params),
            paramsLabel: params ? (params / 1e9).toFixed(2) + 'B' : '?',
            family: family,
            arch: arch,
            override: i.override || null
        };
        result.preset = Object.assign({}, PRESETS[effective]);
        return result;
    }

    // ------------------------------------------------------- kebersihan konteks

    var CHARS_PER_TOKEN = 3.6;

    function estimateTokens(text) {
        return Math.ceil(String(text || '').length / CHARS_PER_TOKEN);
    }

    /**
     * Jendela geser + batas system prompt.
     * - maksimum 6 giliran (12 pesan) dipertahankan apa adanya
     * - bila total > 80% n_ctx, pesan tertua diringkas menjadi satu baris
     * - system prompt tidak boleh > 40% n_ctx
     * @param {Array<{role:string,text:string}>} messages
     * @param {{nCtx?:number, maxTurns?:number, system?:string, summarizer?:(text:string)=>string}} opts
     */
    function hygiene(messages, opts) {
        var o = opts || {};
        var nCtx = o.nCtx || 2048;
        var maxTurns = o.maxTurns || 6;
        var msgs = (messages || []).slice();
        var dropped = [];
        var summary = null;

        if (msgs.length > maxTurns * 2) {
            dropped = msgs.slice(0, msgs.length - maxTurns * 2);
            msgs = msgs.slice(-maxTurns * 2);
        }

        var system = String(o.system || '');
        var systemTokens = estimateTokens(system);
        var capTokens = Math.floor(nCtx * 0.4);
        var systemClipped = false;
        if (systemTokens > capTokens) {
            var allowed = Math.floor(capTokens * CHARS_PER_TOKEN);
            system = system.slice(0, Math.max(0, allowed - 20)) + ' …[dipotong]';
            systemClipped = true;
            systemTokens = estimateTokens(system);
        }

        var used = systemTokens + msgs.reduce(function (a, m) { return a + estimateTokens(m.text) + 4; }, 0);
        var ratio = used / nCtx;
        var summarized = false;
        if (ratio > 0.8) {
            var keep = Math.max(2, Math.floor(msgs.length / 2));
            var old = msgs.slice(0, msgs.length - keep);
            msgs = msgs.slice(-keep);
            var joined = old.map(function (m) { return m.text; }).join(' ');
            summary = o.summarizer ? o.summarizer(joined) : condensed(joined, 240);
            summarized = true;
            used = systemTokens + msgs.reduce(function (a, m) { return a + estimateTokens(m.text) + 4; }, 0) + estimateTokens(summary);
            ratio = used / nCtx;
        }

        return {
            messages: msgs,
            summary: summary,
            dropped: dropped.length,
            summarized: summarized,
            system: system,
            systemClipped: systemClipped,
            usedTokens: used,
            ratio: ratio,
            warning: ratio > 0.8
                ? 'Konteks hampir penuh (' + Math.round(ratio * 100) + '%): riwayat lama diringkas.'
                : null
        };
    }

    /** Ringkas kasar tanpa LLM: ambil kalimat awal + kata kunci terakhir. */
    function condensed(text, maxChars) {
        var s = String(text || '').replace(/\s+/g, ' ').trim();
        var limit = maxChars || 240;
        if (s.length <= limit) return s;
        return s.slice(0, limit - 3).trimEnd() + '…';
    }

    // -------------------------------------------------- penjaga tingkat token

    var STOP_SEQUENCES = [
        '</think>', '</thinking>', '</json>', '</tool>',
        '\n\nUser:', '\n\nAssistant:', '\nUser:', '\nAssistant:',
        '<|im_end|>', '<|eot_id|>', '<|end|>', '<|endoftext|>',
        '<end_of_turn>', '</s>', '[INST]'
    ];

    var BANNED = ['<|im_start|>', '<|im_end|>', '<|eot_id|>', '<|start_header_id|>', '<|end_header_id|>'];

    /**
     * Cari stop sequence paling awal. Mengembalikan {stop, at, text}.
     * @param {string} text
     * @param {string[]} [extra]
     */
    function findStop(text, extra) {
        var s = String(text || '');
        var list = STOP_SEQUENCES.concat(extra || []);
        var best = -1, hit = null;
        for (var i = 0; i < list.length; i++) {
            var idx = s.indexOf(list[i]);
            if (idx >= 0 && (best < 0 || idx < best)) { best = idx; hit = list[i]; }
        }
        return best < 0 ? { stop: null, at: -1, text: s } : { stop: hit, at: best, text: s.slice(0, best) };
    }

    /** @returns {object} logit bias default (kosong = tidak mempengaruhi apa pun) */
    function logitBias() { return Object.create(null); }

    /** Filter token terlarang dari teks yang akan tampil. */
    function cleanBanned(text) {
        var s = String(text || '');
        BANNED.forEach(function (b) { s = s.split(b).join(''); });
        return s;
    }

    var api = {
        LEVELS: LEVELS,
        configFor: configFor,
        run: run,
        CircuitBreaker: CircuitBreaker,
        parseGgufMeta: parseGgufMeta,
        profile: profile,
        estimateTokens: estimateTokens,
        hygiene: hygiene,
        condensed: condensed,
        STOP_SEQUENCES: STOP_SEQUENCES,
        BANNED: BANNED,
        findStop: findStop,
        cleanBanned: cleanBanned,
        logitBias: logitBias
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfEscalation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
