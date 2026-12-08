import type { Account, AccountPublic, ModelInfo, Quota } from '../shared/types'
import { classifyGithubToken } from './copilot/token'
import type { CopilotClient } from './copilot/client'
import type { AccountStore } from './store/accounts'
import type { Logger } from './util/logger'

export interface AccountHealthResult {
  quota: Quota
  models: string[]
}

export interface AccountHealthDeps {
  store: Pick<AccountStore, 'list' | 'get' | 'markStatus'>
  client: Pick<CopilotClient, 'userQuota' | 'models'>
  logger: Pick<Logger, 'warn'>
}

function quotaPercent(quota: Quota): number | undefined {
  const percent = quota.chatRemainingPercent
  return typeof percent === 'number' && Number.isFinite(percent)
    ? percent
    : undefined
}

export async function refreshAccountHealth(
  deps: AccountHealthDeps,
  id?: string
): Promise<Map<string, AccountHealthResult>> {
  const listed: AccountPublic[] = id
    ? []
    : await deps.store.list()
  const ids = id
    ? [id]
    : listed.filter((account) => account.enabled).map((account) => account.id)
  const results = new Map<string, AccountHealthResult>()

  for (const accountId of ids) {
    const account: Account | undefined = await deps.store.get(accountId)
    if (!account || !account.enabled) continue

    try {
      const quota = await deps.client.userQuota(account.token)
      if (classifyGithubToken(account.token) === 'pat') {
        await deps.store.markStatus(account.id, 'unsupported', {
          quotaPercent: quotaPercent(quota),
          lastError: 'PAT cannot call inference'
        })
        results.set(account.id, { quota, models: [] })
        continue
      }

      const models: ModelInfo[] = await deps.client.models(account.token)
      await deps.store.markStatus(account.id, 'healthy', {
        quotaPercent: quotaPercent(quota)
      })
      results.set(account.id, { quota, models: models.map((model) => model.id) })
    } catch {
      await deps.store.markStatus(account.id, 'error', {
        lastError: 'Account health check failed'
      })
      deps.logger.warn('Account health check failed', { accountId: account.id })
    }
  }

  return results
}
