import os from 'node:os'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { CopilotClient } from '../src/main/copilot/client'
import { classifyGithubToken, CopilotTokenService } from '../src/main/copilot/token'
import { Ledger } from '../src/main/router/ledger'
import { Router } from '../src/main/router/router'
import { WingmanError } from '../src/shared/errors'
import type { Account, AccountPublic, Quota } from '../src/shared/types'

interface SourceAccount {
  name: string
  token: string
  priority?: number
  manual?: boolean
}

interface SourceFile {
  accounts: SourceAccount[]
  thresholdPercent: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function loadSource(contents: string): SourceFile | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch {
    return null
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.accounts)) return null

  const thresholdPercent =
    typeof parsed.threshold_percent === 'number' &&
    Number.isFinite(parsed.threshold_percent)
      ? parsed.threshold_percent
      : 20

  const accounts: SourceAccount[] = []
  for (const item of parsed.accounts) {
    if (
      isRecord(item) &&
      typeof item.name === 'string' &&
      item.name.trim().length > 0 &&
      typeof item.token === 'string' &&
      item.token.length > 0
    ) {
      accounts.push({
        name: item.name,
        token: item.token,
        ...(typeof item.priority === 'number' ? { priority: item.priority } : {}),
        ...(typeof item.manual === 'boolean' ? { manual: item.manual } : {})
      })
    }
  }

  return { accounts, thresholdPercent }
}

function safeErrorMessage(error: unknown, tokens: string[]): string {
  let message =
    error instanceof WingmanError
      ? `${error.code}: ${error.message}`
      : error instanceof Error
        ? error.message
        : 'Unknown error'

  for (const token of tokens) {
    if (token.length > 0) message = message.split(token).join('***')
  }
  message = message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
    .replace(/gh[pousr]_[A-Za-z0-9]+/gi, '***')
    .replace(/github_pat_[A-Za-z0-9]+/gi, '***')
  return message
}

function toPublic(
  account: Account,
  quotaByToken: Map<string, Quota>
): AccountPublic {
  const quotaPercent = quotaByToken.get(account.token)?.chatRemainingPercent
  return {
    id: account.id,
    name: account.name,
    ...(account.login === undefined ? {} : { login: account.login }),
    priority: account.priority,
    enabled: account.enabled,
    manual: account.manual,
    thresholdPercent: account.thresholdPercent,
    ...(quotaPercent === undefined ? {} : { quotaPercent }),
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    status: account.status,
    ...(account.cooldownUntil === undefined ? {} : { cooldownUntil: account.cooldownUntil }),
    ...(account.lastError === undefined ? {} : { lastError: account.lastError }),
    ...(account.lastCheckedAt === undefined ? {} : { lastCheckedAt: account.lastCheckedAt }),
    hasToken: true,
    tokenKind: classifyGithubToken(account.token)
  }
}

async function main(): Promise<void> {
  const sourcePath = path.join(os.homedir(), '.config', 'copilot-accounts.json')
  let contents: string
  try {
    contents = await readFile(sourcePath, 'utf8')
  } catch (error) {
    const missing = isRecord(error) && error.code === 'ENOENT'
    console.error(
      missing
        ? `Accounts file not found: ${sourcePath}`
        : 'Could not read accounts file.'
    )
    process.exit(1)
  }

  const source = loadSource(contents)
  if (!source || source.accounts.length === 0) {
    console.error('Accounts file is missing, invalid, or empty.')
    process.exit(1)
  }

  const tokenService = new CopilotTokenService()
  const client = new CopilotClient({ tokenService })
  const quotaByToken = new Map<string, Quota>()
  let successful = 0

  for (const account of source.accounts) {
    const kind = classifyGithubToken(account.token)
    if (kind === 'pat') {
      try {
        const quota = await client.userQuota(account.token)
        quotaByToken.set(account.token, quota)
        const percentage =
          quota.chatRemainingPercent === undefined
            ? 'n/a'
            : `${quota.chatRemainingPercent.toFixed(1)}%`
        console.log(
          `- ${account.name}: UNSUPPORTED (PAT cannot call Copilot inference; use an OAuth token gho_/ghu_) | chat ${percentage}`
        )
      } catch {
        console.log(
          `- ${account.name}: UNSUPPORTED (PAT cannot call Copilot inference; use an OAuth token gho_/ghu_) | chat n/a`
        )
      }
      continue
    }

    try {
      await tokenService.getToken(account.token)
      const models = await client.models(account.token)
      const quota = await client.userQuota(account.token)
      quotaByToken.set(account.token, quota)

      const sample = models.slice(0, 3).map((model) => model.id)
      const percentage =
        quota.chatRemainingPercent === undefined
          ? 'n/a'
          : `${quota.chatRemainingPercent.toFixed(1)}%`
      console.log(
        `- ${account.name}: token OK | models ${models.length} [${sample.join(', ')}] | chat ${percentage}`
      )
      successful += 1
    } catch (error) {
      console.log(
        `- ${account.name}: FAILED (${safeErrorMessage(error, [account.token])})`
      )
    }
  }

  const now = new Date().toISOString()
  const inferenceSourceAccounts = source.accounts.filter(
    (sourceAccount) => classifyGithubToken(sourceAccount.token) !== 'pat'
  )
  if (inferenceSourceAccounts.length === 0) {
    console.log('Selected: none (no inference-capable accounts)')
  } else {
    const accounts: Account[] = inferenceSourceAccounts.map((sourceAccount) => ({
      id: sourceAccount.name,
      name: sourceAccount.name,
      token: sourceAccount.token,
      priority: sourceAccount.priority ?? 99,
      enabled: true,
      manual: sourceAccount.manual ?? false,
      thresholdPercent: source.thresholdPercent,
      createdAt: now,
      updatedAt: now,
      status: 'unknown'
    }))

    const adapter = {
      list: async () => accounts.map((account) => toPublic(account, quotaByToken)),
      get: async (id: string) => accounts.find((account) => account.id === id)
    }
    const fakeClient = {
      userQuota: async (token: string) => quotaByToken.get(token) ?? {}
    }
    const ledger = new Ledger()
    const router = new Router({
      accounts: adapter,
      client: fakeClient,
      ledger,
      thresholdPercent: source.thresholdPercent
    })

    try {
      const selection = await router.select()
      const percentage = selection.remainingPercent.toFixed(1)
      console.log(
        `Selected: ${selection.account.name} (remaining ${percentage}%)${selection.warned ? ' (warning: below threshold)' : ''}`
      )
    } catch (error) {
      if (error instanceof WingmanError && error.code === 'ALL_ACCOUNTS_EXHAUSTED') {
        const onlyManual = inferenceSourceAccounts.every(
          (sourceAccount) => sourceAccount.manual === true
        )
        if (onlyManual) {
          console.log(
            'Selected: none (only manual inference-capable accounts; add an OAuth token for a routable account)'
          )
        } else {
          console.log('Selected: none')
        }
      } else {
        throw error
      }
    }
  }

  if (successful === 0) process.exit(1)
}

await main()
