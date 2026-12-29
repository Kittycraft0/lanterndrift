'use strict'
// Picks the Minecraft version to log in with. A server newer than the library knows can still
// be joined with the newest supported version if it runs ViaVersion and ViaBackwards.
const mc = require('minecraft-protocol')
const { testedVersions, latestSupportedVersion } = require('mineflayer')

function pickVersion (protocol, name) {
  const data = require('minecraft-data')
  const latest = data(latestSupportedVersion).version.version
  if (protocol > latest) return { version: latestSupportedVersion, translated: name }
  const exact = testedVersions.find(v => data(v)?.version.version === protocol)
  return { version: exact || false }
}

function detectVersion (host, port) {
  return new Promise((resolve, reject) => {
    mc.ping({ host, port, closeTimeout: 8000, noPongTimeout: 500 }, (err, reply) => {
      if (err) return reject(err)
      resolve(pickVersion(reply.version?.protocol ?? 0, reply.version?.name ?? 'unknown'))
    })
  })
}

module.exports = { detectVersion, pickVersion }
