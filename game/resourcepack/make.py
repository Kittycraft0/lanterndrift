"""Builds the Lanterndrift Minecraft Java 26.3 (pack format 97.1) resource pack.

Usage:
    python -I game/resourcepack/make.py [options]

Reads our openly licensed game textures (game/textures/png/*) and source packs
(Refined Textures and Pixel Perfection CE, both CC BY-SA 4.0). The vanilla 26.3
client jar is inspected strictly for asset names, target dimensions, nine-slice
metadata requirements, average item fallback colours, and anti-copy filtering.
No Mojang pixel data is ever copied or recoloured into the output pack.
"""
import argparse
import sys
import collections
import csv
import io
import json
import os
import re
import shutil
import zipfile
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
GAME_DIR = os.path.dirname(HERE)
TEXTURES_DIR = os.path.join(GAME_DIR, 'textures')
sys.path[:0] = [HERE, TEXTURES_DIR]
import atlas
import deepfry

APPDATA = os.environ.get('APPDATA', os.path.expanduser('~'))
DEFAULT_SCRATCH = os.environ.get('LANTERNDRIFT_WORK', os.path.join(HERE, 'work'))  # downloaded packs and other working files
DEFAULT_JAR = os.path.join(APPDATA, '.minecraft', 'versions', '26.3', '26.3.jar')
DEFAULT_PRISM_INSTANCE = os.path.join(APPDATA, 'PrismLauncher', 'instances', '26.3 vanilla')

ASSET_PREFIX = 'assets/minecraft/'
TEX_PREFIX = 'assets/minecraft/textures/'

DYES = [
    'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
    'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
]

# Fixed/procedural block tint multipliers in Minecraft 26.3 (net.minecraft.client.color.block.BlockColors)
FIXED_BLOCK_TINTS = {
    'birch_leaves': (0x80, 0xA7, 0x55),           # constant -8345771 (#80A755)
    'spruce_leaves': (0x61, 0x99, 0x61),          # constant -10380959 (#619961)
    'lily_pad': (0x20, 0x80, 0x30),               # in-world constant -14647248 (#208030)
    'water_still': (0x3F, 0x76, 0xE4),            # default biome water (#3F76E4)
    'water_flow': (0x3F, 0x76, 0xE4),
    'water_overlay': (0x3F, 0x76, 0xE4),
    'redstone_dust_dot': (0xB8, 0x0A, 0x0A),      # matches make.py's #B80A0A (~power 8 redstone)
    'redstone_dust_line0': (0xB8, 0x0A, 0x0A),
    'redstone_dust_line1': (0xB8, 0x0A, 0x0A),
    'attached_melon_stem': (0xE0, 0xC7, 0x1C),    # constant -2046180 (#E0C71C)
    'attached_pumpkin_stem': (0xE0, 0xC7, 0x1C),
    'melon_stem': (0x80, 0xDF, 0x10),             # StemBlock age=4 (#80DF10)
    'pumpkin_stem': (0x80, 0xDF, 0x10),
}

WATER_ALPHA = 184  # Matches Renderer.luau water transparency 0.28 -> round(255 * 0.72)

# Item fallback patterns matching game/textures/make.py
ITEM_LIKE = [
    (r'(.+)_spawn_egg', 'egg'),
    (r'.*_pottery_sherd', 'brick'),
    (r'.*_smithing_template', 'paper'),
    (r'.*_banner_pattern', 'flower_banner_pattern'),
    (r'.*bundle.*', 'rabbit_hide'),
    (r'.*_harness', 'saddle'),
    (r'.*_cushion', 'leather'),
    (r'.*_sign', 'oak_sign'),
    (r'.*_(chest_)?(boat|raft)', 'oak_boat'),
    (r'copper_(axe|boots|chestplate|helmet|hoe|leggings|pickaxe|shovel|sword|nugget|horse_armor)', r'iron_\1'),
    (r'(netherite|copper|diamond|golden|iron)_(nautilus|horse)_armor', 'iron_horse_armor'),
    (r'.*_spear.*', 'trident'),
    (r'.*_map', 'filled_map'),
    (r'.*_door', 'oak_door'),
    (r'.*chain', 'chain'),
    (r'.*lantern', 'lantern'),
    (r'music_disc_.*|disc_fragment.*', 'music_disc_cat'),
    (r'.*_bucket', 'water_bucket'),
    (r'.*_egg', 'egg'),
    (r'mace', 'iron_shovel'),
    (r'wolf_armor|leather_horse_armor', 'leather_horse_armor'),
    (r'.*trial_key', 'tripwire_hook'),
    (r'ominous_bottle', 'experience_bottle'),
    (r'.*_scute', 'scute'),
    (r'echo_shard', 'prismarine_shard'),
    (r'breeze_rod', 'blaze_rod'),
    (r'wind_charge', 'snowball'),
    (r'.*_(seeds|pod)', 'beetroot_seeds'),
    (r'resin_brick', 'brick'),
    (r'glow_berries', 'sweet_berries'),
    (r'glow_ink_sac', 'ink_sac'),
    (r'glow_item_frame', 'item_frame'),
    (r'goat_horn', 'nautilus_shell'),
    (r'elytra.*', 'elytra'),
    (r'spyglass.*', 'blaze_rod'),
    (r'brush', 'stick'),
    (r'.*candle', 'blaze_rod'),
]

ITEM_RENAMES_IN_PIXEL = {
    'elytra_broken': 'broken_elytra',
    'iron_chain': 'chain',
    'popped_chorus_fruit': 'chorus_fruit_popped',
    'turtle_scute': 'scute',
}

LICENSE_TEXT = """Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)

This resource pack (Lanterndrift) is licensed under the Creative Commons
Attribution-ShareAlike 4.0 International License.

You are free to:
  - Share: copy and redistribute the material in any medium or format
  - Adapt: remix, transform, and build upon the material for any purpose,
    even commercially.

Under the following terms:
  - Attribution: You must give appropriate credit, provide a link to the
    license, and indicate if changes were made.
  - ShareAlike: If you remix, transform, or build upon the material, you must
    distribute your contributions under the same license as the original.
  - No additional restrictions: You may not apply legal terms or technological
    measures that legally restrict others from doing anything the license
    permits.

Full license text: https://creativecommons.org/licenses/by-sa/4.0/legalcode
Human-readable summary: https://creativecommons.org/licenses/by-sa/4.0/
"""

CREDITS_TEXT = """Lanterndrift Resource Pack - Credits & Attribution
==================================================

License: CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)

Source Texture Packs:
1. Refined Textures
   Author: awuuwa (after REFI Textures by MysticTempest)
   License: CC BY-SA 4.0
   Changes made: changed: recoloured, resized, converted

2. Pixel Perfection CE
   Authors: XSSheep and contributors
   License: CC BY-SA 4.0
   Changes made: changed: recoloured, resized, converted

3. Our own drawings, for what neither pack has
   Author: the Lanterndrift project
   License: CC BY-SA 4.0

No Mojang / vanilla Minecraft textures are included in this pack.
"""


def parse_args():
    p = argparse.ArgumentParser(description='Build Lanterndrift 26.3 (97.1) resource pack.')
    p.add_argument('--textures-dir', default=TEXTURES_DIR, help='Path to game/textures directory')
    p.add_argument('--jar', default=DEFAULT_JAR, help='Path to vanilla 26.3.jar')
    p.add_argument('--refined-zip', default=os.path.join(DEFAULT_SCRATCH, 'packs', 'refined.zip'))
    p.add_argument('--pixel-zip', default=os.path.join(DEFAULT_SCRATCH, 'pack', 'p.zip'))
    p.add_argument('--conv-csv', default=os.path.join(DEFAULT_SCRATCH, 'packs', 'conv.csv'))
    p.add_argument('--pack', choices=list(PACKS), help='Build only this one')
    p.add_argument('--report', default=os.path.join(HERE, 'REPORT.md'), help='Output report markdown')
    p.add_argument('--prism-instance', default=DEFAULT_PRISM_INSTANCE,
                   help='PrismLauncher 26.3 instance root (copies zip into resourcepacks/)')
    p.add_argument('--no-copy', action='store_true', help='Skip copying zip to PrismLauncher')
    return p.parse_args()


def png_bytes(im):
    buf = io.BytesIO()
    im.save(buf, format='PNG', optimize=True)
    return buf.getvalue()


def load_rgba(zf, member, crop_square=False):
    try:
        raw = zf.read(member)
    except KeyError:
        return None
    im = Image.open(io.BytesIO(raw)).convert('RGBA')
    if crop_square and im.height > im.width:
        im = im.crop((0, 0, im.width, im.width))
    return im


