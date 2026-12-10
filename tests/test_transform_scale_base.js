/* ===== VTuber Forge — tests/test_transform_scale_base.js =====
 * Regresi penjagaan _baseScale pada slider skala: objek PlayCanvas Vec3 (punya .set)
 * maupun objek polos {x,y,z} harus dapat diperbarui tanpa melempar TypeError.
 */
'use strict';

const assert = require('assert');

function makeElement(id) {
  return {
    id,
    dataset: {},
    value: '',
    textContent: '',
    oninput: null,
    onchange: null
  };
}

(function main() {
  const elements = {};
  ['sc', 'sco', 'scR'].forEach((id) => { elements[id] = makeElement(id); });

  global.window = { S: {} };
  global.document = {
    readyState: 'complete',
    querySelectorAll: () => ({ forEach() {} }),
    getElementById(id) { return elements[id] || null; }
  };

  require('../app/src/main/assets/js/ui/transform_inputs.js');
  assert.strictEqual(typeof global.window.__vtfBindTransformInputs, 'function');
  global.window.__vtfBindTransformInputs();

  (function testPlainObjectBaseScaleIsUpdated() {
    const calls = [];
    const target = {
      _baseScale: { x: 2, y: 2, z: 2 },
      setLocalScale(x, y, z) { calls.push([x, y, z]); }
    };
    global.window.S.selected = target;
    elements.sc.value = '1.5';
    elements.sc.oninput();

    assert.deepStrictEqual(calls[0], [1.5, 1.5, 1.5]);
    assert.strictEqual(target._baseScale.x, 1.5);
    assert.strictEqual(target._baseScale.y, 1.5);
    assert.strictEqual(target._baseScale.z, 1.5);
    console.log('✓ testPlainObjectBaseScaleIsUpdated passed');
  })();

  (function testVec3LikeBaseScaleUsesSet() {
    const setCalls = [];
    const target = {
      _baseScale: {
        set(x, y, z) { setCalls.push([x, y, z]); }
      },
      setLocalScale() {}
    };
    global.window.S.selected = target;
    elements.sc.value = '0.75';
    elements.sc.oninput();

    assert.deepStrictEqual(setCalls[0], [0.75, 0.75, 0.75]);
    console.log('✓ testVec3LikeBaseScaleUsesSet passed');
  })();

  console.log('All transform scale base regression tests passed successfully!');
})();
