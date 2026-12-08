import type { Page } from '../App'
import { useEffect, useState } from 'react'
import { Badge, Button, Icon } from './ui'

const titles: Record<Page, string> = {
  dashboard: 'Dashboard',
  accounts: 'Accounts',
  models: 'Models',
  usage: 'Usage',
  logs: 'Logs',
  status: 'Status',
  settings: 'Settings'
}

export function TopBar({
  page,
  onAddAccount
}: {
  page: Page
  onAddAccount: () => void
}) {
  const [gateway, setGateway] = useState<{ running: boolean; port: number }>()

  useEffect(() => {
    let active = true
    const load = async () => {
      const result = await window.wingman.status.get()
      if (active && result.ok) setGateway(result.data)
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
      <div className="topbar__left">
        <h1>{titles[page]}</h1>
        <Badge tone={gateway?.running ? 'success' : 'danger'}>
          <span className="health-dot" />
          {gateway
            ? gateway.running ? `Gateway :${gateway.port}` : 'Gateway stopped'
            : 'Checking gateway'}
        </Badge>
      </div>
      <div className="topbar__actions">
        <Button variant="primary" onClick={onAddAccount}>
          <Icon name="plus" size={16} />
          Add account
        </Button>
      </div>
    </header>
  )
}
