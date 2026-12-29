// Several processes hammer shared swarm memory and claims at once. Nothing may be lost or torn.
const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const dir = process.env.SWARM_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-ipc-'));
const N = 4, WRITES = 40, CLAIMS = 30;
const names = Array.from({ length: N }, (_, i) => `Bot${i + 1}`);

if (process.env.SWARM_IPC_CHILD === '1') {
  process.env.SWARM_IPC = '1';
  const { createSwarm } = require('../agent/swarm');
  const me = process.env.BOT_NAME;
  const swarm = createSwarm({ rootDir: dir, names, log: () => {} , ipc: true });
  const id = names.indexOf(me);
  for (let i = 0; i < WRITES; i++) {
    swarm.shared.farmChests = [...(swarm.shared.farmChests || []).filter((c) => !(c.x === id && c.z === i)), { x: id, y: 64, z: i, dim: 'overworld', by: me, n: i }];
    swarm.noteReputation(`player${id}_${i}`, 1, 'gift');
    swarm.updateBot(me, { connected: true, dim: 'overworld', pos: { x: id, y: 64, z: i }, role: 'farmer', food: 20 });
    const key = `chest:${id}:${i}`;
    if (!swarm.claim(key, me, 60000)) { console.error('own claim failed', key); process.exit(2); }
  }
  let stolen = 0, got = 0;
  for (let i = 0; i < CLAIMS; i++) {
    const key = `race:${i}`;
    if (swarm.claim(key, me, 60000)) got++;
    if (swarm.isClaimedByOther(key, me) && swarm.claim(key, me, 60000)) stolen++;
  }
  swarm.save();
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'swarm.json'), 'utf8'));
  const mine = (disk.shared.farmChests || []).filter((c) => c.by === me).length;
  fs.writeFileSync(path.join(dir, `${me}.json`), JSON.stringify({ got, stolen, chests: WRITES, mine }));
  process.exit(stolen ? 3 : 0);
}

const kids = names.map((botName) => spawn(process.execPath, [__filename], {
  env: { ...process.env, SWARM_IPC: '1', SWARM_IPC_CHILD: '1', SWARM_DIR: dir, BOT_NAME: botName },
  stdio: ['ignore', 'pipe', 'pipe'],
}));
let left = kids.length, failed = 0;
const done = () => {
  if (--left) return;
  let swarm;
  try { swarm = JSON.parse(fs.readFileSync(path.join(dir, 'swarm.json'), 'utf8')); } catch (e) {
    console.log('SWARM IPC TEST FAILED torn swarm.json', e.message); process.exit(1);
  }
  const chests = swarm.shared?.farmChests || [];
  const missing = [];
  for (let id = 0; id < N; id++) for (let i = 0; i < WRITES; i++) {
    if (!chests.some((c) => c.x === id && c.z === i && c.by === names[id])) missing.push(`${names[id]}:${i}`);
  }
  const reps = swarm.shared?.reputations || {};
  let missingRep = 0;
  for (let id = 0; id < N; id++) for (let i = 0; i < WRITES; i++) if (!reps[`player${id}_${i}`]) missingRep++;
  let ipc;
  try { ipc = JSON.parse(fs.readFileSync(path.join(dir, 'swarm-ipc.json'), 'utf8')); } catch (e) {
    console.log('SWARM IPC TEST FAILED torn swarm-ipc.json', e.message); process.exit(1);
  }
  const race = Object.entries(ipc.claims || {}).filter(([k]) => k.startsWith('race:'));
  const owners = {};
  for (const [k, c] of race) owners[k] = c.bot;
  const multi = race.filter(([, c]) => !c.bot);
  const childReports = names.map((n) => JSON.parse(fs.readFileSync(path.join(dir, `${n}.json`), 'utf8')));
  const stolen = childReports.reduce((s, r) => s + r.stolen, 0);
  const ok = !failed && missing.length === 0 && missingRep === 0 && race.length === CLAIMS && stolen === 0 && multi.length === 0;
  console.log(`chests ${chests.length}/${N * WRITES} missing=${missing.length} missingRep=${missingRep} raceClaims=${race.length}/${CLAIMS} stolen=${stolen} failedKids=${failed}`);
  if (missing.length) console.log('missing chests', missing.slice(0, 8).join(','));
  console.log(ok ? 'SWARM IPC TEST PASSED' : 'SWARM IPC TEST FAILED');
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  process.exit(ok ? 0 : 1);
};
for (const k of kids) {
  k.stderr.on('data', (d) => process.stderr.write(d));
  k.on('exit', (c) => { if (c) failed++; done(); });
}
