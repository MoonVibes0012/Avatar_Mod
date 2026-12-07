/* ===== VTuber Forge — js/core/debug.js ===== */
// Debug console overlay, bridge ke Android, dan global error handlers

(function () {
    'use strict';

    const allLogs = Array.isArray(window.allLogs) ? window.allLogs: [];
    window.allLogs = allLogs;

    function setDebugStatus(msg) {
        const el = document.getElementById('status');
        if (el) el.textContent = msg;
    }

    function getDebugOverlay() {
        return document.getElementById('debugOverlay');
    }

    function fallbackEscapeHtml(str) {
        return String(str === undefined || str === null ? '': str).replace(/[&<>"']/g, c => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
            }[c]));
            }

            function dbg(msg) {
            const now = new Date();
            const ts = now.toTimeString().split(' ')[0] + '.' + String(now.getMilliseconds()).padStart(3, '0');
            const line = `[${ts}] ${msg}`;
            allLogs.push(line);
            if (allLogs.length > 500) {
                allLogs.splice(0, allLogs.length - 500);
            }

            if (typeof console !== 'undefined' && typeof console.log === 'function') {
                try {
                    console.log(line);
                } catch (e) {}
            }

            if (window.AndroidBridge && typeof window.AndroidBridge.log === 'function') {
                try {
                    window.AndroidBridge.log(line);
                } catch (e) {
                    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
                        try {
                            console.warn('AndroidBridge.log failed:', e.message);
                        } catch (ignored) {}
                    }
                }
            }

            const dbgEl = getDebugOverlay();
            if (dbgEl) {
                try {
                    const safeEscape = typeof window.escapeHtml === 'function'
                    ? window.escapeHtml: fallbackEscapeHtml;
                    dbgEl.innerHTML += safeEscape(line) + '<br>';
                    dbgEl.scrollTop = dbgEl.scrollHeight;
                } catch (e) {}
            }
            }
            window.dbg = dbg;

            function toggleDebug(forceState) {
            const dbgEl = getDebugOverlay();
            if (!dbgEl) return;
            const currentlyVisible = dbgEl.style.display === 'block';
            const nextVisible = (typeof forceState === 'boolean') ? forceState: !currentlyVisible;
            dbgEl.style.display = nextVisible ? 'block': 'none';

            const dbgBtn = document.getElementById('btnDebug');
            if (dbgBtn) dbgBtn.classList.toggle('active', nextVisible);

            if (nextVisible) {
                dbgEl.scrollTop = dbgEl.scrollHeight;
                setDebugStatus("Debug overlay ON — klik lagi untuk sembunyikan");
            } else {
                setDebugStatus("Debug overlay OFF");
            }
            }
            window.toggleDebug = toggleDebug;

            window.handleAndroidBack = function () {
            const dbgEl = getDebugOverlay();
            if (dbgEl && dbgEl.style.display === 'block') {
                toggleDebug(false);
                return true;
            }

            const leftPanel = document.getElementById('left');
            const rightPanel = document.getElementById('right');
            const leftOpen = !!(leftPanel && leftPanel.classList.contains('mobile-open'));
            const rightOpen = !!(rightPanel && rightPanel.classList.contains('mobile-open'));

            if (leftOpen || rightOpen) {
                if (typeof window.__vtfSetPanel === 'function') {
                    if (leftOpen) window.__vtfSetPanel('left', false);
                    if (rightOpen) window.__vtfSetPanel('right', false);
                } else {
                    if (leftPanel) leftPanel.classList.remove('mobile-open');
                    if (rightPanel) rightPanel.classList.remove('mobile-open');
                    const backdrop = document.getElementById('panelBackdrop');
                    if (backdrop) backdrop.hidden = true;
                }
                return true;
            }

            if (window.AndroidBridge && typeof window.AndroidBridge.exitApp === 'function') {
                window.AndroidBridge.exitApp();
                return true;
            }

            return false;
            };

            window.addEventListener('error', function (e) {
            const msg = `UNCAUGHT ERROR: ${e.message || 'Unknown error'} at ${(e.filename || 'unknown')}:${e.lineno || 0}:${e.colno || 0}`;
            dbg(msg);
            setDebugStatus("⚠ Error: " + (e.message || 'Terjadi kesalahan'));
            });

            window.addEventListener('unhandledrejection', function (e) {
            const reason = e && e.reason ? (e.reason.message || String(e.reason)): 'Unknown rejection';
            dbg("UNHANDLED PROMISE: " + reason);
            setDebugStatus("⚠ Promise Error: " + reason);
            });

            dbg("=== debug.js LOADED ===");

            // === INSTRUMENTASI PERFORMA (HAPUS SETELAH DIAGNOSIS) ===
            // Aktifkan dengan: window.__vtfPerfEnabled = true
            // Dump hasil: window.__vtfPerfDump()
            // Reset: window.__vtfPerfReset()
            const PERF_MAX_SAMPLES = 2000;
            window.__vtfPerfLog = window.__vtfPerfLog || [];
            window.__vtfPerfEnabled = false;
            window.__vtfPerfScenario = 'unset';

            window.__vtfPerfPush = function (sample) {
            if (!window.__vtfPerfEnabled) return;
            const log = window.__vtfPerfLog;
            if (log.length >= PERF_MAX_SAMPLES) {
                log.splice(0, log.length - PERF_MAX_SAMPLES + 1);
            }
            log.push({
                t: performance.now(),
                s: window.__vtfPerfScenario,
                k: sample.k,
                v: sample.v
            });
            };

            window.__vtfPerfDump = function () {
            const log = window.__vtfPerfLog || [];
            if (log.length === 0) return '[]';
            // Ringkas: hitung rata-rata per (scenario, kind)
            const groups = {};
            for (let i = 0; i < log.length; i++) {
                const e = log[i];
                const key = e.s + '|' + e.k;
                if (!groups[key]) groups[key] = {
                    scenario: e.s,
                    kind: e.k,
                    values: []
                };
                groups[key].values.push(e.v);
            }
            const summary = Object.keys(groups).map(function (key) {
                const g = groups[key];
                const v = g.values.slice().sort(function (a, b) {
                    return a - b;
                });
                const n = v.length;
                const sum = v.reduce(function (a, b) {
                    return a + b;
                }, 0);
                return {
                    scenario: g.scenario,
                    kind: g.kind,
                    count: n,
                    avg: n > 0 ? sum / n: 0,
                    p50: n > 0 ? v[Math.floor(n * 0.5)]: 0,
                    p95: n > 0 ? v[Math.min(n - 1, Math.floor(n * 0.95))]: 0,
                    min: n > 0 ? v[0]: 0,
                    max: n > 0 ? v[n - 1]: 0
                };
            });
            return JSON.stringify(summary, null, 2);
            };

            window.__vtfPerfReset = function () {
            window.__vtfPerfLog = [];
            };
            // === END INSTRUMENTASI PERFORMA ===
            })();