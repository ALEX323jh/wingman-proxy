import { describe, expect, it } from 'vitest'
import { RequestLogBuffer } from '../src/main/server/requestLog'

describe('RequestLogBuffer', () => {
  it('keeps a ring limit and returns newest entries first', () => {
    let id = 0
    const buffer = new RequestLogBuffer({
      limit: 2,
      id: () => `id-${++id}`
    })

    buffer.record({ endpoint: '/first', model: 'a', status: 200, latencyMs: 1 })
    buffer.record({ endpoint: '/second', model: 'b', status: 200, latencyMs: 2 })
    buffer.record({ endpoint: '/third', model: 'c', status: 503, latencyMs: 3 })

    expect(buffer.list()).toMatchObject([
      { id: 'id-3', endpoint: '/third' },
      { id: 'id-2', endpoint: '/second' }
    ])
  })

  it('uses injected clock and id', () => {
    const buffer = new RequestLogBuffer({
      now: () => Date.UTC(2026, 0, 2),
      id: () => 'fixed-id'
    })

    const entry = buffer.record({
      endpoint: '/v1/chat/completions',
      model: 'gpt-4o',
      status: 200,
      latencyMs: 12
    })

    expect(entry).toMatchObject({
      id: 'fixed-id',
      ts: '2026-01-02T00:00:00.000Z'
    })
  })

  it('supports custom timestamps, list limits, and clear', () => {
    const buffer = new RequestLogBuffer({ limit: 10 })
    buffer.record({
      endpoint: '/v1/messages',
      model: 'claude-3',
      status: 200,
      latencyMs: 5,
      ts: '2026-01-01T00:00:00.000Z'
    })
    buffer.record({
      endpoint: '/v1/messages/count_tokens',
      model: 'claude-3',
      status: 200,
      latencyMs: 2
    })

    expect(buffer.list(1)).toHaveLength(1)
    buffer.clear()
    expect(buffer.list()).toEqual([])
  })
})
