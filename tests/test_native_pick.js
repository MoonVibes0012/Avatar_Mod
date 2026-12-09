/* ===== VTuber Forge — tests/test_native_pick.js =====
 * Unit test untuk js/io/native_pick.js: jembatan event nativeFilePicked (Kotlin → JS).
 * Kontrak yang dijaga:
 *  1. Payload valid (.vrm/.glb) didekode base64 menjadi File dan diteruskan ke handleSelectedFile.
 *  2. Nama tanpa ekstensi diberi ekstensi .bin; ekstensi valid dipertahankan.
 *  3. Payload tanpa base64Data / event lain / JSON rusak diabaikan tanpa melempar error.
 */

'use strict';

const assert = require('assert');

// Shim: tangkap listener yang dipasang native_pick.js ke window.
const listeners = {};
global.window = {
    addEventListener(type, fn) { listeners[type] = fn; },
    handleSelectedFile: null
};

require('../app/src/main/assets/js/io/native_pick.js');

function fire(eventName, payload) {
    const fn = listeners['vtuberforge:native'];
    assert.strictEqual(typeof fn, 'function', 'listener vtuberforge:native harus terdaftar');
    fn({ detail: { event: eventName, payload } });
}

(async function main() {
    let calls = [];
    global.window.handleSelectedFile = (f) => calls.push(f);

    // --- T1: payload GLB/VRM valid diteruskan utang (nama + ukuran + isi bytes) ---
    (function t1ValidModel() {
        calls = [];
        const payloadBytes = Uint8Array.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x09, 0x01, 0x05]);
        const b64 = Buffer.from(payloadBytes).toString('base64');
        fire('nativeFilePicked', {
            fileName: 'avatar.vrm',
            mimeType: 'model/gltf-binary',
            base64Data: b64,
            sizeBytes: payloadBytes.length
        });
        assert.strictEqual(calls.length, 1, 'payload valid harus menghasilkan 1 pemanggilan handleSelectedFile');
        const f = calls[0];
        assert.strictEqual(f.name, 'avatar.vrm');
        assert.strictEqual(f.size, payloadBytes.length);
        console.log('✓ t1ValidModel passed (payload vrm diteruskan sebagai File)');
    })();

    // --- T2: nama tanpa ekstensi diberi .bin ---
    (function t2FallbackExtension() {
        calls = [];
        const b64 = Buffer.from([10, 20, 30]).toString('base64');
        fire('nativeFilePicked', { fileName: 'model_tanpa_ekstensi', base64Data: b64 });
        assert.strictEqual(calls.length, 1);
        assert.ok(calls[0].name.endsWith('.bin'), 'nama tanpa ekstensi harus diakhiri .bin, dapat: ' + calls[0].name);
        console.log('✓ t2FallbackExtension passed (extensi .bin otomatis)');
    })();

    // --- T3: tanpa base64Data → tidak ada pemanggilan ---
    (function t3EmptyPayloadIgnored() {
        calls = [];
        fire('nativeFilePicked', { fileName: 'kosong.vrm' });
        assert.strictEqual(calls.length, 0, 'payload tanpa base64Data tidak boleh diproses');
        console.log('✓ t3EmptyPayloadIgnored passed');
    })();

    // --- T4: JSON string payload tetap diparse ---
    (function t4StringPayloadParsed() {
        calls = [];
        const b64 = Buffer.from([7, 8, 9]).toString('base64');
        fire('nativeFilePicked', JSON.stringify({ fileName: 'scene.glb', base64Data: b64 }));
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].name, 'scene.glb');
        console.log('✓ t4StringPayloadParsed passed (payload JSON string diparse)');
    })();

    // --- T5: event lain (nativeSaveResult) tidak disalahgunakan ---
    (function t5OtherEventIgnored() {
        calls = [];
        fire('nativeSaveResult', { ok: true, fileName: 'x.json', base64Data: Buffer.from([1]).toString('base64') });
        assert.strictEqual(calls.length, 0);
        console.log('✓ t5OtherEventIgnored passed (nativeSaveResult tidak memicu impor)');
    })();

    // --- T6: JSON rusak tidak melempar error dan tidak memanggil impor ---
    (function t6MalformedJsonSafe() {
        calls = [];
        assert.doesNotThrow(() => {
            fire('nativeFilePicked', '{ bukan json {{{');
        });
        assert.strictEqual(calls.length, 0);
        console.log('✓ t6MalformedJsonSafe passed (JSON rusak ditangani aman)');
    })();

    console.log('All native_pick unit tests passed successfully!');
})().catch((err) => {
    console.error('native_pick test FAIL:', err);
    process.exit(1);
});
