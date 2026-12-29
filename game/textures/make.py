"""Prepares the block textures.

usage: make.py <minecraft client jar> <Refined Textures zip> <VoxeLibre Conversion_Table.csv> <PixelPerfectionCE zip>

The pictures come from two packs, both CC BY-SA 4.0:
  refined  Refined Textures by awuuwa, after REFI Textures by MysticTempest
  pixel    Pixel Perfection CE by XSSheep and contributors
What neither has is drawn by art/art.py.
Newer blocks a pack does not have get a recoloured version of a matching picture from the same pack.
The Minecraft jar is read only to learn which picture name belongs on which side of a block, and to
leave out pack files that are copies. Where no pack has anything close, only Minecraft's average colour is used.
Writes png/<pack>/*.png, info.json, and faces.json for the bridge.
"""
import tempfile, collections, csv, io, json, os, re, shutil, sys, zipfile
from PIL import Image, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
jar, refined, pixel = zipfile.ZipFile(sys.argv[1]), zipfile.ZipFile(sys.argv[2]), zipfile.ZipFile(sys.argv[4])
root = next(n for n in pixel.namelist() if n.endswith('textures/block/'))
refined_files = {n.split('/')[-1]: n for n in refined.namelist() if n.endswith('.png') and '/textures/' in n}
refined_names = collections.defaultdict(list)  # Minecraft's name -> the names Luanti games use
for row in csv.reader(open(sys.argv[3], encoding='utf-8')):
    if len(row) > 2 and row[0].endswith('/block'): refined_names[row[1][:-4]].append(row[2])
# Names the table does not have.
for name, file in {
    'chest_front': 'default_chest_front', 'chest_side': 'default_chest_side', 'chest_top': 'default_chest_top',
    'oak_leaves': 'default_leaves', 'dark_oak_leaves': 'mcl_core_leaves_big_oak', 'birch_leaves': 'mcl_core_leaves_birch', 'spruce_leaves': 'mcl_core_leaves_spruce', 'acacia_leaves': 'default_acacia_leaves',
    'grass_block_top': 'default_grass', 'grass_block_side': 'default_grass_side', 'short_grass': 'default_grass_3', 'fern': 'default_fern_2', 'kelp': 'default_kelp', 'water_still': 'default_water', 'lava_still': 'default_lava',
    'tinted_glass': 'mcl_amethyst_tinted_glass', 'bamboo_stalk': 'mcl_bamboo_bamboo', 'bamboo_stage0': 'mcl_bamboo_bamboo_shoot', 'scaffolding_side': 'mcl_bamboo_scaffolding_side', 'pink_petals': 'mcl_cherry_blossom_pink_petals',
    'short_dry_grass': 'default_dry_grass_2', 'tall_dry_grass': 'default_dry_grass_4', 'crimson_stem': 'mcl_crimson_crimson_stem', 'warped_stem': 'mcl_crimson_warped_stem', 'moss_block': 'mcl_lush_caves_moss_block',
    **{f'{a}_{b}'.strip('_'): f'mcl_copper_{c}_{d}' for a, c in (('', 'block'), ('exposed', 'exposed'), ('weathered', 'weathered'), ('oxidized', 'oxidized'))
       for b, d in (('copper_bulb', 'bulb_off'), ('copper_bulb_lit', 'bulb_on'), ('copper_grate', 'grate'), ('chiseled_copper', 'chiseled'))},
    **{f'{a}_{b}'.strip('_'): f'mcl_copper_{c}' .replace('__', '_') for a in ('', 'exposed', 'weathered', 'oxidized')
       for b, c in (('copper_door_top', f'door_{a}_top' if a else 'door_top'), ('copper_door_bottom', f'door_{a}_bottom' if a else 'door_bottom'), ('copper_trapdoor', f'trapdoor_{a}' if a else 'trapdoor'))},
}.items(): refined_names[name].insert(0, file + '.png')
A = 'assets/minecraft/'
SIZE = 256

# ---- which picture is on which side ----
models = {}
def model(name):
    name = name.replace('minecraft:', '')
    if name not in models:
        try: m = json.loads(jar.read(A + 'models/' + name + '.json'))
        except KeyError: m = {}
        if 'parent' in m:
            p = model(m['parent'])
            m = {'textures': {**p.get('textures', {}), **m.get('textures', {})}, 'elements': m.get('elements', p.get('elements'))}
        models[name] = m
    return models[name]

def picture(m, ref):
    for _ in range(9):
        if isinstance(ref, dict): ref = ref.get('sprite', '')
        if not ref.startswith('#'): break
        ref = m.get('textures', {}).get(ref[1:], '')
    return ref.replace('minecraft:', '').replace('block/', '')

SIDES = ['east', 'west', 'up', 'down', 'south', 'north']
TURN_X = {'up': 'north', 'north': 'down', 'down': 'south', 'south': 'up'}
TURN_Y = {'north': 'east', 'east': 'south', 'south': 'west', 'west': 'north'}
tinted = set()

