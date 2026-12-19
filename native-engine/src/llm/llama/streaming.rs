//! ============================================================================
//! STREAMING — opsi generasi, pembatalan, stop sequence, pemisah <think>
//! ============================================================================
//! Semua tipe di sini murni (tanpa FFI) supaya bisa diuji di mesin tanpa
//! llama.cpp. `context.rs` yang memanggil shim C, `streaming` yang menentukan
//! *apa* yang dikirim ke pemanggil.

use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::metrics::Metrics;
use super::sampling::SamplerConfig;

/// Batas aman: stop sequence lebih panjang dari ini tidak pernah cocok karena
/// tokenizer memecah teks jauh lebih halus.
pub const MAX_STOP_LEN: usize = 64;

/// Flag pembatalan lintas-thread.
///
/// Dipegang `Arc<AtomicI32>` karena shim C membaca pointer `int32_t` biasa
/// setiap token (tanpa memanggil balik ke Rust). Karena itu nilainya i32, bukan
/// AtomicBool: layout-nya dijamin sama dengan `int32_t` di C.
#[derive(Debug, Clone, Default)]
pub struct CancelToken {
    flag: Arc<AtomicI32>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self { flag: Arc::new(AtomicI32::new(0)) }
    }

    pub fn cancel(&self) {
        self.flag.store(1, Ordering::SeqCst);
    }

    pub fn reset(&self) {
        self.flag.store(0, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst) != 0
    }

    /// Pointer yang diteruskan ke C. Hidup selama `self` (dan clone `Arc`)
    /// masih ada — pemanggil wajib menjamin itu, dan `Session::generate`
    /// memang memegang `&self`.
    pub fn as_ptr(&self) -> *const i32 {
        self.flag.as_ptr() as *const i32
    }
}

/// Opsi satu panggilan generasi (di luar konfigurasi model).
#[derive(Debug, Clone)]
pub struct GenOptions {
    pub max_tokens: u32,
    pub sampler: SamplerConfig,
    /// GBNF; `None` = tanpa batasan.
    pub grammar: Option<String>,
    pub stops: Vec<String>,
    /// Lanjutkan KV cache dari panggilan sebelumnya bila prefix sama.
    pub reuse_kv: bool,
    /// Batas keras keluaran (byte) supaya UI tidak kebanjiran teks.
    pub max_output_bytes: usize,
    /// Tingkat upaya yang dipakai (`Effort`); menentukan anggaran pikir,
    /// jumlah retry, dan kekuatan guardrails.
    pub effort: super::sampling::Effort,
}

impl Default for GenOptions {
    fn default() -> Self {
        Self {
            max_tokens: 256,
            sampler: SamplerConfig::default(),
            grammar: None,
            stops: Vec::new(),
            reuse_kv: true,
            max_output_bytes: 32 * 1024,
            effort: super::sampling::Effort::Medium,
        }
    }
}

impl GenOptions {
    pub fn validate(&mut self) -> Result<(), String> {
        self.max_tokens = self.max_tokens.clamp(1, 2048);
        self.max_output_bytes = if self.max_output_bytes == 0 { 8 * 1024 } else { self.max_output_bytes.min(256 * 1024) };
        self.sampler.validate();
        // Stop bawaan (</think>, penanda giliran) selalu ikut: tanpa itu model
        // kecil melanjutkan percakapan sendiri dan "memerankan" pengguna.
        self.stops = super::hardening::merge_stops(&self.stops);
        if self.stops.len() > 16 {
            self.stops.truncate(16);
        }
        // Buang stop kosong / kebesaran: tidak akan pernah cocok dan hanya
        // memperlambat pencarian di shim.
        self.stops.retain(|s| !s.is_empty() && s.len() <= MAX_STOP_LEN);
        if let Some(g) = &self.grammar {
            let clean = super::grammar::sanitize(g);
            match super::grammar::validate(&clean) {
                Ok(()) => self.grammar = Some(clean),
                // Grammar rusak lebih berbahaya daripada tanpa grammar:
                // model akan dinilai "gagal format" padahal penyebabnya kita.
                Err(_) => self.grammar = None,
            }
        }
        Ok(())
    }

