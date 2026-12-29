// Async JSON write checks for telemetry.js and swarm.js (non-IPC mode).
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const T = require('../agent/telemetry');
const { createSwarm } = require('../agent/swarm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'async-json-test-'));
const telFile = path.join(dir, 'telemetry.json');
fs.writeFileSync(telFile, JSON.stringify({ seed: { calls: 1, ok: 1, fail: 0, ms: 10, failMs: 0, first: 1, last: 1, lastOk: 1, recent: [[1, 0]], errors: {}, lastError: '', culls: 0, culledUntil: 0, hours: {} } }));

(async () => {
  T.configure({ file: telFile, log: path.join(dir, 'none.log') });
  T.record('alpha', true, 120, '');
  T.record('beta', false, 70000, 'timeout 42');
  // One-second async flush interval + write completion
  await new Promise((r) => setTimeout(r, 1250));
  const diskTel = JSON.parse(fs.readFileSync(telFile, 'utf8'));
  assert.strictEqual(diskTel.seed.calls, 1);
  assert.strictEqual(diskTel.alpha.ok, 1);
  assert.strictEqual(diskTel.beta.fail, 1);
  assert.strictEqual(diskTel.beta.lastError, 'timeout N');

  // A record arriving during a slow write must be flushed after it, never overwritten by the older snapshot.
  const realWrite = fs.promises.writeFile;
  let releaseFirst, writes = 0;
  fs.promises.writeFile = async (...args) => {
    writes++;
    if (writes === 1) await new Promise((r) => { releaseFirst = r; });
    return realWrite(...args);
  };
  T.record('alpha', true, 20, '');
  const firstFlush = T.flush();
  while (!releaseFirst) await new Promise((r) => setTimeout(r, 5));
  T.record('alpha', false, 40, 'late update');
  await T.flush();
  releaseFirst();
  await firstFlush;
  for (let i = 0; i < 100 && writes < 2; i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 50));
  fs.promises.writeFile = realWrite;
  const orderedTel = JSON.parse(fs.readFileSync(telFile, 'utf8'));
  assert.strictEqual(writes, 2);
  assert.strictEqual(orderedTel.alpha.calls, 3);
  assert.strictEqual(orderedTel.alpha.fail, 1);
  assert.strictEqual(orderedTel.alpha.lastError, 'late update');

  // A synchronous shutdown flush must use its own temp file and invalidate the older async snapshot.
  let syncWrites = 0, releaseSyncRace;
  fs.promises.writeFile = async (...args) => {
    syncWrites++;
    if (syncWrites === 1) await new Promise((r) => { releaseSyncRace = r; });
    return realWrite(...args);
  };
  T.record('gamma', true, 10, '');
  const oldSnapshot = T.flush();
  while (!releaseSyncRace) await new Promise((r) => setTimeout(r, 5));
  T.record('gamma', false, 20, 'newer sync state');
  await T.flush();
  T.flushSync();
  releaseSyncRace();
  await oldSnapshot;
  await new Promise((r) => setTimeout(r, 30));
  fs.promises.writeFile = realWrite;
  const syncTel = JSON.parse(fs.readFileSync(telFile, 'utf8'));
  assert.strictEqual(syncTel.gamma.calls, 2);
  assert.strictEqual(syncTel.gamma.fail, 1);
  assert.strictEqual(syncTel.gamma.lastError, 'newer sync state');

  // Non-IPC swarm saveSoon async + updateBot async status + sync save() precedence
  const swDir = path.join(dir, 'swarm');
  fs.mkdirSync(swDir, { recursive: true });
  const sw = createSwarm({ rootDir: swDir, names: ['BotA', 'BotB'], ipc: false });
  sw.shared.tactics.earlyGear = 'shield';
  sw.saveSoon();
  await new Promise((r) => setTimeout(r, 1300));
  const diskSw = JSON.parse(fs.readFileSync(path.join(swDir, 'swarm.json'), 'utf8'));
  assert.strictEqual(diskSw.shared.tactics.earlyGear, 'shield');

  sw.updateBot('BotA', { connected: true, pos: { x: 1, y: 64, z: 2 } });
  await new Promise((r) => setTimeout(r, 250));
  const st = JSON.parse(fs.readFileSync(path.join(swDir, 'swarm-status.json'), 'utf8'));
  assert.strictEqual(st.bots.BotA.connected, true);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('ASYNC WRITES TEST PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
