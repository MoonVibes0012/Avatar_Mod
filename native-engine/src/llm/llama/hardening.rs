//! ============================================================================
//! HARDENING — kebijakan pemulihan untuk model cacat (2.2)
//! ============================================================================
//! Model 100–150 M parameter hasil kuantisasi IQ1_S sering berperilaku buruk:
//! mengulang satu frasa sampai konteks habis, mengabaikan GBNF, mengeluarkan
//! JSON terpotong, atau berhenti tanpa satu token pun. Sebelum modul ini, satu
//! model seperti itu bisa mengunci UI selama 30 detik dan "berhasil" dengan
//! keluaran sampah — dua-duanya tidak bisa dibedakan dari luar.
//!
//! Isi modul:
//!
//! | bagian | fungsi |
//! |---|---|
//! | [`FailureKind`] | klasifikasi kegagalan + level eskalasi 0–3 |
//! | [`LoopDetector`] | deteksi pengulangan n-gram di tengah stream |
//! | [`repair_json`] | perbaikan JSON terpotong (cermin `output_guard.js`) |
//! | [`ModelLedger`] | hitungan per model: percobaan, gagal, retry, failure rate |
//!
//! Semua fungsi di sini murni (tanpa FFI) sehingga bisa diuji tanpa llama.cpp.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// Jenis kegagalan yang bisa dikenali lapisan atas.
///
/// `level()` memetakan ke tangga eskalasi yang dipakai UI:
/// 0 = jawaban normal, 1 = ulangi tanpa grammar, 2 = ulangi dengan prompt
/// ringkas, 3 = serahkan ke NLU (`escalation.js`), lalu tolak dengan pesan.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FailureKind {
    /// Tidak ada kegagalan.
    None,
    /// Model tidak bisa dimuat (berkas terpotong, arsitektur asing).
    Load,
    /// llama_decode gagal / KV tidak konsisten.
    Decode,
    /// Nol token dihasilkan padahal anggaran masih ada.
    Empty,
    /// Pengulangan n-gram melewati ambang.
    Loop,
    /// GBNF tidak menghasilkan apa pun yang bisa dipakai.
    GrammarDeadEnd,
    /// Keluaran berupa JSON tetapi tidak bisa dirapikan.
    JsonInvalid,
    /// Anggaran token/byte habis sebelum jawaban selesai.
    Budget,
    /// Dibatalkan pengguna.
    Cancel,
}

impl FailureKind {
    pub fn as_str(self) -> &'static str {
        match self {
            FailureKind::None => "none",
            FailureKind::Load => "load",
            FailureKind::Decode => "decode",
            FailureKind::Empty => "empty",
            FailureKind::Loop => "loop",
            FailureKind::GrammarDeadEnd => "grammar_deadend",
            FailureKind::JsonInvalid => "json_invalid",
            FailureKind::Budget => "budget",
            FailureKind::Cancel => "cancel",
        }
    }

    /// Level eskalasi minimum yang disarankan untuk jenis ini.
    pub fn level(self) -> u8 {
        match self {
            FailureKind::None => 0,
            FailureKind::Empty | FailureKind::Budget => 1,
            FailureKind::Loop | FailureKind::GrammarDeadEnd | FailureKind::JsonInvalid => 2,
            FailureKind::Decode | FailureKind::Load => 3,
            FailureKind::Cancel => 0,
        }
    }

    /// Apakah percobaan ulang masuk akal? Kegagalan muat & batal tidak.
    pub fn retryable(self) -> bool {
        !matches!(self, FailureKind::None | FailureKind::Load | FailureKind::Cancel)
    }

    pub fn from_name(s: &str) -> FailureKind {
        match s {
            "load" => FailureKind::Load,
            "decode" => FailureKind::Decode,
            "empty" => FailureKind::Empty,
            "loop" => FailureKind::Loop,
            "grammar_deadend" => FailureKind::GrammarDeadEnd,
            "json_invalid" => FailureKind::JsonInvalid,
            "budget" => FailureKind::Budget,
            "cancel" => FailureKind::Cancel,
            _ => FailureKind::None,
        }
    }
}

/// Lapis mana yang memicu deteksi.
///
/// `LoopDetector::push` sejak awal mengembalikan `(pola, ulangan)` saja, sehingga
/// pemanggil tidak bisa membedakan "pengulangan persis 6 karakter" dari
/// "kepadatan shingel rendah" — padahal keduanya punya tingkat keyakinan yang
/// sangat berbeda. `push_classified` membuka informasi itu tanpa memutus API
/// lama.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoopLayer {
    /// Prefiks kata berulang (loop morfologis).
    Word,
    /// Substring persis berulang (`p` >= 3).
    Exact,
    /// Satu karakter berulang sangat banyak (`aaaa…`).
    SingleChar,
    /// Kepadatan shingel 6-gram rendah.
    Shingle,
    /// Jendela kabur 12 karakter muncul berkali-kali.
    Fuzzy,
}

/// Deteksi pengulangan n-gram pada teks yang sedang mengalir.
///
/// Algoritma: simpan ekor teks (maksimal `cap` karakter). Setiap potongan baru
/// diperiksa terhadap pola panjang 1..=`max_pattern` yang muncul
/// `>= min_repeats` kali berturut-turut tepat di ujung ekor. Pemeriksaan hanya
/// di ujung membuat biayanya O(max_pattern²) per potongan, bukan per token.
#[derive(Debug, Clone)]
pub struct LoopDetector {
    tail: Vec<char>,
    words: Vec<String>,
    cap: usize,
    max_pattern: usize,
    min_repeats: usize,
    hit: Option<(usize, usize)>,
}

impl Default for LoopDetector {
    fn default() -> Self {
        LoopDetector::new(256, 32, 6)
    }
}

