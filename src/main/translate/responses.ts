import { randomUUID } from 'node:crypto'
import { badRequest } from '../../shared/errors'
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
  ChatToolCall
} from '../../shared/protocol'
import { isRecord } from '../../shared/protocol'

export interface ResponsesRequest {
  model: string
  instructions?: unknown
  input: string | unknown[]
  stream?: boolean
  tools?: Array<{
    type: string
    name?: string
    description?: string
    parameters?: unknown
    strict?: boolean
  }>
  tool_choice?: unknown
  parallel_tool_calls?: boolean
  temperature?: number
  top_p?: number
  max_output_tokens?: number
  reasoning?: unknown
  text?: unknown
  store?: boolean
  include?: string[]
  prompt_cache_key?: string
  previous_response_id?: string | null
  metadata?: unknown
  user?: string | null
  [key: string]: unknown
}

export function isResponsesRequest(value: unknown): value is ResponsesRequest {
  return (
    isRecord(value) &&
    typeof value.model === 'string' &&
    (typeof value.input === 'string' || Array.isArray(value.input))
  )
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  const result = JSON.stringify(value)
  return result === undefined ? '' : result
}

function textParts(value: unknown, allowNonText: boolean): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) {
    if (allowNonText) return stringify(value)
    throw badRequest('Images and non-text Responses input are not supported yet')
  }

  const text: string[] = []
  for (const part of value) {
    if (typeof part === 'string') {
      text.push(part)
    } else if (isRecord(part) && typeof part.text === 'string' &&
      (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text')) {
      text.push(part.text)
    } else if (!allowNonText) {
      throw badRequest('Images and non-text Responses input are not supported yet')
    }
  }
  return text.join('')
}

function instructionsText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part
        return isRecord(part) && typeof part.text === 'string' ? part.text : ''
      })
      .filter((part) => part.length > 0)
      .join('\n')
  }
  return ''
}

function functionCallId(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value : `call_${randomUUID()}`
}

export function responsesToChat(request: ResponsesRequest): ChatCompletionRequest {
  const messages: ChatMessage[] = []
  if (request.instructions !== undefined) {
    messages.push({ role: 'system', content: instructionsText(request.instructions) })
  }

  if (typeof request.input === 'string') {
    messages.push({ role: 'user', content: request.input })
  } else {
    for (const item of request.input) {
      if (!isRecord(item) || item.type === 'reasoning') continue

      if (item.type === 'function_call') {
        const previous = messages[messages.length - 1]
        const call: ChatToolCall = {
          id: functionCallId(item.call_id),
          type: 'function',
          function: {
            name: typeof item.name === 'string' ? item.name : '',
            arguments: stringify(item.arguments ?? '')
          }
        }
        if (previous?.role === 'assistant') {
          previous.tool_calls = [...(previous.tool_calls ?? []), call]
          if (previous.content === '') previous.content = null
        } else {
          messages.push({ role: 'assistant', content: null, tool_calls: [call] })
        }
        continue
      }

      if (item.type === 'function_call_output') {
        const output = Array.isArray(item.output)
          ? textParts(item.output, true)
          : typeof item.output === 'string'
            ? item.output
            : stringify(item.output)
        messages.push({
          role: 'tool',
          tool_call_id: functionCallId(item.call_id),
          content: output
        })
        continue
      }

      const role = item.role
      if (
        (item.type === 'message' || item.type === undefined) &&
        (role === 'user' || role === 'assistant' || role === 'system' || role === 'developer')
      ) {
        const content = textParts(item.content, false)
        messages.push({
          role: role === 'developer' ? 'system' : role,
          content
        })
      }
    }
  }

  const tools = request.tools
    ?.filter((tool) =>
      tool.type === 'function' &&
      typeof tool.name === 'string' &&
      tool.name.trim() !== ''
    )
    .map((tool) => ({
      type: 'function',
      function: {
        name: tool.name as string,
        ...(tool.description === undefined ? {} : { description: tool.description }),
        ...(tool.parameters === undefined ? {} : { parameters: tool.parameters })
      }
    }))
  const toolChoice = isRecord(request.tool_choice) &&
      request.tool_choice.type === 'function' &&
      typeof request.tool_choice.name === 'string'
    ? { type: 'function', function: { name: request.tool_choice.name } }
    : request.tool_choice

  return {
    model: request.model,
    messages,
    ...(request.stream === undefined ? {} : { stream: request.stream }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.top_p === undefined ? {} : { top_p: request.top_p }),
    ...(request.max_output_tokens === undefined ? {} : { max_tokens: request.max_output_tokens }),
    ...(tools === undefined ? {} : { tools }),
    ...(toolChoice === undefined ? {} : { tool_choice: toolChoice })
  }
}

