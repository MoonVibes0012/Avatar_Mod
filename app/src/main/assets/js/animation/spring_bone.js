/* ===== VTuber Forge — js/animation/spring_bone.js =====
 * Spring bone (rambut, ekor, aksesori) dengan integrasi Verlet.
 *
 * Kenapa Verlet, bukan spring-damper Euler:
 *   - Stabil pada dt besar (HP drop frame) tanpa ledakan.
 *   - Murah: 2 posisi + 1 vektor per bone, tanpa matriks.
 *   - Bisa diberi constraint panjang (bone tidak melar) cukup dengan
 *     menormalkan jarak — tidak perlu solver iteratif.
 *
 * Model: setiap node dalam rantai mengikuti posisi istirahatnya (rest) dengan
 * gaya tarik (stiffness) ke arah parent, gravitasi, dan angin. Hasilnya adalah
 * offset lokal yang ditulis ke node.position — bukan rotasi — sehingga aman
 * untuk rig sederhana dan tidak merusak transform lain.
 *
 * Tidak mencatat undo: gerakan rambut bukan aksi pengguna.
 */
(function (g) {
    'use strict';

    function v3(x, y, z) { return { x: x, y: y, z: z }; }
    function copy(v) { return v3(v.x, v.y, v.z); }
    function add(a, b) { return v3(a.x + b.x, a.y + b.y, a.z + b.z); }
    function sub(a, b) { return v3(a.x - b.x, a.y - b.y, a.z - b.z); }
    function mul(a, s) { return v3(a.x * s, a.y * s, a.z * s); }
    function len(a) { return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) || 0; }
    function norm(a) { var l = len(a) || 1; return mul(a, 1 / l); }

    /**
     * Satu rantai spring.
     * opts: { stiffness=0.45, damping=0.86, gravity=-9.8, wind=0,
     *         drag=0.02, maxStretch=1.15, iterations=1 }
     */
    function SpringChain(engine, nodeIds, opts) {
        this.engine = engine;
        this.opts = Object.assign(
            { stiffness: 0.45, damping: 0.86, gravity: -9.8, wind: 0, drag: 0.02, maxStretch: 1.15 },
            opts || {}
        );
        this.points = [];
        this.acc = 0;

        var self = this;
        nodeIds.forEach(function (id, i) {
            var node = engine.scene.get(id);
            if (!node) return;
            var rest = ((node.transform && node.transform.position) || [0, 0, 0]).slice();
            self.points.push({
                id: id,
                rest: v3(rest[0], rest[1], rest[2]),
                pos: v3(rest[0], rest[1], rest[2]),
                prev: v3(rest[0], rest[1], rest[2]),
                length: i === 0 ? 0 : 0.08, // diisi saat first update
                parent: i > 0 ? self.points[i - 1] : null,
            });
        });
        this._measure();
    }

    SpringChain.prototype._measure = function () {
        for (var i = 1; i < this.points.length; i++) {
            var d = len(sub(this.points[i].rest, this.points[i - 1].rest));
            this.points[i].length = d || 0.05;
        }
    };

    /** dt dalam detik; dipanggil dari loop render. */
    SpringChain.prototype.update = function (dt) {
        dt = Math.min(0.05, Math.max(0.001, Number(dt) || 0.016));
        var o = this.opts;
        var gforce = v3(o.wind, o.gravity, 0);

        for (var i = 1; i < this.points.length; i++) {
            var p = this.points[i];
            var vel = sub(p.pos, p.prev);
            vel = mul(vel, 1 - o.drag);

            // tarik ke rest (posisi diam) + gaya dunia
            var toRest = sub(p.rest, p.pos);
            var accel = add(mul(toRest, o.stiffness), gforce);
            var next = add(add(p.pos, mul(vel, o.damping)), mul(accel, dt * dt));

            p.prev = p.pos;
            p.pos = next;
        }

        // Constraint panjang: jaga jarak antar titik.
        for (var k = 0; k < this.points.length; k++) {
            var q = this.points[k];
            if (!q.parent) continue;
            var delta = sub(q.pos, q.parent.pos);
            var dist = len(delta) || 0.0001;
            var target = q.length * o.maxStretch;
            if (dist > target) {
                q.pos = add(q.parent.pos, mul(norm(delta), target));
            } else if (dist < q.length * 0.35) {
                q.pos = add(q.parent.pos, mul(norm(delta), q.length * 0.35));
            }
        }
        return this;
    };

    /** Tulis offset ke engine (silent, tanpa undo) lalu beri tahu adapter. */
    SpringChain.prototype.apply = function () {
        var scene = this.engine.scene;
        var self = this;
        scene.withSilent(function () {
            self.points.forEach(function (p) {
                if (!p.parent) return;
                var off = sub(p.pos, p.rest);
                var node = scene.get(p.id);
                if (!node) return;
                scene.update(p.id, {
                    position: [p.rest.x + off.x, p.rest.y + off.y, p.rest.z + off.z],
                });
            });
        });
        return this;
    };

    /** Kembalikan semua node ke posisi istirahat (mis. saat animasi dimatikan). */
    SpringChain.prototype.reset = function () {
        var scene = this.engine.scene;
        this.points.forEach(function (p) {
            p.pos = copy(p.rest);
            p.prev = copy(p.rest);
            if (p.parent) scene.update(p.id, { position: [p.rest.x, p.rest.y, p.rest.z] });
        });
        return this;
    };

    SpringChain.prototype.energy = function () {
        var total = 0;
        for (var i = 1; i < this.points.length; i++) {
            total += len(sub(this.points[i].pos, this.points[i].prev));
        }
        return total;
    };

    var api = { SpringChain: SpringChain, vec: { v3: v3, len: len, norm: norm } };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else {
        g.VtfSpring = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
