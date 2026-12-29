// The bow aim, offline: towers as the End builds them (radius 2 to 5, 76 to 103 high, crystal on top), shots with the game's
// spread. node tests/aim_test.js
const { solve, findSpot, fly } = require('../worlds/minecraft/arrowaim'), assert = require('assert');
const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })(), tri = () => 0.0172275 * (rnd() - rnd());
const G = 62; let n = 0, hit = 0, old = 0;
// a shot in three dimensions, spread and all: true when it enters the crystal's box before a block
function shot(solid, from, target, yaw, pitch) {
  let v = [-Math.sin(yaw) * Math.cos(pitch) + tri(), Math.sin(pitch) + tri(), -Math.cos(yaw) * Math.cos(pitch) + tri()].map((c) => c * 3), p = [from.x, from.y, from.z];
  for (let t = 0; t < 200; t++) { for (let k = 1; k <= 12; k++) { const q = p.map((c, i) => c + v[i] * k / 12); if (Math.abs(q[0] - target.x) <= 1.3 && Math.abs(q[2] - target.z) <= 1.3 && q[1] >= target.y - 0.3 && q[1] <= target.y + 2.3) return true; if (solid(...q.map(Math.floor))) return false; } p = p.map((c, i) => c + v[i]); v = [v[0] * 0.99, v[1] * 0.99 - 0.05, v[2] * 0.99]; if (p[1] < 40) return false; }
  return false;
}
const oldPitch = (dist, dy) => { let best = 0, err = 1e9; for (let a = -0.9; a < 1.3; a += 0.01) { let x = 0, y = 0, vx = Math.cos(a) * 3, vy = Math.sin(a) * 3; for (let t = 0; t < 90 && x < dist; t++) { x += vx; y += vy; vx *= 0.99; vy = vy * 0.99 - 0.05; } const e = Math.abs(y - dy) + (x < dist ? 50 : 0); if (e < err) { err = e; best = a; } } return best; };
(async () => {
  let slow = 0;
  for (let i = 0; i < 10; i++) {
    const ang = 2 * (-Math.PI + Math.PI / 10 * i), cx = Math.floor(42 * Math.cos(ang)), cz = Math.floor(42 * Math.sin(ang)), rad = 2 + Math.floor(i / 3), top = 76 + i * 3;
    const solid = (x, y, z) => (y < G && Math.hypot(x, z) < 60) || (y <= top && (x - cx) ** 2 + (z - cz) ** 2 <= rad * rad + 1) || (x === cx && z === cz && y === top + 1);
    const target = { x: cx + 0.5, y: top + 1, z: cz + 0.5 }, ground = (x, z) => (Math.hypot(x, z) < 58 && !solid(x, G, z) ? G : null), at = { x: 0.5, y: G, z: 0.5 };
    const t0 = Date.now(), s = await findSpot(solid, ground, at, target); slow = Math.max(slow, Date.now() - t0); assert(s, `no spot for tower ${i}`);
    const from = { x: s.x + 0.5, y: s.y + 1.52, z: s.z + 0.5 }, a = solve(solid, from, target); let h = 0, o = 0;
    for (let k = 0; k < 200; k++) { if (shot(solid, from, target, a.yaw, a.pitch)) h++; const f0 = { x: 0.5 + cx * 0.33, y: G + 1.52, z: 0.5 + cz * 0.33 }; if (shot(solid, f0, target, Math.atan2(-(target.x - f0.x), -(target.z - f0.z)), oldPitch(Math.hypot(target.x - f0.x, target.z - f0.z), target.y + 1 - f0.y))) o++; }
    n += 200; hit += h; old += o; console.log(`tower ${i} (radius ${rad}, top ${top}): from ${s.x},${s.z}, ${Math.round(a.dist)} off, ${a.lob ? 'lob' : 'flat'} ${a.pitch.toFixed(2)}, foreseen ${Math.round(a.p * 100)}%, hit ${h / 2}%; old aim from 28 off ${o / 2}%`);
  }
  console.log(`hits ${Math.round(hit / n * 100)}% (old aim ${Math.round(old / n * 100)}%), slowest search ${slow} ms`); assert(hit / n > 0.6, 'too few hits'); console.log('AIM OK');
})().catch((e) => { console.log('FAIL', e.message); process.exit(1); });
