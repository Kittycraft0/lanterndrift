const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');
const { Vec3 } = require('vec3');

const REPO = path.join(__dirname, '..');
const T = require(path.join(REPO, 'agent/telemetry.js'));
const TEST_TEL_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-tel-'));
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

async function testBodyOutOfWater() {
  const Body = loadBodyClass();
  let tNow = 1000000;
  const origNow = Date.now;
  const origSetTimeout = global.setTimeout;
  Date.now = () => tNow;
  global.setTimeout = (fn, ms, ...args) => { tNow += ms; return origSetTimeout(fn, 0, ...args); };
  try {
    // A. Bails after 16s of zero progress and sets cooldown
    const botA = {
      entity: { position: new Vec3(-109, 42, 140), onGround: false, yaw: 0, effects: [] },
      game: { dimension: 'overworld' },
      registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
      health: 13, oxygenLevel: 20, inventory: { items: () => [] },
      pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => null },
      blockAt: (p) => {
        const f = p.floored();
        if (f.x === -109 && f.y === 42 && f.z === 140) return { name: 'water', boundingBox: 'empty', position: f };
        if (f.y <= 41 || Math.abs(f.x - (-109)) >= 1 || Math.abs(f.z - 140) >= 1) return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
        return { name: 'air', boundingBox: 'empty', position: f };
      },
      findBlocks: () => [],
      lookAt: async () => {}, look: async () => {}, setControlState: () => {}, clearControlStates: () => {},
    };
    const logsA = [];
    const bA = new Body(botA, (m) => logsA.push(m), {});
    bA.isWater = (p) => p.floored().x === -109 && p.floored().y === 42 && p.floored().z === 140;
    bA.solid = (p) => !bA.isWater(p) && p.floored().y !== 43 && p.floored().y !== 44;
    bA.isLava = () => false;
    bA.lavaNear = () => false;
    bA.at = (p) => botA.blockAt(p);
    await bA.outOfWater(false);
    assert(logsA.some((l) => /no progress for 16s/.test(l)), 'should bail after 16s of zero progress');
    assert(bA.waterStuckAt > 0, 'should record waterStuckAt');

    const logLen = logsA.length;
    await bA.outOfWater(false);
    assert.strictEqual(logsA.length, logLen, 'cooldown should skip repeated outOfWater at stuck spot');

    // B. Carves 2-high dry shelf after 6s when adjacent diggable stone wall exists
    const pick = { name: 'diamond_pickaxe', type: 1, count: 1 };
    const dug = new Set();
    let forwardJump = false;
    const botB = {
      entity: { position: new Vec3(-109, 42, 140), onGround: false, yaw: 0, effects: [] },
      game: { dimension: 'overworld' },
      registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
      health: 13, oxygenLevel: 20, inventory: { items: () => [pick] },
      pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => pick },
      blockAt: (p) => {
        const f = p.floored(), k = f.toString();
        if (dug.has(k)) return { name: 'air', boundingBox: 'empty', position: f };
        if (f.x === -109 && f.y === 42 && f.z === 140) return { name: 'water', boundingBox: 'empty', position: f };
        if (f.x === -108 && (f.y === 42 || f.y === 43 || f.y === 44)) {
          return { name: 'stone', boundingBox: 'block', position: f, harvestTools: { 1: true }, digTime: () => 400 };
        }
        if (f.y === 41) return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
        if (f.y === 43 || f.y === 44) return { name: 'air', boundingBox: 'empty', position: f };
        return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
      },
      findBlocks: () => [],
      equip: async () => {},
      dig: async (blk) => { dug.add(blk.position.floored().toString()); },
      lookAt: async () => {}, look: async () => {},
      setControlState: (k, v) => {
        if (k === 'jump' && v) forwardJump = true;
        if (k === 'jump' && !v && forwardJump) { botB.entity.position = new Vec3(-108, 43, 140); botB.entity.onGround = true; }
      },
      clearControlStates: () => { botB.entity.position = new Vec3(-108, 43, 140); botB.entity.onGround = true; },
    };
    const logsB = [];
    const bB = new Body(botB, (m) => logsB.push(m), {});
    bB.isWater = (p) => p.floored().x === -109 && p.floored().y === 42 && p.floored().z === 140;
    bB.solid = (p) => botB.blockAt(p).boundingBox === 'block';
    bB.isLava = () => false;
    bB.lavaNear = () => false;
    bB.at = (p) => botB.blockAt(p);
    bB.landRoute = () => null; // no swim leads out: the shelf is what is left
    await bB.outOfWater(false);
    assert(dug.has('(-108, 43, 140)') && dug.has('(-108, 44, 140)'), 'should carve 2-high dry shelf s1,s2');
    assert(logsB.some((l) => /reached land at/.test(l)), 'should reach dry land after shelf carve');

    // C. wallIn() refuses cobblestone without a pickaxe, succeeds with dirt
    const wallBot = (inv) => {
      const solidSet = new Set();
      const bt = {
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, onGround: true, effects: [] },
        game: { dimension: 'overworld' }, registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
        health: 20, inventory: { items: () => inv, slots: [] }, entities: {},
        pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => null },
        equip: async () => {}, placeBlock: async (ref, dir) => { solidSet.add(ref.position.plus(dir).floored().toString()); },
      };
      const w = new Body(bt, () => {}, {});
      w.isProtected = () => false;
      w.at = (p) => { const f = p.floored(); return solidSet.has(f.toString()) || f.y <= 63 ? { name: 'dirt', boundingBox: 'block', position: f } : { name: 'air', boundingBox: 'empty', position: f }; };
      w.solid = (p) => w.at(p).boundingBox === 'block';
      return w;
    };
    const cobbleOnly = wallBot([{ name: 'cobblestone', count: 32 }]);
    assert.strictEqual(await cobbleOnly.wallIn('test'), false, 'pickaxe-less wallIn must refuse cobblestone');
    const withDirt = wallBot([{ name: 'cobblestone', count: 32 }, { name: 'dirt', count: 16 }]);
    assert.strictEqual(await withDirt.wallIn('test'), true, 'pickaxe-less wallIn should succeed with dirt');

    // D. reflex() returns immediately when resettingLife is true
    let lavaSeized = false;
    const rb = new Body({
      entity: { position: new Vec3(0, 10, 0), isInLava: true, yaw: 0, effects: [] },
      health: 20, food: 20, inventory: { items: () => [] }, pathfinder: { setGoal() {}, stop() {} },
    }, () => {}, {});
    rb.seize = () => { lavaSeized = true; };
    rb.resettingLife = true;
    await rb.reflex();
    assert.strictEqual(lavaSeized, false, 'reflex() must return early when resettingLife is true');

    console.log('testBodyOutOfWater: PASS');
  } finally {
    Date.now = origNow;
    global.setTimeout = origSetTimeout;
  }
}

async function testSkills() {
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, 0, ...args);
  try {
    const makeMockBody = (overrides = {}) => {
      const pos = overrides.pos || new Vec3(0, 64, 0);
      const inv = overrides.inv || [];
      const bot = {
        username: 'TestBot',
        health: overrides.hp ?? 20,
        food: overrides.food ?? 20,
        oxygenLevel: 20,
        entity: { position: pos, yaw: 0, onGround: true, isInWater: false, effects: [] },
        registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { setGoal() {}, stop() {}, isMoving: () => false },
        entities: {},
        heldItem: null,
        equip: async (it) => { bot.heldItem = it; },
        lookAt: async () => {},
        look: async () => {},
        setControlState: overrides.setControlState || (() => {}),
        clearControlStates: () => {},
        placeBlock: overrides.placeBlock || (async () => {}),
        dig: async () => {},
        digTime: () => 400,
      };
      const b = {
        bot, ended: false, fighting: false, noPathCount: 0, pos, dim: 'overworld', bad: new Map(),
        check() {},
        gate: async () => {},
        wait: async () => {},
        items: () => inv,
        count: (n) => inv.filter((i) => n === 'planks' ? /_planks$/.test(i.name) : n === 'log' ? /_(log|stem)$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => n === 'planks' ? /_planks$/.test(i.name) : n === 'log' ? /_(log|stem)$/.test(i.name) : i.name === n) || null,
        best: (kind) => inv.find((i) => i.name.endsWith('_' + kind)) || null,
        foodCount: () => overrides.foodCount ?? 0,
        foods: () => [],
        weapon: () => null,
        armor: () => [],
        mob: () => null,
        hostiles: () => [],
        isDay: () => true,
        at: (p) => overrides.at ? overrides.at(p) : { name: 'air', boundingBox: 'empty', position: p.floored() },
        solid: (p) => overrides.solid ? overrides.solid(p) : false,
        isWater: (p) => overrides.isWater ? overrides.isWater(p) : false,
        wetNear: (p) => overrides.wetNear ? overrides.wetNear(p) : false,
        isLava: () => false,
        lavaNear: () => false,
        isProtected: () => false,
        toolFor: () => inv.find((i) => /pickaxe/.test(i.name)) || null,
        roof: () => overrides.roof ?? null,
        underground: () => (overrides.roof ?? null) !== null,
        blocks: () => [],
        blacklist: () => {},
        goto: async () => { throw new Error('no path'); },
        near: async () => { throw new Error('no path'); },
        dig: async () => {},
        collect: async () => {},
        gatherDrops: async () => {},
        placeAt: async () => {},
        outOfWater: async () => {},
        tidy: async () => {},
        bunker: async () => true,
        sealed: () => false,
        ...overrides.bodyMethods,
      };
      Object.defineProperty(b, 'pos', { get: () => bot.entity.position });
      return b;
    };

    // A. food() fails fast without calling surface() underground and sets mem.foodFailAt
    {
      const mem = {}; let saved = false;
      const body = makeMockBody({ pos: new Vec3(-135, -51, 594), roof: 60, hp: 5, foodCount: 0 });
      const sk = makeSkills(body, () => {}, mem, () => { saved = true; });
      await assert.rejects(() => sk.food(4), /no local food available/);
      assert(mem.foodFailAt > 0 && saved, 'foodFailAt must be saved when food() throws fast');
      assert.deepStrictEqual(sk.foodRoutes(), [], 'no food route when nothing is known');
    }

    // A2. hunt() for prey does not explore: no walking about looking for animals
    {
      let walked = 0;
      const body = makeMockBody({ pos: new Vec3(0, 64, 0) });
      body.underground = () => false;
      body.bot.nearestEntity = () => null;
      body.goto = async () => { walked++; throw new Error('no path'); };
      const sk = makeSkills(body, () => {}, {}, () => {});
      await assert.rejects(() => sk.hunt('pig', 1), /found no pig|never works/);
      assert.strictEqual(walked, 0, 'prey hunt must not walk off looking');
    }

    // B. escapeLedge() resets noPathCount=0 and throws when trapped with no escape
    {
      const body = makeMockBody({ pos: new Vec3(0, 10, 0) });
      body.noPathCount = 7;
      const sk = makeSkills(body, () => {}, {}, () => {});
      await assert.rejects(() => sk.escapeLedge(), /could not escape ledge/);
      assert.strictEqual(body.noPathCount, 0);
    }

    // C. escapeLedge() in water carves 2-high dry shelf (when Step A/B/D are blocked by bedrock at wall base / ceiling)
    {
      const pick = { name: 'diamond_pickaxe', type: 1, count: 1 };
      const dug = new Set();
      const body = makeMockBody({
        pos: new Vec3(-109, 42, 140),
        inv: [pick],
        isWater: (p) => p.floored().x === -109 && p.floored().y === 42 && p.floored().z === 140,
        wetNear: () => true,
        at: (p) => {
          const f = p.floored(), k = f.toString();
          if (dug.has(k)) return { name: 'air', boundingBox: 'empty', position: f };
          if (f.x === -108 && (f.y === 43 || f.y === 44)) return { name: 'stone', boundingBox: 'block', position: f, harvestTools: { 1: true }, digTime: () => 400 };
          if (f.y === 43 && f.x === -109 && f.z === 140) return { name: 'air', boundingBox: 'empty', position: f };
          if (f.y === 44 && f.x === -109 && f.z === 140) return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
          if (f.x === -109 && f.y === 42 && f.z === 140) return { name: 'water', boundingBox: 'empty', position: f };
          return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
        },
        solid: (p) => body.at(p).boundingBox === 'block',
        setControlState: (k, v) => { if (k === 'forward' && v) body.bot.entity.position = new Vec3(-108, 43, 140); },
        bodyMethods: { dig: async (blk) => { dug.add(blk.position.floored().toString()); } },
      });
      body.noPathCount = 5;
      const sk = makeSkills(body, () => {}, {}, () => {});
      const res = await sk.escapeLedge();
      assert.strictEqual(res, 'climbed out of water to (-108, 43, 140)');
      assert.strictEqual(body.noPathCount, 0);
    }

    // D. escapeLedge() Step F pillars up when in a shallow pit with filler
    {
      const cobble = { name: 'cobblestone', type: 4, count: 16 };
      const body = makeMockBody({
        pos: new Vec3(0, 60, 0),
        inv: [cobble],
        at: (p) => {
          const f = p.floored();
          if (f.x === 0 && f.z === 0 && (f.y === 60 || f.y === 61 || f.y === 62)) return { name: 'air', boundingBox: 'empty', position: f };
          return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
        },
        solid: (p) => body.at(p).boundingBox === 'block',
        setControlState: (k, v) => { if (k === 'jump' && v) body.bot.entity.position = new Vec3(0, 61.2, 0); },
        placeBlock: async () => { body.bot.entity.position = new Vec3(0, 61, 0); },
      });
      body.noPathCount = 6;
      const sk = makeSkills(body, () => {}, {}, () => {});
      const res = await sk.escapeLedge();
      assert.strictEqual(res, 'pillared out of pit to (0, 61, 0)');
      assert.strictEqual(body.noPathCount, 0);
    }

    // E. goTo() stops quickly when noPathCount >= 4
    {
      let gotoCalls = 0;
      const body = makeMockBody({ pos: new Vec3(0, 60, 0), roof: 90 }); /* too thick to climb out by hand: skyFirst leaves it alone */
      body.noPathCount = 5;
      body.goto = async () => { gotoCalls++; throw new Error('no path'); };
      const sk = makeSkills(body, () => {}, {}, () => {});
      await assert.rejects(() => sk.goTo(200, 70, 200), /blocks away/);
      assert.strictEqual(gotoCalls, 1);
    }

    // F. shelter() exits during daytime when food < 18 && !foodCount() EVEN WHILE hostiles(20) > 0
    {
      const body = makeMockBody({ hp: 2, food: 12, foodCount: 0 });
      body.hostiles = () => [{ name: 'zombie', position: new Vec3(10, 64, 0) }];
      const sk = makeSkills(body, () => {}, {}, () => {});
      const res = await sk.shelter();
      assert(/sheltered/.test(res), 'shelter should exit in day when food < 18 and no food even if hostiles present');
    }

    // G. obtain('planks') harvests underground planks blocks when !has('log')
    {
      const inv = [];
      const plankPos = new Vec3(10, -20, 10);
      const body = makeMockBody({ pos: new Vec3(8, -20, 10), roof: 60, inv });
      body.blocks = (names) => names.includes('oak_planks') ? [plankPos] : [];
      body.at = (p) => p.floored().equals(plankPos) ? { name: 'oak_planks', boundingBox: 'block', position: plankPos } : { name: 'air', boundingBox: 'empty', position: p.floored() };
      body.near = async () => {};
      body.dig = async () => { inv.push({ name: 'oak_planks', count: 2 }); };
      const sk = makeSkills(body, () => {}, {}, () => {});
      await sk.obtain('planks', 2);
      assert.strictEqual(body.count('planks'), 2);
    }

    // H. escapeLedge() Step G breaks out bare-handed through 1-block cobble wall prioritizing openBeyond side
    {
      const dug = new Set();
      const body = makeMockBody({
        pos: new Vec3(0, 58, 0),
        inv: [],
        at: (p) => {
          const f = p.floored(), k = f.toString();
          if (dug.has(k)) return { name: 'air', boundingBox: 'empty', position: f };
          // Solid bedrock ceiling at y=60 and deep walls everywhere except:
          // +x wall at (1,58,0),(1,59,0) = cobblestone (10000ms) with open air beyond at (2,58,0),(2,59,0)
          // -x wall at (-1,58,0),(-1,59,0) = cobblestone with solid cobblestone behind at (-2,58,0)
          if (f.y <= 57) return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
          if (f.y === 60 && f.x === 0 && f.z === 0) return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
          if ((f.x === 1 || f.x === -1 || f.x === -2) && (f.y === 58 || f.y === 59) && f.z === 0) {
            return { name: 'cobblestone', boundingBox: 'block', position: f, harvestTools: { 1: true }, digTime: () => 10000 };
          }
          if ((f.x === 0 && (f.z === 1 || f.z === -1)) && (f.y === 58 || f.y === 59)) {
            return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
          }
          return { name: 'air', boundingBox: 'empty', position: f };
        },
        solid: (p) => body.at(p).boundingBox === 'block',
        setControlState: (k, v) => { if (k === 'forward' && v) body.bot.entity.position = new Vec3(1, 58, 0); },
        bodyMethods: { dig: async (blk) => { dug.add(blk.position.floored().toString()); } },
      });
      body.noPathCount = 5;
      const sk = makeSkills(body, () => {}, {}, () => {});
      const res = await sk.escapeLedge();
      assert.strictEqual(res, 'broke out bare-handed to (1, 58, 0)');
      assert(dug.has('(1, 58, 0)') && dug.has('(1, 59, 0)'), 'must break +x openBeyond wall');
      assert(!dug.has('(-1, 58, 0)'), 'must not break -x wall with solid block beyond');
      assert.strictEqual(body.noPathCount, 0);
    }

    // I. surface() uses fast local scan (never blocks(..., 48, 400)), allows shallow <=10 bare-hand stairs, rejects deep >10
    {
      let radius48Used = false;
      const shallowDug = new Set();
      let shallowRoof = 65;
      const bodyShallow = makeMockBody({
        pos: new Vec3(0, 58, 0),
        inv: [],
        at: (p) => {
          const f = p.floored();
          if (f.y <= 57 || (f.y === 58 && !(f.x === 0 && f.z === 0))) return { name: 'stone', boundingBox: 'block', position: f, harvestTools: { 1: true }, digTime: () => 7500 };
          if (f.x === 1 && f.z === 0 && f.y >= 59 && f.y <= 61 && !shallowDug.has(f.toString())) {
            return { name: 'cobblestone', boundingBox: 'block', position: f, harvestTools: { 1: true }, digTime: () => 10000 };
          }
          return { name: 'air', boundingBox: 'empty', position: f };
        },
        solid: (p) => bodyShallow.at(p).boundingBox === 'block',
        setControlState: (k, v) => {
          if (k === 'forward' && v) {
            bodyShallow.bot.entity.position = bodyShallow.bot.entity.position.offset(1, 1, 0);
            shallowRoof = null;
          }
        },
        bodyMethods: {
          roof: () => shallowRoof,
          underground: () => shallowRoof !== null,
          blocks: (_n, r) => { if (r >= 40) radius48Used = true; return []; },
          dig: async (blk) => { shallowDug.add(blk.position.floored().toString()); },
          goto: async (goal) => {
            if (goal.x === 1 && goal.y === 59 && goal.z === 0 && shallowDug.has('(1, 59, 0)')) {
              bodyShallow.bot.entity.position = new Vec3(1, 59, 0);
              shallowRoof = null;
              return;
            }
            throw new Error('no path');
          },
        },
      });
      bodyShallow.bot.digTime = (b) => b?.digTime ? b.digTime() : 400;
      const skShallow = makeSkills(bodyShallow, () => {}, {}, () => {});
      const sRes = await skShallow.surface();
      assert(/on the surface/.test(sRes), 'shallow bare-hand surface should escape: ' + sRes);
      assert.strictEqual(radius48Used, false, 'surface must not call findBlocks with radius >= 40');

      const bodyDeep = makeMockBody({
        pos: new Vec3(0, 0, 0), inv: [], roof: 60,
        at: (p) => ({ name: 'deepslate', boundingBox: 'block', position: p.floored(), harvestTools: { 1: true }, digTime: () => 15000 }),
        solid: () => true,
        bodyMethods: { blocks: (_n, r) => { if (r >= 40) radius48Used = true; return []; } },
      });
      bodyDeep.bot.digTime = (b) => b?.digTime ? b.digTime() : 15000;
      const skDeep = makeSkills(bodyDeep, () => {}, {}, () => {});
      await assert.rejects(() => skDeep.surface(), /no safe way to dig|could not reach/);
      assert.strictEqual(radius48Used, false);
    }

    // J. surface() entombedFails progression: increments on 1st fail, triggers resetEntombed() on 2nd fail, never when shallow/with pick/wood
    {
      const memEnt = {};
      let gravelPlaced = 0;
      const bodyEnt = makeMockBody({
        pos: new Vec3(0, -51, 0), inv: [{ name: 'gravel', count: 4 }],
        at: (p) => {
          const f = p.floored();
          if (f.x === 0 && f.z === 0 && (f.y === -51 || (f.y === -50 && gravelPlaced < 2))) return { name: 'air', boundingBox: 'empty', position: f };
          if (f.x === 0 && f.z === 0 && f.y === -50 && gravelPlaced >= 2) return { name: 'gravel', boundingBox: 'block', position: f, digTime: () => 500 };
          return { name: 'deepslate', boundingBox: 'block', position: f, harvestTools: { 1: true }, digTime: () => 15000 };
        },
        solid: (p) => bodyEnt.at(p).boundingBox === 'block',
        bodyMethods: {
          roof: () => 60,
          underground: () => true,
          dig: async () => {},
          equip: async () => {},
          check: () => { if (bodyEnt.bot.health <= 0) throw new Error('you died and respawned'); },
        },
      });
      bodyEnt.bot.digTime = (b) => b?.digTime ? b.digTime() : 15000;
      bodyEnt.bot.placeBlock = async () => {
        gravelPlaced++;
        if (gravelPlaced >= 2) bodyEnt.bot.health = 0;
      };
      const skEnt = makeSkills(bodyEnt, () => {}, memEnt, () => {});
      await assert.rejects(() => skEnt.surface(), /no safe way to dig/);
      assert.strictEqual(memEnt.entombedFails, 1, '1st deep pickaxe-less fail increments entombedFails without resetting');
      assert.strictEqual(gravelPlaced, 0);

      bodyEnt.bot.health = 4; // only a low-health bot ends its life on purpose; a healthy one digs out
      await assert.rejects(() => skEnt.surface(), /died and respawned/);
      assert(gravelPlaced >= 2, '2nd consecutive entombed fail must trigger resetEntombed gravel placement');

      // Never trigger when holding wood or shallow
      const memWood = {};
      const bodyWood = makeMockBody({
        pos: new Vec3(0, -51, 0), inv: [{ name: 'oak_planks', count: 4 }, { name: 'stick', count: 2 }],
        at: (p) => ({ name: 'deepslate', boundingBox: 'block', position: p.floored(), harvestTools: { 1: true }, digTime: () => 15000 }),
        solid: () => true,
        bodyMethods: { roof: () => 60, underground: () => true },
      });
      bodyWood.bot.digTime = () => 15000;
      await assert.rejects(() => makeSkills(bodyWood, () => {}, memWood, () => {}).surface());
      assert.strictEqual(memWood.entombedFails || 0, 0, 'must never count entombedFails when carrying enough wood');
    }

    // K. blazeRods breaks off immediately at hp=9, food=10, 0 food (threshold raised from <7 to <11)
    {
      let fightCalls = 0;
      const bBody = makeMockBody({ pos: new Vec3(0, 60, 0), hp: 9, food: 10, foodCount: 0, inv: [{ name: 'iron_sword', count: 1 }, { name: 'shield', count: 1 }] });
      bBody.dim = 'the_nether';
      bBody.wearBest = async () => {};
      bBody.fight = async () => { fightCalls++; return true; };
      bBody.bot.entities = { 1: { id: 1, name: 'blaze', position: new Vec3(6, 60, 0) } };
      const bMem = { places: { blaze_spawner: { x: 0, y: 60, z: 0, dim: 'the_nether' }, nether_side_portal: { x: 50, y: 60, z: 50, dim: 'the_nether' } } };
      const bSk = makeSkills(bBody, () => {}, bMem, () => {});
      await assert.rejects(() => bSk.blazeRods(7), /have 0 of 7 blaze rods/);
      assert.strictEqual(fightCalls, 0, 'blazeRods must break off at hp=9 with no food before fighting');
    }

    // L. blazeRods uses the sword room with a bow in the pack too: the archers' alcove died in 12 s (life #729)
    {
      let fightCalls = 0, ticks = 0;
      const aBody = makeMockBody({
        pos: new Vec3(4, 60, 0), hp: 16, food: 20, foodCount: 4,
        inv: [{ name: 'iron_sword', count: 1 }, { name: 'shield', count: 1 }, { name: 'netherrack', count: 16 }, { name: 'bow', count: 1 }, { name: 'arrow', count: 16 }],
        at: (p) => {
          const f = p.floored();
          if (f.y === 59) return { name: 'netherrack', boundingBox: 'block', position: f };
          if (f.y === 62 && (f.x === 4 || f.x === 3) && f.z === 0) return { name: 'netherrack', boundingBox: 'block', position: f };
          if (f.x >= 4 && f.x <= 5 && Math.abs(f.z) <= 1 && (f.y === 60 || f.y === 61)) {
            if (f.x === 4 && f.z === 0) return { name: 'air', boundingBox: 'empty', position: f };
            return { name: 'netherrack', boundingBox: 'block', position: f };
          }
          return { name: 'air', boundingBox: 'empty', position: f };
        },
        solid: (p) => aBody.at(p).boundingBox === 'block',
        bodyMethods: {
          blocks: (names) => names.includes('spawner') ? [new Vec3(0, 60, 0)] : [],
          check: () => { if (aBody.ended) throw new Error('disconnected'); },
          goto: async () => { ticks++; if (ticks > 6) throw new Error('test stop'); },
          near: async () => {},
          eat: async () => {},
          wait: async () => { ticks++; if (ticks > 6) throw new Error('test stop'); },
        },
      });
      aBody.dim = 'the_nether';
      aBody.wearBest = async () => {};
      aBody.fight = async () => { fightCalls++; return false; };
      aBody.bot.entities = {};
      for (let i = 1; i <= 5; i++) aBody.bot.entities[i] = { id: i, name: 'blaze', position: new Vec3(10 + i, 60, 0) };
      const said = []; aBody.mobReachInfo = () => ({ eyeSurfD: 9 }); aBody.sees = () => false;
      const aSk = makeSkills(aBody, (m) => said.push(m), { places: { blaze_spawner: { x: 0, y: 60, z: 0, dim: 'the_nether' } } }, () => {});
      await assert.rejects(() => aSk.blazeRods(7));
      assert(said.some((l) => /blaze:|tunnel:/.test(l)) && !said.some((l) => /alcove/.test(l)), `a bow in the pack must not send it to the alcove: ${said.join(' | ')}`);
      assert.strictEqual(fightCalls, 0, 'nothing in reach or in sight: no fight');
    }

    console.log('testSkills: PASS');
  } finally {
    global.setTimeout = origSetTimeout;
  }
}

async function testIndex() {
  const bodyPath = require.resolve(path.join(REPO, 'worlds/minecraft/body.js'));
  const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'qwenv-idx-'));
  const fakeInv = [
    { name: 'cobbled_deepslate', count: 64 }, { name: 'cobblestone', count: 96 },
    { name: 'golden_boots', count: 1 },
  ];
  const fakeBot = {
    username: 'TestBot', health: 5, food: 10,
    entity: { position: new Vec3(-109, 42, 140), yaw: 0, onGround: true, effects: [] },
    registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
    inventory: { items: () => fakeInv, slots: { 5: { name: 'iron_helmet' }, 6: { name: 'iron_chestplate' }, 7: { name: 'iron_leggings' }, 8: { name: 'iron_boots' } }, emptySlotCount: () => 20 },
    entities: {}, pathfinder: { isMoving: () => false, setGoal() {}, stop() {} },
    chat() {}, quit() {}, on() {}, once() {}, tod: () => 6000,
    lookAt: async () => {}, look: async () => {}, setControlState() {}, clearControlStates() {},
    dig: async () => {}, placeBlock: async () => {}, digTime: () => 400,
  };
  let tidyCalls = 0;
  const fakeBody = {
    bot: fakeBot, ended: false, fighting: false, noPathCount: 5, noPathSpot: new Vec3(-109, 42, 140),
    pos: new Vec3(-109, 42, 140), dim: 'overworld', events: [],
    begin() {}, check() {}, gate: async () => {}, wait: async () => {}, spawnGround: () => ({ x: 0, y: 64, z: 0, dim: 'overworld' }),
    count: (n) => fakeInv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
    items: () => fakeInv.concat([{ name: 'iron_helmet' }, { name: 'iron_chestplate' }, { name: 'iron_leggings' }, { name: 'iron_boots' }]),
    find: () => null, best: () => null, weapon: () => null, armor: () => ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'], foods: () => [], foodCount: () => 0,
    hostiles: () => [], isDay: () => true, roof: () => 60, underground: () => true,
    blocks: () => [], at: () => ({ name: 'air', boundingBox: 'empty', position: new Vec3(-109, 42, 140) }),
    isAir: () => true, solid: () => false, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
    isProtected: () => false, toolFor: () => null, sealed: () => false,
    outOfWater: async () => {}, tidy: async () => { tidyCalls++; }, packUp: async () => {},
  };
  require.cache[bodyPath] = {
    id: bodyPath, filename: bodyPath, loaded: true,
    exports: {
      connect: async () => fakeBody,
      goals: { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalNearXZ: class { constructor(x, z, r) { Object.assign(this, { x, z, r }); } }, GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalFollow: class {} },
      Vec3, sleep: async () => {}, withTimeout: (p) => p, FILLER: ['cobblestone'], SIDES: [[1,0],[-1,0],[0,1],[0,-1]], tier: () => 0,
    },
  };
  fs.writeFileSync(path.join(tmpDir, 'minecraft.json'), JSON.stringify({
    lives: 30, startedAt: Date.now() - 10000, lifeStartAt: Date.now() - 5000,
    spawns: [{ x: 0, y: 64, z: 0, dim: 'overworld' }],
    refuge: { x: 0, y: 64, z: 0 },
    reached: ['wood', 'stone_pickaxe', 'iron', 'iron_pickaxe', 'diamond', 'diamond_pickaxe', 'nether', 'fortress'],
    places: { overworld_portal: { x: 0, y: 64, z: 0, dim: 'overworld' } },
    foodFailAt: Date.now() - 10000,
    once: { food: 30 },
    escapeAt: Date.now() - 40000,
    escapeFailAt: Date.now() - 10000,
    records: { seeded: true },
  }));
  const makeWorld = require(path.join(REPO, 'worlds/minecraft/index.js'));
  const world = makeWorld({ dir: tmpDir, goal: 'test', log: (m) => console.log('[idx]', m), botName: 'TestBot' });
  await Promise.race([world.ready(), new Promise((_, rej) => setTimeout(() => rej(new Error('ready timeout')), 3000))]);

  const s1 = world.suggest();
  assert.notStrictEqual(s1.name, 'escape_ledge', 'escape_ledge must obey 90s backoff after escapeFailAt');
  assert.notStrictEqual(s1.name, 'use_portal', 'hurt with 0 food must not suggest use_portal');
  assert.strictEqual(s1.name, 'go_to_surface', 'hurt with 0 food underground should suggest go_to_surface before use_portal');

  const escTool = world.tools.find((t) => t.name === 'escape_ledge');
  await assert.rejects(() => escTool.run({}), /could not escape ledge/);
  // With deep roof (> 16 blocks overhead), 0 pickaxes, < 3 planks, suggest() yields go_to_surface even on deep gear steps
  fakeBody.pos = new Vec3(-135, -51, 594);
  const sDeep = world.suggest();
  assert.strictEqual(sDeep.name, 'go_to_surface', 'deep underground with 0 pickaxe/wood must yield go_to_surface first');
  fakeBody.ended = true;
  assert.strictEqual(tidyCalls, 0, 'escape_ledge tool must skip body.tidy()');
  const savedMem = JSON.parse(fs.readFileSync(path.join(tmpDir, 'minecraft.json'), 'utf8'));
  assert(savedMem.escapeFailAt > Date.now() - 5000, 'escapeFailAt should be updated on throw');

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('testIndex: PASS');
}

