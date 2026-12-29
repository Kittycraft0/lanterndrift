// Bow aim against real blocks. From below, a crystal hides behind the rim of its own tower: 22 arrows broke 3 (arena).
// Every pitch is flown through the world as the client knows it; the answer is the one most likely to hit, flat shot or
// high lob that comes down on the crystal from above, with the bow's own spread taken into account.
const SPREAD = 0.0071; // radians, one standard deviation: the game adds a triangle of +-0.0172 to each axis at full draw
const erf = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x < 0 ? -y : y; };

// from: where the arrow starts (feet + 1.52). target: middle of the crystal's foot, 2 wide and 2 high. solid(x, y, z): whole-number cell.
// One flight: does it enter the target's box before a block stops it, and how long was the way?
function fly(solid, from, ux, uz, dist, target, a, half, high) {
  let r = 0, y = from.y, vr = Math.cos(a) * 3, vy = Math.sin(a) * 3, way = 0; const low = Math.min(from.y, target.y) - 12;
  for (let t = 0; t < 170; t++) {
    const sp = Math.hypot(vr, vy), n = Math.ceil(sp / 0.45);
    for (let k = 1; k <= n; k++) {
      const rr = r + vr * k / n, yy = y + vy * k / n;
      if (Math.abs(rr - dist) <= half && yy >= target.y - 0.1 && yy <= target.y + high + 0.1) return { way: way + sp * k / n, t };
      if (rr > 0.6 && solid(Math.floor(from.x + ux * rr), Math.floor(yy), Math.floor(from.z + uz * rr))) return null;
    }
    r += vr; y += vy; way += sp; vr *= 0.99; vy = vy * 0.99 - 0.05;
    if (r > dist + half + 1 || (vy < 0 && y < low)) return null;
  }
  return null;
}

function solve(solid, from, target, { step = 0.006, half = 1, high = 2 } = {}) {
  const dx = target.x - from.x, dz = target.z - from.z, dist = Math.hypot(dx, dz); if (dist < 1) return null;
  const ux = dx / dist, uz = dz / dist; let best = null, run = null;
  const close = () => {
    if (!run) return; const width = run.to - run.from + step, side = SPREAD * run.way;
    const p = erf(width / 2 / (SPREAD * Math.SQRT2)) * erf((half + 0.3) / (side * Math.SQRT2));
    if (!best || p > best.p + 0.03) best = { p, pitch: (run.from + run.to) / 2, way: run.way, lob: run.from > 0.9, dist }; run = null;
  };
  for (let a = -0.6; a < 1.52; a += step) { const h = fly(solid, from, ux, uz, dist, target, a, half, high); if (h) { if (!run) run = { from: a, to: a, way: h.way }; run.to = a; run.way = Math.max(run.way, h.way); } else close(); }
  close(); if (best) best.yaw = Math.atan2(-dx, -dz);
  return best;
}

// Where to stand: spots on rings round the target, nearest to the bot first; the first good one is taken, else the best seen.
async function findSpot(solid, ground, at, target, { good = 0.8, rings = [14, 19, 25, 31, 38, 45], turns = 16, ok = () => true, pause = () => new Promise((r) => setImmediate(r)), ms = 2500 } = {}) {
  const spots = []; for (const r of rings) for (let k = 0; k < turns; k++) { const a = k * 2 * Math.PI / turns, x = Math.floor(target.x + Math.cos(a) * r), z = Math.floor(target.z + Math.sin(a) * r); spots.push({ x, z, d: Math.hypot(x + 0.5 - at.x, z + 0.5 - at.z) }); }
  spots.sort((a, b) => a.d - b.d); let best = null; const t0 = Date.now();
  for (const s of spots) {
    if (Date.now() - t0 > ms) break;
    const y = ground(s.x, s.z); if (y === null || !ok(s.x, y, s.z)) continue;
    const hit = solve(solid, { x: s.x + 0.5, y: y + 1.52, z: s.z + 0.5 }, target, { step: 0.012 }); await pause();
    if (hit && (!best || hit.p > best.hit.p)) best = { x: s.x, y, z: s.z, hit };
    if (best && best.hit.p >= good) break;
  }
  return best;
}
module.exports = { solve, findSpot, fly, SPREAD };
