'use strict'
// Lanterndrift's own look. Block *names* come from the server; every colour and
// material here is ours: a dusk palette of teal moss, violet stone and warm lamplight.
// No texture or colour is read from any game's asset files.

const DYES = {
  light_blue: '7fb4e0', light_gray: 'a7a3b5', white: 'ece6f2', orange: 'e8875a', magenta: 'c55fb0',
  yellow: 'f0c65c', lime: '9ccf6a', pink: 'eb9fb8', gray: '55516a', cyan: '3f9aa6', purple: '7d55b8',
  blue: '4a5cc0', brown: '7a5348', green: '4f8a5e', red: 'c24d58', black: '2a2638'
}
const WOODS = {
  dark_oak: '51405a', pale_oak: 'd3ccd6', oak: 'b58a6b', spruce: '7c5f63', birch: 'dccbb0', jungle: 'b87b66',
  acacia: 'd07a55', mangrove: '9a4a55', cherry: 'e6b3c0', bamboo: 'd8c274', crimson: '8f3f66', warped: '3c8f8e'
}
const ORES = {
  coal: '3a3548', iron: 'd2a48f', copper: 'd98a62', gold: 'f2c84f', redstone: 'e0525e', emerald: '4fcf92',
  lapis: '4b67cf', diamond: '7fe3e0', quartz: 'efe4e8', netherite: '4a4152', amethyst: 'a97be6'
}

// First match wins: [pattern, colour, material, extras]
const RULES = [
  [/^(water|bubble_column)$/, '3f8fb0', 'Glass', { t: 0.45, fluid: true }],
  [/^lava$/, 'ff8a3d', 'Neon', { fluid: true, glow: true }],
  [/torch|lantern|candle|campfire/, 'ffc977', 'Neon', { glow: true }],
  [/^(fire|soul_fire)$/, 'ff9a55', 'Neon', { glow: true, plant: true }],
  [/glowstone|shroomlight|sea_lantern|froglight|redstone_lamp|beacon|end_rod|jack_o/, 'ffdf9e', 'Neon', { glow: true }],
  [/portal|end_gateway/, '9a5cf0', 'Neon', { t: 0.35, glow: true }],
  [/magma/, 'd9603f', 'CrackedLava', { glow: true }],
  [/grass_block|^grass$|moss/, '4fa391', 'Grass'],
  [/mycelium/, '8a7596', 'Grass'],
  [/podzol/, '7d5a4e', 'Ground'],
  [/path|farmland/, '8c6a66', 'Ground'],
  [/dirt|root/, '745261', 'Ground'],
  [/mud/, '564a5c', 'Mud'],
  [/clay/, '9a9db8', 'Sand'],
  [/red_sand/, 'd98264', 'Sand'],
  [/soul_sand|soul_soil/, '5e4a58', 'Sand'],
  [/sandstone/, 'e3c6a0', 'Sandstone'],
  [/sand|suspicious/, 'efd3ab', 'Sand'],
  [/gravel/, '857d92', 'Pebble'],
  [/snow/, 'f3f1fa', 'Snow'],
  [/ice/, 'a9d2f0', 'Ice', { t: 0.15 }],
  [/leaves|azalea/, '5fae8a', 'LeafyGrass', { t: 0 }],
  [/bedrock|reinforced/, '2b2836', 'Basalt'],
  [/obsidian/, '30264a', 'Slate'],
  [/deepslate|blackstone|basalt/, '474259', 'Slate'],
  [/nether_brick/, '5b3044', 'Brick'],
  [/netherrack|nylium/, '94485a', 'Rock'],
  [/end_stone/, 'e4dfb2', 'Limestone'],
  [/purpur/, 'b58ac4', 'Marble'],
  [/prismarine/, '5fa99f', 'Slate'],
  [/granite/, 'b5796f', 'Granite'],
  [/diorite|calcite/, 'd6d0dd', 'Marble'],
  [/andesite|tuff/, '88869a', 'Slate'],
  [/cobble/, '77718a', 'Cobblestone'],
  [/brick/, 'b06262', 'Brick'],
  [/stone|spawner|furnace|smoker|dispenser|dropper|observer|piston/, '8580a0', 'Slate'],
  [/terracotta/, 'b9776a', 'Concrete'],
  [/glass/, 'cfe3ef', 'Glass', { t: 0.6 }],
  [/slime|honey/, '93d68c', 'Glass', { t: 0.3 }],
  [/cactus/, '4d9a6d', 'LeafyGrass'],
  [/melon/, '6cb56b', 'SmoothPlastic'],
  [/pumpkin/, 'e6914a', 'SmoothPlastic'],
  [/hay/, 'e4c05e', 'Fabric'],
  [/cobweb/, 'eeeaf4', 'Fabric', { t: 0.4 }],
  [/mushroom/, 'c77a80', 'SmoothPlastic'],
  [/rail|chain|anvil|bars|cauldron|hopper/, '6d6a80', 'Metal'],
  [/crafting_table|chest|barrel|bookshelf|loom|lectern|composter|ladder|table|stand/, 'a9785c', 'WoodPlanks'],
  [/redstone|tripwire|repeater|comparator|lever/, 'c94c5a', 'SmoothPlastic'],
  [/flower|tulip|poppy|orchid|allium|daisy|lilac|peony|rose|dandelion|bluet|petal/, 'f0a3c4', 'SmoothPlastic'],
  [/wheat|carrot|potato|beet|sugar_cane|kelp|seagrass|vine|fern|bush|sapling|grass|lily|stem|crop/, '6fbf93', 'LeafyGrass']
]

