/* ===== VTuber Forge — tests/test_ai_extensions.js =====
 * Uji modul AI tambahan yang berjalan murni di Node:
 *   - RAG lokal (TF-IDF): chunking, ranking, tag bonus, hapus, persistence
 *   - Vision Agent: ekstraksi metrik frame + parsing balasan LLM + aksi skill
 *   - Spring bone: integrasi Verlet, constraint panjang, tidak mengotori undo
 */
'use strict';

const assert = require('assert');
const path = require('path');

const JS = path.resolve(__dirname, '..', 'app/src/main/assets/js');
const { createEngine } = require(path.join(JS, 'engine/core/engine.js'));
const { Rag } = require(path.join(JS, 'ai/rag_local.js'));
const Vision = require(path.join(JS, 'ai/vision_agent.js'));
const { SpringChain } = require(path.join(JS, 'animation/spring_bone.js'));
const Skills = require(path.join(JS, 'ai/llm_skills.js'));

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

// --------------------------------------------------------------------- RAG
console.log('ai extensions: RAG lokal');

function freshRag() {
    return new Rag({ persist: false });
}

test('dokumen panjang dipecah jadi beberapa chunk', () => {
    const rag = freshRag();
    const text = Array.from({ length: 6 }, (_, i) => 'Paragraf ' + i + ' ' + 'kata '.repeat(60)).join('\n\n');
    const n = rag.add('doc-1', 'Catatan panjang', text, ['catatan']);
    assert.ok(n >= 3, 'chunk: ' + n);
    assert.strictEqual(rag.stats().documents, 1);
});

test('pencarian mengembalikan chunk paling relevan lebih dulu', () => {
    const rag = freshRag();
    rag.add('a', 'Rambut', 'Gaya rambut panjang dengan physics spring bone dan aksesori pita.', ['hair']);
    rag.add('b', 'Dialog', 'Dialog pembuka siaran: halo semuanya selamat datang di studio.', ['dialog']);
    rag.add('c', 'Panggung', 'Panggung konser dengan lampu sorot dan lantai reflektif.', ['stage']);

    const hits = rag.search('physics rambut', 2);
    assert.strictEqual(hits[0].id, 'a', JSON.stringify(hits));
    assert.ok(hits[0].score > 0);
});

test('tag memberi bonus skor dibanding teks biasa', () => {
    const rag = freshRag();
    rag.add('x', 'Umum', 'catatan tentang warna dan pencahayaan', ['umum']);
    rag.add('y', 'Lampu', 'teks tanpa kata kunci yang dicari', ['lampu']);
    const hits = rag.search('lampu', 2);
    assert.strictEqual(hits[0].id, 'y', JSON.stringify(hits));
});

test('hapus dokumen membersihkan seluruh chunk-nya', () => {
    const rag = freshRag();
    rag.add('d', 'Hapus saya', ('isi panjang '.repeat(80) + '\n\n').repeat(2), []);
    assert.ok(rag.stats().chunks > 1);
    rag.remove('d');
    assert.strictEqual(rag.stats().documents, 0);
    assert.strictEqual(rag.search('panjang').length, 0);
});

test('context() membatasi ukuran dan melaporkan sumber', () => {
    const rag = freshRag();
    rag.add('s1', 'Sumber 1', 'materi tentang avatar dan rigging '.repeat(40), []);
    rag.add('s2', 'Sumber 2', 'materi tentang avatar dan ekspresi '.repeat(40), []);
    const ctx = rag.context('avatar rigging', 2, 200);
    assert.ok(ctx.text.length <= 210, 'panjang: ' + ctx.text.length);
    assert.ok(ctx.sources.length >= 1);
});

test('kueri kosong tidak mengembalikan hasil', () => {
    const rag = freshRag();
    rag.add('k', 'Apa saja', 'isi', []);
    assert.deepStrictEqual(rag.search('   '), []);
});

// ------------------------------------------------------------------ Vision
console.log('ai extensions: Vision Agent');

function fakeFrame(brightness, w, h) {
    w = w || 8; h = h || 6;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = brightness;
        data[i + 1] = brightness;
        data[i + 2] = brightness;
        data[i + 3] = 255;
    }
    return { data, width: w, height: h };
}

test('frame gelap dikenali sebagai tone gelap', () => {
    const f = Vision.analyze(fakeFrame(12));
    assert.strictEqual(f.tone, 'gelap');
    assert.ok(f.brightness < 0.1);
});

test('frame terang merata punya kontras & tepi rendah', () => {
    const f = Vision.analyze(fakeFrame(240));
    assert.strictEqual(f.tone, 'terlalu terang');
    assert.ok(f.edgeDensity < 0.01);
    assert.ok(f.contrast < 0.01);
});

test('deskripsi menyebut blur dan wajah tidak terdeteksi', () => {
    const f = Vision.analyze(fakeFrame(128));
    const d = Vision.describe(f, { visible: false, blur: 0.05 });
    assert.ok(/buram|tertutup/i.test(d), d);
    assert.ok(/Wajah tidak terdeteksi/i.test(d), d);
});

test('parseReply menerima JSON di dalam code fence + teks pembuka', () => {
    const r = Vision.parseReply('Berikut jawabannya:\n```json\n{"reply":"cahaya kurang","skill":"stage.build","args":{"preset":"studio"}}\n```');
    assert.strictEqual(r.reply, 'cahaya kurang');
    assert.strictEqual(r.skill, 'stage.build');
    assert.strictEqual(r.args.preset, 'studio');
});

