// Shared world memory, resource/task deconfliction, chat routing, and hivemind state for N bots.
// In one process the maps below are enough. With SWARM_IPC=1 each bot is its own process: shared keys, claims, chat
// and teammate positions go through locked files so two writers cannot tear swarm.json or drop a claim.
const fs = require('fs'), path = require('path');

const VALID_CONTEXTS = new Set(['overworld_early', 'overworld_deep', 'the_nether', 'the_end', 'general']);
const SHARED_MEM_KEYS = ['tactics', 'places', 'danger', 'spawns', 'ledger', 'visited', 'forests', 'refuge', 'oldRefuges', 'farmChests', 'farmPerimeter', 'farmWell', 'farmWater', 'reputations', 'chatReplies', 'shrine'];
const HIVE_KEYS = ['playbook', 'experiments', 'episodes', 'reflections'];
const normName = (s) => String(s || '').replace(/^\./, '').trim().toLowerCase();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ipcOn = () => process.env.SWARM_IPC === '1';

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function writeAtomic(file, data) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function pause(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) { const t = Date.now(); while (Date.now() - t < ms); }
}

function dropLock(lockDir) {
  try { fs.rmSync(lockDir, { recursive: true, force: true }); } catch (_) {}
}
function withLock(lockDir, fn, waitMs = 1200) {
  const t0 = Date.now();
  for (;;) {
    try { fs.mkdirSync(lockDir); break; }
    catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES') throw e;
      try { if (fs.existsSync(lockDir) && Date.now() - fs.statSync(lockDir).mtimeMs > 2000) dropLock(lockDir); } catch (_) {}
      if (Date.now() - t0 > waitMs) { const err = new Error('swarm lock timeout'); err.code = 'SWARM_LOCK'; throw err; }
      pause(8);
    }
  }
  try { fs.writeFileSync(path.join(lockDir, 'owner'), `${process.pid} ${Date.now()}`); } catch (_) {}
  try { return fn(); }
  finally { dropLock(lockDir); }
}

function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }

