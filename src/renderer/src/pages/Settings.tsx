import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { RouterConfig, SettingsPublic } from '../../../shared/types'
import './Settings.css'

type SettingsNotice = { kind: 'success' | 'error'; message: string }
type SettingsErrors = {
  port?: string
  thresholdPercent?: string
  cooldownSeconds?: string
  defaultModel?: string
}

function copySettings(settings: SettingsPublic): SettingsPublic {
  return { ...settings, router: { ...settings.router } }
}

function validateSettings(settings: SettingsPublic): SettingsErrors {
  const errors: SettingsErrors = {}
  if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
    errors.port = 'Enter a whole port number from 1 to 65535.'
  }
  if (!Number.isFinite(settings.router.thresholdPercent) ||
      settings.router.thresholdPercent < 0 ||
      settings.router.thresholdPercent > 100) {
    errors.thresholdPercent = 'Enter a threshold from 0 to 100.'
  }
  if (!Number.isFinite(settings.router.cooldownMs) || settings.router.cooldownMs < 0) {
    errors.cooldownSeconds = 'Enter a cooldown of 0 seconds or more.'
  }
  if (!settings.defaultModel.trim()) {
    errors.defaultModel = 'Enter a default model.'
  }
  return errors
}

function routerChanged(before: SettingsPublic, after: SettingsPublic): boolean {
  return before.router.strategy !== after.router.strategy ||
    before.router.sticky !== after.router.sticky ||
    before.router.cooldownMs !== after.router.cooldownMs ||
    before.router.thresholdPercent !== after.router.thresholdPercent
}

