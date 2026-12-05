#!/usr/bin/env python3
"""Скинпак «Руфус»: мультяшная морда пса по фото — песочно-палевый стафф-метис: широкая голова и щёки,
чёрно-серая «маска» на морде, тёмный дымчатый лоб с морщинками, светлые брови-пятнышки, янтарные глаза с тёмной обводкой,
маленькие уши-«розочки» с розовой изнанкой, большой чёрный нос и широкая улыбка.
Целиком: сидит анфас — грудь со светлым пятном, ошейник, лапы, бёдра, хвост виляет (сильнее — от радости, опущен — от грусти). 8 состояний × 4 анимации, GIF 160×160 с прозрачным фоном.
Рисуется векторно (SVG → cairosvg), без чужих картинок.
  python3 rufus.py OUT_DIR [--hat santa|snow]"""
import math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from PIL import Image
from common import W, MATTE, render, save_gif, write_pack_json
import hats

OUT = sys.argv[1]
HAT = sys.argv[sys.argv.index('--hat') + 1] if '--hat' in sys.argv and len(sys.argv) > sys.argv.index('--hat') + 1 and not sys.argv[sys.argv.index('--hat') + 1].startswith('--') else ('santa' if '--hat' in sys.argv else None)

C = dict(
    line='#2b1d14', fur='#c99d66', furShade='#b48654', furLight='#e3c393', cream='#ecd3a8', dark='#56392a', darker='#3b281d',
    soot='#86684b', mask='#352b26', maskSoft='#5a4a40', brow='#ead09f', earOut='#a87e54', earTip='#7a5b3e', earIn='#e2a6a2',
    nose='#16110e', iris='#a3642a', pupil='#1a100b', tongue='#ec7b83', tongueDark='#c85a64',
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
    """Ухо-«розочка»: небольшое, отогнуто в сторону, видна розовая изнанка. side=-1 левое, +1 правое.
    angle — поворот вокруг основания (градусы): + опускается вниз-наружу (грусть), − приподнимается (любопытство)."""
    x = lambda dx: 80 + side * dx
    bx, by = x(36), 50
    a = angle * side
    # отогнутый в сторону лоскут: от макушки наружу, кончик загибается вниз
    outer = (f'M {x(30)} 46 C {x(40)} 33 {x(56)} 29 {x(65)} 36 '
             f'C {x(70)} 43 {x(66)} 56 {x(57)} 63 C {x(50)} 60 {x(41)} 55 {x(33)} 52 Z')
    inner = (f'M {x(35)} 46 C {x(43)} 38 {x(54)} 35 {x(61)} 40 '
             f'C {x(58)} 46 {x(50)} 51 {x(40)} 51 Z')
    tip = (f'M {x(62)} 37 C {x(68)} 42 {x(66)} 54 {x(58)} 62 C {x(59)} 54 {x(61)} 46 {x(58)} 40 Z')
    crease = f'M {x(36)} 42 Q {x(50)} 33 {x(63)} 38'
    return (f'<g transform="rotate({a:.2f} {bx} {by})">'
            f'<path d="{outer}" fill="{C["earOut"]}" stroke="{C["line"]}" stroke-width="3" stroke-linejoin="round"/>'
            f'<path d="{inner}" fill="{C["earIn"]}"/>'
            f'<path d="{tip}" fill="{C["earTip"]}"/>'
            f'<path d="{crease}" fill="none" stroke="{C["earTip"]}" stroke-width="2" stroke-linecap="round" opacity="0.8"/>'
            f'</g>')

HEAD = 'M 80 36 C 116 36 132 58 131 84 C 130 107 112 125 80 125 C 48 125 30 107 29 84 C 28 58 44 36 80 36 Z'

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
           f'<ellipse cx="0" cy="0" rx="{rx + 1.6:.2f}" ry="{ry + 1.2:.2f}" fill="{C["mask"]}"/>',
           f'<ellipse cx="0" cy="0" rx="{rx:.2f}" ry="{ry:.2f}" fill="{C["iris"]}" stroke="#1c1410" stroke-width="2.4"/>',
           f'<ellipse cx="{dx:.2f}" cy="{dy:.2f}" rx="{4.6 * sc:.2f}" ry="{5.2 * sc:.2f}" fill="{C["pupil"]}"/>',
           f'<circle cx="{dx - 2.3:.2f}" cy="{dy - 2.8:.2f}" r="{2.3 * sc:.2f}" fill="#fff"/>',
           f'<circle cx="{dx + 2.4:.2f}" cy="{dy + 2.2:.2f}" r="{1.0 * sc:.2f}" fill="#fff" opacity="0.8"/>']
    if p.get('puppy'):
        out.append(f'<circle cx="{dx + 1.5:.2f}" cy="{dy - 3.6:.2f}" r="1.4" fill="#fff"/>')
    out.append('</g>')
    return ''.join(out)

