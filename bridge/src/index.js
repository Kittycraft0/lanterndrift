'use strict'
const { loadConfig } = require('./config')
const { createBridge } = require('./server')

const config = loadConfig()
const bridge = createBridge(config)

bridge.server.on('error', err => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${config.listenPort} is already in use. Is the bridge already running?` : err)
  process.exit(1)
})
bridge.server.listen(config.listenPort, config.listenHost, () => {
  console.log(`Lanterndrift bridge is running at http://localhost:${config.listenPort}`)
  console.log(`Minecraft server: ${config.host}:${config.port} (${config.auth} mode)`)
  console.log('Leave this window open while people are playing. Press Ctrl+C to stop.')
})

// One player's odd packet must not take everyone else down.
process.on('uncaughtException', err => console.error('Recovered from:', err))
process.on('unhandledRejection', err => console.error('Recovered from:', err))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { bridge.stop(); setTimeout(() => process.exit(0), 300) })
