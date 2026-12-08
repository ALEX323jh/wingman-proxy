import { describe, expect, it, vi } from 'vitest'
import {
  anthropicToChat,
  AnthropicStreamTranslator,
  chatToAnthropic
} from '../src/main/translate/anthropic'
import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
  MessagesRequest
} from '../src/shared/protocol'

describe('Anthropic/OpenAI translation', () => {
  it('maps system and user text plus common request settings', () => {
    const request: MessagesRequest = {
      model: 'claude-3',
      max_tokens: 200,
      system: [{ type: 'text', text: 'Be helpful' }, { type: 'text', text: 'Be brief' }],
      messages: [{ role: 'user', content: 'Hello' }],
      temperature: 0.4,
      top_p: 0.9,
      stop_sequences: ['END'],
      stream: true
    }

    expect(anthropicToChat(request)).toEqual({
      model: 'claude-3',
      messages: [
        { role: 'system', content: 'Be helpful\nBe brief' },
        { role: 'user', content: 'Hello' }
      ],
      max_tokens: 200,
      temperature: 0.4,
      top_p: 0.9,
      stop: ['END'],
      stream: true
    })
  })

  it('maps assistant tool use and user tool results', () => {
    const request: MessagesRequest = {
      model: 'claude-3',
      max_tokens: 200,
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Searching' },
            { type: 'tool_use', id: 'call-1', name: 'search', input: { q: 'news' } }
          ]
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Result' },
            { type: 'tool_result', tool_use_id: 'call-1', content: [{ type: 'text', text: 'Found it' }] }
          ]
        }
      ]
    }

    expect(anthropicToChat(request).messages).toEqual([
      {
        role: 'assistant',
        content: 'Searching',
        tool_calls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'search', arguments: '{"q":"news"}' }
          }
        ]
      },
      { role: 'user', content: 'Result' },
      { role: 'tool', tool_call_id: 'call-1', content: 'Found it' }
    ])
  })

  it('maps Anthropic tools and tool choices', () => {
    const base: MessagesRequest = {
      model: 'claude-3',
      max_tokens: 100,
      messages: [],
      tools: [{ name: 'lookup', description: 'Find things', input_schema: { type: 'object' } }]
    }
    expect(anthropicToChat({ ...base, tool_choice: { type: 'auto' } })).toMatchObject({
      tools: [
        {
          type: 'function',
          function: {
            name: 'lookup',
            description: 'Find things',
            parameters: { type: 'object' }
          }
        }
      ],
      tool_choice: 'auto'
    })
    expect(anthropicToChat({ ...base, tool_choice: { type: 'any' } }).tool_choice).toBe('required')
    expect(anthropicToChat({ ...base, tool_choice: { type: 'tool', name: 'lookup' } }).tool_choice).toEqual({
      type: 'function',
      function: { name: 'lookup' }
    })
    expect(anthropicToChat({ ...base, tool_choice: { type: 'none' } }).tool_choice).toBe('none')
  })

  it('maps chat text, tool calls, stop reason, and usage to a Messages response', () => {
    const response: ChatCompletionResponse = {
      id: 'chat-1',
      object: 'chat.completion',
      created: 100,
      model: 'gpt-4o',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: 'Answer',
            tool_calls: [
              {
                id: 'call-1',
                type: 'function',
                function: { name: 'lookup', arguments: '{"id":7}' }
              }
            ]
          },
          finish_reason: 'tool_calls'
        }
      ],
      usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 }
    }

    expect(chatToAnthropic(response, 'claude-3')).toMatchObject({
      id: expect.stringMatching(/^msg_/),
      type: 'message',
      role: 'assistant',
      model: 'claude-3',
      content: [
        { type: 'text', text: 'Answer' },
        { type: 'tool_use', id: 'call-1', name: 'lookup', input: { id: 7 } }
      ],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 6 }
    })
  })

  it('translates text stream chunks to ordered Anthropic events', () => {
    const translator = new AnthropicStreamTranslator('claude-3', () => 'fixed-id')
    const first: ChatCompletionChunk = {
      id: 'chat-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'gpt-4o',
      choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }],
      usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 }
    }
    const finish: ChatCompletionChunk = {
      ...first,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
    }

    expect(translator.push(first)).toEqual([
      {
        type: 'message_start',
        message: {
          id: 'msg_fixed-id',
          type: 'message',
          role: 'assistant',
          content: [],
          model: 'claude-3',
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 0 }
        }
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' }
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Hello' }
      }
    ])
    expect(translator.push(finish)).toEqual([
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 0 }
      },
      { type: 'message_stop' }
    ])
    expect(translator.end()).toEqual([])
  })

  it('translates tool argument fragments and finishes length as max_tokens', () => {
    const idFactory = vi.fn(() => 'fixed-id')
    const translator = new AnthropicStreamTranslator('claude-3', idFactory)
    const makeChunk = (toolCalls: unknown[], finishReason: string | null = null): ChatCompletionChunk => ({
      id: 'chat-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'gpt-4o',
      choices: [
        {
          index: 0,
          delta: { tool_calls: toolCalls } as ChatCompletionChunk['choices'][number]['delta'],
          finish_reason: finishReason
        }
      ]
    })

    const first = translator.push(
      makeChunk([{ index: 0, id: 'call-1', function: { name: 'lookup', arguments: '{"q":' } }])
    )
    const next = translator.push(
      makeChunk([{ index: 0, function: { arguments: '"weather"}' } }], 'length')
    )

    expect(first.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta'
    ])
    expect(first[1]).toMatchObject({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'call-1', name: 'lookup', input: {} }
    })
    expect(first[2]).toMatchObject({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"q":' }
    })
    expect(next).toEqual([
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '"weather"}' }
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'max_tokens', stop_sequence: null },
        usage: { output_tokens: 0 }
      },
      { type: 'message_stop' }
    ])
  })
})
