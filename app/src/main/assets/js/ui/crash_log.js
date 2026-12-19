/* ===== VTuber Forge — js/ui/crash_log.js =====
 * Diagnostik kerusakan (FC) yang bisa dibaca pengguna, bukan hanya logcat.
 *
 * Latar belakang: keluhan "FC setelah model dimuat" tidak meninggalkan jejak
 * apa pun di layar. Tanpa jejak, satu-satunya cara memperbaiki adalah menebak.
 * Modul ini menangkap empat jenis kegagalan yang selama ini hilang:
 *
 *   1. error JS global (`window.onerror`) — termasuk error di dalam handler
 *      WebView yang dipanggil dari Kotlin lewat evaluateJavascript
 *   2. promise rejection tanpa penangan (`unhandledrejection`)
 *   3. kegagalan yang ditangkap sendiri oleh kode pemanggil (lewat `guard`)
 *   4. kegagalan native yang dilaporkan sebagai `{ok:false}` (lewat `note`)
 *
 * Hasilnya tersimpan di `window.__vtfCrashLog` (array, maksimal 40 entri),
 * bisa dibuka lewat panel "Diagnostik" dan disalin sebagai teks untuk laporan.
 *
 * Prinsip: modul ini TIDAK BOLEH ikut menjadi sumber crash. Setiap panggilan
 * dibungkus try/catch, dan tidak ada ketergantungan pada modul lain.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && !!module.exports;
    var MAX_ENTRIES = 40;
    var MAX_TEXT = 1200;

    /**
     * @param {object} win objek mirip window (bisa objek palsu di uji Node)
     */
    function create(win) {
        var w = win || {};
        var entries = [];
        var installed = false;
        var counts = { error: 0, rejection: 0, guarded: 0, native: 0, note: 0 };
        var listeners = [];

        function nowIso() {
            try { return new Date().toISOString(); } catch (e) { return '?'; }
        }

        function clip(s) {
            var t = String(s === undefined || s === null ? '' : s);
            return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) + '…' : t;
        }

        function safeStack(err) {
            if (!err) return '';
            if (typeof err === 'string') return '';
            var s = err.stack || '';
            // Baris pertama stack biasanya mengulang pesan — buang agar padat.
            var lines = String(s).split('\n');
            if (lines.length > 1 && lines[0].indexOf(String(err.message || '')) >= 0) lines.shift();
            return clip(lines.slice(0, 8).join('\n'));
        }

        function push(kind, message, extra) {
            var e = {
                t: nowIso(),
                kind: kind,
                msg: clip(message),
                stack: safeStack(extra && extra.error),
                ctx: (extra && extra.ctx) ? clip(extra.ctx) : '',
                level: (extra && extra.level) || 'error'
            };
            entries.push(e);
            if (entries.length > MAX_ENTRIES) entries.shift();
            counts[kind] = (counts[kind] || 0) + 1;
            // Kontrak yang dipakai test dan panel diagnostik.
            try { w.__vtfCrashLog = entries; } catch (err) {}
            notify(e);
            return e;
        }

        function notify(e) {
            for (var i = 0; i < listeners.length; i++) {
                try { listeners[i](e); } catch (err) { /* pendengar rusak diabaikan */ }
            }
        }

        /** Pesan singkat ke pengguna; tidak pernah melempar. */
        function toast(msg) {
            try {
                if (w.VtfMotion && typeof w.VtfMotion.toast === 'function') {
                    w.VtfMotion.toast(msg);
                    return true;
                }
                if (w.console && w.console.warn) w.console.warn('[vtf]', msg);
            } catch (e) {}
            return false;
        }

        function install() {
            if (installed) return false;
            installed = true;

            // 1) error global
            try {
                w.addEventListener('error', function (ev) {
                    var msg = ev && (ev.message || (ev.error && ev.error.message)) || 'error tidak dikenal';
                    var where = ev && ev.filename ? ' @ ' + ev.filename + ':' + (ev.lineno || 0) : '';
                    push('error', msg + where, { error: ev && ev.error });
                    toast('⚠ Galat: ' + clip(msg).slice(0, 90));
                });
            } catch (e) { /* lingkungan tanpa addEventListener */ }

            // 2) promise tanpa penangan
            try {
                w.addEventListener('unhandledrejection', function (ev) {
                    var r = ev && ev.reason;
                    var msg = (r && (r.message || r.error || r)) || 'promise ditolak tanpa alasan';
                    push('rejection', msg, { error: r && r.stack ? r : null });
                    toast('⚠ Tugas gagal: ' + clip(msg).slice(0, 90));
                });
            } catch (e) { /* idem */ }

            return true;
        }

        /**
         * Bungkus fungsi async: kegagalan menjadi nilai `fallback`, bukan
         * exception yang naik ke UI. Ini yang mencegah "chat mati total"
         * ketika salah satu tahap (LLM, i3d, vision) melempar.
         */
        function guard(fn, label, fallback) {
            return function () {
                var args = arguments;
                var self = this;
                try {
                    var out = fn.apply(self, args);
                    if (out && typeof out.then === 'function') {
                        return out.then(null, function (err) {
                            counts.guarded++;
                            push('guarded', (label || 'tugas') + ': ' + ((err && err.message) || err), {
                                error: err, ctx: label
                            });
                            return typeof fallback === 'function' ? fallback(err) : fallback;
                        });
                    }
                    return out;
                } catch (err) {
                    counts.guarded++;
                    push('guarded', (label || 'tugas') + ': ' + ((err && err.message) || err), {
                        error: err, ctx: label
                    });
                    return typeof fallback === 'function' ? fallback(err) : fallback;
                }
            };
        }

        /** Versi sinkron: error dicatat lalu diteruskan (untuk jalur non-UI). */
        function wrap(fn, label) {
            return function () {
                try {
                    return fn.apply(this, arguments);
                } catch (err) {
                    push('guarded', (label || 'fungsi') + ': ' + ((err && err.message) || err), {
                        error: err, ctx: label
                    });
                    throw err;
                }
            };
        }

        /** Catat kegagalan native yang datang sebagai JSON {ok:false,...}. */
        function noteNative(op, res) {
            if (!res || res.ok !== false) return false;
            push('native', 'op ' + op + ' gagal: ' + (res.error || 'tanpa pesan'), {
                ctx: res.hint || ''
            });
            return true;
        }

        /** Catat kejadian bebas (mis. tingkat effort berubah drastis). */
        function note(kind, message, ctx) {
            push('note', message, { ctx: ctx });
            return true;
        }

        function list() { return entries.slice(); }

        function dump() {
            if (!entries.length) return 'Tidak ada galat tercatat.';
            return entries.map(function (e, i) {
                return '#' + (i + 1) + ' [' + e.kind + '] ' + e.t + '\n' + e.msg +
                    (e.ctx ? '\n  konteks: ' + e.ctx : '') +
                    (e.stack ? '\n  ' + e.stack.replace(/\n/g, '\n  ') : '');
            }).join('\n\n');
        }

        function clear() {
            entries = [];
            try { w.__vtfCrashLog = entries; } catch (e) {}
            counts = { error: 0, rejection: 0, guarded: 0, native: 0, note: 0 };
            return true;
        }

        function stats() {
            return {
                total: entries.length,
                counts: {
                    error: counts.error || 0,
                    rejection: counts.rejection || 0,
                    guarded: counts.guarded || 0,
                    native: counts.native || 0,
                    note: counts.note || 0
                },
                last: entries.length ? entries[entries.length - 1] : null
            };
        }

        function onEntry(fn) {
            if (typeof fn !== 'function') return function () {};
            listeners.push(fn);
            return function () {
                var i = listeners.indexOf(fn);
                if (i >= 0) listeners.splice(i, 1);
            };
        }

        /** Panel diagnostik: daftar galat + tombol salin. */
        function panel() {
            try {
                var doc = w.document;
                if (!doc || !doc.createElement) return null;
                var old = doc.getElementById('vtfCrashPanel');
                if (old) old.remove();
                var root = doc.createElement('div');
                root.id = 'vtfCrashPanel';
                root.className = 'vtf-crash-sheet';
                root.setAttribute('role', 'dialog');
                root.setAttribute('aria-label', 'Diagnostik galat');
                var rows = entries.map(function (e) {
                    return '<div class="vtf-crash-row"><b>' + esc(e.kind) + '</b> ' + esc(e.msg) +
                        '<small>' + esc(e.t) + (e.ctx ? ' · ' + esc(e.ctx) : '') + '</small></div>';
                }).join('') || '<p class="note">Belum ada galat tercatat.</p>';
                root.innerHTML =
                    '<div class="vtf-crash-card">' +
                    '  <header><h4>Diagnostik galat</h4>' +
                    '    <button type="button" data-act="close" aria-label="Tutup">×</button></header>' +
                    '  <div class="vtf-crash-body">' + rows + '</div>' +
                    '  <footer>' +
                    '    <button type="button" data-act="copy">Salin semua</button>' +
                    '    <button type="button" data-act="clear">Bersihkan</button>' +
                    '  </footer>' +
                    '</div>';
                root.addEventListener('click', function (ev) {
                    var t = ev.target;
                    if (t === root) { root.remove(); return; }
                    var b = t.closest && t.closest('[data-act]');
                    if (!b) return;
                    var act = b.getAttribute('data-act');
                    if (act === 'close') root.remove();
                    if (act === 'clear') { clear(); root.remove(); }
                    if (act === 'copy') {
                        var text = dump();
                        try {
                            if (w.navigator && w.navigator.clipboard) w.navigator.clipboard.writeText(text);
                        } catch (e) {}
                        toast('Log galat disalin');
                    }
                });
                doc.body.appendChild(root);
                return root;
            } catch (e) {
                return null;
            }
        }

        function esc(s) {
            return String(s === undefined || s === null ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;')
                .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }

        return {
            install: install,
            guard: guard,
            wrap: wrap,
            note: note,
            noteNative: noteNative,
            list: list,
            dump: dump,
            clear: clear,
            stats: stats,
            onEntry: onEntry,
            panel: panel,
            isInstalled: function () { return installed; }
        };
    }

    if (isNode) {
        module.exports = { create: create, MAX_ENTRIES: MAX_ENTRIES };
    } else {
        // Browser: langung pasang dan sediakan panel lewat pintasan ganda.
        var api = create(g);
        g.VtfCrash = api;
        try { api.install(); } catch (e) {}
        try {
            g.addEventListener('keydown', function (e) {
                // Ctrl/Cmd + Shift + E → panel diagnostik
                if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'E' || e.key === 'e')) {
                    try { api.panel(); } catch (err) {}
                }
            });
        } catch (e) {}
    }
})(typeof window !== 'undefined' ? window : this);
