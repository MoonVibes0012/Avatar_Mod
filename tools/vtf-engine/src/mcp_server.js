#!/usr/bin/env node
/* ===== VTuber Forge — tools/vtf-engine/src/mcp_server.js =====
 * Server MCP (Model Context Protocol) untuk engine headless.
 *
 * Transport: JSON-RPC 2.0, newline-delimited, lewat stdin/stdout.
 * (stdout HANYA protokol; semua diagnostik ke stderr.)
 *
 * Ini yang membuat editor "agent-friendly": Claude/Cursor/AI lokal bisa
 * memanggil tool yang sama dengan yang dipakai UI, tanpa emulator Android.
 *
 * Daftar tool inti:
 *   engine.describe, engine.evaluate, scene.batch_execute, scene.create,
 *   scene.list, scene.inspect, scene.remove, material.set, avatar.create,
 *   avatar.expression, history.undo, history.redo, palette.run, io.save,
 *   io.export_obj, geo.list, geo.check, engine.execute_script, fs.read,
 *   fs.write, skills.list, skills.run, skills.plan, stage.build, stage.clear,
 *   anim.mixer, lipsync.text
 *
 * Jalankan:  node tools/vtf-engine/src/mcp_server.js --session /tmp/scene.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createEngine } = require('../../../app/src/main/assets/js/engine/core/engine.js');
const Skills = require('../../../app/src/main/assets/js/ai/llm_skills.js');
const Stage = require('../../../app/src/main/assets/js/scene/stage_builder.js');
const LipSync = require('../../../app/src/main/assets/js/animation/lip_sync.js');
const Mixer = require('../../../app/src/main/assets/js/animation/mixer.js');

const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'vtuber-forge-engine', title: 'VTuber Forge Headless Engine', version: '2.1.0' };

function log(...a) {
    process.stderr.write('[vtf-mcp] ' + a.join(' ') + '\n');
}

function parseArgv() {
    const args = { session: null };
    const argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--session') args.session = argv[++i];
    }
    return args;
}

const opts = parseArgv();
const engine = createEngine({ historyLimit: 100 });

if (opts.session && fs.existsSync(path.resolve(opts.session))) {
    try {
        engine.scene.loadDocument(engine.io.parse(fs.readFileSync(path.resolve(opts.session), 'utf8')), { noUndo: true });
        engine.history.reset(engine.scene.snapshot(), 'session');
        log('sesi dimuat: ' + engine.scene.list().length + ' objek');
    } catch (e) {
        log('gagal memuat sesi: ' + e.message);
    }
}

function persist() {
    if (!opts.session) return;
    try {
        fs.writeFileSync(path.resolve(opts.session), engine.io.serialize(engine.scene.toDocument(), { pretty: true }));
    } catch (e) {
        log('gagal menyimpan sesi: ' + e.message);
    }
}

// --------------------------------------------------------------------- tools

const TOOLS = [
    {
        name: 'engine.describe',
        description: 'Ringkasan kemampuan engine: primitif, limit, ekspresi, API, statistik scene.',
        inputSchema: { type: 'object', properties: {} },
        handler: () => engine.describe()
    },
    {
        name: 'engine.evaluate',
        description: 'Jalankan kode JS terhadap engine headless (scene/material/avatar/history/io). Variabel tersedia: scene, material, avatar, history, geometry, io, engine. Kembalikan nilai terakhir via `return`.',
        inputSchema: {
            type: 'object',
            properties: { code: { type: 'string', description: 'Kode JS. Contoh: scene.create({kind:"torus",name:"Ring"})' } },
            required: ['code']
        },
        mutates: true,
        handler: (a) => {
            const res = engine.evaluate(a.code);
            if (!res.ok) throw new Error(res.error + (res.logs.length ? ' | log: ' + res.logs.join(' ; ') : ''));
            return res;
        }
    },
    {
        name: 'scene.batch_execute',
        description: 'Eksekusi banyak operasi scene secara ATOMIK: semua sukses atau tidak ada perubahan sama sekali. Satu entri undo.',
        inputSchema: {
            type: 'object',
            properties: {
                ops: { type: 'array', items: { type: 'object' }, description: 'Daftar operasi: create/update/move/remove/material/expression/select/reparent/duplicate' },
                label: { type: 'string' }
            },
            required: ['ops']
        },
        mutates: true,
        handler: (a) => {
            const results = engine.scene.batch(a.ops, { label: a.label || 'mcp-batch' });
            return {
                ok: true,
                count: results.length,
                names: results.map((r) => (r && r.name) || (r && r.ok ? 'ok' : String(r))),
                scene: engine.scene.stats()
            };
        }
    },
    {
        name: 'scene.create',
        description: 'Buat primitif: box, roundedBox, sphere, cylinder, cone, torus, capsule, plane, bone, humanoidBone.',
        inputSchema: {
            type: 'object',
            properties: {
                kind: { type: 'string', description: 'Nama primitif; alias "type" juga diterima.' },
                type: { type: 'string', description: 'Alias lama untuk kind.' },
                name: { type: 'string' },
                position: { type: 'array', items: { type: 'number' } },
                rotation: { type: 'array', items: { type: 'number' } },
                scale: { type: 'array', items: { type: 'number' } },
                color: { type: 'array', items: { type: 'number' } },
                params: { type: 'object' }
            },
            required: ['kind']
        },
        mutates: true,
        handler: (a) => {
            const kind = a.kind || a.type;
            if (!kind) {
                throw new Error('kind wajib diisi. Pilihan: ' + engine.geometry.describe().map((g) => g.kind).join(', '));
            }
            const known = engine.geometry.describe().map((g) => g.kind);
            if (known.indexOf(kind) === -1) {
                throw new Error('primitif tidak dikenal: ' + kind + '. Pilihan: ' + known.join(', '));
            }
            const node = engine.scene.create({
                kind,
                name: a.name,
                position: a.position,
                rotation: a.rotation,
                scale: a.scale,
                color: a.color,
                params: a.params
            });
            return { id: node.id, name: node.name, kind, scene: engine.scene.stats() };
        }
    },
    {
        name: 'scene.list',
        description: 'Daftar objek di scene.',
        inputSchema: { type: 'object', properties: {} },
        handler: () => engine.scene.list().map((n) => ({
            id: n.id, name: n.name, kind: (n.geometry && n.geometry.kind) || n.type, parent: n.parent
        }))
    },
    {
        name: 'scene.inspect',
        description: 'Detail satu objek + materialnya. Tanpa "target", mengembalikan ringkasan scene.',
        inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
        handler: (a) => {
            if (!a.target) {
                return { scene: engine.scene.stats(), nodes: engine.scene.list().map((n) => ({ id: n.id, name: n.name })) };
            }
            const node = engine.scene.get(a.target);
            if (!node) {
                throw new Error('objek tidak ditemukan: ' + a.target +
                    '. Nama tersedia: ' + engine.scene.list().map((n) => n.name).join(', '));
            }
            return { node, material: engine.material.of(node) };
        }
    },
    {
        name: 'scene.remove',
        description: 'Hapus objek (beserta anak-anaknya).',
        inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
        mutates: true,
        handler: (a) => {
            if (!engine.scene.remove(a.target)) throw new Error('objek tidak ditemukan: ' + a.target);
            return { removed: a.target, scene: engine.scene.stats() };
        }
    },
    {
        name: 'material.set',
        description: 'Ubah material. Target "all" untuk semua objek. Material ditulis ulang + update() sehingga langsung terlihat.',
        inputSchema: {
            type: 'object',
            properties: {
                target: { type: 'string' },
                diffuse: { type: 'array', items: { type: 'number' } },
                gloss: { type: 'number' },
                metalness: { type: 'number' },
                opacity: { type: 'number' },
                emissive: { type: 'array', items: { type: 'number' } }
            },
            required: ['target']
        },
        mutates: true,
        handler: (a) => engine.material.set(a)
    },
    {
        name: 'avatar.create',
        description: 'Buat avatar dasar dengan root grup tak terlihat (spin/pulse memutar seluruh avatar).',
        inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
        mutates: true,
        handler: (a) => engine.avatar.createBase({ name: a.name })
    },
    {
        name: 'avatar.expression',
        description: 'Terapkan ekspresi ke SEMUA mesh bermorph di scene (bukan hanya objek terpilih). Preset: neutral, blink, happy, smile, laugh, sad, angry, surprised, shock, wink, cool, love.',
        inputSchema: {
            type: 'object',
            properties: {
                preset: { type: 'string' },
                intensity: { type: 'number' },
                target: { type: 'string' }
            },
            required: ['preset']
        },
        mutates: true,
        handler: (a) => engine.avatar.expression(a)
    },
    {
        name: 'history.undo',
        description: 'Undo satu langkah (satu dokumen, satu stack).',
        inputSchema: { type: 'object', properties: {} },
        mutates: true,
        handler: () => engine.history.undo()
    },
    {
        name: 'history.redo',
        description: 'Redo satu langkah.',
        inputSchema: { type: 'object', properties: {} },
        mutates: true,
        handler: () => engine.history.redo()
    },
    {
        name: 'palette.run',
        description: 'Jalankan perintah Command Palette secara headless, mis. "buat avatar", "tambah torus", "set merah semua", "ekspresi senyum", "export obj".',
        inputSchema: {
            type: 'object',
            properties: {
                command: { type: 'string', description: 'Kalimat perintah, mis. "buat torus merah".' },
                query: { type: 'string', description: 'Alias untuk command (dipakai UI chat).' }
            }
        },
        mutates: true,
        handler: (a) => {
            const text = String(a.command || a.query || '').trim();
            if (!text) throw new Error('command kosong. Contoh: "buat avatar dasar", "tambah torus", "ekspresi senyum".');
            const res = runPalette(text);
            if (res && res.ok === false) throw new Error(res.message || 'perintah tidak dikenali');
            return res;
        }
    },
    {
        name: 'io.save',
        description: 'Simpan scene ke berkas vtf-engine/2 JSON.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        mutates: true,
        handler: (a) => {
            const p = path.resolve(a.path);
            const text = engine.io.serialize(engine.scene.toDocument(), { pretty: true });
            fs.writeFileSync(p, text);
            return { file: p, bytes: text.length, schema: engine.schema };
        }
    },
    {
        name: 'io.export_obj',
        description: 'Ekspor scene ke OBJ (+MTL opsional).',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        handler: (a) => {
            const p = path.resolve(a.path);
            const doc = engine.scene.toDocument();
            const res = engine.io.exportOBJ(doc);
            fs.writeFileSync(p, res.text);
            const mtl = p.replace(/\.obj$/i, '') + '.mtl';
            fs.writeFileSync(mtl, engine.io.exportMTL(doc));
            return { file: p, mtl, vertices: res.vertices, objects: res.exported, skipped: res.skipped };
        }
    },
    {
        name: 'geo.list',
        description: 'Daftar primitif dan batas parameter (MAX_VERTICES/MAX_SEG/MAX_RING).',
        inputSchema: { type: 'object', properties: {} },
        handler: () => ({ primitives: engine.geometry.describe(), limits: engine.geometry.LIMITS })
    },
    {
        name: 'engine.execute_script',
        description: 'Menjalankan skrip JS di sandbox engine (tanpa fs/process). ' +
            'Argumen: code, dryRun (true = rollback sesudah eksekusi), ctx (objek JSON).',
        inputSchema: {
            type: 'object',
            properties: {
                code: { type: 'string' },
                dryRun: { type: 'boolean' },
                ctx: { type: 'object' }
            },
            required: ['code']
        },
        handler: (a) => {
            const res = engine.execute_script(String(a.code || ''), a.ctx || {}, { dryRun: !!a.dryRun });
            persist();
            return res;
        }
    },
    {
        name: 'fs.read',
        description: 'Membaca berkas teks di dalam workspace (VTF_FS_ROOT, default cwd). ' +
            'Path relatif di-resolve terhadap root; keluar dari root ditolak.',
        inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' }, maxBytes: { type: 'number' } },
            required: ['path']
        },
        handler: (a) => {
            const p = safePath(a.path);
            if (!fs.existsSync(p)) throw new Error('Berkas tidak ada: ' + a.path);
            const stat = fs.statSync(p);
            const max = Math.min(a.maxBytes || 262144, 2 * 1024 * 1024);
            const text = fs.readFileSync(p, 'utf8').slice(0, max);
            return { path: p, bytes: stat.size, truncated: stat.size > max, text };
        }
    },
    {
        name: 'fs.write',
        description: 'Menulis berkas teks di dalam workspace (VTF_FS_ROOT). ' +
            'Folder induk dibuat otomatis. Ditolak bila path keluar dari root.',
        inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' }, text: { type: 'string' }, append: { type: 'boolean' } },
            required: ['path', 'text']
        },
        handler: (a) => {
            const p = safePath(a.path);
            fs.mkdirSync(path.dirname(p), { recursive: true });
            if (a.append) fs.appendFileSync(p, String(a.text));
            else fs.writeFileSync(p, String(a.text));
            return { path: p, bytes: fs.statSync(p).size, append: !!a.append };
        }
    },
    {
        name: 'skills.list',
        description: 'Daftar 30+ skill NLU (id, grup, contoh, tool MCP) untuk agen/LLM.',
        inputSchema: { type: 'object', properties: { group: { type: 'string' } } },
        handler: (a) => Skills.describe()
    },
    {
        name: 'skills.run',
        description: 'Menjalankan satu skill berdasarkan id + argumen. ' +
            'Gunakan skills.list untuk melihat id.',
        inputSchema: {
            type: 'object',
            properties: { id: { type: 'string' }, args: { type: 'object' } },
            required: ['id']
        },
        handler: async (a) => {
            const out = await Skills.run(a.id, a.args || {}, { callTool: callToolLocal });
            persist();
            return out;
        }
    },
    {
        name: 'skills.plan',
        description: 'Mengubah kalimat bahasa Indonesia/Inggris menjadi daftar tool call.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        handler: (a) => ({ text: a.text, calls: Skills.plan(String(a.text || '')) })
    },
    {
        name: 'stage.build',
        description: 'Membangun panggung dari primitif: studio | void | room | concert. ' +
            'replace=false untuk menambah tanpa membersihkan panggung lama.',
        inputSchema: {
            type: 'object',
            properties: { preset: { type: 'string' }, replace: { type: 'boolean' } },
            required: ['preset']
        },
        handler: (a) => {
            const res = Stage.build(engine, a.preset, { replace: a.replace !== false });
            persist();
            return res;
        }
    },
    {
        name: 'stage.clear',
        description: 'Menghapus semua objek bertag stage.',
        inputSchema: { type: 'object', properties: {} },
        handler: () => ({ removed: Stage.clear(engine) })
    },
    {
        name: 'anim.mixer',
        description: 'Memutar clip prosedural/animasi pada mixer. action: play|stop|list|tick. ' +
            'preset idle|breath|sway membuat layer prosedural pada node.',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string' },
                clip: { type: 'string' },
                target: { type: 'string' },
                seconds: { type: 'number' }
            }
        },
        handler: (a) => mixerTool(a)
    },
    {
        name: 'lipsync.text',
        description: 'Mengubah teks menjadi viseme dan (opsional) menerapkannya ke morph mulut.',
        inputSchema: {
            type: 'object',
            properties: { text: { type: 'string' }, apply: { type: 'boolean' }, target: { type: 'string' } },
            required: ['text']
        },
        handler: (a) => {
            const info = LipSync.visemes(String(a.text));
            const ls = LipSync.create({ engine, target: a.target });
            const meta = ls.speak(String(a.text));
            let applied = null;
            if (a.apply) {
                for (let i = 0; i < 40; i++) ls.update(0.03);
                applied = ls.apply(engine, a.target);
            }
            return { seconds: meta.seconds, visemes: info.length, preview: info.slice(0, 16), applied };
        }
    },
    {
        name: 'geo.check',
        description: 'Validasi geometri satu primitif: winding, degenerate triangle, batas vertex.',
        inputSchema: { type: 'object', properties: { kind: { type: 'string' }, params: { type: 'object' } }, required: ['kind'] },
        handler: (a) => {
            const geo = engine.geometry.build(a.kind, a.params || {});
            const v = engine.geometry.validate(geo);
            return { kind: a.kind, valid: v.ok, issues: v.issues, stats: geo.stats, bounds: geo.bounds };
        }
    }
];

const FS_ROOT = path.resolve(process.env.VTF_FS_ROOT || process.cwd());

function safePath(p) {
    if (!p || typeof p !== 'string') throw new Error('path wajib diisi');
    const abs = path.resolve(FS_ROOT, p);
    if (abs !== FS_ROOT && !abs.startsWith(FS_ROOT + path.sep)) {
        throw new Error('Path di luar workspace ditolak: ' + p);
    }
    return abs;
}

/** Bridge sinkron supaya Skills.run bisa memanggil tool MCP lain. */
function callToolLocal(name, args) {
    const t = TOOL_MAP[name];
    if (!t) return { isError: true, content: [{ type: 'text', text: 'Tool tidak dikenal: ' + name }] };
    try {
        const out = t.handler(args || {});
        const text = typeof out === 'string' ? out : JSON.stringify(out);
        return { content: [{ type: 'text', text }], structuredContent: out };
    } catch (e) {
        return { isError: true, content: [{ type: 'text', text: e.message }] };
    }
}

