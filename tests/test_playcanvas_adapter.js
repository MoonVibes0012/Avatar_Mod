/* ===== VTuber Forge — tests/test_playcanvas_adapter.js =====
 * Menguji adapter PlayCanvas memakai "pc" palsu (tanpa WebGL).
 * Fokus pada bug nyata yang pernah terjadi:
 *   1. addComponent('render') dua kali saat slider geometri digeser
 *   2. meshInstance menumpuk (bocor) setiap rebuild
 *   3. opacity yang tidak kembali ke opaque
 *   4. anak yang dibuat sebelum induk tetap di root selamanya
 *   5. undo/redo tidak memperbarui viewport (onSceneLoaded dulu kosong)
 */
'use strict';

const assert = require('assert');
const path = require('path');

const CORE = path.resolve(__dirname, '..', 'app/src/main/assets/js/engine/core');
const geometry = require(path.join(CORE, 'geometry.js'));

// ---------------------------------------------------------------- fake pc
let meshCreated = 0;
class Color {
    constructor(r = 0, g = 0, b = 0, a = 1) { Object.assign(this, { r, g, b, a }); }
}
class StandardMaterial {
    constructor() { this.blendType = 0; this.depthWrite = true; this.opacity = 1; this.updates = 0; }
    update() { this.updates++; }
}
class Mesh {
    constructor() { this.destroyed = false; meshCreated++; }
    setPositions() {} setNormals() {} setUvs() {} setIndices() {}
    update() {}
    destroy() { this.destroyed = true; }
}
class MeshInstance {
    constructor(mesh, material) { this.mesh = mesh; this.material = material; this.aabb = null; }
}
class Entity {
    constructor(name) {
        this.name = name;
        this.children = [];
        this.parent = null;
        this.render = null;
        this.enabled = true;
        this.destroyed = false;
        this.pos = [0, 0, 0];
        this.rot = [0, 0, 0];
        this.scl = [1, 1, 1];
    }
    addComponent(type) {
        if (type === 'render') {
            if (this.render) throw new Error('Entity already has \'render\' component');
            this.render = { meshInstances: [], material: null };
        }
    }
    removeComponent(type) { if (type === 'render') this.render = null; }
    addChild(child) {
        if (child.parent) child.parent.children = child.parent.children.filter((c) => c !== child);
        this.children.push(child);
        child.parent = this;
    }
    setPosition(x, y, z) { this.pos = [x, y, z]; }
    setLocalEulerAngles(x, y, z) { this.rot = [x, y, z]; }
    setLocalScale(x, y, z) { this.scl = [x, y, z]; }
    destroy() {
        this.destroyed = true;
        this.children.slice().forEach((c) => c.destroy());
        if (this.parent) {
            this.parent.children = this.parent.children.filter((c) => c !== this);
            this.parent = null;
        }
    }
    findByName(name) {
        if (this.name === name) return this;
        for (const c of this.children) { const f = c.findByName(name); if (f) return f; }
        return null;
    }
}

const fakePc = {
    Color, StandardMaterial, Mesh, MeshInstance, Entity,
    PRIMITIVE_TRIANGLES: 4,
    BLEND_NONE: 0,
    BLEND_NORMAL: 1,
    BoundingBox: { fromMesh: () => ({}) }
};

global.pc = fakePc;
global.VtfEngineCore = { geometry };

const { PlayCanvasAdapter } = require(path.resolve(__dirname, '..', 'app/src/main/assets/js/engine/app_adapter.js'));
const { createEngine } = require(path.join(CORE, 'engine.js'));

function makeAdapter() {
    const app = { root: new Entity('root'), graphicsDevice: {} };
    const adapter = new PlayCanvasAdapter({ app });
    return { app, adapter };
}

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

console.log('adapter PlayCanvas: mesh lifecycle');

test('node baru membuat tepat satu MeshInstance', () => {
    const { adapter, app } = makeAdapter();
    const eng = createEngine({ adapter });
    const n = eng.scene.create({ kind: 'box', name: 'B1' });
    const ent = adapter.nodes[n.id];
    assert.ok(ent, 'entity tidak dibuat');
    assert.strictEqual(ent.render.meshInstances.length, 1);
    assert.strictEqual(app.root.children.length, 1);
});

test('ubah parameter geometri tidak melempar & tidak menumpuk MeshInstance', () => {
    const { adapter } = makeAdapter();
    const eng = createEngine({ adapter });
    const n = eng.scene.create({ kind: 'box', name: 'B2' });
    const ent = adapter.nodes[n.id];
    const firstMesh = ent.render.meshInstances[0].mesh;

    // Simulasi slider: 8 kali rebuild
    for (let i = 0; i < 8; i++) {
        eng.scene.update(n.id, {});
        const geo = eng.scene.get(n.id).geometry;
        geo.params.width = 1 + i * 0.1;
        adapter.onNodeUpdated(eng.scene.get(n.id), null, eng.scene.doc);
    }
    assert.strictEqual(ent.render.meshInstances.length, 1, 'MeshInstance menumpuk');
    assert.notStrictEqual(ent.render.meshInstances[0].mesh, firstMesh, 'mesh tidak diganti');
});

