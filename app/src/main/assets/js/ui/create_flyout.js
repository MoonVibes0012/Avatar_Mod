/* ===== VTuber Forge — js/ui/create_flyout.js ===== */
/* Flyout variasi primitif & bone:
 *   - tekan lama 320 ms pada tombol [data-add] (atau klik kanan / Enter) membuka
 *     daftar variasi: Cube, Rounded Box, UV Sphere, Cylinder, Cone, Torus,
 *     Capsule, Plane, Bone (octahedral), Humanoid Bone.
 *   - ketuk biasa tetap menambah tipe default (perilaku lama tidak berubah).
 *   - panel diposisikan dengan clamp visualViewport supaya tidak keluar layar HP.
 *   - semua target sentuh >= 44x44 px.
 */
(function (g) {
    'use strict';

    var LONG_PRESS_MS = 320;
    var VARIANTS = {
        box: [
            { kind: 'box', label: 'Cube', desc: 'Kubus 1 m' },
            { kind: 'roundedBox', label: 'Rounded Box', desc: 'Tepi membulat' },
            { kind: 'plane', label: 'Plane', desc: 'Bidang datar' },
            { kind: 'torus', label: 'Torus', desc: 'Cincin' }
        ],
        sphere: [
            { kind: 'sphere', label: 'UV Sphere', desc: 'Bola halus' },
            { kind: 'sphere', label: 'Bola Rapat', desc: 'Segmen rendah', params: { segments: 12, rings: 8 } },
            { kind: 'capsule', label: 'Capsule', desc: 'Bola memanjang' },
            { kind: 'cone', label: 'Cone', desc: 'Kerucut' }
        ],
        cylinder: [
            { kind: 'cylinder', label: 'Cylinder', desc: 'Tabung 20 sisi' },
            { kind: 'cylinder', label: 'Tabung Halus', desc: '64 sisi', params: { segments: 64 } },
            { kind: 'cone', label: 'Cone', desc: 'Kerucut' },
            { kind: 'capsule', label: 'Capsule', desc: 'Kapsul' }
        ],
        cone: [
            { kind: 'cone', label: 'Cone', desc: 'Kerucut 20 sisi' },
            { kind: 'cone', label: 'Kerucut Halus', desc: '48 sisi', params: { segments: 48 } },
            { kind: 'cylinder', label: 'Cylinder', desc: 'Tabung' },
            { kind: 'torus', label: 'Torus', desc: 'Cincin' }
        ],
        torus: [
            { kind: 'torus', label: 'Torus', desc: 'Cincin standar' },
            { kind: 'torus', label: 'Cincin Tipis', desc: 'Tube 0.07', params: { tube: 0.07, segments: 48 } },
            { kind: 'torus', label: 'Cincin Tebal', desc: 'Tube 0.28', params: { tube: 0.28, segments: 32 } },
            { kind: 'cylinder', label: 'Cylinder', desc: 'Tabung' }
        ],
        capsule: [
            { kind: 'capsule', label: 'Capsule', desc: 'Standar' },
            { kind: 'capsule', label: 'Kapsul Panjang', desc: 'Height 1.2', params: { height: 1.2 } },
            { kind: 'sphere', label: 'UV Sphere', desc: 'Bola' },
            { kind: 'cylinder', label: 'Cylinder', desc: 'Tabung' }
        ],
        plane: [
            { kind: 'plane', label: 'Plane', desc: 'Bidang Y (lantai)' },
            { kind: 'plane', label: 'Plane XZ', desc: 'Menghadap kamera', params: { axis: 'z' } },
            { kind: 'plane', label: 'Grid 8x8', desc: 'Subdivisi 8', params: { segmentsX: 8, segmentsY: 8 } },
            { kind: 'box', label: 'Cube', desc: 'Kubus tipis' }
        ],
        bone: [
            { kind: 'bone', label: 'Bone', desc: 'Oktagonal 0.6 m' },
            { kind: 'bone', label: 'Bone Pendek', desc: '0.3 m', params: { length: 0.3 } },
            { kind: 'bone', label: 'Bone Tebal', desc: 'Radius besar', params: { radius: 0.1 } },
            { kind: 'humanoidBone', label: 'Humanoid Bone', desc: 'Standar humanoid' }
        ]
    };

    var overlay = null;
    var timer = null;
    var pressStart = 0;
    var suppressClickUntil = 0;

    function ensureOverlay() {
        if (overlay) return overlay;
        overlay = document.createElement('div');
        overlay.className = 'vtf-flyout-overlay';
        overlay.hidden = true;
        overlay.innerHTML = '<div class="vtf-flyout" role="menu" aria-label="Variasi primitif"><div class="vtf-flyout-head"><span class="vtf-flyout-title">Variasi</span><button type="button" class="vtf-flyout-close" aria-label="Tutup">✕</button></div><div class="vtf-flyout-grid" role="none"></div><div class="vtf-flyout-foot"></div></div>';
        document.body.appendChild(overlay);
        overlay.addEventListener('click', function (ev) {
            if (ev.target === overlay) close();
        });
        overlay.querySelector('.vtf-flyout-close').addEventListener('click', close);
        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape' && overlay && !overlay.hidden) close();
        });
        return overlay;
    }

    function close() {
        if (overlay) overlay.hidden = true;
    }

    function clampPosition(panel, anchorRect) {
        var vv = window.visualViewport;
        var vw = (vv && vv.width) || window.innerWidth;
        var vh = (vv && vv.height) || window.innerHeight;
        var offLeft = (vv && vv.offsetLeft) || 0;
        var offTop = (vv && vv.offsetTop) || 0;

        var margin = 10;
        // Panel tinggi (banyak varian) tidak boleh melebihi layar: batasi lalu
        // ukur ulang, supaya tombol terakhir tetap bisa disentuh.
        var maxH = vh - margin * 2;
        if (panel.offsetHeight > maxH) {
            panel.style.maxHeight = maxH + 'px';
            panel.style.overflowY = 'auto';
        }
        var w = panel.offsetWidth;
        var h = panel.offsetHeight;

        var left = anchorRect.left + anchorRect.width / 2 - w / 2;
        left = Math.max(offLeft + margin, Math.min(left, offLeft + vw - w - margin));

        var top = anchorRect.top - h - 12;
        if (top < offTop + margin) {
            top = Math.min(anchorRect.bottom + 12, offTop + vh - h - margin);
        }
        top = Math.max(offTop + margin, top);

        panel.style.left = left + 'px';
        panel.style.top = top + 'px';
    }

    function open(anchor, type) {
        var ov = ensureOverlay();
        var panel = ov.querySelector('.vtf-flyout');
        var grid = ov.querySelector('.vtf-flyout-grid');
        var foot = ov.querySelector('.vtf-flyout-foot');
        var title = ov.querySelector('.vtf-flyout-title');
        var list = VARIANTS[type] || VARIANTS.box;

        title.textContent = 'Variasi ' + type.charAt(0).toUpperCase() + type.slice(1);
        grid.innerHTML = list.map(function (v, i) {
            return '<button type="button" class="vtf-flyout-item" role="menuitem" data-idx="' + i + '">' +
                '<b>' + v.label + '</b><small>' + v.desc + '</small></button>';
        }).join('');

        foot.innerHTML = '<label class="vtf-flyout-field">Segmen <input type="number" min="3" max="128" value="' +
            (list[0].params && list[0].params.segments ? list[0].params.segments : 32) + '" data-vtf-seg></label>' +
            '<label class="vtf-flyout-field">Ring <input type="number" min="2" max="96" value="24" data-vtf-ring></label>';

        grid.querySelectorAll('.vtf-flyout-item').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var v = list[Number(btn.dataset.idx)];
                var segInput = foot.querySelector('[data-vtf-seg]');
                var ringInput = foot.querySelector('[data-vtf-ring]');
                var params = Object.assign({}, v.params || {});
                if (segInput && 'segments' in params === false && /sphere|cylinder|cone|torus|capsule/i.test(v.kind)) {
                    params.segments = Math.max(3, Math.min(128, Number(segInput.value) || 32));
                }
                if (ringInput && !params.rings && /sphere|capsule/i.test(v.kind)) {
                    params.rings = Math.max(2, Math.min(96, Number(ringInput.value) || 16));
                }
                close();
                if (typeof g.addObj === 'function') {
                    var name = v.label.replace(/\s+/g, '');
                    g.addObj(v.kind, name, { params: params });
                }
            });
        });

        ov.hidden = false;
        // Ukur dulu, baru posisikan (agar tidak berkedip di pojok).
        panel.style.left = '-9999px';
        panel.style.top = '0px';
        requestAnimationFrame(function () {
            var rect = anchor.getBoundingClientRect();
            clampPosition(panel, rect);
        });
    }

    function attach() {
        document.querySelectorAll('[data-add]').forEach(function (btn) {
            if (btn.dataset.vtfLongPress === '1') return;
            btn.dataset.vtfLongPress = '1';

            var type = btn.dataset.add;

            btn.addEventListener('pointerdown', function (ev) {
                if (ev.pointerType === 'mouse' && ev.button !== 0) return;
                pressStart = Date.now();
                clearTimeout(timer);
                timer = setTimeout(function () {
                    suppressClickUntil = Date.now() + 600;
                    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
                    open(btn, type);
                }, LONG_PRESS_MS);
            });
            ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (evt) {
                btn.addEventListener(evt, function () { clearTimeout(timer); });
            });

            btn.addEventListener('click', function (ev) {
                if (Date.now() < suppressClickUntil) {
                    ev.preventDefault();
                    ev.stopPropagation();
                }
            }, true);

            btn.addEventListener('contextmenu', function (ev) {
                ev.preventDefault();
                open(btn, type);
            });
            btn.addEventListener('keydown', function (ev) {
                if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) {
                    ev.preventDefault();
                    open(btn, type);
                }
            });
        });
    }

    window.VtfCreateFlyout = { attach: attach, open: open, close: close, variants: VARIANTS };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { setTimeout(attach, 60); });
    } else {
        setTimeout(attach, 60);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