interface ResponseOptions {
  now?: () => number
  idFactory?: () => string
}

function mappedUsage(response: ChatCompletionResponse) {
  const inputTokens = response.usage?.prompt_tokens ?? 0
  const outputTokens = response.usage?.completion_tokens ?? 0
  return {
    input_tokens: inputTokens,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: outputTokens,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: response.usage?.total_tokens ?? inputTokens + outputTokens
  }
}

function baseResponse(
  request: ResponsesRequest,
  id: string,
  status: 'in_progress' | 'completed' | 'incomplete',
  now: () => number
): Record<string, unknown> {
  return {
    id,
    object: 'response',
    created_at: Math.floor(now() / 1000),
    status,
    error: null,
    incomplete_details: status === 'incomplete' ? { reason: 'max_output_tokens' } : null,
    instructions: request.instructions ?? null,
    max_output_tokens: request.max_output_tokens ?? null,
    model: request.model,
    output: [],
    parallel_tool_calls: request.parallel_tool_calls ?? true,
    previous_response_id: request.previous_response_id ?? null,
    reasoning: request.reasoning ?? null,
    store: request.store ?? false,
    temperature: request.temperature ?? null,
    text: request.text ?? { format: { type: 'text' } },
    tool_choice: request.tool_choice ?? 'auto',
    tools: request.tools ?? [],
    top_p: request.top_p ?? null,
    truncation: 'disabled',
    usage: {
      input_tokens: 0,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 0,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 0
    },
    user: request.user ?? null,
    metadata: request.metadata ?? {}
  }
}

function responseOutput(response: ChatCompletionResponse, idFactory: () => string) {
  const choice = response.choices[0]
  const output: Record<string, unknown>[] = []
  const text = choice?.message.content
  if (typeof text === 'string' && text.length > 0) {
    output.push({
      id: `msg_${idFactory()}`,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', annotations: [], text, logprobs: [] }]
    })
  }
  for (const call of choice?.message.tool_calls ?? []) {
    output.push({
      id: `fc_${idFactory()}`,
      type: 'function_call',
      status: 'completed',
      call_id: call.id || `call_${idFactory()}`,
      name: call.function.name,
      arguments: call.function.arguments
    })
  }
  return output
}

export function chatToResponses(
  request: ResponsesRequest,
  response: ChatCompletionResponse,
  options: ResponseOptions = {}
): Record<string, unknown> {
  const now = options.now ?? Date.now
  const idFactory = options.idFactory ?? randomUUID
  const finishReason = response.choices[0]?.finish_reason
  const status = finishReason === 'length' ? 'incomplete' : 'completed'
  const output = responseOutput(response, idFactory)
  const result = {
    ...baseResponse(request, `resp_${idFactory()}`, status, now),
    output,
    usage: mappedUsage(response),
    output_text: output
      .filter((item) => item.type === 'message')
      .flatMap((item) => item.content as Array<{ text: string }>)
      .map((part) => part.text)
      .join('')
  }
  return result
}

interface StreamTool {
  index: number
  id?: string
  function?: { name?: string; arguments?: string }
}

interface OpenStreamItem {
  outputIndex: number
  itemId: string
  kind: 'text' | 'tool'
  text?: string
  callId?: string
  name?: string
  arguments?: string
}

export interface ResponsesStreamEvent {
  type: string
  sequence_number: number
  [key: string]: unknown
}

