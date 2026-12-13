import type { Page } from '../App'
import { useEffect, useState } from 'react'

const navigation: Array<{ page: Exclude<Page, 'settings'>; label: string }> = [
  { page: 'dashboard', label: 'Dashboard' },
  { page: 'accounts', label: 'Accounts' },
  { page: 'models', label: 'Models' },
  { page: 'usage', label: 'Usage' },
  { page: 'logs', label: 'Logs' },
  { page: 'status', label: 'Status' }
]

export function TopBar({
  page,
  onNavigate
}: {
  page: Page
  onNavigate: (page: Page) => void
}) {
  const [gateway, setGateway] = useState<{ running: boolean; port: number }>()
  const [gatewayError, setGatewayError] = useState(false)

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const result = await window.wingman.status.get()
        if (!active) return
        if (result.ok) {
          setGateway(result.data)
          setGatewayError(false)
        } else {
          setGateway(undefined)
          setGatewayError(true)
        }
      } catch {
        if (active) {
          setGateway(undefined)
          setGatewayError(true)
        }
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 5000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [])

  return (
    <header className="topbar">
      <div className="brand" aria-label="Wingman">
        <span className="mark" aria-hidden="true">
          <svg viewBox="0 0 20 20">
            <path d="M2.5 5.2 6.4 15l3.6-6 3.6 6 3.9-9.8M8 5.1h4" />
          </svg>
        </span>
        <span>Wingman</span>
      </div>
      <nav className="mainnav" aria-label="Main navigation">
        {navigation.map((item) => (
          <button
            key={item.page}
            type="button"
            className={`navbtn${page === item.page ? ' active' : ''}`}
            aria-current={page === item.page ? 'page' : undefined}
            onClick={() => onNavigate(item.page)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div className="top-right">
        <div
          className={`gateway${gatewayError ? ' gateway--error' : gateway && !gateway.running ? ' gateway--stopped' : gateway?.running ? ' gateway--healthy' : ''}`}
          role="status"
        >
          {gatewayError ? (
            <>
              <span className="gateway-dot" />
              <span>Gateway error</span>
            </>
          ) : gateway ? (
            <>
              <span className="gateway-dot" />
              <span>{gateway.running ? 'Gateway' : 'Stopped'}</span>
              <span className="port">:{gateway.port}</span>
            </>
          ) : (
            <>
              <span className="gateway-dot" />
              <span>Checking gateway</span>
            </>
          )}
        </div>
        <button
          type="button"
          className={`iconbtn${page === 'settings' ? ' active' : ''}`}
          aria-label="Settings"
          aria-pressed={page === 'settings'}
          title="Settings"
          onClick={() => onNavigate('settings')}
        >
          <svg viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.8 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.8h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.2 9v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </header>
  )
}
