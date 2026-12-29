// Production and expenditure pages for tools/dashboard.js, from logs/ledger.jsonl (written by worlds/minecraft/ledger.js).
//   /flow            key items: made, spent, net and the main reason each way
//   /item/<name>     one item: reasons each way, per bot, timeline, recent events, diagnosis
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'logs', 'ledger.jsonl');
const KEEP_MS = 48 * 3600e3;
const KEY_ITEMS = ['wheat', 'bread', 'wheat_seeds', 'dirt', 'cobblestone', 'raw_iron', 'iron_ingot', 'coal', 'torch', 'oak_log', 'oak_planks', 'stick', 'bucket', 'water_bucket', 'bone_meal', 'oak_sapling'];
const WINDOWS = { '1h': 3600e3, '6h': 6 * 3600e3, '24h': 24 * 3600e3, '48h': 48 * 3600e3 };

let events = [], offset = 0, partial = '';
function load() {
  let st; try { st = fs.statSync(FILE); } catch (_) { return; }
  if (st.size < offset) { offset = 0; events = []; partial = ''; }
  if (st.size > offset) {
    const fd = fs.openSync(FILE, 'r'), buf = Buffer.alloc(st.size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset); fs.closeSync(fd); offset = st.size;
    const lines = (partial + buf.toString('utf8')).split('\n'); partial = lines.pop();
    for (const l of lines) { if (!l) continue; try { events.push(JSON.parse(l)); } catch (_) {} }
  }
  const cut = Date.now() - KEEP_MS; let i = 0; while (i < events.length && events[i].t < cut) i++; if (i) events = events.slice(i);
}

const TRANSFER = /^(taken from chest|stored in chest)$/;
function explain(item, why, d) {
  let m;
  if (why === 'taken from chest') return 'taken out of a chest (a transfer, not production)';
  if (why === 'stored in chest') return 'put into a chest (a transfer, not spending)';
  if (why === 'died') return 'dropped on death';
  if (why === 'eat') return 'eaten';
  if (why === 'toss') return 'thrown away';
  if (why === 'equip') return d < 0 ? 'put on as armour' : 'taken off';
  if (why === 'furnace') return d < 0 ? 'put in a furnace (fuel or smelting)' : 'taken out of a furnace (smelted)';
  if (why === 'crafting table') return 'moved through a crafting table';
  if ((m = why.match(/^craft (.+)$/))) return m[1] === item && d > 0 ? 'crafted' : `used to craft ${m[1].replace(/_/g, ' ')}`;
  if ((m = why.match(/^place (.*)$/))) {
    if (/seeds|sapling|carrot|potato/.test(item)) return 'planted';
    return `placed as a block${m[1] && m[1] !== item ? ` (held ${m[1]})` : ''}`;
  }
  if ((m = why.match(/^pickup after digging (.+)$/))) {
    const b = m[1];
    if (/^(wheat|wheat_seeds|bread|carrot|potato|beetroot|beetroot_seeds)$/.test(item) && !/wheat|grass|fern|carrots|potatoes|beetroots|chest/.test(b)) return 'picked up (no recent dig: mob drops, death chests, items on the ground)'; // a crop item cannot come from digging stone
    if (b === 'wheat') return 'harvested from wheat';
    if (/grass|fern/.test(b)) return 'from breaking grass';
    if (/_ore$/.test(b)) return `mined from ${b.replace(/_/g, ' ')}`;
    if (/_log$|_stem$/.test(b)) return 'from chopping trees';
    if (/leaves/.test(b)) return 'dropped by leaves';
    if (b === 'chest') return 'spilled from a broken chest';
    return `picked up after digging ${b.replace(/_/g, ' ')}`;
  }
  if (why === 'pickup') return 'picked up (no recent dig: mob drops, death chests, items on the ground)';
  if ((m = why.match(/^dig (.+)$/))) return `digging ${m[1].replace(/_/g, ' ')}`;
  if ((m = why.match(/^use on (.+)$/)) && d < 0 && /seeds|carrot|potato|sapling/.test(item)) return 'planted';
  if ((m = why.match(/^use on (.+)$/)) && d < 0 && item === 'bone_meal') return 'bone meal on crops or saplings';
  if ((m = why.match(/^use on (.+)$/))) return `used on ${m[1].replace(/_/g, ' ')}`;
  if ((m = why.match(/^use (.+)$/))) return /bucket/.test(m[1]) ? 'filled or emptied a bucket' : `used ${m[1].replace(/_/g, ' ')}`;
  if (why === 'other') return 'not attributed (no tracked action at the time)';
  return why;
}

