#!/usr/bin/env python3
"""Repeatable audio sheet builder for Roblox voxel client sounds.

Reads (and downloads if missing) openly licensed recordings into game/sounds/source/,
synthesises missing utility/FX sounds with numpy (own work, CC0), normalizes and
trims/loops every clip, packs them into mono 44.1 kHz Ogg Vorbis sheets
(<= 5 min, <= 15 MB each, 0.25 s silence padding), verifies every region against
the decoded Ogg sheets, and writes game/sounds/sounds.json and game/sounds/CREDITS.md.
"""

from __future__ import annotations

import json
import math
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np
import soundfile as sf
from scipy import signal

ROOT = Path(__file__).resolve().parent
SOURCE_DIR = ROOT / "source"
SR = 44100
GRID = 441  # 10 ms exact at 44100 Hz (0.010 s)
GAP_SAMPLES = 25 * GRID  # 11025 samples = 0.250 s exact
MAX_SINGLE_SAMPLES = 295 * GRID  # 2.950 s (<= 3.0 s)
MAX_LOOP_SAMPLES = 780 * GRID  # 7.800 s (<= 8.0 s)
MAX_SHEET_SEC = 300.0
MAX_SHEET_BYTES = 15 * 1024 * 1024
VORBIS_QUALITY = "6"

# Target active RMS (-16.5 dBFS) and pre-encode peak ceiling (-3.5 dBFS) to prevent Vorbis overshoot
TARGET_RMS = 10 ** (-16.5 / 20.0)
PEAK_CEIL = 10 ** (-3.5 / 20.0)

MTG_RAW = "https://raw.githubusercontent.com/luanti-org/minetest_game/master/"
VL_RAW = "https://raw.githubusercontent.com/VoxeLibre/VoxeLibre/master/"
MCL_RAW = "https://codeberg.org/mineclonia/mineclonia/raw/branch/main/"


@dataclass(frozen=True)
class SourceSpec:
    local_rel: str
    url: str
    author: str
    license: str
    origin_link: str


