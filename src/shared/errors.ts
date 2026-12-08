export type WingmanErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'ALL_ACCOUNTS_EXHAUSTED'
  | 'UPSTREAM_ERROR'
  | 'INTERNAL_ERROR'

const SECRET_KEY = /^(token|authorization|apikey|gatewaykey)$/i
const SECRET_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /gh[pousr]_[A-Za-z0-9]+/g,
  /github_pat_[A-Za-z0-9_]+/g,
  /tid=[^&\s]+/gi
]

function redactString(value: string): string {
  return SECRET_PATTERNS.reduce(
    (result, pattern) =>
      result.replace(pattern, (match) => (match.toLowerCase().startsWith('bearer') ? 'Bearer ***' : match.startsWith('tid=') ? 'tid=***' : '***')),
    value
  )
}

function sanitize(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactString(value)
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    return value.map((item) => sanitize(item, seen))
  }
  if (typeof value === 'object' && value !== null) {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SECRET_KEY.test(key) ? '***' : sanitize(item, seen)
      ])
    )
  }
  return value
}

export class WingmanError extends Error {
  readonly code: WingmanErrorCode
  readonly httpStatus: number
  readonly upstreamStatus?: number
  readonly details?: unknown

  constructor(
    code: WingmanErrorCode,
    message: string,
    httpStatus: number,
    options: { upstreamStatus?: number; details?: unknown } = {}
  ) {
    super(message)
    this.name = 'WingmanError'
    this.code = code
    this.httpStatus = httpStatus
    this.upstreamStatus = options.upstreamStatus
    this.details = options.details
  }

  toJSON(): {
    name: string
    code: WingmanErrorCode
    message: string
    httpStatus: number
    upstreamStatus?: number
    details?: unknown
  } {
    return {
      name: this.name,
      code: this.code,
      message: redactString(this.message),
      httpStatus: this.httpStatus,
      ...(this.upstreamStatus === undefined ? {} : { upstreamStatus: this.upstreamStatus }),
      ...(this.details === undefined ? {} : { details: sanitize(this.details, new WeakSet()) })
    }
  }
}

export function mapUpstreamStatus(status: number): WingmanErrorCode {
  if (status === 401 || status === 403) return 'UNAUTHORIZED'
  if (status === 404) return 'NOT_FOUND'
  if (status === 429) return 'RATE_LIMITED'
  if (status >= 400 && status < 500) return 'BAD_REQUEST'
  return 'UPSTREAM_ERROR'
}

export function badRequest(message: string, details?: unknown): WingmanError {
  return new WingmanError('BAD_REQUEST', message, 400, { details })
}

export function unauthorized(message = 'Unauthorized', details?: unknown): WingmanError {
  return new WingmanError('UNAUTHORIZED', message, 401, { details })
}

export function notFound(message = 'Not found', details?: unknown): WingmanError {
  return new WingmanError('NOT_FOUND', message, 404, { details })
}

export function rateLimited(message = 'Rate limited', details?: unknown): WingmanError {
  return new WingmanError('RATE_LIMITED', message, 429, { details })
}

export function allAccountsExhausted(
  message = 'All accounts exhausted',
  details?: unknown
): WingmanError {
  return new WingmanError('ALL_ACCOUNTS_EXHAUSTED', message, 503, { details })
}

export function upstream(
  message: string,
  upstreamStatus?: number,
  details?: unknown
): WingmanError {
  const code =
    upstreamStatus === undefined ? 'UPSTREAM_ERROR' : mapUpstreamStatus(upstreamStatus)
  const httpStatus = code === 'RATE_LIMITED' ? 429 : code === 'UNAUTHORIZED' ? 502 : 502
  return new WingmanError(code, message, httpStatus, { upstreamStatus, details })
}

export function internal(message = 'Internal server error', details?: unknown): WingmanError {
  return new WingmanError('INTERNAL_ERROR', message, 500, { details })
}
