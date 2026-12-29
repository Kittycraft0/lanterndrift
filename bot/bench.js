// Scores the bot from its log: lives, how long each lasted, how far each got, and what killed it.
// node bench.js [since ISO time] [until ISO time]
const fs = require('fs');
const [since = '0', until = '9'] = process.argv.slice(2);
const lines = fs.readFileSync(__dirname + '/logs/minecraft.log', 'utf8').split('\n').filter((l) => l.slice(0, 19) >= since && l.slice(0, 19) < until);
const ORDER = ['wood', 'stone pickaxe', 'iron', 'iron pickaxe', 'full iron armor', 'diamonds', 'diamond pickaxe', '10 obsidian', 'Nether', 'fortress', 'blaze rod', 'ender pearl', 'eye of ender', 'End', 'ender dragon'];
const t = (l) => Date.parse(l.slice(0, 19) + 'Z');
let lives = [], cur = null, causes = {}, decisions = 0, modelMs = 0, fallbacks = 0, textAnswers = 0;
const start = (l) => { cur = { from: t(l), best: -1, hurtBy: '' }; };
for (const l of lines) {
  if (!cur) start(l);
  const m = l.match(/\[milestone\] \S+ (.*?)! Life/);
  if (m) { const i = ORDER.findIndex((k) => m[1].includes(k.split(' ').slice(-1)[0]) && m[1].includes(k.split(' ')[0])); if (i > cur.best) cur.best = i; }
  if (/>> \[model\]/.test(l)) decisions++;
  if (/>> \[fallback\]/.test(l)) fallbacks++;
  if (/answered in text/.test(l)) textAnswers++;
  const b = l.match(/brain: (\d+)s/); if (b) modelMs += +b[1] * 1000;
  if (/ DIED /.test(l)) {
    const near = (l.match(/near: ([^,]*?)(,|$| while)/) || [])[1] || '';
    const cause = /air -1|air 0\b/.test(l) ? 'drowned' : /in lava|standing in lava/.test(l) ? 'lava' : near && near !== 'nothing hostile' ? near.split(',')[0] : 'fall/other';
    causes[cause] = (causes[cause] || 0) + 1;
    cur.to = t(l); cur.cause = cause; lives.push(cur); cur = null;
  }
}
if (cur) { cur.to = t(lines[lines.length - 1] || ''); cur.cause = '(alive)'; lives.push(cur); }
const mins = lives.map((x) => (x.to - x.from) / 60000).sort((a, b) => a - b);
const hours = lines.length ? (t(lines[lines.length - 1]) - t(lines[0])) / 3600000 : 0;
const reach = ORDER.map((k, i) => `${k}: ${lives.filter((x) => x.best >= i).length}`).filter((s) => !/: 0$/.test(s));
console.log(`span ${hours.toFixed(1)} h, lives ${lives.length}, deaths/hour ${(lives.filter((x) => x.cause !== '(alive)').length / Math.max(hours, 0.01)).toFixed(1)}`);
console.log(`life length (min): median ${(mins[Math.floor(mins.length / 2)] || 0).toFixed(0)}, longest ${(mins[mins.length - 1] || 0).toFixed(0)}`);
console.log(`best milestone per life -> lives reaching: ${reach.join(', ') || 'none'}`);
console.log(`furthest: ${ORDER[Math.max(-1, ...lives.map((x) => x.best))] || 'nothing'}`);
console.log(`deaths by cause: ${Object.entries(causes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`decisions: model ${decisions}, fallback ${fallbacks}, text answers ${textAnswers}, avg model ${(modelMs / Math.max(1, decisions) / 1000).toFixed(0)}s`);
// Speedrun splits: time from the first speedrun call of a life to each phase.
const runs = {}; for (const l of lines) { const m = l.match(/\[run\] (\d+):(\d+) (.*?) \(life #(\d+)\)/); if (m) (runs[m[4]] ||= []).push([m[3], +m[1] * 60 + +m[2]]); }
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
for (const [life, ph] of Object.entries(runs)) console.log(`run life #${life}: ${ph.map(([n, s]) => `${n} ${fmt(s)}`).join(', ')}`);
const best = (k) => Math.min(...Object.values(runs).map((ph) => (ph.find(([n]) => n === k) || [0, Infinity])[1]));
if (Object.keys(runs).length) console.log(`best: diamonds ${isFinite(best('diamonds')) ? fmt(best('diamonds')) : '-'}, Nether ${isFinite(best('Nether')) ? fmt(best('Nether')) : '-'}`);
