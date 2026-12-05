#!/usr/bin/env python3
"""Скинпак «Руфус»: мультяшная морда пса (рыже-подпалый метис овчарки, тёмная «маска» на лбу и кончике морды,
полустоячие уши с заломом, светлые брови-пятнышки). 8 состояний × 4 анимации, GIF 160×160 с прозрачным фоном.
Рисуется векторно (SVG → cairosvg), без чужих картинок.
  python3 gen.py OUT_DIR [--hat]"""
import io, math, os, sys
import cairosvg
from PIL import Image

W = 160
OUT = sys.argv[1]
HAT = '--hat' in sys.argv
NCOL = int(os.environ.get("NCOL", "64"))
MATTE = (26, 28, 34)  # фон окна — для полупрозрачных краёв

C = dict(
    line='#2b1d14', fur='#c98a4e', furLight='#e3b47c', cream='#f0d2a4', dark='#56392a', darker='#3b281d',
    earIn='#8f5c3c', nose='#1d1511', iris='#7a4522', pupil='#1a100b', tongue='#ec7b83', tongueDark='#c85a64',
    mouth='#5a2226', blush='#e8957a', red='#d8332f', redDark='#a62420', white='#f6f2ec', whiteShade='#d8d1c6',
)

def ease(t):
    return 0.5 - 0.5 * math.cos(2 * math.pi * t)

def wave(t, k=1, ph=0.0):
    return math.sin(2 * math.pi * (t * k + ph))

def blink_at(t, starts, length=0.12):
    """0 — открыт, 1 — закрыт; плавное моргание в моменты starts (доли цикла)."""
    v = 0.0
    for s in starts:
        d = (t - s) % 1.0
        if d < length:
            v = max(v, math.sin(math.pi * d / length))
    return v

# ---------------------------------------------------------------- части
def ear(side, angle, fold=1.0):
    """Ухо: основание у макушки, кончик с заломом. side=-1 левое, +1 правое. angle — поворот (градусы, + наружу)."""
    bx, by = 80 + side * 30, 52
    a = (angle + 14) * side  # уши Руфуса чуть разведены в стороны
    fold = fold * 1.5
    tipx, tipy = 80 + side * 44, 14
    # внешняя часть
    outer = (f'M {80 + side * 16} {50} '
             f'Q {80 + side * 22} {22} {tipx} {tipy} '
             f'Q {80 + side * 52} {34} {80 + side * 46} {62} Z')
    inner = (f'M {80 + side * 22} {50} '
             f'Q {80 + side * 26} {30} {tipx - side * 1} {tipy + 9} '
             f'Q {80 + side * 44} {38} {80 + side * 40} {58} Z')
    # залом кончика (полустоячие уши): маленький треугольник, загнутый наружу-вперёд
    fx, fy = tipx, tipy
    flap = (f'M {fx - side * 8} {fy + 11} '
            f'Q {fx + side * (2 + 6 * fold)} {fy + 8 + 6 * fold} {fx + side * (5 + 5 * fold)} {fy + 16 + 7 * fold} '
            f'Q {fx + side * 2} {fy + 17} {fx - side * 2} {fy + 15} Z')
    return (f'<g transform="rotate({a:.2f} {bx} {by})">'
            f'<path d="{outer}" fill="{C["dark"]}" stroke="{C["line"]}" stroke-width="3" stroke-linejoin="round"/>'
            f'<path d="{inner}" fill="{C["earIn"]}"/>'
            f'<path d="{flap}" fill="{C["darker"]}" stroke="{C["line"]}" stroke-width="2.4" stroke-linejoin="round"/>'
            f'</g>')

HEAD = 'M 80 34 C 113 34 128 57 127 83 C 126 108 108 124 80 124 C 52 124 34 108 33 83 C 32 57 47 34 80 34 Z'

