'use strict'
// End-to-end: fake Roblox server -> bridge -> a small server speaking the real 1.21.4 protocol.
const test = require('node:test')
const assert = require('node:assert')
const mc = require('minecraft-protocol')
const { Vec3 } = require('vec3')
const { createBridge } = require('../src/server')
const { DEFAULTS } = require('../src/config')
const { minecraftName, readable } = require('../src/session')

const VERSION = '1.21.4'
const MC_PORT = 39517
const registry = require('prismarine-registry')(VERSION)
const Chunk = require('prismarine-chunk')(registry)
const state = name => registry.blocksByName[name].defaultState
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function flatChunk () {
  const chunk = new Chunk({ minY: -64, worldHeight: 384 })
  const p = new Vec3(0, 0, 0)
  for (p.x = 0; p.x < 16; p.x++) {
    for (p.z = 0; p.z < 16; p.z++) {
      for (p.y = 40; p.y < 63; p.y++) chunk.setBlockStateId(p, state('stone'))
      p.y = 63
      chunk.setBlockStateId(p, state('grass_block'))
    }
  }
  return chunk
}

function startMinecraft () {
  const seen = { positions: [], digs: [], places: [], chats: [], slots: [], names: [] }
  const server = mc.createServer({ 'online-mode': false, port: MC_PORT, host: '127.0.0.1', version: VERSION, enforceSecureProfile: false })
  const chunk = flatChunk()
  const light = chunk.dumpLight()
  server.on('playerJoin', client => {
    seen.names.push(client.username)
    seen.client = client
    client.on('error', () => {})
    client.write('login', { ...registry.loginPacket, entityId: 1, viewDistance: 4, enforcesSecureChat: false })
    for (let x = -4; x <= 4; x++) {
      for (let z = -4; z <= 4; z++) {
        client.write('map_chunk', { x, z, heightmaps: { type: 'compound', name: '', value: {} }, chunkData: chunk.dump(), blockEntities: [], ...light })
      }
    }
    client.write('position', { teleportId: 1, x: 8.5, y: 64, z: 8.5, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} })
    client.write('update_health', { health: 20, food: 20, foodSaturation: 5 })
    for (const name of ['position', 'position_look']) client.on(name, p => seen.positions.push([p.x, p.y, p.z]))
    client.on('block_dig', p => {
      seen.digs.push(p.status)
      if (p.status === 2) client.write('block_change', { location: p.location, type: 0 })
    })
    client.on('block_place', p => {
      seen.places.push(p)
      client.write('block_change', { location: { ...p.location, y: p.location.y + 1 }, type: state('oak_planks') })
    })
    client.on('chat_message', p => seen.chats.push(p.message))
    client.on('held_item_slot', p => seen.slots.push(p.slotId))
  })
  return { server, seen }
}

class FakeRoblox {
  constructor (url, key) { Object.assign(this, { url, key, no: 0, kindEpoch: '', kinds: [], out: [], columns: new Map(), blocks: new Map(), log: [] }) }

  body () {
    return JSON.stringify({ server: 'job', no: ++this.no, kindEpoch: this.kindEpoch, kindCount: this.kinds.length, players: { 42: { name: 'Tester', out: this.out.splice(0) } } })
  }

  async post (body, key = this.key) {
    return fetch(this.url + '/sync', { method: 'POST', headers: { 'x-bridge-key': key, 'content-type': 'application/json' }, body })
  }

  async sync () {
    const reply = await (await this.post(this.body())).json()
    if (reply.kindEpoch !== this.kindEpoch) { this.kinds = []; this.kindEpoch = reply.kindEpoch }
    assert.strictEqual(reply.kindFrom, this.kinds.length)
    this.kinds.push(...reply.kinds)
    for (const event of reply.players[42]) {
      this.log.push(event)
      if (event[0] === 'tp') this.epoch = event[1]
      if (event[0] === 'col') for (const [sy, data] of event[4]) this.columns.set(`${event[1]},${sy},${event[2]}`, data)
      if (event[0] === 'blk') for (let i = 0; i < event[1].length; i += 4) this.blocks.set(event[1].slice(i, i + 3).join(), event[1][i + 3])
    }
    return reply
  }

  async until (what, check) {
    for (let i = 0; i < 100; i++) {
      await this.sync()
      if (check()) return
      await sleep(60)
    }
    assert.fail(`Timed out waiting for: ${what}. Last events: ${JSON.stringify(this.log.filter(e => e[0] !== 'col').slice(-6)).slice(0, 900)}`)
  }
}