SOURCES: dict[str, SourceSpec] = {
    # --- Minetest Game ---
    "default_hard_footstep.1.ogg": SourceSpec(
        "minetest_game/default_hard_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_hard_footstep.1.ogg",
        "Erdie",
        "CC BY 3.0",
        "https://www.freesound.org/people/Erdie/sounds/41579/",
    ),
    "default_hard_footstep.2.ogg": SourceSpec(
        "minetest_game/default_hard_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_hard_footstep.2.ogg",
        "Erdie",
        "CC BY 3.0",
        "https://www.freesound.org/people/Erdie/sounds/41579/",
    ),
    "default_hard_footstep.3.ogg": SourceSpec(
        "minetest_game/default_hard_footstep.3.ogg",
        MTG_RAW + "mods/default/sounds/default_hard_footstep.3.ogg",
        "Erdie",
        "CC BY 3.0",
        "https://www.freesound.org/people/Erdie/sounds/41579/",
    ),
    "default_dig_cracky.1.ogg": SourceSpec(
        "minetest_game/default_dig_cracky.1.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_cracky.1.ogg",
        "Benboncan",
        "CC BY 3.0",
        "https://www.freesound.org/people/Benboncan/sounds/71823/",
    ),
    "default_dig_cracky.2.ogg": SourceSpec(
        "minetest_game/default_dig_cracky.2.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_cracky.2.ogg",
        "Benboncan",
        "CC BY 3.0",
        "https://www.freesound.org/people/Benboncan/sounds/71823/",
    ),
    "default_dig_cracky.3.ogg": SourceSpec(
        "minetest_game/default_dig_cracky.3.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_cracky.3.ogg",
        "Benboncan",
        "CC BY 3.0",
        "https://www.freesound.org/people/Benboncan/sounds/71823/",
    ),
    "default_dug_node.1.ogg": SourceSpec(
        "minetest_game/default_dug_node.1.ogg",
        MTG_RAW + "mods/default/sounds/default_dug_node.1.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_dug_node.2.ogg": SourceSpec(
        "minetest_game/default_dug_node.2.ogg",
        MTG_RAW + "mods/default/sounds/default_dug_node.2.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_place_node_hard.1.ogg": SourceSpec(
        "minetest_game/default_place_node_hard.1.ogg",
        MTG_RAW + "mods/default/sounds/default_place_node_hard.1.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_place_node_hard.2.ogg": SourceSpec(
        "minetest_game/default_place_node_hard.2.ogg",
        MTG_RAW + "mods/default/sounds/default_place_node_hard.2.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_place_node.1.ogg": SourceSpec(
        "minetest_game/default_place_node.1.ogg",
        MTG_RAW + "mods/default/sounds/default_place_node.1.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_place_node.2.ogg": SourceSpec(
        "minetest_game/default_place_node.2.ogg",
        MTG_RAW + "mods/default/sounds/default_place_node.2.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_wood_footstep.1.ogg": SourceSpec(
        "minetest_game/default_wood_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_wood_footstep.1.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_wood_footstep.2.ogg": SourceSpec(
        "minetest_game/default_wood_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_wood_footstep.2.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_dig_choppy.1.ogg": SourceSpec(
        "minetest_game/default_dig_choppy.1.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_choppy.1.ogg",
        "Sheyvan",
        "CC0 1.0",
        "https://freesound.org/people/Sheyvan/sounds/476113/",
    ),
    "default_dig_choppy.2.ogg": SourceSpec(
        "minetest_game/default_dig_choppy.2.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_choppy.2.ogg",
        "Sheyvan",
        "CC0 1.0",
        "https://freesound.org/people/Sheyvan/sounds/476113/",
    ),
    "default_dig_choppy.3.ogg": SourceSpec(
        "minetest_game/default_dig_choppy.3.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_choppy.3.ogg",
        "Sheyvan",
        "CC0 1.0",
        "https://freesound.org/people/Sheyvan/sounds/476113/",
    ),
    "default_grass_footstep.1.ogg": SourceSpec(
        "minetest_game/default_grass_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_grass_footstep.1.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_grass_footstep.2.ogg": SourceSpec(
        "minetest_game/default_grass_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_grass_footstep.2.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_grass_footstep.3.ogg": SourceSpec(
        "minetest_game/default_grass_footstep.3.ogg",
        MTG_RAW + "mods/default/sounds/default_grass_footstep.3.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_dig_crumbly.ogg": SourceSpec(
        "minetest_game/default_dig_crumbly.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_crumbly.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_dig_snappy.ogg": SourceSpec(
        "minetest_game/default_dig_snappy.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_snappy.ogg",
        "blukotek",
        "CC0 1.0",
        "https://www.freesound.org/people/blukotek/sounds/251660/",
    ),
    "default_gravel_footstep.1.ogg": SourceSpec(
        "minetest_game/default_gravel_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_gravel_footstep.1.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_gravel_footstep.2.ogg": SourceSpec(
        "minetest_game/default_gravel_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_gravel_footstep.2.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_gravel_footstep.3.ogg": SourceSpec(
        "minetest_game/default_gravel_footstep.3.ogg",
        MTG_RAW + "mods/default/sounds/default_gravel_footstep.3.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_gravel_footstep.4.ogg": SourceSpec(
        "minetest_game/default_gravel_footstep.4.ogg",
        MTG_RAW + "mods/default/sounds/default_gravel_footstep.4.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_gravel_dig.1.ogg": SourceSpec(
        "minetest_game/default_gravel_dig.1.ogg",
        MTG_RAW + "mods/default/sounds/default_gravel_dig.1.ogg",
        "lolamadeus",
        "CC0 1.0",
        "https://freesound.org/people/lolamadeus/sounds/179341/",
    ),
    "default_gravel_dig.2.ogg": SourceSpec(
        "minetest_game/default_gravel_dig.2.ogg",
        MTG_RAW + "mods/default/sounds/default_gravel_dig.2.ogg",
        "lolamadeus",
        "CC0 1.0",
        "https://freesound.org/people/lolamadeus/sounds/179341/",
    ),
    "default_gravel_dug.1.ogg": SourceSpec(
        "minetest_game/default_gravel_dug.1.ogg",
        MTG_RAW + "mods/default/sounds/default_gravel_dug.1.ogg",
        "lolamadeus",
        "CC0 1.0",
        "https://freesound.org/people/lolamadeus/sounds/179341/",
    ),
    "default_gravel_dug.2.ogg": SourceSpec(
        "minetest_game/default_gravel_dug.2.ogg",
        MTG_RAW + "mods/default/sounds/default_gravel_dug.2.ogg",
        "lolamadeus",
        "CC0 1.0",
        "https://freesound.org/people/lolamadeus/sounds/179341/",
    ),
    "default_sand_footstep.1.ogg": SourceSpec(
        "minetest_game/default_sand_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_sand_footstep.1.ogg",
        "worthahep88",
        "CC0 1.0",
        "https://freesound.org/people/worthahep88/sounds/319224/",
    ),
    "default_sand_footstep.2.ogg": SourceSpec(
        "minetest_game/default_sand_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_sand_footstep.2.ogg",
        "worthahep88",
        "CC0 1.0",
        "https://freesound.org/people/worthahep88/sounds/319224/",
    ),
    "default_sand_footstep.3.ogg": SourceSpec(
        "minetest_game/default_sand_footstep.3.ogg",
        MTG_RAW + "mods/default/sounds/default_sand_footstep.3.ogg",
        "worthahep88",
        "CC0 1.0",
        "https://freesound.org/people/worthahep88/sounds/319224/",
    ),
    "default_snow_footstep.1.ogg": SourceSpec(
        "minetest_game/default_snow_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_snow_footstep.1.ogg",
        "Ryding",
        "CC0 1.0",
        "http://freesound.org/people/Ryding/sounds/94337/",
    ),
    "default_snow_footstep.2.ogg": SourceSpec(
        "minetest_game/default_snow_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_snow_footstep.2.ogg",
        "Ryding",
        "CC0 1.0",
        "http://freesound.org/people/Ryding/sounds/94337/",
    ),
    "default_snow_footstep.3.ogg": SourceSpec(
        "minetest_game/default_snow_footstep.3.ogg",
        MTG_RAW + "mods/default/sounds/default_snow_footstep.3.ogg",
        "Ryding",
        "CC0 1.0",
        "http://freesound.org/people/Ryding/sounds/94337/",
    ),
    "default_snow_footstep.4.ogg": SourceSpec(
        "minetest_game/default_snow_footstep.4.ogg",
        MTG_RAW + "mods/default/sounds/default_snow_footstep.4.ogg",
        "Ryding",
        "CC0 1.0",
        "http://freesound.org/people/Ryding/sounds/94337/",
    ),
    "default_snow_footstep.5.ogg": SourceSpec(
        "minetest_game/default_snow_footstep.5.ogg",
        MTG_RAW + "mods/default/sounds/default_snow_footstep.5.ogg",
        "Ryding",
        "CC0 1.0",
        "http://freesound.org/people/Ryding/sounds/94337/",
    ),
    "default_glass_footstep.ogg": SourceSpec(
        "minetest_game/default_glass_footstep.ogg",
        MTG_RAW + "mods/default/sounds/default_glass_footstep.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_ice_footstep.1.ogg": SourceSpec(
        "minetest_game/default_ice_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_ice_footstep.1.ogg",
        "InspectorJ",
        "CC BY 3.0",
        "https://freesound.org/people/InspectorJ/sounds/416967/",
    ),
    "default_break_glass.1.ogg": SourceSpec(
        "minetest_game/default_break_glass.1.ogg",
        MTG_RAW + "mods/default/sounds/default_break_glass.1.ogg",
        "cmusounddesign",
        "CC BY 3.0",
        "http://www.freesound.org/people/cmusounddesign/sounds/71947/",
    ),
    "default_break_glass.2.ogg": SourceSpec(
        "minetest_game/default_break_glass.2.ogg",
        MTG_RAW + "mods/default/sounds/default_break_glass.2.ogg",
        "Tomlija",
        "CC BY 3.0",
        "http://www.freesound.org/people/Tomlija/sounds/97669/",
    ),
    "default_metal_footstep.1.ogg": SourceSpec(
        "minetest_game/default_metal_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_metal_footstep.1.ogg",
        "mypantsfelldown",
        "CC0 1.0",
        "https://freesound.org/people/mypantsfelldown/sounds/398937/",
    ),
    "default_metal_footstep.2.ogg": SourceSpec(
        "minetest_game/default_metal_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_metal_footstep.2.ogg",
        "mypantsfelldown",
        "CC0 1.0",
        "https://freesound.org/people/mypantsfelldown/sounds/398937/",
    ),
    "default_metal_footstep.3.ogg": SourceSpec(
        "minetest_game/default_metal_footstep.3.ogg",
        MTG_RAW + "mods/default/sounds/default_metal_footstep.3.ogg",
        "mypantsfelldown",
        "CC0 1.0",
        "https://freesound.org/people/mypantsfelldown/sounds/398937/",
    ),
    "default_dig_metal.ogg": SourceSpec(
        "minetest_game/default_dig_metal.ogg",
        MTG_RAW + "mods/default/sounds/default_dig_metal.ogg",
        "yadronoff",
        "CC BY 3.0",
        "https://www.freesound.org/people/yadronoff/sounds/320397/",
    ),
    "default_dug_metal.1.ogg": SourceSpec(
        "minetest_game/default_dug_metal.1.ogg",
        MTG_RAW + "mods/default/sounds/default_dug_metal.1.ogg",
        "Iwan Gabovitch (qubodup)",
        "CC0 1.0",
        "http://opengameart.org/users/qubodup",
    ),
    "default_dug_metal.2.ogg": SourceSpec(
        "minetest_game/default_dug_metal.2.ogg",
        MTG_RAW + "mods/default/sounds/default_dug_metal.2.ogg",
        "Iwan Gabovitch (qubodup)",
        "CC0 1.0",
        "http://opengameart.org/users/qubodup",
    ),
    "default_place_node_metal.1.ogg": SourceSpec(
        "minetest_game/default_place_node_metal.1.ogg",
        MTG_RAW + "mods/default/sounds/default_place_node_metal.1.ogg",
        "Ogrebane",
        "CC0 1.0",
        "http://opengameart.org/content/wood-and-metal-sound-effects-volume-2",
    ),
    "default_place_node_metal.2.ogg": SourceSpec(
        "minetest_game/default_place_node_metal.2.ogg",
        MTG_RAW + "mods/default/sounds/default_place_node_metal.2.ogg",
        "Ogrebane",
        "CC0 1.0",
        "http://opengameart.org/content/wood-and-metal-sound-effects-volume-2",
    ),
    "default_dirt_footstep.1.ogg": SourceSpec(
        "minetest_game/default_dirt_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_dirt_footstep.1.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_dirt_footstep.2.ogg": SourceSpec(
        "minetest_game/default_dirt_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_dirt_footstep.2.ogg",
        "Mito551",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_water_footstep.1.ogg": SourceSpec(
        "minetest_game/default_water_footstep.1.ogg",
        MTG_RAW + "mods/default/sounds/default_water_footstep.1.ogg",
        "AGFX",
        "CC BY 3.0",
        "https://www.freesound.org/people/AGFX/packs/1253/",
    ),
    "default_water_footstep.2.ogg": SourceSpec(
        "minetest_game/default_water_footstep.2.ogg",
        MTG_RAW + "mods/default/sounds/default_water_footstep.2.ogg",
        "AGFX",
        "CC BY 3.0",
        "https://www.freesound.org/people/AGFX/packs/1253/",
    ),
    "default_tool_breaks.1.ogg": SourceSpec(
        "minetest_game/default_tool_breaks.1.ogg",
        MTG_RAW + "mods/default/sounds/default_tool_breaks.1.ogg",
        "HerbertBoland",
        "CC BY 3.0",
        "http://www.freesound.org/people/HerbertBoland/sounds/33206/",
    ),
    "default_tool_breaks.2.ogg": SourceSpec(
        "minetest_game/default_tool_breaks.2.ogg",
        MTG_RAW + "mods/default/sounds/default_tool_breaks.2.ogg",
        "HerbertBoland",
        "CC BY 3.0",
        "http://www.freesound.org/people/HerbertBoland/sounds/33206/",
    ),
    "player_damage.ogg": SourceSpec(
        "minetest_game/player_damage.ogg",
        MTG_RAW + "mods/default/sounds/player_damage.ogg",
        "sonictechtonic",
        "CC BY 3.0",
        "https://www.freesound.org/people/sonictechtonic/sounds/241872/",
    ),
    "default_chest_open.ogg": SourceSpec(
        "minetest_game/default_chest_open.ogg",
        MTG_RAW + "mods/default/sounds/default_chest_open.ogg",
        "sofar (mixing Sevin7, Percy Duke, kingsamas, bulbastre, Yoyodaman234)",
        "CC BY 3.0 / CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_chest_close.ogg": SourceSpec(
        "minetest_game/default_chest_close.ogg",
        MTG_RAW + "mods/default/sounds/default_chest_close.ogg",
        "sofar (mixing Sevin7, Percy Duke, kingsamas, bulbastre, Yoyodaman234)",
        "CC BY 3.0 / CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "default_cool_lava.1.ogg": SourceSpec(
        "minetest_game/default_cool_lava.1.ogg",
        MTG_RAW + "mods/default/sounds/default_cool_lava.1.ogg",
        "celeron55 (Perttu Ahola)",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/default/README.md",
    ),
    "doors_door_open.ogg": SourceSpec(
        "minetest_game/doors_door_open.ogg",
        MTG_RAW + "mods/doors/sounds/doors_door_open.ogg",
        "CGEffex (modified by BlockMen)",
        "CC BY 3.0",
        MTG_RAW + "mods/doors/README.md",
    ),
    "doors_door_close.ogg": SourceSpec(
        "minetest_game/doors_door_close.ogg",
        MTG_RAW + "mods/doors/sounds/doors_door_close.ogg",
        "bennstir",
        "CC BY 3.0",
        MTG_RAW + "mods/doors/README.md",
    ),
    "doors_steel_door_open.ogg": SourceSpec(
        "minetest_game/doors_steel_door_open.ogg",
        MTG_RAW + "mods/doors/sounds/doors_steel_door_open.ogg",
        "HazMatt",
        "CC BY 3.0",
        "http://www.freesound.org/people/HazMattt/sounds/187283/",
    ),
    "doors_steel_door_close.ogg": SourceSpec(
        "minetest_game/doors_steel_door_close.ogg",
        MTG_RAW + "mods/doors/sounds/doors_steel_door_close.ogg",
        "HazMatt",
        "CC BY 3.0",
        "http://www.freesound.org/people/HazMattt/sounds/187283/",
    ),
    "doors_glass_door_open.ogg": SourceSpec(
        "minetest_game/doors_glass_door_open.ogg",
        MTG_RAW + "mods/doors/sounds/doors_glass_door_open.ogg",
        "SkeetMasterFunk69",
        "CC0 1.0",
        "https://www.freesound.org/people/SkeetMasterFunk69/sounds/235546/",
    ),
    "doors_glass_door_close.ogg": SourceSpec(
        "minetest_game/doors_glass_door_close.ogg",
        MTG_RAW + "mods/doors/sounds/doors_glass_door_close.ogg",
        "SkeetMasterFunk69",
        "CC0 1.0",
        "https://www.freesound.org/people/SkeetMasterFunk69/sounds/235546/",
    ),
    "doors_fencegate_open.ogg": SourceSpec(
        "minetest_game/doors_fencegate_open.ogg",
        MTG_RAW + "mods/doors/sounds/doors_fencegate_open.ogg",
        "mhtaylor67",
        "CC0 1.0",
        "http://www.freesound.org/people/mhtaylor67/sounds/126041/",
    ),
    "doors_fencegate_close.ogg": SourceSpec(
        "minetest_game/doors_fencegate_close.ogg",
        MTG_RAW + "mods/doors/sounds/doors_fencegate_close.ogg",
        "BarkersPinhead / rivernile7",
        "CC BY 3.0",
        "http://www.freesound.org/people/BarkersPinhead/sounds/274807/",
    ),
    "fire_fire.1.ogg": SourceSpec(
        "minetest_game/fire_fire.1.ogg",
        MTG_RAW + "mods/fire/sounds/fire_fire.1.ogg",
        "Dynamicell",
        "CC BY 3.0",
        "http://www.freesound.org/people/Dynamicell/sounds/17548/",
    ),
    "fire_extinguish_flame.1.ogg": SourceSpec(
        "minetest_game/fire_extinguish_flame.1.ogg",
        MTG_RAW + "mods/fire/sounds/fire_extinguish_flame.1.ogg",
        "celeron55 (Perttu Ahola)",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/fire/README.md",
    ),
    "fire_extinguish_flame.2.ogg": SourceSpec(
        "minetest_game/fire_extinguish_flame.2.ogg",
        MTG_RAW + "mods/fire/sounds/fire_extinguish_flame.2.ogg",
        "celeron55 (Perttu Ahola)",
        "CC BY-SA 3.0",
        MTG_RAW + "mods/fire/README.md",
    ),
    "tnt_explode.ogg": SourceSpec(
        "minetest_game/tnt_explode.ogg",
        MTG_RAW + "mods/tnt/sounds/tnt_explode.ogg",
        "steveygos93 / TumeniNodes",
        "CC0 1.0",
        "https://freesound.org/s/80401/",
    ),
    "tnt_gunpowder_burning.ogg": SourceSpec(
        "minetest_game/tnt_gunpowder_burning.ogg",
        MTG_RAW + "mods/tnt/sounds/tnt_gunpowder_burning.ogg",
        "frankelmedico / TumeniNodes",
        "CC0 1.0",
        "https://freesound.org/s/348767/",
    ),
    "tnt_ignite.ogg": SourceSpec(
        "minetest_game/tnt_ignite.ogg",
        MTG_RAW + "mods/tnt/sounds/tnt_ignite.ogg",
        "theneedle.tv / TumeniNodes",
        "CC0 1.0",
        "https://freesound.org/s/316682/",
    ),

    # --- VoxeLibre ---
    "mcl_sounds_cloth.1.ogg": SourceSpec(
        "voxelibre/mcl_sounds_cloth.1.ogg",
        VL_RAW + "mods/CORE/mcl_sounds/sounds/mcl_sounds_cloth.1.ogg",
        "Alecia Shepherd",
        "CC BY-SA 4.0",
        "https://opengameart.org/content/snowsong-sound-and-music-pack",
    ),
    "mcl_sounds_cloth.2.ogg": SourceSpec(
        "voxelibre/mcl_sounds_cloth.2.ogg",
        VL_RAW + "mods/CORE/mcl_sounds/sounds/mcl_sounds_cloth.2.ogg",
        "Alecia Shepherd",
        "CC BY-SA 4.0",
        "https://opengameart.org/content/snowsong-sound-and-music-pack",
    ),
    "mcl_sounds_cloth.3.ogg": SourceSpec(
        "voxelibre/mcl_sounds_cloth.3.ogg",
        VL_RAW + "mods/CORE/mcl_sounds/sounds/mcl_sounds_cloth.3.ogg",
        "Alecia Shepherd",
        "CC BY-SA 4.0",
        "https://opengameart.org/content/snowsong-sound-and-music-pack",
    ),
    "mcl_sounds_cloth.4.ogg": SourceSpec(
        "voxelibre/mcl_sounds_cloth.4.ogg",
        VL_RAW + "mods/CORE/mcl_sounds/sounds/mcl_sounds_cloth.4.ogg",
        "Alecia Shepherd",
        "CC BY-SA 4.0",
        "https://opengameart.org/content/snowsong-sound-and-music-pack",
    ),
    "mud_place_dug.ogg": SourceSpec(
        "voxelibre/mud_place_dug.ogg",
        VL_RAW + "mods/ITEMS/mcl_mud/sounds/mud_place_dug.ogg",
        "TheRandomLegoBrick",
        "CC0 1.0",
        VL_RAW + "mods/ITEMS/mcl_mud/README.txt",
    ),
    "player_falling_damage.ogg": SourceSpec(
        "voxelibre/player_falling_damage.ogg",
        VL_RAW + "mods/CORE/mcl_sounds/sounds/player_falling_damage.ogg",
        "Adam_N",
        "CC0 1.0",
        "https://www.freesound.org/people/Adam_N/sounds/346692/",
    ),
    "mcl_sounds_place_node_water.ogg": SourceSpec(
        "voxelibre/mcl_sounds_place_node_water.ogg",
        VL_RAW + "mods/CORE/mcl_sounds/sounds/mcl_sounds_place_node_water.ogg",
        "Voxelands project",
        "CC BY-SA 3.0",
        VL_RAW + "mods/CORE/mcl_sounds/README.txt",
    ),
    "watersplash.ogg": SourceSpec(
        "voxelibre/watersplash.ogg",
        VL_RAW + "mods/ITEMS/mcl_fishing/sounds/watersplash.ogg",
        "tran5ient",
        "CC0 1.0",
        "https://freesound.org/people/tran5ient/sounds/190080/",
    ),
    "env_sounds_water.1.ogg": SourceSpec(
        "voxelibre/env_sounds_water.1.ogg",
        VL_RAW + "mods/CORE/vl_env_sounds/sounds/env_sounds_water.1.ogg",
        "Yuval",
        "CC0 1.0",
        "https://freesound.org/people/Yuval/sounds/197023/",
    ),
    "env_sounds_lava.1.ogg": SourceSpec(
        "voxelibre/env_sounds_lava.1.ogg",
        VL_RAW + "mods/CORE/vl_env_sounds/sounds/env_sounds_lava.1.ogg",
        "Halion",
        "CC0 1.0",
        "https://freesound.org/people/Halion/sounds/17785/",
    ),
    "drippingwater_lavadrip.1.ogg": SourceSpec(
        "voxelibre/drippingwater_lavadrip.1.ogg",
        VL_RAW + "mods/ENTITIES/mcl_dripping/sounds/drippingwater_lavadrip.1.ogg",
        "kddekadenz / VoxeLibre",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mcl_dripping/README.md",
    ),
    "mcl_bows_bow_shoot.ogg": SourceSpec(
        "voxelibre/mcl_bows_bow_shoot.ogg",
        VL_RAW + "mods/ITEMS/mcl_bows/sounds/mcl_bows_bow_shoot.ogg",
        "JoeDinesSound",
        "CC0 1.0",
        "https://freesound.org/people/JoeDinesSound/sounds/534942/",
    ),
    "mcl_bows_hit_other.ogg": SourceSpec(
        "voxelibre/mcl_bows_hit_other.ogg",
        VL_RAW + "mods/ITEMS/mcl_bows/sounds/mcl_bows_hit_other.ogg",
        "JoeDinesSound",
        "CC0 1.0",
        "https://freesound.org/people/JoeDinesSound/sounds/534952/",
    ),
    "mcl_bows_hit_player.ogg": SourceSpec(
        "voxelibre/mcl_bows_hit_player.ogg",
        VL_RAW + "mods/ITEMS/mcl_bows/sounds/mcl_bows_hit_player.ogg",
        "tim.kahn",
        "CC BY 3.0",
        "https://freesound.org/people/tim.kahn/sounds/38495/",
    ),
    "mesecons_button_push.ogg": SourceSpec(
        "voxelibre/mesecons_button_push.ogg",
        VL_RAW + "mods/ITEMS/REDSTONE/mesecons_button/sounds/mesecons_button_push.ogg",
        "junggle",
        "CC BY 3.0",
        "https://freesound.org/people/junggle/sounds/29301/",
    ),
    "mesecons_button_push_wood.ogg": SourceSpec(
        "voxelibre/mesecons_button_push_wood.ogg",
        VL_RAW + "mods/ITEMS/REDSTONE/mesecons_button/sounds/mesecons_button_push_wood.ogg",
        "junggle",
        "CC BY 3.0",
        "https://freesound.org/people/junggle/sounds/29494/",
    ),
    "mesecons_noteblock_hit.ogg": SourceSpec(
        "voxelibre/mesecons_noteblock_hit.ogg",
        VL_RAW + "mods/ITEMS/REDSTONE/mesecons_noteblock/sounds/mesecons_noteblock_hit.ogg",
        "rubberduck",
        "CC0 1.0",
        "https://opengameart.org/content/100-cc0-sfx",
    ),
    "mcl_bells_bell_stroke.ogg": SourceSpec(
        "voxelibre/mcl_bells_bell_stroke.ogg",
        VL_RAW + "mods/ITEMS/mcl_bells/sounds/mcl_bells_bell_stroke.ogg",
        "edsward (modified by sorcerykid)",
        "CC0 1.0",
        "https://freesound.org/people/edsward/sounds/341866/",
    ),
    "lightning_thunder.1.ogg": SourceSpec(
        "voxelibre/lightning_thunder.1.ogg",
        VL_RAW + "mods/ENVIRONMENT/lightning/sounds/lightning_thunder.1.ogg",
        "hantorio",
        "CC BY-SA 3.0",
        "http://www.freesound.org/people/hantorio/sounds/121945/",
    ),
    "lightning_thunder.2.ogg": SourceSpec(
        "voxelibre/lightning_thunder.2.ogg",
        VL_RAW + "mods/ENVIRONMENT/lightning/sounds/lightning_thunder.2.ogg",
        "juskiddink",
        "CC BY-SA 3.0",
        "http://www.freesound.org/people/juskiddink/sounds/101948/",
    ),
    "weather_rain.ogg": SourceSpec(
        "voxelibre/weather_rain.ogg",
        VL_RAW + "mods/ENVIRONMENT/mcl_weather/sounds/weather_rain.ogg",
        "inchadney",
        "CC BY-SA 3.0",
        "http://freesound.org/people/inchadney/sounds/58835/",
    ),
    "mobs_mc_animal_eat_generic.ogg": SourceSpec(
        "voxelibre/mobs_mc_animal_eat_generic.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_animal_eat_generic.ogg",
        "InspectorJ",
        "CC BY 3.0",
        "https://freesound.org/people/InspectorJ/sounds/429591/",
    ),

    # --- VoxeLibre: Mobs ---
    "mobs_mc_cow.ogg": SourceSpec(
        "voxelibre/mobs_mc_cow.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_cow.ogg",
        "Zozzy",
        "CC0 1.0",
        "https://www.freesound.org/people/Zozzy/sounds/59245/",
    ),
    "mobs_mc_cow_hurt.ogg": SourceSpec(
        "voxelibre/mobs_mc_cow_hurt.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_cow_hurt.ogg",
        "Bird_man",
        "CC0 1.0",
        "https://freesound.org/people/Bird_man/packs/16972/",
    ),
    "mobs_pig.ogg": SourceSpec(
        "voxelibre/mobs_pig.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_pig.ogg",
        "TenPlus1",
        "MIT",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_pig_angry.ogg": SourceSpec(
        "voxelibre/mobs_pig_angry.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_pig_angry.ogg",
        "TenPlus1",
        "MIT",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_sheep_random.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_sheep_random.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_sheep_random.1.ogg",
        "michaelperfect",
        "CC0 1.0",
        "https://freesound.org/people/michaelperfect/sounds/710298/",
    ),
    "mobs_mc_sheep_random.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_sheep_random.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_sheep_random.2.ogg",
        "satoristudios3",
        "CC0 1.0",
        "https://freesound.org/people/satoristudios3/sounds/677221/",
    ),
    "mobs_mc_sheep_damage.ogg": SourceSpec(
        "voxelibre/mobs_mc_sheep_damage.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_sheep_damage.ogg",
        "Breviceps",
        "CC0 1.0",
        "https://freesound.org/people/Breviceps/sounds/644830/",
    ),
    "mobs_sheep.ogg": SourceSpec(
        "voxelibre/mobs_sheep.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_sheep.ogg",
        "Blender Foundation",
        "CC BY 3.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_chicken_buck.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_chicken_buck.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_chicken_buck.1.ogg",
        "evsecrets",
        "CC0 1.0",
        "https://freesound.org/people/evsecrets/sounds/346961/",
    ),
    "mobs_mc_chicken_buck.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_chicken_buck.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_chicken_buck.2.ogg",
        "evsecrets",
        "CC0 1.0",
        "https://freesound.org/people/evsecrets/sounds/346961/",
    ),
    "mobs_mc_chicken_hurt.ogg": SourceSpec(
        "voxelibre/mobs_mc_chicken_hurt.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_chicken_hurt.ogg",
        "evsecrets / VoxeLibre",
        "CC0 1.0",
        "https://freesound.org/people/evsecrets/sounds/346961/",
    ),
    "mobs_mc_wolf_bark.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_wolf_bark.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_wolf_bark.1.ogg",
        "Hybrid Dog",
        "CC0 1.0",
        "https://github.com/HybridDog/dogblocks/",
    ),
    "mobs_mc_wolf_bark.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_wolf_bark.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_wolf_bark.2.ogg",
        "Hybrid Dog",
        "CC0 1.0",
        "https://github.com/HybridDog/dogblocks/",
    ),
    "mobs_mc_wolf_hurt.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_wolf_hurt.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_wolf_hurt.1.ogg",
        "Hybrid Dog",
        "CC0 1.0",
        "https://github.com/HybridDog/dogblocks/",
    ),
    "mobs_mc_wolf_hurt.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_wolf_hurt.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_wolf_hurt.2.ogg",
        "Hybrid Dog",
        "CC0 1.0",
        "https://github.com/HybridDog/dogblocks/",
    ),
    "mobs_mc_wolf_hurt.3.ogg": SourceSpec(
        "voxelibre/mobs_mc_wolf_hurt.3.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_wolf_hurt.3.ogg",
        "Hybrid Dog",
        "CC0 1.0",
        "https://github.com/HybridDog/dogblocks/",
    ),
    "mobs_mc_wolf_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_wolf_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_wolf_death.ogg",
        "Hybrid Dog",
        "CC0 1.0",
        "https://github.com/HybridDog/dogblocks/",
    ),
    "mobs_mc_cat_idle.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_cat_idle.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_cat_idle.1.ogg",
        "TenPlus1",
        "MIT",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_cat_idle.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_cat_idle.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_cat_idle.2.ogg",
        "SelsRoyalNavy",
        "CC0 1.0",
        "https://freesound.org/people/SelsRoyalNavy/sounds/427081/",
    ),
    "mobs_mc_cat_hiss.ogg": SourceSpec(
        "voxelibre/mobs_mc_cat_hiss.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_cat_hiss.ogg",
        "cmusounddesign",
        "CC BY 3.0",
        "https://freesound.org/people/cmusounddesign/sounds/71899/",
    ),
    "mobs_mc_ocelot_hurt.ogg": SourceSpec(
        "voxelibre/mobs_mc_ocelot_hurt.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_ocelot_hurt.ogg",
        "ebcrosby",
        "CC BY 3.0",
        "https://freesound.org/people/ebcrosby/sounds/332979/",
    ),
    "mobs_mc_horse_random.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_horse_random.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_horse_random.1.ogg",
        "GoodListener",
        "CC BY 3.0",
        "https://freesound.org/people/GoodListener/sounds/322454/",
    ),
    "mobs_mc_horse_random.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_horse_random.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_horse_random.2.ogg",
        "ERH",
        "CC BY 3.0",
        "https://freesound.org/people/ERH/sounds/32043/",
    ),
    "mobs_mc_horse_hurt.ogg": SourceSpec(
        "voxelibre/mobs_mc_horse_hurt.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_horse_hurt.ogg",
        "VoxeLibre contributors",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_horse_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_horse_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_horse_death.ogg",
        "GoodListener",
        "CC BY 3.0",
        "https://freesound.org/people/GoodListener/sounds/322445/",
    ),
    "mobs_mc_villager.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_villager.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_villager.1.ogg",
        "VoxeLibre contributors",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_villager.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_villager.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_villager.2.ogg",
        "VoxeLibre contributors",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_villager_hurt.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_villager_hurt.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_villager_hurt.1.ogg",
        "VoxeLibre contributors",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_villager_hurt.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_villager_hurt.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_villager_hurt.2.ogg",
        "VoxeLibre contributors",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_zombie_growl.ogg": SourceSpec(
        "voxelibre/mobs_mc_zombie_growl.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_zombie_growl.ogg",
        "Under7dude",
        "CC0 1.0",
        "https://freesound.org/people/Under7dude/sounds/163445/",
    ),
    "mobs_mc_zombie_hurt.ogg": SourceSpec(
        "voxelibre/mobs_mc_zombie_hurt.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_zombie_hurt.ogg",
        "haratman",
        "CC0 1.0",
        "https://freesound.org/people/haratman/sounds/393749/",
    ),
    "mobs_mc_zombie_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_zombie_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_zombie_death.ogg",
        "haratman",
        "CC0 1.0",
        "https://freesound.org/people/haratman/sounds/393749/",
    ),
    "mobs_mc_skeleton_random.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_skeleton_random.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_skeleton_random.1.ogg",
        "Basto (remixer) / kantouth (original)",
        "CC BY 3.0",
        "https://opengameart.org/content/walking-skeleton",
    ),
    "mobs_mc_skeleton_random.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_skeleton_random.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_skeleton_random.2.ogg",
        "Basto (remixer) / kantouth (original)",
        "CC BY 3.0",
        "https://opengameart.org/content/walking-skeleton",
    ),
    "mobs_mc_skeleton_hurt.ogg": SourceSpec(
        "voxelibre/mobs_mc_skeleton_hurt.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_skeleton_hurt.ogg",
        "Cribbler",
        "CC0 1.0",
        "https://freesound.org/people/Cribbler/sounds/381859/",
    ),
    "mobs_mc_skeleton_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_skeleton_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_skeleton_death.ogg",
        "spookymodem",
        "CC0 1.0",
        "https://freesound.org/people/spookymodem/sounds/202091/",
    ),
    "mobs_mc_spider_random.ogg": SourceSpec(
        "voxelibre/mobs_mc_spider_random.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_spider_random.ogg",
        "columbia23",
        "CC BY 3.0",
        "https://freesound.org/people/columbia23/sounds/395395/",
    ),
    "mobs_spider.ogg": SourceSpec(
        "voxelibre/mobs_spider.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_spider.ogg",
        "VoxeLibre contributors",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_spider_hurt.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_spider_hurt.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_spider_hurt.1.ogg",
        "Darsycho",
        "CC0 1.0",
        "https://freesound.org/people/Darsycho/sounds/505185/",
    ),
    "mobs_mc_spider_hurt.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_spider_hurt.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_spider_hurt.2.ogg",
        "Darsycho",
        "CC0 1.0",
        "https://freesound.org/people/Darsycho/sounds/505185/",
    ),
    "mobs_mc_spider_hurt.3.ogg": SourceSpec(
        "voxelibre/mobs_mc_spider_hurt.3.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_spider_hurt.3.ogg",
        "Darsycho",
        "CC0 1.0",
        "https://freesound.org/people/Darsycho/sounds/505185/",
    ),
    "mobs_mc_spider_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_spider_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_spider_death.ogg",
        "columbia23",
        "CC BY 3.0",
        "https://freesound.org/people/columbia23/sounds/395395/",
    ),
    "mobs_mc_creeper_hurt.ogg": SourceSpec(
        "voxelibre/mobs_mc_creeper_hurt.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_creeper_hurt.ogg",
        "themightyglider",
        "CC0 1.0",
        "https://opengameart.org/content/simple-fuse-sound",
    ),
    "mobs_mc_creeper_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_creeper_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_creeper_death.ogg",
        "j1987",
        "CC0 1.0",
        "https://freesound.org/people/j1987/sounds/111325",
    ),
    "mobs_mc_enderman_random.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_enderman_random.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_enderman_random.1.ogg",
        "Soundscapes55",
        "CC0 1.0",
        "https://freesound.org/people/Soundscapes55/sounds/434973/",
    ),
    "mobs_mc_enderman_hurt.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_enderman_hurt.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_enderman_hurt.1.ogg",
        "griffinjennings",
        "CC BY 3.0",
        "https://freesound.org/people/griffinjennings/sounds/463972/",
    ),
    "mobs_mc_enderman_hurt.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_enderman_hurt.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_enderman_hurt.2.ogg",
        "griffinjennings",
        "CC BY 3.0",
        "https://freesound.org/people/griffinjennings/sounds/463972/",
    ),
    "mobs_mc_enderman_hurt.3.ogg": SourceSpec(
        "voxelibre/mobs_mc_enderman_hurt.3.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_enderman_hurt.3.ogg",
        "griffinjennings",
        "CC BY 3.0",
        "https://freesound.org/people/griffinjennings/sounds/463972/",
    ),
    "mobs_mc_enderman_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_enderman_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_enderman_death.ogg",
        "griffinjennings",
        "CC BY 3.0",
        "https://freesound.org/people/griffinjennings/sounds/463972/",
    ),
    "green_slime_jump.ogg": SourceSpec(
        "voxelibre/green_slime_jump.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/green_slime_jump.ogg",
        "Dr. Minky",
        "CC BY 3.0",
        "http://www.freesound.org/people/DrMinky/sounds/",
    ),
    "green_slime_land.ogg": SourceSpec(
        "voxelibre/green_slime_land.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/green_slime_land.ogg",
        "Dr. Minky",
        "CC BY 3.0",
        "http://www.freesound.org/people/DrMinky/sounds/",
    ),
    "green_slime_damage.ogg": SourceSpec(
        "voxelibre/green_slime_damage.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/green_slime_damage.ogg",
        "Randomation",
        "CC0 1.0",
        "http://www.freesound.org/people/RandomationPictures/sounds/138481/",
    ),
    "green_slime_death.ogg": SourceSpec(
        "voxelibre/green_slime_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/green_slime_death.ogg",
        "Dr. Minky",
        "CC BY 3.0",
        "http://www.freesound.org/people/DrMinky/sounds/",
    ),
    "mobs_mc_squid_flop.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_squid_flop.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_squid_flop.1.ogg",
        "kyles",
        "CC0 1.0",
        "https://freesound.org/people/kyles/sounds/450830/",
    ),
    "mobs_mc_squid_flop.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_squid_flop.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_squid_flop.2.ogg",
        "kyles",
        "CC0 1.0",
        "https://freesound.org/people/kyles/sounds/450830/",
    ),
    "mobs_mc_squid_hurt.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_squid_hurt.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_squid_hurt.1.ogg",
        "qubodup",
        "CC BY 3.0",
        "https://opengameart.org/content/slime-monster",
    ),
    "mobs_mc_squid_hurt.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_squid_hurt.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_squid_hurt.2.ogg",
        "qubodup",
        "CC BY 3.0",
        "https://opengameart.org/content/slime-monster",
    ),
    "mobs_mc_squid_death.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_squid_death.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_squid_death.1.ogg",
        "qubodup",
        "CC BY 3.0",
        "https://opengameart.org/content/slime-monster",
    ),
    "mobs_mc_bat_idle.ogg": SourceSpec(
        "voxelibre/mobs_mc_bat_idle.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_bat_idle.ogg",
        "suonho",
        "CC BY 3.0",
        "https://freesound.org/people/suonho/sounds/59344/",
    ),
    "mobs_mc_bat_hurt.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_bat_hurt.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_bat_hurt.1.ogg",
        "toefur",
        "CC0 1.0",
        "https://freesound.org/people/toefur/sounds/288941/",
    ),
    "mobs_mc_bat_hurt.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_bat_hurt.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_bat_hurt.2.ogg",
        "toefur",
        "CC0 1.0",
        "https://freesound.org/people/toefur/sounds/288941/",
    ),
    "mobs_mc_bat_hurt.3.ogg": SourceSpec(
        "voxelibre/mobs_mc_bat_hurt.3.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_bat_hurt.3.ogg",
        "toefur",
        "CC0 1.0",
        "https://freesound.org/people/toefur/sounds/288941/",
    ),
    "mobs_mc_bat_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_bat_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_bat_death.ogg",
        "toefur",
        "CC0 1.0",
        "https://freesound.org/people/toefur/sounds/288941/",
    ),
    "vl_witch_laugh.ogg": SourceSpec(
        "voxelibre/vl_witch_laugh.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/vl_witch_laugh.ogg",
        "DarkReaven & Herowl",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "vl_witch_laugh.2.ogg": SourceSpec(
        "voxelibre/vl_witch_laugh.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/vl_witch_laugh.2.ogg",
        "DarkReaven & Herowl",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "vl_witch_hit.1.ogg": SourceSpec(
        "voxelibre/vl_witch_hit.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/vl_witch_hit.1.ogg",
        "DarkReaven & Herowl",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "vl_witch_hit.2.ogg": SourceSpec(
        "voxelibre/vl_witch_hit.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/vl_witch_hit.2.ogg",
        "DarkReaven & Herowl",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "vl_witch_death.ogg": SourceSpec(
        "voxelibre/vl_witch_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/vl_witch_death.ogg",
        "DarkReaven & Herowl",
        "CC0 1.0",
        VL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_iron_golem_random.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_iron_golem_random.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_iron_golem_random.1.ogg",
        "LemmaEOF",
        "CC BY 4.0",
        "https://freesound.org/people/LemmaEOF/sounds/538065/",
    ),
    "mobs_mc_iron_golem_random.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_iron_golem_random.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_iron_golem_random.2.ogg",
        "newagesoup",
        "CC0 1.0",
        "https://freesound.org/people/newagesoup/sounds/337841/",
    ),
    "mobs_mc_iron_golem_clank_damage.1.ogg": SourceSpec(
        "voxelibre/mobs_mc_iron_golem_clank_damage.1.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_iron_golem_clank_damage.1.ogg",
        "F.M.Audio",
        "CC BY 4.0",
        "https://freesound.org/people/F.M.Audio/sounds/616200/",
    ),
    "mobs_mc_iron_golem_clank_damage.2.ogg": SourceSpec(
        "voxelibre/mobs_mc_iron_golem_clank_damage.2.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_iron_golem_clank_damage.2.ogg",
        "F.M.Audio",
        "CC BY 4.0",
        "https://freesound.org/people/F.M.Audio/sounds/620435/",
    ),
    "mobs_mc_iron_golem_clank_damage.3.ogg": SourceSpec(
        "voxelibre/mobs_mc_iron_golem_clank_damage.3.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_iron_golem_clank_damage.3.ogg",
        "F.M.Audio",
        "CC BY 4.0",
        "https://freesound.org/people/F.M.Audio/sounds/620830/",
    ),
    "mobs_mc_iron_golem_death.ogg": SourceSpec(
        "voxelibre/mobs_mc_iron_golem_death.ogg",
        VL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_iron_golem_death.ogg",
        "yottasounds",
        "CC BY 3.0",
        "https://freesound.org/people/yottasounds/sounds/175180/",
    ),

    # --- Mineclonia ---
    "mcl_potions_drinking.ogg": SourceSpec(
        "mineclonia/mcl_potions_drinking.ogg",
        MCL_RAW + "mods/ITEMS/mcl_potions/sounds/mcl_potions_drinking.ogg",
        "Mineclonia contributors",
        "CC0 1.0",
        MCL_RAW + "mods/ITEMS/mcl_potions/README.md",
    ),
    "mobs_mc_ghast_shot.1.ogg": SourceSpec(
        "mineclonia/mobs_mc_ghast_shot.1.ogg",
        MCL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_ghast_shot.1.ogg",
        "Department64",
        "CC0 1.0",
        "https://freesound.org/people/Department64/sounds/64012/",
    ),
    "mobs_mc_ghast_shot.2.ogg": SourceSpec(
        "mineclonia/mobs_mc_ghast_shot.2.ogg",
        MCL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_ghast_shot.2.ogg",
        "Department64",
        "CC0 1.0",
        "https://freesound.org/people/Department64/sounds/64014/",
    ),
    "mobs_mc_ghast_hurt.1.ogg": SourceSpec(
        "mineclonia/mobs_mc_ghast_hurt.1.ogg",
        MCL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_ghast_hurt.1.ogg",
        "Department64",
        "CC0 1.0",
        "https://freesound.org/people/Department64/sounds/64015/",
    ),
    "mobs_mc_ghast_hurt.2.ogg": SourceSpec(
        "mineclonia/mobs_mc_ghast_hurt.2.ogg",
        MCL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_ghast_hurt.2.ogg",
        "Department64",
        "CC0 1.0",
        "https://freesound.org/people/Department64/sounds/64010/",
    ),
    "mobs_mc_ghast_dying.ogg": SourceSpec(
        "mineclonia/mobs_mc_ghast_dying.ogg",
        MCL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_ghast_dying.ogg",
        "Department64",
        "CC0 1.0",
        "https://freesound.org/people/Department64/sounds/64011/",
    ),
    "mobs_mc_blaze_breath.ogg": SourceSpec(
        "mineclonia/mobs_mc_blaze_breath.ogg",
        MCL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_blaze_breath.ogg",
        "daufinsyd",
        "MIT",
        MCL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
    "mobs_mc_blaze_hurt.ogg": SourceSpec(
        "mineclonia/mobs_mc_blaze_hurt.ogg",
        MCL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_blaze_hurt.ogg",
        "thefilmbakery",
        "CC0 1.0",
        "https://freesound.org/people/thefilmbakery/sounds/137836/",
    ),
    "mobs_mc_blaze_died.ogg": SourceSpec(
        "mineclonia/mobs_mc_blaze_died.ogg",
        MCL_RAW + "mods/ENTITIES/mobs_mc/sounds/mobs_mc_blaze_died.ogg",
        "daufinsyd",
        "MIT",
        MCL_RAW + "mods/ENTITIES/mobs_mc/LICENSE-media.md",
    ),
}


def download_sources() -> None:
    """Download any missing source files into game/sounds/source/ via curl."""
    missing = [(k, v) for k, v in SOURCES.items() if not (SOURCE_DIR / v.local_rel).exists()]
    if not missing:
        print(f"All {len(SOURCES)} source files present in {SOURCE_DIR}")
        return
    print(f"Downloading {len(missing)} source files...")
    for idx, (key, spec) in enumerate(missing, 1):
        dest = SOURCE_DIR / spec.local_rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".tmp")
        subprocess.run(
            ["curl.exe", "-fsSL", "-H", "User-Agent: sound-collector/1.0", "-o", str(tmp), spec.url],
            check=True,
        )
        if tmp.stat().st_size < 100:
            raise RuntimeError(f"Downloaded file too small for {key}: {spec.url}")
        tmp.replace(dest)
        if idx % 25 == 0 or idx == len(missing):
            print(f"  downloaded {idx}/{len(missing)}")


# ---------------------------------------------------------------------------
# Audio DSP helpers
# ---------------------------------------------------------------------------

def load_mono_44k(key: str) -> np.ndarray:
    """Load source file, convert to mono, resample to 44.1 kHz float32."""
    p = SOURCE_DIR / SOURCES[key].local_rel
    data, sr = sf.read(p, dtype="float32", always_2d=True)
    mono = data.mean(axis=1)
    if sr != SR:
        g = math.gcd(SR, sr)
        mono = signal.resample_poly(mono, SR // g, sr // g).astype(np.float32)
    return mono


def pitch_shift_speed(x: np.ndarray, ratio: float) -> np.ndarray:
    """Resample by ratio (>1 = higher/faster, <1 = lower/slower)."""
    up = 1000
    down = int(round(1000 * ratio))
    g = math.gcd(up, down)
    return signal.resample_poly(x, up // g, down // g).astype(np.float32)


def trim_and_normalize_single(
    x: np.ndarray,
    *,
    is_thunder: bool = False,
    soften: bool = False,
) -> np.ndarray:
    """Trim leading/trailing silence (attack within 5 ms), cap <= 2.95 s, normalize."""
    x = x - float(np.mean(x))
    if soften:
        # Gentle low-pass + shorten for fall_small
        sos = signal.butter(2, 2200.0, btype="low", fs=SR, output="sos")
        x = signal.sosfilt(sos, x).astype(np.float32)
        x = x[: int(0.24 * SR)]

    if is_thunder:
        # Jump near the main thunderclap onset so first 3s captures the crack + roll
        win = int(0.05 * SR)
        if len(x) > win:
            rms_blk = np.sqrt(np.convolve(x ** 2, np.ones(win) / win, mode="valid"))
            thr = 0.25 * float(np.max(rms_blk))
            hits = np.where(rms_blk >= thr)[0]
            if len(hits):
                start = max(0, int(hits[0]) - int(0.01 * SR))
                x = x[start:]

    peak = float(np.max(np.abs(x)))
    if peak < 1e-6:
        raise ValueError("Silent audio clip")

    # Find first sample where a 2ms window reaches 8% of peak (ensures strong attack <= 5ms)
    win2 = int(0.002 * SR)
    abs_x = np.abs(x)
    # Leading edge
    thr_start = max(0.08 * peak, 0.015 * peak)
    above = np.where(abs_x >= thr_start)[0]
    i0 = int(above[0]) if len(above) else 0
    # Back up 2 ms (88 samples) so onset ramps smoothly yet hits >= thr_start within 2 ms
    i0 = max(0, i0 - 88)
    x = x[i0:]

    # Cap max single length before trailing trim
    if len(x) > MAX_SINGLE_SAMPLES:
        x = x[:MAX_SINGLE_SAMPLES].copy()
        fade_n = min(int(0.18 * SR), len(x) // 3)
        fade = 0.5 * (1.0 + np.cos(np.linspace(0, math.pi, fade_n, dtype=np.float32)))
        x[-fade_n:] *= fade

    # Trailing trim: find last 5ms block with RMS >= 1.5% of peak
    win5 = int(0.005 * SR)
    if len(x) > win5:
        rms5 = np.sqrt(np.convolve(x ** 2, np.ones(win5) / win5, mode="valid"))
        thr_end = max(0.015 * float(np.max(rms5)), 0.002 * peak)
        idx_end = np.where(rms5 >= thr_end)[0]
        if len(idx_end):
            end_sample = min(len(x), int(idx_end[-1]) + win5 + 88)
            x = x[:end_sample]

    # Align length to GRID (10 ms = 441 samples) without appending silence beyond energy
    min_len = max(2 * GRID, int(0.04 * SR))
    if len(x) > min_len:
        aligned = (len(x) // GRID) * GRID
        if aligned >= min_len:
            x = x[:aligned].copy()
    else:
        # Very short click/pop: pad gently to next GRID with active tail or leave >= 2*GRID
        target_n = ((len(x) + GRID - 1) // GRID) * GRID
        if target_n > len(x):
            x = np.pad(x, (0, target_n - len(x)))

    # Smooth 1 ms fade-in and 8 ms fade-out (within trimmed active region)
    fin = min(44, len(x) // 4)
    if fin > 1:
        x[:fin] *= np.linspace(0.0, 1.0, fin, dtype=np.float32)
    fout = min(int(0.008 * SR), len(x) // 4)
    if fout > 1:
        x[-fout:] *= np.linspace(1.0, 0.0, fout, dtype=np.float32)

    return normalize_loudness(x)


def make_seamless_loop(x: np.ndarray, max_sec: float = 6.5) -> np.ndarray:
    """Create a seamless crossfaded loop <= 8 s aligned to GRID."""
    x = x - float(np.mean(x))
    # Crop to steady-state core (strips fade-in / fade-out tails in ambient recordings)
    win = int(0.25 * SR)
    if len(x) > 4 * win:
        blks = np.sqrt(np.convolve(x ** 2, np.ones(win) / win, mode="valid"))
        thr = 0.45 * float(np.max(blks))
        steady = np.where(blks >= thr)[0]
        if len(steady) and int(steady[-1]) - int(steady[0]) >= int(2.5 * SR):
            x = x[int(steady[0]) : int(steady[-1]) + win]

    xfade = int(0.40 * SR)
    target_len = min(int(max_sec * SR), len(x) - xfade)
    target_len = (target_len // GRID) * GRID
    if target_len < int(2.0 * SR):
        reps = int(math.ceil((4.0 * SR + xfade) / max(1, len(x))))
        x = np.tile(x, reps)
        target_len = int(4.0 * SR)
        target_len = (target_len // GRID) * GRID

    seg = x[: target_len + xfade].copy()
    out = seg[:target_len].copy()
    alpha = np.linspace(0.0, 1.0, xfade, dtype=np.float32)
    fade_in = np.sin(0.5 * math.pi * alpha)
    fade_out = np.cos(0.5 * math.pi * alpha)
    out[:xfade] = seg[:xfade] * fade_in + seg[target_len:] * fade_out
    return normalize_loudness(out, loop_mode=False)


def normalize_loudness(x: np.ndarray, loop_mode: bool = False) -> np.ndarray:
    """Normalize active RMS toward TARGET_RMS while preventing clipping."""
    win = int(0.01 * SR)
    if len(x) >= win:
        blk = np.sqrt(np.convolve(x ** 2, np.ones(win) / win, mode="valid"))
        active = blk[blk >= 0.12 * float(np.max(blk))]
        active_rms = float(np.mean(active)) if len(active) else float(np.sqrt(np.mean(x ** 2)))
    else:
        active_rms = float(np.sqrt(np.mean(x ** 2)))

    if active_rms < 1e-6:
        return x

    gain = TARGET_RMS / active_rms
    y = x * gain
    max_abs = float(np.max(np.abs(y)))
    if max_abs > PEAK_CEIL:
        # Soft-limit extreme peaks when crest factor is high, rather than letting clicks become tiny
        if not loop_mode and max_abs > 1.3 * PEAK_CEIL:
            # Gentle tanh knee only above 0.55 * PEAK_CEIL
            drive = min(2.2, max_abs / PEAK_CEIL)
            y = np.tanh(y * (drive / max_abs) * 1.4) / math.tanh(1.4) * PEAK_CEIL
        else:
            y = y * (PEAK_CEIL / max_abs)
    return y.astype(np.float32)


# ---------------------------------------------------------------------------
# Numpy Synthesis ("own work, CC0")
# ---------------------------------------------------------------------------

def synth_pop(f_start: float = 270.0, f_end: float = 920.0) -> np.ndarray:
    n = 7 * GRID  # 70 ms
    t = np.arange(n, dtype=np.float32) / SR
    tau = 0.016
    freq = f_start + (f_end - f_start) * (1.0 - np.exp(-t / 0.018))
    phase = 2.0 * math.pi * np.cumsum(freq) / SR
    env = np.exp(-t / tau) * (1.0 - np.exp(-t / 0.0015))
    sig = (np.sin(phase) + 0.25 * np.sin(2.0 * phase)) * env
    sig[-44:] *= np.linspace(1.0, 0.0, 44, dtype=np.float32)
    return normalize_loudness(sig.astype(np.float32))


def synth_xp_orb(f0: float = 987.77) -> np.ndarray:
    n = 28 * GRID  # 280 ms
    t = np.arange(n, dtype=np.float32) / SR
    vibrato = 1.0 + 0.008 * np.sin(2.0 * math.pi * 14.0 * t)
    phase = 2.0 * math.pi * f0 * np.cumsum(vibrato) / SR
    env = np.exp(-t / 0.065) * (1.0 - np.exp(-t / 0.0012))
    sig = (0.75 * np.sin(phase) + 0.30 * np.sin(2.0 * phase) + 0.12 * np.sin(3.0 * phase)) * env
    sig[-132:] *= np.linspace(1.0, 0.0, 132, dtype=np.float32)
    return normalize_loudness(sig.astype(np.float32))


def synth_xp_levelup() -> np.ndarray:
    notes = [659.25, 830.61, 987.77, 1318.51]  # E5, G#5, B5, E6
    step = int(0.085 * SR)
    total = 115 * GRID  # 1.15 s
    out = np.zeros(total, dtype=np.float32)
    for idx, f in enumerate(notes):
        start = idx * step
        rem = total - start
        t = np.arange(rem, dtype=np.float32) / SR
        decay = 0.16 if idx < len(notes) - 1 else 0.32
        env = np.exp(-t / decay) * (1.0 - np.exp(-t / 0.0015))
        tone = (0.75 * np.sin(2 * math.pi * f * t) + 0.30 * np.sin(4 * math.pi * f * t) + 0.10 * np.sin(6 * math.pi * f * t)) * env
        out[start:] += tone
    out[-220:] *= np.linspace(1.0, 0.0, 220, dtype=np.float32)
    return normalize_loudness(out)


def synth_ui_click(f_res: float = 1900.0) -> np.ndarray:
    n = 4 * GRID  # 40 ms
    t = np.arange(n, dtype=np.float32) / SR
    rng = np.random.default_rng(int(f_res))
    noise = rng.standard_normal(n).astype(np.float32)
    sos = signal.butter(2, [900.0, 4200.0], btype="band", fs=SR, output="sos")
    burst = signal.sosfilt(sos, noise) * np.exp(-t / 0.0035)
    tap = (np.sin(2 * math.pi * f_res * t) + 0.5 * np.sin(2 * math.pi * (f_res * 1.48) * t)) * np.exp(-t / 0.0045)
    sig = (0.65 * tap + 0.35 * burst) * (1.0 - np.exp(-t / 0.0005))
    sig[-44:] *= np.linspace(1.0, 0.0, 44, dtype=np.float32)
    return normalize_loudness(sig.astype(np.float32))


def synth_portal_loop() -> np.ndarray:
    dur = 6.0  # Exact integer cycles for all frequencies below -> 100% seamless
    n = int(dur * SR)  # 600 * GRID
    t = np.arange(n, dtype=np.float32) / SR
    # Frequencies chosen as exact integer multiples of 1/6 Hz (0.16667 Hz)
    freqs = [55.0, 82.5, 110.0, 165.0, 220.0, 277.5, 330.0]
    amps = [0.35, 0.25, 0.30, 0.20, 0.16, 0.10, 0.08]
    drone = np.zeros(n, dtype=np.float32)
    for idx, (f, a) in enumerate(zip(freqs, amps)):
        lfo = 0.75 + 0.25 * np.sin(2 * math.pi * (0.5 + 0.1666667 * (idx % 3)) * t + idx)
        drone += a * lfo * np.sin(2 * math.pi * f * t + idx * 0.7)
    # Periodic bandpassed shimmer noise (crossfaded circularly)
    rng = np.random.default_rng(42)
    raw = rng.standard_normal(n).astype(np.float32)
    sos = signal.butter(2, [350.0, 1400.0], btype="band", fs=SR, output="sos")
    filt = signal.sosfilt(sos, np.tile(raw, 2))
    shimmer = filt[n:]
    # Crossfade shimmer ends so loop wraps cleanly
    xf = int(0.5 * SR)
    alpha = np.linspace(0.0, 1.0, xf, dtype=np.float32)
    shimmer[:xf] = shimmer[:xf] * np.sin(0.5 * math.pi * alpha) + shimmer[-xf:] * np.cos(0.5 * math.pi * alpha)
    shimmer = shimmer[: n - xf]
    # Actually keep exact n by crossfading from extended buffer
    shimmer_ext = filt[n - xf :]
    shimmer_loop = shimmer_ext[:n].copy()
    shimmer_loop[:xf] = shimmer_ext[:xf] * np.sin(0.5 * math.pi * alpha) + shimmer_ext[n:] * np.cos(0.5 * math.pi * alpha)
    sig = drone + 0.12 * shimmer_loop / max(1e-4, float(np.std(shimmer_loop)))
    return normalize_loudness(sig.astype(np.float32), loop_mode=True)


def synth_anvil_land(scale: float = 1.0) -> np.ndarray:
    n = 115 * GRID  # 1.15 s
    t = np.arange(n, dtype=np.float32) / SR
    partials = [418.0, 685.0, 1138.0, 1792.0, 2645.0, 3810.0]
    decays = [0.42, 0.34, 0.25, 0.16, 0.10, 0.06]
    amps = [0.45, 0.40, 0.32, 0.22, 0.15, 0.10]
    ring = np.zeros(n, dtype=np.float32)
    for f, d, a in zip(partials, decays, amps):
        ring += a * np.sin(2 * math.pi * (f * scale) * t) * np.exp(-t / d)
    thud = 0.60 * np.sin(2 * math.pi * (110.0 * scale) * t * np.exp(-t / 0.08)) * np.exp(-t / 0.045)
    rng = np.random.default_rng(7)
    clang = rng.standard_normal(n).astype(np.float32)
    sos = signal.butter(2, [1200.0, 6500.0], btype="band", fs=SR, output="sos")
    clang = signal.sosfilt(sos, clang) * np.exp(-t / 0.012) * 0.45
    sig = (ring + thud + clang) * (1.0 - np.exp(-t / 0.001))
    sig[-220:] *= np.linspace(1.0, 0.0, 220, dtype=np.float32)
    return normalize_loudness(sig.astype(np.float32))


def synth_note_harp(f0: float = 261.63) -> np.ndarray:
    """Karplus-Strong plucked string."""
    n = 90 * GRID  # 0.90 s
    delay = max(2, int(round(SR / f0)))
    rng = np.random.default_rng(int(f0 * 10))
    buf = rng.uniform(-1.0, 1.0, delay).astype(np.float32)
    buf -= float(np.mean(buf))
    out = np.zeros(n, dtype=np.float32)
    idx = 0
    for i in range(n):
        out[i] = buf[idx]
        nxt = (idx + 1) % delay
        buf[idx] = 0.994 * 0.5 * (buf[idx] + buf[nxt])
        idx = nxt
    out[:44] *= np.linspace(0.0, 1.0, 44, dtype=np.float32)
    out[-440:] *= np.linspace(1.0, 0.0, 440, dtype=np.float32)
    return normalize_loudness(out)


def synth_attack_whoosh(seed: int = 11) -> np.ndarray:
    n = 22 * GRID  # 220 ms
    t = np.arange(n, dtype=np.float32) / SR
    rng = np.random.default_rng(seed)
    noise = rng.standard_normal(n).astype(np.float32)
    sos = signal.butter(2, [450.0, 2800.0], btype="band", fs=SR, output="sos")
    whoosh = signal.sosfilt(sos, noise) * np.exp(-t / 0.045)
    thump = np.sin(2 * math.pi * (170.0 * np.exp(-t / 0.04)) * t) * np.exp(-t / 0.025)
    sig = (0.65 * whoosh + 0.45 * thump) * (1.0 - np.exp(-t / 0.001))
    sig[-88:] *= np.linspace(1.0, 0.0, 88, dtype=np.float32)
    return normalize_loudness(sig.astype(np.float32))


def synth_burp() -> np.ndarray:
    n = 30 * GRID  # 300 ms
    t = np.arange(n, dtype=np.float32) / SR
    f0 = 88.0 - 30.0 * (t / 0.30)
    phase = 2 * math.pi * np.cumsum(f0) / SR
    buzz = signal.sawtooth(phase).astype(np.float32)
    sos1 = signal.butter(2, [280.0, 620.0], btype="band", fs=SR, output="sos")
    sos2 = signal.butter(2, [850.0, 1450.0], btype="band", fs=SR, output="sos")
    formant = 0.7 * signal.sosfilt(sos1, buzz) + 0.3 * signal.sosfilt(sos2, buzz)
    env = np.exp(-((t - 0.07) / 0.11) ** 2) * (1.0 - np.exp(-t / 0.002))
    sig = formant * env
    sig[-132:] *= np.linspace(1.0, 0.0, 132, dtype=np.float32)
    return normalize_loudness(sig.astype(np.float32))


# ---------------------------------------------------------------------------
# Clip registry: deduplicated clips + mapping to wanted names
# ---------------------------------------------------------------------------

@dataclass
class ClipDef:
    clip_id: str
    build: Callable[[], np.ndarray]
    source_keys: list[str]
    modification: str


def make_clip_registry() -> tuple[dict[str, ClipDef], dict[str, list[str]]]:
    clips: dict[str, ClipDef] = {}

    def reg_src(
        src_key: str,
        *,
        clip_id: str | None = None,
        pitch: float = 1.0,
        is_loop: bool = False,
        is_thunder: bool = False,
        soften: bool = False,
        note: str = "",
    ) -> str:
        cid = clip_id or src_key
        if cid in clips:
            return cid

        def _build() -> np.ndarray:
            x = load_mono_44k(src_key)
            if abs(pitch - 1.0) > 1e-4:
                x = pitch_shift_speed(x, pitch)
            if is_loop:
                return make_seamless_loop(x)
            return trim_and_normalize_single(x, is_thunder=is_thunder, soften=soften)

        mods = ["converted to mono 44.1 kHz", "loudness-normalized"]
        if is_loop:
            mods.append("crossfaded into seamless <=8 s loop")
        else:
            mods.append("silence-trimmed (<=3 s)")
        if abs(pitch - 1.0) > 1e-4:
            mods.append(f"pitch-shifted {pitch:.2f}x")
        if note:
            mods.append(note)
        clips[cid] = ClipDef(cid, _build, [src_key], ", ".join(mods))
        return cid

    def reg_synth(cid: str, fn: Callable[[], np.ndarray], desc: str) -> str:
        clips[cid] = ClipDef(cid, fn, [], desc)
        return cid

    # Synthesised clips (own work, CC0)
    pop_1 = reg_synth("synth_pop_1", lambda: synth_pop(260.0, 880.0), "synthesised with numpy (pop variant 1)")
    pop_2 = reg_synth("synth_pop_2", lambda: synth_pop(310.0, 990.0), "synthesised with numpy (pop variant 2)")
    orb_1 = reg_synth("synth_xp_orb_1", lambda: synth_xp_orb(987.77), "synthesised with numpy (XP orb chime B5)")
    orb_2 = reg_synth("synth_xp_orb_2", lambda: synth_xp_orb(1318.51), "synthesised with numpy (XP orb chime E6)")
    lvl_1 = reg_synth("synth_xp_levelup", synth_xp_levelup, "synthesised with numpy (level-up major arpeggio)")
    clk_1 = reg_synth("synth_ui_click_1", lambda: synth_ui_click(1850.0), "synthesised with numpy (UI click variant 1)")
    clk_2 = reg_synth("synth_ui_click_2", lambda: synth_ui_click(2150.0), "synthesised with numpy (UI click variant 2)")
    prt_1 = reg_synth("synth_portal_loop", synth_portal_loop, "synthesised with numpy (seamless 6.0 s portal drone loop)")
    anv_1 = reg_synth("synth_anvil_1", lambda: synth_anvil_land(1.0), "synthesised with numpy (metallic anvil clang 1)")
    anv_2 = reg_synth("synth_anvil_2", lambda: synth_anvil_land(0.94), "synthesised with numpy (metallic anvil clang 2)")
    hrp_1 = reg_synth("synth_note_harp_c4", lambda: synth_note_harp(261.63), "synthesised with numpy (Karplus-Strong harp C4)")
    hrp_2 = reg_synth("synth_note_harp_g4", lambda: synth_note_harp(392.00), "synthesised with numpy (Karplus-Strong harp G4)")
    atk_1 = reg_synth("synth_attack_1", lambda: synth_attack_whoosh(11), "synthesised with numpy (melee swing + impact)")
    brp_1 = reg_synth("synth_burp", synth_burp, "synthesised with numpy (formant burp)")

    # Block material mapping
    wanted: dict[str, list[str]] = {
        "step.stone": [reg_src("default_hard_footstep.1.ogg"), reg_src("default_hard_footstep.2.ogg"), reg_src("default_hard_footstep.3.ogg")],
        "dig.stone": [reg_src("default_dig_cracky.1.ogg"), reg_src("default_dig_cracky.2.ogg"), reg_src("default_dig_cracky.3.ogg")],
        "break.stone": [reg_src("default_dug_node.1.ogg"), reg_src("default_dug_node.2.ogg")],
        "place.stone": [reg_src("default_place_node_hard.1.ogg"), reg_src("default_place_node_hard.2.ogg")],

        "step.wood": [reg_src("default_wood_footstep.1.ogg"), reg_src("default_wood_footstep.2.ogg")],
        "dig.wood": [reg_src("default_dig_choppy.1.ogg"), reg_src("default_dig_choppy.2.ogg"), reg_src("default_dig_choppy.3.ogg")],
        "break.wood": [reg_src("default_dug_node.1.ogg"), reg_src("default_dug_node.2.ogg")],
        "place.wood": [reg_src("default_place_node_hard.1.ogg"), reg_src("default_place_node_hard.2.ogg")],

        "step.grass": [reg_src("default_grass_footstep.1.ogg"), reg_src("default_grass_footstep.2.ogg"), reg_src("default_grass_footstep.3.ogg")],
        "dig.grass": [reg_src("default_dig_crumbly.ogg"), reg_src("default_dig_snappy.ogg")],
        "break.grass": [reg_src("default_grass_footstep.1.ogg"), reg_src("default_dug_node.1.ogg")],
        "place.grass": [reg_src("default_place_node.1.ogg"), reg_src("default_place_node.2.ogg")],

        "step.gravel": [reg_src("default_gravel_footstep.1.ogg"), reg_src("default_gravel_footstep.2.ogg"), reg_src("default_gravel_footstep.3.ogg"), reg_src("default_gravel_footstep.4.ogg")],
        "dig.gravel": [reg_src("default_gravel_dig.1.ogg"), reg_src("default_gravel_dig.2.ogg")],
        "break.gravel": [reg_src("default_gravel_dug.1.ogg"), reg_src("default_gravel_dug.2.ogg")],
        "place.gravel": [reg_src("default_place_node.1.ogg"), reg_src("default_place_node.2.ogg")],

        "step.sand": [reg_src("default_sand_footstep.1.ogg"), reg_src("default_sand_footstep.2.ogg"), reg_src("default_sand_footstep.3.ogg")],
        "dig.sand": [reg_src("default_dig_crumbly.ogg"), reg_src("default_sand_footstep.1.ogg")],
        "break.sand": [reg_src("default_sand_footstep.2.ogg"), reg_src("default_sand_footstep.3.ogg")],
        "place.sand": [reg_src("default_place_node.1.ogg"), reg_src("default_place_node.2.ogg")],

        "step.snow": [reg_src("default_snow_footstep.1.ogg"), reg_src("default_snow_footstep.2.ogg"), reg_src("default_snow_footstep.3.ogg"), reg_src("default_snow_footstep.4.ogg")],
        "dig.snow": [reg_src("default_snow_footstep.1.ogg"), reg_src("default_snow_footstep.5.ogg")],
        "break.snow": [reg_src("default_snow_footstep.2.ogg"), reg_src("default_snow_footstep.3.ogg")],
        "place.snow": [reg_src("default_place_node.1.ogg"), reg_src("default_place_node.2.ogg")],

        "step.wool": [reg_src("mcl_sounds_cloth.1.ogg"), reg_src("mcl_sounds_cloth.2.ogg"), reg_src("mcl_sounds_cloth.3.ogg"), reg_src("mcl_sounds_cloth.4.ogg")],
        "dig.wool": [reg_src("mcl_sounds_cloth.1.ogg"), reg_src("mcl_sounds_cloth.2.ogg")],
        "break.wool": [reg_src("mcl_sounds_cloth.3.ogg"), reg_src("mcl_sounds_cloth.4.ogg")],
        "place.wool": [reg_src("mcl_sounds_cloth.1.ogg"), reg_src("mcl_sounds_cloth.3.ogg")],

        "step.glass": [reg_src("default_glass_footstep.ogg"), reg_src("default_ice_footstep.1.ogg")],
        "dig.glass": [reg_src("default_dig_cracky.1.ogg"), reg_src("default_dig_cracky.2.ogg"), reg_src("default_dig_cracky.3.ogg")],
        "break.glass": [reg_src("default_break_glass.1.ogg"), reg_src("default_break_glass.2.ogg")],
        "place.glass": [reg_src("default_place_node_hard.1.ogg"), reg_src("default_place_node_hard.2.ogg")],

        "step.metal": [reg_src("default_metal_footstep.1.ogg"), reg_src("default_metal_footstep.2.ogg"), reg_src("default_metal_footstep.3.ogg")],
        "dig.metal": [reg_src("default_dig_metal.ogg"), reg_src("default_metal_footstep.1.ogg")],
        "break.metal": [reg_src("default_dug_metal.1.ogg"), reg_src("default_dug_metal.2.ogg")],
        "place.metal": [reg_src("default_place_node_metal.1.ogg"), reg_src("default_place_node_metal.2.ogg")],

        "step.dirt": [reg_src("default_dirt_footstep.1.ogg"), reg_src("default_dirt_footstep.2.ogg")],
        "dig.dirt": [reg_src("default_dig_crumbly.ogg"), reg_src("mud_place_dug.ogg")],
        "break.dirt": [reg_src("default_dug_node.1.ogg"), reg_src("default_dug_node.2.ogg")],
        "place.dirt": [reg_src("default_place_node.1.ogg"), reg_src("default_place_node.2.ogg")],

        "step.leaves": [reg_src("default_grass_footstep.1.ogg"), reg_src("default_grass_footstep.2.ogg"), reg_src("default_grass_footstep.3.ogg")],
        "dig.leaves": [reg_src("default_dig_snappy.ogg"), reg_src("default_grass_footstep.2.ogg")],
        "break.leaves": [reg_src("default_grass_footstep.1.ogg"), reg_src("default_grass_footstep.3.ogg")],
        "place.leaves": [reg_src("default_place_node.1.ogg"), reg_src("default_place_node.2.ogg")],

        # --- Player / UI / World ---
        "player.hurt": [reg_src("player_damage.ogg"), reg_src("player_damage.ogg", clip_id="player_damage_alt", pitch=0.92)],
        "player.fall_small": [reg_src("player_falling_damage.ogg", clip_id="player_fall_small", soften=True, note="shortened and low-pass softened for small fall")],
        "player.fall_big": [reg_src("player_falling_damage.ogg")],
        "player.eat": [reg_src("mobs_mc_animal_eat_generic.ogg"), reg_src("mobs_mc_animal_eat_generic.ogg", clip_id="player_eat_alt", pitch=1.08)],
        "player.burp": [brp_1],
        "player.drink": [reg_src("mcl_potions_drinking.ogg")],
        "player.swim": [reg_src("default_water_footstep.1.ogg"), reg_src("default_water_footstep.2.ogg")],
        "player.splash": [reg_src("watersplash.ogg"), reg_src("mcl_sounds_place_node_water.ogg")],
        "player.attack": [reg_src("mesecons_noteblock_hit.ogg"), atk_1],
        "item.pickup": [pop_1, pop_2],
        "item.break": [reg_src("default_tool_breaks.1.ogg"), reg_src("default_tool_breaks.2.ogg")],
        "xp.orb": [orb_1, orb_2],
        "xp.levelup": [lvl_1],
        "bow.shoot": [reg_src("mcl_bows_bow_shoot.ogg")],
        "bow.hit": [reg_src("mcl_bows_hit_other.ogg"), reg_src("mcl_bows_hit_player.ogg")],
        "ui.click": [clk_1, clk_2],
        "chest.open": [reg_src("default_chest_open.ogg")],
        "chest.close": [reg_src("default_chest_close.ogg")],
        "door.open": [reg_src("doors_door_open.ogg"), reg_src("doors_steel_door_open.ogg")],
        "door.close": [reg_src("doors_door_close.ogg"), reg_src("doors_steel_door_close.ogg")],
        "trapdoor.open": [reg_src("doors_door_open.ogg"), reg_src("doors_glass_door_open.ogg")],
        "trapdoor.close": [reg_src("doors_door_close.ogg"), reg_src("doors_glass_door_close.ogg")],
        "gate.open": [reg_src("doors_fencegate_open.ogg")],
        "gate.close": [reg_src("doors_fencegate_close.ogg")],
        "lever": [reg_src("mesecons_button_push.ogg", clip_id="lever_click", pitch=0.90)],
        "button": [reg_src("mesecons_button_push.ogg"), reg_src("mesecons_button_push_wood.ogg")],
        "fire.loop": [reg_src("fire_fire.1.ogg", clip_id="fire_loop", is_loop=True)],
        "fire.extinguish": [reg_src("fire_extinguish_flame.1.ogg"), reg_src("fire_extinguish_flame.2.ogg")],
        "water.loop": [reg_src("env_sounds_water.1.ogg", clip_id="water_loop", is_loop=True)],
        "lava.loop": [reg_src("env_sounds_lava.1.ogg", clip_id="lava_loop", is_loop=True)],
        "lava.pop": [reg_src("drippingwater_lavadrip.1.ogg"), reg_src("default_cool_lava.1.ogg")],
        "portal.loop": [prt_1],
        "explode": [reg_src("tnt_explode.ogg")],
        "fuse": [reg_src("tnt_ignite.ogg"), reg_src("tnt_gunpowder_burning.ogg")],
        "anvil.land": [anv_1, anv_2],
        "bell": [reg_src("mcl_bells_bell_stroke.ogg")],
        "thunder": [reg_src("lightning_thunder.1.ogg", is_thunder=True, note="windowed at main thunderclap"), reg_src("lightning_thunder.2.ogg", is_thunder=True, note="windowed at main thunderclap")],
        "rain.loop": [reg_src("weather_rain.ogg", clip_id="rain_loop", is_loop=True)],
        "note.harp": [hrp_1, hrp_2],

        # --- Mobs (20) ---
        "mob.cow.say": [reg_src("mobs_mc_cow.ogg")],
        "mob.cow.hurt": [reg_src("mobs_mc_cow_hurt.ogg"), reg_src("mobs_mc_cow_hurt.ogg", clip_id="cow_hurt_alt", pitch=1.08)],
        "mob.cow.death": [reg_src("mobs_mc_cow_hurt.ogg", clip_id="cow_death", pitch=0.88)],

        "mob.pig.say": [reg_src("mobs_pig.ogg")],
        "mob.pig.hurt": [reg_src("mobs_pig.ogg", clip_id="pig_hurt_1", pitch=1.08), reg_src("mobs_pig_angry.ogg", clip_id="pig_hurt_2", pitch=1.06)],
        "mob.pig.death": [reg_src("mobs_pig_angry.ogg")],

        "mob.sheep.say": [reg_src("mobs_mc_sheep_random.1.ogg"), reg_src("mobs_mc_sheep_random.2.ogg")],
        "mob.sheep.hurt": [reg_src("mobs_mc_sheep_damage.ogg"), reg_src("mobs_mc_sheep_damage.ogg", clip_id="sheep_hurt_alt", pitch=1.08)],
        "mob.sheep.death": [reg_src("mobs_sheep.ogg")],

        "mob.chicken.say": [reg_src("mobs_mc_chicken_buck.1.ogg"), reg_src("mobs_mc_chicken_buck.2.ogg")],
        "mob.chicken.hurt": [reg_src("mobs_mc_chicken_hurt.ogg"), reg_src("mobs_mc_chicken_hurt.ogg", clip_id="chicken_hurt_alt", pitch=1.10)],
        "mob.chicken.death": [reg_src("mobs_mc_chicken_hurt.ogg", clip_id="chicken_death", pitch=0.90)],

        "mob.wolf.say": [reg_src("mobs_mc_wolf_bark.1.ogg"), reg_src("mobs_mc_wolf_bark.2.ogg")],
        "mob.wolf.hurt": [reg_src("mobs_mc_wolf_hurt.1.ogg"), reg_src("mobs_mc_wolf_hurt.2.ogg"), reg_src("mobs_mc_wolf_hurt.3.ogg")],
        "mob.wolf.death": [reg_src("mobs_mc_wolf_death.ogg")],

        "mob.cat.say": [reg_src("mobs_mc_cat_idle.1.ogg"), reg_src("mobs_mc_cat_idle.2.ogg")],
        "mob.cat.hurt": [reg_src("mobs_mc_ocelot_hurt.ogg"), reg_src("mobs_mc_cat_hiss.ogg")],
        "mob.cat.death": [reg_src("mobs_mc_ocelot_hurt.ogg")],

        "mob.horse.say": [reg_src("mobs_mc_horse_random.1.ogg"), reg_src("mobs_mc_horse_random.2.ogg")],
        "mob.horse.hurt": [reg_src("mobs_mc_horse_hurt.ogg"), reg_src("mobs_mc_horse_hurt.ogg", clip_id="horse_hurt_alt", pitch=1.07)],
        "mob.horse.death": [reg_src("mobs_mc_horse_death.ogg")],

        "mob.villager.say": [reg_src("mobs_mc_villager.1.ogg"), reg_src("mobs_mc_villager.2.ogg")],
        "mob.villager.hurt": [reg_src("mobs_mc_villager_hurt.1.ogg"), reg_src("mobs_mc_villager_hurt.2.ogg")],
        "mob.villager.death": [reg_src("mobs_mc_villager_hurt.2.ogg", clip_id="villager_death", pitch=0.86)],

        "mob.zombie.say": [reg_src("mobs_mc_zombie_growl.ogg")],
        "mob.zombie.hurt": [reg_src("mobs_mc_zombie_hurt.ogg"), reg_src("mobs_mc_zombie_hurt.ogg", clip_id="zombie_hurt_alt", pitch=1.08)],
        "mob.zombie.death": [reg_src("mobs_mc_zombie_death.ogg")],

        "mob.skeleton.say": [reg_src("mobs_mc_skeleton_random.1.ogg"), reg_src("mobs_mc_skeleton_random.2.ogg")],
        "mob.skeleton.hurt": [reg_src("mobs_mc_skeleton_hurt.ogg"), reg_src("mobs_mc_skeleton_hurt.ogg", clip_id="skeleton_hurt_alt", pitch=1.09)],
        "mob.skeleton.death": [reg_src("mobs_mc_skeleton_death.ogg")],

        "mob.spider.say": [reg_src("mobs_mc_spider_random.ogg"), reg_src("mobs_spider.ogg")],
        "mob.spider.hurt": [reg_src("mobs_mc_spider_hurt.1.ogg"), reg_src("mobs_mc_spider_hurt.2.ogg"), reg_src("mobs_mc_spider_hurt.3.ogg")],
        "mob.spider.death": [reg_src("mobs_mc_spider_death.ogg")],

        "mob.creeper.say": [reg_src("tnt_ignite.ogg")],
        "mob.creeper.hurt": [reg_src("mobs_mc_creeper_hurt.ogg"), reg_src("mobs_mc_creeper_hurt.ogg", clip_id="creeper_hurt_alt", pitch=1.08)],
        "mob.creeper.death": [reg_src("mobs_mc_creeper_death.ogg")],

        "mob.enderman.say": [reg_src("mobs_mc_enderman_random.1.ogg")],
        "mob.enderman.hurt": [reg_src("mobs_mc_enderman_hurt.1.ogg"), reg_src("mobs_mc_enderman_hurt.2.ogg"), reg_src("mobs_mc_enderman_hurt.3.ogg")],
        "mob.enderman.death": [reg_src("mobs_mc_enderman_death.ogg")],

        "mob.slime.say": [reg_src("green_slime_jump.ogg"), reg_src("green_slime_land.ogg")],
        "mob.slime.hurt": [reg_src("green_slime_damage.ogg"), reg_src("green_slime_damage.ogg", clip_id="slime_hurt_alt", pitch=1.10)],
        "mob.slime.death": [reg_src("green_slime_death.ogg")],

        "mob.squid.say": [reg_src("mobs_mc_squid_flop.1.ogg"), reg_src("mobs_mc_squid_flop.2.ogg")],
        "mob.squid.hurt": [reg_src("mobs_mc_squid_hurt.1.ogg"), reg_src("mobs_mc_squid_hurt.2.ogg")],
        "mob.squid.death": [reg_src("mobs_mc_squid_death.1.ogg")],

        "mob.bat.say": [reg_src("mobs_mc_bat_idle.ogg")],
        "mob.bat.hurt": [reg_src("mobs_mc_bat_hurt.1.ogg"), reg_src("mobs_mc_bat_hurt.2.ogg"), reg_src("mobs_mc_bat_hurt.3.ogg")],
        "mob.bat.death": [reg_src("mobs_mc_bat_death.ogg")],

        "mob.ghast.say": [reg_src("mobs_mc_ghast_shot.1.ogg"), reg_src("mobs_mc_ghast_shot.2.ogg")],
        "mob.ghast.hurt": [reg_src("mobs_mc_ghast_hurt.1.ogg"), reg_src("mobs_mc_ghast_hurt.2.ogg")],
        "mob.ghast.death": [reg_src("mobs_mc_ghast_dying.ogg")],

        "mob.blaze.say": [reg_src("mobs_mc_blaze_breath.ogg")],
        "mob.blaze.hurt": [reg_src("mobs_mc_blaze_hurt.ogg"), reg_src("mobs_mc_blaze_hurt.ogg", clip_id="blaze_hurt_alt", pitch=1.08)],
        "mob.blaze.death": [reg_src("mobs_mc_blaze_died.ogg")],

        "mob.witch.say": [reg_src("vl_witch_laugh.ogg"), reg_src("vl_witch_laugh.2.ogg")],
        "mob.witch.hurt": [reg_src("vl_witch_hit.1.ogg"), reg_src("vl_witch_hit.2.ogg")],
        "mob.witch.death": [reg_src("vl_witch_death.ogg")],

        "mob.iron_golem.say": [reg_src("mobs_mc_iron_golem_random.1.ogg"), reg_src("mobs_mc_iron_golem_random.2.ogg")],
        "mob.iron_golem.hurt": [reg_src("mobs_mc_iron_golem_clank_damage.1.ogg"), reg_src("mobs_mc_iron_golem_clank_damage.2.ogg"), reg_src("mobs_mc_iron_golem_clank_damage.3.ogg")],
        "mob.iron_golem.death": [reg_src("mobs_mc_iron_golem_death.ogg")],
    }
    return clips, wanted


def build_all() -> None:
    download_sources()
    clips, wanted = make_clip_registry()

    # Check completeness against full WANTED specification
    materials = ["stone", "wood", "grass", "gravel", "sand", "snow", "wool", "glass", "metal", "dirt", "leaves"]
    mobs = ["cow", "pig", "sheep", "chicken", "wolf", "cat", "horse", "villager", "zombie", "skeleton", "spider", "creeper", "enderman", "slime", "squid", "bat", "ghast", "blaze", "witch", "iron_golem"]
    expected_names = (
        [f"{act}.{m}" for m in materials for act in ("step", "dig", "break", "place")]
        + [
            "player.hurt", "player.fall_small", "player.fall_big", "player.eat",
            "player.burp", "player.drink", "player.swim", "player.splash",
            "player.attack", "item.pickup", "item.break", "xp.orb", "xp.levelup",
            "bow.shoot", "bow.hit", "ui.click", "chest.open", "chest.close",
            "door.open", "door.close", "trapdoor.open", "trapdoor.close",
            "gate.open", "gate.close", "lever", "button", "fire.loop",
            "fire.extinguish", "water.loop", "lava.loop", "lava.pop",
            "portal.loop", "explode", "fuse", "anvil.land", "bell", "thunder",
            "rain.loop", "note.harp",
        ]
        + [f"mob.{x}.{act}" for x in mobs for act in ("say", "hurt", "death")]
    )
    missing_names = [n for n in expected_names if not wanted.get(n)]
    print(f"Wanted names missing (nothing found): {missing_names}")

    # Render each unique clip once
    rendered: dict[str, np.ndarray] = {}
    for cid, cdef in clips.items():
        pcm = cdef.build()
        is_loop = cid.endswith("_loop")
        max_s = MAX_LOOP_SAMPLES if is_loop else MAX_SINGLE_SAMPLES
        assert len(pcm) <= max_s, f"{cid} exceeded max samples: {len(pcm)} > {max_s}"
        assert len(pcm) % GRID == 0, f"{cid} not GRID aligned: {len(pcm)}"
        if is_loop:
            edge_diff = abs(float(pcm[0]) - float(pcm[-1]))
            assert edge_diff < 0.05, f"Loop {cid} seam discontinuity: {edge_diff}"
        rendered[cid] = pcm

    # Remove stale sheet_*.ogg files before packing
    for old in ROOT.glob("sheet_*.ogg"):
        old.unlink()

    # Pack clips into sheets (<= 5 min and <= 15 MB each, 0.25 s silence padding)
    max_sheet_samples = int(MAX_SHEET_SEC * SR)
    sheets: list[list[tuple[str, int, int]]] = []  # [(cid, start_samp, end_samp)]
    sheet_pcms: list[np.ndarray] = []

    cur_items: list[tuple[str, int, int]] = []
    cur_pos = GAP_SAMPLES  # leading 0.25 s silence so first clip also has silent left margin
    for cid, pcm in rendered.items():
        end_pos = cur_pos + len(pcm)
        if end_pos + GAP_SAMPLES > max_sheet_samples and cur_items:
            sheets.append(cur_items)
            cur_items = []
            cur_pos = GAP_SAMPLES
            end_pos = cur_pos + len(pcm)
        cur_items.append((cid, cur_pos, end_pos))
        cur_pos = end_pos + GAP_SAMPLES
    if cur_items:
        sheets.append(cur_items)

    # Encode sheets via ffmpeg libvorbis and verify size <= 15 MB and decoded regions
    clip_regions: dict[str, dict] = {}
    for s_idx, items in enumerate(sheets, 1):
        total_len = items[-1][2] + GAP_SAMPLES
        buf = np.zeros(total_len, dtype=np.float32)
        for cid, s0, s1 in items:
            buf[s0:s1] = rendered[cid]

        wav_tmp = ROOT / f"_tmp_sheet_{s_idx}.wav"
        ogg_path = ROOT / f"sheet_{s_idx}.ogg"
        sf.write(wav_tmp, buf, SR, subtype="FLOAT")
        try:
            subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error",
                    "-i", str(wav_tmp),
                    "-ac", "1", "-ar", str(SR),
                    "-c:a", "libvorbis", "-q:a", VORBIS_QUALITY,
                    str(ogg_path),
                ],
                check=True,
            )
        finally:
            if wav_tmp.exists():
                wav_tmp.unlink()

        size_bytes = ogg_path.stat().st_size
        assert size_bytes <= MAX_SHEET_BYTES, f"{ogg_path.name} too large: {size_bytes} bytes"

        # Decode finished Ogg Vorbis sheet and verify every region
        decoded, d_sr = sf.read(ogg_path, dtype="float32", always_2d=True)
        assert d_sr == SR, f"Unexpected decoded sample rate {d_sr}"
        assert decoded.shape[1] == 1, f"Expected mono, got {decoded.shape[1]} channels"
        dec = decoded[:, 0]
        dur_sec = len(dec) / d_sr
        assert dur_sec <= MAX_SHEET_SEC, f"{ogg_path.name} duration {dur_sec:.2f}s > 300s"
        print(f"Encoded {ogg_path.name}: {dur_sec:.3f}s, {size_bytes / 1024:.1f} KB, {len(items)} clips")

        failures = []
        for cid, s0, s1 in items:
            t_from = round(s0 / SR, 3)
            t_to = round(s1 / SR, 3)
            f_idx = int(round(t_from * SR))
            t_idx = int(round(t_to * SR))

            # First 5 ms must have sound
            onset = dec[f_idx : f_idx + int(0.005 * SR)]
            onset_peak = float(np.max(np.abs(onset)))
            onset_rms = float(np.sqrt(np.mean(onset ** 2)))

            # Region inside must not clip
            region = dec[f_idx:t_idx]
            reg_peak = float(np.max(np.abs(region)))

            # Just outside left & right (4 ms .. 30 ms outside) must be silent
            left_out = dec[max(0, f_idx - int(0.030 * SR)) : max(0, f_idx - int(0.004 * SR))]
            right_out = dec[min(len(dec), t_idx + int(0.004 * SR)) : min(len(dec), t_idx + int(0.030 * SR))]
            left_rms = float(np.sqrt(np.mean(left_out ** 2))) if len(left_out) else 0.0
            right_rms = float(np.sqrt(np.mean(right_out ** 2))) if len(right_out) else 0.0

            if onset_peak < 0.020 or onset_rms < 0.004:
                failures.append((cid, "weak_onset", onset_peak, onset_rms))
            if reg_peak >= 0.98:
                failures.append((cid, "clipping", reg_peak))
            if left_rms > 0.005 or right_rms > 0.005:
                failures.append((cid, "noisy_outside", left_rms, right_rms))

            clip_regions[cid] = {"sheet": s_idx, "from": t_from, "to": t_to}

        if failures:
            for fl in failures:
                print("  VERIFY FAIL:", fl)
            raise RuntimeError(f"{len(failures)} verification failures in {ogg_path.name}")
        print(f"  Verified all {len(items)} regions in decoded {ogg_path.name}: onset OK, outside silent, zero clipping.")

    # Write sounds.json
    sounds_json = {name: [clip_regions[cid] for cid in cids] for name, cids in wanted.items()}
    (ROOT / "sounds.json").write_text(json.dumps(sounds_json, indent=2) + "\n", encoding="utf-8")

    # Write CREDITS.md
    write_credits(clips, wanted)
    print(f"Done! Covered {len(sounds_json)}/{len(expected_names)} wanted names across {len(sheets)} sheet(s).")


def write_credits(clips: dict[str, ClipDef], wanted: dict[str, list[str]]) -> None:
    # Map clip_id -> wanted names using it
    clip_users: dict[str, list[str]] = {cid: [] for cid in clips}
    for name, cids in wanted.items():
        for cid in cids:
            clip_users[cid].append(name)

    lines = [
        "# Sound Credits & Licenses",
        "",
        "All audio in `sheet_*.ogg` is mono, 44.1 kHz Ogg Vorbis, silence-trimmed (attack within 5 ms), loudness-normalized without clipping, with single sounds <= 3 s and loops <= 8 s.",
        "",
        "## Downloaded Source Recordings",
        "",
        "| Source File | Author | Licence | Link | Used For | What Was Changed |",
        "|---|---|---|---|---|---|",
    ]

    for src_key, spec in sorted(SOURCES.items()):
        used_clips = [c for c in clips.values() if src_key in c.source_keys]
        if not used_clips:
            continue
        names = sorted({n for c in used_clips for n in clip_users[c.clip_id]})
        mods = sorted({c.modification for c in used_clips})
        lines.append(
            f"| `{spec.local_rel}` | {spec.author} | {spec.license} | {spec.origin_link} | {', '.join(f'`{n}`' for n in names)} | {'; '.join(mods)} |"
        )

    lines.extend([
        "",
        "## Synthesised Sounds (Own Work)",
        "",
        "| Clip ID | Author | Licence | Link | Used For | What Was Changed / Method |",
        "|---|---|---|---|---|---|",
    ])
    for cid, cdef in clips.items():
        if cdef.source_keys:
            continue
        names = sorted(clip_users[cid])
        lines.append(
            f"| `{cid}` | Own work | CC0 | `game/sounds/make.py` | {', '.join(f'`{n}`' for n in names)} | {cdef.modification}, loudness-normalized, mono 44.1 kHz |"
        )

    (ROOT / "CREDITS.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    build_all()