def eye(cx, cy, p, side):
    sc = p.get('eyeScale', 1.0)
    rx, ry = 7.2 * sc, 7.8 * sc
    if p.get('happy'):  # ^ ^
        return (f'<path d="M {cx - 7} {cy + 2} Q {cx} {cy - 7} {cx + 7} {cy + 2}" fill="none" stroke="{C["line"]}" '
                f'stroke-width="3.4" stroke-linecap="round"/>')
    if p.get('wink') == side:
        return (f'<path d="M {cx - 7} {cy} Q {cx} {cy + 5} {cx + 7} {cy}" fill="none" stroke="{C["line"]}" '
                f'stroke-width="3.4" stroke-linecap="round"/>')
    bl = p.get('blink', 0.0)
    ry2 = ry * (1 - 0.92 * bl)
    if ry2 < 1.6:
        return (f'<path d="M {cx - 7} {cy + 1} Q {cx} {cy + 3} {cx + 7} {cy + 1}" fill="none" stroke="{C["line"]}" '
                f'stroke-width="3.2" stroke-linecap="round"/>')
    dx, dy = p.get('look', (0, 0))
    k = ry2 / ry
    out = [f'<g transform="translate({cx} {cy}) scale(1 {k:.3f})">',
           f'<ellipse cx="0" cy="0" rx="{rx:.2f}" ry="{ry:.2f}" fill="{C["iris"]}" stroke="{C["line"]}" stroke-width="2.2"/>',
           f'<ellipse cx="{dx:.2f}" cy="{dy:.2f}" rx="{4.6 * sc:.2f}" ry="{5.2 * sc:.2f}" fill="{C["pupil"]}"/>',
           f'<circle cx="{dx - 2.3:.2f}" cy="{dy - 2.8:.2f}" r="{2.3 * sc:.2f}" fill="#fff"/>',
           f'<circle cx="{dx + 2.4:.2f}" cy="{dy + 2.2:.2f}" r="{1.0 * sc:.2f}" fill="#fff" opacity="0.8"/>']
    if p.get('puppy'):
        out.append(f'<circle cx="{dx + 1.5:.2f}" cy="{dy - 3.6:.2f}" r="1.4" fill="#fff"/>')
    out.append('</g>')
    return ''.join(out)

def brow(cx, cy, dy, ang):
    return (f'<ellipse cx="{cx}" cy="{cy + dy:.2f}" rx="5.2" ry="3.4" fill="{C["furLight"]}" '
            f'transform="rotate({ang:.1f} {cx} {cy + dy:.2f})"/>')

def mouth(p):
    kind = p.get('mouth', 'smile')
    o = p.get('open', 0.0)
    s = []
    # фильтрум (линия от носа вниз)
    s.append(f'<path d="M 80 99 L 80 {104 + 2 * o:.2f}" stroke="{C["line"]}" stroke-width="2.6" stroke-linecap="round"/>')
    if kind == 'smile' and o < 0.05:
        s.append(f'<path d="M 67 104 Q 73 111 80 104 Q 87 111 93 104" fill="none" stroke="{C["line"]}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>')
        if p.get('tongue', 0) > 0:
            t = p['tongue']
            s.append(f'<path d="M 75 107 Q 75 {113 + 6 * t:.2f} 80 {113 + 6 * t:.2f} Q 85 {113 + 6 * t:.2f} 85 107 Z" fill="{C["tongue"]}" stroke="{C["line"]}" stroke-width="2"/>')
    elif kind == 'frown':
        s.append(f'<path d="M 69 112 Q 80 {103 - 2 * o:.2f} 91 112" fill="none" stroke="{C["line"]}" stroke-width="2.8" stroke-linecap="round"/>')
    elif kind == 'o':
        r = 3 + 3 * o
        s.append(f'<ellipse cx="80" cy="{109 + o:.2f}" rx="{r * 0.8:.2f}" ry="{r:.2f}" fill="{C["mouth"]}" stroke="{C["line"]}" stroke-width="2.4"/>')
    else:  # open / wide — открытая пасть с языком
        w = 13 if kind == 'open' else 17
        h = 3 + 10 * o if kind == 'open' else 6 + 11 * o
        top = 104
        s.append(f'<path d="M {80 - w} {top} Q 80 {top + 3} {80 + w} {top} Q {80 + w * 0.8} {top + h:.2f} 80 {top + h + 2:.2f} '
                 f'Q {80 - w * 0.8} {top + h:.2f} {80 - w} {top} Z" fill="{C["mouth"]}" stroke="{C["line"]}" stroke-width="2.6" stroke-linejoin="round"/>')
        tl = p.get('tongue', 0.6 if kind == 'wide' else 0.4)
        ty = top + h * 0.45
        s.append(f'<path d="M {80 - w * 0.55:.2f} {ty + 2:.2f} Q {80 - w * 0.6:.2f} {ty + 6 + 10 * tl:.2f} 80 {ty + 7 + 10 * tl:.2f} '
                 f'Q {80 + w * 0.6:.2f} {ty + 6 + 10 * tl:.2f} {80 + w * 0.55:.2f} {ty + 2:.2f} Q 80 {ty - 2:.2f} {80 - w * 0.55:.2f} {ty + 2:.2f} Z" '
                 f'fill="{C["tongue"]}" stroke="{C["line"]}" stroke-width="2"/>')
        s.append(f'<path d="M 80 {ty + 1:.2f} L 80 {ty + 4 + 7 * tl:.2f}" stroke="{C["tongueDark"]}" stroke-width="1.6" stroke-linecap="round"/>')
    return ''.join(s)

