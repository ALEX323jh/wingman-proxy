import { useCallback, useEffect, useMemo, useState } from 'react'
import type { RequestLog } from '../../../shared/types'
import { RequestLogTable } from '../components/RequestLogTable'
import { Button } from '../components/ui'
import './Logs.css'

type StatusFilter = 'all' | '2xx' | '4xx' | '5xx'

export function Logs() {
  const [logs, setLogs] = useState<RequestLog[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [endpoint, setEndpoint] = useState('all')
  const [account, setAccount] = useState('all')
  const [status, setStatus] = useState<StatusFilter>('all')

  const load = useCallback(async (manual = false): Promise<void> => {
    if (manual) setRefreshing(true)
    setError(undefined)
    try {
      const result = await window.wingman.logs.requests(200)
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setLogs(result.data)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load requests.')
    } finally {
      setLoading(false)
      if (manual) setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(false), 10_000)
    return () => window.clearInterval(timer)
  }, [load])

  const accountNames = useMemo(
    () =>
      Array.from(
        new Set(
          logs
            .map((entry) => entry.accountName)
            .filter((name): name is string => Boolean(name))
        )
      ).sort((left, right) => left.localeCompare(right)),
    [logs]
  )

  const filtered = useMemo(
    () =>
      logs.filter((entry) => {
        if (endpoint !== 'all' && entry.endpoint !== endpoint) return false
        if (account !== 'all' && entry.accountName !== account) return false
        if (status === '2xx' && !(entry.status >= 200 && entry.status < 300)) return false
        if (status === '4xx' && !(entry.status >= 400 && entry.status < 500)) return false
        if (status === '5xx' && !(entry.status >= 500 && entry.status < 600)) return false
        return true
      }),
    [logs, endpoint, account, status]
  )
  const rateLimitedCount = logs.filter((entry) => entry.status === 429).length

  return (
    <div className="page-stack logs-page">
      <header className="section-heading logs-heading">
        <h1>Recent logs</h1>
        <Button variant="secondary" onClick={() => void load(true)} disabled={refreshing}>
          {refreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
      </header>

      <div className="logs-card card">
        <div className="logs-toolbar">
          <label>
            <select
              className="text-input"
              value={endpoint}
              onChange={(event) => setEndpoint(event.target.value)}
              aria-label="Endpoint"
            >
              <option value="all">{'Endpoint \u2014 All'}</option>
              <option value="/v1/responses">/v1/responses</option>
              <option value="/v1/chat/completions">/v1/chat/completions</option>
              <option value="/v1/messages">/v1/messages</option>
              <option value="/v1/messages/count_tokens">/v1/messages/count_tokens</option>
            </select>
          </label>
          <label>
            <select
              className="text-input"
              value={account}
              onChange={(event) => setAccount(event.target.value)}
              aria-label="Account"
            >
              <option value="all">{'Account \u2014 All'}</option>
              {accountNames.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            <select
              className="text-input"
              value={status}
              onChange={(event) => setStatus(event.target.value as StatusFilter)}
              aria-label="Status"
            >
              <option value="all">{'Status \u2014 All'}</option>
              <option value="2xx">2xx</option>
              <option value="4xx">4xx</option>
              <option value="5xx">5xx</option>
            </select>
          </label>
          <div className="logs-summary">
            <span>Total 429s <strong>{rateLimitedCount}</strong></span>
            <span>Filtered rows <strong>{filtered.length}</strong></span>
            <span className="logs-live"><span className="logs-live-dot" aria-hidden="true" />Auto-refresh on</span>
          </div>
        </div>

        {error && (
          <article className="logs-error" role="alert">
            <div>
              <strong>Could not load recent logs</strong>
              <p className="muted">{error}</p>
            </div>
            <Button variant="secondary" onClick={() => void load(true)} disabled={refreshing}>
              Retry
            </Button>
          </article>
        )}

        {loading && logs.length === 0 ? (
          <div className="logs-loading" role="status" aria-label="Loading recent logs">
            <table className="table request-table logs-loading-table">
              <colgroup>
                <col style={{ width: '14%' }} />
                <col style={{ width: '20%' }} />
                <col style={{ width: '18%' }} />
                <col style={{ width: '18%' }} />
                <col style={{ width: '19%' }} />
                <col style={{ width: '11%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Endpoint</th>
                  <th>Model</th>
                  <th>Account</th>
                  <th>Status</th>
                  <th>Latency</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: 5 }).map((_, index) => (
                  <tr key={index}>
                    {Array.from({ length: 6 }).map((__, column) => (
                      <td key={column}><span className="logs-skeleton" /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : logs.length === 0 && !error ? (
          <div className="logs-empty-explain">
            <strong>No requests yet</strong>
            <p className="muted">Requests will appear here after API traffic.</p>
          </div>
        ) : logs.length === 0 ? null : (
          <RequestLogTable logs={filtered} variant="logs" />
        )}
      </div>
    </div>
  )
}