function summarize(item, ms, now = Date.now()) {
  const from = now - ms, ev = events.filter((e) => e.item === item && e.t >= from);
  const s = { item, made: 0, spent: 0, tin: 0, tout: 0, madeBy: {}, spentBy: {}, bots: {}, jobs: {}, n: ev.length };
  for (const e of ev) {
    const key = explain(item, e.why, e.d), b = (s.bots[e.bot] ||= { made: 0, spent: 0, tin: 0, tout: 0 });
    if (TRANSFER.test(e.why)) { if (e.d > 0) { s.tin += e.d; b.tin += e.d; } else { s.tout -= e.d; b.tout -= e.d; } continue; }
    if (e.d > 0) { s.made += e.d; b.made += e.d; s.madeBy[key] = (s.madeBy[key] || 0) + e.d; }
    else { s.spent -= e.d; b.spent -= e.d; s.spentBy[key] = (s.spentBy[key] || 0) - e.d; }
    const j = e.job || e.doing || '?'; (s.jobs[j] ||= { made: 0, spent: 0 })[e.d > 0 ? 'made' : 'spent'] += Math.abs(e.d);
  }
  s.net = s.made - s.spent; s.hours = Math.max(1 / 60, Math.min(ms, now - (events[0]?.t || now)) / 3600e3); // per-hour rates over the time the ledger has covered
  const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1])[0] || null;
  s.topMade = top(s.madeBy); s.topSpent = top(s.spentBy);
  return s;
}

function timeline(item, ms, now = Date.now()) {
  const step = ms <= 3600e3 ? 300e3 : ms <= 6 * 3600e3 ? 1800e3 : 3600e3, n = Math.ceil(ms / step), t0 = now - n * step;
  const bins = Array.from({ length: n }, (_, i) => ({ t: t0 + i * step, made: 0, spent: 0 }));
  for (const e of events) {
    if (e.item !== item || e.t < t0 || TRANSFER.test(e.why)) continue;
    const b = bins[Math.min(n - 1, Math.floor((e.t - t0) / step))]; if (e.d > 0) b.made += e.d; else b.spent -= e.d;
  }
  return { step, bins };
}

function diagnose(s, stock, related) {
  const out = [], perH = (v) => (v / s.hours).toFixed(v / s.hours < 10 ? 1 : 0);
  const pct = (v, t) => (t ? Math.round(100 * v / t) : 0);
  if (!s.n) { out.push('No ledger events in this window. Either nothing touched this item, or the bots have not run with the ledger long enough.'); return out; }
  if (s.made === 0 && s.spent === 0) out.push('Only moved between packs and chests in this window: nothing was made or used.');
  else if (s.net < 0) out.push(`Used faster than it is made: ${perH(s.spent)}/h out against ${perH(s.made)}/h in (net ${perH(s.net)}/h).`);
  else if (s.net > 0) out.push(`Building up: ${perH(s.made)}/h in against ${perH(s.spent)}/h out (net +${perH(s.net)}/h).`);
  else out.push('Made and used at the same rate.');
  if (s.topMade) out.push(`Most comes from: ${s.topMade[0]} (${pct(s.topMade[1], s.made)}% of ${s.made}).`);
  if (s.topSpent) out.push(`Most goes to: ${s.topSpent[0]} (${pct(s.topSpent[1], s.spent)}% of ${s.spent}).`);
  const lost = s.spentBy['dropped on death'] || 0;
  if (lost && pct(lost, s.spent) >= 20) out.push(`${pct(lost, s.spent)}% of what was spent was dropped on death (${lost}). Carrying less of it, or storing it sooner, would keep it.`);
  const other = (s.madeBy['not attributed (no tracked action at the time)'] || 0) + (s.spentBy['not attributed (no tracked action at the time)'] || 0);
  if (other && pct(other, s.made + s.spent) >= 25) out.push(`${pct(other, s.made + s.spent)}% of the changes had no tracked action, so the reasons above are incomplete.`);
  if (stock != null) {
    out.push(`On hand now: ${stock} (storage plus packs, as last counted).`);
    if (s.net < 0 && stock > 0) out.push(`At this rate it runs out in about ${(stock / (-s.net / s.hours)).toFixed(1)} h.`);
  }
  for (const r of related || []) out.push(r);
  return out;
}

