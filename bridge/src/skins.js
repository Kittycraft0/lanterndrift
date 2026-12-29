'use strict'
// Fetches the skins players wear and turns them into plain 64x64 pixels for Roblox.
// Skins are only ever read from Minecraft's skin host, whatever address the server names.
const zlib = require('zlib')
const crypto = require('crypto')
// Fingerprints of the game's own nine characters. Their art is not ours to show; those players get a look of our own.
const BUILT_IN = new Set(require('./default-skins.json'))

const HOST = /^https?:\/\/textures\.minecraft\.net\/texture\/([0-9a-f]{20,80})$/
const KEEP = 300
const cache = new Map() // hash -> { state, data }

// Reads the PNG kinds skins come in: 8 bits, not interlaced, with or without a palette.
function readPng (file) {
  if (file.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let at = 8; let head = null; let palette = null; let clear = null; const parts = []
  while (at + 8 <= file.length) {
    const size = file.readUInt32BE(at); const name = file.toString('latin1', at + 4, at + 8); const body = file.subarray(at + 8, at + 8 + size)
    if (name === 'IHDR') head = { w: body.readUInt32BE(0), h: body.readUInt32BE(4), depth: body[8], type: body[9], interlace: body[12] }
    else if (name === 'PLTE') palette = body
    else if (name === 'tRNS') clear = body
    else if (name === 'IDAT') parts.push(body)
    else if (name === 'IEND') break
    at += size + 12
  }
  if (!head || head.w !== 64 || (head.h !== 64 && head.h !== 32) || head.interlace) throw new Error('not a skin')
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[head.type]
  if (!channels || (head.depth !== 8 && head.type !== 3 && head.type !== 0)) throw new Error('unknown PNG kind')
  const line = Math.ceil(head.w * channels * head.depth / 8); const step = Math.max(1, channels * head.depth >> 3)
  const raw = zlib.inflateSync(Buffer.concat(parts), { maxOutputLength: 200000 })
  if (raw.length < (line + 1) * head.h) throw new Error('short PNG')
  const rows = Buffer.alloc(line * head.h)
  for (let y = 0; y < head.h; y++) {
    const filter = raw[y * (line + 1)]
    for (let i = 0; i < line; i++) {
      const a = i >= step ? rows[y * line + i - step] : 0
      const b = y ? rows[(y - 1) * line + i] : 0
      const c = y && i >= step ? rows[(y - 1) * line + i - step] : 0
      const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c)
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]
      rows[y * line + i] = raw[y * (line + 1) + 1 + i] + guess
    }
  }
  const out = Buffer.alloc(64 * 64 * 4)
  for (let y = 0; y < head.h; y++) {
    for (let x = 0; x < 64; x++) {
      const o = (y * 64 + x) * 4
      if (channels === 1) {
        const bit = x * head.depth
        const v = (rows[y * line + (bit >> 3)] >> (8 - head.depth - bit % 8)) & ((1 << head.depth) - 1)
        if (palette) { palette.copy(out, o, v * 3, v * 3 + 3); out[o + 3] = clear && v < clear.length ? clear[v] : 255 } else out.fill(v * 255 / ((1 << head.depth) - 1), o, o + 3).fill(255, o + 3, o + 4)
      } else {
        const i = y * line + x * channels
        if (channels === 2) out.fill(rows[i], o, o + 3)
        else rows.copy(out, o, i, i + 3)
        out[o + 3] = channels === 4 ? rows[i + 3] : channels === 2 ? rows[i + 1] : 255
      }
    }
  }
  if (head.h === 32) { // an old skin: both arms and both legs share one picture
    for (let y = 0; y < 16; y++) {
      out.copy(out, ((48 + y) * 64 + 16) * 4, ((16 + y) * 64) * 4, ((16 + y) * 64 + 16) * 4)
      out.copy(out, ((48 + y) * 64 + 32) * 4, ((16 + y) * 64 + 40) * 4, ((16 + y) * 64 + 56) * 4)
    }
  }
  // Only the outer layer may be see-through.
  const solid = [[0, 0, 32, 16], [0, 16, 56, 32], [16, 48, 48, 64]]
  for (const [x0, y0, x1, y1] of solid) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out[(y * 64 + x) * 4 + 3] = 255
  return out
}

// Gives see-through pixels the colour of a neighbour. Otherwise the edges of the outer layer look dark.
function spread (pixels) {
  for (let round = 0; round < 6; round++) {
    const from = Buffer.from(pixels)
    for (let i = 0; i < 4096; i++) {
      if (from[i * 4 + 3] || from[i * 4] || from[i * 4 + 1] || from[i * 4 + 2]) continue
      for (const step of [-1, 1, -64, 64]) {
        const j = i + step
        if (j < 0 || j > 4095 || (Math.abs(step) === 1 && (j >> 6) !== (i >> 6))) continue
        if (from[j * 4 + 3] || from[j * 4] || from[j * 4 + 1] || from[j * 4 + 2]) { from.copy(pixels, i * 4, j * 4, j * 4 + 3); break }
      }
    }
  }
  return pixels
}

function hashOf (url) {
  const found = HOST.exec(String(url || ''))
  return found ? found[1] : null
}

// Gives { data } once the skin is there, null while it is loading or when it cannot be used.
function skin (hash) {
  let entry = cache.get(hash)
  if (!entry || (entry.state === 'failed' && Date.now() > entry.again)) {
    entry = { state: 'loading', data: null }
    cache.set(hash, entry)
    if (cache.size > KEEP) cache.delete(cache.keys().next().value)
    fetch('https://textures.minecraft.net/texture/' + hash, { signal: AbortSignal.timeout(10000), redirect: 'error' })
      .then(async answer => {
        if (!answer.ok || Number(answer.headers.get('content-length') || 0) > 100000) throw new Error('refused')
        const pixels = readPng(Buffer.from(await answer.arrayBuffer()))
        for (let i = 0; i < pixels.length; i += 4) if (!pixels[i + 3]) pixels.fill(0, i, i + 3)
        if (BUILT_IN.has(crypto.createHash('sha1').update(pixels).digest('hex'))) throw new Error('built in')
        entry.data = spread(pixels).toString('base64')
        entry.state = 'ready'
      })
      .catch(() => { entry.state = 'failed'; entry.again = Date.now() + 60000 })
  }
  return entry.state === 'ready' ? entry : null
}

// The front of the head with the hat on it, eight by eight, six hex digits a pixel.
function face (entry) {
  if (!entry.face) {
    const pixels = Buffer.from(entry.data, 'base64')
    let out = ''
    for (let y = 8; y < 16; y++) {
      for (let x = 8; x < 16; x++) {
        const hat = (y * 64 + x + 32) * 4; const head = (y * 64 + x) * 4
        const i = pixels[hat + 3] > 127 ? hat : head
        out += pixels.toString('hex', i, i + 3)
      }
    }
    entry.face = out
  }
  return entry.face
}

module.exports = { skin, face, hashOf, readPng }
