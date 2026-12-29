'use strict';
// Where the eyes of ender point: every throw is a line from the thrower (x, z) along (dx, dz); two lines cross at the stronghold.
// `throws`: [{ x, z, dx, dz, flat }], oldest first. Returns { x, z, n, err } or null while the lines are too alike to tell.
// err: how far off the crossing may be, for lines wrong by about `slip` radians each.
function strongholdFrom(throws, slip = 0.006) {
  const last = throws[throws.length - 1]; if (!last) return null;
  if (last.flat) return { x: Math.round(last.x), z: Math.round(last.z), n: throws.length, err: 12 };
  const lines = throws.filter((t) => !t.flat); let best = null;
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i], b = lines[j], det = a.dx * b.dz - a.dz * b.dx; if (Math.abs(det) < 0.01) continue;
    const t = ((b.x - a.x) * b.dz - (b.z - a.z) * b.dx) / det, u = ((b.x - a.x) * a.dz - (b.z - a.z) * a.dx) / det;
    if (t < 0 || u < 0) continue; // they cross behind the thrower
    const err = Math.max(t, u) * slip / Math.abs(det);
    if (!best || err < best.err) best = { x: Math.round(a.x + a.dx * t), z: Math.round(a.z + a.dz * t), n: throws.length, err: Math.round(err) };
  }
  return best;
}
module.exports = { strongholdFrom };
