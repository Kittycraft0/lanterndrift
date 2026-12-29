// Offline checks for farm drowning and the overland lip. node tests/survive_jobs_test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');
const { Vec3 } = require('vec3');

const REPO = path.join(__dirname, '..');
const T = require(path.join(REPO, 'agent/telemetry.js'));
const TEST_TEL_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-survive-'));
T.configure({ file: path.join(TEST_TEL_TMP, 'telemetry.json'), log: path.join(TEST_TEL_TMP, 'none.log') });

function loadBodyClass() {
  const src = fs.readFileSync(path.join(REPO, 'worlds/minecraft/body.js'), 'utf8')
    .replace('module.exports = {', 'globalThis.__Body = Body; module.exports = {');
  const mod = { exports: {} };
  const fakeRequire = (id) => {
    if (id === 'mineflayer') return {};
    if (id === 'mineflayer-pathfinder') return { pathfinder: {}, Movements: class {}, goals: { GoalNear: class {}, GoalNearXZ: class {}, GoalBlock: class {}, GoalGetToBlock: class {}, GoalFollow: class {} } };
    if (id === 'vec3') return { Vec3 };
    return require(id.startsWith('./') ? path.join(REPO, 'worlds/minecraft', id) : id);
  };
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    fakeRequire, mod, mod.exports, path.join(REPO, 'worlds/minecraft/body.js'), path.join(REPO, 'worlds/minecraft')
  );
  return globalThis.__Body;
}

async function testAirRescueKeepsHeadOutUnderground() {
  const Body = loadBodyClass();
  const pos = new Vec3(0.5, 61.11, 0.5);
  const ctrl = { jump: false, forward: false, sneak: false, sprint: false };
  const waterAt = (p) => { const f = p.floored(); return f.y >= 60 && f.y <= 62; };
  const tick = () => {
    if (ctrl.jump) pos.y = Math.min(63.4, pos.y + 0.22);
    else pos.y = Math.max(61.0, pos.y - 0.18); /* released jump: it sinks, as at (-71, 69, 214) */
    if (!waterAt(pos.offset(0, 1.62, 0))) bot.oxygenLevel = Math.min(20, (bot.oxygenLevel ?? 14) + 3);
    else bot.oxygenLevel = Math.max(-1, (bot.oxygenLevel ?? 14) - 1);
  };
  const bot = {
    entity: { position: pos, yaw: 0, onGround: false, isInWater: true, effects: [], metadata: [] },
    game: { dimension: 'overworld' }, health: 20, oxygenLevel: 14, food: 15,
    registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
    inventory: { items: () => [], slots: [] },
    pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => null },
    entities: {},
    look: async () => { tick(); }, lookAt: async () => { tick(); },
    setControlState: (k, v) => { ctrl[k] = !!v; tick(); },
    clearControlStates: () => { for (const k of Object.keys(ctrl)) ctrl[k] = false; tick(); },
    blockAt: (p) => bd.at(p),
  };
  const bd = new Body(bot, () => {}, {});
  bd.isWater = (p) => waterAt(p);
  bd.isAir = (p) => p.floored().y >= 63;
  bd.isLava = () => false; bd.lavaNear = () => false; bd.wetNear = () => true;
  bd.underground = () => true; bd.roof = () => 80;
  bd.at = (p) => {
    const f = p.floored();
    if (f.y === 80) return { name: 'stone', boundingBox: 'block', position: f };
    if (waterAt(f)) return { name: 'water', boundingBox: 'empty', position: f };
    if (f.y <= 59) return { name: 'dirt', boundingBox: 'block', position: f };
    return { name: 'air', boundingBox: 'empty', position: f };
  };
  bd.solid = (p) => bd.at(p).boundingBox === 'block';
  bd.outOfWater = async () => { for (let i = 0; i < 6; i++) tick(); };
  bd.find = () => null; bd.items = () => []; bd.foods = () => []; bd.hostiles = () => [];
  bd.toolFor = () => null; bd.airRoute = () => null;
  await bd.reflex();
  for (let i = 0; i < 10; i++) tick(); /* after the reflex returns, physics keeps running */
  const eye = pos.offset(0, 1.62, 0);
  assert(!bd.isWater(eye), `air rescue must leave the head out of water even under a roof (y=${pos.y.toFixed(2)}, eye water=${bd.isWater(eye)}, jump=${ctrl.jump})`);
  assert(bot.oxygenLevel >= 15, `air rescue must not return while oxygen is still low (air=${bot.oxygenLevel})`);
  console.log('testAirRescueKeepsHeadOutUnderground: PASS');
}

