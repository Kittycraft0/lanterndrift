'use strict'
// A strict filter for what people say, on top of Roblox's own. Children play there, so a message with
// anything doubtful in it is not passed on at all, in either direction.
const { RegExpMatcher, englishDataset, englishRecommendedTransformers } = require('obscenity')

const words = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers })
const LINK = /https?:|www\.|\b[a-z0-9-]{2,}(\.|\s*\(dot\)\s*|\s*\[dot\]\s*|\s+dot\s+)(com|net|org|gg|io|me|tv|co|uk|de|ru|xyz|info|link|live|online|site|shop|app|dev|ly|be|cc|biz|club|fun|top|store|us|eu|fr|nl)\b/i
const ADDRESS = /\b\d{1,3}(\s*\.\s*\d{1,3}){3}\b|\S+\s*(@|\(at\)|\[at\])\s*\S+\s*\.\s*\w{2,}/i
const PLACE = /(^|\s)-?\d{1,5}[ ,/]+~?-?\d{1,3}[ ,/]+-?\d{1,5}(?!\d)/ // coordinates in the world
const NUMBER = /(\d[\s().-]*){8,}/ // telephone and card numbers
const ELSEWHERE = /\b(dis[ck]ord|snap(chat)?|insta(gram)?|tik\s?tok|whats\s?app|telegram|facebook|messenger|skype|kik|onlyfans|reddit|twitter|you\s?tube|twitch|e-?mail|phone\s+number|password|passwort)\b/i
const PERSONAL = /\b(how old (are|r) (you|u)|(your|ur) age|where do (you|u) live|what school|(your|ur) (real name|address|number)|send (me )?(a )?(pic|photo|nude)|(are|r) (you|u) (a )?(boy|girl)|a\/?s\/?l)\b/i

// Letters people hide words with: invisible ones, and accents piled on each other.
const plain = text => text.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad]/g, '').replace(/\p{M}{2,}/gu, '')

// Why a message may not pass, or null when it may.
function problem (text) {
  const clean = plain(text)
  const flat = clean.normalize('NFD').replace(/\p{M}/gu, '')
  if (clean.length > 220) return 'it is too long'
  if (LINK.test(flat) || ADDRESS.test(flat)) return 'links and addresses are not allowed'
  const place = /\s-\d|\bcoord|\bx\s*[:=]/i.test(flat) ? flat.replace(PLACE, ' ') : flat
  if (NUMBER.test(place)) return 'long numbers are not allowed'
  if (ELSEWHERE.test(flat)) return 'other apps and passwords are not a topic here'
  if (PERSONAL.test(flat)) return 'personal questions are not allowed'
  // Once as written, and once with the gaps in s p e l l e d words closed.
  if (words.hasMatch(flat) || words.hasMatch(flat.replace(/\b(\w)[\s._*-]+(?=\w\b)/g, '$1'))) return 'of its words'
  return null
}

module.exports = { problem, plain }