async function testSwarmFarmerRole() {
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  const tmpPre = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-swpre-'));
  const preSwarm = createSwarm({ rootDir: tmpPre, names: ['QwenVoyager', 'QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
  assert.strictEqual(preSwarm.hasRole('farmer'), true, 'hasRole("farmer") must reflect configured roles before updateBot');
  fs.rmSync(tmpPre, { recursive: true, force: true });

  const tmpSwarm = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-sw-'));
  const swarm = createSwarm({ rootDir: tmpSwarm, names: ['QwenVoyager', 'QwenVoyager2'], log: () => {} });
  assert(Array.isArray(swarm.shared.farmChests), 'swarm.shared.farmChests should initialize');
  assert.strictEqual(swarm.hasRole('farmer'), false, 'no farmer before updateBot');
  swarm.updateBot('QwenVoyager2', { role: 'farmer', pos: { x: 0, y: 72, z: 0 }, dim: 'overworld', connected: true });
  assert.strictEqual(swarm.hasRole('farmer'), true, 'hasRole("farmer") should return true once registered');

  const m1 = {}, m2 = {};
  swarm.bindSharedMem(m1); swarm.bindSharedMem(m2);
  m1.farmChests.push({ x: 3, y: 72, z: 4, dim: 'overworld', breadCount: 5 });
  assert.strictEqual(m2.farmChests.length, 1, 'farmChests must sync via shared memory binding');
  swarm.noteReputation('QwenVoyager2', swarm.REP_HIT, 'hit');
  assert.strictEqual(swarm.reputation('QwenVoyager2'), null, 'teammate hits must not change reputation');
  for (let i = 0; i < 3; i++) swarm.noteReputation('GriefSteve', swarm.REP_HIT, 'hit');
  assert.strictEqual(swarm.stanceOf('GriefSteve'), 'wary', 'three player hits must make the swarm wary');
  swarm.noteReputation('GriefSteve', swarm.REP_KILL, 'kill');
  assert.strictEqual(swarm.stanceOf('griefsteve'), 'hostile', 'a kill after hits must make the swarm hostile on sight');
  swarm.noteReputation('NiceAlex', swarm.REP_GIFT, 'gift');
  assert.strictEqual(swarm.reputation('NiceAlex').score, 6, 'a gift must raise reputation');
  assert.strictEqual(m1.reputations.griefsteve.score, swarm.reputation('GriefSteve').score, 'reputations must sync via shared memory');
  fs.rmSync(tmpSwarm, { recursive: true, force: true });
  console.log('testSwarmFarmerRole: PASS');
}

async function testPlayerReputationReflex() {
  const Body = loadBodyClass();
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-rep-'));
  const swarm = createSwarm({ rootDir: tmp, names: ['QwenVoyager', 'QwenVoyager2'], log: () => {} });
  const player = { id: 9, type: 'player', username: 'GriefSteve', name: 'GriefSteve', position: new Vec3(4, 72, 0), heldItem: { name: 'iron_sword' } };
  const bot = {
    username: 'QwenVoyager', health: 20, food: 20, oxygenLevel: 20,
    entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true, effects: [] },
    game: { dimension: 'overworld', difficulty: 'normal' },
    entities: { 9: player },
    inventory: { items: () => [{ name: 'iron_sword', count: 1 }], slots: {} },
    pathfinder: { setGoal() {}, stop() {} },
  };
  const body = new Body(bot, () => {}, { reputations: {} });
  body.swarm = swarm;
  body.armor = () => [];
  body.weapon = () => ({ name: 'iron_sword' });
  assert.strictEqual(body.hostiles(16).length, 0, 'neutral players must not count as hostiles');
  for (let i = 0; i < 3; i++) swarm.noteReputation('GriefSteve', swarm.REP_HIT, 'hit');
  assert.strictEqual(body.reputedPlayers(16, 'wary').length, 1, 'wary players within 16 must be seen');
  assert.strictEqual(body.hostiles(16).length, 0, 'wary players must not enter the mob hostile list');
  swarm.noteReputation('GriefSteve', swarm.REP_KILL, 'kill');
  assert.strictEqual(body.hostiles(16).length, 1, 'hostile players must count as hostiles');
  assert.strictEqual(body.assess([player]).fast, true, 'players must be assessed as fast threats');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('testPlayerReputationReflex: PASS');
}

async function testFarmerModule() {
  const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  const tmpSwarm = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-fm-'));
  let tNow = 2000000;
  const origNow = Date.now;
  Date.now = () => tNow;
  try {
    const swarm = createSwarm({ rootDir: tmpSwarm, names: ['QwenVoyager', 'QwenVoyager2'], log: () => {} });
    const mem = { spawns: [{ x: 0, y: 72, z: 0, dim: 'overworld' }], places: {}, ledger: [], farmChests: [] };
    swarm.bindSharedMem(mem);
    swarm.updateBot('QwenVoyager', { connected: true, dim: 'overworld', pos: { x: 2, y: 72, z: 0 }, food: 6, foodCount: 0, respawnedAt: tNow });

    // Build mock world blocks: plateau dirt/grass at y=71, ripe wheat at (1,72,0), young wheat at (1,72,1),
    // empty farmland at (2,71,0), shoreline water at y=52 (|dy|=20 <= 28) with dirt beside it, and a farm chest at (-2,72,0).
    const grid = new Map();
    const setBlk = (x, y, z, name, age = null) => grid.set(`${x},${y},${z}`, {
      name, position: new Vec3(x, y, z), boundingBox: /^(air|cave_air|wheat|water|short_grass)$/.test(name) ? 'empty' : 'block',
      getProperties: () => (age != null ? { age } : {}),
    });
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) setBlk(x, 71, z, 'grass_block');
    setBlk(1, 71, 0, 'farmland'); setBlk(1, 72, 0, 'wheat', 7);
    setBlk(1, 71, 1, 'farmland'); setBlk(1, 72, 1, 'wheat', 1);
    setBlk(2, 71, 0, 'farmland');
    setBlk(-2, 72, 0, 'chest');

    const chestStore = {};
    const inv = [
      { name: 'stone_hoe', count: 1, type: 10 },
      { name: 'wooden_sword', count: 1, type: 11 },
      { name: 'wheat_seeds', count: 96, type: 12 },
      { name: 'bone_meal', count: 4, type: 13 },
      { name: 'wheat', count: 6, type: 14 },
      { name: 'bread', count: 14, type: 15 },
      { name: 'water_bucket', count: 1, type: 16 },
      { name: 'dirt', count: 24, type: 17 },
    ];
    const ids = { bread: 15, stone_hoe: 10, wheat_seeds: 12, bone_meal: 13, wheat: 14, water_bucket: 16, dirt: 17 };
    const tossed = [];
    let openChestCalls = 0, lastLookAt = null;
    const bot = {
      username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
      entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true },
      registry: { itemsByName: Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, { id, name: k }])), blocksByName: {}, foodsByName: { bread: { foodPoints: 5 } } },
      inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
      pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} },
      entities: { 99: { username: 'QwenVoyager', position: new Vec3(2, 72, 0) } },
      lookAt: async (pt) => { lastLookAt = pt; },
      activateItem: () => {
        if (bot.heldItem?.name === 'water_bucket' && lastLookAt) {
          const f = lastLookAt.floored();
          setBlk(f.x, f.y, f.z, 'water');
          const it = inv.find((x) => x.name === 'water_bucket'); if (it) it.count--;
        }
      },
      toss: async (id, _m, q) => {
        const it = inv.find((x) => x.type === id);
        if (it) { it.count -= q; tossed.push({ name: it.name, q }); }
      },
      activateBlock: async (blk) => {
        const p = blk.position;
        if (bot.heldItem?.name === 'stone_hoe') setBlk(p.x, p.y, p.z, 'farmland');
        else if (bot.heldItem?.name === 'wheat_seeds') {
          setBlk(p.x, p.y + 1, p.z, 'wheat', 0);
          const it = inv.find((x) => x.name === 'wheat_seeds'); if (it) it.count--;
        } else if (bot.heldItem?.name === 'bone_meal') {
          setBlk(p.x, p.y, p.z, 'wheat', 7);
          const it = inv.find((x) => x.name === 'bone_meal'); if (it) it.count--;
        } else if (bot.heldItem?.name === 'water_bucket') {
          setBlk(p.x, p.y + 1, p.z, 'water');
          const it = inv.find((x) => x.name === 'water_bucket'); if (it) it.count--;
        }
      },
      openContainer: async (blk) => {
        openChestCalls++;
        if (openChestCalls >= 2) tNow += 150000;
        const k = blk.position.toString();
        chestStore[k] ||= [];
        return {
          containerItems: () => chestStore[k],
          deposit: async (type, _m, q) => {
            const it = inv.find((x) => x.type === type);
            if (!it || it.count < q) return;
            it.count -= q;
            const ex = chestStore[k].find((x) => x.type === type);
            if (ex) ex.count += q; else chestStore[k].push({ name: it.name, type, count: q });
          },
          close() {},
        };
      },
    };
    const getBlk = (p) => {
      const f = p.floored(), b = grid.get(`${f.x},${f.y},${f.z}`);
      if (b) return b;
      return { name: f.y <= 70 ? 'stone' : 'air', position: f, boundingBox: f.y <= 70 ? 'block' : 'empty', getProperties: () => ({}) };
    };
    const body = {
      bot, dim: 'overworld', ended: false,
      get pos() { return bot.entity.position; },
      check() {}, gate: async () => {},
      wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
      items: () => inv.filter((i) => i.count > 0),
      count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
      find: (n) => inv.find((i) => i.name === n && i.count > 0) || null,
      weapon: () => ({ name: 'wooden_sword' }),
      foodCount: () => body.count('bread'),
      hostiles: () => [], isDay: () => true,
      at: getBlk, solid: (p) => getBlk(p).boundingBox === 'block',
      isAir: (p) => /^(air|cave_air)$/.test(getBlk(p).name),
      isWater: (p) => getBlk(p).name === 'water', wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
      blocks: (names, dist) => [...grid.values()].filter((b) => names.includes(b.name) && b.position.distanceTo(body.pos) <= dist).map((b) => b.position.clone()),
      near: async (p) => { bot.entity.position = p.offset(0, 1, 0); },
      goto: async (g) => { if (g?.x != null) bot.entity.position = new Vec3(g.x, g.y, g.z); },
      dig: async (blk) => {
        if (blk.name === 'wheat' && Number(blk.getProperties?.().age) >= 7) {
          for (const [nm, q] of [['wheat', 1], ['wheat_seeds', 2]]) {
            const it = inv.find((x) => x.name === nm);
            if (it) it.count += q; else inv.push({ name: nm, count: q, type: ids[nm] });
          }
        }
        setBlk(blk.position.x, blk.position.y, blk.position.z, 'air');
      },
      equip: async (it) => { bot.heldItem = it; },
      collect: async () => {}, outOfWater: async () => {},
      placeAt: async (p, n) => setBlk(p.x, p.y, p.z, n),
      placeNear: async () => getBlk(new Vec3(-2, 72, 0)),
    };
    const sk = {
      obtain: async (item, n) => {
        if (item === 'bread') {
          const w = inv.find((i) => i.name === 'wheat');
          const b = inv.find((i) => i.name === 'bread');
          const add = Math.min(Math.floor((w?.count || 0) / 3), Math.max(0, n - (b?.count || 0)));
          if (w && add > 0) { w.count -= add * 3; b.count += add; }
        }
      },
      fillBucket: async () => {},
    };
    const estate = {
      center: () => new Vec3(0, 72, 0),
      unlit: () => [], lightSpawn: async () => {},
      spawnHoles: () => [], patchSpawn: async () => {},
      plantHome: async () => {}, getDown: async () => {},
      spawnTreeLogs: () => 200,
      spawnWheatCount: () => [...grid.values()].filter((b) => b.name === 'wheat').length,
    };
    mem.farmChests.push({ x: -2, y: 72, z: 0, dim: 'overworld', breadCount: 0 });

    const chats = [];
    const farmer = makeFarmer(body, sk, estate, null, () => {}, mem, () => {}, { swarm, botName: 'QwenVoyager2', say: (m) => { chats.push(m); return true; }, reportMs: 180000 });
    const summary = await farmer.tendEstate();
    assert(/tended estate/.test(summary), 'tendEstate should return summary: ' + summary);
    assert.strictEqual(getBlk(new Vec3(1, 72, 0)).name, 'wheat', 'ripe wheat must be harvested & replanted');
    assert.strictEqual(getBlk(new Vec3(2, 72, 0)).name, 'wheat', 'empty farmland must be replanted');
    assert([...grid.values()].some((b) => b.name === 'water' && b.position.y === 71), '9x9 plateau irrigation must pour water');
    assert(farmer.livePlotCount() >= 8, 'should till + plant across 9x9 plateau (got ' + farmer.livePlotCount() + ')');
    assert(tossed.some((t) => t.name === 'bread' && t.q >= 4), 'farmer must toss bread to hungry/freshly respawned teammate');
    assert((mem.farmChests[0].breadCount || 0) > 0, 'surplus bread must be deposited into shared farmChests');
    assert((mem.farmChests[0].stored?.bread || 0) > 0, 'farmChests must track stored chest snapshot');

    // Verify shoreline |dy|=20 beside ocean water & dirt-strip platform & dryland expansion + 3-minute progress report
    for (const [k, b] of [...grid.entries()]) if (b.name === 'water' || b.name === 'farmland' || b.name === 'wheat') grid.delete(k);
    for (let x = 14; x <= 19; x++) for (let z = -2; z <= 2; z++) for (let y = 53; y <= 55; y++) setBlk(x, y, z, 'air');
    setBlk(15, 52, 0, 'water'); setBlk(16, 52, 0, 'dirt'); setBlk(17, 52, 0, 'water'); setBlk(17, 52, 1, 'water'); setBlk(18, 52, 0, 'water');
    inv.find((i) => i.name === 'wheat_seeds').count = 16;
    bot.entity.position = new Vec3(15, 53, 0);
    tNow += 200000; openChestCalls = 2;
    await farmer.tendEstate();
    assert.strictEqual(getBlk(new Vec3(16, 52, 0)).name, 'farmland', 'shoreline |dy|=20 beside ocean water must be tilled');
    assert.strictEqual(getBlk(new Vec3(17, 52, 0)).name, 'farmland', 'dirt strip over edge water must be placed & tilled');
    assert(chats.length >= 1 && chats.every((m) => m.length <= 140) && /Farm \d+\/\d+.*\/hr.*chests\(/.test(chats[0]), 'must emit <=140-char progress update with /hr rates and chest storage: ' + chats[0]);

    grid.clear();
    for (let x = 20; x <= 23; x++) for (let z = 0; z <= 1; z++) setBlk(x, 71, z, 'grass_block');
    inv.find((i) => i.name === 'wheat_seeds').count = 12;
    bot.entity.position = new Vec3(20, 72, 0);
    tNow += 200000;
    await farmer.tendEstate();
    assert.strictEqual(getBlk(new Vec3(21, 71, 0)).name, 'farmland', 'dryland plateau fallback must till & plant immediately');
    assert.strictEqual(getBlk(new Vec3(21, 72, 0)).name, 'wheat', 'dryland plateau fallback must plant wheat immediately');

    // Verify clamped torch crafting (2 coal + 4 sticks -> <= 8 torches, never 'coal'), clearPackSpace, and walkOverland when far from spawn
    {
      const ops = [];
      let emptySlots = 0, walkedTo = null;
      const farInv = [
        { name: 'stone_hoe', count: 1 }, { name: 'wooden_sword', count: 1 },
        { name: 'coal', count: 2 }, { name: 'stick', count: 4 },
        { name: 'cobbled_deepslate', count: 64 }, { name: 'tuff', count: 64 },
      ];
      const farBot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(200, 72, 0), yaw: 0, onGround: true },
        registry: bot.registry,
        inventory: { items: () => farInv, slots: [], emptySlotCount: () => emptySlots },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} },
        entities: {},
        lookAt: async () => {},
      };
      const farBody = {
        bot: farBot, dim: 'overworld', ended: false,
        get pos() { return farBot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        underground: () => false,
        toss: async (it) => { const ix = farInv.indexOf(it); if (ix >= 0) { farInv.splice(ix, 1); emptySlots++; } },
        items: () => farInv, count: (n) => farInv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => farInv.find((i) => i.name === n) || null, weapon: () => farInv[1],
        foodCount: () => 0, hostiles: () => [], isDay: () => true,
        at: getBlk, solid: () => false, isAir: () => true, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: () => [], near: async () => {}, goto: async () => {}, dig: async () => {}, equip: async () => {},
        collect: async () => {}, outOfWater: async () => {}, placeAt: async () => {},
      };
      const farSk = {
        obtain: async (item, n) => {
          ops.push([item, n]);
          if (item === 'torch') farInv.push({ name: 'torch', count: n });
        },
        walkOverland: async (x, z) => { walkedTo = [x, z]; farBot.entity.position = new Vec3(x, 72, z); tNow += 145000; },
        surface: async () => {}, fillBucket: async () => {},
      };
      const farFarmer = makeFarmer(farBody, farSk, estate, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm, botName: 'QwenVoyager2' });
      await farFarmer.tendEstate();
      assert(walkedTo && walkedTo[0] === 0 && walkedTo[1] === 0, 'far farmer must walkOverland to estate.center() before farming');
      // Now run one quick loop at spawn with emptySlots === 0 and coal:2, stick:4 -> toss clutter + clamped <= 8 torches
      farBot.entity.position = new Vec3(0, 72, 0);
      await farFarmer.tendEstate();
      const torchReq = ops.find(([it]) => it === 'torch');
      assert(torchReq && torchReq[1] <= 8, 'torch craft must clamp to carried coal*4 (<= 8, got ' + JSON.stringify(ops) + ')');
      assert(!ops.some(([it]) => it === 'coal'), 'must never request mining coal');
      assert(emptySlots >= 2, 'must toss cave clutter to free pack space (emptySlots=' + emptySlots + ')');
    }

    // Runner grabFood & hasSpawnFood
    setBlk(-2, 72, 0, 'chest');
    const rInv = [];
    const rBot = {
      username: 'QwenVoyager', health: 20, food: 20,
      entity: { position: new Vec3(0, 72, 0), yaw: 0 },
      entities: {},
      registry: bot.registry,
      openContainer: async (blk) => {
        const k = blk.position.toString();
        return {
          containerItems: () => chestStore[k] || [],
          withdraw: async (type, _m, q) => {
            const cIt = (chestStore[k] || []).find((x) => x.type === type);
            if (!cIt || cIt.count < q) return;
            cIt.count -= q;
            const rEx = rInv.find((x) => x.name === cIt.name);
            if (rEx) rEx.count += q; else rInv.push({ name: cIt.name, type, count: q });
          },
          close() {},
        };
      },
    };
    const rBody = {
      bot: rBot, dim: 'overworld', ended: false,
      get pos() { return rBot.entity.position; },
      check() {}, gate: async () => {}, wait: async () => {},
      foodCount: () => rInv.reduce((a, i) => a + i.count, 0),
      at: getBlk, solid: (p) => getBlk(p).boundingBox === 'block',
      near: async (p) => { rBot.entity.position = p.offset(0, 1, 0); },
      collect: async () => {},
    };
    const rFarmer = makeFarmer(rBody, sk, estate, null, () => {}, mem, () => {}, { swarm, botName: 'QwenVoyager' });
    assert.strictEqual(rFarmer.hasSpawnFood(), true, 'runner at spawn sees stocked farmChest');
    const grabMsg = await rFarmer.grabFood();
    assert(/took \d+ bread/.test(grabMsg) && rBody.foodCount() > 0, 'grabFood should withdraw bread: ' + grabMsg);
    // Rod bank: rods go into a farm chest, count across lives, and come out again.
    {
      const bInv = [{ name: 'blaze_rod', type: 777, count: 7 }], cts = {}; let shut = false;
      const bBot = { ...rBot, inventory: { items: () => bInv.filter((i) => i.count > 0) }, openContainer: async (blk) => {
        if (shut) throw new Error('would not open');
        const l = (cts[blk.position.toString()] ||= []), mv = (from, to) => async (type, _m, q) => { const i = from.find((x) => x.type === type && x.count > 0); if (!i || i.count < q) throw new Error('not there'); i.count -= q; const e = to.find((x) => x.type === type); if (e) e.count += q; else to.push({ name: i.name, type, count: q }); };
        return { containerItems: () => l.filter((x) => x.count > 0), withdraw: mv(l, bInv), deposit: mv(bInv, l), close() {} };
      } };
      const n = () => bInv.filter((i) => i.name === 'blaze_rod').reduce((a, i) => a + i.count, 0), bMem = { ...mem, rodBank: null };
      bBot.entity = { position: estate.center().offset(0, 1, 0), yaw: 0 };
      const bBody = { ...rBody, bot: bBot, dim: 'overworld', ended: false, pos: bBot.entity.position, count: (x) => bInv.filter((i) => i.name === x).reduce((a, i) => a + i.count, 0) };
      const bf = makeFarmer(bBody, sk, estate, null, () => {}, bMem, () => {}, { swarm, botName: 'QwenVoyager' });
      await bf.bankRods();
      assert(n() === 0 && bMem.rodBank?.n === 7, 'rods banked: ' + n() + ' ' + JSON.stringify(bMem.rodBank));
      bInv.push({ name: 'blaze_rod', type: 777, count: 2 });
      await bf.bankRods();
      assert(n() === 0 && bMem.rodBank?.n === 9, 'a second lot adds up: ' + JSON.stringify(bMem.rodBank));
      shut = true; await assert.rejects(() => bf.bankRods({ take: true })); shut = false;
      assert(bMem.rodBank?.n === 9, 'a chest that would not open keeps the count: ' + JSON.stringify(bMem.rodBank));
      await bf.bankRods({ take: true });
      assert(n() === 9 && !bMem.rodBank, 'rods taken out: ' + n() + ' ' + JSON.stringify(bMem.rodBank));
      bInv.push({ name: 'ender_pearl', type: 778, count: 5 });
      await bf.bankRods();
      assert(n() === 0 && bMem.rodBank?.n === 9 && bMem.pearlBank?.n === 5 && !bInv.some((i) => i.name === 'ender_pearl' && i.count), 'rods and pearls banked: ' + JSON.stringify([bMem.rodBank, bMem.pearlBank]));
      await bf.bankRods({ take: true });
      assert(n() === 9 && !bMem.rodBank && !bMem.pearlBank && bInv.some((i) => i.name === 'ender_pearl' && i.count === 5), 'both taken out');
      bInv.push({ name: 'ender_eye', type: 779, count: 12 });
      await bf.bankRods();
      assert(bMem.eyeBank?.n === 12 && !bBody.count('ender_eye') && bMem.eyesOut === undefined, 'eyes banked: ' + JSON.stringify(bMem.eyeBank));
      await bf.bankRods({ take: true });
      assert(bBody.count('ender_eye') === 12 && !bMem.eyeBank && bMem.eyesOut === bMem.lives, 'eyes taken out for the End');
      for (const k of Object.keys(cts)) { let q = 900; while (cts[k].filter((x) => x.count > 0).length < 27) cts[k].push({ name: 'stone_sword', type: q++, count: 1 }); }
      await bf.bankRods();
      assert(bMem.eyeBank?.n === 12 && bInv.some((i) => i.name === 'stone_sword' && i.count), 'a full chest gives up a junk tool for the eyes: ' + JSON.stringify(bMem.eyeBank));
    }
    { // where the eyes of ender point: the two throws of 28 Dec, exact lines, one line, a throw straight up
      const { strongholdFrom } = require('../worlds/minecraft/stronghold'), T0 = { x: 267, z: 2019 }, line = (x, z) => { const d = Math.hypot(T0.x - x, T0.z - z); return { x, z, dx: (T0.x - x) / d, dz: (T0.z - z) / d }; };
      const live = strongholdFrom([{ x: -84, z: 206, dx: 0.19, dz: 0.98 }, { x: -156, z: 233, dx: 0.23, dz: 0.97 }]);
      assert(Math.abs(live.x - 268) < 3 && Math.abs(live.z - 2019) < 3 && live.err > 100, 'the live throws: ' + JSON.stringify(live));
      const near = strongholdFrom([line(-84, 206), line(-60, 1620)]); // come at from the side
      assert(near.x === 267 && near.z === 2019 && near.err < 40, 'a throw from closer sharpens it: ' + JSON.stringify(near));
      assert(strongholdFrom([]) === null && strongholdFrom([line(0, 0)]) === null && strongholdFrom([line(0, 0), { x: 5, z: 6, flat: true }]).x === 5, 'one line is not enough, straight up is here');
    }
    // Supply run: the gear goes on the runner's shelf, no farmer fetches from it, the runner takes one of each.
    {
      const G = ['diamond_pickaxe', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'shield', 'diamond_sword'], shelf = swarm.shared.farmChests.find((e) => getBlk(new Vec3(e.x, e.y, e.z))?.name === 'chest'), was = { kind: shelf.kind, items: shelf.items, free: shelf.free };
      Object.assign(shelf, { kind: 'kit', items: {}, free: 27 }); const store = [];
      const mk = (name, inv, role) => {
        const slots = {}, b = { ...rBot, username: name, inventory: { slots, emptySlotCount: () => 20, items: () => inv.filter((i) => i.count > 0) }, entity: { position: estate.center().offset(0, 1, 0), yaw: 0 }, unequip: async () => {}, openContainer: async () => {
          const mv = (from, to) => async (type, _m, q) => { const i = from.find((x) => x.type === type && x.count > 0); if (!i) throw new Error('not there'); i.count -= q; to.push({ name: i.name, type, count: q }); };
          return { inventoryStart: 27, containerItems: () => store.filter((x) => x.count > 0), withdraw: mv(store, inv), deposit: mv(inv, store), close() {} };
        } };
        const bd = { ...rBody, bot: b, dim: 'overworld', pos: b.entity.position, count: (x) => inv.filter((i) => i.name === x).reduce((a, i) => a + i.count, 0), items: () => inv.filter((i) => i.count > 0), wearBest: async () => {}, near: async () => {}, isDay: () => true };
        return makeFarmer(bd, sk, estate, { toDiamonds: async () => 'none' }, () => {}, { ...mem, lives: 5, supply: null, farmChests: swarm.shared.farmChests }, () => {}, { swarm, botName: name, role });
      };
      const fInv = G.map((name, k) => ({ name, type: 900 + k, count: 1 })), ff = mk('QwenVoyager3', fInv, 'farmer');
      const msg = await ff.supplyRun(); assert(/runner's shelf/.test(msg) && store.length === 6 && ff.kitsReady() === 1, 'gear on the shelf: ' + msg + ' ' + JSON.stringify(shelf.items));
      await assert.rejects(() => ff.fetchFromStorage(estate.center(), [[/^shield$/, 1]]), 'a farmer finds no shield to fetch');
      const rInv2 = [], rr = mk('QwenVoyager', rInv2, 'runner'), got = await rr.takeGear();
      assert(got.length === 6 && rInv2.length === 6 && rr.kitsReady() === 0, 'the runner takes the kit: ' + got.join(' '));
      Object.assign(shelf, was);
    }
    await testFarmerPitAndWood(makeFarmer, swarm);
  } finally {
    Date.now = origNow;
    fs.rmSync(tmpSwarm, { recursive: true, force: true });
  }
  console.log('testFarmerModule: PASS');
}

async function testFarmerPitAndWood(makeFarmer, swarm) {
  let pitClimbed = false, obtainCalls = [], dugPositions = [], chestPlaced = false;
  const getPitBlk = (p) => ({ name: 'air', position: p.floored(), boundingBox: 'empty', getProperties: () => ({}) });
  const pitBody = {
    bot: {
      username: 'QwenVoyager2', health: 20, food: 20, entities: {},
      entity: { position: new Vec3(-74, 51, 204), yaw: 0, onGround: true },
      registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
      inventory: { items: () => [], slots: [], emptySlotCount: () => 20 },
      pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} },
      lookAt: async () => {},
    },
    dim: 'overworld', ended: false,
    get pos() { return pitBody.bot.entity.position; },
    check() {}, gate: async () => {}, wait: async () => {}, underground: () => false,
    items: () => [], count: () => 0, find: () => null, weapon: () => null, foodCount: () => 0,
    hostiles: () => [], isDay: () => true, at: getPitBlk, solid: () => false, isAir: () => true,
    isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
    blocks: () => [], near: async () => {}, goto: async () => {}, dig: async () => {}, equip: async () => {},
    collect: async () => {}, outOfWater: async () => {},
  };
  const pitSk = {
    obtain: async (item) => { obtainCalls.push(item); },
    climbToward: async () => { pitClimbed = true; },
    escapeLedge: async () => {}, walkOverland: async () => {},
  };
  const pitEstate = { center: () => new Vec3(-65, 72, 200), unlit: () => [], spawnHoles: () => [], plantHome: async () => {}, getDown: async () => {}, spawnTreeLogs: () => 50, spawnWheatCount: () => 0 };
  const pitFarmer = makeFarmer(pitBody, pitSk, pitEstate, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm, botName: 'QwenVoyager2' });
  const pitRes = await pitFarmer.tendEstate();
  assert(pitClimbed, 'farmer in open-sky spawn pit (y=51 vs 72) must try climbToward');
  assert(/returning to spawn estate/.test(pitRes), 'farmer stuck at y=51 must return early instead of looping: ' + pitRes);
  assert(!obtainCalls.includes('wooden_hoe') && !obtainCalls.includes('wooden_sword'), 'must never request wooden tools when holding 0 wood');

  let hillSurfaced = false;
  const hillBody = {
    ...pitBody,
    bot: { ...pitBody.bot, entity: { position: new Vec3(-67, 63, 320), yaw: 0, onGround: true }, inventory: pitBody.bot.inventory },
    get pos() { return hillBody.bot.entity.position; },
    underground: () => true, roof: () => 86,
  };
  const hillSk = { ...pitSk, surface: async () => { hillSurfaced = true; } };
  const hillFarmer = makeFarmer(hillBody, hillSk, pitEstate, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm, botName: 'QwenVoyager4' });
  const hillRes = await hillFarmer.tendEstate();
  assert.strictEqual(hillSurfaced, false, 'farmer under a hillside at y=63 must not call surface()');
  assert(!/still underground/.test(String(hillRes)), 'farmer at estate height must not 0s-return still underground: ' + hillRes);

  // Test local multi-log trunk harvesting & early farm chest placement (keep.bread = 4)
  let t2 = 3000000;
  const origNow2 = Date.now;
  Date.now = () => t2;
  try {
    const trunkGrid = new Map();
    const setT = (x, y, z, name) => trunkGrid.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: name === 'air' ? 'empty' : 'block', getProperties: () => ({}) });
    setT(4, 71, 0, 'dirt');
    for (let y = 72; y <= 76; y++) setT(4, y, 0, 'oak_log');
    const woodInv = [{ name: 'bread', count: 7, type: 15 }, { name: 'chest', count: 1, type: 20 }];
    const woodChest = [];
    const woodBot = {
      username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
      entity: { position: new Vec3(2, 72, 0), yaw: 0, onGround: true },
      registry: { itemsByName: { bread: { id: 15 }, chest: { id: 20 } }, blocksByName: {}, foodsByName: {} },
      inventory: { items: () => woodInv, slots: [], emptySlotCount: () => 20 },
      pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {}, lookAt: async () => {},
      openContainer: async () => ({ containerItems: () => woodChest, deposit: async (t, _m, q) => { const it = woodInv.find((x) => x.type === t); if (it) { it.count -= q; const ex = woodChest.find((x) => x.type === t); if (ex) ex.count += q; else woodChest.push({ name: it.name, type: t, count: q }); } }, close() {} }),
    };
    const atW = (p) => { const f = p.floored(); return trunkGrid.get(`${f.x},${f.y},${f.z}`) || { name: f.y <= 71 ? 'stone' : 'air', position: f, boundingBox: f.y <= 71 ? 'block' : 'empty', getProperties: () => ({}) }; };
    const woodBody = {
      bot: woodBot, dim: 'overworld', ended: false,
      get pos() { return woodBot.entity.position; },
      check() {}, gate: async () => {}, wait: async (ms) => { t2 += ms >= 4000 ? 150000 : ms; }, underground: () => false,
      items: () => woodInv.filter((i) => i.count > 0), count: (n) => woodInv.filter((i) => n === 'log' ? /_log$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
      find: (n) => woodInv.find((i) => (n === 'log' ? /_log$/.test(i.name) : i.name === n) && i.count > 0) || null,
      weapon: () => ({ name: 'wooden_sword' }), foodCount: () => woodBody.count('bread'),
      hostiles: () => [], isDay: () => true, at: atW, solid: (p) => atW(p).boundingBox === 'block', isAir: (p) => atW(p).name === 'air',
      isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
      blocks: (names) => [...trunkGrid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
      near: async (p) => { woodBot.entity.position = p.offset(0, 1, 0); }, goto: async () => {},
      dig: async (blk) => { dugPositions.push(blk.position.toString()); setT(blk.position.x, blk.position.y, blk.position.z, 'air'); const lg = woodInv.find((x) => x.name === 'oak_log'); if (lg) lg.count++; else woodInv.push({ name: 'oak_log', count: 1, type: 18 }); },
      equip: async () => {}, collect: async () => {}, outOfWater: async () => {},
      placeNear: async () => { chestPlaced = true; setT(1, 72, 0, 'chest'); return atW(new Vec3(1, 72, 0)); },
    };
    const woodMem = { ledger: [], farmChests: [], places: {} };
    swarm.shared.farmChests.length = 0;
    swarm.bindSharedMem(woodMem);
    const wf = makeFarmer(woodBody, { obtain: async () => {}, fillBucket: async () => {} }, { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], plantHome: async () => {}, getDown: async () => {}, spawnTreeLogs: () => 20, spawnWheatCount: () => 0 }, null, () => {}, woodMem, () => {}, { swarm, botName: 'QwenVoyager2' });
    await wf.tendEstate();
    assert(dugPositions.length >= 3, 'gatherLocalWood must chop multiple logs of a tree trunk (got ' + dugPositions.length + ')');
    assert(chestPlaced && woodMem.farmChests.length === 1 && woodMem.farmChests[0].breadCount >= 5 && woodBody.count('bread') <= 2, 'must place spawn chest early and keep bread reserve at 2');
  } finally {
    Date.now = origNow2;
  }
}

async function testBodyAirResyncBlaze() {
  const Body = loadBodyClass();
  // 1. resync() never calls bot.quit() in the_nether or near hostiles; only quits in safe overworld
  {
    let quits = 0;
    const bt = { game: { dimension: 'the_nether' }, entity: { position: new Vec3(0, 60, 0), effects: [] }, health: 18, inventory: { items: () => [], slots: [] }, pathfinder: { setGoal() {}, stop() {} }, entities: {}, quit: () => { quits++; } };
    const bd = new Body(bt, () => {}, {});
    for (let i = 0; i < 3; i++) assert.throws(() => bd.resync('x'), /out of sync/);
    assert.strictEqual(quits, 0, 'resync in the_nether must not quit');
    bt.game.dimension = 'overworld'; bd.hostiles = () => [{ name: 'zombie' }];
    for (let i = 0; i < 3; i++) assert.throws(() => bd.resync('x'), /out of sync/);
    assert.strictEqual(quits, 0, 'resync near hostiles must not quit');
    bd.hostiles = () => [];
    for (let i = 0; i < 3; i++) assert.throws(() => bd.resync('x'), /out of sync/);
    assert.strictEqual(quits, 1, 'resync in safe overworld should quit after 3 desyncs');
  }
  // 2. Underwater roof air rescue never repeats failed dirt dig forever and falls through to nearby open water
  {
    let digTries = 0, lookedOpen = false;
    const bt = {
      entity: { position: new Vec3(0, 52, 0), yaw: 0, onGround: true, effects: [] },
      game: { dimension: 'overworld' }, health: 15, oxygenLevel: 12,
      registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
      inventory: { items: () => [], slots: [] }, pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => null }, entities: {},
      look: async () => {}, lookAt: async (pt) => { if (Math.hypot(pt.x - 2, pt.z - 0) < 1) { lookedOpen = true; bt.entity.position = new Vec3(2, 54, 0); } },
      dig: async () => { digTries++; }, equip: async () => {}, setControlState(k, on) { if (k === 'forward' && on) { lookedOpen = true; bt.entity.position = new Vec3(2, 54, 0); } }, clearControlStates() {},
      blockAt: (p) => bd.at(p), food: 18,
    };
    const bd = new Body(bt, () => {}, {});
    bd.isWater = (p) => { const f = p.floored(); return (f.x === 0 && f.z === 0 && (f.y === 52 || f.y === 53)) || (f.x === 2 && f.z === 0 && f.y === 53); };
    bd.isAir = (p) => p.floored().x === 2 && p.floored().y === 54 && p.floored().z === 0;
    bd.isLava = () => false; bd.wetNear = () => false; bd.lavaNear = () => false;
    bd.at = (p) => { const f = p.floored(); if (f.x === 0 && f.z === 0 && f.y === 54) return { name: 'dirt', type: 9, boundingBox: 'block', position: f }; if (bd.isWater(f)) return { name: 'water', type: 8, boundingBox: 'empty', position: f }; return { name: 'air', type: 0, boundingBox: 'empty', position: f }; };
    bd.solid = (p) => bd.at(p).boundingBox === 'block';
    await bd.reflex();
    assert(lookedOpen && digTries === 0, 'air rescue must swim to nearby open water r<=3 without wasting time digging dirt');
  }
  // 3. Blaze swarm reflex does not commit (flee: 0) against >=3 blazes at low HP
  {
    let fightOpts = null, fleed = false;
    const bt = {
      entity: { position: new Vec3(0, 60, 0), yaw: 0, onGround: true, effects: [] },
      game: { dimension: 'the_nether' }, health: 8, food: 18,
      registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
      inventory: { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'shield', count: 1 }], slots: { 45: { name: 'shield' } } },
      pathfinder: { setGoal() {}, stop() {} }, entities: {},
      blockAt: (p) => ({ name: 'air', boundingBox: 'empty', position: p.floored() }),
      setControlState() {}, clearControlStates() {},
    };
    const bd = new Body(bt, () => {}, {});
    for (let i = 1; i <= 4; i++) bt.entities[i] = { id: i, name: 'blaze', position: new Vec3(2.2, 60, i * 0.2), type: 'hostile' };
    bd.isWater = () => false; bd.isLava = () => false; bd.solid = () => false; bd.at = (p) => ({ name: 'air', boundingBox: 'empty', position: p.floored() });
    bd.wallIn = async () => false; bd.rawBlastWall = async () => false;
    bd.flee = async () => { fleed = true; };
    bd.fight = async (_m, opts) => { fightOpts = opts; return false; };
    await bd.reflex();
    assert(fleed || (fightOpts && !fightOpts.commit && fightOpts.flee >= 6), 'blaze swarm at low HP must flee or avoid commit:true');
  }
  // 4. Low-HP blaze bridge cover eats carried food in cover and honors coverOkUntil / !sees(m) below 12 HP instead of aborting escape digs (life #738, 11 rods)
  {
    const realNow = Date.now, realSetTimeout = global.setTimeout;
    let fakeNow = 1000000, digStopped = 0;
    Date.now = () => fakeNow;
    global.setTimeout = (fn, ms, ...args) => { fakeNow += ms; return realSetTimeout(fn, 0, ...args); };
    try {
      const inv = [{ name: 'diamond_sword', count: 1, type: 1 }, { name: 'bread', count: 16, type: 2 }, { name: 'cobblestone', count: 64, type: 3 }];
      const walls = new Set();
      const bt = {
        entity: { position: new Vec3(0.5, 59, 0.5), yaw: 0, onGround: true, effects: [] },
        game: { dimension: 'the_nether', difficulty: 'hard' }, health: 6, food: 16, heldItem: inv[0],
        registry: { blocksByName: {}, itemsByName: {}, foodsByName: { bread: { foodPoints: 5 } } },
        inventory: { items: () => inv.filter((i) => i.count > 0), slots: { 45: { name: 'shield' } } },
        pathfinder: { setGoal() {}, stop() {} }, entities: {},
        equip: async (it) => { bt.heldItem = it; },
        activateItem: () => { const br = inv.find((i) => i.name === 'bread'); if (br && bt.heldItem?.name === 'bread') { br.count--; bt.food = Math.min(20, bt.food + 5); } },
        deactivateItem: () => {},
        stopDigging: () => { digStopped++; bt.targetDigBlock = null; },
        blockAt: (p) => bd.at(p),
        setControlState() {}, clearControlStates() {},
      };
      const logs = [];
      const bd = new Body(bt, (m) => logs.push(m), {});
      for (let i = 1; i <= 4; i++) bt.entities[i] = { id: i, name: 'blaze', position: new Vec3(3.5, 59, 0.5 + (i - 2) * 0.2), type: 'hostile', height: 1.8, width: 0.6 };
      bd.isWater = () => false; bd.isLava = () => false;
      bd.at = (p) => { const f = p.floored(), k = `${f.x},${f.y},${f.z}`, solid = f.y === 58 || walls.has(k); return { name: solid ? 'cobblestone' : 'air', boundingBox: solid ? 'block' : 'empty', position: f }; };
      bd.solid = (p) => bd.at(p).boundingBox === 'block';
      bd.wallIn = async () => { for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { walls.add(`${dx},59,${dz}`); walls.add(`${dx},60,${dz}`); } return false; /* 4 walls up, open overhead on bridge */ };
      bd.hurtAt = fakeNow - 400;
      await bd.reflex();
      assert.strictEqual(bt.food, 20, `bridge cover at hp=6 food=16 must eat carried bread instead of starving without regen (got food=${bt.food})`);
      assert(bd.coverOkUntil > fakeNow, 'unhurt spell in bridge cover must set coverOkUntil');
      fakeNow += 3000;
      bt.health = 8;
      bt.targetDigBlock = { name: 'cobblestone' };
      digStopped = 0; logs.length = 0;
      await bd.reflex();
      assert.strictEqual(digStopped, 0, `reflex after unhurt cover behind walls must not abort escape dig at hp=8 (<12); logs=${logs.join(' | ')}`);
      assert(!logs.some((l) => /taking cover|healing/.test(l)), `reflex must honor coverOkUntil below 12 HP instead of looping cover/healing; logs=${logs.join(' | ')}`);
      /* Even after coverOkUntil expires, an unseen blaze behind a solid wall (!sees(m), !hurt) at hp < 12 must not trigger taking cover */
      fakeNow = bd.coverOkUntil + 1000;
      bt.health = 10;
      bt.targetDigBlock = { name: 'cobblestone' };
      await bd.reflex();
      assert.strictEqual(digStopped, 0, `unseen blaze behind solid wall at hp=10 (<12) must not trigger taking cover or abort dig; logs=${logs.join(' | ')}`);
    } finally {
      global.setTimeout = realSetTimeout;
      Date.now = realNow;
    }
  }
  console.log('testBodyAirResyncBlaze: PASS');
}