async function testWalkOverlandClearsKeysDuringLookAndPlan() {
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  const pos = new Vec3(0.5, 92, 0.5);
  const ctrl = { forward: false, sprint: false, jump: false, back: false, left: false, right: false, sneak: false };
  /* Life #755: look() and a 1611 ms land-route search both ran with the last keys still down, then a 20-block drop. */
  const cliffZ = 10;
  const solidAt = (p) => { const f = p.floored(); return f.y === 91 && f.z < cliffZ && f.z >= -30 && Math.abs(f.x) <= (f.z < 0 ? 40 : 1); /* a ridge: no turning aside, so it plans at the lip */ };
  const step = () => {
    if (!ctrl.forward) return;
    const v = ctrl.sprint ? 0.12 : 0.08; /* ~6 and ~4 blocks a second, as in the world, the way it faces */
    pos.x -= Math.sin(bot.entity.yaw) * v; pos.z -= Math.cos(bot.entity.yaw) * v;
    if (!solidAt(pos.offset(0, -0.5, 0))) pos.y = 69;
  };
  let at = Date.now(); const phys = setInterval(() => { for (; Date.now() - at >= 20; at += 20) step(); }, 20); /* a stalled loop catches up, as the game's physics does */
  const bot = {
    username: 'TestBot', health: 20, food: 20, oxygenLevel: 20,
    entity: { position: pos, yaw: Math.PI, onGround: true, isInWater: false, isCollidedHorizontally: false, effects: [] },
    registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
    inventory: { items: () => [], slots: [] },
    pathfinder: { setGoal() {}, stop() {}, isMoving: () => false },
    entities: {},
    blockAt: (p) => {
      for (const e = performance.now() + 0.12; performance.now() < e;); /* the land-route search took 1611 ms over 7673 cells */
      const f = p.floored();
      if (solidAt(f)) return { name: 'grass_block', boundingBox: 'block', position: f };
      return { name: 'air', boundingBox: 'empty', position: f };
    },
    look: async (yaw) => { await new Promise((r) => setTimeout(r, 40)); bot.entity.yaw = yaw; }, /* look() / landRoute leave the last keys down while the body keeps moving */
    lookAt: async () => {},
    setControlState: (k, v) => { ctrl[k] = !!v; if (k === 'forward' && v) step(); },
    getControlState: (k) => !!ctrl[k],
    clearControlStates: () => { for (const k of Object.keys(ctrl)) ctrl[k] = false; },
  };
  const body = {
    bot, dim: 'overworld', ended: false, fighting: false,
    get pos() { return pos; },
    cell: () => pos.floored(),
    check() { if (pos.y < 80) throw new Error(`fell off the overland lip to y ${pos.y}`); },
    gate: async () => {}, wait: async () => {},
    solid: (p) => solidAt(p),
    isWater: () => false,
    blocks: () => [],
    isLava: () => false, lavaNear: () => false, wetNear: () => false,
    at: (p) => bot.blockAt(p),
    topY: (x, z) => (Math.floor(z) < cliffZ ? 91 : 68),
    roof: () => null, underground: () => false,
    spawnGround: () => ({ x: 400, y: 78, z: 400 }),
    goto: async () => { throw new Error('no hop'); },
    count: () => 0, items: () => [], foodCount: () => 16, hostiles: () => [],
  };
  const logs = [];
  const sk = makeSkills(body, (m) => logs.push(m), { places: {} }, () => {});
  let fell = false, err = null;
  try { await sk.walkOverland(0.5, 24, 1, 8000); } catch (e) { err = e.message; if (/fell off/.test(e.message) || pos.y < 80) fell = true; }
  clearInterval(phys);
  assert(!fell && pos.y >= 91, `overland walk must stop before looking with keys down (ended at ${pos}, err=${err}, logs=${logs.slice(-8).join(' | ')})`);
  assert(pos.z > 1, `must keep walking toward the goal, z=${pos.z}`);
  assert(pos.z < cliffZ, `must stop before the 20-block drop, z=${pos.z} err=${err}`);
  console.log('testWalkOverlandClearsKeysDuringLookAndPlan: PASS');
}

