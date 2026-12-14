import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { aggregateUsage, getTimeBuckets } from '../src/aggregator.js';
import { calculateTokenCost, normalizeModelKey, parseDotEnv, parsePricingConfig } from '../src/env.js';
import { generateHtmlReport } from '../src/html-report.js';
import { extractUserPromptText, parseGeminiDirectory } from '../src/parser.js';

test('parseDotEnv handles comments, quotes, CRLF, and export prefix', () => {
  const raw = `\uFEFF# Comment
GEMINI_DIR="C:\\Users\\Max\\.gemini"
export CURRENCY=EUR
PRICE_GEMINI_3_5_FLASH_INPUT=0,30 # inline comment
PRICE_GEMINI_3_5_FLASH_CACHED='0.03'
PRICE_GEMINI_3_5_FLASH_OUTPUT=2.50
`;
  const parsed = parseDotEnv(raw);
  assert.equal(parsed.GEMINI_DIR, 'C:\\Users\\Max\\.gemini');
  assert.equal(parsed.CURRENCY, 'EUR');
  assert.equal(parsed.PRICE_GEMINI_3_5_FLASH_INPUT, '0,30');
  assert.equal(parsed.PRICE_GEMINI_3_5_FLASH_CACHED, '0.03');
  assert.equal(parsed.PRICE_GEMINI_3_5_FLASH_OUTPUT, '2.50');
});

test('pricing config resolves exact, longest prefix, default, and computes cache savings', () => {
  const cfg = parsePricingConfig({
    CURRENCY: 'USD',
    PRICE_GEMINI_3_1_PRO_INPUT: '2.00',
    PRICE_GEMINI_3_1_PRO_CACHED: '0.20',
    PRICE_GEMINI_3_1_PRO_OUTPUT: '12.00',
    PRICE_GEMINI_3_5_FLASH_INPUT: '0.30',
    PRICE_GEMINI_3_5_FLASH_CACHED: '0.03',
    PRICE_GEMINI_3_5_FLASH_OUTPUT: '2.50',
  });

  assert.equal(normalizeModelKey('gemini-3.1-pro-preview-customtools'), 'GEMINI_3_1_PRO_PREVIEW_CUSTOMTOOLS');

  const exact = cfg.resolveModelPrice('gemini-3.5-flash');
  assert.equal(exact.matchType, 'exact');
  assert.equal(exact.thoughts, 2.5); // defaults to output

  const prefix = cfg.resolveModelPrice('gemini-3.1-pro-preview-customtools');
  assert.equal(prefix.matchType, 'prefix');
  assert.equal(prefix.input, 2.0);
  assert.equal(prefix.cached, 0.2);

  assert.equal(cfg.resolveModelPrice('gemini-unknown-model'), null);

  // 1M input (800k cached + 200k uncached), 100k output, 100k thoughts
  const cost = calculateTokenCost(
    { input: 1_000_000, cached: 800_000, output: 100_000, thoughts: 100_000, tool: 0 },
    exact,
  );
  // uncached: 0.2 * 0.30 = 0.06
  // cached:   0.8 * 0.03 = 0.024
  // output:   0.1 * 2.50 = 0.25
  // thoughts: 0.1 * 2.50 = 0.25
  // total = 0.584; savings = 0.8 * (0.30 - 0.03) = 0.216
  assert.ok(Math.abs(cost.totalCost - 0.584) < 1e-9);
  assert.ok(Math.abs(cost.cacheSavings - 0.216) < 1e-9);
});

test('extractUserPromptText excludes functionResponse and pure session_context', () => {
  assert.equal(
    extractUserPromptText({
      type: 'user',
      content: [{ functionResponse: { id: 'call_1', name: 'read_file' } }],
    }),
    null,
  );
  assert.equal(
    extractUserPromptText({
      type: 'user',
      content: [{ text: '<session_context>folder tree...</session_context>' }],
    }),
    null,
  );
  assert.equal(
    extractUserPromptText({
      type: 'user',
      content: [{ text: 'Bitte refactore die Funktion' }],
    }),
    'Bitte refactore die Funktion',
  );
});

