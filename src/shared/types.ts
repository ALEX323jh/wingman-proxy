export type AccountStatus =
  | 'healthy'
  | 'cooldown'
  | 'exhausted'
  | 'disabled'
  | 'error'
  | 'unknown'
  | 'unsupported'

export interface Account {
  id: string
  name: string
  login?: string
  token: string
  priority: number
  enabled: boolean
  manual: boolean
  thresholdPercent: number
  quotaPercent?: number
  createdAt: string
  updatedAt: string
  status: AccountStatus
  cooldownUntil?: string
  lastError?: string
  lastCheckedAt?: string
}

export type TokenKind = 'oauth' | 'pat' | 'unknown'

export type AccountPublic = Omit<Account, 'token'> & { hasToken: boolean; tokenKind: TokenKind }

export interface RouterConfig {
  strategy: 'least-remaining' | 'priority'
  thresholdPercent: number
  sticky: boolean
  cooldownMs: number
}

export interface Settings {
  port: number
  host: '127.0.0.1'
  gatewayKey?: string
  defaultModel: string
  theme: 'dark' | 'light'
  startWithWindows: boolean
  router: RouterConfig
}

export type SettingsPublic = Omit<Settings, 'gatewayKey'> & {
  hasGatewayKey: boolean
  gatewayKeyLegacy: boolean
  gatewayKeyHint?: string
}

export interface Quota {
  chatRemainingPercent?: number
  chatEntitlement?: number
  chatRemaining?: number
  resetAt?: string
  raw?: unknown
}

export interface ModelInfo {
  id: string
  name?: string
  vendor?: string
  enabled?: boolean
}

export interface RequestLog {
  id: string
  ts: string
  endpoint: string
  model: string
  accountId?: string
  accountName?: string
  status: number
  latencyMs: number
  errorCode?: string
}
