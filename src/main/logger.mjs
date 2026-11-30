/**
 * Pi Halo — structured main-process logger with secret redaction and bounded ring buffer.
 *
 * @typedef {'debug'|'info'|'warn'|'error'} LogLevel
 * @typedef {{ at: string, level: LogLevel, scope: string, message: string, detail?: string }} LogEntry
 * @typedef {{
 *   debug: (message: unknown, detail?: unknown) => LogEntry,
 *   info: (message: unknown, detail?: unknown) => LogEntry,
 *   warn: (message: unknown, detail?: unknown) => LogEntry,
 *   error: (message: unknown, detail?: unknown) => LogEntry,
 * }} ScopedLogger
 */

const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });
const MAX_ENTRIES = 500;
/** @type {LogEntry[]} */
const ring = [];

/** @type {Array<[RegExp, string]>} */
const SECRET_PATTERNS = [
  [/(\bBearer\s+)[^\s"',;]+/gi, '$1***'],
  [/\b(sk-[A-Za-z0-9_-]{8,})\b/g, 'sk-***'],
  [/([?&](?:key|api_key|token|access_token|secret)=)[^&\s"']+/gi, '$1***'],
  [/((?:password|secret|token|apiKey|api_key)["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1***'],
];

/**
 * Redact bearer tokens, API keys, and query secrets from log text.
 * @param {unknown} value
 * @returns {string}
 */
export function redactText(value) {
  let text = String(value ?? '');
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

function activeLevel() {
  const raw = String(process.env.HALO_LOG_LEVEL || 'info').toLowerCase();
  return LEVELS[raw] ?? LEVELS.info;
}

function record(level, scope, message, detail) {
  const entry = {
    at: new Date().toISOString(),
    level,
    scope,
    message: redactText(message),
    ...(detail !== undefined ? { detail: redactText(typeof detail === 'string' ? detail : JSON.stringify(detail)) } : {}),
  };
  ring.push(entry);
  if (ring.length > MAX_ENTRIES) ring.shift();
  if (LEVELS[level] < activeLevel()) return entry;
  const line = `[${entry.scope}] ${entry.message}${entry.detail ? ' ' + entry.detail : ''}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  return entry;
}

/**
 * Create a scoped logger writing to stdout/stderr and the bounded diagnostic ring buffer.
 * @param {string} scope
 * @returns {ScopedLogger}
 */
export function createLogger(scope) {
  return {
    debug: (message, detail) => record('debug', scope, message, detail),
    info: (message, detail) => record('info', scope, message, detail),
    warn: (message, detail) => record('warn', scope, message, detail),
    error: (message, detail) => record('error', scope, message, detail),
  };
}

/**
 * Return up to `limit` most recent log entries from the ring buffer.
 * @param {number} [limit=200]
 * @returns {LogEntry[]}
 */
export function getRecentLogs(limit = 200) {
  const count = Math.max(0, Math.min(MAX_ENTRIES, Math.floor(Number(limit) || 200)));
  return count ? ring.slice(-count) : [];
}

/** Clear all buffered diagnostic entries (primarily for tests). */
export function clearRecentLogs() {
  ring.length = 0;
}
