#!/usr/bin/env python3
"""
Membuat logo & ikon aplikasi VTuber Forge tanpa aset eksternal.

Semua digambar secara prosedural dengan Pillow, jadi hasilnya deterministik dan
bisa diregenerasi kapan saja:

    python3 tools/make_logo.py

Keluaran:
    app/src/main/res/drawable/splash_logo.png   512x512 (transparan)
    app/src/main/res/mipmap-*/ic_launcher.png   48..192 px
    docs/logo_1024.png                          master 1024x1024
    docs/feature_graphic.png                    1024x500 untuk Play Store

Makna visual:
    - kepala + visor = avatar VTuber
    - gradien ungu→fuchsia = "forge" (tempaan panas)
    - dua titik sensor = face tracking
"""

from __future__ import annotations

import math
import os

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, "app", "src", "main", "res")
DOCS = os.path.join(ROOT, "docs")

VIOLET = (124, 58, 237)
FUCHSIA = (217, 70, 239)
CYAN = (34, 211, 238)
INK = (9, 9, 11)


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def diagonal_gradient(size: int, c0, c1) -> Image.Image:
    """Gradien diagonal halus (bukan banding keras)."""
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x / size * 0.55) + (y / size * 0.45)
            px[x, y] = lerp(c0, c1, min(1.0, max(0.0, t)))
    return img


def rounded_mask(size: int, radius_ratio: float = 0.22) -> Image.Image:
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    r = int(size * radius_ratio)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    return m


def draw_mark(size: int, with_bg: bool) -> Image.Image:
    """Gambar kepala avatar + visor. Skala semua koordinat dari `size`."""
    S = size
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    if with_bg:
        bg = diagonal_gradient(S, (26, 11, 46), (12, 10, 18)).convert("RGBA")
        img.paste(bg, (0, 0), rounded_mask(S))

    d = ImageDraw.Draw(img)
    cx, cy = S / 2, S * 0.52
    head_r = S * 0.255

    # glow di belakang kepala
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse(
        [cx - head_r * 1.55, cy - head_r * 1.55, cx + head_r * 1.55, cy + head_r * 1.55],
        fill=(*FUCHSIA, 90),
    )
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.06))
    img.alpha_composite(glow)

    # "helmet" kepala: gradien ungu→fuchsia
    head_box = [cx - head_r, cy - head_r, cx + head_r, cy + head_r]
    grad = diagonal_gradient(S, VIOLET, FUCHSIA).convert("RGBA")
    hmask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(hmask).ellipse(head_box, fill=255)
    img.paste(grad, (0, 0), hmask)

    # visor gelap melintang
    vw, vh = head_r * 1.9, head_r * 0.72
    visor = [cx - vw / 2, cy - vh * 0.55, cx + vw / 2, cy + vh * 0.45]
    d.rounded_rectangle(visor, radius=vh * 0.45, fill=(10, 10, 14, 235))

    # garis pantulan di visor (cyan→fuchsia)
    line_y = visor[1] + vh * 0.22
    d.line(
        [(visor[0] + vw * 0.10, line_y), (visor[2] - vw * 0.10, line_y)],
        fill=(*CYAN, 200),
        width=max(2, int(S * 0.012)),
    )
    d.line(
        [(visor[0] + vw * 0.10, line_y + vh * 0.20), (visor[2] - vw * 0.32, line_y + vh * 0.20)],
        fill=(*FUCHSIA, 160),
        width=max(2, int(S * 0.008)),
    )

    # "ear pods"
    pod_r = head_r * 0.20
    for sign in (-1, 1):
        px = cx + sign * (head_r + pod_r * 0.55)
        d.ellipse([px - pod_r, cy - pod_r, px + pod_r, cy + pod_r], fill=(24, 20, 34, 255))
        d.ellipse(
            [px - pod_r * 0.45, cy - pod_r * 0.45, px + pod_r * 0.45, cy + pod_r * 0.45],
            fill=(*CYAN, 255) if sign > 0 else (*FUCHSIA, 255),
        )

    # dua titik sensor di bawah (face tracking)
    dot_r = max(3, int(S * 0.014))
    for dx in (-S * 0.05, S * 0.05):
        d.ellipse(
            [cx + dx - dot_r, cy + head_r * 1.22 - dot_r, cx + dx + dot_r, cy + head_r * 1.22 + dot_r],
            fill=(244, 244, 245, 230),
        )

    # kilau atas
    hi = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hd.ellipse([cx - head_r * 0.7, cy - head_r * 0.95, cx + head_r * 0.15, cy - head_r * 0.35], fill=(255, 255, 255, 38))
    img.alpha_composite(hi.filter(ImageFilter.GaussianBlur(S * 0.012)))

    return img


