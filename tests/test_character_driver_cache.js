/* ===== VTuber Forge — tests/test_character_driver_cache.js ===== */
// Unit test Node.js untuk cache rig Character Driver (getRigForDriver) + indeks bone.
// Memverifikasi: cache hit, invalidasi via _rigBones, invalidasi via _driverRigCache=null,
// dan penggunaan indeks bone yang di-cache (bukan findBoneIndexByKeywords per frame).

'use strict';

const assert = require('assert');

// ---------------------------------------------------------------------------
// Shim minimal: window, document, pc — cukup untuk character_driver.js
// ---------------------------------------------------------------------------
global.window = {};
global.document = {
    getElementById: () => null,
    addEventListener: () => {},
    querySelector: () => null,
    readyState: 'complete'
};
global.pc = {
    Quat: class Quat {
        constructor() {
            this.x = 0; this.y = 0; this.z = 0; this.w = 1;
        }
        set(x, y, z, w) {
            this.x = x; this.y = y; this.z = z; this.w = w; return this;
        }
        normalize() {
            return this;
        }
        slerp() {
            return this;
        }
    }
};

// Spy: hitung berapa kali collectRigFromEntity dipanggil
let collectCallCount = 0;
let lastCollectEntity = null;
global.window.collectRigFromEntity = function (entity, forceCapture) {
    collectCallCount++;
    lastCollectEntity = entity;
    // Implementasi minimal: bangun bones dari skinInstance
    const renders = typeof entity.findComponents === 'function'
    ? (entity.findComponents('render') || []): [];
    const seen = new Set();
    const bones = [];
    renders.forEach((rc) => {
        if (!rc || !Array.isArray(rc.meshInstances)) return;
        rc.meshInstances.forEach((mi) => {
            if (mi && mi.skinInstance && Array.isArray(mi.skinInstance.bones)) {
                mi.skinInstance.bones.forEach((b) => {
                    if (b && !seen.has(b)) {
                        seen.add(b); bones.push(b);
                    }
                });
            }
        });
    });
    entity._rigBones = bones;
    if (!Array.isArray(entity._bindPose) || entity._bindPose.length !== bones.length) {
        entity._bindPose = bones.map((b) => ({
            x: 0, y: 0, z: 0
        }));
    }
    return {
        hasSkinned: bones.length > 0,
        bones: bones,
        bindPose: entity._bindPose,
        hierarchyNodes: [],
        renderComponents: renders,
        skinInstances: [],
        helperNodes: [],
        allNodes: bones,
        helperBindPose: []
    };
};

// Load modul setelah shim terpasang
require('../app/src/main/assets/js/animation/character_driver.js');
const cd = global.window.CharacterDriver;

// ---------------------------------------------------------------------------
// Fake entity builder
// ---------------------------------------------------------------------------
function makeFakeBone(name) {
    return {
        name: name,
        _euler: {
            x: 0,
            y: 0,
            z: 0
        },
        getLocalEulerAngles() {
            return {
                x: this._euler.x,
                y: this._euler.y,
                z: this._euler.z
            };
        },
        setLocalEulerAngles(x, y, z) {
            this._euler.x = x; this._euler.y = y; this._euler.z = z;
        },
        getLocalScale() {
            return {
                x: 1,
                y: 1,
                z: 1
            };
        },
        setLocalScale() {}
    };
}

function makeFakeEntity(boneNames) {
    const bones = boneNames.map(makeFakeBone);
    const meshInstance = {
        skinInstance: {
            bones: bones
        }
    };
    const renderComponent = {
        meshInstances: [meshInstance]
    };
    return {
        name: 'FakeModel',
        findComponents(kind) {
            if (kind === 'render') return [renderComponent];
            return [];
        },
        render: renderComponent,
        _rigBones: null,
        _bindPose: null,
        _driverRigCache: null
    };
}

