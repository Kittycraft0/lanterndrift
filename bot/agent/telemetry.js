// Telemetry for every step and subroutine: when it ran, how often, how long, and whether it worked.
// Kept in memory/telemetry.json across restarts. `culled(key)` tells the plan to skip a step that keeps
// costing minutes and almost never works, for a cooldown that doubles each time it is culled again.
const fs = require('fs'), path = require('path');
let FILE = path.join(__dirname, '..', 'memory', 'telemetry.json');
let LOG = path.join(__dirname, '..', 'logs', 'minecraft.log');
const WINDOW = 10;              // recent attempts judged for culling
const MIN_TRIES = 5;            // fewer attempts than this: never culled
const MAX_RATE = 0.2;           // culled below this success rate...
const MIN_COST = 60000;         // ...when a failed attempt costs this much on average (ms)
const BASE_COOL = 15 * 60000, MAX_COOL = 2 * 3600000;

let db = {}, dirty = false, gen = 0, writing = false, pending = false;
const rowCache = new Map(), dirtyKeys = new Set();
const serializeDb = () => {
  for (const k of dirtyKeys) {
    if (Object.prototype.hasOwnProperty.call(db, k)) rowCache.set(k, `${JSON.stringify(k)}:${JSON.stringify(db[k])}`);
  }
  dirtyKeys.clear();
  return '{' + [...rowCache.values()].join(',') + '}';
};
const writeAtomic = () => {
  gen++;
  const tmp = FILE + '.' + process.pid + '.sync.tmp';
  fs.writeFileSync(tmp, serializeDb());
  fs.renameSync(tmp, FILE);
  dirty = false; dirtyKeys.clear(); pending = false;
};
const flushAsync = async () => {
  if (!dirty) return;
  if (writing) { pending = true; return; }
  writing = true;
  const myGen = gen, target = FILE, tmp = target + '.' + process.pid + '.async.tmp';
  dirty = false;
  try {
    const body = serializeDb();
    if (myGen !== gen) return;
    await fs.promises.writeFile(tmp, body);
    if (myGen !== gen) return;
    await fs.promises.rename(tmp, target);
  } catch (_) {
    if (myGen === gen) dirty = true;
  } finally {
    writing = false;
    if (pending && myGen === gen) { pending = false; void flushAsync(); }
    else pending = false;
  }
};
const reload = () => {
  gen++; rowCache.clear(); dirtyKeys.clear();
  try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); for (const k of Object.keys(db)) dirtyKeys.add(k); }
  catch (_) { db = seedFromLog(); for (const k of Object.keys(db)) dirtyKeys.add(k); dirty = true; }
};
reload();
setInterval(() => { if (dirty) void flushAsync(); }, 1000).unref();
process.on('exit', () => { try { if (dirty) writeAtomic(); } catch (_) {} });
function configure({ file, log } = {}) {
  if (file) FILE = file;
  if (log) LOG = log;
  dirty = false; pending = false; reload();
}

function entry(key) {
  return db[key] ||= { calls: 0, ok: 0, fail: 0, ms: 0, failMs: 0, first: Date.now(), last: 0, lastOk: 0, recent: [], errors: {}, lastError: '', culls: 0, culledUntil: 0, hours: {} };
}

function record(key, ok, ms, err) {
  const r = entry(key);
  r.calls++; r.ms += ms; r.last = Date.now();
  const h = new Date().toISOString().slice(0, 13); r.hours[h] = (r.hours[h] || 0) + 1;
  const hk = Object.keys(r.hours); if (hk.length > 48) delete r.hours[hk[0]];
  if (ok) { r.ok++; r.lastOk = Date.now(); r.culls = 0; }
  else {
    r.fail++; r.failMs += ms;
    const e = String(err || 'failed').replace(/-?\d+/g, 'N').slice(0, 90); r.errors[e] = (r.errors[e] || 0) + 1; r.lastError = e;
    const ek = Object.entries(r.errors).sort((a, b) => b[1] - a[1]); if (ek.length > 12) r.errors = Object.fromEntries(ek.slice(0, 10));
  }
  r.recent.push([ok ? 1 : 0, Math.round(ms / 1000)]); if (r.recent.length > WINDOW) r.recent.shift();
  dirty = true; dirtyKeys.add(key);
}

// Key for a call: its name, plus its first string argument (obtain:food, hunt:cow, speedrun:nether).
function keyOf(name, args) {
  const a = Array.isArray(args) ? args : args && typeof args === 'object' ? Object.values(args) : [args];
  const s = a.find((x) => typeof x === 'string' && x.length < 40);
  return s ? `${name}:${s}` : name;
}

// Wrap an async function so every call is recorded. A result of exactly `false` counts as a failed attempt.
function track(name, fn) {
  return async function tracked(...args) {
    const key = keyOf(name, args), t = Date.now();
    try { const v = await fn.apply(this, args); record(key, v !== false, Date.now() - t, v === false ? 'returned false' : ''); return v; }
    catch (e) { record(key, false, Date.now() - t, e?.message); throw e; }
  };
}

function rate(r) { const n = r.recent.length; return n ? r.recent.reduce((a, [o]) => a + o, 0) / n : 1; }
function avgFail(r) { const f = r.recent.filter(([o]) => !o); return f.length ? 1000 * f.reduce((a, [, s]) => a + s, 0) / f.length : 0; }

