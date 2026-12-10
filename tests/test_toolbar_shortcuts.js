/* ===== VTuber Forge — tests/test_toolbar_shortcuts.js =====
 * Regresi shortcut undo/redo: huruf Z/Y biasa tidak boleh memicu aksi;
 * Ctrl/Cmd+Z = undo, Ctrl/Cmd+Y = redo, Ctrl/Cmd+Shift+Z = redo.
 */
'use strict';

const assert = require('assert');

const keyHandlers = [];
global.window = {
  innerWidth: 360,
  innerHeight: 640,
  devicePixelRatio: 1,
  addEventListener(type, handler) {
    if (type === 'keydown') keyHandlers.push(handler);
  }
};
global.document = {
  readyState: 'complete',
  getElementById: () => null
};

let undoCalls = 0;
let redoCalls = 0;
global.triggerUndo = () => { undoCalls++; };
global.triggerRedo = () => { redoCalls++; };

require('../app/src/main/assets/js/ui/toolbar.js');
assert.strictEqual(keyHandlers.length, 1, 'satu listener keydown toolbar harus terpasang');

function press(key, modifiers) {
  keyHandlers[0](Object.assign({
    key,
    target: { tagName: 'BODY' },
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault() {}
  }, modifiers || {}));
}

(function testPlainLettersDoNotTriggerHistory() {
  undoCalls = 0;
  redoCalls = 0;
  press('z');
  press('Z');
  press('y');
  press('Y');
  assert.strictEqual(undoCalls, 0, 'huruf z tanpa modifier tidak boleh memicu undo');
  assert.strictEqual(redoCalls, 0, 'huruf y tanpa modifier tidak boleh memicu redo');
  console.log('✓ testPlainLettersDoNotTriggerHistory passed');
})();

(function testCtrlUndoAndRedo() {
  undoCalls = 0;
  redoCalls = 0;
  press('z', { ctrlKey: true });
  assert.strictEqual(undoCalls, 1);
  assert.strictEqual(redoCalls, 0);

  press('y', { ctrlKey: true });
  assert.strictEqual(undoCalls, 1);
  assert.strictEqual(redoCalls, 1);
  console.log('✓ testCtrlUndoAndRedo passed');
})();

(function testCtrlShiftZIsRedo() {
  undoCalls = 0;
  redoCalls = 0;
  press('z', { ctrlKey: true, shiftKey: true });
  assert.strictEqual(undoCalls, 0);
  assert.strictEqual(redoCalls, 1);
  console.log('✓ testCtrlShiftZIsRedo passed');
})();

console.log('All toolbar shortcut tests passed successfully!');
