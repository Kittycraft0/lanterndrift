'use strict'
// HTTP side of the bridge. Each Roblox server sends one POST /sync at a time, covering all of
// its players. Requests are numbered so a retry after a dropped reply loses nothing.
const http = require('http')
const crypto = require('crypto')
const { Session } = require('./session')
const { KindTable } = require('./kinds')
const { banList } = require('./bans')
const { reportBox } = require('./reports')
const { Horizon } = require('./horizon')

const MAX_BODY = 1024 * 1024
const SERVER_TIMEOUT = 20000
const MAX_PLAYERS = 50

function createBridge (config) {
  const rooms = new Map() // Roblox server id -> { sessions, lastNo, lastReply, seen }
  let kinds = null
  const bans = banList(config.bansFile)
  const horizon = config.worldFolder ? new Horizon(config.worldFolder, config.horizonFolder) : null
  const keepReport = reportBox(config.reportsFile, config.key)

  function kindsFor (registry) {
    // A server that changed version mid-run numbers its blocks differently: start a new table.
    if (!kinds || kinds.version !== registry.version.minecraftVersion) kinds = new KindTable(registry)
    return kinds
  }

  function authorised (req) {
    const given = crypto.createHash('sha256').update(String(req.headers['x-bridge-key'] || '')).digest()
    const wanted = crypto.createHash('sha256').update(config.key).digest()
    return crypto.timingSafeEqual(given, wanted)
  }

  function sync (body) {
    const id = String(body.server || '')
    const no = body.no
    if (!id || id.length > 100 || !Number.isInteger(no) || typeof body.players !== 'object' || !body.players) return null
    let room = rooms.get(id)
    if (!room) rooms.set(id, room = { sessions: new Map(), lastNo: -1, lastReply: null, seen: 0 })
    room.seen = Date.now()
    if (no === room.lastNo) return room.lastReply

    const banned = bans()
    const full = new Set()
    const total = () => { let n = 0; for (const r of rooms.values()) n += r.sessions.size; return n }
    const players = Array.isArray(body.players) ? {} : body.players // Lua encodes an empty table as []
    for (const [userId, session] of room.sessions) {
      if (!players[userId] || banned.has(userId)) { session.close(); room.sessions.delete(userId) }
    }
    for (const [userId, player] of Object.entries(players).slice(0, MAX_PLAYERS)) {
      if (!/^-?\d{1,20}$/.test(userId)) continue
      if (banned.has(userId)) continue
      let session = room.sessions.get(userId)
      if (session && session.visit !== player.visit) { // left and came back between two requests
        session.close()
        room.sessions.delete(userId)
        session = null
      }
      if (!session) {
        if (config.allowedUserIds.length && !config.allowedUserIds.map(String).includes(userId)) continue
        if (total() >= config.maxPlayers) { full.add(userId); continue }
        session = new Session(config, userId, String(player.name || 'Player').slice(0, 30), kindsFor, player.visit, horizon)
        room.sessions.set(userId, session)
      }
      for (const message of Array.isArray(player.out) ? player.out.slice(0, 200) : []) {
        try { session.handle(message) } catch (err) { console.log(`[${session.robloxName}] ${err.message}`) }
      }
    }

    const out = {}
    const share = Math.max(1, room.sessions.size)
    for (const userId of Object.keys(players)) {
      const session = room.sessions.get(userId)
      out[userId] = session
        ? session.drain(600000 / share, 60 / share)
        : [['status', 'error', banned.has(userId) ? 'You are banned from this Minecraft server.' : full.has(userId) ? 'The Minecraft server is full right now. You will join when a place opens.' : 'This server only lets invited players connect.']]
    }
    // Built after draining, because draining is what discovers new kinds.
    const epoch = kinds ? kinds.epoch : ''
    const from = body.kindEpoch === epoch && Number.isInteger(body.kindCount) ? body.kindCount : 0
    room.lastNo = no
    room.lastReply = JSON.stringify({ no, kindEpoch: epoch, kindFrom: from, kinds: kinds ? kinds.list.slice(from) : [], players: out })
    return room.lastReply
  }

  const server = http.createServer((req, res) => {
    const reply = (code, text) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(text)
    }
    // Some clients send the whole address here, and a trailing slash in the settings doubles one up.
    const route = req.url.replace(/^https?:\/\/[^/]*/i, '').replace(/\/+/g, '/') || '/'
    if (req.method === 'GET' && route === '/') return reply(200, '{"ok":true,"name":"Lanterndrift bridge"}')
    if (req.method !== 'POST' || (route !== '/sync' && route !== '/report')) return reply(404, '{"error":"not found"}')
    if (!authorised(req)) return reply(401, '{"error":"wrong bridge key"}')
    const parts = []
    let size = 0
    req.on('data', part => {
      size += part.length
      if (size > MAX_BODY) { reply(413, '{"error":"too large"}'); req.destroy() } else parts.push(part)
    })
    req.on('end', () => {
      let body
      try { body = JSON.parse(Buffer.concat(parts).toString()) } catch { return reply(400, '{"error":"bad json"}') }
      try {
        if (route === '/report') {
          const why = bans().has(String(body?.user)) ? 'banned' : keepReport(body)
          return reply(200, JSON.stringify({ ok: !why, why }))
        }
        const text = sync(body)
        reply(text ? 200 : 400, text || '{"error":"bad request"}')
      } catch (err) {
        console.error(err)
        reply(500, '{"error":"bridge error"}')
      }
    })
  })

  const sweeper = setInterval(() => {
    for (const [id, room] of rooms) {
      if (Date.now() - room.seen < SERVER_TIMEOUT) continue
      for (const session of room.sessions.values()) session.close()
      rooms.delete(id)
    }
  }, 5000)

  return {
    server,
    stop () {
      clearInterval(sweeper)
      for (const room of rooms.values()) for (const session of room.sessions.values()) session.close()
      rooms.clear()
      horizon?.stop()
      server.close()
      server.closeAllConnections()
    }
  }
}

module.exports = { createBridge }
