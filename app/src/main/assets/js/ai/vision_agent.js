/* ===== VTuber Forge — js/ai/vision_agent.js =====
 * Vision Agent: memberi LLM "mata" dari frame kamera/kanvas.
 *
 * Batasan nyata: model teks GGUF (Qwen/Llama) TIDAK punya proyektor visual,
 * jadi kita tidak mengirim piksel ke model. Yang dikirim adalah deskripsi
 * terukur dari frame:
 *   - kecerahan & kontras (apakah pencahayaan cukup untuk tracking?)
 *   - warna dominan (apakah background terlalu mirip kulit?)
 *   - kepadatan tepi (apakah frame buram / kamera tertutup?)
 *   - kotak wajah + skor blur dari FaceTracking
 *
 * Dengan itu model bisa menjawab pertanyaan seperti "kenapa tracking saya
 * gelagapan?" atau memicu aksi ("nyalakan lampu panggung", "ganti background")
 * lewat registry skill. Ini jujur: bukan multimodal penuh, tapi agen yang
 * memakai sinyal visual yang benar-benar tersedia di perangkat.
 */
(function (g) {
    'use strict';

    function clamp01(v) { return Math.max(0, Math.min(1, v)); }

    /**
     * Analisis ImageData (RGBA). Ukuran kecil (64x48) cukup dan murah.
     * Mengembalikan metrik 0..1 + warna dominan.
     */
    function analyze(imageData) {
        var data = imageData && imageData.data ? imageData.data : imageData;
        if (!data || !data.length) throw new Error('ImageData kosong');
        var n = data.length / 4;
        var sum = 0, sumSq = 0;
        var bins = new Array(16).fill(0);
        var rs = 0, gs = 0, bs = 0;

        for (var i = 0; i < data.length; i += 4) {
            var r = data[i], gg = data[i + 1], b = data[i + 2];
            var y = (0.299 * r + 0.587 * gg + 0.114 * b) / 255;
            sum += y;
            sumSq += y * y;
            rs += r; gs += gg; bs += b;
            // histogram hue kasar (16 bin) untuk warna dominan
            var max = Math.max(r, gg, b), min = Math.min(r, gg, b);
            var hue = 0;
            if (max !== min) {
                if (max === r) hue = ((gg - b) / (max - min)) % 6;
                else if (max === gg) hue = (b - r) / (max - min) + 2;
                else hue = (r - gg) / (max - min) + 4;
                hue = (hue * 60 + 360) % 360;
            }
            bins[Math.min(15, Math.floor(hue / 22.5))]++;
        }

        var mean = sum / n;
        var variance = Math.max(0, sumSq / n - mean * mean);
        var dominantBin = bins.indexOf(Math.max.apply(null, bins));

        // Kepadatan tepi: selisih luminans tetangga horizontal.
        var w = imageData.width || 64;
        var edges = 0, samples = 0;
        for (var p = 4; p < data.length - 4; p += 4) {
            var y1 = 0.299 * data[p - 4] + 0.587 * data[p - 3] + 0.114 * data[p - 2];
            var y2 = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
            if (Math.abs(y1 - y2) > 18) edges++;
            samples++;
        }

        return {
            width: w,
            height: imageData.height || Math.round(n / w),
            brightness: Math.round(mean * 1000) / 1000,
            contrast: Math.round(Math.sqrt(variance) * 1000) / 1000,
            edgeDensity: Math.round((edges / Math.max(1, samples)) * 1000) / 1000,
            dominantBin: dominantBin,
            averageColor: [Math.round(rs / n), Math.round(gs / n), Math.round(bs / n)],
            tone: mean < 0.22 ? 'gelap' : mean > 0.85 ? 'terlalu terang' : 'normal',
        };
    }

    /** Ambil frame dari <video>/<canvas> ke kanvas kecil, kembalikan ImageData. */
    function capture(source, w, h) {
        w = w || 64; h = h || 48;
        var canvas = (typeof document !== 'undefined') ? document.createElement('canvas') : null;
        if (!canvas) throw new Error('canvas tidak tersedia');
        canvas.width = w; canvas.height = h;
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(source, 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h);
    }

    /** Ringkas metrik jadi kalimat bahasa Indonesia untuk prompt. */
    function describe(features, face) {
        if (!features) return 'Tidak ada frame.';
        var parts = [];
        parts.push('Pencahayaan ' + features.tone + ' (kecerahan ' + features.brightness + ', kontras ' + features.contrast + ').');
        if (features.edgeDensity < 0.02) parts.push('Frame sangat buram atau kamera tertutup.');
        else if (features.edgeDensity > 0.25) parts.push('Frame sangat detail/berisik.');
        if (features.averageColor[1] > features.averageColor[0] * 1.25) parts.push('Warna dominan kehijauan (mungkin background taman/layar hijau).');
        if (face) {
            if (face.visible === false) parts.push('Wajah tidak terdeteksi.');
            else if (face.confidence !== undefined) {
                parts.push('Wajah terdeteksi (keyakinan ' + Math.round(face.confidence * 100) + '%).');
            }
            if (face.blur !== undefined && face.blur < 0.2) parts.push('Wajah buram; pose ditahan.');
        }
        return parts.join(' ');
    }

    /**
     * Prompt untuk LLM. Instruksi ketat supaya model kecil membalas JSON,
     * bukan esai — pola yang sama dipakai llm_skills.promptBlock().
     */
    function buildPrompt(question, features, face, skillsBlock) {
        var lines = [];
        lines.push('Kamu adalah Vision Agent di VTuber Forge (offline).');
        lines.push('Kamu tidak melihat gambar, hanya metrik berikut:');
        lines.push(describe(features, face));
        lines.push('');
        lines.push('Pertanyaan pengguna: ' + (question || 'Apa yang bisa diperbaiki dari tampilan saya?'));
        lines.push('');
        lines.push('Balas HANYA JSON: {"reply":"jawaban singkat","skill":"id skill atau null","args":{}}');
        if (skillsBlock) lines.push(skillsBlock);
        return lines.join('\n');
    }

    /** Parse balasan model dengan toleransi (code fence, teks pembuka). */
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
                    args: obj.args && typeof obj.args === 'object' ? obj.args : {},
                };
            } catch (e) { /* jatuh ke teks biasa */ }
        }
        return { reply: raw.slice(0, 500), skill: null, args: {} };
    }

    /**
     * Jalankan satu siklus agen.
     * ctx: { llm: {generate(prompt)->Promise<string>}, skills, callTool, face }
     */
    async function run(question, features, ctx) {
        ctx = ctx || {};
        var face = ctx.face || null;
        var skillsBlock = ctx.skills && ctx.skills.promptBlock ? ctx.skills.promptBlock(18) : '';
        var prompt = buildPrompt(question, features, face, skillsBlock);

        var answer = { prompt: prompt, reply: '', skill: null, args: {}, applied: false, error: null };
        if (!ctx.llm || typeof ctx.llm.generate !== 'function') {
            answer.reply = describe(features, face);
            answer.error = 'LLM tidak tersedia; hanya metrik yang dilaporkan.';
            return answer;
        }
        try {
            var text = await ctx.llm.generate(prompt);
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
            answer.error = String(e.message || e);
        }
        return answer;
    }

    var api = { analyze: analyze, capture: capture, describe: describe, buildPrompt: buildPrompt, parseReply: parseReply, run: run };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else g.VtfVision = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
