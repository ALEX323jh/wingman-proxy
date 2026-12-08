import { useEffect, useMemo, useState } from 'react'
import type { RequestLog } from '../../../shared/types'
import { RequestLogTable } from '../components/RequestLogTable'
import { Button } from '../components/ui'
import './Logs.css'

type StatusFilter = 'all' | '2xx' | '4xx' | '5xx'

export function Logs() {
  const [logs, setLogs] = useState<RequestLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  const [endpoint, setEndpoint] = useState('all')
  const [account, setAccount] = useState('all')
  const [status, setStatus] = useState<StatusFilter>('all')

  const load = async (): Promise<void> => {
    setLoading(true)
    setError(undefined)
    const result = await window.wingman.logs.requests(200)
    setLoading(false)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setLogs(result.data)
  }

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 10_000)
    return () => window.clearInterval(timer)
  }, [])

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
      <div className="section-heading">
        <div>
          <div className="eyebrow">Diagnostics</div>
          <h2>Recent logs</h2>
        </div>
        <Button variant="secondary" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </Button>
      </div>

      {error ? (
        <article className="card logs-error">
          <div>
            <strong>Could not load requests</strong>
            <p className="muted">{error}</p>
          </div>
          <Button variant="secondary" onClick={() => void load()}>Retry</Button>
        </article>
      ) : (
        <>
          <div className="logs-card card">
            <div className="logs-toolbar">
              <label>
                <span>Endpoint</span>
                <select
                  className="text-input"
                  value={endpoint}
                  onChange={(event) => setEndpoint(event.target.value)}
                >
                  <option value="all">All endpoints</option>
                  <option value="/v1/chat/completions">/v1/chat/completions</option>
                  <option value="/v1/messages">/v1/messages</option>
                  <option value="/v1/messages/count_tokens">/v1/messages/count_tokens</option>
                </select>
              </label>
              <label>
                <span>Account</span>
                <select
                  className="text-input"
                  value={account}
                  onChange={(event) => setAccount(event.target.value)}
                >
                  <option value="all">All accounts</option>
                  {accountNames.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Status</span>
                <select
                  className="text-input"
                  value={status}
                  onChange={(event) => setStatus(event.target.value as StatusFilter)}
                >
                  <option value="all">All statuses</option>
                  <option value="2xx">Success 2xx</option>
                  <option value="4xx">Client error 4xx</option>
                  <option value="5xx">Server error 5xx</option>
                </select>
              </label>
              <span className="logs-count muted">429s: {rateLimitedCount} · {filtered.length} shown</span>
            </div>

            {logs.length === 0 && !loading ? (
              <div className="logs-empty-explain">
                <strong>No requests yet</strong>
                <p className="muted">Send a request through an OpenAI or Anthropic endpoint to see it here.</p>
              </div>
            ) : (
              <RequestLogTable logs={filtered} />
            )}
          </div>
        </>
      )}
    </div>
  )
}
