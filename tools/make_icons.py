"""Иконки Pulsar: бортовой компьютер — монитор с графиком-пульсом, маяком и индикаторами.

Запуск (нужен Pillow):  python tools/make_icons.py
Пишет в src-tauri/icons/: icon.png (1024), 128x128@2x.png, 128x128.png, 32x32.png,
icon.icns (через iconutil) и tray.png (монохромный шаблон для строки меню, 44×44).
"""
import math
import random
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "src-tauri" / "icons"
S = 2048  # рисуем с запасом и уменьшаем — так края гладкие
M, R = S * 100 // 1024, S * 185 // 1024  # поля и радиус «скруглённого квадрата» macOS
BOX = [M, M, S - M, S - M]


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def vgrad(w, h, top, bottom):
    g = Image.new("RGBA", (1, h))
    for y in range(h):
        g.putpixel((0, y), lerp(top, bottom, y / max(1, h - 1)))
    return g.resize((w, h))


def space_bg(seed, tint=(30, 26, 70)):
    small = Image.new("RGBA", (256, 256))
    px = small.load()
    for y in range(256):
        for x in range(256):
            d = min(1, math.hypot(x - 110, y - 90) / 230)
            px[x, y] = lerp(tint + (255,), (4, 4, 12, 255), d ** 0.8)
    bg = small.resize((S, S), Image.BICUBIC)
    rnd = random.Random(seed)
    st = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(st)
    for _ in range(110):
        x, y = rnd.uniform(M, S - M), rnd.uniform(M, S - M)
        r = rnd.choice([1.5, 2, 2.5, 3]) if rnd.random() < 0.9 else rnd.uniform(4, 6)
        d.ellipse([x - r, y - r, x + r, y + r], fill=(240, 238, 255, rnd.randint(50, 170)))
    bg.alpha_composite(st)
    return bg


def glow(layer, radius, strength=1.0):
    g = layer.filter(ImageFilter.GaussianBlur(radius))
    if strength != 1.0:
        a = g.split()[3].point(lambda v: min(255, int(v * strength)))
        g.putalpha(a)
    return g


def finish(bg):
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(BOX, R, fill=255)
    edge = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle(BOX, R, outline=(255, 255, 255, 40), width=6)
    bg.alpha_composite(edge)
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(bg, (0, 0), mask)
    sh = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([BOX[0], BOX[1] + 20, BOX[2], BOX[3] + 20], R, fill=(0, 0, 0, 110))
    sh = sh.filter(ImageFilter.GaussianBlur(30))
    sh.alpha_composite(out)
    return sh.resize((1024, 1024), Image.LANCZOS)


def screen_chart(bg, box, color, seed=1):
    """Экран бортового компьютера с графиком-«пульсом» и маяком на конце."""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    scr = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(scr)
    d.rounded_rectangle(box, int(h * 0.12), fill=(6, 10, 22, 255))
    for i in range(1, 4):
        y = y0 + h * i / 4
        d.line([(x0 + 20, y), (x1 - 20, y)], fill=(120, 160, 220, 40), width=3)
    for i in range(1, 6):
        x = x0 + w * i / 6
        d.line([(x, y0 + 20), (x, y1 - 20)], fill=(120, 160, 220, 25), width=3)
    bg.alpha_composite(scr)
    rnd = random.Random(seed)
    pts = []
    n = 60
    for i in range(n + 1):
        t = i / n
        v = 0.5 + 0.18 * math.sin(t * 9 + 1) + 0.1 * math.sin(t * 23) + 0.05 * rnd.uniform(-1, 1)
        if 0.62 < t < 0.7:
            v = 0.5 - 0.38 * math.sin((t - 0.62) / 0.08 * math.pi)
        pts.append((x0 + 40 + (w - 110) * t, y0 + h * (1 - v)))
    line = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(line).line(pts, fill=color + (255,), width=10, joint="curve")
    hx, hy = pts[-1]
    ImageDraw.Draw(line).ellipse([hx - 16, hy - 16, hx + 16, hy + 16], fill=(255, 255, 255, 255))
    ImageDraw.Draw(line).ellipse([hx - 44, hy - 44, hx + 44, hy + 44], outline=color + (160,), width=5)
    bg.alpha_composite(glow(line, 16, 1.8))
    bg.alpha_composite(line)
    gl = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(gl).rounded_rectangle([x0 + 10, y0 + 10, x1 - 10, y0 + h * 0.35], int(h * 0.1), fill=(255, 255, 255, 18))
    bg.alpha_composite(gl.filter(ImageFilter.GaussianBlur(10)))