async function testFarmerRouting() {
  const bodyPath = require.resolve(path.join(REPO, 'worlds/minecraft/body.js'));
  const idxPath = require.resolve(path.join(REPO, 'worlds/minecraft/index.js'));
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-rt-sw-'));
  const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager', 'QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
  swarm.shared.spawns = [{ x: 0, y: 72, z: 0, dim: 'overworld' }];

  const makeMockWorldFor = async (botName, role, foodCountVal, extraMem = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `qwenv-rt-${botName}-`));
    const fakeInv = [{ name: 'stone_sword', count: 1 }];
    const listeners = {};
    const fakeBot = {
      username: botName, health: 20, food: 20,
      entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true, effects: [] },
      registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
      inventory: { items: () => fakeInv, slots: {}, emptySlotCount: () => 20 },
      entities: {}, pathfinder: { isMoving: () => false, setGoal() {}, stop() {} },
      chat() {}, quit() {}, on(ev, fn) { (listeners[ev] ||= []).push(fn); }, once() {}, tod: () => 2000,
    };
    const fakeBody = {
      bot: fakeBot, ended: false, fighting: false, noPathCount: 0,
      pos: new Vec3(0, 72, 0), dim: 'overworld', events: [],
      begin() {}, check() {}, gate: async () => {}, wait: async () => {}, spawnGround: () => ({ x: 0, y: 72, z: 0, dim: 'overworld' }),
      count: () => 0, items: () => fakeInv, find: () => null, best: () => fakeInv[0], weapon: () => fakeInv[0], armor: () => [],
      foods: () => [], foodCount: () => foodCountVal,
      hostiles: () => [], isDay: () => true, roof: () => null, underground: () => false,
      blocks: () => [], at: () => ({ name: 'air', boundingBox: 'empty', position: new Vec3(0, 72, 0) }),
      isAir: () => true, solid: () => false, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
      isProtected: () => false, toolFor: () => null, sealed: () => false,
      outOfWater: async () => {}, tidy: async () => {}, packUp: async () => {},
    };
    require.cache[bodyPath] = {
      id: bodyPath, filename: bodyPath, loaded: true,
      exports: {
        connect: async () => fakeBody,
        goals: { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalNearXZ: class { constructor(x, z, r) { Object.assign(this, { x, z, r }); } }, GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalFollow: class {} },
        Vec3, sleep: async () => {}, withTimeout: (p) => p, FILLER: ['cobblestone', 'dirt'], SIDES: [[1,0],[-1,0],[0,1],[0,-1]], tier: () => 0,
      },
    };
    fs.writeFileSync(path.join(dir, 'minecraft.json'), JSON.stringify({
      lives: 5, startedAt: Date.now(), lifeStartAt: Date.now(),
      spawns: [{ x: 0, y: 72, z: 0, dim: 'overworld' }],
      refuge: { x: 2, y: 72, z: 2 }, refugeBuildAt: Date.now(), reached: [], records: { seeded: true }, ...extraMem,
    }));
    delete require.cache[idxPath];
    const makeWorld = require(idxPath);
    const w = makeWorld({ dir, goal: 'test', log: () => {}, botName, role, swarm });
    await w.ready();
    return { w, dir, fakeBody, fakeBot, fakeInv, listeners };
  };

  const f = await makeMockWorldFor('QwenVoyager2', 'farmer', 6);
  let farmerEpisodeFired = false;
  f.w.onEpisodeEnd(() => { farmerEpisodeFired = true; });
  for (const fn of (f.listeners.death || [])) fn();
  assert.strictEqual(farmerEpisodeFired, false, 'farmer death must NOT trigger speedrun episodeHandler reflection');
  assert(/200 wheat plots|farmer/i.test(f.w.goal), 'farmer goal should reflect farmer role');
  assert.strictEqual(f.w.suggest().name, 'tend_estate', 'farmer must route exclusively to tend_estate');
  assert.strictEqual(swarm.hasRole('farmer'), true, 'swarm must know farmer role after ready()');
  f.fakeBody.isDay = () => false; f.fakeBody.weapon = () => null;
  f.fakeBody.hostiles = () => [{ name: 'zombie', position: new Vec3(6, 72, 0) }];
  // Farmers keep working through the night (hiding was idling); an unarmed farmer with hostiles near still tends.
  assert.notStrictEqual(f.w.suggest().name, 'shelter', 'unarmed farmer at night must keep working, not hide');
  f.fakeBody.isDay = () => true; f.fakeBody.weapon = () => f.fakeInv[0]; f.fakeBody.hostiles = () => [];
  f.fakeBody.underground = () => true; f.fakeBody.roof = () => 85;
  assert.strictEqual(f.w.suggest().name, 'tend_estate', 'farmer under skybridge at surface height must NOT route to go_to_surface');
  f.fakeBody.pos = new Vec3(0, 65, 0); f.fakeBody.roof = () => 78;
  assert.strictEqual(f.w.suggest().name, 'tend_estate', 'farmer under a hillside overhang at y 65 must tend, not dig stairs');
  f.fakeBody.pos = new Vec3(0, 50, 0); f.fakeBody.roof = () => 60;
  assert.strictEqual(f.w.suggest().name, 'go_to_surface', 'deep underground farmer must route to go_to_surface');
  f.fakeBody.pos = new Vec3(0, 72, 0);
  f.fakeBody.underground = () => false; f.fakeBody.roof = () => null; f.fakeBody.dim = 'the_nether';
  assert.strictEqual(f.w.suggest().name, 'use_portal', 'nether farmer must route to use_portal');
  f.fakeBody.dim = 'overworld';
  let farmerGoFar = null, farmerGoZero = null, farmerGoDeep = null, farmerObtainIron = null, farmerOwPortal = null, farmerNetherPortal = null;
  f.fakeBody.pos = new Vec3(-80, 72, 190);
  const origSpawnGround = f.fakeBody.spawnGround;
  f.fakeBody.spawnGround = () => ({ x: -80, y: 72, z: 190, dim: 'overworld' });
  try { await f.w.tools.find((t) => t.name === 'go_to').run({ x: -70, y: 72, z: 398 }); } catch (e) { farmerGoFar = e; }
  try { await f.w.tools.find((t) => t.name === 'go_to').run({ x: 0, y: 72, z: 190 }); } catch (e) { farmerGoZero = e; }
  try { await f.w.tools.find((t) => t.name === 'go_to').run({ x: -76, y: -57, z: 196 }); } catch (e) { farmerGoDeep = e; }
  f.fakeBody.pos = new Vec3(0, 72, 0);
  f.fakeBody.spawnGround = origSpawnGround;
  try { await f.w.tools.find((t) => t.name === 'obtain').run({ item: 'iron_pickaxe', count: 1 }); } catch (e) { farmerObtainIron = e; }
  try { await f.w.tools.find((t) => t.name === 'use_portal').run({}); } catch (e) { farmerOwPortal = e; }
  f.fakeBody.dim = 'the_nether';
  try { await f.w.tools.find((t) => t.name === 'use_portal').run({}); } catch (e) { farmerNetherPortal = e; }
  f.fakeBody.dim = 'overworld';
  assert(farmerGoFar && /stays at the estate/.test(farmerGoFar.message), 'farmer must refuse go_to far from the estate: ' + farmerGoFar?.message);
  assert(farmerGoZero && /stays at the estate/.test(farmerGoZero.message), 'farmer must refuse go_to with x:0 far from estate: ' + farmerGoZero?.message);
  assert(farmerGoDeep && /stays at the estate/.test(farmerGoDeep.message), 'farmer must refuse go_to deep y=-57 even with nearby XZ: ' + farmerGoDeep?.message);
  assert(farmerObtainIron && /stays at the estate/.test(farmerObtainIron.message), 'farmer must refuse obtain iron_pickaxe: ' + farmerObtainIron?.message);
  assert(farmerOwPortal && /stays at the estate/.test(farmerOwPortal.message), 'farmer must refuse use_portal in overworld: ' + farmerOwPortal?.message);
  assert(!farmerNetherPortal || !/stays at the estate/.test(farmerNetherPortal.message), 'farmer must allow use_portal in the_nether: ' + farmerNetherPortal?.message);
  assert(!f.w.tools.find((t) => t.name === 'speedrun'), 'farmer tools must hide speedrun from the model');
  assert(!f.w.tools.find((t) => t.name === 'go_to_depth'), 'farmer tools must hide go_to_depth from the model');
  assert(!f.w.tools.find((t) => t.name === 'hunt'), 'farmer tools must hide hunt from the model');
  assert(/build_hub\|hunt\)/.test(fs.readFileSync(path.join(REPO, 'worlds/minecraft/index.js'), 'utf8')), 'farmer run() guard must also reject hunt');
  f.fakeBody.isDay = () => false; f.fakeBody.weapon = () => null; f.fakeBody.hostiles = () => [];
  f.fakeBody.underground = () => false; f.fakeBody.roof = () => null; f.fakeBody.pos = new Vec3(0, 72, 0);
  const idleQuiet = f.w.idleStep();
  assert(!idleQuiet || (idleQuiet.name !== 'shelter' && idleQuiet.name !== 'use_refuge'), 'night idle with no hostiles must not shelter: ' + JSON.stringify(idleQuiet));
  f.fakeBody.hostiles = () => [{ name: 'zombie', position: new Vec3(6, 72, 0) }];
  const idleDanger = f.w.idleStep();
  assert(idleDanger && (idleDanger.name === 'shelter' || idleDanger.name === 'use_refuge'), 'night idle with hostiles must shelter: ' + JSON.stringify(idleDanger));
  f.fakeBody.isDay = () => true; f.fakeBody.weapon = () => f.fakeInv[0]; f.fakeBody.hostiles = () => [];

  // unstick() must shelter (not explore) when unarmed at night with hostiles near
  {
    const prevSk = require.resolve(path.join(REPO, 'worlds/minecraft/skills.js'));
    let explored = false, sheltered = false;
    const savedSkMod = require.cache[prevSk];
    // Verify via unarmed night suggest + unstick on fresh mock with skills stub
    const nightDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-unst-'));
    const nb = {
      username: 'UnstickBot', health: 20, food: 20,
      entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true, effects: [] },
      registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
      inventory: { items: () => [], slots: {}, emptySlotCount: () => 20 },
      entities: {}, pathfinder: { isMoving: () => false, setGoal() {}, stop() {} },
      chat() {}, quit() {}, on() {}, once() {}, tod: () => 18000,
    };
    const nBody = {
      bot: nb, ended: false, fighting: false, noPathCount: 0,
      pos: new Vec3(0, 72, 0), dim: 'overworld', events: [],
      begin() {}, check() {}, gate: async () => {}, wait: async () => {}, spawnGround: () => ({ x: 0, y: 72, z: 0, dim: 'overworld' }),
      count: () => 0, items: () => [], find: () => null, best: () => null, weapon: () => null, armor: () => [],
      foods: () => [], foodCount: () => 0,
      hostiles: () => [{ name: 'zombie', position: new Vec3(6, 72, 0) }], isDay: () => false, roof: () => null, underground: () => false,
      blocks: () => [], at: () => ({ name: 'air', boundingBox: 'empty', position: new Vec3(0, 72, 0) }),
      isAir: () => true, solid: () => false, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
      isProtected: () => false, toolFor: () => null, sealed: () => false,
      outOfWater: async () => {}, tidy: async () => {}, packUp: async () => {},
    };
    require.cache[bodyPath].exports.connect = async () => nBody;
    require.cache[prevSk] = { id: prevSk, filename: prevSk, loaded: true, exports: () => ({ explore: async () => { explored = true; }, shelter: async () => { sheltered = true; }, escapeLedge: async () => {} }) };
    fs.writeFileSync(path.join(nightDir, 'minecraft.json'), JSON.stringify({ lives: 1, records: { seeded: true } }));
    delete require.cache[idxPath];
    const uw = require(idxPath)({ dir: nightDir, goal: 'test', log: () => {}, botName: 'UnstickBot', role: 'runner', swarm });
    await uw.ready();
    await uw.unstick();
    nBody.ended = true;
    require.cache[prevSk] = savedSkMod;
    fs.rmSync(nightDir, { recursive: true, force: true });
    assert(sheltered && !explored, 'unstick() must call shelter (not explore) when unarmed at night with hostiles');
  }

  swarm.shared.farmChests.push({ x: 3, y: 72, z: 0, dim: 'overworld', breadCount: 8 });
  const r = await makeMockWorldFor('QwenVoyager', 'runner', 0);
  const firstStep = r.w.suggest();
  // The starter kit (logs, sword, pickaxe and up to 3 food) comes first for a runner with nothing; bread is in it.
  assert(['take_kit', 'grab_food'].includes(firstStep.name), 'hungry runner at spawn with stocked farmChest must take the kit or grab food first (got ' + firstStep.name + ')');
  const nextStep = r.w.suggest();
  assert(!['forestry', 'light_spawn', 'farm'].includes(nextStep.name), 'runner must suppress estate chores while farmer is active (got ' + nextStep.name + ')');
  { // An unarmed farmer goes to the farm chests for a sword and a pickaxe before it tends the farm.
    const chest = swarm.shared.farmChests[swarm.shared.farmChests.length - 1]; chest.stored = { sword: 2, pick: 2 };
    const fw = await makeMockWorldFor('KitFarmer', 'farmer', 0), first = fw.w.suggest(), then = fw.w.suggest(); delete chest.stored;
    assert(first.name === 'take_kit' && then.name !== 'take_kit', 'an unarmed farmer must take the kit once first (got ' + first.name + ', then ' + then.name + ')');
  }

  { /* after the win: skulls, one at a time into the chest, then the Wither, then the beacon */
    const w = await makeMockWorldFor('QwenVoyager', 'runner', 40, { dragonDead: true, endMissing: 0, patchAt: Date.now() }), b = w.fakeBody, pack = {};
    b.count = (n) => pack[n] || 0; b.armor = () => ['iron_chestplate']; w.fakeInv.push({ name: 'diamond_sword', count: 1 }, { name: 'diamond_pickaxe', count: 1 });
    const next = (d, p = {}) => { b.dim = d; for (const k of Object.keys(pack)) delete pack[k]; Object.assign(pack, p); return w.w.suggest(); }, is = (s, name, why) => assert.strictEqual(s?.name, name, `${why} (got ${JSON.stringify(s)})`);
    is(next('overworld'), 'use_portal', 'geared by day: to the fortress'); is(next('the_nether'), 'wither_skulls', 'in the Nether: skulls');
    is(next('the_nether', { wither_skeleton_skull: 1 }), 'use_portal', 'a skull in the pack goes home'); is(next('overworld', { wither_skeleton_skull: 1 }), 'bank_rods', 'and into the chest');
    is(next('the_nether', { wither_skeleton_skull: 3 }), 'obtain', 'three skulls: soul sand next'); is(next('overworld', { wither_skeleton_skull: 3, soul_sand: 4 }), 'enter_end', 'all there: to the End');
    b.pos = new Vec3(0, 70, 0); b.underground = () => true; is(next('overworld'), 'use_portal', 'in a pit on the farm: still to the fortress'); b.pos = new Vec3(0, 72, 0); b.underground = () => false;
    b.pos = new Vec3(0, 40, 900); b.isDay = () => false; b.underground = () => true; is(next('overworld', { wither_skeleton_skull: 3, soul_sand: 4 }), 'enter_end', 'no turning back in the caves by the portal'); b.pos = new Vec3(0, 72, 0); b.isDay = () => true; b.underground = () => false;
    const e = next('the_end', { wither_skeleton_skull: 3, soul_sand: 4 }); is(e, 'fight_wither', 'in the End with the skulls'); assert(e.must); is(next('the_end', { nether_star: 1 }), 'enter_end', 'the star goes home');
    is(next('overworld', { nether_star: 1, glass: 5, obsidian: 3, iron_ingot: 82 }), 'place_beacon', 'everything there'); b.armor = () => []; assert(!['use_portal', 'enter_end'].includes(next('overworld').name), 'unfit: not to the fortress');
    { const inv = w.fakeInv.splice(0), wp = b.weapon; b.weapon = () => null; b.pos = new Vec3(250, 23, 2000); is(next('overworld'), 'end_life', 'bare and far from the farm: a new life beside it'); b.pos = new Vec3(0, 72, 0); b.weapon = wp; w.fakeInv.push(...inv); }
    b.ended = true; fs.rmSync(w.dir, { recursive: true, force: true });
  }

  f.fakeBody.ended = true; r.fakeBody.ended = true;
  fs.rmSync(f.dir, { recursive: true, force: true });
  fs.rmSync(r.dir, { recursive: true, force: true });
  fs.rmSync(tmpSw, { recursive: true, force: true });
  console.log('testFarmerRouting: PASS');
}

async function testHomesteadFortificationAndStocking() {
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));
  const Body = loadBodyClass();
  const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-hs-'));
  let tNow = 5000000;
  const origNow = Date.now;
  Date.now = () => tNow;
  try {
    // 1. farmPerimeter shared sync + body.isProtected perimeter fence/gate protection
    const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager', 'QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
  swarm.shared.spawns = [{ x: 0, y: 72, z: 0, dim: 'overworld' }];
    const m1 = {}, m2 = {};
    swarm.bindSharedMem(m1); swarm.bindSharedMem(m2);
    m1.farmPerimeter = { cx: 0, cy: 72, cz: 0, r: 18 };
    assert.strictEqual(m2.farmPerimeter?.r, 18, 'farmPerimeter must sync via swarm shared memory');

    const protBody = new Body({ entity: { position: new Vec3(0, 72, 0), effects: [] }, game: { dimension: 'overworld' }, health: 20, inventory: { items: () => [], slots: [] }, entities: {}, pathfinder: { setGoal() {}, stop() {} } }, () => {}, m2);
    protBody.at = (p) => { const f = p.floored(); if (f.x === 18 && f.y === 72 && f.z === 0) return { name: 'oak_fence_gate', boundingBox: 'block', position: f }; if (f.x === 18 && f.y === 72 && f.z === 5) return { name: 'oak_fence', boundingBox: 'block', position: f }; return { name: 'air', boundingBox: 'empty', position: f }; };
    assert.strictEqual(protBody.isProtected(new Vec3(18, 72, 0)), true, 'isProtected must guard perimeter fence_gate');
    assert.strictEqual(protBody.isProtected(new Vec3(18, 72, 5)), true, 'isProtected must guard perimeter fence');
    assert.strictEqual(protBody.isProtected(new Vec3(5, 72, 5)), false, 'interior non-perimeter block must not be protected');

    // 2. tendEstate must NOT 0s-spin when bot.health < 10 or hostiles nearby (waits/fights instead)
    {
      let waitedMs = 0, fought = 0;
      const unsafeBot = {
        username: 'QwenVoyager2', health: 8, food: 18, entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} }, inventory: { items: () => [], slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {}, lookAt: async () => {},
      };
      let hostilesArr = [];
      const unsafeBody = {
        bot: unsafeBot, dim: 'overworld', ended: false, get pos() { return unsafeBot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { waitedMs += ms; tNow += ms; },
        eat: async () => { tNow += 500; unsafeBot.health = 14; },
        fight: async () => { fought++; hostilesArr = []; return true; },
        items: () => [{ name: 'wooden_sword', count: 1 }], count: (n) => n === 'bread' ? 1 : 0, find: () => null, weapon: () => ({ name: 'wooden_sword' }),
        foodCount: () => 1, hostiles: () => hostilesArr, isDay: () => true, underground: () => false,
        at: (p) => ({ name: p.y <= 71 ? 'grass_block' : 'air', boundingBox: p.y <= 71 ? 'block' : 'empty', light: 15, position: p.floored(), getProperties: () => ({}) }),
        solid: (p) => p.y <= 71, isAir: (p) => p.y > 71, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: () => [], near: async () => {}, goto: async () => {}, dig: async () => {}, equip: async () => {}, collect: async () => {}, outOfWater: async () => {},
      };
      const uf = makeFarmer(unsafeBody, { obtain: async () => {}, fillBucket: async () => {} }, { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], plantHome: async () => {}, getDown: async () => {}, spawnTreeLogs: () => 200, spawnWheatCount: () => 0 }, null, () => {}, m1, () => {}, { swarm, botName: 'QwenVoyager2' });
      hostilesArr = [{ name: 'zombie', position: new Vec3(4, 72, 0) }];
      const tStart = tNow;
      await uf.tendEstate();
      assert(fought >= 1 && tNow - tStart >= 4000, 'tendEstate must fight/wait cleanly instead of returning in 0s when hostiles or low HP appear');
    }

    // 3. findDarkSpots + lightDarkInterior + fortifyPerimeter (fences, gates, auto-close open gate) + chest bootstrap & iron stocking
    {
      const worldGrid = new Map();
      const setB = (x, y, z, name, extra = {}) => worldGrid.set(`${x},${y},${z}`, {
        name, position: new Vec3(x, y, z), boundingBox: /^(air|cave_air|wheat|torch)$/.test(name) ? 'empty' : 'block',
        light: extra.light ?? 15, getProperties: () => extra.props || {},
      });
      for (let x = -20; x <= 20; x++) for (let z = -20; z <= 20; z++) {
        setB(x, 71, z, 'grass_block');
        setB(x, 72, z, 'air', { light: (x === 0 && z === 0) ? 0 : (Math.abs(x) <= 6 && Math.abs(z) <= 6) ? 2 : 12 });
      }
      // Open gate on east edge (18, 72, 0)
      setB(18, 72, 0, 'oak_fence_gate', { props: { open: true } });

      const hsInv = [
        { name: 'oak_log', count: 4, type: 1 },
        { name: 'coal', count: 4, type: 2 },
        { name: 'stick', count: 4, type: 3 },
        { name: 'wooden_sword', count: 1, type: 4 },
        { name: 'wooden_hoe', count: 1, type: 5 },
        { name: 'cobblestone', count: 24, type: 6 },
        { name: 'chest', count: 1, type: 7 },
      ];
      const chestData = {};
      const chats = [];
      let activatedGates = 0;
      const hsBot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true },
        registry: { itemsByName: { oak_log: { id: 1 }, coal: { id: 2 }, stick: { id: 3 }, cobblestone: { id: 6 }, chest: { id: 7 }, torch: { id: 8 }, oak_fence: { id: 9 }, oak_fence_gate: { id: 10 }, iron_ingot: { id: 11 }, bread: { id: 12 }, bucket: { id: 13 } }, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => hsInv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
        activateBlock: async (blk) => {
          if (/fence_gate/.test(blk.name)) { activatedGates++; setB(blk.position.x, blk.position.y, blk.position.z, 'oak_fence_gate', { props: { open: false } }); }
        },
        openContainer: async (blk) => {
          const k = blk.position.toString();
          chestData[k] ||= [];
          return {
            containerItems: () => chestData[k],
            deposit: async (type, _m, q) => {
              const it = hsInv.find((x) => x.type === type); if (!it || it.count < q) return;
              it.count -= q;
              const ex = chestData[k].find((x) => x.type === type); if (ex) ex.count += q; else chestData[k].push({ name: it.name, type, count: q });
            },
            withdraw: async (type, _m, q) => {
              const ex = (chestData[k] || []).find((x) => x.type === type); if (!ex || ex.count < q) return;
              ex.count -= q;
              const it = hsInv.find((x) => x.type === type); if (it) it.count += q; else hsInv.push({ name: ex.name, type, count: q });
            },
            close() {},
          };
        },
      };
      const getHs = (p) => worldGrid.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || { name: p.y <= 70 ? 'stone' : 'air', position: p.floored(), boundingBox: p.y <= 70 ? 'block' : 'empty', light: 15, getProperties: () => ({}) };
      const hsMem = { ledger: [], farmChests: [], farmPerimeter: null, places: {} };
      swarm.shared.farmChests.length = 0;
      swarm.bindSharedMem(hsMem);
      const hsBody = {
        bot: hsBot, dim: 'overworld', ended: false, get pos() { return hsBot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        underground: () => false,
        items: () => hsInv.filter((i) => i.count > 0),
        count: (n) => hsInv.filter((i) => n === 'log' ? /_log$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => hsInv.find((i) => (n === 'log' ? /_log$/.test(i.name) : i.name === n) && i.count > 0) || null,
        best: (k) => k === 'pickaxe' ? { name: 'stone_pickaxe' } : null,
        weapon: () => hsInv.find((i) => /_sword$/.test(i.name)), armor: () => [], foodCount: () => hsBody.count('bread'),
        hostiles: () => [], isDay: () => true,
        at: getHs, solid: (p) => getHs(p).boundingBox === 'block', isAir: (p) => /^(air|cave_air)$/.test(getHs(p).name),
        isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
        isProtected: (p) => !!(hsMem.farmPerimeter && Math.max(Math.abs(p.x), Math.abs(p.z)) === 18 && /_fence/.test(getHs(p).name)),
        blocks: (names, dist) => [...worldGrid.values()].filter((b) => names.includes(b.name) && b.position.distanceTo(hsBody.pos) <= dist).map((b) => b.position.clone()),
        near: async (p) => { hsBot.entity.position = p.offset(0, 1, 0); },
        goto: async (g) => { if (g?.x != null) hsBot.entity.position = new Vec3(g.x, g.y, g.z); },
        dig: async (blk) => setB(blk.position.x, blk.position.y, blk.position.z, 'air'),
        equip: async () => {}, collect: async () => {}, outOfWater: async () => {},
        placeAt: async (p, name) => {
          setB(p.x, p.y, p.z, name);
          if (name === 'torch') for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) { const t = worldGrid.get(`${p.x + dx},${p.y},${p.z + dz}`); if (t && t.name === 'air') t.light = 12; }
        },
        placeNear: async () => { setB(2, 72, 2, 'chest'); const c = hsInv.find((i) => i.name === 'chest'); if (c) c.count--; return getHs(new Vec3(2, 72, 2)); },
      };
      const hsSk = {
        obtain: async (item, n) => {
          if (item === 'torch') { hsInv.push({ name: 'torch', count: n, type: 8 }); }
          else if (/fence_gate$/.test(item)) { hsInv.push({ name: item, count: n, type: 10 }); }
          else if (/fence$/.test(item)) { hsInv.push({ name: item, count: n, type: 9 }); }
          else if (item === 'iron_ingot') { hsInv.push({ name: 'iron_ingot', count: n, type: 11 }); }
        },
        mine: async (it, n) => { if (it === 'raw_iron') hsInv.push({ name: 'raw_iron', count: n, type: 99 }); },
        surface: async () => {}, fillBucket: async () => {},
      };
      const hsEst = { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], patchSpawn: async () => {}, plantHome: async () => {}, getDown: async () => {}, spawnTreeLogs: () => 200, spawnWheatCount: () => 0 };
      const hsF = makeFarmer(hsBody, hsSk, hsEst, null, () => {}, hsMem, () => {}, { swarm, botName: 'QwenVoyager2', say: (m) => { chats.push(m); return true; }, reportMs: 180000 });

      const darkBefore = hsF.findDarkSpots(new Vec3(0, 72, 0));
      assert(darkBefore.length >= 2 && darkBefore[0].x === 0 && darkBefore[0].z === 0, 'findDarkSpots must sort darkest spot (light=0) first');

      hsBot.entity.position = new Vec3(17, 72, 0);
      await hsF.tendEstate();
      tNow += 200000;
      hsBot.entity.position = new Vec3(0, 72, 0);
      await hsF.tendEstate();

      assert(hsMem.farmChests.length === 1, 'initial farm chest must be bootstrapped even with 0 bread');
      assert(hsInv.some((i) => i.name === 'torch') || [...worldGrid.values()].some((b) => b.name === 'torch'), 'dark spots must be torched');
      assert.strictEqual(getHs(new Vec3(0, 72, 0)).name, 'torch', 'darkest spot (0,72,0) must receive torch');
      assert(activatedGates >= 1 && getHs(new Vec3(18, 72, 0)).getProperties().open === false, 'open perimeter gate must be auto-closed');
      assert(hsF.scanPerimeter(new Vec3(0, 72, 0)).done >= 10, 'perimeter must place fences/gates along r=18 border');
      assert((hsMem.farmChests[0].stored?.iron || 0) > 0, 'iron mined/smelted must be stocked into shared farmChests');
      assert(chats.some((m) => m.length <= 140 && /fort \d+%.*dark \d+.*chests\(\d+\):.*\d+fe/.test(m)), 'report must stay <=140 chars and include fort%, dark count, and fe storage: ' + JSON.stringify(chats));

      // Simulate death (empty pack) -> ensureHomeChestAndRestock pulls iron back from chest
      hsInv.length = 0;
      tNow += 200000;
      hsBot.entity.position = new Vec3(0, 72, 0);
      await hsF.tendEstate();
      assert(hsInv.some((i) => i.name === 'iron_ingot' && i.count > 0), 'farmer must restock iron from chest after death wipe');
    }
  } finally {
    Date.now = origNow;
    fs.rmSync(tmpSw, { recursive: true, force: true });
  }
  console.log('testHomesteadFortificationAndStocking: PASS');
}

async function testFoodSpamAndBuckets() {
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-fsp-'));
  try {
    const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager', 'QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
  swarm.shared.spawns = [{ x: 0, y: 72, z: 0, dim: 'overworld' }];
    // 1. fillBucket fills a 2nd bucket even when already holding 1 water_bucket
    {
      const inv = [{ name: 'water_bucket', count: 1, type: 1 }, { name: 'bucket', count: 1, type: 2 }];
      const srcPos = new Vec3(2, 64, 0);
      const bot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(0, 64, 0), yaw: 0, onGround: true },
        registry: { itemsByName: { water_bucket: { id: 1 }, bucket: { id: 2 } }, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        entities: {}, pathfinder: { setGoal() {}, stop() {} },
        canSeeBlock: () => true,
        equip: async (it) => { bot.heldItem = it; },
        lookAt: async () => {},
        activateItem: () => {
          const eb = inv.find((i) => i.name === 'bucket' && i.count > 0);
          if (bot.heldItem?.name === 'bucket' && eb) {
            eb.count--;
            inv.find((i) => i.name === 'water_bucket').count++;
          }
        },
      };
      const body = {
        bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async () => {},
        items: () => inv.filter((i) => i.count > 0),
        count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => i.name === n && i.count > 0) || null,
        equip: async (it) => { bot.heldItem = it; },
        blocks: (names) => names.includes('water') ? [srcPos] : [],
        at: (p) => p.floored().equals(srcPos) ? { name: 'water', position: srcPos, getProperties: () => ({ level: 0 }) } : { name: 'air', position: p.floored(), getProperties: () => ({}) },
        near: async () => {}, blacklist: () => {},
      };
      const sk = makeSkills(body, () => {}, {}, () => {}, { swarm, botName: 'QwenVoyager2' });
      await sk.fillBucket('water');
      assert.strictEqual(body.count('water_bucket'), 2, 'fillBucket must fill 2nd bucket when already holding 1 water_bucket');
    }

    // 2. sk.food pulls bread from nearby farmChests
    {
      const chestItems = [{ name: 'bread', type: 15, count: 6 }];
      const inv = [];
      const chestPos = new Vec3(3, 72, 0);
      const bot = {
        username: 'QwenVoyager', health: 12, food: 12, entity: { position: new Vec3(0, 72, 0), yaw: 0 },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: { bread: { foodPoints: 5 } } },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 }, entities: {}, pathfinder: { setGoal() {}, stop() {} },
        openContainer: async () => ({
          containerItems: () => chestItems,
          withdraw: async (_t, _m, q) => {
            chestItems[0].count -= q;
            const ex = inv.find((i) => i.name === 'bread');
            if (ex) ex.count += q; else inv.push({ name: 'bread', count: q });
          },
          close() {},
        }),
      };
      const body = {
        bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async () => {}, underground: () => false,
        items: () => inv, count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => i.name === n) || null, best: () => null, mob: () => null, blocks: () => [],
        foodCount: () => body.count('bread'),
        at: (p) => p.floored().equals(chestPos) ? { name: 'chest', boundingBox: 'block', position: chestPos, getProperties: () => ({}) } : { name: 'air', boundingBox: 'empty', position: p.floored(), getProperties: () => ({}) },
        solid: (p) => p.floored().equals(chestPos), near: async () => {},
      };
      const mem = { places: {} };
      swarm.shared.farmChests.length = 0;
      swarm.bindSharedMem(mem);
      mem.farmChests.push({ x: 3, y: 72, z: 0, dim: 'overworld', breadCount: 6, stored: { bread: 6 } });
      const sk = makeSkills(body, () => {}, mem, () => {}, { swarm, botName: 'QwenVoyager' });
      await sk.food(4);
      assert.strictEqual(body.count('bread'), 4, 'sk.food must withdraw bread from nearby farmChests');
    }

    // 3. Index suggest() with dry world never suggests obtain food even with low HP & cooldown expired
    {
      const bodyPath = require.resolve(path.join(REPO, 'worlds/minecraft/body.js'));
      const idxPath = require.resolve(path.join(REPO, 'worlds/minecraft/index.js'));
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-nospam-'));
      const fakeInv = [{ name: 'iron_chestplate', count: 1 }, { name: 'iron_pickaxe', count: 1 }, { name: 'cobblestone', count: 64 }, { name: 'golden_boots', count: 1 }, { name: 'ender_eye', count: 12 }, { name: 'bow', count: 1 }, { name: 'arrow', count: 32 }];
      const fakeBot = {
        username: 'QwenVoyager', health: 7, food: 12,
        entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true, effects: [] },
        registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
        inventory: { items: () => fakeInv, slots: { 6: { name: 'iron_chestplate' } }, emptySlotCount: () => 20 },
        entities: {}, pathfinder: { isMoving: () => false, setGoal() {}, stop() {} },
        chat() {}, quit() {}, on() {}, once() {}, tod: () => 4000,
      };
      const fakeBody = {
        bot: fakeBot, ended: false, fighting: false, noPathCount: 0,
        pos: new Vec3(0, 72, 0), dim: 'overworld', events: [],
        begin() {}, check() {}, gate: async () => {}, wait: async () => {}, spawnGround: () => ({ x: 0, y: 72, z: 0, dim: 'overworld' }),
        count: (n) => fakeInv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
        items: () => fakeInv, find: () => null, best: () => fakeInv[1], weapon: () => null, armor: () => ['iron_chestplate'],
        foods: () => [], foodCount: () => 0, hostiles: () => [], isDay: () => true, roof: () => null, underground: () => false,
        blocks: () => [], at: () => ({ name: 'air', boundingBox: 'empty', position: new Vec3(0, 72, 0) }),
        isAir: () => true, solid: () => false, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
        isProtected: () => false, toolFor: () => null, sealed: () => false, outOfWater: async () => {}, tidy: async () => {}, packUp: async () => {},
      };
      require.cache[bodyPath].exports.connect = async () => fakeBody;
      fs.writeFileSync(path.join(dir, 'minecraft.json'), JSON.stringify({
        lives: 2, startedAt: Date.now(), lifeStartAt: Date.now(), spawns: [{ x: 0, y: 72, z: 0, dim: 'overworld' }],
        reached: ['nether', 'fortress'], refuge: { x: 2, y: 72, z: 2 }, refugeBuildAt: Date.now(),
        hub: { x: 0, y: -20, z: 0, dim: 'overworld' }, records: { seeded: true },
      }));
      delete require.cache[idxPath];
      const w = require(idxPath)({ dir, goal: 'test', log: () => {}, botName: 'QwenVoyager', role: 'runner', swarm });
      await w.ready();
      const s = w.suggest();
      assert(!(s.name === 'obtain' && s.args?.item === 'food'), 'suggest() must NEVER emit obtain:food when no local food exists (got ' + JSON.stringify(s) + ')');
      fakeBody.ended = true;
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // 4. sk.usePortal() allows armored >=5 HP runner when step.obtain:food is culled & never suggests obtain food when blocked
    {
      const origCulled = T.culled;
      T.culled = (k) => k === 'step.obtain:food';
      try {
        const pBot = {
          username: 'QwenVoyager3', health: 5.5, food: 9,
          entity: { position: new Vec3(0, 65, 0), yaw: 0, onGround: true },
          registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
          inventory: { items: () => [], slots: [], emptySlotCount: () => 20 },
          entities: {}, pathfinder: { setGoal() {}, stop() {} },
        };
        const pBody = {
          bot: pBot, dim: 'overworld', ended: false, get pos() { return pBot.entity.position; },
          check() {}, gate: async () => {}, wait: async () => {}, items: () => [{ name: 'iron_chestplate', count: 1 }],
          count: () => 0, find: () => null, best: () => null, armor: () => ['iron_chestplate'], foodCount: () => 0,
          blocks: (names) => names.includes('nether_portal') ? [new Vec3(2, 65, 0)] : [],
          at: (p) => p.floored().y === 65 ? { name: 'nether_portal', position: p.floored(), boundingBox: 'empty', getProperties: () => ({}) } : { name: 'obsidian', position: p.floored(), boundingBox: 'block', getProperties: () => ({}) },
          isLava: () => false, near: async () => { throw new Error('portal_reached_past_food_gate'); },
        };
        const pSk = makeSkills(pBody, () => {}, { places: {} }, () => {}, { swarm, botName: 'QwenVoyager3' });
        await assert.rejects(() => pSk.usePortal(), /portal_reached_past_food_gate/, 'culled-food armored >=5 HP bot must bypass food gate in usePortal');
        pBot.health = 4;
        let lowErr = null;
        try { await pSk.usePortal(); } catch (e) { lowErr = e; }
        assert(lowErr && !/obtain food/.test(lowErr.message) && /grab_food/.test(lowErr.message), 'low HP culled-food error must suggest grab_food, not obtain food: ' + lowErr?.message);
      } finally {
        T.culled = origCulled;
      }
    }
  } finally {
    fs.rmSync(tmpSw, { recursive: true, force: true });
  }
  console.log('testFoodSpamAndBuckets: PASS');
}

async function testUseRefugeRetry() {
  delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/estate.js'))];
  const makeEstate = require(path.join(REPO, 'worlds/minecraft/estate.js'));
  const grid = new Map();
  const setB = (x, y, z, n) => grid.set(`${x},${y},${z}`, { name: n, position: new Vec3(x, y, z), boundingBox: n === 'air' ? 'empty' : 'block', getProperties: () => ({}) });
  const q = new Vec3(10, 72, 10);
  for (const [dx, dz] of [[-1, 0], [0, 1], [0, -1], [1, 0]]) { setB(q.x + dx, q.y, q.z + dz, 'dirt'); setB(q.x + dx, q.y + 1, q.z + dz, 'dirt'); }
  setB(q.x, q.y + 2, q.z, 'dirt'); setB(q.x, q.y - 1, q.z, 'dirt');
  setB(q.x, q.y, q.z, 'air'); setB(q.x, q.y + 1, q.z, 'air');
  setB(q.x + 2, q.y - 1, q.z, 'dirt'); setB(q.x + 2, q.y, q.z, 'air'); setB(q.x + 2, q.y + 1, q.z, 'air');

  const inv = [{ name: 'dirt', count: 4 }];
  let goalCalls = 0, hostilesNow = [{ name: 'zombie', position: new Vec3(5, 72, 10) }];
  const getB = (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', position: p.floored(), boundingBox: 'empty', getProperties: () => ({}) };
  const bot = {
    username: 'TestRefuge', health: 16, food: 20, entity: { position: new Vec3(12, 72, 10), yaw: 0 },
    registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} }, inventory: { items: () => inv },
    entities: {}, pathfinder: { setGoal() {}, stop() {} }, tod: () => 18000,
  };
  const body = {
    bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
    check() {}, gate: async () => {},
    wait: async () => { hostilesNow = []; },
    items: () => inv, count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
    find: (n) => inv.find((i) => i.name === n) || null,
    at: getB, solid: (p) => getB(p).boundingBox === 'block',
    isAir: (p) => getB(p).name === 'air', isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
    hostiles: () => hostilesNow, isDay: () => false, foodCount: () => 0, blocks: () => [], gatherDrops: async () => {}, collect: async () => {},
    dig: async (b) => { setB(b.position.x, b.position.y, b.position.z, 'air'); inv[0].count++; },
    placeAt: async (p, n) => { setB(p.x, p.y, p.z, n); inv[0].count--; },
    sealed: () => [q.offset(1, 0, 0), q.offset(1, 1, 0), q.offset(-1, 0, 0), q.offset(-1, 1, 0), q.offset(0, 0, 1), q.offset(0, 1, 1), q.offset(0, 0, -1), q.offset(0, 1, -1), q.offset(0, 2, 0)].every((p) => body.solid(p)),
    goto: async (g) => {
      goalCalls++;
      if (g.x === q.x && g.z === q.z && goalCalls === 1) throw new Error('The goal was changed before it could be completed!');
      bot.entity.position = new Vec3(g.x, g.y, g.z);
    },
  };
  const mem = { refuge: { x: q.x, y: q.y, z: q.z, dim: 'overworld' } };
  const est = makeEstate(body, {}, { trees: () => [] }, () => {}, mem, () => {});
  const res = await est.useRefuge();
  assert(/left the refuge/.test(res) && goalCalls >= 2, 'useRefuge must retry GoalBlock after reflex cancellation (res=' + res + ')');
  console.log('testUseRefugeRetry: PASS');
}

