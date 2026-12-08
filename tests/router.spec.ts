import { describe, expect, it, vi } from 'vitest'
import { WingmanError } from '../src/shared/errors'
import type { Account, AccountPublic, AccountStatus, Quota } from '../src/shared/types'
import { Ledger } from '../src/main/router/ledger'
import { Router } from '../src/main/router/router'

function account(
  id: string,
  overrides: Partial<Account> = {}
): Account {
  return {
    id,
    name: id,
    token: `gho_${id}`,
    priority: 99,
    enabled: true,
    manual: false,
    thresholdPercent: 20,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'unknown',
    ...overrides
  }
}

function publicAccount(full: Account): AccountPublic {
  return {
    id: full.id,
    name: full.name,
    ...(full.login === undefined ? {} : { login: full.login }),
    priority: full.priority,
    enabled: full.enabled,
    manual: full.manual,
    thresholdPercent: full.thresholdPercent,
    ...(full.quotaPercent === undefined ? {} : { quotaPercent: full.quotaPercent }),
    createdAt: full.createdAt,
    updatedAt: full.updatedAt,
    status: full.status,
    ...(full.cooldownUntil === undefined ? {} : { cooldownUntil: full.cooldownUntil }),
    ...(full.lastError === undefined ? {} : { lastError: full.lastError }),
    ...(full.lastCheckedAt === undefined ? {} : { lastCheckedAt: full.lastCheckedAt }),
    hasToken: true,
    tokenKind: full.token.startsWith('gho_') || full.token.startsWith('ghu_')
      ? 'oauth'
      : full.token.startsWith('ghp_') || full.token.startsWith('github_pat_')
        ? 'pat'
        : 'unknown'
  }
}

function fakes(
  accounts: Account[],
  quotas: Record<string, Quota>,
  options: { now?: () => number } = {}
) {
  const ledger = new Ledger({ now: options.now })
  const accountStore = {
    list: async () => accounts.map(publicAccount),
    get: async (id: string) => accounts.find((item) => item.id === id),
    markStatus: vi.fn(async (
      id: string,
      status: AccountStatus,
      details?: { cooldownUntil?: string; lastError?: string; quotaPercent?: number }
    ) => {
      const current = accounts.find((item) => item.id === id) ?? account(id)
      return publicAccount({
        ...current,
        status,
        ...(details?.cooldownUntil === undefined ? {} : { cooldownUntil: details.cooldownUntil }),
        ...(details?.lastError === undefined ? {} : { lastError: details.lastError })
      })
    }),
  }
  const client = {
    userQuota: async (token: string) => quotas[token] ?? {}
  }
  return { ledger, accountStore, client }
}

describe('Ledger', () => {
  it('counts requests and retains cooldowns independent of the month', () => {
    let now = Date.UTC(2026, 0, 15)
    const ledger = new Ledger({ now: () => now })

    expect(ledger.recordRequest('a')).toMatchObject({
      requests: 1,
      lastUsedAt: now
    })
    ledger.recordRequest('a')
    ledger.setCooldown('a', now + 1000)

    now = Date.UTC(2026, 1, 1)
    expect(ledger.get('a')).toMatchObject({
      requests: 2,
      lastUsedAt: Date.UTC(2026, 0, 15),
      cooldownUntil: Date.UTC(2026, 0, 15) + 1000
    })
  })
})

