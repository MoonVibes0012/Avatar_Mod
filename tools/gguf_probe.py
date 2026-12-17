#!/usr/bin/env python3
"""gguf_probe — pembaca header GGUF tanpa dependensi (untuk pembedahan model).

Membaca metadata + tabel tensor (bukan bobot) dari berkas .gguf v1–v3, lalu
melaporkan: arsitektur, file_type, jumlah tensor, total byte, tipe quant per
tensor, tensor terbesar, dan rollup per layer. Cukup untuk menjawab "apakah
model ini mixed-quant / selective quant" tanpa mengimpor pustaka pihak ketiga.

    python3 tools/gguf_probe.py MODEL.gguf --json docs/model_dissect_x.json
    python3 tools/gguf_probe.py MODEL.gguf --markdown docs/model_dissect_x.md
"""
import argparse
import json
import struct
import sys
from collections import Counter, defaultdict

# Tipe tensor GGUF -> (nama, jumlah elemen per blok, byte per blok)
GGML_TYPES = {
    0: ("F32", 1, 4), 1: ("F16", 1, 2), 2: ("Q4_0", 32, 18), 3: ("Q4_1", 32, 20),
    6: ("Q5_0", 32, 22), 7: ("Q5_1", 32, 24), 8: ("Q8_0", 32, 34), 9: ("Q8_1", 32, 36),
    10: ("Q2_K", 256, 84), 11: ("Q3_K", 256, 110), 12: ("Q4_K", 256, 144),
    13: ("Q5_K", 256, 176), 14: ("Q6_K", 256, 210), 15: ("Q8_K", 256, 292),
    16: ("IQ2_XXS", 256, 66), 17: ("IQ2_XS", 256, 74), 18: ("IQ3_XXS", 256, 98),
    19: ("IQ1_S", 256, 50), 20: ("IQ4_NL", 32, 18), 21: ("IQ3_S", 256, 110),
    22: ("IQ2_S", 256, 82), 23: ("IQ4_XS", 256, 136), 24: ("I8", 1, 1),
    25: ("I16", 1, 2), 26: ("I32", 1, 4), 27: ("I64", 1, 8), 28: ("F64", 1, 8),
    29: ("IQ1_M", 256, 56), 30: ("BF16", 1, 2), 34: ("TQ1_0", 256, 54),
    35: ("TQ2_0", 256, 66), 39: ("MXFP4", 32, 17),
}

SCALARS = {0: "B", 1: "b", 2: "H", 3: "h", 4: "I", 5: "i", 6: "f", 7: "?", 10: "Q", 11: "q", 12: "d"}


class Reader:
    def __init__(self, f):
        self.f = f

    def raw(self, n):
        b = self.f.read(n)
        if len(b) != n:
            raise EOFError("berkas terpotong")
        return b

    def u32(self):
        return struct.unpack("<I", self.raw(4))[0]

    def u64(self):
        return struct.unpack("<Q", self.raw(8))[0]

    def i32(self):
        return struct.unpack("<i", self.raw(4))[0]

    def string(self):
        n = self.u64()
        return self.raw(n).decode("utf-8", "replace")

    def value(self, t):
        if t in SCALARS:
            fmt, size = SCALARS[t], struct.calcsize(SCALARS[t])
            return struct.unpack("<" + fmt, self.raw(size))[0]
        if t == 8:
            return self.string()
        if t == 9:  # array
            et = self.u32()
            n = self.u64()
            if n > 10_000_000:
                raise ValueError("array terlalu besar (%d)" % n)
            return [self.value(et) for _ in range(n)]
        raise ValueError("tipe metadata tidak dikenal: %d" % t)


