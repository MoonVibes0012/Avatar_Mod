/* ===== VTuber Forge — tests/test_engine_core.js =====
 * Menguji inti engine headless:
 *   - skema tunggal vtf-engine/2 + migrasi format lama
 *   - batch atomik (bug #4): satu undo, rollback penuh saat gagal
 *   - history: undo/redo tanpa state ganda
 *   - material.set (bug #2): memanggil adapter.onMaterialChanged (update material)
 *   - avatar: root grup tak terlihat (bug #5) + ekspresi lintas scene (bug #8)
 */
'use strict';

const assert = require('assert');
const { createEngine } = require('../app/src/main/assets/js/engine/core/engine.js');
const Schema = require('../app/src/main/assets/js/engine/core/schema.js');
const { NullAdapter } = require('../app/src/main/assets/js/engine/core/adapters/null.js');

let pass = 0;
function test(name, fn) {
    try {
        fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n    '));
        process.exitCode = 1;
    }
}

function makeEngine() {
    const adapter = new NullAdapter();
    const engine = createEngine({ adapter, historyLimit: 20 });
    return { engine, adapter };
}

console.log('engine: skema tunggal vtf-engine/2');

test('dokumen baru valid dan punya satu material default', () => {
    const { engine } = makeEngine();
    const doc = engine.scene.toDocument();
    assert.strictEqual(doc.schema, 'vtf-engine/2');
    const v = Schema.validateDocument(doc);
    assert.ok(v.ok, v.errors.join('; '));
    assert.strictEqual(doc.materials.length, 1);
    assert.strictEqual(doc.nodes.length, 0);
});

test('migrasi array lama ke v2 mempertahankan nama, transform, warna, animasi', () => {
    const legacy = [
        { name: 'Box-1', type: 'box', pos: [1, 2, 3], rot: [0, 45, 0], scale: [2, 2, 2], color: [0.1, 0.2, 0.3], rough: 0.8, metal: 0.2, animSpin: true },
        { name: 'Model', type: 'custom', hasSkeleton: true, morphNames: ['Blink_L'], morphWeights: [0.4], boneStates: [{ name: 'hips', rot: [1, 2, 3] }] }
    ];
    const doc = Schema.migrateLegacy(legacy);
    assert.strictEqual(doc.schema, Schema.SCHEMA);
    assert.strictEqual(doc.nodes.length, 2);
    assert.deepStrictEqual(doc.nodes[0].transform.position, [1, 2, 3]);
    assert.deepStrictEqual(doc.nodes[0].transform.scale, [2, 2, 2]);
    assert.strictEqual(doc.nodes[0].flags.animSpin, true);
    const mat = doc.materials.find((m) => m.id === doc.nodes[0].material);
    assert.ok(mat, 'material legacy hilang');
    assert.deepStrictEqual(mat.diffuse, [0.1, 0.2, 0.3]);
    assert.strictEqual(doc.nodes[1].flags.isSkinned, true);
    assert.deepStrictEqual(doc.nodes[1].morph.names, ['Blink_L']);
    assert.ok(Schema.validateDocument(doc).ok);
});

test('roundtrip serialize -> parse tetap identik', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'torus', name: 'Ring', position: [0, 1, 0] });
    const text = engine.io.serialize(engine.scene.toDocument(), { pretty: true });
    const doc2 = engine.io.parse(text);
    const v = Schema.validateDocument(doc2);
    assert.ok(v.ok);
    assert.strictEqual(doc2.nodes[0].name, 'Ring');
    assert.deepStrictEqual(doc2.nodes[0].transform.position, [0, 1, 0]);
});

test('parse menolak skema versi lain dan JSON rusak', () => {
    assert.throws(() => engineParse('{"schema":"vtf-engine/1","nodes":[]}'), /tidak didukung/);
    assert.throws(() => engineParse('{oops'), /JSON tidak valid/);
    function engineParse(s) { return makeEngine().engine.io.parse(s); }
});

