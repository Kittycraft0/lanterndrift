// Packs game/ into Lanterndrift.rbxlx, ready to open in Roblox Studio.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)
const { loadConfig } = createRequire(import.meta.url)(path.join(root, 'bridge', 'src', 'config.js'))
const config = loadConfig()
// link.json, written by connect-game.bat, points at a bridge on another computer.
const linkFile = path.join(here, 'link.json')
const link = fs.existsSync(linkFile) ? JSON.parse(fs.readFileSync(linkFile, 'utf8')) : { url: `http://localhost:${config.listenPort}`, key: config.key }
// The secret code of the flying mode, which is kept out of the repository: { "ghost": "!something" }
const secretFile = path.join(here, 'secret.json')
const ghostCode = fs.existsSync(secretFile) ? JSON.parse(fs.readFileSync(secretFile, 'utf8')).ghost : ''
if (ghostCode && !/^![\w-]{3,40}$/.test(ghostCode)) throw new Error('The code in game/secret.json has to start with ! and use only letters, digits, _ and -')
let next = 0
// The block pictures that were uploaded so far, by pack.
const read = name => { const f = path.join(here, 'textures', name); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {} }
const info = read('info.json')
const table = (entries, value) => '{' + entries.map(([k, v]) => `["${k}"]=${value(v)}`).join(',') + '}'
// --alt: the copy on the second account has a few assets of its own, such as the sounds, which only their owner may play.
const ids = { ...read('ids.json'), ...(process.argv.includes('--alt') ? read('ids.alt.json') : {}) }
const packs = ['refined', 'pixel', 'mob']
const each = value => '{ ' + packs.map(p => `${p} = ${value(p, Object.entries(info[p] || {}))}`).join(', ') + ' }'
const own = ['ui', 'icons'].map(p => `${p} = ${table(Object.entries(ids).filter(([k]) => k.startsWith(p + '/')).map(([k, v]) => [k.slice(p.length + 1), v]), v => v.id)}`)
const textureData = `-- Made by build.mjs. Block pictures, all under the licence CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/
-- refined: Refined Textures by awuuwa, after REFI Textures by MysticTempest, https://content.luanti.org/packages/awuuwa/refined_textures/
-- pixel: Pixel Perfection CE by XSSheep and contributors (mob: its creatures, ui: its interface), https://github.com/Athemis/PixelPerfectionCE
-- Changed for this game: enlarged, some recoloured, some made from others.
return {
	ids = ${each(p => table(Object.entries(ids).filter(([k]) => k.startsWith(p + '/')).map(([k, v]) => [k.slice(p.length + 1), v]), v => v.id)).slice(0, -2)}, ${own.join(', ')} },
	colours = ${each((p, list) => table(list, v => `"${v.c}"`))},
	clear = ${each((p, list) => table(list.filter(([, v]) => v.a), () => 'true'))},
	icons = ${table(Object.entries(info.icons || {}), v => v)},
	cubes = ${table(Object.entries(info.cubes || {}), v => Array.isArray(v) ? '{' + v.map(x => `"${x}"`).join(',') + '}' : `"${v}"`)},
}
`
fs.writeFileSync(path.join(here, 'shared', 'TextureData.luau'), textureData)
// Where each sound is in the recordings that were uploaded.
const soundFile = path.join(here, 'sounds', 'sounds.json')
const sounds = fs.existsSync(soundFile) ? JSON.parse(fs.readFileSync(soundFile, 'utf8')) : {}
const sheets = Object.entries(ids).filter(([k]) => k.startsWith('sound/sheet_')).map(([k, v]) => [Number(k.slice(12)), v.id])
// Who made the recordings: the second and third column of the tables in the credits.
const creditFile = path.join(here, 'sounds', 'CREDITS.md')
const authors = new Map()
for (const line of fs.existsSync(creditFile) ? fs.readFileSync(creditFile, 'utf8').split('\n') : []) {
  const [, , author, licence] = line.split('|').map(s => s.trim())
  if (author && licence && /^(CC|MIT|Public)/i.test(licence)) authors.set(author, (authors.get(author) || new Set()).add(licence))
}
const thanks = [...authors].map(([who, licences]) => `${who} (${[...licences].join(', ')})`).sort((a, b) => a.localeCompare(b)).join('; ')
fs.writeFileSync(path.join(here, 'shared', 'SoundData.luau'), `-- Made by build.mjs. Authors and licences: game/sounds/CREDITS.md
return {
	sheets = {${sheets.map(([n, id]) => `[${n}]=${id}`).join(',')}} :: { [number]: number },
	credits = ${JSON.stringify(thanks)},
	parts = ${table(Object.entries(sounds), list => '{' + list.map(p => `{${p.sheet},${p.from},${p.to}}`).join(',') + '}')},
}
`)
const xml = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const item = (cls, name, props = '', children = '') =>
  `<Item class="${cls}" referent="R${next++}"><Properties><string name="Name">${xml(name)}</string>${props}</Properties>${children}</Item>`

