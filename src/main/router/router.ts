import { allAccountsExhausted } from '../../shared/errors'
import type { Account, AccountPublic, Quota } from '../../shared/types'
import type { AccountStore } from '../store/accounts'
import type { CopilotClient } from '../copilot/client'
import { classifyGithubToken } from '../copilot/token'
import type { Logger } from '../util/logger'
import { Ledger } from './ledger'

export type RouterStrategy = 'least-remaining' | 'priority'

export interface RouterOptions {
  accounts: Pick<AccountStore, 'list' | 'get' | 'markStatus'>
  client: Pick<CopilotClient, 'userQuota'>
  ledger: Ledger
  strategy?: RouterStrategy
  sticky?: boolean
  cooldownMs?: number
  thresholdPercent?: number
  now?: () => number
  logger?: Logger
  score?: (candidate: {
    account: Account
    quota: Quota
    remainingPercent: number
  }) => number
}

export interface Selection {
  account: Account
  quota: Quota
  remainingPercent: number
  warned: boolean
}

interface Candidate extends Selection {
  account: Account
  quota: Quota
  remainingPercent: number
  warned: false
}

export class Router {
  private readonly accounts: Pick<AccountStore, 'list' | 'get' | 'markStatus'>
  private readonly client: Pick<CopilotClient, 'userQuota'>
  private readonly ledger: Ledger
  private readonly strategy: RouterStrategy
  private readonly sticky: boolean
  private readonly cooldownMs: number
  private readonly thresholdPercent: number
  private readonly now: () => number
  private readonly logger?: Logger
  private readonly score?: RouterOptions['score']
  private readonly stickyMappings = new Map<string, string>()

  constructor(options: RouterOptions) {
    this.accounts = options.accounts
    this.client = options.client
    this.ledger = options.ledger
    this.strategy = options.strategy ?? 'least-remaining'
    this.sticky = options.sticky !== false
    this.cooldownMs = options.cooldownMs ?? 60000
    this.thresholdPercent = options.thresholdPercent ?? 20
    this.now = options.now ?? Date.now
    this.logger = options.logger
    this.score = options.score
  }

  async select(
    options: { conversationKey?: string; excludeAccountIds?: string[] } = {}
  ): Promise<Selection> {
    const publics = await this.accounts.list()
    const excluded = options.excludeAccountIds ?? []

    const eligible: Candidate[] = []
    for (const publicAccount of publics) {
      const full = await this.accounts.get(publicAccount.id)
      if (!full) continue
      if (!this.isBaseCandidate(publicAccount, full, excluded)) continue

      const { quota, remainingPercent } = await this.getQuota(full)
      const threshold = full.thresholdPercent ?? this.thresholdPercent
      if (remainingPercent >= threshold) {
        eligible.push({
          account: full,
          quota,
          remainingPercent,
          warned: false
        })
      }
    }

    if (eligible.length === 0) {
      const fallback: Candidate[] = []
      for (const publicAccount of publics) {
        const full = await this.accounts.get(publicAccount.id)
        if (!full || !this.isBaseCandidate(publicAccount, full, excluded)) continue
        const { quota, remainingPercent } = await this.getQuota(full)
        fallback.push({
          account: full,
          quota,
          remainingPercent,
          warned: false
        })
      }
      if (fallback.length === 0) {
        throw allAccountsExhausted('No eligible Copilot accounts')
      }

      fallback.sort((left, right) =>
        right.remainingPercent - left.remainingPercent
      )
      const selected = fallback[0]
      if (!selected) throw allAccountsExhausted('No eligible Copilot accounts')
      this.logger?.warn('All accounts below threshold; using best available', {
        accountId: selected.account.id
      })
      return {
        account: selected.account,
        quota: selected.quota,
        remainingPercent: selected.remainingPercent,
        warned: true
      }
    }

    if (this.sticky && options.conversationKey) {
      const mappedId = this.stickyMappings.get(options.conversationKey)
      if (mappedId) {
        const mapped = eligible.find((candidate) => candidate.account.id === mappedId)
        if (mapped) {
          const { quota, remainingPercent } = await this.getQuota(mapped.account)
          const threshold =
            mapped.account.thresholdPercent ?? this.thresholdPercent
          if (remainingPercent >= threshold) {
            const selection: Candidate = {
              account: mapped.account,
              quota,
              remainingPercent,
              warned: false
            }
            this.stickyMappings.set(options.conversationKey, selection.account.id)
            return selection
          }
        }
      }
    }

    let selected: Candidate
    if (this.score) {
      let best = eligible[0]
      if (!best) throw allAccountsExhausted('No eligible Copilot accounts')
      let bestScore = this.score({
        account: best.account,
        quota: best.quota,
        remainingPercent: best.remainingPercent
      })
      for (const candidate of eligible.slice(1)) {
        const candidateScore = this.score({
          account: candidate.account,
          quota: candidate.quota,
          remainingPercent: candidate.remainingPercent
        })
        if (candidateScore > bestScore) {
          best = candidate
          bestScore = candidateScore
        }
      }
      selected = best
    } else if (this.strategy === 'priority') {
      eligible.sort((left, right) =>
        left.account.priority - right.account.priority ||
        left.remainingPercent - right.remainingPercent
      )
      selected = eligible[0] as Candidate
    } else {
      eligible.sort((left, right) =>
        left.remainingPercent - right.remainingPercent ||
        left.account.priority - right.account.priority
      )
      selected = eligible[0] as Candidate
    }

    if (options.conversationKey && this.sticky) {
      this.stickyMappings.set(options.conversationKey, selected.account.id)
    }
    return selected
  }

  report429(accountId: string): void {
    const until = this.now() + this.cooldownMs
    this.ledger.setCooldown(accountId, until)
    void this.accounts
      .markStatus(accountId, 'cooldown', {
        cooldownUntil: new Date(until).toISOString(),
        lastError: 'Rate limited (429)'
      })
      .catch(() => {})
    for (const [conversationKey, mappedId] of this.stickyMappings) {
      if (mappedId === accountId) this.stickyMappings.delete(conversationKey)
    }
  }

  reportSuccess(accountId: string): void {
    this.ledger.clearCooldown(accountId)
    void this.accounts.markStatus(accountId, 'healthy').catch(() => {})
  }

  recordRequest(accountId: string): void {
    this.ledger.recordRequest(accountId)
  }

  reset(): void {
    this.stickyMappings.clear()
  }

  private isBaseCandidate(
    publicAccount: AccountPublic,
    full: Account,
    excluded: string[]
  ): boolean {
    return publicAccount.enabled &&
      !publicAccount.manual &&
      full.enabled &&
      !full.manual &&
      !excluded.includes(full.id) &&
      classifyGithubToken(full.token) !== 'pat' &&
      !this.ledger.isCoolingDown(full.id)
  }

  private async getQuota(account: Account): Promise<{ quota: Quota; remainingPercent: number }> {
    try {
      const quota = await this.client.userQuota(account.token)
      return {
        quota,
        remainingPercent: quota.chatRemainingPercent ?? 100
      }
    } catch {
      this.logger?.warn('Failed to fetch account quota', { accountId: account.id })
      return { quota: {}, remainingPercent: 100 }
    }
  }
}
