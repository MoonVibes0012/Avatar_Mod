/* ===== VTuber Forge — tools/vtf-engine/src/history.js =====
 * SATU stack undo untuk seluruh aplikasi (bug fix audit #4 & Fase 3.1).
 *
 * Sebelumnya ada dua jalur: `saveState()` (array snapshot PlayCanvas) dan
 * `triggerSaveScene()` (JSON file). Keduanya menyimpan bentuk berbeda untuk
 * scene yang sama, sehingga undo bisa "kehilangan" material/tekstur.
 * Sekarang setiap commit menyimpan dokumen vtf-engine/2 lengkap, dan file
 * simpan memakai dokumen yang sama persis.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;

    function History(engine, opts) {
        opts = opts || {};
        this.engine = engine;
        this.limit = opts.limit || 40;
        this.stack = [];
        this.labels = [];
        this.pointer = -1;
        this.lastSignature = null;
        this.stats = { commits: 0, undos: 0, redos: 0, skipped: 0 };
    }

    History.prototype.enabled = function () {
        return this.limit > 0;
    };

    History.prototype.reset = function (doc, label) {
        var snap = doc || this.engine.scene.snapshot();
        this.stack = [snap];
        this.labels = [label || 'baseline'];
        this.pointer = 0;
        this.lastSignature = signature(snap);
        return this.describe();
    };

    History.prototype.commit = function (label, doc) {
        if (!this.enabled()) return false;
        var snap = doc || this.engine.scene.snapshot();
        var sig = signature(snap);
        if (sig === this.lastSignature) {
            this.stats.skipped++;
            return false;
        }
        // buang cabang redo
        if (this.pointer < this.stack.length - 1) {
            this.stack = this.stack.slice(0, this.pointer + 1);
            this.labels = this.labels.slice(0, this.pointer + 1);
        }
        this.stack.push(snap);
        this.labels.push(label || 'edit');
        // Batas stack dijamin dengan while: dulu `if` membuat stack bisa
        // melebihi limit satu entri setiap kali commit beruntun.
        while (this.stack.length > Math.max(2, this.limit)) {
            this.stack.shift();
            this.labels.shift();
        }
        this.pointer = this.stack.length - 1;
        this.lastSignature = sig;
        this.stats.commits++;
        if (this.engine.scene) this.engine.scene.emit('history', this.describe());
        return true;
    };

    History.prototype.canUndo = function () {
        return this.pointer > 0;
    };

    History.prototype.canRedo = function () {
        return this.pointer < this.stack.length - 1;
    };

    History.prototype.undo = function () {
        if (!this.canUndo()) {
            return { ok: false, message: 'Tidak ada yang bisa di-Undo.' };
        }
        this.pointer--;
        var doc = this.stack[this.pointer];
        this.engine.scene.restoreRaw(doc);
        this.lastSignature = signature(doc);
        this.stats.undos++;
        var label = this.labels[this.pointer + 1] || 'edit';
        this.engine.scene.emit('history', this.describe());
        return { ok: true, label: label, pointer: this.pointer, nodes: doc.nodes.length };
    };

    History.prototype.redo = function () {
        if (!this.canRedo()) {
            return { ok: false, message: 'Tidak ada yang bisa di-Redo.' };
        }
        this.pointer++;
        var doc = this.stack[this.pointer];
        this.engine.scene.restoreRaw(doc);
        this.lastSignature = signature(doc);
        this.stats.redos++;
        var label = this.labels[this.pointer] || 'edit';
        this.engine.scene.emit('history', this.describe());
        return { ok: true, label: label, pointer: this.pointer, nodes: doc.nodes.length };
    };

    History.prototype.describe = function () {
        return {
            depth: this.stack.length,
            pointer: this.pointer,
            canUndo: this.canUndo(),
            canRedo: this.canRedo(),
            label: this.labels[this.pointer] || 'baseline',
            stats: this.stats
        };
    };

    function signature(doc) {
        try {
            return JSON.stringify({
                nodes: doc.nodes,
                materials: doc.materials
            });
        } catch (e) {
            return String(Date.now());
        }
    }

    if (isNode) module.exports = { History: History };
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.History = History;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