let _mixer = null;
function mixerTool(a) {
    if (!_mixer) _mixer = Mixer.create(engine);
    const action = (a.action || 'list').toLowerCase();
    if (action === 'list') return { clips: _mixer.list(), actions: _mixer.actions.length };
    if (action === 'tick') {
        const steps = Math.max(1, Math.min(240, Math.round(a.seconds ? a.seconds * 30 : 30)));
        for (let i = 0; i < steps; i++) _mixer.update(1 / 30);
        return { ticks: steps, stats: engine.scene.stats() };
    }
    if (action === 'stop') { _mixer.stopAll(); return { stopped: true }; }
    if (action === 'play') {
        const target = a.target || (engine.scene.list()[0] && engine.scene.list()[0].name) || 'Object';
        const preset = (a.clip || 'idle').toLowerCase();
        let layer = null;
        if (preset === 'breath') layer = Mixer.Mixer.proceduralBreath(target, {});
        else if (preset === 'sway') layer = Mixer.Mixer.proceduralSway(target, {});
        else layer = Mixer.Mixer.proceduralBreath(target, { amp: 1 });
        _mixer.addProceduralLayer(preset, layer, 1);
        return { playing: preset, target, layers: Object.keys(_mixer.procedural || {}) };
    }
    throw new Error('anim.mixer: action tidak dikenal (' + action + ')');
}

