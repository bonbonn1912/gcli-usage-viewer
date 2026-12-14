import fs from 'node:fs';
import path from 'node:path';

/**
 * Recursively find all .jsonl and .json session files under a chats directory.
 */
function walkChatFiles(dir, results = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkChatFiles(fullPath, results);
    } else if (entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.json'))) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Load mapping from project slug -> original workspace path using projects.json and .project_root files.
 */
function loadProjectRoots(geminiRoot, tmpDir) {
  const slugToRoot = new Map();

  // 1. projects.json maps "/abs/path" -> "slug"
  const projectsJsonPath = path.join(geminiRoot, 'projects.json');
  if (fs.existsSync(projectsJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(projectsJsonPath, 'utf8'));
      const projectsObj = parsed && typeof parsed.projects === 'object' ? parsed.projects : {};
      for (const [rootPath, slug] of Object.entries(projectsObj)) {
        if (typeof slug === 'string' && slug && !slugToRoot.has(slug)) {
          slugToRoot.set(slug, rootPath);
        }
      }
    } catch {
      // Ignore malformed projects.json
    }
  }

  // 2. .project_root inside each tmp/<slug> folder
  try {
    for (const entry of fs.readdirSync(tmpDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (slugToRoot.has(entry.name)) continue;
      const prFile = path.join(tmpDir, entry.name, '.project_root');
      if (fs.existsSync(prFile)) {
        const content = fs.readFileSync(prFile, 'utf8').trim();
        if (content) slugToRoot.set(entry.name, content);
      }
    }
  } catch {
    // Ignore read errors
  }

  return slugToRoot;
}

/**
 * Extract human-authored prompt text from a user message, returning null for tool functionResponses
 * or pure <session_context> initialization messages.
 */
export function extractUserPromptText(msg) {
  if (!msg || msg.type !== 'user') return null;
  const content = msg.content;

  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (!trimmed || trimmed.startsWith('<session_context>')) return null;
    return trimmed;
  }

  if (Array.isArray(content)) {
    const hasFunctionResponse = content.some(
      (part) => part && typeof part === 'object' && 'functionResponse' in part,
    );
    if (hasFunctionResponse) return null;

    const textParts = [];
    let hasMedia = false;
    for (const part of content) {
      if (typeof part === 'string') {
        const t = part.trim();
        if (t && !t.startsWith('<session_context>')) textParts.push(t);
      } else if (part && typeof part === 'object') {
        if (typeof part.text === 'string') {
          const t = part.text.trim();
          if (t && !t.startsWith('<session_context>')) textParts.push(t);
        } else if ('inlineData' in part || 'fileData' in part) {
          hasMedia = true;
        }
      }
    }

    if (textParts.length > 0) return textParts.join(' ');
    if (hasMedia) return '[Attachment]';
    return null;
  }

  return null;
}

/**
 * Normalize a token object from a Gemini CLI message.
 * Note: `input` already includes `cached`. `total = input + output + thoughts + tool`.
 */
function normalizeTokens(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const input = Math.max(0, Number(raw.input) || 0);
  const cached = Math.min(input, Math.max(0, Number(raw.cached) || 0));
  const output = Math.max(0, Number(raw.output) || 0);
  const thoughts = Math.max(0, Number(raw.thoughts) || 0);
  const tool = Math.max(0, Number(raw.tool) || 0);
  const computedTotal = input + output + thoughts + tool;
  const total = Number.isFinite(Number(raw.total)) && Number(raw.total) > 0
    ? Number(raw.total)
    : computedTotal;

  if (total === 0 && input === 0 && output === 0 && thoughts === 0 && tool === 0) {
    return null;
  }

  return {
    input,
    uncachedInput: Math.max(0, input - cached),
    cached,
    output,
    thoughts,
    tool,
    total,
  };
}