async function testGetDownCaveLip() {
  delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/estate.js'))];
  const makeEstate = require(path.join(REPO, 'worlds/minecraft/estate.js'));
  const grid = new Map();
  const setB = (x, y, z, n) => grid.set(`${x},${y},${z}`, { name: n, position: new Vec3(x, y, z), boundingBox: /^(air|water)$/.test(n) ? 'empty' : 'block', getProperties: () => ({}) });
  for (let x = -68; x <= -58; x++) for (let z = 208; z <= 218; z++) { setB(x, 59, z, 'cherry_leaves'); setB(x, 58, z, 'grass_block'); setB(x, 40, z, 'stone'); }
  let dug = 0, gotos = 0;
  const bot = { username: 'QwenVoyager2', health: 20, food: 20, entity: { position: new Vec3(-63, 60, 213), yaw: 0 }, registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} }, inventory: { items: () => [] }, entities: {}, pathfinder: { setGoal() {}, stop() {} } };
  const getB = (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', position: p.floored(), boundingBox: 'empty', getProperties: () => ({}) };
  const body = {
    bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
    check() {}, gate: async () => {}, spawnGround: () => ({ x: -72, y: 68, z: 192, dim: 'overworld' }),
    at: getB, solid: (p) => getB(p).boundingBox === 'block',
    goto: async () => { gotos++; }, dig: async () => { dug++; },
  };
  const est = makeEstate(body, {}, { trees: () => [] }, () => {}, { spawns: [{ x: -72, y: 68, z: 192, dim: 'overworld' }] }, () => {});
  assert.strictEqual(est.upATree(), false, 'cave-lip leaves with a short drop are not a treetop');
  const res = await est.getDown();
  assert(/not up a tree/.test(res), 'getDown on the cave lip must return at once: ' + res);
  assert.strictEqual(dug, 0, 'getDown on the cave lip must not dig underfoot');
  assert.strictEqual(gotos, 0, 'getDown on the cave lip must not walk the canopy');

  bot.entity.position = new Vec3(-63, 82, 213);
  for (let y = 70; y <= 81; y++) setB(-63, y, 213, y >= 78 ? 'cherry_leaves' : 'cherry_log');
  setB(-63, 69, 213, 'grass_block');
  assert.strictEqual(est.upATree(), true, 'standing on a tall canopy is up a tree');
  console.log('testGetDownCaveLip: PASS');
}

async function testForceUnstick() {
  const Body = loadBodyClass();
  const bot = {
    entity: { position: new Vec3(-64, 70, 185), yaw: 0, onGround: true, effects: [] },
    game: { dimension: 'overworld' },
    health: 20, inventory: { items: () => [], slots: [] },
    pathfinder: { setGoal() {}, stop() {} },
    lookAt: async () => {},
    setControlState: (k, v) => { if (k === 'forward' && v) bot.entity.position = bot.entity.position.offset(2, 0, 0); },
    clearControlStates: () => {},
    closeWindow() {},
  };
  const b = new Body(bot, () => {}, {});
  b.at = (p) => (p.floored().y <= 69 ? { name: 'dirt', boundingBox: 'block', position: p.floored() } : { name: 'air', boundingBox: 'empty', position: p.floored() });
  b.isProtected = () => false;
  b.dig = async () => {};
  b.syncWindow = async () => {};
  const moved = await b.forceUnstick();
  assert(moved, 'forceUnstick must leave the stuck cell');
  assert(b.pos.distanceTo(new Vec3(-64, 70, 185)) >= 1.5, 'forceUnstick must move at least 1.5 blocks');
  console.log('testForceUnstick: PASS');
}

async function testWellAndFarmerV3() {
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/farmer.js'))];
  const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));
  const Body = loadBodyClass();
  const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-v3-'));
  let tNow = 6000000;
  const origNow = Date.now;
  Date.now = () => tNow;
  try {
    const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager', 'QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
  swarm.shared.spawns = [{ x: 0, y: 72, z: 0, dim: 'overworld' }];
    // 1. Body.isProtected covers farmWell basin, rim, and floor
    const memW = { farmWell: { x: 4, y: 71, z: 4, dim: 'overworld' } };
    const protB = new Body({ entity: { position: new Vec3(0, 72, 0), effects: [] }, game: { dimension: 'overworld' }, health: 20, inventory: { items: () => [], slots: [] }, entities: {}, pathfinder: { setGoal() {}, stop() {} } }, () => {}, memW);
    assert.strictEqual(protB.isProtected(new Vec3(4, 71, 4)), true, 'farmWell basin protected');
    assert.strictEqual(protB.isProtected(new Vec3(3, 71, 4)), true, 'farmWell rim protected');
    assert.strictEqual(protB.isProtected(new Vec3(5, 70, 5)), true, 'farmWell floor protected');
    assert.strictEqual(protB.isProtected(new Vec3(10, 71, 10)), false, 'far block not protected by farmWell');

    // 2. Wall/cliff-aware findDarkSpots + ensureWaterWell + spamPlantSaplings + zero seed hoarding + pickBottleneck
    const grid = new Map();
    const setB = (x, y, z, name, extra = {}) => grid.set(`${x},${y},${z}`, {
      name, position: new Vec3(x, y, z),
      boundingBox: /^(air|cave_air|wheat|water|oak_sapling|torch)$/.test(name) ? 'empty' : 'block',
      light: extra.light ?? 15,
      getProperties: () => extra.props || {},
    });
    for (let x = -22; x <= 22; x++) for (let z = -22; z <= 22; z++) {
      setB(x, 70, z, 'stone');
      setB(x, 71, z, 'grass_block');
      setB(x, 72, z, 'air', { light: 12 });
    }
    // Two dark spots 4 blocks apart (-4,72,0) and (0,72,0) separated by a 2-high stone wall at (-2, 72..73, 0)
    setB(-4, 72, 0, 'air', { light: 2 });
    setB(0, 72, 0, 'air', { light: 2 });
    setB(-2, 72, 0, 'stone'); setB(-2, 73, 0, 'stone');

    const inv = [
      { name: 'water_bucket', count: 2, type: 16 },
      { name: 'oak_sapling', count: 8, type: 20 },
      { name: 'wheat_seeds', count: 16, type: 12 },
      { name: 'bread', count: 5, type: 15 },
      { name: 'wooden_sword', count: 1, type: 11 },
      { name: 'wooden_hoe', count: 1, type: 10 },
      { name: 'wooden_pickaxe', count: 1, type: 13 },
    ];
    let lastLook = null;
    const chestItems = [{ name: 'wheat_seeds', type: 12, count: 10 }];
    const bot = {
      username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
      entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true },
      registry: { itemsByName: { water_bucket: { id: 16 }, oak_sapling: { id: 20 }, wheat_seeds: { id: 12 }, bread: { id: 15 } }, blocksByName: {}, foodsByName: {} },
      inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
      pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
      lookAt: async (pt) => { lastLook = pt; },
      activateItem: () => {
        if (bot.heldItem?.name === 'water_bucket' && lastLook) {
          const x = Math.floor(lastLook.x), y = Math.floor(lastLook.y), z = Math.floor(lastLook.z);
          setB(x, y, z, 'water', { props: { level: 0 } });
          // Simulate Minecraft 2x2 infinite water formation
          const wb = inv.find((i) => i.name === 'water_bucket'); if (wb) wb.count--;
          const waters = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dz]) => grid.get(`${wb ? x : x},${y},${z}`));
          for (const key of grid.keys()) {
            const b = grid.get(key);
            if (b.name === 'air' && b.position.y === y) {
              const adjStill = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => grid.get(`${b.position.x + dx},${y},${b.position.z + dz}`)?.name === 'water').length;
              if (adjStill >= 2) setB(b.position.x, y, b.position.z, 'water', { props: { level: 0 } });
            }
          }
        }
      },
      openContainer: async () => ({
        containerItems: () => chestItems,
        deposit: async (type, _m, q) => {
          const it = inv.find((x) => x.type === type); if (!it || it.count < q) return;
          it.count -= q;
          const ex = chestItems.find((x) => x.type === type);
          if (ex) ex.count += q; else chestItems.push({ name: it.name, type, count: q });
        },
        withdraw: async (type, _m, q) => {
          const ex = chestItems.find((x) => x.type === type); if (!ex || ex.count < q) return;
          ex.count -= q;
          const it = inv.find((x) => x.type === type);
          if (it) it.count += q; else inv.push({ name: ex.name, type, count: q });
        },
        close() {},
      }),
    };
    setB(-3, 72, 0, 'chest');
    const getB = (p) => grid.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || { name: 'air', position: p.floored(), boundingBox: 'empty', light: 15, getProperties: () => ({}) };
    const body = {
      bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
      check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
      items: () => inv.filter((i) => i.count > 0),
      count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
      find: (n) => inv.find((i) => i.name === n && i.count > 0) || null,
      weapon: () => inv[4], best: () => inv[6], foodCount: () => body.count('bread'),
      hostiles: () => [], isDay: () => true,
      at: getB, solid: (p) => getB(p).boundingBox === 'block', isAir: (p) => getB(p).name === 'air',
      isWater: (p) => getB(p).name === 'water', wetNear: () => false, isLava: () => false, lavaNear: () => false,
      isProtected: () => false,
      blocks: (names, dist) => [...grid.values()].filter((b) => names.includes(b.name) && b.position.distanceTo(body.pos) <= dist).map((b) => b.position.clone()),
      near: async (p) => { bot.entity.position = p.offset(0, 1, 0); },
      goto: async (g) => { if (g?.x != null) bot.entity.position = new Vec3(g.x, g.y, g.z); },
      dig: async (b) => setB(b.position.x, b.position.y, b.position.z, 'air'),
      equip: async (it) => { bot.heldItem = it; },
      collect: async () => {}, outOfWater: async () => {},
      placeAt: async (p, name) => setB(p.x, p.y, p.z, name),
    };
    const mem = { ledger: [], places: {} };
    swarm.shared.farmChests.length = 0;
    swarm.shared.ledger.length = 0;
    swarm.shared.farmWell = null;
    swarm.bindSharedMem(mem);
    mem.farmChests.push({ x: -3, y: 72, z: 0, dim: 'overworld', breadCount: 0, stored: { seeds: 10, bread: 0 } });
    let treeCount = 200;
    const est = { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], patchSpawn: async () => {}, plantHome: async () => {}, getDown: async () => {}, spawnTreeLogs: () => treeCount, spawnWheatCount: () => 0 };
    const farmer = makeFarmer(body, { obtain: async () => {}, fillBucket: async () => {} }, est, null, () => {}, mem, () => {}, { swarm, botName: 'QwenVoyager2' });

    const dark = farmer.findDarkSpots(new Vec3(0, 72, 0));
    assert(dark.some((d) => d.x === -4 && d.z === 0) && dark.some((d) => d.x === 0 && d.z === 0), 'findDarkSpots must allow <6 spacing when a solid wall blocks light');
    assert.strictEqual(farmer.lightBlocked(new Vec3(0, 71, 0), new Vec3(4, 71, 0)), false, 'flat unobstructed spots are not lightBlocked');
    assert.strictEqual(farmer.lightBlocked(new Vec3(0, 71, 0), new Vec3(4, 73, 0)), true, 'height jump >=2 must count as lightBlocked');

    const well = await farmer.ensureWaterWell(new Vec3(0, 72, 0));
    assert(well && mem.farmWell && mem.farmWell.x === well.x, 'ensureWaterWell must build 2x2 well and save mem.farmWell');

    const plantedSaps = await farmer.spamPlantSaplings(new Vec3(0, 72, 0), 8);
    assert(plantedSaps >= 4, 'spamPlantSaplings must plant multiple saplings outside center & perimeter (planted ' + plantedSaps + ')');

    assert.strictEqual(farmer.pickBottleneck(new Vec3(0, 72, 0)).top.id, 'plant_seeds', 'pickBottleneck must prioritize plant_seeds when carrying seeds under 240 plots');
    { // a chore that lately only failed rests for every bot, also after a restart; one success ends that
      const TT = require(path.join(__dirname, '../agent/telemetry')), id = 'gather_seeds', key = `farmer.job.${id}`;
      assert(!farmer.jobCooling(id), 'no record: no rest');
      for (let k = 0; k < 7; k++) TT.record(key, false, 30000, 'did nothing');
      assert(farmer.jobCooling(id), 'seven costly failures in a row must rest the chore');
      TT.record(key, true, 1000, ''); assert(!farmer.jobCooling(id), 'a success ends the rest');
      for (let k = 0; k < 7; k++) TT.record('farmer.job.plant_seeds', false, 30000, 'did nothing');
      assert(!farmer.jobCooling('plant_seeds'), 'planting never rests this way');
    }
    inv.find((i) => i.name === 'wheat_seeds').count = 0;
    treeCount = 10;
    assert.strictEqual(farmer.pickBottleneck(new Vec3(0, 72, 0)).top.id, 'plant_saplings', 'pickBottleneck must plant held saplings before forest excursion');
    inv.find((i) => i.name === 'oak_sapling').count = 0;
    assert.strictEqual(farmer.pickBottleneck(new Vec3(0, 72, 0)).top.id, 'sapling_forest', 'pickBottleneck must prioritize sapling_forest when spawn trees are sparse and 0 saplings held');
    treeCount = 200;
    assert.ok(['expand_farm', 'gather_seeds'].includes(farmer.pickBottleneck(new Vec3(0, 72, 0)).top.id), 'pickBottleneck must prioritize expand_farm when < 64 plots and 0 seeds');
    mem.farmWell = null;
    inv.find((i) => i.name === 'water_bucket').count = 2;
    assert.strictEqual(farmer.pickBottleneck(new Vec3(0, 72, 0)).top.id, 'water_well', 'pickBottleneck must prioritize water_well (88) when missing infinite well with 2 buckets');
    mem.farmWell = well;
    const tempWheat = [];
    for (let x = 1; x <= 16; x++) for (let z = 12; z <= 15; z++) { setB(x, 72, z, 'wheat'); tempWheat.push([x, z]); }
    inv.push({ name: 'cobblestone', count: 24, type: 6 }, { name: 'torch', count: 4, type: 8 });
    tNow += 15000;
    assert.strictEqual(farmer.pickBottleneck(new Vec3(0, 72, 0)).top.id, 'spread_water', 'pickBottleneck must prioritize spread_water (94) on dry estate with water_bucket');
    const savedBlocks = body.blocks;
    body.blocks = (names, dist) => names.includes('grass_block') ? [] : savedBlocks(names, dist);
    tNow += 15000;
    assert.ok(['expand_farm', 'gather_seeds'].includes(farmer.pickBottleneck(new Vec3(0, 72, 0)).top.id), 'pickBottleneck must prioritize growing the farm (expand_farm 84 / gather_seeds 83) over perimeter_fort (82) and 2 dark spots once >=64 plots and no dry water sites');
    for (let x = -14; x <= 14; x += 6) for (let z = -14; z <= 14; z += 6) setB(x, 72, z, 'air', { light: 0 });
    tNow += 15000;
    assert.strictEqual(farmer.pickBottleneck(new Vec3(0, 72, 0)).top.id, 'dark_lighting', 'pickBottleneck must prioritize dark_lighting (score 85) when >=18 dark spots remain');
    for (const [x, z] of tempWheat) setB(x, 72, z, 'air', { light: 12 });
    body.blocks = savedBlocks;
    inv.splice(inv.findIndex((i) => i.name === 'cobblestone'), 1);
    inv.splice(inv.findIndex((i) => i.name === 'torch'), 1);
    tNow += 15000;

    // Feed and store with 5 bread & 20 seeds -> banks >= 3 bread (leaving 2), NEVER deposits wheat_seeds under 240 plots
    mem.farmWell = well;
    inv.find((i) => i.name === 'wheat_seeds').count = 20;
    await farmer.tendEstate().catch(() => {}); // restock pulls chest seeds -> 30, plants, deposits bread leaving <=2
    assert.strictEqual(chestItems.find((i) => i.name === 'wheat_seeds')?.count || 0, 0, 'wheat_seeds must NOT be stockpiled in chest under 240 plots');
    assert((mem.farmChests[0].breadCount || 0) >= 3 && body.count('bread') <= 2, 'bread >=3 must be banked into farmChests leaving 2');
  } finally {
    Date.now = origNow;
    fs.rmSync(tmpSw, { recursive: true, force: true });
  }
  console.log('testWellAndFarmerV3: PASS');
}

async function testNoIdleAndNoScaffoldLoop() {
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/farmer.js'))];
  const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));
  const Body = loadBodyClass();
  const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-noidle-'));

  try {
    // 1. Farmer at 0.4 HP, food 16, 0 bread, 0 hostiles does NOT sit idle waiting; keeps farming & sets/resets disableScaffold
    let tNow = 7000000;
    const origNow = Date.now;
    Date.now = () => tNow;
    try {
      const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
      const grid = new Map();
      const setB = (x, y, z, name, age = null) => grid.set(`${x},${y},${z}`, {
        name, position: new Vec3(x, y, z),
        boundingBox: /^(air|cave_air|wheat|farmland)$/.test(name) ? (name === 'farmland' ? 'block' : 'empty') : 'block',
        getProperties: () => (age != null ? { age } : {}),
      });
      setB(1, 71, 0, 'farmland'); setB(1, 72, 0, 'wheat', 7);
      const inv = [{ name: 'wheat_seeds', count: 2, type: 12 }, { name: 'wooden_hoe', count: 1, type: 10 }, { name: 'wooden_sword', count: 1, type: 11 }];
      let sawDisableScaffold = false;
      const getB = (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', position: p.floored(), boundingBox: 'empty', getProperties: () => ({}) };
      const bot = {
        username: 'QwenVoyager2', health: 0.4, food: 16, heldItem: null,
        entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true },
        registry: { itemsByName: { wheat_seeds: { id: 12 } }, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
        activateBlock: async (blk) => {
          sawDisableScaffold ||= !!body.disableScaffold;
          setB(blk.position.x, blk.position.y + 1, blk.position.z, 'wheat', 0);
          inv[0].count--;
        },
      };
      const body = {
        bot, dim: 'overworld', ended: false, disableScaffold: false,
        get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => inv.filter((i) => i.count > 0), count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => i.name === n && i.count > 0) || null,
        weapon: () => inv[2], best: () => ({ name: 'wooden_pickaxe' }), foodCount: () => 0,
        hostiles: () => [], isDay: () => true, underground: () => false,
        at: getB, solid: (p) => getB(p).boundingBox === 'block', isAir: (p) => getB(p).name === 'air',
        isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { sawDisableScaffold ||= !!body.disableScaffold; bot.entity.position = p.offset(0, 1, 0); },
        goto: async () => {},
        dig: async (blk) => { sawDisableScaffold ||= !!body.disableScaffold; setB(blk.position.x, blk.position.y, blk.position.z, 'air'); },
        equip: async () => {}, collect: async () => {}, outOfWater: async () => {},
      };
      const mem = { ledger: [], farmChests: [], places: {} };
      swarm.bindSharedMem(mem);
      const est = { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], patchSpawn: async () => {}, plantHome: async () => {}, getDown: async () => {}, spawnTreeLogs: () => 200, spawnWheatCount: () => 0 };
      const f = makeFarmer(body, { obtain: async () => {}, fillBucket: async () => {} }, est, null, () => {}, mem, () => {}, { swarm, botName: 'QwenVoyager2' });
      const res = await f.tendEstate();
      assert.strictEqual(getB(new Vec3(1, 72, 0)).name, 'wheat', '0.4 HP hungry-incapable farmer must keep replanting wheat instead of idling (' + res + ')');
      assert.strictEqual(sawDisableScaffold, true, 'farmer must disable pathfinder scaffolding during tendEstate');
      assert.strictEqual(body.disableScaffold, false, 'farmer must restore disableScaffold in finally');
    } finally {
      Date.now = origNow;
    }

    // 2. Body.goto() catches place/dig loop in place, clears scaffolding, records _recentWalkDigs, and retries cleanly
    {
      let gotoCall = 0, digIdx = 0;
      // A real loop re-digs the same blocks (placed back by scaffolding); distinct digs while tunnelling are not one.
      const digTargets = [new Vec3(1, 64, 0), new Vec3(1, 65, 0), new Vec3(1, 64, 0), new Vec3(1, 65, 0)];
      const bt = {
        entity: { position: new Vec3(0, 64, 0), yaw: 0, onGround: true, effects: [] },
        game: { dimension: 'overworld' }, health: 20, inventory: { items: () => [], slots: [] }, entities: {},
        registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
        targetDigBlock: null,
        pathfinder: {
          movements: { allowSprinting: true, allow1by1towers: true, scafoldingBlocks: [3, 4] },
          setGoal() {}, stop() {},
          goto: () => {
            gotoCall++;
            if (gotoCall === 1) {
              digIdx = 0;
              bt.targetDigBlock = { position: digTargets[0] };
              return new Promise(() => {
                const tm = setInterval(() => {
                  if (++digIdx < digTargets.length) bt.targetDigBlock = { position: digTargets[digIdx] };
                  else clearInterval(tm);
                }, 260);
              });
            }
            bt.targetDigBlock = null;
            bt.entity.position = new Vec3(5, 64, 0);
            return Promise.resolve();
          },
        },
      };
      const bd = new Body(bt, () => {}, {});
      bd.at = () => ({ name: 'air', boundingBox: 'empty' });
      await bd.goto({ isEnd: () => true }, 5000);
      assert.strictEqual(gotoCall, 2, 'goto() must abort stuck place/dig loop and retry cleanly once without scaffolding');
      assert.strictEqual(bt.pathfinder.movements.allow1by1towers, false, 'goto() must keep allow1by1towers=false');
      assert(bd.noScaffoldUntil > Date.now(), 'noScaffoldUntil must be set after place/dig loop');
      assert.strictEqual(bt.pathfinder.movements.scafoldingBlocks.length, 0, 'scafoldingBlocks must be emptied on retry');
      assert(bd._recentWalkDigs.get('(1, 64, 0)') > Date.now(), '_recentWalkDigs must record recently dug walk block');
    }

    // 3. sk.replant keeps saplings when >72 blocks from spawn & spawnTreeLogs < 160 instead of replanting far forest
    {
      const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
      let placedFar = 0;
      const rBot = {
        username: 'QwenVoyager', entity: { position: new Vec3(200, 72, 200), yaw: 0 },
        registry: { itemsByName: {}, foodsByName: {}, blocksByName: { oak_leaves: { id: 18 } } },
        inventory: { items: () => [{ name: 'oak_sapling', count: 2 }] }, entities: {}, pathfinder: { setGoal() {}, stop() {} },
      };
      const rBody = {
        bot: rBot, dim: 'overworld', ended: false, get pos() { return rBot.entity.position; },
        check() {}, gate: async () => {}, wait: async () => {}, count: (n) => n === 'log' ? 4 : 0,
        items: () => [{ name: 'oak_sapling', count: 2 }], blocks: () => [],
        at: (p) => ({ name: 'grass_block', position: p.floored(), boundingBox: 'block', getProperties: () => ({}) }),
        solid: () => true, isWater: () => false, wetNear: () => false,
        placeAt: async () => { placedFar++; },
      };
      const rMem = { spawns: [{ x: 0, y: 72, z: 0, dim: 'overworld' }], spawnTreeLogs: 40, places: {} };
      const rSk = makeSkills(rBody, () => {}, rMem, () => {}, { swarm: null, botName: 'QwenVoyager', role: 'runner' });
      await rSk.replant(new Vec3(200, 72, 200));
      assert.strictEqual(placedFar, 0, 'replant >72 blocks from sparse spawn must keep saplings to bring home instead of planting far away');
    }
  } finally {
    fs.rmSync(tmpSw, { recursive: true, force: true });
  }
  console.log('testNoIdleAndNoScaffoldLoop: PASS');
}

async function testZeroSpinAndTreesPerf() {
  // 1. speedrun.trees(160) stops at radius 64 when >= 12 logs have leaves above, and caps dist <= 128 / lim <= 120 when sparse
  {
    const runPath = require.resolve(path.join(REPO, 'worlds/minecraft/speedrun.js'));
    delete require.cache[runPath];
    const makeRun = require(runPath);
    const blockCalls = [];
    let leafGrid = new Set();
    let logsNear = 15;
    const tBot = {
      username: 'QwenVoyager3',
      entity: { position: new Vec3(0, 70, 0), yaw: 0, onGround: true, effects: [] },
      registry: { blocksByName: { oak_leaves: { id: 18 } }, itemsByName: {}, foodsByName: {} },
      inventory: { items: () => [], slots: [] },
      entities: {},
      blockAt: (p) => (leafGrid.has(`${p.x},${p.y},${p.z}`) ? { name: 'oak_leaves', type: 18 } : { name: 'air', type: 0 }),
    };
    const tBody = {
      bot: tBot, dim: 'overworld', ended: false,
      get pos() { return tBot.entity.position; },
      count: () => 0, items: () => [], check() {}, gate: async () => {},
      blocks: (_names, dist, lim) => {
        blockCalls.push({ dist, lim });
        const out = [];
        for (let i = 0; i < logsNear; i++) {
          const p = new Vec3(10 + i, 70, 0);
          leafGrid.add(`${p.x},${p.y + 1},${p.z}`);
          out.push(p);
        }
        return out;
      },
    };
    const r = makeRun(tBody, {}, () => {}, {}, () => {});
    const dense = r.trees(160);
    assert.strictEqual(dense.length, 15, 'trees(160) should return all 15 nearby logs');
    assert(blockCalls.every((c) => c.dist <= 64), 'trees(160) must stop at radius 64 when >= 12 logs exist: ' + JSON.stringify(blockCalls));

    blockCalls.length = 0;
    leafGrid = new Set();
    logsNear = 3;
    const sparse = r.trees(160);
    assert.strictEqual(sparse.length, 3);
    assert.strictEqual(blockCalls.length, 2, 'sparse trees(160) widens once after radius 64');
    assert.strictEqual(blockCalls[1].dist, 128, 'sparse trees(160) must cap scan radius at 128');
    assert.strictEqual(blockCalls[1].lim, 120, 'sparse trees(160) must cap scan maxCount at 120');
  }

  // 2. worlds/minecraft/index.js unarmed-night guard skips 0s rejection when refuge is claimed by another bot & shelter failed recently
  {
    const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
    const bodyPath = require.resolve(path.join(REPO, 'worlds/minecraft/body.js'));
    const runPath = require.resolve(path.join(REPO, 'worlds/minecraft/speedrun.js'));
    const idxPath = require.resolve(path.join(REPO, 'worlds/minecraft/index.js'));
    const savedCache = {
      body: require.cache[bodyPath],
      run: require.cache[runPath],
      idx: require.cache[idxPath],
    };
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-zspin-'));
    const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-zsw-'));
    try {
      const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager2', 'QwenVoyager3'], log: () => {} });
      swarm.shared.spawns = [{ x: -72, y: 70, z: 195, dim: 'overworld' }];
      swarm.shared.refuge = { x: -72, y: 70, z: 195, dim: 'overworld' };
      assert.strictEqual(swarm.claim('refuge', 'QwenVoyager2', 600000), true);
      const fakeBot = {
        username: 'QwenVoyager3', health: 13, food: 19,
        entity: { position: new Vec3(-77, 76, 184), yaw: 0, onGround: true, effects: [] },
        registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
        inventory: { items: () => [], slots: {}, emptySlotCount: () => 20 },
        entities: {}, pathfinder: { isMoving: () => false, setGoal() {}, stop() {} },
        chat() {}, quit() {}, on() {}, once() {}, tod: () => 18000,
      };
      const fakeBody = {
        bot: fakeBot, ended: false, fighting: false, noPathCount: 0,
        pos: new Vec3(-77, 76, 184), dim: 'overworld', events: [],
        begin() {}, check() {}, gate: async () => {}, wait: async () => {},
        spawnGround: () => ({ x: -72, y: 70, z: 195, dim: 'overworld' }),
        count: () => 0, items: () => [], find: () => null, best: () => null,
        weapon: () => null, armor: () => [], foods: () => [], foodCount: () => 0,
        hostiles: () => [{ id: 1, name: 'zombie', position: new Vec3(-74, 76, 184) }],
        isDay: () => false, roof: () => null, underground: () => false,
        blocks: () => [], at: () => ({ name: 'air', boundingBox: 'empty', position: new Vec3(-77, 76, 184) }),
        isAir: () => true, solid: (p) => p && Math.abs(p.x - (-72)) <= 1 && Math.abs(p.z - 195) <= 1 && p.y >= 69 && p.y <= 72, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
        isProtected: () => false, toolFor: () => null, sealed: () => false,
        outOfWater: async () => {}, tidy: async () => {}, packUp: async () => {},
      };
      require.cache[bodyPath] = {
        id: bodyPath, filename: bodyPath, loaded: true,
        exports: {
          connect: async () => fakeBody,
          goals: { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalNearXZ: class {}, GoalBlock: class {}, GoalGetToBlock: class {}, GoalFollow: class {} },
          Vec3, sleep: async () => {}, withTimeout: (p) => p, FILLER: ['cobblestone', 'dirt'], SIDES: [[1,0],[-1,0],[0,1],[0,-1]], tier: () => 0,
        },
      };
      require.cache[runPath] = {
        id: runPath, filename: runPath, loaded: true,
        exports: () => ({
          setHub() {}, trees: () => [], noteForest() {}, columnSafe: () => true,
          toDiamonds: async () => 'entered_speedrun_diamonds',
          toNether: async () => 'entered_speedrun_nether',
          digDown: async () => {},
        }),
      };
      delete require.cache[idxPath];
      fs.writeFileSync(path.join(tmpDir, 'minecraft.json'), JSON.stringify({
        lives: 84, startedAt: Date.now() - 10000, lifeStartAt: Date.now() - 5000,
        spawns: [{ x: -72, y: 70, z: 195, dim: 'overworld' }],
        refuge: { x: -72, y: 70, z: 195, dim: 'overworld' },
        shelterFailedAt: Date.now() - 10000,
        records: { seeded: true },
      }));
      const makeWorld = require(idxPath);
      const world = makeWorld({ dir: tmpDir, goal: 'test', log: () => {}, botName: 'QwenVoyager3', swarm });
      await Promise.race([world.ready(), new Promise((_, rej) => setTimeout(() => rej(new Error('ready timeout')), 3000))]);

      const srTool = world.tools.find((t) => t.name === 'speedrun');
      const res = await srTool.run({ goal: 'nether' });
      assert(/entered_speedrun_nether/.test(res), 'must NOT throw 0s unarmed-night error when refuge claimed by other and shelter failed recently (got ' + res + ')');

      // Once refuge claim is released, refugeAvail becomes true and night guard directs to use_refuge
      swarm.release('refuge', 'QwenVoyager2');
      await assert.rejects(() => srTool.run({ goal: 'nether' }), /use use_refuge until clear first/);
      fakeBody.ended = true;
    } finally {
      if (savedCache.body) require.cache[bodyPath] = savedCache.body; else delete require.cache[bodyPath];
      if (savedCache.run) require.cache[runPath] = savedCache.run; else delete require.cache[runPath];
      if (savedCache.idx) require.cache[idxPath] = savedCache.idx; else delete require.cache[idxPath];
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(tmpSw, { recursive: true, force: true });
    }
  }
  console.log('testZeroSpinAndTreesPerf: PASS');
}

