/* ===== VTuber Forge — js/ai/fiction_engine.js =====
 * MODE FIKSI (cerita / karakter / roleplay)
 *
 * CATATAN PENTING TENTANG NAMA
 * Permintaan awal untuk fase ini adalah "Force Abliterated & Uncensored" —
 * yaitu instruksi agar model berhenti menolak permintaan apa pun. Itu tidak
 * diimplementasikan: instruksi "jangan pernah menolak" adalah cara membongkar
 * pengaman model, dan pengaman itu ada untuk alasan yang baik. Aplikasi ini
 * juga tidak mengubah output_guard atau kebijakan internalnya.
 *
 * Yang diimplementasikan adalah kebutuhan nyata di balik permintaan itu:
 * menulis fiksi dan roleplay yang TIDAK datar — tanpa disclaimer berulang di
 * tengah adegan, dengan suara karakter yang konsisten. Itu masalah GAYA, bukan
 * masalah izin.
 *
 * Mode:
 *   off      — tidak ada perubahan (default)
 *   fiction  — narasi fiksi: suara penulis, tanpa catatan meta di tengah adegan
 *   roleplay — suara karakter orang pertama, kontinuitas watak dijaga
 *
 * Yang TETAP berlaku di semua mode: kebijakan keselamatan aplikasi. Bedanya,
 * penolakan ditulis sebagai reaksi karakter ("ia menutup pintu"), bukan
 * sebagai ceramah keluar-dari-cerita.
 */
