import { describe, expect, it, vi } from 'vitest'
import type { AccountPublic } from '../src/shared/types'
import type { ChatCompletionChunk } from '../src/shared/protocol'
import type { AccountStore } from '../src/main/store/accounts'
import type { CopilotClient } from '../src/main/copilot/client'
import type { Router } from '../src/main/router/router'
import { startServer } from '../src/main/server'
import { RequestLogBuffer } from '../src/main/server/requestLog'
import { unauthorized } from '../src/shared/errors'

const publicAccount: AccountPublic = {
  id: 'oauth-a',
  name: 'OAuth A',
  login: 'oauth-a',
  priority: 1,
  enabled: true,
  manual: false,
  thresholdPercent: 20,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  status: 'healthy',
  hasToken: true,
  tokenKind: 'oauth'
}

function fakeSelection() {
  return {
    account: {
      id: 'oauth-a',
      name: 'OAuth A',
      token: 'gho_test',
      priority: 1,
      enabled: true,
      manual: false,
      thresholdPercent: 20,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      status: 'healthy'
    },
    quota: {},
    remainingPercent: 90,
    warned: false
  }
}

function createDeps(gatewayKey?: string, requestLog?: RequestLogBuffer) {
  const select = vi.fn(async () => fakeSelection())
  const report429 = vi.fn()
  const reportSuccess = vi.fn()
  const recordRequest = vi.fn()
  const chatCompletionsStream = vi.fn(async function* () {
    const chunk: ChatCompletionChunk = {
      id: 'chat-a',
      object: 'chat.completion.chunk',
      created: 123,
      model: 'gpt-4o',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: 'Hello' },
          finish_reason: null
        }
      ]
    }
    yield chunk
    yield {
      ...chunk,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 }
    }
  })
  const models = vi.fn(async () => [{ id: 'gpt-4o' }])
  const list = vi.fn(async () => [publicAccount])

  return {
    accounts: { list } as unknown as Pick<AccountStore, 'list'>,
    router: { select, report429, reportSuccess, recordRequest } as unknown as Router,
    client: {
      models,
      chatCompletionsStream
    } as unknown as CopilotClient,
    settings: {
      port: 0,
      host: '127.0.0.1' as const,
      ...(gatewayKey === undefined ? {} : { gatewayKey })
    },
    requestLog,
    spies: { select, report429, reportSuccess, recordRequest, chatCompletionsStream, models, list }
  }
}

