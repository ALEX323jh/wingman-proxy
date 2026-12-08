import { describe, expect, it, vi } from 'vitest'
import type { ChatCompletionChunk } from '../src/shared/protocol'
import { rateLimited } from '../src/shared/errors'
import { chatToResponses, responsesToChat } from '../src/main/translate/responses'
import { createResponsesServer } from '../src/main/server/responses'

function chunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
): ChatCompletionChunk {
  return {
    id: 'chat-test',
    object: 'chat.completion.chunk',
    created: 123,
    model: 'gpt-test',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {})
  } as ChatCompletionChunk
}

function selection(id: string) {
  return {
    account: {
      id,
      name: `Account ${id}`,
      token: `token-${id}`,
      priority: 1,
      enabled: true,
      manual: false,
      thresholdPercent: 20,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      status: 'healthy' as const
    },
    quota: {},
    remainingPercent: 100,
    warned: false
  }
}

function dependencies(options?: {
  gatewayKey?: string
  selections?: string[]
  responses?: ChatCompletionChunk[][]
}) {
  const selections = [...(options?.selections ?? ['a'])]
  let selectionIndex = 0
  let responseIndex = 0
  const excluded: string[][] = []
  const select = vi.fn(async (args?: { excludeAccountIds?: string[] }) => {
    excluded.push(args?.excludeAccountIds ?? [])
    const id = selections[selectionIndex++]
    if (!id) throw new Error('No fake selection')
    return selection(id)
  })
  const chatCompletionsStream = vi.fn(async function* () {
    const chunks = options?.responses?.[responseIndex++] ?? [
      chunk({ content: 'Hello' }),
      chunk({}, 'stop', { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 })
    ]
    for (const value of chunks) yield value
  })
  const report429 = vi.fn()
  const reportSuccess = vi.fn()
  const recordRequest = vi.fn()
  return {
    router: { select, report429, reportSuccess, recordRequest },
    client: { chatCompletionsStream },
    gatewayKey: options?.gatewayKey,
    spies: { select, chatCompletionsStream, report429, reportSuccess, recordRequest, excluded }
  }
}

describe('Responses translation', () => {
  it('converts instructions, messages, tools, calls and limits to Chat Completions', () => {
    const chat = responsesToChat({
      model: 'gpt-test',
      instructions: [{ type: 'input_text', text: 'Be concise' }, { text: 'Be kind' }],
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] },
        { type: 'message', role: 'assistant', content: 'Working' },
        { type: 'function_call', call_id: 'call-1', name: 'lookup', arguments: '{"q":1}' },
        { type: 'function_call_output', call_id: 'call-1', output: [{ type: 'output_text', text: 'done' }] }
      ],
      max_output_tokens: 90,
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object' } }],
      tool_choice: { type: 'function', name: 'lookup' }
    })
    expect(chat.messages).toEqual([
      { role: 'system', content: 'Be concise\nBe kind' },
      { role: 'user', content: 'Hi' },
      {
        role: 'assistant',
        content: 'Working',
        tool_calls: [{
          id: 'call-1',
          type: 'function',
          function: { name: 'lookup', arguments: '{"q":1}' }
        }]
      },
      { role: 'tool', tool_call_id: 'call-1', content: 'done' }
    ])
    expect(chat).toMatchObject({
      max_tokens: 90,
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
      tool_choice: { type: 'function', function: { name: 'lookup' } }
    })
  })

  it('filters unsupported tools and tools without names', () => {
    const chat = responsesToChat({
      model: 'gpt-test',
      input: 'Use a tool',
      tools: [
        {
          type: 'function',
          name: 'shell',
          description: 'Run a command',
          parameters: { type: 'object' }
        },
        { type: 'namespace', name: 'multi_agent_v1' },
        { type: 'web_search' },
        { type: 'function', name: '   ' },
        { type: 'custom', name: 'custom_tool' }
      ]
    })

    expect(chat.tools).toEqual([{
      type: 'function',
      function: {
        name: 'shell',
        description: 'Run a command',
        parameters: { type: 'object' }
      }
    }])
    expect((chat.tools as Array<{
      type: string
      function: { name: string }
    }> | undefined)?.every((tool) =>
      tool.type === 'function' &&
      typeof tool.function.name === 'string' &&
      tool.function.name.trim() !== ''
    )).toBe(true)
  })

  it('maps text and usage to a completed Responses object', () => {
    const result = chatToResponses(
      { model: 'gpt-test', input: 'Hi' },
      {
        id: 'chat-id',
        object: 'chat.completion',
        created: 123,
        model: 'gpt-test',
        choices: [{
          index: 0,
          message: { role: 'assistant', content: 'Hello' },
          finish_reason: 'stop'
        }],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 }
      },
      { now: () => 123000, idFactory: () => 'fixed' }
    )
    expect(result).toMatchObject({
      id: 'resp_fixed',
      object: 'response',
      status: 'completed',
      output_text: 'Hello',
      usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17 },
      output: [{
        id: 'msg_fixed',
        type: 'message',
        content: [{ type: 'output_text', text: 'Hello' }]
      }]
    })
  })

  it('maps tool calls and length finish reasons to incomplete output', () => {
    const result = chatToResponses(
      { model: 'gpt-test', input: 'run' },
      {
        id: 'chat-id',
        object: 'chat.completion',
        created: 123,
        model: 'gpt-test',
        choices: [{
          index: 0,
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{
              id: 'call-id',
              type: 'function',
              function: { name: 'run', arguments: '{"x":1}' }
            }]
          },
          finish_reason: 'length'
        }]
      },
      { idFactory: () => 'fixed' }
    )
    expect(result).toMatchObject({
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [{
        type: 'function_call',
        call_id: 'call-id',
        name: 'run',
        arguments: '{"x":1}'
      }]
    })
  })
})

