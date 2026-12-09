/* ===== VTuber Forge — js/io/native_pick.js =====
 * Jembatan event `nativeFilePicked` dari Kotlin (WebViewBridge) ke pipeline import editor.
 * Tanpa file ini, hasil native picker dikirim ke JS tetapi tidak ada konsumen (jalur buntu).
 * Payload: { fileName, mimeType, base64Data, sizeBytes }.
 */
(function () {
    'use strict';

    function base64ToUint8Array(b64) {
        const raw = atob(String(b64 || '').replace(/\s+/g, ''));
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) {
            bytes[i] = raw.charCodeAt(i);
        }
        return bytes;
    }

    function safeFileName(name) {
        const n = String(name || 'native_model').trim();
        if (!n) return 'native_model.bin';
        return /\.(vrm|glb|gltf|obj|dds|json|png|jpg|jpeg)$/i.test(n) ? n : n + '.bin';
    }

    if (!window.__vtfNativePickBound) {
        window.__vtfNativePickBound = true;

        window.addEventListener('vtuberforge:native', function (ev) {
            const detail = ev && ev.detail ? ev.detail : null;
            if (!detail || detail.event !== 'nativeFilePicked') return;

            let payload = detail.payload;
            if (typeof payload === 'string') {
                try { payload = JSON.parse(payload); } catch (e) { payload = null; }
            }
            if (!payload || !payload.base64Data) return;

            try {
                const bytes = base64ToUint8Array(payload.base64Data);
                const file = new File([bytes], safeFileName(payload.fileName), {
                    type: payload.mimeType || 'application/octet-stream'
                });

                if (typeof window.handleSelectedFile === 'function') {
                    // Jalur penuh: cek ukuran, ekstensi, lalu loader yang sesuai.
                    window.handleSelectedFile(file);
                } else if (typeof window.importGLB === 'function') {
                    window.importGLB(file);
                } else {
                    console.warn('[native_pick] Pipeline import belum siap; file diterima tetapi tidak dimuat.');
                }
            } catch (e) {
                console.error('[native_pick] Gagal memproses nativeFilePicked:', e);
            }
        });
    }
})();
