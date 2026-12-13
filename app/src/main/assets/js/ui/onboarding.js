/* ===== VTuber Forge — js/ui/onboarding.js ===== */
// Kartu "Mulai dari sini" saat scene masih kosong. Menghilang otomatis begitu ada
// objek/model di scene, dan bisa ditutup permanen (diingat lewat localStorage).

(function () {
    'use strict';

    const DISMISS_KEY = 'vtf.welcome.dismissed.v1';

    function byId(id) {
        return document.getElementById(id);
    }

    function setStatus(msg) {
        const el = byId('status');
        if (el) el.textContent = msg;
    }

    function sceneHasContent() {
        const st = (typeof window.S !== 'undefined') ? window.S : null;
        if (st && Array.isArray(st.objects) && st.objects.length > 0) return true;
        // Engine adalah sumber kebenaran: objek yang dibuat lewat API/CLI/MCP
        // juga harus menutup kartu sambutan.
        if (window.VtfEngine && window.VtfEngine.scene && window.VtfEngine.scene.doc) {
            return window.VtfEngine.scene.doc.nodes.length > 0;
        }
        return false;
    }

    function isDismissed() {
        try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch (e) { return false; }
    }

    function dismiss(persist) {
        const el = byId('welcome');
        if (el) {
            el.classList.add('welcome-hide');
            setTimeout(function () { el.hidden = true; }, 220);
        }
        if (persist) {
            try { localStorage.setItem(DISMISS_KEY, '1'); } catch (e) {}
        }
    }

    function update() {
        const el = byId('welcome');
        if (!el) return;
        // Overlay loading memakai display:none dari CSS (style inline kosong),
        // jadi cek nilai efektifnya, bukan style.display.
        const loading = byId('loadingOverlay');
        if (loading) {
            const ld = window.getComputedStyle ? getComputedStyle(loading).display : loading.style.display;
            if (ld !== 'none' && !loading.classList.contains('hidden')) return;
        }

        if (sceneHasContent() || isDismissed()) {
            if (!el.hidden) dismiss(false);
            return;
        }
        el.hidden = false;
        el.classList.remove('welcome-hide');
    }

    function bind() {
        const avatar = byId('wcAvatar');
        if (avatar && avatar.dataset.vtfBound !== '1') {
            avatar.dataset.vtfBound = '1';
            avatar.onclick = function () {
                if (typeof window.createQuickAvatar !== 'function') {
                    setStatus('⚠ Modul avatar belum siap.');
                    return;
                }
                const head = window.createQuickAvatar();
                if (head) {
                    // Langsung siapkan shape wajah supaya ekspresi tidak "kosong".
                    if (window.VtfMorphStudio) {
                        try { window.VtfMorphStudio.generateFaceShapes(head); } catch (e) {}
                    }
                    dismiss(true);
                }
            };
        }

        const imp = byId('wcImport');
        if (imp && imp.dataset.vtfBound !== '1') {
            imp.dataset.vtfBound = '1';
            imp.onclick = function () {
                const f = byId('file');
                if (f) f.click();
            };
        }

        const prim = byId('wcPrimitive');
        if (prim && prim.dataset.vtfBound !== '1') {
            prim.dataset.vtfBound = '1';
            prim.onclick = function () {
                const menu = byId('parts');
                if (menu) menu.click();
                setStatus('Pilih objek di bagian "Primitif & Bone".');
            };
        }

        const close = byId('wcClose');
        if (close && close.dataset.vtfBound !== '1') {
            close.dataset.vtfBound = '1';
            close.onclick = function () { dismiss(true); };
        }
    }

    function start() {
        bind();
        update();
        // Amati perubahan DOM scene (tree & status) untuk tahu kapan scene terisi.
        const tree = byId('tree');
        if (tree && window.MutationObserver) {
            new MutationObserver(update).observe(tree, { childList: true, subtree: true, characterData: true });
        }
        setInterval(update, 1200);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

    window.VtfWelcome = { update: update, dismiss: dismiss };
})();
