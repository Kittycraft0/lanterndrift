"""Draws the pictures for the game's page out of the game's own block textures.
usage: python render.py [icon thumb1 thumb2 thumb3] [--fast]     needs numpy, numba and Pillow
A small path tracer over a block world: sun, soft shadows, light from lanterns, one bounce, water that mirrors."""
import os, sys, math
os.environ.setdefault('NUMBA_NUM_THREADS', '4')
import numpy as np
from numba import njit, prange
from PIL import Image, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
TEX = os.path.join(HERE, '..', 'textures', 'png', 'refined')
T = 64
names, tex = [], []

def picture(name):
    if name not in names:
        im = Image.open(os.path.join(TEX, name + '.png')).convert('RGBA').resize((T, T), Image.BOX)
        a = np.asarray(im).astype(np.float32) / 255
        a = np.concatenate([a[..., :3] ** 2.2, a[..., 3:]], -1)
        names.append(name); tex.append(a)
    return names.index(name)

# kind: 0 cube, 1 see-through cube, 2 crossed plant, 3 small box (lantern), 4 water, 5 light
KINDS = [(0, 0, 0, 0)]
index = {}
def block(name, top=None, bottom=None, kind=0):
    if name not in index:
        index[name] = len(KINDS)
        KINDS.append((picture(name), picture(top or name), picture(bottom or top or name), kind))
    return index[name]

def palette():
    b = {}
    b['grass'] = block('grass_block_side', 'grass_block_top', 'dirt'); b['path'] = block('dirt_path_side', 'dirt_path_top', 'dirt')
    for n in 'dirt stone cobblestone oak_planks spruce_planks sand gravel coal_ore iron_ore gold_ore diamond_ore emerald_ore redstone_ore deepslate deepslate_tiles moss_block mossy_cobblestone stone_bricks amethyst_block bricks white_wool red_wool bookshelf'.split(): b[n] = block(n)
    b['log'] = block('oak_log', 'oak_log_top'); b['birch'] = block('birch_log', 'birch_log_top'); b['spruce_log'] = block('spruce_log', 'spruce_log_top')
    b['hay'] = block('hay_block_side', 'hay_block_top')
    for n in ('oak_leaves', 'birch_leaves', 'spruce_leaves', 'glass'): b[n] = block(n, kind=1)
    for n in ('poppy', 'dandelion', 'cornflower', 'short_grass', 'fern', 'amethyst_cluster'): b[n] = block(n, kind=2)
    b['lantern'] = block('glowstone', kind=3); b['water'] = block('water_still', kind=4)
    index['light'] = len(KINDS); KINDS.append((picture('glowstone'),) * 3 + (5,)); b['light'] = index['light']
    return b

@njit(cache=True, fastmath=True)
def sky(dx, dy, dz, sun, suncol, zen, hor):
    t = max(dy, 0.0) ** 0.5
    s = max(dx * sun[0] + dy * sun[1] + dz * sun[2], 0.0)
    g = s ** 12 * 0.35 + s ** 900 * 12
    return (hor[0] * (1 - t) + zen[0] * t + suncol[0] * g * .3, hor[1] * (1 - t) + zen[1] * t + suncol[1] * g * .3, hor[2] * (1 - t) + zen[2] * t + suncol[2] * g * .3)

