// Uploads png/<pack>/*.png to Roblox and remembers the ids in ids.json. Run it again at any time: it
// only sends what is missing or changed. Uses the key in game/publish.json (needs assets: read and write).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const { key, creator } = JSON.parse(fs.readFileSync(path.join(here, '..', 'publish.json'), 'utf8'))
const file = path.join(here, 'ids.json')
const ids = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
const first = fs.existsSync(path.join(here, 'first.json')) ? new Set(JSON.parse(fs.readFileSync(path.join(here, 'first.json'), 'utf8'))) : new Set()
const limit = Number(process.argv[2] || Infinity)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const hashOf = data => crypto.createHash('sha1').update(data).digest('hex').slice(0, 12)

async function ask (address, options = {}) {
  for (let turn = 0; ; turn++) {
    const answer = await fetch(`https://apis.roblox.com/assets/v1/${address}`, { ...options, headers: { 'x-api-key': key }, signal: AbortSignal.timeout(60000) })
    if ((answer.status === 429 || answer.status >= 500) && turn < 8) { await pause(4000 * (turn + 1)); continue }
    const text = await answer.text()
    if (!answer.ok) throw new Error(`${answer.status} ${text.slice(0, 300)}`)
    return JSON.parse(text)
  }
}

const save = () => fs.writeFileSync(file, JSON.stringify(ids, null, 0).replaceAll('},', '},\n') + '\n')
const both = 'Refined Textures by awuuwa, after REFI Textures by MysticTempest, and Pixel Perfection CE by XSSheep and contributors'
const credits = { refined: 'Refined Textures by awuuwa, after REFI Textures by MysticTempest', pixel: 'Pixel Perfection CE by XSSheep and contributors', mob: 'Pixel Perfection CE by XSSheep and contributors', ui: 'Pixel Perfection CE by XSSheep and contributors', icons: both }
const work = Object.keys(credits).filter(pack => fs.existsSync(path.join(here, 'png', pack))).flatMap(pack => fs.readdirSync(path.join(here, 'png', pack)).filter(f => f.endsWith('.png') && !f.startsWith('fried_')).map(f => `${pack}/${f.slice(0, -4)}`))
  .map(name => ({ name, data: fs.readFileSync(path.join(here, 'png', name + '.png')) }))
  // The recordings all sounds are cut from. Roblox takes few of these a month, so only finished ones belong here.
  .concat(fs.readdirSync(path.join(here, '..', 'sounds')).filter(f => /^sheet_\d+\.ogg$/.test(f)).map(f => ({ name: 'sound/' + f.slice(0, -4), data: fs.readFileSync(path.join(here, '..', 'sounds', f)) })))
  .filter(w => ids[w.name]?.hash !== hashOf(w.data))
  // What the live spawn shows goes first, then the main pack, then the other.
  .sort((a, b) => /^(sound|mob|ui|icons)/.test(b.name) - /^(sound|mob|ui|icons)/.test(a.name) || first.has(b.name.split('/')[1]) - first.has(a.name.split('/')[1]) || b.name.startsWith('refined') - a.name.startsWith('refined'))
let done = 0; let failed = 0
// The same picture is not sent twice.
const known = new Map(Object.values(ids).map(v => [v.hash, v.id]))
function reuse () {
  for (let i = work.length - 1; i >= 0; i--) {
    const hash = hashOf(work[i].data)
    if (known.has(hash)) { ids[work[i].name] = { id: known.get(hash), hash }; work.splice(i, 1) }
  }
  save()
}
reuse()
const all = work.splice(0)
const twins = []
for (const w of all) (work.some(o => o.data.equals(w.data)) ? twins : work).push(w)
work.splice(limit)
console.log(`${work.length} pictures to upload`)

async function worker () {
  while (work.length && failed < 10) {
    const { name, data } = work.shift()
    try {
      const form = new FormData()
      const audio = name.startsWith('sound/')
      form.set('request', JSON.stringify({
        assetType: audio ? 'Audio' : 'Image', displayName: ({ sound: 'sounds ', mob: 'creature ', ui: 'interface ', icons: 'items ' }[name.split('/')[0]] || 'block ') + name.split('/')[1].replaceAll('_', ' ').slice(0, 40),
        description: audio ? 'Sounds of Lanterndrift, joined from open recordings. The authors are in the credits of the game. CC BY-SA.' : `Texture. Based on ${credits[name.split('/')[0]]}. CC BY-SA 4.0.`,
        creationContext: { creator: { userId: String(creator) } }
      }))
      form.set('fileContent', new Blob([data], { type: audio ? 'audio/ogg' : 'image/png' }), name.split('/')[1] + (audio ? '.ogg' : '.png'))
      let job = await ask('assets', { method: 'POST', body: form })
      const where = job.path
      for (let i = 0; i < 40 && !job.done; i++) { await pause(1500); job = await ask(where) }
      if (!job.response?.assetId) throw new Error(JSON.stringify(job.error || job).slice(0, 300))
      ids[name] = { id: Number(job.response.assetId), hash: hashOf(data) }
      save()
      if (++done % 50 === 0) console.log(done, 'done')
    } catch (error) { failed++; console.error(name, error.message) }
  }
}
await Promise.all(Array.from({ length: 4 }, worker))
known.clear()
for (const v of Object.values(ids)) known.set(v.hash, v.id)
work.splice(0, work.length, ...twins)
reuse()
console.log(`${done} uploaded, ${failed} failed, ${Object.keys(ids).length} known`)
process.exit(failed ? 1 : 0)