test('parseReply jatuh ke teks biasa bila JSON rusak', () => {
    const r = Vision.parseReply('{"reply": "tidak ditutup"');
    assert.ok(r.reply.length > 0);
    assert.strictEqual(r.skill, null);
});

test('prompt memuat metrik dan instruksi JSON', () => {
    const f = Vision.analyze(fakeFrame(30));
    const p = Vision.buildPrompt('kenapa gelap?', f, null, '- scene.create: buat objek');
    assert.ok(p.includes('Pencahayaan'));
    assert.ok(p.includes('Balas HANYA JSON'));
    assert.ok(p.includes('kenapa gelap?'));
});

testAsync('run() menjalankan skill yang disarankan model', async () => {
    const calls = [];
    const out = await Vision.run('perbaiki pencahayaan', Vision.analyze(fakeFrame(20)), {
        llm: { generate: async () => '{"reply":"pakai stage studio","skill":"stage.build","args":{"preset":"studio"}}' },
        callTool: async (name, args) => { calls.push({ name, args }); return { isError: false, content: [{ text: 'ok' }] }; },
    });
    assert.strictEqual(out.reply, 'pakai stage studio');
    assert.strictEqual(out.applied, true);
    assert.deepStrictEqual(calls[0], { name: 'stage.build', args: { preset: 'studio' } });
});

testAsync('run() tanpa LLM tetap melaporkan metrik, bukan melempar', async () => {
    const out = await Vision.run('gimana?', Vision.analyze(fakeFrame(200)), {});
    assert.ok(out.reply.length > 0);
    assert.ok(out.error);
    assert.strictEqual(out.applied, false);
});

// ------------------------------------------------------------- Spring bone
console.log('ai extensions: spring bone');

function hairRig() {
    const eng = createEngine({ historyLimit: 10 });
    const root = eng.scene.create({ kind: 'bone', name: 'HairRoot' });
    const mid = eng.scene.create({ kind: 'bone', name: 'HairMid', position: [0, -0.1, 0] });
    const tip = eng.scene.create({ kind: 'bone', name: 'HairTip', position: [0, -0.2, 0] });
    return { eng, ids: [root.id, mid.id, tip.id] };
}

test('spring mengikuti gravitasi lalu meredam', () => {
    const { eng, ids } = hairRig();
    const chain = new SpringChain(eng, ids, { stiffness: 0.2, damping: 0.9, gravity: -12 });
    for (let i = 0; i < 40; i++) chain.update(1 / 60);
    chain.apply();
    const tip = eng.scene.get(ids[2]);
    assert.ok(tip.transform.position[1] < -0.2, 'ujung harus turun: ' + tip.transform.position[1]);
    const e1 = chain.energy();
    for (let i = 0; i < 40; i++) chain.update(1 / 60);
    assert.ok(chain.energy() <= e1 + 0.02, 'energi harus meredam');
});

test('constraint panjang menjaga rantai tidak melar', () => {
    const { eng, ids } = hairRig();
    const chain = new SpringChain(eng, ids, { stiffness: 0.05, damping: 0.98, gravity: -40, maxStretch: 1.1 });
    for (let i = 0; i < 60; i++) chain.update(1 / 30);
    const a = chain.points[1].pos, b = chain.points[2].pos;
    const dist = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    assert.ok(dist <= chain.points[2].length * 1.1001, 'jarak: ' + dist);
});

test('apply() tidak menambah entri undo', () => {
    const { eng, ids } = hairRig();
    const before = eng.history.size ? eng.history.size() : (eng.history.stack ? eng.history.stack.length : 0);
    const chain = new SpringChain(eng, ids);
    for (let i = 0; i < 10; i++) chain.update(1 / 60);
    chain.apply();
    const after = eng.history.size ? eng.history.size() : (eng.history.stack ? eng.history.stack.length : 0);
    assert.strictEqual(after, before, 'undo bertambah ' + (after - before));
});

test('reset() mengembalikan posisi istirahat', () => {
    const { eng, ids } = hairRig();
    const chain = new SpringChain(eng, ids, { gravity: -20 });
    for (let i = 0; i < 30; i++) chain.update(1 / 60);
    chain.apply();
    chain.reset();
    assert.deepStrictEqual(eng.scene.get(ids[2]).transform.position, [0, -0.2, 0]);
});

// ------------------------------------------------------------------- Skills
test('registry bertambah dengan skill vision/rag/spring', () => {
    const ids = Skills.list().map((s) => s.id);
    ['vision.ask', 'rag.search', 'rag.add', 'spring.bone'].forEach((id) => {
        assert.ok(ids.includes(id), 'skill hilang: ' + id);
    });
    assert.ok(ids.length >= 42, 'jumlah skill: ' + ids.length);
});

test('plan mengenali permintaan vision & catatan', () => {
    const v = Skills.plan('kenapa kamera saya gelap');
    assert.ok(v.some((c) => c.skill === 'vision.ask'), JSON.stringify(v));
    const r = Skills.plan('simpan catatan: dialog pembuka halo semuanya');
    const add = r.find((c) => c.skill === 'rag.add');
    assert.ok(add, JSON.stringify(r));
    // Skill lokal dikirim sebagai {name:'__skill', args:{id,args}}.
    const text = add.args && add.args.args ? add.args.args.text : add.args.text;
    assert.ok(/dialog pembuka/i.test(text), JSON.stringify(add));
});

console.log('');
if (failures.length) console.error('GAGAL: ' + failures.length + ' uji');
else console.log(pass + ' assertion lulus');
process.exitCode = failures.length ? 1 : 0;
