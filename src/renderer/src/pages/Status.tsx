import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountPublic } from '../../../shared/types'
import { formatPercent } from '../lib/format'
import './Status.css'

interface StatusData {
  running: boolean
  port: number
  accounts: AccountPublic[]
}

type TestResult =
  | { kind: 'success'; quota: string; modelCount: number }
  | { kind: 'error'; message: string }

function relativeTime(value: string | undefined, now: number): string {
  if (!value) return '—'
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return '—'

  const difference = Math.round((timestamp - now) / 1000)
  const absolute = Math.abs(difference)
  let amount: number
  let unit: string

  if (absolute < 60) {
    amount = absolute
    unit = amount === 1 ? 'second' : 'seconds'
  } else if (absolute < 3600) {
    amount = Math.round(absolute / 60)
    unit = amount === 1 ? 'minute' : 'minutes'
  } else if (absolute < 86400) {
    amount = Math.round(absolute / 3600)
    unit = amount === 1 ? 'hour' : 'hours'
  } else {
    amount = Math.round(absolute / 86400)
    unit = amount === 1 ? 'day' : 'days'
  }

  if (absolute < 10 && difference <= 0) return 'just now'
  return difference > 0 ? `in ${amount} ${unit}` : `${amount} ${unit} ago`
}

function cooldownRemaining(value: string | undefined, now: number): string {
  if (!value) return '—'
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return '—'

  const seconds = Math.ceil((timestamp - now) / 1000)
  return seconds > 0 ? `in ${seconds}s` : '—'
}

function tokenLabel(kind: AccountPublic['tokenKind']): string {
  if (kind === 'oauth') return 'OAuth'
  if (kind === 'pat') return 'PAT'
  return 'Unknown'
}

function modelCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'model' : 'models'}`
}

export function Status() {
  const [status, setStatus] = useState<StatusData>()
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [now, setNow] = useState(() => Date.now())
  const [copyFeedback, setCopyFeedback] = useState<string>()
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({})
  const refreshInFlight = useRef(false)

  const refreshStatus = useCallback(async (manual = false) => {
    if (refreshInFlight.current) return
    refreshInFlight.current = true
    if (manual) setRefreshing(true)
    try {
      const result = await window.wingman.status.get()
      if (!result.ok) {
        setLoadError(result.error.message)
        return
      }
      setStatus(result.data)
      setLoadError(undefined)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load gateway status.')
    } finally {
      setLoading(false)
      if (manual) setRefreshing(false)
      refreshInFlight.current = false
    }
  }, [])

  useEffect(() => {
    void refreshStatus()
    const pollTimer = window.setInterval(() => void refreshStatus(), 5000)
    const clockTimer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => {
      window.clearInterval(pollTimer)
      window.clearInterval(clockTimer)
    }
  }, [refreshStatus])

  async function copyBaseUrl() {
    if (!status) return
    try {
      await navigator.clipboard.writeText(`http://127.0.0.1:${status.port}`)
      setCopyFeedback('Base URL copied.')
    } catch {
      setCopyFeedback('Could not copy the base URL. Check clipboard permissions.')
    }
  }

  async function testAccount(id: string) {
    if (testing[id]) return
    setTesting((current) => ({ ...current, [id]: true }))
    setTestResults((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    try {
      const result = await window.wingman.accounts.test(id)
      if (!result.ok) {
        setTestResults((current) => ({
          ...current,
          [id]: { kind: 'error', message: result.error.message }
        }))
        return
      }
      setTestResults((current) => ({
        ...current,
        [id]: {
          kind: 'success',
          quota: formatPercent(result.data.quota.chatRemainingPercent),
          modelCount: result.data.models.length
        }
      }))
    } catch (error) {
      setTestResults((current) => ({
        ...current,
        [id]: {
          kind: 'error',
          message: error instanceof Error ? error.message : 'Could not test this account.'
        }
      }))
    } finally {
      setTesting((current) => ({ ...current, [id]: false }))
    }
  }

  const accounts = status?.accounts ?? []
  const enabledAccounts = accounts.filter((account) => account.enabled)
  const healthyCount = accounts.filter((account) => account.status === 'healthy').length
  const cooldownCount = accounts.filter((account) => account.status === 'cooldown').length

  return (
    <div className="page-stack status-page">
      <div className="section-heading status-heading">
        <div>
          <h2>Status</h2>
          <p className="status-subtitle">Gateway availability and account health.</p>
        </div>
        <button
          className="button button--secondary status-refresh"
          type="button"
          onClick={() => void refreshStatus(true)}
          disabled={refreshing}
        >
          {refreshing && <span className="status-spinner" aria-hidden="true" />}
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {loadError && (
        <div className="notice notice--error status-load-error" role="alert">
          <span>{loadError}</span>
          {!status && (
            <button type="button" onClick={() => void refreshStatus(true)}>
              Try again
            </button>
          )}
        </div>
      )}

      {loading && !status ? (
        <article className="card status-gateway-card" aria-live="polite">
          <p className="muted">Loading gateway status…</p>
        </article>
      ) : status ? (
        <>
          <article className="card status-gateway-card">
            <div className="status-gateway-details">
              <div className="status-gateway-title">
                <h3>Gateway</h3>
                <span className={`status-pill status-pill--${status.running ? 'success' : 'danger'}`}>
                  {status.running ? 'Running' : 'Stopped'}
                </span>
              </div>
              <p className="status-port">Port <strong>{status.port}</strong></p>
              <div className="status-url-row">
                <code className="status-url">http://127.0.0.1:{status.port}</code>
                <button className="button button--secondary" type="button" onClick={() => void copyBaseUrl()}>
                  Copy
                </button>
              </div>
              <p className="status-local-hint">Local only</p>
              {copyFeedback && <span className="status-copy-feedback" role="status">{copyFeedback}</span>}
            </div>

            <dl className="status-counts">
              <div>
                <dt>Healthy</dt>
                <dd>{healthyCount}</dd>
              </div>
              <div>
                <dt>Cooldown</dt>
                <dd>{cooldownCount}</dd>
              </div>
              <div>
                <dt>Enabled</dt>
                <dd>{enabledAccounts.length}</dd>
              </div>
            </dl>
          </article>

          <section className="card status-accounts-card" aria-labelledby="status-accounts-heading">
            <header className="status-accounts-header">
              <div>
                <h3 id="status-accounts-heading">Accounts</h3>
                <p className="status-subtitle">{accounts.length} configured</p>
              </div>
            </header>

            {accounts.length === 0 ? (
              <div className="status-empty">
                <strong>No accounts configured</strong>
                <p>Add a Copilot account to see its health and test the connection.</p>
              </div>
            ) : (
              <div className="status-table-scroll" role="region" aria-label="Account health table" tabIndex={0}>
                <table className="status-table">
                  <thead>
                    <tr>
                      <th scope="col">Account</th>
                      <th scope="col">Token kind</th>
                      <th scope="col">Status</th>
                      <th scope="col">Cooldown</th>
                      <th scope="col">Last error</th>
                      <th scope="col">Last checked</th>
                      <th scope="col">Quota</th>
                      <th scope="col">Test</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accounts.map((account) => {
                      const result = testResults[account.id]
                      const isTesting = Boolean(testing[account.id])
                      return (
                        <tr key={account.id}>
                          <td>
                            <div className="status-account-name">
                              <strong>{account.name}</strong>
                              {account.login && <span className="muted">{account.login}</span>}
                              {account.tokenKind === 'pat' && (
                                <span className="status-pat-note">Not routable (PAT)</span>
                              )}
                            </div>
                          </td>
                          <td><span className="status-token-badge">{tokenLabel(account.tokenKind)}</span></td>
                          <td>
                            <span className={`status-pill status-pill--${account.status}`}>
                              {account.status}
                            </span>
                          </td>
                          <td>{cooldownRemaining(account.cooldownUntil, now)}</td>
                          <td>
                            {account.lastError ? (
                              <span className="status-last-error" title={account.lastError}>
                                {account.lastError}
                              </span>
                            ) : '—'}
                          </td>
                          <td>
                            {account.lastCheckedAt ? (
                              <time dateTime={account.lastCheckedAt} title={new Date(account.lastCheckedAt).toLocaleString()}>
                                {relativeTime(account.lastCheckedAt, now)}
                              </time>
                            ) : '—'}
                          </td>
                          <td>
                            {isTesting && <span className="status-result-pending">Testing…</span>}
                            {!isTesting && result?.kind === 'success' && (
                              <span className="status-result-success">
                                {result.quota} remaining, {modelCountLabel(result.modelCount)}
                              </span>
                            )}
                            {!isTesting && result?.kind === 'error' && (
                              <span className="status-result-error" role="alert">{result.message}</span>
                            )}
                            {!isTesting && !result && (
                              typeof account.quotaPercent === 'number' && Number.isFinite(account.quotaPercent)
                                ? `${account.quotaPercent.toFixed(0)}% remaining`
                                : '—'
                            )}
                          </td>
                          <td>
                            <button
                              className="button button--secondary status-test-button"
                              type="button"
                              onClick={() => void testAccount(account.id)}
                              disabled={isTesting}
                            >
                              {isTesting && <span className="status-spinner" aria-hidden="true" />}
                              {isTesting ? 'Testing…' : 'Test'}
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : !loading && (
        <article className="card status-gateway-card" role="alert">
          <p>Gateway status is unavailable.</p>
        </article>
      )}
    </div>
  )
}
