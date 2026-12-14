/* ===== VTuber Forge — js/tracking/face.js ===== */
// Face Tracking via kamera depan menggunakan MediaPipe FaceMesh + Kalidokit
// Terintegrasi dengan Kanonis VtfModelExpressionApi & collectRigFromEntity

(function () {
    'use strict';

    const INFERENCE_INTERVAL_MS = 55; // ~18 FPS inferensi agar CPU/GPU tidak terbebani

    let faceTrackingActive = false;
    let faceMeshInstance = null;
    let cameraStream = null;
    let videoElement = null;
    let animFrameId = null;
    let isProcessingFrame = false;
    let lastInferenceSendMs = 0;

    // Throttled error log — hindari spam tapi tetap terlihat saat debug
    let _lastLoggedError = '';
    let _lastLoggedErrorTime = 0;
    function logFaceErrorThrottled(prefix, err) {
        const msg = prefix + ': ' + (err && err.message ? err.message: String(err));
        const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now(): Date.now();
        if (msg !== _lastLoggedError || (now - _lastLoggedErrorTime) > 5000) {
            _lastLoggedError = msg;
            _lastLoggedErrorTime = now;
            logFace('⚠ ' + msg);
        }
    }

    let headBone = null;
    let neckBone = null;
    let headBindEuler = null;
    let neckBindEuler = null;
    let targetHeadRot = {
        x: 0,
        y: 0,
        z: 0
    };
    let currentHeadRot = {
        x: 0,
        y: 0,
        z: 0
    };

    // Filter One Euro + pengukur blur (js/tracking/one_euro.js).
    // Saat frame blur, pose terakhir ditahan supaya kepala tidak "mengebat".
    let _headVecFilter = null;
    let _faceConfidence = 1;
    let _lastFaceTime = 0;
    let _faceFrames = 0;
    let _faceHeldFrames = 0;
    let _lastFrame = null;

    function headFilter() {
        if (!_headVecFilter) {
            _headVecFilter = (window.VtfOneEuro && window.VtfOneEuro.createHeadFilter)
                ? window.VtfOneEuro.createHeadFilter()
                : null;
        }
        return _headVecFilter;
    }

    function measureFaceConfidence() {
        const O = window.VtfOneEuro;
        if (!O || typeof O.blurScore !== 'function' || !videoElement) return 1;
        const sharp = O.blurScore(videoElement);
        if (sharp === null) return 1;
        // Blur tinggi (sharp rendah) → confidence rendah.
        return Math.max(0, Math.min(1, sharp * 0.85 + 0.15 * _faceConfidence));
    }

    function byId(id) {
        try {
            return document.getElementById(id);
        } catch (e) {
            return null;
        }
    }

    function setFaceStatus(msg) {
        try {
            const el = byId('status');
            if (el) el.textContent = msg;
        } catch (e) {}
    }

    function logFace(msg) {
        if (typeof window.dbg === 'function') {
            try {
                window.dbg(msg);
            } catch (e) {}
        } else if (typeof console !== 'undefined') {
            console.log(msg);
        }
    }

    function getFaceSelected() {
        if (typeof window.S !== 'undefined' && window.S && window.S.selected) return window.S.selected;
        try {
            if (typeof S !== 'undefined' && S && S.selected) return S.selected;
        } catch (e) {}
        return null;
    }

    function updateFaceButtonsState(active) {
        const btnTop = byId('btnFaceTrack');
        const btnPanel = byId('btnFaceTrackToggle');
        if (btnTop) btnTop.classList.toggle('active', !!active);
        if (btnPanel) btnPanel.classList.toggle('active', !!active);
    }

    function findHeadAndNeckBones(entity) {
        headBone = null;
        neckBone = null;
        headBindEuler = null;
        neckBindEuler = null;
        if (!entity) return;

        let bones = [];
        if (typeof window.collectRigFromEntity === 'function') {
            const rig = window.collectRigFromEntity(entity, false);
            bones = Array.isArray(rig.bones) ? rig.bones: [];
        } else if (typeof entity.findComponents === 'function') {
            const renders = entity.findComponents('render') || [];
            const seen = new Set();
            renders.forEach((rc) => {
                if (!rc || !Array.isArray(rc.meshInstances)) return;
                rc.meshInstances.forEach((mi) => {
                    if (mi && mi.skinInstance && Array.isArray(mi.skinInstance.bones)) {
                        mi.skinInstance.bones.forEach((b) => {
                            if (b && !seen.has(b)) {
                                seen.add(b);
                                bones.push(b);
                            }
                        });
                    }
                });
            });
        }

        for (let i = 0; i < bones.length; i++) {
            const b = bones[i];
            if (!b || !b.name) continue;
            const lower = b.name.toLowerCase();
            if (!headBone && (lower.includes('head') || lower.includes('kepala'))) {
                headBone = b;
                if (typeof b.getLocalEulerAngles === 'function') {
                    const r = b.getLocalEulerAngles();
                    headBindEuler = (r && typeof r.clone === 'function')
                    ? r.clone(): {
                        x: r.x || 0,
                        y: r.y || 0,
                        z: r.z || 0
                    };
                }
            } else if (!neckBone && (lower.includes('neck') || lower.includes('leher'))) {
                neckBone = b;
                if (typeof b.getLocalEulerAngles === 'function') {
                    const r = b.getLocalEulerAngles();
                    neckBindEuler = (r && typeof r.clone === 'function')
                    ? r.clone(): {
                        x: r.x || 0,
                        y: r.y || 0,
                        z: r.z || 0
                    };
                }
            }
            if (headBone && neckBone) break;
        }
    }

    function applyFaceExpressionWeight(selected, exprKey, weight, aliasKeys, fallbackTokens) {
        if (!selected) return;
        const clamped = Math.max(0, Math.min(1, Number(weight) || 0));
        const api = window.VtfModelExpressionApi;
        if (api && typeof api.setExpressionWeight === 'function') {
            api.setExpressionWeight(selected, exprKey, clamped, {
                resetOthers: false,
                aliasKeys: aliasKeys || [exprKey],
                fallbackTokens: fallbackTokens || []
            });
        }
    }

    function applyFaceHeadRotation() {
        const selected = getFaceSelected();
        if (!selected || !faceTrackingActive) return;

        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : Date.now() / 1000;
        const dt = _lastFaceTime ? Math.max(1e-3, now - _lastFaceTime) : 1 / 30;
        _lastFaceTime = now;

        const filter = headFilter();
        let target = [targetHeadRot.x, targetHeadRot.y, targetHeadRot.z];
        if (filter) {
            // confidence rendah → filter "menahan" nilai terakhir (anti-blur).
            target = filter.filter(target, now, _faceConfidence);
            if (filter.held > _faceHeldFrames) _faceHeldFrames = filter.held;
        } else {
            const smooth = 0.25;
            target = [
                currentHeadRot.x + (targetHeadRot.x - currentHeadRot.x) * smooth,
                currentHeadRot.y + (targetHeadRot.y - currentHeadRot.y) * smooth,
                currentHeadRot.z + (targetHeadRot.z - currentHeadRot.z) * smooth
            ];
        }
        currentHeadRot.x = target[0];
        currentHeadRot.y = target[1];
        currentHeadRot.z = target[2];
        _faceFrames++;

        if (headBone && typeof headBone.setLocalEulerAngles === 'function') {
            const base = headBindEuler || {
                x: 0,
                y: 0,
                z: 0
            };
            headBone.setLocalEulerAngles(
                base.x + currentHeadRot.x,
                base.y + currentHeadRot.y,
                base.z + currentHeadRot.z
            );
            if (neckBone && typeof neckBone.setLocalEulerAngles === 'function') {
                const nBase = neckBindEuler || {
                    x: 0,
                    y: 0,
                    z: 0
                };
                neckBone.setLocalEulerAngles(
                    nBase.x + currentHeadRot.x * 0.35,
                    nBase.y + currentHeadRot.y * 0.35,
                    nBase.z + currentHeadRot.z * 0.35
                );
            }
        } else if (typeof selected.setEulerAngles === 'function') {
            const base = selected._baseRot || {
                x: 0,
                y: 0,
                z: 0
            };
            selected.setEulerAngles(
                base.x + currentHeadRot.x * 0.5,
                base.y + currentHeadRot.y * 0.5,
                base.z + currentHeadRot.z * 0.5
            );
        }
    }

    function onFaceMeshResults(results) {
        if (!faceTrackingActive) return;

        const landmarks = results && results.multiFaceLandmarks && results.multiFaceLandmarks[0];
        if (!landmarks) {
            // Wajah keluar frame: tahan pose terakhir, jangan reset mendadak.
            _faceConfidence = Math.max(0, _faceConfidence * 0.6);
            return;
        }

        // Anti-blur: ukur ketajaman frame sebelum landmark dipakai.
        _faceConfidence = measureFaceConfidence();
        if (_faceConfidence < 0.12) {
            // Frame terlalu blur untuk sudut kecil: pertahankan pose, tapi
            // ekspresi tetap dinetralkan perlahan agar tidak "nyangkut".
            applyFaceHeadRotation();
            return;
        }

        const KalidoKitRef = (typeof window.Kalidokit !== 'undefined')
        ? window.Kalidokit: ((typeof window.KalidoKit !== 'undefined') ? window.KalidoKit: null);

        if (KalidoKitRef && KalidoKitRef.Face && typeof KalidoKitRef.Face.solve === 'function') {
            const __solveStart = (typeof window.__vtfPerfEnabled === 'boolean' && window.__vtfPerfEnabled)
            ? performance.now(): 0;
            try {
                const solved = KalidoKitRef.Face.solve(landmarks, {
                    runtime: 'mediapipe',
                    video: videoElement,
                    imageSize: {
                        width: (videoElement && videoElement.videoWidth) || 320,
                        height: (videoElement && videoElement.videoHeight) || 240
                    },
                    smoothBlink: true
                });

                if (solved && solved.head) {
                    const radToDeg = 180 / Math.PI;
                    const pitch = (solved.head.x || 0) * radToDeg * 0.7;
                    const yaw = (solved.head.y || 0) * radToDeg * 0.7;
                    const roll = (solved.head.z || 0) * radToDeg * 0.5;
                    targetHeadRot = {
                        x: Math.max(-35, Math.min(35, pitch)),
                        y: Math.max(-45, Math.min(45, yaw)),
                        z: Math.max(-30, Math.min(30, roll))
                    };
                }

                const selected = getFaceSelected();
                let blinkLV = 0;
                let blinkRV = 0;
                if (solved && solved.eye && selected) {
                    const blinkL = 1 - Math.max(0, Math.min(1, Number(solved.eye.l) || 0));
                    const blinkR = 1 - Math.max(0, Math.min(1, Number(solved.eye.r) || 0));
                    const avgBlink = (blinkL + blinkR) * 0.5;
                    blinkLV = blinkL;
                    blinkRV = blinkR;

                    const api = window.VtfModelExpressionApi;
                    const exprMap = api ? api.getExpressionsMap(selected): {};
                    if (exprMap.blinkLeft || exprMap.blinkRight) {
                        applyFaceExpressionWeight(selected, 'blinkLeft', blinkL, ['blinkLeft', 'blink_l'], ['blink_l', 'blinkleft']);
                        applyFaceExpressionWeight(selected, 'blinkRight', blinkR, ['blinkRight', 'blink_r'], ['blink_r', 'blinkright']);
                    } else {
                        applyFaceExpressionWeight(selected, 'blink', avgBlink, ['blink'], ['blink', 'eye_close', 'eyeclose']);
                    }
                }

                if (solved && solved.mouth && solved.mouth.shape && selected) {
                    const m = solved.mouth.shape;
                    applyFaceExpressionWeight(selected, 'aa', m.A || 0, ['aa', 'a'], ['aa', 'a']);
                    applyFaceExpressionWeight(selected, 'ih', m.I || 0, ['ih', 'i'], ['ih', 'i']);
                    applyFaceExpressionWeight(selected, 'ou', m.U || 0, ['ou', 'u'], ['ou', 'u']);
                    applyFaceExpressionWeight(selected, 'ee', m.E || 0, ['ee', 'e'], ['ee', 'e']);
                    applyFaceExpressionWeight(selected, 'oh', m.O || 0, ['oh', 'o'], ['oh', 'o']);
                    _lastFrame = {
                        t: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(),
                        head: { x: targetHeadRot.x, y: targetHeadRot.y, z: targetHeadRot.z },
                        mouth: Math.max(m.A || 0, m.O || 0, m.E || 0),
                        blinkL: blinkLV,
                        blinkR: blinkRV,
                        smile: 0,
                        brow: 0,
                        hand: null
                    };
                }
            } catch (e) {
                logFaceErrorThrottled('Kalidokit.solve', e);
            }
            if (__solveStart > 0 && typeof window.__vtfPerfPush === 'function') {
                window.__vtfPerfPush({
                    k: 'kalidokit_solve', v: performance.now() - __solveStart
                });
            }
        } else {
            const noseTip = landmarks[1] || landmarks[4];
            if (noseTip) {
                const yaw = (0.5 - noseTip.x) * 60;
                const pitch = (noseTip.y - 0.5) * 45;
                targetHeadRot = {
                    x: Math.max(-30, Math.min(30, pitch)),
                    y: Math.max(-40, Math.min(40, yaw)),
                    z: 0
                };
            }
        }

        applyFaceHeadRotation();
    }

    async function processVideoFrameLoop() {
        if (!faceTrackingActive) return;

        const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now(): Date.now();

        if (
            videoElement &&
            faceMeshInstance &&
            !isProcessingFrame &&
            videoElement.readyState >= 2 &&
            (now - lastInferenceSendMs) >= INFERENCE_INTERVAL_MS
        ) {
            isProcessingFrame = true;
            lastInferenceSendMs = now;
            const __sendStart = (typeof window.__vtfPerfEnabled === 'boolean' && window.__vtfPerfEnabled)
            ? performance.now(): 0;
            try {
                await faceMeshInstance.send({
                    image: videoElement
                });
            } catch (e) {
                logFaceErrorThrottled('FaceMesh.send', e);
            } finally {
                isProcessingFrame = false;
                if (__sendStart > 0 && typeof window.__vtfPerfPush === 'function') {
                    window.__vtfPerfPush({
                        k: 'face_send', v: performance.now() - __sendStart
                    });
                }
            }
        }

        animFrameId = requestAnimationFrame(processVideoFrameLoop);
    }

    async function startFaceTracking() {
        if (faceTrackingActive) return;

        const selected = getFaceSelected();
        if (!selected) {
            setFaceStatus("⚠ Pilih karakter/model VRM/GLB dulu sebelum Face Tracking!");
            return;
        }

        if (typeof window.FaceMesh === 'undefined') {
            setFaceStatus("⚠ MediaPipe FaceMesh tidak tersedia di perangkat ini.");
            logFace("⚠ FaceMesh undefined");
            return;
        }

        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
            setFaceStatus("⚠ Kamera tidak didukung di WebView/browser ini.");
            return;
        }

        try {
            setFaceStatus("📷 Membuka kamera depan...");
            logFace("📷 Requesting front camera...");

            cameraStream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: 'user',
                    width: {
                        ideal: 320
                    },
                    height: {
                        ideal: 240
                    }
                },
                audio: false
            });

            videoElement = document.createElement('video');
            videoElement.setAttribute('playsinline', '');
            videoElement.setAttribute('autoplay', '');
            videoElement.playsInline = true;
            videoElement.autoplay = true;
            videoElement.muted = true;
            videoElement.srcObject = cameraStream;
            await videoElement.play();

            findHeadAndNeckBones(selected);

            if (!faceMeshInstance) {
                faceMeshInstance = new window.FaceMesh({
                    locateFile: (file) => 'js/' + file
                });
                faceMeshInstance.setOptions({
                    maxNumFaces: 1,
                    refineLandmarks: false,
                    minDetectionConfidence: 0.5,
                    minTrackingConfidence: 0.5
                });
                faceMeshInstance.onResults(onFaceMeshResults);
            }

            faceTrackingActive = true;
            lastInferenceSendMs = 0;
            updateFaceButtonsState(true);
            setFaceStatus("📷 Face Tracking aktif (~18 FPS) — hadapkan wajah ke kamera");
            logFace("✅ Face tracking started");

            animFrameId = requestAnimationFrame(processVideoFrameLoop);
        } catch (err) {
            logFace("❌ Face tracking start error: " + err.message);
            stopFaceTracking();
            setFaceStatus("⚠ Gagal mengaktifkan Face Tracking: " + err.message);
        }
    }

    function stopFaceTracking() {
        faceTrackingActive = false;
        isProcessingFrame = false;
        lastInferenceSendMs = 0;

        if (animFrameId !== null) {
            cancelAnimationFrame(animFrameId);
            animFrameId = null;
        }

        if (cameraStream) {
            try {
                cameraStream.getTracks().forEach(track => {
                    try {
                        track.stop();
                    } catch (e) {}
                });
            } catch (e) {}
            cameraStream = null;
        }

        if (videoElement) {
            try {
                videoElement.pause();
                videoElement.srcObject = null;
                if (typeof videoElement.remove === 'function') videoElement.remove();
            } catch (e) {}
            videoElement = null;
        }

        const selected = getFaceSelected();
        if (selected && window.VtfModelExpressionApi && typeof window.VtfModelExpressionApi.resetToNeutral === 'function') {
            try {
                window.VtfModelExpressionApi.resetToNeutral(selected);
            } catch (e) {}
        }

        targetHeadRot = {
            x: 0,
            y: 0,
            z: 0
        };
        currentHeadRot = {
            x: 0,
            y: 0,
            z: 0
        };

        if (headBone && headBindEuler && typeof headBone.setLocalEulerAngles === 'function') {
            try {
                headBone.setLocalEulerAngles(headBindEuler.x, headBindEuler.y, headBindEuler.z);
            } catch (e) {}
        }
        if (neckBone && neckBindEuler && typeof neckBone.setLocalEulerAngles === 'function') {
            try {
                neckBone.setLocalEulerAngles(neckBindEuler.x, neckBindEuler.y, neckBindEuler.z);
            } catch (e) {}
        }

        headBone = null;
        neckBone = null;
        headBindEuler = null;
        neckBindEuler = null;

        updateFaceButtonsState(false);
        setFaceStatus("📷 Face Tracking dimatikan");
        logFace("⏹ Face tracking stopped");
    }

    function toggleFaceTracking() {
        if (faceTrackingActive) {
            stopFaceTracking();
        } else {
            startFaceTracking();
        }
    }

    function bindFaceControls() {
        try {
            const btnTop = byId('btnFaceTrack');
            if (btnTop) btnTop.onclick = toggleFaceTracking;

            const btnPanel = byId('btnFaceTrackToggle');
            if (btnPanel) btnPanel.onclick = toggleFaceTracking;

            updateFaceButtonsState(faceTrackingActive);
        } catch (err) {
            logFace("bindFaceControls warning: " + err.message);
        }
    }

    bindFaceControls();
    window.__vtfBindFaceControls = bindFaceControls;

    window.addEventListener('beforeunload', () => {
        if (faceTrackingActive) stopFaceTracking();
    });

    window.FaceTracking = {
        start: startFaceTracking,
        stop: stopFaceTracking,
        toggle: toggleFaceTracking,
        bindUI: bindFaceControls,
        isActive: () => faceTrackingActive,
        /** Diagnostik anti-blur untuk panel AI / test UI. */
        lastFrame: () => _lastFrame,
        stats: () => ({
            frames: _faceFrames,
            confidence: Number(_faceConfidence.toFixed(3)),
            heldFrames: _headVecFilter ? _headVecFilter.held : 0,
            filter: _headVecFilter ? 'one-euro' : 'lerp'
        }),
        resetFilter: () => {
            if (_headVecFilter) _headVecFilter.reset();
            _faceConfidence = 1;
            _faceFrames = 0;
        }
    };

    logFace("✅ face.js loaded");
})();