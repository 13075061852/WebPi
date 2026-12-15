/** Shared by installation logs, exported diagnostics and the repair request.
 * Strip credentials before clipping text. Signed download links may contain
 * several independently sensitive query parameters.
 * @param {unknown} value
 */
export function redactDiagnostics(value) {
  return String(value ?? '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\b((?:https?|socks(?:4a?|5h?)?):\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/(\bhttps?:\/\/[^\s?#"'<>]+)\?[^\s"'<>]+/gi, '$1?[redacted]')
    .replace(/(\b(?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:[a-z][\w-]*[ \t]+)?[^\s"',;}]+/gi, '$1[redacted]')
    .replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^\r\n]*/gi, '$1[redacted]')
    .replace(/(\b(?:bearer|basic)\s+)[a-z\d._~+/=-]+/gi, '$1[redacted]')
    .replace(/(\b(?:(?:access|refresh|auth)[_-]?token|token|api[_-]?key|password|passwd|(?:client[_-]?)?secret|signature|sig)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"';,}&]+)/gi, '$1[redacted]')
    .replace(/\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_]+|github_pat_[a-z0-9_]+)\b/gi, '[redacted]');
}
