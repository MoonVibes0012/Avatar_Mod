/* ===== VTuber Forge — tests/test_dds_decoder.js ===== */
// Unit test Node.js dengan decoder referensi independen untuk verifikasi DXT1, DXT3/BC2, DXT5/BC3, dan BC7 Mode 0..7

'use strict';

const assert = require('assert');
const ddsLoader = require('../app/src/main/assets/js/io/dds_loader.js');

const DDS_MAGIC = 0x20534444;
const DDPF_FOURCC = 0x4;
const FOURCC_DXT1 = 0x31545844;
const FOURCC_DXT3 = 0x33545844;
const FOURCC_DXT5 = 0x35545844;
const FOURCC_DX10 = 0x30315844;

function buildDdsBuffer(options) {
    const {
        width = 4,
        height = 4,
        fourCC = FOURCC_DXT1,
        dxgiFormat = null,
        resourceDimension = 3,
        miscFlag = 0,
        arraySize = 1,
        caps2 = 0,
        payloadBytes = new Uint8Array(8)
    } = options;

    const hasDx10 = fourCC === FOURCC_DX10;
    const headerLen = hasDx10 ? 148 : 128;
    const buf = new ArrayBuffer(headerLen + payloadBytes.length);
    const dv = new DataView(buf);
    const out = new Uint8Array(buf);

    dv.setUint32(0, DDS_MAGIC, true);
    dv.setUint32(4, 124, true); // dwSize
    dv.setUint32(8, 0x1007, true); // dwFlags
    dv.setUint32(12, height, true);
    dv.setUint32(16, width, true);
    dv.setUint32(76, 32, true); // ddspf.dwSize
    dv.setUint32(80, DDPF_FOURCC, true);
    dv.setUint32(84, fourCC, true);
    dv.setUint32(112, caps2, true);

    if (hasDx10) {
        dv.setUint32(128, dxgiFormat, true);
        dv.setUint32(132, resourceDimension, true);
        dv.setUint32(136, miscFlag, true);
        dv.setUint32(140, arraySize, true);
        dv.setUint32(144, 0, true); // miscFlags2
    }

    out.set(payloadBytes, headerLen);
    return buf;
}

/**
 * Decoder referensi independen berbasis spesifikasi Microsoft Direct3D / Khronos Data Format
 */
function referenceDecodeColorBlock(c0, c1, idxBits, allowPunchThroughAlpha) {
    const unpack565 = (c) => [
        Math.round(((c >> 11) & 0x1f) * 255 / 31),
        Math.round(((c >> 5) & 0x3f) * 255 / 63),
        Math.round((c & 0x1f) * 255 / 31)
    ];
    const rgb0 = unpack565(c0);
    const rgb1 = unpack565(c1);
    const colors = [
        [rgb0[0], rgb0[1], rgb0[2], 255],
        [rgb1[0], rgb1[1], rgb1[2], 255],
        [0, 0, 0, 255],
        [0, 0, 0, 255]
    ];

    if (!allowPunchThroughAlpha || c0 > c1) {
        for (let ch = 0; ch < 3; ch++) {
            colors[2][ch] = Math.round((2 * rgb0[ch] + rgb1[ch]) / 3);
            colors[3][ch] = Math.round((rgb0[ch] + 2 * rgb1[ch]) / 3);
        }
    } else {
        for (let ch = 0; ch < 3; ch++) {
            colors[2][ch] = Math.round((rgb0[ch] + rgb1[ch]) / 2);
        }
        colors[3] = [0, 0, 0, 0];
    }

    const pixels = new Uint8Array(64);
    for (let i = 0; i < 16; i++) {
        const code = (idxBits >>> (i * 2)) & 0x3;
        pixels.set(colors[code], i * 4);
    }
    return pixels;
}

function referenceSrgbToLinearByte(c) {
    const s = c / 255;
    const lin = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    return Math.max(0, Math.min(255, Math.round(lin * 255)));
}

