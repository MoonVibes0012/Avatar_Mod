#!/usr/bin/env python3
"""Benchmark 5 tingkat Effort dengan model GGUF nyata (llama-completion).

Yang diukur per tingkat:
  - temperature yang benar-benar dipakai
  - blok pikir (karakter) — model distill R1 menulis <think>…</think>
  - JSON valid? (perintah tool-call harus menghasilkan objek JSON yang bisa
    di-parse, bukan prosa)
  - token/detik generasi (dari stderr llama.cpp)

Keluaran: docs/effort_bench.json

Jujur soal batas: satu prompt, satu model, mesin x86 2 vCPU. Angka ini
membandingkan tingkat satu sama lain, bukan memprediksi ponsel.
"""
import json
import os
import re
import subprocess
import sys

BIN = os.environ.get("VTF_LLAMA_COMPLETION", "/tmp/llama.cpp/build2/bin/llama-completion")
MODEL = os.environ.get("VTF_BENCH_MODEL", "/tmp/models/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf")
OUT = os.environ.get("VTF_BENCH_OUT", "docs/effort_bench.json")

# Sama dengan tabel di app/src/main/assets/js/ai/effort_engine.js
# (key, label, temperature, max_tokens, retry, gbnf)
# `gbnf` mengikuti preset `effort_engine.js`: hanya Sangat Tinggi & Ultra yang
# memaksa grammar. Itu membuat perbandingan ini sekaligus uji terhadap tabel UI.
LEVELS = [
    ("low", "Rendah", 0.7, 192, 0, False),
    ("medium", "Menengah", 0.5, 256, 1, False),
    ("high", "Tinggi", 0.35, 320, 2, False),
    ("veryhigh", "Sangat Tinggi", 0.2, 384, 3, True),
    ("ultra", "Ultra", 0.1, 448, 5, True),
]

GBNF = r"""
root ::= "{" ws "\"tool\"" ws ":" ws tool ws "," ws "\"args\"" ws ":" ws args ws "}"
tool ::= "\"add_box\"" | "\"add_sphere\"" | "\"set_expression\""
args ::= "{" ws "\"color\"" ws ":" ws str ws "," ws "\"size\"" ws ":" ws num ws "}"
str ::= "\"" [a-zA-Z]+ "\""
num ::= [0-9] ("." [0-9]+)?
ws ::= [ \t\n]*
"""

SYSTEM = (
    "Kamu asisten scene 3D. Jawab HANYA dengan satu objek JSON, tanpa prosa, "
    "dengan bentuk {\"tool\":\"<nama>\",\"args\":{...}}. Tool yang tersedia: "
    "add_box(args: color, size), add_sphere(args: color, radius), set_expression(args: name)."
)
USER = "Tambahkan kotak berwarna merah dengan ukuran 1.5, lalu balas JSON-nya."


def chatml(system, user):
    return (
        f"<|im_start|>system\n{system}<|im_end|>\n"
        f"<|im_start|>user\n{user}<|im_end|>\n"
        f"<|im_start|>assistant\n"
    )


def run(temp, n_predict, grammar=False):
    """Mode percakapan: template chat dari GGUF benar-benar diterapkan.

    `-p` mentah (tanpa template) membuat model melanjutkan teks prompt dan
    mengulang kalimat pengguna — sudah dicoba dan hasilnya sampah, jadi bukan
    pilihan. `-cnv` + stdin adalah jalur yang sama dengan aplikasi.
    """
    cmd = [
        BIN, "-m", MODEL, "-cnv", "-sys", SYSTEM,
        "-n", str(n_predict), "-t", "2", "--temp", str(temp),
        "--top-p", "0.9", "--no-warmup",
    ]
    gpath = "/tmp/vtf_tool.gbnf"
    if grammar:
        with open(gpath, "w", encoding="utf-8") as f:
            f.write(GBNF)
        cmd += ["--grammar-file", gpath]
    p = subprocess.run(cmd, input=USER + "\n", capture_output=True, text=True, timeout=900)
    text = p.stdout
    # Buang gema system prompt (berisi contoh JSON) lebih dulu, baru gema
    # baris percakapan "> ..." dan penanda EOF.
    text = text.replace(SYSTEM, "")
    lines = [ln for ln in text.splitlines() if not ln.startswith("> ") and "EOF by user" not in ln]
    text = "\n".join(lines)
    if "<|im_start|>assistant" in text:
        text = text.split("<|im_start|>assistant", 1)[1]
    # llama-completion mencetak system + prompt sebelum jawaban. Buang gema itu:
    # tanpa ini, JSON contoh di dalam system prompt ikut terbaca sebagai output
    # (itulah sebabnya semua baris terbaca "tidak valid" pada percobaan pertama).
    text = text.replace("<|im_end|>", "")
    ev = re.search(r"eval time =\s+([\d.]+) ms /\s+(\d+) runs.*?([\d.]+) tokens per second", p.stderr)
    tps = float(ev.group(3)) if ev else None
    return text.strip(), tps