@njit(cache=True, fastmath=True)
def march(W, K, X, ox, oy, oz, dx, dy, dz, far, water):
    """Gives distance, block, normal, colour and whether it shines."""
    nx, ny, nz = W.shape
    dx = dx if abs(dx) > 1e-7 else 1e-7; dy = dy if abs(dy) > 1e-7 else 1e-7; dz = dz if abs(dz) > 1e-7 else 1e-7
    # go to the edge of the world first
    t0 = 0.0; t1 = far
    for o, d, n in ((ox, dx, nx), (oy, dy, ny), (oz, dz, nz)):
        a = (0 - o) / d; b = (n - o) / d
        if a > b: a, b = b, a
        t0 = max(t0, a); t1 = min(t1, b)
    if t0 >= t1: return (-1.0, 0, 0., 0., 0., 0., 0., 0.)
    t = t0 + 1e-5
    x = min(max(int(math.floor(ox + dx * t)), 0), nx - 1); y = min(max(int(math.floor(oy + dy * t)), 0), ny - 1); z = min(max(int(math.floor(oz + dz * t)), 0), nz - 1)
    sx = 1 if dx > 0 else -1; sy = 1 if dy > 0 else -1; sz = 1 if dz > 0 else -1
    ix = abs(1 / dx); iy = abs(1 / dy); iz = abs(1 / dz)
    tx = ((x + (sx > 0)) - ox) / dx; ty = ((y + (sy > 0)) - oy) / dy; tz = ((z + (sz > 0)) - oz) / dz
    axis = 1; last = W[x, y, z] if t0 <= 0 else 0
    first = True
    while True:
        k = W[x, y, z]
        if k:
            kind = K[k, 3]
            if kind == 2 or kind == 3:
                if kind == 2:
                    best = 1e9; r = (0., 0., 0.)
                    for s in (1, -1):
                        # the plane (x-.5) = s (z-.5)
                        q = dx - s * dz
                        if abs(q) < 1e-6: continue
                        h = ((x + .5 - ox) - s * (z + .5 - oz)) / q
                        if h < 1e-3 or h > best: continue
                        px = ox + dx * h - x; py = oy + dy * h - y; pz = oz + dz * h - z
                        if px < .05 or px > .95 or py < 0 or py > 1 or pz < .05 or pz > .95: continue
                        c = X[K[k, 0], min(int((1 - py) * 64), 63), min(int(px * 64), 63)]
                        if c[3] > .5: best = h; r = (c[0], c[1], c[2])
                    if best < far: return (best, k, 0., 1., 0., r[0], r[1], r[2])
                else:
                    for part in range(3): # body, lid, ring
                        lo = (.28, .36, .44)[part]; hi = 1 - lo; b0 = (0., .5, .62)[part]; b1 = (.5, .62, .8)[part]
                        a0 = 0.0; a1 = far; ax = 0
                        for i, (o, d, l, u) in enumerate(((ox, dx, x + lo, x + hi), (oy, dy, y + b0, y + b1), (oz, dz, z + lo, z + hi))):
                            p = (l - o) / d; q = (u - o) / d
                            if p > q: p, q = q, p
                            if p > a0: a0 = p; ax = i
                            a1 = min(a1, q)
                        if a0 < a1 and a0 > 1e-3:
                            px = ox + dx * a0 - x; py = oy + dy * a0 - y; pz = oz + dz * a0 - z
                            u = pz if ax == 0 else px
                            frame = part > 0 or ax == 1 or u < .33 or u > .67 or py < .06 or py > .44
                            n = (-sx if ax == 0 else 0., -sy if ax == 1 else 0., -sz if ax == 2 else 0.)
                            if frame: return (a0, k, n[0] * 1., n[1] * 1., n[2] * 1., .09, .08, .09)
                            return (a0, -k, n[0] * 1., n[1] * 1., n[2] * 1., 7., 3.6, 1.1)
            elif not first and not (kind == 4 and (not water or last == k)) and not (kind == 1 and last == k and K[k, 0] == K[last, 0] and X[K[k, 0], 32, 32, 3] < .5):
                px = ox + dx * t - x; py = oy + dy * t - y; pz = oz + dz * t - z
                face = 0 if axis != 1 else (1 if sy < 0 else 2)
                u = pz if axis == 0 else px
                v = 1 - py if axis != 1 else pz
                c = X[K[k, face], min(max(int(v * 64), 0), 63), min(max(int(u * 64), 0), 63)]
                if kind == 0 or kind >= 4 or c[3] > .5:
                    n = (-sx if axis == 0 else 0., -sy if axis == 1 else 0., -sz if axis == 2 else 0.)
                    if kind == 5: return (t, -k, n[0] * 1., n[1] * 1., n[2] * 1., c[0] * 3.2 + 1.8, c[1] * 1.7 + .62, c[2] * .35 + .06)
                    return (t, k, n[0] * 1., n[1] * 1., n[2] * 1., c[0], c[1], c[2])
        first = False; last = k
        if tx < ty and tx < tz: x += sx; t = tx; tx += ix; axis = 0
        elif ty < tz: y += sy; t = ty; ty += iy; axis = 1
        else: z += sz; t = tz; tz += iz; axis = 2
        if x < 0 or y < 0 or z < 0 or x >= nx or y >= ny or z >= nz or t > far: return (-1.0, 0, 0., 0., 0., 0., 0., 0.)

