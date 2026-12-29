// Connection, movement, digging, placing and survival reflexes for one Minecraft session.
// The connection workarounds come from KittyVoyager (see 2026-11-21-1228amcst-mcconnectiondocs).
const mineflayer = require('mineflayer');
const { findIds } = require('./fastscan');
const fastblock = require('./fastblock');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const T = require(require('path').join(__dirname, '../../agent/telemetry'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} took over ${Math.round(ms / 1000)}s`)), ms); })]).finally(() => clearTimeout(t)); };

const SERVER = { host: process.env.MC_HOST || 'localhost', port: Number(process.env.MC_PORT) || 25565, auth: 'offline', version: '26.1.2' }; // the proxy translates to 26.3
const HOSTILE = /^(zombie|zombie_villager|husk|drowned|skeleton|stray|bogged|parched|spider|cave_spider|creeper|witch|slime|magma_cube|phantom|pillager|vindicator|evoker|ravager|vex|silverfish|endermite|breeze|blaze|wither_skeleton|hoglin|piglin_brute|zoglin|guardian)$/;
// A click on one of these uses it instead of placing against it, unless the bot crouches.
const USABLE = /chest|barrel|furnace|smoker|crafting_table|crafter|_door$|trapdoor|fence_gate|lever|button|anvil|_bed$|shulker|hopper|dispenser|dropper|enchanting|brewing|loom|grindstone|stonecutter|cartography|smithing|beacon|note_block|jukebox|composter|repeater|comparator/;
// Placing against a chest opened it, and with a window open no item reached the hand: at the blaze spawner, among the
// chests of earlier lives, every block of the healing cell was refused (lives #719 and before; tests/blaze_arena.js --live).
function placeCrouched(bot) {
  const place0 = bot.placeBlock, withOpts = bot._placeBlockWithOptions, place = (ref, face, quick) => (quick && withOpts ? withOpts(ref, face, { swingArm: 'right', forceLook: quick === 'blind' ? 'ignore' : true }) : place0(ref, face));
  bot.placeBlock = async (ref, face, quick = false) => { // quick: turn at once
    if (!USABLE.test(ref?.name || '')) return place(ref, face, quick);
    const was = bot.getControlState('sneak'), open = bot.currentWindow, t0 = Date.now(); let ok = false;
    bot.setControlState('sneak', true); if (!was) await sleep(110); // two ticks: the server has to know first
    try { const x = await place(ref, face, quick); ok = true; return x; } finally {
      if (!was) bot.setControlState('sneak', false);
      if (bot.currentWindow && bot.currentWindow !== open) { try { bot.closeWindow(bot.currentWindow); } catch (_) {} }
      T.record('body.placeCrouched', ok, Date.now() - t0, ref.name);
    }
  };
}
const NEUTRAL = /^(zombified_piglin|piglin|enderman|wolf|bee|iron_golem|polar_bear|llama|goat|dolphin)$/;
const ARCHERS = /^(skeleton|stray|bogged|parched|pillager|blaze|witch)$/;
const PERCHABLE = /^(zombie|husk|drowned|zombie_villager|zombified_piglin|piglin|piglin_brute|vindicator|hoglin|zoglin|silverfish|endermite)$/;
// What a ghast's fireball leaves standing comes first: netherrack bridges were shot from under it (lives #747 and #750).
const FILLER = ['cobblestone', 'cobbled_deepslate', 'blackstone', 'andesite', 'diorite', 'granite', 'tuff', 'stone', 'deepslate', 'basalt', 'end_stone', 'sandstone', 'red_sandstone', 'dirt', 'netherrack'];
const TIER = ['wooden', 'golden', 'stone', 'copper', 'iron', 'diamond', 'netherite'];
const tier = (n) => TIER.indexOf(n.split('_')[0]);
const DURABLE_TOOL = /_(pickaxe|axe|shovel|hoe|sword)$|^shears$/;
const JUNK = /^(?!dragon_egg$)(leaf_litter|dandelion|poppy|azure_bluet|.*_tulip|oxeye_daisy|cornflower|allium|pointed_dripstone|dripstone_block|calcite|clay_ball|rotten_flesh|spider_eye|poisonous_potato|raw_copper|copper_ingot|lapis_lazuli|redstone|.*_dye|moss_.*|bone|gunpowder|egg|.*_egg|kelp|ink_sac|glow_.*|short_grass|.*_slab|.*_stairs|soul_soil|nether_wart|quartz)$/;
const KEEP_MAX = { cobblestone: 128, cobbled_deepslate: 64, dirt: 64, netherrack: 128, granite: 0, diorite: 0, andesite: 0, tuff: 0, gravel: 32, sand: 32, flint: 16, soul_sand: 8 };
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
// The server's animated tab-list header, unread by anything here, was being parsed in 27% of the samples taken while the
// process stood still (27 Dec 01:00-02:21). Its bytes are dropped by packet number, before parsing.
const SKIP = ['playerlist_header'];
function skipPackets(bot) {
  const client = bot._client; if (!client?.on) return;
  let ids = null, n = 0, bytes = 0, since = Date.now();
  try {
    const map = require('minecraft-data')(SERVER.version).protocol.play.toClient.types.packet[1][0].type[1].mappings;
    ids = new Set(Object.entries(map).filter(([, name]) => SKIP.includes(name)).map(([id]) => parseInt(id, 16)));
  } catch (_) {}
  if (!ids?.size) return;
  client.on('state', (state) => {
    const d = client.deserializer; if (state !== 'play' || !d || d.__skips) return;
    d.__skips = true;
    const read = d._transform.bind(d);
    d._transform = (chunk, enc, cb) => {
      const id = chunk[0] < 128 ? chunk[0] : (chunk[0] & 127) | (chunk[1] << 7); // numbers here stay under 2 bytes
      if (!ids.has(id)) return read(chunk, enc, cb);
      n++; bytes += chunk.length;
      if (Date.now() - since > 300000) { T.record('net.skipped', true, 0, `${n} packets, ${Math.round(bytes / 1024)} KB in 5 min`); bot.emit('net_skipped', n, bytes); n = 0; bytes = 0; since = Date.now(); }
      cb();
    };
  });
}
// Every block a bot of this swarm places, shared by all bots in the process and kept across restarts: material
// gathering (dirt for walls, bridges) skimmed the dirt the farmers had just laid (rings, plugs, stairs) and undid it.
const PLACED_FILE = process.env.PLACED_FILE || require('path').join(__dirname, '../../memory/placed-blocks.json');
const PLACED = global.__placedBlocks || (global.__placedBlocks = (() => { const m = new Map(); try { for (const [k, v] of Object.entries(JSON.parse(require('fs').readFileSync(PLACED_FILE, 'utf8')))) if (Date.now() - v.t < 14 * 86400000) m.set(k, v); } catch (_) {} return m; })());
let placedSaveAt = 0;
function notePlaced(dim, p, name) {
  if (!p || !name) return;
  PLACED.set(`${dim}:${p.x},${p.y},${p.z}`, { n: name, t: Date.now() });
  if (PLACED.size > 30000) { const old = [...PLACED.entries()].sort((a, b) => a[1].t - b[1].t).slice(0, 5000); for (const [k] of old) PLACED.delete(k); }
  if (Date.now() - placedSaveAt > 60000) { placedSaveAt = Date.now(); try { require('fs').writeFileSync(PLACED_FILE, JSON.stringify(Object.fromEntries(PLACED))); } catch (_) {} }
}
// Rough combat numbers (normal difficulty): mob health, damage per second it deals, and whether it outruns a sprint.
const MOBSTAT = {
  zombie: [20, 2.5], husk: [20, 2.5], drowned: [20, 2.5], zombie_villager: [20, 2.5], skeleton: [20, 3.5], stray: [20, 3.5], bogged: [16, 3.5], parched: [20, 3.5],
  spider: [16, 2, true], cave_spider: [12, 2.5, true], creeper: [20, 6], witch: [26, 3], pillager: [24, 2.5], vindicator: [24, 8, true], slime: [16, 4], magma_cube: [16, 6], /* the big ones: one took it 20 to dead on a Nether bridge, judged as a small one */
  phantom: [20, 2, true], enderman: [40, 7, true], piglin: [16, 4], zombified_piglin: [20, 4, true], blaze: [20, 3], wither_skeleton: [20, 7], hoglin: [40, 6, true], piglin_brute: [50, 10], silverfish: [8, 1, true], endermite: [8, 2, true],
};
const ARMORPTS = { leather: [1, 3, 2, 1], golden: [2, 5, 3, 1], chainmail: [2, 5, 4, 1], copper: [2, 4, 3, 1], iron: [2, 6, 5, 2], diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0] };
const MELEE = /^(zombie|husk|drowned|zombie_villager|spider|cave_spider|silverfish|endermite|zombified_piglin|piglin|vindicator|hoglin|magma_cube|slime)$/; // knocked back by every hit
const WEAPONDPS = (n) => { if (!n) return 1.5; const m = n.match(/^(\w+?)_(sword|axe|pickaxe)$/); if (!m) return 1.5; const t = { wooden: 0, golden: 0, stone: 1, copper: 1, iron: 2, diamond: 3, netherite: 4 }[m[1]] ?? 0;
  return m[2] === 'sword' ? [4, 5, 6, 7, 8][t] / 0.64 : m[2] === 'pickaxe' ? [2, 3, 4, 5, 6][t] / 0.84 : [7, 9, 9, 9, 10][t] / 1.1; };

class Body {
  constructor(bot, log, mem) {
    Object.assign(this, { bot, log, mem });
    this.ended = false; this.deaths = 0; this.mark = 0; this.cancelled = null;
    this.fighting = false; this.lastFight = 0; this.bad = new Map(); this.hurtAt = 0;
    this.phase = ''; this.events = []; this.lastFall = null; this.lastDamageCause = ''; this.lastDamageAt = 0;
    this.lastDigAt = 0; this.lastKillAt = 0; this.playerGiftAt = 0; this.playerGiftBy = '';
    this.timers = {};
    // mineflayer sets bot.oxygenLevel from ANY entity's air_supply metadata (no entity-id check in entities.js), so a
    // bot read the air of the bots and mobs round it: read our own entity's air (metadata key 1) instead.
    // Brute moves and step-offs held forward 12 s and went 0.1 blocks in open air (QwenVoyager3, 50 tries at -101,72,196):
    // something else cleared the controls. While body.heldKeys is set, a clear puts the held keys back, and the first
    // foreign clearer of each hold is logged.
    // mineflayer injects its plugins (placeBlock, clearControlStates) on a timer after createBot, so these wrappers,
    // put on here in the constructor, were never installed: held keys were never re-pressed and no placement was
    // recorded. Install them once the plugins are in (now, if they already are).
    const wrapPlugins = () => {
      if (!bot || bot.__bodyWrapped) return; bot.__bodyWrapped = true;
      try { if (bot && typeof bot.clearControlStates === 'function') { const clr = bot.clearControlStates.bind(bot); bot.clearControlStates = (...a) => { const r = clr(...a); const h = this.heldKeys; if (h && Date.now() < h.until) { if (!h.logged) { h.logged = true; const st = (new Error().stack || '').split('\n').slice(2, 6).map((x) => x.trim().replace(/^at /, '')).join(' < '); try { this.log(`  held keys cleared by: ${st}`); } catch (_) {} } h.n = (h.n || 0) + 1; for (const k of h.keys) bot.setControlState(k, true); } return r; }; } } catch (_) {}
      try { if (bot && typeof bot.placeBlock === 'function') { const pb = bot.placeBlock.bind(bot); bot.placeBlock = async (ref, face, ...a) => { const name = bot.heldItem?.name, at = ref?.position && face ? ref.position.plus(face) : null; try { const r = await pb(ref, face, ...a); if (at) { notePlaced(this.dim, at, name); this.noteWork(at); } return r; } catch (e) { try { if (at && bot.blockAt(at)?.name === name) notePlaced(this.dim, at, name); } catch (_) {} throw e; } }; } } catch (_) {}
      try { if (bot && typeof bot.dig === 'function') { const dg = bot.dig.bind(bot); bot.dig = async (blk, ...a) => { if (blk) await this.spareToolFor(blk); return dg(blk, ...a); }; } } catch (_) {}
      T.record('body.pluginWrap', typeof bot.placeBlock === 'function' && typeof bot.clearControlStates === 'function', 0, '');
    };
    if (bot && typeof bot.placeBlock === 'function') wrapPlugins(); else if (bot?.once) bot.once('inject_allowed', () => setImmediate(wrapPlugins));
    try { if (bot && bot._client) Object.defineProperty(bot, 'oxygenLevel', { configurable: true, get() { const v = bot.entity?.metadata?.[1]; return typeof v === 'number' ? Math.round(v / 15) : 20; }, set() {} }); } catch (_) {}
  }

  // ---- control ----
  begin() { this.mark = this.deaths; this.cancelled = null; }
  recordEvent(msg) {
    const text = String(msg || '').trim().slice(0, 120);
    if (!text) return;
    const now = Date.now(), last = this.events[this.events.length - 1];
    if (last && last.raw === text && now - last.at < 3000) return;
    this.events.push({ at: now, raw: text, line: `${new Date(now).toISOString().slice(11, 19)} ${text}` });
    if (this.events.length > 14) this.events.shift();
  }
  check() {
    if (this.ended) throw new Error('disconnected from the server');
    if (this.deaths !== this.mark) throw new Error('you died and respawned');
    if (this.cancelled) throw new Error(`interrupted: ${this.cancelled}`);
  }
  // Dead, or respawned under 2 s ago: hold. A step begun a second before the respawn landed never saw its own inventory
  // again (dug 3 dirt, picked up 2, believed it had none, then stood still for minutes).
  async gate() { this.check(); const t0 = Date.now(); while (this.fighting || this.bot.health <= 0 || Date.now() - (this.bornAt || 0) < 2000) { if (Date.now() - t0 > 90000) { T.record('loop.guard:gate', false, Date.now() - t0, this.fighting ? 'fighting' : 'dead'); throw new Error(`held ${this.fighting ? 'by a reflex' : 'dead'} for 90 s`); } await sleep(100); this.check(); } }
  async wait(ms) { const t = Date.now() + ms; while (Date.now() < t) { await sleep(Math.min(200, ms)); this.check(); } }
  get pos() { return this.bot.entity.position; }
  get dim() { return String(this.bot.game.dimension).replace('minecraft:', ''); }

  // ---- inventory ----
  items() { const b = this.bot; return [...b.inventory.items(), ...[5, 6, 7, 8, 45].map((s) => b.inventory.slots[s]).filter(Boolean)]; }
  match(name) {
    if (name === 'log') return (n) => /_(log|stem)$/.test(n);
    if (name === 'planks') return (n) => /_planks$/.test(n);
    if (name === 'wool') return (n) => /_wool$/.test(n);
    if (name === 'bed') return (n) => /_bed$/.test(n);
    if (name === 'sapling') return (n) => /_sapling$|^mangrove_propagule$/.test(n);
    return (n) => n === name;
  }
  count(name) { const f = this.match(name); return this.items().filter((i) => f(i.name)).reduce((a, i) => a + i.count, 0); }
  find(name) { const f = this.match(name); return this.bot.inventory.items().find((i) => f(i.name)); }
  best(kind) { return this.bot.inventory.items().filter((i) => i.name.endsWith('_' + kind)).sort((a, b) => tier(b.name) - tier(a.name))[0]; }
  // Hit twice within 3 s without a swing of its own: whatever routine it is in, draw and strike the one that did it until it
  // is dead or out of reach. One enderman took it from 20 to 0 in 8 s, diamond sword in the pack, 8 pearls lost (life #752).
  async strikeBack(e) {
    const now = Date.now(), b = this.bot, w = (this.wounds ||= []); w.push(now); while (now - w[0] > 3000) w.shift();
    if (this.striking || (w.length < 2 && b.health > 9) || e.type === 'player' || /^(ghast|creeper|ender_dragon)$/.test(e.name || '') || this.role === 'farmer' && NEUTRAL.test(e.name || '') && b.health > 12) return;
    const near = () => b.entities[e.id] === e && e.isValid !== false && this.mobReachInfo(e).eyeSurfD <= 2.95, h0 = b.health; if (!near() || !this.weapon()) return;
    this.striking = true; const t0 = Date.now(), guard = /shield/.test(b.inventory.slots[45]?.name || ''); let hits = 0, mine = 0, away = 0, up = false;
    try {
      while (b.health > 0 && !this.ended && Date.now() - t0 < 15000 && away < 50) {
        if (this.swungAt && this.swungAt !== mine && Date.now() - this.swungAt < 900) break; // a fight has taken it over
        if (b.entities[e.id] !== e || e.isValid === false || e.position.distanceTo(this.pos) > 9) break;
        b.lookAt(e.position.offset(0, e.name === 'enderman' ? 0.2 : (e.height || 1.8) * 0.6, 0), true); /* the shield covers the side it faces; an enderman looked at stands still, out of reach */
        if (!near()) { away++; await sleep(60); continue; } away = 0; // knocked back: it comes again
        const s = this.weapon(); if (s && b.heldItem?.name !== s.name) { if (b.targetDigBlock) try { b.stopDigging(); } catch (_) {} await withTimeout(b.equip(s, 'hand'), 700, 'x').catch(() => {}); }
        if (guard && !up) { b.activateItem(true); up = true; }
        if (Date.now() - mine < 640) { await sleep(30); continue; }
        b.attack(e); mine = this.swungAt; hits++; this.lastWorkAt = mine;
      }
    } catch (_) {} finally { this.striking = false; if (up) try { b.deactivateItem(); } catch (_) {} }
    if (hits) { T.record('body.strikeBack', b.health > 0, Date.now() - t0, e.name || ''); this.log(`  struck back at ${e.name}: ${hits} blows, health ${Math.round(h0)}->${Math.round(b.health)}, ${b.entities[e.id] === e && e.isValid !== false ? `it is ${e.position.distanceTo(this.pos).toFixed(1)} off` : 'it is gone'}`); }
  }
  weapon() { return this.best('sword') || this.best('axe') || (/(iron|diamond|netherite)_pickaxe/.test(this.best('pickaxe')?.name || '') ? this.best('pickaxe') : null); }
  armor() { return [5, 6, 7, 8].map((s) => this.bot.inventory.slots[s]?.name).filter(Boolean); }
  foods() {
    const f = this.bot.registry.foodsByName;
    return this.bot.inventory.items().filter((i) => f[i.name] && !/rotten|spider_eye|poison|puffer|suspicious|chorus|golden|^chicken$/.test(i.name)).sort((a, b) => f[b.name].foodPoints - f[a.name].foodPoints);
  }
  foodCount() { return this.foods().reduce((a, i) => a + i.count, 0); }
  async equip(item, dest = 'hand') {
    if (!item) throw new Error('nothing to equip');
    if (dest === 'hand' && this.bot.heldItem?.name === item.name) return;
    await withTimeout(this.bot.equip(item, dest), 6000, `equipping ${item.name}`);
    await sleep(60);
    if (dest === 'hand' && this.bot.heldItem?.name !== item.name) { // a reflex may have swapped the hand meanwhile: let it finish, then try once more
      await this.gate(); await sleep(250);
      const again = this.items().find((i) => i.name === item.name);
      if (again && this.bot.heldItem?.name !== item.name) { try { await withTimeout(this.bot.equip(again, dest), 6000, `equipping ${item.name}`); } catch (_) {} await sleep(150); }
    }
    if (dest === 'hand' && this.bot.heldItem?.name !== item.name && !this.fighting && Date.now() - (this.lastFight || 0) > 2500) this.resync(`hand shows ${this.bot.heldItem?.name || 'nothing'}, not ${item.name}`);
  }
  resync(why) {
    const now = Date.now();
    this.desyncs = (this.desyncs || []).filter((t) => now - t < 120000); this.desyncs.push(now);
    if (this.desyncs.length >= 3) {
      if (this.dim === 'the_nether' || this.hostiles(24).length > 0 || this.bot.health < 12) {
        this.log(`inventory out of sync (${why}): in danger, syncing window instead of quitting`);
        this.syncWindow().catch(() => {});
        this.desyncs = [];
      } else { this.log(`inventory out of sync (${why}): rejoining`); this.bot.quit('resync'); }
    }
    throw new Error(`inventory out of sync (${why})`);
  }
  // Swim to the nearest dry land (looking up to 96 blocks away).
  async outOfWater(fromReflex = false, { walkInland = !fromReflex } = {}) {
    const b = this.bot, inWater = () => this.isWater(this.pos) || this.isWater(this.pos.offset(0, 1, 0)) || (!b.entity.onGround && this.isWater(this.pos.offset(0, -0.35, 0)) && !this.solid(this.pos.offset(0, -0.35, 0)));
    const wet = () => inWater() || !b.entity.onGround;
    if (!inWater()) return;
    if (!fromReflex && Date.now() - (this.waterStuckAt || 0) < 30000 && this.waterStuckSpot && this.pos.distanceTo(this.waterStuckSpot) < 3) return;
    const ground = ['grass_block', 'sand', 'dirt', 'stone', 'gravel', 'podzol', 'coarse_dirt', 'sandstone', 'mud', 'snow_block', 'cobblestone'];
    const lands = () => { const dry = (p) => ['air', 'cave_air', 'short_grass', 'snow'].includes(this.at(p)?.name); return this.blocks(ground, 48, 800).filter((p) => p.y >= this.pos.y - 2 && p.y < this.pos.y + 6 && dry(p.offset(0, 1, 0)) && dry(p.offset(0, 2, 0))).sort((x, y) => x.distanceTo(this.pos) - y.distanceTo(this.pos)); };
    const canShelfDig = (q) => {
      const blk = this.at(q);
      if (!blk || blk.boundingBox !== 'block') return true;
      if (this.isProtected(q) || /bedrock|obsidian|spawner|chest|portal/.test(blk.name)) return false;
      const tl = this.toolFor(blk);
      if (blk.harvestTools && !(tl && blk.harvestTools[tl.type])) return false;
      const dt = blk.digTime(tl?.type ?? null, false, false, false, [], b.entity.effects);
      return Number.isFinite(dt) && dt < 3500;
    };
    // By the way that connects first. The nearest dry top in a straight line was its own bridge one block too high to climb on:
    // it swam in under the planks, the air reflex pulled it out, and in again for 5 minutes (life #747).
    for (let k = 0; k < 3 && inWater() && !this.ended && b.health > 0 && (fromReflex || !this.fighting); k++) {
      const way = this.landRoute(null); if (!way || way.length > 40) break;
      const ok = await this.swimRoute(way, 3000 + way.length * 700, true); if (!fromReflex) this.check();
      T.record('body.outOfWater.route', ok, 0, `${way.length} cells`); if (ok) { b.clearControlStates(); this.log(`reached land at ${this.pos.floored()} by a swim of ${way.length}`); return; }
    }
    const t = Date.now(); let target = null, picked = 0, lastPos = this.pos.clone(), movedAt = t, altIdx = 0, carved = false;
    try {
      while (wet() && Date.now() - t < (fromReflex ? 20000 : 45000)) {
        if (this.ended || b.health <= 0) return;
        if (!fromReflex) this.check();
        if (!fromReflex && this.fighting) { await sleep(200); continue; } // the air reflex has the controls
        if (this.pos.distanceTo(lastPos) >= 1.2) { lastPos = this.pos.clone(); movedAt = Date.now(); }
        if (!carved && Date.now() - movedAt > 6000) {
          carved = true;
          const f = this.pos.floored();
          for (const [dx, dz] of SIDES) {
            const base = f.offset(dx, 0, dz), s1 = f.offset(dx, 1, dz), s2 = f.offset(dx, 2, dz);
            if (!this.solid(base) || this.lavaNear(s1) || this.lavaNear(s2) || this.isWater(s1) || this.isWater(s2)) continue;
            if (!canShelfDig(s1) || !canShelfDig(s2)) continue;
            for (const q of [s2, s1]) {
              const blk = this.at(q); if (!blk || blk.boundingBox !== 'block') continue;
              const tl = this.toolFor(blk); if (tl) try { await withTimeout(b.equip(tl, 'hand'), 1500, 'x'); } catch (_) {}
              try { await withTimeout(b.dig(blk, true), 12000, 'x'); } catch (_) {}
            }
            try { await b.lookAt(s1.offset(0.5, 0.5, 0.5), true); b.setControlState('forward', true); b.setControlState('jump', true); await sleep(700); } finally { b.clearControlStates(); }
            await sleep(200);
            if (!inWater()) break;
          }
          if (!inWater()) break;
        }
        if (Date.now() - movedAt > 6000 && Date.now() - picked > 4000) { const l = lands(); if (l.length) { target = l[++altIdx % Math.min(8, l.length)]; picked = Date.now(); } }
        if (Date.now() - movedAt > (fromReflex ? 10000 : 16000)) {
          this.log(`  out of water: no progress for ${fromReflex ? 10 : 16}s at ${this.pos.floored()}; stopping`);
          this.waterStuckAt = Date.now(); this.waterStuckSpot = this.pos.clone();
          break;
        }
        if (!target || Date.now() - picked > 20000) { const l = lands(); target = l[picked ? Math.floor(Math.random() * Math.min(5, l.length)) : 0] || null; picked = Date.now(); }
        const q = target ? target.offset(0.5, 1.5, 0.5) : this.pos.offset(20, 1, 0);
        const under = this.isWater(this.pos.offset(0, 1.62, 0));
        if (under && ((b.oxygenLevel ?? 20) < 15 || (this.at(this.pos.offset(0, 2.1, 0))?.boundingBox === 'block' && (b.oxygenLevel ?? 20) < 18))) { // air first: straight up
          await b.look(b.entity.yaw, Math.PI / 2, true);
          b.setControlState('forward', false); b.setControlState('sprint', false); b.setControlState('jump', true);
          const up = this.at(this.pos.offset(0, 2.1, 0));
          const soft = (n) => /^(dirt|grass_block|coarse_dirt|podzol|sand|red_sand|gravel|clay|mud|snow|snow_block|.*_leaves|short_grass|tall_grass|seagrass|kelp|lily_pad)$/.test(n || '');
          const digUp = async (blk, ms) => {
            const tl = this.toolFor(blk); if (tl) { try { await withTimeout(b.equip(tl, 'hand'), 1500, 'x'); } catch (_) {} }
            const grounded = this.solid(this.pos.floored().offset(0, -1, 0)); if (grounded) b.setControlState('jump', false);
            try { await withTimeout(b.dig(blk, true), ms, 'x'); } catch (_) {} finally { b.setControlState('jump', true); }
          };
          // Open water close by beats digging: a dig from inside water is 5x slower (25x off the ground), and four tries
          // at the dirt over its head drowned it with open water a few blocks off.
          let near = null;
          if (up?.boundingBox === 'block') { const f = this.pos.floored(); for (let r = 1; r <= 6 && !near; r++) for (let x = -r; x <= r && !near; x++) for (let z = -r; z <= r && !near; z++) for (let y = -1; y <= 2 && !near; y++) { const c = f.offset(x, y, z); if (this.isWater(c) && this.isAir(c.offset(0, 1, 0))) near = c; } }
          if (near) { this.log(`  out of water: ${up.name} overhead, air ${b.oxygenLevel}; swimming to open water at ${near}`); await b.lookAt(near.offset(0.5, 1, 0.5), true); b.setControlState('jump', true); b.setControlState('forward', true); await sleep(700); b.setControlState('forward', false); }
          else if (up?.boundingBox === 'block' && soft(up.name)) { this.log(`  out of water: soft ${up.name} overhead, air ${b.oxygenLevel}; digging up through it`); await digUp(up, 5000); }
          else if (up?.boundingBox === 'block') { // roofed (often by its own bridge): swim to open water, else dig through
            const f = this.pos.floored(); let open = null;
            for (let r = 1; r <= 8 && !open; r++) for (let x = -r; x <= r && !open; x++) for (let z = -r; z <= r && !open; z++) for (let y = -1; y <= 3; y++) { const c = f.offset(x, y, z); if (this.isWater(c) && this.isAir(c.offset(0, 1, 0))) { open = c; break; } }
            this.log(`  out of water: ${up.name} overhead, air ${b.oxygenLevel}; ${open ? 'swimming to open water at ' + open : 'digging it'}`);
            if (open) { await b.lookAt(open.offset(0.5, 1, 0.5), true); b.setControlState('forward', true); await sleep(600); b.setControlState('forward', false); }
            else await digUp(up, 6000);
          }
        } else {
          await b.lookAt(q, true);
          b.setControlState('forward', true); b.setControlState('sprint', !under); b.setControlState('jump', true);
        }
        await sleep(250);
      }
    } finally { b.clearControlStates(); }
    if (!inWater()) { this.waterStuckAt = 0; this.waterStuckSpot = null; this.log(`reached land at ${this.pos.floored()}`); if (target && walkInland) { try { await this.near(target.offset(0, 1, 0), 2, 15000); } catch (e) { this.check(); } } }
  }
  topAt(x, z) { // name of the highest block in a column, or null if not loaded
    for (let y = Math.min(140, Math.floor(this.pos.y) + 50); y > 40; y--) { const b = this.bot.blockAt(new Vec3(Math.floor(x), y, Math.floor(z))); if (!b) return null; if (b.name !== 'air') return b.name; }
    return null;
  }
  topY(x, z) { // height of the ground at a column (leaves and plants ignored), or null
    for (let y = Math.min(140, Math.floor(this.pos.y) + 20); y > 40; y--) { const b = this.bot.blockAt(new Vec3(Math.floor(x), y, Math.floor(z))); if (!b) return null; if (b.boundingBox === 'block' && !/leaves|log/.test(b.name)) return y; }
    return null;
  }
  async syncWindow() {
    const b = this.bot;
    try { if (b.currentWindow) b.closeWindow(b.currentWindow); } catch (_) {}
    await sleep(150);
    const sync = async () => { try { await withTimeout(b._syncWindow(b.inventory), 3000, 'sync'); } catch (_) {} };
    await sync();
    // Items a half-registered craft left on the cursor or in the 2x2 grid go back to the pack.
    let dirty = false;
    if (b.inventory.selectedItem) { dirty = true; try {
      const e = b.inventory.firstEmptyInventorySlot(), junk = e == null && b.inventory.items().find((i) => i.name !== b.inventory.selectedItem.name && /^(gravel|andesite|diorite|granite|tuff|dirt|netherrack|wheat_seeds|cobbled_deepslate|raw_copper)$/.test(i.name));
      if (junk) await withTimeout(b.clickWindow(junk.slot, 0, 0), 2000, 'x'); // pack full: swap with junk and throw that out, not the bow or sword on the cursor
      await withTimeout(b.clickWindow(e ?? -999, 0, 0), 2000, 'x');
    } catch (_) {} }
    for (let k = 1; k <= 4; k++) if (b.inventory.slots[k]) { dirty = true; try { await withTimeout(b.clickWindow(k, 0, 1), 2000, 'x'); } catch (_) {} }
    if (dirty) { await sleep(200); await sync(); }
  }
  async toss(i) { try { await withTimeout(this.bot.tossStack(i), 4000, 'toss'); await sleep(150); } catch (_) {} }
  canFitItem(name) {
    const empty = this.bot.inventory.emptySlotCount?.() ?? 1;
    if (empty > 0) return true;
    if (!name) return false;
    return this.bot.inventory.items().some((i) => i.name === name && i.count < (i.stackSize || 64));
  }
  pickTempDropStacks(needSlots = 2, protectName = '') {
    const items = [...this.bot.inventory.items()];
    const ESSENTIAL = /(_log$|_stem$|_planks$|^stick$|^crafting_table$|^chest$|^furnace$|_pickaxe$|_sword$|_axe$|_shovel$|_hoe$|^shield$|^bow$|^arrow$|_helmet$|_chestplate$|_leggings$|_boots$|bucket$|diamond|iron|gold|obsidian|flint|blaze|ender|wither_skeleton_skull|nether_star|dragon_egg|dragon_head|elytra|beacon|soul_sand|bed$|bread|beef|porkchop|mutton|chicken|apple|carrot|potato|stew|berries|wheat)/;
    const picks = [], seen = new Set(), queued = new Map();
    const keyOf = (i, idx) => (i.slot !== undefined ? i.slot : `i${idx}`);
    const take = (i, idx) => {
      const k = keyOf(i, idx);
      if (seen.has(k) || picks.length >= needSlots) return;
      seen.add(k); picks.push(i);
      queued.set(i.name, (queued.get(i.name) || 0) + i.count);
    };
    // Tier 0: junk or cap-0 stone variants (never protected item or essentials)
    items.forEach((i, idx) => {
      if (i.name === protectName || ESSENTIAL.test(i.name)) return;
      if ((JUNK.test(i.name) && !(/_slab$/.test(i.name) && this.count('water_bucket') + this.count('bucket') > 0)) || KEEP_MAX[i.name] === 0) take(i, idx);
    });
    // Tier 1: excess stacks beyond KEEP_MAX
    items.forEach((i, idx) => {
      if (picks.length >= needSlots || i.name === protectName || ESSENTIAL.test(i.name)) return;
      const cap = this.keepMax(i.name), prev = queued.get(i.name) || 0;
      if (cap !== undefined && cap > 0 && this.count(i.name) - prev - i.count >= cap) take(i, idx);
    });
    // Tier 2: lower-tier spare tools or duplicate filler stacks
    if (picks.length < needSlots) {
      for (const kind of ['pickaxe', 'sword', 'axe', 'shovel', 'hoe']) {
        const all = items.map((i, idx) => ({ i, idx })).filter(({ i }) => i.name.endsWith('_' + kind) && i.name !== protectName).sort((x, y) => tier(y.i.name) - tier(x.i.name));
        for (const { i, idx } of all.slice(kind === 'pickaxe' ? 2 : 1)) take(i, idx);
      }
      items.forEach((i, idx) => {
        if (picks.length >= needSlots || i.name === protectName) return;
        const prev = queued.get(i.name) || 0;
        if (/^(cobblestone|cobbled_deepslate|dirt|gravel|sand)$/.test(i.name) && this.count(i.name) - prev > i.count) take(i, idx);
      });
    }
    return picks;
  }
  async tossTempAndRecord(needSlots = 2, protectName = '', awayFromPos = null) {
    const picks = this.pickTempDropStacks(needSlots, protectName);
    if (!picks.length) return [];
    const baseYaw = awayFromPos
      ? Math.atan2(-(this.pos.x - awayFromPos.x), -(this.pos.z - awayFromPos.z))
      : this.bot.entity.yaw;
    for (const off of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
      try { await this.bot.look?.(baseYaw + off, 0, true); } catch (_) {}
      if (this.safeStep(1)) break;
    }
    const dropped = [];
    this._tempDropped ||= [];
    this._tempSkipUntil ||= new Map();
    for (const it of picks) {
      const rec = { name: it.name, count: it.count, pos: this.pos.clone(), dim: this.dim, at: Date.now() };
      await this.toss(it);
      this._tempDropped.push(rec);
      this._tempSkipUntil.set(it.name, Date.now() + 180000);
      dropped.push(rec);
    }
    this._tempDropped = this._tempDropped.slice(-16);
    this.log(`  pack full: temporarily dropped ${dropped.map((d) => `${d.count} ${d.name}`).join(', ')} at ${this.pos.floored()} (${this.bot.inventory.emptySlotCount?.() ?? '?'} free slots)`);
    return dropped;
  }
  // In the Nether every kind of rock is road: it put 240 blocks in a chest, bridged on the 64 left and stood at the forest's edge with 3 (life #747).
  keepMax(name) { const n = KEEP_MAX[name]; return this.dim === 'the_nether' && n !== undefined && !/gravel|sand|flint/.test(name) ? 256 : n; }
  async tidy({ force = false } = {}) {
    const b = this.bot;
    const hasTemp = (this._tempDropped || []).some((t) => t.dim === this.dim && Date.now() - t.at < 240000);
    if (this._tidying || this.fighting || b.health < (force ? 6 : 10) || this.hostiles(10).length) return;
    if (!force && !hasTemp && b.inventory.emptySlotCount() > 7) return;
    const toStore = [], seenSlots = new Set(), queued = new Map();
    let free = b.inventory.emptySlotCount();
    for (const i of [...b.inventory.items()]) {
      if (free > 14) break;
      const cap = this.keepMax(i.name), prev = queued.get(i.name) || 0;
      if ((JUNK.test(i.name) && !(/_slab$/.test(i.name) && this.count('water_bucket') + this.count('bucket') > 0)) || (cap !== undefined && this.count(i.name) - prev - i.count >= cap)) {
        toStore.push({ name: i.name, count: i.count, slot: i.slot });
        seenSlots.add(i.slot); queued.set(i.name, prev + i.count); free++;
      }
    }
    for (const kind of ['pickaxe', 'axe', 'sword', 'shovel', 'hoe']) { // spare tools of a lower grade
      const all = b.inventory.items().filter((i) => i.name.endsWith('_' + kind)).sort((x, y) => tier(y.name) - tier(x.name));
      for (const i of all.slice(kind === 'pickaxe' ? 3 : 1)) {
        if (seenSlots.has(i.slot)) continue;
        toStore.push({ name: i.name, count: i.count, slot: i.slot });
        seenSlots.add(i.slot);
      }
    }
    if (!toStore.length && !hasTemp) return;
    this._tidying = true;
    try {
      const stored = [], now = Date.now();
      let lastChestPos = null;
      const depositInto = async (chestPos, items) => {
        if (!items.length) return;
        try { if (chestPos.offset(0.5, 0.5, 0.5).distanceTo(this.pos.offset(0, 1.6, 0)) > 4.2) await this.near(chestPos, 3, 15000); } catch (e) { this.check(); return; }
        await this.gate();
        const blk = this.at(chestPos); if (blk?.name !== 'chest' || this.solid(chestPos.offset(0, 1, 0))) return;
        let c; try { c = await withTimeout(b.openContainer(blk), 8000, 'opening chest'); } catch (e) { this.check(); return; }
        let chestFull = false;
        try {
          for (const it of items) {
            let need = it.count;
            while (need > 0) {
              if (c.containerItems().length >= (c.inventoryStart || 27)) { (this.fullChests ||= new Map()).set(chestPos.toString(), Date.now() + 600000); chestFull = true; break; }
              const live = b.inventory.items().find((x) => x.slot === it.slot && x.name === it.name) || b.inventory.items().find((x) => x.name === it.name && x.count > 0);
              if (!live) { need = 0; break; }
              const qty = Math.min(need, live.count);
              try { await withTimeout(c.deposit(live.type, null, qty), 5000, 'depositing'); stored.push(`${qty} ${live.name}`); need -= qty; if (it.slot >= 0) break; }
              catch (_) { (this.fullChests ||= new Map()).set(chestPos.toString(), Date.now() + 600000); chestFull = true; break; }
            }
            if (chestFull) break;
            if (need <= 0 || it.slot >= 0) it.done = true;
          }
          if (!chestFull) lastChestPos = chestPos.clone();
          const bp = this.mem?.places?.base;
          if (bp && bp.dim === this.dim && bp.x === chestPos.x && bp.y === chestPos.y && bp.z === chestPos.z) {
            this.mem.baseItems = c.containerItems().map((x) => `${x.name} ${x.count}`);
            this.saveMem?.();
          }
        } finally { try { c.close(); } catch (_) {} await sleep(300); await this.syncWindow(); }
      };
      const rawCoords = [...(this.mem?.chests || []), this.mem?.places?.base, this.mem?.hub].filter((p) => p && (!p.dim || p.dim === this.dim));
      const seenPos = new Set(), owned = [];
      for (const p of rawCoords) {
        const v = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), k = v.toString();
        if (seenPos.has(k) || v.distanceTo(this.pos) > 24 || (this.fullChests?.get(k) || 0) > now) continue;
        seenPos.add(k);
        if (this.at(v)?.name === 'chest' && !this.solid(v.offset(0, 1, 0))) owned.push(v);
      }
      owned.sort((a, b2) => a.distanceTo(this.pos) - b2.distanceTo(this.pos));
      if (!toStore.length && owned.length) lastChestPos = owned[0].clone();
      let remaining = toStore.map((x) => ({ ...x, done: false }));
      for (const pos of owned) {
        if (!remaining.length || this.fighting || this.hostiles(10).length) break;
        await depositInto(pos, remaining);
        remaining = remaining.filter((x) => !x.done);
      }
      if ((remaining.length || (hasTemp && !lastChestPos)) && !this.fighting && !this.hostiles(10).length && !this.isProtected(this.pos.floored())) {
        if (!this.find('chest') && this.makeChest) { try { await this.makeChest(); } catch (e) { this.check(); } }
        if (this.find('chest')) {
          try {
            const placed = await this.placeNear('chest', { clearAbove: true });
            if (this.mem) {
              const entry = { x: placed.position.x, y: placed.position.y, z: placed.position.z, dim: this.dim };
              this.mem.chests = (this.mem.chests || []).filter((q) => !(q.dim === entry.dim && q.x === entry.x && q.y === entry.y && q.z === entry.z)).concat([entry]).slice(-40);
              this.saveMem?.();
            }
            lastChestPos = placed.position.clone();
            if (remaining.length) {
              await depositInto(placed.position, remaining);
              remaining = remaining.filter((x) => !x.done);
            }
          } catch (e) { this.check(); }
        }
      }
      const temp = (this._tempDropped || []).filter((t) => t.dim === this.dim && Date.now() - t.at < 240000 && t.pos.distanceTo(this.pos) < 40);
      if (temp.length && lastChestPos && !this.fighting && !this.hostiles(10).length) {
        this._tempDropped = (this._tempDropped || []).filter((t) => t.dim !== this.dim || Date.now() - t.at >= 240000 || t.pos.distanceTo(this.pos) >= 40);
        const tempNames = new Set(temp.map((t) => t.name));
        for (const nm of tempNames) this._tempSkipUntil?.delete(nm);
        const beforeCounts = new Map();
        for (const nm of tempNames) beforeCounts.set(nm, this.count(nm));
        await this.collect(12, 8000, { points: temp.map((t) => t.pos.floored()), want: (nm) => tempNames.has(nm) });
        const toBank = [];
        for (const nm of tempNames) {
          let gained = this.count(nm) - (beforeCounts.get(nm) || 0);
          while (gained > 0) {
            const q = Math.min(64, gained);
            toBank.push({ name: nm, count: q, slot: -1, done: false });
            gained -= q;
          }
        }
        if (toBank.length) {
          await depositInto(lastChestPos, toBank);
          if (toBank.some((x) => x.done)) this.log('  tidy: recovered and stored temporarily dropped items in chest');
        }
      }
      if (stored.length) this.log(`  tidy: stored ${stored.length} stacks in chest (${stored.slice(0, 6).join(', ')})`);
      else if (this.due('tidyNoChest', 60000)) this.log(`  tidy: no chest or wood to craft one (${remaining.length} stacks kept; ${b.inventory.emptySlotCount()} free slots)`);
    } finally { this._tidying = false; }
  }
  async eat() {
    const b = this.bot, golden = b.health < 8 && this.find('golden_apple');
    const f = golden || this.foods()[0] || (b.food < 8 && this.find('rotten_flesh'));
    if (!f || (b.food >= 20 && !golden)) return false;
    const n0 = this.count(f.name), before = b.food;
    if (this.fighting) { try { await withTimeout(b.equip(f, 'hand'), 2500, 'food'); await sleep(60); } catch (_) {} } else await this.equip(f);
    if (b.heldItem?.name !== f.name) throw new Error(`could not hold ${f.name} (holding ${b.heldItem?.name})`);
    try { b.stopDigging(); } catch (_) {}
    b.activateItem(); await sleep(2000); b.deactivateItem(); await sleep(250); // eating takes 1.6s of holding use
    if (this.count(f.name) >= n0) throw new Error(`ate nothing: still ${n0} ${f.name}, food ${before} -> ${b.food}`);
    this.log(`  ate ${f.name}: food ${before} -> ${b.food}`);
    return true;
  }
  async wearBest() {
    const b = this.bot;
    for (const [part, slot, dest] of [['helmet', 5, 'head'], ['chestplate', 6, 'torso'], ['leggings', 7, 'legs'], ['boots', 8, 'feet']]) {
      const it = this.best(part), on = b.inventory.slots[slot], nether = this.dim === 'the_nether' && dest === 'feet';
      if (nether && on?.name === 'golden_boots') continue; // one gold piece keeps piglins friendly
      const gold = nether && this.find('golden_boots');
      const want = gold || it;
      if (want && (gold || !on || tier(want.name) > tier(on.name))) { try { await withTimeout(b.equip(want, dest), 5000, 'armor'); } catch (_) {} }
    }
    const sh = b.inventory.items().find((i) => i.name === 'shield');
    if (sh && b.inventory.slots[45]?.name !== 'shield') { try { await withTimeout(b.equip(sh, 'off-hand'), 5000, 'shield'); } catch (_) {} }
  }

  // ---- world ----
  at(p) { return this.bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))); }
  // The quick tests read a table by block state; an `at` or world of a test double goes the long way.
  get _fast() { return this.at === Body.prototype.at && fastblock.usable(this.bot); }
  solid(p) { return this._fast ? !!(fastblock.kindAt(this.bot, p) & 1) : this.at(p)?.boundingBox === 'block'; }
  isLava(p) { return this._fast ? !!(fastblock.kindAt(this.bot, p) & 2) : /lava/.test(this.at(p)?.name || ''); }
  // Mining Fatigue III (an elder guardian within 50 blocks, the ocean monument off the plateau): stone took 417 s with a
  // wooden pickaxe, so every path that needed one dig was "no path" and QwenVoyager4 sat in one pocket for 90 min.
  fatigue() { const e = this.bot.entity?.effects; if (!e) return 0; const R = this.bot.registry, id = (R.effectsByName?.MiningFatigue || R.effectsByName?.mining_fatigue)?.id; const x = id != null ? e[id] : null; return x ? (x.amplifier || 0) + 1 : 0; }
  noteFatigue() {
    const lv = this.fatigue(); if (lv < 2 || !this.mem) return lv;
    if (this.mem.fatigueZones) { delete this.mem.fatigueZones; this.saveMem?.(); }
    if (Date.now() - (this._fatLog || 0) > 600000) { this._fatLog = Date.now(); const eg = this.mob(/^elder_guardian$/, 64); this.log(`  mining fatigue ${lv} at ${this.pos.floored()}${eg ? ` (elder guardian at ${eg.position.floored()})` : ''}: no digging while it lasts`); T.record('body.fatigue', true, 0, String(lv)); }
    return lv;
  }
  // Waterlogged glow lichen at its head read as air: the air rescue ended and it drowned at y 16.
  isWater(p) { if (this._fast) return !!(fastblock.kindAt(this.bot, p) & 4); const b = this.at(p); if (!b) return false; if (/water|^kelp|seagrass|bubble_column/.test(b.name)) return true; try { return b.getProperties().waterlogged === true; } catch (_) { return false; } }
  isAir(p) { if (this._fast) return !!(fastblock.kindAt(this.bot, p) & 8); const n = this.at(p)?.name; return n === 'air' || n === 'cave_air'; }
  dropName(e) {
    try {
      const it = e.getDroppedItem?.();
      if (it?.name) return it.name;
      const items = this.bot.registry.items;
      for (const m of (e.metadata || [])) {
        const id = m?.itemId ?? m?.blockId;
        if (id !== undefined && items[id]?.name) return items[id].name;
      }
    } catch (_) {}
    return '';
  }
  wantFn(want) {
    if (!want) return null;
    if (typeof want === 'function') return want;
    if (want instanceof RegExp) return (n) => want.test(n);
    return this.match(want);
  }
  _pickDrop({ pts = [], dist = 6, ptRadius = 3.5, ptMaxDist = dist + 2, want = null, gone }) {
    const matchWant = this.wantFn(want);
    const nearPt = (e) => pts.some((q) => e.position.distanceTo(q.offset(0.5, 0.5, 0.5)) < ptRadius);
    const tierOf = (nm, atPt) => {
      if (matchWant && nm && matchWant(nm)) return 0;
      if (!nm) return 1;
      if (nm === 'stick') return 3;
      return atPt ? 1 : 2;
    };
    const dumps = (globalThis.__dumps ||= []).filter((d) => Date.now() - d.at < 360000); // thrown away on purpose: left to vanish
    return Object.values(this.bot.entities)
      .filter((e) => e.name === 'item' && !gone.has(e.id) && !(dumps.length && !matchWant && dumps.some((d) => e.position.distanceTo(d.p) < 5)) && (e.position.distanceTo(this.pos) < dist || (pts.length && nearPt(e) && e.position.distanceTo(this.pos) < ptMaxDist)))
      .map((e) => ({ e, d: e.position.distanceTo(this.pos), nm: this.dropName(e), atPt: nearPt(e) }))
      .filter((o) => !(o.nm && JUNK.test(o.nm) && !(matchWant && matchWant(o.nm))))
      .filter((o) => !(o.nm && (this._tempSkipUntil?.get(o.nm) || 0) > Date.now() && !(matchWant && matchWant(o.nm))))
      .filter((o) => !(matchWant && o.nm && !matchWant(o.nm) && o.d >= 4))
      .sort((a, b) => tierOf(a.nm, a.atPt) - tierOf(b.nm, b.atPt) || a.d - b.d)[0]?.e || null;
  }
  async _takeDrop(d, tries, gone, waitedFall) {
    let cur = this.bot.entities[d.id];
    if (!cur) return;
    const pos = cur.position, p = pos.floored();
    if (this.lavaNear(p)) { gone.add(d.id); return; }
    if (!waitedFall.has(d.id) && pos.y > this.pos.y + 1.5 && !this.solid(p.offset(0, -1, 0))) {
      waitedFall.add(d.id); await sleep(300); return;
    }
    const walkPos = (q) => {
      const f = q.floored();
      return (this.solid(f) && !this.solid(f.offset(0, 1, 0))) ? f.offset(0, 1, 0) : f;
    };
    const walkToDrop = async (maxMs, allowJump, stopDist = 0.65) => {
      const b = this.bot;
      let walked = false, prevPos = this.pos.clone(), prevAt = Date.now();
      try {
        const init = b.entities[d.id];
        if (!init) return;
        await b.lookAt(init.position.offset(0, 0.25, 0), true);
        if (!this.safeStep(1)) return;
        walked = true;
        if (b.pathfinder?.goal) b.pathfinder.setGoal(null);
        const until = Date.now() + maxMs;
        while (Date.now() < until && !this.ended) {
          const live = b.entities[d.id];
          if (!live || live.position.distanceTo(this.pos) < stopDist) break;
          await b.lookAt(live.position.offset(0, 0.25, 0), true);
          if (!this.safeStep(1)) break;
          const onFarm = /farmland/.test(this.at(this.pos.floored())?.name || '') || /farmland/.test(this.at(this.pos.offset(0, -0.3, 0).floored())?.name || '');
          b.setControlState('forward', true);
          b.setControlState('sprint', false);
          if (allowJump) b.setControlState('jump', !onFarm && !!b.entity.isCollidedHorizontally);
          await sleep(100);
          if (this.pos.distanceTo(prevPos) >= 0.15) { prevPos = this.pos.clone(); prevAt = Date.now(); }
          else if (Date.now() - prevAt >= 450) break;
        }
      } catch (e) { this.check(); }
      finally { if (walked) b.clearControlStates(); }
    };
    const n = (tries.get(d.id) || 0) + 1; tries.set(d.id, n);
    let madeRoom = false;
    if (pos.distanceTo(this.pos) <= 4.8 && Math.abs(pos.y - this.pos.y) <= 1.25) {
      await walkToDrop(1400, true);
      if (!this.bot.entities[d.id]) return;
    }
    cur = this.bot.entities[d.id];
    if (!cur) return;
    if (cur.position.distanceTo(this.pos) > 2.0) {
      const wp = walkPos(cur.position);
      try { await this.near(wp, 1, 3500); await sleep(150); } catch (e) { this.check(); }
      cur = this.bot.entities[d.id];
      if (!cur) return;
      if (cur.position.distanceTo(this.pos) <= 2.4 && Math.abs(cur.position.y - this.pos.y) <= 1.25) {
        await walkToDrop(500, false);
      }
      cur = this.bot.entities[d.id];
      if (!cur) return;
    }
    if (cur.position.distanceTo(this.pos) <= 2.2) {
      const nm = this.dropName(cur);
      if (!madeRoom && !this.canFitItem(nm) && !(nm && (JUNK.test(nm) || KEEP_MAX[nm] === 0))) {
        madeRoom = true;
        const dropped = await this.tossTempAndRecord(2, nm, cur.position);
        if (dropped.length) {
          await sleep(200);
          if (this.bot.entities[d.id]) await walkToDrop(900, false, 0.15);
          await sleep(200);
          if (!this.bot.entities[d.id]) return;
        }
      }
    }
    if (cur.position.distanceTo(this.pos) > 1.3 && cur.position.distanceTo(this.pos) <= 5.5 && Math.abs(cur.position.y - this.pos.y) <= 2.5 && n === 1 && !this.lavaNear(cur.position.floored())) {
      const curP = cur.position.floored();
      const feet = this.pos.floored();
      const dx = curP.x - feet.x, dz = curP.z - feet.z;
      const diagPinch = Math.abs(dx) >= 1 && Math.abs(dz) >= 1
        && (this.solid(feet.offset(Math.sign(dx), 0, 0)) || this.solid(feet.offset(Math.sign(dx), 1, 0)))
        && (this.solid(feet.offset(0, 0, Math.sign(dz))) || this.solid(feet.offset(0, 1, Math.sign(dz))));
      const blocked = this.firstSolidOnRay(this.pos.offset(0, 1.62, 0), cur.position.offset(0, 0.25, 0), curP) || diagPinch;
      if (blocked && typeof this.breachTo === 'function') {
        const opened = await this.breachTo(curP, { maxBreaches: 2, needWalkable: true });
        if (opened) {
          this._lastDropBreachId = d.id;
          await walkToDrop(1200, true, 0.3);
          if (!this.bot.entities[d.id]) return;
          cur = this.bot.entities[d.id];
          if (!cur) return;
        }
      }
    }
    const curP = cur.position.floored();
    const uq = curP.offset(0, -1, 0), under = this.at(uq);
    if (under && /_leaves$/.test(under.name) && uq.offset(0.5, 0.5, 0.5).distanceTo(this.pos.offset(0, 1.6, 0)) < 5) {
      try { await this.dig(under); await sleep(500); } catch (e) { this.check(); }
      if (n < 3) return;
    }
    if (n >= 2 && !(n === 2 && this._lastDropBreachId === d.id)) gone.add(d.id);
    if (this._lastDropBreachId === d.id && n >= 3) gone.add(d.id);
  }
  lavaNear(p) { return [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => this.isLava(p.offset(x, y, z))); }
  wetNear(p) { return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => this.isWater(p.offset(x, y, z))); }
  // Where spawn's ground is: respawns land on the canopy too (y 85 over ground at 72), so the lowest of the recent ones.
  spawnGround() {
    const all = this.mem?.spawns || [], sg = this._sg; // asked for every cell of a path: worked out once per respawn
    if (sg && sg.all === all && sg.n === all.length && sg.last === all[all.length - 1] && Date.now() - sg.at < 2000) return sg.v && { ...sg.v };
    let s = all.filter((p) => p.dim === 'overworld').slice(-12); if (!s.length) return null;
    const l = s[s.length - 1]; s = s.filter((p) => Math.hypot(p.x - l.x, p.z - l.z) < 32);
    const med = (k) => s.map((p) => p[k]).sort((a, b) => a - b)[Math.floor(s.length / 2)];
    const v = { x: med('x'), y: Math.min(...s.map((p) => p.y)), z: med('z'), dim: 'overworld' };
    this._sg = { all, n: all.length, last: all[all.length - 1], at: Date.now(), v };
    return { ...v };
  }
  roof() { // y of the highest solid block above the bot (leaves and logs ignored), or null when the sky is open
    const f = this.pos.floored(), top = f.y >= 58 ? f.y + 24 : Math.min(f.y + 150, 318);
    for (let y = top; y > f.y + 1; y--) { const b = this.bot.blockAt(new Vec3(f.x, y, f.z)); if (b?.boundingBox === 'block' && !/leaves|log|bee/.test(b.name)) return y; }
    return null;
  }
  underground() { return this.dim === 'overworld' && this.roof() !== null; }
  blocks(names, dist = 48, n = 24) {
    if (!this.bot.findBlocks) return [];
    const ids = names.map((x) => this.bot.registry.blocksByName[x]?.id).filter((x) => x !== undefined), now = Date.now();
    return findIds(this.bot, ids, { maxDistance: dist, count: n * 2 }).filter((p) => !((this.bad.get(p.toString()) || 0) > now)).slice(0, n);
  }
  blacklist(p, ms = 600000) { this.bad.set(p.floored().toString(), Date.now() + ms); }
  mob(re, dist = 48) { return this.bot.nearestEntity((e) => re.test(e.name || '') && e.position.distanceTo(this.pos) < dist); }
  // Neutral mobs that have turned on us count as hostile for a minute (angry zombified piglins killed it twice).
  // Piglins attack anyone not wearing gold, and ghasts were never on the list: "near none" while losing 5 a second.
  hostiles(dist, maxDy = 999) { const now = Date.now(), gold = this.armor().some((a) => /^golden_/.test(a)); return Object.values(this.bot.entities).filter((e) => (HOSTILE.test(e.name || '') || e.name === 'ghast' || (e.name === 'piglin' && !gold) || (this.angry?.get(e.id) || 0) > now || this.isHostilePlayer(e)) && e.position.distanceTo(this.pos) < dist && Math.abs(e.position.y - this.pos.y) <= maxDy); }
  playerLabel(e) { return e?.username || e?.name || ''; }
  outsiderPlayer(e) { return !!(e && e !== this.bot.entity && (e.type === 'player' || e.username) && this.playerLabel(e) && !this.swarm?.isSelfOrTeammate(this.playerLabel(e))); }
  playerStance(who) { return this.swarm?.stanceOf?.(who) || 'neutral'; }
  isHostilePlayer(e) { return this.outsiderPlayer(e) && this.playerStance(this.playerLabel(e)) === 'hostile'; }
  reputedPlayers(dist, stance) {
    return Object.values(this.bot.entities).filter((e) => this.outsiderPlayer(e) && this.playerStance(this.playerLabel(e)) === stance && e.position.distanceTo(this.pos) < dist);
  }
  notePlayerRep(who, delta, why) {
    const r = this.swarm?.noteReputation?.(who, delta, why);
    if (r) this.log(`[rep] ${r.name || who} ${delta > 0 ? '+' : ''}${delta} -> ${r.score} (${why}, ${this.playerStance(who)})`);
    return r;
  }
  playerAttacker(source) {
    if (this.outsiderPlayer(source)) return source;
    const swung = this.playerSwing;
    if (swung && Date.now() - swung.at < 450) {
      const e = this.bot.entities[swung.id];
      if (this.outsiderPlayer(e) && e.position.distanceTo(this.pos) < 6) return e;
    }
    return null;
  }
  isDay() { const t = this.bot.tod?.(); return t == null || t < 12400 || t > 23300; }

  // ---- movement ----
  // What the body was doing when a walk went nowhere: 9 s 'stuck while walking' with a free cell beside it was most of
  // 124 trapped hours, and nothing said why. Once a minute at most.
  moveDiag(why, goal) {
    try {
      if (!this.due('moveDiag', 60000)) return;
      const b = this.bot, e = b.entity, f = this.pos.floored(), nm = (p) => { const k = this.at(p); return k ? `${k.name}${k.boundingBox === 'block' ? '#' : ''}` : '?'; };
      const pf = b.pathfinder, lp = this._lastPath;
      const near = Object.values(b.entities).filter((o) => o !== e && o.position && o.position.distanceTo(e.position) < 1.6).map((o) => o.name || o.username || o.type).join(',') || 'none';
      const g = goal ? `${goal.constructor?.name}(${[goal.x, goal.y, goal.z].filter((v) => v !== undefined).map((v) => Math.round(v)).join(',')})` : 'none';
      this.log(`  move diag (${why}): at ${e.position.x.toFixed(2)},${e.position.y.toFixed(2)},${e.position.z.toFixed(2)} onGround=${e.onGround} inWater=${!!e.isInWater} collidedH=${!!e.isCollidedHorizontally} vel=${e.velocity.x.toFixed(2)},${e.velocity.y.toFixed(2)},${e.velocity.z.toFixed(2)} keys=${['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'].filter((k) => b.controlState[k]).join('+') || 'none'} goal=${g} moving=${pf?.isMoving?.()} mining=${pf?.isMining?.()} building=${pf?.isBuilding?.()} lastPath=${lp ? `${lp.status} ${lp.len} nodes, next ${lp.next}, ${Math.round((Date.now() - lp.at) / 1000)}s ago` : 'none'} feet=${nm(f)} under=${nm(f.offset(0, -1, 0))} head=${nm(f.offset(0, 1, 0))} sides=${[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => `${nm(f.offset(x, 0, z))}/${nm(f.offset(x, 1, z))}`).join(' ')} near=${near} held=${b.heldItem?.name || 'hand'} window=${!!b.currentWindow} digging=${b.targetDigBlock?.name || 'no'} reflex=${this.reflexBusy || this.fighting ? 'busy' : 'no'}`);
      this.log(`  move diag trail: ${(this.trail || []).slice(-8).join(' | ')}`);
      T.record('body.moveDiag', true, 0, why);
    } catch (_) {}
  }
  // The ground round an island, and what each step off it would cost: the reason nothing leads away.
  islandDiag(visited, goal) {
    try {
      if (!this.due('islandDiag', 45000)) return;
      const mv = this.bot.pathfinder.movements, f = this.pos.floored(), c = (p) => { const k = this.at(p)?.name || '?'; return k === 'air' || k === 'cave_air' ? '.' : k.slice(0, 12); };
      const rows = []; for (let y = 2; y >= -3; y--) rows.push(`y${y >= 0 ? '+' : ''}${y}: ${[-1, 0, 1].map((z) => [-1, 0, 1].map((x) => c(f.offset(x, y, z))).join(' ')).join(' | ')}`);
      const costs = SIDES.map(([x, z]) => [0, -1, -2].map((y) => { const k = mv.getBlock(f, x, y, z); return k.position ? Math.round(mv.exclusionStep(k)) : '?'; }).join('/')).join(' ');
      this.log(`  island: ${visited} cells reachable from ${this.pos.toString()} (want ${Math.round(goal?.x)},${Math.round(goal?.y)},${Math.round(goal?.z)}); dig ${mv.canDig} blocks ${mv.scafoldingBlocks?.length} failed steps ${mv.badSteps?.size || 0}; step costs ${costs}; ${rows.join('; ')}`);
    } catch (_) {}
  }
  async goto(goal, ms = 60000) {
    const b = this.bot, until = Date.now() + ms; let retried = false, freed = false, changed = 0;
    // Walking out of a cave with no pickaxe: no digging (it planned through stone by bare hand), swimming cheap (the
    // flooded cave under spawn read as 'no path' at liquidCost 25), towers allowed, and longer to think.
    if (b.pathfinder.movements) { const mv = b.pathfinder.movements, wo = !!this.walkOut;
      if (mv._canDig === undefined) { mv._canDig = mv.canDig; mv._liquidCost = mv.liquidCost; }
      const tired = this.noteFatigue() >= 2; this._tired = tired; mv.canDig = (wo || tired) ? false : mv._canDig; mv.liquidCost = wo ? 2 : this.dim === 'overworld' && this.isDay() ? Math.min(5, mv._liquidCost) /* by day what swimming really costs: at 25 it ran twice the way round a pond (40 s for 24) */ : mv._liquidCost; b.pathfinder.thinkTimeout = wo ? 30000 : 12000; }
    // Sprinting overshoots ledges (the fall recorder caught an 8-block drop mid-path); in the Nether a ledge means lava.
    // Nor round spawn, over the cave: two sprinting walks there in one minute dropped it 9 and 10 blocks into it, and the
    // skeletons below finished it (life #214).
    const sp = this.spawnGround(), bySpawn = this.dim === 'overworld' && sp && Math.hypot(sp.x - this.pos.x, sp.z - this.pos.z) < 32 && Math.abs(sp.y - this.pos.y) < 20;
    // Farmers kept walking from the estate down into the flooded ravine beside it (-70, 30..61, 220): 40+ falls and
    // most farmer deaths in 4 h, then minutes trapped each time. From estate height a farmer never takes a goal down
    // there; the caller is logged so whatever picked that target can be found.
    if (this.role === 'farmer' && !this.walkOut && !this.drownTo && !this.caveOk && this.fatigue() < 2 && this.dim === 'overworld' && sp && Number.isFinite(goal?.x) && Number.isFinite(goal?.y) && Number.isFinite(goal?.z)
      && this.pos.y >= sp.y - 4 && Math.hypot(goal.x - sp.x, goal.z - sp.z) < 60 && goal.y < sp.y - 5 && goal.y > sp.y - 50) {
      const who = (new Error().stack || '').split('\n').slice(2, 6).map((l) => (l.match(/at (?:async )?([\w.<>]+)/) || [])[1] || '?').join(' < ');
      if (this.due('caveGoalLog', 3000)) this.log(`  walk refused: goal ${Math.round(goal.x)},${Math.round(goal.y)},${Math.round(goal.z)} is in the cave under the estate (ground y ${sp.y}); asked by ${who}`);
      T.record('body.goto.caveGoal', false, 0, who.slice(0, 80));
      throw new Error(`goal ${Math.round(goal.x)},${Math.round(goal.y)},${Math.round(goal.z)} is in the cave under the estate`);
    }
    const underRoof = this.dim === 'overworld' && typeof b.blockAt === 'function' && this.roof() !== null; /* sprinting underground overshot a 1-block landing into a 23-block shaft (CropTopher #362) */
    if (b.pathfinder.movements) b.pathfinder.movements.allowSprinting = this.dim !== 'the_nether' && !bySpawn && !underRoof;
    // A bridge block that did not take dropped it 20 blocks in the Nether (dead, nothing hostile near): there, walk round rather than bridge.
    if (b.pathfinder.movements) b.pathfinder.movements.placeCost = this.dim === 'the_nether' ? 20 : 12;
    // No bridges at all in the Nether: one over a lava lake dropped it 23 blocks into the lava on the way to the first
    // fortress it found. Corridors (tunnelTo, stairs) cross ground there; the pathfinder only walks it.
    if (b.pathfinder.movements) { const mv = b.pathfinder.movements; mv._scaffold ||= mv.scafoldingBlocks; mv.allow1by1towers = !!this.walkOut || this.fatigue() >= 2; mv.scafoldingBlocks = (this.dim === 'the_nether' || this.disableScaffold || Date.now() < (this.noScaffoldUntil || 0)) ? [] : mv._scaffold; }
    this._recentWalkDigs ||= new Map();
    if (this._recentWalkDigs.size > 200) for (const [k, exp] of this._recentWalkDigs) if (exp <= Date.now()) this._recentWalkDigs.delete(k);
    for (let pass = 0; ; pass++) {
      // Retries that return at once (went nowhere, forced a step, fight paused it) never reached the interval's deadline check.
      if (pass && Date.now() > until) { T.record('loop.guard:goto', false, ms, `${pass} passes`); throw new Error('walking took too long'); }
      await this.gate();
      let watch, last = this.pos.clone(), still = 0, anchor = this.pos.clone(), digsAtAnchor = 0, lastDigKey = null; const start = this.pos.clone();
      try {
        await Promise.race([b.pathfinder.goto(goal), new Promise((res, rej) => {
          watch = setInterval(() => {
            try { this.check(); } catch (e) { return rej(e); }
            if (Date.now() > until) return rej(new Error('walking took too long'));
            if (this.fighting) return;
            // Drowning: stop as soon as it is in the pool. Cheap-water walks otherwise keep swimming, and a waterfall
            // climb puts it back on the perch it started from (QwenVoyager3, y 65 over water at y 60).
            if (this.drownTo && this.isWater(this.pos.offset(0, 1.4, 0))) { // head under: stopping with only feet wet left it at a 1-deep edge
              try { b.pathfinder.setGoal(null); } catch (_) {}
              b.clearControlStates();
              return res();
            }
            if (!this.drownTo && this.isWater(this.pos.offset(0, 1.62, 0)) && (b.oxygenLevel ?? 20) < 16 && !this.soonOut()) { /* pathfinder kept swimming while air ran out (WheatneyHoeston #351) */
              try { b.pathfinder.setGoal(null); } catch (_) {}
              b.clearControlStates();
            }
            if (this.pos.distanceTo(anchor) >= 1.5) { anchor = this.pos.clone(); digsAtAnchor = 0; }
            if (b.targetDigBlock) {
              const dk = b.targetDigBlock.position.toString();
              // A loop is the same block dug again (placed, dug, placed...) or many digs without moving. Three digs
              // within 1.5 blocks is just a tunnel (2 per 1-block step): it aborted 114 ore walks in 4 h (the runner).
              if (dk !== lastDigKey) { lastDigKey = dk; const again = (this._recentWalkDigs.get(dk) || 0) > Date.now(); this._recentWalkDigs.set(dk, Date.now() + 25000); digsAtAnchor += again ? 3 : 1; }
              if (digsAtAnchor >= 7) {
                this.noScaffoldUntil = Date.now() + 25000;
                try { b.pathfinder.setGoal(null); } catch (_) {}
                return rej(new Error('stuck in place/dig loop'));
              }
            } else lastDigKey = null;
            if (this.pos.distanceTo(last) > 0.6 || b.targetDigBlock) { last = this.pos.clone(); still = 0; } else if (++still > 20 && this._lastPath?.status === 'partial' && this._lastPath.len <= 1 && Date.now() - this._lastPath.at < 600) {
              // Not stuck, still thinking: 5 s of search and nothing nearer the goal than where it stands. It stood 9-12 s like this.
              T.record('body.goto.thoughtOut', false, 5000, `${goal?.constructor?.name || ''}`);
              return rej(new Error('No path to the goal! (5 s of search, nothing nearer)'));
            } else if (still > 36) { this.moveDiag('stuck while walking', goal); rej(new Error('stuck while walking')); }
          }, 250);
        })]);
        // The pathfinder "reaching" a goal it never moved toward: perched on the leaves of the trees grown at spawn,
        // every walk returned at once and it stood there through the night. Break the leaf underfoot and try again.
        const f = this.pos.floored();
        if (goal.isEnd && !goal.isEnd(f) && this.pos.distanceTo(start) < 1) {
          if (this.noPathSpot && Math.hypot(this.noPathSpot.x - f.x, this.noPathSpot.z - f.z) <= 1.5 && Math.abs(this.noPathSpot.y - f.y) <= 4) this.noPathCount = (this.noPathCount || 0) + 1;
          else { this.noPathSpot = f.clone(); this.noPathCount = 1; }
          const under = this.at(f.offset(0, -1, 0));
          if (!retried && under && /_leaves$|_sapling$/.test(under.name)) { retried = true; this.log(`  walk went nowhere standing on ${under.name} at ${f}; breaking it`); try { await withTimeout(b.dig(under, true), 3000, 'x'); await sleep(600); } catch (_) {} continue; }
          // Any other footing: hop at most 3 times at one spot, then swim out or step/dig sideways instead of hopping in place forever.
          if (!retried && this.noPathCount <= 3) { retried = true; if (this.due('noPathLog', 5000)) this.log(`  walk went nowhere at ${f} (on ${under?.name}, feet ${this.at(f)?.name}); stopping and hopping`); try { b.pathfinder.stop(); } catch (_) {} if (!this.drownTo) { b.setControlState('jump', true); await sleep(400); b.setControlState('jump', false); await sleep(400); } continue; }
          // Ping-pong: 'stepping to A', 'stepping to B', 58 times over minutes at one waterfall (a crevice the pathfinder
          // would not plan through, water costing 25). Escalate instead: water made cheap once, then dig straight
          // toward the goal, and past 10 tries give the walk up so the plan's escapes take over.
          if (!retried && this.noPathCount > 10) {
            this.log(`  walk stuck at ${f} (${this.noPathCount}x); forcing a step`);
            await this.forceUnstick();
            if (this.pos.distanceTo(start) >= 1.5) { this.noPathCount = 0; continue; }
            throw new Error(`no path from ${f} (stuck ${this.noPathCount}x)`);
          }
          if (!retried && this.noPathCount >= 4 && this.noPathCount <= 5 && b.pathfinder.movements && b.pathfinder.movements.liquidCost > 2) {
            retried = true; const mv = b.pathfinder.movements, was = mv.liquidCost; mv.liquidCost = 2;
            this.log(`  walk stuck at ${f} (${this.noPathCount}x); trying again with swimming made cheap`);
            try { await withTimeout(b.pathfinder.goto(goal), 20000, 'cheap-water walk'); } catch (_) { try { b.pathfinder.setGoal(null); } catch (_) {} } finally { mv.liquidCost = was; }
            if (this.pos.distanceTo(start) >= 1.5) { this.noPathCount = 0; continue; }
          }
          if (!retried && this.noPathCount >= 6 && Number.isFinite(goal.x) && Number.isFinite(goal.z)) {
            retried = true; const hx = goal.x - f.x, hz = goal.z - f.z;
            const [dx, dz] = Math.abs(hx) >= Math.abs(hz) ? [Math.sign(hx) || 1, 0] : [0, Math.sign(hz) || 1];
            this.log(`  walk stuck at ${f} (${this.noPathCount}x); digging straight toward the goal (${dx},${dz})`);
            for (let k = 0; k < 3; k++) {
              const c = this.pos.floored(), n = c.offset(dx, 0, dz), blks = [n.offset(0, 1, 0), n];
              if (this.lavaNear(n) || !this.solid(n.offset(0, -1, 0)) && !this.solid(n.offset(0, -2, 0))) break;
              if (!blks.every((q) => !this.solid(q) || (!this.isProtected(q) && b.digTime(this.at(q)) < 4000))) break;
              for (const q of blks) if (this.solid(q)) { try { const t = this.toolFor(this.at(q)); if (t) await withTimeout(b.equip(t, 'hand'), 1500, 'x'); await withTimeout(b.dig(this.at(q), true), 5000, 'x'); } catch (_) {} }
              // One block, not 700 ms of forward: that ran farmers off the estate edge 7 blocks into the ravine (22:00:17).
              try { const s0 = this.pos.clone(); await b.lookAt(n.offset(0.5, 1.6, 0.5), true); b.setControlState('forward', true); for (let i = 0; i < 14; i++) { b.setControlState('jump', !!b.entity.isCollidedHorizontally); await sleep(50); if ((this.pos.x - s0.x) * dx + (this.pos.z - s0.z) * dz >= 1.0) break; } } finally { b.clearControlStates(); }
            }
            T.record('body.walkUnstick.dig', this.pos.distanceTo(start) >= 1.5, 0, `${this.noPathCount}x`);
            if (this.pos.distanceTo(start) >= 1.5) continue;
          }
          if (!retried && this.noPathCount > 3) {
            retried = true; try { b.pathfinder.stop(); } catch (_) {}
            if (this.isWater(f) || this.isWater(f.offset(0, -1, 0))) {
              if (this.drownTo) return; // already in the pool: stay there
              this.log(`  walk stuck in water at ${f} (${this.noPathCount}x); swimming out instead of hopping`);
              await this.outOfWater(false, { walkInland: false });
            } else {
              for (let k = 0; k < 4; k++) {
                const [dx, dz] = SIDES[(this.noPathCount + k) % 4], n = f.offset(dx, 0, dz), blks = [n.offset(0, 1, 0), n];
                if (this.lavaNear(n) || this.isWater(n) || this.isWater(n.offset(0, -1, 0)) || ![-1, -2, -3].some((y) => this.solid(n.offset(0, y, 0)) && !this.isWater(n.offset(0, y + 1, 0)))) continue;
                if (!blks.every((q) => !this.solid(q) || (!this.isProtected(q) && b.digTime(this.at(q)) < 3000))) continue;
                this.log(`  walk stuck at ${f} (${this.noPathCount}x); stepping to ${n} instead of hopping`);
                for (const q of blks) if (this.solid(q)) { try { await withTimeout(b.dig(this.at(q), true), 3500, 'x'); } catch (_) {} }
                try { await b.lookAt(n.offset(0.5, 1.6, 0.5), true); b.setControlState('forward', true); b.setControlState('jump', true); await sleep(500); } finally { b.clearControlStates(); }
                break;
              }
            }
            if (this.pos.distanceTo(start) >= 1) continue;
          }
          await this.forceUnstick();
          if (this.pos.distanceTo(start) >= 1.5) { this.noPathCount = 0; continue; }
          throw new Error(`no path from ${f} (stuck ${this.noPathCount}x)`);
        }
        if (this.pos.distanceTo(start) >= 1.5) this.noPathCount = 0;
        return;
      } catch (e) {
        try { b.pathfinder.setGoal(null); } catch (_) {}
        // Some other routine gave the pathfinder a goal of its own (a reflex, a side job): this walk is still wanted. Whole farm
        // rounds ended here, 5 in 15 minutes.
        if (/goal was changed|Path was stopped/.test(e.message) && changed < 4 && Date.now() < until && !this.ended) {
          this.check(); changed++; T.record('body.goto.resumed', true, 0, String(b.pathfinder._by || '').slice(0, 100)); await sleep(250); await this.gate(); continue;
        }
        // No path, and the search ran out within a few cells: it stands on an island (a ledge, a perch, a pocket) and every
        // walk from here fails the same way: 16 pickups and four whole farm rounds in 35 s, then idle (QwenVoyager3, 26 Dec).
        // Once more with the rules loosened: forget failed steps, allow a longer drop, digging, and the costly ground.
        const mvI = b.pathfinder.movements, lpI = this._lastPath;
        if (/No path/.test(e.message) && !freed && mvI && lpI?.status === 'noPath' && lpI.visited <= 400 && Date.now() - lpI.at < 1500 && Date.now() < until && !this.ended && !(goal.isEnd && goal.isEnd(this.pos.floored()))) {
          freed = true; const p0 = this.pos.clone(), t0 = Date.now(), was = { maxDropDown: mvI.maxDropDown, canDig: mvI.canDig, scafoldingBlocks: mvI.scafoldingBlocks, liquidCost: mvI.liquidCost };
          this.islandDiag(lpI.visited, goal);
          let ok = false, why = '';
          // Afloat: the path search plans nothing up or down through water, so a flooded cave is always an island (life #702
          // drowned in one after 2 minutes of it). Swim to dry ground by a route of our own, then walk on from there.
          if (this.isWater(p0) || this.isWater(p0.offset(0, -0.4, 0))) {
            const route = this.landRoute(goal);
            if (route) { this.log(`  island: afloat; swimming ${route.length} cells to dry ground at ${route[route.length - 1]}`); const out = await this.swimRoute(route, 25000, true); this.check(); if (out && Date.now() < until) { freed = this._landSwims > 3; this._landSwims = (this._landSwims || 0) + 1; continue; } }
          }
          this._landSwims = 0;
          // A water hole under farmland: no jump with farmland overhead, and no digging beside the water it stands in. And up
          // from a pillar with only corners round it takes a sprint.
          Object.assign(was, { dontCreateFlow: mvI.dontCreateFlow, allowSprinting: mvI.allowSprinting });
          mvI.dontCreateFlow = false; mvI.allowSprinting = this.dim !== 'the_nether';
          const field = b.registry.blocksByName?.farmland?.id, hadField = mvI.blocksCantBreak?.delete(field);
          try {
            mvI.badSteps?.clear(); mvI.__relax = true; mvI.liquidCost = 2;
            mvI.maxDropDown = this.dim === 'the_nether' ? 3 : b.health >= 16 ? 6 : 4; mvI.canDig = mvI._canDig ?? true;
            if (this.dim !== 'the_nether' && mvI._scaffold) mvI.scafoldingBlocks = mvI._scaffold;
            await withTimeout(b.pathfinder.goto(goal), Math.min(20000, Math.max(3000, until - Date.now())), 'island walk'); ok = true;
          } catch (e2) { why = e2.message; try { b.pathfinder.setGoal(null); } catch (_) {} } finally { mvI.__relax = false; Object.assign(mvI, was); if (hadField) mvI.blocksCantBreak.add(field); }
          T.record('body.goto.island', ok, Date.now() - t0, `${lpI.visited} cells, moved ${Math.round(this.pos.distanceTo(p0))} ${why.slice(0, 40)}`);
          this.check();
          if (ok) return;
          if (this.pos.distanceTo(p0) >= 2 && Date.now() < until) continue; // off the island: the ordinary walk from here
        }
        if (/stuck in place\/dig loop/.test(e.message) && !retried && Date.now() < until && !this.ended) {
          retried = true;
          if (b.pathfinder.movements) b.pathfinder.movements.scafoldingBlocks = [];
          continue;
        }
        if ((this.fighting || Date.now() - this.lastFight < 1500) && Date.now() < until && !this.ended) continue; // a fight interrupted the walk
        throw e;
      } finally { clearInterval(watch); }
    }
  }
  /* Under water on a route that is moving and whose own next steps bring the head out with half the air to spare: the way through is shorter than the way back up. */
  soonOut() {
    const b = this.bot, air = b.oxygenLevel ?? 20, r = b.pathfinder?.route?.(), now = Date.now(), p = this.pos;
    if (air < 11 || b.pathfinder?.isMining?.() || b.pathfinder?.isBuilding?.()) { this._under = null; return false; }
    if (!r?.length) return false;
    const u = this._under; if (!u || now - u.seen > 1500 || p.distanceTo(u.p) > 0.6) this._under = { p: p.clone(), at: now, seen: now }; else { u.seen = now; if (now - u.at > 1500) return false; }
    let t = 0, q = p;
    for (const n of r.slice(0, 14)) {
      t += Math.hypot(n.x - q.x, n.z - q.z) * 0.45 + Math.abs(n.y - q.y) * 0.6; q = n; if (t > (air - 8) * 0.75) return false;
      const eye = this.at(new Vec3(n.x, n.y + 1.62, n.z)); if (eye && eye.boundingBox === 'empty' && !/water|bubble|kelp|seagrass/.test(eye.name) && !eye.getProperties?.()?.waterlogged) { if (this.due('soonOut', 5000)) T.record('body.soonOut', true, Math.round(t * 1000), ''); return true; }
    }
    return false;
  }
  near(p, r = 2, ms) { return this.goto(new goals.GoalNear(p.x, p.y, p.z, r), ms); }
  // Pathfinder can report a walk done without moving (QwenVoyager2 stood at -64,70,185 while unstick explore returned at once).
  async forceUnstick({ allowHard = false } = {}) {
    if (this.roomFight && Math.hypot(this.roomFight.x - this.pos.x, this.roomFight.z - this.pos.z) < 5) { await sleep(500); return false; } // it digs down: from the blaze room into a pit seven below, 17 minutes without a swing (life #730)
    const b = this.bot, p0 = this.pos.clone(), t0 = Date.now();
    try { if (b.currentWindow) b.closeWindow(b.currentWindow); } catch (_) {}
    try { b.pathfinder.setGoal(null); } catch (_) {}
    try { b.clearControlStates(); } catch (_) {}
    try { await this.syncWindow(); } catch (_) {}
    const f = this.pos.floored();
    this._unstickSpin = ((this._unstickSpin || 0) + 1) % 4;
    let sides = [0, 1, 2, 3].map((i) => SIDES[(this._unstickSpin + i) % 4]);
    if (this._lastUnstickFrom && Date.now() - this._lastUnstickFrom.at < 15000) {
      const prev = this._lastUnstickFrom.p;
      sides = [...sides].sort(([ax, az], [bx, bz]) => {
        const aPrev = f.x + ax === prev.x && f.z + az === prev.z ? 1 : 0;
        const bPrev = f.x + bx === prev.x && f.z + bz === prev.z ? 1 : 0;
        return aPrev - bPrev;
      });
    }
    // 'open step' carried farmers 7 blocks down into the caves under the farm (650 ms of jump+forward overshot the cell
    // and went off the ledge beyond): 540 stuck events in three pockets in 13 h. A step lands on the cell, at most 2 down.
    const safeSide = (n) => {
      if (this.isLava(n) || this.isLava(n.offset(0, 1, 0)) || this.lavaNear(n)) return false;
      if (this.stillWater(n.offset(0, -1, 0))) return true;
      return [1, 2].some((d) => this.solid(n.offset(0, -d, 0)) && !this.isLava(n.offset(0, -d, 0)));
    };
    const stepToward = async (n) => {
      const c = n.offset(0.5, 0, 0.5), wet = this.isWater(this.pos) || this.isWater(this.pos.offset(0, 1, 0));
      try {
        await b.lookAt(n.offset(0.5, 1.6, 0.5), true);
        b.setControlState('jump', wet); b.setControlState('forward', true);
        // Stop on the cell, or after one block of travel: walking on past a missed centre is how a step 'to' a safe cell
        // ended 7 blocks down in the cell beyond (QwenVoyager3, (-98, 42, 210), dead at 22:00).
        const dirx = Math.sign(n.x - f.x), dirz = Math.sign(n.z - f.z);
        for (let i = 0; i < 14; i++) { await sleep(50); if (Math.hypot(this.pos.x - c.x, this.pos.z - c.z) < 0.4 || (this.pos.x - p0.x) * dirx + (this.pos.z - p0.z) * dirz >= 1.0) break; }
      } finally { try { b.clearControlStates(); } catch (_) {} }
      await sleep(200);
      return this.pos.distanceTo(p0) >= 1.5;
    };
    const finishMoved = (tag) => {
      this._lastUnstickFrom = { p: f.clone(), at: Date.now() };
      this.noPathCount = 0;
      this.log(`  force unstick: ${tag} to ${this.pos.floored()}`);
      T.record('body.forceUnstick', true, Date.now() - t0, tag);
      return true;
    };
    // Pass 1: step onto any already-open, drop-safe neighbor without digging.
    for (const [dx, dz] of sides) {
      const n = f.offset(dx, 0, dz);
      if (this.solid(n) || this.solid(n.offset(0, 1, 0)) || !safeSide(n)) continue;
      if (await stepToward(n)) return finishMoved('open step');
    }
    // Pass 2: dig through safe, soft neighbors (including leaves; stone when allowHard) within cap.
    const maxDigMs = allowHard ? 12000 : 5000, capMs = allowHard ? 32000 : 15000;
    const skip = /bedrock|obsidian|chest|portal|spawner|farmland|wheat|crafting_table|furnace/;
    const canDigUnstick = (q) => {
      const blk = this.at(q);
      if (!blk || blk.boundingBox !== 'block' || this.isProtected(q) || skip.test(blk.name || '')) return false;
      if (this.lavaNear(q) || this.wetNear(q)) return false;
      const tl = this.toolFor(blk);
      const dt = blk.digTime ? blk.digTime(tl?.type ?? null, false, false, false, [], b.entity?.effects) : (b.digTime?.(blk) ?? 500);
      return Number.isFinite(dt) && dt <= maxDigMs;
    };
    for (const [dx, dz] of sides) {
      if (Date.now() - t0 > capMs) break;
      const n = f.offset(dx, 0, dz);
      if (!safeSide(n)) continue;
      for (const q of [f.offset(0, 2, 0), n.offset(0, 1, 0), n]) {
        if (Date.now() - t0 > capMs) break;
        if (!canDigUnstick(q)) continue;
        try { await this.dig(this.at(q), { force: true, overDrop: true }); } catch (_) { this.check(); }
      }
      if (await stepToward(n)) return finishMoved('dug step');
    }
    // Pass 3: when escalated (allowHard), carve a 1-block step-up breakout.
    if (allowHard) {
      for (const [dx, dz] of sides) {
        if (Date.now() - t0 > capMs) break;
        const base = f.offset(dx, 0, dz), n = f.offset(dx, 1, dz);
        if (!this.solid(base) || this.isLava(base) || this.lavaNear(n) || this.wetNear(n)) continue;
        const cells = [f.offset(0, 2, 0), n.offset(0, 1, 0), n];
        if (!cells.every((q) => !this.solid(q) || canDigUnstick(q))) continue;
        for (const q of cells) {
          if (Date.now() - t0 > capMs) break;
          if (!this.solid(q)) continue;
          try { await this.dig(this.at(q), { force: true, overDrop: true }); } catch (_) { this.check(); }
        }
        if (await stepToward(n)) return finishMoved('stepped up');
      }
    }
    const moved = this.pos.distanceTo(p0) >= 1.5;
    if (moved) this._lastUnstickFrom = { p: f.clone(), at: Date.now() };
    T.record('body.forceUnstick', moved, Date.now() - t0, moved ? '' : 'stuck');
    return moved;
  }

  toolHelps(tool, block) {
    if (!tool || !block) return false;
    if (block.harvestTools && block.harvestTools[tool.type]) return true;
    if (typeof block.digTime === 'function') {
      const eff = this.bot?.entity?.effects || [];
      const handMs = block.digTime(null, false, false, false, [], eff);
      const toolMs = block.digTime(tool.type, false, false, false, [], eff);
      return Number.isFinite(toolMs) && toolMs < handMs;
    }
    return true;
  }
  async spareToolFor(block) { /* never wear a pickaxe/sword/axe on dirt, grass, sand or leaves when bare hand is just as fast */
    const b = this.bot, held = b?.heldItem;
    if (!held || !DURABLE_TOOL.test(held.name || '') || this.toolHelps(held, block)) return;
    const inv = typeof b.inventory?.items === 'function' ? b.inventory.items() : [];
    const nonTool = inv.filter((i) => !DURABLE_TOOL.test(i.name || '')).sort((a, c) => ((c.slot ?? 0) >= 36) - ((a.slot ?? 0) >= 36))[0];
    if (nonTool && typeof b.equip === 'function') { try { await withTimeout(b.equip(nonTool, 'hand'), 1500, 'sparing tool'); } catch (_) {} }
    else if (typeof b.unequip === 'function') { try { await withTimeout(b.unequip('hand'), 1500, 'sparing tool'); } catch (_) {} }
  }
  toolFor(block) { // only a tool that actually speeds up or is required to harvest this block (never a pickaxe on dirt)
    if (!block) return null;
    const t = (this.bot.fastestTool || this.bot.pathfinder.bestHarvestTool)(block);
    return t && DURABLE_TOOL.test(t.name) && this.toolHelps(t, block) ? t : null;
  }
  // Blocks that must stand (the refuge walls or under a teammate's feet), unless the dig says it may (the refuge's own door).
  // Work done in place: blocks dug or placed at distinct spots in the last minute. Standing still while harvesting or
  // walling is not being stuck (Mindcraft's unstuck mode and AltoClef's MovementProgressChecker both count dig progress
  // as progress); digging and re-placing one block over and over is one spot, so a loop does not count.
  noteWork(p) { if (!p) return; const now = Date.now(); this.workLog = (this.workLog || []).filter((w) => now - w.at < 60000); this.workLog.push({ k: `${p.x},${p.y},${p.z}`, at: now }); if (this.workLog.length > 200) this.workLog.shift(); }
  workSpots() { const now = Date.now(); return new Set((this.workLog || []).filter((w) => now - w.at < 60000).map((w) => w.k)).size; }
  // Placed by a swarm bot and still that block (dirt that grew grass counts): not material to dig up.
  placedByUs(p) { if (!p) return false; const e = PLACED.get(`${this.dim}:${p.x},${p.y},${p.z}`); if (!e) return false; const now = this.at(p)?.name; return !!now && (now === e.n || (e.n === 'dirt' && /^(grass_block|farmland|coarse_dirt)$/.test(now))); }
  isProtected(p) { if (this.swarm?.nearTeammateFoot?.(this.dim, p, this.bot?.username)) return true; const fp = this.mem?.farmPerimeter; if (fp && p && this.dim === 'overworld' && Math.max(Math.abs(p.x - fp.cx), Math.abs(p.z - fp.cz)) === fp.r && Math.abs(p.y - fp.cy) <= 14 && /_fence$|_fence_gate$/.test(this.at(p)?.name || '')) return true; const fw = this.mem?.farmWell; if (fw && p && this.dim === 'overworld' && p.x >= fw.x - 1 && p.x <= fw.x + 2 && p.z >= fw.z - 1 && p.z <= fw.z + 2 && p.y >= fw.y - 1 && p.y <= fw.y) return true; if (p && this.dim === 'overworld' && (this.mem?.farmWater || []).some((w) => w && w.x === p.x && w.z === p.z && (p.y === w.y || p.y === w.y - 1))) return true; if (p && this.dim === 'overworld' && (typeof this.bot?.blockAt === 'function' || this.at !== Body.prototype.at)) { const wb = this.at(p), wp = wb?.getProperties?.(); if (wb && /_(leaves|slab)$/.test(wb.name || '') && (wp?.waterlogged === true || wp?.waterlogged === 'true')) return true; } const r = this.mem?.refuge; if (!r || !p || this.dim !== 'overworld') return false; const dx = p.x - r.x, dy = p.y - r.y, dz = p.z - r.z; const f = this.pos.floored(); if (f.x === r.x && f.y === r.y && f.z === r.z && dx === 1 && dz === 0 && (dy === 0 || dy === 1)) return false; /* inside it (a restart mid-exit): the door may open */ return Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && dy >= -1 && dy <= 2 && Math.abs(dx) + Math.abs(dz) <= 1; }
  // Amanatides & Woo voxel DDA from `from` to `to` with strict corner occlusion (no 1-pixel diagonal slips).
  firstSolidOnRay(from, to, targetPos = null) {
    const target = targetPos ? targetPos.floored() : null;
    let cx = Math.floor(from.x), cy = Math.floor(from.y), cz = Math.floor(from.z);
    const tx = Math.floor(to.x), ty = Math.floor(to.y), tz = Math.floor(to.z);
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const tDeltaX = stepX ? Math.abs(1 / dx) : Infinity;
    const tDeltaY = stepY ? Math.abs(1 / dy) : Infinity;
    const tDeltaZ = stepZ ? Math.abs(1 / dz) : Infinity;
    let tMaxX = stepX > 0 ? (cx + 1 - from.x) / dx : stepX < 0 ? (from.x - cx) / -dx : Infinity;
    let tMaxY = stepY > 0 ? (cy + 1 - from.y) / dy : stepY < 0 ? (from.y - cy) / -dy : Infinity;
    let tMaxZ = stepZ > 0 ? (cz + 1 - from.z) / dz : stepZ < 0 ? (from.z - cz) / -dz : Infinity;
    const isBlocker = (v) => (!target || !v.equals(target)) && this.solid(v);
    const maxSteps = Math.ceil(Math.hypot(dx, dy, dz) * 3) + 4;
    for (let i = 0; i < maxSteps; i++) {
      if (cx === tx && cy === ty && cz === tz) return null;
      const tMin = Math.min(tMaxX, tMaxY, tMaxZ);
      if (!Number.isFinite(tMin) || tMin > 1 + 1e-6) return null;
      const advX = Math.abs(tMaxX - tMin) <= 1e-6 && stepX !== 0;
      const advY = Math.abs(tMaxY - tMin) <= 1e-6 && stepY !== 0;
      const advZ = Math.abs(tMaxZ - tMin) <= 1e-6 && stepZ !== 0;
      const ties = (advX ? 1 : 0) + (advY ? 1 : 0) + (advZ ? 1 : 0);
      // Guard diagonal corner slips: if stepping on multiple axes simultaneously, check every orthogonal neighbor first.
      if (ties >= 2) {
        if (advX) { const v = new Vec3(cx + stepX, cy, cz); if (isBlocker(v)) return v; }
        if (advY) { const v = new Vec3(cx, cy + stepY, cz); if (isBlocker(v)) return v; }
        if (advZ) { const v = new Vec3(cx, cy, cz + stepZ); if (isBlocker(v)) return v; }
      }
      if (advX) { cx += stepX; tMaxX += tDeltaX; }
      if (advY) { cy += stepY; tMaxY += tDeltaY; }
      if (advZ) { cz += stepZ; tMaxZ += tDeltaZ; }
      const cur = new Vec3(cx, cy, cz);
      if (target && cur.equals(target)) return null;
      if (this.solid(cur)) return cur;
    }
    return null;
  }
  exposedFace(p) {
    const tp = p.floored();
    return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
      .some(([nx, ny, nz]) => !this.solid(tp.offset(nx, ny, nz)));
  }
  clearFace(p) {
    const tp = p.floored(), feet = this.pos.floored(), head = feet.offset(0, 1, 0), eye = this.pos.offset(0, 1.62, 0);
    const manhattan = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z);
    if (manhattan(tp, feet) === 1 || manhattan(tp, head) === 1) return true;
    const dx = tp.x - feet.x, dz = tp.z - feet.z;
    if (Math.abs(dx) === 1 && Math.abs(dz) === 1 && Math.abs(tp.y - feet.y) <= 1) {
      if (this.solid(feet.offset(dx, tp.y - feet.y, 0)) && this.solid(feet.offset(0, tp.y - feet.y, dz))) return false;
      if (this.solid(feet.offset(dx, 0, 0)) && this.solid(feet.offset(0, 0, dz)) && this.solid(head.offset(dx, 0, 0)) && this.solid(head.offset(0, 0, dz))) return false;
    }
    for (const [nx, ny, nz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      if (this.solid(tp.offset(nx, ny, nz))) continue;
      const fp = tp.offset(0.5 + nx * 0.49, 0.5 + ny * 0.49, 0.5 + nz * 0.49);
      if ((eye.x - fp.x) * nx + (eye.y - fp.y) * ny + (eye.z - fp.z) * nz <= -0.05) continue;
      if (this.firstSolidOnRay(eye, fp, tp) === null) return true;
    }
    return false;
  }
  canBreachBlock(q, avoid = []) {
    if (!q || !this.solid(q)) return false;
    const p = q.floored(), blk = this.at(p);
    if (!blk || this.isProtected(p) || this.lavaNear(p) || this.wetNear(p)) return false;
    if (avoid.some((a) => { if (!a) return false; const v = a.floored ? a.floored() : a; return v.x === p.x && v.y === p.y && v.z === p.z; })) return false;
    if (/bedrock|obsidian|spawner|chest|furnace|crafting_table|portal|_bed$|_door$|_fence|_gate$|farmland|wheat/.test(blk.name || '')) return false;
    if (/gravel|sand|powder/.test(this.at(p.offset(0, 1, 0))?.name || '')) return false;
    const tl = this.toolFor(blk);
    if (blk.harvestTools && !(tl && blk.harvestTools[tl.type])) return false;
    const dt = blk.digTime ? blk.digTime(tl?.type ?? null, false, false, false, [], this.bot.entity?.effects) : (this.bot.digTime?.(blk) ?? 500);
    return Number.isFinite(dt) && dt <= 6000;
  }
  async breachTo(targetPos, { maxBreaches = 2, avoid = [], needWalkable = false } = {}) {
    const tp = targetPos.floored(), t0 = Date.now();
    let breached = 0;
    const pickPinchBlocker = () => {
      const feet = this.pos.floored(), dx = tp.x - feet.x, dz = tp.z - feet.z;
      if (Math.abs(dx) < 1 || Math.abs(dz) < 1) return null;
      const s1 = feet.offset(Math.sign(dx), 0, 0), s2 = feet.offset(0, 0, Math.sign(dz));
      const blocked1 = this.solid(s1) || this.solid(s1.offset(0, 1, 0));
      const blocked2 = this.solid(s2) || this.solid(s2.offset(0, 1, 0));
      if (!blocked1 || !blocked2) return null;
      for (const s of [s1, s2]) {
        const pair = [s, s.offset(0, 1, 0)].filter((q) => this.solid(q) && !q.equals(tp));
        if (pair.length && pair.every((q) => this.canBreachBlock(q, avoid))) return pair[0];
      }
      return null;
    };
    while (breached < maxBreaches) {
      const eye = this.pos.offset(0, 1.62, 0);
      let blocker = this.firstSolidOnRay(eye, tp.offset(0.5, 0.5, 0.5), tp);
      if (!blocker && needWalkable) blocker = pickPinchBlocker();
      if (!blocker) { if (!needWalkable && this.clearFace(tp)) break; if (!needWalkable) { blocker = this.firstSolidOnRay(eye, tp.offset(0.5, 0.5, 0.5), tp); } if (!blocker) break; }
      if (!needWalkable && this.clearFace(tp)) break;
      if (blocker.equals(tp) || !this.canBreachBlock(blocker, avoid)) {
        if (breached > 0) T.record('body.breachTo', false, Date.now() - t0, `blocked at ${blocker.x},${blocker.y},${blocker.z}`);
        return false;
      }
      await this.dig(this.at(blocker));
      breached++;
      if (needWalkable) {
        const pair = blocker.y === this.pos.floored().y ? blocker.offset(0, 1, 0) : blocker.offset(0, -1, 0);
        if (!pair.equals(tp) && this.solid(pair) && this.canBreachBlock(pair, avoid) && breached < maxBreaches + 1) {
          await this.dig(this.at(pair));
          breached++;
        }
      }
    }
    const ok = needWalkable ? breached > 0 : this.clearFace(tp);
    if (breached > 0) T.record('body.breachTo', ok, Date.now() - t0, `breached ${breached}`);
    return ok;
  }
  async harvestDig(block, { allowBreach = true, maxBreaches = 2, avoid = [], ...digOpts } = {}) {
    if (!block) return;
    const p = block.position.floored();
    if (p.offset(0.5, 0.5, 0.5).distanceTo(this.pos.offset(0, 1.6, 0)) > 4.6) await this.near(p, 2, 45000);
    if (!this.clearFace(p)) {
      if (!allowBreach) throw new Error(`${block.name} at ${p} is behind a wall`);
      const ok = await this.breachTo(p, { maxBreaches, avoid });
      // Refusing here cost the runner 109 min in 13 h ('cannot reach raw_iron', 16 times): the ore was in reach, just
      // not in clear sight. Dig it anyway; _takeDrop breaches to a drop stuck behind a wall.
      T.record('body.harvestDig.blind', ok, 0, ok ? '' : 'breach failed; dug anyway');
      if (!ok) this.log(`  ${block.name} at ${p} is behind a wall; digging it anyway and fetching the drop`);
    }
    return this.dig(this.at(p) || block, digOpts);
  }
  async dig(block, { force = false, overDrop = false, door = false } = {}) {
    await this.gate();
    const b = this.bot, p = block.position;
    if (!door && this.isProtected(p)) throw new Error(`${block.name} at ${p} is part of the refuge`);
    block = b.blockAt(p);
    if (!block || (block.boundingBox === 'empty' && !force)) return;
    if (p.offset(0.5, 0.5, 0.5).distanceTo(this.pos.offset(0, 1.6, 0)) > 4.6) await this.near(p, 2, 45000);
    // The server ignores a dig from out of reach, and the client still shows the block gone: 'mined' netherrack 20
    // blocks off for a minute and got nothing.
    if (p.offset(0.5, 0.5, 0.5).distanceTo(this.pos.offset(0, 1.6, 0)) > 5.2) throw new Error(`${block.name} at ${p} is out of reach`);
    // Digging the block it stands on over a hollow drops it into the cave below (a 9-block fall mining iron): step aside first.
    const feet = this.pos.floored();
    if (!overDrop && p.x === feet.x && p.z === feet.z && p.y === feet.y - 1 && [1, 2, 3].some((d) => this.at(p.offset(0, -d, 0))?.boundingBox === 'empty')) {
      const side = SIDES.map(([x, z]) => feet.offset(x, 0, z)).find((c) => this.solid(c.offset(0, -1, 0)) && !this.solid(c) && !this.solid(c.offset(0, 1, 0)) && !this.isLava(c.offset(0, -1, 0)));
      if (!side) throw new Error(`${block.name} under its feet has a drop below and nowhere to step aside`);
      try { await withTimeout(b.pathfinder.goto(new goals.GoalBlock(side.x, side.y, side.z)), 6000, 'stepping aside'); } catch (_) { try { b.pathfinder.setGoal(null); } catch (_) {} }
      if (this.pos.floored().equals(feet)) throw new Error(`could not step off the ${block.name} above a drop`);
    }
    for (let i = 0; i < 3; i++) {
      await this.gate();
      block = b.blockAt(p); if (!block || /air/.test(block.name)) return;
      const tool = this.toolFor(block);
      if (tool) await this.equip(tool); else await this.spareToolFor(block);
      const t = b.digTime(block);
      if (!Number.isFinite(t)) throw new Error(`cannot break ${block.name}`);
      if (t > (this.slowDigOk ? 3300000 : 45000)) { T.record('loop.guard:digTime', false, t, block.name); if (this.due('slowDigLog', 60000)) { const e = b.entity; this.log(`  slow dig: ${block.name} ${Math.round(t / 1000)} s with ${b.heldItem?.name || 'hand'}; onGround=${e.onGround} inWater=${!!e.isInWater} eyesWet=${this.isWater(this.pos.offset(0, 1.62, 0))} effects=${Object.values(e.effects || {}).map((x) => (b.registry.effects?.[x.id]?.name || x.id) + ':' + x.amplifier).join(',') || 'none'} picks=${this.items().filter((i) => /_pickaxe$/.test(i.name)).map((i) => i.name).join(',') || 'none'}`); } throw new Error(`${block.name} would take ${Math.round(t / 1000)} s to break`); }
      // Ore or hard stone by hand wastes minutes and drops nothing: refuse non-forced >3.5s digs without a harvest tool.
      const hasHarvest = !block.harvestTools || b.inventory.items().some((it) => block.harvestTools[it.type]);
      // ...but an ore in the way of a shaft with a pickaxe too weak to drop it (copper under a wooden pickaxe) failed the
      // whole speedrun three times running: with any pickaxe in hand, break it in under 12 s and move on.
      const clearable = /_ore$/.test(block.name) && t <= 12000 && b.inventory.items().some((it) => /_pickaxe$/.test(it.name));
      if (!hasHarvest && !clearable && (/_ore$/.test(block.name) || (!force && t > 3500))) throw new Error(`no tool for ${block.name}`);
      const type = block.type;
      try { await withTimeout(b.dig(block, true), t + 6000, `digging ${block.name}`); } catch (e) { if (!/abort/i.test(e.message) || i === 2) throw e; await sleep(400); }
      if (b.blockAt(p)?.type !== type) {
        this.lastDigAt = Date.now(); this.lastWorkAt = Date.now(); this.noteWork(p);
        this.recentDigs = (this.recentDigs || []).filter((d) => Date.now() - d.at < 15000).concat([{ p: p.clone(), name: block.name, at: Date.now() }]).slice(-12);
        return;
      }
    }
  }
  async collect(dist = 6, ms = 9000, { want = null, points = null } = {}) {
    const until = Date.now() + ms, tries = new Map(), gone = new Set(), waitedFall = new Set();
    const recent = (this.recentDigs || []).filter((d) => Date.now() - d.at < 10000);
    const pts = points?.length ? points : recent.map((d) => d.p);
    if (recent.length && Date.now() - recent[recent.length - 1].at < 450) await sleep(250);
    let walkedPt = false, settled = false, pickedAny = false;
    while (Date.now() < until) {
      await this.gate();
      const d = this._pickDrop({ pts, dist, ptRadius: 3.5, ptMaxDist: dist + 2, want, gone });
      if (d) { pickedAny = true; await this._takeDrop(d, tries, gone, waitedFall); continue; }
      if (!settled && recent.length && Date.now() - recent[recent.length - 1].at < 1500) {
        settled = true; await sleep(350); continue;
      }
      if (!walkedPt && pts.length && (want || (!pickedAny && recent.length && Date.now() - recent[recent.length - 1].at < 3500))) {
        walkedPt = true;
        const pt = pts.filter((q) => !this.lavaNear(q) && !this.isWater(q) && q.offset(0.5, 0.5, 0.5).distanceTo(this.pos) > 1.8 && q.offset(0.5, 0.5, 0.5).distanceTo(this.pos) < dist + 2).sort((a, b) => a.distanceTo(this.pos) - b.distanceTo(this.pos))[0];
        if (pt) {
          const wp = (this.solid(pt) && !this.solid(pt.offset(0, 1, 0))) ? pt.offset(0, 1, 0) : pt;
          try { await this.near(wp, 1, 3500); await sleep(250); } catch (e) { this.check(); }
          continue;
        }
      }
      break;
    }
    const hasTemp = (this._tempDropped || []).some((t) => t.dim === this.dim && Date.now() - t.at < 240000);
    if (!this._tidying && hasTemp && (this.bot.inventory.emptySlotCount?.() ?? 20) <= 3) {
      const needPlanks = (this.find('crafting_table') || this.blocks(['crafting_table'], 20, 1).length) ? 8 : 12;
      if (this.find('chest') || this.count('planks') + this.count('log') * 4 >= needPlanks) {
        await this.tidy({ force: true });
      }
    }
  }
  // Go and pick up what the blocks just broken at `points` dropped: wanted items first, each walked to (twice at most),
  // and one caught on leaves knocked down by breaking the leaf under it. A sweep of the nearest item once chased sticks over logs.
  async gatherDrops(points, ms = 8000, { want = null } = {}) {
    const until = Date.now() + ms, tries = new Map(), gone = new Set(), waitedFall = new Set();
    await sleep(500);
    while (Date.now() < until) {
      await this.gate();
      const d = this._pickDrop({ pts: points, dist: 0, ptRadius: 6, ptMaxDist: 20, want, gone });
      if (!d) return;
      await this._takeDrop(d, tries, gone, waitedFall);
    }
  }
  async placeAt(p, name) {
    await this.gate();
    const b = this.bot;
    if (this.solid(p)) { if (this.match(name)(this.at(p).name)) return; await this.dig(this.at(p)); }
    // Leaves, a sapling or a flower in the cell take no block: the refuge roof stayed open under the leaves of a tree
    // grown at spawn ("could not place dirt" nine times).
    else if (this.at(p) && !/^(air|cave_air|void_air|water|lava|short_grass|tall_grass|fern|snow)$/.test(this.at(p).name)) { try { await this.dig(this.at(p), { force: true }); } catch (e) { this.check(); } }
    if (!this.find(name)) throw new Error(`no ${name} to place`);
    if (p.offset(0.5, 0.5, 0.5).distanceTo(this.pos.offset(0, 1.6, 0)) > 4.3) await this.near(p, 3, 30000);
    // Its own body half over the cell from the next one (a 0.6-wide box) blocks the block too: a refuge wall cell failed
    // three times running and the refuge was given up. Step clear when the box overlaps, not only when standing in it.
    const overlaps = () => { const q = this.pos; return Math.abs(q.x - (p.x + 0.5)) < 0.8 && Math.abs(q.z - (p.z + 0.5)) < 0.8 && p.y > q.y - 1 && p.y < q.y + 1.8; };
    if (overlaps()) { try { await this.goto(new goals.GoalInvert(new goals.GoalNear(p.x, p.y, p.z, 1.5)), 8000); } catch (e) { this.check(); } }
    let why = '';
    for (const [x, y, z] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const ref = this.at(p.offset(x, y, z));
      if (ref?.boundingBox !== 'block') continue;
      await this.gate();
      await this.equip(this.find(name));
      try { await withTimeout(b.placeBlock(ref, new Vec3(-x, -y, -z)), 6000, 'placing'); } catch (e) { why = e.message.slice(0, 60); }
      await sleep(200);
      if (this.match(name)(this.at(p)?.name || '')) { this.lastWorkAt = Date.now(); this.noteWork(p); return; }
    }
    const ent = Object.values(b.entities).find((e) => e !== b.entity && e.position && Math.abs(e.position.x - (p.x + 0.5)) < 0.9 && Math.abs(e.position.z - (p.z + 0.5)) < 0.9 && e.position.y > p.y - 2 && e.position.y < p.y + 1);
    throw new Error(`could not place ${name} at ${p} (holds ${this.at(p)?.name}${overlaps() ? ', overlapping us' : ''}${ent ? `, ${ent.name || ent.type} in it` : ''}${why ? `; ${why}` : ''})`);
  }
  async placeNear(name, { clearAbove = name === 'chest' } = {}) { // on the ground next to the bot
    const f = this.pos.floored(), eye = this.pos.offset(0, 1.6, 0), spots = [];
    for (let r = 1; r <= 3; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (const y of [0, 1, -1]) if (Math.max(Math.abs(x), Math.abs(z)) === r) {
      const p = f.offset(x, y, z);
      if (!this.solid(p) && !this.isWater(p) && !this.isLava(p) && this.solid(p.offset(0, -1, 0)) && (!clearAbove || !this.solid(p.offset(0, 1, 0))) && p.offset(0.5, 0.5, 0.5).distanceTo(eye) < 4.5) spots.push(p);
    }
    const vis = (p) => { try { return this.bot.canSeeBlock(this.at(p.offset(0, -1, 0))) ? 0 : 1; } catch (_) { return 1; } };
    spots.sort((a, b) => vis(a) - vis(b) || a.distanceTo(this.pos) - b.distanceTo(this.pos));
    let tries = 0;
    for (const p of spots) {
      if (++tries > 10) break;
      try { await this.placeAt(p, name); return this.at(p); } catch (e) { this.check(); if (/sync/.test(e.message)) throw e; }
    }
    for (const [x, z] of SIDES) { // underground with no room: dig a pocket beside the feet
      const p = f.offset(x, 0, z), up = p.offset(0, 1, 0);
      if (!this.solid(p) || !this.solid(p.offset(0, -1, 0)) || /bedrock|obsidian|spawner|chest/.test(this.at(p)?.name || '') || this.lavaNear(p) || this.wetNear(p)) continue;
      if (clearAbove && (this.isProtected(up) || /bedrock|obsidian|spawner|chest/.test(this.at(up)?.name || '') || this.lavaNear(up) || this.wetNear(up))) continue;
      try { if (clearAbove && this.solid(up)) await this.dig(this.at(up)); await this.dig(this.at(p)); await this.placeAt(p, name); return this.at(p); } catch (e) { this.check(); }
    }
    for (const [x, z] of SIDES) { // eye-level pocket fallback when feet-level is open or unreachable
      const p = f.offset(x, 1, z);
      if (clearAbove && this.solid(p.offset(0, 1, 0))) continue;
      if (!this.solid(p) || !this.solid(f.offset(x, 0, z)) || /bedrock|obsidian|spawner|chest/.test(this.at(p)?.name || '') || this.lavaNear(p) || this.wetNear(p)) continue;
      try { await this.dig(this.at(p)); await this.placeAt(p, name); return this.at(p); } catch (e) { this.check(); }
    }
    throw new Error(`no room to place ${name}`);
  }

  // ---- combat ----
  // Still water is a floor to land in; falling water (a waterfall's column) is not.
  stillWater(p) { const b = this.at(p); return !!b && b.name === 'water' && Number(b.getProperties().level ?? b.metadata) === 0; }
  safeStep(dir, yaw = null, far = false) { // far: as far as a sprinting jump carries it // no cliff or lava one step ahead (dir 1) or behind (-1); yaw: along that heading instead
    const y = yaw ?? this.bot.entity.yaw;
    // Sprinting carries it past the first block; two samples stepped over a 1x1 shaft hole between them, and running from a
    // creeper it dropped 37 blocks down it into the cave under spawn (life #221). Every half block, and a little to each side.
    const sx = Math.cos(y) * 0.35, sz = -Math.sin(y) * 0.35;
    for (const [r, k] of [[0.7, 0], [1.2, 0], [1.7, 0], [2.3, 0], [1.2, 1], [1.2, -1], [1.7, 1], [1.7, -1], ...(far ? [[2.9, 0], [3.5, 0], [4.1, 0]] : [])]) {
      const q = this.pos.offset(-Math.sin(y) * r * dir + sx * k, 0, -Math.cos(y) * r * dir + sz * k).floored();
      let ok = false;
      // Thorny or burning blocks too: running from a creeper through a berry patch took it from 20 health to 3.
      if (/^(sweet_berry_bush|cactus|magma_block|campfire|soul_campfire|fire|soul_fire|powder_snow|wither_rose)$/.test(this.at(q)?.name || '') || /^(cactus|magma_block|campfire|soul_campfire)$/.test(this.at(q.offset(0, -1, 0))?.name || '')) return false;
      for (let d = 0; d <= 4; d++) { const c = q.offset(0, -d, 0); if (this.isLava(c) || this.isLava(c.offset(0, 1, 0))) return false; if (d > 0 && (this.solid(c) || this.stillWater(c))) { ok = true; break; } }
      if (!ok) return false;
    }
    return true;
  }
  mobBox(mob) {
    let w = mob?.width || 0.6, h = mob?.height || 1.8;
    if (/^(magma_cube|slime)$/.test(mob?.name || '')) {
      const rawSz = Number(mob.metadata?.[16]);
      const sz = (Number.isInteger(rawSz) && rawSz >= 1 && rawSz <= 16) ? rawSz : (h > 1.5 || w > 1.5) ? 4 : 2;
      w = Math.max(w, 0.52 * sz);
      h = Math.max(h, 0.52 * sz);
    }
    return { w, h, halfW: w * 0.5 };
  }
  mobReachInfo(mob) {
    const box = this.mobBox(mob), p = this.pos, m = mob.position;
    const eyeX = p.x, eyeY = p.y + 1.62, eyeZ = p.z;
    const cx = Math.max(m.x - box.halfW, Math.min(eyeX, m.x + box.halfW));
    const cy = Math.max(m.y, Math.min(eyeY, m.y + box.h));
    const cz = Math.max(m.z - box.halfW, Math.min(eyeZ, m.z + box.halfW));
    const eyeSurfD = Math.hypot(eyeX - cx, eyeY - cy, eyeZ - cz);
    const hDist = Math.hypot(m.x - p.x, m.z - p.z);
    const bodyGap = Math.max(0, hDist - box.halfW - 0.3);
    return { box, eyeSurfD, hDist, bodyGap };
  }
  async fight(mob, { ms = 25000, flee = 7, leash = 24, commit = false, hold = false } = {}) { // hold: do not move, hit what comes into reach
    const b = this.bot, t0 = Date.now(), from = this.pos.clone(), w = this.weapon(), h0 = b.health;
    if (w) { try { await withTimeout(b.equip(w, 'hand'), 3000, 'weapon'); } catch (_) {} }
    if (b.inventory.slots[45]?.name !== 'shield') { const sh = this.find('shield'); if (sh) { try { await withTimeout(b.equip(sh, 'off-hand'), 2000, 'shield'); } catch (_) {} } }
    const held = () => b.heldItem?.name || '';
    const cooldown = /_axe/.test(held()) ? 1050 : /sword/.test(held()) ? 640 : /pickaxe/.test(held()) ? 840 : 260;
    const shield = () => b.inventory.slots[45]?.name === 'shield';
    let lastHit = 0, blocking = false, swings = 0, landed = 0, hits = 0, kills = 0, inReachMs = 0, tickAt = Date.now();
    let lastProgressAt = Date.now(), lastPos = this.pos.clone(), lastD = mob.position.distanceTo(this.pos);
    let pushAt = Date.now(), pushPos = this.pos.clone(), roundUntil = 0; // pressed against a block: walk round it
    const onHurt = (e) => { this.sawHurt = true; if (e.id === mob.id) { landed++; hits++; } };
    const struck = new Set(), onDead = (e) => { if (struck.delete(e.id)) kills++; }; // the mob in hand changes mid-fight
    b.on('entityHurt', onHurt); b.on('entityDead', onDead);
    const raise = (on) => { if (!shield() || on === blocking) return; blocking = on; try { if (on) b.activateItem(true); else b.deactivateItem(); } catch (_) {} };
    const go = (o) => { for (const k of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) b.setControlState(k, !!o[k]); };
    const NIGHT_PACK = /^(zombie|husk|drowned|zombie_villager|skeleton|stray|bogged|parched)$/;
    // Flanking: it fought the one mob in front while a second walked round behind (multi-mob combat: ~120 deaths, creepers
    // arriving mid-fight 54). Each tick: hit whatever is in reach (a close creeper first, to knock it back), step so
    // every mob stays in front, and when the target dies take the next one rather than turn its back on it.
    let flankLogged = 0, retargets = 0, creeperHitAt = 0, chaseMs = 0;
    const moveToward = (hx, hz) => { // walk along an absolute heading while still facing the target
      const y = b.entity.yaw, f = -hx * Math.sin(y) - hz * Math.cos(y), r = hx * Math.cos(y) - hz * Math.sin(y);
      for (const k of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) b.setControlState(k, false);
      b.setControlState('forward', f > 0.38); b.setControlState('back', f < -0.38); b.setControlState('right', r > 0.38); b.setControlState('left', r < -0.38);
      b.setControlState('jump', !!b.entity.isCollidedHorizontally);
    };
    const swingAt = async (target, aimY) => {
      const wasUp = blocking;
      if (wasUp) { raise(false); await sleep(50); } /* 1 tick so server processes shield drop before swing; never drop 180 ms early */
      if (w && held() !== w.name) { raise(false); try { await withTimeout(b.equip(w, 'hand'), 2000, 'weapon'); } catch (_) {} }
      await b.lookAt(target.position.offset(0, aimY, 0), true);
      b.attack(target); struck.add(target.id); lastHit = Date.now(); lastProgressAt = lastHit; swings++;
      if (target.name === 'creeper') creeperHitAt = lastHit;
      if (wasUp) raise(true); /* shield straight back up */
    };
    try {
      while (Date.now() - t0 < ms && !this.ended && b.health >= flee) {
        const now = Date.now(), alive = (e) => !!b.entities[e.id] && !((this.ignore?.get(e.id) || 0) > now);
        const allNear = this.hostiles(18, 4).filter((e) => alive(e) && e.name !== 'enderman');
        const crowd = allNear.filter((e) => e.id !== mob.id && e.position.distanceTo(this.pos) < 8 && Math.abs(e.position.y - this.pos.y) <= 3);
        const archers = allNear.filter((e) => ARCHERS.test(e.name || '') && e.position.distanceTo(this.pos) < 20);
        if (!b.entities[mob.id]) {
          const next = allNear.filter((e) => e.name !== 'creeper' && e.position.distanceTo(this.pos) < (shield() && w ? 16 : 6)).sort((x, y) => x.position.distanceTo(this.pos) - y.position.distanceTo(this.pos))[0];
          if (!next) break;
          mob = next; retargets++; lastProgressAt = now; lastD = mob.position.distanceTo(this.pos);
        }
        const reachOf = (e) => this.mobReachInfo(e).eyeSurfD;
        const creeperD = now - creeperHitAt < 900 ? 5.2 : 3.9; /* back off after knocking it back, but do not stall forever at 4.5 blocks */
        const creeperClose = crowd.filter((e) => e.name === 'creeper' && e.position.distanceTo(this.pos) < creeperD).sort((x, y) => x.position.distanceTo(this.pos) - y.position.distanceTo(this.pos))[0] || (mob.name === 'creeper' && mob.position.distanceTo(this.pos) < creeperD ? mob : null);
        if (creeperClose && reachOf(creeperClose) <= 2.95 && mob.id !== creeperClose.id) { mob = creeperClose; retargets++; }
        else if (reachOf(mob) > 2.95) {
          const hit = crowd.filter((e) => e.name !== 'creeper' && reachOf(e) <= 2.95).sort((x, y) => reachOf(x) - reachOf(y))[0];
          if (hit) { mob = hit; retargets++; lastProgressAt = now; }
          else if (ARCHERS.test(mob.name || '') && mob.position.distanceTo(this.pos) > 5.5) {
            /* Do not walk through rushing zombies to chase a skeleton behind them: let the close zombie walk onto the sword with shield facing the archers. */
            const rusher = crowd.filter((e) => e.name !== 'creeper' && !ARCHERS.test(e.name || '') && e.position.distanceTo(this.pos) < 5.2).sort((x, y) => x.position.distanceTo(this.pos) - y.position.distanceTo(this.pos))[0];
            if (rusher) { mob = rusher; retargets++; lastProgressAt = now; }
          } else if (!ARCHERS.test(mob.name || '') && mob.name !== 'creeper' && mob.position.distanceTo(this.pos) > 6.5 && archers.length) {
            const sk = archers.sort((x, y) => x.position.distanceTo(this.pos) - y.position.distanceTo(this.pos))[0];
            if (sk) { mob = sk; retargets++; lastProgressAt = now; }
          }
        }
        const d = mob.position.distanceTo(this.pos);
        const { box, eyeSurfD, bodyGap } = this.mobReachInfo(mob);
        if (this.pos.distanceTo(from) > leash || d > 28) break;
        if (eyeSurfD < 3.3 || d < lastD - 0.5 || this.pos.distanceTo(lastPos) > 0.8) { lastProgressAt = Date.now(); lastPos = this.pos.clone(); lastD = d; }
        if (eyeSurfD > 3.3 && Date.now() - lastProgressAt > 6500) { this.log(`  fight: cannot close distance to ${mob.name} (${d.toFixed(1)} away); breaking off`); if (mob.name === 'witch') { const t1 = Date.now(), h1 = this.bot.health; await this.flee(mob, 24, 8000); T.record('body.leaveWitch', this.bot.health > h1 - 5, Date.now() - t1, `health ${Math.round(h1)} -> ${Math.round(this.bot.health)}`); } /* it throws from 10 blocks: poisoned from 19 to 4 while the bot stood there and called it out of reach (life #768) */ break; }
        const nonCreepers = allNear.filter((e) => e.name !== 'creeper');
        const shieldedNightPack = shield() && !!w && nonCreepers.length > 0 && nonCreepers.length <= 5 && nonCreepers.every((e) => NIGHT_PACK.test(e.name || '')) && (b.health >= 4 || (b.health >= 2 && nonCreepers.length <= 2));
        // Losing far faster than expected: stop at 8 health so the reflex can run or dig in while that still works.
        // With sword + shield against zombies/skeletons, breaking off drops the shield and gets shot in the back.
        if (!commit && !shieldedNightPack && Date.now() - t0 > 800) { const others = this.hostiles(6).filter((e) => e.id !== mob.id && e.name !== 'creeper' && Math.abs(e.position.y - this.pos.y) < 3);
          if (others.length && this.assess([mob, ...others].filter((e) => e.name !== 'creeper')).cost > b.health - 4) { this.log(`  fight: ${others.length + 1} on us now (~${Math.round(this.assess([mob, ...others].filter((e) => e.name !== 'creeper')).cost)} to win) at health ${Math.round(b.health)}; breaking off`); break; } }
        // A blaze volley takes 5 and the fire goes on burning: broken off at 6 health (life #687) there was none left to hide with.
        if (!commit && ((!shieldedNightPack && b.health < 8 && h0 - b.health >= 8) || (!shieldedNightPack && b.health < 5 && h0 - b.health >= 10) || (mob.name === 'blaze' && b.health < 13 && h0 - b.health >= 5))) { this.log(`  fight: lost ${Math.round(h0 - b.health)} health to the ${mob.name}; breaking off`); break; }
        // Others arriving mid-fight: stop and let the reflex judge again (run, dig in) before health is gone.
        if (!commit && !shieldedNightPack && b.health < 12 && Date.now() - t0 > 1000 && this.hostiles(6).filter((e) => e.id !== mob.id).length >= 2) { this.log(`  fight: ${this.hostiles(6).length} on us at health ${Math.round(b.health)}; breaking off`); break; }
        // A mob it cannot hit (behind a block, on a ceiling) must not hold the bot forever: give up and ignore it.
        const flyer = /^(blaze|phantom)$/.test(mob.name || ''), cube = /^(magma_cube|slime)$/.test(mob.name || '');
        if (chaseMs > (flyer ? 30000 : 12000) && !landed && (!swings || (swings >= 6 && this.sawHurt)) && !(ARCHERS.test(mob.name || '') && Date.now() - (this.hurtAt || 0) < 5000)) { (this.ignore ||= new Map()).set(mob.id, Date.now() + 120000); this.log(`  ${mob.name}: ${swings ? `${swings} swings, no hit landed` : 'never in reach'} in ${flyer ? 30 : 12}s; ignoring it for 2 minutes`); if (mob.name === 'witch') { const t1 = Date.now(), h1 = this.bot.health; await this.flee(mob, 24, 8000); T.record('body.leaveWitch', this.bot.health > h1 - 5, Date.now() - t1, `health ${Math.round(h1)} -> ${Math.round(this.bot.health)}`); } break; } /* still shooting: life #755 kept taking arrows after ignore */
        const aimY = cube ? Math.max(0.25, box.h * 0.5) : box.h * 0.75;
        const inAttackReach = eyeSurfD <= 2.95;
        const tickDt = Date.now() - tickAt;
        if (inAttackReach) inReachMs += tickDt; tickAt = Date.now();
        const blazeCharge = flyer && !hold && eyeSurfD > 2.95 && d < 6.5 && this.safeStep(1) && Date.now() - this.hurtAt > 900;
        const wantShield = (ARCHERS.test(mob.name || '') || archers.length > 0 || !!creeperClose) && d < 36 && !blazeCharge;
        /* Aim shield toward the weighted direction of archers + close creeper between swings so arrows and blasts stay in the 180-deg shield cone. */
        let lookTarget = mob.position.offset(0, aimY, 0);
        if (wantShield && shield() && !(inAttackReach && Date.now() - lastHit > cooldown)) {
          const guardList = [...archers, ...(creeperClose && !archers.includes(creeperClose) ? [creeperClose] : [])];
          if (guardList.length) {
            let gx = 0, gz = 0, gy = 0, gw = 0;
            for (const e of guardList) {
              const dx = e.position.x - this.pos.x, dz = e.position.z - this.pos.z, n = Math.hypot(dx, dz) || 1;
              const wgt = (e.name === 'creeper' ? 3 : 1) / Math.max(2, n);
              gx += (dx / n) * wgt; gz += (dz / n) * wgt; gy += (e.position.y + 1.2) * wgt; gw += wgt;
            }
            if (gw > 0 && Math.hypot(gx, gz) > 0.05) lookTarget = new Vec3(this.pos.x + (gx / gw) * 6, gy / gw, this.pos.z + (gz / gw) * 6);
          }
        }
        await b.lookAt(lookTarget, true);
        raise(wantShield);
        // Spread of the threats round the bot: keep melee mobs within ~70 deg and archers in front of our shield.
        const near = [mob, ...crowd.filter((e) => e.id !== mob.id && e.position.distanceTo(this.pos) < 6)];
        let flank = false;
        if ((near.length >= 2 || creeperClose || archers.length >= 2) && !hold) {
          const dir = (e) => { const dx = e.position.x - this.pos.x, dz = e.position.z - this.pos.z, n = Math.hypot(dx, dz) || 1; return [dx / n, dz / n]; };
          const [tx, tz] = dir(mob);
          const meleeSpread = near.slice(1).some((e) => { const [ex, ez] = dir(e); return ex * tx + ez * tz < 0.34; });
          const archerBehind = !inAttackReach && archers.length >= 2 && archers.some((a) => { const [ax, az] = dir(a); return archers.some((o) => { if (o.id === a.id) return false; const [ox, oz] = dir(o); return ax * ox + az * oz < -0.15; }); });
          if ((meleeSpread && !(commit && mob.name === 'blaze')) || archerBehind || creeperClose) {
            let cx = 0, cz = 0;
            for (const e of [...near, ...archers.filter((a) => !near.includes(a))]) {
              const [ex, ez] = dir(e), wgt = (e.name === 'creeper' ? 3 : ARCHERS.test(e.name || '') ? 0.8 : 1) / Math.max(1, e.position.distanceTo(this.pos));
              cx += ex * wgt; cz += ez * wgt;
            }
            if (creeperClose && !near.includes(creeperClose)) { const [ex, ez] = dir(creeperClose); cx += ex * 3; cz += ez * 3; }
            const base = Math.atan2(-cx, -cz);
            for (const turn of [0, 0.6, -0.6, 1.2, -1.2]) {
              const hy = base + turn, hx = Math.sin(hy), hz = Math.cos(hy), yaw = Math.atan2(-hx, -hz);
              if (this.safeStep(1, yaw)) { flank = true; moveToward(hx, hz); break; }
            }
            if (flank) {
              lastProgressAt = now;
              if (now - flankLogged > 5000) { flankLogged = now; this.log(`  fight: ${near.length} round us${creeperClose ? ' (creeper close)' : ''}; backing off to keep them in front`); }
            }
          }
        }
        if (!flank) chaseMs += tickDt;
        if (hold) go({});
        if (flank) {
          if (inAttackReach && Date.now() - lastHit > cooldown) await swingAt(mob, aimY);
          await sleep(70); continue;
        }
        const backGap = mob.name === 'creeper' ? 2.8 : cube ? 1.8 : box.halfW >= 0.65 ? 1.5 : 0.9;
        const stopGap = mob.name === 'creeper' ? 2.2 : (cube || box.halfW >= 0.65) ? 1.9 : 1.7;
        if (hold) { go({}); } else if ((mob.name === 'creeper' || cube || box.halfW >= 0.65) && bodyGap < backGap) {
          go({ back: this.safeStep(-1) });
        } else if (bodyGap < 1.1 && Date.now() - lastHit < 350) {
          go({ back: this.safeStep(-1) });
        } else if (bodyGap > stopGap && eyeSurfD > 2.65 && d < 22 && Math.abs(mob.position.y - this.pos.y) < (flyer ? 4.5 : 2.2) && Date.now() > roundUntil && this.safeStep(1)) {
          if (this.pos.distanceTo(pushPos) > 0.4 || inAttackReach) { pushPos = this.pos.clone(); pushAt = Date.now(); } else if (Date.now() - pushAt > 900) { roundUntil = Date.now() + 2500; pushAt = roundUntil; }
          if (b.pathfinder.goal) b.pathfinder.setGoal(null);
          const dx = mob.position.x - this.pos.x, dz = mob.position.z - this.pos.z, n = Math.hypot(dx, dz) || 1;
          if (blocking) moveToward(dx / n, dz / n); /* walk toward target while shield faces archer centroid */
          else go({ forward: true, sprint: bodyGap > stopGap + 0.8, jump: b.entity.isInWater || (b.entity.isCollidedHorizontally && this.safeStep(1, null, true)) }); // over a wall at the rim of the spawner platform it sprinted and jumped 28 blocks down into lava (life #715)
        } else if (bodyGap > stopGap && eyeSurfD > 2.65) {
          go({});
          const followR = Math.max(2, Math.ceil(box.halfW + 1.8));
          b.pathfinder.setGoal(new goals.GoalFollow(mob, followR), true);
          await sleep(flyer ? 200 : 400);
        } else go({});
        if (inAttackReach && Date.now() - lastHit > cooldown) await swingAt(mob, aimY);
        await sleep(70);
      }
    } finally { b.removeListener('entityHurt', onHurt); b.removeListener('entityDead', onDead); raise(false); b.clearControlStates(); b.pathfinder.setGoal(null); }
    const killed = !b.entities[mob.id];
    this.lastFight = { swings, hits, kills, inReachMs, ms: Date.now() - t0, retargets, weapon: held() };
    if (retargets || flankLogged) T.record('body.fight.multi', killed && b.health > 0, Date.now() - t0, `${retargets} retargets, health ${Math.round(h0)}->${Math.round(b.health)}`);
    if (killed) this.lastKillAt = Date.now();
    return killed;
  }
  // A creeper lights inside 3 blocks and goes out only beyond 7; the blast reaches 6. So: hits from the edge of reach, always stepping
  // back, no shield (it slows the feet to a crawl: 11 health a round), and a sprint away the moment it swells.
  async duelCreeper(m, ms = 20000) {
    const b = this.bot, t0 = Date.now(), w = this.weapon(); let lastHit = 0, hits = 0, runs = 0; const onHurt = (e) => { if (e.id === m.id) hits++; };
    b.pathfinder.setGoal(null); b.on('entityHurt', onHurt); if (w && b.heldItem?.name !== w.name) await withTimeout(b.equip(w, 'hand'), 1500, 'weapon').catch(() => {});
    try {
      while (Date.now() - t0 < ms && !this.ended && b.health > 0 && b.entities[m.id]) {
        if (b.health < 9 || b.entity.isInWater || this.hostiles(10).some((e) => e.id !== m.id)) break;
        const { eyeSurfD, hDist } = this.mobReachInfo(m), swell = m.metadata?.[16] === 1;
        if (swell && hDist < 7.4) { runs++; b.clearControlStates(); await this.flee(m, 7.8, 1700, false); continue; }
        await withTimeout(b.lookAt(m.position.offset(0, 1.2, 0), true), 400, 'look').catch(() => {});
        if (eyeSurfD <= 2.95 && Date.now() - lastHit > 640) { b.attack(m); lastHit = Date.now(); }
        const back = hDist < 3.6 && this.safeStep(-1), on = hDist > (Date.now() - lastHit > 450 ? 3.4 : 4.2) && this.safeStep(1);
        b.setControlState('back', back); b.setControlState('forward', !back && on); b.setControlState('sprint', false); await sleep(50);
      }
    } finally { b.removeListener('entityHurt', onHurt); b.clearControlStates(); }
    this.lastDuel = { hits, runs, ms: Date.now() - t0 }; return !b.entities[m.id];
  }
  async flee(mob, dist = 16, ms = 5000, swing = true) { // run: each moment, take the safest direction that leads away (and swing at anything in reach)
    const b = this.bot, t = Date.now();
    b.pathfinder.setGoal(null);
    let lastHit = 0, cornered = 0;
    try {
      while (Date.now() - t < ms && !this.ended && b.health > 0 && mob.position.distanceTo(this.pos) < dist) {
        if (this.isWater(this.pos.offset(0, 1.62, 0)) && (b.oxygenLevel ?? 20) < 15) { this.log(`  flee: head under water, air ${b.oxygenLevel}; stopping so the air rescue runs`); break; }
        const threat = this.hostiles(4.8, 3.0).filter((e) => this.mobReachInfo(e).eyeSurfD <= 3.05).sort((x, y) => x.position.distanceTo(this.pos) - y.position.distanceTo(this.pos))[0];
        if (swing && threat && Date.now() - lastHit > 450) {
          const w = this.weapon(), th = this.mobBox(threat).h;
          const ty = /^(magma_cube|slime)$/.test(threat.name || '') ? Math.max(0.25, th * 0.5) : th * 0.75;
          try { if (w && b.heldItem?.name !== w.name) await withTimeout(b.equip(w, 'hand'), 800, 'x'); await b.lookAt(threat.position.offset(0, ty, 0), true); b.attack(threat); lastHit = Date.now(); } catch (_) {}
        }
        const away = Math.atan2(-(this.pos.x - mob.position.x), -(this.pos.z - mob.position.z));
        let ok = false;
        for (const turn of [0, 0.5, -0.5, 1, -1, 1.5, -1.5]) {
          await withTimeout(b.look(away + turn, 0, true), 600, 'look').catch(() => {});
          // In water it ran with no drop check at all: forward, sprint, jump across a stream and over its edge, 15 blocks
          // down into the cave under spawn at 14 health (life #230). The same check now, with still water as a floor.
          const y = b.entity.yaw, q = this.pos.offset(-Math.sin(y) * 1.3, 0, -Math.cos(y) * 1.3);
          if (this.safeStep(1) && !(this.solid(q.offset(0, 1, 0)) || (this.solid(q) && this.solid(q.offset(0, 2, 0))))) { ok = true; break; }
        }
        cornered = (!ok && this.hostiles(4, 2.5).length) ? cornered + 1 : 0;
        if (cornered >= 3 && mob.name !== 'creeper') return false;
        b.setControlState('forward', ok); b.setControlState('sprint', ok); b.setControlState('jump', b.entity.isInWater || (ok && b.entity.isCollidedHorizontally));
        await sleep(200);
      }
    } finally { b.clearControlStates(); }
    return true;
  }
  // Expected health lost killing these mobs one by one, after armor; and whether any of them outruns a sprint.
  assess(mobs) {
    let pts = 0; for (const n of this.armor()) { const m = n.match(/^(\w+?)_(helmet|chestplate|leggings|boots)$/); if (m && ARMORPTS[m[1]]) pts += ARMORPTS[m[1]][['helmet', 'chestplate', 'leggings', 'boots'].indexOf(m[2])]; }
    const keep = 1 - Math.min(0.8, pts * 0.04), dps = WEAPONDPS(this.weapon()?.name), shield = this.bot.inventory.slots[45]?.name === 'shield';
    let t = 0, cost = 0, fast = false;
    for (const e of mobs) {
      let [hpM, d, f] = e.type === 'player' || e.username ? [20, WEAPONDPS(e.heldItem?.name), true] : (MOBSTAT[e.name] || [20, 3]); if (f) fast = true;
      if (e.name === 'magma_cube' || e.name === 'slime') {
        const rawSz = Number(e.metadata?.[16]);
        const sz = (Number.isInteger(rawSz) && rawSz >= 1 && rawSz <= 16) ? rawSz : (e.height > 0 && e.height < 0.8 ? 1 : e.height > 0 && e.height < 1.5 ? 2 : 4);
        [hpM, d] = sz <= 1 ? [2, e.name === 'magma_cube' ? 2.5 : 0.5] : sz === 2 ? [4, e.name === 'magma_cube' ? 3.5 : 2] : [16, e.name === 'magma_cube' ? 4.5 : 3.5];
      }
      t += hpM / dps + 0.8;
      cost += t * d * keep * (shield && ARCHERS.test(e.name) ? 0.35 : 1) * (MELEE.test(e.name) ? 0.65 : 1);
    }
    // Mob damage is listed for normal difficulty; hard hits half again as hard (two zombies took 20 health in 5 s).
    const diff = { peaceful: 0, easy: 0.67, normal: 1, hard: 1.5 }[this.bot.game?.difficulty] ?? 1.5;
    return { cost: cost * diff, fast };
  }
  // For reflexes: dig, walk and place with the bot itself, not through gate() (which waits for the reflex to end).
  async rawDig(p) { const k = this.at(p); if (!k || k.boundingBox !== 'block') return; const t = this.toolFor(k); if (t) { try { await withTimeout(this.bot.equip(t, 'hand'), 2000, 'x'); } catch (_) {} } else await this.spareToolFor(k); await withTimeout(this.bot.dig(k, true), 6000, 'digging'); }
  async rawGoto(goal, ms = 6000) { try { await withTimeout(this.bot.pathfinder.goto(goal), ms, 'walking'); } finally { try { this.bot.pathfinder.setGoal(null); } catch (_) {} } }
  // The mob (or player) whose body is in this cell: no block goes in there.
  bodyIn(q) { return Object.values(this.bot.entities || {}).find((e) => { if (e === this.bot.entity || !e.position || !/^(mob|hostile|animal|player|passive|water_creature|ambient|living|other)$/i.test(e.type || '') || /^(item|arrow|experience_orb|.*fireball|falling_block|area_effect_cloud|marker|interaction|.*_display|lightning_bolt|eye_of_ender|.*potion)$/.test(e.name || '')) return false; const { halfW, h } = this.mobBox(e), p = e.position; return p.x + halfW > q.x && p.x - halfW < q.x + 1 && p.z + halfW > q.z && p.z - halfW < q.z + 1 && p.y + h > q.y && p.y < q.y + 1; }); }
  async rawPlace(q) {
    const t0 = Date.now(), errs = [], here = this.solid(q); let tries = 0;
    const in0 = here ? null : this.bodyIn(q); if (in0) { this.placeErr = `${in0.name} in the way`; T.record('body.rawPlace', false, 0, this.placeErr); return; }
    try { await this.rawPlaceTry(q, (e) => { tries++; if (e) errs.push(e); }); } finally {
      if (!here) { if (!tries) errs.push(this.items().some((i) => FILLER.includes(i.name)) ? 'nothing beside it to build on' : 'no blocks to place'); const ok = this.solid(q); this.placeErr = ok ? '' : (errs[0] || 'no answer').replace(/\(-?\d+, -?\d+, -?\d+\)/g, 'X').slice(0, 110); T.record('body.rawPlace', ok, Date.now() - t0, this.placeErr); }
    }
  }
  async rawPlaceTry(q, note) {
    const cell = this.at(q); // a torch or a sapling in the cell takes no block
    if (cell && !this.solid(q) && !/^(air|cave_air|void_air|water|lava|fire|soul_fire|short_grass|tall_grass|fern|snow|vine)$/.test(cell.name)) { try { await withTimeout(this.dig(cell, { force: true }), 2500, 'clearing the cell'); } catch (_) {} }
    const refs = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]], use = ([x, y, z]) => (USABLE.test(this.at(q.offset(x, y, z))?.name || '') ? 1 : 0);
    for (const [rx, ry, rz] of refs.sort((x, y) => use(x) - use(y))) {
      const soft = !this.best('pickaxe') && this.items().find((i) => /^(dirt|coarse_dirt|sand|gravel)$/.test(i.name));
      const it = soft || this.items().filter((i) => FILLER.includes(i.name)).sort((x, y) => (y.slot >= 36) - (x.slot >= 36))[0]; // one on the hotbar needs no window click
      if (!it || this.solid(q)) return;
      const ref = this.at(q.offset(rx, ry, rz)); if (ref?.boundingBox !== 'block') continue;
      try { await withTimeout(this.bot.equip(it, 'hand'), 2500, 'x'); await withTimeout(this.bot.placeBlock(ref, new Vec3(-rx, -ry, -rz), true), 1200, 'placing'); note(null); } catch (e) { note(`${it.name} on ${ref.name}: ${e?.message}`); }
    }
  }
  // To the middle of its own cell. Off centre the 0.6-wide body reaches into the next cell, and no block goes in there.
  async centre(ms = 900, crouch = false) {
    const b = this.bot, f = this.pos.floored(), off = () => Math.max(Math.abs(this.pos.x - f.x - 0.5), Math.abs(this.pos.z - f.z - 0.5));
    if (off() <= 0.19) return true;
    b.pathfinder.setGoal(null); b.clearControlStates();
    try {
      for (const t0 = Date.now(); off() > 0.12 && Date.now() - t0 < ms && b.health > 0;) {
        const dx = f.x + 0.5 - this.pos.x, dz = f.z + 0.5 - this.pos.z;
        await b.look(Math.atan2(-dx, -dz), 0, true); b.setControlState('sneak', true); b.setControlState('forward', true);
        await sleep(50);
      }
    } catch (_) {} finally { b.setControlState('forward', false); b.setControlState('sneak', crouch); }
    return off() <= 0.2;
  }
  // Box in where it stands with placed blocks (no digging): 2 per side and a lid. True when sealed.
  async wallIn(why) {
    if (!this.sealed()) T.record('body.centre', await this.centre(), 0, why);
    const b = this.bot, t0 = Date.now(), open = !this.sealed();
    b.setControlState?.('sneak', true); // crouched throughout: against a chest each block would wait for it
    try { return await this.wallInHere(why); } finally { b.setControlState?.('sneak', false); if (open) T.record('body.wallIn', this.sealed(), Date.now() - t0, `${why}: ${this.placeErr || ''}`); }
  }
  async wallInHere(why) {
    const f = this.cell();
    // A fence post in its own head cell held it 0.4 off centre, half in the gap: the server refused that wall 60 times and
    // the blazes shot it dead through the hole (life #736).
    for (const h of [1, 0]) { const q = f.offset(0, h, 0); if (this.solid(q) && this.at(q)?.diggable && !/chest|spawner|bed$/.test(this.at(q).name)) { const t0 = Date.now(), n = this.at(q).name; try { await withTimeout(this.dig(this.at(q), { force: true }), 2500, 'own cell'); } catch (_) {} T.record('body.ownCell', !this.solid(q), Date.now() - t0, n); if (!this.solid(q)) await this.centre(900, true); } }
    const foe = this.hostiles(24).sort((a, b) => a.position.distanceTo(this.pos) - b.position.distanceTo(this.pos))[0];
    const orderedSides = foe ? [...SIDES].sort(([ax, az], [bx, bz]) => Math.hypot(f.x + ax - foe.position.x, f.z + az - foe.position.z) - Math.hypot(f.x + bx - foe.position.x, f.z + bz - foe.position.z)) : SIDES;
    const wings = orderedSides.map(([x, z]) => f.offset(x, -1, z)).filter((q) => !this.solid(q));
    const sides = orderedSides.flatMap(([x, z]) => [f.offset(x, 0, z), f.offset(x, 1, z)]).filter((q) => !this.solid(q));
    const lid = f.offset(0, 2, 0), cells = [...sides, ...(this.solid(lid) ? [] : [lid])];
    if (!cells.length) { if (this.dim === 'the_nether') await this.tighten(f); return this.sealed(); }
    const wallPool = this.best('pickaxe') ? FILLER : ['dirt', 'coarse_dirt', 'sand', 'gravel'];
    if (this.items().filter((i) => wallPool.includes(i.name)).reduce((a, i) => a + i.count, 0) < cells.length) return false;
    for (const q of wings) await this.rawPlace(q);
    for (const q of sides) await this.rawPlace(q);
    if (this.dim === 'the_nether') await this.tighten(f);
    if (!this.solid(lid)) {
      if (!SIDES.some(([x, z]) => this.solid(lid.offset(x, 0, z)))) {
        const anchorSide = SIDES.find(([x, z]) => this.solid(f.offset(x, 1, z)) && !this.solid(f.offset(x, 2, z)));
        if (anchorSide) await this.rawPlace(f.offset(anchorSide[0], 2, anchorSide[1]));
      }
      await this.rawPlace(lid);
    }
    this.log(`  ${why}: ${this.sealed() ? 'walled in' : 'could not wall in'} at ${f} (${cells.length} blocks)${this.sealed() ? '' : `; open: ${[...sides, lid].filter((q) => !this.solid(q)).map((q) => `${q.minus(f)}${this.bodyIn(q) ? ` ${this.bodyIn(q).name}` : ''}`).join(' ')}; standing ${(this.pos.x - f.x).toFixed(2)},${(this.pos.z - f.z).toFixed(2)}; ${this.placeErr || ''}`}`);
    if (this.sealed()) this.wallIns = (this.wallIns || []).filter((w) => Date.now() - w.at < 180000).concat([{ x: f.x, y: f.y, z: f.z, at: Date.now() }]);
    return this.sealed();
  }
  wallTrapHere(f) {
    const q = f || this.pos.floored();
    return (this.wallIns || []).filter((w) => Date.now() - w.at < 180000 && Math.hypot(w.x - q.x, w.z - q.z) <= 3 && Math.abs((w.y ?? q.y) - q.y) <= 2).length;
  }
  // Quick 2-high directional blast shield toward `mob` when a full 8-block box fails on a narrow bridge.
  async rawBlastWall(mob) {
    const f = this.pos.floored();
    const vx = mob.position.x - this.pos.x, vz = mob.position.z - this.pos.z;
    const [dx, dz] = Math.abs(vx) >= Math.abs(vz) ? [Math.sign(vx) || 1, 0] : [0, Math.sign(vz) || 1];
    const cells = [f.offset(dx, 0, dz), f.offset(dx, 1, dz), f.offset(0, 2, 0)];
    for (const q of cells) if (!this.solid(q)) await this.rawPlace(q);
    const ok = this.solid(f.offset(dx, 0, dz)) && this.solid(f.offset(dx, 1, dz));
    this.log(`  blast wall: ${ok ? 'up' : 'failed'} toward ${mob.name} at ${f.offset(dx, 0, dz)}`);
    return ok;
  }
  // Clear line from the mob's middle to our head or feet.
  sees(m) {
    const from = m.position.offset(0, (this.mobBox(m).h || 1.8) * 0.6, 0);
    return [1.5, 0.3].some((h) => { const d = this.pos.offset(0, h, 0).minus(from), n = d.norm(); if (n < 1.2) return true; const u = d.scaled(1 / n); for (let k = 0.4; k < n; k += 0.3) if (this.solid(from.plus(u.scaled(k)).floored())) return false; return true; });
  }
  // The cell its body begins in: on a chest or farmland (feet at .88) that is the one above, and a lid two over the chest's
  // own cell would be in its head.
  cell() { return this.pos.offset(0, 0.2, 0).floored(); }
  // A shot counts as a hit 0.3 off the body, past the edge of the block it stands on and of the lid; and it goes through a
  // fence. 'Walled in' on a chest it lost 6 health in 5 s to blazes shooting in under the walls (arena --live).
  async tighten(f) {
    const t0 = Date.now(), leaky = (q) => /fence|_wall$|bars|pane|chain|door|slab|stairs/.test(this.at(q)?.name || ''); let n = 0, left = 0;
    for (const [x, z] of SIDES) for (const h of [0, 1]) { const q = f.offset(x, h, z); if (this.solid(q) && leaky(q)) { try { await withTimeout(this.dig(this.at(q), { force: true }), 1500, 'fence'); } catch (_) {} await this.rawPlace(q); n++; } }
    for (const h of [-1, 2]) for (const [x, z] of SIDES) { const q = f.offset(x, h, z); if (!this.solid(q)) { await this.rawPlace(q); n++; if (!this.solid(q)) left++; } }
    if (n) T.record('body.tighten', !left, Date.now() - t0, `${left} left open`);
  }
  sealed() { const f = this.cell(); return SIDES.every(([x, z]) => this.solid(f.offset(x, 0, z)) && this.solid(f.offset(x, 1, z))) && this.solid(f.offset(0, 2, 0)); }
  async perch() { // jump-place three blocks under its own feet
    const b = this.bot, blk = () => b.inventory.items().find((i) => FILLER.includes(i.name));
    const no = (why) => { if (this.due('perchNo', 10000)) this.log(`  perch: not here: ${why}`); return false; };
    if (b.inventory.items().filter((i) => FILLER.includes(i.name)).reduce((a, i) => a + i.count, 0) < 3) return no('fewer than 3 blocks to stand on');
    const f0 = this.pos.floored();
    if (this.isWater(f0) || this.isLava(f0.offset(0, -1, 0))) return no('water or lava');
    for (let h = 2; h <= 4; h++) if (this.solid(f0.offset(0, h, 0))) return no('no headroom');
    this.seize(`perching: three blocks up, out of reach of ${this.hostiles(8).map((e) => e.name).join(',')}`);
    b.pathfinder.setGoal(null); b.clearControlStates();
    const born = this.bornAt; // a death mid-perch respawns it far away: stop, and do not count that as height
    for (let k = 0; k < 5 && this.pos.y < f0.y + 3 && !this.ended && b.health > 0 && this.bornAt === born; k++) {
      const f = this.pos.floored();
      try { await withTimeout(b.equip(blk(), 'hand'), 1500, 'x'); await b.look(b.entity.yaw, -Math.PI / 2, true); } catch (_) { break; }
      b.setControlState('jump', true);
      for (let i = 0; i < 20 && this.pos.y < f.y + 1.1; i++) await sleep(25);
      b.setControlState('jump', false);
      try { await withTimeout(b.placeBlock(this.at(f.offset(0, -1, 0)), new Vec3(0, 1, 0)), 1500, 'perch'); } catch (_) {}
      for (let i = 0; i < 25 && !b.entity.onGround; i++) await sleep(40);
    }
    if (this.bornAt !== born || b.health <= 0) return true; // died: nothing more to do here
    const up = this.pos.y - f0.y;
    this.log(`  perch: ${up >= 2 ? `up ${Math.round(up)} blocks` : 'could not get up'}`);
    return up >= 2;
  }
  async fightFromPerch(ms = 50000) { // stand still and hit whatever walks up underneath
    const b = this.bot, t = Date.now();
    b.pathfinder.setGoal(null); b.clearControlStates();
    let kills = 0;
    const born = this.bornAt;
    while (Date.now() - t < ms && !this.ended && b.health > 4 && this.bornAt === born) {
      // A creeper 9 blocks off ended the first perch at once, with the zombie still below: only leave for one close by.
      const foes = this.hostiles(10).filter((e) => PERCHABLE.test(e.name || ''));
      if (!foes.length || this.hostiles(6).some((e) => !PERCHABLE.test(e.name || ''))) break;
      const eye = this.pos.offset(0, 1.62, 0);
      const m = foes.filter((e) => e.position.offset(0, 1.4, 0).distanceTo(eye) < 3.4).sort((x, y) => x.position.distanceTo(this.pos) - y.position.distanceTo(this.pos))[0];
      // Three 50 s perches in a shaft, 0 kills: the two zombies were in a cave beyond the wall. None in reach for 15 s
      // and no hit taken: they cannot get here; ignore them for 2 minutes and get on.
      if (m) this.perchReachAt = Date.now(); else if (Date.now() - Math.max(t, this.perchReachAt || 0) > 15000 && Date.now() - (this.hurtAt || 0) > 15000) {
        for (const e of foes) (this.ignore ||= new Map()).set(e.id, Date.now() + 120000);
        this.log(`  perch: ${foes.length} ${foes[0].name} never came within reach in 15s; ignoring them for 2 minutes`); break;
      }
      if (m) {
        const w = this.weapon(); if (w && b.heldItem?.name !== w.name) { try { await withTimeout(b.equip(w, 'hand'), 1500, 'x'); } catch (_) {} }
        try { await b.lookAt(m.position.offset(0, 1.4, 0), true); b.attack(m); } catch (_) {}
        await sleep(650);
        if (!b.entities[m.id]) kills++;
      } else await sleep(300);
    }
    this.log(`  perch: done after ${Math.round((Date.now() - t) / 1000)}s, ${kills} killed, health ${Math.round(b.health)}`);
  }
  // Peek and hit: sealed in a hole at least two tall with a zombie or spider pressing on the wall, open the one block
  // between them (the wall at head height, or the lid when it stands on the ground above), hit it through the gap, and
  // close it again. Never with a creeper near (it blows the gap open) or an archer in range (it shoots through it).
  async peekAttack() {
    const b = this.bot, now = Date.now();
    if (now - (this.peekAt || 0) < 3000 || !this.sealed?.() || b.health < 8) return false;
    const f = this.pos.offset(0, -0.3, 0).floored().offset(0, 1, 0); // feet cell
    if (this.solid(f.offset(0, 1, 0))) return false; // under two tall: no room to swing
    const hs = this.hostiles(16, 8);
    if (hs.some((e) => e.name === 'creeper' && e.position.distanceTo(this.pos) < 10) || hs.some((e) => ARCHERS.test(e.name || '') && e.position.distanceTo(this.pos) < 16)) return false;
    const targets = hs.filter((e) => MELEE.test(e.name || '') && e.position.distanceTo(this.pos) < 4.5);
    if (!targets.length) return false;
    const cands = [...SIDES.map(([x, z]) => f.offset(x, 1, z)), f.offset(0, 2, 0)].filter((q) => this.solid(q) && !/door|chest|furnace|bed|crafting/.test(this.at(q)?.name || ''));
    let best = null;
    for (const q of cands) for (const e of targets) { const d = e.position.offset(0, 0.9, 0).distanceTo(q.offset(0.5, 0.5, 0.5)); if (d < 2.6 && (!best || d < best.d)) best = { q, e, d }; }
    if (!best) return false;
    this.peekAt = now;
    const { q } = best, name = this.at(q)?.name, t0 = Date.now(), h0 = b.health, w = this.weapon();
    let mob = best.e, hits = 0;
    this.log(`  peek: opening ${name} at ${q} to hit the ${mob.name}`);
    try {
      await this.rawDig(q);
      if (w) { try { await withTimeout(b.equip(w, 'hand'), 1500, 'weapon'); } catch (_) {} }
      const cd = /_axe/.test(w?.name || '') ? 1050 : /sword/.test(w?.name || '') ? 640 : 300;
      let last = 0;
      while (Date.now() - t0 < 20000 && !this.ended && b.health > Math.max(6, h0 - 8)) {
        if (this.hostiles(10, 8).some((e) => e.name === 'creeper') || this.hostiles(16, 8).some((e) => ARCHERS.test(e.name || ''))) break;
        if (!b.entities[mob.id]) { const next = this.hostiles(4.5, 3).filter((e) => MELEE.test(e.name || ''))[0]; if (!next) break; mob = next; }
        const { eyeSurfD } = this.mobReachInfo(mob);
        if (eyeSurfD > 3.2 && Date.now() - last > 4000) break; // it backed off
        await b.lookAt(mob.position.offset(0, this.mobBox(mob).h * 0.6, 0), true);
        if (eyeSurfD <= 2.95 && Date.now() - last > cd) { b.attack(mob); last = Date.now(); hits++; this.lastWorkAt = last; }
        await sleep(80);
      }
    } catch (e) { this.log(`  peek: ${e.message}`); }
    finally { try { if (!this.solid(q)) await this.rawPlace(q); } catch (_) {} }
    const killed = !b.entities[mob.id];
    this.log(`  peek: ${hits} hits${killed ? `, the ${mob.name} is dead` : ''}; health ${Math.round(h0)}->${Math.round(b.health)}; ${this.solid(q) ? 'closed again' : 'COULD NOT close the gap'}`);
    T.record('body.peekAttack', killed && b.health > 0, Date.now() - t0, `${hits} hits, hp ${Math.round(h0)}->${Math.round(b.health)}`);
    return true;
  }
  async bunker() { // dig down and close every opening
    // At most ~15 s: nine openings x five faces x a 2.5 s placing timeout held a reflex for a full minute while a
    // skeleton shot it from 20 down to 4.
    // ...and no standing still under blows: in a cave with air underfoot it dug 7 s while a zombie and a skeleton took it
    // from 14 to 4. Hit twice while digging in: give it up and let the reflex run or fight.
    const b = this.bot, t0 = Date.now(), late = () => this.ended || b.health <= 0 || Date.now() - t0 > 12000 || (this.hurtTimes || []).filter((t) => t > t0).length >= 2 || this.hostiles(6).some((e) => e.name === 'creeper' && Math.abs(e.position.y - this.pos.y) < 4);
    if (this.sealed()) return true;
    if (this.hostiles(9).some((e) => e.name === 'creeper' && Math.abs(e.position.y - this.pos.y) < 5)) { this.log('  bunker: creeper within 9; not digging in'); return false; } /* life #755 dug in from spiders while a creeper walked up and blew */
    { const f = this.pos.floored(); if (this.isWater(f) || this.isWater(f.offset(0, 1, 0)) || this.wetNear(f) || this.wetNear(f.offset(0, -1, 0))) { this.log('  bunker: water here; not digging in beside it'); return false; } }
    const fills = () => b.inventory.items().filter((i) => FILLER.includes(i.name) || /_planks$/.test(i.name)).reduce((a, i) => a + i.count, 0);
    // On the ground first: called mid-jump while running, it saw "air underfoot" and never dug (every night at spawn).
    b.clearControlStates(); b.pathfinder.setGoal(null);
    for (let i = 0; i < 20 && !b.entity.onGround; i++) await sleep(50);
    { // standing on a block edge, the column under its middle is air: step onto the block it is standing on
      const f = this.pos.floored();
      if (!this.solid(f.offset(0, -1, 0))) {
        const c = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]].map(([x, z]) => f.offset(x, 0, z)).filter((q) => this.solid(q.offset(0, -1, 0)) && !this.solid(q) && !this.solid(q.offset(0, 1, 0))).sort((p, q) => p.offset(0.5, 0, 0.5).distanceTo(this.pos) - q.offset(0.5, 0, 0.5).distanceTo(this.pos))[0];
        if (c) { try { await withTimeout(b.pathfinder.goto(new goals.GoalBlock(c.x, c.y, c.z)), 2000, 'x'); } catch (_) { b.pathfinder.setGoal(null); } }
      }
    }
    // Down first: the ground dug comes back as the lid. Gathering five blocks first took the whole time limit, and
    // three nights running it never dug at all ("dug to 72": the level it stood on).
    // Two deep is enough (head at ground level, one lid block); three left pits at spawn that later lives, with no
    // pickaxe and no blocks, could not climb out of.
    // Open ground all round (a cave floor): a lid at the old floor level has nothing beside it to be placed against
    // ("open: 0,2,0" twice, dead in a cave at y -24). One deeper puts the lid inside the rock. Only with a pickaxe,
    // which climbs back out of a 3-deep pit.
    const f0 = this.pos.offset(0, -0.3, 0).floored().offset(0, 1, 0), open = SIDES.filter(([x, z]) => !this.solid(f0.offset(x, 0, z))).length;
    const depth = open >= 3 && this.best('pickaxe') ? 3 : 2;
    let dug = 0;
    for (let i = 0; i < depth && !late(); i++) {
      // Feet a hair below a whole block (farmland, soul sand, a path) made the floored cell the block underfoot, and the one
      // below that air: measure from just under the feet instead.
      const under = this.pos.offset(0, -0.3, 0).floored(), f = under.offset(0, 1, 0), below = this.at(under);
      const why = below?.boundingBox !== 'block' ? `${below?.name} underfoot` : !this.solid(f.offset(0, -2, 0)) ? `${this.at(f.offset(0, -2, 0))?.name} two down` : this.lavaNear(under) ? 'lava' : this.wetNear(under) ? 'water beside' : null;
      if (why) { this.log(`  bunker: stopped digging at ${f}: ${why}`); break; }
      try {
        const t = this.toolFor(below); if (t) await withTimeout(b.equip(t, 'hand'), 2500, 'x'); else await this.spareToolFor(below);
        if (b.digTime(below) > 5000) { this.log(`  bunker: ${below.name} too slow to dig (${b.digTime(below)} ms)`); break; }
        await withTimeout(b.dig(below, true), 6000, 'bunker'); dug++; await sleep(450);
      } catch (e) { this.log(`  bunker: digging ${below.name} failed: ${e.message}`); break; }
    }
    if (!dug) { this.bunkerFailAt = Date.now(); return false; } /* thin floor ("air two down"): do not stand still in the open placing partial walls while skeletons shoot */
    if (!fills()) return false;
    for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [0, 2, 0]]) {
      const c = this.pos.floored().offset(x, y, z);
      if (late()) break;
      if (this.solid(c)) continue;
      const fill = b.inventory.items().find((i) => FILLER.includes(i.name) || /_planks$/.test(i.name)); if (!fill) break;
      for (const [rx, ry, rz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
        const ref = this.at(c.offset(rx, ry, rz)); if (ref?.boundingBox !== 'block') continue;
        try { await withTimeout(b.equip(fill, 'hand'), 2500, 'x'); await withTimeout(b.placeBlock(ref, new Vec3(-rx, -ry, -rz)), 1200, 'sealing'); } catch (_) {}
        if (this.solid(c) || late()) break;
      }
    }
    if (!this.sealed()) { // say why: night shelters at the new spawn failed every time without a word
      const f = this.pos.floored(), open = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [0, 2, 0]].filter(([x, y, z]) => !this.solid(f.offset(x, y, z))).map(([x, y, z]) => `${x},${y},${z}:${this.at(f.offset(x, y, z))?.name}`);
      this.log(`  bunker: not sealed at ${f} (dug to ${Math.round(f.y)}, ${fills()} blocks left); open: ${open.join(' ')}`);
    }
    return this.sealed();
  }

  // ---- reflexes: run beside whatever the agent is doing ----
  startReflexes() {
    const b = this.bot; let busy = false;
    this.timers = { eat: 0, gear: 0 };
    // Fall recorder: a 40-block drop into Nether lava killed it with no clue why; keep the last 3 s of movement.
    const trail = this.trail = []; let falling = null;
    this.fallTimer = setInterval(() => {
      if (this.ended || !b.entity) return;
      const p = b.entity.position, under = this.at(p.offset(0, -0.5, 0).floored());
      if (b.entity.onGround && this.dim === 'overworld' && Date.now() - (this.skyAt || 0) > 2000 && this.roof() === null) { this.skyAt = Date.now(); this.skySpot = p.floored(); if (this.mem) this.mem.skySpot = { x: this.skySpot.x, y: this.skySpot.y, z: this.skySpot.z }; } // the last open sky stood under: a way back up
      trail.push(`${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} on ${under?.name || '?'}${b.targetDigBlock ? ` digging ${b.targetDigBlock.name}@${b.targetDigBlock.position}` : ''}${b.pathfinder.goal ? ' [path]' : ''}${['forward', 'sprint', 'jump', 'back'].filter((k) => b.controlState[k]).join('+')}`);
      if (trail.length > 12) trail.shift();
      if (!b.entity.onGround && b.entity.velocity.y < -0.5 && !falling) falling = { y: p.y, at: p.clone(), trail: trail.slice() }; // logs reached by a path that dropped it are put aside below (three 8-block falls in a row from one tree)
      if (falling && (b.entity.onGround || b.entity.isInWater || b.entity.isInLava)) { if (falling.y - p.y > 6) { this.lastFall = { blocks: Math.round(falling.y - p.y), at: Date.now() }; this.recordEvent(`fell ${this.lastFall.blocks} blocks in ${this.dim} to ${p.floored()}`); this.log(`FELL ${(falling.y - p.y).toFixed(0)} blocks in ${this.dim} to ${p.floored()} (${this.at(p.floored())?.name}); before: ${falling.trail.slice(-8).join(' | ')}`); } else if (falling.y - p.y > 5) { this.lastFall = { blocks: Math.round(falling.y - p.y), at: Date.now() }; } if (falling.y - p.y > 3) this.landedAt = Date.now(); if (falling.y - p.y > 5 && falling.at) { const names = Object.keys(this.bot.registry.blocksByName).filter((k) => /_(log|stem)$/.test(k)); for (const q of this.blocks(names, 48, 200)) if (q.distanceTo(falling.at) < 6) this.blacklist(q, 600000); } falling = null; }
      if (!this.fighting && this.dim === 'overworld' && b.health > 0 && this.mem?.farmPerimeter && this.due('closeGate', 1500)) {
        const fp = this.mem.farmPerimeter, pf = p.floored();
        if (Math.max(Math.abs(pf.x - fp.cx), Math.abs(pf.z - fp.cz)) <= fp.r + 5) {
          let closed = false;
          for (let dx = -4; dx <= 4 && !closed; dx++) for (let dz = -4; dz <= 4 && !closed; dz++) for (let dy = -1; dy <= 2 && !closed; dy++) {
            const q = pf.offset(dx, dy, dz), d = q.offset(0.5, 0.5, 0.5).distanceTo(p);
            if (d < 1.8 || d > 4.2) continue;
            const g = this.at(q);
            if (!g || !/_fence_gate$/.test(g.name) || g.getProperties?.().open !== true) continue;
            if (Object.values(b.entities).some((e) => e.position && e.position.distanceTo(q.offset(0.5, 0.5, 0.5)) <= 1.3)) continue;
            closed = true; b.activateBlock(g).catch(() => {});
          }
        }
      }
    }, 250);
    let busySince = 0, gen = 0;
    // A death ends whatever reflex was running: one digging in at the moment of death held the next life for a minute.
    // The server says who did the damage: a neutral mob that hits it has turned; one standing by while a blaze shoots has not.
    // What the server says did it: 'near none' twenty times over on a bridge told nothing.
    b._client?.on?.('registry_data', (p) => { if (/damage_type$/.test(p?.id || '')) this.damageTypes = (p.entries || []).map((x) => String(x.key).replace('minecraft:', '')); });
    b._client?.on?.('damage_event', (p) => { if (p?.entityId === b.entity?.id) this.lastDamage = { type: this.damageTypes?.[p.sourceTypeId] || `type ${p.sourceTypeId}`, at: Date.now() }; });
    b.on('entityHurt', (e, src) => {
      if (e !== b.entity || !src || src === b.entity) return;
      this.lastHitBy = { id: src.id, name: src.name || '', at: Date.now() };
      if (Date.now() - (this.swungAt || 0) > 900) this.strikeBack(src);
      if (!NEUTRAL.test(src.name || '') || (this.angry?.get(src.id) || 0) > Date.now() + 30000) return;
      this.angry ||= new Map(); const group = src.name === 'zombified_piglin' ? Object.values(b.entities).filter((x) => x.name === src.name && x.position.distanceTo(this.pos) < 12) : [src];
      for (const x of group) this.angry.set(x.id, Date.now() + 60000);
      T.record('body.turned', true, 0, src.name); this.log(`  ${src.name} hit us: ${group.length} hostile for a minute`);
    });
    // What it carried, for the chest the server leaves where it dies: the pack may be cleared by the time the death is noted.
    b.on('physicsTick', () => { if (b.health > 0 && this.due('rodsHeld', 700)) { this.rodsHeld = this.count('blaze_rod'); this.pearlsHeld = this.count('ender_pearl'); this.eyesHeld = this.count('ender_eye'); this.eggHeld = this.count('dragon_egg'); this.headsHeld = this.count('dragon_head'); this.rodPos = this.pos.floored(); this.rodDim = this.dim; } });
    if (b.attack) { const hit = b.attack.bind(b); b.attack = (...a) => { this.swungAt = Date.now(); return hit(...a); }; }
    b.on('death', () => { this.diedAt = this.rodPos; this.diedDim = this.rodDim; gen++; busy = false; this.fighting = false; this.lastHitBy = null; this.angry = new Map(); this.mobHurtTimes = []; try { b.pathfinder.setGoal(null); b.clearControlStates(); b.stopDigging(); } catch (_) {} });
    this.timer = setInterval(async () => {
      // A reflex that never returns held the whole bot for 16 minutes ("in a reflex"): after 60 s, abandon it.
      // Running away is 5 s of steering: one held for a minute twice, in water, while a spider and a zombie hit it.
      if (busy && Date.now() - busySince > (/; running$/.test(this.reflexWhy || '') ? 32000 : 60000)) {
        this.log(`reflex stuck for ${Math.round((Date.now() - busySince) / 1000)}s (${this.reflexWhy || '?'}); abandoning it`);
        gen++; busy = false; this.fighting = false; this.lastFight = Date.now();
        try { b.pathfinder.setGoal(null); b.clearControlStates(); b.stopDigging(); } catch (_) {}
        return;
      }
      if (busy && this.reflexWhy !== 'in lava' && !this.ended && b.entity && b.health > 0 && Date.now() - (this.bornAt || 0) > 3000 && (b.entity.isInLava || this.isLava(this.pos) || this.isLava(this.pos.offset(0, 0.5, 0)))) {
        gen++; busy = false; this.fighting = false;
        try { b.deactivateItem?.(); b.pathfinder.setGoal(null); b.clearControlStates(); b.stopDigging(); } catch (_) {}
      }
      if (busy || this.ended || !b.entity || b.health <= 0) return;
      busy = true; busySince = Date.now(); const my = gen;
      try { await this.reflex(); } catch (e) { if (!this.ended) this.log(`reflex error: ${e.message}`); }
      finally { if (my === gen) { busy = false; if (this.fighting) { this.fighting = false; this.lastFight = Date.now(); } } }
    }, 250);
    b.on('entitySwingArm', (ent) => { if (this.outsiderPlayer(ent)) this.playerSwing = { id: ent.id, at: Date.now() }; });
    b.on('entityHurt', (e, source) => {
      if (e !== b.entity) return;
      this.hurtAt = Date.now();
      const nm = (y) => this.at(this.pos.offset(0, y, 0))?.name || '';
      const footStr = `${nm(-0.5)} ${nm(0.1)} ${nm(1.6)}`;
      const onFire = !!((b.entity.metadata?.[0] || 0) & 1);
      const env = onFire || /fire|lava|magma|campfire|cactus|berry_bush|wither_rose|powder_snow/.test(footStr) || Date.now() - (this.landedAt || 0) < 1200 || b.oxygenLevel <= 0;
      const attacker = !env ? this.playerAttacker(source) : null;
      if (attacker) {
        this.lastPlayerHit = { name: this.playerLabel(attacker), at: Date.now() };
        this.notePlayerRep(this.playerLabel(attacker), this.swarm?.REP_HIT ?? -8, 'hit');
      } else if (!env) { this.mobHurtAt = Date.now(); this.mobHurtTimes = (this.mobHurtTimes || []).filter((t) => Date.now() - t < 10000).concat([Date.now()]); }
      this.hurtTimes = (this.hurtTimes || []).filter((t) => Date.now() - t < 10000).concat([Date.now()]);
      const n = (y) => this.at(this.pos.offset(0, y, 0))?.name;
      const hs = this.hostiles(16).map((m) => this.playerLabel(m) || m.name);
      const hurtKind = /lava/.test(footStr) ? 'lava'
        : b.oxygenLevel <= 0 ? 'drowning'
        : Date.now() - (this.landedAt || 0) < 1200 ? 'fall'
        : /magma/.test(footStr) ? 'magma'
        : onFire || /fire|campfire/.test(footStr) ? 'fire'
        : this.solid(this.pos.offset(0, 1.62, 0)) ? 'suffocation'
        : attacker ? `player:${this.playerLabel(attacker)}`
        : hs.length ? `mob:${[...new Set(hs)].slice(0, 3).join(',')}` : 'unknown';
      this.lastDamageCause = hurtKind; this.lastDamageAt = Date.now();
      if (hurtKind === 'suffocation' && !/gravel|sand|powder/.test(n(1.6) || '')) this.unbury().catch(() => {});
      this.recordEvent(`hurt (${hurtKind}) hp=${Math.round(b.health)} at ${this.pos.floored()}`);
      this.log(`hurt${Date.now() - (this.lastDamage?.at || 0) < 1500 ? ` by ${this.lastDamage.type}` : ''}: health ${Math.round(b.health)}, air ${b.oxygenLevel}, under/feet/head ${n(-0.5)}/${n(0.1)}/${n(1.6)}, near ${hs.join(',') || `none (mobs within 24: ${Object.values(b.entities).filter((x) => x.type === 'mob' || x.type === 'hostile' || x.type === 'animal').filter((x) => x.position.distanceTo(this.pos) < 24).map((x) => `${x.name}@${Math.round(x.position.distanceTo(this.pos))}`).join(',') || 'nothing'})`}`);
    });
  }
  due(k, ms) { this.timers ||= {}; if (Date.now() - this.timers[k] < ms) return false; this.timers[k] = Date.now(); return true; }
  // Hiding that never heals: 1-3 health with food under 18 (no regeneration) and nothing to eat, it ran, walled in and
  // dug in 15-45 minutes at a time (QwenVoyager4 12 min at 1 health). Ten dodges over 2.5 min without gaining 4 health:
  // stop hiding for 5 minutes, fight what comes and get on with the job; a death respawns it at full health.
  // Refuge shield, like a recharging shield: idle hiding (walking to the refuge, sitting in it, digging in) drains a 120 s
  // budget; seconds spent working while under cover (digging, placing in the last 3 s) do not count. Empty, it locks until half refilled; it refills only after 60 s without hiding, at half speed. Hiding was
  // spammed (refuge 30x, shelter 10x in 6 h for the farmer) and every minute hidden is a minute not working.
  shieldNow() {
    const MAX = 120000, DELAY = 60000, RATE = 0.5, now = Date.now();
    const s = this.shield ||= { charge: MAX, t: now, lastHide: 0, locked: false };
    const prev = s.t; s.t = now;
    if (this.hiding) { /* drained per idle second by shielded()'s ticker */ }
    else { const from = Math.max(prev, s.lastHide + DELAY); if (now > from) s.charge = Math.min(MAX, s.charge + (now - from) * RATE); }
    if (s.locked && s.charge >= MAX / 2) s.locked = false;
    return s.charge;
  }
  shieldOk() { const c = this.shieldNow(); return !this.shield.locked && c > 10000; }
  async shielded(what, fn) {
    if (this.hiding) return fn(); // nested (a bunker inside the refuge step): one meter
    const c = this.shieldNow(), s = this.shield;
    if (s.locked || c <= 10000) {
      const need = s.locked ? 60000 - c : 10001 - c, wait = Math.max(0, s.lastHide + 60000 - Date.now()) + need / 0.5;
      T.record('body.refugeShield.refused', true, 0, what);
      throw new Error(`refuge time used up (${Math.round(c / 1000)}s left${s.locked ? ', locked' : ''}); ready again in about ${Math.round(wait / 1000)}s: carry on without hiding`);
    }
    const t0 = Date.now(), MSG = 'refuge shield ran out';
    this.shieldNow(); this.hiding = true;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now(), dt = now - last; last = now;
      if (now - (this.lastWorkAt || 0) < 3000) return; // working from cover: no drain
      s.charge = Math.max(0, s.charge - dt); s.lastHide = now;
      if (s.charge === 0) { s.locked = true; this.cancelled = MSG; }
    }, 1000);
    try { return await fn(); }
    catch (e) { if (this.cancelled === MSG || /refuge shield ran out/.test(e.message)) return `${what}: hid ${Math.round((Date.now() - t0) / 1000)}s and the refuge time ran out; back to work`; throw e; }
    finally {
      clearInterval(timer); this.shieldNow(); this.hiding = false;
      if (this.cancelled === MSG) this.cancelled = null;
      const left = this.shield.charge;
      T.record('body.refugeShield', left > 0, Date.now() - t0, `${what} ${Math.round(left / 1000)}s left`);
      this.log(`  shield: ${what} used ${Math.round((Date.now() - t0) / 1000)}s; ${Math.round(left / 1000)}s of 120 left${this.shield.locked ? ' (empty: locked until half refilled)' : ''}`);
    }
  }
  fatalist() {
    const now = Date.now();
    if (now < (this.acceptFateUntil || 0)) return true;
    const L = (this.evadeLog || []).filter((e) => now - e.t < 300000); this.evadeLog = L;
    if (this.bot.health >= 10 || L.length < 10 || now - L[0].t < 150000) return false; // healthy dodging is not hopeless (it fired at 20/20)
    // A blaze swarm at a spawner: out of cover at 6 health against 13 blazes is dead in 40 s (life #684). Keep the cover.
    if (this.dim === 'the_nether' && Object.values(this.bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(this.pos) < 24).length >= 3) return false;
    if (this.bot.health - Math.min(...L.map((e) => e.hp)) >= 4) return false;
    this.acceptFateUntil = now + 300000; this.evadeLog = [];
    this.log(`fate: dodged ${L.length}x in ${Math.round((now - L[0].t) / 1000)} s without healing (health ${Math.round(this.bot.health)}, food ${this.bot.food}); no more hiding for 5 min`);
    T.record('body.acceptFate', true, now - L[0].t);
    return true;
  }
  // Head in rock: out at once, whatever else is running. The reflex that digs out waits its turn, and walled in against a
  // skeleton with its head in deepslate the bot ate bread there from 18 to dead in 11 s (life #754).
  async unbury() {
    const b = this.bot, eye = () => this.at(this.pos.offset(0, 1.62, 0).floored()), stuck = () => eye()?.boundingBox === 'block' && b.health > 0 && !this.ended;
    if (this.unburying || !stuck()) return;
    this.unburying = true; const t0 = Date.now(), h0 = b.health, name = eye().name;
    try {
      try { b.pathfinder.setGoal(null); } catch (_) {} try { b.stopDigging(); } catch (_) {} try { b.deactivateItem(); } catch (_) {} try { b.clearControlStates(); } catch (_) {}
      /* Walked into a ghost/reverted block (Loafayette #395 in deepslate): step straight back into an open neighbor before digging. */
      const f0 = this.pos.floored();
      const openSide = SIDES.map(([x, z]) => f0.offset(x, 0, z)).find((s) => !this.solid(s) && !this.solid(s.offset(0, 1, 0)) && !this.isLava(s) && !this.isLava(s.offset(0, -1, 0)));
      if (openSide) {
        try {
          await b.lookAt(openSide.offset(0.5, 1.5, 0.5), true);
          b.setControlState('forward', true);
          for (let i = 0; i < 8 && stuck(); i++) await sleep(50);
        } catch (_) {} finally { try { b.clearControlStates(); } catch (_) {} }
      }
      for (let k = 0; k < 5 && stuck() && Date.now() - t0 < 9000; k++) {
        const q = eye(), t = this.toolFor(q);
        try { if (t && b.heldItem?.type !== t.type) await withTimeout(b.equip(t, 'hand'), 1500, 'x'); else if (!t) await this.spareToolFor(q); await withTimeout(b.dig(q, true), 5000, 'digging out'); } catch (_) { await sleep(100); }
        await sleep(100);
      }
    } finally {
      this.unburying = false;
      this.log(`  head in ${name}: ${stuck() ? 'still in it' : 'dug out'} after ${((Date.now() - t0) / 1000).toFixed(1)}s (health ${Math.round(h0)} -> ${Math.round(b.health)})`);
      T.record('reflex.unbury', !stuck(), Date.now() - t0, name);
    }
  }
  seize(why) {
    if (/running|walling in|digging in|taking cover|perching|refuge|hid in/.test(why)) (this.evadeLog ||= []).push({ t: Date.now(), hp: this.bot.health });
    this.fighting = true; this.reflexWhy = why;
    this.log(`reflex: ${why} (health ${Math.round(this.bot.health)}, food ${this.bot.food})`);
    try { this.bot.stopDigging(); } catch (_) {}
    try { this.bot.pathfinder.setGoal(null); } catch (_) {}
    this.bot.clearControlStates();
  }
  // Under water with a roof overhead: the shortest swim to a cell with air over it, through water that really connects.
  airRoute(max = 1500) {
    const s = this.pos.floored(), key = (p) => `${p.x},${p.y},${p.z}`, from = new Map([[key(s), null]]), q = [s];
    const passable = (p) => !this.solid(p) && !this.isLava(p);
    for (let i = 0; i < q.length && i < max; i++) {
      const c = q[i], head = c.offset(0, 1, 0);
      if (i && !this.isWater(head) && passable(head)) { const out = []; for (let k = c; k; k = from.get(key(k))) out.push(k); return out.reverse().slice(1); }
      for (const [x, y, z] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
        const n = c.offset(x, y, z), k = key(n);
        if (from.has(k) || !passable(n) || !passable(n.offset(0, 1, 0))) continue;
        from.set(k, c); q.push(n);
      }
    }
    return null;
  }
  // Through water to somewhere to stand: near, and on the goal's side when there is a choice. Not the same spot twice in 2 min.
  landRoute(goal, max = 5000) {
    const s = this.pos.floored(), key = (p) => `${p.x},${p.y},${p.z}`, from = new Map([[key(s), null]]), q = [s], depth = new Map([[key(s), 0]]), now = Date.now();
    const passable = (p) => !this.solid(p) && !this.isLava(p), tried = this._landTried || (this._landTried = new Map());
    for (const [k, at] of tried) if (now - at > 120000) tried.delete(k);
    let best = null, seen = 0;
    for (let i = 0; i < q.length && i < max && seen < 60; i++) {
      const c = q[i], d = depth.get(key(c));
      if (best && d > best.score) break;
      if (d > 0 && !this.isWater(c) && !this.isWater(c.offset(0, 1, 0)) && this.solid(c.offset(0, -1, 0)) && !tried.has(key(c))) {
        seen++;
        const far = Number.isFinite(goal?.x) && Number.isFinite(goal?.z) ? Math.hypot(goal.x - c.x, goal.z - c.z) * 0.4 + (Number.isFinite(goal.y) ? Math.abs(goal.y - c.y) * 0.4 : 0) : 0, score = d + far;
        if (!best || score < best.score) best = { c, score };
        continue; // dry ground: the walk goes on from there
      }
      for (const [x, y, z] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
        const n = c.offset(x, y, z), k = key(n);
        if (from.has(k) || !passable(n) || !passable(n.offset(0, 1, 0))) continue;
        // Out of the water only one step: a cell in the air counts when there is water under it to rise from, or ground.
        if (!this.isWater(n) && !this.isWater(n.offset(0, -1, 0)) && !this.solid(n.offset(0, -1, 0))) continue;
        from.set(k, c); depth.set(k, d + 1); q.push(n);
      }
    }
    if (!best) return null;
    tried.set(key(best.c), now);
    const out = []; for (let k = best.c; k; k = from.get(key(k))) out.push(k);
    return out.reverse().slice(1);
  }
  async swimRoute(route, ms = 9000, toLand = false) {
    const b = this.bot, t0 = Date.now(), y0 = this.pos.y;
    for (const c of route) {
      const t = Date.now(), at = c.offset(0.5, 0, 0.5);
      while (Date.now() - t < 1400 && Date.now() - t0 < ms && b.health > 0 && !this.ended) {
        const dx = at.x - this.pos.x, dz = at.z - this.pos.z, dy = c.y - this.pos.y, flat = Math.hypot(dx, dz);
        if (flat < 0.3 && Math.abs(dy) < 0.6) break;
        if (flat < 0.45 && dy > 0 && dy < 1.7 && !this.isWater(c) && this.isWater(c.offset(0, -1, 0))) break; /* the air over the water: a swimmer never gets up there, and waited 1.4 s at every block of the way */
        if (!toLand && !this.isWater(this.pos.offset(0, 1.62, 0)) && !this.solid(this.pos.offset(0, 2.1, 0))) break;
        if (flat > 0.12) await b.look(Math.atan2(-dx, -dz), 0, true);
        b.setControlState('forward', flat > 0.12); b.setControlState('jump', dy > -0.4 || (b.oxygenLevel ?? 20) < 18); b.setControlState('sneak', dy < -0.8 && (b.oxygenLevel ?? 20) >= 18); /* sneak in water sinks: with air running out it stayed up */
        await sleep(50);
      }
      if (!toLand && !this.isWater(this.pos.offset(0, 1.62, 0))) break;
    }
    b.setControlState('forward', false); b.setControlState('sneak', false); b.setControlState('jump', true);
    const end = route[route.length - 1];
    if (toLand && !this.isWater(this.pos) && !this.isWater(this.pos.offset(0, 1.62, 0))) b.setControlState('jump', false);
    else if (this.isWater(this.pos.offset(0, 1.62, 0)) || (b.oxygenLevel ?? 20) < 18) b.setControlState('jump', true);
    const ok = toLand ? !this.isWater(this.pos) && this.pos.distanceTo(end.offset(0.5, 0, 0.5)) < 1.6 : !this.isWater(this.pos.offset(0, 1.62, 0));
    T.record(toLand ? 'body.landRoute' : 'body.airRoute', ok, Date.now() - t0, `${route.length} cells, y ${Math.round(y0)}->${Math.round(this.pos.y)}`);
    return ok;
  }
  async eatInCover() {
    if (this.unburying) return;
    const b = this.bot;
    if (this.ended || b.health <= 0 || b.currentWindow || b.food >= 20 || (b.health >= 18 && b.food >= 18)) return false;
    if (!(this.foods().length || (b.food < 8 && this.count('rotten_flesh'))) || !this.due('eatCover', 2500)) return false;
    const t0 = Date.now(), h0 = b.health, f0 = b.food; let ok = false;
    try { ok = await this.eat(); } catch (e) { this.log(`eating in cover failed: ${e.message}`); }
    T.record('body.eatCover', !!ok, Date.now() - t0, `hp ${Math.round(h0)} food ${f0}->${b.food}`);
    return !!ok;
  }
  async reflex() {
    if (this.resettingLife) return;
    const b = this.bot, hp = b.health, eyePos = () => this.pos.offset(0, 1.62, 0);
    const inLavaNow = () => !!(b.entity.isInLava || this.isLava(this.pos) || this.isLava(this.pos.offset(0, 0.5, 0)));
    if (inLavaNow() && Date.now() - (this.bornAt || 0) > 3000) { /* water bucket first, then climb or pillar out */
      this.seize('in lava');
      const t = Date.now(), h0 = b.health, wb = this.find('water_bucket');
      if (wb && this.dim !== 'the_nether') { try { await withTimeout(b.equip(wb, 'hand'), 1500, 'x'); await b.look(b.entity.yaw, -1.5, true); b.activateItem(); await sleep(150); } catch (_) {} }
      const surfAt = (p) => { let y = p.y; while (y < p.y + 8 && this.isLava(new Vec3(p.x, y + 1, p.z))) y++; return y; };
      const clearWay = (from, c, sy) => { const dx = c.x - from.x, dz = c.z - from.z, n = Math.max(Math.abs(dx), Math.abs(dz)); for (let k = 1; k < n; k++) { const q = new Vec3(from.x + Math.round((dx * k) / n), sy, from.z + Math.round((dz * k) / n)); if (this.solid(q) || this.solid(q.offset(0, 1, 0))) return false; } return true; };
      const findShore = (maxR) => {
        const f = this.pos.floored(), sy = surfAt(f);
        for (let r = 1; r <= maxR; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
          if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
          for (const y of [sy, sy - 1]) {
            const c = new Vec3(f.x + x, y, f.z + z);
            if (this.solid(c) && !this.solid(c.offset(0, 1, 0)) && !this.isLava(c.offset(0, 1, 0)) && !this.solid(c.offset(0, 2, 0)) && !this.isLava(c.offset(0, 2, 0)) && clearWay(f, c, sy)) return c;
          }
        }
        return null;
      };
      const buildIsland = async () => {
        if (!this.items().some((i) => FILLER.includes(i.name))) return null;
        const f = this.pos.floored(), sy = surfAt(f), ux = this.pos.x - f.x, uz = this.pos.z - f.z;
        const cand = SIDES.map(([dx, dz]) => {
          const top = new Vec3(f.x + dx, sy, f.z + dz);
          if (this.solid(top.offset(0, 1, 0)) || this.isLava(top.offset(0, 1, 0)) || this.solid(top.offset(0, 2, 0)) || this.isLava(top.offset(0, 2, 0))) return null;
          if (!((dx === 1 ? ux <= 0.68 : dx === -1 ? ux >= 0.32 : true) && (dz === 1 ? uz <= 0.68 : dz === -1 ? uz >= 0.32 : true))) return null;
          let fy = null;
          for (let y = sy; y >= sy - 5; y--) {
            const q = new Vec3(f.x + dx, y, f.z + dz);
            if (this.solid(q)) { fy = y; break; }
            if (y < sy && SIDES.some(([rx, rz]) => this.solid(q.offset(rx, 0, rz)))) { fy = y - 1; break; }
          }
          if (fy === null && SIDES.some(([rx, rz]) => this.solid(top.offset(rx, 0, rz)))) fy = sy - 1;
          return fy !== null ? { dx, dz, top, fy, n: sy - fy } : null;
        }).filter(Boolean).sort((a, c) => a.n - c.n)[0];
        if (!cand) return null;
        b.setControlState('forward', false); b.setControlState('sprint', false);
        for (let y = cand.fy + 1; y <= sy && !this.ended && b.health > 0; y++) {
          const q = new Vec3(f.x + cand.dx, y, f.z + cand.dz);
          if (this.solid(q)) continue;
          for (let k = 0; k < 12 && this.pos.y + 1.62 - y > 4.0 && !this.ended && b.health > 0; k++) { b.setControlState('jump', false); b.setControlState('sneak', true); await sleep(50); }
          b.setControlState('sneak', false); b.setControlState('jump', true);
          await this.rawPlace(q);
          if (!this.solid(q)) break;
        }
        return this.solid(cand.top) ? cand.top : null;
      };
      const safeOut = () => !inLavaNow() && b.entity.onGround && this.solid(this.pos.offset(0, -0.3, 0).floored());
      let out = findShore(2), pillared = false;
      if (!out) { out = await buildIsland(); pillared = !!out; if (!out) out = findShore(6); }
      while (Date.now() - t < 7000 && !this.ended && b.health > 0 && !safeOut() && (inLavaNow() || out)) {
        if ((!out || Date.now() - t > 1200) && !pillared && inLavaNow()) { pillared = true; out = (await buildIsland()) || out || findShore(6); }
        if (out) await b.lookAt(out.offset(0.5, 1.2, 0.5), true);
        const wet = inLavaNow();
        b.setControlState('jump', wet); b.setControlState('forward', true); b.setControlState('sprint', !pillared && wet);
        await sleep(50);
        if (!wet && !out) break;
      }
      b.clearControlStates();
      if (!inLavaNow() && out && this.pos.distanceTo(out.offset(0.5, 1, 0.5)) < 1.6) await this.centre(600, true);
      if (!inLavaNow()) await this.eatInCover();
      T.record('body.lavaEscape', !inLavaNow() && b.health > 0, Date.now() - t, `hp ${Math.round(h0)}->${Math.round(b.health)} pillar ${pillared}`);
      return;
    }
    const upHead = this.at(this.pos.offset(0, 2.1, 0));
    if (this.isWater(eyePos()) && !this.soonOut() && ((b.oxygenLevel ?? 20) < 18 || (upHead?.boundingBox === 'block' && (b.oxygenLevel ?? 20) < 18))) { /* head under at air 15 still drowned when the loop froze a few seconds (CropTopher #361, WheatneyHoeston #351) */
      this.seize('running out of air');
      this.swamTo = 0;
      const t = Date.now(); let lastY = this.pos.y, lastT = t, logT = 0, routes = 0; const tried = new Set(), triedDig = new Set();
      const equipDig = async (blk, ms) => {
        const tl = this.toolFor(blk);
        if (tl) { try { await withTimeout(b.equip(tl, 'hand'), 1000, 'x'); } catch (_) {} }
        if (this.solid(this.pos.floored().offset(0, -1, 0))) {
          b.setControlState('jump', false);
          for (let k = 0; k < 9 && !b.entity.onGround && !this.ended && b.health > 0; k++) await sleep(50);
        }
        const prevType = blk.type;
        try { await withTimeout(b.dig(blk, true), ms, 'x'); } catch (_) {}
        finally { b.setControlState('jump', true); lastT = Date.now(); lastY = this.pos.y; }
        return this.at(blk.position)?.type !== prevType;
      };
      await b.look(b.entity.yaw, Math.PI / 2, true);
      while (Date.now() - t < 30000 && !this.ended && b.health > 0 && this.isWater(eyePos())) {
        try { b.pathfinder.setGoal(null); } catch (_) {}
        b.setControlState('forward', false); b.setControlState('sprint', false); b.setControlState('jump', true);
        if ((b.oxygenLevel ?? 20) < 12 && this.find('bucket')) { try { await withTimeout(b.equip(this.find('bucket'), 'hand'), 1000, 'x'); await b.look(b.entity.yaw, 0.3, true); b.activateItem(); await sleep(150); } catch (_) {} }
        const up = this.at(this.pos.offset(0, 2.1, 0));
        const upBreathable = !!(up && !this.solid(up.position) && !this.isWater(up.position) && !this.isLava(up.position));
        if (up && up.boundingBox !== 'block') { // open above (air, or more water): centre in the column, then rise
          // Off centre, the 0.6-wide box catches the ceiling of the next column and hangs at y .20 under open water. Only
          // centring under *air* drowned lives #677, #683, #685 and #688 there. Held against the current until centred.
          const f = this.pos.floored(), off = () => Math.max(Math.abs(f.x + 0.5 - this.pos.x), Math.abs(f.z + 0.5 - this.pos.z));
          if (off() > 0.15) {
            const c0 = Date.now(), y0 = this.pos.y;
            while (off() > 0.1 && off() < 1 && Date.now() - c0 < 900 && b.health > 0 && !this.ended) {
              await b.look(Math.atan2(-(f.x + 0.5 - this.pos.x), -(f.z + 0.5 - this.pos.z)), 0, true); b.setControlState('forward', true); await sleep(50);
            }
            b.setControlState('forward', false); await b.look(b.entity.yaw, Math.PI / 2, true); await sleep(200);
            T.record('body.airCentre', off() <= 0.2 || this.pos.y > y0 + 0.3, Date.now() - c0, '');
            // The current holds it there: take out the ceiling cell it hangs on.
            if (this.pos.y <= y0 + 0.1 && off() > 0.2) {
              const lid = [-0.3, 0.3].flatMap((x) => [-0.3, 0.3].map((z) => this.at(this.pos.offset(x, 1.95, z).floored()))).find((k) => k?.boundingBox === 'block' && !triedDig.has(k.position.toString()) && !this.lavaNear(k.position));
              if (lid) { this.log(`  air: hung up under ${lid.name} at ${lid.position}; digging it`); if (!(await equipDig(lid, 5000))) triedDig.add(lid.position.toString()); }
            }
          }
        } else if (up?.boundingBox === 'block') {
          const f = this.pos.floored();
          const findOpen = (maxR) => {
            for (let r = 1; r <= maxR; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (let y = -1; y <= 3; y++) {
              const c = f.offset(x, y, z);
              if (this.isWater(c) && this.isAir(c.offset(0, 1, 0)) && !tried.has(c.toString())) return c;
            }
            return null;
          };
          const findDry = (maxR) => {
            for (let r = 1; r <= maxR; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (const y of [0, 1, 2, -1]) {
              if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
              const c = f.offset(x, y, z);
              if (tried.has('dry:' + c.toString())) continue;
              if (!this.solid(c) && !this.isWater(c) && !this.isLava(c) && !this.solid(c.offset(0, 1, 0)) && !this.isWater(c.offset(0, 1, 0)) && !this.isLava(c.offset(0, 1, 0))) return c;
            }
            return null;
          };
          const isQuick = (blk) => {
            if (/^(dirt|grass_block|coarse_dirt|podzol|sand|red_sand|gravel|clay|mud|snow|snow_block|.*_leaves)$/.test(blk.name)) return true;
            // Under water every roof is wet: refusing wet stone left a diamond pickaxe unused while it swam a 6-cell route and drowned (life #708).
            if (!this.lavaNear(blk.position)) {
              try { const dt = blk.digTime(this.toolFor(blk)?.type ?? null, false, true, !this.solid(f.offset(0, -1, 0)), [], b.entity.effects); return Number.isFinite(dt) && dt < 5000; } catch (_) {}
            }
            return false;
          };
          // The spots below are picked in a straight line, walls or not: 40 of them in turn under one dirt block, 90 s (26 Dec).
          // First the way that connects; failing that, soft ground overhead comes out at once.
          // Air already gone: a 5-cell swim under dirt never finished, drowned at air -1 (life #702). Dig the roof first.
          if ((b.oxygenLevel ?? 20) < 8 && isQuick(up) && !triedDig.has(up.position.toString())) {
            this.log(`  air: ${up.name} above head and air ${b.oxygenLevel}; digging up through it`);
            if (!(await equipDig(up, 5500))) triedDig.add(up.position.toString());
            continue;
          }
          if (routes < 3) {
            routes++;
            const route = this.airRoute();
            if (route && !(isQuick(up) && !triedDig.has(up.position.toString()) && route.length > 6 && this.isAir(up.position.offset(0, 1, 0)))) {
              this.log(`  air: roof of ${up.name}; swimming ${route.length} cells to air at ${route[route.length - 1]}`);
              if (await this.swimRoute(route)) break;
              continue;
            }
          }
          if (isQuick(up) && !triedDig.has(up.position.toString())) {
            this.log(`  air: ${up.name} above head; digging up through it`);
            if (!(await equipDig(up, 5500))) triedDig.add(up.position.toString());
            continue;
          }
          const nearOpen = (this.swamTo || 0) >= 4 ? null : findOpen(3), nearDry = nearOpen ? null : findDry(3);
          if (nearOpen) {
            tried.add(nearOpen.toString()); this.swamTo = (this.swamTo || 0) + 1;
            this.log(`  air: roof of ${up.name}; swimming to open water at ${nearOpen}`);
            await b.lookAt(nearOpen.offset(0.5, 1, 0.5), true); b.setControlState('forward', true); b.setControlState('jump', true); await sleep(650); b.setControlState('forward', false); continue;
          }
          if (nearDry) {
            tried.add('dry:' + nearDry.toString());
            this.log(`  air: swimming to nearby dry pocket at ${nearDry}`);
            try { await withTimeout(b.pathfinder.goto(new goals.GoalBlock(nearDry.x, nearDry.y, nearDry.z)), 2500, 'x'); } catch (_) { b.pathfinder.setGoal(null); }
            if (!this.isWater(eyePos())) break; continue;
          }
          const upKey = up.position.toString();
          if (!triedDig.has(upKey) && isQuick(up)) {
            this.log(`  air: quick ${up.name} above head; digging up through it`);
            const broke = await equipDig(up, 5500);
            if (!broke) triedDig.add(upKey); else continue;
          } else if ((this.swamTo || 0) < 3) {
            this.swamTo = (this.swamTo || 0) + 1;
            const open = findOpen(10);
            if (open) { tried.add(open.toString()); this.log(`  air: roof of ${up.name}; swimming to open water at ${open}`); await b.lookAt(open.offset(0.5, 1, 0.5), true); b.setControlState('forward', true); b.setControlState('jump', true); await sleep(700); b.setControlState('forward', false); continue; }
            const dry = findDry(10);
            if (dry) { tried.add('dry:' + dry.toString()); this.log(`  air: no open water; swimming back to the dry pocket at ${dry}`); try { await withTimeout(b.pathfinder.goto(new goals.GoalBlock(dry.x, dry.y, dry.z)), 3000, 'x'); } catch (_) { b.pathfinder.setGoal(null); } if (!this.isWater(eyePos())) break; continue; }
          }
          const sideBlk = SIDES.map(([dx, dz]) => this.at(f.offset(dx, 1, dz))).find((sb) => sb?.boundingBox === 'block' && !triedDig.has(sb.position.toString()) && isQuick(sb));
          if (sideBlk && triedDig.has(upKey)) {
            this.log(`  air: ${up.name} overhead failed; digging side ${sideBlk.name}`);
            if (!(await equipDig(sideBlk, 5500))) triedDig.add(sideBlk.position.toString());
          } else if (!triedDig.has(upKey)) {
            this.log(`  air: roof ${up.name} above head; digging it`);
            if (!(await equipDig(up, 8000))) triedDig.add(upKey);
          }
        }
        if (Date.now() - logT > 1000) { logT = Date.now(); this.log(`  air: y ${this.pos.y.toFixed(2)}, air ${b.oxygenLevel}, head in ${this.at(eyePos())?.name}, above ${this.at(this.pos.offset(0, 2.1, 0))?.name}`); }
        if (this.pos.y > lastY + 0.4) { lastY = this.pos.y; lastT = Date.now(); }
        else if (Date.now() - lastT > 1500) { // not rising: build a pillar under its own feet (never swim sideways away from air overhead)
          const blk = this.items().find((i) => FILLER.includes(i.name));
          const floor = this.at(this.pos.offset(0, -0.5, 0).floored());
          if (blk && floor?.boundingBox === 'block') {
            this.log(`  air: not rising; pillaring up with ${blk.name}`);
            try { await withTimeout(b.equip(blk, 'hand'), 4000, 'equipping'); await b.look(b.entity.yaw, -Math.PI / 2, true); b.setControlState('jump', true); await sleep(350); await withTimeout(b.placeBlock(this.at(floor.position), new Vec3(0, 1, 0)), 1500, 'x'); } catch (e) { this.log(`  air: pillar failed: ${e.message}`); }
            await b.look(b.entity.yaw, Math.PI / 2, true);
          } else if (!upBreathable) {
            const f = this.pos.floored(); let best = null;
            for (let r = 1; r <= 8 && !best; r++) for (let x = -r; x <= r && !best; x++) for (let z = -r; z <= r && !best; z++) for (let y = 0; y <= 6; y++) { const c = f.offset(x, y, z); if (this.isWater(c) && this.isAir(c.offset(0, 1, 0))) { best = c; break; } }
            this.log(`  air: not rising and nothing to pillar with; swimming to ${best || 'nowhere found'}`);
            if (best) { await b.lookAt(best.offset(0.5, 1, 0.5), true); b.setControlState('forward', true); await sleep(600); b.setControlState('forward', false); await b.look(b.entity.yaw, Math.PI / 2, true); }
          }
          lastT = Date.now(); lastY = this.pos.y;
        }
        await sleep(150);
      }
      { const ref = Date.now(); /* eyes can clear for a tick and then sink: keep jump until air is back, roof or not */
        while (Date.now() - ref < 8000 && !this.ended && b.health > 0 && (this.isWater(eyePos()) ? Date.now() - ref < 2500 : (b.oxygenLevel ?? 20) < 18)) { /* still under after 2.5 s of jumping: the next round looks for another way up */
          try { b.pathfinder.setGoal(null); } catch (_) {}
          b.setControlState('sneak', false); b.setControlState('jump', true);
          await sleep(150);
        } }
      this.log(`  air: rescue ended at y ${this.pos.y.toFixed(1)}, head in ${this.at(eyePos())?.name}, air ${b.oxygenLevel}`);
      const stillWet = () => this.isWater(this.pos) || this.isWater(this.pos.offset(0, 1, 0)) || this.isWater(eyePos()) || (!b.entity.onGround && this.isWater(this.pos.offset(0, -1, 0)));
      if (stillWet() && !(this.swimmingUntil > Date.now())) await this.outOfWater(true); /* on a swim across: head up, then on with it */ /* underground estate water: skipping this sank it again (WheatneyHoeston #351) */
      if (!stillWet()) b.setControlState('jump', false);
      else b.setControlState('jump', true); /* still wet: keep the head up for the next reflex */
      T.record('body.airRescue', !this.isWater(eyePos()) && b.health > 0, Date.now() - t, `air ${b.oxygenLevel} y ${this.pos.y.toFixed(1)}`);
      return;
    }
    if (this.unburying) return; // two diggers at once stop each other: 20 to dead (arena)
    const eye = this.at(eyePos());
    if (eye?.boundingBox === 'block' && eye.shapes?.[0]?.[4] === 1 && !/door|gate|chest|glass|leaves|bed$|slab|stairs/.test(eye.name)) {
      this.seize(`inside ${eye.name}`);
      // Gravel or sand: digging the block at the eyes only brings the next one down (9 hits, 18 -> 7 health, in a gravel
      // column). Dig out sideways where the side is not more of it, and step out.
      if (/gravel|sand|powder/.test(eye.name)) {
        const f = this.pos.floored(), fall = (q) => /gravel|sand|powder/.test(this.at(q)?.name || '');
        const side = SIDES.map(([x, z]) => f.offset(x, 0, z)).sort((u, v) => (fall(u.offset(0, 1, 0)) + fall(u.offset(0, 2, 0))) - (fall(v.offset(0, 1, 0)) + fall(v.offset(0, 2, 0))))[0];
        for (const q of [side.offset(0, 1, 0), side]) { const k = this.at(q); if (k && k.boundingBox === 'block') { try { const t = this.toolFor(k); if (t) await withTimeout(b.equip(t, 'hand'), 1500, 'x'); await withTimeout(b.dig(k, true), 4000, 'x'); } catch (_) {} } }
        try { await b.lookAt(side.offset(0.5, 1.6, 0.5), true); b.setControlState('forward', true); await sleep(700); } finally { b.setControlState('forward', false); }
        this.log(`  escaped ${eye.name} sideways to ${this.pos.floored()}`);
        return;
      }
      await this.unbury(); return;
    }

    // On fire with a water bucket, in the overworld: water at the feet puts it out at once, then scoop it back. Out
    // of a lava pool beside the obsidian mould it burned from 9 to dead with a water bucket in the pack.
    if (((b.entity.metadata?.[0] || 0) & 1) && this.dim === 'overworld' && !this.isWater(this.pos.floored()) && this.find('water_bucket') && !this.lavaNear(this.pos.floored()) && this.due('douse', 3000)) {
      const ground = this.at(this.pos.offset(0, -0.5, 0).floored());
      if (ground?.boundingBox === 'block') {
        this.seize('on fire: water at the feet');
        try {
          await withTimeout(b.equip(this.find('water_bucket'), 'hand'), 1500, 'x');
          if (b.heldItem?.name !== 'water_bucket') return;
          await b.look(b.entity.yaw, -Math.PI / 2, true);
          b.activateItem(); await sleep(450);
          const w = this.pos.floored(); if (this.isWater(w) && this.find('bucket')) { await withTimeout(b.equip(this.find('bucket'), 'hand'), 1500, 'x'); await b.look(b.entity.yaw, -Math.PI / 2, true); b.activateItem(); await sleep(250); }
          this.log(`  doused the fire with the water bucket (health ${Math.round(b.health)})`);
        } catch (_) {}
        return;
      }
    }
    // On fire with no water bucket: fire outlasts the lava by 15 s and armour does not stop it (full iron, 20 to 1, life
    // #208, walking off the lava and burning). Water within 10 puts it out: run into it.
    if (((b.entity.metadata?.[0] || 0) & 1) && this.dim === 'overworld' && !this.isWater(this.pos.floored()) && !this.find('water_bucket') && !this.isLava(this.pos.floored()) && this.due('firewater', 4000)) {
      const w = this.blocks(['water'], 10, 40).filter((q) => !this.solid(q.offset(0, 1, 0)) && !this.lavaNear(q)).sort((u, v) => u.distanceTo(this.pos) - v.distanceTo(this.pos))[0];
      if (w) {
        this.seize('on fire: running into water');
        try { b.pathfinder.setGoal(new goals.GoalNear(w.x, w.y, w.z, 0.6)); const t = Date.now(); while (Date.now() - t < 4000 && !this.isWater(this.pos.floored())) await sleep(100); } catch (_) {}
        b.pathfinder.setGoal(null);
        this.log(`  on fire: ${this.isWater(this.pos.floored()) ? 'put out in the water' : 'did not reach the water'} at ${w} (health ${Math.round(b.health)})`);
        return;
      }
    }
    // Magma underfoot burns 1 a half second: a fortress corridor ran onto a field of it and it stood there from 12 to
    // dead, the lava reflex fleeing across more of it. Crouch (no magma damage while sneaking) and step off.
    { const ub = this.at(this.pos.offset(0, -0.3, 0).floored());
      if (ub?.name === 'magma_block' && b.entity.onGround) {
        this.seize('standing on magma');
        b.setControlState('sneak', true);
        const f = this.pos.floored(); let best = null;
        for (let r = 1; r <= 4 && !best; r++) for (let x = -r; x <= r && !best; x++) for (let z = -r; z <= r && !best; z++) {
          const c = f.offset(x, 0, z), fl = this.at(c.offset(0, -1, 0));
          if (fl?.boundingBox === 'block' && fl.name !== 'magma_block' && !this.solid(c) && !this.solid(c.offset(0, 1, 0)) && !this.lavaNear(c)) best = c;
        }
        try { if (best) { b.pathfinder.setGoal(new goals.GoalBlock(best.x, best.y, best.z)); const t = Date.now(); while (Date.now() - t < 4000 && !this.pos.floored().equals(best)) { b.setControlState('sneak', true); await sleep(100); } } else await sleep(1500); } catch (_) {}
        b.pathfinder.setGoal(null); b.setControlState('sneak', false);
        this.log(`  magma: ${best ? `stepped off to ${best}` : 'no ground without magma within 4; crouched'}`); return;
      } }
    if (Date.now() - this.hurtAt < 1500 && this.lavaNear(this.pos.floored()) && !this.hostiles(5).length) {
      this.seize('burned by lava close by');
      const f = this.pos.floored(), l = [[0, 0], ...SIDES].map(([x, z]) => f.offset(x, 0, z)).find((c) => this.isLava(c)) || f.offset(0, -1, 0);
      await this.flee({ position: l.offset(0.5, 0, 0.5) }, 6, 2500); return;
    }
    const hurt = Date.now() - this.hurtAt < 2500, sealed = this.sealed();
    if (sealed && Date.now() - (this.mobHurtAt || 0) < 1200) {
      const intruder = this.hostiles(7).sort((x, y) => x.position.distanceTo(this.pos) - y.position.distanceTo(this.pos))[0];
      if (intruder) {
        this.noBunkerUntil = Date.now() + 30000; this.escapeUntil = Date.now() + 45000;
        const f = this.pos.floored(); for (const [x, z] of SIDES) { const q = f.offset(x, 0, z); if (this.solid(q)) { await this.rawDig(q).catch(() => {}); if (!this.solid(q)) break; } }
        this.log(`  hostile hit inside sealed cell: opening it to fight ${intruder.name}`);
        await this.fight(intruder, { flee: 0, commit: true, hold: true, ms: 8000 }); return;
      }
      this.noBunkerUntil = Date.now() + 30000; this.escapeUntil = Date.now() + 45000;
    }
    const dist = (m) => m.position.distanceTo(this.pos);
    // In its alcove with health to spare the blaze skill has the controls: this reflex walled it in 15 s at a time, 7 shots in 9 min.
    const stand = this.blazeStand && Date.now() < this.blazeStand.until && b.health >= 10 && this.pos.distanceTo(this.blazeStand.at) < 1.6;
    const close = sealed || this.noReflexFight ? [] : this.hostiles(18).filter((m) => {
      if (stand && m.name === 'blaze') return false;
      // A blaze behind a wall is no threat, and right after a spell in cover that cost nothing there is time to move on: it
      // walled in every 8-15 s for 16 minutes at health 20, and could neither fight nor leave (life #689).
      if (/^(blaze|wither_skeleton|skeleton)$/.test(m.name) && hp >= 10 && Date.now() < (this.blazeSwordUntil || 0)) return false; // the blaze skill is at them with the sword
      if (m.name === 'blaze' && !hurt && (Date.now() < (this.coverOkUntil || 0) || !this.sees(m))) { if (this.due('blazeCalm', 10000)) T.record('body.blazeCalm', true, 0, `${Math.round(dist(m))} away`); return false; }
      const d = dist(m), dy = Math.abs(m.position.y - this.pos.y);
      // A drowned throws its trident from range: 17 hits in 12 s from one in the water with no reaction at all (life #234),
      // the bot treating it as out of reach. Hurt with one about, it counts like an archer.
      const ranged = ARCHERS.test(m.name) || m.name === 'drowned';
      if ((this.ignore?.get(m.id) || 0) > Date.now() && !(hurt && (d < 3 || m.name === 'drowned' || ARCHERS.test(m.name)))) return false; /* an ignored skeleton still shoots from 16: life #755 kept taking arrows after ignoring it */
      if (m.name === 'creeper') return d < 6.5 && dy < 4;
      if (m.name === 'phantom') return d < 14 && dy < 9;
      if (ARCHERS.test(m.name || '') && this.weapon() && d < 16 && dy < 6) return true; /* skeletons shoot from 16: waiting to be hurt walked it into the arrows with its back turned */
      return (d < 5 && dy < 3) || (hurt && ranged);
    }).sort((x, y) => dist(x) - dist(y));
    if (close.some((m) => m.name === 'drowned') && (b.entity.isInWater || this.isWater(this.pos) || this.isWater(this.pos.offset(0, 1, 0)))) {
      this.seize('drowned nearby: getting out of water');
      const t0 = Date.now(); await this.outOfWater(true);
      T.record('body.drownedShore', !b.entity.isInWater && !this.isWater(this.pos), Date.now() - t0, '');
      return;
    }
    // Neutral mobs: hit back only when they are clearly the ones hitting (two hits in 3 s). A fall or a burn with a
    // zombified piglin standing by started a fight with its whole group, which killed it in six seconds.
    // Burns, falls and drowning do not count: a fire tick twice beside zombified piglins started the fights that killed every Nether arrival.
    const recentHits = (this.mobHurtTimes || []).filter((t) => Date.now() - t < 3000).length, mobHurt = Date.now() - (this.mobHurtAt || 0) < 2500;
    // One hit is enough when a zombified piglin is in arm's reach and nothing hostile is: ten of them killed it in two
    // seconds while it stood eating, the first hit having counted for nothing.
    const zpClose = mobHurt && !this.hostiles(5).length && Object.values(b.entities).some((e) => /^(zombified_piglin|piglin)$/.test(e.name || '') && e.position.distanceTo(this.pos) < 2.8);
    const byOther = this.lastHitBy && Date.now() - this.lastHitBy.at < 3000 && !NEUTRAL.test(this.lastHitBy.name);
    if (hurt && !byOther && (recentHits >= 2 || zpClose)) { // hit twice with no hostile in reach: the neutral mobs close by have turned; mark them all
      const near = Object.values(b.entities).filter((e) => /^(zombified_piglin|piglin|enderman|wolf|bee|iron_golem|polar_bear|llama|goat|dolphin)$/.test(e.name || '') && e.position.distanceTo(this.pos) < (e.name === 'zombified_piglin' ? 12 : 5)); // the whole group turns together
      if (near.length && !this.hostiles(5).length) { this.angry ||= new Map(); for (const e of near) this.angry.set(e.id, Date.now() + 60000); this.log(`  ${near.map((e) => e.name).join(',')} turned on us: hostile for a minute`); }
    }
    if (!close.length && hurt && (recentHits >= 2 || zpClose) && !sealed && !this.noReflexFight) { const m = this.mob(/^(enderman|piglin|zombified_piglin|wolf|bee|iron_golem)$/, 3); if (m) close.push(m); }
    // Ghast fire: 4 a hit every 3 s from out of sight while it stood on a bridge over a cavern, nothing in reach
    // (dead in 7 s). Out of the open: dig in and seal the hole.
    // ...not blaze fire: two blazes 6+ away were taken for a ghast 88 away, and 20 s of failed digging on a fortress bridge killed it (life #238).
    if (mobHurt && this.dim === 'the_nether' && !sealed && !this.noReflexFight && !this.hostiles(6).length && !this.mob(/^blaze$/, 32) && (Date.now() - (this.ghastAt || 0) > 15000)) {
      // Running over a gap: a ghast aims at where it is, so the run itself is the cover. Stopped for walls on a bridge one
      // block thick it stood still for 8 s, and the next ball took the floor (life #750, 6 pearls).
      if (this.dashing && Date.now() - this.dashing < 1500) { this.ghastAt = Date.now() - 12000; T.record('body.ghast.runOn', true, 0, ''); return; }
      this.ghastAt = Date.now();
      const g = this.mob(/^ghast$/, 120);
      this.seize(`hit from afar in the Nether${g ? ` (ghast ${Math.round(g.position.distanceTo(this.pos))} away)` : ''}; taking cover`);
      const ghastClear = (t) => Date.now() - t > 4000 && !this.hostiles(32).length && !this.mob(/^ghast$/, 90) && Date.now() - this.hurtAt > 4000;
      if (await this.bunker()) { this.log('  hid in the ground from ghast fire'); const t = Date.now(); while (Date.now() - t < 20000 && !this.ended && b.health > 0 && this.sealed() && !ghastClear(t)) { await sleep(500); await this.eatInCover(); } }
      // On a fortress bridge there is no ground to dig into ("air two down"): a skeleton shot it from 16 to dead in 12 s,
      // the bunker failing twice (life #236). Blocks round it instead, then wait for the shooter to lose sight.
      else {
        // Open overhead, the lid has nothing to stand on; four walls two high still stop arrows and fireballs from the side.
        await this.wallIn('nether cover'); const f = this.pos.floored();
        const walled = () => SIDES.every(([x, z]) => this.solid(f.offset(x, 0, z)) && this.solid(f.offset(x, 1, z)));
        if (walled()) {
          this.log('  nether cover: four walls up'); const t = Date.now();
          while (Date.now() - t < 20000 && !this.ended && b.health > 0 && walled() && this.pos.floored().equals(f) && !ghastClear(t)) {
            if (this.hurtAt > t + 400 && Date.now() - this.hurtAt < 700 && this.hostiles(5).length) {
              const foe = this.hostiles(5)[0]; if (foe) await this.fight(foe, { flee: 0, commit: true, ms: 8000 }); break;
            }
            await sleep(500);
            await this.eatInCover();
          }
        }
      }
      return;
    }
    if (close.length) {
      if (close.some((e) => e.name === 'phantom') && this.roof() === null && this.items().some((i) => FILLER.includes(i.name))) { const f = this.pos.floored(), base = f.offset(1, 0, 0), post = base.offset(0, 1, 0), q = f.offset(0, 2, 0); if (!this.solid(q)) { if (!this.solid(base)) await this.rawPlace(base); if (!this.solid(post)) await this.rawPlace(post); if (!this.solid(q)) await this.rawPlace(q); } }
      const shooter = close.filter((e) => ARCHERS.test(e.name || '')).sort((x, y) => dist(x) - dist(y))[0];
      const meleeClose = close.find((e) => e.name !== 'creeper' && !ARCHERS.test(e.name || '') && dist(e) < 5.5);
      const m = meleeClose || shooter || close[0], armed = !!this.weapon(); let stand = false; /* clear rushing zombies first instead of walking past them into a creeper and skeletons */
      // Judge the whole group that will join in, not only the ones already in reach: one zombie with four behind it is not one zombie.
      const crowd = this.hostiles(12).filter((e) => Math.abs(e.position.y - this.pos.y) < 4 && !((this.ignore?.get(e.id) || 0) > Date.now() && !(Date.now() - (this.hurtAt || 0) < 2500 && ARCHERS.test(e.name || ''))));
      const pack = (crowd.length > close.length ? crowd : close).filter((e) => e.name !== 'creeper'); /* a creeper's 6 dps over the whole melee made 2 zombies + 2 skeletons cost ~75 of 20, so it ran and the skeletons shot it */
      const { cost, fast } = this.assess(pack.length ? pack : (crowd.length > close.length ? crowd : close));
      const hits = (this.hurtTimes || []).filter((t) => Date.now() - t < 8000).length;
      // A skeleton is slow and shoots only within 16: running always works on it, being hit or not. Calling it "cannot
      // outrun" sent it into a dig-in loop beside water (refused at once, ten times a second) until it was at 3 health.
      // A blaze flies and shoots to 48: three of them took it 20 to dead in 18 s of running across a fortress (life #255).
      const outrun = m.name !== 'blaze' && ((ARCHERS.test(m.name || '') && !this.hostiles(16).some((e) => !ARCHERS.test(e.name || '') && MOBSTAT[e.name]?.[2])) || !fast && hits < 2 && !b.entity.isInWater && !(Date.now() - (this.fleeSince || 0) < 30000 && this.fleeHits >= 3)); // running only works from slow mobs that are not already hitting us
      // One skeleton alone: running keeps it in its sights (18 -> 7 health over 90 s of fleeing in a cave); four sword hits end it.
      const loneArcher = ARCHERS.test(m.name || '') && armed && hp >= 4 && this.hostiles(16).length === 1; /* at 1 health it ran from a skeleton and kept being shot (life #755) */
      const cubeFight = /^(magma_cube|slime)$/.test(m.name || '') && armed && hp >= 8 && crowd.length <= 2;
      // No food and not full: health lost now does not come back. A zombie fight "costing ~8 of 14" took 10, then the
      // next one at 12 left it at 2, and it died crossing to the farm for food. Keep a wider margin then.
      const noFood = b.food < 18 && !this.foodCount();
      const margin = Math.max(2, Math.min(10, Number(this.mem?.tactics?.fightMargin) || 4));
      const shielded = !!(this.find('shield') || b.inventory.slots[45]?.name === 'shield');
      const packClear = armed && shielded && pack.length > 0 && pack.length <= 5 && pack.every((e) => /^(zombie|husk|drowned|zombie_villager|skeleton|stray|bogged|parched)$/.test(e.name || '')) && (hp >= 4 || (hp >= 2 && pack.length <= 2)); /* sword + shield beats zombies/skeletons; running turned its back on skeletons and killed 5 of 6 runs */
      const boomNear = !shielded && this.hostiles(9).some((e) => e.name === 'creeper'); /* with a shield, fight() knocks back and blocks creepers instead of fleeing into skeleton fire */
      // A creeper fought "for ~17 of 20" took 7 at once and a second one joined: never stand and swing at a creeper, run.
      // One creeper alone and a good sword in hand: duelCreeper. Running from one for 70 s led into the water and a drowned's trident (life #769).
      const duel = m.name === 'creeper' && !this.noDuel && hp >= 13 && /^(iron|diamond|netherite)_(sword|axe)$/.test(this.weapon()?.name || '') && !b.entity.isInWater && crowd.every((e) => e.id === m.id) && !this.hostiles(14).some((e) => e.id !== m.id);
      const win = duel || m.name !== 'creeper' && !boomNear && (cost < hp - (noFood ? Math.max(7, margin + 2) : margin) || loneArcher || cubeFight || packClear || this.fatalist());
      if (!win) {
        // Not with one in reach: the door takes seconds to open. The escape used body.dig/goto, which wait on gate(), which
        // waited on this reflex: it stood 60 s at the door while a zombie hit it 9 times, dead (life #216). It calls the bot
        // directly now (estate.js), and 10 s is all it gets.
        if (this.refugeEscape && !sealed && m.name !== 'creeper' && !this.hostiles(5).length && Date.now() - (this.refugeTriedAt || 0) > 15000 && await withTimeout(this.refugeEscape(true), 3000, 'checking the refuge').catch(() => false)) {
          this.refugeTriedAt = Date.now();
          this.seize(`${crowd.length || 1}x ${m.name}: into the refuge`);
          let inn = false;
          try { inn = await withTimeout(this.refugeEscape(), 10000, 'getting into the refuge'); } catch (e) { this.log(`  refuge escape: ${e.message}`); try { b.pathfinder.setGoal(null); b.stopDigging(); } catch (_) {} }
          if (inn) { this.log('  sealed in the refuge'); const t = Date.now(); while (Date.now() - t < 30000 && !this.ended && b.health > 0 && this.hostiles(10).length && this.sealed()) await sleep(500); if (this.sealed() && !this.hostiles(12).length && this.refugeExit) await withTimeout(this.refugeExit(), 8000, 'leaving refuge').catch(() => {}); return; }
        }
        // Ground a pickaxe goes through at once (netherrack, dirt): down and sealed in a second, quicker than a pillar's
        // three jumps. Six angry zombified piglins took it from 16 to dead during one perch climb. Then sit tight while
        // they lose interest.
        { const under = this.at(this.pos.floored().offset(0, -1, 0)), pk = this.best('pickaxe');
          if (under && pk && Date.now() > (this.noBunkerUntil || 0) && !this.hostiles(8).some((e) => e.name === 'creeper') && under.digTime(pk.type, false, false, false, [], b.entity.effects) < 400 && crowd.length >= 2 && (this.seize(`${crowd.length}x ${m.name}: digging in, quicker than a pillar`), await this.bunker())) {
            this.log(`  hid in the ground from ${crowd.length} ${m.name}`);
            // "Sealed" in deepslate, it went on being hit from 13 to dead in 3 s, standing still. Hit in there: say from where,
            // and come out fighting rather than wait.
            const t = Date.now(); while (Date.now() - t < 40000 && !this.ended && b.health > 0 && this.hostiles(10).length && this.sealed()) {
              await sleep(500);
              if (this.hurtAt > t + 400 && Date.now() - this.hurtAt < 600) { const f = this.pos.floored();
                this.log(`  hit while sealed at ${f}: ${this.hostiles(5).map((e) => `${e.name}@${['x', 'y', 'z'].map((k) => (e.position[k] - this.pos[k]).toFixed(1)).join(',')}`).join(' ')}; diagonals ${[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, z]) => [0, 1].map((y) => this.at(f.offset(x, y, z))?.name).join('/')).join(' ')}`);
                this.noBunkerUntil = Date.now() + 30000; break; }
              await this.eatInCover();
            }
            if (Date.now() < (this.noBunkerUntil || 0)) { const foe = this.hostiles(5)[0]; if (foe) await this.fight(foe, { flee: 0, commit: true, ms: 8000 }); }
            return;
          } }
        // Walkers only (no archers, spiders or creepers): a 3-block pillar puts it above their reach, and it hits down
        // at them. Two zombies waiting at the Nether portal killed it twice within 15 s of arriving, running and digging in.
        // ...and no archer within 20: a pillar is a target stand (two skeletons shot it off one at 1 health).
        if (crowd.concat(close).every((e) => PERCHABLE.test(e.name || '')) && !this.hostiles(20).some((e) => ARCHERS.test(e.name || '')) && await this.perch()) { await this.fightFromPerch(); return; }
        if (outrun && m.name !== 'creeper' && dist(m) > 6 && !this.hostiles(8).some((e) => e.name === 'creeper') && await this.bunker()) return; // a skeleton's archer cover with a creeper beside: digging in stood still for the blast
        // Underground, running only meets more of the cave: a shaft into a cave of a skeleton, a zombie and a spider, and
        // arrows took it 18 to 6 in 10 s on the run, dead with the diamond pickaxe, chestplate and golden boots (life #220).
        // Wall in where it stands instead (archers cannot shoot through, walkers cannot reach), then wait them out.
        if (!this.unsticking && this.roof() !== null && this.dim !== 'the_nether' && !this.sealed() && !(Date.now() < (this.escapeUntil || 0)) && !this.hostiles(8).some((e) => e.name === 'creeper') && Date.now() - (this.wallTriedAt || 0) > 20000) { // 8, not 3: 7 blocks of wall took 3 s, the creeper 4 off walked up and blew (life #252)
          this.wallTriedAt = Date.now();
          const f = this.pos.floored();
          if (this.wallTrapHere(f) >= 2) {
            this.escapeUntil = Date.now() + 45000;
            this.log('  cave: already walled in here; skipping re-seal for 45s');
          } else {
            this.seize(`${close.length}x ${m.name} in a cave (cost ~${Math.round(cost)} of ${Math.round(hp)}): walling in`);
            // In a 1x1 shaft the cap overhead is the whole seal, and digging on down keeps it: no waiting there. A creeper
            // over a shaft held it 30 s a block, four times running, at y 5 to 1 (life #242).
            const shaft = this.solid(f.offset(0, -1, 0)) && SIDES.every(([x, z]) => this.solid(f.offset(x, 0, z)) && this.solid(f.offset(x, 1, z))); // floor too: a hole over a cave is no shaft
            if (await this.wallIn('cave')) { if (shaft) { this.wallIns?.pop(); this.shaftSealUntil = Date.now() + 20000; this.log('  cave: capped the shaft overhead; digging on'); return; } const t = Date.now(); while (Date.now() - t < 30000 && !this.ended && b.health > 0 && this.sealed() && this.hostiles(12).length) { await sleep(1000); await this.eatInCover(); } return; }
          }
        }
        // Capped in a shaft: stay in it. Running from the skeleton dug it straight back out, every 30 s (life #243).
        if (this.sealed() && Date.now() < (this.shaftSealUntil || 0)) return;
        if (outrun || m.name === 'creeper') {
          this.seize(`${close.length}x ${m.name}: fight would cost ~${Math.round(cost)} of ${Math.round(hp)} health; running`);
          if (Date.now() - (this.fleeSince || 0) > 30000) { this.fleeSince = Date.now(); this.fleeHits = 0; }
          const h0 = b.health, ran = await (ARCHERS.test(m.name || '') ? this.flee(m, 26, 12000) : this.flee(m)); if (b.health < h0) this.fleeHits++; // a skeleton shoots to 16+: five seconds of running left it in range, and three lives died fleeing
          if (ran === false && m.name !== 'creeper') { await this.fight(m, { flee: 0, commit: true, ms: 8000 }); return; }
          this.chase ||= new Map(); const c = this.chase.get(m.id) || { from: Date.now(), hurt: this.hurtAt }; this.chase.set(m.id, c);
          // A drowned waits in the water it has to cross: ignored, it took it from 18 to dead in 7 s. A creeper ignored
          // after 8 s of following blew up beside it at 7 health.
          // ...but a drowned that has not touched us in 60 s while we stand dry is stuck in its water: one held the runner
          // 80 min at y -56 "running" on the spot (Dec 25).
          const dryDrowned = m.name === 'drowned' && !b.entity.isInWater && Date.now() - c.from > 60000 && this.hurtAt <= c.hurt;
          if (dryDrowned) T.record('body.ignoreDrowned', true, Date.now() - c.from, '');
          if (Date.now() - c.from > (m.name === "creeper" ? 8000 : 20000) && this.hurtAt <= c.hurt && (m.name !== 'drowned' || dryDrowned) && m.name !== 'creeper') { (this.ignore ||= new Map()).set(m.id, Date.now() + (dryDrowned ? 300000 : 60000)); this.chase.delete(m.id); this.log(`  ${m.name} has not reached us in ${dryDrowned ? 60 : m.name === "creeper" ? 8 : 20}s: ignoring it for ${dryDrowned ? '5 min (stuck in its water)' : 'a minute'}`); }
          // Creepers that keep coming in a cave: 7 minutes of running from 2-3 of them at y 27, the coal never mined (life
          // #214). After 40 s of one, wall in with placed blocks (no digging, so no standing still for it) and let it go.
          if (m.name === 'creeper' && Date.now() - c.from > 40000 && !this.sealed()) {
            const f = this.pos.floored(), cells = [...SIDES.flatMap(([x, z]) => [f.offset(x, 0, z), f.offset(x, 1, z)]), f.offset(0, 2, 0)].filter((q) => !this.solid(q));
            const have = () => this.items().filter((i) => FILLER.includes(i.name)).reduce((a, i) => a + i.count, 0);
            if (have() >= cells.length) {
              this.seize(`creeper after us for ${Math.round((Date.now() - c.from) / 1000)} s: walling in`);
              await this.wallIn('creeper');
              if (this.sealed()) { this.chase.delete(m.id); (this.ignore ||= new Map()).set(m.id, Date.now() + 30000); const t = Date.now(); while (Date.now() - t < 20000 && this.mob(/^creeper$/, 6)) await sleep(1000); }
            }
          }
          if (!this.ended && b.health > 0 && b.health < 14 && this.hostiles(20).length && !this.hostiles(9).length) await this.bunker();
          return;
        }
        // Cannot outrun it: a 1x1 hole is out of reach of most of them; failing that, fighting beats being chased.
        if (m.name === 'blaze' && b.inventory.slots[45]?.name === 'shield' && armed && hp >= 11 && crowd.length <= 2) {
          this.seize(`${close.length}x blaze: fighting blaze with shield (cost ~${Math.round(cost)} of ${Math.round(hp)})`);
          stand = true;
        } else {
          const f = this.pos.floored(), canDigDown = this.solid(f.offset(0, -1, 0)) && this.solid(f.offset(0, -2, 0));
          // A creeper beside: 15 health and full iron went in one blast while it dug in from a spider (life #755). Away from the creeper first.
          const boom = m.name !== 'blaze' && this.hostiles(8).find((e) => e.name === 'creeper');
          if (boom && Date.now() - (this.boomRunAt || 0) > 6000) { this.boomRunAt = Date.now(); this.seize(`${m.name} here and a creeper ${dist(boom).toFixed(1)} off: away from the creeper, no digging in`); const h0 = b.health; await this.flee(boom, 14, 5000); T.record('body.creeperFirst', b.health > 0 && b.health >= h0 - 6, Date.now() - this.boomRunAt, `${m.name} hp ${Math.round(h0)}->${Math.round(b.health)}`); return; }
          const takeCover = dist(m) > 3 || m.name === 'blaze' || (close.length >= 3 && cost > hp * 2);
          this.seize(`${close.length}x ${m.name}: cannot outrun it (cost ~${Math.round(cost)}); ${takeCover ? (canDigDown ? 'digging in' : 'taking cover') : 'standing to fight'}`);
          if (takeCover) {
            if (canDigDown && !boom && await this.bunker()) { await this.eatInCover(); this.coverOkUntil = Date.now() + 15000; return; }
            if (!this.hostiles(8).some((e) => e.name === 'creeper')) {
              const skipWall = this.wallTrapHere(f) >= 2 || Date.now() < (this.escapeUntil || 0);
              const walled = (!skipWall && await this.wallIn('bridge cover')) || SIDES.every(([x, z]) => this.solid(f.offset(x, 0, z)) && this.solid(f.offset(x, 1, z)));
              if (walled) {
                const t = Date.now();
                while (Date.now() - t < 15000 && !this.ended && b.health > 0 && this.hostiles(12).length && (this.sealed() || SIDES.every(([x, z]) => this.solid(f.offset(x, 0, z)) && this.solid(f.offset(x, 1, z))))) {
                  await sleep(500);
                  if (this.hurtAt > t + 500 && Date.now() - this.hurtAt < 700) break;
                  await this.eatInCover();
                }
                if (!(this.hurtAt > t + 500 && Date.now() - this.hurtAt < 700)) { if (this.hurtAt <= t) this.coverOkUntil = Date.now() + 15000; return; }
              }
              if (!walled && await this.rawBlastWall(m)) {
                const t = Date.now();
                while (Date.now() - t < 8000 && !this.ended && b.health > 0 && this.hostiles(14).length && this.pos.floored().equals(f)) {
                  await sleep(400);
                  if ((this.hurtAt > t + 500 && Date.now() - this.hurtAt < 700) || dist(m) < 3.4) break;
                  await this.eatInCover();
                }
                if (!(this.hurtAt > t + 500 && Date.now() - this.hurtAt < 700) && dist(m) >= 3.4) { if (this.hurtAt <= t) this.coverOkUntil = Date.now() + 15000; return; }
              }
              if (!walled && ((m.name === 'blaze' && (crowd.length >= 2 || hp < 11)) || (close.length >= 3 && hp < 10))) { await this.flee(m, 16, 3500); return; }
            }
          }
          stand = true;
        }
      } else this.seize(`fighting ${m.name}${close.length > 1 ? ` (+${close.length - 1})` : ''} (expected cost ~${Math.round(cost)} of ${Math.round(hp)})`);

      // Nothing else works (cannot outrun, no hole): fight it out. Breaking off every second to judge again, three
      // spiders took it from 20 to dead in 10 s while it re-equipped and turned instead of swinging.
      // Eat between rounds: the eat reflex sat behind this branch, so the runner went 20 -> 0 in 30 s against two wither
      // skeletons and a blaze at hunger 16 with 32 bread (06:10, 25 Dec). At hunger 20 the saturation of one bread heals
      // ~1 health per half second; below 18 nothing heals at all.
      if (hp < 16 && b.food < 20 && this.foods().length && !b.currentWindow && !this.hostiles(3.8).some((e) => !ARCHERS.test(e.name || '')) && this.due('eatFight', 2500)) {
        let ok = false; try { ok = await this.eat(); } catch (e) { this.log(`eating mid-fight failed: ${e.message}`); }
        T.record('body.eatFight', !!ok, 0, `hp ${Math.round(hp)} food ${b.food} vs ${m.name}`);
      }
      const noCommit = m.name === 'blaze' && (crowd.length >= 3 || hp < 10);
      const duelAt = Date.now(), won = duel ? await this.duelCreeper(m) : await this.fight(m, (stand && !noCommit) ? { flee: 0, commit: true } : { flee: noCommit ? 6 : (packClear ? 2 : (cost < hp - 3 || fast ? 2 : 6)), ...(noCommit ? { commit: false, ms: 6000 } : {}) });
      if (duel) T.record('body.creeperDuel', !!won && b.health > 0 && b.health >= hp - 6, Date.now() - duelAt, `hp ${Math.round(hp)}->${Math.round(b.health)}${won ? '' : ', not killed'}; hits ${this.lastDuel?.hits}, runs ${this.lastDuel?.runs}`);
      if (won && !this.ended) {
        const drop = b.nearestEntity((e) => e.name === 'item' && dist(e) < 5);
        if (drop) { try { const p = drop.position; await withTimeout(b.pathfinder.goto(new goals.GoalNear(p.x, p.y, p.z, 0)), 2500, 'x'); } catch (_) { b.pathfinder.setGoal(null); } }
      }
      return;
    }
    // After enough hits, a player is fled or fought on sight. Wary (3 hits) always runs; hostile (kill or ~5 hits)
    // fights when armed and the expected cost is affordable, otherwise runs.
    { const seen = [...this.reputedPlayers(18, 'hostile'), ...this.reputedPlayers(16, 'wary')].sort((a, c) => a.position.distanceTo(this.pos) - c.position.distanceTo(this.pos))[0];
      if (seen && !sealed) {
        const who = this.playerLabel(seen), stance = this.playerStance(who), cost = this.assess([seen]).cost;
        const canFight = stance === 'hostile' && this.weapon() && hp >= 12 && cost < hp - 3;
        this.seize(`${who} (${stance}, rep ${this.swarm?.reputation?.(who)?.score ?? '?'}) on sight: ${canFight ? 'attacking' : 'fleeing'}`);
        if (canFight) await this.fight(seen, { flee: 6, leash: 28, ms: 20000 });
        else await this.flee(seen, 22, 8000);
        return;
      } }
    const edible = this.foods().length || (b.food < 8 && this.count('rotten_flesh'));
    if (edible && !this.striking && !this.roomFight && (b.food <= 14 || (hp < 15 && b.food < 20) || (this.dim === 'the_nether' && b.food < 18 && hp < 20)) && !b.targetDigBlock && !b.currentWindow && this.due('eat', 4000)) { this.seize('eating'); try { await this.eat(); } catch (e) { this.log(`eating failed: ${e.message}`); await this.syncWindow(); this.timers.eat = Date.now() + 8000; } return; }
    if (hp < 9 && b.food >= 18 && !b.currentWindow && !hurt && !this.roomFight && !(Date.now() < (this.coverOkUntil || 0)) && Date.now() - (this.bunkerFailAt || 0) > 15000 && this.hostiles(20, 8).length > 0) { // hurt with mobs near: sit sealed in to heal
      this.seize('healing'); await this.bunker();
      const t = Date.now();
      while (Date.now() - t < 20000 && this.sealed() && b.health < 17 && b.food >= 18 && !this.ended && Date.now() - this.hurtAt > 1500 && (this.hostiles(20, 8).length > 0 || Date.now() - t < 3000)) await sleep(400);
      return;
    }
    if (!this.noGear && !b.currentWindow && !b.targetDigBlock && this.due('gear', 15000)) await this.wearBest();
  }
}

function guardPathfinderPhysics(bot, log) {
  for (const fn of bot.listeners('physicsTick')) {
    if (fn._pfGuarded || fn.name !== 'monitorMovement') continue;
    bot.removeListener('physicsTick', fn);
    const wrapped = function guardedMonitorMovement(...args) {
      try { const r = fn.apply(this, args); bot.pathfinder?.afterKeys?.(); return r; }
      catch (e) {
        if (e instanceof TypeError && /reading '(y|jump|x|z|returnPos|useOne|vec|dx|dy|dz)'/.test(e.message || '')) {
          try { bot.pathfinder?.setGoal?.(null); } catch (_) {}
          try { bot.clearControlStates?.(); } catch (_) {}
          log?.(`pathfinder monitorMovement guard caught: ${e.message}; reset goal`);
          return;
        }
        // Any other fault in the path code: drop this walk, not the process. One read-only field took all four bots down
        // every 20 s for 10 minutes (26 Dec).
        try { bot.pathfinder?.setGoal?.(null); } catch (_) {}
        try { bot.clearControlStates?.(); } catch (_) {}
        T.record('body.pathFault', false, 0, String(e.message).slice(0, 80));
        if (Date.now() - (bot._faultAt || 0) > 5000) { bot._faultAt = Date.now(); log?.(`path fault: ${String(e.stack || e.message).split('\n').slice(0, 4).join(' | ')}; walk dropped`); }
      }
    };
    wrapped._pfGuarded = true;
    bot.on('physicsTick', wrapped);
  }
}

function connect(username, log, mem, swarm = null) {
  return new Promise((resolve, reject) => {
    const bot = mineflayer.createBot({ ...SERVER, username, checkTimeoutInterval: 60000, hideErrors: true });
    skipPackets(bot); bot.on('net_skipped', (n, bytes) => log(`net: skipped ${n} tab-list packets, ${Math.round(bytes / 1024)} KB, in 5 min`));
    bot.loadPlugin(pathfinder);
    bot.once('inject_allowed', () => setImmediate(() => placeCrouched(bot)));
    guardPathfinderPhysics(bot, log);
    const body = new Body(bot, log, mem), start = Date.now();
    body.swarm = swarm;
    let physTicks = 0, physAt = Date.now();
    bot.on('physicsTick', () => {
      physTicks++;
      const dt = Date.now() - physAt;
      if (dt >= 5000) { body.clientTps = Math.round((physTicks * 10000) / dt) / 10; physTicks = 0; physAt = Date.now(); }
    });
    let lastPacket = Date.now(), lastMove = Date.now(), spawned = false, clock = null;
    const rawWrite = bot._client.write.bind(bot._client);
    bot._client.write = (n, d) => { if (/^(position|position_look|look|flying)$/.test(n)) lastMove = Date.now(); return rawWrite(n, d); };
    bot._client.on('packet', () => { lastPacket = Date.now(); });
    // Through the exit portal the server shows the end credits and waits for 'go on': mineflayer sends that under an old name, so the
    // winner stood in the End for good (life #762).
    bot._client.on('game_state_change', (p) => {
      if (p.reason !== 'win_game' && p.reason !== 4) return; if (body.mem && !body.mem.dragonDead) { body.mem.dragonDead = true; body.mem.dragonLife = body.mem.lives; body.saveMem?.(); }
      body.log('*** the end credits: the game is beaten ***'); T.record('body.credits', true, 0, ''); body.wonAt = Date.now();
      for (const ms of [500, 5000]) setTimeout(() => { if (body.dim === 'the_end') try { bot._client.write('client_command', { actionId: 0 }); } catch (e) { body.log(`credits: ${e.message}`); } }, ms);
    });
    bot._client.prependListener('update_time', (p) => { // mineflayer can freeze the 26.x clock, so read it here
      let ticks = null, rate = 1;
      if (Array.isArray(p.clockUpdates) && p.clockUpdates.length) { const c = p.clockUpdates.find((u) => u.id === 0) || p.clockUpdates[0]; ticks = Number(c.totalTicks); rate = c.rate ?? 1; }
      else if (p.time !== undefined) ticks = Math.abs(Number(Array.isArray(p.time) ? p.time[0] * 2 ** 32 + p.time[1] : p.time));
      if (ticks !== null && Number.isFinite(ticks)) {
        const now = Date.now();
        if (clock && ticks > clock.ticks) {
          const dt = (now - clock.at) / 1000, dT = ticks - clock.ticks;
          if (dt >= 0.4 && dT < 200) {
            const raw = Math.min(20.5, dT / dt);
            body.serverTps = body.serverTps ? Math.round((body.serverTps * 0.7 + raw * 0.3) * 10) / 10 : Math.round(raw * 10) / 10;
          }
        }
        clock = { ticks, rate, at: now };
      }
    });
    bot.tod = () => (clock ? Math.floor(clock.ticks + ((Date.now() - clock.at) / 50) * clock.rate) % 24000 : null);
    // A finished dig is air here at once, whatever the server thinks. When it did break the block it always says so; when nothing
    // comes within 0.7 s it refused, and the block is put back in the bot's own map: a step on the stairs it 'dug' and stood on,
    // a block overhead it jumped against (tests/shared/ghost_test.js).
    { const waits = new Map(), K = (x, y, z) => `${x},${y},${z}`; let on = false;
      const watchDigs = () => { /* the library brings this function along only once the connection is up */
        const local = bot._updateBlockState; if (on || typeof local !== 'function') return; on = true;
        bot._updateBlockState = (pt, id) => {
          let old = 0; try { if (id === 0) old = bot.world.getBlockStateId(pt) || 0; } catch (_) {}
          const r = local(pt, id); if (!old) return r;
          const f = pt.floored(), k = K(f.x, f.y, f.z), w = { old, f }; waits.set(k, w);
          const look = () => { try { if (waits.get(k) !== w || body.ended) return; waits.delete(k); if (bot.world.getBlockStateId(f) !== 0) return; local(f, old); T.record('body.ghostDig', false, 0, bot.blockAt(f)?.name || '?'); if (body.due('ghostLog', 10000)) body.log(`  the server kept the ${bot.blockAt(f)?.name} at ${f}: dig refused`); } catch (_) {} };
          setTimeout(() => setTimeout(look, 150), 550); /* two steps: after a stall the waiting packets are read in between */
          return r;
        };
        bot._client.on('block_change', (p) => { if (waits.size && p.location) waits.delete(K(p.location.x, p.location.y, p.location.z)); });
        bot._client.on('multi_block_change', (p) => { if (!waits.size || !p.chunkCoordinates || !p.records) return; const c = p.chunkCoordinates; for (const q of p.records) { const n = Number(q); waits.delete(K(c.x * 16 + ((n >> 8) & 15), c.y * 16 + (n & 15), c.z * 16 + ((n >> 4) & 15))); } });
      };
      watchDigs(); bot.once('login', watchDigs); bot.once('spawn', watchDigs); }
    // Two positions within one server tick: the server keeps only the first of the two. When the second was the landing, nothing
    // more was sent, the server held the body 0.1 up in the air, and digging there counts five times slower: the block over a
    // pillar stayed on the server, the head hit it, 'position out of sync' within 6 s (tests/shared/setback_test.js). So each stop is said twice.
    { const w = bot._client.write.bind(bot._client); let tm = null;
      bot._client.write = (name, data) => {
        const r = w(name, data);
        if (name === 'position' || name === 'position_look') {
          clearTimeout(tm);
          tm = setTimeout(() => { try { if (body.ended || bot._client.state !== 'play' || !bot.entity || bot.vehicle || !(bot.health > 0) || !Number.isFinite(bot.entity.position.x)) return; const p = bot.entity.position, g = bot.entity.onGround; w('position', { x: p.x, y: p.y, z: p.z, onGround: g, flags: { onGround: g, hasHorizontalCollision: undefined } }); T.record('body.saidAgain', true, 0, ''); } catch (_) {} }, 75);
        }
        return r;
      }; }
    const snaps = [];
    let ledgeSeen = '', ledgeAt = 0, ledgeN = 0; // one record per place, with the ground round it
    bot.on('ledge_stop', (p, next) => {
      try {
        const key = `${p.floored()}>${next.hash}`; ledgeN++;
        if (key === ledgeSeen && Date.now() - ledgeAt < 5000) return;
        const col = (x, z) => { const o = []; for (let y = 1; y >= -5; y--) o.push((body.at(new Vec3(x, Math.floor(p.y + 0.01) + y, z))?.name || '?').slice(0, 9)); return o.join('/'); };
        if (body.due('ledgeLog', 5000)) body.log(`  ledge stop x${ledgeN}: ${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)} > ${next.x},${next.y},${next.z}; here ${col(Math.floor(p.x), Math.floor(p.z))} there ${col(Math.floor(next.x), Math.floor(next.z))}; ${bot.entity.onGround ? 'ground' : 'air'}`);
        T.record('pathfix.ledgeStop', true, 0, ''); ledgeSeen = key; ledgeAt = Date.now();
      } catch (_) {}
    });
    bot.on('path_fix', (k, kind, where) => { try { T.record(`pathfix.${k}`, true, 0, ''); if (kind) { T.record(`pathfix.${k}.${kind}`, true, 3500, ''); if (body.due('badStepLog', 15000)) { const f = body.pos.floored(), nm = (q) => { const x = body.at(q); return x ? `${x.name}${x.boundingBox === 'block' ? '#' : ''}` : '?'; }; body.log(`  bad step (${kind}): ${where}; feet ${nm(f)} head ${nm(f.offset(0, 1, 0))} over ${nm(f.offset(0, 2, 0))} under ${nm(f.offset(0, -1, 0))}; sides ${[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => [0, 1, 2].map((y) => nm(f.offset(x, y, z))).join('/')).join(' ')}`); } } } catch (_) {} }); // tools/patch_pathfinder.js
    bot.on('path_update', (r) => { try { const n0 = r?.path?.[0]; body._lastPath = { status: r?.status, visited: r?.visitedNodes, len: r?.path?.length || 0, next: n0 ? `${Math.floor(n0.x)},${Math.floor(n0.y)},${Math.floor(n0.z)}` : '-', at: Date.now() }; } catch (_) {} });
    bot.on('forcedMove', () => { const n = Date.now(); if (body.movedByTest > n) return; T.record('body.setBack', !(snaps.length && n - snaps[snaps.length - 1] < 400), 0, ''); snaps.push(n); while (n - snaps[0] > 20000) snaps.shift(); if (snaps.length >= 10) { snaps.length = 0; log('position out of sync: rejoining'); bot.quit('resync'); } });
    const tick = setInterval(() => {
      if (!spawned) { if (Date.now() - start > 60000) bot.end('join timeout'); return; }
      if (Date.now() - lastPacket > 45000) { bot.end('server went quiet'); return; }
      if (bot.entity && Date.now() - lastMove > 1500) { // the lobby kicks clients that send no movement
        const p = bot.entity.position, g = bot.entity.onGround;
        try { bot._client.write('position_look', { x: p.x, y: p.y, z: p.z, yaw: 180 - bot.entity.yaw * 180 / Math.PI, pitch: -bot.entity.pitch * 180 / Math.PI, onGround: g, flags: { onGround: g, hasHorizontalCollision: undefined } }); } catch (_) {}
      }
    }, 1000);
    bot.on('death', () => {
      body.deaths++;
      const pos = bot.entity?.position || body.pos;
      const p = pos.floored();
      const near = bot.entity ? body.hostiles(16).map((e) => e.name) : [];
      const armor = body.armor();
      const weapon = body.weapon()?.name || 'none';
      const shield = !!(body.find('shield') || bot.inventory?.slots?.[45]?.name === 'shield');
      const gear = (armor.length || weapon !== 'none' || shield) ? { armor, weapon, shield } : (body.lastGear || { armor: [], weapon: 'none', shield: false });
      const gearTxt = `armor [${(gear.armor || []).join(', ') || 'none'}], weapon ${gear.weapon || 'none'}, shield ${gear.shield ? 'yes' : 'no'}`;
      const doing = body.doing || '?';
      const phase = body.phase || '';
      const air = bot.oxygenLevel ?? '?';
      const standing = body.at(pos)?.name || '?';
      const eyePos = pos.offset(0, 1.62, 0);
      const eyeName = body.at(eyePos)?.name || '?';
      const onFire = !!((bot.entity?.metadata?.[0] || 0) & 1);
      const cause = (body.isLava(pos) || body.isLava(pos.offset(0, -0.5, 0)) || (body.lastDamageCause === 'lava' && Date.now() - body.lastDamageAt < 5000)) ? 'lava'
        : ((typeof air === 'number' && air <= 0) || (body.isWater(eyePos) && typeof air === 'number' && air <= 3)) ? 'drowning'
        : (body.lastFall && Date.now() - body.lastFall.at < 4500 && !near.length) ? `fall (${body.lastFall.blocks} blocks)`
        : (body.solid(eyePos) && !near.length) ? `suffocation (${eyeName})`
        : near.includes('creeper') ? 'creeper explosion'
        : near.includes('blaze') ? 'blaze fire'
        : (onFire && !near.length) ? 'fire'
        : (body.lastPlayerHit && Date.now() - body.lastPlayerHit.at < 8000) ? `player (${body.lastPlayerHit.name})`
        : near.length ? `combat (${[...new Set(near)].slice(0, 4).join(', ')})`
        : (body.lastDamageCause || 'unknown');
      const surface = body.dim === 'overworld' ? (body.roof() === null ? 'surface' : 'underground') : body.dim;
      const tod = body.dim === 'overworld' ? (body.isDay() ? 'day' : 'night') : null;
      const events = body.events.slice(-6).map((e) => e.line);
      mem.death = { x: p.x, y: p.y, z: p.z, dim: body.dim, at: Date.now(), life: mem.lives || 1, doing, phase, cause, standing, air, near, gear, gearTxt, hostiles: near.length, surface, tod, events };
      const why = `life #${mem.death.life} [${cause}] at ${p} in ${body.dim} (${surface}), air ${air}, standing in ${standing}, near: ${near.join(',') || 'nothing hostile'}, while ${phase || doing}, pre-death gear: ${gearTxt}`;
      mem.lastDeathNote = why + '.';
      // A place where a crowd or lava killed it is remembered for 6 hours: shafts and ore picks keep away from it.
      if (mem.death.hostiles >= 2 || cause === 'lava') mem.danger = (mem.danger || []).filter((d) => Date.now() - d.at < 21600000).concat([{ x: p.x, y: p.y, z: p.z, dim: body.dim, at: Date.now(), n: Math.max(2, mem.death.hostiles) }]).slice(-10);
      log(`DIED ${why}`);
      if (body.lastPlayerHit && Date.now() - body.lastPlayerHit.at < 8000) body.notePlayerRep(body.lastPlayerHit.name, body.swarm?.REP_KILL ?? -24, 'kill');
    });
    bot.on('playerCollect', (collector, collected) => {
      if (collector !== bot.entity || !collected?.position) return;
      const other = Object.values(bot.entities).find((e) => e !== bot.entity && e.type === 'player' && e.username && e.username !== username && !swarm?.isSelfOrTeammate(e.username) && e.position.distanceTo(collected.position) < 14);
      if (other && Date.now() - body.lastDigAt > 2500 && Date.now() - body.lastKillAt > 3000) {
        body.playerGiftAt = Date.now();
        body.playerGiftBy = other.username;
        body.recordEvent(`picked up item near player ${other.username}`);
        log(`[gift] picked up dropped item near player ${other.username}`);
        body.notePlayerRep(other.username, body.swarm?.REP_GIFT ?? 6, 'gift');
      }
    });
    bot.on('kicked', (r) => log('KICKED', JSON.stringify(r).slice(0, 300)));
    bot.on('error', (e) => log('connection error:', e.message));
    bot.once('end', (r) => { body.ended = true; clearInterval(tick); clearInterval(body.timer); clearInterval(body.fallTimer); log('disconnected:', r); reject(new Error(String(r))); });
    bot.once('spawn', async () => {
      spawned = true;
      guardPathfinderPhysics(bot, log);
      const R = bot.registry, M = R.materials;
      // minecraft-data files pickaxe blocks under "incorrect_for_*_tool", which hides the right tool's speed.
      for (const k of Object.keys(M)) if (/^incorrect_for_/.test(k)) M[k] = { ...M[k], ...M['mineable/pickaxe'] };
      const click = bot.clickWindow; // some clicks are lost when they arrive back to back
      bot.clickWindow = async (...a) => { const r = await click(...a); await sleep(70); return r; };
      const mv = new Movements(bot);
      Object.assign(mv, { allowParkour: false, allow1by1towers: false, canOpenDoors: true, maxDropDown: 3, liquidCost: Number(process.env.LIQUID_COST) || 25, infiniteLiquidDropdownDistance: false, placeCost: 12 });
      mv.scafoldingBlocks = FILLER.map((n) => R.itemsByName[n]?.id).filter(Boolean);
      const ids = (names) => names.map((n) => R.blocksByName[n]?.id).filter((x) => x !== undefined);
      for (const id of ids(['magma_block', 'cactus', 'sweet_berry_bush', 'campfire', 'soul_campfire', 'soul_fire', 'powder_snow', 'pointed_dripstone', 'wither_rose'])) mv.blocksToAvoid.add(id);
      for (const id of ids(Object.keys(R.blocksByName).filter((n) => /_bed$|_fence$|_fence_gate$/.test(n)))) mv.blocksCantBreak.add(id);
      for (const id of ids(['crafting_table', 'furnace', 'chest', 'spawner', 'obsidian', 'nether_portal', 'end_portal_frame', 'farmland', 'torch', 'wall_torch'])) mv.blocksCantBreak.add(id);
      // Prefer walking round things people built over digging through them.
      const built = /_planks$|_door$|glass|_bed$|_wool$|bricks$|_stairs$|_slab$|_fence|lantern|bookshelf|concrete|terracotta$|farmland|barrel/;
      mv.exclusionAreasBreak.push((x) => (built.test(x.name) ? 60 : 0));
      mv.exclusionAreasBreak.push((x) => (body.keepFloor && x.position?.y < body.keepFloor && x.position.y < body.pos.y - 0.3 ? 10000 : 0)); // the blaze room's floor
      mv.exclusionAreasStep.push((x) => (body.shunPortal && x.position && ['end_portal'].includes(body.at(x.position)?.name) || (body.shunPortal && x.position && body.at(x.position.offset(0, -1, 0))?.name === 'end_portal') ? 10000 : 0)); // beside the exit portal with work to do
      mv.exclusionAreasStep.push((x) => { // keep away from lava edges (lavaMargin 1 or 2)
        const p = x.position; if (!p || (p.y > -40 && body.dim === 'overworld')) return 0;
        const lm = Math.max(1, Math.min(2, Number(mem?.tactics?.lavaMargin) || 1));
        for (const [a, c] of SIDES) if (body.isLava(p.offset(a, 0, c)) || body.isLava(p.offset(a, -1, c))) return 8;
        if (lm >= 2) for (const [a, c] of SIDES) if (body.isLava(p.offset(a * 2, 0, c * 2)) || body.isLava(p.offset(a * 2, -1, c * 2))) return 4;
        return 0;
      });
      mv.exclusionAreasStep.push((x) => { // keep out of roofed aquifers unless already submerged
        const p = x.position; if (!p || body.dim !== 'overworld' || !body.isWater(p) || body.isWater(body.pos.offset(0, 1.62, 0))) return 0;
        for (let k = 1; k <= 6; k++) { const u = body.at(p.offset(0, k, 0)); if (u?.boundingBox === 'block') return 80; if (u && !body.isWater(p.offset(0, k, 0))) return 0; }
        return 0;
      });
      // Hot ground burns whoever walks on it uncrouched; the pathfinder only knew not to walk through it.
      mv.exclusionAreasStep.push((x) => { const p = x.position; return p && body.dim === 'the_nether' && /^(magma_block|campfire|soul_campfire)$/.test(body.at(p.offset(0, -1, 0))?.name || '') ? 12 : 0; });
      mv.exclusionAreasStep.push((x) => { // round a cloud on the ground (the dragon's breath, a witch's lingering potion), not through it
        const p = x.position, now = Date.now(); if (!p) return 0;
        if (!body._clouds || now - body._clouds.at > 250) body._clouds = { at: now, list: Object.values(bot.entities).filter((e) => e.name === 'area_effect_cloud' && e.position && e.position.distanceTo(body.pos) < 40).map((e) => { const r = Number(e.metadata?.[8]); return { x: e.position.x, y: e.position.y, z: e.position.z, r: (Number.isFinite(r) ? r : 3) + 0.8 }; }) };
        for (const c of body._clouds.list) if (p.y < c.y + 0.6 && p.y > c.y - 2 && Math.hypot(p.x + 0.5 - c.x, p.z + 0.5 - c.z) < c.r) return 40;
        return 0;
      });
      mv.exclusionAreasStep.push((x) => (x.name === 'farmland' ? 12 : x.name === 'wheat' ? 6 : 0));
      // The cave under spawn: the walk to the refuge door went down into it (y 64 under a refuge at 70) among skeletons,
      // spiders, a witch and creepers, dead (life #222). Near spawn, steps 4+ below its level cost dear: round, not through.
      mv.exclusionAreasStep.push((x) => { const p = x.position, sp = body.spawnGround(); if (body.walkOut || body.drownTo || body._tired || !p || !sp || body.dim !== 'overworld' || body.pos.y < sp.y - 4) return 0; /* fatigued (no digging) or heading for water: the cave may be the only way. already down there: walking out must stay cheaper than digging out */ return Math.hypot(p.x - sp.x, p.z - sp.z) < 50 && p.y < sp.y - 4 && p.y > sp.y - 45 ? (body.role === 'farmer' && body.pos.y >= sp.y - 4 ? 250 : 40) : 0; }); // farmer from the estate: 250, it still walked into the ravine at 40. 50: the farm grew out to the caves 36-45 away, where farmers were stuck 540 times in 13 h
      // From the surface, no digging down into it at all: a walk to grass for seeds dug 15 blocks down through granite by
      // hand into the cave (life #230), and the run then started from in there. Once down there, digging out is allowed.
      mv.exclusionAreasBreak.push((x) => { const p = x.position, sp = body.spawnGround(); if (!p || !sp || body.dim !== 'overworld' || body.pos.y < sp.y - 4) return 0; return Math.hypot(p.x - sp.x, p.z - sp.z) < 30 && p.y < sp.y - 3 && p.y > sp.y - 45 ? 10000 : 0; });
      // Paths keep out of places where a crowd killed it (mob caves): tunnelling round them is cheaper than a death.
      mv.exclusionAreasStep.push((x) => { const p = x.position; if (!p) return 0; for (const d of mem.danger || []) if (d.dim === body.dim && Math.abs(d.x - p.x) < 10 && Math.abs(d.z - p.z) < 10 && Math.abs(d.y - p.y) < 6) return 30; return 0; });
      // Slow digs (stone by hand: 7.5 s a block) cost far more than walking round: it spent minutes punching hillsides.
      // The refuge by spawn is dirt: a path through it, or dirt dug for something else, broke it within half an hour.
      mv.exclusionAreasBreak.push((x) => (body.isProtected(x.position) ? 10000 : 0));
      // No pickaxe, axe or shovel: every block is dug by hand, so walking round (even a long way) beats breaking. Bots with
      // nothing in hand planned digs, stalled on them, and sat stuck where a plain walk out existed.
      mv.exclusionAreasBreak.push(() => { const now = Date.now(); if (!body._toolAt || now - body._toolAt > 1000) { body._toolAt = now; body._hasDigTool = body.items().some((i) => /_(pickaxe|axe|shovel)$/.test(i.name)); } return body._hasDigTool ? 0 : 40; });
      mv.exclusionAreasPlace.push((x) => (x?.position && (body._recentWalkDigs?.get(x.position.toString()) || 0) > Date.now()) ? 1000 : 0);
      // A floor with 4+ open below is a cave roof: the path to a tree dug the stone under its feet at spawn and dropped it
      // 15 blocks into the cave of skeletons and creepers (life #210, straight after respawning).
      // Leaves are the exception when ground is within 8: respawned on the canopy of the spawn trees (y 86), every way down
      // was through leaves over a 4+ drop and it found 'No path' to the refuge, night falling (life #223).
      mv.exclusionAreasBreak.push((x) => { const p = x.position; if (!p) return 0; const leaf = /_leaves$/.test(x.name || ''); for (let k = 1; k <= (leaf ? 8 : 4); k++) { const u = bot.blockAt(p.offset(0, -k, 0)); if (!u || u.boundingBox !== 'empty' || u.name === 'water') return 0; } return 1000; });
      mv.exclusionAreasBreak.push((x) => {
        try {
          const t = bot.pathfinder.bestHarvestTool(x);
          const ms = x.digTime(t ? t.type : null, false, false, false, [], bot.entity.effects);
          if (!Number.isFinite(ms) || ms > 3500) return 1000;
          if (x.harvestTools && !(t && x.harvestTools[t.type]) && ms > 2000) return 1000;
          const extra = ms > 1500 ? Math.min(80, ms / 80) : 0;
          return extra;
        } catch (_) { return 0; }
      });
      { const set = bot.pathfinder.setGoal; bot.pathfinder.setGoal = (g, ...a) => { bot.pathfinder._by = (new Error().stack || '').split('\n').slice(2, 7).map((l) => (l.match(/at (?:async )?([\w.<>]+)/) || [])[1] || '?').join(' < '); return set(g, ...a); }; }
      fastblock.installPath(bot, mv);
      bot.pathfinder.setMovements(mv);
      bot.pathfinder.thinkTimeout = 12000;
      // Thinking time per tick, shared by the bots that are searching right now: 5 ms each whatever the others did left a lone
      // searcher standing for seconds with the process idle.
      const searching = global.__pathSearching || (global.__pathSearching = new Map());
      bot.on('path_update', (r) => { if (r?.status === 'partial') searching.set(username, Date.now()); else searching.delete(username); });
      Object.defineProperty(bot.pathfinder, 'tickTimeout', { configurable: true, set() {}, get() { const now = Date.now(); let n = 1; for (const [k, at] of searching) if (k !== username && now - at < 300) n++; const lag = global.__loopLag || 0; return lag > 120 ? 4 : lag > 40 ? 5 : Math.max(5, Math.min(12, Math.floor(24 / n))); } });
      // When ticks come seldom (the machine out of memory: 1-2 a second), a tenth of the time gone by since the last one.
      let thoughtAt = 0;
      bot.pathfinder.budget = () => { const now = Date.now(), gone = thoughtAt ? now - thoughtAt : 0; thoughtAt = now; return Math.max(bot.pathfinder.tickTimeout, Math.min(40, gone < 5000 ? gone * 0.1 : 0)); };
      bot.pathfinder.minWork = 1200;
      // How far behind the loop runs: 12 ms each on a machine at 100% CPU slowed all four bots to 6 ticks a second.
      if (!global.__loopLagTimer) { let last = Date.now(); global.__loopLag = 0; global.__loopLagTimer = setInterval(() => { const now = Date.now(); global.__loopLag = global.__loopLag * 0.8 + Math.max(0, now - last - 50) * 0.2; last = now; }, 50); global.__loopLagTimer.unref?.(); }
      // Digging on the way somewhere wore out two diamond pickaxes in 4 minutes (28 Dec 13:10-13:16), and pathfinder's
      // own bestHarvestTool never compared against bare hand, so it equipped diamond_pickaxe on dirt.
      bot.fastestTool = (block) => { /* deliberate digs (shafts, ore): fastest tool strictly beating hand (or needed to drop) */
        const all = [null, ...bot.inventory.items()].map((t) => ({ t, ms: block.digTime(t ? t.type : null, false, false, false, [], bot.entity.effects) })).filter((o) => Number.isFinite(o.ms)).sort((a, c) => a.ms - c.ms);
        if (!all.length) return null;
        const drops = all.filter((o) => block.harvestTools ? (o.t && block.harvestTools[o.t.type]) : true);
        if (drops.length && drops.length < all.length) { all.length = 0; all.push(...drops); }
        return all[0].t;
      };
      const worn = (t) => { const max = R.items[t.type]?.maxDurability; return max && max - (t.durabilityUsed || 0) < max * 0.15; };
      const precious = (t) => /^(diamond|netherite)_/.test(t?.name || '');
      bot.pathfinder.bestHarvestTool = fastblock.perState(bot, (block) => {
        // Bare hand when no tool speeds it up; cheaper fresh pickaxe over diamond/netherite on travel digs; keep last 15% for ore/obsidian.
        const all = [null, ...bot.inventory.items()].map((t) => ({ t, ms: block.digTime(t ? t.type : null, false, false, false, [], bot.entity.effects) })).filter((o) => Number.isFinite(o.ms)).sort((a, c) => a.ms - c.ms);
        if (!all.length) return null;
        // Only tools that make it drop, when any does: a fresh wooden pickaxe beat a worn stone one on iron ore, and three
        // minutes of digging iron gave nothing ("cannot reach raw_iron").
        const drops = all.filter((o) => block.harvestTools ? (o.t && block.harvestTools[o.t.type]) : true);
        if (drops.length && drops.length < all.length) { all.length = 0; all.push(...drops); }
        if (!all[0].t) return null;
        const cheap = all.find((o) => o.t && !precious(o.t) && !worn(o.t) && o.ms <= 1200);
        if (cheap) return cheap.t;
        const fresh = all.find((o) => !o.t || !worn(o.t));
        return fresh && fresh.ms <= all[0].ms * 2.5 ? fresh.t : all[0].t;
      });
      await sleep(2500);
      body.startReflexes();
      require('./aim').install(body); // eyes off calm endermen, fireballs back at the ghast
      bot.on('spawn', () => { body.bornAt = Date.now(); });
      log(`joined as ${username} at ${bot.entity.position.floored()} in ${body.dim}; difficulty ${bot.game?.difficulty}; health ${bot.health}, food ${bot.food}; carrying ${bot.inventory.items().map((i) => `${i.name}x${i.count}`).join(', ') || 'nothing'}`);
      resolve(body);
    });
  });
}
module.exports = { connect, skipPackets, guardPathfinderPhysics, goals, Vec3, sleep, withTimeout, FILLER, SIDES, tier };