async function testSparePickaxeOnDirtAndSoftBlocks() {
  const Body = loadBodyClass();
  const mcData = require('minecraft-data')('26.1.2');
  const Block = require('prismarine-block')('26.1.2');
  const M = mcData.materials;
  for (const k of Object.keys(M)) if (/^incorrect_for_/.test(k)) M[k] = { ...M[k], ...M['mineable/pickaxe'] };
  const mkBlk = (name, pos) => { const b = new Block(mcData.blocksByName[name].id, 0, 0); b.position = pos; return b; };
  const dpick = { name: 'diamond_pickaxe', type: mcData.itemsByName.diamond_pickaxe.id, count: 1, slot: 36 };
  const shovel = { name: 'iron_shovel', type: mcData.itemsByName.iron_shovel.id, count: 1, slot: 37 };
  const cobble = { name: 'cobblestone', type: mcData.itemsByName.cobblestone.id, count: 32, slot: 38 };
  const dirt = mkBlk('dirt', new Vec3(1, 64, 0));
  const grass = mkBlk('grass_block', new Vec3(1, 64, 1));
  const stone = mkBlk('stone', new Vec3(1, 64, 2));

  const dugWith = [];
  let inv = [dpick, cobble];
  const worldBlocks = new Map([[dirt.position.toString(), dirt], [grass.position.toString(), grass], [stone.position.toString(), stone]]);
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, onGround: true, effects: [] },
    game: { dimension: 'overworld' }, health: 20, food: 20,
    registry: mcData,
    heldItem: dpick,
    inventory: { items: () => inv, slots: [] },
    pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: (blk) => { /* mimics mineflayer-pathfinder's raw fastest loop without null */ let fast = Infinity, best = null; for (const t of inv) { const dt = blk.digTime(t.type, false, false, false, [], []); if (dt < fast) { fast = dt; best = t; } } return best; } },
    fastestTool: null,
    entities: {},
    blockAt: (p) => worldBlocks.get(p.floored().toString()) || { name: 'air', boundingBox: 'empty', position: p.floored() },
    digTime: (blk) => blk.digTime(bot.heldItem ? bot.heldItem.type : null, false, false, false, [], []),
    equip: async (it) => { bot.heldItem = it; },
    unequip: async () => { bot.heldItem = null; },
    placeBlock: async () => {},
    clearControlStates: () => {},
    dig: async (blk) => { dugWith.push({ block: blk.name, held: bot.heldItem?.name || 'hand' }); worldBlocks.delete(blk.position.toString()); },
  };
  bot.fastestTool = bot.pathfinder.bestHarvestTool;
  const bd = new Body(bot, () => {}, {});

  assert.strictEqual(bd.toolFor(dirt), null, 'toolFor(dirt) without shovel must return null, not diamond_pickaxe');
  assert.strictEqual(bd.toolFor(stone)?.name, 'diamond_pickaxe', 'toolFor(stone) must return diamond_pickaxe');

  bot.heldItem = dpick;
  await bd.dig(dirt);
  assert.strictEqual(dugWith[0].block, 'dirt');
  assert.notStrictEqual(dugWith[0].held, 'diamond_pickaxe', 'body.dig(dirt) must swap off diamond_pickaxe (held ' + dugWith[0].held + ')');

  /* Pathfinder calls bot.dig directly when bestHarvestTool returns null: wrapper must still spare the pickaxe. */
  bot.heldItem = dpick;
  await bot.dig(grass, true);
  assert.strictEqual(dugWith[1].block, 'grass_block');
  assert.notStrictEqual(dugWith[1].held, 'diamond_pickaxe', 'bot.dig(grass_block) must swap off diamond_pickaxe (held ' + dugWith[1].held + ')');

  /* Stone still equips diamond_pickaxe. */
  await bd.dig(stone);
  assert.strictEqual(dugWith[2].block, 'stone');
  assert.strictEqual(dugWith[2].held, 'diamond_pickaxe', 'body.dig(stone) must still use diamond_pickaxe');

  /* With a shovel carried, dirt uses the shovel. */
  inv = [dpick, shovel, cobble];
  assert.strictEqual(bd.toolFor(dirt)?.name, 'iron_shovel', 'toolFor(dirt) with shovel must return iron_shovel');
  console.log('testSparePickaxeOnDirtAndSoftBlocks: PASS');
}

