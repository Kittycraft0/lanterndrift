#!/usr/bin/env node
// Live resource dashboard: node tools/dashboard.js [port]  ->  http://localhost:8787
// Reads memory/swarm.json (catalogued storage chests) and memory/bots/*/status.json (each bot's pack) every few
// seconds. Per item: how many are in storage and in packs, how fresh each count is, and how the total moved.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.argv[2]) || 8787;
const HIST_MS = 6 * 3600e3;
const history = [];
let lastSnap = null; // { at, totals: {item: n} }

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } }

function snapshot() {
  const now = Date.now();
  const sw = readJson(path.join(ROOT, 'memory', 'swarm.json')) || {};
  const chests = ((sw.shared || sw).farmChests || []).map((c) => ({
    pos: `${c.x},${c.y},${c.z}`, kind: c.kind || '', items: c.items || null, free: c.free, seenAt: c.seenAt || 0, seenBy: c.seenBy || '',
  }));
  const bots = [];
  const dir = path.join(ROOT, 'memory', 'bots');
  const sources = [['QwenVoyager', path.join(ROOT, 'memory', 'status.json')]] // the runner writes to memory/ itself
    .concat((fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((n) => [n, path.join(dir, n, 'status.json')]));
  for (const [name, file] of sources) {
    const st = readJson(file);
    if (!st || !st.at) continue;
    const at = Date.parse(st.at);
    if (now - at > 3600e3) continue; // bot not running
    const items = {};
    for (const part of String(st.items || '').split(',')) {
      const m = part.trim().match(/^(.+?) (\d+)$/);
      if (m) items[m[1]] = (items[m[1]] || 0) + Number(m[2]);
    }
    bots.push({ name, at, items, doing: st.doing || '', health: st.health, food: st.food, pos: st.pos });
  }
  const rows = {};
  const row = (k) => (rows[k] ||= { item: k, stored: 0, carried: 0, chests: 0, bots: 0, newest: 0, oldest: Infinity, ages: [] });
  for (const c of chests) {
    if (!c.items) continue;
    for (const [k, v] of Object.entries(c.items)) {
      if (!v) continue;
      const r = row(k);
      r.stored += v; r.chests++;
      r.newest = Math.max(r.newest, c.seenAt); r.oldest = Math.min(r.oldest, c.seenAt);
      r.ages.push({ where: c.pos, n: v, at: c.seenAt, by: c.seenBy });
    }
  }
  for (const b of bots) {
    for (const [k, v] of Object.entries(b.items)) {
      const r = row(k);
      r.carried += v; r.bots++;
      r.newest = Math.max(r.newest, b.at); r.oldest = Math.min(r.oldest, b.at);
      r.ages.push({ where: b.name, n: v, at: b.at, by: b.name });
    }
  }
  const totals = {};
  for (const r of Object.values(rows)) { r.total = r.stored + r.carried; totals[r.item] = r.total; if (r.oldest === Infinity) r.oldest = 0; }
  const last = history[history.length - 1];
  if (!last || now - last.at > 60e3) history.push({ at: now, totals });
  while (history.length && now - history[0].at > HIST_MS) history.shift();
  const deltaSince = (ms) => { const h = history.find((x) => now - x.at <= ms) || history[0]; return h ? { at: h.at, totals: h.totals } : null; };
  const d10 = deltaSince(10 * 60e3), d60 = deltaSince(60 * 60e3);
  for (const r of Object.values(rows)) {
    r.d10 = d10 ? r.total - (d10.totals[r.item] || 0) : 0;
    r.d60 = d60 ? r.total - (d60.totals[r.item] || 0) : 0;
  }
  return {
    now, rows: Object.values(rows).sort((a, b) => b.total - a.total),
    chests: chests.map((c) => ({ pos: c.pos, kind: c.kind, free: c.free, seenAt: c.seenAt, seenBy: c.seenBy, catalogued: !!c.items, n: c.items ? Object.values(c.items).reduce((s, v) => s + v, 0) : 0 })),
    bots: bots.map((b) => ({ name: b.name, at: b.at, doing: b.doing, health: b.health, food: b.food, pos: b.pos })),
    historyFrom: history[0]?.at || now, d10From: d10?.at || now, d60From: d60?.at || now,
  };
}

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Swarm resources</title>
<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--mut:#6b6b66;--line:#e2e1dc;--card:#fff;--fresh:#2f7d4f;--mid:#b07d12;--old:#b23b2e;--none:#9a9a94}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecebe6;--mut:#9a9993;--line:#2e2e2b;--card:#1f1f1d;--fresh:#5fbf85;--mid:#e0b04a;--old:#ef7d6f;--none:#77776f}}
*{box-sizing:border-box}body{margin:0;font:14px/1.4 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
header{padding:16px 24px;border-bottom:1px solid var(--line);display:flex;gap:24px;align-items:baseline;flex-wrap:wrap}
h1{font-size:18px;margin:0}.mut{color:var(--mut)}main{padding:16px 24px;display:grid;gap:16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 14px}.tile b{display:block;font-size:22px;font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:8px;overflow:hidden}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;font-variant-numeric:tabular-nums}th{font-weight:600;color:var(--mut);font-size:12px;cursor:pointer;user-select:none}
td.n{text-align:right}tr:hover td{background:color-mix(in srgb,var(--fg) 4%,transparent)}
.up{color:var(--fresh)}.down{color:var(--old)}
.bar{display:flex;height:10px;width:140px;border-radius:3px;overflow:hidden;background:var(--line)}.bar span{display:block;height:100%}
.f{background:var(--fresh)}.m{background:var(--mid)}.o{background:var(--old)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
details summary{cursor:pointer}.ages{font-size:12px;color:var(--mut)}
input{padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);width:220px}
.legend span{margin-right:14px}
</style></head><body>
<header><h1>Swarm resources</h1><a href="/flow">Production and use →</a><span class="mut" id="upd">loading…</span><input id="q" placeholder="filter items"><span class="legend mut"><span><i class="dot f"></i>seen &lt;5 min</span><span><i class="dot m"></i>5–60 min</span><span><i class="dot o"></i>&gt;1 h</span></span></header>
<main>
<div class="tiles" id="tiles"></div>
<table><thead><tr id="hd"></tr></thead><tbody id="body"></tbody></table>
<h3 style="margin:8px 0 0">Sources</h3>
<table><thead><tr><th>Source</th><th>Kind</th><th class="n">Items</th><th class="n">Free slots</th><th>Last looked at</th><th>By / doing</th></tr></thead><tbody id="src"></tbody></table>
</main>
<script>
let data=null,sortK='total',sortDir=-1;
const cols=[['item','Item'],['total','Total'],['stored','In storage'],['carried','In packs'],['d10','Δ 10 min'],['d60','Δ 1 h'],['fresh','How fresh'],['newest','Newest count'],['oldest','Oldest count']];
const ago=(t)=>{if(!t)return'never';const s=(data.now-t)/1000;return s<90?Math.round(s)+' s ago':s<5400?Math.round(s/60)+' min ago':(s/3600).toFixed(1)+' h ago'};
const band=(t)=>{const a=data.now-t;return !t?'o':a<300e3?'f':a<3600e3?'m':'o'};
const sgn=(v)=>v>0?'<span class="up">+'+v+'</span>':v<0?'<span class="down">'+v+'</span>':'<span class="mut">0</span>';
function freshBar(r){const c={f:0,m:0,o:0};for(const a of r.ages)c[band(a.at)]+=a.n;const t=c.f+c.m+c.o||1;return '<div class="bar" title="'+c.f+' fresh, '+c.m+' 5–60 min, '+c.o+' older">'+['f','m','o'].map(k=>'<span class="'+k+'" style="width:'+(100*c[k]/t)+'%"></span>').join('')+'</div>'}
function render(){if(!data)return;const q=document.getElementById('q').value.toLowerCase();
document.getElementById('upd').textContent='updated '+new Date(data.now).toLocaleTimeString()+' · Δ windows since '+new Date(data.d60From).toLocaleTimeString()+' (dashboard history starts when it was started)';
const T=(k)=>data.rows.reduce((s,r)=>s+r[k],0),stale=data.chests.filter(c=>band(c.seenAt)!=='f').length;
document.getElementById('tiles').innerHTML=[['Items in storage',T('stored')],['Items in packs',T('carried')],['Kinds of item',data.rows.length],['Storage chests',data.chests.length],['Chests not seen in 5 min',stale],['Bots reporting',data.bots.length]].map(([l,v])=>'<div class="tile"><span class="mut">'+l+'</span><b>'+v+'</b></div>').join('');
document.getElementById('hd').innerHTML=cols.map(([k,l])=>'<th data-k="'+k+'"'+(['total','stored','carried','d10','d60'].includes(k)?' class="n"':'')+'>'+l+(sortK===k?(sortDir<0?' ↓':' ↑'):'')+'</th>').join('');
const rows=data.rows.filter(r=>r.item.includes(q)).sort((a,b)=>{const x=sortK==='fresh'?a.newest:a[sortK],y=sortK==='fresh'?b.newest:b[sortK];return (x>y?1:x<y?-1:0)*sortDir});
document.getElementById('body').innerHTML=rows.map(r=>'<tr><td><details><summary>'+r.item.replace(/_/g,' ')+' <a href="/item/'+encodeURIComponent(r.item)+'" title="made and used">↗</a></summary><div class="ages">'+r.ages.sort((a,b)=>b.at-a.at).map(a=>'<div><i class="dot '+band(a.at)+'"></i>'+a.n+' at '+a.where+' · '+ago(a.at)+(a.by&&a.by!==a.where?' by '+a.by:'')+'</div>').join('')+'</div></details></td><td class="n"><b>'+r.total+'</b></td><td class="n">'+r.stored+(r.chests?' <span class="mut">('+r.chests+')</span>':'')+'</td><td class="n">'+r.carried+(r.bots?' <span class="mut">('+r.bots+')</span>':'')+'</td><td class="n">'+sgn(r.d10)+'</td><td class="n">'+sgn(r.d60)+'</td><td>'+freshBar(r)+'</td><td><i class="dot '+band(r.newest)+'"></i>'+ago(r.newest)+'</td><td><i class="dot '+band(r.oldest)+'"></i>'+ago(r.oldest)+'</td></tr>').join('');
document.getElementById('src').innerHTML=data.chests.map(c=>'<tr><td>chest '+c.pos+'</td><td>'+(c.kind||'storage')+'</td><td class="n">'+(c.catalogued?c.n:'<span class="mut">not catalogued</span>')+'</td><td class="n">'+(c.free??'?')+'</td><td><i class="dot '+band(c.seenAt)+'"></i>'+ago(c.seenAt)+'</td><td class="mut">'+(c.seenBy||'')+'</td></tr>').join('')+data.bots.map(b=>'<tr><td>'+b.name+' pack</td><td>bot</td><td class="n">'+'</td><td class="n"></td><td><i class="dot '+band(b.at)+'"></i>'+ago(b.at)+'</td><td class="mut">'+(b.doing||'')+' · hp '+b.health+' food '+b.food+'</td></tr>').join('')}
document.addEventListener('click',e=>{const k=e.target.closest('th')?.dataset.k;if(!k)return;sortDir=sortK===k?-sortDir:(k==='item'?1:-1);sortK=k;render()});
document.getElementById('q').addEventListener('input',render);
async function tick(){try{data=await (await fetch('/data.json',{cache:'no-store'})).json();render()}catch(e){document.getElementById('upd').textContent='dashboard server not reachable'}}
tick();setInterval(tick,5000);
</script></body></html>`;

const flow = require('./flow');
const stockOf = (item) => { try { return (lastSnap || snapshot()).rows.find((r) => r.item === item)?.total ?? 0; } catch (_) { return null; } };
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), w = u.searchParams.get('w') || '6h';
  if (u.pathname === '/flow') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(flow.flowPage(w, stockOf)); return; }
  if (u.pathname.startsWith('/item/')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(flow.itemPage(decodeURIComponent(u.pathname.slice(6)), w, stockOf)); return; }
  if (req.url.startsWith('/data.json')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(lastSnap = snapshot())); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE);
}).listen(PORT, '127.0.0.1', () => console.log(`resource dashboard on http://localhost:${PORT}`));
setInterval(snapshot, 60e3); // keep history even with the page closed
snapshot();
