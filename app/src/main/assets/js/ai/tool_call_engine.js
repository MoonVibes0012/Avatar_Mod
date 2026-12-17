/* ===== VTuber Forge — js/ai/tool_call_engine.js =====
 * FORCED TOOL CALLING untuk model GGUF yang tidak punya format tool bawaan.
 *
 * Masalah: Qwen 2.5+/3.x, Llama 3.1+, Mistral v0.3+ sudah dilatih dengan token
 * khusus tool (`<tool_call>`, `[TOOL_CALLS]`, …). Gemma, Phi-3, TinyLlama,
 * SmolLM, dan model hasil fine-tune acak TIDAK. Kalau kita hanya menempelkan
 * "balas JSON", model seperti Gemma 3 4B akan menulis kalimat sopan lebih dulu
 * dan memotong JSON di tengah — tool call gagal walau niatnya benar.
 *
 * Solusinya berlapis, dari yang paling murah:
 *   1. Mode Native  — pakai token/format bawaan model (tanpa grammar).
 *   2. Mode Forced  — skema tool disuntik ke system prompt + GBNF grammar
 *                     mengunci keluaran menjadi JSON valid (llama_grammar).
 *   3. Parser toleran — perbaiki JSON rusak (output_guard.js).
 *   4. Retry 2× dengan prompt lebih keras + suhu turun.
 *   5. Fallback NLU — registry skill bawaan, tidak pernah menyerah diam.
 */
