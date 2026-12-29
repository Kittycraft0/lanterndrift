# Draws the bots' skins (64x64, classic arms) and a preview sheet. python tools/make_skins.py
import os, random
from PIL import Image, ImageDraw
OUT = os.path.join(os.path.dirname(__file__), '..', 'skins')
# part -> (u, v of the box, width, height, depth, u, v of its outer layer)
PARTS = {'head': (0, 0, 8, 8, 8, 32, 0), 'body': (16, 16, 8, 12, 4, 16, 32), 'rarm': (40, 16, 4, 12, 4, 40, 32), 'larm': (32, 48, 4, 12, 4, 48, 48), 'rleg': (0, 16, 4, 12, 4, 0, 32), 'lleg': (16, 48, 4, 12, 4, 0, 48)}
def faces(p, outer=False):
    u, v, w, h, d, ou, ov = PARTS[p]
    if outer: u, v = ou, ov
    return {'top': (u + d, v, w, d), 'bottom': (u + d + w, v, w, d), 'right': (u, v + d, d, h), 'front': (u + d, v + d, w, h), 'left': (u + d + w, v + d, d, h), 'back': (u + d + w + d, v + d, w, h)}
def hexa(c): c = c.lstrip('#'); return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))
class Skin:
    def __init__(s, seed): s.im = Image.new('RGBA', (64, 64), (0, 0, 0, 0)); s.r = random.Random(seed)
    def px(s, p, f, x, y, c, outer=False, n=0):
        u, v, w, h = faces(p, outer)[f]
        if 0 <= x < w and 0 <= y < h:
            k = s.r.randint(-n, n); s.im.putpixel((u + x, v + y), tuple(max(0, min(255, a + k)) for a in hexa(c)) + (255,))
    def fill(s, p, c, fs=('top', 'bottom', 'right', 'front', 'left', 'back'), ys=None, xs=None, outer=False, n=5):
        for f in fs:
            _, _, w, h = faces(p, outer)[f]
            for y in (ys if ys is not None else range(h)):
                for x in (xs if xs is not None else range(w)): s.px(p, f, x, y, c, outer, n)
    def rows(s, p, f, x0, y0, art, pal, outer=False, n=3):
        for y, row in enumerate(art):
            for x, ch in enumerate(row):
                if ch in pal: s.px(p, f, x0 + x, y0 + y, pal[ch], outer, n)
SIDES4 = ('right', 'front', 'left', 'back')
def both(k): return [q + k for q in 'rl']

