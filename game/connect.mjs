// Points the game at a bridge running somewhere else, then rebuilds Lanterndrift.rbxlx.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'link.json')
const ask = readline.createInterface({ input: process.stdin, output: process.stdout })
const lines = ask[Symbol.asyncIterator]()
const question = async words => { process.stdout.write(words); return ((await lines.next()).value ?? '').trim() }

console.log('Paste the address and key the other computer gave you.')
console.log('Leave the address empty to go back to the bridge on this PC.\n')
const url = (await question('Address (https://...): ')).replace(/\/+$/, '')
if (!url) {
  fs.rmSync(file, { force: true })
  console.log('Using the bridge on this PC.')
} else {
  const key = await question('Key: ')
  ask.close()
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url) || !/^[\x21-\x7e]{16,200}$/.test(key) || /["\\]/.test(key)) {
    console.log('\nThat does not look right. The address starts with https:// and the key is one long word. Nothing was changed.')
    process.exit(1)
  }
  try {
    const home = await fetch(url + '/', { signal: AbortSignal.timeout(15000) })
    if (!(await home.text()).includes('Lanterndrift')) throw new Error('something else answered at that address')
    const test = await fetch(url + '/sync', { method: 'POST', headers: { 'x-bridge-key': key }, body: '{}', signal: AbortSignal.timeout(15000) })
    console.log(test.status === 401 ? '\nWARNING: the bridge answered, but that key is wrong.' : '\nThe bridge answered and the key is right.')
  } catch (err) {
    console.log(`\nWARNING: could not reach the bridge (${err.cause?.code || err.message}). Saving anyway.`)
  }
  fs.writeFileSync(file, JSON.stringify({ url, key }, null, 2) + '\n')
}
ask.close()
await import('./build.mjs')
console.log('Now open Lanterndrift.rbxlx in Studio again.')