@njit(cache=True, fastmath=True)
def direct(W, K, X, L, px, py, pz, nx, ny, nz, sun, suncol, soft, glow):
    r = g = b = 0.0
    sx = sun[0] + (np.random.random() - .5) * soft; sy = sun[1] + (np.random.random() - .5) * soft; sz = sun[2] + (np.random.random() - .5) * soft
    c = sx * nx + sy * ny + sz * nz
    if c > 0 and suncol[0] > 0 and march(W, K, X, px, py, pz, sx, sy, sz, 200.0, False)[0] < 0:
        r += suncol[0] * c; g += suncol[1] * c; b += suncol[2] * c
    # one lantern, picked at random with a chance that follows how bright it is here
    total = 0.0; pick = -1
    for i in range(len(L)):
        d2 = (L[i, 0] - px) ** 2 + (L[i, 1] - py) ** 2 + (L[i, 2] - pz) ** 2
        if d2 > 900: continue
        w = L[i, 3] / (d2 + 1)
        total += w
        if np.random.random() * total < w: pick = i
    if pick >= 0:
        lx = L[pick, 0] + (np.random.random() - .5) * .5 - px; ly = L[pick, 1] + (np.random.random() - .5) * .5 - py; lz = L[pick, 2] + (np.random.random() - .5) * .5 - pz
        d = math.sqrt(lx * lx + ly * ly + lz * lz); lx /= d; ly /= d; lz /= d
        c = max(lx * nx + ly * ny + lz * nz, 0.0) * .85 + .15
        h = march(W, K, X, px, py, pz, lx, ly, lz, d - .75, False)[0] if d > .8 else -1.0
        if h < 0: r += total * c * glow; g += total * c * glow * .56; b += total * c * glow * .2
    return r, g, b

