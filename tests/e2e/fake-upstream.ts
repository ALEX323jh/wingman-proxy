import Fastify, { type FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'

export interface FakeUpstream {
  app: FastifyInstance
  baseUrl: string
  close(): Promise<void>
  calls: {
    models: number
    limited: number
    fallback: number
  }
}

export async function startFakeUpstream(): Promise<FakeUpstream> {
  const app = Fastify()
  const calls = { models: 0, limited: 0, fallback: 0 }

  app.get('/models', async () => {
    calls.models += 1
    return {
      object: 'list',
      data: [
        { id: 'gpt-4o', name: 'GPT-4o', vendor: 'copilot' },
        { id: 'gpt-4o-mini', name: 'GPT-4o Mini', vendor: 'copilot' }
      ]
    }
  })

  app.get('/quota', async (request) => {
    const authorization = request.headers.authorization
    const token =
      typeof authorization === 'string'
        ? authorization.replace(/^Bearer\s+/i, '').replace(/^token\s+/i, '')
        : ''
    return {
      quota_snapshots: {
        chat: {
          quota_remaining: token.includes('limited') ? 50 : 80,
          entitlement: 100,
          percent_remaining: token.includes('limited') ? 50 : 80
        }
      }
    }
  })

  app.post('/chat/completions', async (request, reply) => {
    const authorization = request.headers.authorization
    const token =
      typeof authorization === 'string'
        ? authorization.replace(/^Bearer\s+/i, '')
        : ''

    if (token.includes('limited')) {
      calls.limited += 1
      return reply.code(429).send({
        error: { message: 'Fake upstream rate limit', type: 'rate_limit_error' }
      })
    }

    calls.fallback += 1
    const body = request.body as { model?: string } | undefined
    const model = body?.model ?? 'gpt-4o'
    const chunk = {
      id: 'chat-fake',
      object: 'chat.completion.chunk',
      created: 123,
      model,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: 'Hello from fake upstream' },
          finish_reason: null
        }
      ],
      usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 }
    }
    const stop = {
      ...chunk,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
    }

    reply.type('text/event-stream')
    reply.header('Cache-Control', 'no-cache')
    return `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(stop)}\n\ndata: [DONE]\n\n`
  })

  await app.listen({ host: '127.0.0.1', port: 0 })
  const address = app.server.address() as AddressInfo

  return {
    app,
    baseUrl: `http://127.0.0.1:${address.port}`,
    calls,
    close: async () => {
      await app.close()
    }
  }
}

export function createFakeFetch(baseUrl: string): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    const requestUrl =
      url === 'https://api.github.com/copilot_internal/user'
        ? `${baseUrl}/quota`
        : url.startsWith('http://127.0.0.1:')
          ? url
          : null

    if (!requestUrl) {
      throw new Error(`Unexpected external network request: ${url}`)
    }

    const headers =
      input instanceof Request
        ? input.headers
        : new Headers(init?.headers)

    return fetch(requestUrl, {
      ...init,
      headers,
      method: init?.method ?? (input instanceof Request ? input.method : 'GET')
    })
  }) as typeof fetch
}