export function Settings() {
  const [settings, setSettings] = useState<SettingsPublic>()
  const [savedSettings, setSavedSettings] = useState<SettingsPublic>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [validationAttempted, setValidationAttempted] = useState(false)
  const [notice, setNotice] = useState<SettingsNotice>()
  const [keyFeedback, setKeyFeedback] = useState<string>()
  const [plaintextKey, setPlaintextKey] = useState<string>()
  const [showGatewayKey, setShowGatewayKey] = useState(false)
  const [restartPending, setRestartPending] = useState({ port: false, router: false })

  const loadSettings = useCallback(async () => {
    setLoading(true)
    setLoadError(undefined)
    setSettings(undefined)
    setSavedSettings(undefined)
    setPlaintextKey(undefined)
    setShowGatewayKey(false)
    try {
      const result = await window.wingman.settings.get()
      if (!result.ok) {
        setLoadError(result.error.message)
        return
      }
      const loaded = copySettings(result.data)
      setSettings(loaded)
      setSavedSettings(copySettings(loaded))
      setValidationAttempted(false)
      setNotice(undefined)
      setKeyFeedback(undefined)
      document.documentElement.dataset.theme = loaded.theme
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load settings.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  const dirty = useMemo(
    () => settings !== undefined &&
      savedSettings !== undefined &&
      JSON.stringify(settings) !== JSON.stringify(savedSettings),
    [savedSettings, settings]
  )
  const errors = settings ? validateSettings(settings) : {}
  const hasValidationErrors = Object.keys(errors).length > 0
  const unsavedRouterChange = settings !== undefined &&
    savedSettings !== undefined &&
    routerChanged(savedSettings, settings)

  function updateSettings(update: (current: SettingsPublic) => SettingsPublic) {
    setSettings((current) => current ? update(current) : current)
    setNotice(undefined)
  }

  function updateRouter<K extends keyof RouterConfig>(key: K, value: RouterConfig[K]) {
    updateSettings((current) => ({
      ...current,
      router: { ...current.router, [key]: value }
    }))
  }

  async function toggleGatewayKey() {
    if (showGatewayKey) {
      setPlaintextKey(undefined)
      setShowGatewayKey(false)
      return
    }
    const result = await window.wingman.settings.revealGatewayKey()
    if (!result.ok) {
      setKeyFeedback(result.error.message)
      return
    }
    setPlaintextKey(result.data)
    setShowGatewayKey(true)
  }

  async function copyGatewayKey() {
    const revealed = await window.wingman.settings.revealGatewayKey()
    if (!revealed.ok) {
      setKeyFeedback(revealed.error.message)
      return
    }
    try {
      await navigator.clipboard.writeText(revealed.data)
      setPlaintextKey(revealed.data)
      setShowGatewayKey(false)
      setPlaintextKey(undefined)
      setKeyFeedback('Gateway key copied to clipboard.')
    } catch {
      setPlaintextKey(undefined)
      setKeyFeedback('Could not copy the gateway key. Check clipboard permissions.')
    }
  }

  async function regenerateGatewayKey() {
    if (!window.confirm('Regenerate the gateway key? Old clients will stop working.')) return
    const result = await window.wingman.settings.regenerateGatewayKey()
    if (!result.ok) {
      setKeyFeedback(result.error.message)
      return
    }
    const refreshed = copySettings(result.data)
    setSettings(refreshed)
    setSavedSettings(copySettings(refreshed))
    setPlaintextKey(undefined)
    setShowGatewayKey(false)
    setKeyFeedback('Gateway key regenerated.')
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!settings || !savedSettings || saving) return
    setValidationAttempted(true)
    if (hasValidationErrors) return
    const changedRouter = routerChanged(savedSettings, settings)
    const next = {
      ...settings,
      defaultModel: settings.defaultModel.trim(),
      router: { ...settings.router }
    }
    setSaving(true)
    setNotice(undefined)
    try {
      const result = await window.wingman.settings.set(next)
      if (!result.ok) {
        setNotice({ kind: 'error', message: result.error.message })
        return
      }
      const saved = copySettings(result.data.settings)
      setSettings(saved)
      setSavedSettings(copySettings(saved))
      setPlaintextKey(undefined)
      setShowGatewayKey(false)
      document.documentElement.dataset.theme = saved.theme
      setNotice({ kind: 'success', message: 'Settings saved.' })
      setRestartPending((current) => ({
        port: current.port || result.data.restartRequired,
        router: current.router || changedRouter
      }))
    } catch (error) {
      setNotice({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not save settings.'
      })
    } finally {
      setSaving(false)
    }
  }

  function resetSettings() {
    if (!savedSettings) return
    const reset = copySettings(savedSettings)
    setSettings(reset)
    setValidationAttempted(false)
    setPlaintextKey(undefined)
    setShowGatewayKey(false)
    setKeyFeedback(undefined)
    setNotice({ kind: 'success', message: 'Settings reset to saved values.' })
    document.documentElement.dataset.theme = reset.theme
  }

  if (loading || !settings) {
    return (
      <div className="page-stack settings-page">
        <header className="section-heading settings-heading">
          <div>
            <h1>Settings</h1>
            <p className="settings-subtitle">Gateway, routing, and application preferences</p>
          </div>
        </header>
        {loading ? (
          <article className="card settings-card" aria-live="polite" aria-busy="true" role="status">
            <p className="muted">Loading settings…</p>
          </article>
        ) : (
          <article className="card settings-card" role="alert">
            <h2>Settings could not be loaded</h2>
            <p className="settings-description">{loadError}</p>
            <button className="button button--secondary" type="button" onClick={() => void loadSettings()}>
              Try again
            </button>
          </article>
        )}
      </div>
    )
  }

  return (
    <div className="page-stack settings-page">
      <header className="section-heading settings-heading">
        <div>
          <h1>Settings</h1>
          <p className="settings-subtitle">Gateway, routing, and application preferences</p>
        </div>
        <div className="settings-heading__actions">
          {dirty && <span className="badge badge--warn">Unsaved changes</span>}
          <button className="button button--secondary" type="button" onClick={resetSettings} disabled={saving}>Reset</button>
          <button className="button button--primary settings-save" type="submit" form="settings-form" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </header>

      {(restartPending.port || restartPending.router) && (
        <div className="notice notice--warn settings-restart" role="status">
          <strong>Restart required</strong>
          <span>
            {restartPending.port && 'Port'}
            {restartPending.port && restartPending.router && ' and '}
            {restartPending.router && 'routing'}
            {' changes require a restart.'}
          </span>
        </div>
      )}
      {notice && (
        <div className={`notice${notice.kind === 'error' ? ' notice--error' : ' notice--success'}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.message}
        </div>
      )}

      <form id="settings-form" className="settings-grid" onSubmit={(event) => void saveSettings(event)} noValidate>
        <section className="card settings-card settings-card--gateway" aria-labelledby="gateway-heading">
          <header className="card__header"><h2 id="gateway-heading">Gateway</h2></header>
          <div className="settings-fields">
            <div className="settings-row">
              <div className="settings-row__label">
                <label htmlFor="settings-port">Port</label>
                <p className="form-hint">Restart required after change</p>
              </div>
              <div className="settings-row__control">
                <input
                  id="settings-port"
                  className="text-input mono"
                  type="number"
                  min="1"
                  max="65535"
                  step="1"
                  value={Number.isNaN(settings.port) ? '' : settings.port}
                  aria-invalid={validationAttempted && Boolean(errors.port)}
                  onChange={(event) => updateSettings((current) => ({
                    ...current,
                    port: event.target.value === '' ? Number.NaN : Number(event.target.value)
                  }))}
                />
                {validationAttempted && errors.port && (
                  <div className="notice notice--error" role="alert">Port: {errors.port}</div>
                )}
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row__label">
                <label htmlFor="settings-host">Host</label>
                <p className="form-hint">Local only - read-only</p>
              </div>
              <div className="settings-row__control">
                <input id="settings-host" className="text-input mono" type="text" value={settings.host} readOnly />
              </div>
            </div>
            <div className="settings-row settings-row--gateway-key">
              <div className="settings-row__label">
                <span className="settings-field__label">Gateway key</span>
              </div>
              <div className="settings-row__control">
              <div className="settings-key-controls">
                <input
                  id="settings-gateway-key"
                  className="text-input mono"
                  type={showGatewayKey ? 'text' : 'password'}
                  readOnly
                  value={showGatewayKey ? plaintextKey ?? '' : settings.hasGatewayKey ? '••••••••••••••••' : 'No gateway key'}
                />
                <button className="button button--secondary" type="button" onClick={() => void toggleGatewayKey()} disabled={!settings.hasGatewayKey}>
                  {showGatewayKey ? 'Hide' : 'Show'}
                </button>
                <button className="button button--secondary" type="button" onClick={() => void copyGatewayKey()} disabled={!settings.hasGatewayKey}>Copy</button>
                <button className="button button--secondary" type="button" onClick={() => void regenerateGatewayKey()}>Regenerate</button>
              </div>
              {settings.gatewayKeyLegacy && (
                <div className="notice notice--warn" role="alert">
                  <strong>Legacy gateway key</strong>
                  <span>Legacy gateway key detected. Existing configuration was not replaced automatically.</span>
                </div>
              )}
              {keyFeedback && <div className="notice notice--success settings-key-feedback" role="status">{keyFeedback}</div>}
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row__label">
                <label htmlFor="settings-default-model">Default model</label>
              </div>
              <div className="settings-row__control">
                <input
                  id="settings-default-model"
                  className="text-input"
                  type="text"
                  required
                  value={settings.defaultModel}
                  aria-invalid={validationAttempted && Boolean(errors.defaultModel)}
                  onChange={(event) => updateSettings((current) => ({ ...current, defaultModel: event.target.value }))}
                />
                {validationAttempted && errors.defaultModel && (
                  <div className="notice notice--error" role="alert">Default model: {errors.defaultModel}</div>
                )}
              </div>
            </div>
          </div>
        </section>

        <section className="card settings-card" aria-labelledby="routing-heading">
          <header className="card__header"><h2 id="routing-heading">Routing</h2></header>
          <div className="settings-fields">
            <div className="settings-row">
              <div className="settings-row__label">
                <label htmlFor="settings-strategy">Strategy</label>
              </div>
              <div className="settings-row__control">
                <select
                  id="settings-strategy"
                  className="text-input"
                  value={settings.router.strategy}
                  onChange={(event) => updateRouter('strategy', event.target.value === 'priority' ? 'priority' : 'least-remaining')}
                >
                  <option value="least-remaining">Least remaining</option>
                  <option value="priority">Priority</option>
                </select>
              </div>
            </div>
            <div className="settings-row settings-switch-row">
              <div className="settings-row__label">
                <span className="settings-field__label">Sticky routing</span>
                <p className="form-hint">Keep conversations on the same account</p>
              </div>
              <div className="settings-row__control settings-switch-control">
                <button className={`toggle${settings.router.sticky ? ' toggle--on' : ''}`} type="button" role="switch" aria-checked={settings.router.sticky} aria-label="Sticky routing" onClick={() => updateRouter('sticky', !settings.router.sticky)}><span /></button>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row__label">
                <label htmlFor="settings-cooldown">Cooldown seconds</label>
              </div>
              <div className="settings-row__control">
                <input
                  id="settings-cooldown"
                  className="text-input mono"
                  type="number"
                  min="0"
                  step="any"
                  value={Number.isNaN(settings.router.cooldownMs) ? '' : settings.router.cooldownMs / 1000}
                  onChange={(event) => updateRouter('cooldownMs', event.target.value === '' ? Number.NaN : Number(event.target.value) * 1000)}
                />
                {validationAttempted && errors.cooldownSeconds && (
                  <div className="notice notice--error" role="alert">Cooldown: {errors.cooldownSeconds}</div>
                )}
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row__label">
                <label htmlFor="settings-threshold">Threshold %</label>
              </div>
              <div className="settings-row__control">
                <input
                  id="settings-threshold"
                  className="text-input mono"
                  type="number"
                  min="0"
                  max="100"
                  step="any"
                  value={Number.isNaN(settings.router.thresholdPercent) ? '' : settings.router.thresholdPercent}
                  onChange={(event) => updateRouter('thresholdPercent', event.target.value === '' ? Number.NaN : Number(event.target.value))}
                />
                {validationAttempted && errors.thresholdPercent && (
                  <div className="notice notice--error" role="alert">Threshold: {errors.thresholdPercent}</div>
                )}
              </div>
            </div>
          </div>
          {unsavedRouterChange && (
            <div className="notice notice--warn settings-restart-hint" role="status">
              <strong>Restart required</strong>
              <span>Routing changes require a restart after saving.</span>
            </div>
          )}
        </section>

        <section className="card settings-card" aria-labelledby="app-heading">
          <header className="card__header"><h2 id="app-heading">App</h2></header>
          <div className="settings-fields">
            <div className="settings-row">
              <div className="settings-row__label">
                <label htmlFor="settings-theme">Theme</label>
              </div>
              <div className="settings-row__control">
                <select
                  id="settings-theme"
                  className="text-input"
                  value={settings.theme}
                  onChange={(event) => {
                    const theme = event.target.value as SettingsPublic['theme']
                    updateSettings((current) => ({ ...current, theme }))
                  }}
                >
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </div>
            </div>
            <div className="settings-row settings-switch-row">
              <div className="settings-row__label">
                <span className="settings-field__label">Start with Windows</span>
              </div>
              <div className="settings-row__control settings-switch-control">
                <button className={`toggle${settings.startWithWindows ? ' toggle--on' : ''}`} type="button" role="switch" aria-checked={settings.startWithWindows} aria-label="Start with Windows" onClick={() => updateSettings((current) => ({ ...current, startWithWindows: !current.startWithWindows }))}><span /></button>
              </div>
            </div>
          </div>
        </section>
      </form>
      {validationAttempted && hasValidationErrors && (
        <div className="notice notice--error settings-validation-summary" role="alert">
          <strong>Validation error</strong>
          <span>Fix the highlighted fields before saving.</span>
        </div>
      )}
    </div>
  )
}