    /// Stop sequence dipadatkan jadi `a|b|c` (pemisah `|` dipilih karena
    /// newline tidak aman melewati FFI). `|` di dalam pola dibuang.
    pub fn stops_packed(&self) -> Option<String> {
        if self.stops.is_empty() {
            return None;
        }
        let joined = self
            .stops
            .iter()
            .map(|s| s.replace('|', ""))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("|");
        if joined.is_empty() {
            None
        } else {
            Some(joined)
        }
    }
}

/// Hasil satu panggilan generasi.
#[derive(Debug, Clone, Default)]
pub struct GenOutcome {
    pub text: String,
    pub thought: String,
    pub metrics: Metrics,
    pub cancelled: bool,
    pub finish: FinishReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FinishReason {
    #[default]
    Stop,
    Length,
    Cancelled,
    Filter,
}

impl FinishReason {
    pub fn as_str(self) -> &'static str {
        match self {
            FinishReason::Stop => "stop",
            FinishReason::Length => "length",
            FinishReason::Cancelled => "cancelled",
            FinishReason::Filter => "filter",
        }
    }
}

/// Potongan teks untuk UI: jawaban atau blok pikir.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Segment {
    Thought(String),
    Answer(String),
}

impl Segment {
    pub fn text(&self) -> &str {
        match self {
            Segment::Thought(s) | Segment::Answer(s) => s,
        }
    }

    pub fn is_thought(&self) -> bool {
        matches!(self, Segment::Thought(_))
    }
}

// ===========================================================================
// SMART STREAMING — pisahkan tujuan tiap potongan
// ===========================================================================
// `ThinkSplitter` hanya tahu "pikir" vs "jawaban". Itu belum cukup untuk UI:
// jawaban bisa berupa JSON tool call, dan JSON mentah yang dikirim ke panel
// "Proses Berpikir" akan tampil sebagai sampah; sebaliknya blok pikir yang
// dikirim ke panel jawaban membuat pengguna membaca penalaran sebagai hasil.
//
// `FormatRouter` menambahkan dimensi ketiga tanpa mengubah `ThinkSplitter`:
// setiap potongan diberi kanal tujuan.

/// Kanal tujuan untuk satu potongan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    /// Panel "Proses Berpikir".
    Thought,
    /// Panel jawaban biasa.
    Output,
    /// Buffer JSON tool call — ditampilkan sebagai kartu, bukan teks.
    JsonDraft,
}

impl Channel {
    pub fn as_str(self) -> &'static str {
        match self {
            Channel::Thought => "thought",
            Channel::Output => "output",
            Channel::JsonDraft => "json",
        }
    }
}

/// Potongan yang sudah diberi kanal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Routed {
    pub channel: Channel,
    pub text: String,
}

/// Router format: menentukan kanal tiap potongan, konsisten lintas chunk.
#[derive(Debug, Default)]
pub struct FormatRouter {
    /// `true` bila sedang mengumpulkan JSON (belum seimbang kurungnya).
    in_json: bool,
    depth: i32,
    /// Sudah melihat karakter non-spasi pertama? Dipakai sekali saja untuk
    /// menentukan mode awal — setelah itu mode hanya berubah saat JSON tutup.
    decided: bool,
    /// Sedang di dalam pagar kode ``` … ```
    in_fence: bool,
    /// Statistik ringkas untuk UI.
    pub thought_bytes: usize,
    pub output_bytes: usize,
    pub json_bytes: usize,
}

