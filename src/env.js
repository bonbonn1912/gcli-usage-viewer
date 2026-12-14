import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Normalize a Gemini model ID into an uppercase env-safe key.
 * Example: "gemini-3.1-pro-preview-customtools" -> "GEMINI_3_1_PRO_PREVIEW_CUSTOMTOOLS"
 */
export function normalizeModelKey(modelName) {
  return String(modelName || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Parse a decimal number from env (supports both "." and German "," decimal separators).
 */
export function parseEnvNumber(raw) {
  if (raw === undefined || raw === null) return undefined;
  const cleaned = String(raw).trim().replace(',', '.');
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : undefined;
}

/**
 * Parse .env file content into a key-value map.
 * Supports LF/CRLF, UTF-8 BOM, comments, optional "export ", single/double quotes.
 */
export function parseDotEnv(content) {
  const result = {};
  const normalized = content.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    const key = match[1];
    let val = match[2].trim();

    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      const quote = val[0];
      val = val.slice(1, -1);
      if (quote === '"') {
        val = val
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    } else {
      // Strip inline comment preceded by whitespace
      const commentIdx = val.search(/\s+#/);
      if (commentIdx !== -1) {
        val = val.slice(0, commentIdx).trim();
      }
    }

    result[key] = val;
  }

  return result;
}

/**
 * Load environment variables from a .env file, letting existing process.env values take precedence.
 */
export function loadEnvFile(envPath) {
  const resolved = path.resolve(envPath);
  if (!fs.existsSync(resolved)) {
    return { loaded: false, path: resolved, fileVars: {}, env: { ...process.env } };
  }
  const content = fs.readFileSync(resolved, 'utf8');
  const fileVars = parseDotEnv(content);
  const env = { ...fileVars, ...process.env };
  return { loaded: true, path: resolved, fileVars, env };
}

/**
 * Expand leading "~" or "%USERPROFILE%" so paths work smoothly on macOS, Linux, and Windows.
 */
export function expandUserPath(inputPath) {
  if (!inputPath) return path.join(os.homedir(), '.gemini');
  let expanded = String(inputPath).trim();
  if (expanded === '~') {
    expanded = os.homedir();
  } else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    expanded = path.join(os.homedir(), expanded.slice(2));
  } else if (/^%USERPROFILE%([\\/]|$)/i.test(expanded)) {
    expanded = path.join(os.homedir(), expanded.replace(/^%USERPROFILE%[\\/]?/i, ''));
  }
  return path.resolve(expanded);
}

/**
 * Resolve currency display settings from env.
 */
export function resolveCurrency(env) {
  const code = (env.CURRENCY || 'USD').trim().toUpperCase();
  const symbolMap = {
    USD: '$',
    EUR: '€',
    GBP: '£',
    CHF: 'CHF ',
    JPY: '¥',
  };
  const symbol = env.CURRENCY_SYMBOL !== undefined
    ? env.CURRENCY_SYMBOL
    : (symbolMap[code] ?? `${code} `);
  return { code, symbol };
}

/**
 * Build a pricing table from environment variables.
 *
 * Supported formats:
 * 1) PRICE_<MODEL_KEY>_INPUT / _CACHED / _OUTPUT / _THOUGHTS / _TOOL (per 1M tokens)
 * 2) MODEL_PRICES_JSON='{"gemini-2.5-flash":{"input":0.3,"cached":0.03,"output":2.5}}'
 */
export function parsePricingConfig(env) {
  const entries = new Map();

  const ensureEntry = (key, label = null) => {
    if (!entries.has(key)) {
      entries.set(key, {
        key,
        label: label || key,
        input: undefined,
        cached: undefined,
        output: undefined,
        thoughts: undefined,
        tool: undefined,
      });
    } else if (label && entries.get(key).label === key) {
      entries.get(key).label = label;
    }
    return entries.get(key);
  };

  // 1. Parse PRICE_<MODEL_KEY>_<FIELD>
  const priceVarRe = /^PRICE_([A-Z0-9_]+)_(INPUT|CACHED|OUTPUT|THOUGHTS|TOOL)$/;
  for (const [k, rawVal] of Object.entries(env)) {
    const match = k.match(priceVarRe);
    if (!match) continue;
    const modelKey = match[1];
    const field = match[2].toLowerCase();
    const num = parseEnvNumber(rawVal);
    if (num === undefined || num < 0) continue;
    const entry = ensureEntry(modelKey);
    entry[field] = num;
  }

  // 2. Parse optional MODEL_PRICES_JSON (can supplement or override)
  if (env.MODEL_PRICES_JSON && String(env.MODEL_PRICES_JSON).trim()) {
    try {
      const parsed = JSON.parse(env.MODEL_PRICES_JSON);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [modelName, spec] of Object.entries(parsed)) {
          if (!spec || typeof spec !== 'object') continue;
          const modelKey = normalizeModelKey(modelName);
          if (!modelKey) continue;
          const entry = ensureEntry(modelKey, modelName);
          for (const field of ['input', 'cached', 'output', 'thoughts', 'tool']) {
            const num = parseEnvNumber(spec[field]);
            if (num !== undefined && num >= 0) {
              entry[field] = num;
            }
          }
        }
      }
    } catch (err) {
      throw new Error(`Ungültiges JSON in MODEL_PRICES_JSON: ${err.message}`);
    }
  }

  // Finalize defaults within each configured entry
  const finalized = new Map();
  for (const [key, raw] of entries.entries()) {
    const input = raw.input ?? 0;
    const output = raw.output ?? 0;
    const cached = raw.cached ?? input;
    const thoughts = raw.thoughts ?? output;
    const tool = raw.tool ?? input;
    finalized.set(key, {
      key,
      label: env[`PRICE_${key}_LABEL`]?.trim() || raw.label,
      compare: env[`PRICE_${key}_COMPARE`]?.toLowerCase() === 'true',
      comparable: key !== 'DEFAULT' && raw.input !== undefined && raw.output !== undefined
        && env[`PRICE_${key}_TYPE`]?.toLowerCase() !== 'audio',
      input,
      cached,
      output,
      thoughts,
      tool,
      cachedConfigured: raw.cached !== undefined,
      thoughtsConfigured: raw.thoughts !== undefined,
    });
  }

  const currency = resolveCurrency(env);
  return {
    currency,
    entries: finalized,
    resolveModelPrice(modelName) {
      if (!modelName) return null;
      const targetKey = normalizeModelKey(modelName);
      if (!targetKey) return null;

      // 1. Exact match
      if (finalized.has(targetKey)) {
        return { ...finalized.get(targetKey), matchType: 'exact' };
      }

      // 2. Longest prefix match (at underscore boundary)
      let bestMatch = null;
      for (const [cfgKey, cfg] of finalized.entries()) {
        if (cfgKey === 'DEFAULT') continue;
        if (targetKey.startsWith(`${cfgKey}_`)) {
          if (!bestMatch || cfgKey.length > bestMatch.key.length) {
            bestMatch = cfg;
          }
        }
      }
      if (bestMatch) {
        return { ...bestMatch, matchType: 'prefix' };
      }

      // 3. Fallback DEFAULT
      if (finalized.has('DEFAULT')) {
        return { ...finalized.get('DEFAULT'), matchType: 'default' };
      }

      return null;
    },
  };
}

