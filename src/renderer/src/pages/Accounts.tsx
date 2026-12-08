import { useEffect, useState } from 'react'
import type { AccountPublic, AccountStatus } from '../../../shared/types'
import { AddAccountDialog } from '../components/AddAccountDialog'
import { Modal } from '../components/Modal'
import { Badge, Button, Icon } from '../components/ui'
import { formatPercent } from '../lib/format'
import './Accounts.css'

interface Notice {
  kind: 'success' | 'error'
  message: string
}

const statusTones: Record<AccountStatus, 'success' | 'warn' | 'danger' | 'muted'> = {
  healthy: 'success',
  cooldown: 'warn',
  exhausted: 'danger',
  disabled: 'muted',
  error: 'danger',
  unsupported: 'danger',
  unknown: 'muted'
}

export function Accounts({
  addOpen,
  onOpenAdd,
  onCloseAdd,
  onAdded
}: {
  addOpen: boolean
  onOpenAdd: () => void
  onCloseAdd: () => void
  onAdded: (account: AccountPublic) => void
}) {
  const [accounts, setAccounts] = useState<AccountPublic[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | undefined>()
  const [notice, setNotice] = useState<Notice | undefined>()
  const dialogOpen = addOpen
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [importing, setImporting] = useState(false)
  const [quotaRefresh, setQuotaRefresh] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ id: string; x: number; y: number } | undefined>()
  const [renaming, setRenaming] = useState<AccountPublic | undefined>()
  const [renameName, setRenameName] = useState('')
  const [renameError, setRenameError] = useState<string | undefined>()
  const [renameSubmitting, setRenameSubmitting] = useState(false)
  const showSuccess = (message: string): void => {
    setNotice({ kind: 'success', message })
  }

  const showError = (message: string): void => {
    setNotice({ kind: 'error', message })
  }

  const loadAccounts = async (): Promise<void> => {
    setLoading(true)
    setLoadError(undefined)
    const result = await window.wingman.accounts.list()
    setLoading(false)
    if (!result.ok) {
      setLoadError(result.error.message)
      return
    }
    setAccounts(result.data)
  }

  useEffect(() => {
    void loadAccounts()
  }, [])

  useEffect(() => {
    if (notice?.kind !== 'success') return
    const timer = window.setTimeout(() => setNotice(undefined), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (!contextMenu) return
    const closeMenu = (): void => setContextMenu(undefined)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeMenu()
    }
    document.addEventListener('mousedown', closeMenu)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', closeMenu)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [contextMenu])

  const testAccount = async (id: string): Promise<void> => {
    setTesting((current) => ({ ...current, [id]: true }))
    const result = await window.wingman.accounts.test(id)
    setTesting((current) => ({ ...current, [id]: false }))
    if (!result.ok) {
      showError(result.error.message)
      return
    }
    await loadAccounts()
  }

  const refreshQuotas = async (): Promise<void> => {
    setQuotaRefresh(true)
    for (const account of accounts) {
      if (account.enabled && account.tokenKind === 'oauth') {
        await testAccount(account.id)
      }
    }
    await loadAccounts()
    setQuotaRefresh(false)
  }

  const importAccounts = async (): Promise<void> => {
    setImporting(true)
    const result = await window.wingman.accounts.import()
    setImporting(false)
    if (!result.ok) {
      showError(result.error.message)
      return
    }
    showSuccess(`Imported ${result.data.imported}, skipped ${result.data.skipped}`)
    await loadAccounts()
  }

  const setEnabled = async (account: AccountPublic, enabled: boolean): Promise<void> => {
    const result = await window.wingman.accounts.setEnabled(account.id, enabled)
    if (!result.ok) {
      showError(result.error.message)
      return
    }
    await loadAccounts()
  }

  const setManual = async (account: AccountPublic): Promise<void> => {
    const result = await window.wingman.accounts.setManual(account.id, !account.manual)
    if (!result.ok) {
      showError(result.error.message)
      return
    }
    await loadAccounts()
  }

  const savePriority = async (account: AccountPublic, priority: number): Promise<void> => {
    const clamped = Math.max(1, Math.min(999, priority))
    const result = await window.wingman.accounts.update(account.id, { priority: clamped })
    if (!result.ok) {
      showError(result.error.message)
      return
    }
    setAccounts((current) =>
      current.map((item) => item.id === account.id ? { ...item, priority: clamped } : item)
    )
  }

  const removeAccount = async (account: AccountPublic): Promise<void> => {
    if (!window.confirm(`Remove ${account.name}?`)) return
    const result = await window.wingman.accounts.remove(account.id)
    if (!result.ok) {
      showError(result.error.message)
      return
    }
    showSuccess(`${account.name} removed`)
    await loadAccounts()
  }

  const openRename = (account: AccountPublic): void => {
    setContextMenu(undefined)
    setRenaming(account)
    setRenameName(account.name)
    setRenameError(undefined)
  }

  const closeRename = (): void => {
    if (renameSubmitting) return
    setRenaming(undefined)
    setRenameError(undefined)
  }

  const submitRename = async (): Promise<void> => {
    if (!renaming) return
    const name = renameName.trim()
    if (!name) {
      setRenameError('Account name is required')
      return
    }
    setRenameSubmitting(true)
    setRenameError(undefined)
    const result = await window.wingman.accounts.rename(renaming.id, name)
    setRenameSubmitting(false)
    if (!result.ok) {
      setRenameError(result.error.message)
      return
    }
    setRenaming(undefined)
    showSuccess(`Renamed to ${name}`)
    await loadAccounts()
  }

  const openAddDialog = (): void => {
    onOpenAdd()
  }

  return (
    <div className="page-stack accounts-page">
      {notice && (
        <div className={`notice notice--${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          <span>{notice.message}</span>
          {notice.kind === 'error' && (
            <button type="button" aria-label="Dismiss notice" onClick={() => setNotice(undefined)}>×</button>
          )}
        </div>
      )}

      <div className="section-heading">
        <div>
          <div className="eyebrow">Account manager</div>
          <h2>Copilot accounts</h2>
        </div>
        <div className="section-actions">
          <Button variant="secondary" onClick={() => void refreshQuotas()} disabled={quotaRefresh || loading}>
            {quotaRefresh ? 'Refreshing...' : 'Refresh quotas'}
          </Button>
          <Button variant="secondary" onClick={() => void importAccounts()} disabled={importing}>
            {importing ? 'Importing...' : 'Import'}
          </Button>
          <Button variant="primary" onClick={openAddDialog}>
            <Icon name="plus" size={16} />
            Add account
          </Button>
        </div>
      </div>

      {loading ? (
        <article className="card empty-state empty-state--compact">
          <p className="muted">Loading accounts...</p>
        </article>
      ) : loadError ? (
        <article className="card error-banner">
          <div>
            <strong>Could not load accounts</strong>
            <p className="muted">{loadError}</p>
          </div>
          <Button variant="secondary" onClick={() => void loadAccounts()}>Retry</Button>
        </article>
      ) : accounts.length === 0 ? (
        <article className="card empty-state">
          <div className="empty-state__icon"><Icon name="accounts" size={26} /></div>
          <h2>No accounts yet</h2>
          <p className="muted">Import existing accounts or add a GitHub token.</p>
          <div className="empty-state__actions">
            <Button variant="secondary" onClick={() => void importAccounts()} disabled={importing}>Import</Button>
            <Button variant="primary" onClick={openAddDialog}>
              <Icon name="plus" size={16} /> Add account
            </Button>
          </div>
        </article>
      ) : (
        <article className="card accounts-table-card">
          <div className="table-scroll">
            <table className="accounts-table">
              <thead>
                <tr>
                  <th>Enabled</th>
                  <th>Account</th>
                  <th>Status</th>
                  <th>Priority</th>
                  <th>Monthly budget</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((account) => {
                  return (
                    <tr
                      key={account.id}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        setContextMenu({ id: account.id, x: event.clientX, y: event.clientY })
                      }}
                    >
                      <td>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={account.enabled}
                          aria-label={`${account.enabled ? 'Disable' : 'Enable'} ${account.name}`}
                          className={`toggle${account.enabled ? ' toggle--on' : ''}`}
                          onClick={() => void setEnabled(account, !account.enabled)}
                        >
                          <span />
                        </button>
                      </td>
                      <td>
                        <div className="account-cell">
                          <strong>{account.name}</strong>
                          {account.login && <span className="muted account-login">{account.login}</span>}
                          <div className="badge-row">
                            {account.manual && <Badge tone="success">main</Badge>}
                            {account.tokenKind === 'oauth' && <Badge tone="success">OAuth</Badge>}
                            {account.tokenKind === 'pat' && <Badge tone="danger">Unsupported (PAT)</Badge>}
                            {account.tokenKind === 'unknown' && <Badge tone="warn">Unknown</Badge>}
                          </div>
                          {account.tokenKind === 'pat' && (
                            <span className="account-hint">Not routable (PAT)</span>
                          )}
                        </div>
                      </td>
                      <td><Badge tone={statusTones[account.status]}>{account.status}</Badge></td>
                      <td>
                        <input
                          className="priority-input"
                          type="number"
                          min={1}
                          max={999}
                          defaultValue={account.priority}
                          onBlur={(event) =>
                            void savePriority(account, Number(event.target.value))
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                          }}
                          aria-label={`Priority for ${account.name}`}
                        />
                      </td>
                      <td>
                        <div className="budget-cell">
                          <span className="mono">
                            {formatPercent(account.quotaPercent)}
                          </span>
                          {account.quotaPercent !== undefined && (
                            <div className="mini-progress">
                              <div
                                style={{
                                  width: `${Math.max(0, Math.min(100, account.quotaPercent))}%`
                                }}
                              />
                            </div>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="row-actions">
                          <Button
                            variant="secondary"
                            disabled={testing[account.id] || account.tokenKind === 'pat'}
                            onClick={() => void testAccount(account.id)}
                          >
                            {testing[account.id] ? 'Testing...' : 'Test'}
                          </Button>
                          <button
                            type="button"
                            className={`icon-button star-button${account.manual ? ' star-button--active' : ''}`}
                            title="Manual accounts are never auto-routed"
                            aria-label={account.manual ? 'Unset main account' : 'Set as main account'}
                            onClick={() => void setManual(account)}
                          >
                            ★
                          </button>
                          <button
                            type="button"
                            className="icon-button danger-button"
                            aria-label={`Remove ${account.name}`}
                            title={`Remove ${account.name}`}
                            onClick={() => void removeAccount(account)}
                          >
                            ×
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </article>
      )}

      <AddAccountDialog
        open={dialogOpen}
        onClose={onCloseAdd}
        onAdded={(account) => {
          showSuccess(`${account.name} added`)
          void loadAccounts()
          onAdded(account)
        }}
      />

      {contextMenu && (
        <div
          className="account-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              const account = accounts.find((item) => item.id === contextMenu.id)
              if (account) openRename(account)
            }}
          >
            Rename
          </button>
        </div>
      )}

      <Modal open={Boolean(renaming)} title="Rename account" onClose={closeRename} busy={renameSubmitting}>
        <form
          className="rename-form"
          onSubmit={(event) => {
            event.preventDefault()
            void submitRename()
          }}
        >
          {renameError && <div className="inline-error" role="alert">{renameError}</div>}
          <label>
            <span>Name</span>
            <input
              className="text-input"
              value={renameName}
              onChange={(event) => setRenameName(event.target.value)}
              disabled={renameSubmitting}
              autoComplete="off"
            />
          </label>
          <div className="modal__actions">
            <Button variant="secondary" onClick={closeRename} disabled={renameSubmitting}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={renameSubmitting}>
              {renameSubmitting ? 'Saving...' : 'Rename'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
