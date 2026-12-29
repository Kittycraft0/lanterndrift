const path = require('path');
const assert = require('assert');
const { Vec3 } = require('vec3');

const REPO = path.join(__dirname, '..');
const storage = require(path.join(REPO, 'worlds/minecraft/storage.js'));

function chests(rows) {
  return rows.map((r, i) => ({ x: i, y: 71, z: 0, dim: 'overworld', kind: r.kind || 'goods', items: r.items || {}, free: r.free ?? 10 }));
}

async function run() {
  const list = chests([
    { items: { stone_sword: 8, stone_pickaxe: 30, wooden_sword: 4, bread: 12, oak_log: 20, gravel: 40 } },
    { kind: 'kit', items: { diamond_sword: 1, stone_sword: 5, oak_sapling: 3, oak_log: 2 }, free: 9 },
  ]);

  assert.strictEqual(storage.capOf('stone_pickaxe'), 24);
  assert.strictEqual(storage.capOf('stone_sword'), 6);
  assert.strictEqual(storage.capOf('stone_hoe'), 4);
  assert.strictEqual(storage.capOf('wooden_axe'), 0);
  assert.strictEqual(storage.stockOf(list, 'stone_sword'), 8, 'kit shelf swords do not count toward the goods cap');
  assert.strictEqual(storage.mayStore(list, 'stone_sword', 'goods'), false);
  assert.strictEqual(storage.mayStore(list, 'stone_pickaxe', 'goods'), false);
  assert.strictEqual(storage.mayStore(list, 'wooden_hoe', 'goods'), false);
  assert.strictEqual(storage.mayStore(list, 'bread', 'goods'), true);
  assert.strictEqual(storage.mayStore(list, 'oak_log', 'kit'), false);
  assert.strictEqual(storage.mayStore(list, 'stone_sword', 'kit'), false);
  assert.strictEqual(storage.mayStore(list, 'diamond_sword', 'kit'), true);
  assert.strictEqual(storage.mayStore(list, 'golden_boots', 'kit'), true);
  assert.strictEqual(storage.mayStore(list, 'flint_and_steel', 'kit'), true);
  assert.strictEqual(storage.maySalvage(list, 'wooden_pickaxe'), false);
  assert.strictEqual(storage.maySalvage(list, 'stone_sword'), false);
  assert.strictEqual(storage.maySalvage(list, 'iron_pickaxe'), true);
  assert.strictEqual(storage.isProtected('diamond_sword', list), true);
  assert.strictEqual(storage.isProtected('oak_log', list), true);
  assert.strictEqual(storage.isProtected('wheat_seeds', list), true);
  assert.strictEqual(storage.isProtected('ender_eye', list), true);
  assert.strictEqual(storage.isProtected('gravel', list), true);
  assert.strictEqual(storage.isProtected('wooden_sword', list), false);
  assert.strictEqual(storage.overflowOf(list, 'stone_sword'), 2);
  assert.strictEqual(storage.overflowOf(list, 'wooden_sword'), 4);

  const empty = chests([{ items: { stone_sword: 0 } }]);
  assert.strictEqual(storage.maySalvage(empty, 'stone_sword'), true);
  assert.strictEqual(storage.mayStore(empty, 'stone_sword', 'goods'), true);

  const worn = storage.keepWornTool([
    { name: 'stone_pickaxe', durabilityUsed: 10, maxDurability: 132 },
    { name: 'stone_pickaxe', durabilityUsed: 90, maxDurability: 132 },
    { name: 'iron_pickaxe', durabilityUsed: 1, maxDurability: 251 },
  ], /_pickaxe$/);
  assert.strictEqual(worn.name, 'iron_pickaxe', 'higher tier stays in hand');
  const wornStone = storage.keepWornTool([
    { name: 'stone_pickaxe', durabilityUsed: 10, maxDurability: 132 },
    { name: 'stone_pickaxe', durabilityUsed: 90, maxDurability: 132 },
  ], /_pickaxe$/);
  assert.strictEqual(wornStone.durabilityUsed, 90, 'same tier: the worn one is kept for work');

  const near = { entry: { items: { wheat: 3 }, free: 4 }, name: 'near' };
  const match = { entry: { items: { bread: 20 }, free: 2 }, name: 'match' };
  assert.strictEqual(storage.preferChest([near, match], 'bread').name, 'match', 'like goes with like');

  const pit = storage.pitPos({ x: -70, y: 71, z: 198 });
  assert(Math.hypot(pit.x - (-70), pit.z - 198) > 44, 'pit sits outside pick_drops range');

  // Mock clear: kit junk comes off the shelf, overflow tools leave goods chests, logs stay, dump is at the pit.
  const kitStore = [
    { name: 'diamond_sword', type: 1, count: 1 },
    { name: 'stone_sword', type: 2, count: 5 },
    { name: 'oak_log', type: 3, count: 2 },
    { name: 'oak_sapling', type: 4, count: 3 },
  ];
  const goodsStore = [
    { name: 'stone_sword', type: 2, count: 1 },
    { name: 'stone_sword', type: 2, count: 1 },
    { name: 'stone_sword', type: 2, count: 1 },
    { name: 'stone_sword', type: 2, count: 1 },
    { name: 'stone_sword', type: 2, count: 1 },
    { name: 'stone_sword', type: 2, count: 1 },
    { name: 'stone_sword', type: 2, count: 1 },
    { name: 'oak_log', type: 3, count: 16 },
    { name: 'wooden_pickaxe', type: 5, count: 1 },
  ];
  const inv = [{ name: 'stone_pickaxe', type: 6, count: 1, durabilityUsed: 4, maxDurability: 132 }];
  const tossed = [];
  const walked = [];
  const farmChests = [
    { x: 0, y: 71, z: 0, dim: 'overworld', kind: 'kit', items: { diamond_sword: 1, stone_sword: 5, oak_log: 2, oak_sapling: 3 }, free: 23 },
    { x: 2, y: 71, z: 0, dim: 'overworld', kind: 'goods', items: { stone_sword: 7, oak_log: 16, wooden_pickaxe: 1 }, free: 18 },
  ];
  const stores = { '0,71,0': kitStore, '2,71,0': goodsStore };
  const body = {
    pos: new Vec3(0, 72, 0),
    count: (n) => inv.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0),
    at: (p) => ({ name: 'chest', position: p }),
    blocks: () => [],
    near: async (p) => { walked.push({ x: p.x, y: p.y, z: p.z }); body.pos = new Vec3(p.x, p.y, p.z); },
    toss: async (it) => { tossed.push({ name: it.name, at: body.pos.clone() }); const ix = inv.indexOf(it); if (ix >= 0) inv.splice(ix, 1); },
  };
  const bot = {
    inventory: { items: () => inv.filter((i) => i.count > 0), emptySlotCount: () => 20 },
    openFurnace: async () => { throw new Error('no furnace in mock'); },
  };
  const withClaimedChest = async (pos, fn) => {
    const k = `${pos.x},${pos.y},${pos.z}`, store = stores[k];
    const win = {
      containerItems: () => store.filter((x) => x.count > 0),
      withdraw: async (type, _m, q) => {
        const i = store.find((x) => x.type === type && x.count > 0);
        if (!i) throw new Error('missing');
        const n = Math.min(q, i.count); i.count -= n;
        const held = inv.find((x) => x.type === type && x.name === i.name);
        if (held) held.count += n; else inv.push({ name: i.name, type, count: n });
      },
      deposit: async () => {},
    };
    const r = await fn(win);
    const entry = farmChests.find((e) => e.x === pos.x && e.z === pos.z);
    entry.items = {};
    for (const i of store.filter((x) => x.count > 0)) entry.items[i.name] = (entry.items[i.name] || 0) + i.count;
    entry.free = 27 - store.filter((x) => x.count > 0).length;
    return r;
  };
  const findFarmChests = () => farmChests.map((e) => Object.assign(new Vec3(e.x, e.y, e.z), { entry: e }));
  const ctx = { body, bot, c: new Vec3(0, 71, 0), swarm: { shared: { farmChests } }, mem: { farmChests }, withClaimedChest, findFarmChests, log: () => {} };
  await storage.clearSurplus(ctx, Date.now() + 60000);

  assert(!kitStore.some((i) => i.count > 0 && i.name !== 'diamond_sword'), 'kit shelf keeps only runner gear: ' + JSON.stringify(kitStore));
  assert(kitStore.some((i) => i.name === 'diamond_sword' && i.count === 1), 'diamond sword stays on the shelf');
  assert.strictEqual(goodsStore.filter((i) => i.name === 'stone_sword' && i.count > 0).length, 6, 'six stone swords stay in goods');
  assert(!goodsStore.some((i) => i.name === 'wooden_pickaxe' && i.count > 0), 'wooden tools leave the goods chest');
  assert(goodsStore.some((i) => i.name === 'oak_log' && i.count === 16), 'logs are never thrown out');
  assert(tossed.length > 0, 'surplus tools were dumped');
  assert(tossed.every((t) => Math.hypot(t.at.x - 0, t.at.z - 0) > 44), 'dump is at the pit, not on the estate: ' + JSON.stringify(tossed));
  assert(!tossed.some((t) => /log|sapling|diamond|bread|seed/.test(t.name)), 'protected stacks were not dumped: ' + JSON.stringify(tossed));
  assert(!kitStore.some((i) => i.count > 0 && /log|sapling/.test(i.name)), 'logs and saplings left the kit shelf');
  assert(goodsStore.some((i) => i.name === 'oak_log' && i.count >= 16) || inv.some((i) => i.name === 'oak_log'), 'shelf logs were kept');

  assert.strictEqual(inv.filter((i) => i.name === 'stone_pickaxe').reduce((a, i) => a + i.count, 0), 1, 'the one working pickaxe stays in the pack');
  // The visit's time already used up on the way to the pit: the chests are still opened.
  for (let k = 0; k < 9; k++) goodsStore.push({ name: 'stone_sword', type: goodsStore.find((i) => i.name === 'stone_sword').type, count: 1 });
  farmChests.forEach((e) => { if (e.kind !== 'kit' && e.items?.stone_sword) e.items.stone_sword += 9; });
  await storage.clearSurplus(ctx, Date.now() - 1000);
  assert.strictEqual(goodsStore.filter((i) => i.name === 'stone_sword' && i.count > 0).length, 6, 'the chests are cleared even when the visit ran out of time');
  assert.deepStrictEqual(storage.pick([{ name: 'stone_axe', count: 1 }, { name: 'stone_axe', count: 1 }], {}), [], 'nothing goes that was not named');

  console.log('storage_test: PASS');
}

module.exports = run;
if (require.main === module) run().catch((e) => { console.error(e); process.exit(1); });
