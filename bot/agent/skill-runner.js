// Runs one model-written skill in its own process under node --permission: no files, no network, no child processes.
// The only thing it can do is ask the parent, over stdin/stdout, to run one of the world's tools.
const rl = require('node:readline').createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const waiting = new Map(); let id = 0;
rl.on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result); return; }
  const call = (tool) => (args = {}) => new Promise((resolve, reject) => { waiting.set(++id, { resolve, reject }); send({ id, tool, args }); });
  const act = Object.fromEntries(m.tools.map((t) => [t, call(t)]));
  const AsyncFunction = (async () => {}).constructor;
  try {
    const out = await new AsyncFunction('act', 'args', 'log', m.code)(act, m.args, (x) => send({ log: String(x) }));
    send({ done: out === undefined ? 'finished' : JSON.stringify(out) });
  } catch (e) { send({ fail: e.message }); }
});
