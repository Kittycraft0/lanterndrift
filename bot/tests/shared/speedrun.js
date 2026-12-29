// A whole game from nothing on the shared test server, on the clock: one bot, empty memory, normal world.
//   node tests/shared/speedrun.js [--plot 0] [--minutes 240] [--name Speedy]
// Run it from a worktree, never from the folder of the live bots: it puts that folder's memory/ aside and starts a new one.
// Every milestone goes to logs/speedrun_<plot>_<time>.txt with the time since the start; the full log is beside it.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const ROOT = path.join(__dirname, '../..'), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const PLOT = Number(arg('plot', 0)), MIN = Number(arg('minutes', 240)), NAME = arg('name', 'Speedy');
/* Starts lie 800 apart in rings round the middle: strongholds stay as far away as in a normal game. */
const plotAt = (n) => { let x = 0, z = 0, dx = 1, dz = 0, len = 1, k = 0; while (n > 0) { for (let r = 0; r < 2 && n > 0; r++) { for (let i = 0; i < len && n > 0; i++, n--) { x += dx; z += dz; } [dx, dz] = [-dz, dx]; } len++; if (++k > 99) break; } return [x * 800, z * 800]; };
if (!/worktrees/.test(ROOT)) { console.log('run this from a worktree'); process.exit(2); }
const stamp = new Date().toISOString().slice(5, 16).replace(/[-:T]/g, ''), OUT = path.join(ROOT, 'logs', `speedrun_${PLOT}_${stamp}.txt`), FULL = OUT.replace('.txt', '_full.txt');
fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
const note = (s) => { console.log(s); fs.appendFileSync(OUT, s + '\n'); };
(async () => {
  const mem = path.join(ROOT, 'memory'); if (fs.existsSync(mem)) fs.renameSync(mem, path.join(ROOT, `memory_before_${stamp}`)); fs.mkdirSync(mem);
  const A = await require('./arena').open('main'), [x, z] = plotAt(PLOT);
  const { body, bot } = await A.join(NAME, { world: 'land', at: [x, 200, z], mode: 'creative' });
  await A.cmd('time set 0'); await A.cmd('weather clear'); await A.cmd('difficulty normal'); await A.raw(`clear ${NAME}`); await A.raw(`effect clear ${NAME}`); await A.raw(`experience set ${NAME} 0 levels`);
  console.log(await A.cmd(`spreadplayers ${x} ${z} 0 60 false ${NAME}`)); await sleep(3000);
  const p = body.pos.floored(); await A.cmd(`spawnpoint ${NAME} ${p.x} ${p.y} ${p.z}`); await A.raw(`gamemode survival ${NAME}`);
  bot.quit(); await sleep(1500);
  note(`start at ${p} (plot ${PLOT}), ${new Date().toISOString()}`);
  const t0 = Date.now(), T = () => { const s = Math.round((Date.now() - t0) / 1000); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const env = { ...process.env, MC_HOST: '127.0.0.1', MC_PORT: '25672', BOT_COUNT: '1', BOT_NAME: NAME, BOT_NAMES: NAME, SWARM_INPROC: '1', PLACED_FILE: path.join(mem, 'placed-blocks.json') };
  const full = fs.createWriteStream(FULL); let child = null, over = false, tail = '', deaths = 0;
  const finish = async (why) => { if (over) return; over = true; note(`${T()} END: ${why}; ${deaths} deaths`); try { child?.kill(); } catch (_) {} await A.close().catch(() => {}); process.exit(/dragon/.test(why) ? 0 : 1); };
  const run = () => { child = spawn(process.execPath, ['run.js', 'minecraft'], { cwd: ROOT, env, windowsHide: true });
    const eat = (d) => { full.write(d); const ls = (tail + d).split('\n'); tail = ls.pop(); for (const l of ls) { if (/\[milestone\]|\[run\] |DIED life/.test(l)) { if (/DIED life/.test(l)) deaths++; note(`${T()} ${l.slice(20, 260)}`); } if (/\[milestone\].*killed the ender dragon/.test(l)) finish('the dragon is dead'); } };
    child.stdout.on('data', eat); child.stderr.on('data', eat); child.on('exit', (c) => { if (!over) { note(`${T()} the bot process ended (${c}); again in 5 s`); setTimeout(run, 5000); } }); };
  run(); setTimeout(() => finish(`time is up (${MIN} min)`), MIN * 60000); for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => finish('stopped'));
})().catch((e) => { console.log('failed', e); process.exit(3); });
