/* ===== VTuber Forge — js/ui/panels_template.js ===== */
// Template isi Panel Kiri (#leftBody) & Panel Kanan (#rightBody).
// Setiap blok sekarang berupa <details class="sec"> yang bisa dilipat supaya panel
// tidak perlu di-scroll panjang di layar HP. Semua id & data-attribute dipertahankan
// agar binder lama (__vtfBind* di modul lain) tetap menemukan elemennya.

(function () {
    'use strict';

    /**
    * Merender isi Panel Kiri (#leftBody): primitif, berkas/scene, gerak, ekspresi,
    * morph manual, ekspresi kustom, face tracking, dan hierarki scene.
    */
    function renderLeftPanel(leftBody) {
        if (!leftBody) return;
        try {
            leftBody.innerHTML = [
                '<details class="sec" open>',
                '  <summary class="sec-title">Primitif &amp; Bone <span class="hint-long">tekan lama untuk variasi</span></summary>',
                '  <div class="grid3">',
                '    <button type="button" data-add="box">+ Box</button>',
                '    <button type="button" data-add="sphere">+ Sphere</button>',
                '    <button type="button" data-add="capsule">+ Capsule</button>',
                '    <button type="button" data-add="cylinder">+ Cylinder</button>',
                '    <button type="button" data-add="cone">+ Cone</button>',
                '    <button type="button" data-add="torus">+ Torus</button>',
                '    <button type="button" data-add="plane">+ Plane</button>',
                '    <button type="button" data-add="bone">+ Bone</button>',
                '  </div>',
                '</details>',
                '<details class="sec" open>',
                '  <summary class="sec-title">Berkas &amp; Scene</summary>',
                '  <div class="grid2">',
                '    <button type="button" id="importMenu">Import File</button>',
                '    <button type="button" id="loadSceneBtn">Load JSON</button>',
                '    <button type="button" id="x-obj">Export OBJ</button>',
                '    <button type="button" id="x-vrm" title="Ekspor geometri mesh statis ke format GLB">Export GLB</button>',
                '  </div>',
                '  <div class="row" style="margin-top:6px;">',
                '    <button type="button" id="saveLogBtn" style="flex:1;">Save Debug Log</button>',
                '  </div>',
                '</details>',
                '<details class="sec" id="aiLocalSection">',
                '  <summary class="sec-title">AI Lokal (offline)</summary>',
                '  <div class="row">',
                '    <button type="button" id="openAiModels" style="flex:1;">Buka pengaturan AI</button>',
                '  </div>',
                '  <p class="hint-long" style="margin:6px 0 0;">Impor .gguf, atur RAM/GPU layers, uji generasi. Bobot model tidak pernah masuk ke UI.</p>',
                '</details>',
                '<details class="sec">',
                '  <summary class="sec-title">Gerak &amp; Animasi</summary>',
                '  <div class="grid3">',
                '    <button type="button" id="animSpin">Spin</button>',
                '    <button type="button" id="animPulse">Pulse</button>',
                '    <button type="button" id="animWobble">Wobble</button>',
                '  </div>',
                '  <div class="row" style="margin-top:6px;">',
                '    <select id="animSelect" style="flex:1;"><option value="">-- Clip Animasi --</option></select>',
                '  </div>',
                '  <div class="grid3" style="margin-top:6px;">',
                '    <button type="button" id="animPlay">Play</button>',
                '    <button type="button" id="animPause">Pause</button>',
                '    <button type="button" id="animStop">Stop</button>',
                '  </div>',
                '</details>',
                '<details class="sec">',
                '  <summary class="sec-title">Ekspresi &amp; Face Tracking</summary>',
                '  <div class="grid3" id="exprButtons">',
                '    <button type="button" class="expr-btn" data-expr="happy">Happy</button>',
                '    <button type="button" class="expr-btn" data-expr="angry">Angry</button>',
                '    <button type="button" class="expr-btn" data-expr="sad">Sad</button>',
                '    <button type="button" class="expr-btn" data-expr="surprised">Surprised</button>',
                '    <button type="button" class="expr-btn" data-expr="blink">Blink</button>',
                '    <button type="button" class="expr-btn" data-expr="neutral" id="resetExprBtn">Reset</button>',
                '  </div>',
                '  <div id="morphSection" style="display:none;margin-top:8px;">',
                '    <div class="sec-title mini-title">Morph / BlendShape Manual</div>',
                '    <div id="morphControls" style="max-height:170px;overflow-y:auto;padding-right:4px;"></div>',
                '  </div>',
                '  <div class="row" style="margin-top:8px;gap:6px;">',
                '    <input type="text" id="customExprName" placeholder="Nama ekspresi..." style="flex:1;min-width:0;">',
                '    <button type="button" id="saveCustomExprBtn">Simpan</button>',
                '  </div>',
                '  <div class="grid2" id="customExprList" style="margin-top:6px;"></div>',
                '  <div class="row" style="margin-top:6px;">',
                '    <button type="button" id="btnFaceTrack" style="flex:1;">Face Tracking</button>',
                '  </div>',
                '</details>',
                '<details class="sec" open>',
                '  <summary class="sec-title">Morph Lab</summary>',
                '  <div id="mlInfo" style="font-size:11px;line-height:1.6;opacity:.85;">Pilih model untuk memindai morph.</div>',
                '  <div class="grid2" style="margin-top:6px;">',
                '    <button type="button" id="mlScan">Scan Morph</button>',
                '    <button type="button" id="mlFace">Buat Shape Wajah</button>',
                '    <button type="button" id="mlBake">Ekstrak ke Mesh</button>',
                '    <button type="button" id="mlReset">Reset Semua</button>',
                '  </div>',
                '  <div class="row" style="margin-top:6px;gap:6px;">',
                '    <select id="mlShapeSelect" style="flex:1;min-width:0;"><option value="">-- Ekstrak shape tertentu --</option></select>',
                '    <button type="button" id="mlBakeShape">Ekstrak</button>',
                '  </div>',
                '  <div class="grid2" style="margin-top:6px;">',
                '    <button type="button" id="mlExport">Profil .json</button>',
                '    <button type="button" id="mlImportBtn">Impor Profil</button>',
                '    <input type="file" id="mlFile" accept=".json,application/json" style="display:none;">',
                '  </div>',
                '</details>',
                '<div id="menuFeatureHost"></div>',
                '<details class="sec" open>',
                '  <summary class="sec-title">Hierarki Scene</summary>',
                '  <div id="tree" class="tree-box">Kosong</div>',
                '</details>'
            ].join('\n');
        } catch (err) {
            console.error('Gagal merender panel kiri:', err);
        }
    }

    /**
    * Merender isi Panel Kanan (#rightBody): mode editing, transform, material,
    * edit mesh & bone, Character Driver, anatomi, dan aksi objek.
    */
    function renderRightPanel(rightBody) {
        if (!rightBody) return;
        try {
            rightBody.innerHTML = [
                '<details class="sec" open>',
                '  <summary class="sec-title">Mode Editing (<span id="mode">OBJECT</span>)</summary>',
                '  <div class="grid3">',
                '    <button type="button" data-mode="object" class="on">Object</button>',
                '    <button type="button" data-mode="vertex">Vertex</button>',
                '    <button type="button" data-mode="bone">Bone</button>',
                '  </div>',
                '</details>',
                '<details class="sec" open>',
                '  <summary class="sec-title">Transform &amp; Snap</summary>',
                '  <div class="grid2">',
                '    <button type="button" id="snapToggle">Grid Snap (0.5)</button>',
                '    <button type="button" id="focusBtn">Fokus Kamera</button>',
                '  </div>',
                '  <div class="trow"><label>Pos X</label><input type="number" id="px" step="0.1" value="0"><input type="range" id="pxR" min="-10" max="10" step="0.1" value="0"><span id="pxo">0.00</span></div>',
                '  <div class="trow"><label>Pos Y</label><input type="number" id="py" step="0.1" value="0"><input type="range" id="pyR" min="-10" max="10" step="0.1" value="0"><span id="pyo">0.00</span></div>',
                '  <div class="trow"><label>Pos Z</label><input type="number" id="pz" step="0.1" value="0"><input type="range" id="pzR" min="-10" max="10" step="0.1" value="0"><span id="pzo">0.00</span></div>',
                '  <div class="trow"><label>Rot X</label><input type="number" id="rx" step="1" value="0"><input type="range" id="rxR" min="-180" max="180" step="1" value="0"><span id="rxo">0</span></div>',
                '  <div class="trow"><label>Rot Y</label><input type="number" id="ry" step="1" value="0"><input type="range" id="ryR" min="-180" max="180" step="1" value="0"><span id="ryo">0</span></div>',
                '  <div class="trow"><label>Rot Z</label><input type="number" id="rz" step="1" value="0"><input type="range" id="rzR" min="-180" max="180" step="1" value="0"><span id="rzo">0</span></div>',
                '  <div class="trow"><label>Scale</label><input type="number" id="sc" step="0.05" value="1"><input type="range" id="scR" min="0.1" max="5" step="0.05" value="1"><span id="sco">1.00</span></div>',
                '</details>',
                '<details class="sec">',
                '  <summary class="sec-title">Material &amp; Tekstur</summary>',
                '  <div class="trow"><label>Warna</label><input type="color" id="color" value="#8c73d9"></div>',
                '  <div class="trow"><label>Gloss</label><input type="range" id="rough" min="0" max="1" step="0.01" value="0.5"><span id="rougho">0.50</span></div>',
                '  <div class="trow"><label>Metal</label><input type="range" id="metal" min="0" max="1" step="0.01" value="0"><span id="meto">0.00</span></div>',
                '  <div class="trow"><label>Tex Tile</label><input type="range" id="texScale" min="0.25" max="8" step="0.25" value="1"><span id="texScaleOut">1</span></div>',
                '</details>',
                '<details class="sec" id="editToolsSection" open>',
                '  <summary class="sec-title">Edit Mesh &amp; Bone</summary>',
                '  <div class="grid2">',
                '    <button type="button" id="smooth">Smooth Mesh</button>',
                '    <button type="button" id="splitConnected">Split Connected</button>',
                '    <button type="button" id="splitMaterial">Split Material</button>',
                '    <button type="button" id="btnEditBone" onclick="if(typeof window.setMode===\'function\')window.setMode(\'bone\');else if(typeof window.setupBoneEditing===\'function\')window.setupBoneEditing();">Edit Bone</button>',
                '  </div>',
                '  <div id="vertexPanel" style="display:none;margin-top:8px;padding-top:6px;">',
                '    <div class="trow"><label>Vertex #</label><input type="range" id="vi" min="0" max="0" step="1" value="0"><span id="viO">0</span></div>',
                '    <div class="trow"><label>VX</label><input type="number" id="vx" step="0.01" value="0"><span id="vxo">0.00</span></div>',
                '    <div class="trow"><label>VY</label><input type="number" id="vy" step="0.01" value="0"><span id="vyo">0.00</span></div>',
                '    <div class="trow"><label>VZ</label><input type="number" id="vz" step="0.01" value="0"><span id="vzo">0.00</span></div>',
                '  </div>',
                '  <div id="bonePanel" style="display:none;margin-top:8px;padding-top:6px;">',
                '    <div class="row"><select id="boneList" style="flex:1;"><option value="">-- Pilih Tulang --</option></select></div>',
                '    <div id="boneEditControls" style="display:none;margin-top:6px;">',
                '      <div class="trow"><label>Bone RX</label><input type="range" id="bRx" min="-180" max="180" step="1" value="0"><span id="bRxO">0</span></div>',
                '      <div class="trow"><label>Bone RY</label><input type="range" id="bRy" min="-180" max="180" step="1" value="0"><span id="bRyO">0</span></div>',
                '      <div class="trow"><label>Bone RZ</label><input type="range" id="bRz" min="-180" max="180" step="1" value="0"><span id="bRzO">0</span></div>',
                '      <div class="grid2" style="margin-top:6px;">',
                '        <button type="button" id="resetBone">Reset Bone</button>',
                '        <button type="button" id="resetAllBones">Reset All Bones</button>',
                '      </div>',
                '    </div>',
                '  </div>',
                '</details>',
                '<details class="sec" id="charDriverSection">',
                '  <summary class="sec-title">Character Driver</summary>',
                '  <div class="row"><button type="button" id="btnCharDriver" style="flex:1;">Aktifkan Character Driver</button></div>',
                '  <div id="charDriverPanel" style="display:none;margin-top:8px;">',
                '    <div class="trow"><label><input type="checkbox" id="toggleBlink"> Auto-Blink</label></div>',
                '    <div class="trow"><label><input type="checkbox" id="toggleBreath"> Breathing</label><input type="range" id="breathSpeed" min="0.2" max="4" step="0.1" value="1.2"><span id="breathSpeedOut">1.2</span></div>',
                '    <div class="trow"><label><input type="checkbox" id="toggleSway"> Idle Sway</label><input type="range" id="swayAmount" min="0" max="10" step="0.2" value="2.0"><span id="swayAmountOut">2.0</span></div>',
                '    <div class="trow"><label><input type="checkbox" id="toggleHeadBob"> Head Bob</label></div>',
                '    <div class="trow"><label><input type="checkbox" id="toggleWalk"> Walk Cycle</label><input type="range" id="walkSpeed" min="0.5" max="5" step="0.1" value="2.0"><span id="walkSpeedOut">2.0</span></div>',
                '    <div class="grid2" style="margin-top:6px;">',
                '      <button type="button" id="resetDriverPose">Reset Pose</button>',
                '      <button type="button" id="btnDetachDriver">Detach</button>',
                '    </div>',
                '  </div>',
                '</details>',
                '<div class="sec" id="anatomyHostSection"></div>',
                '<div id="inspectExtraHost"></div>',
                '<details class="sec" open>',
                '  <summary class="sec-title">Aksi Objek</summary>',
                '  <div class="grid2">',
                '    <button type="button" id="dup">Duplicate</button>',
                '    <button type="button" id="del">Delete</button>',
                '    <button type="button" id="grp">Group</button>',
                '    <button type="button" id="ungrp">Ungroup</button>',
                '  </div>',
                '</details>'
            ].join('\n');
        } catch (err) {
            console.error('Gagal merender panel kanan:', err);
        }
    }

    /**
    * Merender kedua template panel utama jika elemen target tersedia di DOM.
    */
    function renderPanelsTemplates() {
        try {
            const leftBody = document.getElementById('leftBody');
            const rightBody = document.getElementById('rightBody');
            if (leftBody) renderLeftPanel(leftBody);
            if (rightBody) renderRightPanel(rightBody);
            if (typeof window.bindModeButtons === 'function') window.bindModeButtons();
            if (typeof window.bindSaveLogButton === 'function') window.bindSaveLogButton();

            // Pasang UI nyata untuk fitur Menu (18) & Inspector (15).
            // Tanpa langkah ini keduanya hanya API tanpa wajah di layar —
            // itu bug yang dilaporkan pengguna (BH-47).
            var menuHost = document.getElementById('menuFeatureHost');
            if (menuHost && window.VtfMenu && typeof window.VtfMenu.mount === 'function') {
                window.VtfMenu.mount(menuHost);
            }
            var iexHost = document.getElementById('inspectExtraHost');
            if (iexHost && window.VtfInspector && typeof window.VtfInspector.mount === 'function') {
                window.VtfInspector.mount(iexHost);
            }
        } catch (err) {
            console.error('Gagal menjalankan renderPanelsTemplates:', err);
        }
    }

    window.renderPanelsTemplates = renderPanelsTemplates;

    // Render awal panel DIMILIKI oleh boot.js (di-load paling akhir) agar tidak terjadi
    // render ganda + binding ganda. File ini hanya menyediakan fungsi.
})();
