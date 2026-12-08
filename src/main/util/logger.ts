export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogMeta = Record<string, unknown>
export type LogSink = (line: string) => void

export interface Logger {
  debug(msg: string, meta?: LogMeta): void
  info(msg: string, meta?: LogMeta): void
  warn(msg: string, meta?: LogMeta): void
  error(msg: string, meta?: LogMeta): void
}

export interface LoggerOptions {
  level?: LogLevel
  sink?: LogSink
}

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3
}

const REDACTED_KEYS = new Set(['token', 'authorization', 'apikey', 'gatewaykey'])
const SECRET_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /gh[pousr]_[A-Za-z0-9]+/g,
  /github_pat_[A-Za-z0-9_]+/g,
  /tid=[^&\s]+/gi
]

function redactString(value: string): string {
  return SECRET_PATTERNS.reduce(
    (result, pattern) =>
      result.replace(pattern, (match) => {
        if (match.toLowerCase().startsWith('bearer')) return 'Bearer ***'
        if (match.toLowerCase().startsWith('tid=')) return 'tid=***'
        return '***'
      }),
    value
  )
}

function redact(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactString(value)
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    return value.map((item) => redact(item, seen))
  }
  if (typeof value === 'object' && value !== null) {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        REDACTED_KEYS.has(key.toLowerCase()) ? '***' : redact(item, seen)
      ])
    )
  }
  return value
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const minimumLevel = options.level ?? 'info'
  const sink = options.sink ?? ((line: string) => console.log(line))

  const write = (level: LogLevel, msg: string, meta?: LogMeta): void => {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minimumLevel]) return
    const entry = {
      ...(meta === undefined ? {} : (redact(meta, new WeakSet()) as LogMeta)),
      ts: new Date().toISOString(),
      level,
      msg: redactString(msg)
    }
    sink(JSON.stringify(entry))
  }

  return {
    debug: (msg, meta) => write('debug', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    error: (msg, meta) => write('error', msg, meta)
  }
}
