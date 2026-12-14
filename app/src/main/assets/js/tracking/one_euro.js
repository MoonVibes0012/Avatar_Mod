/* ===== VTuber Forge — js/tracking/one_euro.js =====
 * Filter One Euro + pengukur blur adaptif untuk face tracking.
 *
 * Masalah yang diselesaikan:
 *   1. Smoothing tetap (lerp 0.25) selalu membuat latensi saat kepala bergerak
 *      cepat, tetapi tetap bergetar saat diam. One Euro menyesuaikan cut-off
 *      dengan kecepatan: diam → sangat halus, cepat → responsif.
 *   2. Webcam murah menghasilkan frame blur saat bergerak. Dulu landmark blur
 *      tetap dipakai, sehingga avatar "mengebat" tanpa arah. Sekarang blur
 *      diukur dari varians gradien frame kecil; bila blur tinggi, pose terakhir
 *      DITAHAN (hold-last) dan filter diberi bobot rendah.
 *
 * API:  VtfOneEuro.createFilter({minCutoff, beta, dCutoff})
 *       VtfOneEuro.createHeadFilter()
 *       VtfOneEuro.blurScore(videoOrCanvas) -> 0..1  (1 = tajam)
 *       VtfOneEuro.Vec3Filter
 *
 * Semua fungsi murni JS dan bisa diuji di Node (tanpa DOM), kecuali blurScore.
 */
(function (g) {
    'use strict';

    function lowpassAlpha(cutoff, dt) {
        var tau = 1 / (2 * Math.PI * Math.max(0.0001, cutoff));
        return 1 / (1 + tau / Math.max(1e-6, dt));
    }

    function OneEuro(opts) {
        opts = opts || {};
        this.minCutoff = opts.minCutoff === undefined ? 1.2 : opts.minCutoff;
        this.beta = opts.beta === undefined ? 0.035 : opts.beta;
        this.dCutoff = opts.dCutoff === undefined ? 1.0 : opts.dCutoff;
        this.x = null;
        this.dx = 0;
        this.t = null;
        this.value = null;
    }

    /**
     * @param {number} x nilai baru
     * @param {number} t waktu (detik)
     * @param {number} confidence 0..1 — menurunkan beta saat frame tidak stabil
     */
    OneEuro.prototype.filter = function (x, t, confidence) {
        if (!isFinite(x)) return this.value === null ? 0 : this.value;
        var conf = confidence === undefined ? 1 : Math.max(0, Math.min(1, confidence));
        if (this.t === null) {
            this.t = t;
            this.x = x;
            this.value = x;
            return x;
        }
        var dt = Math.max(1e-4, t - this.t);
        this.t = t;
        var dx = (x - this.x) / dt;
        var aD = lowpassAlpha(this.dCutoff, dt);
        this.dx = this.dx + aD * (dx - this.dx);
        var cutoff = this.minCutoff + this.beta * Math.abs(this.dx) * (0.35 + 0.65 * conf);
        var a = lowpassAlpha(cutoff, dt);
        this.value = this.x + a * (x - this.x);
        this.x = this.value;
        return this.value;
    };

    OneEuro.prototype.reset = function (v) {
        this.t = null;
        this.x = v === undefined ? null : v;
        this.dx = 0;
        this.value = v === undefined ? null : v;
    };

    /** Filter 3 sumbu + hold-last saat confidence sangat rendah. */
    function Vec3Filter(opts) {
        opts = opts || {};
        this.filters = [new OneEuro(opts), new OneEuro(opts), new OneEuro(opts)];
        this.last = [0, 0, 0];
        this.holdThreshold = opts.holdThreshold === undefined ? 0.15 : opts.holdThreshold;
        this.held = 0;
        this.confidence = 1;
    }

    Vec3Filter.prototype.filter = function (v, t, confidence) {
        var conf = confidence === undefined ? 1 : Math.max(0, Math.min(1, confidence));
        this.confidence = conf;
        if (conf < this.holdThreshold) {
            // Frame blur / wajah hilang: tahan pose terakhir, jangan reset ke 0.
            this.held++;
            return this.last.slice();
        }
        var out = [
            this.filters[0].filter(v[0], t, conf),
            this.filters[1].filter(v[1], t, conf),
            this.filters[2].filter(v[2], t, conf)
        ];
        this.last = out;
        return out;
    };

    Vec3Filter.prototype.reset = function () {
        this.filters.forEach(function (f) { f.reset(); });
        this.last = [0, 0, 0];
        this.held = 0;
        this.confidence = 1;
    };

    function createHeadFilter() {
        return new Vec3Filter({ minCutoff: 0.9, beta: 0.06, dCutoff: 1.0, holdThreshold: 0.18 });
    }

    function createHandFilter() {
        return new Vec3Filter({ minCutoff: 1.6, beta: 0.12, dCutoff: 1.2, holdThreshold: 0.1 });
    }

    // ------------------------------------------------------------- blur score

    var _probe = null;

    /**
     * Skor ketajaman 0..1 dari frame video.
     * Memakai varians Laplacian pada kotak 32x24 piksel (sangat murah, <0.2 ms).
     * Tidak memakai getImageData penuh sehingga aman untuk 60fps di HP kelas
     * menengah. Mengembalikan null bila video belum siap.
     */
    function blurScore(video) {
        if (!video || !video.videoWidth || !video.videoHeight) return null;
        var doc = g.document;
        if (!doc) return null;
        try {
            if (!_probe) {
                _probe = doc.createElement('canvas');
                _probe.width = 32;
                _probe.height = 24;
                _probe.__ctx = _probe.getContext('2d', { willReadFrequently: true });
            }
            var ctx = _probe.__ctx;
            if (!ctx) return null;
            ctx.drawImage(video, 0, 0, 32, 24);
            var data = ctx.getImageData(0, 0, 32, 24).data;
            var gray = new Float32Array(32 * 24);
            for (var i = 0, p = 0; i < data.length; i += 4, p++) {
                gray[p] = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255;
            }
            var sum = 0, sum2 = 0, n = 0;
            for (var y = 1; y < 23; y++) {
                for (var x = 1; x < 31; x++) {
                    var c = gray[y * 32 + x];
                    var lap = 4 * c - gray[(y - 1) * 32 + x] - gray[(y + 1) * 32 + x] - gray[y * 32 + x - 1] - gray[y * 32 + x + 1];
                    sum += lap;
                    sum2 += lap * lap;
                    n++;
                }
            }
            if (!n) return null;
            var mean = sum / n;
            var variance = sum2 / n - mean * mean;
            // Kalibrasi empiris: <0.0008 blur berat, >0.006 tajam.
            var score = (variance - 0.0008) / (0.006 - 0.0008);
            return Math.max(0, Math.min(1, score));
        } catch (e) {
            return null;
        }
    }

    var api = {
        OneEuro: OneEuro,
        Vec3Filter: Vec3Filter,
        createFilter: function (o) { return new OneEuro(o); },
        createHeadFilter: createHeadFilter,
        createHandFilter: createHandFilter,
        blurScore: blurScore
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfOneEuro = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
