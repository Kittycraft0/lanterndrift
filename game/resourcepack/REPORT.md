# Lanterndrift 26.3 Resource Pack Report

Target: Minecraft Java **26.3** (`pack.mcmeta` `min_format`/`max_format` `[97, 1]`).  
Covered textures: **2679 / 3964** (67.6%). No Mojang pictures are included.

## Coverage per Folder

| Folder | Covered | Jar Total | Coverage | Missing (Pack Only) | Missing (Our Game Too) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `block` | 1300 | 1300 | 100.0% | 0 | 0 |
| `colormap` | 3 | 3 | 100.0% | 0 | 0 |
| `effect` | 0 | 1 | 0.0% | 0 | 1 |
| `entity` | 245 | 743 | 33.0% | 3 | 495 |
| `environment` | 13 | 14 | 92.9% | 0 | 1 |
| `font` | 0 | 5 | 0.0% | 0 | 5 |
| `gui` | 160 | 563 | 28.4% | 0 | 403 |
| `item` | 831 | 831 | 100.0% | 0 | 0 |
| `map` | 0 | 42 | 0.0% | 0 | 42 |
| `misc` | 2 | 13 | 15.4% | 0 | 11 |
| `mob_effect` | 28 | 40 | 70.0% | 0 | 12 |
| `painting` | 27 | 52 | 51.9% | 0 | 25 |
| `palettes` | 0 | 17 | 0.0% | 0 | 17 |
| `particle` | 70 | 300 | 23.3% | 0 | 230 |
| `trims` | 0 | 40 | 0.0% | 0 | 40 |

## Missing in the Pack Only

Present in our game (`png/refined`, `info.json` icons, or `png/mob`), but omitted from `Lanterndrift.zip` because no licensed non-Mojang 2D sprite or 26.3-compatible UV layout exists:

- **`entity` (3)**: `cat/cat_tabby`, `cow/cow_temperate`, `cow/mooshroom_red`

## Missing in Our Game Too

Jar textures with no picture in `png/refined`, no icon in `info.json`, or belonging to 26.3 features/subfolders without a licensed non-Mojang source:

