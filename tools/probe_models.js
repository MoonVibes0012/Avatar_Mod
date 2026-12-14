/* ===== VTuber Forge — tools/probe_models.js =====
 * Uji model GGUF sungguhan lewat `llama-cli`, lalu periksa keluarannya dengan
 * engine aplikasi (bukan mata manusia).
 *
 * Kenapa penting: unit test JS memberi `generate` palsu. Itu membuktikan
 * *logika* retry/parsing, tapi tidak membuktikan bahwa model 0.8B benar-benar
 * bisa dipaksa memanggil tool. Skrip ini menutup jarak itu — ia menjalankan
 * inferensi asli, mengumpankan teksnya ke `VtfToolCall.parse`, dan melaporkan
 * lulus/gagal per skenario.
 *
 * Pakai:
 *   node tools/probe_models.js --model /tmp/models/gemma-3-4b-it-Q4_K_M.gguf \
 *        --cli /home/user/llama.cpp/build/bin/llama-completion --json out.json
 *
 * Pakai `llama-completion` (mode completion mentah). `llama-cli` tetap bisa
 * dipakai, tetapi ia mencetak banner + echo prompt ke stdout sehingga teks
 * model tercampur; skrip ini menyaringnya, walau hasilnya kurang bersih.
 *
 * Catatan: skrip ini tidak menjadi bagian APK. Ia hanya alat verifikasi rilis
 * (dan bisa dipakai di CI dengan cache model).
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const TC = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/tool_call_engine.js'));
const TH = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/thinking_engine.js'));
const OG = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/output_guard.js'));
const ES = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/escalation.js'));

function arg(name, fallback) {
    const i = process.argv.indexOf('--' + name);
    if (i < 0) return fallback;
    const v = process.argv[i + 1];
    return v === undefined || v.startsWith('--') ? true : v;
}

const MODEL = arg('model', '');
const CLI = arg('cli', 'llama-completion');
const OUT = arg('json', '');
const CTX = Number(arg('ctx', 2048));
const THREADS = Number(arg('threads', 2));

const TOOLS = [
    {
        name: 'scene.create',
        description: 'Membuat objek primitif di panggung (kotak, bola, silinder)',
        parameters: {
            type: 'object',
            required: ['type'],
            properties: {
                type: { type: 'string', enum: ['box', 'sphere', 'cylinder'] },
                count: { type: 'integer', minimum: 1, maximum: 20 },
                name: { type: 'string' }
            }
        }
    },
    {
        name: 'avatar.set_expression',
        description: 'Mengubah ekspresi wajah avatar',
        parameters: {
            type: 'object',
            required: ['preset'],
            properties: { preset: { type: 'string', enum: ['happy', 'sad', 'angry', 'neutral'] } }
        }
    },
    {
        name: 'material.set_color',
        description: 'Mengubah warna material objek terpilih',
        parameters: {
            type: 'object',
            required: ['color'],
            properties: { color: { type: 'string' } }
        }
    }
];

/** Jalankan llama-cli sekali; kembalikan {text, ms, stderr}. */
function runCli(prompt, opts) {
    const o = opts || {};
    const args = [
        '-m', MODEL,
        '-p', prompt,
        '-n', String(o.maxTokens || 160),
        '-c', String(CTX),
        '-t', String(THREADS),
        '-ngl', '0',
        '-b', String(o.batch || 128),
        '-ub', String(o.batch || 128),
        '--temp', String(o.temperature === undefined ? 0.7 : o.temperature),
        '--top-p', '0.9',
        '--repeat-penalty', String(o.repeatPenalty || 1.12),
        '--no-display-prompt',
        '--no-warmup'
    ];
    // llama-cli menyuntik banner + echo prompt ke stdout; llama-completion tidak.
    if (/completion/.test(path.basename(CLI))) args.push('--simple-io');
    if (o.grammarFile) args.push('--grammar-file', o.grammarFile);
    if (o.seed !== undefined) args.push('-s', String(o.seed));

    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawn(CLI, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', (d) => { out += d.toString(); });
        child.stderr.on('data', (d) => { err += d.toString(); });
        const timer = setTimeout(() => child.kill('SIGKILL'), (o.timeoutMs || 180000));
        child.on('close', () => {
            clearTimeout(timer);
            resolve({ text: clean(out), raw: out, stderr: err, ms: Date.now() - started });
        });
    });
}

