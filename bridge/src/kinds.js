'use strict'
// Turns server block states into compact "kinds" the Roblox client understands:
// a colour, a material, and the boxes the block is made of.
const crypto = require('crypto')
const { appearance } = require('./appearance')
const { material } = require('./sounds')
const FACES = require('./faces.json') // block name -> [[properties, picture names]]; made by game/textures/make.py

const AIR = 0
const HIDDEN = 1 // an opaque cube that no player could see; its real type is never sent
const FLAG = { SOLID: 1, OPAQUE: 2, FLUID: 4, CLIMB: 8, GLOW: 16, PLANT: 32, CUBE: 64, WET: 128 }
const AIR_NAMES = new Set(['air', 'cave_air', 'void_air', 'light', 'structure_void', 'moving_piston'])
const round = n => Math.round(n * 1000) / 1000

// Which pictures go on a block: one name, or six in the order east, west, up, down, south, north.
function pictures (block) {
  const rows = FACES[block.name]
  if (!rows) return null
  if (rows.length === 1) return rows[0][1]
  const now = block.getProperties()
  const row = rows.find(([when]) => Object.keys(when).every(k => String(now[k]) === when[k]))
  return (row || rows[0])[1]
}

// A box fixed to a wall or ceiling. It is given for a block that faces north, so its back is to the south.
function fixed (box, { face, facing, half }) {
  let [a, b, c, d, e, f] = box
  const on = face ?? half
  if (on === 'floor') [a, b, c, d, e, f] = [a, 1 - f, 0.5 - (e - b) / 2, d, 1 - c, 0.5 + (e - b) / 2]
  if (on === 'ceiling') [a, b, c, d, e, f] = [a, c, 0.5 - (e - b) / 2, d, f, 0.5 + (e - b) / 2]
  for (let i = ['north', 'east', 'south', 'west'].indexOf(facing); i > 0; i--) [a, c, d, f] = [1 - f, a, 1 - c, d]
  return [a, b, c, d, e, f].map(round)
}

// Things with no collision still need something to look at.
function decorBoxes (name, now) {
  if (/wall_torch/.test(name)) return [fixed([0.42, 0.2, 0.66, 0.58, 0.82, 0.82], now)]
  if (/button/.test(name)) return [fixed([0.31, 0.38, 0.88, 0.69, 0.62, 1], now)]
  if (name === 'lever') return [fixed([0.31, 0.25, 0.8, 0.69, 0.75, 1], now)]
  if (/wall_hanging_sign/.test(name)) return [fixed([0.06, 0, 0.44, 0.94, 0.62, 0.56], now), fixed([0, 0.88, 0.38, 1, 1, 0.62], now)]
  if (/hanging_sign/.test(name)) return [[0.06, 0, 0.44, 0.94, 0.62, 0.56], [0.2, 0.62, 0.48, 0.24, 1, 0.52], [0.76, 0.62, 0.48, 0.8, 1, 0.52]]
  if (/wall_sign/.test(name)) return [fixed([0, 0.28, 0.875, 1, 0.78, 1], now)]
  if (/wall_banner/.test(name)) return [fixed([0.08, 0, 0.9, 0.92, 0.8, 0.96], now)]
  if (/banner/.test(name)) return [[0.08, 0.1, 0.46, 0.92, 1, 0.54]]
  if (/torch|end_rod|lever|candle/.test(name)) return [[0.42, 0, 0.42, 0.58, 0.62, 0.58]]
  if (/pressure_plate/.test(name)) return [[0.02, 0, 0.02, 0.98, 0.06, 0.98]]
  // As wide as the block, so that the client can draw a whole field of them as one.
  if (/rail|redstone_wire|tripwire$|carpet|petal|leaf_litter/.test(name)) return [[0, 0, 0, 1, 0.06, 1]]
  if (/sign|banner/.test(name)) return [[0.05, 0.45, 0.44, 0.95, 0.95, 0.56], [0.46, 0, 0.46, 0.54, 0.45, 0.54]]
  if (/snow/.test(name)) return [[0, 0, 0, 1, 0.12, 1]]
  if (/portal/.test(name)) return [[0, 0, 0.4, 1, 1, 0.6]]
  if (/cobweb|scaffolding/.test(name)) return [[0.05, 0.05, 0.05, 0.95, 0.95, 0.95]]
  return null
}

