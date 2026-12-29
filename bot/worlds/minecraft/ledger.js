// Item ledger: every change to a bot's pack, with why. Appends one JSON line per item change to logs/ledger.jsonl:
// { t, bot, item, d, why, job, doing }. d > 0 is gained, d < 0 is spent; why says what did it (craft X, eat, place X,
// use on X, pickup after digging X, taken from / stored in chest, furnace, toss, equip, died, other).
// tools/dashboard.js reads it.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', '..', 'logs', 'ledger.jsonl');
const CONTAINER = /chest|barrel|shulker|furnace|smoker|crafting_table|hopper|dispenser|dropper/;
const ARMOR_DEST = /^(head|torso|legs|feet)$/;

module.exports = function attachLedger(body, { botName, T } = {}) {
  const bot = body.bot;
  if (!bot || typeof bot.on !== 'function' || !bot.inventory) return null;
  let ctx = null; // { why, until }: the action in progress, or just finished
  let lastDig = null, lastPickup = 0, died = 0, lastAte = 0, food = bot.food ?? 20;
  const counts = () => { const m = {}; for (const it of bot.inventory.items()) m[it.name] = (m[it.name] || 0) + it.count; return m; };
  let prev = counts();
  const wrap = (name, why) => {
    const f = bot[name]; if (typeof f !== 'function') return;
    bot[name] = function (...a) {
      const w = typeof why === 'function' ? why(...a) : why;
      if (!w) return f.apply(this, a);
      ctx = { why: w, until: Infinity };
      const done = () => { ctx = { why: w, until: Date.now() + 1200 }; };
      let r;
      try { r = f.apply(this, a); } catch (e) { done(); throw e; }
      if (r && typeof r.then === 'function') return r.finally(done);
      done(); return r;
    };
  };
  wrap('craft', (recipe) => `craft ${bot.registry?.items?.[recipe?.result?.id]?.name || 'item'}`);
  wrap('consume', 'eat');
  wrap('placeBlock', () => `place ${bot.heldItem?.name || ''}`.trim());
  wrap('toss', 'toss'); wrap('tossStack', 'toss');
  wrap('activateItem', () => `use ${bot.heldItem?.name || 'item'}`);
  wrap('activateBlock', (b) => (CONTAINER.test(b?.name || '') ? null : `use on ${b?.name || 'block'}`)); // a container is classed by its open window
  wrap('equip', (item, dest) => (ARMOR_DEST.test(dest || '') ? 'equip' : null)); // to the hand: no count changes
  const dig = bot.dig;
  if (typeof dig === 'function') bot.dig = function (b, ...a) { lastDig = { name: b?.name || 'block', at: Date.now() }; return dig.call(this, b, ...a); };
  bot.on('playerCollect', (collector) => { if (collector === bot.entity) lastPickup = Date.now(); });
  bot.on('death', () => { died = Date.now(); });
  bot.on('health', () => { if ((bot.food ?? 0) > food) lastAte = Date.now(); food = bot.food ?? food; });

  // Gains are pickups or outputs; losses are inputs. A pickup during "use on farmland" is a harvest, not the planting.
  const reason = (d, s) => {
    const now = Date.now();
    if (d < 0 && now - died < 3000) return 'died';
    const c = s.ctx && s.at < s.ctx.until ? s.ctx.why : null;
    if (c && (/^(craft|eat|toss|equip)/.test(c) || d < 0)) return c;
    if (s.win) {
      if (s.win === 'chest') return d > 0 ? 'taken from chest' : 'stored in chest';
      return s.win;
    }
    if (d > 0 && now - lastPickup < 2000) return lastDig && now - lastDig.at < 15000 ? `pickup after digging ${lastDig.name}` : 'pickup';
    if (d < 0 && now - lastAte < 2500) return 'eat';
    if (c) return c;
    if (lastDig && now - lastDig.at < 1500) return `dig ${lastDig.name}`;
    return 'other';
  };
  const capture = () => {
    const w = bot.currentWindow, t = String(w?.type || '');
    const win = w && t !== 'minecraft:inventory' ? (/furnace|smoker/.test(t) ? 'furnace' : /crafting/.test(t) ? 'crafting table' : 'chest') : null;
    return { at: Date.now(), ctx, win };
  };

  let timer = null, snap = null;
  const flush = () => {
    timer = null;
    const cur = counts(), out = [], t = Date.now(), job = body.job || '', doing = String(body.doing || '').split(' ')[0];
    for (const k of new Set([...Object.keys(prev), ...Object.keys(cur)])) {
      const d = (cur[k] || 0) - (prev[k] || 0);
      if (d) out.push(JSON.stringify({ t, bot: botName, item: k, d, why: reason(d, snap), job, doing }));
    }
    prev = cur; snap = null;
    if (out.length) fs.appendFile(FILE, out.join('\n') + '\n', () => {});
  };
  // Debounced: moving a stack between slots is two updates (empty, then filled) that cancel out.
  bot.inventory.on('updateSlot', () => { if (!timer) { snap = capture(); timer = setTimeout(flush, 400); } });
  bot.on('respawn', () => { setTimeout(() => { prev = counts(); }, 1000); });
  if (T?.record) T.record('ledger.attached', true, 0, botName);
  return { flush };
};
