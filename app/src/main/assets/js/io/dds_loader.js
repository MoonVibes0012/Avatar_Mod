/* ===== VTuber Forge — js/io/dds_loader.js ===== */
// Decoder tekstur .DDS (DXT1/BC1, DXT3/BC2, DXT5/BC3, dan DXGI BC7 Mode 0–7)

(function () {
    'use strict';

    const DDS_MAGIC = 0x20534444; // "DDS " (little-endian)
    const DDS_HEADER_SIZE = 124;
    const DDS_PIXELFORMAT_SIZE = 32;
    const DDS_MIN_BYTES = 128;
    const DDS_DX10_MIN_BYTES = 148;

    const DDPF_FOURCC = 0x4;
    const DDSCAPS2_CUBEMAP = 0x200;
    const DDS_DX10_MISC_TEXTURECUBE = 0x4;

    const FOURCC_DXT1 = 0x31545844;
    const FOURCC_DXT3 = 0x33545844;
    const FOURCC_DXT5 = 0x35545844;
    const FOURCC_DX10 = 0x30315844;

    const MAX_TEXTURE_DIMENSION = 16384;
    const MAX_RGBA_BYTES = 256 * 1024 * 1024; // Batas aman 256 MB untuk buffer RGBA

    // Tabel lookup precomputed sRGB -> Linear untuk performa cepat
    const SRGB_TO_LINEAR_LUT = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
        const s = i / 255;
        const lin = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        SRGB_TO_LINEAR_LUT[i] = Math.max(0, Math.min(255, Math.round(lin * 255)));
    }

    function applySrgbToLinearInPlace(rgba) {
        for (let i = 0; i < rgba.length; i += 4) {
            rgba[i] = SRGB_TO_LINEAR_LUT[rgba[i]];
            rgba[i + 1] = SRGB_TO_LINEAR_LUT[rgba[i + 1]];
            rgba[i + 2] = SRGB_TO_LINEAR_LUT[rgba[i + 2]];
        }
    }

    /**
     * Dekode warna RGB565 khusus DXT1/BC1:
     * - Jika c0 > c1: 4 warna opaque (c0, c1, 2/3 c0 + 1/3 c1, 1/3 c0 + 2/3 c1)
     * - Jika c0 <= c1: 3 warna opaque + 1 piksel transparan hitam (0, 0, 0, 0)
     */
    function decodeColor565Dxt1(c0, c1, outRgb) {
        const r0 = ((c0 >> 11) & 0x1f) * 255 / 31;
        const g0 = ((c0 >> 5) & 0x3f) * 255 / 63;
        const b0 = (c0 & 0x1f) * 255 / 31;
        const r1 = ((c1 >> 11) & 0x1f) * 255 / 31;
        const g1 = ((c1 >> 5) & 0x3f) * 255 / 63;
        const b1 = (c1 & 0x1f) * 255 / 31;

        outRgb[0] = [Math.round(r0), Math.round(g0), Math.round(b0), 255];
        outRgb[1] = [Math.round(r1), Math.round(g1), Math.round(b1), 255];
        if (c0 > c1) {
            outRgb[2] = [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3), 255];
            outRgb[3] = [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3), 255];
        } else {
            outRgb[2] = [Math.round((r0 + r1) / 2), Math.round((g0 + g1) / 2), Math.round((b0 + b1) / 2), 255];
            outRgb[3] = [0, 0, 0, 0];
        }
    }

    /**
     * Dekode warna RGB565 khusus DXT3/BC2 dan DXT5/BC3:
     * Sesuai spesifikasi DirectX/Khronos BC2 & BC3, blok warna SELALU memakai mode 4-warna linear
     * tanpa memperhatikan urutan c0 > c1 atau c0 <= c1 (alpha ditangani terpisah oleh blok alpha).
     */
    function decodeColor565Dxt3Dxt5(c0, c1, outRgb) {
        const r0 = ((c0 >> 11) & 0x1f) * 255 / 31;
        const g0 = ((c0 >> 5) & 0x3f) * 255 / 63;
        const b0 = (c0 & 0x1f) * 255 / 31;
        const r1 = ((c1 >> 11) & 0x1f) * 255 / 31;
        const g1 = ((c1 >> 5) & 0x3f) * 255 / 63;
        const b1 = (c1 & 0x1f) * 255 / 31;

        outRgb[0] = [Math.round(r0), Math.round(g0), Math.round(b0), 255];
        outRgb[1] = [Math.round(r1), Math.round(g1), Math.round(b1), 255];
        outRgb[2] = [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3), 255];
        outRgb[3] = [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3), 255];
    }

    function computeBlockMetrics(width, height, blockBytes) {
        const bw = Math.max(1, Math.ceil(width / 4));
        const bh = Math.max(1, Math.ceil(height / 4));
        const totalBlocks = bw * bh;
        const requiredBytes = totalBlocks * blockBytes;
        return { bw, bh, totalBlocks, requiredBytes };
    }

    function validatePayloadSize(srcLength, offset, width, height, blockBytes, formatName) {
        const { requiredBytes } = computeBlockMetrics(width, height, blockBytes);
        const availableBytes = srcLength - offset;
        if (availableBytes < requiredBytes) {
            throw new Error(
                'Payload file DDS (' + formatName + ') terpotong atau korup: membutuhkan minimal ' +
                requiredBytes + ' byte data piksel untuk dimensi ' + width + 'x' + height +
                ', tetapi hanya tersedia ' + Math.max(0, availableBytes) + ' byte.'
            );
        }
    }

    function decodeDxt1ToRgba(src, width, height, offset, isSrgb) {
        validatePayloadSize(src.length, offset, width, height, 8, 'DXT1/BC1');
        const rgba = new Uint8Array(width * height * 4);
        const palette = new Array(4);
        let pos = offset;
        const bw = Math.max(1, Math.ceil(width / 4));
        const bh = Math.max(1, Math.ceil(height / 4));

        for (let by = 0; by < bh; by++) {
            for (let bx = 0; bx < bw; bx++) {
                const c0 = src[pos] | (src[pos + 1] << 8);
                const c1 = src[pos + 2] | (src[pos + 3] << 8);
                const idxBits = (src[pos + 4]) | (src[pos + 5] << 8) | (src[pos + 6] << 16) | (src[pos + 7] << 24);
                pos += 8;
                decodeColor565Dxt1(c0, c1, palette);

                for (let py = 0; py < 4; py++) {
                    const y = by * 4 + py;
                    if (y >= height) continue;
                    for (let px = 0; px < 4; px++) {
                        const x = bx * 4 + px;
                        if (x >= width) continue;
                        const cell = py * 4 + px;
                        const colIdx = (idxBits >>> (cell * 2)) & 0x3;
                        const c = palette[colIdx];
                        const dst = (y * width + x) * 4;
                        rgba[dst] = c[0];
                        rgba[dst + 1] = c[1];
                        rgba[dst + 2] = c[2];
                        rgba[dst + 3] = c[3];
                    }
                }
            }
        }
        if (isSrgb) applySrgbToLinearInPlace(rgba);
        return rgba;
    }

    function decodeDxt3ToRgba(src, width, height, offset, isSrgb) {
        validatePayloadSize(src.length, offset, width, height, 16, 'DXT3/BC2');
        const rgba = new Uint8Array(width * height * 4);
        const palette = new Array(4);
        let pos = offset;
        const bw = Math.max(1, Math.ceil(width / 4));
        const bh = Math.max(1, Math.ceil(height / 4));

        for (let by = 0; by < bh; by++) {
            for (let bx = 0; bx < bw; bx++) {
                const alphaOffset = pos;
                const c0 = src[pos + 8] | (src[pos + 9] << 8);
                const c1 = src[pos + 10] | (src[pos + 11] << 8);
                const idxBits = (src[pos + 12]) | (src[pos + 13] << 8) | (src[pos + 14] << 16) | (src[pos + 15] << 24);
                pos += 16;
                decodeColor565Dxt3Dxt5(c0, c1, palette);

                for (let py = 0; py < 4; py++) {
                    const y = by * 4 + py;
                    if (y >= height) continue;
                    for (let px = 0; px < 4; px++) {
                        const x = bx * 4 + px;
                        if (x >= width) continue;
                        const cell = py * 4 + px;
                        const alphaByte = src[alphaOffset + (cell >> 1)];
                        const alpha4Bit = (cell & 1) === 0 ? (alphaByte & 0x0F) : ((alphaByte >> 4) & 0x0F);
                        const alpha8Bit = alpha4Bit * 17;

                        const colIdx = (idxBits >>> (cell * 2)) & 0x3;
                        const c = palette[colIdx];
                        const dst = (y * width + x) * 4;
                        rgba[dst] = c[0];
                        rgba[dst + 1] = c[1];
                        rgba[dst + 2] = c[2];
                        rgba[dst + 3] = alpha8Bit;
                    }
                }
            }
        }
        if (isSrgb) applySrgbToLinearInPlace(rgba);
        return rgba;
    }

    // Ambil fungsi decodeDxt5ToRgba dari globalThis (browser/CLI --require) atau require lokal di Node.js
    const resolveDxt5Decoder = () => {
        if (typeof globalThis !== 'undefined' && typeof globalThis.decodeDxt5ToRgba === 'function') {
            return globalThis.decodeDxt5ToRgba;
        }
        let loadErrMsg = '';
        if (typeof require === 'function') {
            try {
                require('./dds5_decoder.js');
                if (typeof globalThis.decodeDxt5ToRgba === 'function') {
                    return globalThis.decodeDxt5ToRgba;
                }
            } catch (e) {
                loadErrMsg = ' (' + (e && e.message ? e.message : String(e)) + ')';
            }
        }
        throw new Error('Modul dds5_decoder.js belum dimuat' + loadErrMsg + '. Pastikan dds5_decoder.js dimuat sebelum dds_loader.js.');
    };

    // Tabel bobot interpolasi 2-bit, 3-bit, dan 4-bit resmi spesifikasi Khronos / DirectX BC7
    const BC7_WEIGHTS_2 = [0, 21, 43, 64];
    const BC7_WEIGHTS_3 = [0, 9, 18, 27, 37, 46, 55, 64];
    const BC7_WEIGHTS_4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];

    // Tabel partisi 2-subset (64 pola x 16 piksel) & 3-subset (64 pola x 16 piksel) resmi BC7
    const BC7_PARTITIONS_2 = [
        [0,0,1,1,0,0,1,1,0,0,1,1,0,0,1,1], [0,0,0,1,0,0,0,1,0,0,0,1,0,0,0,1],
        [0,1,1,1,0,1,1,1,0,1,1,1,0,1,1,1], [0,0,0,1,0,0,1,1,0,0,1,1,0,1,1,1],
        [0,0,0,0,0,0,0,1,0,0,0,1,0,0,1,1], [0,0,1,1,0,1,1,1,0,1,1,1,1,1,1,1],
        [0,0,0,1,0,0,1,1,0,1,1,1,1,1,1,1], [0,0,0,0,0,0,0,1,0,0,1,1,0,1,1,1],
        [0,0,0,0,0,0,0,0,0,0,0,1,0,0,1,1], [0,0,1,1,0,1,1,1,1,1,1,1,1,1,1,1],
        [0,0,0,0,0,0,0,1,0,1,1,1,1,1,1,1], [0,0,0,0,0,0,0,0,0,0,0,1,0,1,1,1],
        [0,0,0,1,0,1,1,1,1,1,1,1,1,1,1,1], [0,0,0,0,0,0,0,0,1,1,1,1,1,1,1,1],
        [0,0,0,0,1,1,1,1,1,1,1,1,1,1,1,1], [0,0,0,0,0,0,0,0,0,0,0,0,1,1,1,1],
        [0,0,0,0,1,0,0,0,1,1,1,0,1,1,1,1], [0,1,1,1,0,0,0,1,0,0,0,0,0,0,0,0],
        [0,0,0,0,0,0,0,0,1,0,0,0,1,1,1,0], [0,1,1,1,0,0,1,1,0,0,0,1,0,0,0,0],
        [0,0,1,1,0,0,0,1,0,0,0,0,0,0,0,0], [0,0,0,0,1,0,0,0,1,1,0,0,1,1,1,0],
        [0,0,0,0,0,0,0,0,1,0,0,0,1,1,0,0], [0,1,1,1,0,0,1,1,0,0,1,1,0,0,0,1],
        [0,0,1,1,0,0,0,1,0,0,0,1,0,0,0,0], [0,0,0,0,1,0,0,0,1,0,0,0,1,1,0,0],
        [0,1,1,0,0,1,1,0,0,1,1,0,0,1,1,0], [0,0,1,1,0,1,1,0,0,1,1,0,1,1,0,0],
        [0,0,0,1,0,1,1,1,1,1,1,0,1,0,0,0], [0,0,0,0,1,1,1,1,1,1,1,1,0,0,0,0],
        [0,1,1,1,0,0,0,1,1,0,0,0,1,1,1,0], [0,0,1,1,1,0,0,1,1,0,0,1,1,1,0,0],
        [0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1], [0,0,0,0,1,1,1,1,0,0,0,0,1,1,1,1],
        [0,1,0,1,1,0,1,0,0,1,0,1,1,0,1,0], [0,0,1,1,0,0,1,1,1,1,0,0,1,1,0,0],
        [0,0,1,1,1,1,0,0,0,0,1,1,1,1,0,0], [0,1,0,1,0,1,0,1,1,0,1,0,1,0,1,0],
        [0,1,1,0,1,0,0,1,0,1,1,0,1,0,0,1], [0,1,0,1,1,0,1,0,1,0,1,0,0,1,0,1],
        [0,1,1,1,0,0,1,1,1,1,0,0,1,1,1,0], [0,0,0,1,0,0,1,1,1,1,0,0,1,0,0,0],
        [0,0,1,1,0,0,1,0,0,1,0,0,1,1,0,0], [0,0,1,1,1,0,1,1,1,1,0,1,1,1,0,0],
        [0,1,1,0,1,0,0,1,1,0,0,1,0,1,1,0], [0,0,1,1,1,1,0,0,1,1,0,0,0,0,1,1],
        [0,1,1,0,0,1,1,0,1,0,0,1,1,0,0,1], [0,0,0,0,0,1,1,0,0,1,1,0,0,0,0,0],
        [0,1,0,0,1,1,1,0,0,1,0,0,0,0,0,0], [0,0,1,0,0,1,1,1,0,0,1,0,0,0,0,0],
        [0,0,0,0,0,0,1,0,0,1,1,1,0,0,1,0], [0,0,0,0,0,1,0,0,1,1,1,0,0,1,0,0],
        [0,1,1,0,1,1,0,0,1,0,0,1,0,0,1,1], [0,0,1,1,0,1,1,0,1,1,0,0,1,0,0,1],
        [0,1,1,0,0,0,1,1,1,0,0,1,1,1,0,0], [0,0,1,1,1,0,0,1,1,1,0,0,0,1,1,0],
        [0,1,1,0,1,1,0,0,1,1,0,0,1,0,0,1], [0,1,1,0,0,0,1,1,0,0,1,1,1,0,0,1],
        [0,1,1,1,1,1,1,0,1,0,0,0,0,0,0,1], [0,0,0,1,1,0,0,0,1,1,1,0,0,1,1,1],
        [0,0,0,0,1,1,1,1,0,0,1,1,0,0,1,1], [0,0,1,1,0,0,1,1,1,1,1,1,0,0,0,0],
        [0,0,1,0,0,0,1,0,1,1,1,0,1,1,1,0], [0,1,0,0,0,1,0,0,0,1,1,1,0,1,1,1]
    ];

    const BC7_PARTITIONS_3 = [
        [0,0,1,1,0,0,1,1,0,2,2,1,2,2,2,2], [0,0,0,1,0,0,1,1,2,2,1,1,2,2,2,1],
        [0,0,0,0,2,0,0,1,2,2,1,1,2,2,1,1], [0,2,2,2,0,0,2,2,0,0,1,1,0,1,1,1],
        [0,0,0,0,0,0,0,0,1,1,2,2,1,1,2,2], [0,0,1,1,0,0,1,1,0,0,2,2,0,0,2,2],
        [0,0,2,2,0,0,2,2,1,1,1,1,1,1,1,1], [0,0,1,1,0,0,1,1,2,2,1,1,2,2,1,1],
        [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2], [0,0,0,0,1,1,1,1,1,1,1,1,2,2,2,2],
        [0,0,0,0,1,1,1,1,2,2,2,2,2,2,2,2], [0,0,1,2,0,0,1,2,0,0,1,2,0,0,1,2],
        [0,1,1,2,0,1,1,2,0,1,1,2,0,1,1,2], [0,1,2,2,0,1,2,2,0,1,2,2,0,1,2,2],
        [0,0,1,1,0,1,1,2,1,1,2,2,1,2,2,2], [0,0,1,1,2,0,0,1,2,2,0,0,2,2,2,0],
        [0,0,0,1,0,0,1,1,0,1,1,2,1,1,2,2], [0,1,1,1,0,0,1,1,2,0,0,1,2,2,0,0],
        [0,0,0,0,1,1,2,2,1,1,2,2,1,1,2,2], [0,0,2,2,0,0,2,2,0,0,2,2,1,1,1,1],
        [0,1,1,1,0,1,1,1,0,2,2,2,0,2,2,2], [0,0,0,1,0,0,0,1,2,2,2,1,2,2,2,1],
        [0,0,0,0,0,0,1,1,0,1,2,2,0,1,2,2], [0,0,0,0,1,1,0,0,2,2,1,0,2,2,1,0],
        [0,1,2,2,0,1,2,2,0,0,1,1,0,0,0,0], [0,0,1,2,0,0,1,2,1,1,2,2,2,2,2,2],
        [0,1,1,0,1,2,2,1,1,2,2,1,0,1,1,0], [0,0,0,0,0,1,1,0,1,2,2,1,1,2,2,1],
        [0,0,2,2,1,1,0,2,1,1,0,2,0,0,2,2], [0,1,1,0,0,1,1,0,2,0,0,2,2,2,2,2],
        [0,0,1,1,0,1,2,2,0,1,2,2,0,0,1,1], [0,0,0,0,2,0,0,0,2,2,1,1,2,2,2,1],
        [0,0,0,0,0,0,0,2,1,1,2,2,1,2,2,2], [0,2,2,2,0,0,2,2,0,0,1,2,0,0,1,1],
        [0,0,1,1,0,0,1,2,0,0,2,2,0,2,2,2], [0,1,2,0,0,1,2,0,0,1,2,0,0,1,2,0],
        [0,0,0,0,1,1,1,1,2,2,2,2,0,0,0,0], [0,1,2,0,1,2,0,1,2,0,1,2,0,1,2,0],
        [0,1,2,0,2,0,1,2,1,2,0,1,0,1,2,0], [0,0,1,1,2,2,0,0,1,1,2,2,0,0,1,1],
        [0,0,1,1,1,1,2,2,2,2,0,0,0,0,1,1], [0,1,0,1,0,1,0,1,2,2,2,2,2,2,2,2],
        [0,0,0,0,0,0,0,0,2,1,2,1,2,1,2,1], [0,0,2,2,1,1,2,2,0,0,2,2,1,1,2,2],
        [0,0,2,2,0,0,1,1,0,0,2,2,0,0,1,1], [0,2,2,0,1,2,2,1,0,2,2,0,1,2,2,1],
        [0,1,0,1,2,2,2,2,2,2,2,2,0,1,0,1], [0,0,0,0,2,1,2,1,2,1,2,1,2,1,2,1],
        [0,1,0,1,0,1,0,1,0,1,0,1,2,2,2,2], [0,2,2,2,0,1,1,1,0,2,2,2,0,1,1,1],
        [0,0,0,2,1,1,1,2,0,0,0,2,1,1,1,2], [0,0,0,0,2,1,1,2,2,1,1,2,2,1,1,2],
        [0,2,2,2,0,1,1,1,0,1,1,1,0,2,2,2], [0,0,0,2,1,1,1,2,1,1,1,2,0,0,0,2],
        [0,1,1,0,0,1,1,0,0,1,1,0,2,2,2,2], [0,0,0,0,0,0,0,0,2,1,1,2,2,1,1,2],
        [0,1,1,0,0,1,1,0,2,2,2,2,2,2,2,2], [0,0,2,2,0,0,1,1,0,0,1,1,0,0,2,2],
        [0,0,2,2,1,1,2,2,1,1,2,2,0,0,2,2], [0,0,0,0,0,0,0,0,0,0,0,0,2,1,1,2],
        [0,0,0,2,0,0,0,1,0,0,0,2,0,0,0,1], [0,2,2,2,1,2,2,2,0,2,2,2,1,2,2,2],
        [0,1,0,1,2,2,2,2,2,2,2,2,2,2,2,2], [0,1,1,1,2,0,1,1,2,2,0,1,2,2,2,0]
    ];

    // Indeks anchor kedua (subset 1) untuk 64 partisi 2-subset
    const BC7_ANCHOR_2 = [
        15,15,15,15,15,15,15,15, 15,15,15,15,15,15,15,15,
        15, 2, 8, 2, 2, 8, 8,15,  2, 8, 2, 2, 8, 8, 2, 2,
        15,15, 6, 8, 2, 8,15,15,  2, 8, 2, 2, 2,15,15, 6,
         6, 2, 6, 8,15,15, 2, 2, 15,15,15,15,15, 2, 2,15
    ];

    // Indeks anchor kedua (subset 1) dan ketiga (subset 2) untuk 64 partisi 3-subset
    const BC7_ANCHOR_3_1 = [
         3, 3,15,15, 8, 3,15,15,  8, 8, 6, 6, 6, 5, 3, 3,
         3, 3, 8,15, 3, 3, 6,10,  5, 8, 8, 6, 8, 5,15,15,
         8,13, 3, 3, 3, 3, 6, 8,  3, 6, 9, 9, 3, 1, 3, 9,
         3,10, 3, 5, 9, 3, 3, 9,  3, 3, 3,15, 3, 3, 3,15
    ];

    const BC7_ANCHOR_3_2 = [
        15, 8, 8, 3,15,15, 3, 8, 15,15,15,15,15,15,15, 8,
        15, 8,15, 3,15, 8,15, 8,  3,15, 6,10,15,15,10, 8,
        15, 3,15,10,10, 8, 9,10,  6,15, 8,15, 3, 6, 6, 8,
        15, 3,15,15,15,15,15,15, 15,15,15,15, 3,15,15, 8
    ];

    // Deskriptor parameter resmi untuk seluruh 8 mode BC7 (Mode 0..7)
    const BC7_MODE_INFO = [
        { subsets: 3, partitionBits: 4, rotationBits: 0, idxSelBits: 0, colorBits: 4, alphaBits: 0, pBitType: 2, idxBits1: 3, idxBits2: 0 }, // Mode 0
        { subsets: 2, partitionBits: 6, rotationBits: 0, idxSelBits: 0, colorBits: 6, alphaBits: 0, pBitType: 1, idxBits1: 3, idxBits2: 0 }, // Mode 1
        { subsets: 3, partitionBits: 6, rotationBits: 0, idxSelBits: 0, colorBits: 5, alphaBits: 0, pBitType: 0, idxBits1: 2, idxBits2: 0 }, // Mode 2
        { subsets: 2, partitionBits: 6, rotationBits: 0, idxSelBits: 0, colorBits: 7, alphaBits: 0, pBitType: 2, idxBits1: 2, idxBits2: 0 }, // Mode 3
        { subsets: 1, partitionBits: 0, rotationBits: 2, idxSelBits: 1, colorBits: 5, alphaBits: 6, pBitType: 0, idxBits1: 2, idxBits2: 3 }, // Mode 4
        { subsets: 1, partitionBits: 0, rotationBits: 2, idxSelBits: 0, colorBits: 7, alphaBits: 8, pBitType: 0, idxBits1: 2, idxBits2: 2 }, // Mode 5
        { subsets: 1, partitionBits: 0, rotationBits: 0, idxSelBits: 0, colorBits: 7, alphaBits: 7, pBitType: 2, idxBits1: 4, idxBits2: 0 }, // Mode 6
        { subsets: 2, partitionBits: 6, rotationBits: 0, idxSelBits: 0, colorBits: 5, alphaBits: 5, pBitType: 2, idxBits1: 2, idxBits2: 0 }  // Mode 7
    ];

    function expandEndpointBits(val, totalBits) {
        if (totalBits >= 8) return val & 0xFF;
        const shifted = val << (8 - totalBits);
        return shifted | (shifted >> totalBits);
    }

    function decodeBc7BlockToRgba(src, pos, outBlockRgba) {
        let bitPos = 0;
        function readBits(n) {
            if (n <= 0) return 0;
            let val = 0;
            for (let i = 0; i < n; i++) {
                const byteIdx = pos + ((bitPos + i) >> 3);
                const bitIdx = (bitPos + i) & 7;
                if (byteIdx < src.length && ((src[byteIdx] >> bitIdx) & 1)) {
                    val |= (1 << i);
                }
            }
            bitPos += n;
            return val;
        }

        let mode = 0;
        while (mode < 8 && readBits(1) === 0) mode++;

        if (mode >= 8) {
            throw new Error('Blok BC7 korup: mode bits tidak valid (semua 8 bit pertama bernilai 0).');
        }

        const info = BC7_MODE_INFO[mode];
        const partition = readBits(info.partitionBits);
        const rotation = readBits(info.rotationBits);
        const indexSelection = readBits(info.idxSelBits);

        const numEndpoints = info.subsets * 2;
        const rRaw = new Uint8Array(numEndpoints);
        const gRaw = new Uint8Array(numEndpoints);
        const bRaw = new Uint8Array(numEndpoints);
        const aRaw = new Uint8Array(numEndpoints);

        for (let i = 0; i < numEndpoints; i++) rRaw[i] = readBits(info.colorBits);
        for (let i = 0; i < numEndpoints; i++) gRaw[i] = readBits(info.colorBits);
        for (let i = 0; i < numEndpoints; i++) bRaw[i] = readBits(info.colorBits);
        if (info.alphaBits > 0) {
            for (let i = 0; i < numEndpoints; i++) aRaw[i] = readBits(info.alphaBits);
        }

        const pBits = new Uint8Array(numEndpoints);
        if (info.pBitType === 1) {
            // Shared P-bit per subset
            for (let s = 0; s < info.subsets; s++) {
                const pb = readBits(1);
                pBits[s * 2] = pb;
                pBits[s * 2 + 1] = pb;
            }
        } else if (info.pBitType === 2) {
            // Unique P-bit per endpoint
            for (let i = 0; i < numEndpoints; i++) {
                pBits[i] = readBits(1);
            }
        }

        const hasPBit = info.pBitType > 0;
        const finalColorBits = info.colorBits + (hasPBit ? 1 : 0);
        const finalAlphaBits = info.alphaBits > 0 ? (info.alphaBits + (hasPBit ? 1 : 0)) : 0;

        const R = new Uint8Array(numEndpoints);
        const G = new Uint8Array(numEndpoints);
        const B = new Uint8Array(numEndpoints);
        const A = new Uint8Array(numEndpoints);

        for (let i = 0; i < numEndpoints; i++) {
            const rv = hasPBit ? ((rRaw[i] << 1) | pBits[i]) : rRaw[i];
            const gv = hasPBit ? ((gRaw[i] << 1) | pBits[i]) : gRaw[i];
            const bv = hasPBit ? ((bRaw[i] << 1) | pBits[i]) : bRaw[i];
            R[i] = expandEndpointBits(rv, finalColorBits);
            G[i] = expandEndpointBits(gv, finalColorBits);
            B[i] = expandEndpointBits(bv, finalColorBits);

            if (info.alphaBits > 0) {
                const av = hasPBit ? ((aRaw[i] << 1) | pBits[i]) : aRaw[i];
                A[i] = expandEndpointBits(av, finalAlphaBits);
            } else {
                A[i] = 255;
            }
        }

        const subsetMap = info.subsets === 1
            ? null
            : (info.subsets === 2 ? BC7_PARTITIONS_2[partition] : BC7_PARTITIONS_3[partition]);

        const isAnchorPixel = (i) => {
            if (i === 0) return true;
            if (info.subsets === 2 && i === BC7_ANCHOR_2[partition]) return true;
            if (info.subsets === 3 && (i === BC7_ANCHOR_3_1[partition] || i === BC7_ANCHOR_3_2[partition])) return true;
            return false;
        };

        const indices1 = new Uint8Array(16);
        for (let i = 0; i < 16; i++) {
            const bitsToRead = isAnchorPixel(i) ? (info.idxBits1 - 1) : info.idxBits1;
            indices1[i] = readBits(bitsToRead);
        }

        const indices2 = new Uint8Array(16);
        if (info.idxBits2 > 0) {
            for (let i = 0; i < 16; i++) {
                const bitsToRead = (i === 0) ? (info.idxBits2 - 1) : info.idxBits2;
                indices2[i] = readBits(bitsToRead);
            }
        }

        const weightTable1 = info.idxBits1 === 2 ? BC7_WEIGHTS_2 : (info.idxBits1 === 3 ? BC7_WEIGHTS_3 : BC7_WEIGHTS_4);
        const weightTable2 = info.idxBits2 === 2 ? BC7_WEIGHTS_2 : BC7_WEIGHTS_3;

        for (let i = 0; i < 16; i++) {
            const subset = subsetMap ? subsetMap[i] : 0;
            const ep0 = subset * 2;
            const ep1 = ep0 + 1;

            let wc;
            let wa;
            if (info.idxBits2 === 0) {
                wc = weightTable1[indices1[i]];
                wa = wc;
            } else if (indexSelection === 0) {
                wc = weightTable1[indices1[i]];
                wa = weightTable2[indices2[i]];
            } else {
                wc = weightTable2[indices2[i]];
                wa = weightTable1[indices1[i]];
            }

            const invC = 64 - wc;
            const invA = 64 - wa;

            let r = (R[ep0] * invC + R[ep1] * wc + 32) >> 6;
            let g = (G[ep0] * invC + G[ep1] * wc + 32) >> 6;
            let b = (B[ep0] * invC + B[ep1] * wc + 32) >> 6;
            let a = (A[ep0] * invA + A[ep1] * wa + 32) >> 6;

            if (rotation === 1) {
                const tmp = a; a = r; r = tmp;
            } else if (rotation === 2) {
                const tmp = a; a = g; g = tmp;
            } else if (rotation === 3) {
                const tmp = a; a = b; b = tmp;
            }

            outBlockRgba[i * 4] = r;
            outBlockRgba[i * 4 + 1] = g;
            outBlockRgba[i * 4 + 2] = b;
            outBlockRgba[i * 4 + 3] = a;
        }
    }

    function decodeBc7ToRgba(src, width, height, offset, isSrgb) {
        validatePayloadSize(src.length, offset, width, height, 16, 'BC7');
        const rgba = new Uint8Array(width * height * 4);
        const blockRgba = new Uint8Array(16 * 4);
        let pos = offset;
        const bw = Math.max(1, Math.ceil(width / 4));
        const bh = Math.max(1, Math.ceil(height / 4));

        for (let by = 0; by < bh; by++) {
            for (let bx = 0; bx < bw; bx++) {
                decodeBc7BlockToRgba(src, pos, blockRgba);
                pos += 16;
                for (let py = 0; py < 4; py++) {
                    const y = by * 4 + py;
                    if (y >= height) continue;
                    for (let px = 0; px < 4; px++) {
                        const x = bx * 4 + px;
                        if (x >= width) continue;
                        const sIdx = (py * 4 + px) * 4;
                        const dIdx = (y * width + x) * 4;
                        rgba[dIdx] = isSrgb ? SRGB_TO_LINEAR_LUT[blockRgba[sIdx]] : blockRgba[sIdx];
                        rgba[dIdx + 1] = isSrgb ? SRGB_TO_LINEAR_LUT[blockRgba[sIdx + 1]] : blockRgba[sIdx + 1];
                        rgba[dIdx + 2] = isSrgb ? SRGB_TO_LINEAR_LUT[blockRgba[sIdx + 2]] : blockRgba[sIdx + 2];
                        rgba[dIdx + 3] = blockRgba[sIdx + 3];
                    }
                }
            }
        }
        return rgba;
    }

    function describeUnsupportedDxgi(dxgiFormat) {
        const knownNames = {
            28: 'DXGI_FORMAT_R8G8B8A8_UNORM (RGBA8 tanpa kompresi)',
            29: 'DXGI_FORMAT_R8G8B8A8_UNORM_SRGB (RGBA8 sRGB tanpa kompresi)',
            80: 'DXGI_FORMAT_BC4_UNORM',
            81: 'DXGI_FORMAT_BC4_SNORM',
            83: 'DXGI_FORMAT_BC5_UNORM',
            84: 'DXGI_FORMAT_BC5_SNORM',
            87: 'DXGI_FORMAT_B8G8R8A8_UNORM (BGRA8 tanpa kompresi)',
            91: 'DXGI_FORMAT_B8G8R8A8_UNORM_SRGB (BGRA8 sRGB tanpa kompresi)',
            95: 'DXGI_FORMAT_BC6H_UF16',
            96: 'DXGI_FORMAT_BC6H_SF16'
        };
        const label = knownNames[dxgiFormat] || ('DXGI_FORMAT_' + dxgiFormat);
        return (
            'Format DXGI DDS belum didukung: ' + label + '. ' +
            'Format yang didukung saat ini: DXT1/BC1 (DXGI 71/72), DXT3/BC2 (DXGI 74/75), DXT5/BC3 (DXGI 77/78), dan BC7 Mode 0–7 (DXGI 98/99). ' +
            'Silakan konversi tekstur ke BC3_UNORM (DXT5) untuk tekstur dengan alpha atau BC1_UNORM (DXT1) untuk tekstur tanpa alpha.'
        );
    }

    function decodeDdsToRgba(arrayBuffer) {
        if (!(arrayBuffer instanceof ArrayBuffer) && !ArrayBuffer.isView(arrayBuffer)) {
            throw new Error('Input DDS harus berupa ArrayBuffer atau TypedArray.');
        }

        const src = arrayBuffer instanceof ArrayBuffer
            ? new Uint8Array(arrayBuffer)
            : new Uint8Array(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength);

        if (src.byteLength < DDS_MIN_BYTES) {
            throw new Error('Header file DDS tidak valid atau terlalu pendek (' + src.byteLength + ' byte, minimal 128 byte).');
        }

        const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
        const magic = dv.getUint32(0, true);
        if (magic !== DDS_MAGIC) {
            throw new Error('Signature magic DDS tidak valid (bukan file "DDS ").');
        }

        const headerSize = dv.getUint32(4, true);
        if (headerSize !== DDS_HEADER_SIZE) {
            throw new Error('Ukuran DDS_HEADER tidak valid: ' + headerSize + ' (seharusnya 124).');
        }

        const height = dv.getUint32(12, true);
        const width = dv.getUint32(16, true);
        if (width === 0 || height === 0 || width > MAX_TEXTURE_DIMENSION || height > MAX_TEXTURE_DIMENSION) {
            throw new Error('Dimensi tekstur DDS tidak valid atau melebihi batas: ' + width + 'x' + height + ' (maksimal ' + MAX_TEXTURE_DIMENSION + 'x' + MAX_TEXTURE_DIMENSION + ').');
        }

        const estimatedRgbaBytes = width * height * 4;
        if (!Number.isSafeInteger(estimatedRgbaBytes) || estimatedRgbaBytes > MAX_RGBA_BYTES) {
            throw new Error('Alokasi memori RGBA DDS terlalu besar (' + width + 'x' + height + ').');
        }

        const pfSize = dv.getUint32(76, true);
        if (pfSize !== DDS_PIXELFORMAT_SIZE) {
            throw new Error('Ukuran DDS_PIXELFORMAT tidak valid: ' + pfSize + ' (seharusnya 32).');
        }

        const pfFlags = dv.getUint32(80, true);
        const fourCC = dv.getUint32(84, true);
        const caps2 = dv.getUint32(112, true);

        if ((caps2 & DDSCAPS2_CUBEMAP) !== 0) {
            throw new Error('Tekstur DDS Cubemap belum didukung. Harap export sebagai tekstur 2D standar (DXT1/DXT5).');
        }

        let dataOffset = DDS_MIN_BYTES;
        let rgba;
        let formatLabel = 'DDS';
        let isSrgb = false;

        if ((pfFlags & DDPF_FOURCC) && fourCC === FOURCC_DX10) {
            if (src.byteLength < DDS_DX10_MIN_BYTES) {
                throw new Error('Header DX10 DDS tidak lengkap (' + src.byteLength + ' byte, minimal 148 byte).');
            }
            const dxgiFormat = dv.getUint32(128, true);
            const resourceDimension = dv.getUint32(132, true);
            const miscFlag = dv.getUint32(136, true);
            const arraySize = dv.getUint32(140, true);

            if ((miscFlag & DDS_DX10_MISC_TEXTURECUBE) !== 0) {
                throw new Error('Tekstur DDS Cubemap (DX10) belum didukung. Harap export sebagai tekstur 2D standar (DXT1/DXT5).');
            }

            // D3D10_RESOURCE_DIMENSION_TEXTURE2D = 3
            if (resourceDimension !== 3) {
                throw new Error('Dimensi resource DX10 DDS tidak didukung (resourceDimension=' + resourceDimension + ', hanya mendukung Texture2D).');
            }
            if (arraySize > 1) {
                throw new Error('Tekstur DDS Texture2DArray (arraySize=' + arraySize + ') belum didukung. Harap gunakan tekstur 2D tunggal.');
            }

            dataOffset = DDS_DX10_MIN_BYTES;

            if (dxgiFormat === 98 || dxgiFormat === 99) {
                // 98 = BC7_UNORM (linear), 99 = BC7_UNORM_SRGB (sRGB)
                isSrgb = (dxgiFormat === 99);
                rgba = decodeBc7ToRgba(src, width, height, dataOffset, isSrgb);
                formatLabel = isSrgb ? 'BC7_UNORM_SRGB' : 'BC7_UNORM';
            } else if (dxgiFormat === 71 || dxgiFormat === 72) {
                // 71 = BC1_UNORM, 72 = BC1_UNORM_SRGB
                isSrgb = (dxgiFormat === 72);
                rgba = decodeDxt1ToRgba(src, width, height, dataOffset, isSrgb);
                formatLabel = isSrgb ? 'BC1_UNORM_SRGB' : 'BC1_UNORM';
            } else if (dxgiFormat === 74 || dxgiFormat === 75) {
                // 74 = BC2_UNORM, 75 = BC2_UNORM_SRGB
                isSrgb = (dxgiFormat === 75);
                rgba = decodeDxt3ToRgba(src, width, height, dataOffset, isSrgb);
                formatLabel = isSrgb ? 'BC2_UNORM_SRGB' : 'BC2_UNORM';
            } else if (dxgiFormat === 77 || dxgiFormat === 78) {
                // 77 = BC3_UNORM, 78 = BC3_UNORM_SRGB
                isSrgb = (dxgiFormat === 78);
                rgba = resolveDxt5Decoder()(src, width, height, dataOffset, isSrgb);
                formatLabel = isSrgb ? 'BC3_UNORM_SRGB' : 'BC3_UNORM';
            } else {
                throw new Error(describeUnsupportedDxgi(dxgiFormat));
            }
        } else if ((pfFlags & DDPF_FOURCC) && fourCC === FOURCC_DXT1) {
            rgba = decodeDxt1ToRgba(src, width, height, dataOffset, false);
            formatLabel = 'DXT1';
        } else if ((pfFlags & DDPF_FOURCC) && fourCC === FOURCC_DXT3) {
            rgba = decodeDxt3ToRgba(src, width, height, dataOffset, false);
            formatLabel = 'DXT3';
        } else if ((pfFlags & DDPF_FOURCC) && fourCC === FOURCC_DXT5) {
            rgba = resolveDxt5Decoder()(src, width, height, dataOffset, false);
            formatLabel = 'DXT5';
        } else {
            const fourCcStr = (pfFlags & DDPF_FOURCC)
                ? String.fromCharCode(fourCC & 0xff, (fourCC >> 8) & 0xff, (fourCC >> 16) & 0xff, (fourCC >> 24) & 0xff)
                : 'NONE (Uncompressed RGB/RGBA)';
            throw new Error(
                'Format DDS tidak didukung (FourCC: ' + fourCcStr + '). ' +
                'Saat ini hanya mendukung DXT1/BC1, DXT3/BC2, DXT5/BC3, dan DXGI BC7 Mode 0–7. ' +
                'Silakan simpan ulang tekstur sebagai DXT5/BC3.'
            );
        }

        return {
            width: width,
            height: height,
            rgba: rgba,
            format: formatLabel,
            isSrgb: isSrgb
        };
    }

    function createTextureFromArrayBuffer(graphicsDevice, arrayBuffer, fileName) {
        const decoded = decodeDdsToRgba(arrayBuffer);
        const tex = new pc.Texture(graphicsDevice, {
            width: decoded.width,
            height: decoded.height,
            format: pc.PIXELFORMAT_RGBA8,
            mipmaps: false,
            minFilter: pc.FILTER_LINEAR,
            magFilter: pc.FILTER_LINEAR
        });
        const lockBuf = tex.lock();
        lockBuf.set(decoded.rgba.subarray(0, Math.min(decoded.rgba.length, lockBuf.length)));
        tex.unlock();
        tex._vtfDdsFormat = decoded.format;
        tex.name = fileName || 'dds_texture';
        return tex;
    }

    const api = {
        decodeToRgba: decodeDdsToRgba,
        createTexture: createTextureFromArrayBuffer
    };

    if (typeof window !== 'undefined') {
        window.VtfDdsLoader = api;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})();