const TOOL_MAP = Object.create(null);
TOOLS.forEach((t) => { TOOL_MAP[t.name] = t; });

// ---------------------------------------------------------- palette (headless)

const COLOR_WORDS = {
    merah: [0.85, 0.22, 0.2], biru: [0.22, 0.45, 0.9], hijau: [0.24, 0.78, 0.42],
    kuning: [0.95, 0.82, 0.25], ungu: [0.68, 0.32, 0.92], putih: [0.95, 0.95, 0.95],
    hitam: [0.13, 0.13, 0.15], abu: [0.5, 0.5, 0.55], oranye: [0.95, 0.52, 0.2],
    pink: [0.95, 0.45, 0.7]
};

const KIND_WORDS = [
    ['rounded box', 'roundedBox'], ['roundedbox', 'roundedBox'],
    ['bola', 'sphere'], ['sphere', 'sphere'], ['kubus', 'box'], ['kotak', 'box'], ['box', 'box'],
    ['tabung', 'cylinder'], ['cylinder', 'cylinder'], ['silinder', 'cylinder'],
    ['kerucut', 'cone'], ['cone', 'cone'], ['torus', 'torus'], ['cincin', 'torus'], ['donat', 'torus'],
    ['kapsul', 'capsule'], ['capsule', 'capsule'], ['bidang', 'plane'], ['plane', 'plane'],
    ['bone', 'bone'], ['tulang', 'bone']
];

