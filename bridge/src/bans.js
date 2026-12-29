'use strict'
// banned.json: { "Roblox user id": { "name": ..., "since": ... } }. Edited by tools/bridge-ban.py and read
// again whenever it changes, so a ban works without a restart.
const fs = require('fs')
const path = require('path')

const FILE = path.join(__dirname, '..', 'banned.json')

function banList (file = FILE) {
  let ids = new Set()
  let version = ''
  return () => {
    try {
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      const now = stat ? `${stat.mtimeMs} ${stat.ino} ${stat.size}` : ''
      if (now !== version) {
        ids = new Set(stat ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))) : [])
        version = now
      }
    } catch (err) { console.error(`banned.json could not be read, so the last known bans stay: ${err.message}`) }
    return ids
  }
}

module.exports = { banList }
