import type { RequestLog } from '../../../shared/types'
import { Badge } from './ui'
import './RequestLogTable.css'

function formatLocalTime(ts: string): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return '\u2014'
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
  compact = false,
  variant = 'default'
}: {
  logs: RequestLog[]
  compact?: boolean
  variant?: 'default' | 'logs'
}) {
  return (
    <div
      className={`request-table-wrap${compact ? ' request-table-wrap--compact' : ''}${variant === 'logs' ? ' request-table-wrap--logs' : ''}`}
      role="region"
      aria-label="Recent requests"
      tabIndex={0}
    >
      <table className={`table request-table${variant === 'logs' ? ' request-table--logs' : ''}`}>
        <colgroup>
          {variant === 'logs' ? (
            <>
              <col style={{ width: '14%' }} />
              <col style={{ width: '20%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '19%' }} />
              <col style={{ width: '11%' }} />
            </>
          ) : (
            <>
              <col style={{ width: '13%' }} />
              <col style={{ width: '20%' }} />
              <col style={{ width: '20%' }} />
              <col style={{ width: '20%' }} />
              <col style={{ width: '14%' }} />
              <col style={{ width: '13%' }} />
            </>
          )}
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
          {logs.length === 0 ? (
            <tr>
              <td className="request-table-empty" colSpan={6}>
                {variant === 'logs'
                  ? 'No matching requests.'
                  : 'No requests yet - requests will appear after API traffic.'}
              </td>
            </tr>
          ) : (
            logs.map((entry) => (
              <tr key={entry.id}>
                <td className="mono">{formatLocalTime(entry.ts)}</td>
                <td className="mono request-table-endpoint">{entry.endpoint}</td>
                <td>{entry.model}</td>
                <td>{entry.accountName ?? '\u2014'}</td>
                <td>
                  <Badge tone={statusTone(entry.status)}>
                    {entry.status >= 200 && entry.status < 300 ? `${entry.status} OK` : String(entry.status)}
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
