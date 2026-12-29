// Farm storage policy: caps, kit-shelf rules, salvage filters, surplus disposal and cheap sorting.
const T = require('../../agent/telemetry');

const CAPS = { stone_pickaxe: 24, stone_sword: 6, stone_hoe: 4, stone_axe: 4, stone_shovel: 4 };
const WOODEN_TOOL = /^wooden_(sword|pickaxe|axe|hoe|shovel)$/;
const STONE_TOOL = /^stone_(sword|pickaxe|axe|hoe|shovel)$/;
const KIT_OK = /^(diamond_pickaxe|iron_chestplate|iron_leggings|iron_helmet|shield|diamond_sword|golden_boots|flint_and_steel)$/;
const KEEP = /^(iron_|diamond_|golden_|netherite_|chainmail_|leather_)|^(bread|cooked_.+|baked_potato|carrot|potato|apple|golden_carrot|wheat|wheat_seeds|.+_log|.+_stem|.+_planks|.+_wool|.+_bed|string|feather|flint|ender_eye|blaze_rod|ender_pearl|gravel|chest)$/;
const GRAVEL_KEEP = 64;
const FREE_STOP = 200;
const PIT_OFF = 72; /* pick_drops walks 44 of the estate: a pit past that is left to despawn */

const kindOf = (e) => (/^(chests|kit)$/.test(e?.kind || e?.entry?.kind || '') ? (e.kind || e.entry.kind) : 'goods');
const chestsOf = (swarm, mem) => swarm?.shared?.farmChests || mem?.farmChests || [];
const goodsOf = (list) => (list || []).filter((e) => kindOf(e) === 'goods');
const stockOf = (list, name) => goodsOf(list).reduce((a, e) => a + (Number(e.items?.[name]) || 0), 0);
const capOf = (name) => (WOODEN_TOOL.test(name) ? 0 : (Object.prototype.hasOwnProperty.call(CAPS, name) ? CAPS[name] : null));
const kitAllows = (name) => KIT_OK.test(name);
const isWoodenTool = (name) => WOODEN_TOOL.test(name);
const isStoneTool = (name) => STONE_TOOL.test(name);
const remain = (it) => Math.max(0, (it.maxDurability || 0) - (it.durabilityUsed || 0));

function mayStore(list, name, kind = 'goods') {
  if (kind === 'kit') return kitAllows(name);
  if (kind === 'chests') return name === 'chest';
  const cap = capOf(name);
  if (cap == null) return true;
  return stockOf(list, name) < cap;
}

function maySalvage(list, name) {
  if (WOODEN_TOOL.test(name)) return false;
  if (STONE_TOOL.test(name) && stockOf(list, name) >= (capOf(name) ?? 0)) return false;
  return true;
}

function isProtected(name, list) {
  if (KEEP.test(name)) {
    if (name === 'gravel') return stockOf(list, 'gravel') <= GRAVEL_KEEP;
    return true;
  }
  return false;
}

function isDisposable(name, list) {
  if (isProtected(name, list)) return false;
  if (WOODEN_TOOL.test(name)) return true;
  if (STONE_TOOL.test(name)) return true; /* overflow is decided when withdrawing; once in the pack the extras go */
  return false;
}

function overflowOf(list, name) {
  const cap = capOf(name);
  if (cap == null) return WOODEN_TOOL.test(name) ? stockOf(list, name) : 0;
  return Math.max(0, stockOf(list, name) - cap);
}

function preferChest(chests, itemName) {
  const open = (chests || []).filter((v) => (v.entry?.free == null || v.entry.free > 0));
  const same = open.filter((v) => (Number(v.entry?.items?.[itemName]) || 0) > 0);
  return (same[0] || open[0] || chests?.[0] || null);
}

function pitPos(c) {
  return { x: Math.floor(c.x) + PIT_OFF, y: Math.floor(c.y), z: Math.floor(c.z) };
}

function keepWornTool(items, ruleRe) {
  const same = items.filter((o) => ruleRe.test(o.name));
  if (!same.length) return null;
  return same.sort((a, b) => {
    const ta = /^netherite/.test(a.name) ? 6 : /^diamond/.test(a.name) ? 5 : /^iron/.test(a.name) ? 4 : /^stone/.test(a.name) ? 3 : /^golden/.test(a.name) ? 2 : 1;
    const tb = /^netherite/.test(b.name) ? 6 : /^diamond/.test(b.name) ? 5 : /^iron/.test(b.name) ? 4 : /^stone/.test(b.name) ? 3 : /^golden/.test(b.name) ? 2 : 1;
    return tb - ta || remain(a) - remain(b); /* same tier: keep the most worn, so it is used up first */
  })[0];
}