// 1. Test DXT3/BC2 64-bit Alpha + aturan warna c0 <= c1 terhadap decoder referensi
(function testDxt3FullAlphaAndColorModeC0LeC1() {
    const block = new Uint8Array(16);
    for (let i = 0; i < 8; i++) {
        const loNibble = (i * 2) & 0xF;
        const hiNibble = (i * 2 + 1) & 0xF;
        block[i] = loNibble | (hiNibble << 4);
    }
    // Sengaja pilih c0 < c1 (c0 = 0x001F biru murni, c1 = 0xF800 merah murni)
    const c0 = 0x001F;
    const c1 = 0xF800;
    const idxBits = 0xE4E4E4E4; // Pola 0, 1, 2, 3 berulang di tiap baris
    block[8] = c0 & 0xff; block[9] = (c0 >> 8) & 0xff;
    block[10] = c1 & 0xff; block[11] = (c1 >> 8) & 0xff;
    block[12] = idxBits & 0xff;
    block[13] = (idxBits >>> 8) & 0xff;
    block[14] = (idxBits >>> 16) & 0xff;
    block[15] = (idxBits >>> 24) & 0xff;

    const refColors = referenceDecodeColorBlock(c0, c1, idxBits, false);

    // Uji baik FourCC DXT3 maupun DX10 BC2_UNORM (74) dan BC2_UNORM_SRGB (75)
    const ddsLegacy = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DXT3, payloadBytes: block });
    const resLegacy = ddsLoader.decodeToRgba(ddsLegacy);

    const ddsDx10Linear = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 74, payloadBytes: block });
    const resDx10Linear = ddsLoader.decodeToRgba(ddsDx10Linear);

    const ddsDx10Srgb = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 75, payloadBytes: block });
    const resDx10Srgb = ddsLoader.decodeToRgba(ddsDx10Srgb);

    for (let p = 0; p < 16; p++) {
        const expectedAlpha = p * 17;
        assert.strictEqual(resLegacy.rgba[p * 4], refColors[p * 4], `DXT3 R mismatch at ${p}`);
        assert.strictEqual(resLegacy.rgba[p * 4 + 1], refColors[p * 4 + 1], `DXT3 G mismatch at ${p}`);
        assert.strictEqual(resLegacy.rgba[p * 4 + 2], refColors[p * 4 + 2], `DXT3 B mismatch at ${p}`);
        assert.strictEqual(resLegacy.rgba[p * 4 + 3], expectedAlpha, `DXT3 A mismatch at ${p}`);

        // BC2_UNORM (74) harus identik dengan legacy DXT3
        assert.deepStrictEqual(
            resDx10Linear.rgba.subarray(p * 4, p * 4 + 4),
            resLegacy.rgba.subarray(p * 4, p * 4 + 4)
        );

        // BC2_UNORM_SRGB (75) mengonversi RGB sRGB->linear namun mempertahankan alpha linear
        assert.strictEqual(resDx10Srgb.rgba[p * 4], referenceSrgbToLinearByte(refColors[p * 4]));
        assert.strictEqual(resDx10Srgb.rgba[p * 4 + 1], referenceSrgbToLinearByte(refColors[p * 4 + 1]));
        assert.strictEqual(resDx10Srgb.rgba[p * 4 + 2], referenceSrgbToLinearByte(refColors[p * 4 + 2]));
        assert.strictEqual(resDx10Srgb.rgba[p * 4 + 3], expectedAlpha);
    }
    console.log('✓ testDxt3FullAlphaAndColorModeC0LeC1 passed');
})();