def hat(swing):
    sw = swing
    return (f'<g transform="rotate(-10 82 40)">'
            # колпак, кончик свисает влево
            f'<path d="M 54 42 C 54 22 70 10 90 10 C 104 10 112 20 110 42 Z" fill="{C["red"]}" stroke="{C["line"]}" stroke-width="3" stroke-linejoin="round"/>'
            f'<path d="M 66 20 C 56 16 44 18 {36 + sw:.2f} {28 + abs(sw) * 0.3:.2f} C 46 28 56 30 64 34 Z" fill="{C["red"]}" stroke="{C["line"]}" stroke-width="3" stroke-linejoin="round"/>'
            f'<path d="M 96 14 C 104 18 106 28 104 40 L 110 40 C 112 22 106 14 96 12 Z" fill="{C["redDark"]}" opacity="0.7"/>'
            f'<circle cx="{34 + sw:.2f}" cy="{30 + abs(sw) * 0.3:.2f}" r="8" fill="{C["white"]}" stroke="{C["line"]}" stroke-width="2.6"/>'
            f'<circle cx="{32 + sw:.2f}" cy="{27.5 + abs(sw) * 0.3:.2f}" r="3" fill="#fff"/>'
            # меховая опушка
            f'<rect x="46" y="36" width="72" height="15" rx="7.5" fill="{C["white"]}" stroke="{C["line"]}" stroke-width="3"/>'
            f'<path d="M 52 47 Q 82 51 112 47" stroke="{C["whiteShade"]}" stroke-width="3" fill="none" stroke-linecap="round"/>'
            f'</g>')

# ---------------------------------------------------------------- реквизит
def book(page):
    # раскрытая книга внизу, как у смайлика по умолчанию; page 0..1 — переворот страницы
    s = [f'<g transform="translate(80 128)">',
         f'<path d="M -30 -10 L 0 -6 L 30 -10 L 30 12 L 0 16 L -30 12 Z" fill="#3e5fb0" stroke="{C["line"]}" stroke-width="2.6" stroke-linejoin="round"/>',
         f'<path d="M -28 -12 Q -14 -16 0 -9 L 0 13 Q -14 6 -28 10 Z" fill="#fbf7ef" stroke="{C["line"]}" stroke-width="2.2"/>',
         f'<path d="M 28 -12 Q 14 -16 0 -9 L 0 13 Q 14 6 28 10 Z" fill="#fbf7ef" stroke="{C["line"]}" stroke-width="2.2"/>']
    for i in range(3):
        y = -6 + i * 5
        s.append(f'<path d="M -23 {y} Q -13 {y - 2} -5 {y + 1}" stroke="#b9b2a4" stroke-width="1.6" fill="none"/>')
        s.append(f'<path d="M 5 {y + 1} Q 13 {y - 2} 23 {y}" stroke="#b9b2a4" stroke-width="1.6" fill="none"/>')
    if 0 < page < 1:
        x = 28 * math.cos(math.pi * page)
        s.append(f'<path d="M 0 -9 Q {x * 0.5:.2f} {-16 - 6 * math.sin(math.pi * page):.2f} {x:.2f} -12 L {x:.2f} 10 Q {x * 0.5:.2f} 6 0 13 Z" '
                 f'fill="#fffdf8" stroke="{C["line"]}" stroke-width="2"/>')
    s.append('</g>')
    return ''.join(s)