// Item-specific cross-checks: links between items in the food and farm chains.
function related(item, ms) {
  const g = (i) => summarize(i, ms), out = [];
  if (item === 'bread' || item === 'wheat') {
    const w = g('wheat'), b = g('bread');
    const harvested = w.madeBy['harvested from wheat'] || 0, toBread = w.spentBy['used to craft bread'] || 0;
    out.push(`Food chain: ${harvested} wheat harvested, ${toBread} used for bread (${Math.floor(toBread / 3)} loaves' worth); ${b.madeBy.crafted || 0} bread crafted, ${b.spentBy.eaten || 0} eaten, ${b.tin} taken from chests, ${b.tout} stored.`);
    if ((b.spentBy.eaten || 0) >= (b.madeBy.crafted || 0) && (b.madeBy.crafted || 0) > 0) out.push('The bots eat all the bread they bake, so none is left over to store.');
    if (harvested && toBread < harvested / 2) out.push('Under half the harvested wheat became bread: wheat is piling up in packs or chests.');
  }
  if (item === 'wheat_seeds') {
    const s = g('wheat_seeds'), planted = s.spentBy.planted || 0, fromWheat = s.madeBy['harvested from wheat'] || 0, fromGrass = s.madeBy['from breaking grass'] || 0;
    out.push(`Seeds: ${fromWheat} from harvests and ${fromGrass} from grass; ${planted} planted.`);
    if (planted > fromWheat + fromGrass) out.push('More seeds are planted than gathered: the farm grows only as long as the bots have seeds in stock.');
  }
  if (item === 'raw_iron' || item === 'iron_ingot') {
    const r = g('raw_iron'), i = g('iron_ingot');
    out.push(`Iron: ${Object.entries(r.madeBy).filter(([k]) => /iron ore/.test(k)).reduce((a, [, v]) => a + v, 0)} raw iron mined, ${r.spentBy['put in a furnace (fuel or smelting)'] || 0} smelted; ${i.madeBy['taken out of a furnace (smelted)'] || 0} ingots out of furnaces; ${Object.entries(i.spentBy).filter(([k]) => /^used to craft/.test(k)).map(([k, v]) => `${v} ${k.replace('used to craft ', 'to ')}`).join(', ') || 'none crafted into anything'}.`);
  }
  if (item === 'dirt') {
    const d = g('dirt');
    out.push(`Dirt: ${Object.entries(d.madeBy).filter(([k]) => /dirt|grass/.test(k)).reduce((a, [, v]) => a + v, 0)} dug; ${d.spentBy['placed as a block'] || 0} placed (farm rings, walls, plugging holes, pillars).`);
  }
  if (item === 'cobblestone') {
    const c = g('cobblestone');
    out.push(`Cobblestone: ${Object.entries(c.madeBy).filter(([k]) => /stone|deepslate/.test(k)).reduce((a, [, v]) => a + v, 0)} mined; ${c.spentBy['placed as a block'] || 0} placed; ${Object.entries(c.spentBy).filter(([k]) => /^used to craft/.test(k)).reduce((a, [, v]) => a + v, 0)} crafted into tools or furnaces.`);
  }
  return out;
}