def knight():  # SirDies_A_Lot: 746 lives, one good eye, a bandage, and his own tombstone on the tabard
    s = Skin(1); st, dk, sk = '#a9b0ba', '#6d7480', '#f0c7a0'
    s.fill('head', sk); s.fill('head', '#5a3a22', ('top', 'back')); s.fill('head', '#5a3a22', ('right', 'left'), range(0, 4))
    s.rows('head', 'front', 0, 0, ['bbbbbbbb', 'wwwwwwww', 'swwwwwws', 'xsxsswes', 'sxssswes', 'xsxsnsss', 'dssmmmsd', 'sddsssds'], {'b': '#5a3a22', 'w': '#f3efe2', 's': sk, 'x': '#1c1c24', 'e': '#3a6fc4', 'n': '#d9a679', 'm': '#8c4a3c', 'd': '#c79a78'})
    s.px('head', 'front', 5, 1, '#c23b3b')  # a spot come through the bandage
    s.fill('head', st, ('top', 'back'), outer=True); s.fill('head', st, ('right', 'left'), outer=True, ys=range(0, 7)); s.fill('head', dk, ('right', 'left', 'back'), ys=[3], outer=True)
    s.fill('head', st, ('front',), ys=[0], outer=True); s.fill('head', dk, ('front',), ys=range(1, 8), xs=[0, 7], outer=True)
    s.fill('head', '#c8283c', ('top',), xs=[3, 4], outer=True, n=12); s.fill('head', '#c8283c', ('back',), xs=[3, 4], ys=range(0, 7), outer=True, n=12); s.px('head', 'front', 3, 0, '#c8283c', True); s.px('head', 'front', 4, 0, '#c8283c', True)
    s.fill('body', dk, n=10)
    s.fill('body', '#ece7d8', ('front', 'back'), xs=range(1, 7)); s.fill('body', '#7a4a26', SIDES4, ys=[9]); s.px('body', 'front', 3, 9, '#e0b43c'); s.px('body', 'front', 4, 9, '#e0b43c')
    s.rows('body', 'front', 1, 1, ['.gggg.', 'gggggg', 'gkgkgg', 'ggkggg', 'gkgkgg', 'gggggg', 'vvvvvv'], {'g': '#8d929b', 'k': '#3c3f47', 'v': '#5d9c46'})
    s.rows('body', 'back', 1, 2, ['.....r', '....r.', 'r..r..', '.rr...'], {'r': '#c8283c'})
    for a in both('arm'): s.fill(a, st, n=8); s.fill(a, dk, SIDES4, ys=[4, 8]); s.fill(a, '#5b4030', SIDES4, ys=[10, 11]); s.fill(a, '#5b4030', ('bottom',)); s.fill(a, '#c0c7d1', ('top',)); s.fill(a, '#c0c7d1', SIDES4, ys=[0, 1], outer=True)
    s.fill('larm', '#f3efe2', SIDES4, ys=[6, 7])
    for l in both('leg'): s.fill(l, dk, n=8); s.fill(l, st, ('front',), ys=[4, 5], xs=[1, 2]); s.fill(l, st, SIDES4, ys=range(8, 12))
    s.fill('lleg', '#7a4a26', SIDES4, ys=range(8, 12)); s.fill('lleg', '#7a4a26', ('bottom',))  # one boot was in a chest somewhere
    return s

def loaf():  # Loafayette: a loaf of bread in the coat of a general
    s = Skin(2); cr, cd, lt, nv, gd = '#d79a4e', '#a9682c', '#f3d79c', '#26376e', '#e6bd4a'
    s.fill('head', cr, n=9); s.fill('head', cd, ('top',), n=9); s.fill('head', cd, SIDES4, ys=[0], n=8); s.fill('head', '#e8b56a', ('front',), ys=range(2, 8), xs=range(1, 7), n=5)
    for f in ('right', 'left', 'back'):
        for k in (1, 4, 7): s.px('head', f, k, 1, lt); s.px('head', f, k - 1, 2, lt)
    s.rows('head', 'front', 0, 2, ['.bb..bb.', '.we..ew.', '.we..ew.', 'p......p', 'p.m..m.p', '...mm...'], {'b': '#7c4517', 'w': '#ffffff', 'e': '#3b2314', 'p': '#ee8f77', 'm': '#7c3b1c'}, n=0)
    s.fill('head', nv, ('top',), outer=True, n=4); s.fill('head', nv, SIDES4, ys=[0, 1], outer=True, n=4); s.fill('head', gd, SIDES4, ys=[1], outer=True, n=4)  # hat with a gold edge
    s.rows('head', 'right', 2, 0, ['rwbb', 'rwb.'], {'r': '#d8343f', 'w': '#ffffff', 'b': '#3e6bd6'}, True, 0)
    s.fill('body', nv, n=5); s.rows('body', 'front', 0, 0, ['ynwwwwny', 'nnwwwwnn', 'gnnwwnng', 'nnlwwlnn', 'gnlwwlng', 'nnlwwlnn', 'gnlwwlng', 'nnlwwlnn', 'rrrrrrrr', 'nnlllln.', 'nnnllnnn', 'nnnllnnn'], {'n': nv, 'w': '#ffffff', 'g': gd, 'l': '#efe6cf', 'y': gd, 'r': '#c03a3a'})
    s.fill('body', '#c03a3a', ('right', 'left', 'back'), ys=[8])
    for a in both('arm'): s.fill(a, nv, n=5); s.fill(a, gd, ('top',), n=10); s.fill(a, gd, SIDES4, ys=[0, 1], outer=True, n=14); s.fill(a, '#c03a3a', SIDES4, ys=[8, 9]); s.fill(a, cr, SIDES4, ys=[10, 11], n=8); s.fill(a, cr, ('bottom',))
    for l in both('leg'): s.fill(l, '#efe6cf', n=4); s.fill(l, '#231f24', SIDES4, ys=range(5, 12), n=5); s.fill(l, '#8a5a33', SIDES4, ys=[5]); s.fill(l, '#231f24', ('bottom',))
    return s