test('id duplikat dinormalisasi, parent hilang tidak membuat crash', () => {
    const doc = Schema.createDocument({
        nodes: [
            { id: 'a', name: 'A', type: 'box' },
            { id: 'a', name: 'B', type: 'box', parent: 'ghost' }
        ]
    });
    const norm = Schema.normalizeDocument(doc);
    assert.strictEqual(norm.nodes[0].id === norm.nodes[1].id, false);
    assert.ok(Schema.validateDocument(norm).errors.some((e) => /parent hilang/.test(e)));
});

console.log('\nengine: batch atomik & undo tunggal');

test('batch sukses = satu entri undo untuk semua operasi', () => {
    const { engine } = makeEngine();
    const before = engine.history.describe().depth;
    engine.scene.batch([
        { op: 'create', spec: { kind: 'box', name: 'A' } },
        { op: 'create', spec: { kind: 'sphere', name: 'B' } },
        { op: 'material', target: 'A', props: { diffuse: [1, 0, 0] } }
    ]);
    assert.strictEqual(engine.scene.list().length, 2);
    assert.strictEqual(engine.history.describe().depth, before + 1, 'batch harus menambah tepat 1 entri undo');
});

test('batch gagal = rollback penuh, tidak ada perubahan setengah jadi', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'Awal' });
    const snapshotBefore = JSON.stringify(engine.scene.toDocument().nodes);

    assert.throws(() => {
        engine.scene.batch([
            { op: 'create', spec: { kind: 'sphere', name: 'Sementara' } },
            { op: 'create', spec: { kind: 'bukanPrimitif' } },
            { op: 'create', spec: { kind: 'box', name: 'TidakPernahAda' } }
        ]);
    }, /batch gagal pada operasi #2/);

    assert.strictEqual(JSON.stringify(engine.scene.toDocument().nodes), snapshotBefore, 'scene tidak kembali ke kondisi awal');
    assert.ok(!engine.scene.get('TidakPernahAda'));
    assert.strictEqual(engine.scene.list().length, 1);
});

test('batch gagal tidak menambah entri undo', () => {
    const { engine } = makeEngine();
    const depth = engine.history.describe().depth;
    try {
        engine.scene.batch([{ op: 'remove', target: 'tidak-ada' }]);
    } catch (e) { /* diharapkan */ }
    assert.strictEqual(engine.history.describe().depth, depth);
});

test('batch kosong ditolak dengan pesan jelas', () => {
    const { engine } = makeEngine();
    assert.throws(() => engine.scene.batch([]), /kosong/);
});

test('silent() menahan commit, commit manual sesudahnya', () => {
    const { engine } = makeEngine();
    const depth = engine.history.describe().depth;
    engine.scene.withSilent(() => {
        engine.scene.create({ kind: 'box', name: 'S1' });
        engine.scene.create({ kind: 'box', name: 'S2' });
    });
    assert.strictEqual(engine.history.describe().depth, depth, 'silent bocor ke history');
    engine.history.commit('slider', engine.scene.snapshot());
    assert.strictEqual(engine.history.describe().depth, depth + 1);
});

test('undo/redo mengembalikan scene persis, tanpa duplikasi state', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'A' });
    const withA = engine.scene.list().length;
    engine.scene.create({ kind: 'cone', name: 'B' });
    assert.strictEqual(engine.scene.list().length, withA + 1);

    const undo = engine.history.undo();
    assert.ok(undo.ok, 'undo gagal');
    assert.strictEqual(engine.scene.list().length, withA);

    const redo = engine.history.redo();
    assert.ok(redo.ok, 'redo gagal');
    assert.strictEqual(engine.scene.list().length, withA + 1);
    assert.ok(engine.scene.get('B'));
});

test('undo dua kali kembali ke baseline kosong', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'A' });
    engine.scene.create({ kind: 'box', name: 'B' });
    engine.history.undo();
    engine.history.undo();
    assert.strictEqual(engine.scene.list().length, 0);
    assert.strictEqual(engine.history.undo().ok, false);
});

test('edit identik tidak menambah entri undo (dedupe)', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'A' });
    const depth = engine.history.describe().depth;
    engine.history.commit('sama', engine.scene.snapshot());
    engine.history.commit('sama', engine.scene.snapshot());
    assert.strictEqual(engine.history.describe().depth, depth);
});