function scripts (dir) {
  return fs.readdirSync(path.join(here, dir)).filter(f => f.endsWith('.luau')).sort().map(file => {
    const source = fs.readFileSync(path.join(here, dir, file), 'utf8')
      .replace('__BRIDGE_KEY__', () => link.key)
      .replace('http://localhost:8787', () => link.url)
      .replace('__GHOST_CODE__', () => ghostCode)
    const cls = file.endsWith('.server.luau') ? 'Script' : file.endsWith('.client.luau') ? 'LocalScript' : 'ModuleScript'
    return item(cls, file.replace(/(\.server|\.client)?\.luau$/, ''), `<ProtectedString name="Source">${xml(source)}</ProtectedString>`)
  }).join('')
}

// An empty script with this name keeps Roblox's own camera and movement scripts from loading.
const noDefaultControls = item('LocalScript', 'PlayerScriptsLoader', '<ProtectedString name="Source">-- Lanterndrift has its own controls.</ProtectedString>')

// Scripts cannot make materials while the game runs, so every solid block picture gets one here.
const materials = Object.entries(ids).filter(([k]) => { const [pack, name] = k.split('/'); return packs.includes(pack) && pack !== 'mob' && info[pack]?.[name] && !info[pack][name].a })
  .map(([k, v]) => item('MaterialVariant', k.replace('/', '_'), `<token name="BaseMaterial">816</token><Content name="ColorMap"><url>rbxassetid://${v.id}</url></Content><float name="StudsPerTile">3</float>`)).join('')

const place = `<roblox version="4">
${item('Workspace', 'Workspace', '<bool name="StreamingEnabled">false</bool>')}
${item('Lighting', 'Lighting', '<bool name="GlobalShadows">true</bool><token name="Technology">4</token><token name="LightingStyle">0</token><bool name="PrioritizeLightingQuality">true</bool>')}
${item('MaterialService', 'MaterialService', '', materials)}
${item('HttpService', 'HttpService', '<bool name="HttpEnabled">true</bool>')}
${item('TextChatService', 'TextChatService', '<token name="ChatVersion">1</token>')}
${item('ReplicatedStorage', 'ReplicatedStorage', '', item('Folder', 'Shared', '', scripts('shared')))}
${item('ServerScriptService', 'ServerScriptService', '', item('Folder', 'Lanterndrift', '', scripts('server')))}
${item('StarterPlayer', 'StarterPlayer', '<bool name="EnableMouseLockOption">false</bool>', item('StarterPlayerScripts', 'StarterPlayerScripts', '', noDefaultControls + item('Folder', 'Lanterndrift', '', scripts('client'))))}
</roblox>
`
const out = path.join(root, 'Lanterndrift.rbxlx')
fs.writeFileSync(out, place)
console.log(`Built ${out} (${Math.round(place.length / 1024)} KB), using the bridge at ${link.url}`)
