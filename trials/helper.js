// Skill Trials: lets a mineflayer bot play timed courses on the real server, and reads how people played the same ones.
// No packages needed, Node 18 or newer. How to use it: HELPER.md next to this file.
'use strict';
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sec = (ms) => (ms / 1000).toFixed(2) + ' s';

module.exports = function trials(options = {}) {
  const file = path.join(__dirname, 'link.json'); // { "url": "http://...:8789", "key": "..." }
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const url = (options.url || process.env.TRIALS_URL || saved.url || 'http://127.0.0.1:8789').replace(/\/$/, '');
  const key = options.key || process.env.TRIALS_KEY || saved.key;
  if (!key) throw new Error('Put the address and key of the server in link.json next to helper.js. The key is in plugins/Arcade/trials/key.txt on the server.');

  async function ask(method, what, body) {
    const r = await fetch(url + '/' + what, {
      method,
      headers: { 'x-trials-key': key, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await r.text();
    let out;
    try { out = JSON.parse(text); } catch { throw new Error(`Trials answered ${r.status}: ${text.slice(0, 200)}`); }
    if (!r.ok) throw new Error(`Trials: ${out.error || r.status}`);
    return out;
  }
  const query = (q) => { const s = new URLSearchParams(Object.entries(q || {}).filter(([, v]) => v !== undefined)).toString(); return s ? '?' + s : ''; };

  const api = {
    /** Every course with its full definition. */
    courses: () => ask('GET', 'courses'),
    course: (id) => ask('GET', 'courses/' + id),
    /** Adds or changes a course of your own. People can play it at once: it gets a gold plate in the lobby. */
    define: (id, course) => ask('PUT', 'courses/' + id, course),
    remove: (id) => ask('DELETE', 'courses/' + id),
    /** Who is on a course right now. */
    live: () => ask('GET', 'live'),
    /** Newest first. Filters: course, player, mode, status, bot, version, since (ms), limit. */
    runs: (filter) => ask('GET', 'runs' + query(filter)),
    /** One run with its recording: { meta, rows }. */
    run: (id) => ask('GET', 'runs/' + id),
    markBot: (name, bot = true) => ask(bot ? 'PUT' : 'DELETE', 'bots/' + name),

    /** The fastest finished run, with its recording. bot: false for people, true for bots. Null if there is none. */
    async best(course, { mode = 'fair', bot, player } = {}) {
      const { version } = await api.course(course);
      const all = await api.runs({ course, version, mode, bot, player, status: 'win', limit: 1000 });
      if (!all.length) return null;
      return api.run(all.reduce((a, b) => (b.ms < a.ms ? b : a)).id);
    },

    /**
     * Sends a bot through a course once. `how` gets t and drives the bot; it starts at "Go!".
     *   t.at(x, y, z)  course position -> world position      t.rel(pos)  the other way round
     *   t.course       the definition                          t.goal      goals reached so far
     *   t.over         true as soon as the try has ended: stop your loops then
     *   t.ended        a promise for the same moment
     * Answers with { meta, rows, error }. error is what `how` threw, if it did.
     */
    async play(bot, course, how, { mode = 'fair', leave = false } = {}) {
      const def = await api.course(course);
      const bare = (n) => String(n).replace(/^[.+]/, '').toLowerCase();
      const mine = async () => (await api.live()).find((l) => bare(l.player) === bare(bot.username));
      let go, done, result = null;
      const started = new Promise((r) => { go = r; }), ended = new Promise((r) => { done = r; });
      const t = { bot, course: def, over: false, goal: 0, ended };
      const listen = (text) => {
        const s = String(text).trim();
        if (/^Go! /.test(s)) go();
        const m = s.match(/^Run ([a-z0-9]+) (\w+) (\d+) ms (fair|open)$/);
        if (m) { result = m[1]; t.over = true; done(); }
      };
      const gone = () => { t.over = true; go(); done(); };
      bot.on('messagestr', listen);
      bot.once('end', gone);
      try {
        bot.chat(`/trial ${course} ${mode}`);
        // Everything that takes time happens during the countdown, so nothing is lost after "Go!".
        let live;
        for (const until = Date.now() + 30000; !t.over && Date.now() < until; await sleep(100)) {
          live = await mine();
          if (live && (live.phase === 'count' || live.phase === 'run') && live.course === course && live.mode === mode) break;
          live = null;
        }
        if (!live) throw new Error('The course did not start in 30 seconds. What the bot can check: does /trial work when it types it?');
        const [ox, oy, oz] = live.origin;
        const Vec3 = bot.entity.position.constructor;
        t.origin = new Vec3(ox, oy, oz);
        t.at = (x, y, z) => new Vec3(ox + x, oy + y, oz + z);
        t.rel = (p) => new Vec3(p.x - ox, p.y - oy, p.z - oz);
        await api.markBot(live.player);
        await started;
        const watch = setInterval(() => { mine().then((l) => { if (l) t.goal = l.goal; }).catch(() => {}); }, 500);
        let error = null;
        try {
          await Promise.race([Promise.resolve(how(t)).catch((e) => { error = e; }), ended]);
          await Promise.race([ended, sleep(3000)]); // it may count a moment after the last step
        } finally {
          clearInterval(watch);
          bot.clearControlStates?.();
        }
        if (!t.over) { // `how` gave up before the end
          bot.chat('/leave');
          await Promise.race([ended, sleep(3000)]);
          const l = (await api.runs({ player: live.player, course, limit: 1 }))[0];
          if (l && l.id === live.run) result = l.id;
        } else if (leave) bot.chat('/leave');
        await sleep(300);
        const r = result ? await api.run(result) : { meta: { status: 'aborted', course, mode }, rows: [] };
        return { ...r, error };
      } finally {
        bot.off('messagestr', listen);
        bot.off('end', gone);
      }
    },

    /** A unit test on a finished run. Throws with everything that was wrong. */
    async expect(result, { win = true, maxMs, maxPlaced, maxBroken, clean = false, vsPlayer, lastLegPlaced } = {}) {
      const m = result.meta, bad = [];
      if (win && m.status !== 'win') bad.push(`did not finish: ${m.status}, ${m.reason || (result.error && result.error.message) || 'no reason'}`);
      if (maxMs && m.ms > maxMs) bad.push(`took ${sec(m.ms)}, allowed ${sec(maxMs)}`);
      if (maxPlaced !== undefined && m.stats.placed > maxPlaced) bad.push(`placed ${m.stats.placed} blocks, allowed ${maxPlaced}`);
      if (maxBroken !== undefined && m.stats.broken > maxBroken) bad.push(`dug ${m.stats.broken} blocks, allowed ${maxBroken}`);
      if (clean && m.flags?.length) bad.push(`not possible for a person: ${m.flags.join('; ')}`);
      if (lastLegPlaced !== undefined && (m.stats.placedPerGoal.at(-1) ?? 0) > lastLegPlaced) bad.push(`still placed ${m.stats.placedPerGoal.at(-1)} blocks on the last leg, allowed ${lastLegPlaced}`);
      if (vsPlayer) {
        const p = await api.best(m.course, { mode: 'fair', bot: false });
        if (!p) bad.push('no person has finished this course yet, so there is nothing to compare with');
        else if (m.ms > p.meta.ms * vsPlayer) bad.push(`took ${sec(m.ms)}; ${p.meta.player} needed ${sec(p.meta.ms)}, allowed ${vsPlayer} times that`);
      }
      if (bad.length) throw new Error(`${m.course}: ${bad.join('. ')}`);
      return m;
    },

    /** Two runs next to each other, as text: where the time went. Usually a person's best and a bot's best. */
    compare(a, b) {
      const A = api.study(a.rows), B = api.study(b.rows), l = [];
      const line = (name, f) => l.push(name.padEnd(22) + String(f(A, a.meta)).padEnd(16) + f(B, b.meta));
      l.push(''.padEnd(22) + a.meta.player.padEnd(16) + b.meta.player);
      line('time', (_, m) => sec(m.ms) + (m.status === 'win' ? '' : ' ' + m.status));
      line('blocks a second', (s) => s.speed.toFixed(2));
      line('stood still', (s) => s.stillSec.toFixed(1) + ' s');
      line('jumps', (s) => s.jumps);
      line('crouching', (s) => s.sneakPct + ' %');
      line('in water', (s) => s.waterPct + ' %');
      line('placed / dug', (s) => s.placed + ' / ' + s.broken);
      line('gap between blocks', (s) => (s.placeGapMs ? s.placeGapMs + ' ms' : '-'));
      const n = Math.max(a.meta.splits?.length || 0, b.meta.splits?.length || 0);
      for (let i = 0; i < n; i++) line('goal ' + (i + 1), (_, m) => (m.splits?.[i] === undefined ? '-' : sec(m.splits[i])));
      if (a.meta.flags?.length || b.meta.flags?.length) line('not humanly possible', (_, m) => (m.flags || []).join('; ') || '-');
      return l.join('\n');
    },

    /** Numbers from a recording. */
    study(rows) {
      const s = { ms: 0, speed: 0, distance: 0, stillSec: 0, jumps: 0, sneakPct: 0, waterPct: 0, placed: 0, broken: 0, placeGapMs: 0, vehicleSec: 0 };
      if (!rows.length) return s;
      const at = [];
      let sneak = 0, water = 0;
      rows.forEach((r, i) => {
        if (r.sneaking) sneak++;
        if (r.inWater) water++;
        if (r.vehicle) s.vehicleSec += 0.05;
        for (const b of r.blocksPlaced) at.push(b.t);
        s.broken += r.blocksBroken.length;
        const o = rows[i - 1];
        if (!o) return;
        const d = Math.hypot(r.pos[0] - o.pos[0], r.pos[2] - o.pos[2]);
        s.distance += d;
        if (d < 0.015 && Math.abs(r.pos[1] - o.pos[1]) < 0.015) s.stillSec += 0.05;
        if (o.onGround && !r.onGround && r.vel[1] > 0.1) s.jumps++;
      });
      s.ms = rows.at(-1).t - rows[0].t;
      s.speed = s.distance / Math.max(0.05, s.ms / 1000);
      s.sneakPct = Math.round((100 * sneak) / rows.length);
      s.waterPct = Math.round((100 * water) / rows.length);
      s.placed = at.length;
      const gaps = at.slice(1).map((v, i) => v - at[i]).filter((g) => g < 3000).sort((x, y) => x - y);
      s.placeGapMs = gaps.length ? gaps[gaps.length >> 1] : 0;
      return s;
    },

    /** Writes the recording as JSON lines, one tick a line, the format of tests/minigame/recorder.js. */
    save(run, folder) {
      fs.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, `${run.meta.course}-${run.meta.player.replace(/[^\w.+-]/g, '')}-${new Date(run.meta.at).toISOString().replace(/[:.]/g, '-')}.jsonl`);
      fs.writeFileSync(file, run.rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      return file;
    },
  };
  return api;
};

// node helper.js courses | live | runs [course] | compare COURSE [fair|open] | get RUN [folder] | define FILE.json | remove ID
if (require.main === module) (async () => {
  const t = module.exports(), [what, a, b] = process.argv.slice(2);
  if (what === 'courses') for (const c of await t.courses()) console.log(c.id.padEnd(14), c.title, c.builtIn ? '' : `(by ${c.by || '?'})`);
  else if (what === 'live') console.log(await t.live());
  else if (what === 'runs') for (const r of await t.runs({ course: a, limit: 30 })) console.log(r.id, r.course.padEnd(10), r.mode, r.player.padEnd(17), r.status.padEnd(8), sec(r.ms), r.status === 'win' ? '' : r.reason);
  else if (what === 'compare' && a) {
    const p = await t.best(a, { bot: false, mode: b }), q = await t.best(a, { bot: true, mode: b });
    console.log(p && q ? t.compare(p, q) : `Not yet: ${p ? '' : 'no person'}${!p && !q ? ' and ' : ''}${q ? '' : 'no bot'} has finished ${a} in ${b || 'fair'} mode.`);
  } else if (what === 'get' && a) console.log(t.save(await t.run(a), b || 'runs'));
  else if (what === 'define' && a) { const d = JSON.parse(fs.readFileSync(a, 'utf8')); console.log(await t.define(d.id, d)); }
  else if (what === 'remove' && a) console.log(await t.remove(a));
  else console.log('node helper.js courses | live | runs [course] | compare COURSE [fair|open] | get RUN [folder] | define FILE.json | remove ID');
})().catch((e) => { console.error(e.message); process.exit(1); });