async function testSurfacePillarSparesPickaxeAndEscapesDirtRoof() {
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  /* Case A: stuck under a dirt roof (y=60..62) surrounded by stone walls, with cobblestone and NO pickaxe. */
  {
    const pos = new Vec3(0.5, 58, 0.5);
    const dug = [];
    const removed = new Set();
    const placed = new Set();
    const blockOf = (p) => {
      const f = p.floored(), k = f.toString();
      if (placed.has(k)) return { name: 'cobblestone', boundingBox: 'block', position: f, digTime: () => 10000 };
      if (removed.has(k)) return { name: 'air', boundingBox: 'empty', position: f };
      if (f.y <= 57) return { name: 'stone', boundingBox: 'block', position: f, digTime: () => 7500 };
      if (f.x === 0 && f.z === 0) {
        if (f.y >= 60 && f.y <= 62) return { name: 'dirt', boundingBox: 'block', position: f, digTime: () => 750 };
        return { name: 'air', boundingBox: 'empty', position: f };
      }
      if (f.y <= 62) return { name: 'stone', boundingBox: 'block', position: f, digTime: () => 7500 };
      return { name: 'air', boundingBox: 'empty', position: f };
    };
    const roofY = () => { const f = pos.floored(); for (let y = 70; y > f.y + 1; y--) if (blockOf(new Vec3(f.x, y, f.z)).boundingBox === 'block') return y; return null; };
    const inv = [{ name: 'cobblestone', count: 32 }];
    const bot = {
      username: 'TestBot', health: 20, food: 20, oxygenLevel: 20,
      entity: { position: pos, yaw: 0, onGround: true, isInWater: false, effects: [] },
      registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
      inventory: { items: () => inv, slots: [] },
      pathfinder: { setGoal() {}, stop() {} }, entities: {},
      blockAt: blockOf, digTime: (b) => b.digTime(),
      equip: async () => {}, look: async () => {}, lookAt: async () => {},
      setControlState: (k, v) => { if (k === 'jump' && v) pos.y += 1.15; },
      clearControlStates: () => {},
      placeBlock: async (ref, face) => { const q = ref.position.plus(face).floored(); placed.add(q.toString()); pos.y = q.y + 1; },
    };
    const body = {
      bot, dim: 'overworld', ended: false, fighting: false,
      get pos() { return pos; }, check() {}, gate: async () => {}, wait: async () => {},
      at: blockOf, solid: (p) => blockOf(p).boundingBox === 'block',
      isWater: () => false, isLava: () => false, lavaNear: () => false, wetNear: () => false,
      isProtected: () => false, roof: roofY, underground: () => roofY() !== null,
      best: () => null, items: () => inv, count: (n) => (n === 'cobblestone' ? 32 : 0),
      blocks: () => [], blacklist: () => {}, outOfWater: async () => {}, goto: async () => { throw new Error('no path'); },
      dig: async (blk) => { dug.push(blk.name); removed.add(blk.position.floored().toString()); },
    };
    const sk = makeSkills(body, () => {}, {}, () => {});
    const res = await sk.surface();
    assert(/on the surface/.test(res), 'must escape dirt roof by hand pillaring: ' + res);
    assert.strictEqual(roofY(), null, 'roof must be open');
    assert(dug.every((n) => n === 'dirt'), 'must only dig dirt, not stone: ' + JSON.stringify(dug));
  }
  /* Case B: 8 blocks of stone overhead with diamond pickaxe + cobblestone: pillar digs <=8 blocks instead of ~24 in stairs. */
  {
    const pos = new Vec3(0.5, 50, 0.5);
    let stoneDug = 0;
    const removed = new Set(), placed = new Set();
    const blockOf = (p) => {
      const f = p.floored(), k = f.toString();
      if (placed.has(k)) return { name: 'cobblestone', boundingBox: 'block', position: f, digTime: () => 400 };
      if (removed.has(k)) return { name: 'air', boundingBox: 'empty', position: f };
      if (f.y <= 49) return { name: 'stone', boundingBox: 'block', position: f, digTime: () => 300 };
      if (f.x === 0 && f.z === 0 && (f.y === 50 || f.y === 51)) return { name: 'air', boundingBox: 'empty', position: f };
      if (f.y <= 59) return { name: 'stone', boundingBox: 'block', position: f, digTime: () => 300 };
      return { name: 'air', boundingBox: 'empty', position: f };
    };
    const roofY = () => { const f = pos.floored(); for (let y = 70; y > f.y + 1; y--) if (blockOf(new Vec3(f.x, y, f.z)).boundingBox === 'block') return y; return null; };
    const inv = [{ name: 'diamond_pickaxe', count: 1 }, { name: 'cobblestone', count: 32 }];
    const bot = {
      username: 'TestBot', health: 20, food: 20, oxygenLevel: 20,
      entity: { position: pos, yaw: 0, onGround: true, isInWater: false, effects: [] },
      registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
      inventory: { items: () => inv, slots: [] },
      pathfinder: { setGoal() {}, stop() {} }, entities: {},
      blockAt: blockOf, digTime: (b) => b.digTime(),
      equip: async () => {}, look: async () => {}, lookAt: async () => {},
      setControlState: (k, v) => { if (k === 'jump' && v) pos.y += 1.15; },
      clearControlStates: () => {},
      placeBlock: async (ref, face) => { const q = ref.position.plus(face).floored(); placed.add(q.toString()); pos.y = q.y + 1; },
    };
    const body = {
      bot, dim: 'overworld', ended: false, fighting: false,
      get pos() { return pos; }, check() {}, gate: async () => {}, wait: async () => {},
      at: blockOf, solid: (p) => blockOf(p).boundingBox === 'block',
      isWater: () => false, isLava: () => false, lavaNear: () => false, wetNear: () => false,
      isProtected: () => false, roof: roofY, underground: () => roofY() !== null,
      best: (k) => (k === 'pickaxe' ? inv[0] : null), items: () => inv, count: (n) => (n === 'cobblestone' ? 32 : 0),
      blocks: () => [], blacklist: () => {}, outOfWater: async () => {}, goto: async () => { throw new Error('no path'); },
      dig: async (blk) => { if (blk.name === 'stone') stoneDug++; removed.add(blk.position.floored().toString()); },
    };
    const sk = makeSkills(body, () => {}, {}, () => {});
    const res = await sk.surface();
    assert(/on the surface/.test(res), 'must reach surface: ' + res);
    assert(stoneDug <= 9, `pillaring 8 blocks up should dig <=9 stone, not ${stoneDug} (3x staircase wear)`);
  }
  console.log('testSurfacePillarSparesPickaxeAndEscapesDirtRoof: PASS');
}

