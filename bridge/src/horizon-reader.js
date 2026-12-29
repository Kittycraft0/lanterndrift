'use strict'
// Reads the shape of far land out of the world folder of the Minecraft server, away from the main thread.
// Of every 4x4 blocks only the height and the look of one column are kept. That is written to a small file
// per region, so each chunk is read once and then again only after it was saved anew.
const fs = require('fs')
const path = require('path')
const os = require('os')
const zlib = require('zlib')

const CELLS = 128 // cells along a region of 512 blocks
const UP = 512 // added to heights, so that 0 can mean "nothing known"
const SIDE = 16 // cells along a tile
const LOOK_AGAIN = 30000
const KEEP = 48 // regions in memory

// Reading NBT -----------------------------------------------------------------
// Only what is needed is taken out; everything else is stepped over.
const SIZES = [0, 1, 2, 4, 8, 4, 8]
function skip (b, type, p) {
  if (type <= 6) return p + SIZES[type]
  if (type === 7) return p + 4 + b.readInt32BE(p)
  if (type === 8) return p + 2 + b.readUInt16BE(p)
  if (type === 11) return p + 4 + b.readInt32BE(p) * 4
  if (type === 12) return p + 4 + b.readInt32BE(p) * 8
  if (type === 9) {
    const inner = b[p]
    let n = b.readInt32BE(p + 1)
    p += 5
    if (inner <= 6) return p + SIZES[inner] * Math.max(0, n)
    while (n-- > 0) p = skip(b, inner, p)
    return p
  }
  if (type === 10) {
    for (let inner = b[p++]; inner !== 0; inner = b[p++]) {
      if (inner === undefined) throw new Error('cut off')
      p = skip(b, inner, p + 2 + (b[p] << 8 | b[p + 1]))
    }
    return p
  }
  throw new Error('not NBT')
}
// Calls take(name, type, position) for each field; it returns where the field ends, or -1 to step over it.
function fields (b, p, take) {
  while (true) {
    const type = b[p++]
    if (type === 0) return p
    if (type === undefined) throw new Error('cut off')
    const length = b.readUInt16BE(p)
    const name = b.latin1Slice(p + 2, p + 2 + length)
    p += 2 + length
    const end = take(name, type, p)
    p = end >= 0 ? end : skip(b, type, p)
  }
}
const text = (b, p) => b.latin1Slice(p + 2, p + 2 + b.readUInt16BE(p))

