// A general agent: observe -> the model picks one tool -> run it -> remember what happened -> repeat.
// Nothing here knows about Minecraft. A "world" plugs a task in:
//   { name, guide, goal, tools:[{name,description,parameters,run(args)}], ready(), observe(), suggest()?, cancel(why)?, unstick()? }
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const T = require('./telemetry');
const MODEL = global.__modelRest || (global.__modelRest = { fails: 0, restUntil: 0 }); // shared by all bots: one model serves them
function restModel(e, log) {
  if (!/timeout|aborted|no answer/i.test(String(e?.message)) || Date.now() < MODEL.restUntil) return;
  const min = Math.min(60, 10 * 2 ** MODEL.fails++); MODEL.restUntil = Date.now() + min * 60000;
  log(`  model too slow to answer: not asked again for ${min} min`); T.record('agent.modelRest', true, 0, `${min} min`);
}
const { VALID_CONTEXTS } = require('./swarm');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const S = (props, required = Object.keys(props)) => ({ type: 'object', properties: props, required });
const str = (description) => ({ type: 'string', description });

class Agent {
  constructor({ brain, world, dir, log, swarm = null, botName = null }) {
    Object.assign(this, { brain, world, log, swarm, botName: botName || world.botName || world.name });
    this.file = path.join(dir, `${world.name}-agent.json`);
    this.state = { goal: world.goal, notes: [], history: [], skills: {}, reflections: [], playbook: {}, episodes: [], experiments: { active: null, history: [] }, playbookMigrated: false, steps: 0 };
    try { Object.assign(this.state, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch (_) {}
    this.state.reflections ||= []; this.state.playbook ||= {}; this.state.episodes ||= [];
    this.state.experiments ||= { active: null, history: [] }; this.state.experiments.history ||= [];
    if (!this.state.playbookMigrated) {
      this.state.notes = [];
      this.state.reflections = [];
      this.state.playbookMigrated = true;
      this.save();
      this.log('[learn] migrated to context-scoped playbook & experiment loop');
    }
    this.hive = swarm ? swarm.hive : this.state;
    this.hiveSave = () => (swarm ? swarm.saveSoon() : this.save());
    for (const k of Object.keys(this.hive.playbook || {})) if (!VALID_CONTEXTS.has(k)) delete this.hive.playbook[k];
    this.reflecting = false; this.lastReflectAt = 0; this.lastEpisodeReflectAt = 0; this.lastReflectStep = -1;
    this.unreflectedDeaths = 0; this.pendingEpisode = null; this.queuedEpisode = null; this.lastReflectedEpisodeId = null; this.lastChats = [];
    world.onEpisodeEnd?.((ep) => this._onEpisodeEnd(ep));
    const WHY = { why: str('one short sentence: why this now') };
    this.worldTools = world.tools;
    this.tools = [...world.tools, ...this.coreTools().filter((t) => !(world.coreToolsOff || []).includes(t.name))].map((t) => ({ ...t, parameters: { ...t.parameters, properties: { ...t.parameters.properties, ...WHY } } }));
    world.setChatHandler?.((who, text) => {
      void (async () => {
        try {
          const status = world.statusLine?.() || '';
          const lastEp = (this.hive.episodes || []).slice(-1)[0];
          const lastRef = (this.hive.reflections || []).slice(-1)[0]?.thought || '';
          const lastSpoke = this.swarm?.recentSpoke()?.text || '';
          const swarmStat = this.swarm?.size > 1 ? this.swarm.statusSummary() : '';
          let reply = await this.brain.quickReply({
            system: `You are ${this.botName}, an autonomous Minecraft agent speaking briefly in game chat. Reply in one short friendly sentence (<=130 chars, no slash commands, no newlines) grounded ONLY in current status and recent factual events.`,
            user: [
              `Player ${who} said: "${text}"`,
              `Current status (${this.botName}): ${status}`,
              swarmStat && `Swarm:\n${swarmStat}`,
              lastSpoke && `Recent bot chat: ${lastSpoke}`,
              lastRef && `Latest reflection: ${lastRef}`,
              lastEp && `Last ended episode (${lastEp.bot || this.botName}): life #${lastEp.life}, ${lastEp.cause} in ${lastEp.dim}`,
            ].filter(Boolean).join('\n'),
          });
          if (!reply) reply = status;
          if (reply) world.say?.(reply, { force: true, reply: true });
        } catch (e) { this.log(`chat reply failed: ${e.message}`); }
      })();
    });
  }
  save() { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.state, null, 1)); fs.renameSync(this.file + '.tmp', this.file); }