impl FormatRouter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_json_mode(&self) -> bool {
        self.in_json
    }

    /// Umpan satu `Segment` dan terima potongan berkanal.
    pub fn route(&mut self, seg: &Segment) -> Routed {
        // Blok pikir TIDAK PERNAH masuk output, dan JSON tidak pernah masuk pikir.
        if seg.is_thought() {
            self.thought_bytes += seg.text().len();
            return Routed { channel: Channel::Thought, text: seg.text().to_string() };
        }
        self.route_text(seg.text())
    }

    /// Umpan teks jawaban mentah.
    pub fn route_text(&mut self, text: &str) -> Routed {
        if text.is_empty() {
            return Routed { channel: Channel::Output, text: String::new() };
        }

        // Keputusan mode awal: hanya sekali, dari karakter non-spasi pertama.
        if !self.decided {
            if let Some(first) = text.chars().find(|c| !c.is_whitespace()) {
                self.decided = true;
                if first == '`' {
                    // Pagar kode dibuang; isinya bisa JSON.
                    let stripped = strip_fence(text);
                    if stripped.is_empty() {
                        return Routed { channel: Channel::Output, text: String::new() };
                    }
                    self.in_fence = true;
                    return self.absorb(&stripped);
                }
                if first == '{' || first == '[' {
                    self.in_json = true;
                }
            } else {
                // Masih spasi saja: teruskan (UI akan memangkas).
                return Routed { channel: Channel::Output, text: text.to_string() };
            }
        }

        if self.in_json {
            return self.absorb(text);
        }
        self.output_bytes += text.len();
        Routed { channel: Channel::Output, text: text.to_string() }
    }

    /// Akumulasi JSON dan perbarui kedalaman kurung (menghormati string).
    fn absorb(&mut self, text: &str) -> Routed {
        self.in_json = true;
        self.json_bytes += text.len();
        let acc = self.depth_acc(text);
        self.depth = acc;
        if self.depth <= 0 && !text.trim().is_empty() {
            self.in_json = false;
            self.in_fence = false;
            self.decided = true;
        }
        Routed { channel: Channel::JsonDraft, text: text.to_string() }
    }

    /// Hitung kedalaman kurung setelah menambahkan teks, menghormati string
    /// dan escape. Memakai state sebelumnya supaya potongan yang terbelah di
    /// tengah string tetap benar.
    fn depth_acc(&self, text: &str) -> i32 {
        let mut depth = if self.in_json { self.depth.max(0) } else { 0 };
        let mut in_str = false;
        let mut esc = false;
        for c in text.chars() {
            if in_str {
                if esc {
                    esc = false;
                } else if c == '\\' {
                    esc = true;
                } else if c == '"' {
                    in_str = false;
                }
                continue;
            }
            match c {
                '"' => in_str = true,
                '{' | '[' => depth += 1,
                '}' | ']' => depth -= 1,
                _ => {}
            }
        }
        depth
    }

    /// Tutup paksa (akhir generasi): kembalikan sisa status untuk laporan.
    pub fn finish(&mut self) -> (bool, usize, usize) {
        let open = self.in_json && self.depth > 0;
        (open, self.json_bytes, self.thought_bytes)
    }
}

/// Buang pembuka ```` ``` ```` dan ```` ```json ```` dari awal teks.
fn strip_fence(text: &str) -> String {
    let t = text.trim_start();
    if !t.starts_with("```") {
        return text.to_string();
    }
    let rest = &t[3..];
    let rest = rest.strip_prefix("json").unwrap_or(rest);
    let rest = rest.strip_prefix("JSON").unwrap_or(rest);
    rest.trim_start_matches(['\r', '\n', ' ']).to_string()
}

