// The Minecraft world plugin: connects the bot, describes what it sees, and offers its skills as tools.
const fs = require('fs'), path = require('path');
const { S, str, sleep } = require('../../agent/core');
const T = require('../../agent/telemetry');
const R = require('../../agent/records');
const { normName } = require('../../agent/swarm');
const { connect, goals } = require('./body');
const makeSkills = require('./skills');
const makeRun = require('./speedrun');
const makeEstate = require('./estate');
const makeFarmer = require('./farmer');
const makeHub = require('./hub');
const int = (description) => ({ type: 'integer', description });
const MIN_SOLO_SEC = {
  wood: 3, stone_pickaxe: 12, iron: 25, iron_pickaxe: 40,
  diamond: 60, diamond_pickaxe: 65, iron_armor: 90, obsidian: 90,
  nether: 120, fortress: 150, blaze_rod: 180, ender_pearl: 120,
  ender_eye: 240, end: 300, dragon: 360,
};
const MILESTONE_PREREQ = {
  diamond: ['iron_pickaxe'], diamond_pickaxe: ['diamond'],
  iron_armor: ['iron'], ender_eye: ['blaze_rod'], end: ['ender_eye'], dragon: ['end'],
};
const LOG_TEXT_TO_KEY = {
  'got wood': 'wood', 'made a stone pickaxe': 'stone_pickaxe', 'got iron': 'iron',
  'made an iron pickaxe': 'iron_pickaxe', 'is wearing full iron armor': 'iron_armor',
  'got diamonds': 'diamond', 'made a diamond pickaxe': 'diamond_pickaxe',
  'got 10 obsidian': 'obsidian', 'entered the Nether': 'nether',
  'found a Nether fortress': 'fortress', 'got a blaze rod': 'blaze_rod',
  'got an ender pearl': 'ender_pearl', 'made an eye of ender': 'ender_eye',
  'entered the End': 'end', 'killed the ender dragon': 'dragon',
};