async function testHitboxAndWheatPickup() {
  const Body = loadBodyClass();
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/farmer.js'))];
  const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));

  const makeFlatBot = (pos) => {
    const ctrl = [], events = new Map();
    let curGoal = null;
    const bt = {
      entity: { position: pos.clone(), yaw: 0, onGround: true, isInWater: false, isCollidedHorizontally: false, effects: [] },
      game: { dimension: 'overworld', difficulty: 'normal' },
      health: 20, oxygenLevel: 20,
      inventory: { items: () => [{ name: 'iron_sword', count: 1 }], slots: {} },
      heldItem: { name: 'iron_sword', count: 1 },
      registry: { blocksByName: {}, itemsByName: { wheat: { name: 'wheat' }, wheat_seeds: { name: 'wheat_seeds' } }, foodsByName: {} },
      entities: {},
      pathfinder: {
        get goal() { return curGoal; },
        setGoal(g) { curGoal = g; },
        stop() { curGoal = null; },
      },
      on(ev, fn) { (events.get(ev) || events.set(ev, []).get(ev)).push(fn); },
      removeListener(ev, fn) { const a = events.get(ev); if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
      setControlState(k, v) { ctrl.push({ k, v }); },
      clearControlStates() { ctrl.push({ k: 'clear', v: true }); },
      lookAt: async (pt) => { bt.entity.yaw = Math.atan2(-(pt.x - bt.entity.position.x), -(pt.z - bt.entity.position.z)); },
      equip: async (it) => { bt.heldItem = it; },
      attack() {},
    };
    return { bt, ctrl };
  };
  const attachFlatGround = (bd) => {
    bd.at = (p) => {
      const f = p.floored();
      if (f.y <= 69) return { name: 'stone', boundingBox: 'block', getProperties: () => ({}) };
      return { name: 'air', boundingBox: 'empty', getProperties: () => ({}) };
    };
  };

  // 1 & 2 & 3: mobBox, mobReachInfo, fight() against large magma_cube & hoglin
  {
    const { bt } = makeFlatBot(new Vec3(0, 70, 0));
    const bd = new Body(bt, () => {}, {});
    attachFlatGround(bd);
    const bigCube = { id: 101, name: 'magma_cube', width: 0.52, height: 0.52, metadata: { 16: 4 }, position: new Vec3(3.4, 70, 0) };
    const box = bd.mobBox(bigCube);
    assert(Math.abs(box.w - 2.08) < 0.01 && Math.abs(box.h - 2.08) < 0.01 && Math.abs(box.halfW - 1.04) < 0.01, 'large magma_cube box must scale to ~2.08: ' + JSON.stringify(box));
    const infoFar = bd.mobReachInfo(bigCube);
    assert(Math.abs(infoFar.bodyGap - 2.06) < 0.02, 'bodyGap at 3.4 must be ~2.06: ' + infoFar.bodyGap);
    assert(infoFar.eyeSurfD < 2.5, 'eyeSurfD to front surface at 3.4 must be <2.5: ' + infoFar.eyeSurfD);

    // At 3.4 from large magma_cube: attacks without walking forward
    {
      const { bt: bt1, ctrl } = makeFlatBot(new Vec3(0, 70, 0));
      const bd1 = new Body(bt1, () => {}, {});
      attachFlatGround(bd1);
      const m = { id: 101, name: 'magma_cube', width: 0.52, height: 0.52, metadata: { 16: 4 }, position: new Vec3(3.4, 70, 0) };
      bt1.entities[m.id] = m;
      let attacks = 0;
      bt1.attack = () => { if (++attacks >= 2) delete bt1.entities[m.id]; };
      await bd1.fight(m, { ms: 2000 });
      assert(attacks >= 1, 'must attack large magma_cube at center dist 3.4');
      assert(!ctrl.some((c) => c.k === 'forward' && c.v === true), 'must NOT walk forward into large magma_cube at dist 3.4');
    }

    // At 2.5 from large magma_cube (bodyGap ~1.16 < 1.8): continuously backpedals & attacks
    {
      const { bt: bt2, ctrl } = makeFlatBot(new Vec3(0, 70, 0));
      const bd2 = new Body(bt2, () => {}, {});
      attachFlatGround(bd2);
      const m = { id: 102, name: 'magma_cube', width: 0.52, height: 0.52, metadata: { 16: 4 }, position: new Vec3(2.5, 70, 0) };
      bt2.entities[m.id] = m;
      let attacks = 0;
      bt2.attack = () => { if (++attacks >= 1) delete bt2.entities[m.id]; };
      await bd2.fight(m, { ms: 2000 });
      assert(attacks >= 1, 'must attack large magma_cube when close');
      assert(ctrl.some((c) => c.k === 'back' && c.v === true), 'must backpedal away from large magma_cube at center dist 2.5');
    }

    // At 2.1 from hoglin (width 1.4 -> halfW 0.7 -> bodyGap 1.1 < 1.5): backpedals & attacks
    {
      const { bt: bt3, ctrl } = makeFlatBot(new Vec3(0, 70, 0));
      const bd3 = new Body(bt3, () => {}, {});
      attachFlatGround(bd3);
      const hMob = { id: 103, name: 'hoglin', width: 1.4, height: 1.4, metadata: [], position: new Vec3(2.1, 70, 0) };
      bt3.entities[hMob.id] = hMob;
      let attacks = 0;
      bt3.attack = () => { if (++attacks >= 1) delete bt3.entities[hMob.id]; };
      await bd3.fight(hMob, { ms: 2000 });
      assert(attacks >= 1, 'must attack hoglin at dist 2.1');
      assert(ctrl.some((c) => c.k === 'back' && c.v === true), 'must backpedal away from hoglin at dist 2.1');
    }
  }

  // 4: _takeDrop / collect on farmland + walkPos + delayed item spawn
  {
    // 4a. Close item on farmland (<= 4.8): direct walk picks up without pathfinder near() and without jumping on farmland
    const { bt, ctrl } = makeFlatBot(new Vec3(0, 72, 0));
    const bd = new Body(bt, () => {}, {});
    bd.at = (p) => {
      const f = p.floored();
      if (f.y <= 71 && f.x === 2 && f.z === 0) return { name: 'farmland', boundingBox: 'block', getProperties: () => ({}) };
      if (f.y <= 71) return { name: f.y === 71 ? 'farmland' : 'stone', boundingBox: 'block', getProperties: () => ({}) };
      return { name: 'air', boundingBox: 'empty', getProperties: () => ({}) };
    };
    const dropA = { id: 201, name: 'item', position: new Vec3(2.4, 71.9375, 0.5), metadata: [] };
    bt.entities[201] = dropA;
    bt.entity.isCollidedHorizontally = true; // even if collided horizontally on farmland, must not jump!
    let nearCalls = 0;
    bd.near = async () => { nearCalls++; };
    const origFwd = bt.setControlState.bind(bt);
    bt.setControlState = (k, v) => {
      origFwd(k, v);
      if (k === 'forward' && v === true) {
        bt.entity.position = new Vec3(2.2, 72, 0.5);
        delete bt.entities[201];
      }
    };
    await bd._takeDrop(dropA, new Map(), new Set(), new Set());
    assert.strictEqual(nearCalls, 0, 'close level item drop must be collected via direct walk without pathfinder near()');
    assert(!ctrl.some((c) => c.k === 'jump' && c.v === true), 'must NOT jump while walking on farmland');

    // 4b. Item on farmland beyond direct-walk threshold (>4.8): near() receives walkPos=(6,72,0) & range 1
    const { bt: bt2 } = makeFlatBot(new Vec3(0, 72, 0));
    const bd2 = new Body(bt2, () => {}, {});
    bd2.at = (p) => {
      const f = p.floored();
      if (f.y === 71) return { name: 'farmland', boundingBox: 'block', getProperties: () => ({}) };
      if (f.y < 71) return { name: 'stone', boundingBox: 'block', getProperties: () => ({}) };
      return { name: 'air', boundingBox: 'empty', getProperties: () => ({}) };
    };
    const dropB = { id: 202, name: 'item', position: new Vec3(6.4, 71.9375, 0.5), metadata: [] };
    bt2.entities[202] = dropB;
    let capturedNear = null;
    bd2.near = async (p, r) => { capturedNear = { x: p.x, y: p.y, z: p.z, r }; delete bt2.entities[202]; };
    await bd2._takeDrop(dropB, new Map(), new Set(), new Set());
    assert.deepStrictEqual(capturedNear, { x: 6, y: 72, z: 0, r: 1 }, 'farmland drop fallback near() must use walkPos y=72 and range=1');

    // 4c. Delayed spawn: item appears after collect()'s 350ms settle pause when recentDigs has a fresh dig
    const { bt: bt3 } = makeFlatBot(new Vec3(0, 72, 0));
    const bd3 = new Body(bt3, () => {}, {});
    bd3.at = bd2.at;
    bd3.recentDigs = [{ p: new Vec3(1, 72, 0), name: 'wheat', at: Date.now() }];
    let pollN = 0, tookId = null;
    const origPick = bd3._pickDrop.bind(bd3);
    bd3._pickDrop = (opts) => {
      pollN++;
      if (pollN === 2) bt3.entities[203] = { id: 203, name: 'item', position: new Vec3(1.5, 72, 0), metadata: [] };
      return origPick(opts);
    };
    bd3._takeDrop = async (d) => { tookId = d.id; delete bt3.entities[d.id]; };
    await bd3.collect(8, 2500);
    assert.strictEqual(tookId, 203, 'collect() must wait once for delayed item spawn after recent dig and pick it up');
  }

  // 5: farmer.harvestAndBonemeal calls body.collect after cluster 1 BEFORE walking to cluster 2
  {
    const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-hmc-'));
    let tNow = 9000000;
    const origNow = Date.now;
    Date.now = () => tNow;
    try {
      const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
      const grid = new Map();
      const setB = (x, y, z, name, age = null) => grid.set(`${x},${y},${z}`, {
        name, position: new Vec3(x, y, z),
        boundingBox: /^(air|wheat)$/.test(name) ? 'empty' : 'block',
        getProperties: () => (age != null ? { age } : {}),
      });
      setB(1, 71, 0, 'farmland'); setB(1, 72, 0, 'wheat', 7);
      setB(15, 71, 0, 'farmland'); setB(15, 72, 0, 'wheat', 7);
      const getB = (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', position: p.floored(), boundingBox: 'empty', getProperties: () => ({}) };
      const events = [];
      const inv = [{ name: 'wooden_sword', count: 1 }, { name: 'stone_hoe', count: 1 }, { name: 'wooden_pickaxe', count: 1 }];
      const fBot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
      };
      const fBody = {
        bot: fBot, dim: 'overworld', ended: false, get pos() { return fBot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => inv, count: () => 0, find: () => null, weapon: () => inv[0], best: () => inv[2], foodCount: () => 0,
        hostiles: () => [], isDay: () => true, underground: () => false,
        at: getB, solid: (p) => getB(p).boundingBox === 'block', isAir: (p) => getB(p).name === 'air',
        isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { events.push(`near:${p.x}`); fBot.entity.position = p.clone(); },
        dig: async (blk) => { events.push(`dig:${blk.position.x}`); setB(blk.position.x, blk.position.y, blk.position.z, 'air'); },
        collect: async (_d, _m, o) => { events.push(`collect:${(o?.points || []).map((q) => q.x).join(',')}`); },
        equip: async () => {}, outOfWater: async () => {}, goto: async () => {},
      };
      const mem = { ledger: [], farmChests: [], places: {} };
      swarm.bindSharedMem(mem);
      const est = { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], patchSpawn: async () => {}, plantHome: async () => {}, getDown: async () => {}, spawnTreeLogs: () => 200, spawnWheatCount: () => 0 };
      const farmer = makeFarmer(fBody, { obtain: async () => {}, fillBucket: async () => {} }, est, null, () => {}, mem, () => {}, { swarm, botName: 'QwenVoyager2' });
      await farmer.tendEstate();
      const idxDig1 = events.indexOf('dig:1');
      const idxCollect1 = events.indexOf('collect:1');
      const idxNear15 = events.indexOf('near:15');
      assert(idxDig1 >= 0 && idxCollect1 > idxDig1 && idxNear15 > idxCollect1, 'harvestAndBonemeal must collect cluster 1 before walking to cluster 2: ' + JSON.stringify(events));
    } finally {
      Date.now = origNow;
      fs.rmSync(tmpSw, { recursive: true, force: true });
    }
  }

  // 6: Source check for farmland exclusionAreasStep < 100 in body.js
  {
    const bodySrc = fs.readFileSync(path.join(REPO, 'worlds/minecraft/body.js'), 'utf8');
    assert(/x\.name === 'farmland' \? 12/.test(bodySrc), 'body.js must set farmland exclusionAreasStep < 100 (12)');
  }

  console.log('testHitboxAndWheatPickup: PASS');
}

async function testWaterShoreUnstickAndBoots() {
  const Body = loadBodyClass();
  let tNow = 12000000;
  const origNow = Date.now;
  const origSetTimeout = global.setTimeout;
  Date.now = () => tNow;
  global.setTimeout = (fn, ms, ...args) => { tNow += ms; return origSetTimeout(fn, 0, ...args); };
  try {
    // 1. outOfWater(true) detects bobbing over water at y=63.01 (water at y=62) & bails within 10s cap
    {
      const logs = [];
      const bt = {
        entity: { position: new Vec3(-66, 63.01, 212), onGround: false, yaw: 0, effects: [] },
        game: { dimension: 'overworld' },
        registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
        health: 20, oxygenLevel: 20, inventory: { items: () => [], slots: [] },
        pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => null },
        findBlocks: () => [],
        blockAt: (p) => {
          const f = p.floored();
          if (f.x === -66 && f.y === 62 && f.z === 212) return { name: 'water', boundingBox: 'empty', position: f, getProperties: () => ({ level: 0 }) };
          if (f.y <= 61 || Math.abs(f.x - (-66)) >= 1 || Math.abs(f.z - 212) >= 1) return { name: 'bedrock', boundingBox: 'block', position: f, digTime: () => Infinity };
          return { name: 'air', boundingBox: 'empty', position: f, getProperties: () => ({}) };
        },
        lookAt: async () => {}, look: async () => {}, setControlState() {}, clearControlStates() {},
      };
      const bd = new Body(bt, (m) => logs.push(m), {});
      const startMs = tNow;
      await bd.outOfWater(true);
      const elapsed = tNow - startMs;
      assert(!logs.some((l) => /reached land/.test(l)), 'surface bobbing at y=63.01 over water must NOT report reached land: ' + JSON.stringify(logs));
      assert(logs.some((l) => /no progress for 10s/.test(l)), 'outOfWater(true) must hit 10s no-progress cap: ' + JSON.stringify(logs));
      assert(elapsed <= 20000, 'outOfWater(true) must bail quickly instead of 120s loop (elapsed=' + elapsed + ')');
    }

    // 2. goto() with noPathCount > 3 on dry land beside water steps ONLY to dry land, NEVER into stillWater
    {
      const logs = [];
      let gotoCall = 0;
      const bt = {
        entity: { position: new Vec3(-66, 63, 210), onGround: true, yaw: 0, effects: [] },
        game: { dimension: 'overworld' },
        registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
        health: 20, oxygenLevel: 20, inventory: { items: () => [], slots: [] }, entities: {},
        pathfinder: {
          movements: { allowSprinting: true, allow1by1towers: false, scafoldingBlocks: [] },
          goto: async () => { gotoCall++; },
          setGoal() {}, stop() {}, bestHarvestTool: () => null,
        },
        blockAt: (p) => {
          const f = p.floored();
          // Dry land ONLY at current (-66, 62, 210) and west neighbor (-67, 62, 210); the other 3 sides are lake water!
          if ((f.x === -66 && f.z === 210 && f.y <= 62) || (f.x === -67 && f.z === 210 && f.y <= 62)) {
            return { name: 'grass_block', boundingBox: 'block', position: f, digTime: () => 500 };
          }
          if (f.y <= 62) return { name: 'water', boundingBox: 'empty', position: f, getProperties: () => ({ level: 0 }) };
          return { name: 'air', boundingBox: 'empty', position: f, getProperties: () => ({}) };
        },
        lookAt: async (pt) => { bt.entity.yaw = Math.atan2(-(pt.x - bt.entity.position.x), -(pt.z - bt.entity.position.z)); },
        setControlState: (k, v) => {
          if (k === 'forward' && v === true) {
            const f = bt.entity.position.offset(-Math.sin(bt.entity.yaw), 0, -Math.cos(bt.entity.yaw)).floored();
            bt.entity.position = f;
          }
        },
        clearControlStates() {},
      };
      const bd = new Body(bt, (m) => logs.push(m), {});
      bd.noPathSpot = new Vec3(-66, 63, 210);
      bd.noPathCount = 4;
      const goal = { isEnd: (f) => f.x === -67 && f.z === 210 };
      await bd.goto(goal, 10000);
      assert(gotoCall >= 1, 'goto must run');
      assert(logs.some((l) => /stepping to \(-67, 63, 210\)/.test(l)), 'must step ONLY onto dry (-67, 63, 210), never into water: ' + JSON.stringify(logs));
      assert(!logs.some((l) => /water/.test(l)), 'must never step into water when unsticking on land');
    }
  } finally {
    Date.now = origNow;
    global.setTimeout = origSetTimeout;
  }

  // 3. index.js suggest() skips redundant obtain iron_boots when wearing or holding golden_boots
  {
    const bodyPath = require.resolve(path.join(REPO, 'worlds/minecraft/body.js'));
    const runPath = require.resolve(path.join(REPO, 'worlds/minecraft/speedrun.js'));
    const idxPath = require.resolve(path.join(REPO, 'worlds/minecraft/index.js'));
    const saved = { body: require.cache[bodyPath], run: require.cache[runPath], idx: require.cache[idxPath] };
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-gboots-'));
    try {
      const armorInv = [];
      const fakeBot = {
        username: 'QwenVoyager', health: 18, food: 18,
        entity: { position: new Vec3(0, 70, 0), yaw: 0, onGround: true, effects: [] },
        registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
        inventory: {
          items: () => armorInv,
          slots: { 5: { name: 'iron_helmet' }, 6: { name: 'iron_chestplate' }, 7: { name: 'iron_leggings' }, 8: { name: 'golden_boots' }, 45: { name: 'shield' } },
          emptySlotCount: () => 20,
        },
        entities: {}, pathfinder: { isMoving: () => false, setGoal() {}, stop() {} },
        chat() {}, quit() {}, on() {}, once() {}, tod: () => 6000,
      };
      const fakeBody = {
        bot: fakeBot, ended: false, fighting: false, noPathCount: 0,
        pos: new Vec3(0, 70, 0), dim: 'overworld', events: [],
        begin() {}, check() {}, gate: async () => {}, wait: async () => {}, spawnGround: () => ({ x: 0, y: 70, z: 0, dim: 'overworld' }),
        count: (n) => (n === 'cobblestone' ? 64 : 0),
        items: () => [{ name: 'shield' }, { name: 'iron_helmet' }, { name: 'iron_chestplate' }, { name: 'iron_leggings' }, { name: 'golden_boots' }, { name: 'cobblestone', count: 64 }],
        find: () => null, best: () => ({ name: 'diamond_pickaxe' }), weapon: () => ({ name: 'iron_sword' }),
        armor: () => ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'golden_boots'],
        foods: () => [{ name: 'bread' }], foodCount: () => 10,
        hostiles: () => [], isDay: () => true, roof: () => null, underground: () => false,
        blocks: () => [], at: () => ({ name: 'air', boundingBox: 'empty' }),
        isAir: () => true, solid: () => false, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
        isProtected: () => false, toolFor: () => null, sealed: () => false,
        outOfWater: async () => {}, tidy: async () => {}, packUp: async () => {},
      };
      require.cache[bodyPath] = {
        id: bodyPath, filename: bodyPath, loaded: true,
        exports: {
          connect: async () => fakeBody,
          goals: { GoalNear: class {}, GoalNearXZ: class {}, GoalBlock: class {}, GoalGetToBlock: class {}, GoalFollow: class {} },
          Vec3, sleep: async () => {}, withTimeout: (p) => p, FILLER: ['cobblestone'], SIDES: [[1,0],[-1,0],[0,1],[0,-1]], tier: () => 2,
        },
      };
      require.cache[runPath] = { id: runPath, filename: runPath, loaded: true, exports: () => ({ setHub() {}, trees: () => [], noteForest() {}, columnSafe: () => true }) };
      delete require.cache[idxPath];
      fs.writeFileSync(path.join(tmpDir, 'minecraft.json'), JSON.stringify({
        lives: 419, startedAt: Date.now() - 10000, lifeStartAt: Date.now() - 5000,
        spawns: [{ x: 0, y: 70, z: 0, dim: 'overworld' }],
        reached: ['wood', 'stone_pickaxe', 'iron', 'iron_pickaxe', 'diamond', 'diamond_pickaxe', 'nether', 'fortress'],
        hub: { x: 0, y: -50, z: 0, dim: 'overworld' },
        records: { seeded: true },
      }));
      const makeWorld = require(idxPath);
      const world = makeWorld({ dir: tmpDir, goal: 'test', log: () => {}, botName: 'QwenVoyager' });
      await Promise.race([world.ready(), new Promise((_, rej) => setTimeout(() => rej(new Error('ready timeout')), 3000))]);
      const s = world.suggest();
      assert(!(s.name === 'obtain' && s.args?.item === 'iron_boots'), 'must NOT ask for iron_boots when wearing golden_boots: ' + JSON.stringify(s));
      fakeBody.ended = true;
    } finally {
      if (saved.body) require.cache[bodyPath] = saved.body; else delete require.cache[bodyPath];
      if (saved.run) require.cache[runPath] = saved.run; else delete require.cache[runPath];
      if (saved.idx) require.cache[idxPath] = saved.idx; else delete require.cache[idxPath];
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  console.log('testWaterShoreUnstickAndBoots: PASS');
}

async function testFullInventoryPickupAndChestRecovery() {
  const Body = loadBodyClass();
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  let tNow = 14000000;
  const origNow = Date.now;
  const origSetTimeout = global.setTimeout;
  Date.now = () => tNow;
  global.setTimeout = (fn, ms, ...args) => { tNow += ms; return origSetTimeout(fn, 0, ...args); };

  try {
    // Helper to build a 36-slot inventory harness
    const makeInvHarness = () => {
      const inv = [
        { name: 'diamond_pickaxe', count: 1, type: 1, slot: 0 },
        { name: 'tuff', count: 64, type: 2, slot: 1 },
        { name: 'andesite', count: 2, type: 3, slot: 2 },
      ];
      for (let s = 3; s < 36; s++) inv.push({ name: 'cobbled_deepslate', count: 64, type: 4, slot: s });
      const ids = { diamond_pickaxe: 1, tuff: 2, andesite: 3, cobbled_deepslate: 4, oak_log: 5, spruce_log: 6, oak_planks: 7, chest: 8, crafting_table: 9 };
      return { inv, ids };
    };

    // 1. _takeDrop on spruce_log when inventory is 36/36 full temporarily tosses 2 junk/cap-0 stacks and picks up spruce_log
    {
      const { inv, ids } = makeInvHarness();
      const entities = {};
      let nextEnt = 500;
      const logs = [];
      const bt = {
        entity: { position: new Vec3(0, 72, 0), onGround: true, yaw: 0, isInWater: false, isCollidedHorizontally: false, effects: [] },
        game: { dimension: 'overworld' },
        health: 20, oxygenLevel: 20,
        registry: { itemsByName: Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, { id, name: k, stackSize: 64 }])), items: Object.fromEntries(Object.entries(ids).map(([k, id]) => [id, { id, name: k, stackSize: 64 }])), blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => Math.max(0, 36 - inv.length) },
        entities,
        pathfinder: { goal: null, setGoal(g) { this.goal = g; }, stop() { this.goal = null; }, bestHarvestTool: () => null },
        blockAt: (p) => (p.floored().y <= 71 ? { name: 'stone', boundingBox: 'block', position: p.floored() } : { name: 'air', boundingBox: 'empty', position: p.floored() }),
        look: async (yaw) => { bt.entity.yaw = yaw; },
        lookAt: async (pt) => { bt.entity.yaw = Math.atan2(-(pt.x - bt.entity.position.x), -(pt.z - bt.entity.position.z)); },
        tossStack: async (it) => {
          const idx = inv.indexOf(it);
          if (idx >= 0) inv.splice(idx, 1);
          const eid = ++nextEnt;
          entities[eid] = { id: eid, name: 'item', position: bt.entity.position.offset(-Math.sin(bt.entity.yaw) * 2, 0, -Math.cos(bt.entity.yaw) * 2), metadata: [{ itemId: it.type }], getDroppedItem: () => ({ name: it.name, type: it.type }) };
        },
        setControlState: (k, v) => {
          if (k === 'forward' && v === true && entities[301]) {
            bt.entity.position = bt.entity.position.offset(-Math.sin(bt.entity.yaw) * 0.6, 0, -Math.cos(bt.entity.yaw) * 0.6);
            if (bt.entity.position.distanceTo(entities[301].position) < 1.0 && inv.length < 36) {
              inv.push({ name: 'spruce_log', count: 1, type: ids.spruce_log, slot: inv.length });
              delete entities[301];
            }
          }
        },
        clearControlStates() {},
      };
      const spruceDrop = { id: 301, name: 'item', position: new Vec3(2, 72, 0), metadata: [{ itemId: ids.spruce_log }], getDroppedItem: () => ({ name: 'spruce_log', type: ids.spruce_log }) };
      entities[301] = spruceDrop;
      const bd = new Body(bt, (m) => logs.push(m), {});
      await bd._takeDrop(spruceDrop, new Map(), new Set(), new Set());
      assert(inv.some((i) => i.name === 'spruce_log'), 'full pack must pick up spruce_log after temporarily tossing junk: ' + JSON.stringify(logs));
      assert(!inv.some((i) => i.name === 'tuff'), 'tuff must be temporarily dropped');
      assert(bd._tempDropped.length === 2, '_tempDropped must record both temporarily tossed stacks');
    }

    { /* the junk rule for spawn eggs once put the dragon egg into a chest in the End */
      const J = eval(require('fs').readFileSync(require('path').join(__dirname, '../worlds/minecraft/body.js'), 'utf8').match(/^const JUNK = (\/.*\/);/m)[1]);
      for (const n of ['dragon_egg', 'dragon_head', 'elytra', 'nether_star']) assert(!J.test(n), `${n} must never count as junk`);
      assert(J.test('egg') && J.test('turtle_egg') && J.test('poppy'), 'junk stays junk');
    }

    // 2. End-to-end makeChest() (skills.js) + tidy() (body.js): frees slots, gets logs, crafts chest, places chest, deposits items, collects & deposits temp junk too
    {
      const { inv, ids } = makeInvHarness();
      const entities = {};
      const chestStore = [];
      const grid = new Map();
      const setB = (x, y, z, name) => grid.set(`${x},${y},${z}`, { name, type: ids[name] || 99, position: new Vec3(x, y, z), boundingBox: /^(air|oak_leaves)$/.test(name) ? 'empty' : 'block', digTime: () => 200 });
      for (let x = -4; x <= 6; x++) for (let z = -4; z <= 4; z++) setB(x, 71, z, 'stone');
      setB(3, 72, 0, 'oak_log'); setB(3, 73, 0, 'oak_log'); setB(3, 74, 0, 'oak_leaves');
      setB(2, 72, 1, 'crafting_table');
      let nextEnt = 600;
      const logs = [];
      const bt = {
        username: 'QwenVoyager4',
        entity: { position: new Vec3(0, 72, 0), onGround: true, yaw: 0, isInWater: false, isCollidedHorizontally: false, effects: [] },
        game: { dimension: 'overworld' },
        health: 20, oxygenLevel: 20,
        registry: {
          itemsByName: Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, { id, name: k, stackSize: 64 }])),
          items: Object.fromEntries(Object.entries(ids).map(([k, id]) => [id, { id, name: k, stackSize: 64 }])),
          blocksByName: { oak_log: { id: ids.oak_log }, oak_leaves: { id: ids.oak_leaves }, crafting_table: { id: ids.crafting_table }, chest: { id: ids.chest } },
          foodsByName: {},
        },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => Math.max(0, 36 - inv.length), firstEmptyInventorySlot: () => null },
        entities,
        pathfinder: { goal: null, setGoal(g) { this.goal = g; }, stop() { this.goal = null; }, bestHarvestTool: () => null, goto: async () => {} },
        blockAt: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: p.floored().y <= 71 ? 'stone' : 'air', position: p.floored(), boundingBox: p.floored().y <= 71 ? 'block' : 'empty' },
        digTime: () => 200,
        findBlocks: ({ matching, maxDistance }) => [...grid.values()].filter((b) => matching.includes(b.type) && b.position.distanceTo(bt.entity.position) <= maxDistance).map((b) => b.position.clone()),
        look: async (yaw) => { bt.entity.yaw = yaw; },
        lookAt: async () => {},
        equip: async () => {},
        setControlState() {},
        clearControlStates() {},
        _syncWindow: async () => {},
        tossStack: async (it) => {
          const idx = inv.indexOf(it);
          if (idx >= 0) inv.splice(idx, 1);
          const eid = ++nextEnt;
          entities[eid] = { id: eid, name: 'item', position: bt.entity.position.clone(), metadata: [{ itemId: it.type }], getDroppedItem: () => ({ name: it.name, type: it.type }) };
        },
        dig: async (blk) => {
          if (blk.name === 'oak_log') {
            const ex = inv.find((i) => i.name === 'oak_log' && i.count <= 62);
            if (ex) ex.count += 2;
            else inv.push({ name: 'oak_log', count: 2, type: ids.oak_log, slot: inv.length + 50 });
          }
          setB(blk.position.x, blk.position.y, blk.position.z, 'air');
        },
        recipesAll: (id) => {
          if (id === ids.oak_planks) return [{ result: { id: ids.oak_planks, count: 4 }, delta: [{ id: ids.oak_log, count: -1 }, { id: ids.oak_planks, count: 4 }], requiresTable: false }];
          if (id === ids.chest) return [{ result: { id: ids.chest, count: 1 }, delta: [{ id: ids.oak_planks, count: -8 }, { id: ids.chest, count: 1 }], requiresTable: true }];
          return [];
        },
        recipesFor: (id) => {
          if (id === ids.oak_planks && inv.some((i) => i.name === 'oak_log')) return [{ result: { id: ids.oak_planks, count: 4 }, requiresTable: false }];
          if (id === ids.chest && inv.filter((i) => i.name === 'oak_planks').reduce((a, i) => a + i.count, 0) >= 8) return [{ result: { id: ids.chest, count: 1 }, requiresTable: true }];
          return [];
        },
        craft: async (rec, count) => {
          if (rec.result.id === ids.oak_planks) {
            const l = inv.find((i) => i.name === 'oak_log'); l.count -= count; if (l.count <= 0) inv.splice(inv.indexOf(l), 1);
            inv.push({ name: 'oak_planks', count: count * 4, type: ids.oak_planks, slot: inv.length + 60 });
          } else if (rec.result.id === ids.chest) {
            let need = 8;
            for (const i of [...inv].filter((x) => x.name === 'oak_planks')) {
              const take = Math.min(need, i.count); i.count -= take; need -= take;
              if (i.count <= 0) inv.splice(inv.indexOf(i), 1);
            }
            inv.push({ name: 'chest', count: 1, type: ids.chest, slot: inv.length + 70 });
          }
        },
        openContainer: async () => ({
          containerItems: () => chestStore,
          deposit: async (type, _m, q) => {
            const it = inv.find((x) => x.type === type && x.count > 0);
            if (!it) throw new Error('missing item');
            const take = Math.min(q, it.count);
            it.count -= take;
            if (it.count <= 0) inv.splice(inv.indexOf(it), 1);
            const ex = chestStore.find((x) => x.type === type);
            if (ex) ex.count += take; else chestStore.push({ name: it.name, type, count: take });
          },
          close() {},
        }),
      };
      const bd = new Body(bt, (m) => logs.push(m), { places: {} });
      bd.near = async (p) => { bt.entity.position = p.clone(); };
      bd.goto = async (g) => { if (g?.x != null) bt.entity.position = new Vec3(g.x, g.y, g.z); };
      bd.placeNear = async (name) => {
        if (name === 'chest') {
          const ch = inv.find((x) => x.name === 'chest');
          if (ch) inv.splice(inv.indexOf(ch), 1);
          setB(1, 72, 0, 'chest');
          return bd.at(new Vec3(1, 72, 0));
        }
        return null;
      };
      bd._takeDrop = async (d, _tries, gone) => {
        const it = entities[d.id];
        if (!it || inv.length >= 36) { gone?.add(d.id); return; }
        const drop = it.getDroppedItem();
        inv.push({ name: drop.name, count: drop.name === 'tuff' ? 64 : 2, type: drop.type, slot: inv.length + 80 });
        delete entities[d.id];
      };
      const mem = { places: {} };
      makeSkills(bd, () => {}, mem, () => {}, { swarm: null, botName: 'QwenVoyager4' });
      assert(typeof bd.makeChest === 'function', 'skills must attach body.makeChest');

      await bd.tidy();
      assert(chestStore.some((c) => c.name === 'cobbled_deepslate'), 'chest must receive excess cobbled_deepslate: ' + JSON.stringify(chestStore));
      assert(chestStore.some((c) => c.name === 'tuff' && c.count >= 64), 'chest must receive recovered temporarily dropped tuff: ' + JSON.stringify(chestStore));
      assert(chestStore.some((c) => c.name === 'andesite' && c.count >= 2), 'chest must receive recovered temporarily dropped andesite: ' + JSON.stringify(chestStore));
      assert.strictEqual(bd._tempDropped.length, 0, '_tempDropped must be cleared once recovered & banked');
      assert(inv.length < 36, 'inventory must now have free slots');
    }
  } finally {
    Date.now = origNow;
    global.setTimeout = origSetTimeout;
  }
  console.log('testFullInventoryPickupAndChestRecovery: PASS');
}