test('cache mesh dibatasi (LRU) saat slider digeser banyak', () => {
    const { adapter } = makeAdapter();
    const eng = createEngine({ adapter });
    const n = eng.scene.create({ kind: 'box', name: 'B3' });
    for (let i = 0; i < 60; i++) {
        const node = eng.scene.get(n.id);
        node.geometry.params.width = 1 + i * 0.01;
        adapter.onNodeUpdated(node, null, eng.scene.doc);
    }
    const keys = Object.keys(adapter.baker.cache).length;
    assert.ok(keys <= 25, 'cache mesh bocor: ' + keys);
});

console.log('adapter PlayCanvas: material');

test('opacity 0.5 transparan, kembali ke 1 menjadi opaque', () => {
    const { adapter } = makeAdapter();
    const eng = createEngine({ adapter });
    const n = eng.scene.create({ kind: 'box', name: 'M1' });
    eng.material.set({ target: n.id, opacity: 0.5 });
    const mat = adapter.materials[eng.scene.get(n.id).material];
    assert.strictEqual(mat.blendType, fakePc.BLEND_NORMAL);
    assert.strictEqual(mat.depthWrite, false);
    eng.material.set({ target: n.id, opacity: 1 });
    assert.strictEqual(mat.blendType, fakePc.BLEND_NONE, 'blendType tidak direset');
    assert.strictEqual(mat.depthWrite, true, 'depthWrite tidak direset');
});

test('material hanya ditempel ke entity pemiliknya', () => {
    const { adapter } = makeAdapter();
    const eng = createEngine({ adapter });
    const a = eng.scene.create({ kind: 'box', name: 'A' });
    const b = eng.scene.create({ kind: 'box', name: 'B' });
    const matA = adapter.materials[eng.scene.get(a.id).material];
    eng.material.set({ target: b.id, diffuse: [1, 0, 0] });
    const miA = adapter.nodes[a.id].render.meshInstances[0];
    assert.ok(miA.material === matA, 'material A tertimpa material B');
    // Ubah material A → hanya meshInstance A yang berubah.
    eng.material.set({ target: a.id, diffuse: [0, 1, 0] });
    const miB = adapter.nodes[b.id].render.meshInstances[0];
    assert.ok(miB.material !== miA.material, 'material B ikut tertimpa');
});

console.log('adapter PlayCanvas: hierarki & undo');

test('anak yang dibuat sebelum induk dipasang setelah batch selesai', () => {
    const { adapter } = makeAdapter();
    const eng = createEngine({ adapter });
    // Buat grup dulu supaya id-nya diketahui, lalu batch dengan anak lebih dulu.
    const groupId = 'grp-test';
    const doc = {
        schema: 'vtf-engine/2',
        nodes: [
            { id: 'child-1', name: 'Child', type: 'mesh', parent: groupId, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, geometry: { kind: 'box', params: {} }, material: null, tags: [] },
            { id: groupId, name: 'Group', type: 'group', parent: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, geometry: null, material: null, tags: [] }
        ],
        materials: [],
        meta: { revision: 1 }
    };
    eng.scene.loadDocument(doc, { noUndo: true });
    const childEnt = adapter.nodes['child-1'];
    const groupEnt = adapter.nodes[groupId];
    assert.ok(childEnt && groupEnt, 'entity tidak lengkap');
    assert.strictEqual(childEnt.parent, groupEnt, 'anak tidak dipindah ke grup');
});

test('onSceneLoaded membangun ulang viewport saat undo', () => {
    const { adapter, app } = makeAdapter();
    const eng = createEngine({ adapter });
    eng.scene.create({ kind: 'box', name: 'U1' });
    const count1 = Object.keys(adapter.nodes).length;
    assert.strictEqual(count1, 1);
    eng.scene.create({ kind: 'sphere', name: 'U2' });
    assert.strictEqual(Object.keys(adapter.nodes).length, 2);
    const res = eng.history.undo();
    assert.ok(res.ok);
    assert.strictEqual(Object.keys(adapter.nodes).length, 1, 'viewport tidak ikut undo');
    assert.ok(app.root.findByName('U1'), 'U1 hilang setelah undo');
    assert.ok(!app.root.findByName('U2'), 'U2 masih ada setelah undo');
    eng.history.redo();
    assert.strictEqual(Object.keys(adapter.nodes).length, 2, 'redo tidak mengembalikan objek');
});

test('dispose membersihkan entity', () => {
    const { adapter, app } = makeAdapter();
    const eng = createEngine({ adapter });
    eng.scene.create({ kind: 'box' });
    eng.scene.create({ kind: 'sphere' });
    assert.strictEqual(app.root.children.length, 2);
    adapter.dispose();
    assert.strictEqual(app.root.children.length, 0);
    assert.strictEqual(Object.keys(adapter.nodes).length, 0);
});

if (failures.length) console.error('\n' + failures.length + ' uji gagal: ' + failures.join(', '));
console.log('\n' + pass + ' assertion lulus');
