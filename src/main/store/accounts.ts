import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { badRequest, notFound } from '../../shared/errors'
import type { Account, AccountPublic, AccountStatus } from '../../shared/types'
import { classifyGithubToken } from '../copilot/token'

export interface Cipher {
  encrypt(plain: string): string
  decrypt(encrypted: string): string
}

export interface AccountStoreOptions {
  baseDir: string
  cipher: Cipher
  now?: () => number
  id?: () => string
}

export interface AddAccountInput {
  name: string
  token: string
  priority?: number
  manual?: boolean
  thresholdPercent?: number
  login?: string
}

type StoredAccount = Omit<Account, 'token'> & { tokenEnc: string }

interface StoredAccounts {
  version: 1
  accounts: StoredAccount[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT'
}

export class AccountStore {
  private readonly baseDir: string
  private readonly cipher: Cipher
  private readonly now: () => number
  private readonly id: () => string
  private readonly accountsFile: string
  private accounts: Account[] = []
  private loaded = false

  constructor(options: AccountStoreOptions) {
    this.baseDir = options.baseDir
    this.cipher = options.cipher
    this.now = options.now ?? Date.now
    this.id = options.id ?? randomUUID
    this.accountsFile = path.join(this.baseDir, 'accounts.json')
  }

  async list(): Promise<AccountPublic[]> {
    await this.ensureLoaded()
    return this.accounts.map((account) => this.toPublic(account))
  }

  async get(id: string): Promise<Account | undefined> {
    await this.ensureLoaded()
    const account = this.accounts.find((item) => item.id === id)
    return account ? { ...account } : undefined
  }

  async add(input: AddAccountInput): Promise<AccountPublic> {
    await this.ensureLoaded()
    const name = input.name.trim()
    if (!name) throw badRequest('Account name is required')
    if (!/^gh[pousr]_|^github_pat_/i.test(input.token)) {
      throw badRequest('Token must be a GitHub token')
    }

    const timestamp = new Date(this.now()).toISOString()
    const account: Account = {
      id: this.id(),
      name,
      ...(input.login === undefined ? {} : { login: input.login }),
      token: input.token,
      priority: input.priority ?? 99,
      enabled: true,
      manual: input.manual ?? false,
      thresholdPercent: input.thresholdPercent ?? 20,
      createdAt: timestamp,
      updatedAt: timestamp,
      status: 'unknown'
    }

    this.accounts.push(account)
    await this.persist()
    return this.toPublic(account)
  }

  async update(id: string, patch: Partial<AddAccountInput>): Promise<AccountPublic> {
    await this.ensureLoaded()
    const account = this.findRequired(id)

    if (patch.name !== undefined) {
      const name = patch.name.trim()
      if (!name) throw badRequest('Account name is required')
      account.name = name
    }
    if (patch.token !== undefined) {
      if (!/^gh[pousr]_|^github_pat_/i.test(patch.token)) {
        throw badRequest('Token must be a GitHub token')
      }
      account.token = patch.token
    }
    if (patch.priority !== undefined) account.priority = patch.priority
    if (patch.manual !== undefined) account.manual = patch.manual
    if (patch.thresholdPercent !== undefined) account.thresholdPercent = patch.thresholdPercent
    if (patch.login !== undefined) account.login = patch.login
    account.updatedAt = new Date(this.now()).toISOString()

    await this.persist()
    return this.toPublic(account)
  }

  async rename(id: string, name: string): Promise<AccountPublic> {
    await this.ensureLoaded()
    const account = this.findRequired(id)
    const trimmedName = name.trim()
    if (!trimmedName) throw badRequest('Account name is required')
    if (
      this.accounts.some(
        (item) => item.id !== id && item.name.trim().toLowerCase() === trimmedName.toLowerCase()
      )
    ) {
      throw badRequest(`An account named "${trimmedName}" already exists`)
    }

    account.name = trimmedName
    account.updatedAt = new Date(this.now()).toISOString()
    await this.persist()
    return this.toPublic(account)
  }

  async remove(id: string): Promise<void> {
    await this.ensureLoaded()
    const index = this.accounts.findIndex((account) => account.id === id)
    if (index === -1) throw notFound(`Account ${id} not found`)
    this.accounts.splice(index, 1)
    await this.persist()
  }

  async setEnabled(id: string, enabled: boolean): Promise<AccountPublic> {
    await this.ensureLoaded()
    const account = this.findRequired(id)
    account.enabled = enabled
    if (!enabled) {
      account.status = 'disabled'
      delete account.cooldownUntil
    } else if (account.status === 'disabled') {
      account.status = 'unknown'
    }
    account.updatedAt = new Date(this.now()).toISOString()
    await this.persist()
    return this.toPublic(account)
  }

  async markStatus(
    id: string,
    status: AccountStatus,
    details?: { cooldownUntil?: string; lastError?: string; quotaPercent?: number }
  ): Promise<AccountPublic> {
    await this.ensureLoaded()
    const account = this.findRequired(id)
    account.status = status
    account.lastCheckedAt = new Date(this.now()).toISOString()

    if (status === 'error') {
      delete account.quotaPercent
    } else if (details?.quotaPercent !== undefined) {
      account.quotaPercent = details.quotaPercent
    } else if (status === 'unsupported') {
      delete account.quotaPercent
    }

    if (details?.cooldownUntil !== undefined) {
      account.cooldownUntil = details.cooldownUntil
    } else if (status !== 'cooldown') {
      delete account.cooldownUntil
    }

    if (details?.lastError !== undefined) {
      account.lastError = details.lastError
    } else if (status === 'healthy') {
      delete account.lastError
    }

    account.updatedAt = new Date(this.now()).toISOString()
    await this.persist()
    return this.toPublic(account)
  }