def bezel(bg, box, r):
    lay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    w, h = box[2] - box[0], box[3] - box[1]
    g = vgrad(w, h, (120, 128, 165, 255), (28, 30, 52, 255))
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w - 1, h - 1], r, fill=255)
    lay.paste(g, (box[0], box[1]), m)
    ImageDraw.Draw(lay).rounded_rectangle(box, r, outline=(225, 230, 255, 120), width=5)
    sh = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([box[0], box[1] + 40, box[2], box[3] + 40], r, fill=(0, 0, 0, 160))
    bg.alpha_composite(sh.filter(ImageFilter.GaussianBlur(40)))
    bg.alpha_composite(lay)


def leds(bg, xs, y, cols, r=22):
    lay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    for x, c in zip(xs, cols):
        d.ellipse([x - r, y - r, x + r, y + r], fill=c + (255,))
    bg.alpha_composite(glow(lay, 18, 2.0))
    bg.alpha_composite(lay)


def app_icon():
    """Бортовой монитор: металлическая рамка, экран с пульсом, ряд индикаторов."""
    bg = space_bg(7)
    box = [int(S * 0.2), int(S * 0.25), int(S * 0.8), int(S * 0.74)]
    bezel(bg, box, int(S * 0.07))
    screen_chart(bg, [box[0] + 50, box[1] + 50, box[2] - 50, box[3] - 150], (156, 201, 255))
    leds(bg, [box[0] + 110, box[0] + 190, box[0] + 270], box[3] - 75, [(255, 107, 107), (255, 184, 120), (107, 255, 168)])
    lay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    for i in range(6):
        x = box[2] - 130 - i * 46
        d.rounded_rectangle([x, box[3] - 95, x + 26, box[3] - 55], 6, fill=(15, 16, 34, 255))
    bg.alpha_composite(lay)
    return finish(bg)


def tray_icon():
    """Шаблон для строки меню: только чёрный + прозрачность (macOS сам красит под тему)."""
    T = 44 * 8
    img = Image.new("L", (T, T), 0)
    d = ImageDraw.Draw(img)
    # рамка бортового монитора, подставка и «пульс» на экране
    lw = int(T * 0.07)
    d.rounded_rectangle([T * 0.08, T * 0.14, T * 0.92, T * 0.74], radius=T * 0.12, outline=255, width=lw)
    d.rounded_rectangle([T * 0.34, T * 0.82, T * 0.66, T * 0.9], radius=T * 0.04, fill=255)
    pts = [(0.2, 0.47), (0.36, 0.47), (0.44, 0.3), (0.54, 0.62), (0.62, 0.44), (0.7, 0.47)]
    d.line([(x * T, y * T) for x, y in pts], fill=255, width=int(lw * 0.85), joint="curve")
    r = T * 0.05
    d.ellipse([0.78 * T - r, 0.47 * T - r, 0.78 * T + r, 0.47 * T + r], fill=255)
    small = img.resize((44, 44), Image.LANCZOS)
    out = Image.new("RGBA", (44, 44), (0, 0, 0, 0))
    out.putalpha(small)
    return out


def main():
    icon = app_icon()
    icon.save(OUT / "icon.png")
    icon.resize((256, 256), Image.LANCZOS).save(OUT / "128x128@2x.png")
    icon.resize((128, 128), Image.LANCZOS).save(OUT / "128x128.png")
    icon.resize((32, 32), Image.LANCZOS).save(OUT / "32x32.png")
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "icon.iconset"
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            icon.resize((size, size), Image.LANCZOS).save(iconset / f"icon_{size}x{size}.png")
            icon.resize((size * 2, size * 2), Image.LANCZOS).save(iconset / f"icon_{size}x{size}@2x.png")
        subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(OUT / "icon.icns")], check=True)
    tray_icon().save(OUT / "tray.png")
    print("ok:", ", ".join(sorted(p.name for p in OUT.iterdir())))


if __name__ == "__main__":
    main()