// How brightly a block shines, 0 to 15. Many blocks only do so while they are lit or carry something.
function lightOf (block, now, emits) {
  const { name } = block
  const lit = now.lit === undefined ? null : String(now.lit) === 'true'
  if (lit === false) return 0
  if (/candle/.test(name)) return lit ? 3 * Number(now.candles ?? 1) : 0
  if (/redstone_lamp|copper_bulb/.test(name)) return lit ? 15 : 0
  if (/^(furnace|smoker|blast_furnace)$/.test(name)) return lit ? 13 : 0
  if (/redstone_ore/.test(name)) return lit ? 9 : 0
  if (name === 'respawn_anchor') return [0, 3, 7, 11, 15][Number(now.charges ?? 0)] ?? 0
  if (/^cave_vines/.test(name)) return String(now.berries) === 'true' ? 14 : 0
  if (name === 'glow_lichen') return 7
  if (name === 'sea_pickle') return String(now.waterlogged) === 'true' ? 3 + 3 * Number(now.pickles ?? 1) : 0
  return emits ?? 0
}
// The colour of light that is not simply warm.
function hueOf (name) {
  if (/^soul_/.test(name)) return '7fdcf0'
  if (/redstone/.test(name)) return 'ff6a4a'
  if (/copper_(wall_)?torch|copper_lantern/.test(name)) return 'a8f0a0'
  if (/^lava/.test(name)) return 'ff9a4c'
  if (/sea_lantern|conduit|beacon|sea_pickle/.test(name)) return 'c8f0f0'
  if (/end_rod|end_gateway/.test(name)) return 'f4e8ff'
  if (/portal|crying|respawn|amethyst/.test(name)) return 'b070ff'
  return 'ffc27a'
}

class KindTable {
  constructor (registry) {
    this.registry = registry
    this.version = registry.version.minecraftVersion
    this.epoch = crypto.randomBytes(6).toString('hex')
    this.Block = require('prismarine-block')(registry)
    this.list = [{ n: 'Air', f: 0 }, { n: 'Rock', c: '474259', m: 'Slate', f: FLAG.SOLID | FLAG.OPAQUE | FLAG.CUBE }]
    this.byState = new Map()
    this.byKey = new Map()
  }

  of (stateId) {
    let id = this.byState.get(stateId)
    if (id === undefined) {
      id = this._create(stateId)
      this.byState.set(stateId, id)
    }
    return id
  }

  isOpaque (id) { return (this.list[id].f & FLAG.OPAQUE) !== 0 }

  _create (stateId) {
    const block = this.Block.fromStateId(stateId, 0)
    if (!block || !block.name || AIR_NAMES.has(block.name)) return AIR
    if (block.name === 'bubble_column') return this.of(this.registry.blocksByName.water.defaultState)
    const look = appearance(block.name)
    let flags = 0
    let collide = null
    let render = null
    let falls = false

    if (look.fluid) {
      const level = Number(block.getProperties().level ?? block.metadata ?? 0)
      const height = level === 0 || level >= 8 ? 1 : round(Math.max(0.12, (8 - level) / 9))
      flags = FLAG.FLUID
      falls = level >= 8
      if (height === 1) flags |= FLAG.CUBE
      else render = [[0, 0, 0, 1, height, 1]]
    } else {
      const shapes = block.boundingBox === 'empty' ? [] : (block.shapes || []).map(s => s.map(round))
      const cube = shapes.length === 1 && shapes[0].every((v, i) => v === (i < 3 ? 0 : 1))
      if (cube) {
        flags |= FLAG.SOLID | FLAG.CUBE
        if (!look.t) flags |= FLAG.OPAQUE // our leaves are drawn solid, so they hide things too
      } else if (shapes.length) {
        flags |= FLAG.SOLID
        collide = shapes
        // Fences collide 1.5 blocks high but should not look that way.
        render = shapes.map(s => [s[0], s[1], s[2], s[3], Math.min(s[4], 1), s[5]]).filter(s => s[4] > s[1])
      } else {
        render = decorBoxes(block.name, block.getProperties())
        if (!render) flags |= FLAG.PLANT
      }
      if (/ladder|vine|scaffolding/.test(block.name)) flags |= FLAG.CLIMB
    }
    const light = lightOf(block, block.getProperties(), this.registry.blocksByName[block.name]?.emitLight)
    if (light > 2) flags |= FLAG.GLOW

    // Kelp, seagrass, waterlogged stairs...: the client draws the water too, and lets players swim in it.
    let water = null
    const now = block.getProperties()
    if (!look.fluid && !(flags & FLAG.OPAQUE) && (String(now.waterlogged) === 'true' || /^(kelp|kelp_plant|seagrass|tall_seagrass)$/.test(block.name))) {
      flags |= FLAG.WET
      water = this.of(this.registry.blocksByName.water.defaultState)
    }

    const x = pictures(block)
    const key = JSON.stringify([block.name, flags, collide, render, x, light, falls])
    const known = this.byKey.get(key)
    if (known !== undefined) return known
    const kind = { n: block.displayName || block.name, c: look.c, m: look.m, f: flags }
    if (look.t) kind.t = look.t
    if (collide) kind.b = collide
    if (render) kind.r = render
    if (x) kind.x = x
    if (water) kind.w = water
    if (falls) kind.d = 1 // runs straight down
    if (light > 2) { kind.l = light; kind.h = hueOf(block.name) }
    const sound = material(block.name)
    if (sound && sound !== 'stone') kind.s = sound // what it sounds like; stone when left out
    const id = this.list.push(kind) - 1
    if (id > 65535) throw new Error('Too many block kinds')
    this.byKey.set(key, id)
    return id
  }
}

module.exports = { KindTable, AIR, HIDDEN, FLAG }