async function burnWooden(ctx) {
  const { body, bot } = ctx;
  const wooden = () => (bot.inventory.items() || []).filter((i) => WOODEN_TOOL.test(i.name));
  if (!wooden().length || typeof bot.openFurnace !== 'function') return 0;
  const furnaces = body.blocks?.(['furnace'], 24, 4) || [];
  let burned = 0;
  const t0 = Date.now();
  for (const p of furnaces) {
    if (!wooden().length) break;
    try { await body.near(p, 3, 10000); } catch (_) { continue; }
    let fur = null;
    try { fur = await bot.openFurnace(body.at(p)); } catch (_) { continue; }
    try {
      const fuel = fur.fuelItem?.();
      if (fuel && !WOODEN_TOOL.test(fuel.name)) continue;
      for (const it of wooden()) {
        try { await fur.putFuel(it.type, null, it.count); burned += it.count; } catch (_) { break; }
      }
    } finally { try { fur.close(); } catch (_) {} }
  }
  T.record('storage.burnWooden', burned > 0, Date.now() - t0, `${burned}`);
  return burned;
}

/* out: { name: count } to be rid of, and nothing else in the pack is touched */
function pick(items, out) {
  const left = { ...out }, list = [];
  for (const i of [...(items || [])].sort((a, b) => remain(a) - remain(b))) { if ((left[i.name] || 0) <= 0) continue; const k = Math.min(i.count, left[i.name]); left[i.name] -= k; if (k === i.count) list.push(i); }
  return list;
}

async function dumpAtPit(ctx, out) {
  const { body, bot, c, log } = ctx;
  if (!pick(bot.inventory.items(), out).length) return 0;
  const pit = pitPos(c), t0 = Date.now();
  try { await body.near(pit, 3, 25000); } catch (_) { body.check?.(); /* still toss if the walk fell short: 25 s cap */ }
  let gone = 0;
  (globalThis.__dumps ||= []).push({ p: body.pos?.clone?.() || pit, at: Date.now() });
  if (globalThis.__dumps.length > 60) globalThis.__dumps.shift();
  for (const i of pick(bot.inventory.items(), out)) { await body.toss(i); gone++; }
  try { await body.near(c, 8, 25000); } catch (_) { body.check?.(); }
  T.record('storage.dumpAtPit', gone > 0, Date.now() - t0, `${gone} at ${pit.x},${pit.y},${pit.z}`);
  log?.(`[storage] dumped ${gone} stacks at the pit ${pit.x},${pit.y},${pit.z}`);
  return gone;
}

async function disposeHeld(ctx, out) {
  const n0 = {}; for (const i of ctx.bot.inventory.items() || []) n0[i.name] = (n0[i.name] || 0) + i.count;
  const burned = Object.keys(out).some((n) => WOODEN_TOOL.test(n) && out[n] > 0) ? await burnWooden(ctx) : 0;
  if (burned) for (const n of Object.keys(out)) if (WOODEN_TOOL.test(n)) out[n] = Math.max(0, out[n] - Math.max(0, (n0[n] || 0) - (ctx.bot.inventory.items() || []).filter((i) => i.name === n).reduce((a, i) => a + i.count, 0)));
  const gone = burned + await dumpAtPit(ctx, out);
  for (const n of Object.keys(out)) delete out[n];
  return gone;
}

function surplusOverCap(list, items) {
  const left = {};
  const out = [];
  for (const it of items || []) {
    const cap = capOf(it.name);
    if (cap == null) continue;
    left[it.name] = (left[it.name] ?? stockOf(list, it.name));
    if (left[it.name] >= cap) out.push(it);
    else left[it.name] += it.count;
  }
  return out;
}

async function moveKitJunk(ctx, win) {
  const moved = [];
  for (const i of [...(win.containerItems() || [])]) {
    if (kitAllows(i.name)) continue;
    if ((ctx.bot.inventory.emptySlotCount?.() ?? 9) < 2) break;
    try { await win.withdraw(i.type, null, i.count); moved.push([i.name, i.count]); } catch (_) {}
  }
  return moved;
}