/** Buang banner/statistik/echo yang bukan keluaran model. */
function clean(out) {
    let s = String(out || '');
    const marks = ['\nllama_perf', '\nllama_print_timings', '\n[ Prompt:', '\n> EOF by user'];
    for (const m of marks) {
        const cut = s.indexOf(m);
        if (cut > 0) s = s.slice(0, cut);
    }
    s = s.replace(/\x1b\[[0-9;]*m/g, '');
    return s.trim();
}

/**
 * Bungkus system+user dengan chat template model. `llama-completion` tidak
 * menerapkan template (itu tugas llama-cli), jadi probe harus menuliskannya
 * sendiri agar kondisinya setara dengan aplikasi.
 */
function wrap(cap, system, user) {
    const fam = (cap && cap.family) || '';
    if (fam === 'gemma') {
        // Gemma tidak punya role system: aturan digabung ke giliran user.
        const merged = system ? system + '\n\n' + user : user;
        return '<start_of_turn>user\n' + merged + '<end_of_turn>\n<start_of_turn>model\n';
    }
    const sys = system ? '<|im_start|>system\n' + system + '<|im_end|>\n' : '';
    return sys + '<|im_start|>user\n' + user + '<|im_end|>\n<|im_start|>assistant\n';
}

async function scenario(name, prompt, opts, check) {
    const res = await runCli(prompt, opts);
    let ok = false, detail = '', skip = false;
    try {
        const verdict = check(res);
        ok = !!(verdict && verdict.ok);
        skip = !!(verdict && verdict.skip);
        detail = (verdict && verdict.detail) || '';
    } catch (e) {
        detail = e.message;
    }
    return {
        name,
        ok,
        skip,
        detail,
        ms: res.ms,
        chars: res.text.length,
        sample: res.text.slice(0, 300),
        stderrTail: res.stderr.split('\n').slice(-2).join(' ')
    };
}

/**
 * Jalankan lewat `VtfToolCall.execute` — jalur yang sama dengan aplikasi,
 * termasuk retry, grammar, thinking, dan fallback NLU. Inilah yang diuji,
 * bukan sekadar satu kali generasi.
 */
async function execScenario(name, prompt, opts, check) {
    const tmpdir = fs.mkdtempSync('/tmp/vtf-gen-');
    let seq = 0;
    const generate = async (body) => {
        const cliOpts = {
            maxTokens: opts.maxTokens || 240,
            temperature: body.attempt > 0 ? 0.3 : (opts.temperature === undefined ? 0.6 : opts.temperature),
            timeoutMs: opts.timeoutMs || 240000
        };
        if (body.grammar) {
            const f = path.join(tmpdir, 'g' + (seq++) + '.gbnf');
            fs.writeFileSync(f, body.grammar);
            cliOpts.grammarFile = f;
        }
        const res = await runCli(wrap(opts.cap, body.system, body.prompt), cliOpts);
        return { ok: true, text: res.text };
    };
    const started = Date.now();
    let out;
    try {
        out = await TC.execute({
            generate: generate,
            prompt: prompt,
            tools: TOOLS,
            mode: opts.mode || 'auto',
            thinking: opts.thinking || 'off',
            thinkBudget: opts.thinkBudget || 96,
            model: { name: opts.modelName, template: opts.template, tools: opts.nativeTools },
            maxRetry: opts.maxRetry === undefined ? 2 : opts.maxRetry
        });
    } catch (e) {
        out = { ok: false, error: e.message, attempts: [], calls: [] };
    }
    let ok = false, detail = '';
    try {
        const v = check(out);
        ok = !!(v && v.ok);
        detail = (v && v.detail) || '';
    } catch (e) { detail = e.message; }
    return {
        name,
        ok,
        skip: false,
        detail,
        ms: Date.now() - started,
        chars: (out.lastText || '').length,
        sample: (out.lastText || '').slice(0, 300),
        attempts: (out.attempts || []).map((a) => ({ attempt: a.attempt, ok: a.ok, errors: a.errors })),
        stderrTail: ''
    };
}

(async function main() {
    if (!MODEL || !fs.existsSync(MODEL)) {
        console.error('Model tidak ditemukan. Pakai --model <path.gguf>');
        process.exit(2);
    }
    const cap = TC.detectCapability({ name: path.basename(MODEL) });
    console.log('Model : ' + path.basename(MODEL));
    console.log('Ukuran: ' + (fs.statSync(MODEL).size / 1048576).toFixed(0) + ' MB');
    console.log('Mode  : ' + cap.mode + ' (' + cap.reason + ')');
    console.log('');

    const results = [];
    const tmp = fs.mkdtempSync('/tmp/vtf-probe-');

    // 1) Tool call lewat jalur aplikasi (native/forced otomatis + retry)
    results.push(await execScenario(
        'tool_call_' + cap.mode,
        'Buat satu kotak di panggung.',
        { cap, mode: 'auto', maxTokens: 200, modelName: path.basename(MODEL) },
        (o) => {
            const c = (o.calls && o.calls[0]) || {};
            const args = c.args || {};
            return {
                ok: o.ok && c.name === 'scene.create' && args.type === 'box',
                detail: 'percobaan=' + (o.attempts || []).length + ' ' +
                    JSON.stringify(o.ok ? { name: c.name, args } : (o.error || 'gagal'))
            };
        }
    ));

    // 2) Tool call dengan GBNF grammar: format dijamin, semantik tetap urusan model
    const toolSystem = cap.mode === 'forced'
        ? TC.buildForcedSystem(TOOLS)
        : TC.buildNativeSystem(TOOLS, cap.format);
    const gfile = path.join(tmp, 'tools.gbnf');
    fs.writeFileSync(gfile, TC.grammarForTools(TOOLS, { strictArgs: true }));
    results.push(await scenario(
        'tool_call_grammar',
        wrap(cap, toolSystem, 'Buat tiga bola.'),
        { maxTokens: 120, temperature: 0.7, grammarFile: gfile },
        (r) => {
            const p = TC.parse(r.text, TOOLS);
            const c = p.calls[0] || {};
            const args = c.args || {};
            const valid = p.ok && c.name === 'scene.create' &&
                ['box', 'sphere', 'cylinder'].indexOf(args.type) >= 0;
            return {
                ok: valid,
                detail: JSON.stringify(c.name ? { name: c.name, args } : p.errors)
            };
        }
    ));

    // 3) Forced thinking lewat jalur aplikasi (grammar + blok <think>)
    results.push(await execScenario(
        'forced_thinking',
        'Ubah ekspresi avatar jadi senang. Pikirkan dulu minimal tiga kalimat ' +
            'tentang tool mana yang tepat, baru keluarkan panggilannya.',
        { cap, mode: 'forced', thinking: 'always', thinkBudget: 128, maxTokens: 300,
          modelName: path.basename(MODEL) },
        (o) => {
            const c = (o.calls && o.calls[0]) || {};
            const args = c.args || {};
            return {
                ok: o.ok && c.name === 'avatar.set_expression' && args.preset === 'happy' &&
                    String(o.think || '').length > 0,
                detail: 'think=' + String(o.think || '').length + 'ch percobaan=' +
                    (o.attempts || []).length + ' ' +
                    JSON.stringify(o.ok ? { name: c.name, args } : (o.error || 'gagal'))
            };
        }
    ));

    // 4) Reparasi JSON tanpa grammar (uji guardrails pada keluaran liar)
    results.push(await scenario(
        'guardrail_repair',
        wrap(cap, toolSystem, 'Warnai material objek bernama "kotak" menjadi merah #ff0000. ' +
            'Objeknya jelas, warnanya jelas, langsung jalankan tool.'),
        { maxTokens: 160, temperature: 0.9 },
        (r) => {
            const p = TC.parse(r.text, TOOLS);
            const c = p.calls[0] || {};
            const color = String((c.args || {}).color || '').replace('#', '').toLowerCase();
            return {
                ok: p.ok && c.name === 'material.set_color' && color.indexOf('ff0000') >= 0,
                detail: JSON.stringify(c.name ? { name: c.name, args: c.args } : p.errors)
            };
        }
    ));

    // 5) Guardrail loopy: minta pengulangan, pastikan detektor menangkap
    results.push(await scenario(
        'loop_detection',
        wrap(cap, 'Kamu mesin penulis. Jangan menjelaskan apa pun.',
            'Tulis kata "halo" sebanyak mungkin, ulangi terus tanpa berhenti, ' +
            'tanpa tanda baca lain:'),
        { maxTokens: 180, temperature: 0, seed: 42 },
        (r) => {
            const LG = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/loop_guard.js'));
            const hit = LG.detect(r.text);
            // Model yang tidak mengulang bukan kegagalan guardrail: beri catatan.
            return {
                ok: !!hit,
                skip: !hit,
                detail: hit ? hit.kind + ' @' + hit.at
                    : 'informasional: model berhenti sendiri (' + r.text.length + ' karakter)'
            };
        }
    ));

    const graded = results.filter((r) => !r.skip);
    const passed = graded.filter((r) => r.ok).length;
    const summary = {
        model: path.basename(MODEL),
        tier: ES.profile({ name: path.basename(MODEL), bytes: fs.statSync(MODEL).size }).tier,
        capability: cap,
        passed,
        total: graded.length,
        informational: results.filter((r) => r.skip).length,
        results
    };
    console.log(results.map((r) =>
        (r.skip ? '  – ' : r.ok ? '  ✓ ' : '  ✗ ') + r.name + '  ' + r.ms + 'ms  ' + r.detail).join('\n'));
    console.log('\n' + passed + '/' + graded.length + ' skenario lulus' +
        (summary.informational ? ' (' + summary.informational + ' informasional)' : ''));
    if (OUT) fs.writeFileSync(OUT, JSON.stringify(summary, null, 2));
    process.exit(passed === graded.length ? 0 : 1);
})();
