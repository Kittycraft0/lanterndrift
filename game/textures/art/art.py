#!/usr/bin/env python3
"""Procedural 16x16 RGBA pixel-art generator for Lanterndrift todo.json assets."""

from __future__ import annotations

import json
import math
import zlib
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
PNG_DIR = ROOT.parent / "png"
REFINED_DIR = PNG_DIR / "refined"
PIXEL_DIR = PNG_DIR / "pixel"
TODO_PATH = ROOT / "todo.json"
BLOCK_OUT = ROOT / "block"
ITEM_OUT = ROOT / "item"

WOODS = [
    "oak", "spruce", "birch", "jungle", "acacia", "dark_oak",
    "mangrove", "cherry", "bamboo", "crimson", "warped", "pale_oak", "poplar",
]

COPPER_STAGES = {
    "copper": "copper_block",
    "exposed_copper": "exposed_copper",
    "weathered_copper": "weathered_copper",
    "oxidized_copper": "oxidized_copper",
}

_CACHE: dict[str, np.ndarray] = {}


def rng_for(name: str) -> np.random.Generator:
    seed = zlib.crc32(name.encode("utf-8")) & 0xFFFFFFFF
    return np.random.default_rng(seed)


def load_refined(name: str) -> np.ndarray:
    key = f"ref:{name}"
    if key not in _CACHE:
        arr = np.array(Image.open(REFINED_DIR / f"{name}.png").convert("RGBA"))
        _CACHE[key] = arr[::16, ::16].copy()
    return _CACHE[key].copy()


def load_pixel(name: str) -> np.ndarray:
    key = f"pix:{name}"
    if key not in _CACHE:
        arr = np.array(Image.open(PIXEL_DIR / f"{name}.png").convert("RGBA"))
        _CACHE[key] = arr[::16, ::16].copy()
    return _CACHE[key].copy()


def canvas() -> np.ndarray:
    return np.zeros((16, 16, 4), dtype=np.uint8)


def clamp_rgb(rgb: np.ndarray | tuple[int, int, int]) -> tuple[int, int, int]:
    return (
        int(max(0, min(255, round(rgb[0])))),
        int(max(0, min(255, round(rgb[1])))),
        int(max(0, min(255, round(rgb[2])))),
    )


def scale_col(col: tuple[int, int, int], factor: float, bias: float = 0.0) -> tuple[int, int, int]:
    return clamp_rgb((col[0] * factor + bias, col[1] * factor + bias, col[2] * factor + bias))


