import { randomUUID } from 'node:crypto'
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ContentBlock,
  MessagesRequest,
  MessagesResponse,
  StreamEvent
} from '../../shared/protocol'

interface AnthropicToolDefinition {
  name: string
  description?: string
  input_schema: unknown
}

interface AnthropicToolChoice {
  type?: unknown
  name?: unknown
}

interface StreamingToolCall {
  index?: unknown
  id?: unknown
  function?: {
    name?: unknown
    arguments?: unknown
  }
}

function textContent(blocks: ContentBlock[]): string {
  return blocks
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

function toolResultContent(content: string | ContentBlock[]): string {
  return typeof content === 'string' ? content : textContent(content)
}

function mapToolChoice(choice: unknown): unknown {
  if (typeof choice !== 'object' || choice === null || Array.isArray(choice)) return undefined

  const toolChoice = choice as AnthropicToolChoice
  if (toolChoice.type === 'auto') return 'auto'
  if (toolChoice.type === 'any') return 'required'
  if (toolChoice.type === 'none') return 'none'
  if (toolChoice.type === 'tool' && typeof toolChoice.name === 'string') {
    return { type: 'function', function: { name: toolChoice.name } }
  }
  return undefined
}

function mapTools(tools: unknown[] | undefined): unknown[] | undefined {
  if (!tools) return undefined
  return tools.map((tool) => {
    if (typeof tool !== 'object' || tool === null || Array.isArray(tool)) return tool
    const definition = tool as AnthropicToolDefinition
    return {
      type: 'function',
      function: {
        name: definition.name,
        ...(definition.description === undefined ? {} : { description: definition.description }),
        parameters: definition.input_schema
      }
    }
  })
}

export function anthropicToChat(req: MessagesRequest): ChatCompletionRequest {
  const messages: ChatCompletionRequest['messages'] = []

  if (typeof req.system === 'string') {
    messages.push({ role: 'system', content: req.system })
  } else if (req.system) {
    messages.push({ role: 'system', content: textContent(req.system) })
  }

  for (const message of req.messages) {
    if (typeof message.content === 'string') {
      messages.push({ role: message.role, content: message.content })
      continue
    }

    if (message.role === 'assistant') {
      const text = textContent(message.content)
      const toolCalls = message.content
        .filter((block): block is Extract<ContentBlock, { type: 'tool_use' }> => block.type === 'tool_use')
        .map((block) => ({
          id: block.id,
          type: 'function' as const,
          function: {
            name: block.name,
            arguments: JSON.stringify(block.input)
          }
        }))

      messages.push({
        role: 'assistant',
        content: text || null,
        ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls })
      })
      continue
    }

    const text = textContent(message.content)
    if (text) messages.push({ role: 'user', content: text })

    for (const block of message.content) {
      if (block.type === 'tool_result') {
        messages.push({
          role: 'tool',
          tool_call_id: block.tool_use_id,
          content: toolResultContent(block.content)
        })
      }
    }
  }

  const choice = mapToolChoice(req.tool_choice)
  return {
    model: req.model,
    messages,
    max_tokens: req.max_tokens,
    ...(req.temperature === undefined ? {} : { temperature: req.temperature }),
    ...(req.top_p === undefined ? {} : { top_p: req.top_p }),
    ...(req.stop_sequences === undefined ? {} : { stop: req.stop_sequences }),
    ...(req.stream === undefined ? {} : { stream: req.stream }),
    ...(req.tools === undefined ? {} : { tools: mapTools(req.tools) }),
    ...(choice === undefined ? {} : { tool_choice: choice })
  }
}

function stopReason(reason: string | null): string {
  if (reason === 'stop' || reason === 'content_filter') return 'end_turn'
  if (reason === 'length') return 'max_tokens'
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool_use'
  return 'end_turn'
}

export function chatToAnthropic(
  resp: ChatCompletionResponse,
  model?: string
): MessagesResponse {
  const choice = resp.choices[0]
  const content: ContentBlock[] = []
  const text = choice?.message.content
  if (typeof text === 'string' && text.length > 0) {
    content.push({ type: 'text', text })
  }

  for (const call of choice?.message.tool_calls ?? []) {
    let input: unknown
    try {
      input = JSON.parse(call.function.arguments) ?? {}
    } catch {
      input = {}
    }
    content.push({
      type: 'tool_use',
      id: call.id,
      name: call.function.name,
      input
    })
  }

  return {
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    content,
    model: model ?? resp.model,
    stop_reason: stopReason(choice?.finish_reason ?? null),
    stop_sequence: null,
    usage: {
      input_tokens: resp.usage?.prompt_tokens ?? 0,
      output_tokens: resp.usage?.completion_tokens ?? 0
    }
  }
}