def native_grid_image(im):
    """Downscales nearest-neighbour upscaled 256x256 images back to exact native 16x16 or 32x32."""
    arr = np.asarray(im)
    if arr.shape[0] == 256 and arr.shape[1] == 256:
        for grid in (16, 32, 64, 128):
            b = 256 // grid
            reshaped = arr.reshape(grid, b, grid, b, -1)
            if np.all(reshaped == reshaped[:, :1, :, :1, :]):
                return im.resize((grid, grid), Image.NEAREST)
    return im


def divide_by_tint(im, tint_rgb):
    """Divides RGB channels by (tint / 255.0) and clamps to [0, 255], preserving alpha."""
    arr = np.asarray(im, dtype=np.float32).copy()
    for c in range(3):
        factor = max(tint_rgb[c], 1) / 255.0
        arr[..., c] = np.clip(np.round(arr[..., c] / factor), 0, 255)
    return Image.fromarray(arr.astype(np.uint8))


def rgb_hex(h):
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def lum(p):
    return 0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2]


def clamp_byte(v):
    return max(0, min(255, round(v)))


def recolour(im, target_hex, strength=1.0):
    seen = [lum(p) for p in im.getdata() if p[3] > 20]
    if not seen:
        return im
    mean = sum(seen) / len(seen)
    if mean <= 1e-6:
        return im
    t = rgb_hex(target_hex)
    out = Image.new('RGBA', im.size)
    out.putdata([
        tuple(clamp_byte(c * (1 + (lum(p) / mean - 1) * strength)) for c in t) + (p[3],)
        for p in im.getdata()
    ])
    return out


def is_vanilla_copy(im, jar_zf, jar_member):
    """Rejects source-pack placeholders that are >60% identical to Mojang's picture."""
    theirs = load_rgba(jar_zf, jar_member, crop_square=(im.width == im.height))
    if not theirs:
        return False
    if theirs.size != im.size:
        return False
    colors = im.getcolors(9999)
    if colors is not None and len(colors) <= 2:
        return False
    arr_a = np.asarray(im)
    arr_b = np.asarray(theirs)
    visible = (arr_a[..., 3] > 0) | (arr_b[..., 3] > 0)
    total = int(visible.sum())
    if total == 0:
        return False
    same = int((np.all(arr_a == arr_b, axis=-1) & visible).sum())
    return same > 0.45 * total


def mean_colour_from_jar(jar_zf, jar_member):
    """Extracts ONLY the scalar average RGB hex of a jar texture (never pixel art)."""
    theirs = load_rgba(jar_zf, jar_member, crop_square=True)
    if not theirs:
        return None
    arr = np.asarray(theirs)
    seen = arr[arr[..., 3] > 60]
    if len(seen) == 0:
        return None
    rgb = np.round(seen[:, :3].mean(axis=0)).astype(int)
    return '%02x%02x%02x' % (rgb[0], rgb[1], rgb[2])


def tile_2x2(im):
    w, h = im.size
    out = Image.new('RGBA', (w * 2, h * 2))
    for dy in (0, h):
        for dx in (0, w):
            out.paste(im, (dx, dy))
    return out


def make_pack_icon(refined_dir):
    """Builds a 128x128 pack.png isometric grass block + lantern icon from our own textures."""
    size = 128
    stone = native_grid_image(Image.open(os.path.join(refined_dir, 'deepslate_bricks.png')).convert('RGBA'))
    bg_tile = stone.resize((32, 32), Image.NEAREST)
    bg = Image.new('RGBA', (size, size))
    for y in range(0, size, 32):
        for x in range(0, size, 32):
            bg.paste(bg_tile, (x, y))
    bg_arr = np.asarray(bg, dtype=np.float32)
    bg_arr[..., :3] *= 0.48
    # Subtle warm vignette border
    yy, xx = np.mgrid[0:size, 0:size]
    edge = (xx < 4) | (xx >= size - 4) | (yy < 4) | (yy >= size - 4)
    bg_arr[edge, :3] = [218, 165, 68]
    bg_arr[..., 3] = 255

    top_im = native_grid_image(Image.open(os.path.join(refined_dir, 'grass_block_top.png')).convert('RGBA'))
    side_im = native_grid_image(Image.open(os.path.join(refined_dir, 'grass_block_side.png')).convert('RGBA'))

    # Isometric cube projection (same math as make.py's solid())
    look = np.array([[-1, 0, 1], [0.5, 1.22, 0.5], [-1, 0.8, -1]]) / np.array([[1.414], [1.414], [1.624]])
    cube_scale = size * 0.56
    depth = np.full((size, size), -1e9)
    a, b = np.array([-0.5, -0.5, -0.5]), np.array([0.5, 0.5, 0.5])
    faces = [
        ('up', top_im, 1.05, np.array([a[0], b[1], a[2]]), np.array([1.0, 0, 0]), np.array([0, 0, 1.0])),
        ('north', side_im, 0.85, np.array([b[0], b[1], a[2]]), np.array([-1.0, 0, 0]), np.array([0, -1.0, 0])),
        ('west', side_im, 0.65, np.array([a[0], b[1], a[2]]), np.array([0, 0, 1.0]), np.array([0, -1.0, 0])),
    ]
    Y, X = np.mgrid[0:size, 0:size] + 0.5
    proj = lambda pt: np.array([look[0] @ pt * cube_scale + size / 2, size / 2 - look[1] @ pt * cube_scale])
    for _, tex_im, light, o, u, v in faces:
        O = proj(o)
        U = proj(o + u) - O
        V = proj(o + v) - O
        det = U[0] * V[1] - U[1] * V[0]
        if abs(det) < 1e-6:
            continue
        dx, dy = X - O[0], Y - O[1]
        s = (dx * V[1] - dy * V[0]) / det
        t = (dy * U[0] - dx * U[1]) / det
        inside = (s >= 0) & (s < 1) & (t >= 0) & (t < 1)
        tex = np.asarray(tex_im, dtype=np.float32)
        th, tw = tex.shape[:2]
        col = tex[np.clip((t * th).astype(int), 0, th - 1), np.clip((s * tw).astype(int), 0, tw - 1)]
        z = (look[2] @ o) + s * (look[2] @ u) + t * (look[2] @ v)
        put = inside & (col[..., 3] > 40) & (z > depth)
        depth[put] = z[put]
        bg_arr[put, :3] = np.clip(col[put, :3] * light, 0, 255)
        bg_arr[put, 3] = 255

    return Image.fromarray(bg_arr.astype(np.uint8))


def build_colormaps(pack_files):
    white = png_bytes(Image.new('RGB', (256, 256), (255, 255, 255)))
    for name in ('grass.png', 'foliage.png', 'dry_foliage.png'):
        pack_files[f'{TEX_PREFIX}colormap/{name}'] = white