function decode (data) {
  const bytes = Buffer.from(data, 'base64')
  const out = []
  for (let i = 0; i < bytes.length; i += 4) for (let n = bytes.readUInt16LE(i + 2); n > 0; n--) out.push(bytes.readUInt16LE(i))
  return out
}

test('names and kick reasons', () => {
  assert.strictEqual(minecraftName('', 'FifteenLetters1', 7, 15), 'FifteenLetters1')
  assert.strictEqual(minecraftName('', 'SixteenLetters12', 7, 15).length, 15) // room for the proxy's mark
  assert.strictEqual(minecraftName('rb_', 'Bob', 5), 'rb_Bob')
  const long = minecraftName('rb_', 'AVeryLongRobloxName1', 123456789)
  assert.ok(long.length <= 16)
  assert.notStrictEqual(long, minecraftName('rb_', 'AVeryLongRobloxName2', 123456790))
  assert.strictEqual(readable('{"text":"Banned","extra":[{"text":"for fun"}]}'), 'Banned for fun')
})

test('a Roblox player can join, see, move, dig, build and chat', { timeout: 60000 }, async t => {
  const { server: minecraft, seen } = startMinecraft()
  await new Promise(resolve => minecraft.once('listening', resolve))
  const bridge = createBridge({ ...DEFAULTS, host: '127.0.0.1', port: MC_PORT, key: 'test-key', viewDistance: 2, serverLabel: 'test', debug: true })
  await new Promise(resolve => bridge.server.listen(0, '127.0.0.1', resolve))
  t.after(() => { bridge.stop(); minecraft.close() })
  const roblox = new FakeRoblox(`http://127.0.0.1:${bridge.server.address().port}`, 'test-key')

  assert.strictEqual((await roblox.post('{}', 'wrong')).status, 401)

  await roblox.until('playing', () => roblox.log.some(e => e[0] === 'status' && e[1] === 'playing'))
  assert.deepStrictEqual(seen.names, ['rb_Tester'])
  await roblox.until('25 columns', () => roblox.log.filter(e => e[0] === 'col').length >= 25)

  // Terrain: the grass surface is visible, everything below it is masked.
  const section = decode(roblox.columns.get('0,3,0'))
  assert.strictEqual(section.length, 4096)
  const grass = roblox.kinds[section[15 * 256]]
  assert.strictEqual(grass.n, 'Grass Block')
  assert.strictEqual(roblox.kinds[section[14 * 256]].n, 'Rock')
  assert.ok(!roblox.columns.has('0,4,0'), 'empty sky is not sent')

  // Movement is replayed tick by tick; moves from before a teleport are ignored.
  roblox.out.push(['mv', roblox.epoch - 1, [[500, 64, 500, 0, 0, 1]]])
  roblox.out.push(['mv', roblox.epoch, [[8.7, 64, 8.5, 0, 0, 1], [8.9, 64, 8.5, 0, 0, 1], [9.1, 64, 8.5, 0, 0, 1]]])
  await roblox.until('movement', () => seen.positions.some(p => p[0] === 9.1))
  assert.ok(seen.positions.some(p => p[0] === 8.7) && seen.positions.some(p => p[0] === 8.9))
  assert.ok(!seen.positions.some(p => p[0] === 500))

  // Digging removes the block and reveals the stone underneath.
  roblox.out.push(['dig', 9, 63, 9, 1])
  await roblox.until('dig', () => roblox.blocks.get('9,63,9') === 0)
  assert.deepStrictEqual(seen.digs, [0, 2])
  assert.strictEqual(roblox.kinds[roblox.blocks.get('9,62,9')].n, 'Stone')

  // Building out of reach is refused, in reach is sent on.
  roblox.out.push(['use', 60, 63, 9, 1, 0.5, 1, 0.5], ['use', 7, 63, 9, 1, 0.5, 1, 0.5])
  await roblox.until('placed block', () => roblox.kinds[roblox.blocks.get('7,64,9')]?.n === 'Oak Planks')
  assert.strictEqual(seen.places.length, 1)

  roblox.out.push(['say', 'hello from roblox'], ['slot', 3])
  await roblox.until('chat and slot', () => seen.chats.includes('hello from roblox') && seen.slots.includes(3))

  seen.client.write('system_chat', { content: { type: 'string', value: 'welcome!' }, isActionBar: false })
  await roblox.until('server chat', () => roblox.log.some(e => e[0] === 'chat' && e[1] === 'welcome!'))
  // Lines where somebody talks are marked, even when they arrive as plain system lines.
  for (const line of ['<Sam> hi', '[Discord | Admin] Bob » hi\nmore', '<Sam> join example.com', '<Sam> what the fuck', 'Sam whispers to you: hi', '<Sam> bye']) seen.client.write('system_chat', { content: { type: 'string', value: line }, isActionBar: false })
  await roblox.until('marked chat', () => roblox.log.some(e => e[0] === 'chat' && e[1] === '<Sam> bye'))
  assert.deepStrictEqual(roblox.log.filter(e => e[0] === 'chat' && e[2] === true).map(e => e[1]), ['<Sam> hi', '<Sam> bye'], 'only clean talk passes')
  assert(!roblox.log.some(e => e[0] === 'chat' && /whisper|Discord/.test(e[1])), 'private lines stay out')
  roblox.out.push(['say', 'what the fuck'], ['say', 'clean words'])
  await roblox.until('clean words', () => seen.chats.includes('clean words') && roblox.log.some(e => e[0] === 'chat' && /did not get that/.test(e[1])))
  assert(!seen.chats.some(t => /fuck/.test(t)))
  assert.strictEqual(roblox.log.find(e => e[1] === 'welcome!')[2], false)
  assert.ok(roblox.log.some(e => e[0] === 'win' && e[3] === 9 && e[4].length === 46))

  // Bad input is dropped without harming the session.
  roblox.out.push(['mv', roblox.epoch, [[null, 'x', 1, 2, 3]]], ['dig', 'a', {}, 1], ['click', 9999, 0], ['nope'], 7, null)
  await roblox.sync()

  // A retried request returns the same reply rather than losing events.
  const body = roblox.body()
  const first = await (await roblox.post(body)).text()
  assert.strictEqual(await (await roblox.post(body)).text(), first)

  // Leaving Roblox leaves Minecraft.
  const left = new Promise(resolve => seen.client.once('end', resolve))
  await roblox.post(JSON.stringify({ server: 'job', no: ++roblox.no, players: [] }))
  await left
})