const STYLE = `<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--mut:#6b6b66;--line:#e2e1dc;--card:#fff;--in:#2f7d4f;--out:#b23b2e;--xfer:#5b6ea8}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecebe6;--mut:#9a9993;--line:#2e2e2b;--card:#1f1f1d;--in:#5fbf85;--out:#ef7d6f;--xfer:#8fa2e0}}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--fg)}a{color:inherit}
header{padding:14px 24px;border-bottom:1px solid var(--line);display:flex;gap:18px;align-items:baseline;flex-wrap:wrap}h1{font-size:18px;margin:0}
nav a{margin-right:12px}.mut{color:var(--mut)}main{padding:16px 24px;display:grid;gap:16px;max-width:1200px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}.tile{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 14px}.tile b{display:block;font-size:22px;font-variant-numeric:tabular-nums}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px}.card h3{margin:0 0 8px;font-size:14px}
table{width:100%;border-collapse:collapse}th,td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;font-variant-numeric:tabular-nums}th{color:var(--mut);font-size:12px;font-weight:600}td.n,th.n{text-align:right}
.in{color:var(--in)}.out{color:var(--out)}.xf{color:var(--xfer)}.two{display:grid;grid-template-columns:1fr 1fr;gap:16px}@media(max-width:800px){.two{grid-template-columns:1fr}}
.rb{display:grid;grid-template-columns:minmax(160px,1.4fr) 2fr 60px;gap:8px;align-items:center;margin:4px 0}.rb .b{height:12px;border-radius:3px}
.win a{padding:3px 8px;border:1px solid var(--line);border-radius:5px;text-decoration:none;margin-right:4px}.win a.on{background:var(--fg);color:var(--bg)}
ul.dx{margin:0;padding-left:18px}ul.dx li{margin:3px 0}
</style>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const nice = (k) => k.replace(/_/g, ' ');
const winBar = (base, w) => `<span class="win">${Object.keys(WINDOWS).map((k) => `<a class="${k === w ? 'on' : ''}" href="${base}?w=${k}">${k}</a>`).join('')}</span>`;
const head = (title, extra = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><meta http-equiv="refresh" content="30">${STYLE}</head><body><header><h1>${esc(title)}</h1><nav><a href="/">Stock</a><a href="/flow">Production and use</a></nav>${extra}</header><main>`;
const bars = (o, total, cls) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="rb"><span>${esc(k)}</span><div class="b" style="width:${Math.max(2, 100 * v / (total || 1))}%;background:var(--${cls})"></div><span class="n">${v}</span></div>`).join('') || '<span class="mut">nothing</span>';

function flowPage(w, stockOf) {
  load();
  const ms = WINDOWS[w] || WINDOWS['6h'], active = new Set(events.filter((e) => e.t >= Date.now() - ms).map((e) => e.item));
  const items = KEY_ITEMS.concat([...active].filter((i) => !KEY_ITEMS.includes(i)).sort());
  const first = events[0]?.t;
  const rows = items.map((i) => { const s = summarize(i, ms); return { i, s }; });
  const html = head('Production and use', winBar('/flow', w) + `<span class="mut">${events.length} ledger events${first ? ' since ' + new Date(first).toLocaleString() : ''} · refreshes every 30 s</span>`) +
    (events.length ? '' : '<div class="card">The ledger is empty. It fills once the bots run with worlds/minecraft/ledger.js (after a restart).</div>') +
    `<div class="card"><table><thead><tr><th>Item</th><th class="n">Made</th><th class="n">Used</th><th class="n">Net</th><th class="n">Net /h</th><th class="n">Into chests</th><th class="n">Out of chests</th><th class="n">On hand</th><th>Main source</th><th>Main use</th></tr></thead><tbody>` +
    rows.map(({ i, s }) => `<tr><td><a href="/item/${encodeURIComponent(i)}?w=${w}">${esc(nice(i))}</a>${KEY_ITEMS.includes(i) ? '' : ' <span class="mut">·</span>'}</td><td class="n in">${s.made || ''}</td><td class="n out">${s.spent || ''}</td><td class="n ${s.net < 0 ? 'out' : s.net > 0 ? 'in' : 'mut'}">${s.net > 0 ? '+' : ''}${s.net}</td><td class="n">${s.n ? (s.net / s.hours).toFixed(1) : ''}</td><td class="n xf">${s.tout || ''}</td><td class="n xf">${s.tin || ''}</td><td class="n">${stockOf(i) ?? ''}</td><td class="mut">${s.topMade ? esc(s.topMade[0]) : ''}</td><td class="mut">${s.topSpent ? esc(s.topSpent[0]) : ''}</td></tr>`).join('') +
    `</tbody></table></div><p class="mut">Made and used leave out moves between packs and chests; those are in the chest columns. Items with a dot are not on the key list but changed in this window.</p></main></body></html>`;
  return html;
}

function itemPage(item, w, stockOf) {
  load();
  const ms = WINDOWS[w] || WINDOWS['6h'], s = summarize(item, ms), tl = timeline(item, ms), stock = stockOf(item);
  const max = Math.max(1, ...tl.bins.map((b) => Math.max(b.made, b.spent))), W = 900, H = 160, bw = W / tl.bins.length;
  const svg = `<svg viewBox="0 0 ${W} ${H + 18}" width="100%" role="img" aria-label="made and used per interval"><line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="var(--line)"/>` +
    tl.bins.map((b, k) => { const hm = (H / 2 - 4) * b.made / max, hs = (H / 2 - 4) * b.spent / max, x = k * bw + 1; return `<g><title>${new Date(b.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: +${b.made} / -${b.spent}</title><rect x="${x}" y="${H / 2 - hm}" width="${bw - 2}" height="${hm}" fill="var(--in)"/><rect x="${x}" y="${H / 2}" width="${bw - 2}" height="${hs}" fill="var(--out)"/></g>`; }).join('') +
    tl.bins.filter((_, k) => k % Math.ceil(tl.bins.length / 8) === 0).map((b) => { const k = tl.bins.indexOf(b); return `<text x="${k * bw + 2}" y="${H + 14}" font-size="11" fill="var(--mut)">${new Date(b.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</text>`; }).join('') + '</svg>';
  const recent = events.filter((e) => e.item === item).slice(-60).reverse();
  const dx = diagnose(s, stock, related(item, ms));
  return head(nice(item), winBar(`/item/${encodeURIComponent(item)}`, w) + '<span class="mut">refreshes every 30 s</span>') +
    `<div class="tiles"><div class="tile"><span class="mut">Made</span><b class="in">${s.made}</b><span class="mut">${(s.made / s.hours).toFixed(1)}/h</span></div><div class="tile"><span class="mut">Used</span><b class="out">${s.spent}</b><span class="mut">${(s.spent / s.hours).toFixed(1)}/h</span></div><div class="tile"><span class="mut">Net</span><b>${s.net > 0 ? '+' : ''}${s.net}</b></div><div class="tile"><span class="mut">Into chests</span><b class="xf">${s.tout}</b></div><div class="tile"><span class="mut">Out of chests</span><b class="xf">${s.tin}</b></div><div class="tile"><span class="mut">On hand now</span><b>${stock ?? '?'}</b></div></div>` +
    `<div class="card"><h3>Diagnosis</h3><ul class="dx">${dx.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` +
    `<div class="two"><div class="card"><h3 class="in">Where it comes from</h3>${bars(s.madeBy, s.made, 'in')}</div><div class="card"><h3 class="out">Where it goes</h3>${bars(s.spentBy, s.spent, 'out')}</div></div>` +
    `<div class="card"><h3>Made (up) and used (down) per ${tl.step >= 3600e3 ? 'hour' : Math.round(tl.step / 60e3) + ' min'}</h3>${svg}</div>` +
    `<div class="two"><div class="card"><h3>By bot</h3><table><thead><tr><th>Bot</th><th class="n">Made</th><th class="n">Used</th><th class="n">Into chests</th><th class="n">Out of chests</th></tr></thead><tbody>${Object.entries(s.bots).map(([b, v]) => `<tr><td>${esc(b)}</td><td class="n in">${v.made}</td><td class="n out">${v.spent}</td><td class="n xf">${v.tout}</td><td class="n xf">${v.tin}</td></tr>`).join('') || '<tr><td class="mut" colspan="5">no events</td></tr>'}</tbody></table></div>` +
    `<div class="card"><h3>By job</h3><table><thead><tr><th>Job</th><th class="n">Made</th><th class="n">Used</th></tr></thead><tbody>${Object.entries(s.jobs).sort((a, b) => (b[1].made + b[1].spent) - (a[1].made + a[1].spent)).map(([j, v]) => `<tr><td>${esc(nice(j))}</td><td class="n in">${v.made}</td><td class="n out">${v.spent}</td></tr>`).join('') || '<tr><td class="mut" colspan="3">no events</td></tr>'}</tbody></table></div></div>` +
    `<div class="card"><h3>Latest changes</h3><table><thead><tr><th>Time</th><th>Bot</th><th class="n">Change</th><th>Why</th><th>Job</th></tr></thead><tbody>${recent.map((e) => `<tr><td>${new Date(e.t).toLocaleTimeString()}</td><td>${esc(e.bot)}</td><td class="n ${TRANSFER.test(e.why) ? 'xf' : e.d > 0 ? 'in' : 'out'}">${e.d > 0 ? '+' : ''}${e.d}</td><td>${esc(explain(item, e.why, e.d))}</td><td class="mut">${esc(nice(e.job || e.doing || ''))}</td></tr>`).join('') || '<tr><td class="mut" colspan="5">none yet</td></tr>'}</tbody></table></div></main></body></html>`;
}

module.exports = { load, flowPage, itemPage, summarize, explain };
