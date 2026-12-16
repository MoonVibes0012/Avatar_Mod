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
    pub fn push(&mut self, text: &str) -> Option<(usize, usize)> {
        if self.hit.is_some() {
            return self.hit;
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
                return self.hit;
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
                return self.hit;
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
                return self.hit;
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
                return self.hit;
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
}
