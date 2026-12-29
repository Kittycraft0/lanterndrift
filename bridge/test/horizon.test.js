'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')
const { Reader, UP } = require('../src/horizon-reader')
const { Horizon, FarView, around, width } = require('../src/horizon')

// A tiny writer of world files, with names written in all the ways Minecraft has used.
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b }
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b }
const string = s => Buffer.concat([u16(s.length), Buffer.from(s)])
const field = (type, name, body) => Buffer.concat([Buffer.from([type]), string(name), body])
const END = Buffer.from([0])
const longs = (values, bits) => {
  const per = Math.floor(64 / bits); const out = Array(Math.ceil(values.length / per)).fill(0n)
  values.forEach((v, i) => { out[Math.floor(i / per)] |= BigInt(v) << BigInt(i % per * bits) })
  const b = Buffer.alloc(out.length * 8); out.forEach((v, i) => b.writeBigUInt64BE(v, i * 8))
  return Buffer.concat([i32(out.length), b])
}
// The ground is at height 65 + the column's x in the chunk; stone below, one block of grass on top.
function chunk (style) {
  const heights = []; const sections = []
  for (let i = 0; i < 256; i++) heights.push(64 + 65 + i % 16)
  const entry = name => style === 'old' ? Buffer.concat([field(8, 'Name', string(name)), END]) : style === 'new' ? Buffer.concat([field(8, '', string(name)), END]) : Buffer.concat([field(10, 'properties', Buffer.concat([field(8, 'snowy', string('false')), END])), field(8, 'id', string(name)), END])
  for (let sy = -4; sy < 8; sy++) {
    const data = []
    for (let i = 0; i < 4096; i++) { const y = sy * 16 + (i >> 8); const top = 64 + i % 16; data.push(y > top ? 0 : y === top ? 1 : 2) }
    const palette = Buffer.concat([Buffer.from([10]), i32(3), entry('minecraft:air'), entry('minecraft:grass_block'), entry('minecraft:stone')])
    sections.push(Buffer.concat([field(10, 'block_states', Buffer.concat([field(12, 'data', longs(data, 4)), field(9, 'palette', palette), END])), field(1, 'Y', Buffer.from([sy & 255])), END]))
  }
  return Buffer.concat([Buffer.from([10]), string(''), field(3, 'yPos', i32(-4)), field(8, 'Status', string('minecraft:full')), field(9, 'sections', Buffer.concat([Buffer.from([10]), i32(sections.length), ...sections])),
    field(10, 'Heightmaps', Buffer.concat([field(12, 'MOTION_BLOCKING', longs(heights, 9)), END])), END])
}
function world (t, chunks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const folder = path.join(root, 'world', 'dimensions', 'minecraft', 'overworld', 'region')
  fs.mkdirSync(folder, { recursive: true })
  const head = Buffer.alloc(8192); const body = []; let at = 2
  for (const [cx, cz, style] of chunks) {
    const packed = zlib.deflateSync(chunk(style)); const size = Math.ceil((packed.length + 5) / 4096)
    const sector = Buffer.alloc(size * 4096); sector.writeUInt32BE(packed.length + 1); sector[4] = 2; packed.copy(sector, 5)
    head.writeUInt32BE(at << 8 | size, (cz * 32 + cx) * 4); head.writeUInt32BE(77, 4096 + (cz * 32 + cx) * 4)
    at += size; body.push(sector)
  }
  fs.writeFileSync(path.join(folder, 'r.0.0.mca'), Buffer.concat([head, ...body]))
  return root
}
const heightsOf = tile => new Uint16Array(tile.data.buffer.slice(tile.data.byteOffset, tile.data.byteOffset + 648))

