/* ===== VTuber Forge — tests/test_forced_tool_call.js =====
 * Inti fitur 2.1.1: memaksa model TANPA tool native (Gemma, Phi-3,
 * TinyLlama) tetap menghasilkan tool call yang valid.
 *
 * Yang diuji dengan `generate` palsu (deterministik):
 *   1. deteksi native vs forced
 *   2. bentuk GBNF grammar (enum nama tool, args per skema)
 *   3. parser untuk format Hermes / Mistral / llama3 / array
 *   4. retry dengan prompt lebih keras
 *   5. fallback NLU saat semua gagal
 *   6. pemotongan saat model masuk loop
 */
'use strict';

const assert = require('assert');
const path = require('path');

const TC = require(path.join(__dirname, '..', 'app/src/main/assets/js/ai/tool_call_engine.js'));

const TOOLS = [
    {
        name: 'scene.create',
        description: 'Buat objek primitif di panggung',
        parameters: {
            type: 'object',
            required: ['type'],
            properties: {
                type: { type: 'string', enum: ['box', 'sphere', 'cylinder'] },
                count: { type: 'integer', minimum: 1, maximum: 50 },
                name: { type: 'string' }
            }
        }
    },
    {
        name: 'avatar.set_expression',
        description: 'Ubah ekspresi wajah avatar',
        parameters: {
            type: 'object',
            required: ['preset'],
            properties: { preset: { type: 'string', enum: ['happy', 'sad', 'angry'] } }
        }
    },
    {
        name: 'scene.clear',
        description: 'Hapus semua objek',
        parameters: { type: 'object', properties: {} }
    }
];

let pass = 0;
const failures = [];
async function test(name, fn) {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { failures.push(name); console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); }
}

