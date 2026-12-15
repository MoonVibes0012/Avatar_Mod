/* ===== VTuber Forge — js/ai/retry_policy.js =====
 * RETRY POLICY v1 — kebijakan percobaan ulang yang dikendalikan harness.
 *
 * Model kecil (0.1B–1B) gagal dengan pola yang bisa dikenali. Alih-alih
 * "coba lagi dan berdoa", modul ini:
 *
 *   1. classify()   — petakan kegagalan ke keluarga error yang konkret
 *   2. decide()     — pilih aksi: repair deterministik, retry dengan konteks,
 *                     eskalasi suhu, atau menyerah
 *   3. regenerationPrompt() — retry SELALU membawa error skema konkret +
 *                     keluaran sebelumnya; konteks tidak pernah dibersihkan
 *   4. confidence() — skor keyakinan keluaran (dipakai untuk eskalasi cepat)
 *   5. rankTools()  — urutkan kandidat tool saat model menyebut nama samar
 *   6. run()        — loop percobaan dengan backoff, batas per-tier, dan
 *                     hook deterministik tanpa re-prompt
 *
 * Aturan penting:
 *   - Repair yang bisa ditentukan secara mekanis TIDAK memanggil model lagi.
 *   - Retry yang perlu "melihat apa yang ia tulis" membawa teks lamanya.
 *   - Jumlah retry, backoff, dan eskalasi diatur harness, bukan model.
 *
 * Semua fungsi murni kecuali run() (async, memakai `sleep` yang bisa di-inject).
 */