def magnifier(x, y, ang=35):
    return (f'<g transform="translate({x:.2f} {y:.2f}) rotate({ang:.1f})">'
            f'<rect x="-3" y="11" width="6" height="18" rx="3" fill="#6b4a2f" stroke="{C["line"]}" stroke-width="2.4"/>'
            f'<circle cx="0" cy="0" r="12" fill="#9fc9e8" fill-opacity="0.45" stroke="#3d4450" stroke-width="4"/>'
            f'<path d="M -6 -4 Q -4 -8 1 -8" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round"/>'
            f'</g>')

def envelope(x, y, ang=0, sc=1.0):
    return (f'<g transform="translate({x:.2f} {y:.2f}) rotate({ang:.1f}) scale({sc:.3f})">'
            f'<rect x="-12" y="-8" width="24" height="16" rx="2" fill="#fbf7ef" stroke="{C["line"]}" stroke-width="2.2"/>'
            f'<path d="M -12 -7 L 0 2 L 12 -7" fill="none" stroke="#d8332f" stroke-width="2.4" stroke-linejoin="round"/>'
            f'</g>')

def qmark(x, y, sc, op=1.0):
    return (f'<g transform="translate({x:.2f} {y:.2f}) scale({sc:.3f})" opacity="{op:.2f}">'
            f'<path d="M -6 -6 Q -6 -14 1 -14 Q 8 -14 8 -7 Q 8 -2 2 1 Q 0 2 0 6" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>'
            f'<circle cx="0" cy="12" r="2.6" fill="#fff"/></g>')

def tear(x, y, op=1.0):
    return (f'<path d="M {x} {y - 6} Q {x + 4.5} {y + 1} {x} {y + 4} Q {x - 4.5} {y + 1} {x} {y - 6} Z" fill="#6fb3ea" '
            f'stroke="#2f6aa0" stroke-width="1.2" opacity="{op:.2f}"/>')

def sparkle(x, y, sc):
    return (f'<path transform="translate({x:.2f} {y:.2f}) scale({sc:.3f})" d="M 0 -7 Q 1 -1 7 0 Q 1 1 0 7 Q -1 1 -7 0 Q -1 -1 0 -7 Z" fill="#ffd66b"/>')

def sniff_lines(op):
    return (f'<g opacity="{op:.2f}" stroke="#d8dde6" stroke-width="2" stroke-linecap="round" fill="none">'
            f'<path d="M 101 92 q 6 -2 10 0"/><path d="M 103 98 q 6 0 10 2"/>'
            f'<path d="M 59 92 q -6 -2 -10 0"/><path d="M 57 98 q -6 0 -10 2"/></g>')

def sweat(op):
    return f'<path d="M 118 52 Q 123 60 118 64 Q 113 60 118 52 Z" fill="#8fc6ee" stroke="#2f6aa0" stroke-width="1.2" opacity="{op:.2f}"/>'