function readChunk (b) {
  const chunk = { low: -4, full: false, heights: -1, sections: new Map() }
  fields(b, 3 + b.readUInt16BE(1), (name, type, p) => {
    if (name === 'yPos' && type === 3) chunk.low = b.readInt32BE(p)
    else if (name === 'Status' && type === 8) chunk.full = /(^|:)full$/.test(text(b, p))
    else if (name === 'Heightmaps' && type === 10) {
      return fields(b, p, (map, kind, q) => { if (map === 'MOTION_BLOCKING' && kind === 12) chunk.heights = q; return -1 })
    } else if (name === 'sections' && type === 9 && b[p] === 10) {
      let n = b.readInt32BE(p + 1)
      p += 5
      while (n-- > 0) {
        const section = { palette: [], data: -1 }
        let y = 0
        p = fields(b, p, (part, kind, q) => {
          if (part === 'Y') y = b.readInt8(q)
          else if (part === 'block_states' && kind === 10) {
            return fields(b, q, (inside, k, r) => {
              if (inside === 'data' && k === 12) section.data = r
              else if (inside === 'palette' && k === 9) {
                let m = b.readInt32BE(r + 1)
                r += 5
                if (b[r - 5] === 8) { while (m-- > 0) { section.palette.push(text(b, r)); r = skip(b, 8, r) } return r }
                while (m-- > 0) {
                  let called = 'minecraft:air' // blocks without properties are just a name, in a field called ""
                  r = fields(b, r, (f, t, s) => { if ((f === 'Name' || f === 'id' || f === '') && t === 8) called = text(b, s); return -1 })
                  section.palette.push(called)
                }
                return r
              }
              return -1
            })
          }
          return -1
        })
        chunk.sections.set(y, section)
      }
      return p
    }
    return -1
  })
  return chunk
}
// Numbers packed into longs, none of them split over two.
function packed (b, start, bits, index) {
  const per = Math.floor(64 / bits)
  const long = start + 4 + Math.floor(index / per) * 8
  const shift = (index % per) * bits
  const low = b.readUInt32BE(long + 4); const high = b.readUInt32BE(long)
  const value = shift >= 32 ? high >>> (shift - 32) : shift ? (low >>> shift) | (shift + bits > 32 ? high << (32 - shift) : 0) : low
  return value & ((1 << bits) - 1)
}
function blockAt (b, chunk, x, y, z) {
  const section = chunk.sections.get(y >> 4)
  if (!section || !section.palette.length) return 'minecraft:air'
  if (section.data < 0 || section.palette.length === 1) return section.palette[0]
  const bits = Math.max(4, 32 - Math.clz32(section.palette.length - 1))
  return section.palette[packed(b, section.data, bits, (y & 15) * 256 + z * 16 + x)] || 'minecraft:air'
}
const WATERY = /:(kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/
const EMPTY = /:(air|cave_air|void_air)$/

// The 16 cells of a chunk as [height, top, side].
function outline (b) {
  const chunk = readChunk(b)
  if (!chunk.full || chunk.heights < 0) return null
  const longs = b.readInt32BE(chunk.heights)
  const bits = Math.floor(64 / Math.ceil(256 / longs))
  const ground = chunk.low * 16
  const out = []
  for (let cz = 0; cz < 4; cz++) {
    for (let cx = 0; cx < 4; cx++) {
      const columns = []
      for (let i = 0; i < 16; i++) {
        const x = cx * 4 + i % 4; const z = cz * 4 + (i >> 2)
        columns.push([packed(b, chunk.heights, bits, z * 16 + x), x, z])
      }
      columns.sort((p, q) => p[0] - q[0])
      const [h, x, z] = columns[8]
      if (h <= 0) { out.push([0, '', '']); continue }
      const top = ground + h
      const clean = name => WATERY.test(name) ? 'minecraft:water' : name
      const above = clean(blockAt(b, chunk, x, top - 1, z))
      let below = clean(blockAt(b, chunk, x, top - 4, z))
      if (EMPTY.test(below) || below === 'minecraft:water' || above === 'minecraft:water') below = above
      out.push([top + UP, above, below])
    }
  }
  return out
}

// Regions ---------------------------------------------------------------------
class Reader {
  constructor (worldFolder, cacheFolder, rest = () => {}) {
    this.worldFolder = worldFolder
    this.cacheFolder = cacheFolder
    this.rest = rest // called after every chunk that was read, to leave the processor to others
    this.names = ['']
    this.index = new Map([['', 0]])
    this.regions = new Map()
  }

  nameId (name) {
    let id = this.index.get(name)
    if (id === undefined) { id = this.names.length; this.names.push(name); this.index.set(name, id) }
    return id
  }

  region (dimension, rx, rz) {
    const key = `${dimension}/${rx}.${rz}`
    let region = this.regions.get(key)
    if (region) this.regions.delete(key) // comes back as the newest
    else {
      region = { key, file: path.join(this.worldFolder, 'dimensions', ...dimension.split(':'), 'region', `r.${rx}.${rz}.mca`), saved: path.join(this.cacheFolder, dimension.replace(':', '_'), `r.${rx}.${rz}.bin`), head: null, looked: 0, dirty: false, stamps: new Uint32Array(1024), h: new Uint16Array(CELLS * CELLS), top: new Uint16Array(CELLS * CELLS), side: new Uint16Array(CELLS * CELLS) }
      this.load(region)
    }
    this.regions.set(key, region)
    if (this.regions.size > KEEP) {
      const [oldest, old] = this.regions.entries().next().value
      this.save(old)
      this.regions.delete(oldest)
    }
    if (Date.now() - region.looked > LOOK_AGAIN) {
      region.looked = Date.now()
      region.head = null
      try {
        const fd = fs.openSync(region.file, 'r')
        try { const head = Buffer.alloc(8192); if (fs.readSync(fd, head, 0, 8192, 0) === 8192) region.head = head } finally { fs.closeSync(fd) }
      } catch { /* nobody has been there yet */ }
    }
    return region
  }

  load (region) {
    try {
      const data = zlib.inflateSync(fs.readFileSync(region.saved))
      const length = data.readUInt32LE(0)
      const ids = JSON.parse(data.toString('utf8', 4, 4 + length)).map(name => this.nameId(name))
      let p = 4 + length
      for (let i = 0; i < 1024; i++, p += 4) region.stamps[i] = data.readUInt32LE(p)
      for (let i = 0; i < CELLS * CELLS; i++, p += 6) {
        region.h[i] = data.readUInt16LE(p)
        region.top[i] = ids[data.readUInt16LE(p + 2)]
        region.side[i] = ids[data.readUInt16LE(p + 4)]
      }
    } catch { region.stamps.fill(0) /* no such file, or a broken one: read the world again */ }
  }

  save (region) {
    if (!region.dirty) return
    region.dirty = false
    const names = []; const local = new Map()
    const of = id => { let n = local.get(id); if (n === undefined) { n = names.length; names.push(this.names[id]); local.set(id, n) } return n }
    const cells = Buffer.alloc(CELLS * CELLS * 6)
    for (let i = 0; i < CELLS * CELLS; i++) {
      cells.writeUInt16LE(region.h[i], i * 6); cells.writeUInt16LE(of(region.top[i]), i * 6 + 2); cells.writeUInt16LE(of(region.side[i]), i * 6 + 4)
    }
    const list = Buffer.from(JSON.stringify(names)); const size = Buffer.alloc(4); size.writeUInt32LE(list.length)
    const stamps = Buffer.alloc(4096); region.stamps.forEach((s, i) => stamps.writeUInt32LE(s, i * 4))
    try {
      fs.mkdirSync(path.dirname(region.saved), { recursive: true })
      fs.writeFileSync(region.saved + '.new', zlib.deflateSync(Buffer.concat([size, list, stamps, cells]), { level: 3 }))
      fs.renameSync(region.saved + '.new', region.saved)
    } catch (err) { console.error(`The far land could not be kept: ${err.message}`) }
  }

  saveAll () { for (const region of this.regions.values()) this.save(region) }

  // Makes sure the chunk's cells are as new as the world file.
  refresh (region, cx, cz) {
    const i = (cz & 31) * 32 + (cx & 31)
    const place = region.head ? region.head.readUInt32BE(i * 4) : 0
    if (!place) return
    const stamp = region.head.readUInt32BE(4096 + i * 4) || 1
    if (region.stamps[i] === stamp) return
    let cells = null
    try {
      const raw = Buffer.alloc((place & 255) * 4096)
      const fd = fs.openSync(region.file, 'r')
      try { fs.readSync(fd, raw, 0, raw.length, (place >>> 8) * 4096) } finally { fs.closeSync(fd) }
      const length = raw.readUInt32BE(0); const how = raw[4]
      const body = raw.subarray(5, 4 + length)
      cells = outline(how === 2 ? zlib.inflateSync(body) : how === 1 ? zlib.gunzipSync(body) : body)
    } catch { return } finally { this.rest() } // perhaps it was being written just now; the next look gets it
    region.stamps[i] = stamp
    region.dirty = true
    if (!cells) return
    const from = (cz & 31) * 4 * CELLS + (cx & 31) * 4
    cells.forEach(([h, top, side], n) => {
      const at = from + (n >> 2) * CELLS + n % 4
      region.h[at] = h; region.top[at] = this.nameId(top); region.side[at] = this.nameId(side)
    })
  }

  // One tile: 16x16 cells of 4, 8 or 16 blocks (level 0, 1, 2), with the heights of one more cell all around.
  // null when nothing is known there.
  tile (dimension, level, tx, tz) {
    const size = 1 << level // small cells along one of the tile's
    const heights = new Uint16Array((SIDE + 2) ** 2)
    const names = []; const local = new Map()
    const of = id => { let n = local.get(id); if (n === undefined) { n = names.length; if (n > 254) return 0; names.push(this.names[id].replace(/^minecraft:/, '')); local.set(id, n) } return n }
    const looks = Buffer.alloc(SIDE * SIDE * 2)
    // Chunk by chunk first, so each is looked at once.
    const x0 = (tx * SIDE - 1) * size; const z0 = (tz * SIDE - 1) * size; const span = (SIDE + 2) * size
    for (let cz = z0 >> 2; cz <= (z0 + span - 1) >> 2; cz++) {
      for (let cx = x0 >> 2; cx <= (x0 + span - 1) >> 2; cx++) this.refresh(this.region(dimension, cx >> 5, cz >> 5), cx, cz)
    }
    let any = false
    const found = []
    for (let z = 0; z < SIDE + 2; z++) {
      for (let x = 0; x < SIDE + 2; x++) {
        found.length = 0
        for (let j = 0; j < size; j++) {
          for (let i = 0; i < size; i++) {
            const ax = x0 + x * size + i; const az = z0 + z * size + j
            const region = this.regions.get(`${dimension}/${ax >> 7}.${az >> 7}`)
            const at = (az & 127) * CELLS + (ax & 127)
            if (region && region.h[at]) found.push([region.h[at], region.top[at], region.side[at]])
          }
        }
        if (found.length * 2 < size * size) continue
        found.sort((p, q) => p[0] - q[0])
        const [h, top, side] = found[found.length >> 1]
        heights[z * (SIDE + 2) + x] = h
        if (x > 0 && z > 0 && x <= SIDE && z <= SIDE) {
          any = true
          const at = ((z - 1) * SIDE + x - 1) * 2
          looks[at] = of(top); looks[at + 1] = of(side)
        }
      }
    }
    return any ? { names, data: Buffer.concat([Buffer.from(heights.buffer), looks]) } : null
  }
}

module.exports = { Reader, SIDE, UP }

// As a worker ------------------------------------------------------------------
const { parentPort, workerData } = require('worker_threads')
if (parentPort && workerData?.horizon) {
  try { os.setPriority(0, 10) } catch { /* not allowed here */ }
  // Works at most half of the time, as the Minecraft server runs on the same machine.
  const pause = new Int32Array(new SharedArrayBuffer(4))
  let since = performance.now()
  const reader = new Reader(workerData.horizon.world, workerData.horizon.cache, () => {
    const busy = performance.now() - since
    if (busy > 10) { Atomics.wait(pause, 0, 0, Math.min(12, busy)); since = performance.now() }
  })
  let saving = null; let saved = Date.now()
  const save = () => { clearTimeout(saving); saving = null; saved = Date.now(); reader.saveAll() }
  parentPort.on('message', ({ id, dimension, level, tx, tz }) => {
    since = performance.now()
    let result = null
    try { result = reader.tile(dimension, level, tx, tz) } catch (err) { console.error(`Far land: ${err.message}`) }
    parentPort.postMessage({ id, result })
    saving ??= setTimeout(save, 10000)
    if (Date.now() - saved > 20000) save() // the timer has to wait while there is a lot to read
  })
}
