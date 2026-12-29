// Group freeze records by whether samples agree, stack class, length, hour, and nearby log events.
const fs = require('fs'), path = require('path');
const MAIN = process.argv[2] || require('path').join(__dirname, '..');
const recs = fs.readFileSync(path.join(MAIN, 'logs/freezes.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);

const topOf = (st) => (st && st[0]) || '';
const ownOf = (st) => (st || []).find((f) => /\b(worlds|agent|run\.js)\b/.test(f) || /\\run\.js:/.test(f)) || '';
const short = (f) => String(f).replace(/^.*node_modules\//, '').replace(/^.*[\\/](worlds|agent)[\\/]/, '$1/').replace(/^.*[\\/](run\.js)/, '$1');

function sampleKind(st) {
  const j = (st || []).join('\n');
  if (/writeFileSync|appendFileSync|renameSync|readFileSync/.test(j) && /node:fs|fs:/.test(j)) return 'file_io';
  if (/dump worlds\/minecraft\/pearls/.test(j)) return 'file_io';
  if (/writeAtomic agent\/telemetry/.test(j)) return 'file_io';
  if (/compileProtoDef|compileType|compileProtoDefSync/.test(j)) return 'protodef_compile';
  if (/packet_map_chunk|packet_update_light|addColumn|loadParsedLight|readSection|ChunkColumn|PaletteContainer|BitArrayNoSpan/.test(j)) return 'chunk_load';
  if (/onStreamRead|parsePacketBuffer|protodef|_transform .*compression|_transform .*framing|d\._transform|readVarInt|packet :/.test(j)) return 'packet_parse';
  if (/Socket\._write|writeGeneric|afterWriteDispatched|Socket\.write/.test(j)) return 'socket_write';
  if (/mineflayer-pathfinder|astar\.js|getNeighbors|monitorMovement|guardedMonitorMovement/.test(j)) return 'pathfind';
  if (/fastscan\.js/.test(j)) return 'fastscan';
  if (/farmer\.js/.test(j)) return 'farmer';
  if (/estate\.js/.test(j)) return 'estate';
  if (/fastblock\.js/.test(j)) return 'fastblock';
  if (/survey\.js/.test(j)) return 'survey';
  if (/pearls\.js/.test(j)) return 'pearls';
  if (/body\.js/.test(j)) return 'body';
  if (/prismarine-chat|ChatMessage/.test(j)) return 'chat';
  if (/blockAt|getBlock|prismarine-block|prismarine-world/.test(j)) return 'block_lookup';
  if (!st || !st.length) return 'no_sample';
  return 'other';
}

function recClass(rec) {
  const samples = rec.samples || [];
  const kinds = samples.map(sampleKind);
  const tops = samples.map((s) => short(topOf(s)));
  const owns = samples.map(ownOf).filter(Boolean).map((f) => f.replace(/:\d+$/, ''));
  const uniqTop = new Set(tops).size, uniqKind = new Set(kinds).size;
  const expected = Math.max(1, Math.floor((rec.ms || 0) / 700));
  const deficit = samples.length < Math.min(3, expected) && (rec.ms || 0) >= 2500;
  const counts = {};
  for (const k of kinds) counts[k] = (counts[k] || 0) + 1;
  const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const majority = ranked[0] ? ranked[0][0] : 'no_sample';
  const agree = samples.length >= 2 && ranked[0] && ranked[0][1] >= samples.length * 0.7;
  let cause;
  if (!samples.length) cause = 'no_sample';
  else if (deficit && uniqTop >= 2) cause = 'sampler_starved';
  else if (samples.length >= 3 && uniqTop >= 3 && uniqKind >= 2) cause = 'scattered_stacks';
  else if (agree) cause = majority;
  else if (samples.length === 1) cause = 'one_sample:' + majority;
  else cause = 'mixed:' + majority;
  return { cause, majority, kinds, tops, owns, uniqTop, uniqKind, expected, deficit, samples: samples.length };
}

function add(map, k, ms) { map[k] ||= { n: 0, ms: 0 }; map[k].n++; map[k].ms += ms; }
function dump(title, map, total, n = 30) {
  console.log('\n== ' + title + ' ==');
  Object.entries(map).sort((a, b) => b[1].ms - a[1].ms).slice(0, n).forEach(([k, v]) => {
    console.log(`${(v.ms / 1000).toFixed(1).padStart(8)}s  n=${String(v.n).padStart(4)}  ${(100 * v.ms / total).toFixed(1).padStart(5)}%  ${k}`);
  });
}

const classified = recs.map((rec) => ({ rec, c: recClass(rec) }));
const totalMs = recs.reduce((s, r) => s + (r.ms || 0), 0);
const byCause = {}, byHour = {}, byLen = {}, byOwn = {};
let starvedN = 0, starvedMs = 0, scatteredN = 0, scatteredMs = 0;
for (const { rec, c } of classified) {
  add(byCause, c.cause, rec.ms);
  add(byHour, (rec.at || '').slice(0, 13), rec.ms);
  const ms = rec.ms;
  add(byLen, ms < 2000 ? '<2s' : ms < 3000 ? '2-3s' : ms < 5000 ? '3-5s' : ms < 10000 ? '5-10s' : '10s+', rec.ms);
  add(byOwn, (c.owns[0] || '(none)'), rec.ms);
  if (c.deficit) { starvedN++; starvedMs += rec.ms; }
  if (c.cause === 'scattered_stacks' || c.cause === 'sampler_starved') { scatteredN++; scatteredMs += rec.ms; }
}

console.log(`records=${recs.length} totalFrozen=${(totalMs / 1000).toFixed(1)}s span ${recs[0].at} .. ${recs[recs.length - 1].at}`);
console.log(`sampler starved (few samples for length): n=${starvedN} ${(starvedMs / 1000).toFixed(1)}s`);
console.log(`scattered or starved: n=${scatteredN} ${(scatteredMs / 1000).toFixed(1)}s (${(100 * scatteredMs / totalMs).toFixed(1)}%)`);
dump('by cause (agreement-aware)', byCause, totalMs);
dump('by length', byLen, totalMs);
dump('by hour UTC', byHour, totalMs, 20);
dump('by first own frame', byOwn, totalMs, 20);

// Coarse buckets for the report
const coarse = { our_compute: 0, packet_or_chunk: 0, file_io: 0, scattered_or_starved: 0, one_sample_io: 0, other: 0 };
const coarseN = { ...coarse };
for (const k of Object.keys(coarseN)) coarseN[k] = 0;
for (const { rec, c } of classified) {
  let b = 'other';
  if (c.cause === 'scattered_stacks' || c.cause === 'sampler_starved') b = 'scattered_or_starved';
  else if (/file_io/.test(c.cause) || c.majority === 'file_io') b = 'file_io';
  else if (/pathfind|fastscan|farmer|estate|fastblock|survey|pearls|body|block_lookup/.test(c.cause) && !/^one_sample:/.test(c.cause)) b = 'our_compute';
  else if (/pathfind|fastscan|farmer|estate|fastblock|survey|pearls|body|block_lookup/.test(c.majority) && c.cause.startsWith('one_sample:')) b = 'our_compute';
  else if (/packet_parse|chunk_load|socket_write|protodef_compile|chat/.test(c.majority)) b = c.cause.startsWith('one_sample:') ? 'one_sample_io' : 'packet_or_chunk';
  coarse[b] += rec.ms; coarseN[b]++;
}
console.log('\n== coarse buckets ==');
for (const [k, ms] of Object.entries(coarse).sort((a, b) => b[1] - a[1])) {
  console.log(`${(ms / 1000).toFixed(1).padStart(8)}s  n=${String(coarseN[k]).padStart(4)}  ${(100 * ms / totalMs).toFixed(1).padStart(5)}%  ${k}`);
}

// Consistent own compute: which function
const ownFn = {};
for (const { rec, c } of classified) {
  if (!/pathfind|fastscan|farmer|estate|fastblock|survey|pearls|body|block_lookup/.test(c.majority)) continue;
  if (c.cause === 'scattered_stacks' || c.cause === 'sampler_starved') continue;
  const key = c.owns[0] || c.majority;
  add(ownFn, key, rec.ms);
}
dump('consistent own-compute by function', ownFn, totalMs, 25);

// Today
const today = classified.filter(({ rec }) => rec.at.startsWith('2026-12-28'));
const tMs = today.reduce((s, x) => s + x.rec.ms, 0);
const tCause = {};
for (const { rec, c } of today) add(tCause, c.cause, rec.ms);
console.log(`\ntoday n=${today.length} frozen=${(tMs / 1000).toFixed(1)}s`);
dump('today by cause', tCause, tMs);

console.log('\n== today freezes >=2500ms ==');
for (const { rec, c } of today.filter((x) => x.rec.ms >= 2500).sort((a, b) => b.rec.ms - a.rec.ms).slice(0, 25)) {
  console.log(`${rec.at} ${rec.ms}ms samples=${c.samples}/${c.expected} uniqTop=${c.uniqTop} ${c.cause} first=${c.tops[0] || '-'}`);
}

// Sample yield vs length
console.log('\n== sample yield ==');
for (const band of [[1200, 2000], [2000, 3000], [3000, 5000], [5000, 10000], [10000, 1e9]]) {
  const xs = classified.filter(({ rec }) => rec.ms >= band[0] && rec.ms < band[1]);
  const avgS = xs.reduce((s, x) => s + x.c.samples, 0) / (xs.length || 1);
  const avgE = xs.reduce((s, x) => s + x.c.expected, 0) / (xs.length || 1);
  const low = xs.filter((x) => x.c.samples <= 1).length;
  console.log(`${band[0]}-${band[1]}ms n=${xs.length} avgSamples=${avgS.toFixed(1)} expected~${avgE.toFixed(1)} oneOrZero=${low}`);
}

// Correlate joins
let logLines = [];
try { logLines = fs.readFileSync(path.join(MAIN, 'logs/minecraft.log'), 'utf8').split('\n'); } catch (_) {}
const joins = [], restarts = [], perf = [];
for (const line of logLines) {
  const ts = line.slice(0, 19); if (!/^\d{4}-\d{2}-\d{2}T/.test(ts)) continue;
  const t = Date.parse(ts + 'Z');
  if (/joined as/.test(line)) joins.push(t);
  if (/watchdog: no log|silent for|starting|UNCAUGHT/.test(line)) restarts.push({ t, line: line.slice(0, 140) });
  const m = /loop p95=(\d+)ms max=(\d+)ms/.exec(line);
  if (m) perf.push({ t, p95: +m[1], max: +m[2], line: line.slice(0, 160) });
}
let nearJoin = 0, nearJoinMs = 0;
for (const { rec } of classified) {
  const t = Date.parse(rec.at);
  if (joins.some((j) => Math.abs(j - t) < 20000)) { nearJoin++; nearJoinMs += rec.ms; }
}
console.log(`\nfreezes within 20s of a join: n=${nearJoin} ${(nearJoinMs / 1000).toFixed(1)}s (${(100 * nearJoinMs / totalMs).toFixed(1)}%) joins=${joins.length}`);

const highMax = perf.filter((p) => p.max >= 1200);
console.log(`perf lines=${perf.length} with max>=1200ms: ${highMax.length}`);
if (perf.length) {
  const maxes = perf.map((p) => p.max).sort((a, b) => a - b);
  console.log(`loop max p50=${maxes[Math.floor(maxes.length * 0.5)]} p95=${maxes[Math.floor(maxes.length * 0.95)]} max=${maxes[maxes.length - 1]}`);
}

// Around 06:26 and 06:35 today
console.log('\n== log around 06:25-06:45 UTC today ==');
for (const line of logLines) {
  if (line >= '2026-12-28T06:25' && line < '2026-12-28T06:45' && /freeze|joined as|perf|watchdog|restart|DIED|UNCAUGHT/.test(line)) console.log(line.slice(0, 200));
}

// File sizes that could stall a sync write
console.log('\n== file sizes ==');
for (const f of ['memory/swarm.json', 'memory/telemetry.json', 'memory/placed-blocks.json', 'memory/swarm-status.json', 'memory/swarm-alerts.json', 'logs/minecraft.log', 'logs/freezes.jsonl']) {
  try { const s = fs.statSync(path.join(MAIN, f)); console.log(`${(s.size / 1024).toFixed(1).padStart(8)} KB  ${f}`); } catch (_) { console.log(' missing', f); }
}

// Hour clustering: freezes per minute max
console.log('\n== busiest freeze minutes ==');
const byMin = {};
for (const rec of recs) add(byMin, rec.at.slice(0, 16), rec.ms);
Object.entries(byMin).sort((a, b) => b[1].ms - a[1].ms).slice(0, 12).forEach(([k, v]) => console.log(`${k} n=${v.n} ${(v.ms / 1000).toFixed(1)}s`));