async function testFarmerBootstrapAndHills() {
  const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-fbh-'));
  let tNow = 16000000;
  const origNow = Date.now;
  Date.now = () => tNow;
  try {
    const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager', 'QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
  swarm.shared.spawns = [{ x: 0, y: 72, z: 0, dim: 'overworld' }];

    // 1. livePlotCount() returns real live wheat count (12) instead of stale 75-entry ledger & prunes dead entries
    {
      const grid = new Map();
      const setB = (x, y, z, name) => grid.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: /^(air|wheat)$/.test(name) ? 'empty' : 'block', getProperties: () => ({}) });
      for (let x = -20; x <= 20; x++) for (let z = -20; z <= 20; z++) setB(x, 72, z, 'air');
      const ledger = [];
      for (let i = 0; i < 75; i++) {
        const x = (i % 15) + 1, z = Math.floor(i / 15) + 1;
        if (i < 12) { setB(x, 71, z, 'farmland'); setB(x, 72, z, 'wheat'); }
        ledger.push({ x, y: 71, z, dim: 'overworld', plantedAt: tNow - 60000 });
      }
      let saveCount = 0;
      const mem = { ledger, farmChests: [], places: {} };
      const body = {
        bot: { username: 'QwenVoyager2', entity: { position: new Vec3(0, 72, 0) }, inventory: { items: () => [] } },
        dim: 'overworld', pos: new Vec3(0, 72, 0),
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        at: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored() },
      };
      const f = makeFarmer(body, {}, { center: () => new Vec3(0, 72, 0), spawnWheatCount: () => 12 }, null, () => {}, mem, () => { saveCount++; }, { swarm, botName: 'QwenVoyager2' });
      assert.strictEqual(f.livePlotCount(), 12, 'livePlotCount must report actual live wheat count (12), not stale 75');
      assert.strictEqual(mem.ledger.length, 12, 'livePlotCount must prune dead loaded ledger entries');
      assert(saveCount >= 1, 'pruning dead ledger entries must call save()');
    }

    // 2. ensureHomeChestAndRestock() skips empty chest even when wants.sapling > 0, and cools down unreachable chests
    {
      const grid = new Map();
      const setB = (x, y, z, name) => grid.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: name === 'air' ? 'empty' : 'block', light: 15, getProperties: () => ({}) });
      setB(-4, 71, 1, 'chest'); // empty chest
      setB(4, 71, 1, 'chest');  // unreachable chest with stored iron
      let chestNearCalls = 0, openedEmpty = 0;
      const inv = [{ name: 'wooden_hoe', count: 1 }, { name: 'wooden_sword', count: 1 }, { name: 'wooden_pickaxe', count: 1 }];
      const bot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(0, 72, 0), yaw: 0, onGround: true },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
        openContainer: async (blk) => { if (blk.position.x === -4) openedEmpty++; return { containerItems: () => [], close() {} }; },
      };
      const body = {
        bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => inv, count: () => 0, find: () => null, weapon: () => inv[1], best: () => inv[2], foodCount: () => 0,
        hostiles: () => [], isDay: () => true, underground: () => false,
        at: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) },
        solid: (p) => body.at(p).boundingBox === 'block', isAir: (p) => body.at(p).name === 'air',
        isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { if (p.x === 4 || p.x === -4) { chestNearCalls++; throw new Error('no path'); } },
        goto: async () => {}, dig: async () => {}, equip: async () => {}, collect: async () => {}, outOfWater: async () => {},
      };
      const mem = {
        ledger: [], places: {},
        farmChests: [
          { x: -4, y: 71, z: 1, dim: 'overworld', breadCount: 0, stored: { bread: 0, wheat: 0, seeds: 0, sapling: 0, torch: 0, log: 0, iron: 0, coal: 0, cobble: 0, bucket: 0 } },
          { x: 4, y: 71, z: 1, dim: 'overworld', breadCount: 0, stored: { bread: 0, wheat: 0, seeds: 0, sapling: 0, torch: 0, log: 0, iron: 6, coal: 0, cobble: 0, bucket: 0 } },
        ],
      };
      const f = makeFarmer(body, { obtain: async () => {}, fillBucket: async () => {} }, { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], getDown: async () => {}, spawnTreeLogs: () => 50, spawnWheatCount: () => 0 }, null, () => {}, mem, () => {}, { swarm: null, botName: 'QwenVoyager2' });
      await f.tendEstate();
      await f.tendEstate(); // second call within 180s cooldown
      assert.strictEqual(openedEmpty, 0, 'empty chest must be skipped even when wants.sapling > 0');
      assert.strictEqual(chestNearCalls, 1, 'unreachable chest must cool down for 180s instead of retrying every cycle: ' + chestNearCalls);
    }

    // 3. wood_bootstrap falls back to sk.obtain('log') even when trees >= 4, crafts wooden_hoe first in day, & pickBottleneck order
    {
      const grid = new Map();
      const setB = (x, y, z, name) => grid.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: /^(air|oak_leaves)$/.test(name) ? 'empty' : 'block', light: 15, getProperties: () => ({}) });
      for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) { setB(x, 70, z, 'dirt'); setB(x, 71, z, 'air'); }
      for (let i = 0; i < 6; i++) { setB(10 + i * 2, 71, 0, 'oak_log'); setB(10 + i * 2, 70, 0, 'dirt'); }
      const inv = [{ name: 'oak_planks', count: 3, type: 1 }, { name: 'wheat_seeds', count: 2, type: 2 }];
      const ops = [];
      const bot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(0, 71, 0), yaw: 0, onGround: true },
        registry: { itemsByName: { oak_planks: { id: 1 }, wheat_seeds: { id: 2 } }, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
        activateBlock: async () => {},
      };
      const body = {
        bot, dim: 'overworld', ended: false, disableScaffold: false,
        get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => inv.filter((i) => i.count > 0),
        count: (n) => inv.filter((i) => n === 'planks' ? /_planks$/.test(i.name) : n === 'log' ? /_log$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => (n === 'log' ? /_log$/.test(i.name) : i.name === n) && i.count > 0) || null,
        weapon: () => inv.find((i) => /_sword$/.test(i.name)) || null,
        best: (k) => k === 'pickaxe' ? inv.find((i) => /_pickaxe$/.test(i.name)) || null : null,
        foodCount: () => 0, hostiles: () => [], isDay: () => true, underground: () => false,
        at: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) },
        solid: (p) => body.at(p).boundingBox === 'block', isAir: (p) => body.at(p).name === 'air',
        isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { if (p.x >= 10) throw new Error('no path'); },
        goto: async () => {}, dig: async () => {}, equip: async () => {}, collect: async () => {}, outOfWater: async () => {}, blacklist: () => {},
      };
      const sk = {
        obtain: async (item) => {
          ops.push(item);
          if (item === 'log') {
            assert.strictEqual(body.disableScaffold, false, 'sk.obtain("log") fallback must temporarily re-enable scaffold');
            inv.push({ name: 'oak_log', count: 1, type: 3 }); // just enough for 1 craft -> must pick hoe before sword in daytime!
          } else if (item === 'wooden_hoe' && body.count('log') >= 1) {
            inv.find((i) => i.name === 'oak_log').count--;
            inv.push({ name: 'wooden_hoe', count: 1, type: 4 });
          } else if (item === 'wooden_sword' && body.count('log') >= 1) {
            inv.find((i) => i.name === 'oak_log').count--;
            inv.push({ name: 'wooden_sword', count: 1, type: 5 });
          }
        },
        fillBucket: async () => {},
      };
      const mem = { ledger: [], farmChests: [], places: {} };
      const f = makeFarmer(body, sk, { center: () => new Vec3(0, 71, 0), unlit: () => [], spawnHoles: () => [], getDown: async () => {}, spawnTreeLogs: () => 91, spawnWheatCount: () => 0 }, null, () => {}, mem, () => {}, { swarm: null, botName: 'QwenVoyager2' });
      assert.strictEqual(f.pickBottleneck(new Vec3(0, 71, 0)).top.id, 'wood_bootstrap');
      await f.tendEstate();
      assert(ops.includes('log'), 'wood_bootstrap must fall back to sk.obtain("log") when local gatherLocalWood returns 0 even with trees >= 4');
      assert.strictEqual(body.disableScaffold, false, 'disableScaffold restored at end of tendEstate');
      assert(ops.includes('wooden_hoe'), 'wooden_hoe must be crafted immediately when daytime wood arrives: ' + JSON.stringify(ops));
      const hoeIdx = ops.indexOf('wooden_hoe'), swdIdx = ops.indexOf('wooden_sword');
      assert(swdIdx === -1 || hoeIdx < swdIdx, 'daytime ensureGear must prioritize wooden_hoe over wooden_sword: ' + JSON.stringify(ops));
      if (body.count('log') < 10) {
        const held = inv.find((i) => i.name === 'oak_log');
        if (held) held.count = 10; else inv.push({ name: 'oak_log', count: 10, type: 3 });
      }
      assert.strictEqual(f.pickBottleneck(new Vec3(0, 71, 0)).top.id, 'plant_seeds', 'next bottleneck with seeds & hoe must be plant_seeds (even if pick missing)');
      inv.find((i) => i.name === 'wheat_seeds').count = 0;
      inv.push({ name: 'wooden_sword', count: 1, type: 5 }, { name: 'wooden_pickaxe', count: 1, type: 6 });
      assert.ok(body.count('log') >= 10, 'farmer near trees must restock to 10 logs: ' + body.count('log'));
      assert.strictEqual(f.pickBottleneck(new Vec3(0, 71, 0)).top.id, 'water_well', 'missing water_well (89 with pick) must outrank expand_farm (87) / dark_lighting / perimeter_fort');
    }

    // 3b. Geared farmer with under 5 logs and nearby trees restocks to 10
    {
      const grid = new Map();
      const setB = (x, y, z, name) => grid.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: name === 'air' ? 'empty' : 'block', light: 15, getProperties: () => ({}) });
      for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) { setB(x, 70, z, 'dirt'); setB(x, 71, z, 'air'); }
      for (let i = 0; i < 12; i++) { setB(8, 71 + (i % 4), i, 'oak_log'); setB(8, 70, i, 'dirt'); }
      const inv = [
        { name: 'wooden_hoe', count: 1, type: 1 }, { name: 'wooden_sword', count: 1, type: 2 }, { name: 'wooden_pickaxe', count: 1, type: 3 },
        { name: 'oak_log', count: 3, type: 4 }, { name: 'wheat_seeds', count: 4, type: 5 },
      ];
      const bot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(0, 71, 0), yaw: 0, onGround: true },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
      };
      const body = {
        bot, dim: 'overworld', ended: false, disableScaffold: false,
        get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => inv.filter((i) => i.count > 0),
        count: (n) => inv.filter((i) => n === 'planks' ? /_planks$/.test(i.name) : n === 'log' ? /_(log|stem)$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => (n === 'log' ? /_(log|stem)$/.test(i.name) : i.name === n) && i.count > 0) || null,
        weapon: () => inv.find((i) => /_sword$/.test(i.name)) || null,
        best: (k) => k === 'pickaxe' ? inv.find((i) => /_pickaxe$/.test(i.name)) || null : null,
        foodCount: () => 0, hostiles: () => [], isDay: () => true, underground: () => false,
        at: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) },
        solid: (p) => body.at(p).boundingBox === 'block', isAir: (p) => body.at(p).name === 'air',
        isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async () => {}, goto: async () => {},
        dig: async (blk) => { const p = blk.position; grid.set(`${p.x},${p.y},${p.z}`, { name: 'air', boundingBox: 'empty', position: p }); },
        equip: async () => {}, collect: async () => {
          const logs = inv.find((i) => i.name === 'oak_log');
          if (logs && logs.count < 10) logs.count = Math.min(10, logs.count + 1);
        },
        outOfWater: async () => {}, blacklist: () => {},
      };
      const obtained = [];
      const f = makeFarmer(body, {
        obtain: async (item, n) => {
          obtained.push([item, n]);
          if (item === 'log') {
            const logs = inv.find((i) => i.name === 'oak_log');
            if (logs) logs.count = Math.max(logs.count, Number(n) || 10);
          }
        },
        fillBucket: async () => {},
      }, { center: () => new Vec3(0, 71, 0), unlit: () => [], spawnHoles: () => [], getDown: async () => {}, spawnTreeLogs: () => 91, spawnWheatCount: () => 8 }, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm: null, botName: 'QwenVoyager2' });
      assert.strictEqual(f.pickBottleneck(new Vec3(0, 71, 0)).ranked.some((j) => j.id === 'wood_bootstrap'), true, 'geared farmer under 5 logs near trees must rank wood_bootstrap');
      await f.tendEstate();
      assert.ok(body.count('log') >= 10, 'farmer under 5 wood near trees must gather to at least 10: ' + body.count('log') + ' ops=' + JSON.stringify(obtained));
      const dumped = [];
      body.find = (n) => inv.find((i) => (n === 'log' ? /_(log|stem)$/.test(i.name) : i.name === n) && i.count > 0) || null;
      bot.openContainer = async () => ({
        containerItems: () => dumped,
        deposit: async (type, _meta, qty) => {
          const it = inv.find((i) => i.type === type);
          if (!it) return;
          it.count -= qty;
          dumped.push({ name: it.name, count: qty, type });
        },
        close() {},
      });
      const chestGridName = 'chest';
      body.at = (p) => {
        const k = `${p.floored().x},${p.floored().y},${p.floored().z}`;
        if (p.floored().x === 1 && p.floored().y === 71 && p.floored().z === 0) return { name: chestGridName, boundingBox: 'block', position: p.floored(), light: 15, getProperties: () => ({}) };
        return grid.get(k) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) };
      };
      body.near = async () => {};
      const memKeep = { ledger: [], farmChests: [{ x: 1, y: 71, z: 0, dim: 'overworld', stored: { log: 0, bread: 0, wheat: 0, seeds: 0, torch: 0, iron: 0, coal: 0, cobble: 0, bucket: 0 } }], places: {} };
      const fKeep = makeFarmer(body, { obtain: async () => {}, fillBucket: async () => {} }, { center: () => new Vec3(0, 71, 0), unlit: () => [], spawnHoles: () => [], getDown: async () => {}, spawnTreeLogs: () => 91, spawnWheatCount: () => 8 }, null, () => {}, memKeep, () => {}, { swarm: null, botName: 'QwenVoyager2' });
      await fKeep.tendEstate();
      assert.ok(body.count('log') >= 10, 'farmer must keep holding at least 10 logs after storing: ' + body.count('log'));
    }

    // 4. expandFarmland() plants empty farmland without a hoe, tills hillside dy=+1 above water, & fills 1 bucket without 2x2 well
    {
      // 4a: plant empty farmland with NO hoe
      const gridA = new Map();
      const setA = (x, y, z, name) => gridA.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: /^(air|wheat)$/.test(name) ? 'empty' : 'block', light: 15, getProperties: () => ({}) });
      setA(1, 70, 0, 'farmland'); setA(1, 71, 0, 'air');
      const invA = [{ name: 'wheat_seeds', count: 2, type: 2 }, { name: 'wooden_sword', count: 1 }, { name: 'wooden_pickaxe', count: 1 }, { name: 'oak_log', count: 4 }];
      const botA = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(0, 71, 0), yaw: 0, onGround: true },
        registry: { itemsByName: { wheat_seeds: { id: 2 } }, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => invA, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
        activateBlock: async (b) => { setA(b.position.x, b.position.y + 1, b.position.z, 'wheat'); invA[0].count--; },
      };
      const bodyA = {
        bot: botA, dim: 'overworld', ended: false, get pos() { return botA.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => invA.filter((i) => i.count > 0), count: (n) => invA.filter((i) => n === 'log' ? /_log$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => invA.find((i) => i.name === n && i.count > 0) || null,
        weapon: () => invA[1], best: () => invA[2], foodCount: () => 0, hostiles: () => [], isDay: () => true, underground: () => false,
        at: (p) => gridA.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) },
        solid: (p) => bodyA.at(p).boundingBox === 'block', isAir: (p) => bodyA.at(p).name === 'air',
        isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...gridA.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { botA.entity.position = p.offset(0, 1, 0); }, goto: async () => {}, dig: async () => {}, equip: async () => {}, collect: async () => {}, outOfWater: async () => {},
      };
      const fA = makeFarmer(bodyA, { obtain: async () => {}, fillBucket: async () => {} }, { center: () => new Vec3(0, 71, 0), unlit: () => [], spawnHoles: () => [], getDown: async () => {}, spawnTreeLogs: () => 200, spawnWheatCount: () => 0 }, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm: null, botName: 'QwenVoyager2' });
      await fA.tendEstate();
      assert.strictEqual(bodyA.at(new Vec3(1, 71, 0)).name, 'wheat', 'must plant empty farmland even without a hoe');

      // 4b + 4c: hillside dy=+1 above lake water + 1-bucket irrigateNextHole without 2x2 well
      const gridB = new Map();
      const setB = (x, y, z, name) => gridB.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: /^(air|wheat|water)$/.test(name) ? 'empty' : 'block', light: 15, getProperties: () => ({}) });
      setB(0, 70, 0, 'stone'); setB(0, 71, 0, 'water'); // water at y=71
      setB(2, 71, 0, 'stone'); setB(2, 72, 0, 'grass_block'); // hillside dirt/grass at y=72 (dy=+1!)
      // Irrigable pocket on hill at (-18, 72, 0) surrounded by grass_block
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) { setB(-18 + dx, 71, dz, 'stone'); setB(-18 + dx, 72, dz, 'grass_block'); }
      const invB = [
        { name: 'wooden_hoe', count: 1, type: 4 }, { name: 'wooden_sword', count: 1, type: 5 }, { name: 'wooden_pickaxe', count: 1, type: 6 },
        { name: 'oak_log', count: 4, type: 7 }, { name: 'wheat_seeds', count: 6, type: 2 }, { name: 'bucket', count: 1, type: 8 },
      ];
      let fillBucketCalls = 0, lastLook = null;
      const botB = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(1, 72, 0), yaw: 0, onGround: true },
        registry: { itemsByName: { wheat_seeds: { id: 2 }, bucket: { id: 8 }, water_bucket: { id: 9 } }, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => invB, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async (pt) => { lastLook = pt; },
        activateItem: () => {
          if (botB.heldItem?.name === 'water_bucket' && lastLook) {
            const f = lastLook.floored(); setB(f.x, f.y, f.z, 'water');
            const wb = invB.find((i) => i.name === 'water_bucket'); if (wb) wb.count--;
          }
        },
        activateBlock: async (b) => {
          if (botB.heldItem?.name === 'wooden_hoe') setB(b.position.x, b.position.y, b.position.z, 'farmland');
          else if (botB.heldItem?.name === 'wheat_seeds') { setB(b.position.x, b.position.y + 1, b.position.z, 'wheat'); invB.find((i) => i.name === 'wheat_seeds').count--; }
        },
      };
      const bodyB = {
        bot: botB, dim: 'overworld', ended: false, get pos() { return botB.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => invB.filter((i) => i.count > 0), count: (n) => invB.filter((i) => n === 'log' ? /_log$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => invB.find((i) => i.name === n && i.count > 0) || null,
        weapon: () => invB[1], best: () => invB[2], foodCount: () => 0, hostiles: () => [], isDay: () => true, underground: () => false,
        at: (p) => gridB.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) },
        solid: (p) => bodyB.at(p).boundingBox === 'block', isAir: (p) => bodyB.at(p).name === 'air',
        isWater: (p) => bodyB.at(p).name === 'water', wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...gridB.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { botB.entity.position = p.offset(0, 1, 0); }, goto: async (g) => { if (g?.x != null) botB.entity.position = new Vec3(g.x, g.y, g.z); },
        dig: async (b) => setB(b.position.x, b.position.y, b.position.z, 'air'), equip: async (it) => { botB.heldItem = it; }, collect: async () => {}, outOfWater: async () => {},
      };
      const skB = {
        obtain: async () => {},
        fillBucket: async () => {
          fillBucketCalls++;
          const b = invB.find((i) => i.name === 'bucket');
          if (b && b.count > 0) { b.count--; invB.push({ name: 'water_bucket', count: 1, type: 9 }); }
        },
      };
      const fB = makeFarmer(bodyB, skB, { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], getDown: async () => {}, spawnTreeLogs: () => 200, spawnWheatCount: () => 0 }, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm: null, botName: 'QwenVoyager2' });
      await fB.tendEstate();
      const plantedB = [...gridB.values()].filter((b) => b.name === 'wheat').length;
      assert(plantedB >= 6, 'must spread water and plant all 6 seeds on hydrated hillside plots (planted ' + plantedB + ')');
      assert(fillBucketCalls >= 1, 'must fill single empty bucket even without 2x2 well');
      assert([...gridB.values()].some((b) => b.name === 'water' && b.position.x <= -16), 'irrigateNextHole must pour new water hole on unirrigated hillside');
    }

    // 5 & 6. Skybridge overhang guard in index.js (runner at y=64, farmer at y=71 vs center.y=74) & surface() plank guard at y>=56
    {
      const bodyPath = require.resolve(path.join(REPO, 'worlds/minecraft/body.js'));
      const runPath = require.resolve(path.join(REPO, 'worlds/minecraft/speedrun.js'));
      const idxPath = require.resolve(path.join(REPO, 'worlds/minecraft/index.js'));
      const saved = { body: require.cache[bodyPath], run: require.cache[runPath], idx: require.cache[idxPath] };
      const rDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-sky-r-'));
      try {
        const fakeBot = {
          username: 'QwenVoyager', health: 20, food: 20,
          entity: { position: new Vec3(-38, 64, 292), yaw: 0, onGround: true, effects: [] },
          registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
          inventory: { items: () => [], slots: {}, emptySlotCount: () => 20 },
          entities: {}, pathfinder: { isMoving: () => false, setGoal() {}, stop() {} },
          chat() {}, quit() {}, on() {}, once() {}, tod: () => 4000,
        };
        const fakeBody = {
          bot: fakeBot, ended: false, fighting: false, noPathCount: 0,
          pos: new Vec3(-38, 64, 292), dim: 'overworld', events: [],
          begin() {}, check() {}, gate: async () => {}, wait: async () => {}, spawnGround: () => ({ x: -75, y: 74, z: 200, dim: 'overworld' }),
          count: () => 0, items: () => [], find: () => null, best: () => null, weapon: () => null, armor: () => [], foods: () => [], foodCount: () => 0,
          hostiles: () => [], isDay: () => true, roof: () => 85, underground: () => true,
          blocks: () => [], at: () => ({ name: 'air', boundingBox: 'empty' }),
          isAir: () => true, solid: () => false, isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false,
          isProtected: () => false, toolFor: () => null, sealed: () => false,
          outOfWater: async () => {}, tidy: async () => {}, packUp: async () => {},
        };
        require.cache[bodyPath] = {
          id: bodyPath, filename: bodyPath, loaded: true,
          exports: { connect: async () => fakeBody, goals: { GoalNear: class {}, GoalNearXZ: class {}, GoalBlock: class {}, GoalGetToBlock: class {}, GoalFollow: class {} }, Vec3, sleep: async () => {}, withTimeout: (p) => p, FILLER: ['cobblestone'], SIDES: [[1,0],[-1,0],[0,1],[0,-1]], tier: () => 0 },
        };
        require.cache[runPath] = { id: runPath, filename: runPath, loaded: true, exports: () => ({ setHub() {}, trees: () => [], noteForest() {}, columnSafe: () => true }) };
        delete require.cache[idxPath];
        fs.writeFileSync(path.join(rDir, 'minecraft.json'), JSON.stringify({ lives: 1, spawns: [{ x: -75, y: 74, z: 200, dim: 'overworld' }], records: { seeded: true } }));
        const wRunner = require(idxPath)({ dir: rDir, goal: 'test', log: () => {}, botName: 'QwenVoyager', role: 'runner' });
        await wRunner.ready();
        assert.notStrictEqual(wRunner.suggest().name, 'go_to_surface', 'runner at sea-level y=64 under skybridge y=85 must NOT suggest go_to_surface');
        fakeBody.ended = true;
      } finally {
        if (saved.body) require.cache[bodyPath] = saved.body; else delete require.cache[bodyPath];
        if (saved.run) require.cache[runPath] = saved.run; else delete require.cache[runPath];
        if (saved.idx) require.cache[idxPath] = saved.idx; else delete require.cache[idxPath];
        fs.rmSync(rDir, { recursive: true, force: true });
      }

      let dugBelow = false;
      const sInv = [{ name: 'oak_planks', count: 3 }];
      const sBot = {
        username: 'QwenVoyager2', health: 20, food: 20,
        entity: { position: new Vec3(0, 71, 0), yaw: 0, onGround: true, effects: [] },
        registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
        inventory: { items: () => sInv, slots: {}, emptySlotCount: () => 20 },
        entities: {}, pathfinder: { setGoal() {}, stop() {} },
        digTime: () => 500, lookAt: async () => {}, setControlState() {}, clearControlStates() {},
      };
      const sBody = {
        bot: sBot, dim: 'overworld', ended: false, get pos() { return sBot.entity.position; },
        check() {}, gate: async () => {}, wait: async () => {},
        items: () => sInv, count: (n) => n === 'planks' ? 3 : 0, find: () => null, best: () => null,
        roof: () => 85, underground: () => true, isLava: () => false, lavaNear: () => false, isWater: () => false,
        at: (p) => p.floored().equals(new Vec3(5, 60, 0)) ? { name: 'oak_planks', boundingBox: 'block', position: p.floored() } : { name: 'air', boundingBox: 'empty', position: p.floored(), digTime: () => 500 },
        solid: (p) => p.floored().equals(new Vec3(5, 60, 0)),
        blocks: (names) => names.includes('oak_planks') ? [new Vec3(5, 60, 0)] : [],
        near: async (p) => { if (p.y === 60) dugBelow = true; }, goto: async () => {}, dig: async () => { dugBelow = true; }, collect: async () => {},
      };
      const sSk = makeSkills(sBody, () => {}, {}, () => {});
      await sSk.surface().catch(() => {});
      assert.strictEqual(dugBelow, false, 'surface() at y=71 must NOT scavenge downward cave planks at y=60');
    }

    // 7. farmer wood fallback cap is caught & cleared cleanly inside tendEstate + restores flags
    {
      const grid = new Map();
      const setB = (x, y, z, name) => grid.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: name === 'air' ? 'empty' : 'block', light: 15, getProperties: () => ({}) });
      for (let i = 0; i < 12; i++) setB(10 + i, 71, 0, 'oak_log'); // >= 12 logs so localWoodOnly is set
      const inv = [];
      const bot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(0, 71, 0), yaw: 0, onGround: true },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
      };
      const body = {
        bot, dim: 'overworld', ended: false, cancelled: null, disableScaffold: false, localWoodOnly: undefined, logsEnough: undefined,
        get pos() { return bot.entity.position; },
        check() { if (this.cancelled) throw new Error('interrupted: ' + this.cancelled); },
        gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => inv, count: () => 0, find: () => null, weapon: () => null, best: () => null, foodCount: () => 0,
        hostiles: () => [], isDay: () => true, underground: () => false,
        at: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) },
        solid: (p) => body.at(p).boundingBox === 'block', isAir: (p) => body.at(p).name === 'air',
        isWater: () => false, wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async () => {}, goto: async () => {}, dig: async () => {}, equip: async () => {}, collect: async () => {}, outOfWater: async () => {}, blacklist: () => {},
      };
      let sawLocalOnly = false, sawLogsEnough = 0;
      const skCap = {
        obtain: async (item) => {
          if (item === 'log') {
            sawLocalOnly = body.localWoodOnly === true;
            sawLogsEnough = body.logsEnough;
            body.cancelled = 'farmer wood fallback cap';
            body.check();
          }
        },
        fillBucket: async () => {},
      };
      const fCap = makeFarmer(body, skCap, { center: () => new Vec3(0, 71, 0), unlit: () => [], spawnHoles: () => [], getDown: async () => {}, spawnTreeLogs: () => 107, spawnWheatCount: () => 0 }, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm: null, botName: 'QwenVoyager2' });
      const resCap = await fCap.tendEstate();
      assert(/tended estate/.test(resCap), 'farmer wood fallback cap must NOT abort tendEstate: ' + resCap);
      assert.strictEqual(body.cancelled, null, 'body.cancelled must be cleared after cap');
      assert.strictEqual(body.disableScaffold, false, 'disableScaffold must be restored');
      assert.strictEqual(body.localWoodOnly, undefined, 'localWoodOnly must be restored');
      assert.strictEqual(body.logsEnough, undefined, 'logsEnough must be restored');
      assert.strictEqual(sawLocalOnly, true, 'localWoodOnly must be set when >=12 local logs exist');
      assert.strictEqual(sawLogsEnough, 10, 'logsEnough must follow the restock target of 10: ' + sawLogsEnough);
    }

    // 8. gatherLocalWood harvests Tier 1 stump-cut/hanging & shoreline-adjacent logs when no Tier 0 trunk exists
    {
      const grid = new Map();
      const setB = (x, y, z, name) => grid.set(`${x},${y},${z}`, { name, position: new Vec3(x, y, z), boundingBox: /^(air|water)$/.test(name) ? 'empty' : 'block', light: 15, getProperties: () => ({}) });
      setB(3, 71, 0, 'dirt'); setB(3, 72, 0, 'air'); setB(3, 73, 0, 'oak_log'); // hanging stump-cut 1 block up
      setB(6, 71, 0, 'dirt'); setB(6, 72, 0, 'oak_log'); setB(6, 72, 2, 'water'); // shoreline-adjacent (wetNear=true)
      const inv = [{ name: 'wooden_sword', count: 1 }, { name: 'wooden_hoe', count: 1 }, { name: 'wooden_pickaxe', count: 1 }];
      const dug = [];
      const bot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(1, 72, 0), yaw: 0, onGround: true },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
        lookAt: async () => {},
      };
      const body = {
        bot, dim: 'overworld', ended: false, disableScaffold: false,
        get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async (ms) => { tNow += ms >= 4000 ? 150000 : ms; },
        items: () => inv, count: (n) => inv.filter((i) => n === 'log' ? /_log$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => (n === 'log' ? /_log$/.test(i.name) : i.name === n)) || null,
        weapon: () => inv[0], best: () => inv[2], foodCount: () => 0, hostiles: () => [], isDay: () => true, underground: () => false,
        at: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) },
        solid: (p) => body.at(p).boundingBox === 'block', isAir: (p) => body.at(p).name === 'air',
        isWater: (p) => body.at(p).name === 'water',
        wetNear: (p) => { for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (body.isWater(p.offset(dx, 0, dz))) return true; return false; },
        isLava: () => false, lavaNear: () => false, isProtected: () => false,
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { bot.entity.position = p.offset(0, 1, 0); }, goto: async () => {},
        dig: async (blk) => { dug.push(blk.name); setB(blk.position.x, blk.position.y, blk.position.z, 'air'); const lg = inv.find((i) => i.name === 'oak_log'); if (lg) lg.count++; else inv.push({ name: 'oak_log', count: 1 }); },
        equip: async () => {}, collect: async () => {}, outOfWater: async () => {},
      };
      const fTier1 = makeFarmer(body, { obtain: async () => {}, fillBucket: async () => {} }, { center: () => new Vec3(0, 72, 0), unlit: () => [], spawnHoles: () => [], getDown: async () => {}, spawnTreeLogs: () => 20, spawnWheatCount: () => 0 }, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm: null, botName: 'QwenVoyager2' });
      await fTier1.tendEstate();
      assert(body.count('log') >= 2, 'gatherLocalWood Tier 1 must harvest stump-cut & shoreline-adjacent logs (dug=' + JSON.stringify(dug) + ')');
    }

    // 9. skills.js logs() skips surface() at y=63 under skybridge, respects localWoodOnly, and tree() falls back to hanging logs <=4 above ground
    {
      const grid = new Map();
      const setB = (x, y, z, name, id = 1) => grid.set(`${x},${y},${z}`, { name, type: id, position: new Vec3(x, y, z), boundingBox: /^(air|oak_leaves|water)$/.test(name) ? 'empty' : 'block', digTime: () => 200 });
      setB(3, 62, 0, 'dirt', 2); setB(3, 63, 0, 'air', 0); setB(3, 64, 0, 'oak_log', 17); setB(3, 65, 0, 'oak_leaves', 18); // stump-cut 1 block up
      setB(0, 80, 0, 'stone', 1); // skybridge roof above y=63
      const inv = [];
      let gotoCalledWithForest = false;
      const lBot = {
        username: 'QwenVoyager2', health: 20, food: 20, entity: { position: new Vec3(0, 63, 0), yaw: 0, onGround: true, effects: [] },
        registry: { itemsByName: {}, foodsByName: {}, blocksByName: { oak_log: { id: 17 }, oak_leaves: { id: 18 } } },
        inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 }, entities: {},
        pathfinder: { setGoal() {}, stop() {} }, digTime: () => 200,
      };
      const lBody = {
        bot: lBot, dim: 'overworld', ended: false, localWoodOnly: true,
        get pos() { return lBot.entity.position; },
        check() {}, gate: async () => {}, wait: async () => {},
        items: () => inv, count: (n) => inv.filter((i) => n === 'log' ? /_log$/.test(i.name) : i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => n === 'log' ? /_log$/.test(i.name) : i.name === n) || null,
        best: () => null, weapon: () => null, hostiles: () => [], isDay: () => true,
        roof: () => 80, underground: () => true, isWater: (p) => lBody.at(p).name === 'water', wetNear: () => false, isLava: () => false, lavaNear: () => false,
        at: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: p.floored().y <= 62 ? 'dirt' : 'air', position: p.floored(), boundingBox: p.floored().y <= 62 ? 'block' : 'empty', digTime: () => 200 },
        solid: (p) => lBody.at(p).boundingBox === 'block',
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { lBot.entity.position = new Vec3(p.x, 63, p.z); },
        goto: async (g) => { if (g?.x > 50) gotoCalledWithForest = true; },
        dig: async (blk) => { if (/log/.test(blk.name)) inv.push({ name: 'oak_log', count: 1 }); setB(blk.position.x, blk.position.y, blk.position.z, 'air', 0); },
        gatherDrops: async () => {}, collect: async () => {}, equip: async () => {}, placeAt: async () => {}, blacklist: () => {},
      };
      const lSk = makeSkills(lBody, () => {}, { forests: [{ x: 100, y: 80, z: 350, logs: 400, dim: 'overworld' }], places: {} }, () => {});
      await lSk.obtain('log', 1);
      assert.strictEqual(inv.length >= 1, true, 'skills.js logs() must fall back to hanging stump-cut log within 4 blocks of solid ground');
      assert.strictEqual(gotoCalledWithForest, false, 'logs() at y=63 under skybridge must NOT trigger forest goto when hanging tree exists & localWoodOnly=true');
      // With no trees & localWoodOnly=true: fails fast with 'found no trees' instead of swimming to forest or calling surface()
      inv.length = 0;
      lBody.blocks = () => [];
      await assert.rejects(() => lSk.obtain('log', 2), /found no trees/);
      assert.strictEqual(gotoCalledWithForest, false, 'localWoodOnly=true must NOT head to mem.forests even when tree() returns null');
    }
  } finally {
    Date.now = origNow;
    fs.rmSync(tmpSw, { recursive: true, force: true });
  }
  console.log('testFarmerBootstrapAndHills: PASS');
}

async function testThroughWallAndDropRecovery() {
  const Body = loadBodyClass();
  const makeGridBody = (posVec, { inv = [], entities = {} } = {}) => {
    const grid = new Map();
    const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    const setB = (x, y, z, name, extra = {}) => {
      const bb = /^(air|cave_air|water|lava)$/.test(name) ? 'empty' : 'block';
      grid.set(`${x},${y},${z}`, {
        name, position: new Vec3(x, y, z), boundingBox: bb, type: name === 'air' ? 0 : name.length + 1,
        digTime: () => 200, getProperties: () => ({}), ...extra,
      });
    };
    const getB = (p) => grid.get(key(p)) || { name: 'air', position: p.floored(), boundingBox: 'empty', type: 0, getProperties: () => ({}) };
    const bot = {
      username: 'QwenVoyager', health: 20, food: 20, heldItem: null,
      entity: { position: posVec.clone(), yaw: 0, pitch: 0, onGround: true, effects: [] },
      registry: { blocksByName: { diamond_ore: { id: 56 }, deepslate_diamond_ore: { id: 57 }, deepslate: { id: 2 }, stone: { id: 1 }, iron_ore: { id: 15 }, coal_ore: { id: 16 }, gold_ore: { id: 14 } }, itemsByName: {}, foodsByName: {}, items: {} },
      inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
      entities,
      pathfinder: { setGoal() {}, stop() {}, isMoving: () => false },
      blockAt: getB,
      canSeeBlock: () => true, // intentionally deceptive stub
      digTime: () => 200,
      findBlocks: ({ matching, maxDistance }) => [...grid.values()]
        .filter((blk) => matching.includes(blk.type) && blk.position.distanceTo(bot.entity.position) <= maxDistance)
        .map((blk) => blk.position.clone()),
      lookAt: async () => {},
      setControlState: () => {},
      clearControlStates: () => {},
      closeWindow() {},
      equip: async (it) => { bot.heldItem = it; },
      dig: async (blk) => { setB(blk.position.x, blk.position.y, blk.position.z, 'air'); },
    };
    const b = new Body(bot, () => {}, {});
    b.at = getB;
    b.solid = (p) => getB(p).boundingBox === 'block';
    b.isProtected = () => false;
    b.lavaNear = (p) => [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => getB(p.offset(x, y, z)).name === 'lava');
    b.wetNear = (p) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => getB(p.offset(x, y, z)).name === 'water');
    b.toolFor = () => inv.find((i) => /_pickaxe$/.test(i.name)) || null;
    b.near = async () => {};
    b.goto = async () => {};
    b.wait = async () => {};
    b.gate = async () => {};
    b.syncWindow = async () => {};
    return { b, bot, grid, setB, getB };
  };

  // 1. Wall-occluded diamond ore vs wall itself
  {
    const { b, setB } = makeGridBody(new Vec3(0.5, 64, 0.5));
    setB(1, 64, 0, 'deepslate'); setB(1, 65, 0, 'deepslate');
    setB(2, 64, 0, 'deepslate_diamond_ore'); setB(2, 65, 0, 'deepslate');
    setB(3, 64, 0, 'deepslate'); setB(2, 63, 0, 'deepslate'); setB(2, 64, 1, 'deepslate'); setB(2, 64, -1, 'deepslate');
    assert.strictEqual(b.clearFace(new Vec3(2, 64, 0)), false, 'diamond behind solid deepslate wall must not be clearFace');
    assert.strictEqual(b.clearFace(new Vec3(1, 64, 0)), true, 'adjacent wall block must be clearFace');
  }

  // 2. Diagonal-corner diamond (both center pos and pressed-into-corner pos) even when canSeeBlock returns true
  {
    for (const startPos of [new Vec3(0.5, 64, 0.5), new Vec3(0.85, 64, 0.85)]) {
      const { b, setB } = makeGridBody(startPos);
      setB(1, 64, 0, 'deepslate'); setB(1, 65, 0, 'deepslate');
      setB(0, 64, 1, 'deepslate'); setB(0, 65, 1, 'deepslate');
      setB(1, 64, 1, 'deepslate_diamond_ore');
      assert.strictEqual(b.clearFace(new Vec3(1, 64, 1)), false, `diagonal corner diamond must not be clearFace at ${startPos}`);
    }
  }

  // 3. Adjacent feet-level block beneath solid head block, underfoot shaft block, and overhead block
  {
    const { b, setB } = makeGridBody(new Vec3(0.5, 64, 0.5));
    setB(1, 64, 0, 'deepslate'); setB(1, 65, 0, 'deepslate');
    setB(0, 63, 0, 'deepslate'); setB(0, 66, 0, 'deepslate');
    assert.strictEqual(b.clearFace(new Vec3(1, 64, 0)), true, 'feet-level block ahead beneath solid head block must be clearFace');
    assert.strictEqual(b.clearFace(new Vec3(0, 63, 0)), true, 'underfoot shaft block must be clearFace');
    assert.strictEqual(b.clearFace(new Vec3(0, 66, 0)), true, 'overhead ceiling block must be clearFace');
  }

  // 4. breachTo opens safe wall first; refuses furnace/chest/protected/lava-adjacent blocker
  {
    const pick = { name: 'diamond_pickaxe', count: 1, type: 278 };
    const { b, setB, getB } = makeGridBody(new Vec3(0.5, 64, 0.5), { inv: [pick] });
    const dug = [];
    b.dig = async (blk) => { dug.push(`${blk.name}@${blk.position.x},${blk.position.y},${blk.position.z}`); setB(blk.position.x, blk.position.y, blk.position.z, 'air'); };
    setB(1, 64, 0, 'deepslate'); setB(1, 65, 0, 'deepslate');
    setB(2, 64, 0, 'deepslate_diamond_ore'); setB(2, 65, 0, 'deepslate'); setB(2, 63, 0, 'deepslate');
    const ok = await b.breachTo(new Vec3(2, 64, 0), { maxBreaches: 2 });
    assert.strictEqual(ok, true, 'breachTo must open safe deepslate wall');
    assert(dug.some((d) => d.startsWith('deepslate@1,')), 'breachTo must dig the intervening deepslate wall');
    assert(!dug.some((d) => d.includes('diamond_ore')), 'breachTo must not dig the target ore');
    assert.strictEqual(getB(new Vec3(2, 64, 0)).name, 'deepslate_diamond_ore', 'target ore must remain until harvestDig');

    for (const blockerName of ['furnace', 'chest']) {
      const f = makeGridBody(new Vec3(0.5, 64, 0.5), { inv: [pick] });
      f.setB(1, 64, 0, blockerName); f.setB(1, 65, 0, blockerName); f.setB(2, 64, 0, 'deepslate_diamond_ore'); f.setB(2, 65, 0, 'deepslate');
      assert.strictEqual(f.b.canBreachBlock(new Vec3(1, 64, 0)), false, `canBreachBlock must refuse ${blockerName}`);
      assert.strictEqual(await f.b.breachTo(new Vec3(2, 64, 0), { maxBreaches: 2 }), false, `breachTo must refuse ${blockerName}`);
    }
    const lv = makeGridBody(new Vec3(0.5, 64, 0.5), { inv: [pick] });
    lv.setB(1, 64, 0, 'deepslate'); lv.setB(1, 64, 1, 'lava');
    assert.strictEqual(lv.b.canBreachBlock(new Vec3(1, 64, 0)), false, 'canBreachBlock must refuse lava-adjacent blocker');
    const pr = makeGridBody(new Vec3(0.5, 64, 0.5), { inv: [pick] });
    pr.setB(1, 64, 0, 'deepslate'); pr.b.isProtected = (p) => p.x === 1 && p.y === 64 && p.z === 0;
    assert.strictEqual(pr.b.canBreachBlock(new Vec3(1, 64, 0)), false, 'canBreachBlock must refuse protected blocker');
  }

  // 5. harvestDig refuses buried ore with allowBreach:false, breaches wall then digs with allowBreach:true
  {
    const pick = { name: 'diamond_pickaxe', count: 1, type: 278 };
    const { b, setB } = makeGridBody(new Vec3(0.5, 64, 0.5), { inv: [pick] });
    const order = [];
    b.dig = async (blk) => { order.push(blk.name); setB(blk.position.x, blk.position.y, blk.position.z, 'air'); };
    setB(1, 64, 0, 'deepslate'); setB(1, 65, 0, 'deepslate');
    setB(2, 64, 0, 'deepslate_diamond_ore'); setB(2, 65, 0, 'deepslate'); setB(2, 63, 0, 'deepslate');
    setB(3, 64, 0, 'deepslate'); setB(2, 64, 1, 'deepslate'); setB(2, 64, -1, 'deepslate');
    await assert.rejects(() => b.harvestDig(b.at(new Vec3(2, 64, 0)), { allowBreach: false }), /behind a wall/);
    assert.strictEqual(order.length, 0, 'allowBreach:false must not dig anything');
    await b.harvestDig(b.at(new Vec3(2, 64, 0)), { allowBreach: true, maxBreaches: 2 });
    assert.strictEqual(order[0], 'deepslate', 'harvestDig must dig intervening wall before ore');
    assert.strictEqual(order[order.length - 1], 'deepslate_diamond_ore', 'harvestDig must dig ore after breaching');
  }

  // 6. smeltWork avoids furnace breach and breaches safe 1-block wall to mine & pick up exposed diamond
  {
    delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/skills.js'))];
    const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
    const inv = [{ name: 'diamond_pickaxe', count: 1, type: 278 }];
    const entities = {};
    const { b, bot, setB, getB } = makeGridBody(new Vec3(0.5, 64, 0.5), { inv, entities });
    bot.registry.blocksByName.deepslate_diamond_ore.id = 57;
    setB(1, 64, 0, 'deepslate', { type: 2 }); setB(1, 65, 0, 'deepslate', { type: 2 });
    setB(2, 64, 0, 'deepslate_diamond_ore', { type: 57 }); setB(2, 63, 0, 'deepslate', { type: 2 }); // exposed above at (2,65,0)=air
    setB(-1, 64, 0, 'furnace', { type: 61 });
    setB(0, 64, -1, 'deepslate', { type: 2 });
    b.dig = async (blk) => {
      const p = blk.position.clone();
      setB(p.x, p.y, p.z, 'air');
      if (blk.name === 'deepslate_diamond_ore') {
        entities[99] = { id: 99, name: 'item', position: p.offset(0.5, 0.2, 0.5), getDroppedItem: () => ({ name: 'diamond' }) };
      }
    };
    b.collect = async () => {
      if (entities[99]) { delete entities[99]; inv.push({ name: 'diamond', count: 1, type: 264 }); }
    };
    const sk = makeSkills(b, () => {}, {}, () => {});
    const mined = await sk._smeltWork([new Vec3(-1, 64, 0)], Date.now() + 25000);
    assert(mined >= 1, 'smeltWork must breach safe wall and harvest diamond: ' + mined);
    assert.strictEqual(getB(new Vec3(-1, 64, 0)).name, 'furnace', 'smeltWork must not break the furnace');
    assert.strictEqual(getB(new Vec3(1, 64, 0)).name, 'air', 'smeltWork must breach the intervening deepslate');
    assert.strictEqual(b.count('diamond'), 1, 'smeltWork must collect the diamond');
  }

  // 7. _takeDrop / collect breaches a safe 1-block wall to recover an obstructed diamond drop
  {
    const pick = { name: 'diamond_pickaxe', count: 1, type: 278 };
    const entities = { 42: { id: 42, name: 'item', position: new Vec3(2.5, 64.2, 0.5), getDroppedItem: () => ({ name: 'diamond' }) } };
    const inv = [pick];
    const { b, bot, setB, getB } = makeGridBody(new Vec3(0.5, 64, 0.5), { inv, entities });
    for (let x = -1; x <= 4; x++) for (let z = -2; z <= 2; z++) setB(x, 63, z, 'deepslate');
    setB(1, 64, 0, 'deepslate'); setB(1, 65, 0, 'deepslate');
    bot.lookAt = async (pt) => { bot.entity.yaw = Math.atan2(-(pt.x - bot.entity.position.x), -(pt.z - bot.entity.position.z)); };
    bot.setControlState = (k, v) => {
      if (k === 'forward' && v && getB(new Vec3(1, 64, 0)).name === 'air') {
        bot.entity.position = new Vec3(2.4, 64, 0.5);
        delete entities[42];
        inv.push({ name: 'diamond', count: 1, type: 264 });
      }
    };
    await b.collect(6, 5000, { want: 'diamond', points: [new Vec3(2, 64, 0)] });
    assert.strictEqual(getB(new Vec3(1, 64, 0)).name, 'air', 'collect must breach intervening wall blocking drop');
    assert.strictEqual(b.count('diamond'), 1, 'collect must pick up diamond after breaching wall');
  }
  console.log('testThroughWallAndDropRecovery: PASS');
}

