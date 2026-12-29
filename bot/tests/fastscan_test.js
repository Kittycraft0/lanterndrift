// The fast block scan must return exactly what mineflayer's findBlocks returns, on real chunk columns, and be much quicker.
const { EventEmitter } = require('events'), { Vec3 } = require('vec3');
const V = '1.21.4', registry = require('prismarine-registry')(V), Chunk = require('prismarine-chunk')(registry);
const { findIds } = require('../worlds/minecraft/fastscan');
const bot = new EventEmitter(); bot.setMaxListeners(100);
Object.assign(bot, { version: V, registry, _client: new EventEmitter(), game: { minY: -64, height: 384 }, entity: { position: new Vec3(3.4, 70, -5.2) }, supportFeature: (f) => registry.supportFeature(f) });
require('mineflayer/lib/plugins/blocks')(bot, { version: V, hideErrors: true });
{ const World = require('prismarine-world')(registry); bot.world = new World(null, null).sync; }
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const S = (n) => registry.blocksByName[n].defaultState, id = (n) => registry.blocksByName[n].id;
const many = registry.blocksArray.slice(1, 420).map((b) => b.defaultState); // over 256 kinds: a direct (global) palette section
const cols = [];
for (let cx = -6; cx <= 6; cx++) for (let cz = -6; cz <= 6; cz++) {
  if (cx === 4 && cz === 2) continue; // a hole: unloaded column
  const c = new Chunk({ minY: -64, worldHeight: 384 }), p = new Vec3(0, 0, 0);
  for (p.y = -20; p.y < 72; p.y++) for (p.x = 0; p.x < 16; p.x++) for (p.z = 0; p.z < 16; p.z++) c.setBlockStateId(p, p.y > 64 && rnd() < 0.6 ? 0 : S('stone'));
  for (let k = 0; k < 25; k++) c.setBlockStateId(new Vec3(Math.floor(rnd() * 16), Math.floor(rnd() * 92) - 20, Math.floor(rnd() * 16)), S(['chest', 'diamond_ore', 'oak_log'][k % 3]));
  for (let k = 0; k < 120; k++) c.setBlockStateId(new Vec3(Math.floor(rnd() * 16), 65 + Math.floor(rnd() * 5), Math.floor(rnd() * 16)), registry.blocksByName.wheat.minStateId + Math.floor(rnd() * 8));
  if (cx === 1 && cz === 1) for (let i = 0; i < 4096; i++) c.setBlockStateId(new Vec3(i & 15, 48 + (i >> 8), (i >> 4) & 15), many[Math.floor(rnd() * many.length)]);
  bot.world.setColumn(cx, cz, c); cols.push(c);
}
let bad = 0, tOld = 0, tNew = 0;
const cases = [[['chest'], 112, 5000], [['chest', 'barrel', 'trapped_chest'], 96, 1], [['wheat'], 72, 3000], [['wheat'], 28, 240], [['diamond_ore'], 90, 7], [['oak_log', 'chest'], 48, 2], [['stone'], 20, 400], [['stone'], 9, 24], [['air'], 6, 40], [['spawner'], 96, 2], [['gravel', 'granite', 'oak_planks'], 64, 100], [['farmland', 'wheat'], 10, 2]];
for (const at of [new Vec3(3.4, 70, -5.2), new Vec3(-20.9, 12.1, 30.5), new Vec3(70, 90, 40)]) for (const [names, maxDistance, count] of cases) {
  bot.entity.position = at; const ids = names.map(id);
  let t = process.hrtime.bigint(); const a = bot.findBlocks({ matching: ids, maxDistance, count }); tOld += Number(process.hrtime.bigint() - t) / 1e6;
  t = process.hrtime.bigint(); const b = findIds(bot, ids, { maxDistance, count }); tNew += Number(process.hrtime.bigint() - t) / 1e6;
  if (a.map(String).join() !== b.map(String).join()) { bad++; console.log('DIFFERENT', names, maxDistance, count, a.length, b.length, String(a[0]), String(b[0])); }
}
console.log(`${cases.length * 3} searches: ${bad} different; old ${Math.round(tOld)} ms, new ${Math.round(tNew)} ms (${(tOld / tNew).toFixed(0)}x)`);
console.log(bad ? 'FASTSCAN TEST FAILED' : 'FASTSCAN TEST PASSED'); process.exit(bad ? 1 : 0);
