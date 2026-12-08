import { useEffect, useState } from 'react'
import type { AccountPublic, RequestLog } from '../../../shared/types'
import { Badge, Button, StatCard } from '../components/ui'
import './Usage.css'

function isToday(ts: string): boolean {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return false
  const now = new Date()
  return date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
}

function statusTone(status: AccountPublic['status']): 'success' | 'warn' | 'danger' | 'muted' {
  if (status === 'healthy') return 'success'
  if (status === 'cooldown') return 'warn'
  if (status === 'exhausted' || status === 'error') return 'danger'
  if (status === 'unsupported') return 'muted'
  return 'muted'
}

export function Usage() {
  const [accounts, setAccounts] = useState<AccountPublic[]>([])
  const [logs, setLogs] = useState<RequestLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()

  const load = async (): Promise<void> => {
    setLoading(true)
    setError(undefined)
    try {
      const [accountResult, logResult] = await Promise.all([
        window.wingman.accounts.list(),
        window.wingman.logs.requests(500)
      ])
      if (!accountResult.ok) throw new Error(accountResult.error.message)
      if (!logResult.ok) throw new Error(logResult.error.message)
      setAccounts(accountResult.data)
      setLogs(logResult.data)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load usage data')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const quotaAccounts = accounts.filter((account) =>
    typeof account.quotaPercent === 'number' && Number.isFinite(account.quotaPercent))
  const averageQuota = quotaAccounts.length > 0
    ? quotaAccounts.reduce((sum, account) => sum + (account.quotaPercent ?? 0), 0) / quotaAccounts.length
    : undefined
  const today = logs.filter((entry) => isToday(entry.ts))
  const today429 = today.filter((entry) => entry.status === 429).length
  const sortedAccounts = [...accounts].sort((left, right) => left.priority - right.priority)

  return (
    <div className="page-stack usage-page">
      <div className="section-heading">
        <div>
          <div className="eyebrow">Analytics</div>
          <h2>Usage</h2>
        </div>
        <Button variant="secondary" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </Button>
      </div>

      {error ? (
        <article className="card usage-error">
          <div>
            <strong>Could not load usage</strong>
            <p className="muted">{error}</p>
          </div>
          <Button variant="secondary" onClick={() => void load()}>Retry</Button>
        </article>
      ) : (
        <>
          <section className="usage-summary" aria-label="Usage summary">
            <article className="card usage-budget-card">
              <div className="usage-card-heading">
                <div>
                  <div className="eyebrow">Monthly budget</div>
                  <h2>{averageQuota === undefined ? 'Checking...' : `${averageQuota.toFixed(0)}% remaining`}</h2>
                </div>
              </div>
              <div className="progress" aria-label="Average remaining quota">
                <div className="progress__fill" style={{ width: `${averageQuota ?? 0}%` }} />
              </div>
              <p className="muted usage-caption">
                {quotaAccounts.length > 0
                  ? `Average across ${quotaAccounts.length} accounts with live quota data`
                  : 'Checking...'}
              </p>
            </article>

            <article className="card today-card">
              <div className="usage-card-heading">
                <div>
                  <div className="eyebrow">Today</div>
                  <h2>{today.length} requests</h2>
                </div>
              </div>
              <StatCard label="429 responses" value={String(today429)} detail="Today" />
            </article>
          </section>

          <article className="card account-usage-card">
            <div className="usage-card-heading">
              <div>
                <div className="eyebrow">Accounts</div>
                <h2>Remaining quota</h2>
              </div>
            </div>
            {loading ? (
              <p className="muted usage-empty">Loading accounts...</p>
            ) : sortedAccounts.length === 0 ? (
              <p className="muted usage-empty">No accounts yet</p>
            ) : (
              <div className="account-usage-list">
                {sortedAccounts.map((account) => {
                  const hasQuota = typeof account.quotaPercent === 'number' && Number.isFinite(account.quotaPercent)
                  const percent = hasQuota ? Math.max(0, Math.min(100, account.quotaPercent ?? 0)) : 0
                  return (
                    <div className="account-usage-row" key={account.id}>
                      <div className="account-usage-name">
                        <strong>{account.name}</strong>
                        {account.login && <span className="muted">{account.login}</span>}
                        <div className="account-usage-badges">
                          {account.tokenKind === 'oauth' && <Badge tone="success">OAuth</Badge>}
                          {account.tokenKind === 'pat' && <Badge tone="danger">PAT</Badge>}
                          {account.tokenKind === 'unknown' && <Badge tone="warn">Unknown</Badge>}
                          <Badge tone={statusTone(account.status)}>{account.status}</Badge>
                        </div>
                      </div>
                      <div className="account-usage-progress">
                        <div className="account-usage-value mono">
                          {hasQuota ? `${percent.toFixed(0)}% remaining` : '—'}
                        </div>
                        {hasQuota && (
                          <div className="progress progress--small">
                            <div className="progress__fill" style={{ width: `${percent}%` }} />
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </article>
        </>
      )}
    </div>
  )
}
