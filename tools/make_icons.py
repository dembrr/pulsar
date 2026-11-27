"""Иконки Pulsar: пульсар — яркое ядро, два узких луча и тонкое наклонное кольцо.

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


def radial(size, center, r, inner, outer):
    """Радиальный градиент inner → outer (RGBA)."""
    img = Image.new("RGBA", (size, size))
    px = img.load()
    cx, cy = center
    for y in range(size):
        for x in range(size):
            d = min(1.0, math.hypot(x - cx, y - cy) / r)
            px[x, y] = tuple(int(inner[i] + (outer[i] - inner[i]) * d) for i in range(4))
    return img


def glow(size, center, r, color, alpha):
    """Мягкое свечение: круг, размытый по Гауссу."""
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx, cy = center
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=color + (alpha,))
    return layer.filter(ImageFilter.GaussianBlur(r * 0.6))


def beam(size, center, angle, length, width, color):
    """Узкий луч-конус от ядра, тающий к концу."""
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx, cy = center
    steps = 60
    for i in range(steps):
        t0, t1 = i / steps, (i + 1) / steps
        w0, w1 = width * (0.25 + t0), width * (0.25 + t1)
        a = int(255 * (1 - t0) ** 1.6)
        ux, uy = math.cos(angle), math.sin(angle)
        nx, ny = -uy, ux
        p0 = (cx + ux * length * t0, cy + uy * length * t0)
        p1 = (cx + ux * length * t1, cy + uy * length * t1)
        d.polygon(
            [
                (p0[0] + nx * w0, p0[1] + ny * w0),
                (p1[0] + nx * w1, p1[1] + ny * w1),
                (p1[0] - nx * w1, p1[1] - ny * w1),
                (p0[0] - nx * w0, p0[1] - ny * w0),
            ],
            fill=color + (a,),
        )
    return layer.filter(ImageFilter.GaussianBlur(width * 0.35))


def ring(size, center, rx, ry, tilt, width, color, alpha, front_only=None):
    """Тонкое наклонное кольцо (эллипс), поворот на tilt радиан."""
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx, cy = center
    n = 360
    pts = []
    for i in range(n + 1):
        a = 2 * math.pi * i / n
        x, y = rx * math.cos(a), ry * math.sin(a)
        if front_only is not None and (math.sin(a) > 0) != front_only:
            if pts:
                d.line(pts, fill=color + (alpha,), width=width, joint="curve")
                pts = []
            continue
        pts.append((cx + x * math.cos(tilt) - y * math.sin(tilt), cy + x * math.sin(tilt) + y * math.cos(tilt)))
    if pts:
        d.line(pts, fill=color + (alpha,), width=width, joint="curve")
    return layer


def app_icon():
    # «Скруглённый квадрат» macOS: содержимое 824/1024, радиус ~185/1024
    margin, radius = S * 100 // 1024, S * 185 // 1024
    box = [margin, margin, S - margin, S - margin]
    c = (S / 2, S / 2)

    # Глубокий космос
    bg = radial(S // 8, (S // 16 * 1.15, S // 16 * 0.85), S // 8 * 0.75, (24, 32, 78, 255), (5, 6, 18, 255))
    bg = bg.resize((S, S), Image.BICUBIC)

    # Звёзды
    rnd = random.Random(7)
    stars = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(stars)
    for _ in range(140):
        x, y = rnd.uniform(margin, S - margin), rnd.uniform(margin, S - margin)
        r = rnd.choice([1.5, 2, 2.5, 3, 4]) if rnd.random() < 0.85 else rnd.uniform(5, 7)
        a = rnd.randint(70, 200)
        d.ellipse([x - r, y - r, x + r, y + r], fill=(235, 240, 255, a))
    bg.alpha_composite(stars)

    # Туманность — мягкое сиреневое облако
    bg.alpha_composite(glow(S, (S * 0.32, S * 0.7), S * 0.22, (150, 120, 230), 60))
    bg.alpha_composite(glow(S, (S * 0.72, S * 0.28), S * 0.18, (90, 150, 255), 50))

    # Задняя половина кольца — под ядром
    tilt = -0.42
    bg.alpha_composite(ring(S, c, S * 0.33, S * 0.085, tilt, 10, (200, 190, 255), 140))

    # Лучи пульсара
    ang = -math.pi / 2 + 0.42
    for a in (ang, ang + math.pi):
        bg.alpha_composite(beam(S, c, a, S * 0.44, S * 0.05, (140, 190, 255)))
        bg.alpha_composite(beam(S, c, a, S * 0.42, S * 0.025, (190, 220, 255)))
        bg.alpha_composite(beam(S, c, a, S * 0.38, S * 0.01, (250, 252, 255)))

    # Ядро
    bg.alpha_composite(glow(S, c, S * 0.16, (110, 160, 255), 130))
    bg.alpha_composite(glow(S, c, S * 0.08, (180, 210, 255), 220))
    bg.alpha_composite(glow(S, c, S * 0.035, (240, 246, 255), 255))
    core = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(core).ellipse([c[0] - S * 0.016, c[1] - S * 0.016, c[0] + S * 0.016, c[1] + S * 0.016], fill=(255, 255, 255, 255))
    bg.alpha_composite(core.filter(ImageFilter.GaussianBlur(6)))

    # Передняя половина кольца — поверх ядра
    bg.alpha_composite(ring(S, c, S * 0.33, S * 0.085, tilt, 12, (225, 215, 255), 210, front_only=True))

    # Маска скругления + тонкий светлый блик по кромке
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius, fill=255)
    edge = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle(box, radius, outline=(255, 255, 255, 40), width=6)
    bg.alpha_composite(edge)
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(bg, (0, 0), mask)

    # Мягкая тень под иконкой
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([box[0], box[1] + 20, box[2], box[3] + 20], radius, fill=(0, 0, 0, 110))
    shadow = shadow.filter(ImageFilter.GaussianBlur(30))
    shadow.alpha_composite(out)
    return shadow.resize((1024, 1024), Image.LANCZOS)


def tray_icon():
    """Шаблон для строки меню: только чёрный + прозрачность (macOS сам красит под тему)."""
    T = 44 * 8
    img = Image.new("L", (T, T), 0)
    d = ImageDraw.Draw(img)
    c = T / 2
    # кольцо
    ring_l = ring(T, (c, c), T * 0.40, T * 0.13, -0.42, int(T * 0.045), (255, 255, 255), 255).split()[3]
    img = ImageChops.lighter(img, ring_l)
    d = ImageDraw.Draw(img)
    # лучи — узкие треугольники
    ang = -math.pi / 2 + 0.42
    for a in (ang, ang + math.pi):
        ux, uy = math.cos(a), math.sin(a)
        nx, ny = -uy, ux
        L, w = T * 0.47, T * 0.06
        d.polygon([(c + nx * w * 0.6, c + ny * w * 0.6), (c + ux * L + nx * w * 0.15, c + uy * L + ny * w * 0.15),
                   (c + ux * L - nx * w * 0.15, c + uy * L - ny * w * 0.15), (c - nx * w * 0.6, c - ny * w * 0.6)], fill=255)
    # ядро
    r = T * 0.1
    d.ellipse([c - r, c - r, c + r, c + r], fill=255)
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
