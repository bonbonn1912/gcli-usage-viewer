#!/usr/bin/env node

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { aggregateUsage } from '../src/aggregator.js';
import { expandUserPath, loadEnvFile, parseEnvNumber, parsePricingConfig } from '../src/env.js';
import { generateHtmlReport } from '../src/html-report.js';
import { parseGeminiDirectory } from '../src/parser.js';

function printHelp() {
  console.log(`
gcli-usage-viewer — Minimaler Gemini-CLI Usage & Kosten HTML-Report

Verwendung:
  node ./bin/cli.js [Optionen]
  npm run report -- [Optionen]

Optionen:
  -d, --dir <pfad>           Pfad zum .gemini Ordner
                             (Standard: GEMINI_DIR aus .env oder ~/.gemini bzw. %USERPROFILE%\\.gemini)
  -o, --out <datei>          Zielpfad für den HTML-Report (Standard: ./gemini-usage-report.html)
  -e, --env <datei>          Pfad zur .env Datei mit Preisen/Config (Standard: ./.env)
      --idle-minutes <zahl>  Idle-Schwelle in Minuten für aktive Session-Dauer (Standard: 15)
      --include-empty        Auch leere Sessions (0 Prompts, 0 Token-Turns) einbeziehen
      --utc                  Tage/Wochen/Monate in UTC statt lokaler Zeitzone gruppieren
      --json <datei>         Zusätzlich aggregierte Rohdaten als JSON schreiben
      --open                 Generierten HTML-Report direkt im Standard-Browser öffnen
  -h, --help                 Diese Hilfe anzeigen

Beispiele:
  # macOS / Linux (Standard ~/.gemini)
  node ./bin/cli.js --open

  # macOS / Linux mit explizitem Pfad
  node ./bin/cli.js --dir ~/.gemini --out ./report.html

  # Windows (PowerShell / CMD)
  node .\\bin\\cli.js --dir "C:\\Users\\Name\\.gemini" --out .\\report.html --open
`.trim());
}

function formatNumber(n) {
  return new Intl.NumberFormat('de-DE').format(Math.round(Number(n) || 0));
}

function formatDuration(ms) {
  const sec = Math.round((Number(ms) || 0) / 1000);
  if (sec <= 0) return '0s';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatCost(value, currency) {
  const num = Number(value) || 0;
  const decimals = num > 0 && num < 0.01 ? 4 : 2;
  const str = num.toLocaleString('de-DE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const sym = currency.symbol;
  if (sym.endsWith(' ')) return `${sym}${str}`;
  return sym === '€' ? `${str} €` : `${sym}${str}`;
}

function openInBrowser(filePath) {
  const absPath = path.resolve(filePath);
  let cmd;
  let args;

  if (process.platform === 'darwin') {
    cmd = 'open';
    args = [absPath];
  } else if (process.platform === 'win32') {
    cmd = 'cmd';
    args = ['/c', 'start', '', absPath];
  } else {
    cmd = 'xdg-open';
    args = [absPath];
  }

  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.unref();
}

function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        dir: { type: 'string', short: 'd' },
        out: { type: 'string', short: 'o' },
        env: { type: 'string', short: 'e' },
        'idle-minutes': { type: 'string' },
        'include-empty': { type: 'boolean', default: false },
        utc: { type: 'boolean', default: false },
        json: { type: 'string' },
        open: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      allowPositionals: true,
    }));
  } catch (err) {
    console.error(`Fehler in CLI-Optionen: ${err.message}`);
    console.error('Nutze --help für alle verfügbaren Optionen.');
    process.exit(1);
  }

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const envPath = values.env || path.resolve(process.cwd(), '.env');
  const envState = loadEnvFile(envPath);
  const env = envState.env;

  const geminiDir = expandUserPath(values.dir || env.GEMINI_DIR || '');
  const outPath = path.resolve(values.out || env.REPORT_OUT || './gemini-usage-report.html');
  const idleMinutes = parseEnvNumber(values['idle-minutes'] ?? env.IDLE_THRESHOLD_MINUTES) ?? 15;

  const pricingConfig = parsePricingConfig(env);
  const parsed = parseGeminiDirectory(geminiDir, {
    idleThresholdMinutes: idleMinutes,
    includeEmpty: values['include-empty'],
  });
  const report = aggregateUsage(parsed, pricingConfig, {
    useUtc: values.utc,
  });

  const html = generateHtmlReport(report);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');

  if (values.json) {
    const jsonPath = path.resolve(values.json);
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  }

  // Compact CLI summary
  const t = report.totals;
  const cachePct = (t.cacheHitRate * 100).toFixed(1).replace('.', ',');
  console.log('Gemini CLI Usage Report erstellt');
  console.log('----------------------------------------');
  console.log(`Quelle:         ${report.meta.geminiRoot}`);
  console.log(`.env geladen:   ${envState.loaded ? envState.path : 'nein (Standardwerte / process.env)'}`);
  console.log(`Zeitraum:       ${report.meta.dateRange.from || '–'} bis ${report.meta.dateRange.to || '–'}`);
  console.log(`Sessions:       ${formatNumber(t.sessions)} (${formatNumber(t.prompts)} Prompts, ${formatNumber(t.turns)} API-Turns)`);
  console.log(`Aktive Dauer:   ${formatDuration(t.activeDurationMs)} (Idle-Schwelle ${idleMinutes}m)`);
  console.log(`Total Tokens:   ${formatNumber(t.totalTokens)} (Cache-Rate: ${cachePct}%)`);
  console.log(`Kosten (${pricingConfig.currency.code}):  ${formatCost(t.cost, pricingConfig.currency)} (Cache-Ersparnis: ${formatCost(t.cacheSavings, pricingConfig.currency)})`);
  if (report.meta.unpricedModels.length > 0) {
    const missing = report.meta.unpricedModels.map((m) => m.model).join(', ');
    console.log(`Ohne Preis:     ${missing} (siehe .env.example)`);
  }
  console.log(`HTML-Report:    ${outPath}`);
  if (values.json) {
    console.log(`JSON-Export:    ${path.resolve(values.json)}`);
  }

  if (values.open) {
    openInBrowser(outPath);
  }
}

try {
  main();
} catch (err) {
  console.error(`Fehler: ${err.message}`);
  process.exit(1);
}