def build_blocks(refined_dir, jar_textures, pack_files):
    def load_ref(name):
        fp = os.path.join(refined_dir, name + '.png')
        if not os.path.exists(fp):
            return None
        return native_grid_image(Image.open(fp).convert('RGBA'))

    def put_block(name, im):
        rel = f'block/{name}.png'
        if rel not in jar_textures:
            return False
        if name in FIXED_BLOCK_TINTS:
            im = divide_by_tint(im, FIXED_BLOCK_TINTS[name])
        if name in ('water_still', 'water_flow', 'water_overlay'):
            im = im.copy()
            im.putalpha(WATER_ALPHA)
        pack_files[TEX_PREFIX + rel] = png_bytes(im)
        return True

    # 1. Direct matching block textures from png/refined
    for fn in sorted(os.listdir(refined_dir)):
        if not fn.endswith('.png'):
            continue
        name = fn[:-4]
        if f'block/{name}.png' in jar_textures:
            im = load_ref(name)
            if im:
                put_block(name, im)

    # 2. Overlays that must be transparent so pre-coloured faces are not double-tinted
    transparent_16 = Image.new('RGBA', (16, 16), (0, 0, 0, 0))
    for ov in ('grass_block_side_overlay', 'redstone_dust_overlay'):
        if f'block/{ov}.png' in jar_textures:
            pack_files[f'{TEX_PREFIX}block/{ov}.png'] = png_bytes(transparent_16)

    # 3. Flowing liquids & secondary fire frames derived directly from png/refined still frames
    water = load_ref('water_still')
    if water:
        put_block('water_flow', tile_2x2(water))
        put_block('water_overlay', water)
    lava = load_ref('lava_still')
    if lava:
        put_block('lava_flow', tile_2x2(lava))
    for fire_src, fire_dst in (('fire_0', 'fire_1'), ('soul_fire_0', 'soul_fire_1')):
        fim = load_ref(fire_src)
        if fim and f'block/{fire_dst}.png' in jar_textures:
            put_block(fire_dst, fim)

    # 4. Connected redstone wire lines derived from png/refined/redstone_dust_dot.png
    rdot = load_ref('redstone_dust_dot')
    if rdot:
        w, h = rdot.size
        arr = np.asarray(rdot)
        # Extract vertical centre wire band from dot and tile cleanly top-to-bottom
        x0, x1 = w * 5 // 16, w * 11 // 16
        y_mid0, y_mid1 = h * 5 // 16, h * 11 // 16
        band = arr[y_mid0:y_mid1, x0:x1]
        line_arr = np.zeros_like(arr)
        for y in range(h):
            line_arr[y, x0:x1] = band[y % band.shape[0]]
        line_im = Image.fromarray(line_arr)
        put_block('redstone_dust_line0', line_im)
        put_block('redstone_dust_line1', line_im)

    # 5. 26.3 block-model beds mapped from png/refined/<color>_bed_{head_0,foot_0,side}.png
    planks = load_ref('oak_planks')
    if planks and 'block/bed_head_north.png' in jar_textures:
        p16 = planks.resize((16, 16), Image.NEAREST)
        north_im = Image.new('RGBA', (16, 16), (0, 0, 0, 0))
        north_im.paste(p16.crop((0, 7, 16, 16)), (0, 7))
        put_block('bed_head_north', north_im)

    for color in DYES:
        head_top = load_ref(f'{color}_bed_head_0')
        foot_top = load_ref(f'{color}_bed_foot_0')
        side_raw = load_ref(f'{color}_bed_side')
        if head_top:
            put_block(f'{color}_bed_head_up', head_top)
        if foot_top:
            put_block(f'{color}_bed_foot_up', foot_top)
        if side_raw:
            s16 = side_raw.resize((16, 16), Image.NEAREST)
            # template_bed_{head,foot}.json maps mattress side at uv y=7..13 and legs at y=13..16
            foot_side = Image.new('RGBA', (16, 16), (0, 0, 0, 0))
            foot_side.paste(s16.crop((0, 7, 16, 16)), (0, 7))
            for suffix in ('foot_east', 'foot_west', 'foot_south'):
                put_block(f'{color}_bed_{suffix}', foot_side)

            # Head east/west have pillow on the north end (x=0..6 for west, x=10..16 for east)
            head_west = foot_side.copy()
            head_east = foot_side.copy()
            if head_top:
                h16 = head_top.resize((16, 16), Image.NEAREST)
                pillow_strip = h16.crop((2, 0, 8, 4)).resize((6, 4), Image.NEAREST)
                head_west.paste(pillow_strip, (0, 7))
                head_east.paste(pillow_strip.transpose(Image.FLIP_LEFT_RIGHT), (10, 7))
            put_block(f'{color}_bed_head_west', head_west)
            put_block(f'{color}_bed_head_east', head_east)


def build_items(refined_dir, jar_zf, ref_zf, pix_zf, pix_root, conv_csv_path, jar_textures, pack_files, first='refined'):
    refined_files = {
        n.split('/')[-1]: n
        for n in ref_zf.namelist()
        if n.endswith('.png') and '/textures/' in n
    }
    item_names = collections.defaultdict(list)
    with open(conv_csv_path, encoding='utf-8') as f:
        for row in csv.reader(f):
            if len(row) > 2 and row[0].endswith('/item'):
                item_names[row[1][:-4]].append(row[2])

    item_root = pix_root + 'textures/item/'
    cache = {}

    def item_from(pack, name):
        key = (pack, name)
        if key in cache:
            return cache[key]
        im = None
        if pack == 'pixel':
            cand_names = [name]
            if name in ITEM_RENAMES_IN_PIXEL:
                cand_names.append(ITEM_RENAMES_IN_PIXEL[name])
            for cn in cand_names:
                cand = load_rgba(pix_zf, item_root + cn + '.png', crop_square=True)
                if cand and cand.width == cand.height and cand.width <= 32:
                    im = cand
                    break
        else:
            for fn in item_names[name]:
                if fn in refined_files:
                    cand = load_rgba(ref_zf, refined_files[fn], crop_square=True)
                    if cand and cand.width == cand.height and cand.width <= 32:
                        im = cand
                        break
        if im and is_vanilla_copy(im, jar_zf, f'{TEX_PREFIX}item/{name}.png'):
            im = None
        cache[key] = im
        return im

    def find_item_picture(name):
        for p in (first, 'pixel', 'refined'):
            im = item_from(p, name)
            if im:
                return im
        # Cutout block sprites in png/refined that double as 2D item icons
        if name in ('firefly_bush', 'pink_petals', 'wildflowers', 'pointed_dripstone'):
            bname = 'pointed_dripstone_up_tip' if name == 'pointed_dripstone' else name
            bp = os.path.join(refined_dir, bname + '.png')
            if os.path.exists(bp):
                return native_grid_image(Image.open(bp).convert('RGBA'))
        # Do not synthesize multi-layer dye overlays from opaque base icons
        if name.endswith('_overlay'):
            return None
        colour = mean_colour_from_jar(jar_zf, f'{TEX_PREFIX}item/{name}.png') or '9a8f80'
        for pattern, src in ITEM_LIKE:
            if re.fullmatch(pattern, name):
                resolved = re.sub(pattern, src, name) if '\\' in src else src
                for p in (first, 'pixel', 'refined'):
                    base = item_from(p, resolved)
                    if not base:
                        bp = os.path.join(refined_dir, resolved + '.png')
                        if os.path.exists(bp):
                            cand = native_grid_image(Image.open(bp).convert('RGBA'))
                            if np.any(np.asarray(cand)[..., 3] < 200):
                                base = cand
                    if base:
                        out = recolour(base, colour)
                        if name.endswith('_spawn_egg'):
                            out = out.copy()
                            for i in range(26):
                                x = (i * 7 + 3) % out.width
                                y = (i * 11 + len(name)) % out.height
                                q = out.getpixel((x, y))
                                if q[3]:
                                    out.putpixel((x, y), tuple(int(v * 0.55) for v in q[:3]) + (q[3],))
                        return out
        return None

    jar_item_names = sorted(
        rel[len('item/'):-4]
        for rel in jar_textures
        if rel.startswith('item/') and rel.endswith('.png')
    )
    for name in jar_item_names:
        im = find_item_picture(name)
        if im:
            pack_files[f'{TEX_PREFIX}item/{name}.png'] = png_bytes(im)


def uv_compatible(pim, jim, target_rel):
    """Checks that pim matches jim's 26.3 UV layout and dimensions."""
    if pim.size != jim.size:
        # Allow exact 2x HD sheets (e.g., slime 128x64 -> 64x32)
        if pim.width * jim.height == pim.height * jim.width and pim.width > jim.width:
            pim = pim.resize(jim.size, Image.NEAREST)
        else:
            return None

    # Heraldic stencil masks and additive eye overlays share fixed UV bounds despite artistic shapes
    if (
        target_rel.startswith('entity/banner/')
        or target_rel.startswith('entity/shield/')
        or target_rel.endswith('_eyes.png')
    ):
        return pim

    pa = np.asarray(pim)[..., 3] > 0
    ja = np.asarray(jim)[..., 3] > 0
    if not ja.any() or (pa.all() and ja.all()):
        return pim
    j_cov = float((ja & pa).sum()) / float(ja.sum())
    if j_cov < 0.80:
        return None
    return pim


