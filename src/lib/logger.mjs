const MAX_DIAGNOSTICS = 100
const SENSITIVE_KEY = /token|password|secret|apikey|authorization|email|lat|lng|cookie/i

function sanitizeDetail(detail) {
  if (!detail || typeof detail !== "object") return {}
  const out = {}
  for (const [key, value] of Object.entries(detail)) {
    if (SENSITIVE_KEY.test(key) || value === undefined) continue
    out[key] = value instanceof Error ? value.message : value
  }
  return out
}

export function getDiagnostics() {
  return Array.isArray(globalThis.__APriceLogBuffer) ? [...globalThis.__APriceLogBuffer] : []
}

export function logDiagnostic(scope, level, event, detail = {}) {
  const entry = {
    ts: new Date().toISOString(),
    scope: String(scope || "app"),
    level: String(level || "info"),
    event: String(event || "event"),
    ...sanitizeDetail(detail),
  }
  const buffer = (globalThis.__APriceLogBuffer ||= [])
  buffer.push(entry)
  if (buffer.length > MAX_DIAGNOSTICS) buffer.splice(0, buffer.length - MAX_DIAGNOSTICS)

  const isTest = typeof process !== "undefined" && Boolean(process.env?.NODE_TEST_CONTEXT)
  if (!isTest && (level === "error" || level === "warn")) {
    const fn = level === "error" ? console.error : console.warn
    fn(`[aaprice:${entry.scope}] ${entry.event}`, sanitizeDetail(detail))
  }
  return entry
}
