// Builds the game and puts it straight into your Roblox place. Nothing to copy or paste.
//   node game/publish.mjs                       build and publish
//   node game/publish.mjs --wait                keep trying for 30 minutes while the place is open in Studio
//   node game/publish.mjs --alt                 publish the copy on the second account (publish.alt.json)
//   node game/publish.mjs --key-file <file>     remember a new Open Cloud key first
// game/publish.json holds the place id and the private key.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))
const settingsFile = path.join(here, process.argv.includes('--alt') ? 'publish.alt.json' : 'publish.json')
const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {}
const at = process.argv.indexOf('--key-file')
if (at > 0) {
  settings.key = fs.readFileSync(process.argv[at + 1], 'utf8').trim()
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n')
}
if (!settings.placeId || !settings.key) {
  console.error('game/publish.json needs a "placeId" and a "key".')
  process.exit(1)
}

execFileSync(process.execPath, [path.join(here, 'build.mjs'), ...process.argv.filter(a => a === '--alt')], { stdio: 'inherit' })
// Roblox calls the XML file "corrupted" when it is uploaded, so it gets the binary format.
const packed = path.join(path.dirname(here), 'Lanterndrift.rbxl')
execFileSync(path.join(here, 'tools', 'lune.exe'), ['run', path.join(here, 'tools', 'pack.luau'), path.join(path.dirname(here), 'Lanterndrift.rbxlx'), packed], { stdio: 'inherit' })

async function ask (address, options = {}) {
  const answer = await fetch(`https://apis.roblox.com/assets/v1/${address}`, {
    ...options, headers: { 'x-api-key': settings.key }, signal: AbortSignal.timeout(60000)
  })
  const text = await answer.text()
  if (!answer.ok) {
    const hint = answer.status === 401 || answer.status === 403
      ? '\nThe key was refused. It needs the "universe" access permission with "publish" for this game, and must not have expired.' : ''
    throw new Error(`Roblox answered ${answer.status}: ${text.slice(0, 400)}${hint}`)
  }
  return JSON.parse(text)
}

async function publish () {
  const form = new FormData()
  form.set('request', JSON.stringify({ assetId: settings.placeId, assetType: 'Place', published: true }))
  const file = fs.readFileSync(packed)
  form.set('fileContent', new Blob([file], { type: 'application/octet-stream' }), 'Lanterndrift.rbxl')
  let job = await ask(`assets/${settings.placeId}`, { method: 'PATCH', body: form })
  const name = job.path
  for (let i = 0; i < 40 && !job.done; i++) {
    await new Promise(resolve => setTimeout(resolve, 1500))
    job = await ask(name)
  }
  if (JSON.stringify(job.error ?? '').includes('PlaceOngoingTeamCreateSession')) return false
  if (job.error) throw new Error(`Roblox refused the upload: ${JSON.stringify(job.error)}`)
  if (!job.done) throw new Error('Roblox is still working on it after a minute. Look at the version history of the place.')
  console.log(`Published to https://www.roblox.com/games/${settings.placeId} (version ${job.response?.revisionId ?? '?'})`)
  return true
}

try {
  const end = Date.now() + (process.argv.includes('--wait') ? 30 * 60000 : 0)
  while (!await publish()) {
    if (Date.now() >= end) throw new Error('The place is open in Studio with Team Create on, and Roblox takes no uploads meanwhile. Close it in Studio and try again.')
    await new Promise(resolve => setTimeout(resolve, 25000))
  }
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