/**
 * Calculate token cost and cache savings for a single token payload using resolved model pricing.
 * Note: In Gemini CLI logs, `tokens.input` ALREADY includes `tokens.cached`.
 */
export function calculateTokenCost(tokens, price) {
  if (!price || !tokens) {
    return {
      configured: false,
      totalCost: 0,
      inputCost: 0,
      cachedCost: 0,
      outputCost: 0,
      thoughtsCost: 0,
      toolCost: 0,
      cacheSavings: 0,
    };
  }

  const totalInput = Math.max(0, Number(tokens.input) || 0);
  const cached = Math.min(totalInput, Math.max(0, Number(tokens.cached) || 0));
  const uncachedInput = Math.max(0, totalInput - cached);
  const output = Math.max(0, Number(tokens.output) || 0);
  const thoughts = Math.max(0, Number(tokens.thoughts) || 0);
  const tool = Math.max(0, Number(tokens.tool) || 0);

  const inputCost = (uncachedInput / 1_000_000) * price.input;
  const cachedCost = (cached / 1_000_000) * price.cached;
  const outputCost = (output / 1_000_000) * price.output;
  const thoughtsCost = (thoughts / 1_000_000) * price.thoughts;
  const toolCost = (tool / 1_000_000) * price.tool;
  const totalCost = inputCost + cachedCost + outputCost + thoughtsCost + toolCost;
  const cacheSavings = (cached / 1_000_000) * Math.max(0, price.input - price.cached);

  return {
    configured: true,
    totalCost,
    inputCost,
    cachedCost,
    outputCost,
    thoughtsCost,
    toolCost,
    cacheSavings,
  };
}
