import type { Page } from '../App'
import { Icon, type IconName } from './ui'

const navigation: Array<{ page: Page; label: string; icon: IconName }> = [
  { page: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { page: 'accounts', label: 'Accounts', icon: 'accounts' },
  { page: 'models', label: 'Models', icon: 'models' },
  { page: 'usage', label: 'Usage', icon: 'usage' },
  { page: 'status', label: 'Status', icon: 'usage' },
  { page: 'logs', label: 'Logs', icon: 'logs' },
  { page: 'settings', label: 'Settings', icon: 'settings' }
]

export function Sidebar({
  page,
  onNavigate
}: {
  page: Page
  onNavigate: (page: Page) => void
}) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand__mark" aria-hidden="true">W</div>
        <span className="brand__name">Wingman</span>
      </div>
      <nav className="sidebar__nav" aria-label="Primary navigation">
        {navigation.map((item) => (
          <button
            key={item.page}
            type="button"
            className={`nav-item${page === item.page ? ' nav-item--active' : ''}`}
            aria-current={page === item.page ? 'page' : undefined}
            onClick={() => onNavigate(item.page)}
          >
            <Icon name={item.icon} />
            <span className="nav-item__label">{item.label}</span>
          </button>
        ))}
      </nav>
      <div className="sidebar__footer">
        <span className="sidebar__version">v0.1.0</span>
      </div>
    </aside>
  )
}
