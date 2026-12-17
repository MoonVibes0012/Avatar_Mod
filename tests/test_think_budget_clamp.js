/* ===== VTuber Forge — tests/test_think_budget_clamp.js =====
 * BH-83: anggaran pikir harus dipotong ke sisa jendela token.
 *
 * Bukti asli (model Qwen 3.5-4B Q4_K_M, 8 prompt):
 *   Force Distill Off   → 8/8 tool call benar
 *   Force Distill Light → 7/8
 *   Force Distill Full  → 5/8   ← thinkBudget 192 vs max_tokens 128
 * Model "gagal" bukan karena bodoh, tetapi karena seluruh jendela dipakai
 * untuk <think> sehingga JSON terpotong. Uji ini mengunci tiga hal:
 *   1. grammar pikir tidak pernah meminta lebih banyak karakter daripada sisa
 *      jendela setelah ruang untuk JSON;
 *   2. percobaan ulang memakai anggaran yang lebih kecil;
 *   3. body.max_tokens yang dikirim ke backend sama dengan yang dijanjikan.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const AI = path.join(__dirname, '..', 'app/src/main/assets/js/ai');
const ToolCall = require(path.join(AI, 'tool_call_engine.js'));
const Thinking = require(path.join(AI, 'thinking_engine.js'));

const TOOLS = ToolCall.fromMcp([
    {
        name: 'scene.create',
        description: 'Menambahkan primitif.',
        inputSchema: {
            type: 'object',
            properties: { type: { type: 'string', enum: ['box', 'sphere'] } },
            required: ['type']
        }
    }
]);

function grammarMaxChars(grammar) {
    // think-body ::= think-char{min,max}
    const m = /think-char\{(\d+),(\d+)\}/.exec(grammar || '');
    return m ? Number(m[2]) : null;
}

(async () => {
    let failures = 0;
    const check = (ok, label, detail) => {
        if (ok) console.log('OK   ' + label + (detail ? ' — ' + detail : ''));
        else { failures++; console.log('FAIL ' + label + (detail ? ' — ' + detail : '')); }
    };

    // ------------------------------------------------------- 1. batas grammar
    const seen = [];
    const reply = '<think>Dua kalimat singkat saja.</think>\n{"name":"scene.create","args":{"type":"box"}}';
    const res = await ToolCall.execute({
        prompt: 'buat kotak',
        tools: TOOLS,
        mode: 'forced',
        thinking: 'always',
        thinkBudget: 192,
        maxTokens: 128,
        maxRetry: 1,
        model: { name: 'fake.gguf', template: 'qwen', tools: 'none' },
        generate: async (body) => {
            seen.push({
                max_tokens: body.max_tokens,
                maxChars: grammarMaxChars(body.grammar),
                system: body.system
            });
            return { ok: true, text: reply };
        }
    });

    check(seen.length >= 1, 'backend dipanggil', 'attempt=' + seen.length);
    check(seen[0].max_tokens === 128, 'max_tokens diteruskan apa adanya', String(seen[0].max_tokens));
    const allowed = (128 - 80) * 4;                        // sisa jendela × 4 char/token
    check(seen[0].maxChars !== null && seen[0].maxChars <= allowed,
        'grammar pikir <= sisa jendela', seen[0].maxChars + ' <= ' + allowed);
    check(seen[0].maxChars <= 192 * 4, 'budget tidak melebihi permintaan pengguna', String(seen[0].maxChars));
    check(res.ok && res.calls.length === 1, 'tool call tetap terbaca', JSON.stringify(res.calls));
    check((res.think || '').length > 10, 'blok pikir ikut terbaca', String((res.think || '').length) + ' char');

    // ------------------------------------------------- 2. retry lebih pendek
    const retrySeen = [];
    await ToolCall.execute({
        prompt: 'buat kotak',
        tools: TOOLS,
        mode: 'forced',
        thinking: 'always',
        thinkBudget: 192,
        maxTokens: 256,
        maxRetry: 1,
        model: { name: 'fake.gguf', template: 'qwen', tools: 'none' },
        generate: async (body) => {
            retrySeen.push({ attempt: retrySeen.length, maxChars: grammarMaxChars(body.grammar), system: body.system });
            return { ok: true, text: 'tidak ada json di sini' };
        }
    });
    check(retrySeen.length === 2, 'dua percobaan dijalankan', String(retrySeen.length));
    check(retrySeen[1].maxChars < retrySeen[0].maxChars,
        'percobaan kedua memakai anggaran lebih kecil',
        retrySeen[0].maxChars + ' → ' + retrySeen[1].maxChars);
    check(/MAKSIMAL 2 kalimat/.test(retrySeen[1].system), 'system retry meminta pikir pendek');

    // ---------------------------------------- 3. jendela sangat kecil (48 token)
    const tinySeen = [];
    await ToolCall.execute({
        prompt: 'buat kotak', tools: TOOLS, mode: 'forced', thinking: 'always',
        thinkBudget: 192, maxTokens: 48, maxRetry: 0,
        model: { name: 'fake.gguf', template: 'qwen', tools: 'none' },
        generate: async (body) => { tinySeen.push(grammarMaxChars(body.grammar)); return { ok: true, text: reply }; }
    });
    check(tinySeen[0] === 96, 'jendela sempit memakai anggaran minimum 24 token (96 char)', String(tinySeen[0]));

    // ------------------------------------------- 4. thinking off tidak berubah
    const offSeen = [];
    await ToolCall.execute({
        prompt: 'buat kotak', tools: TOOLS, mode: 'forced', thinking: 'off',
        thinkBudget: 192, maxTokens: 128, maxRetry: 0,
        model: { name: 'fake.gguf', template: 'qwen', tools: 'none' },
        generate: async (body) => { offSeen.push(body.grammar || ''); return { ok: true, text: '{"name":"scene.create","args":{"type":"box"}}' }; }
    });
    check(!/think-char/.test(offSeen[0]), 'mode off tidak memasang grammar pikir');
    check(/root\s*::=/.test(offSeen[0]), 'mode off tetap memakai grammar tool');

    // ----------------------------------- 5. grammar() sendiri tetap bisa dipakai
    const g = Thinking.grammar({ budget: 192, required: true });
    check(/think-char\{24,768\}/.test(g), 'thinking_engine.grammar menghormati budget', g.split('\n')[3]);

    if (failures) {
        console.log('\n' + failures + ' uji gagal');
        process.exit(1);
    }
    console.log('\nAnggaran pikir selalu muat di jendela token');
})().catch((e) => { console.error(e); process.exit(1); });