function parseTimestampMs(ts) {
  if (!ts || typeof ts !== 'string') return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

function mergeMessage(map, msg, orderCounter) {
  if (!msg || typeof msg !== 'object') return;
  const id = typeof msg.id === 'string' && msg.id
    ? msg.id
    : `anon_${orderCounter.value++}`;

  const existing = map.get(id);
  const nextTokens = normalizeTokens(msg.tokens);

  if (!existing) {
    map.set(id, {
      id,
      type: msg.type || 'unknown',
      timestamp: msg.timestamp || null,
      timestampMs: parseTimestampMs(msg.timestamp),
      model: typeof msg.model === 'string' && msg.model ? msg.model : null,
      tokens: nextTokens,
      promptText: extractUserPromptText(msg),
      toolCallCount: Array.isArray(msg.toolCalls) ? msg.toolCalls.length : 0,
    });
    return;
  }

  // Merge updates for same message ID without losing token/model/prompt data
  existing.type = msg.type || existing.type;
  if (msg.timestamp && !existing.timestamp) {
    existing.timestamp = msg.timestamp;
    existing.timestampMs = parseTimestampMs(msg.timestamp);
  }
  if (typeof msg.model === 'string' && msg.model) {
    existing.model = msg.model;
  }
  if (nextTokens) {
    existing.tokens = nextTokens;
  }
  if (!existing.promptText) {
    const promptText = extractUserPromptText(msg);
    if (promptText) existing.promptText = promptText;
  }
  if (Array.isArray(msg.toolCalls) && msg.toolCalls.length > existing.toolCallCount) {
    existing.toolCallCount = msg.toolCalls.length;
  }
}

/**
 * Parse a single .jsonl or legacy .json chat file into raw session data.
 */
function parseChatFile(filePath, chatsDir, projectSlug) {
  const relToChats = path.relative(chatsDir, filePath);
  const isNested = relToChats.includes(path.sep);
  const content = fs.readFileSync(filePath, 'utf8');
  const orderCounter = { value: 0 };
  const messagesById = new Map();

  let sessionId = null;
  let startTime = null;
  let lastUpdated = null;
  let kind = isNested ? 'subagent' : 'main';
  let summary = null;
  let parseWarnings = 0;

  if (filePath.endsWith('.json')) {
    try {
      const obj = JSON.parse(content);
      if (obj && typeof obj === 'object') {
        sessionId = obj.sessionId || null;
        startTime = obj.startTime || null;
        lastUpdated = obj.lastUpdated || null;
        if (obj.kind) kind = obj.kind;
        if (obj.summary) summary = obj.summary;
        if (Array.isArray(obj.messages)) {
          for (const msg of obj.messages) {
            mergeMessage(messagesById, msg, orderCounter);
          }
        }
      }
    } catch {
      parseWarnings += 1;
    }
  } else {
    const lines = content.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        parseWarnings += 1;
        continue;
      }
      if (!obj || typeof obj !== 'object') continue;

      if (typeof obj.sessionId === 'string' && obj.sessionId && !sessionId) {
        sessionId = obj.sessionId;
      }
      if (typeof obj.startTime === 'string' && obj.startTime && !startTime) {
        startTime = obj.startTime;
      }
      if (typeof obj.lastUpdated === 'string' && obj.lastUpdated) {
        lastUpdated = obj.lastUpdated;
      }
      if (typeof obj.kind === 'string' && obj.kind) {
        kind = obj.kind;
      }

      if (obj.$set && typeof obj.$set === 'object') {
        const patch = obj.$set;
        if (typeof patch.sessionId === 'string' && patch.sessionId && !sessionId) {
          sessionId = patch.sessionId;
        }
        if (typeof patch.lastUpdated === 'string' && patch.lastUpdated) {
          lastUpdated = patch.lastUpdated;
        }
        if (typeof patch.summary === 'string' && patch.summary) {
          summary = patch.summary;
        }
        if (Array.isArray(patch.messages)) {
          for (const msg of patch.messages) {
            mergeMessage(messagesById, msg, orderCounter);
          }
        }
      }

      if ('id' in obj || 'type' in obj) {
        mergeMessage(messagesById, obj, orderCounter);
      }
    }
  }

  // Fallback session ID from filename if header was missing
  if (!sessionId) {
    sessionId = `file:${projectSlug}/${relToChats.replace(/\\/g, '/')}`;
  }

  return {
    sessionId,
    projectSlug,
    kind,
    summary,
    startTime,
    lastUpdated,
    files: [filePath],
    messagesById,
    parseWarnings,
  };
}

