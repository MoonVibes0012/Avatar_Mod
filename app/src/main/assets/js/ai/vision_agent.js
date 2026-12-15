/* ===== VTuber Forge — js/ai/vision_agent.js =====
 * FORCED VISION v2 — memberi model teks GGUF "mata" yang jujur.
 *
 * Model teks (Qwen/Gemma/Llama tanpa proyektor visual) tidak bisa melihat
 * piksel. Jadi modul ini mengubah frame menjadi DESKRIPSI TERUKUR yang padat
 * informasi, lalu menyuntikkannya ke prompt sebagai blok `[GAMBAR: …]`.
 *
 * Isi deskripsi (semua dihitung dari ImageData, tanpa jaringan):
 *   - resolusi & rasio aspek
 *   - kecerahan, kontras, saturasi, ketajaman (Laplacian variance)
 *   - histogram luma 32 bin (ringkas jadi 8 bin untuk prompt)
 *   - 5 warna dominan (hex + nama + porsi)
 *   - grid 3×3 rata-rata warna (komposisi: atas/bawah, kiri/kanan)
 *   - kepadatan tepi (deteksi blur/kamera tertutup)
 *   - kandidat wilayah wajah (heuristic warna kulit di tengah frame)
 *   - OCR opsional lewat hook Tesseract.js bila tersedia
 *
 * Mode:
 *   native  → model punya proyektor visual; kirim gambar apa adanya
 *   forced  → model teks; kirim blok [GAMBAR: …]
 *   auto    → pilih berdasarkan metadata model (default)
 *
 * Fungsi murni (kecuali capture/ocr/run) sehingga bisa diuji di Node.
 */
