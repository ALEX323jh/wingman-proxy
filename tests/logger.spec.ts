import { describe, expect, it } from 'vitest'
import { createLogger } from '../src/main/util/logger'

describe('structured logger', () => {
  it('redacts secrets in messages, nested metadata, and arrays', () => {
    const lines: string[] = []
    const logger = createLogger({ level: 'debug', sink: (line) => lines.push(line) })

    logger.info('Bearer secret-token ghp_abc123 tid=private-id', {
      account: {
        token: 'private-token',
        nested: ['github_pat_secret_value', { authorization: 'Bearer another-secret' }]
      },
      gatewayKey: 'private-gateway-key',
      note: 'tid=another-id'
    })

    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
    expect(entry.msg).toBe('Bearer *** *** tid=***')
    expect(entry.account).toEqual({
      token: '***',
      nested: ['***', { authorization: '***' }]
    })
    expect(entry.gatewayKey).toBe('***')
    expect(entry.note).toBe('tid=***')
  })

  it('filters messages below the configured level and emits structured lines', () => {
    const lines: string[] = []
    const logger = createLogger({ level: 'warn', sink: (line) => lines.push(line) })

    logger.debug('hidden')
    logger.info('also hidden')
    logger.warn('visible', { requestId: 'req-1' })
    logger.error('failure')

    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      level: 'warn',
      msg: 'visible',
      requestId: 'req-1'
    })
    expect(JSON.parse(lines[1] ?? '{}')).toMatchObject({
      level: 'error',
      msg: 'failure'
    })
  })
})
