/* ===== VTuber Forge — js/ui/boot.js ===== */
// Inisialisasi UI utama: render panel kiri & kanan, buka/tutup sheet, swipe-to-close,
// dan re-bind seluruh kontrol subsistem.
//
// Catatan desain: seluruh tampilan (warna, posisi, ukuran, blur) DIATUR oleh css/style.css.
// Modul ini hanya mengurus STATE (kelas `mobile-open`, `aria-expanded`, backdrop) supaya
// tidak ada lagi style inline `!important` yang menimpa stylesheet.

(function () {
    'use strict';

    const panelStates = {
        left: false,
        right: false
    };

    const SHEET_CLOSE_DISTANCE = 96;
    const SHEET_CLOSE_VELOCITY = 0.65;

    /**
     * Mengambil elemen DOM berdasarkan ID secara aman.
     */
    function byId(id) {
        try {
            return document.getElementById(id);
        } catch (e) {
            return null;
        }
    }

    /**
     * Memperbarui teks status pada elemen #status jika tersedia.
     */
    function setBootStatus(msg) {
        try {
            const el = byId('status');
            if (el) el.textContent = msg;
        } catch (e) {}
    }

    /**
     * Menyelaraskan atribut aria-expanded pada tombol pemicu panel.
     */
    function syncTriggerAria() {
        const anyOpen = !!(panelStates.left || panelStates.right);
        const parts = byId('parts');
        const inspector = byId('inspector');
        if (parts) parts.setAttribute('aria-expanded', panelStates.left ? 'true' : 'false');
        if (inspector) inspector.setAttribute('aria-expanded', panelStates.right ? 'true' : 'false');
        if (parts) parts.classList.toggle('on', panelStates.left);
        if (inspector) inspector.classList.toggle('on', panelStates.right);
        document.body.classList.toggle('panel-open', anyOpen);
        document.body.dataset.panel = panelStates.right ? 'right' : (panelStates.left ? 'left' : '');
    }

    /**
     * Menerapkan status buka/tutup panel. Hanya kelas yang diubah — animasi milik CSS.
     */
    function applyPanelVisual(panelId, open) {
        const panel = byId(panelId);
        if (!panel) return;
        const wantOpen = !!open;
        panelStates[panelId] = wantOpen;

        try {
            panel.classList.toggle('mobile-open', wantOpen);
            panel.classList.toggle('open', wantOpen);
            panel.setAttribute('aria-hidden', wantOpen ? 'false' : 'true');
            panel.style.removeProperty('transform');
            if (wantOpen) {
                panel.scrollTop = 0;
                const body = panel.querySelector('.panel-body');
                if (body) body.scrollTop = 0;
            }
        } catch (e) {}
    }

    /**
     * Mengatur status buka/tutup panel sekaligus menyinkronkan backdrop, aria, dan status teks.
     */
    function setPanelOpen(panelId, open, announce) {
        if (panelId !== 'left' && panelId !== 'right') return;
        const wantOpen = !!open;
        applyPanelVisual(panelId, wantOpen);

        const backdrop = byId('panelBackdrop');
        if (backdrop) {
            const anyOpen = !!(panelStates.left || panelStates.right);
            backdrop.hidden = !anyOpen;
        }

        syncTriggerAria();

        // Panel inspeksi menampilkan angka yang bergantung pada objek terpilih.
        // Segarkan tepat saat panel dibuka supaya tidak pernah menampilkan
        // data objek sebelumnya (bug "angka basi" pada inspector tambahan).
        if (wantOpen && panelId === 'right' && window.VtfInspector
            && typeof window.VtfInspector.refresh === 'function') {
            try { window.VtfInspector.refresh(); } catch (e) {}
        }

        if (announce) {
            setBootStatus(
                (panelId === 'left' ? 'Panel MENU: ' : 'Panel INSPECT: ') + (wantOpen ? 'TERBUKA' : 'DITUTUP')
            );
        }
    }

    /**
     * Menukar status panel aktif dan menutup panel berlawanan jika salah satu dibuka.
     */
    function togglePanel(panelId) {
        if (panelId !== 'left' && panelId !== 'right') return;
        const nextOpen = !panelStates[panelId];
        const otherId = panelId === 'left' ? 'right' : 'left';
        if (nextOpen) {
            setPanelOpen(otherId, false, false);
        }
        setPanelOpen(panelId, nextOpen, true);
    }

    function closeAllPanels(announce) {
        setPanelOpen('left', false, false);
        setPanelOpen('right', false, false);
        if (announce) setBootStatus('Panel ditutup.');
    }

    window.__vtfSetPanel = function (id, open) { setPanelOpen(id, open, true); };
    window.__vtfTogglePanel = togglePanel;

    /**
     * Mengikat geser-ke-bawah pada gagang sheet & header panel untuk menutup panel.
     * Hanya area header/gagang yang menangkap sentuhan, jadi scroll isi panel tetap normal.
     */
    function bindSheetDrag(panelId) {
        const panel = byId(panelId);
        if (!panel || panel.dataset.vtfDragBound === '1') return;
        panel.dataset.vtfDragBound = '1';

        const handles = [panel.querySelector('.sheet-grab'), panel.querySelector('.panel-header')].filter(Boolean);
        if (!handles.length) return;

        let startY = 0;
        let lastY = 0;
        let lastT = 0;
        let dragging = false;
        let offset = 0;

        function onStart(ev) {
            if (!panel.classList.contains('mobile-open')) return;
            const touch = ev.touches && ev.touches[0];
            if (!touch) return;
            dragging = true;
            offset = 0;
            startY = touch.clientY;
            lastY = startY;
            lastT = ev.timeStamp || Date.now();
            panel.style.transition = 'none';
        }

        function onMove(ev) {
            if (!dragging) return;
            const touch = ev.touches && ev.touches[0];
            if (!touch) return;
            offset = Math.max(0, touch.clientY - startY);
            if (offset > 0) {
                if (ev.cancelable) ev.preventDefault();
                panel.style.transform = 'translateY(' + offset.toFixed(1) + 'px)';
            }
            lastY = touch.clientY;
            lastT = ev.timeStamp || Date.now();
        }

        function onEnd(ev) {
            if (!dragging) return;
            dragging = false;
            panel.style.transition = '';
            panel.style.removeProperty('transform');

            const touch = (ev.changedTouches && ev.changedTouches[0]) || null;
            const endY = touch ? touch.clientY : lastY;
            const endT = ev.timeStamp || Date.now();
            const dt = Math.max(1, endT - lastT);
            const velocity = (endY - lastY) / dt;

            if (offset > SHEET_CLOSE_DISTANCE || velocity > SHEET_CLOSE_VELOCITY) {
                setPanelOpen(panelId, false, true);
            }
        }

        handles.forEach(function (handle) {
            handle.addEventListener('touchstart', onStart, { passive: true });
            handle.addEventListener('touchmove', onMove, { passive: false });
            handle.addEventListener('touchend', onEnd, { passive: true });
            handle.addEventListener('touchcancel', onEnd, { passive: true });
        });
    }

    /**
     * Mengikat ulang seluruh kontrol subsistem setelah template panel dirender atau diperbarui.
     */
    function rebindSubSystems() {
        const binders = [
            function () {
                if (typeof window.__vtfBindCreateControls === 'function') window.__vtfBindCreateControls();
            },
            function () {
                if (typeof window.__vtfBindFileImport === 'function') window.__vtfBindFileImport();
            },
            function () {
                if (typeof window.__vtfBindExportControls === 'function') window.__vtfBindExportControls();
            },
            function () {
                if (typeof window.__vtfBindTransformInputs === 'function') window.__vtfBindTransformInputs();
            },
            function () {
                if (typeof window.__vtfBindMaterialInputs === 'function') window.__vtfBindMaterialInputs();
            },
            function () {
                if (typeof window.__vtfBindMotionControls === 'function') window.__vtfBindMotionControls();
            },
            function () {
                if (typeof window.__vtfBindExpressionControls === 'function') window.__vtfBindExpressionControls();
            },
            function () {
                if (typeof window.__vtfBindFaceControls === 'function') window.__vtfBindFaceControls();
            },
            function () {
                if (typeof window.__vtfBindSmoothControls === 'function') window.__vtfBindSmoothControls();
            },
            function () {
                if (typeof window.__vtfBindSplitControls === 'function') window.__vtfBindSplitControls();
            },
            function () {
                if (typeof window.__vtfBindBoneControls === 'function') window.__vtfBindBoneControls();
            },
            function () {
                if (typeof window.__vtfBindDriverControls === 'function') window.__vtfBindDriverControls();
            },
            function () {
                if (typeof window.setupVertexEditing === 'function' && window.S && window.S.selected) {
                    window.setupVertexEditing();
                }
            },
            function () {
                if (typeof window.__vtfBindToolbarControls === 'function') window.__vtfBindToolbarControls();
            },
            function () {
                if (window.VtfSceneOps && typeof window.VtfSceneOps.bindButtons === 'function') {
                    window.VtfSceneOps.bindButtons();
                }
            },
            function () {
                if (window.AnatomyBridgeUI && typeof window.AnatomyBridgeUI.refresh === 'function') {
                    window.AnatomyBridgeUI.refresh();
                }
            }
        ];

        for (let i = 0; i < binders.length; i++) {
            try {
                binders[i]();
            } catch (e) {
                console.warn('Rebind subsystem warning:', e);
            }
        }
    }
    window.__vtfRebindSubSystems = rebindSubSystems;

    /**
     * Mendaftarkan event delegation untuk tombol toggle panel, tombol tutup, backdrop, dan Escape.
     */
    function bindDelegatedPanelTriggers() {
        if (window.__vtfPanelDelegationBound) return;
        window.__vtfPanelDelegationBound = true;

        document.addEventListener('click', function (e) {
            const target = e && e.target && typeof e.target.closest === 'function' ? e.target : null;
            if (!target) return;

            if (target.closest('#parts')) {
                e.preventDefault();
                togglePanel('left');
                return;
            }
            if (target.closest('#inspector')) {
                e.preventDefault();
                togglePanel('right');
                return;
            }
            const closeBtn = target.closest('.btn-close-panel');
            if (closeBtn) {
                e.preventDefault();
                const panelId = closeBtn.getAttribute('data-panel');
                if (panelId) setPanelOpen(panelId, false, true);
                return;
            }
            if (target.closest('#panelBackdrop')) {
                closeAllPanels(true);
            }
        }, true);

        document.addEventListener('keydown', function (e) {
            if (!e || e.key !== 'Escape') return;
            if (panelStates.left || panelStates.right) {
                e.preventDefault();
                closeAllPanels(true);
            }
        });
    }

    /**
     * Menjalankan proses inisialisasi UI utama aplikasi.
     */
    function bootUi() {
        try {
            bindDelegatedPanelTriggers();
            bindSheetDrag('left');
            bindSheetDrag('right');

            if (typeof window.renderPanelsTemplates === 'function') {
                window.renderPanelsTemplates();
            }

            const debugBtn = byId('btnDebug');
            if (debugBtn && debugBtn.dataset.vtfBootBound !== '1') {
                debugBtn.dataset.vtfBootBound = '1';
                debugBtn.addEventListener('click', function () {
                    const dbgEl = byId('debugOverlay');
                    if (!dbgEl) return;
                    const nextShow = dbgEl.style.display !== 'block';
                    dbgEl.style.display = nextShow ? 'block' : 'none';
                    debugBtn.classList.toggle('on', nextShow);
                });
            }

            setPanelOpen('left', false, false);
            setPanelOpen('right', false, false);

            rebindSubSystems();
            setBootStatus('Siap!');
        } catch (err) {
            console.error('Boot UI error:', err);
            setBootStatus('⚠ Gagal memuat UI: ' + (err && err.message ? err.message : String(err)));
        }
    }

    // Segarkan inspector tambahan selama panel kanan terbuka. Interval dipakai
    // karena pemilihan objek terjadi di dalam engine (pick viewport), bukan di
    // event DOM yang bisa didengar langsung dari sini.
    setInterval(function () {
        var right = byId('right');
        if (!right || !right.classList.contains('mobile-open')) return;
        if (window.VtfInspector && typeof window.VtfInspector.refresh === 'function') {
            try { window.VtfInspector.refresh(); } catch (e) {}
        }
    }, 1200);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootUi);
    } else {
        bootUi();
    }

    window.__vtfBootUi = bootUi;
})();
