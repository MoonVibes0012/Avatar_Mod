/* ===== tests/test_distill_engine.js =====
 * FASE 6B — Force Distill DeepSeek (engine).
 *
 * Yang dikunci:
 *   1. mode off menghasilkan system prompt yang TIDAK berubah sama sekali;
 *   2. light = satu kalimat template, tanpa few-shot;
 *   3. full = template langkah + few-shot + panjang minimum thinking;
 *   4. bahasa mengikuti Thinking Language (id/en) — template ikut bahasa;
 *   5. applySystem idempoten (tidak menumpuk blok yang sama);
 *   6. fallback: mode off + percobaan gagal → template light dipakai;
 *   7. ToolCallEngine benar-benar memanggil systemHook di setiap percobaan;
 *   8. status/readout/patterns konsisten dengan state.
 */
'use strict';

const assert = require('assert');
const path = require('path');

let pass = 0, fail = 0;
function ok(cond, label, detail) {
    if (cond) { pass++; console.log('✓ ' + label + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('✗ ' + label + (detail ? ' — ' + detail : '')); }
}

// localStorage tiruan (modul butuh persistensi)
const mem = new Map();
global.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k)
};

const ROOT = path.join(__dirname, '..');
const D = require(path.join(ROOT, 'app/src/main/assets/js/ai/distill_engine.js'));
const TC = require(path.join(ROOT, 'app/src/main/assets/js/ai/tool_call_engine.js'));

D.readPrefs();

// ------------------------------------------------------------- mode & isi

D.setMode('off');
ok(D.template({ mode: 'off' }) === '', 'mode off → template kosong');
const base = 'Kamu asisten. Balas JSON.';
ok(D.applySystem(base) === base, 'mode off → system prompt tidak diubah');

D.setMode('light');
const tLight = D.template({ mode: 'light' });
ok(/\[DISTILL v1\]/.test(tLight), 'light punya penanda [DISTILL v1]');
ok(tLight.split('\n').length === 1, 'light hanya satu baris', tLight.length + ' char');
ok(!/Contoh bentuk penalaran/.test(tLight), 'light tanpa few-shot');
ok(/rencanakan/i.test(tLight), 'light menyuruh merencanakan', tLight.trim().slice(0, 60));

D.setMode('full');
const tFull = D.template({ mode: 'full', lang: 'id' });
ok(/Langkah 1/.test(tFull) && /Langkah 5/.test(tFull), 'full memuat 5 langkah');
ok(/Contoh bentuk penalaran/.test(tFull), 'full memuat few-shot');
ok(/minimal 96 token/.test(tFull), 'full memuat batas minimum thinking', '96 token default');
ok(/Jangan memakai karakter \{ atau \}/.test(tFull), 'full memuat larangan kurung kurawal di blok pikir');

const tEn = D.template({ mode: 'full', lang: 'en' });
ok(/Step 1/.test(tEn) && !/Langkah 1/.test(tEn), 'bahasa EN memakai "Step" bukan "Langkah"');
ok(/at least 96 tokens/.test(tEn), 'batas token versi EN');

// ------------------------------------------------------- idempoten & hook

const once = D.applySystem(base, { mode: 'full', lang: 'id' });
const twice = D.applySystem(once, { mode: 'full', lang: 'id' });
ok(once === twice, 'applySystem idempoten (tidak menumpuk)');
ok((twice.match(/\[DISTILL /g) || []).length === 1, 'hanya satu blok DISTILL di system prompt');

// ------------------------------------------------------------ shouldUse

D.setMode('off');
D.setFallback(true);
ok(D.shouldUse('halo', {}) === false, 'off + belum gagal → tidak dipakai');
ok(D.shouldUse('halo', { failed: true }) === true, 'off + retry → fallback distill dipakai');
D.setMode('light');
ok(D.shouldUse('halo', {}) === true, 'light → selalu dipakai');
ok(D.withSeeds() === false, 'light → without seeds');
D.setMode('full');
ok(D.withSeeds() === true, 'full → dengan seeds');

// ------------------------------------------------------------ preferensi

D.setMinThinkingTokens(500);
ok(D.prefs().minThinkingTokens === 256, 'slider dibatasi maksimum 256', String(D.prefs().minThinkingTokens));
D.setMinThinkingTokens(-5);
ok(D.prefs().minThinkingTokens === 0, 'slider dibatasi minimum 0');
D.setMinThinkingTokens(128);
ok(/min 128 token/.test(D.readout('id')), 'readout memuat 128 token', D.readout('id'));

ok(D.setMode('ngawur') === false, 'mode tidak dikenal ditolak');
ok(D.mode() === 'full', 'mode tetap full setelah input salah');

// readout bahasa
ok(/bahasa Indonesia/.test(D.readout('id')), 'readout ID');
ok(/bahasa English/.test(D.readout('en')), 'readout EN');

// seed count & pembatasan
ok(D.seedCount('id') >= 2 && D.seedCount('id') <= 4, 'jumlah seed 2–4', String(D.seedCount('id')));
ok(D.seedsFor('id', 1).length === 1, 'seedsFor membatasi jumlah');
ok(D.seedsFor('id', 99).length <= 4, 'seedsFor tidak melebihi 4');

// ---------------------------------------------------------------- status

const st = D.status();
ok(st.mode === 'full' && st.template === 'v1', 'status: mode & versi', JSON.stringify({ m: st.mode, v: st.template }));
ok(st.seeds >= 2, 'status: jumlah seeds', String(st.seeds));
ok(/Distill: Full/.test(st.readout), 'status.readout = "Distill: Full …"', st.readout);

// --------------------------------------------------------------- patterns

const p = D.patterns();
ok(p.phases.length === 5, 'patterns: 5 fase', p.phases.join(' → '));
ok(p.markers.length >= 4, 'patterns: penanda khas', p.markers.join(' '));
ok(p.examples.length === 2, 'patterns: 2 contoh trace');
ok(!!p.heading && !!p.version, 'patterns: heading & versi');

// ------------------------------------- integrasi ToolCallEngine.systemHook

(async () => {
    let attempts = 0;
    const seen = [];
    const out = await TC.execute({
        prompt: 'buat satu box',
        tools: [{ name: 'scene.create', description: 'buat objek', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['box'] } }, required: ['type'] } }],
        mode: 'forced',
        thinking: 'off',
        maxRetry: 1,
        model: { name: 'qwen2.5-1.5b-instruct' },
        systemHook: function (system, info) {
            seen.push({ attempt: info.attempt, len: system.length });
            return D.applySystem(system, { mode: 'full', lang: 'id' });
        },
        generate: async function () {
            attempts++;
            // percobaan pertama rusak, kedua benar → hook harus dipanggil 2×
            if (attempts === 1) return { ok: true, text: 'tentu, saya buatkan' };
            return { ok: true, text: '{"calls":[{"name":"scene.create","args":{"type":"box"}}]}' };
        }
    });
    ok(seen.length === 2, 'systemHook dipanggil di setiap percobaan', JSON.stringify(seen.map((s) => s.attempt)));
    ok(out.ok && out.calls.length === 1, 'tool call akhirnya valid', out.calls[0] && out.calls[0].name);

    console.log('\n' + pass + ' lulus, ' + fail + ' gagal');
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
});
