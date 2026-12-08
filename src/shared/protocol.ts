export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

export interface ChatToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export interface ChatMessage {
  role: ChatRole
  content: string | null
  tool_calls?: ChatToolCall[]
  tool_call_id?: string
  name?: string
}

export interface ChatCompletionRequest {
  model: string
  messages: ChatMessage[]
  stream?: boolean
  temperature?: number
  max_tokens?: number
  tools?: unknown[]
  tool_choice?: unknown
  stop?: string | string[]
}

export interface Usage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

export interface ChatCompletionResponse {
  id: string
  object: 'chat.completion'
  created: number
  model: string
  choices: Array<{
    index: number
    message: ChatMessage
    finish_reason: string | null
  }>
  usage?: Usage
}

export interface ChatCompletionChunk {
  id: string
  object: 'chat.completion.chunk'
  created: number
  model: string
  choices: Array<{
    index: number
    delta: Partial<ChatMessage>
    finish_reason: string | null
  }>
  usage?: Usage
}

export type AnthropicRole = 'user' | 'assistant'

export interface TextBlock {
  type: 'text'
  text: string
}

export interface ToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
}

export interface ToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  content: string | ContentBlock[]
  is_error?: boolean
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock

export interface MessagesRequest {
  model: string
  max_tokens: number
  system?: string | ContentBlock[]
  messages: Array<{
    role: AnthropicRole
    content: string | ContentBlock[]
  }>
  stream?: boolean
  tools?: unknown[]
  tool_choice?: unknown
  stop_sequences?: string[]
  temperature?: number
  top_p?: number
}

export interface MessagesResponse {
  id: string
  type: 'message'
  role: 'assistant'
  content: ContentBlock[]
  model: string
  stop_reason: string | null
  stop_sequence?: string | null
  usage: {
    input_tokens: number
    output_tokens: number
  }
}

export type StreamEvent =
  | {
      type: 'message_start'
      message: MessagesResponse
    }
  | {
      type: 'content_block_start'
      index: number
      content_block: ContentBlock
    }
  | {
      type: 'content_block_delta'
      index: number
      delta:
        | { type: 'text_delta'; text: string }
        | { type: 'input_json_delta'; partial_json: string }
        | { type: 'signature_delta'; signature: string }
    }
  | {
      type: 'content_block_stop'
      index: number
    }
  | {
      type: 'message_delta'
      delta: {
        stop_reason: string | null
        stop_sequence?: string | null
      }
      usage?: {
        output_tokens: number
      }
    }
  | {
      type: 'message_stop'
    }
  | {
      type: 'ping'
    }
  | {
      type: 'error'
      error: {
        type: string
        message: string
      }
    }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isChatCompletionRequest(value: unknown): value is ChatCompletionRequest {
  return (
    isRecord(value) &&
    typeof value.model === 'string' &&
    Array.isArray(value.messages) &&
    value.messages.every(
      (message) =>
        isRecord(message) &&
        (message.role === 'system' ||
          message.role === 'user' ||
          message.role === 'assistant' ||
          message.role === 'tool') &&
        (typeof message.content === 'string' || message.content === null)
    )
  )
}

export function isMessagesRequest(value: unknown): value is MessagesRequest {
  return (
    isRecord(value) &&
    typeof value.model === 'string' &&
    typeof value.max_tokens === 'number' &&
    Array.isArray(value.messages) &&
    value.messages.every(
      (message) =>
        isRecord(message) &&
        (message.role === 'user' || message.role === 'assistant') &&
        (typeof message.content === 'string' || Array.isArray(message.content))
    )
  )
}
