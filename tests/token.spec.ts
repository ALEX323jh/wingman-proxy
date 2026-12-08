import { describe, expect, it, vi } from 'vitest'
import { WingmanError } from '../src/shared/errors'
import {
  classifyGithubToken,
  CopilotTokenService
} from '../src/main/copilot/token'

interface FakeResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

function fakeFetch(response: FakeResponse, calls: Array<{ url: string; init?: RequestInit }>) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    return response
  }) as unknown as typeof fetch
}

describe('CopilotTokenService', () => {
  it('classifies GitHub token kinds', () => {
    expect(classifyGithubToken('gho_x')).toBe('oauth')
    expect(classifyGithubToken('ghu_x')).toBe('oauth')
    expect(classifyGithubToken('github_pat_x')).toBe('pat')
    expect(classifyGithubToken('ghp_x')).toBe('pat')
    expect(classifyGithubToken('abc')).toBe('unknown')
  })

  it('discovers the API host for an OAuth token', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = fakeFetch(
      {
        ok: true,
        status: 200,
        json: async () => ({
          endpoints: { api: 'https://api.individual.githubcopilot.com' },
          copilot_plan: 'individual',
          access_type_sku: 'free_limited_copilot'
        })
      },
      calls
    )
    const githubToken = 'gho_x'
    const service = new CopilotTokenService({ fetchImpl, now: () => 1_000, ttlMs: 60_000 })

    await expect(service.getToken(githubToken)).resolves.toEqual({
      token: githubToken,
      expiresAt: 61_000,
      apiBase: 'https://api.individual.githubcopilot.com',
      kind: 'oauth',
      plan: 'individual',
      sku: 'free_limited_copilot'
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.github.com/copilot_internal/user')
    expect(calls[0]?.init?.method).toBe('GET')
    expect(calls[0]?.init?.body).toBeUndefined()
    expect(calls[0]?.init?.headers).toEqual({
      Authorization: 'token gho_x',
      Accept: 'application/json',
      'User-Agent': 'GitHubCopilotChat/0.26.0',
      'Copilot-Integration-Id': 'vscode-chat',
      'Editor-Version': 'vscode/1.104.0',
      'Editor-Plugin-Version': 'copilot-chat/0.26.0'
    })
  })

  it('falls back to the default API base', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = fakeFetch(
      {
        ok: true,
        status: 200,
        json: async () => ({})
      },
      calls
    )
    const service = new CopilotTokenService({ fetchImpl, now: () => 1_000 })

    await expect(service.getToken('ghp_x')).resolves.toMatchObject({
      token: 'ghp_x',
      apiBase: 'https://api.githubcopilot.com',
      kind: 'pat'
    })
  })

  it('classifies a PAT token', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = fakeFetch(
      {
        ok: true,
        status: 200,
        json: async () => ({ endpoints: { api: 'https://api.example.test' } })
      },
      calls
    )
    const service = new CopilotTokenService({ fetchImpl })

    await expect(service.getToken('github_pat_x')).resolves.toMatchObject({ kind: 'pat' })
  })

  it('caches entries until the TTL expires', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = fakeFetch(
      {
        ok: true,
        status: 200,
        json: async () => ({ endpoints: { api: 'https://api.example.test' } })
      },
      calls
    )
    let now = 1_000
    const service = new CopilotTokenService({
      fetchImpl,
      now: () => now,
      ttlMs: 60_000
    })

    await service.getToken('gho_one')
    await service.getToken('gho_one')
    expect(calls).toHaveLength(1)

    now = 61_001
    await service.getToken('gho_one')
    expect(calls).toHaveLength(2)
  })

  it('invalidate forces a refetch', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = fakeFetch(
      {
        ok: true,
        status: 200,
        json: async () => ({})
      },
      calls
    )
    const service = new CopilotTokenService({ fetchImpl, now: () => 1_000 })

    await service.getToken('gho_one')
    service.invalidate('gho_one')
    await service.getToken('gho_one')
    expect(calls).toHaveLength(2)
  })

  it.each([
    [401, 'UNAUTHORIZED'],
    [403, 'UNAUTHORIZED'],
    [429, 'RATE_LIMITED'],
    [500, 'UPSTREAM_ERROR']
  ])('maps HTTP %i to %s', async (status, code) => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = fakeFetch({ ok: false, status, json: async () => ({}) }, calls)
    const service = new CopilotTokenService({ fetchImpl })

    await expect(service.getToken('gho_x')).rejects.toMatchObject({ code })
  })

  it('maps a network throw to UPSTREAM_ERROR', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down')
    }) as unknown as typeof fetch
    const service = new CopilotTokenService({ fetchImpl })

    try {
      await service.getToken('gho_x')
      throw new Error('Expected getToken to reject')
    } catch (error) {
      expect(error).toBeInstanceOf(WingmanError)
      expect(error).toMatchObject({ code: 'UPSTREAM_ERROR' })
    }
  })

  it('maps invalid JSON to UPSTREAM_ERROR', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = fakeFetch(
      {
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('invalid json')
        }
      },
      calls
    )
    const service = new CopilotTokenService({ fetchImpl })

    await expect(service.getToken('gho_x')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
  })
})