def sides(variant, block):
    v = variant[0] if isinstance(variant, list) else variant
    m = model(v['model'])
    best = {}
    for e in m.get('elements') or []:
        a, b = e['from'], e['to']
        for side, face in e.get('faces', {}).items():
            name = picture(m, face['texture'])
            if 'overlay' in name or not name: continue
            axis = {'east': 0, 'west': 0, 'up': 1, 'down': 1, 'south': 2, 'north': 2}[side]
            i, j = [k for k in range(3) if k != axis]
            area = abs((b[i] - a[i]) * (b[j] - a[j]))
            if 'tintindex' in face: tinted.add(name)
            if area > best.get(side, (0, ''))[0]: best[side] = (area, name)
    if not best: return None
    cross = any('rotation' in e and e['rotation'].get('angle') in (45, -45) for e in m['elements']) and not any(s in best for s in ('up', 'down'))
    out = {}
    for side, (_, name) in best.items():
        for _ in range(v.get('x', 0) // 90): side = TURN_X.get(side, side)
        for _ in range(v.get('y', 0) // 90): side = TURN_Y.get(side, side)
        out[side] = name
    if cross: return next(iter(out.values()))
    common = collections.Counter(out.values()).most_common(1)[0][0]
    names = [out.get(s, common) for s in SIDES]
    return names[0] if len(set(names)) == 1 else names

faces = {}
for f in sorted(jar.namelist()):
    if not (f.startswith(A + 'blockstates/') and f.endswith('.json')): continue
    block, state = f.split('/')[-1][:-5], json.loads(jar.read(f))
    if 'variants' in state:
        rows = []
        for when, variant in state['variants'].items():
            s = sides(variant, block)
            if s: rows.append([dict(p.split('=') for p in when.split(',') if p), s])
    else:
        rows = [[{}, s] for s in (sides(p['apply'], block) for p in state['multipart']) if s][:1]
    if not rows: continue
    if all(r[1] == rows[0][1] for r in rows): rows = [[{}, rows[0][1]]]
    else:
        # Leave out properties that make no difference.
        for prop in list(rows[0][0]):
            groups = collections.defaultdict(set)
            for w, s in rows: groups[json.dumps({k: v for k, v in w.items() if k != prop}, sort_keys=True)].add(json.dumps(s))
            if all(len(g) == 1 for g in groups.values()):
                seen = {}
                for w, s in rows: seen[json.dumps({k: v for k, v in w.items() if k != prop}, sort_keys=True)] = s
                rows = [[json.loads(w), s] for w, s in seen.items()]
    faces[block] = rows
faces['water'], faces['lava'] = [[{}, 'water_still']], [[{}, 'lava_still']]
# The game draws chests in a way of their own; the refined pack has plain pictures for them.
for chest in ('chest', 'trapped_chest'):
    faces[chest] = [[{'facing': f}, ['chest_front' if s == f else 'chest_top' if s in ('up', 'down') else 'chest_side' for s in SIDES]] for f in ('north', 'south', 'west', 'east')]
DYES = {'white': 'e9ecec', 'orange': 'f07613', 'magenta': 'bd44b3', 'light_blue': '3aafd9', 'yellow': 'f8c627', 'lime': '70b919', 'pink': 'ed8dac', 'gray': '3e4447',
        'light_gray': '8e8e86', 'cyan': '158991', 'purple': '792aac', 'blue': '35399d', 'brown': '724728', 'green': '546d1b', 'red': 'a12722', 'black': '1b1b1f'}
TIMBER = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'crimson', 'warped', 'cherry', 'mangrove', 'bamboo', 'pale_oak', 'poplar']
def one(name, s): faces[name] = [[{}, s]]
TURNS = {'north': 0, 'east': 90, 'south': 180, 'west': 270}
for c in DYES:
    one(c + '_shulker_box', c + '_shulker_box'); one(c + '_banner', c + '_wool'); one(c + '_wall_banner', c + '_wool')
    rows = []
    for part in ('head', 'foot'):
        for f, turn in TURNS.items():
            end = {s: f'{c}_bed_side' for s in SIDES}
            end.update(up=f'{c}_bed_{part}_{turn}', down='bed_down')
            rows.append([{'facing': f, 'part': part}, [end[s] for s in SIDES]])
    faces[c + '_bed'] = rows
faces['straw_bed'] = [[{}, 'hay_block_side']]
one('shulker_box', 'purple_shulker_box')
one('heavy_core', 'netherite_block')
for w in TIMBER:
    for kind in ('sign', 'wall_sign', 'hanging_sign', 'wall_hanging_sign'): one(f'{w}_{kind}', f'{w}_planks')
    faces[f'{w}_shelf'] = [[{'facing': f}, [f'{w}_shelf' if s == f else f'{w}_planks' for s in SIDES]] for f in ('north', 'south', 'west', 'east')]
for skull, who in {'skeleton_skull': 'skeleton', 'wither_skeleton_skull': 'wither_skeleton', 'zombie_head': 'zombie', 'creeper_head': 'creeper', 'piglin_head': 'piglin', 'player_head': 'player', 'dragon_head': 'dragon'}.items():
    names = lambda f: [f'{who}_skull_{"front" if s == f else "top" if s == "up" else "side"}' for s in SIDES]
    faces[skull] = [[{'rotation': str(r)}, names(['north', 'east', 'south', 'west'][(r + 2) // 4 % 4])] for r in range(16)]
    faces[skull.replace('_skull', '_wall_skull').replace('_head', '_wall_head')] = [[{'facing': f}, names(f)] for f in TURNS]
for chest in ['ender_chest'] + [w + a + 'copper_chest' for w in ('', 'waxed_') for a in ('', 'exposed_', 'weathered_', 'oxidized_')]:
    look = chest.replace('waxed_', '')
    faces[chest] = [[{'facing': f}, [f'{look}_front' if s == f else f'{look}_top' if s in ('up', 'down') else f'{look}_side' for s in SIDES]] for f in TURNS]
    if chest != 'ender_chest': one(chest.replace('chest', 'golem_statue'), look.replace('chest', 'block') if look != 'copper_chest' else 'copper_block')
for name, s in {'conduit': 'conduit', 'decorated_pot': 'terracotta', 'end_portal': 'black_concrete', 'end_gateway': 'black_concrete', 'structure_void': 'light_blue_stained_glass', 'dried_ghast': 'white_terracotta'}.items(): one(name, s)
faces['redstone_wire'] = [[{}, 'redstone_dust_dot']]

# ---- pictures ----
def load(z, name):
    try: im = Image.open(io.BytesIO(z.read(name))).convert('RGBA')
    except KeyError: return None
    w, h = im.size
    return im.crop((0, 0, w, w)) if h > w else im  # first picture of an animation

OLD = {'short_grass': 'grass', 'dirt_path_top': 'grass_path_top', 'dirt_path_side': 'grass_path_side'}
NEW = {v: k for k, v in OLD.items()}
PACK = 'refined'
told = set()
def from_pack(name):
    im = None
    if PACK == 'pixel': im = load(pixel, root + OLD.get(name, name) + '.png')
    else:
        for file in refined_names[name] + refined_names[NEW.get(name, name)] + refined_names[OLD.get(name, name)]:
            if not im and file in refined_files: im = load(refined, refined_files[file])
    if not im or im.width != im.height or im.width > 32: return None
    theirs = load(jar, A + 'textures/block/' + name + '.png')
    if theirs and theirs.size == im.size and len(im.getcolors(9999)) > 2:
        both = [p for p in zip(im.getdata(), theirs.getdata()) if p[0][3] or p[1][3]]
        if sum(x == y for x, y in both) > 0.6 * len(both):
            if name not in told: told.add(name); print(PACK, 'copy, left out:', name)
            return None
    return im

def rgb(h): return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
def lum(p): return 0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2]
def clamp(v): return max(0, min(255, round(v)))

def recolour(im, target, strength=1.0):
    """Keeps the light and dark of a picture and gives it another colour."""
    seen = [lum(p) for p in im.getdata() if p[3] > 20]
    if not seen: return im
    mean = sum(seen) / len(seen); t = rgb(target)
    out = Image.new('RGBA', im.size)
    out.putdata([tuple(clamp(c * (1 + (lum(p) / mean - 1) * strength)) for c in t) + (p[3],) for p in im.getdata()])
    return out

WOODS = {'cherry': 'e2b2ac', 'mangrove': '773636', 'bamboo': 'c1ad50', 'pale_oak': 'e4dad8', 'poplar': 'c9b48a'}
BARKS = {'cherry': '36202c', 'mangrove': '54442a', 'pale_oak': '584f4d', 'poplar': '8c8773', 'bamboo': '7f903a'}
LEAVES = {'cherry_leaves': 'e5acc2', 'azalea_leaves': '5a722c', 'flowering_azalea_leaves': '7a7a52', 'pale_oak_leaves': '757a73',
          'mangrove_leaves': '6f9a2f', 'orange_poplar_leaves': 'c9772c', 'red_poplar_leaves': 'a83e2c', 'yellow_poplar_leaves': 'd3b13a'}
STONES = {'deepslate': '505053', 'tuff': '6c6d66', 'mud': '3c393d', 'packed_mud': '8e6b50', 'resin': 'd9621b', 'cinnabar': '9c3b34', 'sulfur': 'd8c95a'}
COPPER = {'': 'c06c50', 'exposed_': 'a17d67', 'weathered_': '6c996e', 'oxidized_': '52a384'}
PLAIN = {  # picture: (made from, colour)
    'calcite': ('diorite', 'dfe0dc'), 'dripstone_block': ('stone', '866b5c'), 'smooth_basalt': ('stone', '48484e'), 'moss_block': ('dirt', '596d2d'),
    'pale_moss_block': ('dirt', '6b7069'), 'pale_moss_carpet': ('dirt', '6b7069'), 'rooted_dirt': ('dirt', '90674c'), 'mud': ('clay', '3c393d'), 'packed_mud': ('clay', '8e6b50'),
    'mud_bricks': ('stone_bricks', '89674f'), 'amethyst_block': ('purpur_block', '8561bf'), 'budding_amethyst': ('purpur_block', '8460ba'),
    'raw_iron_block': ('cobblestone', 'a6876b'), 'raw_copper_block': ('cobblestone', '9a694f'), 'raw_gold_block': ('cobblestone', 'dda92e'),
    'powder_snow': ('snow', 'f8fdfd'), 'sculk': ('soul_soil', '0c1d24'), 'tinted_glass': ('gray_stained_glass', '2c262d'),
    'suspicious_sand_0': ('sand', 'd9cb9a'), 'suspicious_gravel_0': ('gravel', '817d7a'), 'resin_block': ('honey_block_top', 'd9621b'),
    'mangrove_roots_side': ('oak_log', '4a3b26'), 'mangrove_roots_top': ('oak_log_top', '4a3b26'), 'muddy_mangrove_roots_side': ('oak_log', '443a30'),
    'muddy_mangrove_roots_top': ('oak_log_top', '463b2d'), 'ochre_froglight_side': ('sea_lantern', 'f5e9b5'), 'ochre_froglight_top': ('sea_lantern', 'faf5ce'),
    'verdant_froglight_side': ('sea_lantern', 'd3ebd0'), 'verdant_froglight_top': ('sea_lantern', 'e5f4e4'), 'pearlescent_froglight_side': ('sea_lantern', 'ebe0e4'),
    'pearlescent_froglight_top': ('sea_lantern', 'f5f0ef'), 'bamboo_block': ('birch_log', '7f903a'), 'bamboo_block_top': ('birch_log_top', '8b8e3e'),
    'stripped_bamboo_block': ('stripped_birch_log', 'c1ad50'), 'stripped_bamboo_block_top': ('stripped_birch_log_top', 'b29f46'), 'bamboo_mosaic': ('jungle_planks', 'beaa4e'),
    'copper_grate': ('iron_trapdoor', 'c06c50'), 'chiseled_bookshelf_empty': ('bookshelf', '6b5434'), 'chiseled_bookshelf_occupied': ('bookshelf', '8a6a42'),
    'chiseled_bookshelf_side': ('oak_planks', 'b1905a'), 'chiseled_bookshelf_top': ('oak_planks', 'b1905a'), 'bush': ('fern', '91bd59'), 'firefly_bush': ('fern', '7da050'),
    'short_dry_grass': ('grass', 'c5a56f'), 'tall_dry_grass': ('tall_grass_top', 'c5a56f'), 'golden_dandelion': ('dandelion', 'f2c83a'), 'red_shrub': ('fern', 'a8453a'),
    'torchflower': ('orange_tulip', 'e08a3a'), 'pink_petals': ('grass', 'f0a8cb'), 'wildflowers': ('grass', 'e9d86a'), 'leaf_litter': ('brown_mushroom_block', '9a6a42'),
    'glow_lichen': ('vine', '70837a'), 'iron_chain': ('chain', '3b4150'), 'lightning_rod': ('chain', 'c06c50'), 'azalea_top': ('oak_leaves', '667d30'), 'azalea_side': ('oak_leaves', '5e752d'),
    'flowering_azalea_top': ('oak_leaves', '867a52'), 'flowering_azalea_side': ('oak_leaves', '76744a'), 'hanging_roots': ('vine', 'a17356'), 'cactus_flower': ('pink_tulip', 'dd6f94'),
    'cave_vines': ('vine', '5b6d29'), 'cave_vines_plant': ('vine', '5b6d29'), 'cave_vines_lit': ('vine', '93832f'), 'cave_vines_plant_lit': ('vine', '93832f'),
    'closed_eyeblossom': ('azure_bluet', '6e6865'), 'open_eyeblossom': ('azure_bluet', 'a87a5e'), 'amethyst_cluster': ('grass', 'a37fd8'), 'large_amethyst_bud': ('grass', '9e7cd2'),
    'medium_amethyst_bud': ('grass', '9a78cc'), 'small_amethyst_bud': ('grass', '9876c8'), 'pointed_dripstone_up_tip': ('grass', '866b5c'), 'pointed_dripstone_down_tip': ('vine', '866b5c'),
    'purpur_pillar_side': ('purpur_pillar', 'ab7eab'), 'quartz_pillar_side': ('quartz_pillar', 'ebe6df'), 'reinforced_deepslate_side': ('chiseled_stone_bricks', '66706a'),
    'reinforced_deepslate_top': ('chiseled_stone_bricks', '505352'), 'reinforced_deepslate_bottom': ('stone_bricks', '505352'), 'chiseled_copper': ('chiseled_quartz_block', 'b8654a'),
}
SHAPES = [(r'^chiseled_X_bricks_top$|^chiseled_X_top$|^X_top$', 'smooth_stone'), (r'^cobbled_X$', 'cobblestone'), (r'^(cracked_)?X_(bricks|tiles)$', 'stone_bricks'),
          (r'^chiseled_X(_bricks)?$', 'chiseled_stone_bricks'), (r'^polished_X$', 'polished_andesite'), (r'^X$', 'stone'), (r'^potent_X$', 'cobblestone')]

def ore(name):
    kind = name.replace('deepslate_', '').replace('_ore', '')
    stone, base = from_pack('stone'), from_pack('iron_ore' if kind == 'copper' else kind + '_ore')
    if not base or base.size != stone.size: return None
    ground = from_pack('stone') if not name.startswith('deepslate') else recolour(from_pack('stone'), STONES['deepslate'])
    out = ground.copy()
    average = [sum(p[i] for p in stone.getdata()) / 256 for i in range(3)]
    for y in range(base.height):
        for x in range(base.width):
            p = base.getpixel((x, y))
            if sum(abs(p[i] - average[i]) for i in range(3)) > 75 and max(p[:3]) - min(p[:3]) > 14 or kind == 'coal' and lum(p) < 70:
                if kind == 'copper': p = ((224, 125, 90, 255) if (x + y) % 3 else (92, 160, 128, 255))
                out.putpixel((x, y), p)
    return out

def derive(name):
    try: return derived(name)
    except AttributeError: return None  # the pack lacks the picture it would be made from

def derived(name):
    if name in PLAIN: src, colour = PLAIN[name]; im = from_pack(src); return im and recolour(im, colour)
    if name in LEAVES: return recolour(from_pack('oak_leaves'), LEAVES[name])
    if name.endswith('_ore'): return ore(name)
    m = re.match(r'(stripped_)?(cherry|mangrove|bamboo|pale_oak|poplar)_(.+)$', name)
    if m:
        s, wood, rest = m.groups(); im = from_pack((s or '') + 'birch_' + rest) or from_pack('oak_' + rest)
        if rest == 'sapling': return im and recolour(im, LEAVES.get(wood + '_leaves', '7f9a4a'))
        return im and recolour(im, BARKS[wood] if rest == 'log' and not s else WOODS[wood])
    m = re.match(r'(exposed_|weathered_|oxidized_)?(.*copper.*|lightning_rod)$', name)
    if m:
        age, rest = m.group(1) or '', m.group(2)
        src = {'copper_block': 'stone', 'copper': 'stone', 'cut_copper': 'stone_bricks', 'chiseled_copper': 'chiseled_quartz_block', 'copper_grate': 'iron_trapdoor', 'copper_trapdoor': 'iron_trapdoor',
               'copper_door_top': 'iron_door_top', 'copper_door_bottom': 'iron_door_bottom', 'copper_bars': 'iron_bars', 'copper_chain': 'chain', 'copper_bulb': 'redstone_lamp', 'copper_bulb_lit': 'redstone_lamp_on',
               'copper_lantern': 'lantern', 'copper_torch': 'torch', 'lightning_rod': 'chain'}.get(rest)
        im = src and from_pack(src)
        return im and recolour(im, COPPER[age], 0.45 if src == 'stone' else 1)
    for kind, colour in STONES.items():
        for pattern, src in SHAPES:
            if re.match(pattern.replace('X', kind), name): return recolour(from_pack(src), colour)
    return None

GRASS, FOLIAGE = '6a9f3f', '4a7a25'
# Colours of the refined pack that are far from what the block should be.
FIX = {'tuff': '6c6d66', 'moss_block': '596d2d', 'pale_moss_block': '6b7069', 'raw_copper_block': '9a694f', 'mud_bricks': '89674f', 'oak_leaves': '4a7a25', 'dark_oak_leaves': '3f6a20', 'jungle_leaves': '43801c',
       'acacia_leaves': '5a7a28', 'mangrove_leaves': '5d7f2c', 'vine': '4a7a25', 'amethyst_block': '8561bf', 'water_still': '3f66d8', 'bamboo_planks': 'c1ad50', 'bamboo_mosaic': 'beaa4e', 'bamboo_trapdoor': 'c1ad50',
       'bamboo_door_top': 'c1ad50', 'bamboo_door_bottom': 'c1ad50', 'bamboo_block': '7f903a', 'stripped_bamboo_block': 'c1ad50', 'cherry_log': '36202c'}
def mend(name, im):
    if name in FIX: return recolour(im, FIX[name], 0.8)
    m = re.match(r'(exposed_|weathered_|oxidized_)?(copper_block|copper|cut_copper|chiseled_copper|copper_grate|copper_door_.*|copper_trapdoor)$', name)
    if m: return recolour(im, COPPER[m.group(1) or ''])
    if name.endswith('_ore'):
        stone = from_pack('stone')
        if name.startswith('deepslate'): stone = recolour(stone, STONES['deepslate'])
        im = Image.alpha_composite(stone.resize(im.size), im)
        if 'lapis' in name: im.putdata([(clamp(p[0] * 0.3), clamp(p[1] * 0.75), clamp(p[2] * 0.95), 255) if p[2] > p[1] + 25 else p for p in im.getdata()])
        if 'copper' in name: im.putdata([(clamp(p[0] * 1.35), clamp(p[1] * 0.95), clamp(p[2] * 2.6), 255) if p[0] > p[2] + 40 else p for p in im.getdata()])
    return im

def tint(name, im):
    if PACK == 'refined' and name in had: im = mend(name, im)
    """The pack leaves plants grey where Minecraft would colour them by biome. They get the plains colour."""
    if name == 'birch_leaves': return recolour(im, '5f7f45')
    if name == 'spruce_leaves': return recolour(im, '3c5f3c')
    if name.startswith('redstone_dust'): return recolour(im, 'b80a0a')
    if PACK == 'refined' and name in ('grass_block_top', 'short_grass', 'fern'): return recolour(im, GRASS)
    if name in tinted and name in had and name != 'water_still':
        seen = [p for p in im.getdata() if p[3] > 20]
        mean = [sum(p[i] for p in seen) / len(seen) for i in range(3)] if seen else [0, 0, 0]
        if max(mean) - min(mean) < 45 and mean[1] <= mean[0] + 6:
            return recolour(im, FOLIAGE if 'leaves' in name or name == 'vine' else GRASS)
    return im

ENTITY = root.replace('/block/', '/entity/')
def entity(file):
    try: return Image.open(io.BytesIO(pixel.read(ENTITY + file + '.png'))).convert('RGBA')
    except KeyError: return None

def special(name):
    """Pictures of blocks that Minecraft draws as creatures: beds, skulls and chests."""
    m = re.match(r'(.+)_bed_(head|foot|side)(?:_(\d+))?$', name)
    if m:
        bed = entity('bed/' + m[1])
        if not bed: return None
        k = bed.width // 64
        if m[2] == 'side':
            out = Image.new('RGBA', (16 * k, 16 * k), (74, 52, 34, 255))
            out.paste(bed.crop((0, 28 * k, 6 * k, 44 * k)).rotate(90, expand=True), (0, 7 * k)); return out
        y = 6 if m[2] == 'head' else 28
        return bed.crop((6 * k, y * k, 22 * k, (y + 16) * k)).rotate(-int(m[3]))
    if name == 'bed_down': return from_pack('oak_planks')
    m = re.match(r'(.+)_skull_(front|side|top)$', name)
    if m:
        files = {'skeleton': 'skeleton/skeleton', 'wither_skeleton': 'skeleton/wither_skeleton', 'zombie': 'zombie/zombie', 'creeper': 'creeper/creeper', 'piglin': 'piglin/piglin', 'player': 'zombie/villager', 'dragon': 'skeleton/wither_skeleton'}
        skin = entity(files[m[1]]) or entity('zombie/zombie'); k = skin.width // 64
        x, y = {'front': (8, 8), 'side': (0, 8), 'top': (8, 0)}[m[2]]
        face = skin.crop((x * k, y * k, (x + 8) * k, (y + 8) * k))
        if m[1] == 'player': face = recolour(face, 'c08a68', 0.8)
        if m[1] == 'dragon': face = recolour(face, '241f2a')
        out = Image.new('RGBA', (16 * k, 16 * k), face.resize((1, 1)).getpixel((0, 0))[:3] + (255,))
        out.paste(face, (4 * k, 4 * k if m[2] == 'top' else 8 * k)); return out
    m = re.match(r'(ender|(?:exposed_|weathered_|oxidized_)?copper)_chest_(front|side|top)$', name)
    if m:
        im = from_pack('chest_' + m[2]) or PICTURES.get(('refined', 'chest_' + m[2]))
        return im and recolour(im, '20383a' if m[1] == 'ender' else COPPER[m[1].replace('copper', '')])
    m = re.match(r'(.*?)_?(candle)(_lit)?$', name)
    if m: return recolour(from_pack('white_wool'), DYES.get(m[1], 'e8caa0'), 0.6)
    m = re.match(r'(.+)_shulker_box$', name)
    if m: return recolour(from_pack('white_concrete_powder') or from_pack('white_wool'), DYES[m[1]])
    return None

def mean_of(folder, name):
    """Only the average colour and how much is see-through are taken from Minecraft's picture."""
    theirs = load(jar, A + folder + name + '.png')
    if not theirs: return None
    seen = [p for p in theirs.getdata() if p[3] > 60]
    if not seen: return None
    return ''.join('%02x' % round(sum(p[i] for p in seen) / len(seen)) for i in range(3)), len(seen) / (theirs.width * theirs.height)

def rough(name):
    """The last resort: a picture of our packs that is about right, in the right colour."""
    known = mean_of('textures/block/', name)
    if not known: return None
    colour, full = known
    for pattern, src in ((r'crafter|heavy|vault|trial|test_|calibrated', 'furnace_side'), (r'jigsaw|structure', 'purpur_block'), (r'creaking|pitcher_crop_(bottom|side)', 'oak_log'),
                         (r'dripleaf|lily', 'oak_leaves'), (r'mushroom', 'red_mushroom'), (r'pitcher|spore|torchflower|crop|sapling', 'orange_tulip'), (r'frogspawn|honey|slime', 'slime_block'), (r'sculk|hanging|vein|moss', 'vine')):
        if re.search(pattern, name) and from_pack(src): return recolour(from_pack(src), colour)
    src = from_pack('stone' if full > 0.9 else 'fern') or from_pack('vine')
    return src and recolour(src, colour)

def drawn(name):
    """Small things neither pack has, drawn here. Only the colour comes from Minecraft's picture."""
    known = mean_of('textures/block/', name)
    if not known: return None
    c = tuple(int(known[0][i:i + 2], 16) for i in (0, 2, 4))
    shade = lambda f: tuple(max(0, min(255, int(v * f))) for v in c) + (255,)
    im = Image.new('RGBA', (16, 16))
    m = re.match(r'(pointed_dripstone|sulfur_spike)_(up|down)_(tip_merge|tip|frustum|middle|base)$', name)
    if m:
        top, bottom = {'tip_merge': (3, 6), 'tip': (1, 6), 'frustum': (6, 9), 'middle': (8, 10), 'base': (10, 14)}[m[3]]
        for y in range(16):
            half = (top + (bottom - top) * y / 15) / 2
            for x in range(16):
                d = (x + 0.5 - 8) / half
                if abs(d) <= 1: im.putpixel((x, y), shade(1.12 - 0.42 * max(d, -0.2) - (0.12 if (x * 5 + y * 3) % 7 == 0 else 0)))
        return im if m[2] == 'up' else im.transpose(Image.FLIP_TOP_BOTTOM)
    if name == 'lily_pad':
        for y in range(16):
            for x in range(16):
                dx, dy = x - 7.5, y - 7.5
                far = (dx * dx + dy * dy) ** 0.5
                if far < 7.4 and not (dy < -1 and abs(dx) < -dy * 0.35): im.putpixel((x, y), (30, 84, 28, 255) if far > 6.2 else (58, 128, 44, 255) if abs(dx) < 0.6 or abs(dy) < 0.6 or abs(abs(dx) - abs(dy)) < 0.6 else (44, 106, 36, 255))
        return im
    if name == 'frogspawn':
        for cx, cy in ((3, 4), (8, 3), (12, 6), (5, 9), (10, 10), (3, 13), (13, 13), (8, 14)):
            for y in range(-2, 3):
                for x in range(-2, 3):
                    if x * x + y * y < 6 and 0 <= cx + x < 16 and 0 <= cy + y < 16: im.putpixel((cx + x, cy + y), (38, 34, 44, 255) if x * x + y * y < 2 else (150, 160, 176, 255))
        return im
    if name == 'tripwire':
        for x in range(16): im.putpixel((x, 8), (205, 205, 200, 255) if x % 4 else (150, 150, 146, 255))
        return im
    if re.match(r'sniffer_egg|conduit$|sculk_(sensor|shrieker)_side', name): return recolour(from_pack('stone'), known[0])
    if name in ('bamboo_fence', 'bamboo_fence_gate'): return recolour(from_pack('bamboo_planks') or from_pack('oak_planks'), 'c1ad50')
    if re.match(r'(potted_)?(flowering_)?azalea_(plant|bush_plant|bush_top)', name): return recolour(from_pack('oak_sapling'), known[0])
    if re.search(r'vein|lichen|clump|vines|hanging', name): return recolour(from_pack('vine') if PACK == 'pixel' else borrowed('vine'), known[0])
    return None

PICTURES = {}
# Pictures of the main pack that are something else than their name says.
WRONG = {'vine'} | {f'destroy_stage_{i}' for i in range(10)}
def own_art(name, kind='block'):
    """Our own drawings, made by art/art.py for what no pack has."""
    path = os.path.join(HERE, 'art', kind, name + '.png')
    return Image.open(path).convert('RGBA') if os.path.exists(path) else None
def borrowed(name):
    """The other pack's own drawing. Better than something put together."""
    global PACK
    mine, PACK = PACK, 'pixel' if PACK == 'refined' else 'refined'
    try: return from_pack(name)
    finally: PACK = mine
for part in ('refined', 'pixel', 'mob', 'ui', 'icons'): shutil.rmtree(os.path.join(HERE, 'png', part), ignore_errors=True)
ORIGIN = {}  # how each picture came about, for looking them over
wanted, info = set(), {}
wanted.update(f'destroy_stage_{i}' for i in range(10))
for rows in faces.values():
    for _, s in rows: wanted.update([s] if isinstance(s, str) else s)
for PACK in ('refined', 'pixel'):
    out, had, missing, mine = os.path.join(HERE, 'png', PACK), set(), [], {}
    os.makedirs(out)
    for name in sorted(wanted):
        im = None if PACK == 'refined' and name in WRONG else from_pack(name)
        ORIGIN[PACK, name] = 'pack'
        if im: had.add(name)
        else:
            for how, get in (('own', own_art), ('special', special), ('drawn', drawn if name in ('lily_pad',) else lambda n: None), ('derived', derive), ('borrowed', borrowed), ('drawn', drawn), ('rough', rough)):
                im = get(name)
                if im: ORIGIN[PACK, name] = how; break
        if not im: missing.append(name); continue
        if name == 'grass_block_side':
            over, dirt = from_pack('grass_block_side_overlay'), from_pack('dirt')
            if over and PACK == 'pixel': im = Image.alpha_composite(im, recolour(over, GRASS))
            im = Image.alpha_composite(dirt, im)
            green = Image.new('RGBA', im.size)
            green.putdata([p if p[1] > p[0] + 4 else (0, 0, 0, 0) for p in im.getdata()])
            im = Image.alpha_composite(im, recolour(green, GRASS))
        im = tint(name, im)
        clear = sum(p[3] < 200 for p in im.getdata()) > im.width * im.height * 0.03
        if 'leaves' in name or (clear and re.search(r'azalea_(top|side)$', name)):  # leaves are drawn solid
            dark = [p for p in im.getdata() if p[3] > 200]; m = [sum(p[i] for p in dark) / len(dark) * 0.45 for i in range(3)]
            im = Image.alpha_composite(Image.new('RGBA', im.size, tuple(map(int, m)) + (255,)), im); clear = False
        if name == 'water_still': im.putalpha(255); clear = False
        solid = [p for p in im.getdata() if p[3] > 128] or [(128, 128, 128, 255)]
        average = ''.join('%02x' % round(sum(p[i] for p in solid) / len(solid)) for i in range(3))
        PICTURES[PACK, name] = im
        mine[name] = {'c': average, **({'a': 1} if clear else {})}
        im.resize((SIZE, SIZE), Image.NEAREST).save(os.path.join(out, name + '.png'), optimize=True)
    info[PACK] = mine
    print(PACK, len(mine), 'pictures,', len(had), 'straight from the pack;', len(missing), 'without', *missing)
# ---- creatures ----
MOBS = {'cow': 'cow/cow', 'mooshroom': 'cow/red_mooshroom', 'pig': 'pig/pig', 'sheep': 'sheep/sheep', 'sheep_fur': 'sheep/sheep_fur', 'chicken': 'chicken', 'wolf': 'wolf/wolf', 'cat': 'cat/tabby', 'ocelot': 'cat/ocelot',
        'horse': 'horse/horse_brown', 'donkey': 'horse/donkey', 'villager': 'villager/villager', 'wandering_trader': 'wandering_trader', 'zombie': 'zombie/zombie', 'husk': 'zombie/husk', 'drowned': 'zombie/drowned',
        'skeleton': 'skeleton/skeleton', 'stray': 'skeleton/stray', 'wither_skeleton': 'skeleton/wither_skeleton', 'creeper': 'creeper/creeper', 'spider': 'spider/spider', 'cave_spider': 'spider/cave_spider',
        'enderman': 'enderman/enderman', 'slime': 'slime/slime', 'iron_golem': 'iron_golem/iron_golem', 'squid': 'squid'}
os.makedirs(os.path.join(HERE, 'png', 'mob'))
info['mob'] = {}
for name, file in MOBS.items():
    hit = next((n for n in (ENTITY + file + '.png', ENTITY + file.split('/')[-1] + '.png', ENTITY + file + '/' + file + '.png') if n in pixel.namelist()), None)
    if not hit: print('no creature picture:', name); continue
    im = Image.open(io.BytesIO(pixel.read(hit))).convert('RGBA')
    solid = [p for p in im.getdata() if p[3] > 128]
    info['mob'][name] = {'c': ''.join('%02x' % round(sum(p[i] for p in solid) / len(solid)) for i in range(3))}
    im.resize((im.width * 8, im.height * 8), Image.NEAREST).save(os.path.join(HERE, 'png', 'mob', name + '.png'), optimize=True)
# ---- the interface ----
os.makedirs(os.path.join(HERE, 'png', 'ui'))
info['ui'] = {}
def save_ui(name, im):
    info['ui'][name] = {'c': 'ffffff'}
    im.save(os.path.join(HERE, 'png', 'ui', name + '.png'), optimize=True)
for file in ('icons', 'widgets', 'container/inventory', 'container/generic_54', 'container/crafting_table', 'container/furnace', 'container/anvil', 'container/hopper', 'container/dispenser',
             'container/brewing_stand', 'container/grindstone', 'container/stonecutter', 'container/enchanting_table', 'container/shulker_box'):
    im = Image.open(io.BytesIO(pixel.read(root.replace('/block/', '/gui/') + file + '.png'))).convert('RGBA')
    save_ui(file.split('/')[-1], im.crop((0, 0, 256, 256)).resize((1024, 1024), Image.NEAREST))
for name, edge, middle, spots in (('sun', (255, 214, 92), (255, 246, 196), ()), ('moon', (150, 160, 184), (214, 221, 236), ((3, 2), (4, 5), (2, 4), (5, 3)))):
    im = Image.new('RGBA', (16, 16))  # square, our own drawing
    for y in range(8):
        for x in range(8): im.putpixel((x + 4, y + 4), (edge if x in (0, 7) or y in (0, 7) or (x, y) in spots else middle) + (255,))
    save_ui(name, im.resize((256, 256), Image.NEAREST))

# ---- items ----
import numpy as np
CELL, ACROSS = 64, 16
item_root = root.replace('/block/', '/item/')
item_names = collections.defaultdict(list)
for row in csv.reader(open(sys.argv[3], encoding='utf-8')):
    if len(row) > 2 and row[0].endswith('/item'): item_names[row[1][:-4]].append(row[2])
def item_from(pack, name):
    ims = [load(pixel, item_root + name + '.png')] if pack == 'pixel' else [load(refined, refined_files[f]) for f in item_names[name] if f in refined_files]
    im = next((i for i in ims if i and i.width == i.height and i.width <= 32), None)
    theirs = im and load(jar, A + 'textures/item/' + name + '.png')
    if theirs and theirs.size == im.size and len(im.getcolors(9999)) > 2:
        both = [p for p in zip(im.getdata(), theirs.getdata()) if p[0][3] or p[1][3]]
        if both and sum(x == y for x, y in both) > 0.6 * len(both): return None
    return im
LIKE = [(r'(.+)_spawn_egg', 'egg'), (r'.*_pottery_sherd', 'brick'), (r'.*_smithing_template', 'paper'), (r'.*_banner_pattern', 'flower_banner_pattern'), (r'.*bundle.*', 'rabbit_hide'), (r'.*_harness', 'saddle'),
        (r'.*_cushion', 'leather'), (r'.*_sign', 'oak_sign'), (r'.*_(chest_)?(boat|raft)', 'oak_boat'), (r'copper_(axe|boots|chestplate|helmet|hoe|leggings|pickaxe|shovel|sword|nugget|horse_armor)', r'iron_\1'),
        (r'(netherite|copper|diamond|golden|iron)_(nautilus|horse)_armor', 'iron_horse_armor'), (r'.*_spear.*', 'trident'), (r'.*_map', 'filled_map'), (r'.*_door', 'oak_door'), (r'.*chain', 'chain'), (r'.*lantern', 'lantern'),
        (r'music_disc_.*|disc_fragment.*', 'music_disc_cat'), (r'.*_bucket', 'water_bucket'), (r'.*_egg', 'egg'), (r'mace', 'iron_shovel'), (r'wolf_armor.*|leather_horse.*', 'leather_horse_armor'), (r'.*trial_key', 'tripwire_hook'),
        (r'ominous_bottle', 'experience_bottle'), (r'.*_scute', 'scute'), (r'echo_shard', 'prismarine_shard'), (r'breeze_rod', 'blaze_rod'), (r'wind_charge', 'snowball'), (r'.*_(seeds|pod)', 'beetroot_seeds'), (r'resin_brick', 'brick'),
        (r'glow_berries', 'sweet_berries'), (r'glow_ink_sac', 'ink_sac'), (r'glow_item_frame', 'item_frame'), (r'goat_horn', 'nautilus_shell'), (r'elytra.*', 'elytra'), (r'spyglass.*', 'blaze_rod'), (r'brush', 'stick'), (r'.*candle', 'blaze_rod')]
def item_picture(pack, name):
    order = (pack, 'pixel', 'refined')
    for p in order:
        im = item_from(p, name)
        if im: return im
    im = own_art(name, 'item')
    if im: return im
    colour = (mean_of('textures/item/', name) or ('9a8f80', 1))[0]
    for pattern, src in LIKE + [(r'.*', 'clay_ball')]:
        if re.fullmatch(pattern, name):
            src = re.sub(pattern, src, name) if '\\' in src else src
            for p in order:
                im = item_from(p, src)
                if im:
                    out = recolour(im, colour)
                    if name.endswith('_spawn_egg'):  # speckles
                        for i in range(26):
                            x, y = (i * 7 + 3) % im.width, (i * 11 + len(name)) % im.height
                            q = out.getpixel((x, y))
                            if q[3]: out.putpixel((x, y), tuple(int(v * 0.55) for v in q[:3]) + (q[3],))
                    return out
    return None
def block_picture(pack, name):
    return next((PICTURES[p, name] for p in (pack, 'pixel', 'refined') if (p, name) in PICTURES), None)

LOOK = np.array([[-1, 0, 1], [0.5, 1.22, 0.5], [-1, 0.8, -1]]) / np.array([[1.414], [1.414], [1.624]])  # right, up, towards the viewer: seen from the north-west
LIGHT = {'up': 1.0, 'north': 0.8, 'west': 0.6}
def solid(pack, elements, name_of):
    """Draws boxes the way blocks look in an inventory."""
    img, depth = np.zeros((CELL, CELL, 4)), np.full((CELL, CELL), -1e9)
    size = CELL * 0.62
    for e in elements:
        a, b = np.array(e['from']) / 16 - 0.5, np.array(e['to']) / 16 - 0.5
        for side, light in LIGHT.items():
            face = e.get('faces', {}).get(side)
            im = face and block_picture(pack, name_of(face))
            if not im: continue
            if side == 'up': o, u, v = np.array([a[0], b[1], a[2]]), np.array([b[0] - a[0], 0, 0]), np.array([0, 0, b[2] - a[2]]); area = [e['from'][0], e['from'][2], e['to'][0], e['to'][2]]
            elif side == 'north': o, u, v = np.array([b[0], b[1], a[2]]), np.array([a[0] - b[0], 0, 0]), np.array([0, a[1] - b[1], 0]); area = [16 - e['to'][0], 16 - e['to'][1], 16 - e['from'][0], 16 - e['from'][1]]
            else: o, u, v = np.array([a[0], b[1], a[2]]), np.array([0, 0, b[2] - a[2]]), np.array([0, a[1] - b[1], 0]); area = [e['from'][2], 16 - e['to'][1], e['to'][2], 16 - e['from'][1]]
            area = face.get('uv', area)
            f = lambda p: np.array([LOOK[0] @ p * size + CELL / 2, CELL / 2 - LOOK[1] @ p * size])
            O, U, V = f(o), f(o + u) - f(o), f(o + v) - f(o)
            det = U[0] * V[1] - U[1] * V[0]
            if abs(det) < 1e-6: continue
            Y, X = np.mgrid[0:CELL, 0:CELL] + 0.5
            dx, dy = X - O[0], Y - O[1]
            s, t = (dx * V[1] - dy * V[0]) / det, (dy * U[0] - dx * U[1]) / det
            inside = (s >= 0) & (s < 1) & (t >= 0) & (t < 1)
            tex = np.asarray(im, float); h, w = tex.shape[:2]
            col = tex[np.clip(((area[1] + t * (area[3] - area[1])) / 16 * h).astype(int), 0, h - 1), np.clip(((area[0] + s * (area[2] - area[0])) / 16 * w).astype(int), 0, w - 1)]
            z = (LOOK[2] @ o) + s * (LOOK[2] @ u) + t * (LOOK[2] @ v)
            put = inside & (col[..., 3] > 40) & (z > depth)
            depth[put] = z[put]
            img[put] = np.concatenate([col[..., :3] * light, col[..., 3:]], -1)[put]
    return Image.fromarray(img.astype('uint8')) if img[..., 3].any() else None

def first_model(v):
    if isinstance(v, dict):
        if isinstance(v.get('model'), str): return v['model']
        for k in ('fallback', 'on_false', 'model', 'base', 'models', 'cases', 'entries', 'on_true'):
            r = k in v and first_model(v[k])
            if r: return r
    if isinstance(v, list):
        for x in v:
            r = first_model(x)
            if r: return r
    return None
FULL = {'from': [0, 0, 0], 'to': [16, 16, 16]}
def icon(pack, name, definition):
    m = model(first_model(definition) or 'item/' + name)
    rows = faces.get(name)
    layer = m.get('textures', {}).get('layer0')
    if layer and not m.get('elements'):
        ref = (layer.get('sprite', '') if isinstance(layer, dict) else layer).replace('minecraft:', '')
        im = block_picture(pack, ref[6:]) if ref.startswith('block/') else item_picture(pack, ref.split('/')[-1])
        return im and im.resize((CELL, CELL), Image.NEAREST)
    if m.get('elements'):
        im = solid(pack, m['elements'], lambda f: picture(m, f['texture']))
        if im: return im
    if rows:
        s = next((r[1] for r in rows if r[0].get('facing') == 'north' or r[0].get('rotation') == '0'), rows[0][1])
        six = dict(zip(SIDES, [s] * 6 if isinstance(s, str) else s))
        box = {'from': [0, 0, 0], 'to': [16, 9, 16]} if name.endswith('_bed') else {'from': [4, 0, 4], 'to': [12, 8, 12]} if re.search('skull|head', name) else {'from': [7, 0, 0], 'to': [9, 16, 16]} if 'banner' in name else FULL
        return solid(pack, [{**box, 'faces': {k: {'t': n} for k, n in six.items()}}], lambda f: f['t'])
    im = item_picture(pack, name)
    return im and im.resize((CELL, CELL), Image.NEAREST)

names = sorted(n[len(A + 'items/'):-5] for n in jar.namelist() if n.startswith(A + 'items/') and n.endswith('.json') and n.count('/') == 3)
defs = {n: json.loads(jar.read(A + 'items/' + n + '.json')) for n in names}
os.makedirs(os.path.join(HERE, 'png', 'icons'))
info['icons'], info['cubes'], none = {}, {}, []
for pack in ('refined', 'pixel'):
    sheet = None
    for i, n in enumerate(names):
        if i % (ACROSS * ACROSS) == 0: sheet = Image.new('RGBA', (CELL * ACROSS, CELL * ACROSS))
        im = icon(pack, n, defs[n])
        if not im and own_art(n, 'item'): im = own_art(n, 'item').resize((CELL, CELL), Image.NEAREST)
        if im: sheet.paste(im, (i % ACROSS * CELL, i // ACROSS % ACROSS * CELL)); info['icons'][n] = i
        elif pack == 'refined': none.append(n)
        if i % (ACROSS * ACROSS) == ACROSS * ACROSS - 1 or i == len(names) - 1:
            sheet.save(os.path.join(HERE, 'png', 'icons', f'{pack}_{i // (ACROSS * ACROSS)}.png'), optimize=True)
            # The other way round, for the back of an item that is held.
            ImageOps.mirror(sheet).save(os.path.join(HERE, 'png', 'icons', f'{pack}_{i // (ACROSS * ACROSS)}_back.png'), optimize=True)
for n in names:  # items held as a whole block
    m = model(first_model(defs[n]) or 'item/' + n)
    whole = [e for e in m.get('elements') or [] if e['from'] == [0, 0, 0] and e['to'] == [16, 16, 16]]
    if n in faces and (whole or re.search('chest$|shulker_box$', n)):
        info['cubes'][n] = next((r[1] for r in faces[n] if r[0].get('facing') == 'north'), faces[n][0][1])
print(len(info['icons']), 'icons of', len(names), 'without:', ' '.join(none)[:600], '|', len(info['cubes']), 'cubes')
known = set(info['refined']) | set(info['pixel'])
print('only in pixel:', ' '.join(sorted(set(info['pixel']) - set(info['refined'])))[:1500])
json.dump(info, open(os.path.join(HERE, 'info.json'), 'w'), indent=0, sort_keys=True)
json.dump({f'{p}/{n}': how for (p, n), how in ORIGIN.items()}, open(os.path.join(tempfile.gettempdir(), 'origin.json'), 'w'))
used = {b: rows for b, rows in faces.items() if any((set([s]) if isinstance(s, str) else set(s)) & known for _, s in rows)}
json.dump(used, open(os.path.join(HERE, '..', '..', 'bridge', 'src', 'faces.json'), 'w'), separators=(',', ':'))
print(len(used), 'of', len(faces), 'blocks have a picture; without:', *sorted(set(faces) - set(used)))
import runpy; runpy.run_path(os.path.join(HERE, 'own.py'), run_name='__main__')
