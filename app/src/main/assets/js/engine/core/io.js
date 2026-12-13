/* ===== VTuber Forge — tools/vtf-engine/src/io.js =====
 * Satu format berkas: vtf-engine/2.
 * Membaca juga format lama (array snapshot) supaya file .json lama tetap terbuka.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;
    var Schema = isNode ? require('./schema.js') : g.VtfEngineCore.schema;
    var Geometry = isNode ? require('./geometry.js') : g.VtfEngineCore.geometry;

    function serialize(doc, opts) {
        opts = opts || {};
        var out = doc;
        if (opts.includeSelection === false && out.selected) {
            out = JSON.parse(JSON.stringify(out));
            delete out.selected;
        }
        return JSON.stringify(out, null, opts.pretty ? 2 : 0);
    }

    function parse(input) {
        var obj = input;
        if (typeof input === 'string') {
            try {
                obj = JSON.parse(input);
            } catch (e) {
                throw new Error('JSON tidak valid: ' + e.message);
            }
        }
        if (Array.isArray(obj)) {
            return Schema.migrateLegacy(obj);
        }
        if (Schema.looksLikeDocument(obj)) {
            if (obj.schema !== Schema.SCHEMA) {
                throw new Error('Skema ' + obj.schema + ' tidak didukung (harus ' + Schema.SCHEMA + ')');
            }
            return Schema.normalizeDocument(obj);
        }
        if (obj && Array.isArray(obj.objects)) {
            // varian lama: {objects:[...]} dari save JSON awal
            return Schema.migrateLegacy(obj.objects);
        }
        throw new Error('Format scene tidak dikenali');
    }

    // ---------------------------------------------------------------- export

    function matMulVec(t, v) {
        // rotasi Euler XYZ + scale + translate
        var s = t.scale, r = t.rotation, p = t.position;
        var x = v[0] * s[0], y = v[1] * s[1], z = v[2] * s[2];
        var cx = Math.cos(r[0] * Math.PI / 180), sx = Math.sin(r[0] * Math.PI / 180);
        var cy = Math.cos(r[1] * Math.PI / 180), sy = Math.sin(r[1] * Math.PI / 180);
        var cz = Math.cos(r[2] * Math.PI / 180), sz = Math.sin(r[2] * Math.PI / 180);

        // rotasi X
        var y1 = y * cx - z * sx;
        var z1 = y * sx + z * cx;
        // rotasi Y
        var x2 = x * cy + z1 * sy;
        var z2 = -x * sy + z1 * cy;
        // rotasi Z
        var x3 = x2 * cz - y1 * sz;
        var y3 = x2 * sz + y1 * cz;
        return [x3 + p[0], y3 + p[1], z2 + p[2]];
    }

    function exportOBJ(doc, opts) {
        opts = opts || {};
        var lines = ['# VTuber Forge OBJ export — ' + new Date().toISOString()];
        var vertexOffset = 1;
        var mats = Object.create(null);
        (doc.materials || []).forEach(function (m) { mats[m.id] = m; });
        var exported = 0;
        var skipped = [];

        (doc.nodes || []).forEach(function (node) {
            if (!node.geometry || !node.geometry.kind) return;
            if (!Geometry.kindExists(node.geometry.kind)) {
                skipped.push(node.name + ' (' + node.geometry.kind + ')');
                return;
            }
            var geo;
            try {
                geo = Geometry.build(node.geometry.kind, node.geometry.params || {});
            } catch (e) {
                skipped.push(node.name + ' (' + e.message + ')');
                return;
            }
            var mat = mats[node.material];
            lines.push('o ' + node.name.replace(/\s+/g, '_'));
            if (mat) {
                lines.push('usemtl ' + mat.id);
            }
            var vCount = geo.positions.length / 3;
            for (var i = 0; i < vCount; i++) {
                var p = matMulVec(node.transform, [
                    geo.positions[i * 3], geo.positions[i * 3 + 1], geo.positions[i * 3 + 2]
                ]);
                lines.push('v ' + p[0].toFixed(6) + ' ' + p[1].toFixed(6) + ' ' + p[2].toFixed(6));
            }
            for (var uv = 0; uv < geo.uvs.length; uv += 2) {
                lines.push('vt ' + geo.uvs[uv].toFixed(6) + ' ' + geo.uvs[uv + 1].toFixed(6));
            }
            for (var n = 0; n < geo.normals.length; n += 3) {
                lines.push('vn ' + geo.normals[n].toFixed(6) + ' ' + geo.normals[n + 1].toFixed(6) + ' ' + geo.normals[n + 2].toFixed(6));
            }
            for (var t = 0; t < geo.indices.length; t += 3) {
                var a = geo.indices[t] + vertexOffset;
                var b = geo.indices[t + 1] + vertexOffset;
                var c = geo.indices[t + 2] + vertexOffset;
                var uva = geo.indices[t] + 1, uvb = geo.indices[t + 1] + 1, uvc = geo.indices[t + 2] + 1;
                lines.push('f ' + a + '/' + uva + '/' + a + ' ' + b + '/' + uvb + '/' + b + ' ' + c + '/' + uvc + '/' + c);
            }
            vertexOffset += vCount;
            exported++;
        });

        return {
            text: lines.join('\n') + '\n',
            exported: exported,
            skipped: skipped,
            vertices: vertexOffset - 1
        };
    }

    function exportMTL(doc) {
        var lines = ['# VTuber Forge MTL'];
        (doc.materials || []).forEach(function (m) {
            lines.push('newmtl ' + m.id);
            lines.push('Kd ' + m.diffuse.map(function (v) { return (v || 0).toFixed(4); }).join(' '));
            lines.push('Ks ' + (m.metalness || 0).toFixed(4) + ' ' + (m.metalness || 0).toFixed(4) + ' ' + (m.metalness || 0).toFixed(4));
            lines.push('Ns ' + Math.round((1 - (m.gloss === undefined ? 0.5 : m.gloss)) * 100));
            lines.push('d ' + (m.opacity === undefined ? 1 : m.opacity));
            lines.push('');
        });
        return lines.join('\n');
    }

    function summary(doc) {
        var kinds = Object.create(null);
        (doc.nodes || []).forEach(function (n) {
            var k = (n.geometry && n.geometry.kind) || n.type || 'group';
            kinds[k] = (kinds[k] || 0) + 1;
        });
        return {
            schema: doc.schema,
            nodes: (doc.nodes || []).length,
            materials: (doc.materials || []).length,
            kinds: kinds,
            revision: doc.meta && doc.meta.revision
        };
    }

    var api = {
        serialize: serialize,
        parse: parse,
        exportOBJ: exportOBJ,
        exportMTL: exportMTL,
        summary: summary
    };

    if (isNode) module.exports = api;
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.io = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
