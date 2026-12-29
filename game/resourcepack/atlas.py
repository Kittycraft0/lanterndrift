"""Where on a picture Minecraft's block models look for each side: only this layout is read from the game's files."""
import collections, json

A = 'assets/minecraft/'


def layout(jar):
    """picture name -> [(side, x0, y0, x1, y1, axis)], in sixteenths of the picture."""
    raw = {n[len(A) + 7:-5]: json.loads(jar.read(n)) for n in jar.namelist() if n.startswith(A + 'models/block/') and n.endswith('.json')}
    out = collections.defaultdict(set)
    for name in raw:
        textures, elements, at = {}, None, name
        while at in raw:
            m = raw[at]
            textures = {**m.get('textures', {}), **textures}
            elements = elements or m.get('elements')
            at = m.get('parent', '').replace('minecraft:', '')
        for e in elements or []:
            for side, face in e.get('faces', {}).items():
                ref = face['texture']
                for _ in range(9):
                    if isinstance(ref, dict):
                        ref = ref.get('sprite')
                    if isinstance(ref, str) and ref.startswith('#'):
                        ref = textures.get(ref[1:])
                if not isinstance(ref, str) or ref.startswith('#'):
                    continue
                f, t = e['from'], e['to']
                uv = face.get('uv') or {'up': [f[0], f[2], t[0], t[2]], 'down': [f[0], 16 - t[2], t[0], 16 - f[2]], 'north': [16 - t[0], 16 - t[1], 16 - f[0], 16 - f[1]],
                                        'south': [f[0], 16 - t[1], t[0], 16 - f[1]], 'west': [f[2], 16 - t[1], t[2], 16 - f[1]], 'east': [16 - t[2], 16 - t[1], 16 - f[2], 16 - f[1]]}[side]
                out[ref.replace('minecraft:', '').split('/')[-1]].add((side, min(uv[0], uv[2]), min(uv[1], uv[3]), max(uv[0], uv[2]), max(uv[1], uv[3])))
    return {k: sorted(v) for k, v in out.items()}


def paint(name, size, places, art, planks):
    """Our own picture for something that is wrapped around a model: a material everywhere, and an edge around each side.
    art: gives one of our drawings by name; planks: gives the planks of a kind of wood."""
    import re
    from PIL import Image
    w, h = size
    wood = re.fullmatch(r'(.+?)_(hanging_sign|sign|shelf)', name)
    if wood:
        tile = planks(wood[1])
    elif 'tentacles' in name:
        tile = art(name.replace('tentacles', 'top'))
    elif name == 'straw_bed':
        tile = art('straw_bed_particle')
    else:
        tile = art('shelf_mushroom_particle')
    if tile is None:
        return None
    tile = tile.convert('RGBA').resize((16, 16), Image.NEAREST)
    im = Image.new('RGBA', size)
    for y in range(0, h, 16):
        for x in range(0, w, 16):
            im.paste(tile, (x, y))
    px = im.load()

    def shade(x, y, f):
        if 0 <= x < w and 0 <= y < h:
            p = px[x, y]
            px[x, y] = tuple(min(255, int(c * f)) for c in p[:3]) + (p[3],)

    boxes = {tuple(round(v * s / 16) for v, s in zip(p[1:], (w, h, w, h))): p[0] for p in places}
    for (x0, y0, x1, y1), side in boxes.items():
        if name.endswith('hanging_sign') and x1 - x0 == 3 and side in ('north', 'south'):  # its chains
            for y in range(y0, y1):
                for x in range(x0, x1):
                    link = (x - x0 == 1) == ((y - y0) % 3 == 2)
                    px[x, y] = (92, 96, 112, 255) if link else (0, 0, 0, 0)
            continue
        if name.startswith('shelf_mushroom') and side not in ('up', 'down'):  # the pale rim
            for y in range(y0, y1):
                for x in range(x0, x1):
                    shade(x, y, 1.18)
        if x1 - x0 >= 4 and y1 - y0 >= 4:
            for x in range(x0, x1):
                shade(x, y0, 1.12); shade(x, y1 - 1, 0.74)
            for y in range(y0 + 1, y1 - 1):
                shade(x0, y, 1.06); shade(x1 - 1, y, 0.8)
    if name.endswith('_shelf'):
        front = art(name)
        if front:
            im.paste(front.convert('RGBA').resize((w // 2, h // 2), Image.NEAREST), (0, 0))
    return im
