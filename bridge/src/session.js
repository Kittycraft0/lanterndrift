'use strict'
// One Roblox player = one login on the Minecraft server.
const path = require('path')
const mineflayer = require('mineflayer')
const { Vec3 } = require('vec3')
const { appearance } = require('./appearance')
const { Terrain } = require('./terrain')
const { detectVersion } = require('./version')
const skins = require('./skins')
const { problem, plain } = require('./safe')
const { soundFor } = require('./sounds')
const { breakTime, level } = require('./digging')
const { FarView } = require('./horizon')

const FACES = [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(0, 0, -1), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(1, 0, 0)]
const REACH = 6.5
// Servers that strip chat signatures send player chat as plain system lines.
const TALK = /^\s*(<[^<>]{1,60}> |\[Discord\b)/
const ENTITY_RANGE = 64
const RETRY_DELAYS = [3000, 8000, 15000, 30000]
// Community skins that come with SkinsRestorer, for players who have not picked one. Ordinary people and
// animals only, nothing out of other games or films.
const STAND_INS = ['knight', 'boy-viking', 'boy-black-sweater', 'desert-cat', 'polar-bear', 'turtle', 'fox', 'girl-dark-red',
  'person-black-shirt', 'person-white-shirt', 'investigator', 'space-suit', 'older-guy', 'panda', 'boy-white-shirt', 'boy-wizzard',
  'girl-wizzard', 'girl-brown-sweater', 'gnome', 'old-wizard', 'frog-girl', 'boy-blue-sweater', 'flower-girl', 'pirate', 'capybara']
const r2 = n => Math.round(n * 100) / 100
const finite = (...v) => v.every(n => typeof n === 'number' && Number.isFinite(n))
const int = n => Number.isInteger(n) && Math.abs(n) <= 30000000

// The colour a chat line starts with, or '' for white.
const COLOURS = { 0: '000000', 1: '0000aa', 2: '00aa00', 3: '00aaaa', 4: 'aa0000', 5: 'aa00aa', 6: 'ffaa00', 7: 'aaaaaa', 8: '555555', 9: '5555ff', a: '55ff55', b: '55ffff', c: 'ff5555', d: 'ff55ff', e: 'ffff55', f: '' }
function colourOf (message) {
  try {
    const found = /§(#[0-9a-f]{6}|[0-9a-f])(?:§[k-or])*[^§\s]/i.exec(message.toMotd())
    return found ? COLOURS[found[1].toLowerCase()] ?? found[1].slice(1) : ''
  } catch { return '' }
}

// Kick reasons arrive as plain text, JSON text, or parsed NBT depending on version.
function readable (reason) {
  if (reason == null) return 'Connection closed'
  if (typeof reason === 'string') {
    try { return readable(JSON.parse(reason)) } catch { return reason.slice(0, 300) }
  }
  const parts = []
  const walk = v => {
    if (v == null) return
    if (typeof v === 'string') { parts.push(v); return }
    if (Array.isArray(v)) { v.forEach(walk); return }
    if (typeof v !== 'object') return
    if ('type' in v && 'value' in v) { walk(v.value); return }
    walk(v.text ?? v.translate)
    if (v.with) walk(v.with)
    if (v.extra) walk(v.extra)
  }
  walk(reason)
  return parts.filter(Boolean).join(' ').slice(0, 300) || 'Disconnected by the server'
}

function minecraftName (prefix, robloxName, userId, longest = 16) {
  const full = (prefix + robloxName).replace(/[^A-Za-z0-9_]/g, '_')
  if (full.length <= longest) return full
  // Keep shortened names unique by ending them with part of the user id.
  return full.slice(0, longest - 4) + Number(userId).toString(36).slice(-4).padStart(4, '0')
}

const ARMOUR = { leather: [1, 3, 2, 1], copper: [2, 4, 3, 1], golden: [2, 5, 3, 1], chainmail: [2, 5, 4, 1], iron: [2, 6, 5, 2], diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0] }
const HELD_DOWN = /^(bow|crossbow|trident|shield|spyglass|goat_horn|brush|.*_spear)$/
const at = (x, y, z) => `${x},${y},${z}`

class Session {
  constructor (config, userId, robloxName, kindsFor, visit, horizon = null) {
    this.visit = visit
    this.config = config
    this.userId = userId
    this.robloxName = robloxName
    this.kindsFor = kindsFor
    this.horizon = horizon
    this.sight = 0 // how many chunks far the player wants to see
    this.events = [['clr']]
    this.closed = false
    this.attempt = 0
    this.connect()
  }

  push (...event) { this.events.push(event) }
  status (state, text) { this.push('status', state, text) }

  connect () {
    clearTimeout(this.retryTimer)
    const { config } = this
    this.epoch = (this.epoch ?? 0) + 1
    this.moves = []
    this.entities = new Map()
    this.worn = new Map() // entity id -> skin the client was told about
    this.lying = new WeakMap() // players who swim or crawl
    this.holding = new WeakMap() // entity -> item in its hand
    this.knownSkins = new Set() // skins the client already has
    this.knownFaces = new Set() // the same for faces in the player list
    this.heard = 0 // sounds since the last answer
    this.last = {}
    this.terrain = null
    this.farView = null
    this.playing = false
    this.mining = null // the block being dug
    this.nextDig = null // the block to dig after it
    this.clock = null
    this.actions = Promise.resolve()
    this.kickReason = null

    const account = config.accounts[this.userId]
    const auth = account ? 'microsoft' : config.auth
    const username = account || minecraftName(config.namePrefix, this.robloxName, this.userId, config.proxySecret ? 15 : 16)
    if (auth === 'microsoft' && !account) {
      this.status('error', `No Minecraft account is set up for ${this.robloxName}. Add Roblox user id ${this.userId} to "accounts" in the bridge's config.json.`)
      return
    }
    this.status('connecting', `Joining ${config.serverLabel}...`)
    console.log(`[${this.robloxName}] joining ${config.host}:${config.port} as ${username}`)

    const attemptId = this.attemptId = Symbol('attempt')
    const detecting = config.version ? Promise.resolve({ version: config.version }) : detectVersion(config.host, config.port)
    detecting.then(found => {
      if (this.closed || this.attemptId !== attemptId) return
      if (found.translated) console.log(`[${this.robloxName}] server is ${found.translated}; joining as ${found.version} (needs ViaVersion + ViaBackwards on the server)`)
      this.login(found.version, username, auth)
    }, err => { if (!this.closed && this.attemptId === attemptId) this.fail(this.explain(err)) })
  }

  explain (err) {
    const { host, port } = this.config
    if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|timed out/i.test(`${err.code} ${err.message}`)) {
      console.log(`Nothing is answering at ${host}:${port}. Is the Minecraft server running?`)
      return 'The Minecraft server is not answering. Is it running?'
    }
    return err.message || String(err.code || err)
  }

  login (version, username, auth) {
    const { config } = this
    let bot
    try {
      bot = mineflayer.createBot({
        host: config.host,
        port: config.port,
        version,
        username,
        auth,
        ...(config.proxySecret ? { fakeHost: config.proxySecret } : {}),
        profilesFolder: path.join(__dirname, '..', 'accounts'),
        onMsaCode: d => {
          console.log(`\n>>> Sign in for ${this.robloxName}: open ${d.verification_uri} and enter ${d.user_code}\n`)
          this.status('connecting', 'Waiting for the Microsoft sign-in shown in the bridge window')
        },
        viewDistance: Math.max(2, config.viewDistance + 2),
        physicsEnabled: false, // Roblox moves the player; we only report where they are
        respawn: false,
        logErrors: false,
        hideErrors: true
      })
    } catch (err) {
      this.fail(err.message)
      return
    }
    this.bot = bot
    this.worldName = ''
    bot._client.on('login', packet => { this.worldName = (packet.worldState || packet).name || packet.worldName || '' })
    const mine = fn => (...args) => { if (this.bot === bot && !this.closed) fn(...args) }

    bot.on('error', mine(err => { this.kickReason ??= this.explain(err) }))
    bot.on('kicked', mine(reason => { this.kickReason = readable(reason) }))
    bot.once('end', mine(reason => this.fail(this.kickReason || readable(reason))))
    bot.once('login', mine(() => this.onLogin(bot, mine)))
  }

  onLogin (bot, mine) {
    this.terrain = new Terrain(bot, this.kindsFor(bot.registry), this.config.viewDistance)
    const { terrain } = this
    if (this.horizon) {
      const table = this.kindsFor(bot.registry)
      this.farView = new FarView(this.horizon, name => {
        const block = bot.registry.blocksByName[name]
        return block ? table.of(block.defaultState) : table.of(bot.registry.blocksByName.stone.defaultState)
      })
      this.farView.setChunks(this.sight)
      this.farView.setDimension(this.worldName || 'minecraft:overworld')
    }
    const teleported = () => {
      // Moves made before this teleport are stale, so they carry an old epoch and get dropped.
      this.epoch++
      this.moves = []
      const e = bot.entity
      this.push('tp', this.epoch, e.position.x, e.position.y, e.position.z, e.yaw, e.pitch)
    }
    bot._client.on('position', mine(teleported))
    bot._client.on('respawn', mine(packet => {
      terrain.clear()
      this.farView?.setDimension((packet.worldState || packet).name || packet.worldName || '')
      this.entities.clear()
      this.worn.clear()
      this.push('clr')
    }))
    bot._client.on('entity_velocity', mine(packet => {
      if (packet.entityId !== bot.entity?.id) return
      const v = bot.entity.velocity
      this.push('vel', v.x, v.y, v.z)
    }))
    bot.on('blockUpdate', mine((before, after) => {
      const pos = (after || before)?.position
      if (pos) terrain.blockChanged(pos)
    }))
    bot.on('chunkColumnLoad', mine(pos => terrain.forget(pos.x >> 4, pos.z >> 4)))
    bot.on('message', mine((message, position) => {
      const text = message.toString().slice(0, 400)
      if (!text.trim()) return
      if (position === 'game_info') this.push('bar', text)
      else {
        const talk = position === 'chat' || TALK.test(text)
        if (/\bwhispers? to\b|\[[^\]]*(->|→)[^\]]*\]/i.test(text)) return // private messages stay in Minecraft
        // What comes from Discord is not passed on either.
        if (talk && (/whisper|discord|->|→/i.test(text.slice(0, 80)) || problem(text) || !this.mayTalk())) return
        this.push('chat', plain(text), talk, colourOf(message)) // true = a player talking
      }
    }))
    this.listenToDisplay(bot, mine)
    this.listenToSounds(bot, mine)
    // Newer servers only tell the time when it is changed, and leave the counting to us.
    bot.on('time', mine(() => {
      const clock = bot.time.clocks?.[bot.game.dimension] || bot.time.clocks?.overworld
      if (!clock) { this.clock = { ticks: bot.time.timeOfDay ?? 0, rate: bot.time.doDaylightCycle ? 1 : 0, since: Date.now() }; return }
      if (this.clock?.source === clock) return
      this.clock = { source: clock, ticks: Number(clock.totalTicks), rate: Number(clock.rate) || 0, since: Date.now() }
    }))
    // The Roblox player already looks at what they click. Turning the head first would hold up every click.
    bot.lookAt = async () => {}
    // mineflayer's own version stumbles over enchanted tools. Up to 0.15 s goes to the way from Roblox to
    // here; the server accepts that.
    bot.digTime = block => {
      const time = this.digTime(block)
      return Number.isFinite(time) && bot.game.gameMode !== 'creative' ? Math.max(time * 0.75, time - 150) : time
    }
    bot.on('spawn', mine(() => {
      if (!this.playing) console.log(`[${this.robloxName}] in the world (Minecraft ${bot.version})`)
      if (!this.playing) setTimeout(mine(() => this.giveSkin()), 6000)
      this.playing = true
      this.attempt = 0
      this.push('me', bot.username)
      this.status('playing', '')
    }))
    bot.on('death', mine(() => {
      // Somebody who left while dead arrives dead, before there is a world to show a screen over.
      if (this.playing) this.push('dead')
      else bot.respawn()
    }))
    bot.on('entityHurt', mine(entity => this.push('hurt', entity === bot.entity ? 0 : entity.id)))
    bot.on('entitySwingArm', mine(entity => { if (this.entities.has(entity.id)) this.push('act', entity.id, 'swing') }))
    bot.on('entityCrouch', mine(entity => { if (this.entities.has(entity.id)) this.push('act', entity.id, 'sneak') }))
    bot.on('entityUncrouch', mine(entity => { if (this.entities.has(entity.id)) this.push('act', entity.id, 'stand') }))
    bot.on('windowOpen', mine(() => { this.windowOpen = true }))
    bot.on('windowClose', mine(() => { this.windowOpen = false; this.push('winx') }))
    this.windowOpen = false
    this.ticker = setInterval(mine(() => this.replayMove()), 50)
  }

  // What can be heard, blocks others break, and the cracks in them.
  listenToSounds (bot, mine) {
    const close = (x, y, z) => Math.hypot(x - bot.entity.position.x, y - bot.entity.position.y, z - bot.entity.position.z) < 24
    // mineflayer names the sound before the right one: the list starts at 1, the packet at 0.
    const hear = (packet, x, y, z) => {
      const name = packet.sound?.data?.soundName ?? bot.registry.sounds?.[(packet.sound?.soundId ?? packet.soundId) + 1]?.name
      const ours = name && soundFor(name)
      if (!ours || this.heard >= 10 || !bot.entity || !close(x, y, z)) return
      this.heard++
      this.push('snd', ours, r2(x), r2(y), r2(z), r2(Math.min(packet.volume ?? 1, 2)), r2(packet.pitch ?? 1))
    }
    bot._client.on('sound_effect', mine(packet => hear(packet, packet.x / 8, packet.y / 8, packet.z / 8)))
    bot._client.on('entity_sound_effect', mine(packet => {
      const p = bot.entities[packet.entityId]?.position
      if (p) hear(packet, p.x, p.y, p.z)
    }))
    bot._client.on('world_event', mine(packet => {
      const { x, y, z } = packet.location || {}
      if (packet.effectId === 2001 && bot.entity && int(x) && int(y) && int(z) && this.heard < 10 && close(x, y, z)) { this.heard++; this.push('brk', x, y, z) }
    }))
    bot.on('blockBreakProgressObserved', mine((block, stage, entity) => { if (entity && entity !== bot.entity) this.push('crk', entity.id, block.position.x, block.position.y, block.position.z, stage) }))
    bot.on('blockBreakProgressEnd', mine((block, entity) => { if (entity && entity !== bot.entity) this.push('crk', entity.id, 0, 0, 0, -1) }))
  }

  // Everybody on the server: name, bars of connection (5 is best), face. Then the lines above and below.
  collectPlayers () {
    const { bot } = this
    const list = Object.values(bot.players).filter(p => p?.username).sort((a, b) => a.username.localeCompare(b.username)).slice(0, 80).map(p => {
      const hash = skins.hashOf(p.skinData?.url)
      const skin = hash && skins.skin(hash)
      if (skin && !this.knownFaces.has(hash)) { this.knownFaces.add(hash); this.push('face', hash, skins.face(skin)) }
      const ping = p.ping ?? 0
      return [p.username, ping < 0 ? 0 : ping < 150 ? 5 : ping < 300 ? 4 : ping < 600 ? 3 : ping < 1000 ? 2 : 1, skin ? hash : '']
    })
    const words = value => String(value?.toString() || '').replace(/§./g, '').trim().slice(0, 300)
    this.changed('who', list, words(bot.tablist?.header), words(bot.tablist?.footer))
  }

  // Titles, scoreboards and boss bars, as plain text.
  listenToDisplay (bot, mine) {
    const ChatMessage = require('prismarine-chat')(bot.registry)
    this.plain = value => {
      if (value == null) return ''
      try {
        const message = value instanceof ChatMessage || typeof value.toMotd === 'function' ? value : ChatMessage.fromNotch(value)
        return message.toString().replace(/§./g, '').trim().slice(0, 100)
      } catch { return '' }
    }
    const client = bot._client
    client.on('set_title_text', mine(p => this.push('title', 1, this.plain(p.text))))
    client.on('set_title_subtitle', mine(p => this.push('title', 2, this.plain(p.text))))
    client.on('set_title_time', mine(p => this.push('titlet', p.fadeIn, p.stay, p.fadeOut)))
    client.on('clear_titles', mine(() => this.push('titlex')))
    // Servers hide the numbers beside lines that are only text.
    this.noNumbers = new Set()
    const note = (key, format) => { if (format === 0 || format === 'blank') this.noNumbers.add(key); else this.noNumbers.delete(key) }
    client.on('scoreboard_objective', mine(p => { if (p.action !== 1) note(p.name, p.number_format) }))
    client.on('scoreboard_score', mine(p => note(`${p.scoreName}|${p.itemName}`, p.number_format)))
  }

  collectDisplay () {
    const { bot } = this
    const board = bot.scoreboard?.sidebar
    // The slot can outlive its scoreboard, so check that it still exists.
    if (board && bot.scoreboards[board.name] === board) {
      const rows = board.items.filter(i => !i.name.startsWith('#')).slice(0, 15).map(i => {
        const hidden = this.noNumbers.has(board.name) || this.noNumbers.has(`${board.name}|${i.name}`)
        return [this.plain(i.displayName), hidden ? '' : String(i.value)]
      })
      this.changed('side', this.plain(board.title), rows)
    } else this.changed('side', '', [])
    this.changed('boss', (bot.bossBars || []).slice(0, 3).map(b => [this.plain(b.title), r2(b.health ?? 0)]))
  }

  // Plays movement back at the pace it was made: one sample per game tick.
  replayMove () {
    const { bot } = this
    if (!bot.entity || !bot.isAlive || !this.moves.length) return
    const steps = this.moves.length > 14 ? 2 : 1
    let move
    for (let i = 0; i < steps; i++) move = this.moves.shift() ?? move
    const [x, y, z, yaw, pitch, ground] = move
    bot.entity.position.set(x, y, z)
    bot.entity.onGround = ground === 1
    bot.look(yaw, pitch, true).catch(() => {})
  }

  fail (reason) {
    clearInterval(this.ticker)
    this.attemptId = null
    this.playing = false
    this.bot = null
    this.terrain = null
    if (this.closed) return
    console.log(`[${this.robloxName}] disconnected: ${reason}`)
    this.push('clr')
    const delay = RETRY_DELAYS[this.attempt++]
    if (delay === undefined) {
      this.status('error', reason)
      return
    }
    this.status('connecting', `${reason} (retrying in ${delay / 1000}s)`)
    this.retryTimer = setTimeout(() => this.connect(), delay)
  }

  close () {
    this.closed = true
    clearTimeout(this.retryTimer)
    clearInterval(this.ticker)
    const { bot } = this
    this.bot = null
    if (bot) {
      bot.on('error', () => {})
      try { bot.quit() } catch { /* socket never opened */ }
    }
  }

  // Inventory-style actions must reach the server one at a time.
  queue (fn) {
    this.actions = this.actions.then(fn).catch(err => {
      if (this.config.debug) console.log(`[${this.robloxName}] ${err.message}`)
    })
  }

  near (x, y, z) {
    const p = this.bot.entity.position
    return Math.hypot(x + 0.5 - p.x, y + 0.5 - (p.y + 1.6), z + 0.5 - p.z) <= REACH
  }

  handle (message) {
    if (!Array.isArray(message)) return
    const [type, ...a] = message
    if (type === 'retry') {
      if (!this.bot && !this.attemptId) { this.attempt = 0; this.connect() }
      return
    }
    if (type === 'see') {
      this.sight = a[0]
      this.farView?.setChunks(a[0])
      return
    }
    const { bot } = this
    if (!bot || !this.playing) return
    switch (type) {
      case 'mv': {
        const [epoch, samples] = a
        if (epoch !== this.epoch || !Array.isArray(samples)) return
        for (const s of samples) if (Array.isArray(s) && finite(s[0], s[1], s[2], s[3], s[4])) this.moves.push(s)
        if (this.moves.length > 60) this.moves.splice(0, this.moves.length - 60)
        break
      }
      case 'ctl':
        bot.setControlState('sprint', a[0] === true)
        bot.setControlState('sneak', a[1] === true)
        break
      case 'fly':
        if (bot.abilities?.mayFly) {
          const on = a[0] === true
          bot._client.write('abilities', { flags: on ? 2 : 0, flyingSpeed: bot.abilities.flyingSpeed, walkingSpeed: bot.abilities.walkingSpeed })
        }
        break
      case 'dig': {
        const [x, y, z, face] = a
        if (!int(x) || !int(y) || !int(z) || !FACES[face] || !this.near(x, y, z)) return
        const block = bot.blockAt(new Vec3(x, y, z))
        if (!block || block.type === 0) return
        const start = () => {
          const time = bot.digTime(block)
          if (!Number.isFinite(time)) { this.push('digt', x, y, z, -1); return }
          this.push('digt', x, y, z, Math.round(time))
          const mining = this.mining = { key: at(x, y, z), ends: Date.now() + time }
          bot.dig(block, 'ignore', FACES[face]).catch(() => {}).finally(() => {
            if (this.bot !== bot) return
            this.terrain?.blockChanged(block.position)
            if (this.mining !== mining) return
            this.mining = null
            const next = this.nextDig
            this.nextDig = null
            next?.start()
          })
        }
        // The player goes on to the next block a moment before the server has finished this one.
        if (this.mining && this.mining.key !== at(x, y, z) && this.mining.ends - Date.now() < 600) this.nextDig = { key: at(x, y, z), start }
        else { this.nextDig = null; start() }
        break
      }
      case 'undig': {
        const key = at(a[0], a[1], a[2])
        if (this.nextDig?.key === key) this.nextDig = null
        else if (this.mining?.key === key) bot.stopDigging()
        break
      }
      case 'use': {
        const [x, y, z, face, cx, cy, cz] = a
        if (!int(x) || !int(y) || !int(z) || !FACES[face] || !finite(cx, cy, cz) || !this.near(x, y, z)) return
        const block = bot.blockAt(new Vec3(x, y, z))
        if (!block) return
        const clamp = v => Math.min(1, Math.max(0, v))
        this.queue(async () => {
          await bot.activateBlock(block, FACES[face], new Vec3(clamp(cx), clamp(cy), clamp(cz)))
          // Buckets, food and the like act on their own rather than on the block.
          if (bot.heldItem && !bot.registry.blocksByName[bot.heldItem.name] && !this.windowOpen) bot.activateItem()
          this.terrain?.blockChanged(block.position)
          this.terrain?.blockChanged(block.position.plus(FACES[face]))
        })
        break
      }
      case 'useitem': if (bot.heldItem) bot.activateItem(); break
      case 'release': if (bot.usingHeldItem) bot.deactivateItem(); break
      case 'atk':
      case 'usee': {
        const entity = bot.entities[a[0]]
        if (!entity || entity === bot.entity || entity.position.distanceTo(bot.entity.position) > REACH) return
        if (type === 'atk') bot.attack(entity)
        else this.queue(() => bot.activateEntity(entity))
        break
      }
      case 'swing': bot.swingArm(); break
      case 'slot': if (Number.isInteger(a[0]) && a[0] >= 0 && a[0] <= 8) bot.setQuickBarSlot(a[0]); break
      case 'drop':
        bot._client.write('block_dig', { status: a[0] === true ? 3 : 4, location: new Vec3(0, 0, 0), face: 0, sequence: 0 })
        break
      case 'click': {
        const [slot, button, shift] = a
        const window = bot.currentWindow || bot.inventory
        if (!Number.isInteger(slot) || (slot !== -999 && (slot < 0 || slot >= window.slots.length)) || (button !== 0 && button !== 1)) return
        this.queue(() => bot.clickWindow(slot, button, shift === true && slot !== -999 ? 1 : 0))
        break
      }
      // Number keys swap a slot with the hotbar; Q throws out what is in it.
      case 'swap':
      case 'toss': {
        const [slot, which] = a
        const window = bot.currentWindow || bot.inventory
        if (!Number.isInteger(slot) || slot < 0 || slot >= window.slots.length) return
        if (type === 'swap' && (!Number.isInteger(which) || which < 0 || which > 8)) return
        this.queue(() => type === 'swap' ? bot.clickWindow(slot, which, 2) : bot.clickWindow(slot, which === true ? 1 : 0, 4))
        break
      }
      case 'hands': bot._client.write('block_dig', { status: 6, location: new Vec3(0, 0, 0), face: 0, sequence: 0 }); break
      case 'close':
        this.queue(() => {
          // The server puts a carried item back in the bag by itself.
          if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
          else {
            bot._client.write('close_window', { windowId: 0 })
            bot.inventory.selectedItem = null
          }
        })
        break
      case 'respawn': bot.respawn(); break
      case 'say': {
        if (typeof a[0] !== 'string' || !a[0].trim()) break
        const text = plain(a[0]).replace(/[\r\n§]/g, ' ').slice(0, 256)
        const why = text.startsWith('/') ? null : problem(text)
        if (why) this.push('chat', `Minecraft players did not get that message because ${why}.`, false, 'ff5555')
        else if (/^\/skin\s+(url|upload|edit)\b/i.test(text)) this.push('chat', 'From Roblox, use /skin and the name of a Minecraft player.', false, 'ff5555') // these lead to websites
        else bot.chat(text)
        break
      }
    }
  }

  // Not more than eight lines of talk in ten seconds.
  mayTalk () {
    const now = Date.now()
    this.talk = (this.talk || []).filter(at => now - at < 10000)
    return this.talk.length < 8 && this.talk.push(now) > 0
  }

  enchantments (item) {
    try {
      const { registry } = this.bot
      const data = item?.componentMap?.get('enchantments')?.data
      const list = Array.isArray(data) ? data : data?.enchantments || item?.enchants || []
      return Array.from(list, e => ({ name: e.name || registry.enchantments[e.id]?.name, lvl: e.lvl ?? e.level ?? 1 })).filter(e => e.name)
    } catch { return [] }
  }

  // How long a block takes, in ms.
  digTime (block) {
    const { bot } = this
    const effect = name => {
      const id = bot.registry.effectsByName[name]?.id
      const now = bot.entity.effects?.[id]
      return now ? now.amplifier + 1 : 0
    }
    const head = bot.blockAt(bot.entity.position.offset(0, 1.62, 0))
    return breakTime(block, bot.heldItem?.name, {
      creative: bot.game.gameMode === 'creative',
      enchantments: this.enchantments(bot.heldItem),
      haste: Math.max(effect('Haste'), effect('ConduitPower')),
      fatigue: effect('MiningFatigue'),
      wet: head?.name === 'water',
      aqua: level(this.enchantments(bot.inventory.slots[5]), 'aqua_affinity'),
      ground: bot.entity.onGround
    })
  }

  // name, label, count, colour, what is left of it, how it is used ("eat" or "hold"), enchanted
  item (item) {
    if (!item) return 0
    const left = item.maxDurability ? r2(1 - (item.durabilityUsed || 0) / item.maxDurability) : 1
    const used = this.bot.registry.foodsByName[item.name] || /^(potion|milk_bucket|honey_bottle|ominous_bottle)$/.test(item.name) ? 'eat' : HELD_DOWN.test(item.name) ? 'hold' : 0
    let label = item.displayName
    try { if (item.customName) label = this.plain(typeof item.customName === 'string' && /^[[{"]/.test(item.customName) ? JSON.parse(item.customName) : item.customName) || label } catch { /* keep the usual name */ }
    return [item.name, label, item.count, appearance(item.name).c, left, used, this.enchantments(item).length ? 1 : 0]
  }

  // Only sends a value when it differs from what the client already has.
  changed (name, ...values) {
    const text = JSON.stringify(values)
    if (this.last[name] === text) return
    this.last[name] = text
    this.push(name, ...values)
  }

  collectState () {
    const { bot } = this
    const armour = bot.inventory.slots.slice(5, 9).reduce((sum, item, i) => sum + (item ? ARMOUR[item.name.split('_')[0]]?.[i] || 0 : 0), 0)
    this.changed('hp', r2(bot.health ?? 20), bot.food ?? 20, bot.oxygenLevel ?? 20, armour)
    this.changed('pose', Number(bot.entity.metadata?.[6]) === 3) // lying flat: swimming, or /crawl
    this.collectPlayers()
    this.changed('xp', bot.experience?.level ?? 0, r2(bot.experience?.progress ?? 0))
    this.changed('mode', bot.game.gameMode, bot.abilities?.mayFly === true)
    const clock = this.clock || { ticks: 6000, rate: 0, since: 0 }
    const ticks = (clock.ticks + (Date.now() - clock.since) / 50 * clock.rate) % 24000
    this.changed('time', Math.floor(ticks / 100) * 100, bot.isRaining === true, bot.game.dimension, clock.rate)
    this.changed('sel', bot.quickBarSlot ?? 0)
    this.changed('bar9', bot.inventory.slots.slice(36, 45).map(i => this.item(i)))
    const window = bot.currentWindow || bot.inventory
    this.changed('win', this.windowOpen === true, String(window.type), window.inventoryStart, window.slots.map(i => this.item(i)), this.item(window.selectedItem))
  }

  // Somebody without a skin gets one from the server, always the same for the same name. That way Minecraft
  // players and Roblox players see the same person. /skin replaces it at any time.
  giveSkin () {
    if (!this.playing || this.config.standInSkins === false || skins.hashOf(this.bot.players[this.bot.username]?.skinData?.url)) return
    let sum = 0
    for (const c of this.robloxName.toLowerCase()) sum = (sum * 31 + c.charCodeAt(0)) >>> 0
    this.bot.chat('/skin set sr-recommendation-' + STAND_INS[sum % STAND_INS.length])
  }

  // Sends the skin of a player, once it is known. A skin changed with /skin is picked up too.
  dress (entity) {
    const worn = this.bot.players[entity.username]?.skinData
    const hash = skins.hashOf(worn?.url)
    const mine = entity === this.bot.entity
    if (!hash || this.worn.get(entity.id) === hash) return
    const skin = skins.skin(hash)
    if (!skin) return
    this.worn.set(entity.id, hash)
    if (!this.knownSkins.has(hash)) {
      this.knownSkins.add(hash)
      this.push('skin', hash, skin.data)
    }
    if (mine) this.push('myskin', hash, worn.model === 'slim')
    else this.push('wear', entity.id, hash, worn.model === 'slim')
  }

  collectEntities () {
    const { bot } = this
    const me = bot.entity.position
    const moved = []
    const kindHolds = this.holding
    this.dress(bot.entity) // our own skin, for looking at ourselves
    const present = new Set()
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || !e.position || !Number.isFinite(e.position.x) || e.position.distanceTo(me) > ENTITY_RANGE) continue
      present.add(e.id)
      const now = [r2(e.position.x), r2(e.position.y), r2(e.position.z), r2(e.yaw || 0), r2(e.pitch || 0)]
      const before = this.entities.get(e.id)
      if (!before) {
        kindHolds.delete(e)
        this.lying.delete(e)
        const drop = e.name === 'item' ? e.getDroppedItem?.() : null
        const kind = e.type === 'player' ? 'player' : e.name === 'item' ? 'item' : /hostile/i.test(e.kind || e.type) ? 'hostile' : /passive|animal|ambient|water|mob/i.test((e.kind || '') + e.type) ? 'passive' : 'object'
        const label = kind === 'player' ? e.username : drop?.displayName || e.displayName || e.name || ''
        const colour = appearance(drop?.name || e.name || 'thing').c
        this.push('ent', e.id, kind, label || '', e.width || 0.6, e.height || 1, colour, ...now, (drop ? drop.name : e.name) || '')
      } else if (now.some((v, i) => v !== before[i])) moved.push(e.id, ...now)
      this.entities.set(e.id, now)
      if (e.type === 'player') this.dress(e)
      const flat = Number(e.metadata?.[6]) === 3
      if (e.type === 'player' && flat !== (this.lying.get(e) || false)) { this.lying.set(e, flat); this.push('act', e.id, flat ? 'flat' : 'stand') }
      const holds = e.equipment?.[0]?.name || ''
      if (kindHolds.get(e) !== holds && (holds || kindHolds.has(e))) { kindHolds.set(e, holds); this.push('hold', e.id, holds) }
    }
    if (moved.length) this.push('entm', moved)
    const gone = []
    for (const id of this.entities.keys()) if (!present.has(id)) { gone.push(id); this.entities.delete(id); this.worn.delete(id) }
    if (gone.length) this.push('entx', gone)
  }

  drain (budgetBytes, budgetMs) {
    if (this.bot && this.playing && this.bot.entity) {
      this.collectState()
      this.collectEntities()
      this.collectDisplay()
      for (const event of this.terrain.collect(budgetBytes, budgetMs)) this.events.push(event)
      const { x, z } = this.bot.entity.position
      if (this.farView && Number.isFinite(x + z)) for (const event of this.farView.collect(x, z, this.config.viewDistance)) this.events.push(event)
    }
    const events = this.events
    this.events = []
    this.heard = 0
    return events
  }
}

module.exports = { Session, minecraftName, readable }
