// Elapsed formatting and tamper-resistant solo record / top-percentile tracking.
function fmtDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), rem = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}` : `${m}:${String(rem).padStart(2, '0')}`;
}

function ensureStore(store) {
  const st = store && typeof store === 'object' ? store : {};
  st.seeded = !!st.seeded;
  st.metrics = st.metrics && typeof st.metrics === 'object' ? st.metrics : {};
  return st;
}

function recordAttempt(store, key, value, { lowerIsBetter = true, assisted = false, minValid = 0, maxKeep = 2000 } = {}) {
  const st = ensureStore(store);
  const m = st.metrics[key] ||= { times: [], assisted: [] };
  m.times ||= []; m.assisted ||= [];
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw < 0) return { recorded: false };
  const val = Math.round(raw);
  const prevBest = m.times.length ? (lowerIsBetter ? Math.min(...m.times) : Math.max(...m.times)) : null;
  if (assisted || (lowerIsBetter && minValid > 0 && val < minValid)) {
    m.assisted.push(val);
    if (m.assisted.length > 200) m.assisted.splice(0, m.assisted.length - 200);
    return {
      recorded: false, assisted: true, reason: assisted ? 'assisted' : 'below_min_valid',
      value: val, rank: null, total: m.times.length, pct: null, prevBest, badge: null, announceChat: false,
    };
  }
  const prevN = m.times.length, total = prevN + 1;
  const better = lowerIsBetter ? m.times.filter((x) => x < val).length : m.times.filter((x) => x > val).length;
  const rank = better + 1;
  const pct = Math.round((rank / total) * 1000) / 10;
  const strictlyBetter = prevBest !== null && (lowerIsBetter ? val < prevBest : val > prevBest);
  let badge = null, announceChat = false;
  if (prevN >= 1 && rank === 1 && strictlyBetter) { badge = 'NEW RECORD'; announceChat = true; }
  else if (total >= 20 && (rank / total) <= 0.01) { badge = 'TOP 1%'; announceChat = true; }
  else if (total >= 40 && rank === 2 && (rank / total) <= 0.05) { badge = '#2 ALL-TIME'; announceChat = true; }
  else if (total >= 20 && (rank / total) <= 0.05) { badge = 'TOP 5%'; announceChat = false; }
  m.times.push(val);
  if (m.times.length > maxKeep) m.times.splice(0, m.times.length - maxKeep);
  return { recorded: true, assisted: false, value: val, rank, total, pct, prevBest, badge, announceChat };
}

function summary(store, key, { lowerIsBetter = true } = {}) {
  const arr = (store?.metrics?.[key]?.times || []).slice().sort((a, b) => (lowerIsBetter ? a - b : b - a));
  if (!arr.length) return { count: 0, best: null, p01: null, median: null };
  return {
    count: arr.length,
    best: arr[0],
    p01: arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.01))],
    median: arr[Math.floor(arr.length / 2)],
  };
}

module.exports = { fmtDur, ensureStore, recordAttempt, summary };
