/* ===== VTuber Forge — js/ui/skill_manager.js =====
 * Skill Manager: panel untuk melihat, mencari, menonaktifkan, dan menguji
 * seluruh skill NLU (js/ai/llm_skills.js) tanpa menulis kode.
 *
 * Dibuka dari: chat ("skill apa saja"), Command Palette, atau
 *   window.VtfSkillManager.open();
 *
 * Panel memakai DOM biasa + CSS inline supaya tetap ringan di WebView dan
 * tidak menambah dependensi. Semua aksi lewat MCP (`VtfMcp.callTool`), jadi
 * sama persis dengan jalur yang dipakai AI lokal.
 */
(function (g) {
    'use strict';

    var root = null;
    var activeGroup = 'semua';
    var query = '';

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function ensureStyle() {
        if (document.getElementById('vtf-sm-style')) return;
        var st = document.createElement('style');
        st.id = 'vtf-sm-style';
        st.textContent = [
            '.vtf-sm{position:fixed;inset:0;z-index:9998;background:rgba(4,6,10,.72);backdrop-filter:blur(6px);display:flex;align-items:flex-end;justify-content:center;font-family:system-ui,-apple-system,sans-serif}',
            '.vtf-sm-box{width:100%;max-width:520px;max-height:86vh;background:#0d1119;border:1px solid #24304a;border-radius:18px 18px 0 0;display:flex;flex-direction:column;color:#e7ecf7;box-shadow:0 -20px 60px rgba(0,0,0,.6)}',
            '.vtf-sm-head{display:flex;align-items:center;gap:10px;padding:16px 18px 10px}',
            '.vtf-sm-title{font-size:16px;font-weight:700;flex:1}',
            '.vtf-sm-close{width:40px;height:40px;border-radius:12px;border:1px solid #2b3652;background:#141a26;color:#cbd5e8;font-size:16px}',
            '.vtf-sm-sub{padding:0 18px 10px;font-size:12px;color:#8b97b3}',
            '.vtf-sm-search{margin:0 18px 10px;padding:11px 13px;border-radius:12px;border:1px solid #26314a;background:#111725;color:#e7ecf7;font-size:14px;min-height:44px}',
            '.vtf-sm-chips{display:flex;gap:8px;padding:0 18px 10px;overflow-x:auto}',
            '.vtf-sm-chip{flex:0 0 auto;padding:8px 12px;border-radius:999px;border:1px solid #2b3652;background:#131a28;color:#aab6cf;font-size:12px;min-height:36px}',
            '.vtf-sm-chip.on{background:#1b3550;border-color:#2f6f9e;color:#bfe6ff}',
            '.vtf-sm-list{overflow-y:auto;padding:0 12px 18px}',
            '.vtf-sm-row{padding:11px 10px;border-radius:12px;margin:6px 6px;background:#111825;border:1px solid #1d2637}',
            '.vtf-sm-row.off{opacity:.45}',
            '.vtf-sm-row-top{display:flex;align-items:center;gap:10px}',
            '.vtf-sm-name{font-size:14px;font-weight:600;flex:1}',
            '.vtf-sm-id{font-size:11px;color:#7f8ba6;font-family:ui-monospace,monospace}',
            '.vtf-sm-desc{font-size:12px;color:#9aa6c0;margin-top:4px;line-height:1.45}',
            '.vtf-sm-actions{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}',
            '.vtf-sm-btn{padding:8px 12px;border-radius:10px;border:1px solid #2b3652;background:#16203200;background-color:#162032;color:#cfe0ff;font-size:12px;min-height:36px}',
            '.vtf-sm-btn:active{background:#1e2c46}',
            '.vtf-sm-toggle{width:46px;height:26px;border-radius:999px;border:1px solid #2b3652;background:#1a2233;position:relative}',
            '.vtf-sm-toggle.on{background:#1f5f7a;border-color:#2f8fae}',
            '.vtf-sm-toggle span{position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:999px;background:#dfe8f8;transition:left .15s}',
            '.vtf-sm-toggle.on span{left:22px;background:#bff0ff}',
            '.vtf-sm-out{margin:0 18px 16px;padding:10px 12px;border-radius:10px;background:#0a0f18;border:1px solid #1e2a3f;color:#9fe3c0;font-size:12px;font-family:ui-monospace,monospace;max-height:120px;overflow:auto;white-space:pre-wrap}'
        ].join('');
        document.head.appendChild(st);
    }

    function close() {
        if (root && root.parentNode) root.parentNode.removeChild(root);
        root = null;
    }

    function open() {
        if (!g.VtfSkills) {
            if (g.vtfNotify) g.vtfNotify('Skill Registry belum dimuat.', 'error');
            return null;
        }
        close();
        ensureStyle();
        root = el('div', 'vtf-sm');
        var box = el('div', 'vtf-sm-box');
        var head = el('div', 'vtf-sm-head');
        head.appendChild(el('div', 'vtf-sm-title', 'Skill Manager'));
        var closeBtn = el('button', 'vtf-sm-close', '✕');
        closeBtn.onclick = close;
        head.appendChild(closeBtn);
        box.appendChild(head);
        var desc = g.VtfSkills.describe();
        box.appendChild(el('div', 'vtf-sm-sub', desc.count + ' skill · ' + Object.keys(desc.groups).length + ' grup · 100% offline'));

        var search = el('input', 'vtf-sm-search');
        search.placeholder = 'Cari skill… (mis. panggung, ekspresi)';
        search.oninput = function () { query = search.value.toLowerCase(); renderList(listBox); };
        box.appendChild(search);

        var chips = el('div', 'vtf-sm-chips');
        var groups = ['semua'].concat(Object.keys(desc.groups).sort());
        groups.forEach(function (gr) {
            var c = el('button', 'vtf-sm-chip' + (activeGroup === gr ? ' on' : ''), gr);
            c.onclick = function () {
                activeGroup = gr;
                Array.prototype.forEach.call(chips.children, function (n) { n.className = 'vtf-sm-chip'; });
                c.className = 'vtf-sm-chip on';
                renderList(listBox);
            };
            chips.appendChild(c);
        });
        box.appendChild(chips);

        var listBox = el('div', 'vtf-sm-list');
        box.appendChild(listBox);
        renderList(listBox);
        root.appendChild(box);
        root.addEventListener('click', function (e) { if (e.target === root) close(); });
        document.body.appendChild(root);
        return root;
    }

    function renderList(listBox) {
        if (!listBox || !g.VtfSkills) return;
        listBox.innerHTML = '';
        var rows = g.VtfSkills.list(activeGroup === 'semua' ? null : activeGroup).filter(function (s) {
            if (!query) return true;
            return (s.id + ' ' + s.title + ' ' + s.desc + ' ' + (s.examples || []).join(' ')).toLowerCase().indexOf(query) !== -1;
        });
        if (!rows.length) {
            listBox.appendChild(el('div', 'vtf-sm-sub', 'Tidak ada skill yang cocok.'));
            return;
        }
        rows.forEach(function (s) {
            var row = el('div', 'vtf-sm-row' + (s.enabled ? '' : ' off'));
            var top = el('div', 'vtf-sm-row-top');
            var nameWrap = el('div', 'vtf-sm-name');
            nameWrap.appendChild(el('div', '', s.title));
            nameWrap.appendChild(el('div', 'vtf-sm-id', s.id + (s.tool ? ' → ' + s.tool : '')));
            top.appendChild(nameWrap);
            var tg = el('button', 'vtf-sm-toggle' + (s.enabled ? ' on' : ''));
            tg.appendChild(el('span'));
            tg.title = s.enabled ? 'Nonaktifkan' : 'Aktifkan';
            tg.onclick = function () {
                var now = g.VtfSkills.setEnabled(s.id, !s.enabled);
                s.enabled = now;
                tg.className = 'vtf-sm-toggle' + (now ? ' on' : '');
                row.className = 'vtf-sm-row' + (now ? '' : ' off');
            };
            top.appendChild(tg);
            row.appendChild(top);
            row.appendChild(el('div', 'vtf-sm-desc', s.desc));

            var actions = el('div', 'vtf-sm-actions');
            (s.examples || []).slice(0, 2).forEach(function (ex) {
                var b = el('button', 'vtf-sm-btn', '“' + ex + '”');
                b.onclick = function () { runText(ex); };
                actions.appendChild(b);
            });
            row.appendChild(actions);
            listBox.appendChild(row);
        });
    }

    function runText(text) {
        if (!g.VtfLocalAi) return;
        var out = root && root.querySelector('.vtf-sm-out');
        if (!out) {
            out = el('div', 'vtf-sm-out', '');
            if (root) root.querySelector('.vtf-sm-box').appendChild(out);
        }
        out.textContent = '⏳ ' + text;
        g.VtfLocalAi.chat(text).then(function (r) {
            out.textContent = '▶ ' + text + '\n' + (r && r.reply ? r.reply : '(selesai)');
        }).catch(function (e) {
            out.textContent = '⚠ ' + (e && e.message ? e.message : e);
        });
    }

    g.VtfSkillManager = { open: open, close: close, isOpen: function () { return !!root; } };
})(typeof globalThis !== 'undefined' ? globalThis : this);
