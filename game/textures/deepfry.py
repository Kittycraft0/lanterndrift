"""Generates the 'deepfried' joke texture pack (png/fried/*.png and png/icons/fried_*.png)
and a 60-block side-by-side contact sheet (game/resourcepack/fried_preview.png).

Usage:
    python -I game/textures/deepfry.py [options]
"""
import argparse
import hashlib
import io
import os
import re
import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
GAME_DIR = os.path.dirname(HERE)

CELL = 64
ACROSS = 16

PREVIEW_BLOCKS = [
    'grass_block_side', 'grass_block_top', 'dirt', 'coarse_dirt', 'podzol_side', 'mud',
    'stone', 'cobblestone', 'mossy_cobblestone', 'stone_bricks', 'deepslate', 'deepslate_bricks',
    'granite', 'diorite', 'andesite', 'tuff', 'calcite', 'sand',
    'red_sand', 'sandstone', 'gravel', 'clay', 'bricks', 'terracotta',
    'oak_log', 'oak_planks', 'spruce_log', 'spruce_planks', 'birch_log', 'birch_planks',
    'dark_oak_planks', 'cherry_planks', 'bamboo_planks', 'crimson_planks', 'warped_planks', 'oak_leaves',
    'cherry_leaves', 'birch_leaves', 'coal_ore', 'iron_ore', 'copper_ore', 'gold_ore',
    'redstone_ore', 'lapis_ore', 'emerald_ore', 'diamond_ore', 'iron_block', 'gold_block',
    'diamond_block', 'emerald_block', 'copper_block', 'oxidized_copper', 'amethyst_block', 'obsidian',
    'netherrack', 'glowstone', 'sea_lantern', 'water_still', 'lava_still', 'tnt_side',
]


def parse_args():
    p = argparse.ArgumentParser(description='Generate deepfried block textures and icon sheets.')
    p.add_argument('--textures-dir', default=HERE, help='Path to game/textures directory')
    p.add_argument(
        '--preview',
        default=os.path.join(GAME_DIR, 'resourcepack', 'fried_preview.png'),
        help='Output path for 60-block side-by-side contact sheet',
    )
    return p.parse_args()


def rng_for_name(name):
    digest = hashlib.sha256(name.encode('utf-8')).digest()
    seed = int.from_bytes(digest[:8], 'little')
    return np.random.default_rng(seed)


def fill_transparent_rgb(arr):
    """Fills transparent pixels with mean opaque RGB so sharpening/JPEG do not bleed black fringes."""
    alpha = arr[..., 3]
    opaque = alpha > 0
    if not np.any(opaque) or np.all(opaque):
        return arr[..., :3].copy()
    rgb = arr[..., :3].copy()
    mean_col = np.round(rgb[opaque].mean(axis=0)).astype(np.uint8)
    rgb[~opaque] = mean_col
    return rgb