impl LoopDetector {
    pub fn new(cap: usize, max_pattern: usize, min_repeats: usize) -> Self {
        LoopDetector {
            tail: Vec::with_capacity(cap),
            words: Vec::with_capacity(48),
            cap: cap.max(64),
            max_pattern: max_pattern.max(2),
            min_repeats: min_repeats.max(2),
            hit: None,
        }
    }

    /// Tambahkan potongan teks; `Some((pola, ulangan))` bila loop terdeteksi.
    /// Pertahankan API lama: banyak pemanggil hanya butuh "ya/tidak".
    pub fn push(&mut self, text: &str) -> Option<(usize, usize)> {
        self.push_classified(text).map(|(_, p, r)| (p, r))
    }

    /// Seperti `push`, tetapi menyebut lapis yang memicu.
    pub fn push_classified(&mut self, text: &str) -> Option<(LoopLayer, usize, usize)> {
        if let Some(h) = self.hit {
            // Sudah pernah memicu: lapis tidak disimpan, laporkan Exact netral.
            return Some((LoopLayer::Exact, h.0, h.1));
        }
        for c in text.chars() {
            self.tail.push(c);
        }
        if self.tail.len() > self.cap {
            let drop = self.tail.len() - self.cap;
            self.tail.drain(0..drop);
        }
        // Kata: dipakai untuk mendeteksi loop morfologis (kata yang sama
        // berulang dengan akhiran berbeda), yang tidak terlihat di level
        // karakter.
        let text_all: String = self.tail.iter().collect();
        self.words.clear();
        for w in text_all.split_whitespace() {
            let clean: String = w
                .chars()
                .filter(|c| c.is_alphanumeric())
                .flat_map(|c| c.to_lowercase())
                .collect();
            if clean.chars().count() >= 3 {
                self.words.push(clean);
            }
        }
        if self.words.len() >= 8 {
            let start = self.words.len().saturating_sub(16);
            let last: Vec<char> = self.words[self.words.len() - 1].chars().take(3).collect();
            let window = &self.words[start..];
            let count = window
                .iter()
                .filter(|w| w.chars().take(3).eq(last.iter().copied()))
                .count();
            let ratio = count as f64 / window.len() as f64;
            if count >= 5 && ratio >= 0.55 {
                self.hit = Some((3, count));
                return Some((LoopLayer::Word, 3, count));
            }
        }
        let n = self.tail.len();
        let max_p = self.max_pattern.min(n / self.min_repeats);
        for p in 1..=max_p {
            let mut repeats = 1usize;
            while (repeats + 1) * p <= n {
                let a = n - (repeats + 1) * p;
                let b = n - repeats * p;
                if self.tail[a..b] == self.tail[b..b + p] {
                    repeats += 1;
                } else {
                    break;
                }
            }
            if repeats >= self.min_repeats {
                // Pola satu karakter yang berulang (mis. "aaaa") juga loop,
                // tetapi butuh lebih banyak ulangan supaya tidak salah tuduh
                // pada teks sah seperti "----" atau angka "0000".
                if p == 1 && repeats < self.min_repeats * 2 {
                    continue;
                }
                self.hit = Some((p, repeats));
                return Some((
                    if p == 1 { LoopLayer::SingleChar } else { LoopLayer::Exact },
                    p,
                    repeats,
                ));
            }
        }
        // Pemeriksaan kepadatan ulangan: model 4-bit juga mengulang secara
        // morfologis ("saya", "sayu", "sayasisi", "sayyarat" …). Di situ tidak
        // ada satu pun substring panjang yang berulang, tetapi teksnya jenuh
        // oleh potongan 6 karakter yang sama. Rasio shingel unik di bawah 40%
        // pada jendela 96 karakter terakhir = loop.
        if self.tail.len() >= 96 {
            let window: String = self.tail[self.tail.len() - 96..].iter().collect();
            let chars: Vec<char> = window.chars().collect();
            let mut seen = std::collections::HashSet::new();
            let mut total = 0usize;
            let mut uniq = 0usize;
            let mut i = 0usize;
            while i + 6 <= chars.len() {
                let sh: String = chars[i..i + 6].iter().collect();
                if seen.insert(sh) {
                    uniq += 1;
                }
                total += 1;
                i += 1;
            }
            if total > 0 && (uniq as f64 / total as f64) < 0.40 {
                self.hit = Some((6, total - uniq));
                return Some((LoopLayer::Shingle, 6, total - uniq));
            }
        }
        // Pemeriksaan kabur: model 4-bit sering mengulang frasa yang sama
        // dengan satu-dua huruf berubah ("Saya adalah asisten." → "Sayu katakan
        // sayasi…"), sehingga kecocokan persis tidak pernah tercapai. Jendela
        // 12 karakter terakhir yang muncul >= 5 kali di ekor = loop, walau
        // tidak bersebelahan.
        let tail_s: String = self.tail.iter().collect();
        if tail_s.chars().count() >= 48 {
            let w = 12usize;
            let chars: Vec<char> = tail_s.chars().collect();
            let probe: String = chars[chars.len() - w..].iter().collect();
            let hits = tail_s.match_indices(&probe).count();
            if hits >= 5 {
                self.hit = Some((w, hits));
                return Some((LoopLayer::Fuzzy, w, hits));
            }
        }
        None
    }

    pub fn is_looping(&self) -> bool {
        self.hit.is_some()
    }

    pub fn reset(&mut self) {
        self.tail.clear();
        self.words.clear();
        self.hit = None;
    }
}


// ---------------------------------------------------------------------------
// Keluarga kegagalan & tangga eskalasi yang dikendalikan tingkat upaya
// ---------------------------------------------------------------------------
// Pemanggil tidak boleh menghitung sendiri "ini harus retry atau fallback?".
// Dua tempat yang menghitung sendiri akan menyimpang (dan sudah pernah:
// BH-83, anggaran pikir dihitung dua kali dengan angka berbeda). Semua
// keputusan retry/fallback lewat `EscalationLadder`.