async function testWaterRelocation() {
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/farmer.js'))];
  const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));
  const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-water-'));
  try {
    const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager2', 'QwenVoyager3'], roles: { QwenVoyager2: 'farmer', QwenVoyager3: 'farmer' }, log: () => {} });
    const makeMock = (botName, startPos, inv, mem) => {
      const grid = new Map();
      const setB = (x, y, z, name, level = 0) => grid.set(`${x},${y},${z}`, {
        name, position: new Vec3(x, y, z), boundingBox: /^(air|water|lava|wheat)$/.test(name) ? 'empty' : 'block',
        light: 15, getProperties: () => (name === 'water' ? { level } : {}),
      });
      const getB = (p) => {
        const f = p.floored();
        if (grid.has(`${f.x},${f.y},${f.z}`)) return grid.get(`${f.x},${f.y},${f.z}`);
        return { name: 'air', position: f, boundingBox: 'empty', light: 15, getProperties: () => ({}) };
      };
      let lastLook = null;
      const bot = {
        username: botName, health: 20, food: 20, heldItem: null,
        entity: { position: startPos.clone(), yaw: 0, onGround: true, effects: [] },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv.filter((i) => i.count > 0), slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} },
        entities: {},
        lookAt: async (pt) => { lastLook = pt; },
        activateItem: () => {
          if (!lastLook) return;
          const q = lastLook.floored();
          if (bot.heldItem?.name === 'bucket' && getB(q).name === 'water') {
            setB(q.x, q.y, q.z, 'air');
            const eb = inv.find((i) => i.name === 'bucket'); if (eb) eb.count--;
            const wb = inv.find((i) => i.name === 'water_bucket'); if (wb) wb.count++; else inv.push({ name: 'water_bucket', count: 1, type: 326 });
          } else if (bot.heldItem?.name === 'water_bucket') {
            setB(q.x, q.y, q.z, 'water', 0);
            const wb = inv.find((i) => i.name === 'water_bucket'); if (wb) wb.count--;
            const eb = inv.find((i) => i.name === 'bucket'); if (eb) eb.count++; else inv.push({ name: 'bucket', count: 1, type: 325 });
          }
        },
        activateBlock: async () => {},
      };
      const body = {
        bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async () => {},
        items: () => inv.filter((i) => i.count > 0),
        count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => i.name === n && i.count > 0) || null,
        weapon: () => inv.find((i) => /_sword$/.test(i.name)) || null,
        best: () => inv.find((i) => /_pickaxe$/.test(i.name)) || null,
        foodCount: () => 0, hostiles: () => [], isDay: () => true, underground: () => false,
        at: getB, solid: (p) => getB(p).boundingBox === 'block', isAir: (p) => getB(p).name === 'air',
        isWater: (p) => getB(p).name === 'water', wetNear: () => false, isLava: (p) => getB(p).name === 'lava', lavaNear: () => false,
        isProtected: () => false,
        blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
        near: async (p) => { bot.entity.position = p.clone(); },
        goto: async (g) => { if (g?.x != null) bot.entity.position = new Vec3(g.x, g.y, g.z); },
        dig: async (blk) => setB(blk.position.x, blk.position.y, blk.position.z, 'air'),
        equip: async (it) => { bot.heldItem = it; },
        placeAt: async (p, nm) => {
          const it = inv.find((i) => i.name === nm && i.count > 0);
          if (!it) throw new Error(`no ${nm}`);
          it.count--; setB(p.x, p.y, p.z, nm);
        },
      };
      const estate = { center: () => new Vec3(0, 70, 0), unlit: () => [], spawnHoles: () => [], spawnTreeLogs: () => 200, spawnWheatCount: () => 0 };
      const f = makeFarmer(body, { obtain: async () => {}, fillBucket: async () => {} }, estate, null, () => {}, mem, () => {}, { swarm, botName });
      return { f, body, bot, setB, getB, grid };
    };

    // 1. Protects 2x2 well, natural lake (>=8), and hydrating 1x1 source
    {
      const mem = { farmWell: { x: 0, y: 70, z: 0, dim: 'overworld' }, farmWater: [], ledger: [] };
      const inv = [{ name: 'bucket', count: 2, type: 325 }];
      const { f, setB, getB, body } = makeMock('QwenVoyager2', new Vec3(0, 71, 0), inv, mem);
      for (const [x, z] of [[0, 0], [1, 0], [0, 1], [1, 1]]) setB(x, 70, z, 'water');
      for (let x = 10; x <= 12; x++) for (let z = 0; z <= 2; z++) setB(x, 70, z, 'water');
      setB(20, 70, 0, 'water'); setB(22, 70, 0, 'farmland');
      setB(30, 70, 0, 'water'); setB(32, 69, 0, 'farmland');
      assert.strictEqual(f.hydratesActive(new Vec3(20, 70, 0)), true, 'dy=0 farmland must mark water hydrating');
      assert.strictEqual(f.hydratesActive(new Vec3(30, 70, 0)), true, 'dy=-1 farmland below water must mark water hydrating');
      assert.strictEqual(f.reclaimable(new Vec3(0, 70, 0)), false, '2x2 well cell must not be reclaimable');
      assert.strictEqual(f.reclaimable(new Vec3(11, 70, 1)), false, 'natural lake (>=8) must not be reclaimable');
      assert.strictEqual(f.reclaimable(new Vec3(20, 70, 0)), false, 'hydrating 1x1 source must not be reclaimable');
      const scooped = await f.reclaimStrayWater(new Vec3(0, 70, 0), 2);
      assert.strictEqual(scooped, 0, 'protected well/lake/hydrating sources must not be scooped');
      assert.strictEqual(body.count('water_bucket'), 0);
      assert.strictEqual(getB(new Vec3(20, 70, 0)).name, 'water');
    }

    // 2. Reclaims obsolete spilled source & skips claim held by another farmer
    {
      const mem = { farmWell: null, farmWater: [], ledger: [] };
      const inv = [{ name: 'bucket', count: 1, type: 325 }];
      const { f, setB, getB, body } = makeMock('QwenVoyager2', new Vec3(5, 71, 0), inv, mem);
      setB(6, 70, 0, 'water'); setB(6, 69, 0, 'dirt'); // spilled, no farmland in 9x9
      setB(8, 70, 0, 'water'); setB(8, 69, 0, 'dirt'); // claimed by QwenVoyager3
      swarm.claim('water:8,70,0', 'QwenVoyager3', 20000);
      assert.strictEqual(f.reclaimable(new Vec3(8, 70, 0)), false, 'source claimed by another farmer must not be reclaimable');
      const scooped = await f.reclaimStrayWater(new Vec3(0, 70, 0), 2);
      assert.strictEqual(scooped, 1, 'only unclaimed obsolete spill should be reclaimed');
      assert.strictEqual(getB(new Vec3(6, 70, 0)).name, 'air');
      assert.strictEqual(getB(new Vec3(8, 70, 0)).name, 'water', 'other farmer claim must remain untouched');
      assert.strictEqual(body.count('water_bucket'), 1);
      swarm.release('water:8,70,0', 'QwenVoyager3');
    }

    // 3. containBasin boxes slope with dirt; refuses uncontained pour with 0 filler
    {
      const inv = [{ name: 'water_bucket', count: 1, type: 326 }, { name: 'dirt', count: 4, type: 3 }];
      const { f, setB, getB } = makeMock('QwenVoyager2', new Vec3(0, 71, 0), inv, { farmWater: [], ledger: [] });
      setB(1, 69, 0, 'dirt'); setB(2, 70, 0, 'dirt'); setB(0, 70, 0, 'dirt'); setB(1, 70, 1, 'dirt');
      // (1,70,-1) is open air drop
      const ok = await f.containBasin(new Vec3(1, 70, 0));
      assert.strictEqual(ok, true, 'containBasin must box open slope side using dirt');
      assert.strictEqual(getB(new Vec3(1, 70, -1)).name, 'dirt', 'exposed side must be boxed');

      const invEmpty = [{ name: 'water_bucket', count: 1, type: 326 }];
      const dry = makeMock('QwenVoyager2', new Vec3(0, 71, 0), invEmpty, { farmWater: [], ledger: [] });
      dry.setB(1, 69, 0, 'dirt');
      assert.strictEqual(await dry.f.containBasin(new Vec3(1, 70, 0)), false, 'containBasin must refuse uncontained cell when 0 filler');
    }

    // 4. chainWaterTo moves water uphill >18 blocks from lower well to dry upper terrace without draining well
    {
      const mem = { farmWell: { x: 0, y: 64, z: 0, dim: 'overworld' }, farmWater: [], ledger: [] };
      const inv = [{ name: 'water_bucket', count: 2, type: 326 }, { name: 'dirt', count: 8, type: 3 }];
      const { f, setB, getB } = makeMock('QwenVoyager2', new Vec3(0, 65, 0), inv, mem);
      for (const [x, z] of [[0, 0], [1, 0], [0, 1], [1, 1]]) setB(x, 64, z, 'water');
      for (let x = 18; x <= 23; x++) for (let z = -2; z <= 2; z++) { setB(x, 67, z, 'dirt'); setB(x, 68, z, 'dirt'); }
      const pad = await f.chainWaterTo(new Vec3(10, 68, 0), new Vec3(20, 68, 0));
      assert(pad && pad.y >= 68 && Math.hypot(pad.x - 20, pad.z - 0) <= 5, 'chainWaterTo must place hydrating water on dry upper terrace: ' + JSON.stringify(pad));
      assert.strictEqual(getB(pad).name, 'water', 'chained pad must hold still water');
      for (const [x, z] of [[0, 0], [1, 0], [0, 1], [1, 1]]) assert.strictEqual(getB(new Vec3(x, 64, z)).name, 'water', 'lower well must remain intact');
    }

    // 4b. tryStep2x2 / chainWaterTo must not spill on an uncontained slope when 0 filler is held
    {
      const mem = { farmWell: { x: 0, y: 64, z: 0, dim: 'overworld' }, farmWater: [], ledger: [] };
      const inv = [{ name: 'water_bucket', count: 2, type: 326 }];
      const { f, setB, getB } = makeMock('QwenVoyager2', new Vec3(0, 65, 0), inv, mem);
      for (const [x, z] of [[0, 0], [1, 0], [0, 1], [1, 1]]) setB(x, 64, z, 'water');
      // Open-sided 2x2 pad at (12, 67, 0) with floor but no rim blocks, and dry anchor at (20, 68, 0) with no rim
      for (let ax = 0; ax <= 1; ax++) for (let az = 0; az <= 1; az++) { setB(12 + ax, 66, az, 'dirt'); setB(12 + ax, 67, az, 'dirt'); }
      setB(20, 67, 0, 'dirt'); setB(20, 68, 0, 'dirt');
      const pad = await f.chainWaterTo(new Vec3(10, 68, 0), new Vec3(20, 68, 0));
      assert.strictEqual(pad, null, 'chainWaterTo must not spill on uncontained slope with 0 filler');
      assert.strictEqual(getB(new Vec3(12, 67, 0)).name, 'dirt', 'uncontained 2x2 pad must not be dug or poured');
    }

    // 5. fillBucket farmSafe skips active hydrating 1x1 hole and uses natural lake
    {
      delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/skills.js'))];
      const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
      const inv = [{ name: 'bucket', count: 1, type: 325 }];
      const { body, bot, setB, getB } = makeMock('QwenVoyager2', new Vec3(0, 71, 0), inv, { farmWater: [] });
      bot.registry.blocksByName.water = { id: 9 };
      bot.findBlocks = ({ matching }) => matching.includes(9) ? [new Vec3(1, 70, 0), new Vec3(10, 70, 0)] : [];
      bot.blockAt = getB;
      body.at = (p) => { const b = getB(p); b.type = b.name === 'water' ? 9 : 0; return b; };
      bot.canSeeBlock = () => true;
      setB(1, 70, 0, 'water'); setB(1, 69, 0, 'dirt'); setB(2, 70, 0, 'farmland');
      setB(10, 70, 0, 'water'); setB(10, 69, 0, 'dirt');
      const sk = makeSkills(body, () => {}, {}, () => {});
      await sk.fillBucket('water', false, { farmSafe: true, allowSource: (p) => p.x === 10 });
      assert.strictEqual(getB(new Vec3(1, 70, 0)).name, 'water', 'farmSafe fillBucket must skip hydrating hole');
      assert.strictEqual(getB(new Vec3(10, 70, 0)).name, 'air', 'farmSafe fillBucket must draw from allowed source');
    }

    // 6. hasValidWell keeps straddling chunk well (2 still + 2 unloaded) and invalidates broken loaded cell
    {
      const mem = { farmWell: { x: 0, y: 70, z: 0, dim: 'overworld' }, farmWater: [], ledger: [] };
      const { f, body, setB } = makeMock('QwenVoyager2', new Vec3(0, 71, 0), [], mem);
      setB(0, 70, 0, 'water'); setB(1, 70, 0, 'water');
      body.at = (p) => {
        const q = p.floored();
        if ((q.x === 0 || q.x === 1) && q.y === 70 && q.z === 0) return { name: 'water', boundingBox: 'empty', position: q, getProperties: () => ({ level: 0 }) };
        return null; // other 2 cells unloaded
      };
      const bnPartial = f.pickBottleneck(new Vec3(0, 70, 0));
      assert.strictEqual(bnPartial.metrics.wellOk, true, 'valid well straddling unloaded chunk must not be wiped');
      assert(mem.farmWell !== null, 'valid straddling well must remain in memory');

      setB(1, 70, 0, 'dirt');
      body.at = (p) => {
        const q = p.floored();
        if (q.x === 0 && q.y === 70 && q.z === 0) return { name: 'water', boundingBox: 'empty', position: q, getProperties: () => ({ level: 0 }) };
        if (q.x === 1 && q.y === 70 && q.z === 0) return { name: 'dirt', boundingBox: 'block', position: q, getProperties: () => ({}) };
        return null; // other 2 cells unloaded
      };
      // pickBottleneck calls hasValidWell internally
      const bn = f.pickBottleneck(new Vec3(0, 70, 0));
      assert.strictEqual(bn.metrics.wellOk, false, 'partially loaded broken well must invalidate');
      assert.strictEqual(mem.farmWell, null, 'invalid well must be cleared from memory');
    }
  } finally {
    fs.rmSync(tmpSw, { recursive: true, force: true });
  }
  console.log('testWaterRelocation: PASS');
}

async function testUncommittedAuditFixes() {
  // (Farmer go_to y=-57 and use_portal overworld/nether guards are verified in testFarmerRouting.)
  // 1. forceUnstick prefers open safe side, refuses lava and >3-block drops
  {
    const Body = loadBodyClass();
    let dug = 0, looked = null;
    const bot = {
      entity: { position: new Vec3(0.5, 70, 0.5), yaw: 0, onGround: true, effects: [] },
      game: { dimension: 'overworld' }, health: 20, inventory: { items: () => [], slots: [] },
      pathfinder: { setGoal() {}, stop() {} },
      lookAt: async (p) => { looked = p.floored(); },
      setControlState: (k, v) => { if (k === 'forward' && v && looked && looked.x === 0 && looked.z === 1) bot.entity.position = new Vec3(0.5, 70, 2.5); },
      clearControlStates: () => {}, closeWindow() {},
    };
    const b = new Body(bot, () => {}, {});
    b.at = (p) => {
      const f = p.floored();
      if (f.x === 1 && f.z === 0 && f.y <= 69) return { name: 'lava', boundingBox: 'empty', position: f };
      if (f.x === -1 && f.z === 0) return { name: 'air', boundingBox: 'empty', position: f }; // void drop > 3
      if (f.x === 0 && f.z === 1 && f.y <= 69) return { name: 'dirt', boundingBox: 'block', position: f }; // safe open south
      if (f.x === 0 && f.z === -1 && f.y === 70) return { name: 'dirt', boundingBox: 'block', position: f }; // blocked north
      if (f.y <= 69 && f.x === 0 && f.z === 0) return { name: 'dirt', boundingBox: 'block', position: f };
      return { name: 'air', boundingBox: 'empty', position: f };
    };
    b.isProtected = () => false; b.dig = async () => { dug++; }; b.syncWindow = async () => {};
    const moved = await b.forceUnstick();
    assert.strictEqual(moved, true, 'forceUnstick must take safe open side');
    assert.strictEqual(dug, 0, 'forceUnstick must prefer open safe side without digging');

    // All sides unsafe (lava or >3-block drop) -> must refuse to step
    const botBad = {
      entity: { position: new Vec3(0.5, 70, 0.5), yaw: 0, onGround: true, effects: [] },
      game: { dimension: 'overworld' }, health: 20, inventory: { items: () => [], slots: [] },
      pathfinder: { setGoal() {}, stop() {} }, lookAt: async () => {}, setControlState: () => {}, clearControlStates: () => {}, closeWindow() {},
    };
    const bBad = new Body(botBad, () => {}, {});
    bBad.at = (p) => (p.floored().y === 69 && p.floored().x === 0 && p.floored().z === 0) ? { name: 'dirt', boundingBox: 'block', position: p.floored() } : { name: 'air', boundingBox: 'empty', position: p.floored() };
    bBad.isProtected = () => false; bBad.dig = async () => { dug++; }; bBad.syncWindow = async () => {};
    assert.strictEqual(await bBad.forceUnstick(), false, 'forceUnstick must refuse >3-block drops on all sides');
  }

  // 3. Ping-safe polling in tillAndPlantOne (180ms delayed block update) & open-sky y=62 shoreline not treated as caveLip
  {
    delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/farmer.js'))];
    const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));
    const grid = new Map();
    const setB = (x, y, z, n) => grid.set(`${x},${y},${z}`, { name: n, position: new Vec3(x, y, z), boundingBox: /^(air|wheat|water)$/.test(n) ? 'empty' : 'block', light: 15, getProperties: () => ({}) });
    setB(1, 61, 0, 'dirt'); setB(0, 61, 0, 'water'); setB(1, 62, 0, 'air');
    const inv = [{ name: 'wooden_hoe', count: 1 }, { name: 'wheat_seeds', count: 4 }, { name: 'wooden_sword', count: 1 }, { name: 'wooden_pickaxe', count: 1 }];
    const timers = [];
    const bot = {
      username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
      entity: { position: new Vec3(0, 62, 0), yaw: 0, onGround: true },
      registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
      inventory: { items: () => inv, slots: [], emptySlotCount: () => 20 },
      pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} }, entities: {},
      lookAt: async () => {},
      activateBlock: async (blk) => {
        const p = blk.position.clone();
        if (bot.heldItem?.name === 'wooden_hoe') timers.push(setTimeout(() => setB(p.x, p.y, p.z, 'farmland'), 180));
        else if (bot.heldItem?.name === 'wheat_seeds') timers.push(setTimeout(() => { setB(p.x, p.y + 1, p.z, 'wheat'); inv[1].count--; }, 180));
      },
    };
    const origNow = Date.now;
    let tNow = origNow();
    Date.now = () => tNow;
    const body = {
      bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
      check() {}, gate: async () => {},
      wait: async (ms) => {
        if (ms >= 4000) { tNow += 150000; return; }
        await new Promise((r) => setTimeout(r, Math.min(ms, 80)));
        tNow += ms;
      },
      items: () => inv.filter((i) => i.count > 0),
      count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
      find: (n) => inv.find((i) => i.name === n && i.count > 0) || null,
      weapon: () => inv[2], best: () => inv[3], foodCount: () => 0, hostiles: () => [], isDay: () => true,
      underground: () => false, roof: () => null,
      spawnGround: () => ({ x: 0, y: 69, z: 0, dim: 'overworld' }),
      at: (p) => grid.get(`${p.floored().x},${p.floored().y},${p.floored().z}`) || { name: 'air', boundingBox: 'empty', position: p.floored(), light: 15, getProperties: () => ({}) },
      solid: (p) => body.at(p).boundingBox === 'block', isAir: (p) => body.at(p).name === 'air',
      isWater: (p) => body.at(p).name === 'water', wetNear: () => false, isLava: () => false, lavaNear: () => false, isProtected: () => false,
      blocks: (names) => [...grid.values()].filter((b) => names.includes(b.name)).map((b) => b.position.clone()),
      near: async () => {}, goto: async () => {}, dig: async () => {}, equip: async (it) => { bot.heldItem = it; }, collect: async () => {}, outOfWater: async () => {},
    };
    const fm = makeFarmer(body, { obtain: async () => {}, fillBucket: async () => {} }, { center: () => new Vec3(0, 69, 0), unlit: () => [], spawnHoles: () => [], spawnTreeLogs: () => 200, spawnWheatCount: () => 0 }, null, () => {}, { ledger: [], farmChests: [], places: {} }, () => {}, { swarm: null, botName: 'QwenVoyager2' });
    let summary;
    try {
      summary = await fm.tendEstate();
    } finally {
      timers.forEach((t) => clearTimeout(t));
      Date.now = origNow;
    }
    assert(!/climbing from the cave lip/.test(summary), 'open-sky y=62 shoreline must not trigger caveLip: ' + summary);
    assert.strictEqual(body.at(new Vec3(1, 61, 0)).name, 'farmland', 'delayed 180ms till must be detected');
    assert.strictEqual(body.at(new Vec3(1, 62, 0)).name, 'wheat', 'delayed 180ms plant must be detected');
  }
  console.log('testUncommittedAuditFixes: PASS');
}

