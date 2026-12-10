import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { DeviceFlowStart, IpcResult } from '../../../shared/api'
import type { AccountPublic } from '../../../shared/types'
import { ipcError } from '../lib/format'
import { Modal } from './Modal'
import { Button } from './ui'

type Tab = 'device' | 'paste'
type FlowState = 'idle' | 'starting' | 'waiting' | 'success' | 'error'

export function AddAccountDialog({
  open,
  onClose,
  onAdded
}: {
  open: boolean
  onClose: () => void
  onAdded: (account: AccountPublic) => void
}) {
  const [tab, setTab] = useState<Tab>('device')
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  const [login, setLogin] = useState('')
  const [priority, setPriority] = useState(99)
  const [manual, setManual] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const [flowState, setFlowState] = useState<FlowState>('idle')
  const [deviceStart, setDeviceStart] = useState<DeviceFlowStart | undefined>()
  const [secondsLeft, setSecondsLeft] = useState(0)
  const [copiedCode, setCopiedCode] = useState(false)
  const [copiedLink, setCopiedLink] = useState(false)
  const countdownRef = useRef<number | undefined>(undefined)
  const flowRunRef = useRef(0)
  const openRef = useRef(open)

  useEffect(() => {
    openRef.current = open
  }, [open])

  useEffect(() => {
    if (!open) {
      if (countdownRef.current !== undefined) {
        window.clearInterval(countdownRef.current)
        countdownRef.current = undefined
      }
    }
  }, [open])

  useEffect(() => {
    if (open && tab === 'device' && flowState === 'idle') {
      void startDeviceFlow()
    }
  }, [open, tab, flowState])

  useEffect(() => {
    return () => {
      flowRunRef.current += 1
      if (countdownRef.current !== undefined) window.clearInterval(countdownRef.current)
    }
  }, [])

  const clearCountdown = (): void => {
    if (countdownRef.current !== undefined) {
      window.clearInterval(countdownRef.current)
      countdownRef.current = undefined
    }
  }

  const resetPaste = (): void => {
    setName('')
    setToken('')
    setLogin('')
    setPriority(99)
    setManual(false)
    setShowToken(false)
    setError(undefined)
    setSubmitting(false)
  }

  const resetDevice = (): void => {
    clearCountdown()
    setFlowState('idle')
    setDeviceStart(undefined)
    setSecondsLeft(0)
    setCopiedCode(false)
    setCopiedLink(false)
  }

  const close = (): void => {
    if (submitting) return
    resetPaste()
    resetDevice()
    onClose()
  }

  const startCountdown = (expiresIn: number): void => {
    clearCountdown()
    setSecondsLeft(expiresIn)
    countdownRef.current = window.setInterval(() => {
      setSecondsLeft((current) => {
        if (current <= 1) {
          clearCountdown()
          return 0
        }
        return current - 1
      })
    }, 1000)
  }

  const startDeviceFlow = async (): Promise<void> => {
    const run = flowRunRef.current + 1
    flowRunRef.current = run
    if (openRef.current) setFlowState('starting')
    setError(undefined)
    setDeviceStart(undefined)

    const result = await window.wingman.auth.start()
    if (run !== flowRunRef.current) return
    if (!result.ok) {
      if (openRef.current) {
        setFlowState('error')
        setError(result.error.message)
      }
      return
    }

    setDeviceStart(result.data)
    startCountdown(result.data.expiresIn)
    if (openRef.current) setFlowState('waiting')

    const waitResult = await window.wingman.auth.wait(result.data)
    clearCountdown()

    if (!waitResult.ok) {
      if (run !== flowRunRef.current) return
      if (openRef.current) {
        setFlowState('error')
        setError(waitResult.error.message)
      }
      return
    }

    const added = await window.wingman.accounts.add({
      name: waitResult.data.login ?? 'GitHub account',
      token: waitResult.data.token,
      ...(waitResult.data.login ? { login: waitResult.data.login } : {})
    })
    const message = ipcError(added)
    if (!added.ok || message) {
      if (openRef.current && run === flowRunRef.current) {
        setFlowState('error')
        setError(message ?? 'Could not add account')
      }
      return
    }

    if (openRef.current && run === flowRunRef.current) setFlowState('success')
    onAdded(added.data)
    if (openRef.current && run === flowRunRef.current) {
      window.setTimeout(() => {
        if (openRef.current) close()
      }, 700)
    }
  }

  const copyText = async (
    text: string,
    which: 'code' | 'link'
  ): Promise<void> => {
    await navigator.clipboard.writeText(text)
    if (which === 'code') {
      setCopiedCode(true)
      window.setTimeout(() => setCopiedCode(false), 1400)
    } else {
      setCopiedLink(true)
      window.setTimeout(() => setCopiedLink(false), 1400)
    }
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setError(undefined)
    if (!name.trim()) {
      setError('Account name is required')
      return
    }
    if (!token.trim()) {
      setError('GitHub token is required')
      return
    }

    setSubmitting(true)
    const result: IpcResult<AccountPublic> = await window.wingman.accounts.add({
      name: name.trim(),
      token: token.trim(),
      ...(login.trim() ? { login: login.trim() } : {}),
      priority,
      manual
    })
    setSubmitting(false)

    const message = ipcError(result)
    if (message || !result.ok) {
      setError(message ?? 'Could not add account')
      return
    }
    onAdded(result.data)
    close()
  }

  const formatCountdown = (): string => {
    const minutes = Math.floor(secondsLeft / 60)
    const seconds = secondsLeft % 60
    return `${minutes}:${seconds.toString().padStart(2, '0')}`
  }

  return (
    <Modal
      open={open}
      title="Add account"
      onClose={close}
      busy={submitting}
      footer={
        tab === 'device' ? (
          <>
            <Button variant="secondary" onClick={close}>Cancel</Button>
            {flowState === 'idle' || flowState === 'starting' ? (
              <Button variant="primary" disabled>Starting...</Button>
            ) : flowState === 'waiting' ? (
              <Button variant="primary" disabled>Waiting...</Button>
            ) : flowState === 'success' ? (
              <Button variant="primary" onClick={close}>Done</Button>
            ) : (
              <Button variant="primary" onClick={() => resetDevice()}>Retry</Button>
            )}
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={submitting}>Cancel</Button>
            <Button variant="primary" type="submit" form="paste-account-form" disabled={submitting}>
              {submitting ? 'Adding...' : 'Add account'}
            </Button>
          </>
        )
      }
    >
      <div className="dialog-tabs" role="tablist" aria-label="Add account method">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'device'}
          className={tab === 'device' ? 'dialog-tab dialog-tab--active' : 'dialog-tab'}
          onClick={() => setTab('device')}
        >
          GitHub device flow
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'paste'}
          className={tab === 'paste' ? 'dialog-tab dialog-tab--active' : 'dialog-tab'}
          onClick={() => setTab('paste')}
        >
          Paste token
        </button>
      </div>

      {tab === 'device' ? (
        <div className="device-flow">
          {flowState === 'idle' || flowState === 'starting' ? (
            <div className="device-loading">
              <span className="spinner" />
              <p>Starting GitHub authorization...</p>
            </div>
          ) : flowState === 'waiting' && deviceStart ? (
            <>
              <div className="device-code-card">
                <span className="device-code">{deviceStart.userCode}</span>
                <Button
                  variant="secondary"
                  onClick={() => void copyText(deviceStart.userCode, 'code')}
                >
                  {copiedCode ? 'Copied' : 'Copy code'}
                </Button>
              </div>
              <div className="verification-row">
                <div>
                  <span className="muted">Verification link</span>
                  <strong className="mono">{deviceStart.verificationUri}</strong>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => void copyText(deviceStart.verificationUri, 'link')}
                >
                  {copiedLink ? 'Copied' : 'Copy link'}
                </Button>
              </div>
              <div className="device-status">
                <span className="spinner spinner--small" />
                <span>Waiting for authorization...</span>
                <span className="countdown mono">{formatCountdown()}</span>
              </div>
              <p className="form-hint">Keep this window open.</p>
            </>
          ) : flowState === 'success' ? (
            <div className="device-loading">
              <span className="success-mark" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m5 12 4 4L19 6" />
                </svg>
              </span>
              <p>Account connected</p>
            </div>
          ) : (
            <div className="device-error">
              {error && <div className="inline-error" role="alert">{error}</div>}
            </div>
          )}
        </div>
      ) : (
        <form id="paste-account-form" className="account-form paste-form" onSubmit={submit}>
          {error && <div className="inline-error" role="alert">{error}</div>}
          <label>
            <span>Name</span>
            <input
              className="text-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Personal account"
              autoComplete="off"
              disabled={submitting}
            />
          </label>
          <label>
            <span>GitHub token</span>
            <div className="password-row">
              <input
                className="text-input"
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="gho_... or github_pat_..."
                autoComplete="off"
                disabled={submitting}
              />
              <button
                type="button"
                className="text-button"
                onClick={() => setShowToken((visible) => !visible)}
                disabled={submitting}
              >
                {showToken ? 'Hide' : 'Show'}
              </button>
            </div>
          </label>
          <label>
            <span>Login <em>optional</em></span>
            <input
              className="text-input"
              value={login}
              onChange={(event) => setLogin(event.target.value)}
              placeholder="octocat"
              disabled={submitting}
            />
          </label>
          <div className="form-grid">
            <label>
              <span>Priority</span>
              <input
                className="text-input"
                type="number"
                min={1}
                max={999}
                value={priority}
                onChange={(event) => setPriority(Math.max(1, Number(event.target.value) || 1))}
                disabled={submitting}
              />
            </label>
          </div>
          <label className="check-row">
            <input
              type="checkbox"
              checked={manual}
              onChange={(event) => setManual(event.target.checked)}
              disabled={submitting}
            />
            <span>Manual/main account</span>
          </label>
          <p className="form-hint">
            OAuth tokens (gho_/ghu_) are routable; PATs (github_pat_/ghp_) are stored but cannot call inference.
          </p>
        </form>
      )}
    </Modal>
  )
}