export class ResponsesStreamTranslator {
  private readonly request: ResponsesRequest
  private readonly now: () => number
  private readonly idFactory: () => string
  private readonly responseId: string
  private sequence = 0
  private nextOutputIndex = 0
  private started = false
  private finished = false
  private finishReason: string | null = null
  private usage: ChatCompletionResponse['usage']
  private textItem: OpenStreamItem | undefined
  private readonly toolItems = new Map<number, OpenStreamItem>()
  private readonly completedItems = new Map<number, Record<string, unknown>>()

  constructor(request: ResponsesRequest, options: ResponseOptions = {}) {
    this.request = request
    this.now = options.now ?? Date.now
    this.idFactory = options.idFactory ?? randomUUID
    this.responseId = `resp_${this.idFactory()}`
  }

  start(): ResponsesStreamEvent[] {
    if (this.started) return []
    this.started = true
    const snapshot = baseResponse(this.request, this.responseId, 'in_progress', this.now)
    return [
      this.event('response.created', { response: snapshot }),
      this.event('response.in_progress', { response: snapshot })
    ]
  }

  push(chunk: ChatCompletionChunk): ResponsesStreamEvent[] {
    if (this.finished) return []
    const events: ResponsesStreamEvent[] = []
    if (chunk.usage) this.usage = chunk.usage
    for (const choice of chunk.choices) {
      if (choice.finish_reason !== null) this.finishReason = choice.finish_reason
      const delta = choice.delta
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        if (!this.textItem) {
          this.textItem = {
            outputIndex: this.nextOutputIndex++,
            itemId: `msg_${this.idFactory()}`,
            kind: 'text',
            text: ''
          }
          events.push(this.event('response.output_item.added', {
            output_index: this.textItem.outputIndex,
            item: {
              id: this.textItem.itemId,
              type: 'message',
              status: 'in_progress',
              role: 'assistant',
              content: []
            }
          }))
          events.push(this.event('response.content_part.added', {
            output_index: this.textItem.outputIndex,
            content_index: 0,
            item_id: this.textItem.itemId,
            part: { type: 'output_text', annotations: [], text: '', logprobs: [] }
          }))
        }
        this.textItem.text = (this.textItem.text ?? '') + delta.content
        events.push(this.event('response.output_text.delta', {
          output_index: this.textItem.outputIndex,
          content_index: 0,
          item_id: this.textItem.itemId,
          delta: delta.content,
          logprobs: []
        }))
      }

      const toolCalls = (delta as typeof delta & { tool_calls?: StreamTool[] }).tool_calls ?? []
      for (const tool of toolCalls) {
        if (!Number.isInteger(tool.index)) continue
        let open = this.toolItems.get(tool.index)
        if (!open) {
          open = {
            outputIndex: this.nextOutputIndex++,
            itemId: `fc_${this.idFactory()}`,
            kind: 'tool',
            callId: functionCallId(tool.id),
            name: tool.function?.name ?? '',
            arguments: ''
          }
          this.toolItems.set(tool.index, open)
          events.push(this.event('response.output_item.added', {
            output_index: open.outputIndex,
            item: {
              id: open.itemId,
              type: 'function_call',
              status: 'in_progress',
              call_id: open.callId,
              name: open.name,
              arguments: ''
            }
          }))
        }
        if (tool.id && open.callId?.startsWith('call_')) open.callId = tool.id
        if (tool.function?.name) open.name = tool.function.name
        if (tool.function?.arguments) {
          open.arguments = (open.arguments ?? '') + tool.function.arguments
          events.push(this.event('response.function_call_arguments.delta', {
            output_index: open.outputIndex,
            item_id: open.itemId,
            delta: tool.function.arguments
          }))
        }
      }
    }
    return events
  }

  end(): ResponsesStreamEvent[] {
    if (this.finished) return []
    this.finished = true
    const events: ResponsesStreamEvent[] = []
    const openItems = [
      ...(this.textItem ? [this.textItem] : []),
      ...this.toolItems.values()
    ].sort((left, right) => left.outputIndex - right.outputIndex)

    for (const open of openItems) {
      if (open.kind === 'text') {
        const part = {
          type: 'output_text',
          annotations: [],
          text: open.text ?? '',
          logprobs: []
        }
        const item = {
          id: open.itemId,
          type: 'message',
          status: 'completed',
          role: 'assistant',
          content: [part]
        }
        events.push(this.event('response.output_text.done', {
          output_index: open.outputIndex,
          content_index: 0,
          item_id: open.itemId,
          text: open.text ?? '',
          logprobs: []
        }))
        events.push(this.event('response.content_part.done', {
          output_index: open.outputIndex,
          content_index: 0,
          item_id: open.itemId,
          part
        }))
        events.push(this.event('response.output_item.done', {
          output_index: open.outputIndex,
          item
        }))
        this.completedItems.set(open.outputIndex, item)
      } else {
        const item = {
          id: open.itemId,
          type: 'function_call',
          status: 'completed',
          call_id: open.callId,
          name: open.name ?? '',
          arguments: open.arguments ?? ''
        }
        events.push(this.event('response.function_call_arguments.done', {
          output_index: open.outputIndex,
          item_id: open.itemId,
          name: open.name ?? '',
          arguments: open.arguments ?? ''
        }))
        events.push(this.event('response.output_item.done', {
          output_index: open.outputIndex,
          item
        }))
        this.completedItems.set(open.outputIndex, item)
      }
    }

    const status = this.finishReason === 'length' ? 'incomplete' : 'completed'
    const output = Array.from(this.completedItems.entries())
      .sort(([left], [right]) => left - right)
      .map(([, item]) => item)
    const finalResponse = {
      ...baseResponse(this.request, this.responseId, status, this.now),
      output,
      usage: {
        input_tokens: this.usage?.prompt_tokens ?? 0,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: this.usage?.completion_tokens ?? 0,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: this.usage?.total_tokens ??
          (this.usage?.prompt_tokens ?? 0) + (this.usage?.completion_tokens ?? 0)
      },
      output_text: output
        .filter((item) => item.type === 'message')
        .flatMap((item) => item.content as Array<{ text: string }>)
        .map((part) => part.text)
        .join('')
    }
    events.push(this.event(
      status === 'incomplete' ? 'response.incomplete' : 'response.completed',
      { response: finalResponse }
    ))
    return events
  }

  error(error: unknown): ResponsesStreamEvent {
    const code = error instanceof Error && 'code' in error
      ? String(error.code)
      : 'UPSTREAM_ERROR'
    const message = error instanceof Error ? error.message : 'Stream failed'
    return this.event('error', { code, message, param: null })
  }

  private event(type: string, fields: Record<string, unknown>): ResponsesStreamEvent {
    return { type, ...fields, sequence_number: this.sequence++ }
  }
}