(function (g) {
    'use strict';

    function guard() {
        if (typeof module === 'object' && module.exports) return require('./output_guard.js');
        return g.VtfOutputGuard;
    }
    function thinking() {
        if (typeof module === 'object' && module.exports) return require('./thinking_engine.js');
        return g.VtfThinking;
    }
    function loops() {
        if (typeof module === 'object' && module.exports) return require('./loop_guard.js');
        return g.VtfLoopGuard;
    }

    // -------------------------------------------------------- kapabilitas

    /**
     * Keluarga model yang benar-benar punya format tool native.
     * `min` = versi minimum yang sudah dilatih tool calling.
     */
    var NATIVE = [
        { re: /qwen[\s_-]?2\.5|qwen2\.5/i, family: 'qwen', format: 'hermes', min: 2.5 },
        { re: /qwen[\s_-]?3/i, family: 'qwen', format: 'hermes', min: 3.0 },
        { re: /llama[\s_-]?3\.[1-9]|llama-3\.[1-9]/i, family: 'llama', format: 'llama3', min: 3.1 },
        { re: /mistral[\s_-]?(nemo|small|large)|mistral-v0\.3/i, family: 'mistral', format: 'mistral', min: 0.3 },
        { re: /functionary/i, family: 'functionary', format: 'functionary', min: 0 },
        { re: /hermes|nous-?hermes/i, family: 'hermes', format: 'hermes', min: 0 },
        { re: /deepseek[\s_-]?(v3|r1)/i, family: 'deepseek', format: 'deepseek', min: 0 },
        { re: /granite[\s_-]?3/i, family: 'granite', format: 'hermes', min: 0 }
    ];

    /**
     * Deteksi format tool dari metadata model. Nama berkas saja sering cukup;
     * kalau ada `chat_template`, kita cek token khasnya (paling akurat).
     * @param {{name?:string, template?:string, tools?:boolean}} info
     * @returns {{mode:'native'|'forced', family:string, format:string, reason:string}}
     */
    function detectCapability(info) {
        var i = info || {};
        var hay = [i.name || '', i.arch || '', i.template || ''].join(' ');
        var tpl = String(i.template || '');
        if (/<tool_call>/.test(tpl)) return { mode: 'native', family: 'qwen', format: 'hermes', reason: 'chat template memuat <tool_call>' };
        if (/\[TOOL_CALLS\]/.test(tpl)) return { mode: 'native', family: 'mistral', format: 'mistral', reason: 'chat template memuat [TOOL_CALLS]' };
        if (/<\|python_tag\|>/.test(tpl)) return { mode: 'native', family: 'llama', format: 'llama3', reason: 'chat template memuat <|python_tag|>' };
        if (/ipython|recipient=functions/i.test(tpl)) return { mode: 'native', family: 'functionary', format: 'functionary', reason: 'chat template gaya Functionary' };
        if (i.tools === false) return { mode: 'forced', family: 'unknown', format: 'json', reason: 'model ditandai tanpa tool' };

        for (var k = 0; k < NATIVE.length; k++) {
            if (NATIVE[k].re.test(hay)) {
                return { mode: 'native', family: NATIVE[k].family, format: NATIVE[k].format, reason: 'keluarga ' + NATIVE[k].family + ' punya format tool native' };
            }
        }
        if (/gemma/i.test(hay)) return { mode: 'forced', family: 'gemma', format: 'json', reason: 'Gemma tidak dilatih tool calling → paksa JSON' };
        if (/phi-?3/i.test(hay)) return { mode: 'forced', family: 'phi', format: 'json', reason: 'Phi-3 tanpa format tool → paksa JSON' };
        return { mode: 'forced', family: 'unknown', format: 'json', reason: 'tidak ada penanda tool native' };
    }

    // ------------------------------------------------------------- grammar

    function q(s) {
        return '"\\"' + String(s).replace(/["\\]/g, function (m) { return '\\' + m; }) + '\\""';
    }

    /** Kerangka JSON generik dalam GBNF (dipakai untuk nilai `args`). */
    function jsonGrammar() {
        return [
            'ws ::= [ \\t\\n]*',
            'str ::= "\\"" char* "\\""',
            'char ::= [^"\\\\] | "\\\\" escape',
            'escape ::= ["\\\\/bfnrt] | "u" hex hex hex hex',
            'hex ::= [0-9a-fA-F]',
            'num ::= "-"? ([0-9] | [1-9] [0-9]*) ("." [0-9]+)?',
            'lit ::= "true" | "false" | "null"',
            'value ::= obj | arr | str | num | lit',
            'obj ::= "{" ws (pair ("," ws pair)*)? ws "}"',
            'pair ::= str ws ":" ws value',
            'arr ::= "[" ws (value ("," ws value)*)? ws "]"'
        ].join('\n');
    }

    /**
     * Skema argumen per tool → aturan GBNF. Hanya properti wajib yang dikunci
     * (properti opsional tetap boleh muncul lewat `extra`), karena model kecil
     * lebih sering gagal kalau dipaksa mengisi banyak field sekaligus.
     */
    function argsRule(index, schema) {
        var props = (schema && schema.properties) || {};
        var required = (schema && schema.required) || [];
        if (!required.length) return { rule: 'args' + index + ' ::= obj', used: false };
        var parts = required.map(function (key) {
            var p = props[key] || {};
            var val;
            if (p.enum) val = '(' + p.enum.map(q).join(' | ') + ')';
            else if (p.type === 'number' || p.type === 'integer') val = 'num';
            else if (p.type === 'boolean') val = 'lit-bool';
            else if (p.type === 'array') val = 'arr';
            else if (p.type === 'object') val = 'obj';
            else val = 'str';
            return '"\\"' + key + '\\"" ws ":" ws ' + val;
        });
        var optional = Object.keys(props).filter(function (k) { return required.indexOf(k) < 0; }).slice(0, 4)
            .map(function (key) {
                var p = props[key] || {};
                var val = (p.type === 'number' || p.type === 'integer') ? 'num'
                    : p.type === 'boolean' ? 'lit-bool'
                        : (p.enum ? '(' + p.enum.map(q).join(' | ') + ')' : 'str');
                return '("\\"' + key + '\\"" ws ":" ws ' + val + ' ws "," ws)?';
            }).join(' ');
        var rule = 'args' + index + ' ::= "{" ws ' + optional + (optional ? ' ' : '') + parts.join(' ws "," ws ') + ' ws "}"';
        return { rule: rule, used: true };
    }

    /**
     * Grammar tool call: `{"name": <enum>, "args": {...}}`.
     * `strictArgs` mengunci properti wajib tiap tool; tanpa itu `args` bebas
     * JSON valid (lebih toleran untuk model 0.5B).
     * @param {Array<{name:string, parameters?:object}>} tools
     * @param {{strictArgs?:boolean}} [opts]
     * @returns {string} teks GBNF siap dikirim ke llama_sampler_init_grammar
     */
    function grammarForTools(tools, opts) {
        var o = opts || {};
        var list = (tools || []).filter(function (t) { return t && t.name; });
        if (!list.length) return '';
        var lines = [jsonGrammar(), 'lit-bool ::= "true" | "false"'];
        lines.push('name ::= ' + list.map(function (t) { return q(t.name); }).join(' | '));
        if (o.strictArgs) {
            var per = list.map(function (t, i) { return argsRule(i, t.parameters).rule; });
            lines = lines.concat(per);
            lines.push('tool-args ::= ' + list.map(function (t, i) { return 'args' + i; }).join(' | '));
        } else {
            lines.push('tool-args ::= obj');
        }
        lines.push('call ::= "{" ws "\\"name\\"" ws ":" ws name ws "," ws "\\"args\\"" ws ":" ws tool-args ws "}"');
        lines.push('root ::= ws call ws');
        return lines.join('\n');
    }

    // --------------------------------------------------------------- prompt

    /** Ringkas satu tool menjadi satu baris skema untuk system prompt. */
    function toolLine(t) {
        var props = (t.parameters && t.parameters.properties) || {};
        var required = (t.parameters && t.parameters.required) || [];
        var fields = Object.keys(props).map(function (k) {
            var p = props[k] || {};
            var type = p.enum ? 'enum(' + p.enum.join('|') + ')' : (p.type || 'any');
            return k + ':' + type + (required.indexOf(k) >= 0 ? '!' : '');
        }).join(', ');
        return '- ' + t.name + '(' + fields + ')' + (t.description ? ' — ' + String(t.description).slice(0, 90) : '');
    }

    /**
     * System prompt mode Forced. Struktur: aturan → daftar tool → contoh →
     * larangan. Urutan ini penting; model kecil membaca awal & akhir.
     */
    function buildForcedSystem(tools, opts) {
        var o = opts || {};
        var list = (tools || []).slice(0, o.maxTools || 32);
        return [
            'Kamu asisten editor avatar VTuber Forge. Kamu HANYA boleh membalas dengan satu objek JSON, tanpa penjelasan, tanpa markdown.',
            'Format wajib: {"name":"<tool>","args":{...}}',
            'Tool yang tersedia:',
            list.map(toolLine).join('\n'),
            'Contoh: {"name":"scene.create","args":{"type":"box"}}',
            'Aturan:',
            '1. "name" harus salah satu dari daftar di atas, persis.',
            '2. "args" hanya berisi field yang disebut pada tool itu.',
            '3. Angka tanpa tanda kutip, boolean true/false tanpa tanda kutip.',
            '4. Jangan menulis kalimat pembuka, jangan memakai ```.',
            o.strict ? '5. PERCOBAAN ULANG: keluaran sebelumnya tidak valid. Keluarkan HANYA JSON satu baris.' : ''
        ].filter(Boolean).join('\n');
    }

    /** System prompt mode Native: sebut format yang model sudah kenal. */
    function buildNativeSystem(tools, format, opts) {
        var o = opts || {};
        var list = (tools || []).slice(0, o.maxTools || 32);
        var schema = JSON.stringify(list.map(function (t) {
            return { name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } };
        }));
        return [
            'Kamu asisten editor avatar VTuber Forge yang bisa memanggil tool.',
            'Panggil tool bila perlu; kalau tidak perlu, jawab singkat dalam bahasa Indonesia.',
            'Skema tool (JSON): ' + schema,
            format === 'mistral' ? 'Format: [TOOL_CALLS] [{"name":"...","arguments":{...}}]' : '',
            format === 'llama3' ? 'Format: <|python_tag|>{"name":"...","parameters":{...}}' : '',
            format === 'hermes' || !format ? 'Format: <tool_call>{"name":"...","arguments":{...}}</tool_call>' : ''
        ].filter(Boolean).join('\n');
    }

    // --------------------------------------------------------------- parser

    var NAME_KEYS = ['name', 'tool', 'tool_name', 'function', 'action'];
    var ARG_KEYS = ['args', 'arguments', 'parameters', 'input'];

    function pick(obj, keys) {
        for (var i = 0; i < keys.length; i++) {
            if (obj[keys[i]] !== undefined) return obj[keys[i]];
        }
        return undefined;
    }

    /**
     * Ubah keluaran mentah model menjadi daftar tool call tervalidasi.
     * @param {string} text
     * @param {Array} tools
     * @returns {{ok:boolean, calls:Array, reply:string, think:string, repaired:boolean, errors:string[], raw:object|null}}
     */
    function parse(text, tools) {
        var OG = guard();
        var TH = thinking();
        var split = TH ? TH.parse(text) : { think: '', answer: String(text || ''), json: null, hadThink: false };
        var source = split.json || split.answer;
        var parsed = OG.parse(source);
        var errors = [];
        if (!parsed.ok) {
            // coba juga blok native <tool_call>…</tool_call>
            var m = /<tool_call>([\s\S]*?)<\/tool_call>/i.exec(String(text || ''));
            if (m) parsed = OG.parse(m[1]);
        }
        if (!parsed.ok) {
            return {
                ok: false, calls: [], reply: split.answer, think: split.think,
                repaired: false, errors: ['JSON tidak bisa dipulihkan: ' + (parsed.error || '?')], raw: null
            };
        }

        var value = parsed.value;
        var items = Array.isArray(value) ? value
            : (value && Array.isArray(value.calls)) ? value.calls
                : (value && Array.isArray(value.tool_calls)) ? value.tool_calls
                    : [value];

        var calls = [];
        items.forEach(function (item) {
            if (!item || typeof item !== 'object') { errors.push('item bukan objek'); return; }
            var fn = item.function && typeof item.function === 'object' ? item.function : item;
            var name = pick(fn, NAME_KEYS);
            if (!name) { errors.push('tool call tanpa nama'); return; }
            var args = pick(fn, ARG_KEYS);
            if (typeof args === 'string') { var ap = OG.parse(args); args = ap.ok ? ap.value : {}; }
            if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};

            var spec = findTool(tools, name);
            if (!spec) { errors.push('tool tidak dikenal: ' + name); return; }
            var coerced = spec.parameters ? OG.coerceArgs(args, spec.parameters) : { ok: true, args: args, errors: [] };
            if (!coerced.ok) {
                errors.push.apply(errors, coerced.errors);
                return;
            }
            calls.push({ name: spec.name, args: coerced.args, coerced: coerced.coerced, dropped: coerced.dropped });
        });

        var reply = value && typeof value === 'object' && typeof value.reply === 'string' ? value.reply : '';
        return {
            ok: calls.length > 0,
            calls: calls,
            reply: reply || (calls.length ? '' : split.answer.trim()),
            think: split.think,
            repaired: !!parsed.repaired,
            errors: errors,
            raw: value
        };
    }

    function findTool(tools, name) {
        var n = String(name || '').trim();
        var list = tools || [];
        for (var i = 0; i < list.length; i++) if (list[i].name === n) return list[i];
        var lower = n.toLowerCase().replace(/\s+/g, '.');
        for (var j = 0; j < list.length; j++) if (list[j].name.toLowerCase() === lower) return list[j];
        for (var k = 0; k < list.length; k++) {
            if (list[k].name.toLowerCase().split('.').pop() === lower) return list[k];
        }
        return null;
    }

    // ------------------------------------------------------------ eksekusi

    /**
     * Jalankan satu perintah dengan strategi berlapis.
     *
     * @param {object} p
     * @param {(req:{system:string, prompt:string, grammar?:string, max_tokens?:number, temperature?:number, stop?:string[]}) => Promise<{ok:boolean, text?:string, error?:string}>} p.generate
     * @param {string} p.prompt
     * @param {Array} p.tools
     * @param {'auto'|'native'|'forced'} [p.mode]
     * @param {'off'|'auto'|'always'} [p.thinking]
     * @param {number} [p.thinkBudget]
     * @param {object} [p.model] {name, template, arch, tools}
     * @param {number} [p.maxRetry]
     * @param {(text:string)=>Array} [p.nluFallback]
     * @param {(info:object)=>void} [p.onAttempt]
     */
    async function execute(p) {
        var params = p || {};
        var tools = params.tools || [];
        var cap = detectCapability(params.model || {});
        var requested = params.mode && params.mode !== 'auto' ? params.mode : cap.mode;
        var mode = requested;
        var TH = thinking();
        var LG = loops();

        var thinkMode = TH ? TH.resolveMode(params.thinking || 'off', params.prompt, { toolCount: tools.length }) : 'off';

        /* BH-83: anggaran pikir WAJIB dipotong ke sisa jendela token.
         * Ditemukan pada uji 4B: thinkBudget 192 dengan max_tokens 128 membuat
         * model menghabiskan seluruh jendela untuk <think> lalu terpotong
         * sebelum JSON — tool call kosong, retry, akhirnya NLU. Gejalanya
         * "model bodoh", padahal anggarannya yang mustahil. Sisa 80 token
         * cukup untuk satu objek {"name":…,"args":{…}}. */
        var maxTokens = Number(params.maxTokens) || 256;
        var wanted = Number(params.thinkBudget) || (TH ? TH.DEFAULT_BUDGET : 0);
        var RESERVE_FOR_JSON = 80;

        function budgetFor(attempt) {
            var b = attempt > 0 ? Math.min(wanted, Math.round(wanted / 2)) : wanted;
            return Math.max(24, Math.min(b, maxTokens - RESERVE_FOR_JSON));
        }

        var toolGrammar = mode === 'forced' ? grammarForTools(tools, { strictArgs: !!params.strictArgs }) : '';

        function grammarFor(attempt) {
            if (mode !== 'forced') return '';
            if (thinkMode === 'off' || !TH) return toolGrammar;
            return TH.grammar({ budget: budgetFor(attempt), tailGrammar: toolGrammar, required: true });
        }

        var baseSystem = mode === 'forced'
            ? buildForcedSystem(tools, { strict: false, maxTools: params.maxTools })
            : buildNativeSystem(tools, cap.format, { maxTools: params.maxTools });
        if (thinkMode !== 'off' && TH) baseSystem = TH.buildSystem(baseSystem, { mode: 'always', budget: budgetFor(0), json: true });

        var attempts = [];
        var lastGrammar = '';
        var maxRetry = params.maxRetry == null ? 2 : params.maxRetry;
        var lastText = '';
        var lastErrors = [];

        for (var attempt = 0; attempt <= maxRetry; attempt++) {
            var system = baseSystem;
            var grammar = grammarFor(attempt);
            lastGrammar = grammar;
            if (attempt > 0) {
                if (mode === 'forced') system = buildForcedSystem(tools, { strict: true, maxTools: params.maxTools });
                else system += '\nPERCOBAAN ULANG: keluarkan tool call dalam format yang benar, tanpa penjelasan.';
                if (thinkMode !== 'off' && TH) {
                    system = TH.buildSystem(system, { mode: 'always', budget: budgetFor(attempt), json: true }) +
                        '\nPercobaan sebelumnya kehabisan token di blok pikir: pikir MAKSIMAL 2 kalimat lalu tutup dengan </think>.';
                }
            }
            // Hook eksternal (Force Distill DeepSeek, js/ai/distill_engine.js).
            // Dipanggil setiap percobaan supaya retry bisa memakai template yang
            // lebih tegas; kalau hook error, prompt lama tetap dipakai.
            if (typeof params.systemHook === 'function') {
                try {
                    var hooked = params.systemHook(system, { attempt: attempt, mode: mode, thinkMode: thinkMode });
                    if (hooked && typeof hooked === 'string') system = hooked;
                } catch (e) { /* biarkan system apa adanya */ }
            }
            var body = { system: system, prompt: params.prompt, grammar: grammar || undefined, attempt: attempt, max_tokens: maxTokens };
            var out;
            try {
                out = await params.generate(body);
            } catch (e) {
                out = { ok: false, error: String(e && e.message || e) };
            }
            var text = (out && out.text) || '';
            lastText = text;
            var looped = false;
            if (text) {
                var det = LG ? LG.detect(text, {}) : null;
                if (det) {
                    looped = true;
                    // Jangan buang seluruh jawaban: ambil objek JSON pertama yang
                    // utuh, baru potong bila memang tidak ada JSON sama sekali.
                    var firstObj = guard().extract ? guard().extract(text) : null;
                    text = (firstObj || text.slice(0, det.at > 0 ? det.at : text.length)).trim();
                }
            }
            var parsedResult = parse(text, tools);
            var entry = {
                attempt: attempt,
                ok: parsedResult.ok,
                repaired: parsedResult.repaired,
                looped: looped,
                errors: parsedResult.errors,
                mode: mode
            };
            attempts.push(entry);
            if (params.onAttempt) params.onAttempt(entry);
            if (parsedResult.ok) {
                return {
                    ok: true, mode: mode, capability: cap, calls: parsedResult.calls,
                    reply: parsedResult.reply, think: parsedResult.think,
                    repaired: parsedResult.repaired, attempts: attempts, grammar: lastGrammar,
                    lastText: text
                };
            }
            lastErrors = parsedResult.errors;
        }

        // Level terakhir: NLU bawaan.
        if (typeof params.nluFallback === 'function') {
            var nlu = [];
            try { nlu = params.nluFallback(params.prompt) || []; } catch (e) { nlu = []; }
            attempts.push({ attempt: attempts.length, ok: nlu.length > 0, nlu: true, errors: lastErrors });
            if (nlu.length) {
                return {
                    ok: true, mode: 'nlu', capability: cap, calls: nlu,
                    reply: '', think: '', repaired: false, attempts: attempts, grammar: grammar
                };
            }
        }
        return {
            ok: false, mode: mode, capability: cap, calls: [], reply: '',
            think: '', repaired: false, attempts: attempts, grammar: lastGrammar,
            error: lastErrors.join('; ') || 'model tidak menghasilkan tool call',
            lastText: lastText
        };
    }

    // ------------------------------------------------------------- utilitas

    /** Ubah daftar tool MCP (listTools) menjadi skema yang dipakai engine ini. */
    function fromMcp(list) {
        return (list || []).map(function (t) {
            return {
                name: t.name,
                description: t.description || '',
                parameters: t.inputSchema || t.parameters || { type: 'object', properties: {} }
            };
        });
    }

    /** Keluarga tool call native yang didukung — untuk panel Pengaturan. */
    function nativeFormats() {
        return NATIVE.map(function (n) { return { family: n.family, format: n.format }; });
    }

    var api = {
        detectCapability: detectCapability,
        grammarForTools: grammarForTools,
        jsonGrammar: jsonGrammar,
        buildForcedSystem: buildForcedSystem,
        buildNativeSystem: buildNativeSystem,
        parse: parse,
        findTool: findTool,
        execute: execute,
        fromMcp: fromMcp,
        nativeFormats: nativeFormats
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfToolCall = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
