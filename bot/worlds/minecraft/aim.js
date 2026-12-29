// Where the bot looks. Two jobs, on every tick:
// 1. Keep its gaze off endermen that are calm: meeting the eyes for five ticks makes one attack. body.stareAt lets one through.
// 2. Hit a ghast's fireball back at the ghast. A struck fireball flies where the striker looks, so it looks at the ghast (with
//    lead) and strikes as the ball comes within reach. The server sends a ball's place twice a second: between, it is computed.
const { Vec3 } = require('./body');
const T = require('../../agent/telemetry');
const GAZE_MARGIN = 0.05, STEP = (v) => { const n = v.norm() || 1e-6; return v.plus(v.scaled(0.1 / n)).scaled(0.95); }; // a fireball's speed, tick by tick

const dirOf = (yaw, pitch) => new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
const anglesTo = (d) => [Math.atan2(-d.x, -d.z), Math.atan2(d.y, Math.hypot(d.x, d.z))];
// The pitch nearest to the one wanted that meets no eyes. eyes: vectors from the bot's eye to theirs.
function calmPitch(yaw, pitch, eyes) {
  const meets = (p) => eyes.some((v) => { const d = v.norm(); return d > 0.1 && dirOf(yaw, p).dot(v) / d > Math.cos(Math.acos(1 - Math.min(1, 0.025 / d)) + GAZE_MARGIN); });
  let p = pitch; while (meets(p) && p > -1.5) p -= 0.05; return p;
}
// Where a ball is after n ticks, and how long a struck one (it leaves at 1 block a tick) needs for a distance.
function ballAfter(pos, vel, n) { let p = pos.clone(), v = vel.clone(); for (let i = 0; i < n; i++) { v = STEP(v); p = p.plus(v); } return { pos: p, vel: v }; }
function ticksFor(dist) { let v = 1, d = 0, n = 0; while (d < dist && n < 120) { v = (v + 0.1) * 0.95; d += v; n++; } return n; }