/// Pemisah `<think>…</think>` yang tahan potongan token.
///
/// Model "reasoning" (dan instruksi Forced Thinking) menulis blok pikir di
/// awal. Blok itu harus tampil di panel "Proses Berpikir", bukan di jawaban.
/// Tantangannya: tag bisa terbelah antar potongan (`<thi` + `nk>`), jadi teks
/// ditahan di buffer sampai tag dipastikan ada atau tidak.
#[derive(Debug, Default)]
pub struct ThinkSplitter {
    mode: ThinkMode,
    buf: String,
    pub thought: String,
    pub answer: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum ThinkMode {
    /// Belum tahu: menahan teks sampai `<think>` muncul atau teks lain pasti.
    #[default]
    Undecided,
    Inside,
    Outside,
}

const OPEN: &str = "<think>";
const CLOSE: &str = "</think>";

/// Panjang ekor `buf` yang mungkin merupakan awal `OPEN` (0 bila tidak ada).
/// Dipakai mode `Outside` supaya tag yang terbelah antar token tidak lolos ke
/// jawaban, tanpa menahan teks biasa.
fn open_prefix_len(buf: &str) -> usize {
    let max = OPEN.len().saturating_sub(1).min(buf.len());
    for n in (1..=max).rev() {
        if let Some(tail) = buf.get(buf.len() - n..) {
            if OPEN.starts_with(tail) {
                return n;
            }
        }
    }
    0
}

impl ThinkSplitter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Beri potongan token; kembalikan teks yang sudah pasti kategorinya.
    pub fn push(&mut self, piece: &str) -> Vec<Segment> {
        self.buf.push_str(piece);
        let mut out = Vec::new();
        loop {
            match self.mode {
                ThinkMode::Undecided => {
                    let trimmed_start = self.buf.len() - self.buf.trim_start().len();
                    if trimmed_start > 0 {
                        let ws: String = self.buf.drain(..trimmed_start).collect();
                        self.answer.push_str(&ws);
                        out.push(Segment::Answer(ws));
                        continue;
                    }
                    if self.buf.starts_with(OPEN) {
                        self.buf.drain(..OPEN.len());
                        self.mode = ThinkMode::Inside;
                        continue;
                    }
                    if self.buf.len() < OPEN.len() && OPEN.starts_with(&self.buf) {
                        break; // mungkin tag, tunggu potongan berikutnya
                    }
                    self.mode = ThinkMode::Outside;
                }
                ThinkMode::Inside => {
                    if let Some(i) = self.buf.find(CLOSE) {
                        let inner: String = self.buf.drain(..i + CLOSE.len()).collect();
                        let text = inner[..inner.len() - CLOSE.len()].to_string();
                        // Blok kosong atau hanya spasi (`<think>\n\n</think>`)
                        // tidak menambah apa pun ke panel.
                        if !text.trim().is_empty() {
                            self.thought.push_str(&text);
                            out.push(Segment::Thought(text));
                        }
                        self.mode = ThinkMode::Outside;
                        continue;
                    }
                    // Tahan ekor sepanjang CLOSE-1 karakter (bisa jadi awal tag).
                    let keep = CLOSE.len().saturating_sub(1);
                    if self.buf.len() > keep {
                        let cut = self.buf.len() - keep;
                        let cut = floor_char_boundary(&self.buf, cut);
                        let text: String = self.buf.drain(..cut).collect();
                        if !text.is_empty() {
                            self.thought.push_str(&text);
                            out.push(Segment::Thought(text));
                        }
                    }
                    break;
                }
                ThinkMode::Outside => {
                    if self.buf.is_empty() {
                        break;
                    }
                    // Model distill (Qwen3.5-4B-DeepSeek) sering mengirim DUA
                    // blok: `<think>\n\n</think>` kosong lalu `<think>isi</think>`.
                    // Setelah blok pertama ditutup kita berada di `Outside`,
                    // jadi tanpa cabang ini blok kedua bocor ke jawaban dan
                    // panel "Proses Berpikir" tampil kosong (BH-87).
                    if let Some(i) = self.buf.find(OPEN) {
                        if i > 0 {
                            let text: String = self.buf.drain(..i).collect();
                            // Spasi di antara dua blok pikir bukan jawaban.
                            if !text.trim().is_empty() {
                                self.answer.push_str(&text);
                                out.push(Segment::Answer(text));
                            }
                        }
                        self.buf.drain(..OPEN.len());
                        self.mode = ThinkMode::Inside;
                        continue;
                    }
                    // Tahan hanya bila ekor buffer benar-benar bisa menjadi awal
                    // tag (`<`, `<t`, `<th`, …). Tanpa syarat ini jawaban biasa
                    // tertunda 6 karakter tanpa alasan.
                    let keep = open_prefix_len(&self.buf);
                    if self.buf.len() > keep {
                        let cut = floor_char_boundary(&self.buf, self.buf.len() - keep);
                        let text: String = self.buf.drain(..cut).collect();
                        // Spasi tepat setelah `</think>` bukan bagian jawaban.
                        let text = if self.answer.is_empty() {
                            text.trim_start().to_string()
                        } else {
                            text
                        };
                        if !text.is_empty() {
                            self.answer.push_str(&text);
                            out.push(Segment::Answer(text));
                        }
                    }
                    break;
                }
            }
        }
        out
    }

    /// Akhir generasi: keluarkan sisa buffer sesuai mode saat ini.
    pub fn flush(&mut self) -> Vec<Segment> {
        if self.buf.is_empty() {
            return Vec::new();
        }
        let text = std::mem::take(&mut self.buf);
        match self.mode {
            ThinkMode::Inside => {
                self.thought.push_str(&text);
                vec![Segment::Thought(text)]
            }
            // Tag pembuka yang tidak pernah selesai bukan blok pikir: jangan
            // menelan jawaban pengguna.
            ThinkMode::Undecided | ThinkMode::Outside => {
                self.answer.push_str(&text);
                vec![Segment::Answer(text)]
            }
        }
    }