console.log('\nengine: material & adapter');

test('material.set memicu adapter.onMaterialChanged (update material)', () => {
    const { engine, adapter } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'A' });
    adapter.events.length = 0;
    const res = engine.material.set({ target: 'A', diffuse: [1, 0.5, 0], gloss: 0.9 });
    assert.strictEqual(res.updated, 1);
    const ev = adapter.events.find((e) => e.event === 'material:set');
    assert.ok(ev, 'adapter tidak menerima notifikasi material (material tidak akan ter-update di GPU)');
    const mat = engine.material.of('A');
    assert.deepStrictEqual(mat.diffuse, [1, 0.5, 0]);
    assert.strictEqual(mat.gloss, 0.9);
});

test('material.set target "all" mengenai semua mesh, bukan group', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'A' });
    engine.scene.create({ kind: 'sphere', name: 'B' });
    engine.scene.create({ type: 'group', name: 'Grup' });
    const res = engine.material.set({ target: 'all', diffuse: [0, 1, 0] });
    assert.strictEqual(res.updated, 2);
});

test('material.set target tak dikenal melempar error jelas', () => {
    const { engine } = makeEngine();
    assert.throws(() => engine.material.set({ target: 'hantu', diffuse: [1, 1, 1] }), /target tidak ditemukan/);
});

test('gloss/opacity di-clamp 0..1, roughness dikonversi', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'A' });
    engine.material.set({ target: 'A', gloss: 5, opacity: -2, roughness: 0.25 });
    const m = engine.material.of('A');
    assert.strictEqual(m.gloss, 0.75);
    assert.strictEqual(m.opacity, 0);
});

console.log('\nengine: avatar & ekspresi');

test('avatar dasar memakai root grup tak terlihat & semua bagian jadi child', () => {
    const { engine } = makeEngine();
    const res = engine.avatar.createBase({ name: 'Ava' });
    const root = engine.scene.get(res.root);
    assert.ok(root, 'root tidak ada');
    assert.strictEqual(root.type, 'group');
    assert.strictEqual(root.flags.isAvatarRoot, true);
    assert.strictEqual(root.geometry, null, 'root tidak boleh punya geometri (tidak terlihat)');
    const children = engine.scene.list().filter((n) => n.parent === res.root);
    assert.strictEqual(children.length, res.parts.length);
    assert.ok(children.length >= 8, 'avatar terlalu sedikit bagian');
    assert.ok(engine.scene.list().every((n) => n.name !== 'AvatarRoot' || n.flags.isAvatarRoot));
});

test('avatar dasar bisa diputar lewat root tanpa menimpa transform bagian', () => {
    const { engine } = makeEngine();
    const res = engine.avatar.createBase({});
    const child = engine.scene.list().find((n) => n.parent === res.root);
    const childPos = child.transform.position.slice();
    engine.scene.update(res.root, { rotation: [0, 45, 0] });
    assert.deepStrictEqual(engine.scene.get(child.id).transform.position, childPos);
    assert.deepStrictEqual(engine.scene.get(res.root).transform.rotation, [0, 45, 0]);
});

test('ekspresi dicari di SELURUH scene, bukan objek terpilih', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'sphere', name: 'KepalaA', morphNames: ['Blink_L', 'Blink_R', 'Mouth_A', 'Smile'] });
    engine.scene.create({ kind: 'sphere', name: 'KepalaB', morphNames: ['Blink_L', 'Blink_R', 'Mouth_A', 'Smile'] });
    engine.scene.select('KepalaA');
    const rep = engine.avatar.expression({ preset: 'smile', intensity: 1 });
    assert.strictEqual(rep.applied, 2, 'ekspresi harus kena 2 mesh bermorph');
    assert.deepStrictEqual(rep.nodes.sort(), ['KepalaA', 'KepalaB'].sort());
});

