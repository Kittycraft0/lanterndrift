/* Secret dragon-egg monument and the bots that guard it: takeEgg, pickSite, build, watch, accuse, hunt. */
const { goals, Vec3, sleep, withTimeout, SIDES } = require('./body');
const T = require('../../agent/telemetry');

const FARM_DEFAULT = { x: -79, z: 194 };
const HEAD_OFFSETS = [
  [0, -3], [2, -2], [3, 0], [2, 2],
  [0, 3], [-2, 2], [-3, 0], [-2, -2],
];
const DEEPSLATE_POOL = ['polished_deepslate', 'deepslate', 'cobbled_deepslate', 'deepslate_bricks', 'deepslate_tiles'];
const normName = (s) => String(s || '').replace(/^\./, '').trim().toLowerCase();

module.exports = ({
  body, log = console.log, mem = {}, save = () => {}, swarm = null,
  goTo = null, toY = null, enterEnd = null, leaveEnd = null, tryDo = null, shoot = null, craft = null,
}) => {
  const bot = body.bot;
  const sw = swarm || body.swarm || null;
  const safeDo = tryDo || (async (f) => { try { return await f(); } catch (e) { body.check(); return null; } });
  const has = (n) => body.count(n);

  /* Shared shrine state lives in swarm.shared.shrine when available, else mem.shrine; never logged with coordinates. */
  const state = () => {
    if (sw?.shared) {
      if (!sw.shared.shrine || typeof sw.shared.shrine !== 'object') {
        sw.shared.shrine = (mem.shrine && typeof mem.shrine === 'object') ? mem.shrine : {};
      }
      return sw.shared.shrine;
    }
    return (mem.shrine ||= {});
  };
  const persist = () => { try { save(); } catch (_) {} try { sw?.saveSoon?.(); } catch (_) {} };

  function initHeadSlots(site) {
    const s = state();
    if (!Array.isArray(s.headSlots) || s.headSlots.length !== 8 || s.headSlots[0]?.cx !== site.x || s.headSlots[0]?.cz !== site.z || s.headSlots[0]?.cy !== site.y) {
      s.headSlots = HEAD_OFFSETS.map(([dx, dz], index) => ({
        index, cx: site.x, cy: site.y, cz: site.z,
        x: site.x + dx, y: site.y + 1, z: site.z + dz, plinthY: site.y, filled: false,
      }));
      persist();
    }
    return s.headSlots;
  }

  function freeHeadSlots() {
    const s = state();
    return (s.headSlots || []).filter((h) => !h.filled);
  }

  /* ---- PART 1: takeEgg() ---- */
  function droppedEggItem(ent) {
    if (!ent) return false;
    try {
      const it = ent.getDroppedItem?.();
      if (it?.name === 'dragon_egg') return true;
    } catch (_) {}
    const m = ent.metadata;
    if (Array.isArray(m)) {
      for (const v of m) {
        if (v && typeof v === 'object' && (v.itemId != null || v.name === 'dragon_egg')) {
          if (v.name === 'dragon_egg') return true;
          const nm = bot.registry?.items?.[v.itemId]?.name;
          if (nm === 'dragon_egg') return true;
        }
      }
    }
    return false;
  }

  const recentEggDropPos = new Map();
  let watchersAttached = false;
  function attachWatchers() {
    if (watchersAttached || !bot) return;
    watchersAttached = true;

    bot.on('entitySpawn', (ent) => {
      if (ent?.name === 'item' && droppedEggItem(ent)) {
        recentEggDropPos.set(ent.id, { pos: ent.position.clone(), at: Date.now() });
      }
    });

    bot.on('playerCollect', (collector, collected) => {
      try {
        if (!body.outsiderPlayer(collector)) return;
        const who = body.playerLabel(collector);
        const s = state();
        if (!s.stolenAt && !s.build?.eggPlaced) return;
        const isEgg = droppedEggItem(collected) || recentEggDropPos.has(collected?.id);
        const nearSite = s.site && collected?.position && Math.hypot(collected.position.x - s.site.x, collected.position.z - s.site.z) < 16 && Math.abs(collected.position.y - s.site.y) <= 8;
        if (isEgg) {
          addEvidence(who, 'collect_egg', 100, collector.position);
        } else if (nearSite) {
          addEvidence(who, 'collect_near', 35, collector.position);
        }
      } catch (_) {}
    });
  }
  attachWatchers();

  function addEvidence(player, kind, weight, pos = null) {
    const who = String(player || '').replace(/^\./, '').trim();
    if (!who || sw?.isSelfOrTeammate?.(who)) return;
    const s = state();
    s.evidence ||= [];
    const now = Date.now();
    const dup = s.evidence.find((e) => normName(e.player) === normName(who) && e.kind === kind && now - e.at < 4000);
    if (dup) return;
    s.evidence.push({
      player: who, kind, weight, at: now,
      pos: pos ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) } : null,
    });
    if (s.evidence.length > 120) s.evidence = s.evidence.slice(-120);
    persist();
  }

  function recordSightings() {
    const s = state();
    s.playerSightings ||= {};
    const now = Date.now();
    for (const e of Object.values(bot.entities || {})) {
      if (!body.outsiderPlayer(e)) continue;
      const who = body.playerLabel(e);
      const p = e.position;
      s.playerSightings[who] = { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z), dim: body.dim, at: now };
      if ((s.stolenAt || s.build?.eggPlaced) && e.heldItem?.name === 'dragon_egg') { addEvidence(who, 'holding_egg', 100, p); s.stolenAt ||= Date.now(); } /* there is one egg in the world */
      if (s.site && body.dim === (s.site.dim || 'overworld')) {
        const inHall = Math.abs(p.x - s.site.x) <= 5 && Math.abs(p.z - s.site.z) <= 5 && Math.abs(p.y - s.site.y) <= 6;
        const d = Math.hypot(p.x - s.site.x, p.z - s.site.z);
        const dy = Math.abs(p.y - s.site.y);
        if (inHall) addEvidence(who, 'in_hall', 85, p);
        else if (d <= 60 && dy <= 24) addEvidence(who, 'near_hall', 40, p);
      }
    }
    if (s.stolenAt) {
      const spotted = body.blocks(['dragon_egg'], 48, 4).find((q) => !s.site || Math.hypot(q.x - s.site.x, q.z - s.site.z) > 10);
      if (spotted) {
        s.spottedEggPos = { x: spotted.x, y: spotted.y, z: spotted.z, dim: body.dim, at: now };
        for (const e of Object.values(bot.entities || {})) {
          if (body.outsiderPlayer(e) && e.position.distanceTo(spotted) <= 24) {
            addEvidence(body.playerLabel(e), 'egg_block_near', 60, spotted);
          }
        }
      }
    }
    persist();
  }

  function overVoidOrPortal(eggPos) {
    for (let dy = 1; dy <= 10; dy++) {
      const b = body.at(eggPos.offset(0, -dy, 0));
      if (!b) continue;
      if (b.name === 'end_portal' || /lava/.test(b.name)) return true;
      if (b.boundingBox === 'block') return false;
    }
    return true;
  }

  async function ensureTorch() {
    if (body.find('torch')) return true;
    if (craft && has('stick') >= 1 && (has('coal') >= 1 || has('charcoal') >= 1)) {
      await safeDo(() => craft('torch', 1));
    }
    return !!body.find('torch');
  }

  /* The bowl under the egg is a portal: a path through it took the bot out of the End, and the egg it no longer saw counted as gone. */
  async function takeEgg(opts = {}) {
    const dim = body.dim, was = body.shunPortal; body.shunPortal = true;
    try {
      const r = await pickEgg(opts);
      if (!r.ok && body.dim !== dim) { state().eggMissing = false; persist(); T.record('skill.shrine.takeEgg.portal', false, 0, 'fell into the portal'); return { ok: false, reason: `left ${dim} through the portal` }; }
      return r;
    } finally { body.shunPortal = was; }
  }

  /* A tidy-up once stored the egg next to the exit portal: look into the known chests of this dimension, and those in sight, before the egg counts as gone. */
  async function eggFromChest() {
    const t0 = Date.now(), dim = body.dim, seen = new Set(), list = [];
    for (const p of [...(mem.chests || []).filter((c) => c.dim === dim).map((c) => new Vec3(c.x, c.y, c.z)), ...body.blocks(['chest'], 32, 8)]) if (!seen.has(p.toString())) { seen.add(p.toString()); list.push(p); }
    list.sort((x, y) => x.distanceTo(body.pos) - y.distanceTo(body.pos));
    for (const p of list.slice(0, 6)) {
      body.check(); if (body.dim !== dim) return false;
      if (p.distanceTo(body.pos) > 160) continue;
      await safeDo(() => body.near(p, 3, 40000));
      const blk = body.at(p); if (blk?.name !== 'chest' || p.distanceTo(body.pos) > 6) continue;
      let win = null;
      try {
        win = await withTimeout(bot.openContainer(blk), 8000, 'opening chest');
        const egg = win.containerItems().find((i) => i.name === 'dragon_egg');
        if (egg) await withTimeout(win.withdraw(egg.type, null, egg.count), 5000, 'taking the egg');
      } catch (e) { log(`egg: chest at ${p}: ${e.message}`); } finally { try { win?.close(); } catch (_) {} }
      await body.wait(300);
      if (has('dragon_egg') > 0) { log(`egg: out of the chest at ${p}`); T.record('skill.shrine.eggFromChest', true, Date.now() - t0, 'found'); return true; }
    }
    if (list.length) T.record('skill.shrine.eggFromChest', false, Date.now() - t0, `${list.length} chests, no egg`);
    return false;
  }

  async function pickEgg(opts = {}) {
    const dim = body.dim, t0 = Date.now(), s = state();
    if (has('dragon_egg') > 0) {
      s.eggMissing = false; persist();
      T.record('skill.shrine.takeEgg', true, Date.now() - t0, 'already held');
      return { ok: true, already: true };
    }
    const findEgg = () => body.blocks(['dragon_egg'], opts.radius || 64, 8)[0] || null;
    if (!findEgg() && await eggFromChest()) { s.eggMissing = false; persist(); return { ok: true, chest: true }; }
    if (!findEgg()) {
      await safeDo(() => body.collect(10, 2500, { want: (n) => n === 'dragon_egg' }));
      if (has('dragon_egg') > 0) {
        s.eggMissing = false; persist();
        T.record('skill.shrine.takeEgg', true, Date.now() - t0, 'collected drop');
        return { ok: true };
      }
      s.eggMissing = true; s.eggCheckedAt = Date.now(); persist();
      T.record('skill.shrine.takeEgg', false, Date.now() - t0, 'egg missing');
      return { ok: false, reason: 'missing' };
    }
    if (!(await ensureTorch())) {
      T.record('skill.shrine.takeEgg', false, Date.now() - t0, 'no torch');
      return { ok: false, reason: 'no_torch' };
    }
    for (let attempt = 0; attempt < 10; attempt++) {
      body.check(); if (body.dim !== dim) return { ok: false, reason: 'portal' };
      const eggPos = findEgg();
      if (!eggPos) {
        await safeDo(() => body.collect(10, 3000, { want: (n) => n === 'dragon_egg' }));
        if (has('dragon_egg') > 0) {
          s.eggMissing = false; persist();
          T.record('skill.shrine.takeEgg', true, Date.now() - t0, `collected attempt ${attempt}`);
          return { ok: true };
        }
        s.eggMissing = true; persist();
        T.record('skill.shrine.takeEgg', false, Date.now() - t0, 'egg disappeared');
        return { ok: false, reason: 'missing' };
      }

      const supportPos = eggPos.offset(0, -1, 0);
      const support = body.at(supportPos);
      const unbreakable = !support || support.name === 'bedrock' || !support.diggable;
      const unsafeDrop = overVoidOrPortal(eggPos) || body.at(eggPos.offset(0, -2, 0))?.name === 'end_portal';

      if (unbreakable || unsafeDrop) {
        await safeDo(() => body.near(eggPos, 3, 15000));
        const eggBlk = body.at(eggPos);
        if (eggBlk?.name === 'dragon_egg') {
          try { await withTimeout(bot.activateBlock(eggBlk), 3000, 'teleporting egg'); } catch (_) {}
          await body.wait(450);
        }
        continue;
      }

      const torchPos = eggPos.offset(0, -2, 0);
      const floorPos = eggPos.offset(0, -3, 0);
      const side = SIDES.find(([dx, dz]) => {
        const p = eggPos.offset(dx, 0, dz);
        const b = body.at(p);
        return b && b.name !== 'end_portal' && !/lava/.test(b.name) && body.at(eggPos.offset(dx, -2, dz))?.name !== 'end_portal';
      }) || [1, 0];

      const standPos = torchPos.offset(side[0], 0, side[1]);
      if (standPos.distanceTo(body.pos) > 3.2) await safeDo(() => body.near(standPos, 2, 15000));

      for (const cell of [eggPos.offset(side[0], -1, side[1]), standPos, torchPos]) {
        const blk = body.at(cell);
        if (blk && blk.boundingBox === 'block' && blk.diggable) {
          await safeDo(() => body.dig(blk, { overDrop: true }));
        }
      }

      if (!body.solid(floorPos)) await safeDo(() => body.rawPlace(floorPos));
      if (body.solid(floorPos) && !/torch/.test(body.at(torchPos)?.name || '')) {
        const torchItem = body.find('torch');
        if (torchItem) {
          await safeDo(() => body.equip(torchItem, 'hand'));
          await safeDo(() => withTimeout(bot.placeBlock(body.at(floorPos), new Vec3(0, 1, 0)), 3000, 'placing torch'));
          await body.wait(150);
        }
      }

      if (!/torch/.test(body.at(torchPos)?.name || '')) {
        /* Fallback: place torch via placeAt if direct floor placement missed */
        await safeDo(() => body.placeAt(torchPos, 'torch'));
      }

      if (/torch/.test(body.at(torchPos)?.name || '')) {
        const supNow = body.at(supportPos);
        if (supNow && supNow.boundingBox === 'block' && supNow.diggable) {
          await safeDo(() => body.dig(supNow, { overDrop: true }));
          await body.wait(500);
          await safeDo(() => body.collect(8, 5000, { want: (n) => n === 'dragon_egg', points: [torchPos, eggPos] }));
          if (has('dragon_egg') > 0) {
            s.eggMissing = false; s.eggTakenAt = Date.now(); persist();
            T.record('skill.shrine.takeEgg', true, Date.now() - t0, 'torch trick ok');
            return { ok: true };
          }
        }
      }
      await body.wait(250);
    }

    T.record('skill.shrine.takeEgg', false, Date.now() - t0, 'failed after retries');
    return { ok: false, reason: 'failed' };
  }

  /* ---- PART 2: pickSite() & build() ---- */
  function gatherExclusions(opts = {}) {
    const s = state();
    const out = [];
    const add = (p, r = 300) => {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) out.push({ x: p.x, z: p.z, r });
    };
    const places = { ...(sw?.shared?.places || {}), ...(mem.places || {}) };
    for (const k of ['nether_portal', 'end_portal', 'stronghold', 'home', 'farm', 'beacon', 'bed']) add(places[k], 320);
    add(mem.endSpawn, 320);
    add(mem.refuge, 320);
    add(sw?.shared?.refuge, 320);
    for (const r of [...(mem.oldRefuges || []), ...(sw?.shared?.oldRefuges || []), ...(sw?.shared?.spawns || [])]) add(r, 260);
    for (const p of Object.values(s.playerSightings || {})) add(p, 320);
    for (const p of Object.values(s.playerBases || {})) add(p, 320);
    for (const p of Object.values(s.loginSpots || {})) add(p, 320);
    for (const a of (opts.avoid || [])) add(a, 200);
    return out;
  }

  function rockSafeInLoaded(cx, cy, cz) {
    for (let dx = -5; dx <= 5; dx++) {
      for (let dz = -5; dz <= 5; dz++) {
        for (let dy = -2; dy <= 7; dy++) {
          const b = body.at(new Vec3(cx + dx, cy + dy, cz + dz));
          if (!b) return null; /* unloaded */
          if (body.isLava(b.position) || body.isWater(b.position)) return false;
          if (b.boundingBox !== 'block') return false; /* cave / hollow */
        }
      }
    }
    return true;
  }

  function pickSite(opts = {}) {
    const t0 = Date.now(), s = state();
    const farm = opts.farm || FARM_DEFAULT;
    const minDist = opts.minDist ?? 1500, maxDist = opts.maxDist ?? 3000;
    const exclusions = gatherExclusions(opts);

    let chosen = null;
    for (let i = 0; i < 80; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = opts.near ? 90 + Math.random() * 260 : minDist + Math.random() * (maxDist - minDist), from = opts.near || farm; /* bad rock: the next try close by, not across the map */
      const x = Math.round(from.x + Math.cos(ang) * dist);
      const z = Math.round(from.z + Math.sin(ang) * dist);
      if (opts.near && Math.hypot(x - farm.x, z - farm.z) < minDist * 0.8) continue;
      const y = -20 - Math.floor(Math.random() * 26); /* -20 to -45 inclusive */
      if (exclusions.some((ex) => Math.hypot(x - ex.x, z - ex.z) < (ex.r || 300))) continue;
      if (opts.checkLoaded) {
        const ok = rockSafeInLoaded(x, y, z);
        if (ok === false) continue;
      }
      chosen = { x, y, z, dim: 'overworld', pickedAt: Date.now() };
      break;
    }
    if (!chosen) {
      const ang = Math.random() * Math.PI * 2;
      chosen = {
        x: Math.round(farm.x + Math.cos(ang) * 2200),
        y: -32,
        z: Math.round(farm.z + Math.sin(ang) * 2200),
        dim: 'overworld',
        pickedAt: Date.now(),
      };
    }
    s.site = chosen;
    s.compromised = false;
    s.build = { dug: false, lined: false, pedestal: false, lit: false, eggPlaced: false, sealed: false };
    initHeadSlots(chosen);
    persist();
    T.record('skill.shrine.pickSite', true, Date.now() - t0, 'picked');
    log('shrine: secret site chosen');
    return chosen;
  }

  function findDeepslateItem() {
    for (const nm of DEEPSLATE_POOL) {
      const it = body.find(nm);
      if (it) return it.name;
    }
    return null;
  }

  async function placeDeepslate(pos) {
    const cur = body.at(pos)?.name || '';
    if (/deepslate/.test(cur)) return true;
    if (craft && !body.find('polished_deepslate') && has('cobbled_deepslate') >= 4) {
      await safeDo(() => craft('polished_deepslate', 1));
    }
    const nm = findDeepslateItem();
    if (!nm) return false;
    return !!(await safeDo(async () => { await body.placeAt(pos, nm); return true; }));
  }

  /* ---- the way in: one straight staircase, planned from the surface (the loaded chunks show the rock), closed step by step on the way out ---- */
  const LIQUID = /water|lava|bubble|kelp|seagrass/, LOOSE = /^(gravel|.*sand|.*concrete_powder)$/;
  const nameAt = (x, y, z) => body.at(new Vec3(x, y, z))?.name;
  function surfaceY(x, z) { /* top solid block, null over water or when not loaded */
    for (let y = 200; y > 30; y--) {
      const b = body.at(new Vec3(x, y, z)); if (!b) return null;
      if (LIQUID.test(b.name)) return null;
      if (b.boundingBox === 'block' && !/leaves|_log$|_wood$|bamboo|mushroom_block|_stem$/.test(b.name)) return y;
    }
    return null;
  }

  /* d blocks from the middle: d = 5 is the hall's wall, level to d = 6, then one up for each block out until it meets the surface */
  function planRoute(site, maxAir = 30) { /* a cave on the way: it fell in, so solid rock (0) comes first */
    let best = null;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const steps = []; let air = 0, bad = false, out = null;
      for (let d = 5; d < 200 && !bad; d++) {
        const x = site.x + dx * d, z = site.z + dz * d, y = site.y + Math.max(0, d - 6), top = surfaceY(x, z);
        if (top === null) { bad = true; break; }
        if (y > top) { if (y === top + 1 && [0, 1].every((k) => body.at(new Vec3(x, y + k, z))?.boundingBox === 'empty')) out = { x, y, z }; break; }
        for (let k = -1; k <= 3 && !bad; k++) for (const [ox, oz] of [[0, 0], [dz, dx], [-dz, -dx]]) { const n = nameAt(x + ox, y + k, z + oz); if (n === undefined || LIQUID.test(n)) { bad = true; break; } }
        if (LOOSE.test(nameAt(x, y + 3, z) || '')) bad = true;
        for (let k = -1; k <= 2; k++) if (y + k <= top && !body.solid(new Vec3(x, y + k, z))) air++;
        steps.push({ x, y, z, cells: [] });
      }
      if (bad || !out || air > maxAir) continue;
      if (!best || air + steps.length < best.cost) best = { cost: air + steps.length, dir: [dx, dz], out, steps: steps.reverse(), site: { x: site.x, y: site.y, z: site.z } };
    }
    return best;
  }

  /* The rolled site is only a neighbourhood: the nearest solid rock with a clean way in, seen from above. */
  async function settle(site) {
    const t0 = Date.now(), tried = [];
    for (let r = 0; r <= 4; r++) for (let ox = -r; ox <= r; ox++) for (let oz = -r; oz <= r; oz++) {
      if (Math.max(Math.abs(ox), Math.abs(oz)) !== r) continue;
      for (const y of [site.y, -24, -30, -36, -42]) {
        body.check(); const c = { x: site.x + ox * 9, y, z: site.z + oz * 9 }; tried.push(c);
        if (rockSafeInLoaded(c.x, c.y, c.z) === true) { const route = planRoute(c, 0); if (route) { T.record('skill.shrine.settle', true, Date.now() - t0, `${tried.length} looked at`); return { site: { ...site, ...c }, route }; } }
        if (tried.length % 6 === 0) await sleep(5);
      }
    }
    T.record('skill.shrine.settle', false, Date.now() - t0, `${tried.length} looked at`); return null;
  }

  async function stepTo(c, ms = 4000) {
    const t0 = Date.now(), mid = new Vec3(c.x + 0.5, c.y, c.z + 0.5), off = () => Math.hypot(mid.x - body.pos.x, mid.z - body.pos.z);
    let set = 0; const back = () => { set++; }; bot.on('forcedMove', back);
    try {
      while (Date.now() - t0 < ms) {
        body.check();
        /* the server put it back: it still sees a block there. Pushing on would count as cheating and end in a rejoin */
        if (set) { bot.setControlState('forward', false); bot.setControlState('jump', false); if (process.env.MC_HOST) log(`  shrine: put back at ${body.pos.toString()} on the way to ${c.x},${c.y},${c.z}: ${[-1, 0, 1, 2].map((k) => nameAt(c.x, c.y + k, c.z)).join('/')}`); await sleep(500); if (set > 1) return false; set = 0; await openCells(c, 1, false); }
        if (off() < 0.32 && Math.abs(body.pos.y - c.y) < 0.6) return true;
        await bot.look(Math.atan2(-(mid.x - body.pos.x), -(mid.z - body.pos.z)), 0, true);
        bot.setControlState('forward', off() >= 0.25); bot.setControlState('jump', c.y > body.pos.y + 0.3 && off() < 1.4);
        await sleep(50);
      }
    } finally { bot.setControlState('forward', false); bot.setControlState('jump', false); bot.removeListener('forcedMove', back); }
    return off() < 0.5 && Math.abs(body.pos.y - c.y) < 0.8;
  }

  async function openCells(st, high, record) {
    for (let k = high; k >= 0; k--) for (let n = 0; n < 4; n++) {
      const p = new Vec3(st.x, st.y + k, st.z), blk = body.at(p); if (!blk || blk.boundingBox !== 'block' || blk.name === 'dragon_egg') break;
      if (record && !st.cells.some((c) => c.k === k)) { st.cells.push({ k, name: blk.name }); }
      try { await body.dig(blk, { overDrop: true }); } catch (e) { body.check(); openCells.why = `${blk.name} +${k}: ${e.message}`; } await sleep(80);
    }
  }

  /* the server refuses digs while it lags and the block is back a moment later: open the cells again and take the step again */
  async function climb(st, dig = true, prev = null) { for (let k = 0; k < 5; k++) { if (await stepTo(st)) return true; if (k < 4) { await sleep(400 * k); if (prev && body.pos.y > prev.y + 0.6) { await openCells(prev, 2, false); await stepTo(prev, 1500); } if (dig) await openCells(st, 2, false); } } return false; }

  async function goDown(route) {
    const t0 = Date.now(); if (Math.hypot(body.pos.x - route.out.x, body.pos.z - route.out.z) > 1.2) await safeDo(() => body.goto(new goals.GoalNear(route.out.x, route.out.y, route.out.z, 0), 60000));
    let n = 0;
    for (const st of route.steps) {
      body.check(); await openCells(st, 2, true); persist();
      const floor = new Vec3(st.x, st.y - 1, st.z); if (!body.solid(floor)) await safeDo(() => body.rawPlace(floor));
      if (!(await climb(st, true, n > 0 ? route.steps[n - 1] : null))) { T.record('skill.shrine.goDown', false, Date.now() - t0, `step ${n} of ${route.steps.length}`); log(`shrine: stairs stopped at step ${n} of ${route.steps.length}: feet ${(body.pos.y - st.y).toFixed(1)} over the step, ${Math.hypot(body.pos.x - st.x - 0.5, body.pos.z - st.z - 0.5).toFixed(1)} off, column ${[-1, 0, 1, 2, 3].map((k) => nameAt(st.x, st.y + k, st.z)).join('/')}, last dig: ${openCells.why || 'ok'}`); return false; }
      n++;
    }
    T.record('skill.shrine.goDown', true, Date.now() - t0, `${n} steps`); return true;
  }

  /* A block into a cell without walking: placeAt steps clear of the cell with the pathfinder, and that one dug the floor of the stairs away. */
  async function fillCell(p, name) {
    if (body.solid(p)) return true;
    const want = [name, /grass_block|podzol|mycelium|dirt/.test(name || '') ? 'dirt' : null].find((n) => n && body.find(n));
    if (want) for (const [x, y, z] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const ref = body.at(p.offset(x, y, z)); if (ref?.boundingBox !== 'block') continue;
      try { await bot.equip(body.find(want), 'hand'); await withTimeout(bot.placeBlock(ref, new Vec3(-x, -y, -z)), 1500, 'placing'); } catch (_) { body.check(); }
      if (body.solid(p)) return true;
    }
    await safeDo(() => body.rawPlace(p)); return body.solid(p);
  }
  const fillStep = async (st) => { let left = 0; const f = new Vec3(st.x, st.y - 1, st.z); if (!body.solid(f) && !(await fillCell(f, 'dirt'))) left++; for (const c of [...st.cells].sort((a, b) => a.k - b.k)) if (!(await fillCell(new Vec3(st.x, st.y + c.k, st.z), c.name))) left++; return left; };

  /* to the far side of the cell it stands in, away from the step below */
  async function lean(on, from) {
    const dx = Math.sign(on.x - from.x), dz = Math.sign(on.z - from.z), goal = () => (body.pos.x - on.x - 0.5) * dx + (body.pos.z - on.z - 0.5) * dz;
    try { bot.setControlState('sneak', true); await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState('forward', true); for (let k = 0; k < 16 && goal() < 0.12; k++) await sleep(50); } finally { bot.setControlState('forward', false); bot.setControlState('sneak', false); }
    await sleep(100);
  }

  /* From where it stands on the stairs (or the hall) up and out: one step up, then the step below is filled again. */
  async function goUp(route) {
    const t0 = Date.now(), S = route.steps; let at = S.length - 1, open = 0;
    let near = 1.5; for (let i = 0; i < S.length; i++) { const d = Math.hypot(body.pos.x - S[i].x - 0.5, body.pos.z - S[i].z - 0.5); if (d < near && Math.abs(body.pos.y - S[i].y) < 1.6) { at = i; near = d; } }
    if (at === S.length - 1) { await openCells(S[at], 1, false); if (!(await stepTo(S[at], 1500))) await safeDo(() => body.goto(new goals.GoalBlock(S[at].x, S[at].y, S[at].z), 20000)); }
    for (let i = at; i >= 0; i--) {
      body.check(); const next = i > 0 ? S[i - 1] : route.out; if (i > 0) await openCells(next, 2, false);
      const floor = new Vec3(next.x, next.y - 1, next.z); if (!body.solid(floor)) await fillCell(floor, 'dirt');
      if (!(await climb(next, i > 0))) {
        log(`shrine: stairs up stopped ${i} steps from the top: feet ${(body.pos.y - next.y).toFixed(1)} over the step, column ${[-1, 0, 1, 2].map((k) => nameAt(next.x, next.y + k, next.z)).join('/')}`);
        await safeDo(() => body.goto(new goals.GoalNear(route.out.x, route.out.y, route.out.z, 1), 40000)); /* out by any way, then the rest is closed from above, lowest first */
        if (body.pos.y < route.out.y - 1.2) { T.record('skill.shrine.goUp', false, Date.now() - t0, `stuck at step ${i}`); return false; }
        let left = 0; for (let k = i; k >= 0; k--) left += await fillStep(S[k]);
        T.record('skill.shrine.goUp', !left, Date.now() - t0, `closed from above, ${left} left open`); return !left;
      }
      let left = 1; /* the cells at body height take no block while the body reaches into them: back to the middle, or half a step away from them */
      for (let k = 0; k < 4 && left; k++) {
        if (k) { await sleep(200); await stepTo(next, 1200); }
        await safeDo(() => body.centre(900)); if (k > 1) await lean(next, S[i]);
        left = await fillStep(S[i]); if (left && process.env.MC_HOST) log(`  shrine: ${left} cells open below, try ${k + 1}: at ${(body.pos.x - next.x).toFixed(2)},${(body.pos.y - next.y).toFixed(2)},${(body.pos.z - next.z).toFixed(2)}, ${body.placeErr}`);
      }
      open += left;
    }
    T.record('skill.shrine.goUp', !open, Date.now() - t0, `${at + 1} steps, ${open} left open`); if (open) log(`shrine: ${open} cells of the stairs left open`); return true;
  }

  async function build(opts = {}) {
    const t0 = Date.now(), s = state();
    let site = opts.site || s.site || pickSite(opts);
    s.site = site;
    let bState = (s.build ||= { dug: false, lined: false, pedestal: false, lit: false, eggPlaced: false, sealed: false });
    let slots = initHeadSlots(site);
    let cx = site.x, cy = site.y, cz = site.z;

    /* Far away: walk to it on the surface, look at the rock from there, then down the stairs. */
    if (!opts.skipTravel && (Math.hypot(body.pos.x - cx, body.pos.z - cz) > 12 || Math.abs(body.pos.y - cy) > 12)) {
      let route = s.tunnel?.site?.x === cx && s.tunnel.site.z === cz && s.tunnel.site.y === cy ? s.tunnel : null;
      for (let k = 0; k < 4 && Math.hypot(body.pos.x - cx, body.pos.z - cz) > 40; k++) await safeDo(() => body.goto(new goals.GoalNearXZ(cx, cz, 32), 90000));
      if (Math.hypot(body.pos.x - cx, body.pos.z - cz) > 70) { T.record('skill.shrine.build', false, Date.now() - t0, 'did not get there'); return { ok: false, reason: 'not_there' }; }
      if (!route) {
        const found = bState.dug ? { site, route: planRoute(site) } : await settle(site);
        if (!found?.route) {
          if (bState.dug) { T.record('skill.shrine.build', false, Date.now() - t0, 'no way in'); return { ok: false, reason: 'no_way_in' }; }
          log('shrine: no solid rock here, picking another'); const next = pickSite({ ...opts, avoid: [...(opts.avoid || []), site] });
          T.record('skill.shrine.build', false, Date.now() - t0, 'bad rock repicked'); return { ok: false, reason: 'bad_rock', nextSite: next };
        }
        site = found.site; s.site = site; route = s.tunnel = found.route; cx = site.x; cy = site.y; cz = site.z; slots = initHeadSlots(site); bState.sealed = false; persist();
      }
      if (!(await goDown(route))) { const up = await safeDo(() => goUp(route)); if (up) { s.tunnel = null; persist(); } return { ok: false, reason: 'stairs' }; }
    }

    const centerPos = new Vec3(cx, cy, cz);
    if (centerPos.distanceTo(body.pos) > 12) await safeDo(() => body.near(centerPos, 4, 60000));

    /* 1. Dig 9x9x6 interior: dx in [-4..4], dz in [-4..4], dy in [0..5] */
    if (!bState.dug) {
      for (let dy = 5; dy >= 0; dy--) {
        for (let dx = -4; dx <= 4; dx++) {
          for (let dz = -4; dz <= 4; dz++) {
            body.check();
            const p = new Vec3(cx + dx, cy + dy, cz + dz);
            const blk = body.at(p);
            if (blk && blk.boundingBox === 'block' && blk.diggable && blk.name !== 'dragon_egg') {
              await safeDo(() => body.dig(blk, { overDrop: true }));
            }
          }
        }
      }
      bState.dug = true; persist();
    }

    /* 2. Line floor (cy - 1) and perimeter walls (dx=+-5 or dz=+-5, dy=0..5) with deepslate; only mark lined when all done */
    if (!bState.lined) {
      let allLined = true;
      for (let dx = -4; dx <= 4; dx++) {
        for (let dz = -4; dz <= 4; dz++) {
          body.check();
          const fp = new Vec3(cx + dx, cy - 1, cz + dz);
          if (!/deepslate/.test(body.at(fp)?.name || '')) {
            if (!findDeepslateItem() || !(await placeDeepslate(fp))) allLined = false;
          }
        }
      }
      for (let dy = 0; dy <= 5; dy++) {
        for (let d = -4; d <= 4; d++) {
          for (const wp of [new Vec3(cx - 5, cy + dy, cz + d), new Vec3(cx + 5, cy + dy, cz + d), new Vec3(cx + d, cy + dy, cz - 5), new Vec3(cx + d, cy + dy, cz + 5)]) {
            body.check();
            if (!/deepslate/.test(body.at(wp)?.name || '')) {
              if (!findDeepslateItem() || !(await placeDeepslate(wp))) allLined = false;
            }
          }
        }
      }
      if (allLined) bState.lined = true;
      persist();
    }

    /* 3. Stepped pedestal in the middle: 3x3 at cy, 1x1 at cy + 1 */
    if (!bState.pedestal) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          body.check();
          const p = new Vec3(cx + dx, cy, cz + dz);
          if (!body.solid(p)) {
            if (!(await placeDeepslate(p))) await safeDo(() => body.rawPlace(p));
          }
        }
      }
      const topPed = new Vec3(cx, cy + 1, cz);
      if (!body.solid(topPed)) {
        if (!(await placeDeepslate(topPed))) await safeDo(() => body.rawPlace(topPed));
      }
      bState.pedestal = body.solid(topPed); persist();
    }

    /* 4. Light from inside so no mob spawns; only mark lit when all 4 torches are placed */
    if (!bState.lit) {
      let allLit = true;
      for (const [tx, tz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) {
        const tp = new Vec3(cx + tx, cy, cz + tz);
        if (!/torch/.test(body.at(tp)?.name || '')) {
          if (body.find('torch')) await safeDo(() => body.placeAt(tp, 'torch'));
          if (!/torch/.test(body.at(tp)?.name || '')) allLit = false;
        }
      }
      if (allLit) bState.lit = true;
      persist();
    }

    /* 5. Place dragon egg on top of pedestal (cx, cy + 2, cz) */
    const eggPos = new Vec3(cx, cy + 2, cz);
    if (body.at(eggPos)?.name === 'dragon_egg') {
      bState.eggPlaced = true; s.eggMissing = false; s.stolenAt = null; s.spottedEggPos = null; s.evidence = []; s.thief = null; persist();
    } else if (has('dragon_egg') > 0) {
      await safeDo(() => body.placeAt(eggPos, 'dragon_egg'));
      if (body.at(eggPos)?.name === 'dragon_egg') {
        bState.eggPlaced = true; s.eggMissing = false; s.stolenAt = null; s.spottedEggPos = null; s.evidence = []; s.thief = null; persist();
      }
    }

    /* 6. Fill any free dragon_head slots in the ring facing the egg */
    for (const slot of slots) {
      if (slot.filled) {
        if (body.at(new Vec3(slot.x, slot.y, slot.z))?.name === 'dragon_head') continue;
      }
      if (has('dragon_head') <= 0) break;
      const plinth = new Vec3(slot.x, slot.plinthY, slot.z);
      if (!body.solid(plinth)) {
        if (!(await placeDeepslate(plinth))) await safeDo(() => body.rawPlace(plinth));
      }
      const headPos = new Vec3(slot.x, slot.y, slot.z);
      await safeDo(async () => {
        await body.near(headPos, 3, 15000);
        await bot.lookAt(new Vec3(cx + 0.5, slot.y + 0.5, cz + 0.5), true);
        await body.placeAt(headPos, 'dragon_head');
      });
      if (/dragon_head/.test(body.at(headPos)?.name || '')) {
        slot.filled = true; persist();
      }
    }

    /* 7. Up the stairs and close them */
    if (s.tunnel) { bState.sealed = !!(await safeDo(() => goUp(s.tunnel))); if (bState.sealed) s.tunnel = null; persist(); }

    const ok = !!(bState.dug && bState.pedestal);
    T.record('skill.shrine.build', ok, Date.now() - t0, `${bState.eggPlaced ? 'egg' : 'no-egg'},heads=${slots.filter((x) => x.filled).length}/8`);
    return { ok, eggPlaced: body.at(eggPos)?.name === 'dragon_egg', headsFilled: slots.filter((x) => x.filled).length, freeHeadSlots: freeHeadSlots().length };
  }

  /* ---- PART 3: watch(), accuse(), hunt() ---- */
  function outsiderNear(dist = 100, refPos = null) {
    const p0 = refPos || body.pos;
    return Object.values(bot.entities || {}).find((e) => body.outsiderPlayer(e) && e.position.distanceTo(p0) < dist) || null;
  }

  function irregularApproachPoint(site) {
    const s = state();
    const angles = [0.4, 1.9, 3.5, 5.1, 1.1, 4.3];
    const idx = ((s.lastApproachIdx ?? -1) + 1) % angles.length;
    s.lastApproachIdx = idx; persist();
    const a = angles[idx], r = 40 + (idx % 3) * 12;
    return new Vec3(Math.round(site.x + Math.cos(a) * r), site.y, Math.round(site.z + Math.sin(a) * r));
  }

  function hallBreached(site) {
    const breaches = [];
    for (let dy = 0; dy <= 5; dy++) {
      for (let d = -4; d <= 4; d++) {
        for (const p of [new Vec3(site.x - 5, site.y + dy, site.z + d), new Vec3(site.x + 5, site.y + dy, site.z + d), new Vec3(site.x + d, site.y + dy, site.z - 5), new Vec3(site.x + d, site.y + dy, site.z + 5)]) {
          const b = body.at(p);
          if (b && b.boundingBox !== 'block') breaches.push({ x: p.x, y: p.y, z: p.z });
        }
      }
    }
    return breaches;
  }

  async function watch(opts = {}) {
    const t0 = Date.now(), s = state();
    recordSightings();
    if (!s.site) {
      T.record('skill.shrine.watch', false, Date.now() - t0, 'no site');
      return { ok: false, reason: 'no_site' };
    }
    if (!opts.ignoreSchedule && s.nextWatchAt && Date.now() < s.nextWatchAt) {
      return { ok: true, skipped: 'schedule' };
    }
    if (!opts.ignoreOutsider && outsiderNear(100)) {
      T.record('skill.shrine.watch', true, Date.now() - t0, 'outsider within 100');
      return { ok: true, skipped: 'outsider_near' };
    }
    if (sw?.claim && !opts.ignoreClaim) {
      const claimed = sw.claim('shrine:watch', bot.username, 90000);
      if (!claimed) return { ok: true, skipped: 'other_bot_turn' };
    }
    try {
      const site = s.site;
      const eggPos = new Vec3(site.x, site.y + 2, site.z);
      /* The loaded chunks show the hall from above: nobody has to open it to look, and no way in betrays it. */
      if (!body.at(eggPos) && opts.travel) { const wp = irregularApproachPoint(site); for (let k = 0; k < 3 && !body.at(eggPos); k++) await safeDo(() => body.goto(new goals.GoalNearXZ(wp.x, wp.z, 8), 120000)); }
      if (!body.at(eggPos)) {
        T.record('skill.shrine.watch', true, Date.now() - t0, 'unloaded');
        return { ok: true, loaded: false };
      }
      const eggOk = body.at(eggPos)?.name === 'dragon_egg';
      const breaches = opts.checkWalls ? hallBreached(site) : [];
      const breached = breaches.length > 0;
      if (!eggOk) {
        s.eggMissing = true;
        if (s.build?.eggPlaced) s.stolenAt ||= Date.now();
      } else {
        s.eggMissing = false;
        s.stolenAt = null;
        s.spottedEggPos = null;
        s.evidence = [];
        s.thief = null;
      }
      if (breached) {
        s.compromised = true;
        s.breaches = breaches.slice(0, 16);
      }
      s.nextWatchAt = Date.now() + (180000 + Math.floor(Math.random() * 360000));
      persist();
      T.record('skill.shrine.watch', eggOk && !breached, Date.now() - t0, `egg=${eggOk},breach=${breaches.length}`);
      return { ok: eggOk && !breached, loaded: true, eggOk, breached, breaches: breaches.length };
    } finally {
      try { sw?.release?.('shrine:watch', bot.username); } catch (_) {}
    }
  }

  const STRONG_KINDS = new Set(['collect_egg', 'holding_egg', 'in_hall', 'egg_block_near']);

  function accuse(opts = {}) {
    const t0 = Date.now(), s = state();
    if (!s.stolenAt && !opts.ignoreStolen) {
      T.record('skill.shrine.accuse', false, Date.now() - t0, 'not stolen');
      return { thief: null, reason: 'not_stolen', ranked: [] };
    }
    recordSightings();
    const cutoff = opts.since ?? (s.stolenAt ? s.stolenAt - 60000 : Date.now() - 1800000);
    const byPlayer = new Map();
    for (const ev of (s.evidence || [])) {
      if (ev.at < cutoff) continue;
      if (sw?.isSelfOrTeammate?.(ev.player)) continue;
      let cur = byPlayer.get(ev.player);
      if (!cur) byPlayer.set(ev.player, cur = { player: ev.player, byKind: new Map(), at: 0 });
      const prevW = cur.byKind.get(ev.kind) || 0;
      if ((ev.weight || 0) > prevW) cur.byKind.set(ev.kind, ev.weight || 0);
      if (ev.at > cur.at) cur.at = ev.at;
    }
    const ranked = [...byPlayer.values()].map((cur) => {
      let score = 0, hasStrong = false;
      for (const [k, w] of cur.byKind.entries()) { score += w; if (STRONG_KINDS.has(k)) hasStrong = true; }
      return { player: cur.player, score, hasStrong, kinds: [...cur.byKind.keys()], at: cur.at };
    }).filter((x) => x.hasStrong && x.score >= 60).sort((a, b) => b.score - a.score || b.at - a.at);
    const thief = ranked[0]?.player || null;
    if (thief) {
      const curRep = sw?.reputation?.(thief)?.score ?? 0;
      const delta = Math.min(-50, -100 - curRep);
      body.notePlayerRep(thief, delta, 'stole_dragon_egg');
      s.thief = thief;
      s.accused ||= {};
      s.accused[thief] = { at: Date.now(), score: ranked[0].score, kinds: ranked[0].kinds };
      persist();
    }
    T.record('skill.shrine.accuse', !!thief, Date.now() - t0, thief || 'none');
    return { thief, ranked: ranked.map((r) => ({ player: r.player, score: r.score, kinds: r.kinds })) };
  }

  function isFit(opts = {}) {
    const minArmor = opts.minArmor ?? 4;
    const arm = body.armor().filter((a) => /^(iron|diamond|netherite)_/.test(a)).length;
    return arm >= minArmor && !!body.best('sword') && has('shield') > 0 && has('bow') > 0 && body.foodCount() >= (opts.minFood ?? 16) && bot.health >= (opts.minHealth ?? 18);
  }

  async function fireBowAt(target) {
    if (shoot) return shoot(target);
    const bow = body.find('bow');
    if (!bow || has('arrow') <= 0) return 0;
    const a0 = has('arrow');
    await safeDo(() => body.equip(bow, 'hand'));
    const aim = async () => {
      const p = target.position ? target.position.offset(0, (target.height || 1.8) * 0.5, 0) : target;
      const d = p.minus(body.pos.offset(0, 1.62, 0));
      const dist = Math.hypot(d.x, d.z);
      const pitch = Math.atan2(d.y + 0.025 * dist * dist / 9, dist);
      await bot.look(Math.atan2(-d.x, -d.z), pitch, true);
    };
    try {
      await aim(); bot.activateItem(); await body.wait(1100); await aim(); bot.deactivateItem(); await body.wait(250);
    } finally {
      try { bot.deactivateItem(); } catch (_) {}
      const w = body.weapon(); if (w) await safeDo(() => body.equip(w, 'hand'));
    }
    return Math.max(0, a0 - has('arrow'));
  }

  async function hunt(opts = {}) {
    const t0 = Date.now(), s = state();
    if (!s.stolenAt && !opts.ignoreStolen) {
      T.record('skill.shrine.hunt', false, Date.now() - t0, 'not stolen');
      return { ok: false, reason: 'not_stolen' };
    }
    const maxMs = opts.maxMs ?? 20 * 60000;
    const thief = opts.thief || s.thief || accuse(opts).thief;
    if (!thief) {
      T.record('skill.shrine.hunt', false, Date.now() - t0, 'no thief');
      return { ok: false, reason: 'no_thief' };
    }
    if (!opts.skipFitCheck && !isFit(opts)) {
      T.record('skill.shrine.hunt', false, Date.now() - t0, 'not fit');
      return { ok: false, reason: 'not_fit' };
    }

    /* Gather out of sight if gatherPos provided */
    if (opts.gatherPos) {
      const g = new Vec3(opts.gatherPos.x, opts.gatherPos.y, opts.gatherPos.z);
      if (g.distanceTo(body.pos) > 4) await safeDo(() => body.near(g, 2, 30000));
    }

    const targets = [];
    const seen = s.playerSightings?.[thief];
    const login = s.loginSpots?.[thief];
    const base = s.playerBases?.[thief];
    if (seen) targets.push(seen);
    if (login) targets.push(login);
    if (base) targets.push(base);
    if (s.spottedEggPos) targets.push(s.spottedEggPos);

    let tgtIdx = 0, pass = 0, lastHit = 0, shieldUp = false;
    const setShield = (on) => {
      if (bot.inventory.slots[45]?.name !== 'shield' || on === shieldUp) return;
      shieldUp = on;
      try { if (on) bot.activateItem(true); else bot.deactivateItem(); } catch (_) {}
    };

    try {
      while (Date.now() - t0 < maxMs && !body.ended) {
        body.check();
        recordSightings();

        /* 1. Check if we already recovered the egg */
        if (has('dragon_egg') > 0) {
          setShield(false);
          if (s.compromised) {
            const old = s.site;
            pickSite({ avoid: old ? [old] : [] });
          }
          if (!opts.skipReturn && s.site) {
            const detour = opts.detour || new Vec3(s.site.x + 24, s.site.y, s.site.z + 24);
            if (detour.distanceTo(body.pos) > 10) await safeDo(() => body.near(detour, 4, 45000));
            await build({ skipTravel: false });
          }
          const curRep = sw?.reputation?.(thief)?.score ?? 0;
          if (curRep < 0) body.notePlayerRep(thief, -curRep, 'egg_recovered');
          s.thief = null; s.eggMissing = false; s.stolenAt = null; s.spottedEggPos = null; s.evidence = []; persist();
          T.record('skill.shrine.hunt', true, Date.now() - t0, 'recovered');
          return { ok: true, recovered: true };
        }

        /* 2. Retreat under 8 health, eat, and return when healed */
        if (bot.health < 8) {
          setShield(false);
          const th = Object.values(bot.entities || {}).find((e) => body.outsiderPlayer(e) && normName(body.playerLabel(e)) === normName(thief));
          if (th) {
            const away = body.pos.minus(th.position);
            const len = Math.hypot(away.x, away.z) || 1;
            const fleeTo = body.pos.offset((away.x / len) * 16, 0, (away.z / len) * 16);
            await safeDo(() => body.near(fleeTo, 3, 8000));
          }
          for (let k = 0; k < 6 && bot.health < 14 && Date.now() - t0 < maxMs; k++) {
            await safeDo(() => body.eat());
            await body.wait(1000);
          }
          continue;
        }

        /* 3. Pick up dropped dragon_egg or dig placed dragon_egg with torch trick */
        const drop = Object.values(bot.entities || {}).find((e) => e?.name === 'item' && droppedEggItem(e));
        if (drop) {
          setShield(false);
          await safeDo(() => body.collect(12, 6000, { want: (n) => n === 'dragon_egg', points: [drop.position] }));
          if (has('dragon_egg') > 0) continue;
        }
        const placedEgg = body.blocks(['dragon_egg'], 32, 4).find((q) => !s.site || Math.hypot(q.x - s.site.x, q.z - s.site.z) > 8);
        if (placedEgg) {
          setShield(false);
          await safeDo(() => takeEgg({ radius: 32 }));
          if (has('dragon_egg') > 0) continue;
        }

        /* 4. Engage thief if visible */
        const th = Object.values(bot.entities || {}).find((e) => body.outsiderPlayer(e) && normName(body.playerLabel(e)) === normName(thief));
        if (th) {
          const d = th.position.distanceTo(body.pos);
          if (d > 8 && has('bow') > 0 && has('arrow') > 0 && d < 32) {
            setShield(false);
            await safeDo(() => fireBowAt(th));
            continue;
          }
          if (d > 3.2) {
            const sh = body.find('shield');
            if (sh && bot.inventory.slots[45]?.name !== 'shield') await safeDo(() => body.equip(sh, 'off-hand'));
            setShield(true);
            await safeDo(() => body.near(th.position, 2.2, 3500));
            continue;
          }
          setShield(false);
          const swd = body.best('sword') || body.weapon();
          if (swd && bot.heldItem?.name !== swd.name) await safeDo(() => body.equip(swd, 'hand'));
          if (Date.now() - lastHit >= 620) {
            await bot.lookAt(th.position.offset(0, 1.3, 0), true);
            bot.attack(th);
            lastHit = Date.now();
          }
          await body.wait(120);
          continue;
        }

        /* 5. No thief in sight: check last-known places twice, then go home with reason 'no_trace' */
        setShield(false);
        if (tgtIdx < targets.length) {
          const wp = targets[tgtIdx++];
          await safeDo(() => body.near(new Vec3(wp.x, wp.y, wp.z), 4, 25000));
        } else if (pass < 1 && targets.length > 0) {
          pass++;
          tgtIdx = 0;
        } else {
          T.record('skill.shrine.hunt', false, Date.now() - t0, 'no_trace');
          return { ok: false, reason: 'no_trace' };
        }
      }
    } finally {
      setShield(false);
    }

    T.record('skill.shrine.hunt', false, Date.now() - t0, 'timeout');
    return { ok: false, reason: 'timeout' };
  }

  /* ---- PART 4: the way there and back; the place itself is never logged or said ---- */
  let trip = false;
  /* No chat on such a trip or near the hall: "was stuck 3 min at x y z" went to everybody. */
  const secret = () => { const s = state(); return trip || !!(s.site && body.pos && Math.hypot(body.pos.x - s.site.x, body.pos.z - s.site.z) < 500); };
  const farOff = (p) => Math.hypot(body.pos.x - p.x, body.pos.z - p.z);
  async function travel(p, near = 60) {
    for (let k = 0, still = 0; k < 6 && still < 2 && farOff(p) > near; k++) {
      const a = farOff(p); if (goTo) await safeDo(() => goTo(p.x, undefined, p.z)); else await safeDo(() => body.goto(new goals.GoalNearXZ(p.x, p.z, near / 2), 90000));
      still = a - farOff(p) < 25 ? still + 1 : 0;
    }
    return farOff(p) <= near;
  }
  /* The egg and the heads in the pack: to the hall (a new place while there is none), dig, set, close, away. */
  async function raise(opts = {}) {
    const t0 = Date.now(), s = state(); trip = true;
    try {
      let r = { ok: false, reason: 'no tries' };
      for (let k = 0; k < (opts.tries ?? 6); k++) {
        body.check(); const site = s.site || pickSite(opts);
        if (!(await travel(site))) {
          s.wayFails = (s.wayFails || 0) + 1; persist();
          if (!s.build?.dug && s.wayFails >= 2) { s.wayFails = 0; const c = body.pos, far = Math.hypot(c.x - (opts.farm || FARM_DEFAULT).x, c.z - (opts.farm || FARM_DEFAULT).z) > (opts.minDist ?? 1500) * 0.8; pickSite({ ...opts, near: far ? { x: c.x, z: c.z } : null, avoid: [site] }); continue; }
          r = { ok: false, reason: 'did not get there' }; break;
        }
        s.wayFails = 0; r = await build(opts);
        if (r.ok && (r.eggPlaced || has('dragon_egg') === 0)) break;
        if (r.reason === 'bad_rock') pickSite({ ...opts, near: { x: body.pos.x, z: body.pos.z }, avoid: [site] });
      }
      T.record('skill.shrine.raise', !!r.eggPlaced, Date.now() - t0, r.reason || `${r.headsFilled} heads`); s.nextVisitAt = Date.now() + 5400000 + Math.random() * 5400000; persist();
      return r;
    } finally { trip = false; }
  }
  async function visit() {
    const t0 = Date.now(), s = state(); if (!s.site) return { ok: false, reason: 'no_site' }; trip = true;
    try {
      const wp = irregularApproachPoint(s.site), there = await travel(wp, 30); s.nextVisitAt = Date.now() + (there ? 5400000 + Math.random() * 5400000 : 1800000); persist();
      const r = await watch({ ignoreSchedule: true, travel: true, checkWalls: true });
      T.record('skill.shrine.visit', !!r.loaded, Date.now() - t0, r.loaded ? (r.eggOk ? 'egg there' : 'egg gone') : r.skipped || 'not seen'); return r;
    } finally { trip = false; }
  }
  const due = () => { const s = state(); return !!(s.site && s.build?.eggPlaced && !s.stolenAt && Date.now() > (s.nextVisitAt || 0)); };
  /* Who has it, and is there anywhere to look? One hunt at a time per bot, 10 min apart. */
  const wanted = () => { const s = state(); if (!s.stolenAt || Date.now() < (mem.huntAgainAt || 0)) return null; const who = s.thief || accuse().thief; return who && (s.playerSightings?.[who] || s.spottedEggPos) ? who : null; };
  async function chase() {
    const s = state(), who = wanted(); if (!who) return { ok: false, reason: 'no_thief' }; mem.huntAgainAt = Date.now() + 600000; save();
    const p = [s.spottedEggPos, s.playerSightings?.[who]].filter((q) => q && q.dim === body.dim).sort((a, b) => b.at - a.at)[0];
    if (!p) return { ok: false, reason: 'other_world' };
    if (!(await travel(p, 24))) return { ok: false, reason: 'did not get there' };
    return hunt({ thief: who, skipReturn: true });
  }
  let lookAt = 0; bot.on('physicsTick', () => { const n = Date.now(); if (n < lookAt || !state().build?.eggPlaced) return; lookAt = n + 4000; try { if (outsiderNear(80)) recordSightings(); } catch (_) {} });

  return {
    raise, visit, chase, due, wanted, secret,
    state, initHeadSlots, freeHeadSlots, attachWatchers, recordSightings,
    takeEgg, pickSite, planRoute, goDown, goUp, settle, build, watch, accuse, hunt, isFit,
  };
};