@njit(cache=True, fastmath=True, parallel=True)
def draw(W, K, X, L, w, h, eye, right, up, ahead, zoom, sun, suncol, zen, hor, soft, glow, mist, ambient, spp):
    out = np.zeros((h, w, 3), np.float32)
    for j in prange(h):
        np.random.seed(j + 7)
        for i in range(w):
            R = G = B = 0.0
            for s in range(spp):
                a = (i + np.random.random() - w / 2) / h * 2 * zoom; b = (h / 2 - j - np.random.random()) / h * 2 * zoom
                dx = ahead[0] + right[0] * a + up[0] * b; dy = ahead[1] + right[1] * a + up[1] * b; dz = ahead[2] + right[2] * a + up[2] * b
                n = math.sqrt(dx * dx + dy * dy + dz * dz); dx /= n; dy /= n; dz /= n
                ox, oy, oz = eye[0], eye[1], eye[2]
                mr = mg = mb = 1.0; way = 0.0; r = g = c = 0.0; wet = True
                for bounce in range(4):
                    t, k, nx, ny, nz, cr, cg, cb = march(W, K, X, ox, oy, oz, dx, dy, dz, 300.0, wet)
                    if t < 0:
                        q = sky(dx, dy, dz, sun, suncol, zen, hor)
                        r += mr * q[0]; g += mg * q[1]; c += mb * q[2]; break
                    way += t
                    f = 1 - math.exp(-way * mist)
                    r += mr * f * hor[0]; g += mg * f * hor[1]; c += mb * f * hor[2]
                    mr *= 1 - f; mg *= 1 - f; mb *= 1 - f
                    if k < 0: r += mr * cr; g += mg * cg; c += mb * cb; break
                    px = ox + dx * t + nx * 1e-3; py = oy + dy * t + ny * 1e-3; pz = oz + dz * t + nz * 1e-3
                    if K[k, 3] == 4:
                        cosine = abs(dx * nx + dy * ny + dz * nz); mirror = .04 + .96 * (1 - cosine) ** 5
                        if ny > .5 and np.random.random() < mirror + .12:
                            wob = .035 * math.sin(px * 5 + pz * 3); wob2 = .035 * math.cos(pz * 6 - px * 2)
                            dy = -dy; dx += wob; dz += wob2; ox, oy, oz = px, py, pz; mr *= .95; mg *= .97
                        else:
                            ox = px - nx * 2e-3; oy = py - ny * 2e-3; oz = pz - nz * 2e-3; wet = False
                            mr *= .30 + cr * .3; mg *= .62 + cg * .3; mb *= .78 + cb * .25
                        continue
                    lr, lg, lb = direct(W, K, X, L, px, py, pz, nx, ny, nz, sun, suncol, soft, glow)
                    # light from everywhere: one ray over the half sphere, and what it hits gives its colour back
                    z1 = np.random.random() * 2 - 1; ph = np.random.random() * 6.2832; q1 = math.sqrt(1 - z1 * z1)
                    ex = nx + q1 * math.cos(ph) * .999; ey = ny + z1 * .999; ez = nz + q1 * math.sin(ph) * .999
                    e = math.sqrt(ex * ex + ey * ey + ez * ez); ex /= e; ey /= e; ez /= e
                    t2, k2, mx, my, mz, c2r, c2g, c2b = march(W, K, X, px, py, pz, ex, ey, ez, 60.0, False)
                    if t2 < 0:
                        u = max(ey, 0.0) ** .5
                        if ey > -.1: lr += hor[0] * (1 - u) + zen[0] * u; lg += hor[1] * (1 - u) + zen[1] * u; lb += hor[2] * (1 - u) + zen[2] * u
                    elif k2 > 0:
                        l2 = direct(W, K, X, L, px + ex * t2 + mx * 1e-3, py + ey * t2 + my * 1e-3, pz + ez * t2 + mz * 1e-3, mx, my, mz, sun, suncol, soft, glow)
                        lr += c2r * l2[0]; lg += c2g * l2[1]; lb += c2b * l2[2]
                    r += mr * cr * (lr + ambient[0]); g += mg * cg * (lg + ambient[1]); c += mb * cb * (lb + ambient[2])
                    break
                # single bright samples would leave specks
                R += min(r, 6.0); G += min(g, 6.0); B += min(c, 6.0)
            out[j, i, 0] = R / spp; out[j, i, 1] = G / spp; out[j, i, 2] = B / spp
    return out

rng = np.random.default_rng(4)

def tree(W, b, x, y, z, tall=5, log='log', leaves='oak_leaves', wide=2):
    for i in range(tall - 2, tall + 2):
        r = wide if i < tall else wide - 1
        for dx in range(-r, r + 1):
            for dz in range(-r, r + 1):
                if abs(dx) == r and abs(dz) == r and rng.random() < .6: continue
                p = (x + dx, y + i, z + dz)
                if all(0 <= q < s for q, s in zip(p, W.shape)) and W[p] == 0: W[p] = b[leaves]
    W[x, y:y + tall, z] = b[log]

