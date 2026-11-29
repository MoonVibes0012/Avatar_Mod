/* ===== VTuber Forge — tests/test_dds_decoder.js ===== */
// Unit test Node.js untuk verifikasi decoder DDS (DXT1, DXT3 64-bit alpha, DXT5, BC7 Mode 6, dimensi non-kelipatan 4, validasi header & payload)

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
        dv.setUint32(136, 0, true); // miscFlag
        dv.setUint32(140, arraySize, true);
        dv.setUint32(144, 0, true); // miscFlags2
    }

    out.set(payloadBytes, headerLen);
    return buf;
}

// 1. Test DXT3 64-bit Alpha (memastikan piksel 0..15 membaca 16 nilai alpha 4-bit secara penuh, tidak berulang setelah piksel ke-7)
(function testDxt3Full64BitAlpha() {
    const block = new Uint8Array(16);
    // Isi 16 nibble alpha dengan nilai 0, 1, 2, ..., 15
    for (let i = 0; i < 8; i++) {
        const loNibble = (i * 2) & 0xF;
        const hiNibble = (i * 2 + 1) & 0xF;
        block[i] = loNibble | (hiNibble << 4);
    }
    // Warna putih solid (c0 = 0xFFFF, c1 = 0x0000, idx = 0)
    block[8] = 0xFF; block[9] = 0xFF;
    block[10] = 0x00; block[11] = 0x00;

    const ddsBuf = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DXT3, payloadBytes: block });
    const res = ddsLoader.decodeToRgba(ddsBuf);

    assert.strictEqual(res.width, 4);
    assert.strictEqual(res.height, 4);
    for (let p = 0; p < 16; p++) {
        const expectedAlpha = p * 17;
        assert.strictEqual(res.rgba[p * 4 + 3], expectedAlpha, `DXT3 pixel ${p} alpha mismatch`);
    }
    console.log('✓ testDxt3Full64BitAlpha passed');
})();

// 2. Test dimensi non-kelipatan 4 (misal 5x3 -> membutuhkan 2x1 blok = 16 byte DXT1)
(function testNonMultipleOf4Dimensions() {
    const payload = new Uint8Array(16); // 2 blok DXT1
    // Blok 0: merah (0xF800)
    payload[0] = 0x00; payload[1] = 0xF8;
    // Blok 1: hijau (0x07E0)
    payload[8] = 0xE0; payload[9] = 0x07;

    const ddsBuf = buildDdsBuffer({ width: 5, height: 3, fourCC: FOURCC_DXT1, payloadBytes: payload });
    const res = ddsLoader.decodeToRgba(ddsBuf);

    assert.strictEqual(res.rgba.length, 5 * 3 * 4);
    // Piksel (0,0) -> merah
    assert.strictEqual(res.rgba[0], 255);
    assert.strictEqual(res.rgba[1], 0);
    // Piksel (4,0) -> hijau
    assert.strictEqual(res.rgba[4 * 4], 0);
    assert.strictEqual(res.rgba[4 * 4 + 1], 255);
    console.log('✓ testNonMultipleOf4Dimensions passed');
})();

// 3. Test BC7 Mode 6 & perbedaan sRGB (DXGI 98 vs DXGI 99)
(function testBc7Mode6AndSrgbMapping() {
    // Bangun blok BC7 Mode 6 (128 bit):
    // bit 0..5 = 0, bit 6 = 1 (Mode 6)
    // R0=64 (mid-gray ~128), R1=64, G0=64, G1=64, B0=64, B1=64, A0=127, A1=127, P0=0, P1=0, indices=0
    const bits = new Array(128).fill(0);
    bits[6] = 1; // Mode 6
    function writeBits(start, count, val) {
        for (let i = 0; i < count; i++) {
            bits[start + i] = (val >> i) & 1;
        }
    }
    let cursor = 7;
    writeBits(cursor, 7, 64); cursor += 7; // R0
    writeBits(cursor, 7, 64); cursor += 7; // R1
    writeBits(cursor, 7, 64); cursor += 7; // G0
    writeBits(cursor, 7, 64); cursor += 7; // G1
    writeBits(cursor, 7, 64); cursor += 7; // B0
    writeBits(cursor, 7, 64); cursor += 7; // B1
    writeBits(cursor, 7, 127); cursor += 7; // A0
    writeBits(cursor, 7, 127); cursor += 7; // A1
    writeBits(cursor, 1, 0); cursor += 1; // P0
    writeBits(cursor, 1, 0); cursor += 1; // P1

    const block = new Uint8Array(16);
    for (let i = 0; i < 128; i++) {
        if (bits[i]) block[i >> 3] |= (1 << (i & 7));
    }

    // DXGI 98 (BC7_UNORM - linear, tidak boleh dikonversi sRGB->linear)
    const bufLinear = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 98, payloadBytes: block });
    const resLinear = ddsLoader.decodeToRgba(bufLinear);
    assert.strictEqual(resLinear.isSrgb, false);
    assert.strictEqual(resLinear.rgba[0], 128);
    assert.strictEqual(resLinear.rgba[3], 254);

    // DXGI 99 (BC7_UNORM_SRGB - sRGB -> linear ~55)
    const bufSrgb = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 99, payloadBytes: block });
    const resSrgb = ddsLoader.decodeToRgba(bufSrgb);
    assert.strictEqual(resSrgb.isSrgb, true);
    assert.ok(resSrgb.rgba[0] >= 54 && resSrgb.rgba[0] <= 56, `Expected linear ~55, got ${resSrgb.rgba[0]}`);
    console.log('✓ testBc7Mode6AndSrgbMapping passed');
})();

// 4. Test file terpotong, header magic rusak, dimensi ekstrem, dan format tidak didukung
(function testErrorHandling() {
    // Payload terpotong (4x4 DXT5 butuh 16 byte, hanya dikasih 8 byte)
    const truncatedDxt5 = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DXT5, payloadBytes: new Uint8Array(8) });
    assert.throws(() => ddsLoader.decodeToRgba(truncatedDxt5), /terpotong atau korup/);

    // Magic header rusak
    const badMagic = new ArrayBuffer(140);
    new DataView(badMagic).setUint32(0, 0x12345678, true);
    assert.throws(() => ddsLoader.decodeToRgba(badMagic), /Signature magic DDS tidak valid/);

    // Dimensi ekstrem
    const hugeDim = buildDdsBuffer({ width: 32768, height: 32768, fourCC: FOURCC_DXT1, payloadBytes: new Uint8Array(8) });
    assert.throws(() => ddsLoader.decodeToRgba(hugeDim), /melebihi batas/);

    // DXGI format tidak didukung (misal BC5 = 83)
    const unsupportedBc5 = buildDdsBuffer({ width: 4, height: 4, fourCC: FOURCC_DX10, dxgiFormat: 83, payloadBytes: new Uint8Array(16) });
    assert.throws(() => ddsLoader.decodeToRgba(unsupportedBc5), /DXGI_FORMAT_BC5_UNORM/);

    console.log('✓ testErrorHandling passed');
})();

console.log('All DDS decoder unit tests passed successfully!');
