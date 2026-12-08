import { rateLimited, unauthorized, upstream } from '../../shared/errors'
import type { Logger } from '../util/logger'

export type GithubTokenKind = 'oauth' | 'pat' | 'unknown'

export function classifyGithubToken(token: string): GithubTokenKind {
  if (token.startsWith('gho_') || token.startsWith('ghu_')) return 'oauth'
  if (token.startsWith('github_pat_') || token.startsWith('ghp_')) return 'pat'
  return 'unknown'
}

export interface CopilotToken {
  token: string
  expiresAt: number
  apiBase: string
  kind?: GithubTokenKind
  plan?: string
  sku?: string
}

export interface CopilotTokenServiceOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  logger?: Logger
  ttlMs?: number
}

interface CopilotTokenResponse {
  endpoints?: {
    api?: string
  }
  copilot_plan?: string
  access_type_sku?: string
}

export class CopilotTokenService {
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly logger?: Logger
  private readonly ttlMs: number
  private readonly cache = new Map<string, CopilotToken>()

  constructor(options: CopilotTokenServiceOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.now = options.now ?? Date.now
    this.logger = options.logger
    this.ttlMs = options.ttlMs ?? 3_600_000
  }

  async getToken(githubToken: string): Promise<CopilotToken> {
    const cached = this.cache.get(githubToken)
    if (cached && this.now() < cached.expiresAt) {
      return cached
    }

    try {
      const response = await this.fetchImpl(
        'https://api.github.com/copilot_internal/user',
        {
          method: 'GET',
          headers: {
            Authorization: `token ${githubToken}`,
            Accept: 'application/json',
            'User-Agent': 'GitHubCopilotChat/0.26.0',
            'Copilot-Integration-Id': 'vscode-chat',
            'Editor-Version': 'vscode/1.104.0',
            'Editor-Plugin-Version': 'copilot-chat/0.26.0'
          }
        }
      )

      if (!response.ok) {
        const status = response.status
        if (status === 401 || status === 403) {
          this.logger?.warn('Copilot user lookup was unauthorized')
          throw unauthorized('Copilot user lookup failed', { upstreamStatus: status })
        }
        if (status === 429) {
          this.logger?.warn('Copilot user lookup was rate limited')
          throw rateLimited('Copilot user lookup failed', { upstreamStatus: status })
        }
        this.logger?.warn('Copilot user lookup failed', { upstreamStatus: status })
        throw upstream('Copilot user lookup failed', status)
      }

      const body = (await response.json()) as CopilotTokenResponse
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw upstream('Copilot user lookup failed')
      }

      const copilotToken: CopilotToken = {
        token: githubToken,
        expiresAt: this.now() + this.ttlMs,
        apiBase: body.endpoints?.api ?? 'https://api.githubcopilot.com',
        kind: classifyGithubToken(githubToken),
        ...(typeof body.copilot_plan === 'string' ? { plan: body.copilot_plan } : {}),
        ...(typeof body.access_type_sku === 'string' ? { sku: body.access_type_sku } : {})
      }
      this.cache.set(githubToken, copilotToken)
      return copilotToken
    } catch (error) {
      if (error instanceof Error && 'code' in error) throw error
      this.logger?.warn('Copilot user lookup request failed')
      throw upstream('Copilot user lookup failed')
    }
  }

  invalidate(githubToken: string): void {
    this.cache.delete(githubToken)
  }
}
