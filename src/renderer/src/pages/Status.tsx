import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountPublic, AccountStatus } from '../../../shared/types'
import { Badge, Button } from '../components/ui'
import { formatPercent } from '../lib/format'
import './Status.css'

interface StatusData {
  running: boolean
  port: number
  accounts: AccountPublic[]
}

type TestResult =
  | { kind: 'success'; quota?: string; modelCount: number }
  | { kind: 'error'; message: string }

const statusLabels: Record<AccountStatus, string> = {
  healthy: 'Healthy',
  cooldown: 'Cooldown',
  exhausted: 'Exhausted',
  disabled: 'Disabled',
  error: 'Error',
  unknown: 'Unknown',
  unsupported: 'Unsupported'
}

const statusTones: Record<AccountStatus, 'success' | 'warn' | 'danger' | 'muted'> = {
  healthy: 'success',
  cooldown: 'warn',
  exhausted: 'danger',
  disabled: 'muted',
  error: 'danger',
  unknown: 'muted',
  unsupported: 'danger'
}

function relativeTime(value: string | undefined, now: number): string {
  if (!value) return '\u2014'
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return '\u2014'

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
  if (!value) return '\u2014'
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return '\u2014'

  const seconds = Math.ceil((timestamp - now) / 1000)
  return seconds > 0 ? `in ${seconds}s` : '\u2014'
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
      const quota = typeof result.data.quota.chatRemainingPercent === 'number'
        ? formatPercent(result.data.quota.chatRemainingPercent)
        : undefined
      setTestResults((current) => ({
        ...current,
        [id]: {
          kind: 'success',
          quota,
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
  const baseUrl = status ? `http://127.0.0.1:${status.port}` : ''

  return (
    <div className="page-stack status-page">
      <header className="section-heading status-heading">
        <div>
          <h1>Status</h1>
          <p className="status-subtitle">Gateway availability and account health</p>
        </div>
        <div className="status-heading-actions">
          <Button
            variant="secondary"
            className="status-refresh"
            onClick={() => void refreshStatus(true)}
            disabled={refreshing}
          >
            {refreshing && <span className="status-spinner" aria-hidden="true" />}
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </Button>
          <Button variant="secondary" onClick={() => void copyBaseUrl()} disabled={!status}>
            Copy base URL
          </Button>
        </div>
      </header>

      {loadError && (
        <div className="notice status-load-error" role="alert">
          <strong>Could not load gateway status</strong>
          <span>{loadError}</span>
          <Button variant="secondary" onClick={() => void refreshStatus(true)} disabled={refreshing}>
            Retry
          </Button>
        </div>
      )}

      {loading && !status ? (
        <>
          <div className="status-summary status-loading-summary" aria-live="polite" aria-busy="true">
            <article className="card status-gateway-card status-loading-card">
              <div className="status-gateway-details">
                <div className="status-loading-line status-loading-line--title" />
                <div className="status-loading-line status-loading-line--port" />
                <div className="status-loading-url-row">
                  <div className="status-loading-line status-loading-line--url" />
                  <div className="status-loading-line status-loading-line--button" />
                </div>
                <div className="status-loading-line status-loading-line--hint" />
              </div>
            </article>
            <article className="card status-counts-card status-loading-card">
              <div className="status-loading-counts">
                {[0, 1, 2].map((item) => (
                  <div className="status-loading-count" key={item}>
                    <div className="status-loading-line status-loading-line--count" />
                    <div className="status-loading-line status-loading-line--label" />
                  </div>
                ))}
              </div>
            </article>
          </div>
          <section className="status-accounts-section" aria-label="Loading Accounts health">
            <header className="status-accounts-heading">
              <h2>Accounts health</h2>
              <p>Test results update per row</p>
            </header>
            <article className="card status-accounts-card status-loading-table" aria-label="Loading account health">
              <div className="status-loading-table-header" />
              {[0, 1, 2, 3].map((item) => (
                <div className="status-loading-table-row" key={item}>
                  {[0, 1, 2, 3, 4, 5, 6, 7].map((column) => (
                    <div className="status-loading-line" key={column} />
                  ))}
                </div>
              ))}
            </article>
          </section>
        </>
      ) : status ? (
        <>
          {status.running === false && (
            <div className="notice status-running-warning" role="status">
              <strong>Gateway stopped</strong>
              <span>Account health may be unavailable.</span>
            </div>
          )}

          <div className="status-summary">
          <article className="card status-gateway-card">
            <div className="status-gateway-details">
              <div className="status-gateway-title">
                <strong>Gateway</strong>
                <Badge tone={status.running ? 'success' : 'danger'}>
                  {status.running ? 'Running' : 'Stopped'}
                </Badge>
              </div>
              <p className="status-port">Port <strong>{status.port}</strong></p>
              <div className="status-url-row">
                <input
                  className="status-url"
                  value={baseUrl}
                  readOnly
                  aria-label="Local base URL"
                />
                <Button variant="secondary" onClick={() => void copyBaseUrl()}>
                  Copy
                </Button>
              </div>
              <p className="status-local-hint">{'Local only \u2014 requests stay on this machine'}</p>
              {copyFeedback && <span className="status-copy-feedback" role="status">{copyFeedback}</span>}
            </div>

          </article>

          <article className="card status-counts-card" aria-label="Account counts">
            <dl className="status-counts">
              <div className="status-count">
                <dd>{healthyCount}</dd>
                <dt>Healthy</dt>
              </div>
              <div className="status-count">
                <dd>{cooldownCount}</dd>
                <dt>Cooldown</dt>
              </div>
              <div className="status-count">
                <dd>{enabledAccounts.length}</dd>
                <dt>Enabled</dt>
              </div>
            </dl>
          </article>
          </div>

          <section className="status-accounts-section" aria-labelledby="status-accounts-heading">
            <header className="status-accounts-heading">
              <h2 id="status-accounts-heading">Accounts health</h2>
              <p>Test results update per row</p>
            </header>

            {accounts.length === 0 ? (
              <div className="card status-accounts-card status-empty">
                <strong>No accounts configured</strong>
                <p>Add an account to see account health and test connection status.</p>
              </div>
            ) : (
              <article className="card status-accounts-card">
              <div className="status-table-scroll" role="region" aria-label="Account health table" tabIndex={0}>
                <table className="status-table">
                  <colgroup>
                    <col style={{ width: '15%' }} />
                    <col style={{ width: '9%' }} />
                    <col style={{ width: '11%' }} />
                    <col style={{ width: '12%' }} />
                    <col style={{ width: '20%' }} />
                    <col style={{ width: '12%' }} />
                    <col style={{ width: '13%' }} />
                    <col style={{ width: '8%' }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">Account</th>
                      <th scope="col">Token kind</th>
                      <th scope="col">Status</th>
                      <th scope="col">Cooldown remaining</th>
                      <th scope="col">Last error</th>
                      <th scope="col">Last checked</th>
                      <th scope="col">Quota / test result</th>
                      <th scope="col">Test</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accounts.map((account) => {
                      const result = testResults[account.id]
                      const isTesting = Boolean(testing[account.id])
                      const isPat = account.tokenKind === 'pat'
                      const hasLogin = Boolean(account.login)
                      const hasPatNote = isPat
                      const rowClass = hasLogin || hasPatNote ? ' status-table-row--two-lines' : ''
                      return (
                        <tr key={account.id} className={rowClass}>
                          <td>
                            <div className="status-account-name">
                              <strong>{account.name}</strong>
                              {account.login && <span>{account.login}</span>}
                              {isPat && <span className="status-pat-note">Not routable (PAT)</span>}
                            </div>
                          </td>
                          <td>
                            <Badge tone={account.tokenKind === 'oauth' ? 'success' : account.tokenKind === 'pat' ? 'danger' : 'muted'}>
                              {tokenLabel(account.tokenKind)}
                            </Badge>
                          </td>
                          <td>
                            <Badge tone={statusTones[account.status]}>
                              {statusLabels[account.status]}
                            </Badge>
                          </td>
                          <td className="status-mono">{cooldownRemaining(account.cooldownUntil, now)}</td>
                          <td>
                            {account.lastError ? (
                              <span className="status-last-error" title={account.lastError}>
                                {account.lastError}
                              </span>
                            ) : '\u2014'}
                          </td>
                          <td>
                            {account.lastCheckedAt ? (
                              <time dateTime={account.lastCheckedAt} title={new Date(account.lastCheckedAt).toLocaleString()}>
                                {relativeTime(account.lastCheckedAt, now)}
                              </time>
                            ) : '\u2014'}
                          </td>
                          <td>
                            {isPat && <span className="status-pat-result" title="Test unavailable for PAT accounts">Test unavailable</span>}
                            {!isPat && isTesting && (
                              <span className="status-result-pending">
                                <span className="status-spinner" aria-hidden="true" />
                                Testing...
                              </span>
                            )}
                            {!isPat && !isTesting && result?.kind === 'success' && (
                                              <span
                                                className="status-result-success"
                                                title={`${result.quota ? `${result.quota} remaining, ` : ''}${modelCountLabel(result.modelCount)}`}
                                              >
                                                Test passed
                              </span>
                            )}
                            {!isPat && !isTesting && result?.kind === 'error' && (
                                              <span className="status-result-error" role="alert" title={result.message}>
                                                Test failed
                                              </span>
                            )}
                            {!isPat && !isTesting && !result && (
                              typeof account.quotaPercent === 'number' && Number.isFinite(account.quotaPercent)
                                ? `${account.quotaPercent.toFixed(0)}% remaining`
                                : '\u2014'
                            )}
                          </td>
                          <td>
                            <Button
                              variant="secondary"
                              className="status-test-button"
                              onClick={() => void testAccount(account.id)}
                              disabled={isTesting || isPat}
                            >
                              {isTesting ? 'Testing...' : 'Test'}
                            </Button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              </article>
            )}
          </section>
        </>
      ) : !loading && (
        <article className="card status-gateway-card status-loading" role="alert">
          <p>Gateway status is unavailable.</p>
        </article>
      )}
    </div>
  )
}
