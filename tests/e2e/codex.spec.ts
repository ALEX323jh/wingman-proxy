import { afterEach, describe, expect, it } from 'vitest'
import type { Account, AccountPublic, AccountStatus } from '../../src/shared/types'
import { CopilotClient } from '../../src/main/copilot/client'
import { Ledger } from '../../src/main/router/ledger'
import { Router } from '../../src/main/router/router'
import { startServer, type RunningServer } from '../../src/main/server'
import { createFakeFetch, startFakeUpstream, type FakeUpstream } from './fake-upstream'

const gatewayKey = 'codex-test-key'

function publicAccount(account: Account): AccountPublic {
  return {
    id: account.id,
    name: account.name,
    login: account.login,
    priority: account.priority,
    enabled: account.enabled,
    manual: account.manual,
    thresholdPercent: account.thresholdPercent,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    status: account.status,
    hasToken: true,
    tokenKind: 'oauth'
  }
}

async function createHarness() {
  const upstream = await startFakeUpstream()
  const chatRequests: Array<Record<string, unknown>> = []
  const now = Date.now()
  const account: Account = {
    id: 'codex',
    name: 'Codex Account',
    login: 'codex',
    token: 'gho_codex',
    priority: 1,
    enabled: true,
    manual: false,
    thresholdPercent: 20,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    status: 'unknown'
  }
  const accounts = [account]
  const store = {
    list: async () => accounts.map(publicAccount),
    get: async (id: string) => accounts.find((item) => item.id === id),
    markStatus: async (
      id: string,
      status: AccountStatus,
      details?: { cooldownUntil?: string; lastError?: string }
    ) => {
      const item = accounts.find((candidate) => candidate.id === id)
      if (!item) throw new Error(`Unknown account: ${id}`)
      item.status = status
      if (details?.cooldownUntil) item.cooldownUntil = details.cooldownUntil
      if (details?.lastError) item.lastError = details.lastError
      return publicAccount(item)
    }
  }
  const ledger = new Ledger()
  const fakeFetch = createFakeFetch(upstream.baseUrl)
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    if (url.includes('/chat/completions') && typeof init?.body === 'string') {
      chatRequests.push(JSON.parse(init.body) as Record<string, unknown>)
    }
    return fakeFetch(input, init)
  }) as typeof fetch
  const tokenService = {
    getToken: async (githubToken: string) => ({
      token: githubToken,
      expiresAt: Date.now() + 60_000,
      apiBase: upstream.baseUrl,
      kind: 'oauth' as const
    })
  }
  const client = new CopilotClient({ tokenService, fetchImpl })
  const router = new Router({
    accounts: store,
    client,
    ledger,
    strategy: 'priority',
    sticky: false,
    cooldownMs: 60_000
  })
  const gateway = await startServer({
    accounts: store,
    router,
    client,
    settings: { port: 0, host: '127.0.0.1', gatewayKey }
  })
  return { upstream, gateway, chatRequests }
}

const running: Array<{ upstream: FakeUpstream; gateway: RunningServer }> = []

afterEach(async () => {
  while (running.length > 0) {
    const harness = running.pop()
    if (harness) {
      await harness.gateway.close()
      await harness.upstream.close()
    }
  }
})

function codexRequest(stream = false) {
  return {
    model: 'gpt-4o',
    instructions: 'You are Codex.',
    input: [
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Hello' }]
      }
    ],
    tools: [
      {
        type: 'function',
        name: 'shell',
        description: 'Run a command',
        parameters: { type: 'object' }
      },
      { type: 'namespace', name: 'multi_agent_v1' },
      { type: 'web_search' }
    ],
    tool_choice: 'auto',
    parallel_tool_calls: true,
    reasoning: { effort: 'low', summary: 'auto' },
    store: false,
    stream,
    include: ['reasoning.encrypted_content'],
    prompt_cache_key: 'codex-e2e',
    text: { verbosity: 'low' }
  }
}

describe('e2e Codex Responses API', () => {
  it('handles a non-stream Codex-shaped request', async () => {
    const harness = await createHarness()
    running.push(harness)

    const response = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: { 'x-api-key': gatewayKey },
      payload: codexRequest()
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      object: 'response',
      status: 'completed'
    })
    expect(response.json().output_text).toContain('Hello from fake upstream')
    expect(response.json().usage).toMatchObject({
      input_tokens: 8,
      output_tokens: 5,
      total_tokens: 13
    })
    const chatRequest = harness.chatRequests[0]
    const upstreamTools = chatRequest?.tools as Array<Record<string, unknown>> | undefined
    expect(upstreamTools).toEqual([{
      type: 'function',
      function: {
        name: 'shell',
        description: 'Run a command',
        parameters: { type: 'object' }
      }
    }])
    expect(upstreamTools?.every((tool) => {
      const fn = tool.function as { name?: unknown } | undefined
      return typeof fn?.name === 'string' && fn.name.trim() !== ''
    })).toBe(true)
  })

  it('streams Codex-shaped text with Responses SSE events', async () => {
    const harness = await createHarness()
    running.push(harness)

    const response = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: { authorization: `Bearer ${gatewayKey}` },
      payload: codexRequest(true)
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toContain('text/event-stream')
    expect(response.body).toContain('event: response.created')
    expect(response.body).toContain('event: response.output_text.delta')
    expect(response.body).toContain('event: response.completed')
    expect(response.body).not.toContain('[DONE]')

    const events = response.body
      .split('\n\n')
      .filter(Boolean)
      .map((frame) => {
        const data = frame.split('\n').find((line) => line.startsWith('data: '))
        return data ? JSON.parse(data.slice(6)) as Record<string, unknown> : {}
      })
    const assembled = events
      .filter((event) => event.type === 'response.output_text.delta')
      .map((event) => String(event.delta))
      .join('')
    expect(assembled).toBe('Hello from fake upstream')
  })

  it('requires auth and accepts the x-api-key header', async () => {
    const harness = await createHarness()
    running.push(harness)

    const missing = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/responses',
      payload: codexRequest()
    })
    expect(missing.statusCode).toBe(401)

    const valid = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: { 'x-api-key': gatewayKey },
      payload: codexRequest()
    })
    expect(valid.statusCode).toBe(200)
  })

  it('accepts a second turn with function call history', async () => {
    const harness = await createHarness()
    running.push(harness)

    const response = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: { 'x-api-key': gatewayKey },
      payload: {
        ...codexRequest(),
        input: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run pwd' }] },
          { type: 'function_call', call_id: 'call-1', name: 'shell', arguments: '{"command":"pwd"}' },
          { type: 'function_call_output', call_id: 'call-1', output: [{ type: 'output_text', text: '/home/alex' }] }
        ]
      }
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().output_text).toContain('Hello from fake upstream')
  })
})