/// Kelompok kegagalan yang memerlukan tindakan BERBEDA.
///
/// `FailureKind` menjawab "apa yang gagal"; `ErrorFamily` menjawab "siapa yang
/// harus memperbaiki". Perbedaannya penting: JSON rusak masih bisa diperbaiki
/// di sisi mesin, sedangkan model yang mengulang terus harus diturunkan ke NLU.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorFamily {
    /// Tidak ada yang perlu diperbaiki.
    None,
    /// Bisa diperbaiki mesin: rapikan JSON, buang pagar kode, potong loop.
    Repairable,
    /// Butuh percobaan ulang dengan sampler berbeda (penalty naik / greedy).
    Retryable,
    /// Model tidak memadai untuk tugas ini → NLU.
    Fallback,
    /// Pengguna membatalkan; jangan retry.
    Abort,
}

impl ErrorFamily {
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorFamily::None => "none",
            ErrorFamily::Repairable => "repairable",
            ErrorFamily::Retryable => "retryable",
            ErrorFamily::Fallback => "fallback",
            ErrorFamily::Abort => "abort",
        }
    }

    pub fn of(kind: FailureKind) -> Self {
        match kind {
            FailureKind::None => ErrorFamily::None,
            FailureKind::JsonInvalid | FailureKind::GrammarDeadEnd => ErrorFamily::Repairable,
            FailureKind::Empty | FailureKind::Loop | FailureKind::Decode => ErrorFamily::Retryable,
            FailureKind::Load | FailureKind::Budget => ErrorFamily::Fallback,
            FailureKind::Cancel => ErrorFamily::Abort,
        }
    }
}

/// Tindakan yang harus diambil setelah satu percobaan gagal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// Terima keluaran apa adanya.
    Accept,
    /// Perbaiki di tempat, tanpa memanggil model lagi.
    Repair,
    /// Panggil ulang dengan parameter lebih ketat.
    Retry,
    /// Menyerah ke NLU (jawaban tetap keluar, tanpa LLM).
    Fallback,
    /// Berhenti karena pengguna membatalkan.
    Stop,
}

impl Action {
    pub fn as_str(self) -> &'static str {
        match self {
            Action::Accept => "accept",
            Action::Repair => "repair",
            Action::Retry => "retry",
            Action::Fallback => "fallback",
            Action::Stop => "stop",
        }
    }
}

/// Tangga eskalasi 0→3 yang dibatasi oleh tingkat upaya.
///
/// Tingkat Rendah sengaja TIDAK melakukan retry (0), tetapi tetap boleh
/// fallback ke NLU. Itulah janji "NLU selalu jadi cadangan": hemat bukan
/// berarti mati.
#[derive(Debug, Clone, Copy)]
pub struct EscalationLadder {
    pub max_level: u8,
    pub max_retry: u32,
    pub attempt: u32,
}

impl EscalationLadder {
    /// `max_retry` diambil dari `Effort::retries()` di sampling.rs.
    pub fn new(max_retry: u32) -> Self {
        Self {
            max_level: if max_retry == 0 { 1 } else { 3 },
            max_retry,
            attempt: 0,
        }
    }

    /// Level efektif untuk satu jenis kegagalan: level dasar jenis itu,
    /// dijepit ke batas tingkat upaya.
    pub fn level_for(&self, kind: FailureKind) -> u8 {
        kind.level().min(self.max_level)
    }

    /// Keputusan berikutnya. `attempts_done` = jumlah percobaan yang sudah
    /// gagal (bukan jumlah percobaan total).
    pub fn decide(&self, kind: FailureKind, attempts_done: u32) -> Action {
        let family = ErrorFamily::of(kind);
        match family {
            ErrorFamily::None => Action::Accept,
            ErrorFamily::Abort => Action::Stop,
            ErrorFamily::Repairable => Action::Repair,
            ErrorFamily::Fallback => Action::Fallback,
            ErrorFamily::Retryable => {
                if attempts_done < self.max_retry {
                    Action::Retry
                } else {
                    // Habis jatah retry: jangan biarkan chat kosong.
                    Action::Fallback
                }
            }
        }
    }

    /// Penalti pengulangan untuk percobaan berikutnya (naik bertahap, dibatasi
    /// 2.0 supaya distribusi tidak menjadi datar).
    pub fn repeat_penalty_for_retry(&self, base: f32, attempts_done: u32) -> f32 {
        let bump = 0.06 * attempts_done as f32;
        (base + bump).clamp(1.0, 2.0)
    }
}

/// Keyakinan keluaran (0..1) dari sinyal yang sudah ada, tanpa model tambahan.
///
/// Dipakai untuk memutuskan apakah jawaban JSON layak dieksekusi otomatis atau
/// harus dikonfirmasi ke pengguna. Skornya sengaja konservatif: lebih baik
/// bertanya daripada mengeksekusi tool yang salah.
pub fn confidence(json_ok: bool, repaired: bool, looped: bool, attempts: u32, grammar_on: bool) -> f32 {
    let mut score: f32 = 0.5;
    if json_ok { score += 0.30; } else { score -= 0.30; }
    if repaired { score -= 0.12; }
    if looped { score -= 0.35; }
    if grammar_on { score += 0.10; }
    // Setiap percobaan tambahan menurunkan keyakinan: model "dipaksa" benar.
    score -= 0.07 * attempts.saturating_sub(1) as f32;
    score.clamp(0.0, 1.0)
}

