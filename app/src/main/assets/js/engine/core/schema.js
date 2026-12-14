/* ===== VTuber Forge — tools/vtf-engine/src/schema.js =====
 * Skema dokumen tunggal `vtf-engine/2`.
 *
 * Sebelumnya ada dua format yang hidup berdampingan:
 *   1. array snapshot entitas (dipakai undo/redo + saveState)
 *   2. JSON scene `.json` yang ditulis triggerSaveScene()
 * Keduanya berisi info yang sama dengan nama field berbeda, sehingga undo dan
 * file simpan bisa "berbeda isi" untuk scene yang sama.
 *
 * Sekarang SEMUA jalur memakai satu dokumen:
 *   { schema, meta, scene, root, nodes[], materials[], assets[] }
 * `migrateLegacy()` menerima format lama (array) supaya file lama tetap bisa dibuka.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;
    var SCHEMA = 'vtf-engine/2';
    var ENGINE_VERSION = '2.0.0';

    function num(v, dflt) {
        var n = Number(v);
        return isFinite(n) ? n : dflt;
    }

    function vec3(v, dflt) {
        // Warna hex (#rrggbb / #rgb) dipakai di seluruh API publik (skill, MCP,
        // CLI). Dulu string diabaikan diam-diam sehingga objek tampil ungu
        // default — bug yang sulit dilihat karena tidak ada error.
        if (typeof v === 'string') {
            var hex = v.trim().replace(/^#/, '');
            if (/^[0-9a-f]{3}$/i.test(hex)) {
                hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
            }
            if (/^[0-9a-f]{6}$/i.test(hex)) {
                return [
                    parseInt(hex.slice(0, 2), 16) / 255,
                    parseInt(hex.slice(2, 4), 16) / 255,
                    parseInt(hex.slice(4, 6), 16) / 255,
                ];
            }
        }
        if (Array.isArray(v) && v.length >= 3) {
            return [num(v[0], dflt[0]), num(v[1], dflt[1]), num(v[2], dflt[2])];
        }
        if (v && typeof v.x === 'number') {
            return [num(v.x, dflt[0]), num(v.y, dflt[1]), num(v.z, dflt[2])];
        }
        return [dflt[0], dflt[1], dflt[2]];
    }

    var idCounter = 0;
    function newId(prefix) {
        idCounter = (idCounter + 1) % 1e9;
        return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + idCounter.toString(36);
    }

    function defaultTransform() {
        return { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
    }

    function defaultMaterial(over) {
        var m = {
            id: (over && over.id) || newId('mat'),
            name: (over && over.name) || 'Material',
            diffuse: [0.68, 0.32, 0.92],
            gloss: 0.45,
            metalness: 0.0,
            opacity: 1,
            emissive: [0, 0, 0],
            texture: null,
            unlit: false
        };
        if (over) {
            if (over.diffuse) m.diffuse = vec3(over.diffuse, [0.68, 0.32, 0.92]);
            if (over.color) m.diffuse = vec3(over.color, m.diffuse);
            if (over.gloss !== undefined) m.gloss = num(over.gloss, m.gloss);
            if (over.roughness !== undefined) m.gloss = 1 - num(over.roughness, 0.55);
            if (over.metalness !== undefined) m.metalness = num(over.metalness, m.metalness);
            if (over.opacity !== undefined) m.opacity = num(over.opacity, 1);
            if (over.emissive) m.emissive = vec3(over.emissive, [0, 0, 0]);
            if (over.name) m.name = String(over.name);
            if (over.texture !== undefined) m.texture = over.texture;
            if (over.unlit !== undefined) m.unlit = !!over.unlit;
        }
        return m;
    }

    /**
     * Node = satu objek scene. Tipe geometri disimpan sebagai `geometry.kind`
     * sehingga adapter PlayCanvas & engine Rust bisa membaca spesifikasi yang sama.
     */
    function makeNode(spec) {
        spec = spec || {};
        var node = {
            id: spec.id || newId('node'),
            name: spec.name || 'Object',
            type: spec.type || (spec.geometry && spec.geometry.kind) || 'group',
            parent: spec.parent || null,
            visible: spec.visible !== false,
            locked: !!spec.locked,
            tags: Array.isArray(spec.tags) ? spec.tags.slice() : [],
            transform: {
                position: vec3(spec.position || (spec.transform && spec.transform.position), [0, 0, 0]),
                rotation: vec3(spec.rotation || spec.rot || (spec.transform && spec.transform.rotation), [0, 0, 0]),
                scale: vec3(spec.scale || (spec.transform && spec.transform.scale), [1, 1, 1])
            },
            geometry: spec.geometry || (spec.type && spec.type !== 'group'
                ? { kind: spec.type === 'custom' ? 'custom' : spec.type, params: {} }
                : null),
            material: spec.material || null,
            morph: {
                names: (spec.morph && spec.morph.names) || spec.morphNames || [],
                weights: (spec.morph && spec.morph.weights) || spec.morphWeights || []
            },
            rig: spec.rig || null,
            mesh: spec.mesh || null,          // data mesh mentah (custom/import)
            ext: spec.ext || {},             // field masa depan yang harus tetap utuh
            flags: Object.assign({
                animSpin: false,
                animPulse: false,
                animWobble: false,
                isBoneHelper: false,
                isSkinned: false,
                isAvatarRoot: false
            }, spec.flags || {})
        };
        return node;
    }

    /**
     * Versi `makeNode` yang menulis ke objek yang sudah ada.
     *
     * Kenapa: menghapus 200 node lalu undo/redo berulang membuat ratusan
     * objek node berumur pendek. Dengan menulis ulang ke objek daur-ulang
     * (lihat engine/core/perf.js → ObjectPool) kita memangkas alokasi pada
     * jalur yang paling sering memicu GC di tengah drag kamera.
     *
     * Semua field ditimpa, dan array di-reset panjangnya, sehingga tidak ada
     * sisa data node lama (tag, morph, parent) yang bocor ke node baru.
     */
    function makeNodeInto(spec, target) {
        spec = spec || {};
        var node = target || {};
        node.id = spec.id || newId('node');
        node.name = spec.name || 'Object';
        node.type = spec.type || (spec.geometry && spec.geometry.kind) || 'group';
        node.parent = spec.parent || null;
        node.visible = spec.visible !== false;
        node.locked = !!spec.locked;

        node.tags = node.tags || [];
        node.tags.length = 0;
        (Array.isArray(spec.tags) ? spec.tags : []).forEach(function (t) { node.tags.push(t); });

        node.transform = node.transform || {};
        node.transform.position = vec3(spec.position || (spec.transform && spec.transform.position), [0, 0, 0]);
        node.transform.rotation = vec3(spec.rotation || spec.rot || (spec.transform && spec.transform.rotation), [0, 0, 0]);
        node.transform.scale = vec3(spec.scale || (spec.transform && spec.transform.scale), [1, 1, 1]);

        node.geometry = spec.geometry || (spec.type && spec.type !== 'group'
            ? { kind: spec.type === 'custom' ? 'custom' : spec.type, params: {} }
            : null);
        node.material = spec.material || null;

        node.morph = node.morph || {};
        node.morph.names = ((spec.morph && spec.morph.names) || spec.morphNames || []).slice();
        node.morph.weights = ((spec.morph && spec.morph.weights) || spec.morphWeights || []).slice();

        node.rig = spec.rig || null;
        node.mesh = spec.mesh || null;
        node.ext = spec.ext || {};

        node.flags = node.flags || {};
        var flags = {
            animSpin: false,
            animPulse: false,
            animWobble: false,
            isBoneHelper: false,
            isSkinned: false,
            isAvatarRoot: false
        };
        Object.assign(flags, spec.flags || {});
        Object.assign(node.flags, flags);
        return node;
    }

    function createDocument(opts) {
        opts = opts || {};
        return {
            schema: SCHEMA,
            meta: Object.assign({
                app: 'vtuber-forge',
                engine: ENGINE_VERSION,
                created: new Date().toISOString(),
                modified: new Date().toISOString(),
                units: 'meters',
                revision: 0
            }, opts.meta || {}),
            scene: Object.assign({
                id: opts.sceneId || newId('scene'),
                name: opts.name || 'Untitled',
                ambient: [0.65, 0.65, 0.65],
                background: [0.11, 0.13, 0.18],
                camera: { position: [0, 1.35, 3.6], target: [0, 1.0, 0], fov: 45 }
            }, opts.scene || {}),
            root: opts.root || 'root',
            nodes: Array.isArray(opts.nodes) ? opts.nodes : [],
            materials: Array.isArray(opts.materials) && opts.materials.length
                ? opts.materials
                : [defaultMaterial({ id: 'mat-default', name: 'Default' })],
            assets: Array.isArray(opts.assets) ? opts.assets : []
        };
    }

    function isDocument(v) {
        return !!(v && typeof v === 'object' && !Array.isArray(v) && v.schema === SCHEMA && Array.isArray(v.nodes));
    }

    function looksLikeDocument(v) {
        return !!(v && typeof v === 'object' && !Array.isArray(v) && typeof v.schema === 'string' && v.schema.indexOf('vtf-engine/') === 0);
    }

    /**
     * Normalisasi dokumen: field hilang diisi, angka aneh diperbaiki, duplikat id dibuang.
     * Selalu mengembalikan dokumen baru (tidak memutasi input).
     */
    function normalizeDocument(doc) {
        if (!looksLikeDocument(doc)) throw new Error('Bukan dokumen vtf-engine');
        var out = createDocument({
            scene: doc.scene,
            name: doc.scene && doc.scene.name,
            root: doc.root || 'root'
        });
        out.schema = SCHEMA;
        out.meta = Object.assign(out.meta, doc.meta || {}, { schema: SCHEMA });
        out.nodes = [];
        var seen = Object.create(null);

        (doc.nodes || []).forEach(function (raw) {
            if (!raw || typeof raw !== 'object') return;
            var node = makeNode(raw);
            if (seen[node.id]) node.id = newId('node');
            seen[node.id] = true;
            node.transform.position = vec3(node.transform.position, [0, 0, 0]);
            node.transform.rotation = vec3(node.transform.rotation, [0, 0, 0]);
            node.transform.scale = vec3(node.transform.scale, [1, 1, 1]);
            if (node.material && typeof node.material === 'object') {
                node.material = node.material.id || node.material.name || null;
            }
            out.nodes.push(node);
        });

        out.materials = (doc.materials || []).map(function (m) {
            return defaultMaterial(m);
        });
        if (out.materials.length === 0) {
            out.materials.push(defaultMaterial({ id: 'mat-default', name: 'Default' }));
        }
        var matIds = Object.create(null);
        out.materials.forEach(function (m) { matIds[m.id] = true; });
        out.nodes.forEach(function (n) {
            if (n.material && !matIds[n.material]) n.material = null;
        });

        out.root = doc.root || 'root';
        if (out.root !== 'root' && !out.nodes.some(function (n) { return n.id === out.root; })) {
            out.root = 'root';
        }
        return out;
    }

    /**
     * Migrasi format lama (array snapshot entitas) -> dokumen v2.
     * Field `pos/rot/scale/rough/metal/morphNames` dipetakan ke skema baru.
     */
    function migrateLegacy(arr, opts) {
        opts = opts || {};
        var doc = createDocument({ name: opts.name || 'Imported legacy scene' });
        doc.meta.migratedFrom = 'legacy-array';
        var mat = defaultMaterial({ id: 'mat-legacy-0', name: 'Legacy Material' });
        doc.materials = [mat];

        (arr || []).forEach(function (item, i) {
            if (!item || typeof item !== 'object') return;
            var node = makeNode({
                name: item.name || ('Obj-' + (i + 1)),
                type: item.type || 'box',
                position: item.pos || item.position,
                rotation: item.rot || item.rotation,
                scale: item.scale,
                tags: item.tags || [],
                geometry: item.type && item.type !== 'custom' && item.type !== 'asset'
                    ? { kind: item.type, params: {} }
                    : (item.meshDataArr || item.hasMeshCache ? { kind: 'custom', params: {} } : null),
                material: mat.id,
                morphNames: item.morphNames || [],
                morphWeights: item.morphWeights || [],
                flags: {
                    animSpin: !!item.animSpin,
                    animPulse: !!item.animPulse,
                    animWobble: !!item.animWobble,
                    isSkinned: !!(item.hasSkeleton || item.isVrmOrGlb)
                }
            });
            if (Array.isArray(item.color)) {
                // warna legacy per objek -> material turunan agar tidak hilang
                var m2 = defaultMaterial({
                    id: 'mat-legacy-' + (i + 1),
                    name: node.name + ' Mat',
                    diffuse: item.color,
                    gloss: num(item.rough, 0.5),
                    metalness: num(item.metal, 0)
                });
                doc.materials.push(m2);
                node.material = m2.id;
            }
            if (Array.isArray(item.boneStates) && item.boneStates.length) {
                node.rig = { boneStates: item.boneStates, hasSkeleton: true, bones: [] };
            }
            if (item.sourceFileName) node.tags.push('source:' + item.sourceFileName);
            doc.nodes.push(node);
        });

        return doc;
    }

    /**
     * Konversi dokumen v2 -> array snapshot gaya lama.
     * Dipakai HANYA oleh adapter PlayCanvas untuk membangun ulang entitas,
     * supaya tidak ada dua jalur penyimpanan (hanya satu arah konversi runtime).
     */
    function toLegacyNodes(doc) {
        var mats = Object.create(null);
        (doc.materials || []).forEach(function (m) { mats[m.id] = m; });
        return (doc.nodes || []).map(function (n) {
            var m = n.material ? mats[n.material] : null;
            return {
                name: n.name,
                type: (n.geometry && n.geometry.kind) || 'box',
                pos: n.transform.position,
                rot: n.transform.rotation,
                scale: n.transform.scale,
                color: m ? m.diffuse : [0.5, 0.5, 0.5],
                hasTex: !!(m && m.texture),
                rough: m ? m.gloss : 0.5,
                metal: m ? m.metalness : 0,
                opacity: m ? m.opacity : 1,
                morphNames: n.morph.names,
                morphWeights: n.morph.weights,
                meshDataArr: (n.mesh && n.mesh.meshDataArr) || [],
                hasMeshCache: !!(n.mesh && n.mesh.meshDataArr && n.mesh.meshDataArr.length),
                type: (n.geometry && n.geometry.kind === 'custom')
                    ? 'custom'
                    : ((n.geometry && n.geometry.kind) || (n.type === 'group' ? 'group' : 'box')),
                boneStates: (n.rig && n.rig.boneStates) || [],
                hasSkeleton: !!(n.rig && n.rig.hasSkeleton) || !!n.flags.isSkinned,
                isVrmOrGlb: !!n.flags.isSkinned,
                animSpin: !!n.flags.animSpin,
                animPulse: !!n.flags.animPulse,
                animWobble: !!n.flags.animWobble,
                isAvatarRoot: !!n.flags.isAvatarRoot,
                isBoneHelper: !!n.flags.isBoneHelper,
                _id: n.id
            };
        });
    }

    function validateDocument(doc) {
        var errors = [];
        var warns = [];
        if (!looksLikeDocument(doc)) errors.push('schema bukan vtf-engine/2');
        if (!Array.isArray(doc.nodes)) errors.push('nodes bukan array');
        var ids = Object.create(null);
        (doc.nodes || []).forEach(function (n, i) {
            if (!n.id) errors.push('node[' + i + '] tanpa id');
            else if (ids[n.id]) errors.push('id duplikat: ' + n.id);
            ids[n.id] = true;
            if (!Array.isArray(n.transform.position) || n.transform.position.length !== 3) {
                errors.push('node ' + n.name + ': transform.position tidak valid');
            }
            if (!n.name) warns.push('node[' + i + '] tanpa nama');
        });
        var matIds = Object.create(null);
        (doc.materials || []).forEach(function (m) {
            if (!m.id) errors.push('material tanpa id');
            if (matIds[m.id]) errors.push('id material duplikat: ' + m.id);
            matIds[m.id] = true;
        });
        (doc.nodes || []).forEach(function (n) {
            if (n.material && !matIds[n.material]) errors.push('node ' + n.name + ' menunjuk material hilang: ' + n.material);
            if (n.parent && n.parent !== 'root' && !ids[n.parent]) errors.push('node ' + n.name + ' parent hilang: ' + n.parent);
        });
        return { ok: errors.length === 0, errors: errors, warnings: warns };
    }

    var api = {
        SCHEMA: SCHEMA,
        ENGINE_VERSION: ENGINE_VERSION,
        createDocument: createDocument,
        makeNode: makeNode,
        defaultMaterial: defaultMaterial,
        normalizeDocument: normalizeDocument,
        migrateLegacy: migrateLegacy,
        toLegacyNodes: toLegacyNodes,
        validateDocument: validateDocument,
        isDocument: isDocument,
        looksLikeDocument: looksLikeDocument,
        newId: newId,
        vec3: vec3
    };

    api.makeNodeInto = makeNodeInto;

    if (isNode) module.exports = api;
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.schema = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
