// The table lookups must answer exactly as the originals do, the path must come out the same, and it must be much quicker.
const { EventEmitter } = require('events'), { Vec3 } = require('vec3');
const V = '1.21.4', registry = require('prismarine-registry')(V), Chunk = require('prismarine-chunk')(registry);
require('../tools/patch_pathfinder');
const { Movements, goals } = require('mineflayer-pathfinder'), AStar = require('mineflayer-pathfinder/lib/astar'), Move = require('mineflayer-pathfinder/lib/move');
const fb = require('../worlds/minecraft/fastblock');
const bot = new EventEmitter(); bot.setMaxListeners(100);
const tool = { type: registry.itemsByName.stone_pickaxe.id, name: 'stone_pickaxe', count: 1 };
Object.assign(bot, { version: V, registry, _client: new EventEmitter(), entities: {}, game: { minY: -64, height: 384 }, inventory: Object.assign(new EventEmitter(), { items: () => [tool, { type: registry.itemsByName.cobblestone.id, name: 'cobblestone', count: 40 }] }), entity: { position: new Vec3(8.5, 65, 8.5), effects: {} }, supportFeature: (f) => registry.supportFeature(f), pathfinder: { bestHarvestTool: () => tool } });
require('mineflayer/lib/plugins/blocks')(bot, { version: V, hideErrors: true });
{ const World = require('prismarine-world')(registry); bot.world = new World(null, null).sync; }
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, S = (n) => registry.blocksByName[n].defaultState;
const any = registry.blocksArray.map((b) => b.minStateId + Math.floor(rnd() * (b.maxStateId - b.minStateId + 1))); // one state of every block there is
const ground = ['stone', 'dirt', 'gravel', 'water', 'oak_leaves', 'cobblestone_slab'];
for (let cx = -4; cx <= 4; cx++) for (let cz = -4; cz <= 4; cz++) {
  if (cx === 3 && cz === 1) continue; // unloaded
  const c = new Chunk({ minY: -64, worldHeight: 384 }), p = new Vec3(0, 0, 0);
  for (p.x = 0; p.x < 16; p.x++) for (p.z = 0; p.z < 16; p.z++) {
    const wx = cx * 16 + p.x, wz = cz * 16 + p.z, h = 64 + Math.round(3 * Math.sin(wx / 7) + 3 * Math.cos(wz / 6)) + (rnd() < 0.12 ? 2 : 0);
    for (p.y = 40; p.y <= h; p.y++) c.setBlockStateId(p, rnd() < 0.08 ? 0 : S(ground[rnd() < 0.8 ? 0 : Math.floor(rnd() * ground.length)]));
  }
  if (cx === -4 && cz === -4) for (let i = 0; i < 4096; i++) c.setBlockStateId(new Vec3(i & 15, 80 + (i >> 8), (i >> 4) & 15), any[i % any.length]);
  bot.world.setColumn(cx, cz, c);
}
for (let y = 60; y < 78; y++) for (let x = 38; x <= 42; x++) for (let z = -22; z <= -18; z++) if (x === 38 || x === 42 || z === -22 || z === -18) bot.world.setBlockStateId(new Vec3(x, y, z), S('bedrock')); // a goal walled off: nothing reaches it
const fresh = () => { const mv = new Movements(bot); Object.assign(mv, { allowParkour: false, allow1by1towers: false }); return mv; };
const slow = fresh(), fast = fresh(); fb.installPath(bot, fast);
let bad = 0; const F = ['safe', 'physical', 'liquid', 'replaceable', 'climbable', 'canFall', 'openable', 'height', 'type', 'name', 'boundingBox', 'hardness', 'diggable'];
const check = (x, y, z) => { const at = { x, y, z }, a = slow.getBlock(at, 0, 0, 0), b = fast.getBlock(at, 0, 0, 0); for (const f of F) if (a[f] !== b[f]) { if (bad++ < 5) console.log('DIFFERENT', x, y, z, a.name, f, a[f], b[f]); } if (String(a.position) !== String(b.position)) bad++; if (a.digTime && a.digTime(tool.type, false, false, false, [], {}) !== b.digTime(tool.type, false, false, false, [], {})) bad++; };
for (let i = 0; i < 4096; i++) check(-64 + (i & 15), 80 + (i >> 8), -64 + ((i >> 4) & 15));
for (let i = 0; i < 6000; i++) check(Math.floor(rnd() * 150) - 75, Math.floor(rnd() * 60) + 30, Math.floor(rnd() * 150) - 75);
check(5, -80, 5); check(5, 400, 5);
{ const Body = require('../worlds/minecraft/body'); void Body; }
for (let i = 0; i < 6000; i++) { const p = new Vec3(Math.floor(rnd() * 150) - 75, i < 3000 ? 80 + (i % 16) : 60 + (i % 9), Math.floor(rnd() * 150) - 75); if (i < 3000) { p.x = -64 + (i & 15); p.z = -64 + ((i >> 4) & 15); } const b = bot.blockAt(p), k = fb.kindAt(bot, p); let wet = false; if (b) { wet = /water|^kelp|seagrass|bubble_column/.test(b.name); try { wet ||= b.getProperties().waterlogged === true; } catch (_) {} } if (!!(k & 1) !== (b?.boundingBox === 'block') || !!(k & 2) !== /lava/.test(b?.name || '') || !!(k & 4) !== wet || !!(k & 8) !== (b?.name === 'air' || b?.name === 'cave_air')) { if (bad++ < 5) console.log('KIND DIFFERENT', String(p), b?.name, k); } }
bot.entities = { 1: { id: 1, name: 'cow', type: 'animal', position: new Vec3(3.5, 67, 14.5), width: 0.9, height: 1.4 }, 2: { id: 2, name: 'zombie', type: 'hostile', position: new Vec3(-12.2, 66, 20.1), width: 0.6, height: 1.95 } }; bot.entity.id = 99;
for (const mv of [slow, fast]) { mv.clearCollisionIndex(); mv.updateCollisionIndex(); }
let crowd = 0; for (let x = -16; x < 8; x++) for (let y = 64; y < 70; y++) for (let z = 10; z < 24; z++) { const a = slow.getNumEntitiesAt({ x, y, z }, 0, 0, 0); crowd += a; if (a !== fast.getNumEntitiesAt({ x, y, z }, 0, 0, 0)) bad++; }
if (!crowd) { bad++; console.log('no entity cells to compare'); }
// The walking simulation: 300 walks of 40 ticks from random spots must end in exactly the same place.
{ const { Physics, PlayerState } = require('prismarine-physics'); const ph = Physics(registry, { getBlock: (p) => bot.blockAt(p, false) }), t = [0, 0]; let moved = 0;
  Object.assign(bot, { fireworkRocketDuration: 0, jumpTicks: 0, jumpQueued: false, controlState: {} }); bot.inventory.slots = [];
  const worlds = [{ getBlock: (p) => bot.blockAt(p, false) }, { getBlock: fast.__at }];
  for (let k = 0; k < 300; k++) { const at = new Vec3(Math.floor(rnd() * 90) - 45.5, 66 + Math.floor(rnd() * 6), Math.floor(rnd() * 90) - 45.5), yaw = rnd() * 6.28, jump = rnd() < 0.5;
    const end = worlds.map((w, i) => { Object.assign(bot.entity, { position: at.clone(), velocity: new Vec3(0, 0, 0), onGround: true, yaw, pitch: 0, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false, attributes: {} }); const st = new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump, sprint: true, sneak: false }), t0 = process.hrtime.bigint(); for (let q = 0; q < 40; q++) ph.simulatePlayer(st, w); t[i] += Number(process.hrtime.bigint() - t0) / 1e6; return `${st.pos} ${st.vel} ${st.onGround} ${st.isInWater}`; });
    if (end[0] !== end[1]) { if (bad++ < 5) console.log('WALK DIFFERENT', String(at), end); } if (!end[0].startsWith(String(at))) moved++; }
  if (moved < 100) { bad++; console.log('the walks hardly moved: nothing tested', moved); }
  console.log(`walking simulation: 300 walks, ${moved} moved; old ${Math.round(t[0])} ms, new ${Math.round(t[1])} ms (${(t[0] / t[1]).toFixed(1)}x)`); }
