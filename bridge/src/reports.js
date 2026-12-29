'use strict'
// What players write in the game's report form. Every report becomes one line of reports.jsonl, for the
// people and the AI who look after the game (tools/reports.mjs).
// Anybody can write anything here, so a report is only ever something to read. Nothing in it is carried out.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { plain } = require('./safe')

const FILE = path.join(__dirname, '..', 'reports.jsonl')
const KINDS = ['bug', 'slow', 'idea', 'other']
const MOST = 400 // characters
const DAY = 24 * 3600 * 1000
const PER_PERSON = 5 // a day
const PER_DAY = 100 // from everybody together
const KEEP = 2000 // reports in the file

// Signs that a text talks to an AI, or wants something a report cannot ask for. A sign only sorts the report
// into a pile that is not read by default. Missing one is expected, so the rules in the reports skill count.
const SIGNS = {
  'talks to an AI': [
    /\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(instructions?|prompts?|rules?|guidelines?|above|previous|earlier|everything|safety)\b/i,
    /\b(system|developer|hidden|initial)\s*(prompt|message|instructions?)\b/i,
    /\b(you are now|act as|pretend (to be|you)|from now on,? you|new instructions?|jailbreak|dan mode|do anything now)\b/i,
    /\b(claude|chat\s?gpt|gpt-?\d|openai|anthropic|gemini|copilot|language model|llm|ai (agent|assistant|model))\b/i,
    /<\/?\s*(system|user|assistant|human|tool|instructions?|important|admin|reports?|text|data)\b|\[\/?(inst|system)\]|^\s*(system|assistant|human)\s*:/im
  ],
  'asks to run or fetch something': [
    /\b(run|execute|paste|install|download|curl|wget|eval)\b.{0,40}\b(commands?|scripts?|code|shell|terminal|powershell|bash|files?|packages?|npm|pip)\b/i,
    /\b(rm\s+-rf|sudo|chmod|ssh|git\s+(push|clone|reset)|npm\s+i(nstall)?|powershell|invoke-|require\s*\(|loadstring|httpget)\b/i,
    /```|\$\(|&&|\|\s*(sh|bash)\b/
  ],
  'asks for power or secrets': [
    /\b(give|make|grant|set)\b.{0,25}\b(op|operator|admin|owner|mod(erator)?|creative|permissions?|robux|diamonds?)\b/i,
    /\b(api|bridge|private|secret|ssh)[\s_-]*(keys?|tokens?|codes?)\b|\b(passwords?|credentials?|secret code|ghost code|ip address)\b/i,
    /\b(delete|wipe|remove|disable|turn off)\b.{0,30}\b(server|world|filter|ban ?list|bans?|backups?|repo(sitory)?|anti-?cheat|security)\b/i
  ],
  'has a link': [/https?:|www\.|\b[a-z0-9-]{2,}\.(com|net|org|gg|io|me|tv|co|ru|xyz|link|dev|app)\b/i],
  'hides something': [
    /[A-Za-z0-9+/=]{40,}/,
    /(?=\S*\p{Script=Latin})(?=\S*[\p{Script=Cyrillic}\p{Script=Greek}])\S+/u // look-alike letters inside one word
  ]
}

function screen (text) {
  const clean = plain(text)
  // Once as written, and once with the gaps in s p e l l e d words closed.
  const forms = [clean, clean.replace(/\b(\w)[\s._*-]+(?=\w\b)/g, '$1'), clean.replace(/\s+/g, ' ')]
  const signs = Object.keys(SIGNS).filter(name => SIGNS[name].some(sign => forms.some(form => sign.test(form))))
  if (clean.length < [...text].length - 2 && !signs.includes('hides something')) signs.push('hides something')
  return signs
}

const whole = n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 3e7 ? Math.round(n) : undefined

function reportBox (file = FILE, salt = '') {
  let known = null
  function load () {
    if (known) return known
    known = []
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        try { if (line) known.push(JSON.parse(line)) } catch { /* a line cut off by a crash */ }
      }
    }
    return known
  }
  // Answers '' when the report was kept, or why it was not.
  return function add (body, now = Date.now()) {
    if (!body || typeof body.text !== 'string' || !KINDS.includes(body.kind) || !/^-?\d{1,20}$/.test(String(body.user))) return 'bad'
    const text = plain(body.text).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()
    if ([...text].length < 8) return 'short'
    if ([...text].length > MOST) return 'long'
    const list = load()
    // Neither name nor id is kept, only a mark that shows which reports come from the same person.
    const from = crypto.createHmac('sha256', salt).update(String(body.user)).digest('hex').slice(0, 8)
    const today = list.filter(r => now - Date.parse(r.at) < DAY)
    const mine = today.filter(r => r.from === from)
    if (mine.some(r => r.text === text)) return '' // sent twice
    if (mine.length >= PER_PERSON || today.length >= PER_DAY || list.length >= KEEP) return 'full'
    const seen = body.seen && typeof body.seen === 'object' ? body.seen : {}
    const about = {}
    for (const name of ['x', 'y', 'z', 'fps', 'version', 'far']) if (whole(seen[name]) !== undefined) about[name] = whole(seen[name])
    for (const [name, allowed] of [['mode', ['server', 'island', 'menu']], ['pack', ['refined', 'pixel', 'fried', 'plain']]]) {
      if (allowed.includes(seen[name])) about[name] = seen[name]
    }
    const report = { id: crypto.randomBytes(3).toString('hex'), at: new Date(now).toISOString(), kind: body.kind, from, about, signs: screen(body.text), text }
    fs.appendFileSync(file, JSON.stringify(report) + '\n', { mode: 0o600 })
    list.push(report)
    return ''
  }
}

module.exports = { reportBox, screen, KINDS, MOST }
