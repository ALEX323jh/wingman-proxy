import { useEffect, useState } from 'react'
import type { AccountPublic, AccountStatus, RequestLog } from '../../../shared/types'
import { Badge, Button } from '../components/ui'
import './Usage.css'

function isToday(ts: string): boolean {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return false
  const now = new Date()
  return date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
}

const statusLabels: Record<AccountStatus, string> = {
  healthy: 'Healthy',
  cooldown: 'Cooldown',
  exhausted: 'Exhausted',
  disabled: 'Disabled',
  error: 'Error',
  unknown: 'Unknown',
  unsupported: 'Unsupported'
}

export function Usage() {
  const [accounts, setAccounts] = useState<AccountPublic[]>([])
  const [logs, setLogs] = useState<RequestLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  const [hasLoaded, setHasLoaded] = useState(false)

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
      setHasLoaded(true)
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
  const initialLoading = loading && !hasLoaded

  return (
    <div className="page-stack usage-page">
      <header className="section-heading usage-heading">
        <h1>Usage</h1>
        <Button variant="secondary" className="usage-refresh" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </Button>
      </header>

      {error && (
        <article className="usage-error" role="alert">
          <div>
            <strong>Could not load usage data</strong>
            <p>{error}</p>
          </div>
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>Retry</Button>
        </article>
      )}

      {!(error && !hasLoaded) && <section className="usage-summary" aria-label="Usage summary">
        {initialLoading ? (
          <>
            <article className="card usage-budget-card usage-skeleton-card" aria-label="Loading monthly budget" aria-busy="true">
              <span className="usage-skeleton usage-skeleton--label" />
              <span className="usage-skeleton usage-skeleton--value" />
              <span className="usage-skeleton usage-skeleton--bar" />
              <span className="usage-skeleton usage-skeleton--caption" />
            </article>
            <article className="card today-card usage-skeleton-card" aria-label="Loading today summary" aria-busy="true">
              <span className="usage-skeleton usage-skeleton--label" />
              <div className="usage-today-metrics">
                <span className="usage-skeleton usage-skeleton--metric" />
                <span className="usage-skeleton usage-skeleton--metric" />
              </div>
            </article>
          </>
        ) : (
          <>
            <article className="card usage-budget-card">
              <h2 className="usage-card-kicker">Monthly budget</h2>
              <div className="usage-budget-eyebrow">Average remaining quota across healthy accounts</div>
              <div className="usage-budget-value">
                {averageQuota === undefined ? 'Unknown' : `${averageQuota.toFixed(1)}% remaining`}
              </div>
              {averageQuota !== undefined && (
                <div
                  className="usage-progress"
                  role="progressbar"
                  aria-label="Average remaining quota"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(Math.max(0, Math.min(100, averageQuota)))}
                >
                  <div className="usage-progress__fill" style={{ width: `${Math.max(0, Math.min(100, averageQuota))}%` }} />
                </div>
              )}
              <p className="usage-caption">
                {quotaAccounts.length > 0
                  ? `${quotaAccounts.length} of ${accounts.length} accounts with live quota data`
                  : 'No accounts with live quota data'}
              </p>
            </article>

            <article className="card today-card">
              <h2 className="usage-card-kicker">Today</h2>
              <dl className="usage-today-metrics">
                <div>
                  <dt>Requests</dt>
                  <dd>{today.length}</dd>
                </div>
                <div>
                  <dt>429 count</dt>
                  <dd>{today429}</dd>
                </div>
              </dl>
            </article>
          </>
        )}
      </section>}

      {!(error && !hasLoaded) && <section className="card usage-quota-card" aria-labelledby="usage-quota-heading">
        <div className="usage-quota-heading">
          <h2 id="usage-quota-heading">Remaining quota</h2>
          <span className="usage-account-count">{accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}</span>
        </div>

        {initialLoading ? (
          <div className="usage-quota-scroll" aria-label="Loading remaining quotas" aria-busy="true">
            <div className="usage-quota-skeleton-list">
              {[0, 1, 2].map((item) => (
                <div className="usage-quota-row usage-quota-row--skeleton" key={item}>
                  <span className="usage-skeleton usage-skeleton--name" />
                  <span className="usage-skeleton usage-skeleton--badge" />
                  <span className="usage-skeleton usage-skeleton--bar" />
                  <span className="usage-skeleton usage-skeleton--percent" />
                </div>
              ))}
            </div>
          </div>
        ) : sortedAccounts.length === 0 ? (
          <div className="usage-empty">
            <strong>No account information available</strong>
            <p>Quota data will appear when account information is available.</p>
          </div>
        ) : (
          <div className="usage-quota-scroll" tabIndex={0} aria-label="Remaining quota accounts">
            <div className="usage-quota-list">
              {sortedAccounts.map((account) => {
                const hasQuota = typeof account.quotaPercent === 'number' && Number.isFinite(account.quotaPercent)
                const percent = hasQuota ? Math.max(0, Math.min(100, account.quotaPercent ?? 0)) : undefined
                const statusTone = account.status === 'healthy'
                  ? 'healthy'
                  : account.status === 'cooldown'
                    ? 'cooldown'
                    : account.status === 'exhausted'
                      ? 'exhausted'
                      : account.status === 'disabled'
                        ? 'disabled'
                        : account.status === 'error'
                          ? 'error'
                          : account.status === 'unsupported'
                            ? 'unsupported'
                            : 'unknown'

                return (
                  <div className="usage-quota-row" key={account.id}>
                    <div className="usage-account-name">
                      <div className="usage-account-name-heading">
                        <strong>{account.name}</strong>
                        {account.tokenKind === 'oauth' && <Badge tone="success">OAuth</Badge>}
                        {account.tokenKind === 'pat' && <Badge tone="danger">PAT</Badge>}
                        {account.tokenKind === 'unknown' && <Badge tone="muted">Unknown</Badge>}
                      </div>
                      {account.login && <span>{account.login}</span>}
                    </div>

                    <div className="usage-token-status">
                      <span className={`usage-status usage-status--${statusTone}`}>
                        <span className="usage-status-dot" aria-hidden="true" />
                        {statusLabels[account.status]}
                      </span>
                    </div>

                    <div className="usage-row-progress">
                      {percent !== undefined ? (
                        <div
                          className="usage-progress usage-progress--small"
                          role="progressbar"
                          aria-label={`${account.name} remaining quota`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(percent)}
                        >
                          <div className="usage-progress__fill" style={{ width: `${percent}%` }} />
                        </div>
                      ) : null}
                    </div>

                    <div className="usage-row-percent mono">
                      {percent !== undefined ? `${percent.toFixed(1)}%` : 'Unknown'}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </section>}
    </div>
  )
}
