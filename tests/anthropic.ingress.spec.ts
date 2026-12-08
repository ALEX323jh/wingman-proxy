import { describe, expect, it, vi } from 'vitest'
import { rateLimited, unauthorized } from '../src/shared/errors'
import type { ChatCompletionChunk } from '../src/shared/protocol'
import type { Account } from '../src/shared/types'
import type { Selection } from '../src/main/router/router'
import { createAnthropicServer } from '../src/main/server/anthropic'

function selection(id: string): Selection {
  const account: Account = {
    id,
    name: id,
    token: `gho_${id}`,
    priority: 99,
    enabled: true,
    manual: false,
    thresholdPercent: 20,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'unknown'
  }
  return { account, quota: {}, remainingPercent: 100, warned: false }
}

function chunk(
  id: string,
  content: string,
  finishReason: string | null = null
): ChatCompletionChunk {
  return {
    id,
    object: 'chat.completion.chunk',
    created: 123,
    model: 'gpt-4o',
    choices: [{ index: 0, delta: { content }, finish_reason: finishReason }]
  }
}

const request = {
  model: 'claude-3',
  max_tokens: 100,
  messages: [{ role: 'user', content: 'Hello' }]
}

function baseDeps() {
  const select = vi.fn(async () => selection('a'))
  const report429 = vi.fn()
  const reportSuccess = vi.fn()
  const recordRequest = vi.fn()
  const chatCompletionsStream = vi.fn(async function* () {
    yield chunk('chat-a', 'Hello', 'stop')
  })
  return {
    router: { select, report429, reportSuccess, recordRequest },
    client: { chatCompletionsStream },
    spies: { select, report429, reportSuccess, recordRequest, chatCompletionsStream }
  }
}

describe('Anthropic ingress', () => {
  it('requires gateway auth and accepts x-api-key and bearer authorization', async () => {
    const deps = baseDeps()
    const app = createAnthropicServer({ ...deps, gatewayKey: 'secret' })

    const missing = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      payload: request
    })
    expect(missing.statusCode).toBe(401)
    expect(missing.json()).toEqual({
      type: 'error',
      error: { type: 'authentication_error', message: 'Invalid gateway key' }
    })

    const apiKey = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { 'x-api-key': 'secret' },
      payload: request
    })
    expect(apiKey.statusCode).toBe(200)

    const bearer = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: 'Bearer secret' },
      payload: request
    })
    expect(bearer.statusCode).toBe(200)
  })

  it('translates text and tool-call chunks into a Messages response', async () => {
    const deps = baseDeps()
    const toolChunk = {
      ...chunk('chat-tools', ''),
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call-1',
                type: 'function',
                function: { name: 'lookup', arguments: '{"q":' }
              }
            ]
          },
          finish_reason: null
        }
      ]
    } as unknown as ChatCompletionChunk
    const endChunk = {
      ...chunk('chat-tools', '', 'tool_calls'),
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: '"test"}' } }] },
          finish_reason: 'tool_calls'
        }
      ]
    } as unknown as ChatCompletionChunk
    deps.spies.chatCompletionsStream.mockImplementation(async function* () {
      yield chunk('chat-tools', 'Checking ')
      yield toolChunk
      yield endChunk
    })

    const app = createAnthropicServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      payload: request
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      type: 'message',
      role: 'assistant',
      model: 'claude-3',
      content: [
        { type: 'text', text: 'Checking ' },
        { type: 'tool_use', id: 'call-1', name: 'lookup', input: { q: 'test' } }
      ],
      stop_reason: 'tool_use'
    })
  })

  it('streams Anthropic event frames', async () => {
    const deps = baseDeps()
    deps.spies.chatCompletionsStream.mockImplementation(async function* () {
      yield chunk('chat-stream', 'Hi')
      yield chunk('chat-stream', '', 'stop')
    })
    const app = createAnthropicServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      payload: { ...request, stream: true }
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toContain('text/event-stream')
    expect(response.payload).toContain('event: message_start\n')
    expect(response.payload).toContain('event: content_block_delta\n')
    expect(response.payload).toContain('event: message_stop\n')
  })

  it('returns an input token estimate', async () => {
    const app = createAnthropicServer(baseDeps())
    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages/count_tokens',
      payload: request
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().input_tokens).toBeGreaterThan(0)
  })

  it('fails over from a rate-limited account', async () => {
    const select = vi.fn()
      .mockResolvedValueOnce(selection('a'))
      .mockResolvedValueOnce(selection('b'))
    const report429 = vi.fn()
    const reportSuccess = vi.fn()
    const recordRequest = vi.fn()
    const chatCompletionsStream = vi.fn((token: string) => {
      if (token === 'gho_a') {
        return (async function* () {
          throw rateLimited('Copilot rate limited')
          yield chunk('never', '')
        })()
      }
      return (async function* () {
        yield chunk('chat-b', 'B', 'stop')
      })()
    })
    const app = createAnthropicServer({
      router: { select, report429, reportSuccess, recordRequest },
      client: { chatCompletionsStream }
    })

    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      payload: request
    })

    expect(response.statusCode).toBe(200)
    expect(report429).toHaveBeenCalledWith('a')
    expect(select.mock.calls[1]?.[0]).toEqual({ excludeAccountIds: ['a'] })
  })

  it('returns an Anthropic error when all selected accounts fail', async () => {
    const deps = baseDeps()
    deps.spies.chatCompletionsStream.mockImplementation(async function* () {
      throw unauthorized('Unauthorized')
      yield chunk('never', '')
    })
    const app = createAnthropicServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      payload: request
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({
      type: 'error',
      error: { type: 'api_error', message: 'All Copilot accounts failed' }
    })
  })

  it('rejects invalid request bodies', async () => {
    const app = createAnthropicServer(baseDeps())
    const response = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      payload: { messages: [] }
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      type: 'error',
      error: { type: 'invalid_request_error', message: 'Invalid request body' }
    })
  })
})
