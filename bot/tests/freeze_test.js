// The freeze catcher must name the function that blocks the loop.
const { watchFreezes } = require('../agent/freeze'), path = require('path'), os = require('os');
const file = path.join(os.tmpdir(), `freeze-test-${process.pid}.jsonl`);
function culpritSpin(ms) { const t = Date.now(); let x = 0; while (Date.now() - t < ms) x += Math.sqrt(x + 1); return x; }
let got = [];
const stop = watchFreezes({ file, ms: 600, onFreeze: (r) => got.push(r) });
setTimeout(() => culpritSpin(4000), 800);
setTimeout(async () => {
  const r = got[0], ok = got.length === 1 && r.ms > 3500 && r.ms < 5500 && r.samples.length >= 2 && r.samples.every((s) => s.some((f) => /^culpritSpin/.test(f))) && Number.isFinite(r.meter?.start?.externalMB) && Number.isFinite(r.meter?.start?.arrayBuffersMB);
  console.log(ok ? 'FREEZE TEST PASSED' : 'FREEZE TEST FAILED', JSON.stringify(got).slice(0, 600));
  await stop(); process.exit(ok ? 0 : 1);
}, 7000);
setInterval(() => {}, 1000);
