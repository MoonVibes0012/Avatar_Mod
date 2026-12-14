/* ===== VTuber Forge — js/ai/rag_local.js =====
 * RAG lokal tanpa server: indeks TF-IDF + cosine similarity di perangkat.
 *
 * Kenapa TF-IDF, bukan embedding:
 *   - Model embedding menambah 50–300 MB dan latensi; untuk catatan pengguna
 *     (resep, dialog, setting karakter) kata kunci sudah cukup akurat.
 *   - Bisa dihitung di JS murni, jalan di WebView lama, dan hasilnya
 *     deterministik untuk pengujian.
 *
 * Batas yang disadari: sinonim tidak tertangkap ("gaya rambut" vs "potongan
 * rambut"). Karena itu setiap chunk menyimpan tag, dan pencarian menggabungkan
 * skor teks + tag.
 */
(function (g) {
    'use strict';

    var STOPWORDS = {};
    ('yang dan di ke dari untuk dengan pada ini itu adalah akan tidak bisa ada ' +
        'the a an of to in for on with is are and or this that it as at by be'
    ).split(/\s+/).forEach(function (w) { STOPWORDS[w] = 1; });

    function tokenize(text) {
        return String(text || '')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s#_-]/gu, ' ')
            .split(/\s+/)
            .filter(function (w) { return w.length > 1 && !STOPWORDS[w]; });
    }

    function termFreq(tokens) {
        var tf = Object.create(null);
        tokens.forEach(function (t) { tf[t] = (tf[t] || 0) + 1; });
        return tf;
    }

    /**
     * @param {object} opts { storageKey, persist }
     */
    function Rag(opts) {
        opts = opts || {};
        this.storageKey = opts.storageKey || 'vtf.rag.v1';
        this.persist = opts.persist !== false;
        this.docs = [];       // { id, title, tags, text, tf, len }
        this.df = Object.create(null);
        this.totalDocs = 0;
        if (this.persist) this.load();
    }

    Rag.prototype.chunk = function (text, size) {
        // Potong per paragraf dulu, lalu per kalimat kalau masih panjang.
        size = size || 480;
        var paras = String(text || '').split(/\n{2,}/).map(function (s) { return s.trim(); }).filter(Boolean);
        var out = [];
        paras.forEach(function (p) {
            if (p.length <= size) { out.push(p); return; }
            var sentences = p.split(/(?<=[.!?])\s+/);
            var buf = '';
            sentences.forEach(function (s) {
                if ((buf + ' ' + s).length > size && buf) { out.push(buf.trim()); buf = s; }
                else buf += ' ' + s;
            });
            if (buf.trim()) out.push(buf.trim());
        });
        return out.length ? out : [String(text || '').slice(0, size)];
    };

    Rag.prototype.add = function (id, title, text, tags) {
        if (!id) throw new Error('id dokumen wajib');
        this.remove(id);
        var pieces = this.chunk(text);
        var self = this;
        pieces.forEach(function (piece, i) {
            var tokens = tokenize(piece + ' ' + (tags || []).join(' '));
            var tf = termFreq(tokens);
            Object.keys(tf).forEach(function (t) { self.df[t] = (self.df[t] || 0) + 1; });
            self.docs.push({
                id: id,
                part: i,
                title: title || id,
                tags: (tags || []).slice(),
                text: piece,
                tf: tf,
                len: tokens.length || 1,
            });
            self.totalDocs++;
        });
        this.save();
        return pieces.length;
    };

    Rag.prototype.remove = function (id) {
        var kept = [];
        var removed = 0;
        for (var i = 0; i < this.docs.length; i++) {
            var d = this.docs[i];
            if (d.id === id) {
                removed++;
                Object.keys(d.tf).forEach(function (t) {
                    // df hanya turun bila istilah tidak dipakai dokumen lain
                    // (pendekatan konservatif: hitung ulang saat perlu).
                });
            } else kept.push(d);
        }
        this.docs = kept;
        this.totalDocs = kept.length;
        this.rebuildDf();
        if (removed) this.save();
        return removed;
    };

    Rag.prototype.rebuildDf = function () {
        var df = Object.create(null);
        this.docs.forEach(function (d) { Object.keys(d.tf).forEach(function (t) { df[t] = (df[t] || 0) + 1; }); });
        this.df = df;
    };

    Rag.prototype.idf = function (term) {
        var n = this.totalDocs || 1;
        var df = this.df[term] || 0;
        return Math.log(1 + (n - df + 0.5) / (df + 0.5));
    };

    Rag.prototype.vector = function (tf, len) {
        var v = Object.create(null);
        var self = this;
        Object.keys(tf).forEach(function (t) {
            v[t] = (tf[t] / len) * self.idf(t);
        });
        return v;
    };

    Rag.prototype.cosine = function (a, b) {
        var dot = 0, na = 0, nb = 0;
        for (var k in a) { na += a[k] * a[k]; if (b[k]) dot += a[k] * b[k]; }
        for (var j in b) nb += b[j] * b[j];
        if (!na || !nb) return 0;
        return dot / (Math.sqrt(na) * Math.sqrt(nb));
    };

    Rag.prototype.search = function (query, k) {
        var tokens = tokenize(query);
        if (!tokens.length || !this.docs.length) return [];
        var qv = this.vector(termFreq(tokens), tokens.length);
        var qTags = tokens;
        var scored = this.docs.map(function (d) {
            var score = this.cosine(qv, this.vector(d.tf, d.len));
            // bonus tag & judul (kata kunci eksplisit)
            var hay = (d.tags.join(' ') + ' ' + d.title).toLowerCase();
            qTags.forEach(function (t) { if (hay.indexOf(t) !== -1) score += 0.08; });
            return { id: d.id, title: d.title, text: d.text, tags: d.tags, score: Math.round(score * 1000) / 1000 };
        }, this);
        scored.sort(function (a, b) { return b.score - a.score; });
        return scored.filter(function (s) { return s.score > 0.001; }).slice(0, k || 3);
    };

    /** Konteks siap tempel ke prompt LLM (dibatasi ukuran). */
    Rag.prototype.context = function (query, k, maxChars) {
        var hits = this.search(query, k);
        var out = '';
        for (var i = 0; i < hits.length; i++) {
            var block = '[' + hits[i].title + '] ' + hits[i].text + '\n';
            if (out.length + block.length > (maxChars || 1600)) break;
            out += block;
        }
        return { text: out.trim(), sources: hits.map(function (h) { return h.id; }) };
    };

    Rag.prototype.save = function () {
        if (!this.persist || typeof localStorage === 'undefined') return false;
        try {
            localStorage.setItem(this.storageKey, JSON.stringify({ docs: this.docs }));
            return true;
        } catch (e) {
            // Kuota penuh: jangan sampai fitur utama ikut gagal.
            return false;
        }
    };

    Rag.prototype.load = function () {
        if (typeof localStorage === 'undefined') return false;
        try {
            var raw = localStorage.getItem(this.storageKey);
            if (!raw) return false;
            var parsed = JSON.parse(raw);
            this.docs = Array.isArray(parsed.docs) ? parsed.docs : [];
            this.totalDocs = this.docs.length;
            this.rebuildDf();
            return true;
        } catch (e) {
            this.docs = [];
            return false;
        }
    };

    Rag.prototype.stats = function () {
        var ids = {};
        this.docs.forEach(function (d) { ids[d.id] = 1; });
        return { documents: Object.keys(ids).length, chunks: this.docs.length, terms: Object.keys(this.df).length };
    };

    var api = { Rag: Rag, tokenize: tokenize, stopwords: STOPWORDS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else {
        g.VtfRag = api;
        g.VtfRag.default = function (opts) { return new Rag(opts); };
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
