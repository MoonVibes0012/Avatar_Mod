#!/usr/bin/env python3
"""Pembedahan GGUF tanpa menulis balik ke berkas model.

Dipakai untuk FASE 2 (mengisi 7 berkas inti: context/grammar/hardening/
metrics/sampling/session/streaming) dan FASE 3 (memilih model uji < 2B).

Keluaran:
  docs/model_dissect_<slug>.json   — metadata + tensor, mesin-baca
  docs/model_dissect_<slug>.md     — ringkasan manusia

Aturan keras: berkas model dibuka read-only. Tidak ada satu byte pun ditulis
ke .gguf.
"""
import argparse
import hashlib
import json
import os
import sys
from collections import Counter, defaultdict

try:
    import gguf
except ImportError:
    sys.exit("butuh paket gguf: pip install gguf")

# Nama tipe tensor → byte per blok (untuk hitung ukuran per layer).
BLOCK = {
    "F32": (1, 4), "F16": (1, 2), "BF16": (1, 2),
    "Q4_0": (32, 18), "Q4_1": (32, 20),
    "Q5_0": (32, 22), "Q5_1": (32, 24),
    "Q8_0": (32, 34), "Q8_1": (32, 36),
    "Q2_K": (256, 84), "Q3_K": (256, 110), "Q4_K": (256, 144),
    "Q5_K": (256, 176), "Q6_K": (256, 210),
    "IQ1_S": (256, 50), "IQ1_M": (256, 56),
    "IQ2_XXS": (256, 66), "IQ2_XS": (256, 74), "IQ2_S": (256, 82), "IQ2_M": (256, 96),
    "IQ3_XXS": (256, 98), "IQ3_XS": (256, 110), "IQ3_S": (256, 110), "IQ3_M": (256, 122),
    "IQ4_XS": (256, 136), "IQ4_NL": (32, 18),
}


def tensor_bytes(t):
    """Ukuran satu tensor dari tipe + jumlah elemen."""
    name = str(t.tensor_type.name).upper()
    n = 1
    for d in t.shape:
        n *= int(d)
    if name in BLOCK:
        blk, size = BLOCK[name]
        return (n + blk - 1) // blk * size
    # IQuant varian baru: pakai ukuran blok 256 dengan perkiraan konservatif.
    for key, (blk, size) in BLOCK.items():
        if name.startswith(key):
            return (n + blk - 1) // blk * size
    return n * 2


