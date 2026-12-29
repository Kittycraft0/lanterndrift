'use strict'
const test = require('node:test')
const assert = require('node:assert')
const registry = require('prismarine-registry')('26.1')
const { breakTime } = require('../src/digging')
const { KindTable } = require('../src/kinds')
const time = (name, tool, more) => breakTime({ name }, tool, more)

// From https://minecraft.wiki/w/Breaking and the pages of the blocks.
test('blocks take as long to break as in Minecraft', () => {
  const eff5 = { enchantments: [{ name: 'efficiency', lvl: 5 }] }
  assert.equal(time('obsidian', 'diamond_pickaxe'), 9400)
  assert.equal(time('obsidian', 'netherite_pickaxe'), 8350)
  assert.equal(time('obsidian', 'iron_pickaxe'), 41700)
  assert.equal(time('obsidian'), 250000)
  assert.equal(time('deepslate', 'diamond_pickaxe'), 600)
  assert.equal(time('deepslate', 'netherite_pickaxe', eff5), 150)
  assert.equal(time('deepslate_diamond_ore', 'diamond_pickaxe'), 850)
  assert.equal(time('ancient_debris', 'diamond_pickaxe'), 5650)
  assert.equal(time('stone', 'diamond_pickaxe'), 300)
  assert.equal(time('stone', 'diamond_pickaxe', { ...eff5, haste: 2 }), 0)
  assert.equal(time('stone'), 7500)
  assert.equal(time('dirt'), 750)
  assert.equal(time('dirt', undefined, { ground: false }), 3750)
  assert.equal(time('dirt', undefined, { wet: true, aqua: 1 }), 750)
  assert.equal(time('cobweb', 'diamond_sword'), 400)
  assert.equal(time('oak_leaves', 'shears'), 0)
  assert.equal(time('short_grass'), 0)
  assert.equal(time('bedrock', 'netherite_pickaxe'), Infinity)
  assert.equal(time('obsidian', undefined, { creative: true }), 0)
})

test('every block has a time', () => {
  for (const block of registry.blocksArray) {
    if (/air$/.test(block.name)) continue
    const ms = breakTime(block, 'netherite_pickaxe')
    assert.ok(ms >= 0, block.name)
  }
})

test('only lit lamps shine', () => {
  const table = new KindTable(registry)
  const kind = (name, want) => {
    const { minStateId, maxStateId } = registry.blocksByName[name]
    for (let id = minStateId; id <= maxStateId; id++) {
      const now = table.Block.fromStateId(id, 0).getProperties()
      if (Object.keys(want).every(k => now[k] === want[k])) return table.list[table.of(id)]
    }
  }
  assert.equal(kind('redstone_lamp', { lit: false }).l, undefined)
  assert.equal(kind('redstone_lamp', { lit: true }).l, 15)
  assert.equal(kind('torch', {}).l, 14)
  assert.equal(kind('soul_torch', {}).h, '7fdcf0')
  assert.equal(kind('lava', {}).l, 15)
})
