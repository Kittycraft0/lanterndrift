// Talks to the local model (llama-server, OpenAI-compatible). Knows nothing about any task.
const URL_ = process.env.BRAIN_URL || 'http://127.0.0.1:8080';
const MUST_BE = /Huihui-Qwen4-35B-A3B-abliterated/i;

class Brain {
  constructor(log) { this.log = log; this.verified = false; this.active = false; this.activeTag = null; this.queue = []; }
  get busy() { return this.active || this.queue.length > 0; }

  _drain() {
    if (this.active || !this.queue.length) return;
    const job = this.queue.shift();
    this.active = true; this.activeTag = job.tag;
    Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => {
      this.active = false; this.activeTag = null; this._drain();
    });
  }

  _enqueue(prio, fn, { dropIfPending = null } = {}) {
    if (dropIfPending && (this.activeTag === dropIfPending || this.queue.some((j) => j.tag === dropIfPending))) {
      return Promise.resolve(null);
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ prio, tag: dropIfPending, fn, resolve, reject });
      this.queue.sort((a, b) => a.prio - b.prio);
      this._drain();
    });
  }

  // Only ever use the intended model: the server reports the file it loaded.
  async verify() {
    if (this.verified) return;
    const p = await (await fetch(`${URL_}/props`, { signal: AbortSignal.timeout(5000) })).json();
    if (!MUST_BE.test(p.model_path || '')) throw new Error(`wrong model loaded: ${p.model_path}`);
    this.verified = true;
    this.log(`brain: ${p.model_path.split(/[\\/]/).pop()}`);
  }

  async _chat(body, timeoutMs = 180000, prio = 1, opts = {}) {
    return this._enqueue(prio, async () => {
      await this.verify();
      const t0 = Date.now();
      const res = await fetch(`${URL_}/v1/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({ model: 'qwen4', top_k: 20, min_p: 0, cache_prompt: true, chat_template_kwargs: { enable_thinking: false }, ...body }),
      });
      if (!res.ok) { this.verified = false; throw new Error(`model server ${res.status}: ${(await res.text()).slice(0, 200)}`); }
      const j = await res.json();
      return { j, sec: (Date.now() - t0) / 1000, msg: j.choices?.[0]?.message || {}, timings: j.timings || {} };
    }, opts);
  }

  // Returns { name, args, why } or throws.
  async decide({ system, user, tools, timeoutMs = 240000, retry = false }) {
    const { msg: m, sec, timings: t } = await this._chat({
      max_tokens: retry ? 300 : 450, temperature: retry ? 0.3 : 0.7, top_p: 0.8,
      tool_choice: 'required', parallel_tool_calls: false,
      messages: [{ role: 'system', content: system }, { role: 'user', content: retry ? `${user}\n\nReply with exactly one tool call and no other text.` : user }],
      tools: tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } })),
    }, timeoutMs, 1);
    const c = m.tool_calls?.[0]?.function;
    this.log(`brain: ${sec.toFixed(0)}s, prompt ${t.prompt_n ?? '?'} at ${(t.prompt_per_second || 0).toFixed(0)}/s, output ${t.predicted_n ?? '?'} at ${(t.predicted_per_second || 0).toFixed(1)}/s`);
    if (!c) {
      const txt = m.content || '', k = txt.match(/\{\s*"name"\s*:\s*"(\w+)"[\s\S]*?"arguments"\s*:\s*(\{[\s\S]*?\})\s*\}/);
      if (k && tools.some((x) => x.name === k[1])) { try { const a = JSON.parse(k[2]); const why = a.why || ''; delete a.why; return { name: k[1], args: a, why }; } catch (_) {} }
      if (!retry) { this.log(`brain: answered in text, asking again (${txt.slice(0, 80).replace(/\s+/g, ' ')})`); return this.decide({ system, user, tools, timeoutMs, retry: true }); }
      throw new Error(`no tool call: ${txt.slice(0, 120)}`);
    }
    const args = JSON.parse(c.arguments || '{}');
    const why = args.why || ''; delete args.why;
    return { name: c.name, args, why };
  }

  // Background self-reflection: queues behind chat & decide, drops duplicate queued reflections.
  async reflect({ system, user, timeoutMs = 180000 }) {
    const res = await this._chat({
      max_tokens: 340, temperature: 0.4, top_p: 0.85,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }, timeoutMs, 2, { dropIfPending: 'reflect' });
    if (!res) return null;
    const { msg: m, sec, timings: t } = res;
    this.log(`brain[reflect]: ${sec.toFixed(0)}s, prompt ${t.prompt_n ?? '?'} at ${(t.prompt_per_second || 0).toFixed(0)}/s, output ${t.predicted_n ?? '?'} at ${(t.predicted_per_second || 0).toFixed(1)}/s`);
    const txt = String(m.content || '').trim(), match = txt.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const o = JSON.parse(match[0]);
        const pol = (o.policy && typeof o.policy === 'object' && !Array.isArray(o.policy) && o.policy)
          || (o.tactic && typeof o.tactic === 'object' && !Array.isArray(o.tactic) && o.tactic)
          || {};
        const norm = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
        return {
          thought: norm(o.thought, 260),
          lesson: norm(o.lesson, 220),
          lessonContext: String(o.lessonContext || '').replace(/[^a-z0-9_:-]/gi, '').slice(0, 40),
          replaceRule: Number.isInteger(o.replaceRule) ? o.replaceRule : null,
          policy: pol,
          tactic: pol,
          hypothesis: norm(o.hypothesis, 180),
          chat: norm(o.chat, 140),
        };
      } catch (_) {}
    }
    const clean = txt.replace(/\s+/g, ' ').trim();
    return clean ? { thought: clean.slice(0, 220), lesson: '', lessonContext: '', replaceRule: null, policy: {}, tactic: {}, hypothesis: '', chat: '' } : null;
  }

  // Short conversational reply in game chat (highest priority in queue).
  async quickReply({ system, user, timeoutMs = 90000 }) {
    const res = await this._chat({
      max_tokens: 80, temperature: 0.6, top_p: 0.85,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }, timeoutMs, 0);
    if (!res) return null;
    return String(res.msg.content || '').replace(/\s+/g, ' ').trim().slice(0, 140) || null;
  }
}
module.exports = { Brain };