function hashColour (name) {
  let h = 2166136261
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0
  const hue = h % 360; const s = 0.35; const l = 0.6
  const f = n => {
    const k = (n + hue / 30) % 12
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  }
  return [f(0), f(8), f(4)].map(v => v.toString(16).padStart(2, '0')).join('')
}

const lookup = (table, name) => {
  for (const key in table) if (name === key || name.startsWith(key + '_') || name.includes('_' + key + '_') || name.endsWith('_' + key)) return table[key]
  return null
}

function appearance (name) {
  const dyed = /wool|carpet|concrete|terracotta|stained|_bed$|shulker|banner|candle$|_dye$/.test(name) ? lookup(DYES, name) : null
  if (dyed) {
    if (/glass/.test(name)) return { c: dyed, m: 'Glass', t: 0.5 }
    if (/candle/.test(name)) return { c: dyed, m: 'SmoothPlastic', glow: true }
    return { c: dyed, m: /wool|carpet|_bed|banner/.test(name) ? 'Fabric' : 'Concrete' }
  }
  if (/_ore$|^ancient_debris$/.test(name)) return { c: lookup(ORES, name) || 'd2a48f', m: 'Rock' }
  if (/_block$|^raw_|_ingot$|_nugget$|_gem$/.test(name) || ORES[name]) {
    const ore = lookup(ORES, name)
    if (ore) return { c: ore, m: 'Metal' }
  }
  if (/(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(name)) {
    const c = name.startsWith('wooden') ? WOODS.oak : name.startsWith('stone') ? '8580a0' : name.startsWith('golden') ? ORES.gold : lookup(ORES, name)
    return { c: c || 'a9785c', m: 'Metal' }
  }
  if (/planks|log|wood|stem$|hyphae|fence|door|_slab|_stairs|sign|button|pressure_plate|_boat|mosaic|bamboo_block/.test(name)) {
    const wood = lookup(WOODS, name)
    if (wood) return { c: wood, m: /log|_wood|stem|hyphae/.test(name) ? 'Wood' : 'WoodPlanks' }
  }
  for (const [pattern, c, m, extra] of RULES) if (pattern.test(name)) return { c, m, ...extra }
  return { c: hashColour(name), m: 'SmoothPlastic' }
}

module.exports = { appearance }
