"""Шапки для скинпаков. Нарисованы для головы шириной ~94 px, макушка в точке (80, 34) холста 160×160.
santa(swing) — колпак Деда Мороза, кончик с помпоном свисает влево; swing — качание помпона (px).
snow(t)      — кокошник Снегурочки: голубой, с жемчугом по краю, снежинкой и белым мехом; t — мерцание 0..1."""
import math

LINE = '#2b1d14'

def santa(swing=0.0):
    sw = swing
    return (f'<g transform="rotate(-10 82 40)">'
            f'<path d="M 54 42 C 54 22 70 10 90 10 C 104 10 112 20 110 42 Z" fill="#d8332f" stroke="{LINE}" stroke-width="3" stroke-linejoin="round"/>'
            f'<path d="M 66 20 C 56 16 44 18 {36 + sw:.2f} {28 + abs(sw) * 0.3:.2f} C 46 28 56 30 64 34 Z" fill="#d8332f" stroke="{LINE}" stroke-width="3" stroke-linejoin="round"/>'
            f'<path d="M 96 14 C 104 18 106 28 104 40 L 110 40 C 112 22 106 14 96 12 Z" fill="#a62420" opacity="0.7"/>'
            f'<circle cx="{34 + sw:.2f}" cy="{30 + abs(sw) * 0.3:.2f}" r="8" fill="#f6f2ec" stroke="{LINE}" stroke-width="2.6"/>'
            f'<circle cx="{32 + sw:.2f}" cy="{27.5 + abs(sw) * 0.3:.2f}" r="3" fill="#fff"/>'
            f'<rect x="46" y="36" width="72" height="15" rx="7.5" fill="#f6f2ec" stroke="{LINE}" stroke-width="3"/>'
            f'<path d="M 52 47 Q 82 51 112 47" stroke="#d8d1c6" stroke-width="3" fill="none" stroke-linecap="round"/>'
            f'</g>')

def _flake(cx, cy, r, sw=1.8, color='#ffffff'):
    out = []
    for i in range(3):
        a = math.pi / 3 * i
        dx, dy = r * math.cos(a), r * math.sin(a)
        out.append(f'<path d="M {cx - dx:.2f} {cy - dy:.2f} L {cx + dx:.2f} {cy + dy:.2f}" stroke="{color}" stroke-width="{sw}" stroke-linecap="round"/>')
        for s in (-1, 1):  # веточки
            bx, by = cx + s * dx * 0.55, cy + s * dy * 0.55
            for t in (-1, 1):
                b = a + t * math.pi / 4 + (math.pi if s < 0 else 0)
                out.append(f'<path d="M {bx:.2f} {by:.2f} L {bx + r * 0.32 * math.cos(b):.2f} {by + r * 0.32 * math.sin(b):.2f}" stroke="{color}" stroke-width="{sw * 0.8:.2f}" stroke-linecap="round"/>')
    return ''.join(out)

def snow(t=0.0):
    tw = 0.5 + 0.5 * math.sin(2 * math.pi * t)
    s = ['<g>']
    # кокошник: высокий, с острым верхом, как корона
    s.append(f'<path d="M 46 44 C 44 26 58 12 80 2 C 102 12 116 26 114 44 Z" fill="#5d9ce0" stroke="#1f4f8c" stroke-width="3" stroke-linejoin="round"/>')
    s.append('<path d="M 54 43 C 53 29 64 18 80 10 C 96 18 107 29 106 43 Z" fill="#a8d0f6"/>')
    # узор: белые завитки-«капельки» по краю
    for i, (x, y) in enumerate([(58, 36), (64, 26), (72, 18), (88, 18), (96, 26), (102, 36)]):
        s.append(f'<path d="M {x} {y + 3} Q {x - 3} {y - 1} {x} {y - 4} Q {x + 3} {y - 1} {x} {y + 3} Z" fill="#ffffff" opacity="0.9"/>')
    # жемчуг по краю
    for i in range(15):
        u = i / 14
        x = 46 + (114 - 46) * u
        # точки по внешнему контуру (приближение кривой)
        k = 1 - abs(2 * u - 1)
        y = 44 - 42 * (k ** 0.75) + (2 if 0.4 < u < 0.6 else 0)
        if y > 40:
            continue
        s.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="2.2" fill="#ffffff" stroke="#1f4f8c" stroke-width="1"/>')
    # снежинка с мерцанием
    s.append(_flake(80, 30, 8.5, 2.2))
    s.append(f'<circle cx="80" cy="30" r="2.4" fill="#ffffff"/>')
    s.append(f'<path transform="translate(97 20) scale({0.35 + 0.35 * tw:.3f})" d="M 0 -7 Q 1 -1 7 0 Q 1 1 0 7 Q -1 1 -7 0 Q -1 -1 0 -7 Z" fill="#ffffff"/>')
    s.append(f'<path transform="translate(63 24) scale({0.6 - 0.35 * tw:.3f})" d="M 0 -7 Q 1 -1 7 0 Q 1 1 0 7 Q -1 1 -7 0 Q -1 -1 0 -7 Z" fill="#ffffff"/>')
    # белый мех
    s.append(f'<rect x="46" y="37" width="68" height="14" rx="7" fill="#f6f8fc" stroke="{LINE}" stroke-width="3"/>')
    s.append('<path d="M 52 47 Q 80 51 108 47" stroke="#cfdbea" stroke-width="3" fill="none" stroke-linecap="round"/>')
    for x in (58, 70, 90, 102):
        s.append(f'<circle cx="{x}" cy="42" r="1.3" fill="#9fb3cc"/>')
    s.append('</g>')
    return ''.join(s)

def hat(kind, t=0.0, swing=0.0):
    if kind == 'santa':
        return santa(swing)
    if kind == 'snow':
        return snow(t)
    return ''
