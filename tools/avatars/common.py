"""Общее для генераторов скинпаков: SVG → RGBA, RGBA → кадр GIF с прозрачностью, запись GIF."""
import io, os
import cairosvg
from PIL import Image

W = 160
NCOL = int(os.environ.get('NCOL', '64'))
MATTE = (26, 28, 34)  # фон окна — для полупрозрачных краёв

def render(svg, size=W):
    png = cairosvg.svg2png(bytestring=svg.encode(), output_width=size * 3, output_height=size * 3)
    return Image.open(io.BytesIO(png)).convert('RGBA').resize((size, size), Image.LANCZOS)

def to_gif_frame(im):
    # полупрозрачные края — на фон окна, остальное прозрачно (GIF умеет только «да/нет»)
    bg = Image.new('RGBA', im.size, MATTE + (255,))
    comp = Image.alpha_composite(bg, im)
    mask = im.split()[3].point(lambda a: 255 if a >= 96 else 0)
    pal = comp.convert('RGB').quantize(colors=NCOL, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    out = pal.copy()
    out.putpalette(pal.getpalette()[:255 * 3] + [0, 0, 0])
    transparent = Image.new('L', im.size, 255)
    out.paste(255, mask=Image.eval(mask, lambda a: 255 - a))
    out.info['transparency'] = 255
    return out

def save_gif(path, frames, durations):
    frames = [to_gif_frame(f) for f in frames]
    frames[0].save(path, save_all=True, append_images=frames[1:], duration=durations, loop=0, disposal=2, transparency=255, optimize=False)

def write_pack_json(out_dir, name):
    with open(os.path.join(out_dir, 'pack.json'), 'w', encoding='utf8') as f:
        f.write('{ "name": "%s", "author": "VoiceAssistant" }\n' % name)