def brow(cx, cy, dy, ang):
    return (f'<ellipse cx="{cx}" cy="{cy + dy:.2f}" rx="5.6" ry="3.4" fill="{C["brow"]}" '
            f'transform="rotate({ang:.1f} {cx} {cy + dy:.2f})"/>')

def mouth(p):
    kind = p.get('mouth', 'smile')
    o = p.get('open', 0.0)
    s = []
    # фильтрум (линия от носа вниз)
    s.append(f'<path d="M 80 99 L 80 {104 + 2 * o:.2f}" stroke="#0c0907" stroke-width="2.6" stroke-linecap="round"/>')
    if kind == 'smile' and o < 0.05:
        smile = 'M 62 103 Q 71 113 80 104 Q 89 113 98 103'
        s.append(f'<path d="{smile}" fill="none" stroke="#7d6a5c" stroke-width="5.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>')
        s.append(f'<path d="{smile}" fill="none" stroke="#0c0907" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>')
        s.append('<path d="M 60 100 Q 61 103 63 104 M 100 100 Q 99 103 97 104" fill="none" stroke="#0c0907" stroke-width="2.4" stroke-linecap="round"/>')
        if p.get('tongue', 0) > 0:
            t = p['tongue']
            s.append(f'<path d="M 75 107 Q 75 {113 + 6 * t:.2f} 80 {113 + 6 * t:.2f} Q 85 {113 + 6 * t:.2f} 85 107 Z" fill="{C["tongue"]}" stroke="#0c0907" stroke-width="2"/>')
    elif kind == 'frown':
        s.append(f'<path d="M 69 112 Q 80 {103 - 2 * o:.2f} 91 112" fill="none" stroke="#0c0907" stroke-width="2.8" stroke-linecap="round"/>')
    elif kind == 'o':
        r = 3 + 3 * o
        s.append(f'<ellipse cx="80" cy="{109 + o:.2f}" rx="{r * 0.8:.2f}" ry="{r:.2f}" fill="{C["mouth"]}" stroke="#0c0907" stroke-width="2.4"/>')
    else:  # open / wide — открытая пасть с языком
        w = 15 if kind == 'open' else 21
        h = 3 + 10 * o if kind == 'open' else 6 + 11 * o
        top = 104
        s.append(f'<path d="M {80 - w} {top} Q 80 {top + 3} {80 + w} {top} Q {80 + w * 0.8} {top + h:.2f} 80 {top + h + 2:.2f} '
                 f'Q {80 - w * 0.8} {top + h:.2f} {80 - w} {top} Z" fill="{C["mouth"]}" stroke="#0c0907" stroke-width="2.6" stroke-linejoin="round"/>')
        tl = p.get('tongue', 0.6 if kind == 'wide' else 0.4)
        ty = top + h * 0.45
        s.append(f'<path d="M {80 - w * 0.55:.2f} {ty + 2:.2f} Q {80 - w * 0.6:.2f} {ty + 6 + 10 * tl:.2f} 80 {ty + 7 + 10 * tl:.2f} '
                 f'Q {80 + w * 0.6:.2f} {ty + 6 + 10 * tl:.2f} {80 + w * 0.55:.2f} {ty + 2:.2f} Q 80 {ty - 2:.2f} {80 - w * 0.55:.2f} {ty + 2:.2f} Z" '
                 f'fill="{C["tongue"]}" stroke="#0c0907" stroke-width="2"/>')
        s.append(f'<path d="M 80 {ty + 1:.2f} L 80 {ty + 4 + 7 * tl:.2f}" stroke="{C["tongueDark"]}" stroke-width="1.6" stroke-linecap="round"/>')
    return ''.join(s)

