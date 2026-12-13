/* ===== VTuber Forge — tests/test_engine_headless.js =====
 * Menguji lingkungan headless yang dipakai agen AI:
 *   - CLI: stdout bersih (JSON) & diagnostik hanya di stderr (bug #6)
 *   - MCP server: initialize, tools/list, tools/call, error handling, session
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'tools/vtf-engine/src/cli.js');
const MCP = path.join(ROOT, 'tools/vtf-engine/src/mcp_server.js');

let pass = 0;
const failures = [];
function test(name, fn) {
    try {
        fn();
        pass++;
        console.log('  ✓ ' + name);
    } catch (e) {
        failures.push(name);
        console.error('  ✗ ' + name + '\n    ' + (e.message || e));
        process.exitCode = 1;
    }
}

function runCli(args) {
    return spawnSync(process.execPath, [CLI].concat(args), { encoding: 'utf8', cwd: ROOT });
}

console.log('headless: CLI');

test('describe --json menghasilkan JSON murni di stdout', () => {
    const r = runCli(['describe', '--json']);
    assert.strictEqual(r.status, 0, 'exit ' + r.status + ': ' + r.stderr);
    assert.ok(!/\[vtf\]/.test(r.stdout), 'diagnostik bocor ke stdout');
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.schema, 'vtf-engine/2');
    assert.ok(j.primitives.length >= 10);
});

test('diagnostik hanya di stderr saat menyimpan file', () => {
    const tmp = path.join(os.tmpdir(), 'vtf-cli-' + Date.now() + '.json');
    const r = runCli(['io.save', '--out', tmp, '--json']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(JSON.parse(r.stdout).file);
    assert.ok(/tersimpan/.test(r.stderr), 'pesan diagnostik tidak ada di stderr');
    assert.ok(!/tersimpan/.test(r.stdout));
    assert.ok(fs.existsSync(tmp));
    fs.unlinkSync(tmp);
});

test('scene.create lalu io.save lalu io.load (roundtrip CLI)', () => {
    const tmp = path.join(os.tmpdir(), 'vtf-rt-' + Date.now() + '.json');
    let r = runCli(['scene.create', '--kind', 'torus', '--name', 'Ring', '--session', tmp, '--json']);
    assert.strictEqual(r.status, 0, r.stderr);
    const created = JSON.parse(r.stdout);
    assert.strictEqual(created.name, 'Ring');

    r = runCli(['io.save', '--out', tmp, '--session', tmp, '--json']);
    assert.strictEqual(r.status, 0, r.stderr);
    const doc = JSON.parse(fs.readFileSync(tmp, 'utf8'));
    assert.strictEqual(doc.schema, 'vtf-engine/2');
    assert.strictEqual(doc.nodes.length, 1);

    const empty2 = path.join(os.tmpdir(), 'vtf-load-' + Date.now() + '.json');
    fs.copyFileSync(tmp, empty2);
    r = runCli(['io.load', '--in', empty2, '--json']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(JSON.parse(r.stdout).scene.nodes, 1);
    fs.unlinkSync(tmp);
    fs.unlinkSync(empty2);
});

test('kesalahan runtime -> exit 2, JSON error tetap bisa diparse', () => {
    const r = runCli(['scene.remove', 'tidak-ada', '--json']);
    assert.strictEqual(r.status, 2, 'exit harus 2, dapat ' + r.status);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.ok, false);
    assert.ok(/tidak ditemukan/.test(j.error));
});

test('perintah tak dikenal -> exit 1', () => {
    const r = runCli(['terbang', '--json']);
    assert.strictEqual(r.status, 1);
});

test('batch atomik via CLI: gagal = scene tetap kosong', () => {
    const ops = JSON.stringify([
        { op: 'create', spec: { kind: 'box', name: 'A' } },
        { op: 'create', spec: { kind: 'salah' } }
    ]);
    const r = runCli(['batch', '--ops', ops, '--json']);
    assert.strictEqual(r.status, 2);
    assert.ok(/operasi #2/.test(JSON.parse(r.stdout).error));
});

test('geo.check melaporkan valid untuk semua primitif', () => {
    ['box', 'sphere', 'cone', 'torus', 'cylinder', 'capsule', 'plane', 'roundedBox', 'bone'].forEach((k) => {
        const r = runCli(['geo.check', '--kind', k, '--json']);
        assert.strictEqual(r.status, 0, k + ': ' + r.stderr);
        const j = JSON.parse(r.stdout);
        assert.strictEqual(j.valid, true, k + ' tidak valid: ' + j.issues.join(';'));
    });
});

test('--session mempertahankan scene antar perintah', () => {
    const sess = path.join(os.tmpdir(), 'vtf-sess-' + Date.now() + '.json');
    let r = runCli(['scene.create', '--kind', 'cone', '--name', 'S1', '--session', sess, '--json']);
    assert.strictEqual(r.status, 0, r.stderr);
    r = runCli(['scene.list', '--session', sess, '--json']);
    assert.strictEqual(r.status, 0, r.stderr);
    const list = JSON.parse(r.stdout);
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].name, 'S1');
    fs.unlinkSync(sess);
});

// ------------------------------------------------------------------- MCP

function mcpSession(lines) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [MCP], { cwd: ROOT });
        let out = '';
        let err = '';
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error('timeout MCP; stderr=' + err));
        }, 15000);
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { err += d; });
        child.on('error', reject);
        child.on('close', () => {
            clearTimeout(timer);
            const msgs = out.trim().split('\n').filter(Boolean).map((l) => {
                try { return JSON.parse(l); } catch (e) { return { parseError: l }; }
            });
            resolve({ msgs, stderr: err });
        });
        lines.forEach((l) => child.stdin.write(JSON.stringify(l) + '\n'));
        child.stdin.end();
    });
}

async function mcpTests() {
    console.log('\nheadless: MCP server');

    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };
    const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
    const createBatch = {
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: {
            name: 'scene.batch_execute',
            arguments: {
                ops: [
                    { op: 'create', spec: { kind: 'torus', name: 'Ring' } },
                    { op: 'create', spec: { kind: 'cone', name: 'Spike' } },
                    { op: 'material', target: 'Ring', props: { diffuse: [1, 0.2, 0.1] } }
                ]
            }
        }
    };
    const badBatch = {
        jsonrpc: '2.0', id: 4, method: 'tools/call',
        params: {
            name: 'scene.batch_execute',
            arguments: { ops: [{ op: 'create', spec: { kind: 'nope' } }] }
        }
    };
    const evalCall = {
        jsonrpc: '2.0', id: 5, method: 'tools/call',
        params: { name: 'engine.evaluate', arguments: { code: 'return scene.list().map(n=>n.name)' } }
    };
    const palette = {
        jsonrpc: '2.0', id: 6, method: 'tools/call',
        params: { name: 'palette.run', arguments: { command: 'tambah kapsul biru' } }
    };
    const unknownTool = {
        jsonrpc: '2.0', id: 7, method: 'tools/call',
        params: { name: 'tidak.ada', arguments: {} }
    };
    const geometry = {
        jsonrpc: '2.0', id: 8, method: 'tools/call',
        params: { name: 'geo.check', arguments: { kind: 'capsule' } }
    };

    const res = await mcpSession([init, list, createBatch, badBatch, evalCall, palette, unknownTool, geometry]);
    const byId = (id) => res.msgs.find((m) => m.id === id);

    test('initialize mengembalikan protocolVersion & serverInfo', () => {
        const m = byId(1);
        assert.ok(m && m.result, 'tidak ada respons initialize');
        assert.ok(m.result.protocolVersion);
        assert.strictEqual(m.result.serverInfo.name, 'vtuber-forge-engine');
    });

    test('tools/list memuat tool inti (engine.evaluate, scene.batch_execute, palette.run)', () => {
        const m = byId(2);
        const names = m.result.tools.map((t) => t.name);
        ['engine.evaluate', 'scene.batch_execute', 'palette.run', 'avatar.expression', 'material.set'].forEach((n) => {
            assert.ok(names.indexOf(n) !== -1, 'tool ' + n + ' tidak terdaftar');
        });
        assert.ok(names.length >= 15, 'terlalu sedikit tool: ' + names.length);
    });

    test('scene.batch_execute dari MCP berhasil & atomik', () => {
        const m = byId(3);
        assert.ok(m.result, JSON.stringify(m));
        assert.strictEqual(m.result.structuredContent.count, 3);
        assert.strictEqual(m.result.isError, false);
    });

    test('batch gagal via MCP mengembalikan isError, bukan crash', () => {
        const m = byId(4);
        assert.strictEqual(m.result.isError, true);
        assert.ok(/operasi #1/.test(m.result.content[0].text));
    });

    test('engine.evaluate dari MCP mengembalikan data scene', () => {
        const m = byId(5);
        assert.strictEqual(m.result.isError, false);
        const data = m.result.structuredContent;
        assert.strictEqual(data.ok, true);
        assert.deepStrictEqual(data.result, ['Ring', 'Spike']);
    });

    test('palette.run memahami bahasa natural "tambah kapsul biru"', () => {
        const m = byId(6);
        const sc = m.result.structuredContent;
        assert.strictEqual(sc.kind, 'capsule');
        assert.deepStrictEqual(sc.color, [0.22, 0.45, 0.9]);
    });

    test('tool tak dikenal -> JSON-RPC error, server tetap hidup', () => {
        const m = byId(7);
        assert.ok(m.error, 'harus error JSON-RPC');
        assert.ok(/tidak dikenal/.test(m.error.message));
        assert.ok(byId(8).result, 'server mati setelah tool tak dikenal');
    });

    test('geo.check via MCP melaporkan valid', () => {
        const m = byId(8);
        assert.strictEqual(m.result.structuredContent.valid, true);
    });

    test('stdout MCP hanya JSON (diagnostik di stderr)', () => {
        assert.ok(!res.msgs.some((m) => m.parseError), 'ada baris non-JSON di stdout');
        assert.ok(/vtf-mcp/.test(res.stderr), 'log server tidak ada di stderr');
    });

    test('session MCP menulis state ke disk', async () => {
        const sess = path.join(os.tmpdir(), 'vtf-mcp-sess-' + Date.now() + '.json');
        const child = spawn(process.execPath, [MCP, '--session', sess], { cwd: ROOT });
        await new Promise((resolve) => {
            child.stdin.write(JSON.stringify({
                jsonrpc: '2.0', id: 1, method: 'tools/call',
                params: { name: 'scene.create', arguments: { kind: 'sphere', name: 'Simpan' } }
            }) + '\n');
            child.stdin.end();
            child.on('close', resolve);
        });
        assert.ok(fs.existsSync(sess), 'sesi tidak ditulis');
        const doc = JSON.parse(fs.readFileSync(sess, 'utf8'));
        assert.strictEqual(doc.nodes[0].name, 'Simpan');
        fs.unlinkSync(sess);
    });
}

mcpTests().then(() => {
    console.log('\n' + pass + ' pengujian headless lulus' + (failures.length ? ' — gagal: ' + failures.join(', ') : ''));
}).catch((e) => {
    console.error('MCP test fatal: ' + (e.stack || e));
    process.exitCode = 1;
});