def probe(path):
    with open(path, "rb") as f:
        size = f.seek(0, 2)
        f.seek(0)
        r = Reader(f)
        magic = r.raw(4)
        if magic != b"GGUF":
            raise SystemExit("bukan GGUF (magic %r)" % magic)
        version = r.u32()
        n_tensors = r.u64()
        n_kv = r.u64()
        meta = {}
        for _ in range(n_kv):
            key = r.string()
            t = r.u32()
            try:
                meta[key] = r.value(t)
            except Exception as e:  # metadata rusak tidak boleh menggagalkan audit
                meta[key] = "<error: %s>" % e
        tensors = []
        for _ in range(n_tensors):
            name = r.string()
            n_dims = r.u32()
            dims = [r.u64() for _ in range(n_dims)]
            tt = r.u32()
            off = r.u64()
            elems = 1
            for d in dims:
                elems *= d
            tname, blk, bpb = GGML_TYPES.get(tt, ("T%d" % tt, 0, 0))
            nbytes = (elems // blk) * bpb if blk else 0
            tensors.append({
                "name": name, "dims": dims, "elements": elems, "type": tname,
                "type_id": tt, "bytes": nbytes, "offset": off,
            })
        data_start = f.tell()

    tensors.sort(key=lambda t: -t["bytes"])
    total_meta_bytes = sum(t["bytes"] for t in tensors)

    layers = defaultdict(lambda: {"bytes": 0, "tensors": 0, "types": Counter()})
    for t in tensors:
        m = t["name"]
        blk = m.rsplit(".", 1)[0] if "." in m else m
        layers[blk]["bytes"] += t["bytes"]
        layers[blk]["tensors"] += 1
        layers[blk]["types"][t["type"]] += 1

    type_totals = Counter()
    for t in tensors:
        type_totals[t["type"]] += t["bytes"]

    # Kunci metadata yang biasanya dipakai budget/profiler/chat template.
    # Array tokenizer besar (tokens/merges/scores) TIDAK ikut: 248 ribu string
    # membuat laporan 20 MB dan tidak dipakai untuk audit skema quant.
    HEAVY = ("tokenizer.ggml.tokens", "tokenizer.ggml.merges", "tokenizer.ggml.token_type",
             "tokenizer.ggml.scores", "tokenizer.ggml.offsets")
    interesting = [k for k in meta if k not in HEAVY and (
        k.startswith(("general.", "tokenizer.")) or
        k.endswith((".context_length", ".embedding_length", ".block_count",
                    ".attention.head_count", ".attention.head_count_kv", ".rope.freq_base")))]

    return {
        "file": path,
        "file_bytes": size,
        "version": version,
        "tensor_count": n_tensors,
        "kv_count": n_kv,
        "data_start": data_start,
        "tensor_bytes": total_meta_bytes,
        "tensor_bytes_gib": round(total_meta_bytes / 2**30, 3),
        "architecture": meta.get("general.architecture"),
        "name": meta.get("general.name"),
        "file_type": meta.get("general.file_type"),
        "size_label": meta.get("general.size_label"),
        "quantization_version": meta.get("general.quantization_version"),
        "tokenizer_model": meta.get("tokenizer.ggml.model"),
        "chat_template": meta.get("tokenizer.chat_template", ""),
        "vocab_size": len(meta.get("tokenizer.ggml.tokens", []) or []),
        "billions": round(sum(t["elements"] for t in tensors) / 1e9, 3),
        "type_bytes": dict(type_totals.most_common()),
        "top_tensors": [{k: t[k] for k in ("name", "dims", "type", "bytes")} for t in tensors[:12]],
        "layers": {k: {"bytes": v["bytes"], "tensors": v["tensors"],
                       "types": dict(v["types"])} for k, v in
                   sorted(layers.items(), key=lambda kv: -kv[1]["bytes"])},
        "metadata": {k: meta[k] for k in interesting},
        "metadata_all_keys": sorted(meta.keys()),
    }


def layer_quant_map(info):
    """Ringkas tipe quant per blok layer (blk.N.*) untuk deteksi mixed-quant."""
    per_blk = {}
    for name, v in info["layers"].items():
        if name.startswith("blk."):
            n = name.split(".")[1]
            d = per_blk.setdefault(n, Counter())
            for t, b in v["types"].items():
                d[t] += b
    return {k: dict(v) for k, v in sorted(per_blk.items(), key=lambda kv: int(kv[0]))}


def to_markdown(info):
    m = info["metadata"]
    lines = []
    lines.append("# Pembedahan model — %s" % (info["name"] or info["file"]))
    lines.append("")
    lines.append("| Field | Nilai |")
    lines.append("|---|---|")
    lines.append("| Berkas | `%s` |" % info["file"])
    lines.append("| Ukuran | %d B (%.2f GiB) |" % (info["file_bytes"], info["file_bytes"] / 2**30))
    lines.append("| GGUF versi | %d |" % info["version"])
    lines.append("| Arsitektur | `%s` |" % info["architecture"])
    lines.append("| `general.file_type` | %s |" % info["file_type"])
    lines.append("| `general.size_label` | %s |" % info["size_label"])
    lines.append("| Jumlah tensor | %d |" % info["tensor_count"])
    lines.append("| Total byte tensor | %.3f GiB |" % info["tensor_bytes_gib"])
    lines.append("| Parameter (dari dimensi) | %.2f B |" % info["billions"])
    lines.append("| Vocab | %d |" % info["vocab_size"])
    lines.append("| n_ctx metadata | %s |" % m.get("%s.context_length" % info["architecture"], "?"))
    lines.append("| n_embd | %s |" % m.get("%s.embedding_length" % info["architecture"], "?"))
    lines.append("| n_layer | %s |" % m.get("%s.block_count" % info["architecture"], "?"))
    lines.append("")
    lines.append("## Sebaran byte per tipe quant")
    lines.append("")
    lines.append("| Tipe | Byte | %dari total |")
    lines.append("|---|---|---|")
    for t, b in info["type_bytes"].items():
        lines.append("| %s | %.1f MiB | %.1f%% |" % (t, b / 2**20, 100.0 * b / max(1, info["tensor_bytes"])))
    lines.append("")
    lines.append("## 12 tensor terbesar")
    lines.append("")
    lines.append("| Tensor | Dimensi | Tipe | Ukuran |")
    lines.append("|---|---|---|---|")
    for t in info["top_tensors"]:
        lines.append("| `%s` | %s | %s | %.1f MiB |" %
                     (t["name"], "×".join(str(d) for d in t["dims"]), t["type"], t["bytes"] / 2**20))
    lines.append("")
    lm = layer_quant_map(info)
    uniq = Counter(json.dumps(v, sort_keys=True) for v in lm.values())
    lines.append("## Skema quant per layer")
    lines.append("")
    if len(uniq) == 1 and lm:
        lines.append("Seragam: setiap layer memakai campuran yang sama — %s." % list(lm.values())[0])
    else:
        lines.append("**Tidak seragam** — %d pola berbeda pada %d layer." % (len(uniq), len(lm)))
        for pat, n in uniq.most_common(6):
            lines.append("- %s × %d layer" % (pat, n))
    lines.append("")
    lines.append("## Chat template")
    lines.append("")
    ct = info.get("chat_template") or ""
    lines.append("Panjang: %d karakter. %s" % (
        len(ct),
        "Menyebut `<think>` / thinking." if ("think" in ct.lower()) else "Tidak menyebut thinking."))
    lines.append("")
    lines.append("```jinja")
    lines.append(ct[:1800] + ("\n… (dipotong)" if len(ct) > 1800 else ""))
    lines.append("```")
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("model")
    ap.add_argument("--json")
    ap.add_argument("--markdown")
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()
    info = probe(a.model)
    info["layer_quant_map"] = layer_quant_map(info)
    if a.json:
        with open(a.json, "w") as f:
            json.dump(info, f, indent=2)
    if a.markdown:
        with open(a.markdown, "w") as f:
            f.write(to_markdown(info))
    if not a.quiet:
        print(json.dumps({k: info[k] for k in (
            "architecture", "file_type", "size_label", "tensor_count",
            "tensor_bytes_gib", "billions", "vocab_size", "type_bytes")}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