describe('Responses route', () => {
  it('requires gateway auth and accepts a valid key', async () => {
    const deps = dependencies({ gatewayKey: 'secret' })
    const app = createResponsesServer(deps)
    try {
      const missing = await app.inject({
        method: 'POST',
        url: '/v1/responses',
        payload: { model: 'gpt-test', input: 'Hi' }
      })
      expect(missing.statusCode).toBe(401)
      expect(missing.json()).toMatchObject({
        error: { type: 'authentication_error', message: 'Invalid gateway key' }
      })
      const invalid = await app.inject({
        method: 'POST',
        url: '/v1/responses',
        headers: { authorization: 'Bearer wrong' },
        payload: { model: 'gpt-test', input: 'Hi' }
      })
      expect(invalid.statusCode).toBe(401)
      const valid = await app.inject({
        method: 'POST',
        url: '/v1/responses',
        headers: { 'x-api-key': 'secret' },
        payload: { model: 'gpt-test', input: 'Hi' }
      })
      expect(valid.statusCode).toBe(200)
    } finally {
      await app.close()
    }
  })

  it('streams text with Responses events and no Chat sentinel', async () => {
    const deps = dependencies({
      responses: [[
        chunk({ content: 'Hel' }),
        chunk({ content: 'lo' }),
        chunk({}, 'stop', { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 })
      ]]
    })
    const app = createResponsesServer(deps)
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/responses',
        payload: { model: 'gpt-test', input: 'Hi', stream: true }
      })
      expect(response.statusCode).toBe(200)
      expect(response.body).toContain('event: response.created')
      expect(response.body).toContain('event: response.output_text.delta')
      expect(response.body).toContain('event: response.completed')
      expect(response.body).not.toContain('[DONE]')
      const events = response.body.split('\n\n').filter(Boolean).map((frame) => {
        const data = frame.split('\n').find((line) => line.startsWith('data: '))
        return data ? JSON.parse(data.slice(6)) as Record<string, unknown> : {}
      })
      const deltas = events
        .filter((event) => event.type === 'response.output_text.delta')
        .map((event) => event.delta)
      expect(deltas.join('')).toBe('Hello')
    } finally {
      await app.close()
    }
  })

  it('streams function arguments and closes the function item', async () => {
    const deps = dependencies({
      responses: [[
        chunk({
          tool_calls: [{
            index: 0,
            id: 'call-stream',
            type: 'function',
            function: { name: 'lookup', arguments: '{"x":' }
          }]
        }),
        chunk({
          tool_calls: [{
            index: 0,
            function: { arguments: '1}' }
          }]
        }, 'tool_calls')
      ]]
    })
    const app = createResponsesServer(deps)
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/responses',
        payload: { model: 'gpt-test', input: 'run', stream: true }
      })
      expect(response.body).toContain('event: response.function_call_arguments.delta')
      expect(response.body).toContain('event: response.function_call_arguments.done')
      expect(response.body).toContain('event: response.output_item.done')
    } finally {
      await app.close()
    }
  })

  it('retries a rate-limited account before responding', async () => {
    const deps = dependencies({
      selections: ['a', 'b'],
      responses: [[], [chunk({ content: 'ok' }), chunk({}, 'stop')]]
    })
    deps.client.chatCompletionsStream.mockImplementationOnce(async function* () {
      throw rateLimited('Too many requests')
      yield chunk({})
    })
    const app = createResponsesServer(deps)
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/responses',
        payload: { model: 'gpt-test', input: 'Hi' }
      })
      expect(response.statusCode).toBe(200)
      expect(deps.spies.report429).toHaveBeenCalledWith('a')
      expect(deps.spies.select).toHaveBeenNthCalledWith(2, { excludeAccountIds: ['a'] })
    } finally {
      await app.close()
    }
  })
})