  coreTools() {
    const st = this.state;
    return [
      { name: 'note', description: 'Remember a lesson or fact for good (kept across restarts).', parameters: S({ text: str('the lesson') }),
        run: ({ text }) => { if (!st.notes.includes(text)) st.notes.push(String(text).slice(0, 220)); st.notes = st.notes.slice(-25); return 'noted'; } },
      { name: 'write_skill', description: `Save a new reusable skill as JavaScript (body of an async function with "act", "args", "log"). act.<tool>({...}) runs any of these and returns its result text, throwing on failure: ${this.worldTools.map((t) => t.name).join(', ')}. Use when the same sequence is needed repeatedly.`,
        parameters: S({ name: str('snake_case name'), description: str('what it does'), code: str('e.g. await act.obtain({item:"torch",count:16}); return "ok";') }),
        run: ({ name, description, code }) => { st.skills[name] = { description, code, ok: 0, fail: 0 }; return `saved skill ${name}; use run_skill to try it`; } },
      { name: 'run_skill', description: 'Run a saved skill.', parameters: S({ name: str('skill name'), args: { type: 'object', description: 'optional arguments' } }, ['name']),
        run: async ({ name, args }) => {
          const sk = st.skills[name]; if (!sk) throw new Error(`no skill "${name}". Saved: ${Object.keys(st.skills).join(', ') || 'none'}`);
          try { const r = await this.runCode(sk.code, args || {}); sk.ok++; return r; } catch (e) { sk.fail++; throw e; }
        } },
    ];
  }