def deepfry_image(im, seed_name):
    """Applies repeatable deep-fry treatment while preserving exact dimensions and alpha channel."""
    im = im.convert('RGBA')
    w, h = im.size
    arr = np.asarray(im)
    orig_alpha = im.getchannel('A')

    if not np.any(arr[..., 3] > 0):
        return im.copy()

    rng = rng_for_name(seed_name)
    rgb_clean = fill_transparent_rgb(arr).astype(np.float32)

    rgb_im = Image.fromarray(rgb_clean.astype(np.uint8))

    # 1. Boost local edge detail first so low-contrast bevels (emerald/gold/diamond/crimson) stay visible
    halo_radius = max(1.6, w / 64.0)
    rgb_im = rgb_im.filter(ImageFilter.UnsharpMask(radius=halo_radius, percent=220, threshold=0))

    # 2. Strong oversaturation on original hues so diamond, iron, cherry, emerald, copper stay distinct
    rgb_im = ImageEnhance.Color(rgb_im).enhance(2.40)

    # 3. Warm orange/yellow push + crushed contrast
    sat_arr = np.asarray(rgb_im, dtype=np.float32)
    luma = (0.299 * sat_arr[..., 0] + 0.587 * sat_arr[..., 1] + 0.114 * sat_arr[..., 2]) / 255.0
    midtone = 4.0 * luma * (1.0 - luma)
    rgb_warm = np.empty_like(sat_arr)
    rgb_warm[..., 0] = sat_arr[..., 0] * 1.13 + 16.0 * midtone
    rgb_warm[..., 1] = sat_arr[..., 1] * 1.04 + 8.0 * midtone
    rgb_warm[..., 2] = sat_arr[..., 2] * 0.82 - 10.0 * midtone
    rgb_im = Image.fromarray(np.clip(np.round(rgb_warm), 0, 255).astype(np.uint8))
    rgb_im = ImageEnhance.Contrast(rgb_im).enhance(1.48)
    rgb_im = rgb_im.filter(ImageFilter.UnsharpMask(radius=max(1.4, w / 96.0), percent=180, threshold=2))

    # 4. Deterministic coarse + fine chromatic noise before JPEG compression
    work = np.asarray(rgb_im, dtype=np.float32)
    coarse_grid = max(8, w // 8)
    coarse_noise = rng.normal(0.0, 11.5, size=(coarse_grid, coarse_grid, 3)).astype(np.float32)
    coarse_im = Image.fromarray(np.clip(np.round(coarse_noise + 128.0), 0, 255).astype(np.uint8))
    coarse_up = np.asarray(coarse_im.resize((w, h), Image.NEAREST), dtype=np.float32) - 128.0
    fine_noise = rng.normal(0.0, 7.5, size=(h, w, 3)).astype(np.float32)
    work = np.clip(work + coarse_up + fine_noise, 0, 255).astype(np.uint8)
    rgb_im = Image.fromarray(work)

    # 5. Real low-quality JPEG compression on an enlarged non-8-aligned copy, then scale back
    # Choosing an enlargement factor (~1.33x-1.56x) misaligned with 8x8 DCT blocks forces visible
    # JPEG macroblocks and mosquito ringing across pixel-art edges.
    enlarged_w = int(round(w * 1.35)) | 1
    enlarged_h = int(round(h * 1.35)) | 1
    big = rgb_im.resize((enlarged_w, enlarged_h), Image.BILINEAR)
    buf = io.BytesIO()
    big.save(buf, format='JPEG', quality=5, subsampling=2)
    buf.seek(0)
    jpeg_im = Image.open(buf).convert('RGB')
    rgb_back = jpeg_im.resize((w, h), Image.NEAREST)

    # 6. Final crisp halo pass so JPEG macroblocks & edges pop
    rgb_back = rgb_back.filter(ImageFilter.UnsharpMask(radius=max(1.2, w / 128.0), percent=155, threshold=0))

    # Restore exact alpha channel (and keep RGB clean)
    out = rgb_back.convert('RGBA')
    out.putalpha(orig_alpha)
    return out


def process_blocks(refined_dir, fried_dir):
    os.makedirs(fried_dir, exist_ok=True)
    names = sorted(fn for fn in os.listdir(refined_dir) if fn.endswith('.png'))
    for fn in names:
        stem = fn[:-4]
        src_path = os.path.join(refined_dir, fn)
        dst_path = os.path.join(fried_dir, fn)
        with Image.open(src_path) as src_im:
            fried = deepfry_image(src_im, f'block:{stem}')
            assert fried.size == src_im.size
            fried.save(dst_path, format='PNG', compress_level=3)
    return len(names)


def process_icon_sheets(icons_dir):
    front_files = sorted(
        fn for fn in os.listdir(icons_dir)
        if re.fullmatch(r'refined_\d+\.png', fn)
    )
    sheets_done = 0
    cells_done = 0
    for fn in front_files:
        idx_str = fn[len('refined_'):-len('.png')]
        src_path = os.path.join(icons_dir, fn)
        with Image.open(src_path) as sheet:
            sheet = sheet.convert('RGBA')
            w, h = sheet.size
            fried_sheet = Image.new('RGBA', (w, h), (0, 0, 0, 0))
            cols = w // CELL
            rows = h // CELL
            for cy in range(rows):
                for cx in range(cols):
                    box = (cx * CELL, cy * CELL, (cx + 1) * CELL, (cy + 1) * CELL)
                    cell = sheet.crop(box)
                    if np.any(np.asarray(cell)[..., 3] > 0):
                        fried_cell = deepfry_image(cell, f'icon:{idx_str}:{cy}:{cx}')
                        fried_sheet.paste(fried_cell, (cx * CELL, cy * CELL))
                        cells_done += 1
            front_out = os.path.join(icons_dir, f'fried_{idx_str}.png')
            back_out = os.path.join(icons_dir, f'fried_{idx_str}_back.png')
            fried_sheet.save(front_out, format='PNG', compress_level=3)
            # Mirror the entire sheet horizontally, matching make.py's ImageOps.mirror(sheet)
            ImageOps.mirror(fried_sheet).save(back_out, format='PNG', compress_level=3)
            sheets_done += 1
    return sheets_done, cells_done


def build_contact_sheet(refined_dir, fried_dir, preview_path):
    selected = [b for b in PREVIEW_BLOCKS if os.path.exists(os.path.join(refined_dir, b + '.png'))]
    if len(selected) < 60:
        extras = sorted(
            fn[:-4] for fn in os.listdir(refined_dir)
            if fn.endswith('.png') and fn[:-4] not in selected
        )
        selected.extend(extras[:60 - len(selected)])
    selected = selected[:60]

    thumb = 64
    pair_gap = 4
    col_gap = 16
    label_h = 16
    pad = 16
    cols = 6
    rows = (len(selected) + cols - 1) // cols  # 10 rows x 6 columns = 60 pairs

    pair_w = thumb * 2 + pair_gap
    cell_h = thumb + label_h + 10
    header_h = 34
    sheet_w = pad * 2 + cols * pair_w + (cols - 1) * col_gap
    sheet_h = pad * 2 + header_h + rows * cell_h

    canvas = Image.new('RGBA', (sheet_w, sheet_h), (24, 24, 28, 255))
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (pad, pad),
        'DEEPFRIED TEXTURE PREVIEW - 60 Common Blocks (Left: Original Refined | Right: Deepfried)',
        fill=(245, 220, 145, 255),
    )

    # Subtle checkerboard behind semi-transparent blocks
    chk = Image.new('RGBA', (thumb, thumb), (46, 46, 52, 255))
    chk_arr = np.asarray(chk).copy()
    yy, xx = np.mgrid[0:thumb, 0:thumb]
    alt = ((xx // 8) + (yy // 8)) % 2 == 1
    chk_arr[alt, :3] = [62, 62, 70]
    chk = Image.fromarray(chk_arr)

    for i, name in enumerate(selected):
        r, c = divmod(i, cols)
        x0 = pad + c * (pair_w + col_gap)
        y0 = pad + header_h + r * cell_h

        orig = Image.open(os.path.join(refined_dir, name + '.png')).convert('RGBA').resize((thumb, thumb), Image.NEAREST)
        fried = Image.open(os.path.join(fried_dir, name + '.png')).convert('RGBA').resize((thumb, thumb), Image.BILINEAR)

        left_tile = chk.copy()
        left_tile.alpha_composite(orig)
        right_tile = chk.copy()
        right_tile.alpha_composite(fried)

        canvas.paste(left_tile, (x0, y0))
        canvas.paste(right_tile, (x0 + thumb + pair_gap, y0))
        label = name if len(name) <= 20 else name[:19] + '~'
        draw.text((x0, y0 + thumb + 3), label, fill=(210, 212, 220, 255))

    os.makedirs(os.path.dirname(os.path.abspath(preview_path)), exist_ok=True)
    canvas.convert('RGB').save(preview_path, format='PNG', optimize=True)
    return len(selected)


def main():
    args = parse_args()
    refined_dir = os.path.join(args.textures_dir, 'png', 'refined')
    fried_dir = os.path.join(args.textures_dir, 'png', 'fried')
    icons_dir = os.path.join(args.textures_dir, 'png', 'icons')

    block_cnt = process_blocks(refined_dir, fried_dir)
    sheet_cnt, cell_cnt = process_icon_sheets(icons_dir)
    prev_cnt = build_contact_sheet(refined_dir, fried_dir, args.preview)

    print(f'Deepfried {block_cnt} blocks -> {fried_dir}')
    print(f'Deepfried {sheet_cnt} front+back icon sheet pairs ({cell_cnt} non-empty cells) -> {icons_dir}')
    print(f'Wrote {prev_cnt}-block contact sheet -> {args.preview}')


if __name__ == '__main__':
    main()