// ===========================================================================
// ENSEMBLE LOOP DETECTION — fusi sinyal + penjaga daftar bernomor
// ===========================================================================
// `LoopDetector` sudah punya empat lapis (n-gram persis, prefiks kata, kepadatan
// shingel, jendela kabur). Yang belum ada adalah cara memutuskan **kapan
// sinyal lemah boleh dipercaya**, dan cara menahan tuduhan palsu pada teks yang
// memang berulang secara sah.
//
// Kasus nyata yang membuat detector lama salah tuduh:
//   "kotak_1 merah, kotak_2 biru, kotak_3 hijau, ... kotak_10 ungu"
//   Shingel-nya sangat mirip, prefiks katanya sama ("kot"…), tetapi itu daftar
//   yang benar. Kalau guardrail memotongnya, pengguna kehilangan separuh
//   jawaban.
//
// Ensemble di bawah menyelesaikan dua hal itu:
//   1. sinyal lemah butuh DUA konfirmasi berurutan (histeresis), sinyal kuat
//      (n-gram persis panjang >= 3) langsung memicu;
//   2. penjaga daftar: bila token yang berulang didominasi angka yang naik
//      berurutan, sinyal ditahan.

/// Jenis loop yang dikenali.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoopKind {
    /// Pengulangan substring persis, panjang >= 3.
    Exact,
    /// Pengulangan bersebelahan pendek (1–2 karakter) yang berulang banyak.
    CharRun,
    /// Kepadatan shingel rendah / jendela kabur berulang.
    Fuzzy,
    /// Kosakata berhenti bertambah meski teks terus bertambah.
    Lexical,
}

impl LoopKind {
    pub fn as_str(self) -> &'static str {
        match self {
            LoopKind::Exact => "exact",
            LoopKind::CharRun => "char_run",
            LoopKind::Fuzzy => "fuzzy",
            LoopKind::Lexical => "lexical",
        }
    }
}

/// Putusan ensemble: jenis + kekuatan 0..1.
#[derive(Debug, Clone, Copy)]
pub struct LoopVerdict {
    pub kind: LoopKind,
    pub strength: f32,
}

/// Detektor gabungan. Satu instance per generasi.
#[derive(Debug, Clone)]
pub struct LoopEnsemble {
    inner: LoopDetector,
    /// 20 kata terakhir untuk ukuran kebaruan leksikal.
    words: Vec<String>,
    /// Angka apa pun (panjang berapa pun) untuk penjaga daftar bernomor.
    /// Dipisah dari `words` karena `words` sengaja hanya menyimpan kata >= 3
    /// karakter; angka daftar justru sering 1–2 digit.
    nums: Vec<i64>,
    /// Konfirmasi berturut-turut untuk sinyal lemah.
    strikes: u8,
    last_kind: Option<LoopKind>,
    /// Berapa kali loop sudah dilaporkan (untuk statistik sesi).
    fired: u32,
}

impl Default for LoopEnsemble {
    fn default() -> Self {
        Self::new()
    }
}

impl LoopEnsemble {
    pub fn new() -> Self {
        Self {
            inner: LoopDetector::default(),
            words: Vec::with_capacity(32),
            nums: Vec::with_capacity(16),
            strikes: 0,
            last_kind: None,
            fired: 0,
        }
    }

    pub fn fired(&self) -> u32 {
        self.fired
    }

    pub fn reset(&mut self) {
        self.inner.reset();
        self.words.clear();
        self.nums.clear();
        self.strikes = 0;
        self.last_kind = None;
    }

    /// Tambah potongan teks. `Some` hanya untuk putusan yang sudah dikonfirmasi.
    pub fn push(&mut self, text: &str) -> Option<LoopVerdict> {
        // ---- sinyal dalam (persis / shingel / kabur)
        let hit = self.inner.push_classified(text);

        // ---- sinyal leksikal baru
        for w in text.split(|c: char| !c.is_alphanumeric()) {
            if w.is_empty() {
                continue;
            }
            if let Ok(n) = w.parse::<i64>() {
                self.nums.push(n);
            }
            if w.chars().count() >= 3 {
                self.words.push(w.to_lowercase());
            }
        }
        if self.nums.len() > 32 {
            let drop = self.nums.len() - 32;
            self.nums.drain(0..drop);
        }
        if self.words.len() > 20 {
            let drop = self.words.len() - 20;
            self.words.drain(0..drop);
        }
        let lexical = if self.words.len() >= 16 {
            let uniq: std::collections::HashSet<&String> = self.words.iter().collect();
            let ratio = uniq.len() as f32 / self.words.len() as f32;
            if ratio < 0.35 && !self.words_increment() {
                Some(ratio)
            } else {
                None
            }
        } else {
            None
        };

        // ---- penjaga daftar bernomor (dihitung sekali, dipakai semua sinyal lemah)
        let enumerated = self.words_increment();

        // ---- klasifikasi kekuatan
        // Panjang pola 6 dan 12 adalah tanda tangan sinyal shingel/kabur di
        // `LoopDetector`; pengulangan persis bisa juga 6 karakter, jadi
        // dibedakan lewat jumlah ulangan: persis butuh 6+ kali berturut-turut.
        let (kind, strength) = match hit {
            // Persis: makin panjang polanya, makin pasti.
            Some((LoopLayer::Exact, p, reps)) if reps >= 6 || p >= 8 => (LoopKind::Exact, 0.95),
            Some((LoopLayer::Exact, _, _)) => (LoopKind::Exact, 0.90),
            Some((LoopLayer::SingleChar, _, _)) => (LoopKind::CharRun, 0.85),
            Some((LoopLayer::Word, _, n)) => (LoopKind::Lexical, 0.70 + (n as f32).min(8.0) * 0.02),
            Some((LoopLayer::Shingle, _, _)) | Some((LoopLayer::Fuzzy, _, _)) => {
                (LoopKind::Fuzzy, 0.60)
            }
            None => match lexical {
                Some(r) => (LoopKind::Lexical, 0.85 - r * 0.5),
                None => (LoopKind::Fuzzy, 0.0),
            },
        };

        // Daftar bernomor menekan sinyal lemah, tidak pernah sinyal persis.
        let (kind, strength) = if enumerated
            && matches!(kind, LoopKind::Fuzzy | LoopKind::Lexical)
        {
            (kind, 0.0)
        } else {
            (kind, strength)
        };

        if strength <= 0.0 {
            self.strikes = 0;
            self.last_kind = None;
            return None;
        }

        if strength >= 0.85 {
            self.fired += 1;
            self.strikes = 0;
            return Some(LoopVerdict { kind, strength });
        }

        // Sinyal lemah: butuh dua konfirmasi berturut-turut.
        if self.last_kind == Some(kind) {
            self.strikes = self.strikes.saturating_add(1);
        } else {
            self.strikes = 1;
            self.last_kind = Some(kind);
        }
        if self.strikes >= 2 {
            self.fired += 1;
            self.strikes = 0;
            return Some(LoopVerdict { kind, strength });
        }
        None
    }

