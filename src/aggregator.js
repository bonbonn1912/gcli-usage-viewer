import { calculateTokenCost, normalizeModelKey } from './env.js';

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Compute local date key (YYYY-MM-DD), ISO week key (YYYY-Www), and month key (YYYY-MM).
 */
export function getTimeBuckets(timestampMs, useUtc = false) {
  if (!Number.isFinite(timestampMs)) {
    return { day: 'unknown', week: 'unknown', weekLabel: 'Unbekannt', month: 'unknown' };
  }
  const d = new Date(timestampMs);
  const year = useUtc ? d.getUTCFullYear() : d.getFullYear();
  const monthNum = (useUtc ? d.getUTCMonth() : d.getMonth()) + 1;
  const dayNum = useUtc ? d.getUTCDate() : d.getDate();

  const day = `${year}-${pad2(monthNum)}-${pad2(dayNum)}`;
  const month = `${year}-${pad2(monthNum)}`;

  // ISO 8601 week calculation on local calendar date
  const isoDate = new Date(Date.UTC(year, monthNum - 1, dayNum));
  const dayOfWeek = isoDate.getUTCDay() || 7; // Mon=1 .. Sun=7
  isoDate.setUTCDate(isoDate.getUTCDate() + 4 - dayOfWeek);
  const isoYear = isoDate.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const isoWeek = Math.ceil(((isoDate - yearStart) / 86_400_000 + 1) / 7);
  const week = `${isoYear}-W${pad2(isoWeek)}`;

  // Monday & Sunday of that ISO week for readable tooltip/label
  const monday = new Date(Date.UTC(year, monthNum - 1, dayNum));
  monday.setUTCDate(monday.getUTCDate() - (dayOfWeek - 1));
  const sunday = new Date(monday);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  const weekRange = `${pad2(monday.getUTCDate())}.${pad2(monday.getUTCMonth() + 1)}.–${pad2(sunday.getUTCDate())}.${pad2(sunday.getUTCMonth() + 1)}.${sunday.getUTCFullYear()}`;

  return { day, week, weekLabel: `KW ${pad2(isoWeek)} / ${isoYear} (${weekRange})`, month };
}

