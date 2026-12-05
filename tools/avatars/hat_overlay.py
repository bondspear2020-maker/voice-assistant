#!/usr/bin/env python3
"""Надевает шапку на готовый скинпак из GIF (для паков, которые не рисуются векторно, — например «Смайлик»).
В каждом кадре находит голову — самое большое пятно цвета головы — и ставит шапку на макушку.
  python3 hat_overlay.py IN_DIR OUT_DIR --hat santa|snow --name "Название" [--color yellow]"""
import math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from scipy import ndimage
from PIL import Image, ImageSequence
from common import W, render, save_gif, write_pack_json
import hats

IN, OUT = sys.argv[1], sys.argv[2]
HAT = sys.argv[sys.argv.index('--hat') + 1]
NAME = sys.argv[sys.argv.index('--name') + 1]
DESIGN_W, DESIGN_TOP = 94.0, 34.0  # шапки нарисованы для такой головы (см. hats.py)

def head_box(rgba):
    a = np.asarray(rgba)
    m = (a[..., 0] > 190) & (a[..., 1] > 130) & (a[..., 2] < 120) & (a[..., 3] > 0)  # жёлтая голова смайлика
    lab, n = ndimage.label(m)
    if n == 0:
        return None
    sizes = ndimage.sum(m, lab, range(1, n + 1))
    k = int(np.argmax(sizes)) + 1
    ys, xs = np.nonzero(lab == k)
    return xs.min(), xs.max(), ys.min(), ys.max()

def frames_of(path):
    im = Image.open(path)
    out = []
    for f in ImageSequence.Iterator(im):
        out.append((f.convert('RGBA'), f.info.get('duration', im.info.get('duration', 80))))
    return out

def main():
    os.makedirs(OUT, exist_ok=True)
    total = 0
    for fn in sorted(os.listdir(IN)):
        if not fn.lower().endswith('.gif'):
            continue
        fr = frames_of(os.path.join(IN, fn))
        boxes = [head_box(f) for f, _ in fr]
        widths = sorted(b[1] - b[0] for b in boxes if b)
        w = widths[len(widths) // 2] if widths else DESIGN_W  # одна ширина на весь GIF — шапка не «дышит»
        sc = w / DESIGN_W
        out = []
        n = len(fr)
        for i, ((f, _), b) in enumerate(zip(fr, boxes)):
            if b is None:
                out.append(f); continue
            cx, top = (b[0] + b[1]) / 2, b[2]
            t = i / n
            g = hats.hat(HAT, t=t, swing=2 * math.sin(2 * math.pi * t))
            svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{W}" viewBox="0 0 {W} {W}">'
                   f'<g transform="translate({cx:.2f} {top - 1:.2f}) scale({sc:.4f}) translate(-80 -{DESIGN_TOP})">{g}</g></svg>')
            out.append(Image.alpha_composite(f, render(svg)))
        path = os.path.join(OUT, fn)
        save_gif(path, out, [d for _, d in fr])
        total += os.path.getsize(path)
    write_pack_json(OUT, NAME)
    print(f'{OUT}: {total / 1024:.0f} KB')

main()
