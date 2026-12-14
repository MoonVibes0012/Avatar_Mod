/* ===== VTuber Forge — js/net/vmc.js =====
 * VMC Protocol (Virtual Motion Capture) sender: OSC 1.0 di dalam bundle UDP.
 *
 * Lapisan protokol ditulis murni di JS (bisa diuji di Node), sedangkan
 * pengiriman UDP dilakukan Kotlin lewat `VtfVmcBridge.sendBase64()` karena
 * WebView tidak punya akses socket. Bila bridge tidak ada (browser desktop),
 * dipakai WebSocket `ws://host:port/vmc` sebagai fallback untuk VSeeFace.
 *
 * Pesan yang dikirim:
 *   /VMC/Ext/OK        ,i 1
 *   /VMC/Ext/T         ,f waktu
 *   /VMC/Ext/Root/Pos  ,s fff ffff
 *   /VMC/Ext/Bone/Pos  ,s fff ffff   (untuk setiap node bertipe bone)
 *   /VMC/Ext/Blend/Val ,s f  + /VMC/Ext/Blend/Apply
 *
 * Catatan: urutan byte OSC BIG-ENDIAN. String di-pad ke kelipatan 4 byte.
 */
(function (g) {
    'use strict';

    function pad4(n) { return (4 - (n % 4)) % 4; }

    function oscString(s) {
        var str = String(s === undefined || s === null ? '' : s);
        var bytes = [];
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i);
            if (c < 0x80) bytes.push(c);
            else if (c < 0x800) { bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
            else { bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
        }
        bytes.push(0);
        var p = pad4(bytes.length);
        for (var j = 0; j < p; j++) bytes.push(0);
        return bytes;
    }

    function f32(v) {
        var buf = new DataView(new ArrayBuffer(4));
        buf.setFloat32(0, Number(v) || 0, false);
        return [buf.getUint8(0), buf.getUint8(1), buf.getUint8(2), buf.getUint8(3)];
    }

    function i32(v) {
        var buf = new DataView(new ArrayBuffer(4));
        buf.setInt32(0, v | 0, false);
        return [buf.getUint8(0), buf.getUint8(1), buf.getUint8(2), buf.getUint8(3)];
    }

    function blob(bytes) {
        var out = i32(bytes.length);
        for (var i = 0; i < bytes.length; i++) out.push(bytes[i] & 0xff);
        var p = pad4(bytes.length);
        for (var j = 0; j < p; j++) out.push(0);
        return out;
    }

    /** args: string | number (float) | {i:int} | {blob:[..]} */
    function encodeMessage(address, args) {
        args = args || [];
        var out = oscString(address);
        var tags = ',';
        var payload = [];
        args.forEach(function (a) {
            if (typeof a === 'string') { tags += 's'; payload = payload.concat(oscString(a)); }
            else if (a && a.int !== undefined) { tags += 'i'; payload = payload.concat(i32(a.int)); }
            else if (a && a.blob) { tags += 'b'; payload = payload.concat(blob(a.blob)); }
            else { tags += 'f'; payload = payload.concat(f32(a)); }
        });
        out = out.concat(oscString(tags));
        out = out.concat(payload);
        return out;
    }

    function encodeBundle(messages) {
        var out = oscString('#bundle');
        // timetag 0 = "immediately"
        out = out.concat([0, 0, 0, 0, 0, 0, 0, 1]);
        messages.forEach(function (m) {
            var msg = m instanceof Uint8Array ? Array.prototype.slice.call(m) : m;
            out = out.concat(i32(msg.length));
            out = out.concat(msg);
        });
        return new Uint8Array(out);
    }

    function toBase64(bytes) {
        if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
        var bin = '';
        for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return g.btoa(bin);
    }

    // ------------------------------------------------------------- transport

    function Sender(opts) {
        opts = opts || {};
        this.host = opts.host || '127.0.0.1';
        this.port = opts.port || 39539;
        this.engine = opts.engine || null;
        this.running = false;
        this.sent = 0;
        this.errors = 0;
        this.ws = null;
        this.mode = null;
        this.rate = opts.rate || 30;
        this._timer = null;
        this._t0 = Date.now();
    }

    Sender.prototype.available = function () {
        if (g.VtfVmcBridge && typeof g.VtfVmcBridge.sendBase64 === 'function') return 'udp';
        if (typeof g.WebSocket === 'function') return 'ws';
        return null;
    };

    Sender.prototype.start = function (opts) {
        opts = opts || {};
        if (opts.host) this.host = opts.host;
        if (opts.port) this.port = opts.port;
        var mode = this.available();
        if (!mode) return { ok: false, error: 'Tidak ada transport VMC (bridge UDP/WebSocket).' };
        this.mode = mode;
        if (mode === 'ws') {
            try {
                this.ws = new g.WebSocket('ws://' + this.host + ':' + this.port + '/vmc');
            } catch (e) {
                return { ok: false, error: 'WebSocket gagal: ' + e.message };
            }
        }
        this.running = true;
        this._handshake();
        var self = this;
        var interval = Math.max(8, Math.round(1000 / this.rate));
        this._timer = setInterval(function () { self.tick(); }, interval);
        return { ok: true, mode: mode, host: this.host, port: this.port };
    };

    Sender.prototype._handshake = function () {
        this.sendRaw(encodeBundle([
            encodeMessage('/VMC/Ext/OK', [{ int: 1 }]),
            encodeMessage('/VMC/Ext/T', [0]),
            encodeMessage('/VMC/Ext/Root/Pos', ['root', 0, 0, 0, 0, 0, 0, 1])
        ]));
    };

    Sender.prototype.stop = function () {
        this.running = false;
        if (this._timer) { clearInterval(this._timer); this._timer = null; }
        if (this.ws) { try { this.ws.close(); } catch (e) {} this.ws = null; }
        return { ok: true };
    };

    Sender.prototype.sendRaw = function (bytes) {
        if (!bytes || !bytes.length) return false;
        try {
            if (this.mode === 'udp' && g.VtfVmcBridge) {
                g.VtfVmcBridge.sendBase64(toBase64(bytes), this.host, this.port);
            } else if (this.ws && this.ws.readyState === 1) {
                this.ws.send(bytes);
            } else {
                return false;
            }
            this.sent++;
            return true;
        } catch (e) {
            this.errors++;
            return false;
        }
    };

    /** Bangun satu bundle pose dari scene: semua node bertipe bone. */
    Sender.prototype.buildPose = function (engine) {
        var eng = engine || this.engine;
        if (!eng || !eng.scene) return null;
        var t = (Date.now() - this._t0) / 1000;
        var msgs = [
            encodeMessage('/VMC/Ext/OK', [{ int: 1 }]),
            encodeMessage('/VMC/Ext/T', [t])
        ];
        var bones = eng.scene.list().filter(function (n) { return n.type === 'bone'; });
        bones.forEach(function (b) {
            var p = b.transform.position;
            var r = b.transform.rotation;
            var q = eulerToQuat(r[0], r[1], r[2]);
            msgs.push(encodeMessage('/VMC/Ext/Bone/Pos', [b.name, p[0], p[1], p[2], q[0], q[1], q[2], q[3]]));
        });
        // Blendshape dari morph node avatar (jika ada)
        var blends = [];
        eng.scene.list().forEach(function (n) {
            if (!n.morph || !n.morph.names) return;
            n.morph.names.forEach(function (nm, i) {
                var w = n.morph.weights[i];
                if (w !== undefined) blends.push([nm, w]);
            });
        });
        if (blends.length) {
            blends.slice(0, 64).forEach(function (b) {
                msgs.push(encodeMessage('/VMC/Ext/Blend/Val', [b[0], b[1]]));
            });
            msgs.push(encodeMessage('/VMC/Ext/Blend/Apply', []));
        }
        return encodeBundle(msgs);
    };

    Sender.prototype.tick = function () {
        if (!this.running) return false;
        var bytes = this.buildPose();
        if (!bytes) return false;
        return this.sendRaw(bytes);
    };

    function eulerToQuat(x, y, z) {
        var rx = (x || 0) * Math.PI / 180 / 2;
        var ry = (y || 0) * Math.PI / 180 / 2;
        var rz = (z || 0) * Math.PI / 180 / 2;
        var cx = Math.cos(rx), sx = Math.sin(rx);
        var cy = Math.cos(ry), sy = Math.sin(ry);
        var cz = Math.cos(rz), sz = Math.sin(rz);
        // YXZ order, sama dengan PlayCanvas setEulerAngles default.
        var qx = sx * cy * cz + cx * sy * sz;
        var qy = cx * sy * cz - sx * cy * sz;
        var qz = cx * cy * sz - sx * sy * cz;
        var qw = cx * cy * cz + sx * sy * sz;
        var len = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw) || 1;
        return [qx / len, qy / len, qz / len, qw / len];
    }

    var api = {
        encodeMessage: encodeMessage,
        encodeBundle: encodeBundle,
        eulerToQuat: eulerToQuat,
        toBase64: toBase64,
        Sender: Sender,
        create: function (opts) { return new Sender(opts); }
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfVmc = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
