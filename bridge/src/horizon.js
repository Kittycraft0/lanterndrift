'use strict'
// Land further away than the chunks a player gets: a simplified picture of it, read from the world folder.
// Needs "worldFolder" in config.json; without it nobody sees further than before.
const path = require('path')
const { Worker } = require('worker_threads')
const { SIDE } = require('./horizon-reader')

const CELL = 4 // blocks along a cell of level 0
const TOP = 2 // the coarsest level
const NEARER = [0, 144, 448] // a tile of this level is split when the player is closer than this many blocks
const MOST = 64 // chunks
const REMEMBER = 5 * 60000
const width = level => SIDE * CELL << level

// Which tiles show the land around a place: small cells near it, large ones far away.
function around (x, z, chunks) {
  const reach = chunks * 16
  const out = []
  const visit = (level, tx, tz) => {
    const w = width(level)
    const away = Math.max(tx * w - x, x - (tx + 1) * w, tz * w - z, z - (tz + 1) * w, 0)
    if (away >= reach) return
    if (level > 0 && away < NEARER[level]) {
      for (let i = 0; i < 4; i++) visit(level - 1, tx * 2 + i % 2, tz * 2 + (i >> 1))
    } else out.push({ level, tx, tz, away, key: `${level},${tx},${tz}` })
  }
  const w = width(TOP)
  for (let tz = Math.floor((z - reach) / w); tz * w < z + reach; tz++) {
    for (let tx = Math.floor((x - reach) / w); tx * w < x + reach; tx++) visit(TOP, tx, tz)
  }
  return out.sort((a, b) => a.away - b.away)
}

const overlap = (a, b) => {
  const [small, big] = a.level < b.level ? [a, b] : [b, a]
  const by = big.level - small.level
  return small.tx >> by === big.tx && small.tz >> by === big.tz
}

// Reads tiles for everybody and remembers them for a while.
class Horizon {
  constructor (worldFolder, cacheFolder = path.join(__dirname, '..', 'horizon')) {
    this.folders = { world: worldFolder, cache: cacheFolder }
    this.worker = null
    this.asked = new Map() // id -> key
    this.tiles = new Map() // key -> { at, result, waiting }
    this.next = 0
  }

  // Answers through then(result); null means nothing is known there.
  get (dimension, level, tx, tz, then) {
    const key = `${dimension}|${level},${tx},${tz}`
    const known = this.tiles.get(key)
    if (known?.waiting) { known.waiting.push(then); return }
    if (known && Date.now() - known.at < REMEMBER) { then(known.result); return }
    if (!this.worker) this.start()
    const id = this.next++
    this.tiles.set(key, { at: 0, result: null, waiting: [then] })
    this.asked.set(id, key)
    this.worker.postMessage({ id, dimension, level, tx, tz })
  }

  start () {
    const worker = this.worker = new Worker(path.join(__dirname, 'horizon-reader.js'), { workerData: { horizon: this.folders }, resourceLimits: { maxOldGenerationSizeMb: 160 } })
    worker.unref()
    worker.on('message', ({ id, result }) => this.answer(id, result && { names: result.names, data: Buffer.from(result.data).toString('base64') }))
    worker.on('error', err => console.error(`Far land: ${err.message}`))
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = null
      for (const id of [...this.asked.keys()]) this.answer(id, null)
    })
  }

  answer (id, result) {
    const key = this.asked.get(id)
    this.asked.delete(id)
    const tile = this.tiles.get(key)
    if (!tile) return
    this.tiles.set(key, { at: Date.now(), result, waiting: null })
    for (const then of tile.waiting || []) then(result)
    if (this.tiles.size > 3000) for (const [old, t] of this.tiles) if (!t.waiting) { this.tiles.delete(old); if (this.tiles.size <= 2500) break }
  }

  stop () { this.worker?.terminate(); this.worker = null }
}

// What one player sees of it.
class FarView {
  constructor (horizon, kindOf) {
    this.horizon = horizon
    this.kindOf = kindOf // block name -> kind
    this.dimension = ''
    this.chunks = 0
    this.sent = new Map() // key -> tile the player has
    this.ready = [] // events for the next answer
    this.pending = new Set()
    this.turn = 0
    this.centre = null
  }

  setDimension (name) {
    this.dimension = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(name) && !name.includes('..') && !name.includes('nether') ? name : ''
    this.clear()
  }

  clear () {
    this.turn++
    this.sent.clear(); this.pending.clear()
    this.ready = []
    this.centre = null
  }

  setChunks (n) {
    const chunks = Number.isFinite(n) ? Math.min(MOST, Math.max(0, Math.round(n))) : 0
    if (chunks !== this.chunks) { this.chunks = chunks; this.centre = null }
  }

  // The events for this answer. near: how many chunks the player gets in full.
  collect (x, z, near) {
    const show = this.dimension && this.chunks > near
    if (!show && !this.sent.size) return []
    if (!this.centre || Math.abs(x - this.centre[0]) > 24 || Math.abs(z - this.centre[1]) > 24) {
      this.centre = [x, z]
      this.wanted = show ? around(x, z, this.chunks) : []
      this.wantedKeys = new Set(this.wanted.map(t => t.key))
    }
    for (const tile of this.wanted) {
      if (this.pending.size >= 6 || this.ready.length >= 12) break
      if (this.sent.has(tile.key) || this.pending.has(tile.key)) continue
      this.pending.add(tile.key)
      const turn = this.turn
      this.horizon.get(this.dimension, tile.level, tile.tx, tile.tz, result => {
        if (turn !== this.turn) return
        this.pending.delete(tile.key)
        if (!this.wantedKeys.has(tile.key)) return
        this.sent.set(tile.key, { ...tile, empty: !result })
        if (result) this.ready.push(['far', tile.level, tile.tx, tile.tz, result.names.map(this.kindOf), result.data])
      })
    }
    // Old tiles go when everything that takes their place has arrived.
    const missing = this.wanted.filter(t => !this.sent.has(t.key))
    const events = this.ready
    this.ready = []
    for (const [key, tile] of this.sent) {
      if (this.wantedKeys.has(key) || missing.some(t => overlap(t, tile))) continue
      this.sent.delete(key)
      if (!tile.empty) events.push(['farx', tile.level, tile.tx, tile.tz])
    }
    return events
  }
}

module.exports = { Horizon, FarView, around, width, MOST }
