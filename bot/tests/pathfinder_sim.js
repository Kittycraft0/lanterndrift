// Offline check of tools/patch_pathfinder.js: the real pathfinder and the real physics on a small block world.
// node tests/pathfinder_sim.js [path to a mineflayer-pathfinder folder]
const path = require('path'), { EventEmitter } = require('events'), { Vec3 } = require('vec3');
const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '../node_modules/mineflayer-pathfinder');
if (!process.argv[2]) require('../tools/patch_pathfinder');
const { pathfinder, Movements, goals } = require(dir);
const VERSION = '1.21.4', registry = require('prismarine-registry')(VERSION), Block = require('prismarine-block')(registry);
const { Physics, PlayerState } = require('prismarine-physics');

function world(cells, floorY = 63) { // stone at and below floorY, plus the cells given
  const m = new Map(Object.entries(cells));
  return (p) => {
    const f = p.floored(), n = m.get(`${f.x},${f.y},${f.z}`) || (f.y <= floorY ? 'stone' : 'air');
    const b = Block.fromStateId(registry.blocksByName[n].defaultState, 0); b.position = f; return b;
  };
}
function makeBot(blockAt, at) {
  const bot = new EventEmitter(); bot.setMaxListeners(50);
  Object.assign(bot, {
    version: VERSION, registry, blockAt, world: { getBlock: blockAt }, entities: {}, game: { minY: -64, height: 384, gameMode: 'survival' },
    controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    inventory: { items: () => [], slots: [] }, fireworkRocketDuration: 0, jumpTicks: 0, jumpQueued: false,
    supportFeature: (f) => registry.supportFeature(f),
    entity: { position: at.clone(), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false, yaw: 0, pitch: 0, effects: {}, attributes: {}, height: 1.8, width: 0.6, id: 1 },
  });
  bot.setControlState = (k, v) => { bot.controlState[k] = v; };
  bot.clearControlStates = () => { for (const k of Object.keys(bot.controlState)) bot.controlState[k] = false; };
  bot.look = async (y, p) => { bot.entity.yaw = y; bot.entity.pitch = p; };
  bot.lookAt = async (q) => { const d = q.minus(bot.entity.position.offset(0, 1.62, 0)); bot.entity.yaw = Math.atan2(-d.x, -d.z); };
  bot.stopDigging = () => {}; bot.dig = async () => {}; bot.equip = async () => {}; bot.placeBlock = async () => {};
  bot.physics = Physics(registry, { getBlock: blockAt });
  pathfinder(bot);
  const mv = new Movements(bot); Object.assign(mv, { canDig: false, allowParkour: false, allow1by1towers: false }); mv.scafoldingBlocks = [];
  bot.pathfinder.setMovements(mv);
  bot.tick = () => { const st = new PlayerState(bot, bot.controlState); bot.physics.simulatePlayer(st, { getBlock: blockAt }).apply(bot); bot.emit('physicsTick'); };
  return bot;
}
async function run(bot, goal, seconds) { // real time matters: the stuck timer is on performance.now()
  let done = false; bot.once('goal_reached', () => { done = true; });
  bot.pathfinder.setGoal(goal);
  for (let t = 0; t < seconds * 20 && !done; t++) { bot.tick(); await new Promise((r) => setTimeout(r, 50)); }
  return done;
}
module.exports = { world, makeBot, run };

