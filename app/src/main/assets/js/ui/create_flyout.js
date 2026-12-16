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
    /* Daftar variasi. Setiap entri HARUS menghasilkan geometri yang berbeda
     * (vertex, indeks, atau bounds) — dulu beberapa entri hanya mengganti nama
     * tetapi memanggil builder yang sama persis. `tests/test_primitive_variants.js`
     * mengunci janji ini.
     */
    var VARIANTS = {
        box: [
            { kind: 'box', label: 'Cube', desc: 'Kubus 1 m' },
            { kind: 'roundedBox', label: 'Rounded Box', desc: 'Tepi membulat 0.08' },
            { kind: 'box', label: 'Panel', desc: 'Tipis 2 x 1.2 x 0.12', params: { width: 2, height: 1.2, depth: 0.12 } },
            { kind: 'box', label: 'Bata', desc: '2 x 0.9 x 0.6', params: { width: 2, height: 0.9, depth: 0.6 } }
        ],
        sphere: [
            { kind: 'sphere', label: 'UV Sphere', desc: '32 x 16 segmen' },
            { kind: 'sphere', label: 'Bola Rapat', desc: '12 x 8 segmen', params: { segments: 12, rings: 8 } },
            { kind: 'sphere', label: 'Setengah Bola', desc: 'Kubah dengan alas', params: { hemisphere: true } },
            { kind: 'sphere', label: 'Bola Halus', desc: '48 x 32 segmen', params: { segments: 48, rings: 32 } }
        ],
        cylinder: [
            { kind: 'cylinder', label: 'Cylinder', desc: '20 sisi, bertutup' },
            { kind: 'cylinder', label: 'Tabung Halus', desc: '64 sisi', params: { segments: 64 } },
            { kind: 'cylinder', label: 'Tabung Berongga', desc: 'Tanpa tutup', params: { openEnded: true } },
            { kind: 'cylinder', label: 'Pipa Tipis', desc: 'Radius 0.22', params: { radiusTop: 0.22, radiusBottom: 0.22 } }
        ],
        cone: [
            { kind: 'cone', label: 'Cone', desc: 'Kerucut 20 sisi' },
            { kind: 'cone', label: 'Frustum', desc: 'Terpancung, puncak 0.3', params: { topRadius: 0.3 } },
            { kind: 'cone', label: 'Piramida', desc: '4 sisi', params: { segments: 4 } },
            { kind: 'cone', label: 'Kerucut Halus', desc: '48 sisi', params: { segments: 48 } }
        ],
        torus: [
            { kind: 'torus', label: 'Torus', desc: 'Cincin standar' },
            { kind: 'torus', label: 'Cincin Tipis', desc: 'Tube 0.07', params: { tube: 0.07, segments: 48 } },
            { kind: 'torus', label: 'Cincin Tebal', desc: 'Tube 0.28', params: { tube: 0.28, segments: 32 } },
            { kind: 'torus', label: 'Cincin Besar', desc: 'Radius 0.9', params: { radius: 0.9 } }
        ],
        capsule: [
            { kind: 'capsule', label: 'Capsule', desc: 'Tinggi 0.8' },
            { kind: 'capsule', label: 'Kapsul Panjang', desc: 'Tinggi 1.4', params: { height: 1.4 } },
            { kind: 'capsule', label: 'Kapsul Pendek', desc: 'Tinggi 0.4', params: { height: 0.4 } },
            { kind: 'capsule', label: 'Kapsul Gemuk', desc: 'Radius 0.45', params: { radius: 0.45 } }
        ],
        plane: [
            { kind: 'plane', label: 'Plane XY', desc: 'Menghadap kamera', params: { axis: 'z' } },
            { kind: 'plane', label: 'Plane Lantai', desc: 'Datar, normal ke atas', params: { axis: 'y' } },
            { kind: 'plane', label: 'Plane Samping', desc: 'Normal ke samping', params: { axis: 'x' } },
            { kind: 'plane', label: 'Grid 8 x 8', desc: 'Subdivisi 8', params: { axis: 'y', segmentsX: 8, segmentsY: 8 } }
        ],
        bone: [
            { kind: 'bone', label: 'Bone', desc: 'Oktagonal 0.6 m' },
            { kind: 'bone', label: 'Humanoid Bone', desc: '0.9 m + sendi', params: { shape: 'humanoid', length: 0.9 } },
            { kind: 'bone', label: 'Bone Punggung', desc: 'Rantai tiga ruas', params: { shape: 'backbone', length: 1.2 } },
            { kind: 'bone', label: 'Bone Kecil', desc: '0.25 m', params: { length: 0.25, radius: 0.03 } }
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
