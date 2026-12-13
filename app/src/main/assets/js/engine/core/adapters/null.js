/* ===== VTuber Forge — tools/vtf-engine/src/adapters/null.js =====
 * Adapter tanpa GPU. Dipakai CLI, test Node, dan MCP server: seluruh operasi
 * scene berjalan, hanya tidak ada yang digambar. Ini yang membuat editor
 * "agent-friendly": AI bisa menguji scene tanpa membuka emulator.
 */
(function (g) {
    'use strict';

    var isNode = typeof module === 'object' && module.exports;

    function NullAdapter(opts) {
        opts = opts || {};
        this.name = 'null';
        this.events = [];
        this.verbose = !!opts.verbose;
        this.geometryCache = Object.create(null);
        this.geometry = opts.geometry || null;
    }

    NullAdapter.prototype._log = function (event, payload) {
        this.events.push({ event: event, payload: payload, at: Date.now() });
        if (this.events.length > 500) this.events.shift();
        if (this.verbose && typeof console !== 'undefined') {
            console.error('[adapter:null] ' + event);
        }
    };

    NullAdapter.prototype.onNodeCreated = function (node) { this._log('create', node.name); };
    NullAdapter.prototype.onNodeUpdated = function (node) { this._log('update', node.name); };
    NullAdapter.prototype.onNodeRemoved = function (id) { this._log('remove', id); };
    NullAdapter.prototype.onNodeReparented = function (node) { this._log('reparent', node.name); };
    NullAdapter.prototype.onSelectionChanged = function (node) { this._log('select', node && node.name); };
    NullAdapter.prototype.onSceneLoaded = function (doc) { this._log('load', doc.nodes.length); };
    NullAdapter.prototype.onMaterialCreated = function (mat) { this._log('material:create', mat.id); };
    NullAdapter.prototype.onMaterialChanged = function (mat, node) {
        this._log('material:set', (node && node.name) + ' -> ' + mat.id);
    };
    NullAdapter.prototype.onMorphChanged = function (node) { this._log('morph', node.name); };
    NullAdapter.prototype.beginBatch = function () { this._log('batch:begin', null); };
    NullAdapter.prototype.endBatch = function (ok) { this._log('batch:end', ok); };

    NullAdapter.prototype.dispose = function () { this.events = []; };

    if (isNode) module.exports = { NullAdapter: NullAdapter };
    else {
        g.VtfEngineCore = g.VtfEngineCore || {};
        g.VtfEngineCore.NullAdapter = NullAdapter;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