function createSwarm({ rootDir, names = ['QwenVoyager'], roles = {}, seedMemFile, seedAgentFile, log = console.log, ipc = ipcOn() } = {}) {
  const botNames = [...new Set((names.length ? names : ['QwenVoyager']).map(String))];
  const nameSet = new Set(botNames.map(normName));
  const swarmFile = path.join(rootDir, 'swarm.json');
  const statusFile = path.join(rootDir, 'swarm-status.json');
  const ipcFile = path.join(rootDir, 'swarm-ipc.json');
  const lockDir = path.join(rootDir, 'swarm.lock');

  const data = {
    shared: { tactics: {}, places: {}, danger: [], spawns: [], ledger: [], visited: {}, forests: [], refuge: null, oldRefuges: [], farmChests: [], farmPerimeter: null, farmWell: null, farmWater: [], reputations: {}, chatReplies: true, shrine: null },
    hive: { playbook: {}, experiments: { active: null, history: [] }, episodes: [], reflections: [] },
  };
  let existing = readJson(swarmFile), seeded = false;
  if (!existing) {
    seeded = true;
    const sm = seedMemFile && readJson(seedMemFile);
    if (sm) for (const k of SHARED_MEM_KEYS) if (sm[k] !== undefined) data.shared[k] = sm[k];
    const sa = seedAgentFile && readJson(seedAgentFile);
    if (sa) {
      if (sa.playbook) data.hive.playbook = sa.playbook;
      if (sa.experiments) data.hive.experiments = { active: sa.experiments.active || null, history: sa.experiments.history || [] };
      if (Array.isArray(sa.episodes)) data.hive.episodes = sa.episodes.map((e) => ({ ...e, bot: e.bot || botNames[0] }));
      if (Array.isArray(sa.reflections)) data.hive.reflections = sa.reflections;
    }
  } else {
    if (existing.shared) Object.assign(data.shared, existing.shared);
    data.shared.reputations ||= {};
    data.shared.farmWater ||= [];
    if (data.shared.chatReplies === undefined) data.shared.chatReplies = true;
    if (existing.hive) Object.assign(data.hive, existing.hive);
    data.hive.playbook ||= {};
    data.hive.experiments ||= { active: null, history: [] };
    data.hive.experiments.history ||= [];
    data.hive.episodes ||= [];
    data.hive.reflections ||= [];
  }

  let pruned = 0;
  for (const k of Object.keys(data.hive.playbook || {})) {
    if (!VALID_CONTEXTS.has(k)) { delete data.hive.playbook[k]; pruned++; }
  }

  const dirtyKeys = new Set(), dirtyHive = new Set();
  let dirty = false, saveTimer = null, statusAt = 0, sharedMtime = 0;
  const markShared = (k) => { dirty = true; if (k) dirtyKeys.add(k); };
  const markHive = (k) => { dirty = true; if (k) dirtyHive.add(k); else HIVE_KEYS.forEach((x) => dirtyHive.add(x)); };

  function applyDisk(disk) {
    if (!disk) return;
    if (disk.shared) {
      for (const k of SHARED_MEM_KEYS) {
        if (dirtyKeys.has(k)) continue;
        if (disk.shared[k] !== undefined) data.shared[k] = disk.shared[k];
      }
      data.shared.reputations ||= {};
      data.shared.farmWater ||= [];
      if (data.shared.chatReplies === undefined) data.shared.chatReplies = true;
    }
    if (disk.hive) {
      for (const k of HIVE_KEYS) {
        if (dirtyHive.has(k)) continue;
        if (disk.hive[k] !== undefined) data.hive[k] = disk.hive[k];
      }
      data.hive.playbook ||= {};
      data.hive.experiments ||= { active: null, history: [] };
      data.hive.experiments.history ||= [];
      data.hive.episodes ||= [];
      data.hive.reflections ||= [];
    }
  }

  function reloadShared() {
    if (!ipc) return;
    try {
      const st = fs.statSync(swarmFile);
      if (st.mtimeMs === sharedMtime) return;
      applyDisk(readJson(swarmFile));
      sharedMtime = st.mtimeMs;
    } catch (_) {}
  }

  function mergeHive(dst, src, keys) {
    for (const k of keys) {
      if (k === 'episodes') {
        const seen = new Set((src.episodes || []).map((e) => e.id).filter(Boolean));
        dst.episodes = [...(src.episodes || [])];
        for (const e of data.hive.episodes || []) if (!e.id || !seen.has(e.id)) { dst.episodes.push(clone(e)); if (e.id) seen.add(e.id); }
        if (dst.episodes.length > 80) dst.episodes = dst.episodes.slice(-80);
      } else if (k === 'reflections') {
        const seen = new Set((src.reflections || []).map((r) => `${r.at}|${r.bot}|${r.thought}`));
        dst.reflections = [...(src.reflections || [])];
        for (const r of data.hive.reflections || []) {
          const id = `${r.at}|${r.bot}|${r.thought}`;
          if (!seen.has(id)) { dst.reflections.push(clone(r)); seen.add(id); }
        }
        dst.reflections = dst.reflections.slice(-20);
      } else if (k === 'playbook') {
        dst.playbook = { ...(src.playbook || {}) };
        for (const [ctx, rules] of Object.entries(data.hive.playbook || {})) {
          const have = new Set(dst.playbook[ctx] || []);
          dst.playbook[ctx] = [...(dst.playbook[ctx] || [])];
          for (const r of rules || []) if (!have.has(r)) dst.playbook[ctx].push(r);
        }
      } else if (k === 'experiments') {
        dst.experiments = clone(data.hive.experiments || src.experiments || { active: null, history: [] });
      } else dst[k] = clone(data.hive[k]);
    }
  }

  function mergeSharedKey(k, diskVal, localVal) {
    if (k === 'farmChests' && Array.isArray(localVal)) {
      const map = new Map();
      for (const c of diskVal || []) if (c) map.set(`${c.x},${c.y},${c.z},${c.dim || ''}`, c);
      for (const c of localVal) if (c) map.set(`${c.x},${c.y},${c.z},${c.dim || ''}`, clone(c));
      return [...map.values()];
    }
    if (k === 'reputations' && localVal && typeof localVal === 'object') {
      const out = { ...(diskVal || {}) };
      for (const [n, r] of Object.entries(localVal)) {
        const prev = out[n];
        if (!prev || (r.at || 0) >= (prev.at || 0)) out[n] = clone(r);
      }
      return out;
    }
    if ((k === 'ledger' || k === 'danger' || k === 'spawns' || k === 'forests' || k === 'oldRefuges' || k === 'farmWater') && Array.isArray(localVal)) {
      const seen = new Set((diskVal || []).map((x) => JSON.stringify(x)));
      const out = [...(diskVal || [])];
      for (const x of localVal) { const s = JSON.stringify(x); if (!seen.has(s)) { out.push(clone(x)); seen.add(s); } }
      return out;
    }
    if ((k === 'places' || k === 'tactics' || k === 'visited') && localVal && typeof localVal === 'object' && !Array.isArray(localVal)) {
      return { ...(diskVal || {}), ...clone(localVal) };
    }
    return clone(localVal);
  }

  const saveUnlocked = () => {
    saveSeq++;
    dirty = false;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    try { fs.mkdirSync(rootDir, { recursive: true }); writeAtomic(swarmFile, data); try { sharedMtime = fs.statSync(swarmFile).mtimeMs; } catch (_) {} } catch (e) { log(`swarm save: ${e.message}`); }
    dirtyKeys.clear(); dirtyHive.clear();
  };

  let saveSeq = 0, swarmWriting = false, swarmPending = false, statusSeq = 0, statusWriting = false;
  const saveAsync = async () => {
    if (ipc) return save();
    if (swarmWriting) { swarmPending = true; return; }
    swarmWriting = true;
    const mySeq = ++saveSeq;
    dirty = false;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const tmp = swarmFile + '.tmp';
    try {
      const json = JSON.stringify(data);
      await fs.promises.mkdir(rootDir, { recursive: true });
      if (mySeq !== saveSeq) return;
      await fs.promises.writeFile(tmp, json);
      if (mySeq !== saveSeq) return;
      await fs.promises.rename(tmp, swarmFile);
      try { sharedMtime = fs.statSync(swarmFile).mtimeMs; } catch (_) {}
      dirtyKeys.clear(); dirtyHive.clear();
    } catch (e) {
      if (mySeq === saveSeq) dirty = true;
      log(`swarm save: ${e.message}`);
    } finally {
      swarmWriting = false;
      if (swarmPending && mySeq === saveSeq) { swarmPending = false; void saveAsync(); }
      else swarmPending = false;
    }
  };
  const statusAsync = async (out) => {
    if (statusWriting) return;
    statusWriting = true;
    const mySeq = ++statusSeq, tmp = statusFile + '.tmp';
    try {
      const json = JSON.stringify(out);
      await fs.promises.mkdir(rootDir, { recursive: true });
      if (mySeq !== statusSeq) return;
      await fs.promises.writeFile(tmp, json);
      if (mySeq !== statusSeq) return;
      await fs.promises.rename(tmp, statusFile);
    } catch (_) {} finally { statusWriting = false; }
  };
  if (!ipc) {
    try {
      for (const f of fs.readdirSync(rootDir)) {
        if (/^swarm(?:-status|-ipc)?\.json\..*\.tmp$/.test(f)) try { fs.unlinkSync(path.join(rootDir, f)); } catch (_) {}
      }
    } catch (_) {}
  }

  const save = () => {
    if (!ipc) return saveUnlocked();
    try {
      fs.mkdirSync(rootDir, { recursive: true });
      withLock(lockDir, () => {
        const disk = readJson(swarmFile) || { shared: {}, hive: {} };
        const out = { shared: { ...(disk.shared || {}) }, hive: { ...(disk.hive || {}) } };
        if (!dirtyKeys.size && !dirtyHive.size && disk.shared) {
          applyDisk(disk);
          dirty = false;
          if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
          return;
        }
        for (const k of dirtyKeys) out.shared[k] = mergeSharedKey(k, disk.shared?.[k], data.shared[k]);
        if (dirtyHive.size) mergeHive(out.hive, disk.hive || {}, [...dirtyHive]);
        writeAtomic(swarmFile, out);
        applyDisk(out);
        try { sharedMtime = fs.statSync(swarmFile).mtimeMs; } catch (_) {}
        dirty = false; dirtyKeys.clear(); dirtyHive.clear();
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      });
    } catch (e) {
      log(`swarm save: ${e.message}`);
      if (e.code === 'SWARM_LOCK') { dirty = true; saveSoon(); }
    }
  };
  const saveSoon = () => {
    dirty = true;
    if (!saveTimer) { saveTimer = setTimeout(() => { saveTimer = null; if (ipc) save(); else void saveAsync(); }, ipc ? 200 : 1000); saveTimer.unref?.(); }
  };
  if (seeded || pruned) {
    save();
    if (seeded) log(`[swarm] seeded ${swarmFile}${pruned ? ` (pruned ${pruned} invalid playbook keys)` : ''}`);
    else if (pruned) log(`[swarm] pruned ${pruned} invalid playbook keys`);
  }
  process.on('exit', () => { if (dirty) save(); });

  const bots = new Map();
  const claims = new Map();
  const posClaims = new Map();
  const chatHandled = new Map();
  let lastSpoke = null, lastReply = null;

  function readIpc() {
    const d = readJson(ipcFile) || {};
    d.claims ||= {}; d.posClaims ||= {}; d.chatHandled ||= {};
    return d;
  }
  function writeIpc(d) { writeAtomic(ipcFile, d); }
  function loadClaimsFrom(d) {
    claims.clear(); posClaims.clear(); chatHandled.clear();
    const now = Date.now();
    for (const [k, c] of Object.entries(d.claims || {})) if (c && c.until > now) claims.set(k, c);
    for (const [k, c] of Object.entries(d.posClaims || {})) if (c && c.until > now) posClaims.set(k, c);
    for (const [k, t] of Object.entries(d.chatHandled || {})) if (t > now) chatHandled.set(k, t);
    lastSpoke = d.lastSpoke || lastSpoke;
    lastReply = d.lastReply || lastReply;
  }
  function dumpClaims(d) {
    d.claims = Object.fromEntries(claims);
    d.posClaims = Object.fromEntries(posClaims);
    d.chatHandled = Object.fromEntries(chatHandled);
    d.lastSpoke = lastSpoke; d.lastReply = lastReply;
    return d;
  }
  let ipcCache = null, ipcAt = 0;
  function withIpc(fn, write = true) {
    if (!ipc) return fn();
    if (!write && ipcCache && Date.now() - ipcAt < 60) { loadClaimsFrom(ipcCache); return fn(); }
    const tries = write ? 3 : 1;
    for (let i = 0; i < tries; i++) {
      try {
        return withLock(lockDir, () => {
          const d = readIpc(); loadClaimsFrom(d);
          const r = fn();
          if (write) writeIpc(dumpClaims(d));
          ipcCache = d; ipcAt = Date.now();
          return r;
        }, write ? 1200 : 300);
      } catch (e) {
        if (e.code !== 'SWARM_LOCK' && e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES') throw e;
      }
    }
    if (!write && ipcCache) { loadClaimsFrom(ipcCache); return fn(); }
    return write ? undefined : false;
  }
  function refreshBots() {
    if (!ipc) return;
    const st = readJson(statusFile);
    if (st?.bots) for (const [n, b] of Object.entries(st.bots)) bots.set(n, { ...(bots.get(n) || {}), ...b, name: n });
  }

  const isTeammate = (who, selfName) => {
    const n = normName(who);
    return !!n && nameSet.has(n) && (!selfName || n !== normName(selfName));
  };
  const isSelfOrTeammate = (who) => nameSet.has(normName(who));

  function updateBot(name, info) {
    const cur = bots.get(name) || { name };
    bots.set(name, { ...cur, ...info, name, updatedAt: Date.now() });
    if (botNames.length > 1 && Date.now() - statusAt > (ipc ? 1500 : 5000)) {
      statusAt = Date.now();
      try {
        const out = () => ({ at: new Date().toISOString(), chatReplies: isChatRepliesEnabled(), bots: Object.fromEntries(botNames.map((n) => [n, bots.get(n) || { name: n, connected: false }])) });
        if (ipc) withLock(lockDir, () => { refreshBots(); writeAtomic(statusFile, out()); });
        else void statusAsync(out());
      } catch (_) {}
    }
  }

  function statusSummary() {
    refreshBots();
    return botNames.map((n) => {
      const b = bots.get(n);
      if (!b || b.connected === false) return `${n}: offline`;
      const p = b.pos ? `${b.pos.x},${b.pos.y},${b.pos.z}` : '?';
      const ms = b.reached?.length ? ` [${b.reached.slice(-2).join(',')}]` : '';
      return `${n}: ${b.dim || '?'} (${p}) hp=${b.hp ?? '?'}/20${ms} ${b.doing || 'idle'}`;
    }).join('\n');
  }

  function nearTeammateFoot(dim, p, selfName) {
    if (!p) return false;
    refreshBots();
    const me = normName(selfName);
    for (const [n, b] of bots) {
      if (normName(n) === me || b.connected === false || b.dim !== dim || !b.pos) continue;
      if (Math.hypot(b.pos.x - p.x, b.pos.z - p.z) <= 1.5 && p.y >= b.pos.y - 1 && p.y <= b.pos.y + 1) return true;
    }
    return false;
  }

  function claim(key, botName, ttlMs = 120000) {
    return withIpc(() => {
      const now = Date.now(), c = claims.get(key);
      if (c && c.until > now && c.bot !== botName) return false;
      claims.set(key, { bot: botName, until: now + ttlMs });
      return true;
    });
  }
  function isClaimedByOther(key, botName) {
    return withIpc(() => {
      const now = Date.now(), c = claims.get(key);
      if (!c) return false;
      if (c.until <= now) { claims.delete(key); return false; }
      return c.bot !== botName;
    }, false);
  }
  function release(key, botName) {
    withIpc(() => {
      const c = claims.get(key);
      if (c && c.bot === botName) claims.delete(key);
    });
  }

  function prunePos(now = Date.now()) {
    for (const [k, c] of posClaims) if (c.until <= now) posClaims.delete(k);
  }
  function claimPos(dim, p, botName, radius = 4, ttlMs = 20000) {
    if (!p) return;
    withIpc(() => {
      const now = Date.now();
      prunePos(now);
      const mine = [...posClaims.entries()].filter(([, c]) => c.bot === botName).sort((a, b) => a[1].until - b[1].until);
      while (mine.length >= 4) posClaims.delete(mine.shift()[0]);
      posClaims.set(`${botName}:${dim}:${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`, { dim, x: p.x, y: p.y, z: p.z, r: radius, bot: botName, until: now + ttlMs });
    });
  }
  function isClaimedPos(dim, p, botName, radius = 4) {
    if (!p) return false;
    return withIpc(() => {
      const now = Date.now();
      for (const [k, c] of posClaims) {
        if (c.until <= now) { posClaims.delete(k); continue; }
        if (c.bot === botName || c.dim !== dim) continue;
        if (Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) < Math.max(radius, c.r)) return true;
      }
      return false;
    }, false);
  }
  function releaseAll(botName) {
    withIpc(() => {
      for (const [k, c] of claims) if (c.bot === botName) claims.delete(k);
      for (const [k, c] of posClaims) if (c.bot === botName) posClaims.delete(k);
    });
  }

  function noteBotSpoke(botName, text, { reply = false } = {}) {
    withIpc(() => {
      const now = Date.now();
      lastSpoke = { bot: botName, text, at: now };
      if (reply) lastReply = { bot: botName, text, at: now };
      const b = bots.get(botName) || { name: botName };
      bots.set(botName, { ...b, name: botName, lastSpokeAt: now, lastChat: text });
    });
  }
  const recentSpoke = (maxAgeMs = 120000) => { if (ipc) withIpc(() => {}, false); return lastSpoke && Date.now() - lastSpoke.at <= maxAgeMs ? lastSpoke : null; };
  const recentReply = (maxAgeMs = 90000) => { if (ipc) withIpc(() => {}, false); return lastReply && Date.now() - lastReply.at <= maxAgeMs ? lastReply : null; };
  const isChatRepliesEnabled = () => { reloadShared(); return data.shared.chatReplies !== false; };
  function setChatReplies(on, by = '') {
    data.shared.chatReplies = !!on;
    markShared('chatReplies');
    save();
    log(`[swarm] chat responses ${data.shared.chatReplies ? 'ON' : 'OFF'}${by ? ` (by ${by})` : ''}`);
    return data.shared.chatReplies;
  }
  function claimChatCommand(who, text) {
    return withIpc(() => {
      const now = Date.now(), key = `cmd:${normName(who)}|${String(text || '').trim().toLowerCase()}`;
      for (const [k, t] of chatHandled) if (t <= now) chatHandled.delete(k);
      if ((chatHandled.get(key) || 0) > now) return false;
      chatHandled.set(key, now + 1500);
      return true;
    });
  }

  function shouldReply(botName, who, text) {
    if (isSelfOrTeammate(who)) return false;
    const normTxt = String(text || '').replace(/(^|\s)\./g, '$1');
    const mentioned = botNames.find((n) => new RegExp(`\\b${esc(normName(n))}\\b`, 'i').test(normTxt));
    if (mentioned && normName(mentioned) !== normName(botName)) return false;
    refreshBots();
    if (!mentioned) {
      const rs = recentReply(90000) || recentSpoke(120000);
      const pref = (rs && bots.get(rs.bot)?.connected !== false) ? rs.bot : (botNames.find((n) => bots.get(n)?.connected) || botNames[0]);
      if (normName(pref) !== normName(botName)) return false;
    }
    return withIpc(() => {
      const now = Date.now(), key = `${normName(who)}|${String(text || '').trim().toLowerCase()}`;
      for (const [k, t] of chatHandled) if (t <= now) chatHandled.delete(k);
      if ((chatHandled.get(key) || 0) > now) return false;
      chatHandled.set(key, now + 1500);
      return true;
    });
  }

  // Shared player scores: hits and kills lower them, gifts raise them. All four bots use the same book.
  const REP_HIT = -8, REP_KILL = -24, REP_GIFT = 6, WARY_AT = -18, HOSTILE_AT = -40;
  function reputation(who) {
    const n = normName(who); if (!n) return null;
    reloadShared();
    data.shared.reputations ||= {};
    data.shared.farmWater ||= [];
    if (data.shared.chatReplies === undefined) data.shared.chatReplies = true;
    return data.shared.reputations[n] || null;
  }
  function stanceOf(who) {
    const s = reputation(who)?.score || 0;
    if (s <= HOSTILE_AT) return 'hostile';
    if (s <= WARY_AT) return 'wary';
    return 'neutral';
  }
  function noteReputation(who, delta, why) {
    const n = normName(who);
    if (!n || isSelfOrTeammate(n) || !Number.isFinite(delta) || !delta) return reputation(who);
    reloadShared();
    data.shared.reputations ||= {};
    data.shared.farmWater ||= [];
    if (data.shared.chatReplies === undefined) data.shared.chatReplies = true;
    const r = data.shared.reputations[n] || { name: String(who || '').replace(/^\./, ''), score: 0, hits: 0, kills: 0, gifts: 0 };
    r.score = Math.max(-100, Math.min(40, (r.score || 0) + delta));
    r.at = Date.now(); r.why = why || r.why;
    if (why === 'hit') r.hits = (r.hits || 0) + 1;
    if (why === 'kill') r.kills = (r.kills || 0) + 1;
    if (why === 'gift') r.gifts = (r.gifts || 0) + 1;
    data.shared.reputations[n] = r;
    markShared('reputations');
    saveSoon();
    return r;
  }

  function wrapShared(key, val) {
    if (!ipc || val === null || typeof val !== 'object') return val;
    return new Proxy(val, {
      get(t, p, r) {
        const x = Reflect.get(t, p, r);
        if (typeof p === 'symbol') return x;
        if (typeof x === 'function') {
          if (Array.isArray(t) && ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'copyWithin', 'fill'].includes(p)) {
            return (...args) => { const out = Array.prototype[p].apply(t, args); markShared(key); saveSoon(); return out; };
          }
          return x.bind(t);
        }
        if (x && typeof x === 'object') return wrapShared(key, x);
        return x;
      },
      set(t, p, v) { const ok = Reflect.set(t, p, v); markShared(key); saveSoon(); return ok; },
      deleteProperty(t, p) { const ok = Reflect.deleteProperty(t, p); markShared(key); saveSoon(); return ok; },
    });
  }

  function bindSharedMem(mem) {
    for (const k of SHARED_MEM_KEYS) {
      if (data.shared[k] === undefined && mem[k] !== undefined) data.shared[k] = mem[k];
      delete mem[k];
      Object.defineProperty(mem, k, {
        configurable: true, enumerable: false,
        get: () => { reloadShared(); return wrapShared(k, data.shared[k]); },
        set: (v) => { data.shared[k] = v; markShared(k); saveSoon(); },
      });
    }
    Object.defineProperty(mem, 'swarm', { value: swarm, enumerable: false, configurable: true });
    return mem;
  }

  const lastRefAt = Date.parse(data.hive.reflections.slice(-1)[0]?.at || '') || 0;
  const hasRole = (role) => { refreshBots(); return Object.values(roles || {}).includes(role) || [...bots.values()].some((b) => b?.role === role); };
  const hive = ipc ? new Proxy(data.hive, {
    get(t, p, r) {
      reloadShared();
      const x = Reflect.get(t, p, r);
      if (x && typeof x === 'object') {
        return new Proxy(x, {
          get(tt, pp, rr) {
            const y = Reflect.get(tt, pp, rr);
            if (typeof y === 'function') {
              return (...args) => { const out = y.apply(tt, args); markHive(p); saveSoon(); return out; };
            }
            return y;
          },
          set(tt, pp, v) { const ok = Reflect.set(tt, pp, v); markHive(p); saveSoon(); return ok; },
        });
      }
      return x;
    },
    set(t, p, v) { const ok = Reflect.set(t, p, v); markHive(p); saveSoon(); return ok; },
  }) : data.hive;
  if (ipc) {
    for (const k of SHARED_MEM_KEYS) {
      Object.defineProperty(data, '_shared_' + k, { enumerable: false });
    }
  }
  const sharedView = ipc ? new Proxy(data.shared, {
    get(t, p, r) { reloadShared(); return wrapShared(p, Reflect.get(t, p, r)); },
    set(t, p, v) { const ok = Reflect.set(t, p, v); markShared(p); saveSoon(); return ok; },
  }) : data.shared;
  const swarm = {
    names: botNames, size: botNames.length, bots, shared: sharedView, hive,
    save, saveSoon, isTeammate, isSelfOrTeammate, updateBot, hasRole, statusSummary, nearTeammateFoot,
    claim, isClaimedByOther, release, claimPos, isClaimedPos, releaseAll,
    noteBotSpoke, recentSpoke, recentReply, isChatRepliesEnabled, setChatReplies, claimChatCommand, shouldReply, bindSharedMem,
    reputation, stanceOf, noteReputation, REP_HIT, REP_KILL, REP_GIFT, WARY_AT, HOSTILE_AT,
    reflecting: false, lastReflectAt: lastRefAt, unreflectedDeaths: 0,
    queuedEpisode: null, lastReflectedEpisodeId: null, lastChats: [],
    ipc,
  };
  return swarm;
}

module.exports = { createSwarm, VALID_CONTEXTS, normName, withLock };