/**
 * Format a short single-line preview of a prompt.
 */
function makePromptPreview(text, maxLen = 120) {
  if (!text) return '';
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

/**
 * Resolve the tmp directory from either ~/.gemini or ~/.gemini/tmp.
 */
export function resolveGeminiPaths(inputDir) {
  const resolved = path.resolve(inputDir);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Verzeichnis existiert nicht: ${resolved}`);
  }

  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Pfad ist kein Verzeichnis: ${resolved}`);
  }

  const candidateTmp = path.join(resolved, 'tmp');
  if (fs.existsSync(candidateTmp) && fs.statSync(candidateTmp).isDirectory()) {
    return { geminiRoot: resolved, tmpDir: candidateTmp };
  }

  // User may have passed ~/.gemini/tmp directly
  if (path.basename(resolved) === 'tmp') {
    return { geminiRoot: path.dirname(resolved), tmpDir: resolved };
  }

  // Or a custom folder that directly contains project subdirectories with chats/
  return { geminiRoot: resolved, tmpDir: resolved };
}

/**
 * Scan and parse all Gemini CLI sessions in a .gemini directory.
 */
export function parseGeminiDirectory(inputDir, options = {}) {
  const idleThresholdMinutes = Number.isFinite(options.idleThresholdMinutes) && options.idleThresholdMinutes > 0
    ? options.idleThresholdMinutes
    : 15;
  const idleThresholdMs = idleThresholdMinutes * 60 * 1000;
  const includeEmpty = Boolean(options.includeEmpty);

  const { geminiRoot, tmpDir } = resolveGeminiPaths(inputDir);
  const projectRoots = loadProjectRoots(geminiRoot, tmpDir);

  let projectEntries;
  try {
    projectEntries = fs.readdirSync(tmpDir, { withFileTypes: true });
  } catch (err) {
    throw new Error(`Konnte ${tmpDir} nicht lesen: ${err.message}`);
  }

  const rawByKey = new Map();
  let scannedFiles = 0;
  let totalParseWarnings = 0;

  for (const entry of projectEntries) {
    if (!entry.isDirectory()) continue;
    const projectSlug = entry.name;
    const chatsDir = path.join(tmpDir, projectSlug, 'chats');
    if (!fs.existsSync(chatsDir)) continue;

    const chatFiles = walkChatFiles(chatsDir);
    for (const filePath of chatFiles) {
      scannedFiles += 1;
      const parsed = parseChatFile(filePath, chatsDir, projectSlug);
      totalParseWarnings += parsed.parseWarnings;

      const mergeKey = `${projectSlug}::${parsed.sessionId}`;
      const existing = rawByKey.get(mergeKey);
      if (!existing) {
        rawByKey.set(mergeKey, parsed);
      } else {
        existing.files.push(...parsed.files);
        if (parsed.kind === 'subagent') existing.kind = 'subagent';
        if (parsed.summary) existing.summary = parsed.summary;
        if (parsed.startTime && (!existing.startTime || parsed.startTime < existing.startTime)) {
          existing.startTime = parsed.startTime;
        }
        if (parsed.lastUpdated && (!existing.lastUpdated || parsed.lastUpdated > existing.lastUpdated)) {
          existing.lastUpdated = parsed.lastUpdated;
        }
        for (const [mid, msg] of parsed.messagesById.entries()) {
          const prev = existing.messagesById.get(mid);
          if (!prev) {
            existing.messagesById.set(mid, msg);
          } else {
            if (msg.tokens && !prev.tokens) prev.tokens = msg.tokens;
            if (msg.model && !prev.model) prev.model = msg.model;
            if (msg.promptText && !prev.promptText) prev.promptText = msg.promptText;
          }
        }
      }
    }
  }

  const sessions = [];
  let skippedEmptySessions = 0;

  for (const raw of rawByKey.values()) {
    const messages = Array.from(raw.messagesById.values()).sort((a, b) => {
      if (a.timestampMs !== null && b.timestampMs !== null) {
        return a.timestampMs - b.timestampMs;
      }
      if (a.timestampMs !== null) return -1;
      if (b.timestampMs !== null) return 1;
      return 0;
    });

    const prompts = [];
    const turns = [];
    const allTimestamps = [];
    let toolCalls = 0;

    for (const msg of messages) {
      if (msg.timestampMs !== null) {
        allTimestamps.push(msg.timestampMs);
      }
      toolCalls += msg.toolCallCount || 0;

      if (msg.promptText) {
        prompts.push({
          id: msg.id,
          timestamp: msg.timestamp,
          timestampMs: msg.timestampMs,
          text: msg.promptText,
        });
      }

      if (msg.tokens) {
        turns.push({
          id: msg.id,
          timestamp: msg.timestamp || raw.startTime || raw.lastUpdated || null,
          timestampMs: msg.timestampMs ?? parseTimestampMs(raw.startTime) ?? parseTimestampMs(raw.lastUpdated),
          model: msg.model || 'unknown',
          tokens: msg.tokens,
        });
      }
    }

    const isEmpty = prompts.length === 0 && turns.length === 0;
    if (isEmpty && !includeEmpty) {
      skippedEmptySessions += 1;
      continue;
    }

    // Active duration segments (each consecutive gap <= idleThresholdMs attributed to the later message's timestamp)
    const durationSegments = [];
    let activeDurationMs = 0;
    for (let i = 1; i < allTimestamps.length; i += 1) {
      const gap = allTimestamps[i] - allTimestamps[i - 1];
      if (gap > 0 && gap <= idleThresholdMs) {
        activeDurationMs += gap;
        durationSegments.push({
          timestampMs: allTimestamps[i],
          durationMs: gap,
        });
      }
    }

    const startMs = allTimestamps.length > 0
      ? allTimestamps[0]
      : parseTimestampMs(raw.startTime) ?? parseTimestampMs(raw.lastUpdated);
    const endMs = allTimestamps.length > 0
      ? allTimestamps[allTimestamps.length - 1]
      : parseTimestampMs(raw.lastUpdated) ?? startMs;
    const wallDurationMs = startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) : 0;

    const modelsSet = new Set(turns.map((t) => t.model));

    sessions.push({
      sessionId: raw.sessionId,
      projectSlug: raw.projectSlug,
      projectRoot: projectRoots.get(raw.projectSlug) || null,
      kind: raw.kind,
      summary: raw.summary,
      firstPrompt: prompts.length > 0 ? makePromptPreview(prompts[0].text) : '',
      startTime: startMs !== null ? new Date(startMs).toISOString() : raw.startTime,
      startMs,
      endMs,
      activeDurationMs,
      wallDurationMs,
      durationSegments,
      promptCount: prompts.length,
      prompts: prompts.map((p) => ({
        timestampMs: p.timestampMs ?? startMs,
      })),
      turnCount: turns.length,
      toolCallCount: toolCalls,
      models: Array.from(modelsSet),
      turns,
      files: raw.files,
    });
  }

  sessions.sort((a, b) => (b.startMs ?? 0) - (a.startMs ?? 0));

  return {
    meta: {
      geminiRoot,
      tmpDir,
      scannedFiles,
      totalSessions: sessions.length,
      skippedEmptySessions,
      parseWarnings: totalParseWarnings,
      idleThresholdMinutes,
    },
    sessions,
  };
}
