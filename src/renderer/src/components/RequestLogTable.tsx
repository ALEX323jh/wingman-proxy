import type { RequestLog } from '../../../shared/types'
import { Badge } from './ui'
import './RequestLogTable.css'

function formatLocalTime(ts: string): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
}

function statusTone(status: number): 'success' | 'warn' | 'danger' {
  if (status >= 200 && status < 300) return 'success'
  if (status >= 400 && status < 500) return 'warn'
  return 'danger'
}

export function RequestLogTable({
  logs,
  compact = false
}: {
  logs: RequestLog[]
  compact?: boolean
}) {
  return (
    <div className={`request-table-wrap${compact ? ' request-table-wrap--compact' : ''}`}>
      <table className="request-table">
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
          {logs.length === 0 ? (
            <tr>
              <td className="request-table-empty" colSpan={6}>No requests yet</td>
            </tr>
          ) : (
            logs.map((entry) => (
              <tr key={entry.id}>
                <td className="mono">{formatLocalTime(entry.ts)}</td>
                <td className="mono request-table-endpoint">{entry.endpoint}</td>
                <td>{entry.model}</td>
                <td>{entry.accountName ?? '—'}</td>
                <td>
                  <Badge tone={statusTone(entry.status)}>
                    {entry.status}
                  </Badge>
                </td>
                <td className="mono">{entry.latencyMs} ms</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}
