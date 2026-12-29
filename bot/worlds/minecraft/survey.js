// Bird's-eye survey of the estate: per column the top block (leaves count) and the ground under the canopy, every chest
// in the loaded area, the bots and recent deaths. Written to logs/survey.json; tools/survey_render.py draws it.
const fs = require('fs');
const path = require('path');
const T = require('../../agent/telemetry');
const { Vec3 } = require('vec3');
const { performance } = require('perf_hooks');
const fastblock = require('./fastblock'); // blockAt built a Block per cell: a third of the process's time while it ran

const OUT = path.join(__dirname, '../../logs/survey.json');
const CANOPY = /(_leaves|_log|_wood|vine|azalea|mangrove_roots)$/;
const yieldTick = () => new Promise((r) => setImmediate(r));

module.exports = (body, { center, swarm = null, botName = '', R = 80, everyMs = 600000 } = {}) => {
  const bot = body.bot;
  let busy = false;

  async function survey() {
    if (busy || body.dim !== 'overworld') return null;
    busy = true;
    const t0 = Date.now();
    try {
      const c = center();
      const cx = Math.floor(c.x), cz = Math.floor(c.z);
      const top = Math.min(104, Math.floor(c.y) + 33) /* the floating lag machine starts at y 105 */, bottom = Math.max(-60, Math.floor(c.y) - 60);
      const names = [], idx = new Map();
      const id = (n) => { if (!idx.has(n)) { idx.set(n, names.length); names.push(n); } return idx.get(n); };
      const cols = [];
      let n = 0, slice = performance.now(); const fast = fastblock.usable(bot);
      for (let dz = -R; dz <= R; dz++) {
        const row = [];
        for (let dx = -R; dx <= R; dx++) {
          if (++n % 16 === 0 && performance.now() - slice > 4) { await yieldTick(); slice = performance.now(); }
          const x = cx + dx, z = cz + dz;
          let tName = null, tY = null, gName = null, gY = null;
          for (let y = top; y >= bottom; y--) {
            const s = fast ? fastblock.stateAt(bot, x, y, z) : 0;
            if (s < 0) break; // unloaded column
            const b = fast ? fastblock.template(bot.registry, s) : bot.blockAt(new Vec3(x, y, z), false);
            if (!b) break;
            if (b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air') continue;
            if (tName == null) { tName = b.name; tY = y; }
            if (!CANOPY.test(b.name) && !/^(short_grass|tall_grass|fern|large_fern|snow|torch|wall_torch)$/.test(b.name)) { gName = b.name; gY = y; break; }
          }
          row.push(tName == null ? null : [id(tName), tY, gName == null ? -1 : id(gName), gY]);
        }
        cols.push(row);
      }
      const chests = body.blocks(['chest', 'trapped_chest', 'barrel'], R + 16, 4000).map((p) => [p.x, p.y, p.z]);
      const bots = Object.values(bot.players || {}).filter((p) => p.entity).map((p) => ({ name: p.username, x: Math.round(p.entity.position.x), y: Math.round(p.entity.position.y), z: Math.round(p.entity.position.z) }));
      const deaths = [];
      try {
        const dir = path.join(__dirname, '../../memory/bots');
        for (const b of fs.readdirSync(dir)) {
          const m = JSON.parse(fs.readFileSync(path.join(dir, b, 'minecraft.json'), 'utf8'));
          for (const d of (m.recentDeaths || []).slice(-60)) {
            const mm = /\((-?\d+), (-?\d+), (-?\d+)\)/.exec(d.pos || '');
            if (mm && d.dim === 'overworld') deaths.push({ bot: b, x: +mm[1], y: +mm[2], z: +mm[3], cause: d.cause, at: d.at });
          }
        }
      } catch (_) {}
      // Crop census: what limits the farm (unplanted, dry, unripe, ripe and waiting for a harvest).
      const crops = { wheatAge: [0, 0, 0, 0, 0, 0, 0, 0], farmland: 0, wet: 0, empty: 0, wetPlanted: 0 };
      try {
        crops.ripeY = {}; // ripe wheat by height: which layer the harvest is missing (cave ledges vs estate vs surface farm)
        for (const p of body.blocks(['wheat'], R, 6000)) { const a = Number(bot.blockAt(p)?.getProperties?.().age) || 0; crops.wheatAge[Math.min(7, a)]++; if (a >= 7) { const k = `${Math.floor(p.y)}@${Math.round(p.x / 16) * 16},${Math.round(p.z / 16) * 16}`; crops.ripeY[k] = (crops.ripeY[k] || 0) + 1; } }
        for (const p of body.blocks(['farmland'], R, 6000)) {
          const b = bot.blockAt(p), wet = Number(b?.getProperties?.().moisture) === 7, up = bot.blockAt(p.offset(0, 1, 0))?.name;
          crops.farmland++; if (wet) crops.wet++; if (up === 'air') crops.empty++; if (wet && up === 'wheat') crops.wetPlanted++;
        }
        fs.appendFileSync(path.join(__dirname, '../../logs/crops.jsonl'), JSON.stringify({ at: new Date().toISOString(), by: botName, ...crops }) + '\n');
      } catch (_) {}
      const sh = swarm?.shared || {};
      const out = { at: new Date().toISOString(), by: botName, center: { x: cx, y: Math.floor(c.y), z: cz }, R, names, cols, chests, bots, deaths, crops,
        farmChests: (sh.farmChests || []).map((e) => [e.x, e.y, e.z]), farmWater: (sh.farmWater || []).map((e) => [e.x, e.y, e.z]), well: sh.farmWell || null };
      fs.writeFileSync(OUT, JSON.stringify(out));
      T.record('survey.map', true, Date.now() - t0, '');
      return { chests: chests.length, ms: Date.now() - t0 };
    } catch (e) {
      T.record('survey.map', false, Date.now() - t0, e.message.slice(0, 60));
      return null;
    } finally { busy = false; }
  }

  // One bot at a time, every 10 minutes; it never moves the bot.
  const near = () => { try { const c = center(); return !body.ended && body.dim === 'overworld' && Math.hypot(c.x - body.pos.x, c.z - body.pos.z) < 48 && Math.abs(c.y - body.pos.y) < 40; } catch (_) { return false; } };
  const timer = setInterval(() => {
    if (!near() || (swarm && !swarm.claim('survey', botName, everyMs - 30000))) return;
    survey().catch(() => {});
  }, everyMs);
  const first = setTimeout(() => { if (near() && (!swarm || swarm.claim('survey', botName, everyMs - 30000))) survey().catch(() => {}); }, 60000);
  bot.once('end', () => { clearInterval(timer); clearTimeout(first); });
  return { survey };
};
