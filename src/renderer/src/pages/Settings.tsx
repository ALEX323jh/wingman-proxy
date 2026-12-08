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
  if (!Number.isInteger(settings.port) || settings.port < 1024 || settings.port > 65535) {
    errors.port = 'Enter a whole port number from 1024 to 65535.'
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
      setNotice({ kind: 'success', message: 'Settings saved' })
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

  if (loading || !settings) {
    return (
      <div className="page-stack settings-page">
        <div className="section-heading"><h2>Settings</h2></div>
        {loading ? (
          <article className="card settings-card" aria-live="polite">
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
      <div className="section-heading settings-heading">
        <div><h2>Settings</h2><p className="settings-description">Configure the local gateway and request routing.</p></div>
        <div className="settings-heading__actions">
          <button className="button button--secondary" type="button" onClick={() => void loadSettings()} disabled={saving}>Reset</button>
          <button className={`button settings-save${dirty ? ' settings-save--primary' : ''}`} type="submit" form="settings-form" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      {(restartPending.port || restartPending.router) && (
        <div className="settings-restart" role="status">
          {restartPending.port && <strong>Restart Wingman to apply the new port.</strong>}
          {restartPending.router && <span>Restart Wingman to apply routing changes.</span>}
        </div>
      )}
      {notice && (
        <div className={`notice${notice.kind === 'error' ? ' notice--error' : ' notice--success'}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.message}
        </div>
      )}

      <form id="settings-form" className="settings-grid" onSubmit={(event) => void saveSettings(event)} noValidate>
        <section className="card settings-card settings-card--gateway" aria-labelledby="gateway-heading">
          <header className="card__header"><div><h2 id="gateway-heading">Gateway</h2><p className="settings-description">Connection details for the local API.</p></div></header>
          <div className="settings-fields">
            <label className="settings-field">
              <span>Port <em>Restart required</em></span>
              <input
                className="text-input"
                type="number"
                min="1024"
                max="65535"
                step="1"
                value={Number.isNaN(settings.port) ? '' : settings.port}
                aria-invalid={validationAttempted && Boolean(errors.port)}
                onChange={(event) => updateSettings((current) => ({
                  ...current,
                  port: event.target.value === '' ? Number.NaN : Number(event.target.value)
                }))}
              />
              {validationAttempted && errors.port && <span className="settings-field__error">{errors.port}</span>}
            </label>
            <label className="settings-field">
              <span>Host <em>Local only</em></span>
              <input className="text-input" type="text" value={settings.host} readOnly />
            </label>
            <div className="settings-field settings-field--wide">
              <label htmlFor="settings-gateway-key">Gateway key</label>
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
                <p className="settings-key-warning" role="alert">
                  Legacy gateway key detected. Existing configuration was not replaced automatically.
                </p>
              )}
              {keyFeedback && <span className="settings-key-feedback" role="status">{keyFeedback}</span>}
            </div>
            <label className="settings-field">
              <span>Default model</span>
              <input
                className="text-input"
                type="text"
                value={settings.defaultModel}
                aria-invalid={validationAttempted && Boolean(errors.defaultModel)}
                onChange={(event) => updateSettings((current) => ({ ...current, defaultModel: event.target.value }))}
              />
              {validationAttempted && errors.defaultModel && <span className="settings-field__error">{errors.defaultModel}</span>}
            </label>
          </div>
        </section>

        <section className="card settings-card" aria-labelledby="routing-heading">
          <header className="card__header"><div><h2 id="routing-heading">Routing</h2><p className="settings-description">Choose how requests are assigned to accounts.</p></div></header>
          <div className="settings-fields">
            <label className="settings-field settings-field--wide">
              <span>Strategy</span>
              <select
                className="text-input"
                value={settings.router.strategy}
                onChange={(event) => updateRouter('strategy', event.target.value === 'priority' ? 'priority' : 'least-remaining')}
              >
                <option value="least-remaining">Least remaining</option>
                <option value="priority">Priority</option>
              </select>
            </label>
            <div className="settings-field settings-field--wide settings-switch-row">
              <div><span className="settings-field__label">Sticky routing</span><p className="form-hint">Keep a conversation on its selected account.</p></div>
              <button className={`toggle${settings.router.sticky ? ' toggle--on' : ''}`} type="button" role="switch" aria-checked={settings.router.sticky} aria-label="Sticky routing" onClick={() => updateRouter('sticky', !settings.router.sticky)}><span /></button>
            </div>
            <label className="settings-field">
              <span>Cooldown <em>Seconds</em></span>
              <input
                className="text-input"
                type="number"
                min="0"
                step="any"
                value={Number.isNaN(settings.router.cooldownMs) ? '' : settings.router.cooldownMs / 1000}
                onChange={(event) => updateRouter('cooldownMs', event.target.value === '' ? Number.NaN : Number(event.target.value) * 1000)}
              />
              {validationAttempted && errors.cooldownSeconds && <span className="settings-field__error">{errors.cooldownSeconds}</span>}
            </label>
            <label className="settings-field">
              <span>Threshold <em>Percent</em></span>
              <input
                className="text-input"
                type="number"
                min="0"
                max="100"
                step="any"
                value={Number.isNaN(settings.router.thresholdPercent) ? '' : settings.router.thresholdPercent}
                onChange={(event) => updateRouter('thresholdPercent', event.target.value === '' ? Number.NaN : Number(event.target.value))}
              />
              {validationAttempted && errors.thresholdPercent && <span className="settings-field__error">{errors.thresholdPercent}</span>}
            </label>
          </div>
          {unsavedRouterChange && <p className="settings-restart-hint">Restart required after saving routing changes.</p>}
        </section>

        <section className="card settings-card" aria-labelledby="app-heading">
          <header className="card__header"><div><h2 id="app-heading">App</h2><p className="settings-description">Appearance and startup behavior.</p></div></header>
          <div className="settings-fields">
            <label className="settings-field settings-field--wide">
              <span>Theme</span>
              <select
                className="text-input"
                value={settings.theme}
                onChange={(event) => {
                  const theme = event.target.value as SettingsPublic['theme']
                  document.documentElement.dataset.theme = theme
                  updateSettings((current) => ({ ...current, theme }))
                }}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </label>
            <div className="settings-field settings-field--wide settings-switch-row">
              <div><span className="settings-field__label">Start with Windows</span><p className="form-hint">Applies after restart.</p></div>
              <button className={`toggle${settings.startWithWindows ? ' toggle--on' : ''}`} type="button" role="switch" aria-checked={settings.startWithWindows} aria-label="Start with Windows" onClick={() => updateSettings((current) => ({ ...current, startWithWindows: !current.startWithWindows }))}><span /></button>
            </div>
          </div>
        </section>
      </form>
      {validationAttempted && hasValidationErrors && <p className="settings-validation-summary" role="alert">Fix the highlighted fields before saving.</p>}
    </div>
  )
}