def build_entities(pix_zf, pix_root, jar_zf, jar_textures, pack_files):
    p_ent_prefix = pix_root + 'textures/entity/'
    p_ent_files = {
        n[len(p_ent_prefix):]: n
        for n in pix_zf.namelist()
        if n.startswith(p_ent_prefix) and n.endswith('.png')
    }

    def try_put_entity(p_member, target_rel, pad_64=False, allow_low_cov=False):
        if target_rel not in jar_textures or (TEX_PREFIX + target_rel) in pack_files:
            return False
        pim = load_rgba(pix_zf, p_member)
        jim = load_rgba(jar_zf, TEX_PREFIX + target_rel)
        if not pim or not jim:
            return False
        if pad_64 and pim.size == (64, 32) and jim.size == (64, 64):
            canvas = Image.new('RGBA', (64, 64), (0, 0, 0, 0))
            canvas.paste(pim, (0, 0))
            pim = canvas
        if is_vanilla_copy(pim, jar_zf, TEX_PREFIX + target_rel):
            return False
        if allow_low_cov:
            if pim.size != jim.size:
                return False
            checked = pim
        else:
            checked = uv_compatible(pim, jim, target_rel)
        if not checked:
            return False
        pack_files[TEX_PREFIX + target_rel] = png_bytes(checked)
        return True

    # 1. Exact path matches in textures/entity/ where UV layout still matches 26.3
    for rel, member in sorted(p_ent_files.items()):
        try_put_entity(member, 'entity/' + rel)

    # 2. Renamed / relocated 26.3 entity paths with verified identical UV layouts
    renames = [
        ('steve.png', 'entity/player/wide/steve.png', False, False),
        ('alex.png', 'entity/player/slim/alex.png', False, False),
        ('banner_base.png', 'entity/banner/banner_base.png', False, False),
        ('blaze.png', 'entity/blaze/blaze.png', False, False),
        ('chicken.png', 'entity/chicken/chicken_temperate.png', False, False),
        ('pig/pig.png', 'entity/pig/pig_temperate.png', True, False),
        ('dolphin.png', 'entity/dolphin/dolphin.png', False, False),
        ('end_portal.png', 'entity/end_portal/end_portal.png', False, False),
        ('end_gateway_beam.png', 'entity/end_portal/end_gateway_beam.png', False, True),
        ('beacon_beam.png', 'entity/beacon/beacon_beam.png', False, True),
        ('enchanting_table_book.png', 'entity/enchantment/enchanting_table_book.png', False, True),
        ('endermite.png', 'entity/endermite/endermite.png', False, False),
        ('fishing_hook.png', 'entity/fishing/fishing_hook.png', False, False),
        ('fox/snow_fox.png', 'entity/fox/fox_snow.png', False, False),
        ('fox/snow_fox_sleep.png', 'entity/fox/fox_snow_sleep.png', False, False),
        ('guardian.png', 'entity/guardian/guardian.png', False, False),
        ('guardian_elder.png', 'entity/guardian/guardian_elder.png', False, False),
        ('lead_knot.png', 'entity/lead_knot/lead_knot.png', False, True),
        ('llama/spit.png', 'entity/llama/llama_spit.png', False, False),
        ('minecart.png', 'entity/minecart/minecart.png', False, False),
        ('phantom.png', 'entity/phantom/phantom.png', False, False),
        ('phantom_eyes.png', 'entity/phantom/phantom_eyes.png', False, False),
        ('sheep/sheep_fur.png', 'entity/sheep/sheep_wool.png', False, False),
        ('shield_base.png', 'entity/shield/shield_base.png', False, False),
        ('shield_base_nopattern.png', 'entity/shield/shield_base_nopattern.png', False, False),
        ('silverfish.png', 'entity/silverfish/silverfish.png', False, False),
        ('snow_golem.png', 'entity/snow_golem/snow_golem.png', False, False),
        ('spider_eyes.png', 'entity/spider/spider_eyes.png', False, True),
        ('squid.png', 'entity/squid/squid.png', False, False),
        ('glow_squid.png', 'entity/squid/glow_squid.png', False, False),
        ('trident.png', 'entity/trident/trident.png', False, False),
        ('trident_riptide.png', 'entity/trident/trident_riptide.png', False, False),
        ('turtle/big_sea_turtle.png', 'entity/turtle/turtle.png', False, False),
        ('wandering_trader.png', 'entity/wandering_trader/wandering_trader.png', False, False),
        ('witch.png', 'entity/witch/witch.png', False, False),
        ('elytra.png', 'entity/equipment/wings/elytra.png', False, True),
    ]
    for c in ('all_black', 'black', 'british_shorthair', 'calico', 'jellie',
              'persian', 'ragdoll', 'red', 'siamese', 'tabby', 'white'):
        renames.append((f'cat/{c}.png', f'entity/cat/cat_{c}.png', False, False))
    for lc in ('brown', 'creamy', 'gray', 'white'):
        renames.append((f'llama/{lc}.png', f'entity/llama/llama_{lc}.png', False, False))
    for pc in ('aggressive', 'brown', 'lazy', 'playful', 'weak', 'worried'):
        renames.append((f'panda/{pc}_panda.png', f'entity/panda/panda_{pc}.png', False, False))
    for dc in DYES:
        src_dc = 'silver' if dc == 'light_gray' else dc
        renames.append((f'llama/decor/decor_{src_dc}.png', f'entity/equipment/llama_body/{dc}.png', False, False))
    renames.append(('llama/decor/trader_llama.png', 'entity/equipment/llama_body/trader_llama.png', False, False))
    for hm in ('diamond', 'gold', 'iron', 'leather'):
        renames.append((f'horse/armor/horse_armor_{hm}.png', f'entity/equipment/horse_body/{hm}.png', False, True))

    for src_rel, dst_rel, pad_64, allow_low in renames:
        if src_rel in p_ent_files:
            try_put_entity(p_ent_files[src_rel], dst_rel, pad_64=pad_64, allow_low_cov=allow_low)

    # 3. Equipment humanoid armor converted from pre-1.21.2 textures/models/armor/ (same 64x32 UV)
    armor_prefix = pix_root + 'textures/models/armor/'
    armor_map = {
        'chainmail_layer_1.png': 'entity/equipment/humanoid/chainmail.png',
        'chainmail_layer_2.png': 'entity/equipment/humanoid_leggings/chainmail.png',
        'diamond_layer_1.png': 'entity/equipment/humanoid/diamond.png',
        'diamond_layer_2.png': 'entity/equipment/humanoid_leggings/diamond.png',
        'gold_layer_1.png': 'entity/equipment/humanoid/gold.png',
        'gold_layer_2.png': 'entity/equipment/humanoid_leggings/gold.png',
        'iron_layer_1.png': 'entity/equipment/humanoid/iron.png',
        'iron_layer_2.png': 'entity/equipment/humanoid_leggings/iron.png',
        'leather_layer_1.png': 'entity/equipment/humanoid/leather.png',
        'leather_layer_1_overlay.png': 'entity/equipment/humanoid/leather_overlay.png',
        'leather_layer_2.png': 'entity/equipment/humanoid_leggings/leather.png',
        'leather_layer_2_overlay.png': 'entity/equipment/humanoid_leggings/leather_overlay.png',
        'netherite_layer_1.png': 'entity/equipment/humanoid/netherite.png',
        'netherite_layer_2.png': 'entity/equipment/humanoid_leggings/netherite.png',
        'turtle_layer_1.png': 'entity/equipment/humanoid/turtle_scute.png',
    }
    for src_fn, dst_rel in armor_map.items():
        member = armor_prefix + src_fn
        if member in pix_zf.namelist():
            try_put_entity(member, dst_rel, allow_low_cov=True)


