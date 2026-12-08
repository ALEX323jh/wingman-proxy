export interface LedgerEntry {
  accountId: string
  requests: number
  lastUsedAt?: number
  cooldownUntil?: number
}

export class Ledger {
  private readonly now: () => number
  private readonly entries = new Map<string, LedgerEntry>()

  constructor(options?: { now?: () => number }) {
    this.now = options?.now ?? Date.now
  }

  recordRequest(accountId: string): LedgerEntry {
    const now = this.now()
    const entry = this.getEntry(accountId)
    entry.requests += 1
    entry.lastUsedAt = now
    return { ...entry }
  }

  get(accountId: string): LedgerEntry | undefined {
    const entry = this.entries.get(accountId)
    if (!entry) return undefined
    return { ...entry }
  }

  isCoolingDown(accountId: string, now?: number): boolean {
    const entry = this.entries.get(accountId)
    if (!entry) return false
    const until = entry.cooldownUntil
    return until !== undefined && until > (now ?? this.now())
  }

  setCooldown(accountId: string, until: number): void {
    const entry = this.getEntry(accountId)
    entry.cooldownUntil = until
  }

  clearCooldown(accountId: string): void {
    const entry = this.entries.get(accountId)
    if (entry) delete entry.cooldownUntil
  }

  snapshot(): LedgerEntry[] {
    return Array.from(this.entries.values(), (entry) => ({ ...entry }))
  }

  private getEntry(accountId: string): LedgerEntry {
    let entry = this.entries.get(accountId)
    if (!entry) {
      entry = {
        accountId,
        requests: 0
      }
      this.entries.set(accountId, entry)
    }
    return entry
  }
}