function createEmptyBucket(key, label = key) {
  return {
    key,
    label,
    sessionsSet: new Set(),
    sessions: 0,
    prompts: 0,
    turns: 0,
    toolCalls: 0,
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

function addTokensToBucket(bucket, tokens, costInfo) {
  bucket.input += tokens.input;
  bucket.uncachedInput += tokens.uncachedInput;
  bucket.cached += tokens.cached;
  bucket.output += tokens.output;
  bucket.thoughts += tokens.thoughts;
  bucket.tool += tokens.tool;
  bucket.totalTokens += tokens.total;
  if (costInfo.configured) {
    bucket.cost += costInfo.totalCost;
    bucket.cacheSavings += costInfo.cacheSavings;
  } else {
    bucket.unpricedTurns += 1;
  }
}

function finalizeBucket(bucket) {
  const cacheHitRate = bucket.input > 0 ? bucket.cached / bucket.input : 0;
  return {
    key: bucket.key,
    label: bucket.label,
    sessions: bucket.sessionsSet.size,
    prompts: bucket.prompts,
    turns: bucket.turns,
    toolCalls: bucket.toolCalls,
    activeDurationMs: bucket.activeDurationMs,
    input: bucket.input,
    uncachedInput: bucket.uncachedInput,
    cached: bucket.cached,
    output: bucket.output,
    thoughts: bucket.thoughts,
    tool: bucket.tool,
    totalTokens: bucket.totalTokens,
    cacheHitRate,
    cost: bucket.cost,
    cacheSavings: bucket.cacheSavings,
    unpricedTurns: bucket.unpricedTurns,
  };
}

/**
 * Aggregate parsed sessions with pricing into daily, weekly, monthly, model, project, and session views.
 */
export function aggregateUsage(parsed, pricingConfig, options = {}) {
  const useUtc = Boolean(options.useUtc);

  const totals = createEmptyBucket('total', 'Gesamt');
  const dailyMap = new Map();
  const weeklyMap = new Map();
  const monthlyMap = new Map();
  const modelMap = new Map();
  const projectMap = new Map();
  const modelPriceMeta = new Map();

  const getOrCreate = (map, key, label) => {
    if (!map.has(key)) map.set(key, createEmptyBucket(key, label));
    return map.get(key);
  };

  const enrichedSessions = [];
  let minMs = null;
  let maxMs = null;

  for (const session of parsed.sessions) {
    const sKey = `${session.projectSlug}::${session.sessionId}`;
    totals.sessionsSet.add(sKey);
    totals.prompts += session.promptCount;
    totals.toolCalls += session.toolCallCount;
    totals.activeDurationMs += session.activeDurationMs;

    const projBucket = getOrCreate(projectMap, session.projectSlug, session.projectSlug);
    projBucket.sessionsSet.add(sKey);
    projBucket.prompts += session.promptCount;
    projBucket.toolCalls += session.toolCallCount;
    projBucket.activeDurationMs += session.activeDurationMs;
    projBucket.projectRoot = session.projectRoot;

    if (session.startMs !== null) {
      if (minMs === null || session.startMs < minMs) minMs = session.startMs;
      if (maxMs === null || session.startMs > maxMs) maxMs = session.startMs;
    }
    if (session.endMs !== null) {
      if (minMs === null || session.endMs < minMs) minMs = session.endMs;
      if (maxMs === null || session.endMs > maxMs) maxMs = session.endMs;
    }

    // Track prompts per time bucket
    const sessionDayBuckets = new Map();
    const ensureSessionDaySlice = (tb) => {
      if (!sessionDayBuckets.has(tb.day)) {
        sessionDayBuckets.set(tb.day, {
          day: tb.day,
          week: tb.week,
          weekLabel: tb.weekLabel,
          month: tb.month,
          prompts: 0,
          activeDurationMs: 0,
          models: {},
        });
      }
      return sessionDayBuckets.get(tb.day);
    };

    // Ensure session appears in at least its start day bucket even if turns=0
    if (session.startMs !== null) {
      const startTb = getTimeBuckets(session.startMs, useUtc);
      getOrCreate(dailyMap, startTb.day, startTb.day).sessionsSet.add(sKey);
      getOrCreate(weeklyMap, startTb.week, startTb.weekLabel).sessionsSet.add(sKey);
      getOrCreate(monthlyMap, startTb.month, startTb.month).sessionsSet.add(sKey);
      ensureSessionDaySlice(startTb);
    }

    for (const p of session.prompts) {
      const ts = p.timestampMs ?? session.startMs;
      const tb = getTimeBuckets(ts, useUtc);
      getOrCreate(dailyMap, tb.day, tb.day).prompts += 1;
      getOrCreate(dailyMap, tb.day, tb.day).sessionsSet.add(sKey);
      getOrCreate(weeklyMap, tb.week, tb.weekLabel).prompts += 1;
      getOrCreate(weeklyMap, tb.week, tb.weekLabel).sessionsSet.add(sKey);
      getOrCreate(monthlyMap, tb.month, tb.month).prompts += 1;
      getOrCreate(monthlyMap, tb.month, tb.month).sessionsSet.add(sKey);
      ensureSessionDaySlice(tb).prompts += 1;
    }

    for (const seg of session.durationSegments) {
      const tb = getTimeBuckets(seg.timestampMs, useUtc);
      getOrCreate(dailyMap, tb.day, tb.day).activeDurationMs += seg.durationMs;
      getOrCreate(weeklyMap, tb.week, tb.weekLabel).activeDurationMs += seg.durationMs;
      getOrCreate(monthlyMap, tb.month, tb.month).activeDurationMs += seg.durationMs;
      ensureSessionDaySlice(tb).activeDurationMs += seg.durationMs;
    }

    const sessionTotals = createEmptyBucket(sKey, session.sessionId);
    sessionTotals.sessionsSet.add(sKey);
    sessionTotals.prompts = session.promptCount;
    sessionTotals.toolCalls = session.toolCallCount;
    sessionTotals.activeDurationMs = session.activeDurationMs;

    for (const turn of session.turns) {
      const model = turn.model || 'unknown';
      const resolvedPrice = pricingConfig.resolveModelPrice(model);
      if (!modelPriceMeta.has(model)) {
        modelPriceMeta.set(model, {
          model,
          envPrefix: `PRICE_${normalizeModelKey(model)}`,
          configured: Boolean(resolvedPrice),
          matchType: resolvedPrice ? resolvedPrice.matchType : null,
          matchedKey: resolvedPrice ? resolvedPrice.key : null,
          rates: resolvedPrice
            ? {
                input: resolvedPrice.input,
                cached: resolvedPrice.cached,
                output: resolvedPrice.output,
                thoughts: resolvedPrice.thoughts,
                tool: resolvedPrice.tool,
              }
            : null,
        });
      }

      const costInfo = calculateTokenCost(turn.tokens, resolvedPrice);
      const ts = turn.timestampMs ?? session.startMs;
      const tb = getTimeBuckets(ts, useUtc);

      totals.turns += 1;
      addTokensToBucket(totals, turn.tokens, costInfo);

      sessionTotals.turns += 1;
      addTokensToBucket(sessionTotals, turn.tokens, costInfo);

      projBucket.turns += 1;
      addTokensToBucket(projBucket, turn.tokens, costInfo);

      const mBucket = getOrCreate(modelMap, model, model);
      mBucket.sessionsSet.add(sKey);
      mBucket.turns += 1;
      addTokensToBucket(mBucket, turn.tokens, costInfo);

      for (const [mapRef, key, label] of [
        [dailyMap, tb.day, tb.day],
        [weeklyMap, tb.week, tb.weekLabel],
        [monthlyMap, tb.month, tb.month],
      ]) {
        const b = getOrCreate(mapRef, key, label);
        b.sessionsSet.add(sKey);
        b.turns += 1;
        addTokensToBucket(b, turn.tokens, costInfo);
      }

      const slice = ensureSessionDaySlice(tb);
      if (!slice.models[model]) {
        slice.models[model] = {
          turns: 0,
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
      const sm = slice.models[model];
      sm.turns += 1;
      sm.input += turn.tokens.input;
      sm.uncachedInput += turn.tokens.uncachedInput;
      sm.cached += turn.tokens.cached;
      sm.output += turn.tokens.output;
      sm.thoughts += turn.tokens.thoughts;
      sm.tool += turn.tokens.tool;
      sm.totalTokens += turn.tokens.total;
      if (costInfo.configured) {
        sm.cost += costInfo.totalCost;
        sm.cacheSavings += costInfo.cacheSavings;
      } else {
        sm.unpricedTurns += 1;
      }
    }

    const finSession = finalizeBucket(sessionTotals);
    enrichedSessions.push({
      id: sKey,
      sessionId: session.sessionId,
      projectSlug: session.projectSlug,
      projectRoot: session.projectRoot,
      kind: session.kind,
      summary: session.summary,
      firstPrompt: session.firstPrompt,
      startTime: session.startTime,
      startMs: session.startMs,
      wallDurationMs: session.wallDurationMs,
      models: session.models,
      ...finSession,
      daySlices: Array.from(sessionDayBuckets.values()).sort((a, b) => a.day.localeCompare(b.day)),
    });
  }

  const sortByKeyAsc = (a, b) => a.key.localeCompare(b.key);
  const sortByTokensDesc = (a, b) => b.totalTokens - a.totalTokens;

  const daily = Array.from(dailyMap.values()).map(finalizeBucket).sort(sortByKeyAsc);
  const weekly = Array.from(weeklyMap.values()).map(finalizeBucket).sort(sortByKeyAsc);
  const monthly = Array.from(monthlyMap.values()).map(finalizeBucket).sort(sortByKeyAsc);

  const models = Array.from(modelMap.values())
    .map((b) => {
      const fin = finalizeBucket(b);
      const pm = modelPriceMeta.get(b.key);
      return {
        ...fin,
        pricing: pm || null,
      };
    })
    .sort(sortByTokensDesc);

  const projects = Array.from(projectMap.values())
    .map((b) => ({
      ...finalizeBucket(b),
      projectRoot: b.projectRoot || null,
    }))
    .sort(sortByTokensDesc);

  const unpricedModels = models.filter((m) => !m.pricing || !m.pricing.configured);
  const validDays = daily.filter((d) => d.key !== 'unknown');

  return {
    meta: {
      ...parsed.meta,
      generatedAt: new Date().toISOString(),
      dateRange: {
        from: validDays.length > 0 ? validDays[0].key : (minMs !== null ? getTimeBuckets(minMs, useUtc).day : null),
        to: validDays.length > 0 ? validDays[validDays.length - 1].key : (maxMs !== null ? getTimeBuckets(maxMs, useUtc).day : null),
      },
      currency: pricingConfig.currency,
      configuredPriceRules: Array.from(pricingConfig.entries.values()),
      unpricedModels: unpricedModels.map((m) => ({
        model: m.key,
        envPrefix: `PRICE_${normalizeModelKey(m.key)}`,
      })),
    },
    totals: finalizeBucket(totals),
    daily,
    weekly,
    monthly,
    models,
    projects,
    sessions: enrichedSessions,
  };
}
