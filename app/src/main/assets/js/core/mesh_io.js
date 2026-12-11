/* ===== VTuber Forge — js/core/mesh_io.js ===== */
// Pembaca geometri mesh yang tahan terhadap PlayCanvas 2.x (WebGL/WebGPU).
//
// Masalah: pada PlayCanvas 2.24, `mesh.getPositions()/getNormals()/getUvs()/getIndices()`
// melempar TypeError ("Cannot set properties of undefined (setting 'length')") untuk mesh
// apa pun — termasuk primitive bawaan dan mesh hasil `setPositions()`. Akibatnya Export OBJ,
// Smooth Mesh, Split Connected, Split Material, dan Vertex Editor semuanya mati.
//
// Solusi: modul ini membaca langsung dari `mesh.vertexBuffer.storage` (ArrayBuffer) memakai
// deskriptor `mesh.vertexBuffer.format.elements`, lalu menambal method bawaan pc.Mesh.
// Setiap penulisan (`setPositions`, dll.) juga dicerminkan ke `mesh._vtfCpu` supaya nilai
// terbaca kembali walau buffer GPU belum sinkron.

(function () {
    'use strict';

    if (typeof pc === 'undefined' || !pc.Mesh) {
        console.warn('[mesh_io] PlayCanvas belum tersedia, pembaca mesh dilewati.');
        return;
    }

    const SEMANTIC_MAP = {
        POSITION: pc.SEMANTIC_POSITION,
        NORMAL: pc.SEMANTIC_NORMAL,
        TEXCOORD0: pc.SEMANTIC_TEXCOORD0,
        TEXCOORD1: pc.SEMANTIC_TEXCOORD1,
        COLOR: pc.SEMANTIC_COLOR
    };

    const DT = {
        INT8: 0,
        UINT8: 1,
        INT16: 2,
        UINT16: 3,
        INT32: 4,
        UINT32: 5,
        FLOAT32: 6
    };

    function readScalar(view, offset, dataType, normalize, isInt) {
        switch (dataType) {
            case DT.INT8: {
                const v = view.getInt8(offset);
                return normalize ? Math.max(v / 127, -1) : v;
            }
            case DT.UINT8: {
                const v = view.getUint8(offset);
                return normalize ? v / 255 : v;
            }
            case DT.INT16: {
                const v = view.getInt16(offset, true);
                return normalize ? Math.max(v / 32767, -1) : v;
            }
            case DT.UINT16: {
                const v = view.getUint16(offset, true);
                return normalize ? v / 65535 : v;
            }
            case DT.INT32: {
                const v = view.getInt32(offset, true);
                return normalize ? Math.max(v / 2147483647, -1) : v;
            }
            case DT.UINT32: {
                const v = view.getUint32(offset, true);
                return normalize ? v / 4294967295 : v;
            }
            case DT.FLOAT32:
            default:
                return view.getFloat32(offset, true);
        }
    }

    function elementBytes(dataType) {
        switch (dataType) {
            case DT.INT8:
            case DT.UINT8:
                return 1;
            case DT.INT16:
            case DT.UINT16:
                return 2;
            default:
                return 4;
        }
    }

    /**
     * Membaca satu elemen vertex (POSITION/NORMAL/TEXCOORD0/...) menjadi Float32Array datar.
     */
    function readVertexElement(mesh, semanticName, wantedComponents) {
        if (!mesh) return null;

        // 1. Cermin CPU dari penulisan kita sendiri (paling akurat & cepat)
        if (mesh._vtfCpu && mesh._vtfCpu[semanticName]) {
            const arr = mesh._vtfCpu[semanticName];
            return wantedComponents ? sliceComponents(arr, wantedComponents) : arr;
        }

        // 2. Baca langsung dari ArrayBuffer vertex
        const vb = mesh.vertexBuffer;
        const fmt = vb && vb.format;
        const storage = vb && vb.storage;
        if (!fmt || !storage || !(storage instanceof ArrayBuffer)) return null;

        const semantic = SEMANTIC_MAP[semanticName];
        let el = null;
        const els = fmt.elements || [];
        for (let i = 0; i < els.length; i++) {
            const e = els[i];
            if (!e) continue;
            if (semantic !== undefined && e.nameId === semantic) { el = e; break; }
            if (String(e.name || '').toUpperCase() === semanticName) { el = e; break; }
        }
        if (!el) return null;

        const nc = Number(el.numComponents) || 3;
        const numVertices = Number(vb.numVertices) || 0;
        if (numVertices <= 0) return null;

        const stride = fmt.interleaved ? Number(fmt.size) || 0 : (Number(el.size) || nc * elementBytes(el.dataType));
        const compBytes = elementBytes(el.dataType);
        const rowBytes = nc * compBytes;
        if (stride < rowBytes) return null;

        const out = new Float32Array(numVertices * nc);
        const view = new DataView(storage);
        const normalize = !!el.normalize;
        const dataType = el.dataType === undefined ? DT.FLOAT32 : Number(el.dataType);
        const total = storage.byteLength;

        for (let v = 0; v < numVertices; v++) {
            const rowOffset = Number(el.offset || 0) + v * stride;
            for (let c = 0; c < nc; c++) {
                const byteOffset = rowOffset + c * compBytes;
                if (byteOffset + compBytes > total) break;
                out[v * nc + c] = readScalar(view, byteOffset, dataType, normalize, false);
            }
        }
        return out;
    }

    function sliceComponents(arr, wanted) {
        if (!arr) return null;
        const srcNc = (arr.length % wanted === 0) ? wanted : Math.max(1, Math.floor(arr.length / Math.max(1, Math.round(arr.length / wanted))));
        if (srcNc === wanted) return arr;
        const count = Math.floor(arr.length / srcNc);
        const out = new Float32Array(count * wanted);
        for (let i = 0; i < count; i++) {
            for (let c = 0; c < wanted; c++) {
                out[i * wanted + c] = arr[i * srcNc + c] || 0;
            }
        }
        return out;
    }

    function readIndices(mesh) {
        if (!mesh) return null;
        if (mesh._vtfCpu && mesh._vtfCpu.__indices) return mesh._vtfCpu.__indices;

        const ib = mesh.indexBuffer;
        if (!ib || !ib.storage) return null;
        const storage = ib.storage;
        const bpe = Number(ib.bytesPerElement) || 2;
        const count = Number(ib.numIndices) || (storage instanceof ArrayBuffer ? Math.floor(storage.byteLength / bpe) : 0);
        if (count <= 0) return null;

        const out = new Uint32Array(count);
        if (storage instanceof ArrayBuffer) {
            const view = new DataView(storage);
            for (let i = 0; i < count; i++) {
                const off = i * bpe;
                if (off + bpe > storage.byteLength) break;
                out[i] = bpe === 4 ? view.getUint32(off, true) : view.getUint16(off, true);
            }
        } else if (storage.length) {
            for (let i = 0; i < count && i < storage.length; i++) out[i] = storage[i];
        } else {
            return null;
        }
        return out;
    }

    function mirrorWrite(mesh, key, arr) {
        if (!mesh || !arr) return;
        if (!mesh._vtfCpu) mesh._vtfCpu = {};
        mesh._vtfCpu[key] = (arr instanceof Float32Array) ? arr : Float32Array.from(arr);
    }

    const proto = pc.Mesh.prototype;
    const originals = {
        setPositions: proto.setPositions,
        setNormals: proto.setNormals,
        setUvs: proto.setUvs,
        setIndices: proto.setIndices,
        setVertexStream: proto.setVertexStream
    };

    // --- Tulis: cerminkan ke CPU ---
    proto.setPositions = function (positions) {
        mirrorWrite(this, 'POSITION', positions);
        return originals.setPositions ? originals.setPositions.call(this, positions) : undefined;
    };

    proto.setNormals = function (normals) {
        mirrorWrite(this, 'NORMAL', normals);
        return originals.setNormals ? originals.setNormals.call(this, normals) : undefined;
    };

    proto.setUvs = function (channel, uvs) {
        mirrorWrite(this, channel === 1 ? 'TEXCOORD1' : 'TEXCOORD0', uvs);
        return originals.setUvs ? originals.setUvs.call(this, channel, uvs) : undefined;
    };

    proto.setIndices = function (indices) {
        if (indices) {
            if (!this._vtfCpu) this._vtfCpu = {};
            this._vtfCpu.__indices = (indices instanceof Uint32Array) ? indices : Uint32Array.from(indices);
        }
        return originals.setIndices ? originals.setIndices.call(this, indices) : undefined;
    };

    proto.setVertexStream = function (semantic, data, components, dataType, normalize) {
        // Petakan semantic numerik ke nama agar pembaca mengetahui isinya.
        let key = null;
        if (semantic === pc.SEMANTIC_POSITION) key = 'POSITION';
        else if (semantic === pc.SEMANTIC_NORMAL) key = 'NORMAL';
        else if (semantic === pc.SEMANTIC_TEXCOORD0) key = 'TEXCOORD0';
        else if (semantic === pc.SEMANTIC_TEXCOORD1) key = 'TEXCOORD1';
        if (key) mirrorWrite(this, key, data);
        return originals.setVertexStream
            ? originals.setVertexStream.call(this, semantic, data, components, dataType, normalize)
            : undefined;
    };

    // --- Baca: implementasi pengganti ---
    proto.getPositions = function () {
        const data = readVertexElement(this, 'POSITION', 3);
        return data ? data : new Float32Array(0);
    };

    proto.getNormals = function () {
        const data = readVertexElement(this, 'NORMAL', 3);
        return data ? data : null;
    };

    proto.getUvs = function (channel) {
        const data = readVertexElement(this, channel === 1 ? 'TEXCOORD1' : 'TEXCOORD0', 2);
        return data ? data : null;
    };

    proto.getIndices = function () {
        const data = readIndices(this);
        return data ? data : new Uint32Array(0);
    };

    // --- Kompatibilitas API PlayCanvas 2.x yang dihapus ---
    // `pc.BoundingBox.fromMesh()` tidak ada lagi di PC 2.x; banyak modul (smooth, split,
    // vertex editor, recovery GPU) masih memakainya.
    if (pc.BoundingBox && typeof pc.BoundingBox.fromMesh !== 'function') {
        pc.BoundingBox.fromMesh = function (mesh) {
            const box = new pc.BoundingBox();
            const pos = readVertexElement(mesh, 'POSITION', 3);
            if (!pos || pos.length < 3) {
                box.setMinMax(new pc.Vec3(0, 0, 0), new pc.Vec3(0, 0, 0));
                return box;
            }
            const min = new pc.Vec3(Infinity, Infinity, Infinity);
            const max = new pc.Vec3(-Infinity, -Infinity, -Infinity);
            for (let i = 0; i < pos.length; i += 3) {
                const x = pos[i], y = pos[i + 1], z = pos[i + 2];
                if (x < min.x) min.x = x;
                if (y < min.y) min.y = y;
                if (z < min.z) min.z = z;
                if (x > max.x) max.x = x;
                if (y > max.y) max.y = y;
                if (z > max.z) max.z = z;
            }
            box.setMinMax(min, max);
            return box;
        };
    }

    // `mesh.calculateNormals()` dihapus; beberapa modul masih memanggilnya.
    if (typeof proto.calculateNormals !== 'function') {
        proto.calculateNormals = function () {
            const pos = readVertexElement(this, 'POSITION', 3);
            const idx = readIndices(this);
            if (!pos || pos.length < 9) return;
            if (typeof pc.calculateNormals !== 'function') return;
            const indexList = (idx && idx.length >= 3)
                ? Array.from(idx)
                : Array.from({ length: Math.floor(pos.length / 3) }, (_, k) => k);
            try {
                const normals = pc.calculateNormals(Array.from(pos), indexList);
                if (normals && normals.length) this.setNormals(Float32Array.from(normals));
            } catch (e) {
                console.warn('[mesh_io] calculateNormals fallback gagal:', e && e.message);
            }
        };
    }

    const api = {
        readPositions: function (mesh) { return readVertexElement(mesh, 'POSITION', 3); },
        readNormals: function (mesh) { return readVertexElement(mesh, 'NORMAL', 3); },
        readUvs: function (mesh, ch) { return readVertexElement(mesh, ch === 1 ? 'TEXCOORD1' : 'TEXCOORD0', 2); },
        readIndices: readIndices,
        hasCpuData: function (mesh) { return !!(mesh && mesh._vtfCpu && mesh._vtfCpu.POSITION); },
        getBasePositions: function (mesh) {
            if (!mesh) return null;
            if (!mesh._vtfBasePositions) {
                const p = readVertexElement(mesh, 'POSITION', 3);
                if (!p) return null;
                mesh._vtfBasePositions = new Float32Array(p);
            }
            return mesh._vtfBasePositions;
        },
        resetBasePositions: function (mesh) {
            if (mesh) delete mesh._vtfBasePositions;
        }
    };

    window.VtfMeshIO = api;
    console.log('[mesh_io] Reader mesh PlayCanvas 2.x aktif.');
})();