def house(W, b, x, y, z, w, d, h, wall='oak_planks', post='log', roof='spruce_planks', glow=False):
    """The door looks towards smaller z, the ridge runs along x."""
    W[x:x + w, y - 1, z:z + d] = b['cobblestone']
    W[x:x + w, y:y + h, z:z + d] = b[wall]
    W[x + 1:x + w - 1, y:y + h, z + 1:z + d - 1] = 0
    for px in (x, x + w - 1):
        for pz in (z, z + d - 1): W[px, y:y + h, pz] = b[post]
    pane = b['light'] if glow else b['glass']
    for wx in range(x + 2, x + w - 2, 3): W[wx, y + 1:y + 3, z] = pane; W[wx, y + 1:y + 3, z + d - 1] = pane
    W[x, y + 1:y + 3, z + d // 2] = pane; W[x + w - 1, y + 1:y + 3, z + d // 2] = pane
    door = x + w // 2; W[door, y:y + 2, z] = 0
    W[door - 1, y + 2, z - 1] = b['lantern']
    for i in range((d + 3) // 2):
        zs = (z - 1 + i, z + d - i)
        W[x - 1:x + w + 1, y + h + i, zs[0]] = b[roof]; W[x - 1:x + w + 1, y + h + i, zs[1]] = b[roof]
        for q in range(zs[0] + 1, zs[1]): W[x, y + h + i, q] = b[wall]; W[x + w - 1, y + h + i, q] = b[wall]
    return door


def ground(n, b, river=None, base=12, bumps=3.0, seed=2):
    g = np.random.default_rng(seed); W = np.zeros((n, 52, n), np.int32)
    xs, zs = np.meshgrid(np.arange(n), np.arange(n), indexing='ij')
    H = np.zeros((n, n))
    for f in (.05, .09, .17):
        p = g.random(4) * 7; H += np.sin(xs * f + p[0]) * np.cos(zs * f * 1.1 + p[1]) * .055 / f
    H = base + H * bumps / 1.8
    if river is not None:
        d = np.abs(xs - river(zs)); H = np.where(d < 9, np.minimum(H, base - 4 + np.maximum(d - 3, 0) * .75), H)
    return W, H, xs, zs

def fill(W, H, b, sea):
    H = np.round(H).astype(int)
    for x in range(W.shape[0]):
        for z in range(W.shape[2]):
            t = H[x, z]; W[x, :t, z] = b['dirt']; W[x, :t - 3, z] = b['stone']
            W[x, t, z] = b['sand'] if t <= sea else b['grass']
            if t < sea: W[x, t + 1:sea + 1, z] = b['water']
    return H

def plants(W, H, b, n, sea, seed=5):
    g = np.random.default_rng(seed)
    kinds = ['short_grass'] * 7 + ['poppy', 'dandelion', 'cornflower', 'fern']
    for _ in range(n):
        x, z = g.integers(0, W.shape[0]), g.integers(0, W.shape[2]); t = H[x, z]
        if t > sea and W[x, t, z] == b['grass'] and W[x, t + 1, z] == 0: W[x, t + 1, z] = b[kinds[g.integers(len(kinds))]]

def lights(W, b, strength=1.0):
    out = [(x + .5, y + .3, z + .5, strength) for x, y, z in np.argwhere(W == b['lantern'])]
    pick = np.argwhere(W == b['light'])
    out += [(x + .5, y + .5, z - .2, strength * .6) for x, y, z in pick[::max(1, len(pick) // 60)]]
    return np.array(out or [(0, -500, 0, 0.)], np.float64)

def village(b, evening=False):
    river = lambda z: 60 + 7 * np.sin(z * .07)
    W, H, xs, zs = ground(112, b, river, 13, 2.2)
    flat = lambda x0, x1, z0, z1, y: H.__setitem__((slice(x0, x1), slice(z0, z1)), y)
    flat(24, 48, 34, 56, 14); flat(74, 92, 44, 62, 14); flat(28, 44, 66, 82, 15)
    H = fill(W, H, b, 11)
    # the way: along the houses and over the bridge
    for x in range(14, 100):
        z = int(31 + 1.6 * math.sin(x * .16)) if x < 72 else int(40 + 1.5 * math.sin(x * .2))
        if 66 <= x < 76: z = 31 + int((x - 66) * .9)
        for q in range(z, z + 3):
            t = H[x, q]
            if t > 12: W[x, t, q] = b['path']; W[x, t + 1:t + 3, q] = 0
            else: W[x, 13, q] = b['spruce_planks']
        if x % 9 == 3:
            t = max(H[x, z - 1], 13); W[x, t, z - 1] = b['spruce_log']; W[x, t + 1, z - 1] = b['spruce_log']; W[x, t + 2, z - 1] = b['lantern']
    house(W, b, 28, 15, 36, 11, 8, 4, glow=evening); house(W, b, 76, 15, 46, 10, 8, 5, 'white_wool', 'spruce_log', 'bricks', evening)
    house(W, b, 30, 16, 68, 10, 8, 4, 'spruce_planks', 'spruce_log', 'deepslate_tiles', evening)
    W[42:45, 15, 37:39] = b['hay']; W[43, 16, 37] = b['hay']
    g = np.random.default_rng(11)
    for _ in range(420):
        x, z = g.integers(3, 109), g.integers(3, 109); t = H[x, z]
        near = z < 30 and 22 < x < 90
        if t <= 11 or near or W[x, t, z] != b['grass'] or W[max(x - 3, 0):x + 4, t + 1:t + 7, max(z - 3, 0):z + 4].any(): continue
        k = g.integers(4)
        if k < 2: tree(W, b, x, t + 1, z, int(g.integers(5, 8)))
        elif k == 2: tree(W, b, x, t + 1, z, int(g.integers(6, 9)), 'birch', 'birch_leaves')
        else: tree(W, b, x, t + 1, z, int(g.integers(6, 9)), 'spruce_log', 'spruce_leaves')
    plants(W, H, b, 1500, 11)
    return W

def cave(b):
    n = 80; W = np.zeros((n, 52, n), np.int32); g = np.random.default_rng(9)
    x, y, z = np.meshgrid(np.arange(n), np.arange(52), np.arange(n), indexing='ij')
    W[:] = b['stone']; W[y < 12] = b['deepslate']
    hollow = np.zeros(W.shape, bool)
    for cx, cy, cz, rx, ry, rz in ((40, 20, 18, 24, 12, 20), (30, 21, 40, 17, 11, 16), (54, 19, 42, 15, 9, 15), (40, 24, 58, 15, 12, 13)):
        d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2
        hollow |= d + .13 * np.sin(x * .9 + y * .5) * np.cos(z * .8 - y * .6) < 1
    for name, count in (('coal_ore', 260), ('iron_ore', 200), ('gold_ore', 130), ('diamond_ore', 110), ('emerald_ore', 60), ('redstone_ore', 90), ('gravel', 60), ('mossy_cobblestone', 160)):
        for _ in range(count * 4):
            p = g.integers(2, (n - 3, 49, n - 3)); W[p[0]:p[0] + g.integers(1, 3), p[1]:p[1] + g.integers(1, 3), p[2]:p[2] + g.integers(1, 3)] = b[name]
    W[hollow] = 0; W[hollow & (y < 12)] = b['stone']; pool = hollow & (y <= 12) & (((x - 47) / 11) ** 2 + ((z - 33) / 9) ** 2 < 1); W[pool] = b['water']; W[(x > 34) & (x < 60) & (y == 9) & (z > 22) & (z < 44)] = b['sand']
    floor = lambda px, pz: next((q for q in range(8, 40) if W[px, q, pz] == 0), None)
    for _ in range(260):
        px, pz = g.integers(18, 62), g.integers(8, 66); q = floor(px, pz)
        if q and W[px, q - 1, pz] not in (0, b['water']):
            W[px, q - 1, pz] = b['moss_block']
            if g.random() < .3: W[px, q, pz] = b['fern']
    for px, pz in ((28, 24), (34, 34), (24, 40), (33, 50), (42, 58), (58, 40), (60, 28), (47, 47), (37, 20), (52, 18)):
        q = floor(px, pz)
        if q: W[px, q - 1, pz] = b['cobblestone']; W[px, q, pz] = b['lantern']
    for px, pz in ((57, 34), (58, 36), (56, 37), (59, 34), (57, 38)):
        q = floor(px, pz)
        if q: W[px, q, pz] = b['amethyst_block']; W[px, q + 1, pz] = b['amethyst_cluster']
    return W

def island(b):
    n = 40; W = np.zeros((n, 52, n), np.int32); g = np.random.default_rng(3); c = 20
    for x in range(n):
        for z in range(n):
            d = math.hypot(x - c, z - c) + g.random() * 1.0
            if d < 11.5:
                deep = int((11.5 - d) * .95 + g.random() * 1.5)
                W[x, 14 - deep:15, z] = b['stone']; W[x, max(14 - deep, 11):14, z] = b['dirt']; W[x, 14, z] = b['grass']
    L = b['deepslate_tiles']
    W[c - 4:c + 5, 15, c - 4:c + 5] = L
    W[c - 3:c + 4, 16:24, c - 3:c + 4] = b['light']
    for x in (c - 4, c + 4):
        for z in (c - 4, c + 4): W[x, 15:25, z] = L
    W[c - 4:c + 5, 24, c - 4:c + 5] = L; W[c - 3:c + 4, 25, c - 3:c + 4] = L; W[c - 1:c + 2, 26, c - 1:c + 2] = L
    W[c - 1, 27:29, c] = L; W[c + 1, 27:29, c] = L; W[c - 1:c + 2, 29, c] = L
    tree(W, b, c + 8, 15, c + 1, 5); 
    for x, z, k in ((13, 14, 'poppy'), (15, 12, 'dandelion'), (12, 17, 'cornflower'), (18, 11, 'short_grass'), (22, 11, 'poppy'), (25, 13, 'short_grass'), (11, 20, 'short_grass'), (16, 13, 'short_grass'), (24, 12, 'dandelion')):
        if W[x, 14, z] == b['grass'] and W[x, 15, z] == 0: W[x, 15, z] = b[k]
    return W

DAY = dict(sun=(-.45, .62, -.55), suncol=(3.1, 2.75, 2.2), zen=(.22, .48, 1.0), hor=(.72, .86, 1.0), glow=2.0, mist=.0028, ambient=(.05, .06, .08))
GOLD = dict(sun=(-.62, .42, -.6), suncol=(3.0, 2.0, 1.15), zen=(.30, .42, .82), hor=(1.0, .72, .5), glow=3.0, mist=.0025, ambient=(.08, .07, .09))
NIGHTFALL = dict(sun=(-.62, .5, -.6), suncol=(2.4, 1.7, 1.2), zen=(.10, .14, .50), hor=(.36, .30, .72), glow=3.0, mist=.001, ambient=(.10, .09, .14))
DUSK = dict(sun=(.55, .20, .75), suncol=(1.5, .75, .45), zen=(.16, .22, .58), hor=(1.0, .55, .48), glow=20.0, mist=.003, ambient=(.10, .09, .16))
CAVE = dict(sun=(0, 1, 0), suncol=(0, 0, 0), zen=(.2, .3, .5), hor=(.16, .2, .3), glow=75.0, mist=.0015, ambient=(.30, .33, .45))
SHOTS = {
    'icon': (island, (512, 512), (5, 27, -10), (20.6, 19.6, 20), .47, NIGHTFALL, None),
    'thumb1': (village, (1920, 1080), (48, 27, 3), (56, 17.5, 40), .62, DAY, ('One world, two games', 11, 'top')),
    'thumb2': (lambda b: village(b, True), (1920, 1080), (29, 20.5, 17), (45, 16.3, 40), .66, DUSK, ('Build together, live', 7, 'bottom')),
    'thumb3': (cave, (1920, 1080), (38, 19, 13), (45, 14.5, 36), .74, CAVE, ('Mine, craft, explore', 7, 'bottom')),
}

LETTERS = {' ': '0' * 35, ',': '00000 00000 00000 00000 00110 00100 01000', 'O': '01110 10001 10001 10001 10001 10001 01110', 'B': '11110 10001 10001 11110 10001 10001 11110', 'M': '10001 11011 10101 10101 10001 10001 10001',
    'a': '00000 00000 01110 00001 01111 10001 01111', 'b': '10000 10000 11110 10001 10001 10001 11110', 'c': '00000 00000 01110 10001 10000 10001 01110', 'd': '00001 00001 01111 10001 10001 10001 01111', 'e': '00000 00000 01110 10001 11111 10000 01110',
    'f': '00110 01000 11100 01000 01000 01000 01000', 'g': '00000 01111 10001 10001 01111 00001 01110', 'h': '10000 10000 11110 10001 10001 10001 10001', 'i': '00100 00000 01100 00100 00100 00100 01110', 'l': '01100 00100 00100 00100 00100 00100 01110',
    'm': '00000 00000 11010 10101 10101 10101 10101', 'n': '00000 00000 11110 10001 10001 10001 10001', 'o': '00000 00000 01110 10001 10001 10001 01110', 'p': '00000 11110 10001 10001 11110 10000 10000', 'r': '00000 00000 10110 11001 10000 10000 10000',
    's': '00000 00000 01111 10000 01110 00001 11110', 't': '01000 01000 11100 01000 01000 01001 00110', 'u': '00000 00000 10001 10001 10001 10011 01101', 'v': '00000 00000 10001 10001 10001 01010 00100', 'w': '00000 00000 10001 10001 10101 10101 01010', 'x': '00000 00000 10001 01010 00100 01010 10001'}

def write(im, words, size, where):
    """Letters of our own, five by seven dots."""
    low = lambda l: l in 'gp,'  # these hang below the line
    mask = np.concatenate([np.pad(np.array([int(c) for c in LETTERS[l].replace(' ', '')]).reshape(7, 5), ((2, 0) if low(l) else (1, 1), (0, 1))) for l in words], 1)
    m = Image.fromarray((mask * 255).astype(np.uint8)).resize((mask.shape[1] * size, 9 * size), Image.NEAREST)
    x = (im.width - m.width) // 2; y = 80 if where == 'top' else im.height - 80 - m.height
    big = Image.new('L', im.size); big.paste(m, (x, y))
    glow = big.filter(ImageFilter.GaussianBlur(size * 2.2)).point(lambda v: min(255, int(v * 1.5)))
    im.paste((22, 26, 48), mask=glow.point(lambda v: int(v * .75)))
    low = Image.new('L', im.size); low.paste(m, (x, y + max(2, size // 2))); im.paste((92, 52, 18), mask=low)
    im.paste((255, 238, 190), mask=big)

def main():
    fast = '--fast' in sys.argv; wanted = [a for a in sys.argv[1:] if a in SHOTS] or list(SHOTS)
    b = palette()
    for name in wanted:
        build, (w, h), eye, target, zoom, light, words = SHOTS[name]
        W = build(b); K = np.array(KINDS, np.int32); X = np.stack(tex).astype(np.float32)
        if fast: w //= 3; h //= 3
        eye = np.array(eye, float); f = np.array(target, float) - eye; f /= np.linalg.norm(f)
        r = np.cross((0, 1, 0), f); r /= np.linalg.norm(r); u = np.cross(f, r)
        s = np.array(light['sun'], float); s /= np.linalg.norm(s)
        c = lambda k: np.array(light[k], float)
        im = draw(W, K, X, lights(W, b), w, h, eye, r, u, f, zoom, s, c('suncol'), c('zen'), c('hor'), .06, light['glow'], light['mist'], c('ambient'), 12 if fast else (160 if name == 'icon' else 44))
        im = im * .62
        im = np.clip(im * (2.51 * im + .03) / (im * (2.43 * im + .59) + .14), 0, 1) ** (1 / 2.2)
        im = Image.fromarray((im * 255 + .5).astype(np.uint8))
        # a soft shine round what is bright
        shine = im.point(lambda v: max(0, v - 215) * 4).filter(ImageFilter.GaussianBlur(w / 90))
        im = Image.fromarray(np.clip(np.asarray(im).astype(int) + np.asarray(shine) * .35, 0, 255).astype(np.uint8))
        if words: write(im, words[0], max(2, words[1] // (3 if fast else 1)), words[2])
        im.save(os.path.join(HERE, name + ('.fast' if fast else '') + '.png'), optimize=True); print(name, 'done', flush=True)

main()