  async setManual(id: string, manual: boolean): Promise<AccountPublic> {
    await this.ensureLoaded()
    const account = this.findRequired(id)
    account.manual = manual
    account.updatedAt = new Date(this.now()).toISOString()
    await this.persist()
    return this.toPublic(account)
  }

  async importFromCopilotAccounts(
    sourcePath: string
  ): Promise<{ imported: number; skipped: number }> {
    await this.ensureLoaded()

    let contents: string
    try {
      contents = await readFile(sourcePath, 'utf8')
    } catch (error) {
      if (isMissingFile(error)) return { imported: 0, skipped: 0 }
      throw error
    }

    let source: unknown
    try {
      source = JSON.parse(contents)
    } catch {
      return { imported: 0, skipped: 0 }
    }
    if (!isRecord(source) || !Array.isArray(source.accounts)) {
      return { imported: 0, skipped: 0 }
    }

    const thresholdPercent =
      typeof source.threshold_percent === 'number' &&
      Number.isFinite(source.threshold_percent)
        ? source.threshold_percent
        : 20

    let imported = 0
    let skipped = 0
    for (const item of source.accounts) {
      if (!isRecord(item) || typeof item.name !== 'string' || typeof item.token !== 'string') {
        skipped += 1
        continue
      }

      if (this.accounts.some((account) => account.name === item.name)) {
        skipped += 1
        continue
      }

      await this.add({
        name: item.name,
        token: item.token,
        ...(typeof item.priority === 'number' ? { priority: item.priority } : {}),
        ...(typeof item.manual === 'boolean' ? { manual: item.manual } : {}),
        thresholdPercent
      })
      imported += 1
    }

    return { imported, skipped }
  }

  private findRequired(id: string): Account {
    const account = this.accounts.find((item) => item.id === id)
    if (!account) throw notFound(`Account ${id} not found`)
    return account
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return

    let contents: string
    try {
      contents = await readFile(this.accountsFile, 'utf8')
    } catch (error) {
      if (isMissingFile(error)) {
        this.loaded = true
        return
      }
      throw error
    }

    try {
      const stored: unknown = JSON.parse(contents)
      if (!isRecord(stored) || !Array.isArray(stored.accounts)) {
        this.loaded = true
        return
      }

      const accounts: Account[] = []
      for (const item of stored.accounts) {
        if (!isRecord(item) || typeof item.id !== 'string' || typeof item.tokenEnc !== 'string') {
          continue
        }
        const { tokenEnc, ...accountFields } = item
        if (typeof accountFields.name !== 'string') continue

        accounts.push({
          id: item.id,
          name: accountFields.name,
          ...(typeof accountFields.login === 'string' ? { login: accountFields.login } : {}),
          token: this.cipher.decrypt(tokenEnc),
          priority: typeof accountFields.priority === 'number' ? accountFields.priority : 99,
          enabled: typeof accountFields.enabled === 'boolean' ? accountFields.enabled : true,
          manual: typeof accountFields.manual === 'boolean' ? accountFields.manual : false,
          thresholdPercent:
            typeof accountFields.thresholdPercent === 'number'
              ? accountFields.thresholdPercent
              : 20,
          ...(typeof accountFields.quotaPercent === 'number'
            ? { quotaPercent: accountFields.quotaPercent }
            : {}),
          createdAt:
            typeof accountFields.createdAt === 'string'
              ? accountFields.createdAt
              : new Date(this.now()).toISOString(),
          updatedAt:
            typeof accountFields.updatedAt === 'string'
              ? accountFields.updatedAt
              : new Date(this.now()).toISOString(),
          status: this.readStatus(accountFields.status),
          ...(typeof accountFields.cooldownUntil === 'string'
            ? { cooldownUntil: accountFields.cooldownUntil }
            : {}),
          ...(typeof accountFields.lastError === 'string'
            ? { lastError: accountFields.lastError }
            : {}),
          ...(typeof accountFields.lastCheckedAt === 'string'
            ? { lastCheckedAt: accountFields.lastCheckedAt }
            : {})
        })
      }
      this.accounts = accounts
    } catch {
      this.accounts = []
    }
    this.loaded = true
  }

  private readStatus(status: unknown): AccountStatus {
    return status === 'healthy' ||
      status === 'cooldown' ||
      status === 'exhausted' ||
      status === 'disabled' ||
      status === 'error' ||
      status === 'unknown' ||
      status === 'unsupported'
      ? status
      : 'unknown'
  }

  private toPublic(account: Account): AccountPublic {
    return {
      id: account.id,
      name: account.name,
      ...(account.login === undefined ? {} : { login: account.login }),
      priority: account.priority,
      enabled: account.enabled,
      manual: account.manual,
      thresholdPercent: account.thresholdPercent,
      ...(account.quotaPercent === undefined ? {} : { quotaPercent: account.quotaPercent }),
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

  private async persist(): Promise<void> {
    await mkdir(this.baseDir, { recursive: true })

    const accounts: StoredAccount[] = this.accounts.map((account) => {
      const { token, ...storedFields } = account
      return {
        ...storedFields,
        tokenEnc: this.cipher.encrypt(token)
      }
    })
    const stored: StoredAccounts = { version: 1, accounts }
    const contents = `${JSON.stringify(stored, null, 2)}\n`
    const temporary = `${this.accountsFile}.${randomUUID()}.tmp`

    await writeFile(temporary, contents, 'utf8')
    await rename(temporary, this.accountsFile)
  }
}