    /// Penjaga daftar bernomor.
    ///
    /// Sinyal yang dipakai: **banyak angka BERBEDA** dalam jendela. Daftar
    /// sah (`kotak_1 … kotak_12`, plus koordinat `x3 y6`) menghasilkan minimal
    /// empat nilai berbeda; teks loop mengulang satu-dua nilai yang sama.
    ///
    /// Pemeriksaan "naik berurutan" saja tidak cukup: pada daftar seperti
    /// `kotak_3 posisi x3 y6` angka bercampur (3, 3, 6, 4, 4, 8, …) sehingga
    /// urutan +1 hampir tidak pernah muncul walau teksnya jelas bukan loop.
    fn words_increment(&self) -> bool {
        let mut distinct = std::collections::HashSet::new();
        for n in &self.nums {
            distinct.insert(*n);
            if distinct.len() >= 4 {
                return true;
            }
        }
        false
    }
}

/// Keyakinan keluaran versi 2 — memakai lebih banyak sinyal daripada
/// `confidence()` lama, tanpa memanggil model tambahan.
///
/// Alasan versi baru: skor lama hanya tahu "JSON sah / tidak". Model kecil
/// sering menghasilkan JSON yang **sah tetapi isinya kosong** (`{"name":"x",
/// "arguments":{}}`) — dulu itu mendapat skor tinggi. Sekarang kelengkapan
/// schema dan terpenuhinya blok pikir ikut menimbang.
#[derive(Debug, Clone, Copy, Default)]
pub struct ConfidenceSignals {
    pub json_ok: bool,
    pub repaired: bool,
    pub looped: bool,
    pub attempts: u32,
    pub grammar_on: bool,
    /// 0..1 — proporsi properti wajib yang terisi.
    pub schema_fill: f32,
    /// Stop sequence tercapai (bukan kehabisan token).
    pub stopped_cleanly: bool,
    /// Blok pikir memenuhi panjang minimum.
    pub think_ok: bool,
    /// Jawaban kosong / hanya spasi.
    pub empty: bool,
}

pub fn confidence_v2(s: &ConfidenceSignals) -> f32 {
    if s.empty {
        return 0.0;
    }
    let mut score: f32 = 0.45;
    score += if s.json_ok { 0.22 } else { -0.30 };
    score += (s.schema_fill.clamp(0.0, 1.0) - 0.5) * 0.30;
    if s.repaired {
        score -= 0.10;
    }
    if s.looped {
        score -= 0.30;
    }
    if s.grammar_on {
        score += 0.08;
    }
    if s.stopped_cleanly {
        score += 0.05;
    } else {
        score -= 0.05;
    }
    if s.think_ok {
        score += 0.04;
    }
    score -= 0.07 * s.attempts.saturating_sub(1) as f32;
    score.clamp(0.0, 1.0)
}

/// Ambang untuk tiga keputusan UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfidenceBand {
    /// < 0.45 — jangan eksekusi; tanya pengguna.
    Ask,
    /// 0.45–0.75 — eksekusi dengan penanda "perlu diperiksa".
    Review,
    /// > 0.75 — eksekusi langsung.
    Auto,
}

pub fn confidence_band(score: f32) -> ConfidenceBand {
    if score < 0.45 {
        ConfidenceBand::Ask
    } else if score <= 0.75 {
        ConfidenceBand::Review
    } else {
        ConfidenceBand::Auto
    }
}

/// Penjaga stop sequence + token terlarang.
///
/// Stop bawaan yang selalu dipasang untuk chat: penanda giliran berikutnya.
/// Tanpa ini, model kecil sering melanjutkan percakapan sendiri dan
/// "memerankan" pengguna — jawaban jadi dua kali lebih panjang dan JSON-nya
/// rusak.
pub const DEFAULT_STOPS: [&str; 5] = ["</think>", "</json>", "</tool>", "\nUser:", "\n\nUser:"];

pub fn default_stops() -> Vec<String> {
    DEFAULT_STOPS.iter().map(|s| s.to_string()).collect()
}

/// Satukan stop dari pemanggil dengan stop bawaan, buang duplikat & kosong.
pub fn merge_stops(user: &[String]) -> Vec<String> {
    let mut out: Vec<String> = default_stops();
    for s in user {
        let t = s.trim();
        if t.is_empty() || t.len() > 64 {
            continue;
        }
        // Bandingkan dalam bentuk terpangkas: stop bawaan `"\nUser:"` dan
        // masukan `"User:"` adalah penanda yang sama. Tanpa ini setiap
        // `validate()` menambah satu duplikat (terbukti: 6 → 7 → 8).
        if !out.iter().any(|x| x.trim() == t) {
            out.push(t.to_string());
        }
    }
    out
}

