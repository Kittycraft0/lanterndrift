// Do two tests on the shared server leave each other alone? Two processes, two worlds, at once. node tests/shared/selftest.js
const { spawn } = require('child_process'), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const A0 = require('./arena');
async function side(k) {
  const end = k === 'end', A = await A0.open('lab'), name = end ? 'SelfEnd' : 'SelfFlat', w = end ? 'end' : 'flat', bad = [], check = (ok, s) => { console.log(`${ok ? 'OK  ' : 'FAIL'} [${w}] ${s}`); if (!ok) bad.push(s); };
  A.now = w; await A.cmd('forceload add 384 384 416 416'); await sleep(1500);
  await A.cmd(`fill 392 99 392 408 99 408 minecraft:${end ? 'end_stone' : 'stone'}`);
  const { body, bot } = await A.join(name, { world: w, at: [400.5, 100, 400.5] });
  check(body.dim === (end ? 'the_end' : 'overworld'), `the bot sees dimension ${body.dim}`);
  check(bot.game.gameMode === 'survival', `game mode ${bot.game.gameMode}`);
  await A.cmd(`time set ${end ? 'midnight' : 'noon'}`); await A.cmd(`difficulty ${end ? 'hard' : 'peaceful'}`); await A.cmd(`gamerule random_tick_speed ${end ? 0 : 7}`);
  await A.cmd(`summon ${end ? 'minecraft:enderman' : 'minecraft:cow'} 404 100 404 {PersistenceRequired:1b,NoAI:1b}`); await sleep(6000);
  const rule = await A.cmd('gamerule random_tick_speed'), diff = await A.cmd('difficulty');
  console.log(`     [${w}] rule: ${rule} | ${diff}`);
  check(new RegExp(`\\b${end ? 0 : 7}\\b`).test(rule), 'its own game rule');
  check(new RegExp(end ? 'hard' : 'peaceful', 'i').test(diff), 'its own difficulty');
  if (end) { await A.clear(); await sleep(6000); } else { await sleep(6000); check(/found|count|passed/i.test(await A.cmd('execute if entity @e[type=minecraft:cow,distance=0..]')), 'its cow outlives the clearing of the other world'); await A.clear(); }
  check(bot.entity && bot.health > 0, `alive at ${body.pos.floored()}, day tick ${bot.time.timeOfDay}`);
  await A.cmd('forceload remove all'); await A.close(); process.exit(bad.length ? 1 : 0);
}
if (process.argv[2]) side(process.argv[2]).catch((e) => { console.log('FAIL', process.argv[2], e.message); process.exit(1); });
else (async () => { await A0.start(); const run = (k) => new Promise((ok) => { const p = spawn(process.execPath, [__filename, k], { stdio: 'inherit' }); const t = setTimeout(() => p.kill(), 90000); p.on('exit', (c) => { clearTimeout(t); ok(c === 0); }); }); const r = await Promise.all([run('flat'), run('end')]); console.log(r.every(Boolean) ? 'SHARED SERVER CHECKS PASSED' : 'FAILED'); process.exit(r.every(Boolean) ? 0 : 1); })();
