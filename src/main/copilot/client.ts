import { badRequest, rateLimited, unauthorized, upstream } from '../../shared/errors'
import type { ChatCompletionChunk, ChatCompletionRequest } from '../../shared/protocol'
import type { ModelInfo, Quota } from '../../shared/types'
import type { Logger } from '../util/logger'
import type { CopilotTokenService } from './token'

export interface CopilotClientOptions {
  tokenService: Pick<CopilotTokenService, 'getToken'>
  fetchImpl?: typeof fetch
  logger?: Logger
}

interface CopilotModelsResponse {
  data?: Array<{
    id: string
    name?: string
    vendor?: string
  }>
}

interface CopilotQuotaSnapshot {
  quota_remaining: number
  entitlement: number
  percent_remaining?: number
  quota_reset_at?: string
}

interface CopilotUserResponse {
  quota_snapshots?: {
    chat?: CopilotQuotaSnapshot
  }
}

export class CopilotClient {
  private readonly tokenService: Pick<CopilotTokenService, 'getToken'>
  private readonly fetchImpl: typeof fetch
  private readonly logger?: Logger

  constructor(options: CopilotClientOptions) {
    this.tokenService = options.tokenService
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.logger = options.logger
  }

  async *chatCompletionsStream(
    githubToken: string,
    request: ChatCompletionRequest,
    signal?: AbortSignal
  ): AsyncGenerator<ChatCompletionChunk> {
    const { token, apiBase } = await this.tokenService.getToken(githubToken)

    let response: Response
    try {
      response = await this.fetchImpl(`${apiBase}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Copilot-Integration-Id': 'vscode-chat',
          'Editor-Version': 'vscode/1.104.0',
          'Editor-Plugin-Version': 'copilot-chat/0.26.0',
          'User-Agent': 'GitHubCopilotChat/0.26.0',
          Accept: 'text/event-stream'
        },
        body: JSON.stringify({ ...request, stream: true }),
        signal
      })
    } catch {
      this.logger?.warn('Copilot chat request failed')
      throw upstream('Copilot chat request failed')
    }

    if (!response.ok) {
      throw this.mapResponseError(response.status, 'Copilot chat request failed')
    }
    if (!response.body) {
      throw upstream('Copilot chat response has no body')
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    const processLine = (line: string): ChatCompletionChunk | 'DONE' | null => {
      const trimmed = line.trim()
      if (trimmed === '' || trimmed.startsWith(':')) return null
      if (!trimmed.startsWith('data:')) return null

      const data = trimmed.slice('data:'.length).trimStart()
      if (data === '[DONE]') return 'DONE'

      try {
        return JSON.parse(data) as ChatCompletionChunk
      } catch {
        throw upstream('Copilot chat stream returned invalid JSON')
      }
    }

    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          const result = processLine(line)
          if (result === 'DONE') return
          if (result) yield result
        }
      }

      buffer += decoder.decode()
      if (buffer !== '') {
        const result = processLine(buffer)
        if (result === 'DONE') return
        if (result) yield result
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error) throw error
      this.logger?.warn('Copilot chat stream failed')
      throw upstream('Copilot chat stream failed')
    } finally {
      reader.releaseLock()
    }
  }

  async models(githubToken: string): Promise<ModelInfo[]> {
    const { token, apiBase } = await this.tokenService.getToken(githubToken)

    let response: Response
    try {
      response = await this.fetchImpl(`${apiBase}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Copilot-Integration-Id': 'vscode-chat',
          'Editor-Version': 'vscode/1.104.0',
          'Editor-Plugin-Version': 'copilot-chat/0.26.0',
          'User-Agent': 'GitHubCopilotChat/0.26.0',
          Accept: 'application/json'
        }
      })
    } catch {
      this.logger?.warn('Copilot models request failed')
      throw upstream('Copilot models request failed')
    }

    if (!response.ok) {
      throw this.mapResponseError(response.status, 'Copilot models request failed')
    }

    try {
      const body = (await response.json()) as CopilotModelsResponse
      return (body.data ?? []).map((model) => ({
        id: model.id,
        ...(model.name === undefined ? {} : { name: model.name }),
        ...(model.vendor === undefined ? {} : { vendor: model.vendor })
      }))
    } catch (error) {
      if (error instanceof Error && 'code' in error) throw error
      this.logger?.warn('Copilot models response was invalid')
      throw upstream('Copilot models response was invalid')
    }
  }

  async userQuota(githubToken: string): Promise<Quota> {
    let response: Response
    try {
      response = await this.fetchImpl('https://api.github.com/copilot_internal/user', {
        method: 'GET',
        headers: {
          Authorization: `token ${githubToken}`,
          Accept: 'application/json',
          'User-Agent': 'GitHubCopilotChat/0.26.0'
        }
      })
    } catch {
      this.logger?.warn('Copilot quota request failed')
      throw upstream('Copilot quota request failed')
    }

    if (!response.ok) {
      throw this.mapResponseError(response.status, 'Copilot quota request failed')
    }

    try {
      const body = (await response.json()) as CopilotUserResponse
      const chat = body.quota_snapshots?.chat
      if (!chat) return {}

      const remainingPercent =
        chat.percent_remaining ??
        (chat.entitlement === 0
          ? undefined
          : (chat.quota_remaining / chat.entitlement) * 100)

      return {
        ...(chat.quota_remaining === undefined ? {} : { chatRemaining: chat.quota_remaining }),
        ...(chat.entitlement === undefined ? {} : { chatEntitlement: chat.entitlement }),
        ...(remainingPercent === undefined ? {} : { chatRemainingPercent: remainingPercent }),
        ...(chat.quota_reset_at === undefined ? {} : { resetAt: chat.quota_reset_at })
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error) throw error
      this.logger?.warn('Copilot quota response was invalid')
      throw upstream('Copilot quota response was invalid')
    }
  }

  private mapResponseError(status: number, message: string) {
    const details = { upstreamStatus: status }
    if (status === 401 || status === 403) {
      this.logger?.warn(`${message}: unauthorized`)
      return unauthorized(message, details)
    }
    if (status === 429) {
      this.logger?.warn(`${message}: rate limited`)
      return rateLimited(message, details)
    }
    if (status === 400) {
      this.logger?.warn(`${message}: bad request`)
      return badRequest(message, details)
    }
    this.logger?.warn(`${message}: upstream error`)
    return upstream(message, status)
  }
}