// True while a step is on its cooldown. Starts a cooldown when the recent record is costly and nearly always failing.
function culled(key) {
  const r = db[key]; if (!r) return false;
  if (Date.now() < r.culledUntil) return true;
  if (r.recent.length < MIN_TRIES || rate(r) >= MAX_RATE || avgFail(r) < MIN_COST) return false;
  if (r.culledUntil && r.last < r.culledUntil) return false; // cooldown over and not retried yet: allow one retry
  r.culls++; r.culledUntil = Date.now() + Math.min(MAX_COOL, BASE_COOL * 2 ** (r.culls - 1)); dirty = true; dirtyKeys.add(key);
  return true;
}

// How many of the latest tries failed in a row (up to WINDOW), what one costs, and when the last was. Shared by all bots, kept over restarts.
function losing(key) {
  const r = db[key]; if (!r) return { n: 0, last: 0, cost: 0 };
  let n = 0; for (let i = r.recent.length - 1; i >= 0 && !r.recent[i][0]; i--) n++;
  return { n, last: r.last || 0, cost: avgFail(r) };
}

// Never works, however cheap each try: hunting pigs 48741 times and mooshrooms 69734 times, 0 kills, slipped past
// culled() because each try failed in under a minute. Dead = 10+ tries, under 3% worked, none in the last 6 hours.
function dead(key) {
  const r = db[key]; if (!r || r.calls < 10) return false;
  return r.ok / r.calls < 0.03 && Date.now() - (r.lastOk || 0) > 6 * 3600000;
}

function brief(key) {
  const r = db[key]; if (!r) return `${key}: no record`;
  return `${key}: ${r.ok}/${r.calls} ok, last ${r.recent.length} ${Math.round(rate(r) * 100)}%, ${Math.round(r.failMs / 60000)} min lost to failures`
    + (Date.now() < r.culledUntil ? `, skipped for ${Math.round((r.culledUntil - Date.now()) / 60000)} more min` : '');
}

// The steps that waste the most time, worst first.
function report(n = 15, prefix = '') {
  return Object.entries(db).filter(([k]) => k.startsWith(prefix)).sort((a, b) => b[1].failMs - a[1].failMs).slice(0, n)
    .map(([k, r]) => ({ key: k, calls: r.calls, okPct: Math.round(100 * r.ok / r.calls), recentPct: Math.round(100 * rate(r)), lostMin: Math.round(r.failMs / 60000), avgSec: Math.round(r.ms / r.calls / 1000), culled: Date.now() < r.culledUntil, topError: Object.entries(r.errors).sort((a, b) => b[1] - a[1])[0]?.[0] || '' }));
}

function recentReport(n = 6, prefix = '', maxAgeMs = 7200000) {
  const now = Date.now();
  return Object.entries(db)
    .filter(([k, r]) => k.startsWith(prefix) && now - (r.last || 0) <= maxAgeMs && r.recent?.length)
    .map(([k, r]) => {
      const failS = r.recent.filter(([o]) => !o).reduce((a, [, s]) => a + s, 0);
      const fails = r.recent.filter(([o]) => !o).length;
      return {
        key: k, recentCalls: r.recent.length, recentFails: fails, recentPct: Math.round(100 * rate(r)),
        recentFailSec: failS, recentFailMin: Math.round(failS / 60), culled: now < r.culledUntil,
        lastError: r.lastError || Object.entries(r.errors || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || '',
      };
    })
    .filter((x) => x.recentFails > 0 || x.recentFailSec >= 10)
    .sort((a, b) => (b.recentFailSec - a.recentFailSec) || (b.recentFails - a.recentFails))
    .slice(0, n)
    .map(({ recentFailSec, ...rest }) => rest);
}

// First run: rebuild step history from the bot's log, so culling starts from what has already happened.
function seedFromLog() {
  const out = {}; let cur = null;
  let text = ''; try { text = fs.readFileSync(LOG, 'utf8'); } catch (_) { return out; }
  for (const line of text.split('\n')) {
    let m = line.match(/>> \[\w+\] (\w+)\((.*?)\)( \/\/|$)/);
    if (m) { let args = {}; try { args = JSON.parse(m[2]); } catch (_) {} cur = { key: 'step.' + keyOf(m[1], args), at: Date.parse(line.slice(0, 19) + 'Z') }; continue; }
    m = line.match(/<< (OK|FAIL) \((\d+)s\) (.*)/);
    if (m && cur) {
      const r = out[cur.key] ||= { calls: 0, ok: 0, fail: 0, ms: 0, failMs: 0, first: cur.at, last: 0, lastOk: 0, recent: [], errors: {}, lastError: '', culls: 0, culledUntil: 0, hours: {} };
      const ok = m[1] === 'OK', ms = 1000 * Number(m[2]);
      r.calls++; r.ms += ms; r.last = cur.at;
      if (ok) { r.ok++; r.lastOk = cur.at; } else { r.fail++; r.failMs += ms; const e = m[3].replace(/-?\d+/g, 'N').slice(0, 90); r.errors[e] = (r.errors[e] || 0) + 1; r.lastError = e; }
      r.recent.push([ok ? 1 : 0, Number(m[2])]); if (r.recent.length > WINDOW) r.recent.shift();
      cur = null;
    }
  }
  for (const r of Object.values(out)) { const ek = Object.entries(r.errors).sort((a, b) => b[1] - a[1]); r.errors = Object.fromEntries(ek.slice(0, 10)); }
  return out;
}

module.exports = { record, track, keyOf, culled, dead, losing, brief, report, recentReport, rate, configure, flush: flushAsync, flushSync: writeAtomic };