function install(body) {
  const bot = body.bot, look0 = bot.look.bind(bot), balls = new Map(), ghasts = new Map(); let lock = 0, men = [], menAt = 0;
  const eye = () => body.pos.offset(0, 1.62, 0);
  const clearTo = (v) => { const a = eye(), n = v.norm(); for (let k = 0.5; k < n - 0.4; k += 0.5) if (body.solid(a.plus(v.scaled(k / n)).floored())) return false; return true; };
  const eyes = () => {
    if (Date.now() - menAt > 200) { menAt = Date.now(); men = Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.position.distanceTo(body.pos) < 64 && e.metadata?.[17] !== true); }
    if (!men.length) return [];
    return men.filter((e) => e.id !== body.stareAt).map((e) => e.position.offset(0, 2.55, 0).minus(eye())).filter(clearTo);
  };
  bot.look = (yaw, pitch, force) => {
    if (lock > Date.now()) return Promise.resolve();
    if (bot.heldItem?.name === 'bow') return look0(yaw, pitch, force);
    const e = eyes(); return look0(yaw, e.length ? calmPitch(yaw, pitch, e) : pitch, force);
  };
  const lag = () => Math.min(400, Math.max(0, bot.player?.ping || 60));
  const onTick = () => {
    try {
      if (body.ended || !(bot.health > 0)) return;
      const now = Date.now(), all = Object.values(bot.entities), mine = eye();
      if (lock < now) { const e = eyes(); if (e.length) { const { yaw, pitch } = bot.entity, p = calmPitch(yaw, pitch, e); if (p !== pitch) { look0(yaw, p, true); T.record('body.averted', true, 0, ''); } } }
      for (const g of all) if (g.name === 'ghast') { const h = ghasts.get(g.id) || []; h.push({ p: g.position.clone(), at: now }); while (h.length > 20) h.shift(); ghasts.set(g.id, h); }
      for (const [id, b] of balls) if (!bot.entities[id]) {
        balls.delete(id); if (b.hits) { const g = bot.entities[b.ghast]; b.done = now; setTimeout(() => { const dead = !bot.entities[b.ghast] || Number(bot.entities[b.ghast]?.metadata?.[9]) <= 0; T.record('body.deflect.kill', dead, 0, `from ${Math.round(b.from)}`); body.log(`  fireball: struck back at a ghast ${Math.round(b.from)} off: ${dead ? 'it is dead' : 'missed'}; health ${Math.round(bot.health)}`); }, 1200); } else if (b.near < 5) T.record('body.deflect', false, 0, `never struck, came to ${b.near.toFixed(1)}`);
      }
      for (const e of all) {
        if (e.name !== 'fireball') continue;
        let b = balls.get(e.id);
        if (!b) { b = { key: null, hits: 0, near: 99, from: 0 }; balls.set(e.id, b); }
        const key = `${e.position.x},${e.position.y},${e.position.z}`;
        if (key !== b.key) { // news from the server: start from here
          // Its speed as sent, scaled back up (mineflayer divides it by 8000 once too often); without one, the way it came at the speed it must have by now.
          const sent = e.velocity?.scaled(e.velocity.norm() < 0.001 ? 8000 : 1), n = b.key ? Math.round((now - b.at) / 50) : 0, way = b.key ? e.position.minus(b.seen) : mine.offset(0, -0.7, 0).minus(e.position);
          const v = sent && sent.norm() > 0.05 && !b.key ? sent : way.norm() > 0.05 ? way.scaled((b.key ? ballAfter(b.seen, b.vel, n).vel.norm() : 0.1) / way.norm()) : b.vel || way.normalize().scaled(0.1);
          if (process.env.AIM_DEBUG) body.log(`  aim: ball ${e.id} at ${e.position} v ${v} sent ${e.velocity} after ${b.at ? now - b.at : 0} ms, foretold ${b.at ? ballAfter(b.seen, b.vel, Math.round((now - b.at) / 50)).pos : ''}, me ${mine}`);
          b.key = key; b.seen = e.position.clone(); b.at = now; b.vel = v;
        }
        if (b.hits && now - b.hitAt > 400) continue; // on its way back
        const here = (now - b.at) / 50, s = ballAfter(b.seen, b.vel, Math.round(here + lag() / 50)), gap = (p) => Math.max(0, p.offset(0, 0.5, 0).distanceTo(mine) - 0.5), d = gap(s.pos); b.near = Math.min(b.near, d); if (process.env.AIM_DEBUG && d < 8) body.log(`  aim: ball ${e.id} ${d.toFixed(2)} off, ${here.toFixed(1)} ticks since news, ping ${lag()}`);
        let soon = 99, pass = d; for (let k = 1, q = s; k <= 12; k++) { q = ballAfter(q.pos, q.vel, 1); const g = gap(q.pos); if (g < pass) pass = g; if (g < 3 && soon === 99) soon = k; }
        if (d < 3) soon = 0; if (soon > 6 || pass > 3) continue; // far yet, or going by
        const back = b.vel.scaled(-1 / (b.vel.norm() || 1)), g = all.filter((x) => x.name === 'ghast').map((x) => { const v = x.position.offset(0, 2, 0).minus(b.seen); return { x, off: Math.acos(Math.max(-1, Math.min(1, v.dot(back) / (v.norm() || 1)))) }; }).sort((x, y) => x.off - y.off)[0]?.x;
        let aim = mine.plus(back.scaled(20));
        if (g) { const h = ghasts.get(g.id) || [], a = h[0], z = h[h.length - 1], v = a && z.at - a.at > 200 ? z.p.minus(a.p).scaled(50 / (z.at - a.at)) : new Vec3(0, 0, 0), c = g.position.offset(0, 2, 0); b.ghast = g.id; b.from = c.distanceTo(mine); aim = c.plus(v.scaled(ticksFor(c.distanceTo(s.pos)) + lag() / 50)); }
        // It flies from where it is struck, not from the eye.
        const [yaw, pitch] = anglesTo(aim.minus(s.pos.offset(0, 0.5, 0))); lock = now + 120; look0(yaw, pitch, true);
        if (b.aimed && d < 3) { bot.attack(e); if (!b.hits) T.record('body.deflect', true, 0, ''); b.hits++; b.hitAt = now; } // the look goes out a tick before the blow
        b.aimed = true;
      }
    } catch (e) { if (!body.aimSaid) { body.aimSaid = true; body.log(`  aim: ${e.message}`); } }
  };
  bot.on('physicsTick', onTick);
}
module.exports = { install, calmPitch, dirOf, anglesTo, ballAfter, ticksFor };