# ---------------------------------------------------------------- реквизит
def book(page):
    # раскрытая книга внизу, как у смайлика по умолчанию; page 0..1 — переворот страницы
    s = [f'<g transform="translate(80 134) scale(0.9)">',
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

# ---------------------------------------------------------------- тело (сидит анфас, как на фото в одуванчиках)
HEAD_K, HEAD_Y = 0.64, 54   # голова уменьшена и поднята: центр морды (80, 80) → (80, HEAD_Y)

def body(p):
    wag = p.get('wag', 0.0)       # хвост: градусы от «вбок-вверх»
    tail_low = p.get('tailLow', 0.0)  # 0 — бодро, 1 — опущен
    up = p.get('bodyUp', 0.0)     # лёгкое подпрыгивание тела
    lw = 'stroke="#2b1d14" stroke-width="2.8" stroke-linejoin="round"'
    s = [f'<g transform="translate(0 {up:.2f})">']
    # хвост: из-за правого бедра, тёмный к кончику
    ang = -35 + 70 * tail_low + wag
    s.append(f'<g transform="rotate({ang:.2f} 110 134)">'
             f'<path d="M 108 136 C 120 134 130 128 138 118 C 140 122 136 130 128 136 C 122 140 114 141 108 140 Z" fill="{C["furShade"]}" {lw}/>'
             f'<path d="M 128 125 C 132 122 136 120 138 118 C 140 122 137 128 131 133 Z" fill="{C["maskSoft"]}"/>'
             f'</g>')
    # бёдра (сидит) и задние лапки по бокам
    s.append(f'<ellipse cx="50" cy="126" rx="21" ry="18" fill="{C["furShade"]}" {lw}/>')
    s.append(f'<ellipse cx="110" cy="126" rx="21" ry="18" fill="{C["furShade"]}" {lw}/>')
    s.append(f'<ellipse cx="40" cy="144" rx="12" ry="6" fill="{C["furLight"]}" {lw}/>')
    s.append(f'<ellipse cx="120" cy="144" rx="12" ry="6" fill="{C["furLight"]}" {lw}/>')
    # туловище — округлая грудь «бочонком»
    s.append(f'<path d="M 61 70 C 45 90 44 120 57 140 L 103 140 C 116 120 115 90 99 70 Z" fill="{C["fur"]}" {lw}/>')
    s.append(f'<path d="M 61 74 C 50 92 49 116 58 136" fill="none" stroke="{C["furShade"]}" stroke-width="5" opacity="0.6" stroke-linecap="round"/>')
    s.append(f'<path d="M 99 74 C 110 92 111 116 102 136" fill="none" stroke="{C["furShade"]}" stroke-width="5" opacity="0.6" stroke-linecap="round"/>')
    # светлая грудь и тёмное пятно на горле
    s.append(f'<path d="M 68 80 C 62 98 66 114 80 122 C 94 114 98 98 92 80 Z" fill="{C["cream"]}" opacity="0.85"/>')
    s.append(f'<path d="M 70 78 Q 80 98 90 78 Z" fill="{C["maskSoft"]}" opacity="0.55"/>')
    # передние лапы: мягкие, без жёсткой обводки внутри
    for x0, sh in ((66, -1), (94, 1)):
        s.append(f'<path d="M {x0 - 8} 106 C {x0 - 10} 122 {x0 - 9} 134 {x0 - 8} 143 L {x0 + 8} 143 C {x0 + 9} 132 {x0 + 9} 120 {x0 + 7} 106 Z" fill="{C["fur"]}"/>')
        s.append(f'<path d="M {x0 - 8} 108 C {x0 - 10} 122 {x0 - 9} 134 {x0 - 8} 142" fill="none" stroke="#2b1d14" stroke-width="2.6" stroke-linecap="round"/>')
        s.append(f'<path d="M {x0 + 7} 108 C {x0 + 9} 120 {x0 + 9} 132 {x0 + 8} 142" fill="none" stroke="#2b1d14" stroke-width="2.6" stroke-linecap="round"/>')
        s.append(f'<ellipse cx="{x0}" cy="145" rx="10.5" ry="6" fill="{C["cream"]}" {lw}/>')
        s.append(f'<path d="M {x0 - 3.5} 142 L {x0 - 3.5} 147 M {x0 + 3.5} 142 L {x0 + 3.5} 147" stroke="#7a6250" stroke-width="1.3" stroke-linecap="round"/>')
    # ошейник (коричневый, как на фото)
    s.append(f'<path d="M 62 72 Q 80 82 98 72 L 99 78 Q 80 88 61 78 Z" fill="#6b4226" {lw}/>')
    s.append(f'<circle cx="80" cy="84" r="3.2" fill="none" stroke="#c9c2b6" stroke-width="2"/>')
    s.append('</g>')
    return ''.join(s)

# ---------------------------------------------------------------- вся собака
def dog(p):
    bob = p.get('bob', 0.0)
    tilt = p.get('tilt', 0.0)
    earL, earR = p.get('earL', 0.0), p.get('earR', 0.0)
    nose = p.get('nose', 1.0)
    bl_dy, bl_a = p.get('browL', (0.0, 0.0))
    br_dy, br_a = p.get('browR', (0.0, 0.0))
    shadow_k = 1 - p.get('bodyUp', 0.0) * -0.01
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{W}" viewBox="0 0 {W} {W}">',
         f'<ellipse cx="80" cy="150" rx="{50 * shadow_k:.2f}" ry="{5 * shadow_k:.2f}" fill="#000" opacity="0.45"/>',
         body(p)]
    head_tf = (f'translate({p.get("dx", 0.0):.2f} {bob * HEAD_K + p.get("bodyUp", 0.0):.2f}) '
               f'translate(80 {HEAD_Y}) scale({HEAD_K}) translate(-80 -80)')
    s.append(f'<g transform="{head_tf}"><g transform="rotate({tilt:.2f} 80 120)">')
    s.append(ear(-1, earL, p.get('foldL', 1.0)))
    s.append(ear(1, earR, p.get('foldR', 1.0)))
    s.append(f'<defs><clipPath id="hc"><path d="{HEAD}"/></clipPath></defs>')
    s.append(f'<path d="{HEAD}" fill="{C["fur"]}"/>')
    s.append('<g clip-path="url(#hc)">')
    # затенение к краям головы
    s.append(f'<ellipse cx="80" cy="84" rx="60" ry="52" fill="none" stroke="{C["furShade"]}" stroke-width="14" opacity="0.45"/>')
    # дымчатый лоб и полоса между глаз
    s.append(f'<ellipse cx="80" cy="46" rx="30" ry="16" fill="{C["soot"]}" opacity="0.55"/>')
    s.append(f'<path d="M 71 46 C 74 60 76 70 77.5 80 L 82.5 80 C 84 70 86 60 89 46 Z" fill="{C["soot"]}" opacity="0.7"/>')
    # морщинки на лбу
    for d in ('M 73 63 Q 76.5 60.5 80 62', 'M 80 62 Q 83.5 60.5 87 63'):
        s.append(f'<path d="{d}" fill="none" stroke="#5e4834" stroke-width="1.5" stroke-linecap="round" opacity="0.5"/>')
    # светлые щёки
    s.append(f'<ellipse cx="53" cy="100" rx="19" ry="13" fill="{C["furLight"]}" opacity="0.55"/>')
    s.append(f'<ellipse cx="107" cy="100" rx="19" ry="13" fill="{C["furLight"]}" opacity="0.55"/>')
    # чёрно-серая маска морды (поднимается по переносице)
    s.append(f'<path d="M 70 82 C 73 76 87 76 90 82 L 96 96 L 64 96 Z" fill="{C["maskSoft"]}"/>')
    s.append(f'<ellipse cx="80" cy="102" rx="27" ry="18" fill="{C["maskSoft"]}"/>')
    s.append(f'<ellipse cx="80" cy="99" rx="19" ry="13" fill="{C["mask"]}"/>')
    # тёмный подбородок
    s.append(f'<ellipse cx="80" cy="122" rx="18" ry="6" fill="{C["mask"]}" opacity="0.45"/>')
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
             f'<path d="M 67 88 Q 80 80 93 88 Q 94 98 80 101 Q 66 98 67 88 Z" fill="{C["nose"]}" stroke="#0b0806" stroke-width="1.6"/>'
             f'<path d="M 74 95 Q 77 97 79 95 M 81 95 Q 83 97 86 95" fill="none" stroke="#3a302b" stroke-width="1.4" stroke-linecap="round"/>'
             f'<ellipse cx="75" cy="87.5" rx="4.4" ry="2.2" fill="#6e625b"/>'
             f'</g>')
    for extra in p.get('onFace', []):
        s.append(extra)
    if HAT:
        s.append(hats.hat(HAT, t=p.get('t', 0.0), swing=p.get('swing', 0.0)))
    s.append('</g>')
    for extra in p.get('props', []):   # лупа, письмо, «?», искорки — рядом с мордой
        s.append(extra)
    s.append('</g>')
    for extra in p.get('bodyProps', []):  # книга — в лапах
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
             bodyProps=[book(((t - 0.55) / 0.3) if v == 2 and 0.55 < t < 0.85 else 0)], swing=1.2 * wave(t))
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

