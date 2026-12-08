import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountStore, type Cipher } from '../src/main/store/accounts'

const temporaryDirectories: string[] = []

const cipher: Cipher = {
  encrypt: (plain) => `enc:${Buffer.from(plain).toString('base64')}`,
  decrypt: (encrypted) => Buffer.from(encrypted.slice(4), 'base64').toString()
}

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wingman-accounts-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  )
})

describe('account store', () => {
  it('adds accounts and only exposes plaintext through get', async () => {
    const directory = await createTempDirectory()
    const store = new AccountStore({
      baseDir: directory,
      cipher,
      now: () => 1700000000000,
      id: () => 'account-1'
    })

    const publicAccount = await store.add({
      name: 'Primary',
      token: 'ghp_secret-token',
      priority: 10
    })

    expect(publicAccount).toMatchObject({
      id: 'account-1',
      name: 'Primary',
      priority: 10,
      enabled: true,
      hasToken: true,
      tokenKind: 'pat'
    })
    expect(publicAccount).not.toHaveProperty('token')

    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]).not.toHaveProperty('token')
    expect(list[0]?.hasToken).toBe(true)

    expect(await store.get('account-1')).toMatchObject({
      id: 'account-1',
      token: 'ghp_secret-token'
    })
  })

  it('persists accounts across store instances', async () => {
    const directory = await createTempDirectory()
    const first = new AccountStore({
      baseDir: directory,
      cipher,
      id: () => 'persistent-account'
    })
    await first.add({ name: 'Persistent', token: 'github_pat_persistent-secret' })

    const second = new AccountStore({ baseDir: directory, cipher })
    expect(await second.get('persistent-account')).toMatchObject({
      name: 'Persistent',
      token: 'github_pat_persistent-secret'
    })
  })

  it('exposes OAuth, PAT, and unknown token kinds', async () => {
    const directory = await createTempDirectory()
    const store = new AccountStore({
      baseDir: directory,
      cipher,
      id: () => 'oauth-account'
    })
    const oauth = await store.add({ name: 'OAuth', token: 'gho_oauth-token' })
    expect(oauth.tokenKind).toBe('oauth')

    const pat = await store.add({
      name: 'PAT',
      token: 'github_pat_personal-token',
      priority: 2
    })
    expect(pat.tokenKind).toBe('pat')

    const unknownDirectory = await createTempDirectory()
    await writeFile(
      path.join(unknownDirectory, 'accounts.json'),
      JSON.stringify({
        version: 1,
        accounts: [
          {
            id: 'unknown-account',
            name: 'Unknown',
            tokenEnc: cipher.encrypt('ghx_unknown-token')
          }
        ]
      }),
      'utf8'
    )
    const unknownStore = new AccountStore({ baseDir: unknownDirectory, cipher })
    await expect(unknownStore.list()).resolves.toMatchObject([
      { id: 'unknown-account', tokenKind: 'unknown', hasToken: true }
    ])
  })

  it('loads legacy token-usage fields without exposing or retaining them', async () => {
    const directory = await createTempDirectory()
    await writeFile(
      path.join(directory, 'accounts.json'),
      JSON.stringify({
        version: 1,
        accounts: [
          {
            id: 'legacy-account',
            name: 'Legacy',
            tokenEnc: cipher.encrypt('gho_legacy'),
            monthlyTokenBudget: 500,
            usedTokensMonth: 123,
            usageMonth: '2026-01'
          }
        ]
      }),
      'utf8'
    )
    const store = new AccountStore({
      baseDir: directory,
      cipher,
      id: () => 'legacy-account'
    })

    expect(await store.get('legacy-account')).not.toHaveProperty('monthlyTokenBudget')
    expect(await store.get('legacy-account')).not.toHaveProperty('usedTokensMonth')
    expect(await store.get('legacy-account')).not.toHaveProperty('usageMonth')
    expect(await store.get('legacy-account')).toMatchObject({ name: 'Legacy' })
  })

  it('persists status details and clears them when healthy', async () => {
    const directory = await createTempDirectory()
    const now = Date.UTC(2026, 0, 1)
    const first = new AccountStore({
      baseDir: directory,
      cipher,
      now: () => now,
      id: () => 'status-account'
    })
    await first.add({ name: 'Status', token: 'gho_status' })

    const cooldownUntil = '2026-01-01T01:00:00.000Z'
    await first.markStatus('status-account', 'cooldown', {
      cooldownUntil,
      lastError: 'Rate limited'
    })

    const reloaded = new AccountStore({ baseDir: directory, cipher, now: () => now })
    expect(await reloaded.get('status-account')).toMatchObject({
      status: 'cooldown',
      cooldownUntil,
      lastError: 'Rate limited',
      lastCheckedAt: new Date(now).toISOString()
    })

    await reloaded.markStatus('status-account', 'healthy')
    const healthy = await reloaded.get('status-account')
    expect(healthy?.status).toBe('healthy')
    expect(healthy).not.toHaveProperty('cooldownUntil')
    expect(healthy).not.toHaveProperty('lastError')
  })

  it('stores quota percent and reads unsupported status', async () => {
    const directory = await createTempDirectory()
    const store = new AccountStore({ baseDir: directory, cipher, id: () => 'quota-account' })
    await store.add({ name: 'Quota', token: 'gho_quota' })

    await store.markStatus('quota-account', 'healthy', { quotaPercent: 42 })
    expect(await store.list()).toMatchObject([{ quotaPercent: 42, status: 'healthy' }])

    await store.markStatus('quota-account', 'error')
    expect(await store.get('quota-account')).not.toHaveProperty('quotaPercent')

    const unsupportedDirectory = await createTempDirectory()
    await writeFile(
      path.join(unsupportedDirectory, 'accounts.json'),
      JSON.stringify({
        version: 1,
        accounts: [
          {
            id: 'unsupported-account',
            name: 'Unsupported',
            tokenEnc: cipher.encrypt('gho_unsupported'),
            status: 'unsupported',
            quotaPercent: 10
          }
        ]
      }),
      'utf8'
    )
    const unsupportedStore = new AccountStore({ baseDir: unsupportedDirectory, cipher })
    expect(await unsupportedStore.list()).toMatchObject([
      { id: 'unsupported-account', status: 'unsupported', quotaPercent: 10 }
    ])
  })

  it('updates status when enabling and disabling accounts', async () => {
    const directory = await createTempDirectory()
    const store = new AccountStore({
      baseDir: directory,
      cipher,
      id: () => 'enabled-account'
    })
    await store.add({ name: 'Enabled', token: 'gho_enabled' })
    await store.markStatus('enabled-account', 'cooldown', {
      cooldownUntil: '2026-01-01T01:00:00.000Z'
    })

    const disabled = await store.setEnabled('enabled-account', false)
    expect(disabled).toMatchObject({ enabled: false, status: 'disabled' })
    expect(disabled).not.toHaveProperty('cooldownUntil')

    const enabled = await store.setEnabled('enabled-account', true)
    expect(enabled).toMatchObject({ enabled: true, status: 'unknown' })
  })

  it('re-encrypts updated tokens and removes accounts', async () => {
    const directory = await createTempDirectory()
    const store = new AccountStore({
      baseDir: directory,
      cipher,
      id: () => 'account-1'
    })
    await store.add({ name: 'Primary', token: 'ghp_old-secret' })

    await store.update('account-1', { token: 'gho_new-secret', name: 'Renamed' })
    expect(await store.get('account-1')).toMatchObject({
      name: 'Renamed',
      token: 'gho_new-secret'
    })

    await store.remove('account-1')
    expect(await store.list()).toEqual([])
  })

  it('renames accounts with trimmed unique names without changing the token', async () => {
    const directory = await createTempDirectory()
    const store = new AccountStore({
      baseDir: directory,
      cipher,
      id: (() => {
        let next = 0
        return () => `account-${++next}`
      })()
    })
    await store.add({ name: 'Primary', token: 'ghp_primary' })
    await store.add({ name: 'Backup', token: 'gho_backup' })

    const renamed = await store.rename('account-1', '  Renamed  ')
    expect(renamed.name).toBe('Renamed')
    expect(await store.get('account-1')).toMatchObject({
      name: 'Renamed',
      token: 'ghp_primary'
    })
    await expect(store.rename('account-1', '   ')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Account name is required'
    })
    await expect(store.rename('account-1', '  bAcKuP ')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'An account named "bAcKuP" already exists'
    })
  })

  it('never writes plaintext tokens or leaves temporary files', async () => {
    const directory = await createTempDirectory()
    const store = new AccountStore({
      baseDir: directory,
      cipher,
      id: () => 'account-1'
    })
    await store.add({ name: 'Primary', token: 'ghp_do-not-write-me' })

    const accountsJson = await readFile(path.join(directory, 'accounts.json'), 'utf8')
    expect(accountsJson).not.toContain('ghp_do-not-write-me')
    expect(accountsJson).toContain('enc:')

    const files = await readdir(directory)
    expect(files.filter((file) => file.endsWith('.tmp'))).toEqual([])
  })

  it('imports once and does not overwrite accounts with the same name', async () => {
    const directory = await createTempDirectory()
    const sourceDirectory = await createTempDirectory()
    const sourcePath = path.join(sourceDirectory, 'copilot-accounts.json')
    await writeFile(
      sourcePath,
      JSON.stringify({
        threshold_percent: 35,
        accounts: [
          { name: 'Primary', token: 'ghp_primary', priority: 5, manual: true },
          { name: 'Backup', token: 'gho_backup', priority: 20 }
        ]
      }),
      'utf8'
    )

    const store = new AccountStore({
      baseDir: directory,
      cipher,
      id: () => 'account-primary',
      now: () => 1700000000000
    })
    await store.add({ name: 'Primary', token: 'ghp_existing', priority: 1 })

    expect(await store.importFromCopilotAccounts(sourcePath)).toEqual({
      imported: 1,
      skipped: 1
    })
    expect(await store.importFromCopilotAccounts(sourcePath)).toEqual({
      imported: 0,
      skipped: 2
    })

    const primary = await store.get('account-primary')
    expect(primary?.token).toBe('ghp_existing')
  })
})
