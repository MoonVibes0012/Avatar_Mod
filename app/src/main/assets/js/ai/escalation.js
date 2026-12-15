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
                if (typeof o.nlu === 'function') {
                    try {
                        var nluOut = await o.nlu(lastError, log);
                        entry.nlu = nluOut;
                        if (nluOut && nluOut.ok) {
                            entry.ok = true;
                            log.push(entry);
                            if (o.onLevel) o.onLevel(entry);
                            return { ok: true, level: lv, text: nluOut.text || '', log: log, viaNlu: true };
                        }
                    } catch (e) {
                        entry.nluError = String(e && e.message || e);
                    }
                }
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
        // `failures` = kegagalan BERTURUT-TURUT (pemicu breaker, direset sukses).
        this.failures = 0;
        this.successes = 0;
        // Kumulatif seumur sesi: dipakai panel stabilitas.
        // BUG LAMA: failureRate() dihitung dari `failures/successes` yang keduanya
        // direset, jadi selalu 0 atau 1 — bukan tingkat kegagalan nyata.
        this.totalCalls = 0;
        this.totalFailures = 0;
        this.perModel = Object.create(null);
        this.openedAt = 0;
        this.reason = '';
    }

    CircuitBreaker.prototype.recordSuccess = function (model) {
        this.failures = 0;
        this.successes++;
        this.totalCalls++;
        this._model(model).ok++;
        this.openedAt = 0;
        this.reason = '';
    };

    CircuitBreaker.prototype.recordFailure = function (reason, model) {
        this.failures++;
        this.totalCalls++;
        this.totalFailures++;
        this.reason = reason || 'gagal';
        this._model(model).fail++;
        if (this.failures >= this.threshold && !this.openedAt) {
            this.openedAt = Date.now();
            return true;
        }
        return false;
    };

    /** Statistik per model (dipanggil dari UI saat mengganti model). */
    CircuitBreaker.prototype._model = function (model) {
        var key = String(model || 'default');
        if (!this.perModel[key]) this.perModel[key] = { calls: 0, ok: 0, fail: 0 };
        this.perModel[key].calls = this.perModel[key].ok + this.perModel[key].fail;
        return this.perModel[key];
    };

    /** Tingkat kegagalan kumulatif 0..1 untuk model tertentu. */
    CircuitBreaker.prototype.modelFailureRate = function (model) {
        var m = this.perModel[String(model || 'default')];
        if (!m || !m.calls) return 0;
        return m.fail / m.calls;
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
        return this.totalCalls ? this.totalFailures / this.totalCalls : 0;
    };

    /** Ringkasan untuk panel stabilitas (health 🟢🟡🔴). */
    CircuitBreaker.prototype.stats = function (model, now) {
        var rate = this.failureRate();
        var open = this.isOpen(now);
        return {
            calls: this.totalCalls,
            failures: this.totalFailures,
            consecutive: this.failures,
            failureRate: Math.round(rate * 1000) / 1000,
            modelFailureRate: Math.round(this.modelFailureRate(model) * 1000) / 1000,
            open: open,
            remainingMs: open ? this.remainingMs(now) : 0,
            reason: this.reason,
            health: open || rate >= 0.5 ? 'red' : rate >= 0.2 ? 'yellow' : 'green'
        };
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
        if (version < 1 || version > 3) return null;
        var off = 8;
        var v1 = version === 1;   // GGUF v1 memakai uint32 untuk panjang string & jumlah
        var nTensors, nKv;
        if (v1) {
            nTensors = dv.getUint32(off, true); off += 4;
            nKv = dv.getUint32(off, true); off += 4;
        } else {
            nTensors = Number(dv.getBigUint64(off, true)); off += 8;
            nKv = Number(dv.getBigUint64(off, true)); off += 8;
        }
        if (!Number.isFinite(nKv) || nKv > 100000) return null;

        function readString() {
            var len = v1 ? dv.getUint32(off, true) : Number(dv.getBigUint64(off, true));
            off += v1 ? 4 : 8;
            if (len < 0 || off + len > dv.byteLength) throw new Error('string melewati buffer');
            var bytes = new Uint8Array(dv.buffer, dv.byteOffset + off, len);
            off += len;
            return new TextDecoder('utf-8').decode(bytes);
        }

        // BUG LAMA: array besar (vocab `tokenizer.ggml.tokens`, 30k–150k string)
        // dijawab dengan `off = dv.byteLength`, sehingga SEMUA metadata setelahnya
        // hilang — termasuk general.file_type dan tokenizer.chat_template.
        // Sekarang array dilewati dengan menghitung panjang tiap elemen.
        function itemSize(type) {
            switch (type) {
                case 0: case 1: case 7: return 1;
                case 2: case 3: return 2;
                case 4: case 5: case 6: return 4;
                case 10: case 11: case 12: return 8;
                default: return -1;
            }
        }

        function skipArray(itemType, count) {
            var sz = itemSize(itemType);
            if (sz > 0) { off += sz * count; return null; }
            if (itemType === 8 || itemType === 9) {
                for (var q = 0; q < count; q++) {
                    if (off + (v1 ? 4 : 8) > dv.byteLength) throw new Error('array melewati buffer');
                    var len = v1 ? dv.getUint32(off, true) : Number(dv.getBigUint64(off, true));
                    off += v1 ? 4 : 8;
                    off += len;
                    if (off > dv.byteLength) throw new Error('array melewati buffer');
                }
                return null;
            }
            throw new Error('tipe elemen array tidak dikenal: ' + itemType);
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
                    var count = v1 ? dv.getUint32(off, true) : Number(dv.getBigUint64(off, true));
                    off += v1 ? 4 : 8;
                    if (count > dv.byteLength) throw new Error('jumlah array tidak masuk akal');
                    if (count > 4096) {
                        skipArray(itemType, count);
                        return { __array: count, itemType: itemType, skipped: true };
                    }
                    var arr = [];
                    for (var q = 0; q < count; q++) arr.push(readValue(itemType));
                    return arr;
                }
                default:
                    throw new Error('tipe metadata tidak dikenal: ' + type);
            }
        }

        var kv = {};
        var kvParsed = 0;
        try {
            for (var i = 0; i < nKv && off < dv.byteLength; i++) {
                var key = readString();
                var type = dv.getUint32(off, true); off += 4;
                if (!GGUF_TYPES[type]) break;
                kv[key] = readValue(type);
                kvParsed++;
            }
        } catch (e) {
            // Sebagian metadata tetap berguna untuk klasifikasi, TETAPI berkas
            // harus ditandai tidak lengkap supaya UI tidak memuat model rusak.
        }

        // Validasi tabel tensor: nama, dimensi, tipe, offset. Kalau berkas
        // terpotong di tengah tabel (atau data section lebih pendek dari yang
        // diklaim tensor), `truncated` = true. Tanpa ini, model setengah
        // terunduh tetap "terbaca" dan baru gagal saat inferensi.
        var truncated = kvParsed < nKv;
        var tableBytes = 0;
        var dataNeed = 0;
        try {
            var toff = off;
            for (var t = 0; t < nTensors; t++) {
                var nlen = v1 ? dv.getUint32(toff, true) : Number(dv.getBigUint64(toff, true));
                toff += v1 ? 4 : 8;
                if (toff + nlen > dv.byteLength) throw new Error('nama tensor melewati buffer');
                toff += nlen;
                var nDims = dv.getUint32(toff, true); toff += 4;
                if (nDims > 8) throw new Error('dimensi tensor tidak masuk akal');
                var elems = 1;
                for (var d = 0; d < nDims; d++) {
                    var dim = v1 ? dv.getUint32(toff, true) : Number(dv.getBigUint64(toff, true));
                    toff += v1 ? 4 : 8;
                    if (!Number.isFinite(dim) || dim <= 0) throw new Error('dimensi tensor nol');
                    elems *= dim;
                    if (elems > 1e12) throw new Error('dimensi tensor tidak masuk akal');
                }
                var ttype = dv.getUint32(toff, true); toff += 4;
                var tOff = Number(dv.getBigUint64(toff, true)); toff += 8;
                if (toff > dv.byteLength) throw new Error('info tensor melewati buffer');
                tableBytes = toff;
                var lay = TENSOR_LAYOUT[ttype];
                if (lay) {
                    var bytes = Math.floor(elems / lay[0]) * lay[1];
                    dataNeed = Math.max(dataNeed, tOff + bytes);
                }
            }
        } catch (e2) {
            truncated = true;
        }
        var dataAvail = dv.byteLength - tableBytes;
        if (dataNeed > 0 && dataAvail < dataNeed) truncated = true;

        return {
            magic: magic,
            version: version,
            kv: kv,
            kvCount: kvParsed,
            kvExpected: nKv,
            tensors: nTensors,
            headerEnd: tableBytes || off,
            truncated: truncated,
            complete: !truncated
        };
    }

    /**
     * Klasifikasi model → mode kerja. Ukuran diambil dari nama berkas bila ada
     * ("…-0.8B-…", "…4b…"), lalu dari metadata, terakhir dari ukuran berkas
     * dengan asumsi kuantisasi Q4_K_M (~4.5 bit/bobot).
     * @param {{name?:string, bytes?:number, meta?:object, override?:string}} info
     */
    // Bit per bobot rata-rata per kuantisasi (untuk estimasi ukuran/RAM).
    var QUANT_BPW = {
        F32: 32, F16: 16, BF16: 16, Q8_0: 8.5, Q6_K: 6.6, Q5_K_M: 5.7, Q5_K_S: 5.5, Q5_0: 5.5,
        Q4_K_M: 4.85, Q4_K_S: 4.6, Q4_0: 4.5, Q3_K_M: 3.9, Q3_K_S: 3.5, Q3_K_L: 4.1,
        Q2_K: 2.9, Q2_K_S: 2.7, IQ4_XS: 4.25, IQ4_NL: 4.5, IQ3_XS: 3.3, IQ3_XXS: 3.06,
        IQ3_S: 3.44, IQ3_M: 3.66, IQ2_XXS: 2.06, IQ2_XS: 2.31, IQ2_S: 2.5, IQ2_M: 2.7,
        IQ1_S: 1.56, IQ1_M: 1.75, TQ1_0: 1.7
    };
    // (elemen per blok, byte per blok) — sama dengan ggml & gguf.rs.
    var TENSOR_LAYOUT = {
        0: [1, 4], 1: [1, 2], 2: [32, 18], 3: [32, 20], 6: [32, 22], 7: [32, 24],
        8: [32, 34], 9: [32, 36], 10: [256, 84], 11: [256, 110], 12: [256, 144],
        13: [256, 176], 14: [256, 210], 15: [256, 292], 16: [256, 66], 17: [256, 74],
        18: [256, 98], 19: [256, 50], 20: [32, 18], 21: [256, 110], 22: [256, 82],
        23: [256, 136], 24: [1, 1], 25: [1, 2], 26: [1, 4], 27: [1, 8], 28: [1, 8],
        29: [256, 56], 30: [1, 2], 34: [256, 54], 35: [256, 66]
    };

    var QUANT_RE = /(IQ1_S|IQ1_M|IQ2_XXS|IQ2_XS|IQ3_XS|IQ3_XXS|IQ4_XS|Q2_K|Q3_K_S|Q3_K_M|Q3_K_L|Q4_0|Q4_K_S|Q4_K_M|Q5_0|Q5_K_S|Q5_K_M|Q6_K|Q8_0|F16|BF16|F32)/i;

    /** Deteksi kuantisasi dari nama berkas atau metadata GGUF. */
    function detectQuant(name, meta) {
        var s = String(name || '');
        var m = QUANT_RE.exec(s.replace(/_/g, '_'));
        if (m) {
            var q = m[1].toUpperCase();
            return QUANT_BPW[q] ? q : q;
        }
        var ftype = meta && meta.kv && meta.kv['general.file_type'];
        // Tabel resmi `llama_ftype` (include/llama.h). Versi lama modul ini salah
        // memetakan 24 → IQ3_XXS (seharusnya IQ1_S) sehingga model 1-bit tidak
        // pernah masuk Extreme Mode.
        var BY_TYPE = {
            0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1',
            10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M',
            16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 19: 'IQ2_XXS', 20: 'IQ2_XS', 21: 'Q2_K_S',
            22: 'IQ3_XS', 23: 'IQ3_XXS', 24: 'IQ1_S', 25: 'IQ4_NL', 26: 'IQ3_S', 27: 'IQ3_M',
            28: 'IQ2_S', 29: 'IQ2_M', 30: 'IQ4_XS', 31: 'IQ1_M', 32: 'BF16', 36: 'TQ1_0'
        };
        return (ftype !== undefined && BY_TYPE[ftype]) ? BY_TYPE[ftype] : 'unknown';
    }

    function profile(info) {
        var i = info || {};
        var name = String(i.name || '');
        var bytes = Number(i.bytes || 0);
        var meta = i.meta || null;
        var arch = (meta && meta.kv && meta.kv['general.architecture']) || '';
        var quant = detectQuant(name, meta);
        var bpw = QUANT_BPW[quant] || 4.5;

        var params = 0;
        var norm = name.replace(/_/g, '-');
        var m = /(\d+(?:\.\d+)?)\s*[bB](?![\w])/.exec(norm);
        if (m) params = parseFloat(m[1]) * 1e9;
        if (!params) {
            // Nama gaya "135M"/"100m" (SmolLM2-135M, Falcon-H1-Tiny-100M).
            var mm = /(?<![0-9.])(\d+(?:\.\d+)?)\s*[mM](?![\w])/.exec(norm);
            if (mm) params = parseFloat(mm[1]) * 1e6;
        }
        if (!params && meta && meta.kv) {
            var layers = meta.kv[arch + '.block_count'] || meta.kv['general.block_count'];
            var emb = meta.kv[arch + '.embedding_length'];
            if (layers && emb) params = layers * 12 * emb * emb; // perkiraan kasar transformer
        }
        if (!params && bytes) params = (bytes * 8) / bpw;

        var tier = params >= 3e9 ? 'standard' : params >= 1e9 ? 'small' : 'tiny';
        // EXTREME: ≤150M parameter, atau kuantisasi 1–2 bit, atau model abliterated.
        var extremeParam = params > 0 && params <= 150e6;
        var extremeQuant = /^IQ1|^IQ2/i.test(quant);
        var extremeName = /abliterat/i.test(name);
        var extreme = extremeParam || extremeQuant || extremeName;
        var family = /qwen/i.test(name + ' ' + arch) ? 'qwen'
            : /gemma/i.test(name + ' ' + arch) ? 'gemma'
                : /llama/i.test(name + ' ' + arch) ? 'llama'
                    : /phi/i.test(name + ' ' + arch) ? 'phi'
                        : /mistral|mixtral/i.test(name + ' ' + arch) ? 'mistral'
                            : 'unknown';

        var PRESETS = {
            extreme: {
                max_tokens: 128, thinking: 0, temperature: 0.15, top_p: 0.9, repeat_penalty: 1.25,
                maxRetry: 3, alwaysGbnf: true, forceRepair: true, timeoutMs: 20000, n_ctx: 1024
            },
            tiny: { max_tokens: 192, thinking: 96, temperature: 0.6, repeat_penalty: 1.15, maxRetry: 2 },
            small: { max_tokens: 256, thinking: 160, temperature: 0.7, repeat_penalty: 1.12, maxRetry: 2 },
            standard: { max_tokens: 384, thinking: 256, temperature: 0.7, repeat_penalty: 1.1, maxRetry: 1 }
        };
        var auto = extreme ? 'extreme' : tier;
        var effective = (i.override && PRESETS[i.override]) ? i.override : auto;
        var result = {
            tier: effective,
            detected: auto,
            extreme: effective === 'extreme',
            params: Math.round(params),
            paramsLabel: params ? (params >= 1e9 ? (params / 1e9).toFixed(2) + 'B' : Math.round(params / 1e6) + 'M') : '?',
            quant: quant,
            bitsPerWeight: bpw,
            family: family,
            arch: arch,
            override: i.override || null,
            estimatedBytesQ4: params ? Math.round(params * 4.85 / 8) : 0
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
        // Giliran yang dibuang tetap diwakili satu baris ringkasan agar konteks
        // tidak hilang diam-diam (sebelumnya hanya dihitung di `dropped`).
        if (dropped.length) {
            var droppedText = dropped.map(function (m) { return m.text; }).join(' ');
            summary = o.summarizer ? o.summarizer(droppedText) : condensed(droppedText, 160);
        }
        if (ratio > 0.8) {
            var keep = Math.max(2, Math.floor(msgs.length / 2));
            var old = msgs.slice(0, msgs.length - keep);
            msgs = msgs.slice(-keep);
            var joined = old.map(function (m) { return m.text; }).join(' ');
            var oldSummary = o.summarizer ? o.summarizer(joined) : condensed(joined, 240);
            summary = summary ? (summary + ' … ' + oldSummary).slice(0, 400) : oldSummary;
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
        detectQuant: detectQuant,
        QUANT_BPW: QUANT_BPW,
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