# хвост и тело по состояниям: виляет от радости, опущен от грусти
def with_body(name, fn):
    def f(v, t):
        p = fn(v, t)
        wag = {'idle': 10 * wave(t, 2), 'talk': 8 * wave(t, 3), 'laugh': 24 * wave(t, 4), 'sad': 3 * wave(t),
               'read': 4 * wave(t), 'search': 12 * wave(t, 3), 'mail': 20 * wave(t, 4), 'curious': 6 * wave(t, 2)}[name]
        p.setdefault('wag', wag)
        p.setdefault('tailLow', 1.0 if name == 'sad' else 0.0)
        if name == 'laugh':
            p.setdefault('bodyUp', -1.6 * abs(wave(t, 2)))
        return p
    return f

STATES = {  # имя: (функция, кадров, мс на кадр)
    'idle': (idle, 24, 85), 'talk': (talk, 20, 90), 'laugh': (laugh, 16, 65), 'sad': (sad, 24, 95),
    'read': (read, 24, 90), 'search': (search, 24, 75), 'mail': (mail, 20, 80), 'curious': (curious, 24, 80),
}
STATES = {k: (with_body(k, fn), n, ms) for k, (fn, n, ms) in STATES.items()}

def build():
    os.makedirs(OUT, exist_ok=True)
    total = 0
    for name, (fn, n, ms) in STATES.items():
        for v in (1, 2, 3, 4):
            frames = [render(dog({**fn(v, i / n), 't': i / n})) for i in range(n)]
            path = os.path.join(OUT, f'{name}_{v}.gif')
            save_gif(path, frames, ms)
            total += os.path.getsize(path)
    write_pack_json(OUT, {None: 'Руфус', 'santa': 'Руфус — Дед Мороз', 'snow': 'Руфус — Снегурочка'}[HAT])
    print(f'{OUT}: {total / 1024:.0f} KB')

if __name__ == '__main__':
    if '--preview' in sys.argv:
        sheet = Image.new('RGBA', (W * 8, W * 4), MATTE + (255,))
        for i, (name, (fn, n, ms)) in enumerate(STATES.items()):
            for v in (1, 2, 3, 4):
                im = render(dog({**fn(v, 0.4), 't': 0.4}))
                sheet.alpha_composite(im, (i * W, (v - 1) * W))
        sheet.save(OUT)
    else:
        build()
