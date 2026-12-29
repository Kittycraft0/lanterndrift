// Block lookups for the path search and the body's quick tests, from tables by state id instead of a new Block per look.
// world.getBlock builds a Block (biome, two light reads, block entity) every time; the search does that about 100 times per
// step, so with 5 ms a tick a walk stood still for 9-12 s 'thinking' and was then called stuck (26 Dec).
// Same answers as the originals (tests/fastblock_test.js). Without chunk columns (offline mocks) the originals run.
const { Vec3 } = require('vec3');
const { performance } = require('perf_hooks');

// State id at whole coordinates; -1: column not loaded.
function stateAt(bot, x, y, z) {
  const col = bot.world.getColumn(x >> 4, z >> 4);
  if (!col) return -1;
  const s = col.sections[(y - col.minY) >> 4];
  return s ? s.data.get(((y & 15) << 8) | ((z & 15) << 4) | (x & 15)) : 0;
}
const usable = (bot) => typeof bot?.world?.getColumn === 'function' && !!bot.registry;

const NATURAL = /^(dirt|grass_block|coarse_dirt|farmland|gravel|sand|clay|stone|cobblestone|cobbled_deepslate|deepslate|andesite|diorite|granite|tuff|netherrack|.*_leaves)$/;
const libs = new WeakMap(); // registry -> { Block, blocks: [], kinds: Int16Array }
function lib(registry) {
  let l = libs.get(registry);
  if (!l) libs.set(registry, l = { Block: require('prismarine-block')(registry), blocks: [], kinds: [] });
  return l;
}
function template(registry, state) { const l = lib(registry); return l.blocks[state] || (l.blocks[state] = l.Block.fromStateId(state, 0)); }
// Bits: 1 solid, 2 lava, 4 water (or waterlogged), 8 air.
function kind(registry, state) {
  const l = lib(registry); let k = l.kinds[state];
  if (k === undefined) {
    const b = template(registry, state); k = 0;
    if (b.boundingBox === 'block') k |= 1;
    if (/lava/.test(b.name || '')) k |= 2;
    if (/water|^kelp|seagrass|bubble_column/.test(b.name)) k |= 4; else { try { if (b.getProperties().waterlogged === true) k |= 4; } catch (_) {} }
    if (b.name === 'air' || b.name === 'cave_air') k |= 8;
    l.kinds[state] = k;
  }
  return k;
}
function kindAt(bot, p) { const s = stateAt(bot, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); return s < 0 ? 0 : kind(bot.registry, s); }