def mix_col(a: tuple[int, int, int], b: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return clamp_rgb((a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t, a[2] * (1 - t) + b[2] * t))


def palette_ramp(tex: np.ndarray) -> dict[str, tuple[int, int, int]]:
    opaque = tex[tex[:, :, 3] > 0][:, :3]
    if len(opaque) == 0:
        return {"dark": (60, 60, 60), "mid": (128, 128, 128), "light": (190, 190, 190), "hi": (220, 220, 220)}
    lum = 0.299 * opaque[:, 0] + 0.587 * opaque[:, 1] + 0.114 * opaque[:, 2]
    order = np.argsort(lum)
    s = opaque[order]
    n = len(s)
    return {
        "deep": tuple(int(v) for v in s[max(0, int(n * 0.05))]),
        "dark": tuple(int(v) for v in s[max(0, int(n * 0.18))]),
        "mid": tuple(int(v) for v in s[int(n * 0.50)]),
        "light": tuple(int(v) for v in s[min(n - 1, int(n * 0.80))]),
        "hi": tuple(int(v) for v in s[min(n - 1, int(n * 0.94))]),
    }


def px(img: np.ndarray, x: int, y: int, col: tuple[int, ...]) -> None:
    if 0 <= x < 16 and 0 <= y < 16:
        if len(col) == 3:
            img[y, x] = (col[0], col[1], col[2], 255)
        else:
            img[y, x] = col


def rect(img: np.ndarray, x0: int, y0: int, x1: int, y1: int, col: tuple[int, ...]) -> None:
    x0c, x1c = max(0, x0), min(15, x1)
    y0c, y1c = max(0, y0), min(15, y1)
    if x0c > x1c or y0c > y1c:
        return
    c = (col[0], col[1], col[2], 255) if len(col) == 3 else col
    img[y0c : y1c + 1, x0c : x1c + 1] = c


def line(img: np.ndarray, x0: int, y0: int, x1: int, y1: int, col: tuple[int, ...]) -> None:
    dx = abs(x1 - x0)
    dy = abs(y1 - y0)
    sx = 1 if x0 < x1 else -1
    sy = 1 if y0 < y1 else -1
    err = dx - dy
    x, y = x0, y0
    while True:
        px(img, x, y, col)
        if x == x1 and y == y1:
            break
        e2 = 2 * err
        if e2 > -dy:
            err -= dy
            x += sx
        if e2 < dx:
            err += dx
            y += sy


def bevel_box(
    img: np.ndarray,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    hi: tuple[int, int, int],
    lo: tuple[int, int, int],
    fill: tuple[int, int, int] | None = None,
) -> None:
    if fill is not None:
        rect(img, x0, y0, x1, y1, fill)
    for x in range(x0, x1 + 1):
        px(img, x, y0, hi)
        px(img, x, y1, lo)
    for y in range(y0, y1 + 1):
        px(img, x0, y, hi)
        px(img, x1, y, lo)
    px(img, x1, y0, mix_col(hi, lo, 0.5))
    px(img, x0, y1, mix_col(hi, lo, 0.5))


def shade_texture(img: np.ndarray, factor: float, rng: np.random.Generator | None = None, jitter: int = 0) -> np.ndarray:
    out = img.copy().astype(np.int16)
    mask = out[:, :, 3] > 0
    out[mask, :3] = np.round(out[mask, :3] * factor).astype(np.int16)
    if rng is not None and jitter > 0:
        noise = rng.integers(-jitter, jitter + 1, size=(16, 16, 1))
        out[:, :, :3] += np.where(mask[:, :, None], noise, 0)
    out[:, :, :3] = np.clip(out[:, :, :3], 0, 255)
    return out.astype(np.uint8)


def tint_texture(img: np.ndarray, target_rgb: tuple[int, int, int], strength: float = 0.65) -> np.ndarray:
    out = img.copy().astype(np.float32)
    mask = out[:, :, 3] > 0
    lum = (0.299 * out[:, :, 0] + 0.587 * out[:, :, 1] + 0.114 * out[:, :, 2]) / 128.0
    for c in range(3):
        tinted = np.clip(target_rgb[c] * lum, 0, 255)
        out[mask, c] = out[mask, c] * (1.0 - strength) + tinted[mask] * strength
    return np.clip(out, 0, 255).astype(np.uint8)


# ---------------------------------------------------------------------------
# 1. WOOD SIGNS, HANGING SIGNS, SHELVES, BAMBOO PARTICLES
# ---------------------------------------------------------------------------

def make_wood_sign(wood: str) -> np.ndarray:
    planks = load_refined(f"{wood}_planks")
    pal = palette_ramp(planks)
    rng = rng_for(f"{wood}_sign")
    img = canvas()

    # Post at bottom center
    post_dark = scale_col(pal["deep"], 0.72)
    post_mid = scale_col(pal["dark"], 0.85)
    rect(img, 7, 10, 8, 15, post_mid)
    px(img, 7, 15, post_dark)
    px(img, 8, 15, post_dark)
    px(img, 7, 11, post_dark)
    px(img, 8, 10, post_dark)

    # Board body (rows 2..9, cols 1..14) using actual plank texture
    for y in range(2, 10):
        for x in range(1, 15):
            img[y, x] = planks[y, x]

    # Crisp dark bevel outline & inner highlight
    border_hi = pal["hi"]
    border_lo = scale_col(pal["deep"], 0.68)
    bevel_box(img, 1, 2, 14, 9, border_lo, border_lo)
    for x in range(2, 14):
        px(img, x, 3, mix_col(tuple(img[3, x, :3]), border_hi, 0.35))
        px(img, x, 8, mix_col(tuple(img[8, x, :3]), border_lo, 0.35))

    # Subtle horizontal etched plank lines (not text!) and corner iron rivets
    rivet = (86, 90, 96)
    for rx, ry in [(2, 3), (13, 3), (2, 8), (13, 8)]:
        px(img, rx, ry, rivet)
    for x in range(3, 13):
        if rng.random() > 0.2:
            px(img, x, 5, mix_col(tuple(planks[5, x, :3]), pal["dark"], 0.45))
        if rng.random() > 0.3:
            px(img, x, 7, mix_col(tuple(planks[7, x, :3]), pal["dark"], 0.35))
    return img


def make_wood_hanging_sign(wood: str) -> np.ndarray:
    planks = load_refined(f"{wood}_planks")
    pal = palette_ramp(planks)
    img = canvas()

    iron_hi = (145, 150, 160)
    iron_mid = (96, 102, 112)
    iron_lo = (56, 60, 68)

    # Top crossbar & two suspension chains
    rect(img, 1, 0, 14, 1, iron_mid)
    for x in range(1, 15):
        px(img, x, 0, iron_hi)
        px(img, x, 1, iron_lo)
    for cx in (3, 12):
        px(img, cx, 2, iron_hi)
        px(img, cx, 3, iron_lo)
        px(img, cx, 4, iron_hi)
        px(img, cx, 5, iron_mid)

    # Sign plaque (rows 5..14, cols 2..13)
    for y in range(5, 15):
        for x in range(2, 14):
            img[y, x] = planks[y, x]
    border = scale_col(pal["deep"], 0.65)
    bevel_box(img, 2, 5, 13, 14, border, border)
    for x in range(3, 13):
        px(img, x, 6, mix_col(tuple(planks[6, x, :3]), pal["hi"], 0.35))
        px(img, x, 13, mix_col(tuple(planks[13, x, :3]), pal["deep"], 0.35))
    # Ring mounts on plaque
    px(img, 3, 6, iron_hi)
    px(img, 12, 6, iron_hi)
    # Subtle grain band
    for x in range(4, 12):
        px(img, x, 9, mix_col(tuple(planks[9, x, :3]), pal["dark"], 0.4))
    return img


def make_wood_shelf(wood: str) -> np.ndarray:
    planks = load_refined(f"{wood}_planks")
    log_name = f"{wood}_stem" if wood in ("crimson", "warped") else (f"{wood}_block" if wood == "bamboo" else f"{wood}_log")
    log = load_refined(log_name)
    pal = palette_ramp(planks)
    lpal = palette_ramp(log)
    img = planks.copy()

    # Outer frame from log/dark plank tones (tiling outer edge)
    frame_mid = lpal["mid"]
    frame_dark = scale_col(pal["deep"], 0.65)
    frame_hi = pal["hi"]
    bevel_box(img, 0, 0, 15, 15, frame_hi, frame_dark)
    rect(img, 1, 1, 14, 1, frame_mid)
    rect(img, 1, 14, 14, 14, frame_dark)
    rect(img, 1, 1, 1, 14, frame_mid)
    rect(img, 14, 1, 14, 14, frame_dark)

    # Recessed shelf niche (two shelves: top cubby rows 2..6, bottom cubby rows 9..13)
    back_dark = scale_col(pal["deep"], 0.42)
    back_mid = scale_col(pal["dark"], 0.56)
    for y_top, y_bot in [(2, 6), (9, 13)]:
        rect(img, 2, y_top, 13, y_bot, back_mid)
        rect(img, 2, y_top, 13, y_top, back_dark)  # top inner shadow
        rect(img, 2, y_top, 2, y_bot, back_dark)    # left inner shadow
        # Vertical center cubby dividers (3 compartments)
        for dx in (5, 10):
            rect(img, dx, y_top, dx, y_bot, scale_col(pal["dark"], 0.78))
            rect(img, dx + 1, y_top, dx + 1, y_bot, back_dark)

    # Horizontal middle shelf board (rows 7..8)
    for x in range(1, 15):
        img[7, x] = (*mix_col(tuple(planks[7, x, :3]), pal["hi"], 0.25), 255)
        img[8, x] = (*scale_col(tuple(planks[8, x, :3]), 0.78), 255)
    return img


def make_bamboo_particle() -> np.ndarray:
    return load_refined("bamboo_planks")


# ---------------------------------------------------------------------------
# 2. CHISELED STONE / BRICK BLOCKS
# ---------------------------------------------------------------------------

def make_chiseled_stone(name: str) -> np.ndarray:
    rng = rng_for(name)
    if name == "chiseled_cinnabar":
        base = load_refined("cinnabar")
        bricks = load_refined("cinnabar_bricks")
        style = "cinnabar"
    elif name == "chiseled_resin_bricks":
        base = load_refined("resin_bricks")
        bricks = base
        style = "resin"
    elif name == "chiseled_sulfur":
        base = load_refined("sulfur")
        bricks = load_refined("sulfur_bricks")
        style = "sulfur"
    elif name == "chiseled_tuff":
        base = load_refined("tuff")
        bricks = load_refined("tuff_bricks")
        style = "tuff"
    else:  # chiseled_tuff_bricks
        base = load_refined("tuff_bricks")
        bricks = base
        style = "tuff_bricks"

    pal = palette_ramp(base)
    img = base.copy()
    deep = scale_col(pal["deep"], 0.65)
    dark = scale_col(pal["dark"], 0.85)
    mid = pal["mid"]
    hi = scale_col(pal["hi"], 1.08)

    # Outer carved molding
    bevel_box(img, 0, 0, 15, 15, hi, deep)
    if style == "tuff_bricks":
        # Brick notched border around a carved arch motif
        for x in (4, 11):
            px(img, x, 0, deep)
            px(img, x, 1, deep)
            px(img, x, 14, deep)
            px(img, x, 15, deep)
        bevel_box(img, 2, 2, 13, 13, deep, hi, fill=mid)
        rect(img, 4, 4, 11, 11, dark)
        # Carved arch & pillar
        rect(img, 5, 5, 10, 6, hi)
        rect(img, 6, 6, 9, 10, deep)
        rect(img, 7, 7, 8, 9, hi)
    elif style == "tuff":
        # Concentric stepped key-spiral relief
        bevel_box(img, 2, 2, 13, 13, deep, hi, fill=mid)
        bevel_box(img, 4, 4, 11, 11, hi, deep, fill=dark)
        rect(img, 6, 6, 9, 9, mid)
        px(img, 7, 7, hi)
        px(img, 8, 8, hi)
        px(img, 8, 7, deep)
        px(img, 7, 8, deep)
    elif style == "resin":
        # Stepped amber resin notches with diamond drop center
        bevel_box(img, 2, 2, 13, 13, deep, hi, fill=bricks[4:16, 4:16].mean(axis=(0, 1))[:3].astype(int))
        rect(img, 3, 3, 12, 12, dark)
        for d in range(4):
            rect(img, 7 - d, 4 + d, 8 + d, 4 + d, hi if d < 2 else mid)
            rect(img, 7 - d, 11 - d, 8 + d, 11 - d, mid if d < 2 else deep)
        rect(img, 7, 6, 8, 9, scale_col(hi, 1.15))
    elif style == "sulfur":
        # Crystalline octagon + cross-cut facets
        bevel_box(img, 2, 2, 13, 13, deep, hi, fill=mid)
        rect(img, 4, 4, 11, 11, dark)
        for i in range(4):
            px(img, 4 + i, 4 + i, hi)
            px(img, 11 - i, 4 + i, hi)
            px(img, 4 + i, 11 - i, deep)
            px(img, 11 - i, 11 - i, deep)
        rect(img, 6, 6, 9, 9, hi)
        rect(img, 7, 7, 8, 8, deep)
    else:  # cinnabar
        # Carved vermilion tablet with double-line inset & diamond crest
        bevel_box(img, 2, 2, 13, 13, deep, hi, fill=mid)
        bevel_box(img, 4, 4, 11, 11, hi, deep, fill=dark)
        for k in range(3):
            px(img, 7 + k // 2, 5 + k, hi)
            px(img, 8 - k // 2, 5 + k, hi)
        rect(img, 6, 7, 9, 8, hi)
        rect(img, 7, 7, 8, 8, scale_col(hi, 1.18))

    # Subtle stone speckle for organic texture
    for y in range(1, 15):
        for x in range(1, 15):
            if rng.random() < 0.18:
                c = tuple(int(v) for v in img[y, x, :3])
                img[y, x, :3] = scale_col(c, 0.94 if rng.random() < 0.5 else 1.06)
    return img


# ---------------------------------------------------------------------------
# 3. COPPER BULBS & LIGHTNING ROD ON
# ---------------------------------------------------------------------------

def make_copper_bulb(stage: str, lit: bool, powered: bool) -> np.ndarray:
    base = load_refined(COPPER_STAGES[stage])
    pal = palette_ramp(base)
    img = base.copy()

    # Outer copper casing with corner rivets
    bevel_box(img, 0, 0, 15, 15, pal["hi"], scale_col(pal["deep"], 0.72))
    rivet = pal["deep"]
    for rx, ry in [(2, 2), (13, 2), (2, 13), (13, 13)]:
        px(img, rx, ry, rivet)
        px(img, rx + (1 if rx == 2 else -1), ry, pal["hi"])

    # Recessed metallic housing collar (3..12)
    collar_dark = scale_col(pal["deep"], 0.65)
    bevel_box(img, 3, 3, 12, 12, collar_dark, pal["light"], fill=pal["mid"])

    # Cross/octagonal lamp glass (4..11)
    if lit:
        glass_outer = (224, 152, 56)
        glass_mid = (252, 214, 118)
        glass_core = (255, 246, 200)
    else:
        glass_outer = (36, 40, 44)
        glass_mid = (56, 62, 68)
        glass_core = (72, 80, 86)

    rect(img, 4, 5, 11, 10, glass_outer)
    rect(img, 5, 4, 10, 11, glass_outer)
    rect(img, 5, 5, 10, 10, glass_mid)
    rect(img, 6, 6, 9, 9, glass_core)

    # Center redstone power diode (7..8, 7..8) + subtle rim pin
    if powered:
        rect(img, 7, 7, 8, 8, (238, 44, 44))
        px(img, 7, 7, (255, 140, 120))
        # Also a small redstone pin on top bezel so powered is unmistakable even from afar
        px(img, 7, 1, (220, 38, 38))
        px(img, 8, 1, (255, 96, 80))
    else:
        rect(img, 7, 7, 8, 8, (30, 32, 36))
    return img


def make_lightning_rod_on() -> np.ndarray:
    rod = load_refined("lightning_rod")
    img = rod.copy()
    # Add bright white-cyan electric arc/charge across the 4-column repeating UV cylinder
    arc_core = (245, 255, 255)
    arc_cyan = (150, 245, 255)
    arc_gold = (255, 232, 140)
    for base_x in (0, 4, 8, 12):
        # Energized top collar
        px(img, base_x + 1, 0, arc_core)
        px(img, base_x + 2, 0, arc_cyan)
        px(img, base_x + 1, 1, arc_gold)
        px(img, base_x + 2, 1, arc_core)
        # Crackling vertical lightning streaks down the shaft
        for y in range(2, 15):
            if y % 3 == 0:
                px(img, base_x + 1, y, arc_core)
                px(img, base_x + 2, y, arc_cyan)
            elif y % 3 == 1:
                px(img, base_x + 2, y, arc_cyan)
        px(img, base_x + 1, 15, arc_gold)
    return img


# ---------------------------------------------------------------------------
# 4. CRAFTER FAMILY
# ---------------------------------------------------------------------------

def make_crafter(name: str) -> np.ndarray:
    stone = load_refined("stone")
    iron = load_refined("iron_block")
    spal = palette_ramp(stone)
    ipal = palette_ramp(iron)

    crafting = name.endswith("_crafting")
    triggered = name.endswith("_triggered")
    base_face = name.replace("_crafting", "").replace("_triggered", "")

    img = shade_texture(stone, 0.72)
    frame_hi = ipal["light"]
    frame_mid = ipal["mid"]
    frame_lo = scale_col(spal["deep"], 0.65)
    plate = scale_col(spal["dark"], 0.85)

    bevel_box(img, 0, 0, 15, 15, frame_hi, frame_lo)
    rect(img, 1, 1, 14, 14, frame_mid)
    bevel_box(img, 2, 2, 13, 13, frame_lo, frame_hi, fill=plate)

    # Corner iron rivets
    for rx, ry in [(1, 1), (14, 1), (1, 14), (14, 14)]:
        px(img, rx, ry, frame_lo)

    glow_amber = (255, 178, 54)
    glow_hot = (255, 236, 150)
    glow_red = (232, 46, 46)
    glow_red_hi = (255, 135, 110)

    if base_face == "crafter_bottom":
        rect(img, 4, 4, 11, 11, scale_col(spal["deep"], 0.55))
        for k in (5, 8, 10):
            line(img, 4, k, 11, k, frame_lo)
            line(img, k, 4, k, 11, frame_lo)
        return img

    if base_face == "crafter_north":
        # 3x3 crafting grid window at center (cols 3..12, rows 3..12)
        bevel_box(img, 3, 3, 12, 12, frame_lo, frame_hi, fill=(44, 42, 46))
        for gy in range(3):
            for gx in range(3):
                sx0 = 4 + gx * 3
                sy0 = 4 + gy * 3
                if crafting:
                    rect(img, sx0, sy0, sx0 + 1, sy0 + 1, glow_amber)
                    px(img, sx0, sy0, glow_hot)
                else:
                    rect(img, sx0, sy0, sx0 + 1, sy0 + 1, (76, 78, 84))
                    px(img, sx0, sy0, (104, 108, 114))
        if crafting:
            px(img, 7, 1, glow_hot)
            px(img, 8, 1, glow_amber)
        return img

    if base_face == "crafter_south":
        # Output slot + redstone discharge indicator
        bevel_box(img, 4, 5, 11, 11, frame_lo, frame_hi, fill=(36, 36, 40))
        rect(img, 5, 6, 10, 10, glow_red if triggered else (24, 24, 28))
        if triggered:
            rect(img, 6, 7, 9, 9, glow_red_hi)
            rect(img, 6, 2, 9, 3, glow_red)
            px(img, 7, 2, glow_red_hi)
        else:
            rect(img, 6, 2, 9, 3, (64, 34, 34))
        return img

    if base_face == "crafter_top":
        # Top mechanical punch-chute + 3x3 dot indicator
        bevel_box(img, 3, 3, 12, 12, frame_lo, frame_hi, fill=(58, 60, 66))
        rect(img, 5, 5, 10, 10, (32, 34, 38))
        for gy in (5, 7, 9):
            for gx in (5, 7, 9):
                if crafting:
                    px(img, gx, gy, glow_hot)
                elif triggered:
                    px(img, gx, gy, glow_red_hi)
                else:
                    px(img, gx, gy, (88, 92, 98))
        if crafting:
            bevel_box(img, 4, 4, 11, 11, glow_amber, glow_amber)
        elif triggered:
            bevel_box(img, 4, 4, 11, 11, glow_red, glow_red)
        return img

    # crafter_east / crafter_west: side housings with gear seam + state jewel
    is_east = base_face == "crafter_east"
    # Horizontal mechanical seam + side vent slots
    rect(img, 2, 7, 13, 8, frame_lo)
    for vx in (4, 6, 9, 11):
        px(img, vx, 4, frame_lo)
        px(img, vx, 5, (36, 38, 42))
    # Indicator jewel & directional arrow tab
    jx = 10 if is_east else 4
    if crafting:
        rect(img, jx, 10, jx + 1, 11, glow_amber)
        px(img, jx, 10, glow_hot)
        rect(img, 2, 7, 13, 7, glow_amber)
    elif triggered:
        rect(img, jx, 10, jx + 1, 11, glow_red)
        px(img, jx, 10, glow_red_hi)
        rect(img, 2, 8, 13, 8, glow_red)
    else:
        rect(img, jx, 10, jx + 1, 11, (48, 50, 56))
    return img


# ---------------------------------------------------------------------------
# 5. CREAKING HEART
# ---------------------------------------------------------------------------

def make_creaking_heart(name: str) -> np.ndarray:
    is_top = "_top" in name
    awake = name.endswith("_awake")
    dormant = name.endswith("_dormant")
    rng = rng_for(name)

    if is_top:
        bark = load_refined("pale_oak_log_top")
        pal = palette_ramp(bark)
        img = bark.copy()
        # Heartwood core in center (cols 5..10, rows 5..10)
        bevel_box(img, 4, 4, 11, 11, pal["deep"], pal["dark"], fill=pal["dark"])
        if awake:
            rect(img, 5, 5, 10, 10, (215, 92, 18))
            rect(img, 6, 6, 9, 9, (255, 168, 42))
            rect(img, 7, 7, 8, 8, (255, 234, 145))
        elif dormant:
            rect(img, 5, 5, 10, 10, (78, 44, 24))
            rect(img, 6, 6, 9, 9, (112, 62, 30))
            px(img, 7, 7, (140, 78, 36))
        else:
            rect(img, 5, 5, 10, 10, scale_col(pal["deep"], 0.65))
            rect(img, 6, 6, 9, 9, scale_col(pal["dark"], 0.72))
        return img

    bark = load_refined("pale_oak_log")
    pal = palette_ramp(bark)
    img = bark.copy()
    deep = scale_col(pal["deep"], 0.6)

    # Vertical split bark fissure down the middle
    for y in range(16):
        dx = -1 if y % 5 == 0 else (1 if y % 7 == 0 else 0)
        px(img, 6 + dx, y, deep)
        px(img, 9 + dx, y, deep)
        if awake and 3 <= y <= 12:
            px(img, 7 + dx, y, (238, 118, 24))
            px(img, 8 + dx, y, (255, 198, 68) if 5 <= y <= 10 else (238, 118, 24))
        elif dormant and 4 <= y <= 11:
            px(img, 7 + dx, y, (92, 50, 26))
            px(img, 8 + dx, y, (118, 66, 32))
        else:
            px(img, 7 + dx, y, scale_col(deep, 0.8))
            px(img, 8 + dx, y, pal["dark"])

    # Horizontal resin knots near center
    if awake:
        rect(img, 6, 7, 9, 8, (255, 224, 110))
        px(img, 5, 7, (215, 92, 18))
        px(img, 10, 8, (215, 92, 18))
    elif dormant:
        rect(img, 6, 7, 9, 8, (118, 66, 32))
    # Tiny bark variation
    for _ in range(10):
        rx, ry = int(rng.integers(0, 5)), int(rng.integers(0, 16))
        px(img, rx, ry, pal["dark"])
    return img


# ---------------------------------------------------------------------------
# 6. DRIPLEAF FAMILY
# ---------------------------------------------------------------------------

def make_dripleaf(name: str) -> np.ndarray:
    moss = load_refined("moss_block")
    pal = palette_ramp(moss)
    deep_g = scale_col(pal["deep"], 0.72)
    dark_g = pal["dark"]
    mid_g = pal["mid"]
    light_g = scale_col(pal["light"], 1.12)
    hi_g = scale_col(pal["hi"], 1.2)
    stem_g = mix_col(dark_g, (74, 96, 44), 0.5)

    img = canvas()
    if name == "big_dripleaf_top":
        # Lush broad ribbed leaf pad filling 16x16 with slight rounded corners & center midrib
        rect(img, 0, 0, 15, 15, mid_g)
        for y in range(16):
            for x in range(16):
                if (x + y) % 4 == 0:
                    px(img, x, y, light_g)
                elif (x * 3 + y) % 5 == 0:
                    px(img, x, y, dark_g)
        # Central leaf midrib & diagonal veins
        line(img, 7, 0, 7, 15, deep_g)
        line(img, 8, 0, 8, 15, hi_g)
        for v in (3, 7, 11):
            line(img, 7, v, 2, max(0, v - 3), light_g)
            line(img, 8, v, 13, max(0, v - 3), light_g)
            line(img, 7, v + 1, 2, max(0, v - 2), dark_g)
            line(img, 8, v + 1, 13, max(0, v - 2), dark_g)
        bevel_box(img, 0, 0, 15, 15, hi_g, deep_g)
        return img

    if name == "big_dripleaf_side":
        # Curled leaf edge across top rows 0..5, transparent below
        rect(img, 0, 0, 15, 3, mid_g)
        rect(img, 0, 0, 15, 0, hi_g)
        rect(img, 0, 3, 15, 4, dark_g)
        for x in range(16):
            if x % 3 == 0:
                px(img, x, 5, deep_g)
                px(img, x, 2, light_g)
        return img

    if name == "big_dripleaf_tip":
        # Drooping tapered green tip along top-center
        for y in range(10):
            half = max(0, 6 - y // 2)
            for x in range(8 - half, 8 + half):
                px(img, x, y, light_g if x < 8 else mid_g)
            px(img, 8 - half, y, deep_g)
            px(img, 7 + half, y, deep_g)
        line(img, 7, 0, 7, 8, hi_g)
        return img

    if name == "big_dripleaf_stem":
        for y in range(16):
            px(img, 6, y, deep_g)
            px(img, 7, y, light_g)
            px(img, 8, y, mid_g)
            px(img, 9, y, deep_g)
            if y in (4, 11):
                px(img, 6, y, hi_g)
                px(img, 9, y, dark_g)
        return img

    if name == "small_dripleaf_top":
        # 4 small heart-shaped green leaves around a central node
        for cx, cy in [(4, 4), (11, 4), (4, 11), (11, 11)]:
            rect(img, cx - 2, cy - 2, cx + 2, cy + 2, mid_g)
            rect(img, cx - 1, cy - 1, cx + 1, cy + 1, light_g)
            px(img, cx, cy, hi_g)
            for dx, dy in [(-2, -2), (2, -2), (-2, 2), (2, 2)]:
                px(img, cx + dx, cy + dy, (0, 0, 0, 0))
            px(img, cx, cy + 2, deep_g)
        rect(img, 7, 7, 8, 8, stem_g)
        return img

    if name == "small_dripleaf_side":
        rect(img, 2, 1, 13, 4, mid_g)
        rect(img, 3, 1, 12, 2, light_g)
        rect(img, 2, 4, 13, 5, deep_g)
        px(img, 2, 1, (0, 0, 0, 0))
        px(img, 13, 1, (0, 0, 0, 0))
        return img

    if name == "small_dripleaf_stem_top":
        line(img, 7, 2, 7, 15, light_g)
        line(img, 8, 2, 8, 15, deep_g)
        # Small sprouting leaves
        rect(img, 3, 4, 6, 6, mid_g)
        px(img, 4, 4, hi_g)
        rect(img, 9, 7, 12, 9, mid_g)
        px(img, 10, 7, hi_g)
        return img

    # small_dripleaf_stem_bottom
    line(img, 7, 0, 7, 15, light_g)
    line(img, 8, 0, 8, 15, deep_g)
    rect(img, 6, 13, 9, 15, stem_g)
    px(img, 5, 15, deep_g)
    px(img, 10, 15, deep_g)
    return img


# ---------------------------------------------------------------------------
# 7. PLANTS, FLOWERS, CROPS, AZALEA, PALE MOSS, EMISSIVES
# ---------------------------------------------------------------------------

def make_plant_or_emissive(name: str) -> np.ndarray:
    img = canvas()

    if name == "pink_petals_stem":
        # Tiny stems clustered matching pink_petals green calyxes
        for sx, sy in [(3, 4), (11, 5), (5, 11), (12, 12)]:
            px(img, sx, sy, (68, 122, 46))
            px(img, sx, sy + 1, (48, 92, 32))
            px(img, sx + 1, sy + 1, (86, 145, 58))
        return img

    if name == "wildflowers_stem":
        for sx, sy in [(2, 10), (5, 7), (9, 8), (13, 9)]:
            line(img, sx, sy, sx, 15, (62, 116, 44))
            px(img, sx - 1, sy + 2, (90, 148, 60))
        return img

    if name.startswith("pitcher_crop_"):
        stem_d = (44, 88, 56)
        stem_l = (76, 138, 84)
        cyan_d = (42, 112, 128)
        cyan_m = (64, 158, 174)
        cyan_l = (112, 208, 214)
        lip_o = (206, 104, 62)
        lip_hi = (238, 148, 92)

        if name in ("pitcher_crop_bottom", "pitcher_crop_bottom_stage_1"):
            # Young sprout / bulb at base
            rect(img, 6, 11, 9, 15, cyan_d)
            rect(img, 7, 10, 8, 14, cyan_m)
            px(img, 5, 12, stem_l)
            px(img, 10, 12, stem_l)
            if name == "pitcher_crop_bottom":
                px(img, 7, 9, lip_o)
            return img
        if name == "pitcher_crop_bottom_stage_2":
            rect(img, 5, 8, 10, 15, cyan_d)
            rect(img, 6, 7, 9, 14, cyan_m)
            px(img, 7, 8, cyan_l)
            line(img, 3, 11, 5, 13, stem_l)
            line(img, 12, 11, 10, 13, stem_l)
            return img
        if name == "pitcher_crop_bottom_stage_3":
            rect(img, 4, 4, 11, 15, cyan_d)
            rect(img, 5, 3, 10, 14, cyan_m)
            rect(img, 6, 5, 8, 12, cyan_l)
            line(img, 2, 9, 4, 13, stem_d)
            line(img, 13, 9, 11, 13, stem_d)
            return img
        if name == "pitcher_crop_bottom_stage_4":
            rect(img, 3, 0, 12, 15, cyan_d)
            rect(img, 4, 0, 11, 14, cyan_m)
            rect(img, 5, 2, 8, 12, cyan_l)
            line(img, 2, 6, 3, 13, stem_l)
            line(img, 13, 6, 12, 13, stem_l)
            return img
        if name == "pitcher_crop_side":
            for y in range(6, 16):
                px(img, 6, y, stem_d)
                px(img, 7, y, stem_l)
                px(img, 8, y, stem_d)
            rect(img, 4, 8, 6, 11, stem_l)
            rect(img, 9, 10, 11, 13, stem_l)
            return img
        if name in ("pitcher_crop_top", "pitcher_crop_top_stage_3"):
            rect(img, 5, 8, 10, 15, cyan_m)
            rect(img, 4, 6, 11, 8, lip_o)
            rect(img, 5, 6, 10, 7, lip_hi)
            rect(img, 6, 9, 9, 14, cyan_l)
            return img
        # pitcher_crop_top_stage_4
        rect(img, 4, 6, 11, 15, cyan_m)
        rect(img, 6, 7, 9, 14, cyan_l)
        rect(img, 3, 3, 12, 6, lip_o)
        rect(img, 4, 2, 11, 4, lip_hi)
        rect(img, 6, 4, 9, 6, (88, 36, 52))
        return img

    if name == "torchflower_crop_stage0":
        line(img, 7, 11, 7, 15, (56, 108, 42))
        line(img, 8, 12, 8, 15, (42, 86, 32))
        rect(img, 5, 11, 6, 12, (88, 148, 62))
        rect(img, 9, 11, 10, 12, (88, 148, 62))
        return img

    if name == "torchflower_crop_stage1":
        line(img, 7, 7, 7, 15, (64, 124, 48))
        line(img, 8, 8, 8, 15, (46, 94, 34))
        line(img, 4, 10, 6, 12, (88, 148, 62))
        line(img, 11, 10, 9, 12, (88, 148, 62))
        rect(img, 6, 5, 9, 7, (226, 118, 38))
        px(img, 7, 4, (255, 198, 72))
        px(img, 8, 5, (255, 198, 72))
        return img

    if name == "spore_blossom":
        petal_d = (146, 68, 98)
        petal_m = (196, 102, 136)
        petal_l = (232, 152, 178)
        # Wide 6-petal rosette
        for y in range(16):
            for x in range(16):
                dx, dy = x - 7.5, y - 7.5
                r = math.hypot(dx, dy)
                ang = math.atan2(dy, dx)
                lobe = 5.6 + 1.6 * math.cos(5 * ang)
                if r <= lobe:
                    if r < 2.1:
                        px(img, x, y, (245, 206, 92))
                    elif r < 3.4:
                        px(img, x, y, petal_d)
                    elif r < lobe - 1.0:
                        px(img, x, y, petal_m)
                    else:
                        px(img, x, y, petal_l)
        px(img, 7, 7, (255, 242, 168))
        return img

    if name == "spore_blossom_base":
        moss = load_refined("moss_block")
        pal = palette_ramp(moss)
        for y in range(4, 12):
            for x in range(4, 12):
                if math.hypot(x - 7.5, y - 7.5) <= 4.3:
                    px(img, x, y, pal["mid"] if (x + y) % 2 == 0 else pal["light"])
        for x in range(6, 10):
            px(img, x, 4, pal["deep"])
            px(img, x, 11, pal["deep"])
        return img

    if name in ("azalea_side", "flowering_azalea_side", "potted_azalea_bush_side", "potted_flowering_azalea_bush_side"):
        top = load_refined("flowering_azalea_top" if "flowering" in name else "azalea_top")
        pal = palette_ramp(top)
        rng = rng_for(name)
        is_potted = "potted" in name
        foliage_y1 = 9 if is_potted else 10
        x_lo = 2 if is_potted else 0
        x_hi = 13 if is_potted else 15
        # Bushy upper canopy
        for y in range(0, foliage_y1 + 1):
            for x in range(x_lo, x_hi + 1):
                if y == foliage_y1 and rng.random() < 0.3:
                    continue
                img[y, x] = top[y, x]
        # Woody stems below
        bark = (96, 68, 44)
        bark_d = (66, 46, 30)
        rect(img, 7, foliage_y1, 8, 15, bark)
        px(img, 8, foliage_y1 + 2, bark_d)
        if not is_potted:
            line(img, 4, foliage_y1, 7, 13, bark_d)
            line(img, 11, foliage_y1, 8, 13, bark)
        if "flowering" in name:
            blooms = [(3, 3), (11, 2), (6, 6), (12, 7), (4, 8), (9, 4)]
            for bx, by in blooms:
                if x_lo <= bx <= x_hi and by <= foliage_y1:
                    px(img, bx, by, (238, 128, 186))
                    px(img, bx + 1, by, (255, 186, 224))
                    px(img, bx, by + 1, (206, 86, 150))
        return img

    if name in ("pale_moss_carpet_side_small", "pale_moss_carpet_side_tall"):
        pm = load_refined("pale_moss_block")
        pal = palette_ramp(pm)
        rng = rng_for(name)
        max_len = 6 if name.endswith("small") else 14
        for x in range(16):
            col_len = int(rng.integers(max(2, max_len - 4), max_len + 1))
            for y in range(col_len):
                c = pal["light"] if y < 2 else (pal["mid"] if y < col_len - 1 else pal["dark"])
                px(img, x, y, c)
        return img

    if name == "firefly_bush_emissive":
        # Glowing warm chartreuse-gold fireflies floating around and within firefly_bush
        sparks = [
            (3, 5, (236, 255, 110)),
            (11, 4, (255, 244, 128)),
            (6, 7, (220, 255, 96)),
            (9, 9, (255, 246, 140)),
            (13, 8, (210, 245, 90)),
            (4, 10, (255, 238, 112)),
            (7, 12, (236, 255, 110)),
            (10, 13, (225, 255, 104)),
        ]
        for sx, sy, col in sparks:
            px(img, sx, sy, col)
            # Soft 1px warm dim halo on one neighbor for readability
            px(img, sx + 1, sy, (180, 210, 72, 160))
        return img

    if name == "open_eyeblossom_emissive":
        # Align glowing amber petals strictly to the bright blossom coordinates of open_eyeblossom.png
        ref = load_refined("open_eyeblossom")
        for y in range(16):
            for x in range(16):
                r, g, b, a = ref[y, x]
                if a > 0 and r > 170:
                    if r > 240:
                        px(img, x, y, (255, 196, 92))
                    else:
                        px(img, x, y, (238, 140, 56))
        return img

    return img


# ---------------------------------------------------------------------------
# 8. SCULK FAMILY
# ---------------------------------------------------------------------------

def make_sculk(name: str) -> np.ndarray:
    sculk = load_refined("sculk")
    ss_side = load_refined("sculk_sensor_side")
    ss_bot = load_refined("sculk_sensor_bottom")
    shrieker_side = load_refined("sculk_shrieker_side")
    amethyst = load_refined("amethyst_block")

    spal = palette_ramp(sculk)
    teal_d = (12, 54, 68)
    teal_m = (20, 118, 136)
    teal_hi = (52, 224, 232)
    bone_d = (102, 116, 108)
    bone_m = (158, 174, 162)
    bone_hi = (212, 226, 214)

    img = canvas()

    if name in ("sculk_sensor_top", "calibrated_sculk_sensor_top"):
        img = ss_bot.copy()
        is_cal = name.startswith("calibrated_")
        trim = (146, 88, 206) if is_cal else teal_m
        trim_hi = (206, 148, 248) if is_cal else teal_hi
        bevel_box(img, 0, 0, 15, 15, trim, teal_d)
        # 4 tendril sockets
        for sx, sy in [(3, 3), (11, 3), (3, 11), (11, 11)]:
            rect(img, sx, sy, sx + 1, sy + 1, (8, 12, 18))
            px(img, sx, sy - 1, trim)
        # Center acoustic node
        rect(img, 6, 6, 9, 9, trim)
        rect(img, 7, 7, 8, 8, trim_hi)
        return img

    if name == "calibrated_sculk_sensor_input_side":
        img = ss_side.copy()
        apal = palette_ramp(amethyst)
        # Purple amethyst tuning arrow/socket on center-top of side
        rect(img, 5, 1, 10, 5, apal["dark"])
        rect(img, 6, 2, 9, 4, apal["mid"])
        px(img, 7, 3, apal["hi"])
        px(img, 8, 3, apal["hi"])
        line(img, 7, 6, 7, 9, (186, 126, 238))
        line(img, 8, 6, 8, 9, (146, 88, 206))
        return img

    if name == "calibrated_sculk_sensor_amethyst":
        apal = palette_ramp(amethyst)
        # Faceted purple amethyst spire on transparent background
        for y in range(2, 15):
            half = 1 if y < 5 else (2 if y < 10 else 3)
            for x in range(8 - half, 8 + half):
                col = apal["hi"] if x < 8 else (apal["mid"] if x == 8 else apal["dark"])
                px(img, x, y, col)
        px(img, 7, 1, (242, 210, 255))
        # Side mini crystal shards
        rect(img, 3, 9, 4, 14, apal["mid"])
        px(img, 3, 8, apal["hi"])
        rect(img, 11, 10, 12, 14, apal["dark"])
        px(img, 11, 9, apal["mid"])
        return img

    if name in ("sculk_sensor_tendril_active", "sculk_sensor_tendril_inactive"):
        active = name.endswith("_active")
        c_stem = teal_m if active else (24, 58, 66)
        c_edge = teal_hi if active else (38, 86, 94)
        c_tip = (176, 255, 255) if active else (58, 118, 126)
        # Sinuous sensory frond
        for y in range(3, 16):
            ox = 7 + (1 if y in (4, 5, 6, 11, 12) else 0)
            px(img, ox, y, c_stem)
            px(img, ox + 1, y, c_edge)
        # Glowing/muted sensory bulbs & tips
        for bx, by in [(6, 5), (10, 7), (5, 10), (10, 12)]:
            px(img, bx, by, c_edge)
            px(img, bx, by - 1, c_tip)
        rect(img, 7, 1, 8, 3, c_tip)
        return img

    if name == "sculk_catalyst_bottom":
        img = sculk.copy()
        bevel_box(img, 0, 0, 15, 15, bone_m, bone_d)
        rect(img, 3, 3, 12, 12, spal["deep"])
        for px_x, px_y in [(5, 5), (10, 5), (5, 10), (10, 10), (7, 7), (8, 8)]:
            px(img, px_x, px_y, teal_m)
        return img

    if name == "sculk_catalyst_side_bloom":
        img = load_refined("sculk_catalyst_side")
        # Blooming cyan spore veins climbing sides
        for x, y0 in [(2, 3), (5, 2), (10, 2), (13, 3), (7, 4)]:
            for y in range(y0, 8):
                px(img, x, y, teal_hi if y < y0 + 2 else teal_m)
        px(img, 4, 1, (168, 255, 255))
        px(img, 11, 1, (168, 255, 255))
        return img

    if name == "sculk_catalyst_top_bloom":
        img = load_refined("sculk_catalyst_top")
        rng = rng_for(name)
        bevel_box(img, 0, 0, 15, 15, bone_m, bone_d)
        # Bursting cyan bloom veins & bright spores
        for _ in range(36):
            rx, ry = int(rng.integers(2, 14)), int(rng.integers(2, 14))
            px(img, rx, ry, teal_hi if rng.random() < 0.45 else teal_m)
        rect(img, 6, 6, 9, 9, teal_hi)
        rect(img, 7, 7, 8, 8, (190, 255, 255))
        return img

    if name == "sculk_shrieker_top":
        img = shrieker_side.copy()
        bevel_box(img, 0, 0, 15, 15, bone_hi, bone_d)
        rect(img, 2, 2, 13, 13, bone_m)
        bevel_box(img, 3, 3, 12, 12, bone_d, bone_hi, fill=(10, 16, 22))
        rect(img, 5, 5, 10, 10, teal_d)
        return img

    # sculk_shrieker_inner_top / sculk_shrieker_can_summon_inner_top
    summon = "can_summon" in name
    rect(img, 0, 0, 15, 15, (10, 14, 20))
    bevel_box(img, 1, 1, 14, 14, bone_m, bone_d)
    bevel_box(img, 3, 3, 12, 12, teal_hi if summon else teal_d, teal_m if summon else (16, 36, 44))
    rect(img, 5, 5, 10, 10, (12, 20, 28))
    if summon:
        rect(img, 6, 6, 9, 9, teal_hi)
        rect(img, 7, 7, 8, 8, (196, 255, 255))
    else:
        rect(img, 6, 6, 9, 9, (22, 46, 56))
    return img


# ---------------------------------------------------------------------------
# 9. TRIAL SPAWNER & VAULT
# ---------------------------------------------------------------------------

def make_trial_spawner(name: str) -> np.ndarray:
    ominous = name.endswith("_ominous")
    active = "_active" in name
    ejecting = "_ejecting_reward" in name
    is_top = "_top_" in name
    is_bot = name == "trial_spawner_bottom"

    # Frame palette: warm forged bronze/copper vs cold ominous blue-steel
    if ominous:
        frame_hi = (118, 166, 198)
        frame_mid = (66, 104, 134)
        frame_lo = (34, 52, 74)
        glow_edge = (54, 178, 224)
        glow_core = (176, 248, 255)
    else:
        frame_hi = (188, 124, 86)
        frame_mid = (128, 82, 58)
        frame_lo = (58, 44, 42)
        glow_edge = (242, 132, 34)
        glow_core = (255, 228, 118)

    dark_core = (24, 28, 34)
    img = canvas()
    rect(img, 0, 0, 15, 15, dark_core)
    bevel_box(img, 0, 0, 15, 15, frame_hi, frame_lo)
    rect(img, 1, 1, 14, 14, frame_mid)

    if is_bot:
        rect(img, 2, 2, 13, 13, frame_lo)
        for x in (4, 8, 11):
            line(img, x, 2, x, 13, frame_mid)
            line(img, 2, x, 13, x, frame_mid)
        return img

    if is_top:
        # Grated top emitter ring
        rect(img, 2, 2, 13, 13, dark_core)
        for k in (4, 7, 8, 11):
            line(img, k, 2, k, 13, frame_lo)
            line(img, 2, k, 13, k, frame_lo)
        if ejecting:
            rect(img, 4, 4, 11, 11, glow_edge)
            rect(img, 5, 5, 10, 10, glow_core)
            rect(img, 7, 7, 8, 8, (255, 255, 255))
        elif active:
            rect(img, 5, 5, 10, 10, glow_edge)
            rect(img, 6, 6, 9, 9, glow_core)
        else:
            bevel_box(img, 5, 5, 10, 10, frame_hi, frame_lo, fill=(36, 40, 48))
        # Corner studs
        for rx, ry in [(2, 2), (13, 2), (2, 13), (13, 13)]:
            px(img, rx, ry, frame_hi)
        return img

    # Side barred cage
    rect(img, 2, 2, 13, 13, dark_core)
    if active:
        rect(img, 3, 4, 12, 12, glow_edge)
        rect(img, 5, 6, 10, 10, glow_core)
    # Vertical iron cage bars + horizontal band
    for bx in (4, 7, 8, 11):
        line(img, bx, 2, bx, 13, frame_hi if bx in (4, 7) else frame_lo)
    rect(img, 1, 7, 14, 8, frame_mid)
    line(img, 1, 7, 14, 7, frame_hi)
    # Corner rivets
    for rx, ry in [(2, 2), (13, 2), (2, 13), (13, 13)]:
        px(img, rx, ry, frame_hi)
    return img


def make_vault(name: str) -> np.ndarray:
    ominous = name.endswith("_ominous")
    is_on = "_on" in name
    ejecting = "_ejecting" in name

    if ominous:
        plate_hi = (108, 152, 186)
        plate_mid = (58, 92, 124)
        plate_lo = (28, 42, 62)
        trim = (82, 174, 212)
        glow_a = (62, 198, 242)
        glow_b = (196, 250, 255)
    else:
        plate_hi = (164, 132, 92)
        plate_mid = (96, 86, 84)
        plate_lo = (42, 42, 48)
        trim = (196, 126, 68)
        glow_a = (242, 156, 46)
        glow_b = (255, 236, 148)

    img = canvas()
    rect(img, 0, 0, 15, 15, plate_mid)
    bevel_box(img, 0, 0, 15, 15, plate_hi, plate_lo)
    bevel_box(img, 2, 2, 13, 13, plate_lo, plate_hi, fill=scale_col(plate_mid, 0.8))

    if "_bottom" in name:
        for k in (5, 10):
            line(img, k, 2, k, 13, plate_lo)
            line(img, 2, k, 13, k, plate_lo)
        return img

    if "_top" in name:
        # Vault lid hatch
        bevel_box(img, 4, 4, 11, 11, trim, plate_lo, fill=(32, 36, 44))
        if ejecting:
            rect(img, 5, 5, 10, 10, glow_a)
            rect(img, 6, 6, 9, 9, glow_b)
        else:
            line(img, 4, 7, 11, 7, plate_hi)
            line(img, 4, 8, 11, 8, plate_lo)
        return img

    if "_side_" in name:
        rect(img, 2, 6, 13, 9, plate_lo)
        if is_on:
            rect(img, 4, 7, 11, 8, glow_a)
            rect(img, 6, 7, 9, 8, glow_b)
        else:
            rect(img, 4, 7, 11, 8, trim)
        for rx, ry in [(3, 3), (12, 3), (3, 12), (12, 12)]:
            px(img, rx, ry, trim)
        return img

    # vault_front_*: armored door with distinctive keyhole emblem
    bevel_box(img, 3, 2, 12, 13, trim, plate_lo, fill=(34, 38, 46))
    # Keyhole silhouette (round head rows 4..7, tapered stem rows 8..11)
    if ejecting:
        rect(img, 5, 4, 10, 8, glow_a)
        rect(img, 6, 5, 9, 11, glow_b)
        rect(img, 7, 6, 8, 10, (255, 255, 255))
    elif is_on:
        rect(img, 6, 4, 9, 7, glow_a)
        rect(img, 7, 5, 8, 11, glow_b)
    else:
        rect(img, 6, 4, 9, 7, (18, 22, 28))
        rect(img, 7, 7, 8, 11, (18, 22, 28))
        px(img, 6, 4, plate_hi)
        px(img, 9, 4, plate_hi)
    # Locking bolts on sides
    for by in (4, 11):
        px(img, 2, by, trim)
        px(img, 13, by, trim)
    return img


# ---------------------------------------------------------------------------
# 10. TECHNICAL / JIGSAW / STRUCTURE / TEST / DEBUG BLOCKS
# ---------------------------------------------------------------------------

def make_tech_block(name: str) -> np.ndarray:
    img = canvas()

    if name.startswith("jigsaw_"):
        base = (72, 54, 78)
        hi = (126, 98, 136)
        lo = (38, 28, 44)
        accent = (224, 198, 240)
        bevel_box(img, 0, 0, 15, 15, hi, lo, fill=base)
        bevel_box(img, 2, 2, 13, 13, lo, hi, fill=(56, 42, 62))
        if name == "jigsaw_top":
            # Directional socket & arrow
            rect(img, 7, 3, 8, 11, accent)
            rect(img, 5, 5, 10, 6, accent)
            px(img, 6, 4, accent)
            px(img, 9, 4, accent)
            rect(img, 6, 11, 9, 12, (164, 138, 182))
        elif name == "jigsaw_bottom":
            rect(img, 5, 5, 10, 10, lo)
            bevel_box(img, 6, 6, 9, 9, accent, hi)
        elif name == "jigsaw_lock":
            # Padlock icon (no text)
            bevel_box(img, 6, 4, 9, 7, accent, hi)
            rect(img, 5, 7, 10, 11, accent)
            px(img, 7, 9, lo)
            px(img, 8, 9, lo)
        else:  # jigsaw_side
            rect(img, 2, 7, 13, 8, lo)
            rect(img, 6, 5, 9, 10, accent)
            rect(img, 7, 6, 8, 9, base)
        return img

    if name.startswith("structure_block"):
        base = (48, 34, 56)
        hi = (158, 110, 186)
        lo = (24, 16, 30)
        cyan = (128, 232, 255)
        bevel_box(img, 0, 0, 15, 15, hi, lo, fill=base)
        bevel_box(img, 2, 2, 13, 13, lo, hi, fill=(36, 26, 44))
        if name == "structure_block":
            bevel_box(img, 5, 5, 10, 10, cyan, hi)
        elif name == "structure_block_corner":
            # Four L-brackets in cyan
            for cx, cy, sx, sy in [(4, 4, 1, 1), (11, 4, -1, 1), (4, 11, 1, -1), (11, 11, -1, -1)]:
                rect(img, cx, cy, cx + 2 * sx, cy, cyan)
                rect(img, cx, cy, cx, cy + 2 * sy, cyan)
        elif name == "structure_block_data":
            # 3-node diamond cluster
            rect(img, 7, 4, 8, 5, cyan)
            rect(img, 4, 9, 5, 10, cyan)
            rect(img, 10, 9, 11, 10, cyan)
            line(img, 7, 5, 5, 9, hi)
            line(img, 8, 5, 10, 9, hi)
        elif name == "structure_block_load":
            # Inward downward arrow into tray
            rect(img, 7, 4, 8, 9, cyan)
            rect(img, 5, 7, 10, 7, cyan)
            rect(img, 6, 8, 9, 8, cyan)
            rect(img, 4, 11, 11, 12, hi)
        else:  # save
            # Outward upward arrow from tray
            rect(img, 7, 5, 8, 10, cyan)
            rect(img, 5, 7, 10, 7, cyan)
            rect(img, 6, 6, 9, 6, cyan)
            rect(img, 4, 11, 11, 12, (255, 206, 112))
        return img

    if name.startswith("test_"):
        base = (48, 54, 62)
        hi = (112, 124, 138)
        lo = (26, 30, 36)
        bevel_box(img, 0, 0, 15, 15, hi, lo, fill=base)
        bevel_box(img, 2, 2, 13, 13, lo, hi, fill=(34, 38, 46))
        if name == "test_block_start":
            # Green play triangle
            col = (94, 224, 122)
            for dx in range(6):
                rect(img, 5 + dx, 4 + dx // 2, 5 + dx, 11 - dx // 2, col)
        elif name == "test_block_accept":
            # Green checkmark
            col = (94, 232, 132)
            line(img, 4, 8, 6, 10, col)
            line(img, 6, 10, 11, 5, col)
            line(img, 4, 9, 6, 11, col)
            line(img, 6, 11, 11, 6, col)
        elif name == "test_block_fail":
            # Red X
            col = (238, 76, 76)
            line(img, 4, 4, 11, 11, col)
            line(img, 11, 4, 4, 11, col)
            line(img, 4, 5, 10, 11, col)
            line(img, 11, 5, 5, 11, col)
        elif name == "test_block_log":
            # Amber bars
            col = (242, 186, 68)
            rect(img, 4, 5, 11, 5, col)
            rect(img, 4, 7, 9, 7, col)
            rect(img, 4, 9, 11, 9, col)
            rect(img, 4, 11, 8, 11, col)
        else:  # test_instance_block
            col = (92, 214, 242)
            bevel_box(img, 4, 4, 11, 11, col, col)
            rect(img, 7, 7, 8, 8, (220, 250, 255))
        return img

    # debug / debug2: crisp technical calibration grid swatches
    if name == "debug":
        for y in range(16):
            for x in range(16):
                a = ((x // 4) + (y // 4)) % 2 == 0
                px(img, x, y, (206, 74, 188) if a else (40, 36, 48))
        bevel_box(img, 0, 0, 15, 15, (245, 150, 232), (24, 20, 30))
        return img

    # debug2
    for y in range(16):
        for x in range(16):
            a = ((x // 2) + (y // 2)) % 2 == 0
            px(img, x, y, (68, 204, 216) if a else (232, 178, 62))
    bevel_box(img, 0, 0, 15, 15, (255, 242, 178), (36, 98, 108))
    return img


# ---------------------------------------------------------------------------
# 11. SUSPICIOUS GRAVEL & SAND
# ---------------------------------------------------------------------------

def make_suspicious(name: str) -> np.ndarray:
    is_gravel = "gravel" in name
    stage = int(name.rsplit("_", 1)[-1])
    img = load_refined("gravel" if is_gravel else "sand")
    pal = palette_ramp(img)
    crack_dark = scale_col(pal["deep"], 0.56 if is_gravel else 0.62)
    crack_edge = scale_col(pal["light"], 1.1)

    # Progressive crack patterns (stage 1 -> 2 -> 3)
    paths = [
        [(3, 3), (5, 4), (7, 6), (8, 8)],
        [(10, 4), (9, 6), (8, 8), (6, 10), (5, 12)],
        [(3, 10), (6, 10), (9, 11), (12, 10), (13, 12)],
    ]
    for idx in range(stage):
        pts = paths[idx]
        for i in range(len(pts) - 1):
            line(img, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], crack_dark)
            px(img, pts[i][0], max(0, pts[i][1] - 1), crack_edge)
    if stage >= 2:
        rect(img, 7, 7, 8, 8, crack_dark)
    if stage == 3:
        rect(img, 6, 7, 9, 9, crack_dark)
        # Tiny buried shard glint inside wide crack
        px(img, 8, 8, (112, 186, 178) if is_gravel else (218, 164, 88))
    return img


# ---------------------------------------------------------------------------
# 12. DRIED HYDRATION HIDE BLOCKS (NO FACES / NO CREATURES)
# ---------------------------------------------------------------------------

def make_dried_hydration(name: str) -> np.ndarray:
    # dried_ghast_hydration_<stage>_<part>
    parts = name.split("_")
    stage = int(parts[3])
    part = parts[4]
    rng = rng_for(name)

    # Stage 0: dry bone-cream cracked hide -> Stage 3: plump cool mist-blue hydrated hide
    base_colors = [
        (214, 206, 194),  # 0: dry bone hide
        (198, 202, 200),  # 1: softening pale stone-hide
        (178, 194, 206),  # 2: damp pale blue-grey hide
        (158, 188, 214),  # 3: plump hydrated mist-blue hide
    ]
    base = base_colors[stage]
    deep = scale_col(base, 0.56 if stage == 0 else (0.66 if stage == 1 else 0.76))
    dark = scale_col(base, 0.80)
    light = scale_col(base, 1.12)

    if part == "tentacles":
        img = canvas()
        # Hanging tattered pale-hide straps (no creature features)
        for x in (1, 3, 5, 7, 9, 11, 13):
            length = 7 + stage * 2 + (x % 3)
            length = min(15, length)
            for y in range(length):
                c = light if y < 2 else (base if y < length - 2 else dark)
                px(img, x, y, c)
                if stage >= 2 or x % 4 == 1:
                    px(img, x + 1, y, dark)
        return img

    img = canvas()
    rect(img, 0, 0, 15, 15, base)
    # Organic hide grain
    for y in range(16):
        for x in range(16):
            r = rng.random()
            if r < 0.22:
                px(img, x, y, dark)
            elif r > 0.82:
                px(img, x, y, light)

    # Subtle stitched/folded border so block seams look intentional
    bevel_box(img, 0, 0, 15, 15, light, dark)
    for k in (3, 7, 11):
        px(img, k, 1, dark)
        px(img, 1, k, dark)

    # Cracks fade as hydration increases (deep cracks at 0, smooth dewy sheen at 3)
    if stage <= 2:
        crack_count = 3 - stage
        crack_sets = [
            [(3, 2), (5, 5), (4, 8), (6, 11)],
            [(11, 3), (9, 6), (11, 9), (10, 13)],
            [(2, 11), (6, 10), (9, 12), (13, 11)],
        ]
        for ci in range(crack_count):
            pts = crack_sets[ci]
            for i in range(len(pts) - 1):
                line(img, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], deep)
    if stage >= 2:
        # Dewy sheen highlights
        for sx, sy in [(4, 4), (10, 5), (6, 10), (11, 11)]:
            px(img, sx, sy, (218, 240, 255))

    if part == "top":
        bevel_box(img, 3, 3, 12, 12, dark, light)
    elif part == "bottom":
        rect(img, 3, 3, 12, 12, dark)
    return img


# ---------------------------------------------------------------------------
# 13. MISCELLANEOUS BLOCKS & DESTROY STAGES
# ---------------------------------------------------------------------------

def make_misc_block(name: str) -> np.ndarray:
    if name.startswith("destroy_oit_stage_"):
        stage = name.rsplit("_", 1)[-1]
        return load_pixel(f"destroy_stage_{stage}")

    if name in ("chiseled_bookshelf_empty", "chiseled_bookshelf_occupied"):
        side = load_refined("chiseled_bookshelf_side")
        pal = palette_ramp(side)
        img = side.copy()
        bevel_box(img, 0, 0, 15, 15, pal["hi"], scale_col(pal["deep"], 0.7))
        # 2 rows of 3 cubbies: top (rows 2..6), bottom (rows 9..13), cols (2..4, 6..9, 11..13)
        slots = [(2, 4), (6, 9), (11, 13)]
        book_cols = [
            (172, 54, 52), (56, 126, 146), (192, 152, 62),
            (84, 138, 72), (124, 78, 152), (184, 98, 56),
        ]
        idx = 0
        for y0, y1 in [(2, 6), (9, 13)]:
            for x0, x1 in slots:
                rect(img, x0, y0, x1, y1, (28, 22, 18))
                if name.endswith("_occupied"):
                    c = book_cols[idx % len(book_cols)]
                    c2 = book_cols[(idx + 2) % len(book_cols)]
                    rect(img, x0, y0 + 1, x0 + 1, y1, c)
                    px(img, x0, y0 + 2, scale_col(c, 1.3))
                    if x1 - x0 >= 2:
                        rect(img, x0 + 2, y0, x1, y1, c2)
                        px(img, x0 + 2, y0 + 2, scale_col(c2, 1.3))
                idx += 1
        return img

    if name == "glow_item_frame":
        # Match item_frame.png geometry: 10x10 centered at 3..12, transparent outside
        img = canvas()
        glow_frame_hi = (146, 242, 224)
        glow_frame_lo = (74, 168, 156)
        backing_mid = (196, 156, 96)
        backing_hi = (232, 202, 138)
        bevel_box(img, 3, 3, 12, 12, glow_frame_hi, glow_frame_lo, fill=backing_mid)
        rect(img, 5, 5, 10, 10, backing_hi)
        px(img, 7, 7, (255, 244, 198))
        px(img, 8, 8, (255, 244, 198))
        return img

    if name == "heavy_core":
        # Solid dark forged basalt-iron core block
        ds = load_refined("polished_deepslate")
        pal = palette_ramp(ds)
        img = ds.copy()
        hi = (142, 156, 174)
        mid = (84, 94, 108)
        lo = (36, 40, 48)
        bevel_box(img, 0, 0, 15, 15, hi, lo, fill=mid)
        bevel_box(img, 2, 2, 13, 13, lo, hi, fill=pal["dark"])
        bevel_box(img, 4, 4, 11, 11, hi, lo, fill=(68, 78, 92))
        rect(img, 6, 6, 9, 9, (124, 146, 168))
        px(img, 6, 6, (196, 218, 238))
        return img

    if name in ("reinforced_deepslate_side", "reinforced_deepslate_top"):
        ds = load_refined("deepslate")
        img = ds.copy()
        bone_hi = (182, 186, 174)
        bone_mid = (128, 132, 122)
        bone_lo = (74, 78, 72)
        if name.endswith("_top"):
            bevel_box(img, 0, 0, 15, 15, bone_hi, bone_lo)
            rect(img, 1, 1, 14, 14, bone_mid)
            bevel_box(img, 3, 3, 12, 12, bone_lo, bone_hi)
            for y in range(4, 12):
                for x in range(4, 12):
                    img[y, x] = ds[y, x]
            # Diagonal bone corner braces
            for cx, cy in [(3, 3), (12, 3), (3, 12), (12, 12)]:
                px(img, cx, cy, bone_hi)
        else:
            # Top & bottom bone armor collar + vertical corner ribs
            rect(img, 0, 0, 15, 2, bone_mid)
            line(img, 0, 0, 15, 0, bone_hi)
            line(img, 0, 2, 15, 2, bone_lo)
            rect(img, 0, 13, 15, 15, bone_mid)
            line(img, 0, 13, 15, 13, bone_hi)
            line(img, 0, 15, 15, 15, bone_lo)
            for rx in (1, 14):
                line(img, rx, 2, rx, 13, bone_mid)
                px(img, rx, 7, bone_hi)
                px(img, rx, 8, bone_lo)
        return img

    if name == "resin_block":
        bricks = load_refined("resin_bricks")
        pal = palette_ramp(bricks)
        rng = rng_for(name)
        img = canvas()
        rect(img, 0, 0, 15, 15, pal["mid"])
        bevel_box(img, 0, 0, 15, 15, pal["hi"], pal["deep"])
        bevel_box(img, 2, 2, 13, 13, pal["light"], pal["dark"])
        # Translucent amber inner pools & tiny glossy flecks
        for y in range(2, 14):
            for x in range(2, 14):
                v = rng.random()
                if v < 0.25:
                    px(img, x, y, pal["dark"])
                elif v > 0.78:
                    px(img, x, y, pal["hi"])
        for hx, hy in [(4, 4), (5, 4), (4, 5), (10, 9), (11, 9)]:
            px(img, hx, hy, (255, 206, 118))
        return img

    if name in ("shelf_mushroom_stage0", "shelf_mushroom_stage1", "shelf_mushroom_particle"):
        cap_d = (128, 76, 48)
        cap_m = (176, 114, 72)
        cap_l = (218, 162, 114)
        gill = (242, 224, 188)
        if name == "shelf_mushroom_particle":
            rng = rng_for(name)
            img = canvas()
            rect(img, 0, 0, 15, 15, cap_m)
            for y in range(16):
                for x in range(16):
                    r = rng.random()
                    if r < 0.25:
                        px(img, x, y, cap_d)
                    elif r > 0.75:
                        px(img, x, y, cap_l)
                    elif r > 0.90:
                        px(img, x, y, gill)
            return img
        img = canvas()
        if name.endswith("stage0"):
            # Small bracket mushroom caps
            rect(img, 4, 8, 9, 10, cap_m)
            rect(img, 5, 8, 8, 9, cap_l)
            rect(img, 4, 10, 9, 10, gill)
            rect(img, 9, 11, 12, 12, cap_d)
            px(img, 10, 11, cap_l)
        else:
            # Larger layered bracket shelves
            rect(img, 2, 5, 10, 8, cap_m)
            rect(img, 3, 5, 9, 6, cap_l)
            rect(img, 2, 8, 10, 8, gill)
            rect(img, 6, 10, 13, 13, cap_m)
            rect(img, 7, 10, 12, 11, cap_l)
            rect(img, 6, 13, 13, 13, gill)
            rect(img, 1, 11, 5, 13, cap_d)
            px(img, 2, 11, cap_l)
        return img

    if name == "shulker_box":
        purp = load_refined("purple_shulker_box")
        pal = palette_ramp(purp)
        img = purp.copy()
        bevel_box(img, 0, 0, 15, 15, pal["hi"], pal["deep"])
        # Horizontal lid clasp seam
        line(img, 0, 7, 15, 7, pal["deep"])
        line(img, 0, 8, 15, 8, pal["light"])
        rect(img, 6, 6, 9, 9, pal["hi"])
        rect(img, 7, 7, 8, 8, pal["deep"])
        return img

    if name == "stonecutter_saw":
        # Circular toothed steel saw blade rising from y=15 up to y=8
        img = canvas()
        steel_hi = (224, 230, 238)
        steel_mid = (158, 166, 178)
        steel_lo = (88, 94, 106)
        dark = (42, 46, 54)
        for y in range(8, 16):
            for x in range(1, 15):
                d = math.hypot(x - 7.5, y - 15.0)
                if d <= 6.2:
                    if d < 1.8:
                        px(img, x, y, dark)
                    elif d < 4.5:
                        px(img, x, y, steel_mid if y > 11 else steel_hi)
                    else:
                        px(img, x, y, steel_lo if (x + y) % 2 == 0 else steel_hi)
        # Alternating outer saw teeth
        for tx, ty in [(2, 12), (4, 9), (7, 8), (11, 9), (13, 12)]:
            px(img, tx, ty, steel_hi)
        return img

    if name in ("straw_bed", "straw_bed_particle"):
        hay = load_refined("hay_block_side")
        pal = palette_ramp(hay)
        rng = rng_for(name)
        img = canvas()
        straw_hi = scale_col(pal["hi"], 1.15)
        straw_m = pal["mid"]
        straw_d = pal["dark"]
        if name == "straw_bed_particle":
            rect(img, 0, 0, 15, 15, straw_m)
            for y in range(16):
                for x in range(16):
                    if (x + y * 2) % 3 == 0:
                        px(img, x, y, straw_hi)
                    elif rng.random() < 0.25:
                        px(img, x, y, straw_d)
            return img
        # Woven straw bed mattress + rustic linen blanket band
        rect(img, 0, 0, 15, 15, straw_m)
        for y in range(16):
            for x in range(16):
                if (x + (y % 2) * 2) % 4 == 0:
                    px(img, x, y, straw_hi)
                elif (x * 2 + y) % 5 == 0:
                    px(img, x, y, straw_d)
        # Wooden rail trim & woven pillow/blanket fold
        bevel_box(img, 0, 0, 15, 15, (148, 114, 72), (78, 56, 34))
        rect(img, 2, 2, 13, 5, (216, 206, 182))
        bevel_box(img, 2, 2, 13, 5, (238, 228, 208), (176, 164, 138))
        return img

    return canvas()


# ---------------------------------------------------------------------------
# 14. MISSING ITEMS & MISSING ICONS (16x16 RGBA SPRITES -> item/)
# ---------------------------------------------------------------------------

def make_item(name: str) -> np.ndarray:
    img = canvas()

    if name == "leaf_litter":
        ref = load_refined("leaf_litter")
        pal = palette_ramp(ref)
        c_d, c_m, c_l = pal["deep"], pal["mid"], scale_col(pal["hi"], 1.08)
        # 3 fallen russet-amber leaves
        for lx, ly, col in [(3, 3, c_m), (8, 5, c_l), (4, 9, c_d)]:
            rect(img, lx, ly, lx + 4, ly + 3, col)
            px(img, lx, ly, (0, 0, 0, 0))
            px(img, lx + 4, ly + 3, (0, 0, 0, 0))
            line(img, lx + 1, ly + 1, lx + 3, ly + 2, c_d if col != c_d else c_l)
            px(img, lx - 1, ly + 1, c_d)
        return img

    if name == "leather_horse_armor_overlay":
        # Clean neutral dyeable caparison / barding silhouette
        hi = (232, 228, 222)
        mid = (196, 190, 182)
        lo = (142, 136, 128)
        # Horse neck & body barding profile
        rect(img, 3, 2, 6, 8, mid)
        rect(img, 2, 2, 4, 4, hi)
        rect(img, 4, 6, 13, 11, mid)
        rect(img, 5, 7, 12, 9, hi)
        rect(img, 4, 11, 6, 13, lo)
        rect(img, 11, 11, 13, 13, lo)
        # Strap trim
        line(img, 5, 6, 12, 6, lo)
        px(img, 8, 8, lo)
        return img

    if name == "wolf_armor_overlay":
        # Clean neutral dyeable plated collar & back guard silhouette
        hi = (236, 232, 224)
        mid = (202, 196, 188)
        lo = (146, 140, 132)
        rect(img, 3, 4, 7, 9, hi)
        rect(img, 4, 6, 12, 11, mid)
        rect(img, 6, 7, 11, 9, hi)
        rect(img, 5, 11, 6, 13, lo)
        rect(img, 10, 11, 11, 13, lo)
        px(img, 4, 5, lo)
        px(img, 8, 8, lo)
        return img

    if name == "light_15":
        # Radiant 8-ray glowing golden lantern orb (full intensity light icon, no text)
        gold_d = (218, 152, 36)
        gold_m = (252, 212, 78)
        gold_hi = (255, 248, 196)
        # Rays
        for k in (1, 2, 13, 14):
            px(img, 7, k, gold_d)
            px(img, 8, k, gold_m)
            px(img, k, 7, gold_d)
            px(img, k, 8, gold_m)
        for d in (2, 3, 12, 13):
            px(img, d, d, gold_d)
            px(img, 15 - d, d, gold_d)
        # Bright core orb
        rect(img, 5, 5, 10, 10, gold_d)
        rect(img, 6, 5, 9, 10, gold_m)
        rect(img, 5, 6, 10, 9, gold_m)
        rect(img, 6, 6, 9, 9, gold_hi)
        rect(img, 7, 7, 8, 8, (255, 255, 245))
        return img

    if name == "pitcher_plant":
        # Fluted cyan-indigo pitcher blossom on green stem
        line(img, 7, 9, 7, 14, (64, 128, 62))
        line(img, 8, 10, 8, 14, (44, 92, 42))
        px(img, 5, 12, (82, 154, 78))
        px(img, 10, 11, (82, 154, 78))
        rect(img, 5, 5, 10, 10, (56, 144, 162))
        rect(img, 6, 6, 9, 9, (98, 196, 206))
        rect(img, 4, 2, 11, 5, (206, 104, 62))
        rect(img, 5, 2, 10, 3, (238, 148, 92))
        rect(img, 6, 4, 9, 5, (72, 38, 56))
        return img

    if name == "resin_clump":
        # Glossy irregular amber resin nugget matching resin_clump.png palette
        ref = load_refined("resin_clump")
        pal = palette_ramp(ref)
        rect(img, 4, 4, 11, 12, pal["mid"])
        rect(img, 5, 3, 10, 13, pal["mid"])
        rect(img, 3, 6, 12, 10, pal["dark"])
        rect(img, 5, 5, 10, 10, pal["light"])
        rect(img, 6, 5, 8, 7, (255, 196, 96))
        px(img, 6, 5, (255, 232, 168))
        px(img, 4, 4, pal["deep"])
        px(img, 11, 11, pal["deep"])
        return img

    if name == "sulfur_spike":
        ref = load_refined("sulfur_spike_up_tip")
        pal = palette_ramp(ref)
        # Sharp yellow mineral crystal cluster
        for y in range(2, 15):
            half = 1 if y < 6 else (2 if y < 11 else 3)
            for x in range(8 - half, 8 + half):
                px(img, x, y, pal["hi"] if x < 8 else pal["mid"])
        px(img, 7, 1, (255, 248, 168))
        rect(img, 3, 9, 5, 14, pal["dark"])
        px(img, 4, 8, pal["light"])
        rect(img, 11, 10, 12, 14, pal["dark"])
        px(img, 11, 9, pal["mid"])
        return img

    if name == "heavy_core":
        # Faceted dark forged steel-basalt core cube icon
        hi = (152, 168, 188)
        mid = (84, 94, 108)
        lo = (36, 40, 48)
        rect(img, 4, 4, 11, 11, mid)
        bevel_box(img, 4, 4, 11, 11, hi, lo)
        rect(img, 6, 6, 9, 9, (52, 58, 68))
        px(img, 7, 7, (176, 204, 224))
        px(img, 8, 8, (112, 134, 154))
        return img

    # sunflower icon
    stem_l = (56, 148, 66)
    stem_d = (34, 102, 42)
    petal_o = (232, 166, 32)
    petal_y = (255, 218, 64)
    disk_d = (88, 52, 24)
    disk_m = (132, 82, 38)
    line(img, 7, 9, 7, 14, stem_l)
    line(img, 8, 9, 8, 14, stem_d)
    rect(img, 4, 11, 6, 13, stem_l)
    rect(img, 9, 12, 11, 13, stem_d)
    # Flower head centered at (7.5, 5.5)
    for y in range(1, 11):
        for x in range(3, 13):
            d = math.hypot(x - 7.5, y - 5.5)
            if d <= 2.3:
                px(img, x, y, disk_m if (x + y) % 2 == 0 else disk_d)
            elif d <= 4.7:
                px(img, x, y, petal_y if (x + y) % 2 == 0 else petal_o)
    return img


# ---------------------------------------------------------------------------
# DISPATCHER
# ---------------------------------------------------------------------------

def generate_block(name: str) -> np.ndarray:
    for wood in WOODS:
        if name == f"{wood}_sign":
            return make_wood_sign(wood)
        if name == f"{wood}_hanging_sign":
            return make_wood_hanging_sign(wood)
        if name == f"{wood}_shelf":
            return make_wood_shelf(wood)

    if name in ("bamboo_fence_particle", "bamboo_fence_gate_particle"):
        return make_bamboo_particle()

    if name.startswith("chiseled_") and not name.startswith("chiseled_bookshelf"):
        return make_chiseled_stone(name)

    for stage in COPPER_STAGES:
        if name == f"{stage}_bulb_powered":
            return make_copper_bulb(stage, lit=False, powered=True)
        if name == f"{stage}_bulb_lit_powered":
            return make_copper_bulb(stage, lit=True, powered=True)

    if name == "lightning_rod_on":
        return make_lightning_rod_on()

    if name.startswith("crafter_"):
        return make_crafter(name)

    if name.startswith("creaking_heart"):
        return make_creaking_heart(name)

    if "dripleaf" in name:
        return make_dripleaf(name)

    if (
        name.startswith("pitcher_crop_")
        or name.startswith("torchflower_crop_")
        or name.startswith("spore_blossom")
        or name.startswith("pale_moss_carpet_side_")
        or name.endswith("_azalea_side")
        or name.endswith("_azalea_bush_side")
        or name in ("azalea_side", "pink_petals_stem", "wildflowers_stem", "firefly_bush_emissive", "open_eyeblossom_emissive")
    ):
        return make_plant_or_emissive(name)

    if "sculk" in name:
        return make_sculk(name)

    if name.startswith("trial_spawner_"):
        return make_trial_spawner(name)

    if name.startswith("vault_"):
        return make_vault(name)

    if (
        name.startswith("jigsaw_")
        or name.startswith("structure_block")
        or name.startswith("test_")
        or name in ("debug", "debug2")
    ):
        return make_tech_block(name)

    if name.startswith("suspicious_"):
        return make_suspicious(name)

    if name.startswith("dried_ghast_hydration_"):
        return make_dried_hydration(name)

    return make_misc_block(name)


def build_contact_sheets(entries: list[tuple[str, Path]], cols: int = 8, rows: int = 8) -> list[Path]:
    scale = 8
    tile = 16 * scale  # 128
    pad_x = 28
    pad_y = 32
    cell_w = tile + pad_x
    cell_h = tile + pad_y
    margin = 16
    per_sheet = cols * rows
    font = ImageFont.load_default()
    sheets: list[Path] = []

    # Remove old sheet_*.png created by earlier runs of this script
    for old in ROOT.glob("sheet_*.png"):
        old.unlink()

    for idx in range(0, len(entries), per_sheet):
        chunk = entries[idx : idx + per_sheet]
        n_rows = math.ceil(len(chunk) / cols)
        w = margin * 2 + cols * cell_w
        h = margin * 2 + n_rows * cell_h
        sheet = Image.new("RGBA", (w, h), (38, 42, 48, 255))
        draw = ImageDraw.Draw(sheet)

        for j, (label, p) in enumerate(chunk):
            r, c = divmod(j, cols)
            x0 = margin + c * cell_w + pad_x // 2
            y0 = margin + r * cell_h + 6
            # Subtle checkerboard behind sprite so alpha is obvious
            for cy in range(0, tile, 16):
                for cx in range(0, tile, 16):
                    bg = (64, 68, 76, 255) if ((cx // 16 + cy // 16) % 2 == 0) else (50, 54, 62, 255)
                    draw.rectangle([x0 + cx, y0 + cy, x0 + cx + 15, y0 + cy + 15], fill=bg)
            spr = Image.open(p).convert("RGBA").resize((tile, tile), Image.NEAREST)
            sheet.paste(spr, (x0, y0), spr)
            draw.rectangle([x0 - 1, y0 - 1, x0 + tile, y0 + tile], outline=(90, 96, 108, 255))
            short = label if len(label) <= 22 else label[:20] + ".."
            draw.text((x0, y0 + tile + 4), short, fill=(230, 234, 240, 255), font=font)

        sheet_path = ROOT / f"sheet_{len(sheets) + 1}.png"
        sheet.save(sheet_path)
        sheets.append(sheet_path)
    return sheets


def main() -> None:
    todo = json.loads(TODO_PATH.read_text(encoding="utf-8"))
    BLOCK_OUT.mkdir(parents=True, exist_ok=True)
    ITEM_OUT.mkdir(parents=True, exist_ok=True)

    block_names = list(todo["improvised_in_game"]) + list(todo["missing_block"])
    item_names = list(todo["missing_item"]) + list(todo["missing_icon"])

    entries: list[tuple[str, Path]] = []
    empty_errors: list[str] = []

    def save_checked(arr: np.ndarray, out_path: Path, label: str) -> None:
        if arr.shape != (16, 16, 4) or arr.dtype != np.uint8:
            raise ValueError(f"{label}: bad shape/dtype {arr.shape} {arr.dtype}")
        opaque = int((arr[:, :, 3] > 0).sum())
        if opaque == 0:
            empty_errors.append(f"{label} is completely transparent")
        elif len(np.unique(arr[arr[:, :, 3] > 0].reshape(-1, 4), axis=0)) <= 1 and opaque > 16:
            empty_errors.append(f"{label} is flat single color")
        Image.fromarray(arr, mode="RGBA").save(out_path)
        entries.append((label, out_path))

    for name in block_names:
        arr = generate_block(name)
        save_checked(arr, BLOCK_OUT / f"{name}.png", f"B:{name}")

    for name in item_names:
        arr = make_item(name)
        save_checked(arr, ITEM_OUT / f"{name}.png", f"I:{name}")

    sheets = build_contact_sheets(entries)
    print(f"Generated {len(block_names)} blocks, {len(item_names)} items, {len(sheets)} sheets.")
    if empty_errors:
        print("WARNINGS:", empty_errors)
    else:
        print("All 228 images passed 16x16 RGBA non-empty validation.")


if __name__ == "__main__":
    main()