module.exports = ({ dir, goal, log, botName, botIndex = 0, botCount = 1, swarm = null, role = 'runner' }) => {
  const NAME = botName || process.env.BOT_NAME || 'QwenVoyager';
  const file = path.join(dir, 'minecraft.json');
  const mem = (() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return { places: {} }; } })();
  if (swarm) swarm.bindSharedMem(mem);
  const save = () => {
    fs.writeFileSync(file + '.tmp', JSON.stringify(mem, null, 1));
    fs.renameSync(file + '.tmp', file);
    swarm?.saveSoon();
  };
  mem.records = R.ensureStore(mem.records);
  if (!mem.records.seeded || !mem.startedAt) {
    const logFiles = [path.join(dir, '..', 'logs', 'minecraft.log.old'), path.join(dir, '..', 'logs', 'minecraft.log')].filter((p) => fs.existsSync(p));
    let firstTs = null, lastRunTs = null, curLife = null, lastDeathTs = null, seededN = 0, filteredN = 0;
    for (const lf of logFiles) {
      try {
        for (const line of fs.readFileSync(lf, 'utf8').split('\n')) {
          const ts = Date.parse(line.slice(0, 19) + 'Z');
          if (!Number.isFinite(ts)) continue;
          if (!firstTs || ts < firstTs) firstTs = ts;
          let m;
          if ((m = line.match(/\[run\] \d+:\d\d (.+?) \(life #(\d+)\)/))) {
            if (m[1].trim() === 'start') { lastRunTs = ts; curLife = Number(m[2]); }
          } else if (line.includes('DIED ')) {
            lastDeathTs = ts; lastRunTs = null;
          } else if ((m = line.match(/\[milestone\] \S+ (.+?)! Life #(\d+)\./))) {
            const k = LOG_TEXT_TO_KEY[m[1]], lfNum = Number(m[2]);
            if (!k) continue;
            const base = (lastRunTs && curLife === lfNum) ? lastRunTs : lastDeathTs;
            if (base && ts >= base && ts - base < 7200000) {
              const res = R.recordAttempt(mem.records, k, Math.round((ts - base) / 1000), { lowerIsBetter: true, minValid: MIN_SOLO_SEC[k] || 0 });
              if (res.recorded) seededN++; else if (res.assisted) filteredN++;
            }
          }
        }
      } catch (_) {}
    }
    mem.startedAt ||= firstTs || Date.now();
    mem.records.seeded = true;
    save();
    log(`[records] seeded history from logs (${seededN} valid solo, ${filteredN} outliers filtered)`);
  }
  if (!mem.lifeStartAt) {
    const parsedDeath = mem.lastDeath?.at ? Date.parse(mem.lastDeath.at) : NaN;
    mem.lifeStartAt = Number.isFinite(parsedDeath) ? parsedDeath : (mem.run?.life === (mem.lives || 1) && mem.run?.at ? mem.run.at : Date.now());
    save();
  }
  // ---- downtime: life, run and total timers pause while the bot is offline ----
  // 'got diamonds in 37:56:17 trying' after a 38-hour outage: the clocks ran on while the PC was off. A heartbeat is kept
  // while connected; on joining, any gap since it moves every start time forward by the gap.
  const shiftStarts = (gap) => {
    if (mem.lifeStartAt) mem.lifeStartAt += gap;
    if (mem.startedAt) mem.startedAt += gap;
    if (mem.run?.at) mem.run.at += gap;
    mem.downtimeMs = (mem.downtimeMs || 0) + gap;
  };
  const absorbDowntime = () => {
    const now = Date.now();
    if (!mem.downtimeFixed && !mem.downtimeMs) {
      // First run with the heartbeat: find the outages in this bot's own log (it writes a line at least every minute,
      // so 5+ silent minutes is downtime) and take out those after each start time.
      try {
        const lf = path.join(__dirname, '..', '..', 'logs', `${NAME}.log`), gaps = [];
        let prev = null;
        for (const line of fs.readFileSync(lf, 'utf8').split('\n')) {
          const ts = Date.parse(line.slice(0, 19) + 'Z'); if (!Number.isFinite(ts)) continue;
          if (prev && ts - prev > 300000) gaps.push([prev, ts]); prev = ts;
        }
        if (prev && now - prev > 300000) gaps.push([prev, now]);
        const after = (t0) => gaps.filter(([a]) => a >= t0).reduce((n, [a, b]) => n + (b - a), 0);
        const dl = after(mem.lifeStartAt || now), dr = mem.run?.at ? after(mem.run.at) : 0, dt = after(mem.startedAt || now);
        if (mem.lifeStartAt) mem.lifeStartAt += dl; if (mem.run?.at) mem.run.at += dr; if (mem.startedAt) mem.startedAt += dt;
        mem.downtimeMs = dt; mem.downtimeFixed = true;
        log(`[clock] took ${R.fmtDur(Math.round(dl / 1000))} of downtime out of this life's clock (${gaps.length} outages in the log, ${R.fmtDur(Math.round(dt / 1000))} in all)`);
      } catch (e) { log(`[clock] could not read the log for past downtime: ${e.message}`); }
    } else if (mem.aliveAt) {
      const gap = now - mem.aliveAt;
      if (gap > 90000) { shiftStarts(gap); log(`[clock] offline ${R.fmtDur(Math.round(gap / 1000))}: life and run timers paused for it`); }
    }
    mem.aliveAt = now; save();
  };
  absorbDowntime();
  const elapsedInfo = (now = Date.now()) => {
    const lifeSec = Math.max(0, Math.round((now - (mem.lifeStartAt || now)) / 1000));
    const tryingSec = (mem.run?.life === (mem.lives || 1) && mem.run?.at) ? Math.max(0, Math.round((now - mem.run.at) / 1000)) : null;
    const sec = tryingSec ?? lifeSec;
    const totalSec = Math.max(0, Math.round((now - (mem.startedAt || now)) / 1000));
    const label = (tryingSec !== null && Math.abs(lifeSec - tryingSec) >= 15)
      ? `${R.fmtDur(tryingSec)} trying (${R.fmtDur(lifeSec)} since death)`
      : tryingSec !== null ? `${R.fmtDur(tryingSec)} trying` : `${R.fmtDur(lifeSec)} since death`;
    return { sec, tryingSec, lifeSec, totalSec, label };
  };
  let traps = null, shrine = null, body = null, sk = null, run = null, estate = null, farmer = null, hub = null, fails = 0, died = false, lastSayAt = 0, lastReplyAt = 0, lastRespawnAt = 0, chatHandler = null, episodeHandler = null;
  const POLICY_SCHEMA = {
    earlyGear: { type: 'enum', values: ['fast', 'shield', 'iron_first'], default: 'fast', contexts: ['overworld_early', 'overworld_deep'], description: 'fast=straight to diamonds; shield=make shield at iron_pickaxe; iron_first=make iron_chestplate+shield before diamond shaft' },
    spawnEscape: { type: 'enum', values: ['walk', 'dig_early', 'shelter_night'], default: 'walk', contexts: ['overworld_early'], description: 'walk=70-block walk off spawn cave; dig_early=35-block walk then dig; shelter_night=dig/wait at night if hostiles near & unarmored' },
    fightMargin: { type: 'int', min: 2, max: 10, default: 4, contexts: ['overworld_early', 'overworld_deep', 'the_nether'], description: 'HP buffer kept above expected combat damage before retreating' },
    recoverRisk: { type: 'enum', values: ['never_unarmed', 'cautious', 'normal'], default: 'cautious', contexts: ['overworld_early', 'overworld_deep'], description: 'never_unarmed=need weapon or armor to recover; cautious=skip unarmed night recovery; normal=recover whenever profitable' },
    lavaMargin: { type: 'int', min: 1, max: 2, default: 1, contexts: ['overworld_deep', 'the_nether'], description: 'clearance in blocks kept away from lava while pathing (1 or 2)' },
    portalPrep: { type: 'enum', values: ['minimal', 'full_armor'], default: 'minimal', contexts: ['overworld_deep', 'the_nether'], description: 'minimal=chestplate+golden_boots; full_armor=also smelt iron helmet+leggings if ore nearby' },
    blazeApproach: { type: 'enum', values: ['alcove', 'rush', 'bow'], default: 'alcove', contexts: ['the_nether'], description: 'alcove=fortress cover cell; rush=direct melee; bow=ranged' },
    blazeMinHealth: { type: 'int', min: 10, max: 16, default: 13, contexts: ['the_nether'], description: 'HP threshold to retreat and heal in blaze alcove' },
    extraFood: { type: 'int', min: 2, max: 6, default: 4, contexts: ['overworld_deep', 'the_nether'], description: 'carried food pieces required before Nether fortress' },
  };
  const classifyContext = (dim = body?.dim || 'overworld', y = body?.pos?.y ?? 64, reached = mem.reached || []) => {
    if (dim === 'the_end') return 'the_end';
    if (dim === 'the_nether') return 'the_nether';
    return ((reached || []).includes('iron_pickaxe') || (reached || []).includes('diamond') || y < 35) ? 'overworld_deep' : 'overworld_early';
  };
  const WEIGHTS = { wood: 5, stone_pickaxe: 10, iron: 15, iron_pickaxe: 22, diamond: 35, diamond_pickaxe: 42, iron_armor: 45, obsidian: 50, nether: 65, fortress: 75, blaze_rod: 95, ender_pearl: 110, ender_eye: 130, end: 160, dragon: 300 };
  const scoreEpisode = (reached = [], marks = [], value = 0) => Math.max(0, ...(reached || []).map((k) => WEIGHTS[k] || 0)) + Math.min(15, Math.round((Number(value) || 0) / 2)) + (marks || []).length;
  const getPolicy = () => {
    const cur = mem.tactics || {}, out = {};
    for (const [k, sp] of Object.entries(POLICY_SCHEMA)) {
      if (sp.type === 'int') out[k] = Number.isFinite(Number(cur[k])) ? Math.max(sp.min, Math.min(sp.max, Math.round(Number(cur[k])))) : sp.default;
      else out[k] = sp.values.includes(cur[k]) ? cur[k] : sp.default;
    }
    return out;
  };
  const setPolicy = (patch = {}) => {
    mem.tactics ||= {};
    const changed = [];
    for (const [k, raw] of Object.entries(patch || {})) {
      const sp = POLICY_SCHEMA[k]; if (!sp) continue;
      const from = getPolicy()[k];
      let to = from;
      if (sp.type === 'int') { if (!Number.isFinite(Number(raw))) continue; to = Math.max(sp.min, Math.min(sp.max, Math.round(Number(raw)))); }
      else if (sp.values.includes(raw)) to = raw;
      else continue;
      mem.tactics[k] = to;
      if (to !== from) { changed.push({ key: k, from, to, contexts: sp.contexts }); log(`[policy] ${k}: ${from} -> ${to}`); }
    }
    if (changed.length) save();
    return { changed, policy: getPolicy() };
  };
  const formatAllowedKnobs = (ctx) => Object.entries(POLICY_SCHEMA)
    .filter(([, sp]) => !sp.contexts?.length || sp.contexts.includes(ctx))
    .map(([k, sp]) => `- ${k} (${sp.type === 'int' ? `${sp.min}..${sp.max}` : sp.values.join('|')}, now=${JSON.stringify(getPolicy()[k])}): ${sp.description}`)
    .join('\n') || '(none)';
  let lastChatIn = '', lastChatInAt = 0;
  const heard = [];
  const chatRepliesOn = () => (swarm ? swarm.isChatRepliesEnabled() : mem.chatReplies !== false);
  const setChatReplies = (on, by = '') => {
    if (swarm) return swarm.setChatReplies(on, by);
    mem.chatReplies = !!on; save();
    log(`[chat] responses ${mem.chatReplies ? 'ON' : 'OFF'}${by ? ` (by ${by})` : ''}`);
    return mem.chatReplies;
  };
  const say = (text, { force = false, reply = false, bypassMute = false } = {}) => {
    const clean = String(text || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\/+/, '').slice(0, 140);
    if (!clean || !body || body.ended || shrine?.secret?.()) return false; /* near the monument not a word */
    if (reply && !bypassMute && !chatRepliesOn()) return false;
    if (!bypassMute && Date.now() - lastSayAt < (reply ? 2000 : force ? 15000 : 90000)) return false;
    lastSayAt = Date.now();
    if (reply && !bypassMute) lastReplyAt = lastSayAt;
    log(`chat <${NAME}> ${clean}`);
    swarm?.noteBotSpoke(NAME, clean, { reply: reply && !bypassMute });
    try { body.bot.chat(clean); } catch (_) {}
    return true;
  };
  const statusLine = () => {
    if (!body || body.ended) return 'reconnecting right now';
    const marks = mem.run?.marks?.slice(-3).join(', ');
    const el = elapsedInfo();
    return `life #${mem.lives || 1}: ${body.doing || 'idle'} (${body.dim}, hp ${Math.round(body.bot.health)}, food ${body.bot.food}, ${el.label})${marks ? ` [${marks}]` : ''}`.slice(0, 140);
  };

  // ---- connection: rejoin for ever ----
  async function ready() {
    while (!body || body.ended) {
      try {
        body = await connect(NAME, log, mem, swarm); fails = 0; body.role = role;
        dress(body);
        const me = body;
        absorbDowntime(); // a disconnect with the process still up is downtime too
        const syncSwarm = () => swarm?.updateBot(NAME, {
          pos: me.pos.floored(), dim: me.dim, hp: Math.round(me.bot.health), food: me.bot.food,
          foodCount: me.foodCount(), role, respawnedAt: lastRespawnAt || 0,
          doing: me.doing, phase: me.phase, reached: mem.reached || [], life: mem.lives || 1, connected: !me.ended,
          clientTps: me.clientTps ?? null, serverTps: me.serverTps ?? null, workSpots: me.workSpots?.() ?? 0,
          combat: !!me.fighting || (me.dim === 'the_nether' && (me.hostiles?.(16)?.length || 0) > 0) || (me.hostiles?.(6)?.length || 0) >= 2, // the watchdog leaves a fight alone
        });
        syncSwarm();
        const beat = setInterval(() => { // where it is, for status.json
          if (me.ended) return clearInterval(beat);
          mem.aliveAt = Date.now(); if (Date.now() - (mem.aliveSavedAt || 0) > 30000) { mem.aliveSavedAt = Date.now(); save(); }
          if (me.bot.health > 0) { me.lastItems = me.bot.inventory.items().length; me.lastValue = worth(me); me.lastGear = { armor: me.armor(), weapon: me.weapon()?.name || 'none', shield: !!(me.find('shield') || me.bot.inventory.slots[45]?.name === 'shield') }; }
          syncSwarm();
          { const k = `${me.dim}:${Math.floor(me.pos.x / 16)},${Math.floor(me.pos.z / 16)}`; mem.visited ||= {}; mem.visited[k] = Date.now(); const ks = Object.keys(mem.visited); if (ks.length > 6000) for (const x of ks.sort((a, c) => mem.visited[a] - mem.visited[c]).slice(0, 1000)) delete mem.visited[x]; }
          try { const t = me.bot.targetDigBlock, el = elapsedInfo(); fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ at: new Date().toISOString(), pos: me.pos.floored(), dim: me.dim, health: Math.round(me.bot.health), food: me.bot.food, day: me.isDay(), tod: me.bot.tod(), lifeSec: el.lifeSec, attemptSec: el.tryingSec, totalTryingSec: el.totalSec, reflex: me.fighting, digging: t ? `${t.name} ${t.position}` : null, walking: me.bot.pathfinder.isMoving(), held: me.bot.heldItem?.name, doing: me.doing, items: me.bot.inventory.items().map((i) => `${i.name} ${i.count}`).join(', ') }, null, 1)); } catch (_) {}
          // Dusk on the surface with no weapon: stop and head for the refuge while there is light to walk by. A forestry
          // trip and a speedrun were both caught out at dusk and killed within minutes of dark. Within 90 only: from the
          // forest 230 off, across the lake, the walk home is the night out in the open (life #226); dig in there instead.
          try {
            const tod = me.bot.tod?.(), r = mem.refuge;
            if (me.dim === 'overworld' && tod > 11300 && tod < 12600 && !me.weapon() && me.roof() === null && me.hostiles(22, 8).length > 0 && r && Math.hypot(r.x - me.pos.x, r.z - me.pos.z) < 90 && /forestry|explore|speedrun|farm|voyage|plant/.test(me.doing || '') && !me.cancelled && me.due('duskHome', 120000)) {
              me.cancelled = 'dusk: back to the refuge before dark'; log('  dusk with no weapon on the surface: stopping to head for the refuge');
            }
          } catch (_) {}
        }, 5000);
        const modOpts = { swarm, botName: NAME, botIndex, botCount, role };
        sk = makeSkills(body, log, mem, save, modOpts);
        run = makeRun(body, sk, log, mem, save, modOpts); sk.setShaft?.((y, until) => run.digDown(y, until));
        estate = makeEstate(body, sk, run, log, mem, save, modOpts);
        farmer = makeFarmer(body, sk, estate, run, log, mem, save, { ...modOpts, say });
        hub = makeHub(body, sk, run, log, mem, save); run.setHub(hub); body.hub = hub; run.setFarm?.(farmer);
        try { traps = require('./traps')(body, sk, log); } catch (e) { log('traps: ' + e.message); }
        try { require('./survey')(body, { center: () => estate.center(), swarm, botName: NAME }); } catch (e) { log('survey: ' + e.message); }
        try { require('./ledger')(body, { botName: NAME }); } catch (e) { log('ledger: ' + e.message); }
        try { shrine = require('./shrine')({ body, log, mem, save, swarm, craft: sk.craft, goTo: sk.goTo, toY: sk.toY }); } catch (e) { log('shrine: ' + e.message); }
        mem.keepSaplings = false; save(); // a voyage cut short must not leave it on
        me.bot.once('end', () => { swarm?.updateBot(NAME, { connected: false }); swarm?.releaseAll(NAME); });
        me.bot.on('death', () => { died = true; });
        me.bot.on('spawn', () => setTimeout(() => { // where deaths send it: the estate is built around this
          if (!lastRespawnAt && !me.ended && me.bot.health > 0) lastRespawnAt = Date.now();
          if (!died || me.ended || !(me.bot.health > 0)) return; died = false;
          lastRespawnAt = Date.now();
          const p = me.pos.floored();
          /* the bed at the End portal is no home: all bots share this list, and three farmers set out for it, 1800 blocks from their fields */
          const outpost = mem.endSpawn && Math.hypot(mem.endSpawn.x - p.x, mem.endSpawn.z - p.z) < 60;
          if (!outpost) { mem.spawns = (mem.spawns || []).concat([{ x: p.x, y: p.y, z: p.z, dim: me.dim }]).slice(-30); save(); }
          log(`respawned at ${p} in ${me.dim}`);
          if (mem.hub && Math.hypot(mem.hub.x - p.x, mem.hub.z - p.z) > 12) { log(`  hub: respawned away from the hub, so its bed is gone; it must be rebuilt at ${mem.hub.x},${mem.hub.y},${mem.hub.z}`); mem.hubSite = { x: mem.hub.x, y: mem.hub.y, z: mem.hub.z, dim: mem.hub.dim }; delete mem.hub; save(); }
        }, 1500));
        const ms = setInterval(() => { if (me.ended) return clearInterval(ms); try { milestones(me); } catch (_) {} }, 3000);
        me.bot.on('death', () => {
          const curLife = mem.lives || 1;
          const el = elapsedInfo();
          const reached = [...(mem.reached || [])];
          const marks = mem.run?.life === curLife ? [...(mem.run.marks || [])] : [];
          const durationSec = el.lifeSec;
          const items = me.lastItems || 0, val = me.lastValue || 0;
          const assisted = !!mem.lifeAssisted;
          if (mem.death) {
            mem.death.items = items; mem.death.value = val; mem.death.durationSec = durationSec;
            mem.death.lifeSec = el.lifeSec; mem.death.tryingSec = el.tryingSec; mem.death.elapsedLabel = el.label;
            mem.death.assisted = assisted; mem.death.milestones = reached; mem.death.marks = marks;
            mem.death.context = classifyContext(mem.death.dim, mem.death.y, reached);
            mem.death.score = scoreEpisode(reached, marks, val);
          }
          const ep = mem.death ? { id: `life-${curLife}-${mem.death.at}`, ...mem.death, pos: `(${mem.death.x}, ${mem.death.y}, ${mem.death.z})`, policy: getPolicy() } : null;
          if (ep) {
            if (body.eggHeld > 0 || body.headsHeld > 0) { const q = body.diedAt || body.pos.floored(); (mem.eggGraves ||= []).push({ x: q.x, y: q.y, z: q.z, dim: body.diedDim || body.dim, egg: body.eggHeld || 0, heads: body.headsHeld || 0, life: mem.lives, at: Date.now(), tries: 0 }); mem.eggGraves = mem.eggGraves.slice(-6); body.eggHeld = body.headsHeld = 0; }
            if (body.rodsHeld > 0 || body.pearlsHeld > 0 || body.eyesHeld > 0) { const q = body.diedAt || body.pos.floored(); mem.rodGraves = [...(mem.rodGraves || []), { x: q.x, y: q.y, z: q.z, dim: body.diedDim || body.dim, rods: body.rodsHeld || 0, pearls: body.pearlsHeld || 0, eyes: body.eyesHeld || 0, life: mem.lives, tries: 0 }].slice(-30); body.rodsHeld = body.pearlsHeld = body.eyesHeld = 0; }
            mem.recentDeaths = [...(mem.recentDeaths || []), {
              id: ep.id, life: curLife, at: ep.at, dim: ep.dim, surface: ep.surface, tod: ep.tod,
              context: ep.context, pos: ep.pos, doing: ep.doing, phase: ep.phase, cause: ep.cause,
              near: (ep.near || []).slice(0, 6), gear: ep.gearTxt, milestones: ep.milestones, marks: ep.marks,
              score: ep.score, durationSec, tryingSec: el.tryingSec, elapsedLabel: el.label, assisted,
            }].slice(-8);
            log(`[death:time] life #${curLife} lasted ${el.label}`);
            const sRec = R.recordAttempt(mem.records, 'episode_score', ep.score, { lowerIsBetter: false, assisted });
            if (sRec.badge) {
              log(`[record] episode_score: ${ep.score} — ${sRec.badge} (#${sRec.rank}/${sRec.total}, top ${sRec.pct}%) [life #${curLife}]`);
              if (sRec.announceChat && ep.score >= 35) say(`${sRec.badge} episode score ${ep.score} (#${sRec.rank}/${sRec.total}, top ${sRec.pct}%)!`, { force: true });
            }
          }
          me.lastItems = 0; me.lastValue = 0; me.lastGear = { armor: [], weapon: 'none', shield: false };
          me.events = []; me.phase = ''; me.playerGiftAt = 0; me.playerGiftBy = '';
          mem.entombedFails = 0; mem.digOutFails = 0; me.resettingLife = false;
          mem.lives = curLife + 1; mem.reached = []; mem.lifeStartAt = Date.now();
          mem.lifeAssisted = false; mem.lifeRestocked = false;
          swarm?.releaseAll(NAME);
          mem.lastDeath = { at: new Date().toISOString(), had: mem.reachedBefore };
          save();
          if (ep && role !== 'farmer') episodeHandler?.(ep);
        });
        const handleChat = (who, text, { isWhisper = false } = {}) => {
          const whoNorm = normName(who), cleanText = String(text || '').trim();
          if (!whoNorm || !cleanText || (swarm ? swarm.isSelfOrTeammate(who) : whoNorm === normName(NAME))) return;
          if (/^(\[milestone\]|update:|NEW RECORD|TOP 1%|#2 ALL-TIME)/.test(cleanText)) return;
          const dedupeKey = `${whoNorm}|${cleanText}`;
          if (dedupeKey === lastChatIn && Date.now() - lastChatInAt < 600) return;
          lastChatIn = dedupeKey; lastChatInAt = Date.now();
          if (botIndex === 0 || cleanText.toLowerCase().includes(normName(NAME))) log(`chat <${who}> ${cleanText}`);
          const cmdMatch = cleanText.match(/^!(?:bot)?chat(?:\s+(on|off|toggle|status))?$/i)
            || cleanText.match(/^!replies(?:\s+(on|off|toggle|status))?$/i)
            || cleanText.match(/^!(mute|unmute)$/i);
          if (cmdMatch) {
            if (swarm && !swarm.claimChatCommand(who, cleanText)) return;
            const raw = (cmdMatch[1] || 'toggle').toLowerCase();
            if (raw === 'status') {
              say(`Bot chat responses: ${chatRepliesOn() ? 'ON' : 'OFF'} (!chat on/off/toggle)`, { force: true, reply: true, bypassMute: true });
              return;
            }
            const next = (raw === 'on' || raw === 'unmute') ? true : (raw === 'off' || raw === 'mute') ? false : !chatRepliesOn();
            setChatReplies(next, who);
            if (!next) heard.length = 0;
            say(`Bot chat responses: ${next ? 'ON (!chat off to mute)' : 'OFF (!chat on to enable)'}`, { force: true, reply: true, bypassMute: true });
            return;
          }
          if (!chatRepliesOn()) return;
          const nameEsc = NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const mentionsAny = new RegExp(`(^|[^a-z0-9_])\\.?(qwen\\w*|voyager\\w*|bots?|${nameEsc})\\b`, 'i').test(cleanText);
          const recentFollowup = !!(swarm ? swarm.recentReply(90000) : (Date.now() - lastReplyAt < 90000));
          const looksQuestion = /\?|what.*doing|status|where are|why|how|^(hi|hello|hey|sup|yo)\b|starv|died|stuck/i.test(cleanText);
          const directive = mentionsAny && /\b(stop|come|follow|give|drop|help|build|wait|pause|go|make|get|mine|kill|craft|dig|bring)\b/i.test(cleanText);
          if (swarm && !swarm.shouldReply(NAME, who, cleanText)) return;
          if (directive) {
            heard.push(`${who}: ${cleanText.slice(0, 150)}`); if (heard.length > 6) heard.shift();
            body.cancelled = 'a player spoke to you';
            chatHandler?.(who, cleanText);
            return;
          }
          if (isWhisper || mentionsAny || recentFollowup || looksQuestion) chatHandler?.(who, cleanText);
        };
        body.bot.on('chat', (who, text) => handleChat(who, text));
        body.bot.on('whisper', (who, text) => handleChat(who, text, { isWhisper: true }));
        body.bot.on('messagestr', (raw) => {
          const s = String(raw || '').trim();
          const m = s.match(/^<(?:\[[^\]]+\]\s*)?\.?([A-Za-z0-9_]{2,16})>\s+(.+)$/) || s.match(/^\[[^\]]+\]\s+\.?([A-Za-z0-9_]{2,16}):\s+(.+)$/);
          if (m && !/^(Server|Console|Rcon)$/i.test(m[1])) handleChat(m[1], m[2]);
        });
      } catch (e) { const w = Math.min(120, 15 * ++fails); log(`join failed (${e.message}); retrying in ${w}s`); body = null; await sleep(w * 1000); }
    }
    // Joined dead and the server never respawned it: this waited for ever. Ask for the respawn, then rejoin.
    for (const t0 = Date.now(); !body.ended && !(body.bot.health > 0);) { await sleep(500); const w = Date.now() - t0; if (w > 20000 && w < 21000) { log('dead on join for 20 s; asking to respawn'); try { body.bot.respawn(); } catch (_) {} } if (w > 90000) { T.record('loop.guard:respawn', false, w, ''); log('still dead after 90 s; rejoining'); try { body.bot.end('stuck dead'); } catch (_) {} await sleep(2000); break; } }
    if (body.ended) return ready();
  }

  // ---- milestones: announced in chat the first time each is reached in a life ----
  const MILESTONES = [
    ['wood', 'got wood', (b) => b.items().some((i) => /_log$/.test(i.name))],
    ['stone_pickaxe', 'made a stone pickaxe', (b) => /stone_pickaxe|iron_pickaxe|diamond_pickaxe/.test(b.items().map((i) => i.name).join())],
    ['iron', 'got iron', (b) => b.count('iron_ingot') + b.count('raw_iron') > 0 || b.items().some((i) => /^iron_/.test(i.name))],
    ['iron_pickaxe', 'made an iron pickaxe', (b) => b.count('iron_pickaxe') > 0],
    ['iron_armor', 'is wearing full iron armor', (b) => b.armor().filter((n) => /iron|diamond/.test(n)).length >= 4],
    ['diamond', 'got diamonds', (b) => b.count('diamond') > 0 || b.items().some((i) => /^diamond_/.test(i.name))],
    ['diamond_pickaxe', 'made a diamond pickaxe', (b) => b.count('diamond_pickaxe') > 0],
    ['obsidian', 'got 10 obsidian', (b) => b.count('obsidian') >= 10],
    ['nether', 'entered the Nether', (b) => b.dim === 'the_nether'],
    ['fortress', 'found a Nether fortress', () => !!mem.places?.fortress && mem.reached?.includes('nether')],
    ['blaze_rod', 'got a blaze rod', (b) => b.count('blaze_rod') > 0],
    ['ender_pearl', 'got an ender pearl', (b) => b.count('ender_pearl') > 0],
    ['ender_eye', 'made an eye of ender', (b) => b.count('ender_eye') > 0],
    ['end', 'entered the End', (b) => b.dim === 'the_end'],
    ['dragon', 'killed the ender dragon', () => !!mem.dragonDead && mem.dragonLife === mem.lives],
  ];
  function milestones(b) {
    if (!(b.bot.health > 0)) return;
    mem.reached = mem.reached || []; mem.milestones = mem.milestones || {}; mem.lives = mem.lives || 1;
    for (const [key, text, test] of MILESTONES) {
      if (mem.reached.includes(key) || !test(b)) continue;
      const el = elapsedInfo();
      const nearGift = !!(b.playerGiftAt && Date.now() - b.playerGiftAt < 25000 && key !== 'wood');
      const missingPre = (MILESTONE_PREREQ[key] || []).some((p) => !(mem.reached || []).includes(p));
      const tooFast = (MIN_SOLO_SEC[key] || 0) > 0 && el.sec < MIN_SOLO_SEC[key];
      if (nearGift) mem.lifeAssisted = true;
      const assisted = !!(mem.lifeAssisted || mem.lifeRestocked || nearGift || missingPre || tooFast);
      mem.reached.push(key); mem.reachedBefore = key;
      b.recordEvent?.(`milestone: ${text}`);
      const n = mem.milestones[key] = (mem.milestones[key] || 0) + 1;
      const rec = R.recordAttempt(mem.records, key, el.sec, { lowerIsBetter: true, assisted, minValid: MIN_SOLO_SEC[key] || 0 });
      const msg = `[milestone] ${NAME} ${text} in ${el.label}! Life #${mem.lives}. Reached ${n} time${n > 1 ? 's' : ''} after ${mem.lives - 1} death${mem.lives === 2 ? '' : 's'}.${rec.assisted ? ' [assisted]' : ''}`;
      log(msg); try { b.bot.chat(msg.slice(0, 250)); } catch (_) {} save();
      if (rec.badge) {
        log(`[record] ${key}: ${R.fmtDur(el.sec)} (${el.label}) — ${rec.badge} (#${rec.rank}/${rec.total}, top ${rec.pct}%${rec.prevBest != null ? `, prev best ${R.fmtDur(rec.prevBest)}` : ''}) [life #${mem.lives}]`);
        b.recordEvent?.(`record: ${key} ${R.fmtDur(el.sec)} (${rec.badge} #${rec.rank}/${rec.total})`);
        if (rec.announceChat) say(`${rec.badge} for ${key.replace(/_/g, ' ')}: ${R.fmtDur(el.sec)} (#${rec.rank}/${rec.total}${rec.prevBest != null && rec.rank === 1 ? `, beat ${R.fmtDur(rec.prevBest)}` : `, top ${rec.pct}%`})!`, { force: true });
      }
      if (!rec.announceChat && /^(diamond|nether|fortress|blaze_rod|end)$/.test(key)) say(`update: ${text} in ${R.fmtDur(el.sec)} (life #${mem.lives}, hp ${Math.round(b.bot.health)})`);
    }
  }

  // ---- what the carried things are worth: minutes it would take to get them again ----
  const WORTH = { diamond_pickaxe: 6, diamond_sword: 3, diamond: 1, iron_pickaxe: 3, iron_sword: 1.5, iron_ingot: 0.4, raw_iron: 0.3, obsidian: 0.6, flint_and_steel: 1,
    bucket: 1.5, water_bucket: 2, lava_bucket: 2, blaze_rod: 2.5, ender_pearl: 2.5, ender_eye: 5, golden_boots: 2, bow: 2, arrow: 0.05, shield: 1.5, white_bed: 4, chest: 0.5 };
  function worth(b = body) {
    let v = 0;
    for (const i of b.items()) {
      const n = i.name, w = WORTH[n] ?? (/^iron_(helmet|chestplate|leggings|boots)$/.test(n) ? 2 : /^diamond_(helmet|chestplate|leggings|boots)$/.test(n) ? 5 : /_bed$/.test(n) ? 4 : /_log$/.test(n) ? 0.15 : 0);
      v += w * i.count;
    }
    return Math.round(v * 10) / 10;
  }

  // ---- the plan ----
  // First unmet step wins; steps marked auto run without asking the model (agent/core.js).
  // Design rules, from the loops the earlier versions fell into:
  //  - No step is triggered by a condition that its own failure leaves unchanged (food search when hurt, retried every
  //    8 minutes, rubber-banded the bot between the work site and the wilderness). Such steps run once per life.
  //  - Respawning restores full health and food. While what is carried is worth little (or sits in the hub chest),
  //    being hurt is not worth a trip: carry on. Valuables are protected by storing them, not by fleeing to find food.
  //  - Every life starts where the last one left its things: the hub (bed, chest, furnace) deep by the diamonds.
  //  - Wood is fetched in bulk once (a voyage), not six logs per life from 120 blocks away.
  let anchor = null, lowSince = 0;
  const trail = []; // a position every 20 s for 15 min: 'one spot' that a swim to a waterfall 9 away does not reset
  // Its skin (skins/skins.json: name -> link), asked of the server's /skin command once per link, and again if it was refused.
  const LIVE = !process.env.MC_HOST && path.resolve(dir).startsWith(path.join(__dirname, '../../memory')); // not a test's own folder
  function dress(b) {
    let url = null; try { url = JSON.parse(fs.readFileSync(path.join(__dirname, '../../skins/skins.json'), 'utf8'))[NAME]; } catch (_) {}
    if (!url || mem.skin === url || !LIVE || Date.now() - (mem.skinTryAt || 0) < 300000) return;
    setTimeout(() => {
      if (b.ended) return; mem.skinTryAt = Date.now(); let said = []; const on = (m) => { if (/skin/i.test(String(m))) said.push(String(m).slice(0, 120)); };
      b.bot.on('messagestr', on); try { b.bot.chat(`/skin url ${url} classic`); } catch (_) {}
      setTimeout(() => { b.bot.removeListener('messagestr', on); const ok = said.some((x) => /changed|success|updated|has been set|applied/i.test(x)) && !said.some((x) => /error|invalid|fail|not found/i.test(x)); if (ok) mem.skin = url; save(); T.record('skin', ok, 0, said[0] || 'no answer'); log(`[skin] ${ok ? 'on' : 'not on'}: ${said.join(' | ') || 'no answer'}`); }, 25000);
    }, 9000);
  }
  function* suggestAll() {
    const b = body, has = (n) => b.count(n), bot = b.bot;
    const step = (name, args, why, auto = true) => ({ name, args, why, auto });
    // memory/move_out.json asks every bot to put all it has into the farm chests, for a change of names.
    if (LIVE && fs.existsSync(path.join(__dirname, '../../memory/move_out.json'))) {
      if (body.dim !== 'overworld') { yield step('use_portal', {}, 'home, to move out'); return; }
      yield body.count('blaze_rod') || body.count('ender_pearl') ? step('bank_rods', {}, 'rods and pearls first') : step('move_out', {}, 'everything into the chests before the new names'); return;
    }
    const once = (key, s) => { mem.once ||= {}; if (mem.once[key] === mem.lives) return null; mem.once[key] = mem.lives; save(); return s; }; // at most once per life
    const pick = (re) => bot.inventory.items().some((i) => re.test(i.name) && /_pickaxe$/.test(i.name));
    const wears = (re) => b.items().some((i) => re.test(i.name));
    const armorOn = () => b.armor().some((n) => /_chestplate$/.test(n));
    // At spawn means at its height too: 100 blocks under it (diamonds at y -32, 1 of 3 found) counted as 'within 40', and
    // planting saplings there dragged it up a 50-block staircase that wore out all three pickaxes (life #214).
    const atSpawn = () => { const g = b.spawnGround?.()?.y ?? estate.center().y; return b.pos.y >= g - 12 && b.pos.y <= g + 24; };
    const ow = b.dim === 'overworld', open = ow && b.roof() === null, night = !b.isDay();
    const reached = (k) => (mem.reached || []).includes(k);
    const hasLocalFood = () => ow && open && (has('wheat') >= 3 || estate.hasRipeNearby() || b.blocks(['sweet_berry_bush'], 24, 1).length > 0 || Object.values(bot.entities).some((e) => /^(cow|pig|sheep|chicken|rabbit|mooshroom)$/.test(e.name || '') && e.position.distanceTo(b.pos) < 44 && Object.values(bot.entities).filter((o) => o.name === e.name && o.position.distanceTo(e.position) < 32).length >= 3));
    const v = worth(), H = hub?.hub(), atHub = hub?.near(60);
    // Hopeless: under 1 health, food 0, nothing to eat, in one spot at y 30 for 4+ hours (QwenVoyager3) while the plan
    // offered ender eyes and pearls. It can never heal there: end the life and start fresh at spawn.
    // A farmer that has to give up goes at the mobs (keeps moving, may walk out, else dies fighting) rather than drowning.
    const giveUp = (why) => (role === 'farmer' && b.hostiles(40).length && !T.culled('step.charge_mobs') ? step('charge_mobs', {}, `${why} (going at the mobs instead of waiting)`) : step('end_life', { force: true }, why));
    { const now = Date.now(); if (!anchor || anchor.dim !== b.dim || b.pos.distanceTo(anchor.pos) > 8) anchor = { pos: b.pos.clone(), dim: b.dim, at: now };
      if (bot.health <= 4 && bot.food <= 2 && !b.foodCount() && !hasLocalFood() && now - anchor.at > 240000 && now - (mem.endLifeAt || 0) > 300000) {
        mem.endLifeAt = now; save(); yield step('end_life', {}, `starving at ${Math.round(bot.health)} health, no food, ${Math.round((now - anchor.at) / 60000)} min in one spot: respawn fresh`); return;
      }
      // Trapped and carrying nothing worth keeping: the farmer looped 28 min at 20/20 in the flooded cave under spawn
      // (no wood, no pickaxe, refuge unreachable, 'found no trees' x6) while dying would put it back at spawn in 5 s.
      // Respawning is a free trip home; with under 3 minutes of gear, take it after 3 minutes boxed in one spot.
      const roofGap = Math.round((b.roof() ?? b.pos.y) - b.pos.y);
      // Skybridges over spawn sit 20+ above y 63; a farmer with logs (worth 0.15 each) counted as 2 min of gear
      // and tried to die at 18 health (QwenVoyager4). Farmers only take this way out from the cave below.
      if (ow && !open && roofGap > 10 && v < 3 && (role === 'farmer' ? b.pos.y < 56 : !pick(/./)) && now - anchor.at > 180000 && now - (mem.endLifeAt || 0) > 300000) {
        mem.endLifeAt = now; save(); yield giveUp(`boxed in ${Math.round((now - anchor.at) / 60000)} min ${roofGap} under the roof with ${v} min of gear: respawning is the quickest way home`); return;
      }
      // Better dead than idle: 84 min looping a waterfall it could not climb at 20/20 (QwenVoyager3, roof 6 up, so the
      // rule above never fired), and bots sat at 1-5 health for many minutes. A death costs ~5 s and some gear.
      if (!trail.length || now - trail[trail.length - 1].at > 20000) { trail.push({ p: b.pos.clone(), dim: b.dim, at: now }); while (now - trail[0].at > 900000) trail.shift(); }
      const confined = (ms, r) => {
        const w = trail.filter((t) => now - t.at <= ms);
        if (w.length < 3 || now - w[0].at < ms - 40000 || w.some((t) => t.dim !== b.dim)) return false;
        const c = { x: 0, y: 0, z: 0 }; for (const t of w) { c.x += t.p.x / w.length; c.y += t.p.y / w.length; c.z += t.p.z / w.length; }
        const far = (q) => Math.hypot(q.x - c.x, q.y - c.y, q.z - c.z) > r;
        return !w.some((t) => far(t.p)) && !far(b.pos);
      };
      if (bot.health > 6) lowSince = 0; else lowSince ||= now;
      const sealedAtNight = night && b.sealed?.();
      // A forced end that failed (no water, drop or lava it could reach) is not retried for 15 min: back to work meanwhile.
      const cool = now - (mem.endLifeAt || 0) > 300000 && now - (mem.endLifeFailAt || 0) > 900000;
      // Low and not healing: food first, from routes it already knows (no looking around); dying only with none.
      const routes = lowSince && now - lowSince > 120000 ? (sk.foodRoutes?.() || []) : [];
      if (routes.length && bot.food < 18 && now - (mem.lowFoodTryAt || 0) > 180000) {
        mem.lowFoodTryAt = now; save(); T.record('plan.lowHealthFood', true, 0, routes[0].kind);
        yield step('obtain', { item: 'food', count: 4 }, `${Math.round(bot.health)} health and not healing: food via ${routes.map((r) => r.kind).join(', ')}`); return;
      }
      if (cool && !routes.length && lowSince && now - lowSince > (role === 'farmer' ? 300000 : 600000) && confined(role === 'farmer' ? 300000 : 600000, 12) && !sealedAtNight) {
        mem.endLifeAt = now; save(); T.record('plan.dieRatherThanWait', true, 0, 'low health');
        yield giveUp(`${Math.round(bot.health)} health for ${Math.round((now - lowSince) / 60000)} min in one spot without healing: a fresh life is quicker`); return;
      }
      if (cool && role === 'farmer' && ow && !open && confined(600000, 12) && !sealedAtNight) {
        mem.endLifeAt = now; save(); T.record('plan.dieRatherThanWait', true, 0, 'stuck underground');
        yield giveUp(`10 min underground in one spot (${roofGap} under the roof): respawning at the estate is quicker`); return;
      } }
    // Farmers never reached the runner stash rule below. Store spare gear in a farm chest that is already close.
    if (role === 'farmer') {
      const ch = (swarm?.shared?.farmChests || mem.farmChests || []).find((c) => (!c.dim || c.dim === 'overworld') && Math.hypot(c.x - b.pos.x, c.z - b.pos.z) < 14 && Math.abs(c.y - b.pos.y) < 8);
      if (ch && sk.hasSpare?.() && Date.now() - (mem.stashedAt || 0) > 180000 && !T.culled('step.stash')) yield step('stash', {}, 'spare gear in hand beside the farm chest: store it so a death costs little');
    }
    // Respawned by the bed at the End portal: straight back in. Broken crystals stay broken and the packs lie in there, so a
    // death costs two minutes, not the 40 from the farm. After 12 lives this way: the long road again, with a new kit.
    /* in the End nothing but the fight: with that step resting after an error it went to look for trees there */
    /* The beacon, after the win: three skulls out of the fortress (one kill in forty drops one), each into the farm chest at once, */
    /* then the Wither under the End's exit portal, then the beacon at the farm. In between, and when unfit, it works on the farm. */
    if (role !== 'farmer' && mem.dragonDead && !mem.places?.beacon) {
      const SK = 'wither_skeleton_skull', all = (n, k) => has(n) + (mem[k]?.n || 0), skulls = all(SK, 'skullBank'), souls = all('soul_sand', 'soulBank'), star = all('nether_star', 'starBank'), now = Date.now();
      const wither = b.dim === 'the_end' && Object.values(bot.entities).some((e) => e.name === 'wither');
      if (b.dim === 'the_end' && !has('nether_star') && (mem.witherTry?.life === mem.lives ? mem.witherTry.n : 0) < 4 && (wither || (has(SK) >= 3 && has('soul_sand') >= 4))) { yield { ...step('fight_wither', {}, wither ? 'the Wither is loose in here' : 'skulls and soul sand in hand, in the End'), must: true }; return; }
      const fit = armorOn() && !!pick(/./) && b.items().some((i) => /^(iron|diamond|netherite)_sword$/.test(i.name)) && b.foodCount() >= 16 && bot.health >= 14;
      if (mem.skullTrip && mem.skullTrip.n >= 4 && now - mem.skullTrip.at > 2700000) { mem.skullTrip = null; save(); }
      const trip = mem.skullTrip?.n || 0, ready = skulls >= 3 && souls >= 4;
      if (b.dim === 'the_nether' && !star) {
        if (has(SK) && skulls < 3) { yield step('use_portal', {}, `a skull in the pack: home into the chest with it (${skulls} of 3)`); return; }
        if (skulls >= 3 && souls < 4) { const s = once('soul', step('obtain', { item: 'soul_sand', count: 4 }, 'four for the Wither')); if (s) { yield s; } }
        if (skulls < 3 && trip < 4 && b.foodCount() >= 6 && armorOn() && b.weapon()) yield step('wither_skulls', { count: 1 }, `wither skeletons at the fortress: ${skulls} of 3 skulls so far`);
        yield step('use_portal', {}, 'home from the fortress'); return;
      }
      const far = Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) > 70, onWay = ready && has(SK) >= 3 && has('soul_sand') >= 4 && far && armorOn() && b.foodCount() >= 6; /* the walk to the End takes more than a day: no turning back at dusk or in the caves by the portal */
      /* On the road for the egg: on with it before any errand at the farm (it walked 100 blocks back for a sword it had). */
      if (ow && far && !star && mem.dragonDead && !mem.egg && !has('dragon_egg') && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) > 200 && armorOn() && pick(/./) && b.weapon() && b.foodCount() >= 6 && bot.health >= 8 && (mem.eggTrip?.life === mem.lives ? mem.eggTrip.n : 0) < 3 && (mem.eggTrip?.all || 0) < 12 && !T.culled('step.enter_end')) yield step('enter_end', {}, 'on the road to the End for the dragon egg');
      if (ow && !ready && mem.endSpawn && Math.hypot(mem.endSpawn.x - b.pos.x, mem.endSpawn.y - b.pos.y, mem.endSpawn.z - b.pos.z) < 40) { const s = once('endBed', step('take_end_bed', {}, 'won: the next life starts by the farm, not here')); if (s) yield s; }
      if (ow && (!b.underground() || b.pos.y >= 58 /* the farm's pits have a roof too */ || onWay) && bot.health >= 10) {
        const mats = has('glass') >= 5 && has('obsidian') >= 3 && has('iron_ingot') + has('iron_block') * 9 >= 82, tries = (k) => (mem.beaconTry?.life === mem.lives ? mem.beaconTry[k] || 0 : 0), count = (k) => { if (mem.beaconTry?.life !== mem.lives) mem.beaconTry = { life: mem.lives }; mem.beaconTry[k] = (mem.beaconTry[k] || 0) + 1; save(); };
        if (star) {
          if (mats && has('nether_star')) yield step('place_beacon', { effect: 'haste' }, 'star, glass, obsidian and iron are all there');
          else if (mats) yield step('bank_rods', { take: true }, 'everything for the beacon is there: the star out of the chest');
          else if (has('nether_star') && tries('star') < 6) { count('star'); yield step('bank_rods', {}, 'the nether star into the chest until the rest is there'); }
          if (fit && b.isDay()) { for (const [item, n] of [['obsidian', 3], ['glass', 5], ['iron_ingot', 82]]) if (has(item) < n) { yield step('obtain', { item, count: n }, 'for the beacon'); break; } }
        } else if (ready) {
          if (has(SK) < 3 || has('soul_sand') < 4) yield step('bank_rods', { take: true }, 'three skulls and the soul sand: out of the chest');
          else if (onWay || (fit && b.isDay())) yield step('enter_end', {}, 'with the skulls to the End: the Wither is fought under its exit portal');
        } else {
          if (has(SK) + has('soul_sand') > 0 && tries('bank') < 6) { count('bank'); yield step('bank_rods', {}, `${has(SK)} skulls and ${has('soul_sand')} soul sand into the chest, safe from the next death`); }
          if (farmer?.wantsGear?.() && tries('gear') < 3) { count('gear'); yield step('grab_food', {}, "armour and a sword from the farmers' shelf for the fortress"); }
          /* nothing on the shelf: iron for a sword and a chestplate dug up, or one death would end the hunt */
          if (!fit && b.isDay() && b.foodCount() >= 6 && pick(/./)) for (const [item, ok] of [['iron_sword', b.items().some((i) => /^(iron|diamond|netherite)_sword$/.test(i.name))], ['iron_chestplate', armorOn()]]) if (!ok && tries(item) < 2) { count(item); yield step('obtain', { item, count: 1 }, 'for the fortress and its wither skeletons'); }
          if (fit && b.isDay() && (bot.tod?.() ?? 0) < 10500 && trip < 4 && !mem.skullHold) yield step('use_portal', {}, `to the fortress for wither skeleton skulls (${skulls} of 3)`);
        }
      }
    }
    /* The egg was stolen and somebody was seen with it: whoever is armed goes after it. */
    if (ow && shrine?.wanted?.() && shrine.isFit()) yield { ...step('hunt_egg_thief', {}, 'the dragon egg was stolen'), must: true };
    /* The hidden monument: the egg out of the farm chest at dawn, straight there, again with every dragon head, and a look now and then. */
    if (role !== 'farmer' && ow && mem.dragonDead && shrine) {
      const st = shrine.state(), m = mem.monument?.life === mem.lives ? mem.monument : (mem.monument = { life: mem.lives, n: 0, take: 0, look: 0, all: mem.monument?.all || 0 });
      const home = Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) <= 70, dawn = b.isDay() && (bot.tod?.() ?? 0) < 5000;
      const ready = armorOn() && !!pick(/^(iron|diamond|netherite)/) && !!b.weapon() && (has('shield') > 0 || bot.inventory.slots[45]?.name === 'shield') && b.foodCount() >= 20 && bot.health >= 16 && has('torch') >= 4;
      const cargo = has('dragon_egg') > 0 || (has('dragon_head') > 0 && st.build?.eggPlaced && shrine.freeHeadSlots().length > 0);
      if (cargo && m.out && m.n < 5) { yield { ...step('build_shrine', {}, has('dragon_egg') ? 'the dragon egg to its hidden place' : `${has('dragon_head')} dragon heads for the monument`), must: true }; }
      if (home && dawn && m.all < 15 && m.take < 3 && (mem.eggBank?.n > 0 || (mem.headBank?.n > 0 && st.build?.eggPlaced && shrine.freeHeadSlots().length > 0))) {
        if (ready) yield step('take_monument', {}, 'the egg and the heads out of the chest, for the monument');
        else if (has('torch') < 4) { const s = once('monTorch', step('obtain', { item: 'torch', count: 8 }, 'light for the monument')); if (s) yield s; }
        else if (!has('shield') && bot.inventory.slots[45]?.name !== 'shield') { const s = once('monShield', step('obtain', { item: 'shield', count: 1 }, 'for the road to the monument')); if (s) yield s; }
        else { const s = once('monKit', step('grab_food', {}, 'bread and gear for the road to the monument')); if (s) yield s; }
      }
      if (home && dawn && ready && shrine.due() && m.look < 1 && !T.culled('step.visit_shrine')) yield step('visit_shrine', {}, 'is the dragon egg still in its place?');
    }
    /* It died with the egg in its pack: the server leaves a chest there. At first light, before anything else, on the road at any hour. */
    if (role !== 'farmer' && ow && !has('dragon_egg')) {
      const g = (mem.eggGraves || []).filter((x) => !x.done && x.dim === 'overworld' && (x.egg > 0 || x.heads > 0) && x.tries < 8).at(-1);
      if (g) {
        const road = Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) > 200, go = !!b.weapon() && !!pick(/./) && b.foodCount() >= (road ? 4 : 14) && bot.health >= (road ? 6 : 14);
        if (!road && !armorOn()) { const s = once('eggGraveKit', step('grab_food', {}, 'bread and gear for the way to the dragon egg')); if (s) yield s; }
        if (go && (road || (b.isDay() && (bot.tod?.() ?? 0) < 4000))) { yield { ...step('recover_egg', {}, 'the dragon egg lies in the chest where it died'), must: true }; }
      }
    }
    /* The dragon's egg stands on the exit portal until somebody takes it: first into a farm chest, the monument comes later. */
    if (role !== 'farmer' && mem.dragonDead && !has('nether_star') && mem.egg?.state !== 'missing' && (mem.eggTrip?.all || 0) < 12) {
      const tries = mem.eggTrip?.life === mem.lives ? mem.eggTrip.n : 0, onRoad = ow && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) > 200, fitEgg = armorOn() && !!pick(/./) && !!b.weapon() && b.foodCount() >= (onRoad ? 6 : 16) /* a third of the way there with 11 bread it turned round */ && bot.health >= (onRoad ? 8 : 14) && has('torch') + has('coal') + has('charcoal') > 0;
      if (b.dim === 'the_end' && mem.egg?.state !== 'taken' && tries < 3) { yield { ...step('fetch_egg', {}, `the dragon egg, try ${tries + 1} of 3`), must: true }; return; }
      if (ow && has('dragon_egg') && !(mem.monument?.out && mem.monument.life === mem.lives && mem.monument.n < 5) && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) <= 70) { const s = once('eggBank', step('bank_rods', {}, 'the dragon egg into the farm chest')); if (s) yield s; }
      const outside = Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) > 70;
      /* a creeper's blast from full health, a third of the way there, no shield (life #764) */
      if (ow && !outside && !mem.egg && fitEgg && !has('shield') && bot.inventory.slots[45]?.name !== 'shield') { const s = once('eggShield', step('obtain', { item: 'shield', count: 1 }, 'for the road to the End')); if (s) yield s; }
      if (ow && !mem.egg && !has('dragon_egg') && tries < 3 && fitEgg && (outside || (b.isDay() && (bot.tod?.() ?? 0) < 11000 /* the walk outlasts any day and the nights on the way are spent under a lid: a late start costs little, a missed one a whole day */)) && !T.culled('step.enter_end')) yield step('enter_end', {}, 'to the End for the dragon egg');
    }
    if (role !== 'farmer' && b.dim === 'the_end' && mem.dragonDead) { yield { ...step('enter_end', {}, 'won: home through the exit portal'), must: true }; return; }
    if (role !== 'farmer' && b.dim === 'the_end' && !mem.dragonDead) { yield { ...step('fight_dragon', {}, 'you are in the End'), must: true }; return; }
    if (role !== 'farmer' && ow && mem.dragonDead && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) > 70) {
      /* bare and more than 300 blocks out, with the bed by the portal gone: a new life starts by the farm, the walk takes half an hour (life #763) */
      if (!mem.endSpawn && !pick(/./) && !b.weapon() && !armorOn() && v < 5 && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) > 300 && Date.now() - (mem.endLifeFailAt || 0) > 900000) { const s = once('bareHome', step('end_life', { force: true }, 'nothing to lose and far from the farm: a new life starts beside it')); if (s) yield s; }
      /* both diamond pickaxes worn out, 15 stacks of stone and no way through a dirt roof (life #762) */
      if (!pick(/./)) { mem.pickTry = mem.pickTry && Date.now() - mem.pickTry.at < 900000 ? mem.pickTry : { at: Date.now(), n: 0 }; if (mem.pickTry.n < 4) { mem.pickTry.n++; save(); yield step('obtain', { item: 'stone_pickaxe', count: 2 }, `a pickaxe for the way home (try ${mem.pickTry.n} of 4)`); } }
      if (!T.culled('step.go_to')) yield step('go_to', { x: estate.center().x, y: estate.center().y, z: estate.center().z }, 'won: home to the farm with the gear');
    }
    if (role !== 'farmer' && ow && mem.endSpawn && !mem.dragonDead && mem.endMissing === 0 && Math.hypot(mem.endSpawn.x - b.pos.x, mem.endSpawn.y - b.pos.y, mem.endSpawn.z - b.pos.z) < 40) {
      if (mem.endSpawn.life !== mem.lives) { mem.endSpawn.life = mem.lives; mem.endSpawn.n = (mem.endSpawn.n || 0) + 1; save(); }
      if (mem.endSpawn.n <= 12) yield step('enter_end', {}, `by the bed at the portal: back in (life ${mem.endSpawn.n} of 12 from here)`);
    }
    const baseItems = (mem.baseItems || []).length;
    // 0. Up a tree (respawned on the spawn canopy): down to the ground before anything, or every walk finds no path.
    if (estate.upATree()) yield step('get_down', {}, 'standing on the treetops: down to the ground first');
    const escCd = (mem.escapeFailAt && Date.now() - mem.escapeFailAt < 180000) ? 90000 : 20000;
    if (b.noPathCount >= 4 && b.noPathSpot && Math.hypot(b.noPathSpot.x - b.pos.x, b.noPathSpot.z - b.pos.z) <= 2 && Date.now() - (mem.escapeAt || 0) > escCd) yield step('escape_ledge', {}, 'trapped with no path from this spot');
    if (ow && !open && b.pos.y < 56 && (b.roof() - b.pos.y > 16) && !pick(/./) && (has('planks') + has('log') * 4 < 3 + (has('stick') < 2 ? 2 : 0)) && Date.now() - (mem.surfaceFailAt || 0) > 90000) {
      yield step('go_to_surface', {}, 'deep underground with no pickaxe or wood: escape to surface');
    }
    // 1. Things dropped at death, if worth more than the walk (never into lava or unarmed into night if policy blocks it).
    const d = mem.death, rr = mem.tactics?.recoverRisk || 'cautious';
    const recoverBlocked = (d?.cause === 'lava') || (rr === 'never_unarmed' && !armorOn() && !b.weapon()) || (rr === 'cautious' && ow && night && !armorOn());
    if (d && !d.tried && !recoverBlocked && d.dim === b.dim && Date.now() - d.at < 240000) {
      const dist = Math.hypot(d.x - b.pos.x, d.z - b.pos.z) + Math.abs(d.y - b.pos.y);
      if ((d.value || 0) > 3 && (d.value || 0) > dist / 40 && !((d.hostiles || 0) >= 2 && v < 3) && (pick(/./) || (dist < 180 && d.y >= 45))) { d.tried = true; yield step('recover_items', {}, `about ${d.value} minutes of things lie ${Math.round(dist)} blocks away`); }
    }
    // Respawned at the estate: the farmers' bread is in the chests there. The pre-Nether grab never fired: the portal is
    // at y -55 under the estate (y 71), out of the grab's 24-block height band, and unfit for the fortress it turned back for food.
    if (role !== 'farmer' && b.dim === 'overworld' && b.foodCount() < 8 && farmer?.hasSpawnFood?.()) { const s = once('spawnfood', step('grab_food', {}, `${b.foodCount()} food: bread from the farm chests at the estate`)); if (s) yield s; }
    // 2. The chest first: it is where earlier lives left their gear.
    // A farmer with no sword or pickaxe: the farm chests, never the old base chest under water (194 of 237 trips there failed).
    if (role === 'farmer' && ow && (!b.weapon() || !pick(/./)) && Date.now() - (mem.kitAt || 0) > 300000 && farmer?.kitAvailable?.()) { mem.kitAt = Date.now(); save(); yield step('take_kit', {}, 'unarmed: a sword and a pickaxe from the farm chests'); }
    if (baseItems && !(role === 'farmer' && b.weapon() && pick(/./)) && !pick(/iron|diamond|netherite/) && mem.places?.base && mem.places.base.dim === b.dim && Math.hypot(mem.places.base.x - b.pos.x, mem.places.base.z - b.pos.z) < 250) { const s = once('restock', step('restock', {}, `the chest holds ${mem.baseItems.slice(0, 6).join(', ')}`)); if (s) yield s; }
    // 3. Night in the open with nothing to lose but nothing to fight with: dig in only when hostiles are nearby. (Underground and at the hub, night does not matter.)
    const ref = estate.refuge(), inRefuge = !!(ref && b.pos.floored().equals(ref) && b.sealed());
    if (ow && (role !== 'farmer' || inRefuge) && !b.fatalist?.() && (b.shieldOk?.() ?? true) && (inRefuge || bot.health < 10 || Date.now() - (mem.lastShelteredAt || 0) > 120000) && !(role === 'farmer' && b.weapon() && bot.health >= 10 && !inRefuge) && (inRefuge || ((night || (bot.tod?.() > 11300 && bot.tod?.() < 12400)) && b.hostiles(22, 8).length > 0 && ((!b.weapon() && (open || !pick(/./))) || (bot.health < 10 && !armorOn())) && ref && Math.hypot(mem.refuge.x - b.pos.x, mem.refuge.z - b.pos.z) < 90 && Math.abs(mem.refuge.y - b.pos.y) < 20 && Date.now() - (mem.refugeFailedAt || 0) > 180000 && Date.now() - (mem.refugeSkipAt || 0) > 15000))) yield step('use_refuge', {}, inRefuge ? 'inside the refuge: wait until clear then leave' : 'mobs nearby at night: into the dirt refuge until clear');
    // Night with nothing and no refuge: build one first (dirt by hand is quick); digging in fails on the stone at spawn.
    if (ow && (b.isDay() || estate.fills() >= 11 || (!b.weapon() && !pick(/./))) && !(night && estate.fills() < 11 && b.hostiles(16).length) && !estate.refuge() && atSpawn() && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) < 40 && Date.now() - (mem.refugeBuildAt || 0) > (estate.fills() >= 11 || (night && !b.weapon()) ? 60000 : 600000)) { mem.refugeBuildAt = Date.now(); save(); yield step('build_refuge', {}, 'no refuge by spawn for night respawns'); }
    if (ow && role !== 'farmer' && night && open && !b.fatalist?.() && (b.shieldOk?.() ?? true) && b.hostiles(22, 8).length > 0 && !b.weapon() && !pick(/./) && Date.now() - (mem.shelterFailedAt || 0) > 180000) yield step('shelter', {}, 'mobs nearby at night with nothing: dig in until clear');
    if (role === 'farmer') {
      if (!ow) { yield step('use_portal', {}, 'farmer returning to overworld estate'); return; }
      if (false && night && !b.weapon() && b.hostiles(22, 8).length > 0 && !b.fatalist?.() && (b.shieldOk?.() ?? true) && Date.now() - (mem.shelterFailedAt || 0) > 180000) { yield step('shelter', {}, 'night hostiles near unarmed farmer: shelter until clear'); return; }
      // Estate hills sit at y 64-66 under stone overhangs while spawn records sit at 70-79. That sent the farmer
      // to dig stairs for 2 minutes (QwenVoyager3 at y 65) and retry. Climb only when below spawn's ground band.
      // A failed climb (no path, water at y 49) retried at once for 2 minutes each time (QwenVoyager4). One try, then tend climbs.
      if (b.underground() && !atSpawn() && Date.now() - (mem.surfaceFailAt || 0) > 90000) { yield step('go_to_surface', {}, 'farmer climbing out of cave to spawn estate'); return; }
      // Holes round spawn first: 75 of 208 lives dropped below the spawn ground within 90 s of respawning (one day of
      // logs), into pits and shafts that open onto the cave and water underneath. The farmer is the one there all day.
      if (atSpawn() && b.isDay() && (b.weapon() || bot.health >= 14) && Date.now() - (mem.patchAt || 0) > 180000 && estate.spawnHoles().length && (mem.patchAt = Date.now(), save(), true)) yield step('patch_spawn', {}, `${estate.spawnHoles().length} holes at spawn open onto the cave below`);
      if (farmer?.wantsSupply?.()) yield step('supply_run', {}, `gear for the runner: ${farmer.kitsReady()} kits on the shelf`);
      yield step('tend_estate', {}, `tend spawn estate (${farmer?.livePlotCount?.() ?? estate.spawnWheatCount()}/240 plots, lighting, trees, bread)`);
      return;
    }
    // Respawned with nothing beside the spawn chests: take the starter kit before anything that needs wood or a weapon.
    if (ow && (!b.weapon() || !pick(/./)) && has('log') < 4 && farmer?.kitAvailable?.()) { const s = once('kit', step('take_kit', {}, 'logs, a sword and a pickaxe from the spawn chest before looking for trees unarmed')); if (s) yield s; }
    if (ow && b.foodCount() < 6 && farmer?.hasSpawnFood?.() && Date.now() - (mem.foodGrabAt || 0) > 45000) {
      const s = once('farm_food', step('grab_food', {}, 'grab bread from spawn farm/chest before setting out'));
      if (s) { mem.foodGrabAt = Date.now(); yield s; }
    }
    // 4. Valuables in hand and the hub close: store them before the next risk.
    // Go out light: whenever it is by its chest with spare gear, the chest keeps it, so a death costs little (stash ran 4
    // times in all while bots died hundreds of times carrying second pickaxes, diamonds and iron).
    { const base = mem.places?.base, byBase = base && base.dim === b.dim && Math.hypot(base.x - b.pos.x, base.z - b.pos.z) < 24 && Math.abs(base.y - b.pos.y) < 12;
      if ((H && atHub || (byBase && !swarm?.hasRole?.('farmer')) /* the farmers' shelf is the spare: 7 h went into this chest, two thirds of it in failures */) && v > 3 && sk.hasSpare?.() && Date.now() - (mem.stashedAt || 0) > 300000 && !T.culled('step.stash')) yield step('stash', {}, `carrying about ${v} minutes of gear: the chest keeps the spare through a death`); }
    if (mem.dragonDead && ow) yield step('tend_estate', {}, 'the dragon is dead: a hand on the farm');
    if (b.dim === 'the_end') yield step('fight_dragon', {}, 'you are in the End');
    if (b.dim === 'the_nether') {
      if (bot.health < 8 && !b.foodCount() && v > 10) yield step('use_portal', {}, `hurt, no food, carrying ${v} minutes of gear: back through the portal`);
      // Not fit for a fortress (no chestplate, under 4 food): back out to get them first. With a stone sword, no armour
      // and no food it lost 20 health to two blazes, a wither skeleton and magma cubes, and all the run's gear with it.
      // The farm has bread to spare (249 in the chests on 25 Dec): a full belly no longer counts as fed for the fortress.
      // Lives #665 and #666 fought blazes with hunger 15-17 and no bread: no regen below 18, dead with 7 rods.
      const bank = farmer?.breadBank?.() || 0, farmHasBread = bank > 24;
      const wantFood = farmHasBread ? 10 : Math.max(2, Math.min(6, Number(mem.tactics?.extraFood) || 4));
      const hasChest = b.items().concat(b.armor().map((n) => ({ name: n }))).some((i) => /^(iron|diamond|netherite)_chestplate$/.test(i.name));
      const foodCulled = T.culled('step.obtain:food');
      const foodDry = foodCulled || (Date.now() - (mem.foodFailAt || 0) < 1800000);
      const fedFit = b.foodCount() >= wantFood || (!farmHasBread && ((bot.food >= 16 && bot.health >= 14) || (foodDry && bot.health >= 10)));
      const eyes = has('ender_eye') + (mem.eyeBank?.n || 0), eyeNeed = mem.endMissing ?? (mem.eyesOut === mem.lives && !(has('ender_pearl') && has('blaze_rod') + has('blaze_powder')) ? 9 : 12), eyeMiss = Math.max(0, eyeNeed - eyes), rodNeed = Math.max(0, Math.ceil(eyeMiss / 2) + (eyeMiss >= 12 ? 1 : 0) - (mem.rodBank?.n || 0)); // the ones in the chest at home count
      const rodShort = has('blaze_rod') < rodNeed, pearlNeed = Math.max(0, eyeNeed - eyes - (mem.pearlBank?.n || 0)), pearlTrip = !rodShort && (has('blaze_rod') <= 2 || (mem.rodBank?.n || 0) >= 7) && has('ender_pearl') < Math.min(8, pearlNeed) /* eight are worth the way home */ && !(has('ender_pearl') >= 4 && mem.pearlTry?.life === mem.lives && mem.pearlTry.n >= 1) /* a barren round with some in hand: bank them; 8, 8, 3 and 6 were lost with their life */ && sk.forestKnown() && /* no cull: nothing else leads on from here, and four tries is the limit */ (mem.pearlTry?.life === mem.lives && Date.now() - (mem.pearlTry.at || 0) < 1500000 ? mem.pearlTry.n : 0) < 4, short = rodShort || pearlTrip;
      const triedFood = mem.foodTripLife === mem.lives && mem.foodTripDone === mem.lives; // already went home once this life for food, and got there
      const fit = hasChest && (fedFit || triedFood);
      if (fit && short && mem.fortressGoLife !== mem.lives) { mem.fortressGoLife = mem.lives; save(); T.record('run.fortressGo', fedFit, 0, `${fedFit ? 'fed' : 'unfed'} food ${b.foodCount()} hunger ${bot.food} hp ${Math.round(bot.health)}`); }
      // A full belly counts as food: armoured with food 16 and no food items, the trip back for food was a 7-minute walk at
      // night that ended the run (life #232). With the hunger bar high it heals as it goes.
      if (fit) mem.unfitTries = 0;
      // Rods in the pack and no food: home, not back among the blazes because the first try at the portal failed (life #738).
      if (has('blaze_rod') >= 2 && short && !fit) { mem.foodTripLife = mem.lives; yield step('use_portal', {}, `${has('blaze_rod')} blaze rods and little food: home with them`); return; }
      if (short && !fit && Date.now() - (mem.unfitPortalAt || 0) > 600000) { mem.unfitPortalAt = Date.now(); if (hasChest) mem.foodTripLife = mem.lives; save(); yield step('use_portal', {}, 'no chestplate or food for the fortress: back to the overworld to get them'); }
      // Unfit and the portal home failed: not on to the fortress regardless (two lives died there unfed at the same bridge).
      if (short && !fit && Date.now() - (mem.unfitPortalAt || 0) <= 600000) { if (Date.now() - (mem.unfitRetryAt || 0) > 60000) { mem.unfitRetryAt = Date.now(); save(); yield step('use_portal', {}, 'still unfit for the fortress: the portal home again'); } }
      if (rodShort && (!has('bow') || (mem.blazeStallLife === mem.lives && has('arrow') < 4)) && bot.health >= 16 && farmer?.wantsArrows?.() && Date.now() - (mem.arrowTripAt || 0) > 480000 && !T.culled('run.arrowTrip')) { mem.arrowTripAt = Date.now(); save(); const t0 = Date.now(); yield step('use_portal', {}, `no ${has('bow') ? 'arrows' : 'bow'} for the blazes: home for the ones in the farm chests`); T.record('run.arrowTrip', b.dim === 'overworld', Date.now() - t0, `bow ${has('bow')} arrows ${has('arrow')}`); }
      if (pearlTrip && fit && !b.items().some((i) => /_sword$/.test(i.name)) && (has('diamond') >= 2 || has('cobblestone') + has('blackstone') >= 2)) { const s = once('denSword', step('obtain', { item: has('diamond') >= 2 ? 'diamond_sword' : 'stone_sword', count: 1 }, 'the last one broke, and a den needs one')); if (s) yield s; }
      if (short && sk.pickUses?.() < 150 && has('log') < 2 && has('planks') < 8) { T.record('run.noPick', false, 0, `${sk.pickUses()} uses`); yield step('use_portal', {}, `${sk.pickUses()} pickaxe uses left and no wood for more: home for new ones`); return; }
      if (pearlTrip && fit) yield step('hunt_pearls', { count: pearlNeed }, 'endermen of a big warped forest, struck from a low den'); // the tool counts the barren tries, four are the limit
      if (rodShort && (fit || (mem.unfitTries = (mem.unfitTries || 0) + 1) > 6)) yield (mem.places.fortress ? step('get_blaze_rods', { count: rodNeed }, 'for eyes of ender') : step('find_fortress', {}, 'blazes live there'));
      if (has('ender_pearl') < 12 && has('gold_ingot') + Math.floor(has('gold_nugget') / 9) >= 4 && b.mob(/^piglin$/, 48)) yield step('barter', { gold: 10 }, 'piglins trade pearls');
      yield step('use_portal', {}, 'done here');
    }
    // Overworld from here.
    const eyeNeed = mem.endMissing ?? (mem.eyesOut === mem.lives && !(has('ender_pearl') && has('blaze_rod') + has('blaze_powder')) ? 9 : 12) /* one throw in five breaks an eye, and one frame in ten comes with one: under way 9 are enough to go on; those set in the frames stay there */, eyes = has('ender_eye') + (mem.eyeBank?.n || 0), pearlsIn = mem.pearlBank?.n || 0, pearled = has('ender_pearl') + eyes + pearlsIn >= eyeNeed, banked = mem.rodBank?.n || 0, rodded = has('blaze_rod') + has('blaze_powder') / 2 + banked >= Math.max(0, eyeNeed - eyes) / 2, eyesReady = pearled && rodded;
    if (!eyesReady && eyes < eyeNeed && has('blaze_rod') + has('ender_pearl') > 0) { mem.bankTry = mem.bankTry?.life === mem.lives ? mem.bankTry : { life: mem.lives, n: 0 }; if (mem.bankTry.n < 6) { mem.bankTry.n++; save(); yield step('bank_rods', {}, `${has('blaze_rod')} blaze rods and ${has('ender_pearl')} pearls into the chest at the estate, safe from the next death`); } }
    if (mem.foodTripLife === mem.lives && mem.foodTripDone !== mem.lives) { mem.foodTripDone = mem.lives; save(); }
    // 5. Propagate trees, saplings, and spawn plots before the speedrun walks away from spawn.
    if (ow && !swarm?.hasRole?.('farmer') && b.isDay() && (bot.tod?.() ?? 0) < 9500 && bot.health >= 14 && !b.hostiles(16, 5).length && !pick(/iron|diamond|netherite/) && atSpawn() && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) < 56 && estate.spawnTreeLogs() < 140 && Date.now() - (mem.voyageAt || 0) > (estate.spawnTreeLogs() < 80 ? 900000 : 2700000)) { const s = once('voyage', step('forestry', {}, 'spawn needs more trees and saplings: propagate wood, saplings, seeds, and plots around spawn')); if (s) yield s; }
    // 6. Ripe wheat in the ledger or nearby is cheap food and keeps plots replanted.
    if (ow && b.isDay() && b.foodCount() < 6 && !((farmer?.breadBank?.() || 0) > 48) && (estate.ripeFarms().some((e) => Math.hypot(e.x - b.pos.x, e.z - b.pos.z) < 120) || estate.hasRipeNearby())) { const s = once('harvest', step('harvest', {}, 'ripe wheat close by')); if (s) yield s; }
    // 6a. Spawn itself: no holes down into the cave under it, and saplings carried go in the ground there.
    // More than 6 is a cliff or a ravine, not a hole.
    // 6. A dirt refuge by spawn, built by day, for night respawns: nowhere to dig in there.
    // Once an hour at most, and only with the dirt to do it: walking up to the holes with none dropped it 8 blocks into the
    // cave, and over the cave the dirt has nothing to be placed against anyway.
    // Armed only: bare-handed, one zombie took it from 18 to dead in the 5 minutes of patching (life #244).
    if (ow && b.isDay() && b.weapon() && Date.now() - (mem.patchAt || 0) > 480000 && estate.spawnHoles().length && (mem.patchAt = Date.now(), save(), true)) yield step('patch_spawn', {}, `${estate.spawnHoles().length} holes at spawn open onto a cave`);
    if (ow && b.isDay() && b.items().filter((i) => /_sapling$|^mangrove_propagule$/.test(i.name)).reduce((a, i) => a + i.count, 0) >= 1 && atSpawn() && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) < 64) { const s = once('saplings', step('plant_home', {}, 'saplings in the pack: trees by spawn are wood for every later life')); if (s) yield s; }
    // 6b. Light around spawn, where every death lands: once torches are down there is nothing to spawn there at night.
    if (ow && !swarm?.hasRole?.('farmer') && b.isDay() && bot.health >= 12 && !b.hostiles(16, 5).length && atSpawn() && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) < 56 && ((has('torch') || has('coal') || has('charcoal')) ? (estate.unlit().length >= 3 && Date.now() - (mem.lightTriedAt || 0) > 300000) : (estate.unlit().length >= 8 && Date.now() - (mem.lightTriedAt || 0) > 600000))) { const s = once('light', step('light_spawn', {}, `${estate.unlit().length} dark spots around spawn: torches there stop monsters spawning where every death lands`)); if (s) yield s; }
    // 7. The road to the Nether.
    // A wheat farm by spawn: the only food that renews itself (and feeds the animals that breed). With none in the
    // ledger, every life started with no food and any early damage stayed. At most once an hour, by day.
    // Only with a hoe or the wood for one: with neither it gathered seeds for 3 minutes, then 'farm later' (life #246).
    // ...and armed: unarmed, the seed hunt round spawn dropped it 10 blocks into the cave, a creeper and a skeleton took it
    // to 1 health in 2 minutes (life #254).
    if (ow && !swarm?.hasRole?.('farmer') && b.isDay() && bot.health >= 12 && !b.hostiles(16, 5).length && estate.spawnWheatCount() < 300 && atSpawn() && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) < 72 && Date.now() - (mem.farmAt || 0) > (has('wheat_seeds') >= 4 && b.items().some((i) => /_hoe$/.test(i.name)) ? 30000 : estate.spawnWheatCount() < 32 ? 180000 : 600000)) { mem.farmAt = Date.now(); save(); yield step('farm', {}, 'spawn needs more wheat farmland: food that grows back'); }
    // The eyes of an earlier life come before the Nether, which is only good for new ones: with 12 in the grave of life #753
    // the next one dug for diamonds under the farm. What the farmers' shelf holds goes on first; no mining for armour.
    if (ow && eyes < eyeNeed && (mem.rodGraves || []).some((g) => g.dim === 'overworld' && g.eyes > 0 && !g.done && (g.tries || 0) < 3)) {
      if (farmer?.wantsGear?.()) { mem.gearTry = mem.gearTry?.life === mem.lives ? mem.gearTry : { life: mem.lives, n: 0 }; if (mem.gearTry.n < 3) { mem.gearTry.n++; save(); yield step('grab_food', {}, `armour and a sword from the farmers' shelf (try ${mem.gearTry.n} of 3)`); } }
      if (!b.weapon()) { const s = once('eyeSword', step('obtain', { item: 'stone_sword', count: 1 }, 'a weapon for the walk to the eyes')); if (s) yield s; }
      const eg = mem.rodGraves.filter((g) => g.dim === 'overworld' && g.eyes > 0 && !g.done).at(-1), canShield = has('iron_ingot') + has('raw_iron') >= 1 && (has('planks') >= 6 || has('log') >= 2);
      if (!wears(/^shield$/) && !has('shield') && canShield) { const s = once('eyeShield', step('obtain', { item: 'shield', count: 1 }, 'blocks arrows on the long walk')); if (s) yield s; }
      // By day only: the walk is longer than one day as it is, and nights on it cost lives #753 and #755.
      if (!b.isDay() && eg && Math.hypot(eg.x - b.pos.x, eg.z - b.pos.z) > 1000 && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) < 100 /* on the road it digs in instead */) yield step('tend_estate', {}, 'the eyes are a day away: work on the farm until morning');
      yield step('recover_eyes', {}, 'the eyes of the last life lie in its chest');
    }
    if (!reached('nether') && eyes < eyeNeed && !eyesReady) yield step('speedrun', { goal: 'nether' }, H ? 'from the hub: diamonds, obsidian, portal' : 'nothing to the Nether: x-ray targets, straight shafts; builds the hub on the way');
    // 8. After the Nether: proper gear and supplies for the rest. One food stock-up per life, then go regardless.
    // Hurt and hungry first: at 2 health with food 15 (no healing below 18) it went mining iron for a helmet, then boots,
    // walled in from every skeleton, 4 minutes (life #243). Food before gear, when there is none and health is low.
    if (bot.health < 10 && !b.foodCount() && farmer?.hasSpawnFood?.()) yield step('grab_food', {}, 'hurt with no food: grabbing bread from spawn chest');
    if (bot.health < 10 && !b.foodCount() && ow && open && b.isDay() && hasLocalFood() && Date.now() - (mem.foodFailAt || 0) > 1800000) { const s = once('hurt_food', step('obtain', { item: 'food', count: 4 }, 'hurt with nothing to eat and local food nearby: food before gear')); if (s) yield s; }
    // Not at 4 health: cobwebs for its bed meant a mineshaft, and three cave spiders there ended it (life #244).
    if (!H && bot.health >= 12) { const s = once('hub', step('build_hub', {}, 'a bed down by the work: every death restarts beside the chest')); if (s) yield s; }
    // Out here with the eyes: the portal is found and filled before anything else. Eyes set in the frames stay there for every
    // later life; the way home for arrows is 1800 blocks, and two lives died on it.
    if (mem.eyesOut === mem.lives && has('ender_eye') >= Math.min(9, mem.endMissing ?? 9) && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) > 600) {
      if (b.foodCount() < 4 && hasLocalFood()) { const s = once('eyeFood', step('obtain', { item: 'food', count: 6 }, 'food before the stronghold')); if (s) yield s; }
      yield b.blocks(['end_portal_frame'], 40, 1).length ? step('enter_end', {}, 'at the portal with the eyes') : step('find_stronghold', {}, 'the eyes are in the pack and the stronghold is near');
    }
    // Only with the wood in hand: back from the Nether at y -13 for a chestplate, the shield came first and its wood took a
    // 6-minute climb to the surface at night, where a creeper and skeletons ended it with the run's gear (life #232).
    if (mem.foodTripLife === mem.lives && b.foodCount() < 4 && ow) {
      if (farmer?.hasSpawnFood?.({ far: true })) { const s = once('foodtrip', step('grab_food', {}, 'home from the Nether for food: the farm chests')); if (s) yield s; }
      else if (hasLocalFood() && Date.now() - (mem.foodFailAt || 0) > 1800000) { const s = once('foodtrip', step('obtain', { item: 'food', count: 6 }, 'home from the Nether for food')); if (s) yield s; }
    }
    // The farmers' shelf before any mining for the same things: with a shield, 4 diamond swords and 3 chestplates on it, life #758
    // found its chest busy once and went down for iron with nothing on.
    if (ow && farmer?.wantsGear?.() && Math.hypot(estate.center().x - b.pos.x, estate.center().z - b.pos.z) < 250) {
      mem.gearTry = mem.gearTry?.life === mem.lives ? mem.gearTry : { life: mem.lives, n: 0 };
      if (mem.gearTry.n < 4) { mem.gearTry.n++; save(); yield step('grab_food', {}, `armour, shield and sword from the farmers' shelf (try ${mem.gearTry.n} of 4)`); }
    }
    // Neither iron nor a weapon: a shield meant mining for iron unarmed, dead to a skeleton (life #737).
    const canArm = has('iron_ingot') >= 1 || has('raw_iron') >= 1 || (!!b.weapon() && !/wooden/.test(b.weapon().name) && b.items().some((i) => /^(stone|iron|diamond)_pickaxe$/.test(i.name)));
    if (canArm && !wears(/^shield$/) && (has('planks') >= 6 || has('log') >= 2)) yield step('obtain', { item: 'shield', count: 1 }, 'blocks arrows');
    for (const a of canArm ? ['chestplate', 'leggings', 'helmet', 'boots'] : []) if (!(a === 'boots' && (wears(/^golden_boots$/) || has('golden_boots'))) && !wears(new RegExp(`^(iron|diamond|netherite)_${a}$`))) yield step('obtain', { item: `iron_${a}`, count: 1 }, 'armor');
    if (eyes < eyeNeed && (!rodded || (!pearled && sk.forestKnown()))) {
      if (b.foodCount() < Math.min(24, farmer?.runnerBreadTarget?.() ?? 8)) {
        if (farmer?.hasSpawnFood?.({ far: true })) { const s = once('food', step('grab_food', {}, `grab bread from the farm chests before the Nether (${farmer.breadBank()} there)`)); if (s) yield s; }
        else if (hasLocalFood() && Date.now() - (mem.foodFailAt || 0) > 1800000) { const s = once('food', step('obtain', { item: 'food', count: 6 }, 'one local food stock-up before the Nether')); if (s) yield s; }
      }
      if (farmer?.wantsArrows?.() && !T.culled('farmer.grabFood.bow')) { mem.bowTry = mem.bowTry?.life === mem.lives && Date.now() - mem.bowTry.at < 1200000 ? mem.bowTry : { life: mem.lives, n: 0, at: Date.now() }; if (mem.bowTry.n < 3) { mem.bowTry.n++; save(); yield step('grab_food', {}, `bow and arrows from the farm chests for the blazes (${has('arrow')} arrows here, try ${mem.bowTry.n} of 3)`); } }
      // The last pickaxe broke half way to the warped forest, no wood within reach, 190 stone ones in the farm chests (life #753).
      if (farmer && sk.pickUses?.() < 600) { mem.toolTrip = mem.toolTrip?.life === mem.lives && Date.now() - mem.toolTrip.at < 1200000 ? mem.toolTrip : { life: mem.lives, n: 0, at: Date.now() }; if (mem.toolTrip.n < 2) { mem.toolTrip.n++; save(); yield step('grab_food', {}, `pickaxes and wood from the farm chests (${sk.pickUses()} uses left)`); } }
      if (mem.tactics?.blazeApproach === 'bow' && !has('bow') && has('string') >= 3) yield step('obtain', { item: 'bow', count: 1 }, 'blaze tactic: bow');
      if (!b.items().some((i) => i.name === 'golden_boots') && (has('gold_ingot') + has('raw_gold') >= 4 || !swarm?.hasRole?.('farmer'))) yield step('obtain', { item: 'golden_boots', count: 1 }, 'keeps piglins friendly');
      if (has('cobblestone') + has('cobbled_deepslate') + has('netherrack') + has('blackstone') < 128) yield step('obtain', { item: 'cobblestone', count: Math.max(64, has('cobblestone') + 128 - has('cobbled_deepslate') - has('netherrack') - has('blackstone') - has('cobblestone')) }, 'bridging in the Nether');
      if (bot.health < 10 && !b.foodCount() && farmer?.hasSpawnFood?.()) yield step('grab_food', {}, 'hurt with no food: grab bread from spawn chest');
      if (mem.pearlTry) { mem.pearlTry = null; save(); } // been home: four more tries
      yield step('use_portal', {}, rodded ? 'the warped forest has endermen' : 'the Nether has blaze rods');
    }
    if (eyes < eyeNeed) {
      if (!pearled) yield step('obtain', { item: 'ender_pearl', count: eyeNeed - eyes }, 'eyes of ender');
      if (eyesReady && (pearlsIn || (banked && has('blaze_rod') + has('blaze_powder') / 2 < (eyeNeed - eyes) / 2))) yield step('bank_rods', { take: true }, 'rods and pearls are both there: out of the chest for the eyes');
      if (eyesReady) yield step('obtain', { item: 'ender_eye', count: eyeNeed - (mem.eyeBank?.n || 0) }, 'opens the End');
    }
    // The eyes wait in the chest while it gathers for the dragon: 12 of them went down a flooded shaft for flint (life #753).
    if (has('ender_eye') && mem.eyesOut !== mem.lives && (!has('bow') || has('arrow') < 32 || b.foodCount() < 10)) { mem.eyeTry = mem.eyeTry?.life === mem.lives ? mem.eyeTry : { life: mem.lives, n: 0 }; if (mem.eyeTry.n < 6) { mem.eyeTry.n++; save(); yield step('bank_rods', {}, `${has('ender_eye')} eyes of ender into the chest until it is ready for the End`); } }
    if (farmer?.dragonKit && (!has('bow') || has('arrow') < 32)) { const s = once(`dragonKit${!has('bow') && has('string') < 3 && (mem.kitTry = mem.kitTry?.life === mem.lives ? mem.kitTry : { life: mem.lives, n: 0 }).n < 3 ? ++mem.kitTry.n : ''}`, step('dragon_kit', {}, 'string, gravel and arrows from the farm chests, for the crystals')); if (s) yield s; }
    if (!has('bow')) yield step('obtain', { item: 'bow', count: 1 }, 'shoots the end crystals');
    if (has('arrow') < 32) yield step('obtain', { item: 'arrow', count: 32 }, 'for the crystals');
    if (b.foodCount() < 10) {
      if (farmer?.hasSpawnFood?.({ far: true })) { const s = once('food2', step('grab_food', {}, 'grab bread from spawn farm for the dragon fight')); if (s) yield s; }
      else if (hasLocalFood() && Date.now() - (mem.foodFailAt || 0) > 1800000) { const s = once('food2', step('obtain', { item: 'food', count: 10 }, 'food for the dragon fight')); if (s) yield s; }
    }
    if (has('cobblestone') + has('end_stone') + has('netherrack') < 48) yield step('obtain', { item: 'cobblestone', count: 64 }, 'bridging in the End');
    if (mem.eyeBank?.n > 0) yield step('bank_rods', { take: true }, 'ready for the End: the eyes out of the chest');
    yield b.blocks(['end_portal_frame'], 40, 1).length ? step('enter_end', {}, 'at the portal') : step('find_stronghold', {}, 'ready for the End');
  }
  // The first planned step that is not on a telemetry cooldown: a step that keeps costing minutes and almost never works
  // (hunting cows: 0 of 44 in 198 min) is skipped for a while and the next rule gets its turn. The road to the
  // dragon itself is never skipped, only reported: skipping it leaves nothing to do.
  const ROAD = /^(move_out|speedrun|use_portal|find_fortress|get_blaze_rods|hunt_pearls|find_stronghold|enter_end|fetch_egg|recover_egg|take_monument|build_shrine|visit_shrine|fight_dragon|fight_wither|tend_estate)$/;
  const SHARED_TASKS = new Set(['forestry', 'farm', 'light_spawn', 'patch_spawn', 'build_refuge', 'harvest', 'use_refuge']);
  const taskClaimKey = (n) => (n === 'use_refuge' ? 'refuge' : `task:${n}`);
  const skipNoted = new Map();
  function suggest(blocked) {
    for (const s of suggestAll()) {
      if (!s) continue;
      if (!s.must && (blocked?.get('step.' + T.keyOf(s.name, s.args)) || 0) > Date.now()) continue; // resting after a spin (agent/core.js)
      if (SHARED_TASKS.has(s.name) && swarm?.isClaimedByOther(taskClaimKey(s.name), NAME)) continue;
      const k = 'step.' + T.keyOf(s.name, s.args);
      const made = s.args?.item === 'ender_eye' || s.name === 'bank_rods' || (s.args?.item === 'bow' && body.count('string') >= 3) || (s.args?.item === 'arrow' && body.count('feather') >= 4); /* 260 tries without rods or pearls had the eyes switched off for 2 hours once both were there */
      if (!ROAD.test(s.name) && !made && T.culled(k)) { if (Date.now() - (skipNoted.get(k) || 0) > 600000) { skipNoted.set(k, Date.now()); log(`plan: skipping ${T.brief(k)}`); } continue; }
      return s;
    }
    return null;
  }


  function observe() {
    const b = body, bot = b.bot, p = b.pos.floored();
    const inv = {}; for (const i of bot.inventory.items()) inv[i.name] = (inv[i.name] || 0) + i.count;
    const near = {}; for (const e of Object.values(bot.entities)) if (e !== bot.entity && e.name !== 'item' && e.position.distanceTo(b.pos) < 32) { const n = e.username || e.name; near[n] = (near[n] || 0) + 1; }
    const places = Object.entries(mem.places || {}).map(([k, v]) => `${k} (${v.x},${v.y},${v.z} ${v.dim})`).join('; ');
    const out = [`at ${p.x},${p.y},${p.z} in ${b.dim}, ${b.roof() === null ? 'under open sky' : 'underground'}, ${b.isDay() ? 'day' : 'night'}. Health ${Math.round(bot.health)}/20, food ${bot.food}/20.`,
      `carrying: ${Object.entries(inv).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing'}. wearing: ${b.armor().join(', ') || 'nothing'}.`,
      `nearby: ${Object.entries(near).slice(0, 12).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing'}.`,
      places && `known places: ${places}`,
      `life #${mem.lives || 1}; reached this life: ${(mem.reached || []).join(', ') || 'nothing yet'}. best ever: ${Object.keys(mem.milestones || {}).join(', ') || 'none'}.`,
      mem.lastDeathNote && `last death: ${mem.lastDeathNote}`,
      estate && `estate: ${estate.summary()}; spawn about ${JSON.stringify(estate.center())}`,
      `carrying about ${worth()} minutes of gear; hub ${mem.hub ? `at ${mem.hub.x},${mem.hub.y},${mem.hub.z}` : 'not built'}; chest: ${(mem.baseItems || []).slice(0, 8).join(', ') || 'empty'}`,
      mem.run && `this life's speedrun: ${mem.run.marks.join(', ') || 'started'}`,
      heard.length && `players said: ${heard.splice(0).join(' | ')}`,
      (() => { const reps = Object.values(mem.reputations || {}).filter((r) => r && r.score).sort((a, b) => a.score - b.score).slice(0, 6); return reps.length ? `player reputations: ${reps.map((r) => `${r.name} ${r.score}`).join(', ')}` : ''; })()];
    return out.filter(Boolean).join('\n');
  }

  // Wrap a skill as a tool: fresh life mark, tidy up after, report what changed.
  const tool = (name, description, parameters, f) => ({ name, description, parameters, run: async (args) => {
    if (!body || body.ended) throw new Error('not connected');
    const refugeAvail = !!(estate.refuge() && Math.hypot(estate.center().x - body.pos.x, estate.center().z - body.pos.z) < 60 && !swarm?.isClaimedByOther('refuge', NAME) && Date.now() - (mem.refugeFailedAt || 0) >= 1800000);
    const shelterAvail = Date.now() - (mem.shelterFailedAt || 0) >= 180000;
    if (body.dim === 'overworld' && !body.isDay() && body.roof() === null && !body.weapon() && body.hostiles(22, 8).length > 0 && (refugeAvail || shelterAvail) && (body.shieldOk?.() ?? true) && !['shelter', 'sleep', 'go_to_depth', 'restock', 'build_refuge', 'use_refuge', 'get_down', 'escape_ledge'].includes(name) && !(name === 'speedrun' && (Date.now() - (mem.shelterFailedAt || 0) < 600000 || body.best('pickaxe')) && !refugeAvail) && body.bot.health > 0)
      throw new Error(`it is night with hostiles nearby and you have no weapon: use ${refugeAvail ? 'use_refuge' : 'shelter'} until clear first`);
    // The model sent the farmer on speedruns and down to y -57 sixteen times in 6 hours: each one ended in the flooded
    // cave under spawn (115 go_to_surface, most of 19 deaths). The farmer's work is the estate.
    if (role === 'farmer' && (name === 'use_portal' ? body.dim === 'overworld' : /^(speedrun|go_to_depth|find_fortress|get_blaze_rods|find_stronghold|enter_end|fetch_egg|recover_egg|take_monument|build_shrine|visit_shrine|fight_dragon|wither_skulls|fight_wither|place_beacon|build_hub|hunt)$/.test(name))) throw new Error(`the farmer stays at the estate: use tend_estate, not ${name}`);
    // The model asked for end_life again and again where it had just failed: 55 and 82 min lost by two farmers in 13 h.
    if (name === 'end_life' && Date.now() - (mem.endLifeFailAt || 0) < 900000) throw new Error('end_life failed here under 15 min ago: do something useful instead');
    if (role === 'farmer' && name === 'go_to') {
      const dest = estate.center();
      const tx = args?.x != null && Number.isFinite(Number(args.x)) ? Number(args.x) : body.pos.x;
      const ty = args?.y != null && Number.isFinite(Number(args.y)) ? Number(args.y) : body.pos.y;
      const tz = args?.z != null && Number.isFinite(Number(args.z)) ? Number(args.z) : body.pos.z;
      if (Math.hypot(tx - dest.x, tz - dest.z) > 48 || ty < Math.max(52, dest.y - 16) || ty > dest.y + 24) throw new Error(`the farmer stays at the estate: use tend_estate, not go_to ${args?.x},${args?.y},${args?.z}`);
    }
    if (role === 'farmer' && name === 'obtain' && /^(diamond|diamond_pickaxe|iron_pickaxe|obsidian|blaze_rod|ender_pearl|ender_eye|netherite)/.test(String(args?.item || '').replace('minecraft:', ''))) throw new Error(`the farmer stays at the estate: use tend_estate, not obtain ${args.item}`);
    if (name === 'recover_items' && mem.death && !(mem.death.items > 0)) throw new Error('you carried nothing when you died: nothing to recover');
    const claimKey = SHARED_TASKS.has(name) ? taskClaimKey(name) : null;
    if (claimKey && swarm && !swarm.claim(claimKey, NAME, 600000)) return `another bot is handling ${name}`;
    try {
      body.begin(); body.doing = `${name} ${JSON.stringify(args)}`;
      body.phase = name === 'obtain' && args?.item ? `obtain:${args.item}` : name;
      const before = new Map(); for (const i of body.items()) before.set(i.name, (before.get(i.name) || 0) + i.count);
      await body.outOfWater();
      if (!['escape_ledge', 'get_down', 'shelter', 'use_refuge', 'tend_estate', 'grab_food', 'take_kit'].includes(name)) await body.tidy();
      if (name !== 'use_refuge' && estate.refuge() && body.pos.floored().equals(estate.refuge()) && body.sealed() && body.refugeExit) { try { await body.refugeExit(); } catch (_) {} }
      const t0 = Date.now(), me = body;
      const pulse = setInterval(() => { // a line a minute, so a long task is never silent
        if (me.ended) return clearInterval(pulse);
        const bt = me.bot, d = bt.targetDigBlock;
        log(`  … ${name} for ${Math.round((Date.now() - t0) / 60000)} min: at ${me.pos.floored()} ${me.dim}, health ${Math.round(bt.health)}, food ${bt.food}, ${d ? `digging ${d.name}` : bt.pathfinder.isMoving() ? 'walking' : me.fighting ? 'in a reflex' : 'standing'}, holding ${bt.heldItem?.name || 'nothing'}`);
      }, 60000);
      let r; try { r = await f(args || {}); } finally { clearInterval(pulse); }
      try { await sk.packUp(); } catch (_) {}
      const after = new Map(); for (const i of body.items()) after.set(i.name, (after.get(i.name) || 0) + i.count);
      const diff = [...new Set([...before.keys(), ...after.keys()])].map((k) => [k, (after.get(k) || 0) - (before.get(k) || 0)]).filter(([, d]) => d).slice(0, 10).map(([k, d]) => `${d > 0 ? '+' : ''}${d} ${k}`).join(', ');
      return `${typeof r === 'string' ? r : 'done'}${diff ? ` [${diff}]` : ''}`;
    } finally { if (claimKey) swarm?.release(claimKey, NAME); }
  } });

  const toolsAll = [
    tool('obtain', 'Get any item by its Minecraft id (or "food", "log", "planks", "bed"), doing whatever is needed: gathering, mining, crafting, smelting, hunting, making tools. E.g. iron_pickaxe, diamond, shield, obsidian, ender_eye.', S({ item: str('item id'), count: int('how many to have in total') }),
      async ({ item, count }) => { await sk.obtain(String(item).replace('minecraft:', ''), Math.max(1, Math.min(256, Number(count) || 1))); }),
    tool('explore', 'Walk into new territory.', S({ direction: str('north, south, east, west or empty'), hops: int('1-10, about 36 blocks each') }, []), async ({ direction, hops }) => { await sk.explore({ hops: Math.min(10, Number(hops) || 4), dir: direction }); return `now at ${body.pos.floored()}`; }),
    tool('go_to', 'Walk to coordinates.', S({ x: int('x'), y: int('y'), z: int('z') }), ({ x, y, z }) => sk.goTo(Number(x), Number(y), Number(z))),
    tool('go_to_surface', 'Dig up to open sky.', S({}), async () => {
      let timer, p, done = false;
      try {
        // Farmers looping surface at y 49 sat 2 minutes until stuck_pos (QwenVoyager4). One short try, then tend climbs.
        p = sk.surface().finally(() => { done = true; });
        const r = role === 'farmer'
          ? await Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => { body.cancelled = 'farmer surface took over 50s'; no(new Error('farmer surface took over 50s')); }, 50000); })])
          : await p;
        mem.surfaceFailAt = 0; save();
        return r;
      } catch (e) {
        mem.surfaceFailAt = Date.now(); save();
        if (p && !done) await Promise.race([p.catch(() => {}), new Promise((ok) => setTimeout(ok, 12000))]);
        throw e;
      } finally {
        clearTimeout(timer);
        if (done) {
          if (/farmer surface took over/.test(body.cancelled || '')) body.cancelled = null;
        } else if (p) {
          p.finally(() => { if (/farmer surface took over/.test(body.cancelled || '')) body.cancelled = null; }).catch(() => {});
        }
      }
    }),
    tool('end_life', 'Starving near death, no food, going nowhere: end this life to respawn at spawn with full health.', S({}), (a = {}) => sk.endLife({ force: !!a.force })),
    tool('go_to_depth', 'Dig a staircase to a height (diamonds: -57, iron: 16).', S({ y: int('height') }), async ({ y }) => { await sk.toY(Math.max(-58, Number(y))); return `now at ${body.pos.floored()}`; }),
    tool('hunt', 'Find and kill mobs, collecting the drops.', S({ mob: str('e.g. cow, spider, enderman'), count: int('how many') }), async ({ mob, count }) => `killed ${await sk.hunt(String(mob), Math.min(20, Number(count) || 1))}`),
    tool('sleep', 'Sleep in a bed, or hide until morning if there is none.', S({}), () => sk.sleepNight()),
    tool('build_refuge', 'Build a one-block dirt room by spawn (door on the +x side) to wait out nights in.', S({}), () => estate.buildRefuge()),
    tool('use_refuge', 'Go into the dirt refuge by spawn, close the door and wait until morning.', S({}), async () => { try { return await estate.useRefuge(); } catch (e) { mem.refugeFailedAt = Date.now(); save(); throw e; } }),
    tool('patch_spawn', 'Fill holes in the ground at spawn that open onto the cave below.', S({}), () => estate.patchSpawn()),
    tool('plant_home', 'Plant carried saplings around spawn.', S({}), () => estate.plantHome()),
    tool('get_down', 'Dig down through the tree it stands on to the ground.', S({}), () => estate.getDown()),
    tool('escape_ledge', 'Clear a blocking overhang or step safely off an isolated pillar/ledge when pathfinding finds no path.', S({}), async () => {
      try { const r = await sk.escapeLedge(); mem.escapeFailAt = 0; return r; }
      catch (e) { mem.escapeFailAt = Date.now(); throw e; }
      finally { mem.escapeAt = Date.now(); save(); }
    }),
    tool('light_spawn', 'Place torches on a 12-block lattice within 26 blocks of spawn so monsters cannot spawn where deaths land.', S({}), () => estate.lightSpawn()),
    tool('shelter', 'Seal yourself in a hole to heal.', S({}), () => sk.shelter()),
    tool('recover_items', 'Go back to where you died and pick up your things.', S({}), async () => { const w0 = worth(); const r = await sk.recover(); if (worth() > w0 + 0.5 || /picked up/.test(String(r || ''))) { mem.lifeRestocked = true; save(); } return r; }),
    tool('stash', 'Store spare gear and surplus materials (second pickaxe and sword, extra diamonds, iron, food) in the base chest, making one if needed, so they survive a death.', S({}), () => sk.stash()),
    tool('restock', 'Go to the base chest and take everything in it (best after dying).', S({}), async () => { const w0 = worth(); const r = await sk.restock(); if (worth() > w0 + 0.5) { mem.lifeRestocked = true; save(); } return r; }),
    tool('speedrun', 'From any state: tools, iron, diamonds (x-ray targeted, straight shafts), obsidian and through a Nether portal, as one fast pipeline. goal: diamonds or nether.', S({ goal: str('diamonds or nether') }, []), ({ goal }) => (/diamond/.test(goal || '') ? run.toDiamonds() : run.toNether())),
    tool('build_hub', 'Build the hub where you stand (best deep underground by lava and water): sealed lit room with a bed (respawn point), chest, crafting table and furnace. Gets a bed from cobwebs (string) or sheep first.', S({}), () => hub.build()),
    tool('go_home', 'Walk back to the hub.', S({}), () => hub.home()),
    tool('forestry', 'Voyage to a forest, gather logs, saplings and seeds, bring them home to spawn, plant the saplings, make wheat plots by water and store the logs in the base chest.', S({}), () => estate.voyage()),
    tool('farm', 'Till dirt beside water near spawn and plant wheat seeds; each plot goes in the dated ledger.', S({}), () => estate.farm()),
    tool('harvest', 'Visit the wheat plots the ledger says are ripe, harvest, replant and bake bread.', S({}), () => estate.harvest()),
    tool('charge_mobs', 'Trapped with little to lose: walk (no digging) at the nearest hostile mobs and fight; out or respawned either way.', S({}), () => sk.chargeMobs()),
    tool('tend_estate', 'Dedicated farmer loop: harvest/replant/bonemeal wheat, expand 240 plots, light spawn, plant trees, toss bread & fill farm chests.', S({}), () => farmer.tendEstate()),
    tool('move_out', 'Put everything carried and worn into the farm chests.', S({}), () => farmer.moveOut()),
    tool('supply_run', 'Farmer: leave the fields for a while, make a diamond pickaxe and sword, iron armour and a shield, and put them on the shelf for the runner.', S({}), () => farmer.supplyRun()),
    tool('take_kit', 'Take logs, a sword, a pickaxe and a little food from the shared chests at spawn.', S({}), () => farmer.takeKit()),
    tool('grab_food', 'Pick up tossed bread or withdraw bread from shared farm chests near spawn.', S({}), () => farmer.grabFood()),
    tool('hunt_pearls', 'In the Nether: ender pearls from the endermen of a warped forest, from a den they cannot reach into.', S({ count: int('pearls wanted') }), async ({ count }) => {
      const held = body.count('ender_pearl'), life = mem.lives, pt = mem.pearlTry, n = pt?.life === life && Date.now() - (pt.at || 0) < 1500000 ? pt.n : 0;
      // Counted once it is over: four restarts in the middle of hunts had sent it home without pearls (life #746).
      try { return await sk.huntPearls(Number(count) || 12); } finally { if (!body.ended) { mem.pearlTry = { life, n: body.count('ender_pearl') > held ? 0 : n + 1, at: Date.now(), held: body.count('ender_pearl') }; save(); } }
    }),
    tool('dragon_kit', 'Take string, gravel, flint, feathers and arrows for the dragon fight out of the farm chests.', { type: 'object', properties: {}, required: [] }, () => farmer.dragonKit()),
    tool('bank_rods', 'Put the blaze rods, pearls and eyes of ender into a chest at the estate (or take them out again).', { type: 'object', properties: { take: { type: 'boolean', description: 'true: take them out' } }, required: [] }, ({ take } = {}) => farmer.bankRods({ take: !!take })),
    tool('use_portal', 'Go through a Nether portal, building one first if needed (10 obsidian, flint_and_steel).', S({}), () => sk.usePortal()),
    tool('find_fortress', 'In the Nether: look for a fortress.', S({}), () => sk.findFortress()),
    tool('get_blaze_rods', 'In the Nether: kill blazes for rods.', S({ count: int('rods wanted') }), ({ count }) => sk.blazeRods(Number(count) || 7)),
    tool('barter', 'In the Nether: give gold ingots to piglins for pearls (wear golden_boots).', S({ gold: int('ingots to spend') }), ({ gold }) => sk.barter(Number(gold) || 8)),
    tool('recover_egg', 'Fetch the dragon egg (and heads) out of the chest where an earlier life died with it.', S({}), async () => {
      const g = (mem.eggGraves || []).filter((x) => !x.done && x.dim === body.dim && x.tries < 8).at(-1); if (!g) throw new Error('no dragon egg in a grave here');
      const d = () => Math.round(Math.hypot(g.x - body.pos.x, g.z - body.pos.z)); if (!(g.gap - d() > 100)) g.tries++; g.gap = d(); save(); /* a try that came nearer is no failed one */
      const r = await sk.eggGrave(g); save(); if (!body.count('dragon_egg') && g.egg > 0) throw new Error(`the egg: ${r}`);
      mem.monument = { life: mem.lives, n: 0, take: 0, look: 0, all: mem.monument?.all || 0, out: true }; save(); return `the dragon egg is back in the pack (${r})`;
    }),
    tool('recover_eyes', 'Fetch the eyes of ender an earlier life left in its grave chest.', S({}), () => sk.eyeGraves()),
    tool('find_stronghold', 'Throw eyes of ender and travel to the end portal.', S({}), () => sk.findStronghold()),
    tool('enter_end', 'Fill the end portal and jump in (12 ender_eye).', S({}), () => sk.enterEnd()),
    tool('fight_dragon', 'In the End: destroy the crystals and kill the dragon.', S({}), () => sk.dragon()),
    tool('wither_skulls', 'In the Nether: kill wither skeletons at the fortress from under a low roof, for their skulls.', S({ count: int('skulls wanted in the pack') }), async ({ count }) => {
      mem.skullTrip = { n: (mem.skullTrip?.n || 0) + 1, at: Date.now() }; save();
      try { return await sk.witherSkulls(Math.max(1, Number(count) || 1)); } catch (e) { const l = sk.skullStats(); if (body.bot.health > 0 && !body.cancelled && l?.kills >= 5) return `no skull yet, ${l.kills} wither skeletons killed`; throw e; } /* one in forty drops one: kills are the measure */
    }),
    tool('fetch_egg', 'In the End: take the dragon egg from the exit portal.', S({}), async () => {
      if (body.dim !== 'the_end') throw new Error('the egg is in the End');
      mem.eggTrip = mem.eggTrip?.life === mem.lives ? { life: mem.lives, n: mem.eggTrip.n + 1, all: (mem.eggTrip.all || 0) + 1 } : { life: mem.lives, n: 1, all: (mem.eggTrip?.all || 0) + 1 }; save();
      const was = body.noReflexFight; body.noReflexFight = true; /* leave the endermen alone */
      try {
        if (!(await sk.toFountain())) throw new Error('did not get to the exit portal');
        const r = await shrine.takeEgg({ radius: 64 });
        if (!r.ok && r.reason !== 'missing') throw new Error(`the egg: ${r.reason}`);
        mem.egg = { state: r.ok ? 'taken' : 'missing', at: Date.now() }; save(); return r.ok ? 'the dragon egg is in the pack' : 'no dragon egg on the island';
      } finally { body.noReflexFight = was; }
    }),
    tool('take_monument', 'Take the dragon egg and the dragon heads out of the farm chest for the monument.', S({}), async () => { const m = mem.monument ||= { life: mem.lives, n: 0, take: 0, look: 0, all: 0 }; m.take++; save(); const r = await farmer.bankRods({ take: true, only: /^dragon_(egg|head)$/ }); m.out = true; save(); return r; }),
    tool('build_shrine', 'Carry the dragon egg and the dragon heads to the hidden monument and set them there.', S({}), async () => {
      if (!body.count('dragon_egg') && !body.count('dragon_head')) throw new Error('no dragon egg and no dragon head in the pack');
      const m = mem.monument ||= { life: mem.lives, n: 0, take: 0, look: 0, all: 0 };
      { const s0 = shrine.state().site, d = s0 ? Math.round(Math.hypot(s0.x - body.pos.x, s0.z - body.pos.z)) : null; /* 20 minutes that brought it 100 blocks nearer are no failed try: with five of those it turned home on a long road */
        if (d !== null && m.gap !== undefined && m.gap - d > 100 && m.n > 0) { m.n--; m.all = Math.max(0, m.all - 1); } if (d !== null) m.gap = d; }
      m.n++; m.all++; save();
      const r = await shrine.raise(); if (!r.ok) throw new Error(`the monument: ${r.reason}`); if (!r.eggPlaced) throw new Error('the monument stands, the egg is not on it');
      m.out = false; save(); return `the dragon egg is in its place, ${r.headsFilled} of 8 heads`;
    }),
    tool('visit_shrine', 'Look whether the dragon egg is still in the hidden monument.', S({}), async () => { if (mem.monument) { mem.monument.look++; save(); } const r = await shrine.visit(); if (r.loaded && !r.eggOk) return 'the dragon egg is gone from the monument'; if (!r.loaded) throw new Error(`did not see the monument: ${r.reason || r.skipped || 'too far'}`); return 'the dragon egg is in its place'; }),
    tool('hunt_egg_thief', 'Go after the player who stole the dragon egg and bring it back.', S({}), async () => { const r = await shrine.chase(); if (!r.ok) throw new Error(`the egg thief: ${r.reason}`); if (mem.monument) { mem.monument.out = true; save(); } return 'the dragon egg is back in the pack'; }),
    tool('take_end_bed', 'Take the bed by the End portal along, so that the next life starts at the world spawn by the farm.', S({}), () => sk.takeEndBed()),
    tool('fight_wither', 'In the End: summon the Wither under the exit portal and kill it (3 skulls, 4 soul_sand).', S({}), () => { mem.witherTry = mem.witherTry?.life === mem.lives ? { life: mem.lives, n: mem.witherTry.n + 1 } : { life: mem.lives, n: 1 }; save(); return sk.fightWither({ mode: 'end' }); }),
    tool('place_beacon', 'Craft a beacon and nine iron blocks and set it up at the farm.', S({ effect: str('haste or speed') }), ({ effect } = {}) => { const c = estate.center(); return sk.placeBeacon({ x: c.x, z: c.z }, effect || 'haste'); }),
  ];
  // The model kept sending farmers after diamonds, the Nether and the hub; each pick failed at once and cost another 20-60 s decision.
  const tools = role === 'farmer' ? toolsAll.filter((t) => !/^(speedrun|go_to_depth|find_fortress|get_blaze_rods|hunt_pearls|bank_rods|barter|find_stronghold|enter_end|fetch_egg|recover_egg|take_monument|build_shrine|visit_shrine|fight_dragon|wither_skulls|fight_wither|place_beacon|build_hub|go_home|explore|forestry|hunt)$/.test(t.name)) : toolsAll.filter((t) => t.name !== 'supply_run');

  const reflectSnapshot = (mode = 'checkpoint', episode = null) => {
    if (mode === 'episode_end') {
      const ep = episode || mem.recentDeaths?.slice(-1)[0] || mem.death;
      if (!ep) return 'no completed episode recorded';
      const epCtx = ep.context || classifyContext(ep.dim, ep.y ?? 64, ep.milestones || []);
      const pos = ep.pos || `(${ep.x}, ${ep.y}, ${ep.z})`;
      const near = Array.isArray(ep.near) ? (ep.near.join(', ') || 'nothing hostile') : (ep.near || 'nothing hostile');
      const g = ep.gearTxt || (typeof ep.gear === 'string' ? ep.gear : ep.gear ? `armor [${(ep.gear.armor || []).join(', ') || 'none'}], weapon ${ep.gear.weapon || 'none'}, shield ${ep.gear.shield ? 'yes' : 'no'}` : 'unknown');
      return [
        `EPISODE: life #${ep.life || '?'} | elapsed ${ep.elapsedLabel || (ep.durationSec != null ? `${ep.durationSec}s` : 'unknown')} | score ${ep.score ?? 0}${ep.assisted ? ' | ASSISTED' : ''} | context=${epCtx}`,
        `LOCATION AT DEATH: dim=${ep.dim} (${ep.surface || ep.dim}) at ${pos}${ep.dim === 'overworld' && ep.tod ? `, time=${ep.tod}` : ''}`,
        `CAUSE: ${ep.cause || 'unknown'} | standing_in=${ep.standing || '?'} | air=${ep.air ?? '?'} | near=${near}`,
        `ACTIVITY AT DEATH: phase="${ep.phase || '?'}" | tool=${ep.doing || '?'}`,
        `PRE-DEATH GEAR: ${g}`,
        `PROGRESS ACHIEVED THIS LIFE: milestones=[${(ep.milestones || []).join(', ') || 'none'}] | speedrun_marks=[${(ep.marks || []).join(', ') || 'none'}]`,
        ep.events?.length && `FINAL EVENTS:\n${ep.events.slice(-6).map((x) => `  - ${x}`).join('\n')}`,
        `CURRENT POLICY: ${JSON.stringify(getPolicy())}`,
        `ALLOWED POLICY KNOBS FOR ${epCtx}:\n${formatAllowedKnobs(epCtx)}`,
      ].filter(Boolean).join('\n');
    }
    if (!body || body.ended) return 'not connected';
    const ctx = classifyContext(body.dim, body.pos.y, mem.reached || []);
    const marks = mem.run?.marks?.join(', ') || 'started';
    const reached = (mem.reached || []).join(', ') || 'none';
    const curGear = `armor [${body.armor().join(', ') || 'none'}], weapon ${body.weapon()?.name || 'none'}, shield ${body.find('shield') || body.bot.inventory.slots[45]?.name === 'shield' ? 'yes' : 'no'}`;
    const el = elapsedInfo();
    return [
      `LIVE EPISODE: life #${mem.lives || 1} | elapsed=${el.label} | score_so_far=${scoreEpisode(mem.reached || [], mem.run?.marks || [], worth())}${mem.lifeAssisted ? ' | assisted=true' : ''} | context=${ctx}`,
      `LOCATION: dim=${body.dim} (${body.dim === 'overworld' ? (body.roof() === null ? 'surface' : 'underground') : body.dim}) at ${body.pos.floored()}${body.dim === 'overworld' ? `, time=${body.isDay() ? 'day' : 'night'}` : ''}`,
      `VITALS & ACTIVITY: hp=${Math.round(body.bot.health)}/20 | food=${body.bot.food}/20 | phase="${body.phase || '?'}" | tool=${body.doing || 'idle'}`,
      `GEAR: ${curGear}`,
      `PROGRESS THIS LIFE: milestones=[${reached}] | speedrun_marks=[${marks}]`,
      body.events?.length && `RECENT EVENTS:\n${body.events.slice(-5).map((e) => `  - ${e.line}`).join('\n')}`,
      `CURRENT POLICY: ${JSON.stringify(getPolicy())}`,
      `ALLOWED POLICY KNOBS FOR ${ctx}:\n${formatAllowedKnobs(ctx)}`,
    ].filter(Boolean).join('\n');
  };

  let unstickAnchor = null, unstickStreak = 0, unstickDeaths = -1, lastReconnectAt = 0, reconnectMark = null;
  // Say so in chat while stuck in one spot, so players can see it and help: once it has been stuck ~2 min, then every 4 min.
  let stuckChatAt = 0, stuckChatSince = 0, stuckChatPos = null, stuckSaid = null; // stuckSaid: { pos, dim, deaths, since, at }
  const sayStuck = (tries) => {
    if (!body || body.ended) return;
    const p = body.pos, now = Date.now();
    if (!stuckChatPos || p.distanceTo(stuckChatPos) >= 8) { stuckChatPos = p.clone(); stuckChatSince = now; stuckChatAt = 0; return; }
    if (now - stuckChatSince < 120000 || now - stuckChatAt < 240000) return;
    const inv = body.bot.inventory.items().map((i) => i.name);
    const lacks = [!inv.some((n) => /_pickaxe$/.test(n)) && 'no pickaxe', !inv.some((n) => /(_planks|_log|dirt|cobblestone)$/.test(n)) && 'no blocks'].filter(Boolean);
    const mins = Math.round((now - stuckChatSince) / 60000);
    const msg = `I'm stuck at ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)} (${body.dim}) for ${mins} min, ${tries} tries${lacks.length ? ', ' + lacks.join(', ') : ''}${body.doing ? ', was ' + String(body.doing).replace(/\s*\{\s*\}|\(\s*\{\s*\}\s*\)/g, '').slice(0, 30) : ''}`;
    const ok = say(msg, { force: true });
    if (ok) { stuckChatAt = now; stuckSaid = { pos: p.clone(), dim: body.dim, deaths: body.deaths, since: stuckChatSince, at: stuckSaid?.at || now }; }
    T.record('chat.stuck', ok, 0, `${mins}m x${tries}`);
  };
  // The watchdog is held off during an unstick (a dig-out can run for hours), so check from here too.
  setInterval(() => { try { if (body && !body.ended && body.unsticking) sayStuck(unstickStreak || 1); } catch (_) {} }, 60000).unref();
  // Did the resync free it? Judged 20 s after the rejoin, from where it then stands.
  setInterval(() => {
    try {
      if (!reconnectMark || !body || body.ended || !body.bot?.entity || Date.now() - reconnectMark.at < 30000) return;
      const out = body.dim !== reconnectMark.dim || body.pos.distanceTo(reconnectMark.pos) >= 2.5 || body.bot.entity.onGround;
      T.record('unstick.reconnect', out, 0, `${reconnectMark.pos.floored()} -> ${body.pos.floored()} onGround ${body.bot.entity.onGround}`);
      log(`  unstick: after the resync at ${reconnectMark.pos.floored()} it stands at ${body.pos.floored()} (onGround ${body.bot.entity.onGround})`);
      reconnectMark = null;
    } catch (_) {}
  }, 10000).unref();
  // Said it was stuck and has since got out (8+ blocks away, another dimension, or died and respawned): say so too.
  setInterval(() => {
    try {
      if (!stuckSaid || !body || body.ended || !body.bot?.entity) return;
      const p = body.pos, died = body.deaths !== stuckSaid.deaths, moved = body.dim !== stuckSaid.dim || p.distanceTo(stuckSaid.pos) >= 8;
      if (!died && !moved) return;
      const mins = Math.max(1, Math.round((Date.now() - stuckSaid.since) / 60000));
      const how = died ? 'died and respawned' : `now at ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
      const ok = say(`I'm free! Was stuck ${mins} min at ${Math.floor(stuckSaid.pos.x)} ${Math.floor(stuckSaid.pos.y)} ${Math.floor(stuckSaid.pos.z)}, ${how}`, { force: true });
      // say() holds 15 s between lines: retry next tick, give up after 2 min
      if (ok || Date.now() - (stuckSaid.freeAt ||= Date.now()) > 120000) { T.record('chat.unstuck', ok, 0, `${mins}m ${died ? 'died' : 'moved'}`); stuckSaid = null; stuckChatPos = null; stuckChatAt = 0; }
    } catch (_) {}
  }, 15000).unref();
  return {
    name: 'minecraft', botName: NAME,
    forceReconnect: () => { try { body?.bot?.quit('watchdog'); } catch (_) {} },
    onStuck: (count) => { if (body) { body.stuckEscalation = Math.max(body.stuckEscalation || 0, Number(count) || 1); try { sayStuck(Number(count) || 1); } catch (_) {} } },
    goal: role === 'farmer'
      ? 'Build and tend a self-sustaining spawn farm (>200 wheat plots), plant dense spawn trees, keep spawn lit, bake bread, fill spawn chests, and toss bread to hungry teammates.'
      : 'Get diamonds, go to the Nether, and defeat the ender dragon.',
    guide: `You are ${NAME}, a player in Minecraft survival. Fast reflexes already fight, flee, eat and wear armor for you, so you choose what to do next. "obtain" handles every sub-step by itself: ask for the thing you want, not its ingredients.
speedrun does the whole road to the Nether in one go; forestry and farm make spawn liveable; harvest gets food from the ledger. Order that works: wooden then stone pickaxe, stone sword, food, iron pickaxe, shield, iron sword and armor, bucket, diamond pickaxe and sword, 10 obsidian, Nether, 7 blaze rods, 12 ender pearls, 12 ender eyes, bow and 32 arrows, stronghold, dragon.
At night without iron armor, avoid mobs on the surface (shelter or mine underground if hostiles are near); do not waste time hiding when no mobs are around. Dying loses everything carried, so eat, wear armor and stay out of the dark early on. If something fails twice, change the approach or move somewhere else. If a player asks you for something reasonable, do it.`,
    // Farmers' models wrote and ran 'mine_to_diamonds' and 'escape_stuck' skills: 25 min of failures, none useful.
    coreToolsOff: role === 'farmer' ? ['write_skill', 'run_skill'] : [],
    tools, ready, observe, suggest, say, chatRepliesOn, setChatReplies, statusLine, policySchema: POLICY_SCHEMA, getPolicy, setPolicy,
    contextKey: () => (!body || body.ended) ? 'general' : classifyContext(body.dim, body.pos.y, mem.reached || []),
    stateEpoch: () => `${mem.lives || 1}:${body?.dim || '?'}:${(mem.reached || []).length}:${(mem.run?.marks || []).length}`,
    onEpisodeEnd: (fn) => { episodeHandler = fn; },
    lastDeathBrief: () => {
      const d = mem.death || mem.recentDeaths?.slice(-1)[0];
      if (!d) return mem.lastDeathNote || '';
      const age = d.at ? `${Math.max(0, Math.round((Date.now() - d.at) / 1000))}s ago` : 'recent';
      const pos = d.pos || `(${d.x}, ${d.y}, ${d.z})`;
      const g = d.gearTxt || (typeof d.gear === 'string' ? d.gear : d.gear ? `armor [${(d.gear.armor || []).join(', ') || 'none'}], weapon ${d.gear.weapon || 'none'}, shield ${d.gear.shield ? 'yes' : 'no'}` : '');
      const near = Array.isArray(d.near) ? (d.near.join(',') || 'nothing hostile') : (d.near || 'nothing hostile');
      const prog = d.milestones?.length ? `, progress=${d.milestones.slice(-2).join('>')}` : '';
      return `life #${d.life || '?'} [${d.cause || 'unknown'}] (${age}) in ${d.dim} at ${pos}, ${d.phase || d.doing || '?'}, near: ${near}${g ? `, pre-death ${g}` : ''}${prog}`;
    },
    setChatHandler: (fn) => { chatHandler = fn; },
    reflectSnapshot,
    reflectContext: reflectSnapshot,
    onReflection: (r, meta) => {
      if (r?.chat && !meta?.stale) say(r.chat);
    },
    wantsModel: () => heard.length > 0,
    // Asked when nothing is planned and the model is resting (agent/core.js): something useful beats standing still for
    // 3 minutes (40-80 idle minutes per bot in 4 hours).
    idleStep: (blocked) => {
      const ok = (s) => !((blocked?.get('step.' + T.keyOf(s.name, s.args)) || 0) > Date.now());
      // Never explore at night unarmed, and the farmer never explores: idle explores took it 200 blocks off at night.
      // Shelter with no hostiles returned in 0 s and idle offered it again every second (QwenVoyager3, 29 times in one night).
      const danger = body && body.dim === 'overworld' && !body.isDay() && !body.weapon() && (body.shieldOk?.() ?? true) && body.hostiles(22, 8).length > 0;
      const nearRefuge = estate.refuge() && Math.hypot(estate.center().x - body.pos.x, estate.center().z - body.pos.z) < 60 && Date.now() - (mem.refugeSkipAt || 0) > 15000 && Date.now() - (mem.refugeFailedAt || 0) >= 1800000;
      const c = [danger && nearRefuge && { name: 'use_refuge', args: {}, why: 'idle: night and unarmed, into the refuge' },
        danger && { name: 'shelter', args: {}, why: 'idle: night and unarmed, dig in' },
        role === 'farmer' && Math.hypot(estate.center().x - body.pos.x, estate.center().z - body.pos.z) > 40 && { name: 'go_to', args: { x: estate.center().x, y: estate.center().y, z: estate.center().z }, why: 'idle: back to the estate' },
        role === 'farmer' && { name: 'tend_estate', args: {}, why: 'idle: nothing planned, tending the estate' },
        role !== 'farmer' && !danger && { name: 'explore', args: { hops: 2 }, why: 'idle: nothing planned and the model is resting; moving on' }].filter(Boolean);
      // Rods in the pack and the way home resting: exploring instead lost 8 of them in lava 107 s later (life #735).
      if (role !== 'farmer' && body?.dim === 'the_nether' && (body.count('blaze_rod') >= 3) && mem.places?.nether_side_portal) {
        const h = mem.homeTries?.life === mem.lives ? mem.homeTries : (mem.homeTries = { life: mem.lives, n: 0 });
        if (h.n++ < 40) { T.record('run.rodsHomeAgain', true, 0, `try ${h.n}`); const go = { name: 'use_portal', args: {}, why: `idle: ${body.count('blaze_rod')} blaze rods to bring home; the portal again` }; return ok(go) ? go : null; }
      }
      return c.find(ok) || null;
    },
    cancel: (why) => { if (body) body.cancelled = why; },
    cancelledWhy: () => (body && !body.unsticking ? body.cancelled : null),
    abortHung: () => { try { body.bot.stopDigging(); } catch (_) {} try { body.bot.pathfinder.setGoal(null); body.bot.clearControlStates(); } catch (_) {} },
    // cut off mid-cast at 1/10 (or heading to a remembered portal): carry on whenever the diamond pickaxe is in hand
    keepGoing: (name) => !!body && name === 'speedrun' && ((body.dim === 'overworld' && body.items().some((i) => i.name === 'diamond_pickaxe')) || body.dim === 'the_nether'),
    // Capped, and never away from the hub: with a hub the way out of a stuck spot is home, not the surface.
    unstick: async (opts = {}) => {
      body.begin();
      hub?.verify();
      const stuck = !!opts.stuck;
      let budget = 180000;
      const go = async () => {
        body.unsticking = true;
        // The run.js watchdog kept firing during the unstick (every 20 s once stuck) and set body.cancelled, so the
        // rescue's own moves died silently and its forced end_life failed in 0 s with 'interrupted: watchdog: stuck_pos'
        // (QwenVoyager3, 21:34). Keep the watchdog off this bot while the unstick runs; the budget timer still caps it.
        (global.watchdogQuiet ||= {})[NAME] = (global.watchdogHold ||= {})[NAME] = Date.now() + budget + 20000;
        try {
          const p0 = body.pos.clone();
          if (body.deaths !== unstickDeaths || !unstickAnchor || p0.distanceTo(unstickAnchor) >= 4) {
            unstickAnchor = p0.clone(); unstickStreak = 1; unstickDeaths = body.deaths;
          } else {
            unstickStreak++;
          }
          try { sayStuck(unstickStreak); } catch (_) {}
          const level = Math.max(unstickStreak, body.stuckEscalation || 0);
          const escaped = () => body.pos.distanceTo(p0) >= 2.5;
          // A 2.5-block hop off a pillar counted as out and cleared the count, so QwenVoyager2 went 70 min round the slow
          // ladder at one overhang (03:08-04:16) and never stayed in the trapped branch. Keep the count until 8 blocks away or dead.
          const finish = () => { body.stuckEscalation = 0; if (body.deaths !== unstickDeaths || !unstickAnchor || body.pos.distanceTo(unstickAnchor) >= 8) { unstickAnchor = null; unstickStreak = 0; T.record('unstick.escaped', true, 0, ''); } else T.record('unstick.escaped', false, 0, 'back within 8'); };
          // Trap spots: classify the spot and try the remedy that has worked for its kind (traps.js), every round.
          if (traps) {
            let tr = null;
            try { tr = await traps.handle(); } catch (e) { log(`  unstick traps: ${e.message}`); }
            if (body.deaths !== unstickDeaths || escaped() || tr?.escaped) { finish(); return; }
            if (tr?.wantReconnect && Date.now() - lastReconnectAt > 600000) {
              lastReconnectAt = Date.now(); reconnectMark = { pos: p0.clone(), dim: body.dim, at: Date.now(), streak: unstickStreak };
              log(`  unstick: ${tr.cls} trap at ${p0.floored()}, free cells beside it and no move took; reconnecting to resync with the server`);
              T.record('unstick.reconnect.try', true, 0, `${tr.cls} ${p0.floored()}`);
              try { body.bot.quit('unstick: resync'); } catch (_) {}
              return;
            }
          }
          // First just move a bit: pathfind to any standable block within 5. Nowhere to stand in reach: fall or build out.
          let hopR = null;
          try { hopR = await sk.nearHop(); log(`  unstick: near hop ${hopR}`); } catch (e) { log(`  unstick near hop: ${e.message}`); }
          if (body.deaths !== unstickDeaths || escaped()) { finish(); return; }
          // Spots in reach but every path and steer to them failed twice here: as good as none.
          if (hopR === 'none' || (hopR === 'failed' && unstickStreak === 2)) { // from 3 on the trapped branch below digs out anyway
            log(`  unstick: nothing ${hopR === 'none' ? 'to stand on' : 'reachable'} within 5 of ${body.pos.floored()}; dropping or building out`);
            try { await sk.escapeLedge?.(); } catch (_) {}
            if (body.deaths !== unstickDeaths || escaped()) { finish(); return; }
            try { log(`  unstick: ${await sk.handDigOut()}`); } catch (e) { log(`  unstick build-out: ${e.message}`); }
            if (body.deaths !== unstickDeaths || escaped()) { finish(); return; }
          }
          // Out of step with the server: the runner floated 6 h in a 1-deep trench at -144,62,357 (onGround false, every move
          // ending back where it began, 0 server corrections) and QwenVoyager2 2 h on a crafting table beside open grass. A
          // rejoin (the 14:03 restart) put the runner on land in 1 s. Third failed round in one spot: reconnect, 10 min apart.
          if (unstickStreak >= 3 && body.deaths === unstickDeaths && Date.now() - lastReconnectAt > 600000) {
            lastReconnectAt = Date.now(); reconnectMark = { pos: p0.clone(), dim: body.dim, at: Date.now(), streak: unstickStreak };
            log(`  unstick: ${unstickStreak} rounds at ${p0.floored()} went nowhere (onGround ${body.bot.entity?.onGround}, inWater ${!!body.bot.entity?.isInWater}); reconnecting to resync with the server`);
            T.record('unstick.reconnect.try', true, 0, `${p0.floored()} x${unstickStreak}`);
            try { body.bot.quit('unstick: resync'); } catch (_) {}
            return;
          }
          // The same five moves failed 184 times in one pocket (QwenVoyager3, 8 h at 1 health): 3 min each, every time.
          // Trapped in one spot: skip them. Die if it can (quickly); else dig a staircase out by hand, given 10 min.
          if (((unstickStreak >= 3 && level >= 3) || (unstickStreak >= 2 && body.fatigue() >= 2)) && body.dim === 'overworld') {
            budget = 600000;
            global.watchdogQuiet[NAME] = global.watchdogHold[NAME] = Date.now() + budget + 20000;
            log(`  unstick: trapped at ${p0.floored()} (${unstickStreak} tries here); skipping the moves that keep failing`);
            // Tools first: trapped farmers stood on death chests holding pickaxes and blocks while hand-digging failed.
            if (farmer?.salvageNear) { try { log(`  unstick: took ${await farmer.salvageNear()} items from chests in reach`); } catch (e) { log(`  unstick salvage: ${e.message}`); } }
            // Cheapest ways out first: off the edge, then (once the usual moves have failed a dozen times) straight out.
            if (body.fatigue() < 2) {
              try { log(`  unstick: ${await sk.stepOff()}`); } catch (e) { log(`  unstick step-off: ${e.message}`); }
              if (body.deaths !== unstickDeaths || escaped()) { finish(); return; }
              if (unstickStreak >= 6) for (let k = 0; k < 3 && body.deaths === unstickDeaths && !escaped(); k++) { try { log(`  unstick: ${await sk.bruteMove(unstickStreak * 3 + k)}`); } catch (e) { log(`  unstick: ${e.message}`); } }
              if (body.deaths !== unstickDeaths || escaped()) { finish(); return; }
              // Closed pocket, no tools (QwenVoyager4 in granite/gravel at -45,56,179, 123 brute tries over 2.5 h): plan the
              // fewest seconds of hand digging to open sky or deep water and dig it, 20 min at most, once per 2 tries here.
              if (unstickStreak >= 6 && unstickStreak % 2 === 0) {
                budget = 1500000; global.watchdogQuiet[NAME] = global.watchdogHold[NAME] = Date.now() + budget + 20000;
                try { log(`  unstick: ${await sk.patientDigOut({ maxMs: 1200000 })}`); } catch (e) { log(`  unstick dig-out plan: ${e.message}`); }
                if (body.deaths !== unstickDeaths || escaped()) { finish(); return; }
              }
            }
            if (unstickStreak === 3) try { // what it is actually standing in, once per trap: every escape failed at -129,66,171 for 80 min
              const b = body.bot, f = body.pos.floored(), e = b.entity, rows = [];
              for (let dy = 3; dy >= -2; dy--) { const r = []; for (let dz = -2; dz <= 2; dz++) { const c = []; for (let dx = -2; dx <= 2; dx++) { const k = body.at(f.offset(dx, dy, dz)); c.push(!k ? '?' : k.name === 'air' || k.name === 'cave_air' ? '.' : k.name.replace(/^(cobbled_|polished_|stripped_)/, '').slice(0, 6)); } r.push(c.join(' ')); } rows.push(`dy${dy}: ${r.join(' | ')}`); }
              const held = b.heldItem?.name || 'hand';
              const fx = Object.values(e.effects || {}).map((x) => `${b.registry.effects?.[x.id]?.name || x.id}:${x.amplifier}`).join(',') || 'none';
              log(`  trap dump at ${e.position.x.toFixed(2)},${e.position.y.toFixed(2)},${e.position.z.toFixed(2)} onGround=${e.onGround} inWater=${!!e.isInWater} vel=${e.velocity.y.toFixed(2)} held=${held} effects=${fx} picks=${body.items().filter((i) => /_pickaxe$/.test(i.name)).map((i) => i.name).join(',') || 'none'} blocks=${body.items().filter((i) => /dirt|cobble|stone$/.test(i.name)).map((i) => i.name + ' ' + i.count).join(',')} digS=${[[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,2,0],[0,-1,0]].map(([x,y,z]) => { const k = b.blockAt(f.offset(x, y, z)); return k && k.boundingBox === 'block' ? k.name.slice(0, 6) + ':' + Math.round(b.digTime(k) / 100) / 10 : '-'; }).join(' ')}`);
              for (const r of rows) log(`  trap dump ${r}`);
              T.record('unstick.trapDump', true, 0, `${f}`);
            } catch (e) { log(`  trap dump failed: ${e.message}`); }
            if (role === 'farmer') {
              // Walk out, else go at the mobs, else dig up by hand; dying on purpose only after all of those.
              try { log(`  unstick: ${await sk.walkOut()}`); } catch (e) { log(`  unstick walk-out: ${e.message}`); }
              if (body.deaths === unstickDeaths && !escaped() && body.hostiles(40).length) { try { log(`  unstick: ${await sk.chargeMobs()}`); } catch (e) { log(`  unstick charge: ${e.message}`); } }
            }
            // Mining fatigue (elder guardian): no move without digging works, and dying failed here 9 times running. Dig the
            // cheapest way to open sky slowly, with the budget and the watchdog hold raised to match.
            if (body.deaths === unstickDeaths && !escaped() && body.fatigue() >= 2) {
              budget = 11000000; global.watchdogQuiet[NAME] = global.watchdogHold[NAME] = Date.now() + budget + 20000;
              // Still fatigued once out of range (the guardian swims about the monument): plan again, 6 blocks farther each time.
              for (let k = 0, t0 = Date.now(); k < 4 && body.fatigue() >= 2 && Date.now() - t0 < 10800000 && body.deaths === unstickDeaths; k++) { try { log(`  unstick: ${await sk.patientDigOut({ maxMs: 10800000 - (Date.now() - t0), margin: 50.5 + 6 * k })}`); } catch (e) { log(`  unstick patient dig-out: ${e.message}`); break; } }
            }
            if (body.deaths === unstickDeaths && !escaped() && worth() < 8 && Date.now() - (mem.endLifeFailAt || 0) > 1800000) { /* farmer: respawn is at the estate; 15 min waiting in a pocket costs more than a retry */ try { await sk.endLife({ force: true }); } catch (e) { log(`  unstick endLife failed: ${e.message}`); } }
            if (body.deaths === unstickDeaths && !escaped()) { try { log(`  unstick: ${await sk.handDigOut()}`); } catch (e) { log(`  unstick: ${e.message}`); } }
            if (body.deaths !== unstickDeaths || escaped()) finish();
            return;
          }
          await body.outOfWater();
          if (escaped()) { finish(); return; }
          const h = hub?.hub();
          if (h && Math.hypot(h.x - body.pos.x, h.z - body.pos.z) < 150 && level < 2) {
            log(`  unstick: back to the hub`);
            try { await hub.home(); } catch (_) {}
            if (escaped()) { finish(); return; }
          }
          if (!stuck && unstickStreak <= 1 && !(body.stuckEscalation > 0) && body.dim === 'overworld' && !body.isDay() && !body.weapon() && body.hostiles(24).length > 0) {
            log('  unstick: unarmed at night with hostiles near; attempting shelter');
            let sr = null;
            try { sr = await sk.shelter(); } catch (_) {}
            if (body.sealed?.() || (sr !== null && !/could not|failed|no safe/i.test(String(sr || '')))) return;
          }
          if (role === 'farmer' && level < 2) {
            const c = estate.center();
            log(`  unstick: heading to estate ${c.x},${c.y},${c.z} (level ${level})`);
            try { await body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 12000); } catch (_) {}
            if (escaped()) { finish(); return; }
          } else if (role !== 'farmer') {
            log(`  unstick: moving a short way from ${body.pos.floored()} (level ${level})`);
            try { await sk.explore({ hops: 1 }); } catch (_) {}
            if (escaped()) { finish(); return; }
          }
          log(`  unstick: forcing a step at ${body.pos.floored()} (hard=${stuck || level >= 1}, level=${level})`);
          try { await body.forceUnstick?.({ allowHard: stuck || level >= 1 }); } catch (_) {}
          if (escaped()) { finish(); return; }
          log(`  unstick: escaping ledge at ${body.pos.floored()}`);
          try { await sk.escapeLedge?.(); } catch (_) {}
          if (escaped()) { finish(); return; }
          if (body.dim === 'overworld' && (body.roof?.() !== null || body.pos.y < 63)) {
            const c = estate.center();
            if (body.pos.y < c.y - 4 && typeof sk.climbToward === 'function') {
              log(`  unstick: climbing toward ${c.x},${c.y},${c.z}`);
              try { await sk.climbToward(c.x, c.y, c.z); } catch (_) {}
              if (escaped()) { finish(); return; }
            }
            if (typeof sk.surface === 'function') {
              log(`  unstick: surfacing from ${body.pos.floored()}`);
              try { await sk.surface(); } catch (_) {}
              if (escaped()) { finish(); return; }
            }
          }
          try { await body.forceUnstick?.({ allowHard: true }); } catch (_) {}
          if (escaped()) { finish(); return; }
          if (level >= 3 && unstickAnchor && body.pos.distanceTo(unstickAnchor) < 4) {
            const v = worth();
            if (body.dim === 'overworld' && v < 8) {
              log(`  unstick: trapped at ${p0.floored()} across ${level} escalations (worth ${v.toFixed(1)}); triggering forced endLife`);
              try { await sk.endLife({ force: true }); } catch (e) { log(`  unstick endLife failed: ${e.message}`); }
            } else {
              log(`  unstick: trapped with high gear (${v.toFixed(1)}); trying surface breakout`);
              try { await sk.surface?.(); } catch (_) {}
            }
          }
        } finally { body.unsticking = false; if (global.watchdogQuiet) delete global.watchdogQuiet[NAME]; if (global.watchdogHold) delete global.watchdogHold[NAME]; }
      };
      const p = go(); let timer;
      // The budget is read as it runs: the trapped branch raises it to 10 min after the race began, and a timer set at the
      // start still cut every trapped rescue at 3 min.
      const t0 = Date.now();
      try { await Promise.race([p, new Promise((_, no) => { timer = setInterval(() => { if (Date.now() - t0 > budget) no(new Error(`took over ${Math.round(budget / 60000)} minutes`)); }, 1000); })]); }
      catch (e) { body.cancelled = 'unstick ran out of time'; await Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, 15000))]); throw e; }
      finally { clearInterval(timer); try { body.bot.pathfinder.setGoal(null); body.bot.clearControlStates(); } catch (_) {} }
    },
  };
};