# ---------------------------------------------------------------- вся морда
def dog(p):
    bob = p.get('bob', 0.0)
    tilt = p.get('tilt', 0.0)
    earL, earR = p.get('earL', 0.0), p.get('earR', 0.0)
    nose = p.get('nose', 1.0)
    bl_dy, bl_a = p.get('browL', (0.0, 0.0))
    br_dy, br_a = p.get('browR', (0.0, 0.0))
    shadow_k = 1 - bob * 0.012
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{W}" viewBox="0 0 {W} {W}">',
         f'<ellipse cx="80" cy="147" rx="{34 * shadow_k:.2f}" ry="{5.2 * shadow_k:.2f}" fill="#000" opacity="0.45"/>',
         f'<g transform="translate({p.get("dx", 0.0):.2f} {bob:.2f}) rotate({tilt:.2f} 80 118)">']
    s.append(ear(-1, earL, p.get('foldL', 1.0)))
    s.append(ear(1, earR, p.get('foldR', 1.0)))
    s.append(f'<defs><clipPath id="hc"><path d="{HEAD}"/></clipPath></defs>')
    s.append(f'<path d="{HEAD}" fill="{C["fur"]}"/>')
    s.append('<g clip-path="url(#hc)">')
    # светлые щёки и морда
    s.append(f'<ellipse cx="80" cy="106" rx="34" ry="22" fill="{C["furLight"]}"/>')
    s.append(f'<ellipse cx="80" cy="104" rx="23" ry="17" fill="{C["cream"]}"/>')
    # тёмная «маска»: седло на макушке, полоса по лбу до носа
    s.append(f'<path d="M 30 30 L 130 30 L 130 48 C 116 46 104 52 96 62 C 90 70 87 80 86 90 L 74 90 C 73 80 70 70 64 62 C 56 52 44 46 30 48 Z" fill="{C["dark"]}"/>')
    s.append(f'<path d="M 74 88 L 86 88 L 88 96 L 72 96 Z" fill="{C["dark"]}"/>')
    # тёмный кончик морды
    s.append(f'<ellipse cx="80" cy="97" rx="15" ry="10.5" fill="#3d2c22"/>')
    # мягкая тень под глазами (маска)
    s.append(f'<ellipse cx="60" cy="79" rx="11" ry="9" fill="{C["dark"]}" opacity="0.35"/>')
    s.append(f'<ellipse cx="100" cy="79" rx="11" ry="9" fill="{C["dark"]}" opacity="0.35"/>')
    s.append('</g>')
    s.append(f'<path d="{HEAD}" fill="none" stroke="{C["line"]}" stroke-width="3.2"/>')
    # брови-пятнышки
    s.append(brow(60, 64, bl_dy, bl_a))
    s.append(brow(100, 64, br_dy, -br_a))
    # глаза
    s.append(eye(61, 77, p, -1))
    s.append(eye(99, 77, p, 1))
    # румянец
    if p.get('blush', 0) > 0:
        s.append(f'<ellipse cx="50" cy="96" rx="7" ry="4" fill="{C["blush"]}" opacity="{0.55 * p["blush"]:.2f}"/>')
        s.append(f'<ellipse cx="110" cy="96" rx="7" ry="4" fill="{C["blush"]}" opacity="{0.55 * p["blush"]:.2f}"/>')
    # пасть
    s.append(mouth(p))
    # нос
    s.append(f'<g transform="translate(80 93) scale({nose:.3f}) translate(-80 -93)">'
             f'<path d="M 70 89 Q 80 83 90 89 Q 91 97 80 100 Q 69 97 70 89 Z" fill="{C["nose"]}" stroke="{C["line"]}" stroke-width="1.6"/>'
             f'<ellipse cx="76" cy="88.5" rx="3.6" ry="2" fill="#6b5b53"/>'
             f'</g>')
    for extra in p.get('onFace', []):
        s.append(extra)
    if HAT:
        s.append(hat(p.get('swing', 0.0)))
    s.append('</g>')
    for extra in p.get('props', []):
        s.append(extra)
    s.append('</svg>')
    return ''.join(s)

# ---------------------------------------------------------------- состояния
def idle(v, t):
    p = dict(bob=1.6 * wave(t), swing=2 * wave(t, 1, 0.25), blush=0.6)
    if v == 1:
        p['blink'] = blink_at(t, [0.62])
    elif v == 2:
        tw = blink_at(t, [0.3], 0.16)
        p.update(earR=-9 * tw, foldR=1 - 0.6 * tw, blink=blink_at(t, [0.75]))
    elif v == 3:
        p.update(look=(2.6 * wave(t, 1), 0.4), blink=blink_at(t, [0.5]), tilt=2.5 * wave(t, 1))
    else:
        sn = max(0.0, wave(t, 3)) if t < 0.5 else 0.0
        p.update(nose=1 + 0.07 * sn, blink=blink_at(t, [0.8]), onFace=[sniff_lines(sn * 0.9)] if sn > 0.15 else [])
    return p

def talk(v, t):
    seq = [(0.15, 0.9, 0.35, 1.0, 0.55, 0.15, 0.8, 0.4), (0.6, 0.2, 1.0, 0.5, 0.1, 0.85, 0.45, 0.7),
           (0.3, 1.0, 0.6, 0.2, 0.9, 0.5, 0.1, 0.75), (1.0, 0.5, 0.15, 0.7, 0.35, 0.95, 0.6, 0.2)][v - 1]
    k = t * len(seq)
    i = int(k) % len(seq)
    f = k - int(k)
    o = seq[i] * (1 - f) + seq[(i + 1) % len(seq)] * f
    p = dict(mouth='open', open=o, tongue=0.3, bob=1.2 * wave(t, 2), swing=1.5 * wave(t, 2), blush=0.5,
             blink=blink_at(t, [0.55]))
    if v == 2:
        p['browL'] = p['browR'] = (-3 * ease(t), 0)
    elif v == 3:
        p['tilt'] = 4 * wave(t)
    elif v == 4:
        p['earL'] = p['earR'] = -4 * ease(t)
    return p