describe('Router', () => {
  it('least-remaining picks the smallest remaining percent', async () => {
    const accounts = [
      account('high', { priority: 1 }),
      account('low', { priority: 2 })
    ]
    const f = fakes(accounts, {
      gho_high: { chatRemainingPercent: 80 },
      gho_low: { chatRemainingPercent: 30 }
    })
    const router = new Router({ accounts: f.accountStore, client: f.client, ledger: f.ledger })

    expect((await router.select()).account.id).toBe('low')
  })

  it('skips accounts below their thresholdPercent', async () => {
    const accounts = [
      account('below', { thresholdPercent: 40 }),
      account('above', { thresholdPercent: 20 })
    ]
    const f = fakes(accounts, {
      gho_below: { chatRemainingPercent: 30 },
      gho_above: { chatRemainingPercent: 50 }
    })
    const router = new Router({ accounts: f.accountStore, client: f.client, ledger: f.ledger })

    expect((await router.select()).account.id).toBe('above')
  })

  it('priority strategy picks the lowest priority number', async () => {
    const accounts = [
      account('ten', { priority: 10 }),
      account('one', { priority: 1 }),
      account('five', { priority: 5 })
    ]
    const f = fakes(accounts, {
      gho_ten: { chatRemainingPercent: 60 },
      gho_one: { chatRemainingPercent: 60 },
      gho_five: { chatRemainingPercent: 60 }
    })
    const router = new Router({
      accounts: f.accountStore,
      client: f.client,
      ledger: f.ledger,
      strategy: 'priority'
    })

    expect((await router.select()).account.id).toBe('one')
  })

  it('never selects disabled or manual accounts', async () => {
    const accounts = [
      account('disabled', { enabled: false }),
      account('manual', { manual: true }),
      account('eligible')
    ]
    const f = fakes(accounts, {
      gho_disabled: { chatRemainingPercent: 100 },
      gho_manual: { chatRemainingPercent: 100 },
      gho_eligible: { chatRemainingPercent: 60 }
    })
    const router = new Router({ accounts: f.accountStore, client: f.client, ledger: f.ledger })

    expect((await router.select()).account.id).toBe('eligible')
  })

  it('applies 429 cooldown and becomes selectable after advancing time', async () => {
    let now = Date.UTC(2026, 0, 1)
    const accounts = [account('one'), account('two', { priority: 2 })]
    const f = fakes(
      accounts,
      {
        gho_one: { chatRemainingPercent: 50 },
        gho_two: { chatRemainingPercent: 60 }
      },
      { now: () => now }
    )
    const router = new Router({
      accounts: f.accountStore,
      client: f.client,
      ledger: f.ledger,
      cooldownMs: 1000,
      now: () => now
    })

    expect((await router.select()).account.id).toBe('one')
    router.report429('one')
    expect((await router.select()).account.id).toBe('two')

    now += 1001
    expect((await router.select()).account.id).toBe('one')
  })

  it('updates account status and cooldown on 429 and success', () => {
    const now = Date.UTC(2026, 0, 1)
    const f = fakes([account('one')], { gho_one: { chatRemainingPercent: 50 } })
    const router = new Router({
      accounts: f.accountStore,
      client: f.client,
      ledger: f.ledger,
      cooldownMs: 90_000,
      now: () => now
    })

    router.report429('one')
    expect(f.ledger.get('one')?.cooldownUntil).toBe(now + 90_000)
    expect(f.accountStore.markStatus).toHaveBeenCalledWith('one', 'cooldown', {
      cooldownUntil: new Date(now + 90_000).toISOString(),
      lastError: 'Rate limited (429)'
    })

    router.reportSuccess('one')
    expect(f.ledger.isCoolingDown('one', now)).toBe(false)
    expect(f.accountStore.markStatus).toHaveBeenLastCalledWith('one', 'healthy')
  })

  it('records request counts without requiring an account usage method', () => {
    const f = fakes([account('one')], { gho_one: { chatRemainingPercent: 50 } })
    const router = new Router({
      accounts: f.accountStore,
      client: f.client,
      ledger: f.ledger
    })
    router.recordRequest('one')

    expect(f.ledger.get('one')).toMatchObject({ requests: 1 })
  })

  it('reuses a sticky account for the same key and differs across keys', async () => {
    const accounts = [account('one', { priority: 1 }), account('two', { priority: 2 })]
    const quotas: Record<string, Quota> = {
      gho_one: { chatRemainingPercent: 80 },
      gho_two: { chatRemainingPercent: 30 }
    }
    const f = fakes(accounts, quotas, {
      now: () => Date.UTC(2026, 0, 1)
    })
    const router = new Router({ accounts: f.accountStore, client: f.client, ledger: f.ledger })

    const first = await router.select({ conversationKey: 'conversation-a' })
    const reused = await router.select({ conversationKey: 'conversation-a' })
    expect(reused.account.id).toBe('two')
    expect(first.account.id).toBe('two')

    quotas.gho_one = { chatRemainingPercent: 20 }
    const second = await router.select({ conversationKey: 'conversation-b' })
    expect(second.account.id).toBe('one')
  })

  it('falls back to the highest remaining account with warning', async () => {
    const accounts = [
      account('one', { thresholdPercent: 80 }),
      account('two', { thresholdPercent: 80 })
    ]
    const f = fakes(accounts, {
      gho_one: { chatRemainingPercent: 60 },
      gho_two: { chatRemainingPercent: 70 }
    })
    const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = []
    const logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: (message: string, meta?: Record<string, unknown>) =>
        warnings.push({ message, meta }),
      error: () => undefined
    }
    const router = new Router({
      accounts: f.accountStore,
      client: f.client,
      ledger: f.ledger,
      logger
    })

    const selection = await router.select()
    expect(selection.account.id).toBe('two')
    expect(selection.warned).toBe(true)
    expect(warnings).toContainEqual({
      message: 'All accounts below threshold; using best available',
      meta: { accountId: 'two' }
    })
  })

  it('does not use a cooling-down account in the below-threshold fallback', async () => {
    const accounts = [
      account('cooling', { thresholdPercent: 80 }),
      account('available', { thresholdPercent: 80 })
    ]
    const f = fakes(accounts, {
      gho_cooling: { chatRemainingPercent: 95 },
      gho_available: { chatRemainingPercent: 70 }
    })
    f.ledger.setCooldown('cooling', Date.now() + 60_000)
    const router = new Router({ accounts: f.accountStore, client: f.client, ledger: f.ledger })

    expect((await router.select()).account.id).toBe('available')
  })

  it('rejects with all-exhausted when no enabled non-manual accounts exist', async () => {
    const accounts = [
      account('disabled', { enabled: false }),
      account('manual', { manual: true })
    ]
    const f = fakes(accounts, {
      gho_disabled: { chatRemainingPercent: 100 },
      gho_manual: { chatRemainingPercent: 100 }
    })
    const router = new Router({ accounts: f.accountStore, client: f.client, ledger: f.ledger })

    await expect(router.select()).rejects.toBeInstanceOf(WingmanError)
    await expect(router.select()).rejects.toMatchObject({
      code: 'ALL_ACCOUNTS_EXHAUSTED'
    })
  })

  it('skips PAT accounts and selects the inference-capable OAuth account', async () => {
    const oauth = account('oauth', {
      token: 'gho_test-oauth',
      priority: 10
    })
    const pat = account('pat', {
      token: 'github_pat_test-pat',
      priority: 1
    })
    const f = fakes([oauth, pat], {
      'gho_test-oauth': { chatRemainingPercent: 40 },
      'github_pat_test-pat': { chatRemainingPercent: 95 }
    })
    const router = new Router({
      accounts: f.accountStore,
      client: f.client,
      ledger: f.ledger
    })

    expect((await router.select()).account.id).toBe('oauth')
  })

  it('rejects an all-PAT pool in both eligible and fallback paths', async () => {
    const accounts = [
      account('pat-high', {
        token: 'github_pat_high',
        thresholdPercent: 80,
        priority: 1
      }),
      account('pat-low', {
        token: 'ghp_low',
        thresholdPercent: 80,
        priority: 2
      })
    ]
    const f = fakes(accounts, {
      github_pat_high: { chatRemainingPercent: 90 },
      ghp_low: { chatRemainingPercent: 10 }
    })
    const router = new Router({
      accounts: f.accountStore,
      client: f.client,
      ledger: f.ledger
    })

    await expect(router.select()).rejects.toBeInstanceOf(WingmanError)
    await expect(router.select()).rejects.toMatchObject({
      code: 'ALL_ACCOUNTS_EXHAUSTED'
    })
  })
})
