#!/usr/bin/env bash
# =============================================================================
# tools/collect_thinking_corpus.sh — kumpulkan trace <think> dari model GGUF
# =============================================================================
# Dipakai FASE 6A (Force Distill DeepSeek). Menjalankan prompt probe lewat
# llama-completion (host build llama.cpp) dan menyimpan JSONL:
#   {prompt, think_trace, answer, tool_calls, lang}
#
# Contoh:
#   VTF_LLAMA_COMPLETION=/tmp/llama-host/bin/llama-completion \
#   VTF_MODEL=/tmp/models/model.gguf tools/collect_thinking_corpus.sh 6
# =============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLI="${VTF_LLAMA_COMPLETION:-}"
MODEL="${VTF_MODEL:-}"
OUT="${VTF_CORPUS_DIR:-/tmp/thinking_corpus}"
LIMIT="${1:-10}"
TOKENS="${VTF_N_PREDICT:-96}"

[ -n "$CLI" ] && [ -x "$CLI" ] || { echo "✗ VTF_LLAMA_COMPLETION tidak valid"; exit 1; }
[ -n "$MODEL" ] && [ -f "$MODEL" ] || { echo "✗ VTF_MODEL tidak valid"; exit 1; }

mkdir -p "$OUT"
cd "$OUT"

SYS_ID='Kamu VTuber Forge. Balas dengan satu JSON tool call: {"calls":[{"name":"...","args":{...}}]}. Jangan tambah teks lain setelah JSON.'
SYS_EN='You are VTuber Forge. Reply with exactly one JSON tool call: {"calls":[{"name":"...","args":{...}}]}. No text after the JSON.'

PROMPTS=(
  "id|Buat 3 box biru di depan kamera."
  "id|Gerakkan lengan kanan ke atas 45 derajat."
  "id|Atur pose idle yang santai untuk avatar."
  "id|Buat animasi jalan di tempat."
  "id|Warnai bola jadi merah lalu perbesar 1.5 kali."
  "en|Make the avatar blink slowly and smile."
  "en|Add two spheres and set their gloss to 0.2."
  "id|Ekspresi senang, lalu kembalikan ke netral."
  "en|Which objects are in the scene right now?"
  "id|Kalau model tidak bisa memuat gambar, apa yang harus dilakukan?"
  "en|Explain step by step how you would rig a simple arm swing."
  "id|Buat animasi melompat kecil, jelaskan langkahnya dulu."
)

n=0
for item in "${PROMPTS[@]}"; do
  [ "$n" -ge "$LIMIT" ] && break
  lang="${item%%|*}"
  prompt="${item#*|}"
  if [ "$lang" = "en" ]; then SYS="$SYS_EN"; else SYS="$SYS_ID"; fi

  raw="$("$CLI" -m "$MODEL" -sys "$SYS" -p "$prompt" -n "$TOKENS" \
        --temp 0.6 -no-cnv --no-warmup -t 2 2>/dev/null)"

  # buang baris log llama (timestamp + level) dan echo prompt
  clean="$(printf '%s\n' "$raw" | grep -vE '^[0-9]+\.[0-9]+\.[0-9]+ [IWE] ' | sed "1,/^$prompt\$/d" | sed '1{/^$/d}')"

  python3 - "$prompt" "$lang" "$clean" >> "corpus-$LIMIT.jsonl" <<'PY'
import json, re, sys
prompt, lang, text = sys.argv[1], sys.argv[2], sys.argv[3]
m = re.search(r'<think>(.*?)</think>', text, re.S)
think = m.group(1).strip() if m else ''
rest = re.sub(r'<think>.*?</think>', '', text, flags=re.S).strip()
calls = re.findall(r'\{[^{}]*"name"\s*:\s*"[^"]+"[^{}]*\}', rest)
print(json.dumps({
    "prompt": prompt, "lang": lang,
    "think_trace": think, "answer": rest[:1200],
    "tool_calls": calls[:3] or None,
}, ensure_ascii=False))
PY
  n=$((n+1))
  printf '· %d/%d %s\n' "$n" "$LIMIT" "$prompt"
done
echo "✓ $n trace → $OUT/corpus-$LIMIT.jsonl"
