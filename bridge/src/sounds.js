'use strict'
// Says which of our sounds belongs to a block, and to a sound the Minecraft server asks for.
// The names are those in game/sounds/sounds.json.

const MATERIALS = [
  ['snow', /snow/],
  ['wool', /wool|carpet|_bed$|cobweb|banner|cake|sponge/],
  ['glass', /glass|(^|_)ice$|frosted|sea_lantern|glowstone|beacon|amethyst|shroomlight/],
  ['leaves', /leaves|azalea|vine|cactus|bamboo_sapling|kelp|seagrass/],
  ['gravel', /gravel|soul_soil|clay$/],
  ['sand', /concrete_powder|sand$|soul_sand/],
  ['wood', /plank|_log|log$|_wood|_stem$|hyphae|oak|spruce|birch|jungle|acacia|mangrove|cherry|bamboo|crimson_(?!nylium|roots|fung)|warped_(?!nylium|roots|fung|wart)|chest|barrel|crafting|bookshelf|lectern|loom|composter|ladder|note_block|jukebox|campfire|torch|sign|bee_|beehive|cartography|fletching|smithing|pumpkin|melon|scaffold|pale_/],
  ['metal', /iron_|gold_block|copper|anvil|chain|lantern|hopper|cauldron|rail|netherite|diamond_block|emerald_block|bell|lightning_rod/],
  ['grass', /grass|bluet|sugar_cane|lichen|cocoa|plant|bush|moss|nylium|wheat|carrot|potato|beetroot|fern|flower|tulip|dandelion|poppy|orchid|allium|daisy|cornflower|lily|roots|sapling|bush|mushroom|fung|hay|target|sculk|honey|slime|wart|coral|crop|lilac|peony|rose|petals|leaf/],
  ['dirt', /dirt|podzol|mycelium|farmland|mud$|path/]
]
function material (name) {
  if (/water|lava|fire|air$/.test(name)) return ''
  if (/sandstone|mud_brick|_ore$/.test(name)) return 'stone'
  for (const [kind, words] of MATERIALS) if (words.test(name)) return kind
  return 'stone'
}

const FAMILY = {
  mooshroom: 'cow', husk: 'zombie', drowned: 'zombie', zombie_villager: 'zombie', zombified_piglin: 'zombie', stray: 'skeleton', wither_skeleton: 'skeleton', bogged: 'skeleton', parched: 'skeleton',
  cave_spider: 'spider', donkey: 'horse', mule: 'horse', skeleton_horse: 'horse', zombie_horse: 'horse', wandering_trader: 'villager', pillager: 'villager', vindicator: 'villager', evoker: 'villager',
  magma_cube: 'slime', glow_squid: 'squid', ocelot: 'cat', hoglin: 'pig', goat: 'sheep', copper_golem: 'iron_golem'
}
const MOBS = new Set(['cow', 'pig', 'sheep', 'chicken', 'wolf', 'cat', 'horse', 'villager', 'zombie', 'skeleton', 'spider', 'creeper', 'enderman', 'slime', 'squid', 'bat', 'ghast', 'blaze', 'witch', 'iron_golem'])
const RULES = [
  [/^entity\.item\.pickup/, 'item.pickup'], [/^entity\.item\.break/, 'item.break'], [/^entity\.experience_orb/, 'xp.orb'], [/^entity\.player\.levelup/, 'xp.levelup'],
  [/^entity\.player\.attack/, 'player.attack'], [/^entity\.player\.(hurt|death)/, 'player.hurt'], [/^entity\.(player|generic)\.(splash|big_splash)/, 'player.splash'], [/^entity\.(player|generic)\.swim/, 'player.swim'],
  [/^entity\.player\.burp/, 'player.burp'], [/\.eat$/, 'player.eat'], [/\.drink$/, 'player.drink'], [/small_fall$/, 'player.fall_small'], [/big_fall$/, 'player.fall_big'],
  [/^(entity\.(arrow|skeleton)\.shoot|item\.crossbow\.shoot)/, 'bow.shoot'], [/^entity\.arrow\.hit/, 'bow.hit'],
  [/explode$/, 'explode'], [/primed$/, 'fuse'], [/lightning_bolt|thunder/, 'thunder'],
  [/(chest|barrel|shulker_box)\.open/, 'chest.open'], [/(chest|barrel|shulker_box)\.close/, 'chest.close'],
  [/trapdoor\.(open|close)/, m => 'trapdoor.' + m[1]], [/_door\.(open|close)/, m => 'door.' + m[1]], [/fence_gate\.(open|close)/, m => 'gate.' + m[1]],
  [/lever/, 'lever'], [/button|pressure_plate/, 'button'], [/lava\.pop/, 'lava.pop'], [/lava\.extinguish|fire\.extinguish/, 'fire.extinguish'], [/anvil/, 'anvil.land'], [/bell\.use/, 'bell'], [/note_block/, 'note.harp'],
  [/^ui\./, 'ui.click']
]
// Gives our name for a sound of Minecraft, or null when we have nothing like it.
function soundFor (full) {
  const name = String(full).replace(/^minecraft:/, '')
  const mob = /^entity\.([a-z_]+)\.([a-z_]+)$/.exec(name)
  if (mob) {
    const who = FAMILY[mob[1]] || mob[1]
    if (MOBS.has(who)) {
      if (/hurt/.test(mob[2])) return `mob.${who}.hurt`
      if (/death/.test(mob[2])) return `mob.${who}.death`
      if (/ambient|growl|bark|purr|meow|say|scream|stare|jump|squish|celebrate|yes|no$|trade|warn/.test(mob[2])) return `mob.${who}.say`
    }
  }
  for (const [words, ours] of RULES) {
    const found = words.exec(name)
    if (found) return typeof ours === 'string' ? ours : ours(found)
  }
  const block = /^block\.([a-z_]+)\.(break|place|hit|step|fall)$/.exec(name)
  if (block) {
    const kind = material(block[1])
    return kind && `${{ hit: 'dig', fall: 'step' }[block[2]] || block[2]}.${kind}`
  }
  return null
}

module.exports = { material, soundFor }