test('far land is read from the world, and again from what was kept', t => {
  const root = world(t, [[0, 0, 'old'], [1, 0, 'new'], [2, 0, 'newest']])
  const open = () => new Reader(path.join(root, 'world'), path.join(root, 'cache'))
  const reader = open()
  const check = tile => {
    assert.deepEqual([...tile.names], ['grass_block', 'stone'])
    const h = heightsOf(tile)
    // Row 1 is the first of the tile itself: four cells for each of the three chunks, then nothing.
    assert.deepEqual([...h.slice(18, 36)].map(v => v && v - UP), [0, 67, 71, 75, 79, 67, 71, 75, 79, 67, 71, 75, 79, 0, 0, 0, 0, 0])
    assert.deepEqual([...tile.data.subarray(648, 650)], [0, 1])
  }
  check(reader.tile('minecraft:overworld', 0, 0, 0))
  assert.equal(reader.tile('minecraft:overworld', 0, 5, 5), null)
  assert.equal(reader.tile('minecraft:nowhere', 0, 0, 0), null)
  reader.saveAll()
  fs.truncateSync(path.join(root, 'world', 'dimensions', 'minecraft', 'overworld', 'region', 'r.0.0.mca'), 8192) // only the times are left
  check(open().tile('minecraft:overworld', 0, 0, 0))
})

test('tiles cover everything in sight exactly once', () => {
  for (const [x, z, chunks] of [[0, 0, 32], [-1234.5, 777, 32], [100, -5000, 64], [3, 3, 8]]) {
    const tiles = around(x, z, chunks)
    for (let i = 0; i < 400; i++) {
      const px = x + (Math.random() * 2 - 1) * chunks * 15.9; const pz = z + (Math.random() * 2 - 1) * chunks * 15.9
      const over = tiles.filter(t => Math.floor(px / width(t.level)) === t.tx && Math.floor(pz / width(t.level)) === t.tz)
      assert.equal(over.length, 1)
    }
    assert.ok(tiles.length < 260, String(tiles.length))
  }
})

test('a player gets tiles, and loses old ones only when new ones are there', () => {
  let answers = []
  const view = new FarView({ get: (d, l, x, z, then) => answers.push(then) }, name => name.length)
  const tile = { names: ['stone'], data: 'x' }
  const have = new Set()
  const step = (x, z) => { for (const [type, l, tx, tz] of view.collect(x, z, 4)) { const k = `${l},${tx},${tz}`; if (type === 'far') { assert.ok(!have.has(k)); have.add(k) } else assert.ok(have.delete(k)) } }
  const settle = (x, z) => { for (let i = 0; i < 60; i++) { step(x, z); const now = answers; answers = []; now.forEach(then => then(tile)) } }
  view.setDimension('minecraft:overworld')
  settle(0, 0); assert.equal(have.size, 0) // did not ask to see further
  view.setChunks(32)
  settle(0, 0)
  assert.deepEqual([...have].sort(), around(0, 0, 32).map(t => t.key).sort())
  const before = have.size
  step(300, 0); step(300, 0)
  const gone = around(0, 0, 32).filter(t => !have.has(t.key))
  assert.ok(gone.length > 0 && gone.length < before)
  for (const t of gone) assert.ok(!around(300, 0, 32).some(n => n.key !== t.key && Math.max(Math.abs((n.tx + 0.5) * width(n.level) - (t.tx + 0.5) * width(t.level)), Math.abs((n.tz + 0.5) * width(n.level) - (t.tz + 0.5) * width(t.level))) < (width(n.level) + width(t.level)) / 2), t.key)
  settle(300, 0)
  assert.deepEqual([...have].sort(), around(300, 0, 32).map(t => t.key).sort())
  view.setChunks(4)
  settle(300, 0)
  assert.equal(have.size, 0)
  view.setDimension('minecraft:../../etc'); assert.equal(view.dimension, '')
  view.setDimension('minecraft:the_nether'); assert.equal(view.dimension, '')
})

test('the worker answers', async t => {
  const root = world(t, [[0, 0, 'new']])
  const horizon = new Horizon(path.join(root, 'world'), path.join(root, 'cache'))
  t.after(() => horizon.stop())
  const ask = () => new Promise(resolve => horizon.get('minecraft:overworld', 0, 0, 0, resolve))
  const [a, b] = await Promise.all([ask(), ask()])
  assert.equal(a, b)
  assert.equal(Buffer.from(a.data, 'base64').length, 648 + 512)
})