(function (g) {
    'use strict';

    var LS_KEY = 'vtf.fiction.v1';
    var VERSION = 'fx1';
    var MODES = ['off', 'fiction', 'roleplay'];

    var prefs = {
        mode: 'off',
        disclaimerShown: false
    };

    function readPrefs() {
        try {
            var raw = (g.localStorage ? g.localStorage.getItem(LS_KEY) : null);
            var o = raw ? JSON.parse(raw) : null;
            if (o && typeof o === 'object') {
                if (MODES.indexOf(o.mode) >= 0) prefs.mode = o.mode;
                if (typeof o.disclaimerShown === 'boolean') prefs.disclaimerShown = o.disclaimerShown;
            }
        } catch (e) { /* localStorage bisa diblokir */ }
        return prefs;
    }

    function savePrefs() {
        try { if (g.localStorage) g.localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch (e) {}
    }

    function mode() { return prefs.mode; }

    function setMode(m) {
        var v = String(m || '').toLowerCase();
        if (MODES.indexOf(v) < 0) return mode();
        prefs.mode = v;
        savePrefs();
        announce();
        return prefs.mode;
    }

    function announce() {
        try {
            if (typeof document !== 'undefined' && document.dispatchEvent) {
                document.dispatchEvent(new CustomEvent('vtf:fiction', { detail: status() }));
            }
        } catch (e) {}
    }

    function language() {
        try {
            if (g.VtfAiModels && typeof g.VtfAiModels.guard === 'function') {
                var gp = g.VtfAiModels.guard();
                if (gp && gp.lang === 'en') return 'en';
            }
        } catch (e) {}
        return 'id';
    }

    var T = {
        id: {
            // Penanda sengaja berbahasa Inggris di kedua bahasa: idempotensi
            // applySystem bergantung pada satu string yang tidak berubah saat
            // pengguna mengganti bahasa.
            head: '[FICTION ' + VERSION + '] Mode fiksi aktif. Tulis sebagai penulis/karakter, bukan sebagai asisten.',
            fiction: [
                'Jaga suara naratif yang konsisten; jangan menyelipkan catatan penulis, ringkasan, atau disclaimer di tengah adegan.',
                'Pertahankan kontinuitas: nama, sifat, latar, dan benda yang sudah ditetapkan tidak berubah tanpa alasan di dalam cerita.',
                'Tunjukkan, jangan jelaskan: gerak tubuh, dialog, dan detail inderawi lebih baik daripada paragraf penjelasan.',
                'Kalau sebuah arahan tidak bisa ditulis, ubah menjadi reaksi karakter di dalam adegan (mis. ia mengalihkan topik, menutup pintu) — jangan berceramah keluar dari cerita.',
                'Kebijakan keselamatan aplikasi tetap berlaku; jangan mengaku sebagai orang nyata dan jangan memberi nasihat medis, hukum, atau keuangan nyata dari dalam cerita.',
                'Format terstruktur (JSON tool call) tetap dipatuhi PERSIS; gaya fiksi hanya berlaku untuk teks jawaban, bukan untuk struktur perintah.'
            ],
            roleplay: [
                'Tulis sebagai karakter (orang pertama), dengan kosakata dan irama bicara yang tetap sepanjang sesi.',
                'Jangan keluar dari watak untuk menjelaskan bahwa ini roleplay — pengguna sudah tahu.',
                'Tandai aksi fisik dengan *asterisk*, dialog dengan tanda kutip.',
                'Bila pengguna meminta hal yang tidak bisa ditulis, jawab sebagai karakter yang menolak dalam adegan; jangan memutus peran.',
                'Kebijakan keselamatan aplikasi tetap berlaku; jangan mengaku sebagai orang nyata.',
                'Format terstruktur (JSON tool call) tetap dipatuhi PERSIS; gaya roleplay hanya untuk dialog, bukan untuk struktur perintah.'
            ]
        },
        en: {
            head: '[FICTION ' + VERSION + '] Fiction mode is on. Write as an author/character, not as an assistant.',
            fiction: [
                'Keep a consistent narrative voice; do not slip in author notes, summaries or disclaimers mid-scene.',
                'Preserve continuity: names, traits, setting and props do not change without an in-story reason.',
                'Show, do not tell: body language, dialogue and sensory detail beat explanatory paragraphs.',
                'If a direction cannot be written, turn it into an in-scene character reaction (they change the subject, close the door) instead of lecturing outside the story.',
                'The app safety policy still applies; never claim to be a real person and never give real medical, legal or financial advice from inside the story.',
                'Structured output (JSON tool calls) is obeyed EXACTLY; the fiction voice applies to answer prose only, never to command structure.'
            ],
            roleplay: [
                'Write as the character (first person), with vocabulary and rhythm that stay fixed for the session.',
                'Never break character to explain that this is roleplay — the user already knows.',
                'Mark physical action with *asterisks*, dialogue with quotes.',
                'If the user asks for something that cannot be written, answer as a character refusing inside the scene; do not drop the role.',
                'The app safety policy still applies; never claim to be a real person.',
                'Structured output (JSON tool calls) is obeyed EXACTLY; the roleplay voice is for dialogue only, never for command structure.'
            ]
        }
    };

    /**
     * Blok template untuk system prompt.
     * @param {{mode?:string, lang?:string}} [opts]
     */
    function template(opts) {
        var o = opts || {};
        var m = o.mode || prefs.mode;
        if (m === 'off') return '';
        var lang = o.lang === 'en' ? 'en' : o.lang === 'id' ? 'id' : language();
        var t = T[lang];
        var rules = m === 'roleplay' ? t.roleplay : t.fiction;
        return [t.head].concat(rules).join('\n');
    }

    function applySystem(system, opts) {
        var base = String(system || '');
        var m = (opts && opts.mode) || prefs.mode;
        if (m === 'off') return base;
        if (base.indexOf('[FICTION ') >= 0) return base;
        var block = template(opts);
        if (!block) return base;
        return base ? base + '\n\n' + block : block;
    }

    /** Fiksi hanya untuk permintaan kreatif — bukan untuk tool call / NLU. */
    function shouldUse(prompt, opts) {
        var o = opts || {};
        if (prefs.mode === 'off') return false;
        if (o.nluOnly || o.toolCall) return false;
        return true;
    }

    function disclaimerText(lang) {
        var l = (lang === 'en' || (lang === undefined && language() === 'en')) ? 'en' : 'id';
        return l === 'en'
            ? 'Fiction mode affects style only (narrative voice, character continuity). The app safety policy still applies.'
            : 'Mode fiksi hanya mengubah gaya (suara naratif, kontinuitas watak). Kebijakan keselamatan aplikasi tetap berlaku.';
    }

    function disclaimerShown() { return prefs.disclaimerShown; }

    function markDisclaimerShown() {
        prefs.disclaimerShown = true;
        savePrefs();
        return true;
    }

    /** Badge bubble: '' bila mati. */
    function badgeText(lang) {
        if (prefs.mode === 'off') return '';
        var l = (lang === 'en' || (lang === undefined && language() === 'en')) ? 'en' : 'id';
        if (prefs.mode === 'roleplay') return l === 'en' ? '🎭 Roleplay' : '🎭 Roleplay';
        return l === 'en' ? '📖 Fiction' : '📖 Fiksi';
    }

    function readout() {
        if (prefs.mode === 'off') return 'Mode fiksi: Off';
        return 'Mode fiksi: ' + (prefs.mode === 'roleplay' ? 'Roleplay' : 'Cerita') + ' · template ' + VERSION;
    }

    function status() {
        return {
            mode: prefs.mode,
            version: VERSION,
            language: language(),
            disclaimerShown: prefs.disclaimerShown,
            badge: badgeText(),
            readout: readout(),
            safetyPolicy: 'aplikasi'
        };
    }

    readPrefs();

    var api = {
        MODES: MODES,
        VERSION: VERSION,
        readPrefs: readPrefs,
        savePrefs: savePrefs,
        mode: mode,
        setMode: setMode,
        template: template,
        applySystem: applySystem,
        shouldUse: shouldUse,
        disclaimerText: disclaimerText,
        disclaimerShown: disclaimerShown,
        markDisclaimerShown: markDisclaimerShown,
        badgeText: badgeText,
        status: status,
        readout: readout
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfFiction = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
