/* ===== VTuber Forge — js/ai/output_guard.js =====
 * PENGAMAN KELUARAN MODEL KECIL.
 *
 * Model 0.5B–3B yang dikuantisasi sering menghasilkan JSON yang hampir benar:
 * koma berlebih, kurung kurawal belum ditutup, string terpotong, kunci tanpa
 * tanda kutip, atau kalimat pembuka sebelum JSON. Menolak output seperti itu
 * membuat tool-calling gagal total, padahal niat modelnya sudah benar.
 *
 * Modul ini memperbaiki dulu, baru memvalidasi:
 *   1. extract()   — ambil objek/array JSON pertama (sadar string & escape)
 *   2. repair()    — perbaikan mekanis + catatan langkah apa yang diubah
 *   3. parse()     — repair + JSON.parse, tidak pernah melempar
 *   4. validate()  — subset JSON Schema (type/required/enum/items/min/max)
 *   5. coerceArgs()— ubah "3" → 3, "true" → true, buang kunci asing
 *
 * Semua fungsi murni: tidak menyentuh DOM, bisa diuji di Node.
 */
(function (g) {
    'use strict';

    // ------------------------------------------------------------- ekstraksi

    /**
     * Ambil potongan seimbang pertama (`{...}` atau `[...]`) dari teks.
     * Tanda kutip dan escape dihormati supaya `{"a":"}"}` tidak terpotong.
     * @param {string} text
     * @returns {string|null}
     */
    function extract(text) {
        var s = String(text == null ? '' : text);
        var start = -1, open = '', close = '';
        for (var i = 0; i < s.length; i++) {
            if (s[i] === '{' || s[i] === '[') {
                start = i; open = s[i]; close = s[i] === '{' ? '}' : ']'; break;
            }
        }
        if (start < 0) return null;

        var depth = 0, str = false, esc = false, quote = '"';
        for (var j = start; j < s.length; j++) {
            var c = s[j];
            if (str) {
                if (esc) { esc = false; continue; }
                if (c === '\\') { esc = true; continue; }
                if (c === quote) str = false;
                continue;
            }
            if (c === '"' || c === "'") { str = true; quote = c; continue; }
            if (c === '{' || c === '[') depth++;
            else if (c === '}' || c === ']') {
                depth--;
                if (depth === 0) return s.slice(start, j + 1);
            }
        }
        return s.slice(start); // belum tertutup: serahkan ke repair()
    }

    // ------------------------------------------------------------ pencocokan

    /** Buang kunci yang belum dikutip, dengan menghormati isi string. */
    function quoteKeys(src) {
        var out = '', i = 0, n = src.length;
        var str = false, esc = false;
        var expectKey = false;
        while (i < n) {
            var c = src[i];
            if (str) {
                out += c;
                if (esc) esc = false;
                else if (c === '\\') esc = true;
                else if (c === '"') str = false;
                i++;
                continue;
            }
            if (c === '"') { str = true; out += c; i++; continue; }
            if (c === '{' || c === ',') { expectKey = true; out += c; i++; continue; }
            if (expectKey) {
                var m = /^[ \t\r\n]*([A-Za-z_$][A-Za-z0-9_$]*)[ \t\r\n]*:/.exec(src.slice(i));
                if (m) {
                    out += '"' + m[1] + '":';
                    i += m[0].length;
                    expectKey = false;
                    continue;
                }
                expectKey = false;
            }
            out += c;
            i++;
        }
        return out;
    }


    /** Apakah posisi sekarang mengikuti `:`/`,`/`[`/`(` (tempat nilai ditulis)? */
    function isValuePosition(out) {
        var k = out.length - 1;
        while (k >= 0 && (out[k] === ' ' || out[k] === '\n' || out[k] === '\r' || out[k] === '\t')) k--;
        return k >= 0 && (out[k] === ':' || out[k] === ',' || out[k] === '[' || out[k] === '{');
    }

    /** Normalisasi satu token angka jadi bentuk JSON yang sah. */
    function normalizeNumber(tok) {
        var t = tok;
        if (t[0] === '+') t = t.slice(1);
        if (t.indexOf('e') < 0 && t.indexOf('E') < 0) {
            if (t[0] === '.') t = '0' + t;                       // .5 -> 0.5
            if (t[0] === '-' && t[1] === '.') t = '-0' + t.slice(1);
            var sign = '';
            if (t[0] === '-') { sign = '-'; t = t.slice(1); }
            t = t.replace(/^0+(?=\d)/, '');                       // 007 -> 7
            if (t === '' ) t = '0';
            if (t[t.length - 1] === '.') t += '0';                // 1. -> 1.0
            if (t[0] === '.') t = '0' + t;
            t = sign + t;
            if (t === '-' ) t = '-0';
        }
        return t;
    }

    /**
     * Perbaikan literal & angka di luar string: True/False/None/NaN/undefined
     * (gaya Python/JS yang sering keluar dari model kecil), angka berawalan
     * nol, tanda plus, dan titik desimal tanpa digit.
     */
    function normalizeLiterals(src) {
        var out = '', i = 0, n = src.length, str = false, esc = false, changed = [];
        while (i < n) {
            var c = src[i];
            if (str) {
                out += c;
                if (esc) esc = false;
                else if (c === '\\') esc = true;
                else if (c === '"') str = false;
                i++;
                continue;
            }
            if (c === '"') { str = true; out += c; i++; continue; }
            if (/[A-Za-z_$]/.test(c)) {
                var wm = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
                var w = wm[0];
                if (w === 'True') { out += 'true'; changed.push('True→true'); }
                else if (w === 'False') { out += 'false'; changed.push('False→false'); }
                else if (w === 'None') { out += 'null'; changed.push('None→null'); }
                else if (w === 'NaN' || w === 'undefined') { out += 'null'; changed.push(w + '→null'); }
                else if (w.length >= 1 && isValuePosition(out)) {
                    // Literal terpotong dari model yang kehabisan token: "tru".
                    var lower = w.toLowerCase();
                    if ('true'.indexOf(lower) === 0) { out += 'true'; changed.push(w + '→true'); }
                    else if ('false'.indexOf(lower) === 0) { out += 'false'; changed.push(w + '→false'); }
                    else if ('null'.indexOf(lower) === 0) { out += 'null'; changed.push(w + '→null'); }
                    else out += w;
                }
                else out += w;
                i += w.length;
                continue;
            }
            if (/[0-9+\-.]/.test(c)) {
                var nm = /^[+\-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+\-]?\d+)?/.exec(src.slice(i));
                if (nm) {
                    var fixed = normalizeNumber(nm[0]);
                    if (fixed !== nm[0]) changed.push(nm[0] + '→' + fixed);
                    out += fixed;
                    i += nm[0].length;
                    continue;
                }
            }
            out += c;
            i++;
        }
        return { text: out, changed: changed };
    }

    /** Sisipkan koma yang hilang antar anggota objek: {"a":1 "b":2}. */
    function insertMissingCommas(src) {
        // Nilai sebelumnya bisa berupa string ("x" "y":), angka, bool, atau penutup.
        return src.replace(/(("(?:[^"\\]|\\.)*")|[}\]0-9]|true|false|null)\s*("[^"\\]*"\s*:)/g,
            function (m, before, _q, key) {
                return before + ',' + key;
            });
    }

    /** Buang anggota menggantung di akhir: {,  "a"  atau  , "a": */
    function dropDanglingMembers(src) {
        return src
            .replace(/,\s*$/, '')
            .replace(/,\s*"[^"]*"\s*:\s*$/, '')
            .replace(/,\s*"[^"]*"\s*$/, '')
            .replace(/([{\[])\s*,/g, '$1')
            // `{"a":1,"b"}` / `{"a":1,"b":}` — kunci tanpa nilai, penutup sudah ada.
            .replace(/,\s*"[^"]*"\s*:\s*([}\]])/g, '$1')
            .replace(/,\s*"[^"]*"\s*([}\]])/g, '$1')
            // `{"key"}` / `{"key":}` — kunci tanpa nilai di awal objek.
            .replace(/([{\[])\s*"[^"]*"\s*:\s*([}\]])/g, '$1$2')
            .replace(/([{\[])\s*"[^"]*"\s*([}\]])/g, '$1$2');
    }

    /**
     * Perbaikan mekanis: fence, tanda kutip pintar, komentar, koma berlebih,
     * string terpotong, dan kurung yang belum ditutup.
     * @param {string} text
     * @returns {{text:string, steps:string[]}}
     */
    function repair(text) {
        var steps = [];
        var s = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
        if (!s) return { text: '', steps: ['kosong'] };

        var fence = /```(?:json|javascript|js)?\s*([\s\S]*?)```/i.exec(s);
        if (fence) { s = fence[1].trim(); steps.push('lepas code fence'); }

        if (/[“”‘’]/.test(s)) {
            s = s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
            steps.push('normalisasi tanda kutip pintar');
        }
        // BUG LAMA: syarat `indexOf('{') > 0 || indexOf('[') === 0` melewatkan
        // teks pembuka sebelum array ("hasilnya: [1,2]"), sehingga repair gagal.
        var grabbed = extract(s);
        if (grabbed && grabbed !== s) { s = grabbed; steps.push('buang teks pembuka'); }

        var out = '', stack = [], str = false, esc = false, quote = '"';
        for (var i = 0; i < s.length; i++) {
            var c = s[i];
            if (str) {
                if (esc) { out += c; esc = false; continue; }
                if (c === '\\') { out += c; esc = true; continue; }
                if (c === '\n' || c === '\r') { out += '\\n'; steps.push('escape baris baru dalam string'); continue; }
                if (c === quote) {
                    if (quote === "'") { out += '"'; } else { out += c; }
                    str = false;
                    continue;
                }
                // tanda kutip ganda di dalam string berkutip tunggal harus di-escape
                if (c === '"' && quote === "'") { out += '\\"'; continue; }
                out += (c === '\t') ? ' ' : c;
                continue;
            }
            if (c === '"' || c === "'") { str = true; quote = c; out += '"'; continue; }
            if (c === '/' && s[i + 1] === '/') {
                while (i < s.length && s[i] !== '\n') i++;
                steps.push('hapus komentar //');
                continue;
            }
            if (c === '/' && s[i + 1] === '*') {
                var endc = s.indexOf('*/', i + 2);
                i = endc < 0 ? s.length : endc + 1;
                steps.push('hapus komentar /* */');
                continue;
            }
            if (c === '{' || c === '[') { stack.push(c); out += c; continue; }
            if (c === '}' || c === ']') {
                if (/,\s*$/.test(out)) {
                    out = out.replace(/,\s*$/, '');
                    steps.push('buang koma sebelum penutup');
                }
                if (!stack.length) { steps.push('buang penutup berlebih'); continue; }
                var open = stack.pop();
                var want = open === '{' ? '}' : ']';
                out += want;
                if (c !== want) steps.push('perbaiki penutup tidak cocok');
                continue;
            }
            if (c === ',' && /[,:]\s*$/.test(out)) { steps.push('buang koma ganda'); continue; }
            out += c;
        }
        if (str) { out += '"'; steps.push('tutup string'); }
        while (stack.length) {
            out += stack.pop() === '{' ? '}' : ']';
            steps.push('tutup kurung');
        }

        var quoted = quoteKeys(out);
        if (quoted !== out) { out = quoted; steps.push('kutip kunci tanpa tanda kutip'); }
        var before = out;
        out = out.replace(/,\s*([}\]])/g, '$1');
        if (out !== before) steps.push('buang koma sebelum penutup');

        // Literal & angka gaya non-JSON (True, None, 01, .5, 1., NaN).
        var lit = normalizeLiterals(out);
        if (lit.changed.length) {
            out = lit.text;
            steps.push('normalisasi literal: ' + lit.changed.slice(0, 4).join(', '));
        }
        // Koma hilang antar anggota (paling sering: `"a":1 "b":2`).
        var commas = insertMissingCommas(out);
        if (commas !== out) { out = commas; steps.push('sisipkan koma yang hilang'); }
        // Anggota menggantung akibat keluaran terpotong.
        var dangling = dropDanglingMembers(out);
        if (dangling !== out) { out = dangling; steps.push('buang anggota menggantung'); }
        return { text: out, steps: steps };
    }

    /**
     * Parse toleran. Tidak pernah melempar; selalu memberi alasan.
     * @param {string} text
     * @returns {{ok:boolean, value:*, text:string, repaired:boolean, steps:string[], error?:string, raw:string}}
     */
    function parse(text) {
        var raw = String(text == null ? '' : text);
        var first = raw.trim();
        try {
            var direct = JSON.parse(first);
            return { ok: true, value: direct, text: first, repaired: false, steps: [], raw: raw };
        } catch (e) { /* lanjut ke repair */ }

        var rep = repair(raw);
        if (!rep.text) {
            return { ok: false, value: null, text: '', repaired: false, steps: rep.steps, raw: raw, error: 'tidak ada JSON' };
        }
        try {
            var v = JSON.parse(rep.text);
            return { ok: true, value: v, text: rep.text, repaired: true, steps: rep.steps, raw: raw };
        } catch (e2) {
            return { ok: false, value: null, text: rep.text, repaired: true, steps: rep.steps, raw: raw, error: e2.message };
        }
    }

    // ------------------------------------------------------------ validasi

    function typeOf(v) {
        if (v === null) return 'null';
        if (Array.isArray(v)) return 'array';
        if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
        return typeof v;
    }

    function matchesType(v, want) {
        var t = typeOf(v);
        if (want === 'number') return t === 'number' || t === 'integer';
        if (want === 'integer') return t === 'integer';
        if (want === 'array') return t === 'array';
        if (want === 'object') return t === 'object';
        return t === want;
    }

    /**
     * Subset JSON Schema yang dipakai tool MCP: type, properties, required,
     * enum, items, minimum, maximum, minLength, maxLength, additionalProperties.
     * @returns {{ok:boolean, errors:string[]}}
     */
    function validate(value, schema, path) {
        var errors = [];
        var p = path || '$';
        if (!schema || typeof schema !== 'object') return { ok: true, errors: errors };

        if (schema.type && !matchesType(value, schema.type)) {
            errors.push(p + ': tipe ' + typeOf(value) + ' bukan ' + schema.type);
            return { ok: false, errors: errors };
        }
        if (schema.enum && schema.enum.indexOf(value) < 0) {
            errors.push(p + ': nilai "' + value + '" tidak ada di enum');
        }
        if (typeof value === 'number') {
            if (schema.minimum !== undefined && value < schema.minimum) errors.push(p + ': < minimum ' + schema.minimum);
            if (schema.maximum !== undefined && value > schema.maximum) errors.push(p + ': > maksimum ' + schema.maximum);
        }
        if (typeof value === 'string') {
            if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(p + ': terlalu pendek');
            if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(p + ': terlalu panjang');
        }
        if (Array.isArray(value) && schema.items) {
            for (var i = 0; i < value.length; i++) {
                var sub = validate(value[i], schema.items, p + '[' + i + ']');
                errors = errors.concat(sub.errors);
            }
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            var props = schema.properties || {};
            (schema.required || []).forEach(function (k) {
                if (!(k in value)) errors.push(p + ': wajib ada "' + k + '"');
            });
            Object.keys(value).forEach(function (k) {
                if (props[k]) {
                    var sub2 = validate(value[k], props[k], p + '.' + k);
                    errors = errors.concat(sub2.errors);
                } else if (schema.additionalProperties === false) {
                    errors.push(p + ': kunci "' + k + '" tidak dikenal');
                }
            });
        }
        return { ok: errors.length === 0, errors: errors };
    }

    // -------------------------------------------------- pemeriksaan semantik

    function coercePrimitive(raw, schema) {
        if (!schema) return raw;
        if (schema.type === 'number' || schema.type === 'integer') {
            if (typeof raw === 'string' && /^\s*-?\d+(?:[.,]\d+)?\s*$/.test(raw)) {
                return Number(raw.replace(',', '.'));
            }
            return raw;
        }
        if (schema.type === 'boolean' && typeof raw === 'string') {
            if (/^(true|ya|yes|1)$/i.test(raw.trim())) return true;
            if (/^(false|tidak|no|0)$/i.test(raw.trim())) return false;
        }
        if (schema.type === 'string' && typeof raw === 'number') return String(raw);
        if (schema.type === 'array' && !Array.isArray(raw)) return [raw];
        return raw;
    }

    /**
     * Rapikan argumen terhadap skema tool: konversi tipe, isi nilai default,
     * buang kunci asing, lalu validasi.
     * @param {object} args
     * @param {object} schema parameter tool ({type:'object', properties, required})
     * @returns {{ok:boolean, args:object, errors:string[], dropped:string[], coerced:string[]}}
     */
    function coerceArgs(args, schema) {
        var src = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};
        var props = (schema && schema.properties) || {};
        var out = {}, dropped = [], coerced = [];
        Object.keys(src).forEach(function (k) {
            if (props[k]) {
                var v = coercePrimitive(src[k], props[k]);
                if (v !== src[k]) coerced.push(k);
                out[k] = v;
            } else if (k === 'tool' || k === 'name' || k === 'action' || k === 'tool_name') {
                // diabaikan: metadata tool call, bukan argumen
            } else {
                dropped.push(k);
            }
        });
        Object.keys(props).forEach(function (k) {
            if (out[k] === undefined && props[k] && props[k].default !== undefined) out[k] = props[k].default;
        });
        var v2 = validate(out, schema && schema.type ? schema : { type: 'object', properties: props });
        return { ok: v2.ok, args: out, errors: v2.errors, dropped: dropped, coerced: coerced };
    }

    // ------------------------------------------------------------ pemisahan

    /**
     * Pisahkan blok `<think>` dari jawaban akhir. Dipakai Thinking Engine dan
     * panel "Proses Berpikir" di chat.
     * @param {string} text
     * @returns {{think:string, answer:string, hadThink:boolean, open:boolean}}
     */
    function splitThink(text) {
        var s = String(text == null ? '' : text);
        // Model distill nyata mengirim LEBIH DARI SATU blok, biasanya blok
        // pertama kosong: `<think>\n\n</think><think>isi</think>{json}`.
        // Versi lama hanya mengambil blok pertama → panel "Proses Berpikir"
        // kosong dan blok kedua bocor ke jawaban (BH-87).
        var re = /<think(?:ing)?>([\s\S]*?)(?:<\/think(?:ing)?>|$)/gi;
        var thinks = [], spans = [], open = false, m;
        while ((m = re.exec(s)) !== null) {
            if (!m[0]) { re.lastIndex++; continue; }
            spans.push([m.index, m.index + m[0].length]);
            var body = m[1].trim();
            if (body) thinks.push(body);
            if (!/<\/think(?:ing)?>$/.test(m[0])) open = true;
        }
        if (!spans.length) {
            return { think: '', answer: s.replace(/<\/think(?:ing)?>/gi, '').trim(), hadThink: /<\/think(?:ing)?>/i.test(s), open: false };
        }
        var parts = [], last = 0;
        for (var i = 0; i < spans.length; i++) {
            parts.push(s.slice(last, spans[i][0]));
            last = spans[i][1];
        }
        parts.push(s.slice(last));
        return {
            think: thinks.join('\n\n'),
            answer: parts.join('').replace(/<\/think(?:ing)?>/gi, '').trim(),
            hadThink: true,
            open: open
        };
    }


    /**
     * Gerbang kualitas keluaran (Guardrails v2, lapisan terakhir sebelum
     * jawaban ditampilkan).
     *
     * Model 0.1B–0.5B sering menghasilkan teks yang *bukan JSON rusak* dan
     * *bukan loop* — hanya omong kosong simbolik seperti `");// <NAME>` atau
     * deretan nomor versi. Tanpa gerbang ini semuanya lolos sebagai "jawaban".
     *
     * @param {string} text keluaran model
     * @param {{expect?:'text'|'json'|'tool', minWords?:number}} [opts]
     * @returns {{ok:boolean, reason:string, score:number, action?:string}}
     */
    function quality(text, opts) {
        var o = opts || {};
        var expect = o.expect || 'text';
        var s = String(text == null ? '' : text).trim();
        if (!s) return { ok: false, reason: 'kosong', score: 0, action: 'fallback-nlu' };

        if (expect === 'json' || expect === 'tool') {
            var r = parse(s);
            if (!r.ok) {
                return {
                    ok: false,
                    reason: 'JSON tidak bisa dipulihkan: ' + (r.error || 'tidak ada objek'),
                    score: 0.1,
                    action: 'retry-terarah'
                };
            }
            if (expect === 'tool') {
                var v = r.value;
                var isTool = v && typeof v === 'object' &&
                    (v.name || v.tool || v.tool_name || Array.isArray(v));
                if (!isTool) {
                    return { ok: false, reason: 'JSON valid tetapi bukan tool call', score: 0.35, action: 'retry-terarah' };
                }
            }
            return { ok: true, reason: r.repaired ? 'JSON diperbaiki deterministik' : 'JSON valid', score: r.repaired ? 0.85 : 1 };
        }

        // --- teks bebas
        var letters = (s.match(/[A-Za-z\u00C0-\u024F]/g) || []).length;
        var digits = (s.match(/[0-9]/g) || []).length;
        var symbols = (s.match(/[^A-Za-z0-9\s\u00C0-\u024F.,!?;:'"()\-\/]/g) || []).length;
        var words = s.split(/\s+/).filter(function (w) { return /[A-Za-z\u00C0-\u024F]{2,}/.test(w); });
        var needWords = typeof o.minWords === 'number' ? o.minWords : 2;
        var symRatio = symbols / Math.max(1, s.length);
        var longestRun = 1, run = 1;
        for (var i = 1; i < s.length; i++) {
            if (s[i] === s[i - 1]) { run++; if (run > longestRun) longestRun = run; }
            else run = 1;
        }
        // Deretan versi/angka acak: "4.1.4.1.1.1" muncul ≥2 kali.
        var versionish = (s.match(/\b\d+(\.\d+){3,}\b/g) || []).length;

        // Ambang huruf mengikuti minWords: jawaban satu kata seperti "SIAP"
        // sah bila pemanggil menurunkan minWords, tetapi tetap ditolak default.
        if (letters < 2) return { ok: false, reason: 'tanpa kata bermakna', score: 0.05, action: 'fallback-nlu' };
        if (words.length < needWords) return { ok: false, reason: 'terlalu sedikit kata (' + words.length + ')', score: 0.2, action: 'retry-terarah' };
        if (symRatio > 0.3) return { ok: false, reason: 'dominasi simbol (' + Math.round(symRatio * 100) + '%)', score: 0.25, action: 'retry-terarah' };
        if (longestRun >= 12) return { ok: false, reason: 'karakter berulang ' + longestRun + '×', score: 0.2, action: 'fallback-nlu' };
        if (versionish >= 2) return { ok: false, reason: 'pola angka/versi acak', score: 0.3, action: 'retry-terarah' };

        var score = 1 - Math.min(0.5, symRatio) - (digits > letters ? 0.2 : 0);
        return { ok: true, reason: 'teks wajar', score: Math.max(0.3, Number(score.toFixed(2))) };
    }

    // ------------------------------------------------- PERBAIKAN SADAR-SKEMA
    /* `repair` bekerja buta terhadap skema: ia hanya memperbaiki sintaks JSON.
     * Akibatnya objek yang sintaksnya sah tetapi kehilangan field wajib tetap
     * ditolak, dan model diminta mengulang dari nol. `repairBySchema` menutup
     * celah itu: isi field wajib yang hilang dengan nilai paling aman menurut
     * skema, buang field asing bila skema melarangnya, dan paksa tipe. */

    function defaultFor(prop) {
        var p = prop || {};
        if (Array.isArray(p.enum) && p.enum.length) return p.enum[0];
        if (p.default !== undefined) return p.default;
        switch (p.type) {
            case 'number': case 'integer': return 0;
            case 'boolean': return false;
            case 'array': return [];
            case 'object': return {};
            default: return '';
        }
    }

    function coerceTo(value, prop) {
        var t = (prop && prop.type) || '';
        if (!t) return value;
        var actual = typeOf(value);
        if (t === actual) return value;
        if (t === 'string' && (actual === 'number' || actual === 'boolean')) return String(value);
        if ((t === 'number' || t === 'integer') && actual === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
            var n = Number(value);
            return t === 'integer' ? Math.round(n) : n;
        }
        if (t === 'boolean' && actual === 'string') {
            if (/^(true|ya|yes|1)$/i.test(value.trim())) return true;
            if (/^(false|tidak|no|0)$/i.test(value.trim())) return false;
        }
        if (t === 'array' && actual !== 'array') return [value];
        return value;
    }

    /**
     * @param {any} value objek hasil parse
     * @param {object} schema JSON Schema sederhana (properties/required/additionalProperties)
     * @param {{depth?:number}} [opts]
     * @returns {{value:any, filled:string[], dropped:string[], fixed:string[]}}
     */
    function repairBySchema(value, schema, opts) {
        var o = opts || {};
        var depth = o.depth || 0;
        var out = { value: value, filled: [], dropped: [], fixed: [] };
        if (!schema || typeof schema !== 'object' || depth > 3) return out;
        if (!value || typeof value !== 'object' || Array.isArray(value)) return out;

        var props = schema.properties || {};
        var required = Array.isArray(schema.required) ? schema.required : [];
        var result = {};
        var keys = Object.keys(value);

        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (props[k]) {
                var coerced = coerceTo(value[k], props[k]);
                if (coerced !== value[k]) out.fixed.push(k);
                if (props[k].type === 'object') coerced = repairBySchema(coerced, props[k], { depth: depth + 1 }).value;
                result[k] = coerced;
            } else if (schema.additionalProperties === false) {
                out.dropped.push(k);
            } else {
                result[k] = value[k];
            }
        }

        for (var r = 0; r < required.length; r++) {
            var key = required[r];
            if (result[key] === undefined) {
                result[key] = defaultFor(props[key]);
                out.filled.push(key);
            }
        }

        out.value = result;
        return out;
    }

    // ------------------------------------------------------- SKOR KEYAKINAN
    /* Angka tunggal "0.87" tidak bisa ditindaklanjuti. Skor di sini dipecah
     * menjadi empat sinyal independen supaya pemanggil tahu APA yang salah:
     *   struktur  — JSON bisa diparse / teks punya bentuk wajar
     *   skema     — field wajib ada dan bertipe benar
     *   permukaan — kualitas leksikal (quality())
     *   selesai   — keluaran berhenti di batas yang wajar, bukan terpotong
     * Bila pemanggil memberi `logprob` rata-rata dari mesin, sinyal itu ikut
     * ditimbang — ini satu-satunya angka yang benar-benar berasal dari model. */

    function endsCleanly(s) {
        var t = String(s || '').trim();
        if (!t) return false;
        if (/[,:;]$/.test(t)) return false;
        if (/[}\])"'`]$/.test(t)) return true;
        if (/[.!?]$/.test(t)) return true;
        return /\w$/.test(t) && t.length > 12;
    }

    /**
     * @param {string} text keluaran model
     * @param {{expect?:'text'|'json'|'tool', schema?:object, tools?:Array,
     *          toolName?:string, logprob?:number, think?:string,
     *          minWords?:number}} [opts]
     * @returns {{score:number, band:'reject'|'review'|'accept', action:string,
     *            parts:object, reasons:string[]}}
     */
    function confidence(text, opts) {
        var o = opts || {};
        var s = String(text == null ? '' : text);
        var expect = o.expect || 'text';
        var reasons = [];
        var parts = { structure: 0, schema: 0, surface: 0, finish: 0 };
        var hasSchema = !!(o.schema && typeof o.schema === 'object');
        var cap = 1;   // batas atas bila ada cacat yang tidak boleh dinegosiasikan

        if (expect === 'text') {
            var q = quality(s, { expect: 'text', minWords: o.minWords });
            parts.surface = q.score;
            parts.structure = q.ok ? 1 : 0.2;
            if (!q.ok) reasons.push(q.reason);

            // quality() menilai bentuk, bukan isi: "aaaa aaaa aaaa" lolos
            // karena tidak ada simbol aneh. Dua ukuran murah menutup celah itu:
            // keragaman kata dan entropi karakter.
            var ws = s.toLowerCase().split(/\s+/).filter(function (w) { return w.length >= 2; });
            if (ws.length >= 3) {
                var uniq = Object.create(null), distinct = 0;
                ws.forEach(function (w) { if (!uniq[w]) { uniq[w] = 1; distinct++; } });
                var ratio = distinct / ws.length;
                if (ratio < 0.40) {
                    parts.surface *= 0.3;
                    cap = Math.min(cap, 0.40);
                    reasons.push('kata berulang (' + Math.round(ratio * 100) + '% unik)');
                } else if (ratio < 0.45) {
                    parts.surface *= 0.45;
                    cap = Math.min(cap, 0.60);
                } else if (ratio < 0.65) {
                    parts.surface *= 0.8;
                    reasons.push('kata monoton (' + Math.round(ratio * 100) + '% unik)');
                }
            }
            if (s.length >= 24) {
                var freq = Object.create(null), i2;
                for (i2 = 0; i2 < s.length; i2++) freq[s[i2]] = (freq[s[i2]] || 0) + 1;
                var ent = 0;
                Object.keys(freq).forEach(function (ch) {
                    var pr = freq[ch] / s.length;
                    ent -= pr * Math.log2(pr);
                });
                if (ent < 1.8) {
                    parts.surface *= 0.5;
                    reasons.push('entropi karakter rendah (' + ent.toFixed(1) + ' bit)');
                }
            }
        } else {
            var r = parse(s);
            parts.structure = r.ok ? (r.repaired ? 0.6 : 1) : 0;
            if (!r.ok) reasons.push('JSON tidak terbaca');
            else if (r.repaired) reasons.push('JSON perlu diperbaiki');

            var val = r.ok ? r.value : null;
            if (r.ok && expect === 'tool' && !(val && typeof val === 'object' &&
                (val.name || val.tool || val.tool_name || Array.isArray(val)))) {
                parts.structure = Math.min(parts.structure, 0.3);
                reasons.push('bukan bentuk tool call');
            }

            var target = val;
            if (val && val.args && typeof val.args === 'object') target = val.args;
            if (hasSchema && target && typeof target === 'object') {
                var req = o.schema.required || [];
                var props = o.schema.properties || {};
                var hit = 0;
                for (var i = 0; i < req.length; i++) {
                    var v = target[req[i]];
                    if (v === undefined) continue;
                    var want = (props[req[i]] || {}).type;
                    if (!want || typeOf(v) === want) hit++;
                    else if (want === 'number' && typeOf(v) === 'number') hit++;
                }
                parts.schema = req.length ? hit / req.length : 1;
                if (parts.schema < 1) reasons.push(Math.round(parts.schema * 100) + '% field wajib lengkap');
                var extra = Object.keys(target).filter(function (k) { return !props[k]; }).length;
                if (extra > 2 && o.schema.additionalProperties === false) {
                    parts.schema = Math.max(0, parts.schema - 0.1);
                    reasons.push(extra + ' field asing');
                }
            } else {
                parts.schema = hasSchema ? 0.4 : 0.7;   // tanpa target/skema: netral
            }
            parts.surface = 0.9;                         // JSON tidak dinilai leksikal
        }

        parts.finish = endsCleanly(s) ? 1 : 0.35;
        if (parts.finish < 1) reasons.push('keluaran tampak terpotong');

        // Bobot: sinyal yang memang tersedia saja, lalu dinormalkan ulang.
        var w = { structure: 0.30, schema: 0.30, surface: 0.22, finish: 0.18 };
        if (!hasSchema) { w.schema = 0; }
        if (expect === 'text') { w.surface = 0.40; w.structure = 0.22; }
        var total = 0, sum = 0;
        Object.keys(w).forEach(function (k) {
            if (w[k] > 0) { total += w[k]; sum += w[k] * parts[k]; }
        });
        var score = total > 0 ? sum / total : 0;

        // Logprob dari mesin (rata-rata, nature log). -0.05 → hampir yakin.
        if (typeof o.logprob === 'number' && isFinite(o.logprob)) {
            var p = Math.exp(Math.max(-6, Math.min(0, o.logprob)));
            score = score * 0.8 + p * 0.2;
            reasons.push('logprob ' + o.logprob.toFixed(2));
        }
        // Thinking kosong saat mode wajib: sinyal lemah tapi nyata.
        if (o.think !== undefined && String(o.think).trim() === '' && o.requireThink) {
            score *= 0.9;
            reasons.push('blok thinking kosong');
        }

        if (cap < 1) score = Math.min(score, cap);
        score = Math.max(0, Math.min(1, Number(score.toFixed(2))));
        var band = score >= 0.75 ? 'accept' : score >= 0.45 ? 'review' : 'reject';
        var action = band === 'accept' ? 'pakai'
            : band === 'review' ? 'pakai + tampilkan peringatan'
                : (expect === 'text' ? 'fallback-nlu' : 'retry-terarah');

        return { score: score, band: band, action: action, parts: parts, reasons: reasons };
    }

    var api = {
        extract: extract,
        repair: repair,
        parse: parse,
        validate: validate,
        coerceArgs: coerceArgs,
        quoteKeys: quoteKeys,
        normalizeLiterals: normalizeLiterals,
        normalizeNumber: normalizeNumber,
        typeOf: typeOf,
        splitThink: splitThink,
        quality: quality,
        repairBySchema: repairBySchema,
        confidence: confidence,
        defaultFor: defaultFor
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfOutputGuard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