def crop():  # CropTopher: straw hat, shades, a crop top, and a stalk of wheat to chew on
    s = Skin(3); sk, hr, gr, je = '#c98d62', '#4b2c18', '#4fae4a', '#3f64a3'; sd = '#b47a52'
    s.fill('head', sk, n=4); s.fill('head', hr, ('top', 'back'), n=9); s.fill('head', hr, ('right', 'left'), ys=range(0, 4), n=9); s.fill('head', hr, ('right', 'left'), xs=[3, 4], ys=[4, 5]); s.fill('head', hr, ('front',), ys=[0, 1], n=9)
    s.rows('head', 'front', 0, 3, ['kkkkkkkk', 'kwkssgkk', '.ss..ss.', '..tttt..', '..hhh...'], {'k': '#17181d', 'w': '#6aa7e8', 's': '#17181d', 'g': '#6aa7e8', 't': '#fff6ea', 'h': '#8a5a3c'}, n=0); s.rows('head', 'front', 5, 6, ['yy.', '..Y'], {'y': '#e4c24d', 'Y': '#f3dc7a'}, True, 0)
    st = '#e3c15c'; s.fill('head', st, ('top',), outer=True, n=16); s.fill('head', st, SIDES4, ys=[0, 1], outer=True, n=16); s.fill('head', '#b5362f', SIDES4, ys=[1], outer=True); s.fill('head', '#cfa945', SIDES4, ys=[2], outer=True, n=14)
    s.fill('body', sk, n=4); s.fill('body', gr, ('top',)); s.fill('body', gr, SIDES4, ys=range(0, 6), n=6); s.fill('body', '#2f7d33', SIDES4, ys=[5]); s.px('body', 'front', 3, 0, sk); s.px('body', 'front', 4, 0, sk)
    s.rows('body', 'front', 2, 1, ['.yy.', 'yyyy', '.yy.', '.gg.'], {'y': '#f0cf55', 'g': '#256b2b'}); s.rows('body', 'front', 2, 6, ['d..d', '.dd.', '.n..'], {'d': sd, 'n': '#8a5a3c'})  # sprout on the shirt, midriff under it
    s.fill('body', '#6b4423', SIDES4, ys=[9]); s.px('body', 'front', 3, 9, '#e6bd4a'); s.px('body', 'front', 4, 9, '#e6bd4a'); s.fill('body', je, SIDES4, ys=[10, 11]); s.fill('body', je, ('bottom',))
    for a in both('arm'): s.fill(a, sk, n=4); s.fill(a, gr, ('top',)); s.fill(a, gr, SIDES4, ys=range(0, 3), n=6); s.fill(a, '#2f7d33', SIDES4, ys=[3])
    s.fill('rarm', '#f0cf55', SIDES4, ys=[9])
    for l in both('leg'): s.fill(l, je, n=7); s.fill(l, '#5c82c4', ('front',), ys=[4, 5], xs=[1, 2], n=8); s.fill(l, '#7a4a26', SIDES4, ys=range(9, 12), n=5); s.fill(l, '#4a2c16', SIDES4, ys=[11]); s.fill(l, '#4a2c16', ('bottom',))
    return s

