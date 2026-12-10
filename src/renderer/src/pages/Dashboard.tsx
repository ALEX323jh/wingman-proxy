import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AccountPublic, RequestLog, SettingsPublic } from '../../../shared/types'
import { RequestLogTable } from '../components/RequestLogTable'
import { Badge, StatCard } from '../components/ui'
import './Dashboard.css'

interface DashboardData {
  accounts: AccountPublic[]
  settings: SettingsPublic
  requests: RequestLog[]
}

function isToday(value: string, today: Date): boolean {
  const date = new Date(value)
  return !Number.isNaN(date.getTime()) &&
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
}

export function Dashboard() {
  const [data, setData] = useState<DashboardData>()
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string>()
  const [strategyError, setStrategyError] = useState<string>()
  const [strategySaving, setStrategySaving] = useState(false)
  const [pendingStrategy, setPendingStrategy] = useState<SettingsPublic['router']['strategy']>()
  const [restartRequired, setRestartRequired] = useState(false)
  const refreshInFlight = useRef(false)
  const strategySaveInFlight = useRef(false)
  const settingsWriteVersion = useRef(0)

  const refresh = useCallback(async (manual = false) => {
    if (refreshInFlight.current || strategySaveInFlight.current) return
    refreshInFlight.current = true
    const settingsVersionAtStart = settingsWriteVersion.current
    if (manual) setRefreshing(true)
    try {
      const [accountResult, settingsResult, requestResult] = await Promise.all([
        window.wingman.accounts.list(),
        window.wingman.settings.get(),
        window.wingman.logs.requests(200)
      ])
      if (!accountResult.ok) throw new Error(accountResult.error.message)
      if (!settingsResult.ok) throw new Error(settingsResult.error.message)
      if (!requestResult.ok) throw new Error(requestResult.error.message)
      setData((current) => ({
        accounts: accountResult.data,
        settings: settingsVersionAtStart === settingsWriteVersion.current
          ? settingsResult.data
          : current?.settings ?? settingsResult.data,
        requests: requestResult.data
      }))
      setError(undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load dashboard data.')
    } finally {
      setLoading(false)
      if (manual) setRefreshing(false)
      refreshInFlight.current = false
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => window.clearInterval(timer)
  }, [refresh])

  async function changeStrategy(strategy: SettingsPublic['router']['strategy']) {
    if (!data || strategySaving || strategy === data.settings.router.strategy) return
    setPendingStrategy(strategy)
    const nextSettings = {
      ...data.settings,
      router: { ...data.settings.router, strategy }
    }
    setStrategySaving(true)
    strategySaveInFlight.current = true
    settingsWriteVersion.current += 1
    setStrategyError(undefined)
    try {
      const result = await window.wingman.settings.set(nextSettings)
      if (!result.ok) {
        setPendingStrategy(undefined)
        setStrategyError(result.error.message)
        return
      }
      setPendingStrategy(undefined)
      setData((current) => current
        ? { ...current, settings: result.data.settings }
        : current)
      setRestartRequired(true)
    } catch (caught) {
      setPendingStrategy(undefined)
      setStrategyError(caught instanceof Error ? caught.message : 'Could not update the routing strategy.')
    } finally {
      setStrategySaving(false)
      strategySaveInFlight.current = false
    }
  }

  const today = useMemo(() => new Date(), [data?.requests])
  const todayRequests = data?.requests.filter((request) => isToday(request.ts, today)) ?? []
  const accounts = data?.accounts ?? []
  const healthyQuotaAccounts = accounts.filter((account) =>
    account.status === 'healthy' &&
    typeof account.quotaPercent === 'number' &&
    Number.isFinite(account.quotaPercent))
  const averageQuota = healthyQuotaAccounts.length > 0
    ? healthyQuotaAccounts.reduce((total, account) => total + (account.quotaPercent ?? 0), 0) / healthyQuotaAccounts.length
    : undefined
  const activeCooldowns = accounts.filter((account) => {
    if (account.status === 'cooldown') return true
    if (!account.cooldownUntil) return false
    const until = Date.parse(account.cooldownUntil)
    return Number.isFinite(until) && until > Date.now()
  }).length
  const recentRequests = useMemo(
    () => [...(data?.requests ?? [])]
      .sort((left, right) => Date.parse(right.ts) - Date.parse(left.ts))
      .slice(0, 5),
    [data?.requests]
  )

  return (
    <div className="page-stack dashboard-page">
      <div className="section-heading dashboard-heading">
        <h1>Dashboard</h1>
        <button
          className="button button--secondary dashboard-refresh"
          type="button"
          onClick={() => void refresh(true)}
          disabled={refreshing || strategySaving}
        >
          {refreshing ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="notice notice--error dashboard-error" role="alert">
          <div>
            <strong>Could not load dashboard data</strong>
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => void refresh(true)}>Retry</button>
        </div>
      )}

      {loading && !data ? (
        <div className="dashboard-loading" role="status" aria-label="Loading dashboard">
          <article className="card dashboard-budget-card dashboard-skeleton-card">
            <div className="skeleton dashboard-skeleton-title" />
            <div className="skeleton dashboard-skeleton-caption" />
            <div className="skeleton dashboard-skeleton-value" />
            <div className="skeleton dashboard-skeleton-progress" />
          </article>
          <div className="dashboard-summary dashboard-skeleton-summary">
            <article className="stat-card dashboard-skeleton-card">
              <div className="skeleton dashboard-skeleton-title" />
              <div className="skeleton dashboard-skeleton-value" />
            </article>
            <article className="stat-card dashboard-skeleton-card">
              <div className="skeleton dashboard-skeleton-title" />
              <div className="skeleton dashboard-skeleton-value" />
            </article>
          </div>
          <article className="card dashboard-routing-card dashboard-skeleton-card">
            <div className="skeleton dashboard-skeleton-title" />
            <div className="skeleton dashboard-skeleton-select" />
          </article>
          <article className="card dashboard-table-skeleton dashboard-skeleton-card">
            <div className="skeleton dashboard-skeleton-title" />
            <div className="dashboard-skeleton-table">
              {Array.from({ length: 5 }).map((_, index) => (
                <div className="skeleton" key={index} />
              ))}
            </div>
          </article>
        </div>
      ) : !data ? (
        <article className="card dashboard-state-card" role="alert">
          <strong>Dashboard unavailable</strong>
          <p>Refresh to try loading account, settings, and request data again.</p>
        </article>
      ) : (
        <>
          <section className="dashboard-summary" aria-label="Usage summary">
            <article className="card dashboard-budget-card">
              <div className="card__header">
                <div>
                  <h3>Monthly budget</h3>
                  <p className="dashboard-budget-caption">
                    Average across {healthyQuotaAccounts.length}/{accounts.length} healthy accounts with live quota data
                  </p>
                </div>
                {averageQuota !== undefined && (
                  <span className="dashboard-budget-meta">
                    <span className="dashboard-live-dot" aria-hidden="true" />
                    Healthy accounts
                  </span>
                )}
              </div>
              {averageQuota === undefined ? (
                <strong className="dashboard-budget-neutral">No live quota data</strong>
              ) : (
                <div className="dashboard-budget-value">
                  <strong className="dashboard-budget-percent">{averageQuota.toFixed(1)}%</strong>
                  <span>remaining</span>
                </div>
              )}
              <div
                className="progress"
                role="progressbar"
                aria-label="Average remaining monthly quota"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={averageQuota ?? 0}
                aria-valuetext={averageQuota === undefined ? 'No live quota data' : `${averageQuota.toFixed(1)}% remaining`}
              >
                {averageQuota !== undefined && (
                  <div className="progress__fill" style={{ width: `${averageQuota}%` }} />
                )}
              </div>
            </article>
          </section>

          <section className="dashboard-kpi-grid" aria-label="Dashboard statistics">
            <StatCard
              label="Requests today"
              value={String(todayRequests.length)}
              detail="Today"
            />
            <StatCard
              label="Active cooldowns"
              value={String(activeCooldowns)}
              detail="Cooldown or scheduled"
            />
          </section>

          <section className="dashboard-grid" aria-label="Routing settings">
            <article className="card dashboard-routing-card">
              <div className="card__header">
                <div>
                  <h3>Routing strategy</h3>
                </div>
                {restartRequired && <Badge tone="warn">Restart required</Badge>}
              </div>
              <label className="dashboard-strategy-field">
                <span>Strategy</span>
                <select
                  className="select"
                  value={pendingStrategy ?? data.settings.router.strategy}
                  onChange={(event) => void changeStrategy(
                    event.target.value === 'priority' ? 'priority' : 'least-remaining'
                  )}
                  disabled={strategySaving}
                >
                  <option value="least-remaining">Least remaining</option>
                  <option value="priority">Priority</option>
                </select>
              </label>
              {strategySaving && <p className="dashboard-feedback" role="status">Saving strategy...</p>}
              {strategyError && <p className="dashboard-strategy-error" role="alert">{strategyError}</p>}
            </article>
          </section>

          <section className="dashboard-recent" aria-labelledby="dashboard-recent-heading">
            <div className="dashboard-recent-heading">
              <h3 id="dashboard-recent-heading">Recent requests</h3>
              <span className="muted">Last {recentRequests.length}</span>
            </div>
            <RequestLogTable logs={recentRequests} compact />
          </section>
        </>
      )}
    </div>
  )
}