// 2. Test DXT5/BC3 untuk kedua mode alpha (a0 > a1 dan a0 <= a1) serta warna c0 <= c1
(function testDxt5AlphaBothModesAndColorC0LeC1() {
    // Blok 0: a0 = 210 > a1 = 70 (8 nilai interpolasi), c0 = 0x07E0 < c1 = 0xFFFF
    const block0 = new Uint8Array(16);
    block0[0] = 210;
    block0[1] = 70;
    // Pilih 8 indeks alpha 0..7 pada piksel 0..7 (3 bit per piksel = 24 bit: 0b111_110_101_100_011_010_001_000 = 0xFAC688)
    block0[2] = 0x88; block0[3] = 0xC6; block0[4] = 0xFA;
    // Piksel 8..15 memakai indeks 7,6,5,4,3,2,1,0 (0b000_001_010_011_100_101_110_111 = 0x053977)
    block0[5] = 0x77; block0[6] = 0x39; block0[7] = 0x05;
    const c0 = 0x07E0;
    const c1 = 0xFFFF;
    const idxBits = 0x1B1B1B1B; // Pola 3, 2, 1, 0
    block0[8] = c0 & 0xff; block0[9] = (c0 >> 8) & 0xff;
    block0[10] = c1 & 0xff; block0[11] = (c1 >> 8) & 0xff;
    block0[12] = idxBits & 0xff;
    block0[13] = (idxBits >>> 8) & 0xff;
    block0[14] = (idxBits >>> 16) & 0xff;
    block0[15] = (idxBits >>> 24) & 0xff;

    // Blok 1: a0 = 50 <= a1 = 200 (6 nilai interpolasi + konstanta 0 dan 255 pada index 6 & 7)
    const block1 = new Uint8Array(16);
    block1[0] = 50;
    block1[1] = 200;
    block1[2] = 0x88; block1[3] = 0xC6; block1[4] = 0xFA;
    block1[5] = 0x77; block1[6] = 0x39; block1[7] = 0x05;
    block1[8] = c0 & 0xff; block1[9] = (c0 >> 8) & 0xff;
    block1[10] = c1 & 0xff; block1[11] = (c1 >> 8) & 0xff;
    block1[12] = idxBits & 0xff;
    block1[13] = (idxBits >>> 8) & 0xff;
    block1[14] = (idxBits >>> 16) & 0xff;
    block1[15] = (idxBits >>> 24) & 0xff;

    const payload = new Uint8Array(32);
    payload.set(block0, 0);
    payload.set(block1, 16);

    // Dimensi 8x4 (2 blok horizontal)
    const ddsBuf = buildDdsBuffer({ width: 8, height: 4, fourCC: FOURCC_DXT5, payloadBytes: payload });
    const res = ddsLoader.decodeToRgba(ddsBuf);
    const refColor = referenceDecodeColorBlock(c0, c1, idxBits, false);

    const expectedAlphaMode0 = [
        210,
        70,
        Math.round((6 * 210 + 1 * 70) / 7),
        Math.round((5 * 210 + 2 * 70) / 7),
        Math.round((4 * 210 + 3 * 70) / 7),
        Math.round((3 * 210 + 4 * 70) / 7),
        Math.round((2 * 210 + 5 * 70) / 7),
        Math.round((1 * 210 + 6 * 70) / 7)
    ];

    const expectedAlphaMode1 = [
        50,
        200,
        Math.round((4 * 50 + 1 * 200) / 5),
        Math.round((3 * 50 + 2 * 200) / 5),
        Math.round((2 * 50 + 3 * 200) / 5),
        Math.round((1 * 50 + 4 * 200) / 5),
        0,
        255
    ];

    for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
            const cell = py * 4 + px;
            const aIdx = cell < 8 ? cell : (15 - cell);

            // Verifikasi blok 0 (x = px)
            const dst0 = (py * 8 + px) * 4;
            assert.strictEqual(res.rgba[dst0], refColor[cell * 4]);
            assert.strictEqual(res.rgba[dst0 + 1], refColor[cell * 4 + 1]);
            assert.strictEqual(res.rgba[dst0 + 2], refColor[cell * 4 + 2]);
            assert.strictEqual(res.rgba[dst0 + 3], expectedAlphaMode0[aIdx], `DXT5 block0 alpha mismatch at cell ${cell}`);

            // Verifikasi blok 1 (x = 4 + px)
            const dst1 = (py * 8 + (4 + px)) * 4;
            assert.strictEqual(res.rgba[dst1 + 3], expectedAlphaMode1[aIdx], `DXT5 block1 alpha mismatch at cell ${cell}`);
        }
    }
    console.log('✓ testDxt5AlphaBothModesAndColorC0LeC1 passed');
})();

