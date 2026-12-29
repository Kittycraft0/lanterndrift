'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const FILE = path.join(__dirname, '..', 'config.json')
const DEFAULTS = {
  host: 'localhost', // your Minecraft server's address
  port: 25565,
  version: '', // empty = detect automatically
  auth: 'offline', // "offline" for online-mode=false servers, "microsoft" otherwise
  accounts: {}, // Roblox user id -> Microsoft account email, for "microsoft" servers
  namePrefix: 'rb_', // Roblox players appear in Minecraft with this in front of their name
  proxySecret: '', // for a proxy that marks Roblox players itself: a secret host name that proves it is us
  allowedUserIds: [], // empty = anyone in your Roblox game
  maxPlayers: 40, // Roblox players at once, over all Roblox servers together
  viewDistance: 4, // in chunks
  worldFolder: '', // the Minecraft server's world folder, if it is on this computer: lets players see far land
  listenHost: '127.0.0.1',
  listenPort: 8787,
  key: ''
}

function loadConfig (file = FILE) {
  let saved = {}
  if (fs.existsSync(file)) {
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) } catch (err) {
      console.error(`config.json is not valid JSON: ${err.message}`)
      process.exit(1)
    }
  }
  const config = { ...DEFAULTS, ...saved }
  if (!config.key) config.key = crypto.randomBytes(24).toString('hex')
  if (!['offline', 'microsoft'].includes(config.auth)) {
    console.error('"auth" in config.json must be "offline" or "microsoft".')
    process.exit(1)
  }
  config.viewDistance = Math.min(8, Math.max(2, Math.floor(config.viewDistance)))
  const text = JSON.stringify(config, null, 2) + '\n'
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text)
  config.serverLabel = 'the Minecraft server' // the address itself is never shown to players
  return config
}

module.exports = { loadConfig, DEFAULTS }