test('players over the limit wait, and get in when a place opens', async t => {
  const bridge = createBridge({ ...DEFAULTS, host: '127.0.0.1', port: 9, key: 'k', maxPlayers: 1, serverLabel: 'x' })
  await new Promise(resolve => bridge.server.listen(0, '127.0.0.1', resolve))
  t.after(() => bridge.stop())
  const url = `http://127.0.0.1:${bridge.server.address().port}/sync`
  const sync = async (server, no, players) => (await (await fetch(url, { method: 'POST', headers: { 'x-bridge-key': 'k' }, body: JSON.stringify({ server, no, players }) })).json()).players
  const one = { name: 'One', visit: 1, out: [] }
  const two = { name: 'Two', visit: 1, out: [] }
  assert.ok(!JSON.stringify(await sync('a', 1, { 1: one })).includes('full'))
  assert.match(JSON.stringify(await sync('b', 1, { 2: two })), /full right now/) // another Roblox server counts too
  await sync('a', 2, {})
  assert.ok(!JSON.stringify(await sync('b', 2, { 2: two })).includes('full'))
})

test('anyone can join, except banned players, who are also removed while playing', { timeout: 30000 }, async t => {
  const file = require('path').join(require('os').tmpdir(), `bans-${process.pid}.json`)
  const fs = require('fs')
  const { server: minecraft, seen } = startMinecraft()
  await new Promise(resolve => minecraft.once('listening', resolve))
  const bridge = createBridge({ ...DEFAULTS, host: '127.0.0.1', port: MC_PORT, key: 'test-key', viewDistance: 2, serverLabel: 'test', bansFile: file })
  await new Promise(resolve => bridge.server.listen(0, '127.0.0.1', resolve))
  t.after(() => { bridge.stop(); minecraft.close(); fs.rmSync(file, { force: true }) })
  const roblox = new FakeRoblox(`http://127.0.0.1:${bridge.server.address().port}`, 'test-key')
  const banned = () => roblox.log.some(e => e[0] === 'status' && /banned/.test(e[2]))
  const playing = () => roblox.log.some(e => e[0] === 'status' && e[1] === 'playing')
  await roblox.until('playing', playing)
  const left = new Promise(resolve => seen.client.once('end', resolve))
  fs.writeFileSync(file, '{"42":{"name":"Tester"}}')
  await roblox.until('ban', banned)
  await left
  roblox.log = []
  fs.writeFileSync(file, '{broken')
  await roblox.until('still banned while the file is broken', banned)
  fs.writeFileSync(file, '{}')
  roblox.log = []
  await roblox.until('playing again', playing)
})