function runPalette(text) {
    const s = text.toLowerCase();
    if (/(avatar|karakter)/.test(s) && /(buat|baru|create)/.test(s)) {
        return engine.avatar.createBase({});
    }
    if (/ekspresi|expression|senyum|marah|sedih/.test(s)) {
        const preset = /senyum|smile/.test(s) ? 'smile'
            : /marah|angry/.test(s) ? 'angry'
                : /sedih|sad/.test(s) ? 'sad'
                    : /kaget|surprise/.test(s) ? 'surprised'
                        : /kedip|blink/.test(s) ? 'blink' : 'neutral';
        return engine.avatar.expression({ preset });
    }
    if (/export|ekspor/.test(s)) {
        if (/obj/.test(s)) {
            const p = path.resolve('/tmp/vtf-palette-export.obj');
            const doc = engine.scene.toDocument();
            const res = engine.io.exportOBJ(doc);
            fs.writeFileSync(p, res.text);
            return { file: p, objects: res.exported };
        }
        const p = path.resolve('/tmp/vtf-palette-export.json');
        fs.writeFileSync(p, engine.io.serialize(engine.scene.toDocument(), { pretty: true }));
        return { file: p };
    }
    if (/undo|batalkan/.test(s)) return engine.history.undo();
    if (/redo/.test(s)) return engine.history.redo();

    let kind = null;
    for (let i = 0; i < KIND_WORDS.length; i++) {
        if (s.indexOf(KIND_WORDS[i][0]) !== -1) { kind = KIND_WORDS[i][1]; break; }
    }
    let color = null;
    Object.keys(COLOR_WORDS).forEach((w) => { if (!color && s.indexOf(w) !== -1) color = COLOR_WORDS[w]; });

    if (color && !kind) {
        return engine.material.set({ target: 'all', diffuse: color });
    }
    if (kind) {
        const node = engine.scene.create({ kind, color: color || undefined });
        return { id: node.id, name: node.name, kind, color };
    }
    return {
        ok: false,
        message: 'Perintah palette tidak dikenali: "' + text + '". ' +
            'Contoh yang valid: "buat avatar dasar", "tambah torus", "warnai semua merah", ' +
            '"ekspresi senyum", "export obj", "undo".'
    };
}

