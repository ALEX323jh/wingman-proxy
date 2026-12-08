import { randomUUID } from 'node:crypto'
import type { RequestLog } from '../../shared/types'

export class RequestLogBuffer {
  private readonly limit: number
  private readonly now: () => number
  private readonly id: () => string
  private entries: RequestLog[] = []

  constructor(options?: { limit?: number; now?: () => number; id?: () => string }) {
    this.limit =
      options?.limit === undefined ? 500 : Math.max(0, Math.floor(options.limit))
    this.now = options?.now ?? Date.now
    this.id = options?.id ?? randomUUID
  }

  record(entry: Omit<RequestLog, 'id' | 'ts'> & { ts?: string }): RequestLog {
    const record: RequestLog = {
      ...entry,
      id: this.id(),
      ts: entry.ts ?? new Date(this.now()).toISOString()
    }
    if (this.limit > 0) {
      this.entries.unshift(record)
      if (this.entries.length > this.limit) this.entries.pop()
    }
    return { ...record }
  }

  list(limit?: number): RequestLog[] {
    if (limit === undefined) return this.entries.map((entry) => ({ ...entry }))
    const count = Math.max(0, Math.floor(limit))
    return this.entries.slice(0, count).map((entry) => ({ ...entry }))
  }

  clear(): void {
    this.entries = []
  }
}
