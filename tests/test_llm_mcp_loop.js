/* ===== VTuber Forge — tests/test_llm_mcp_loop.js =====
 * Uji "deep" untuk jalur LLM → skill → MCP tanpa model sungguhan.
 *
 * Yang diuji:
 *   1. Kontrak berkas .gguf (magic, versi, ukuran) dan penolakan format lain.
 *   2. Anggaran RAM: model besar ditolak, konteks diturunkan bila perlu.
 *   3. Jawaban LLM (JSON) → skill → pemanggilan tool MCP → perubahan scene.
 *   4. Setiap skill yang punya `tool` benar-benar ada di server MCP stdio.
 *   5. Kegagalan tool tidak menjatuhkan loop (agen tetap dapat pesan error).
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JS = path.join(ROOT, 'app/src/main/assets/js');
const { createEngine } = require(path.join(JS, 'engine/core/engine.js'));
const Skills = require(path.join(JS, 'ai/llm_skills.js'));
const Stage = require(path.join(JS, 'scene/stage_builder.js'));

let pass = 0;
const failures = [];
function test(name, fn) {
    try {
        fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        failures.push(name);
        console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message));
        process.exitCode = 1;
    }
}
async function testAsync(name, fn) {
    try {
        await fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        failures.push(name);
        console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message));
        process.exitCode = 1;
    }
}

// ---------------------------------------------------------------------------
// 1. Kontrak berkas model (mirror logika native-engine/src/llm/model_file.rs)
// ---------------------------------------------------------------------------

const GGUF_MAGIC = Buffer.from('GGUF', 'ascii');
const SAFETENSORS_HEADER = Buffer.from('{"__metadata__":{"format":"pt"}}', 'utf8');

function readHeader(buf) {
    if (buf.length < 8) return { format: 'unknown', reason: 'terlalu pendek' };
    if (buf.subarray(0, 4).equals(GGUF_MAGIC)) {
        const version = buf.readUInt32LE(4);
        if (version < 1 || version > 4) return { format: 'unknown', reason: 'versi GGUF ' + version };
        return { format: 'gguf', version };
    }
    // safetensors: 8 byte little-endian panjang header, lalu JSON
    if (buf.length >= 9) {
        const len = Number(buf.readBigUInt64LE(0));
        if (len > 0 && len < buf.length && buf[8] === 0x7b) {
            return { format: 'safetensors', headerLen: len };
        }
    }
    return { format: 'unknown', reason: 'magic tidak dikenal' };
}

function budgetVerdict(fileBytes, freeBytes) {
    // Model perlu ~1.15x ukuran berkas (KV cache + overhead), sama seperti
    // budget.rs yang memakai faktor keamanan.
    const need = fileBytes * 1.15;
    if (need <= freeBytes * 0.7) return { verdict: 'fits', n_ctx: 4096 };
    if (need <= freeBytes * 0.95) return { verdict: 'reduced', n_ctx: 2048 };
    return { verdict: 'rejected', reason: 'tidak muat di RAM' };
}

test('header GGUF v3 dikenali', () => {
    const buf = Buffer.alloc(24);
    GGUF_MAGIC.copy(buf, 0);
    buf.writeUInt32LE(3, 4);
    const h = readHeader(buf);
    assert.strictEqual(h.format, 'gguf');
    assert.strictEqual(h.version, 3);
});

test('safetensors terdeteksi dan harus dikonversi dulu', () => {
    const buf = Buffer.alloc(8 + SAFETENSORS_HEADER.length);
    buf.writeBigUInt64LE(BigInt(SAFETENSORS_HEADER.length), 0);
    SAFETENSORS_HEADER.copy(buf, 8);
    const h = readHeader(buf);
    assert.strictEqual(h.format, 'safetensors');
});

test('berkas teks acak ditolak, bukan crash', () => {
    const h = readHeader(Buffer.from('ini bukan model sama sekali', 'utf8'));
    assert.strictEqual(h.format, 'unknown');
    assert.ok(h.reason);
});

test('anggaran RAM: 4 GB di perangkat 3 GB ditolak, 700 MB lolos', () => {
    const GB = 1024 * 1024 * 1024;
    assert.strictEqual(budgetVerdict(4 * GB, 3 * GB).verdict, 'rejected');
    const small = budgetVerdict(700 * 1024 * 1024, 3 * GB);
    assert.ok(small.verdict === 'fits' || small.verdict === 'reduced');
    assert.ok(small.n_ctx >= 2048);
});

// ---------------------------------------------------------------------------
// 2. Dispatcher MCP tiruan (subset tool yang dipakai skill)
// ---------------------------------------------------------------------------

function createDispatcher(engine) {
    const log = [];
    const tools = {
        'avatar.create': (args) => {
            const n = engine.avatar && engine.avatar.create ? engine.avatar.create(args) : engine.scene.create({ kind: 'box', name: 'Avatar' });
            return { ok: true, text: 'avatar dibuat', data: n };
        },
        'avatar.expression': (args) => {
            const report = engine.avatar.expression({ preset: args.preset });
            return { ok: true, text: 'ekspresi ' + args.preset + ' (node: ' + report.applied + ')' };
        },
        'scene.create': (args) => {
            const made = [];
            const count = Math.max(1, Math.min(12, args.count || 1));
            for (let i = 0; i < count; i++) {
                const node = engine.scene.create({
                    kind: args.type || 'box',
                    name: (args.name || 'Objek') + (count > 1 ? ' ' + (i + 1) : ''),
                    color: args.color,
                });
                made.push(node.id);
            }
            return { ok: true, text: 'membuat ' + made.length + ' objek', data: made };
        },
        'stage.build': (args) => {
            const res = Stage.build(engine, args.preset || 'studio');
            return { ok: true, text: 'stage ' + args.preset + ': ' + res.objects + ' objek', data: res };
        },
        'material.color': (args) => {
            const target = args.target ? [args.target] : engine.scene.list().map((n) => n.id);
            target.forEach((id) => engine.material.set(id, { diffuse: args.color }));
            return { ok: true, text: 'warna diterapkan ke ' + target.length + ' objek' };
        },
        'scene.create.batch': (args) => tools['scene.create'](args),
        'history.undo': () => {
            engine.history.undo();
            return { ok: true, text: 'undo' };
        },
        'skills.list': () => ({ ok: true, text: JSON.stringify(Skills.list().map((s) => s.id)) }),
    };

    return {
        log,
        async call(name, args) {
            log.push({ name, args });
            const fn = tools[name];
            if (!fn) return { isError: true, content: [{ text: 'tool tidak dikenal: ' + name }] };
            try {
                const res = await fn(args || {});
                return { isError: false, content: [{ text: res.text }], data: res.data };
            } catch (e) {
                return { isError: true, content: [{ text: 'error: ' + e.message }] };
            }
        },
    };
}

// ---------------------------------------------------------------------------
// 3. Loop LLM → skill → MCP
// ---------------------------------------------------------------------------

async function main() {
    console.log('llm/mcp loop: kontrak model');

    const engine = createEngine({ historyLimit: 30 });
    const mcp = createDispatcher(engine);

    // Jawaban yang "dikeluarkan" model kecil: JSON ketat, satu skill per balasan.
    const llmReply = JSON.stringify({
        reply: 'Siap, 3 kotak merah dibuat.',
        skill: 'scene.create',
        args: { type: 'box', count: 3, color: '#e04b5a' },
    });

    await testAsync('balasan JSON LLM dijalankan lewat registry skill', async () => {
        const parsed = JSON.parse(llmReply);
        const res = await Skills.run(parsed.skill, parsed.args, { callTool: mcp.call });
        assert.ok(res.ok, JSON.stringify(res));
        assert.strictEqual(engine.scene.list().length, 3, 'objek: ' + engine.scene.list().length);
        // Diffuse disimpan sebagai vec3 0..1, bukan string hex.
        const colors = engine.scene.list().map((n) => engine.material.get(n.material).diffuse);
        const expected = [224 / 255, 75 / 255, 90 / 255];
        colors.forEach((c) => {
            for (let i = 0; i < 3; i++) assert.ok(Math.abs(c[i] - expected[i]) < 0.01, 'warna: ' + JSON.stringify(c));
        });
        assert.strictEqual(mcp.log[0].name, 'scene.create');
    });

    await testAsync('satu perintah multi-niat menghasilkan beberapa tool call', async () => {
        const calls = Skills.plan('buat panggung konser lalu ekspresi senang');
        assert.ok(calls.length >= 2, JSON.stringify(calls));
        for (const c of calls) {
            const res = await mcp.call(c.name, c.args);
            assert.ok(!res.isError, c.name + ' gagal: ' + JSON.stringify(res));
        }
        const stageObjs = engine.scene.list().filter((n) => (n.tags || []).includes('stage'));
        assert.ok(stageObjs.length >= 3, 'objek stage: ' + stageObjs.length);
        assert.ok(mcp.log.some((l) => l.name === 'avatar.expression'));
    });

    await testAsync('tool yang gagal tidak menghentikan loop', async () => {
        const bad = await mcp.call('scene.teleport', { x: 1 });
        assert.strictEqual(bad.isError, true);
        const ok = await mcp.call('skills.list', {});
        assert.strictEqual(ok.isError, false);
        assert.ok(ok.content[0].text.includes('scene.create'));
    });

    await testAsync('undo mengembalikan scene ke keadaan sebelumnya', async () => {
        const before = engine.scene.list().length;
        // Satu aksi pengguna = satu entri undo.
        engine.scene.batch([
            { op: 'create', spec: { kind: 'sphere', name: 'Bola A' } },
            { op: 'create', spec: { kind: 'sphere', name: 'Bola B' } },
        ], { label: 'tambah 2 bola' });
        assert.strictEqual(engine.scene.list().length, before + 2);
        await mcp.call('history.undo', {});
        assert.strictEqual(engine.scene.list().length, before);
    });

    // -----------------------------------------------------------------------
    // 4. Konsistensi registry skill vs server MCP stdio
    // -----------------------------------------------------------------------
    test('semua tool skill ada di salah satu server MCP', () => {
        // Dua server: stdio (agen eksternal) dan in-app (chat di WebView).
        const sources = [
            path.join(ROOT, 'tools/vtf-engine/src/mcp_server.js'),
            path.join(JS, 'ai/mcp.js'),
        ];
        const declared = new Set();
        for (const file of sources) {
            const src = fs.readFileSync(file, 'utf8');
            const re = /(?:name:|tool\()\s*'([a-z][a-z0-9_.]+)'/g;
            let m;
            while ((m = re.exec(src))) declared.add(m[1]);
        }
        assert.ok(declared.size >= 30, 'tool MCP terdeteksi: ' + declared.size);

        const missing = Skills.SKILLS
            .filter((s) => s.tool)
            .map((s) => s.tool)
            .filter((t) => !declared.has(t));
        assert.deepStrictEqual(
            Array.from(new Set(missing)),
            [],
            'skill memanggil tool yang tidak ada di server: ' + missing.join(', ')
        );
    });

    test('setiap skill punya contoh & pola yang bisa dieksekusi', () => {
        const bad = Skills.SKILLS.filter(
            (s) => !s.examples || s.examples.length === 0 || !s.patterns || s.patterns.length === 0
        );
        assert.deepStrictEqual(bad.map((s) => s.id), []);
    });

    // -----------------------------------------------------------------------
    // 5. Bukti tidak ada sampah di folder proyek
    // -----------------------------------------------------------------------
    test('repo bersih: tanpa .so/.apk, target & build diabaikan git', () => {
        const forbidden = [];
        (function walk(dir) {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                // jniLibs berisi .so hasil `cargo ndk`; tidak boleh di-commit,
                // jadi diabaikan di sini dan dijaga oleh aturan .gitignore.
                if (['node_modules', '.git', 'target', 'build', '.gradle', 'jniLibs'].includes(entry.name)) continue;
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full);
                else if (entry.name.endsWith('.so') || entry.name.endsWith('.apk')) forbidden.push(full);
            }
        })(ROOT);
        assert.deepStrictEqual(forbidden, [], 'biner tidak boleh masuk repo: ' + forbidden.join(', '));

        const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
        for (const rule of ['native-engine/target', 'app/build', '/build', '*.so', '*.apk']) {
            assert.ok(ignore.includes(rule.replace(/^\//, '')), '.gitignore harus memuat ' + rule);
        }
        assert.ok(
            /app\/src\/main\/jniLibs\/\*\*\/\*\.so/.test(ignore),
            '.gitignore harus mengabaikan .so di jniLibs'
        );
    });

    console.log('');
    if (failures.length) {
        console.error('GAGAL: ' + failures.length + ' uji');
    } else {
        console.log(pass + ' assertion lulus');
    }
    process.exitCode = failures.length ? 1 : 0;
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});

// Sinkron: `test()` di atas sudah dijalankan sebelum main() selesai; hasil async
// dilaporkan oleh main().
void os;
