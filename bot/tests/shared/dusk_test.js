// Dusk by the water: does the walk dig in on land instead of bridging into the night, and leave its bridge for land when night finds it there?
//   node tests/shared/dusk_test.js        (the time of day is faked inside this bot, the server's clock stays as it is)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('lab'), NAME = 'DuskBot', X = 1200, Z = 800, Y = 65, W = 90; A.now = 'flat'; let bad = 0;
  await A.cmd(`forceload add ${X - 24} ${Z - W} ${X + 80} ${Z + W}`); await sleep(2000);
for (let d = 7; d >= 1; d--) await A.cmd(`fill ${X - 24} ${Y - d} ${Z - W} ${X + 80} ${Y - d} ${Z + W} ${d > 1 ? 'dirt' : 'grass_block'}`); for (const d of [3, 2, 1]) await A.cmd(`fill ${X + 8} ${Y - d} ${Z - W} ${X + 40} ${Y - d} ${Z + W} water`);
  const { body, bot } = await A.join(NAME, { world: 'flat', at: [X + 0.5, Y, Z + 0.5] }); const lines = [];
  const sk = require('../../worlds/minecraft/skills')(body, (s) => { lines.push(s); if (/night|bridg|overland/.test(s)) console.log('  ', s.slice(0, 170)); }, {}, () => {}, { botName: NAME });
  for (const g of ['diamond_pickaxe', 'cobblestone 64', 'cobblestone 64', 'bread 16', 'torch 16']) await A.raw(`give ${NAME} ${g}`); await sleep(800);
  const clock = (from) => { const t0 = Date.now(); bot.tod = () => Math.floor(from + (Date.now() - t0) / 50) % 24000; };
  const wetUnder = () => { const f = body.pos.floored(); return [-1, -2].some((d) => body.isWater(f.offset(0, d, 0))); };
  for (const [name, at] of [['dusk on the shore', X + 0.5], ['night on the bridge', X + 14.5], ['water under the beach', X + 60.5]]) {
    if (process.argv.slice(2).length && !process.argv.slice(2).some((a) => name.includes(a))) continue; const beach = at > X + 50; if (beach) await A.cmd(`fill ${X + 54} ${Y - 3} ${Z - 7} ${X + 67} ${Y - 3} ${Z + 7} water`);
    await A.cmd(`tp ${NAME} ${at} ${Y} ${Z + 0.5}`); if (at > X + 8 && !beach) { await A.cmd(`fill ${X + 7} ${Y - 1} ${Z} ${X + 15} ${Y - 1} ${Z} cobblestone`); await A.cmd(`tp ${NAME} ${at} ${Y} ${Z + 0.5}`); } await sleep(1200);
    clock(at > X + 8 ? 12900 : 11600); lines.length = 0;
    const run = (at > X + 8 ? sk.nightHold() : sk.walkOverland(X + 70, Z, 6, 90000)).catch((e) => e.message); let dug = false, wet = false; const t0 = Date.now();
    while (Date.now() - t0 < 32000) { await sleep(500); if (bot.tod() > 12400 && wetUnder() && Date.now() - t0 > 20000) wet = true; if (body.sealed() && !wetUnder()) dug = true; }
    clock(23400); const how = await Promise.race([run, sleep(40000).then(() => 'still going')]); const ok = dug && !wet; if (!ok) bad++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: sealed on land ${dug}, over water in the dark ${wet}; after morning: ${how ?? 'arrived'} at x+${Math.round(body.pos.x - X)}`);
    body.cancelled = 'next'; await sleep(1500); body.cancelled = null;
  }
  for (let d = 7; d >= 1; d--) await A.cmd(`fill ${X - 24} ${Y - d} ${Z - W} ${X + 80} ${Y - d} ${Z + W} air`); await A.cmd(`forceload remove ${X - 24} ${Z - W} ${X + 80} ${Z + W}`); await A.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('failed', e); process.exit(3); });
