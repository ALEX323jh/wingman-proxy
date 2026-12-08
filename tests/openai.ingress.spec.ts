import { describe, expect, it, vi } from 'vitest'
import {
  badRequest,
  rateLimited,
  unauthorized
} from '../src/shared/errors'
import type { ChatCompletionChunk, ChatCompletionRequest } from '../src/shared/protocol'
import type { Account } from '../src/shared/types'
import type { Selection } from '../src/main/router/router'
import { createOpenAIServer } from '../src/main/server/openai'

function account(id: string, token: string): Account {
  return {
    id,
    name: id,
    token,
    priority: 99,
    enabled: true,
    manual: false,
    thresholdPercent: 20,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'unknown'
  }
}

function selection(id: string, token: string): Selection {
  return {
    account: account(id, token),
    quota: {},
    remainingPercent: 100,
    warned: false
  }
}

const chatRequest: ChatCompletionRequest = {
  model: 'gpt-4o',
  messages: [{ role: 'user', content: 'Hello' }]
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
    choices: [
      {
        index: 0,
        delta: { role: 'assistant', content },
        finish_reason: finishReason
      }
    ]
  }
}

function baseDeps() {
  const select = vi.fn(async () => selection('a', 'gho_a'))
  const report429 = vi.fn()
  const reportSuccess = vi.fn()
  const recordRequest = vi.fn()
  const chatCompletionsStream = vi.fn(async function* () {
    yield chunk('chat-a', 'Hello')
  })
  const models = vi.fn(async () => [
    { id: 'gpt-4o' },
    { id: 'gpt-4o-mini' }
  ])
  return {
    router: { select, report429, reportSuccess, recordRequest },
    client: { chatCompletionsStream, models },
    spies: { select, report429, reportSuccess, recordRequest, chatCompletionsStream, models }
  }
}

describe('OpenAI ingress', () => {
  it('requires gateway auth and accepts both auth headers', async () => {
    const deps = baseDeps()
    const app = createOpenAIServer({ ...deps, gatewayKey: 'secret' })

    const unauthorized = await app.inject({ method: 'GET', url: '/v1/models' })
    expect(unauthorized.statusCode).toBe(401)
    expect(unauthorized.json()).toEqual({
      error: {
        type: 'authentication_error',
        message: 'Invalid gateway key'
      }
    })

    const bearer = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: 'Bearer secret' }
    })
    expect(bearer.statusCode).toBe(200)

    const apiKey = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': 'secret' }
    })
    expect(apiKey.statusCode).toBe(200)
  })

  it('returns the models list shape', async () => {
    const deps = baseDeps()
    const app = createOpenAIServer({ ...deps, now: () => 1_700_000_000_000 })
    const response = await app.inject({ method: 'GET', url: '/v1/models' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      object: 'list',
      data: [
        { id: 'gpt-4o', object: 'model', created: 1700000000, owned_by: 'copilot' },
        { id: 'gpt-4o-mini', object: 'model', created: 1700000000, owned_by: 'copilot' }
      ]
    })
  })

  it('assembles text and tool-call chunks for non-streaming responses', async () => {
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
          delta: {
            tool_calls: [
              {
                index: 0,
                function: { arguments: '"test"}' }
              }
            ]
          },
          finish_reason: 'tool_calls'
        }
      ]
    } as unknown as ChatCompletionChunk
    deps.spies.chatCompletionsStream.mockImplementation(async function* () {
      yield chunk('chat-tools', 'Checking ')
      yield toolChunk
      yield endChunk
    })

    const app = createOpenAIServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: chatRequest
    })

    expect(response.statusCode).toBe(200)
    const json = response.json()
    expect(json.choices[0].message.content).toBe('Checking ')
    expect(json.choices[0].message.tool_calls).toEqual([
      {
        id: 'call-1',
        type: 'function',
        function: { name: 'lookup', arguments: '{"q":"test"}' }
      }
    ])
  })

  it('streams content-type payload and DONE marker', async () => {
    const deps = baseDeps()
    deps.spies.chatCompletionsStream.mockImplementation(async function* () {
      yield chunk('chat-stream', 'Hi')
    })
    const app = createOpenAIServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { ...chatRequest, stream: true }
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toContain('text/event-stream')
    expect(response.payload).toContain('data: ')
    expect(response.payload).toContain('[DONE]')
  })

  it('failsover from a rate-limited account and reports it excluded', async () => {
    const select = vi.fn()
      .mockResolvedValueOnce(selection('a', 'gho_a'))
      .mockResolvedValueOnce(selection('b', 'gho_b'))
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
    const app = createOpenAIServer({
      router: { select, report429, reportSuccess, recordRequest },
      client: {
        chatCompletionsStream,
        models: vi.fn(async () => [])
      }
    })

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: chatRequest
    })

    expect(response.statusCode).toBe(200)
    expect(report429).toHaveBeenCalledWith('a')
    expect(select.mock.calls[1]?.[0]).toEqual({ excludeAccountIds: ['a'] })
  })

  it('returns 429 when the last failure is rate-limited', async () => {
    const deps = baseDeps()
    deps.spies.chatCompletionsStream.mockImplementation(async function* () {
      throw rateLimited('Too many requests')
      yield chunk('never', '')
    })
    const app = createOpenAIServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: chatRequest
    })

    expect(response.statusCode).toBe(429)
    expect(response.json()).toEqual({
      error: { type: 'rate_limit_error', message: 'Too many requests' }
    })
  })

  it('returns 503 when accounts fail for non-rate-limit reasons', async () => {
    const deps = baseDeps()
    deps.spies.chatCompletionsStream.mockImplementation(async function* () {
      throw unauthorized('Unauthorized')
      yield chunk('never', '')
    })
    const app = createOpenAIServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: chatRequest
    })

    expect(response.statusCode).toBe(503)
  })

  it('rejects invalid chat completion bodies', async () => {
    const deps = baseDeps()
    const app = createOpenAIServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { messages: [] }
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      error: {
        type: 'invalid_request_error',
        message: 'Invalid request body'
      }
    })
  })

  it('maps Wingman errors through setErrorHandler', async () => {
    const deps = baseDeps()
    deps.spies.chatCompletionsStream.mockImplementation(async function* () {
      throw badRequest('Bad request')
      yield chunk('never', '')
    })
    const app = createOpenAIServer(deps)
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: chatRequest
    })

    expect(response.statusCode).toBe(503)
  })
})
