// findBlocks for a list of block ids, reading the packed palette data straight from the chunk sections.
// mineflayer's own builds a whole Block (biome, two light reads, block entity) for every cell of every section it opens:
// 3-30 s for a 112-block chest search, with all four bots frozen meanwhile (two drownings on 25 Dec).
// Same results in the same order: nearest first, whole octahedron layers until `count` is reached.
const { OctahedronIterator } = require('prismarine-world').iterators, { Vec3 } = require('vec3');
const statesOf = new WeakMap(); // registry -> Map(ids key -> Uint8Array by state id)
function stateTable(registry, ids) {
  let byKey = statesOf.get(registry); if (!byKey) statesOf.set(registry, byKey = new Map());
  const key = ids.join(',');
  let t = byKey.get(key);
  if (!t) {
    let max = 0; for (const id of ids) max = Math.max(max, registry.blocks[id].maxStateId);
    t = new Uint8Array(max + 1);
    for (const id of ids) t.fill(1, registry.blocks[id].minStateId, registry.blocks[id].maxStateId + 1);
    if (byKey.size > 300) byKey.clear();
    byKey.set(key, t);
  }
  return t;
}
function findIds(bot, ids, { maxDistance = 16, count = 1, point } = {}) {
  if (typeof bot.world?.getColumn !== 'function') return bot.findBlocks({ matching: ids, maxDistance, count, ...(point ? { point } : {}) }); // no chunk columns (offline checks)
  ids = ids.filter((id) => bot.registry.blocks[id]);
  if (!ids.length) return [];
  const want = stateTable(bot.registry, ids), p = (point || bot.entity.position).floored(), max2 = maxDistance * maxDistance;
  const minY = bot.game.minY, total = bot.game.height >> 4;
  const start = new Vec3(Math.floor(p.x / 16), Math.floor(p.y / 16), Math.floor(p.z / 16));
  const it = new OctahedronIterator(start, Math.ceil((maxDistance + 8) / 16)), seen = new Set(), columns = new Map();
  const found = [];
  const gap = (lo, v) => (v < lo ? lo - v : v > lo + 15 ? v - lo - 15 : 0);
  let startedLayer = 0;
  for (let next = start; next; next = it.next()) {
    const sy = next.y + Math.abs(minY >> 4), ck = `${next.x},${next.z}`, sk = `${ck},${next.y}`;
    if (sy >= 0 && sy < total && !seen.has(sk)) {
      seen.add(sk);
      let column = columns.get(ck); if (column === undefined) columns.set(ck, column = bot.world.getColumn(next.x, next.z) || null);
      const section = column?.sections[sy], x0 = next.x * 16, y0 = sy * 16 + minY, z0 = next.z * 16;
      const gx = gap(x0, p.x), gy = gap(y0, p.y), gz = gap(z0, p.z);
      if (section && gx * gx + gy * gy + gz * gz <= max2) {
        const data = section.data, palette = data.palette;
        let hit = null; // indirect palette: which entries match; none means the whole section is skipped
        if (palette) { hit = new Uint8Array(palette.length); let any = false; for (let i = 0; i < palette.length; i++) if (want[palette[i]] === 1) { hit[i] = 1; any = true; } if (!any) hit = undefined; }
        if (hit !== undefined) {
          const raw = hit ? data.data : data, table = hit || want;
          for (let x = 0; x < 16; x++) {
            const dx = x0 + x - p.x, dx2 = dx * dx; if (dx2 > max2) continue;
            for (let y = 0; y < 16; y++) {
              const dy = y0 + y - p.y, d2 = dx2 + dy * dy; if (d2 > max2) continue;
              for (let z = 0; z < 16; z++) {
                if (table[raw.get((y << 8) | (z << 4) | x)] !== 1) continue;
                const dz = z0 + z - p.z, d = d2 + dz * dz;
                if (d <= max2) found.push({ d, x: x0 + x, y: y0 + y, z: z0 + z });
              }
            }
          }
        }
      }
    }
    if (startedLayer !== it.apothem && found.length >= count) break;
    startedLayer = it.apothem;
  }
  found.sort((a, b) => a.d - b.d);
  const n = Math.min(count, found.length), out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = new Vec3(found[i].x, found[i].y, found[i].z);
  return out;
}
module.exports = { findIds };
