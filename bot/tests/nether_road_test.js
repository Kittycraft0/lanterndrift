// The way round a fortress (pearls.js road): a wall of fortress chunks between the forest and the portal must not be entered.
const assert = require('assert'), { Vec3 } = require('vec3');
const mem = { nether: { warped: {}, seen: {}, forts: {} } }; for (let x = -22; x <= -16; x++) for (let z = 1; z <= 7; z++) mem.nether.forts[`${x},${z}`] = 1;
const body = { bot: { entities: {} }, dim: 'the_nether', pos: new Vec3(0, 62, 0) };
const { road } = require('../worlds/minecraft/pearls')({ body, log: () => {}, mem, save: () => {} });
const F = mem.nether.forts, inFort = (p) => !!F[`${p.x >> 4},${p.z >> 4}`];
for (const [from, to] of [[new Vec3(-450, 62, 78), [-30, 44]], [new Vec3(-30, 62, 44), [-440, 88]]]) {
  let p = from, legs = 0, through = 0, far = 0; // walked as tunnelTo digs: the longer side first, then the other
  const walk = (x, z) => { const q = Math.abs(x - p.x) >= Math.abs(z - p.z) ? [x, p.z] : [p.x, z]; for (const [a, b] of [q, [x, z]]) { while (p.x !== a || p.z !== b) { p = p.offset(Math.sign(a - p.x), 0, Math.sign(b - p.z)); far++; if (inFort(p)) through++; } } };
  for (; legs < 40; legs++) { const w = road(p, to[0], to[1]); if (!w) break; walk(w.x, w.z); }
  walk(to[0], to[1]);
  console.log(`${from} -> ${to}: ${legs} bends, ${Math.round(far)} blocks, ${through} of them in the fortress`); assert(legs > 0 && legs < 40); assert.strictEqual(through, 0);
}
assert.strictEqual(road(new Vec3(0, 62, 300), -400, 300), null, 'nothing in the way: straight on'); console.log('NETHER ROAD: PASS'); process.exit(0);
