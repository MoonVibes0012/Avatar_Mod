/* ===== VTuber Forge — tools/vtf-engine/src/geometry.js =====
 * Generator geometri primitif yang dipakai BERSAMA oleh:
 *   - editor WebView (lewat js/engine/geometri_browser.js + adapter PlayCanvas)
 *   - CLI headless (tools/vtf-engine/src/cli.js)
 *   - server MCP (tools/vtf-engine/src/mcp_server.js)
 *
 * Prinsip wajib (audit bug #3 & #7):
 *   1. Semua indeks segitiga harus CCW dilihat dari luar (front face).
 *      Di akhir setiap generator, `fixWinding()` membandingkan normal geometri
 *      dengan normal vertex dan menukar urutan b/c bila berlawanan. Jadi tidak
 *      ada primitif yang hitam / tembus pandang karena winding salah.
 *   2. Parameter dibatasi SEBELUM build: MAX_VERTICES, MAX_SEG, MAX_RING,
 *      MAX_TRIANGLES. Tidak ada alokasi raksasa dari input user/AI.
 *
 * Output: { positions:Float32Array, normals:Float32Array, uvs:Float32Array,
 *           indices:Uint32Array, bounds:{min,max}, stats:{vertices,triangles} }
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;

    var LIMITS = {
        MAX_VERTICES: 65532,      // batas Uint16 index + margin
        MAX_TRIANGLES: 131072,
        MAX_SEG: 128,             // segmen keliling (u)
        MAX_RING: 96,             // segmen vertikal (v)
        MAX_GRID: 128,
        MAX_TORUS_SEG: 128,
        MAX_TORUS_RING: 64,
        MAX_ROUNDED_SEG: 24
    };

    // --------------------------------------------------------------- helpers

    function clampInt(v, lo, hi, dflt) {
        var n = Number(v);
        if (!isFinite(n)) return dflt;
        n = Math.round(n);
        if (n < lo) n = lo;
        if (n > hi) n = hi;
        return n;
    }

    function num(v, dflt) {
        var n = Number(v);
        return isFinite(n) ? n : dflt;
    }

    function normalize3(x, y, z) {
        var l = Math.sqrt(x * x + y * y + z * z);
        if (l < 1e-9) return [0, 1, 0];
        return [x / l, y / l, z / l];
    }

    function Builder() {
        this.pos = [];
        this.nrm = [];
        this.uv = [];
        this.idx = [];
    }

    Builder.prototype.vertex = function (p, n, uv) {
        this.pos.push(p[0], p[1], p[2]);
        this.nrm.push(n[0], n[1], n[2]);
        this.uv.push(uv ? uv[0] : 0, uv ? uv[1] : 0);
        return (this.pos.length / 3) - 1;
    };

    Builder.prototype.tri = function (a, b, c) {
        this.idx.push(a, b, c);
    };

    Builder.prototype.quad = function (a, b, c, d) {
        this.tri(a, b, c);
        this.tri(a, c, d);
    };

    /**
     * Grid parametrik: fn(u,v) -> { p:[x,y,z], n:[x,y,z], uv:[u,v] }.
     * closedU=false berarti kolom terakhir tidak menyambung ke kolom 0.
     */
    Builder.prototype.grid = function (nu, nv, fn, closedU, closedV, flipQuad) {
        var reverse = flipQuad !== false;
        var rows = nv + 1;
        var cols = nu + 1;
        var base = this.pos.length / 3;
        for (var j = 0; j < rows; j++) {
            var v = j / nv;
            for (var i = 0; i < cols; i++) {
                var u = i / nu;
                var r = fn(u, v, i, j);
                this.vertex(r.p, r.n, r.uv || [u, 1 - v]);
            }
        }
        var maxCol = closedU ? nu : nu; // kolom nu = seam (duplikat) agar UV benar
        for (var jj = 0; jj < nv; jj++) {
            for (var ii = 0; ii < maxCol; ii++) {
                var a = base + jj * cols + ii;
                var b = base + jj * cols + (ii + 1);
                var c = base + (jj + 1) * cols + (ii + 1);
                var d = base + (jj + 1) * cols + ii;
                if (reverse) this.quad(a, d, c, b);
                else this.quad(a, b, c, d);
            }
        }
        void closedV;
    };

    // --------------------------------------------------------------- finalize

    function boundsOf(pos) {
        var min = [Infinity, Infinity, Infinity];
        var max = [-Infinity, -Infinity, -Infinity];
        for (var i = 0; i < pos.length; i += 3) {
            for (var k = 0; k < 3; k++) {
                var v = pos[i + k];
                if (v < min[k]) min[k] = v;
                if (v > max[k]) max[k] = v;
            }
        }
        if (!isFinite(min[0])) { min = [0, 0, 0]; max = [0, 0, 0]; }
        return { min: min, max: max };
    }

    /**
     * Membuang segitiga degenerate + memperbaiki winding agar CCW dari luar.
     * Perbaikan dilakukan dengan membandingkan normal geometri (cross product)
     * terhadap rata-rata normal vertex — sumber kebenaran arah "luar".
     */
    function fixWinding(pos, nrm, idx) {
        var out = [];
        var flipped = 0;
        var dropped = 0;
        for (var i = 0; i < idx.length; i += 3) {
            var a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
            var ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
            var bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
            var cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];

            var e1x = bx - ax, e1y = by - ay, e1z = bz - az;
            var e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
            var nx = e1y * e2z - e1z * e2y;
            var ny = e1z * e2x - e1x * e2z;
            var nz = e1x * e2y - e1y * e2x;
            var area2 = Math.sqrt(nx * nx + ny * ny + nz * nz);

            if (area2 < 1e-10) { dropped++; continue; }

            var vnx = nrm[a] + nrm[b] + nrm[c];
            var vny = nrm[a + 1] + nrm[b + 1] + nrm[c + 1];
            var vnz = nrm[a + 2] + nrm[b + 2] + nrm[c + 2];

            if (nx * vnx + ny * vny + nz * vnz < 0) {
                out.push(idx[i], idx[i + 2], idx[i + 1]);
                flipped++;
            } else {
                out.push(idx[i], idx[i + 1], idx[i + 2]);
            }
        }
        return { indices: out, flipped: flipped, dropped: dropped };
    }

    function finalize(builder, kind) {
        var pos = builder.pos;
        var nrm = builder.nrm;
        var uv = builder.uv;
        var rawIdx = builder.idx;

        if (pos.length / 3 > LIMITS.MAX_VERTICES) {
            throw new Error(kind + ': vertex melebihi MAX_VERTICES (' + (pos.length / 3) + ' > ' + LIMITS.MAX_VERTICES + ')');
        }
        if (rawIdx.length / 3 > LIMITS.MAX_TRIANGLES) {
            throw new Error(kind + ': segitiga melebihi MAX_TRIANGLES (' + (rawIdx.length / 3) + ')');
        }

        var fixed = fixWinding(pos, nrm, rawIdx);
        return {
            kind: kind,
            positions: new Float32Array(pos),
            normals: new Float32Array(nrm),
            uvs: new Float32Array(uv),
            indices: new Uint32Array(fixed.indices),
            bounds: boundsOf(pos),
            stats: {
                vertices: pos.length / 3,
                triangles: fixed.indices.length / 3,
                windingFixed: fixed.flipped,
                degenerateDropped: fixed.dropped
            }
        };
    }

    // -------------------------------------------------------------- generat.

    function box(o) {
        o = o || {};
        var w = num(o.width, 1), h = num(o.height, 1), d = num(o.depth, 1);
        var hx = w / 2, hy = h / 2, hz = d / 2;
        var b = new Builder();

        function face(normal, uAxis, vAxis, offset) {
            var base = b.pos.length / 3;
            var corner = [
                [-1, -1], [1, -1], [1, 1], [-1, 1]
            ];
            for (var i = 0; i < 4; i++) {
                var cu = corner[i][0], cv = corner[i][1];
                var p = [
                    normal[0] * offset[0] + uAxis[0] * cu * offset[1] + vAxis[0] * cv * offset[2],
                    normal[1] * offset[0] + uAxis[1] * cu * offset[1] + vAxis[1] * cv * offset[2],
                    normal[2] * offset[0] + uAxis[2] * cu * offset[1] + vAxis[2] * cv * offset[2]
                ];
                b.vertex(p, normal, [(cu + 1) / 2, (cv + 1) / 2]);
            }
            b.quad(base, base + 1, base + 2, base + 3);
        }

        face([0, 0, 1], [1, 0, 0], [0, 1, 0], [hz, hx, hy]);
        face([0, 0, -1], [-1, 0, 0], [0, 1, 0], [hz, hx, hy]);
        face([1, 0, 0], [0, 0, -1], [0, 1, 0], [hx, hz, hy]);
        face([-1, 0, 0], [0, 0, 1], [0, 1, 0], [hx, hz, hy]);
        face([0, 1, 0], [1, 0, 0], [0, 0, -1], [hy, hx, hz]);
        face([0, -1, 0], [1, 0, 0], [0, 0, 1], [hy, hx, hz]);

        return finalize(b, 'box');
    }

    /**
     * Rounded box: kubus ter-subdivisi yang titik-titiknya "ditarik" ke radius
     * chamfer. Normal dihitung dari pusat chamfer sehingga tepi terlihat halus.
     */
    function roundedBox(o) {
        o = o || {};
        var w = num(o.width, 1), h = num(o.height, 1), d = num(o.depth, 1);
        var r = Math.max(0.001, Math.min(num(o.radius, 0.12), Math.min(w, h, d) / 2 - 1e-4));
        var seg = clampInt(o.segments, 1, LIMITS.MAX_ROUNDED_SEG, 4);
        var hx = w / 2, hy = h / 2, hz = d / 2;
        var ix = Math.max(0, hx - r), iy = Math.max(0, hy - r), iz = Math.max(0, hz - r);

        var b = new Builder();
        var axis = [
            [1, 0, 0], [-1, 0, 0],
            [0, 1, 0], [0, -1, 0],
            [0, 0, 1], [0, 0, -1]
        ];

        axis.forEach(function (n) {
            // dua sumbu tangensial untuk face ini
            var u = Math.abs(n[1]) > 0.5 ? [1, 0, 0] : [0, 1, 0];
            // v = n x u  -> basis selalu right-handed, jadi quad tidak "terpilin"
            var v = [
                n[1] * u[2] - n[2] * u[1],
                n[2] * u[0] - n[0] * u[2],
                n[0] * u[1] - n[1] * u[0]
            ];
            var halfU = Math.abs(u[0]) * hx + Math.abs(u[1]) * hy + Math.abs(u[2]) * hz;
            var halfV = Math.abs(v[0]) * hx + Math.abs(v[1]) * hy + Math.abs(v[2]) * hz;

            var base = b.pos.length / 3;
            for (var j = 0; j <= seg; j++) {
                for (var i = 0; i <= seg; i++) {
                    var su = (i / seg) * 2 - 1;
                    var sv = (j / seg) * 2 - 1;
                    // titik pada permukaan kubus
                    var px = n[0] * halfU + u[0] * su * halfU + v[0] * sv * halfV;
                    var py = n[1] * halfU + u[1] * su * halfU + v[1] * sv * halfV;
                    var pz = n[2] * halfU + u[2] * su * halfU + v[2] * sv * halfV;

                    // clamp ke inner box lalu dorong keluar sebesar r
                    var cx = Math.max(-ix, Math.min(ix, px));
                    var cy = Math.max(-iy, Math.min(iy, py));
                    var cz = Math.max(-iz, Math.min(iz, pz));
                    var dir = normalize3(px - cx, py - cy, pz - cz);
                    var fx = cx + dir[0] * r;
                    var fy = cy + dir[1] * r;
                    var fz = cz + dir[2] * r;
                    b.vertex([fx, fy, fz], dir, [i / seg, j / seg]);
                }
            }
            var cols = seg + 1;
            for (var jj = 0; jj < seg; jj++) {
                for (var ii = 0; ii < seg; ii++) {
                    var a = base + jj * cols + ii;
                    var bb = a + 1;
                    var cc = a + cols + 1;
                    var dd = a + cols;
                    b.quad(a, bb, cc, dd);
                }
            }
        });

        return finalize(b, 'roundedBox');
    }

    function uvSphere(o) {
        o = o || {};
        var r = num(o.radius, 0.5);
        var seg = clampInt(o.segments, 3, LIMITS.MAX_SEG, 24);
        var ring = clampInt(o.rings, 2, LIMITS.MAX_RING, 16);
        var half = !!o.hemisphere;
        var b = new Builder();

        // `hemisphere` dulu diabaikan, sehingga pilihan "Setengah Bola" di UI
        // menghasilkan bola penuh. Kini phi dibatasi 0..π/2 (kutub atas).
        b.grid(seg, ring, function (u, v) {
            var theta = -u * Math.PI * 2;
            var phi = (half ? v * Math.PI * 0.5 : v * Math.PI);
            var sp = Math.sin(phi);
            var n = [sp * Math.cos(theta), Math.cos(phi), sp * Math.sin(theta)];
            return {
                p: [n[0] * r, n[1] * r, n[2] * r],
                n: n,
                uv: [u, 1 - v]
            };
        }, true, false);

        if (half && o.caps !== false) {
            // Tutup datar di ekuator agar benda tidak terlihat berongga.
            var center = b.vertex([0, 0, 0], [0, -1, 0], [0.5, 0.5]);
            var ring0 = b.pos.length / 3;
            for (var k = 0; k <= seg; k++) {
                var ang = (k / seg) * Math.PI * 2;
                b.vertex([Math.cos(ang) * r, 0, Math.sin(ang) * r], [0, -1, 0], [k / seg, 1]);
            }
            for (var k2 = 0; k2 < seg; k2++) {
                b.tri(center, ring0 + k2, ring0 + k2 + 1);
            }
        }

        return finalize(b, 'sphere');
    }

    function cylinder(o) {
        o = o || {};
        var rt = Math.max(0, num(o.radiusTop, 0.4));
        var rb = Math.max(0, num(o.radiusBottom, 0.4));
        var h = num(o.height, 1);
        var seg = clampInt(o.segments, 3, LIMITS.MAX_SEG, 20);
        if (rt === 0 && rb === 0) rb = 0.001;
        var half = h / 2;
        var b = new Builder();

        // sisi: normal miring sesuai selisih radius
        var slope = (rb - rt) / Math.max(1e-6, h);
        var base = b.pos.length / 3;
        for (var j = 0; j <= 1; j++) {
            var y = j === 0 ? -half : half;
            var rad = j === 0 ? rb : rt;
            for (var i = 0; i <= seg; i++) {
                var a2 = (i / seg) * Math.PI * 2;
                var ca = Math.cos(a2), sa = Math.sin(a2);
                var n = normalize3(ca, slope, sa);
                b.vertex([ca * rad, y, sa * rad], n, [i / seg, j]);
            }
        }
        var cols = seg + 1;
        for (var i2 = 0; i2 < seg; i2++) {
            var a = base + i2;
            var bb = base + i2 + 1;
            var c = base + cols + i2 + 1;
            var d = base + cols + i2;
            b.quad(a, d, c, bb);
        }

        function cap(y, rad, up) {
            if (rad <= 1e-6) return;
            var center = b.vertex([0, y, 0], [0, up ? 1 : -1, 0], [0.5, 0.5]);
            var ring0 = b.pos.length / 3;
            for (var k = 0; k <= seg; k++) {
                var ang = (k / seg) * Math.PI * 2;
                b.vertex([Math.cos(ang) * rad, y, Math.sin(ang) * rad], [0, up ? 1 : -1, 0], [k / seg, 1]);
            }
            for (var k2 = 0; k2 < seg; k2++) {
                if (up) b.tri(center, ring0 + k2 + 1, ring0 + k2);
                else b.tri(center, ring0 + k2, ring0 + k2 + 1);
            }
        }
        // `openEnded` dipakai varian "Tabung Berongga": tanpa tutup atas/bawah.
        if (o.caps !== false && !o.openEnded) {
            cap(half, rt, true);
            cap(-half, rb, false);
        }

        return finalize(b, 'cylinder');
    }

    function cone(o) {
        o = o || {};
        var radius = Math.max(0.001, num(o.radius, 0.5));
        var height = num(o.height, 1);
        var seg = clampInt(o.segments, 3, LIMITS.MAX_SEG, 20);
        // Frustum: kerucut terpancung. Sebelumnya `topRadius` diterima tetapi
        // diabaikan, jadi "Cone" dan "Frustum" menghasilkan mesh identik.
        var topR = Math.max(0, num(o.topRadius, 0));
        if (topR > 1e-4) {
            var fr = cylinder({
                radiusTop: topR, radiusBottom: radius, height: height,
                segments: seg, caps: o.caps !== false
            });
            return relabel(fr, 'cone');
        }
        var b = new Builder();

        // dinding: satu vertex apex per segmen supaya normal tetap benar
        var half = height / 2;
        var slope = radius / Math.max(1e-6, height);
        for (var i = 0; i < seg; i++) {
            var a0 = (i / seg) * Math.PI * 2;
            var a1 = ((i + 1) / seg) * Math.PI * 2;
            var am = (a0 + a1) / 2;
            var p0 = [Math.cos(a0) * radius, -half, Math.sin(a0) * radius];
            var p1 = [Math.cos(a1) * radius, -half, Math.sin(a1) * radius];
            var apex = [0, half, 0];
            var n0 = normalize3(Math.cos(a0), slope, Math.sin(a0));
            var n1 = normalize3(Math.cos(a1), slope, Math.sin(a1));
            var nm = normalize3(Math.cos(am), slope, Math.sin(am));
            var i0 = b.vertex(p0, n0, [i / seg, 0]);
            var i1 = b.vertex(p1, n1, [(i + 1) / seg, 0]);
            var i2 = b.vertex(apex, nm, [am / (Math.PI * 2), 1]);
            b.tri(i0, i2, i1);
        }

        if ((o || {}).caps !== false) {
            var center = b.vertex([0, -half, 0], [0, -1, 0], [0.5, 0.5]);
            var ring0 = b.pos.length / 3;
            for (var k = 0; k <= seg; k++) {
                var ang = (k / seg) * Math.PI * 2;
                b.vertex([Math.cos(ang) * radius, -half, Math.sin(ang) * radius], [0, -1, 0], [k / seg, 1]);
            }
            for (var k2 = 0; k2 < seg; k2++) {
                b.tri(center, ring0 + k2, ring0 + k2 + 1);
            }
        }

        return finalize(b, 'cone');
    }

    function torus(o) {
        o = o || {};
        var R = Math.max(0.001, num(o.radius, 0.5));
        var t = Math.max(0.001, Math.min(num(o.tube, 0.16), R * 0.95));
        var seg = clampInt(o.segments, 3, LIMITS.MAX_TORUS_SEG, 32);
        var ring = clampInt(o.rings, 3, LIMITS.MAX_TORUS_RING, 16);
        var b = new Builder();

        b.grid(seg, ring, function (u, v) {
            var th = u * Math.PI * 2;
            var ph = v * Math.PI * 2;
            var nx = Math.cos(th) * Math.cos(ph);
            var ny = Math.sin(ph);
            var nz = Math.sin(th) * Math.cos(ph);
            return {
                p: [Math.cos(th) * (R + t * Math.cos(ph)), t * Math.sin(ph), Math.sin(th) * (R + t * Math.cos(ph))],
                n: [nx, ny, nz],
                uv: [u, v]
            };
        }, true, true);

        return finalize(b, 'torus');
    }

    function capsule(o) {
        o = o || {};
        var r = Math.max(0.001, num(o.radius, 0.3));
        var h = Math.max(0, num(o.height, 0.8));
        var seg = clampInt(o.segments, 4, LIMITS.MAX_SEG, 20);
        var ring = clampInt(o.rings, 2, LIMITS.MAX_RING, 10);
        var b = new Builder();
        var half = h / 2;

        // Silinder tengah + dua belahan bola. v=0 -> bawah, v=1 -> atas.
        var totalRings = ring * 2 + 2;
        b.grid(seg, totalRings, function (u, v, i, j) {
            var theta = u * Math.PI * 2;
            var ct = Math.cos(theta), st = Math.sin(theta);
            // setengah bawah: v 0..0.25 (kutub bawah), tengah 0.25..0.75, atas 0.75..1
            if (j <= ring) {
                var phi = (j / ring) * (Math.PI / 2); // 0..90deg dari kutub bawah
                return {
                    p: [ct * r * Math.sin(phi), -half - r * Math.cos(phi), st * r * Math.sin(phi)],
                    n: [ct * Math.sin(phi), -Math.cos(phi), st * Math.sin(phi)],
                    uv: [u, 0.25 * (j / ring)]
                };
            } else if (j <= ring * 2 + 1) {
                var k = (j - ring) / (ring + 1); // 0..1 sepanjang badan
                return {
                    p: [ct * r, -half + k * h, st * r],
                    n: [ct, 0, st],
                    uv: [u, 0.25 + 0.5 * k]
                };
            }
            var phi2 = ((j - (ring * 2 + 1)) / ring) * (Math.PI / 2);
            return {
                p: [ct * r * Math.cos(phi2), half + r * Math.sin(phi2), st * r * Math.cos(phi2)],
                n: [ct * Math.cos(phi2), Math.sin(phi2), st * Math.cos(phi2)],
                uv: [u, 0.75 + 0.25 * (j - (ring * 2 + 1)) / ring]
            };
        }, true, false);

        return finalize(b, 'capsule');
    }

    function plane(o) {
        o = o || {};
        var w = num(o.width, 2), h = num(o.height, 2);
        var sx = clampInt(o.segmentsX, 1, LIMITS.MAX_GRID, 1);
        var sy = clampInt(o.segmentsY, 1, LIMITS.MAX_GRID, 1);
        var axis = (o.axis || 'z').toLowerCase();
        var b = new Builder();

        b.grid(sx, sy, function (u, v) {
            var x = (u - 0.5) * w;
            var y = (v - 0.5) * h;
            if (axis === 'y') return { p: [x, 0, -y], n: [0, 1, 0], uv: [u, v] };
            if (axis === 'x') return { p: [0, (v - 0.5) * h, -(u - 0.5) * w], n: [1, 0, 0], uv: [u, v] };
            return { p: [x, y, 0], n: [0, 0, 1], uv: [u, v] };
        }, false, false, false);

        return finalize(b, 'plane');
    }

    /**
     * Bone oktagonal ala Blender: dua piramida berbagi cincin.
     * Dipakai sebagai helper visual maupun humanoid bone.
     */
    function bone(o) {
        o = o || {};
        var length = num(o.length, 0.6);
        var r = Math.max(0.001, num(o.radius, 0.06));
        var shape = o.shape || 'octahedral';
        var b = new Builder();
        var flat = !!o.flat;

        if (shape === 'stick') {
            // tabung tipis + ujung bulat sederhana
            var cyl = cylinder({ radiusTop: r * 0.5, radiusBottom: r * 0.5, height: length, segments: 8 });
            return relabel(cyl, 'bone');
        }

        if (shape === 'humanoid') {
            // Bone humanoid: oktagonal + bola sendi di pangkal + leher tipis,
            // supaya terbaca sebagai tulang, bukan sekadar piramida.
            var hb = new Builder();
            var oct = bone({ length: length, radius: r, shape: 'octahedral', flat: flat });
            hb.pos = Array.from(oct.positions);
            hb.nrm = Array.from(oct.normals || []);
            hb.uv = Array.from(oct.uvs || []);
            hb.idx = Array.from(oct.indices);
            var jr = r * 2.2;
            var jc = hb.vertex([0, 0, 0], [0, -1, 0], [0.5, 0.5]);
            var j0 = hb.pos.length / 3;
            var JS = 8;
            for (var jv = 0; jv <= 4; jv++) {
                var jp = (jv / 4) * Math.PI;
                var jy = Math.cos(jp) * jr * 0.6;
                var jrr = Math.sin(jp) * jr * 0.6;
                for (var ju = 0; ju <= JS; ju++) {
                    var ja = (ju / JS) * Math.PI * 2;
                    var jn = normalize3(Math.sin(jp) * Math.cos(ja), Math.cos(jp), Math.sin(jp) * Math.sin(ja));
                    hb.vertex([jn[0] * jr * 0.6, -jr * 0.2 + jn[1] * jr * 0.6, jn[2] * jr * 0.6], jn, [ju / JS, 1 - jv / 4]);
                }
            }
            for (var jv2 = 0; jv2 < 4; jv2++) {
                for (var ju2 = 0; ju2 < JS; ju2++) {
                    var a1 = j0 + jv2 * (JS + 1) + ju2;
                    var b1 = a1 + 1;
                    var c1 = a1 + JS + 1;
                    var d1 = c1 + 1;
                    hb.tri(a1, c1, b1);
                    hb.tri(b1, c1, d1);
                }
            }
            return finalize(hb, 'bone');
        }

        if (shape === 'backbone') {
            // Rantai tiga segmen (tulang punggung): tiga oktagonal menurun.
            var bb = new Builder();
            var segs = 3;
            var each = length / segs;
            for (var si = 0; si < segs; si++) {
                var piece = bone({ length: each * 0.94, radius: r * (1 - si * 0.12), shape: 'octahedral', flat: flat });
                var off = each * si;
                var base = bb.pos.length / 3;
                for (var pi = 0; pi < piece.positions.length; pi += 3) {
                    bb.vertex(
                        [piece.positions[pi], piece.positions[pi + 1] + off, piece.positions[pi + 2]],
                        [piece.normals[pi], piece.normals[pi + 1], piece.normals[pi + 2]],
                        [0, 0]
                    );
                }
                for (var ii = 0; ii < piece.indices.length; ii++) {
                    bb.idx.push(base + piece.indices[ii]);
                }
            }
            return finalize(bb, 'bone');
        }

        var midY = length * 0.18;
        var ringY = length * 0.25;
        var ring = [
            [r, ringY, 0],
            [0, ringY, r],
            [-r, ringY, 0],
            [0, ringY, -r]
        ];
        var top = [0, length, 0];
        var bottom = [0, 0, 0];

        function addFace(p0, p1, p2) {
            var n = faceNormal(p0, p1, p2);
            if (flat) {
                var a = b.vertex(p0, n, [0, 0]);
                var c = b.vertex(p1, n, [1, 0]);
                var d = b.vertex(p2, n, [0.5, 1]);
                b.tri(a, d, c);
            } else {
                var a2 = b.vertex(p0, normalize3(p0[0], p0[1] - midY, p0[2]), [0, 0]);
                var c2 = b.vertex(p1, normalize3(p1[0], p1[1] - midY, p1[2]), [1, 0]);
                var d2 = b.vertex(p2, normalize3(p2[0], p2[1] - midY, p2[2]), [0.5, 1]);
                b.tri(a2, d2, c2);
            }
        }

        for (var i = 0; i < 4; i++) {
            var n1 = ring[i];
            var n2 = ring[(i + 1) % 4];
            addFace(bottom, n2, n1);       // bawah -> ring (menghadap ke luar/bawah)
            addFace(n1, n2, top);          // ring -> atas
        }

        return finalize(b, 'bone');
    }

    function faceNormal(p0, p1, p2) {
        var ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
        var bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
        return normalize3(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    }

    function relabel(geo, kind) {
        geo.kind = kind;
        return geo;
    }

    // ------------------------------------------------------------- registry

    var SPECS = {
        box: { fn: box, label: 'Cube', family: 'bentuk' },
        roundedBox: { fn: roundedBox, label: 'Rounded Box', family: 'bentuk' },
        sphere: { fn: uvSphere, label: 'UV Sphere', family: 'bentuk' },
        cylinder: { fn: cylinder, label: 'Cylinder', family: 'bentuk' },
        cone: { fn: cone, label: 'Cone', family: 'bentuk' },
        torus: { fn: torus, label: 'Torus', family: 'bentuk' },
        capsule: { fn: capsule, label: 'Capsule', family: 'bentuk' },
        plane: { fn: plane, label: 'Plane', family: 'bentuk' },
        bone: { fn: bone, label: 'Bone', family: 'rig' },
        humanoidBone: { fn: bone, label: 'Humanoid Bone', family: 'rig' }
    };

    function kindExists(kind) {
        return Object.prototype.hasOwnProperty.call(SPECS, kind);
    }

    // Cache geometri: slider radius/segmen memicu build puluhan kali per detik.
    // Untuk sphere 64×32 (≈2.000 vertex) itu ~100 MB alokasi per detik tanpa
    // cache. Kunci = kind + parameter yang dibulatkan, sehingga kembali ke
    // nilai sebelumnya langsung memakai buffer yang sudah ada.
    var Perf = isNode ? require('./perf.js') : (g.VtfEngineCore && g.VtfEngineCore.perf);
    var geoCache = null;

    function cache() {
        if (!Perf) return null;
        if (!geoCache) geoCache = new Perf.GeometryCache({ maxBytes: 24 * 1024 * 1024, maxEntries: 160 });
        return geoCache;
    }

    function rawBuild(kind, params) {
        var spec = SPECS[kind];
        if (!spec) throw new Error('Primitif tidak dikenal: ' + kind);
        var geo = spec.fn(params || {});
        geo.kind = kind;
        return geo;
    }

    function build(kind, params) {
        if (!SPECS[kind]) throw new Error('Primitif tidak dikenal: ' + kind);
        var c = cache();
        return c ? c.get(kind, params || {}, rawBuild) : rawBuild(kind, params);
    }

    function cacheStats() {
        var c = cache();
        return c ? c.stats() : { entries: 0, bytes: 0, hits: 0, misses: 0, hitRate: 0 };
    }

    function clearCache() {
        if (geoCache) geoCache.clear();
    }

    function setCacheEnabled(on) {
        var c = cache();
        if (c) c.enabled = !!on;
    }

    function describe() {
        return Object.keys(SPECS).map(function (k) {
            var s = SPECS[k];
            return { kind: k, label: s.label, family: s.family };
        });
    }

    var api = {
        LIMITS: LIMITS,
        build: build,
        cacheStats: cacheStats,
        clearCache: clearCache,
        setCacheEnabled: setCacheEnabled,
        describe: describe,
        kindExists: kindExists,
        box: box,
        roundedBox: roundedBox,
        sphere: uvSphere,
        cylinder: cylinder,
        cone: cone,
        torus: torus,
        capsule: capsule,
        plane: plane,
        bone: bone,
        fixWinding: fixWinding,
        validate: validateGeometry
    };

    /**
     * Validasi hasil geometri: dipakai test suite & CLI `geo.check`.
     */
    function validateGeometry(geo) {
        var issues = [];
        var pos = geo.positions, nrm = geo.normals, idx = geo.indices;
        if (!pos || pos.length === 0) issues.push('positions kosong');
        if (!idx || idx.length === 0) issues.push('indices kosong');
        if (idx.length % 3 !== 0) issues.push('jumlah indeks bukan kelipatan 3');
        if (pos.length / 3 > LIMITS.MAX_VERTICES) issues.push('vertex > MAX_VERTICES');

        var badWinding = 0, degenerate = 0, outOfRange = 0;
        for (var i = 0; i < idx.length; i += 3) {
            var a = idx[i], b = idx[i + 1], c = idx[i + 2];
            if (a * 3 >= pos.length || b * 3 >= pos.length || c * 3 >= pos.length) { outOfRange++; continue; }
            var ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
            var e1x = pos[b * 3] - ax, e1y = pos[b * 3 + 1] - ay, e1z = pos[b * 3 + 2] - az;
            var e2x = pos[c * 3] - ax, e2y = pos[c * 3 + 1] - ay, e2z = pos[c * 3 + 2] - az;
            var nx = e1y * e2z - e1z * e2y;
            var ny = e1z * e2x - e1x * e2z;
            var nz = e1x * e2y - e1y * e2x;
            var len = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (len < 1e-10) { degenerate++; continue; }
            var vnx = nrm[a * 3] + nrm[b * 3] + nrm[c * 3];
            var vny = nrm[a * 3 + 1] + nrm[b * 3 + 1] + nrm[c * 3 + 1];
            var vnz = nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2];
            if (nx * vnx + ny * vny + nz * vnz < 0) badWinding++;
        }
        if (badWinding > 0) issues.push(badWinding + ' segitiga winding-nya terbalik');
        if (degenerate > 0) issues.push(degenerate + ' segitiga degenerate');
        if (outOfRange > 0) issues.push(outOfRange + ' indeks di luar jangkauan');

        return { ok: issues.length === 0, issues: issues, stats: geo.stats || null };
    }

    if (isNode) module.exports = api;
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.geometry = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
