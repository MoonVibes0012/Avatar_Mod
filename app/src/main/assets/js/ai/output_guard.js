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
        if (s.indexOf('{') > 0 || s.indexOf('[') === 0) {
            var grabbed = extract(s);
            if (grabbed && grabbed !== s) { s = grabbed; steps.push('buang teks pembuka'); }
        }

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
        var m = /<think(?:ing)?>([\s\S]*?)(?:<\/think(?:ing)?>|$)/i.exec(s);
        if (!m) return { think: '', answer: s.trim(), hadThink: false, open: false };
        var closed = /<\/think(?:ing)?>/i.test(s);
        var think = m[1].trim();
        var answer = s.replace(m[0], '').replace(/<\/think(?:ing)?>/gi, '').trim();
        return { think: think, answer: answer, hadThink: true, open: !closed };
    }

    var api = {
        extract: extract,
        repair: repair,
        parse: parse,
        validate: validate,
        coerceArgs: coerceArgs,
        quoteKeys: quoteKeys,
        typeOf: typeOf,
        splitThink: splitThink
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfOutputGuard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
