// This function is also embedded in the offline report. Keep it self-contained.
export function computeFiltered(source, state) {
  function createBucket(key, label) {
    return {
      key,
      label: label || key,
      sessionsSet: new Set(),
      prompts: 0,
      turns: 0,
      activeDurationMs: 0,
      input: 0,
      uncachedInput: 0,
      cached: 0,
      output: 0,
      thoughts: 0,
      tool: 0,
      totalTokens: 0,
      cost: 0,
      cacheSavings: 0,
      unpricedTurns: 0,
    };
  }

  const measures = ['turns', 'input', 'uncachedInput', 'cached', 'output', 'thoughts', 'tool',
    'totalTokens', 'cost', 'cacheSavings', 'unpricedTurns'];

  const totals = createBucket('total');
  const projects = new Map(), models = new Map(), periods = new Map(), daily = new Map();
  const sessions = [];
  const period = { daily: 'day', weekly: 'week', monthly: 'month' }[state.granularity];

  function bucket(map, key, label) {
    if (!map.has(key)) map.set(key, createBucket(key, label));
    return map.get(key);
  }

  function finalize(b) {
    b.sessions = b.sessionsSet.size;
    b.cacheHitRate = b.input ? b.cached / b.input : 0;
    return b;
  }

  for (const session of source) {
    if (!state.includeSubagents && session.kind === 'subagent') continue;
    if (state.project !== 'ALL' && session.projectSlug !== state.project) continue;

    const current = createBucket(session.id);
    const usedModels = new Set();
    for (const slice of session.daySlices) {
      if (state.from && (slice.day < state.from || slice.day > state.to)) continue;
      const entries = Object.entries(slice.models).filter(([name]) => state.model === 'ALL' || state.model === name);
      if (state.model !== 'ALL' && !entries.length) continue;

      const project = bucket(projects, session.projectSlug);
      project.projectRoot = session.projectRoot;
      const time = bucket(periods, slice[period], period === 'week' ? slice.weekLabel : slice[period]);
      const targets = [totals, current, project, time];
      if (period !== 'day') targets.push(bucket(daily, slice.day));
      // Prompt counts and time are known per session-day, not per model.
      for (const b of targets) {
        b.sessionsSet.add(session.id);
        b.prompts += slice.prompts;
        b.activeDurationMs += slice.activeDurationMs;
      }
      for (const [name, stats] of entries) {
        usedModels.add(name);
        const model = bucket(models, name);
        model.sessionsSet.add(session.id);
        for (const b of [...targets, model]) {
          for (const key of measures) b[key] += stats[key];
        }
      }
    }
    if (current.sessionsSet.size || (!session.daySlices.length && !state.from && state.model === 'ALL')) {
      totals.sessionsSet.add(session.id);
      bucket(projects, session.projectSlug).sessionsSet.add(session.id);
      sessions.push({ ...session, ...finalize(current), models: [...usedModels] });
    }
  }

  for (const day of daily.values()) finalize(day);
  const ranked = map => Array.from(map.values(), finalize).sort((a,b) => b.totalTokens - a.totalTokens);
  return {
    daily, sessions, totals: finalize(totals), models: ranked(models), projects: ranked(projects),
    periods: Array.from(periods.values(), finalize).sort((a,b) => a.key.localeCompare(b.key)),
  };
}

// Use calendar dates as UTC midnights. The CLI has already applied the log timezone.
export function calendarDays(period, daily, from, to) {
  const week = /^(\d{4})-W(\d{2})$/.exec(period);
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (!week && !month) return [];
  let start, length;
  if (week) {
    // ISO week 1 contains 4 January.
    start = new Date(Date.UTC(+week[1], 0, 4));
    start.setUTCDate(4 - (start.getUTCDay() + 6) % 7 + 7 * (+week[2] - 1));
    length = 7;
  } else {
    start = new Date(Date.UTC(+month[1], +month[2]-1, 1));
    length = new Date(Date.UTC(+month[1], +month[2], 0)).getUTCDate();
  }

  return Array.from({length}, (_,i) => {
    const key = new Date(start.getTime() + i * 86400000).toISOString().slice(0,10);
    const excluded = Boolean((from && key < from) || (to && key > to));
    if (!excluded && daily.has(key)) return daily.get(key);
    return {
      key, excluded, empty: true, totalTokens: 0, cached: 0, cost: 0, cacheSavings: 0,
      sessions: 0, prompts: 0, activeDurationMs: 0,
    };
  });
}