def laugh(v, t):
    p = dict(happy=True, mouth='wide', open=0.55 + 0.45 * abs(wave(t, 2)), tongue=0.7, bob=-3 * abs(wave(t, 2)),
             blush=1.0, swing=4 * wave(t, 2), earL=-5 * abs(wave(t, 2)), earR=-5 * abs(wave(t, 2)))
    if v == 2:
        p.update(tongue=1.0 + 0.2 * wave(t, 4), open=0.8, bob=-1.5 * abs(wave(t, 4)))  # высунутый язык, «пыхтит»
    elif v == 3:
        p['tilt'] = 7 * wave(t)
    elif v == 4:
        p['props'] = [sparkle(30, 40, 0.6 + 0.4 * abs(wave(t, 2))), sparkle(132, 34, 0.9 - 0.4 * abs(wave(t, 2))),
                      sparkle(136, 96, 0.5 + 0.3 * abs(wave(t, 2, 0.3)))]
    return p

def sad(v, t):
    p = dict(mouth='frown', earL=24 + 3 * wave(t), earR=24 + 3 * wave(t), foldL=1.6, foldR=1.6, eyeScale=1.15, puppy=True,
             browL=(-3, 18), browR=(-3, 18), bob=1.5 + 1.0 * wave(t), look=(0, 1.2), swing=1.0 * wave(t))
    if v == 1:
        y = 86 + 22 * t
        p['onFace'] = [tear(54, y, 1 - max(0, t - 0.8) * 5)]
    elif v == 2:
        p.update(tilt=-3, bob=4 + 1.2 * wave(t), look=(-1.5, 2.5), blink=blink_at(t, [0.4], 0.2))
    elif v == 3:
        p.update(bob=2.5 * ease(t), open=0.6 * ease(t), mouth='frown')
    else:
        p['onFace'] = [tear(54, 86 + 18 * t, 1 - max(0, t - 0.8) * 5), tear(106, 86 + 18 * ((t + 0.5) % 1), 1 - max(0, ((t + 0.5) % 1) - 0.8) * 5)]
    return p

def read(v, t):
    x = -3 + 6 * ((t * 2) % 1) if v != 3 else 2.5 * wave(t)
    p = dict(look=(x, 3.2), bob=0.8 * wave(t), tilt=-2 if v == 4 else 0, browL=(-1, 0), browR=(-1, 0),
             props=[book(((t - 0.55) / 0.3) if v == 2 and 0.55 < t < 0.85 else 0)], swing=1.2 * wave(t))
    if v == 3:
        p['bob'] = 2.4 * abs(wave(t, 2))  # кивает
    if v == 4:
        p.update(mouth='o', open=0.3 + 0.3 * abs(wave(t, 3)))
    return p

def search(v, t):
    if v in (1, 2):
        sgn = 1 if v == 1 else -1
        mx = 80 + sgn * 26 * wave(t)
        my = 78 + 6 * wave(t, 2)
        return dict(mouth='o', open=0.2, look=(sgn * 3 * wave(t), 0), nose=1 + 0.05 * abs(wave(t, 4)), swing=2 * wave(t),
                    props=[magnifier(mx, my, 35 if sgn > 0 else -35)], browL=(-2, 0), browR=(-2, 0))
    if v == 3:  # нюхает
        sn = abs(wave(t, 4))
        return dict(nose=1 + 0.09 * sn, look=(0, 2), mouth='smile', bob=1 * wave(t, 4), onFace=[sniff_lines(sn)], tilt=3 * wave(t),
                    swing=1.5 * wave(t, 2))
    return dict(look=(3.2 * wave(t), -0.5), earL=-6, earR=-6, tilt=5 * wave(t), mouth='o', open=0.15,
                props=[magnifier(118, 104 + 3 * wave(t, 2), 20)], swing=2 * wave(t))

def mail(v, t):
    fly = t
    ex, ey = 104 + 30 * fly, 50 - 34 * fly
    env = envelope(ex, ey, -15 + 30 * fly, 1 - 0.3 * fly) if v != 2 else envelope(122, 42 + 5 * abs(wave(t, 2)), 8 * wave(t, 2))
    p = dict(mouth='smile', tongue=0.4, blush=0.8, bob=1.2 * wave(t), props=[env], swing=2 * wave(t))
    if v in (1, 4):
        p['wink'] = 1
    elif v == 3:
        p['happy'] = True
    if v == 4:
        p['props'].append(sparkle(138, 20, 0.5 + 0.4 * abs(wave(t, 2))))
    return p

