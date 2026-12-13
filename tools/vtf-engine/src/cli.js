#!/usr/bin/env node
/* ===== VTuber Forge — tools/vtf-engine/src/cli.js =====
 * Headless Engine CLI. Tanpa WebView, tanpa GPU, tanpa Android.
 *
 * Aturan keluaran (bug fix #6):
 *   - STDOUT  : hanya payload hasil (JSON bila --json). Bisa langsung di-pipe/parse.
 *   - STDERR  : seluruh diagnostik, progres, dan pesan error manusia.
 *   - exit 0 sukses / 1 kesalahan pemakaian / 2 kesalahan eksekusi.
 *
 * Contoh:
 *   node tools/vtf-engine/src/cli.js describe --json
 *   node tools/vtf-engine/src/cli.js scene.create --kind torus --name Ring --json
 *   node tools/vtf-engine/src/cli.js batch --ops '[{"op":"create","spec":{"kind":"cone"}}]' --json
 *   node tools/vtf-engine/src/cli.js eval --code "avatar.createBase({})" --json
 *   node tools/vtf-engine/src/cli.js geo.check --kind capsule --json
 *   node tools/vtf-engine/src/cli.js export.obj --out /tmp/avatar.obj --json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createEngine } = require('../../../app/src/main/assets/js/engine/core/engine.js');
const Schema = require('../../../app/src/main/assets/js/engine/core/schema.js');
const Geometry = require('../../../app/src/main/assets/js/engine/core/geometry.js');

const LOG_PREFIX = 'vtf';

function log(...args) {
    process.stderr.write('[' + LOG_PREFIX + '] ' + args.join(' ') + '\n');
}

function fail(msg, code) {
    process.stderr.write('[' + LOG_PREFIX + '][error] ' + msg + '\n');
    process.exitCode = code || 2;
}

// ------------------------------------------------------------------ arg parse

function parseArgs(argv) {
    const out = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('--')) {
            const key = a.slice(2);
            if (key === 'json' || key === 'pretty' || key === 'quiet' || key === 'help') {
                out[key] = true;
                continue;
            }
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) {
                out[key] = true;
            } else {
                out[key] = next;
                i++;
            }
        } else {
            out._.push(a);
        }
    }
    return out;
}

function numList(str) {
    if (Array.isArray(str)) return str.map(Number);
    return String(str).split(',').map((s) => Number(s.trim()));
}

function parseColor(v) {
    if (!v) return undefined;
    if (typeof v === 'string' && v.trim().startsWith('#')) {
        const hex = v.trim().slice(1);
        const n = parseInt(hex.length === 3
            ? hex.split('').map((c) => c + c).join('')
            : hex, 16);
        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
    return numList(v);
}

// ------------------------------------------------------------------- session

function loadSession(file) {
    if (!file) return null;
    const p = path.resolve(file);
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, 'utf8');
    return JSON.parse(raw);
}

function saveSession(file, engine) {
    if (!file) return;
    const p = path.resolve(file);
    fs.writeFileSync(p, Schema === null ? '{}' : JSON.stringify(engine.scene.toDocument(), null, 2));
    log('sesi disimpan: ' + p);
}

// -------------------------------------------------------------------- output

function emit(payload, args, humanText) {
    if (args.json) {
        process.stdout.write(JSON.stringify(payload === undefined ? null : payload, null, args.pretty ? 2 : 0) + '\n');
    } else if (humanText !== undefined) {
        process.stdout.write(humanText + '\n');
    } else {
        process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    }
}

// ------------------------------------------------------------------- commands

const COMMANDS = {
    describe: {
        usage: 'describe [--json]',
        run(engine, args) {
            return engine.describe();
        }
    },

    'scene.create': {
        usage: 'scene.create --kind <box|sphere|cone|torus|cylinder|capsule|plane|roundedBox|bone> [--name N] [--pos x,y,z] [--scale x,y,z] [--rot x,y,z] [--color #hex|r,g,b] [--json]',
        run(engine, args) {
            const kind = args.kind || args.type || 'box';
            const spec = {
                name: args.name,
                kind,
                position: args.pos ? numList(args.pos) : undefined,
                scale: args.scale ? numList(args.scale) : undefined,
                rotation: args.rot ? numList(args.rot) : undefined,
                color: parseColor(args.color)
            };
            const node = engine.scene.create(spec);
            if (args.position) node.transform.position = numList(args.position);
            return {
                id: node.id,
                name: node.name,
                kind,
                transform: node.transform,
                material: node.material,
                scene: engine.scene.stats()
            };
        }
    },

    geo: {
        usage: 'geo check [--kind K] [--json] | geo list [--json]',
        run(engine, args) {
            const sub = (args._ && args._[0]) || 'check';
            if (sub === 'list') {
                return { primitives: engine.geometry.describe(), limits: engine.geometry.LIMITS };
            }
            if (sub !== 'check') throw new Error('subperintah geo tidak dikenal: ' + sub + ' (check|list)');
            const kinds = args.kind
                ? [args.kind]
                : engine.geometry.describe().map((g) => g.kind);
            const rows = kinds.map((kind) => {
                const params = {};
                if (args.seg) params.segments = Number(args.seg);
                if (args.ring) params.rings = Number(args.ring);
                const geo = engine.geometry.build(kind, params);
                const v = engine.geometry.validate(geo);
                return {
                    kind,
                    ok: v.ok,
                    issues: v.issues,
                    vertices: geo.stats.vertices,
                    triangles: geo.stats.triangles,
                    windingFixed: geo.stats.windingFixed || 0
                };
            });
            return {
                checked: rows.length,
                failed: rows.filter((r) => !r.ok).length,
                windingFixed: rows.reduce((a, r) => a + r.windingFixed, 0),
                rows
            };
        }
    },

    'scene.list': {
        usage: 'scene.list [--json]',
        run(engine) {
            return engine.scene.list().map((n) => ({
                id: n.id,
                name: n.name,
                kind: (n.geometry && n.geometry.kind) || n.type,
                parent: n.parent,
                position: n.transform.position
            }));
        }
    },

    'scene.remove': {
        usage: 'scene.remove <nama|id> [--json]',
        run(engine, args) {
            const target = args._[0] || args.target;
            if (!target) throw new Error('butuh nama atau id objek');
            const ok = engine.scene.remove(target);
            if (!ok) throw new Error('objek tidak ditemukan: ' + target);
            return { removed: target, scene: engine.scene.stats() };
        }
    },

    'scene.inspect': {
        usage: 'scene.inspect <nama|id> [--json]',
        run(engine, args) {
            const target = args._[0] || args.target;
            const node = engine.scene.get(target);
            if (!node) throw new Error('objek tidak ditemukan: ' + target);
            const mat = engine.material.of(node);
            return { node, material: mat };
        }
    },

    batch: {
        usage: 'batch --ops <json-array> | --file ops.json [--json]',
        run(engine, args) {
            let ops = args.ops;
            if (args.file) ops = fs.readFileSync(path.resolve(args.file), 'utf8');
            if (!ops) throw new Error('butuh --ops atau --file');
            if (typeof ops === 'string') ops = JSON.parse(ops);
            const results = engine.scene.batch(ops, { label: 'cli-batch' });
            return {
                ok: true,
                count: results.length,
                results: results.map((r) => (r && r.name) ? { id: r.id, name: r.name } : r),
                scene: engine.scene.stats(),
                history: engine.history.describe()
            };
        }
    },

    eval: {
        usage: 'eval --code "<js>" | --file script.js [--json]',
        run(engine, args) {
            let code = args.code;
            if (args.file) code = fs.readFileSync(path.resolve(args.file), 'utf8');
            if (!code) throw new Error('butuh --code atau --file');
            const res = engine.evaluate(code);
            if (!res.ok) {
                const err = new Error(res.error);
                err.evalResult = res;
                throw err;
            }
            return res;
        }
    },

    'material.set': {
        usage: 'material.set --target all|<nama> [--color #hex] [--gloss 0..1] [--metal 0..1] [--opacity 0..1] [--json]',
        run(engine, args) {
            const props = {
                target: args.target || 'all',
                diffuse: parseColor(args.color),
                gloss: args.gloss !== undefined ? Number(args.gloss) : undefined,
                metalness: args.metal !== undefined ? Number(args.metal) : undefined,
                opacity: args.opacity !== undefined ? Number(args.opacity) : undefined
            };
            Object.keys(props).forEach((k) => props[k] === undefined && delete props[k]);
            return engine.material.set(props);
        }
    },

    'avatar.create': {
        usage: 'avatar.create [--name Avatar] [--json]',
        run(engine, args) {
            return engine.avatar.createBase({ name: args.name });
        }
    },

    'avatar.expression': {
        usage: 'avatar.expression --preset smile [--intensity 1] [--target N] [--json]',
        run(engine, args) {
            return engine.avatar.expression({
                preset: args.preset || args.name || 'neutral',
                intensity: args.intensity !== undefined ? Number(args.intensity) : 1,
                target: args.target
            });
        }
    },

    'geo.check': {
        usage: 'geo.check --kind cone [--segments N] [--json]',
        run(engine, args) {
            const kind = args.kind || 'box';
            const params = {};
            if (args.segments) params.segments = Number(args.segments);
            if (args.rings) params.rings = Number(args.rings);
            const geo = Geometry.build(kind, params);
            const valid = Geometry.validate(geo);
            return {
                kind,
                valid: valid.ok,
                issues: valid.issues,
                stats: geo.stats,
                bounds: geo.bounds
            };
        }
    },

    'geo.list': {
        usage: 'geo.list [--json]',
        run() {
            return { primitives: Geometry.describe(), limits: Geometry.LIMITS };
        }
    },

    'history.undo': {
        usage: 'history.undo [--json]',
        run(engine) {
            return engine.history.undo();
        }
    },

    'history.redo': {
        usage: 'history.redo [--json]',
        run(engine) {
            return engine.history.redo();
        }
    },

    'io.save': {
        usage: 'io.save --out scene.vforge.json [--json]',
        run(engine, args) {
            const out = args.out || args._[0];
            if (!out) throw new Error('butuh --out');
            const text = engine.io.serialize(engine.scene.toDocument(), { pretty: true });
            fs.writeFileSync(path.resolve(out), text);
            log('tersimpan: ' + path.resolve(out) + ' (' + text.length + ' byte)');
            return { file: path.resolve(out), bytes: text.length, schema: Schema.SCHEMA };
        }
    },

    'io.load': {
        usage: 'io.load --in scene.vforge.json [--json]',
        run(engine, args) {
            const input = args.in || args._[0];
            if (!input) throw new Error('butuh --in');
            const raw = fs.readFileSync(path.resolve(input), 'utf8');
            const doc = engine.io.parse(raw);
            engine.scene.loadDocument(doc);
            return { loaded: path.resolve(input), scene: engine.scene.stats() };
        }
    },

    'export.obj': {
        usage: 'export.obj --out model.obj [--mtl model.mtl] [--json]',
        run(engine, args) {
            const out = args.out || args._[0];
            if (!out) throw new Error('butuh --out');
            const doc = engine.scene.toDocument();
            const res = engine.io.exportOBJ(doc);
            fs.writeFileSync(path.resolve(out), res.text);
            const payload = {
                file: path.resolve(out),
                vertices: res.vertices,
                objects: res.exported,
                skipped: res.skipped
            };
            if (args.mtl) {
                fs.writeFileSync(path.resolve(args.mtl), engine.io.exportMTL(doc));
                payload.mtl = path.resolve(args.mtl);
            }
            return payload;
        }
    },

    'avatar.selftest': {
        usage: 'avatar.selftest [--json]',
        run(engine) {
            const engine2 = createEngine({});
            const av = engine2.avatar.createBase({});
            engine2.avatar.expression({ preset: 'smile', intensity: 0.8 });
            const root = engine2.scene.get(av.root);
            const report = {
                root: av.rootName,
                parts: av.parts.length,
                rootIsGroup: !!root && root.type === 'group',
                children: engine2.scene.list().filter((n) => n.parent === av.root).length
            };
            engine2.scene.batch([
                { op: 'create', spec: { kind: 'torus', name: 'Ring' } },
                { op: 'material', target: 'Ring', props: { diffuse: [1, 0.4, 0.1] } }
            ]);
            report.batchNodes = engine2.scene.list().length;
            engine2.history.undo();
            report.afterUndo = engine2.scene.list().length;
            return report;
        }
    },

    help: {
        usage: 'help',
        run() {
            return {
                usage: 'node tools/vtf-engine/src/cli.js <command> [options]',
                commands: Object.keys(COMMANDS).map((k) => ({ command: k, usage: COMMANDS[k].usage })),
                notes: [
                    'stdout hanya payload; diagnostik di stderr',
                    '--json untuk keluaran mesin, --pretty untuk indentasi',
                    '--session <file> mempertahankan scene antar perintah'
                ]
            };
        }
    }
};

// ----------------------------------------------------------------------- main

function main() {
    const args = parseArgs(process.argv.slice(2));
    const cmdName = args._[0] || (args.help ? 'help' : null);

    if (!cmdName || args.help) {
        const h = COMMANDS.help.run();
        if (args.json) emit(h, args);
        else {
            process.stdout.write('VTuber Forge — Headless Engine CLI\n\n');
            process.stdout.write('Pemakaian: ' + h.usage + '\n\n');
            h.commands.forEach((c) => process.stdout.write('  ' + c.command.padEnd(18) + c.usage + '\n'));
            process.stdout.write('\n');
            h.notes.forEach((n) => process.stdout.write('- ' + n + '\n'));
        }
        return;
    }

    const cmd = COMMANDS[cmdName];
    if (!cmd) {
        fail('perintah tidak dikenal: ' + cmdName + ' (coba `help`)', 1);
        return;
    }

    const engine = createEngine({ historyLimit: 200 });
    const session = args.session ? loadSession(args.session) : null;
    if (session) {
        try {
            engine.scene.loadDocument(engine.io.parse(session), { noUndo: true });
            engine.history.reset(engine.scene.snapshot(), 'session');
            log('sesi dimuat: ' + args.session + ' (' + engine.scene.list().length + ' objek)');
        } catch (e) {
            fail('gagal memuat sesi: ' + e.message);
            return;
        }
    }

    // argumen posisional (selain nama perintah)
    args._ = args._.slice(1);

    let result;
    try {
        result = cmd.run(engine, args);
    } catch (e) {
        if (!args.quiet) {
            if (e.evalResult && e.evalResult.logs && e.evalResult.logs.length) {
                e.evalResult.logs.forEach((l) => log(l));
            }
            fail(e.message, 2);
        } else {
            process.exitCode = 2;
        }
        if (args.json) {
            emit({ ok: false, error: e.message, code: e.code || null }, args);
        }
        return;
    }

    if (args.session) saveSession(args.session, engine);
    emit(result, args, summarize(cmdName, result));
}

function summarize(cmdName, result) {
    if (!result) return 'ok';
    if (cmdName === 'describe') {
        return 'VTuber Forge engine ' + result.version + ' — ' + result.primitives.length + ' primitif, skema ' + result.schema;
    }
    if (result.name && result.id) return result.name + ' (' + result.id + ') dibuat';
    if (result.scene) return 'scene: ' + result.scene.nodes + ' objek, ' + result.scene.materials + ' material';
    return JSON.stringify(result).slice(0, 400);
}

if (require.main === module) {
    main();
}

module.exports = { COMMANDS, main, parseArgs };
