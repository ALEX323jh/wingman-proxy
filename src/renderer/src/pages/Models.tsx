import { useEffect, useState } from 'react'
import type { AccountPublic, Settings } from '../../../shared/types'
import { Badge, Button } from '../components/ui'
import { formatPercent } from '../lib/format'
import './Models.css'

interface ModelState {
  open: boolean
  loading: boolean
  ids: string[]
  error?: string
}

export function Models() {
  const [accounts, setAccounts] = useState<AccountPublic[]>([])
  const [settings, setSettings] = useState<Settings | undefined>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  const [routingSaved, setRoutingSaved] = useState(false)
  const [savingRouting, setSavingRouting] = useState(false)
  const [rowError, setRowError] = useState<string | undefined>()
  const [modelState, setModelState] = useState<Record<string, ModelState>>({})
  const [draggedId, setDraggedId] = useState<string | undefined>()

  const load = async (): Promise<void> => {
    setLoading(true)
    setError(undefined)
    try {
      const [accountResult, settingsResult] = await Promise.all([
        window.wingman.accounts.list(),
        window.wingman.settings.get()
      ])
      if (!accountResult.ok) throw new Error(accountResult.error.message)
      if (!settingsResult.ok) throw new Error(settingsResult.error.message)
      setAccounts(
        [...accountResult.data].sort((left, right) =>
          left.priority - right.priority
        )
      )
      setSettings(settingsResult.data)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load routing data')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const updateRoutingSetting = (
    patch: Partial<Settings['router']>
  ): void => {
    if (!settings) return
    setSettings({
      ...settings,
      router: {
        ...settings.router,
        ...patch
      }
    })
    setRoutingSaved(false)
  }

  const saveRouting = async (): Promise<void> => {
    if (!settings) return
    setSavingRouting(true)
    setRoutingSaved(false)
    const result = await window.wingman.settings.set(settings)
    setSavingRouting(false)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setSettings(result.data.settings)
    setRoutingSaved(true)
  }

  const reassignPriorities = async (
    reordered: AccountPublic[]
  ): Promise<void> => {
    const withNewPriorities = reordered.map((account, index) => ({
      ...account,
      priority: index + 1
    }))
    setAccounts(withNewPriorities)
    setRowError(undefined)

    for (const account of withNewPriorities) {
      const result = await window.wingman.accounts.update(account.id, {
        priority: account.priority
      })
      if (!result.ok) {
        setRowError(result.error.message)
        await load()
        return
      }
    }
  }

  const moveAccount = async (index: number, direction: -1 | 1): Promise<void> => {
    const nextIndex = index + direction
    if (nextIndex < 0 || nextIndex >= accounts.length) return
    const reordered = [...accounts]
    const [moved] = reordered.splice(index, 1)
    if (!moved) return
    reordered.splice(nextIndex, 0, moved)
    await reassignPriorities(reordered)
  }

  const dropAccount = async (targetId: string): Promise<void> => {
    if (!draggedId || draggedId === targetId) return
    const reordered = [...accounts]
    const sourceIndex = reordered.findIndex((account) => account.id === draggedId)
    const targetIndex = reordered.findIndex((account) => account.id === targetId)
    if (sourceIndex < 0 || targetIndex < 0) return
    const [moved] = reordered.splice(sourceIndex, 1)
    if (!moved) return
    reordered.splice(targetIndex, 0, moved)
    setDraggedId(undefined)
    await reassignPriorities(reordered)
  }

  const savePriority = async (
    account: AccountPublic,
    value: number
  ): Promise<void> => {
    const priority = Math.max(1, Math.min(999, value))
    const result = await window.wingman.accounts.update(account.id, { priority })
    if (!result.ok) {
      setRowError(result.error.message)
      return
    }
    await load()
  }

  const saveThreshold = async (
    account: AccountPublic,
    value: number
  ): Promise<void> => {
    const thresholdPercent = Math.max(0, Math.min(100, value))
    const result = await window.wingman.accounts.update(account.id, {
      thresholdPercent
    })
    if (!result.ok) {
      setRowError(result.error.message)
      return
    }
    await load()
  }

  const toggleModels = async (account: AccountPublic): Promise<void> => {
    if (account.tokenKind === 'pat') return
    const current = modelState[account.id]
    if (current?.open) {
      setModelState((previous) => ({
        ...previous,
        [account.id]: { ...current, open: false }
      }))
      return
    }

    setModelState((previous) => ({
      ...previous,
      [account.id]: {
        open: true,
        loading: true,
        ids: [],
        error: undefined
      }
    }))
    const result = await window.wingman.models.list(account.id)
    if (!result.ok) {
      setModelState((previous) => ({
        ...previous,
        [account.id]: {
          open: true,
          loading: false,
          ids: [],
          error: result.error.message
        }
      }))
      return
    }
    setModelState((previous) => ({
      ...previous,
      [account.id]: {
        open: true,
        loading: false,
        ids: result.data.map((model) => model.id)
      }
    }))
  }

  return (
    <div className="page-stack models-page">
      <div className="section-heading">
        <div>
          <div className="eyebrow">Routing</div>
          <h2>Models and fallback</h2>
        </div>
        <Button variant="secondary" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </Button>
      </div>

      {error ? (
        <article className="card models-error">
          <div>
            <strong>Could not load routing data</strong>
            <p className="muted">{error}</p>
          </div>
          <Button variant="secondary" onClick={() => void load()}>Retry</Button>
        </article>
      ) : loading ? (
        <article className="card models-loading">
          <p className="muted">Loading routing settings...</p>
        </article>
      ) : (
        <>
          {rowError && (
            <div className="models-row-notice" role="alert">
              {rowError}
              <button type="button" aria-label="Dismiss" onClick={() => setRowError(undefined)}>×</button>
            </div>
          )}

          {settings && (
            <article className="card routing-card">
              <div className="routing-card__header">
                <div>
                  <div className="eyebrow">Routing strategy</div>
                  <h2>Account selection</h2>
                </div>
                {routingSaved && (
                  <span className="routing-restart">
                    Restart Wingman to apply routing changes
                  </span>
                )}
              </div>
              <div className="routing-controls">
                <label>
                  <span>Strategy</span>
                  <select
                    className="text-input"
                    value={settings.router.strategy}
                    onChange={(event) =>
                      updateRoutingSetting({
                        strategy: event.target.value as Settings['router']['strategy']
                      })
                    }
                  >
                    <option value="least-remaining">Least remaining</option>
                    <option value="priority">Priority</option>
                  </select>
                </label>
                <label className="routing-sticky">
                  <span>Sticky conversations</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.router.sticky}
                    className={`toggle${settings.router.sticky ? ' toggle--on' : ''}`}
                    onClick={() =>
                      updateRoutingSetting({ sticky: !settings.router.sticky })
                    }
                  >
                    <span />
                  </button>
                </label>
                <label>
                  <span>Threshold %</span>
                  <input
                    className="text-input"
                    type="number"
                    min={0}
                    max={100}
                    value={settings.router.thresholdPercent}
                    onChange={(event) =>
                      updateRoutingSetting({
                        thresholdPercent: Math.max(
                          0,
                          Math.min(100, Number(event.target.value) || 0)
                        )
                      })
                    }
                  />
                </label>
                <label>
                  <span>Cooldown seconds</span>
                  <input
                    className="text-input"
                    type="number"
                    min={0}
                    value={Math.max(0, Math.round(settings.router.cooldownMs / 1000))}
                    onChange={(event) =>
                      updateRoutingSetting({
                        cooldownMs: Math.max(0, Number(event.target.value) || 0) * 1000
                      })
                    }
                  />
                </label>
                <Button
                  variant="primary"
                  onClick={() => void saveRouting()}
                  disabled={savingRouting}
                >
                  {savingRouting ? 'Saving...' : 'Save routing'}
                </Button>
              </div>
            </article>
          )}

          <article className="card fallback-card">
            <div className="routing-card__header">
              <div>
                <div className="eyebrow">Fallback order</div>
                <h2>Accounts</h2>
              </div>
            </div>
            {accounts.length === 0 ? (
              <p className="muted models-empty">No accounts yet</p>
            ) : (
              <div className="fallback-list">
                {accounts.map((account, index) => {
                  const model = modelState[account.id]
                  return (
                    <div
                      className="fallback-row"
                      key={account.id}
                      draggable
                      onDragStart={() => setDraggedId(account.id)}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={() => void dropAccount(account.id)}
                    >
                      <div className="account-order">
                        <span className="drag-handle" aria-label="Drag to reorder">⋮⋮</span>
                        <div className="account-order-buttons">
                          <button
                            type="button"
                            aria-label={`Move ${account.name} up`}
                            disabled={index === 0}
                            onClick={() => void moveAccount(index, -1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            aria-label={`Move ${account.name} down`}
                            disabled={index === accounts.length - 1}
                            onClick={() => void moveAccount(index, 1)}
                          >
                            ↓
                          </button>
                        </div>
                      </div>

                      <div className="fallback-account">
                        <strong>{account.name}</strong>
                        {account.login && <span className="muted">{account.login}</span>}
                        <div className="fallback-badges">
                          {account.manual && <Badge tone="success">main</Badge>}
                          {account.tokenKind === 'oauth' && <Badge tone="success">OAuth</Badge>}
                          {account.tokenKind === 'pat' && <Badge tone="danger">PAT</Badge>}
                          {account.tokenKind === 'unknown' && <Badge tone="warn">Unknown</Badge>}
                        </div>
                        {account.manual && (
                          <span className="fallback-note">Not auto-routed</span>
                        )}
                        {account.tokenKind === 'pat' && (
                          <span className="fallback-note fallback-note--danger">
                            Not routable (PAT)
                          </span>
                        )}
                      </div>

                      <label className="fallback-field">
                        <span>Priority</span>
                        <input
                          className="text-input"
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
                        />
                      </label>

                      <div className="fallback-field fallback-quota">
                        <span>Monthly budget</span>
                        <div className="quota-readonly">
                          <span className="mono">{formatPercent(account.quotaPercent)}</span>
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
                      </div>

                      <label className="fallback-field">
                        <span>Threshold %</span>
                        <input
                          className="text-input"
                          type="number"
                          min={0}
                          max={100}
                          defaultValue={account.thresholdPercent}
                          onBlur={(event) =>
                            void saveThreshold(account, Number(event.target.value))
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                          }}
                        />
                      </label>

                      <div className="fallback-models">
                        <Button
                          variant="secondary"
                          disabled={account.tokenKind === 'pat'}
                          onClick={() => void toggleModels(account)}
                        >
                          {model?.open ? 'Hide models' : 'Show models'}
                        </Button>
                        {model?.open && (
                          <div className="model-chips">
                            {model.loading ? (
                              <span className="muted">Loading...</span>
                            ) : model.error ? (
                              <span className="model-error">{model.error}</span>
                            ) : model.ids.length === 0 ? (
                              <span className="muted">No models discovered</span>
                            ) : (
                              model.ids.map((id) => (
                                <span className="model-chip" key={id}>{id}</span>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </article>

          <p className="muted models-note">
            Model-level toggles are not enabled in v1; any model Copilot accepts can be requested.
          </p>
        </>
      )}
    </div>
  )
}