- **`effect` (1)**: `dither`
- **`entity` (495)**: `allay/*` (1), `armadillo/*` (2), `armorstand/*` (1), `axolotl/*` (10), `banner/*` (2), `bat/*` (1), `bear/*` (1), `bee/*` (9), `boat/*` (5), `breeze/*` (3), `camel/*` (3), `cat/*` (21), `chest/*` (15), `chest_boat/*` (11), `chicken/*` (5), `conduit/*` (7), `copper_golem/*` (8), `cow/*` (8), `creaking/*` (2), `creeper/*` (1), `cushion/*` (16), `decorated_pot/*` (25), `dolphin/*` (1), `end_crystal/*` (1), `end_portal/*` (1), `enderdragon/*` (3), `equipment/*` (49), `experience/*` (1), `fish/*` (13), `fox/*` (6), `frog/*` (3), `ghast/*` (3), `goat/*` (2), `guardian/*` (1), `hoglin/*` (2), `horse/*` (20), `illager/*` (3), `llama/*` (4), `nautilus/*` (4), `panda/*` (14), `parrot/*` (5), `phantom/*` (2), `pig/*` (5), `piglin/*` (2), `player/*` (16), `projectiles/*` (4), `rabbit/*` (16), `sheep/*` (3), `shield/*` (2), `skeleton/*` (4), `slime/*` (1), `sniffer/*` (2), `squid/*` (3), `strider/*` (2), `sulfur_cube/*` (4), `tadpole/*` (1), `trident/*` (2), `turtle/*` (2), `villager/*` (32), `warden/*` (5), `wither/*` (1), `wolf/*` (56), `zombie/*` (5), `zombie_villager/*` (32)
- **`environment` (1)**: `celestial/end_flash`
- **`font` (5)**: `accented`, `ascii`, `ascii_sga`, `asciillager`, `nonlatin_european`
- **`gui` (403)**: `container/*` (4), `hanging_signs/*` (13), `presets/*` (1), `realms/*` (12), `signs/*` (13), `sprites/*` (338), `title/*` (12), `book`, `footer_separator`, `header_separator`, `inworld_footer_separator`, `inworld_header_separator`, `inworld_menu_background`, `inworld_menu_list_background`, `menu_background`, `menu_list_background`, `tab_header_background`
- **`map` (42)**: `decorations/abandoned_camp`, `decorations/ancient_city`, `decorations/black_banner`, `decorations/blue_banner`, `decorations/blue_marker`, `decorations/brown_banner`, `decorations/cyan_banner`, `decorations/desert_pyramid`, `decorations/desert_village`, `decorations/frame`, `decorations/gray_banner`, `decorations/green_banner`, `decorations/jungle_temple`, `decorations/light_blue_banner`, `decorations/light_gray_banner`, `decorations/lime_banner`, `decorations/magenta_banner`, `decorations/mineshaft`, `decorations/ocean_monument`, `decorations/orange_banner`, `decorations/pink_banner`, `decorations/plains_village`, `decorations/player`, `decorations/player_off_limits`, `decorations/player_off_map`, `decorations/purple_banner`, `decorations/red_banner`, `decorations/red_marker`, `decorations/red_x`, `decorations/savanna_village`, `decorations/snowy_village`, `decorations/swamp_hut`, `decorations/taiga_village`, `decorations/target_point`, `decorations/target_x`, `decorations/trial_chambers`, `decorations/warm_ocean_ruins`, `decorations/white_banner`, `decorations/woodland_mansion`, `decorations/yellow_banner`, `map_background`, `map_background_checkerboard`
- **`misc` (11)**: `credits_vignette`, `enchanted_glint_armor`, `enchanted_glint_item`, `forcefield`, `nausea`, `powder_snow_outline`, `shadow`, `spyglass_scope`, `unknown_pack`, `unknown_server`, `vignette`
- **`mob_effect` (12)**: `breath_of_the_nautilus`, `conduit_power`, `darkness`, `infested`, `instant_damage`, `instant_health`, `oozing`, `raid_omen`, `saturation`, `trial_omen`, `weaving`, `wind_charged`
- **`painting` (25)**: `backyard`, `baroque`, `bouquet`, `cavebird`, `changing`, `cotan`, `dennis`, `earth`, `endboss`, `fern`, `finding`, `fire`, `humble`, `lowmist`, `meditative`, `orb`, `owlemons`, `passage`, `pond`, `prairie_ride`, `sunflowers`, `tides`, `unpacked`, `water`, `wind`
- **`palettes` (17)**: `trim/amethyst`, `trim/copper`, `trim/copper_darker`, `trim/diamond`, `trim/diamond_darker`, `trim/emerald`, `trim/gold`, `trim/gold_darker`, `trim/iron`, `trim/iron_darker`, `trim/lapis`, `trim/netherite`, `trim/netherite_darker`, `trim/quartz`, `trim/redstone`, `trim/resin`, `trim_base`
- **`particle` (230)**: `big_smoke_*` (11), `cherry_*` (12), `geyser_base_*` (8), `geyser_plume_*` (8), `geyser_poof_*` (8), `glitter_*` (8), `gust_*` (12), `leaf_*` (12), `noxious_gas_*` (8), `orange_poplar_*` (4), `pale_oak_*` (12), `red_poplar_*` (4), `sculk_charge_*` (7), `sculk_charge_pop_*` (4), `sculk_soul_*` (11), `sga_*` (26), `small_gust_*` (7), `sonic_boom_*` (16), `soul_*` (11), `sweep_*` (7), `trial_spawner_detection_*` (5), `trial_spawner_detection_ominous_*` (5), `yellow_poplar_*` (4), `bubble_pop_0`, `bubble_pop_1`, `bubble_white`, `copper_fire_flame`, `damage`, `drip_fall`, `firefly`, `glow`, `goldheart_0`, `goldheart_1`, `goldheart_2`, `infested`, `nautilus`, `ominous_spawning`, `raid_omen`, `shriek`, `sulfur_cube_goo`, `trial_omen`, `vault_connection`, `vibration`
- **`trims` (40)**: `entity/humanoid/bolt`, `entity/humanoid/coast`, `entity/humanoid/dune`, `entity/humanoid/eye`, `entity/humanoid/flow`, `entity/humanoid/host`, `entity/humanoid/raiser`, `entity/humanoid/rib`, `entity/humanoid/sentry`, `entity/humanoid/shaper`, `entity/humanoid/silence`, `entity/humanoid/snout`, `entity/humanoid/spire`, `entity/humanoid/tide`, `entity/humanoid/vex`, `entity/humanoid/ward`, `entity/humanoid/wayfinder`, `entity/humanoid/wild`, `entity/humanoid_leggings/bolt`, `entity/humanoid_leggings/coast`, `entity/humanoid_leggings/dune`, `entity/humanoid_leggings/eye`, `entity/humanoid_leggings/flow`, `entity/humanoid_leggings/host`, `entity/humanoid_leggings/raiser`, `entity/humanoid_leggings/rib`, `entity/humanoid_leggings/sentry`, `entity/humanoid_leggings/shaper`, `entity/humanoid_leggings/silence`, `entity/humanoid_leggings/snout`, `entity/humanoid_leggings/spire`, `entity/humanoid_leggings/tide`, `entity/humanoid_leggings/vex`, `entity/humanoid_leggings/ward`, `entity/humanoid_leggings/wayfinder`, `entity/humanoid_leggings/wild`, `items/boots_trim`, `items/chestplate_trim`, `items/helmet_trim`, `items/leggings_trim`
