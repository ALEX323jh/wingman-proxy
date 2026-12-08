import { useState } from 'react'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { Dashboard } from './pages/Dashboard'
import { Accounts } from './pages/Accounts'
import { Models } from './pages/Models'
import { Usage } from './pages/Usage'
import { Logs } from './pages/Logs'
import { Settings } from './pages/Settings'
import { Status } from './pages/Status'

export type Page = 'dashboard' | 'accounts' | 'models' | 'usage' | 'logs' | 'status' | 'settings'

export default function App() {
  const [page, setPage] = useState<Page>('dashboard')
  const [addOpen, setAddOpen] = useState(false)

  const onAddAccount = (): void => {
    setPage('accounts')
    setAddOpen(true)
  }

  let content
  if (page === 'accounts') {
    content = (
      <Accounts
        addOpen={addOpen}
        onOpenAdd={() => setAddOpen(true)}
        onCloseAdd={() => setAddOpen(false)}
        onAdded={() => setAddOpen(false)}
      />
    )
  }
  else if (page === 'models') content = <Models />
  else if (page === 'usage') content = <Usage />
  else if (page === 'logs') content = <Logs />
  else if (page === 'status') content = <Status />
  else if (page === 'settings') content = <Settings />
  else content = <Dashboard />

  return (
    <div className="app-shell">
      <Sidebar page={page} onNavigate={setPage} />
      <main className="main-column">
        <TopBar page={page} onAddAccount={onAddAccount} />
        <div className="content">{content}</div>
      </main>
    </div>
  )
}
