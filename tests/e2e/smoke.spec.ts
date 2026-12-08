import { afterEach, describe, expect, it } from 'vitest'
import type { Account, AccountPublic, AccountStatus } from '../../src/shared/types'
import { CopilotClient } from '../../src/main/copilot/client'
import { Ledger } from '../../src/main/router/ledger'
import { Router } from '../../src/main/router/router'
import { startServer, type RunningServer } from '../../src/main/server'
import { createFakeFetch, startFakeUpstream, type FakeUpstream } from './fake-upstream'

const gatewayKey = 'e2e-test-key'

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
  const now = Date.now()
  const accounts: Account[] = [
    {
      id: 'limited',
      name: 'Limited Account',
      login: 'limited',
      token: 'gho_limited',
      priority: 1,
      enabled: true,
      manual: false,
      thresholdPercent: 20,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      status: 'unknown'
    },
    {
      id: 'fallback',
      name: 'Fallback Account',
      login: 'fallback',
      token: 'gho_fallback',
      priority: 2,
      enabled: true,
      manual: false,
      thresholdPercent: 20,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      status: 'unknown'
    }
  ]
  const store = {
    list: async () => accounts.map(publicAccount),
    get: async (id: string) => accounts.find((account) => account.id === id),
    markStatus: async (
      id: string,
      status: AccountStatus,
      details?: { cooldownUntil?: string; lastError?: string }
    ) => {
      const account = accounts.find((item) => item.id === id)
      if (!account) throw new Error(`Unknown account: ${id}`)
      account.status = status
      if (details?.cooldownUntil) account.cooldownUntil = details.cooldownUntil
      if (details?.lastError) account.lastError = details.lastError
      return publicAccount(account)
    }
  }
  const ledger = new Ledger()
  const fetchImpl = createFakeFetch(upstream.baseUrl)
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
  return { upstream, ledger, router, gateway }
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

describe('e2e gateway smoke', () => {
  it('serves health and authenticated OpenAI models', async () => {
    const harness = await createHarness()
    running.push(harness)

    const health = await harness.gateway.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)

    const missing = await harness.gateway.app.inject({ method: 'GET', url: '/v1/models' })
    expect(missing.statusCode).toBe(401)

    const models = await harness.gateway.app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': gatewayKey }
    })
    expect(models.statusCode).toBe(200)
    expect(models.json().object).toBe('list')
    expect(models.json().data).toContainEqual(
      expect.objectContaining({ id: 'gpt-4o', object: 'model', owned_by: 'copilot' })
    )
  })

  it('handles non-stream and stream OpenAI chat requests', async () => {
    const harness = await createHarness()
    running.push(harness)
    const headers = { 'x-api-key': gatewayKey }

    const nonStream = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Hello' }]
      }
    })
    expect(nonStream.statusCode).toBe(200)
    expect(nonStream.json().choices[0].message.content).toBe('Hello from fake upstream')

    const stream = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers,
      payload: {
        model: 'gpt-4o',
        stream: true,
        messages: [{ role: 'user', content: 'Hello' }]
      }
    })
    expect(stream.statusCode).toBe(200)
    expect(stream.headers['content-type']).toContain('text/event-stream')
    expect(stream.payload).toContain('Hello from fake upstream')
    expect(stream.payload).toContain('[DONE]')
  })

  it('handles non-stream and stream Anthropic messages', async () => {
    const harness = await createHarness()
    running.push(harness)
    const headers = { 'x-api-key': gatewayKey }
    const request = {
      model: 'claude-3',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'Hello' }]
    }

    const nonStream = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers,
      payload: request
    })
    expect(nonStream.statusCode).toBe(200)
    expect(nonStream.json()).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'Hello from fake upstream' }]
    })

    const stream = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers,
      payload: { ...request, stream: true }
    })
    expect(stream.statusCode).toBe(200)
    expect(stream.payload).toContain('event: message_start')
    expect(stream.payload).toContain('Hello from fake upstream')
    expect(stream.payload).toContain('event: message_stop')
  })

  it('requires auth on both API route sets', async () => {
    const harness = await createHarness()
    running.push(harness)

    const openai = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': 'wrong-key' },
      payload: { model: 'gpt-4o', messages: [{ role: 'user', content: 'Hello' }] }
    })
    const anthropic = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/messages',
      payload: { model: 'claude-3', max_tokens: 100, messages: [{ role: 'user', content: 'Hello' }] }
    })
    expect(openai.statusCode).toBe(401)
    expect(anthropic.statusCode).toBe(401)
  })

  it('fails over on 429 and cools down the first account', async () => {
    const harness = await createHarness()
    running.push(harness)

    const response = await harness.gateway.app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': gatewayKey },
      payload: { model: 'gpt-4o', messages: [{ role: 'user', content: 'Fail over' }] }
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().choices[0].message.content).toBe('Hello from fake upstream')
    expect(harness.upstream.calls.limited).toBe(1)
    expect(harness.upstream.calls.fallback).toBe(1)
    expect(harness.ledger.isCoolingDown('limited')).toBe(true)
    expect(harness.ledger.get('limited')?.cooldownUntil).toBeGreaterThan(Date.now())
  })
})
