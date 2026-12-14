import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateUsage } from '../src/aggregator.js';
import { readFileSync } from 'node:fs';
import { calculateTokenCost, parseDotEnv, parsePricingConfig } from '../src/env.js';
import { generateHtmlReport } from '../src/html-report.js';
import { computeFiltered, calendarDays } from '../src/report/filter.js';

const start = Date.parse('2026-08-31T23:59:58Z');
const end = start + 3000;
const session = {
  sessionId: 'overnight', projectSlug: 'demo', startMs: start, endMs: end,
  promptCount: 1, prompts: [{ timestampMs: start }], activeDurationMs: 3000,
  durationSegments: [{ timestampMs: end, durationMs: 3000 }], toolCallCount: 0,
  models: ['alpha', 'beta'], firstPrompt: '</script><img src=x>',
  turns: [[start, 'alpha'], [end, 'beta'], [end, 'alpha']].map(([timestampMs, model]) => ({
    timestampMs, model,
    tokens: { input: 100, uncachedInput: 40, cached: 60, output: 5, thoughts: 2, tool: 1, total: 108 },
  })),
};
const report = aggregateUsage({meta: {}, sessions: [session]}, parsePricingConfig({
  PRICE_ALPHA_INPUT: '1', PRICE_ALPHA_CACHED: '0.1', PRICE_ALPHA_OUTPUT: '2',
}), {useUtc: true});
const state = { project: 'ALL', model: 'ALL', includeSubagents: true, granularity: 'monthly' };

test('report groups an overnight session only once per period and matches CLI totals', () => {
  for (const granularity of ['daily', 'weekly', 'monthly']) {
    const { periods, totals } = computeFiltered(report.sessions, {...state, granularity});
    for (const field of ['sessions', 'turns', 'input', 'tool', 'cached', 'totalTokens', 'activeDurationMs', 'cost', 'cacheSavings', 'unpricedTurns']) {
      assert.equal(totals[field], report.totals[field], field);
      assert.deepEqual(periods.map(p => p[field]), report[granularity].map(p => p[field]), field);
    }
  }
});

test('date and model selection restrict every view to matching slices', () => {
  const part = { ...state, from: '2026-09-01', to: '2026-09-01', model: 'beta' };
  const filtered = computeFiltered(report.sessions, part);
  for (const b of [filtered.totals, ...filtered.sessions, ...filtered.periods, ...filtered.models, ...filtered.projects]) {
    assert.equal(b.totalTokens, 108);
    assert.equal(b.cacheHitRate, 0.6);
    assert.equal(b.unpricedTurns, 1);
    assert.equal(b.prompts, 0);
  }
  assert.equal(filtered.totals.activeDurationMs, 3000);
  assert.deepEqual(filtered.sessions[0].models, ['beta']);
  assert.deepEqual(filtered.periods.map(p => p.key), ['2026-09']);
  const empty = computeFiltered(report.sessions, {...part, project: 'missing'});
  assert.equal(empty.totals.sessions, 0);
  assert.deepEqual(empty.periods, []);
});

test('offline report embeds valid scripts and escapes log text', () => {
  const html = generateHtmlReport(report);
  assert.ok(!html.includes(session.firstPrompt));
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=/i);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length);
  for (const [, js] of scripts) assert.doesNotThrow(() => new Function(js));
});

test('ISO weeks cover Monday to Sunday across calendar years, including blank days', () => {
  const days = calendarDays('2020-W53', new Map(), '2020-12-30', '2021-01-02');
  assert.equal(days.length, 7);
  assert.equal(days[0].key, '2020-12-28');
  assert.equal(days[6].key, '2021-01-03');
  assert.deepEqual(days.map(d => d.excluded), [true, true, false, false, false, false, true]);
  assert.ok(days.every(d => d.totalTokens === 0 && d.empty));
  assert.equal(calendarDays('2025-W01', new Map())[0].key, '2024-12-30');
});

test('month and week plots preserve filtered daily totals and calendar lengths', () => {
  for (const [month, length] of [['2024-02',29], ['2026-02',28], ['2026-04',30], ['2026-12',31]]) {
    assert.equal(calendarDays(month, new Map()).length, length);
  }
  for (const granularity of ['weekly','monthly']) {
    const {periods, daily} = computeFiltered(report.sessions, {...state, granularity});
    for (const period of periods) {
      const days = calendarDays(period.key, daily);
      for (const field of ['totalTokens', 'cached', 'cost', 'prompts', 'activeDurationMs']) {
        assert.equal(days.reduce((n, d) => n + d[field], 0), period[field]);
      }
    }
    assert.equal(daily.get('2026-09-01').sessions, 1);
    assert.equal(daily.get('2026-09-01').cacheHitRate, 0.6);
  }
});

test('comparison prices a fixed workload consistently for every grouping', () => {
  const {entries} = parsePricingConfig(parseDotEnv(readFileSync(new URL('../.env.example', import.meta.url), 'utf8')));
  const targets = [...entries.values()].filter(r => r.compare && r.comparable);
  assert.equal(targets.length, 7);
  assert.equal(entries.get('GEMINI_4_LIVE_TRANSLATE').comparable, false);
  assert.equal(entries.get('GEMINI_4_LIVE').cached, 0.75);
  const tokens = {input: 1000000, cached: 800000, output: 100000, thoughts: 100000};
  for (const [key, expected] of [['CLAUDE_OPUS_5_5', 4.96], ['GPT_6_3_ASTRA', 9.92], ['GEMINI_4_HYDROGEN', 1.86]]) {
    assert.ok(Math.abs(calculateTokenCost(tokens, entries.get(key)).totalCost - expected) < 1e-10);
  }
  for (const granularity of ['daily', 'weekly', 'monthly']) {
    const {periods, totals} = computeFiltered(report.sessions, {...state, granularity});
    for (const rate of targets) {
      const sum = periods.reduce((n,b) => n + calculateTokenCost(b,rate).totalCost, 0);
      assert.ok(Math.abs(sum - calculateTokenCost(totals,rate).totalCost) < 1e-10);
    }
  }
});

test('only tariffs with complete input and output rates qualify, including free rates', () => {
  const {entries} = parsePricingConfig({
    PRICE_PARTIAL_INPUT: '1', PRICE_FREE_INPUT: '0', PRICE_FREE_OUTPUT: '0',
    PRICE_DEFAULT_INPUT: '2', PRICE_DEFAULT_OUTPUT: '3',
  });
  assert.equal(entries.get('PARTIAL').comparable, false);
  assert.equal(entries.get('DEFAULT').comparable, false);
  assert.equal(entries.get('FREE').comparable, true);
});