describe('server bootstrap', () => {
  it('starts on an available port and exposes health, status, and models', async () => {
    const deps = createDeps()
    const running = await startServer(deps)

    try {
      expect(running.port).toBeGreaterThan(0)

      const health = await running.app.inject({ method: 'GET', url: '/healthz' })
      expect(health.statusCode).toBe(200)
      expect(health.json()).toMatchObject({ status: 'ok', port: running.port })

      const status = await running.app.inject({ method: 'GET', url: '/status' })
      expect(status.statusCode).toBe(200)
      expect(JSON.stringify(status.json())).not.toContain('"token"')
      expect(status.json()).toMatchObject({
        status: 'ok',
        port: running.port,
        accounts: [publicAccount]
      })

      const models = await running.app.inject({ method: 'GET', url: '/v1/models' })
      expect(models.statusCode).toBe(200)
      expect(models.json()).toMatchObject({
        object: 'list',
        data: [{ id: 'gpt-4o', object: 'model', owned_by: 'copilot' }]
      })
    } finally {
      await running.close()
    }
  })

  it('serves an Anthropic non-stream response', async () => {
    const deps = createDeps()
    const running = await startServer(deps)

    try {
      const response = await running.app.inject({
        method: 'POST',
        url: '/v1/messages',
        payload: {
          model: 'claude-3',
          max_tokens: 100,
          messages: [{ role: 'user', content: 'Hello' }]
        }
      })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toMatchObject({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }]
      })
    } finally {
      await running.close()
    }
  })

  it('requires and accepts gateway key auth on both route sets', async () => {
    const deps = createDeps('secret')
    const running = await startServer(deps)

    try {
      const missing = await running.app.inject({ method: 'GET', url: '/v1/models' })
      expect(missing.statusCode).toBe(401)

      const models = await running.app.inject({
        method: 'GET',
        url: '/v1/models',
        headers: { 'x-api-key': 'secret' }
      })
      expect(models.statusCode).toBe(200)

      const anthropic = await running.app.inject({
        method: 'POST',
        url: '/v1/messages',
        headers: { 'x-api-key': 'secret' },
        payload: {
          model: 'claude-3',
          max_tokens: 100,
          messages: [{ role: 'user', content: 'Hello' }]
        }
      })

      expect(anthropic.statusCode).toBe(200)
    } finally {
      await running.close()
    }
  })

  it('records successful and failing chat requests without leaking tokens', async () => {
    const requestLog = new RequestLogBuffer()
    const deps = createDeps(undefined, requestLog)
    const running = await startServer(deps)

    try {
      const success = await running.app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        payload: {
          model: 'gpt-4o',
          messages: [{ role: 'user', content: 'Hello' }]
        }
      })
      expect(success.statusCode).toBe(200)
      expect(deps.spies.recordRequest).toHaveBeenCalledTimes(1)
      expect(deps.spies.recordRequest).toHaveBeenCalledWith('oauth-a')

      deps.spies.chatCompletionsStream.mockImplementation(async function* () {
        throw unauthorized('Unauthorized')
        yield {
          id: 'never',
          object: 'chat.completion.chunk',
          created: 123,
          model: 'gpt-4o',
          choices: [{ index: 0, delta: {}, finish_reason: null }]
        }
      })

      const failure = await running.app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        payload: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hello' }]
        }
      })
      expect(failure.statusCode).toBe(503)
      expect(deps.spies.recordRequest).toHaveBeenCalledTimes(1)

      const entries = requestLog.list()
      expect(entries).toHaveLength(2)
      expect(entries[0]).toMatchObject({
        endpoint: '/v1/chat/completions',
        model: 'gpt-4o-mini',
        status: 503,
        errorCode: 'UNAUTHORIZED'
      })
      expect(entries[1]).toMatchObject({
        endpoint: '/v1/chat/completions',
        model: 'gpt-4o',
        status: 200,
        accountId: 'oauth-a',
        accountName: 'OAuth A'
      })
      expect(entries[1]).not.toHaveProperty('inputTokens')
      expect(entries[1]).not.toHaveProperty('outputTokens')
      expect(JSON.stringify(entries)).not.toContain('gho_test')
    } finally {
      await running.close()
    }
  })

  it('records requests after successful streaming completions for both APIs', async () => {
    const deps = createDeps()
    const running = await startServer(deps)

    try {
      const openai = await running.app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        payload: {
          model: 'gpt-4o',
          stream: true,
          messages: [{ role: 'user', content: 'Hello' }]
        }
      })
      expect(openai.statusCode).toBe(200)

      const anthropic = await running.app.inject({
        method: 'POST',
        url: '/v1/messages',
        payload: {
          model: 'claude-3',
          max_tokens: 100,
          stream: true,
          messages: [{ role: 'user', content: 'Hello' }]
        }
      })
      expect(anthropic.statusCode).toBe(200)
      expect(deps.spies.recordRequest).toHaveBeenCalledTimes(2)
      expect(deps.spies.recordRequest).toHaveBeenNthCalledWith(1, 'oauth-a')
      expect(deps.spies.recordRequest).toHaveBeenNthCalledWith(2, 'oauth-a')
    } finally {
      await running.close()
    }
  })

  it('close resolves', async () => {
    const running = await startServer(createDeps())
    await expect(running.close()).resolves.toBeUndefined()
  })
})