(function (g) {
    'use strict';

    // ------------------------------------------------------------ keluarga

    /**
     * Keluarga error → kebijakan. `repairFirst` berarti: coba perbaikan
     * deterministik sebelum memanggil model lagi.
     */
    var FAMILIES = {
        json_syntax: { family: 'format', repairFirst: true, retryable: true, bumpPenalty: 0.05 },
        truncated: { family: 'format', repairFirst: true, retryable: true, bumpPenalty: 0.1, raiseMaxTokens: true },
        missing_value: { family: 'format', repairFirst: true, retryable: true, bumpPenalty: 0.05 },
        missing_field: { family: 'schema', repairFirst: false, retryable: true, bumpPenalty: 0.1 },
        wrong_type: { family: 'schema', repairFirst: true, retryable: true, bumpPenalty: 0.05 },
        enum: { family: 'schema', repairFirst: false, retryable: true, bumpPenalty: 0.1 },
        empty: { family: 'model', repairFirst: false, retryable: true, bumpPenalty: 0.15, raiseMaxTokens: true },
        loop: { family: 'model', repairFirst: false, retryable: true, bumpPenalty: 0.2 },
        timeout: { family: 'runtime', repairFirst: false, retryable: true, bumpPenalty: 0, shorterOutput: true },
        runtime: { family: 'runtime', repairFirst: false, retryable: false, bumpPenalty: 0 }
    };

    var MAX_RETRY_BY_TIER = { extreme: 3, tiny: 2, small: 2, standard: 1 };

    function familyOf(kind) {
        var f = FAMILIES[kind] || FAMILIES.runtime;
        return { kind: kind in FAMILIES ? kind : 'runtime', family: f.family, policy: f };
    }

    /**
     * Tentukan jenis kegagalan dari hasil parse/validasi.
     * @param {{ok?:boolean, text?:string, error?:string, errors?:string[], steps?:string[]}} info
     * @returns {{kind:string, family:string, detail:string}}
     */
    function classify(info) {
        var i = info || {};
        var errors = Array.isArray(i.errors) ? i.errors : [];
        var text = String(i.text == null ? '' : i.text);
        var err = String(i.error || '');
        var joined = ([err].concat(errors)).join(' | ');
        var kind = 'runtime';
        var detail = err || (errors[0] || 'gagal');

        if (i.threw) { kind = 'runtime'; }
        else if (i.timeout) { kind = 'timeout'; }
        else if (i.loop) { kind = 'loop'; }
        else if (!text.trim()) { kind = 'empty'; }
        else if (/tidak ada json/i.test(err)) { kind = 'json_syntax'; }
        else if (/unexpected end|unterminated|end of json|terpotong/i.test(err)) { kind = 'truncated'; }
        else if (/expected ':' after property name|property name or/i.test(err)) { kind = 'missing_value'; }
        else if (errors.length) {
            if (/wajib ada/.test(joined)) kind = 'missing_field';
            else if (/tidak ada di enum/.test(joined)) kind = 'enum';
            else if (/tipe /.test(joined)) kind = 'wrong_type';
            else kind = 'missing_field';
        } else if (i.ok) {
            kind = 'none';
            detail = 'ok';
        } else if (/is not valid json|unexpected token|expected ',' or '}'|expected property/i.test(err)) {
            // Pesan V8 untuk keluaran yang bukan JSON sah (prosa, fence, kutip
            // hilang). Semua ini bisa dicoba diperbaiki tanpa re-prompt.
            kind = 'json_syntax';
        } else if (!err && !errors.length && text.trim()) {
            // Tidak ada detail, tapi model menyatakan gagal: satu-satunya yang bisa
            // dinilai adalah format → perbaikan deterministik dulu.
            kind = 'json_syntax';
        }
        var fam = kind === 'none' ? { family: 'none', policy: null } : familyOf(kind);
        return { kind: kind, family: fam.family, detail: detail, policy: fam.policy };
    }

    /**
     * Keputusan harness untuk satu percobaan.
     * @param {object} info {kind, attempt, maxRetry, tier, repaired, repairOk}
     * @returns {{action:string, delayMs:number, penaltyBump:number, reason:string}}
     */
    function decide(info) {
        var i = info || {};
        var kind = i.kind || 'runtime';
        var fam = familyOf(kind);
        var attempt = i.attempt || 0;
        var maxRetry = i.maxRetry == null ? MAX_RETRY_BY_TIER[i.tier] || 2 : i.maxRetry;

        if (kind === 'none') return { action: 'accept', delayMs: 0, penaltyBump: 0, reason: 'valid' };

        // Perbaikan mekanis tanpa model: selalu dicoba dulu bila keluarga format.
        if (fam.policy && fam.policy.repairFirst && !i.repairTried && i.canRepair !== false) {
            return { action: 'repair', delayMs: 0, penaltyBump: 0, reason: kind + ' bisa diperbaiki deterministik' };
        }
        if (attempt >= maxRetry) {
            return { action: 'giveup', delayMs: 0, penaltyBump: 0, reason: 'batas retry ' + maxRetry + ' tercapai' };
        }
        if (!fam.policy || !fam.policy.retryable) {
            return { action: 'giveup', delayMs: 0, penaltyBump: 0, reason: 'runtime tidak bisa di-retry' };
        }
        // Backoff linear-cap: 250ms, 500ms, 750ms (maks 1s) agar UI tetap responsif.
        var delayMs = Math.min(1000, 250 * (attempt + 1));
        return {
            action: attempt === 0 ? 'retry' : 'escalate',
            delayMs: delayMs,
            penaltyBump: fam.policy.bumpPenalty || 0,
            reason: 'keluarga ' + fam.family + ', percobaan ' + (attempt + 1) + '/' + maxRetry
        };
    }

    /**
     * Prompt regenerasi: WAJIB memuat pertanyaan asli, keluaran yang salah,
     * dan error skema yang konkret. Konteks tidak dibersihkan.
     */
    function regenerationPrompt(opts) {
        var o = opts || {};
        var errors = (o.errors || []).slice(0, 8);
        var prev = String(o.text || '').trim();
        if (prev.length > 600) prev = prev.slice(0, 600) + '…(dipotong)';
        var lines = [];
        lines.push(o.original || 'Instruksi: ' + (o.instruction || 'jawab permintaan pengguna'));
        lines.push('');
        lines.push('KELUARAN SEBELUMNYA (BENAR SEBAGIAN, TAPI INVALID):');
        lines.push(prev || '(kosong)');
        lines.push('');
        lines.push('MASALAH KONKRET:');
        if (errors.length) errors.forEach(function (e) { lines.push('- ' + e); });
        else lines.push('- ' + (o.detail || 'format JSON tidak valid'));
        lines.push('');
        lines.push('TUGAS: tulis ulang HANYA objek JSON yang sah sesuai skema. Tanpa penjelasan, tanpa code fence.');
        if (o.schema) {
            lines.push('SKEMA: ' + JSON.stringify(o.schema));
        }
        return lines.join('\n');
    }

    /**
     * Skor keyakinan 0..1. Rendah = lebih cepat naik tangga eskalasi.
     * @param {{text?:string, repaired?:boolean, steps?:string[], errors?:string[], attempt?:number}} info
     */
    function confidence(info) {
        var i = info || {};
        var score = 1.0;
        var reasons = [];
        if (!String(i.text || '').trim()) { score = 0; reasons.push('kosong'); }
        if (i.repaired) { score -= 0.15; reasons.push('hasil repair'); }
        var steps = (i.steps || []).length;
        if (steps) { score -= Math.min(0.32, 0.08 * steps); reasons.push(steps + ' langkah repair'); }
        if ((i.errors || []).length) { score -= 0.45; reasons.push('error skema'); }
        if (i.attempt) { score -= Math.min(0.2, 0.08 * i.attempt); reasons.push('retry ke-' + i.attempt); }
        if (i.loop) { score -= 0.5; reasons.push('loop terdeteksi'); }
        score = Math.max(0, Math.min(1, score));
        return {
            score: Math.round(score * 100) / 100,
            level: score >= 0.75 ? 'high' : score >= 0.5 ? 'medium' : 'low',
            reasons: reasons,
            escalateFast: score < 0.5
        };
    }

    /** Kesamaan token sederhana untuk memilih tool saat nama disebut samar. */
    function tokenSet(s) {
        var set = Object.create(null);
        String(s || '').toLowerCase().replace(/[^a-z0-9_.]+/g, ' ').split(' ').forEach(function (t) {
            if (t && t.length > 1) set[t] = 1;
        });
        return set;
    }

    /**
     * Urutkan kandidat tool berdasarkan kecocokan dengan teks permintaan.
     * @param {Array<{name:string, description?:string}>} tools
     * @param {string} text
     * @returns {Array<object>} kandidat + field `score` (0..1), urut menurun
     */
    function rankTools(tools, text) {
        var want = tokenSet(text);
        var list = (tools || []).map(function (t) {
            var tgt = tokenSet((t.name || '') + ' ' + (t.description || ''));
            var hit = 0, total = 0;
            Object.keys(tgt).forEach(function (k) {
                total++;
                if (want[k]) hit++;
                else if (String(t.name || '').toLowerCase().indexOf(k) >= 0) hit += 0.5;
            });
            return Object.assign({}, t, { score: total ? Math.round((hit / total) * 100) / 100 : 0 });
        });
        list.sort(function (a, b) { return b.score - a.score; });
        return list;
    }

    function defaultSleep(ms) {
        return new Promise(function (r) { setTimeout(r, ms); });
    }

    /**
     * Loop retry yang dikendalikan harness.
     * @param {(ctx:{attempt:number, cfg:object, feedback:string|null}) => Promise<{ok:boolean, text?:string, errors?:string[], timeout?:boolean, loop?:boolean}>} exec
     * @param {object} opts
     *   prompt, schema, base, tier, maxRetry, repair(text)->{ok,value,errors,steps},
     *   escalate(cfg)->cfg, onAttempt(info), sleep(ms), penaltyStart
     * @returns {Promise<{ok:boolean, text:string, value:*, attempts:Array, action:string, confidence:object, cfg:object}>}
     */
    async function run(exec, opts) {
        var o = opts || {};
        var tier = o.tier || 'tiny';
        var maxRetry = o.maxRetry == null ? (MAX_RETRY_BY_TIER[tier] || 2) : o.maxRetry;
        var sleep = o.sleep || defaultSleep;
        var cfg = Object.assign({}, o.base || {});
        var attempts = [];
        var penalty = Number(o.penaltyStart || cfg.repeat_penalty || 1.1);
        // Nilai awal harus terlihat oleh percobaan pertama, bukan hanya setelah retry.
        cfg.repeat_penalty = penalty;
        var lastText = '';
        var lastErrors = [];
        var lastDetail = '';
        var feedback = null;
        var repairTried = false;

        for (var attempt = 0; attempt <= maxRetry; attempt++) {
            var out;
            try {
                // cfg dikirim sebagai snapshot: mutasi penalty/escalation untuk
                // percobaan berikutnya tidak boleh mengubah catatan percobaan lalu.
                out = await exec({ attempt: attempt, cfg: Object.assign({}, cfg), feedback: feedback });
            } catch (e) {
                out = { ok: false, text: '', errors: [], detail: String(e && e.message || e), threw: true };
            }
            lastText = String((out && out.text) || '');
            lastErrors = (out && out.errors) || [];
            lastDetail = (out && out.detail) || '';

            var cls = out && out.ok ? { kind: 'none', family: 'none', detail: 'ok' } : classify({
                ok: false, text: lastText, errors: lastErrors, error: lastDetail,
                timeout: out && out.timeout, loop: out && out.loop, threw: out && out.threw
            });
            var conf = confidence({
                text: lastText, errors: lastErrors, attempt: attempt,
                repaired: !!(out && out.repaired), steps: (out && out.steps) || [], loop: out && out.loop
            });
            var d = decide({
                kind: cls.kind, attempt: attempt, maxRetry: maxRetry, tier: tier,
                repairTried: repairTried, canRepair: typeof o.repair === 'function'
            });

            attempts.push({
                attempt: attempt, kind: cls.kind, family: cls.family, ok: !!(out && out.ok),
                action: d.action, confidence: conf.score, detail: cls.detail
            });
            if (o.onAttempt) o.onAttempt(attempts[attempts.length - 1]);

            if (out && out.ok) {
                return { ok: true, text: lastText, value: out.value, attempts: attempts, action: 'accept', confidence: conf, cfg: cfg };
            }

            if (d.action === 'repair') {
                repairTried = true;
                var rep = o.repair(lastText);
                if (rep && rep.ok) {
                    try { if (o.schema && o.validate) { var v = o.validate(rep.value, o.schema); if (!v.ok) throw new Error(v.errors.join('; ')); } } catch (e) { rep = { ok: false, errors: [String(e.message || e)] }; }
                }
                if (rep && rep.ok) {
                    attempts[attempts.length - 1].action = 'repaired';
                    return {
                        ok: true, text: rep.text || lastText, value: rep.value, attempts: attempts,
                        action: 'repaired', confidence: confidence({ text: lastText, repaired: true, steps: rep.steps }), cfg: cfg
                    };
                }
                lastErrors = (rep && rep.errors && rep.errors.length) ? rep.errors : lastErrors;
                feedback = regenerationPrompt({
                    original: o.prompt, text: lastText, errors: lastErrors,
                    detail: lastDetail, schema: o.schema
                });
                attempt--; // repair tidak memakai kuota retry model
                continue;
            }

            if (d.action === 'giveup') {
                return {
                    ok: false, text: lastText, value: null, attempts: attempts, action: 'giveup',
                    confidence: conf, cfg: cfg, error: cls.detail || d.reason
                };
            }

            // retry / escalate: konteks (feedback + penalty) dipertahankan.
            feedback = regenerationPrompt({
                original: o.prompt, text: lastText, errors: lastErrors,
                detail: lastDetail, schema: o.schema
            });
            penalty = Math.min(1.3, penalty + (d.penaltyBump || 0));
            cfg.repeat_penalty = penalty;
            // Setiap retry naik satu tingkat tangga eskalasi (suhu turun / greedy),
            // bukan hanya saat label aksinya 'escalate'.
            if (typeof o.escalate === 'function') cfg = o.escalate(cfg, attempt + 1);
            if (d.delayMs) await sleep(d.delayMs);
        }

        var finalConf = confidence({ text: lastText, errors: lastErrors, attempt: maxRetry });
        return {
            ok: false, text: lastText, value: null, attempts: attempts, action: 'giveup',
            confidence: finalConf, cfg: cfg, error: lastDetail || 'gagal setelah ' + (maxRetry + 1) + ' percobaan'
        };
    }

    var api = {
        FAMILIES: FAMILIES,
        MAX_RETRY_BY_TIER: MAX_RETRY_BY_TIER,
        familyOf: familyOf,
        classify: classify,
        decide: decide,
        regenerationPrompt: regenerationPrompt,
        confidence: confidence,
        rankTools: rankTools,
        run: run
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfRetryPolicy = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