async function clearSurplus(ctx, deadline = Date.now() + 90000) {
  const limit = (p) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('chest too slow')), 4000); })]).finally(() => clearTimeout(t)); };
  const ruleOf = ctx.ruleOf || ((n) => n), overOf = ctx.overOf || ((n) => overflowOf(list(), n)), out = {}; /* the farmer's own list has seeds, slabs and litter too */
  const t0 = Date.now(), { body, bot, c, swarm, mem, withClaimedChest, findFarmChests, log } = ctx;
  const list = () => chestsOf(swarm, mem);
  const free = () => findFarmChests(c, 48).filter((v) => kindOf(v) === 'goods').reduce((a, v) => a + (Number(v.entry?.free) || 0), 0);
  const f0 = free();
  let gone = 0;
  for (const i of ctx.held?.() || []) out[i.name] = (out[i.name] || 0) + i.count;
  if (Object.keys(out).length && (bot.inventory.emptySlotCount?.() ?? 9) < 12) gone += await disposeHeld(ctx, out);
  /* The walk to the pit with its own pack used up the visit: 40 stacks gone in 12 minutes and not one chest opened. The chests get their own time. */
  deadline = Math.max(deadline, Date.now() + 75000);
  const kitChests = findFarmChests(c, 48).filter((v) => kindOf(v) === 'kit' && body.at(v)?.name === 'chest');
  const goodsNow = () => findFarmChests(c, 48).filter((v) => kindOf(v) === 'goods' && body.at(v)?.name === 'chest' && (v.entry?.free == null || v.entry.free > 0));
  const fromKit = new Set();
  for (const ch of kitChests) {
    if (Date.now() > deadline - 15000) break;
    await withClaimedChest(ch, async (win) => { for (const [n, k] of await moveKitJunk(ctx, win)) { fromKit.add(n); if (capOf(n) != null) out[n] = (out[n] || 0) + k; } return true; });
  }
  const park = (bot.inventory.items() || []).filter((i) => fromKit.has(i.name) && !WOODEN_TOOL.test(i.name) && !STONE_TOOL.test(i.name));
  if (park.length) {
    const dest = preferChest(goodsNow(), park[0].name);
    if (dest) await withClaimedChest(dest, async (win) => {
      for (const i of (bot.inventory.items() || []).filter((x) => fromKit.has(x.name) && !WOODEN_TOOL.test(x.name) && !STONE_TOOL.test(x.name))) {
        try { await win.deposit(i.type, null, i.count); } catch (_) { break; }
      }
      return true;
    });
  }
  const glut = (v) => (v.entry?.items ? Object.entries(v.entry.items).reduce((a, [n, k]) => a + (overOf(n) > 0 ? (STONE_TOOL.test(n) || WOODEN_TOOL.test(n) ? Number(k) : Math.ceil(Number(k) / 64)) : 0), 0) : 1);
  const goods = findFarmChests(c, 48).filter((v) => kindOf(v) === 'goods' && body.at(v)?.name === 'chest' && glut(v) > 0).sort((a, b) => glut(b) - glut(a));
  let opened = 0, left = 0;
  for (const ch of goods) {
    if (Date.now() > deadline - 15000 || free() >= FREE_STOP) break;
    if ((bot.inventory.emptySlotCount?.() ?? 9) < 4) gone += await disposeHeld(ctx, out);
    try { await withClaimedChest(ch, async (win) => {
      opened++;
      const taken = {};
      for (const i of [...(win.containerItems() || [])]) {
        if ((bot.inventory.emptySlotCount?.() ?? 9) < 3) break;
        const over = overOf(i.name) - (taken[ruleOf(i.name)] || 0);
        if (over <= 0) continue;
        const k = Math.min(i.count, over);
        try { await limit(win.withdraw(i.type, null, k)); taken[ruleOf(i.name)] = (taken[ruleOf(i.name)] || 0) + k; out[i.name] = (out[i.name] || 0) + k; left++; } catch (_) {}
      }
      return true;
    }); } catch (e) { body.check?.(); log?.(`[storage] chest ${ch.x},${ch.y},${ch.z}: ${e.message}`); } /* one chest out of reach is no reason to drop the rest */
  }
  log?.(`[storage] took ${left} surplus stacks out of ${opened} of ${goods.length} chests with too much`);
  gone += await disposeHeld(ctx, out);
  /* cheap sort: merge by walking goods chests that share a partial stack is left to storeHaul's like-with-like deposit */
  T.record('storage.clearSurplus', gone > 0 || free() > f0, Date.now() - t0, `free ${f0}->${free()} gone ${gone}`);
  log?.(`[storage] cleared surplus; free slots ${f0} -> ${free()}, ${gone} stacks gone`);
  return gone;
}

async function depositLike(win, it, cnt) {
  await win.deposit(it.type, null, cnt);
}

module.exports = {
  CAPS, KIT_OK, WOODEN_TOOL, STONE_TOOL, FREE_STOP, GRAVEL_KEEP, PIT_OFF,
  kindOf, chestsOf, goodsOf, stockOf, capOf, kitAllows, isWoodenTool, isStoneTool,
  mayStore, maySalvage, isProtected, isDisposable, preferChest, pitPos, keepWornTool,
  burnWooden, dumpAtPit, pick, disposeHeld, surplusOverCap, moveKitJunk, clearSurplus, depositLike, remain, overflowOf,
};
