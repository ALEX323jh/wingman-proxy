import { describe, expect, it, vi } from 'vitest'
import { DeviceFlowService } from '../src/main/auth/deviceFlow'
import { WingmanError } from '../src/shared/errors'

const START_URL = 'https://github.com/login/device/code'
const TOKEN_URL = 'https://github.com/login/oauth/access_token'
const USER_URL = 'https://api.github.com/user'
const START = {
  deviceCode: 'device-code',
  userCode: 'user-code',
  verificationUri: 'https://github.com/login/device',
  expiresIn: 600,
  interval: 5
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function responseSequence(responses: Response[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    const response = responses.shift()
    if (!response) throw new Error('Unexpected request')
    return response
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

describe('DeviceFlowService', () => {
  it('starts a device flow and maps the response fields', async () => {
    const { calls, fetchImpl } = responseSequence([
      jsonResponse({
        device_code: 'device-code',
        user_code: 'user-code',
        verification_uri: 'https://github.com/login/device',
        expires_in: 600,
        interval: 5
      })
    ])
    const service = new DeviceFlowService({ fetchImpl })

    await expect(service.start()).resolves.toEqual(START)
    expect(calls[0]?.url).toBe(START_URL)
    expect(calls[0]?.init?.method).toBe('POST')
    expect(calls[0]?.init?.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'wingman'
    })
    const form = new URLSearchParams(String(calls[0]?.init?.body))
    expect(form.get('client_id')).toBe('Iv1.b507a08c87ecfe98')
    expect(form.get('scope')).toBe('read:user')
  })

  it('maps a failed start request to UPSTREAM_ERROR', async () => {
    const { fetchImpl } = responseSequence([jsonResponse({}, 500)])
    const service = new DeviceFlowService({ fetchImpl })

    await expect(service.start()).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
  })

  it('polls through authorization_pending and returns the token and login', async () => {
    const { calls, fetchImpl } = responseSequence([
      jsonResponse({ error: 'authorization_pending' }),
      jsonResponse({ access_token: 'oauth-secret', token_type: 'bearer', scope: 'read:user' }),
      jsonResponse({ login: 'octocat' })
    ])
    const sleep = vi.fn(async () => undefined)
    const service = new DeviceFlowService({
      fetchImpl,
      sleep,
      now: () => 0
    })

    await expect(service.waitForToken(START)).resolves.toEqual({
      token: 'oauth-secret',
      tokenType: 'bearer',
      scope: 'read:user',
      login: 'octocat'
    })
    expect(sleep).toHaveBeenCalledWith(5_000)
    expect(calls.map((call) => call.url)).toEqual([TOKEN_URL, TOKEN_URL, USER_URL])
    const body = new URLSearchParams(String(calls[0]?.init?.body))
    expect(body.get('client_id')).toBe('Iv1.b507a08c87ecfe98')
    expect(body.get('device_code')).toBe('device-code')
    expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code')
  })

  it('increases polling delay after slow_down', async () => {
    const { fetchImpl } = responseSequence([
      jsonResponse({ error: 'slow_down' }),
      jsonResponse({ access_token: 'oauth-secret' }),
      jsonResponse({ login: 'octocat' })
    ])
    const delays: number[] = []
    const service = new DeviceFlowService({
      fetchImpl,
      sleep: async (ms) => {
        delays.push(ms)
      },
      now: () => 0
    })

    await service.waitForToken(START)
    expect(delays).toEqual([5_000, 10_000])
  })

  it('maps expired_token to BAD_REQUEST with reason', async () => {
    const { fetchImpl } = responseSequence([jsonResponse({ error: 'expired_token' })])
    const service = new DeviceFlowService({
      fetchImpl,
      sleep: async () => undefined,
      now: () => 0
    })

    await expect(service.waitForToken(START)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      details: { reason: 'expired_token' }
    })
  })

  it('maps access_denied to UNAUTHORIZED', async () => {
    const { fetchImpl } = responseSequence([jsonResponse({ error: 'access_denied' })])
    const service = new DeviceFlowService({
      fetchImpl,
      sleep: async () => undefined,
      now: () => 0
    })

    await expect(service.waitForToken(START)).rejects.toMatchObject({
      code: 'UNAUTHORIZED'
    })
  })

  it('stops polling when the flow deadline is reached', async () => {
    let now = 0
    let pollCount = 0
    const fetchImpl = vi.fn(async () => {
      pollCount += 1
      return jsonResponse({ error: 'authorization_pending' })
    }) as unknown as typeof fetch
    const service = new DeviceFlowService({
      fetchImpl,
      sleep: async (ms) => {
        now += ms
      },
      now: () => now
    })

    try {
      await service.waitForToken({ ...START, expiresIn: 6, interval: 5 })
      throw new Error('Expected device flow to expire')
    } catch (error) {
      expect(error).toBeInstanceOf(WingmanError)
      expect(error).toMatchObject({
        code: 'BAD_REQUEST',
        details: { reason: 'expired_token' }
      })
    }
    expect(pollCount).toBe(1)
  })

  it('returns the token without login when user lookup fails', async () => {
    const { fetchImpl } = responseSequence([
      jsonResponse({ access_token: 'oauth-secret' }),
      jsonResponse({}, 500)
    ])
    const service = new DeviceFlowService({
      fetchImpl,
      sleep: async () => undefined,
      now: () => 0
    })

    await expect(service.waitForToken(START)).resolves.toEqual({
      token: 'oauth-secret',
      tokenType: 'bearer',
      scope: ''
    })
  })
})