async function testUndergroundNoSprintAndUnburyStepOut() {
  const Body = loadBodyClass();
  /* CropTopher #362: pathfinder sprinted underground and overshot into a 23-block shaft. */
  {
    const mv = { allowSprinting: true, canDig: true, liquidCost: 25, scafoldingBlocks: [] };
    const bot = {
      entity: { position: new Vec3(-89.5, 30, 270.5), yaw: 0, onGround: true, effects: [] },
      game: { dimension: 'overworld' }, health: 20, food: 20,
      registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
      inventory: { items: () => [], slots: [] },
      pathfinder: { movements: mv, setGoal() {}, stop() {}, goto: async () => {}, bestHarvestTool: () => null },
      entities: {},
      blockAt: (p) => { const f = p.floored(); return f.y >= 33 && f.y <= 60 ? { name: 'stone', boundingBox: 'block', position: f } : { name: 'air', boundingBox: 'empty', position: f }; },
      clearControlStates: () => {},
    };
    const bd = new Body(bot, () => {}, {});
    await bd.goto({ x: -89, y: 31, z: 270 }, 5000);
    assert.strictEqual(mv.allowSprinting, false, 'allowSprinting must be false underground in overworld');
  }
  /* Loafayette #395: suffocating in deepslate clears held forward keys and steps back into adjacent open tunnel cell. */
  {
    const pos = new Vec3(-31.5, -42, 203.5); /* floored -> (-32, -42, 203) inside deepslate */
    let cleared = 0, lookedAt = null;
    const ctrl = { forward: true };
    const blockOf = (p) => {
      const f = p.floored();
      if (f.x === -33 && f.z === 203 && (f.y === -42 || f.y === -41)) return { name: 'air', boundingBox: 'empty', position: f };
      return { name: 'deepslate', boundingBox: 'block', position: f, digTime: () => 15000 };
    };
    const bot = {
      entity: { position: pos, yaw: 0, onGround: true, effects: [] },
      game: { dimension: 'overworld' }, health: 10, food: 16,
      registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
      inventory: { items: () => [], slots: [] },
      pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => null },
      entities: {},
      blockAt: blockOf,
      stopDigging: () => {}, deactivateItem: () => {},
      clearControlStates: () => { cleared++; ctrl.forward = false; },
      lookAt: async (v) => { lookedAt = v; },
      setControlState: (k, v) => { ctrl[k] = !!v; if (k === 'forward' && v && lookedAt && lookedAt.x < -32) pos.x = -32.5; },
      dig: async () => { throw new Error('dig rejected while inside block'); },
    };
    const bd = new Body(bot, () => {}, {});
    await bd.unbury();
    assert(cleared >= 1, 'unbury must clear held control states');
    assert.strictEqual(blockOf(pos.offset(0, 1.62, 0)).name, 'air', 'unbury must step out into adjacent open cell');
  }
  console.log('testUndergroundNoSprintAndUnburyStepOut: PASS');
}

async function runSurviveJobs() {
  await testAirRescueKeepsHeadOutUnderground();
  await testWalkOverlandClearsKeysDuringLookAndPlan();
  await testSparePickaxeOnDirtAndSoftBlocks();
  await testSurfacePillarSparesPickaxeAndEscapesDirtRoof();
  await testUndergroundNoSprintAndUnburyStepOut();
  console.log('SURVIVE JOB CHECKS PASSED');
}

if (require.main === module) {
  runSurviveJobs().then(() => { fs.rmSync(TEST_TEL_TMP, { recursive: true, force: true }); }).catch((e) => { console.error(e); process.exit(1); });
}

module.exports = runSurviveJobs;