def curious(v, t):
    side = 1 if v in (1, 3) else -1
    k = ease(min(1.0, t * 2.2)) if t < 0.75 else ease(min(1.0, (1 - t) * 4))
    p = dict(tilt=side * 13 * k, earL=-8 * k if side > 0 else 6 * k, earR=6 * k if side > 0 else -8 * k,
             foldL=1 - 0.5 * k, foldR=1 - 0.5 * k, mouth='o', open=0.25, eyeScale=1.08,
             browL=(-3 * k, 0), browR=(-4 * k, 0), look=(side * 1.2, -1), swing=side * 4 * k, blink=blink_at(t, [0.88]))
    q = min(1.0, max(0.0, (t - 0.15) * 4))
    if v in (1, 2):
        p['props'] = [qmark(80 + side * 54, 26, 0.4 + 0.6 * q, q)]
    elif v == 3:
        p.update(mouth='smile', open=0, props=[qmark(136, 30, 0.5 + 0.5 * q, q), qmark(24, 40, 0.3 + 0.4 * q, q * 0.8)])
    else:
        p.update(foldL=1.8 * k + 0.6, props=[qmark(30, 28, 0.5 + 0.5 * q, q)])
    return p

STATES = {  # имя: (функция, кадров, мс на кадр)
    'idle': (idle, 24, 85), 'talk': (talk, 20, 90), 'laugh': (laugh, 16, 65), 'sad': (sad, 24, 95),
    'read': (read, 24, 90), 'search': (search, 24, 75), 'mail': (mail, 20, 80), 'curious': (curious, 24, 80),
}

# ---------------------------------------------------------------- рендер
def render(svg):
    png = cairosvg.svg2png(bytestring=svg.encode(), output_width=W * 3, output_height=W * 3)
    im = Image.open(io.BytesIO(png)).convert('RGBA').resize((W, W), Image.LANCZOS)
    return im

def to_gif_frame(im):
    # полупрозрачные края — на фон окна, остальное прозрачно (GIF умеет только «да/нет»)
    bg = Image.new('RGBA', im.size, MATTE + (255,))
    comp = Image.alpha_composite(bg, im)
    alpha = im.split()[3]
    mask = alpha.point(lambda a: 255 if a >= 96 else 0)
    rgb = comp.convert('RGB')
    pal = rgb.quantize(colors=NCOL, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    # индекс 255 — прозрачный
    px = pal.load(); m = mask.load()
    out = pal.copy()
    pal_list = pal.getpalette()[:255 * 3] + [0, 0, 0]
    out.putpalette(pal_list)
    o = out.load()
    for y in range(W):
        for x in range(W):
            if m[x, y] == 0:
                o[x, y] = 255
    out.info['transparency'] = 255
    return out

def build():
    os.makedirs(OUT, exist_ok=True)
    total = 0
    for name, (fn, n, ms) in STATES.items():
        for v in (1, 2, 3, 4):
            frames = [to_gif_frame(render(dog(fn(v, i / n)))) for i in range(n)]
            path = os.path.join(OUT, f'{name}_{v}.gif')
            frames[0].save(path, save_all=True, append_images=frames[1:], duration=ms, loop=0, disposal=2,
                           transparency=255, optimize=False)
            total += os.path.getsize(path)
    title = 'Руфус (Новый год)' if HAT else 'Руфус'
    with open(os.path.join(OUT, 'pack.json'), 'w', encoding='utf8') as f:
        f.write('{ "name": "%s", "author": "VoiceAssistant" }\n' % title)
    print(f'{OUT}: {total / 1024:.0f} KB')

if __name__ == '__main__':
    if '--preview' in sys.argv:
        sheet = Image.new('RGBA', (W * 8, W * 4), MATTE + (255,))
        for i, (name, (fn, n, ms)) in enumerate(STATES.items()):
            for v in (1, 2, 3, 4):
                im = render(dog(fn(v, 0.4)))
                sheet.alpha_composite(im, (i * W, (v - 1) * W))
        sheet.save(OUT)
    else:
        build()
