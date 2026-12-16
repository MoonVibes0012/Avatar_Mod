/* ===== VTuber Forge — js/ui/tooltip.js =====
 * Tooltip in-app untuk tombol ikon (toolbar atas, dock, panel).
 *
 * Kenapa bukan atribut `title`: WebView Android tidak menampilkan tooltip
 * bawaan saat sentuh, jadi penjelasan tombol hilang sama sekali di HP.
 * Di sini tooltip muncul pada tekan-lama (420 ms) dan pada hover/fokus
 * (desktop & keyboard), diposisikan di atas elemen dan dijepit ke viewport.
 */
(function () {
    'use strict';

    var HOLD_MS = 420;
    var bubble = null;
    var timer = 0;
    var current = null;

    function ensure() {
        if (bubble && bubble.isConnected) return bubble;
        bubble = document.createElement('div');
        bubble.className = 'vtip';
        bubble.setAttribute('role', 'tooltip');
        bubble.setAttribute('aria-hidden', 'true');
        document.body.appendChild(bubble);
        return bubble;
    }

    function labelOf(el) {
        var text = el.getAttribute('data-tip') || el.getAttribute('aria-label') || '';
        var key = el.getAttribute('data-key') || '';
        if (key) text += '||' + key;
        return text;
    }

    function show(el) {
        var raw = labelOf(el);
        if (!raw) return;
        var parts = raw.split('||');
        var tip = parts[0];
        var key = parts[1] || '';

        var b = ensure();
        b.textContent = tip;
        if (key) {
            var k = document.createElement('kbd');
            k.textContent = key;
            b.appendChild(document.createTextNode(' '));
            b.appendChild(k);
        }

        var r = el.getBoundingClientRect();
        b.classList.add('show');
        b.setAttribute('aria-hidden', 'false');

        var bw = b.offsetWidth;
        var bh = b.offsetHeight;
        var left = r.left + r.width / 2 - bw / 2;
        left = Math.max(8, Math.min(left, window.innerWidth - bw - 8));
        var top = r.bottom + 6;
        if (top + bh > window.innerHeight - 8) top = r.top - bh - 6;
        b.style.left = Math.round(left) + 'px';
        b.style.top = Math.round(Math.max(8, top)) + 'px';
        current = el;
    }

    function hide() {
        clearTimeout(timer);
        timer = 0;
        if (!bubble) return;
        bubble.classList.remove('show');
        bubble.setAttribute('aria-hidden', 'true');
        current = null;
    }

    function targetOf(e) {
        var t = e.target;
        if (!t || typeof t.closest !== 'function') return null;
        // Hanya elemen yang memang meminta tooltip. Memakai [aria-label] sebagai
        // pemicu membuat dialog dan panel ikut memunculkan balon di tengah layar.
        return t.closest('[data-tip]');
    }

    function bind() {
        document.addEventListener('pointerdown', function (e) {
            var el = targetOf(e);
            if (!el) { hide(); return; }
            clearTimeout(timer);
            timer = setTimeout(function () { show(el); }, HOLD_MS);
        }, { passive: true });

        ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
            document.addEventListener(ev, hide, { passive: true });
        });

        document.addEventListener('scroll', hide, { passive: true, capture: true });

        document.addEventListener('mouseover', function (e) {
            var el = targetOf(e);
            if (!el || el === current) return;
            clearTimeout(timer);
            timer = setTimeout(function () { show(el); }, 260);
        });

        document.addEventListener('mouseout', function (e) {
            var el = targetOf(e);
            if (el) hide();
        });

        document.addEventListener('focusin', function (e) {
            var el = targetOf(e);
            if (el) show(el);
        });
        document.addEventListener('focusout', hide);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }

    window.VtfTooltip = { show: show, hide: hide };
})();