def save(img: Image.Image, path: str, size: int | None = None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    out = img if size is None else img.resize((size, size), Image.LANCZOS)
    out.save(path, "PNG", optimize=True)
    print("tulis", os.path.relpath(path, ROOT), out.size)


def main():
    master = draw_mark(1024, with_bg=True)
    save(master, os.path.join(DOCS, "logo_1024.png"))

    # Ikon peluncur: latar penuh (Android memotong sesuai bentuk launcher).
    for folder, px in [
        ("mipmap-mdpi", 48),
        ("mipmap-hdpi", 72),
        ("mipmap-xhdpi", 96),
        ("mipmap-xxhdpi", 144),
        ("mipmap-xxxhdpi", 192),
    ]:
        save(master, os.path.join(RES, folder, "ic_launcher.png"), px)
        save(master, os.path.join(RES, folder, "ic_launcher_round.png"), px)

    # Splash: mark transparan agar menyatu dengan gradient.
    splash = draw_mark(1024, with_bg=False)
    save(splash, os.path.join(RES, "drawable", "splash_logo.png"), 512)

    # Ikon adaptif (API 26+): foreground 108 dp dengan art 72 % di tengah,
    # sehingga mask bulat/squircle peluncur tidak memotong apa pun penting.
    for folder, px in [
        ("mipmap-mdpi", 108),
        ("mipmap-hdpi", 162),
        ("mipmap-xhdpi", 216),
        ("mipmap-xxhdpi", 324),
        ("mipmap-xxxhdpi", 432),
    ]:
        art = int(round(px * 0.72))
        canvas = Image.new("RGBA", (px, px), (0, 0, 0, 0))
        mark = draw_mark(art, with_bg=False)
        off = (px - art) // 2
        canvas.alpha_composite(mark, (off, off))
        save(canvas, os.path.join(RES, folder, "ic_launcher_foreground.png"))

    # XML adaptive-icon hanya boleh ada di mipmap-anydpi-v26. Menaruhnya di
    # mipmap-hdpi (bersama ic_launcher.png) membuat aapt gagal: nama resource
    # ganda dalam satu kualifikasi.
    adaptive = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<!-- Ikon adaptif (Android 8.0+, API 26+). Perangkat lama tetap memakai\n'
        '     mipmap-*/ic_launcher.png yang sudah ada. Safe zone 72/108 dp dijaga oleh\n'
        '     ic_launcher_foreground.png, jadi tidak ada bagian penting yang terpotong\n'
        '     oleh mask bulat/squircle peluncur. -->\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '    <background android:drawable="@color/ic_launcher_background" />\n'
        '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
        '</adaptive-icon>\n'
    )
    for name in ("ic_launcher.xml", "ic_launcher_round.xml"):
        p = os.path.join(RES, "mipmap-anydpi-v26", name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(adaptive)
        print("tulis", os.path.relpath(p, ROOT))

    # Warna latar adaptive icon (uji packaging memeriksa ini).
    colors = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<resources>\n"
        '    <color name="ic_launcher_background">#FF150A26</color>\n'
        "</resources>\n"
    )
    cp = os.path.join(RES, "values", "colors.xml")
    with open(cp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(colors)
    print("tulis", os.path.relpath(cp, ROOT))

    # Sisa file XML yang salah tempat di densitas (aapt: resource duplikat).
    for folder in ("mipmap-mdpi", "mipmap-hdpi", "mipmap-xhdpi", "mipmap-xxhdpi", "mipmap-xxxhdpi"):
        for name in ("ic_launcher.xml", "ic_launcher_round.xml"):
            stale = os.path.join(RES, folder, name)
            if os.path.exists(stale):
                os.remove(stale)
                print("hapus", os.path.relpath(stale, ROOT))

    # Feature graphic Play Store 1024x500.
    fw, fh = 1024, 500
    fg = diagonal_gradient(fw, (30, 12, 52), (9, 9, 11)).convert("RGBA")
    mark = draw_mark(420, with_bg=False)
    fg.alpha_composite(mark, (70, (fh - 420) // 2))
    d = ImageDraw.Draw(fg)
    try:
        from PIL import ImageFont

        font_big = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 64)
        font_small = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 28)
    except Exception:
        font_big = font_small = None
    d.text((520, 170), "VTuber Forge", font=font_big, fill=(244, 244, 245))
    d.text((522, 258), "Studio avatar 3D — 100% offline", font=font_small, fill=(161, 161, 170))
    d.text((522, 300), "Face tracking · Lip-sync · VMC · LLM lokal", font=font_small, fill=(217, 70, 239))
    fg.convert("RGB").save(os.path.join(DOCS, "feature_graphic.png"), "PNG", optimize=True)
    print("tulis docs/feature_graphic.png", (fw, fh))


if __name__ == "__main__":
    main()
