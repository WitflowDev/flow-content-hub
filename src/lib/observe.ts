type MetricName = 'drive.list.ms' | 'auth.rejected' | 'library.index.hit' | 'library.index.miss'

type MetricStat = {
  count: number
  total: number
}

const metrics = new Map<MetricName, MetricStat>()

const STACK_LINE_LIMIT = 12
const STACK_CHAR_LIMIT = 1500

export type MetricReading = {
  name: MetricName
  count: number
  total: number
}

export function recordMetric(name: MetricName, value = 1): void {
  const current = metrics.get(name) ?? { count: 0, total: 0 }
  current.count += 1
  current.total += value
  metrics.set(name, current)
}

export function readMetrics(): MetricReading[] {
  return [...metrics.entries()].map(([name, stat]) => ({ name, count: stat.count, total: stat.total }))
}

export function reportError(scope: string, error: unknown): void {
  const rawMessage = error instanceof Error ? error.message : String(error)
  const rawStack = error instanceof Error ? (error.stack ?? '') : ''
  const message = sanitizeLogText(rawMessage) || 'The operation failed.'
  const stack = truncateStack(sanitizeLogText(rawStack))
  console.error(JSON.stringify({ scope, message, ...(stack ? { stack } : {}), at: new Date().toISOString() }))
  const dsn = process.env.SENTRY_DSN?.trim()
  if (!dsn) return
  void sendSentry(dsn, scope, message)
}

function sanitizeLogText(value: string): string {
  return value
    .replace(/-----BEGIN[\s\S]*?-----END [A-Z0-9 ]+-----/g, '[redacted]')
    .replace(/ya29\.[A-Za-z0-9_-]+/g, '[redacted-token]')
    .replace(/(refresh_token|client_secret|password|passwd)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/[^\n]*\b(?:BEGIN|PRIVATE)\b[^\n]*/g, '[redacted]')
}

function truncateStack(stack: string): string {
  if (!stack) return ''
  const lines = stack.split('\n').slice(0, STACK_LINE_LIMIT).join('\n')
  if (lines.length <= STACK_CHAR_LIMIT) return lines
  return `${lines.slice(0, STACK_CHAR_LIMIT)}…`
}

function sendSentry(dsn: string, scope: string, message: string): Promise<void> {
  let store = ''
  try {
    const parsed = new URL(dsn)
    const key = parsed.username
    const project = parsed.pathname.replaceAll('/', '')
    if (!key || !project) return Promise.resolve()
    store = `${parsed.protocol}//${parsed.host}/api/${project}/store/?sentry_version=7&sentry_key=${encodeURIComponent(key)}`
  } catch {
    return Promise.resolve()
  }
  return fetch(store, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: `${scope}: ${message}`,
      level: 'error',
      platform: 'node',
    }),
  }).then(() => undefined, () => undefined)
}