  runCode(code, args) {
    return new Promise((resolve, reject) => {
      const runner = path.join(__dirname, 'skill-runner.js');
      const p = spawn(process.execPath, ['--permission', `--allow-fs-read=${runner}`, runner], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: {} });
      const t = setTimeout(() => { p.kill(); reject(new Error('skill took over 15 minutes')); }, 900000);
      const end = (f, v) => { clearTimeout(t); p.kill(); f(v); };
      require('readline').createInterface({ input: p.stdout }).on('line', async (line) => {
        let m; try { m = JSON.parse(line); } catch (_) { return; }
        if (m.log) this.log(`skill: ${m.log}`);
        if (m.done !== undefined) return end(resolve, m.done);
        if (m.fail !== undefined) return end(reject, new Error(m.fail));
        if (m.tool) {
          const tool = this.worldTools.find((x) => x.name === m.tool);
          try { p.stdin.write(JSON.stringify({ id: m.id, result: tool ? await tool.run(m.args || {}) : null }) + '\n'); }
          catch (e) { try { p.stdin.write(JSON.stringify({ id: m.id, error: e.message }) + '\n'); } catch (_) {} }
        }
      });
      p.stdin.on('error', () => {});
      p.on('exit', () => end(reject, new Error('skill process ended early')));
      p.stdin.write(JSON.stringify({ code, args, tools: this.worldTools.map((x) => x.name) }) + '\n');
    });
  }

  _tokSet(s) {
    return new Set(String(s || '').toLowerCase().match(/[a-z0-9_]{3,}/g) || []);
  }
  _jaccard(a, b) {
    const sa = this._tokSet(a), sb = this._tokSet(b);
    if (!sa.size || !sb.size) return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase() ? 1 : 0;
    let hit = 0;
    for (const x of sa) if (sb.has(x)) hit++;
    return hit / (sa.size + sb.size - hit);
  }
  _playbookFor(ctx) {
    const pb = this.hive.playbook || {}, key = VALID_CONTEXTS.has(ctx) ? ctx : 'general';
    const out = [...(pb[key] || []).slice(0, 3)];
    if (key !== 'general') for (const r of (pb.general || []).slice(0, 2)) out.push(r);
    return out;
  }
  _upsertLesson(ctx, rule, replaceIdx, fallbackCtx = 'general') {
    const text = String(rule || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (text.length < 12) return false;
    const raw = String(ctx || '').replace(/[^a-z0-9_:-]/gi, '');
    const key = VALID_CONTEXTS.has(raw) ? raw : (VALID_CONTEXTS.has(fallbackCtx) ? fallbackCtx : 'general');
    const pb = (this.hive.playbook ||= {});
    const list = (pb[key] ||= []);
    if (Number.isInteger(replaceIdx) && replaceIdx >= 0 && replaceIdx < list.length) {
      list[replaceIdx] = text;
    } else {
      if (list.some((r) => this._jaccard(r, text) >= 0.65)) return false;
      list.push(text);
      if (list.length > 3) list.splice(0, list.length - 3);
    }
    const keys = Object.keys(pb);
    while (keys.reduce((a, k) => a + (pb[k]?.length || 0), 0) > 15) {
      const drop = keys.find((k) => k !== key && k !== 'general' && pb[k]?.length) || keys.find((k) => pb[k]?.length > 1);
      if (!drop) break;
      pb[drop].shift();
      if (!pb[drop].length) delete pb[drop];
    }
    return true;
  }
  _evaluateExperiment(ep) {
    const exps = (this.hive.experiments ||= { active: null, history: [] });
    const exp = exps.active;
    if (!exp || !ep) return false;
    if (ep.assisted) {
      this.log(`[learn] skipping assisted episode life #${ep.life} from experiment scoring`);
      return false;
    }
    const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const finish = (improved, reason = '') => {
      const baseAvg = avg(exp.baselineScores), trialAvg = avg(exp.trialScores);
      const outcome = improved ? 'kept' : 'reverted';
      if (!improved) {
        this.world.setPolicy?.({ [exp.key]: exp.from });
        this.log(`[learn:${reason ? `expire:` : ''}revert] ${exp.key} ${exp.to} -> ${exp.from} (score ${baseAvg.toFixed(1)} -> ${trialAvg.toFixed(1)}; ${reason || exp.hypothesis || 'no gain'})`);
      } else {
        this.log(`[learn:${reason ? `expire:` : ''}keep] ${exp.key}=${exp.to} (score ${baseAvg.toFixed(1)} -> ${trialAvg.toFixed(1)}; ${reason || exp.hypothesis || 'improved'})`);
      }
      exps.history.push({
        key: exp.key, from: exp.from, to: exp.to, context: exp.context, hypothesis: exp.hypothesis || '',
        baseAvg: Math.round(baseAvg * 10) / 10, trialAvg: Math.round(trialAvg * 10) / 10,
        outcome, at: new Date().toISOString(),
      });
      exps.history = exps.history.slice(-12);
      exps.active = null;
      return true;
    };
    const matches = !exp.context || exp.context === 'general' || ep.context === exp.context
      || (Array.isArray(exp.contexts) && exp.contexts.includes(ep.context));
    if (!matches) {
      exp.unmatched = (exp.unmatched || 0) + 1;
      const ageMs = Date.now() - Date.parse(exp.startedAt || 0);
      if (ageMs > 3 * 3600000 || exp.unmatched >= 12) {
        const baseAvg = avg(exp.baselineScores), trialAvg = avg(exp.trialScores), n = exp.trialScores.length;
        return finish(n >= 2 && (baseAvg > 0 ? trialAvg > baseAvg + 2 : trialAvg >= 15), 'stale timeout');
      }
      return false;
    }
    exp.trialScores.push(Number(ep.score) || 0);
    const baseAvg = avg(exp.baselineScores), trialAvg = avg(exp.trialScores), n = exp.trialScores.length;
    if (n < 3 && !(n >= 2 && baseAvg > 0 && trialAvg < baseAvg * 0.5)) return false;
    const improved = baseAvg > 0 ? trialAvg > baseAvg + 2 : trialAvg >= 15;
    return finish(improved);
  }
  _maybeStartExperiment(policyPatch, hypothesis, fallbackCtx) {
    const exps = (this.hive.experiments ||= { active: null, history: [] });
    if (exps.active || !policyPatch || typeof policyPatch !== 'object' || !this.world.setPolicy) return false;
    for (const [k, v] of Object.entries(policyPatch)) {
      const res = this.world.setPolicy({ [k]: v });
      const ch = res?.changed?.[0];
      if (!ch) continue;
      const ctx = (ch.contexts && ch.contexts.includes(fallbackCtx) ? fallbackCtx : ch.contexts?.[0]) || (VALID_CONTEXTS.has(fallbackCtx) ? fallbackCtx : 'general');
      const baseEps = (this.hive.episodes || []).filter((e) => !e.assisted && (!ch.contexts?.length || ch.contexts.includes(e.context))).slice(-3);
      const baselineScores = baseEps.map((e) => Number(e.score) || 0);
      exps.active = {
        key: ch.key, from: ch.from, to: ch.to, context: ctx, contexts: ch.contexts || [ctx],
        hypothesis: String(hypothesis || '').slice(0, 160),
        baselineScores, trialScores: [], unmatched: 0, startedAt: new Date().toISOString(),
      };
      this.log(`[learn:try] ${ch.key}: ${JSON.stringify(ch.from)} -> ${JSON.stringify(ch.to)} (context ${ctx}; baseline ${baselineScores.join(',') || 'none'}; ${hypothesis || 'testing'})`);
      return true;
    }
    return false;
  }
  _onEpisodeEnd(ep) {
    if (!ep) return;
    const eps = (this.hive.episodes ||= []);
    eps.push({
      bot: ep.bot || this.botName, id: ep.id, at: ep.at, life: ep.life, context: VALID_CONTEXTS.has(ep.context) ? ep.context : 'general',
      dim: ep.dim, phase: ep.phase || ep.doing || '', cause: ep.cause || 'unknown',
      score: Number(ep.score) || 0, milestones: (ep.milestones || []).slice(-5),
      durationSec: ep.durationSec ?? null, assisted: !!ep.assisted,
    });
    const maxEps = this.swarm && this.swarm.size > 1 ? 25 : 15;
    if (eps.length > maxEps) eps.splice(0, eps.length - maxEps);
    const expConcluded = this._evaluateExperiment(ep);
    const epTask = { ...ep, bot: ep.bot || this.botName, _expConcluded: expConcluded };
    this.pendingEpisode = epTask;
    this.hiveSave();
    setTimeout(() => {
      if (this.pendingEpisode === epTask) {
        this.pendingEpisode = null;
        void this.maybeReflect('episode_end', epTask);
      }
    }, 2000).unref?.();
  }

  system() {
    return `You are an autonomous agent. Each turn, call exactly one tool that moves the goal forward. You act alone and continuously.\n\n${this.world.guide}`;
  }
  prompt(obs, suggestion) {
    const st = this.state;
    const ctx = this.world.contextKey?.() || 'general';
    const rules = [...this._playbookFor(ctx), ...st.notes.slice(-6)];
    const skills = Object.entries(st.skills).map(([n, s]) => `${n}: ${s.description} (${s.ok} ok, ${s.fail} failed)`).join('\n');
    return [`GOAL: ${st.goal}`,
      rules.length && `PLAYBOOK & NOTES (${ctx}):\n- ${rules.join('\n- ')}`,
      skills && `YOUR SKILLS:\n${skills}`,
      st.history.length && `LAST ACTIONS (oldest first):\n${st.history.slice(-10).map((h) => `${h.ok ? 'OK  ' : 'FAIL'} ${h.call} -> ${h.result}`).join('\n')}`,
      `NOW:\n${obs}`,
      (() => { const w = T.report(6, 'step.').filter((r) => r.lostMin >= 10 && r.recentPct < 50); return w.length && `COSTLY STEPS THAT RARELY WORK (avoid unless something has changed):\n${w.map((r) => `- ${r.key.slice(5)}: ${r.recentPct}% of recent tries worked, ${r.lostMin} min lost${r.culled ? ', the plan is skipping it for now' : ''}; usual failure: ${r.topError}`).join('\n')}`; })(),
      suggestion && `SUGGESTED NEXT STEP: ${suggestion.name} ${JSON.stringify(suggestion.args)} (${suggestion.why}). This plan is usually right: follow it unless what you see, your notes or repeated failures give a concrete reason to do something else. If the same thing keeps failing, try a different approach or write a skill.`,
    ].filter(Boolean).join('\n\n');
  }

  async maybeReflect(mode = 'checkpoint', episode = null) {
    if (mode === 'death') mode = 'episode_end';
    if (mode === 'periodic') mode = 'checkpoint';
    const now = Date.now(), rs = this.swarm || this;
    if (mode === 'episode_end') {
      if (!episode || episode.id === rs.lastReflectedEpisodeId) return;
      const expDone = !!episode._expConcluded, score = Number(episode.score) || 0, dur = Number(episode.durationSec) || 0;
      const since = now - (rs.lastReflectAt || 0);
      if (rs.lastReflectAt && since < 300000 && !expDone && score < 50) { rs.unreflectedDeaths = (rs.unreflectedDeaths || 0) + 1; return; }
      if (!expDone && score < 20 && dur < 180 && (rs.unreflectedDeaths || 0) < 4 && (!rs.lastReflectAt || since < 1800000)) { rs.unreflectedDeaths = (rs.unreflectedDeaths || 0) + 1; return; }
      if (rs.reflecting) { rs.queuedEpisode = episode; return; }
      rs.lastReflectedEpisodeId = episode.id;
    } else {
      if (rs.reflecting || this.brain.busy) return;
      if (now - rs.lastReflectAt < 480000 || this.state.steps <= this.lastReflectStep) return;
    }
    rs.reflecting = true; rs.lastReflectAt = now; rs.unreflectedDeaths = 0; this.lastReflectStep = this.state.steps;
    try {
      const st = this.state, hive = this.hive;
      const rawCtx = episode?.context || this.world.contextKey?.() || 'general';
      const ctx = VALID_CONTEXTS.has(rawCtx) ? rawCtx : 'general';
      const pbLines = [
        ...(hive.playbook?.[ctx] || []).map((r, i) => `[${i}] ${r}`),
        ...(ctx !== 'general' ? (hive.playbook?.general || []).map((r) => `[general] ${r}`) : []),
      ];
      const expActive = hive.experiments?.active;
      const expHist = (hive.experiments?.history || []).slice(-5);
      const expLines = [
        expActive && `ACTIVE EXPERIMENT: ${expActive.key}: ${JSON.stringify(expActive.from)} -> ${JSON.stringify(expActive.to)} (${expActive.context}; baseline [${expActive.baselineScores.join(',')}], trials [${expActive.trialScores.join(',')}]; hypothesis: ${expActive.hypothesis})`,
        ...expHist.map((x) => `${x.outcome.toUpperCase()}: ${x.key} ${JSON.stringify(x.from)} -> ${JSON.stringify(x.to)} (${x.context}; score ${x.baseAvg} -> ${x.trialAvg}; ${x.hypothesis})`),
      ].filter(Boolean);
      const epLines = (hive.episodes || []).slice(-8).map((e) => `- [${e.bot || this.botName}] life #${e.life} | ${e.durationSec != null ? `${e.durationSec}s` : '?s'} | dim=${e.dim} | phase=${e.phase || '?'} | cause=${e.cause} | score=${e.score}${e.milestones?.length ? ` | progress=${e.milestones.join(',')}` : ''}`);
      const fmtRecent = (pfx) => (T.recentReport ? T.recentReport(4, pfx) : []).map((r) => `- ${r.key.slice(pfx.length)}: ${r.recentFails}/${r.recentCalls} recent failed (${r.recentPct}% ok, ${r.recentFailMin}m lost)${r.culled ? ' [culled]' : ''}; err: ${r.lastError}`).join('\n');
      const snapshot = this.world.reflectSnapshot ? this.world.reflectSnapshot(mode, episode) : (this.world.reflectContext ? this.world.reflectContext(mode) : '');
      const swarmStat = this.swarm && this.swarm.size > 1 ? this.swarm.statusSummary() : '';
      const epoch0 = this.world.stateEpoch?.() || '';
      const system = mode === 'episode_end'
        ? 'You run a factual hivemind postmortem strictly for ENDED EPISODE. Diagnose ONLY its exact dimension, phase, cause, pre-death gear, progress achieved, and final events. NEVER describe a fresh post-respawn empty inventory or next-life night as what caused this ended episode. lessonContext MUST be one of overworld_early, overworld_deep, the_nether, the_end, general. If ACTIVE EXPERIMENT is present, set "policy": {} and do NOT claim any policy change in "chat". Reply ONLY with compact JSON: {"thought":"1-2 crisp factual sentences about ENDED EPISODE","lesson":"short actionable rule <=150 chars or empty string","lessonContext":"<valid context>","replaceRule":null,"policy":{},"hypothesis":"short why this single policy change should improve score","chat":"short factual update <=130 chars about what ended this life and what changes next"}.'
        : 'You do a brief live check-in on an ALIVE episode. lessonContext MUST be one of overworld_early, overworld_deep, the_nether, the_end, general. If ACTIVE EXPERIMENT is present, set "policy": {} and do NOT claim any policy change in "chat". Set chat to "" unless there is a useful new progress or risk update. Reply ONLY with compact JSON: {"thought":"1-2 short factual sentences","lesson":"short actionable rule <=150 chars or empty string","lessonContext":"<valid context>","replaceRule":null,"policy":{},"hypothesis":"short reason if changing one allowed policy knob","chat":"optional <=130 chars progress update or empty string"}.';
      const user = [
        `GOAL: ${st.goal}`,
        snapshot && `${mode === 'episode_end' ? `ENDED EPISODE (${episode?.bot || this.botName})` : `LIVE STATUS (${this.botName})`}:\n${snapshot}`,
        swarmStat && `SWARM LIVE STATUS:\n${swarmStat}`,
        pbLines.length && `PLAYBOOK FOR ${ctx} (indexes 0..2 can be replaced via replaceRule):\n${pbLines.join('\n')}`,
        epLines.length && `RECENT EPISODES:\n${epLines.join('\n')}`,
        mode === 'checkpoint' && st.history.length && `RECENT ACTIONS (oldest first):\n${st.history.slice(-6).map((h) => `${h.ok ? 'OK  ' : 'FAIL'} ${h.call} -> ${h.result}`).join('\n')}`,
        expLines.length && `EXPERIMENTS:\n${expLines.join('\n')}`,
        (() => { const s = fmtRecent('step.'), k = fmtRecent('skill.'); return [s && `RECENT BOTTLENECKS STEPS (2h):\n${s}`, k && `RECENT BOTTLENECKS SKILLS (2h):\n${k}`].filter(Boolean).join('\n\n'); })(),
      ].filter(Boolean).join('\n\n');
      const r = await this.brain.reflect({ system, user });
      if (!r || !r.thought) return;
      if (r.lesson && this._upsertLesson(r.lessonContext, r.lesson, r.replaceRule, ctx)) this.log(`[reflect:lesson:${VALID_CONTEXTS.has(r.lessonContext) ? r.lessonContext : ctx}] ${r.lesson}`);
      const applied = this._maybeStartExperiment(r.policy, r.hypothesis, ctx);
      const epoch1 = this.world.stateEpoch?.() || '';
      const chatBadEpoch = mode === 'checkpoint' && epoch0 && epoch1 && epoch0 !== epoch1;
      const chatBadDeath = mode === 'checkpoint' && /\b(died|respawned|dead)\b/i.test(r.chat || '');
      const chatBadPol = !applied && /\b(switch|rais|lower|revert|chang|set).*(policy|fightMargin|earlyGear|blazeMinHealth|blazeApproach|portalPrep|spawnEscape|recoverRisk|lavaMargin|extraFood|\bfast\b|\bshield\b|iron_first)\b/i.test(r.chat || '');
      const chatDup = r.chat && rs.lastChats.some((c) => this._jaccard(c, r.chat) >= 0.65);
      const chatOut = (r.chat && !chatBadEpoch && !chatBadDeath && !chatBadPol && !chatDup) ? r.chat : '';
      if (chatOut) { rs.lastChats.push(chatOut); rs.lastChats = rs.lastChats.slice(-5); }
      this.log(`[reflect:${mode}] ${r.thought}${r.chat && !chatOut ? ' (chat suppressed)' : ''}`);
      hive.reflections.push({ at: new Date().toISOString(), bot: episode?.bot || this.botName, trigger: mode, context: ctx, episodeId: episode?.id || null, thought: r.thought.slice(0, 260), lesson: r.lesson || '', policy: applied ? r.policy : {}, chat: chatOut });
      if (hive.reflections.length > 20) hive.reflections.splice(0, hive.reflections.length - 20);
      this.hiveSave();
      this.world.onReflection?.({ ...r, chat: chatOut }, { mode, episode, stale: !chatOut && !!r.chat });
    } catch (e) { this.log(`reflect failed: ${e.message}`); }
    finally {
      rs.reflecting = false;
      if (rs.queuedEpisode) {
        const q = rs.queuedEpisode; rs.queuedEpisode = null;
        setTimeout(() => void this.maybeReflect('episode_end', q), 1000).unref?.();
      }
    }
  }

  async run() {
    const st = this.state;
    for (;;) {
      await this.world.ready();
      let suggestion = null, pick = null, by = 'model';
      // Spin guard: a step that keeps ending in a second or two (go_to_surface failed 243 times in a row in 19 h, each
      // failure handing the turn to the model for 20-60 s of GPU) is rested, with the rest doubling each time, and the
      // plan's next rule gets the turn instead.
      this.blocked ||= new Map(); this.spin ||= new Map(); this.lastModelAt ||= 0;
      const keyOf = (p) => 'step.' + T.keyOf(p.name, p.args);
      const isBlocked = (p) => (this.blocked.get(keyOf(p)) || 0) > Date.now();
      try { suggestion = await this.world.suggest?.(this.blocked); } catch (e) { this.log(`suggest failed: ${e.message}`); }
      if (suggestion && !suggestion.must && isBlocked(suggestion)) suggestion = null; // must: the only thing to do there, failed or not
      // A planned step runs straight away: the model is slow, the plan is usually right. The model takes over when the
      // plan has failed twice in a row at the same step, when a player speaks, or when there is no plan.
      // The same call, arguments and all: by name alone, two failed obtains of one item sent every other obtain to the model.
      const tail = (p) => { const c = `${p.name}(${JSON.stringify(p.args).slice(0, 160)})`; let k = 0; for (const h of [...st.history].reverse()) { if (/you died/.test(String(h.result || ''))) break; if (h.call !== c || h.ok) break; k++; } return k; };
      // An answer that came in while the bot was working: used if the plan is still failing, thrown away otherwise.
      const slot = this.modelSlot;
      if (slot?.done) {
        this.modelSlot = null;
        const last = st.history[st.history.length - 1], failing = !suggestion || !last || !last.ok || last.call === 'unstick()';
        if (slot.pick && failing && Date.now() - slot.at < 240000) { pick = slot.pick; by = 'model'; }
        T.record('agent.modelBackground', !!slot.pick, Date.now() - slot.at, slot.pick ? (failing ? 'used' : 'not needed') : slot.err);
      }
      if (pick) { /* the model's answer */ } else if (suggestion?.auto && (suggestion.must || tail(suggestion) < 2) && !this.world.wantsModel?.()) { pick = suggestion; by = 'plan'; }
      // At most one model decision every 3 minutes unless a player speaks: the model answered the same failing step
      // 700 times in a day for one bot, keeping the GPU busy for nothing.
      // Answers that never come cost 4 minutes of processor each, for every bot: after a timeout nobody asks for 10 minutes, then 20, 40.
      else if (!this.world.wantsModel?.() && (Date.now() - this.lastModelAt < 180000 || Date.now() < (MODEL.restUntil || 0))) {
        if (suggestion) { this.blocked.set(keyOf(suggestion), Date.now() + 180000); this.log(`  ${suggestion.name} failed twice and the model was asked ${Math.round((Date.now() - this.lastModelAt) / 1000)}s ago: resting that step 3 min`); continue; }
        // Nothing planned: stood frozen in 5 s sleeps until the model's 3 minutes were up. Do the world's idle step.
        const idle = this.world.idleStep?.(this.blocked);
        if (idle && !isBlocked(idle)) { pick = { ...idle, auto: true }; by = 'idle'; }
        else {
          // Everything it could do is resting: ten seconds of nothing is enough, then the rests are off (a farmer stood 2 minutes).
          this.idleSince ||= Date.now();
          if (Date.now() - this.idleSince > 9000 && this.blocked.size) { this.log(`  nothing else to do for ${Math.round((Date.now() - this.idleSince) / 1000)}s: rested steps are open again`); T.record('agent.unrest', true, 0, [...this.blocked.keys()].join(' ').slice(0, 80)); this.blocked.clear(); this.idleSince = 0; continue; }
          await sleep(3000); continue;
        }
      } else {
        this.lastModelAt = Date.now();
        try {
          const ask = this.brain.decide({ system: this.system(), user: this.prompt(await this.world.observe(), suggestion), tools: this.tools });
          // Stood still for the answer, up to 4 minutes (26 Dec, the runner beside 12 blazes). With something planned the bot
          // does that meanwhile, and the answer is looked at after the step.
          const meanwhile = this.world.wantsModel?.() ? null : suggestion || this.world.idleStep?.(this.blocked);
          if (meanwhile && !isBlocked(meanwhile)) {
            const s = this.modelSlot = { at: Date.now(), done: false, pick: null, err: '' };
            ask.then((p) => { MODEL.fails = 0; s.pick = p; s.done = true; }, (e) => { restModel(e, this.log); s.err = e.message; s.done = true; this.log(`brain unavailable (${e.message})`); });
            pick = { ...meanwhile, auto: true }; by = 'plan, model asked';
          } else {
            pick = await Promise.race([ask, new Promise((_, rej) => setTimeout(() => rej(new Error('no answer in 60 s')), 60000))]);
            ask.catch(() => {});
          }
        } catch (e) {
          this.log(`brain unavailable (${e.message})`); restModel(e, this.log);
          if (!suggestion) { await sleep(5000); continue; }
          pick = suggestion; by = 'fallback';
        }
      }
      if (by === 'model' && isBlocked(pick)) { this.log(`  model chose ${keyOf(pick).slice(5)}, which is resting after failing over and over: skipped`); st.history.push({ call: `${pick.name}(${JSON.stringify(pick.args).slice(0, 160)})`, ok: false, result: 'skipped: this keeps failing at once right now; choose something else' }); st.history = st.history.slice(-40); this.save(); continue; }
      const call = `${pick.name}(${JSON.stringify(pick.args).slice(0, 160)})`;
      // The same call failing over and over: force something different.
      const fails = (c) => { let n = 0; for (const h of [...st.history].reverse().slice(0, 8)) { if (h.call === 'unstick()' || /you died/.test(String(h.result || ''))) break; if (h.call === c && !h.ok) n++; } return n; };
      if (fails(call) >= 3) {
        // Three lost fights are not a stuck body: the unstick walked a runner at 20 health out of its shelter and off a ledge
        // into lava (life #701). Move it only when the failures were about moving.
        const lastFail = [...st.history].reverse().find((h) => h.call === call), moving = /stuck|path|walk|reach|blocks away|too long|took over|interrupted|goal/i.test(String(lastFail?.result || ''));
        this.log(`${call} keeps failing: ${moving ? 'unsticking' : 'not a stuck body, staying put'}`);
        if (!moving) T.record('agent.unstickSkipped', true, 0, String(lastFail?.result || '').slice(0, 80));
        if (moving) try { await this.world.unstick?.(); } catch (e) { this.log(`unstick: ${e.message}`); }
        st.history.push({ call: 'unstick()', ok: true, result: `${call} had failed 3 times, so moved elsewhere. Try a different approach.` });
        st.history = st.history.slice(-40); this.save(); continue;
      }
      this.idleSince = 0;
      this.log(`>> [${by}] ${call}${pick.why ? ' // ' + pick.why : ''}`);
      let ok = true, result;
      const t0 = Date.now();
      let timer, hungPoll;
      try {
        const tool = this.tools.find((t) => t.name === pick.name);
        if (!tool) throw new Error(`no tool called ${pick.name}`);
        // A run cut off at 20 minutes while placing the portal's last obsidian: the world may ask for 5 more, up to 40 in all.
        // A step that ignores a cancel (a dig that never resolved: QwenVoyager4 sat 6 min 'digging stone' through three
        // watchdog cancels) is abandoned 20 s after the cancel, so the agent and its unstick can act again.
        const hung = new Promise((_, rej) => { let since = 0; hungPoll = setInterval(() => { const why = this.world.cancelledWhy?.(); if (!why) { since = 0; return; } since ||= Date.now(); if (Date.now() - since > 20000) { clearInterval(hungPoll); try { this.world.abortHung?.(); } catch (_) {} this.log(`  ${pick.name}: ignored '${why}' for 20 s; abandoning the step`); rej(new Error(`interrupted: ${why}`)); } }, 1000); });
        result = await Promise.race([tool.run(pick.args), hung, new Promise((_, rej) => { const fire = () => { if (Date.now() - t0 < 2400000 && this.world.keepGoing?.(pick.name)) { this.log(`  ${pick.name}: close to done at 20+ minutes; 5 more`); timer = setTimeout(fire, 300000); return; } this.world.cancel?.('time limit'); rej(new Error('took over 20 minutes')); }; timer = setTimeout(fire, 1200000); })]);
      } catch (e) { ok = false; result = e.message; if (/20 minutes/.test(result)) await sleep(10000); } finally { clearTimeout(timer); clearInterval(hungPoll); }
      let resTxt = String(result ?? 'done');
      if (/you died/i.test(resTxt) && this.world.lastDeathBrief) {
        const brief = this.world.lastDeathBrief();
        if (brief && !resTxt.includes(' in ')) resTxt = `${resTxt} [${brief}]`;
      }
      result = resTxt.slice(0, 320);
      this.log(`<< ${ok ? 'OK' : 'FAIL'} (${Math.round((Date.now() - t0) / 1000)}s) ${result}`);
      T.record('step.' + T.keyOf(pick.name, pick.args), ok, Date.now() - t0, result);
      if (by === 'idle') T.record('agent.idleStep', ok, Date.now() - t0, result);
      // A model pick that fails at once (an invented skill name) should not cost 3 frozen minutes: ask again in 1.
      if (by === 'model' && !ok && Date.now() - t0 < 3000 && !/stays at the estate/.test(String(result))) this.lastModelAt = Math.min(this.lastModelAt, Date.now() - 120000);
      { const k = keyOf(pick), ms = Date.now() - t0, sp = this.spin.get(k) || { fails: 0, noops: 0, rests: 0 };
        if (!ok && ms < 3000) sp.fails++; else sp.fails = 0;
        if (ms < 1000) sp.noops++; else sp.noops = 0;
        if (ok && ms >= 3000) sp.rests = 0;
        if (sp.fails >= 3 || sp.noops >= 8) {
          const rest = Math.min(3600000, 180000 * 2 ** sp.rests); sp.rests++; sp.fails = 0; sp.noops = 0;
          this.blocked.set(k, Date.now() + rest);
          this.log(`  spin: ${k.slice(5)} keeps ending at once (${String(result).slice(0, 80)}); resting it ${Math.round(rest / 60000)} min`);
        }
        this.spin.set(k, sp); }
      st.history.push({ call, ok, result }); st.history = st.history.slice(-40); st.steps++;
      this._stepLog = (this._stepLog || []).concat([{ name: pick.name, ok, durMs: Date.now() - t0, res: result, at: Date.now() }]).slice(-8);
      this.swarm?.updateBot?.(this.botName, { lastSteps: this._stepLog.slice(-6) });
      this.save();
      if (!ok && /watchdog: stuck_pos/.test(String(result))) {
        this.log(`[watchdog] ${this.botName} stuck_pos; running escalated unstick`);
        try { await this.world.unstick?.({ stuck: true }); } catch (e) { this.log(`unstick: ${e.message}`); }
        st.history.push({ call: 'unstick()', ok: true, result: `${call} hit watchdog stuck_pos; ran escalated unstick.` });
        st.history = st.history.slice(-40); this.save();
        continue;
      }
      if (this.pendingEpisode) { const ep = this.pendingEpisode; this.pendingEpisode = null; void this.maybeReflect('episode_end', ep); }
      const spinTail = this._stepLog.slice(-4);
      if (spinTail.length >= 4 && spinTail.every((s) => s.durMs < 2000) && Date.now() - spinTail[0].at < 20000) {
        this.log(`[watchdog:alert] ${this.botName} 0s_spin on ${pick.name} (4x <2s); unsticking & pausing 3s`);
        try { await this.world.unstick?.(); } catch (_) {}
        await sleep(3000);
      } else if (Date.now() - t0 < 500) await sleep(1000);
    }
  }
}
module.exports = { Agent, S, str, sleep };