// ---------------------------------------------------------------------------
// Skenario 1: cache hit — collectRigFromEntity hanya dipanggil sekali
// ---------------------------------------------------------------------------
(function testCacheHit() {
    collectCallCount = 0;
    const entity = makeFakeEntity([
        'J_Bip_C_Hips', 'J_Bip_C_Spine', 'J_Bip_C_Chest',
        'J_Bip_C_Neck', 'J_Bip_C_Head'
    ]);

    for (let i = 0; i < 60; i++) {
        cd._getRigForDriver(entity);
    }

    assert.strictEqual(collectCallCount, 1,
        'collectRigFromEntity harus dipanggil 1x untuk 60 panggilan (cache hit), aktual: ' + collectCallCount);
    assert.strictEqual(lastCollectEntity, entity);
    console.log('✓ testCacheHit passed (1 collect call untuk 60 lookup)');
})();

// ---------------------------------------------------------------------------
// Skenario 2: indeks bone tersedia dan benar
// ---------------------------------------------------------------------------
(function testBoneIndices() {
    const entity = makeFakeEntity([
        'J_Bip_C_Hips',
        'J_Bip_C_Spine',
        'J_Bip_C_Chest',
        'J_Bip_C_Neck',
        'J_Bip_C_Head',
        'J_Bip_L_UpperLeg',
        'J_Bip_R_UpperLeg',
        'J_Bip_L_UpperArm',
        'J_Bip_R_UpperArm'
    ]);
    const rig = cd._getRigForDriver(entity);

    assert.ok(rig._idx, 'rig._idx harus ada');
    // chest keyword: ['chest', 'spine', 'upperchest'] — first match pada bone index 2 (Chest)
    // TAPI findIndex akan match 'J_Bip_C_Spine' (index 1) lebih dulu karena includes('spine')
    // Perilaku ini identik dengan versi lama; test hanya memastikan indeks konsisten.
    assert.ok(rig._idx.chest >= 0, 'chest index harus ditemukan');
    assert.ok(rig._idx.spine >= 0, 'spine index harus ditemukan');
    assert.ok(rig._idx.head >= 0, 'head index harus ditemukan');
    assert.ok(rig._idx.legL >= 0, 'legL index harus ditemukan');
    assert.ok(rig._idx.legR >= 0, 'legR index harus ditemukan');
    assert.ok(rig._idx.armL >= 0, 'armL index harus ditemukan');
    assert.ok(rig._idx.armR >= 0, 'armR index harus ditemukan');

    // Pastikan indeks menunjuk ke bone yang benar
    assert.strictEqual(rig.bones[rig._idx.head].name, 'J_Bip_C_Head');
    assert.strictEqual(rig.bones[rig._idx.legL].name, 'J_Bip_L_UpperLeg');
    assert.strictEqual(rig.bones[rig._idx.legR].name, 'J_Bip_R_UpperLeg');
    console.log('✓ testBoneIndices passed (semua indeks menunjuk ke bone yang benar)');
})();

// ---------------------------------------------------------------------------
// Skenario 3: invalidasi via _driverRigCache = null (dipicu attach)
// ---------------------------------------------------------------------------
(function testInvalidationViaAttach() {
    collectCallCount = 0;
    const entity = makeFakeEntity(['J_Bip_C_Spine', 'J_Bip_C_Head']);

    cd._getRigForDriver(entity);
    assert.strictEqual(collectCallCount, 1, 'pertama harus 1x');

    // Simulasi attachDriverToSelected: reset cache
    entity._driverRigCache = null;
    cd._getRigForDriver(entity);
    assert.strictEqual(collectCallCount, 2, 'setelah invalidasi harus 2x total');
    console.log('✓ testInvalidationViaAttach passed');
})();

