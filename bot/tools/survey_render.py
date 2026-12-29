"""Render logs/survey.json (written by worlds/minecraft/survey.js) as a top-down map.

python tools/survey_render.py [logs/survey.json] [out_prefix]
Writes <out>_top.png (canopy view), <out>_ground.png (ground under the trees, coloured by depth below the estate
centre, chests, deaths and bots marked) and prints chest and death counts by height band.
"""
import json, sys, collections
from PIL import Image, ImageDraw

src = sys.argv[1] if len(sys.argv) > 1 else 'logs/survey.json'
out = sys.argv[2] if len(sys.argv) > 2 else 'logs/survey'
d = json.load(open(src))
names, cols, R, C = d['names'], d['cols'], d['R'], d['center']
S = 4  # pixels per block
N = 2 * R + 1

def colour(n):
    rules = [('water', (50, 90, 200)), ('lava', (240, 110, 20)), ('leaves', (40, 110, 35)), ('_log', (100, 75, 40)),
             ('grass_block', (95, 160, 60)), ('farmland', (120, 80, 40)), ('wheat', (210, 190, 70)), ('dirt', (130, 95, 60)),
             ('sand', (220, 210, 150)), ('gravel', (130, 125, 120)), ('cobblestone', (115, 115, 115)), ('stone', (140, 140, 140)),
             ('andesite', (150, 150, 150)), ('diorite', (200, 200, 200)), ('granite', (160, 110, 90)), ('deepslate', (70, 70, 75)),
             ('chest', (230, 150, 30)), ('planks', (180, 140, 85)), ('crafting_table', (160, 100, 50)), ('furnace', (90, 90, 90)),
             ('torch', (255, 230, 90)), ('fence', (150, 110, 70)), ('snow', (240, 240, 250))]
    for k, c in rules:
        if k in n:
            return c
    return (170, 100, 170)

def shade(c, f):
    return tuple(max(0, min(255, int(v * f))) for v in c)

for mode in ('top', 'ground'):
    img = Image.new('RGB', (N * S, N * S), (0, 0, 0))
    px = ImageDraw.Draw(img)
    for zi, row in enumerate(cols):
        for xi, cell in enumerate(row):
            if not cell:
                continue
            ti, ty, gi, gy = cell
            if mode == 'top':
                n, y = names[ti], ty
            else:
                if gi < 0:
                    continue
                n, y = names[gi], gy
            f = 1 + (y - C['y']) * 0.025
            f = max(0.35, min(1.4, f))
            px.rectangle([xi * S, zi * S, xi * S + S - 1, zi * S + S - 1], fill=shade(colour(n), f))
    if mode == 'ground':
        own = {tuple(p) for p in d.get('farmChests', [])}
        for x, y, z in d['chests']:
            xi, zi = x - C['x'] + R, z - C['z'] + R
            if 0 <= xi < N and 0 <= zi < N:
                c = (0, 255, 255) if (x, y, z) in own else (255, 60, 0)
                px.rectangle([xi * S, zi * S, xi * S + S - 1, zi * S + S - 1], outline=c)
        for dd in d.get('deaths', []):
            xi, zi = dd['x'] - C['x'] + R, dd['z'] - C['z'] + R
            if 0 <= xi < N and 0 <= zi < N:
                px.line([xi * S, zi * S, xi * S + S, zi * S + S], fill=(255, 0, 255))
                px.line([xi * S + S, zi * S, xi * S, zi * S + S], fill=(255, 0, 255))
        for b in d.get('bots', []):
            xi, zi = b['x'] - C['x'] + R, b['z'] - C['z'] + R
            if 0 <= xi < N and 0 <= zi < N:
                px.ellipse([xi * S - 4, zi * S - 4, xi * S + 4, zi * S + 4], outline=(255, 255, 255), width=2)
                px.text((xi * S + 6, zi * S - 6), b['name'].replace('QwenVoyager', 'QV'), fill=(255, 255, 255))
        cx = R * S
        px.line([cx - 6, cx, cx + 6, cx], fill=(255, 255, 0)); px.line([cx, cx - 6, cx, cx + 6], fill=(255, 255, 0))
    img.save(f'{out}_{mode}.png')

band = lambda y: f'{(y - C["y"]) // 10 * 10:+d}'
cb = collections.Counter(band(y) for _, y, _ in d['chests'])
db = collections.Counter(band(x['y']) for x in d.get('deaths', []))
causes = collections.Counter(x.get('cause', '?') for x in d.get('deaths', []))
print(f"survey {d['at']} by {d['by']} centre {C} R={R}: {len(d['chests'])} chests ({len(d.get('farmChests', []))} farm), {len(d.get('deaths', []))} deaths")
print('chests by height vs centre:', dict(sorted(cb.items())))
print('deaths by height vs centre:', dict(sorted(db.items())))
print('death causes:', causes.most_common(8))
print(f'wrote {out}_top.png {out}_ground.png')
