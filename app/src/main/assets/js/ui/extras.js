/* ===== VTuber Forge — js/ui/extras.js =====
 * Alat lanjutan:
 *  - Command Palette (Ctrl/Cmd+K) yang dibangun otomatis dari daftar tool MCP
 *  - Impor tool pack (.vtfmcp.json)
 *  - Recipe / macro: rekam urutan tool MCP lalu putar ulang
 */
(function () {
    'use strict';

    // ------------------------------------------------------------ palette

    var pal = null, input = null, listEl = null, items = [], index = 0;

    function actions() {
        var out = [];
        var tools = window.VtfMcp ? window.VtfMcp.listTools() : [];
        tools.forEach(function (t) {
            out.push({
                label: t.title || t.name,
                hint: t.name,
                group: (t.annotations && t.annotations.group) || 'tool',
                run: function () {
                    var args = guessArgs(t);
                    window.VtfMcp.callTool(t.name, args).then(function (r) {
                        var txt = r && r.content && r.content[0] ? r.content[0].text : 'Selesai';
                        if (window.VtfMotion) window.VtfMotion.toast(txt);
                    });
                }
            });
        });
        out.push({
            label: 'Impor tool pack MCP', hint: 'mcp.import', group: 'ai',
            run: importPack
        });
        out.push({
            label: 'Buka chat AI', hint: 'ui.panel chat', group: 'ai',
            run: function () { if (window.VtfChat) window.VtfChat.open(); }
        });
        out.push({
            label: 'Rekam recipe (mulai/hentikan)', hint: 'recipe', group: 'ai',
            run: function () { if (window.VtfRecipes) window.VtfRecipes.toggleRecord(); }
        });
        out.push({
            label: 'Putar recipe terakhir', hint: 'recipe replay', group: 'ai',
            run: function () { if (window.VtfRecipes) window.VtfRecipes.replayLast(); }
        });
        return out;
    }

    // argumen default dari schema (supaya tool langsung bisa dijalankan)
    function guessArgs(t) {
        var s = t.inputSchema || {};
        var req = s.required || [];
        var props = s.properties || {};
        var args = {};
        req.forEach(function (k) {
            var p = props[k] || {};
            if (p.enum && p.enum.length) args[k] = p.enum[0];
            else if (p.type === 'number') args[k] = 1;
            else if (p.type === 'boolean') args[k] = true;
            else args[k] = '';
        });
        return args;
    }

    function build() {
        if (pal) return;
        pal = document.createElement('div');
        pal.id = 'vtfPalette';
        pal.hidden = true;
        pal.innerHTML = '<div class="vtf-pal"><input id="vtfPalInput" placeholder="Cari aksi atau tool…" autocomplete="off"><ul id="vtfPalList"></ul></div>';
        document.body.appendChild(pal);
        input = document.getElementById('vtfPalInput');
        listEl = document.getElementById('vtfPalList');

        pal.addEventListener('click', function (e) { if (e.target === pal) close(); });
        input.addEventListener('input', function () { render(input.value); });
        input.addEventListener('keydown', function (e) {
            if (e.key === 'ArrowDown') { e.preventDefault(); index = Math.min(index + 1, items.length - 1); paint(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); index = Math.max(index - 1, 0); paint(); }
            else if (e.key === 'Enter') { e.preventDefault(); if (items[index]) items[index].run(); close(); }
            else if (e.key === 'Escape') { close(); }
        });
    }

    function render(q) {
        var all = actions();
        var s = String(q || '').toLowerCase();
        items = all.filter(function (a) {
            return !s || (a.label + ' ' + a.hint + ' ' + a.group).toLowerCase().indexOf(s) !== -1;
        }).slice(0, 40);
        index = 0;
        listEl.innerHTML = items.map(function (a, i) {
            return '<li data-i="' + i + '"><span class="t">' + a.label + '</span><span class="g">' + a.group + '</span><span class="k">' + a.hint + '</span></li>';
        }).join('') || '<li><span class="t">Tidak ada hasil</span></li>';
        listEl.querySelectorAll('li[data-i]').forEach(function (li) {
            li.addEventListener('click', function () {
                var a = items[Number(li.dataset.i)];
                if (a) a.run();
                close();
            });
        });
        paint();
    }

    function paint() {
        listEl.querySelectorAll('li').forEach(function (li, i) {
            li.classList.toggle('on', i === index);
        });
    }

    /**
     * @param {string} [query] teks awal; dipakai AI lewat tool `palette.run`.
     */
    function open(query) {
        build();
        pal.hidden = false;
        input.value = String(query || '');
        render(input.value);
        setTimeout(function () { input.focus(); }, 30);
    }
    function close() { if (pal) pal.hidden = true; }

    /**
     * Jalankan aksi tanpa klik: cari berdasarkan label/hint, lalu eksekusi.
     * Mengembalikan label aksi yang dijalankan, atau null.
     */
    function run(match) {
        var q = String(match || '').toLowerCase().trim();
        if (!q) return null;
        var all = actions();
        var hit = all.filter(function (a) {
            return (a.label + ' ' + a.hint).toLowerCase().indexOf(q) !== -1;
        })[0];
        if (!hit) {
            // coba kata kunci yang lebih longgar
            var words = q.split(/\s+/);
            hit = all.filter(function (a) {
                var hay = (a.label + ' ' + a.hint).toLowerCase();
                return words.every(function (w) { return hay.indexOf(w) !== -1; });
            })[0];
        }
        if (!hit) return null;
        hit.run();
        return hit.label;
    }

    /** Daftar aksi untuk MCP/agen: {label, hint, group}. */
    function list() {
        return actions().map(function (a) { return { label: a.label, hint: a.hint, group: a.group }; });
    }

    // -------------------------------------------------- impor tool pack

    function importPack() {
        var f = document.createElement('input');
        f.type = 'file';
        f.accept = '.json,.vtfmcp.json,application/json';
        f.onchange = function () {
            var file = f.files && f.files[0];
            if (!file) return;
            var fr = new FileReader();
            fr.onload = function () {
                try {
                    var json = JSON.parse(String(fr.result));
                    var res = window.VtfMcp.importManifest(json, false);
                    if (res.error) { if (window.VtfMotion) window.VtfMotion.toast('⚠ ' + res.error); return; }
                    if (window.VtfMotion) window.VtfMotion.toast('✓ ' + res.count + ' tool diimpor');
                    if (window.VtfChat) window.VtfChat.open();
                } catch (e) {
                    if (window.VtfMotion) window.VtfMotion.toast('⚠ JSON tidak valid');
                }
            };
            fr.readAsText(file);
        };
        f.click();
    }

    window.VtfPalette = { open: open, close: close, run: run, list: list };
    window.VtfImportToolPack = importPack;

    // --------------------------------------------------------- recipes

    var REC_KEY = 'vtf.recipes.v1';
    var recording = false;
    var buffer = [];
    var originalCall = null;

    function readRecipes() {
        try { return JSON.parse(localStorage.getItem(REC_KEY) || '{}'); } catch (e) { return {}; }
    }
    function writeRecipes(o) {
        try { localStorage.setItem(REC_KEY, JSON.stringify(o)); } catch (e) {}
    }

    function installTap() {
        if (!window.VtfMcp || originalCall) return;
        originalCall = window.VtfMcp.callTool;
        window.VtfMcp.callTool = function (name, args) {
            if (recording && String(name).indexOf('__') !== 0) {
                buffer.push({ name: name, args: args || {} });
            }
            return originalCall.apply(window.VtfMcp, arguments);
        };
    }

    function toggleRecord() {
        installTap();
        if (!recording) {
            recording = true;
            buffer = [];
            if (window.VtfMotion) window.VtfMotion.toast('● Merekam recipe — lakukan aksi, lalu tekan lagi');
            return;
        }
        recording = false;
        if (!buffer.length) {
            if (window.VtfMotion) window.VtfMotion.toast('Tidak ada aksi terekam');
            return;
        }
        var all = readRecipes();
        var name = 'Recipe ' + new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        all[name] = buffer.slice();
        writeRecipes(all);
        if (window.VtfMotion) window.VtfMotion.toast('✓ Recipe disimpan: ' + name + ' (' + buffer.length + ' aksi)');
    }

    async function replay(steps) {
        if (!Array.isArray(steps) || !steps.length) {
            if (window.VtfMotion) window.VtfMotion.toast('Recipe kosong');
            return;
        }
        for (var i = 0; i < steps.length; i++) {
            try { await window.VtfMcp.callTool(steps[i].name, steps[i].args); } catch (e) {}
            await new Promise(function (r) { setTimeout(r, 220); });
        }
        if (window.VtfMotion) window.VtfMotion.toast('✓ Recipe diputar ulang (' + steps.length + ' aksi)');
    }

    function replayLast() {
        var all = readRecipes();
        var keys = Object.keys(all);
        if (!keys.length) {
            // recipe bawaan: avatar siap pakai
            replay([
                { name: 'avatar.create', args: {} },
                { name: 'avatar.expression', args: { preset: 'happy' } },
                { name: 'camera.focus', args: {} }
            ]);
            return;
        }
        replay(all[keys[keys.length - 1]]);
    }

    window.VtfRecipes = {
        toggleRecord: toggleRecord,
        replayLast: replayLast,
        list: readRecipes,
        play: replay
    };

    // Shortcut: Ctrl/Cmd+K
    window.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
            e.preventDefault();
            if (pal && !pal.hidden) close(); else open();
        }
    });
})();