let nodes = 0, placed = 0; const ms = [0, 0];
for (const [goal, dig, build] of [[new goals.GoalNear(-40, 66, 30, 2), false], [new goals.GoalNear(40, 64, -20, 1), false], [new goals.GoalNear(-30, 50, -30, 2), true], [new goals.GoalNear(11, 75, 9, 1), true, true]]) {
  const start = new Move(8, 70, 8, build ? 12 : 0, 0), out = [slow, fast].map((mv, i) => { mv.canDig = dig; mv.allow1by1towers = !!build; const t = process.hrtime.bigint(), a = new AStar(start, mv, goal, 300000, 300000), r = a.compute(); ms[i] += Number(process.hrtime.bigint() - t) / 1e6; nodes += i ? 0 : r.visitedNodes; placed += r.path.reduce((q, m) => q + m.toPlace.length, 0); return r; });
  if (out[0].status !== out[1].status || out[0].visitedNodes !== out[1].visitedNodes || out[0].path.map((m) => m.hash).join() !== out[1].path.map((m) => m.hash).join()) { bad++; console.log('PATH DIFFERENT', String(goal.x), out.map((r) => `${r.status} ${r.visitedNodes} ${r.path.length}`)); } else console.log(`  goal ${goal.x},${goal.y},${goal.z}: ${out[0].status}, ${out[0].path.length} steps, ${out[0].visitedNodes} cells looked at, same both ways`);
}
console.log(`${nodes} cells: old ${Math.round(ms[0])} ms, new ${Math.round(ms[1])} ms (${(ms[0] / ms[1]).toFixed(1)}x)`);
if (!placed) { bad++; console.log('no path placed a block: that branch went untested'); }
console.log(bad ? `FASTBLOCK TEST FAILED (${bad})` : 'FASTBLOCK TEST PASSED'); process.exit(bad ? 1 : 0);