// 3. Test dimensi non-kelipatan 4 multi-blok (misal 7x5 -> 2x2 blok = 32 byte DXT1)
(function testNonMultipleOf4MultiBlock() {
    const payload = new Uint8Array(32); // 4 blok DXT1
    // Blok (0,0): merah (0xF800)
    payload[0] = 0x00; payload[1] = 0xF8;
    // Blok (1,0): hijau (0x07E0)
    payload[8] = 0xE0; payload[9] = 0x07;
    // Blok (0,1): biru (0x001F)
    payload[16] = 0x1F; payload[17] = 0x00;
    // Blok (1,1): putih (0xFFFF)
    payload[24] = 0xFF; payload[25] = 0xFF;

    const ddsBuf = buildDdsBuffer({ width: 7, height: 5, fourCC: FOURCC_DXT1, payloadBytes: payload });
    const res = ddsLoader.decodeToRgba(ddsBuf);

    assert.strictEqual(res.rgba.length, 7 * 5 * 4);
    // (0,0) merah
    assert.strictEqual(res.rgba[0], 255);
    assert.strictEqual(res.rgba[1], 0);
    // (6,0) hijau
    assert.strictEqual(res.rgba[6 * 4], 0);
    assert.strictEqual(res.rgba[6 * 4 + 1], 255);
    // (0,4) biru
    assert.strictEqual(res.rgba[(4 * 7 + 0) * 4 + 2], 255);
    // (6,4) putih
    const cornerIdx = (4 * 7 + 6) * 4;
    assert.deepStrictEqual(Array.from(res.rgba.subarray(cornerIdx, cornerIdx + 4)), [255, 255, 255, 255]);
    console.log('✓ testNonMultipleOf4MultiBlock passed');
})();

// 4. Test multi-blok BC7 Mode 6 (dengan indeks interpolasi bervariasi) & perbedaan sRGB (DXGI 98 vs 99)
(function testBc7Mode6MultiBlockAndSrgbMapping() {
    function buildBc7Mode6Block(r0, r1, g0, g1, b0, b1, a0, a1, p0, p1, indexFill) {
        const bits = new Array(128).fill(0);
        bits[6] = 1; // Mode 6
        const writeBits = (start, count, val) => {
            for (let i = 0; i < count; i++) bits[start + i] = (val >> i) & 1;
        };
        let cursor = 7;
        writeBits(cursor, 7, r0); cursor += 7;
        writeBits(cursor, 7, r1); cursor += 7;
        writeBits(cursor, 7, g0); cursor += 7;
        writeBits(cursor, 7, g1); cursor += 7;
        writeBits(cursor, 7, b0); cursor += 7;
        writeBits(cursor, 7, b1); cursor += 7;
        writeBits(cursor, 7, a0); cursor += 7;
        writeBits(cursor, 7, a1); cursor += 7;
        writeBits(cursor, 1, p0); cursor += 1;
        writeBits(cursor, 1, p1); cursor += 1;

        // Pixel 0 anchor index = 3 bit (gunakan min(indexFill, 7))
        writeBits(cursor, 3, Math.min(7, indexFill)); cursor += 3;
        for (let i = 1; i < 16; i++) {
            writeBits(cursor, 4, indexFill & 0xF);
            cursor += 4;
        }

        const block = new Uint8Array(16);
        for (let i = 0; i < 128; i++) {
            if (bits[i]) block[i >> 3] |= (1 << (i & 7));
        }
        return block;
    }

    // 2 blok BC7 Mode 6 (8x4): blok 0 dengan index=0 (endpoint 0), blok 1 dengan index=15 pada piksel 1..15 (endpoint 1)
    const blk0 = buildBc7Mode6Block(64, 127, 32, 96, 16, 80, 127, 64, 0, 1, 0);
    const blk1 = buildBc7Mode6Block(10, 100, 20, 110, 30, 120, 127, 127, 0, 1, 15);
    const payload = new Uint8Array(32);
    payload.set(blk0, 0);
    payload.set(blk1, 16);

    const bufLinear = buildDdsBuffer({ width: 8, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: payload });
    const resLinear = ddsLoader.decodeToRgba(bufLinear);
    assert.strictEqual(resLinear.isSrgb, false);
    // Blok 0 piksel (0,0): R0=(64<<1)|0 = 128, G0=64, B0=32, A0=254
    assert.deepStrictEqual(Array.from(resLinear.rgba.subarray(0, 4)), [128, 64, 32, 254]);
    // Blok 1 piksel (5,0) [index=15 -> endpoint 1]: R1=(100<<1)|1 = 201, G1=221, B1=241, A1=255
    const b1Pix1 = 5 * 4;
    assert.deepStrictEqual(Array.from(resLinear.rgba.subarray(b1Pix1, b1Pix1 + 4)), [201, 221, 241, 255]);

    const bufSrgb = buildDdsBuffer({ width: 8, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 99, payloadBytes: payload });
    const resSrgb = ddsLoader.decodeToRgba(bufSrgb);
    assert.strictEqual(resSrgb.isSrgb, true);
    assert.strictEqual(resSrgb.rgba[0], referenceSrgbToLinearByte(128));
    assert.strictEqual(resSrgb.rgba[3], 254); // Alpha tetap linear
    console.log('✓ testBc7Mode6MultiBlockAndSrgbMapping passed');
})();

