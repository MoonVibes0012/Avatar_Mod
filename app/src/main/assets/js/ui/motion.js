/* ===== VTuber Forge — js/ui/motion.js =====
 * Lapisan animasi kecil: toast, entrance, stagger, dan denyut status.
 * Semua efek 120–260ms supaya terasa profesional, bukan seperti slide show.
 */
(function () {
    'use strict';

    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function host() {
        var h = document.getElementById('vtfToastHost');
        if (!h) {
            h = document.createElement('div');
            h.id = 'vtfToastHost';
            document.body.appendChild(h);
        }
        return h;
    }

    var lastToast = { text: '', at: 0 };
    function toast(text, ms) {
        if (!text) return;
        var now = Date.now();
        // debounce: pesan sama dalam 800ms tidak ditumpuk
        if (text === lastToast.text && now - lastToast.at < 800) return;
        lastToast = { text: text, at: now };

        var h = host();
        var t = document.createElement('div');
        t.className = 'vtf-toast';
        t.textContent = String(text).slice(0, 160);
        h.appendChild(t);
        setTimeout(function () {
            t.classList.add('out');
            setTimeout(function () { t.remove(); }, 220);
        }, Math.max(1200, Math.min(ms || 2200, 4000)));
    }

    function enter(el) {
        if (!el || reduce) return;
        el.animate(
            [{ opacity: 0, transform: 'translateY(10px) scale(.98)' }, { opacity: 1, transform: 'none' }],
            { duration: 200, easing: 'cubic-bezier(.16,1,.3,1)' }
        );
    }

    function stagger(container, sel) {
        if (!container) return;
        var items = container.querySelectorAll(sel || ':scope > *');
        items.forEach(function (it, i) {
            it.style.animation = 'none';
            void it.offsetWidth;
            it.style.animation = 'vtf-row-in 220ms cubic-bezier(.22,.61,.36,1) both';
            it.style.animationDelay = Math.min(i * 24, 180) + 'ms';
        });
    }

    // Denyut halus pada status pill setiap teks berubah
    function watchStatus() {
        var el = document.getElementById('status');
        if (!el) return;
        var last = el.textContent;
        var obs = new MutationObserver(function () {
            var now = el.textContent;
            if (now === last) return;
            last = now;
            if (reduce) return;
            el.classList.remove('vtf-pulse');
            void el.offsetWidth;
            el.classList.add('vtf-pulse');
        });
        obs.observe(el, { childList: true, characterData: true, subtree: true });
    }

    // Panel kiri/kanan: pastikan transisi class "open" dipakai konsisten
    function watchPanels() {
        ['left', 'right'].forEach(function (id) {
            var p = document.getElementById(id);
            if (!p) return;
            var obs = new MutationObserver(function () {
                if (p.classList.contains('open') && !reduce) {
                    p.animate(
                        [{ opacity: .6, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }],
                        { duration: 220, easing: 'cubic-bezier(.16,1,.3,1)' }
                    );
                }
            });
            obs.observe(p, { attributes: true, attributeFilter: ['class'] });
        });
    }

    function init() {
        watchStatus();
        watchPanels();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    window.VtfMotion = { toast: toast, enter: enter, stagger: stagger, reduced: reduce };
})();