export function assembleChatResponse(
  request: ChatCompletionRequest,
  chunks: ChatCompletionChunk[],
  now: number
): ChatCompletionResponse {
  const first = chunks[0]
  let content = ''
  let finishReason: string | null = null
  let usage: ChatCompletionResponse['usage']
  const calls = new Map<number, ChatToolCall>()
  for (const chunk of chunks) {
    if (chunk.usage) usage = chunk.usage
    for (const choice of chunk.choices) {
      if (choice.finish_reason !== null) finishReason = choice.finish_reason
      if (typeof choice.delta.content === 'string') content += choice.delta.content
      const rawCalls = (choice.delta as typeof choice.delta & { tool_calls?: StreamTool[] }).tool_calls
      for (const raw of rawCalls ?? []) {
        if (!Number.isInteger(raw.index)) continue
        const index = raw.index as number
        const existing = calls.get(index) ?? {
          id: raw.id ?? '',
          type: 'function',
          function: { name: '', arguments: '' }
        }
        if (raw.id) existing.id = raw.id
        if (raw.function?.name) existing.function.name = raw.function.name
        if (raw.function?.arguments) existing.function.arguments += raw.function.arguments
        calls.set(index, existing)
      }
    }
  }
  const message: ChatMessage = {
    role: 'assistant',
    content,
    ...(calls.size === 0
      ? {}
      : { tool_calls: Array.from(calls.entries()).sort(([a], [b]) => a - b).map(([, call]) => call) })
  }
  return {
    id: first?.id ?? `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: first?.created ?? Math.floor(now / 1000),
    model: first?.model ?? request.model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    ...(usage === undefined ? {} : { usage })
  }
}