// ------------------------------------------------------------------- protocol

function reply(id, result) {
    write({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message, data) {
    write({ jsonrpc: '2.0', id, error: { code, message, data } });
}

function write(obj) {
    process.stdout.write(JSON.stringify(obj) + '\n');
}

async function handle(msg) {
    const { id, method, params } = msg;
    if (!method) return replyError(id, -32600, 'Invalid Request');

    switch (method) {
        case 'initialize':
            return reply(id, {
                protocolVersion: PROTOCOL_VERSION,
                capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
                serverInfo: SERVER_INFO,
                instructions: 'Engine headless VTuber Forge. Mulai dari engine.describe, lalu scene.create / scene.batch_execute. Semua mutasi bisa di-undo.'
            });
        case 'initialized':
        case 'notifications/initialized':
            return;
        case 'ping':
            return reply(id, { pong: true, now: Date.now() });
        case 'tools/list':
            return reply(id, {
                tools: TOOLS.map((t) => ({
                    name: t.name,
                    description: t.description,
                    inputSchema: t.inputSchema,
                    annotations: { readOnlyHint: !t.mutates }
                }))
            });
        case 'tools/call': {
            const name = params && params.name;
            const args = (params && params.arguments) || {};
            const tool = TOOL_MAP[name];
            if (!tool) return replyError(id, -32602, 'tool tidak dikenal: ' + name);
            try {
                const data = await tool.handler(args);
                if (tool.mutates) persist();
                return reply(id, {
                    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
                    structuredContent: data,
                    isError: false
                });
            } catch (e) {
                log('tool ' + name + ' gagal: ' + e.message);
                return reply(id, {
                    content: [{ type: 'text', text: 'Error: ' + e.message }],
                    isError: true
                });
            }
        }
        case 'resources/list':
            return reply(id, {
                resources: [{
                    uri: 'vtf://engine/describe',
                    name: 'Engine capability descriptor',
                    mimeType: 'application/json'
                }]
            });
        case 'resources/read':
            return reply(id, {
                contents: [{
                    uri: 'vtf://engine/describe',
                    mimeType: 'application/json',
                    text: JSON.stringify(engine.describe(), null, 2)
                }]
            });
        case 'prompts/list':
            return reply(id, {
                prompts: [{
                    name: 'buat-avatar',
                    title: 'Buat avatar dasar + ekspresi',
                    description: 'Membuat avatar, memberi warna, dan menerapkan ekspresi senyum.'
                }]
            });
        case 'prompts/get':
            return reply(id, {
                description: 'Buat avatar dasar + ekspresi',
                messages: [{
                    role: 'user',
                    content: { type: 'text', text: 'Jalankan avatar.create, lalu avatar.expression {preset:"smile", intensity:0.8}.' }
                }]
            });
        default:
            return replyError(id, -32601, 'Method not found: ' + method);
    }
}

// buffer baris
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let msg;
        try {
            msg = JSON.parse(line);
        } catch (e) {
            replyError(null, -32700, 'Parse error');
            continue;
        }
        const onError = (e) => {
            log('handler gagal: ' + (e && e.message));
            replyError(null, -32603, 'internal error: ' + (e && e.message));
        };
        if (Array.isArray(msg)) {
            msg.forEach((m) => { handle(m).catch(onError); });
        } else {
            handle(msg).catch(onError);
        }
    }
});

process.stdin.on('end', () => {
    persist();
    process.exit(0);
});

log('siap (schema ' + engine.schema + ', ' + TOOLS.length + ' tools)');