if (require.main === module) (async () => {
  const out = [], check = (name, ok, extra = '') => { out.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
  { // a plain walk still works
    const bot = makeBot(world({}), new Vec3(0.5, 64, 0.5));
    check('walks 6 blocks', await run(bot, new goals.GoalBlock(6, 64, 0), 8), String(bot.entity.position));
  }
  { // An open shaft at the corner of a diagonal step up: go round by the straight steps (falls of 7, 25 and 68 blocks).
    const cells = { '1,64,1': 'stone' }; for (let y = 63; y > 30; y--) cells[`0,${y},1`] = 'air';
    const plan = (c) => { const bot = makeBot(world(c), new Vec3(0.5, 64, 0.5)); bot.pathfinder.movements.allowSprinting = true; const r = bot.pathfinder.getPathTo(bot.pathfinder.movements, new goals.GoalBlock(1, 65, 1), 3000); return r.status === 'success' ? r.path : []; };
    const diag = (p) => p.length === 1, a = plan(cells), b = plan({ '1,64,1': 'stone' });
    check('goes round an open shaft on a diagonal step up', a.length > 1 && diag(b), `${a.length} steps; ${b.length} without the shaft`);
    for (let y = 63; y > 30; y--) cells[`1,${y},0`] = 'air'; // open on both sides: and walls everywhere else: the only way, so still found
    for (let y = 64; y < 68; y++) for (const c of ['-1,Y,0', '0,Y,-1', '1,Y,-1', '-1,Y,1']) cells[c.replace('Y', y)] = 'stone';
    check('still takes it when there is no other way', diag(plan(cells)));
  }
  { // Stopped while it overhangs a shaft: it was put in the middle of the shaft and fell (19 blocks, 1 health left).
    const cells = {}; for (let y = 63; y > 30; y--) cells[`2,${y},0`] = 'air';
    let kept = 0; const at = [[2.1, 0.5], [2.25, 0.7], [2.9, 0.5], [2.5, 0.1], [2.15, 0.85]];
    for (const [x, z] of at) {
      const bot = makeBot(world(cells), new Vec3(x, 64, z)); bot.pathfinder.setGoal(new goals.GoalBlock(9, 64, 9)); bot.pathfinder.setGoal(null); bot.pathfinder.stop();
      for (let t = 0; t < 30; t++) bot.tick(); if (bot.entity.position.y > 63.9) kept++;
    }
    check('stopping over the edge of a shaft keeps it on the ledge', kept === at.length, `${kept}/${at.length}`);
    const bot = makeBot(world(cells), new Vec3(5.1, 64, 0.5)); bot.pathfinder.stop();
    check('still centred on plain ground', Math.abs(bot.entity.position.x - 5.5) < 0.01, String(bot.entity.position));
  }
  { // Moved off its planned way to the far side of a trench: round, not in.
    const cells = {}; for (let x = 2; x <= 9; x++) for (const z of [1, 2]) for (let y = 63; y > 30; y--) cells[`${x},${y},${z}`] = 'air';
    let safe = 0, there = 0; const spots = [[5.5, 3.5], [6.2, 3.3], [7.5, 3.5], [4.5, 4.5]];
    for (const [x, z] of spots) {
      const bot = makeBot(world(cells), new Vec3(0.5, 64, 0.5)), goal = new goals.GoalBlock(11, 64, 0); bot.pathfinder.movements.allowSprinting = false;
      let ok = false; bot.once('goal_reached', () => { ok = true; }); bot.pathfinder.setGoal(goal);
      for (let t = 0; t < 260 && !ok; t++) { if (t === 25) bot.entity.position = new Vec3(x, 64, z); bot.tick(); await new Promise((r) => setTimeout(r, 25)); if (bot.entity.position.y < 60) break; }
      if (bot.entity.position.y > 63) safe++; if (ok) there++;
    }
    check('pushed across a trench, it goes round instead of in', safe === spots.length && there === spots.length, `${safe} safe, ${there} arrived of ${spots.length}`);
  }
  { // Following a mob that flies off over a drop: the path is dropped, no new one is found, and the keys must not stay down.
    let safe = 0; const starts = [0.5, 1.5, 2.5, 3.5];
    for (const x of starts) {
      const cells = {}; for (let cx = 6; cx <= 14; cx++) for (let z = -12; z <= 12; z++) for (let y = 63; y > 30; y--) cells[`${cx},${y},${z}`] = 'air';
      const bot = makeBot(world(cells), new Vec3(x, 64, 0.5)), mob = { id: 7, position: new Vec3(5.5, 64, 0.5), width: 2, height: 2 }; bot.pathfinder.movements.allowSprinting = false; bot.pathfinder.tickTimeout = 5;
      bot.pathfinder.setGoal(new goals.GoalFollow(mob, 1), true);
      for (let t = 0; t < 120 && bot.entity.position.y > 60; t++) { if (bot.entity.position.x > x + 0.8) mob.position = new Vec3(9.5 + (t % 4), 64, 0.5); bot.tick(); await new Promise((r) => setTimeout(r, 5)); }
      if (bot.entity.position.y > 63) safe++;
    }
    check('does not walk on blind when the mob it follows moves off', safe === starts.length, `${safe}/${starts.length}`);
  }
  for (const low of ['chest', 'farmland']) { // From a chest or farmland up onto a block with nothing under it: the last look before a step must let it by.
    const cells = { '0,64,0': low, '1,65,0': 'stone', '2,65,0': 'stone' }; for (const x of [1, 2]) for (let y = 64; y > 30; y--) cells[`${x},${y},0`] = 'air';
    const bot = makeBot(world(cells), new Vec3(0.5, 65, 0.5)); let stops = 0; bot.on('ledge_stop', () => { stops++; });
    check(`steps up from ${low} onto a hanging block`, await run(bot, new goals.GoalBlock(2, 66, 0), 8) && !stops, `${stops} stops, at ${bot.entity.position}`);
  }
  { // 2 ticks a second and 5 ms a tick: the search must get its thinking done instead of running out the clock.
    const cells = {}; for (let z = -7; z <= 7; z++) for (let y = 64; y < 67; y++) cells[`20,${y},${z}`] = 'stone';
    const bot = makeBot(world(cells), new Vec3(0.5, 64, 0.5)); Object.assign(bot.pathfinder, { thinkTimeout: 6000, tickTimeout: 5 });
    let last = 0; const slow = async (budget) => {
      bot.pathfinder.budget = budget; bot.pathfinder.minWork = budget ? 1200 : 0; last = performance.now();
      const gen = bot.pathfinder.getPathFromTo(bot.pathfinder.movements, bot.entity.position, new goals.GoalBlock(26, 64, 0), {}); let r;
      for (const v of gen) { r = v.result; if (r.status !== 'partial') break; await new Promise((z) => setTimeout(z, 500)); }
      return r;
    };
    const old = await slow(null), now = await slow(() => { const t = performance.now(), gone = t - last; last = t; return Math.max(5, Math.min(40, gone * 0.1)); });
    check('finds the way at 2 ticks a second', now.status === 'success', `was ${old.status} after ${old.visitedNodes} cells; now ${now.status} after ${now.visitedNodes}`);
  }
  // Diagonal step up at walking speed, off centre with one corner blocked: the old pathfinder stood still for ever on these.
  const step = { '1,64,1': 'stone', '2,64,1': 'stone', '1,64,2': 'stone', '2,64,2': 'stone' };
  for (const [name, extra, x, z] of [['a wall on one side', { '0,64,1': 'stone', '0,65,1': 'stone', '0,66,1': 'stone' }, 0.7, 0.71], ['a low roof on one side', { '1,66,0': 'stone' }, 0.7, 0.3], ['a wall and a hole', { '0,64,1': 'stone', '0,65,1': 'stone', '0,66,1': 'stone', '1,63,0': 'air', '1,62,0': 'air' }, 0.7, 0.71]]) {
    const bot = makeBot(world({ ...step, ...extra }), new Vec3(x, 64, z)); bot.pathfinder.movements.allowSprinting = false;
    check(`diagonal step up, ${name}`, await run(bot, new goals.GoalBlock(1, 65, 1), 9), String(bot.entity.position));
  }
  { // The whole process stands still for 2.6 s in the middle of level steps (it does live, several times an hour): the route must stay.
    let stuck = 0, came = 0;
    for (let k = 0; k < 4; k++) {
      const bot = makeBot(world({}), new Vec3(0.5, 64, 0.5)); let frozen = false; bot.on('path_reset', (why) => { if (why === 'stuck') stuck++; });
      const wait = 9 + k; let n = 0; bot.prependListener('physicsTick', () => { if (!frozen && bot.entity.position.x > 3 && ++n > wait) { frozen = true; const t = performance.now(); while (performance.now() - t < 2600); } });
      if (await run(bot, new goals.GoalBlock(16, 64, 0), 14)) came++;
    }
    check('keeps its route through a freeze', came === 4 && !stuck, `${stuck} resets, ${came} of 4 arrived`);
  }
  { // Building a step up over a gap (the one move with a walk-back spot) it is knocked into a pit before it has walked back: later goals must still be served.
    const items = [{ type: registry.itemsByName.cobblestone.id, name: 'cobblestone', count: 64, slot: 36 }], cells = {}, base = world(cells);
    const at = (p) => { const f = p.floored(), n = cells[`${f.x},${f.y},${f.z}`]; if (!n) return base(p); const b = Block.fromStateId(registry.blocksByName[n].defaultState, 0); b.position = f; return b; };
    for (let y = 50; y <= 63; y++) for (let z = -8; z <= 8; z++) for (let x = 1; x <= 6; x++) cells[`${x},${y},${z}`] = 'air'; // the gap
    for (const x of [-7, -6]) for (const y of [60, 61, 62, 63]) cells[`${x},${y},0`] = 'air'; // the pit
    const bot = makeBot(at, new Vec3(0.5, 64, 0.5)); bot.inventory.items = () => items;
    const mv = bot.pathfinder.movements; mv.scafoldingBlocks = [items[0].type]; mv.allowSprinting = false; mv.maxDropDown = 3;
    let placed = 0;
    bot.placeBlock = async (ref, face) => { const q = ref.position.plus(face); cells[`${q.x},${q.y},${q.z}`] = 'cobblestone'; if (++placed === 1) { bot.entity.position = new Vec3(-5.5, 60, 0.5); bot.entity.velocity = new Vec3(0, 0, 0); mv.scafoldingBlocks = []; } };
    bot.pathfinder.setGoal(new goals.GoalBlock(1, 65, 0));
    for (let t = 0; t < 120 && !placed; t++) { bot.tick(); await new Promise((r) => setTimeout(r, 50)); }
    const served = await run(bot, new goals.GoalBlock(-7, 60, 0), 8);
    check('serves a new goal after placing a block and being knocked into a pit', placed > 0 && served, `placed ${placed}, at ${bot.entity.position}`);
  }
  console.log(out.every(Boolean) ? 'PATHFINDER SIM PASSED' : 'PATHFINDER SIM FAILED'); process.exit(out.every(Boolean) ? 0 : 1);
})().catch((e) => { console.log('sim error', e); process.exit(2); });