// ---------------------------------------------------------------------------
// Skenario 4: invalidasi via _rigBones berubah (re-import / ganti model)
// ---------------------------------------------------------------------------
(function testInvalidationViaRigBonesChange() {
    collectCallCount = 0;
    const entity = makeFakeEntity(['J_Bip_C_Spine', 'J_Bip_C_Head']);

    cd._getRigForDriver(entity);
    assert.strictEqual(collectCallCount, 1);

    // Simulasi re-import: _rigBones diganti array baru oleh collectRigFromEntity
    // (cache lama punya bones.length=2; array baru juga length=2 tapi elemen beda)
    entity._rigBones = [makeFakeBone('J_Bip_C_Spine'),
        makeFakeBone('J_Bip_C_Head')];
    cd._getRigForDriver(entity);
    assert.strictEqual(collectCallCount, 2,
        'setelah _rigBones berubah (bone[0] beda) harus re-collect');
    console.log('✓ testInvalidationViaRigBonesChange passed');
})();

// ---------------------------------------------------------------------------
// Skenario 5: updateProceduralAnimation tidak memicu findBoneIndexByKeywords
//             berulang (indeks dipakai dari cache)
// ---------------------------------------------------------------------------
(function testUpdateLoopUsesCachedIndices() {
    collectCallCount = 0;
    const entity = makeFakeEntity([
        'J_Bip_C_Hips', 'J_Bip_C_Spine', 'J_Bip_C_Chest',
        'J_Bip_C_Neck', 'J_Bip_C_Head',
        'J_Bip_L_UpperLeg', 'J_Bip_R_UpperLeg',
        'J_Bip_L_UpperArm', 'J_Bip_R_UpperArm'
    ]);

    // Set sebagai selected via window.S supaya updateProceduralAnimation bisa ambil
    global.window.S = {
        selected: entity
    };

    // Panggil sekali untuk bangun cache
    cd._getRigForDriver(entity);
    const baselineCollects = collectCallCount;

    // Simulasi 60 frame update
    for (let i = 0; i < 60; i++) {
        cd._updateProceduralAnimation(0.016);
    }

    assert.strictEqual(collectCallCount, baselineCollects,
        'updateProceduralAnimation tidak boleh memicu collectRigFromEntity baru (pakai cache)');
    console.log('✓ testUpdateLoopUsesCachedIndices passed (60 frame update = 0 collect baru)');
})();

// ---------------------------------------------------------------------------
// Skenario 6: prioritas keyword — Neck yang lebih awal di array tidak boleh
// mengalahkan Head; nama UniVRM/MToon L/R UpperLeg & UpperArm tetap dikenali;
// chest mengutamakan Chest ketimbang Spine.
// ---------------------------------------------------------------------------
(function testKeywordPriority() {
    const entity = makeFakeEntity([
        'J_Bip_C_Neck',
        'J_Bip_C_Head',
        'J_Bip_L_UpperLeg',
        'J_Bip_R_UpperLeg',
        'J_Bip_L_UpperArm',
        'J_Bip_R_UpperArm',
        'J_Bip_C_Spine',
        'J_Bip_C_Chest'
    ]);
    const rig = cd._getRigForDriver(entity);

    assert.strictEqual(rig.bones[rig._idx.head].name, 'J_Bip_C_Head',
        'head harus menunjuk Head, bukan Neck walaupun Neck lebih awal di array');
    assert.strictEqual(rig.bones[rig._idx.legL].name, 'J_Bip_L_UpperLeg');
    assert.strictEqual(rig.bones[rig._idx.legR].name, 'J_Bip_R_UpperLeg');
    assert.strictEqual(rig.bones[rig._idx.armL].name, 'J_Bip_L_UpperArm');
    assert.strictEqual(rig.bones[rig._idx.armR].name, 'J_Bip_R_UpperArm');
    assert.ok(rig._idx.chest >= 0, 'chest index harus ditemukan');
    assert.ok(rig.bones[rig._idx.chest].name.includes('Chest'),
        'chest harus mengutamakan Chest dibanding Spine');
    assert.ok(rig.bones[rig._idx.spine].name.includes('Spine'),
        'spine harus menunjuk Spine');
    console.log('✓ testKeywordPriority passed (head > Neck; varian upperleg/upperarm & chest priority cocok)');
})();

console.log('All Character Driver cache unit tests passed successfully!');