(function (g) {
    'use strict';

    // ------------------------------------------------------------- utilitas

    function clamp01(v) { return Math.max(0, Math.min(1, v)); }
    function hex2(n) { var s = Math.round(Math.max(0, Math.min(255, n))).toString(16); return s.length < 2 ? '0' + s : s; }
    function toHex(r, gg, b) { return '#' + hex2(r) + hex2(gg) + hex2(b); }

    // Nama warna dasar (Indonesia + istilah umum). Dipilih yang terdekat di RGB.
    var COLOR_NAMES = [
        { n: 'hitam', r: 0, g: 0, b: 0 }, { n: 'abu gelap', r: 60, g: 60, b: 60 },
        { n: 'abu', r: 128, g: 128, b: 128 }, { n: 'abu terang', r: 192, g: 192, b: 192 },
        { n: 'putih', r: 255, g: 255, b: 255 }, { n: 'merah', r: 220, g: 30, b: 30 },
        { n: 'merah muda', r: 240, g: 150, b: 180 }, { n: 'oranye', r: 240, g: 130, b: 20 },
        { n: 'kuning', r: 245, g: 220, b: 40 }, { n: 'hijau limau', r: 160, g: 230, b: 60 },
        { n: 'hijau', r: 40, g: 170, b: 60 }, { n: 'hijau toska', r: 20, g: 180, b: 160 },
        { n: 'sian', r: 20, g: 200, b: 230 }, { n: 'biru', r: 40, g: 90, b: 220 },
        { n: 'biru langit', r: 130, g: 190, b: 245 }, { n: 'biru dongker', r: 25, g: 35, b: 90 },
        { n: 'ungu', r: 140, g: 60, b: 200 }, { n: 'lavender', r: 190, g: 160, b: 230 },
        { n: 'magenta', r: 220, g: 40, b: 160 }, { n: 'cokelat', r: 130, g: 80, b: 40 },
        { n: 'krem', r: 240, g: 225, b: 200 }, { n: 'kulit', r: 232, g: 190, b: 160 },
        { n: 'emas', r: 210, g: 175, b: 70 }, { n: 'perak', r: 200, g: 205, b: 210 }
    ];

    /** Nama terdekat untuk sebuah warna RGB. */
    function colorName(r, gg, b) {
        var best = null, bestD = Infinity;
        for (var i = 0; i < COLOR_NAMES.length; i++) {
            var c = COLOR_NAMES[i];
            var d = (c.r - r) * (c.r - r) + (c.g - gg) * (c.g - gg) + (c.b - b) * (c.b - b);
            if (d < bestD) { bestD = d; best = c; }
        }
        return best ? best.n : 'tidak dikenal';
    }

    // ------------------------------------------------------------- analisis

    /**
     * Analisis ImageData (RGBA) atau Uint8ClampedArray.
     * @param {ImageData|Uint8ClampedArray} imageData
     * @returns {object} metrik + warna dominan + grid 3×3
     */
    function analyze(imageData) {
        var data = imageData && imageData.data ? imageData.data : imageData;
        if (!data || !data.length) throw new Error('ImageData kosong');
        if (data.length % 4 !== 0) throw new Error('Panjang data bukan kelipatan 4 (bukan RGBA)');

        var w = (imageData && imageData.width) || 64;
        var h = (imageData && imageData.height) || Math.round(data.length / 4 / w);
        var n = data.length / 4;

        var sum = 0, sumSq = 0, sumSat = 0;
        var rs = 0, gs = 0, bs = 0;
        var luma = new Array(32).fill(0);
        // kuantisasi 4 bit per kanal → maksimal 4096 bin; pakai Map agar hemat
        var buckets = Object.create(null);
        // grid 3×3 akumulator
        var grid = [];
        for (var q = 0; q < 9; q++) grid.push({ r: 0, g: 0, b: 0, n: 0 });

        var idx = 0;
        for (var i = 0; i < data.length; i += 4, idx++) {
            var r = data[i], gg = data[i + 1], b = data[i + 2];
            var y = (0.299 * r + 0.587 * gg + 0.114 * b) / 255;
            sum += y; sumSq += y * y;
            rs += r; gs += gg; bs += b;
            luma[Math.min(31, Math.floor(y * 32))]++;

            var max = Math.max(r, gg, b), min = Math.min(r, gg, b);
            sumSat += max === 0 ? 0 : (max - min) / max;

            var key = ((r >> 4) << 8) | ((gg >> 4) << 4) | (b >> 4);
            var bk = buckets[key];
            if (bk) { bk.r += r; bk.g += gg; bk.b += b; bk.n++; }
            else buckets[key] = { r: r, g: gg, b: b, n: 1 };

            var px = idx % w, py = Math.floor(idx / w);
            var gi = Math.min(2, Math.floor((py / Math.max(1, h)) * 3)) * 3 + Math.min(2, Math.floor((px / Math.max(1, w)) * 3));
            grid[gi].r += r; grid[gi].g += gg; grid[gi].b += b; grid[gi].n++;
        }

        var mean = sum / n;
        var variance = Math.max(0, sumSq / n - mean * mean);

        // --- warna dominan: ambil 5 bucket terbesar, gabungkan yang berdekatan
        var list = Object.keys(buckets).map(function (k) {
            var v = buckets[k];
            return { r: Math.round(v.r / v.n), g: Math.round(v.g / v.n), b: Math.round(v.b / v.n), n: v.n };
        }).sort(function (a, b2) { return b2.n - a.n; });

        var dominan = [];
        for (var d = 0; d < list.length && dominan.length < 5; d++) {
            var c = list[d];
            var dup = dominan.some(function (o) {
                return Math.abs(o.r - c.r) < 26 && Math.abs(o.g - c.g) < 26 && Math.abs(o.b - c.b) < 26;
            });
            if (dup) continue;
            dominan.push({
                r: c.r, g: c.g, b: c.b,
                hex: toHex(c.r, c.g, c.b),
                name: colorName(c.r, c.g, c.b),
                share: Math.round((c.n / n) * 1000) / 1000
            });
        }

        // --- ketajaman: variansi Laplacian (ambang blur adaptif)
        var lap = 0, lapN = 0;
        for (var py2 = 1; py2 < h - 1; py2++) {
            for (var px2 = 1; px2 < w - 1; px2++) {
                var o1 = (py2 * w + px2) * 4;
                var up = ((py2 - 1) * w + px2) * 4, dn = ((py2 + 1) * w + px2) * 4;
                var lf = ((py2 * w + px2 - 1)) * 4, rt = ((py2 * w + px2 + 1)) * 4;
                var yc = 0.299 * data[o1] + 0.587 * data[o1 + 1] + 0.114 * data[o1 + 2];
                var yu = 0.299 * data[up] + 0.587 * data[up + 1] + 0.114 * data[up + 2];
                var yd = 0.299 * data[dn] + 0.587 * data[dn + 1] + 0.114 * data[dn + 2];
                var yl = 0.299 * data[lf] + 0.587 * data[lf + 1] + 0.114 * data[lf + 2];
                var yr = 0.299 * data[rt] + 0.587 * data[rt + 1] + 0.114 * data[rt + 2];
                var v = (yu + yd + yl + yr - 4 * yc);
                lap += v * v; lapN++;
            }
        }
        var sharpness = lapN ? lap / lapN : 0;

        // --- kepadatan tepi (horizontal, sadar baris)
        var edges = 0, edgeN = 0;
        for (var yy = 0; yy < h; yy++) {
            for (var xx = 1; xx < w; xx++) {
                var a = (yy * w + xx) * 4, b2 = (yy * w + xx - 1) * 4;
                var ya = 0.299 * data[a] + 0.587 * data[a + 1] + 0.114 * data[a + 2];
                var yb = 0.299 * data[b2] + 0.587 * data[b2 + 1] + 0.114 * data[b2 + 2];
                if (Math.abs(ya - yb) > 18) edges++;
                edgeN++;
            }
        }

        // --- kandidat wajah: piksel warna kulit di sepertiga tengah
        var skin = 0, centerPx = 0;
        for (var sy = Math.floor(h / 3); sy < Math.floor((h * 2) / 3); sy++) {
            for (var sx = Math.floor(w / 3); sx < Math.floor((w * 2) / 3); sx++) {
                var si = (sy * w + sx) * 4;
                var sr = data[si], sg = data[si + 1], sb = data[si + 2];
                centerPx++;
                if (sr > 95 && sg > 40 && sb > 20 && sr > sg && sg > sb * 0.8 && (sr - sb) > 15 && (sr - sb) < 120) skin++;
            }
        }

        var gridColors = grid.map(function (cell) {
            if (!cell.n) return { hex: '#000000', name: 'hitam', r: 0, g: 0, b: 0 };
            var rr = Math.round(cell.r / cell.n), gg2 = Math.round(cell.g / cell.n), bb = Math.round(cell.b / cell.n);
            return { hex: toHex(rr, gg2, bb), name: colorName(rr, gg2, bb), r: rr, g: gg2, b: bb };
        });

        var hist8 = new Array(8).fill(0);
        for (var hb = 0; hb < 32; hb++) hist8[Math.floor(hb / 4)] += luma[hb] / n;
        hist8 = hist8.map(function (v) { return Math.round(v * 1000) / 1000; });

        return {
            width: w,
            height: h,
            aspect: Math.round((w / h) * 100) / 100,
            brightness: Math.round(mean * 1000) / 1000,
            contrast: Math.round(Math.sqrt(variance) * 1000) / 1000,
            saturation: Math.round((sumSat / n) * 1000) / 1000,
            sharpness: Math.round(sharpness * 10) / 10,
            edgeDensity: Math.round((edges / Math.max(1, edgeN)) * 1000) / 1000,
            histogram8: hist8,
            dominant: dominan,
            grid3x3: gridColors,
            skinRatio: Math.round((skin / Math.max(1, centerPx)) * 1000) / 1000,
            tone: mean < 0.22 ? 'gelap' : mean > 0.85 ? 'terlalu terang' : 'normal',
            averageColor: [Math.round(rs / n), Math.round(gs / n), Math.round(bs / n)]
        };
    }

    /** Ambil frame dari <video>/<canvas>/<img> ke kanvas kecil. */
    function capture(source, w, h) {
        w = w || 64; h = h || 48;
        if (typeof document === 'undefined') throw new Error('canvas tidak tersedia di lingkungan ini');
        var canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        try {
            ctx.drawImage(source, 0, 0, w, h);
            return ctx.getImageData(0, 0, w, h);
        } catch (e) {
            // Kanvas "terkontaminasi" sumber lintas-asal tidak boleh membuat app putih.
            throw new Error('frame tidak bisa dibaca (kanvas terkontaminasi/CORS): ' + (e.message || e));
        }
    }

    /** Daftar warna dominan siap pakai (untuk material.set). */
    function extractColors(features, limit) {
        if (!features || !features.dominant) return [];
        return features.dominant.slice(0, limit || 5).map(function (c) {
            return { hex: c.hex, name: c.name, share: c.share, rgb: [c.r, c.g, c.b] };
        });
    }

    /** Bandingkan dua frame, kembalikan perbedaan yang bisa dibaca model. */
    function compare(a, b) {
        if (!a || !b) return { changed: false, notes: ['frame tidak lengkap'] };
        var notes = [];
        var db = Math.abs(a.brightness - b.brightness);
        var dc = Math.abs(a.contrast - b.contrast);
        var ds = Math.abs((a.sharpness || 0) - (b.sharpness || 0));
        if (db > 0.08) notes.push('kecerahan berubah ' + (b.brightness > a.brightness ? 'naik' : 'turun') + ' (' + Math.round(db * 100) + '%)');
        if (dc > 0.06) notes.push('kontras ' + (b.contrast > a.contrast ? 'naik' : 'turun'));
        if (ds > 30) notes.push('ketajaman ' + (b.sharpness > a.sharpness ? 'naik' : 'turun'));
        var ca = a.averageColor || [0, 0, 0], cb = b.averageColor || [0, 0, 0];
        var delta = Math.abs(ca[0] - cb[0]) + Math.abs(ca[1] - cb[1]) + Math.abs(ca[2] - cb[2]);
        if (delta > 60) notes.push('warna rata-rata bergeser ke ' + colorName(cb[0], cb[1], cb[2]));
        return { changed: notes.length > 0, notes: notes.length ? notes : ['tampilan hampir sama'] };
    }

    /** Blok [GAMBAR: …] — inti "forced vision". */
    function describe(features, face) {
        if (!features) return '[GAMBAR: tidak ada frame]';
        var p = [];
        p.push(features.width + 'x' + features.height + ' (' + features.aspect + ':1)');
        p.push('cahaya ' + features.tone + ', kecerahan ' + features.brightness + ', kontras ' + features.contrast + ', saturasi ' + (features.saturation || 0));
        if (features.sharpness !== undefined) p.push('ketajaman ' + features.sharpness);
        var dom = extractColors(features, 5).map(function (c) {
            return c.hex + ' ' + c.name + ' ' + Math.round(c.share * 100) + '%';
        }).join(', ');
        if (dom) p.push('warna dominan: ' + dom);
        if (features.grid3x3) {
            var gm = features.grid3x3.map(function (c) { return c.name; });
            p.push('grid 3x3 (atas→bawah): ' + gm.join('/'));
        }
        if (features.edgeDensity !== undefined) {
            p.push('kepadatan tepi ' + features.edgeDensity +
                (features.edgeDensity < 0.02 ? ' (sangat buram/kamera tertutup)' :
                    features.edgeDensity > 0.25 ? ' (sangat detail/berisik)' : ''));
        }
        if (features.skinRatio > 0.25) p.push('kandidat wajah di tengah frame (' + Math.round(features.skinRatio * 100) + '% piksel warna kulit)');
        if (features.ocrText) p.push('teks terbaca: "' + String(features.ocrText).slice(0, 160) + '"');
        if (face) {
            if (face.visible === false) p.push('Wajah tidak terdeteksi (pelacakan wajah nonaktif)');
            else if (face.confidence !== undefined) p.push('pelacakan wajah: terdeteksi ' + Math.round(face.confidence * 100) + '%');
            if (face.blur !== undefined && face.blur < 0.2) p.push('pose ditahan karena frame buram');
        }
        return '[GAMBAR: ' + p.join('; ') + ']';
    }

    /** Prompt final untuk model teks. */
    function buildPrompt(question, features, face, skillsBlock) {
        var lines = [];
        lines.push('Kamu adalah Vision Agent di VTuber Forge (offline, tanpa jaringan).');
        lines.push('Kamu TIDAK menerima piksel. Kamu menerima metrik frame yang diukur langsung dari kanvas.');
        lines.push('Pencahayaan & warna (diukur otomatis):');
        lines.push(describe(features, face));
        lines.push('');
        lines.push('Pertanyaan pengguna: ' + (question || 'Apa yang bisa diperbaiki dari tampilan saya?'));
        lines.push('');
        lines.push('Balas HANYA JSON: {"reply":"jawaban singkat","skill":"id skill atau null","args":{}}');
        if (skillsBlock) lines.push(skillsBlock);
        return lines.join('\n');
    }

    /** Parse balasan model dengan toleransi. */
    function parseReply(text) {
        if (!text) return { reply: '', skill: null, args: {} };
        var raw = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
        var start = raw.indexOf('{');
        var end = raw.lastIndexOf('}');
        if (start !== -1 && end > start) {
            try {
                var obj = JSON.parse(raw.slice(start, end + 1));
                return {
                    reply: String(obj.reply || obj.text || '').trim(),
                    skill: obj.skill && obj.skill !== 'null' ? String(obj.skill) : null,
                    args: obj.args && typeof obj.args === 'object' ? obj.args : {}
                };
            } catch (e) { /* jatuh ke teks biasa */ }
        }
        return { reply: raw.slice(0, 500), skill: null, args: {} };
    }

    /** Tentukan mode vision dari informasi model. */
    function resolveMode(requested, modelInfo) {
        var req = String(requested || 'auto').toLowerCase();
        var info = modelInfo || {};
        var hasVision = !!(info.hasVision || info.mmproj || /vl|vision|llava|multimodal/i.test(String(info.arch || info.name || '')));
        if (req === 'native') return hasVision ? 'native' : 'forced';
        if (req === 'forced') return 'forced';
        return hasVision ? 'native' : 'forced';
    }

    /**
     * OCR opsional. Tidak ada dependensi keras: kalau Tesseract.js tidak
     * dimuat, kembalikan status jujur (bukan error fatal).
     */
    async function ocr(imageData, opts) {
        var o = opts || {};
        var T = o.tesseract || (typeof g !== 'undefined' ? g.Tesseract : null);
        if (!T || typeof T.recognize !== 'function') {
            return { ok: false, text: '', reason: 'Tesseract.js tidak tersedia (opsional)' };
        }
        try {
            var res = await T.recognize(imageData, o.lang || 'eng');
            return { ok: true, text: String((res && res.data && res.data.text) || '').trim() };
        } catch (e) {
            return { ok: false, text: '', reason: String(e && e.message || e) };
        }
    }

    /**
     * Satu siklus agen.
     * ctx: { llm:{generate}, skills, callTool, face, mode, imageData, modelInfo }
     */
    async function run(question, features, ctx) {
        ctx = ctx || {};
        var face = ctx.face || null;
        var mode = resolveMode(ctx.mode, ctx.modelInfo);
        var answer = { prompt: '', reply: '', skill: null, args: {}, applied: false, error: null, mode: mode };

        if (mode === 'native') {
            // Model multimodal: serahkan gambar ke lapisan yang mendukungnya.
            if (typeof ctx.nativeVision === 'function') {
                try {
                    var nv = await ctx.nativeVision({ image: ctx.imageData, question: question });
                    answer.reply = String((nv && nv.reply) || '');
                    answer.skill = (nv && nv.skill) || null;
                    answer.args = (nv && nv.args) || {};
                    return answer;
                } catch (e) {
                    answer.error = 'vision native gagal: ' + (e.message || e);
                    mode = 'forced'; // jatuh ke forced, jangan gagal total
                    answer.mode = 'forced';
                }
            } else {
                mode = 'forced';
                answer.mode = 'forced';
            }
        }

        var skillsBlock = ctx.skills && ctx.skills.promptBlock ? ctx.skills.promptBlock(18) : '';
        answer.prompt = buildPrompt(question, features, face, skillsBlock);

        if (!ctx.llm || typeof ctx.llm.generate !== 'function') {
            answer.reply = describe(features, face);
            answer.error = 'LLM tidak tersedia; hanya metrik yang dilaporkan.';
            return answer;
        }
        try {
            var text = await ctx.llm.generate(answer.prompt);
            var parsed = parseReply(text);
            answer.reply = parsed.reply;
            answer.skill = parsed.skill;
            answer.args = parsed.args;
            if (parsed.skill && ctx.callTool) {
                var res = await ctx.callTool(parsed.skill, parsed.args);
                answer.applied = !(res && res.isError);
                if (res && res.isError && res.content && res.content[0]) answer.error = res.content[0].text;
            }
        } catch (e) {
            answer.error = String(e && e.message || e);
        }
        return answer;
    }

    var api = {
        analyze: analyze,
        capture: capture,
        describe: describe,
        buildPrompt: buildPrompt,
        parseReply: parseReply,
        extractColors: extractColors,
        compare: compare,
        colorName: colorName,
        resolveMode: resolveMode,
        ocr: ocr,
        run: run,
        COLOR_NAMES: COLOR_NAMES
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else g.VtfVision = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
