import { describe, expect, it, vi } from 'vitest'
import type { Account, AccountPublic, AccountStatus } from '../src/shared/types'
import {
  refreshAccountHealth,
  type AccountHealthDeps
} from '../src/main/health'

function makeAccount(
  id: string,
  token: string,
  overrides: Partial<Account> = {}
): Account {
  return {
    id,
    name: id,
    token,
    priority: 1,
    enabled: true,
    manual: false,
    thresholdPercent: 20,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'unknown',
    ...overrides
  }
}

function publicAccount(account: Account): AccountPublic {
  const { token, ...fields } = account
  return {
    ...fields,
    hasToken: true,
    tokenKind: token.startsWith('gho_') ? 'oauth' : 'pat'
  }
}

function createDeps(accounts: Account[]): AccountHealthDeps {
  return {
    store: {
      list: vi.fn(async () => accounts.map(publicAccount)),
      get: vi.fn(async (id) => accounts.find((account) => account.id === id)),
      markStatus: vi.fn(async (
        id: string,
        status: AccountStatus,
        details?: { cooldownUntil?: string; lastError?: string; quotaPercent?: number }
      ) => {
        const account = accounts.find((item) => item.id === id)
        if (!account) throw new Error('Missing account')
        account.status = status
        account.lastCheckedAt = '2026-01-01T00:00:00.000Z'
        if (status === 'error') delete account.quotaPercent
        else if (details?.quotaPercent !== undefined) {
          account.quotaPercent = details.quotaPercent
        } else if (status === 'unsupported') {
          delete account.quotaPercent
        }
        if (details?.lastError !== undefined) account.lastError = details.lastError
        else if (status === 'healthy') delete account.lastError
        return publicAccount(account)
      })
    },
    client: {
      userQuota: vi.fn(async () => ({ chatRemainingPercent: 63 })),
      models: vi.fn(async () => [{ id: 'gpt-test' }])
    },
    logger: { warn: vi.fn() }
  }
}

describe('account health refresh', () => {
  it('marks OAuth and manual accounts healthy with quota and model results', async () => {
    const account = makeAccount('oauth', 'gho_oauth-token', { manual: true })
    const deps = createDeps([account])

    const results = await refreshAccountHealth(deps)

    expect(account).toMatchObject({
      status: 'healthy',
      quotaPercent: 63,
      manual: true,
      lastCheckedAt: '2026-01-01T00:00:00.000Z'
    })
    expect(results.get('oauth')).toEqual({
      quota: { chatRemainingPercent: 63 },
      models: ['gpt-test']
    })
  })

  it('marks PAT accounts unsupported after fetching quota without requesting models', async () => {
    const account = makeAccount('pat', 'github_pat_secret')
    const deps = createDeps([account])

    const results = await refreshAccountHealth(deps)

    expect(account).toMatchObject({
      status: 'unsupported',
      quotaPercent: 63,
      lastError: 'PAT cannot call inference'
    })
    expect(deps.client.models).not.toHaveBeenCalled()
    expect(results.get('pat')).toEqual({
      quota: { chatRemainingPercent: 63 },
      models: []
    })
  })

  it('marks quota failures as error and removes quota data', async () => {
    const account = makeAccount('failed', 'gho_failed', { quotaPercent: 12 })
    const deps = createDeps([account])
    vi.mocked(deps.client.userQuota).mockRejectedValue(new Error('secret-bearing upstream error'))

    const results = await refreshAccountHealth(deps)

    expect(account).toMatchObject({
      status: 'error',
      lastError: 'Account health check failed'
    })
    expect(account).not.toHaveProperty('quotaPercent')
    expect(results.has('failed')).toBe(false)
    expect(deps.logger.warn).toHaveBeenCalledWith(
      'Account health check failed',
      { accountId: 'failed' }
    )
  })

  it('skips disabled accounts', async () => {
    const disabled = makeAccount('disabled', 'gho_disabled', {
      enabled: false,
      status: 'disabled'
    })
    const deps = createDeps([disabled])

    await refreshAccountHealth(deps)

    expect(disabled.status).toBe('disabled')
    expect(deps.store.get).not.toHaveBeenCalled()
    expect(deps.client.userQuota).not.toHaveBeenCalled()
  })
})
