// A freeze that never ends: the catcher writes the stack down and ends the process.
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frz-')), file = path.join(dir, 'f.jsonl'), log = path.join(dir, 'l.log');
const code = `require(${JSON.stringify(path.join(__dirname, '../agent/freeze'))}).watchFreezes({ file: ${JSON.stringify(file)}, log: ${JSON.stringify(log)}, ms: 500, killMs: 12000 }); setTimeout(async function foreverSpin() { for (;;) await null; }, 700); setInterval(() => {}, 1000);`;
const t = Date.now(), r = spawnSync(process.execPath, ['-e', code], { timeout: 40000 }), sec = (Date.now() - t) / 1000;
const recs = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse) : [], l = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
const ok = sec < 25 && !r.error && recs.some((x) => x.unfinished && x.samples.flat().some((f) => /foreverSpin/.test(f))) && recs.some((x) => x.killed) && /ending the process/.test(l);
console.log(`ended after ${sec.toFixed(1)}s; ${recs.length} records; ${l.trim().slice(0, 160)}`);
console.log(ok ? 'FREEZE KILL TEST PASSED' : 'FREEZE KILL TEST FAILED'); process.exit(ok ? 0 : 1);