// 4b. Test BC7 Mode 5 (termasuk channel rotation dan interpolasi warna/alpha terpisah)
(function testBc7Mode5WithChannelRotation() {
    function buildBc7Mode5Block(rotation, r0, r1, g0, g1, b0, b1, a0, a1, colorIdxFill, alphaIdxFill) {
        const bits = new Array(128).fill(0);
        bits[5] = 1; // Mode 5 (0b100000 LSB-first)
        const writeBits = (start, count, val) => {
            for (let i = 0; i < count; i++) bits[start + i] = (val >> i) & 1;
        };
        let cursor = 6;
        writeBits(cursor, 2, rotation); cursor += 2;
        writeBits(cursor, 7, r0); cursor += 7;
        writeBits(cursor, 7, r1); cursor += 7;
        writeBits(cursor, 7, g0); cursor += 7;
        writeBits(cursor, 7, g1); cursor += 7;
        writeBits(cursor, 7, b0); cursor += 7;
        writeBits(cursor, 7, b1); cursor += 7;
        writeBits(cursor, 8, a0); cursor += 8;
        writeBits(cursor, 8, a1); cursor += 8;

        // Color indices: 1 bit anchor untuk pixel 0, 2 bit untuk pixel 1..15
        writeBits(cursor, 1, colorIdxFill & 1); cursor += 1;
        for (let i = 1; i < 16; i++) {
            writeBits(cursor, 2, colorIdxFill & 3);
            cursor += 2;
        }

        // Alpha indices: 1 bit anchor untuk pixel 0, 2 bit untuk pixel 1..15
        writeBits(cursor, 1, alphaIdxFill & 1); cursor += 1;
        for (let i = 1; i < 16; i++) {
            writeBits(cursor, 2, alphaIdxFill & 3);
            cursor += 2;
        }

        const block = new Uint8Array(16);
        for (let i = 0; i < 128; i++) {
            if (bits[i]) block[i >> 3] |= (1 << (i & 7));
        }
        return block;
    }

    // rotation = 1 (menukar R dan A), colorIdx=0 (endpoint 0), alphaIdx=3 (endpoint 1 untuk pixel 1..15)
    // r0 = 32 -> R0 = (32<<1)|(32>>6) = 64, g0 = 64 -> G0 = (64<<1)|(64>>6) = 129, b0 = 0 -> B0 = 0, a1 = 220
    const blk = buildBc7Mode5Block(1, 32, 127, 64, 127, 0, 127, 50, 220, 0, 3);
    const buf = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: blk });
    const res = ddsLoader.decodeToRgba(buf);

    // Pixel 1 (index=1, offset=4): R dan A tertukar karena rotation=1 -> R=220, G=129, B=0, A=64
    assert.deepStrictEqual(Array.from(res.rgba.subarray(4, 8)), [220, 129, 0, 64]);
    console.log('✓ testBc7Mode5WithChannelRotation passed');
})();