(async function main() {
    console.log('forced tool call');

    await test('Qwen 3 dikenali native', () => {
        const c = TC.detectCapability({ name: 'Qwen_Qwen3.5-0.8B-Q4_K_M-vendor-sampling.gguf' });
        assert.strictEqual(c.mode, 'native');
        assert.strictEqual(c.family, 'qwen');
    });

    await test('Gemma 3 dikenali forced', () => {
        const c = TC.detectCapability({ name: 'gemma-3-4b-it-Q4_K_M.gguf' });
        assert.strictEqual(c.mode, 'forced');
        assert.strictEqual(c.family, 'gemma');
        assert.ok(/paksa JSON/.test(c.reason));
    });

    await test('Llama 3.1 native, Llama 2 forced', () => {
        assert.strictEqual(TC.detectCapability({ name: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf' }).mode, 'native');
        assert.strictEqual(TC.detectCapability({ name: 'llama-2-7b-chat.Q4_K_M.gguf' }).mode, 'forced');
    });

    await test('chat template lebih dipercaya daripada nama', () => {
        const c = TC.detectCapability({ name: 'model-aneh.gguf', template: '...<tool_call>{{json}}</tool_call>...' });
        assert.strictEqual(c.mode, 'native');
        const d = TC.detectCapability({ name: 'qwen-2.5-7b.gguf', tools: false });
        assert.strictEqual(d.mode, 'forced', 'flag tools:false harus menang');
    });

    await test('grammar memuat enum nama tool', () => {
        const g = TC.grammarForTools(TOOLS);
        assert.ok(g.indexOf('root ::=') >= 0);
        assert.ok(g.indexOf('"\\"scene.create\\""') >= 0, g.slice(0, 400));
        assert.ok(g.indexOf('"\\"avatar.set_expression\\""') >= 0);
        assert.ok(g.indexOf('str ::=') >= 0, 'aturan string JSON harus ada');
        assert.ok(g.indexOf('num ::=') >= 0, 'aturan angka harus ada');
    });

    await test('grammar strict mengunci properti wajib + enum', () => {
        const g = TC.grammarForTools(TOOLS, { strictArgs: true });
        assert.ok(g.indexOf('args0 ::=') >= 0);
        assert.ok(g.indexOf('("\\"box\\"" | "\\"sphere\\"" | "\\"cylinder\\"")') >= 0, 'enum harus dalam grup');
        assert.ok(g.indexOf('"\\"preset\\""') >= 0);
        // '|' liar di tingkat aturan akan membuat seluruh args opsional
        const line = g.split('\n').find((l) => l.startsWith('args0 ::='));
        assert.ok(!/\|\s*"\\"\}\\""\s*$/.test(line), 'tidak boleh ada alternatif liar di akhir');
    });

    await test('system prompt forced memuat semua tool & larangan', () => {
        const s = TC.buildForcedSystem(TOOLS);
        TOOLS.forEach((t) => assert.ok(s.indexOf(t.name) >= 0, t.name + ' harus ada'));
        assert.ok(/HANYA|hanya/.test(s));
        assert.ok(/tanpa penjelasan|tanpa markdown/i.test(s));
        assert.ok(s.indexOf('"name"') >= 0);
    });

    await test('parse format Hermes/JSON polos', () => {
        const r = TC.parse('{"name":"scene.create","args":{"type":"box","count":2}}', TOOLS);
        assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
        assert.strictEqual(r.calls[0].name, 'scene.create');
        assert.strictEqual(r.calls[0].args.count, 2);
    });

    await test('parse format function/arguments (OpenAI-like)', () => {
        const r = TC.parse('{"function":{"name":"avatar.set_expression","arguments":"{\\"preset\\":\\"happy\\"}"}}', TOOLS);
        assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
        assert.deepStrictEqual(r.calls[0].args, { preset: 'happy' });
    });

    await test('parse blok <tool_call> gaya Qwen', () => {
        const r = TC.parse('<tool_call>{"name":"scene.clear","arguments":{}}</tool_call>', TOOLS);
        assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
        assert.strictEqual(r.calls[0].name, 'scene.clear');
    });

    await test('parse array berisi beberapa pemanggilan', () => {
        const r = TC.parse('[{"name":"scene.clear"},{"name":"avatar.set_expression","args":{"preset":"sad"}}]', TOOLS);
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.calls.length, 2);
    });

    await test('tool tak dikenal ditolak dengan alasan', () => {
        const r = TC.parse('{"name":"scene.delete_all","args":{}}', TOOLS);
        assert.strictEqual(r.ok, false);
        assert.ok(r.errors.some((e) => /tidak dikenal/.test(e)));
    });

    await test('nama tool tanpa prefix tetap dicocokkan', () => {
        const r = TC.parse('{"name":"set_expression","args":{"preset":"angry"}}', TOOLS);
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.calls[0].name, 'avatar.set_expression');
    });

    await test('JSON rusak tetap dipulihkan (koma + kurung)', () => {
        const r = TC.parse('{"name":"scene.create","args":{"type":"box","count":3,,', TOOLS);
        assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
        assert.strictEqual(r.calls[0].args.count, 3);
    });

    await test('argumen bertipe string dikoersi ke angka', () => {
        const r = TC.parse('{"name":"scene.create","args":{"type":"box","count":"7"}}', TOOLS);
        assert.strictEqual(r.calls[0].args.count, 7);
        assert.strictEqual(typeof r.calls[0].args.count, 'number');
    });

    await test('execute forced: lolos pada percobaan pertama', async () => {
        let seen = null;
        const res = await TC.execute({
            tools: TOOLS,
            prompt: 'buat kotak',
            mode: 'forced',
            model: { name: 'gemma-3-4b-it-Q4_K_M.gguf' },
            generate: async (req) => {
                seen = req;
                return { ok: true, text: 'Tentu. {"name":"scene.create","args":{"type":"box"}}' };
            }
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.mode, 'forced');
        assert.ok(seen.grammar && seen.grammar.indexOf('root ::=') >= 0, 'grammar harus dikirim');
        assert.ok(seen.system.indexOf('scene.create') >= 0, 'skema harus disuntik');
        assert.strictEqual(res.attempts.length, 1);
    });

    await test('execute: retry dengan prompt lebih keras lalu berhasil', async () => {
        let calls = 0;
        const systems = [];
        const res = await TC.execute({
            tools: TOOLS,
            prompt: 'hapus semua',
            mode: 'forced',
            model: { name: 'gemma-3-4b.gguf' },
            generate: async (req) => {
                calls++;
                systems.push(req.system);
                if (calls === 1) return { ok: true, text: 'Maaf, saya tidak yakin.' };
                return { ok: true, text: '{"name":"scene.clear","args":{}}' };
            }
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.attempts.length, 2);
        assert.ok(/PERCOBAAN ULANG/.test(systems[1]), 'percobaan kedua harus menegaskan format');
    });

    await test('execute: 3 kegagalan → fallback NLU', async () => {
        const res = await TC.execute({
            tools: TOOLS,
            prompt: 'buat bola',
            mode: 'forced',
            maxRetry: 2,
            model: { name: 'smollm-360m.gguf' },
            generate: async () => ({ ok: true, text: 'saya tidak mengerti' }),
            nluFallback: () => [{ name: 'scene.create', args: { type: 'sphere' } }]
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.mode, 'nlu');
        assert.strictEqual(res.calls[0].args.type, 'sphere');
        assert.strictEqual(res.attempts.length, 4, '3 percobaan LLM + 1 NLU');
    });

    await test('execute: tanpa NLU menghasilkan kegagalan yang jujur', async () => {
        const res = await TC.execute({
            tools: TOOLS, prompt: 'x', mode: 'forced', maxRetry: 0,
            generate: async () => ({ ok: true, text: 'ngawur' })
        });
        assert.strictEqual(res.ok, false);
        assert.ok(res.error);
        assert.strictEqual(res.calls.length, 0);
    });

    await test('execute: keluaran yang loop dipotong sebelum diparse', async () => {
        const spam = '{"name":"scene.clear","args":{}} '.repeat(30);
        const res = await TC.execute({
            tools: TOOLS, prompt: 'hapus', mode: 'forced', maxRetry: 0,
            generate: async () => ({ ok: true, text: spam })
        });
        assert.strictEqual(res.ok, true, 'harus tetap dapat satu call');
        assert.strictEqual(res.attempts[0].looped, true, 'loop harus terdeteksi');
    });

    await test('execute: mode native tidak mengirim grammar', async () => {
        let g = 'belum';
        const res = await TC.execute({
            tools: TOOLS, prompt: 'buat kotak', mode: 'native',
            model: { name: 'qwen3.5-0.8b.gguf' },
            generate: async (req) => {
                g = req.grammar;
                return { ok: true, text: '<tool_call>{"name":"scene.create","arguments":{"type":"box"}}</tool_call>' };
            }
        });
        assert.strictEqual(res.ok, true);
        assert.strictEqual(g, undefined, 'native tidak dibatasi grammar');
        assert.strictEqual(res.mode, 'native');
    });

    await test('execute: thinking always menambahkan blok pikir', async () => {
        let sys = '';
        const res = await TC.execute({
            tools: TOOLS, prompt: 'buat kotak merah', mode: 'forced',
            thinking: 'always', thinkBudget: 96,
            model: { name: 'gemma-3-4b.gguf' },
            generate: async (req) => {
                sys = req.system;
                return { ok: true, text: '<think>pilih tool buat</think>{"name":"scene.create","args":{"type":"box"}}' };
            }
        });
        assert.strictEqual(res.ok, true);
        assert.ok(/<think>/.test(sys), 'system prompt harus meminta blok pikir');
        assert.ok(/</.test(res.think) === false);
        assert.strictEqual(res.think.trim(), 'pilih tool buat');
    });

    await test('fromMcp mengubah inputSchema menjadi parameters', () => {
        const out = TC.fromMcp([{ name: 'x.y', description: 'd', inputSchema: { type: 'object', properties: { a: { type: 'string' } } } }]);
        assert.strictEqual(out[0].name, 'x.y');
        assert.ok(out[0].parameters.properties.a);
    });

    await test('findTool mencocokkan nama persis lebih dulu', () => {
        assert.strictEqual(TC.findTool(TOOLS, 'scene.clear').name, 'scene.clear');
        assert.strictEqual(TC.findTool(TOOLS, 'scene.clear ').name, 'scene.clear');
        assert.strictEqual(TC.findTool(TOOLS, 'nope'), null);
    });

    console.log('');
    if (failures.length) { console.error('GAGAL: ' + failures.length + ' uji'); process.exit(1); }
    else console.log(pass + ' uji lulus');
})();