interface OpenBlock {
  index: number
  type: 'text' | 'tool'
}

interface OpenToolBlock extends OpenBlock {
  type: 'tool'
  id: string
  name: string
}

export class AnthropicStreamTranslator {
  private readonly model: string
  private readonly idFactory: () => string
  private readonly messageId: string
  private started = false
  private finished = false
  private nextBlockIndex = 0
  private textBlock: OpenBlock | undefined
  private readonly toolBlocks = new Map<number, OpenToolBlock>()
  private readonly openBlocks = new Map<number, OpenBlock>()

  constructor(model: string, idFactory: () => string = randomUUID) {
    this.model = model
    this.idFactory = idFactory
    this.messageId = `msg_${this.idFactory()}`
  }

  push(chunk: ChatCompletionChunk): StreamEvent[] {
    if (this.finished) return []

    const events: StreamEvent[] = []
    if (!this.started) {
      this.started = true
      events.push({
        type: 'message_start',
        message: {
          id: this.messageId,
          type: 'message',
          role: 'assistant',
          content: [],
          model: this.model,
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: chunk.usage?.prompt_tokens ?? 0,
            output_tokens: 0
          }
        }
      })
    }

    for (const choice of chunk.choices) {
      const delta = choice.delta
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        if (!this.textBlock) {
          this.textBlock = { index: this.nextBlockIndex++, type: 'text' }
          this.openBlocks.set(this.textBlock.index, this.textBlock)
          events.push({
            type: 'content_block_start',
            index: this.textBlock.index,
            content_block: { type: 'text', text: '' }
          })
        }
        events.push({
          type: 'content_block_delta',
          index: this.textBlock.index,
          delta: { type: 'text_delta', text: delta.content }
        })
      }

      for (const toolCall of (delta.tool_calls ?? []) as StreamingToolCall[]) {
        if (typeof toolCall.index !== 'number' || !Number.isInteger(toolCall.index)) continue
        let openTool = this.toolBlocks.get(toolCall.index)
        if (!openTool) {
          openTool = {
            index: this.nextBlockIndex++,
            type: 'tool',
            id: typeof toolCall.id === 'string' ? toolCall.id : this.idFactory(),
            name:
              typeof toolCall.function?.name === 'string'
                ? toolCall.function.name
                : ''
          }
          this.toolBlocks.set(toolCall.index, openTool)
          this.openBlocks.set(openTool.index, openTool)
          events.push({
            type: 'content_block_start',
            index: openTool.index,
            content_block: {
              type: 'tool_use',
              id: openTool.id,
              name: openTool.name,
              input: {}
            }
          })
        }

        if (typeof toolCall.function?.arguments === 'string') {
          events.push({
            type: 'content_block_delta',
            index: openTool.index,
            delta: {
              type: 'input_json_delta',
              partial_json: toolCall.function.arguments
            }
          })
        }
      }

      if (choice.finish_reason !== null) {
        events.push(...this.finish(stopReason(choice.finish_reason), chunk.usage?.completion_tokens ?? 0))
        break
      }
    }

    return events
  }

  end(): StreamEvent[] {
    if (this.finished) return []
    if (!this.started) {
      this.started = true
      return [
        {
          type: 'message_start',
          message: {
            id: this.messageId,
            type: 'message',
            role: 'assistant',
            content: [],
            model: this.model,
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        },
        ...this.finish('end_turn', 0)
      ]
    }
    return this.finish('end_turn', 0)
  }

  private finish(reason: string, outputTokens: number): StreamEvent[] {
    if (this.finished) return []
    this.finished = true

    const events: StreamEvent[] = []
    for (const block of this.openBlocks.values()) {
      events.push({ type: 'content_block_stop', index: block.index })
    }
    this.openBlocks.clear()
    this.textBlock = undefined
    this.toolBlocks.clear()
    events.push(
      {
        type: 'message_delta',
        delta: { stop_reason: reason, stop_sequence: null },
        usage: { output_tokens: outputTokens }
      },
      { type: 'message_stop' }
    )
    return events
  }
}