// 4c. Test BC7 Mode 0..4 & Mode 7 (semua mode partisi 2-subset, 3-subset, dan dual-index)
(function testBc7AllRemainingModes() {
    const packBits = (fn) => {
        const bits = new Array(128).fill(0);
        let cursor = 0;
        const w = (count, val) => {
            for (let i = 0; i < count; i++) bits[cursor++] = (val >> i) & 1;
        };
        fn(w, bits);
        assert.strictEqual(cursor, 128, `BC7 block bit length must be 128, got ${cursor}`);
        const block = new Uint8Array(16);
        for (let i = 0; i < 128; i++) {
            if (bits[i]) block[i >> 3] |= (1 << (i & 7));
        }
        return block;
    };

    // Mode 0 (3 subsets, 4-bit partition, 4-bit RGB + unique P-bit, 3-bit indices)
    // Partition 0: pixel 0 -> subset 0, pixel 2 -> subset 1, pixel 9 -> subset 2
    const blkMode0 = packBits((w) => {
        w(1, 1); // mode 0
        w(4, 0); // partition 0
        // R0..R5 (6 endpoints)
        w(4, 15); w(4, 15); w(4, 0); w(4, 0); w(4, 0); w(4, 0);
        // G0..G5
        w(4, 0); w(4, 0); w(4, 15); w(4, 15); w(4, 0); w(4, 0);
        // B0..B5
        w(4, 0); w(4, 0); w(4, 0); w(4, 0); w(4, 15); w(4, 15);
        // 6 unique P-bits = 1
        for (let i = 0; i < 6; i++) w(1, 1);
        // 16 indices (anchors at 0, 3, 15 use 2 bits; others use 3 bits) -> all 0 (endpoint 0 of each subset)
        for (let i = 0; i < 16; i++) {
            const isAnchor = (i === 0 || i === 3 || i === 15);
            w(isAnchor ? 2 : 3, 0);
        }
    });
    const resM0 = ddsLoader.decodeToRgba(buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: blkMode0 }));
    // Dengan P-bit = 1 pada Mode 0 (5-bit setelah P-bit): nilai mentah 0 -> (0<<1)|1 = 1 -> (1<<3)|(1>>2) = 8
    assert.deepStrictEqual(Array.from(resM0.rgba.subarray(0, 4)), [255, 8, 8, 255]);       // pixel 0 (subset 0 -> merah + P-bit)
    assert.deepStrictEqual(Array.from(resM0.rgba.subarray(2 * 4, 2 * 4 + 4)), [8, 255, 8, 255]); // pixel 2 (subset 1 -> hijau + P-bit)
    assert.deepStrictEqual(Array.from(resM0.rgba.subarray(9 * 4, 9 * 4 + 4)), [8, 8, 255, 255]); // pixel 9 (subset 2 -> biru + P-bit)

    // Mode 1 (2 subsets, 6-bit partition, 6-bit RGB + shared P-bit, 3-bit indices)
    // Partition 0: pixel 0 -> subset 0, pixel 2 -> subset 1
    const blkMode1 = packBits((w) => {
        w(2, 0b10); // mode 1
        w(6, 0);    // partition 0
        // R0..R3 (4 endpoints)
        w(6, 0); w(6, 0); w(6, 63); w(6, 63);
        // G0..G3
        w(6, 63); w(6, 63); w(6, 63); w(6, 63);
        // B0..B3
        w(6, 0); w(6, 0); w(6, 0); w(6, 0);
        // 2 shared P-bits
        w(1, 1); w(1, 1);
        // 16 indices (anchors at 0, 15 use 2 bits; others 3 bits)
        for (let i = 0; i < 16; i++) {
            const isAnchor = (i === 0 || i === 15);
            w(isAnchor ? 2 : 3, 0);
        }
    });
    const resM1 = ddsLoader.decodeToRgba(buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: blkMode1 }));
    // Dengan shared P-bit = 1 pada Mode 1 (7-bit setelah P-bit): nilai mentah 0 -> (0<<1)|1 = 1 -> (1<<1)|(1>>6) = 2
    assert.deepStrictEqual(Array.from(resM1.rgba.subarray(0, 4)), [2, 255, 2, 255]);         // subset 0 -> hijau + P-bit
    assert.deepStrictEqual(Array.from(resM1.rgba.subarray(2 * 4, 2 * 4 + 4)), [255, 255, 2, 255]); // subset 1 -> kuning + P-bit

    // Mode 2 (3 subsets, 6-bit partition, 5-bit RGB, no P-bit, 2-bit indices)
    const blkMode2 = packBits((w) => {
        w(3, 0b100); // mode 2
        w(6, 0);     // partition 0
        w(5, 31); w(5, 31); w(5, 0); w(5, 0); w(5, 31); w(5, 31);
        w(5, 0); w(5, 0); w(5, 31); w(5, 31); w(5, 0); w(5, 0);
        w(5, 31); w(5, 31); w(5, 0); w(5, 0); w(5, 0); w(5, 0);
        for (let i = 0; i < 16; i++) {
            const isAnchor = (i === 0 || i === 3 || i === 15);
            w(isAnchor ? 1 : 2, 0);
        }
    });
    const resM2 = ddsLoader.decodeToRgba(buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: blkMode2 }));
    assert.deepStrictEqual(Array.from(resM2.rgba.subarray(0, 4)), [255, 0, 255, 255]);         // subset 0 -> magenta
    assert.deepStrictEqual(Array.from(resM2.rgba.subarray(2 * 4, 2 * 4 + 4)), [0, 255, 0, 255]);   // subset 1 -> hijau
    assert.deepStrictEqual(Array.from(resM2.rgba.subarray(9 * 4, 9 * 4 + 4)), [255, 0, 0, 255]);   // subset 2 -> merah

    // Mode 3 (2 subsets, 6-bit partition, 7-bit RGB + unique P-bit, 2-bit indices)
    const blkMode3 = packBits((w) => {
        w(4, 0b1000); // mode 3
        w(6, 0);      // partition 0
        w(7, 0); w(7, 0); w(7, 127); w(7, 127);
        w(7, 0); w(7, 0); w(7, 127); w(7, 127);
        w(7, 127); w(7, 127); w(7, 127); w(7, 127);
        for (let i = 0; i < 4; i++) w(1, 1);
        for (let i = 0; i < 16; i++) {
            const isAnchor = (i === 0 || i === 15);
            w(isAnchor ? 1 : 2, 0);
        }
    });
    const resM3 = ddsLoader.decodeToRgba(buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: blkMode3 }));
    // Dengan P-bit = 1 pada Mode 3 (8-bit setelah P-bit): nilai mentah 0 -> (0<<1)|1 = 1
    assert.deepStrictEqual(Array.from(resM3.rgba.subarray(0, 4)), [1, 1, 255, 255]);           // subset 0 -> biru + P-bit
    assert.deepStrictEqual(Array.from(resM3.rgba.subarray(2 * 4, 2 * 4 + 4)), [255, 255, 255, 255]); // subset 1 -> putih

    // Mode 4 (1 subset, 2-bit rotation, 1-bit indexSelection, 5-bit RGB, 6-bit A, 2-bit idx1, 3-bit idx2)
    // indexSelection = 1 -> color memakai 3-bit idx2 (7 = endpoint 1), alpha memakai 2-bit idx1 (0 = endpoint 0)
    const blkMode4 = packBits((w) => {
        w(5, 0b10000); // mode 4
        w(2, 0);       // rotation 0
        w(1, 1);       // indexSelection = 1
        w(5, 0); w(5, 31); // R0=0, R1=255
        w(5, 0); w(5, 0);  // G0=0, G1=0
        w(5, 0); w(5, 31); // B0=0, B1=255
        w(6, 16); w(6, 63); // A0=(16<<2)|(16>>4)=65, A1=255
        // idx1 (16 pixels: pixel 0 is 1-bit, others 2-bit) -> all 0 (A0=65)
        for (let i = 0; i < 16; i++) w(i === 0 ? 1 : 2, 0);
        // idx2 (16 pixels: pixel 0 is 2-bit, others 3-bit) -> pixel 1..15 = 7 (endpoint 1: R=255, G=0, B=255)
        for (let i = 0; i < 16; i++) w(i === 0 ? 2 : 3, i === 0 ? 3 : 7);
    });
    const resM4 = ddsLoader.decodeToRgba(buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: blkMode4 }));
    assert.deepStrictEqual(Array.from(resM4.rgba.subarray(4, 8)), [255, 0, 255, 65]);

    // Mode 7 (2 subsets, 6-bit partition, 5-bit RGBA + unique P-bit, 2-bit indices)
    const blkMode7 = packBits((w) => {
        w(8, 0b10000000); // mode 7
        w(6, 0);          // partition 0
        w(5, 31); w(5, 31); w(5, 0); w(5, 0);
        w(5, 16); w(5, 16); w(5, 31); w(5, 31);
        w(5, 0); w(5, 0); w(5, 0); w(5, 0);
        w(5, 16); w(5, 16); w(5, 31); w(5, 31);
        for (let i = 0; i < 4; i++) w(1, 1);
        for (let i = 0; i < 16; i++) {
            const isAnchor = (i === 0 || i === 15);
            w(isAnchor ? 1 : 2, 0);
        }
    });
    const resM7 = ddsLoader.decodeToRgba(buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: blkMode7 }));
    // Dengan P-bit = 1 pada Mode 7 (6-bit setelah P-bit): nilai mentah 0 -> (0<<1)|1 = 1 -> (1<<2)|(1>>4) = 4
    // subset 0: R=(31<<1|1)=63 -> 255, G=(16<<1|1)=33 -> (33<<2)|(33>>4)=134, B=4, A=134
    assert.deepStrictEqual(Array.from(resM7.rgba.subarray(0, 4)), [255, 134, 4, 134]);
    // subset 1: R=4, G=255, B=4, A=255
    assert.deepStrictEqual(Array.from(resM7.rgba.subarray(2 * 4, 2 * 4 + 4)), [4, 255, 4, 255]);

    console.log('✓ testBc7AllRemainingModes (Modes 0, 1, 2, 3, 4, 7) passed');
})();

