# Pembedahan model — Qwen3.5 9B DS9 USS Defiant NM

| Field | Nilai |
|---|---|
| Berkas | `/home/user/models/qwen35-9b-shrunk-outq6k.gguf` |
| Ukuran | 3742559520 B (3.49 GiB) |
| GGUF versi | 3 |
| Arsitektur | `qwen35` |
| `general.file_type` | 29 |
| `general.size_label` | 9B |
| Jumlah tensor | 427 |
| Total byte tensor | 3.475 GiB |
| Parameter (dari dimensi) | 8.95 B |
| Vocab | 248320 |
| n_ctx metadata | 262144 |
| n_embd | 4096 |
| n_layer | 32 |

## Sebaran byte per tipe quant

| Tipe | Byte | %dari total |
|---|---|---|
| IQ2_S | 1754.7 MiB | 49.3% |
| Q6_K | 795.7 MiB | 22.4% |
| IQ3_S | 554.3 MiB | 15.6% |
| Q4_K | 450.0 MiB | 12.6% |
| F32 | 4.0 MiB | 0.1% |

## 12 tensor terbesar

| Tensor | Dimensi | Tipe | Ukuran |
|---|---|---|---|
| `output.weight` | 4096×248320 | Q6_K | 795.7 MiB |
| `token_embd.weight` | 4096×248320 | IQ3_S | 416.8 MiB |
| `blk.0.ffn_down.weight` | 12288×4096 | IQ3_S | 20.6 MiB |
| `blk.1.ffn_down.weight` | 12288×4096 | IQ3_S | 20.6 MiB |
| `blk.2.ffn_down.weight` | 12288×4096 | IQ3_S | 20.6 MiB |
| `blk.3.ffn_down.weight` | 12288×4096 | IQ3_S | 20.6 MiB |
| `blk.0.attn_qkv.weight` | 4096×8192 | Q4_K | 18.0 MiB |
| `blk.1.attn_qkv.weight` | 4096×8192 | Q4_K | 18.0 MiB |
| `blk.2.attn_qkv.weight` | 4096×8192 | Q4_K | 18.0 MiB |
| `blk.4.attn_qkv.weight` | 4096×8192 | Q4_K | 18.0 MiB |
| `blk.5.attn_qkv.weight` | 4096×8192 | Q4_K | 18.0 MiB |
| `blk.6.attn_qkv.weight` | 4096×8192 | Q4_K | 18.0 MiB |

## Skema quant per layer

**Tidak seragam** — 4 pola berbeda pada 32 layer.
- {"F32": 6, "IQ2_S": 7, "Q4_K": 1} × 21 layer
- {"F32": 4, "IQ2_S": 5, "IQ3_S": 1, "Q4_K": 1} × 7 layer
- {"F32": 6, "IQ2_S": 6, "IQ3_S": 1, "Q4_K": 1} × 3 layer
- {"F32": 4, "IQ2_S": 4, "IQ3_S": 2, "Q4_K": 1} × 1 layer

## Chat template

Panjang: 7756 karakter. Menyebut `<think>` / thinking.

```jinja
{%- set image_count = namespace(value=0) %}
{%- set video_count = namespace(value=0) %}
{%- macro render_content(content, do_vision_count, is_system_content=false) %}
    {%- if content is string %}
        {{- content }}
    {%- elif content is iterable and content is not mapping %}
        {%- for item in content %}
            {%- if 'image' in item or 'image_url' in item or item.type == 'image' %}
                {%- if is_system_content %}
                    {{- raise_exception('System message cannot contain images.') }}
                {%- endif %}
                {%- if do_vision_count %}
                    {%- set image_count.value = image_count.value + 1 %}
                {%- endif %}
                {%- if add_vision_id %}
                    {{- 'Picture ' ~ image_count.value ~ ': ' }}
                {%- endif %}
                {{- '<|vision_start|><|image_pad|><|vision_end|>' }}
            {%- elif 'video' in item or item.type == 'video' %}
                {%- if is_system_content %}
                    {{- raise_exception('System message cannot contain videos.') }}
                {%- endif %}
                {%- if do_vision_count %}
                    {%- set video_count.value = video_count.value + 1 %}
                {%- endif %}
                {%- if add_vision_id %}
                    {{- 'Video ' ~ video_count.value ~ ': ' }}
                {%- endif %}
                {{- '<|vision_start|><|video_pad|><|vision_end|>' }}
            {%- elif 'text' in item %}
                {{- item.text }}
            {%- else %}
                {{- raise_exception('Unexpected item type in content.') }}
            {%- endif %}
        {%- endfor %}
    {%- elif content is none or content is undefined %}
        {{- '' }}
    {%- else %}
        {{- raise
… (dipotong)
```