def meta_value(v):
    """Ubah nilai metadata gguf menjadi tipe JSON-aman + ringkas bila panjang."""
    if isinstance(v, (str, int, float, bool)):
        if isinstance(v, str) and len(v) > 400:
            return v[:400] + f"... ({len(v)} karakter)"
        return v
    if isinstance(v, (list, tuple)):
        if len(v) > 12:
            head = [meta_value(x) for x in v[:6]]
            return {"count": len(v), "head": head}
        return [meta_value(x) for x in v]
    try:
        import numpy as np
        if isinstance(v, np.ndarray):
            return {"array": list(v.shape), "count": int(v.size)}
        if isinstance(v, np.generic):
            return v.item()
    except Exception:
        pass
    return str(type(v).__name__)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("model")
    ap.add_argument("--slug", default=None)
    ap.add_argument("--outdir", default="docs")
    ap.add_argument("--repo", default="")
    ap.add_argument("--revision", default="")
    args = ap.parse_args()

    path = args.model
    size = os.path.getsize(path)
    slug = args.slug or os.path.splitext(os.path.basename(path))[0].lower().replace(".", "_")

    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(8 << 20)
            if not chunk:
                break
            h.update(chunk)
    digest = h.hexdigest()

    with open(path, "rb") as f:
        magic = f.read(4)
    if magic != b"GGUF":
        sys.exit(f"bukan GGUF (magic={magic!r})")

    reader = gguf.GGUFReader(path, "r")
    md = {}
    for key, field in reader.fields.items():
        try:
            v = field.contents()
        except Exception:
            v = None
        md[key] = meta_value(v)

    types = Counter()
    per_layer_bytes = defaultdict(int)
    per_layer_count = defaultdict(int)
    total_bytes = 0
    layers = set()
    tensors = []
    for t in reader.tensors:
        name = str(t.name)
        tname = str(t.tensor_type.name).upper()
        b = tensor_bytes(t)
        types[tname] += 1
        total_bytes += b
        parts = name.split(".")
        layer = None
        for p in parts:
            if p.isdigit():
                layer = int(p)
                break
        if layer is not None:
            layers.add(layer)
            per_layer_bytes[layer] += b
            per_layer_count[layer] += 1
        tensors.append({"name": name, "type": tname, "shape": [int(x) for x in t.shape], "bytes": b})

    arch = str(md.get("general.architecture", ""))
    n_layer = int(md.get(f"{arch}.block_count", 0) or 0)
    n_embd = int(md.get(f"{arch}.embedding_length", 0) or 0)
    n_head = int(md.get(f"{arch}.attention.head_count", 0) or 0)
    n_kv = int(md.get(f"{arch}.attention.head_count_kv", 0) or 0) or n_head
    n_ctx = int(md.get(f"{arch}.context_length", 0) or 0)
    n_vocab = int(md.get("tokenizer.ggml.tokens", {}).get("count", 0)) if isinstance(md.get("tokenizer.ggml.tokens"), dict) else int(md.get(f"{arch}.vocab_size", 0) or 0)
    head_dim = int(n_embd / n_head) if n_head else 0
    template = md.get("tokenizer.chat_template", "")
    has_template = bool(template)

    # Byte per layer, dipakai memilih layer mana yang layak dinaikkan presisinya
    # (mixed quant): embedding & layer awal/akhir paling berpengaruh.
    layer_rows = []
    for i in sorted(per_layer_bytes):
        layer_rows.append({
            "layer": i,
            "bytes": per_layer_bytes[i],
            "mb": round(per_layer_bytes[i] / 1048576, 2),
            "tensors": per_layer_count[i],
        })

    # Rencana mixed quant: naikkan 2 layer awal + 2 layer akhir ke Q6_K,
    # sisanya tetap. Perkiraan tambahan byte dihitung kasar dari rasio
    # 210/144 (Q6_K vs Q4_K).
    mixed_gain = 0
    if layer_rows and types.get("Q4_K"):
        picks = sorted({r["layer"] for r in layer_rows[:2]} | {r["layer"] for r in layer_rows[-2:]})
        mixed_gain = sum(per_layer_bytes[p] for p in picks) * (210 / 144 - 1)

    out = {
        "file": os.path.basename(path),
        "path_note": "berkas model tidak disertakan di repo",
        "bytes": size,
        "gb": round(size / (1 << 30), 3),
        "sha256": digest,
        "magic": "GGUF",
        "gguf_version": int(reader.fields["GGUF.version"].contents()) if "GGUF.version" in reader.fields else None,
        "repo": args.repo,
        "revision": args.revision,
        "arch": arch,
        "name": md.get("general.name", ""),
        "file_type": md.get("general.file_type"),
        "size_label": md.get("general.size_label", ""),
        "n_layer": n_layer,
        "n_embd": n_embd,
        "n_head": n_head,
        "n_head_kv": n_kv,
        "head_dim": head_dim,
        "n_ctx_train": n_ctx,
        "n_vocab": n_vocab,
        "params": sum(int(__import__("math").prod(t["shape"])) for t in tensors),
        "tensor_count": len(tensors),
        "tensor_types": dict(types),
        "tensor_bytes": total_bytes,
        "tensor_mb": round(total_bytes / 1048576, 2),
        "has_chat_template": has_template,
        "chat_template_head": (template[:600] if isinstance(template, str) else ""),
        "stop_tokens": {
            "eos": md.get("tokenizer.ggml.eos_token_id"),
            "bos": md.get("tokenizer.ggml.bos_token_id"),
            "eot": md.get("tokenizer.ggml.eot_token_id"),
            "padding": md.get("tokenizer.ggml.padding_token_id"),
        },
        "rope": {
            "freq_base": md.get(f"{arch}.rope.freq_base"),
            "scaling": md.get(f"{arch}.rope.scaling.type"),
        },
        "kv_cache_f16_mb_per_1k": round(2 * n_layer * n_kv * head_dim * 2 * 1024 / 1048576, 2),
        "kv_cache_q8_mb_per_1k": round(2 * n_layer * n_kv * head_dim * 1.06 * 1024 / 1048576, 2),
        "layers": layer_rows,
        "tensors_sample": tensors[:24],
        "mixed_quant_plan": {
            "base_type": "Q4_K",
            "promote_layers": [r["layer"] for r in (layer_rows[:2] + layer_rows[-2:])] if layer_rows else [],
            "extra_mb": round(mixed_gain / 1048576, 2),
            "note": "Q6_K untuk 2 layer awal & 2 layer akhir; sisanya Q4_K",
        },
        "metadata": {k: v for k, v in md.items() if not k.startswith("tokenizer.ggml.model") or True},
    }
    if isinstance(md.get("tokenizer.ggml.tokens"), dict):
        out["metadata"]["tokenizer.ggml.tokens"] = md["tokenizer.ggml.tokens"]

    os.makedirs(args.outdir, exist_ok=True)
    jpath = os.path.join(args.outdir, f"model_dissect_{slug}.json")
    with open(jpath, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=1, ensure_ascii=False)

    top = sorted(types.items(), key=lambda kv: -kv[1])[:8]
    md_lines = [
        f"# Pembedahan GGUF — {os.path.basename(path)}",
        "",
        f"- SHA-256: `{digest}`",
        f"- Ukuran: {out['gb']} GB ({size} byte)",
        f"- Repo: {args.repo or '(lokal)'} @ {args.revision or '-'}",
        f"- Arsitektur: **{arch}** · {n_layer} layer · n_embd {n_embd} · head {n_head} (KV {n_kv}) · head_dim {head_dim}",
        f"- Konteks latih: {n_ctx} · vocab: {n_vocab} · tensor: {len(tensors)}",
        f"- Label: {out['size_label'] or '-'} · file_type {out['file_type']}",
        f"- Chat template: {'ada' if has_template else 'TIDAK ADA'}",
        f"- Stop/eos: eos={out['stop_tokens']['eos']} bos={out['stop_tokens']['bos']} eot={out['stop_tokens']['eot']}",
        f"- KV cache per 1k token: F16 {out['kv_cache_f16_mb_per_1k']} MB · Q8_0 {out['kv_cache_q8_mb_per_1k']} MB",
        "",
        "## Sebaran tipe tensor",
        "",
        "| Tipe | Jumlah |",
        "|---|---|",
    ]
    for k, v in top:
        md_lines.append(f"| {k} | {v} |")
    md_lines += [
        "",
        "## Layer terberat",
        "",
        "| Layer | MB | Tensor |",
        "|---|---|---|",
    ]
    for r in sorted(layer_rows, key=lambda x: -x["mb"])[:8]:
        md_lines.append(f"| {r['layer']} | {r['mb']} | {r['tensors']} |")
    md_lines += [
        "",
        "## Implikasi untuk 7 berkas inti",
        "",
        f"- `context.rs`: n_ctx_train {n_ctx}; saran konteks runtime ≤ 4096 di HP 3 GB. "
        f"KV Q8_0 menghemat ±{(1 - out['kv_cache_q8_mb_per_1k'] / max(out['kv_cache_f16_mb_per_1k'], 1e-9)) * 100:.0f}% vs F16.",
        f"- `grammar.rs`: template {'Qwen (ChatML + <|im_end|>)' if has_template else 'tidak ada → fallback ChatML'}.",
        "- `streaming.rs`: model distill R1 menulis `<think>…</think>`; splitter multi-blok wajib.",
        "- `metrics.rs`: baseline pp/tg diukur dengan llama-bench, lihat `docs/llama_bench_*.json`.",
        "",
        "## Rencana mixed quant",
        "",
        f"Naikkan layer {out['mixed_quant_plan']['promote_layers']} ke Q6_K "
        f"(+{out['mixed_quant_plan']['extra_mb']} MB). Layer pertama & terakhir paling "
        "berpengaruh pada kualitas keluaran per byte tambahan.",
    ]
    mpath = os.path.join(args.outdir, f"model_dissect_{slug}.md")
    with open(mpath, "w", encoding="utf-8") as f:
        f.write("\n".join(md_lines) + "\n")

    print(json.dumps({
        "json": jpath, "md": mpath, "sha256": digest, "gb": out["gb"],
        "arch": arch, "layers": n_layer, "tensors": len(tensors),
        "types": dict(types), "template": has_template,
        "kv_q8_per_1k_mb": out["kv_cache_q8_mb_per_1k"],
    }, indent=1))


if __name__ == "__main__":
    main()