/// Batas panjang blok pikir agar tidak menghabiskan jendela konteks.
///
/// `reserve` = token yang harus tetap tersedia untuk jawaban. Bila anggaran
/// pikir melebihi sisa jendela, ia dipotong — lebih baik pikir pendek tetapi
/// jawaban jadi, daripada pikir panjang lalu terpotong di tengah JSON.
pub fn clamp_think_budget(n_ctx: u32, want: u32, reserve: u32) -> u32 {
    if n_ctx == 0 {
        return 0;
    }
    let ceiling = n_ctx.saturating_sub(reserve.max(64));
    want.min(ceiling)
}

/// Apakah blok pikir sudah cukup panjang untuk tingkat upaya tertentu?
pub fn think_is_sufficient(thought_chars: usize, min_chars: usize) -> bool {
    min_chars == 0 || thought_chars >= min_chars
}

/// Perbaiki JSON terpotong: tutup string & kurung yang menggantung, buang
/// escape `\u` yang tidak lengkap. Kembalikan `None` bila hasilnya tetap tidak
/// menyerupai objek JSON — itu `JsonInvalid`, bukan "berhasil dirapikan".
pub fn repair_json(input: &str) -> Option<String> {
    let s = input.trim();
    if s.is_empty() {
        return None;
    }
    // Buang pagar kode ```json ... ``` yang kadang ditulis model kecil.
    let s = s.trim_start_matches("```json").trim_start_matches("```").trim();
    let s = s.trim_end_matches("```").trim();
    let start = s.find('{')?;
    let s = &s[start..];

    let mut out = String::with_capacity(s.len() + 8);
    let mut stack: Vec<char> = Vec::new();
    let mut in_str = false;
    let mut esc = false;
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if in_str {
            if esc {
                if c == 'u' {
                    let mut ok = true;
                    for _ in 0..4 {
                        match chars.peek() {
                            Some(h) if h.is_ascii_hexdigit() => {
                                chars.next();
                            }
                            _ => {
                                ok = false;
                                break;
                            }
                        }
                    }
                    if ok {
                        out.push_str("\\u");
                        continue;
                    }
                    esc = false;
                    continue;
                }
                esc = false;
                out.push(c);
                continue;
            }
            match c {
                '\\' => {
                    esc = true;
                    out.push(c);
                }
                '"' => {
                    in_str = false;
                    out.push(c);
                }
                '\n' | '\r' | '\t' => out.push(' '),
                _ => out.push(c),
            }
            continue;
        }
        match c {
            '"' => {
                in_str = true;
                out.push(c);
            }
            '{' | '[' => {
                stack.push(c);
                out.push(c);
            }
            '}' | ']' => {
                stack.pop();
                out.push(c);
            }
            '\n' | '\r' => out.push(' '),
            _ => out.push(c),
        }
    }
    if in_str {
        out.push('"');
    }
    while let Some(open) = stack.pop() {
        out.push(if open == '{' { '}' } else { ']' });
    }
    let t = out.trim().to_string();
    if t.starts_with('{') && t.ends_with('}') && balanced(&t) {
        Some(t)
    } else {
        None
    }
}

fn balanced(s: &str) -> bool {
    s.matches('{').count() == s.matches('}').count() && s.matches('[').count() == s.matches(']').count()
}

/// Hitungan per model untuk laporan rilis: berapa kali dicoba, berapa gagal,
/// berapa kali dipulihkan, dan failure rate yang bisa dibandingkan antar model.
#[derive(Debug, Default, Clone)]
pub struct ModelStats {
    pub attempts: u64,
    pub ok: u64,
    pub failed: u64,
    pub retries: u64,
    pub loops: u64,
    pub repaired: u64,
    pub escalations: [u64; 4],
    pub last: &'static str,
}

impl ModelStats {
    pub fn failure_rate(&self) -> f64 {
        if self.attempts == 0 {
            0.0
        } else {
            self.failed as f64 / self.attempts as f64
        }
    }

    pub fn json(&self, name: &str) -> String {
        format!(
            "{{\"model\":\"{}\",\"attempts\":{},\"ok\":{},\"failed\":{},\"retries\":{},\"loops\":{},\"repaired\":{},\"escalations\":[{},{},{},{}],\"failure_rate\":{:.3},\"last\":\"{}\"}}",
            crate::llm::core::escape_json(name),
            self.attempts,
            self.ok,
            self.failed,
            self.retries,
            self.loops,
            self.repaired,
            self.escalations[0],
            self.escalations[1],
            self.escalations[2],
            self.escalations[3],
            self.failure_rate(),
            self.last
        )
    }
}

/// Buku besar global: nama model → `ModelStats`.
///
/// Global (bukan per `Session`) karena laporan rilis butuh satu baris per model
/// yang bertahan lintas muat/bongkar, termasuk saat model ditolak.
pub struct Ledger {
    inner: Mutex<HashMap<String, ModelStats>>,
}

