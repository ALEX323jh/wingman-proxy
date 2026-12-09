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
          <svg viewBox="0 0 20 20">
            <circle cx="10" cy="10" r="3" />
            <path d="m8.2 2.8.6-1h2.4l.6 1 1.1.7 1.1-.1 1.2 2.1-.6 1v1.3l.6.9-1.2 2.2-1.1-.1-1.1.7-.6 1H8.8l-.6-1-1.1-.7-1.1.1-1.2-2.2.6-.9V6.5l-.6-1L6 3.4l1.1.1z" transform="translate(0 1.8) scale(.92)" />
          </svg>
        </button>
      </div>
    </header>
  )
}