test('ekspresi melaporkan channel yang tidak ada (jujur, bukan diam)', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'sphere', name: 'Wajah', morphNames: ['jawOpen', 'Smile'] });
    const rep = engine.avatar.expression({ preset: 'shock' });
    // shock butuh jawOpen + eyeWide + browUp; hanya jawOpen yang tersedia
    assert.ok(rep.missing.indexOf('eyeWide') !== -1, 'channel hilang tidak dilaporkan');
    assert.strictEqual(rep.applied, 1);
    assert.strictEqual(engine.scene.get('Wajah').morph.weights[0], 0.9);
});

test('tanpa mesh bermorph: warning jelas, bukan crash', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'Kotak' });
    const rep = engine.avatar.expression({ preset: 'happy' });
    assert.strictEqual(rep.applied, 0);
    assert.ok(/morph/i.test(rep.warning));
});

test('ekspresi tidak dikenal & nilai kustom', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'sphere', name: 'W', morphNames: ['Smile'] });
    assert.throws(() => engine.avatar.expression({ preset: 'tidakAda' }), /tidak dikenal/);
    const custom = engine.avatar.expression({ preset: 'customX', values: { mouthSmile: 0.5 } });
    assert.strictEqual(custom.applied, 1);
    assert.strictEqual(engine.scene.get('W').morph.weights[0], 0.5);
});

test('setMorph menolak nama morph yang tidak ada', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'sphere', name: 'W', morphNames: ['Smile'] });
    assert.throws(() => engine.avatar.setMorph({ target: 'W', name: 'Nope', value: 1 }), /tidak ada/);
});

console.log('\nengine: evaluate & batas');

test('evaluate menjalankan kode dan mengembalikan hasil', () => {
    const { engine } = makeEngine();
    const res = engine.evaluate('scene.create({kind:"cone",name:"E1"}); return scene.list().length;');
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.result, 1);
    assert.strictEqual(engine.scene.list().length, 1);
});

test('evaluate menangkap error tanpa mematikan engine', () => {
    const { engine } = makeEngine();
    const res = engine.evaluate('throw new Error("boom")');
    assert.strictEqual(res.ok, false);
    assert.ok(/boom/.test(res.error));
    assert.strictEqual(engine.evaluate('return 1+1').result, 2, 'engine mati setelah error');
});

test('evaluate menolak kode kosong dan terlalu panjang', () => {
    const { engine } = makeEngine();
    assert.throws(() => engine.evaluate(''), /kosong/);
    assert.throws(() => engine.evaluate('x'.repeat(20001)), /terlalu panjang/);
});

test('duplikasi objek skinned ditolak dengan alasan', () => {
    const { engine } = makeEngine();
    engine.scene.create({ kind: 'box', name: 'VRM' });
    engine.scene.get('VRM').flags.isSkinned = true;
    assert.throws(() => engine.scene.duplicate('VRM'), /skinned/);
});

test('reparent mencegah siklus hierarki', () => {
    const { engine } = makeEngine();
    engine.scene.create({ type: 'group', name: 'P' });
    engine.scene.create({ type: 'group', name: 'C', parent: engine.scene.get('P').id });
    assert.throws(() => engine.scene.reparent('P', 'C'), /Siklus/);
});

test('remove cascades ke anak, dan undo mengembalikannya', () => {
    const { engine } = makeEngine();
    engine.scene.create({ type: 'group', name: 'P' });
    engine.scene.create({ kind: 'box', name: 'C', parent: engine.scene.get('P').id });
    engine.scene.remove('P');
    assert.strictEqual(engine.scene.list().length, 0);
    engine.history.undo();
    assert.strictEqual(engine.scene.list().length, 2);
});

test('describe() menyebut primitif baru & API utama', () => {
    const { engine } = makeEngine();
    const d = engine.describe();
    const kinds = d.primitives.map((p) => p.kind);
    ['cone', 'torus', 'plane', 'bone'].forEach((k) => assert.ok(kinds.indexOf(k) !== -1, k + ' hilang'));
    assert.ok(d.api['scene.batch_execute']);
    assert.ok(d.limits.MAX_VERTICES > 0);
});

console.log('\n' + pass + ' pengujian engine lulus' + (process.exitCode ? ' (dengan kegagalan)' : ''));