// What Movements.getBlock returns: the flags are fixed per state, the position is made only when asked for.
class PathBlock {
  constructor(t, x, y, z) { this.t = t; this.x = x; this.y = y; this.z = z; this._p = null; this.height = y + t.top; } // height is raised by the search when it plans to place a block
  get position() { return this._p || (this._p = new Vec3(this.x, this.y, this.z)); } set position(p) { this._p = p; }
  get _properties() { return this.t.b._properties; } get isWaterlogged() { return this.t.b.isWaterlogged; } get id() { return this.t.b.id; }
  get safe() { return this.t.safe; } get physical() { return this.t.physical; } get liquid() { return this.t.liquid; }
  get replaceable() { return this.t.replaceable; } get climbable() { return this.t.climbable; } get canFall() { return this.t.canFall; } get openable() { return this.t.openable; }
  get type() { return this.t.b.type; } get name() { return this.t.b.name; } get stateId() { return this.t.b.stateId; } get metadata() { return this.t.b.metadata; }
  get boundingBox() { return this.t.b.boundingBox; } get shapes() { return this.t.b.shapes; } get hardness() { return this.t.b.hardness; } get material() { return this.t.b.material; }
  get diggable() { return this.t.b.diggable; } get harvestTools() { return this.t.b.harvestTools; } get displayName() { return this.t.b.displayName; }
  getProperties() { return this.t.b.getProperties(); }
  digTime(...a) { return this.t.b.digTime(...a); }
}
function installPath(bot, mv) {
  if (!usable(bot) || mv.__fast) return false;
  mv.__fast = true;
  const slow = mv.getBlock.bind(mv), table = [];
  const flags = (state) => {
    const b = template(bot.registry, state), id = b.type;
    const climbable = mv.climbables.has(id), physical = b.boundingBox === 'block' && !mv.fences.has(id);
    let top = 0; for (const s of b.shapes) top = Math.max(top, s[4]);
    return (table[state] = {
      b, top, climbable, physical,
      safe: (b.boundingBox === 'empty' || climbable || mv.carpets.has(id)) && !mv.blocksToAvoid.has(id),
      replaceable: mv.replaceables.has(id) && !physical, liquid: mv.liquids.has(id), canFall: mv.gravityBlocks.has(id), openable: mv.openable.has(id),
    });
  };
  mv.getBlock = (pos, dx, dy, dz) => {
    if (!pos) return slow(pos, dx, dy, dz);
    const x = pos.x + dx, y = pos.y + dy, z = pos.z + dz, s = stateAt(bot, x, y, z);
    if (s < 0) return slow(pos, dx, dy, dz);
    return new PathBlock(table[s] || flags(s), x, y, z);
  };
  mv.__slowGetBlock = slow;
  // For the walking simulation (200 ticks ahead, each looking at a dozen blocks): the same, null where nothing is loaded.
  mv.__at = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), s = stateAt(bot, x, y, z); return s < 0 ? null : new PathBlock(table[s] || flags(s), x, y, z); };
  const keyOf = (x, y, z) => ((x & 0xFFFFF) * 0x100000 + (z & 0xFFFFF)) * 512 + ((y + 64) & 511);
  // The cost rules (lava edges, the cave under spawn, protected blocks, dig times) ran again for the same block from every
  // side it was looked at. One answer per block for a quarter second.
  for (const k of ['exclusionStep', 'exclusionBreak', 'safeToBreak']) {
    const rule = mv[k].bind(mv), memo = new Map(); let at = 0, dig = null;
    mv[k] = (block) => {
      if (k === 'safeToBreak' && !mv.canDig) return false;
      const now = performance.now(); const mode = (mv.canDig ? 1 : 0) + (mv.__relax ? 2 : 0); if (now - at > 250 || dig !== mode) { memo.clear(); at = now; dig = mode; }
      const p = block instanceof PathBlock ? block : block.position; if (!p) return rule(block);
      const key = keyOf(p.x, p.y, p.z);
      let v = memo.get(key); if (v === undefined) { v = rule(block); if (mv.__relax && k === 'exclusionStep') v = Math.min(v, 40); if (mv.__relax && k === 'exclusionBreak' && NATURAL.test(block.name || '')) v = Math.min(v, 60); memo.set(key, v); } return v; // relaxed: dear ground, never forbidden
    };
  }
  // Entities in the way: a text key was built for every look, mostly to find nobody there.
  let who = null;
  for (const k of ['clearCollisionIndex', 'updateCollisionIndex']) { const was = mv[k].bind(mv); mv[k] = (...a) => { who = null; return was(...a); }; }
  mv.getNumEntitiesAt = (pos, dx, dy, dz) => {
    if (mv.allowEntityDetection === false || !pos) return 0;
    if (!who) { who = new Map(); for (const [t, n] of Object.entries(mv.entityIntersections)) { const [x, y, z] = t.split(',').map(Number); who.set(keyOf(x, y, z), n); } }
    return who.size ? who.get(keyOf(pos.x + dx, pos.y + dy, pos.z + dz)) ?? 0 : 0;
  };
  return true;
}
// A function of a block's state and the pack, remembered until the pack changes (or half a second, for potion effects).
function perState(bot, fn) {
  let memo = new Map(), at = 0;
  bot.inventory?.on?.('updateSlot', () => memo.clear());
  return (block) => {
    const now = performance.now(); if (now - at > 500) { memo.clear(); at = now; }
    const k = block?.stateId; if (k === undefined || k === null) return fn(block);
    if (memo.has(k)) return memo.get(k);
    const v = fn(block); memo.set(k, v); return v;
  };
}
module.exports = { stateAt, kindAt, installPath, perState, usable, template };
