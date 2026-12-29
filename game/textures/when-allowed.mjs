// Waits until the key may upload pictures, then uploads them and publishes the game.
// The pictures the live spawn needs go first, so the game shows them soon.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
const here = path.dirname(fileURLToPath(import.meta.url))
const { key } = JSON.parse(fs.readFileSync(path.join(here, '..', 'publish.json'), 'utf8'))
const run = (...args) => spawnSync(process.execPath, args, { stdio: 'inherit' }).status
const end = Date.now() + 110 * 60000
for (;;) {
  try {
    const answer = await fetch('https://apis.roblox.com/api-keys/v1/introspect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: key }) })
    const { scopes = [] } = await answer.json()
    if (scopes.some(s => /^(legacy-)?assets?$/.test(s.name) && s.operations.includes('write'))) break
  } catch {}
  if (Date.now() > end) { console.log('still no permission'); process.exit(1) }
  await new Promise(resolve => setTimeout(resolve, 10000))
}
console.log('the key may upload now')
if (run(path.join(here, 'upload.mjs'), process.argv[2] || '215') !== 0) process.exit(1)
process.exit(run(path.join(here, '..', 'publish.mjs'), '--wait'))
