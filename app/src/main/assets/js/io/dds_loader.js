/* ===== VTuber Forge — js/io/dds_loader.js ===== */
// Decoder tekstur .DDS (DXT1/BC1, DXT3/BC2, DXT5/BC3, dan DXGI BC7 Mode 5 & Mode 6)

(function () {
    'use strict';

    const DDS_MAGIC = 0x20534444; // "DDS " (little-endian)
    const DDS_HEADER_SIZE = 124;
    const DDS_PIXELFORMAT_SIZE = 32;
    const DDS_MIN_BYTES = 128;
    const DDS_DX10_MIN_BYTES = 148;

    const DDPF_FOURCC = 0x4;
    const DDSCAPS2_CUBEMAP = 0x200;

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
                const alphaLo = (src[pos]) | (src[pos + 1] << 8) | (src[pos + 2] << 16) | (src[pos + 3] << 24);
                const alphaHi = (src[pos + 4]) | (src[pos + 5] << 8) | (src[pos + 6] << 16) | (src[pos + 7] << 24);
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
                        const colIdx = (idxBits >>> (cell * 2)) & 0x3;
                        const c = palette[colIdx];
                        const alphaWord = cell < 8 ? alphaLo : alphaHi;
                        const alphaShift = (cell & 7) * 4;
                        const a4 = (alphaWord >>> alphaShift) & 0xF;

                        const dst = (y * width + x) * 4;
                        rgba[dst] = c[0];
                        rgba[dst + 1] = c[1];
                        rgba[dst + 2] = c[2];
                        rgba[dst + 3] = a4 * 17;
                    }
                }
            }
        }
        if (isSrgb) applySrgbToLinearInPlace(rgba);
        return rgba;
    }

    function decodeDxt5ToRgba(src, width, height, offset, isSrgb) {
        validatePayloadSize(src.length, offset, width, height, 16, 'DXT5/BC3');
        const rgba = new Uint8Array(width * height * 4);
        const palette = new Array(4);
        const alphas = new Uint8Array(8);
        let pos = offset;
        const bw = Math.max(1, Math.ceil(width / 4));
        const bh = Math.max(1, Math.ceil(height / 4));

        for (let by = 0; by < bh; by++) {
            for (let bx = 0; bx < bw; bx++) {
                const a0 = src[pos];
                const a1 = src[pos + 1];
                alphas[0] = a0;
                alphas[1] = a1;
                if (a0 > a1) {
                    for (let k = 1; k <= 6; k++) alphas[1 + k] = Math.round(((7 - k) * a0 + k * a1) / 7);
                } else {
                    for (let k = 1; k <= 4; k++) alphas[1 + k] = Math.round(((5 - k) * a0 + k * a1) / 5);
                    alphas[6] = 0;
                    alphas[7] = 255;
                }
                const alphaBitsLo = src[pos + 2] | (src[pos + 3] << 8) | (src[pos + 4] << 16);
                const alphaBitsHi = src[pos + 5] | (src[pos + 6] << 8) | (src[pos + 7] << 16);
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
                        const aIdx = cell < 8
                            ? ((alphaBitsLo >>> (cell * 3)) & 0x7)
                            : ((alphaBitsHi >>> ((cell - 8) * 3)) & 0x7);
                        const colIdx = (idxBits >>> (cell * 2)) & 0x3;
                        const c = palette[colIdx];

                        const dst = (y * width + x) * 4;
                        rgba[dst] = c[0];
                        rgba[dst + 1] = c[1];
                        rgba[dst + 2] = c[2];
                        rgba[dst + 3] = alphas[aIdx];
                    }
                }
            }
        }
        if (isSrgb) applySrgbToLinearInPlace(rgba);
        return rgba;
    }
    // Tabel bobot interpolasi 2-bit dan 4-bit resmi spesifikasi Khronos / DirectX BC7
    const BC7_WEIGHTS_2 = [0, 21, 43, 64];
    const BC7_WEIGHTS_4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];

    function decodeBc7BlockToRgba(src, pos, outBlockRgba) {
        let bitPos = 0;
        function readBits(n) {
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

        // Sesuai spesifikasi BC7 Mode 5:
        // [6-bit mode=0b100000] [rotation:2] [R0:7][R1:7] [G0:7][G1:7] [B0:7][B1:7] [A0:8][A1:8] [colorIdx: 1 + 15x2 = 31 bit] [alphaIdx: 1 + 15x2 = 31 bit] = 128 bit
        if (mode === 5) {
            const rotation = readBits(2);
            const r0 = readBits(7), r1 = readBits(7);
            const g0 = readBits(7), g1 = readBits(7);
            const b0 = readBits(7), b1 = readBits(7);
            const a0 = readBits(8), a1 = readBits(8);

            const R0 = (r0 << 1) | (r0 >> 6), G0 = (g0 << 1) | (g0 >> 6), B0 = (b0 << 1) | (b0 >> 6);
            const R1 = (r1 << 1) | (r1 >> 6), G1 = (g1 << 1) | (g1 >> 6), B1 = (b1 << 1) | (b1 >> 6);

            const colorIndices = new Uint8Array(16);
            const alphaIndices = new Uint8Array(16);
            for (let i = 0; i < 16; i++) {
                colorIndices[i] = (i === 0) ? readBits(1) : readBits(2);
            }
            for (let i = 0; i < 16; i++) {
                alphaIndices[i] = (i === 0) ? readBits(1) : readBits(2);
            }

            for (let i = 0; i < 16; i++) {
                const wc = BC7_WEIGHTS_2[colorIndices[i]];
                const invC = 64 - wc;
                const wa = BC7_WEIGHTS_2[alphaIndices[i]];
                const invA = 64 - wa;

                let r = (R0 * invC + R1 * wc + 32) >> 6;
                let g = (G0 * invC + G1 * wc + 32) >> 6;
                let b = (B0 * invC + B1 * wc + 32) >> 6;
                let a = (a0 * invA + a1 * wa + 32) >> 6;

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
            return;
        }

        // Sesuai spesifikasi BC7 Mode 6:
        // [7-bit mode=0b1000000] [R0:7][R1:7] [G0:7][G1:7] [B0:7][B1:7] [A0:7][A1:7] [P0:1][P1:1] [indices: 3 + 15x4 = 63 bit] = 128 bit
        if (mode === 6) {
            const r0 = readBits(7), r1 = readBits(7);
            const g0 = readBits(7), g1 = readBits(7);
            const b0 = readBits(7), b1 = readBits(7);
            const a0 = readBits(7), a1 = readBits(7);
            const p0 = readBits(1), p1 = readBits(1);

            const R0 = (r0 << 1) | p0, G0 = (g0 << 1) | p0, B0 = (b0 << 1) | p0, A0 = (a0 << 1) | p0;
            const R1 = (r1 << 1) | p1, G1 = (g1 << 1) | p1, B1 = (b1 << 1) | p1, A1 = (a1 << 1) | p1;

            for (let i = 0; i < 16; i++) {
                const wIdx = (i === 0) ? readBits(3) : readBits(4);
                const w = BC7_WEIGHTS_4[wIdx];
                const inv = 64 - w;
                outBlockRgba[i * 4] = (R0 * inv + R1 * w + 32) >> 6;
                outBlockRgba[i * 4 + 1] = (G0 * inv + G1 * w + 32) >> 6;
                outBlockRgba[i * 4 + 2] = (B0 * inv + B1 * w + 32) >> 6;
                outBlockRgba[i * 4 + 3] = (A0 * inv + A1 * w + 32) >> 6;
            }
            return;
        }

        throw new Error(
            'Tekstur DDS memakai kompresi BC7 Mode ' + mode +
            ' yang belum didukung (saat ini hanya mendukung BC7 Mode 5 & 6, DXT1/BC1, DXT3/BC2, dan DXT5/BC3). ' +
            'Konversi ulang tekstur DDS menggunakan texconv/Compressonator ke format BC3_UNORM (DXT5) atau BC1_UNORM (DXT1).'
        );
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
            'Format yang didukung saat ini: DXT1/BC1 (DXGI 71/72), DXT3/BC2 (DXGI 74/75), DXT5/BC3 (DXGI 77/78), dan BC7 Mode 5 & 6 (DXGI 98/99). ' +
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
            const arraySize = dv.getUint32(140, true);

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
                rgba = decodeDxt5ToRgba(src, width, height, dataOffset, isSrgb);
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
            rgba = decodeDxt5ToRgba(src, width, height, dataOffset, false);
            formatLabel = 'DXT5';
        } else {
            const fourCcStr = (pfFlags & DDPF_FOURCC)
                ? String.fromCharCode(fourCC & 0xff, (fourCC >> 8) & 0xff, (fourCC >> 16) & 0xff, (fourCC >> 24) & 0xff)
                : 'NONE (Uncompressed RGB/RGBA)';
            throw new Error(
                'Format DDS tidak didukung (FourCC: ' + fourCcStr + '). ' +
                'Saat ini hanya mendukung DXT1/BC1, DXT3/BC2, DXT5/BC3, dan DXGI BC7 Mode 5 & 6. ' +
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