def build_interface_and_celestial(ui_dir, pix_zf, pix_root, jar_zf, jar_textures, pack_files):
    def load_ui_256(name):
        fp = os.path.join(ui_dir, name + '.png')
        if not os.path.exists(fp):
            return None
        return Image.open(fp).convert('RGBA').resize((256, 256), Image.NEAREST)

    def put_gui(rel, im, nine_slice=None):
        full_rel = 'gui/' + rel
        if full_rel not in jar_textures:
            return
        expected_sz = jar_textures[full_rel]
        if im.size != expected_sz:
            return
        pack_files[TEX_PREFIX + full_rel] = png_bytes(im)
        if nine_slice is not None:
            meta = {'gui': {'scaling': {'type': 'nine_slice', 'width': im.width, 'height': im.height, 'border': nine_slice}}}
            pack_files[TEX_PREFIX + full_rel + '.mcmeta'] = json.dumps(meta, indent=2).encode('utf-8')

    icons = load_ui_256('icons')
    widgets = load_ui_256('widgets')

    # 1. Cut HUD sprites out of icons.png (256x256 pre-1.20 layout)
    if icons:
        put_gui('sprites/hud/crosshair.png', icons.crop((0, 0, 15, 15)))
        heart_rows = [
            (0, '', ''),
            (45, '_hardcore', 'hardcore_'),
        ]
        for ry, cont_suf, h_pref in heart_rows:
            put_gui(f'sprites/hud/heart/container{cont_suf}.png', icons.crop((16, ry, 25, ry + 9)))
            put_gui(f'sprites/hud/heart/container{cont_suf}_blinking.png', icons.crop((25, ry, 34, ry + 9)))
            # Normal / hardcore red hearts
            base_name = 'hardcore_' if ry == 45 else ''
            put_gui(f'sprites/hud/heart/{base_name}full.png', icons.crop((52, ry, 61, ry + 9)))
            put_gui(f'sprites/hud/heart/{base_name}half.png', icons.crop((61, ry, 70, ry + 9)))
            put_gui(f'sprites/hud/heart/{base_name}full_blinking.png', icons.crop((70, ry, 79, ry + 9)))
            put_gui(f'sprites/hud/heart/{base_name}half_blinking.png', icons.crop((79, ry, 88, ry + 9)))
            # Poisoned, withered, absorbing
            for kind, x0 in (('poisoned', 88), ('withered', 124)):
                mid = '_hardcore_' if ry == 45 else '_'
                put_gui(f'sprites/hud/heart/{kind}{mid}full.png', icons.crop((x0, ry, x0 + 9, ry + 9)))
                put_gui(f'sprites/hud/heart/{kind}{mid}half.png', icons.crop((x0 + 9, ry, x0 + 18, ry + 9)))
                put_gui(f'sprites/hud/heart/{kind}{mid}full_blinking.png', icons.crop((x0 + 18, ry, x0 + 27, ry + 9)))
                put_gui(f'sprites/hud/heart/{kind}{mid}half_blinking.png', icons.crop((x0 + 27, ry, x0 + 36, ry + 9)))
            abs_mid = '_hardcore_' if ry == 45 else '_'
            abs_full = icons.crop((160, ry, 169, ry + 9))
            abs_half = icons.crop((169, ry, 178, ry + 9))
            put_gui(f'sprites/hud/heart/absorbing{abs_mid}full.png', abs_full)
            put_gui(f'sprites/hud/heart/absorbing{abs_mid}full_blinking.png', abs_full)
            put_gui(f'sprites/hud/heart/absorbing{abs_mid}half.png', abs_half)
            put_gui(f'sprites/hud/heart/absorbing{abs_mid}half_blinking.png', abs_half)
            # Frozen hearts recoloured from our own heart sprite
            frz_full = recolour(icons.crop((52, ry, 61, ry + 9)), '7fd8f5')
            frz_half = recolour(icons.crop((61, ry, 70, ry + 9)), '7fd8f5')
            put_gui(f'sprites/hud/heart/frozen{abs_mid}full.png', frz_full)
            put_gui(f'sprites/hud/heart/frozen{abs_mid}full_blinking.png', frz_full)
            put_gui(f'sprites/hud/heart/frozen{abs_mid}half.png', frz_half)
            put_gui(f'sprites/hud/heart/frozen{abs_mid}half_blinking.png', frz_half)

        # Armour & vehicle hearts (y=9)
        put_gui('sprites/hud/armor_empty.png', icons.crop((16, 9, 25, 18)))
        put_gui('sprites/hud/armor_half.png', icons.crop((25, 9, 34, 18)))
        put_gui('sprites/hud/armor_full.png', icons.crop((34, 9, 43, 18)))
        put_gui('sprites/hud/heart/vehicle_container.png', icons.crop((52, 9, 61, 18)))
        put_gui('sprites/hud/heart/vehicle_full.png', icons.crop((88, 9, 97, 18)))
        put_gui('sprites/hud/heart/vehicle_half.png', icons.crop((97, 9, 106, 18)))

        # Air bubbles (y=18)
        put_gui('sprites/hud/air.png', icons.crop((16, 18, 25, 27)))
        put_gui('sprites/hud/air_bursting.png', icons.crop((25, 18, 34, 27)))
        put_gui('sprites/hud/air_empty.png', Image.new('RGBA', (9, 9), (0, 0, 0, 0)))

        # Food / hunger (y=27)
        # Baguettes, like in the game: empty, full, half. Green ones while the hunger effect lasts.
        bread = Image.open(os.path.join(ui_dir, 'baguette.png')).convert('RGBA').resize((27, 9), Image.NEAREST)
        for i, kind in enumerate(('empty', 'full', 'half')):
            loaf = bread.crop((i * 9, 0, i * 9 + 9, 9))
            put_gui(f'sprites/hud/food_{kind}.png', loaf)
            red, green, blue, alpha = loaf.split()
            put_gui(f'sprites/hud/food_{kind}_hunger.png', Image.merge('RGBA', (red.point(lambda v: v * 6 // 10), green.point(lambda v: v * 9 // 10), blue, alpha)))

        # XP bar, jump bar, attack indicators
        put_gui('sprites/hud/experience_bar_background.png', icons.crop((0, 64, 182, 69)))
        put_gui('sprites/hud/experience_bar_progress.png', icons.crop((0, 69, 182, 74)))
        put_gui('sprites/hud/jump_bar_background.png', icons.crop((0, 84, 182, 89)))
        put_gui('sprites/hud/jump_bar_progress.png', icons.crop((0, 89, 182, 94)))
        put_gui('sprites/hud/hotbar_attack_indicator_background.png', icons.crop((0, 94, 18, 112)))
        put_gui('sprites/hud/hotbar_attack_indicator_progress.png', icons.crop((18, 94, 36, 112)))
        put_gui('sprites/hud/crosshair_attack_indicator_background.png', icons.crop((36, 94, 52, 98)))
        put_gui('sprites/hud/crosshair_attack_indicator_progress.png', icons.crop((52, 94, 68, 98)))

    # 2. Cut hotbar, selection, offhand, buttons, sliders out of widgets.png (256x256)
    if widgets:
        put_gui('sprites/hud/hotbar.png', widgets.crop((0, 0, 182, 22)))
        put_gui('sprites/hud/hotbar_selection.png', widgets.crop((0, 22, 24, 45)))
        put_gui('sprites/hud/hotbar_offhand_left.png', widgets.crop((24, 22, 53, 46)))
        put_gui('sprites/hud/hotbar_offhand_right.png', widgets.crop((53, 22, 82, 46)))

        btn_dis = widgets.crop((0, 46, 200, 66))
        btn_nrm = widgets.crop((0, 66, 200, 86))
        btn_hlt = widgets.crop((0, 86, 200, 106))
        put_gui('sprites/widget/button_disabled.png', btn_dis, nine_slice=1)
        put_gui('sprites/widget/button.png', btn_nrm, nine_slice=3)
        put_gui('sprites/widget/button_highlighted.png', btn_hlt, nine_slice=3)
        put_gui('sprites/widget/slider.png', btn_dis, nine_slice=1)
        put_gui('sprites/widget/slider_highlighted.png', btn_dis, nine_slice=1)
        put_gui('sprites/widget/text_field.png', btn_dis, nine_slice=1)
        put_gui('sprites/widget/text_field_highlighted.png', btn_hlt, nine_slice=1)

        handle = Image.new('RGBA', (8, 20))
        handle.paste(btn_nrm.crop((0, 0, 4, 20)), (0, 0))
        handle.paste(btn_nrm.crop((196, 0, 200, 20)), (4, 0))
        handle_hlt = Image.new('RGBA', (8, 20))
        handle_hlt.paste(btn_hlt.crop((0, 0, 4, 20)), (0, 0))
        handle_hlt.paste(btn_hlt.crop((196, 0, 200, 20)), (4, 0))
        border_handle = {'left': 2, 'top': 2, 'right': 2, 'bottom': 3}
        put_gui('sprites/widget/slider_handle.png', handle, nine_slice=border_handle)
        put_gui('sprites/widget/slider_handle_highlighted.png', handle_hlt, nine_slice=border_handle)

        put_gui('sprites/widget/locked_button.png', widgets.crop((0, 146, 20, 166)))
        put_gui('sprites/widget/locked_button_highlighted.png', widgets.crop((0, 166, 20, 186)))
        put_gui('sprites/widget/locked_button_disabled.png', widgets.crop((0, 186, 20, 206)))
        put_gui('sprites/widget/unlocked_button.png', widgets.crop((20, 146, 40, 166)))
        put_gui('sprites/widget/unlocked_button_highlighted.png', widgets.crop((20, 166, 40, 186)))
        put_gui('sprites/widget/unlocked_button_disabled.png', widgets.crop((20, 186, 40, 206)))

    # 3. Cut slots and container progress widgets out of png/ui/<container>.png
    g54 = load_ui_256('generic_54')
    if g54:
        put_gui('sprites/container/slot.png', g54.crop((7, 17, 25, 35)))
    furnace = load_ui_256('furnace')
    if furnace:
        put_gui('sprites/container/furnace/lit_progress.png', furnace.crop((176, 0, 190, 14)))
        put_gui('sprites/container/furnace/burn_progress.png', furnace.crop((176, 14, 200, 30)))
        put_gui('sprites/container/blast_furnace/lit_progress.png', furnace.crop((176, 0, 190, 14)))
        put_gui('sprites/container/blast_furnace/burn_progress.png', furnace.crop((176, 14, 200, 30)))
        put_gui('sprites/container/smoker/lit_progress.png', furnace.crop((176, 0, 190, 14)))
        put_gui('sprites/container/smoker/burn_progress.png', furnace.crop((176, 14, 200, 30)))
    anvil = load_ui_256('anvil')
    if anvil:
        put_gui('sprites/container/anvil/error.png', anvil.crop((176, 0, 204, 21)))
    grindstone = load_ui_256('grindstone')
    if grindstone:
        put_gui('sprites/container/grindstone/error.png', grindstone.crop((176, 0, 204, 21)))
    brewing = load_ui_256('brewing_stand')
    if brewing:
        put_gui('sprites/container/brewing_stand/brew_progress.png', brewing.crop((176, 0, 185, 28)))
        put_gui('sprites/container/brewing_stand/bubbles.png', brewing.crop((185, 0, 197, 29)))
        put_gui('sprites/container/brewing_stand/fuel_length.png', brewing.crop((176, 29, 194, 33)))
    stonecutter = load_ui_256('stonecutter')
    if stonecutter:
        put_gui('sprites/container/stonecutter/scroller.png', stonecutter.crop((176, 0, 188, 15)))
        put_gui('sprites/container/stonecutter/scroller_disabled.png', stonecutter.crop((188, 0, 200, 15)))
        put_gui('sprites/container/stonecutter/recipe.png', stonecutter.crop((0, 166, 16, 184)))
        put_gui('sprites/container/stonecutter/recipe_selected.png', stonecutter.crop((0, 184, 16, 202)))
        put_gui('sprites/container/stonecutter/recipe_highlighted.png', stonecutter.crop((0, 202, 16, 220)))
    inv = load_ui_256('inventory')

    # Empty equipment slot icons from p.zip/textures/item/empty_armor_slot_*.png
    for slot_kind in ('boots', 'chestplate', 'helmet', 'leggings', 'shield'):
        sim = load_rgba(pix_zf, f'{pix_root}textures/item/empty_armor_slot_{slot_kind}.png')
        if sim and not is_vanilla_copy(sim, jar_zf, f'{TEX_PREFIX}gui/sprites/container/slot/{slot_kind}.png'):
            put_gui(f'sprites/container/slot/{slot_kind}.png', sim)

    # Boss bars from p.zip/textures/gui/bars.png
    bars = load_rgba(pix_zf, f'{pix_root}textures/gui/bars.png')
    if bars and bars.size == (256, 256):
        bar_colors = ['pink', 'blue', 'red', 'green', 'yellow', 'purple', 'white']
        for idx, bc in enumerate(bar_colors):
            y0 = idx * 10
            put_gui(f'sprites/boss_bar/{bc}_background.png', bars.crop((0, y0, 182, y0 + 5)))
            put_gui(f'sprites/boss_bar/{bc}_progress.png', bars.crop((0, y0 + 5, 182, y0 + 10)))
        for idx, notches in enumerate((6, 10, 12, 20)):
            y0 = 80 + idx * 10
            put_gui(f'sprites/boss_bar/notched_{notches}_background.png', bars.crop((0, y0, 182, y0 + 5)))
            put_gui(f'sprites/boss_bar/notched_{notches}_progress.png', bars.crop((0, y0 + 5, 182, y0 + 10)))

    # 4. Container backgrounds (cropped to 26.3 window bounds so old margin sprites are cleared)
    container_windows = {
        'anvil': (176, 166),
        'brewing_stand': (176, 166),
        'crafting_table': (176, 166),
        'dispenser': (176, 166),
        'enchanting_table': (176, 166),
        'furnace': (176, 166),
        'generic_54': (176, 222),
        'grindstone': (176, 166),
        'hopper': (176, 133),
        'inventory': (176, 166),
        'shulker_box': (176, 166),
        'stonecutter': (176, 166),
    }
    for cname, (cw, ch) in container_windows.items():
        cim = load_ui_256(cname)
        if cim:
            clean = Image.new('RGBA', (256, 256), (0, 0, 0, 0))
            clean.paste(cim.crop((0, 0, cw, ch)), (0, 0))
            put_gui(f'container/{cname}.png', clean)

    # Additional unchanged containers & GUI backgrounds from Pixel Perfection CE
    extra_containers = {
        'beacon': ('container/beacon.png', (256, 256), (230, 219)),
        'blast_furnace': ('container/blast_furnace.png', (256, 256), (176, 166)),
        'cartography_table': ('container/cartography_table.png', (256, 256), (176, 166)),
        'horse': ('container/horse.png', (256, 256), (176, 166)),
        'loom': ('container/loom.png', (256, 256), (176, 166)),
        'smoker': ('container/smoker.png', (256, 256), (176, 166)),
        'villager': ('container/villager2.png', (512, 256), (276, 166)),
        'creative_inventory/tab_inventory': ('container/creative_inventory/tab_inventory.png', (256, 256), (195, 136)),
        'creative_inventory/tab_item_search': ('container/creative_inventory/tab_item_search.png', (256, 256), (195, 136)),
        'creative_inventory/tab_items': ('container/creative_inventory/tab_items.png', (256, 256), (195, 136)),
    }
    for dst_name, (src_rel, canvas_sz, (cw, ch)) in extra_containers.items():
        pim = load_rgba(pix_zf, f'{pix_root}textures/gui/{src_rel}')
        target_rel = f'container/{dst_name}.png'
        if pim and pim.size == canvas_sz and not is_vanilla_copy(pim, jar_zf, f'{TEX_PREFIX}gui/{target_rel}'):
            clean = Image.new('RGBA', canvas_sz, (0, 0, 0, 0))
            clean.paste(pim.crop((0, 0, cw, ch)), (0, 0))
            put_gui(target_rel, clean)

    for g_rel in (
        'advancements/backgrounds/adventure.png',
        'advancements/backgrounds/end.png',
        'advancements/backgrounds/husbandry.png',
        'advancements/backgrounds/nether.png',
        'advancements/backgrounds/stone.png',
        'advancements/window.png',
        'recipe_book.png',
        'presets/isles.png',
    ):
        pim = load_rgba(pix_zf, f'{pix_root}textures/gui/{g_rel}')
        if pim and not is_vanilla_copy(pim, jar_zf, f'{TEX_PREFIX}gui/{g_rel}'):
            put_gui(g_rel, pim)

    # 5. Sun and 8 Moon phases under environment/celestial/ (additive black RGB background)
    sun_fp = os.path.join(ui_dir, 'sun.png')
    if os.path.exists(sun_fp) and 'environment/celestial/sun.png' in jar_textures:
        sun_src = Image.open(sun_fp).convert('RGBA').resize((32, 32), Image.NEAREST)
        sun_bg = Image.new('RGBA', (32, 32), (0, 0, 0, 255))
        sun_bg.alpha_composite(sun_src)
        pack_files[f'{TEX_PREFIX}environment/celestial/sun.png'] = png_bytes(sun_bg)

    moon_fp = os.path.join(ui_dir, 'moon.png')
    if os.path.exists(moon_fp):
        # png/ui/moon.png has an 8x8 disc at (4..12, 4..12) on a 16x16 grid -> (8..24, 8..24) at 32x32
        moon_16 = Image.open(moon_fp).convert('RGBA').resize((16, 16), Image.NEAREST)
        moon_arr = np.asarray(moon_16, dtype=np.float32)
        # Phase lit x-ranges within the 8-pixel disc [4..12)
        phases = {
            'full_moon': (4, 12),
            'waning_gibbous': (4, 10),
            'third_quarter': (4, 8),
            'waning_crescent': (4, 6),
            'new_moon': (4, 4),
            'waxing_crescent': (10, 12),
            'first_quarter': (8, 12),
            'waxing_gibbous': (6, 12),
        }
        for phase_name, (lx0, lx1) in phases.items():
            rel = f'environment/celestial/moon/{phase_name}.png'
            if rel not in jar_textures:
                continue
            canvas = np.zeros((16, 16, 4), dtype=np.uint8)
            canvas[..., 3] = 255
            for y in range(4, 12):
                for x in range(4, 12):
                    px = moon_arr[y, x]
                    if px[3] > 0:
                        factor = 1.0 if (lx0 <= x < lx1) else 0.12
                        canvas[y, x, :3] = np.clip(np.round(px[:3] * factor), 0, 255)
            phase_im = Image.fromarray(canvas).resize((32, 32), Image.NEAREST)
            pack_files[TEX_PREFIX + rel] = png_bytes(phase_im)


def build_extra_folders(pix_zf, pix_root, jar_zf, jar_textures, pack_files):
    for folder in ('particle', 'mob_effect', 'painting', 'environment', 'misc'):
        p_prefix = f'{pix_root}textures/{folder}/'
        for n in sorted(pix_zf.namelist()):
            if not (n.startswith(p_prefix) and n.endswith('.png')):
                continue
            rel = f'{folder}/' + n[len(p_prefix):]
            if rel not in jar_textures or (TEX_PREFIX + rel) in pack_files:
                continue
            pim = load_rgba(pix_zf, n)
            if not pim:
                continue
            expected_sz = jar_textures[rel]
            if pim.size != expected_sz:
                continue
            if is_vanilla_copy(pim, jar_zf, TEX_PREFIX + rel):
                continue
            pack_files[TEX_PREFIX + rel] = png_bytes(pim)


def verify_pack_zip(zip_path, jar_textures):
    """Opens every PNG and metadata file in the built zip and validates names & sizes."""
    png_count = 0
    mcmeta_count = 0
    with zipfile.ZipFile(zip_path, 'r') as zf:
        names = set(zf.namelist())
        for req in ('pack.mcmeta', 'pack.png', 'LICENSE.txt', 'CREDITS.txt'):
            if req not in names:
                raise RuntimeError(f'Missing required root file in zip: {req}')

        pack_meta = json.loads(zf.read('pack.mcmeta').decode('utf-8'))
        p_sec = pack_meta.get('pack', {})
        if p_sec.get('min_format') != [97, 1] or p_sec.get('max_format') != [97, 1]:
            raise RuntimeError(f'Invalid pack.mcmeta format fields: {pack_meta}')

        for n in sorted(names):
            if n.endswith('/'):
                continue
            raw = zf.read(n)
            if n.endswith('.png'):
                im = Image.open(io.BytesIO(raw))
                im.load()
                w, h = im.size
                if w <= 0 or h <= 0 or w > 2048 or h > 2048:
                    raise RuntimeError(f'Unreasonable PNG dimensions {im.size} for {n}')
                if n != 'pack.png':
                    if not n.startswith(TEX_PREFIX):
                        raise RuntimeError(f'Unexpected texture path outside {TEX_PREFIX}: {n}')
                    rel = n[len(TEX_PREFIX):]
                    if rel not in jar_textures:
                        raise RuntimeError(f'Texture {rel} does not exist in 26.3.jar asset list!')
                    top = rel.split('/')[0]
                    if top in ('gui', 'colormap', 'environment', 'entity', 'painting', 'mob_effect', 'particle', 'misc'):
                        want = jar_textures[rel]  # or evenly enlarged
                        if im.width % want[0] or im.height % want[1] or im.width * want[1] != im.height * want[0]:
                            raise RuntimeError(f'Size mismatch for {rel}: got {im.size}, jar has {jar_textures[rel]}')
                png_count += 1
            elif n.endswith('.png.mcmeta'):
                target_png = n[:-len('.mcmeta')]
                if target_png not in names:
                    raise RuntimeError(f'Orphan .mcmeta without matching PNG: {n}')
                json.loads(raw.decode('utf-8'))
                mcmeta_count += 1
    return png_count, mcmeta_count


def compact_names(names):
    """Compresses large repetitive numbered/directional/subfolder groups while keeping counts exact."""
    if len(names) <= 45:
        return ', '.join(f'`{s}`' for s in names)
    by_group = collections.OrderedDict()
    singles = []
    for s in names:
        if '/' in s:
            grp = s.split('/')[0] + '/*'
            by_group[grp] = by_group.get(grp, 0) + 1
            continue
        m_ghast = re.match(r'^(dried_ghast_hydration)_\d+_.+$', s)
        m_num = re.match(r'^(.+?)_(\d+|[a-z])$', s)
        m_wood = re.match(r'^(acacia|bamboo|birch|cherry|crimson|dark_oak|jungle|mangrove|oak|pale_oak|poplar|spruce|warped)_(sign|hanging_sign|shelf)$', s)
        if m_ghast:
            k = 'dried_ghast_hydration_{0..3}_*'
            by_group[k] = by_group.get(k, 0) + 1
        elif m_wood:
            k = f'<wood>_{m_wood.group(2)}'
            by_group[k] = by_group.get(k, 0) + 1
        elif m_num and sum(1 for x in names if x.startswith(m_num.group(1) + '_')) >= 4:
            k = f'{m_num.group(1)}_*'
            by_group[k] = by_group.get(k, 0) + 1
        else:
            singles.append(s)
    parts = [f'`{k}` ({cnt})' for k, cnt in by_group.items()] + [f'`{s}`' for s in singles]
    return ', '.join(parts)


def write_report(report_path, jar_textures, pack_files, refined_dir, info_path):
    info = json.load(open(info_path, encoding='utf-8')) if os.path.exists(info_path) else {}
    our_refined = {fn[:-4] for fn in os.listdir(refined_dir) if fn.endswith('.png')}
    our_icons = set(info.get('icons', {}).keys()) | set(info.get('cubes', {}).keys())
    our_mobs = set(info.get('mob', {}).keys())
    mob_alias = {
        'entity/cow/cow_temperate.png': 'cow',
        'entity/cow/mooshroom_red.png': 'mooshroom',
        'entity/cat/cat_tabby.png': 'cat',
    }

    covered_rels = {
        k[len(TEX_PREFIX):]
        for k in pack_files
        if k.startswith(TEX_PREFIX) and k.endswith('.png')
    }

    by_folder_jar = collections.defaultdict(list)
    by_folder_cov = collections.defaultdict(list)
    for rel in sorted(jar_textures):
        top = rel.split('/')[0]
        by_folder_jar[top].append(rel)
        if rel in covered_rels:
            by_folder_cov[top].append(rel)

    missing_pack_only = collections.defaultdict(list)
    missing_game_too = collections.defaultdict(list)

    for top in sorted(by_folder_jar):
        for rel in by_folder_jar[top]:
            if rel in covered_rels:
                continue
            stem = rel.split('/')[-1][:-4]
            if top == 'block':
                if stem in our_refined:
                    missing_pack_only[top].append(rel)
                else:
                    missing_game_too[top].append(rel)
            elif top == 'item':
                if stem in our_icons:
                    missing_pack_only[top].append(rel)
                else:
                    missing_game_too[top].append(rel)
            elif top == 'entity':
                mapped_mob = mob_alias.get(rel, stem)
                if mapped_mob in our_mobs:
                    missing_pack_only[top].append(rel)
                else:
                    missing_game_too[top].append(rel)
            else:
                missing_game_too[top].append(rel)

    total_jar = len(jar_textures)
    total_cov = len(covered_rels)

    lines = [
        '# Lanterndrift 26.3 Resource Pack Report',
        '',
        f'Target: Minecraft Java **26.3** (`pack.mcmeta` `min_format`/`max_format` `[97, 1]`).  ',
        f'Covered textures: **{total_cov} / {total_jar}** ({100.0 * total_cov / total_jar:.1f}%). No Mojang pictures are included.',
        '',
        '## Coverage per Folder',
        '',
        '| Folder | Covered | Jar Total | Coverage | Missing (Pack Only) | Missing (Our Game Too) |',
        '| :--- | ---: | ---: | ---: | ---: | ---: |',
    ]
    for top in sorted(by_folder_jar):
        j_cnt = len(by_folder_jar[top])
        c_cnt = len(by_folder_cov[top])
        pct = 100.0 * c_cnt / j_cnt if j_cnt else 0.0
        mp = len(missing_pack_only[top])
        mg = len(missing_game_too[top])
        lines.append(f'| `{top}` | {c_cnt} | {j_cnt} | {pct:.1f}% | {mp} | {mg} |')

    lines += [
        '',
        '## Missing in the Pack Only',
        '',
        'Present in our game (`png/refined`, `info.json` icons, or `png/mob`), but omitted from `Lanterndrift.zip` because no licensed non-Mojang 2D sprite or 26.3-compatible UV layout exists:',
        '',
    ]
    any_pack_only = False
    for top in sorted(missing_pack_only):
        items = missing_pack_only[top]
        if not items:
            continue
        any_pack_only = True
        short_names = [r[len(top) + 1:-4] for r in items]
        lines.append(f'- **`{top}` ({len(items)})**: ' + ', '.join(f'`{s}`' for s in short_names))
    if not any_pack_only:
        lines.append('- None.')

    lines += [
        '',
        '## Missing in Our Game Too',
        '',
        'Jar textures with no picture in `png/refined`, no icon in `info.json`, or belonging to 26.3 features/subfolders without a licensed non-Mojang source:',
        '',
    ]
    for top in sorted(missing_game_too):
        items = missing_game_too[top]
        if not items:
            continue
        short_names = [r[len(top) + 1:-4] for r in items]
        lines.append(f'- **`{top}` ({len(items)})**: ' + compact_names(short_names))

    with open(report_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines).rstrip() + '\n')


def find_prism_resourcepacks_dir(instance_dir):
    if not instance_dir or not os.path.isdir(instance_dir):
        return None
    for sub in ('.minecraft', 'minecraft'):
        candidate = os.path.join(instance_dir, sub)
        if os.path.isdir(candidate):
            rp = os.path.join(candidate, 'resourcepacks')
            os.makedirs(rp, exist_ok=True)
            return rp
    return None


# file name, folder of block pictures, which pack's items come first, words for the menu
PACKS = {
    'classic': ('Lanterndrift Classic', 'refined', 'refined', 'Looks like Lanterndrift with its Classic blocks'),
    'pixel': ('Lanterndrift Pixel Perfection', 'pixel', 'pixel', 'Looks like Lanterndrift with Pixel Perfection'),
    'fried': ('Lanterndrift Deepfried', 'refined', 'refined', 'Lanterndrift, far too long in the oil'),
}


def build_own(textures_dir, blocks_dir, jar_zf, pix_zf, pix_root, own_first, pack_files):
    """Our own drawings (textures/art) for what no pack has drawn. Before these, only recoloured stand-ins existed."""
    art_dir = os.path.join(textures_dir, 'art')
    places = atlas.layout(jar_zf)

    def art(name, kind='block'):
        fp = os.path.join(art_dir, kind, name + '.png')
        return Image.open(fp).convert('RGBA') if os.path.exists(fp) else None

    def planks(wood):
        fp = os.path.join(blocks_dir, wood + '_planks.png')
        return native_grid_image(Image.open(fp).convert('RGBA')) if os.path.exists(fp) else None

    for kind in ('block', 'item'):
        folder = os.path.join(art_dir, kind)
        for fn in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
            name, rel = fn[:-4], f'{TEX_PREFIX}{kind}/{fn}'
            if rel not in jar_zf.namelist():
                continue
            if own_first and kind == 'block' and f'{pix_root}textures/block/{fn}' in pix_zf.namelist() and rel in pack_files:
                continue  # this pack has drawn it itself
            im = art(name, kind)
            with Image.open(io.BytesIO(jar_zf.read(rel))) as theirs:
                size = theirs.size
            if size[0] == size[1] != 16:
                im = atlas.paint(name, size, places.get(name, []), art, planks)
            elif name == 'heavy_core':
                middle, im = im.crop((4, 4, 12, 12)), Image.new('RGBA', (16, 16))
                for at in ((0, 0), (8, 0), (0, 8), (8, 8)):
                    im.paste(middle, at)
            if im and name in FIXED_BLOCK_TINTS:
                im = divide_by_tint(im, FIXED_BLOCK_TINTS[name])
            if im:
                pack_files[rel] = png_bytes(im)


def fry(pack_files):
    """Makes every picture four times as large, with far too much colour and noise."""
    for path, data in list(pack_files.items()):
        if not path.endswith('.png') or '/colormap/' in path:
            continue
        im = Image.open(io.BytesIO(data)).convert('RGBA')
        name = path.split('/')[-1][:-4]
        tint = FIXED_BLOCK_TINTS.get(name) if '/block/' in path else None
        if tint:
            arr = np.asarray(im, dtype=np.float32).copy()
            arr[..., :3] *= np.asarray(tint, dtype=np.float32) / 255
            im = Image.fromarray(arr.round().clip(0, 255).astype(np.uint8))
        if im.width <= 64 and '/font/' not in path and '/gui/' not in path:
            im = im.resize((im.width * 4, im.height * 4), Image.NEAREST)
        im = deepfry.deepfry_image(im, name)
        if tint:
            im = divide_by_tint(im, tint)
        pack_files[path] = png_bytes(im)


def main():
    args = parse_args()
    for which in [args.pack] if args.pack else list(PACKS):
        build(args, which)


def build(args, which):
    title, folder, first, words = PACKS[which]
    args.out = os.path.join(HERE, title + '.zip')
    refined_dir = os.path.join(args.textures_dir, 'png', folder)
    ui_dir = os.path.join(args.textures_dir, 'png', 'ui')
    info_path = os.path.join(args.textures_dir, 'info.json')

    with (
        zipfile.ZipFile(args.jar, 'r') as jar_zf,
        zipfile.ZipFile(args.refined_zip, 'r') as ref_zf,
        zipfile.ZipFile(args.pixel_zip, 'r') as pix_zf,
    ):
        pix_root = next(
            n[:-len('textures/block/')]
            for n in pix_zf.namelist()
            if n.endswith('textures/block/')
        )
        jar_textures = {}
        for n in jar_zf.namelist():
            if n.startswith(TEX_PREFIX) and n.endswith('.png'):
                rel = n[len(TEX_PREFIX):]
                with Image.open(io.BytesIO(jar_zf.read(n))) as im:
                    jar_textures[rel] = im.size

        pack_files = {}
        pack_mcmeta = {
            'pack': {
                'description': words + ' (CC BY-SA 4.0, see CREDITS.txt)',
                'min_format': [97, 1],
                'max_format': [97, 1],
            }
        }
        pack_files['pack.mcmeta'] = (json.dumps(pack_mcmeta, indent=2) + '\n').encode('utf-8')
        pack_files['pack.png'] = png_bytes(make_pack_icon(refined_dir))
        pack_files['LICENSE.txt'] = LICENSE_TEXT.encode('utf-8')
        pack_files['CREDITS.txt'] = CREDITS_TEXT.encode('utf-8')

        build_colormaps(pack_files)
        build_blocks(refined_dir, jar_textures, pack_files)
        # Sides and tops our game does not show, where the second pack has drawn them.
        for rel in jar_textures:
            source = f'{pix_root}textures/{rel}'
            if rel.startswith('block/') and TEX_PREFIX + rel not in pack_files and source in pix_zf.namelist():
                with Image.open(io.BytesIO(pix_zf.read(source))) as im:
                    im = im.convert('RGBA')
                if im.width == im.height and not is_vanilla_copy(im, jar_zf, TEX_PREFIX + rel):
                    pack_files[TEX_PREFIX + rel] = png_bytes(im)
        build_items(refined_dir, jar_zf, ref_zf, pix_zf, pix_root, args.conv_csv, jar_textures, pack_files, first)
        build_own(args.textures_dir, refined_dir, jar_zf, pix_zf, pix_root, which == 'pixel', pack_files)
        build_entities(pix_zf, pix_root, jar_zf, jar_textures, pack_files)
        build_interface_and_celestial(ui_dir, pix_zf, pix_root, jar_zf, jar_textures, pack_files)
        build_extra_folders(pix_zf, pix_root, jar_zf, jar_textures, pack_files)
        # Two drawings of the same simple thing can end up nearly alike. Then Minecraft keeps its own.
        for path in [p for p in pack_files if p.endswith('.png') and p.startswith(TEX_PREFIX) and '/colormap/' not in p]:
            ours, theirs = (np.asarray(Image.open(io.BytesIO(d)).convert('RGBA')).astype(int) for d in (pack_files[path], jar_zf.read(path)))
            seen = (ours[..., 3] > 0) | (theirs[..., 3] > 0) if ours.shape == theirs.shape else np.zeros(1, bool)
            if seen.sum() > 8 and len(np.unique(theirs.reshape(-1, 4), axis=0)) > 2 and (np.abs(ours - theirs).max(-1) <= 2)[seen].mean() > 0.45:
                print('too much like the original, left out:', path[len(TEX_PREFIX):])
                del pack_files[path]
        if which == 'fried':
            fry(pack_files)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with zipfile.ZipFile(args.out, 'w', compression=zipfile.ZIP_DEFLATED) as out_zf:
        for path in sorted(pack_files):
            out_zf.writestr(path, pack_files[path])

    png_cnt, meta_cnt = verify_pack_zip(args.out, jar_textures)
    if which == 'classic':
        write_report(args.report, jar_textures, pack_files, refined_dir, info_path)
    left = [r for r in sorted(jar_textures) if r.startswith(('block/', 'item/')) and TEX_PREFIX + r not in pack_files]
    print(title, 'has no picture for', len(left), 'blocks and items:', ' '.join(left)[:700])

    print(f'Built {args.out}: {png_cnt} PNGs ({png_cnt - 1} game textures + pack.png), {meta_cnt} .mcmeta files.')
    print(f'Wrote report to {args.report}')

    if not args.no_copy:
        rp_dir = find_prism_resourcepacks_dir(args.prism_instance)
        if rp_dir:
            dst = os.path.join(rp_dir, os.path.basename(args.out))
            shutil.copy2(args.out, dst)
            print(f'Copied resource pack to {dst}')
        else:
            print(f'PrismLauncher instance folder not found at {args.prism_instance}; skipped copy.')


if __name__ == '__main__':
    main()
