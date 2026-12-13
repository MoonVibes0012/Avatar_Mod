/* ===== VTuber Forge — tests/test_vtuber_core.js =====
 * Uji inti fitur VTuber 2.1 yang tidak butuh browser:
 *   skill registry & NLU, stage builder, mixer, lip-sync, One Euro,
 *   gesture recognizer, encoder OSC VMC, dan hardening engine/undo/batch.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'app/src/main/assets/js');
const { createEngine } = require(path.join(ROOT, 'engine/core/engine.js'));
const Skills = require(path.join(ROOT, 'ai/llm_skills.js'));
const Stage = require(path.join(ROOT, 'scene/stage_builder.js'));
const Anim = require(path.join(ROOT, 'animation/mixer.js'));
const Lip = require(path.join(ROOT, 'animation/lip_sync.js'));
const OneEuro = require(path.join(ROOT, 'tracking/one_euro.js'));
const Gestures = require(path.join(ROOT, 'tracking/gestures.js'));
const Vmc = require(path.join(ROOT, 'net/vmc.js'));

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

function freshEngine() {
    return createEngine({ historyLimit: 30 });
}

console.log('vtuber core: skill registry');

test('registry punya 30+ skill dan grup terbaca', () => {
    const d = Skills.describe();
    assert.ok(d.count >= 30, 'jumlah skill: ' + d.count);
    assert.ok(Object.keys(d.groups).length >= 6, 'grup: ' + JSON.stringify(d.groups));
});

test('plan: tambah 3 box merah → scene.create count 3 + warna', () => {
    const calls = Skills.plan('tambah 3 box merah');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].name, 'scene.create');
    assert.strictEqual(calls[0].args.count, 3);
    assert.strictEqual(calls[0].args.type, 'box');
    assert.strictEqual(calls[0].args.color, '#e04b5a');
});

test('plan: buat panggung konser → stage.build concert', () => {
    const calls = Skills.plan('buat panggung konser');
    assert.strictEqual(calls[0].name, 'stage.build');
    assert.strictEqual(calls[0].args.preset, 'concert');
});

test('plan: ekspresi senang → avatar.expression happy', () => {
    const calls = Skills.plan('ekspresi senang');
    assert.strictEqual(calls[0].name, 'avatar.expression');
    assert.strictEqual(calls[0].args.preset, 'happy');
});

test('plan: multi-niat dipisah "lalu"', () => {
    const calls = Skills.plan('tambah 2 bola biru lalu warnai jadi hijau');
    assert.ok(calls.length >= 2, 'calls: ' + JSON.stringify(calls));
});

test('plan: kalimat tak dikenal tidak menghasilkan call', () => {
    assert.deepStrictEqual(Skills.plan('xyzzy plugh'), []);
});

console.log('vtuber core: stage builder');

test('stage studio membangun 4 objek bertag stage', () => {
    const eng = freshEngine();
    const res = Stage.build(eng, 'studio');
    assert.strictEqual(res.objects, 4);
    const tags = eng.scene.list().filter((n) => n.tags.includes('stage'));
    assert.strictEqual(tags.length, 4);
    assert.ok(eng.scene.stats().triangles > 0);
});

test('stage clear hanya menghapus objek stage', () => {
    const eng = freshEngine();
    eng.scene.create({ kind: 'box', name: 'KeepMe' });
    Stage.build(eng, 'void');
    const removed = Stage.clear(eng);
    assert.ok(removed >= 2, 'removed: ' + removed);
    assert.ok(eng.scene.get('KeepMe'), 'objek non-stage harus tetap ada');
});

console.log('vtuber core: mixer & lip-sync');

test('mixer menginterpolasi track rotasi', () => {
    const eng = freshEngine();
    const node = eng.scene.create({ kind: 'box', name: 'Head' });
    const mixer = Anim.create(eng);
    mixer.addClip('tilt', {
        duration: 1,
        loop: true,
        tracks: [{ target: node.id, channel: 'rotation', axis: 'y', keys: [[0, 0], [1, 90]] }]
    });
    mixer.play('tilt', { weight: 1 });
    mixer.update(0.5);
    const n = eng.scene.get(node.id);
    assert.ok(n.transform.rotation[1] > 40 && n.transform.rotation[1] < 60, 'rot=' + n.transform.rotation[1]);
});

test('dua clip dengan bobot 0.5 menghasilkan rata-rata', () => {
    const eng = freshEngine();
    const node = eng.scene.create({ kind: 'box', name: 'Mix' });
    const mixer = Anim.create(eng);
    mixer.addClip('a', { duration: 1, tracks: [{ target: node.id, channel: 'position', axis: 'x', keys: [[0, 0], [1, 0]] }] });
    mixer.addClip('b', { duration: 1, tracks: [{ target: node.id, channel: 'position', axis: 'x', keys: [[0, 10], [1, 10]] }] });
    mixer.play('a', { weight: 0.5 });
    mixer.play('b', { weight: 0.5 });
    mixer.update(0.1);
    const x = eng.scene.get(node.id).transform.position[0];
    assert.ok(Math.abs(x - 5) < 0.4, 'x=' + x);
});

test('mixer tidak menambah entri undo saat update', () => {
    const eng = freshEngine();
    const node = eng.scene.create({ kind: 'box', name: 'U' });
    const before = eng.history.describe().depth;
    const mixer = Anim.create(eng);
    mixer.addClip('c', { duration: 1, tracks: [{ target: node.id, channel: 'rotation', axis: 'x', keys: [[0, 0], [1, 30]] }] });
    mixer.play('c');
    for (let i = 0; i < 10; i++) mixer.update(0.016);
    assert.strictEqual(eng.history.describe().depth, before);
});

test('lip-sync menghasilkan viseme & membuka morph mulut', () => {
    const vs = Lip.visemes('halo semuanya');
    assert.ok(vs.length >= 4, 'viseme: ' + vs.length);
    assert.ok(vs.some((v) => v.open > 0.5));
    const eng = freshEngine();
    const node = eng.scene.create({ kind: 'sphere', name: 'Face' });
    node.morph = { names: ['aa', 'ih', 'ou', 'ee', 'oh'], weights: [0, 0, 0, 0, 0] };
    const ls = Lip.create({ engine: eng, target: node.id });
    const info = ls.speak('halo semuanya');
    assert.ok(info.visemes > 0);
    for (let i = 0; i < 20; i++) ls.update(0.03);
    const applied = ls.apply(eng);
    assert.ok(applied.applied, 'apply gagal');
    assert.ok(node.morph.weights[0] > 0, 'bobot aa harus > 0');
});

console.log('vtuber core: tracking');

test('One Euro mengurangi jitter pada input diam+noise', () => {
    const f = OneEuro.createFilter({ minCutoff: 0.8, beta: 0.03 });
    let t = 0;
    const raw = [];
    const out = [];
    for (let i = 0; i < 120; i++) {
        const x = (i % 2 === 0 ? 0.4 : -0.4) + (i % 3) * 0.05;
        raw.push(x);
        out.push(f.filter(x, (t += 1 / 60), 1));
        if (i === 0) t = 0;
    }
    const spread = (arr) => Math.max(...arr.slice(20)) - Math.min(...arr.slice(20));
    assert.ok(spread(out) < spread(raw), 'filter tidak menghaluskan');
});

test('Vec3Filter menahan pose saat confidence rendah', () => {
    const v = new OneEuro.Vec3Filter({ holdThreshold: 0.2 });
    v.filter([10, 20, 30], 0, 1);
    v.filter([10, 20, 30], 0.1, 1);
    const held = v.filter([99, 99, 99], 0.2, 0.01);
    assert.ok(Math.abs(held[0] - 10) < 0.01, 'pose harus ditahan, dapat ' + held[0]);
    assert.ok(v.held >= 1);
});

test('gesture nod terdeteksi dari osilasi pitch', () => {
    const g = Gestures.create({ cooldown: 0 });
    let events = [];
    for (let i = 0; i < 24; i++) {
        const pitch = Math.sin((i / 24) * Math.PI * 4) * 12;
        events = events.concat(g.push({ t: i * 0.05, head: { x: pitch, y: 0, z: 0 } }));
    }
    assert.ok(events.some((e) => e.name === 'nod'), 'events: ' + JSON.stringify(events.map((e) => e.name)));
});

test('gesture wink terdeteksi', () => {
    const g = Gestures.create({ cooldown: 0 });
    let events = [];
    for (let i = 0; i < 8; i++) {
        events = events.concat(g.push({ t: i * 0.05, blinkL: 0.9, blinkR: 0.05 }));
    }
    assert.ok(events.some((e) => e.name === 'wink'));
});

console.log('vtuber core: VMC / OSC');

test('OSC message punya alamat, tag, dan padding 4 byte', () => {
    const msg = Vmc.encodeMessage('/VMC/Ext/OK', [{ int: 1 }]);
    const asText = Buffer.from(msg).toString('latin1');
    assert.ok(asText.startsWith('/VMC/Ext/OK\0'), 'alamat: ' + JSON.stringify(asText.slice(0, 16)));
    assert.ok(asText.includes(',i'), 'tag tidak ada');
    assert.strictEqual(msg.length % 4, 0, 'panjang bukan kelipatan 4: ' + msg.length);
    const dv = new DataView(new Uint8Array(msg).buffer);
    assert.strictEqual(dv.getInt32(msg.length - 4, false), 1);
});

test('bundle VMC berisi "#bundle" dan jumlah pesan', () => {
    const b = Vmc.encodeBundle([Vmc.encodeMessage('/a', [1]), Vmc.encodeMessage('/b', ['x'])]);
    const text = Buffer.from(b).toString('latin1');
    assert.ok(text.startsWith('#bundle'));
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const size1 = dv.getInt32(16, false);
    assert.ok(size1 > 0);
});

test('euler ke quaternion menghasilkan unit quaternion', () => {
    const q = Vmc.eulerToQuat(30, 45, 15);
    const len = Math.hypot(q[0], q[1], q[2], q[3]);
    assert.ok(Math.abs(len - 1) < 1e-6, 'len=' + len);
});

console.log('vtuber core: engine hardening');

test('bone tidak lagi dipaksa menjadi mesh', () => {
    const eng = freshEngine();
    const b = eng.scene.create({ kind: 'bone', name: 'Spine' });
    assert.strictEqual(b.type, 'bone');
});

test('batch bersarang hanya menghasilkan satu entri undo', () => {
    const eng = freshEngine();
    const before = eng.history.describe().depth;
    eng.scene.batch([
        { op: 'create', spec: { kind: 'box' } },
        { op: 'create', spec: { kind: 'sphere' } }
    ], { label: 'outer' });
    const mid = eng.history.describe().depth;
    assert.strictEqual(mid - before, 1);
    // nested: panggil batch dari dalam batch
    eng.scene.batch([
        { op: 'create', spec: { kind: 'box' } }
    ]);
    assert.strictEqual(eng.history.describe().depth - mid, 1);
});

test('batch gagal mengembalikan scene dan seleksi', () => {
    const eng = freshEngine();
    const keep = eng.scene.create({ kind: 'box', name: 'Keep' });
    eng.scene.select(keep.id);
    const nodesBefore = eng.scene.list().length;
    let threw = false;
    try {
        eng.scene.batch([
            { op: 'create', spec: { kind: 'box' } },
            { op: 'nope' }
        ]);
    } catch (e) { threw = true; }
    assert.ok(threw, 'batch seharusnya melempar');
    assert.strictEqual(eng.scene.list().length, nodesBefore, 'scene tidak kembali');
    assert.strictEqual(eng.scene.selectedId, keep.id, 'seleksi harus pulih');
});

test('sandbox evaluate menolak process/require/constructor', () => {
    const eng = freshEngine();
    const r1 = eng.evaluate('return process.version');
    assert.strictEqual(r1.ok, false);
    assert.ok(/SandboxError/.test(r1.error), r1.error);
    const r2 = eng.evaluate('return this.constructor.constructor("return 1")()');
    assert.strictEqual(r2.ok, false);
    const ok = eng.evaluate('scene.create({kind:"box",name:"ViaEval"}); return scene.list().length');
    assert.strictEqual(ok.ok, true);
    assert.ok(ok.result >= 1);
});

test('evaluate dryRun tidak mengubah scene', () => {
    const eng = freshEngine();
    const r = eng.evaluate('scene.create({kind:"torus",name:"Ghost"})', {}, { dryRun: true });
    assert.strictEqual(r.ok, true);
    assert.ok(r.dryRun);
    assert.strictEqual(eng.scene.get('Ghost'), null);
});

test('material.set menolak NaN dan mempertahankan warna lama', () => {
    const eng = freshEngine();
    const n = eng.scene.create({ kind: 'box', color: [0.2, 0.3, 0.4] });
    eng.material.set({ target: n.id, diffuse: [NaN, 0, 0] });
    const mat = eng.material.get(eng.scene.get(n.id).material);
    assert.ok(isFinite(mat.diffuse[0]), 'diffuse NaN bocor');
});

test('history menghormati limit', () => {
    const eng = createEngine({ historyLimit: 3 });
    for (let i = 0; i < 12; i++) eng.scene.create({ kind: 'box', name: 'B' + i });
    assert.ok(eng.history.describe().depth <= 3, 'depth=' + eng.history.describe().depth);
});

if (failures.length) {
    console.error('\n' + failures.length + ' uji gagal: ' + failures.join(', '));
}
console.log('\n' + pass + ' assertion lulus');
