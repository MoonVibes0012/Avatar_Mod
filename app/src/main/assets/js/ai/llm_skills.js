/* ===== VTuber Forge — js/ai/llm_skills.js =====
 * Skill Registry: 30+ kemampuan editor yang bisa dipanggil oleh chat, LLM
 * lokal, CLI headless, maupun agen MCP.
 *
 * Kenapa registry, bukan if-else raksasa:
 *   - Satu tempat untuk menambah kemampuan (data, bukan kode bercabang).
 *   - Setiap skill punya contoh kalimat → bisa dievaluasi otomatis
 *     (tests/test_llm_mcp_loop.js) sehingga regresi NLU ketahuan.
 *   - Prompt LLM dibangun dari registry: nama skill + contoh + argumen,
 *     sehingga model kecil (Qwen 0.5B/1.5B) tidak perlu menghafal API.
 *   - UI Skill Manager bisa menonaktifkan skill tanpa mengubah kode.
 *
 * Format skill:
 *   { id, title, group, desc, examples:[..], patterns:[RegExp],
 *     build(text, m) -> args|null, tool:'scene.create'|null, run?(args, ctx) }
 */
(function (g) {
    'use strict';

    var NUMWORD = {
        satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9, sepuluh: 10,
        one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
    };

    var COLORS = {
        merah: '#e04b5a', red: '#e04b5a', biru: '#4b7be0', blue: '#4b7be0',
        hijau: '#3fbf7f', green: '#3fbf7f', kuning: '#e8c15a', yellow: '#e8c15a',
        ungu: '#8c73d9', purple: '#8c73d9', pink: '#e87ab0', magenta: '#e87ab0',
        oranye: '#e88a3c', orange: '#e88a3c', hitam: '#1b1e26', black: '#1b1e26',
        putih: '#f0f3fa', white: '#f0f3fa', abu: '#9aa3b5', gray: '#9aa3b5', grey: '#9aa3b5',
        emas: '#e8c15a', gold: '#e8c15a', toska: '#3fd0c9', cyan: '#3fd0c9'
    };

    var PRIMITIVES = [
        [/kubus|kotak|box|cube/, 'box'],
        [/rounded|membulat|kotak halus/, 'roundedBox'],
        [/bola|sphere|bulat/, 'sphere'],
        [/kapsul|capsule/, 'capsule'],
        [/silinder|tabung|cylinder/, 'cylinder'],
        [/kerucut|cone/, 'cone'],
        [/cincin|torus|ring/, 'torus'],
        [/bidang|plane|lantai|floor/, 'plane'],
        [/tulang humanoid|humanoid bone/, 'humanoidBone'],
        [/tulang|bone/, 'bone']
    ];

    function num(s, dflt) {
        var m = /(-?\d+(?:[.,]\d+)?)/.exec(String(s));
        if (m) return Number(m[1].replace(',', '.'));
        var w = new RegExp('\\b(' + Object.keys(NUMWORD).join('|') + ')\\b', 'i').exec(String(s));
        if (w) return NUMWORD[w[1].toLowerCase()];
        return dflt;
    }

    function color(s) {
        var hex = /#?([0-9a-f]{6})\b/i.exec(s);
        if (hex) return '#' + hex[1];
        for (var k in COLORS) {
            if (new RegExp('\\b' + k + '\\b', 'i').test(s)) return COLORS[k];
        }
        return null;
    }

    function quoted(s) {
        var q = /["“']([^"”']{2,32})["”']/.exec(s);
        return q ? q[1] : null;
    }

    function pickPrimitive(s) {
        for (var i = 0; i < PRIMITIVES.length; i++) if (PRIMITIVES[i][0].test(s)) return PRIMITIVES[i][1];
        return null;
    }

    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    // --------------------------------------------------------------- registry

    var SKILLS = [
        {
            id: 'avatar.create', title: 'Buat avatar dasar', group: 'avatar',
            desc: 'Karakter lengkap (kepala, mata, badan, lengan, kaki) + 6 shape wajah.',
            examples: ['buat avatar dasar', 'bikin karakter', 'create base avatar'],
            patterns: [/(avatar|karakter|character).{0,12}(buat|bikin|tambah|create|baru)/i, /(buat|bikin|create).{0,12}(avatar|karakter)/i],
            build: function () { return {}; },
            tool: 'avatar.create'
        },
        {
            id: 'avatar.expression', title: 'Ekspresi wajah', group: 'avatar',
            desc: 'Preset ekspresi: happy, angry, sad, surprised, blink, neutral, wink.',
            examples: ['ekspresi senang', 'wajah marah', 'tersenyum'],
            patterns: [/ekspresi|expression|wajah|muka|tersenyum|senyum|marah|sedih|kaget|kedip|netral/i],
            build: function (s) {
                var map = [
                    [/senang|bahagia|happy|smile|tersenyum|senyum/, 'happy'],
                    [/marah|kesal|angry/, 'angry'],
                    [/sedih|sad|menangis/, 'sad'],
                    [/kaget|terkejut|surprise|shock/, 'surprised'],
                    [/kedip|blink|wink/, 'blink'],
                    [/netral|neutral|diam|reset wajah/, 'neutral']
                ];
                for (var i = 0; i < map.length; i++) if (map[i][0].test(s)) return { preset: map[i][1] };
                return null;
            },
            tool: 'avatar.expression'
        },
        {
            id: 'scene.create', title: 'Tambah objek primitif', group: 'scene',
            desc: 'Membuat primitif (box, sphere, cylinder, cone, torus, capsule, plane, bone).',
            examples: ['tambah 3 box merah', 'buat bola biru', 'spawn torus'],
            patterns: [/(buat|bikin|tambah|tambahkan|create|add|spawn)/i],
            build: function (s) {
                var t = pickPrimitive(s);
                if (!t) return null;
                var count = clamp(Math.round(num(s, 1)), 1, 12);
                return { type: t, count: count, name: quoted(s) || undefined, color: color(s) || undefined };
            },
            tool: 'scene.create'
        },
        {
            id: 'material.color', title: 'Warnai objek', group: 'material',
            desc: 'Mengubah warna material objek terpilih.',
            examples: ['warnai jadi biru', 'ganti warna merah'],
            patterns: [/warna|warnai|cat|color|material/i],
            build: function (s) {
                var c = color(s);
                return c ? { color: c } : null;
            },
            tool: 'material.set'
        },
        {
            id: 'material.gloss', title: 'Atur kilap', group: 'material',
            desc: 'Gloss/metalness material.',
            examples: ['gloss 0.8', 'buat metalik'],
            patterns: [/gloss|kilap|mengkilap|metal|metalik/i],
            build: function (s) {
                var out = {};
                var g1 = /gloss\s*(\d+(?:[.,]\d+)?)/i.exec(s);
                if (g1) out.gloss = Number(g1[1].replace(',', '.'));
                var m1 = /metal(?:ness)?\s*(\d+(?:[.,]\d+)?)/i.exec(s);
                if (m1) out.metalness = Number(m1[1].replace(',', '.'));
                else if (/metalik|metal/i.test(s)) out.metalness = 0.85;
                return (out.gloss !== undefined || out.metalness !== undefined) ? out : null;
            },
            tool: 'material.set'
        },
        {
            id: 'transform.scale', title: 'Skala objek', group: 'transform',
            desc: 'Memperbesar/memperkecil objek terpilih.',
            examples: ['perbesar 1.5', 'perkecil'],
            patterns: [/perbesar|besarkan|skala|scale|perkecil|kecilkan|shrink/i],
            build: function (s) {
                var k = num(s, 1.25);
                if (/perkecil|kecilkan|shrink/i.test(s) && k >= 1) k = 1 / k;
                return { scale: clamp(k, 0.05, 20) };
            },
            tool: 'transform.set'
        },
        {
            id: 'transform.move', title: 'Geser objek', group: 'transform',
            desc: 'Geser objek pada sumbu X/Y/Z.',
            examples: ['geser ke atas 0.5', 'pindah ke kanan', 'angkat 1'],
            patterns: [/geser|pindah|move|angkat|turun|naik|kanan|kiri|depan|belakang/i],
            build: function (s) {
                var d = Math.abs(num(s, 0.5));
                if (/atas|naik|angkat|up\b/i.test(s)) return { dy: d };
                if (/bawah|turun|down\b/i.test(s)) return { dy: -d };
                if (/kanan|right\b/i.test(s)) return { dx: d };
                if (/kiri|left\b/i.test(s)) return { dx: -d };
                if (/depan|maju|forward/i.test(s)) return { dz: d };
                if (/belakang|mundur|back/i.test(s)) return { dz: -d };
                return null;
            },
            tool: 'transform.nudge'
        },
        {
            id: 'transform.rotate', title: 'Rotasi objek', group: 'transform',
            desc: 'Memutar objek pada sumbu Y (derajat).',
            examples: ['putar 45 derajat', 'rotasi 90'],
            patterns: [/rotasi|rotate|putar/i],
            build: function (s) {
                var d = num(s, 45);
                if (/kiri|counter|berlawanan/i.test(s)) d = -d;
                return { ry: clamp(d, -360, 360) };
            },
            tool: 'transform.set'
        },
        {
            id: 'transform.reset', title: 'Reset transform', group: 'transform',
            desc: 'Mengembalikan posisi/rotasi/skala objek.',
            examples: ['reset posisi', 'kembalikan transform'],
            patterns: [/reset (posisi|transform)|kembalikan posisi/i],
            build: function () { return {}; },
            tool: 'transform.reset'
        },
        {
            id: 'object.duplicate', title: 'Duplikat objek', group: 'object',
            desc: 'Menyalin objek terpilih.',
            examples: ['duplikat', 'clone objek'],
            patterns: [/duplikat|duplicate|clone|kopi/i],
            build: function () { return {}; },
            tool: 'scene.duplicate'
        },
        {
            id: 'object.delete', title: 'Hapus objek', group: 'object',
            desc: 'Menghapus objek (terpilih atau berdasarkan nama).',
            examples: ['hapus objek', 'buang box-1'],
            patterns: [/hapus|delete|buang|hilangkan/i],
            build: function (s) { return quoted(s) ? { name: quoted(s) } : {}; },
            tool: 'scene.delete'
        },
        {
            id: 'object.select', title: 'Pilih objek', group: 'object',
            desc: 'Memilih objek berdasarkan nama.',
            examples: ['pilih box-1', 'select kepala'],
            patterns: [/pilih|select/i],
            build: function (s) {
                var n = quoted(s) || /pilih\s+([\w\- ]{2,32})/i.exec(s);
                return n ? { name: typeof n === 'string' ? n : n[1].trim() } : null;
            },
            tool: 'scene.select'
        },
        {
            id: 'scene.list', title: 'Daftar objek', group: 'scene',
            desc: 'Menampilkan isi scene.',
            examples: ['isi scene', 'daftar objek'],
            patterns: [/isi scene|daftar objek|list object|apa saja di scene|scene apa/i],
            build: function () { return {}; },
            tool: 'scene.list'
        },
        {
            id: 'scene.clear', title: 'Scene baru', group: 'scene',
            desc: 'Menghapus seluruh objek.',
            examples: ['bersihkan scene', 'scene baru'],
            patterns: [/bersihkan|kosongkan|scene baru|new scene|clear scene/i],
            build: function () { return { confirm: true }; },
            tool: 'scene.clear'
        },
        {
            id: 'history.undo', title: 'Undo', group: 'history',
            desc: 'Membatalkan aksi terakhir.',
            examples: ['undo', 'batalkan'],
            patterns: [/undo|batalkan|batalin/i],
            build: function () { return {}; },
            tool: 'history.undo'
        },
        {
            id: 'history.redo', title: 'Redo', group: 'history',
            desc: 'Mengulang aksi yang dibatalkan.',
            examples: ['redo', 'ulangi'],
            patterns: [/redo|ulangi/i],
            build: function () { return {}; },
            tool: 'history.redo'
        },
        {
            id: 'scene.save', title: 'Simpan scene', group: 'io',
            desc: 'Menyimpan scene .vforge.json ke perangkat.',
            examples: ['simpan scene', 'save'],
            // \b penting: tanpa itu "saya" cocok dengan "save" dan perintah
            // vision/rag kalah oleh scene.save.
            patterns: [/\bsimpan\b|\bsave\b/i],
            build: function () { return {}; },
            tool: 'scene.save'
        },
        {
            id: 'export.obj', title: 'Ekspor OBJ', group: 'io',
            desc: 'Ekspor geometri ke OBJ.',
            examples: ['ekspor obj'],
            patterns: [/ekspor|export/i],
            build: function (s) { return /obj/i.test(s) ? {} : null; },
            tool: 'export.obj'
        },
        {
            id: 'export.glb', title: 'Ekspor GLB', group: 'io',
            desc: 'Ekspor scene ke GLB.',
            examples: ['ekspor glb'],
            patterns: [/ekspor|export/i],
            build: function (s) { return /glb|gltf/i.test(s) ? {} : null; },
            tool: 'export.glb'
        },
        {
            id: 'export.png', title: 'Screenshot', group: 'io',
            desc: 'Menyimpan tangkapan viewport PNG.',
            examples: ['screenshot', 'ekspor png'],
            patterns: [/screenshot|tangkapan layar|snapshot|png/i],
            build: function () { return {}; },
            tool: 'export.png'
        },
        {
            id: 'morph.scan', title: 'Pindai morph', group: 'morph',
            desc: 'Memindai blendshape pada objek terpilih.',
            examples: ['pindai morph', 'scan blendshape'],
            patterns: [/pindai|scan/i],
            build: function (s) { return /morph|blend|shape/i.test(s) ? {} : null; },
            tool: 'morph.scan'
        },
        {
            id: 'morph.face_shapes', title: 'Shape wajah', group: 'morph',
            desc: 'Membuat 6 shape wajah prosedural.',
            examples: ['buat shape wajah'],
            patterns: [/shape wajah|bentuk wajah|face shape/i],
            build: function () { return {}; },
            tool: 'morph.face_shapes'
        },
        {
            id: 'morph.bake', title: 'Bekukan morph', group: 'morph',
            desc: 'Membekukan deformasi morph menjadi objek statis.',
            examples: ['bekukan morph'],
            patterns: [/bekukan|bake|ekstrak/i],
            build: function (s) { return /morph|shape/i.test(s) ? {} : null; },
            tool: 'morph.bake'
        },
        {
            id: 'edit.mode', title: 'Mode edit', group: 'edit',
            desc: 'Pindah mode object/vertex/bone.',
            examples: ['mode vertex', 'mode bone'],
            patterns: [/mode (vertex|titik|bone|tulang|object|objek)/i],
            build: function (s) {
                if (/vertex|titik/i.test(s)) return { mode: 'vertex' };
                if (/bone|tulang/i.test(s)) return { mode: 'bone' };
                return { mode: 'object' };
            },
            tool: 'edit.mode'
        },
        {
            id: 'edit.smooth', title: 'Haluskan mesh', group: 'edit',
            desc: 'Smoothing Laplacian pada mesh terpilih.',
            examples: ['haluskan mesh', 'smooth'],
            patterns: [/halus|smooth/i],
            build: function () { return {}; },
            tool: 'edit.smooth'
        },
        {
            id: 'edit.split', title: 'Pisah mesh', group: 'edit',
            desc: 'Split berdasarkan connected components atau material.',
            examples: ['pisah material', 'split mesh'],
            patterns: [/pisah|split/i],
            build: function (s) { return { by: /material|warna/i.test(s) ? 'material' : 'connected' }; },
            tool: 'edit.split'
        },
        {
            id: 'anim.procedural', title: 'Animasi prosedural', group: 'anim',
            desc: 'Auto-spin, pulse, wobble.',
            examples: ['spin', 'matikan pulse'],
            patterns: [/spin|pulse|denyut|wobble|goyang/i],
            build: function (s) {
                var on = !/matikan|stop|off|berhenti/i.test(s);
                if (/spin|putar terus/i.test(s)) return { kind: 'spin', on: on };
                if (/pulse|denyut/i.test(s)) return { kind: 'pulse', on: on };
                return { kind: 'wobble', on: on };
            },
            tool: 'anim.procedural'
        },
        {
            id: 'anim.clip', title: 'Kontrol clip', group: 'anim',
            desc: 'Play/pause/stop animation clip.',
            examples: ['putar animasi', 'pause'],
            patterns: [/putar clip|mainkan animasi|play anim|pause|jeda|stop animasi/i],
            build: function (s) {
                if (/pause|jeda/i.test(s)) return { action: 'pause' };
                if (/stop|hentikan/i.test(s)) return { action: 'stop' };
                return { action: 'play' };
            },
            tool: 'anim.clip'
        },
        {
            id: 'anim.mixer', title: 'Mixer animasi', group: 'anim',
            desc: 'Memutar/menstop clip lewat mixer dengan cross-fade.',
            examples: ['mixer play idle', 'mixer stop'],
            patterns: [/mixer/i],
            build: function (s) {
                var m = /mixer\s+(?:play|putar)\s+([\w.\- ]{2,32})/i.exec(s);
                if (m) return { action: 'play', clip: m[1].trim() };
                if (/stop|berhenti/i.test(s)) return { action: 'stop' };
                if (/list|daftar/i.test(s)) return { action: 'list' };
                return { action: 'list' };
            },
            tool: 'mixer.control'
        },
        {
            id: 'camera.focus', title: 'Fokus kamera', group: 'camera',
            desc: 'Memusatkan kamera ke objek terpilih.',
            examples: ['fokus kamera', 'zoom ke objek'],
            patterns: [/fokus|focus|zoom|dekati/i],
            build: function () { return {}; },
            tool: 'camera.focus'
        },
        {
            id: 'project.health', title: 'Kesehatan proyek', group: 'diagnostic',
            desc: 'Ringkasan scene, memori, dan status engine.',
            examples: ['cek kesehatan', 'diagnostik'],
            patterns: [/kesehatan|health|diagnos|cek proyek|laporan/i],
            build: function () { return {}; },
            tool: 'project.health'
        },
        {
            id: 'palette.run', title: 'Command palette', group: 'ui',
            desc: 'Membuka menu perintah.',
            examples: ['buka menu perintah'],
            patterns: [/menu perintah|command palette|palette/i],
            build: function () { return {}; },
            tool: 'palette.run'
        },
        {
            id: 'ai.models', title: 'Pengaturan AI', group: 'ui',
            desc: 'Membuka panel AI lokal.',
            examples: ['buka pengaturan AI'],
            patterns: [/pengaturan ai|ai lokal|model ai|local ai/i],
            build: function () { return {}; },
            tool: 'ai.models'
        },
        {
            id: 'stage.build', title: 'Bangun panggung', group: 'stage',
            desc: 'Membuat panggung: studio, void, room, concert.',
            examples: ['buat panggung studio', 'stage konser'],
            patterns: [/panggung|stage|studio|background|backdrop/i],
            build: function (s) {
                if (/konser|concert/i.test(s)) return { preset: 'concert' };
                if (/kamar|room/i.test(s)) return { preset: 'room' };
                if (/void|kosong/i.test(s)) return { preset: 'void' };
                if (/studio|panggung|stage|background|backdrop/i.test(s)) return { preset: 'studio' };
                return null;
            },
            tool: 'stage.build'
        },
        {
            id: 'vmc.start', title: 'Kirim VMC', group: 'stream',
            desc: 'Mengaktifkan VMC Protocol (UDP 39539) untuk VSeeFace/Unity.',
            examples: ['aktifkan vmc', 'kirim ke vseeface'],
            patterns: [/vmc|vseeface|virtual motion/i],
            build: function (s) {
                if (/stop|matikan|berhenti/i.test(s)) return { action: 'stop' };
                return { action: 'start' };
            },
            tool: 'vmc.control'
        },
        {
            id: 'lipsync.speak', title: 'Lip-sync teks', group: 'anim',
            desc: 'Menggerakkan mulut sesuai teks.',
            examples: ['ucapkan halo semuanya'],
            patterns: [/ucapkan|bicara|lip.?sync|ngomong/i],
            build: function (s) {
                var m = /(?:ucapkan|bicara|ngomong|say)\s+(.{2,120})/i.exec(s);
                return { text: m ? m[1].trim() : 'Halo semuanya, selamat datang!' };
            },
            tool: 'lipsync.speak'
        },
        {
            id: 'gesture.toggle', title: 'Pengenal gestur', group: 'tracking',
            desc: 'Menyalakan/mematikan pengenal gestur dari tracking wajah/tangan.',
            examples: ['aktifkan gestur', 'matikan gestur'],
            patterns: [/gestur|gesture/i],
            build: function (s) { return { action: /matikan|stop|off/i.test(s) ? 'stop' : 'start' }; },
            tool: 'gesture.control'
        },
        {
            id: 'vision.ask', title: 'Tanya Vision Agent', group: 'ai',
            desc: 'Menganalisis frame kamera (cahaya, blur, warna) lalu menjawab lewat LLM.',
            examples: ['kenapa tracking saya gelap', 'apa yang salah dengan kamera'],
            patterns: [/kamera|tracking|cahaya|gelap|buram|blur|background|vision/i],
            build: function () { return {}; },
            run: function () {
                var v = g.VtfVision;
                if (!v) return { ok: false, text: 'Vision Agent belum dimuat.' };
                return { ok: true, text: 'Vision Agent siap. Buka kamera lalu ketuk "Tanya Vision".' };
            }
        },
        {
            id: 'rag.search', title: 'Cari catatan lokal', group: 'ai',
            desc: 'Mencari di indeks catatan lokal (TF-IDF) tanpa jaringan.',
            examples: ['cari catatan tentang rambut', 'cari dialog salam'],
            patterns: [/cari catatan|cari di catatan|rag|knowledge|catatan tentang/i],
            build: function (s) {
                var q = String(s).replace(/.*(?:catatan|tentang|rag)\s*/i, '').trim();
                return { query: q || String(s).trim() };
            },
            run: function (args) {
                var R = g.VtfRag;
                if (!R || !R.default) return { ok: false, text: 'RAG lokal belum dimuat.' };
                var rag = R._instance || (R._instance = R.default({ persist: false }));
                var hits = rag.search(args.query || '', 3);
                if (!hits.length) return { ok: true, text: 'Tidak ada catatan yang cocok.' };
                return { ok: true, text: hits.map(function (h) { return '• ' + h.title + ': ' + h.text.slice(0, 160); }).join('\n') };
            }
        },
        {
            id: 'rag.add', title: 'Simpan catatan', group: 'ai',
            desc: 'Menambahkan catatan ke indeks RAG lokal.',
            examples: ['simpan catatan: dialog pembuka halo semuanya'],
            patterns: [/simpan catatan|tambah catatan|ingat bahwa/i],
            build: function (s) {
                var m = /(?:simpan catatan|tambah catatan|ingat bahwa)\s*[:\-]?\s*(.+)$/i.exec(String(s));
                return { text: m ? m[1].trim() : '' };
            },
            run: function (args) {
                var R = g.VtfRag;
                if (!R || !R.default) return { ok: false, text: 'RAG lokal belum dimuat.' };
                if (!args.text) return { ok: false, text: 'Teks catatan kosong.' };
                var rag = R._instance || (R._instance = R.default({ persist: false }));
                var n = rag.add('note-' + Date.now(), 'Catatan', args.text, ['catatan']);
                return { ok: true, text: 'Catatan disimpan (' + n + ' potongan).' };
            }
        },
        {
            id: 'spring.bone', title: 'Physics rambut', group: 'anim',
            desc: 'Mengaktifkan spring bone (Verlet) pada objek ber-tag hair/tail.',
            examples: ['aktifkan physics rambut', 'rambut ikut bergerak'],
            patterns: [/physics|spring|rambut bergerak|rambut ikut|tail/i],
            build: function () { return {}; },
            run: function () {
                var S = g.VtfSpring;
                if (!S) return { ok: false, text: 'Spring bone belum dimuat.' };
                return { ok: true, text: 'Spring bone siap: pilih objek ber-tag "hair" lalu jalankan physics.' };
            }
        },
        {
            id: 'skills.manager', title: 'Skill Manager', group: 'ai',
            desc: 'Membuka panel untuk mencari, mengaktifkan, dan menguji skill.',
            examples: ['buka skill manager', 'kelola skill'],
            patterns: [/skill manager|kelola skill|atur skill/i],
            build: function () { return {}; },
            tool: 'skills.manager'
        },
        {
            id: 'skills.list', title: 'Daftar skill', group: 'ai',
            desc: 'Menampilkan seluruh skill yang tersedia.',
            examples: ['skill apa saja', 'daftar kemampuan'],
            patterns: [/skill apa|daftar skill|kemampuan apa|list skill/i],
            build: function () { return {}; },
            tool: null,
            run: function () {
                return {
                    ok: true,
                    text: SKILLS.length + ' skill aktif:\n' + SKILLS.map(function (s) {
                        return '• ' + s.id + ' — ' + s.title;
                    }).join('\n')
                };
            }
        }
    ];

    var INDEX = Object.create(null);
    SKILLS.forEach(function (s) { INDEX[s.id] = s; });

    // penyimpanan preferensi (browser); di Node selalu aktif
    function storage() {
        try { return g.localStorage || null; } catch (e) { return null; }
    }

    function disabledSet() {
        var st = storage();
        if (!st) return {};
        try { return JSON.parse(st.getItem('vtf.skills.disabled') || '{}') || {}; } catch (e) { return {}; }
    }

    function isEnabled(id) { return !disabledSet()[id]; }

    function setEnabled(id, on) {
        var st = storage();
        if (!st) return isEnabled(id);
        var d = disabledSet();
        if (on) delete d[id]; else d[id] = true;
        try { st.setItem('vtf.skills.disabled', JSON.stringify(d)); } catch (e) {}
        return isEnabled(id);
    }

    function list(group) {
        return SKILLS.filter(function (s) { return !group || s.group === group; }).map(function (s) {
            return {
                id: s.id, title: s.title, group: s.group, desc: s.desc,
                examples: s.examples, tool: s.tool, enabled: isEnabled(s.id)
            };
        });
    }

    function groups() {
        var out = {};
        SKILLS.forEach(function (s) { out[s.group] = (out[s.group] || 0) + 1; });
        return out;
    }

    /** Cocokkan satu kalimat ke SATU skill terbaik. */
    function match(text) {
        var s = ' ' + String(text || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
        if (!s.trim()) return null;
        var best = null;
        for (var i = 0; i < SKILLS.length; i++) {
            var sk = SKILLS[i];
            if (!isEnabled(sk.id)) continue;
            var hit = false;
            for (var p = 0; p < sk.patterns.length; p++) if (sk.patterns[p].test(s)) { hit = true; break; }
            if (!hit) continue;
            var args = sk.build ? sk.build(s, null) : {};
            if (args === null) continue;
            // Skill yang menghasilkan argumen spesifik (mis. rag.add dengan
            // teks catatan) lebih relevan daripada skill generik tanpa argumen.
            var score = (sk.tool ? 1 : 0) + (Object.keys(args || {}).length ? 2 : 0);
            // Skill yang punya contoh lebih spesifik (pola cocok lebih awal) menang.
            if (!best || score > best.score) best = { skill: sk, args: args, score: score, index: i };
        }
        return best;
    }

    /**
     * Ubah kalimat menjadi daftar pemanggilan tool MCP.
     * Mendukung beberapa niat dalam satu kalimat, dipisah koma/&/"lalu".
     */
    function plan(text) {
        var raw = String(text || '');
        if (!raw.trim()) return [];
        var segments = raw.split(/\s*(?:,|;|\blalu\b|\bkemudian\b|\bthen\b|\bdan juga\b|\bsetelah itu\b)\s*/i).filter(Boolean);
        if (segments.length <= 1) segments = [raw];
        var calls = [];
        segments.forEach(function (seg) {
            var m = match(seg);
            if (!m) return;
            if (!m.skill.tool) {
                calls.push({ name: '__skill', args: { id: m.skill.id, args: m.args }, skill: m.skill.id });
                return;
            }
            calls.push({ name: m.skill.tool, args: m.args, skill: m.skill.id });
        });
        return calls;
    }

    /** Jalankan skill tanpa MCP (dipakai tes Node dan fallback CLI). */
    async function run(id, args, ctx) {
        var sk = INDEX[id];
        if (!sk) return { ok: false, text: 'Skill tidak dikenal: ' + id };
        ctx = ctx || {};
        if (sk.run) return sk.run(args, ctx);
        if (!sk.tool) return { ok: false, text: 'Skill tidak punya tool: ' + id };
        var callTool = ctx.callTool || (g.VtfMcp && g.VtfMcp.callTool) || null;
        if (!callTool) return { ok: false, text: 'callTool tidak tersedia' };
        var res = await callTool(sk.tool, args || {});
        var text = (res && res.content && res.content[0] && res.content[0].text) || '';
        return { ok: !(res && res.isError), text: text, raw: res };
    }

    /** Prompt ringkas untuk LLM kecil: id + contoh + argumen. */
    function promptBlock(maxSkills) {
        var items = SKILLS.slice(0, maxSkills || 40).map(function (s) {
            return '- ' + s.id + ': ' + s.desc + ' Contoh: "' + s.examples[0] + '"';
        });
        return 'Skill yang tersedia (balas JSON {"reply":"..","skill":"id","args":{}}):\n' + items.join('\n');
    }

    function describe() {
        return { count: SKILLS.length, groups: groups(), skills: list() };
    }

    var api = {
        version: '2.1.0',
        SKILLS: SKILLS,
        list: list,
        groups: groups,
        get: function (id) { return INDEX[id] || null; },
        match: match,
        plan: plan,
        run: run,
        isEnabled: isEnabled,
        setEnabled: setEnabled,
        promptBlock: promptBlock,
        describe: describe,
        helpers: { num: num, color: color, pickPrimitive: pickPrimitive }
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    else g.VtfSkills = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
