/* ===== VTuber Forge — engine/core/perf.js =====
 * Dua sumber sampah memori terbesar saat mengedit avatar:
 *
 *  1. NODE. Setiap "duplikat" atau "undo/redo" membuat objek node baru dengan
 *     ~20 field. Pada avatar 300+ node, GC muda (scavenge) berjalan tiap
 *     beberapa detik dan menyebabkan frame drop 15–40 ms — terasa sebagai
 *     hentakan saat memutar kamera.
 *
 *  2. GEOMETRI. Sphere 64×32 punya 2.048 vertex; setiap slider radius
 *     memicu generasi ulang array Float32. Slider 60Hz = 120 MB/detik alokasi.
 *
 * Modul ini menyediakan pool objek berkapasitas terbatas dan cache geometri
 * berbasis tanda tangan parameter (LRU). Keduanya sadar memori: pool tidak
 * tumbuh tanpa batas, cache punya batas byte, dan semuanya bisa dimatikan
 * lewat `enabled` untuk profiling.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;

    // ------------------------------------------------------------------ pool

    /**
     * Pool objek sederhana. `factory` membuat objek baru, `reset` mengembalikan
     * objek ke keadaan kosong sebelum dipakai ulang.
     * @param {{factory:Function, reset?:Function, max?:number}} opts
     */
    function ObjectPool(opts) {
        var o = opts || {};
        if (typeof o.factory !== 'function') throw new Error('ObjectPool butuh factory');
        this.factory = o.factory;
        this.reset = o.reset || function () { };
        this.max = o.max || 256;
        this.free = [];
        this.created = 0;
        this.reused = 0;
        this.live = 0;
        this.enabled = o.enabled !== false;
    }

    ObjectPool.prototype.acquire = function () {
        if (!this.enabled) {
            this.created++;
            this.live++;
            return this.factory();
        }
        var obj = this.free.pop();
        if (obj) {
            this.reused++;
        } else {
            obj = this.factory();
            this.created++;
        }
        this.live++;
        return obj;
    };

    ObjectPool.prototype.release = function (obj) {
        if (!obj) return;
        this.live = Math.max(0, this.live - 1);
        if (!this.enabled || this.free.length >= this.max) return;
        try { this.reset(obj); } catch (e) { return; }
        this.free.push(obj);
    };

    ObjectPool.prototype.stats = function () {
        var total = this.created + this.reused;
        return {
            created: this.created,
            reused: this.reused,
            free: this.free.length,
            live: this.live,
            hitRate: total ? this.reused / total : 0
        };
    };

    ObjectPool.prototype.clear = function () {
        this.free.length = 0;
    };

    // --------------------------------------------------------------- geometri

    /** Hash stabil untuk parameter (urutan kunci diurutkan agar deterministik). */
    function signature(kind, params) {
        var keys = Object.keys(params || {}).sort();
        var parts = [kind];
        for (var i = 0; i < keys.length; i++) {
            var v = params[keys[i]];
            if (typeof v === 'number') {
                // 1e-4 cukup halus untuk slider; mencegah cache meledak karena
                // 12.3456789 vs 12.3456790.
                parts.push(keys[i] + '=' + (Math.round(v * 10000) / 10000));
            } else if (v && typeof v === 'object') {
                parts.push(keys[i] + '=' + JSON.stringify(v));
            } else {
                parts.push(keys[i] + '=' + String(v));
            }
        }
        return parts.join('|');
    }

    /**
     * Cache geometri LRU berbasis byte. Geometri hasil `build()` bersifat
     * immutable setelah dibuat (tidak ada yang menulis ke positions setelah
     * build), jadi aman dibagi antar-node — yang dipakai bersama justru
     * menghemat draw-call buffer di driver.
     * @param {{maxBytes?:number, maxEntries?:number, enabled?:boolean}} opts
     */
    function GeometryCache(opts) {
        var o = opts || {};
        this.maxBytes = o.maxBytes || 24 * 1024 * 1024;
        this.maxEntries = o.maxEntries || 160;
        this.enabled = o.enabled !== false;
        this.map = Object.create(null);
        this.order = [];
        this.bytes = 0;
        this.hits = 0;
        this.misses = 0;
    }

    GeometryCache.prototype.key = function (kind, params) {
        return signature(kind, params);
    };

    /**
     * @param {string} kind
     * @param {object} params
     * @param {Function} build fn(kind, params) → geometri
     * @returns {object} geometri (mungkin dari cache)
     */
    GeometryCache.prototype.get = function (kind, params, build) {
        if (!this.enabled) {
            this.misses++;
            return build(kind, params);
        }
        var k = this.key(kind, params);
        var hit = this.map[k];
        if (hit) {
            this.hits++;
            this.touch(k);
            return hit.geo;
        }
        this.misses++;
        var geo = build(kind, params);
        var size = geoBytes(geo);
        // Jangan simpan geometri raksasa: biaya scan LRU lebih besar dari manfaat.
        if (size <= this.maxBytes / 4) {
            this.map[k] = { geo: geo, bytes: size, at: Date.now() };
            this.order.push(k);
            this.bytes += size;
            this.evict();
        }
        return geo;
    };

    GeometryCache.prototype.touch = function (k) {
        var i = this.order.indexOf(k);
        if (i >= 0) {
            this.order.splice(i, 1);
            this.order.push(k);
        }
    };

    GeometryCache.prototype.evict = function () {
        while ((this.bytes > this.maxBytes || this.order.length > this.maxEntries) && this.order.length) {
            var oldest = this.order.shift();
            var e = this.map[oldest];
            if (e) {
                this.bytes -= e.bytes;
                delete this.map[oldest];
            }
        }
    };

    GeometryCache.prototype.stats = function () {
        var total = this.hits + this.misses;
        return {
            entries: this.order.length,
            bytes: this.bytes,
            mb: Math.round(this.bytes / 1048576 * 10) / 10,
            hits: this.hits,
            misses: this.misses,
            hitRate: total ? this.hits / total : 0
        };
    };

    GeometryCache.prototype.clear = function () {
        this.map = Object.create(null);
        this.order.length = 0;
        this.bytes = 0;
    };

    /** Perkiraan byte yang dipakai satu geometri (posisi+normal+uv+indeks). */
    function geoBytes(geo) {
        if (!geo) return 0;
        var n = 0;
        if (geo.positions) n += geo.positions.byteLength || geo.positions.length * 4;
        if (geo.normals) n += geo.normals.byteLength || geo.normals.length * 4;
        if (geo.uvs) n += geo.uvs.byteLength || geo.uvs.length * 4;
        if (geo.indices) n += geo.indices.byteLength || geo.indices.length * 2;
        return n;
    }

    // -------------------------------------------------------------- pengukur

    /**
     * Penghitung frame ringan: rata-rata bergerak eksponensial, tanpa alokasi
     * per frame (hanya angka). Dipakai panel performa dan test.
     */
    function FrameMeter(alpha) {
        this.alpha = alpha || 0.1;
        this.fps = 60;
        this.last = 0;
        this.frames = 0;
        this.worstMs = 0;
    }

    FrameMeter.prototype.tick = function (now) {
        var t = now == null ? Date.now() : now;
        if (this.last) {
            var dt = t - this.last;
            if (dt > 0) {
                var inst = 1000 / dt;
                this.fps = this.fps + this.alpha * (inst - this.fps);
                if (dt > this.worstMs) this.worstMs = dt;
            }
        }
        this.last = t;
        this.frames++;
        return this.fps;
    };

    FrameMeter.prototype.reset = function () {
        this.fps = 60; this.last = 0; this.frames = 0; this.worstMs = 0;
    };

    var api = {
        ObjectPool: ObjectPool,
        GeometryCache: GeometryCache,
        FrameMeter: FrameMeter,
        signature: signature,
        geoBytes: geoBytes
    };

    if (isNode) module.exports = api;
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.perf = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
