import { badRequest, unauthorized, upstream } from '../../shared/errors'
import type { Logger } from '../util/logger'

const DEVICE_CODE_URL = 'https://github.com/login/device/code'
const ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token'
const USER_URL = 'https://api.github.com/user'
const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code'

export interface DeviceFlowOptions {
  clientId?: string
  scope?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  logger?: Logger
}

export interface DeviceFlowStart {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

export interface DeviceFlowResult {
  token: string
  tokenType: string
  scope: string
  login?: string
}

interface DeviceCodeResponse {
  device_code?: unknown
  user_code?: unknown
  verification_uri?: unknown
  expires_in?: unknown
  interval?: unknown
}

interface AccessTokenResponse {
  access_token?: unknown
  token_type?: unknown
  scope?: unknown
  error?: unknown
  interval?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class DeviceFlowService {
  private readonly clientId: string
  private readonly scope: string
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private readonly logger?: Logger

  constructor(options: DeviceFlowOptions = {}) {
    this.clientId = options.clientId ?? 'Iv1.b507a08c87ecfe98'
    this.scope = options.scope ?? 'read:user'
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.sleep = options.sleep ?? defaultSleep
    this.now = options.now ?? Date.now
    this.logger = options.logger
  }

  async start(): Promise<DeviceFlowStart> {
    let response: Response
    try {
      response = await this.fetchImpl(DEVICE_CODE_URL, {
        method: 'POST',
        headers: this.headers(),
        body: new URLSearchParams({
          client_id: this.clientId,
          scope: this.scope
        })
      })
    } catch {
      this.logger?.warn('Device flow start request failed')
      throw upstream('Device flow start failed')
    }

    if (!response.ok) {
      this.logger?.warn('Device flow start request failed')
      throw upstream('Device flow start failed', response.status)
    }

    let body: DeviceCodeResponse
    try {
      const parsed: unknown = await response.json()
      if (!isRecord(parsed)) throw new Error('Invalid response')
      body = parsed
    } catch {
      this.logger?.warn('Device flow start response was invalid')
      throw upstream('Device flow start returned an invalid response')
    }

    if (
      typeof body.device_code !== 'string' ||
      typeof body.user_code !== 'string' ||
      typeof body.verification_uri !== 'string' ||
      typeof body.expires_in !== 'number' ||
      !Number.isFinite(body.expires_in) ||
      body.expires_in <= 0 ||
      typeof body.interval !== 'number' ||
      !Number.isFinite(body.interval) ||
      body.interval <= 0
    ) {
      throw upstream('Device flow start returned an invalid response')
    }

    return {
      deviceCode: body.device_code,
      userCode: body.user_code,
      verificationUri: body.verification_uri,
      expiresIn: body.expires_in,
      interval: body.interval
    }
  }

  async waitForToken(start: DeviceFlowStart): Promise<DeviceFlowResult> {
    const deadline = this.now() + start.expiresIn * 1000
    let intervalSec = start.interval

    let polling = true
    while (polling) {
      if (this.now() + intervalSec * 1000 > deadline) {
        throw badRequest('Device flow expired', { reason: 'expired_token' })
      }

      await this.sleep(intervalSec * 1000)

      let response: Response
      try {
        response = await this.fetchImpl(ACCESS_TOKEN_URL, {
          method: 'POST',
          headers: this.headers(),
          body: new URLSearchParams({
            client_id: this.clientId,
            device_code: start.deviceCode,
            grant_type: DEVICE_GRANT_TYPE
          })
        })
      } catch {
        this.logger?.warn('Device flow token request failed')
        throw upstream('Device flow token request failed')
      }

      if (!response.ok) {
        this.logger?.warn('Device flow token request failed')
        throw upstream('Device flow token request failed', response.status)
      }

      let body: AccessTokenResponse
      try {
        const parsed: unknown = await response.json()
        if (!isRecord(parsed)) throw new Error('Invalid response')
        body = parsed
      } catch {
        this.logger?.warn('Device flow token response was invalid')
        throw upstream('Device flow token request failed')
      }

      if (typeof body.access_token === 'string') {
        polling = false
        return this.createResult(body.access_token, body)
      }

      if (body.error === 'authorization_pending') continue
      if (body.error === 'slow_down') {
        intervalSec =
          typeof body.interval === 'number' && Number.isFinite(body.interval)
            ? body.interval
            : intervalSec + 5
        continue
      }
      if (body.error === 'expired_token') {
        throw badRequest('Device flow expired', { reason: 'expired_token' })
      }
      if (body.error === 'access_denied') {
        throw unauthorized('Device flow denied', { reason: 'access_denied' })
      }
      if (typeof body.error === 'string') {
        throw upstream('Device flow failed', undefined, { error: body.error })
      }

      throw upstream('Device flow failed')
    }

    throw upstream('Device flow failed')
  }

  private async createResult(
    token: string,
    body: AccessTokenResponse
  ): Promise<DeviceFlowResult> {
    const result: DeviceFlowResult = {
      token,
      tokenType: typeof body.token_type === 'string' ? body.token_type : 'bearer',
      scope: typeof body.scope === 'string' ? body.scope : ''
    }

    try {
      const response = await this.fetchImpl(USER_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': 'wingman'
        }
      })
      if (!response.ok) return result

      const user: unknown = await response.json()
      if (isRecord(user) && typeof user.login === 'string') {
        return { ...result, login: user.login }
      }
    } catch {
      this.logger?.warn('Could not fetch GitHub login after device authorization')
    }

    return result
  }

  private headers(): Record<string, string> {
    return {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'wingman'
    }
  }
}