    pub fn is_inside_thought(&self) -> bool {
        self.mode == ThinkMode::Inside
    }
}

/// Turunkan indeks ke batas karakter UTF-8 terdekat (ke belakang).
fn floor_char_boundary(s: &str, mut i: usize) -> usize {
    if i >= s.len() {
        return s.len();
    }
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

/// Anggaran blok pikir, dihitung dalam karakter (≈ token × 3.5 untuk model
/// kecil berbahasa campur ID/EN).
///
/// Kenapa karakter, bukan token: splitter menerima potongan teks, bukan id
/// token, jadi menghitung ulang token di sini berarti memanggil tokenizer per
/// potongan — mahal dan bisa gagal tepat saat kita butuh jawaban. Perkiraan
/// karakter cukup untuk mengambil keputusan "pikir terlalu panjang".
#[derive(Debug, Clone, Copy)]
pub struct ThinkBudget {
    pub max_chars: usize,
    pub min_chars: usize,
    pub used: usize,
    exhausted: bool,
}

impl ThinkBudget {
    pub fn new(max_chars: usize, min_chars: usize) -> Self {
        Self {
            max_chars,
            // Minimum tidak boleh melebihi maksimum, kalau tidak model kecil
            // akan selalu dianggap "belum berpikir cukup" (BH-88).
            min_chars: min_chars.min(max_chars),
            used: 0,
            exhausted: false,
        }
    }

    /// Tanpa anggaran (mode Rendah: thinking dimatikan).
    pub fn off() -> Self {
        Self::new(0, 0)
    }

    pub fn is_off(&self) -> bool {
        self.max_chars == 0
    }

    /// Catat teks pikir yang baru keluar. Kembalikan `true` bila anggaran baru
    /// saja habis (pemanggil menutup blok & lanjut ke jawaban).
    pub fn observe_thought(&mut self, text: &str) -> bool {
        if self.is_off() || self.exhausted {
            return false;
        }
        self.used += text.chars().count();
        if self.used >= self.max_chars {
            self.exhausted = true;
            return true;
        }
        false
    }

    /// Apakah pikir sudah memenuhi panjang minimum tingkat upaya?
    pub fn is_sufficient(&self) -> bool {
        self.min_chars == 0 || self.used >= self.min_chars
    }

    /// Sisa anggaran; 0 bila habis.
    pub fn remaining(&self) -> usize {
        self.max_chars.saturating_sub(self.used)
    }
}

/// Pengumpul event streaming agar WebView tidak dibanjiri satu pesan per token.
///
/// 60 ms dipilih karena di bawah ambang persepsi (~100 ms) tetapi cukup untuk
/// menggabungkan 3–8 token dari model kecil. Waktu disuntikkan (`now`) supaya
/// perilakunya bisa diuji tanpa tidur.
#[derive(Debug)]
pub struct StreamBatch {
    interval: Duration,
    last: Option<Instant>,
    pending: Vec<Segment>,
    max_chars: usize,
}

impl StreamBatch {
    pub fn new(interval_ms: u64) -> Self {
        Self {
            interval: Duration::from_millis(interval_ms.clamp(16, 250)),
            last: None,
            pending: Vec::new(),
            max_chars: 512,
        }
    }

    /// Tambah potongan; kembalikan kumpulan yang siap dikirim bila jendela
    /// waktu sudah lewat atau teks menumpuk terlalu banyak.
    pub fn push(&mut self, seg: Segment, now: Instant) -> Option<Vec<Segment>> {
        let chars = seg.text().chars().count();
        self.pending.push(seg);
        let due = match self.last {
            None => true,
            Some(t) => now.duration_since(t) >= self.interval,
        };
        let big = self.pending.iter().map(|s| s.text().chars().count()).sum::<usize>() >= self.max_chars;
        if due || big {
            self.last = Some(now);
            if chars == 0 && self.pending.is_empty() {
                return None;
            }
            return Some(std::mem::take(&mut self.pending));
        }
        None
    }

    /// Kirim sisa saat generasi selesai/dibatalkan.
    pub fn drain(&mut self) -> Vec<Segment> {
        std::mem::take(&mut self.pending)
    }

    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    /// Gabungkan potongan sejenis berurutan agar UI tidak membuat node baru
    /// untuk setiap potongan.
    pub fn coalesce(segs: Vec<Segment>) -> Vec<Segment> {
        let mut out: Vec<Segment> = Vec::new();
        for seg in segs {
            match (out.last_mut(), &seg) {
                (Some(Segment::Thought(prev)), Segment::Thought(t)) => prev.push_str(t),
                (Some(Segment::Answer(prev)), Segment::Answer(a)) => prev.push_str(a),
                _ => out.push(seg),
            }
        }
        out
    }
}

impl Default for StreamBatch {
    fn default() -> Self {
        Self::new(60)
    }
}

/// Potong teks di stop sequence pertama (dipakai bila shim mengembalikan teks
/// penuh — mis. pada jalur non-streaming).
pub fn cut_at_stop(text: &str, stops: &[String]) -> (String, bool) {
    let mut best: Option<usize> = None;
    for s in stops {
        if s.is_empty() {
            continue;
        }
        if let Some(i) = text.find(s.as_str()) {
            if best.map_or(true, |b| i < b) {
                best = Some(i);
            }
        }
    }
    match best {
        Some(i) => (text[..i].to_string(), true),
        None => (text.to_string(), false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn think_block_is_separated_from_answer() {
        let mut sp = ThinkSplitter::new();
        let mut segs = Vec::new();
        for piece in ["<thi", "nk>", "hmm ", "cari data", "</thi", "nk>", "Halo!"] {
            segs.extend(sp.push(piece));
        }
        segs.extend(sp.flush());
        assert_eq!(sp.thought, "hmm cari data");
        assert_eq!(sp.answer, "Halo!");
        assert!(segs.iter().any(|s| s.is_thought()));
        assert!(segs.iter().any(|s| !s.is_thought()));
    }

    #[test]
    fn answer_without_think_streams_immediately() {
        let mut sp = ThinkSplitter::new();
        let segs = sp.push("Halo, apa kabar?");
        assert_eq!(segs, vec![Segment::Answer("Halo, apa kabar?".into())]);
        assert!(sp.flush().is_empty());
    }

    #[test]
    fn leading_fake_tag_is_not_swallowed() {
        let mut sp = ThinkSplitter::new();
        // "<thin" bukan tag yang dikenal → harus jadi jawaban biasa.
        let mut segs = sp.push("<thinking aloud");
        segs.extend(sp.flush());
        let joined: String = segs.iter().map(|s| s.text()).collect();
        assert!(joined.contains("<thinking"), "{}", joined);
        assert!(sp.thought.is_empty());
    }

    #[test]
    fn unclosed_think_still_flushes_as_thought() {
        let mut sp = ThinkSplitter::new();
        sp.push("<think>masih mikir");
        let segs = sp.flush();
        assert!(segs[0].is_thought());
        assert!(sp.thought.contains("masih mikir"));
    }

    #[test]
    fn second_think_block_after_empty_one_is_still_thought() {
        // Bentuk keluaran nyata p06 (Qwen3.5-4B-DeepSeek-Distill, T=0.2):
        // <think>\n\n</think>\n<think>1) Pahami …</think>\n{"name":…}
        let mut sp = ThinkSplitter::new();
        let mut segs = Vec::new();
        for piece in [
            "<think>", "\n\n", "</think>", "\n", "<think>", "rencana: ", "satu tool",
            "</think>", "\n", "{\"name\":\"anim.procedural\"}",
        ] {
            segs.extend(sp.push(piece));
        }
        segs.extend(sp.flush());
        assert_eq!(sp.thought, "rencana: satu tool");
        assert_eq!(sp.answer, "{\"name\":\"anim.procedural\"}");
        assert!(segs.iter().any(|s| s.is_thought()), "blok kedua harus jadi Thought");
    }

    #[test]
    fn open_tag_split_after_answer_is_still_detected() {
        // Tag pembuka kedua terbelah antar potongan, tepat setelah jawaban awal.
        let mut sp = ThinkSplitter::new();
        sp.push("<think>a</think>");
        sp.push("Halo<thi");
        sp.push("nk>lagi</think>!");
        sp.flush();
        assert_eq!(sp.thought, "alagi");
        assert_eq!(sp.answer, "Halo!");
    }

    #[test]
    fn literal_think_tag_in_long_answer_keeps_short_holdback() {
        // Ekor yang bukan tag harus tetap keluar (tidak hilang) saat flush.
        let mut sp = ThinkSplitter::new();
        let mut segs = sp.push("jawaban panjang tanpa tag apa pun");
        segs.extend(sp.flush());
        let joined: String = segs.iter().map(|s| s.text()).collect();
        assert_eq!(joined, "jawaban panjang tanpa tag apa pun");
        assert!(sp.thought.is_empty());
    }

    #[test]
    fn utf8_boundary_is_respected() {
        let mut sp = ThinkSplitter::new();
        sp.push("<think>");
        // "é" 2 byte: pemotongan ekor tidak boleh membelahnya.
        for _ in 0..20 {
            sp.push("é");
        }
        assert!(sp.thought.chars().all(|c| c == 'é' || c == '\u{0}'));
        let _ = sp.flush();
    }

    #[test]
    fn stops_are_packed_and_defaults_are_added_once() {
        let mut o = GenOptions {
            stops: vec!["</think>".into(), "a|b".into(), "".into()],
            ..Default::default()
        };
        o.validate().unwrap();
        // Stop bawaan (penanda giliran) selalu ikut; "a|b" menjadi "ab";
        // string kosong dibuang dan "</think>" tidak terduplikasi.
        assert!(o.stops.len() > 2, "stop bawaan harus ikut: {:?}", o.stops);
        assert!(!o.stops.iter().any(|s| s.is_empty()));
        assert_eq!(o.stops.iter().filter(|s| *s == "</think>").count(), 1);
        let packed = o.stops_packed().unwrap();
        assert!(packed.contains("</think>"));
        assert!(packed.contains("ab"));
        assert!(!packed.contains("a|b"));
        // validate() dua kali tidak boleh menumpuk stop bawaan.
        let before = o.stops.len();
        o.validate().unwrap();
        assert_eq!(o.stops.len(), before, "validate harus idempoten");
    }

    #[test]
    fn invalid_grammar_is_dropped_not_fatal() {
        let mut o = GenOptions { grammar: Some("bukan ::= grammar".into()), ..Default::default() };
        o.validate().unwrap();
        assert!(o.grammar.is_none(), "grammar rusak harus diabaikan");
    }

    #[test]
    fn valid_grammar_is_kept() {
        let mut o = GenOptions { grammar: Some(super::super::grammar::json_object_grammar().into()), ..Default::default() };
        o.validate().unwrap();
        assert!(o.grammar.is_some());
    }

    #[test]
    fn cut_at_stop_picks_the_earliest() {
        let (t, hit) = cut_at_stop("halo<|im_end|>dunia</s>", &["</s>".into(), "<|im_end|>".into()]);
        assert!(hit);
        assert_eq!(t, "halo");
    }

    #[test]
    fn cancel_token_roundtrip() {
        let c = CancelToken::new();
        assert!(!c.is_cancelled());
        c.cancel();
        assert!(c.is_cancelled());
        assert_eq!(unsafe { *c.as_ptr() }, 1);
        c.reset();
        assert!(!c.is_cancelled());
    }

    #[test]
    fn think_budget_stops_at_limit_and_respects_minimum() {
        let mut b = ThinkBudget::new(20, 12);
        assert!(!b.observe_thought("pendek"));
        assert!(!b.is_sufficient());
        let hit = b.observe_thought("ini sudah cukup panjang sekali");
        assert!(hit, "anggaran harus habis");
        assert!(b.is_sufficient());
        assert_eq!(b.remaining(), 0);
        assert!(!b.observe_thought("lagi"), "setelah habis tidak menghitung");
    }

    #[test]
    fn think_budget_min_is_clamped_to_max() {
        let b = ThinkBudget::new(10, 100);
        assert_eq!(b.min_chars, 10, "minimum tidak boleh melebihi maksimum");
        assert!(ThinkBudget::off().is_off());
        assert!(!ThinkBudget::off().observe_thought("apa pun"));
    }

    #[test]
    fn stream_batch_throttles_by_time() {
        let mut b = StreamBatch::new(60);
        let t0 = Instant::now();
        assert!(b.push(Segment::Answer("a".into()), t0).is_some(), "pertama langsung");
        assert!(b.push(Segment::Answer("b".into()), t0 + Duration::from_millis(10)).is_none());
        let out = b.push(Segment::Answer("c".into()), t0 + Duration::from_millis(70)).unwrap();
        assert_eq!(StreamBatch::coalesce(out), vec![Segment::Answer("bc".into())]);
        assert!(b.is_empty());
    }

    #[test]
    fn stream_batch_flushes_on_volume() {
        let mut b = StreamBatch::new(200);
        let t0 = Instant::now();
        b.push(Segment::Answer("awal".into()), t0);
        assert!(b.push(Segment::Answer("x".repeat(300)), t0 + Duration::from_millis(1)).is_none());
        let out = b.push(Segment::Answer("y".repeat(300)), t0 + Duration::from_millis(2));
        assert!(out.is_some(), "600 karakter menumpuk harus langsung dikirim");
        assert_eq!(b.drain().len(), 0, "drain setelah kirim kosong");
    }

    #[test]
    fn coalesce_keeps_order_between_kinds() {
        let segs = vec![
            Segment::Thought("a".into()),
            Segment::Thought("b".into()),
            Segment::Answer("1".into()),
            Segment::Answer("2".into()),
            Segment::Thought("c".into()),
        ];
        let merged = StreamBatch::coalesce(segs);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0].text(), "ab");
        assert_eq!(merged[1].text(), "12");
        assert_eq!(merged[2].text(), "c");
    }

    // ------------------------------------------------------ format router

    #[test]
    fn thought_never_enters_output_channel() {
        let mut r = FormatRouter::new();
        let out = r.route(&Segment::Thought("saya pikir dulu".into()));
        assert_eq!(out.channel, Channel::Thought);
        let ans = r.route(&Segment::Answer("hasilnya kotak".into()));
        assert_eq!(ans.channel, Channel::Output);
    }

    #[test]
    fn json_tool_call_goes_to_draft_not_output() {
        let mut r = FormatRouter::new();
        let a = r.route_text("{\"name\":\"scene.create\",");
        assert_eq!(a.channel, Channel::JsonDraft);
        let b = r.route_text("\"arguments\":{\"type\":\"box\"}}");
        assert_eq!(b.channel, Channel::JsonDraft);
        // Setelah seimbang, teks berikutnya kembali ke output.
        let c = r.route_text(" Selesai.");
        assert_eq!(c.channel, Channel::Output);
        assert!(!r.is_json_mode());
    }

    #[test]
    fn fenced_json_is_stripped_and_routed_as_draft() {
        let mut r = FormatRouter::new();
        let a = r.route_text("```json\n{\"a\":1}");
        assert_eq!(a.channel, Channel::JsonDraft);
        assert!(!a.text.contains("```"), "pagar kode harus dibuang: {}", a.text);
        assert!(a.text.starts_with('{'));
    }

    #[test]
    fn braces_inside_strings_do_not_close_the_object() {
        let mut r = FormatRouter::new();
        r.route_text("{\"note\":\"pakai } dan {\"");
        assert!(r.is_json_mode(), "kurung di dalam string tidak boleh menutup JSON");
        r.route_text(",\"b\":1}");
        assert!(!r.is_json_mode());
    }

    #[test]
    fn prose_is_never_mistaken_for_json() {
        let mut r = FormatRouter::new();
        let a = r.route_text("Buatkan tiga kotak merah di depan kamera.");
        assert_eq!(a.channel, Channel::Output);
        assert!(!r.is_json_mode());
    }

    #[test]
    fn whitespace_prefix_still_decides_correctly() {
        let mut r = FormatRouter::new();
        let a = r.route_text("  \n{\"name\":\"x\"");
        assert_eq!(a.channel, Channel::JsonDraft);
        let b = r.route_text("}");
        assert_eq!(b.channel, Channel::JsonDraft);
        assert!(!r.is_json_mode());
    }

    #[test]
    fn finish_reports_unterminated_json() {
        let mut r = FormatRouter::new();
        r.route_text("{\"name\":\"a\",\"arguments\":{");
        let (open, json_bytes, _) = r.finish();
        assert!(open, "JSON yang belum tertutup harus dilaporkan");
        assert!(json_bytes > 0);
    }
}
