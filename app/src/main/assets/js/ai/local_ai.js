/* ===== VTuber Forge — js/ai/local_ai.js =====
 * Otak AI lokal untuk chat editor. Tiga tingkat, dipakai berurutan:
 *
 *  1. LLM di perangkat bila tersedia (window.ai / Prompt API Chrome, atau
 *     jembatan native VtfNativeBridge.localLlm). Tidak ada jaringan.
 *  2. NLU bawaan (di bawah): parser niat bahasa Indonesia + Inggris yang
 *     memetakan kalimat ke tool MCP, lalu mengeksekusinya.
 *  3. Fallback bantuan.
 *
 * Semua eksekusi tetap lewat MCP (js/ai/mcp.js), jadi AI tidak pernah
 * menyentuh engine secara langsung — pola yang sama dengan MCP host biasa.
 */
(function () {
    'use strict';

    var NUMWORD = {
        satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9, sepuluh: 10,
        one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
    };

    var COLORS = {
        merah: '#e04b5a', red: '#e04b5a', biru: '#4b7be0', blue: '#4b7be0',
        hijau: '#3fbf7f', green: '#3fbf7f', kuning: '#e8c15a', yellow: '#e8c15a',
        ungu: '#8c73d9', purple: '#8c73d9', violet: '#8c73d9', pink: '#e87ab0',
        oranye: '#e88a3c', orange: '#e88a3c', hitam: '#1b1e26', black: '#1b1e26',
        putih: '#f0f3fa', white: '#f0f3fa', abu: '#9aa3b5', gray: '#9aa3b5', grey: '#9aa3b5'
    };

    var TYPES = [
        [/kubus|kotak|box|cube/, 'box'],
        [/bola|sphere|bulat/, 'sphere'],
        [/kapsul|capsule/, 'capsule'],
        [/silinder|tabung|cylinder/, 'cylinder'],
        [/bidang|plane|dasar|lantai|floor/, 'plane'],
        [/tulang|bone/, 'bone'],
        [/kepala|head/, 'head'],
        [/badan|tubuh|body/, 'body'],
        [/mata|eye/, 'eye'],
        [/rambut|hair/, 'hair']
    ];

    function pickType(s) {
        for (var i = 0; i < TYPES.length; i++) if (TYPES[i][0].test(s)) return TYPES[i][1];
        return null;
    }

    function numFrom(s, dflt) {
        var m = /(-?\d+(?:[.,]\d+)?)/.exec(s);
        if (m) return Number(m[1].replace(',', '.'));
        var w = /\b(satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(s);
        if (w) return NUMWORD[w[1].toLowerCase()];
        return dflt;
    }

    function pickColor(s) {
        var hex = /#?([0-9a-f]{6})\b/i.exec(s);
        if (hex) return '#' + hex[1];
        for (var k in COLORS) {
            if (new RegExp('\\b' + k + '\\b').test(s)) return COLORS[k];
        }
        return null;
    }

    function pickName(s) {
        // Nama objek setelah kata "nama" atau di dalam tanda kutip.
        var q = /["“']([^"”']{2,32})["”']/.exec(s);
        if (q) return q[1];
        var n = /nama(?:nya)?\s+([\w\- ]{2,32})/i.exec(s);
        if (n) return n[1].trim();
        return null;
    }

    // ------------------------------------------------------------ NLU plan

    /**
     * NLU legacy (cadangan). Dipakai hanya bila Skill Registry tidak yakin,
     * misalnya sapaan, bantuan panjang, dan perintah gabungan khusus.
     * @param {string} raw
     * @returns {Array<{name:string,args:object}>}
     */
    function legacyPlan(raw) {
        var s = ' ' + String(raw || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
        var calls = [];
        var t = pickType(s);
        var count = Math.max(1, Math.min(12, numFrom(s, 1)));
        var color = pickColor(s);
        var name = pickName(s);

        // Bantuan / sosial
        if (/^(halo|hai|hi|hey|pagi|siang|malam|assalam)/.test(s.trim()) && s.length < 30) {
            return [{ name: '__reply', args: { text: 'Hai! Saya asisten lokal VTuber Forge. Saya bisa membuat objek, mengubah warna, mengatur ekspresi, memindai morph, sampai mengekspor berkas. Coba tulis "buat avatar dasar" atau tekan chip di bawah.' } }];
        }
        if (/^(terima kasih|makasih|thanks|thx)/.test(s.trim())) {
            return [{ name: '__reply', args: { text: 'Siap. Kalau butuh langkah berikutnya, tinggal bilang.' } }];
        }
        // Command Palette & pengaturan AI: dicek sebelum cabang "perintah" umum,
        // supaya "Buka menu perintah" tidak jatuh ke teks bantuan.
        if (/(buka|tampilkan|open|show|munculkan).{0,18}(menu perintah|command palette|palette|menu command)/.test(s)) {
            var qp = /(?:cari|filter|untuk|buat)\s+([a-z0-9. _-]{2,28})$/.exec(s.trim());
            calls.push({ name: 'palette.run', args: qp ? { query: qp[1].trim() } : {} });
            return calls;
        }
        if (/(buka|tampilkan|open).{0,18}(pengaturan ai|ai lokal|model ai|local ai)/.test(s)) {
            calls.push({ name: 'ai.models', args: {} });
            return calls;
        }
        if (/(jalankan|eksekusi|run).{0,14}(aksi|perintah|command)\s+([a-z0-9. _-]{2,28})/.test(s)) {
            var qr = /(?:aksi|perintah|command)\s+([a-z0-9. _-]{2,28})/.exec(s);
            calls.push({ name: 'palette.run', args: { query: qr ? qr[1].trim() : '', execute: true } });
            return calls;
        }

        if (/\b(bantuan|help|apa yang bisa|bisa apa|perintah)\b/.test(s)) {
            return [{ name: '__reply', args: { text: [
                'Contoh perintah yang dikenali:',
                '• buat avatar dasar',
                '• tambah 3 box berwarna merah',
                '• warnai bola jadi biru',
                '• perbesar 1.5 lalu geser ke atas',
                '• ekspresi senang',
                '• pindai morph · buat shape wajah',
                '• ekspor obj · simpan scene · screenshot',
                '• buka menu perintah · buka pengaturan AI',
                '• cek kesehatan proyek',
                '• mode vertex · haluskan mesh · pisah material'
            ].join('\n') } }];
        }

        // ---- Avatar
        if (/(avatar|karakter)/.test(s) && /(buat|bikin|tambah|create|new)/.test(s)) {
            calls.push({ name: 'avatar.create', args: {} });
            return calls;
        }

        // ---- Ekspresi
        var exprMap = [
            [/senang|bahagia|happy|smile|tersenyum/, 'happy'],
            [/marah|kesal|angry/, 'angry'],
            [/sedih|sad|menangis/, 'sad'],
            [/kaget|terkejut|surprise|shock/, 'surprised'],
            [/kedip|blink|wink/, 'blink'],
            [/netral|neutral|diam|reset wajah/, 'neutral']
        ];
        if (/(ekspresi|expression|muka|wajah|expression)/.test(s)) {
            for (var i = 0; i < exprMap.length; i++) {
                if (exprMap[i][0].test(s)) { calls.push({ name: 'avatar.expression', args: { preset: exprMap[i][1] } }); return calls; }
            }
        }

        // ---- Morph
        if (/pindai|scan/.test(s) && /morph|blend|shape/.test(s)) { calls.push({ name: 'morph.scan', args: {} }); return calls; }
        if (/shape wajah|bentuk wajah|face shape/.test(s)) { calls.push({ name: 'morph.face_shapes', args: {} }); return calls; }
        if (/bekukan|bake|ekstrak/.test(s) && /morph|shape/.test(s)) { calls.push({ name: 'morph.bake', args: {} }); return calls; }

        // ---- Animasi
        if (/spin|putar terus|auto.?spin/.test(s)) { calls.push({ name: 'anim.procedural', args: { kind: 'spin', on: !/matikan|stop|off/.test(s) } }); return calls; }
        if (/pulse|denyut/.test(s)) { calls.push({ name: 'anim.procedural', args: { kind: 'pulse', on: !/matikan|stop|off/.test(s) } }); return calls; }
        if (/wobble|goyang/.test(s)) { calls.push({ name: 'anim.procedural', args: { kind: 'wobble', on: !/matikan|stop|off/.test(s) } }); return calls; }
        if (/^(play|putar clip|mainkan animasi)/.test(s.trim())) { calls.push({ name: 'anim.clip', args: { action: 'play' } }); return calls; }
        if (/jeda|pause/.test(s)) { calls.push({ name: 'anim.clip', args: { action: 'pause' } }); return calls; }
        if (/hentikan|stop animasi/.test(s)) { calls.push({ name: 'anim.clip', args: { action: 'stop' } }); return calls; }

        // ---- Scene / objek
        if (/hapus|delete|buang|hilangkan/.test(s)) { calls.push({ name: 'scene.delete', args: name ? { name: name } : {} }); return calls; }
        if (/duplikat|duplicate|kopi|clone/.test(s)) { calls.push({ name: 'scene.duplicate', args: {} }); return calls; }
        if (/(pilih|select|pilih objek)/.test(s) && name) { calls.push({ name: 'scene.select', args: { name: name } }); return calls; }
        if (/(isi scene|daftar objek|list object|apa saja|scene apa)/.test(s)) { calls.push({ name: 'scene.list', args: {} }); return calls; }
        if (/(bersihkan|kosongkan|scene baru|new scene)/.test(s)) { calls.push({ name: 'scene.clear', args: { confirm: true } }); return calls; }

        if (t && /(buat|bikin|tambah|tambahkan|create|add|spawn)/.test(s)) {
            for (var c = 0; c < count; c++) calls.push({ name: 'scene.create', args: { type: t, name: name || undefined } });
            if (color) calls.push({ name: 'material.set', args: { color: color } });
            return calls;
        }

        // ---- Material
        if (/(warna|warnai|cat|color|material)/.test(s)) {
            if (color) { calls.push({ name: 'material.set', args: { color: color } }); return calls; }
            var g = /gloss\s*(\d+(?:[.,]\d+)?)/.exec(s);
            if (g) { calls.push({ name: 'material.set', args: { gloss: Number(g[1].replace(',', '.')) } }); return calls; }
        }

        // ---- Transform
        if (/(perbesar|besarkan|skala|scale|perkecil)/.test(s)) {
            var k = numFrom(s, 1.25);
            if (/perkecil|kecilkan|shrink/.test(s) && k === 1.25) k = 0.8;
            calls.push({ name: 'transform.set', args: { scale: k } });
            return calls;
        }
        if (/(naik|ke atas|up)\b/.test(s) && /(geser|pindah|move|angkat)/.test(s)) { calls.push({ name: 'transform.nudge', args: { dy: Math.abs(numFrom(s, 0.5)) } }); return calls; }
        if (/(turun|ke bawah|down)\b/.test(s) && /(geser|pindah|move)/.test(s)) { calls.push({ name: 'transform.nudge', args: { dy: -Math.abs(numFrom(s, 0.5)) } }); return calls; }
        if (/(kanan|right)\b/.test(s) && /(geser|pindah|move)/.test(s)) { calls.push({ name: 'transform.nudge', args: { dx: Math.abs(numFrom(s, 0.5)) } }); return calls; }
        if (/(kiri|left)\b/.test(s) && /(geser|pindah|move)/.test(s)) { calls.push({ name: 'transform.nudge', args: { dx: -Math.abs(numFrom(s, 0.5)) } }); return calls; }
        if (/rotasi|putar|rotate/.test(s)) {
            var deg = numFrom(s, 45);
            calls.push({ name: 'transform.set', args: { ry: deg } });
            return calls;
        }
        if (/reset (posisi|transform)|kembalikan posisi/.test(s)) { calls.push({ name: 'transform.reset', args: {} }); return calls; }

        // ---- Kamera
        if (/fokus|focus|zoom|dekati/.test(s)) { calls.push({ name: 'camera.focus', args: {} }); return calls; }

        // ---- Edit
        if (/mode (vertex|titik)/.test(s)) { calls.push({ name: 'edit.mode', args: { mode: 'vertex' } }); return calls; }
        if (/mode (bone|tulang)/.test(s)) { calls.push({ name: 'edit.mode', args: { mode: 'bone' } }); return calls; }
        if (/mode (object|objek)/.test(s)) { calls.push({ name: 'edit.mode', args: { mode: 'object' } }); return calls; }
        if (/halus|smooth/.test(s)) { calls.push({ name: 'edit.smooth', args: {} }); return calls; }
        if (/pisah|split/.test(s)) { calls.push({ name: 'edit.split', args: { by: /material|warna/.test(s) ? 'material' : 'connected' } }); return calls; }

        // ---- Export / simpan
        if (/ekspor|export/.test(s)) {
            if (/obj/.test(s)) { calls.push({ name: 'export.obj', args: {} }); return calls; }
            if (/png|screenshot|gambar/.test(s)) { calls.push({ name: 'export.png', args: {} }); return calls; }
            calls.push({ name: 'export.glb', args: {} }); return calls;
        }
        if (/screenshot|tangkapan layar|snapshot/.test(s)) { calls.push({ name: 'export.png', args: {} }); return calls; }
        if (/simpan|save/.test(s)) { calls.push({ name: 'scene.save', args: {} }); return calls; }
        if (/undo|batalkan/.test(s)) { calls.push({ name: 'history.undo', args: {} }); return calls; }
        if (/redo|ulangi/.test(s)) { calls.push({ name: 'history.redo', args: {} }); return calls; }

        // ---- Diagnostik
        if (/kesehatan|health|diagnos|cek proyek|laporan/.test(s)) { calls.push({ name: 'project.health', args: {} }); return calls; }

        return [];
    }

    /**
     * Jalur utama: Skill Registry (js/ai/llm_skills.js). Registry memberi
     * argumen terstruktur + satu skill per niat, sehingga lebih tahan variasi
     * kalimat dibanding regex legacy. Legacy tetap dipakai untuk sapaan,
     * bantuan, dan perintah yang memang tidak punya skill.
     */
    function plan(raw) {
        var text = String(raw || '');
        if (window.VtfSkills && typeof window.VtfSkills.plan === 'function') {
            try {
                var calls = window.VtfSkills.plan(text);
                if (calls && calls.length) return calls;
            } catch (e) { /* jatuh ke legacy */ }
        }
        return legacyPlan(text);
    }

    // ------------------------------------------------------------ executor

    async function runPlan(calls, onStep) {
        var out = [];
        for (var i = 0; i < calls.length; i++) {
            var c = calls[i];
            if (c.name === '__reply') {
                out.push({ name: null, text: c.args.text });
                continue;
            }
            if (c.name === '__skill' && window.VtfSkills) {
                var sr = await window.VtfSkills.run(c.args.id, c.args.args || {}, {});
                out.push({ name: c.args.id, args: c.args.args, text: sr.text, error: !sr.ok });
                if (typeof onStep === 'function') onStep({ name: c.args.id, text: sr.text, error: !sr.ok });
                continue;
            }
            var res;
            try {
                res = await window.VtfMcp.callTool(c.name, c.args || {});
            } catch (err) {
                res = { isError: true, content: [{ type: 'text', text: 'Error: ' + err.message }] };
            }
            var text = (res && res.content && res.content[0] && res.content[0].text) || '';
            out.push({ name: c.name, args: c.args, text: text, error: !!(res && res.isError) });
            if (typeof onStep === 'function') onStep({ name: c.name, text: text, error: !!(res && res.isError) });
        }
        return out;
    }

    // --------------------------------------------------------- LLM providers

    function detectProvider() {
        if (window.ai && window.ai.languageModel && typeof window.ai.languageModel.capabilities === 'function') {
            return 'browser-llm';
        }
        if (window.VtfLlm && typeof window.VtfLlm.generate === 'function' && window.VtfLlm.available()) {
            return 'native-llm';
        }
        if (window.VtfNativeBridge && typeof window.VtfNativeBridge.localLlm === 'function') {
            return 'native-llm';
        }
        return 'nlu';
    }

    /* BH-77: deteksi provider TIDAK boleh dibekukan saat skrip dimuat.
     * `local_ai.js` dimuat sebelum `ui/ai_models_ui.js` (yang membuat
     * `window.VtfLlm`), jadi nilai yang dihitung sekali di sini selalu 'nlu'.
     * Akibatnya model .gguf yang sudah dimuat tidak pernah dipanggil dari chat:
     * tidak ada tool call LLM, tidak ada blok <think>, dan panel "Proses
     * berpikir" mustahil muncul — persis keluhan "Thinking UI belum terlihat".
     * Sekarang hasil deteksi di-cache hanya bila sudah pasti, dan diulang
     * setiap kali masih 'nlu'. */
    var providerCache = null;

    function provider() {
        if (providerCache && providerCache !== 'nlu') return providerCache;
        providerCache = detectProvider();
        return providerCache;
    }

    // Prompt untuk provider LLM: minta keluaran JSON tool-call (format MCP).
    // Sejak 2.1.1 prompt ini hanya dipakai sebagai cadangan; jalur utama
    // memakai ToolCallEngine yang menyuntikkan skema + GBNF grammar.
    /** Bahasa jawaban dari preferensi AI (id | en). Default Indonesia. */
    function answerLanguage() {
        var prefs = guardPrefs();
        return prefs && prefs.lang === 'en' ? 'en' : 'id';
    }

    function languageRule() {
        return answerLanguage() === 'en'
            ? ' Reply in English, short and direct; keep tool names unchanged.'
            : ' Bahasa balasan: Indonesia singkat.';
    }

    function systemPrompt() {
        var names = (window.VtfMcp ? window.VtfMcp.listTools() : []).map(function (t) { return t.name; }).join(', ');
        var skillBlock = (window.VtfSkills && window.VtfSkills.promptBlock)
            ? '\n' + window.VtfSkills.promptBlock(24)
            : '';
        return 'Kamu asisten editor avatar offline. Balas HANYA JSON: {"reply":"...","calls":[{"name":"tool","args":{}}]}. ' +
            'Tool yang tersedia: ' + names + '.' + skillBlock +
            ' Jangan mengarang tool.' + languageRule();
    }

    // ------------------------------------------------------------ guardrails

    var breaker = (window.VtfEscalation && window.VtfEscalation.CircuitBreaker)
        ? new window.VtfEscalation.CircuitBreaker({ threshold: 3, cooldownMs: 60000 })
        : null;

    function guardPrefs() {
        if (window.VtfAiModels && typeof window.VtfAiModels.guard === 'function') {
            return window.VtfAiModels.guard();
        }
        return { strict: true, toolMode: 'auto', thinking: 'auto', thinkBudget: 192, maxRetry: 2, repeat: 1.12 };
    }

    function perfPrefs() {
        if (window.VtfAiModels && typeof window.VtfAiModels.perf === 'function') {
            return window.VtfAiModels.perf();
        }
        return { flash_attn: true, kv: 'q8_0' };
    }

    function toolsForAi() {
        if (!window.VtfMcp || !window.VtfMcp.listTools || !window.VtfToolCall) return [];
        try { return window.VtfToolCall.fromMcp(window.VtfMcp.listTools()); } catch (e) { return []; }
    }

    /** Satu pintu generasi: selalu lewat VtfLlm (native) atau API browser. */
    /**
     * System prompt untuk jalur PROSA (jawaban naratif / analisis gambar).
     * Tidak memakai template Distill: itu untuk tool call.
     */
    function proseSystem(text, extra) {
        var base = extra || '';
        var R = window.VtfReasoning;
        var F = window.VtfFiction;
        if (R && typeof R.shouldUse === 'function' && R.shouldUse(text, {})) {
            base = R.applySystem(base, {
                mode: 'r1',
                lang: R.language(),
                maxTokens: R.effectiveBudget(768)
            });
        }
        if (F && typeof F.shouldUse === 'function' && F.shouldUse(text, {})) {
            base = F.applySystem(base, { mode: F.mode(), lang: F.language() });
        }
        return base;
    }

    async function generate(req) {
        var prefs = guardPrefs();
        var perf = perfPrefs();
        // Tingkat upaya menyumbang temperature/anggaran token/sampler. Nilai
        // eksplisit dari pemanggil tetap menang supaya jalur khusus (mis.
        // "kumpulkan trace") tidak berubah diam-diam.
        var eff = (window.VtfEffort && typeof window.VtfEffort.params === 'function')
            ? window.VtfEffort.params() : null;
        var prompt = req.system ? (req.system + '\n\n' + req.prompt) : req.prompt;
        try {
            if (provider() === 'native-llm' && window.VtfLlm && window.VtfLlm.available()) {
                var r = await window.VtfLlm.generate(prompt, {
                    max_tokens: req.max_tokens || (eff ? eff.maxTokens : 256),
                    temperature: req.temperature == null ? (eff ? eff.temp : 0.4) : req.temperature,
                    repeat_penalty: prefs.repeat || (eff ? eff.repeat : 1.12),
                    top_p: req.top_p == null && eff ? eff.topP : req.top_p,
                    top_k: req.top_k == null && eff ? eff.topK : req.top_k,
                    min_p: req.min_p == null && eff ? eff.minP : req.min_p,
                    grammar: req.grammar,
                    stop: req.stop,
                    flash_attn: perf.flash_attn,
                    type_k: perf.kv,
                    type_v: perf.kv
                });
                if (r && r.ok === false && window.VtfCrash) {
                    // Kegagalan native bukan exception, jadi harus dicatat
                    // manual — kalau tidak, "model siap tapi chat mati" tidak
                    // meninggalkan jejak apa pun.
                    window.VtfCrash.noteNative('generate', r);
                }
                return { ok: !!(r && r.ok), text: (r && r.text) || '', error: r && r.error, tokens: r && r.tokens };
            }
            if (provider() === 'browser-llm') {
                try {
                    var cap = await window.ai.languageModel.capabilities();
                    if (cap && cap.available !== 'no') {
                        var session = await window.ai.languageModel.create({ systemPrompt: req.system || '' });
                        var text = await session.prompt(req.prompt);
                        return { ok: true, text: String(text || '') };
                    }
                } catch (e) {
                    return { ok: false, error: String(e && e.message || e) };
                }
            }
            return { ok: false, error: 'tidak ada backend LLM' };
        } catch (e) {
            // Jembatan native melempar (WebView mati, JNI error, OOM saat
            // menyusun JSON besar): jangan biarkan naik ke UI.
            if (window.VtfCrash) window.VtfCrash.note('note', 'generate: ' + (e.message || e));
            return { ok: false, error: String(e && e.message || e) };
        }
    }

    /**
     * Jalur utama LLM: ToolCallEngine (native/forced + grammar + retry) →
     * ThinkingEngine (opsional) → Guardrails (repair, loop, breaker).
     * @returns {Promise<{calls:Array, reply:string, think:string, meta:object}|null>}
     */
    async function askLlm(text, opts) {
        if (!window.VtfToolCall) return null;
        if (breaker && breaker.isOpen()) return null;

        var prefs = guardPrefs();
        var tools = toolsForAi();
        var modelInfo = { name: currentModelName(), tools: undefined };
        var distill = window.VtfDistill || null;
        var reasoning = window.VtfReasoning || null;
        var fiction = window.VtfFiction || null;
        var distillUsed = false;
        var distillFellBack = false;
        var reasoningUsed = false;

        // Force Distill: sisipkan template pola DeepSeek ke system prompt.
        // Mode off → hook tetap ada tapi tidak mengubah apa pun, kecuali
        // retry (fallback) diizinkan dan percobaan sebelumnya gagal.
        // Sesudahnya: Force Reasoning (R1) lalu Mode Fiksi — urutan ini
        // penting, karena Reason mengatur bentuk blok pikir dan Fiksi hanya
        // mengatur suara jawaban.
        function systemHook(system, info) {
            var out = system;
            if (distill) {
                var use = distill.shouldUse(text, { failed: info.attempt > 0 });
                if (use) {
                    distillUsed = true;
                    if (info.attempt > 0 && distill.mode() === 'off') distillFellBack = true;
                    out = distill.applySystem(out, {
                        mode: distill.mode() === 'off' ? 'light' : distill.mode(),
                        lang: distill.language(),
                        withSeeds: distill.withSeeds({ mode: distill.mode() })
                    });
                }
            }
            if (reasoning && reasoning.shouldUse(text, { nluOnly: false })) {
                reasoningUsed = true;
                out = reasoning.applySystem(out, {
                    mode: 'r1',
                    lang: reasoning.language(),
                    maxTokens: reasoning.effectiveBudget(prefs.thinkBudget ? Math.max(256, prefs.thinkBudget * 4) : 1024)
                });
            }
            // Mode fiksi diletakkan PALING AKHIR supaya tidak menimpa aturan
            // JSON/guardrail di atasnya. Template-nya sendiri menyatakan bahwa
            // struktur tool call tetap dipatuhi persis.
            if (fiction && fiction.shouldUse(text, {})) {
                out = fiction.applySystem(out, { mode: fiction.mode(), lang: fiction.language() });
            }
            return out;
        }

        var res = await window.VtfToolCall.execute({
            prompt: text,
            tools: tools,
            mode: prefs.toolMode || 'auto',
            thinking: prefs.thinking || 'off',
            thinkBudget: prefs.thinkBudget,
            // BH-83: satu sumber angka untuk jendela token. ToolCallEngine
            // memotong anggaran pikir ke sisa jendela ini, dan `generate`
            // memakainya apa adanya — dulu keduanya bisa berbeda sehingga
            // model menghabiskan seluruh token di <think> lalu terpotong.
            maxTokens: 256,
            maxRetry: prefs.strict ? (prefs.maxRetry == null ? 2 : prefs.maxRetry) : 0,
            model: modelInfo,
            generate: generate,
            systemHook: systemHook,
            nluFallback: function (t) { return plan(t); }
        });

        if (res && res.ok) {
            if (breaker) breaker.recordSuccess();
            return {
                calls: res.calls || [],
                reply: res.reply || '',
                think: res.think || '',
                meta: {
                    mode: res.mode,
                    attempts: (res.attempts || []).length,
                    repaired: res.repaired,
                    thinkMode: prefs.thinking,
                    level: res.mode === 'nlu' ? 'NLU' : 'LLM',
                    distill: distillUsed ? distill.mode() : 'off',
                    distillFallback: distillFellBack,
                    reasoning: reasoningUsed ? 'r1' : 'off',
                    fiction: (fiction && fiction.mode && fiction.mode() !== 'off') ? fiction.mode() : 'off'
                }
            };
        }
        if (breaker) {
            var opened = breaker.recordFailure(res && res.error);
            if (opened) {
                if (window.VtfMotion && window.VtfMotion.toast) {
                    window.VtfMotion.toast('AI Lokal sibuk, pakai NLU');
                }
            }
        }
        return null;
    }

    /**
     * Forced Vision: pertanyaan + metrik gambar (bukan piksel) dikirim ke model.
     * Dipakai chat popup saat pengguna mengirim gambar.
     * @param {string} question
     * @param {object} features hasil VtfVision.analyze
     * @param {object} [opts]
     */
    async function chatWithImage(question, features, opts) {
        var o = opts || {};
        var steps = [];
        var V = window.VtfVision;
        if (!V) return { reply: '⚠ Modul vision belum dimuat.', steps: [], vision: null };
        var mode = 'forced';
        try {
            if (window.VtfVisionUpload) mode = window.VtfVisionUpload.effectiveMode();
        } catch (e) {}
        var vres = { mode: mode, features: features, reply: '', skill: null };

        // Model multimodal: serahkan ke lapisan native kalau tersedia.
        if (mode === 'native' && typeof window.VtfNativeVision === 'function') {
            try {
                var nv = await window.VtfNativeVision({ image: features, question: question });
                if (nv && nv.reply) {
                    return { reply: String(nv.reply), steps: steps, vision: { mode: 'native', features: features } };
                }
            } catch (e) { /* jatuh ke forced */ }
            mode = 'forced';
            vres.mode = 'forced';
        }

        var skillsBlock = (window.VtfSkills && window.VtfSkills.promptBlock) ? window.VtfSkills.promptBlock(12) : '';
        var prompt = V.buildPrompt(question, features, null, skillsBlock);

        if (provider() === 'nlu' || !window.VtfLlm || !window.VtfLlm.available()) {
            // Tanpa model: laporkan metrik apa adanya (jujur, bukan mengarang).
            var desc = V.describe(features, null);
            return {
                reply: 'Saya belum memuat model .gguf, jadi saya laporkan hasil ukur kanvas:\n\n' + desc +
                    '\n\nImpor model di Pengaturan → AI Lokal untuk analisis bahasa alami.',
                steps: steps,
                vision: vres
            };
        }

        // Jalur PROSA (analisis gambar): di sini R1 dan Mode Fiksi benar-benar
        // dipakai — beda dari jalur tool call yang sudah punya template sendiri.
        var gen = await generate({
            system: proseSystem(question),
            prompt: prompt,
            max_tokens: 256,
            temperature: 0.3
        });
        if (!gen || !gen.ok) {
            return {
                reply: '⚠ Model gagal menjawab (' + ((gen && gen.error) || 'tidak diketahui') + ').\n\n' + V.describe(features, null),
                steps: steps,
                vision: vres
            };
        }
        var parsed = V.parseReply(gen.text);
        vres.reply = parsed.reply;
        vres.skill = parsed.skill;
        var reply = parsed.reply || 'Gambar sudah dianalisis.';
        if (parsed.skill) {
            try {
                var out = await window.VtfMcp.callTool(parsed.skill, parsed.args || {});
                var txt = (out && out.content && out.content[0] && out.content[0].text) || '';
                steps.push({ name: parsed.skill, text: txt, error: !!(out && out.isError) });
                reply += '\n\n✓ ' + txt;
            } catch (e) {
                steps.push({ name: parsed.skill, text: String(e.message || e), error: true });
            }
        }
        return { reply: reply, steps: steps, vision: vres };
    }

    function currentModelName() {
        try {
            if (window.VtfAiModels && typeof window.VtfAiModels.modelName === 'function') {
                return window.VtfAiModels.modelName() || '';
            }
        } catch (e) { /* diabaikan */ }
        return '';
    }

    // ------------------------------------------------------------------ chat

    var history = [];

    /**
     * Titik masuk chat. Mengembalikan { reply, steps }.
     * @param {string} text
     * @param {(step:object)=>void} onStep dipanggil untuk tiap tool selesai
     */
    async function chatInner(text, onStep, opts) {
        var clean = String(text || '').trim();
        if (!clean) return { reply: 'Tulis perintah dulu, misalnya "buat avatar dasar".', steps: [] };
        history.push({ role: 'user', text: clean });

        // 0) Gambar dilampirkan → jalur vision (tidak menebak tool dulu).
        if (opts && opts.image) {
            var vr = await chatWithImage(clean, opts.image, opts);
            (vr.steps || []).forEach(function (s) { if (onStep) onStep(s); });
            history.push({ role: 'assistant', text: vr.reply });
            return { reply: vr.reply, steps: vr.steps || [], think: '', thinkMeta: null, vision: vr.vision };
        }

        var steps = [];
        var replyText = '';
        var think = '', thinkMeta = null;

        // 1) LLM (bila ada) untuk niat yang tidak dikenali NLU dengan yakin.
        // BH-78: mode berpikir "always" juga harus memaksa jalur LLM. Tanpa
        // ini, pengguna yang sudah menekan tombol Think → Always tetap melihat
        // jawaban NLU tanpa panel "Proses berpikir", karena kalimat pendek
        // seperti "buat avatar dasar" tidak pernah sampai ke model.
        var llm = null;
        if (provider() !== 'nlu') {
            var nluGuess = plan(clean);
            var looksComplex = clean.split(/\s+/).length > 7 && nluGuess.length === 0;
            var prefsNow = guardPrefs();
            var wantsThink = String(prefsNow.thinking || '').toLowerCase() === 'always';
            if (looksComplex || wantsThink || prefsNow.toolMode === 'forced') llm = await askLlm(clean);
        }

        if (llm && llm.calls && llm.calls.length) {
            replyText = llm.reply || '';
            think = llm.think || '';
            thinkMeta = llm.meta || null;
            var res = await runPlan(llm.calls.map(function (c) { return { name: c.name, args: c.args || {}, fromLlm: true }; }), function (s) {
                steps.push(s); if (onStep) onStep(s);
            });
            if (!replyText) replyText = summarize(res);
        } else if (llm && llm.reply && !llm.calls.length) {
            replyText = llm.reply;
            think = llm.think || '';
            thinkMeta = llm.meta || null;
        } else {
            // 2) NLU bawaan
            var segments = clean.split(/\s*(?:,|;|\blalu\b|\bkemudian\b|\bthen\b|\bdan juga\b)\s*/i).filter(Boolean);
            var allCalls = [];
            segments.forEach(function (seg) { allCalls = allCalls.concat(plan(seg)); });
            if (!allCalls.length) allCalls = plan(clean);

            if (!allCalls.length) {
                replyText = 'Saya belum mengenali perintah itu. Coba: "buat avatar dasar", "tambah box merah", "ekspresi senang", atau ketik "bantuan".';
            } else {
                var out = await runPlan(allCalls, function (s) { steps.push(s); if (onStep) onStep(s); });
                replyText = summarize(out);
            }
        }

        history.push({ role: 'assistant', text: replyText });
        return { reply: replyText, steps: steps, think: think, thinkMeta: thinkMeta };
    }

    /**
     * Pintu masuk chat yang TIDAK PERNAH melempar.
     *
     * `chatInner` memanggil LLM native, tool, dan (untuk lampiran gambar)
     * seluruh pipeline vision→3D. Salah satu dari itu bisa gagal dengan cara
     * yang tidak terduga: JNI melempar, model kehabisan RAM, JSON native
     * terpotong. Dulu exception itu naik ke handler tombol kirim dan berakhir
     * sebagai "chat mati" — pengguna melihat jawaban tidak pernah datang.
     * Sekarang kegagalan menjadi pesan yang bisa dibaca, dan jejaknya masuk
     * ke panel Diagnostik.
     */
    async function chat(text, onStep, opts) {
        try {
            return await chatInner(text, onStep, opts);
        } catch (e) {
            var msg = (e && e.message) ? e.message : String(e);
            if (window.VtfCrash) window.VtfCrash.note('note', 'chat: ' + msg, cleanLabel(text));
            return {
                reply: '⚠ Perintah gagal dijalankan: ' + msg +
                    '\nJika ini terjadi setelah model dimuat, lepas model lalu muat ulang. ' +
                    'Buka Diagnostik (Ctrl/⌘+Shift+E) untuk menyalin jejak galat.',
                steps: [],
                think: '',
                thinkMeta: null,
                error: true
            };
        }
    }

    /** Potongan teks pendek untuk konteks log (tanpa isi prompt panjang). */
    function cleanLabel(text) {
        var s = String(text || '').replace(/\s+/g, ' ').trim();
        return s.length > 60 ? s.slice(0, 60) + '…' : s;
    }

    function summarize(out) {
        if (out.length === 1 && !out[0].error && out[0].name) return out[0].text;
        var lines = [];
        var okCount = 0, failCount = 0;
        out.forEach(function (o) {
            var label = o.name ? o.name.replace(/\./g, ' › ') : '';
            if (!o.name) { lines.push(o.text); return; }
            if (o.error) { failCount++; lines.push('⚠ ' + o.text); }
            else { okCount++; lines.push('✓ ' + o.text); }
        });
        if (out.length > 1) {
            var head = failCount
                ? okCount + ' aksi berhasil, ' + failCount + ' gagal'
                : okCount + ' aksi selesai';
            // Detail tiap aksi sudah tampil sebagai kartu tool; cukup ringkasannya,
            // kecuali yang gagal (perlu penjelasan).
            var warn = out.filter(function (o) { return o.error; }).map(function (o) { return '⚠ ' + o.text; });
            return head + (warn.length ? '\n' + warn.join('\n') : '');
        }
        return lines.join('\n');
    }

    window.VtfLocalAi = {
        chat: chat,
        chatWithImage: chatWithImage,
        plan: plan,
        provider: function () { return provider(); },
        providerLabel: function () {
            return provider() === 'browser-llm' ? 'LLM perangkat'
                : provider() === 'native-llm' ? 'LLM native'
                : 'NLU lokal';
        },
        history: function () { return history.slice(); },
        runPlan: runPlan,
        skills: function () { return window.VtfSkills ? window.VtfSkills.describe() : { count: 0 }; },
        // --- status guardrails untuk panel Pengaturan
        health: function () {
            return breaker
                ? {
                    failures: breaker.failures,
                    successes: breaker.successes,
                    failureRate: breaker.failureRate(),
                    open: breaker.isOpen(),
                    remainingMs: breaker.remainingMs(),
                    reason: breaker.reason
                }
                : { failures: 0, successes: 0, failureRate: 0, open: false, remainingMs: 0, reason: '' };
        },
        resetBreaker: function () { if (breaker) breaker.reset(); },
        askLlm: askLlm,
        answerLanguage: answerLanguage,
        clear: function () { history = []; }
    };

    console.log('[ai] engine lokal siap: ' + provider());
})();