// 5. Test file terpotong, header magic rusak, dimensi ekstrem, cubemap DX10, dan format tidak didukung
(function testErrorHandling() {
    const truncatedDxt5 = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DXT5, payloadBytes: new Uint8Array(8) });
    assert.throws(() => ddsLoader.decodeToRgba(truncatedDxt5), /terpotong atau korup/);

    const badMagic = new ArrayBuffer(140);
    new DataView(badMagic).setUint32(0, 0x12345678, true);
    assert.throws(() => ddsLoader.decodeToRgba(badMagic), /Signature magic DDS tidak valid/);

    const hugeDim = buildDdsBuffer({ width: 32768, height: 32768, fourCC: FOURCC_DXT1, payloadBytes: new Uint8Array(8) });
    assert.throws(() => ddsLoader.decodeToRgba(hugeDim), /melebihi batas/);

    const dx10Cubemap = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, miscFlag: 0x4, payloadBytes: new Uint8Array(16) });
    assert.throws(() => ddsLoader.decodeToRgba(dx10Cubemap), /Cubemap/);

    const unsupportedBc5 = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 83, payloadBytes: new Uint8Array(16) });
    assert.throws(() => ddsLoader.decodeToRgba(unsupportedBc5), /DXGI_FORMAT_BC5_UNORM/);

    console.log('✓ testErrorHandling passed');
})();

console.log('All DDS decoder unit tests passed successfully!');
