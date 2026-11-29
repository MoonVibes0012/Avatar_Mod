/* ===== VTuber Forge — js/io/dds5_decoder.js ===== */
// DXT5 / BC3 block decoder. Kept in a separate script so both the browser
// bundle and Node-based DDS tests can load it before dds_loader.js.
(function (root) {
    'use strict';

    function decodeDxt5ToRgba(src, width, height, offset, isSrgb) {
        const blockWidth = Math.ceil(width / 4);
        const blockHeight = Math.ceil(height / 4);
        const requiredBytes = blockWidth * blockHeight * 16;
        if (src.length - offset < requiredBytes) {
            throw new Error(
                'Payload file DDS (DXT5/BC3) terpotong atau korup: membutuhkan minimal ' +
                requiredBytes + ' byte data piksel untuk dimensi ' + width + 'x' + height +
                ', tetapi hanya tersedia ' + Math.max(0, src.length - offset) + ' byte.'
            );
        }

        const rgba = new Uint8Array(width * height * 4);
        const palette = new Array(4);
        const alphas = new Uint8Array(8);
        let pos = offset;

        for (let by = 0; by < blockHeight; by++) {
            for (let bx = 0; bx < blockWidth; bx++) {
                const a0 = src[pos];
                const a1 = src[pos + 1];
                alphas[0] = a0;
                alphas[1] = a1;
                if (a0 > a1) {
                    for (let k = 1; k <= 6; k++) {
                        alphas[k + 1] = Math.round(((7 - k) * a0 + k * a1) / 7);
                    }
                } else {
                    for (let k = 1; k <= 4; k++) {
                        alphas[k + 1] = Math.round(((5 - k) * a0 + k * a1) / 5);
                    }
                    alphas[6] = 0;
                    alphas[7] = 255;
                }

                // Read the 48-bit alpha selector field as two 24-bit words,
                // avoiding BigInt and JavaScript's 32-bit shift truncation.
                const alphaBitsLo = src[pos + 2] | (src[pos + 3] << 8) | (src[pos + 4] << 16);
                const alphaBitsHi = src[pos + 5] | (src[pos + 6] << 8) | (src[pos + 7] << 16);
                const c0 = src[pos + 8] | (src[pos + 9] << 8);
                const c1 = src[pos + 10] | (src[pos + 11] << 8);
                const colorBits = src[pos + 12] | (src[pos + 13] << 8) |
                    (src[pos + 14] << 16) | (src[pos + 15] << 24);
                pos += 16;

                const r0 = ((c0 >> 11) & 31) * 255 / 31;
                const g0 = ((c0 >> 5) & 63) * 255 / 63;
                const b0 = (c0 & 31) * 255 / 31;
                const r1 = ((c1 >> 11) & 31) * 255 / 31;
                const g1 = ((c1 >> 5) & 63) * 255 / 63;
                const b1 = (c1 & 31) * 255 / 31;
                palette[0] = [Math.round(r0), Math.round(g0), Math.round(b0)];
                palette[1] = [Math.round(r1), Math.round(g1), Math.round(b1)];
                palette[2] = [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3)];
                palette[3] = [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3)];

                for (let py = 0; py < 4; py++) {
                    const y = by * 4 + py;
                    if (y >= height) continue;
                    for (let px = 0; px < 4; px++) {
                        const x = bx * 4 + px;
                        if (x >= width) continue;
                        const cell = py * 4 + px;
                        const alphaIndex = cell < 8
                            ? ((alphaBitsLo >>> (cell * 3)) & 7)
                            : ((alphaBitsHi >>> ((cell - 8) * 3)) & 7);
                        const colorIndex = (colorBits >>> (cell * 2)) & 3;
                        const color = palette[colorIndex];
                        const dst = (y * width + x) * 4;
                        let r = color[0], g = color[1], b = color[2];
                        if (isSrgb) {
                            const toLinear = (v) => {
                                const s = v / 255;
                                const linear = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                                return Math.round(linear * 255);
                            };
                            r = toLinear(r); g = toLinear(g); b = toLinear(b);
                        }
                        rgba[dst] = r;
                        rgba[dst + 1] = g;
                        rgba[dst + 2] = b;
                        rgba[dst + 3] = alphas[alphaIndex];
                    }
                }
            }
        }
        return rgba;
    }

    root.decodeDxt5ToRgba = decodeDxt5ToRgba;
})(globalThis);