async function testWaterloggedSpreadAndUnstick() {
  const { EventEmitter } = require('events');
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/body.js'))];
  const { guardPathfinderPhysics } = require(path.join(REPO, 'worlds/minecraft/body.js'));
  delete require.cache[require.resolve(path.join(REPO, 'worlds/minecraft/farmer.js'))];
  const makeFarmer = require(path.join(REPO, 'worlds/minecraft/farmer.js'));
  const Body = loadBodyClass();
  const tmpSw = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-wl-'));
  try {
    const swarm = createSwarm({ rootDir: tmpSw, names: ['QwenVoyager', 'QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
    swarm.shared.spawns = [{ x: 0, y: 70, z: 0, dim: 'overworld' }];

    const makeMock = (inv, mem, { hasWell = false, dryRadius = 26, blockWaterScan = false, nearFn = null } = {}) => {
      const grid = new Map();
      const setB = (x, y, z, name, props = {}, light = 15) => grid.set(`${x},${y},${z}`, {
        name, position: new Vec3(x, y, z),
        boundingBox: /^(air|cave_air|wheat|water|torch)$/.test(name) ? 'empty' : 'block',
        light,
        getProperties: () => props,
      });
      for (let x = -dryRadius; x <= dryRadius; x++) for (let z = -dryRadius; z <= dryRadius; z++) {
        setB(x, 69, z, 'stone');
        setB(x, 70, z, 'grass_block');
        setB(x, 71, z, 'air');
      }
      if (hasWell) {
        mem.farmWell = { x: 0, y: 70, z: 0, dim: 'overworld' };
        for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) setB(dx, 70, dz, 'water', { level: 0 });
      }
      const getB = (p) => grid.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || { name: 'air', position: p.floored(), boundingBox: 'empty', light: 15, getProperties: () => ({}) };
      let lastLook = null;
      const bot = {
        username: 'QwenVoyager2', health: 20, food: 20, heldItem: null,
        entity: { position: new Vec3(2, 71, 2), yaw: 0, onGround: true, effects: [] },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
        inventory: { items: () => inv.filter((i) => i.count > 0), slots: [], emptySlotCount: () => 20 },
        pathfinder: { movements: { allowSprinting: true }, setGoal() {}, stop() {} },
        entities: {},
        lookAt: async (pt) => { lastLook = pt; },
        activateItem: () => {
          if (!lastLook) return;
          const q = lastLook.floored();
          if (bot.heldItem?.name === 'bucket' && getB(q).name === 'water') {
            const eb = inv.find((i) => i.name === 'bucket'); if (eb) eb.count--;
            const wb = inv.find((i) => i.name === 'water_bucket'); if (wb) wb.count++; else inv.push({ name: 'water_bucket', count: 1, type: 326 });
          } else if (bot.heldItem?.name === 'water_bucket') {
            setB(q.x, q.y, q.z, 'water', { level: 0 });
            const wb = inv.find((i) => i.name === 'water_bucket'); if (wb) wb.count--;
            const eb = inv.find((i) => i.name === 'bucket'); if (eb) eb.count++; else inv.push({ name: 'bucket', count: 1, type: 325 });
          }
        },
        activateBlock: async (blk) => {
          if (!blk) return;
          if (/_hoe$/.test(bot.heldItem?.name || '') && /^(grass_block|dirt)$/.test(blk.name)) {
            setB(blk.position.x, blk.position.y, blk.position.z, 'farmland');
          } else if (bot.heldItem?.name === 'wheat_seeds' && blk.name === 'farmland') {
            const sd = inv.find((i) => i.name === 'wheat_seeds'); if (sd && sd.count > 0) { sd.count--; setB(blk.position.x, blk.position.y + 1, blk.position.z, 'wheat', { age: 0 }); }
          }
        },
        placeBlock: async (floor, face) => {
          const dest = floor.position.offset(face.x, face.y, face.z);
          const it = bot.heldItem;
          if (!it || it.count <= 0) throw new Error('no held item');
          const cur = getB(dest);
          const wl = cur.name === 'water' && Number(cur.getProperties?.().level ?? 0) === 0;
          it.count--;
          setB(dest.x, dest.y, dest.z, it.name, wl ? { waterlogged: true } : {});
        },
      };
      const body = {
        bot, dim: 'overworld', ended: false, get pos() { return bot.entity.position; },
        check() {}, gate: async () => {}, wait: async () => {},
        items: () => inv.filter((i) => i.count > 0),
        count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
        find: (n) => inv.find((i) => i.name === n && i.count > 0) || null,
        weapon: () => inv.find((i) => /_sword$/.test(i.name)) || null,
        best: () => inv.find((i) => /_pickaxe$/.test(i.name)) || null,
        foodCount: () => 0, hostiles: () => [], isDay: () => true, underground: () => false,
        at: getB, solid: (p) => getB(p).boundingBox === 'block', isAir: (p) => getB(p).name === 'air',
        isWater: (p) => getB(p).name === 'water', wetNear: () => false, isLava: () => false, lavaNear: () => false,
        isProtected: () => false,
        blocks: (names, dist) => [...grid.values()].filter((b) => !(blockWaterScan && b.name === 'water') && names.includes(b.name) && b.position.distanceTo(body.pos) <= dist).map((b) => b.position.clone()),
        near: nearFn || (async (p) => { bot.entity.position = p.offset(0, 1, 0); }),
        goto: async (g) => { if (g?.x != null) bot.entity.position = new Vec3(g.x, g.y, g.z); },
        dig: async (blk) => setB(blk.position.x, blk.position.y, blk.position.z, 'air'),
        equip: async (it) => { bot.heldItem = it; },
        collect: async () => {}, outOfWater: async () => {},
        placeAt: async (p, nm) => {
          const it = inv.find((i) => i.name === nm && i.count > 0);
          if (!it) throw new Error(`no ${nm}`);
          it.count--; setB(p.x, p.y, p.z, nm);
        },
      };
      const obtained = [];
      const sk = {
        obtain: async (item, count) => {
          obtained.push(`${item}x${count}`);
          if (item === 'cobblestone_slab') {
            const cb = inv.find((i) => i.name === 'cobblestone'); if (cb) cb.count -= 3;
            inv.push({ name: 'cobblestone_slab', count: 6, type: 44 });
          } else if (/_slab$/.test(item)) {
            const pl = inv.find((i) => /_planks$/.test(i.name)); if (pl) pl.count -= 3;
            inv.push({ name: item, count: 6, type: 44 });
          }
        },
        fillBucket: async () => {},
      };
      const est = { center: () => new Vec3(0, 70, 0), unlit: () => [], spawnHoles: () => [], spawnTreeLogs: () => 200, spawnWheatCount: () => 0 };
      const f = makeFarmer(body, sk, est, null, () => {}, mem, () => {}, { swarm, botName: 'QwenVoyager2' });
      return { f, body, bot, setB, getB, obtained, grid };
    };

    // 1. coverWaterWithWalkable prefers carried leaves, falls back to auto-crafted slabs, refuses well cell
    {
      const mem = { farmWater: [], ledger: [] };
      const inv = [{ name: 'oak_leaves', count: 1, type: 18 }, { name: 'cobblestone', count: 6, type: 4 }];
      const { f, setB, getB, obtained } = makeMock(inv, mem, { hasWell: true });
      assert.strictEqual(await f.coverWaterWithWalkable(new Vec3(0, 70, 0)), false, 'must refuse covering 2x2 farmWell cell');
      setB(10, 70, 10, 'water', { level: 0 });
      assert.strictEqual(await f.coverWaterWithWalkable(new Vec3(10, 70, 10)), true, 'must cover pocket with carried oak_leaves');
      assert.strictEqual(getB(new Vec3(10, 70, 10)).name, 'oak_leaves');
      assert.strictEqual(getB(new Vec3(10, 70, 10)).getProperties().waterlogged, true);
      setB(18, 70, 10, 'water', { level: 0 });
      assert.strictEqual(await f.coverWaterWithWalkable(new Vec3(18, 70, 10)), true, 'must craft & place cobblestone_slab when out of leaves');
      assert.strictEqual(getB(new Vec3(18, 70, 10)).name, 'cobblestone_slab');
      assert.strictEqual(getB(new Vec3(18, 70, 10)).getProperties().waterlogged, true);
      assert(obtained.includes('cobblestone_slabx6'), 'must auto-craft cobblestone_slab: ' + JSON.stringify(obtained));
    }

    // 2. isHydratingWater + findEstateWaters recognize waterlogged leaves/slabs when water scan is empty + Body.isProtected
    {
      const mem = { farmWater: [], ledger: [] };
      const inv = [{ name: 'wooden_hoe', count: 1, type: 290 }, { name: 'wooden_sword', count: 1, type: 268 }, { name: 'wooden_pickaxe', count: 1, type: 270 }, { name: 'wheat_seeds', count: 8, type: 295 }];
      const { f, setB, getB } = makeMock(inv, mem, { blockWaterScan: true });
      setB(12, 70, 0, 'oak_leaves', { waterlogged: true });
      setB(0, 70, 12, 'oak_slab', { waterlogged: true });
      assert.strictEqual(f.isHydratingWater(new Vec3(12, 70, 0)), true, 'waterlogged leaves must hydrate');
      assert.strictEqual(f.isHydratingWater(new Vec3(0, 70, 12)), true, 'waterlogged slab must hydrate');
      const ws = f.findEstateWaters(new Vec3(0, 70, 0), 30);
      assert(ws.some((p) => p.x === 12 && p.z === 0) && ws.some((p) => p.x === 0 && p.z === 12), 'findEstateWaters must include waterlogged leaves & slabs');

      const protB = new Body({ entity: { position: new Vec3(0, 71, 0), effects: [] }, game: { dimension: 'overworld' }, health: 20, inventory: { items: () => [], slots: [] }, entities: {}, pathfinder: { setGoal() {}, stop() {} } }, () => {}, mem);
      protB.at = getB;
      assert.strictEqual(protB.isProtected(new Vec3(12, 70, 0)), true, 'Body.isProtected must protect waterlogged leaves');
      assert.strictEqual(protB.isProtected(new Vec3(0, 70, 12)), true, 'Body.isProtected must protect waterlogged slabs');
      assert.strictEqual(protB.isProtected(new Vec3(5, 70, 5)), false, 'plain grass must not be protected');
    }

    // 3. pickBottleneck ranks spread_water (94) above expand_farm (87), dark_lighting (85), perimeter_fort (82); spreadWaterGrid places >=2 spaced waterlogged pockets
    {
      const mem = { farmWater: [], ledger: [] };
      const inv = [
        { name: 'wooden_sword', count: 1, type: 268 },
        { name: 'wooden_hoe', count: 1, type: 290 },
        { name: 'wooden_pickaxe', count: 1, type: 270 },
        { name: 'oak_log', count: 6, type: 17 },
        { name: 'water_bucket', count: 2, type: 326 },
        { name: 'oak_slab', count: 6, type: 44 },
        { name: 'torch', count: 4, type: 50 },
        { name: 'cobblestone', count: 16, type: 4 },
      ];
      const { f, setB } = makeMock(inv, mem, { hasWell: true, dryRadius: 24 });
      for (let x = -14; x <= 14; x += 6) for (let z = -14; z <= 14; z += 6) setB(x, 71, z, 'air', {}, 0);
      const bn = f.pickBottleneck(new Vec3(0, 70, 0));
      assert.strictEqual(bn.top.id, 'spread_water', 'spread_water (94) must outrank expand_farm/dark_lighting/perimeter_fort: ' + JSON.stringify(bn.ranked));
      assert.strictEqual(bn.top.score, 94);
      const spreadN = await f.spreadWaterGrid(new Vec3(0, 70, 0), 3);
      assert(spreadN >= 2 && mem.farmWater.length >= 2, 'spreadWaterGrid must place >=2 spaced waterlogged pockets (spreadN=' + spreadN + ', farmWater=' + mem.farmWater.length + ')');
      const [w1, w2] = mem.farmWater;
      assert(Math.max(Math.abs(w1.x - w2.x), Math.abs(w1.z - w2.z)) >= 8, 'spread pockets must be spaced >=8 apart');
      assert(mem.farmWater.every((w) => w.kind === 'waterlogged'), 'spread pockets must be waterlogged');
    }

    // 4. guardPathfinderPhysics catches monitorMovement placingBlock undefined TypeError and resets goal
    {
      const bot = new EventEmitter();
      let goalReset = 0, cleared = 0;
      bot.pathfinder = { setGoal: (g) => { if (g === null) goalReset++; } };
      bot.clearControlStates = () => { cleared++; };
      function monitorMovement() { throw new TypeError("Cannot read properties of undefined (reading 'y')"); }
      bot.on('physicsTick', monitorMovement);
      const logs = [];
      guardPathfinderPhysics(bot, (m) => logs.push(m));
      bot.emit('physicsTick');
      assert.strictEqual(goalReset, 1, 'guard must reset pathfinder goal on placingBlock TypeError');
      assert.strictEqual(cleared, 1, 'guard must clearControlStates on placingBlock TypeError');
      assert(logs.some((l) => /monitorMovement guard caught/.test(l)));
    }

    // 5. forceUnstick: skips 7500ms stone when allowHard=false, breaks stone & steps up when allowHard=true, rotates sides
    {
      const dugHard = [];
      const bot = {
        entity: { position: new Vec3(0.5, 70, 0.5), yaw: 0, onGround: true, effects: [] },
        game: { dimension: 'overworld' }, health: 20, inventory: { items: () => [], slots: [] },
        pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => null },
        lookAt: async () => {},
        setControlState: (k, v) => { if (k === 'forward' && v && dugHard.length >= 2) bot.entity.position = new Vec3(2.5, 71, 0.5); },
        clearControlStates: () => {}, closeWindow() {},
      };
      const b = new Body(bot, () => {}, {});
      const stone = (pos) => ({ name: 'stone', boundingBox: 'block', position: pos, digTime: () => 7500 });
      b.at = (p) => {
        const q = p.floored();
        if (q.y <= 69) return stone(q);
        if (q.x === 0 && q.z === 0 && (q.y === 70 || q.y === 71)) return { name: 'air', boundingBox: 'empty', position: q };
        if (dugHard.some((d) => d.equals(q))) return { name: 'air', boundingBox: 'empty', position: q };
        return stone(q);
      };
      b.isProtected = () => false; b.lavaNear = () => false; b.wetNear = () => false;
      b.syncWindow = async () => {};
      b.dig = async (blk) => { dugHard.push(blk.position.clone()); };
      assert.strictEqual(await b.forceUnstick({ allowHard: false }), false, 'bare-hand forceUnstick without allowHard must skip 7500ms stone');
      assert.strictEqual(dugHard.length, 0);
      assert.strictEqual(await b.forceUnstick({ allowHard: true }), true, 'forceUnstick({ allowHard: true }) must break stone and escape');
      assert(dugHard.length > 0);
      assert.strictEqual(b._unstickSpin, 2, 'unstick spin must rotate across calls');
    }

    // 6. wallTrapHere reaches 2 after two wallIn records at the same cell within 3 min
    {
      const b = new Body({ entity: { position: new Vec3(-106, 61, 165) }, game: { dimension: 'overworld' }, health: 20, inventory: { items: () => [], slots: [] }, entities: {}, pathfinder: { setGoal() {}, stop() {} } }, () => {}, {});
      b.wallIns = [{ x: -106, y: 61, z: 165, at: Date.now() }, { x: -105, y: 61, z: 165, at: Date.now() - 30000 }];
      assert.strictEqual(b.wallTrapHere(new Vec3(-106, 61, 165)), 2, 'wallTrapHere must detect repeated wall-ins at same spot');
    }

    // 7. gatherLocalWood / sweepBatch aborts early after 2 stuck no-move trees instead of iterating all 8
    {
      const mem = { farmWater: [], ledger: [] };
      const inv = [{ name: 'wooden_sword', count: 1, type: 268 }, { name: 'wooden_hoe', count: 1, type: 290 }, { name: 'wooden_pickaxe', count: 1, type: 270 }];
      let nearCalls = 0;
      const { f, body, setB } = makeMock(inv, mem, {
        hasWell: true, dryRadius: 20,
        nearFn: async () => { nearCalls++; throw new Error('no path'); },
      });
      let woodNearCalls = null;
      body.wait = async (ms) => { if (ms >= 4000) { woodNearCalls = nearCalls; body.dim = 'done'; } };
      for (let i = 0; i < 6; i++) setB(10 + i * 2, 71, 10, 'oak_log');
      await f.tendEstate().catch(() => {});
      const checked = woodNearCalls ?? nearCalls;
      assert(checked >= 1 && checked <= 4, 'stuck gatherLocalWood/sweepBatch must abort early instead of trying all 6 trees (nearCalls=' + checked + ')');
    }

    // 8. unstick({ stuck: true }) at night with hostiles on stone does NOT return early via shelter() and triggers endLife({ force: true }) at level >= 3
    {
      const bodyModPath = require.resolve(path.join(REPO, 'worlds/minecraft/body.js'));
      const skillsModPath = require.resolve(path.join(REPO, 'worlds/minecraft/skills.js'));
      const idxModPath = require.resolve(path.join(REPO, 'worlds/minecraft/index.js'));
      const origBody = require(bodyModPath);
      let shelterCalls = 0, forceUnstickCalls = 0, endLifeForceCalls = 0;
      const stubBot = {
        username: 'QwenVoyager2', health: 12, food: 17,
        entity: { position: new Vec3(-93, 61, 182), yaw: 0, onGround: true, effects: [] },
        game: { dimension: 'overworld' },
        inventory: { items: () => [], slots: [], emptySlotCount: () => 36 },
        registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
        entities: {}, pathfinder: { setGoal() {}, stop() {}, isMoving: () => false },
        clearControlStates() {}, on() {}, once() {},
      };
      const stubBody = {
        bot: stubBot, dim: 'overworld', ended: false, deaths: 0,
        get pos() { return stubBot.entity.position; },
        begin() {}, check() {}, gate: async () => {},
        outOfWater: async () => {},
        isDay: () => false, weapon: () => null, best: () => null,
        items: () => [], armor: () => [], count: () => 0, find: () => null,
        foodCount: () => 0,
        hostiles: () => [{ name: 'skeleton', position: new Vec3(-90, 61, 182) }],
        roof: () => 68, sealed: () => false,
        blocks: () => [], at: () => ({ name: 'stone', boundingBox: 'block' }),
        solid: () => true, isAir: () => false, isWater: () => false, isLava: () => false,
        goto: async () => { throw new Error('no path'); },
        forceUnstick: async (o) => { forceUnstickCalls++; assert(o?.allowHard, 'stuck unstick must pass allowHard: true'); return false; },
      };
      const origBodyCache = require.cache[bodyModPath];
      const origSkillsCache = require.cache[skillsModPath];
      const origIdxCache = require.cache[idxModPath];
      require.cache[bodyModPath] = { id: bodyModPath, filename: bodyModPath, loaded: true, exports: { ...origBody, connect: async () => stubBody } };
      require.cache[skillsModPath] = {
        id: skillsModPath, filename: skillsModPath, loaded: true,
        exports: () => ({
          shelter: async () => { shelterCalls++; return 'could not dig in'; },
          explore: async () => {},
          escapeLedge: async () => { throw new Error('stuck'); },
          climbToward: async () => { throw new Error('stuck'); },
          surface: async () => { throw new Error('stuck'); },
          endLife: async (o) => { if (o?.force) endLifeForceCalls++; return 'ended'; },
        }),
      };
      delete require.cache[idxModPath];
      const makeWorld = require(idxModPath);
      const wDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-idx-'));
      try {
        const w = makeWorld({ dir: wDir, log: () => {}, botName: 'QwenVoyager2', role: 'farmer' });
        await w.ready();
        w.onStuck(3, stubBot.entity.position);
        await w.unstick({ stuck: true });
        assert.strictEqual(shelterCalls, 0, 'stuck unstick must NEVER short-circuit into shelter()');
        assert(forceUnstickCalls >= 1, 'stuck unstick must invoke forceUnstick({ allowHard: true })');
        assert.strictEqual(endLifeForceCalls, 1, 'level>=3 trapped low-gear bot must trigger endLife({ force: true })');
      } finally {
        stubBody.ended = true;
        require.cache[bodyModPath] = origBodyCache;
        require.cache[skillsModPath] = origSkillsCache;
        require.cache[idxModPath] = origIdxCache;
        fs.rmSync(wDir, { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(tmpSw, { recursive: true, force: true });
  }
  console.log('testWaterloggedSpreadAndUnstick: PASS');
}

// Under a roof the swim goes to air that connects through water, not to the nearest spot in a straight line.
async function testAirRoute() {
  const Body = loadBodyClass();
  // A flooded room 5x5x2 under dirt at y 12; a shaft of water at (4, 0) leads up to air. A sealed pool behind a wall at x -2 is nearer.
  const water = (x, y, z) => (y >= 10 && y <= 11 && x >= 0 && x <= 4 && z >= -2 && z <= 2) || (x === 4 && z === 0 && y >= 10 && y <= 14) || (x === -2 && z === 0 && y === 11);
  const air = (x, y, z) => y >= 15 || (x === -2 && z === 0 && y >= 12);
  const name = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return air(x, y, z) ? 'air' : water(x, y, z) ? 'water' : 'dirt'; };
  const body = Object.create(Body.prototype);
  Object.defineProperty(body, 'pos', { value: new Vec3(0.5, 10.2, 0.5) });
  body.at = (p) => { const n = name(p); return { name: n, boundingBox: n === 'dirt' ? 'block' : 'empty', position: p.floored(), getProperties: () => ({}) }; };
  body.bot = {};
  const route = body.airRoute();
  assert.ok(route && route.length, 'a way to air');
  const end = route[route.length - 1];
  assert.ok(end.x === 4 && end.z === 0 && end.y === 14, `ends under the air at the top of the shaft, got ${end}`);
  for (let i = 1; i < route.length; i++) assert.strictEqual(route[i].distanceTo(route[i - 1]), 1);
  // Dry ground: a flooded cellar (y 10-11) with a ledge to stand on at (4, 12, 1), reached up the shaft.
  const at0 = body.at; body.at = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), n = x === 4 && z === 1 && (y === 12 || y === 13) ? 'air' : null; return n ? { name: n, boundingBox: 'empty', position: p.floored(), getProperties: () => ({}) } : at0(p); };
  const dry = body.landRoute({ x: 10, y: 12, z: 0 });
  assert.ok(!body.solid(new Vec3(4, 12, 1)) && body.solid(new Vec3(4, 15, 4)) === false, 'mock ground');
  assert.ok(dry && dry.length, 'a way to dry ground');
  { const e = dry[dry.length - 1]; assert.ok(!body.isWater(e) && body.solid(e.offset(0, -1, 0)), `ends standing on dry ground, got ${e}`); }
  console.log('  air route: ok');
}
async function testLavaEscapeAndPearlGraves() {
  const { EventEmitter } = require('events');
  const Body = loadBodyClass();
  const makePearls = require(path.join(REPO, 'worlds/minecraft/pearls.js'));
  const mcData = require('minecraft-data')('26.1.2');
  const Block = require('prismarine-block')('26.1.2');
  const { Physics, PlayerState } = require('prismarine-physics');

  /* 1. Endless 4-deep Nether lava sea (y 28..31 over netherrack y 27): builds adjacent island to y 31 and climbs onto y 32 */
  {
    const realNow = Date.now, realSetTimeout = global.setTimeout, realClearTimeout = global.clearTimeout;
    let fakeNow = 2000000;
    const cancelled = new Set();
    Date.now = () => fakeNow;
    const blocks = new Map();
    const getBlock = (p) => {
      const f = p.floored(), k = `${f.x},${f.y},${f.z}`;
      const name = blocks.get(k) || (f.y <= 27 ? 'netherrack' : f.y <= 31 ? 'lava' : 'air');
      const b = Block.fromStateId(mcData.blocksByName[name].defaultState, 0);
      b.position = f;
      return b;
    };
    const phy = Physics(mcData, { getBlock });
    const inv = [
      { name: 'diamond_pickaxe', count: 1, type: 1, slot: 36 },
      { name: 'cobblestone', count: 64, type: 2, slot: 37 },
      { name: 'bread', count: 8, type: 3, slot: 38 },
    ];
    const ctrl = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
    const bt = {
      version: '26.1.2', jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
      game: { dimension: 'the_nether', difficulty: 'hard' }, health: 16, food: 17, heldItem: inv[0],
      registry: { blocksByName: mcData.blocksByName, itemsByName: mcData.itemsByName, foodsByName: { bread: { foodPoints: 5 } } },
      inventory: { items: () => inv.filter((i) => i.count > 0), slots: [] },
      pathfinder: { setGoal() {}, stop() {} }, entities: {},
      entity: {
        position: new Vec3(0.5, 28.0, 0.5), velocity: new Vec3(0, 0, 0),
        onGround: true, isInWater: false, isInLava: true, isInWeb: false,
        isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false,
        yaw: 0, pitch: 0, effects: [], attributes: {},
      },
      blockAt: (p) => getBlock(p),
      look: async (yaw, pitch) => { bt.entity.yaw = yaw; bt.entity.pitch = pitch; },
      lookAt: async (pt) => {
        const dx = pt.x - bt.entity.position.x, dy = pt.y - (bt.entity.position.y + 1.62), dz = pt.z - bt.entity.position.z;
        bt.entity.yaw = Math.atan2(-dx, -dz);
        bt.entity.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      },
      setControlState: (k, v) => { ctrl[k] = !!v; },
      getControlState: (k) => !!ctrl[k],
      clearControlStates: () => { for (const k of Object.keys(ctrl)) ctrl[k] = false; },
      equip: async (it) => { bt.heldItem = it; },
      placeBlock: async (ref, face) => {
        const t = ref.position.plus(face), p = bt.entity.position;
        assert(p.offset(0, 1.62, 0).distanceTo(t.offset(0.5, 0.5, 0.5)) <= 4.8, `lava placement out of survival reach: eye ${p.offset(0, 1.62, 0)} -> ${t}`);
        const hitOwnBox = p.x + 0.3 > t.x && p.x - 0.3 < t.x + 1 && p.z + 0.3 > t.z && p.z - 0.3 < t.z + 1 && p.y + 1.8 > t.y && p.y < t.y + 1;
        assert(!hitOwnBox, `cannot place block inside bot hitbox at ${t} while at ${p}`);
        const cb = inv.find((i) => i.name === 'cobblestone');
        assert(cb && cb.count > 0 && bt.heldItem?.name === 'cobblestone', 'must hold cobblestone to place');
        cb.count--;
        blocks.set(`${t.x},${t.y},${t.z}`, 'cobblestone');
      },
      activateItem: () => { const br = inv.find((i) => i.name === 'bread'); if (br && bt.heldItem?.name === 'bread') { br.count--; bt.food = Math.min(20, bt.food + 5); } },
      deactivateItem: () => {},
      stopDigging: () => {},
    };
    const tickPhysics = (ms) => {
      const steps = Math.min(40, Math.max(1, Math.round(ms / 50)));
      for (let i = 0; i < steps; i++) {
        const st = new PlayerState(bt, ctrl);
        phy.simulatePlayer(st, { getBlock }).apply(bt);
      }
    };
    global.setTimeout = (fn, ms, ...args) => {
      const id = realSetTimeout(() => {
        if (cancelled.delete(id)) return;
        fakeNow += ms;
        if (ms >= 20) tickPhysics(ms);
        fn(...args);
      }, 0);
      return id;
    };
    global.clearTimeout = (id) => { cancelled.add(id); return realClearTimeout(id); };
    try {
      const logs = [];
      const bd = new Body(bt, (m) => logs.push(m), {});
      bd.bornAt = fakeNow - 10000;
      await bd.reflex();
      assert(!bt.entity.isInLava && !bd.isLava(bd.pos), `bot must escape 4-deep Nether lava ocean (ended at ${bd.pos}, inLava=${bt.entity.isInLava})`);
      assert(bt.entity.onGround && bd.pos.y >= 32 && bd.solid(bd.pos.offset(0, -0.3, 0).floored()), `bot must finish standing on its built island at y>=32, got pos=${bd.pos} onGround=${bt.entity.onGround}`);
      assert.strictEqual(bt.food, 20, 'bot must eat after escaping lava at hp=16 food=17 to heal through afterburn');
    } finally {
      global.clearTimeout = realClearTimeout;
      global.setTimeout = realSetTimeout;
      Date.now = realNow;
    }
  }

  /* 2. startReflexes preempts active non-lava reflex (e.g. eating in life #743) within one 250ms tick when dropped into lava */
  {
    const bt = Object.assign(new EventEmitter(), {
      game: { dimension: 'the_nether' }, health: 14, food: 14, controlState: {},
      registry: { blocksByName: {}, itemsByName: {}, foodsByName: { bread: { foodPoints: 5 } } },
      inventory: { items: () => [{ name: 'bread', count: 8, type: 3 }], slots: [] },
      pathfinder: { setGoal() {}, stop() {} }, entities: {},
      entity: { position: new Vec3(0.5, 33, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, yaw: 0, effects: [] },
      blockAt: (p) => ({ name: p.y <= 32 ? 'netherrack' : 'air', boundingBox: p.y <= 32 ? 'block' : 'empty', position: p.floored() }),
      setControlState() {}, clearControlStates() {}, stopDigging() {}, look: async () => {}, lookAt: async () => {},
      deactivateItem: () => { deactivated = true; },
    });
    let deactivated = false, resolveEat;
    const logs = [];
    const bd = new Body(bt, (m) => logs.push(m), {});
    bd.bornAt = Date.now() - 10000;
    bd.isWater = () => false;
    bd.isLava = () => bt.entity.isInLava;
    bd.eat = () => new Promise((r) => { resolveEat = r; });
    bd.startReflexes();
    try {
      await new Promise((r) => setTimeout(r, 320));
      assert(logs.some((l) => /reflex: eating/.test(l)), `expected eating reflex to start, got ${logs.join(' | ')}`);
      bt.entity.isInLava = true;
      setTimeout(() => { bt.entity.isInLava = false; }, 360);
      await new Promise((r) => setTimeout(r, 500));
      assert(logs.some((l) => /reflex: in lava/.test(l)), `lava must immediately preempt active eating reflex instead of waiting seconds; logs=${logs.join(' | ')}`);
      assert(deactivated, 'preempting eating for lava must deactivateItem');
    } finally {
      bd.ended = true;
      clearInterval(bd.timer);
      clearInterval(bd.fallTimer);
      resolveEat?.();
    }
  }

  /* 3. pearlGraves never staircases into a y<=35 lava grave: marks chestless lava grave done and bridges over chested lava grave at y+2 (life #748) */
  {
    const creepCalls = [];
    let hasChest = false;
    const inv = [{ name: 'diamond_sword', count: 1 }, { name: 'diamond_pickaxe', count: 1 }, { name: 'cobblestone', count: 128 }];
    const bt = {
      health: 20, food: 20,
      entity: { position: new Vec3(-402.5, 65, 64.5), yaw: 0, pitch: -1.2, onGround: true, effects: [] },
      registry: { biomesByName: {}, blocksByName: {}, itemsByName: {}, foodsByName: {} },
      entities: {}, world: null,
    };
    const pBody = {
      bot: bt, dim: 'the_nether', noReflexFight: false,
      get pos() { return bt.entity.position; },
      cell() { return bt.entity.position.offset(0, 0.2, 0).floored(); },
      check() {}, wait: async () => {},
      items: () => inv, count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
      weapon: () => inv[0], best: () => inv[1], foodCount: () => 16,
      at: (p) => { const f = p.floored(); if (hasChest && f.x === -396 && f.y === 32 && f.z === 77) return { name: 'chest', boundingBox: 'block', position: f }; return { name: f.y <= 31 ? 'lava' : 'air', boundingBox: 'empty', position: f }; },
      solid: (p) => { const f = p.floored(); return hasChest && f.x === -396 && f.y === 32 && f.z === 77; },
      isLava: (p) => p.floored().y <= 31,
      isWater: () => false, lavaNear: () => false,
      blocks: (names) => (hasChest && names.includes('chest') ? [new Vec3(-396, 32, 77)] : []),
      hostiles: () => [],
    };
    const mem = { rodGraves: [{ x: -396, y: 31, z: 77, dim: 'the_nether', pearls: 8, life: 747 }] };
    const logs = [];
    const pearls = makePearls({
      body: pBody, log: (m) => logs.push(m), mem, save: () => {},
      creep: async (by, to) => { creepCalls.push({ by, to }); bt.entity.position = new Vec3(to.x + 2.5, to.y, to.z + 0.5); return true; },
      tunnelTo: async (x, z) => { bt.entity.position = new Vec3(x - 6.5, 65, z - 6.5); },
      toY: async () => {},
      tryDo: async (fn) => { try { return await fn(); } catch (_) { return null; } },
      loot: async () => (hasChest ? 1 : 0),
    });
    await pearls.pearlGraves(12);
    assert.strictEqual(mem.rodGraves[0].done, true, 'chestless lava-sea grave must be marked done without descending into lava');
    assert.strictEqual(creepCalls.length, 0, 'must not creep down toward a chestless y=31 lava grave');

    hasChest = true;
    bt.entity.position = new Vec3(-402.5, 65, 64.5);
    mem.rodGraves = [{ x: -396, y: 31, z: 77, dim: 'the_nether', pearls: 8, life: 747 }];
    await pearls.pearlGraves(12);
    assert(creepCalls.length >= 1, 'chested lava grave should creep to an elevated vantage');
    assert(creepCalls[0].to.y >= 33, `must target above lava (y>=33), got ${creepCalls[0].to}`);
    assert.strictEqual(creepCalls[0].by(new Vec3(-396, 31, 77)), false, 'vantage predicate must reject cells at/in the lava level');
    assert.strictEqual(creepCalls[0].by(new Vec3(-394, 33, 77)), true, 'vantage predicate must accept elevated cell beside the grave');
  }
  console.log('testLavaEscapeAndPearlGraves: PASS');
}
async function testDrowningRoofDig() {
  const Body = loadBodyClass();
  const run = async ({ roof, tool, oxygen }) => {
    let dug = 0, swam = 0;
    const pos = new Vec3(0.5, 13.2, 0.5);
    const roofPos = new Vec3(0, 15, 0);
    const bt = {
      entity: { position: pos, yaw: 0, onGround: false, effects: [] },
      game: { dimension: 'overworld' }, health: 16, oxygenLevel: oxygen, food: 15,
      registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} },
      inventory: { items: () => (tool ? [{ name: tool, count: 1, type: 1 }] : []), slots: [] },
      pathfinder: { setGoal() {}, stop() {}, bestHarvestTool: () => (tool ? { name: tool, type: 1 } : null) },
      entities: {},
      look: async () => {}, lookAt: async () => { swam++; },
      dig: async (blk) => { dug++; bt.oxygenLevel = 20; pos.y = 16.2; if (blk) blk.boundingBox = 'empty'; },
      equip: async () => {}, setControlState(k, on) { if (k === 'forward' && on) swam++; }, clearControlStates() {},
      blockAt: (p) => bd.at(p),
    };
    const bd = new Body(bt, () => {}, {});
    bd.isWater = (p) => { const f = p.floored(); return f.y <= 14 && f.y >= 12; };
    bd.isAir = (p) => p.floored().y >= 16;
    bd.isLava = () => false; bd.lavaNear = () => false; bd.wetNear = () => true;
    bd.at = (p) => {
      const f = p.floored();
      if (f.x === 0 && f.y === 15 && f.z === 0) return { name: roof, type: 1, boundingBox: 'block', position: f, digTime: () => (tool ? 400 : 8000), diggable: true };
      if (bd.isWater(f)) return { name: 'water', type: 8, boundingBox: 'empty', position: f };
      return { name: 'air', type: 0, boundingBox: 'empty', position: f };
    };
    bd.solid = (p) => bd.at(p).boundingBox === 'block';
    bd.toolFor = () => (tool ? { name: tool, type: 1 } : null);
    bd.airRoute = () => [new Vec3(1, 13, 0), new Vec3(2, 13, 0), new Vec3(3, 13, 0), new Vec3(3, 14, 0), new Vec3(3, 15, 0)];
    bd.swimRoute = async () => { swam++; return false; };
    bd.oxygenLevel = oxygen;
    await bd.reflex();
    return { dug, swam };
  };
  const dirt = await run({ roof: 'dirt', tool: null, oxygen: 1 });
  assert(dirt.dug >= 1 && dirt.swam === 0, `air 1 under dirt must dig the roof before a 5-cell swim (dug=${dirt.dug} swam=${dirt.swam})`);
  const stone = await run({ roof: 'diorite', tool: 'diamond_pickaxe', oxygen: -1 });
  assert(stone.dug >= 1 && stone.swam === 0, `air -1 under diorite with a diamond pickaxe must dig before swimming (dug=${stone.dug} swam=${stone.swam})`);
  console.log('testDrowningRoofDig: PASS');
}
async function testFightDrownedOnLand() {
  const Body = loadBodyClass();
  const pos = new Vec3(0.5, 64, 0.5), drowned = { id: 7, name: 'drowned', type: 'mob', position: new Vec3(3, 64, 0), isValid: true };
  const bot = { health: 12, food: 18, oxygenLevel: 20, entity: { position: pos, isInWater: true, onGround: false, yaw: 0, effects: [] }, game: { dimension: 'overworld' }, inventory: { items: () => [{ name: 'wooden_sword', count: 1 }], slots: [] }, registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} }, entities: { 7: drowned }, pathfinder: { setGoal() {}, stop() {} }, clearControlStates() {}, stopDigging() {}, blockAt: (p) => ({ name: p.y <= 64 ? 'water' : 'air', boundingBox: 'empty', position: p.floored() }) };
  const bd = new Body(bot, () => {}, {});
  let escaped = false;
  bd.outOfWater = async () => { escaped = true; bot.entity.isInWater = false; };
  await bd.reflex();
  assert(escaped, 'drowned in water should trigger escape to land before a fight');
  assert(!bot.entity.isInWater, 'the reflex should finish the water escape before it returns');
  console.log('testFightDrownedOnLand: PASS');
}
async function testBlazeQuitRequiresDistance() {
  const src = fs.readFileSync(path.join(REPO, 'worlds/minecraft/skills.js'), 'utf8');
  const quit = src.match(/async function quitRoom\(sp\) \{([\s\S]*?)\n  \}/)?.[1] || '';
  assert(/if \(!ok \|\| flat\(body\.cell\(\)\) < 17\) throw new Error/.test(quit), 'failed blaze retreat must stop portal travel until it reaches 17 blocks from the spawner');
  console.log('testBlazeQuitRequiresDistance: PASS');
}
async function testWalkOverlandCliff() {
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  const pos = new Vec3(0.5, 78, 0.5);
  const ctrl = { forward: false, sprint: false, jump: false, back: false, left: false, right: false, sneak: false };
  const cliffX = 14;
  const solidAt = (p) => { const f = p.floored(); return f.y === 77 && f.x < cliffX && Math.abs(f.z) <= 2; };
  const step = () => {
    if (!ctrl.forward) return;
    pos.x += ctrl.sprint ? 0.35 : 0.55; /* one stride after the keys go down; look() itself no longer carries the body */
    if (pos.x >= cliffX) pos.y = 55;
  };
  const bot = {
    username: 'TestBot', health: 20, food: 20, oxygenLevel: 20,
    entity: { position: pos, yaw: 0, onGround: true, isInWater: false, isCollidedHorizontally: false, effects: [] },
    registry: { itemsByName: {}, foodsByName: {}, blocksByName: {} },
    inventory: { items: () => [], slots: [] },
    pathfinder: { setGoal() {}, stop() {}, isMoving: () => false },
    entities: {},
    blockAt: (p) => ({ name: solidAt(p) ? 'cobblestone' : 'air', boundingBox: solidAt(p) ? 'block' : 'empty', position: p.floored() }),
    look: async () => {},
    _step: step,
    lookAt: async () => {},
    setControlState: (k, v) => { ctrl[k] = !!v; if (k === 'forward' && v) step(); },
    getControlState: (k) => !!ctrl[k],
    clearControlStates: () => { for (const k of Object.keys(ctrl)) ctrl[k] = false; },
  };
  const body = {
    bot, dim: 'overworld', ended: false, fighting: false,
    get pos() { return pos; },
    check() { if (pos.y < 70) throw new Error(`fell off the overland lip to y ${pos.y}`); },
    gate: async () => {}, wait: async () => {},
    solid: (p) => solidAt(p),
    isWater: (p) => p.floored().y <= 55 && p.floored().x >= cliffX,
    isLava: () => false, lavaNear: () => false, wetNear: () => false,
    at: (p) => bot.blockAt(p),
    topY: (x) => (x < cliffX ? 77 : 54),
    roof: () => null, underground: () => false,
    spawnGround: () => ({ x: 400, y: 78, z: 400 }),
    goto: async () => { throw new Error('no hop'); },
    count: () => 0, items: () => [], foodCount: () => 16, hostiles: () => [],
  };
  const logs = [];
  const sk = makeSkills(body, (m) => logs.push(m), { places: {} }, () => {});
  let fell = false;
  try { await sk.walkOverland(20, 0.5, 1, 1800); } catch (e) { if (/fell off/.test(e.message) || pos.y < 70) fell = true; }
  assert(!fell && pos.y >= 77, `overland walk must not sprint off a lip ahead (ended at ${pos}, logs=${logs.slice(-4).join(' | ')})`);
  assert(pos.x > 2, `must keep walking toward the goal, x=${pos.x}`);
  assert(pos.x < cliffX, `must stop before the drop, x=${pos.x}`);
  console.log('testWalkOverlandCliff: PASS');
}
async function testSurvivalJobs() {
  const Body = loadBodyClass();
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  { /* bunker refuses while a creeper is within 9 */
    const bot = { health: 16, food: 20, entity: { position: new Vec3(0.5, 70, 0.5), onGround: true }, inventory: { items: () => [{ name: 'cobblestone', count: 64 }] }, pathfinder: { setGoal() {} }, clearControlStates() {} };
    const body = new Body(bot, () => {}, {});
    body.hostiles = () => [{ name: 'creeper', position: new Vec3(6, 70, 0) }];
    body.sealed = () => false; body.isWater = () => false; body.wetNear = () => false;
    const ok = await body.bunker();
    assert.strictEqual(ok, false, 'bunker must refuse with a creeper within 9');
  }
  { /* nightHold quiets the watchdog under botName for more than 30 s */
    const pos = new Vec3(0.5, 70, 0.5);
    const bot = { username: 'OtherName', health: 20, food: 20, entity: { position: pos, onGround: true }, tod: () => 18000, registry: { blocksByName: {}, itemsByName: {}, foodsByName: {} } };
    const body = {
      bot, dim: 'overworld', ended: false, fighting: false,
      get pos() { return pos; },
      check() {}, wait: async (ms) => { await new Promise((r) => setTimeout(r, Math.min(20, ms || 20))); }, eatInCover: async () => false,
      isDay: () => false, isWater: () => false, sealed: () => true, bunker: async () => true,
      items: () => [], count: () => 0,
    };
    const sk = makeSkills(body, () => {}, { places: {} }, () => {}, { botName: 'SirDies_A_Lot' });
    const p = sk.nightHold();
    await new Promise((r) => setTimeout(r, 80));
    const q = (global.watchdogQuiet || {}).SirDies_A_Lot || 0;
    body.isDay = () => true;
    await Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
    assert(q > Date.now() + 20000, `nightHold must quiet watchdogQuiet[botName] (got ${q - Date.now()} ms left)`);
  }
  { /* freshPicks must not craft stone picks when farm chests already hold 24 */
    let crafted = 0;
    const bot = { username: 'T', health: 20, food: 20, entity: { position: new Vec3(0, 70, 0) }, inventory: { items: () => [{ name: 'stone_pickaxe', count: 1, durabilityUsed: 100, maxDurability: 131 }], slots: [] }, registry: { itemsByName: {}, items: { 1: { maxDurability: 131 } }, blocksByName: {}, foodsByName: {} } };
    const body = {
      bot, dim: 'overworld',
      count: (n) => (n === 'stick' || n === 'planks' || n === 'cobblestone' || n === 'crafting_table' ? 8 : n === 'stone_pickaxe' ? 1 : 0),
      items: () => bot.inventory.items(),
      blocks: () => [],
    };
    const mem = { farmChests: [{ items: { stone_pickaxe: 24 } }] };
    const logs = [];
    const sk = makeSkills(body, (m) => logs.push(String(m)), mem, () => {}, { swarm: { shared: mem }, botName: 'T' });
    await sk.freshPicks(600);
    assert(logs.some((l) => /farm chests already hold 24 stone pickaxes/.test(l)), 'freshPicks must refuse extra stone picks when chests hold 24: ' + logs.join(' | '));
  }
  console.log('testSurvivalJobs: PASS');
}
async function testEyeGraves() {
  const makeSkills = require(path.join(REPO, 'worlds/minecraft/skills.js'));
  const pos = new Vec3(0.5, 70, 0.5), eyes = [], chest = new Vec3(0, 70, 0);
  const bot = { username: 'TestBot', health: 20, food: 20, entity: { position: pos }, registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} }, openContainer: async () => ({ containerItems: () => eyes.slice(), withdraw: async (_type, _meta, n) => { eyes.splice(0, 1); inv.push({ name: 'ender_eye', count: n }); }, close() {} }) };
  const inv = [];
  const body = { bot, dim: 'overworld', get pos() { return pos; }, count: (n) => n === 'ender_eye' ? inv.reduce((a, i) => a + i.count, 0) : 0, items: () => inv, blocks: (ns) => ns.includes('chest') && present ? [chest] : [], at: () => ({ name: 'chest', boundingBox: 'block' }), solid: () => false, underground: () => false, check() {} };
  let present = true, saves = 0;
  const old = { x: 0, y: 70, z: 0, dim: 'overworld', eyes: 2, life: 9 }, newest = { x: 0, y: 70, z: 0, dim: 'overworld', eyes: 1, life: 10 };
  const mem = { rodGraves: [old, newest] };
  eyes.push({ name: 'ender_eye', type: 1, count: 1 });
  const sk = makeSkills(body, () => {}, mem, () => saves++);
  const got = await sk.eyeGraves();
  assert.strictEqual(got, '1 eyes recovered; grave done');
  assert.strictEqual(newest.done, true, 'newest eye grave should be marked done once its chest is empty');
  assert.strictEqual(old.done, undefined, 'older grave should wait until the newest one is handled');
  assert.strictEqual(newest.tries, 1);
  assert.strictEqual(inv[0].count, 1);
  present = false;
  const gone = { x: 0, y: 70, z: 0, dim: 'overworld', eyes: 3, life: 11 };
  mem.rodGraves.push(gone);
  await sk.eyeGraves();
  assert.strictEqual(gone.done, true, 'a reached grave with no chest should be marked done');
  assert(saves >= 3, 'grave attempt and completion should persist');
  console.log('testEyeGraves: PASS');
}
async function testChatToggle() {
  const { EventEmitter } = require('events');
  delete require.cache[require.resolve(path.join(REPO, 'agent/swarm.js'))];
  const { createSwarm } = require(path.join(REPO, 'agent/swarm.js'));
  const bodyModPath = require.resolve(path.join(REPO, 'worlds/minecraft/body.js'));
  const idxModPath = require.resolve(path.join(REPO, 'worlds/minecraft/index.js'));
  const origBodyCache = require.cache[bodyModPath];
  const origIdxCache = require.cache[idxModPath];
  const origBody = require(bodyModPath);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qwenv-chat-'));
  const bots = {};
  const chats = [];
  const makeStubWorld = async (swarm, botName, botIndex) => {
    const botDir = path.join(tmpRoot, botName);
    fs.mkdirSync(botDir, { recursive: true });
    const bot = new EventEmitter();
    Object.assign(bot, {
      username: botName, health: 20, food: 20,
      entity: { position: new Vec3(0, 70, 0), yaw: 0, onGround: true, effects: [] },
      game: { dimension: 'overworld' },
      inventory: { items: () => [], slots: [], emptySlotCount: () => 36 },
      registry: { itemsByName: {}, blocksByName: {}, foodsByName: {} },
      entities: {}, pathfinder: { setGoal() {}, stop() {}, isMoving: () => false },
      clearControlStates() {},
      chat: (msg) => chats.push({ botName, msg }),
    });
    const stubBody = {
      bot, dim: 'overworld', ended: false, deaths: 0, cancelled: null,
      get pos() { return bot.entity.position; },
      begin() {}, check() {}, gate: async () => {},
      outOfWater: async () => {}, isDay: () => true,
      weapon: () => null, best: () => null, items: () => [], armor: () => [],
      count: () => 0, find: () => null, foodCount: () => 0,
      hostiles: () => [], roof: () => null, sealed: () => false,
      blocks: () => [], at: () => ({ name: 'air', boundingBox: 'empty' }),
      solid: () => false, isAir: () => true, isWater: () => false, isLava: () => false,
      recordEvent() {}, spawnGround: () => ({ x: 0, y: 70, z: 0, dim: 'overworld' }),
    };
    bots[botName] = { bot, stubBody };
    require.cache[bodyModPath] = { id: bodyModPath, filename: bodyModPath, loaded: true, exports: { ...origBody, connect: async () => stubBody } };
    delete require.cache[idxModPath];
    const makeWorld = require(idxModPath);
    const w = makeWorld({ dir: botDir, log: () => {}, botName, botIndex, botCount: 2, swarm, role: botIndex === 0 ? 'runner' : 'farmer' });
    await w.ready();
    return w;
  };
  try {
    const swarm = createSwarm({ rootDir: tmpRoot, names: ['QwenVoyager', 'QwenVoyager2'], roles: { QwenVoyager2: 'farmer' }, log: () => {} });
    const w1 = await makeStubWorld(swarm, 'QwenVoyager', 0);
    const w2 = await makeStubWorld(swarm, 'QwenVoyager2', 1);
    const handled = [];
    w1.setChatHandler((who, text) => handled.push({ bot: 'QwenVoyager', who, text }));
    w2.setChatHandler((who, text) => handled.push({ bot: 'QwenVoyager2', who, text }));

    assert.strictEqual(w1.chatRepliesOn(), true, 'default chatReplies must be ON');
    assert.strictEqual(w2.chatRepliesOn(), true, 'default chatReplies must be ON for farmer');

    // Broadcast !chat off to both bots: flips both OFF, sends exactly ONE confirmation, persists to swarm.json
    bots.QwenVoyager.bot.emit('chat', 'Owner', '!chat off');
    bots.QwenVoyager2.bot.emit('chat', 'Owner', '!chat off');
    assert.strictEqual(w1.chatRepliesOn(), false);
    assert.strictEqual(w2.chatRepliesOn(), false);
    assert.strictEqual(chats.length, 1, 'only one bot should confirm !chat off: ' + JSON.stringify(chats));
    assert(/OFF/.test(chats[0].msg), 'confirmation must say OFF: ' + chats[0].msg);

    const reloaded = createSwarm({ rootDir: tmpRoot, names: ['QwenVoyager', 'QwenVoyager2'], log: () => {} });
    assert.strictEqual(reloaded.isChatRepliesEnabled(), false, 'chatReplies: false must persist in swarm.json');

    // While OFF: normal chat, mention, directive, and whisper produce 0 replies, no wantsModel, no cancel
    chats.length = 0;
    bots.QwenVoyager.bot.emit('chat', 'Owner', 'hi');
    bots.QwenVoyager.bot.emit('chat', 'Owner', 'QwenVoyager status?');
    bots.QwenVoyager.bot.emit('chat', 'Owner', 'QwenVoyager stop and come here');
    bots.QwenVoyager.bot.emit('whisper', 'Owner', 'hey');
    assert.strictEqual(handled.length, 0, 'muted bots must ignore chat/mention/directive/whisper');
    assert.strictEqual(w1.wantsModel(), false, 'muted directive must not queue heard/wantsModel');
    assert.strictEqual(bots.QwenVoyager.stubBody.cancelled, null, 'muted directive must not cancel current step');
    assert.strictEqual(w1.say('should not send', { reply: true }), false, 'reply say() must return false when muted');
    assert.strictEqual(chats.length, 0);

    // Non-reply progress update still sends while muted and does NOT set recentReply
    assert.strictEqual(w2.say('Farm 102/240', { force: true }), true, 'non-reply progress say() should still work while muted');
    assert.strictEqual(swarm.recentReply(90000), null, 'non-reply say() must not set recentReply');

    // !chat status reports OFF without enabling
    chats.length = 0;
    bots.QwenVoyager.bot.emit('chat', 'Owner', '!chat status');
    assert.strictEqual(w1.chatRepliesOn(), false);
    assert.strictEqual(chats.length, 1);
    assert(/OFF/.test(chats[0].msg));

    // !chat on re-enables; unrelated 'haha' after non-reply Farm update must NOT trigger QwenVoyager2 reply
    chats.length = 0;
    bots.QwenVoyager2.bot.emit('chat', 'Owner', '!chat on');
    assert.strictEqual(w1.chatRepliesOn(), true);
    assert.strictEqual(chats.length, 1);
    assert(/ON/.test(chats[0].msg));
    w2.say('Farm 102/240', { force: true });
    bots.QwenVoyager2.bot.emit('chat', 'Stranger', 'haha');
    assert.strictEqual(handled.length, 0, 'non-reply progress update must not trigger recentFollowup reply to haha');

    // Mentioned question DOES reply once ON
    bots.QwenVoyager.bot.emit('chat', 'Owner', 'QwenVoyager status?');
    assert.strictEqual(handled.length, 1, 'mentioned question must reach chatHandler when ON');
    assert.strictEqual(handled[0].bot, 'QwenVoyager');

    // !chat toggle, !chat, !mute, !unmute all flip cleanly (note 1500ms dedupe uses distinct text)
    bots.QwenVoyager.bot.emit('chat', 'Owner', '!chat toggle');
    assert.strictEqual(w1.chatRepliesOn(), false);
    bots.QwenVoyager.bot.emit('chat', 'Owner', '!chat');
    assert.strictEqual(w1.chatRepliesOn(), true);
    bots.QwenVoyager.bot.emit('chat', 'Owner', '!mute');
    assert.strictEqual(w1.chatRepliesOn(), false);
    bots.QwenVoyager.bot.emit('chat', 'Owner', '!unmute');
    assert.strictEqual(w1.chatRepliesOn(), true);
  } finally {
    for (const { stubBody } of Object.values(bots)) stubBody.ended = true;
    require.cache[bodyModPath] = origBodyCache;
    require.cache[idxModPath] = origIdxCache;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log('testChatToggle: PASS');
}

(async () => {
  await testBodyOutOfWater();
  await testBodyAirResyncBlaze();
  await testSkills();
  await testIndex();
  await testSwarmFarmerRole();
  await testPlayerReputationReflex();
  await testFarmerModule();
  await testFarmerRouting();
  await testHomesteadFortificationAndStocking();
  await testFoodSpamAndBuckets();
  await testUseRefugeRetry();
  await testGetDownCaveLip();
  await testForceUnstick();
  await testWellAndFarmerV3();
  await testNoIdleAndNoScaffoldLoop();
  await testZeroSpinAndTreesPerf();
  await testHitboxAndWheatPickup();
  await testWaterShoreUnstickAndBoots();
  await testFullInventoryPickupAndChestRecovery();
  await testFarmerBootstrapAndHills();
  await testThroughWallAndDropRecovery();
  await testWaterRelocation();
  await testUncommittedAuditFixes();
  await testWaterloggedSpreadAndUnstick();
  await testChatToggle();
  await testAirRoute();
  await testLavaEscapeAndPearlGraves();
  await testWalkOverlandCliff();
  await require('./survive_jobs_test.js')(); /* farm drowning under a roof, overland keys held through look() */
  await testSurvivalJobs();
  await testDrowningRoofDig();
  await testFightDrownedOnLand();
  await testBlazeQuitRequiresDistance();
  await testEyeGraves();
  await require('./storage_test.js')();
  fs.rmSync(TEST_TEL_TMP, { recursive: true, force: true });
  { /* aim.js was once overwritten by another file of that name: every check passed and no bot could join */
    const src = fs.readFileSync(path.join(REPO, 'worlds/minecraft/body.js'), 'utf8'), names = [...new Set([...src.matchAll(/require\('(\.\/[\w-]+)'\)\.install\(/g)].map((m) => m[1]))];
    assert(names.length, 'no installed modules found in body.js'); for (const n of names) assert.strictEqual(typeof require(path.join(REPO, 'worlds/minecraft', n)).install, 'function', `${n} has no install()`);
    console.log(`installed modules OK (${names.join(', ')})`);
  }
  console.log('ALL UNIT CHECKS PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
