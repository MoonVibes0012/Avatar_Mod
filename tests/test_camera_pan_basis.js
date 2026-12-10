/* ===== VTuber Forge — tests/test_camera_pan_basis.js =====
 * Regresi basis pan kamera: bila entity tidak mengekspos right/up,
 * kontrol tetap memakai vektor turunan dari yaw/pitch alih-alih diam di nol.
 */
'use strict';

const assert = require('assert');

global.window = {};
global.document = {
  addEventListener() {},
  getElementById() { return null; },
  querySelector() { return null; }
};
global.setInterval = () => 0;

require('../app/src/main/assets/js/camera/controls.js');
const controls = global.window.CameraControls;
assert.ok(controls && typeof controls._pan === 'function');

(function testFallbackBasisMovesTarget() {
  controls.camera = {};
  controls.distance = 4.5;
  controls.panSpeed = 0.002;
  controls.yaw = 20;
  controls.pitch = 12;
  controls.target = { x: 0, y: 1, z: 0 };

  const beforeX = controls.target.x;
  const beforeZ = controls.target.z;
  controls._pan(1, 0);
  assert.notStrictEqual(controls.target.x, beforeX);
  assert.notStrictEqual(controls.target.z, beforeZ);

  const beforeY = controls.target.y;
  controls._pan(0, 1);
  assert.notStrictEqual(controls.target.y, beforeY);
  console.log('✓ testFallbackBasisMovesTarget passed');
})();

(function testExplicitCameraBasisIsPreferred() {
  controls.camera = {
    right: { x: 5, y: 0, z: 0 },
    up: { x: 0, y: 5, z: 0 }
  };
  controls.distance = 4;
  controls.panSpeed = 1;
  controls.target = { x: 0, y: 0, z: 0 };
  controls._pan(1, 0);
  // Rumus lama dipertahankan: target.x += -dx * s * right.x.
  assert.strictEqual(controls.target.x, -20);
  console.log('✓ testExplicitCameraBasisIsPreferred passed');
})();

console.log('All camera pan basis regression tests passed successfully!');
