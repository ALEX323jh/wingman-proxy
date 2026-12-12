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
  const [hasLoaded, setHasLoaded] = useState(false)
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
      setHasLoaded(true)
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
      <header className="section-heading models-heading">
        <h1>Models and fallback</h1>
        <div className="models-header-actions">
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </Button>
          <Button
            variant="primary"
            onClick={() => void saveRouting()}
            disabled={!settings || savingRouting}
          >
            {savingRouting ? 'Saving...' : 'Save routing'}
          </Button>
        </div>
      </header>

      {error && (
        <article className="models-error" role="alert">
          <div>
            <strong>Could not load routing data</strong>
            <p className="muted">{error}</p>
          </div>
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>Retry</Button>
        </article>
      )}

      {rowError && (
        <div className="models-row-notice" role="alert">
          <span>{rowError}</span>
          <button type="button" aria-label="Dismiss row error" onClick={() => setRowError(undefined)}>
            {"\u00D7"}
          </button>
        </div>
      )}

      {loading && !hasLoaded ? (
        <>
          <article className="card routing-card models-skeleton-card" aria-label="Loading routing strategy" aria-busy="true">
            <div className="routing-card__header">
              <h2>Routing strategy</h2>
              <span className="routing-restart-badge">Restart required</span>
            </div>
            <div className="routing-controls routing-controls--skeleton">
              {[0, 1, 2, 3].map((item) => (
                <div className="models-control-skeleton" key={item}>
                  <span className="models-skeleton models-skeleton--label" />
                  <span className="models-skeleton models-skeleton--control" />
                </div>
              ))}
            </div>
          </article>

          <section className="card fallback-card" aria-labelledby="fallback-heading">
            <div className="fallback-card__header">
              <h2 id="fallback-heading">Fallback order</h2>
            </div>
            <div className="fallback-scroll">
              <div className="fallback-list models-skeleton-list" aria-label="Loading fallback order" aria-busy="true">
                {[0, 1, 2].map((item) => (
                  <div className="fallback-row fallback-row--skeleton" key={item}>
                    <span className="models-skeleton models-skeleton--drag" />
                    <span className="models-skeleton models-skeleton--name" />
                    <span className="models-skeleton models-skeleton--field" />
                    <span className="models-skeleton models-skeleton--field" />
                    <span className="models-skeleton models-skeleton--field" />
                    <span className="models-skeleton models-skeleton--button" />
                  </div>
                ))}
              </div>
            </div>
          </section>
        </>
      ) : (
        <>
          <article className="card routing-card">
            <div className="routing-card__header">
              <h2>Routing strategy</h2>
              <span className="routing-restart-badge">Restart required</span>
            </div>
            {settings ? (
              <>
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
                    <div className="routing-sticky-line">
                      <span className="routing-sticky-state">
                        {settings.router.sticky ? 'Enabled' : 'Disabled'}
                      </span>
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
                    </div>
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
                </div>
                <p className="routing-restart-notice">
                  {routingSaved
                    ? 'Routing saved. Restart Wingman to apply routing changes.'
                    : 'Routing changes require a restart to take effect.'}
                </p>
              </>
            ) : (
              <div className="routing-controls routing-controls--placeholder" aria-label="Routing settings unavailable">
                {[0, 1, 2, 3].map((item) => (
                  <div className="models-control-skeleton" key={item}>
                    <span className="models-skeleton models-skeleton--label" />
                    <span className="models-skeleton models-skeleton--control" />
                  </div>
                ))}
              </div>
            )}
          </article>

          <section className="card fallback-card" aria-labelledby="fallback-heading">
            <div className="fallback-card__header">
              <h2 id="fallback-heading">Fallback order</h2>
            </div>
            {!hasLoaded && error ? (
              <p className="muted models-empty">Fallback order unavailable until routing data loads.</p>
            ) : accounts.length === 0 ? (
              <div className="models-empty">
                <strong>No accounts available</strong>
                <p>Add an account before fallback order can be configured.</p>
              </div>
            ) : (
              <div className="fallback-scroll" tabIndex={0} aria-label="Fallback account order">
                <div className="fallback-list">
                  {accounts.map((account, index) => {
                    const model = modelState[account.id]
                    const quotaPercent =
                      typeof account.quotaPercent === 'number' &&
                      Number.isFinite(account.quotaPercent)
                        ? account.quotaPercent
                        : undefined
                    return (
                      <div
                        className="fallback-row"
                        key={account.id}
                        draggable
                        onDragStart={() => setDraggedId(account.id)}
                        onDragEnd={() => setDraggedId(undefined)}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={() => void dropAccount(account.id)}
                      >
                        <div className="account-order">
                          <span
                            className="drag-handle"
                            role="img"
                            aria-label="Drag to reorder"
                            title="Drag to reorder"
                          >
                            {"\u22EE\u22EE"}
                          </span>
                          <div className="account-order-buttons">
                            <button
                              type="button"
                              aria-label={`Move ${account.name} up`}
                              title="Move up"
                              disabled={index === 0}
                              onClick={() => void moveAccount(index, -1)}
                            >
                              {"\u25B2"}
                            </button>
                            <button
                              type="button"
                              aria-label={`Move ${account.name} down`}
                              title="Move down"
                              disabled={index === accounts.length - 1}
                              onClick={() => void moveAccount(index, 1)}
                            >
                              {"\u25BC"}
                            </button>
                          </div>
                        </div>

                        <div className="fallback-account">
                          <div className="fallback-account-line">
                            <strong>{account.name}</strong>
                            {account.manual && <Badge tone="success">Main</Badge>}
                            {account.tokenKind === 'oauth' && <Badge tone="success">OAuth</Badge>}
                            {account.tokenKind === 'pat' && <Badge tone="danger">PAT</Badge>}
                            {account.tokenKind === 'unknown' && <Badge tone="muted">Unknown</Badge>}
                          </div>
                          {account.login && <span className="fallback-login">{account.login}</span>}
                          <span className="fallback-rank">Fallback {index + 1}</span>
                          {account.manual && <span className="fallback-note">Not auto-routed</span>}
                          {account.tokenKind === 'pat' && (
                            <span className="fallback-note fallback-note--danger">Not routable (PAT)</span>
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
                            {quotaPercent === undefined ? (
                              <span className="budget-unknown">Unknown</span>
                            ) : (
                              <>
                                <span className="mono">{formatPercent(quotaPercent)}</span>
                                <div className="mini-progress" aria-hidden="true">
                                  <div
                                    style={{
                                      width: `${Math.max(0, Math.min(100, quotaPercent))}%`
                                    }}
                                  />
                                </div>
                              </>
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
                                <span className="muted">Loading model data...</span>
                              ) : model.error ? (
                                <span className="model-error">Could not load models: {model.error}</span>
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
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