impl Ledger {
    fn global() -> &'static Ledger {
        static L: OnceLock<Ledger> = OnceLock::new();
        L.get_or_init(|| Ledger { inner: Mutex::new(HashMap::new()) })
    }

    fn note<F: FnOnce(&mut ModelStats)>(name: &str, f: F) {
        let l = Ledger::global();
        let mut map = l.inner.lock().unwrap_or_else(|e| e.into_inner());
        let e = map.entry(name.to_string()).or_default();
        f(e);
    }

    pub fn attempt(name: &str) {
        Ledger::note(name, |s| s.attempts += 1);
    }

    pub fn outcome(name: &str, kind: FailureKind) {
        Ledger::note(name, |s| {
            s.last = kind.as_str();
            match kind {
                FailureKind::None => s.ok += 1,
                FailureKind::Cancel => {}
                _ => s.failed += 1,
            }
        });
    }

    pub fn retry(name: &str) {
        Ledger::note(name, |s| s.retries += 1);
    }

    pub fn note_loop(name: &str) {
        Ledger::note(name, |s| s.loops += 1);
    }

    pub fn repaired(name: &str) {
        Ledger::note(name, |s| s.repaired += 1);
    }

    pub fn escalate(name: &str, level: u8) {
        Ledger::note(name, |s| {
            let i = (level as usize).min(3);
            s.escalations[i] += 1;
        });
    }

    /// Satu baris JSON per model, urut nama, untuk `docs/bad_model_matrix.json`
    /// dan status engine.
    pub fn json() -> String {
        let l = Ledger::global();
        let map = l.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut names: Vec<&String> = map.keys().collect();
        names.sort();
        let rows: Vec<String> = names.iter().map(|n| map[*n].json(n)).collect();
        format!("[{}]", rows.join(","))
    }

    pub fn reset() {
        let l = Ledger::global();
        let mut map = l.inner.lock().unwrap_or_else(|e| e.into_inner());
        map.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_phrase_repetition() {
        let mut d = LoopDetector::default();
        let chunk = "Saya tidak tahu. ";
        for _ in 0..6 {
            if d.push(chunk).is_some() {
                assert!(d.is_looping());
                return;
            }
        }
        panic!("loop tidak terdeteksi");
    }

    #[test]
    fn normal_text_is_not_a_loop() {
        let mut d = LoopDetector::default();
        for line in [
            "Halo, saya VTuber Forge.",
            "Saya bisa membuat kubus, bola, dan torus.",
            "Silakan pilih objek di panel Inspect.",
            "Pengaturan bahasa ada di panel AI Lokal.",
        ] {
            assert!(d.push(line).is_none(), "salah tuduh pada: {}", line);
        }
    }

    #[test]
    fn detects_morphological_loop() {
        // Gejala nyata model KERNEL/0.15B: "Saya adalah asisten. Sayu katakan
        // sayasisi sayyarat …" — tidak ada substring panjang yang berulang.
        let mut d = LoopDetector::default();
        let text = "Saya adalah asisten. Sayu katakan sayasisi sayyarat, sayunggodit nilai saya. \
                    Sayo menyatakan sayakata sayurasa sayangat saya. Saye katakan sayasini saya.";
        let hit = d.push(text);
        assert!(hit.is_some(), "loop morfologis tidak terdeteksi: {:?}", d.words);
    }

    #[test]
    fn prose_with_common_prefix_is_not_a_loop() {
        let mut d = LoopDetector::default();
        let text = "Panel Inspect menampilkan transform, material, dan mesh info. \
                    Pengguna dapat memilih objek lalu mengubah skala sumbu X. \
                    Simpan proyek dengan tombol Ekspor, lalu buka kembali dari Cadangan. \
                    Animasi berjalan pada 30 fps dan bisa dijeda kapan saja.";
        assert!(d.push(text).is_none(), "salah tuduh pada prosa normal: {:?}", d.words);
    }

    #[test]
    fn long_run_of_one_char_needs_more_repeats() {
        let mut d = LoopDetector::new(256, 32, 6);
        assert!(d.push("----------").is_none());
        assert!(d.push(&"-".repeat(40)).is_some());
    }

    #[test]
    fn repairs_truncated_object() {
        let r = repair_json("{\"name\": \"scene.create\", \"args\": {\"x\": 1").unwrap();
        assert!(r.starts_with('{') && r.ends_with("}}"), "{}", r);
    }

    #[test]
    fn repairs_fenced_and_rejects_junk() {
        assert!(repair_json("```json\n{\"a\":1}\n```").is_some());
        assert!(repair_json("maaf saya tidak bisa").is_none());
        assert!(repair_json("").is_none());
    }

    #[test]
    fn levels_and_retryability() {
        assert_eq!(FailureKind::Loop.level(), 2);
        assert_eq!(FailureKind::Decode.level(), 3);
        assert!(!FailureKind::Load.retryable());
        assert!(FailureKind::Empty.retryable());
        assert_eq!(FailureKind::from_name("grammar_deadend"), FailureKind::GrammarDeadEnd);
    }

    #[test]
    fn ledger_counts_failure_rate() {
        Ledger::reset();
        Ledger::attempt("m.gguf");
        Ledger::outcome("m.gguf", FailureKind::None);
        Ledger::attempt("m.gguf");
        Ledger::outcome("m.gguf", FailureKind::Loop);
        Ledger::note_loop("m.gguf");
        let j = Ledger::json();
        assert!(j.contains("\"attempts\":2"), "{}", j);
        assert!(j.contains("\"failed\":1"), "{}", j);
        assert!(j.contains("\"failure_rate\":0.500"), "{}", j);
        assert!(j.contains("\"loops\":1"), "{}", j);
    }

    #[test]
    fn error_family_maps_every_kind() {
        assert_eq!(ErrorFamily::of(FailureKind::JsonInvalid), ErrorFamily::Repairable);
        assert_eq!(ErrorFamily::of(FailureKind::Loop), ErrorFamily::Retryable);
        assert_eq!(ErrorFamily::of(FailureKind::Load), ErrorFamily::Fallback);
        assert_eq!(ErrorFamily::of(FailureKind::Cancel), ErrorFamily::Abort);
        assert_eq!(ErrorFamily::of(FailureKind::None), ErrorFamily::None);
    }

    #[test]
    fn ladder_retries_then_falls_back() {
        let l = EscalationLadder::new(2);
        assert_eq!(l.decide(FailureKind::Loop, 0), Action::Retry);
        assert_eq!(l.decide(FailureKind::Loop, 1), Action::Retry);
        assert_eq!(l.decide(FailureKind::Loop, 2), Action::Fallback, "jatah habis → NLU");
        assert_eq!(l.decide(FailureKind::JsonInvalid, 5), Action::Repair, "JSON tetap diperbaiki");
        assert_eq!(l.decide(FailureKind::Cancel, 0), Action::Stop);
        assert_eq!(l.decide(FailureKind::None, 0), Action::Accept);
    }

    #[test]
    fn low_effort_never_retries_but_still_falls_back() {
        let l = EscalationLadder::new(0);
        assert_eq!(l.decide(FailureKind::Loop, 0), Action::Fallback);
        assert_eq!(l.max_level, 1, "level tetap dibatasi walau tanpa retry");
        assert!(l.level_for(FailureKind::Load) <= 1);
    }

    #[test]
    fn retry_penalty_grows_but_is_clamped() {
        let l = EscalationLadder::new(5);
        let p0 = l.repeat_penalty_for_retry(1.12, 0);
        let p1 = l.repeat_penalty_for_retry(1.12, 2);
        let p9 = l.repeat_penalty_for_retry(1.98, 9);
        assert!(p1 > p0);
        assert!(p9 <= 2.0);
    }

    #[test]
    fn confidence_is_conservative_and_bounded() {
        let good = confidence(true, false, false, 1, true);
        let repaired = confidence(true, true, false, 3, true);
        let bad = confidence(false, false, true, 2, false);
        assert!(good > 0.8, "JSON sah + grammar harus tinggi: {}", good);
        assert!(repaired < good, "yang diperbaiki lebih rendah");
        assert!(bad < 0.2, "loop + bukan JSON harus rendah: {}", bad);
        assert!((0.0..=1.0).contains(&bad));
    }

    #[test]
    fn stops_are_merged_without_duplicates() {
        let s = merge_stops(&["</think>".to_string(), "###".to_string(), "  ".to_string()]);
        assert!(s.contains(&"</think>".to_string()));
        assert!(s.contains(&"###".to_string()));
        assert_eq!(s.iter().filter(|x| *x == "</think>").count(), 1);
        assert!(!s.iter().any(|x| x.is_empty()));
    }

    #[test]
    fn think_budget_is_clamped_to_window() {
        assert_eq!(clamp_think_budget(4096, 512, 256), 512);
        assert_eq!(clamp_think_budget(512, 512, 256), 256);
        assert_eq!(clamp_think_budget(0, 512, 256), 0);
        assert!(think_is_sufficient(40, 24));
        assert!(!think_is_sufficient(10, 24));
        assert!(think_is_sufficient(0, 0), "tanpa minimum selalu cukup");
    }

    // ---------------------------------------------------- ensemble & confidence

    #[test]
    fn ensemble_catches_obvious_loop() {
        let mut e = LoopEnsemble::new();
        let mut hit = None;
        for _ in 0..12 {
            if let Some(v) = e.push("saya tidak bisa melakukan itu. ") {
                hit = Some(v);
                break;
            }
        }
        let v = hit.expect("pengulangan identik harus tertangkap");
        assert!(v.strength >= 0.85, "{:?}", v);
    }

    #[test]
    fn ensemble_does_not_break_numbered_lists() {
        let mut e = LoopEnsemble::new();
        let mut fired = false;
        for i in 1..=14 {
            let piece = format!("kotak_{i} posisi x{} y{} warna {}\n", i, i * 2, i);
            if e.push(&piece).is_some() {
                fired = true;
            }
        }
        assert!(!fired, "daftar bernomor sah tidak boleh dianggap loop");
    }

    #[test]
    fn ensemble_ignores_normal_prose() {
        let mut e = LoopEnsemble::new();
        let text = "Buka menu utama, lalu pilih Inspector. Geser slider tinggi sampai \
                    proporsi terasa pas. Setelah itu simpan dokumen dan periksa hasilnya \
                    di viewport sebelum mengekspor ke GLB.";
        assert!(e.push(text).is_none());
    }

    #[test]
    fn ensemble_reports_fired_count() {
        let mut e = LoopEnsemble::new();
        for _ in 0..10 {
            e.push("ulang ulang ulang ulang ulang ulang ");
        }
        let before = e.fired();
        assert!(before >= 1);
        e.reset();
        assert_eq!(e.fired(), before, "reset tidak boleh mengubah statistik kumulatif");
        assert!(e.inner.hit.is_none(), "reset harus membersihkan status deteksi");
    }

    #[test]
    fn confidence_v2_rewards_filled_schema_and_penalises_empty() {
        let good = ConfidenceSignals {
            json_ok: true, schema_fill: 1.0, grammar_on: true,
            stopped_cleanly: true, ..Default::default()
        };
        let weak = ConfidenceSignals {
            json_ok: true, schema_fill: 0.1, ..Default::default()
        };
        assert!(confidence_v2(&good) > confidence_v2(&weak));
        let empty = ConfidenceSignals { empty: true, json_ok: true, ..Default::default() };
        assert_eq!(confidence_v2(&empty), 0.0);
        let looped = ConfidenceSignals { json_ok: true, looped: true, schema_fill: 1.0, ..Default::default() };
        assert!(confidence_v2(&looped) < confidence_v2(&good));
    }

    #[test]
    fn confidence_band_thresholds() {
        assert_eq!(confidence_band(0.20), ConfidenceBand::Ask);
        assert_eq!(confidence_band(0.60), ConfidenceBand::Review);
        assert_eq!(confidence_band(0.90), ConfidenceBand::Auto);
        assert_eq!(confidence_band(0.45), ConfidenceBand::Review);
        assert_eq!(confidence_band(0.44), ConfidenceBand::Ask);
    }
}