test('parseGeminiDirectory deduplicates message IDs, handles $set, subagents, legacy json, and idle duration', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gcli-test-'));
  try {
    fs.writeFileSync(
      path.join(tmpRoot, 'projects.json'),
      JSON.stringify({ projects: { '/Users/test/my-app': 'my-app' } }),
    );
    const chatsDir = path.join(tmpRoot, 'tmp', 'my-app', 'chats');
    const subDir = path.join(chatsDir, 'sess-1');
    fs.mkdirSync(subDir, { recursive: true });

    // Main session with duplicate message ID (tool call update), idle gap > 15m, and $set.messages
    const mainJsonl = [
      JSON.stringify({ sessionId: 'sess-1', startTime: '2026-08-20T10:00:00.000Z', kind: 'main' }),
      JSON.stringify({ id: 'u1', type: 'user', timestamp: '2026-08-20T10:00:00.000Z', content: [{ text: 'Hallo Welt' }] }),
      // Same gemini turn written twice with identical tokens -> must only count once!
      JSON.stringify({
        id: 'g1',
        type: 'gemini',
        timestamp: '2026-08-20T10:00:10.000Z',
        model: 'gemini-3.5-flash',
        tokens: { input: 1000, cached: 500, output: 100, thoughts: 50, tool: 0, total: 1150 },
      }),
      JSON.stringify({
        id: 'g1',
        type: 'gemini',
        timestamp: '2026-08-20T10:00:10.000Z',
        model: 'gemini-3.5-flash',
        tokens: { input: 1000, cached: 500, output: 100, thoughts: 50, tool: 0, total: 1150 },
        toolCalls: [{ name: 'read_file' }],
      }),
      // Tool response (NOT a real prompt)
      JSON.stringify({
        id: 'u-tool',
        type: 'user',
        timestamp: '2026-08-20T10:00:12.000Z',
        content: [{ functionResponse: { name: 'read_file' } }],
      }),
      // 30-minute idle pause -> should NOT be counted in activeDurationMs (15m threshold)
      JSON.stringify({ id: 'u2', type: 'user', timestamp: '2026-08-20T10:30:12.000Z', content: [{ text: 'Noch eine Frage' }] }),
      JSON.stringify({
        id: 'g2',
        type: 'gemini',
        timestamp: '2026-08-20T10:30:20.000Z',
        model: 'gemini-3.5-flash',
        tokens: { input: 2000, cached: 1500, output: 200, thoughts: 0, tool: 0, total: 2200 },
      }),
      JSON.stringify({ $set: { lastUpdated: '2026-08-20T10:30:20.000Z' } }),
    ].join('\n');
    fs.writeFileSync(path.join(chatsDir, 'session-2026-08-20T10-00-sess-1.jsonl'), mainJsonl);

    // Nested subagent session
    const subJsonl = [
      JSON.stringify({ sessionId: 'sub-1', startTime: '2026-08-20T10:00:11.000Z', kind: 'subagent' }),
      JSON.stringify({
        id: 'sg1',
        type: 'gemini',
        timestamp: '2026-08-20T10:00:15.000Z',
        model: 'gemini-3.1-pro-preview',
        tokens: { input: 500, cached: 0, output: 50, thoughts: 0, tool: 0, total: 550 },
      }),
    ].join('\n');
    fs.writeFileSync(path.join(subDir, 'sub-1.jsonl'), subJsonl);

    // Legacy .json session in another month
    const legacyJson = {
      sessionId: 'legacy-1',
      startTime: '2026-09-02T09:00:00.000Z',
      messages: [
        { id: 'lu1', type: 'user', timestamp: '2026-09-02T09:00:00.000Z', content: 'Legacy Prompt' },
        {
          id: 'lg1',
          type: 'gemini',
          timestamp: '2026-09-02T09:00:05.000Z',
          model: 'gemini-3.5-flash',
          tokens: { input: 400, cached: 200, output: 40, thoughts: 10, tool: 0, total: 450 },
        },
      ],
    };
    fs.writeFileSync(path.join(chatsDir, 'session-2026-09-02T09-00-legacy.json'), JSON.stringify(legacyJson));

    // Empty session that should be skipped by default
    fs.writeFileSync(
      path.join(chatsDir, 'session-empty.jsonl'),
      JSON.stringify({ sessionId: 'empty-1', startTime: '2026-08-21T08:00:00.000Z' }),
    );

    const parsed = parseGeminiDirectory(tmpRoot, { idleThresholdMinutes: 15 });
    assert.equal(parsed.meta.totalSessions, 3);
    assert.equal(parsed.meta.skippedEmptySessions, 1);

    const pricing = parsePricingConfig({
      CURRENCY: 'USD',
      PRICE_GEMINI_3_5_FLASH_INPUT: '0.30',
      PRICE_GEMINI_3_5_FLASH_CACHED: '0.03',
      PRICE_GEMINI_3_5_FLASH_OUTPUT: '2.50',
      PRICE_GEMINI_3_1_PRO_INPUT: '2.00',
      PRICE_GEMINI_3_1_PRO_CACHED: '0.20',
      PRICE_GEMINI_3_1_PRO_OUTPUT: '12.00',
    });

    const report = aggregateUsage(parsed, pricing, { useUtc: true });
    assert.equal(report.totals.sessions, 3);
    assert.equal(report.totals.prompts, 3); // 2 in main + 0 in subagent + 1 in legacy
    assert.equal(report.totals.turns, 4);   // 2 in main (g1 deduped!) + 1 sub + 1 legacy
    assert.equal(report.totals.totalTokens, 1150 + 2200 + 550 + 450);
    // Active duration: main = 10s + 2s + 8s = 20s (30m gap ignored!), sub = 0s, legacy = 5s -> 25s
    assert.equal(report.totals.activeDurationMs, 25_000);
    assert.equal(report.daily.length, 2);
    assert.equal(report.weekly.length, 2);
    assert.equal(report.monthly.length, 2);
    assert.equal(report.models.length, 2);
    assert.equal(report.projects[0].projectRoot, '/Users/test/my-app');

    // HTML generation should safely include embedded JSON and not crash
    const html = generateHtmlReport(report);
    assert.ok(html.includes('<!DOCTYPE html>'));
    assert.ok(html.includes('Gemini CLI Usage Report'));
    assert.ok(html.includes('gemini-3.5-flash'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('getTimeBuckets computes ISO week and month keys cleanly', () => {
  const b = getTimeBuckets(Date.parse('2026-08-20T12:00:00Z'), true);
  assert.equal(b.day, '2026-08-20');
  assert.equal(b.week, '2026-W34');
  assert.equal(b.month, '2026-08');
});
