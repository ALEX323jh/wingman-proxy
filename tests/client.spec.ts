import { describe, expect, it, vi } from 'vitest'
import { CopilotClient } from '../src/main/copilot/client'
import { WingmanError } from '../src/shared/errors'
import type { ChatCompletionChunk, ChatCompletionRequest } from '../src/shared/protocol'

const tokenService = {
  getToken: vi.fn(async () => ({
    token: 'copilot-bearer',
    expiresAt: Date.now() + 1_000_000,
    apiBase: 'https://api.example.test'
  }))
}

const request: ChatCompletionRequest = {
  model: 'gpt-4o',
  messages: [{ role: 'user', content: 'Hello' }]
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('CopilotClient', () => {
  it('streams chat completion chunks and stops at DONE', async () => {
    const chunk: ChatCompletionChunk = {
      id: 'chat-1',
      object: 'chat.completion.chunk',
      created: 123,
      model: 'gpt-4o',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'Hi' }, finish_reason: null }]
    }
    let recordedUrl = ''
    let recordedInit: RequestInit | undefined
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      recordedUrl = String(url)
      recordedInit = init
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`))
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      })
    }) as unknown as typeof fetch
    const client = new CopilotClient({ tokenService, fetchImpl })

    const chunks: ChatCompletionChunk[] = []
    for await (const item of client.chatCompletionsStream('github-secret', request)) {
      chunks.push(item)
    }

    expect(chunks).toEqual([chunk])
    expect(recordedUrl).toBe('https://api.example.test/chat/completions')
    expect(recordedInit?.method).toBe('POST')
    expect((recordedInit?.headers as Record<string, string>).Authorization).toBe('Bearer copilot-bearer')
    expect((recordedInit?.headers as Record<string, string>).Accept).toBe('text/event-stream')
    expect(JSON.parse(String(recordedInit?.body))).toEqual({ ...request, stream: true })
  })

  it('parses an SSE line split across stream chunks', async () => {
    const chunk: ChatCompletionChunk = {
      id: 'chat-2',
      object: 'chat.completion.chunk',
      created: 124,
      model: 'gpt-4o',
      choices: [{ index: 0, delta: { content: 'Split' }, finish_reason: null }]
    }
    const text = `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`
    const split = 20
    const fetchImpl = vi.fn(async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text.slice(0, split)))
          controller.enqueue(new TextEncoder().encode(text.slice(split)))
          controller.close()
        }
      })
      return new Response(stream, { status: 200 })
    }) as unknown as typeof fetch
    const client = new CopilotClient({ tokenService, fetchImpl })

    const chunks: ChatCompletionChunk[] = []
    for await (const item of client.chatCompletionsStream('github-secret', request)) {
      chunks.push(item)
    }

    expect(chunks).toEqual([chunk])
  })

  it('returns mapped models and asserts the models URL', async () => {
    let recordedUrl = ''
    let recordedInit: RequestInit | undefined
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      recordedUrl = String(url)
      recordedInit = init
      return jsonResponse({
        data: [
          { id: 'gpt-4o', name: 'GPT-4o', vendor: 'OpenAI' },
          { id: 'gpt-4o-mini' }
        ]
      })
    }) as unknown as typeof fetch
    const client = new CopilotClient({ tokenService, fetchImpl })

    await expect(client.models('github-secret')).resolves.toEqual([
      { id: 'gpt-4o', name: 'GPT-4o', vendor: 'OpenAI' },
      { id: 'gpt-4o-mini' }
    ])
    expect(recordedUrl).toBe('https://api.example.test/models')
    expect((recordedInit?.headers as Record<string, string>).Authorization).toBe('Bearer copilot-bearer')
  })

  it('parses quota and computes remaining percent when absent', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('copilot_internal/user')) {
        return jsonResponse({
          quota_snapshots: {
            chat: {
              quota_remaining: 300,
              entitlement: 1000,
              quota_reset_at: '2026-01-01T00:00:00Z'
            }
          }
        })
      }
      throw new Error('Unexpected URL')
    }) as unknown as typeof fetch
    const client = new CopilotClient({ tokenService, fetchImpl })

    await expect(client.userQuota('github-secret')).resolves.toEqual({
      chatRemaining: 300,
      chatEntitlement: 1000,
      chatRemainingPercent: 30,
      resetAt: '2026-01-01T00:00:00Z'
    })

    const providedFetch = vi.fn(async () =>
      jsonResponse({
        quota_snapshots: {
          chat: {
            quota_remaining: 250,
            entitlement: 1000,
            percent_remaining: 25.5
          }
        }
      })
    ) as unknown as typeof fetch
    const providedClient = new CopilotClient({ tokenService, fetchImpl: providedFetch })
    await expect(providedClient.userQuota('github-secret')).resolves.toMatchObject({
      chatRemainingPercent: 25.5
    })
  })

  it('maps 401 and 429 errors', async () => {
    const unauthorizedFetch = vi.fn(async () => jsonResponse({}, 401)) as unknown as typeof fetch
    const unauthorizedClient = new CopilotClient({ tokenService, fetchImpl: unauthorizedFetch })
    await expect(unauthorizedClient.models('github-secret')).rejects.toMatchObject({
      code: 'UNAUTHORIZED'
    })

    const limitedFetch = vi.fn(async () => jsonResponse({}, 429)) as unknown as typeof fetch
    const limitedClient = new CopilotClient({ tokenService, fetchImpl: limitedFetch })
    await expect(limitedClient.models('github-secret')).rejects.toMatchObject({
      code: 'RATE_LIMITED'
    })
  })

  it('maps 500 to UPSTREAM_ERROR', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 500)) as unknown as typeof fetch
    const client = new CopilotClient({ tokenService, fetchImpl })

    try {
      await client.models('github-secret')
      throw new Error('Expected models to reject')
    } catch (error) {
      expect(error).toBeInstanceOf(WingmanError)
      expect(error).toMatchObject({ code: 'UPSTREAM_ERROR' })
    }
  })
})
