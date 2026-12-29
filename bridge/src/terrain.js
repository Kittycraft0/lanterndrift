'use strict'
// Streams the world around one player: nearest columns first, underground only when it is near.
const { AIR, HIDDEN } = require('./kinds')

const NEIGHBOURS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const S = 18
const at = (x, y, z) => (y + 1) * S * S + (z + 1) * S + (x + 1)
const key = (cx, cz) => cx + ',' + cz

class Terrain {
  constructor (bot, table, radius) {
    this.bot = bot
    this.table = table
    this.radius = radius
    this.sent = new Map() // "cx,cz" -> lowest section sent
    this.surface = new Map() // "cx,cz" -> section holding the lowest surface block
    this.changed = new Map() // "x,y,z" -> [x, y, z]
    this.grid = new Uint16Array(S * S * S)
  }

  column (cx, cz) { return this.bot.world.getColumn(cx, cz) }

  bounds () {
    const minY = this.bot.game.minY ?? 0
    return [minY >> 4, (minY + (this.bot.game.height ?? 256)) >> 4]
  }

  clear () {
    this.sent.clear()
    this.surface.clear()
    this.changed.clear()
  }

  forget (cx, cz) {
    this.sent.delete(key(cx, cz))
    this.surface.delete(key(cx, cz))
  }

  // Changing a block can also uncover its neighbours, so those are re-sent too.
  blockChanged (pos) {
    const add = (x, y, z) => {
      const low = this.sent.get(key(x >> 4, z >> 4))
      if (low !== undefined && y >> 4 >= low) this.changed.set(x + ',' + y + ',' + z, [x, y, z])
    }
    add(pos.x, pos.y, pos.z)
    for (const [dx, dy, dz] of NEIGHBOURS) add(pos.x + dx, pos.y + dy, pos.z + dz)
  }

  kindAt (x, y, z) {
    const [low, high] = this.bounds()
    if (y >= high * 16) return AIR
    if (y < low * 16) return HIDDEN
    const column = this.column(x >> 4, z >> 4)
    return column ? this.table.of(column.getBlockStateId({ x: x & 15, y, z: z & 15 })) : HIDDEN
  }

  visibleKindAt (x, y, z) {
    const kind = this.kindAt(x, y, z)
    if (kind === AIR || !this.table.isOpaque(kind)) return kind
    for (const [dx, dy, dz] of NEIGHBOURS) if (!this.table.isOpaque(this.kindAt(x + dx, y + dy, z + dz))) return kind
    return HIDDEN
  }

  // [kind, run length] pairs as little-endian u16, in y, z, x order. null when all air.
  encodeSection (cx, sy, cz) {
    const { grid, table } = this
    const centre = this.column(cx, cz)
    const base = sy * 16
    const p = { x: 0, y: 0, z: 0 }
    let any = false
    for (let y = 0; y < 16; y++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          p.x = x; p.y = base + y; p.z = z
          const kind = table.of(centre.getBlockStateId(p))
          if (kind !== AIR) any = true
          grid[at(x, y, z)] = kind
        }
      }
    }
    if (!any) return null
    const wx = cx * 16; const wz = cz * 16
    for (let a = 0; a < 16; a++) {
      for (let b = 0; b < 16; b++) {
        grid[at(-1, a, b)] = this.kindAt(wx - 1, base + a, wz + b)
        grid[at(16, a, b)] = this.kindAt(wx + 16, base + a, wz + b)
        grid[at(b, a, -1)] = this.kindAt(wx + b, base + a, wz - 1)
        grid[at(b, a, 16)] = this.kindAt(wx + b, base + a, wz + 16)
        grid[at(a, -1, b)] = this.kindAt(wx + a, base - 1, wz + b)
        grid[at(a, 16, b)] = this.kindAt(wx + a, base + 16, wz + b)
      }
    }
    const runs = []
    let last = -1; let count = 0
    for (let y = 0; y < 16; y++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          const i = at(x, y, z)
          let kind = grid[i]
          if (kind !== AIR && table.isOpaque(kind) &&
            table.isOpaque(grid[i + 1]) && table.isOpaque(grid[i - 1]) &&
            table.isOpaque(grid[i + S]) && table.isOpaque(grid[i - S]) &&
            table.isOpaque(grid[i + S * S]) && table.isOpaque(grid[i - S * S])) kind = HIDDEN
          if (kind === last) count++
          else {
            if (count) runs.push(last, count)
            last = kind; count = 1
          }
        }
      }
    }
    runs.push(last, count)
    const out = Buffer.allocUnsafe(runs.length * 2)
    for (let i = 0; i < runs.length; i++) out.writeUInt16LE(runs[i], i * 2)
    return out.toString('base64')
  }

  surfaceSection (cx, cz) {
    const k = key(cx, cz)
    if (this.surface.has(k)) return this.surface.get(k)
    const [low, high] = this.bounds()
    const column = this.column(cx, cz)
    let lowest = high * 16
    for (let x = 1; x < 16; x += 4) {
      for (let z = 1; z < 16; z += 4) {
        let y = high * 16 - 1
        while (y > low * 16 && !this.table.isOpaque(this.table.of(column.getBlockStateId({ x, y, z })))) y--
        lowest = Math.min(lowest, y)
      }
    }
    const section = Math.max(low, (lowest - 2) >> 4)
    this.surface.set(k, section)
    return section
  }

  // Produces events for this sync, stopping once the byte or time budget is spent.
  collect (budgetBytes, budgetMs) {
    const events = []
    const pos = this.bot.entity?.position
    if (!pos || !Number.isFinite(pos.x)) return events
    const pcx = Math.floor(pos.x) >> 4; const pcz = Math.floor(pos.z) >> 4; const psy = Math.floor(pos.y) >> 4
    const [low, high] = this.bounds()

    if (this.changed.size) {
      const flat = []
      for (const [x, y, z] of this.changed.values()) flat.push(x, y, z, this.visibleKindAt(x, y, z))
      events.push(['blk', flat])
      this.changed.clear()
    }

    for (const k of [...this.sent.keys()]) {
      const [cx, cz] = k.split(',').map(Number)
      if (Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) > this.radius + 1) {
        this.forget(cx, cz)
        events.push(['unl', cx, cz])
      }
    }

    const wanted = []
    for (let dx = -this.radius; dx <= this.radius; dx++) {
      for (let dz = -this.radius; dz <= this.radius; dz++) wanted.push([dx * dx + dz * dz, pcx + dx, pcz + dz])
    }
    wanted.sort((a, b) => a[0] - b[0])

    const started = performance.now()
    let bytes = 0
    for (const [, cx, cz] of wanted) {
      if (bytes > budgetBytes || performance.now() - started > budgetMs) break
      const known = this.sent.get(key(cx, cz))
      if (known !== undefined && known <= psy - 1) continue
      // All four neighbours must be here, or edges would look like solid walls.
      if (!this.column(cx, cz) || !this.column(cx + 1, cz) || !this.column(cx - 1, cz) || !this.column(cx, cz + 1) || !this.column(cx, cz - 1)) continue
      const floor = Math.max(low, Math.min(this.surfaceSection(cx, cz), psy - 1))
      if (known !== undefined && known <= floor) continue
      const sections = []
      for (let sy = floor; sy < (known ?? high); sy++) {
        const data = this.encodeSection(cx, sy, cz)
        if (data) { sections.push([sy, data]); bytes += data.length }
      }
      this.sent.set(key(cx, cz), floor)
      events.push(['col', cx, cz, floor, sections])
    }
    return events
  }
}

module.exports = { Terrain }