def think_chars(text):
    blocks = re.findall(r"<think>(.*?)</think>", text, re.S)
    return sum(len(b.strip()) for b in blocks)


def extract_json(text):
    """Ambil objek JSON pertama yang seimbang kurungnya (sadar string)."""
    start = text.find("{")
    if start < 0:
        return None
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        c = text[i]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[start:i + 1]
    return None


def main():
    if not os.path.exists(BIN):
        sys.exit(f"biner tidak ada: {BIN}")
    if not os.path.exists(MODEL):
        sys.exit(f"model tidak ada: {MODEL}")

    def one(temp, n, grammar):
        text, tps = run(temp, n, grammar)
        raw = extract_json(text)
        ok = False
        parsed = None
        if raw:
            try:
                parsed = json.loads(raw)
                ok = isinstance(parsed, dict) and "tool" in parsed
            except Exception:
                ok = False
        return {
            "json_valid": ok,
            "tool": (parsed or {}).get("tool") if isinstance(parsed, dict) else None,
            "think_chars": think_chars(text),
            "gen_tps": tps,
            "chars": len(text),
            "sample": text.strip().replace("\n", " ")[:160],
        }

    rows = []
    for key, label, temp, n, retry, gbnf in LEVELS:
        preset = one(temp, n, gbnf)
        baseline = one(temp, n, False)
        rows.append({
            "level": key,
            "label": label,
            "temperature": temp,
            "max_tokens": n,
            "retry": retry,
            "gbnf": gbnf,
            "json_valid": preset["json_valid"],
            "tool": preset["tool"],
            "think_chars": preset["think_chars"],
            "gen_tps": preset["gen_tps"],
            "chars": preset["chars"],
            "without_grammar": {
                "json_valid": baseline["json_valid"],
                "think_chars": baseline["think_chars"],
                "sample": baseline["sample"],
            },
            "sample": preset["sample"],
        })
        print(f"{key:9s} temp={temp:<4} gbnf={str(gbnf):5s} json={str(preset['json_valid']):5s} "
              f"tanpa_gbnf={str(baseline['json_valid']):5s} think={preset['think_chars']:4d}")

    doc = {
        "model": os.path.basename(MODEL),
        "machine": "x86_64 2 vCPU (sesi), bukan ponsel",
        "prompt": USER,
        "levels": rows,
        "note": ("Satu prompt tool-call, model distill R1 1.5B. Kualitas diukur dari JSON valid. "
                 "Kolom without_grammar menunjukkan mengapa Sangat Tinggi/Ultra menyalakan GBNF."),
        "correlation": {
            "json_valid_with_gbnf": sum(1 for r in rows if r["json_valid"]),
            "json_valid_without_gbnf": sum(1 for r in rows if r["without_grammar"]["json_valid"]),
            "think_chars_by_level": [r["think_chars"] for r in rows],
            "note": ("Pada model 1.5B ini blok pikir menghabiskan seluruh anggaran token "
                     "sebelum JSON sempat ditulis; grammar memotong jalan itu."),
        },
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=1, ensure_ascii=False)
    print("→", OUT)


if __name__ == "__main__":
    main()
