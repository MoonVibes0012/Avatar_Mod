/* ===== VTuber Forge — js/io/glb_loader.js ===== */
// Loader & Builder model .GLB / .VRM (Sparse/Normalized Accessors, Primitive Modes, 16-bit Joints, World Bounds, Rig & Animations)

(function () {
    'use strict';

    function getAppSafe() {
        if (typeof window.getPcApp === 'function') {
            try {
                const a = window.getPcApp();
                if (a) return a;
            } catch (e) {}
        }
        return (typeof window.app !== 'undefined' && window.app) ? window.app : null;
    }

    function getStateSafe() {
        if (typeof window.S !== 'undefined' && window.S) return window.S;
        if (!window.S) window.S = { objects: [], selected: null, cnt: 1 };
        return window.S;
    }

    function setGlbStatus(msg) {
        try {
            const el = document.getElementById('status');
            if (el) el.textContent = msg;
        } catch (e) {}
        if (typeof window.dbg === 'function') {
            try { window.dbg(msg); } catch (e) {}
        }
    }

    function clampByteRange(totalLength, offset, length) {
        const safeTotal = Math.max(0, Math.floor(Number(totalLength) || 0));
        const safeOffset = Math.max(0, Math.min(safeTotal, Math.floor(Number(offset) || 0)));
        const rawLen = Math.max(0, Math.floor(Number(length) || 0));
        const safeLen = Math.max(0, Math.min(rawLen, safeTotal - safeOffset));
        return { start: safeOffset, end: safeOffset + safeLen, length: safeLen };
    }

    function loadImageElement(srcUrl) {
        return new Promise((resolve) => {
            if (!srcUrl) return resolve(null);
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = srcUrl;
        });
    }

    function blobToDataUrl(blob) {
        return new Promise((resolve) => {
            try {
                const fr = new FileReader();
                fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : null);
                fr.onerror = () => resolve(null);
                fr.readAsDataURL(blob);
            } catch (e) {
                resolve(null);
            }
        });
    }

    function decodeDataUriToBytes(dataUri) {
        const commaIdx = dataUri.indexOf(',');
        if (commaIdx === -1) {
            throw new Error('Format data URI tekstur tidak valid.');
        }
        const meta = dataUri.slice(5, commaIdx);
        const payload = dataUri.slice(commaIdx + 1);
        const isBase64 = /;base64$/i.test(meta) || meta.toLowerCase().includes(';base64');
        const mimeMatch = meta.match(/^([^;]+)/);
        const mime = mimeMatch ? mimeMatch[1].trim().toLowerCase() : '';

        let bytes;
        if (isBase64) {
            const binStr = atob(payload.replace(/\s+/g, ''));
            bytes = new Uint8Array(binStr.length);
            for (let i = 0; i < binStr.length; i++) {
                bytes[i] = binStr.charCodeAt(i);
            }
        } else {
            const decoded = decodeURIComponent(payload);
            bytes = new Uint8Array(decoded.length);
            for (let i = 0; i < decoded.length; i++) {
                bytes[i] = decoded.charCodeAt(i) & 0xff;
            }
        }
        return { bytes: bytes, mime: mime };
    }

    function hasDdsMagic(bytes) {
        return Boolean(
            bytes &&
            bytes.length >= 4 &&
            bytes[0] === 0x44 && bytes[1] === 0x44 && bytes[2] === 0x53 && bytes[3] === 0x20
        );
    }

    function decodeGlbTextures(gltf, bin, graphicsDevice) {
        const textures = [];
        const textureErrors = [];
        if (!Array.isArray(gltf.images) || gltf.images.length === 0) {
            return Promise.resolve({ textures: textures, errors: textureErrors });
        }

        const tasks = [];
        for (let i = 0; i < gltf.images.length; i++) {
            const imgInfo = gltf.images[i];
            if (!imgInfo) continue;

            const imgLabel = imgInfo.name || ('Image_' + i);

            if (typeof imgInfo.uri === 'string' && imgInfo.uri.startsWith('data:')) {
                const texIndex = i;
                tasks.push((async () => {
                    let parsedUri = null;
                    try {
                        parsedUri = decodeDataUriToBytes(imgInfo.uri);
                    } catch (parseErr) {
                        textureErrors.push(`${imgLabel}: ${parseErr.message || parseErr}`);
                        return;
                    }

                    const mime = String(imgInfo.mimeType || parsedUri.mime || '').toLowerCase();
                    const isDds = mime.includes('dds') || hasDdsMagic(parsedUri.bytes);

                    if (isDds) {
                        if (!window.VtfDdsLoader || typeof window.VtfDdsLoader.createTexture !== 'function') {
                            textureErrors.push(`${imgLabel} (DDS data URI): Modul DDS Loader belum siap.`);
                            return;
                        }
                        try {
                            const ddsBuf = parsedUri.bytes.buffer.slice(
                                parsedUri.bytes.byteOffset,
                                parsedUri.bytes.byteOffset + parsedUri.bytes.byteLength
                            );
                            textures[texIndex] = window.VtfDdsLoader.createTexture(graphicsDevice, ddsBuf, imgLabel);
                        } catch (ddsErr) {
                            const errMsg = ddsErr && ddsErr.message ? ddsErr.message : String(ddsErr);
                            console.warn('DDS data URI decode error:', ddsErr);
                            textureErrors.push(`${imgLabel} (DDS): ${errMsg}`);
                        }
                        return;
                    }

                    const img = await loadImageElement(imgInfo.uri);
                    if (img) {
                        try {
                            const tex = new pc.Texture(graphicsDevice, {
                                mipmaps: true,
                                addressU: pc.ADDRESS_REPEAT,
                                addressV: pc.ADDRESS_REPEAT
                            });
                            tex.setSource(img);
                            textures[texIndex] = tex;
                        } catch (e) {
                            textureErrors.push(`${imgLabel}: Gagal membuat tekstur WebGL (${e.message || e}).`);
                        }
                    } else {
                        textureErrors.push(`${imgLabel}: Gagal mendekode data URI gambar.`);
                    }
                })());
                continue;
            }

            if (typeof imgInfo.uri === 'string' && imgInfo.uri.trim().length > 0) {
                textureErrors.push(
                    `${imgLabel}: Tekstur menggunakan URI eksternal ("${imgInfo.uri}") yang tidak tersedia saat mengimpor file tunggal. Harap kemas tekstur ke dalam GLB.`
                );
                continue;
            }

            if (imgInfo.bufferView === undefined) {
                textureErrors.push(`${imgLabel}: Definisi gambar tidak memiliki bufferView maupun data URI.`);
                continue;
            }
            if (!bin || !bin.buffer || !gltf.bufferViews || !gltf.bufferViews[imgInfo.bufferView]) {
                textureErrors.push(`${imgLabel}: bufferView #${imgInfo.bufferView} tidak ditemukan atau chunk BIN kosong.`);
                continue;
            }

            const bv = gltf.bufferViews[imgInfo.bufferView];
            const range = clampByteRange(bin.byteLength, bv.byteOffset || 0, bv.byteLength || 0);
            if (range.length <= 0) {
                textureErrors.push(`${imgLabel}: bufferView kosong atau di luar batas.`);
                continue;
            }

            const slice = bin.subarray(range.start, range.end);
            const mime = String(imgInfo.mimeType || 'image/png').toLowerCase();
            const isDds = mime.includes('dds') || hasDdsMagic(slice);

            if (isDds) {
                if (!window.VtfDdsLoader || typeof window.VtfDdsLoader.createTexture !== 'function') {
                    textureErrors.push(`${imgLabel} (DDS bufferView): Modul DDS Loader belum siap.`);
                    continue;
                }
                try {
                    const ddsBuf = slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
                    textures[i] = window.VtfDdsLoader.createTexture(graphicsDevice, ddsBuf, imgLabel);
                } catch (e) {
                    const errMsg = e && e.message ? e.message : String(e);
                    console.warn('DDS decode error:', e);
                    textureErrors.push(`${imgLabel} (DDS): ${errMsg}`);
                }
                continue;
            }

            const texIndex = i;
            tasks.push((async () => {
                const blob = new Blob([slice], { type: imgInfo.mimeType || 'image/png' });
                let img = null;
                let blobUrl = '';

                try {
                    blobUrl = URL.createObjectURL(blob);
                    img = await loadImageElement(blobUrl);
                } catch (e) {
                    img = null;
                } finally {
                    if (blobUrl) {
                        try { URL.revokeObjectURL(blobUrl); } catch (e) {}
                    }
                }

                if (!img) {
                    const dataUrl = await blobToDataUrl(blob);
                    if (dataUrl) {
                        img = await loadImageElement(dataUrl);
                    }
                }

                if (img) {
                    try {
                        const tex = new pc.Texture(graphicsDevice, {
                            mipmaps: true,
                            addressU: pc.ADDRESS_REPEAT,
                            addressV: pc.ADDRESS_REPEAT
                        });
                        tex.setSource(img);
                        textures[texIndex] = tex;
                    } catch (e) {
                        textureErrors.push(`${imgLabel}: Gagal membuat tekstur (${e.message || e}).`);
                    }
                } else {
                    textureErrors.push(`${imgLabel}: Gagal mendekode gambar biner (${mime}).`);
                }
            })());
        }
        return Promise.all(tasks).then(() => ({ textures: textures, errors: textureErrors }));
    }

    function resolveTextureByIndex(gltf, textures, texIdx) {
        if (texIdx === undefined || texIdx === null || !Array.isArray(gltf.textures)) return null;
        const texDef = gltf.textures[texIdx];
        if (!texDef || texDef.source === undefined) return null;
        return textures[texDef.source] || null;
    }

    function buildGlbMaterials(gltf, textures) {
        const vrmMatProps = (gltf.extensions && gltf.extensions.VRM && Array.isArray(gltf.extensions.VRM.materialProperties))
            ? gltf.extensions.VRM.materialProperties
            : [];

        return (gltf.materials || []).map((m, idx) => {
            const mat = new pc.StandardMaterial();
            const pbr = (m && m.pbrMetallicRoughness) ? m.pbrMetallicRoughness : {};
            const vrmProp = vrmMatProps[idx] || null;

            let bc = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 4
                ? pbr.baseColorFactor
                : [1, 1, 1, 1];

            if (vrmProp && vrmProp.vectorProperties && Array.isArray(vrmProp.vectorProperties._Color) && vrmProp.vectorProperties._Color.length >= 4) {
                bc = vrmProp.vectorProperties._Color;
            }

            mat.diffuse = new pc.Color(bc[0], bc[1], bc[2]);

            let diffuseTex = null;
            if (pbr.baseColorTexture && pbr.baseColorTexture.index !== undefined) {
                diffuseTex = resolveTextureByIndex(gltf, textures, pbr.baseColorTexture.index);
            }

            if (!diffuseTex && vrmProp && vrmProp.textureProperties && vrmProp.textureProperties._MainTex !== undefined) {
                diffuseTex = resolveTextureByIndex(gltf, textures, vrmProp.textureProperties._MainTex);
            }

            if (!diffuseTex && m && m.extensions && m.extensions.VRMC_materials_mtoon) {
                const mtoon1 = m.extensions.VRMC_materials_mtoon;
                if (mtoon1.shadeMultiplyTexture && mtoon1.shadeMultiplyTexture.index !== undefined) {
                    diffuseTex = resolveTextureByIndex(gltf, textures, mtoon1.shadeMultiplyTexture.index);
                }
            }

            if (diffuseTex) {
                mat.diffuseMap = diffuseTex;
            }

            mat.metalness = pbr.metallicFactor !== undefined ? pbr.metallicFactor : 0;
            mat.gloss = 1 - (pbr.roughnessFactor !== undefined ? pbr.roughnessFactor : 0.75);

            if ((m && m.doubleSided) || (vrmProp && vrmProp.floatProperties && vrmProp.floatProperties._CullMode === 0)) {
                mat.cull = pc.CULLFACE_NONE;
            }

            if (m && m.alphaMode === 'BLEND') {
                mat.blendType = pc.BLEND_NORMAL;
                mat.opacity = bc[3];
                mat.depthWrite = false;
            } else if (m && m.alphaMode === 'MASK') {
                mat.alphaTest = m.alphaCutoff !== undefined ? m.alphaCutoff : 0.5;
            }

            mat.update();
            return mat;
        });
    }

    function readRawComponentValue(dv, bytePos, componentType) {
        if (componentType === 5126) return dv.getFloat32(bytePos, true);
        if (componentType === 5123) return dv.getUint16(bytePos, true);
        if (componentType === 5125) return dv.getUint32(bytePos, true);
        if (componentType === 5121) return dv.getUint8(bytePos);
        if (componentType === 5120) return dv.getInt8(bytePos);
        if (componentType === 5122) return dv.getInt16(bytePos, true);
        return dv.getFloat32(bytePos, true);
    }

    function normalizeIntComponent(val, componentType) {
        switch (componentType) {
            case 5120: return Math.max(-1.0, val / 127.0);   // BYTE
            case 5121: return val / 255.0;                     // UNSIGNED_BYTE
            case 5122: return Math.max(-1.0, val / 32767.0); // SHORT
            case 5123: return val / 65535.0;                   // UNSIGNED_SHORT
            case 5125: return val / 4294967295.0;              // UNSIGNED_INT
            default: return val;
        }
    }

    /**
     * Pembaca accessor glTF 2.0 lengkap:
     * - Mendukung accessor tanpa bufferView (berisi nol untuk sparse accessor)
     * - Mendukung sparse accessor (indices + values patch)
     * - Mendukung normalized: true pada komponen integer
     */
    function createAccessorReader(gltf, bin) {
        const compMap = {
            5120: Int8Array,
            5121: Uint8Array,
            5122: Int16Array,
            5123: Uint16Array,
            5125: Uint32Array,
            5126: Float32Array
        };
        const typeMap = {
            SCALAR: 1,
            VEC2: 2,
            VEC3: 3,
            VEC4: 4,
            MAT2: 4,
            MAT3: 9,
            MAT4: 16
        };

        return (idx) => {
            if (idx === undefined || idx === null || !gltf.accessors || !gltf.accessors[idx]) return null;

            const acc = gltf.accessors[idx];
            const isNormalized = Boolean(acc.normalized);
            const RawCtor = compMap[acc.componentType] || Float32Array;
            const OutCtor = isNormalized ? Float32Array : RawCtor;
            const numComp = typeMap[acc.type] || 1;
            const bytesPerComp = RawCtor.BYTES_PER_ELEMENT;
            const elemBytes = bytesPerComp * numComp;
            const requestedCount = Math.max(0, Math.floor(Number(acc.count) || 0));

            if (requestedCount <= 0) return new OutCtor(0);

            const hasBufferView = acc.bufferView !== undefined && acc.bufferView !== null;
            const hasSparse = Boolean(acc.sparse && typeof acc.sparse === 'object');

            if (!hasBufferView && !hasSparse) {
                return null;
            }

            const result = new OutCtor(requestedCount * numComp);
            const dv = (bin && bin.buffer && bin.byteLength > 0)
                ? new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
                : null;

            if (hasBufferView) {
                if (!dv || !gltf.bufferViews || !gltf.bufferViews[acc.bufferView]) return null;
                const bv = gltf.bufferViews[acc.bufferView];
                const stride = (bv.byteStride && bv.byteStride >= elemBytes) ? bv.byteStride : elemBytes;

                const bvStart = Math.max(0, Math.floor(Number(bv.byteOffset) || 0));
                const bvLen = bv.byteLength !== undefined
                    ? Math.max(0, Math.floor(Number(bv.byteLength) || 0))
                    : Math.max(0, bin.byteLength - bvStart);
                const bvRange = clampByteRange(bin.byteLength, bvStart, bvLen);

                const accOff = Math.max(0, Math.floor(Number(acc.byteOffset) || 0));
                const startInBin = bvRange.start + accOff;
                const maxBytesInView = Math.max(0, bvRange.end - startInBin);
                const maxRowsByBytes = stride > 0 ? Math.floor(maxBytesInView / stride) : 0;
                const safeCount = Math.min(requestedCount, maxRowsByBytes);

                if (startInBin < bin.byteLength) {
                    for (let i = 0; i < safeCount; i++) {
                        const rowStart = startInBin + i * stride;
                        if (rowStart < 0 || rowStart + elemBytes > bin.byteLength) break;

                        for (let c = 0; c < numComp; c++) {
                            const bytePos = rowStart + c * bytesPerComp;
                            if (bytePos + bytesPerComp > bin.byteLength) break;
                            let val = readRawComponentValue(dv, bytePos, acc.componentType);
                            if (!Number.isFinite(val)) val = 0;
                            if (isNormalized && acc.componentType !== 5126) {
                                val = normalizeIntComponent(val, acc.componentType);
                            }
                            result[i * numComp + c] = val;
                        }
                    }
                }
            }

            // Terapkan patch sparse jika ada
            if (hasSparse) {
                const sp = acc.sparse;
                const spCount = Math.max(0, Math.floor(Number(sp.count) || 0));
                if (spCount > 0) {
                    if (!dv || !sp.indices || !sp.values || !gltf.bufferViews) {
                        throw new Error(`Sparse accessor #${idx} tidak valid atau buffer BIN tidak tersedia.`);
                    }
                    const idxBv = gltf.bufferViews[sp.indices.bufferView];
                    const valBv = gltf.bufferViews[sp.values.bufferView];
                    if (!idxBv || !valBv) {
                        throw new Error(`BufferView untuk sparse accessor #${idx} tidak ditemukan.`);
                    }

                    const idxCompType = sp.indices.componentType || 5123;
                    const IdxCtor = compMap[idxCompType] || Uint16Array;
                    const idxBytes = IdxCtor.BYTES_PER_ELEMENT;
                    const idxStride = (idxBv.byteStride && idxBv.byteStride >= idxBytes) ? idxBv.byteStride : idxBytes;
                    const idxStart = Math.max(0, Math.floor(Number(idxBv.byteOffset) || 0)) + Math.max(0, Math.floor(Number(sp.indices.byteOffset) || 0));

                    const valStride = (valBv.byteStride && valBv.byteStride >= elemBytes) ? valBv.byteStride : elemBytes;
                    const valStart = Math.max(0, Math.floor(Number(valBv.byteOffset) || 0)) + Math.max(0, Math.floor(Number(sp.values.byteOffset) || 0));

                    for (let s = 0; s < spCount; s++) {
                        const iBytePos = idxStart + s * idxStride;
                        const vRowStart = valStart + s * valStride;
                        if (iBytePos + idxBytes > bin.byteLength || vRowStart + elemBytes > bin.byteLength) break;

                        const targetRow = readRawComponentValue(dv, iBytePos, idxCompType);
                        if (targetRow < 0 || targetRow >= requestedCount) continue;

                        for (let c = 0; c < numComp; c++) {
                            const cBytePos = vRowStart + c * bytesPerComp;
                            let val = readRawComponentValue(dv, cBytePos, acc.componentType);
                            if (!Number.isFinite(val)) val = 0;
                            if (isNormalized && acc.componentType !== 5126) {
                                val = normalizeIntComponent(val, acc.componentType);
                            }
                            result[targetRow * numComp + c] = val;
                        }
                    }
                }
            }

            return result;
        };
    }

    /**
     * Mengonversi primitive.mode glTF (TRIANGLES=4, TRIANGLE_STRIP=5, TRIANGLE_FAN=6)
     * ke array indeks segitiga datar, serta menolak mode non-segitiga (POINTS/LINES).
     */
    function convertPrimitiveIndicesToTriangles(rawIdx, numVerts, mode) {
        const primMode = (mode === undefined || mode === null) ? 4 : Number(mode);

        if (primMode === 0 || primMode === 1 || primMode === 2 || primMode === 3) {
            throw new Error(`Primitive mode glTF (${primMode}: POINTS/LINES) belum didukung untuk mesh permukaan.`);
        }
        if (primMode !== 4 && primMode !== 5 && primMode !== 6) {
            throw new Error(`Primitive mode glTF tidak dikenal (${primMode}).`);
        }

        const sourceCount = rawIdx ? rawIdx.length : numVerts;
        if (sourceCount < 3) return null;

        const getVertIdx = (k) => {
            const v = rawIdx ? (Number(rawIdx[k]) || 0) : k;
            return (v >= 0 && v < numVerts) ? v : 0;
        };

        if (primMode === 4) {
            // TRIANGLES
            const triVerts = Math.floor(sourceCount / 3) * 3;
            if (triVerts < 3) return null;
            const out = new Array(triVerts);
            for (let k = 0; k < triVerts; k++) {
                out[k] = getVertIdx(k);
            }
            return out;
        }

        if (primMode === 5) {
            // TRIANGLE_STRIP
            const out = [];
            for (let i = 0; i < sourceCount - 2; i++) {
                const i0 = getVertIdx(i);
                const i1 = getVertIdx(i + 1);
                const i2 = getVertIdx(i + 2);
                if (i0 === i1 || i1 === i2 || i0 === i2) continue; // Degenerate triangle
                if ((i & 1) === 0) {
                    out.push(i0, i1, i2);
                } else {
                    out.push(i0, i2, i1);
                }
            }
            return out.length >= 3 ? out : null;
        }

        // TRIANGLE_FAN (mode === 6)
        const out = [];
        const v0 = getVertIdx(0);
        for (let i = 1; i < sourceCount - 1; i++) {
            const v1 = getVertIdx(i);
            const v2 = getVertIdx(i + 1);
            if (v0 === v1 || v1 === v2 || v0 === v2) continue;
            out.push(v0, v1, v2);
        }
        return out.length >= 3 ? out : null;
    }

    function buildSingleMesh(gd, numVerts, posArr, normArr, uvArr, safeIdx, joints, weights, includeSkinStream, maxAllowedJointIndex) {
        const mesh = new pc.Mesh(gd);
        mesh.setPositions(posArr);
        mesh.setNormals(normArr);
        if (uvArr) {
            mesh.setUvs(0, uvArr);
        }

        let skinStreamAttached = false;
        if (includeSkinStream && joints && weights && joints.length >= numVerts * 3 && weights.length >= numVerts * 3) {
            const jStride = joints.length >= numVerts * 4 ? 4 : 3;
            const wStride = weights.length >= numVerts * 4 ? 4 : 3;

            let maxJointFound = 0;
            const totalJointElems = numVerts * jStride;
            for (let i = 0; i < totalJointElems; i++) {
                const jv = Math.max(0, Math.floor(Number(joints[i]) || 0));
                if (jv > maxJointFound) maxJointFound = jv;
            }

            const useUint16 = maxJointFound > 255;
            const jArr = useUint16 ? new Uint16Array(numVerts * 4) : new Uint8Array(numVerts * 4);
            const wArr = new Float32Array(numVerts * 4);
            const safeMaxJoint = (typeof maxAllowedJointIndex === 'number' && maxAllowedJointIndex >= 0)
                ? maxAllowedJointIndex
                : 65535;

            const clampJoint = (rawJ) => {
                const j = Math.max(0, Math.floor(Number(rawJ) || 0));
                return j <= safeMaxJoint ? j : 0;
            };

            for (let v = 0; v < numVerts; v++) {
                const jb = v * jStride;
                const wb = v * wStride;

                jArr[v * 4] = clampJoint(joints[jb]);
                jArr[v * 4 + 1] = clampJoint(joints[jb + 1]);
                jArr[v * 4 + 2] = clampJoint(joints[jb + 2]);
                jArr[v * 4 + 3] = jStride === 4 ? clampJoint(joints[jb + 3]) : 0;

                let w0 = Number(weights[wb]) || 0;
                let w1 = Number(weights[wb + 1]) || 0;
                let w2 = Number(weights[wb + 2]) || 0;
                let w3 = wStride === 4 ? (Number(weights[wb + 3]) || 0) : 0;

                const sum = w0 + w1 + w2 + w3;
                if (sum > 0.00001) {
                    const inv = 1.0 / sum;
                    w0 *= inv;
                    w1 *= inv;
                    w2 *= inv;
                    w3 *= inv;
                } else {
                    w0 = 1.0;
                    w1 = 0;
                    w2 = 0;
                    w3 = 0;
                }

                wArr[v * 4] = w0;
                wArr[v * 4 + 1] = w1;
                wArr[v * 4 + 2] = w2;
                wArr[v * 4 + 3] = w3;
            }
            const blendIndexType = useUint16 ? pc.TYPE_UINT16 : pc.TYPE_UINT8;
            mesh.setVertexStream(pc.SEMANTIC_BLENDINDICES, jArr, 4, blendIndexType, false);
            mesh.setVertexStream(pc.SEMANTIC_BLENDWEIGHT, wArr, 4, pc.TYPE_FLOAT32, false);
            skinStreamAttached = true;
        }

        if (safeIdx && safeIdx.length >= 3) {
            mesh.setIndices(safeIdx);
        }

        mesh.update();
        return { mesh: mesh, skinStreamAttached: skinStreamAttached };
    }

    const EXPRESSION_ALIAS_MAP = {
        joy: 'happy',
        happy: 'happy',
        fun: 'relaxed',
        relaxed: 'relaxed',
        angry: 'angry',
        anger: 'angry',
        sorrow: 'sad',
        sad: 'sad',
        surprised: 'surprised',
        surprise: 'surprised',
        blink: 'blink',
        blink_l: 'blinkLeft',
        blinkleft: 'blinkLeft',
        blink_r: 'blinkRight',
        blinkright: 'blinkRight',
        neutral: 'neutral',
        a: 'aa',
        aa: 'aa',
        i: 'ih',
        ih: 'ih',
        u: 'ou',
        ou: 'ou',
        e: 'ee',
        ee: 'ee',
        o: 'oh',
        oh: 'oh',
        lookup: 'lookUp',
        lookdown: 'lookDown',
        lookleft: 'lookLeft',
        lookright: 'lookRight'
    };

    function normalizePresetKey(rawName) {
        const clean = String(rawName || '').trim();
        if (!clean) return '';
        const lower = clean.toLowerCase();
        return EXPRESSION_ALIAS_MAP[lower] || lower;
    }

    function buildVrmExpressionCatalog(gltf, morphTargetsList, meshIdxToMorphEntries, nodeIdxToMeshIdx) {
        const morphSlots = [];
        const flatTargets = [];
        const flatNames = [];

        morphTargetsList.forEach((entry) => {
            if (!entry || !entry.morphInstance || !Array.isArray(entry.names)) return;
            const prefix = (morphTargetsList.length > 1 && entry.nodeName) ? (entry.nodeName + ':') : '';
            entry.names.forEach((rawName, tIdx) => {
                const label = prefix ? `${prefix}${rawName}` : rawName;
                const slotIdx = morphSlots.length;
                const slotObj = {
                    slotIndex: slotIdx,
                    morphInstance: entry.morphInstance,
                    targetIndex: tIdx,
                    targetName: rawName,
                    displayName: label,
                    nodeName: entry.nodeName || '',
                    meshIndex: entry.meshIndex
                };
                morphSlots.push(slotObj);
                flatTargets.push(slotObj);
                flatNames.push(label);
            });
        });

        const expressions = {};
        const expressionBindings = {};
        const expressionRawMap = {};
        const validationWarnings = [];
        let validBindCount = 0;
        let invalidBindCount = 0;
        let vrmVersion = 'GLB (Non-VRM)';

        const registerExpression = (rawExprName, isCustom, targetList) => {
            if (!rawExprName || !Array.isArray(targetList) || targetList.length === 0) return;
            const normKey = normalizePresetKey(rawExprName);
            const rawTrimmed = String(rawExprName).trim();

            if (!expressions[normKey]) {
                expressions[normKey] = {
                    name: normKey,
                    rawName: rawTrimmed,
                    isCustom: !!isCustom,
                    binds: []
                };
            }
            if (!expressionBindings[normKey]) expressionBindings[normKey] = [];
            if (!expressionRawMap[rawTrimmed]) expressionRawMap[rawTrimmed] = [];

            targetList.forEach((b) => {
                expressions[normKey].binds.push(b);
                expressionBindings[normKey].push(b);
                expressionRawMap[rawTrimmed].push(b);
            });

            const exactLower = rawTrimmed.toLowerCase();
            if (exactLower !== normKey && !expressions[exactLower]) {
                expressions[exactLower] = expressions[normKey];
            }
        };

        const vrm0 = gltf && gltf.extensions && gltf.extensions.VRM;
        if (vrm0) {
            vrmVersion = 'VRM 0.x (' + (vrm0.exporterVersion || vrm0.specVersion || '0.x') + ')';
            const groups = vrm0.blendShapeMaster && Array.isArray(vrm0.blendShapeMaster.blendShapeGroups)
                ? vrm0.blendShapeMaster.blendShapeGroups
                : [];
            groups.forEach((grp, gIdx) => {
                if (!grp) return;
                const hasPreset = grp.presetName && String(grp.presetName).toLowerCase() !== 'unknown';
                const exprName = hasPreset ? grp.presetName : (grp.name || `BlendShapeGroup_${gIdx}`);
                const isCustom = !hasPreset;
                const binds = Array.isArray(grp.binds) ? grp.binds : [];
                const resolved = [];

                binds.forEach((b, bIdx) => {
                    if (!b || b.mesh === undefined || b.index === undefined) {
                        invalidBindCount++;
                        validationWarnings.push(`[VRM0:${exprName}#${bIdx}] Properti mesh/index kosong.`);
                        return;
                    }
                    const meshEntries = meshIdxToMorphEntries.get(b.mesh);
                    if (!meshEntries || meshEntries.length === 0) {
                        invalidBindCount++;
                        validationWarnings.push(`[VRM0:${exprName}#${bIdx}] Mesh index ${b.mesh} tidak memiliki MorphInstance.`);
                        return;
                    }
                    const w = isFinite(Number(b.weight)) ? Math.max(0, Math.min(1, Number(b.weight) / 100)) : 1.0;
                    let matchedAny = false;
                    meshEntries.forEach((me) => {
                        if (me && me.morphInstance && Number.isInteger(b.index) && b.index >= 0 && b.index < me.names.length) {
                            resolved.push({
                                morphInstance: me.morphInstance,
                                targetIndex: b.index,
                                weight: w,
                                nodeName: me.nodeName,
                                meshIndex: b.mesh
                            });
                            validBindCount++;
                            matchedAny = true;
                        }
                    });
                    if (!matchedAny) {
                        invalidBindCount++;
                        validationWarnings.push(`[VRM0:${exprName}#${bIdx}] Target index ${b.index} di luar batas pada mesh ${b.mesh}.`);
                    }
                });

                registerExpression(exprName, isCustom, resolved);
            });
        }

        const vrm1 = gltf && gltf.extensions && gltf.extensions.VRMC_vrm;
        if (vrm1) {
            vrmVersion = 'VRM 1.0 (' + (vrm1.specVersion || '1.0') + ')';
            const exprRoot = vrm1.expressions || {};
            const collectVrm1Map = (objMap, isCustom) => {
                if (!objMap || typeof objMap !== 'object') return;
                Object.keys(objMap).forEach((exprKey) => {
                    const spec = objMap[exprKey];
                    if (!spec || !Array.isArray(spec.morphTargetBinds)) return;
                    const resolved = [];
                    spec.morphTargetBinds.forEach((b, bIdx) => {
                        if (!b || b.node === undefined || b.index === undefined) {
                            invalidBindCount++;
                            validationWarnings.push(`[VRM1:${exprKey}#${bIdx}] Properti node/index kosong.`);
                            return;
                        }
                        const meshIdx = nodeIdxToMeshIdx.get(b.node);
                        if (meshIdx === undefined) {
                            invalidBindCount++;
                            validationWarnings.push(`[VRM1:${exprKey}#${bIdx}] Node index ${b.node} tidak memiliki mesh.`);
                            return;
                        }
                        const meshEntries = meshIdxToMorphEntries.get(meshIdx);
                        if (!meshEntries || meshEntries.length === 0) {
                            invalidBindCount++;
                            validationWarnings.push(`[VRM1:${exprKey}#${bIdx}] Node ${b.node} (mesh ${meshIdx}) tidak memiliki MorphInstance.`);
                            return;
                        }
                        const w = isFinite(Number(b.weight)) ? Math.max(0, Math.min(1, Number(b.weight))) : 1.0;
                        let matchedAny = false;
                        meshEntries.forEach((me) => {
                            if (me && me.morphInstance && Number.isInteger(b.index) && b.index >= 0 && b.index < me.names.length) {
                                resolved.push({
                                    morphInstance: me.morphInstance,
                                    targetIndex: b.index,
                                    weight: w,
                                    nodeName: me.nodeName,
                                    meshIndex: meshIdx
                                });
                                validBindCount++;
                                matchedAny = true;
                            }
                        });
                        if (!matchedAny) {
                            invalidBindCount++;
                            validationWarnings.push(`[VRM1:${exprKey}#${bIdx}] Target index ${b.index} di luar batas pada node ${b.node}.`);
                        }
                    });
                    registerExpression(exprKey, isCustom, resolved);
                });
            };
            collectVrm1Map(exprRoot.preset, false);
            collectVrm1Map(exprRoot.custom, true);
        }

        if (validationWarnings.length > 0) {
            console.warn('VRM Expression Binding Warnings:', validationWarnings);
        }

        return {
            vrmVersion: vrmVersion,
            morphSlots: morphSlots,
            flatTargets: flatTargets,
            flatNames: flatNames,
            expressions: expressions,
            expressionBindings: expressionBindings,
            expressionRawMap: expressionRawMap,
            bindingCount: Object.keys(expressionBindings).length,
            validBindCount: validBindCount,
            invalidBindCount: invalidBindCount,
            validationWarnings: validationWarnings
        };
    }

    const VtfModelExpressionApi = {
        normalizeKey: normalizePresetKey,

        getMorphSlots: function (entity) {
            if (!entity) return [];
            if (entity._vrmMeta && Array.isArray(entity._vrmMeta.morphSlots)) {
                return entity._vrmMeta.morphSlots;
            }
            if (Array.isArray(entity._morphSlots) && entity._morphSlots.length > 0) {
                return entity._morphSlots;
            }
            if (entity._morphInstance && Array.isArray(entity._morphNames)) {
                return entity._morphNames.map((n, idx) => ({
                    slotIndex: idx,
                    morphInstance: entity._morphInstance,
                    targetIndex: idx,
                    targetName: n,
                    displayName: n
                }));
            }
            return [];
        },

        getExpressionsMap: function (entity) {
            if (!entity) return {};
            if (entity._vrmMeta && entity._vrmMeta.expressions && typeof entity._vrmMeta.expressions === 'object') {
                return entity._vrmMeta.expressions;
            }
            if (entity._vrmExpressions && typeof entity._vrmExpressions === 'object') {
                return entity._vrmExpressions;
            }
            if (entity._vrmExpressionBindings && typeof entity._vrmExpressionBindings === 'object') {
                const converted = {};
                Object.keys(entity._vrmExpressionBindings).forEach((k) => {
                    converted[k] = {
                        name: k,
                        rawName: k,
                        isCustom: false,
                        binds: entity._vrmExpressionBindings[k] || []
                    };
                });
                return converted;
            }
            return {};
        },

        getAvailableExpressions: function (entity) {
            const map = this.getExpressionsMap(entity);
            const seen = new Set();
            const list = [];
            Object.keys(map).forEach((k) => {
                const def = map[k];
                if (def && !seen.has(def)) {
                    seen.add(def);
                    list.push(def);
                }
            });
            return list;
        },

        getMorphWeight: function (entity, slotIndex) {
            const slots = this.getMorphSlots(entity);
            const slot = slots[slotIndex];
            if (!slot || !slot.morphInstance || typeof slot.morphInstance.getWeight !== 'function') return 0;
            try {
                const w = Number(slot.morphInstance.getWeight(slot.targetIndex));
                return isFinite(w) ? Math.max(0, Math.min(1, w)) : 0;
            } catch (e) {
                return 0;
            }
        },

        setMorphWeight: function (entity, slotIndex, weight) {
            const slots = this.getMorphSlots(entity);
            const slot = slots[slotIndex];
            if (!slot || !slot.morphInstance || typeof slot.morphInstance.setWeight !== 'function') return false;
            const clamped = Math.max(0, Math.min(1, Number(weight) || 0));
            try {
                slot.morphInstance.setWeight(slot.targetIndex, clamped);
                return true;
            } catch (e) {
                return false;
            }
        },

        resetAllMorphs: function (entity) {
            const slots = this.getMorphSlots(entity);
            slots.forEach((slot) => {
                if (slot && slot.morphInstance && typeof slot.morphInstance.setWeight === 'function') {
                    try {
                        slot.morphInstance.setWeight(slot.targetIndex, 0);
                    } catch (e) {}
                }
            });
        },

        setExpressionWeight: function (entity, expressionName, weight, options) {
            if (!entity || !expressionName) return 0;
            const opts = options || {};
            if (opts.resetOthers) {
                this.resetAllMorphs(entity);
            }

            const clampedWeight = Math.max(0, Math.min(1, Number(weight) || 0));
            const exprMap = this.getExpressionsMap(entity);
            const normKey = normalizePresetKey(expressionName);
            const rawTrimmed = String(expressionName).trim();

            const candidateKeys = [];
            if (opts.aliasKeys && Array.isArray(opts.aliasKeys)) {
                opts.aliasKeys.forEach((ak) => {
                    const nk = normalizePresetKey(ak);
                    if (nk && candidateKeys.indexOf(nk) === -1) candidateKeys.push(nk);
                    const lk = String(ak).trim().toLowerCase();
                    if (lk && candidateKeys.indexOf(lk) === -1) candidateKeys.push(lk);
                });
            }
            if (normKey && candidateKeys.indexOf(normKey) === -1) candidateKeys.push(normKey);
            if (rawTrimmed && candidateKeys.indexOf(rawTrimmed) === -1) candidateKeys.push(rawTrimmed);
            const rawLower = rawTrimmed.toLowerCase();
            if (rawLower && candidateKeys.indexOf(rawLower) === -1) candidateKeys.push(rawLower);

            let appliedBinds = 0;
            const visitedDefs = new Set();

            for (let i = 0; i < candidateKeys.length; i++) {
                const key = candidateKeys[i];
                const def = exprMap[key];
                if (!def || visitedDefs.has(def) || !Array.isArray(def.binds)) continue;
                visitedDefs.add(def);

                def.binds.forEach((b) => {
                    if (b && b.morphInstance && typeof b.morphInstance.setWeight === 'function') {
                        const maxW = b.weight !== undefined ? Number(b.weight) : 1.0;
                        try {
                            b.morphInstance.setWeight(b.targetIndex, clampedWeight * (isFinite(maxW) ? maxW : 1.0));
                            appliedBinds++;
                        } catch (e) {}
                    }
                });
            }

            if (appliedBinds === 0 && Array.isArray(opts.fallbackTokens) && opts.fallbackTokens.length > 0) {
                const slots = this.getMorphSlots(entity);
                slots.forEach((slot) => {
                    const targetLower = String(slot.targetName || '').trim().toLowerCase();
                    if (!targetLower || targetLower.startsWith('shape_')) return;
                    const tokens = targetLower.split(/[^a-z0-9]+/).filter(Boolean);
                    const matched = opts.fallbackTokens.some((tok) => {
                        const t = String(tok).toLowerCase();
                        return targetLower === t || tokens.indexOf(t) !== -1;
                    });
                    if (matched && slot.morphInstance && typeof slot.morphInstance.setWeight === 'function') {
                        try {
                            slot.morphInstance.setWeight(slot.targetIndex, clampedWeight);
                            appliedBinds++;
                        } catch (e) {}
                    }
                });
            }

            return appliedBinds;
        },

        resetToNeutral: function (entity) {
            if (!entity) return;
            this.resetAllMorphs(entity);
            const exprMap = this.getExpressionsMap(entity);
            if (exprMap.neutral && Array.isArray(exprMap.neutral.binds) && exprMap.neutral.binds.length > 0) {
                this.setExpressionWeight(entity, 'neutral', 1.0, { resetOthers: false });
            }
        }
    };

    window.VtfModelExpressionApi = VtfModelExpressionApi;

    function sampleTrackAtTime(track, time) {
        const times = track.times;
        const values = track.values;
        const compCount = track.path === 'rotation' ? 4 : 3;
        const isCubic = track.interpolation === 'CUBICSPLINE';
        const keyStride = isCubic ? (compCount * 3) : compCount;
        const keyCount = Math.min(times.length, Math.floor(values.length / keyStride));

        if (keyCount <= 0) return null;

        const readKeyframeValue = (kIdx, subOffset) => {
            const base = kIdx * keyStride + subOffset * compCount;
            const out = new Array(compCount);
            for (let c = 0; c < compCount; c++) {
                out[c] = Number(values[base + c]) || 0;
            }
            return out;
        };

        const valueSubIdx = isCubic ? 1 : 0;

        if (keyCount === 1 || time <= Number(times[0])) {
            return readKeyframeValue(0, valueSubIdx);
        }
        if (time >= Number(times[keyCount - 1])) {
            return readKeyframeValue(keyCount - 1, valueSubIdx);
        }

        let k0 = 0;
        for (let i = 0; i < keyCount - 1; i++) {
            if (time >= Number(times[i]) && time <= Number(times[i + 1])) {
                k0 = i;
                break;
            }
        }
        const k1 = Math.min(keyCount - 1, k0 + 1);
        const t0 = Number(times[k0]) || 0;
        const t1 = Number(times[k1]) || t0;
        const dt = t1 - t0;

        if (track.interpolation === 'STEP' || dt <= 1e-7) {
            return readKeyframeValue(k0, valueSubIdx);
        }

        const u = Math.max(0, Math.min(1, (time - t0) / dt));

        if (isCubic) {
            const v0 = readKeyframeValue(k0, 1);
            const b0 = readKeyframeValue(k0, 2);
            const a1 = readKeyframeValue(k1, 0);
            const v1 = readKeyframeValue(k1, 1);

            const u2 = u * u;
            const u3 = u2 * u;
            const h00 = 2 * u3 - 3 * u2 + 1;
            const h10 = u3 - 2 * u2 + u;
            const h01 = -2 * u3 + 3 * u2;
            const h11 = u3 - u2;

            const out = new Array(compCount);
            for (let c = 0; c < compCount; c++) {
                out[c] = h00 * v0[c] + h10 * dt * b0[c] + h01 * v1[c] + h11 * dt * a1[c];
            }
            if (compCount === 4) {
                const len = Math.hypot(out[0], out[1], out[2], out[3]);
                if (len > 1e-6) {
                    out[0] /= len; out[1] /= len; out[2] /= len; out[3] /= len;
                }
            }
            return out;
        }

        const v0 = readKeyframeValue(k0, 0);
        const v1 = readKeyframeValue(k1, 0);

        if (compCount === 4) {
            const q0 = new pc.Quat(v0[0], v0[1], v0[2], v0[3]);
            const q1 = new pc.Quat(v1[0], v1[1], v1[2], v1[3]);
            const qRes = new pc.Quat();
            qRes.slerp(q0, q1, u);
            return [qRes.x, qRes.y, qRes.z, qRes.w];
        }

        return [
            v0[0] + (v1[0] - v0[0]) * u,
            v0[1] + (v1[1] - v0[1]) * u,
            v0[2] + (v1[2] - v0[2]) * u
        ];
    }

    function extractGlbAnimations(gltf, getAcc, nodeEntities, rootEnt) {
        const animAssets = [];
        const animNames = [];

        if (!Array.isArray(gltf.animations) || gltf.animations.length === 0) {
            return { animAssets: animAssets, animNames: animNames };
        }

        const hasPcAnim = (typeof pc.Animation === 'function') && (typeof pc.AnimationKey === 'function') && (typeof pc.AnimationNode === 'function');

        gltf.animations.forEach((animDef, animIdx) => {
            if (!animDef) return;
            const clipName = (animDef.name && String(animDef.name).trim())
                ? String(animDef.name).trim()
                : `Clip_${animIdx + 1}`;

            let maxTime = 0;
            const channels = Array.isArray(animDef.channels) ? animDef.channels : [];
            const samplers = Array.isArray(animDef.samplers) ? animDef.samplers : [];

            const parsedTracks = [];
            channels.forEach((ch) => {
                if (!ch || !ch.target || ch.target.node === undefined) return;
                const sampler = samplers[ch.sampler];
                if (!sampler) return;

                const times = getAcc(sampler.input);
                const values = getAcc(sampler.output);
                const targetEnt = nodeEntities[ch.target.node] || null;
                if (!times || !values || times.length === 0 || !targetEnt) return;

                const endT = Number(times[times.length - 1]) || 0;
                if (endT > maxTime) maxTime = endT;

                parsedTracks.push({
                    path: ch.target.path,
                    interpolation: sampler.interpolation || 'LINEAR',
                    times: times,
                    values: values,
                    node: targetEnt
                });
            });

            if (parsedTracks.length === 0) return;
            const duration = Math.max(0.01, maxTime);

            let pcAnimClip = null;
            if (hasPcAnim) {
                try {
                    const clip = new pc.Animation();
                    clip.name = clipName;
                    clip.duration = duration;

                    const byNode = new Map();
                    parsedTracks.forEach((tr) => {
                        if (!byNode.has(tr.node)) byNode.set(tr.node, []);
                        byNode.get(tr.node).push(tr);
                    });

                    byNode.forEach((tracksForNode, nodeEnt) => {
                        const animNode = new pc.AnimationNode();
                        animNode._name = nodeEnt.name || 'Node';

                        const basePos = nodeEnt.getLocalPosition().clone();
                        const baseRot = nodeEnt.getLocalRotation().clone();
                        const baseScale = nodeEnt.getLocalScale().clone();

                        const timeSet = new Set();
                        tracksForNode.forEach((tr) => {
                            for (let i = 0; i < tr.times.length; i++) {
                                const tv = Number(tr.times[i]);
                                if (Number.isFinite(tv)) timeSet.add(tv);
                            }
                            if (tr.interpolation === 'STEP') {
                                for (let i = 1; i < tr.times.length; i++) {
                                    const tv = Number(tr.times[i]);
                                    if (Number.isFinite(tv) && tv > 1e-4) {
                                        timeSet.add(Math.max(0, tv - 1e-4));
                                    }
                                }
                            } else if (tr.interpolation === 'CUBICSPLINE') {
                                for (let i = 0; i < tr.times.length - 1; i++) {
                                    const tA = Number(tr.times[i]);
                                    const tB = Number(tr.times[i + 1]);
                                    if (Number.isFinite(tA) && Number.isFinite(tB) && tB > tA) {
                                        timeSet.add(tA + (tB - tA) * 0.333333);
                                        timeSet.add(tA + (tB - tA) * 0.666667);
                                    }
                                }
                            }
                        });

                        const sortedTimes = Array.from(timeSet).sort((a, b) => a - b);
                        if (sortedTimes.length === 0) sortedTimes.push(0);
                        if (sortedTimes.length === 1) sortedTimes.push(Math.max(0.01, sortedTimes[0] + 0.01));

                        for (let k = 0; k < sortedTimes.length; k++) {
                            const t = sortedTimes[k];
                            const p = basePos.clone();
                            const q = baseRot.clone();
                            const s = baseScale.clone();

                            tracksForNode.forEach((tr) => {
                                const sampled = sampleTrackAtTime(tr, t);
                                if (!sampled) return;
                                if (tr.path === 'translation' && sampled.length >= 3) {
                                    p.set(sampled[0], sampled[1], sampled[2]);
                                } else if (tr.path === 'rotation' && sampled.length >= 4) {
                                    q.set(sampled[0], sampled[1], sampled[2], sampled[3]);
                                } else if (tr.path === 'scale' && sampled.length >= 3) {
                                    s.set(sampled[0], sampled[1], sampled[2]);
                                }
                            });

                            animNode._keys.push(new pc.AnimationKey(t, p, q, s));
                        }

                        clip.addNode(animNode);
                    });

                    pcAnimClip = clip;
                } catch (animErr) {
                    console.warn('Gagal membangun pc.Animation clip:', animErr);
                }
            }

            const assetAdapter = {
                name: clipName,
                duration: duration,
                resource: pcAnimClip,
                _gltfTracks: parsedTracks
            };

            animAssets.push(assetAdapter);
            animNames.push(clipName);
        });

        if (animAssets.length > 0 && rootEnt) {
            rootEnt._animAssets = animAssets;
            rootEnt._animNames = animNames;

            if (!rootEnt.animation && typeof rootEnt.addComponent === 'function') {
                try {
                    rootEnt.addComponent('animation');
                    if (rootEnt.animation && typeof rootEnt.animation.play !== 'function') {
                        let trackTime = 0;
                        let playing = false;
                        rootEnt.animation.play = function () { playing = true; };
                        rootEnt.animation.pause = function () { playing = false; };
                        rootEnt.animation.stop = function () { playing = false; trackTime = 0; };
                        void trackTime;
                        void playing;
                    }
                } catch (e) {}
            }

            const animSelect = document.getElementById('animSelect');
            if (animSelect) {
                animSelect.innerHTML = '<option value="">-- Clip Animasi --</option>';
                animNames.forEach((n, idx) => {
                    const opt = document.createElement('option');
                    opt.value = String(idx);
                    opt.textContent = n;
                    animSelect.appendChild(opt);
                });
            }
        }

        return { animAssets: animAssets, animNames: animNames };
    }

    function importGLB(file) {
        const pcApp = getAppSafe();
        const st = getStateSafe();
        if (!pcApp || !pcApp.graphicsDevice || !pcApp.root) {
            return setGlbStatus('⚠ Engine PlayCanvas belum siap.');
        }
        if (!file) {
            return setGlbStatus('⚠ File model tidak ditemukan.');
        }

        let stage = 'baca file';
        const r = new FileReader();
        r.onload = async (e) => {
            try {
                stage = 'parsing header GLB/VRM';
                setGlbStatus('⏳ Parsing struktur GLB/VRM: ' + file.name + '...');
                const buf = e.target.result;
                if (!(buf instanceof ArrayBuffer) || buf.byteLength < 20) {
                    throw new Error('Buffer file tidak valid atau kosong.');
                }

                const d = new DataView(buf);
                if (d.getUint32(0, true) !== 0x46546C67) {
                    throw new Error('Bukan file GLB/VRM biner valid.');
                }

                const jsonLen = d.getUint32(12, true);
                if (jsonLen <= 0 || 20 + jsonLen > buf.byteLength) {
                    throw new Error('Panjang chunk JSON tidak valid.');
                }

                const jsonText = new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen));
                const gltf = JSON.parse(jsonText);

                const binHeaderOff = 20 + jsonLen;
                let bin = null;
                if (buf.byteLength >= binHeaderOff + 8) {
                    const binLen = d.getUint32(binHeaderOff, true);
                    const binDataOff = binHeaderOff + 8;
                    const binRange = clampByteRange(buf.byteLength, binDataOff, binLen);
                    if (binRange.length > 0) {
                        bin = new Uint8Array(buf, binRange.start, binRange.length);
                    }
                }

                if (gltf.extensionsUsed && gltf.extensionsUsed.includes('KHR_draco_mesh_compression')) {
                    throw new Error('Model memakai kompresi Draco. Harap export ulang tanpa Draco.');
                }

                stage = 'decode tekstur & material';
                setGlbStatus('⏳ Memuat tekstur & material...');
                const texResult = await decodeGlbTextures(gltf, bin, pcApp.graphicsDevice);
                const textures = texResult.textures;
                const texErrors = texResult.errors || [];
                const loadedTexCount = textures.filter(Boolean).length;
                setGlbStatus(`⏳ Tekstur dimuat: ${loadedTexCount}/${(gltf.images || []).length}...`);
                const materials = buildGlbMaterials(gltf, textures);
                const getAcc = createAccessorReader(gltf, bin);

                stage = 'membangun node & hierarki';
                st.cnt = st.cnt || 1;
                st.objects = st.objects || [];
                const rootEnt = new pc.Entity(file.name.replace(/\.(glb|vrm|gltf)$/i, '') + '_' + (st.cnt++));
                rootEnt._isVtfModelRoot = true;
                rootEnt._gltfJson = gltf;
                rootEnt._textureLoadErrors = texErrors;

                const allPositions = [];
                const allIndices = [];
                const allUvs = [];
                const allNormals = [];
                let vtxOffset = 0;

                // Akumulasi bounds dunia setelah transformasi hierarki node diterapkan
                let worldMinX = Infinity, worldMinY = Infinity, worldMinZ = Infinity;
                let worldMaxX = -Infinity, worldMaxY = -Infinity, worldMaxZ = -Infinity;
                const tmpWorldPt = new pc.Vec3();

                const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
                const nodeIdxToMeshIdx = new Map();
                const nodeEntities = nodes.map((n, i) => {
                    if (n && n.mesh !== undefined) nodeIdxToMeshIdx.set(i, n.mesh);
                    const ent = new pc.Entity((n && n.name) ? n.name : 'Node_' + i);
                    ent._vtfModelRoot = rootEnt;
                    if (n && Array.isArray(n.matrix) && n.matrix.length >= 16) {
                        const mat = new pc.Mat4();
                        mat.data.set(new Float32Array(n.matrix.slice(0, 16)));
                        const lp = new pc.Vec3();
                        const lr = new pc.Quat();
                        const ls = new pc.Vec3();
                        mat.getTranslation(lp);
                        lr.setFromMat4(mat);
                        mat.getScale(ls);
                        ent.setLocalPosition(lp);
                        ent.setLocalRotation(lr);
                        ent.setLocalScale(ls);
                    } else {
                        if (n && Array.isArray(n.translation) && n.translation.length >= 3) {
                            ent.setLocalPosition(n.translation[0] || 0, n.translation[1] || 0, n.translation[2] || 0);
                        }
                        if (n && Array.isArray(n.rotation) && n.rotation.length >= 4) {
                            ent.setLocalRotation(new pc.Quat(n.rotation[0] || 0, n.rotation[1] || 0, n.rotation[2] || 0, n.rotation[3] || 1));
                        }
                        if (n && Array.isArray(n.scale) && n.scale.length >= 3) {
                            ent.setLocalScale(n.scale[0] || 1, n.scale[1] || 1, n.scale[2] || 1);
                        }
                    }
                    return ent;
                });

                rootEnt._nodeEntities = nodeEntities;

                nodes.forEach((n, i) => {
                    if (n && Array.isArray(n.children)) {
                        n.children.forEach((c) => {
                            if (nodeEntities[c] && nodeEntities[i] !== nodeEntities[c]) {
                                nodeEntities[i].addChild(nodeEntities[c]);
                            }
                        });
                    }
                });

                const sceneIdx = gltf.scene !== undefined ? gltf.scene : 0;
                const rootNodes = (gltf.scenes && gltf.scenes[sceneIdx] && Array.isArray(gltf.scenes[sceneIdx].nodes))
                    ? gltf.scenes[sceneIdx].nodes
                    : [];
                if (rootNodes.length > 0) {
                    rootNodes.forEach((rn) => {
                        if (nodeEntities[rn]) rootEnt.addChild(nodeEntities[rn]);
                    });
                } else {
                    nodeEntities.forEach((ne, i) => {
                        if (!nodes.some((n) => n && Array.isArray(n.children) && n.children.includes(i))) {
                            rootEnt.addChild(ne);
                        }
                    });
                }

                stage = 'membangun skin & tulang';
                let totalSkinJointSlots = 0;
                const skins = (Array.isArray(gltf.skins) ? gltf.skins : []).map((sk) => {
                    const jointIndices = Array.isArray(sk && sk.joints) ? sk.joints : [];
                    totalSkinJointSlots += jointIndices.length;
                    const bones = jointIndices
                        .map((j) => nodeEntities[j])
                        .filter(Boolean);
                    if (bones.length === 0) return null;

                    const ibmArr = (sk && sk.inverseBindMatrices !== undefined) ? getAcc(sk.inverseBindMatrices) : null;
                    const ibms = [];
                    if (ibmArr && ibmArr.length >= bones.length * 16) {
                        for (let i = 0; i < bones.length; i++) {
                            const m = new pc.Mat4();
                            const slice16 = ibmArr.subarray(i * 16, i * 16 + 16);
                            const f32 = new Float32Array(16);
                            for (let k = 0; k < 16; k++) f32[k] = slice16[k] || 0;
                            m.data.set(f32);
                            ibms.push(m);
                        }
                    } else {
                        bones.forEach(() => ibms.push(new pc.Mat4()));
                    }

                    const boneNames = bones.map((b, idx) => b.name || ('Bone_' + idx));
                    let skinObj = null;
                    try {
                        skinObj = new pc.Skin(pcApp.graphicsDevice, ibms, boneNames);
                    } catch (skErr) {
                        console.warn('Gagal membuat pc.Skin:', skErr);
                        return null;
                    }
                    if (!skinObj || !Array.isArray(skinObj.boneNames)) {
                        return null;
                    }
                    return {
                        skin: skinObj,
                        bones: bones
                    };
                });

                const morphTargetsList = [];
                const meshIdxToMorphEntries = new Map();

                stage = 'membangun mesh & morph target';
                nodes.forEach((n, i) => {
                    if (n && n.mesh !== undefined && Array.isArray(gltf.meshes) && gltf.meshes[n.mesh]) {
                        const meshDef = gltf.meshes[n.mesh];
                        const ent = nodeEntities[i];
                        const nodeWorldMat = (ent && typeof ent.getWorldTransform === 'function')
                            ? ent.getWorldTransform()
                            : null;
                        const meshInstances = [];
                        const targetNames = (meshDef.extras && Array.isArray(meshDef.extras.targetNames))
                            ? meshDef.extras.targetNames
                            : [];

                        (Array.isArray(meshDef.primitives) ? meshDef.primitives : []).forEach((prim, pIdx) => {
                            if (!prim || !prim.attributes) return;
                            let subStep = `prim[${pIdx}].read`;

                            const pos = getAcc(prim.attributes.POSITION);
                            if (!pos || pos.length < 3) return;

                            const numVerts = Math.floor(pos.length / 3);
                            if (numVerts <= 0) return;

                            const norm = prim.attributes.NORMAL !== undefined ? getAcc(prim.attributes.NORMAL) : null;
                            const uv = prim.attributes.TEXCOORD_0 !== undefined ? getAcc(prim.attributes.TEXCOORD_0) : null;
                            const idx = prim.indices !== undefined ? getAcc(prim.indices) : null;
                            const joints = prim.attributes.JOINTS_0 !== undefined ? getAcc(prim.attributes.JOINTS_0) : null;
                            const weights = prim.attributes.WEIGHTS_0 !== undefined ? getAcc(prim.attributes.WEIGHTS_0) : null;

                            try {
                                subStep = `prim[${pIdx}].prep_buffers`;
                                const posArr = new Float32Array(numVerts * 3);
                                for (let p = 0; p < numVerts * 3; p++) posArr[p] = pos[p] || 0;

                                // Hitung bounds setelah menerapkan transformasi hierarki node
                                for (let v = 0; v < numVerts; v++) {
                                    tmpWorldPt.set(posArr[v * 3], posArr[v * 3 + 1], posArr[v * 3 + 2]);
                                    if (nodeWorldMat) {
                                        nodeWorldMat.transformPoint(tmpWorldPt, tmpWorldPt);
                                    }
                                    if (tmpWorldPt.x < worldMinX) worldMinX = tmpWorldPt.x;
                                    if (tmpWorldPt.y < worldMinY) worldMinY = tmpWorldPt.y;
                                    if (tmpWorldPt.z < worldMinZ) worldMinZ = tmpWorldPt.z;
                                    if (tmpWorldPt.x > worldMaxX) worldMaxX = tmpWorldPt.x;
                                    if (tmpWorldPt.y > worldMaxY) worldMaxY = tmpWorldPt.y;
                                    if (tmpWorldPt.z > worldMaxZ) worldMaxZ = tmpWorldPt.z;
                                }

                                const safeIdxPlain = convertPrimitiveIndicesToTriangles(idx, numVerts, prim.mode);

                                let normArr = null;
                                if (norm && norm.length >= numVerts * 3) {
                                    normArr = new Float32Array(numVerts * 3);
                                    for (let p = 0; p < numVerts * 3; p++) normArr[p] = norm[p] || 0;
                                } else {
                                    const calcIdx = safeIdxPlain || Array.from({ length: numVerts }, (_, k) => k);
                                    normArr = pc.calculateNormals(posArr, calcIdx);
                                }

                                let uvArr = null;
                                if (uv && uv.length >= numVerts * 2) {
                                    uvArr = new Float32Array(numVerts * 2);
                                    for (let p = 0; p < numVerts * 2; p++) uvArr[p] = uv[p] || 0;
                                }

                                let safeIdx = null;
                                if (safeIdxPlain && safeIdxPlain.length >= 3) {
                                    let maxIdx = 0;
                                    for (let k = 0; k < safeIdxPlain.length; k++) {
                                        if (safeIdxPlain[k] > maxIdx) maxIdx = safeIdxPlain[k];
                                    }
                                    safeIdx = (maxIdx > 65535 || safeIdxPlain.length % 2 !== 0)
                                        ? new Uint32Array(safeIdxPlain)
                                        : new Uint16Array(safeIdxPlain);
                                }

                                const skObj = (n.skin !== undefined && skins[n.skin] && skins[n.skin].skin && skins[n.skin].bones.length > 0)
                                    ? skins[n.skin]
                                    : null;
                                const wantSkinStream = Boolean(skObj && joints && weights);
                                const maxJointIdx = skObj ? (skObj.bones.length - 1) : 65535;

                                subStep = `prim[${pIdx}].build_mesh`;
                                let built = null;
                                try {
                                    built = buildSingleMesh(pcApp.graphicsDevice, numVerts, posArr, normArr, uvArr, safeIdx, joints, weights, wantSkinStream, maxJointIdx);
                                } catch (meshErr) {
                                    built = buildSingleMesh(pcApp.graphicsDevice, numVerts, posArr, normArr, uvArr, safeIdx, null, null, false, 0);
                                }

                                let mesh = built.mesh;
                                let hasSkinStream = built.skinStreamAttached;

                                const mat = (prim.material !== undefined && materials[prim.material])
                                    ? materials[prim.material]
                                    : new pc.StandardMaterial();
                                let mi = new pc.MeshInstance(mesh, mat);

                                if (hasSkinStream && skObj) {
                                    let skinBoundOk = false;
                                    try {
                                        const skinInst = new pc.SkinInstance(skObj.skin);
                                        if (!skinInst.skin) skinInst.skin = skObj.skin;
                                        skinInst.bones = skObj.bones;
                                        if (typeof skinInst.updateMatrices === 'function') {
                                            skinInst.updateMatrices();
                                        }
                                        if (skinInst.skin && Array.isArray(skinInst.skin.boneNames) && skinInst.skin.boneNames.length > 0) {
                                            mi.skinInstance = skinInst;
                                            skinBoundOk = Boolean(mi.skinInstance && mi.skinInstance.skin && mi.skinInstance.skin.boneNames);
                                        }
                                    } catch (siErr) {
                                        skinBoundOk = false;
                                    }

                                    if (!skinBoundOk) {
                                        const staticBuilt = buildSingleMesh(pcApp.graphicsDevice, numVerts, posArr, normArr, uvArr, safeIdx, null, null, false, 0);
                                        mesh = staticBuilt.mesh;
                                        hasSkinStream = false;
                                        mi = new pc.MeshInstance(mesh, mat);
                                    }
                                }

                                subStep = `prim[${pIdx}].morph`;
                                if (Array.isArray(prim.targets) && prim.targets.length > 0) {
                                    try {
                                        const targets = prim.targets.map((t, tIdx) => {
                                            const dPos = (t && t.POSITION !== undefined) ? getAcc(t.POSITION) : null;
                                            const dNorm = (t && t.NORMAL !== undefined) ? getAcc(t.NORMAL) : null;
                                            const primTargetNames = (prim.extras && Array.isArray(prim.extras.targetNames))
                                                ? prim.extras.targetNames
                                                : targetNames;
                                            const mName = primTargetNames[tIdx] || targetNames[tIdx] || `Shape_${tIdx}`;

                                            const dPosArr = new Float32Array(numVerts * 3);
                                            if (dPos && dPos.length > 0) {
                                                const copyLen = Math.min(dPos.length, numVerts * 3);
                                                for (let p = 0; p < copyLen; p++) dPosArr[p] = dPos[p] || 0;
                                            }

                                            const dNormArr = new Float32Array(numVerts * 3);
                                            let hasValidNorm = false;
                                            if (dNorm && dNorm.length > 0) {
                                                const copyLen = Math.min(dNorm.length, numVerts * 3);
                                                for (let p = 0; p < copyLen; p++) dNormArr[p] = dNorm[p] || 0;
                                                hasValidNorm = true;
                                            }

                                            return new pc.MorphTarget({
                                                name: mName,
                                                deltaPositions: dPosArr,
                                                deltaNormals: hasValidNorm ? dNormArr : null
                                            });
                                        });

                                        if (targets.length > 0) {
                                            mesh.morph = new pc.Morph(targets, pcApp.graphicsDevice);
                                            mesh.update();
                                            const morphInst = new pc.MorphInstance(mesh.morph);
                                            mi.morphInstance = morphInst;
                                            const entryObj = {
                                                nodeName: (ent && ent.name) || ('Mesh_' + n.mesh),
                                                meshIndex: n.mesh,
                                                meshInstance: mi,
                                                morphInstance: morphInst,
                                                names: targets.map((t) => t.name)
                                            };
                                            morphTargetsList.push(entryObj);
                                            if (!meshIdxToMorphEntries.has(n.mesh)) {
                                                meshIdxToMorphEntries.set(n.mesh, []);
                                            }
                                            meshIdxToMorphEntries.get(n.mesh).push(entryObj);
                                        }
                                    } catch (morphErr) {
                                        console.warn(`Morph dilewati pada ${subStep}:`, morphErr);
                                        mesh.morph = null;
                                        mi.morphInstance = null;
                                        try { mesh.update(); } catch (uErr) {}
                                    }
                                }

                                meshInstances.push(mi);

                                for (let p = 0; p < numVerts * 3; p++) allPositions.push(posArr[p]);
                                if (uv && uv.length >= numVerts * 2) {
                                    for (let u = 0; u < numVerts * 2; u++) allUvs.push(uv[u] || 0);
                                }
                                if (norm && norm.length >= numVerts * 3) {
                                    for (let nm = 0; nm < numVerts * 3; nm++) allNormals.push(norm[nm] || 0);
                                }
                                if (safeIdxPlain && safeIdxPlain.length >= 3) {
                                    for (let k = 0; k < safeIdxPlain.length; k++) {
                                        allIndices.push(safeIdxPlain[k] + vtxOffset);
                                    }
                                } else {
                                    for (let k = 0; k < numVerts; k++) allIndices.push(k + vtxOffset);
                                }
                                vtxOffset += numVerts;
                            } catch (primErr) {
                                const pMsg = (primErr && primErr.message) ? primErr.message : String(primErr);
                                throw new Error(`${subStep} -> ${pMsg}`);
                            }
                        });

                        if (meshInstances.length > 0 && ent) {
                            ent.addComponent('render', { type: 'asset' });
                            ent.render.meshInstances = meshInstances;
                        }
                    }
                });

                if (allPositions.length === 0) {
                    throw new Error('Tidak ada data mesh ditemukan.');
                }

                const exprCatalog = buildVrmExpressionCatalog(gltf, morphTargetsList, meshIdxToMorphEntries, nodeIdxToMeshIdx);
                rootEnt._vrmMeta = {
                    vrmVersion: exprCatalog.vrmVersion,
                    morphSlots: exprCatalog.morphSlots,
                    expressions: exprCatalog.expressions,
                    validBindCount: exprCatalog.validBindCount,
                    invalidBindCount: exprCatalog.invalidBindCount,
                    validationWarnings: exprCatalog.validationWarnings
                };
                rootEnt._vrmVersion = exprCatalog.vrmVersion;
                rootEnt._morphInstances = morphTargetsList.map((m) => m.morphInstance);
                rootEnt._morphSlots = exprCatalog.morphSlots;
                rootEnt._morphTargets = exprCatalog.flatTargets;
                rootEnt._morphNames = exprCatalog.flatNames;
                rootEnt._vrmExpressions = exprCatalog.expressions;
                rootEnt._vrmExpressionBindings = exprCatalog.expressionBindings;
                rootEnt._vrmExpressionRawMap = exprCatalog.expressionRawMap;
                if (morphTargetsList.length > 0) {
                    rootEnt._morphInstance = morphTargetsList[0].morphInstance;
                }

                stage = 'ekstrak clip animasi';
                extractGlbAnimations(gltf, getAcc, nodeEntities, rootEnt);

                stage = 'normalisasi & memasukkan ke scene';
                // Gunakan bounds dunia yang memperhitungkan transformasi hierarki node
                const minX = Number.isFinite(worldMinX) ? worldMinX : 0;
                const minY = Number.isFinite(worldMinY) ? worldMinY : 0;
                const minZ = Number.isFinite(worldMinZ) ? worldMinZ : 0;
                const maxX = Number.isFinite(worldMaxX) ? worldMaxX : 0;
                const maxY = Number.isFinite(worldMaxY) ? worldMaxY : 0;
                const maxZ = Number.isFinite(worldMaxZ) ? worldMaxZ : 0;

                const sizeY = maxY - minY;
                const normScale = (Number.isFinite(sizeY) && sizeY > 0.001) ? (2.0 / sizeY) : 1.0;
                rootEnt.setLocalScale(normScale, normScale, normScale);
                rootEnt.setPosition(
                    -((minX + maxX) * 0.5) * normScale,
                    -minY * normScale,
                    -((minZ + maxZ) * 0.5) * normScale
                );

                let detectedBonesCount = 0;
                let helperNodesCount = 0;
                let renderCompCount = 0;
                let skinInstCount = 0;
                if (typeof window.collectRigFromEntity === 'function') {
                    const rigInfo = window.collectRigFromEntity(rootEnt, true);
                    detectedBonesCount = rigInfo.bones.length;
                    helperNodesCount = Array.isArray(rigInfo.helperNodes) ? rigInfo.helperNodes.length : 0;
                    renderCompCount = rigInfo.renderComponents.length;
                    skinInstCount = Array.isArray(rigInfo.skinInstances) ? rigInfo.skinInstances.length : 0;
                }

                rootEnt._modelDiagnostics = {
                    fileName: file.name,
                    vrmVersion: exprCatalog.vrmVersion,
                    nodeCount: nodeEntities.length,
                    skinInstanceCount: skinInstCount,
                    skinJointSlots: totalSkinJointSlots,
                    uniqueDeformBones: detectedBonesCount,
                    helperNodeCount: helperNodesCount,
                    renderComponentCount: renderCompCount,
                    morphMeshCount: morphTargetsList.length,
                    morphTargetTotal: exprCatalog.flatTargets.length,
                    vrmExpressionCount: exprCatalog.bindingCount,
                    vrmValidBinds: exprCatalog.validBindCount,
                    vrmInvalidBinds: exprCatalog.invalidBindCount,
                    textureErrors: texErrors
                };

                const cacheEntry = {
                    pos: allPositions,
                    idx: allIndices,
                    uvs: allUvs,
                    normals: allNormals
                };
                rootEnt._meshCache = [cacheEntry];
                rootEnt._isGLB = true;
                rootEnt._sourceFileName = file.name;
                if (window.meshCachePool && typeof window.meshCachePool.set === 'function') {
                    window.meshCachePool.set(rootEnt.name, rootEnt._meshCache);
                } else if (Array.isArray(window.meshCachePool)) {
                    window.meshCachePool.push(cacheEntry);
                }

                pcApp.root.addChild(rootEnt);
                st.objects.push(rootEnt);

                if (typeof window.selectObject === 'function') window.selectObject(rootEnt);
                if (typeof window.updateTree === 'function') window.updateTree();
                if (typeof window.saveState === 'function') window.saveState();

                const warnParts = [];
                if (exprCatalog.invalidBindCount > 0) {
                    warnParts.push(`⚠ ${exprCatalog.invalidBindCount} bind ekspresi invalid`);
                }
                if (texErrors.length > 0) {
                    warnParts.push(`⚠ ${texErrors.length} tekstur gagal (${texErrors[0]})`);
                }
                const warnTag = warnParts.length > 0 ? ` | ${warnParts.join(' ; ')}` : '';
                const diagLine = `✓ ${file.name} [${exprCatalog.vrmVersion}] | Nodes:${nodeEntities.length} Render:${renderCompCount} Skin:${skinInstCount} | Joints:${detectedBonesCount} | Tex:${loadedTexCount}/${(gltf.images || []).length} | Expr:${exprCatalog.bindingCount}${warnTag}`;
                setGlbStatus(diagLine);
            } catch (err) {
                const detail = (err && err.message) ? err.message : String(err);
                const msg = `Gagal import GLB/VRM [${stage}]: ${detail}`;
                console.error('GLB Import Error:', err);
                setGlbStatus('⚠ ' + msg);
            }
        };
        r.onerror = () => {
            setGlbStatus('⚠ Gagal membaca file dari penyimpanan.');
        };
        r.readAsArrayBuffer(file);
    }

    window.importGLB = importGLB;
})();