def diva():  # WheatneyHoeston: big hair the colour of wheat, a gold top, a purple jacket, and wellingtons
    s = Skin(4); sk, hr, hd, pu, gd = '#a86b43', '#e2b13c', '#b98222', '#7a3fb0', '#f4d35e'
    s.fill('head', sk, n=3); s.fill('head', hr, ('top', 'back'), n=22); s.fill('head', hr, ('right', 'left'), ys=range(0, 7), xs=range(0, 8), n=22); s.fill('head', hr, ('front',), ys=[0, 1], n=20)
    s.rows('head', 'front', 0, 2, ['h......h', 'h.ll.ll.', 'huwe.wuh', '...n....', '.c.pp.c.', '...pp...'], {'h': hd, 'l': '#4b2c18', 'w': '#ffffff', 'e': '#3f8a4c', 'u': '#9b5fd0', 'n': '#94592f', 'p': '#e0457b', 'c': '#d37f6a'}, n=0)
    s.px('head', 'front', 6, 4, '#3f8a4c'); s.px('head', 'front', 5, 4, '#ffffff'); s.px('head', 'front', 2, 4, '#ffffff'); s.px('head', 'front', 1, 4, '#3f8a4c')
    s.fill('head', hr, ('top',), outer=True, n=26); s.fill('head', hr, ('back', 'right', 'left'), outer=True, n=26); s.fill('head', hr, ('front',), ys=[0], outer=True, n=26); s.fill('head', hr, ('front',), xs=[0, 7], ys=range(0, 6), outer=True, n=26); s.fill('head', '#e0457b', SIDES4, ys=[1], outer=True, n=4)  # headband
    s.fill('body', gd, n=24); s.fill('body', pu, ('right', 'left', 'back'), n=6); s.fill('body', pu, ('front',), xs=[0, 1, 6, 7], n=6); s.fill('body', sk, ('front',), xs=range(2, 6), ys=[0]); s.fill('body', '#5b2d86', SIDES4, ys=[10]); s.rows('body', 'back', 2, 2, ['.yy.', 'yyyy', '.yy.', '.gg.', 'g..g'], {'y': gd, 'g': '#c79a2e'})
    s.fill('body', hr, ('back',), ys=range(0, 2), outer=True, n=26); s.fill('body', '#39406b', SIDES4, ys=[11])
    for a in both('arm'): s.fill(a, pu, n=6); s.fill(a, gd, SIDES4, ys=[9], n=16); s.fill(a, sk, SIDES4, ys=[10, 11], n=3); s.fill(a, sk, ('bottom',)); s.fill(a, '#9b5fd0', ('top',)); s.fill(a, '#9b5fd0', SIDES4, ys=[0, 1], outer=True, n=6)
    for l in both('leg'): s.fill(l, '#39406b', n=6); s.fill(l, '#e0457b', SIDES4, ys=range(6, 12), n=5); s.fill(l, '#ffffff', SIDES4, ys=[6]); s.fill(l, '#8f2450', SIDES4, ys=[11]); s.fill(l, '#8f2450', ('bottom',))
    return s

def view(im, back=False):  # flat front (or back) view, outer layer over the inner one
    f = 'back' if back else 'front'; c = Image.new('RGBA', (16, 32), (0, 0, 0, 0)); at = {'head': (4, 0), 'body': (4, 8), 'rarm': (0, 8), 'larm': (12, 8), 'rleg': (4, 20), 'lleg': (8, 20)}
    if back: at.update(rarm=(12, 8), larm=(0, 8), rleg=(8, 20), lleg=(4, 20))
    for o in (False, True):
        for p, xy in at.items(): u, v, w, h = faces(p, o)[f]; t = im.crop((u, v, u + w, v + h)); c.paste(t, xy, t)
    return c.resize((160, 320), Image.NEAREST)
os.makedirs(OUT, exist_ok=True); sheet = Image.new('RGBA', (4 * 360 + 20, 370), (58, 70, 84, 255)); d = ImageDraw.Draw(sheet)
for i, (name, make) in enumerate([('SirDies_A_Lot', knight), ('Loafayette', loaf), ('CropTopher', crop), ('WheatneyHoeston', diva)]):
    im = make().im; im.save(os.path.join(OUT, name + '.png')); x = 20 + i * 360
    for k, b in enumerate((False, True)): v = view(im, b); sheet.paste(v, (x + k * 170, 40), v)
    d.text((x, 12), name, fill=(255, 255, 255, 255))
sheet.save(os.path.join(OUT, 'preview.png'))
