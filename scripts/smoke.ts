import type { Account, AccountPublic, AccountStatus } from '../src/shared/types'
import { CopilotClient } from '../src/main/copilot/client'
import { Ledger } from '../src/main/router/ledger'
import { Router } from '../src/main/router/router'
import { startServer } from '../src/main/server'
import { createFakeFetch, startFakeUpstream } from '../tests/e2e/fake-upstream'

const gatewayKey = 'e2e-smoke-key'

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

async function main(): Promise<void> {
  const upstream = await startFakeUpstream()
  const timestamp = new Date().toISOString()
  const accounts: Account[] = [
    {
      id: 'limited',
      name: 'Limited Account',
      token: 'gho_limited',
      priority: 1,
      enabled: true,
      manual: false,
      thresholdPercent: 20,
      createdAt: timestamp,
      updatedAt: timestamp,
      status: 'unknown'
    },
    {
      id: 'fallback',
      name: 'Fallback Account',
      token: 'gho_fallback',
      priority: 2,
      enabled: true,
      manual: false,
      thresholdPercent: 20,
      createdAt: timestamp,
      updatedAt: timestamp,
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
  const client = new CopilotClient({
    tokenService: {
      getToken: async (githubToken: string) => ({
        token: githubToken,
        expiresAt: Date.now() + 60_000,
        apiBase: upstream.baseUrl,
        kind: 'oauth'
      })
    },
    fetchImpl: createFakeFetch(upstream.baseUrl)
  })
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

  try {
    const health = await gateway.app.inject({ method: 'GET', url: '/healthz' })
    if (health.statusCode !== 200) throw new Error('health check failed')
    console.log('PASS health')

    const models = await gateway.app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': gatewayKey }
    })
    if (models.statusCode !== 200) throw new Error('models check failed')
    console.log('PASS OpenAI models')

    const openai = await gateway.app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': gatewayKey },
      payload: { model: 'gpt-4o', messages: [{ role: 'user', content: 'Hello' }] }
    })
    if (openai.statusCode !== 200) throw new Error('OpenAI chat failed')
    if (!openai.json().choices[0].message.content.includes('fake upstream')) {
      throw new Error('OpenAI response content missing')
    }
    console.log('PASS OpenAI chat')

    const anthropic = await gateway.app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { 'x-api-key': gatewayKey },
      payload: {
        model: 'claude-3',
        max_tokens: 100,
        messages: [{ role: 'user', content: 'Hello' }]
      }
    })
    if (anthropic.statusCode !== 200) throw new Error('Anthropic messages failed')
    console.log('PASS Anthropic messages')

    const failover = await gateway.app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': gatewayKey },
      payload: { model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'Fail over' }] }
    })
    if (failover.statusCode !== 200) throw new Error('failover failed')
    if (!failover.payload.includes('[DONE]')) throw new Error('stream DONE missing')
    if (!ledger.isCoolingDown('limited')) throw new Error('429 cooldown missing')
    console.log('PASS 429 failover + stream')
  } finally {
    await gateway.close()
    await upstream.close()
  }
}

main().catch((error: unknown) => {
  console.error(`FAIL ${error instanceof Error ? error.message : 'smoke failed'}`)
  process.exitCode = 1
})
